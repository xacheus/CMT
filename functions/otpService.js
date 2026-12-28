const crypto = require("crypto");
const admin = require("firebase-admin");
const { FieldValue } = require("firebase-admin/firestore");
const { defineSecret } = require("firebase-functions/params");
const { brevoSecrets, sendOtpEmail, safeError } = require("./emailService");

const otpPepper = defineSecret("CMT_OTP_PEPPER");
const otpSecrets = [...brevoSecrets, otpPepper];
const OTP_PURPOSES = new Set(["email_verification", "password_reset", "email_login"]);
// Five minutes, per the CMT security specification. The UI copy, email
// template and EMAIL_SETUP.md must stay in step with this value.
const OTP_TTL_MS = 5 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_SENDS_PER_HOUR = 3;
const MAX_ATTEMPTS = 5;

class OtpError extends Error {
  constructor(message, code = "invalid-argument") {
    super(message);
    this.code = code;
  }
}

function db() { return admin.firestore(); }
function normalizeEmail(email) { return String(email || "").trim().toLowerCase(); }
function validEmail(email) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeEmail(email)); }
function toMillis(value) {
  if (value?.toMillis) return value.toMillis();
  if (value instanceof Date) return value.getTime();
  return Number(value) || 0;
}
/** Pepper from Secret Manager first, then the Functions environment of the
 *  same name — cleaned the same way as the Brevo values, so a pasted value
 *  with a trailing newline still hashes consistently. */
function pepperValue() {
  const clean = (value) => {
    let v = String(value || "").trim();
    if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) v = v.slice(1, -1).trim();
    return v;
  };
  try { const bound = clean(otpPepper.value()); if (bound) return bound; } catch { /* fall through */ }
  return clean(process.env.CMT_OTP_PEPPER);
}
/** Presence check for the admin diagnostics panel (never the value). */
function pepperConfigured() {
  return pepperValue().length >= 32;
}
function hashCode(uid, purpose, code) {
  const pepper = pepperValue();
  if (typeof pepper !== "string" || pepper.length < 32) {
    // Typed so the callable layer can tell the user the verification service
    // is unavailable instead of surfacing a bare INTERNAL error. The real
    // cause stays in the server log (see the callable wrapper).
    throw new OtpError("CMT email verification is not configured on the server yet. Please contact CMT support — no code was sent.", "failed-precondition");
  }
  return crypto.createHmac("sha256", pepper).update(`${uid}:${purpose}:${code}`).digest("hex");
}
function safeEqual(left, right) {
  const a = Buffer.from(String(left || ""));
  const b = Buffer.from(String(right || ""));
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

/** Issue a single-use, hashed six-digit code and send it through Brevo. */
async function issueOtp({ uid, email, purpose, name = "" }) {
  if (!uid || !validEmail(email) || !OTP_PURPOSES.has(purpose)) throw new OtpError("A valid user, email and OTP purpose are required");
  const normalizedEmail = normalizeEmail(email);
  const ref = db().doc(`email_otps/${uid}_${purpose}`);
  let code;
  let reservedCount = 0;
  await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.exists ? snap.data() : {};
    const now = Date.now();
    const lastSent = toMillis(data.lastSentAt);
    if (lastSent && now - lastSent < RESEND_COOLDOWN_MS) {
      throw new OtpError("Please wait one minute before requesting another code", "resource-exhausted");
    }
    let windowStarted = toMillis(data.windowStartedAt);
    let sendCount = Number(data.resendCount) || 0;
    if (!windowStarted || now - windowStarted >= 60 * 60 * 1000) {
      windowStarted = now;
      sendCount = 0;
    }
    if (sendCount >= MAX_SENDS_PER_HOUR) throw new OtpError("The hourly code limit has been reached. Please try again later.", "resource-exhausted");

    code = crypto.randomInt(0, 1000000).toString().padStart(6, "0");
    reservedCount = sendCount + 1;
    const nowTimestamp = admin.firestore.Timestamp.fromMillis(now);
    tx.set(ref, {
      uid,
      email: normalizedEmail,
      purpose,
      codeHash: hashCode(uid, purpose, code),
      expiresAt: admin.firestore.Timestamp.fromMillis(now + OTP_TTL_MS),
      createdAt: data.createdAt || FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      lastSentAt: nowTimestamp,
      windowStartedAt: admin.firestore.Timestamp.fromMillis(windowStarted),
      resendCount: reservedCount,
      attempts: 0,
      used: false,
      verified: false,
      deliveryStatus: "pending",
      deliveryError: FieldValue.delete(),
    }, { merge: true });
  });

  try {
    const result = await sendOtpEmail({ uid, email: normalizedEmail, purpose, code, name });
    // Brevo accepted the email. A Firestore logging outage after the send
    // must not turn a successful send into a failed request (and a quota
    // refund): the code was sent, so report success.
    try {
      await ref.update({ deliveryStatus: "sent", deliveryId: result.deliveryId, updatedAt: FieldValue.serverTimestamp() });
    } catch (logError) {
      console.error(`CMT OTP delivery-status update failed for ${ref.path}: ${safeError(logError)}`);
    }
    return result;
  } catch (error) {
    // A failed delivery never reached the user, so refund the hourly send
    // quota: a Brevo outage must not lock an account out for the rest of the
    // hour. The 60-second resend cooldown stays in place so retries cannot
    // hammer the provider.
    await ref.update({
      deliveryStatus: "failed",
      deliveryError: safeError(error),
      resendCount: Math.max(0, reservedCount - 1),
      updatedAt: FieldValue.serverTimestamp(),
    }).catch(() => {});
    throw error;
  }
}

/** Validate and consume a code. Raw OTPs are never stored in Firestore. */
async function validateOtp({ uid, purpose, code, email }) {
  const normalizedCode = String(code || "").trim();
  if (!uid || !OTP_PURPOSES.has(purpose) || !/^\d{6}$/.test(normalizedCode)) {
    throw new OtpError("Enter a valid six-digit code", "invalid-argument");
  }
  const candidateHash = hashCode(uid, purpose, normalizedCode);
  const expectedEmail = email ? normalizeEmail(email) : null;
  const ref = db().doc(`email_otps/${uid}_${purpose}`);
  const result = await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { ok: false, error: "This code is invalid or has expired", code: "invalid-argument" };
    const data = snap.data();
    if (data.uid !== uid || data.purpose !== purpose) return { ok: false, error: "This code is invalid or has expired", code: "invalid-argument" };
    // Bind validation to the address the code was issued for. A mismatch fails
    // before any attempt is counted and never consumes the code, so an address
    // change between issue and verify cannot burn a valid code, and a code for
    // one account can never be replayed against another context.
    if (expectedEmail && normalizeEmail(data.email) !== expectedEmail) {
      return { ok: false, error: "This code is invalid or has expired", code: "invalid-argument" };
    }
    if (data.used) return { ok: false, error: "This code has already been used. Request a new one.", code: "failed-precondition" };
    if (toMillis(data.expiresAt) <= Date.now()) return { ok: false, error: "This code has expired. Request a new one.", code: "failed-precondition" };
    const attempts = Number(data.attempts) || 0;
    if (attempts >= MAX_ATTEMPTS) return { ok: false, error: "Too many attempts. Request a new code.", code: "resource-exhausted" };
    const stamped = { attempts: attempts + 1, lastAttemptAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() };
    if (!safeEqual(candidateHash, data.codeHash)) {
      tx.update(ref, stamped);
      return { ok: false, error: "Invalid code", code: "invalid-argument" };
    }
    // Single write on success: attempts, consumption and cleanup commit together.
    tx.update(ref, {
      ...stamped,
      used: true,
      verified: true,
      verifiedAt: FieldValue.serverTimestamp(),
      codeHash: FieldValue.delete(),
      deliveryError: FieldValue.delete(),
    });
    return { ok: true, uid, email: data.email, purpose };
  });
  if (!result.ok) throw new OtpError(result.error, result.code);
  return result;
}

module.exports = {
  otpSecrets,
  pepperConfigured,
  OtpError,
  OTP_TTL_MS,
  RESEND_COOLDOWN_MS,
  MAX_SENDS_PER_HOUR,
  MAX_ATTEMPTS,
  normalizeEmail,
  validEmail,
  issueOtp,
  validateOtp,
};
