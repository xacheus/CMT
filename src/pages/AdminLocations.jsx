import { useMemo, useState } from "react";
import { addDoc, collection, doc, serverTimestamp, setDoc, updateDoc } from "firebase/firestore";
import { db } from "../lib/firestore";
import { useAuth } from "../context/AuthContext";
import { clearSettingsCache, fmtZMW } from "../lib/domain";
import { calculateRoute, ROUTE_UNAVAILABLE_MESSAGE } from "../lib/maps";
import { aliasesFor, clearDirectoryCache, logRouteError, resolveRouteError, seedVerifiedDirectory } from "../lib/locations";
import { PRICING_CONFIG_DEFAULTS, PRICING_CONFIG_IDS, ROUTE_IDS, VERIFIED_AREA } from "../lib/locationData";
import { buildPricingRuleDoc, INTER_TOWN_CATEGORIES, RIDE_CATEGORIES } from "../lib/pricing";
import { uploadToCloudinary, FOLDERS } from "../lib/cloudinary";
import { useFirestoreCollection } from "../lib/firestoreData";
import { Badge, Empty, ErrorBox, Spinner, SuccessBox, fmtDate, statusTone } from "../components/ui";
import { userMessage } from "../lib/errors.js";
import { ArrowRightLeft, BadgeCheck, CheckCircle2, MapPin, Plus, RefreshCw, Route as RouteIcon, Tag, XCircle } from "lucide-react";

const TABS = [
  ["overview", "Service area & routes", MapPin],
  ["places", "Chama Boma places", BadgeCheck],
  ["aliases", "Aliases & local names", Tag],
  ["destinations", "Matumbo & Lundazi", ArrowRightLeft],
  ["pricing", "Pricing & fixed fares", Tag],
  ["errors", "Unavailable route errors", XCircle],
];

/** Form state for a pricing configuration document. */
function configForm(docData, configId) {
  const defaults = PRICING_CONFIG_DEFAULTS[configId];
  const meta = docData?.config || defaults;
  const categories = docData?.config ? docData : null;
  return {
    configId,
    name: meta.name || defaults.name,
    scope: meta.scope || defaults.scope,
    routeId: meta.routeId ?? defaults.routeId,
    active: meta.active !== false,
    baseFare: Number(meta.baseFare ?? categories?.car?.baseFare ?? defaults.baseFare),
    minimumFare: Number(meta.minimumFare ?? categories?.car?.minimumFare ?? defaults.minimumFare),
    perKm: Number(meta.perKm ?? categories?.car?.perKm ?? defaults.perKm),
    perMinute: Number(meta.perMinute ?? categories?.car?.perMinute ?? defaults.perMinute),
    vehicleCategoryRates: { ...defaults.vehicleCategoryRates, ...(meta.vehicleCategoryRates || {}) },
    waitingPerMinute: Number(meta.waitingPerMinute ?? defaults.waitingPerMinute),
    freeWaitingMinutes: Number(meta.freeWaitingMinutes ?? defaults.freeWaitingMinutes),
    cancellationFee: Number(meta.cancellationFee ?? defaults.cancellationFee),
    commissionRate: Number(meta.commissionRate ?? defaults.commissionRate),
    promotions: {
      active: Boolean(docData?.promotions?.active),
      type: docData?.promotions?.type || "percent",
      value: Number(docData?.promotions?.value || 0),
      label: docData?.promotions?.label || "",
    },
  };
}

export default function AdminLocations() {
  const { user } = useAuth();
  const [tab, setTab] = useState("overview");
  const [msg, setMsg] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState("");
  const [placeForm, setPlaceForm] = useState({ name: "", category: "landmark", lat: "", lng: "", aliases: "", source: "", sourceUrl: "", verificationStatus: "pending", active: true, photo: null });
  const [aliasForm, setAliasForm] = useState({ placeId: "", alias: "" });
  const [configEdits, setConfigEdits] = useState({});
  const [fixedEdits, setFixedEdits] = useState({});
  const [suspendReason, setSuspendReason] = useState({});

  const areas = useFirestoreCollection("service_areas", [], { limitTo: 100 });
  const places = useFirestoreCollection("places", [], { limitTo: 100 });
  const landmarks = useFirestoreCollection("landmarks", [], { limitTo: 100 });
  const placeAliases = useFirestoreCollection("place_aliases", [], { limitTo: 100 });
  const routes = useFirestoreCollection("routes", [], { limitTo: 100 });
  const routeStatus = useFirestoreCollection("route_status", [], { limitTo: 100 });
  const pricingRules = useFirestoreCollection("pricing_rules", [], { limitTo: 100 });
  const fixedFares = useFirestoreCollection("fixed_route_fares", [], { limitTo: 100 });
  const errorLogs = useFirestoreCollection("route_error_logs", [], { limitTo: 100 });

  const dataError = [areas, places, landmarks, placeAliases, routes, routeStatus, pricingRules, fixedFares, errorLogs].map((r) => r.error).find(Boolean) || "";
  const dataLoading = [areas, places, landmarks, placeAliases, routes, routeStatus, pricingRules, fixedFares, errorLogs].some((r) => r.loading);
  const retryData = () => [areas, places, landmarks, placeAliases, routes, routeStatus, pricingRules, fixedFares, errorLogs].forEach((r) => r.retry());

  const storedArea = areas.rows.find((a) => a.id === VERIFIED_AREA.id || a.scope === "town_centre") || VERIFIED_AREA;
  const localArea = configEdits.__area || storedArea;
  const localPlaces = places.rows.filter((p) => p.scope === "local");
  const destPlaces = places.rows.filter((p) => p.scope === "inter_town");
  const activeRoutes = routes.rows.length ? routes.rows : [];
  const statusOf = (routeId) => routeStatus.rows.find((s) => s.routeId === routeId);
  const ruleDoc = (configId) => pricingRules.rows.find((r) => r.configId === configId || r.id === configId);
  const configOf = (configId) => configEdits[configId] || configForm(ruleDoc(configId), configId);
  const setConfig = (configId, patch) => setConfigEdits((prev) => ({
    ...prev, [configId]: { ...configOf(configId), ...patch },
  }));

  const audit = async (action, targetType, targetId, details = {}) => {
    await addDoc(collection(db, "audit_logs"), {
      adminUid: user.uid, action, targetType, targetId, details, createdAt: serverTimestamp(),
    });
    clearSettingsCache();
  };

  const initializeDirectory = async () => {
    if (!confirm("Populate the verified Chama Boma Town Centre, landmarks, aliases, two inter-town routes and four pricing configs in the CMT location directory? Existing verified records are updated, not deleted; no road distances or fares are invented.")) return;
    setBusy("seed"); setErr(""); setMsg("");
    try {
      const result = await seedVerifiedDirectory(db, user.uid);
      setMsg(`Verified directory ready: ${result.places} places, ${result.routes} inter-town routes. Use "Calculate road route" to record real distances and travel times.`);
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(""); }
  };

  const calculateForRoute = async (route, direction) => {
    const from = direction === "reverse" ? route.destination : route.origin;
    const to = direction === "forward" ? route.destination : route.origin;
    const key = `${route.id}:${direction}`;
    setBusy(key); setErr(""); setMsg("");
    try {
      const result = await calculateRoute(from, to);
      if (result.routeUnavailable) {
        const message = result.error || ROUTE_UNAVAILABLE_MESSAGE;
        await logRouteError(db, { routeId: route.id, direction, message }).catch(() => {});
        await setDoc(doc(db, "route_status", route.id), {
          routeId: route.id, lastError: { direction, message, at: serverTimestamp() }, updatedAt: serverTimestamp(),
        }, { merge: true });
        setErr(`No road route could be calculated for ${route.name} (${direction}). The error has been logged for review. No distance or fare was estimated.`);
      } else {
        await setDoc(doc(db, "routes", route.id), {
          distanceKm: result.distanceKm,
          durationMinutes: result.durationMinutes,
          routeSource: result.source,
          calculatedDirection: direction,
          calculatedAt: serverTimestamp(),
          lastError: null,
          updatedAt: serverTimestamp(),
        }, { merge: true });
        await setDoc(doc(db, "route_status", route.id), {
          routeId: route.id,
          lastCalculation: {
            direction, distanceKm: result.distanceKm, durationMinutes: result.durationMinutes,
            source: result.source, calculatedAt: serverTimestamp(),
          },
          lastError: null,
          updatedAt: serverTimestamp(),
        }, { merge: true });
        await audit(`route.calculated.${direction}`, "routes", route.id, { distanceKm: result.distanceKm, durationMinutes: result.durationMinutes, source: result.source });
        setMsg(`${route.name} (${direction}): ${result.distanceKm.toFixed(1)} km, ~${Math.round(result.durationMinutes)} min — ${result.source}.`);
      }
      clearDirectoryCache();
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(""); }
  };

  const toggleRoute = async (route, next) => {
    if (next === "suspended" && !suspendReason[route.id]?.trim()) return setErr("Enter a reason before suspending this route.");
    if (next === "suspended" && !confirm(`Suspend ${route.name}? Passengers will not be able to book it.`)) return;
    setBusy(route.id); setErr(""); setMsg("");
    try {
      const patch = next === "suspended"
        ? { active: false, status: "suspended", reason: suspendReason[route.id].trim() }
        : { active: true, status: "active", reason: "" };
      await setDoc(doc(db, "route_status", route.id), { routeId: route.id, ...patch, updatedAt: serverTimestamp(), updatedBy: user.uid }, { merge: true });
      await updateDoc(doc(db, "routes", route.id), { active: next !== "suspended", updatedAt: serverTimestamp() });
      await audit(`route.${next}`, "route_status", route.id, patch);
      clearDirectoryCache();
      setMsg(`${route.name} is now ${next}.`);
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(""); }
  };

  const saveArea = async () => {
    setBusy("area"); setErr(""); setMsg("");
    try {
      const patch = { radiusKm: Number(localArea.radiusKm), active: localArea.active !== false, updatedAt: serverTimestamp(), updatedBy: user.uid };
      await setDoc(doc(db, "service_areas", localArea.id || VERIFIED_AREA.id), { ...VERIFIED_AREA, ...patch }, { merge: true });
      await audit("service_area.updated", "service_areas", localArea.id || VERIFIED_AREA.id, patch);
      clearDirectoryCache();
      setConfigEdits((prev) => { const next = { ...prev }; delete next.__area; return next; });
      setMsg("Local operating area saved. Chama Boma remains separate from Chama District wards.");
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(""); }
  };

  const editPlace = (place) => {
    setPlaceForm({
      id: place.id, name: place.name || "", category: place.category || "landmark",
      lat: place.lat ?? "", lng: place.lng ?? "",
      aliases: (place.localNames || aliasesFor({ placeAliases: placeAliases.rows, places: places.rows }, place.id)).join(", "),
      source: place.source || "", sourceUrl: place.sourceUrl || "",
      verificationStatus: place.verificationStatus || "pending", active: place.active !== false, photo: null,
    });
    setTab("places"); setErr(""); setMsg("");
    window.scrollTo?.({ top: 0, behavior: "smooth" });
  };

  const savePlace = async () => {
    setErr(""); setMsg("");
    const lat = Number(placeForm.lat), lng = Number(placeForm.lng);
    if (!placeForm.name.trim() || !Number.isFinite(lat) || !Number.isFinite(lng)) return setErr("Enter a verified place name, latitude and longitude.");
    setBusy("place");
    try {
      let photo = {};
      if (placeForm.photo) photo = await uploadToCloudinary(placeForm.photo, FOLDERS.verification);
      const id = placeForm.id || `place-${Date.now().toString(36)}`;
      const aliases = placeForm.aliases.split(",").map((a) => a.trim()).filter(Boolean);
      const payload = {
        name: placeForm.name.trim(), category: placeForm.category, scope: "local", areaId: VERIFIED_AREA.id,
        lat, lng, active: placeForm.active, verificationStatus: placeForm.verificationStatus,
        source: placeForm.source.trim(), sourceUrl: placeForm.sourceUrl.trim(),
        verifiedBy: placeForm.verificationStatus === "verified" ? user.uid : "",
        verifiedAt: placeForm.verificationStatus === "verified" ? serverTimestamp() : null,
        localNames: aliases,
        ...(photo.url ? { photoUrl: photo.url, photoPublicId: photo.publicId } : {}),
        updatedAt: serverTimestamp(), updatedBy: user.uid,
      };
      await setDoc(doc(db, "places", id), payload, { merge: true });
      await setDoc(doc(db, "landmarks", `landmark-${id}`), { ...payload, placeId: id }, { merge: true });
      for (const alias of aliases) {
        const exists = placeAliases.rows.some((a) => a.placeId === id && a.alias.toLowerCase() === alias.toLowerCase());
        if (exists) continue;
        await addDoc(collection(db, "place_aliases"), {
          placeId: id, alias, normalizedAlias: alias.toLowerCase(), scope: "local", active: true,
          source: payload.source, createdAt: serverTimestamp(),
        });
      }
      await audit(placeForm.id ? "place.updated" : "place.created", "places", id, { name: payload.name, verificationStatus: payload.verificationStatus });
      clearDirectoryCache();
      setMsg(`${payload.name} saved to places and landmarks. Add or manage aliases in the Aliases tab.`);
      setPlaceForm({ name: "", category: "landmark", lat: "", lng: "", aliases: "", source: "", sourceUrl: "", verificationStatus: "pending", active: true, photo: null });
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(""); }
  };

  const setPlaceStatus = async (place, patch, action) => {
    try {
      const next = { ...patch, updatedAt: serverTimestamp(), updatedBy: user.uid };
      await updateDoc(doc(db, "places", place.id), next);
      await updateDoc(doc(db, "landmarks", `landmark-${place.id}`), next).catch(() => {});
      await audit(action, "places", place.id, patch);
      clearDirectoryCache();
      setMsg(`${place.name} updated.`);
    } catch (e) { setErr(userMessage(e)); }
  };

  const addAlias = async () => {
    setErr(""); setMsg("");
    if (!aliasForm.placeId || !aliasForm.alias.trim()) return setErr("Choose a place and enter an alias or local name.");
    setBusy("alias");
    try {
      await addDoc(collection(db, "place_aliases"), {
        placeId: aliasForm.placeId, alias: aliasForm.alias.trim(), normalizedAlias: aliasForm.alias.trim().toLowerCase(),
        scope: "local", active: true, createdAt: serverTimestamp(), createdBy: user.uid,
      });
      await audit("place_alias.created", "place_aliases", aliasForm.placeId, { alias: aliasForm.alias.trim() });
      clearDirectoryCache();
      setMsg("Alias added to passenger search.");
      setAliasForm({ placeId: "", alias: "" });
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(""); }
  };

  const saveDestination = async (place, patch) => {
    try {
      await updateDoc(doc(db, "places", place.id), { ...patch, updatedAt: serverTimestamp(), updatedBy: user.uid });
      await audit("destination.updated", "places", place.id, patch);
      clearDirectoryCache();
      setMsg(`${place.name} updated as an inter-town destination.`);
    } catch (e) { setErr(userMessage(e)); }
  };

  const saveConfig = async (configId) => {
    const form = configOf(configId);
    setBusy(`config:${configId}`); setErr(""); setMsg("");
    try {
      const docData = buildPricingRuleDoc(form);
      await setDoc(doc(db, "pricing_rules", configId), {
        ...docData, updatedAt: serverTimestamp(), updatedBy: user.uid,
      }, { merge: true });
      await audit("pricing.config.updated", "pricing_rules", configId, { name: form.name, baseFare: form.baseFare, minimumFare: form.minimumFare, perKm: form.perKm, promotions: form.promotions });
      clearDirectoryCache();
      setMsg(`${form.name} pricing saved. Passengers see a new estimate and the final fare follows these approved rules.`);
      setConfigEdits((prev) => { const next = { ...prev }; delete next[configId]; return next; });
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(""); }
  };

  const saveFixedFare = async (routeId, category) => {
    const key = `${routeId}__${category}`;
    const current = fixedFares.rows.find((f) => f.id === key);
    const entry = fixedEdits[key] ?? { amount: current?.amount ?? "", active: current?.active !== false };
    setBusy(`fixed:${key}`); setErr(""); setMsg("");
    try {
      const amount = entry.amount === "" || entry.amount == null ? null : Number(entry.amount);
      if (amount != null && (!Number.isFinite(amount) || amount <= 0)) throw new Error("Enter a positive fixed fare or leave it blank for metered pricing.");
      await setDoc(doc(db, "fixed_route_fares", key), {
        routeId, category, amount, active: amount != null && entry.active !== false,
        updatedAt: serverTimestamp(), updatedBy: user.uid,
      }, { merge: true });
      await audit("fixed_route_fare.updated", "fixed_route_fares", key, { routeId, category, amount, active: entry.active !== false });
      clearDirectoryCache();
      setMsg(amount != null ? `Fixed fare saved for ${routeId} (${category}).` : `Metered pricing restored for ${routeId} (${category}).`);
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(""); }
  };

  const categoriesFor = (configId) => (configId === PRICING_CONFIG_IDS.delivery ? ["delivery"] : [...RIDE_CATEGORIES]);

  return <div className="page">
    <div className="row-between"><div><h1><MapPin size={25} /> Locations &amp; routes</h1><p className="muted">Chama Boma Town Centre local directory · Chama Boma ↔ Matumbo · Chama Boma ↔ Lundazi</p></div><button className="btn secondary sm" onClick={initializeDirectory} disabled={!!busy}>{busy === "seed" ? <Spinner /> : <RefreshCw size={14} />} Initialize verified directory</button></div>
    <ErrorBox msg={dataError} onRetry={retryData} /><ErrorBox msg={err} /><SuccessBox msg={msg} />
    {dataLoading && <p className="muted" role="status">Loading location and route records…</p>}
    <div className="admin-tabs" role="tablist">{TABS.map(([id, label, Icon]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? "admin-tab active" : "admin-tab"} onClick={() => setTab(id)}><Icon size={15} /> {label}</button>)}</div>

    {tab === "overview" && <>
      <div className="card"><h2>Initial operating area</h2>
        <div className="alert info"><b>{VERIFIED_AREA.name}, {VERIFIED_AREA.district}, {VERIFIED_AREA.province}, Zambia.</b> Verified centre {VERIFIED_AREA.lat}, {VERIFIED_AREA.lng} ({VERIFIED_AREA.source}). Only this town centre is active for local bookings — the 24 district wards are not loaded as town locations.</div>
        <div className="form">
          <div className="row"><label style={{ flex: "1 1 180px" }}>Local radius (km)<input type="number" min="1" max="15" step="0.5" value={localArea.radiusKm} onChange={(e) => setConfigEdits((prev) => ({ ...prev, __area: { ...localArea, radiusKm: e.target.value } }))} /></label>
            <label className="check"><input type="checkbox" checked={localArea.active !== false} onChange={(e) => setConfigEdits((prev) => ({ ...prev, __area: { ...(prev.__area || localArea), active: e.target.checked } }))} /> Active for local bookings</label>
          </div>
          <button className="btn primary sm" onClick={saveArea} disabled={busy === "area"}>{busy === "area" ? <Spinner /> : "Save operating area & audit"}</button>
        </div>
      </div>
      <div className="card"><h2><RouteIcon size={18} /> Inter-town routes &amp; calculated road data</h2>
        <p className="muted">Distances and travel times are never stored by guesswork — use “Calculate road route” (Google Maps Routes API primary) to record a real road calculation in both directions. Difficult road conditions may make a route unavailable.</p>
        {activeRoutes.length === 0 ? <Empty title="No routes configured" hint="Initialize the verified directory to create the Chama Boma ↔ Matumbo and Chama Boma ↔ Lundazi routes." /> :
          <div className="route-admin-list">{activeRoutes.map((route) => {
            const status = statusOf(route.id);
            const suspended = status ? status.active === false || status.status === "suspended" : route.active === false;
            const calc = status?.lastCalculation;
            return <div key={route.id} className="route-admin-card">
              <div className="row-between"><h3>{route.name}</h3><Badge tone={suspended ? "danger" : "success"}>{suspended ? "suspended" : "active"}</Badge></div>
              <p className="muted">{route.origin.name} ↔ {route.destination.name} · bidirectional · pricing config <code>{route.pricingConfigId}</code></p>
              <p><b>Calculated road distance:</b> {Number.isFinite(Number(route.distanceKm)) ? `${Number(route.distanceKm).toFixed(1)} km` : "Not calculated yet"} · <b>Estimated travel time:</b> {Number.isFinite(Number(route.durationMinutes)) ? `~${Math.round(route.durationMinutes)} min` : "Not calculated yet"}</p>
              <p className="muted">Source: {route.routeSource || "—"} {route.calculatedAt ? `· Calculated ${fmtDate(route.calculatedAt)} (${route.calculatedDirection || "forward"})` : ""}</p>
              {calc && <p className="muted">Latest status check ({calc.direction}): {Number(calc.distanceKm).toFixed(1)} km · ~{Math.round(calc.durationMinutes)} min · {calc.source} · {fmtDate(calc.calculatedAt)}</p>}
              {status?.lastError && <div className="alert warn">Last failed calculation ({status.lastError.direction}): {status.lastError.message} · {fmtDate(status.lastError.at)}</div>}
              <div className="row">
                <button className="btn secondary sm" disabled={!!busy} onClick={() => calculateForRoute(route, "forward")}>{busy === `${route.id}:forward` ? <Spinner /> : <RefreshCw size={14} />} Calculate Chama → {route.destination.name}</button>
                <button className="btn ghost sm" disabled={!!busy} onClick={() => calculateForRoute(route, "reverse")}>{busy === `${route.id}:reverse` ? <Spinner /> : <RefreshCw size={14} />} Calculate {route.destination.name} → Chama</button>
                {suspended
                  ? <button className="btn primary sm" disabled={!!busy} onClick={() => toggleRoute(route, "active")}>Activate route</button>
                  : <button className="btn danger-ghost sm" disabled={!!busy} onClick={() => toggleRoute(route, "suspended")}>Suspend route</button>}
              </div>
              {!suspended && <div className="row" style={{ marginTop: 8 }}><input style={{ maxWidth: 320 }} placeholder="Reason for temporary suspension (required)" value={suspendReason[route.id] || ""} onChange={(e) => setSuspendReason((prev) => ({ ...prev, [route.id]: e.target.value }))} /></div>}
            </div>;
          })}</div>}
      </div>
    </>}

    {tab === "places" && <>
      <div className="card"><h2>Add or edit a verified Chama Boma place / landmark</h2>
        <p className="muted">Only add coordinates from a real map source (Google Maps or OpenStreetMap). Record the source and verify the landmark before activating it in passenger search.</p>
        <div className="form">
          <div className="row"><label style={{ flex: "1 1 220px" }}>Verified name<input value={placeForm.name} onChange={(e) => setPlaceForm({ ...placeForm, name: e.target.value })} /></label>
            <label style={{ flex: "1 1 160px" }}>Category<select value={placeForm.category} onChange={(e) => setPlaceForm({ ...placeForm, category: e.target.value })}>{["landmark", "market", "hospital", "clinic", "council", "school", "business", "public_service", "residential", "town_centre"].map((c) => <option key={c} value={c}>{c.replaceAll("_", " ")}</option>)}</select></label></div>
          <div className="row"><label style={{ flex: "1 1 140px" }}>Latitude<input type="number" step="any" value={placeForm.lat} onChange={(e) => setPlaceForm({ ...placeForm, lat: e.target.value })} /></label>
            <label style={{ flex: "1 1 140px" }}>Longitude<input type="number" step="any" value={placeForm.lng} onChange={(e) => setPlaceForm({ ...placeForm, lng: e.target.value })} /></label></div>
          <label>Aliases &amp; local place names (comma separated)<input value={placeForm.aliases} onChange={(e) => setPlaceForm({ ...placeForm, aliases: e.target.value })} placeholder="e.g. Hospital, Chama Hospital" /></label>
          <div className="row"><label style={{ flex: "1 1 240px" }}>Source (Google Maps / OSM / field survey)<input value={placeForm.source} onChange={(e) => setPlaceForm({ ...placeForm, source: e.target.value })} /></label>
            <label style={{ flex: "1 1 220px" }}>Source URL (optional)<input value={placeForm.sourceUrl} onChange={(e) => setPlaceForm({ ...placeForm, sourceUrl: e.target.value })} /></label></div>
          <div className="row"><label style={{ flex: "1 1 180px" }}>Verification status<select value={placeForm.verificationStatus} onChange={(e) => setPlaceForm({ ...placeForm, verificationStatus: e.target.value })}>{["pending", "under_review", "verified", "deactivated"].map((s) => <option key={s}>{s}</option>)}</select></label>
            <label className="check"><input type="checkbox" checked={placeForm.active} onChange={(e) => setPlaceForm({ ...placeForm, active: e.target.checked })} /> Active in passenger search</label></div>
          <label>Landmark photo (Cloudinary)<input type="file" accept="image/*" onChange={(e) => setPlaceForm({ ...placeForm, photo: e.target.files[0] })} /></label>
          <div className="row"><button className="btn primary" onClick={savePlace} disabled={busy === "place"}>{busy === "place" ? <Spinner /> : <Plus size={15} />} {placeForm.id ? "Save place & audit" : "Add place & audit"}</button>{placeForm.id && <button className="btn ghost" onClick={() => setPlaceForm({ name: "", category: "landmark", lat: "", lng: "", aliases: "", source: "", sourceUrl: "", verificationStatus: "pending", active: true, photo: null })}>Cancel edit</button>}</div>
        </div>
      </div>
      <div className="card"><h2>Chama Boma places &amp; verified landmarks ({localPlaces.length})</h2>
        {localPlaces.length === 0 ? <Empty title="No local places yet" hint="Initialize the verified directory or add a landmark above." /> :
          <div className="table-wrap"><table><thead><tr><th>Name</th><th>Category</th><th>Coordinates</th><th>Aliases</th><th>Verification / source</th><th>Active</th><th>Actions</th></tr></thead><tbody>
            {localPlaces.map((p) => <tr key={p.id}>
              <td><b>{p.name}</b>{p.photoUrl && <> · <a href={p.photoUrl} target="_blank" rel="noreferrer">Photo</a></>}<small>{p.id}</small></td>
              <td>{p.category.replaceAll("_", " ")}</td><td>{Number(p.lat).toFixed(5)}, {Number(p.lng).toFixed(5)}</td>
              <td>{aliasesFor({ placeAliases: placeAliases.rows, places: places.rows }, p.id).join(", ") || "—"}</td>
              <td><Badge tone={p.verificationStatus === "verified" ? "success" : "warn"}>{p.verificationStatus || "pending"}</Badge><small>{p.source || "No source recorded"}</small></td>
              <td><Badge tone={p.active !== false ? "success" : "warn"}>{p.active !== false ? "active" : "off"}</Badge></td>
              <td><div className="row"><button className="btn ghost sm" onClick={() => editPlace(p)}>Edit</button>
                {p.verificationStatus !== "verified" && <button className="btn secondary sm" onClick={() => setPlaceStatus(p, { verificationStatus: "verified", verifiedBy: user.uid, verifiedAt: serverTimestamp() }, "place.verified")}>Verify</button>}
                <button className="btn ghost sm" onClick={() => setPlaceStatus(p, { active: p.active === false }, p.active === false ? "place.activated" : "place.deactivated")}>{p.active === false ? "Activate" : "Deactivate"}</button></div></td>
            </tr>)}
          </tbody></table></div>}
        <p className="muted">Landmark records: {landmarks.rows.length} · Places: {places.rows.length}</p>
      </div>
    </>}

    {tab === "aliases" && <>
      <div className="card"><h2>Add alias / local place name</h2><div className="form"><div className="row">
        <label style={{ flex: "1 1 240px" }}>Place<select value={aliasForm.placeId} onChange={(e) => setAliasForm({ ...aliasForm, placeId: e.target.value })}><option value="">Choose a place…</option>{places.rows.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.scope})</option>)}</select></label>
        <label style={{ flex: "1 1 200px" }}>Alias / local name<input value={aliasForm.alias} onChange={(e) => setAliasForm({ ...aliasForm, alias: e.target.value })} /></label>
      </div><button className="btn primary sm" onClick={addAlias} disabled={busy === "alias"}>{busy === "alias" ? <Spinner /> : <Plus size={14} />} Add alias</button></div></div>
      <div className="card"><h2>Place aliases ({placeAliases.rows.length})</h2>
        {placeAliases.rows.length === 0 ? <Empty title="No aliases configured" /> : <div className="table-wrap"><table><thead><tr><th>Alias</th><th>Place</th><th>Scope</th><th>Active</th><th>Source</th><th>Action</th></tr></thead><tbody>
          {placeAliases.rows.map((a) => <tr key={a.id}><td><b>{a.alias}</b></td><td>{places.rows.find((p) => p.id === a.placeId)?.name || a.placeId}</td><td>{a.scope || "local"}</td>
            <td><Badge tone={a.active !== false ? "success" : "warn"}>{a.active !== false ? "active" : "off"}</Badge></td><td><small>{a.source || "Admin"}</small></td>
            <td><button className="btn ghost sm" onClick={async () => { await updateDoc(doc(db, "place_aliases", a.id), { active: a.active === false }); await audit("place_alias.toggled", "place_aliases", a.id, { active: a.active === false }); clearDirectoryCache(); }}>{a.active === false ? "Activate" : "Deactivate"}</button></td></tr>)}
        </tbody></table></div>}
      </div>
    </>}

    {tab === "destinations" && <>
      <div className="card"><h2>Inter-town destination records</h2><p className="muted">Matumbo and Lundazi are separate destinations, never neighbourhoods inside Chama Boma. Both are reachable in both directions along their configured routes.</p>
        {destPlaces.length === 0 ? <Empty title="No inter-town destinations" hint="Initialize the verified directory." /> : destPlaces.map((p) => <div key={p.id} className="destination-admin-card">
          <div className="row-between"><h3>{p.name}</h3><div className="row"><Badge tone="info">Inter-town</Badge><Badge tone={statusTone(p.verificationStatus)}>{p.verificationStatus || "pending"}</Badge><Badge tone={p.active !== false ? "success" : "warn"}>{p.active !== false ? "active" : "off"}</Badge></div></div>
          <p className="muted">{p.district || ""} {p.province || ""} · {Number(p.lat).toFixed(5)}, {Number(p.lng).toFixed(5)} · {p.source}</p>
          <div className="row"><button className="btn ghost sm" onClick={() => saveDestination(p, { active: p.active === false })}>{p.active === false ? "Activate destination" : "Deactivate destination"}</button>
            {p.verificationStatus !== "verified" && <button className="btn secondary sm" onClick={() => saveDestination(p, { verificationStatus: "verified", verifiedBy: user.uid, verifiedAt: serverTimestamp() })}>Verify destination</button>}
            <button className="btn ghost sm" onClick={() => editPlace(p)}>Edit coordinates &amp; source</button></div>
        </div>)}
      </div>
    </>}

    {tab === "pricing" && <>
      <div className="card"><h2>Separate pricing configurations</h2><p className="muted">Each configuration is stored in its own <code>pricing_rules</code> document. Values below are approved rules, not guaranteed quotes; passengers see a fare estimate from a calculated road route and the final fare is validated by Firestore rules.</p>
        {Object.keys(PRICING_CONFIG_DEFAULTS).map((configId) => {
          const cfg = configOf(configId);
          const cats = categoriesFor(configId);
          return <div key={configId} className="pricing-config-card">
            <div className="row-between"><h3>{cfg.name}</h3><Badge tone={cfg.active ? "success" : "warn"}>{cfg.active ? "active" : "off"}</Badge></div>
            <div className="row">
              {[["baseFare", "Base fare (K)"], ["minimumFare", "Minimum fare (K)"], ["perKm", "Per km (K)"], ["perMinute", "Per min (K)"],
                ["waitingPerMinute", "Waiting / min (K)"], ["freeWaitingMinutes", "Free waiting (min)"], ["cancellationFee", "Cancellation (K)"], ["commissionRate", "Commission (0–1)"]].map(([key, label]) =>
                <label key={key} style={{ flex: "1 1 130px" }}>{label}<input type="number" min="0" step="0.01" value={cfg[key]} onChange={(e) => setConfig(configId, { [key]: e.target.value })} /></label>)}
            </div>
            <p className="group-label">Vehicle category rates (multiplier of the base rates)</p>
            <div className="row">{cats.map((category) => <label key={category} style={{ flex: "1 1 110px" }}>{category}<input type="number" min="0" step="0.05" value={cfg.vehicleCategoryRates[category] ?? 1} onChange={(e) => setConfig(configId, { vehicleCategoryRates: { ...cfg.vehicleCategoryRates, [category]: e.target.value } })} /></label>)}</div>
            <p className="group-label">Promotional discount</p>
            <div className="row">
              <label className="check"><input type="checkbox" checked={cfg.promotions.active} onChange={(e) => setConfig(configId, { promotions: { ...cfg.promotions, active: e.target.checked } })} /> Active promotion</label>
              <label style={{ flex: "1 1 120px" }}>Type<select value={cfg.promotions.type} onChange={(e) => setConfig(configId, { promotions: { ...cfg.promotions, type: e.target.value } })}><option value="percent">Percent</option><option value="fixed">Fixed amount</option></select></label>
              <label style={{ flex: "1 1 120px" }}>Value<input type="number" min="0" step="0.01" value={cfg.promotions.value} onChange={(e) => setConfig(configId, { promotions: { ...cfg.promotions, value: e.target.value } })} /></label>
              <label style={{ flex: "1 1 180px" }}>Label shown to passengers<input value={cfg.promotions.label} onChange={(e) => setConfig(configId, { promotions: { ...cfg.promotions, label: e.target.value } })} /></label>
              <label className="check"><input type="checkbox" checked={cfg.active} onChange={(e) => setConfig(configId, { active: e.target.checked })} /> Config active</label>
            </div>
            <button className="btn primary sm" disabled={busy === `config:${configId}`} onClick={() => saveConfig(configId)}>{busy === `config:${configId}` ? <Spinner /> : "Save configuration & audit"}</button>
          </div>;
        })}
      </div>
      <div className="card"><h2>Optional fixed route fares</h2><p className="muted">Leave blank to use the metered configuration above. A saved fixed fare overrides the metered amount for that route and vehicle category; promotional discounts still apply.</p>
        {activeRoutes.map((route) => <div key={route.id} className="fixed-fare-block"><h3>{route.name}</h3><div className="row">
          {(route.pricingConfigId === PRICING_CONFIG_IDS.lundazi || route.pricingConfigId === PRICING_CONFIG_IDS.matumbo ? INTER_TOWN_CATEGORIES : RIDE_CATEGORIES).map((category) => {
            const key = `${route.id}__${category}`;
            const saved = fixedFares.rows.find((f) => f.id === key);
            const entry = fixedEdits[key] ?? { amount: saved?.amount ?? "", active: saved?.active !== false };
            return <label key={key} style={{ flex: "1 1 170px" }}>{category} fixed fare (K)
              <input type="number" min="0" step="0.01" placeholder="Metered" value={entry.amount ?? ""}
                onChange={(e) => setFixedEdits((prev) => ({ ...prev, [key]: { ...entry, amount: e.target.value } }))} />
              <span className="row"><button className="btn ghost sm" disabled={!!busy} onClick={() => saveFixedFare(route.id, category)}>{busy === `fixed:${key}` ? <Spinner /> : "Save"}</button>
                {saved?.amount > 0 && <small className="muted">{saved.active !== false ? fmtZMW(saved.amount) : "inactive"}</small>}</span>
            </label>;
          })}
        </div></div>)}
      </div>
    </>}

    {tab === "errors" && <>
      <div className="card"><h2>Unavailable route errors ({errorLogs.rows.length})</h2><p className="muted">Failed route calculations from passenger bookings and administrator checks. No straight-line distance or estimated time is ever substituted.</p>
        {errorLogs.rows.length === 0 ? <Empty title="No unavailable route errors" hint="Failed road-route calculations will appear here for review." /> :
          <div className="table-wrap"><table><thead><tr><th>Route</th><th>Direction</th><th>Error</th><th>Date</th><th>Status</th><th>Action</th></tr></thead><tbody>
            {errorLogs.rows.map((e) => <tr key={e.id}><td><code>{e.routeId}</code></td><td>{e.direction || "—"}</td><td>{e.message}</td><td>{fmtDate(e.createdAt)}</td>
              <td><Badge tone={e.resolved ? "success" : "danger"}>{e.resolved ? "resolved" : "open"}</Badge></td>
              <td>{!e.resolved && <button className="btn ghost sm" onClick={async () => { await resolveRouteError(db, e.id, user.uid); clearDirectoryCache(); setMsg("Route error marked resolved."); }}><CheckCircle2 size={14} /> Resolve</button>}</td></tr>)}
          </tbody></table></div>}
      </div>
    </>}
  </div>;
}
