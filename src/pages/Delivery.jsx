import { useEffect, useRef, useState } from "react";
import { collection, doc, getDoc, runTransaction, serverTimestamp } from "firebase/firestore";
import { db } from "../lib/firebase";
import { useAuth } from "../context/AuthContext";
import { calcFare, fmtZMW, genPin, genRef, getPricingRules, getPaymentSettings, haversineKm, notify, PAYMENT_METHODS } from "../lib/domain";
import { uploadToCloudinary, FOLDERS } from "../lib/cloudinary";
import MapView from "../components/MapView";
import PlaceSearch from "../components/PlaceSearch";
import { calculateRoute } from "../lib/maps";
import { Badge, Empty, ErrorBox, SuccessBox, Spinner, statusTone, fmtDate } from "../components/ui";
import { Package, MapPin, Navigation, CreditCard, User, Phone, ShieldCheck } from "lucide-react";
import { useAsyncData, useFirestoreCollection } from "../lib/firestoreData";
import { isLowData } from "../lib/network";

const CHAMA = { lat: -11.8333, lng: 31.9167 };

export default function DeliveryPage() {
  const { user, profile } = useAuth();
  const [collectionPoint, setCollectionPoint] = useState(null), [destination, setDestination] = useState(null);
  const [collectionName, setCollectionName] = useState(""), [destinationName, setDestinationName] = useState("");
  const [parcel, setParcel] = useState({ description: "", recipientName: "", recipientPhone: "", weight: "" });
  const [photo, setPhoto] = useState(null), [progress, setProgress] = useState(0);
  const pricingRequest = useAsyncData(getPricingRules, []);
  const paymentRequest = useAsyncData(getPaymentSettings, []);
  const deliveriesRequest = useFirestoreCollection("deliveries", [["passengerId", "==", user?.uid]], { enabled: !!user, orderBy: ["createdAt", "desc"], limitTo: 50 });
  const deliveries = [...deliveriesRequest.rows].sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
  const [method, setMethod] = useState("mtn_momo"), [reference, setReference] = useState(""), [proof, setProof] = useState(null);
  const [price, setPrice] = useState(null), [routeInfo, setRouteInfo] = useState(null), [activeMap, setActiveMap] = useState("destination");
  const [err, setErr] = useState(""), [msg, setMsg] = useState(""), [busy, setBusy] = useState(false);
  const [pinRefresh, setPinRefresh] = useState(0);
  const pricing = pricingRequest.data, paymentSettings = paymentRequest.data;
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
  const dataError = pricingRequest.error || paymentRequest.error || deliveriesRequest.error || pinRequest.error;
  const dataLoading = pricingRequest.loading || paymentRequest.loading || deliveriesRequest.loading || (deliveries.length > 0 && pinRequest.loading);
  const retryData = () => { pricingRequest.retry(); paymentRequest.retry(); deliveriesRequest.retry(); pinRequest.retry(); };
  useEffect(() => {
    const refresh = () => setPinRefresh((value) => value + 1);
    window.addEventListener("online", refresh);
    return () => window.removeEventListener("online", refresh);
  }, []);
  useEffect(() => {
    if (!navigator.geolocation) { setCollectionPoint(CHAMA); return; }
    const lowData = isLowData();
    navigator.geolocation.getCurrentPosition((p) => setCollectionPoint({ lat: p.coords.latitude, lng: p.coords.longitude }), () => setCollectionPoint(CHAMA), { enableHighAccuracy: !lowData, maximumAge: lowData ? 60000 : 10000, timeout: 10000 });
  }, []);
  useEffect(() => {
    let cancelled = false;
    if (collectionPoint && destination) {
      setRouteInfo(null);
      calculateRoute(collectionPoint, destination).then((info) => { if (!cancelled) setRouteInfo(info); }).catch(() => { if (!cancelled) setRouteInfo({ points: [collectionPoint, destination], distanceKm: haversineKm(collectionPoint, destination), durationMinutes: 10, source: "straight-line estimate" }); });
    } else setRouteInfo(null);
    return () => { cancelled = true; };
  }, [collectionPoint?.lat, collectionPoint?.lng, destination?.lat, destination?.lng]);
  useEffect(() => {
    if (collectionPoint && destination && pricing) {
      const km = routeInfo?.distanceKm ?? haversineKm(collectionPoint, destination), mins = Math.max(5, Math.round(routeInfo?.durationMinutes ?? (km / 25) * 60));
      setPrice({ km: +km.toFixed(2), mins, amount: +calcFare(pricing.delivery, km, mins).toFixed(2) });
    } else setPrice(null);
  }, [collectionPoint, destination, pricing, routeInfo]);
  const book = async () => {
    setErr(""); setMsg(""); setBusy(true);
    try {
      if (!collectionPoint || !destination || !price) throw new Error("Set both collection and destination on the map.");
      if (!parcel.description.trim() || !parcel.recipientName.trim() || !parcel.recipientPhone.trim()) throw new Error("Add a parcel description and recipient name/phone.");
      if (method !== "cash" && paymentSettings?.requireReference !== false && !reference.trim()) throw new Error("Enter the mobile money or transfer reference.");
      if (method !== "cash" && paymentSettings?.requireProof && !proof) throw new Error("Upload the required payment proof.");
      let photoUrl = "", photoPublicId = "";
      if (photo) { const up = await uploadToCloudinary(photo, FOLDERS.deliveries, { onProgress: setProgress }); photoUrl = up.url; photoPublicId = up.publicId; }
      let proofUrl = "", proofPublicId = "";
      if (proof) { const up = await uploadToCloudinary(proof, FOLDERS.payments, { onProgress: setProgress }); proofUrl = up.url; proofPublicId = up.publicId; }
      const ref = genRef("DLV"), pin = genPin();
      const deliveryRef = doc(collection(db, "deliveries")), lockRef = doc(db, "delivery_locks", user.uid), paymentRef = doc(collection(db, "payments"));
      const data = {
        ref, passengerId: user.uid, passengerName: profile?.fullName || "", passengerPhone: profile?.phone || "",
        collectionPoint, destination, collectionName, destinationName, parcelDescription: parcel.description,
        recipientName: parcel.recipientName, recipientPhone: parcel.recipientPhone, recipientWeight: parcel.weight,
        parcelPhotoUrl: photoUrl, parcelPhotoPublicId: photoPublicId, pin: null,
        distanceKm: price.km, etaMinutes: price.mins, price: price.amount, commission: +(price.amount * (pricing.delivery?.commissionRate || 0.15)).toFixed(2),
        status: "pending", driverId: null, driverName: "", paymentMethod: method, paymentReference: reference,
        paymentProofUrl: proofUrl, paymentProofPublicId: proofPublicId, paymentStatus: "pending",
        createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      };
      await runTransaction(db, async (tx) => {
        const lock = await tx.get(lockRef);
        if (lock.exists() && lock.data().status === "active") throw new Error("You already have an active delivery. Complete or cancel it first.");
        tx.set(deliveryRef, data);
        tx.set(lockRef, { passengerId: user.uid, deliveryId: deliveryRef.id, status: "active", createdAt: serverTimestamp() });
        tx.set(doc(db, "delivery_pins", deliveryRef.id), { deliveryId: deliveryRef.id, passengerId: user.uid, pin, createdAt: serverTimestamp() });
        tx.set(paymentRef, { deliveryId: deliveryRef.id, ref, userId: user.uid, amount: price.amount, method, reference, proofUrl, proofPublicId, status: "pending", createdAt: serverTimestamp() });
      });
      await notify(user.uid, "Delivery booked", `${ref} is waiting for a courier. Delivery PIN: ${pin}.`).catch((error) => setErr(`Delivery was created, but the notification could not be sent: ${error.message}`));
      setMsg(`Delivery ${ref} created. Keep the recipient PIN ${pin} private and share it only when handing over the parcel.`);
      setParcel({ description: "", recipientName: "", recipientPhone: "", weight: "" }); setPhoto(null); setProof(null); setReference("");
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const cancel = async (d) => {
    if (d.status !== "pending") return setErr("Only pending deliveries can be cancelled by the customer.");
    try {
      await runTransaction(db, async (tx) => {
        const ref = doc(db, "deliveries", d.id), snap = await tx.get(ref);
        if (!snap.exists() || snap.data().status !== "pending") throw new Error("This delivery is no longer pending");
        const lockRef = doc(db, "delivery_locks", user.uid), lock = await tx.get(lockRef);
        tx.update(ref, { status: "cancelled", updatedAt: serverTimestamp() });
        if (lock.exists() && lock.data().deliveryId === d.id) tx.delete(lockRef);
      });
      setMsg("Delivery cancelled.");
    } catch (e) { setErr(e.message); }
  };
  const activeDelivery = deliveries.find((d) => ["pending", "accepted", "arriving_at_pickup", "arrived_at_pickup", "parcel_collected", "in_transit"].includes(d.status));
  const center = collectionPoint || destination || CHAMA;
  return <div className="page">
    <h1><Package size={26} /> CMT Delivery</h1><p className="muted">Book a motorcycle or bicycle courier for parcels and goods in Chama.</p>
    <ErrorBox msg={err} /><ErrorBox msg={dataError} onRetry={retryData} /><SuccessBox msg={msg} />
    {dataLoading && <p className="muted" role="status">Loading delivery data…</p>}
    <div className="grid-2">
      <div className="card"><h2>Parcel details</h2><div className="form">
        <label>Collection name<input value={collectionName} onChange={(e) => setCollectionName(e.target.value)} placeholder="Sender / collection point" /></label>
        <label>Collection point<input readOnly value={collectionPoint ? `${collectionPoint.lat.toFixed(5)}, ${collectionPoint.lng.toFixed(5)}` : "Detecting…"} /></label>
        <button type="button" className="btn ghost sm" onClick={() => setActiveMap("collection")}><MapPin size={14} /> Set collection on map</button>
        <label>Destination name<input value={destinationName} onChange={(e) => setDestinationName(e.target.value)} placeholder="Recipient / delivery destination" /></label>
        <PlaceSearch query={destinationName} onSelect={(p) => { setDestination({ lat: p.lat, lng: p.lng }); setDestinationName(p.name); }} />
        <label>Destination<input readOnly value={destination ? `${destination.lat.toFixed(5)}, ${destination.lng.toFixed(5)}` : "Tap the map to set"} /></label>
        <button type="button" className="btn ghost sm" onClick={() => setActiveMap("destination")}><Navigation size={14} /> Set destination on map</button>
        <label>Parcel description<textarea rows={3} value={parcel.description} onChange={(e) => setParcel({ ...parcel, description: e.target.value })} placeholder="What are you sending? Include fragile items." /></label>
        <label>Recipient name<input value={parcel.recipientName} onChange={(e) => setParcel({ ...parcel, recipientName: e.target.value })} /></label>
        <label>Recipient phone<input value={parcel.recipientPhone} onChange={(e) => setParcel({ ...parcel, recipientPhone: e.target.value })} /></label>
        <label>Approximate weight (optional)<input value={parcel.weight} onChange={(e) => setParcel({ ...parcel, weight: e.target.value })} /></label>
        <label>Parcel photograph (Cloudinary)<input type="file" accept="image/*" onChange={(e) => setPhoto(e.target.files[0])} /></label>
        {progress > 0 && <div className="progress"><span style={{ width: progress + "%" }} /></div>}
      </div></div>
      <div className="card"><h2>Price &amp; manual payment</h2>
        <MapView center={center} markers={[{ ...(collectionPoint || CHAMA), label: "Collection" }, ...(destination ? [{ ...destination, label: "Destination" }] : [])]} route={collectionPoint && destination ? (routeInfo?.points || [collectionPoint, destination]) : null} onMapClick={(p) => activeMap === "collection" ? setCollectionPoint(p) : setDestination(p)} height={260} />
        <p className="muted">Map selection: <b>{activeMap}</b>. {price ? `${price.km} km · approximately ${price.mins} min${routeInfo ? ` · ${routeInfo.source}` : ""}` : "Set both points to calculate the fare."}</p>
        {price && <div className="fare-box"><span>CMT Delivery</span><b>{fmtZMW(price.amount)}</b></div>}
        <div className="form">
          <label>Payment method<select value={method} onChange={(e) => setMethod(e.target.value)}>{PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m.replaceAll("_", " ")}</option>)}</select></label>
          {paymentSettings?.instructions?.[method] && <div className="alert info">{paymentSettings.instructions[method]}</div>}
          {method !== "cash" && <label>Payment reference<input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Transaction reference" /></label>}
          <label>Payment proof (optional unless required by CMT)<input type="file" accept="image/*" onChange={(e) => setProof(e.target.files[0])} /></label>
          <div className="alert warn"><ShieldCheck size={16} /> Payment stays pending until a CMT administrator verifies it. No automatic approval.</div>
          <button className="btn primary block lg" onClick={book} disabled={busy || !price || !!activeDelivery || dataLoading || !!dataError}>{busy ? <Spinner /> : activeDelivery ? "Active delivery in progress" : "Book delivery"}</button>
        </div>
      </div>
    </div>
    <h2>Your deliveries</h2>
    {dataError || dataLoading ? null : deliveries.length === 0 ? <Empty title="No deliveries yet" hint="Your booking and tracking updates will appear here." /> : deliveries.map((d) => <div className="card delivery-card" key={d.id}>
      <div className="row-between"><div><b>{d.ref}</b><p className="muted">{d.parcelDescription} · {fmtDate(d.createdAt)}</p></div><Badge tone={statusTone(d.status)}>{d.status.replaceAll("_", " ")}</Badge></div>
      <p><MapPin size={14} /> {d.collectionName || "Collection"} → <b>{d.destinationName || "Destination"}</b></p>
      <p>Recipient: {d.recipientName} · {d.recipientPhone} · Delivery PIN: <b className="pin">{pinRequest.loading ? "Loading…" : pins[d.id] || d.pin || "Unavailable"}</b></p>
      <p>Price: <b>{fmtZMW(d.price)}</b> · Payment: <Badge tone={statusTone(d.paymentStatus)}>{d.paymentStatus}</Badge></p>
      {d.driverName && <p>Courier: <b>{d.driverName}</b></p>}
      {d.parcelPhotoUrl && <a href={d.parcelPhotoUrl} target="_blank" rel="noreferrer">View parcel photo</a>}
      {d.status === "pending" && <button className="btn danger-ghost sm" onClick={() => cancel(d)}>Cancel delivery</button>}
    </div>)}
  </div>;
}
