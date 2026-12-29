import { useEffect, useRef, useState } from "react";
import { arrayUnion, doc, getDoc, serverTimestamp, setDoc, updateDoc } from "firebase/firestore";
import { db } from "../lib/firestore";
import { useAuth } from "../context/AuthContext";
import { fmtZMW, notify } from "../lib/domain";
import { driverBalance, driverEarning, haversineKm, rideTotal, waitingFee } from "../lib/money";
import { requestWithdrawal, transitionTrip } from "../lib/trips";
import { uploadToCloudinary, FOLDERS } from "../lib/cloudinary";
import { isOnline, useLowData } from "../lib/network";
import { SERVICE_UNAVAILABLE } from "../lib/offlineQueue";
import { fmtDate, Badge, Empty, ErrorBox, SuccessBox, Spinner, statusTone, DataTable } from "../components/ui";
import MapView from "../components/MapView";
import { Car, Package, MapPin, Navigation, Power, Wallet, Star, CheckCircle2, XCircle, ArrowRight, ShieldCheck, Bell } from "lucide-react";
import { useFirestoreCollection, useFirestoreDocument } from "../lib/firestoreData";
import { CHAMA_TOWN as CHAMA, directionsUrl } from "../lib/geo";
import { userMessage } from "../lib/errors.js";
import { summariseGpsTrace } from "../lib/routeEngine";
import { visibleRequests } from "../lib/matching";
import { locationState } from "../lib/liveTracking";

const NavigateButton = ({ to, label }) => {
  const href = directionsUrl(null, to);
  if (!href) return null;
  return <a className="btn secondary sm" href={href} target="_blank" rel="noreferrer"><Navigation size={15} /> {label}</a>;
};
const finishedAt = (job) => { const at = job.completedAt || job.deliveredAt || job.createdAt; return at?.toDate ? at.toDate() : null; };
const eligible = (driver, item) => item.category === driver?.category || (item.isDelivery && ["delivery", "moto", "bicycle"].includes(driver?.category));

const DRIVER_PROFILE_MISSING = "Your driver profile was not found. Please contact CMT support or complete your application again.";

function useDriver() {
  const { user } = useAuth();
  const request = useFirestoreDocument(user ? `drivers/${user.uid}` : null, { enabled: !!user });
  // "Missing" only once a snapshot has actually arrived (fetched), the
  // listener has settled (not loading/error), and the answer did not come
  // from a possibly stale offline cache. Before that, "no data yet" was
  // indistinguishable from "no such document" — a driver whose profile
  // listener was still connecting, paused in a hidden tab, or serving an
  // empty cache snapshot was wrongly told their profile did not exist.
  const missing = !!user && request.fetched && !request.loading && !request.error && !request.exists && !request.fromCache;
  return { driver: request.data, missing, error: request.error || (missing ? DRIVER_PROFILE_MISSING : ""), loading: request.loading || (!!user && !request.fetched && !request.error), retry: request.retry };
}

/**
 * Safe recovery for a genuinely missing driver profile (no drivers/{uid}
 * document behind an account whose role is already "driver" — for example
 * after an administrator changed a passenger's role, which deliberately
 * does not invent vehicle/category details).
 *
 * It never creates a duplicate (the document is re-read immediately before
 * writing and the flow aborts if one now exists), never approves anything
 * (verificationStatus stays "pending", isOnline stays false — the only
 * values the security rules allow an applicant to create), and never
 * touches an existing profile. An administrator still verifies documents
 * before paid work unlocks, exactly as for a normal application.
 */
function DriverProfileRecovery({ onRetry }) {
  const { user, profile } = useAuth();
  const [form, setForm] = useState({ category: "car", plate: "", vehicleMake: "", vehicleModel: "", licenceNo: "", insuranceNo: "", nationalId: "", paymentMethod: "mtn_momo", paymentAccount: "", emergencyContact: "" });
  const [err, setErr] = useState(""), [msg, setMsg] = useState(""), [busy, setBusy] = useState(false);
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const complete = async (event) => {
    event.preventDefault();
    if (!user) return;
    setBusy(true); setErr(""); setMsg("");
    try {
      if (!isOnline()) throw new Error(SERVICE_UNAVAILABLE);
      const existing = await getDoc(doc(db, "drivers", user.uid));
      if (existing.exists) {
        setMsg("Your driver profile already exists. Loading it now…");
        onRetry?.();
        return;
      }
      const base = {
        uid: user.uid,
        fullName: profile?.fullName || user.displayName || "CMT driver",
        email: profile?.email || user.email || "",
        phone: profile?.phone || "",
        nationalId: form.nationalId, licenceNo: form.licenceNo,
        category: form.category, plate: form.plate, vehicleMake: form.vehicleMake, vehicleModel: form.vehicleModel, insuranceNo: form.insuranceNo,
        paymentMethod: form.paymentMethod, paymentAccount: form.paymentAccount, emergencyContact: form.emergencyContact,
        profilePhotoUrl: "", profilePhotoPublicId: "", vehiclePhotoUrl: "", vehiclePhotoPublicId: "", licenceDocUrl: "", licenceDocPublicId: "",
        verificationStatus: "pending", isOnline: false, rating: 0, ratingCount: 0, tripsCompleted: 0, earnings: 0,
        recovered: true, createdAt: serverTimestamp(),
      };
      await setDoc(doc(db, "drivers", user.uid), base);
      await setDoc(doc(db, "vehicles", user.uid), { uid: user.uid, driverId: user.uid, category: form.category, plate: form.plate, make: form.vehicleMake, model: form.vehicleModel, insuranceNo: form.insuranceNo, photoUrl: "", photoPublicId: "", verificationStatus: "pending", createdAt: serverTimestamp() }).catch(() => {});
      setMsg("Your driver application has been completed and sent for CMT review. You can go online after an administrator approves it.");
      onRetry?.();
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(false); }
  };
  return <div className="card" style={{ maxWidth: 640 }}>
    <h2>Complete your driver application</h2>
    <p className="muted">Your CMT account is registered as a driver, but no driver application/profile was found for it. Completing this form creates your application for administrator review — nothing is approved automatically, and no existing record is changed.</p>
    <ErrorBox msg={err} onRetry={onRetry} /><SuccessBox msg={msg} />
    <form className="form" onSubmit={complete}>
      <label>Vehicle category<select value={form.category} onChange={set("category")}><option value="car">Car / taxi</option><option value="moto">Motorbike</option><option value="bicycle">Bicycle</option><option value="delivery">Delivery courier</option></select></label>
      <label>Vehicle registration (plate)<input value={form.plate} onChange={set("plate")} /></label>
      <label>Vehicle make<input value={form.vehicleMake} onChange={set("vehicleMake")} /></label>
      <label>Vehicle model<input value={form.vehicleModel} onChange={set("vehicleModel")} /></label>
      <label>National ID number<input value={form.nationalId} onChange={set("nationalId")} /></label>
      <label>Driving licence number<input value={form.licenceNo} onChange={set("licenceNo")} /></label>
      <label>Insurance number (where applicable)<input value={form.insuranceNo} onChange={set("insuranceNo")} /></label>
      <label>Payment method<select value={form.paymentMethod} onChange={set("paymentMethod")}><option value="mtn_momo">MTN Mobile Money</option><option value="airtel_money">Airtel Money</option><option value="zamtel_money">Zamtel Money</option><option value="bank_transfer">Bank transfer</option></select></label>
      <label>Payment account / merchant details<input value={form.paymentAccount} onChange={set("paymentAccount")} /></label>
      <label>Emergency contact<input value={form.emergencyContact} onChange={set("emergencyContact")} /></label>
      <button className="btn primary" disabled={busy}>{busy ? <Spinner /> : "Submit driver application for review"}</button>
    </form>
    <p className="muted">If you already submitted an application and believe this is a mistake, contact CMT support — your existing records have not been deleted.</p>
  </div>;
}

function useLocationTracking(driver, onTracedPoint = null) {
  const { user } = useAuth();
  const lowData = useLowData();
  const tracedRef = useRef(null);
  tracedRef.current = onTracedPoint;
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
    const interval = lowData ? 60000 : 30000;
    const movementThresholdKm = lowData ? 0.05 : 0.025;
    const save = (p) => {
      if (disposed || !isOnline()) return;
      const next = { lat: p.coords.latitude, lng: p.coords.longitude };
      const now = Date.now();
      const moved = lastSavedLocation ? haversineKm(lastSavedLocation, next) : Infinity;
      if (lastSavedLocation && now - lastSavedAt < interval && moved < movementThresholdKm) return;
      lastSavedAt = now; lastSavedLocation = next; setLocation(next);
      // The same throttled point feeds the active trip's GPS trace (actual
      // travelled distance). Recording is permission-gated by the browser
      // geolocation grant above and only happens while a trip is live.
      tracedRef.current?.({ ...next, accuracy: p.coords.accuracy ? Math.round(p.coords.accuracy) : null, at: now });
      setDoc(doc(db, "driver_locations", user.uid), { uid: user.uid, ...next, category: driver.category, isOnline: true, verificationStatus: driver.verificationStatus, updatedAt: serverTimestamp() }, { merge: true })
        .then(() => { if (!disposed) setError(""); })
        .catch(() => { if (!disposed) setError("Live location could not be saved. Allow location access and try again."); });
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
  }, [user, driver?.isOnline, driver?.verificationStatus, driver?.category, lowData]);
  return { location, error };
}

function recordTracePoint(job, point, driverId) {
  if (!job) return;
  setDoc(doc(db, "gps_traces", job.id), {
    jobId: job.id, kind: job.kind, driverId, passengerId: job.passengerId || "",
    points: arrayUnion(point), traceStatus: "recording", updatedAt: serverTimestamp(),
  }, { merge: true }).catch(() => { /* trace is best-effort; live location already saved */ });
}

/**
 * Actual travelled distance for a finishing job: sum the GPS trace recorded
 * during the live trip. Reported alongside — never instead of — the quoted
 * road distance, and it never changes the customer's fare.
 */
async function actualDistanceFor(jobId) {
  try {
    const snap = await getDoc(doc(db, "gps_traces", jobId));
    if (!snap.exists()) return null;
    const summary = summariseGpsTrace(snap.data().points || []);
    if (!summary.pointCount) return null;
    await setDoc(doc(db, "gps_traces", jobId), {
      actualDistanceKm: summary.actualDistanceKm,
      actualDistanceMetres: summary.actualDistanceMetres,
      gpsTracePointCount: summary.pointCount,
      traceStatus: "complete",
      updatedAt: serverTimestamp(),
    }, { merge: true }).catch(() => {});
    return { actualDistanceKm: summary.actualDistanceKm, gpsTracePointCount: summary.pointCount };
  } catch { return null; }
}

function TripCard({ trip, driver, onChanged, driverLocation = null, match = null }) {
  const { user } = useAuth();
  const [pin, setPin] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState(""), [msg, setMsg] = useState("");
  const canAccept = driver?.verificationStatus === "approved" && driver?.isOnline && trip.status === "requested";
  const act = async (from, patch, message) => {
    setBusy(true); setErr("");
    try {
      await transitionTrip(db, "bookings", trip.id, from, patch);
      if (message) setMsg(message);
      onChanged?.();
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(false); }
  };
  const accept = async () => {
    if (!canAccept) return setErr("Go online with an approved driver account to accept requests.");
    // CMT only assigns a trip to a driver with a current GPS fix, and the
    // security rules enforce the same condition — so say it plainly first.
    if (!driverLocation) return setErr("CMT needs your current location before you accept a request. Allow location access and wait for the GPS fix, then try again.");
    setBusy(true); setErr("");
    try {
      await transitionTrip(db, "bookings", trip.id, ["requested"], {
        status: "accepted", driverId: user.uid, driverName: driver.fullName, driverPhone: driver.phone,
        driverPlate: driver.plate || "", driverPhoto: driver.profilePhotoUrl || "", acceptedAt: serverTimestamp(),
      });
      await notify(trip.passengerId, "Driver assigned", `${driver.fullName} accepted your booking ${trip.ref}.`, { bookingId: trip.id }).catch((error) => setErr(`Request was accepted, but the passenger notification could not be sent: ${userMessage(error)}`));
      setMsg("Request accepted. Navigate to the pickup and mark arrival when you get there.");
      onChanged?.();
    } catch (e) {
      setErr(e?.code === "permission-denied"
        ? "CMT refused the assignment. You must be approved, online, and sharing a current GPS location to accept a request."
        : userMessage(e));
    } finally { setBusy(false); }
  };
  const reject = async () => {
    if (!canAccept) return setErr("Go online with an approved driver account to reject requests.");
    setBusy(true); setErr("");
    try { await transitionTrip(db, "bookings", trip.id, ["requested"], { rejectedDriverIds: arrayUnion(user.uid) }); setMsg("Request declined. It remains available to other eligible drivers."); onChanged?.(); }
    catch (e) { setErr(userMessage(e)); } finally { setBusy(false); }
  };
  const verify = async () => {
    if (!pin.trim()) return setErr("Enter the passenger trip PIN.");
    await act(["arrived_at_pickup"], { status: "in_progress", pinVerified: true, pinAttempt: pin.trim(), startedAt: serverTimestamp() }, "PIN verified — trip started.");
  };
  return <div className="card trip-card">
    <div className="row-between"><div><b>{trip.ref}</b><span className="muted"> · {trip.category}</span></div><Badge tone={statusTone(trip.status)}>{trip.status.replaceAll("_", " ")}</Badge></div>
    <div className="route"><MapPin size={16} /><span>{trip.pickup?.lat?.toFixed(5)}, {trip.pickup?.lng?.toFixed(5)}</span><ArrowRight size={15} /><span>{trip.destinationName || `${trip.destination?.lat?.toFixed(5)}, ${trip.destination?.lng?.toFixed(5)}`}</span></div>
    <p className="muted">{trip.distanceKm} km · {fmtZMW(trip.fare)} · Passenger: {trip.passengerName || "CMT passenger"}{trip.passengerPhone && !["completed", "cancelled"].includes(trip.status) && <> · <a href={`tel:${trip.passengerPhone}`}>{trip.passengerPhone}</a></>}</p>
    {trip.status === "requested" && match && <p className="muted">
      {match.dispatchedToMe ? "Sent to you as a nearby available driver" : "Waiting request in your area"} · {Number.isFinite(Number(match.roadDistanceKm))
        ? `about ${Number(match.roadDistanceKm).toFixed(1)} km by road${match.roadDurationMinutes != null ? ` (~${Math.round(match.roadDurationMinutes)} min)` : ""}`
        : `approx. ${Number(match.matchDistanceKm).toFixed(1)} km straight line (road distance not calculated)`} to the pickup.
    </p>}
    {driverLocation && trip.pickup && ["accepted", "arriving_at_pickup", "arrived_at_pickup"].includes(trip.status) && <p className="muted">Live distance to pickup: about {haversineKm(driverLocation, trip.pickup).toFixed(1)} km straight line.</p>}
    {["accepted", "arriving_at_pickup", "arrived_at_pickup"].includes(trip.status) && <div className="row"><NavigateButton to={trip.pickup} label="Navigate to pickup" /></div>}
    {trip.status === "in_progress" && <div className="row"><NavigateButton to={trip.destination} label="Navigate to destination" /></div>}
    <ErrorBox msg={err} /><SuccessBox msg={msg} />
    {trip.status === "requested" && <div className="row"><button className="btn primary" disabled={!canAccept || busy} onClick={accept}>{busy ? <Spinner /> : <><CheckCircle2 size={16} /> Accept request</>}</button><button className="btn danger-ghost" disabled={!canAccept || busy} onClick={reject}><XCircle size={16} /> Reject</button></div>}
    {trip.status === "accepted" && <div className="row"><button className="btn secondary" onClick={() => act(["accepted"], { status: "arriving_at_pickup" }, "Driver is approaching pickup.")}>Mark approaching</button><button className="btn primary" onClick={() => act(["accepted", "arriving_at_pickup"], { status: "arrived_at_pickup", arrivedAt: serverTimestamp() }, "Marked arrived at pickup.")}>Mark arrived</button></div>}
    {trip.status === "arriving_at_pickup" && <button className="btn primary" disabled={busy} onClick={() => act(["arriving_at_pickup"], { status: "arrived_at_pickup", arrivedAt: serverTimestamp() }, "Marked arrived at pickup.")}>Mark arrived</button>}
    {trip.status === "arrived_at_pickup" && trip.fees && <p className="muted">Waiting is free for {trip.fees.freeWaitingMinutes} minutes, then {fmtZMW(trip.fees.waitingPerMinute)} a minute is added to the fare.</p>}
    {["in_progress", "completed"].includes(trip.status) && <p><b>{trip.paymentMethod === "cash" ? "Collect in cash" : "Passenger pays CMT"}: {fmtZMW(rideTotal(trip))}</b>{(waitingFee(trip) > 0 || trip.carriedFee > 0) && <span className="muted"> — fare {fmtZMW(trip.fare)}{waitingFee(trip) > 0 && ` + waiting ${fmtZMW(waitingFee(trip))}`}{trip.carriedFee > 0 && ` + earlier cancellation fee owed to CMT ${fmtZMW(trip.carriedFee)}`}</span>}</p>}
    {trip.status === "completed" && trip.actualDistanceKm != null && <p className="muted">Quoted road distance: {trip.distanceKm} km · Actual travelled (GPS): {trip.actualDistanceKm} km{trip.gpsTracePointCount ? ` · ${trip.gpsTracePointCount} recorded points` : ""}. The fare stays as quoted.</p>}
    {trip.status === "arrived_at_pickup" && <div className="form inline-form"><label>Passenger trip PIN<input inputMode="numeric" maxLength={4} value={pin} onChange={(e) => setPin(e.target.value)} placeholder="4-digit PIN" /></label><button className="btn primary" onClick={verify} disabled={busy}>Verify PIN & start trip</button></div>}
    {trip.status === "in_progress" && <button className="btn primary" disabled={busy} onClick={async () => { setBusy(true); try { const actual = await actualDistanceFor(trip.id); await act(["in_progress"], { status: "completed", completedAt: serverTimestamp(), ...(actual || {}) }, "Trip completed."); } catch (e) { setErr(userMessage(e)); } finally { setBusy(false); } }}>Complete trip</button>}
    {trip.status === "completed" && <p className="success-text"><CheckCircle2 size={15} /> Completed · you earned {fmtZMW(driverEarning(trip).net)}</p>}
  </div>;
}

export default function DriverDashboard() {
  const { user, profile } = useAuth();
  const { driver, error: driverError, loading: driverLoading, retry: retryDriver } = useDriver();
  const traceJobRef = useRef(null);
  const { location, error: locationError } = useLocationTracking(driver, (point) => recordTracePoint(traceJobRef.current, point, user.uid));
  // Broadcast query: every online driver receives these. Cap at the newest 50
  // so the listener stays cheap as booking history grows.
  // Only approved drivers may read them: they contain passenger contact details.
  const approved = driver?.verificationStatus === "approved";
  const requestsRequest = useFirestoreCollection("bookings", [["status", "==", "requested"]], { enabled: !!user && approved, orderBy: ["createdAt", "desc"], limitTo: 50 });
  // The driver's own jobs, newest first: the active trips always sit at the
  // top, and the newest 50 also covers every job finished today, so the
  // "today's gross" figure stays correct without streaming the driver's
  // entire history on every dashboard visit (exact lifetime totals live on
  // the Earnings page, which intentionally stays unbounded).
  const assignedRequest = useFirestoreCollection("bookings", [["driverId", "==", user?.uid]], { enabled: !!user, orderBy: ["createdAt", "desc"], limitTo: 50 });
  const deliveriesRequest = useFirestoreCollection("deliveries", [["driverId", "==", user?.uid]], { enabled: !!user, orderBy: ["createdAt", "desc"], limitTo: 50 });
  const dispatchRequest = useFirestoreCollection("dispatch_offers", [["driverIds", "array-contains", user?.uid]], { enabled: !!user && approved, limitTo: 25 });
  const dispatches = Object.fromEntries(dispatchRequest.rows.map((d) => [d.bookingId || d.id, d]));
  const requests = visibleRequests({
    requests: requestsRequest.rows, driver: driver ? { ...driver, uid: user?.uid } : null,
    driverLocation: location, dispatches,
  });
  const dispatchFor = (bookingId) => {
    const dispatch = dispatches[bookingId];
    const candidate = dispatch?.candidates?.find((c) => c.driverId === user?.uid);
    return { dispatchedToMe: Boolean(dispatch?.driverIds?.includes(user?.uid)), roadDistanceKm: candidate?.roadDistanceKm ?? null, roadDurationMinutes: candidate?.roadDurationMinutes ?? null };
  };
  const assigned = assignedRequest.rows.filter((b) => ["accepted", "arriving_at_pickup", "arrived_at_pickup", "in_progress"].includes(b.status));
  const parcels = deliveriesRequest.rows.filter((d) => ["accepted", "arriving_at_pickup", "arrived_at_pickup", "parcel_collected", "in_transit"].includes(d.status));
  // GPS trace recording follows the one live job (ride in progress, or a
  // collected parcel in transit); it stops as soon as the job finishes.
  const liveRide = assigned.find((b) => b.status === "in_progress");
  const liveParcel = parcels.find((d) => ["parcel_collected", "in_transit"].includes(d.status));
  traceJobRef.current = liveRide ? { id: liveRide.id, kind: "booking", passengerId: liveRide.passengerId }
    : liveParcel ? { id: liveParcel.id, kind: "delivery", passengerId: liveParcel.passengerId } : null;
  const completed = [...assignedRequest.rows.filter((b) => b.status === "completed"), ...deliveriesRequest.rows.filter((d) => d.status === "delivered")];
  const dataError = requestsRequest.error || assignedRequest.error || deliveriesRequest.error;
  const dataLoading = requestsRequest.loading || assignedRequest.loading || deliveriesRequest.loading;
  const retryData = () => { requestsRequest.retry(); assignedRequest.retry(); deliveriesRequest.retry(); };
  const [err, setErr] = useState(""), [msg, setMsg] = useState(""), [busy, setBusy] = useState(false);
  const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
  const today = completed.filter((job) => finishedAt(job) >= startOfDay).reduce((sum, job) => sum + driverEarning(job).gross, 0);
  const toggleOnline = async () => {
    if (!isOnline()) return setErr(SERVICE_UNAVAILABLE);
    if (!driver) return;
    if (driver.verificationStatus !== "approved") return setErr("Your driver application must be approved before you can go online.");
    if (driver.isOnline && assigned.length > 0) return setErr("Complete your current trip before going offline.");
    if (driver.isOnline && parcels.length > 0) return setErr("Deliver your current parcel before going offline.");
    setBusy(true); setErr("");
    try {
      const next = !driver.isOnline;
      await updateDoc(doc(db, "drivers", user.uid), { isOnline: next, lastOnlineAt: serverTimestamp() });
      await setDoc(doc(db, "driver_locations", user.uid), { uid: user.uid, category: driver.category, isOnline: next, verificationStatus: driver.verificationStatus, ...(next && location ? location : {}), updatedAt: serverTimestamp() }, { merge: true });
      setMsg(next ? "You are online. Live location updates are active." : "Location sharing is paused. Go online again to share your position.");
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(false); }
  };
  const driverMissing = driverError === DRIVER_PROFILE_MISSING;
  if (driverLoading || driverError) return <div className="page"><h1>Driver dashboard</h1><ErrorBox msg={driverError} onRetry={retryDriver} />{driverLoading && <p className="muted" role="status">Loading driver profile…</p>}{driverMissing && <DriverProfileRecovery onRetry={retryDriver} />}</div>;
  return <div className="page">
    <div className="row-between"><div><h1>Driver dashboard</h1><p className="muted">Welcome, {driver?.fullName || profile?.fullName || "Driver"} · {driver?.category || "category"}</p></div><Badge tone={approved ? "success" : "warn"}>{driver?.verificationStatus || "loading"}</Badge></div>
    <ErrorBox msg={err} /><ErrorBox msg={dataError} onRetry={retryData} /><ErrorBox msg={locationError} /><SuccessBox msg={msg} />
    {dataLoading && <p className="muted" role="status">Loading driver trips…</p>}
    {!approved && <div className="alert warn"><ShieldCheck size={18} /> Your application is <b>{driver?.verificationStatus || "pending"}</b>. You can review your details, but paid requests unlock after CMT approves your documents.</div>}
    <div className="stats-grid">
      <div className="stat"><Power size={22} /><span>Availability</span><b>{driver?.isOnline ? "Online" : "Offline"}</b><button className="btn primary sm" onClick={toggleOnline} disabled={busy || !approved || dataLoading}>{busy ? <Spinner /> : driver?.isOnline ? "Go offline" : "Go online"}</button></div>
      <div className="stat"><Wallet size={22} /><span>Today's gross</span><b>{dataError ? "—" : fmtZMW(today)}</b><small>{dataError ? "—" : completed.length} completed jobs</small></div>
      <div className="stat"><Star size={22} /><span>Rating</span><b>{driver?.rating || "—"}</b><small>{driver?.ratingCount || 0} ratings</small></div>
      <div className="stat"><Navigation size={22} /><span>Live location</span><b>{location ? "Sharing" : "Not sharing"}</b><small>Only while online</small></div>
    </div>
    <div className="grid-2">
      <section><h2>Incoming requests <span className="count">{dataError || dataLoading ? "—" : requests.length}</span></h2>{dataError || dataLoading ? null : requests.length === 0 ? <Empty title="No requests right now" hint="New nearby requests will appear here when you are online." /> : requests.map((r) => <TripCard key={r.id} trip={r} driver={driver} driverLocation={location} />)}</section>
      <section><h2>Current trip</h2>{dataError || dataLoading ? null : assigned.length === 0 ? <Empty title="No active trip" hint="Accept a request to see trip controls here." /> : assigned.map((r) => <TripCard key={r.id} trip={r} driver={driver} driverLocation={location} />)}<MapView center={location || driver?.lastLocation || CHAMA} markers={location ? [{ ...location, label: "You" }] : []} height={220} /></section>
    </div>
  </div>;
}

export function DriverTrips() {
  const { user } = useAuth();
  const { driver, error: driverError, loading: driverLoading, retry: retryDriver } = useDriver();
  // Display-only history: cap at the newest 50 like the passenger history
  // page, so the listener cost stays flat as trip history grows.
  const request = useFirestoreCollection("bookings", [["driverId", "==", user?.uid]], { enabled: !!user, orderBy: ["createdAt", "desc"], limitTo: 50 });
  const trips = request.rows;
  const error = driverError || request.error, loading = driverLoading || request.loading;
  const retry = () => { retryDriver(); request.retry(); };
  return <div className="page"><h1><Car size={24} /> Trip history</h1><p className="muted">Your 50 most recent trips assigned to your driver account.</p><ErrorBox msg={error} onRetry={retry} />{loading ? <p className="muted" role="status">Loading trips…</p> : error ? null : trips.length === 0 ? <Empty title="No trips yet" /> : trips.map((t) => <TripCard key={t.id} trip={t} driver={driver} />)}</div>;
}

const PERIOD_DAYS = { daily: 1, weekly: 7, monthly: 30 };

export function DriverEarnings() {
  const { user } = useAuth();
  const { driver, error: driverError, loading: driverLoading, retry: retryDriver } = useDriver();
  const mine = [["driverId", "==", user?.uid]], options = { enabled: !!user };
  const rides = useFirestoreCollection("bookings", mine, options), deliveries = useFirestoreCollection("deliveries", mine, options), withdrawalsRequest = useFirestoreCollection("withdrawals", mine, options);
  const dataError = driverError || rides.error || deliveries.error || withdrawalsRequest.error;
  const dataLoading = driverLoading || rides.loading || deliveries.loading || withdrawalsRequest.loading;
  const ready = !dataError && !dataLoading;
  const retryData = () => { retryDriver(); rides.retry(); deliveries.retry(); withdrawalsRequest.retry(); };
  const [amount, setAmount] = useState(""), [period, setPeriod] = useState("all"), [err, setErr] = useState(""), [msg, setMsg] = useState(""), [busy, setBusy] = useState(false);
  const balance = driverBalance({ rides: rides.rows, deliveries: deliveries.rows, withdrawals: withdrawalsRequest.rows });
  const since = period === "all" ? null : new Date(Date.now() - PERIOD_DAYS[period] * 86400000);
  const inPeriod = (job) => !since || finishedAt(job) >= since;
  const reported = { rides: rides.rows.filter(inPeriod), deliveries: deliveries.rows.filter(inPeriod) };
  const report = driverBalance(reported);
  const jobs = [...reported.rides.filter((r) => r.status === "completed"), ...reported.deliveries.filter((d) => d.status === "delivered")].sort((a, b) => finishedAt(b) - finishedAt(a));
  const withdrawals = [...withdrawalsRequest.rows].sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
  const show = (value) => (ready ? fmtZMW(value) : "—");
  const request = async () => {
    setBusy(true); setErr(""); setMsg("");
    try {
      await requestWithdrawal(db, { driverId: user.uid, driverName: driver?.fullName || "", amount: Number(amount), available: balance.available });
      setMsg("Withdrawal request submitted for administrator review."); setAmount("");
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(false); }
  };
  return <div className="page"><h1><Wallet size={24} /> Earnings</h1><ErrorBox msg={err} /><ErrorBox msg={dataError} onRetry={retryData} />{dataLoading && <p className="muted" role="status">Loading earnings…</p>}<SuccessBox msg={msg} />
    <label className="muted">Report period <select value={period} onChange={(e) => setPeriod(e.target.value)}><option value="all">All time</option><option value="daily">Last 24 hours</option><option value="weekly">Last 7 days</option><option value="monthly">Last 30 days</option></select></label>
    <div className="stats-grid"><div className="stat"><span>Gross earnings ({period})</span><b>{show(report.gross)}</b></div><div className="stat"><span>CMT commission ({period})</span><b>{show(report.commission)}</b></div><div className="stat"><span>Net earnings ({period})</span><b>{show(report.net)}</b></div><div className="stat"><span>{ready && balance.available < 0 ? "You owe CMT" : "Available to withdraw"}</span><b>{show(Math.abs(balance.available))}</b></div></div>
    <div className="grid-2"><div className="card"><h2>Your balance</h2><p className="muted">You keep the cash passengers pay you, so CMT's commission on cash jobs comes off this balance. Other payments are added once CMT has confirmed them.</p>
      <ul className="plain-list"><li>Confirmed non-cash earnings: <b>{show(balance.credited)}</b></li><li>Commission and fees owed on cash jobs: <b>−{show(balance.owedOnCash)}</b></li><li>Commission you have paid to CMT: <b>{show(balance.settled)}</b></li><li>Withdrawn: <b>−{show(balance.withdrawn)}</b></li><li>Withdrawals waiting for review: <b>−{show(balance.pending)}</b></li>{balance.awaiting > 0 && <li>Waiting for CMT to confirm customer payment (not included): <b>{show(balance.awaiting)}</b></li>}</ul></div>
      <div className="card"><h2>Request withdrawal</h2><p className="muted">Withdrawals are reviewed manually by CMT. No payment is marked paid automatically.</p><div className="form"><label>Amount (ZMW)<input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} /></label><button className="btn primary" onClick={request} disabled={busy || balance.available <= 0 || !ready}>{busy ? <Spinner /> : "Submit withdrawal"}</button>{ready && balance.available < 0 && <p className="muted">Your balance is below zero. Pay CMT {fmtZMW(-balance.available)}, or it will be taken from your next non-cash jobs.</p>}</div></div></div>
    <h2>Withdrawals and payments to CMT</h2>{!ready ? null : withdrawals.length === 0 ? <Empty title="No withdrawals" /> : <DataTable minWidth={590}><table><thead><tr><th>Type</th><th>Amount</th><th>Status</th><th>Date</th></tr></thead><tbody>{withdrawals.map((w) => <tr key={w.id}><td>{w.type === "settlement" ? "Paid to CMT" : "Withdrawal"}</td><td>{fmtZMW(w.amount)}</td><td><Badge tone={statusTone(w.status)}>{w.status}</Badge></td><td>{fmtDate(w.createdAt)}</td></tr>)}</tbody></table></DataTable>}
    <h2>Completed jobs</h2><DataTable minWidth={944}><table><thead><tr><th>Ref</th><th>Route</th><th>Paid by</th><th>Gross</th><th>Commission</th><th>Net</th><th>Completed</th></tr></thead><tbody>{jobs.map((t) => { const e = driverEarning(t); return <tr key={t.id}><td>{t.ref}</td><td>{t.destinationName || "—"}</td><td>{(t.paymentMethod || "").replaceAll("_", " ")}{!e.cash && !e.cleared && <small>not confirmed yet</small>}</td><td>{fmtZMW(e.gross)}</td><td>{fmtZMW(e.commission)}</td><td>{fmtZMW(e.net)}</td><td>{fmtDate(t.completedAt || t.deliveredAt)}</td></tr>; })}</tbody></table></DataTable>
  </div>;
}

export function DriverDeliveries() {
  const { user } = useAuth();
  const { driver, error: driverError, loading: driverLoading, retry: retryDriver } = useDriver();
  const canCourier = ["delivery", "moto", "bicycle"].includes(driver?.category);
  const pendingRequest = useFirestoreCollection("deliveries", [["status", "==", "pending"]], { enabled: !!user && canCourier && driver?.verificationStatus === "approved", orderBy: ["createdAt", "desc"], limitTo: 50 });
  const assignedRequest = useFirestoreCollection("deliveries", [["driverId", "==", user?.uid]], { enabled: !!user, orderBy: ["createdAt", "desc"], limitTo: 50 });
  const pending = pendingRequest.rows.filter(() => canCourier), assigned = assignedRequest.rows;
  const dataError = driverError || pendingRequest.error || assignedRequest.error;
  const dataLoading = driverLoading || pendingRequest.loading || assignedRequest.loading;
  const retryData = () => { retryDriver(); pendingRequest.retry(); assignedRequest.retry(); };
  const [err, setErr] = useState(""), [msg, setMsg] = useState(""), [pins, setPins] = useState({}), [busy, setBusy] = useState(false), [podPhotos, setPodPhotos] = useState({});
  const traceJobRef = useRef(null);
  const { location: courierLocation } = useLocationTracking(driver, (point) => recordTracePoint(traceJobRef.current, point, user.uid));
  const liveDelivery = assigned.find((d) => ["parcel_collected", "in_transit"].includes(d.status));
  traceJobRef.current = liveDelivery ? { id: liveDelivery.id, kind: "delivery", passengerId: liveDelivery.passengerId } : null;
  const items = [...assigned, ...pending.filter((p) => !assigned.some((a) => a.id === p.id))];
  const act = async (d, from, patch, message) => { setBusy(true); setErr(""); try { await transitionTrip(db, "deliveries", d.id, from, patch); setMsg(message); } catch (e) { setErr(userMessage(e)); } finally { setBusy(false); } };
  const accept = async (d) => {
    if (driver?.verificationStatus !== "approved" || !driver?.isOnline || !canCourier) return setErr("Go online with an approved courier account first.");
    // The rules refuse an assignment without a current GPS fix, so explain it.
    if (!courierLocation) return setErr("CMT needs your current location before you accept a delivery. Allow location access, wait for the GPS fix, then try again.");
    await act(d, ["pending"], { status: "accepted", driverId: user.uid, driverName: driver.fullName, driverPhone: driver.phone, acceptedAt: serverTimestamp() }, "Delivery accepted."); };
  return <div className="page"><h1><Package size={24} /> Delivery jobs</h1><ErrorBox msg={err} /><ErrorBox msg={dataError} onRetry={retryData} />{dataLoading && <p className="muted" role="status">Loading delivery jobs…</p>}<SuccessBox msg={msg} />{driver && driver.verificationStatus !== "approved" && <div className="alert warn"><ShieldCheck size={18} /> Delivery jobs appear here after CMT approves your documents.</div>}{dataError || dataLoading ? null : items.length === 0 ? <Empty title="No delivery jobs" /> : items.map((d) => <div className="card trip-card" key={d.id}><div className="row-between"><b>{d.ref}</b><Badge tone={statusTone(d.status)}>{d.status.replaceAll("_", " ")}</Badge></div><p>{d.parcelDescription}{[d.parcelCategory, d.parcelSize].filter(Boolean).length ? ` · ${[d.parcelCategory, d.parcelSize].filter(Boolean).join(" / ")}` : ""} · {d.recipientName} · {fmtZMW(d.price)}</p><p className="muted">Collection: {d.collectionName || "map pin"} → Destination: {d.destinationName || "map pin"}</p>
    {["accepted", "arriving_at_pickup", "arrived_at_pickup"].includes(d.status) && <div className="row"><NavigateButton to={d.collectionPoint} label="Navigate to collection" /></div>}
    {["parcel_collected", "in_transit"].includes(d.status) && <div className="row"><NavigateButton to={d.destination} label="Navigate to destination" /></div>}
    {d.status === "pending" && <button className="btn primary" onClick={() => accept(d)} disabled={busy}>Accept delivery</button>}
    {d.status === "accepted" && <div className="row"><button className="btn secondary" onClick={() => act(d, ["accepted"], { status: "arriving_at_pickup" }, "Courier approaching collection.")}>Approaching pickup</button><button className="btn primary" onClick={() => act(d, ["accepted", "arriving_at_pickup"], { status: "arrived_at_pickup" }, "Arrived at collection")}>Arrived at pickup</button></div>}
    {d.status === "arriving_at_pickup" && <button className="btn primary" disabled={busy} onClick={() => act(d, ["arriving_at_pickup"], { status: "arrived_at_pickup" }, "Arrived at collection")}>Arrived at pickup</button>}
    {d.status === "arrived_at_pickup" && <button className="btn primary" onClick={() => act(d, ["arrived_at_pickup"], { status: "parcel_collected", collectedAt: serverTimestamp() }, "Parcel collected")}>Confirm parcel collected</button>}
    {d.status === "parcel_collected" && <button className="btn primary" onClick={() => act(d, ["parcel_collected"], { status: "in_transit", dispatchedAt: serverTimestamp() }, "Parcel in transit")}>Start transit</button>}
    {d.status === "delivered" && d.actualDistanceKm != null && <p className="muted">Quoted road distance: {d.distanceKm} km · Actual travelled (GPS): {d.actualDistanceKm} km. The delivery price stays as quoted.</p>}
    {d.status === "delivered" && d.proofOfDeliveryUrl && <p className="muted"><a href={d.proofOfDeliveryUrl} target="_blank" rel="noreferrer">Proof of delivery photo</a></p>}
    {d.status === "in_transit" && <div className="form inline-form"><label>Recipient delivery PIN<input inputMode="numeric" maxLength={4} value={pins[d.id] || ""} onChange={(e) => setPins({ ...pins, [d.id]: e.target.value })} /></label><label>Proof of delivery photo (optional)<input type="file" accept="image/*" onChange={(e) => setPodPhotos((current) => ({ ...current, [d.id]: e.target.files[0] || null }))} /></label><button className="btn primary" disabled={busy} onClick={async () => { const pin = pins[d.id] || ""; if (!pin.trim()) return setErr("Enter the recipient delivery PIN."); setBusy(true); setErr(""); try { const actual = await actualDistanceFor(d.id); let pod = {}; const photo = podPhotos[d.id]; if (photo) pod = await uploadToCloudinary(photo, FOLDERS.deliveries, {}); await act(d, ["in_transit"], { status: "delivered", deliveredAt: serverTimestamp(), pinVerified: true, pinAttempt: pin.trim(), ...(pod.url ? { proofOfDeliveryUrl: pod.url, proofOfDeliveryPublicId: pod.publicId } : {}), ...(actual || {}) }, "Delivery confirmed."); } catch (e) { setErr(userMessage(e)); setBusy(false); } }}>Verify PIN & deliver</button></div>}
  </div>)}</div>;
}

/** Bottom-nav "Requests" destination: fresh ride requests plus, for courier
 *  categories, new delivery jobs. Accepted jobs continue on Home/Trips and
 *  Deliveries respectively, so this page only ever shows actionable work. */
export function DriverRequests() {
  const { user } = useAuth();
  const { driver, error: driverError, loading: driverLoading, retry: retryDriver } = useDriver();
  const { location } = useLocationTracking(driver);
  const approved = driver?.verificationStatus === "approved";
  const canCourier = ["delivery", "moto", "bicycle"].includes(driver?.category);
  const ridesRequest = useFirestoreCollection("bookings", [["status", "==", "requested"]], { enabled: !!user && approved, orderBy: ["createdAt", "desc"], limitTo: 50 });
  const parcelsRequest = useFirestoreCollection("deliveries", [["status", "==", "pending"]], { enabled: !!user && approved && canCourier, orderBy: ["createdAt", "desc"], limitTo: 50 });
  const [err, setErr] = useState(""), [msg, setMsg] = useState(""), [busy, setBusy] = useState(false);
  const dispatchRequest = useFirestoreCollection("dispatch_offers", [["driverIds", "array-contains", user?.uid]], { enabled: !!user && approved, limitTo: 25 });
  const dispatches = Object.fromEntries(dispatchRequest.rows.map((d) => [d.bookingId || d.id, d]));
  const rides = visibleRequests({
    requests: ridesRequest.rows, driver: driver ? { ...driver, uid: user?.uid } : null,
    driverLocation: location, dispatches,
  });
  const dispatchFor = (bookingId) => {
    const dispatch = dispatches[bookingId];
    const candidate = dispatch?.candidates?.find((c) => c.driverId === user?.uid);
    return { dispatchedToMe: Boolean(dispatch?.driverIds?.includes(user?.uid)), roadDistanceKm: candidate?.roadDistanceKm ?? null, roadDurationMinutes: candidate?.roadDurationMinutes ?? null };
  };
  const fix = locationState(location ? { lat: location.lat, lng: location.lng, updatedAt: Date.now() } : null);
  const error = driverError || ridesRequest.error || parcelsRequest.error;
  const loading = driverLoading || ridesRequest.loading || parcelsRequest.loading;
  const retry = () => { retryDriver(); ridesRequest.retry(); parcelsRequest.retry(); };
  const acceptDelivery = async (d) => {
    if (!location) return setErr("CMT needs your current location before you accept a delivery. Allow location access and wait for the GPS fix, then try again.");
    setBusy(true); setErr("");
    try {
      await transitionTrip(db, "deliveries", d.id, ["pending"], { status: "accepted", driverId: user.uid, driverName: driver.fullName, driverPhone: driver.phone, acceptedAt: serverTimestamp() });
      setMsg(`Delivery ${d.ref} accepted. Open Deliveries to continue.`);
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(false); }
  };
  if (driverLoading || driverError) return <div className="page"><h1>Requests</h1><ErrorBox msg={driverError} onRetry={retryDriver} />{driverLoading && <p className="muted" role="status">Loading…</p>}{driverError === DRIVER_PROFILE_MISSING && <DriverProfileRecovery onRetry={retryDriver} />}</div>;
  return <div className="page"><h1><Bell size={24} /> Requests</h1><p className="muted">{approved ? "New work near you. Accept to start; rejected rides stay available to other drivers." : "Requests unlock after CMT approves your driver application."}</p>
    <ErrorBox msg={err} /><ErrorBox msg={error} onRetry={retry} /><SuccessBox msg={msg} />{loading && <p className="muted" role="status">Loading requests…</p>}
    {!loading && !error && approved && rides.length === 0 && parcelsRequest.rows.length === 0 && <Empty title="No requests right now" hint={driver?.isOnline ? "Stay online — new requests appear here automatically." : "Go online from Home to receive requests."} />}
    {!loading && approved && !fix.hasFix && <div className="alert warn" role="status">Location sharing is off or has not produced a GPS fix yet. CMT only sends requests to drivers with a current location, and you cannot accept until one is available.</div>}
    {!loading && rides.map((r) => <TripCard key={r.id} trip={r} driver={driver} driverLocation={location} match={{ ...dispatchFor(r.id), matchDistanceKm: r.matchDistanceKm }} />)}
    {canCourier && !loading && parcelsRequest.rows.map((d) => <div className="card trip-card" key={d.id}><div className="row-between"><b>{d.ref}</b><Badge tone={statusTone(d.status)}>{d.status}</Badge></div><p>{d.parcelDescription}{[d.parcelCategory, d.parcelSize].filter(Boolean).length ? ` · ${[d.parcelCategory, d.parcelSize].filter(Boolean).join(" / ")}` : ""} · {d.recipientName} · {fmtZMW(d.price)}</p><p className="muted">Collection: {d.collectionName || "map pin"} → {d.destinationName || "map pin"}{location && d.collectionPoint ? ` · you are about ${haversineKm(location, d.collectionPoint).toFixed(1)} km from collection` : ""}</p><button className="btn primary" onClick={() => acceptDelivery(d)} disabled={busy || !driver?.isOnline}>{busy ? <Spinner /> : driver?.isOnline ? "Accept delivery" : "Go online to accept"}</button></div>)}
  </div>;
}
