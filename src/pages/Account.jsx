import { useEffect, useState } from "react";
import { doc, serverTimestamp, updateDoc, writeBatch } from "firebase/firestore";
import { Link } from "react-router-dom";
import { Trash2, User } from "lucide-react";
import { db } from "../lib/firestore";
import { useAuth } from "../context/AuthContext";
import { useFirestoreDocument } from "../lib/firestoreData";
import { deleteFromCloudinary, FOLDERS, uploadToCloudinary } from "../lib/cloudinary";
import { Badge, ErrorBox, Spinner, statusTone, SuccessBox } from "../components/ui";
import EmailVerificationPanel from "../components/EmailVerificationPanel";
import { userMessage } from "../lib/errors.js";
import { isOnline } from "../lib/network";
import { SERVICE_UNAVAILABLE, tryOfflineWrite } from "../lib/offlineQueue";

const PAYOUT_METHODS = [["mtn_momo", "MTN Mobile Money"], ["airtel_money", "Airtel Money"], ["zamtel_money", "Zamtel Money"], ["bank_transfer", "Bank transfer"]];

function DriverDetails() {
  const { user, profile } = useAuth();
  const request = useFirestoreDocument(`drivers/${user.uid}`), driver = request.data;
  const [form, setForm] = useState(null), [msg, setMsg] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  useEffect(() => {
    if (driver) setForm({ phone: driver.phone || profile?.phone || "", emergencyContact: driver.emergencyContact || "", paymentMethod: driver.paymentMethod || "mtn_momo", paymentAccount: driver.paymentAccount || "" });
  }, [driver, profile?.phone]);
  const change = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const save = async () => {
    setBusy(true); setErr(""); setMsg("");
    try {
      // Passengers are shown the driver record's number, so both copies change together.
      const result = await tryOfflineWrite({
        uid: user.uid, kind: "driverDetails.update", payload: { driver: form }, label: "Driver contact details",
        run: () => {
          const batch = writeBatch(db);
          batch.update(doc(db, "drivers", user.uid), { ...form, updatedAt: serverTimestamp() });
          batch.update(doc(db, "users", user.uid), { phone: form.phone });
          return batch.commit();
        },
      });
      setMsg(result?.queued ? result.message : "Driver details updated.");
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(false); }
  };
  return <div className="card" style={{ maxWidth: 520 }}><div className="row-between"><h2>Driver details</h2>{driver && <Badge tone={statusTone(driver.verificationStatus)}>{driver.verificationStatus.replaceAll("_", " ")}</Badge>}</div>
    <ErrorBox msg={request.error} onRetry={request.retry} /><ErrorBox msg={err} /><SuccessBox msg={msg} />
    {request.loading && <p className="muted" role="status">Loading driver details…</p>}
    {driver && form && <><div className="form"><label>Phone<input value={form.phone} onChange={change("phone")} maxLength={40} /></label><label>Emergency contact<input value={form.emergencyContact} onChange={change("emergencyContact")} maxLength={120} /></label><label>Payout method<select value={form.paymentMethod} onChange={change("paymentMethod")}>{PAYOUT_METHODS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><label>Payout account<input value={form.paymentAccount} onChange={change("paymentAccount")} maxLength={120} /></label><button className="btn primary" onClick={save} disabled={busy || !form.phone.trim()}>{busy ? <Spinner /> : "Save driver details"}</button></div>
      <hr /><p><b>Name:</b> {driver.fullName}</p><p><b>National ID:</b> {driver.nationalId || "—"}</p><p><b>Licence:</b> {driver.licenceNo || "—"}</p><p><b>Vehicle:</b> {[driver.vehicleMake, driver.vehicleModel, driver.plate].filter(Boolean).join(" · ") || "—"} ({driver.category})</p><p className="muted">CMT checked these when reviewing your application. To change them, contact <Link to="/support">Support</Link>.</p></>}
  </div>;
}

function ProfileForm() {
  const { user, profile } = useAuth();
  const [name, setName] = useState(profile?.fullName || ""), [phone, setPhone] = useState(profile?.phone || ""), [photo, setPhoto] = useState(null), [msg, setMsg] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  useEffect(() => { setName(profile?.fullName || ""); setPhone(profile?.phone || ""); }, [profile]);
  const save = async () => {
    setBusy(true); setErr("");
    try {
      let patch = { fullName: name, phone };
      if (photo) {
        if (!isOnline()) throw new Error(SERVICE_UNAVAILABLE);
        const up = await uploadToCloudinary(photo, FOLDERS.passengers);
        patch = { ...patch, profilePhotoUrl: up.url, profilePhotoPublicId: up.publicId };
        if (profile?.profilePhotoPublicId) await deleteFromCloudinary(profile.profilePhotoPublicId).catch(() => {});
      }
      const result = await tryOfflineWrite({
        uid: user.uid, kind: "profile.update", payload: patch, label: "Profile details",
        run: () => updateDoc(doc(db, "users", user.uid), patch),
      });
      setMsg(result?.queued ? result.message : "Profile updated.");
      if (!result?.queued) setPhoto(null);
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(false); }
  };
  return <div className="card" style={{ maxWidth: 520 }}><SuccessBox msg={msg} /><ErrorBox msg={err} /><div className="form"><label>Full name<input value={name} onChange={(e) => setName(e.target.value)} /></label><label>Phone<input value={phone} onChange={(e) => setPhone(e.target.value)} /></label><label>Email<input value={user?.email || ""} readOnly /></label><label>Profile photograph<input type="file" accept="image/*" onChange={(e) => setPhoto(e.target.files[0])} /></label><button className="btn primary" onClick={save} disabled={busy}>{busy ? <Spinner /> : "Save changes"}</button></div></div>;
}

export default function AccountPage() {
  const { user, profile, role, logout } = useAuth();
  const [err, setErr] = useState("");
  const del = async () => {
    if (!confirm("Delete your CMT account? You will be signed out and will no longer be able to use it.")) return;
    try { await updateDoc(doc(db, "users", user.uid), { status: "deleted", deletedAt: serverTimestamp() }); await logout(); } catch (e) { setErr(userMessage(e)); }
  };
  return <div className="page"><h1><User size={24} /> Account</h1><ErrorBox msg={err} /><EmailVerificationPanel user={user} profile={profile} />
    <div className="card quick-links"><h2>Quick links</h2><div className="row">
      <Link className="btn ghost sm" to="/notifications">Notifications</Link><Link className="btn ghost sm" to="/support">Support</Link>
      {role === "user" && <><Link className="btn ghost sm" to="/history">My trips</Link><Link className="btn ghost sm" to="/deliveries">Deliveries</Link><Link className="btn ghost sm" to="/wallet">Wallet &amp; payments</Link></>}
      {role === "driver" && <><Link className="btn ghost sm" to="/driver/requests">Requests</Link><Link className="btn ghost sm" to="/driver/trips">Trips</Link><Link className="btn ghost sm" to="/driver/deliveries">Deliveries</Link><Link className="btn ghost sm" to="/driver/earnings">Earnings</Link></>}
      {role === "admin" && <Link className="btn ghost sm" to="/admin">Admin dashboard</Link>}
    </div></div>
    {role === "driver" ? <DriverDetails /> : <ProfileForm />}
    {role !== "admin" && <div className="card" style={{ maxWidth: 520 }}><h2>Your data</h2><p className="muted">Deleting your account blocks it and signs you out. CMT keeps trip and payment records as explained in the <Link to="/privacy">privacy policy</Link>. To get a copy of your data, or to have it erased, contact <Link to="/support">Support</Link>.</p><button className="btn danger-ghost" onClick={del}><Trash2 size={15} /> Delete account</button></div>}
  </div>;
}
