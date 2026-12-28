import { useEffect, useMemo, useState } from "react";
import { addDoc, collection, doc, serverTimestamp, setDoc, updateDoc } from "firebase/firestore";
import { db } from "../lib/firestore";
import { useAuth } from "../context/AuthContext";
import MapView from "./MapView";
import { Badge, DataTable, Empty, ErrorBox, Spinner, SuccessBox } from "./ui";
import { userMessage } from "../lib/errors.js";
import { placePredictions } from "../lib/maps";
import { locationState } from "../lib/liveTracking";
import useNow from "../lib/useNow";
import { satelliteLicenceNotice, satelliteProvider } from "../lib/mapStyles";
import { PLACE_IDS, VERIFIED_AREA } from "../lib/locationData";
import { clearDirectoryCache } from "../lib/locations";
import { useFirestoreCollection } from "../lib/firestoreData";
import { AlertTriangle, BadgeCheck, LocateFixed, MapPin, Move, Save, Search } from "lucide-react";

const ACTIVE_BOOKING_STATES = ["requested", "accepted", "arriving_at_pickup", "arrived_at_pickup", "in_progress"];
const ACTIVE_DELIVERY_STATES = ["pending", "accepted", "arriving_at_pickup", "arrived_at_pickup", "parcel_collected", "in_transit"];

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : null);

/**
 * Administrator operational map: every configured location and route, plus the
 * drivers and journeys that are live right now, on the same real map the
 * passenger uses (including the satellite and hybrid views).
 *
 * Pin confirmation never asks for latitude/longitude text: the administrator
 * searches for a place or drags the marker on the map, and the coordinates are
 * saved from that marker.
 */
export default function AdminOperationsMap({ places = [], landmarks = [], routes = [], fixedFares = [], onChanged }) {
  const { user } = useAuth();
  const [msg, setMsg] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState("");
  const [focus, setFocus] = useState({ id: PLACE_IDS.chamaBoma, kind: "place" });
  const [draftPin, setDraftPin] = useState(null);
  const [searchText, setSearchText] = useState("");
  const [searchResults, setSearchResults] = useState([]), [searching, setSearching] = useState(false);
  const [newPlace, setNewPlace] = useState(null); // { name, lat, lng, source, sourceUrl }
  const [newMeta, setNewMeta] = useState({ category: "landmark", scope: "local", aliases: "" });
  const [mapMode, setMapMode] = useState("road");

  const driverLocations = useFirestoreCollection("driver_locations", [["isOnline", "==", true]], { limitTo: 100 });
  const bookings = useFirestoreCollection("bookings", [["status", "in", ACTIVE_BOOKING_STATES]], { limitTo: 100 });
  const deliveries = useFirestoreCollection("deliveries", [["status", "in", ACTIVE_DELIVERY_STATES]], { limitTo: 100 });
  const dataError = driverLocations.error || bookings.error || deliveries.error;
  const dataLoading = driverLocations.loading || bookings.loading || deliveries.loading;

  const selectedPlace = places.find((p) => p.id === focus.id) || null;
  const selectedLandmark = landmarks.find((l) => l.id === focus.id) || null;
  const selectedRoute = routes.find((r) => r.id === focus.id) || null;

  // Reset the editable pin whenever a different place is selected.
  useEffect(() => {
    const place = places.find((p) => p.id === focus.id);
    if (place && focus.kind !== "route") setDraftPin({ lat: Number(place.lat), lng: Number(place.lng) });
    else setDraftPin(null);
  }, [focus.id, focus.kind, places]);

  const clock = useNow(30_000);
  const driverRows = driverLocations.rows
    .map((d) => ({ ...d, fix: locationState(d, { now: clock }) }))
    .sort((a, b) => Number(b.fix.live) - Number(a.fix.live));

  const activeBookings = bookings.rows;
  const activeDeliveries = deliveries.rows;

  const searchPlaces = async () => {
    const query = searchText.trim();
    if (query.length < 2) return setErr("Type at least two characters of a place name.");
    setSearching(true); setErr(""); setMsg("");
    try {
      const results = await placePredictions(query, null);
      setSearchResults(results.slice(0, 8));
      if (!results.length) setErr("No place matched. Try a different name, or drop a pin on the map.");
    } catch (error) { setErr(userMessage(error)); } finally { setSearching(false); }
  };

  const chooseSearchResult = (result) => {
    setNewPlace({ name: result.name || "New CMT location", lat: Number(result.lat), lng: Number(result.lng), detail: result.detail || "", source: result.detail || result.name, sourceUrl: "" });
    setNewMeta((current) => ({ ...current, aliases: current.aliases || result.name }));
    setFocus({ id: "new-place", kind: "new" });
    setDraftPin({ lat: Number(result.lat), lng: Number(result.lng) });
    setMsg("Place selected. Drag the marker on the map to the exact spot, then save the location.");
  };

  const saveConfirmedPin = async () => {
    if (!selectedPlace || !draftPin) return setErr("Select a location and place its marker first.");
    if (!Number.isFinite(Number(draftPin.lat)) || !Number.isFinite(Number(draftPin.lng))) return setErr("Place the marker on the map first.");
    setBusy("confirm"); setErr(""); setMsg("");
    try {
      const lat = Number(Number(draftPin.lat).toFixed(6)), lng = Number(Number(draftPin.lng).toFixed(6));
      await updateDoc(doc(db, "places", selectedPlace.id), {
        lat, lng, pinConfirmedByOwner: true, verificationStatus: "verified",
        verifiedBy: user.uid, verifiedAt: serverTimestamp(), updatedAt: serverTimestamp(), updatedBy: user.uid,
      });
      // Keep route endpoints in step with the confirmed pin so a route never
      // points at a place's previous position.
      const affected = routes.filter((r) => r.originPlaceId === selectedPlace.id || r.destinationPlaceId === selectedPlace.id);
      for (const route of affected) {
        const patch = route.originPlaceId === selectedPlace.id
          ? { origin: { ...(route.origin || {}), name: selectedPlace.name, lat, lng } }
          : { destination: { ...(route.destination || {}), name: selectedPlace.name, lat, lng } };
        await updateDoc(doc(db, "routes", route.id), { ...patch, updatedAt: serverTimestamp() });
      }
      await addDoc(collection(db, "audit_logs"), {
        adminUid: user.uid, action: "place.pin_confirmed", targetType: "places", targetId: selectedPlace.id,
        details: { lat, lng, routesUpdated: affected.map((r) => r.id), name: selectedPlace.name }, createdAt: serverTimestamp(),
      });
      clearDirectoryCache(); onChanged?.();
      setMsg(`${selectedPlace.name} confirmed at ${lat}, ${lng}.${affected.length ? ` Route ${affected.map((r) => r.id).join(", ")} repositioned.` : ""}`);
    } catch (error) { setErr(userMessage(error)); } finally { setBusy(""); }
  };

  const saveNewPlace = async () => {
    if (!newPlace || !draftPin) return setErr("Search a place or place a pin on the map first.");
    if (!newPlace.name.trim()) return setErr("Give the new location a name.");
    setBusy("new"); setErr(""); setMsg("");
    try {
      const id = `place-${Date.now().toString(36)}`;
      const lat = Number(Number(draftPin.lat).toFixed(6)), lng = Number(Number(draftPin.lng).toFixed(6));
      const aliases = newMeta.aliases.split(",").map((a) => a.trim()).filter(Boolean);
      const payload = {
        name: newPlace.name.trim(), category: newMeta.category, scope: newMeta.scope,
        areaId: newMeta.scope === "local" ? VERIFIED_AREA.id : null,
        district: newMeta.scope === "local" ? VERIFIED_AREA.district : "",
        lat, lng, active: true, verificationStatus: "verified",
        pinConfirmedByOwner: true, verifiedBy: user.uid, verifiedAt: serverTimestamp(),
        source: (newPlace.source || "Administrator map pin").slice(0, 300), sourceUrl: newPlace.sourceUrl || "",
        localNames: aliases, updatedAt: serverTimestamp(), updatedBy: user.uid, createdAt: serverTimestamp(),
      };
      await setDoc(doc(db, "places", id), payload);
      if (newMeta.scope === "local") await setDoc(doc(db, "landmarks", `landmark-${id}`), { ...payload, placeId: id });
      for (const alias of aliases) {
        await addDoc(collection(db, "place_aliases"), {
          placeId: id, alias, normalizedAlias: alias.toLowerCase(), scope: newMeta.scope, active: true,
          source: payload.source, createdAt: serverTimestamp(),
        });
      }
      await addDoc(collection(db, "audit_logs"), {
        adminUid: user.uid, action: "place.created_from_map", targetType: "places", targetId: id,
        details: { name: payload.name, lat, lng, scope: newMeta.scope }, createdAt: serverTimestamp(),
      });
      clearDirectoryCache(); onChanged?.();
      setMsg(`${payload.name} saved at ${lat}, ${lng} and is now available in search.`);
      setNewPlace(null); setSearchResults([]); setSearchText("");
    } catch (error) { setErr(userMessage(error)); } finally { setBusy(""); }
  };

  const focusPoint = useMemo(() => {
    if (draftPin) return draftPin;
    if (selectedRoute?.origin) return { lat: Number(selectedRoute.origin.lat), lng: Number(selectedRoute.origin.lng) };
    const place = selectedPlace || places.find((p) => p.id === PLACE_IDS.chamaBoma);
    return place ? { lat: Number(place.lat), lng: Number(place.lng) } : { lat: VERIFIED_AREA.lat, lng: VERIFIED_AREA.lng };
  }, [draftPin, selectedRoute, selectedPlace, places]);

  const markers = useMemo(() => {
    const out = [];
    for (const place of places) {
      const isSelected = place.id === focus.id;
      out.push({
        id: `place-${place.id}`, kind: isSelected ? "editing" : (place.scope === "inter_town" ? "destination" : "place"),
        lat: Number(place.lat), lng: Number(place.lng), label: `${place.name}${place.pinConfirmedByOwner ? " (pin confirmed)" : " (pin not confirmed)"}`,
      });
    }
    for (const landmark of landmarks) {
      if (places.some((p) => p.id === landmark.placeId)) continue;
      out.push({ id: `landmark-${landmark.id}`, kind: "landmark", lat: Number(landmark.lat), lng: Number(landmark.lng), label: landmark.name });
    }
    for (const driver of driverRows) {
      if (!driver.fix.hasFix) continue;
      out.push({ id: `driver-${driver.uid || driver.id}`, kind: "driver", lat: driver.fix.lat, lng: driver.fix.lng, stale: !driver.fix.live, label: `Driver ${driver.uid || driver.id} — ${driver.fix.label}` });
    }
    for (const booking of activeBookings) {
      if (booking.pickup) out.push({ id: `b-pickup-${booking.id}`, kind: "pickup", lat: Number(booking.pickup.lat), lng: Number(booking.pickup.lng), label: `Pickup ${booking.ref || booking.id}` });
      if (booking.destination) out.push({ id: `b-dest-${booking.id}`, kind: "destination", lat: Number(booking.destination.lat), lng: Number(booking.destination.lng), label: `Destination ${booking.ref || booking.id}` });
    }
    for (const delivery of activeDeliveries) {
      if (delivery.collectionPoint) out.push({ id: `d-col-${delivery.id}`, kind: "pickup", lat: Number(delivery.collectionPoint.lat), lng: Number(delivery.collectionPoint.lng), label: `Collection ${delivery.ref || delivery.id}` });
      if (delivery.destination) out.push({ id: `d-dest-${delivery.id}`, kind: "destination", lat: Number(delivery.destination.lat), lng: Number(delivery.destination.lng), label: `Delivery ${delivery.ref || delivery.id}` });
    }
    if (draftPin && Number.isFinite(Number(draftPin.lat))) {
      out.push({ id: "draft-pin", kind: "editing", lat: Number(draftPin.lat), lng: Number(draftPin.lng), draggable: true, label: "Drag me to the exact location" });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [places, landmarks, driverRows, activeBookings, activeDeliveries, draftPin, focus.id]);

  const routeLines = routes
    .filter((r) => Array.isArray(r.points) && r.points.length > 1)
    .slice(0, 3)
    .map((r, index) => ({ points: r.points, colour: index === 0 ? "#1769AA" : "#F47A20", width: 4, opacity: 0.8 }));

  const fareFor = (routeId, category) => {
    const row = fixedFares.find((f) => f.routeId === routeId && f.category === category && f.active !== false && Number(f.amount) > 0);
    return row ? `K${Number(row.amount).toFixed(2)}` : "metered";
  };

  return <div>
    <div className="card">
      <div className="row-between">
        <h2><MapPin size={18} /> Map &amp; operations</h2>
        <Badge tone="success">live map</Badge>
      </div>
      <p className="muted">Chama Boma, Matumbo Town and Lundazi Main Bus Station, every approved landmark, configured route lines, online drivers with their last GPS fix, and active passenger and parcel journeys. Switch between the road map, satellite imagery and satellite with road names using the map control.</p>
      <ErrorBox msg={err} /><SuccessBox msg={msg} /><ErrorBox msg={dataError} />
      <div className="row" style={{ marginBottom: 8 }}>
        <button type="button" className="btn ghost sm" onClick={() => setMapMode("road")}>Road map</button>
        <button type="button" className="btn ghost sm" onClick={() => setMapMode("satellite")}>Satellite</button>
        <button type="button" className="btn ghost sm" onClick={() => setMapMode("hybrid")}>Satellite + labels</button>
        <button type="button" className="btn ghost sm" onClick={() => { setDraftPin(selectedPlace ? { lat: Number(selectedPlace.lat), lng: Number(selectedPlace.lng) } : null); setMsg("Marker reset to the stored coordinates."); }}><LocateFixed size={14} /> Reset marker</button>
      </div>
      <MapView
        center={focusPoint}
        mode={mapMode}
        onModeChange={setMapMode}
        markers={markers}
        routes={routeLines}
        onMarkerDrag={({ lat, lng }) => setDraftPin({ lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) })}
        onMapClick={({ lat, lng }) => {
          if (newPlace || selectedPlace) setDraftPin({ lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) });
        }}
        height={400}
        fitKey={`${focus.id}:${focusPoint.lat}:${focusPoint.lng}`}
      />
      <p className="muted"><Move size={13} /> Drag the highlighted marker to adjust a pin, or click the map. Coordinates are saved from the marker — no latitude/longitude typing.</p>
      <p className="muted"><AlertTriangle size={13} /> {satelliteLicenceNotice(satelliteProvider())}</p>
    </div>

    <div className="grid-2">
      <div className="card">
        <h2><BadgeCheck size={18} /> Confirm destination pins</h2>
        <p className="muted">Select a location, check the marker against the real satellite imagery and road labels, then confirm. This is the step that approves Matumbo Town — Great North Road and Lundazi Town — Main Bus Station.</p>
        <div className="form">
          <label>Location<select value={selectedPlace ? focus.id : ""} onChange={(e) => setFocus({ id: e.target.value, kind: "place" })}>
            <option value="">Choose a location…</option>
            {places.map((p) => <option key={p.id} value={p.id}>{p.name}{p.scope === "inter_town" ? " (inter-town)" : ""}</option>)}
          </select></label>
          {selectedPlace && <>
            <p className="muted">
              Stored pin: {Number(selectedPlace.lat).toFixed(6)}, {Number(selectedPlace.lng).toFixed(6)} · {selectedPlace.pinConfirmedByOwner ? "confirmed" : "not confirmed yet"}
              {selectedPlace.ownerConfirmationNote ? <><br />{selectedPlace.ownerConfirmationNote}</> : null}
            </p>
            {draftPin && <p className="muted">Marker now: {Number(draftPin.lat).toFixed(6)}, {Number(draftPin.lng).toFixed(6)}</p>}
            <div className="row">
              <button type="button" className="btn primary sm" disabled={!!busy || !draftPin} onClick={saveConfirmedPin}>{busy === "confirm" ? <Spinner /> : <><Save size={14} /> Confirm &amp; save pin</>}</button>
            </div>
          </>}
        </div>
      </div>

      <div className="card">
        <h2><Search size={18} /> Add a verified location</h2>
        <p className="muted">Search for the place, select the result, drag the marker to the exact spot, then save. No coordinates are typed.</p>
        <div className="form">
          <label>Search place name<input value={searchText} onChange={(e) => setSearchText(e.target.value)} placeholder="e.g. Chama market, Makeni A, Kalinku" onKeyDown={(e) => { if (e.key === "Enter") searchPlaces(); }} /></label>
          <div className="row"><button type="button" className="btn secondary sm" disabled={searching} onClick={searchPlaces}>{searching ? <Spinner /> : <><Search size={14} /> Search map data</>}</button></div>
          {searchResults.length > 0 && <div className="place-results">{searchResults.map((r, index) => <button type="button" key={`${r.name}-${index}`} className="chip" onClick={() => chooseSearchResult(r)}><MapPin size={12} /> {r.name}{r.detail ? ` · ${r.detail.slice(0, 60)}` : ""}</button>)}</div>}
          {newPlace && <>
            <label>Verified name<input value={newPlace.name} onChange={(e) => setNewPlace({ ...newPlace, name: e.target.value })} /></label>
            <div className="row">
              <label style={{ flex: "1 1 150px" }}>Category<select value={newMeta.category} onChange={(e) => setNewMeta({ ...newMeta, category: e.target.value })}>{["landmark", "market", "hospital", "clinic", "council", "school", "business", "public_service", "residential", "town_centre", "bus_station", "destination_town"].map((c) => <option key={c} value={c}>{c.replaceAll("_", " ")}</option>)}</select></label>
              <label style={{ flex: "1 1 150px" }}>Scope<select value={newMeta.scope} onChange={(e) => setNewMeta({ ...newMeta, scope: e.target.value })}><option value="local">Chama Boma local</option><option value="inter_town">Inter-town destination</option></select></label>
            </div>
            <label>Aliases (comma separated)<input value={newMeta.aliases} onChange={(e) => setNewMeta({ ...newMeta, aliases: e.target.value })} /></label>
            <button type="button" className="btn primary sm" disabled={!!busy || !draftPin} onClick={saveNewPlace}>{busy === "new" ? <Spinner /> : <><Save size={14} /> Save location</>}</button>
          </>}
        </div>
      </div>
    </div>

    <div className="card">
      <h2>Configured routes ({routes.length})</h2>
      {routes.length === 0 ? <Empty title="No routes configured" /> : <DataTable minWidth={900}><table><thead><tr>
        <th>Route</th><th>Origin</th><th>Destination</th><th>Category</th><th>Distance</th><th>Travel time</th><th>Passenger fare</th><th>Delivery fare</th><th>Status</th><th>Verified</th><th>Updated</th><th>View</th>
      </tr></thead><tbody>
        {routes.map((route) => <tr key={route.id}>
          <td><code>{route.id}</code><small>{route.name}</small></td>
          <td>{route.origin?.name || "—"}</td>
          <td>{route.destination?.name || "—"}</td>
          <td>{route.category || "all vehicles"}</td>
          <td>{Number(route.distanceKm) > 0 ? `${Number(route.distanceKm).toFixed(2)} km` : route.verifiedDistanceKm ? `${Number(route.verifiedDistanceKm).toFixed(2)} km (verified)` : "not calculated"}</td>
          <td>{Number(route.durationMinutes) > 0 ? `${Math.round(Number(route.durationMinutes))} min` : "not calculated"}</td>
          <td>{fareFor(route.id, "car")}</td>
          <td>{fareFor(route.id, "delivery")}</td>
          <td><Badge tone={route.active === false ? "danger" : "success"}>{route.active === false ? "suspended" : "active"}</Badge></td>
          <td><Badge tone={route.verifiedDistanceKm || route.verificationStatus === "approved" ? "success" : Number(route.distanceKm) > 0 ? "warn" : "danger"}>{route.verifiedDistanceKm || route.verificationStatus === "approved" ? "verified" : Number(route.distanceKm) > 0 ? "calculated" : "unverified"}</Badge></td>
          <td>{route.updatedAt?.toDate ? route.updatedAt.toDate().toLocaleDateString() : route.calculatedAt ? new Date(route.calculatedAt).toLocaleDateString() : "—"}</td>
          <td><button type="button" className="btn ghost sm" onClick={() => { setFocus({ id: route.id, kind: "route" }); setDraftPin(route.origin ? { lat: Number(route.origin.lat), lng: Number(route.origin.lng) } : null); }}>Show on map</button></td>
        </tr>)}
      </tbody></table></DataTable>}
    </div>

    <div className="grid-2">
      <div className="card">
        <h2>Drivers online ({driverRows.length})</h2>
        {dataLoading ? <p className="muted" role="status">Loading driver positions…</p> : driverRows.length === 0 ? <Empty title="No driver is online" /> : <DataTable minWidth={560}><table><thead><tr><th>Driver</th><th>Vehicle</th><th>Position</th><th>Last fix</th></tr></thead><tbody>
          {driverRows.map((driver) => <tr key={driver.uid || driver.id}>
            <td><code>{(driver.uid || driver.id || "").slice(0, 10)}</code></td>
            <td>{driver.category || "—"}</td>
            <td>{driver.fix.hasFix ? `${Number(driver.fix.lat).toFixed(5)}, ${Number(driver.fix.lng).toFixed(5)}` : "not shared"}</td>
            <td><Badge tone={driver.fix.live ? "success" : driver.fix.hasFix ? "warn" : "danger"}>{driver.fix.label}</Badge></td>
          </tr>)}
        </tbody></table></DataTable>}
      </div>
      <div className="card">
        <h2>Active journeys ({activeBookings.length + activeDeliveries.length})</h2>
        {activeBookings.length === 0 && activeDeliveries.length === 0 ? <Empty title="No active journeys" /> : <DataTable minWidth={520}><table><thead><tr><th>Ref</th><th>Type</th><th>Status</th><th>Pickup area</th><th>Destination</th></tr></thead><tbody>
          {activeBookings.map((b) => <tr key={`b-${b.id}`}><td>{b.ref || b.id.slice(0, 8)}</td><td>Passenger</td><td><Badge tone="warn">{b.status.replaceAll("_", " ")}</Badge></td><td>{b.pickup ? `${Number(b.pickup.lat).toFixed(4)}, ${Number(b.pickup.lng).toFixed(4)}` : "—"}</td><td>{b.destinationName || "—"}</td></tr>)}
          {activeDeliveries.map((d) => <tr key={`d-${d.id}`}><td>{d.ref || d.id.slice(0, 8)}</td><td>Parcel</td><td><Badge tone="warn">{d.status.replaceAll("_", " ")}</Badge></td><td>{d.collectionName || "—"}</td><td>{d.destinationName || "—"}</td></tr>)}
        </tbody></table></DataTable>}
      </div>
    </div>
  </div>;
}
