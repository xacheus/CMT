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

function safeError(error) {
  return String(error?.message || error || "Unknown email delivery error").slice(0, 500);
}

/** Send through Brevo's transactional API. The API key is read only from the backend secret. */
async function sendBrevoEmail({ to, subject, html, text, userId = null, template = "transactional", relatedId = null, relatedType = null, purpose = null }) {
  if (!to) throw new Error("An email recipient is required");
  const deliveryRef = db().collection("email_deliveries").doc();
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

  let result;
  try {
    const apiKey = brevoApiKey.value();
    const senderEmail = brevoSenderEmail.value();
    const senderName = brevoSenderName.value() || "CMT — Chama Mobility Transport";
    if (!apiKey || !senderEmail) throw new Error("Brevo is not configured. Set BREVO_API_KEY and BREVO_SENDER_EMAIL in the backend environment.");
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
        const error = new Error(`Brevo API ${response.status}: ${responseBody.message || "Request failed"}`);
        error.status = response.status;
        throw error;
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
        if (!temporary || attempt === 3) throw error;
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

module.exports = { brevoSecrets, sendBrevoEmail, sendUserEmail, sendOtpEmail, safeError };
