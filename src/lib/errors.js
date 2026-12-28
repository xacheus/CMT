/**
 * Customer-facing error wording.
 *
 * Rules:
 *  - Never show SDK, provider, hosting or database wording to a customer.
 *  - Never show a stack trace, an endpoint or an API key.
 *  - Keep messages honest: a failure is never described as a success, and an
 *    unconfirmed booking/payment is never described as confirmed.
 *
 * Technical detail is logged to the browser console (for support) and to the
 * server logs; it never reaches the interface.
 */

const GENERIC = "We couldn't complete that request. Please try again.";
const NETWORK = "CMT could not reach the service just now. Please try again.";
const ACCESS = "You don't have permission to do that. If this is unexpected, contact CMT support.";

export const AUTH_MESSAGES = {
  "auth/invalid-credential": "The email or password is not correct.",
  "auth/wrong-password": "The email or password is not correct.",
  "auth/user-not-found": "The email or password is not correct.",
  "auth/invalid-email": "Enter a valid email address.",
  "auth/missing-password": "Enter your password.",
  "auth/weak-password": "Choose a stronger password (at least 8 characters).",
  "auth/password-does-not-meet-requirements": "Choose a stronger password (at least 8 characters, with a number).",
  "auth/email-already-in-use": "This email already has a CMT account. Sign in instead, or reset your password.",
  "auth/too-many-requests": "Too many attempts. Wait a few minutes, or reset your password.",
  "auth/network-request-failed": "CMT is having trouble connecting. Please try again.",
  "auth/user-disabled": "This account has been disabled. Contact CMT support.",
  "auth/requires-recent-login": "Please sign in again to continue.",
  "auth/operation-not-allowed": "This sign-in method is not available. Contact CMT support.",
  "auth/invalid-custom-token": "That sign-in code is no longer valid. Request a new one.",
  "auth/code-expired": "That code has expired. Request a new one.",
  "auth/internal-error": "CMT sign-in hit an unexpected problem. Please try again.",
};

/** Map an authentication failure to a CMT message. */
export function authMessage(error) {
  const code = String(error?.code || "");
  if (AUTH_MESSAGES[code]) return AUTH_MESSAGES[code];
  if (code.startsWith("auth/")) return "We couldn't sign you in. Check your details and try again.";
  return userMessage(error, "We couldn't sign you in. Check your details and try again.");
}

/**
 * Map any failure to a message that is safe to show. Our own errors (plain
 * messages such as "Prices have changed…") pass through unchanged; SDK and
 * transport wording is replaced.
 */
export function userMessage(error, fallback = GENERIC) {
  if (!error) return fallback;
  const code = String(error.code || "").toLowerCase();
  const raw = String(error.message || "").trim();

  if (code.startsWith("auth/")) return authMessage(error);
  if (code === "permission-denied" || /permission[_ -]?denied|insufficient permissions/i.test(raw)) return ACCESS;
  if (["unavailable", "deadline-exceeded", "network-request-failed", "aborted", "cancelled", "canceled"].includes(code)
    || /network|offline|connection|timed out|timeout|failed to fetch|load failed/i.test(raw)) return NETWORK;
  // Firestore missing index or query configuration errors.
  if (code === "failed-precondition" || /requires an index/i.test(raw)) {
    if (typeof console !== "undefined" && import.meta.env?.DEV) console.warn("CMT data service index or query error", error);
    return "CMT is updating its data service. Please try again in a moment.";
  }
  // Firestore resource limits (too many reads, document too large, etc.).
  if (code === "resource-exhausted") {
    return "CMT is experiencing high demand. Please try again in a few seconds.";
  }
  // Firestore not-found (document or collection doesn't exist).
  if (code === "not-found") {
    return "The requested data could not be found.";
  }
  // Firestore internal errors.
  if (code === "internal") {
    if (typeof console !== "undefined" && import.meta.env?.DEV) console.warn("CMT data service internal error", error);
    return fallback;
  }

  // Anything that looks like SDK/provider text is not shown verbatim.
  if (/^firebase:/i.test(raw) || /firestore|firebase|cloudinary|brevo|google maps|nominatim|openstreetmap|vercel/i.test(raw)) {
    if (typeof console !== "undefined" && import.meta.env?.DEV) console.warn("CMT handled an internal error", error);
    return fallback;
  }
  if (/^functions\//i.test(code)) return fallback;
  return raw || fallback;
}

/**
 * Whether an operation is worth retrying automatically (connection type
 * failures and temporary server-side issues). Used for bounded, jittered
 * retries; a permission error is never retried in a loop.
 */
export function isTransient(errorOrMessage) {
  const text = typeof errorOrMessage === "string" ? errorOrMessage : String(errorOrMessage?.message || "");
  const code = String(errorOrMessage?.code || "").toLowerCase();
  if (["unavailable", "deadline-exceeded", "aborted", "network-request-failed", "cancelled", "canceled", "resource-exhausted", "internal", "failed-precondition"].includes(code)) return true;
  return /network|offline|connection|timed out|timeout|taking longer|failed to fetch|load failed|unavailable/i.test(text);
}

/** Exponential backoff with jitter: 1.2s, 2.4s, … plus up to 40% random. */
export function backoffDelay(attempt, baseMs = 1200) {
  const base = baseMs * Math.pow(2, Math.max(0, attempt - 1));
  return Math.round(base + Math.random() * base * 0.4);
}
