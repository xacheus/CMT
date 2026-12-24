import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { createUserWithEmailAndPassword, signInWithEmailAndPassword } from "firebase/auth";
import { deleteDoc, doc, setDoc, serverTimestamp, writeBatch } from "firebase/firestore";
import { auth } from "../lib/firebase";
import { db } from "../lib/firestore";
import { ErrorBox, SuccessBox, Spinner } from "../components/ui";
import { uploadToCloudinary, deleteFromCloudinary, FOLDERS } from "../lib/cloudinary";
import { Logo } from "../components/Layout";
import EmailVerificationPanel from "../components/EmailVerificationPanel";
import PasswordResetOtp from "../components/PasswordResetOtp";
import EmailLoginOtp from "../components/EmailLoginOtp";

// Change this date whenever the privacy policy or terms change in a way people must accept again.
const TERMS_VERSION = "2026-12-23";
const consentRecord = () => ({ termsVersion: TERMS_VERSION, termsAcceptedAt: serverTimestamp() });
const Consent = ({ children }) => <label className="check"><input type="checkbox" required /> <span>I agree to the <Link to="/terms" target="_blank">terms of service</Link> and to CMT using my personal data as described in the <Link to="/privacy" target="_blank">privacy policy</Link>{children}.</span></label>;

const AUTH_MESSAGES = {
  "auth/invalid-credential": "The email or password is not correct.",
  "auth/email-already-in-use": "This email already has a CMT account. Sign in instead, or reset your password.",
  "auth/too-many-requests": "Too many attempts. Wait a few minutes, or reset your password.",
  "auth/network-request-failed": "No connection. Check your internet and try again.",
  "auth/user-disabled": "This account has been disabled. Contact CMT support.",
};
const authMessage = (error) => AUTH_MESSAGES[error.code] || error.message;

const shell = (title, sub, children) => <div className="auth-wrap"><div className="card auth-card"><Logo /><h1>{title}</h1><p className="muted">{sub}</p>{children}</div></div>;

export function Login() {
  const [email, setEmail] = useState(""), [password, setPassword] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false), [info, setInfo] = useState("");
  const [resetOpen, setResetOpen] = useState(false), [emailOtpOpen, setEmailOtpOpen] = useState(false);
  const navigate = useNavigate();
  const submit = async (e) => { e.preventDefault(); setErr(""); setBusy(true); try { await signInWithEmailAndPassword(auth, email, password); navigate("/"); } catch (e2) { setErr(authMessage(e2)); } finally { setBusy(false); } };
  const openFlow = (flow) => { setErr(""); setInfo(""); setResetOpen(flow === "reset"); setEmailOtpOpen(flow === "email"); };
  return shell("Welcome back", "Sign in to CMT — your role is detected securely from your account.", <>
    <ErrorBox msg={err} /><SuccessBox msg={info} />
    {resetOpen ? <PasswordResetOtp initialEmail={email} onCancel={() => setResetOpen(false)} onDone={() => { setResetOpen(false); setInfo("Password reset successfully. Sign in with your new password."); }} />
      : emailOtpOpen ? <EmailLoginOtp initialEmail={email} onCancel={() => setEmailOtpOpen(false)} onDone={() => navigate("/")} />
      : <>
        <form onSubmit={submit} className="form"><label>Email<input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label><label>Password<input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label><button className="btn primary block" disabled={busy}>{busy ? <Spinner /> : "Sign in"}</button></form>
        <div className="row-between"><button className="link" onClick={() => openFlow("reset")}>Forgot password?</button><button className="link" onClick={() => openFlow("email")}>Email me a six-digit code</button></div>
      </>}
    <p className="muted center">New to CMT? <Link to="/register">Create a passenger account</Link> · <Link to="/driver-register">Apply as a driver</Link></p>
  </>);
}

export function Register() {
  const [f, setF] = useState({ fullName: "", email: "", phone: "", password: "" });
  const [err, setErr] = useState(""), [busy, setBusy] = useState(false), [registeredUser, setRegisteredUser] = useState(null); const navigate = useNavigate();
  const submit = async (e) => {
    e.preventDefault(); setErr(""); setBusy(true); let cred = null;
    try {
      cred = await createUserWithEmailAndPassword(auth, f.email, f.password);
      // Registration can only create a passenger or driver application, never an administrator.
      await setDoc(doc(db, "users", cred.user.uid), { uid: cred.user.uid, fullName: f.fullName, email: f.email, phone: f.phone, role: "user", status: "active", emailVerified: false, emailVerificationStatus: "unverified", ...consentRecord(), createdAt: serverTimestamp() });
      setRegisteredUser(cred.user);
    } catch (e2) {
      // Without a profile the account is unusable and would block a second attempt with the same email.
      if (cred?.user) await cred.user.delete().catch(() => {});
      setErr(authMessage(e2));
    } finally { setBusy(false); }
  };
  if (registeredUser) return shell("Verify your email", "Your passenger account is ready. Enter the six-digit code sent to your email to verify it.", <EmailVerificationPanel user={registeredUser} autoRequest onVerified={() => navigate("/")} />);
  return shell("Create your account", "Passenger account — cars, motos, bicycles & delivery.", <>
    <ErrorBox msg={err} /><form onSubmit={submit} className="form"><label>Full name<input required value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} /></label><label>Email<input type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label><label>Phone number (optional)<input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="+260 97X XXX XXX" /></label><label>Password<input type="password" required minLength={6} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></label><Consent /><button className="btn primary block" disabled={busy}>{busy ? <Spinner /> : "Create account"}</button></form>
    <p className="muted center">Already have an account? <Link to="/login">Sign in</Link></p>
  </>);
}

export function DriverRegister() {
  const [f, setF] = useState({ fullName: "", email: "", phone: "", password: "", nationalId: "", licenceNo: "", category: "car", plate: "", vehicleMake: "", vehicleModel: "", insuranceNo: "", paymentMethod: "mtn_momo", paymentAccount: "", emergencyContact: "" });
  const [photo, setPhoto] = useState(null), [vehiclePhoto, setVehiclePhoto] = useState(null), [docFile, setDocFile] = useState(null);
  const [progress, setProgress] = useState(0), [err, setErr] = useState(""), [busy, setBusy] = useState(false), [registeredUser, setRegisteredUser] = useState(null); const navigate = useNavigate();
  const submit = async (e) => {
    e.preventDefault(); setErr(""); setBusy(true); let cred = null; const uploaded = [];
    try {
      cred = await createUserWithEmailAndPassword(auth, f.email, f.password); const uid = cred.user.uid;
      await setDoc(doc(db, "users", uid), { uid, fullName: f.fullName, email: f.email, phone: f.phone, role: "driver", status: "active", emailVerified: false, emailVerificationStatus: "unverified", ...consentRecord(), createdAt: serverTimestamp() });
      const profilePhoto = photo ? await uploadToCloudinary(photo, FOLDERS.drivers, { onProgress: setProgress }) : null;
      if (profilePhoto) uploaded.push(profilePhoto.publicId);
      const vPhoto = vehiclePhoto ? await uploadToCloudinary(vehiclePhoto, FOLDERS.vehicles, { onProgress: setProgress }) : null;
      if (vPhoto) uploaded.push(vPhoto.publicId);
      const licence = docFile ? await uploadToCloudinary(docFile, FOLDERS.verification, { onProgress: setProgress }) : null;
      if (licence) uploaded.push(licence.publicId);
      const batch = writeBatch(db);
      batch.set(doc(db, "drivers", uid), {
        uid, fullName: f.fullName, email: f.email, phone: f.phone, nationalId: f.nationalId, licenceNo: f.licenceNo,
        category: f.category, plate: f.plate, vehicleMake: f.vehicleMake, vehicleModel: f.vehicleModel, insuranceNo: f.insuranceNo,
        paymentMethod: f.paymentMethod, paymentAccount: f.paymentAccount, emergencyContact: f.emergencyContact,
        profilePhotoUrl: profilePhoto?.url || "", profilePhotoPublicId: profilePhoto?.publicId || "", vehiclePhotoUrl: vPhoto?.url || "", vehiclePhotoPublicId: vPhoto?.publicId || "", licenceDocUrl: licence?.url || "", licenceDocPublicId: licence?.publicId || "",
        verificationStatus: "pending", isOnline: false, rating: 0, ratingCount: 0, tripsCompleted: 0, earnings: 0, createdAt: serverTimestamp(),
      });
      batch.set(doc(db, "vehicles", uid), { uid, driverId: uid, category: f.category, plate: f.plate, make: f.vehicleMake, model: f.vehicleModel, insuranceNo: f.insuranceNo, photoUrl: vPhoto?.url || "", photoPublicId: vPhoto?.publicId || "", verificationStatus: "pending", createdAt: serverTimestamp() });
      await batch.commit(); setRegisteredUser(cred.user);
    } catch (e2) {
      await Promise.all(uploaded.map((id) => deleteFromCloudinary(id).catch(() => {})));
      if (cred?.user) {
        await deleteDoc(doc(db, "users", cred.user.uid)).catch(() => {});
        await cred.user.delete().catch(() => {});
      }
      setErr(authMessage(e2));
    } finally { setBusy(false); }
  };
  if (registeredUser) return shell("Verify your email", "Your driver application was submitted. Verify your email with the six-digit code sent to you.", <EmailVerificationPanel user={registeredUser} autoRequest onVerified={() => navigate("/driver")} />);
  return shell("Driver application", "Uploads go to Cloudinary (never Firebase Storage). An admin verifies your documents before you can accept paid trips.", <>
    <ErrorBox msg={err} /><form onSubmit={submit} className="form">
      <label>Full name<input required value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} /></label><label>Email<input type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label><label>Phone<input required value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></label><label>Password<input type="password" required minLength={6} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></label>
      <label>National ID number<input required value={f.nationalId} onChange={(e) => setF({ ...f, nationalId: e.target.value })} /></label><label>Driving licence number<input value={f.licenceNo} onChange={(e) => setF({ ...f, licenceNo: e.target.value })} /></label>
      <label>Vehicle category<select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}><option value="car">Car / taxi</option><option value="moto">Motorbike</option><option value="bicycle">Bicycle</option><option value="delivery">Delivery courier</option></select></label><label>Vehicle make<input value={f.vehicleMake} onChange={(e) => setF({ ...f, vehicleMake: e.target.value })} /></label><label>Vehicle model<input value={f.vehicleModel} onChange={(e) => setF({ ...f, vehicleModel: e.target.value })} /></label><label>Vehicle registration (plate)<input value={f.plate} onChange={(e) => setF({ ...f, plate: e.target.value })} /></label><label>Insurance number (where applicable)<input value={f.insuranceNo} onChange={(e) => setF({ ...f, insuranceNo: e.target.value })} /></label>
      <label>Payment method<select value={f.paymentMethod} onChange={(e) => setF({ ...f, paymentMethod: e.target.value })}><option value="mtn_momo">MTN Mobile Money</option><option value="airtel_money">Airtel Money</option><option value="zamtel_money">Zamtel Money</option><option value="bank_transfer">Bank transfer</option></select></label><label>Payment account / merchant details<input value={f.paymentAccount} onChange={(e) => setF({ ...f, paymentAccount: e.target.value })} /></label><label>Emergency contact<input value={f.emergencyContact} onChange={(e) => setF({ ...f, emergencyContact: e.target.value })} /></label>
      <label>Profile photo<input type="file" accept="image/*" onChange={(e) => setPhoto(e.target.files[0])} /></label><label>Vehicle photo<input type="file" accept="image/*" onChange={(e) => setVehiclePhoto(e.target.files[0])} /></label><label>Licence / ID document photo<input type="file" accept="image/*" onChange={(e) => setDocFile(e.target.files[0])} /></label>
      {progress > 0 && <div className="progress"><span style={{ width: progress + "%" }} /></div>}<Consent>, including checking my identity documents and sharing my live location with passengers while I am online</Consent><button className="btn primary block" disabled={busy}>{busy ? <Spinner /> : "Submit application"}</button>
    </form><p className="muted center">Already applied? <Link to="/login">Sign in</Link></p>
  </>);
}
