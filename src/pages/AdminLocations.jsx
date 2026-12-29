import { useMemo, useState } from "react";
import { addDoc, collection, doc, serverTimestamp, setDoc, updateDoc } from "firebase/firestore";
import { db } from "../lib/firestore";
import { useAuth } from "../context/AuthContext";
import { clearSettingsCache, fmtZMW } from "../lib/domain";
import { calculateRoute, ROUTE_UNAVAILABLE_MESSAGE } from "../lib/maps";
import { aliasesFor, clearDirectoryCache, logRouteError, resolveRouteError, seedVerifiedDirectory } from "../lib/locations";
import { DEFAULT_DELIVERY_CHARGES, PRICING_CONFIG_DEFAULTS, PRICING_CONFIG_IDS, ROUTE_IDS, VERIFIED_AREA } from "../lib/locationData";
import { buildPricingRuleDoc, INTER_TOWN_CATEGORIES, RIDE_CATEGORIES } from "../lib/pricing";
import { uploadToCloudinary, FOLDERS } from "../lib/cloudinary";
import { useFirestoreCollection } from "../lib/firestoreData";
import { CHAMA_DISTRICT_LANDMARKS, CHAMA_SETTLEMENTS, CHAMA_WARDS, LOCATION_CATEGORIES, constituencyById, locationsToCsv, parseLocationsCsv } from "../lib/chamaDirectory";
import MapView from "../components/MapView";
import AdminOperationsMap from "../components/AdminOperationsMap";
import { Badge, Empty, ErrorBox, Spinner, SuccessBox, fmtDate, statusTone, DataTable } from "../components/ui";
import { userMessage } from "../lib/errors.js";
import { ArrowRightLeft, BadgeCheck, CheckCircle2, Download, Edit2, Eye, Map as MapIcon, MapPin, Plus, RefreshCw, Route as RouteIcon, Search, Tag, Upload, XCircle } from "lucide-react";

const TABS = [
  ["map", "Map & operations", MapPin],
  ["overview", "Service area & routes", RouteIcon],
  ["routes", "Routes & Distance Management", RouteIcon],
  ["places", "Chama Boma places", BadgeCheck],
  ["wards", "Wards & settlements", MapIcon],
  ["aliases", "Aliases & local names", Tag],
  ["destinations", "Inter-town destinations", ArrowRightLeft],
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
    additionalStopFee: Number(meta.additionalStopFee ?? defaults.additionalStopFee ?? 40),
    demandMultiplier: Number(meta.demandMultiplier ?? defaults.demandMultiplier ?? 1),
    avgSpeedKmh: Number(meta.avgSpeedKmh ?? defaults.avgSpeedKmh ?? 40),
    deliveryRates: {
      moto: { baseFee: Number(meta.deliveryRates?.moto?.baseFee ?? defaults.deliveryRates?.moto?.baseFee ?? 12), perKm: Number(meta.deliveryRates?.moto?.perKm ?? defaults.deliveryRates?.moto?.perKm ?? 4), perMinute: Number(meta.deliveryRates?.moto?.perMinute ?? defaults.deliveryRates?.moto?.perMinute ?? 0.8), minimumFee: Number(meta.deliveryRates?.moto?.minimumFee ?? defaults.deliveryRates?.moto?.minimumFee ?? 18) },
      bicycle: { baseFee: Number(meta.deliveryRates?.bicycle?.baseFee ?? defaults.deliveryRates?.bicycle?.baseFee ?? 8), perKm: Number(meta.deliveryRates?.bicycle?.perKm ?? defaults.deliveryRates?.bicycle?.perKm ?? 2.5), perMinute: Number(meta.deliveryRates?.bicycle?.perMinute ?? defaults.deliveryRates?.bicycle?.perMinute ?? 0.5), minimumFee: Number(meta.deliveryRates?.bicycle?.minimumFee ?? defaults.deliveryRates?.bicycle?.minimumFee ?? 12) },
    },
    deliveryCharges: {
      weightFees: { ...DEFAULT_DELIVERY_CHARGES.weightFees, ...(meta.deliveryCharges?.weightFees || defaults.deliveryCharges?.weightFees || {}) },
      sizeFees: { ...DEFAULT_DELIVERY_CHARGES.sizeFees, ...(meta.deliveryCharges?.sizeFees || defaults.deliveryCharges?.sizeFees || {}) },
      additionalStopFee: Number(meta.deliveryCharges?.additionalStopFee ?? defaults.deliveryCharges?.additionalStopFee ?? DEFAULT_DELIVERY_CHARGES.additionalStopFee),
      remoteAreaSurcharge: Number(meta.deliveryCharges?.remoteAreaSurcharge ?? defaults.deliveryCharges?.remoteAreaSurcharge ?? DEFAULT_DELIVERY_CHARGES.remoteAreaSurcharge),
      specialHandlingFee: Number(meta.deliveryCharges?.specialHandlingFee ?? defaults.deliveryCharges?.specialHandlingFee ?? DEFAULT_DELIVERY_CHARGES.specialHandlingFee),
    },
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
  const [placeForm, setPlaceForm] = useState({ name: "", category: "landmark", lat: "", lng: "", aliases: "", source: "", sourceUrl: "", verificationStatus: "pending", active: true, photo: null, wardId: "", scope: "local" });
  const [importPreview, setImportPreview] = useState(null);
  const [aliasForm, setAliasForm] = useState({ placeId: "", alias: "" });
  const [configEdits, setConfigEdits] = useState({});
  const [fixedEdits, setFixedEdits] = useState({});
  const [suspendReason, setSuspendReason] = useState({});
  const [routeSearch, setRouteSearch] = useState("");
  const [routeFilter, setRouteFilter] = useState("all");
  const [showRouteForm, setShowRouteForm] = useState(false);
  const [routeForm, setRouteForm] = useState({
    id: "", name: "", originName: "Chama Boma", originLat: VERIFIED_AREA.lat, originLng: VERIFIED_AREA.lng,
    originPlaceId: "", destinationPlaceId: "",
    destinationName: "", destinationLat: "", destinationLng: "",
    routeCategory: "inter_town", pricingConfigId: PRICING_CONFIG_IDS.local, active: true,
    verifiedDistanceKm: "", verifiedDurationMinutes: "", verificationStatus: "unverified", verifiedNote: "",
  });
  const [selectedRouteId, setSelectedRouteId] = useState("");
  const [routePanel, setRoutePanel] = useState(""); // "map" | "bookings" | "errors" | ""
  const [mapCaptureTarget, setMapCaptureTarget] = useState(null); // "origin" | "destination" | "place" | null

  const areas = useFirestoreCollection("service_areas", [], { limitTo: 100 });
  const places = useFirestoreCollection("places", [], { limitTo: 100 });
  const landmarks = useFirestoreCollection("landmarks", [], { limitTo: 100 });
  const placeAliases = useFirestoreCollection("place_aliases", [], { limitTo: 100 });
  const routes = useFirestoreCollection("routes", [], { limitTo: 100 });
  const routeStatus = useFirestoreCollection("route_status", [], { limitTo: 100 });
  const pricingRules = useFirestoreCollection("pricing_rules", [], { limitTo: 100 });
  const fixedFares = useFirestoreCollection("fixed_route_fares", [], { limitTo: 100 });
  const errorLogs = useFirestoreCollection("route_error_logs", [], { limitTo: 100 });
  const bookings = useFirestoreCollection("bookings", [], { limitTo: 100 });
  const deliveries = useFirestoreCollection("deliveries", [], { limitTo: 100 });

  const dataError = [areas, places, landmarks, placeAliases, routes, routeStatus, pricingRules, fixedFares, errorLogs].map((r) => r.error).find(Boolean) || "";
  const dataLoading = [areas, places, landmarks, placeAliases, routes, routeStatus, pricingRules, fixedFares, errorLogs].some((r) => r.loading);
  const retryData = () => [areas, places, landmarks, placeAliases, routes, routeStatus, pricingRules, fixedFares, errorLogs].forEach((r) => r.retry());

  const storedArea = areas.rows.find((a) => a.id === VERIFIED_AREA.id || a.scope === "town_centre") || VERIFIED_AREA;
  const localArea = configEdits.__area || storedArea;
  const localPlaces = places.rows.filter((p) => p.scope === "local");
  const destPlaces = places.rows.filter((p) => p.scope === "inter_town");
  // Administrative wards (never passenger destinations) and district villages,
  // settlements and landmarks, seeded from the Chama District directory.
  const wardRows = places.rows.filter((p) => p.scope === "administrative");
  const districtRows = places.rows.filter((p) => p.scope === "district");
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
    if (!confirm("Populate the verified Chama Boma Town Centre, landmarks, aliases, the Chama District wards and settlements, the inter-town routes and the pricing configs in the CMT location directory? Existing verified records are updated, not deleted; no road distances or fares are invented.")) return;
    setBusy("seed"); setErr(""); setMsg("");
    try {
      const result = await seedVerifiedDirectory(db, user.uid);
      setMsg(`Verified directory ready: ${result.places} places (including ${result.wards} administrative wards and ${result.settlements} district settlements), ${result.routes} inter-town routes. Use "Calculate road route" to record real distances and travel times.`);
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
        await logRouteError(db, { routeId: route.id, direction, message, failure: result.failure }).catch(() => {});
        await setDoc(doc(db, "route_status", route.id), {
          routeId: route.id,
          lastError: {
            direction, message, at: serverTimestamp(),
            code: result.failure?.code || "", provider: result.failure?.provider || "",
            detail: String(result.failure?.detail || "").slice(0, 300),
          },
          updatedAt: serverTimestamp(),
        }, { merge: true });
        setErr(`No road route could be calculated for ${route.name} (${direction}). The error has been logged for review. No distance or fare was estimated.`);
      } else {
        await setDoc(doc(db, "routes", route.id), {
          distanceKm: result.distanceKm,
          distanceMetres: result.distanceMetres ?? null,
          durationMinutes: result.durationMinutes,
          routeSource: result.source,
          provider: result.provider || null,
          profile: result.profile || null,
          distanceSource: "automatic",
          points: result.points || [],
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
        await archiveRouteCalculation(route, direction, result);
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
      wardId: place.wardId || "", scope: place.scope || "local",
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
      const ward = wardRows.find((w) => w.id === placeForm.wardId) || null;
      const payload = {
        name: placeForm.name.trim(), category: placeForm.category,
        scope: placeForm.scope || "local",
        areaId: (placeForm.scope || "local") === "local" ? VERIFIED_AREA.id : null,
        lat, lng, active: placeForm.active, verificationStatus: placeForm.verificationStatus,
        source: placeForm.source.trim(), sourceUrl: placeForm.sourceUrl.trim(),
        verifiedBy: placeForm.verificationStatus === "verified" ? user.uid : "",
        verifiedAt: placeForm.verificationStatus === "verified" ? serverTimestamp() : null,
        localNames: aliases,
        // The administrator owns this pin from now on: their saved coordinates
        // and edits are never overwritten by the read-time baseline.
        pinConfirmedByOwner: true,
        ...(ward ? { wardId: ward.id, constituencyId: ward.constituencyId, constituencyName: ward.constituencyName } : { wardId: null }),
        ...(photo.url ? { photoUrl: photo.url, photoPublicId: photo.publicId } : {}),
        updatedAt: serverTimestamp(), updatedBy: user.uid,
      };
      await setDoc(doc(db, "places", id), payload, { merge: true });
      await setDoc(doc(db, "landmarks", `landmark-${id}`), { ...payload, placeId: id }, { merge: true });
      for (const alias of aliases) {
        const exists = placeAliases.rows.some((a) => a.placeId === id && a.alias.toLowerCase() === alias.toLowerCase());
        if (exists) continue;
        await addDoc(collection(db, "place_aliases"), {
          placeId: id, alias, normalizedAlias: alias.toLowerCase(), scope: payload.scope || "local", active: true,
          source: payload.source, createdAt: serverTimestamp(),
        });
      }
      await audit(placeForm.id ? "place.updated" : "place.created", "places", id, { name: payload.name, verificationStatus: payload.verificationStatus, wardId: payload.wardId || null });
      clearDirectoryCache();
      setMsg(`${payload.name} saved to places and landmarks. Add or manage aliases in the Aliases tab.`);
      setPlaceForm({ name: "", category: "landmark", lat: "", lng: "", aliases: "", source: "", sourceUrl: "", verificationStatus: "pending", active: true, photo: null, wardId: "", scope: "local" });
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

  /* ---- Wards, settlements and directory import/export ---- */

  const setWardPatch = async (wardRow, patch, action) => {
    try {
      await updateDoc(doc(db, "places", wardRow.id), { ...patch, updatedAt: serverTimestamp(), updatedBy: user.uid });
      await audit(action, "places", wardRow.id, patch);
      clearDirectoryCache();
      setMsg(`${wardRow.name} updated.`);
    } catch (e) { setErr(userMessage(e)); }
  };

  const seedWardsAndSettlements = async () => {
    if (!confirm(`Register ${CHAMA_WARDS.length} administrative wards, ${CHAMA_SETTLEMENTS.length} settlements and ${CHAMA_DISTRICT_LANDMARKS.length} district landmarks from the verified Chama District directory? Existing records are never overwritten wholesale; administrator-confirmed pins and edits always win.`)) return;
    setBusy("seedwards"); setErr(""); setMsg("");
    try {
      const result = await seedVerifiedDirectory(db, user.uid);
      setMsg(`Chama District directory registered: ${result.wards} wards, ${result.settlements} settlements (${result.places} places, ${result.routes} routes in total). Unverified candidates carry no coordinates until you capture their pins.`);
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(""); }
  };

  const exportLocations = () => {
    try {
      const csv = locationsToCsv([...places.rows, ...landmarks.rows]);
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
      const a = document.createElement("a");
      a.href = url; a.download = `cmt-locations-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
      URL.revokeObjectURL(url);
      setMsg(`Exported ${places.rows.length} location records as CSV.`);
    } catch (e) { setErr(userMessage(e)); }
  };

  const previewImport = async (file) => {
    setErr(""); setMsg(""); setImportPreview(null);
    try {
      const text = await file.text();
      const result = parseLocationsCsv(text, { wards: wardRows.length ? wardRows : CHAMA_WARDS });
      if (result.errors.length) {
        setErr(`The file has ${result.errors.length} problem(s): ${result.errors.slice(0, 6).join(" ")}${result.errors.length > 6 ? "…" : ""}`);
        if (!result.rows.length) return;
      }
      setImportPreview({ rows: result.rows, fileName: file.name });
    } catch (e) { setErr(userMessage(e)); }
  };

  const confirmImport = async () => {
    if (!importPreview?.rows?.length) return;
    setBusy("import"); setErr(""); setMsg("");
    try {
      const stamp = { createdAt: serverTimestamp(), updatedAt: serverTimestamp(), updatedBy: user.uid, importedBy: user.uid };
      for (const row of importPreview.rows) {
        const payload = { ...row, ...stamp, source: row.source || "Imported by an administrator" };
        await setDoc(doc(db, "places", row.id), payload, { merge: true });
        if (row.scope !== "administrative" && row.category !== "ward") {
          await setDoc(doc(db, "landmarks", `landmark-${row.id}`), { ...payload, id: `landmark-${row.id}`, placeId: row.id }, { merge: true });
        }
      }
      await audit("locations.imported", "places", importPreview.fileName, { rows: importPreview.rows.length, file: importPreview.fileName });
      clearDirectoryCache();
      setMsg(`Imported ${importPreview.rows.length} location record(s) from ${importPreview.fileName}. Unverified rows stay out of passenger search until approved.`);
      setImportPreview(null);
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(""); }
  };

  const archiveRouteCalculation = async (route, direction, result) => {
    await addDoc(collection(db, "route_calculations"), {
      routeId: route.id, routeName: route.name, direction,
      origin: route.origin, destination: route.destination,
      distanceKm: result.distanceKm, distanceMetres: result.distanceMetres ?? null,
      durationMinutes: result.durationMinutes, routeSource: result.source,
      provider: result.provider || null, profile: result.profile || null,
      distanceSource: "automatic", verificationStatus: route.verificationStatus || "unverified",
      pointCount: Array.isArray(result.points) ? result.points.length : 0,
      calculatedAt: serverTimestamp(), calculatedBy: user.uid,
    }).catch(() => {});
  };

  const filteredRoutes = useMemo(() => {
    const q = routeSearch.trim().toLowerCase();
    return activeRoutes.filter((r) => {
      if (q && ![r.id, r.name, r.origin?.name, r.destination?.name, r.routeCategory, r.pricingConfigId]
        .filter(Boolean).some((v) => String(v).toLowerCase().includes(q))) return false;
      const category = r.routeCategory || (r.pricingConfigId === PRICING_CONFIG_IDS.delivery ? "delivery" : "inter_town");
      if (routeFilter === "local_chama_boma") return category === "local";
      if (routeFilter === "inter_town") return category === "inter_town";
      if (routeFilter === "motorcycle") return category === "motorcycle";
      if (routeFilter === "bicycle") return category === "bicycle";
      if (routeFilter === "delivery") return category === "delivery";
      if (routeFilter === "unverified") return r.verificationStatus !== "approved";
      if (routeFilter === "failed") {
        const status = routeStatus.rows.find((st) => st.routeId === r.id);
        return Boolean(status?.lastError) || errorLogs.rows.some((e) => e.routeId === r.id && !e.resolved);
      }
      return true;
    });
  }, [activeRoutes, routeSearch, routeFilter, routeStatus.rows, errorLogs.rows]);

  const selectedRoute = activeRoutes.find((r) => r.id === selectedRouteId) || null;
  const routeBookings = selectedRoute
    ? bookings.rows.filter((b) => b.routeId === selectedRoute.id)
    : [];
  const routeDeliveries = selectedRoute
    ? deliveries.rows.filter((d) => d.routeId === selectedRoute.id)
    : [];
  const routeErrors = selectedRoute
    ? errorLogs.rows.filter((e) => e.routeId === selectedRoute.id)
    : [];

  const fareSummary = (routeId, type) => {
    const rows = fixedFares.rows.filter((f) => f.routeId === routeId && f.active !== false && Number(f.amount) > 0);
    const matches = type === "delivery"
      ? rows.filter((f) => f.category === "delivery")
      : rows.filter((f) => f.category !== "delivery");
    if (!matches.length) return "Metered";
    return matches.map((f) => `${f.category}: ${fmtZMW(f.amount)}`).join(", ");
  };

  const routeDistanceSource = (route) => route.distanceSource
    || (Number(route.verifiedDistanceKm) > 0 ? "admin_verified" : (Number.isFinite(Number(route.distanceKm)) ? "automatic" : null));
  const routeVerificationLabel = (route) => (route.verificationStatus === "approved" ? "Approved"
    : route.verificationStatus === "pending" ? "Pending verification" : "Unverified");

  const verifyRouteDistance = async (route) => {
    setBusy(route.id); setErr(""); setMsg("");
    try {
      await setDoc(doc(db, "routes", route.id), {
        verificationStatus: "approved", distanceSource: "admin_verified",
        verifiedBy: user.uid, verifiedAt: serverTimestamp(), updatedAt: serverTimestamp(), updatedBy: user.uid,
      }, { merge: true });
      await audit("route.distance_verified", "routes", route.id, { verifiedDistanceKm: route.verifiedDistanceKm });
      clearDirectoryCache();
      setMsg(`${route.name}: verified distance ${Number(route.verifiedDistanceKm).toFixed(2)} km approved for passenger use.`);
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(""); }
  };

  const selectRoutePlace = (side, placeId) => {
    const place = places.rows.find((pl) => pl.id === placeId);
    if (!place) return;
    if (side === "origin") setRouteForm((prev) => ({ ...prev, originPlaceId: place.id, originName: place.name, originLat: place.lat, originLng: place.lng }));
    else setRouteForm((prev) => ({ ...prev, destinationPlaceId: place.id, destinationName: place.name, destinationLat: place.lat, destinationLng: place.lng }));
  };

  const openEditRoute = (route) => {
    setRouteForm({
      id: route.id,
      name: route.name || "",
      originName: route.origin?.name || "",
      originLat: route.origin?.lat ?? "",
      originLng: route.origin?.lng ?? "",
      destinationName: route.destination?.name || "",
      destinationLat: route.destination?.lat ?? "",
      destinationLng: route.destination?.lng ?? "",
      routeCategory: route.routeCategory || "inter_town",
      pricingConfigId: route.pricingConfigId || PRICING_CONFIG_IDS.local,
      active: route.active !== false,
      originPlaceId: route.originPlaceId || "",
      destinationPlaceId: route.destinationPlaceId || "",
      verifiedDistanceKm: route.verifiedDistanceKm ?? "",
      verifiedDurationMinutes: route.verifiedDurationMinutes ?? "",
      verificationStatus: route.verificationStatus || "unverified",
      verifiedNote: route.verifiedNote || "",
    });
    setShowRouteForm(true);
    setMapCaptureTarget(null);
    setErr(""); setMsg("");
  };

  const saveRoute = async () => {
    setErr(""); setMsg("");
    const oLat = Number(routeForm.originLat), oLng = Number(routeForm.originLng);
    const dLat = Number(routeForm.destinationLat), dLng = Number(routeForm.destinationLng);
    if (!routeForm.originName.trim() || !routeForm.destinationName.trim()) {
      return setErr("Enter both origin and destination names.");
    }
    if (![oLat, oLng, dLat, dLng].every(Number.isFinite)) {
      return setErr("Enter valid latitude and longitude for both origin and destination (or click on the map to capture them).");
    }
    setBusy("saveRoute");
    try {
      const id = routeForm.id.trim() || `route-${routeForm.originName.trim().toLowerCase().replaceAll(/\s+/g, "-")}-${routeForm.destinationName.trim().toLowerCase().replaceAll(/\s+/g, "-")}`;
      const name = routeForm.name.trim() || `${routeForm.originName.trim()} ↔ ${routeForm.destinationName.trim()}`;
      const verifiedKm = routeForm.verifiedDistanceKm === "" || routeForm.verifiedDistanceKm == null ? null : Number(routeForm.verifiedDistanceKm);
      if (verifiedKm != null && (!Number.isFinite(verifiedKm) || verifiedKm <= 0)) {
        throw new Error("Enter a positive field-verified distance in kilometres, or leave it blank.");
      }
      const verifiedMins = routeForm.verifiedDurationMinutes === "" || routeForm.verifiedDurationMinutes == null ? null : Number(routeForm.verifiedDurationMinutes);
      if (verifiedMins != null && (!Number.isFinite(verifiedMins) || verifiedMins <= 0)) {
        throw new Error("Enter a positive verified journey time in minutes, or leave it blank.");
      }
      if (routeForm.verificationStatus === "approved" && !verifiedKm) {
        throw new Error("An approved route needs a verified distance. Enter the measured kilometres first.");
      }
      const payload = {
        id,
        name,
        origin: { name: routeForm.originName.trim(), lat: oLat, lng: oLng },
        destination: { name: routeForm.destinationName.trim(), lat: dLat, lng: dLng },
        originPlaceId: routeForm.originPlaceId || null,
        destinationPlaceId: routeForm.destinationPlaceId || null,
        routeCategory: routeForm.routeCategory,
        pricingConfigId: routeForm.pricingConfigId,
        bidirectional: true,
        active: routeForm.active,
        verifiedDistanceKm: verifiedKm,
        verifiedDurationMinutes: verifiedMins,
        verificationStatus: routeForm.verificationStatus,
        verifiedNote: routeForm.verifiedNote?.trim() || "",
        distanceSource: verifiedKm ? "admin_verified" : null,
        verifiedBy: routeForm.verificationStatus === "approved" ? user.uid : "",
        verifiedAt: routeForm.verificationStatus === "approved" ? serverTimestamp() : null,
        updatedAt: serverTimestamp(),
        updatedBy: user.uid,
        ...(routeForm.id ? {} : { createdAt: serverTimestamp(), distanceKm: null, durationMinutes: null, routeSource: null }),
      };
      await setDoc(doc(db, "routes", id), payload, { merge: true });
      await setDoc(doc(db, "route_status", id), {
        routeId: id, active: routeForm.active, status: routeForm.active ? "active" : "suspended",
        updatedAt: serverTimestamp(), updatedBy: user.uid,
      }, { merge: true });
      await audit(routeForm.id ? "route.updated" : "route.created", "routes", id, { name, origin: payload.origin.name, destination: payload.destination.name });
      clearDirectoryCache();
      setMsg(`${name} saved.`);
      setShowRouteForm(false);
      setMapCaptureTarget(null);
      setRouteForm({
        id: "", name: "", originName: "Chama Boma", originLat: VERIFIED_AREA.lat, originLng: VERIFIED_AREA.lng,
        originPlaceId: "", destinationPlaceId: "",
        destinationName: "", destinationLat: "", destinationLng: "",
        routeCategory: "inter_town", pricingConfigId: PRICING_CONFIG_IDS.local, active: true,
        verifiedDistanceKm: "", verifiedDurationMinutes: "", verificationStatus: "unverified", verifiedNote: "",
      });
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(""); }
  };

  return <div className="page">
    <div className="row-between"><div><h1><MapPin size={25} /> Locations &amp; routes</h1><p className="muted">Chama Boma Town Centre · Chama District wards and settlements · Chama Boma ↔ Matumbo, Lundazi, Makeni, Kalinku</p></div><button className="btn secondary sm" onClick={initializeDirectory} disabled={!!busy}>{busy === "seed" ? <Spinner /> : <RefreshCw size={14} />} Initialize verified directory</button></div>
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
              {Number(route.verifiedDistanceKm) > 0 && <p className="muted">Administrator-verified distance: {Number(route.verifiedDistanceKm).toFixed(2)} km · {routeVerificationLabel(route)}{route.verifiedNote ? ` · ${route.verifiedNote}` : ""}</p>}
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

    {tab === "routes" && <>
      <div className="card">
        <div className="row-between">
          <h2><RouteIcon size={18} /> Routes &amp; Fare Management ({filteredRoutes.length})</h2>
          <div className="row">
            <label style={{ display: "flex", alignItems: "center", gap: 6, margin: 0 }}>
              <Search size={14} />
              <input placeholder="Search routes…" value={routeSearch} onChange={(e) => setRouteSearch(e.target.value)} style={{ maxWidth: 220 }} />
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 6, margin: 0 }}>Show
              <select value={routeFilter} onChange={(e) => setRouteFilter(e.target.value)} style={{ maxWidth: 210 }}>
                <option value="all">All routes</option>
                <option value="local_chama_boma">Chama Boma local routes</option>
                <option value="inter_town">Inter-town routes</option>
                <option value="motorcycle">Motorcycle routes</option>
                <option value="bicycle">Bicycle routes</option>
                <option value="delivery">Delivery routes</option>
                <option value="unverified">Unverified routes</option>
                <option value="failed">Failed route calculations</option>
              </select>
            </label>
            <button className="btn primary sm" onClick={() => {
              setRouteForm({
                id: "", name: "", originName: "Chama Boma", originLat: VERIFIED_AREA.lat, originLng: VERIFIED_AREA.lng,
                originPlaceId: "", destinationPlaceId: "",
                destinationName: "", destinationLat: "", destinationLng: "",
                routeCategory: "inter_town", pricingConfigId: PRICING_CONFIG_IDS.local, active: true,
                verifiedDistanceKm: "", verifiedDurationMinutes: "", verificationStatus: "unverified", verifiedNote: "",
              });
              setShowRouteForm((v) => !v);
              setMapCaptureTarget(null);
            }}><Plus size={14} /> Add route</button>
          </div>
        </div>
        <p className="muted">Every configured route is listed here, with or without bookings. Distances are either calculated automatically from the road network or verified by an administrator from a real measurement — the source and verification status are shown on every row. Search for origin and destination places, or pick them on the map; no manual latitude/longitude entry is needed. When automatic routing cannot reach a rural road, enter its field-verified distance in kilometres and save it as pending or approved.</p>

        {showRouteForm && <div className="route-admin-card" style={{ marginBottom: 16 }}>
          <h3>{routeForm.id ? `Edit route: ${routeForm.id}` : "Add new route"}</h3>
          <div className="form">
            <div className="row">
              <label style={{ flex: "1 1 180px" }}>Route ID (auto if blank)<input value={routeForm.id} onChange={(e) => setRouteForm({ ...routeForm, id: e.target.value })} placeholder="e.g. chama-makeni" /></label>
              <label style={{ flex: "1 1 220px" }}>Display name<input value={routeForm.name} onChange={(e) => setRouteForm({ ...routeForm, name: e.target.value })} placeholder="e.g. Chama Boma ↔ Makeni" /></label>
              <label style={{ flex: "1 1 150px" }}>Category<select value={routeForm.routeCategory} onChange={(e) => setRouteForm({ ...routeForm, routeCategory: e.target.value })}>
                <option value="inter_town">Inter-town</option>
                <option value="local">Chama Boma local</option>
                <option value="motorcycle">Motorcycle</option>
                <option value="bicycle">Bicycle</option>
                <option value="delivery">Delivery</option>
              </select></label>
              <label style={{ flex: "1 1 160px" }}>Pricing config<select value={routeForm.pricingConfigId} onChange={(e) => setRouteForm({ ...routeForm, pricingConfigId: e.target.value })}>
                {Object.keys(PRICING_CONFIG_DEFAULTS).map((cid) => <option key={cid} value={cid}>{cid}</option>)}
              </select></label>
            </div>
            <div className="row">
              <label style={{ flex: "1 1 220px" }}>Origin place (directory search)<select value={routeForm.originPlaceId || ""} onChange={(e) => selectRoutePlace("origin", e.target.value)}><option value="">Choose origin place…</option>{places.rows.map((pl) => <option key={`o-${pl.id}`} value={pl.id}>{pl.name} ({pl.scope})</option>)}</select></label>
              <label style={{ flex: "1 1 220px" }}>Destination place (directory search)<select value={routeForm.destinationPlaceId || ""} onChange={(e) => selectRoutePlace("destination", e.target.value)}><option value="">Choose destination place…</option>{places.rows.map((pl) => <option key={`d-${pl.id}`} value={pl.id}>{pl.name} ({pl.scope})</option>)}</select></label>
            </div>
            <div className="row">
              <label style={{ flex: "1 1 180px" }}>Origin name<input value={routeForm.originName} onChange={(e) => setRouteForm({ ...routeForm, originName: e.target.value })} /></label>
              <label style={{ flex: "1 1 120px" }}>Origin lat<input readOnly value={routeForm.originLat} /></label>
              <label style={{ flex: "1 1 120px" }}>Origin lng<input readOnly value={routeForm.originLng} /></label>
              <button type="button" className={mapCaptureTarget === "origin" ? "btn secondary sm" : "btn ghost sm"} onClick={() => setMapCaptureTarget(mapCaptureTarget === "origin" ? null : "origin")}><MapPin size={14} /> {mapCaptureTarget === "origin" ? "Click map for origin…" : "Pick on map"}</button>
            </div>
            <div className="row">
              <label style={{ flex: "1 1 180px" }}>Destination name<input value={routeForm.destinationName} onChange={(e) => setRouteForm({ ...routeForm, destinationName: e.target.value })} /></label>
              <label style={{ flex: "1 1 120px" }}>Dest. lat<input readOnly value={routeForm.destinationLat} placeholder="Pick on map" /></label>
              <label style={{ flex: "1 1 120px" }}>Dest. lng<input readOnly value={routeForm.destinationLng} placeholder="Pick on map" /></label>
              <button type="button" className={mapCaptureTarget === "destination" ? "btn secondary sm" : "btn ghost sm"} onClick={() => setMapCaptureTarget(mapCaptureTarget === "destination" ? null : "destination")}><MapPin size={14} /> {mapCaptureTarget === "destination" ? "Click map for dest…" : "Pick on map"}</button>
            </div>
            <div className="row">
              <label style={{ flex: "1 1 180px" }}>Field-verified distance (km)<input type="number" min="0" step="0.01" placeholder="Only a measured road distance" value={routeForm.verifiedDistanceKm} onChange={(e) => setRouteForm({ ...routeForm, verifiedDistanceKm: e.target.value })} /></label>
              <label style={{ flex: "1 1 160px" }}>Verified time (min, optional)<input type="number" min="0" step="1" value={routeForm.verifiedDurationMinutes} onChange={(e) => setRouteForm({ ...routeForm, verifiedDurationMinutes: e.target.value })} /></label>
              <label style={{ flex: "1 1 170px" }}>Verification status<select value={routeForm.verificationStatus} onChange={(e) => setRouteForm({ ...routeForm, verificationStatus: e.target.value })}><option value="unverified">Unverified</option><option value="pending">Pending verification</option><option value="approved">Approved</option></select></label>
              <label style={{ flex: "1 1 220px" }}>How it was measured<input placeholder="e.g. Odometer, Chama → Matumbo main road" value={routeForm.verifiedNote} onChange={(e) => setRouteForm({ ...routeForm, verifiedNote: e.target.value })} /></label>
            </div>
            <p className="muted">Pending distances are shown to administrators only. Passengers are quoted from a verified distance only after it is approved — unverified estimates are never presented as confirmed route distances. Saving a route also draws its calculated line on the map where the road network provides geometry.</p>
            {mapCaptureTarget && <div style={{ margin: "8px 0" }}>
              <p className="muted">Click anywhere on the map to set the <b>{mapCaptureTarget}</b> coordinates.</p>
              <MapView
                height={260}
                center={{ lat: VERIFIED_AREA.lat, lng: VERIFIED_AREA.lng }}
                markers={[
                  ...(Number.isFinite(Number(routeForm.originLat)) && Number.isFinite(Number(routeForm.originLng)) ? [{ lat: Number(routeForm.originLat), lng: Number(routeForm.originLng), label: routeForm.originName || "Origin" }] : []),
                  ...(Number.isFinite(Number(routeForm.destinationLat)) && Number.isFinite(Number(routeForm.destinationLng)) ? [{ lat: Number(routeForm.destinationLat), lng: Number(routeForm.destinationLng), label: routeForm.destinationName || "Destination" }] : []),
                ]}
                onMapClick={({ lat, lng }) => {
                  const rLat = Number(lat.toFixed(6)), rLng = Number(lng.toFixed(6));
                  if (mapCaptureTarget === "origin") setRouteForm((prev) => ({ ...prev, originLat: rLat, originLng: rLng }));
                  if (mapCaptureTarget === "destination") setRouteForm((prev) => ({ ...prev, destinationLat: rLat, destinationLng: rLng }));
                  setMapCaptureTarget(null);
                }}
              />
            </div>}
            <div className="row">
              <label className="check"><input type="checkbox" checked={routeForm.active} onChange={(e) => setRouteForm({ ...routeForm, active: e.target.checked })} /> Active route</label>
              <button className="btn primary sm" onClick={saveRoute} disabled={busy === "saveRoute"}>{busy === "saveRoute" ? <Spinner /> : "Save route & audit"}</button>
              <button className="btn ghost sm" onClick={() => { setShowRouteForm(false); setMapCaptureTarget(null); }}>Cancel</button>
            </div>
          </div>
        </div>}

        {filteredRoutes.length === 0 ? <Empty title="No matching routes" hint="Initialize the verified directory or add a route above." /> :
          <DataTable minWidth={1080}><table><thead><tr>
            <th>Route ID</th><th>Origin</th><th>Destination</th><th>Route category</th>
            <th>Distance (km)</th><th>Distance source</th><th>Verification status</th>
            <th>Passenger fare</th><th>Delivery fare</th><th>Active status</th><th>Last updated</th><th>Actions</th>
          </tr></thead><tbody>
            {filteredRoutes.map((route) => {
              const status = statusOf(route.id);
              const suspended = status ? status.active === false || status.status === "suspended" : route.active === false;
              const errCount = errorLogs.rows.filter((e) => e.routeId === route.id && !e.resolved).length;
              return <tr key={route.id}>
                <td><code>{route.id}</code></td>
                <td>{route.origin?.name || "—"}</td>
                <td>{route.destination?.name || "—"}</td>
                <td>{route.routeCategory || "inter_town"}</td>
                <td>{Number(route.verifiedDistanceKm) > 0 ? `${Number(route.verifiedDistanceKm).toFixed(2)} km` : (Number.isFinite(Number(route.distanceKm)) ? `${Number(route.distanceKm).toFixed(2)} km` : "—")}{Number.isFinite(Number(route.durationMinutes)) && <small> · ~{Math.round(route.durationMinutes)} min</small>}</td>
                <td>{routeDistanceSource(route) === "admin_verified" ? "Administrator-verified" : routeDistanceSource(route) === "automatic" ? "Automatically calculated" : "—"}</td>
                <td><Badge tone={route.verificationStatus === "approved" ? "success" : route.verificationStatus === "pending" ? "info" : "warn"}>{routeVerificationLabel(route)}</Badge></td>
                <td>{fareSummary(route.id, "passenger")}</td>
                <td>{fareSummary(route.id, "delivery")}</td>
                <td><Badge tone={suspended ? "danger" : "success"}>{suspended ? "suspended" : "active"}</Badge></td>
                <td>{route.updatedAt ? fmtDate(route.updatedAt) : (route.calculatedAt ? fmtDate(route.calculatedAt) : "—")}</td>
                <td><div className="row" style={{ flexWrap: "wrap", gap: 4 }}>
                  <button className="btn ghost sm" onClick={() => openEditRoute(route)} title="Edit route"><Edit2 size={13} /> Edit</button>
                  {route.verificationStatus === "pending" && Number(route.verifiedDistanceKm) > 0 && <button className="btn secondary sm" disabled={!!busy} onClick={() => verifyRouteDistance(route)}>Verify distance</button>}
                  {suspended
                    ? <button className="btn primary sm" disabled={!!busy} onClick={() => toggleRoute(route, "active")}>Activate</button>
                    : <button className="btn danger-ghost sm" disabled={!!busy} onClick={() => toggleRoute(route, "suspended")}>Suspend</button>}
                  <button className="btn ghost sm" onClick={() => setTab("pricing")}>Fares</button>
                  <button className="btn ghost sm" onClick={() => { setSelectedRouteId(route.id); setRoutePanel("map"); }}><MapIcon size={13} /> Map</button>
                  <button className="btn ghost sm" onClick={() => { setSelectedRouteId(route.id); setRoutePanel("bookings"); }}><Eye size={13} /> Bookings</button>
                  <button className="btn ghost sm" onClick={() => { setSelectedRouteId(route.id); setRoutePanel("errors"); }}>Errors{errCount ? ` (${errCount})` : ""}</button>
                </div></td>
              </tr>;
            })}
          </tbody></table></DataTable>}
      </div>

      {selectedRoute && routePanel === "map" && <div className="card">
        <div className="row-between"><h3>Map preview: {selectedRoute.name}</h3><button className="btn ghost sm" onClick={() => setRoutePanel("")}>Close</button></div>
        <p className="muted">
          Distance source: <b>{routeDistanceSource(selectedRoute) === "admin_verified" ? "Administrator-verified" : routeDistanceSource(selectedRoute) === "automatic" ? "Automatically calculated" : "None recorded yet"}</b> ·
          Verification: <b>{routeVerificationLabel(selectedRoute)}</b> · Active: <b>{selectedRoute.active === false ? "No" : "Yes"}</b><br />
          {Number(selectedRoute.verifiedDistanceKm) > 0 && <>Verified distance: <b>{Number(selectedRoute.verifiedDistanceKm).toFixed(2)} km</b>{selectedRoute.verifiedNote ? ` (${selectedRoute.verifiedNote})` : ""} · </>}
          {Number.isFinite(Number(selectedRoute.distanceKm)) && <>Calculated road distance: <b>{Number(selectedRoute.distanceKm).toFixed(2)} km</b> · ~{Math.round(selectedRoute.durationMinutes)} min · {selectedRoute.routeSource || "—"} · {selectedRoute.calculatedAt ? fmtDate(selectedRoute.calculatedAt) : ""} · </>}
          Passenger fare: {fareSummary(selectedRoute.id, "passenger")} · Delivery fare: {fareSummary(selectedRoute.id, "delivery")}
        </p>
        <p className="muted">{Array.isArray(selectedRoute.points) && selectedRoute.points.length > 1 ? "Saved route geometry is drawn on the map. The line follows the road network; it is never drawn straight between the pins." : "No saved route geometry for this route yet — calculate the road route from the Service area tab to draw the road line where the network provides it."}</p>
        <MapView
          height={320}
          center={selectedRoute.origin ? { lat: Number(selectedRoute.origin.lat), lng: Number(selectedRoute.origin.lng) } : { lat: VERIFIED_AREA.lat, lng: VERIFIED_AREA.lng }}
          route={Array.isArray(selectedRoute.points) && selectedRoute.points.length > 1 ? selectedRoute.points : null}
          markers={[
            ...(selectedRoute.origin ? [{ lat: Number(selectedRoute.origin.lat), lng: Number(selectedRoute.origin.lng), label: selectedRoute.origin.name }] : []),
            ...(selectedRoute.destination ? [{ lat: Number(selectedRoute.destination.lat), lng: Number(selectedRoute.destination.lng), label: selectedRoute.destination.name }] : []),
          ]}
        />
      </div>}

      {selectedRoute && routePanel === "bookings" && <div className="card">
        <div className="row-between"><h3>Actual booking journeys: {selectedRoute.name}</h3><button className="btn ghost sm" onClick={() => setRoutePanel("")}>Close</button></div>
        <p className="muted">Passenger bookings: {routeBookings.length} · Deliveries: {routeDeliveries.length}</p>
        {routeBookings.length === 0 && routeDeliveries.length === 0 ? <Empty title="No bookings recorded for this route yet" /> :
          <DataTable minWidth={826}><table><thead><tr><th>Type</th><th>ID</th><th>Direction</th><th>Status</th><th>Fare</th><th>Date</th></tr></thead><tbody>
            {routeBookings.map((b) => <tr key={`b-${b.id}`}><td>Booking</td><td><code>{b.id.slice(0, 8)}</code></td><td>{b.routeDirection || "—"}</td><td><Badge tone={statusTone(b.status)}>{b.status || "—"}</Badge></td><td>{b.fare != null ? fmtZMW(b.fare) : "—"}</td><td>{fmtDate(b.createdAt)}</td></tr>)}
            {routeDeliveries.map((d) => <tr key={`d-${d.id}`}><td>Delivery</td><td><code>{d.id.slice(0, 8)}</code></td><td>{d.routeDirection || "—"}</td><td><Badge tone={statusTone(d.status)}>{d.status || "—"}</Badge></td><td>{d.fare != null ? fmtZMW(d.fare) : "—"}</td><td>{fmtDate(d.createdAt)}</td></tr>)}
          </tbody></table></DataTable>}
      </div>}

      {selectedRoute && routePanel === "errors" && <div className="card">
        <div className="row-between"><h3>Route errors: {selectedRoute.name}</h3><button className="btn ghost sm" onClick={() => setRoutePanel("")}>Close</button></div>
        {routeErrors.length === 0 ? <Empty title="No errors logged for this route" /> :
          <DataTable minWidth={590}><table><thead><tr><th>Direction</th><th>Message</th><th>Date</th><th>Status</th></tr></thead><tbody>
            {routeErrors.map((e) => <tr key={e.id}><td>{e.direction || "—"}</td><td className="td-wrap">{e.message}</td><td>{fmtDate(e.createdAt)}</td><td><Badge tone={e.resolved ? "success" : "danger"}>{e.resolved ? "resolved" : "open"}</Badge></td></tr>)}
          </tbody></table></DataTable>}
      </div>}
    </>}

    {tab === "map" && <AdminOperationsMap
      places={places.rows} landmarks={landmarks.rows} routes={routes.rows}
      fixedFares={fixedFares.rows}
      onChanged={() => { retryData(); clearDirectoryCache(); }}
    />}

    {tab === "places" && <>
      <div className="card"><h2>Add or edit a verified Chama Boma place / landmark</h2>
        <p className="muted">Only add coordinates from a real map source (Google Maps or OpenStreetMap). Record the source and verify the landmark before activating it in passenger search.</p>
        <div className="form">
          <div className="row"><label style={{ flex: "1 1 220px" }}>Verified name<input value={placeForm.name} onChange={(e) => setPlaceForm({ ...placeForm, name: e.target.value })} /></label>
            <label style={{ flex: "1 1 160px" }}>Category<select value={placeForm.category} onChange={(e) => setPlaceForm({ ...placeForm, category: e.target.value })}>{LOCATION_CATEGORIES.map((c) => <option key={c} value={c}>{c.replaceAll("_", " ")}</option>)}</select></label>
            <label style={{ flex: "1 1 160px" }}>Scope<select value={placeForm.scope} onChange={(e) => setPlaceForm({ ...placeForm, scope: e.target.value })}>
              <option value="local">Chama Boma local</option>
              <option value="district">Chama District</option>
              <option value="inter_town">Inter-town destination</option>
            </select></label></div>
          <div className="row"><label style={{ flex: "1 1 240px" }}>Ward (optional — assigns the place to a district ward)<select value={placeForm.wardId || ""} onChange={(e) => setPlaceForm({ ...placeForm, wardId: e.target.value })}>
            <option value="">Not assigned to a ward</option>
            {wardRows.map((w) => <option key={w.id} value={w.id}>{w.name} · {w.constituencyName}</option>)}
          </select></label>
            {placeForm.wardId && <p className="muted">Constituency: {wardRows.find((w) => w.id === placeForm.wardId)?.constituencyName || "—"}</p>}</div>
          <div className="row"><label style={{ flex: "1 1 140px" }}>Latitude (from map)<input readOnly value={placeForm.lat} placeholder="Pick on map" /></label>
            <label style={{ flex: "1 1 140px" }}>Longitude (from map)<input readOnly value={placeForm.lng} placeholder="Pick on map" /></label>
            <button type="button" className={mapCaptureTarget === "place" ? "btn secondary sm" : "btn ghost sm"} onClick={() => setMapCaptureTarget(mapCaptureTarget === "place" ? null : "place")}><MapPin size={14} /> {mapCaptureTarget === "place" ? "Click map to capture…" : "Pick on map"}</button></div>
          {mapCaptureTarget === "place" && <div style={{ margin: "8px 0" }}>
            <p className="muted">Click anywhere on the map to capture the place coordinates.</p>
            <MapView
              height={260}
              center={{ lat: Number(placeForm.lat) || VERIFIED_AREA.lat, lng: Number(placeForm.lng) || VERIFIED_AREA.lng }}
              markers={Number.isFinite(Number(placeForm.lat)) && Number.isFinite(Number(placeForm.lng)) && placeForm.lat !== "" && placeForm.lng !== "" ? [{ lat: Number(placeForm.lat), lng: Number(placeForm.lng), label: placeForm.name || "Selected place" }] : []}
              onMapClick={({ lat, lng }) => {
                setPlaceForm((prev) => ({ ...prev, lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) }));
                setMapCaptureTarget(null);
              }}
            />
          </div>}
          <label>Aliases &amp; local place names (comma separated)<input value={placeForm.aliases} onChange={(e) => setPlaceForm({ ...placeForm, aliases: e.target.value })} placeholder="e.g. Hospital, Chama Hospital" /></label>
          <div className="row"><label style={{ flex: "1 1 240px" }}>Source (Google Maps / OSM / field survey)<input value={placeForm.source} onChange={(e) => setPlaceForm({ ...placeForm, source: e.target.value })} /></label>
            <label style={{ flex: "1 1 220px" }}>Source URL (optional)<input value={placeForm.sourceUrl} onChange={(e) => setPlaceForm({ ...placeForm, sourceUrl: e.target.value })} /></label></div>
          <div className="row"><label style={{ flex: "1 1 180px" }}>Verification status<select value={placeForm.verificationStatus} onChange={(e) => setPlaceForm({ ...placeForm, verificationStatus: e.target.value })}>{["pending", "under_review", "verified", "deactivated"].map((s) => <option key={s}>{s}</option>)}</select></label>
            <label className="check"><input type="checkbox" checked={placeForm.active} onChange={(e) => setPlaceForm({ ...placeForm, active: e.target.checked })} /> Active in passenger search</label></div>
          <label>Landmark photo (Cloudinary)<input type="file" accept="image/*" onChange={(e) => setPlaceForm({ ...placeForm, photo: e.target.files[0] })} /></label>
          <div className="row"><button className="btn primary" onClick={savePlace} disabled={busy === "place"}>{busy === "place" ? <Spinner /> : <Plus size={15} />} {placeForm.id ? "Save place & audit" : "Add place & audit"}</button>{placeForm.id && <button className="btn ghost" onClick={() => setPlaceForm({ name: "", category: "landmark", lat: "", lng: "", aliases: "", source: "", sourceUrl: "", verificationStatus: "pending", active: true, photo: null, wardId: "", scope: "local" })}>Cancel edit</button>}</div>
        </div>
      </div>
      <div className="card"><h2>Chama Boma places &amp; verified landmarks ({localPlaces.length})</h2>
        {localPlaces.length === 0 ? <Empty title="No local places yet" hint="Initialize the verified directory or add a landmark above." /> :
          <DataTable minWidth={944}><table><thead><tr><th>Name</th><th>Category</th><th>Coordinates</th><th>Aliases</th><th>Verification / source</th><th>Active</th><th>Actions</th></tr></thead><tbody>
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
          </tbody></table></DataTable>}
        <p className="muted">Landmark records: {landmarks.rows.length} · Places: {places.rows.length}</p>
      </div>
    </>}

    {tab === "wards" && <>
      <div className="card"><h2>Chama District administrative wards ({wardRows.length})</h2>
        <p className="muted">The 24 wards of Chama District from the District Integrated Development Plan (13 in Chama North, 11 in Chama South), registered as administrative records — never as passenger destinations. The National Assembly and council reporting confirm a newly created third constituency, Chama Central; official ward boundaries under it are not yet published, so reassign a ward only from an official delimitation publication.</p>
        <div className="row"><button className="btn secondary sm" onClick={seedWardsAndSettlements} disabled={!!busy}>{busy === "seedwards" ? <Spinner /> : <RefreshCw size={14} />} Register wards &amp; settlements directory</button></div>
        {wardRows.length === 0 ? <Empty title="No wards registered yet" hint="Run “Register wards & settlements directory” to create the 24 ward records." /> :
          <DataTable minWidth={1062}><table><thead><tr><th>Ward</th><th>Constituency</th><th>Area / population</th><th>Places assigned</th><th>Status</th><th>Actions</th></tr></thead><tbody>
            {wardRows.map((w) => {
              const linked = places.rows.filter((p) => p.wardId === w.id && p.scope !== "administrative");
              return <tr key={w.id}>
                <td><b>{w.name}</b>{(w.aliases || []).length > 0 && <small>also: {w.aliases.join(", ")}</small>}</td>
                <td><select value={w.constituencyId || ""} onChange={(e) => setWardPatch(w, { constituencyId: e.target.value, constituencyName: constituencyById(e.target.value)?.name || "" }, "ward.constituency_updated")} aria-label={`Constituency for ${w.name}`}>
                  <option value="">Not assigned</option>
                  {["chama-north", "chama-south", "chama-central"].map((id) => <option key={id} value={id}>{constituencyById(id)?.name || id}</option>)}
                </select></td>
                <td>{w.areaSqKm ? `${w.areaSqKm} km²` : "—"}{w.population ? ` · ${w.population} people` : ""}</td>
                <td>{linked.length ? linked.map((p) => p.name).join(", ") : "—"}</td>
                <td><Badge tone={w.verificationStatus === "verified" ? "success" : "info"}>{w.verificationStatus || "registered"}</Badge><Badge tone={w.active !== false ? "success" : "warn"}>{w.active !== false ? "active" : "off"}</Badge></td>
                <td><div className="row">
                  {w.verificationStatus !== "verified" && <button className="btn secondary sm" onClick={() => setWardPatch(w, { verificationStatus: "verified", verifiedBy: user.uid, verifiedAt: serverTimestamp() }, "ward.verified")}>Verify</button>}
                  <button className="btn ghost sm" onClick={() => setWardPatch(w, { active: w.active === false }, w.active === false ? "ward.activated" : "ward.deactivated")}>{w.active === false ? "Activate" : "Deactivate"}</button>
                </div></td>
              </tr>;
            })}
          </tbody></table></DataTable>}
      </div>
      <div className="card"><h2>Villages, settlements &amp; district landmarks ({districtRows.length})</h2>
        <p className="muted">Verified pins come from public map data with their source recorded. Candidates without coordinates stay out of passenger search until you open them here, edit, and capture the pin on the map — coordinates save automatically when you click the map.</p>
        {districtRows.length === 0 ? <Empty title="No district settlements registered yet" hint="Run “Register wards & settlements directory” above." /> :
          <DataTable minWidth={1180}><table><thead><tr><th>Name</th><th>Category</th><th>Ward</th><th>Coordinates</th><th>Verification / source</th><th>Active</th><th>Actions</th></tr></thead><tbody>
            {districtRows.map((s) => <tr key={s.id}>
              <td><b>{s.name}</b>{(s.localNames || []).length > 0 && <small>also: {s.localNames.join(", ")}</small>}</td>
              <td>{String(s.category || "village").replaceAll("_", " ")}</td>
              <td>{wardRows.find((w) => w.id === s.wardId)?.name || "—"}</td>
              <td>{Number.isFinite(Number(s.lat)) && s.lat != null && Number.isFinite(Number(s.lng)) && s.lng != null ? `${Number(s.lat).toFixed(5)}, ${Number(s.lng).toFixed(5)}` : <Badge tone="warn">pin pending</Badge>}</td>
              <td><Badge tone={s.verificationStatus === "verified" ? "success" : s.verificationStatus === "candidate" ? "warn" : "info"}>{s.verificationStatus || "pending"}</Badge><small>{s.source || "No source recorded"}</small></td>
              <td><Badge tone={s.active !== false ? "success" : "warn"}>{s.active !== false ? "active" : "off"}</Badge></td>
              <td><div className="row">
                <button className="btn ghost sm" onClick={() => editPlace(s)}><Edit2 size={13} /> Edit / pin</button>
                {s.verificationStatus !== "verified" && s.lat != null && Number.isFinite(Number(s.lat)) && s.lng != null && Number.isFinite(Number(s.lng)) && <button className="btn secondary sm" onClick={() => setWardPatch(s, { verificationStatus: "verified", verifiedBy: user.uid, verifiedAt: serverTimestamp() }, "settlement.verified")}>Verify</button>}
                <button className="btn ghost sm" onClick={() => setWardPatch(s, { active: s.active === false }, s.active === false ? "settlement.activated" : "settlement.deactivated")}>{s.active === false ? "Activate" : "Deactivate"}</button>
              </div></td>
            </tr>)}
          </tbody></table></DataTable>}
      </div>
      <div className="card"><h2>Import &amp; export locations</h2>
        <p className="muted">Export every location record (wards, settlements, landmarks, places) as CSV, or import rows with the columns <code>id, name, category, scope, constituency, wardId, district, province, lat, lng, aliases, source, sourceUrl, verificationStatus, active, osmId</code>. Coordinates must be real numbers or blank — the import never invents a pin, and every import is audited.</p>
        <div className="row">
          <button className="btn secondary sm" onClick={exportLocations}><Download size={14} /> Export locations CSV</button>
          <label style={{ margin: 0 }}>Import CSV<input type="file" accept=".csv,text/csv" onChange={(e) => previewImport(e.target.files[0])} style={{ maxWidth: 240 }} /></label>
        </div>
        {importPreview && <div style={{ marginTop: 10 }}>
          <p className="muted">{importPreview.fileName}: <b>{importPreview.rows.length}</b> valid row(s) ready to import.</p>
          <DataTable minWidth={720}><table><thead><tr><th>Name</th><th>Scope</th><th>Category</th><th>Ward</th><th>Coordinates</th><th>Status</th></tr></thead><tbody>{importPreview.rows.slice(0, 8).map((r) => <tr key={r.id}><td>{r.name}</td><td>{r.scope}</td><td>{r.category}</td><td>{(wardRows.find((w) => w.id === r.wardId) || {}).name || r.wardId || "—"}</td><td>{r.lat != null ? `${r.lat}, ${r.lng}` : "—"}</td><td>{r.verificationStatus}</td></tr>)}</tbody></table></DataTable>
          <button className="btn primary sm" onClick={confirmImport} disabled={busy === "import"}>{busy === "import" ? <Spinner /> : <Upload size={14} />} Import {importPreview.rows.length} row(s) &amp; audit</button>
        </div>}
      </div>
    </>}

    {tab === "aliases" && <>
      <div className="card"><h2>Add alias / local place name</h2><div className="form"><div className="row">
        <label style={{ flex: "1 1 240px" }}>Place<select value={aliasForm.placeId} onChange={(e) => setAliasForm({ ...aliasForm, placeId: e.target.value })}><option value="">Choose a place…</option>{places.rows.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.scope})</option>)}</select></label>
        <label style={{ flex: "1 1 200px" }}>Alias / local name<input value={aliasForm.alias} onChange={(e) => setAliasForm({ ...aliasForm, alias: e.target.value })} /></label>
      </div><button className="btn primary sm" onClick={addAlias} disabled={busy === "alias"}>{busy === "alias" ? <Spinner /> : <Plus size={14} />} Add alias</button></div></div>
      <div className="card"><h2>Place aliases ({placeAliases.rows.length})</h2>
        {placeAliases.rows.length === 0 ? <Empty title="No aliases configured" /> : <DataTable minWidth={826}><table><thead><tr><th>Alias</th><th>Place</th><th>Scope</th><th>Active</th><th>Source</th><th>Action</th></tr></thead><tbody>
          {placeAliases.rows.map((a) => <tr key={a.id}><td><b>{a.alias}</b></td><td>{places.rows.find((p) => p.id === a.placeId)?.name || a.placeId}</td><td>{a.scope || "local"}</td>
            <td><Badge tone={a.active !== false ? "success" : "warn"}>{a.active !== false ? "active" : "off"}</Badge></td><td><small>{a.source || "Admin"}</small></td>
            <td><button className="btn ghost sm" onClick={async () => { await updateDoc(doc(db, "place_aliases", a.id), { active: a.active === false }); await audit("place_alias.toggled", "place_aliases", a.id, { active: a.active === false }); clearDirectoryCache(); }}>{a.active === false ? "Activate" : "Deactivate"}</button></td></tr>)}
        </tbody></table></DataTable>}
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
            <p className="group-label">Extra charges</p>
            <div className="row">
              <label style={{ flex: "1 1 150px" }}>Additional stop fee (K)<input type="number" min="0" step="0.01" value={cfg.additionalStopFee} onChange={(e) => setConfig(configId, { additionalStopFee: e.target.value })} /></label>
              <label style={{ flex: "1 1 150px" }}>Demand multiplier (1 = off)<input type="number" min="0" step="0.05" value={cfg.demandMultiplier} onChange={(e) => setConfig(configId, { demandMultiplier: e.target.value })} /></label>
              <label style={{ flex: "1 1 170px" }}>Average speed for verified-time estimates (km/h)<input type="number" min="5" step="1" value={cfg.avgSpeedKmh} onChange={(e) => setConfig(configId, { avgSpeedKmh: e.target.value })} /></label>
            </div>
            <p className="muted">Demand applies only to metered fares — fixed route fares (such as Chama Boma ↔ Matumbo and Chama Boma ↔ Lundazi) are never changed by it. Average speed only labels an estimated time for administrator-verified distances that have no measured time; it never creates a distance.</p>
            {configId === PRICING_CONFIG_IDS.delivery && <>
              <p className="group-label">Courier rates by vehicle (separate from passenger prices)</p>
              <div className="row">
                <label style={{ flex: "1 1 130px" }}>Motorcycle base fee (K)<input type="number" min="0" step="0.01" value={cfg.deliveryRates.moto.baseFee} onChange={(e) => setConfig(configId, { deliveryRates: { ...cfg.deliveryRates, moto: { ...cfg.deliveryRates.moto, baseFee: e.target.value } } })} /></label>
                <label style={{ flex: "1 1 130px" }}>Motorcycle per km (K)<input type="number" min="0" step="0.01" value={cfg.deliveryRates.moto.perKm} onChange={(e) => setConfig(configId, { deliveryRates: { ...cfg.deliveryRates, moto: { ...cfg.deliveryRates.moto, perKm: e.target.value } } })} /></label>
                <label style={{ flex: "1 1 150px" }}>Motorcycle minimum fee (K)<input type="number" min="0" step="0.01" value={cfg.deliveryRates.moto.minimumFee} onChange={(e) => setConfig(configId, { deliveryRates: { ...cfg.deliveryRates, moto: { ...cfg.deliveryRates.moto, minimumFee: e.target.value } } })} /></label>
                <label style={{ flex: "1 1 130px" }}>Bicycle base fee (K)<input type="number" min="0" step="0.01" value={cfg.deliveryRates.bicycle.baseFee} onChange={(e) => setConfig(configId, { deliveryRates: { ...cfg.deliveryRates, bicycle: { ...cfg.deliveryRates.bicycle, baseFee: e.target.value } } })} /></label>
                <label style={{ flex: "1 1 130px" }}>Bicycle per km (K)<input type="number" min="0" step="0.01" value={cfg.deliveryRates.bicycle.perKm} onChange={(e) => setConfig(configId, { deliveryRates: { ...cfg.deliveryRates, bicycle: { ...cfg.deliveryRates.bicycle, perKm: e.target.value } } })} /></label>
                <label style={{ flex: "1 1 150px" }}>Bicycle minimum fee (K)<input type="number" min="0" step="0.01" value={cfg.deliveryRates.bicycle.minimumFee} onChange={(e) => setConfig(configId, { deliveryRates: { ...cfg.deliveryRates, bicycle: { ...cfg.deliveryRates.bicycle, minimumFee: e.target.value } } })} /></label>
              </div>
              <p className="group-label">Parcel charges (added to the courier distance price)</p>
              <div className="row">
                <label style={{ flex: "1 1 130px" }}>Medium weight fee (K)<input type="number" min="0" step="0.01" value={cfg.deliveryCharges.weightFees.medium} onChange={(e) => setConfig(configId, { deliveryCharges: { ...cfg.deliveryCharges, weightFees: { ...cfg.deliveryCharges.weightFees, medium: e.target.value } } })} /></label>
                <label style={{ flex: "1 1 130px" }}>Heavy weight fee (K)<input type="number" min="0" step="0.01" value={cfg.deliveryCharges.weightFees.heavy} onChange={(e) => setConfig(configId, { deliveryCharges: { ...cfg.deliveryCharges.weightFees || {}, heavy: e.target.value } })} /></label>
                <label style={{ flex: "1 1 130px" }}>Large size fee (K)<input type="number" min="0" step="0.01" value={cfg.deliveryCharges.sizeFees.large} onChange={(e) => setConfig(configId, { deliveryCharges: { ...cfg.deliveryCharges, sizeFees: { ...cfg.deliveryCharges.sizeFees, large: e.target.value } } })} /></label>
                <label style={{ flex: "1 1 140px" }}>Extra stop fee (K)<input type="number" min="0" step="0.01" value={cfg.deliveryCharges.additionalStopFee} onChange={(e) => setConfig(configId, { deliveryCharges: { ...cfg.deliveryCharges, additionalStopFee: e.target.value } })} /></label>
                <label style={{ flex: "1 1 150px" }}>Remote-area surcharge (K)<input type="number" min="0" step="0.01" value={cfg.deliveryCharges.remoteAreaSurcharge} onChange={(e) => setConfig(configId, { deliveryCharges: { ...cfg.deliveryCharges, remoteAreaSurcharge: e.target.value } })} /></label>
                <label style={{ flex: "1 1 160px" }}>Special handling fee (K)<input type="number" min="0" step="0.01" value={cfg.deliveryCharges.specialHandlingFee} onChange={(e) => setConfig(configId, { deliveryCharges: { ...cfg.deliveryCharges, specialHandlingFee: e.target.value } })} /></label>
              </div>
            </>}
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
          <DataTable minWidth={826}><table><thead><tr><th>Route</th><th>Direction</th><th>Error</th><th>Date</th><th>Status</th><th>Action</th></tr></thead><tbody>
            {errorLogs.rows.map((e) => <tr key={e.id}><td><code>{e.routeId}</code></td><td>{e.direction || "—"}</td><td className="td-wrap">{e.message}</td><td>{fmtDate(e.createdAt)}</td>
              <td><Badge tone={e.resolved ? "success" : "danger"}>{e.resolved ? "resolved" : "open"}</Badge></td>
              <td>{!e.resolved && <button className="btn ghost sm" onClick={async () => { await resolveRouteError(db, e.id, user.uid); clearDirectoryCache(); setMsg("Route error marked resolved."); }}><CheckCircle2 size={14} /> Resolve</button>}</td></tr>)}
          </tbody></table></DataTable>}
      </div>
    </>}
  </div>;
}
