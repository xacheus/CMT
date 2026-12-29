import { ROUTING_ENDPOINT } from "./env.js";
import { CHAMA_TOWN, nominatimViewbox } from "./geo.js";
import { searchDirectory, hasCoords } from "./locations.js";
import { createCachedRequest } from "./cache.js";
import { readCachedRoute, saveCachedRoute, searchLocalPlaces } from "./offlinePlaces.js";
import { isLowData, isOnline } from "./network.js";
import {
  findVerifiedRoute, osrmRouteUrl, parseOsrmRoute, profileForCategory, routeCacheKey,
  routeUnavailableMessage, summariseRouteFailures, verifiedRouteResult,
} from "./routeEngine.js";

const placeRequest = createCachedRequest(10 * 60 * 1000, 40);
const routeRequest = createCachedRequest(6 * 60 * 60 * 1000, 40);

/** Accepted when no reason-specific copy applies (see routeUnavailableMessage). */
export const ROUTE_UNAVAILABLE_MESSAGE = routeUnavailableMessage({ code: "provider_error" });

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
  const verified = directory ? searchDirectory(q, directory) : { local: [], interTown: [], district: [], administrative: [] };
  const scopeDetail = (p) => {
    if (p.scope === "inter_town") return `Inter-town destination · ${p.district || "Zambia"}`;
    if (p.scope === "district") return `Chama District · ${(p.category || "village").replaceAll("_", " ")}`;
    return `Chama Boma · ${(p.category || "landmark").replaceAll("_", " ")}`;
  };
  // Verified, selectable suggestions: every one carries coordinates. Ward
  // records are administrative areas, not pins, so only wards with an
  // administrator-captured centre are offered — the rest surface through the
  // places assigned to them instead.
  const known = [...verified.local, ...verified.interTown, ...(verified.district || []),
    ...(verified.administrative || []).filter(hasCoords)]
    .filter(hasCoords)
    .map((p) => ({
      name: p.name,
      detail: scopeDetail(p),
      placeId: null,
      lat: Number(p.lat),
      lng: Number(p.lng),
      verified: true,
      scope: p.scope,
      placeRef: p.id,
    }));
  // Searching a ward name should surface the places inside it (schools,
  // markets, villages assigned to that ward by an administrator).
  const byWard = (directory?.places || []).filter((p) => p.active !== false
    && p.wardId && (verified.administrative || []).some((w) => w.id === p.wardId)
    && hasCoords(p))
    .map((p) => ({
      name: p.name,
      detail: `In ${(directory?.wards || []).find((w) => w.id === p.wardId)?.name || "ward"} · ${(p.category || "place").replaceAll("_", " ")}`,
      placeId: null, lat: Number(p.lat), lng: Number(p.lng), verified: true, scope: p.scope, placeRef: p.id,
    }));
  const all = [...known, ...byWard];
  const seenWardLinked = new Set(all.map((p) => `${p.name}`.toLowerCase()));
  try {
    const results = await searchPlaces(q);
    const seen = new Set(seenWardLinked);
    return [...all, ...results.map((p) => ({
      name: p.name.split(",")[0], detail: p.name, placeId: null,
      lat: p.lat, lng: p.lng, verified: false,
    })).filter((p) => !seen.has(p.name.toLowerCase()))].slice(0, 8);
  } catch {
    return all;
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
      failure: route.failure || null, alternatives: [],
      // Reason-aware copy from the diagnostic; the server's own sentence is
      // only a fallback so passengers always learn what they can do next.
      error: route.failure ? routeUnavailableMessage(route.failure) : (route.error || ROUTE_UNAVAILABLE_MESSAGE),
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

const diagnosticFromError = (error, fallbackCode, provider = null) => ({
  code: error?.failureCode || error?.code || fallbackCode || "provider_error",
  provider,
  status: Number.isFinite(Number(error?.status)) ? Number(error.status) : null,
  detail: String(error?.diagnostic?.detail || error?.message || "").slice(0, 200) || null,
});

/** How long the CMT endpoint may take before the next route source is tried.
 *  The server's own provider budget is ~11 s, so a 15 s client budget lets a
 *  slow-but-successful provider answer instead of being cut off locally. */
const ENDPOINT_TIMEOUT_MS = 15000;
/** Firebase callables default to a 60 s ceiling — far longer than anyone will
 *  wait for a fare. Bound every attempt so the chain always finishes. */
const CALLABLE_TIMEOUT_MS = 12000;
/** Key-free provider asked by the device as the last automatic resort. */
const DIRECT_PROVIDER_TIMEOUT_MS = 9000;

/** Ask the secure server-side routing endpoint for a real road route. Every
 *  HTTP failure carries its status + server diagnostic so the caller can
 *  fall through to the next source instead of dead-ending. */
export async function routeFromEndpoint(origin, destination, token, profile = "driving-car") {
  if (token == null) {
    const { getCurrentIdToken } = await import("./firebaseApp.js");
    token = await getCurrentIdToken();
  }
  if (!token) throw Object.assign(new Error("Sign in is required to calculate a road route."), { failureCode: "auth_failed" });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ENDPOINT_TIMEOUT_MS);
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
  const [{ getFunctions, httpsCallable }, { app }] = await Promise.all([import("firebase/functions"), import("./firebaseApp.js")]);
  const functions = getFunctions(app);
  const callable = httpsCallable(functions, "cmtCalculateRoute", { timeout: CALLABLE_TIMEOUT_MS });
  const result = await callable({
    origin: { lat: Number(origin.lat), lng: Number(origin.lng) },
    destination: { lat: Number(destination.lat), lng: Number(destination.lng) },
    profile,
    ...(routeId ? { routeId } : {}),
  });
  return normaliseRoute(result?.data || result);
}

/**
 * Last automatic resort: the device asks a key-free OSRM server directly.
 *
 * Why this exists: every earlier attempt depends on CMT's own infrastructure
 * (the /api/route function, the cmtCalculateRoute callable, the Firebase
 * session token check, the deployment's provider quota). If any of that is
 * missing or broken the passenger could not get a distance at all — the
 * "road route could not be calculated" dead end. OSRM is key-free and
 * CORS-enabled, so the same real OpenStreetMap road route can still be
 * calculated. It is still a *measured* road route from a provider, never an
 * estimate or a straight line, and the provider is labelled on the result.
 * Only the two pins leave the device, exactly as they already do for place
 * search — no credentials, keys or account data are involved.
 */
export async function routeFromDirectProvider(origin, destination, profile = "driving-car") {
  if (!isOnline()) throw Object.assign(new Error("Device is offline"), { failureCode: "offline" });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DIRECT_PROVIDER_TIMEOUT_MS);
  try {
    const response = await fetch(osrmRouteUrl(origin, destination, profile), {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw Object.assign(new Error(`Road routing returned ${response.status}`), {
        status: response.status,
        failureCode: response.status === 429 ? "quota_exceeded" : "provider_error",
        diagnostic: { code: response.status === 429 ? "quota_exceeded" : "provider_error" },
      });
    }
    const data = await response.json();
    const route = parseOsrmRoute(data, profile);
    if (!route) {
      // OSRM reports NoRoute/NoSegment when the pins cannot join its road
      // network — a real answer ("no road here"), not a service failure.
      throw Object.assign(new Error("No road route between these pins"), {
        failureCode: "no_road_route",
        diagnostic: { code: "no_road_route", detail: String(data?.code || "") },
      });
    }
    return route;
  } catch (error) {
    if (error?.name === "AbortError") {
      throw Object.assign(new Error("Road routing timed out"), { failureCode: "timeout", diagnostic: { code: "timeout" } });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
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
  error: routeUnavailableMessage(failure),
});

const usableRoute = (route) => Boolean(route && !route.routeUnavailable
  && Number.isFinite(route.distanceKm) && route.distanceKm > 0
  && (route.distanceSource === "admin_verified" || Number.isFinite(route.durationMinutes)));

/**
 * Try each route source in order and return the first usable route.
 *
 * A source that throws AND a source that answers "unavailable" both fall
 * through to the next one. That is the fix for the original dead end: the
 * endpoint's own "routeUnavailable" answer counted as a success, so the
 * callable (and any other source) was never tried even when it could route.
 *
 * `attempts` is `[{ provider, load }]`; the return value is
 * `{ route, failures }` where `failures` is the ordered diagnostic list.
 */
export async function runRouteAttempts(attempts = []) {
  const failures = [];
  for (const attempt of attempts) {
    let result = null;
    try {
      result = await attempt.load();
    } catch (error) {
      failures.push(diagnosticFromError(error, "provider_error", attempt.provider));
      continue;
    }
    if (usableRoute(result)) return { route: result, failures };
    failures.push(result?.failure
      ? { ...result.failure, provider: result.failure.provider || attempt.provider }
      : { code: "provider_error", provider: attempt.provider, status: null, detail: "no usable road route in the response" });
  }
  return { route: null, failures };
}

/**
 * Road distance, geometry and estimated time for a journey.
 *
 * Sources, in order:
 *   1. the secure CMT endpoint (/api/route) — server-side provider chain,
 *   2. the Firebase callable cmtCalculateRoute — same chain, other host,
 *   3. a key-free OSRM server queried by the device — works even when CMT's
 *      own servers are missing, misconfigured or out of quota,
 *   4. an administrator-approved verified distance for these places/pins,
 *   5. the last real road route this device calculated for the same pins.
 * Every *automatic* source is a measured road route from a provider; nothing
 * here estimates, straight-lines or interpolates a distance or a journey
 * time. If no source applies the result is `routeUnavailable` with a null
 * distance, the full failure diagnostic, and reason-aware copy.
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
  try {
    const route = await routeRequest(key, async () => {
      const { route: usable, failures } = await runRouteAttempts([
        { provider: "cmt_routing_endpoint", load: () => routeFromEndpoint(origin, destination, undefined, profile) },
        { provider: "cmt_routing_callable", load: () => routeFromCallable(origin, destination, profile, routeId) },
        { provider: "osrm_public", load: () => routeFromDirectProvider(origin, destination, profile) },
      ]);
      if (!usable) {
        throw Object.assign(new Error("No road route could be calculated"), {
          failure: summariseRouteFailures(failures),
        });
      }
      return usable;
    });
    saveCachedRoute(origin, destination, route);
    return route;
  } catch (error) {
    const failure = error?.failure || diagnosticFromError(error, "provider_error");
    // Provider chain failed: an approved verified distance is the truthful
    // fallback for roads missing from provider databases.
    const approved = verified();
    if (approved) return approved;
    // The last real road route this device calculated for the same pins is a
    // truthful answer; without one the honest answer remains "unavailable".
    const saved = readCachedRoute(origin, destination);
    if (saved) return { ...saved, points: saved.points || [], provider: saved.provider || "saved_route" };
    return unavailableRoute(failure);
  }
}

