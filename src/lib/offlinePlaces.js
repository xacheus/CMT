/**
 * Local place and route hints for offline map use.
 *
 * These are only coordinates, place names and last-known route summaries that
 * the customer already viewed on this device. No private records or payment
 * data are stored here, and the service worker never caches map responses.
 */
const RECENTS_KEY = "cmt:recent-places:v1";
const SAVED_KEY = "cmt:saved-places:v1";
const ROUTES_KEY = "cmt:route-cache:v1";
const MAX_ROUTES = 30;
const ROUTE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function store() {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}
function read(key, fallback) {
  try {
    const raw = store()?.getItem(key);
    return raw ? JSON.parse(raw) ?? fallback : fallback;
  } catch { return fallback; }
}
function write(key, value) {
  try { store()?.setItem(key, JSON.stringify(value)); } catch { /* private mode / quota */ }
}
const validPlace = (p) => p && typeof p.name === "string" && p.name.trim()
  && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng));

export function readRecents() {
  const value = read(RECENTS_KEY, []);
  return Array.isArray(value) ? value.filter(validPlace).slice(0, 12) : [];
}
export function saveRecent(place) {
  if (!validPlace(place)) return;
  const next = [{ name: place.name.trim(), lat: Number(place.lat), lng: Number(place.lng) },
    ...readRecents().filter((p) => !(p.lat === Number(place.lat) && p.lng === Number(place.lng)))].slice(0, 8);
  write(RECENTS_KEY, next);
}
export function readSavedPlaces() {
  const value = read(SAVED_KEY, []);
  return Array.isArray(value) ? value.filter(validPlace).slice(0, 30) : [];
}
/** Remember named addresses loaded from the customer's saved-address list. */
export function saveLocalPlaces(places) {
  if (!Array.isArray(places)) return;
  const items = places.filter(validPlace)
    .map((p) => ({ name: p.name.trim(), lat: Number(p.lat), lng: Number(p.lng) }))
    .slice(0, 30);
  write(SAVED_KEY, items);
}
export function clearLocalPlaces() {
  try { store()?.removeItem(RECENTS_KEY); store()?.removeItem(SAVED_KEY); store()?.removeItem(ROUTES_KEY); } catch { /* optional */ }
}

/** Search only places this device already knows about. */
export function searchLocalPlaces(query) {
  const q = (query || "").trim().toLocaleLowerCase();
  if (!q) return [];
  const all = [...readRecents(), ...readSavedPlaces()];
  const seen = new Set();
  return all.filter((p) => {
    const key = `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return p.name.toLocaleLowerCase().includes(q);
  }).slice(0, 6);
}

const pointKey = (p) => `${Number(p.lat).toFixed(5)},${Number(p.lng).toFixed(5)}`;
const routeKey = (origin, destination) => `${pointKey(origin)}:${pointKey(destination)}`;

export function readCachedRoute(origin, destination) {
  if (!origin || !destination) return null;
  const routes = read(ROUTES_KEY, {});
  const hit = routes && typeof routes === "object" ? routes[routeKey(origin, destination)] : null;
  if (!hit || !Array.isArray(hit.points) || !Number.isFinite(hit.distanceKm)) return null;
  if (Date.now() - (hit.at || 0) > ROUTE_TTL_MS) return null;
  return {
    points: hit.points, distanceKm: hit.distanceKm, distanceMetres: hit.distanceMetres ?? null,
    displayDistanceKm: hit.displayDistanceKm ?? hit.distanceKm,
    durationMinutes: hit.durationMinutes ?? null, durationSeconds: hit.durationSeconds ?? null,
    source: hit.source || "CMT saved route", provider: hit.provider || null,
    distanceSource: hit.distanceSource || "automatic", calculatedAt: hit.calculatedAt || null,
    fromCache: true,
  };
}

export function saveCachedRoute(origin, destination, route) {
  if (!origin || !destination || !route || route.routeUnavailable || !Array.isArray(route.points)) return;
  const routes = read(ROUTES_KEY, {});
  const next = routes && typeof routes === "object" ? { ...routes } : {};
  next[routeKey(origin, destination)] = {
    points: route.points.slice(0, 100),
    distanceKm: route.distanceKm,
    distanceMetres: route.distanceMetres ?? null,
    displayDistanceKm: route.displayDistanceKm ?? route.distanceKm,
    durationMinutes: route.durationMinutes ?? null,
    durationSeconds: route.durationSeconds ?? null,
    // Keep the original provenance: a saved automatic route stays automatic
    // and a saved verified distance stays administrator-verified offline.
    source: route.distanceSource === "admin_verified" ? "CMT verified road distance" : "CMT saved route",
    provider: route.provider || null,
    distanceSource: route.distanceSource || "automatic",
    calculatedAt: route.calculatedAt || null,
    at: Date.now(),
  };
  const keys = Object.keys(next);
  if (keys.length > MAX_ROUTES) delete next[keys[0]];
  write(ROUTES_KEY, next);
}
