import { useEffect, useRef, useState } from "react";
import { addDoc, collection, doc, getDocs, query, runTransaction, serverTimestamp, setDoc, updateDoc, where, writeBatch } from "firebase/firestore";
import { useNavigate } from "react-router-dom";
import { db } from "../lib/firebase";
import { useAuth } from "../context/AuthContext";
import { CATEGORIES, getPricingRules, calcFare, haversineKm, genRef, genPin, fmtZMW, notify, getPaymentSettings, PAYMENT_METHODS } from "../lib/domain";
import MapView from "../components/MapView";
import PlaceSearch from "../components/PlaceSearch";
import { calculateRoute } from "../lib/maps";
import { CategoryIcon, Empty, ErrorBox, SuccessBox, Spinner, Badge, statusTone, fmtDate } from "../components/ui";
import { uploadToCloudinary, FOLDERS, deleteFromCloudinary } from "../lib/cloudinary";
import { MapPin, Navigation, X, Star, CreditCard, Package, History, Wallet, User, LifeBuoy, Bell, Trash2, Save, Phone } from "lucide-react";
import PushToggle from "../components/PushToggle";
import EmailVerificationPanel from "../components/EmailVerificationPanel";
import { useAsyncData, useFirestoreCollection, useFirestoreDocument } from "../lib/firestoreData";
import { isLowData } from "../lib/network";

const CHAMA = { lat: -11.8333, lng: 31.9167 }; // Chama, Zambia
const ACTIVE = ["requested", "accepted", "arriving_at_pickup", "arrived_at_pickup", "in_progress"];
const byNewest = (a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0);

export default function PassengerHome() {
  const { user, profile } = useAuth(); const navigate = useNavigate();
  const [cat, setCat] = useState("car");
  const [pickup, setPickup] = useState(null), [dest, setDest] = useState(null), [destName, setDestName] = useState("");
  const [fare, setFare] = useState(null), [routeInfo, setRouteInfo] = useState(null);
  const [err, setErr] = useState(""), [info, setInfo] = useState(""), [busy, setBusy] = useState(false);
  const [rating, setRating] = useState(5), [payMethod, setPayMethod] = useState("cash"), [payRef, setPayRef] = useState(""), [proof, setProof] = useState(null);
  const pricingRequest = useAsyncData(getPricingRules, []);
  const paymentRequest = useAsyncData(getPaymentSettings, []);
  // Newest 50 bookings only: everything this page needs (the active booking --
  // the lock guarantees it is the newest -- and the latest booking card) is
  // within that window, without streaming the passenger's whole history.
  const userBookings = useFirestoreCollection("bookings", [["passengerId", "==", user?.uid]], { enabled: !!user, orderBy: ["createdAt", "desc"], limitTo: 50 });
  const hasActiveBooking = userBookings.rows.some((b) => ACTIVE.includes(b.status));
  // The nearby-driver stream is only needed before a booking exists (once one
  // does, the assigned driver's single doc is tracked separately below) and is
  // paused in data-saver mode -- otherwise every GPS write by every online
  // driver is downloaded by every passenger with this page open.
  const driverLocations = useFirestoreCollection("driver_locations", [["isOnline", "==", true]], { enabled: !!user && !hasActiveBooking && !isLowData(), limitTo: 30 });
  const savedAddresses = useAsyncData(async () => {
    if (!user) return [];
    const snap = await getDocs(query(collection(db, "saved_addresses"), where("userId", "==", user.uid)));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort(byNewest);
  }, [user?.uid]);
  const pricing = pricingRequest.data, paySettings = paymentRequest.data;
  const bookings = [...userBookings.rows].sort(byNewest);
  const drivers = driverLocations.rows.filter((d) => d.isOnline && d.verificationStatus === "approved" && d.category === cat).slice(0, 20);
  const saved = savedAddresses.data || [];
  const watchRef = useRef(null);
  useEffect(() => {
    if (!navigator.geolocation) { setPickup(CHAMA); return; }
    const lowData = isLowData();
    navigator.geolocation.getCurrentPosition((p) => setPickup({ lat: p.coords.latitude, lng: p.coords.longitude }), () => setPickup(CHAMA), { enableHighAccuracy: !lowData, maximumAge: lowData ? 60000 : 10000, timeout: 10000 });
  }, []);
  useEffect(() => {
    let cancelled = false;
    if (pickup && dest) {
      setRouteInfo(null);
      calculateRoute(pickup, dest).then((info) => { if (!cancelled) setRouteInfo(info); }).catch(() => { if (!cancelled) setRouteInfo({ points: [pickup, dest], distanceKm: haversineKm(pickup, dest), durationMinutes: 10, source: "straight-line estimate" }); });
    } else setRouteInfo(null);
    return () => { cancelled = true; };
  }, [pickup?.lat, pickup?.lng, dest?.lat, dest?.lng]);
  useEffect(() => {
    if (pickup && dest && pricing) {
      const km = routeInfo?.distanceKm ?? haversineKm(pickup, dest), mins = Math.max(5, Math.round(routeInfo?.durationMinutes ?? (km / 30) * 60));
      setFare({ km: +km.toFixed(2), mins, amount: +calcFare(pricing[cat], km, mins).toFixed(2) });
    } else setFare(null);
  }, [pickup, dest, pricing, cat, routeInfo]);
  const activeBooking = bookings.find((b) => ACTIVE.includes(b.status));
  const booking = activeBooking || bookings[0];
  const pinRequest = useFirestoreDocument(booking?.id ? `booking_pins/${booking.id}` : null, { enabled: !!booking?.id });
  const trackedDriverRequest = useFirestoreDocument(booking?.driverId ? `driver_locations/${booking.driverId}` : null, { enabled: !!booking?.driverId });
  const tripPin = pinRequest.data?.pin || booking?.pin || "";
  const trackedDriver = trackedDriverRequest.data;
  const dataError = pricingRequest.error || paymentRequest.error || driverLocations.error || userBookings.error || savedAddresses.error || pinRequest.error || trackedDriverRequest.error;
  const dataLoading = pricingRequest.loading || paymentRequest.loading || driverLocations.loading || userBookings.loading || savedAddresses.loading || (booking && pinRequest.loading) || (booking?.driverId && trackedDriverRequest.loading);
  const retryData = () => { pricingRequest.retry(); paymentRequest.retry(); driverLocations.retry(); userBookings.retry(); savedAddresses.retry(); pinRequest.retry(); trackedDriverRequest.retry(); };

  const book = async () => {
    if (!pickup || !dest || !fare) return setErr("Set pickup and destination first.");
    setBusy(true); setErr(""); setInfo("");
    try {
      const pin = genPin(), ref = genRef("CMT"), bookingRef = doc(collection(db, "bookings")), lockRef = doc(db, "booking_locks", user.uid);
      const data = {
        ref, passengerId: user.uid, passengerName: profile?.fullName || "", passengerPhone: profile?.phone || "", category: cat, isDelivery: false,
        pickup, destination: dest, destinationName: destName, distanceKm: fare.km, etaMinutes: fare.mins,
        fare: fare.amount, commission: +(fare.amount * (pricing[cat]?.commissionRate || 0.15)).toFixed(2),
        status: "requested", pin: null, driverId: null, driverName: "", driverPhone: "", driverPlate: "", driverPhoto: "",
        paymentMethod: payMethod, paymentStatus: "pending", createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      };
      // A per-user lock makes concurrent double taps safe; drivers release it on completion.
      await runTransaction(db, async (tx) => {
        const lock = await tx.get(lockRef);
        if (lock.exists() && lock.data().status === "active") throw new Error("You already have an active booking. Complete or cancel it first.");
        tx.set(bookingRef, data);
        tx.set(lockRef, { passengerId: user.uid, bookingId: bookingRef.id, status: "active", createdAt: serverTimestamp() });
        tx.set(doc(db, "booking_pins", bookingRef.id), { bookingId: bookingRef.id, passengerId: user.uid, pin, createdAt: serverTimestamp() });
      });
      await notify(user.uid, "Booking confirmed", `Ref ${ref} — ${fmtZMW(fare.amount)}. Waiting for a driver.`).catch((error) => setErr(`Booking was created, but the notification could not be sent: ${error.message}`));
      setTripPin(pin);
      setInfo(`Booking ${ref} created. Your trip PIN is ${pin} — share it with your driver on arrival.`);
      setDest(null); setDestName("");
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const cancel = async () => {
    if (!activeBooking) return;
    try {
      await runTransaction(db, async (tx) => {
        const ref = doc(db, "bookings", activeBooking.id), snap = await tx.get(ref);
        if (!snap.exists() || !ACTIVE.includes(snap.data().status)) throw new Error("This booking is no longer active");
        const lockRef = doc(db, "booking_locks", user.uid), lock = await tx.get(lockRef);
        tx.update(ref, { status: "cancelled", cancelledBy: user.uid, updatedAt: serverTimestamp() });
        if (lock.exists() && lock.data().bookingId === activeBooking.id) tx.delete(lockRef);
      });
      setInfo("Booking cancelled.");
    } catch (e) { setErr(e.message); }
  };
  const saveAddress = async () => {
    if (!dest || !destName.trim()) return setErr("Enter a destination name and map location first.");
    try {
      const ref = await addDoc(collection(db, "saved_addresses"), { userId: user.uid, name: destName.trim(), ...dest, createdAt: serverTimestamp() });
      setSaved((current) => [...current, { id: ref.id, name: destName.trim(), ...dest }]);
      setInfo("Destination saved to your addresses.");
    } catch (e) { setErr(e.message); }
  };
  const submitPayment = async () => {
    if (!booking) return; setBusy(true); setErr("");
    try {
      if (!payRef.trim() && payMethod !== "cash") throw new Error("Enter your payment reference.");
      let proofUrl = "", proofPublicId = "";
      if (proof) { const up = await uploadToCloudinary(proof, FOLDERS.payments, {}); proofUrl = up.url; proofPublicId = up.publicId; }
      const paymentRef = doc(collection(db, "payments")), batch = writeBatch(db);
      batch.set(paymentRef, { bookingId: booking.id, ref: booking.ref, userId: user.uid, amount: booking.fare, method: payMethod, reference: payRef, proofUrl, proofPublicId, status: "pending", createdAt: serverTimestamp() });
      batch.update(doc(db, "bookings", booking.id), { paymentStatus: "pending", paymentMethod: payMethod, paymentReference: payRef });
      await batch.commit();
      setInfo("Payment submitted for verification. An admin will approve or reject it shortly."); setPayRef(""); setProof(null);
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const rate = async () => {
    if (!booking?.driverId) return;
    try {
      await setDoc(doc(db, "ratings", booking.id), { bookingId: booking.id, passengerId: user.uid, driverId: booking.driverId, stars: rating, createdAt: serverTimestamp() });
      // A trusted Firestore trigger validates the completed booking and updates the driver aggregate.
      setInfo("Thanks for rating your driver.");
    } catch (e) { setErr(e.message); }
  };
  const chooseCategory = (id) => { if (id === "delivery") navigate("/deliveries"); else setCat(id); };
  return <div className="page">
    <h1>Book your ride</h1><p className="muted">Every Ride. One Platform. Choose a service, set your route, and track your driver.</p>
    <ErrorBox msg={err} /><ErrorBox msg={dataError} onRetry={retryData} /><SuccessBox msg={info} />
    {dataLoading && <p className="muted" role="status">Loading booking data…</p>}
    <div className="grid-2">
      <div className="card"><h2>Where to?</h2>
        <div className="cats">{CATEGORIES.map((c) => <button key={c.id} className={cat === c.id ? "cat active" : "cat"} onClick={() => chooseCategory(c.id)}><CategoryIcon icon={c.icon} /><b>{c.label}</b><small>{c.desc}</small></button>)}</div>
        <div className="form">
          <label>Pickup (current location)<input readOnly value={pickup ? `${pickup.lat.toFixed(5)}, ${pickup.lng.toFixed(5)}` : "Detecting…"} /></label>
          <label>Destination name<input value={destName} onChange={(e) => setDestName(e.target.value)} placeholder="e.g. Chama Market, Hospital…" /></label>
          <PlaceSearch query={destName} onSelect={(p) => { setDest({ lat: p.lat, lng: p.lng }); setDestName(p.name); }} />
          <label>Destination (tap map to set)<input readOnly value={dest ? `${dest.lat.toFixed(5)}, ${dest.lng.toFixed(5)}` : "Tap the map"} /></label>
          <div className="row"><button type="button" className="btn ghost sm" onClick={saveAddress}><Save size={14} /> Save destination</button>{dest && <button type="button" className="btn ghost sm" onClick={() => { setDest(null); setDestName(""); }}><X size={14} /> Clear</button>}</div>
          <label>Payment method<select value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>{PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m.replaceAll("_", " ")}</option>)}</select></label>
          {payMethod !== "cash" && (paySettings?.instructions?.[payMethod] ? <div className="alert info">{paySettings.instructions[payMethod]}</div> : <div className="alert warn">Payment instructions have not been configured yet. Contact CMT support before paying.</div>)}
          {fare && <div className="fare-box"><span>{fare.km} km · ~{fare.mins} min (estimate)</span><b>{fmtZMW(fare.amount)}</b></div>}
          <button className="btn primary block lg" onClick={book} disabled={busy || !fare || !!activeBooking || dataLoading || !!dataError}>{busy ? <Spinner /> : activeBooking ? "Active booking in progress" : `Confirm ${CATEGORIES.find((c) => c.id === cat).label} booking`}</button>
        </div>
        {saved.length > 0 && <div className="recent"><h3>Saved addresses</h3>{saved.map((a) => <button key={a.id} className="chip" onClick={() => { setDest({ lat: a.lat, lng: a.lng }); setDestName(a.name); }}><MapPin size={13} /> {a.name}</button>)}</div>}
      </div>
      <div className="card map-card"><MapView center={pickup || CHAMA} markers={[{ ...(pickup || CHAMA), label: "Pickup" }, ...(dest ? [{ ...dest, label: "Destination" }] : []), ...(trackedDriver?.lat != null ? [{ lat: trackedDriver.lat, lng: trackedDriver.lng, label: "Your driver" }] : []), ...drivers.map((d) => ({ lat: d.lat, lng: d.lng, label: "Available driver" }))]} route={pickup && dest ? (routeInfo?.points || [pickup, dest]) : null} onMapClick={(p) => setDest(p)} /><p className="muted"><Navigation size={13} /> {activeBooking ? "Tracking your driver live." : `${drivers.length} nearby ${cat} driver(s) online and approved.`} Tap the map to set your destination.{routeInfo && ` Route: ${routeInfo.source}.`}</p></div>
    </div>
    {booking && <div className="card tracking">
      <div className="row-between"><h2>{ACTIVE.includes(booking.status) ? "Active" : "Latest"} booking · {booking.ref}</h2><Badge tone={statusTone(booking.status)}>{booking.status.replaceAll("_", " ")}</Badge></div>
      <p>Trip PIN: <b className="pin">{pinRequest.loading ? "Loading…" : tripPin || "Unavailable"}</b> — give this to your driver to start the trip.{!pinRequest.loading && !tripPin && <button className="link" onClick={pinRequest.retry}>Retry PIN</button>}</p>
      {booking.driverName && <p>Driver: <b>{booking.driverName}</b> · {booking.driverPlate} · {booking.driverPhone}</p>}
      {booking.status === "completed" && <><p>Trip completed. Fare: <b>{fmtZMW(booking.fare)}</b></p><div className="row"><label>Rate driver <select value={rating} onChange={(e) => setRating(+e.target.value)}>{[1, 2, 3, 4, 5].map((s) => <option key={s} value={s}>{s} stars</option>)}</select></label><button className="btn primary" onClick={rate}><Star size={15} /> Submit rating</button></div></>}
      {booking.paymentStatus !== "approved" && !["cancelled"].includes(booking.status) && <div className="pay-box"><h3><CreditCard size={16} /> Submit manual payment</h3><p className="muted">Pay {fmtZMW(booking.fare)} via {payMethod.replaceAll("_", " ")}, then submit your reference and proof if requested. An admin verifies every payment — nothing is auto-approved.</p><div className="form"><label>Payment reference<input value={payRef} onChange={(e) => setPayRef(e.target.value)} placeholder="e.g. MoMo transaction ID" /></label><label>Proof photo (Cloudinary)<input type="file" accept="image/*" onChange={(e) => setProof(e.target.files[0])} /></label><button className="btn primary" onClick={submitPayment} disabled={busy || (!payRef && payMethod !== "cash")}>{busy ? <Spinner /> : "Submit for verification"}</button></div></div>}
      {ACTIVE.includes(booking.status) && <button className="btn danger-ghost" onClick={cancel}><X size={15} /> Cancel booking</button>}
    </div>}
  </div>;
}

export function HistoryPage() {
  const { user } = useAuth();
  const request = useFirestoreCollection("bookings", [["passengerId", "==", user?.uid]], { enabled: !!user, orderBy: ["createdAt", "desc"], limitTo: 50 });
  const rows = [...request.rows].sort(byNewest);
  return <div className="page"><h1><History size={24} /> Ride history</h1><ErrorBox msg={request.error} onRetry={request.retry} />{request.loading ? <p className="muted" role="status">Loading ride history…</p> : request.error ? null : rows.length === 0 ? <Empty title="No trips yet" hint="Book your first ride from the home page." /> : <div className="table-wrap"><table><thead><tr><th>Ref</th><th>Service</th><th>Route</th><th>Fare</th><th>Status</th><th>Payment</th><th>Date</th></tr></thead><tbody>{rows.map((r) => <tr key={r.id}><td>{r.ref}</td><td>{r.category}</td><td>{r.destinationName || "—"}</td><td>{fmtZMW(r.fare)}</td><td><Badge tone={statusTone(r.status)}>{r.status.replaceAll("_", " ")}</Badge></td><td>{r.paymentStatus}</td><td>{fmtDate(r.createdAt)}</td></tr>)}</tbody></table></div>}</div>;
}

export function WalletPage() {
  const { user } = useAuth();
  const paymentsRequest = useFirestoreCollection("payments", [["userId", "==", user?.uid]], { enabled: !!user });
  // Payments stay unbounded because the page sums them into a balance total;
  // the transaction list below is display-only, so it is capped at the newest 50.
  const transactionsRequest = useFirestoreCollection("wallet_transactions", [["userId", "==", user?.uid]], { enabled: !!user, orderBy: ["createdAt", "desc"], limitTo: 50 });
  const walletRequest = useFirestoreDocument(user ? `wallets/${user.uid}` : null, { enabled: !!user });
  const pays = [...paymentsRequest.rows].sort(byNewest), transactions = [...transactionsRequest.rows].sort(byNewest), wallet = walletRequest.data;
  const dataError = paymentsRequest.error || transactionsRequest.error || walletRequest.error;
  const dataLoading = paymentsRequest.loading || transactionsRequest.loading || walletRequest.loading;
  const retryData = () => { paymentsRequest.retry(); transactionsRequest.retry(); walletRequest.retry(); };
  const [topup, setTopup] = useState({ amount: "", method: "mtn_momo", reference: "" }), [proof, setProof] = useState(null), [busy, setBusy] = useState(false), [msg, setMsg] = useState(""), [err, setErr] = useState("");
  const submitTopup = async () => {
    setBusy(true); setErr(""); setMsg("");
    try {
      const amount = Number(topup.amount);
      if (!amount || amount <= 0) throw new Error("Enter a valid top-up amount");
      if (topup.method !== "cash" && !topup.reference.trim()) throw new Error("Enter the payment reference");
      let proofUrl = "", proofPublicId = "";
      if (proof) { const up = await uploadToCloudinary(proof, FOLDERS.payments); proofUrl = up.url; proofPublicId = up.publicId; }
      await addDoc(collection(db, "payments"), { type: "wallet_topup", ref: genRef("TOP"), userId: user.uid, amount, method: topup.method, reference: topup.reference, proofUrl, proofPublicId, status: "pending", createdAt: serverTimestamp() });
      setMsg("Wallet top-up submitted for administrator verification. Your balance will not change until approval.");
      setTopup({ amount: "", method: "mtn_momo", reference: "" }); setProof(null);
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  return <div className="page"><h1><Wallet size={24} /> Wallet &amp; payments</h1><SuccessBox msg={msg} /><ErrorBox msg={err} /><ErrorBox msg={dataError} onRetry={retryData} />{dataLoading && <p className="muted" role="status">Loading wallet data…</p>}<div className="stats-grid"><div className="stat"><span>CMT wallet balance</span><b>{dataError || dataLoading ? "—" : fmtZMW(wallet?.balance || 0)}</b></div><div className="stat"><span>Approved manual payments</span><b>{dataError || dataLoading ? "—" : fmtZMW(pays.filter((p) => p.status === "approved").reduce((s, p) => s + p.amount, 0))}</b></div></div>
    <div className="card" style={{ maxWidth: 560 }}><h2>Manual wallet top-up</h2><p className="muted">Pay using the administrator-provided instructions, then submit the reference. Approval is manual and audited.</p><div className="form"><label>Amount (ZMW)<input type="number" min="0.01" step="0.01" value={topup.amount} onChange={(e) => setTopup({ ...topup, amount: e.target.value })} /></label><label>Payment method<select value={topup.method} onChange={(e) => setTopup({ ...topup, method: e.target.value })}>{PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m.replaceAll("_", " ")}</option>)}</select></label><label>Payment reference<input value={topup.reference} onChange={(e) => setTopup({ ...topup, reference: e.target.value })} /></label><label>Proof photo (Cloudinary)<input type="file" accept="image/*" onChange={(e) => setProof(e.target.files[0])} /></label><button className="btn primary" onClick={submitTopup} disabled={busy}>{busy ? <Spinner /> : "Submit top-up for verification"}</button></div></div>
    <h2>Payment records</h2>{dataError || dataLoading ? null : pays.length === 0 ? <Empty title="No payments yet" hint="Manual payments you submit will appear here with their verification status." /> : <div className="table-wrap"><table><thead><tr><th>Ref</th><th>Type</th><th>Amount</th><th>Method</th><th>Reference</th><th>Status</th><th>Date</th></tr></thead><tbody>{pays.map((p) => <tr key={p.id}><td>{p.ref}</td><td>{p.type === "wallet_topup" ? "Wallet top-up" : "Trip / delivery"}</td><td>{fmtZMW(p.amount)}</td><td>{p.method.replaceAll("_", " ")}</td><td>{p.reference || "—"}</td><td><Badge tone={statusTone(p.status)}>{p.status.replaceAll("_", " ")}</Badge></td><td>{fmtDate(p.createdAt)}</td></tr>)}</tbody></table></div>}
    <h2>Wallet transactions</h2>{dataError || dataLoading ? null : transactions.length === 0 ? <Empty title="No wallet transactions" /> : <div className="table-wrap"><table><thead><tr><th>Type</th><th>Amount</th><th>Date</th></tr></thead><tbody>{transactions.map((t) => <tr key={t.id}><td>{t.type}</td><td>{fmtZMW(t.amount)}</td><td>{fmtDate(t.createdAt)}</td></tr>)}</tbody></table></div>}
  </div>;
}

export function AccountPage() {
  const { user, profile, logout } = useAuth(); const [name, setName] = useState(profile?.fullName || ""), [phone, setPhone] = useState(profile?.phone || ""), [photo, setPhoto] = useState(null), [msg, setMsg] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  useEffect(() => { setName(profile?.fullName || ""); setPhone(profile?.phone || ""); }, [profile]);
  const save = async () => { setBusy(true); setErr(""); try { let patch = { fullName: name, phone }; if (photo) { const up = await uploadToCloudinary(photo, FOLDERS.passengers); patch = { ...patch, profilePhotoUrl: up.url, profilePhotoPublicId: up.publicId }; if (profile?.profilePhotoPublicId) await deleteFromCloudinary(profile.profilePhotoPublicId).catch(() => {}); } await updateDoc(doc(db, "users", user.uid), patch); setMsg("Profile updated."); setPhoto(null); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  const del = async () => { if (!confirm("Delete your CMT account? This soft-deletes your profile and blocks further access.")) return; try { await updateDoc(doc(db, "users", user.uid), { status: "deleted", deletedAt: serverTimestamp() }); await logout(); } catch (e) { setErr(e.message); } };
  return <div className="page"><h1><User size={24} /> Account</h1><SuccessBox msg={msg} /><ErrorBox msg={err} /><EmailVerificationPanel user={user} profile={profile} /><div className="card" style={{ maxWidth: 520 }}><div className="form"><label>Full name<input value={name} onChange={(e) => setName(e.target.value)} /></label><label>Phone<input value={phone} onChange={(e) => setPhone(e.target.value)} /></label><label>Email<input value={user?.email || ""} readOnly /></label><label>Profile photograph (Cloudinary)<input type="file" accept="image/*" onChange={(e) => setPhoto(e.target.files[0])} /></label><button className="btn primary" onClick={save} disabled={busy}>{busy ? <Spinner /> : "Save changes"}</button><hr /><p className="muted">Deleting an account is a soft delete for audit safety: your profile is blocked and you are signed out.</p><button className="btn danger-ghost" onClick={del}><Trash2 size={15} /> Delete account</button></div></div></div>;
}

export function SupportPage() {
  const { user } = useAuth(); const [f, setF] = useState({ subject: "", message: "", type: "support" }), [msg, setMsg] = useState(""), [err, setErr] = useState("");
  const send = async () => { setErr(""); try { if (!f.subject.trim() || !f.message.trim()) throw new Error("Subject and message are required."); await addDoc(collection(db, f.type === "complaint" ? "complaints" : "support_tickets"), { userId: user.uid, ...f, status: "open", createdAt: serverTimestamp() }); setMsg("Ticket submitted. Our team will respond shortly."); setF({ subject: "", message: "", type: "support" }); } catch (e) { setErr(e.message); } };
  return <div className="page"><h1><LifeBuoy size={24} /> Support</h1><SuccessBox msg={msg} /><ErrorBox msg={err} /><div className="card" style={{ maxWidth: 560 }}><div className="form"><label>Request type<select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}><option value="support">Support request</option><option value="complaint">Complaint</option></select></label><label>Subject<input value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /></label><label>Message<textarea rows={4} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} /></label><button className="btn primary" onClick={send}>Submit ticket</button></div></div><div className="card" style={{ maxWidth: 560 }}><h3><Phone size={16} /> Need urgent help?</h3><p className="muted">For an emergency, contact the local emergency services first. CMT support can then investigate the trip or delivery.</p></div></div>;
}

export function NotificationsPage() {
  const { user } = useAuth();
  const request = useFirestoreCollection("notifications", [["userId", "==", user?.uid]], { enabled: !!user, orderBy: ["createdAt", "desc"], limitTo: 100 });
  const [err, setErr] = useState("");
  const rows = [...request.rows].sort(byNewest);
  const markRead = async (id) => { setErr(""); try { await updateDoc(doc(db, "notifications", id), { read: true }); } catch (error) { setErr(error.message); } };
  return <div className="page"><h1><Bell size={24} /> Notifications</h1><PushToggle /><ErrorBox msg={err} /><ErrorBox msg={request.error} onRetry={request.retry} />{request.loading ? <p className="muted" role="status">Loading notifications…</p> : request.error ? null : rows.length === 0 ? <Empty title="No notifications" /> : rows.map((n) => <div key={n.id} className="card notif"><b>{n.title}</b><p>{n.body}</p><small className="muted">{fmtDate(n.createdAt)}</small><button className="link" onClick={() => markRead(n.id)}>Mark read</button></div>)}</div>;
}
