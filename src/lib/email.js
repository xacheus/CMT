import { app } from "./firebase";

let functionsModulePromise;

async function callEmailFunction(name, data = {}) {
  // Keep the Functions SDK out of the initial authentication bundle. The dynamic
  // import is cached by the browser and loaded only for an actual OTP request.
  if (!functionsModulePromise) functionsModulePromise = import("firebase/functions");
  const functionsModule = await functionsModulePromise;
  const functions = functionsModule.getFunctions(app);
  const callable = functionsModule.httpsCallable(functions, name);
  const result = await callable(data);
  return result.data;
}

export const requestEmailVerificationOtp = () => callEmailFunction("requestEmailVerificationOtp");
export const verifyEmailOtp = (code) => callEmailFunction("verifyEmailOtp", { code });
export const requestPasswordResetOtp = (email) => callEmailFunction("requestPasswordResetOtp", { email });
export const verifyPasswordResetOtp = ({ email, code, newPassword }) => callEmailFunction("verifyPasswordResetOtp", { email, code, newPassword });
export const requestEmailLoginOtp = (email) => callEmailFunction("requestEmailLoginOtp", { email });
export const verifyEmailLoginOtp = ({ email, code }) => callEmailFunction("verifyEmailLoginOtp", { email, code });
// Admin-only Brevo configuration check (see EMAIL_SETUP.md). Defaults to the admin's own email.
export const testBrevoEmail = (email) => callEmailFunction("testBrevoEmail", email ? { email } : {});
