import { app, getCurrentIdToken } from "./firebaseApp.js";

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

async function callEmailFunctionRaw(name, data = {}) {
  // Keep the Functions SDK out of the initial authentication bundle. The dynamic
  // import is cached by the browser and loaded only for an actual OTP request.
  if (!functionsModulePromise) functionsModulePromise = import("firebase/functions");
  const functionsModule = await functionsModulePromise;
  const functions = functionsModule.getFunctions(app);
  // 30s ceiling: a hung request must fail into a retryable message, not an
  // endless spinner. OTP issuance is cooldown-protected server-side, so a
  // retry after a timeout cannot spam the mailbox.
  const callable = functionsModule.httpsCallable(functions, name, { timeout: 30000 });
  const result = await callable(data);
  return result.data;
}

async function callEmailFunction(name, data = {}) {
  try {
    return await callEmailFunctionRaw(name, data);
  } catch (error) {
    throw new Error(friendlyEmailError(error));
  }
}

/**
 * Deployment-side fallback for email verification.
 *
 * The primary OTP backend and this site run on different hosts, which
 * share no configuration. When the primary backend reports it is not
 * configured (or is unavailable), the same-host endpoint
 * (/api/email-otp) can still send the code using this deployment's own
 * server configuration — no new credentials, no user action. Validation
 * errors (wrong/expired code, cooldown) never fall back: they are real
 * answers, and falling back would double-send or bypass limits.
 */
const FALLBACK_CODES = new Set([
  "functions/failed-precondition", "failed-precondition",
  "functions/internal", "internal",
  "functions/unavailable", "unavailable",
  "functions/deadline-exceeded", "deadline-exceeded",
]);
const isFallbackEligible = (error) => FALLBACK_CODES.has(String(error?.code || ""));
const OTP_TOKEN_KEY = "cmt:otp:email_verification";
const storeOtpToken = (token) => { try { if (token) sessionStorage.setItem(OTP_TOKEN_KEY, token); } catch { /* private mode: stateless verify will ask for a new code */ } };
const readOtpToken = () => { try { return sessionStorage.getItem(OTP_TOKEN_KEY) || ""; } catch { return ""; } };
const clearOtpToken = () => { try { sessionStorage.removeItem(OTP_TOKEN_KEY); } catch { /* optional */ } };

async function callDeploymentEmailOtp(payload) {
  const idToken = await getCurrentIdToken(true).catch(() => "");
  const response = await fetch("/api/email-otp", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}) },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));
  // Success must be confirmed by the endpoint itself: a rewritten/HTML answer
  // (or any body without ok:true) must never be reported as "code sent".
  if (!response.ok || data?.ok !== true) {
    const failure = new Error(String(data?.error || "CMT email service is unavailable right now and no code was sent. Please try again in a few minutes."));
    failure.code = String(data?.code || (response.ok ? "unconfirmed" : `http_${response.status}`));
    throw failure;
  }
  return data;
}

/** The endpoint's own wording is preferred when it knows something the
 *  primary backend did not — except for a missing session, which is not a
 *  re-send problem the person in front of the screen can act on. */
const usableFallbackMessage = (fallbackError) => (fallbackError?.code === "unauthenticated" ? "" : String(fallbackError?.message || "").trim());

export async function requestEmailVerificationOtp() {
  try {
    const result = await callEmailFunctionRaw("requestEmailVerificationOtp");
    // A code issued by the primary backend must be verified there, so a token
    // left over from an earlier same-host issue must not answer for it.
    clearOtpToken();
    return result;
  } catch (error) {
    if (!isFallbackEligible(error)) throw new Error(friendlyEmailError(error));
    try {
      const result = await callDeploymentEmailOtp({ action: "request", purpose: "email_verification" });
      if (result?.otpToken) storeOtpToken(result.otpToken);
      return result;
    } catch (fallbackError) {
      // The same-host endpoint sends with this deployment's own configuration,
      // so it knows why nothing was sent (not configured, sender rejected,
      // provider outage) and only ever answers with safe CMT wording. Prefer
      // that actionable message over the generic primary-backend one.
      throw new Error(usableFallbackMessage(fallbackError) || friendlyEmailError(error));
    }
  }
}

/** Codes that mean "this backend does not know this code" rather than "back
 *  off": a code issued by the same-host endpoint lands here when the primary
 *  callable is reachable again, so the endpoint that issued it must get a
 *  chance to answer before the user is told the code is invalid. Attempt
 *  limits and account problems are deliberately excluded. */
const CODE_REJECTED_CODES = new Set(["functions/invalid-argument", "invalid-argument", "functions/failed-precondition", "failed-precondition"]);

export async function verifyEmailOtp(code) {
  try {
    const result = await callEmailFunctionRaw("verifyEmailOtp", { code });
    clearOtpToken();
    return result;
  } catch (error) {
    const otpToken = readOtpToken();
    if (!isFallbackEligible(error) && !(otpToken && CODE_REJECTED_CODES.has(String(error?.code || "")))) {
      throw new Error(friendlyEmailError(error));
    }
    if (!otpToken) throw new Error(friendlyEmailError(error));
    try {
      const result = await callDeploymentEmailOtp({ action: "verify", purpose: "email_verification", code, otpToken });
      clearOtpToken();
      return result;
    } catch (fallbackError) {
      // A wrong/expired code answer from the fallback is the real answer;
      // the fallback only ever returns safe CMT wording.
      throw new Error(usableFallbackMessage(fallbackError) || friendlyEmailError(error));
    }
  }
}
export const requestPasswordResetOtp = (email) => callEmailFunction("requestPasswordResetOtp", { email });
export const verifyPasswordResetOtp = ({ email, code, newPassword }) => callEmailFunction("verifyPasswordResetOtp", { email, code, newPassword });
export const requestEmailLoginOtp = (email) => callEmailFunction("requestEmailLoginOtp", { email });
export const verifyEmailLoginOtp = ({ email, code }) => callEmailFunction("verifyEmailLoginOtp", { email, code });
// Admin-only Brevo configuration check (see EMAIL_SETUP.md). Defaults to the admin's own email.
export const testBrevoEmail = (email) => callEmailFunction("testBrevoEmail", email ? { email } : {});
// Admin-only presence diagnostics: which of BREVO_API_KEY / BREVO_SENDER_EMAIL / CMT_OTP_PEPPER are actually set on the deployed Functions (never values).
export const brevoConfigStatus = () => callEmailFunction("brevoConfigStatus");
