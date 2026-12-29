/**
 * CMT's structured location and route directory, backed by Firestore with a
 * verified read-only baseline (src/lib/locationData.js) when a deployment has
 * not yet been seeded. No district ward is loaded as a town location, and
 * Matumbo/Lundazi are always inter-town destinations — never Chama Boma
 * neighbourhoods.
 */
import { addDoc, collection, doc, getDoc, getDocs, limit, query, serverTimestamp, setDoc, updateDoc } from "firebase/firestore";
import { db } from "./firestore.js";
import { createCachedRequest } from "./cache.js";
import { haversineKm } from "./money.js";
import {
  DEFAULT_FIXED_FARES, PLACE_IDS, PRICING_CONFIG_DEFAULTS, PRICING_CONFIG_IDS, ROUTE_IDS,
  VERIFIED_ALIASES, VERIFIED_AREA, VERIFIED_LANDMARKS, VERIFIED_PLACES, VERIFIED_ROUTES,
} from "./locationData.js";
import { buildPricingRuleDoc } from "./pricing.js";

const directoryRequest = createCachedRequest(5 * 60 * 1000, 8);

/**
 * Keep the owner-approved destinations correct even on a deployment whose
 * `places` documents predate this update.
 *
 * A stored record that the owner/administrator has **not** confirmed
 * (`pinConfirmedByOwner !== true`) is replaced, at read time, by the verified
 * baseline: the old generic "Matumbo" health-centre pin and a bare "Lundazi"
 * must never reach customers or a fare. Once an admin confirms the pin in the
 * admin map (`pinConfirmedByOwner: true`), the stored record wins again.
 */
export function withVerifiedBaselinePlaces(places = []) {
  if (!places.length) return VERIFIED_PLACES;
  const baseline = new Map(VERIFIED_PLACES.map((p) => [p.id, p]));
  return places.map((place) => {
    const verified = baseline.get(place.id);
    if (!verified || place.pinConfirmedByOwner === true) return place;
    return {
      ...place,
      ...verified,
      id: place.id,
      // An administrator switching a place off still wins.
      active: place.active,
      pinConfirmedByOwner: false,
    };
  });
}
const LOCAL_PIN_TOLERANCE_KM = 4;   // matches Chama Boma Town Centre radius
const INTER_TOWN_PIN_TOLERANCE_KM = 5;

export const clearDirectoryCache = () => directoryRequest.clear();

const rowsOf = async (name, max = 200) => {
  const snap = await getDocs(query(collection(db, name), limit(max)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
};

/** Load the entire (small) location directory plus the four pricing configs. */
export async function getDirectory() {
  return directoryRequest("directory", async () => {
    const [areas, places, landmarks, placeAliases, routes, routeStatus, fixedFares, pricingDocs] = await Promise.all([
      rowsOf("service_areas"),
      rowsOf("places"),
      rowsOf("landmarks"),
      rowsOf("place_aliases"),
      rowsOf("routes"),
      rowsOf("route_status"),
      rowsOf("fixed_route_fares"),
      Promise.all(Object.keys(PRICING_CONFIG_DEFAULTS).map(async (id) => {
        const snap = await getDoc(doc(db, "pricing_rules", id));
        return snap.exists() ? { id: snap.id, ...snap.data() } : buildPricingRuleDoc(PRICING_CONFIG_DEFAULTS[id]);
      })),
    ]);
    const pricingConfigs = Object.fromEntries(pricingDocs.map((p) => [p.configId || p.id, p]));
    return {
      areas: areas.length ? areas : [VERIFIED_AREA],
      places: withVerifiedBaselinePlaces(places),
      landmarks: landmarks.length ? landmarks : VERIFIED_LANDMARKS,
      placeAliases: placeAliases.length ? placeAliases : VERIFIED_ALIASES,
      routes: routes.length ? routes : VERIFIED_ROUTES,
      routeStatus: routeStatus.length ? routeStatus : VERIFIED_ROUTES.map((r) => ({ id: r.id, routeId: r.id, status: r.active === false ? "suspended" : "active", active: r.active !== false })),
      fixedFares,
      pricingConfigs,
      seeded: areas.length > 0 && places.length > 0 && routes.length > 0,
    };
  });
}

export const activeServiceAreas = (directory) => (directory?.areas || []).filter((a) => a.active !== false);
export const activePlaces = (directory) => (directory?.places || []).filter((p) => p.active !== false && p.verificationStatus !== "deactivated");

export function routeStatusFor(directory, routeId) {
  return (directory?.routeStatus || []).find((s) => s.routeId === routeId || s.id === routeId) || null;
}
export function isRouteSuspended(directory, routeId) {
  const status = routeStatusFor(directory, routeId);
  const route = (directory?.routes || []).find((r) => r.id === routeId);
  if (status) return status.active === false || status.status === "suspended";
  return route?.active === false;
}

export const normalizeText = (value) => String(value || "").toLowerCase().normalize("NFKD").trim().replace(/\s+/g, " ");

/** Aliases and local place names for one place. */
export function aliasesFor(directory, placeId) {
  const explicit = (directory?.placeAliases || []).filter((a) => a.active !== false && a.placeId === placeId).map((a) => a.alias);
  const inline = (directory?.places || VERIFIED_PLACES).find((p) => p.id === placeId)?.localNames || [];
  return [...new Set([...explicit, ...inline].filter(Boolean))];
}

/** Verified directory search — local Chama Boma places and inter-town
 *  destinations are kept in separate groups so Matumbo/Lundazi can never be
 *  mistaken for neighbourhoods inside Chama Boma. */
export function searchDirectory(text, directory) {
  const q = normalizeText(text);
  const places = activePlaces(directory);
  if (!q) return { local: places.filter((p) => p.scope === "local"), interTown: places.filter((p) => p.scope === "inter_town") };
  const matches = places.filter((place) => {
    const terms = [place.name, ...aliasesFor(directory, place.id), place.category, place.district].filter(Boolean).map(normalizeText);
    return terms.some((term) => term.includes(q) || q.includes(term) && term.length >= 3);
  });
  return {
    local: matches.filter((p) => p.scope === "local"),
    interTown: matches.filter((p) => p.scope === "inter_town"),
  };
}

/** Nearest verified place within a tolerance, considering scope explicitly. */
function nearestPlace(point, places, toleranceKm) {
  let best = null, bestKm = Infinity;
  for (const place of places) {
    if (!Number.isFinite(Number(place.lat)) || !Number.isFinite(Number(place.lng))) continue;
    const km = haversineKm(point, { lat: Number(place.lat), lng: Number(place.lng) });
    if (km <= toleranceKm && km < bestKm) { best = place; bestKm = km; }
  }
  return best;
}

function inChamaBoma(point, directory) {
  const areas = activeServiceAreas(directory);
  const localArea = areas.find((a) => a.id === VERIFIED_AREA.id || a.scope === "town_centre") || areas[0];
  if (!localArea) return false;
  return haversineKm(point, { lat: Number(localArea.lat), lng: Number(localArea.lng) }) <= Number(localArea.radiusKm || LOCAL_PIN_TOLERANCE_KM);
}

/**
 * Decide which service, route and pricing configuration applies to a journey.
 * Supports both directions on both inter-town routes. Returns `kind:
 * "unsupported"` with a clear reason whenever the journey is outside the
 * configured operating area.
 */
export function classifyJourney(pickup, dest, directory) {
  if (!pickup || !dest) return { kind: "incomplete", reason: "Set both a pickup and a destination." };
  const places = activePlaces(directory);
  const localPlaces = places.filter((p) => p.scope === "local");
  const destPlaces = places.filter((p) => p.scope === "inter_town");
  const fromLocal = inChamaBoma(pickup, directory) || Boolean(nearestPlace(pickup, localPlaces, 0.6));
  const toLocal = inChamaBoma(dest, directory) || Boolean(nearestPlace(dest, localPlaces, 0.6));
  const fromTown = nearestPlace(pickup, destPlaces, INTER_TOWN_PIN_TOLERANCE_KM);
  const toTown = nearestPlace(dest, destPlaces, INTER_TOWN_PIN_TOLERANCE_KM);

  if (fromLocal && toLocal) {
    return {
      kind: "local", pricingConfigId: PRICING_CONFIG_IDS.local, routeId: null, direction: "local",
      fromPlace: nearestPlace(pickup, localPlaces, 0.6) || localPlaces.find((p) => p.id === PLACE_IDS.chamaBoma) || null,
      toPlace: nearestPlace(dest, localPlaces, 0.6) || null,
    };
  }
  if ((fromLocal && toTown) || (toLocal && fromTown)) {
    const town = toTown || fromTown;
    const route = (directory?.routes || []).find((r) =>
      r.active !== false && (r.destinationPlaceId === town.id || r.originPlaceId === town.id));
    if (!route) return { kind: "unsupported", reason: `No CMT route is configured to ${town.name}.` };
    return {
      kind: "inter_town",
      routeId: route.id,
      direction: toTown ? `chama_to_${town.id}` : `${town.id}_to_chama`,
      pricingConfigId: route.pricingConfigId || PRICING_CONFIG_IDS[town.id] || PRICING_CONFIG_IDS.local,
      routeName: route.name,
      townPlace: town,
      suspended: isRouteSuspended(directory, route.id),
      suspensionReason: routeStatusFor(directory, route.id)?.reason || "",
      fromPlace: fromTown || nearestPlace(pickup, localPlaces, 0.6),
      toPlace: toTown || nearestPlace(dest, localPlaces, 0.6),
      note: route.note || "",
    };
  }
  if (fromTown && toTown) {
    return { kind: "unsupported", reason: "CMT operates Chama Boma ↔ Matumbo, Chama Boma ↔ Lundazi, Chama Boma ↔ Makeni and Chama Boma ↔ Kalinku. Travel between two inter-town destinations is not configured yet." };
  }
  return {
    kind: "unsupported",
    reason: "CMT currently serves Chama Boma Town Centre for local rides and inter-town routes to Matumbo, Lundazi, Makeni and Kalinku. Select a verified destination or drop a pin inside Chama Boma.",
  };
}

/** Idempotently write the verified baseline into the structured Firestore
 *  collections. Distances/durations remain null until a real road route is
 *  calculated by an administrator or the passenger booking flow. */
export async function seedVerifiedDirectory(database = db, adminUid = "") {
  const stamp = { updatedAt: serverTimestamp() };
  // Re-seeding must never wipe admin-edited service areas, pricing, route
  // statuses or already-calculated real road distances and travel times.
  const [areas, statuses, pricing] = await Promise.all([
    getDocs(query(collection(database, "service_areas"), limit(100))),
    getDocs(query(collection(database, "route_status"), limit(100))),
    getDocs(query(collection(database, "pricing_rules"), limit(100))),
  ]);
  const has = (snap, id) => snap.docs.some((d) => d.id === id);
  const batches = [
    ...(!has(areas, VERIFIED_AREA.id)
      ? [setDoc(doc(database, "service_areas", VERIFIED_AREA.id), { ...VERIFIED_AREA, ...stamp }, { merge: true })] : []),
    ...VERIFIED_PLACES.map((p) => setDoc(doc(database, "places", p.id), { ...p, ...stamp }, { merge: true })),
    ...VERIFIED_LANDMARKS.map((l) => setDoc(doc(database, "landmarks", l.id), { ...l, ...stamp }, { merge: true })),
    ...VERIFIED_ALIASES.map((a) => setDoc(doc(database, "place_aliases", a.id), { ...a, ...stamp }, { merge: true })),
    ...VERIFIED_ROUTES.map((r) => {
      const { distanceKm, durationMinutes, routeSource, calculatedAt, lastError, ...baseline } = r;
      return setDoc(doc(database, "routes", r.id), { ...baseline, ...stamp }, { merge: true });
    }),
    ...VERIFIED_ROUTES.filter((r) => !has(statuses, r.id)).map((r) =>
      setDoc(doc(database, "route_status", r.id), { routeId: r.id, active: true, status: "active", ...stamp }, { merge: true })),
    ...Object.entries(PRICING_CONFIG_DEFAULTS).filter(([id]) => !has(pricing, id)).map(([id, cfg]) =>
      setDoc(doc(database, "pricing_rules", id), { ...buildPricingRuleDoc(cfg), ...stamp }, { merge: true })),
    // Administrator-approved fixed route fares. These are bypassed by the
    // per-km formula entirely — quoteJourney uses the fixed amount when a row
    // is active, so the price is independent of distance. Both directions of
    // each route are seeded so the fare applies in either direction.
    ...DEFAULT_FIXED_FARES.map((f) => {
      const id = `${f.routeId}__${f.category}`;
      const note = `Approved fixed ${f.category === "moto" ? "motorcycle" : "passenger"} fare, ${f.routeId === ROUTE_IDS.matumbo ? "Chama Boma ↔ Matumbo" : "Chama Boma ↔ Lundazi"} (both directions).`;
      return setDoc(doc(database, "fixed_route_fares", id), { ...f, currency: "ZMW", note, active: true, ...stamp }, { merge: true });
    }),
  ];
  await Promise.all(batches);
  if (adminUid) {
    await addDoc(collection(database, "audit_logs"), {
      adminUid, action: "locations.seed_verified_directory", targetType: "directory", targetId: "chama-boma",
      details: { places: VERIFIED_PLACES.length, routes: VERIFIED_ROUTES.length, pricingConfigs: Object.keys(PRICING_CONFIG_DEFAULTS).length },
      createdAt: serverTimestamp(),
    });
  }
  clearDirectoryCache();
  return { places: VERIFIED_PLACES.length, routes: VERIFIED_ROUTES.length };
}

/** Record a failed route calculation for administrator review, keeping the
 *  structured failure diagnostic (provider/status/code, sanitized) so the
 *  actual technical reason is visible to administrators instead of only the
 *  generic customer message. No coordinates or credentials are stored. */
export async function logRouteError(database = db, { routeId, direction = "", message = "", category = "", failure = null }) {
  if (!routeId || !message) return null;
  const attempts = Array.isArray(failure?.attempts) ? failure.attempts : [];
  const ref = await addDoc(collection(database, "route_error_logs"), {
    routeId, direction, message: String(message).slice(0, 350), category,
    failureCode: String(failure?.code || attempts[attempts.length - 1]?.code || "").slice(0, 60),
    provider: String(failure?.provider || attempts[attempts.length - 1]?.provider || "").slice(0, 40),
    detail: String(failure?.detail || attempts.map((a) => `${a.provider || ""}: ${a.code || ""}${a.status ? ` (${a.status})` : ""}`).join("; ")).slice(0, 350),
    resolved: false, createdAt: serverTimestamp(),
  });
  return ref.id;
}

export async function resolveRouteError(database = db, id, adminUid) {
  await updateDoc(doc(database, "route_error_logs", id), { resolved: true, resolvedBy: adminUid, resolvedAt: serverTimestamp() });
  await addDoc(collection(database, "audit_logs"), {
    adminUid, action: "route_error.resolved", targetType: "route_error_logs", targetId: id, details: {}, createdAt: serverTimestamp(),
  });
}

export { PLACE_IDS, ROUTE_IDS, PRICING_CONFIG_IDS, VERIFIED_AREA, VERIFIED_PLACES, VERIFIED_ROUTES };
