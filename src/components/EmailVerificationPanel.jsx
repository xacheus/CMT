import { useEffect, useRef, useState } from "react";
import { requestEmailVerificationOtp, verifyEmailOtp } from "../lib/email";
import { ErrorBox, SuccessBox, Spinner } from "./ui";
import { userMessage } from "../lib/errors.js";

export default function EmailVerificationPanel({ user, profile, autoRequest = false, onVerified }) {
  const [code, setCode] = useState(""), [pending, setPending] = useState(false), [busy, setBusy] = useState(false), [err, setErr] = useState(""), [info, setInfo] = useState(""), [justVerified, setJustVerified] = useState(false);
  const requested = useRef(false);
  // Firebase Auth may contain a legacy emailVerified flag from the old link
  // flow. CMT verification is intentionally sourced only from users/{uid},
  // which the trusted backend changes after validating the OTP.
  const verified = Boolean(profile?.emailVerified || justVerified);

  const request = async (event) => {
    event?.preventDefault();
    setBusy(true); setErr(""); setInfo("");
    try {
      const result = await requestEmailVerificationOtp();
      // The backend skips sending when the profile is already verified (for
      // example after verifying in another tab); show that state instead of
      // claiming a code was sent.
      if (result?.alreadyVerified) {
        setJustVerified(true);
        onVerified?.();
        return;
      }
      setCode("");
      setPending(true);
      setInfo(`A six-digit verification code was sent to ${user?.email || "your email"}. It expires in 5 minutes.`);
    } catch (error) { setErr(userMessage(error)); } finally { setBusy(false); }
  };
  useEffect(() => {
    if (autoRequest && user && !verified && !requested.current) {
      requested.current = true;
      request();
    }
    // The request ref prevents duplicate sends on rerenders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRequest, user?.uid]);

  const verify = async (event) => {
    event.preventDefault();
    if (!/^\d{6}$/.test(code)) return setErr("Enter the six-digit code from your email.");
    setBusy(true); setErr("");
    try {
      await verifyEmailOtp(code);
      if (user) await user.reload().catch(() => {});
      setJustVerified(true);
      setInfo("Email verified successfully.");
      onVerified?.();
    } catch (error) { setErr(userMessage(error)); } finally { setBusy(false); }
  };

  if (verified) return <SuccessBox msg="Your CMT email is verified." />;
  if (!user?.email && !profile?.email) return null;
  return <div className="email-otp">
    <h3>Email verification</h3>
    <p className="muted">Verify <b>{user?.email}</b> with a six-digit code. CMT never asks you to share this code.</p>
    <ErrorBox msg={err} /><SuccessBox msg={info} />
    <form className="form" onSubmit={pending ? verify : request}>
      {pending && <label>Six-digit code<input required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))} placeholder="000000" /></label>}
      <button className="btn primary block" disabled={busy}>{busy ? <Spinner /> : pending ? "Verify email" : "Send verification code"}</button>
    </form>
    <div className="row">{pending ? <><button type="button" className="link" onClick={request} disabled={busy}>Resend code</button><span className="muted">Codes expire after 5 minutes.</span></> : <button type="button" className="link" onClick={() => { setErr(""); setPending(true); }} disabled={busy}>I already have a code</button>}</div>
  </div>;
}
