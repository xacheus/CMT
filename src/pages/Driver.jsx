import { useEffect, useMemo, useRef, useState } from "react";
import { addDoc, arrayUnion, collection, doc, serverTimestamp, setDoc, updateDoc, runTransaction } from "firebase/firestore";
import { db } from "../lib/firebase";
import { useAuth } from "../context/AuthContext";
import { fmtZMW, notify, haversineKm } from "../lib/domain";
import { isLowData } from "../lib/network";
import { fmtDate, Badge, Empty, ErrorBox, SuccessBox, Spinner, statusTone } from "../components/ui";
import MapView from "../components/MapView";
import { Car, Bike, Package, MapPin, Navigation, Power, Wallet, Star, CheckCircle2, XCircle, Clock, ArrowRight, ShieldCheck, LifeBuoy, CreditCard } from "lucide-react";
import { useFirestoreCollection, useFirestoreDocument } from "../lib/firestoreData";

const CHAMA = { lat: -11.8333, lng: 31.9167 };
const eligible = (driver, item) => item.category === driver?.category || (item.isDelivery && ["delivery", "moto", "bicycle"].includes(driver?.category));

async function transition(collectionName, id, from, patch) {
  const ref = doc(db, collectionName, id);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Request not found");
    if (!from.includes(snap.data().status)) throw new Error(`Status is ${snap.data().status}; refresh and try again`);
    const data = snap.data();
    const releasesLock = (collectionName === "bookings" && ["completed", "cancelled"].includes(patch.status)) || (collectionName === "deliveries" && ["delivered", "cancelled"].includes(patch.status));
    const lockRef = releasesLock ? doc(db, collectionName === "bookings" ? "booking_locks" : "delivery_locks", data.passengerId) : null;
    const lock = lockRef ? await tx.get(lockRef) : null;
    tx.update(ref, { ...patch, updatedAt: serverTimestamp() });
    if (lock?.exists()) {
      const matches = collectionName === "bookings" ? lock.data().bookingId === id : lock.data().deliveryId === id;
      if (matches) tx.update(lockRef, { status: patch.status === "completed" || patch.status === "delivered" ? (collectionName === "bookings" ? "completed" : "delivered") : "cancelled", updatedAt: serverTimestamp() });
    }
  });
}

function useDriver() {
  const { user } = useAuth();
  const request = useFirestoreDocument(user ? `drivers/${user.uid}` : null, { enabled: !!user });
  const missing = !!user && !request.loading && !request.error && !request.exists;
  return { driver: request.data, error: request.error || (missing ? "Your driver profile was not found. Please contact CMT support or complete your application again." : ""), loading: request.loading, retry: request.retry };
}

function useLocationTracking(driver) {
  const { user } = useAuth();
  const [location, setLocation] = useState(null), [error, setError] = useState("");
  const watch = useRef(null);
  useEffect(() => {
    if (!user || !driver?.isOnline || driver?.verificationStatus !== "approved") {
      setLocation(null); setError(""); return;
    }
    if (!navigator.geolocation) { setError("This browser does not support location tracking."); return; }
    setError("");
    let disposed = false;
    let lastSavedAt = 0;
    let lastSavedLocation = null;
    const lowData = isLowData();
    const interval = lowData ? 60000 : 30000;
    const movementThresholdKm = lowData ? 0.05 : 0.025;
    const save = (p) => {
      if (disposed) return;
      const next = { lat: p.coords.latitude, lng: p.coords.longitude };
      const now = Date.now();
      const moved = lastSavedLocation ? haversineKm(lastSavedLocation, next) : Infinity;
      if (lastSavedLocation && now - lastSavedAt < interval && moved < movementThresholdKm) return;
      lastSavedAt = now; lastSavedLocation = next; setLocation(next);
      setDoc(doc(db, "driver_locations", user.uid), { uid: user.uid, ...next, category: driver.category, isOnline: true, verificationStatus: driver.verificationStatus, updatedAt: serverTimestamp() }, { merge: true })
        .then(() => { if (!disposed) setError(""); })
        .catch(() => { if (!disposed) setError("Live location could not be saved. Check your connection and permissions."); });
    };
    watch.current = navigator.geolocation.watchPosition(save, () => {
      if (!disposed) setError("Location permission or availability prevents live tracking. Allow location access and try again.");
    }, {
      enableHighAccuracy: !lowData, maximumAge: lowData ? 60000 : 30000, timeout: 20000,
    });
    return () => {
      disposed = true;
      if (watch.current != null) navigator.geolocation.clearWatch(watch.current);
      watch.current = null;
    };
  }, [user, driver?.isOnline, driver?.verificationStatus, driver?.category]);
  return { location, error };
}

function TripCard({ trip, driver, onChanged }) {
  const { user } = useAuth();
  const [pin, setPin] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState(""), [msg, setMsg] = useState("");
  const canAccept = driver?.verificationStatus === "approved" && driver?.isOnline && trip.status === "requested";
  const act = async (from, patch, message) => {
    setBusy(true); setErr("");
    try {
      await transition("bookings", trip.id, from, patch);
      if (message) setMsg(message);
      onChanged?.();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const accept = async () => {
    if (!canAccept) return setErr("Go online with an approved driver account to accept requests.");
    setBusy(true); setErr("");
    try {
      await transition("bookings", trip.id, ["requested"], {
        status: "accepted", driverId: user.uid, driverName: driver.fullName, driverPhone: driver.phone,
        driverPlate: driver.plate || "", driverPhoto: driver.profilePhotoUrl || "", acceptedAt: serverTimestamp(),
      });
      await notify(trip.passengerId, "Driver assigned", `${driver.fullName} accepted your booking ${trip.ref}.`, { bookingId: trip.id }).catch((error) => setErr(`Request was accepted, but the passenger notification could not be sent: ${error.message}`));
      setMsg("Request accepted. Navigate to the pickup and mark arrival when you get there.");
      onChanged?.();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const reject = async () => {
    if (!canAccept) return setErr("Go online with an approved driver account to reject requests.");
    setBusy(true); setErr("");
    try { await transition("bookings", trip.id, ["requested"], { rejectedDriverIds: arrayUnion(user.uid) }); setMsg("Request declined. It remains available to other eligible drivers."); onChanged?.(); }
    catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const verify = async () => {
    if (!pin.trim()) return setErr("Enter the passenger trip PIN.");
    await act(["arrived_at_pickup"], { status: "in_progress", pinVerified: true, pinAttempt: pin.trim(), startedAt: serverTimestamp() }, "PIN verified — trip started.");
  };
  return <div className="card trip-card">
    <div className="row-between"><div><b>{trip.ref}</b><span className="muted"> · {trip.category}</span></div><Badge tone={statusTone(trip.status)}>{trip.status.replaceAll("_", " ")}</Badge></div>
    <div className="route"><MapPin size={16} /><span>{trip.pickup?.lat?.toFixed(5)}, {trip.pickup?.lng?.toFixed(5)}</span><ArrowRight size={15} /><span>{trip.destinationName || `${trip.destination?.lat?.toFixed(5)}, ${trip.destination?.lng?.toFixed(5)}`}</span></div>
    <p className="muted">{trip.distanceKm} km · {fmtZMW(trip.fare)} · Passenger: {trip.passengerName || "CMT passenger"}</p>
    <ErrorBox msg={err} /><SuccessBox msg={msg} />
    {trip.status === "requested" && <div className="row"><button className="btn primary" disabled={!canAccept || busy} onClick={accept}>{busy ? <Spinner /> : <><CheckCircle2 size={16} /> Accept request</>}</button><button className="btn danger-ghost" disabled={!canAccept || busy} onClick={reject}><XCircle size={16} /> Reject</button></div>}
    {trip.status === "accepted" && <div className="row"><button className="btn secondary" onClick={() => act(["accepted"], { status: "arriving_at_pickup" }, "Driver is approaching pickup.")}>Mark approaching</button><button className="btn primary" onClick={() => act(["accepted", "arriving_at_pickup"], { status: "arrived_at_pickup", arrivedAt: serverTimestamp() }, "Marked arrived at pickup.")}>Mark arrived</button></div>}
    {trip.status === "arrived_at_pickup" && <div className="form inline-form"><label>Passenger trip PIN<input inputMode="numeric" maxLength={4} value={pin} onChange={(e) => setPin(e.target.value)} placeholder="4-digit PIN" /></label><button className="btn primary" onClick={verify} disabled={busy}>Verify PIN & start trip</button></div>}
    {trip.status === "in_progress" && <button className="btn primary" onClick={() => act(["in_progress"], { status: "completed", completedAt: serverTimestamp() }, "Trip completed. Earnings are now available.")}>Complete trip</button>}
    {trip.status === "completed" && <p className="success-text"><CheckCircle2 size={15} /> Completed · {fmtZMW(trip.fare)}</p>}
  </div>;
}

export default function DriverDashboard() {
  const { user, profile } = useAuth();
  const { driver, error: driverError, loading: driverLoading, retry: retryDriver } = useDriver();
  const { location, error: locationError } = useLocationTracking(driver);
  // Broadcast query: every online driver receives these. Cap at the newest 50
  // so the listener stays cheap as booking history grows.
  const requestsRequest = useFirestoreCollection("bookings", [["status", "==", "requested"]], { enabled: !!user, orderBy: ["createdAt", "desc"], limitTo: 50 });
  const assignedRequest = useFirestoreCollection("bookings", [["driverId", "==", user?.uid]], { enabled: !!user });
  const requests = requestsRequest.rows.filter((b) => eligible(driver, b) && !b.rejectedDriverIds?.includes(user?.uid));
  const assigned = assignedRequest.rows.filter((b) => ["accepted", "arriving_at_pickup", "arrived_at_pickup", "in_progress"].includes(b.status));
  const completed = assignedRequest.rows.filter((b) => b.status === "completed");
  const dataError = requestsRequest.error || assignedRequest.error;
  const dataLoading = requestsRequest.loading || assignedRequest.loading;
  const retryData = () => { requestsRequest.retry(); assignedRequest.retry(); };
  const [err, setErr] = useState(""), [msg, setMsg] = useState(""), [busy, setBusy] = useState(false);
  const today = useMemo(() => { const start = new Date(); start.setHours(0, 0, 0, 0); return completed.filter((b) => b.completedAt?.toDate && b.completedAt.toDate() >= start).reduce((sum, b) => sum + (b.fare || 0), 0); }, [completed]);
  const toggleOnline = async () => {
    if (!driver) return;
    if (driver.verificationStatus !== "approved") return setErr("Your driver application must be approved before you can go online.");
    if (driver.isOnline && assigned.length > 0) return setErr("Complete your current trip before going offline.");
    setBusy(true); setErr("");
    try {
      const next = !driver.isOnline;
      await updateDoc(doc(db, "drivers", user.uid), { isOnline: next, lastOnlineAt: serverTimestamp() });
      await setDoc(doc(db, "driver_locations", user.uid), { uid: user.uid, category: driver.category, isOnline: next, verificationStatus: driver.verificationStatus, ...(next && location ? location : {}), updatedAt: serverTimestamp() }, { merge: true });
      setMsg(next ? "You are online. Live location updates are active." : "You are offline. Location tracking has stopped.");
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const approved = driver?.verificationStatus === "approved";
  if (driverLoading || driverError) return <div className="page"><h1>Driver dashboard</h1><ErrorBox msg={driverError} onRetry={retryDriver} />{driverLoading && <p className="muted" role="status">Loading driver profile…</p>}</div>;
  return <div className="page">
    <div className="row-between"><div><h1>Driver dashboard</h1><p className="muted">Welcome, {driver?.fullName || profile?.fullName || "Driver"} · {driver?.category || "category"}</p></div><Badge tone={approved ? "success" : "warn"}>{driver?.verificationStatus || "loading"}</Badge></div>
    <ErrorBox msg={err} /><ErrorBox msg={dataError} onRetry={retryData} /><ErrorBox msg={locationError} /><SuccessBox msg={msg} />
    {dataLoading && <p className="muted" role="status">Loading driver trips…</p>}
    {!approved && <div className="alert warn"><ShieldCheck size={18} /> Your application is <b>{driver?.verificationStatus || "pending"}</b>. You can review your details, but paid requests unlock after CMT approves your documents.</div>}
    <div className="stats-grid">
      <div className="stat"><Power size={22} /><span>Availability</span><b>{driver?.isOnline ? "Online" : "Offline"}</b><button className="btn primary sm" onClick={toggleOnline} disabled={busy || !approved}>{busy ? <Spinner /> : driver?.isOnline ? "Go offline" : "Go online"}</button></div>
      <div className="stat"><Wallet size={22} /><span>Today's gross</span><b>{dataError ? "—" : fmtZMW(today)}</b><small>{dataError ? "—" : completed.length} completed trips</small></div>
      <div className="stat"><Star size={22} /><span>Rating</span><b>{driver?.rating || "—"}</b><small>{driver?.ratingCount || 0} ratings</small></div>
      <div className="stat"><Navigation size={22} /><span>Live location</span><b>{location ? "Sharing" : "Not sharing"}</b><small>Only while online</small></div>
    </div>
    <div className="grid-2">
      <section><h2>Incoming requests <span className="count">{dataError || dataLoading ? "—" : requests.length}</span></h2>{dataError || dataLoading ? null : requests.length === 0 ? <Empty title="No requests right now" hint="New nearby requests will appear here when you are online." /> : requests.map((r) => <TripCard key={r.id} trip={r} driver={driver} />)}</section>
      <section><h2>Current trip</h2>{dataError || dataLoading ? null : assigned.length === 0 ? <Empty title="No active trip" hint="Accept a request to see trip controls here." /> : assigned.map((r) => <TripCard key={r.id} trip={r} driver={driver} />)}<MapView center={location || driver?.lastLocation || CHAMA} markers={location ? [{ ...location, label: "You" }] : []} height={220} /></section>
    </div>
  </div>;
}

export function DriverTrips() {
  const { user } = useAuth();
  const { driver, error: driverError, loading: driverLoading, retry: retryDriver } = useDriver();
  const request = useFirestoreCollection("bookings", [["driverId", "==", user?.uid]], { enabled: !!user });
  const trips = [...request.rows].sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
  const error = driverError || request.error, loading = driverLoading || request.loading;
  const retry = () => { retryDriver(); request.retry(); };
  return <div className="page"><h1><Car size={24} /> Trip history</h1><p className="muted">All trips assigned to your driver account.</p><ErrorBox msg={error} onRetry={retry} />{loading ? <p className="muted" role="status">Loading trips…</p> : error ? null : trips.length === 0 ? <Empty title="No trips yet" /> : trips.map((t) => <TripCard key={t.id} trip={t} driver={driver} />)}</div>;
}

export function DriverEarnings() {
  const { user } = useAuth();
  const { driver, error: driverError, loading: driverLoading, retry: retryDriver } = useDriver();
  const tripsRequest = useFirestoreCollection("bookings", [["driverId", "==", user?.uid]], { enabled: !!user });
  const withdrawalsRequest = useFirestoreCollection("withdrawals", [["driverId", "==", user?.uid]], { enabled: !!user });
  const trips = tripsRequest.rows.filter((t) => t.status === "completed"), withdrawals = withdrawalsRequest.rows;
  const dataError = driverError || tripsRequest.error || withdrawalsRequest.error;
  const dataLoading = driverLoading || tripsRequest.loading || withdrawalsRequest.loading;
  const retryData = () => { retryDriver(); tripsRequest.retry(); withdrawalsRequest.retry(); };
  const [amount, setAmount] = useState(""), [period, setPeriod] = useState("all"), [err, setErr] = useState(""), [msg, setMsg] = useState(""), [busy, setBusy] = useState(false);
  const gross = trips.reduce((s, t) => s + (t.fare || 0), 0), commission = trips.reduce((s, t) => s + (t.commission || 0), 0), net = gross - commission;
  const withdrawn = withdrawals.filter((w) => w.status === "approved").reduce((s, w) => s + (w.amount || 0), 0);
  const available = Math.max(0, net - withdrawn);
  const reportTrips = trips.filter((t) => {
    if (period === "all") return true;
    const date = t.completedAt?.toDate ? t.completedAt.toDate() : t.createdAt?.toDate ? t.createdAt.toDate() : null;
    if (!date) return false;
    const since = new Date(); if (period === "daily") since.setDate(since.getDate() - 1); else if (period === "weekly") since.setDate(since.getDate() - 7); else since.setMonth(since.getMonth() - 1);
    return date >= since;
  });
  const reportGross = reportTrips.reduce((s, t) => s + (t.fare || 0), 0), reportCommission = reportTrips.reduce((s, t) => s + (t.commission || 0), 0);
  const request = async () => {
    setBusy(true); setErr("");
    try {
      const value = Number(amount);
      if (!value || value <= 0 || value > available) throw new Error(`Enter an amount between K 0.01 and ${fmtZMW(available)}`);
      await addDoc(collection(db, "withdrawals"), { driverId: user.uid, driverName: driver?.fullName || "", amount: value, status: "pending", createdAt: serverTimestamp() });
      setMsg("Withdrawal request submitted for administrator review."); setAmount("");
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  return <div className="page"><h1><Wallet size={24} /> Earnings</h1><ErrorBox msg={err} /><ErrorBox msg={dataError} onRetry={retryData} />{dataLoading && <p className="muted" role="status">Loading earnings…</p>}<SuccessBox msg={msg} />
    <label className="muted">Report period <select value={period} onChange={(e) => setPeriod(e.target.value)}><option value="all">All time</option><option value="daily">Last 24 hours</option><option value="weekly">Last 7 days</option><option value="monthly">Last 30 days</option></select></label>
    <div className="stats-grid"><div className="stat"><span>Gross earnings ({period})</span><b>{dataError || dataLoading ? "—" : fmtZMW(reportGross)}</b></div><div className="stat"><span>CMT commission ({period})</span><b>{dataError || dataLoading ? "—" : fmtZMW(reportCommission)}</b></div><div className="stat"><span>Net earnings ({period})</span><b>{dataError || dataLoading ? "—" : fmtZMW(reportGross - reportCommission)}</b></div><div className="stat"><span>Available balance</span><b>{dataError || dataLoading ? "—" : fmtZMW(available)}</b></div></div>
    <div className="grid-2"><div className="card"><h2>Request withdrawal</h2><p className="muted">Withdrawals are reviewed manually by CMT. No payment is marked paid automatically.</p><div className="form"><label>Amount (ZMW)<input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} /></label><button className="btn primary" onClick={request} disabled={busy || available <= 0 || dataLoading || !!dataError}>{busy ? <Spinner /> : "Submit withdrawal"}</button></div></div>
      <div className="card"><h2>Withdrawal history</h2>{dataError || dataLoading ? null : withdrawals.length === 0 ? <Empty title="No withdrawals" /> : <div className="table-wrap"><table><thead><tr><th>Amount</th><th>Status</th><th>Date</th></tr></thead><tbody>{withdrawals.map((w) => <tr key={w.id}><td>{fmtZMW(w.amount)}</td><td><Badge tone={statusTone(w.status)}>{w.status}</Badge></td><td>{fmtDate(w.createdAt)}</td></tr>)}</tbody></table></div>}</div></div>
    <h2>Completed trips</h2><div className="table-wrap"><table><thead><tr><th>Ref</th><th>Route</th><th>Gross</th><th>Commission</th><th>Net</th><th>Completed</th></tr></thead><tbody>{reportTrips.map((t) => <tr key={t.id}><td>{t.ref}</td><td>{t.destinationName || "—"}</td><td>{fmtZMW(t.fare)}</td><td>{fmtZMW(t.commission)}</td><td>{fmtZMW((t.fare || 0) - (t.commission || 0))}</td><td>{fmtDate(t.completedAt)}</td></tr>)}</tbody></table></div>
  </div>;
}

export function DriverDeliveries() {
  const { user } = useAuth();
  const { driver, error: driverError, loading: driverLoading, retry: retryDriver } = useDriver();
  const pendingRequest = useFirestoreCollection("deliveries", [["status", "==", "pending"]], { enabled: !!user, orderBy: ["createdAt", "desc"], limitTo: 50 });
  const assignedRequest = useFirestoreCollection("deliveries", [["driverId", "==", user?.uid]], { enabled: !!user, orderBy: ["createdAt", "desc"], limitTo: 50 });
  const canCourier = ["delivery", "moto", "bicycle"].includes(driver?.category);
  const pending = pendingRequest.rows.filter(() => canCourier), assigned = assignedRequest.rows;
  const dataError = driverError || pendingRequest.error || assignedRequest.error;
  const dataLoading = driverLoading || pendingRequest.loading || assignedRequest.loading;
  const retryData = () => { retryDriver(); pendingRequest.retry(); assignedRequest.retry(); };
  const [err, setErr] = useState(""), [msg, setMsg] = useState(""), [pin, setPin] = useState(""), [busy, setBusy] = useState(false);
  const items = [...assigned, ...pending.filter((p) => !assigned.some((a) => a.id === p.id))];
  const act = async (d, from, patch, message) => { setBusy(true); setErr(""); try { await transition("deliveries", d.id, from, patch); setMsg(message); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  const accept = async (d) => { if (driver?.verificationStatus !== "approved" || !driver?.isOnline || !canCourier) return setErr("Go online with an approved courier account first."); await act(d, ["pending"], { status: "accepted", driverId: user.uid, driverName: driver.fullName, driverPhone: driver.phone, acceptedAt: serverTimestamp() }, "Delivery accepted."); };
  return <div className="page"><h1><Package size={24} /> Delivery jobs</h1><ErrorBox msg={err} /><ErrorBox msg={dataError} onRetry={retryData} />{dataLoading && <p className="muted" role="status">Loading delivery jobs…</p>}<SuccessBox msg={msg} />{dataError || dataLoading ? null : items.length === 0 ? <Empty title="No delivery jobs" /> : items.map((d) => <div className="card trip-card" key={d.id}><div className="row-between"><b>{d.ref}</b><Badge tone={statusTone(d.status)}>{d.status.replaceAll("_", " ")}</Badge></div><p>{d.parcelDescription} · {d.recipientName} · {fmtZMW(d.price)}</p><p className="muted">Collection: {d.collectionName || "map pin"} → Destination: {d.destinationName || "map pin"}</p>
    {d.status === "pending" && <button className="btn primary" onClick={() => accept(d)} disabled={busy}>Accept delivery</button>}
    {d.status === "accepted" && <div className="row"><button className="btn secondary" onClick={() => act(d, ["accepted"], { status: "arriving_at_pickup" }, "Courier approaching collection.")}>Approaching pickup</button><button className="btn primary" onClick={() => act(d, ["accepted", "arriving_at_pickup"], { status: "arrived_at_pickup" }, "Arrived at collection")}>Arrived at pickup</button></div>}
    {d.status === "arrived_at_pickup" && <button className="btn primary" onClick={() => act(d, ["arrived_at_pickup"], { status: "parcel_collected", collectedAt: serverTimestamp() }, "Parcel collected")}>Confirm parcel collected</button>}
    {d.status === "parcel_collected" && <button className="btn primary" onClick={() => act(d, ["parcel_collected"], { status: "in_transit", dispatchedAt: serverTimestamp() }, "Parcel in transit")}>Start transit</button>}
    {d.status === "in_transit" && <div className="form inline-form"><label>Recipient delivery PIN<input value={pin} onChange={(e) => setPin(e.target.value)} /></label><button className="btn primary" onClick={() => { if (!pin.trim()) return setErr("Enter the recipient delivery PIN."); act(d, ["in_transit"], { status: "delivered", deliveredAt: serverTimestamp(), pinVerified: true, pinAttempt: pin.trim() }, "Delivery confirmed."); }}>Verify PIN & deliver</button></div>}
  </div>)}</div>;
}
