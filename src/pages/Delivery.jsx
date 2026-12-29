import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { doc, getDoc } from "firebase/firestore";
import { db } from "../lib/firestore";
import { useAuth } from "../context/AuthContext";
import { clearSettingsCache, fmtZMW, getPaymentSettings, getServiceAreas, notify, PAYMENT_METHODS } from "../lib/domain";
import { canResubmitDeliveryPayment, inServiceArea, missingPaymentDetail } from "../lib/money";
import { cancelDelivery, createDelivery, resubmitDeliveryPayment } from "../lib/trips";
import { uploadToCloudinary, FOLDERS } from "../lib/cloudinary";
import MapView from "../components/MapView";
import PlaceSearch from "../components/PlaceSearch";
import { calculateRoute, ROUTE_UNAVAILABLE_MESSAGE } from "../lib/maps";
import { locationState, trackingMessage } from "../lib/liveTracking";
import useNow from "../lib/useNow";
import { getDirectory, PRICING_CONFIG_IDS } from "../lib/locations";
import { quoteDelivery } from "../lib/pricing";
import { Badge, Empty, ErrorBox, SuccessBox, Spinner, statusTone, fmtDate } from "../components/ui";
import { Package, MapPin, Navigation, ShieldCheck, LocateFixed, Star } from "lucide-react";
import { setDoc, serverTimestamp } from "firebase/firestore";
import { CHAMA_TOWN as CHAMA } from "../lib/geo";
import { useAsyncData, useFirestoreCollection, useFirestoreDocument } from "../lib/firestoreData";
import { isLowData, isOnline } from "../lib/network";
import { userMessage } from "../lib/errors.js";
import { SERVICE_UNAVAILABLE, tryOfflineWrite } from "../lib/offlineQueue";

/** Shown on a delivery whose payment an administrator rejected. */
function PayAgain({ delivery, user, settings, onPaid }) {
  const [method, setMethod] = useState(delivery.paymentMethod || "mtn_momo"), [reference, setReference] = useState(""), [proof, setProof] = useState(null), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const walletRequest = useFirestoreDocument(method === "cmt_wallet" ? `wallets/${user.uid}` : null), balance = walletRequest.data?.balance || 0;
  const needsReference = !["cash", "cmt_wallet"].includes(method), missing = missingPaymentDetail({ method, reference, proof, settings });
  const submit = async () => {
    if (!isOnline()) return setErr(SERVICE_UNAVAILABLE);
    setBusy(true); setErr("");
    try {
      if (missing) throw new Error(missing);
      if (method === "cmt_wallet" && balance < delivery.price) throw new Error(`Your wallet has ${fmtZMW(balance)}, which does not cover ${fmtZMW(delivery.price)}. Top up or choose another method.`);
      const uploaded = proof ? await uploadToCloudinary(proof, FOLDERS.payments) : {};
      await resubmitDeliveryPayment(db, { user, delivery, method, reference: needsReference ? reference.trim() : "", proof: uploaded });
      onPaid();
    } catch (e) { setErr(userMessage(e)); setBusy(false); }
  };
  return <div className="pay-box"><h3>Submit payment again</h3><p className="muted">CMT rejected the last payment. The reason is in your notifications. Pay {fmtZMW(delivery.price)}, then submit it here.</p><ErrorBox msg={err} /><div className="form">
    <label>Paid with<select value={method} onChange={(e) => setMethod(e.target.value)}>{PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m.replaceAll("_", " ")}</option>)}</select></label>
    {method === "cmt_wallet" ? <div className="alert info">Wallet balance: {walletRequest.loading ? "loading…" : fmtZMW(balance)}</div> : settings?.instructions?.[method] && <div className="alert info">{settings.instructions[method]}</div>}
    {needsReference && <label>New payment reference<input value={reference} onChange={(e) => setReference(e.target.value)} /></label>}
    {method !== "cmt_wallet" && <label>Payment proof photo<input type="file" accept="image/*" onChange={(e) => setProof(e.target.files[0])} /></label>}
    <button className="btn primary" onClick={submit} disabled={busy || !!missing}>{busy ? <Spinner /> : "Submit payment"}</button>{missing && <p className="muted">{missing}</p>}
  </div></div>;
}

/** Rate the courier after a delivered parcel (aggregate updated server-side). */
function DeliveryRating({ delivery, user }) {
  const request = useFirestoreCollection("ratings", [["passengerId", "==", user?.uid], ["deliveryId", "==", delivery.id]], { enabled: !!user });
  const [stars, setStars] = useState(5), [msg, setMsg] = useState(""), [err, setErr] = useState("");
  const mine = request.rows[0];
  const rate = async () => {
    setErr("");
    try {
      const payload = { id: delivery.id, kind: "delivery", driverId: delivery.driverId, stars };
      const result = await tryOfflineWrite({
        uid: user.uid, kind: "rating.submit", payload, key: `delivery:${delivery.id}`, label: "Courier rating",
        run: () => setDoc(doc(db, "ratings", delivery.id), { deliveryId: delivery.id, passengerId: user.uid, driverId: delivery.driverId, stars, createdAt: serverTimestamp() }),
      });
      setMsg(result?.queued ? result.message : "Thanks for rating your courier.");
    } catch (e) { setErr(userMessage(e)); }
  };
  if (request.loading) return null;
  if (mine) return <p className="muted">You rated this delivery {mine.stars} {mine.stars === 1 ? "star" : "stars"}.</p>;
  return <div className="row"><ErrorBox msg={err} /><SuccessBox msg={msg} /><label>Rate courier <select value={stars} onChange={(e) => setStars(+e.target.value)}>{[1, 2, 3, 4, 5].map((s) => <option key={s} value={s}>{s} stars</option>)}</select></label><button className="btn primary sm" onClick={rate}><Star size={15} /> Submit rating</button></div>;
}

export default function DeliveryPage() {
  const { user, profile } = useAuth();
  const [collectionPoint, setCollectionPoint] = useState(null), [destination, setDestination] = useState(null);
  const [collectionName, setCollectionName] = useState(""), [destinationName, setDestinationName] = useState("");
  const [parcel, setParcel] = useState({ description: "", recipientName: "", recipientPhone: "", weight: "", weightCategory: "light", size: "medium" });
  const [deliveryVehicle, setDeliveryVehicle] = useState("moto");
  const [extraStops, setExtraStops] = useState(0), [remoteArea, setRemoteArea] = useState(false), [specialHandling, setSpecialHandling] = useState(false);
  const [photo, setPhoto] = useState(null), [progress, setProgress] = useState(0);
  const pricingRequest = useAsyncData(getDirectory, []);
  const paymentRequest = useAsyncData(getPaymentSettings, []);
  const deliveriesRequest = useFirestoreCollection("deliveries", [["passengerId", "==", user?.uid]], { enabled: !!user, orderBy: ["createdAt", "desc"], limitTo: 50 });
  const deliveries = [...deliveriesRequest.rows].sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
  const [method, setMethod] = useState("mtn_momo"), [reference, setReference] = useState(""), [proof, setProof] = useState(null);
  const [routeInfo, setRouteInfo] = useState(null), [activeMap, setActiveMap] = useState("destination");
  const [err, setErr] = useState(""), [msg, setMsg] = useState(""), [busy, setBusy] = useState(false);
  const [pinRefresh, setPinRefresh] = useState(0);
  const areasRequest = useAsyncData(getServiceAreas, []);
  const walletRequest = useFirestoreDocument(user ? `wallets/${user.uid}` : null, { enabled: !!user && method === "cmt_wallet" });
  const deliveryRule = pricingRequest.data?.pricingConfigs?.[PRICING_CONFIG_IDS.delivery] || null;
  const paymentSettings = paymentRequest.data, walletBalance = walletRequest.data?.balance || 0;
  const served = !collectionPoint || inServiceArea(areasRequest.data, collectionPoint);
  const needsReference = !["cash", "cmt_wallet"].includes(method);
  // PINs are immutable once issued, so cache them per delivery and only fetch
  // missing ones — previously every realtime snapshot re-fetched every PIN,
  // and one missing PIN failed the whole page. A missing PIN now degrades to
  // "Unavailable" on that row only.
  const pinCacheRef = useRef({});
  const deliveryIdsKey = deliveriesRequest.rows.map((d) => d.id).sort().join(",");
  const pinRequest = useAsyncData(async () => {
    if (!user) return {};
    const missing = deliveriesRequest.rows.filter((d) => !(d.id in pinCacheRef.current));
    await Promise.all(missing.map(async (d) => {
      try {
        const snap = await getDoc(doc(db, "delivery_pins", d.id));
        const pin = (snap.exists() ? snap.data().pin : "") || d.pin || "";
        if (pin) pinCacheRef.current[d.id] = pin;
      } catch { /* leave uncached so a retry/online refresh can fetch it */ }
    }));
    return { ...pinCacheRef.current };
  }, [user?.uid, deliveryIdsKey, pinRefresh]);
  const pins = pinRequest.data || {};
  const dataError = pricingRequest.error || paymentRequest.error || areasRequest.error || walletRequest.error || deliveriesRequest.error || pinRequest.error;
  const dataLoading = pricingRequest.loading || paymentRequest.loading || areasRequest.loading || walletRequest.loading || deliveriesRequest.loading || (deliveries.length > 0 && pinRequest.loading);
  const retryData = () => { pricingRequest.retry(); paymentRequest.retry(); areasRequest.retry(); walletRequest.retry(); deliveriesRequest.retry(); pinRequest.retry(); };
  useEffect(() => {
    const refresh = () => setPinRefresh((value) => value + 1);
    window.addEventListener("online", refresh);
    return () => window.removeEventListener("online", refresh);
  }, []);
  const [gpsError, setGpsError] = useState(""), [collectionAccuracy, setCollectionAccuracy] = useState(null);
  // Best-effort GPS for the collection point; refusal is never blocking.
  const detectCollection = useCallback(() => {
    if (!navigator.geolocation) { setCollectionPoint(CHAMA); setGpsError("This browser has no GPS. Set the collection point on the map."); return; }
    const lowData = isLowData();
    navigator.geolocation.getCurrentPosition(
      (p) => { setCollectionPoint({ lat: p.coords.latitude, lng: p.coords.longitude }); setCollectionAccuracy(p.coords.accuracy ? Math.round(p.coords.accuracy) : null); setGpsError(""); },
      () => { setCollectionPoint((current) => current || CHAMA); setGpsError("Location was not shared. Collection is set to Chama town — move it on the map or allow location and try again."); },
      { enableHighAccuracy: !lowData, maximumAge: lowData ? 60000 : 10000, timeout: 10000 });
  }, []);
  useEffect(() => { detectCollection(); }, [detectCollection]);
  useEffect(() => {
    let cancelled = false;
    if (collectionPoint && destination) {
      setRouteInfo(null);
      calculateRoute(collectionPoint, destination, {
        category: deliveryVehicle === "bicycle" ? "bicycle" : "moto",
        verifiedRoutes: pricingRequest.data?.routes || [],
      }).then((info) => { if (!cancelled) setRouteInfo(info); }).catch(() => { if (!cancelled) setRouteInfo({ points: [], source: "unavailable", routeUnavailable: true, error: ROUTE_UNAVAILABLE_MESSAGE }); });
    } else setRouteInfo(null);
    return () => { cancelled = true; };
  }, [collectionPoint?.lat, collectionPoint?.lng, destination?.lat, destination?.lng, deliveryVehicle, pricingRequest.data?.routes]);
  const price = useMemo(() => (collectionPoint && destination && deliveryRule
    ? quoteDelivery({
        from: collectionPoint, to: destination, route: routeInfo, pricingRule: deliveryRule,
        vehicle: deliveryVehicle,
        parcel: { weightCategory: parcel.weightCategory || "light", size: parcel.size || "medium", additionalStops: extraStops, remoteArea, specialHandling },
      })
    : null), [collectionPoint, destination, deliveryRule, routeInfo, deliveryVehicle, parcel.weightCategory, parcel.size, extraStops, remoteArea, specialHandling]);
  const book = async () => {
    if (!isOnline()) return setErr(SERVICE_UNAVAILABLE);
    setErr(""); setMsg(""); setBusy(true);
    try {
      if (!collectionPoint || !destination || !price) throw new Error("Set both collection and destination on the map.");
      if (!served) throw new Error("CMT does not collect from this location yet.");
      if (!parcel.description.trim() || !parcel.recipientName.trim() || !parcel.recipientPhone.trim()) throw new Error("Add a parcel description and recipient name/phone.");
      const missing = missingPaymentDetail({ method, reference, proof, settings: paymentSettings });
      if (missing) throw new Error(missing);
      if (method === "cmt_wallet" && walletBalance < price.amount) throw new Error(`Your wallet has ${fmtZMW(walletBalance)}. Top up first or choose another payment method.`);
      const photoUpload = photo ? await uploadToCloudinary(photo, FOLDERS.deliveries, { onProgress: setProgress }) : {};
      const proofUpload = proof ? await uploadToCloudinary(proof, FOLDERS.payments, { onProgress: setProgress }) : {};
      const delivery = await createDelivery(db, {
        user, profile, collectionPoint, destination, collectionName, destinationName, parcel,
        route: routeInfo, shownAmount: price.amount, paymentMethod: method, reference: needsReference ? reference : "",
        photo: photoUpload, proof: proofUpload,
        pricingRuleId: PRICING_CONFIG_IDS.delivery, routeSource: routeInfo.source,
        deliveryVehicle,
        deliveryOptions: { weightCategory: parcel.weightCategory || "light", additionalStops: extraStops, remoteArea, specialHandling },
        fareBreakdown: { metered: price.metered, discount: price.discountAmount, promotion: price.promotionLabel, pricingRuleId: price.pricingRuleId, routeSource: routeInfo.source, breakdown: price.breakdown, parcelCharges: price.parcelCharges },
      });
      setMsg(`Delivery ${delivery.ref} created. Keep the recipient PIN ${delivery.pin} private and share it only when handing over the parcel.`);
      setParcel({ description: "", recipientName: "", recipientPhone: "", weight: "", weightCategory: "light", size: "medium" }); setExtraStops(0); setRemoteArea(false); setSpecialHandling(false); setPhoto(null); setProof(null); setReference("");
      await notify(user.uid, "Delivery booked", `${delivery.ref} is waiting for a courier. Delivery PIN: ${delivery.pin}.`).catch((error) => setErr(`Delivery was created, but the notification could not be sent: ${userMessage(error)}`));
    } catch (e) {
      if (e.code === "price-changed") { clearSettingsCache(); pricingRequest.retry(); }
      setErr(userMessage(e));
    } finally { setBusy(false); }
  };
  const cancel = async (d) => {
    if (!isOnline()) return setErr(SERVICE_UNAVAILABLE);
    if (d.status !== "pending") return setErr("Only pending deliveries can be cancelled by the customer.");
    try { await cancelDelivery(db, { user, deliveryId: d.id }); setMsg("Delivery cancelled."); } catch (e) { setErr(userMessage(e)); }
  };
  const activeDelivery = deliveries.find((d) => ["pending", "accepted", "arriving_at_pickup", "arrived_at_pickup", "parcel_collected", "in_transit"].includes(d.status));
  // Live courier position for the active delivery only — a customer can never
  // read a courier's location outside their own job.
  const courierRequest = useFirestoreDocument(activeDelivery?.driverId ? `driver_locations/${activeDelivery.driverId}` : null);
  // Re-evaluated on a clock so a courier who stops sending updates is never
  // still shown as live.
  const deliveryClock = useNow(30_000, Boolean(courierRequest.data));
  const courierFix = locationState(courierRequest.data, { now: deliveryClock });
  const center = collectionPoint || destination || CHAMA;
  return <div className="page">
    <h1><Package size={26} /> CMT Delivery</h1><p className="muted">Book a motorcycle or bicycle courier for parcels and goods in Chama.</p>
    <ErrorBox msg={dataError} onRetry={retryData} /><SuccessBox msg={msg} />
    {dataLoading && <p className="muted" role="status">Loading delivery data…</p>}
    <div className="grid-2">
      <div className="card"><h2>Parcel details</h2><div className="form">
        <PlaceSearch label="Collection place" query={collectionName} onQueryChange={setCollectionName} placeholder="Sender / collection point" directory={pricingRequest.data} onSelect={(p) => { setCollectionPoint({ lat: p.lat, lng: p.lng }); setCollectionName(p.name); setCollectionAccuracy(null); setGpsError(""); }} />
        <label>Collection point<input readOnly value={collectionPoint ? `${collectionPoint.lat.toFixed(5)}, ${collectionPoint.lng.toFixed(5)}` : "Detecting…"} /></label>
        {gpsError && <div className="alert warn" role="status">{gpsError}</div>}{collectionAccuracy != null && <p className="muted">GPS accuracy ±{collectionAccuracy} m</p>}
        <div className="row"><button type="button" className="btn ghost sm" onClick={detectCollection}><LocateFixed size={14} /> Use my GPS location</button><button type="button" className="btn ghost sm" onClick={() => setActiveMap("collection")}><MapPin size={14} /> Set collection on map</button></div>
        <PlaceSearch label="Destination place" query={destinationName} onQueryChange={setDestinationName} placeholder="Recipient / delivery destination" directory={pricingRequest.data} onSelect={(p) => { setDestination({ lat: p.lat, lng: p.lng }); setDestinationName(p.name); }} />
        <label>Destination<input readOnly value={destination ? `${destination.lat.toFixed(5)}, ${destination.lng.toFixed(5)}` : "Tap the map to set"} /></label>
        <button type="button" className="btn ghost sm" onClick={() => setActiveMap("destination")}><Navigation size={14} /> Set destination on map</button>
        <label>Parcel description<textarea rows={3} value={parcel.description} onChange={(e) => setParcel({ ...parcel, description: e.target.value })} placeholder="What are you sending? Include fragile items." /></label>
        <label>Recipient name<input value={parcel.recipientName} onChange={(e) => setParcel({ ...parcel, recipientName: e.target.value })} /></label>
        <label>Recipient phone<input value={parcel.recipientPhone} onChange={(e) => setParcel({ ...parcel, recipientPhone: e.target.value })} /></label>
        <label>Approximate weight (optional)<input value={parcel.weight} onChange={(e) => setParcel({ ...parcel, weight: e.target.value })} /></label>
        <div className="grid-2"><label>Parcel category<select value={parcel.category || "general"} onChange={(e) => setParcel({ ...parcel, category: e.target.value })}><option value="general">General goods</option><option value="documents">Documents</option><option value="food">Food</option><option value="fragile">Fragile</option><option value="large">Large / bulky</option></select></label><label>Parcel size<select value={parcel.size || "medium"} onChange={(e) => setParcel({ ...parcel, size: e.target.value })}><option value="small">Small (fits a bag)</option><option value="medium">Medium</option><option value="large">Large (needs space)</option></select></label></div>
        <div className="grid-2"><label>Courier vehicle<select value={deliveryVehicle} onChange={(e) => setDeliveryVehicle(e.target.value)}><option value="moto">Motorcycle courier</option><option value="bicycle">Bicycle courier</option></select></label><label>Parcel weight<select value={parcel.weightCategory || "light"} onChange={(e) => setParcel({ ...parcel, weightCategory: e.target.value })}><option value="light">Light</option><option value="medium">Medium</option><option value="heavy">Heavy</option></select></label></div>
        <div className="row"><label style={{ flex: "1 1 140px" }}>Additional stops<input type="number" min="0" max="5" step="1" value={extraStops} onChange={(e) => setExtraStops(Math.max(0, Math.min(5, Math.floor(Number(e.target.value) || 0))))} /></label>
        <label className="check"><input type="checkbox" checked={remoteArea} onChange={(e) => setRemoteArea(e.target.checked)} /> Remote area</label>
        <label className="check"><input type="checkbox" checked={specialHandling} onChange={(e) => setSpecialHandling(e.target.checked)} /> Special handling (fragile / careful)</label></div>
        <label>Parcel photograph<input type="file" accept="image/*" onChange={(e) => setPhoto(e.target.files[0])} /></label>
        {progress > 0 && <div className="progress"><span style={{ width: progress + "%" }} /></div>}
      </div></div>
      <div className="card"><h2>Price &amp; manual payment</h2>
        <MapView center={center}
          markers={[
            { ...(collectionPoint || CHAMA), kind: "pickup", id: "collection", label: "Collection" },
            ...(destination ? [{ ...destination, kind: "destination", id: "destination", label: "Destination" }] : []),
            ...(courierFix.hasFix ? [{ id: "courier", kind: "driver", lat: courierFix.lat, lng: courierFix.lng, stale: !courierFix.live, label: `Courier — ${courierFix.label}` }] : []),
          ]}
          routes={routeInfo?.points?.length > 1 ? [{ points: routeInfo.points, colour: "#F47A20", width: 5 }] : []}
          onMapClick={(p) => { if (activeMap === "collection") { setCollectionPoint(p); setCollectionAccuracy(null); setGpsError(""); } else setDestination(p); }}
          height={260} />
        {activeDelivery && <p className="muted" role="status"><Navigation size={13} /> {activeDelivery.driverName
          ? trackingMessage({ bookingStatus: activeDelivery.status, location: courierFix, driverName: activeDelivery.driverName })
          : "Waiting for a CMT courier to accept this delivery."}</p>}
        <p className="muted">Map selection: <b>{activeMap}</b>. {price ? `${price.km} km · approximately ${price.mins} min road estimate · ${routeInfo.source}` : "Set both points to calculate a real road route and fare estimate."}</p>
        {routeInfo?.routeUnavailable && <div className="alert warn">{routeInfo.error || ROUTE_UNAVAILABLE_MESSAGE}</div>}
        {price && <div className="fare-box"><span>CMT Delivery</span><b>{fmtZMW(price.amount)}</b></div>}
        {price?.breakdown && <p className="muted">Delivery price before you confirm: courier base {fmtZMW(price.breakdown.baseFare)} + {price.breakdown.distanceKm} km × {fmtZMW(price.breakdown.perKm)} ({fmtZMW(price.breakdown.distanceCharge)}) + time {fmtZMW(price.breakdown.timeCharge)}{price.parcelCharges?.total > 0 ? ` + parcel charges ${fmtZMW(price.parcelCharges.total)}` : ""}{price.discountAmount > 0 ? ` − ${price.promotionLabel || "promotion"} (${fmtZMW(price.discountAmount)})` : ""} · {routeInfo.source}{routeInfo.distanceSource === "admin_verified" ? " (distance measured and approved by CMT)" : ""}.</p>}
        <div className="form">
          <label>Payment method<select value={method} onChange={(e) => setMethod(e.target.value)}>{PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m.replaceAll("_", " ")}</option>)}</select></label>
          {method === "cmt_wallet" ? <div className="alert info">Wallet balance: {walletRequest.loading ? "loading…" : fmtZMW(walletBalance)}. The price is taken from it when an administrator approves your payment.</div> : paymentSettings?.instructions?.[method] && <div className="alert info">{paymentSettings.instructions[method]}</div>}
          {needsReference && <label>Payment reference<input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Transaction reference" /></label>}
          <label>Payment proof (optional unless required by CMT)<input type="file" accept="image/*" onChange={(e) => setProof(e.target.files[0])} /></label>
          <div className="alert warn"><ShieldCheck size={16} /> Payment stays pending until a CMT administrator verifies it. No automatic approval.</div>
          {!served && <div className="alert warn">CMT does not collect from this location yet. We currently serve: {(areasRequest.data || []).filter((a) => a.active !== false).map((a) => a.name).join(", ")}.</div>}
          <ErrorBox msg={err} />
          <button className="btn primary block lg" onClick={book} disabled={busy || !price || !routeInfo || routeInfo?.routeUnavailable || !served || !!activeDelivery || dataLoading || !!dataError}>{busy ? <Spinner /> : activeDelivery ? "Active delivery in progress" : "Book delivery"}</button>
        </div>
      </div>
    </div>
    <h2>Your deliveries</h2>
    {dataError || dataLoading ? null : deliveries.length === 0 ? <Empty title="No deliveries yet" hint="Your booking and tracking updates will appear here." /> : deliveries.map((d) => <div className="card delivery-card" key={d.id}>
      <div className="row-between"><div><b>{d.ref}</b><p className="muted">{d.parcelDescription} · {fmtDate(d.createdAt)}</p></div><Badge tone={statusTone(d.status)}>{d.status.replaceAll("_", " ")}</Badge></div>
      <p><MapPin size={14} /> {d.collectionName || "Collection"} → <b>{d.destinationName || "Destination"}</b></p>
      <p>Recipient: {d.recipientName} · {d.recipientPhone} · Delivery PIN: <b className="pin">{pinRequest.loading ? "Loading…" : pins[d.id] || d.pin || "Unavailable"}</b></p>
      <p>Price: <b>{fmtZMW(d.price)}</b> · Payment: <Badge tone={statusTone(d.paymentStatus)}>{d.paymentStatus}</Badge></p>
      {d.driverName && <p>Courier: <b>{d.driverName}</b>{d.driverPhone && !["delivered", "cancelled"].includes(d.status) ? <> · <a href={`tel:${d.driverPhone}`}>{d.driverPhone}</a></> : null}</p>}{(d.parcelCategory || d.parcelSize) && <p className="muted">Parcel: {[d.parcelCategory, d.parcelSize].filter(Boolean).join(" · ")}</p>}
      {d.parcelPhotoUrl && <a href={d.parcelPhotoUrl} target="_blank" rel="noreferrer">View parcel photo</a>}
      {d.proofOfDeliveryUrl && <> · <a href={d.proofOfDeliveryUrl} target="_blank" rel="noreferrer">Proof of delivery</a></>}
      {canResubmitDeliveryPayment(d) && <PayAgain delivery={d} user={user} settings={paymentSettings} onPaid={() => { setErr(""); setMsg("Payment submitted for verification."); }} />}
      {d.status === "delivered" && d.driverId && <DeliveryRating delivery={d} user={user} />}
      {d.status === "pending" && <button className="btn danger-ghost sm" onClick={() => cancel(d)}>Cancel delivery</button>}
    </div>)}
  </div>;
}
