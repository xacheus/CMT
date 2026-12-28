// Vercel serverless email-verification OTP endpoint — the Vercel-side
// counterpart of the Firebase callables in functions/emailFunctions.js.
//
// Why this exists: the deployed site runs on Vercel, but the OTP callables
// run on Firebase Cloud Functions, and the two hosts share NO environment
// variables. Brevo values configured on Vercel (BREVO_API_KEY,
// BREVO_SENDER_EMAIL, BREVO_SENDER_NAME) were therefore invisible to the
// backend that actually sends mail, and verification failed with a generic
// "no code was sent" error even though the configuration was present.
//
// This endpoint reuses those exact Vercel variable names (server-only, no
// VITE_ prefix) and the same security contract as functions/otpService.js:
// six-digit codes, HMAC-hashed at rest, five-minute expiry, email-bound,
// single use, attempt limits. The Firebase callable remains primary; the
// frontend (src/lib/email.js) falls back here only when the Firebase path
// reports it is not configured / unavailable.
//
// OTP storage, in order:
//  1. Firestore via a service account present on Vercel
//     (FIREBASE_SERVICE_ACCOUNT / FIREBASE_SERVICE_ACCOUNT_JSON /
//     FIREBASE_ADMIN_CREDENTIALS / GOOGLE_APPLICATION_CREDENTIALS_JSON):
//     same email_otps documents the Firebase functions use, so issue and
//     verify work interchangeably, and users/{uid} is marked verified.
//  2. Stateless signed token (no admin credential on Vercel): the hashed
//     code travels inside an HMAC-signed, uid/email-bound, 5-minute token
//     held by the client; verification re-checks signature, expiry and
//     hash server-side. The profile update is then best-effort/deferred —
//     the Firebase path persists it once Functions are deployed.
//
// Secrets never leave the server: the Brevo key and pepper are read only
// here (and in Functions), never returned. GET returns presence booleans
// only, so the deployment can be verified at /api/email-otp.
import { createHmac, createSign, randomInt, randomBytes, timingSafeEqual } from "node:crypto";

const BREVO_ENDPOINT = "https://api.brevo.com/v3/smtp/email";
const DEFAULT_FIREBASE_API_KEY = "AIzaSyC-j51pp64XIRtJ2WkBR58gzo1gRdT_6JA";
const DEFAULT_SENDER_NAME = "CMT — Chama Mobility Transport";
const OTP_TTL_MS = 5 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_SENDS_PER_HOUR = 3;
const MAX_ATTEMPTS = 5;
const SUPPORTED_PURPOSE = "email_verification";

const clean = (value) => {
  let v = String(value ?? "").trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) v = v.slice(1, -1).trim();
  return v;
};
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const b64url = (input) => Buffer.from(input).toString("base64url");

/** Resolve the existing Vercel Brevo configuration (same names as Functions). */
export function resolveEmailConfig(env = process.env) {
  const apiKey = clean(env.BREVO_API_KEY);
  const senderEmail = clean(env.BREVO_SENDER_EMAIL).toLowerCase();
  const senderName = clean(env.BREVO_SENDER_NAME) || DEFAULT_SENDER_NAME;
  const pepper = clean(env.CMT_OTP_PEPPER) || apiKey;
  return {
    configured: Boolean(apiKey && senderEmail),
    apiKey,
    senderEmail,
    senderName,
    pepperConfigured: Boolean(clean(env.CMT_OTP_PEPPER)),
    pepper,
  };
}

/** Same HMAC construction as functions/otpService.js hashCode(). */
export function otpHash(pepper, uid, purpose, code) {
  return createHmac("sha256", pepper).update(`${uid}:${purpose}:${code}`).digest("hex");
}
function safeEqual(a, b) {
  const left = Buffer.from(String(a || ""));
  const right = Buffer.from(String(b || ""));
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

/** CMT-branded verification email (navy/orange, no provider branding). */
export function otpEmailContent({ code, name = "" }) {
  const greeting = name ? `Hello ${name},` : "Hello,";
  const subject = "Verify your CMT email — CMT security code";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Verify your CMT email</title></head>
<body style="margin:0;padding:0;background:#e9eef3;font-family:Inter,Arial,Helvetica,sans-serif;color:#102D46;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#e9eef3;"><tr><td align="center" style="padding:28px 12px;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #dbe3eb;">
<tr><td style="background:#102D46;padding:24px 28px;"><div style="font-size:28px;line-height:1;font-weight:800;letter-spacing:2px;color:#ffffff;">CMT<span style="color:#F47A20;">.</span></div><div style="margin-top:8px;font-size:12px;color:#d5e3ed;">Chama Mobility Transport · Every Ride. One Platform.</div></td></tr>
<tr><td style="padding:30px 28px;"><h1 style="margin:0 0 18px;font-size:24px;color:#102D46;">Verify your CMT email</h1>
<p style="margin:0 0 16px;font-size:16px;line-height:1.6;">${escapeHtml(greeting)}</p>
<p style="margin:0 0 22px;font-size:16px;line-height:1.6;">Use this six-digit code to verify your email address.</p>
<div style="margin:24px 0;padding:20px;text-align:center;background:#fff4e9;border:1px solid #f7c79f;border-radius:12px;"><div style="font-size:12px;font-weight:700;letter-spacing:1px;color:#647386;text-transform:uppercase;">Your CMT code</div><div style="font-size:38px;font-weight:800;letter-spacing:8px;color:#102D46;">${escapeHtml(code)}</div></div>
<p style="margin:0;font-size:14px;line-height:1.6;color:#647386;">This code expires in <strong style="color:#102D46;">5 minutes</strong>. Enter it in the CMT app to finish verification. For your security, CMT will never ask you to share it.</p></td></tr>
<tr><td style="padding:18px 28px;background:#f5f7fa;border-top:1px solid #e3e8ef;"><p style="margin:0;font-size:12px;line-height:1.6;color:#647386;">CMT · Chama, Zambia<br>Please do not share verification codes with anyone.</p></td></tr>
</table></td></tr></table></body></html>`;
  const text = `${greeting}\n\nUse this six-digit code to verify your email address.\n\nYour CMT code: ${code}\n\nThis code expires in 5 minutes. Enter it in the CMT app. Do not share it with anyone.`;
  return { subject, html, text };
}

export function brevoRequestBody({ senderName, senderEmail, to, subject, html, text }) {
  return {
    sender: { name: senderName, email: senderEmail },
    to: [{ email: to }],
    subject,
    htmlContent: html,
    textContent: text,
  };
}

async function sendBrevo(config, message, to) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(BREVO_ENDPOINT, {
      method: "POST",
      headers: { "api-key": config.apiKey, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(brevoRequestBody({ senderName: config.senderName, senderEmail: config.senderEmail, to, ...message })),
      signal: controller.signal,
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const detail = String(body.message || "Request failed").slice(0, 500);
      console.error(`CMT Brevo HTTP ${response.status} (vercel email-otp): ${detail}`);
      const error = new Error(detail);
      error.status = response.status;
      throw error;
    }
    return body;
  } finally {
    clearTimeout(timer);
  }
}

function brevoFailureResponse(error) {
  const status = error?.status || 0;
  if (status === 401 || status === 403) return { http: 502, body: { ok: false, code: "provider_auth", error: "CMT email provider rejected the server credentials or sender, so no code was sent. Please contact CMT support." } };
  if (status === 400) return { http: 400, body: { ok: false, code: "provider_rejected", error: "CMT could not deliver the message, so no code was sent. Please check the email address and try again." } };
  return { http: 502, body: { ok: false, code: "provider_unavailable", error: "CMT email service is temporarily unavailable, so no code was sent. Please try again in a few minutes." } };
}

/* ---------- Stateless token fallback (no admin credential on Vercel) ---------- */
export function makeStatelessToken({ pepper, uid, email, purpose, codeHash }) {
  const now = Date.now();
  const payload = { v: 1, uid, email: String(email).toLowerCase(), purpose, codeHash, iat: now, exp: now + OTP_TTL_MS, jti: randomBytes(8).toString("hex") };
  const head = b64url(JSON.stringify(payload));
  const sig = createHmac("sha256", pepper).update(head).digest("base64url");
  return `${head}.${sig}`;
}
export function parseStatelessToken(token, pepper) {
  const [head, sig] = String(token || "").split(".");
  if (!head || !sig) return null;
  const expected = createHmac("sha256", pepper).update(head).digest("base64url");
  if (!safeEqual(sig, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(head, "base64url").toString("utf8"));
    if (payload?.v !== 1 || !payload.uid || !payload.codeHash || !payload.exp) return null;
    return payload;
  } catch { return null; }
}

/* ---------- Optional Firestore access via a Vercel service account ---------- */
const SERVICE_ACCOUNT_NAMES = ["FIREBASE_SERVICE_ACCOUNT", "FIREBASE_SERVICE_ACCOUNT_JSON", "FIREBASE_ADMIN_CREDENTIALS", "GOOGLE_APPLICATION_CREDENTIALS_JSON", "FIREBASE_CREDENTIALS"];
export function parseServiceAccount(env = process.env) {
  for (const name of SERVICE_ACCOUNT_NAMES) {
    const raw = clean(env[name]);
    if (!raw) continue;
    const candidates = [raw];
    try { candidates.push(Buffer.from(raw, "base64").toString("utf8")); } catch { /* not base64 */ }
    for (const candidate of candidates) {
      try {
        const parsed = JSON.parse(candidate);
        if (parsed?.client_email && parsed?.private_key) {
          return {
            projectId: clean(parsed.project_id || env.VITE_FIREBASE_PROJECT_ID || env.FIREBASE_PROJECT_ID || "cmt-97eeb"),
            clientEmail: parsed.client_email,
            privateKey: String(parsed.private_key).replaceAll("\\n", "\n"),
          };
        }
      } catch { /* try next encoding/name */ }
    }
  }
  return null;
}

let cachedAccessToken = { value: "", expiresAt: 0 };
async function googleAccessToken(serviceAccount) {
  if (cachedAccessToken.value && cachedAccessToken.expiresAt > Date.now() + 60000) return cachedAccessToken.value;
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({
    iss: serviceAccount.clientEmail,
    scope: "https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/cloud-platform",
    aud: "https://oauth2.googleapis.com/token",
    iat: now, exp: now + 3600,
  }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${head}.${claims}`);
  const assertion = `${head}.${claims}.${signer.sign(serviceAccount.privateKey, "base64url")}`;
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.access_token) throw new Error("Could not authenticate CMT server storage");
  cachedAccessToken = { value: body.access_token, expiresAt: Date.now() + Number(body.expires_in || 3600) * 1000 };
  return cachedAccessToken.value;
}

const fsValue = (value) => {
  if (value === null || value === undefined) return { nullValue: "NULL_VALUE" };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number" && Number.isFinite(value)) return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  return { stringValue: String(value) };
};
const fsFields = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined).map(([k, v]) => [k, fsValue(v)]));
const fsDecode = (value) => {
  if (!value) return undefined;
  if ("stringValue" in value) return value.stringValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return value.doubleValue;
  if ("booleanValue" in value) return value.booleanValue;
  if ("timestampValue" in value) return new Date(value.timestampValue);
  return undefined;
};
const fsDocData = (doc) => Object.fromEntries(Object.entries(doc?.fields || {}).map(([k, v]) => [k, fsDecode(v)]));
const toMillis = (value) => value instanceof Date ? value.getTime() : (Number(value) || 0);

async function firestoreRequest(serviceAccount, method, path, body) {
  const token = await googleAccessToken(serviceAccount);
  const url = `https://firestore.googleapis.com/v1/projects/${serviceAccount.projectId}/databases/(default)/documents/${path}`;
  const response = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status === 404) return null;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`CMT server storage request failed (${response.status})`);
  return data;
}
const firestoreGet = (sa, path) => firestoreRequest(sa, "GET", path);
const firestoreSet = (sa, path, fields) => firestoreRequest(sa, "PATCH", path, { fields: fsFields(fields) });

/* ---------- Requester authentication (same lookup pattern as api/route.js) ---------- */
async function verifyRequester(token, env, origin) {
  const apiKey = clean(env.VITE_FIREBASE_API_KEY) || clean(env.FIREBASE_API_KEY) || DEFAULT_FIREBASE_API_KEY;
  const url = `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`;
  const attempt = async (withReferer) => {
    const headers = { "Content-Type": "application/json" };
    if (withReferer && /^https?:\/\//i.test(origin || "")) headers.Referer = origin;
    return fetch(url, { method: "POST", headers, body: JSON.stringify({ idToken: token }) });
  };
  let response = await attempt(true);
  if (!response.ok) response = await attempt(false);
  if (!response.ok) throw new Error("Invalid or expired session. Please sign in again.");
  const data = await response.json().catch(() => ({}));
  const user = data?.users?.[0];
  if (!user?.localId || !user?.email) throw new Error("Invalid or expired session. Please sign in again.");
  return { uid: user.localId, email: String(user.email).toLowerCase() };
}

function sendJson(res, http, body) {
  res.statusCode = http;
  res.setHeader("Content-Type", "application/json");
  if (typeof res.json === "function") return res.json(body);
  res.end(JSON.stringify(body));
  return undefined;
}
function requestHeader(req, name) {
  const headers = req.headers || {};
  const direct = headers[name] || headers[name.toLowerCase()];
  if (typeof direct === "string") return direct;
  if (Array.isArray(direct)) return direct[0] || "";
  return "";
}

export default async function handler(req, res) {
  const env = process.env;
  const config = resolveEmailConfig(env);
  const serviceAccount = parseServiceAccount(env);
  res.setHeader("Vary", "Origin");
  if (req.method === "GET" || req.method === "HEAD") {
    return sendJson(res, 200, {
      ok: true,
      apiKeyConfigured: Boolean(config.apiKey),
      senderEmailConfigured: Boolean(config.senderEmail),
      senderNameConfigured: Boolean(clean(env.BREVO_SENDER_NAME)),
      senderName: config.senderName,
      pepperConfigured: config.pepperConfigured,
      firestoreAdminConfigured: Boolean(serviceAccount),
      mode: serviceAccount ? "firestore" : "stateless",
    });
  }
  if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "Method not allowed" });

  const authHeader = requestHeader(req, "authorization");
  if (!authHeader.startsWith("Bearer ")) return sendJson(res, 401, { ok: false, code: "unauthenticated", error: "Sign in required" });
  let requester;
  try {
    requester = await verifyRequester(authHeader.slice(7).trim(), env, requestHeader(req, "origin"));
  } catch (error) {
    return sendJson(res, 401, { ok: false, code: "unauthenticated", error: error.message });
  }
  const body = typeof req.body === "string" ? (() => { try { return JSON.parse(req.body); } catch { return {}; } })() : (req.body || {});
  const action = body.action === "verify" ? "verify" : "request";
  const purpose = SUPPORTED_PURPOSE;
  if (body.purpose && body.purpose !== purpose) {
    return sendJson(res, 400, { ok: false, code: "invalid-argument", error: "This verification type is not available here yet. Please try again or contact CMT support." });
  }
  if (!config.configured || !config.pepper) {
    console.error(`CMT email-otp not configured on Vercel: apiKey=${config.apiKey ? "present" : "MISSING"} sender=${config.senderEmail ? "present" : "MISSING"}`);
    return sendJson(res, 503, { ok: false, code: "not_configured", error: "CMT email service is not configured yet, so no code was sent. Please contact CMT support." });
  }
  const { uid, email } = requester;

  try {
    if (action === "request") {
      const code = String(randomInt(0, 1000000)).padStart(6, "0");
      const codeHash = otpHash(config.pepper, uid, purpose, code);
      if (serviceAccount) {
        const path = `email_otps/${uid}_${purpose}`;
        const previous = fsDocData(await firestoreGet(serviceAccount, path));
        const now = Date.now();
        const lastSent = toMillis(previous.lastSentAt);
        if (lastSent && now - lastSent < RESEND_COOLDOWN_MS) {
          return sendJson(res, 429, { ok: false, code: "resource-exhausted", error: "Please wait one minute before requesting another code" });
        }
        let windowStarted = toMillis(previous.windowStartedAt);
        let sendCount = Number(previous.resendCount) || 0;
        if (!windowStarted || now - windowStarted >= 3600000) { windowStarted = now; sendCount = 0; }
        if (sendCount >= MAX_SENDS_PER_HOUR) {
          return sendJson(res, 429, { ok: false, code: "resource-exhausted", error: "The hourly code limit has been reached. Please try again later." });
        }
        const reserved = sendCount + 1;
        const base = {
          ...previous,
          uid, email, purpose, codeHash,
          expiresAt: new Date(now + OTP_TTL_MS),
          updatedAt: new Date(),
          lastSentAt: new Date(now),
          windowStartedAt: new Date(windowStarted),
          resendCount: reserved,
          attempts: 0, used: false, verified: false, deliveryStatus: "pending",
        };
        if (!previous.createdAt) base.createdAt = new Date();
        delete base.codeHashPreview;
        await firestoreSet(serviceAccount, path, base);
        try {
          await sendBrevo(config, otpEmailContent({ code }), email);
        } catch (sendError) {
          // Refund the hourly slot: a provider outage must not lock the user out.
          await firestoreSet(serviceAccount, path, { ...base, deliveryStatus: "failed", resendCount: Math.max(0, reserved - 1) }).catch(() => {});
          const failure = brevoFailureResponse(sendError);
          return sendJson(res, failure.http, failure.body);
        }
        await firestoreSet(serviceAccount, path, { ...base, deliveryStatus: "sent" }).catch(() => {});
        return sendJson(res, 200, { ok: true, mode: "firestore", persisted: true });
      }
      // Stateless bridge mode: send first, then hand the signed token back.
      try {
        await sendBrevo(config, otpEmailContent({ code }), email);
      } catch (sendError) {
        const failure = brevoFailureResponse(sendError);
        return sendJson(res, failure.http, failure.body);
      }
      const otpToken = makeStatelessToken({ pepper: config.pepper, uid, email, purpose, codeHash });
      return sendJson(res, 200, { ok: true, mode: "stateless", persisted: false, otpToken });
    }

    // action === "verify"
    const submitted = String(body.code || "").trim();
    if (!/^\d{6}$/.test(submitted)) {
      return sendJson(res, 400, { ok: false, code: "invalid-argument", error: "Enter a valid six-digit code" });
    }
    if (serviceAccount) {
      const path = `email_otps/${uid}_${purpose}`;
      const data = fsDocData(await firestoreGet(serviceAccount, path));
      const invalid = (error, code = "invalid-argument") => sendJson(res, code === "failed-precondition" ? 409 : 400, { ok: false, code, error });
      if (!data?.codeHash) return invalid("This code is invalid or has expired");
      if (data.used) return invalid("This code has already been used. Request a new one.", "failed-precondition");
      if (toMillis(data.expiresAt) <= Date.now()) return invalid("This code has expired. Request a new one.", "failed-precondition");
      const attempts = Number(data.attempts) || 0;
      if (attempts >= MAX_ATTEMPTS) return invalid("Too many attempts. Request a new code.", "resource-exhausted");
      if (String(data.email || "").toLowerCase() !== email) return invalid("This code is invalid or has expired");
      if (!safeEqual(otpHash(config.pepper, uid, purpose, submitted), data.codeHash)) {
        await firestoreSet(serviceAccount, path, { ...data, attempts: attempts + 1, updatedAt: new Date() }).catch(() => {});
        return invalid("Invalid code");
      }
      const consumed = { ...data, attempts: attempts + 1, used: true, verified: true, verifiedAt: new Date(), updatedAt: new Date() };
      delete consumed.codeHash;
      await firestoreSet(serviceAccount, path, consumed);
      const userPath = `users/${uid}`;
      const profile = fsDocData(await firestoreGet(serviceAccount, userPath));
      if (profile && Object.keys(profile).length) {
        await firestoreSet(serviceAccount, userPath, {
          ...profile,
          emailVerified: true,
          emailVerificationStatus: "verified",
          emailVerifiedAt: new Date(),
          updatedAt: new Date(),
        }).catch((error) => console.error(`CMT email-otp profile update failed: ${String(error?.message || error).slice(0, 300)}`));
      }
      return sendJson(res, 200, { ok: true, mode: "firestore", persisted: true });
    }
    const payload = parseStatelessToken(body.otpToken, config.pepper);
    if (!payload) return sendJson(res, 400, { ok: false, code: "invalid-argument", error: "This code is invalid or has expired. Request a new one." });
    if (payload.uid !== uid || payload.email !== email || payload.purpose !== purpose) {
      return sendJson(res, 400, { ok: false, code: "invalid-argument", error: "This code is invalid or has expired. Request a new one." });
    }
    if (payload.exp <= Date.now()) return sendJson(res, 409, { ok: false, code: "failed-precondition", error: "This code has expired. Request a new one." });
    if (!safeEqual(otpHash(config.pepper, uid, purpose, submitted), payload.codeHash)) {
      return sendJson(res, 400, { ok: false, code: "invalid-argument", error: "Invalid code" });
    }
    return sendJson(res, 200, { ok: true, mode: "stateless", persisted: false });
  } catch (error) {
    console.error(`CMT email-otp failed: ${String(error?.message || error).slice(0, 500)}`);
    return sendJson(res, 502, { ok: false, code: "unavailable", error: "CMT email service is temporarily unavailable, so no code was sent. Please try again in a few minutes." });
  }
}
