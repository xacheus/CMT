const admin = require("firebase-admin");
const { FieldValue } = require("firebase-admin/firestore");
const { defineSecret, defineString } = require("firebase-functions/params");
const templates = require("./emailTemplates");

const brevoApiKey = defineSecret("BREVO_API_KEY");
const brevoSenderEmail = defineString("BREVO_SENDER_EMAIL", { default: "" });
const brevoSenderName = defineString("BREVO_SENDER_NAME", { default: "CMT — Chama Mobility Transport" });
const brevoSecrets = [brevoApiKey];
const BREVO_ENDPOINT = "https://api.brevo.com/v3/smtp/email";

function db() { return admin.firestore(); }

/** Trim dashboard-pasted values: a trailing newline or surrounding quotes
 *  (common when a value is copied into Secret Manager / a .env file) would
 *  otherwise make Brevo reject an otherwise-correct key or sender. */
function cleanValue(value) {
  let v = String(value || "").trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) v = v.slice(1, -1).trim();
  return v;
}

/** Secret/param reads must never throw past the typed-error layer: an unbound
 *  secret raises its own error, which previously escaped as a bare INTERNAL.
 *  Resolution order for every Brevo value (reusing the existing names only):
 *  Firebase Secret Manager / Functions parameter first, then the plain
 *  Functions environment of the same name (functions/.env at deploy time,
 *  or the emulator). Note: variables set on OTHER hosts (e.g. Vercel) are
 *  invisible to Cloud Functions — the same values must exist here. */
function paramValue(param, envName) {
  try {
    const bound = cleanValue(param.value());
    if (bound) return bound;
  } catch { /* unbound secret: fall through to the environment */ }
  return envName ? cleanValue(process.env[envName]) : "";
}

/** Admin-visible configuration status (presence only — never secret values).
 *  Lets the owner diagnose "is the key/sender/pepper actually deployed?"
 *  from the dashboard instead of guessing from a generic error. */
function brevoConfigStatus() {
  return {
    apiKeyConfigured: Boolean(paramValue(brevoApiKey, "BREVO_API_KEY")),
    senderEmailConfigured: Boolean(paramValue(brevoSenderEmail, "BREVO_SENDER_EMAIL")),
    senderEmail: paramValue(brevoSenderEmail, "BREVO_SENDER_EMAIL") || null,
    senderName: paramValue(brevoSenderName, "BREVO_SENDER_NAME") || "CMT — Chama Mobility Transport",
  };
}

function safeError(error) {
  return String(error?.message || error || "Unknown email delivery error").slice(0, 500);
}

/**
 * Typed Brevo failures. The callable layer maps these to clear, actionable
 * messages instead of a generic INTERNAL: a missing key/sender, a rejected
 * key or unverified sender, and a provider outage are different problems
 * with different fixes, and the operator (or user) must be able to tell
 * them apart without reading server logs. `code` values:
 *  - brevo_not_configured: BREVO_API_KEY or BREVO_SENDER_EMAIL missing
 *  - brevo_auth:           Brevo answered 401/403 (bad key or sender rights)
 *  - brevo_rejected:       Brevo answered 400 (usually unverified sender or
 *                          invalid recipient); Brevo's own message is kept
 *  - brevo_unavailable:    429/5xx or network failure after retries
 */
class BrevoError extends Error {
  constructor(message, code, status = null) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** Send through Brevo's transactional API. The API key is read only from the backend secret. */
async function sendBrevoEmail({ to, subject, html, text, userId = null, template = "transactional", relatedId = null, relatedType = null, purpose = null }) {
  if (!to) throw new Error("An email recipient is required");
  const deliveryRef = db().collection("email_deliveries").doc();
  // The delivery log is diagnostics, not the send itself: a Firestore logging
  // outage must never block the email or surface as a bare INTERNAL error.
  // Log the failure and continue; the send path below reports its own
  // typed errors for real problems.
  try {
    await deliveryRef.set({
      userId,
      recipient: to,
      template,
      purpose,
      relatedId,
      relatedType,
      subject,
      provider: "brevo",
      status: "pending",
      attempts: 1,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  } catch (logError) {
    console.error(`CMT delivery log create failed for ${deliveryRef.id}: ${safeError(logError)}`);
  }

  let result;
  try {
    const apiKey = paramValue(brevoApiKey, "BREVO_API_KEY");
    const senderEmail = paramValue(brevoSenderEmail, "BREVO_SENDER_EMAIL");
    const senderName = paramValue(brevoSenderName, "BREVO_SENDER_NAME") || "CMT — Chama Mobility Transport";
    console.log(`CMT Brevo send attempt: template=${template} purpose=${purpose || "n/a"} apiKey=${apiKey ? "present" : "MISSING"} sender=${senderEmail ? "present" : "MISSING"} senderName="${senderName}"`);
    if (!apiKey || !senderEmail) {
      throw new BrevoError(
        `Brevo is not configured on the deployed Functions (${!apiKey ? "BREVO_API_KEY secret missing" : "BREVO_SENDER_EMAIL missing"}). Run scripts/setup-brevo.sh and redeploy Functions.`,
        "brevo_not_configured");
    }
    const payload = JSON.stringify({
      sender: { name: senderName, email: senderEmail },
      to: [{ email: to }],
      subject,
      htmlContent: html,
      textContent: text,
    });
    const post = async () => {
      const response = await fetch(BREVO_ENDPOINT, {
        method: "POST",
        headers: { "api-key": apiKey, "Content-Type": "application/json", Accept: "application/json" },
        body: payload,
      });
      const responseBody = await response.json().catch(() => ({}));
      if (!response.ok) {
        const detail = responseBody.message || "Request failed";
        const code = response.status === 401 || response.status === 403 ? "brevo_auth"
          : response.status === 400 ? "brevo_rejected" : "brevo_unavailable";
        console.error(`CMT Brevo HTTP ${response.status} (${code}) template=${template}: ${String(detail).slice(0, 500)}`);
        throw new BrevoError(`Brevo API ${response.status}: ${detail}`, code, response.status);
      }
      return responseBody;
    };
    // Retry only temporary transport/provider failures. Permanent recipient,
    // authentication and validation errors are recorded without repeated sends.
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        result = await post();
        break;
      } catch (error) {
        const temporary = !error.status || error.status === 429 || error.status >= 500;
        if (!temporary) throw error;
        if (attempt === 3) {
          // Normalise transport failures so callers never have to guess:
          // anything that is not a typed Brevo answer is a provider/network
          // outage from the caller's point of view.
          throw error instanceof BrevoError ? error : new BrevoError(`Could not reach Brevo: ${safeError(error)}`, "brevo_unavailable");
        }
        await deliveryRef.update({ attempts: attempt + 1, updatedAt: FieldValue.serverTimestamp() }).catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, attempt * 300 + Math.floor(Math.random() * 150)));
      }
    }
  } catch (error) {
    await deliveryRef.update({
      status: "failed",
      error: safeError(error),
      failedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }).catch(() => {});
    throw error;
  }

  // Brevo has accepted the message. A Firestore logging outage must not turn a
  // successful send into a failed one or cause a duplicate retry by the caller.
  try {
    await deliveryRef.update({
      status: "sent",
      providerMessageId: result.messageId || null,
      sentAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      error: FieldValue.delete(),
    });
  } catch (logError) {
    console.error(`CMT delivery log update failed for ${deliveryRef.id}: ${safeError(logError)}`);
  }
  return { deliveryId: deliveryRef.id, providerMessageId: result.messageId || null };
}

async function sendUserEmail({ userId, template = "transactional", data = {}, relatedId = null, relatedType = null }) {
  if (!userId) return { skipped: true, reason: "missing-user" };
  const user = await db().doc(`users/${userId}`).get();
  if (!user.exists || !user.data().email) return { skipped: true, reason: "missing-email" };
  const renderers = { transactional: templates.transactionalEmail, receipt: templates.receiptEmail };
  const renderer = renderers[template] || templates[template];
  if (typeof renderer !== "function") throw new Error(`Unknown email template: ${template}`);
  const message = renderer(data);
  return sendBrevoEmail({
    to: user.data().email,
    subject: message.subject,
    html: message.html,
    text: message.text,
    userId,
    template,
    relatedId,
    relatedType,
  });
}

async function sendOtpEmail({ uid, email, purpose, code, name = "" }) {
  const message = templates.otpEmail({ code, purpose, name });
  return sendBrevoEmail({
    to: email,
    subject: message.subject,
    html: message.html,
    text: message.text,
    userId: uid,
    template: `otp_${purpose}`,
    purpose,
    relatedType: "otp",
  });
}

module.exports = { brevoSecrets, sendBrevoEmail, sendUserEmail, sendOtpEmail, safeError, BrevoError, brevoConfigStatus, cleanValue };
