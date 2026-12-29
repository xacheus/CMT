import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { addDoc, collection, doc, getDocs, limit, query, serverTimestamp, setDoc, startAfter, updateDoc, where } from "firebase/firestore";
import { useLocation, useNavigate } from "react-router-dom";
import { db } from "../lib/firestore";
import { useAuth } from "../context/AuthContext";
import { CATEGORIES, clearSettingsCache, fmtZMW, notify, getPaymentSettings, PAYMENT_METHODS } from "../lib/domain";
import { canSubmitPayment, cancellationCharge, missingPaymentDetail, PASSENGER_CANCELLABLE, rideTotal, waitingFee } from "../lib/money";
import { cancelRide, createRide, genRef, submitRidePayment } from "../lib/trips";
import MapView from "../components/MapView";
import PlaceSearch from "../components/PlaceSearch";
import { calculateRoute, ROUTE_UNAVAILABLE_MESSAGE } from "../lib/maps";
import { locationState, trackingMessage } from "../lib/liveTracking";
import useNow from "../lib/useNow";
import { dispatchBooking, dispatchMessage } from "../lib/dispatch";
import { CategoryIcon, Empty, ErrorBox, SuccessBox, Spinner, Badge, statusTone, fmtDate, DataTable } from "../components/ui";
import { uploadToCloudinary, FOLDERS } from "../lib/cloudinary";
import { MapPin, Navigation, X, Star, CreditCard, History, Wallet, LifeBuoy, Bell, Save, Phone, LocateFixed, BadgeCheck, ArrowRightLeft, Route as RouteIcon, AlertTriangle, Search } from "lucide-react";
import { CHAMA_TOWN as CHAMA, haversineKm } from "../lib/geo";
import { approvedFixedFare, INTER_TOWN_CATEGORIES, quoteJourney } from "../lib/pricing";
import { classifyJourney, getDirectory, logRouteError, PLACE_IDS } from "../lib/locations";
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
  const [pickup, setPickup] = useState(CHAMA), [dest, setDest] = useState(null), [destName, setDestName] = useState(""), [pickupName, setPickupName] = useState("Chama Boma Town Centre");
  const [gpsError, setGpsError] = useState(""), [mapTarget, setMapTarget] = useState("destination"), [pickupAccuracy, setPickupAccuracy] = useState(null);
  const [routeInfo, setRouteInfo] = useState(null), [routeLoading, setRouteLoading] = useState(false);
  const [err, setErr] = useState(""), [info, setInfo] = useState(""), [busy, setBusy] = useState(false);
  const [rating, setRating] = useState(5), [payMethod, setPayMethod] = useState("cash"), [payRef, setPayRef] = useState(""), [proof, setProof] = useState(null);
  const [additionalStops, setAdditionalStops] = useState(0);
  // The method for paying an existing ride starts from what was chosen when booking it.
  const [tripPay, setTripPay] = useState({ rideId: "", method: "" });
  const [justSaved, setJustSaved] = useState([]);
  const directoryRequest = useAsyncData(getDirectory, []);
  const directory = directoryRequest.data;
  const paymentRequest = useAsyncData(getPaymentSettings, []);
  // Newest 50 bookings only: everything this page needs (the active booking --
  // the lock guarantees it is the newest -- and the latest booking card) is
  // within that window, without streaming the passenger's whole history.
  const userBookings = useFirestoreCollection("bookings", [["passengerId", "==", user?.uid]], { enabled: !!user, orderBy: ["createdAt", "desc"], limitTo: 50 });
  const hasActiveBooking = userBookings.rows.some((b) => ACTIVE.includes(b.status));
  // Real approved online drivers only — never simulated or fake driver pins.
  const driverLocations = useFirestoreCollection("driver_locations", [["isOnline", "==", true]], { enabled: !!user && !hasActiveBooking && !lowData, limitTo: 30 });
  const savedAddresses = useAsyncData(async () => {
    if (!user) return [];
    const snap = await getDocs(query(collection(db, "saved_addresses"), where("userId", "==", user.uid)));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort(byNewest);
  }, [user?.uid]);
  const paySettings = paymentRequest.data;
  const bookings = [...userBookings.rows].sort(byNewest);
  const drivers = driverLocations.rows.filter((d) => d.isOnline && d.verificationStatus === "approved" && d.category === cat).slice(0, 20);
  const localPlaces = (directory?.places || []).filter((p) => p.scope === "local" && p.active !== false);
  const interTownPlaces = (directory?.places || []).filter((p) => p.scope === "inter_town" && p.active !== false);
  // Verified district villages, settlements and landmarks. Administrative
  // wards are never offered as destinations.
  const districtPlaces = (directory?.places || []).filter((p) => p.scope === "district" && p.active !== false
    && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng)));
  const routes = (directory?.routes || []).filter((r) => r.active !== false);
  useEffect(() => {
    if (savedAddresses.data?.length) saveLocalPlaces(savedAddresses.data);
  }, [savedAddresses.data]);
  const saved = [...justSaved, ...(savedAddresses.data || []).filter((a) => !justSaved.some((j) => j.id === a.id))];
  // GPS is best-effort and never blocks booking: outside Chama Boma Town Centre
  // the pickup falls back to the verified town centre with a clear notice.
  const detectPickup = useCallback(() => {
    if (!navigator.geolocation) { setPickup(CHAMA); setPickupName("Chama Boma Town Centre"); setGpsError("This browser has no GPS. Pickup is set to Chama Boma Town Centre — search for a place or tap the map in Pickup mode."); return; }
    const lowData = isLowData();
    navigator.geolocation.getCurrentPosition(
      (p) => {
        const point = { lat: p.coords.latitude, lng: p.coords.longitude };
        const inTown = haversineKm(point, CHAMA) <= 4;
        setPickup(inTown ? point : CHAMA);
        setPickupName(inTown ? "Current GPS location (Chama Boma)" : "Chama Boma Town Centre");
        setPickupAccuracy(p.coords.accuracy ? Math.round(p.coords.accuracy) : null);
        setGpsError(inTown ? "" : "Your GPS is outside Chama Boma Town Centre, CMT's local operating area. Pickup is set to Chama Boma; choose a verified pickup or start an inter-town route from Matumbo or Lundazi.");
      },
      () => { setPickup(CHAMA); setPickupName("Chama Boma Town Centre"); setGpsError("Location was not shared. Pickup is set to Chama Boma Town Centre — search for a place, tap the map or allow location and try again."); },
      { enableHighAccuracy: !lowData, maximumAge: lowData ? 60000 : 10000, timeout: 10000 });
  }, []);
  useEffect(() => { detectPickup(); }, [detectPickup]);
  const journey = useMemo(() => directory ? classifyJourney(pickup, dest, directory) : null, [pickup, dest, directory]);
  // Inter-town routes are long journeys by car or motorbike only.
  useEffect(() => {
    if (journey?.kind === "inter_town" && !INTER_TOWN_CATEGORIES.includes(cat)) setCat("car");
  }, [journey?.kind, cat]);
  useEffect(() => {
    let cancelled = false;
    if (!pickup || !dest || !journey || journey.kind === "unsupported" || journey.suspended) {
      setRouteInfo(null); setRouteLoading(false); return undefined;
    }
    setRouteLoading(true); setRouteInfo(null);
    calculateRoute(pickup, dest, {
      category: cat, verifiedRoutes: directory?.routes || [],
      routeId: journey.routeId || null,
      originPlaceId: journey.fromPlace?.id || null,
      destinationPlaceId: journey.toPlace?.id || journey.townPlace?.id || null,
    }).then((info) => {
      if (cancelled) return;
      setRouteInfo(info);
      if (info.routeUnavailable && journey.routeId) {
        logRouteError(db, { routeId: journey.routeId, direction: journey.direction, message: info.error, category: cat, failure: info.failure }).catch(() => {});
      }
    }).catch(() => {
      if (!cancelled) setRouteInfo({ routeUnavailable: true, points: [], distanceKm: null, durationMinutes: null, error: ROUTE_UNAVAILABLE_MESSAGE });
    }).finally(() => { if (!cancelled) setRouteLoading(false); });
    return () => { cancelled = true; };
  }, [pickup?.lat, pickup?.lng, dest?.lat, dest?.lng, journey?.kind, journey?.routeId, journey?.suspended, cat, directory?.routes]);
  const pricingRule = journey ? directory?.pricingConfigs?.[journey.pricingConfigId] || null : null;
  const fixedFare = journey?.routeId ? approvedFixedFare(directory?.fixedFares, journey.routeId, cat) : null;
  const fare = useMemo(() => {
    if (!pickup || !dest || !pricingRule || !routeInfo) return null;
    if (routeInfo.routeUnavailable) {
      // A fixed inter-town fare comes from the approved admin record
      // alone: it can be shown (and booked) even with no live route, and
      // its distance is honestly reported as not calculated yet.
      if (fixedFare && Number(fixedFare.amount) > 0) {
        return {
          amount: +Number(fixedFare.amount).toFixed(2), fixedFareAmount: Number(fixedFare.amount),
          metered: null, discountAmount: 0, promotionLabel: null, pricingRuleId: journey?.pricingConfigId || null,
          km: null, mins: null, distanceSource: "verified", breakdown: { fixedFare: true },
        };
      }
      return null;
    }
    return quoteJourney({ from: pickup, to: dest, route: routeInfo, category: cat, pricingRule, fixedFare, additionalStops });
  }, [pickup, dest, pricingRule, routeInfo, cat, fixedFare, additionalStops]);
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
  const tripPin = pinRequest.data?.pin || booking?.pin || "";
  const trackedDriver = trackedDriverRequest.data;
  // A fix is only called live while it is genuinely recent; an old one is
  // labelled as the last known position and drawn as a stale marker.
  // The clock keeps the label honest even when no new snapshot arrives.
  const clock = useNow(30_000, Boolean(trackedDriver));
  const driverFix = useMemo(() => locationState(trackedDriver, { now: clock }), [trackedDriver, clock]);
  const [approach, setApproach] = useState(null);
  const approachRef = useRef({ key: "", at: 0 });
  const [dispatchState, setDispatchState] = useState({ bookingId: "", dispatched: null, message: "", busy: false });
  // Road ETA of the assigned driver to the pickup. Only a real routing answer
  // is shown — CMT never estimates arrival from a straight line.
  useEffect(() => {
    if (!activeBooking?.driverId || !driverFix.hasFix || !["accepted", "arriving_at_pickup", "arrived_at_pickup"].includes(activeBooking.status)) {
      setApproach(null);
      return undefined;
    }
    const key = `${driverFix.lat.toFixed(3)},${driverFix.lng.toFixed(3)}`;
    const now = Date.now();
    if (approachRef.current.key === key && now - approachRef.current.at < 45000) return undefined;
    approachRef.current = { key, at: now };
    let cancelled = false;
    calculateRoute({ lat: driverFix.lat, lng: driverFix.lng }, activeBooking.pickup, { category: activeBooking.category })
      .then((route) => {
        if (cancelled) return;
        setApproach(route && !route.routeUnavailable && Number.isFinite(Number(route.distanceKm))
          ? { distanceKm: route.distanceKm, minutes: route.durationMinutes, points: route.points || [], source: route.source, calculatedAt: route.calculatedAt }
          : null);
      })
      .catch(() => { if (!cancelled) setApproach(null); });
    return () => { cancelled = true; };
  }, [driverFix.hasFix, driverFix.lat, driverFix.lng, activeBooking?.id, activeBooking?.status, activeBooking?.driverId]);
  const bookingError = directoryRequest.error || paymentRequest.error || userBookings.error || lockRequest.error || walletRequest.error;
  const bookingLoading = directoryRequest.loading || paymentRequest.loading || userBookings.loading || lockRequest.loading || walletRequest.loading;
  const dataError = bookingError || driverLocations.error || savedAddresses.error || pinRequest.error;
  const dataLoading = bookingLoading || driverLocations.loading || savedAddresses.loading || pinRequest.loading;
  const retryData = () => { directoryRequest.retry(); paymentRequest.retry(); driverLocations.retry(); userBookings.retry(); lockRequest.retry(); walletRequest.retry(); savedAddresses.retry(); pinRequest.retry(); trackedDriverRequest.retry(); };
  const canBook = Boolean(fare && routeInfo && journey && journey.kind !== "unsupported" && !journey.suspended
    && (!routeInfo.routeUnavailable || fare.distanceSource === "verified"));
  const driverUnavailable = !lowData && !driverLocations.loading && drivers.length === 0;

  const book = async () => {
    if (!isOnline()) return setErr(SERVICE_UNAVAILABLE);
    if (!pickup || !dest || !fare || !routeInfo || (routeInfo.routeUnavailable && fare.distanceSource !== "verified")) return setErr("A calculated road route is required before a booking can be confirmed.");
    if (!journey || journey.kind === "unsupported") return setErr(journey?.reason || "This journey is outside CMT's current operating area.");
    if (journey.suspended) return setErr("This route is temporarily suspended. Please try again later or contact CMT support.");
    if (payMethod === "cmt_wallet" && walletBalance < fare.amount + feeDue) return setErr(`Your wallet has ${fmtZMW(walletBalance)}. Top up first or choose another payment method.`);
    setBusy(true); setErr(""); setInfo("");
    try {
      const ride = await createRide(db, {
        user, profile, category: cat, pickup, destination: dest, destinationName: destName,
        route: routeInfo.routeUnavailable ? { ...routeInfo, distanceSource: "verified" } : routeInfo,
        shownAmount: fare.amount, paymentMethod: payMethod, additionalStops,
        pricingRuleId: journey.pricingConfigId, routeId: journey.routeId || null,
        routeDirection: journey.direction || "local", routeSource: routeInfo.source,
        originPlaceId: journey.fromPlace?.id || null,
        destinationPlaceId: journey.toPlace?.id || journey.townPlace?.id || null,
        fareBreakdown: {
          metered: fare.metered, fixedFare: fare.fixedFareAmount, discount: fare.discountAmount,
          promotion: fare.promotionLabel, pricingRuleId: fare.pricingRuleId, routeSource: routeInfo.source,
        },
      });
      setInfo(`Booking ${ride.ref} confirmed at ${fmtZMW(fare.amount)}. Your trip PIN is ${ride.pin} — share it with your driver on arrival.`);
      // Dispatch happens after the booking exists (the rules require that) and
      // never blocks the confirmation itself.
      runDispatch({ id: ride.id, pickup, category: cat }).catch(() => {});
      setDest(null); setDestName("");
      await notify(user.uid, "Booking confirmed", `Ref ${ride.ref} — ${fmtZMW(ride.total)}. Waiting for a driver.`).catch((error) => setErr(`Booking was created, but the notification could not be sent: ${userMessage(error)}`));
    } catch (e) {
      if (e.code === "price-changed") { clearSettingsCache(); directoryRequest.retry(); }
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
  /** Send (or re-send) the waiting booking to eligible nearby drivers. */
  const runDispatch = async (ride) => {
    if (!ride?.id || !ride?.pickup || !user) return;
    setDispatchState((current) => ({ ...current, bookingId: ride.id, busy: true }));
    try {
      const snap = await getDocs(query(collection(db, "driver_locations"), where("isOnline", "==", true), limit(40)));
      const locations = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const result = await dispatchBooking(db, {
        bookingId: ride.id, passengerId: user.uid, pickup: ride.pickup, category: ride.category, locations,
      });
      setDispatchState({
        bookingId: ride.id, dispatched: result.dispatched, busy: false,
        message: dispatchMessage({ dispatched: result.dispatched, radiusKm: result.radiusKm }),
      });
    } catch (error) {
      setDispatchState({ bookingId: ride.id, dispatched: null, busy: false, message: userMessage(error) });
    }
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
  const [useSplitWallet, setUseSplitWallet] = useState(false);
  const tripTotal = booking ? rideTotal(booking) : 0;
  const walletShortfall = tripPayMethod === "cmt_wallet" && tripTotal > 0 && walletBalance < tripTotal;
  const splitWalletPortion = walletShortfall && useSplitWallet ? Math.max(0, Math.min(walletBalance, tripTotal)) : tripTotal;
  const splitCashPortion = walletShortfall && useSplitWallet ? Math.max(0, tripTotal - splitWalletPortion) : 0;
  const submitPayment = async () => {
    if (!booking) return;
    if (!isOnline()) return setErr(SERVICE_UNAVAILABLE);
    setBusy(true); setErr("");
    try {
      if (paymentMissing) throw new Error(paymentMissing);
      if (tripPayMethod === "cmt_wallet" && walletShortfall && !useSplitWallet) {
        throw new Error(`Your wallet has ${fmtZMW(walletBalance)}, which does not cover ${fmtZMW(rideTotal(booking))}. Tick “use my whole wallet balance” to combine it with cash, or top up or choose another method.`);
      }
      const uploaded = proof ? await uploadToCloudinary(proof, FOLDERS.payments, {}) : {};
      const walletSplit = tripPayMethod === "cmt_wallet" && walletShortfall && useSplitWallet
        ? { walletAmount: splitWalletPortion, secondaryAmount: splitCashPortion }
        : null;
      await submitRidePayment(db, { user, ride: booking, method: tripPayMethod, reference: payRef, proof: uploaded, walletSplit });
      setInfo("Payment submitted for verification. An admin will approve or reject it shortly."); setPayRef(""); setProof(null); setUseSplitWallet(false);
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
  const selectVerified = (place, target) => {
    const point = { lat: Number(place.lat), lng: Number(place.lng) };
    if (target === "pickup") {
      setPickup(point); setPickupName(place.name); setPickupAccuracy(null); setGpsError("");
    } else {
      setDest(point); setDestName(place.name); setMapTarget("destination");
    }
  };
  return <div className="page">
    <h1>Book your ride</h1><p className="muted">Chama Boma Town Centre local rides · Inter-town routes to Matumbo and Lundazi. Every Ride. One Platform.</p>
    <ErrorBox msg={dataError} onRetry={retryData} /><SuccessBox msg={info} />
    {dataLoading && <p className="muted" role="status">Loading booking data…</p>}
    <div className="grid-2">
      <div className="card" id="book">
        <div className="row-between"><h2>Plan your journey</h2><Badge tone="success"><MapPin size={12} /> Chama Boma</Badge></div>
        <div className="alert info service-note"><b>Operating area:</b> Chama Boma Town Centre, Chama District. Local rides stay within town; Matumbo and Lundazi are separate inter-town destinations in both directions. District wards are not town locations.</div>
        <div className="form">
          <div className="step-block">
            <h3><span className="step-no">1</span> Current pickup location</h3>
            <div className="selected-place"><MapPin size={15} /><span><b>{pickupName || "Selected pin"}</b><small>{pickup.lat.toFixed(5)}, {pickup.lng.toFixed(5)}{pickupAccuracy != null ? ` · GPS ±${pickupAccuracy} m` : ""}</small></span></div>
            {gpsError && <div className="alert warn" role="status">{gpsError}</div>}
            <div className="row"><button type="button" className="btn ghost sm" onClick={detectPickup}><LocateFixed size={14} /> Use my GPS location</button><button type="button" className="btn ghost sm" onClick={() => setMapTarget("pickup")} aria-pressed={mapTarget === "pickup"}><MapPin size={14} /> Set pickup on map</button></div>
            <PlaceSearch label="Search pickup place" query={pickupName} onQueryChange={setPickupName} directory={directory}
              onSelect={(p) => { setPickup({ lat: p.lat, lng: p.lng }); setPickupName(p.name); setPickupAccuracy(null); setGpsError(""); }} />
            <div className="quick-places" role="group" aria-label="Quick pickup places">
              {(directory?.places || []).filter((p) => [PLACE_IDS.chamaBoma, PLACE_IDS.matumbo, PLACE_IDS.lundazi].includes(p.id)).map((p) =>
                <button type="button" key={`pickup-${p.id}`} className="chip" onClick={() => selectVerified(p, "pickup")}><BadgeCheck size={13} /> {p.name}</button>)}
            </div>
          </div>
          <div className="step-block">
            <h3><span className="step-no">2</span> Choose destination</h3>
            <PlaceSearch label="Search destination" query={destName} onQueryChange={setDestName} directory={directory}
              onSelect={(p) => { setDest({ lat: p.lat, lng: p.lng }); setDestName(p.name); }} />
            <div className="destination-groups">
              <div>
                <p className="group-label"><MapPin size={14} /> Chama Boma local destinations</p>
                <div className="quick-places" role="group" aria-label="Chama Boma local destinations">
                  {localPlaces.map((p) => <button type="button" key={`dest-${p.id}`} className="chip" aria-pressed={destName === p.name} onClick={() => selectVerified(p, "dest")}><BadgeCheck size={13} /> {p.name}</button>)}
                </div>
              </div>
              <div>
                <p className="group-label"><ArrowRightLeft size={14} /> Inter-town destinations (both directions)</p>
                <div className="route-cards">
                  {interTownPlaces.map((p) => {
                    const route = routes.find((r) => r.destinationPlaceId === p.id);
                    const suspended = (directory?.routeStatus || []).some((s) => s.routeId === route?.id && (s.active === false || s.status === "suspended")) || route?.active === false;
                    return <button type="button" key={`intertown-${p.id}`} className={`route-card${destName === p.name ? " selected" : ""}`} onClick={() => selectVerified(p, "dest")}>
                      <span className="route-card-title"><RouteIcon size={16} /> <b>{p.name}</b> <Badge tone={suspended ? "danger" : "success"}>{suspended ? "suspended" : "route open"}</Badge></span>
                      <small>{route?.name || `Chama Boma ↔ ${p.name}`} · {p.district || "Zambia"}</small>
                    </button>;
                  })}
                </div>
              </div>
              {districtPlaces.length > 0 && <div>
                <p className="group-label"><RouteIcon size={14} /> Chama District villages &amp; landmarks</p>
                <p className="muted">Verified villages, settlements and landmarks across the district. Bookable only on a route CMT has opened — otherwise you will be told which route is missing.</p>
                <div className="quick-places" role="group" aria-label="Chama District villages and landmarks">
                  {districtPlaces.map((p) => <button type="button" key={`district-${p.id}`} className="chip" aria-pressed={destName === p.name} onClick={() => selectVerified(p, "dest")}><BadgeCheck size={13} /> {p.name}</button>)}
                </div>
              </div>}
            </div>
            <div className="row"><button type="button" className="btn ghost sm" onClick={() => setMapTarget("destination")} aria-pressed={mapTarget === "destination"}><Navigation size={14} /> Tap map to drop a pin</button>{dest && <button type="button" className="btn ghost sm" onClick={saveAddress}><Save size={14} /> Save destination</button>}{dest && <button type="button" className="btn ghost sm" onClick={() => { setDest(null); setDestName(""); }}><X size={14} /> Clear</button>}</div>
            <label>Destination pin<input readOnly value={dest ? `${destName || "Selected pin"} (${dest.lat.toFixed(5)}, ${dest.lng.toFixed(5)})` : "Search a place, pick a destination or tap the map"} /></label>
          </div>
          <div className="step-block">
            <h3><span className="step-no">3</span> Vehicle selection</h3>
            <div className="cats" role="radiogroup" aria-label="Vehicle selection">{CATEGORIES.map((c) => {
              const disabled = c.id === "bicycle" && journey?.kind === "inter_town";
              return <button key={c.id} type="button" role="radio" aria-checked={cat === c.id} disabled={disabled}
                className={cat === c.id ? "cat active" : "cat"} onClick={() => chooseCategory(c.id)}>
                <CategoryIcon icon={c.icon} /><b>{c.label}</b><small>{disabled ? "Local Chama Boma only" : c.desc}</small>
              </button>;
            })}</div>
          </div>
          <div className="step-block">
            <h3><span className="step-no">4</span> Fare estimate</h3>
            {routeLoading && <p className="muted" role="status">Calculating the real road route and travel time…</p>}
            {journey?.suspended && <div className="alert error" role="alert"><AlertTriangle size={16} /> This route is temporarily suspended. {journey.suspensionReason || "Please try again later or contact CMT support."}</div>}
            {journey?.kind === "unsupported" && <div className="alert warn" role="alert">{journey.reason}</div>}
            {routeInfo?.routeUnavailable && <div className="alert warn" role="alert"><AlertTriangle size={16} /> {routeInfo.error || ROUTE_UNAVAILABLE_MESSAGE} <button type="button" className="btn ghost sm" onClick={() => { setMapTarget("destination"); document.getElementById("book")?.scrollIntoView({ behavior: "smooth" }); window.scrollTo?.({ top: 0, behavior: "smooth" }); }}>Move the destination pin on the map</button></div>}
            {fare && fare.fixedFareAmount == null && <label>Additional stops<input type="number" min="0" max="5" step="1" value={additionalStops} onChange={(e) => setAdditionalStops(Math.max(0, Math.min(5, Math.floor(Number(e.target.value) || 0))))} /></label>}
            {fare && <div className="fare-box"><span><b>{journey.kind === "inter_town" ? journey.routeName : "Chama Boma local ride"}</b><br />{fare.km} km · ~{fare.mins} min road estimate{feeDue > 0 && <small> · includes {fmtZMW(feeDue)} cancellation fee from an earlier ride</small>}</span><b>{fmtZMW(fare.amount + feeDue)}</b></div>}
            {fare && <div className="fare-detail">
              <p className="muted">{fare.fixedFareAmount != null ? `Approved fixed route fare: ${fmtZMW(fare.fixedFareAmount)}` : `Approved metered rate: ${fmtZMW(fare.metered)}`}{fare.discountAmount > 0 && ` − ${fare.promotionLabel || "promotion"} (${fmtZMW(fare.discountAmount)})`}. Route: {routeInfo.source}{routeInfo.distanceSource === "admin_verified" ? " (distance measured and approved by CMT)" : routeInfo.distanceSource === "gps_actual" ? " (recorded during the trip)" : ""}.</p>
              {fare.breakdown && fare.fixedFareAmount == null && <p className="muted">Breakdown: base {fmtZMW(fare.breakdown.baseFare)} + {fare.breakdown.distanceKm} km × {fmtZMW(fare.breakdown.perKm)} ({fmtZMW(fare.breakdown.distanceCharge)}) + time {fmtZMW(fare.breakdown.timeCharge)}{fare.breakdown.demandAdjustment > 0 ? ` + demand ${fmtZMW(fare.breakdown.demandAdjustment)}` : ""}{fare.breakdown.additionalStops > 0 ? ` + ${fare.breakdown.additionalStops} stop(s) ${fmtZMW(fare.breakdown.extraCharges)}` : ""}{fare.breakdown.minimumAdjustment > 0 ? ` (minimum fare applied)` : ""}.</p>}
              <p className="muted">Fare estimate shown before booking. Your final fare is confirmed from CMT's approved pricing rules when you confirm. Waiting is free for {fare.fees.freeWaitingMinutes} minutes after arrival, then {fmtZMW(fare.fees.waitingPerMinute)}/min. Cancelling after a driver accepts costs {fmtZMW(fare.fees.cancellation)}.</p>
            </div>}
            {driverUnavailable && <div className="alert warn" role="status"><AlertTriangle size={16} /> No approved {CATEGORIES.find((c) => c.id === cat).label} driver is online right now. Your request will stay pending until a driver accepts, or contact CMT support for assistance.</div>}
            <label>Payment method<select value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>{PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m.replaceAll("_", " ")}</option>)}</select></label>
            {payMethod === "cmt_wallet" ? <div className="alert info">Wallet balance: {walletRequest.loading ? "loading…" : fmtZMW(walletBalance)}. The fare is taken from it when an administrator approves your payment. If the balance does not cover the fare, you can combine it with cash when you pay.</div> : payMethod !== "cash" && (paySettings?.instructions?.[payMethod] ? <div className="alert info">{paySettings.instructions[payMethod]}</div> : <div className="alert warn">Payment instructions have not been configured yet. Contact CMT support before paying.</div>)}
            <ErrorBox msg={err} />
            <button className="btn primary block lg" onClick={book} disabled={busy || !canBook || !!activeBooking || bookingLoading || !!bookingError}>
              {busy ? <Spinner /> : activeBooking ? "Active booking in progress" : routeLoading ? "Calculating route…" : journey?.suspended ? "Route temporarily suspended" : !fare ? "Confirm booking (route required)" : `Confirm ${CATEGORIES.find((c) => c.id === cat).label} booking · ${fmtZMW(fare.amount + feeDue)}`}
            </button>
          </div>
        </div>
        {saved.length > 0 && <div className="recent"><h3>Saved addresses</h3>{saved.map((a) => <button key={a.id} className="chip" onClick={() => { setDest({ lat: a.lat, lng: a.lng }); setDestName(a.name); }}><MapPin size={13} /> {a.name}</button>)}</div>}
      </div>
      <div className="card map-card"><div className="row"><button type="button" className="btn ghost sm" onClick={() => setMapTarget("destination")} aria-pressed={mapTarget === "destination"}><Navigation size={14} /> Set destination on map</button><button type="button" className="btn ghost sm" onClick={() => setMapTarget("pickup")} aria-pressed={mapTarget === "pickup"}><MapPin size={14} /> Set pickup on map</button></div>
        <MapView center={pickup || CHAMA}
          markers={[
            { ...(pickup || CHAMA), kind: "pickup", id: "pickup", label: `Pickup: ${pickupName || "Chama Boma"}` },
            ...(dest ? [{ ...dest, kind: "destination", id: "destination", label: `Destination: ${destName || "Selected pin"}` }] : []),
            ...(driverFix.hasFix ? [{ id: "driver", kind: "driver", lat: driverFix.lat, lng: driverFix.lng, stale: !driverFix.live, label: `Your driver — ${driverFix.label}` }] : []),
            ...(activeBooking ? [] : drivers.map((d) => ({ id: d.id || d.uid, kind: "driver", lat: d.lat, lng: d.lng, label: "Available driver" }))),
          ]}
          routes={[
            ...(routeInfo?.points?.length > 1 ? [{ points: routeInfo.points, colour: "#F47A20", width: 5 }] : []),
            ...(approach?.points?.length > 1 && ["accepted", "arriving_at_pickup"].includes(activeBooking?.status) ? [{ points: approach.points, colour: "#1769AA", width: 4, opacity: 0.9 }] : []),
          ]}
          fitKey={`${pickup?.lat},${pickup?.lng},${dest?.lat},${dest?.lng}`}
          onMapClick={(p) => { if (mapTarget === "pickup") { setPickup(p); setPickupName("Map pin (pickup)"); setPickupAccuracy(null); setGpsError(""); } else { setDest(p); setDestName("Map pin (destination)"); } }} />
        <p className="muted"><Navigation size={13} /> {activeBooking
          ? trackingMessage({ bookingStatus: activeBooking.status, location: driverFix, driverName: activeBooking.driverName || "" })
          : `${drivers.length} approved ${cat} driver(s) online nearby.`} Tap the map to set the {mapTarget}.{routeInfo && !routeInfo.routeUnavailable && ` Road route: ${routeInfo.source}${routeInfo.alternatives?.length ? ` (${routeInfo.alternatives.length + 1} options)` : ""}.`}</p>
        {activeBooking?.driverId && <p className="muted" role="status">
          {driverFix.hasFix ? (driverFix.live ? `Last location update: ${driverFix.label.replace(/^Live · /, "")}.` : driverFix.label) : "Waiting for your driver's first location update."}
          {approach ? ` · About ${approach.minutes != null ? `${Math.round(approach.minutes)} min` : "—"} (${approach.distanceKm} km) to your pickup by road.` : ""}
          {driverFix.state === "stale" ? " The driver's phone has stopped sending updates, so this is not a live position." : ""}
        </p>}
        {dispatchState.message && activeBooking && !activeBooking.driverId && <div className={dispatchState.dispatched === 0 ? "alert warn" : "alert info"} role="status">
          {dispatchState.message}
          {dispatchState.dispatched === 0 && <button type="button" className="btn ghost sm" disabled={dispatchState.busy} onClick={() => runDispatch({ id: activeBooking.id, pickup: activeBooking.pickup, category: activeBooking.category })}>{dispatchState.busy ? "Searching…" : "Retry driver search"}</button>}
        </div>}
      </div>
    </div>
    {booking && <div className="card tracking">
      <div className="row-between"><h2>{ACTIVE.includes(booking.status) ? "Active" : "Latest"} booking · {booking.ref}</h2><Badge tone={statusTone(booking.status)}>{booking.status.replaceAll("_", " ")}</Badge></div>
      {booking.status === "cancelled" ? <p>Cancelled. {feeDue > 0 ? `${fmtZMW(feeDue)} in cancellation fees will be added to your next ride.` : "Nothing to pay."}</p> : <p>To pay: <b>{fmtZMW(rideTotal(booking))}</b>{(waitingFee(booking) > 0 || booking.carriedFee > 0) && <span className="muted"> — fare {fmtZMW(booking.fare)}{waitingFee(booking) > 0 && ` + waiting ${fmtZMW(waitingFee(booking))}`}{booking.carriedFee > 0 && ` + earlier cancellation fee ${fmtZMW(booking.carriedFee)}`}</span>}</p>}
      {["requested", "accepted", "arriving_at_pickup", "arrived_at_pickup"].includes(booking.status) && <p>Trip PIN: <b className="pin">{pinRequest.loading ? "Loading…" : tripPin || "Unavailable"}</b> — give this to your driver to start the trip.{!pinRequest.loading && !tripPin && <button className="link" onClick={pinRequest.retry}>Retry PIN</button>}</p>}
      {booking.driverName && <p>Driver: <b>{booking.driverName}</b> · {booking.driverPlate} · {booking.driverPhone}</p>}
      {booking.status === "completed" && <><p>Trip completed.</p>{myRating ? <p className="muted">You rated this trip {myRating.stars} {myRating.stars === 1 ? "star" : "stars"}.</p> : !ratingRequest.loading && <div className="row"><label>Rate driver <select value={rating} onChange={(e) => setRating(+e.target.value)}>{[1, 2, 3, 4, 5].map((s) => <option key={s} value={s}>{s} stars</option>)}</select></label><button className="btn primary" onClick={rate}><Star size={15} /> Submit rating</button></div>}</>}
      {payable && <div className="pay-box"><h3><CreditCard size={16} /> Submit manual payment</h3><p className="muted">Pay {fmtZMW(rideTotal(booking))}, then submit it here. An admin verifies every payment — nothing is auto-approved.</p><div className="form"><label>Paid with<select value={tripPayMethod} onChange={(e) => { setTripPay({ rideId: booking.id, method: e.target.value }); setUseSplitWallet(false); }}>{PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m.replaceAll("_", " ")}</option>)}</select></label>{tripPayMethod === "cmt_wallet" ? <>
        <div className="alert info">Wallet balance: {walletRequest.loading ? "loading…" : fmtZMW(walletBalance)}</div>
        {walletShortfall && !useSplitWallet && <div className="alert warn">Your wallet does not cover {fmtZMW(rideTotal(booking))}. You can combine it with cash.</div>}
        {walletShortfall && <label className="check"><input type="checkbox" checked={useSplitWallet} onChange={(e) => setUseSplitWallet(e.target.checked)} /> Use my whole wallet balance ({fmtZMW(walletBalance)}) and pay the remaining {fmtZMW(Math.max(0, rideTotal(booking) - walletBalance))} in cash to the driver</label>}
        {useSplitWallet && walletShortfall && <div className="alert info">Wallet deduction: {fmtZMW(splitWalletPortion)} · Cash to the driver: {fmtZMW(splitCashPortion)}. The ride is only marked paid once the wallet portion is approved.</div>}
      </> : paySettings?.instructions?.[tripPayMethod] && <div className="alert info">{paySettings.instructions[tripPayMethod]}</div>}{needsReference && <label>Payment reference<input value={payRef} onChange={(e) => setPayRef(e.target.value)} placeholder="e.g. MoMo transaction ID" /></label>}{tripPayMethod !== "cmt_wallet" && <label>Payment proof photo<input type="file" accept="image/*" onChange={(e) => setProof(e.target.files[0])} /></label>}<button className="btn primary" onClick={submitPayment} disabled={busy || !!paymentMissing}>{busy ? <Spinner /> : "Submit for verification"}</button>{paymentMissing && <p className="muted">{paymentMissing}</p>}</div></div>}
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
  return <div className="page"><h1><History size={24} /> Ride history</h1><ErrorBox msg={request.error} onRetry={request.retry} />{request.loading ? <p className="muted" role="status">Loading ride history…</p> : request.error ? null : rows.length === 0 ? <Empty title="No trips yet" hint="Book your first ride from the home page." /> : <DataTable minWidth={944}><table><thead><tr><th>Ref</th><th>Service</th><th>Route</th><th>Charge</th><th>Status</th><th>Payment</th><th>Date</th></tr></thead><tbody>{rows.map((r) => <tr key={r.id}><td>{r.ref}</td><td>{r.category}</td><td>{r.destinationName || "—"}</td><td>{fmtZMW(r.status === "cancelled" ? r.cancellationFee : rideTotal(r))}</td><td><Badge tone={statusTone(r.status)}>{r.status.replaceAll("_", " ")}</Badge></td><td>{r.paymentStatus}</td><td>{fmtDate(r.createdAt)}</td></tr>)}</tbody></table></DataTable>}</div>;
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
  const [depositSearch, setDepositSearch] = useState(""), [txSearch, setTxSearch] = useState("");
  const deposits = pays.filter((p) => p.type === "wallet_topup");
  const depositVisible = deposits.filter((d) => {
    const q = depositSearch.trim().toLowerCase();
    return !q || [d.ref, d.reference, d.method, d.status].some((v) => String(v || "").toLowerCase().includes(q));
  });
  const txVisible = transactions.filter((t) => {
    const q = txSearch.trim().toLowerCase();
    return !q || [t.type, t.reference, t.bookingId, t.depositId, t.paymentId].some((v) => String(v || "").toLowerCase().includes(q));
  });
  const sumOf = (rows) => rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const pendingDeposits = deposits.filter((d) => ["pending", "under_review"].includes(d.status));
  const approvedDeposits = deposits.filter((d) => d.status === "approved");
  const spendings = transactions.filter((t) => Number(t.amount) < 0 && t.type !== "wallet_topup_refund");
  const refunds = transactions.filter((t) => t.type === "refund" || t.type === "wallet_topup_refund");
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
  return <div className="page"><h1><Wallet size={24} /> Wallet &amp; payments</h1><SuccessBox msg={msg} /><ErrorBox msg={err} /><ErrorBox msg={dataError} onRetry={retryData} />{dataLoading && <p className="muted" role="status">Loading wallet data…</p>}
    <div className="stats-grid">
      <div className="stat"><span>CMT wallet balance</span><b>{dataError || dataLoading ? "—" : fmtZMW(wallet?.balance || 0)}</b></div>
      <div className="stat"><span>Pending deposits</span><b>{dataError || dataLoading ? "—" : fmtZMW(sumOf(pendingDeposits))}</b></div>
      <div className="stat"><span>Total deposits</span><b>{dataError || dataLoading ? "—" : fmtZMW(sumOf(approvedDeposits))}</b></div>
      <div className="stat"><span>Total spending</span><b>{dataError || dataLoading ? "—" : fmtZMW(-sumOf(spendings))}</b></div>
      <div className="stat"><span>Refunds</span><b>{dataError || dataLoading ? "—" : fmtZMW(sumOf(refunds))}</b></div>
    </div>
    <div className="card" style={{ maxWidth: 560 }}><h2>Manual wallet top-up</h2><p className="muted">Pay using the administrator-provided instructions, then submit the reference. Approval is manual and audited. Your balance only changes when CMT approves the deposit.</p><div className="form"><label>Amount (ZMW)<input type="number" min="0.01" step="0.01" value={topup.amount} onChange={(e) => setTopup({ ...topup, amount: e.target.value })} /></label><label>Payment method<select value={topup.method} onChange={(e) => setTopup({ ...topup, method: e.target.value })}>{PAYMENT_METHODS.filter((m) => m !== "cmt_wallet").map((m) => <option key={m} value={m}>{m.replaceAll("_", " ")}</option>)}</select></label>{topup.method !== "cash" && paySettings?.instructions?.[topup.method] && <div className="alert info">{paySettings.instructions[topup.method]}</div>}<label>Payment reference<input value={topup.reference} onChange={(e) => setTopup({ ...topup, reference: e.target.value })} /></label><label>Payment proof photo<input type="file" accept="image/*" onChange={(e) => setProof(e.target.files[0])} /></label><button className="btn primary" onClick={submitTopup} disabled={busy}>{busy ? <Spinner /> : "Submit top-up for verification"}</button></div></div>
    <h2>Wallet deposits</h2><div className="row"><div className="search"><Search size={16} /><input value={depositSearch} onChange={(e) => setDepositSearch(e.target.value)} placeholder="Search deposits by reference, method or status" /></div></div>
    {dataError || dataLoading ? null : depositVisible.length === 0 ? <Empty title="No wallet deposits" hint="Top-ups you submit will appear here with their verification status." /> : <DataTable minWidth={944}><table><thead><tr><th>Ref</th><th>Amount</th><th>Method</th><th>Transaction reference</th><th>Proof</th><th>Status</th><th>Submitted</th></tr></thead><tbody>{depositVisible.map((d) => <tr key={d.id}><td>{d.ref}</td><td>{fmtZMW(d.amount)}</td><td>{d.method.replaceAll("_", " ")}</td><td>{d.reference || "—"}</td><td>{d.proofUrl ? <a href={d.proofUrl} target="_blank" rel="noreferrer">View</a> : "—"}</td><td><Badge tone={statusTone(d.status)}>{d.status.replaceAll("_", " ")}</Badge></td><td>{fmtDate(d.createdAt)}</td></tr>)}</tbody></table></DataTable>}
    <h2>Payment records</h2>{dataError || dataLoading ? null : pays.length === 0 ? <Empty title="No payments yet" hint="Manual payments you submit will appear here with their verification status." /> : <DataTable minWidth={944}><table><thead><tr><th>Ref</th><th>Type</th><th>Amount</th><th>Method</th><th>Reference</th><th>Status</th><th>Date</th></tr></thead><tbody>{pays.map((p) => <tr key={p.id}><td>{p.ref}</td><td>{p.type === "wallet_topup" ? "Wallet top-up" : "Trip / delivery"}</td><td>{fmtZMW(p.amount)}</td><td>{p.method.replaceAll("_", " ")}</td><td>{p.reference || "—"}</td><td><Badge tone={statusTone(p.status)}>{p.status.replaceAll("_", " ")}</Badge></td><td>{fmtDate(p.createdAt)}</td></tr>)}</tbody></table></DataTable>}
    <h2>Wallet transactions</h2><div className="row"><div className="search"><Search size={16} /><input value={txSearch} onChange={(e) => setTxSearch(e.target.value)} placeholder="Search transactions by type or reference" /></div></div>
    {dataError || dataLoading ? null : txVisible.length === 0 ? <Empty title="No wallet transactions" /> : <DataTable minWidth={640}><table><thead><tr><th>Type</th><th>Amount</th><th>Reference</th><th>Date</th></tr></thead><tbody>{txVisible.map((t) => <tr key={t.id}><td>{String(t.type || "").replaceAll("_", " ")}</td><td>{fmtZMW(t.amount)}</td><td>{t.bookingId || t.depositId || t.paymentId || t.reference || "—"}</td><td>{fmtDate(t.createdAt)}</td></tr>)}</tbody></table></DataTable>}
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
