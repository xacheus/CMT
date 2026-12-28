import { app } from "./firebaseApp.js";

let functionsModulePromise;

/**
 * Turn a callable-function failure into a message a passenger/driver can act
 * on. Backend configuration problems (missing Brevo key/sender, unverified
 * sender) arrive as failed-precondition with an explanation from the server;
 * transport problems arrive as unavailable/deadline-exceeded/internal and
 * must never be shown to the user as a bare "INTERNAL". Technical detail
 * stays in the Firebase Functions logs.
 */
export function friendlyEmailError(error) {
  const code = String(error?.code || "");
  if (code === "functions/internal" || code === "internal") {
    return "CMT email service hit an unexpected problem and no code was sent. Please try again in a few minutes; if it keeps happening, contact CMT support.";
  }
  if (["functions/unavailable", "unavailable", "functions/deadline-exceeded", "functions/network-request-failed"].includes(code)) {
    return "CMT email service is temporarily unavailable and no code was sent. Please try again in a few minutes.";
  }
  // Configuration and account errors arrive as failed-precondition with an
  // actionable server-side message (missing Brevo config, deleted account,
  // missing OTP pepper, etc.). Show it verbatim.
  if (code === "functions/failed-precondition" || code === "failed-precondition") {
    const message = String(error?.message || "").trim();
    if (message) return message;
    return "CMT email service is not ready yet. Please contact CMT support.";
  }
  // Rate-limit and quota errors: show the server message or a short fallback.
  if (code === "functions/resource-exhausted" || code === "resource-exhausted") {
    const message = String(error?.message || "").trim();
    if (message) return message;
    return "Too many requests. Please wait a moment and try again.";
  }
  // Validation errors (invalid email, bad code format, etc.).
  if (code === "functions/invalid-argument" || code === "invalid-argument") {
    const message = String(error?.message || "").trim();
    if (message) return message;
    return "Please check your entry and try again.";
  }
  // Account lookup failures (deleted account, UID mismatch).
  if (code === "functions/not-found" || code === "not-found") {
    const message = String(error?.message || "").trim();
    if (message) return message;
    return "This account could not be found. Please sign in again.";
  }
  const message = String(error?.message || "").trim();
  if (message && !/^internal\b/i.test(message)) return message;
  return "CMT email service is unavailable right now and no code was sent. Please try again in a few minutes.";
}

async function callEmailFunction(name, data = {}) {
  // Keep the Functions SDK out of the initial authentication bundle. The dynamic
  // import is cached by the browser and loaded only for an actual OTP request.
  if (!functionsModulePromise) functionsModulePromise = import("firebase/functions");
  const functionsModule = await functionsModulePromise;
  const functions = functionsModule.getFunctions(app);
  // 30s ceiling: a hung request must fail into a retryable message, not an
  // endless spinner. OTP issuance is cooldown-protected server-side, so a
  // retry after a timeout cannot spam the mailbox.
  const callable = functionsModule.httpsCallable(functions, name, { timeout: 30000 });
  try {
    const result = await callable(data);
    return result.data;
  } catch (error) {
    throw new Error(friendlyEmailError(error));
  }
}

export const requestEmailVerificationOtp = () => callEmailFunction("requestEmailVerificationOtp");
export const verifyEmailOtp = (code) => callEmailFunction("verifyEmailOtp", { code });
export const requestPasswordResetOtp = (email) => callEmailFunction("requestPasswordResetOtp", { email });
export const verifyPasswordResetOtp = ({ email, code, newPassword }) => callEmailFunction("verifyPasswordResetOtp", { email, code, newPassword });
export const requestEmailLoginOtp = (email) => callEmailFunction("requestEmailLoginOtp", { email });
export const verifyEmailLoginOtp = ({ email, code }) => callEmailFunction("verifyEmailLoginOtp", { email, code });
// Admin-only Brevo configuration check (see EMAIL_SETUP.md). Defaults to the admin's own email.
export const testBrevoEmail = (email) => callEmailFunction("testBrevoEmail", email ? { email } : {});
// Admin-only presence diagnostics: which of BREVO_API_KEY / BREVO_SENDER_EMAIL / CMT_OTP_PEPPER are actually set on the deployed Functions (never values).
export const brevoConfigStatus = () => callEmailFunction("brevoConfigStatus");
