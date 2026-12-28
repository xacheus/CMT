// Firebase Cloud Functions stub: OTP/email flows are not exercised during
// capture; any callable reports an unavailable error the app already handles.
export function getFunctions() { return { __stub: true }; }
export function httpsCallable() {
  return async () => {
    const error = new Error("Cloud functions are disabled in capture builds");
    error.code = "functions/unavailable";
    throw error;
  };
}
export function connectFunctionsEmulator() {}
