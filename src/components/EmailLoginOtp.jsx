import { useState } from "react";
import { signInWithToken } from "../lib/firebaseApp.js";
import { requestEmailLoginOtp, verifyEmailLoginOtp } from "../lib/email";
import { ErrorBox, SuccessBox, Spinner } from "./ui";
import { userMessage } from "../lib/errors.js";

export default function EmailLoginOtp({ initialEmail = "", onDone, onCancel }) {
  const [email, setEmail] = useState(initialEmail), [code, setCode] = useState(""), [pending, setPending] = useState(false), [busy, setBusy] = useState(false), [err, setErr] = useState(""), [info, setInfo] = useState("");
  const request = async (event) => {
    event?.preventDefault(); setBusy(true); setErr(""); setInfo("");
    try {
      await requestEmailLoginOtp(email);
      setCode("");
      setPending(true);
      setInfo("If a CMT account exists for this email, a six-digit sign-in code has been sent. It expires in 5 minutes.");
    } catch (error) { setErr(userMessage(error)); } finally { setBusy(false); }
  };
  const verify = async (event) => {
    event.preventDefault();
    if (!/^\d{6}$/.test(code)) return setErr("Enter the six-digit sign-in code.");
    setBusy(true); setErr("");
    try {
      const { customToken } = await verifyEmailLoginOtp({ email, code });
      await signInWithToken(customToken);
      onDone?.();
    } catch (error) { setErr(userMessage(error)); } finally { setBusy(false); }
  };
  return <div className="email-login-otp">
    <h3>Sign in with an email code</h3>
    <p className="muted">Use a six-digit code instead of an email sign-in link.</p>
    <ErrorBox msg={err} /><SuccessBox msg={info} />
    <form className="form" onSubmit={pending ? verify : request}>
      <label>Email<input type="email" required value={email} onChange={(event) => setEmail(event.target.value)} disabled={pending} /></label>
      {pending && <label>Six-digit code<input required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))} placeholder="000000" /></label>}
      <button className="btn secondary block" disabled={busy}>{busy ? <Spinner /> : pending ? "Verify & sign in" : "Send six-digit code"}</button>
    </form>
    <div className="row">{pending && <button type="button" className="link" onClick={request} disabled={busy}>Resend code</button>}<button type="button" className="link" onClick={onCancel}>Back to sign in</button></div>
  </div>;
}
