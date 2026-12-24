import { useCallback, useEffect, useMemo, useState } from "react";
import { addDoc, collection, doc, getDocs, limit, query, serverTimestamp, setDoc, startAfter, updateDoc, where } from "firebase/firestore";
import { useLocation, useNavigate } from "react-router-dom";
import { db } from "../lib/firestore";
import { useAuth } from "../context/AuthContext";
import { CATEGORIES, getPricingRules, clearSettingsCache, getServiceAreas, fmtZMW, notify, getPaymentSettings, PAYMENT_METHODS } from "../lib/domain";
import { canSubmitPayment, cancellationCharge, inServiceArea, missingPaymentDetail, PASSENGER_CANCELLABLE, priceFor, quoteTrip, rideTotal, waitingFee } from "../lib/money";
import { cancelRide, createRide, genRef, submitRidePayment } from "../lib/trips";
import MapView from "../components/MapView";
import PlaceSearch from "../components/PlaceSearch";
import { calculateRoute } from "../lib/maps";
import { CategoryIcon, Empty, ErrorBox, SuccessBox, Spinner, Badge, statusTone, fmtDate } from "../components/ui";
import { uploadToCloudinary, FOLDERS } from "../lib/cloudinary";
import { MapPin, Navigation, X, Star, CreditCard, History, Wallet, LifeBuoy, Bell, Save, Phone, LocateFixed } from "lucide-react";
import { CHAMA_TOWN as CHAMA } from "../lib/geo";
import PushToggle from "../components/PushToggle";
import { useAsyncData, useFirestoreCollection, useFirestoreDocument } from "../lib/firestoreData";
import { isLowData, isOnline, useLowData } from "../lib/network";
import { userMessage } from "../lib/errors.js";
import { SERVICE_UNAVAILABLE, tryOfflineWrite } from "../lib/offlineQueue";
import { saveLocalPlaces } from "../lib/offlinePlaces";

const ACTIVE = ["requested", "accepted", "arriving_at_pickup", "arrived_at_pickup", "in_progress"];
const byNewest = (a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0);

export default function PassengerHome() {
  const { user, profile } = useAuth(); const navigate = useNavigate(); const location = useLocation();
  const lowData = useLowData();
  // Bottom-nav "Book" tab lands here: bring the booking form into view.
  useEffect(() => { if (location.hash === "#book") document.getElementById("book")?.scrollIntoView({ behavior: "smooth", block: "start" }); }, [location.hash]);
  const [cat, setCat] = useState("car");
  const [pickup, setPickup] = useState(null), [dest, setDest] = useState(null), [destName, setDestName] = useState(""), [pickupName, setPickupName] = useState("");
  const [gpsError, setGpsError] = useState(""), [mapTarget, setMapTarget] = useState("destination"), [pickupAccuracy, setPickupAccuracy] = useState(null);
  const [routeInfo, setRouteInfo] = useState(null);
  const [err, setErr] = useState(""), [info, setInfo] = useState(""), [busy, setBusy] = useState(false);
  const [rating, setRating] = useState(5), [payMethod, setPayMethod] = useState("cash"), [payRef, setPayRef] = useState(""), [proof, setProof] = useState(null);
  // The method for paying an existing ride starts from what was chosen when booking it.
  const [tripPay, setTripPay] = useState({ rideId: "", method: "" });
  const [justSaved, setJustSaved] = useState([]);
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
  const driverLocations = useFirestoreCollection("driver_locations", [["isOnline", "==", true]], { enabled: !!user && !hasActiveBooking && !lowData, limitTo: 30 });
  const savedAddresses = useAsyncData(async () => {
    if (!user) return [];
    const snap = await getDocs(query(collection(db, "saved_addresses"), where("userId", "==", user.uid)));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort(byNewest);
  }, [user?.uid]);
  const areasRequest = useAsyncData(getServiceAreas, []);
  const pricing = pricingRequest.data, paySettings = paymentRequest.data;
  const bookings = [...userBookings.rows].sort(byNewest);
  const drivers = driverLocations.rows.filter((d) => d.isOnline && d.verificationStatus === "approved" && d.category === cat).slice(0, 20);
  useEffect(() => {
    if (savedAddresses.data?.length) saveLocalPlaces(savedAddresses.data);
  }, [savedAddresses.data]);
  const saved = [...justSaved, ...(savedAddresses.data || []).filter((a) => !justSaved.some((j) => j.id === a.id))];
  // GPS is best-effort and never blocks booking: on refusal/failure the
  // pickup falls back to Chama town centre and the passenger can move the
  // pickup marker, search for the pickup, or retry detection below.
  const detectPickup = useCallback(() => {
    if (!navigator.geolocation) { setPickup(CHAMA); setGpsError("This browser has no GPS. Tap the map in Pickup mode, or search for your pickup place."); return; }
    const lowData = isLowData();
    navigator.geolocation.getCurrentPosition(
      (p) => { setPickup({ lat: p.coords.latitude, lng: p.coords.longitude }); setPickupAccuracy(p.coords.accuracy ? Math.round(p.coords.accuracy) : null); setGpsError(""); },
      () => { setPickup((current) => current || CHAMA); setGpsError("Location was not shared. Your pickup is set to Chama town — you can move it on the map, search for a place, or allow location and try again."); },
      { enableHighAccuracy: !lowData, maximumAge: lowData ? 60000 : 10000, timeout: 10000 });
  }, []);
  useEffect(() => { detectPickup(); }, [detectPickup]);
  useEffect(() => {
    let cancelled = false;
    if (pickup && dest) {
      setRouteInfo(null);
      calculateRoute(pickup, dest).then((info) => { if (!cancelled) setRouteInfo(info); }).catch(() => { if (!cancelled) setRouteInfo({ points: [pickup, dest], source: "No road route found — straight-line estimate only", routeUnavailable: true }); });
    } else setRouteInfo(null);
    return () => { cancelled = true; };
  }, [pickup?.lat, pickup?.lng, dest?.lat, dest?.lng]);
  const fare = useMemo(() => (pickup && dest && pricing ? quoteTrip(priceFor(pricing, cat), pickup, dest, routeInfo) : null), [pickup, dest, pricing, cat, routeInfo]);
  const activeBooking = bookings.find((b) => ACTIVE.includes(b.status));
  const booking = activeBooking || bookings[0];
  const pinRequest = useFirestoreDocument(PASSENGER_CANCELLABLE.includes(booking?.status) ? `booking_pins/${booking.id}` : null);
  // Only while a ride is active: the rules hide a driver who has gone offline.
  const trackedDriverRequest = useFirestoreDocument(activeBooking?.driverId ? `driver_locations/${activeBooking.driverId}` : null);
  const ratingRequest = useFirestoreCollection("ratings", [["passengerId", "==", user?.uid], ["bookingId", "==", booking?.id || ""]], { enabled: !!user && booking?.status === "completed" });
  const myRating = ratingRequest.rows[0];
  const lockRequest = useFirestoreDocument(user ? `booking_locks/${user.uid}` : null, { enabled: !!user });
  const feeDue = activeBooking ? 0 : lockRequest.data?.feeDue || 0;
  const payable = canSubmitPayment(booking);
  const tripPayMethod = tripPay.rideId === booking?.id && tripPay.method ? tripPay.method : booking?.paymentMethod || "cash";
  const walletRequest = useFirestoreDocument(user ? `wallets/${user.uid}` : null, { enabled: !!user && (payMethod === "cmt_wallet" || (payable && tripPayMethod === "cmt_wallet")) });
  const walletBalance = walletRequest.data?.balance || 0;
  const served = !pickup || inServiceArea(areasRequest.data, pickup);
  const tripPin = pinRequest.data?.pin || booking?.pin || "";
  const trackedDriver = trackedDriverRequest.data;
  // Only what a booking needs may stop one. Nearby drivers, saved addresses and the PIN are extras.
  const bookingError = pricingRequest.error || paymentRequest.error || userBookings.error || areasRequest.error || lockRequest.error || walletRequest.error;
  const bookingLoading = pricingRequest.loading || paymentRequest.loading || userBookings.loading || areasRequest.loading || lockRequest.loading || walletRequest.loading;
  const dataError = bookingError || driverLocations.error || savedAddresses.error || pinRequest.error;
  const dataLoading = bookingLoading || driverLocations.loading || savedAddresses.loading || pinRequest.loading;
  const retryData = () => { pricingRequest.retry(); paymentRequest.retry(); driverLocations.retry(); userBookings.retry(); areasRequest.retry(); lockRequest.retry(); walletRequest.retry(); savedAddresses.retry(); pinRequest.retry(); trackedDriverRequest.retry(); };

  const book = async () => {
    if (!isOnline()) return setErr(SERVICE_UNAVAILABLE);
    if (!pickup || !dest || !fare) return setErr("Set pickup and destination first.");
    if (!served) return setErr("CMT does not pick up from this location yet.");
    if (payMethod === "cmt_wallet" && walletBalance < fare.amount + feeDue) return setErr(`Your wallet has ${fmtZMW(walletBalance)}. Top up first or choose another payment method.`);
    setBusy(true); setErr(""); setInfo("");
    try {
      const ride = await createRide(db, { user, profile, category: cat, pickup, destination: dest, destinationName: destName, route: routeInfo, shownAmount: fare.amount, paymentMethod: payMethod });
      setInfo(`Booking ${ride.ref} created. Your trip PIN is ${ride.pin} — share it with your driver on arrival.`);
      setDest(null); setDestName("");
      await notify(user.uid, "Booking confirmed", `Ref ${ride.ref} — ${fmtZMW(ride.total)}. Waiting for a driver.`).catch((error) => setErr(`Booking was created, but the notification could not be sent: ${userMessage(error)}`));
    } catch (e) {
      if (e.code === "price-changed") { clearSettingsCache(); pricingRequest.retry(); }
      setErr(userMessage(e));
    } finally { setBusy(false); }
  };
  const cancel = async () => {
    if (!isOnline()) return setErr(SERVICE_UNAVAILABLE);
    if (!activeBooking) return;
    const fee = cancellationCharge(activeBooking);
    if (!confirm(fee > 0 ? `Your driver has already accepted. Cancelling now adds ${fmtZMW(fee)} to your next ride. Cancel anyway?` : "Cancel this booking? There is no charge.")) return;
    setErr(""); setInfo("");
    try {
      const charged = await cancelRide(db, { user, bookingId: activeBooking.id, expectedFee: fee });
      setInfo(charged > 0 ? `Booking cancelled. A cancellation fee of ${fmtZMW(charged)} will be added to your next ride.` : "Booking cancelled.");
    } catch (e) { setErr(userMessage(e)); }
  };
  const saveAddress = async () => {
    if (!dest || !destName.trim()) return setErr("Enter a destination name and map location first.");
    try {
      const address = { name: destName.trim(), ...dest };
      const result = await tryOfflineWrite({
        uid: user.uid, kind: "savedAddress.add", payload: address, label: "Saved destination",
        run: () => addDoc(collection(db, "saved_addresses"), { userId: user.uid, ...address, createdAt: serverTimestamp() }),
      });
      if (result?.queued) {
        setJustSaved((current) => [{ id: result.id, ...address }, ...current]);
        setInfo(result.message);
      } else {
        setJustSaved((current) => [{ id: result.id, ...address }, ...current]);
        setInfo("Destination saved to your addresses.");
      }
    } catch (e) { setErr(userMessage(e)); }
  };
  const needsReference = !["cash", "cmt_wallet"].includes(tripPayMethod);
  const paymentMissing = missingPaymentDetail({ method: tripPayMethod, reference: payRef, proof, settings: paySettings });
  const submitPayment = async () => {
    if (!booking) return;
    if (!isOnline()) return setErr(SERVICE_UNAVAILABLE);
    setBusy(true); setErr("");
    try {
      if (paymentMissing) throw new Error(paymentMissing);
      if (tripPayMethod === "cmt_wallet" && walletBalance < rideTotal(booking)) throw new Error(`Your wallet has ${fmtZMW(walletBalance)}, which does not cover ${fmtZMW(rideTotal(booking))}. Top up or choose another method.`);
      const uploaded = proof ? await uploadToCloudinary(proof, FOLDERS.payments, {}) : {};
      await submitRidePayment(db, { user, ride: booking, method: tripPayMethod, reference: payRef, proof: uploaded });
      setInfo("Payment submitted for verification. An admin will approve or reject it shortly."); setPayRef(""); setProof(null);
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(false); }
  };
  const rate = async () => {
    if (!booking?.driverId) return;
    try {
      const payload = { id: booking.id, kind: "booking", driverId: booking.driverId, stars: rating };
      const result = await tryOfflineWrite({
        uid: user.uid, kind: "rating.submit", payload, key: booking.id, label: "Driver rating",
        run: () => setDoc(doc(db, "ratings", booking.id), { bookingId: booking.id, passengerId: user.uid, driverId: booking.driverId, stars: rating, createdAt: serverTimestamp() }),
      });
      // A trusted trigger validates the completed booking and updates the driver aggregate.
      setInfo(result?.queued ? result.message : "Thanks for rating your driver.");
    } catch (e) { setErr(userMessage(e)); }
  };
  const chooseCategory = (id) => { if (id === "delivery") navigate("/deliveries"); else setCat(id); };
  return <div className="page">
    <h1>Book your ride</h1><p className="muted">Every Ride. One Platform. Choose a service, set your route, and track your driver.</p>
    <ErrorBox msg={dataError} onRetry={retryData} /><SuccessBox msg={info} />
    {dataLoading && <p className="muted" role="status">Loading booking data…</p>}
    <div className="grid-2">
      <div className="card" id="book"><h2>Where to?</h2>
        <div className="cats">{CATEGORIES.map((c) => <button key={c.id} className={cat === c.id ? "cat active" : "cat"} onClick={() => chooseCategory(c.id)}><CategoryIcon icon={c.icon} /><b>{c.label}</b><small>{c.desc}</small></button>)}</div>
        <div className="form">
          <label>Pickup (current location)<input readOnly value={pickup ? `${pickup.lat.toFixed(5)}, ${pickup.lng.toFixed(5)}` : "Detecting…"} /></label>
          {gpsError && <div className="alert warn" role="status">{gpsError}</div>}{pickupAccuracy != null && <p className="muted">GPS accuracy ±{pickupAccuracy} m</p>}
          <div className="row"><button type="button" className="btn ghost sm" onClick={detectPickup}><LocateFixed size={14} /> Use my GPS location</button><button type="button" className="btn ghost sm" onClick={() => setMapTarget("pickup")} aria-pressed={mapTarget === "pickup"}><MapPin size={14} /> Set pickup on map</button></div>
          <PlaceSearch label="Pickup place" query={pickupName} onQueryChange={setPickupName} placeholder="e.g. Chama Market, Hospital…" onSelect={(p) => { setPickup({ lat: p.lat, lng: p.lng }); setPickupName(p.name); setPickupAccuracy(null); setGpsError(""); }} />
          <PlaceSearch label="Destination place" query={destName} onQueryChange={setDestName} placeholder="e.g. Chama Market, Hospital…" onSelect={(p) => { setDest({ lat: p.lat, lng: p.lng }); setDestName(p.name); }} />
          <label>Destination (tap map to set)<input readOnly value={dest ? `${dest.lat.toFixed(5)}, ${dest.lng.toFixed(5)}` : "Tap the map"} /></label>
          <div className="row"><button type="button" className="btn ghost sm" onClick={saveAddress}><Save size={14} /> Save destination</button>{dest && <button type="button" className="btn ghost sm" onClick={() => { setDest(null); setDestName(""); }}><X size={14} /> Clear</button>}</div>
          <label>Payment method<select value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>{PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m.replaceAll("_", " ")}</option>)}</select></label>
          {payMethod === "cmt_wallet" ? <div className="alert info">Wallet balance: {walletRequest.loading ? "loading…" : fmtZMW(walletBalance)}. The fare is taken from it when an administrator approves your payment.</div> : payMethod !== "cash" && (paySettings?.instructions?.[payMethod] ? <div className="alert info">{paySettings.instructions[payMethod]}</div> : <div className="alert warn">Payment instructions have not been configured yet. Contact CMT support before paying.</div>)}
          {fare && <div className="fare-box"><span>{fare.km} km · ~{fare.mins} min (estimate){feeDue > 0 && <small> · includes {fmtZMW(feeDue)} cancellation fee from an earlier ride</small>}</span><b>{fmtZMW(fare.amount + feeDue)}</b></div>}
          {pricing && <p className="muted">Waiting is free for {priceFor(pricing, cat).freeWaitingMinutes} minutes after your driver arrives, then {fmtZMW(priceFor(pricing, cat).waitingPerMinute)} a minute. Cancelling after a driver accepts costs {fmtZMW(priceFor(pricing, cat).cancellationFee)}.</p>}
          {!served && <div className="alert warn">CMT does not pick up from your current location yet. We currently serve: {(areasRequest.data || []).filter((a) => a.active !== false).map((a) => a.name).join(", ")}.</div>}
          <ErrorBox msg={err} />
          <button className="btn primary block lg" onClick={book} disabled={busy || !fare || !routeInfo || !served || !!activeBooking || bookingLoading || !!bookingError}>{busy ? <Spinner /> : activeBooking ? "Active booking in progress" : `Confirm ${CATEGORIES.find((c) => c.id === cat).label} booking`}</button>
        </div>
        {saved.length > 0 && <div className="recent"><h3>Saved addresses</h3>{saved.map((a) => <button key={a.id} className="chip" onClick={() => { setDest({ lat: a.lat, lng: a.lng }); setDestName(a.name); }}><MapPin size={13} /> {a.name}</button>)}</div>}
      </div>
      <div className="card map-card"><div className="row"><button type="button" className="btn ghost sm" onClick={() => setMapTarget("destination")} aria-pressed={mapTarget === "destination"}><Navigation size={14} /> Set destination on map</button><button type="button" className="btn ghost sm" onClick={() => setMapTarget("pickup")} aria-pressed={mapTarget === "pickup"}><MapPin size={14} /> Set pickup on map</button></div><MapView center={pickup || CHAMA} markers={[{ ...(pickup || CHAMA), label: "Pickup" }, ...(dest ? [{ ...dest, label: "Destination" }] : []), ...(trackedDriver?.lat != null ? [{ lat: trackedDriver.lat, lng: trackedDriver.lng, label: "Your driver" }] : []), ...drivers.map((d) => ({ lat: d.lat, lng: d.lng, label: "Available driver" }))]} route={pickup && dest && !routeInfo?.routeUnavailable ? (routeInfo?.points || [pickup, dest]) : null} onMapClick={(p) => { if (mapTarget === "pickup") { setPickup(p); setPickupAccuracy(null); setGpsError(""); } else setDest(p); }} /><p className="muted"><Navigation size={13} /> {activeBooking ? (trackedDriver?.lat != null ? "Tracking your driver live." : activeBooking.driverId ? "Your driver's live location is not available right now." : "Waiting for a driver to accept.") : `${drivers.length} nearby ${cat} driver(s) online and approved.`} Tap the map to set the {mapTarget}.{routeInfo && !routeInfo.routeUnavailable && ` Route: ${routeInfo.source}${routeInfo.alternatives?.length ? ` (${routeInfo.alternatives.length + 1} route options)` : ""}.`}</p>{routeInfo?.routeUnavailable && <div className="alert warn">No road route was found between these points in the mapping data. The fare below uses the straight-line distance only — check the pins are correct, or contact CMT support if this road is missing.</div>}</div>
    </div>
    {booking && <div className="card tracking">
      <div className="row-between"><h2>{ACTIVE.includes(booking.status) ? "Active" : "Latest"} booking · {booking.ref}</h2><Badge tone={statusTone(booking.status)}>{booking.status.replaceAll("_", " ")}</Badge></div>
      {booking.status === "cancelled" ? <p>Cancelled. {feeDue > 0 ? `${fmtZMW(feeDue)} in cancellation fees will be added to your next ride.` : "Nothing to pay."}</p> : <p>To pay: <b>{fmtZMW(rideTotal(booking))}</b>{(waitingFee(booking) > 0 || booking.carriedFee > 0) && <span className="muted"> — fare {fmtZMW(booking.fare)}{waitingFee(booking) > 0 && ` + waiting ${fmtZMW(waitingFee(booking))}`}{booking.carriedFee > 0 && ` + earlier cancellation fee ${fmtZMW(booking.carriedFee)}`}</span>}</p>}
      {["requested", "accepted", "arriving_at_pickup", "arrived_at_pickup"].includes(booking.status) && <p>Trip PIN: <b className="pin">{pinRequest.loading ? "Loading…" : tripPin || "Unavailable"}</b> — give this to your driver to start the trip.{!pinRequest.loading && !tripPin && <button className="link" onClick={pinRequest.retry}>Retry PIN</button>}</p>}
      {booking.driverName && <p>Driver: <b>{booking.driverName}</b> · {booking.driverPlate} · {booking.driverPhone}</p>}
      {booking.status === "completed" && <><p>Trip completed.</p>{myRating ? <p className="muted">You rated this trip {myRating.stars} {myRating.stars === 1 ? "star" : "stars"}.</p> : !ratingRequest.loading && <div className="row"><label>Rate driver <select value={rating} onChange={(e) => setRating(+e.target.value)}>{[1, 2, 3, 4, 5].map((s) => <option key={s} value={s}>{s} stars</option>)}</select></label><button className="btn primary" onClick={rate}><Star size={15} /> Submit rating</button></div>}</>}
      {payable && <div className="pay-box"><h3><CreditCard size={16} /> Submit manual payment</h3><p className="muted">Pay {fmtZMW(rideTotal(booking))}, then submit it here. An admin verifies every payment — nothing is auto-approved.</p><div className="form"><label>Paid with<select value={tripPayMethod} onChange={(e) => setTripPay({ rideId: booking.id, method: e.target.value })}>{PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m.replaceAll("_", " ")}</option>)}</select></label>{tripPayMethod === "cmt_wallet" ? <div className="alert info">Wallet balance: {walletRequest.loading ? "loading…" : fmtZMW(walletBalance)}</div> : paySettings?.instructions?.[tripPayMethod] && <div className="alert info">{paySettings.instructions[tripPayMethod]}</div>}{needsReference && <label>Payment reference<input value={payRef} onChange={(e) => setPayRef(e.target.value)} placeholder="e.g. MoMo transaction ID" /></label>}{tripPayMethod !== "cmt_wallet" && <label>Payment proof photo<input type="file" accept="image/*" onChange={(e) => setProof(e.target.files[0])} /></label>}<button className="btn primary" onClick={submitPayment} disabled={busy || !!paymentMissing}>{busy ? <Spinner /> : "Submit for verification"}</button>{paymentMissing && <p className="muted">{paymentMissing}</p>}</div></div>}
      {booking.paymentSubmittedAt && ["pending", "under_review"].includes(booking.paymentStatus) && <div className="alert info">Your payment was submitted and is waiting for an administrator to check it.</div>}
      {["accepted", "arriving_at_pickup", "arrived_at_pickup"].includes(booking.status) && <p className="muted">You can submit your payment once the trip has started.</p>}
      {booking.status === "in_progress" && <p className="muted">The trip has started, so it can no longer be cancelled here. Contact CMT support if something is wrong.</p>}
      {PASSENGER_CANCELLABLE.includes(booking.status) && <button className="btn danger-ghost" onClick={cancel}><X size={15} /> Cancel booking</button>}
    </div>}
  </div>;
}

export function HistoryPage() {
  const { user } = useAuth();
  const request = useFirestoreCollection("bookings", [["passengerId", "==", user?.uid]], { enabled: !!user, orderBy: ["createdAt", "desc"], limitTo: 50 });
  const rows = [...request.rows].sort(byNewest);
  return <div className="page"><h1><History size={24} /> Ride history</h1><ErrorBox msg={request.error} onRetry={request.retry} />{request.loading ? <p className="muted" role="status">Loading ride history…</p> : request.error ? null : rows.length === 0 ? <Empty title="No trips yet" hint="Book your first ride from the home page." /> : <div className="table-wrap"><table><thead><tr><th>Ref</th><th>Service</th><th>Route</th><th>Charge</th><th>Status</th><th>Payment</th><th>Date</th></tr></thead><tbody>{rows.map((r) => <tr key={r.id}><td>{r.ref}</td><td>{r.category}</td><td>{r.destinationName || "—"}</td><td>{fmtZMW(r.status === "cancelled" ? r.cancellationFee : rideTotal(r))}</td><td><Badge tone={statusTone(r.status)}>{r.status.replaceAll("_", " ")}</Badge></td><td>{r.paymentStatus}</td><td>{fmtDate(r.createdAt)}</td></tr>)}</tbody></table></div>}</div>;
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
  const paySettings = useAsyncData(getPaymentSettings, []).data;
  const [topup, setTopup] = useState({ amount: "", method: "mtn_momo", reference: "" }), [proof, setProof] = useState(null), [busy, setBusy] = useState(false), [msg, setMsg] = useState(""), [err, setErr] = useState("");
  const submitTopup = async () => {
    if (!isOnline()) return setErr(SERVICE_UNAVAILABLE);
    setBusy(true); setErr(""); setMsg("");
    try {
      const amount = Number(topup.amount);
      if (!amount || amount <= 0) throw new Error("Enter a valid top-up amount");
      const missing = missingPaymentDetail({ ...topup, proof, settings: paySettings });
      if (missing) throw new Error(missing);
      let proofUrl = "", proofPublicId = "";
      if (proof) { const up = await uploadToCloudinary(proof, FOLDERS.payments); proofUrl = up.url; proofPublicId = up.publicId; }
      await addDoc(collection(db, "payments"), { type: "wallet_topup", ref: genRef("TOP"), userId: user.uid, amount, method: topup.method, reference: topup.reference, proofUrl, proofPublicId, status: "pending", createdAt: serverTimestamp() });
      setMsg("Wallet top-up submitted for administrator verification. Your balance will not change until approval.");
      setTopup({ amount: "", method: "mtn_momo", reference: "" }); setProof(null);
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(false); }
  };
  return <div className="page"><h1><Wallet size={24} /> Wallet &amp; payments</h1><SuccessBox msg={msg} /><ErrorBox msg={err} /><ErrorBox msg={dataError} onRetry={retryData} />{dataLoading && <p className="muted" role="status">Loading wallet data…</p>}<div className="stats-grid"><div className="stat"><span>CMT wallet balance</span><b>{dataError || dataLoading ? "—" : fmtZMW(wallet?.balance || 0)}</b></div><div className="stat"><span>Approved manual payments</span><b>{dataError || dataLoading ? "—" : fmtZMW(pays.filter((p) => p.status === "approved").reduce((s, p) => s + p.amount, 0))}</b></div></div>
    <div className="card" style={{ maxWidth: 560 }}><h2>Manual wallet top-up</h2><p className="muted">Pay using the administrator-provided instructions, then submit the reference. Approval is manual and audited.</p><div className="form"><label>Amount (ZMW)<input type="number" min="0.01" step="0.01" value={topup.amount} onChange={(e) => setTopup({ ...topup, amount: e.target.value })} /></label><label>Payment method<select value={topup.method} onChange={(e) => setTopup({ ...topup, method: e.target.value })}>{PAYMENT_METHODS.filter((m) => m !== "cmt_wallet").map((m) => <option key={m} value={m}>{m.replaceAll("_", " ")}</option>)}</select></label>{topup.method !== "cash" && paySettings?.instructions?.[topup.method] && <div className="alert info">{paySettings.instructions[topup.method]}</div>}<label>Payment reference<input value={topup.reference} onChange={(e) => setTopup({ ...topup, reference: e.target.value })} /></label><label>Payment proof photo<input type="file" accept="image/*" onChange={(e) => setProof(e.target.files[0])} /></label><button className="btn primary" onClick={submitTopup} disabled={busy}>{busy ? <Spinner /> : "Submit top-up for verification"}</button></div></div>
    <h2>Payment records</h2>{dataError || dataLoading ? null : pays.length === 0 ? <Empty title="No payments yet" hint="Manual payments you submit will appear here with their verification status." /> : <div className="table-wrap"><table><thead><tr><th>Ref</th><th>Type</th><th>Amount</th><th>Method</th><th>Reference</th><th>Status</th><th>Date</th></tr></thead><tbody>{pays.map((p) => <tr key={p.id}><td>{p.ref}</td><td>{p.type === "wallet_topup" ? "Wallet top-up" : "Trip / delivery"}</td><td>{fmtZMW(p.amount)}</td><td>{p.method.replaceAll("_", " ")}</td><td>{p.reference || "—"}</td><td><Badge tone={statusTone(p.status)}>{p.status.replaceAll("_", " ")}</Badge></td><td>{fmtDate(p.createdAt)}</td></tr>)}</tbody></table></div>}
    <h2>Wallet transactions</h2>{dataError || dataLoading ? null : transactions.length === 0 ? <Empty title="No wallet transactions" /> : <div className="table-wrap"><table><thead><tr><th>Type</th><th>Amount</th><th>Date</th></tr></thead><tbody>{transactions.map((t) => <tr key={t.id}><td>{t.type}</td><td>{fmtZMW(t.amount)}</td><td>{fmtDate(t.createdAt)}</td></tr>)}</tbody></table></div>}
  </div>;
}

export function SupportPage() {
  const { user } = useAuth(); const [f, setF] = useState({ subject: "", message: "", type: "support" }), [msg, setMsg] = useState(""), [err, setErr] = useState("");
  const send = async () => {
    setErr("");
    try {
      if (!f.subject.trim() || !f.message.trim()) throw new Error("Subject and message are required.");
      const form = { type: f.type, subject: f.subject.trim(), message: f.message.trim() };
      const result = await tryOfflineWrite({
        uid: user.uid, kind: "support.submit", payload: form, label: "Support request",
        run: () => addDoc(collection(db, form.type === "complaint" ? "complaints" : "support_tickets"), { userId: user.uid, ...form, status: "open", createdAt: serverTimestamp() }),
      });
      setMsg(result?.queued ? result.message : "Ticket submitted. Our team will respond shortly.");
      if (!result?.queued) setF({ subject: "", message: "", type: "support" });
    } catch (e) { setErr(userMessage(e)); }
  };
  return <div className="page"><h1><LifeBuoy size={24} /> Support</h1><SuccessBox msg={msg} /><ErrorBox msg={err} /><div className="card" style={{ maxWidth: 560 }}><div className="form"><label>Request type<select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}><option value="support">Support request</option><option value="complaint">Complaint</option></select></label><label>Subject<input value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /></label><label>Message<textarea rows={4} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} /></label><button className="btn primary" onClick={send}>Submit ticket</button></div></div><div className="card" style={{ maxWidth: 560 }}><h3><Phone size={16} /> Need urgent help?</h3><p className="muted">For an emergency, contact the local emergency services first. CMT support can then investigate the trip or delivery.</p></div></div>;
}

const NOTIFICATION_PAGE = 50;

export function NotificationsPage() {
  const { user } = useAuth();
  // Same bounded query as the header badge, so both share one Firestore
  // listener. Older notifications are fetched only when explicitly requested.
  const request = useFirestoreCollection("notifications", [["userId", "==", user?.uid]], { enabled: !!user, orderBy: ["createdAt", "desc"], limitTo: NOTIFICATION_PAGE });
  const [older, setOlder] = useState([]), [loadingOlder, setLoadingOlder] = useState(false), [hasMore, setHasMore] = useState(false), [err, setErr] = useState(""), [msg, setMsg] = useState("");
  useEffect(() => { if (request.rows.length === NOTIFICATION_PAGE) setHasMore(true); }, [request.rows.length]);
  const rows = [...request.rows, ...older.filter((o) => !request.rows.some((r) => r.id === o.id))].sort(byNewest);
  const lastRow = rows[rows.length - 1];
  const loadOlder = async () => {
    if (!isOnline()) return setErr(SERVICE_UNAVAILABLE);
    if (!user || !lastRow?.createdAt) return;
    setLoadingOlder(true); setErr("");
    try {
      const snap = await getDocs(query(collection(db, "notifications"), where("userId", "==", user.uid), orderBy("createdAt", "desc"), startAfter(lastRow.createdAt), limit(NOTIFICATION_PAGE)));
      const fetched = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      setOlder((current) => [...current, ...fetched.filter((n) => !current.some((c) => c.id === n.id))]);
      setHasMore(fetched.length === NOTIFICATION_PAGE);
    } catch (error) { setErr(userMessage(error)); } finally { setLoadingOlder(false); }
  };
  const markRead = async (id) => {
    setErr("");
    try {
      const result = await tryOfflineWrite({
        uid: user.uid, kind: "notification.markRead", payload: { notificationId: id }, key: id, label: "Notification",
        run: () => updateDoc(doc(db, "notifications", id), { read: true }),
      });
      if (result?.queued) setMsg(result.message);
    } catch (error) { setErr(userMessage(error)); }
  };
  return <div className="page"><h1><Bell size={24} /> Notifications</h1><PushToggle /><ErrorBox msg={err} /><SuccessBox msg={msg} /><ErrorBox msg={request.error} onRetry={request.retry} />{request.loading ? <p className="muted" role="status">Loading notifications…</p> : request.error ? null : rows.length === 0 ? <Empty title="No notifications" /> : <>{rows.map((n) => <div key={n.id} className="card notif"><b>{n.title}</b><p>{n.body}</p><small className="muted">{fmtDate(n.createdAt)}</small>{!n.read && <button className="link" onClick={() => markRead(n.id)}>Mark read</button>}</div>)}{hasMore && <button className="btn ghost block" onClick={loadOlder} disabled={loadingOlder}>{loadingOlder ? <Spinner /> : "Load older notifications"}</button>}</>}</div>;
}
