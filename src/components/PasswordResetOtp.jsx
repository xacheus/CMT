import { useState } from "react";
import { signOutCurrentUser } from "../lib/firebaseApp.js";
import { requestPasswordResetOtp, verifyPasswordResetOtp } from "../lib/email";
import { ErrorBox, SuccessBox, Spinner } from "./ui";
import { userMessage } from "../lib/errors.js";

export default function PasswordResetOtp({ initialEmail = "", onDone, onCancel }) {
  const [email, setEmail] = useState(initialEmail), [code, setCode] = useState(""), [newPassword, setNewPassword] = useState(""), [confirm, setConfirm] = useState("");
  const [pending, setPending] = useState(false), [busy, setBusy] = useState(false), [err, setErr] = useState(""), [info, setInfo] = useState("");
  const request = async (event) => {
    event?.preventDefault(); setBusy(true); setErr(""); setInfo("");
    try {
      await requestPasswordResetOtp(email);
      setCode("");
      setPending(true);
      setInfo("If a CMT account exists for this email, a six-digit reset code has been sent. It expires in 5 minutes.");
    } catch (error) { setErr(userMessage(error)); } finally { setBusy(false); }
  };
  const reset = async (event) => {
    event.preventDefault();
    if (!/^\d{6}$/.test(code)) return setErr("Enter the six-digit reset code.");
    if (newPassword.length < 8) return setErr("Use a password of at least 8 characters.");
    if (newPassword !== confirm) return setErr("Passwords do not match.");
    setBusy(true); setErr("");
    try {
      await verifyPasswordResetOtp({ email, code, newPassword });
      await signOutCurrentUser().catch(() => {});
      onDone?.();
    } catch (error) { setErr(userMessage(error)); } finally { setBusy(false); }
  };
  return <div className="password-reset">
    <h3>Reset password with a code</h3>
    <p className="muted">Request a six-digit code by email, then choose a new password. No reset link is used.</p>
    <ErrorBox msg={err} /><SuccessBox msg={info} />
    <form className="form" onSubmit={pending ? reset : request}>
      <label>Email<input type="email" required value={email} onChange={(event) => setEmail(event.target.value)} disabled={pending} /></label>
      {pending && <>
        <label>Six-digit reset code<input required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))} placeholder="000000" /></label>
        <label>New password<input type="password" required minLength={8} maxLength={128} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} /></label>
        <label>Confirm new password<input type="password" required minLength={8} maxLength={128} value={confirm} onChange={(event) => setConfirm(event.target.value)} /></label>
      </>}
      <button className="btn primary block" disabled={busy}>{busy ? <Spinner /> : pending ? "Reset password" : "Send six-digit code"}</button>
    </form>
    <div className="row">{pending && <button type="button" className="link" onClick={request} disabled={busy}>Resend code</button>}<button type="button" className="link" onClick={onCancel}>Back to sign in</button></div>
  </div>;
}
