import { ROUTING_ENDPOINT } from "./env.js";
import { CHAMA_TOWN, nominatimViewbox } from "./geo.js";
import { searchDirectory } from "./locations.js";
import { createCachedRequest } from "./cache.js";
import { readCachedRoute, saveCachedRoute, searchLocalPlaces } from "./offlinePlaces.js";
import { isLowData, isOnline } from "./network.js";
import { findVerifiedRoute, profileForCategory, routeCacheKey, verifiedRouteResult } from "./routeEngine.js";

const placeRequest = createCachedRequest(10 * 60 * 1000, 40);
const routeRequest = createCachedRequest(6 * 60 * 60 * 1000, 40);

export const ROUTE_UNAVAILABLE_MESSAGE = "The road route could not be calculated right now. Move a pin onto a named road or place and try again, or contact CMT support — an administrator can verify this route for you. CMT never guesses a road distance.";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchJson(url, { attempts = 2, timeoutMs = 8000, headers = {} } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { headers: { Accept: "application/json", ...headers }, signal: controller.signal });
      if (!response.ok) throw new Error(`The location service is unavailable`);
      return await response.json();
    } catch (error) {
      lastError = error;
      if (!isOnline()) break;
      if (attempt < attempts) await sleep(400 + Math.random() * 500);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error("The location service is unavailable");
}

async function searchUncached(q) {
  if (!isOnline()) {
    const local = searchLocalPlaces(q);
    if (local.length) return local;
    throw new Error("Place search is unavailable right now. Please try again in a moment.");
  }
  try {
    const limit = isLowData() ? 3 : 6;
    const data = await fetchJson(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=${limit}&countrycodes=zm&viewbox=${encodeURIComponent(nominatimViewbox())}&bounded=0&q=${encodeURIComponent(q)}`);
    if (!data.length) throw new Error("No places found; tap the map to set the destination");
    return data.map((p) => ({ name: p.display_name, lat: Number(p.lat), lng: Number(p.lon) }));
  } catch (error) {
    // The browser can still report a connection while the search service is
    // unreachable. Places this device already knows (saved addresses and
    // recents) answer the query before giving up, exactly as they do when
    // the device is known to be offline.
    const local = searchLocalPlaces(q);
    if (local.length) return local;
    throw error;
  }
}

export function searchPlaces(text) {
  const q = text.trim();
  if (!q) return Promise.reject(new Error("Enter a destination to search"));
  return placeRequest(q.toLocaleLowerCase(), () => searchUncached(q));
}

/**
 * Location autocomplete: verified CMT directory places and aliases first,
 * followed by OpenStreetMap place search (Nominatim) restricted to Zambia and
 * biased to Chama. Results carry coordinates directly, so selecting a place
 * sets its position on the map without any manual coordinate entry.
 */
export async function placePredictions(text, directory = null) {
  const q = text.trim();
  if (!q) return [];
  const verified = directory ? searchDirectory(q, directory) : { local: [], interTown: [] };
  const known = [...verified.local, ...verified.interTown].map((p) => ({
    name: p.name,
    detail: p.scope === "inter_town" ? `Inter-town destination · ${p.district || "Zambia"}` : `Chama Boma · ${p.category.replaceAll("_", " ")}`,
    placeId: null,
    lat: Number(p.lat),
    lng: Number(p.lng),
    verified: true,
    scope: p.scope,
    placeRef: p.id,
  }));
  try {
    const results = await searchPlaces(q);
    const seen = new Set(known.map((p) => p.name.toLowerCase()));
    return [...known, ...results.map((p) => ({
      name: p.name.split(",")[0], detail: p.name, placeId: null,
      lat: p.lat, lng: p.lng, verified: false,
    })).filter((p) => !seen.has(p.name.toLowerCase()))].slice(0, 8);
  } catch {
    return known;
  }
}

/**
 * Normalise a backend route response into the shape the map and fare engine
 * use. The backend is the only source of an automatic distance/time: if it
 * reports no route, nothing is fabricated, and its structured failure
 * diagnostic is preserved for administrators.
 */
export function normaliseRoute(route) {
  if (!route) return null;
  if (route.routeUnavailable) {
    return {
      routeUnavailable: true, points: [], distanceKm: null, distanceMetres: null, displayDistanceKm: null,
      durationMinutes: null, durationSeconds: null,
      source: "unavailable", provider: route.provider || null, profile: route.profile || null,
      distanceSource: "unavailable", calculatedAt: route.calculatedAt || null,
      failure: route.failure || null, alternatives: [], error: route.error || ROUTE_UNAVAILABLE_MESSAGE,
    };
  }
  const points = Array.isArray(route.points) ? route.points : [];
  const distanceKm = Number(route.distanceKm);
  return {
    points,
    distanceMetres: Number.isFinite(Number(route.distanceMetres)) ? Number(route.distanceMetres) : Math.round(distanceKm * 1000),
    distanceKm,
    displayDistanceKm: Number.isFinite(Number(route.displayDistanceKm)) ? Number(route.displayDistanceKm) : distanceKm,
    durationMinutes: Number.isFinite(Number(route.durationMinutes)) ? Number(route.durationMinutes) : null,
    durationSeconds: Number.isFinite(Number(route.durationSeconds)) ? Number(route.durationSeconds) : null,
    source: route.source || "CMT road route",
    provider: route.provider || "backend",
    profile: route.profile || null,
    distanceSource: route.distanceSource || "automatic",
    verifiedRouteId: route.verifiedRouteId || null,
    calculatedAt: route.calculatedAt || null,
    failure: route.failure || null,
    alternatives: Array.isArray(route.alternatives) ? route.alternatives : [],
  };
}

const diagnosticFromError = (error, fallbackCode) => ({
  code: error?.failureCode || error?.code || fallbackCode || "provider_error",
  status: Number.isFinite(Number(error?.status)) ? Number(error.status) : null,
  detail: String(error?.diagnostic?.detail || error?.message || "").slice(0, 200) || null,
});

/** Ask the secure server-side routing endpoint for a real road route. Every
 *  HTTP failure carries its status + server diagnostic so the caller can
 *  fall through to the second endpoint instead of dead-ending (the original
 *  bug: only 404/405 fell through, so a 503/401 never tried the callable). */
export async function routeFromEndpoint(origin, destination, token, profile = "driving-car") {
  if (token == null) {
    const { getCurrentIdToken } = await import("./firebaseApp.js");
    token = await getCurrentIdToken();
  }
  if (!token) throw Object.assign(new Error("Sign in is required to calculate a road route."), { failureCode: "auth_failed" });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(ROUTING_ENDPOINT, {
      method: "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        origin: { lat: Number(origin.lat), lng: Number(origin.lng) },
        destination: { lat: Number(destination.lat), lng: Number(destination.lng) },
        profile,
      }),
    });
    if (!response.ok) {
      let failureCode = response.status === 401 ? "auth_failed" : response.status === 503 ? "routing_not_configured" : "provider_error";
      let detail = "";
      try {
        const body = await response.json();
        failureCode = body?.failureCode || body?.failure?.code || failureCode;
        detail = body?.failure?.detail || body?.error?.message || "";
      } catch { /* non-JSON error body */ }
      throw Object.assign(new Error(`Road routing returned ${response.status}`), {
        status: response.status, failureCode, diagnostic: { code: failureCode, detail },
      });
    }
    const data = await response.json();
    return normaliseRoute(data);
  } catch (error) {
    if (error?.name === "AbortError") {
      throw Object.assign(new Error("Road routing timed out"), { failureCode: "timeout", diagnostic: { code: "timeout" } });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Fallback for Firebase-only deployments: the cmtCalculateRoute callable. */
async function routeFromCallable(origin, destination, profile, routeId = null) {
  const [{ getFunctions }, { app }] = await Promise.all([import("firebase/functions"), import("./firebaseApp.js")]);
  const functions = getFunctions(app);
  const { httpsCallable } = await import("firebase/functions");
  const result = await httpsCallable(functions, "cmtCalculateRoute")({
    origin: { lat: Number(origin.lat), lng: Number(origin.lng) },
    destination: { lat: Number(destination.lat), lng: Number(destination.lng) },
    profile,
    ...(routeId ? { routeId } : {}),
  });
  return normaliseRoute(result?.data || result);
}

const unavailableRoute = (failure) => ({
  routeUnavailable: true,
  points: [],
  distanceKm: null,
  distanceMetres: null,
  displayDistanceKm: null,
  durationMinutes: null,
  durationSeconds: null,
  source: "unavailable",
  provider: null,
  profile: null,
  distanceSource: "unavailable",
  calculatedAt: null,
  failure: failure || null,
  alternatives: [],
  error: ROUTE_UNAVAILABLE_MESSAGE,
});

const usableRoute = (route) => Boolean(route && !route.routeUnavailable
  && Number.isFinite(route.distanceKm) && route.distanceKm > 0
  && (route.distanceSource === "admin_verified" || Number.isFinite(route.durationMinutes)));

/**
 * Road distance, geometry and estimated time for a journey.
 *
 * Order of truth:
 *   1. the secure backend provider chain (automatic road route),
 *   2. an administrator-approved verified route for these places/directions
 *      (rural Chama roads missing from provider data),
 *   3. the last real route this device calculated for the same pins.
 * If none applies the result is `routeUnavailable` with a null distance and
 * the failure diagnostic preserved — no fare can be quoted from it, and the
 * straight-line distance between the pins is never substituted.
 *
 * Options: { category, profile, verifiedRoutes, routeId, originPlaceId,
 * destinationPlaceId } — verifiedRoutes is the loaded directory `routes`.
 */
export async function calculateRoute(origin, destination, options = {}) {
  const profile = options.profile || profileForCategory(options.category || "car");
  const routeId = options.routeId || null;
  const key = routeCacheKey(origin, destination, profile);
  const verified = () => {
    const record = findVerifiedRoute(options.verifiedRoutes || [], {
      origin, destination, routeId,
      originPlaceId: options.originPlaceId || null,
      destinationPlaceId: options.destinationPlaceId || null,
    });
    return record ? verifiedRouteResult(record) : null;
  };
  if (!isOnline()) {
    const approved = verified();
    if (approved) return approved;
    const saved = readCachedRoute(origin, destination);
    if (saved) return { ...saved, points: saved.points || [], provider: saved.provider || "saved_route" };
    return unavailableRoute({ code: "offline", status: null, detail: "Device is offline and no verified or saved route exists" });
  }
  let failure = null;
  try {
    const route = await routeRequest(key, async () => {
      let endpointRoute = null;
      try {
        endpointRoute = await routeFromEndpoint(origin, destination, undefined, profile);
      } catch (endpointError) {
        failure = diagnosticFromError(endpointError, "provider_error");
        // ANY endpoint failure (absent, unauthenticated, unconfigured,
        // timed out, unreachable) tries the callable before giving up.
        endpointRoute = await routeFromCallable(origin, destination, profile, routeId);
      }
      if (!usableRoute(endpointRoute)) {
        const diagnostic = endpointRoute?.failure
          || Object.assign(new Error("Incomplete road route"), { route: endpointRoute });
        if (endpointRoute?.failure) failure = endpointRoute.failure;
        throw diagnostic;
      }
      return endpointRoute;
    });
    saveCachedRoute(origin, destination, route);
    return route;
  } catch (error) {
    if (!failure && error?.route?.failure) failure = error.route.failure;
    if (!failure) failure = diagnosticFromError(error, "provider_error");
    // Provider chain failed: an approved verified distance is the truthful
    // fallback for roads missing from provider databases.
    const approved = verified();
    if (approved) return approved;
    // Routing can be unreachable even while the browser still reports a
    // connection. The last real road route this device calculated for the
    // same pins is a truthful answer; without one the honest answer remains
    // "unavailable" — never a fabricated distance.
    const saved = readCachedRoute(origin, destination);
    if (saved) return { ...saved, points: saved.points || [], provider: saved.provider || "saved_route" };
    return unavailableRoute(failure);
  }
}
