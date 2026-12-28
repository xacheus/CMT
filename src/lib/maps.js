import { ROUTING_ENDPOINT } from "./env.js";
import { CHAMA_TOWN, nominatimViewbox } from "./geo.js";
import { searchDirectory } from "./locations.js";
import { createCachedRequest } from "./cache.js";
import { readCachedRoute, saveCachedRoute, searchLocalPlaces } from "./offlinePlaces.js";
import { isLowData, isOnline } from "./network.js";

const placeRequest = createCachedRequest(10 * 60 * 1000, 40);
const routeRequest = createCachedRequest(10 * 60 * 1000, 40);

export const ROUTE_UNAVAILABLE_MESSAGE = "The road route could not be calculated right now. Roads around Chama can be difficult, and we never estimate road distances or journey times. Check your pins, try again, or contact CMT support.";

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
 * use. The backend is the only source of distance/time: if it reports no
 * route, nothing is fabricated.
 */
export function normaliseRoute(route) {
  if (!route) return null;
  if (route.routeUnavailable) {
    return {
      routeUnavailable: true, points: [], distanceKm: null, durationMinutes: null,
      source: "unavailable", provider: route.provider || null, alternatives: [], error: route.error || ROUTE_UNAVAILABLE_MESSAGE,
    };
  }
  const points = Array.isArray(route.points) ? route.points : [];
  return {
    points,
    distanceKm: Number(route.distanceKm),
    durationMinutes: Number(route.durationMinutes),
    source: route.source || "CMT road route",
    provider: route.provider || "backend",
    alternatives: Array.isArray(route.alternatives) ? route.alternatives : [],
  };
}

/** Ask the secure server-side routing endpoint for a real road route. */
export async function routeFromEndpoint(origin, destination, token) {
  if (token == null) {
    const { getCurrentIdToken } = await import("./firebaseApp.js");
    token = await getCurrentIdToken();
  }
  if (!token) throw new Error("Sign in is required to calculate a road route.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const response = await fetch(ROUTING_ENDPOINT, {
      method: "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        origin: { lat: Number(origin.lat), lng: Number(origin.lng) },
        destination: { lat: Number(destination.lat), lng: Number(destination.lng) },
        profile: "driving-car",
      }),
    });
    if (response.status === 404 || response.status === 405) throw Object.assign(new Error("endpoint-absent"), { status: response.status });
    if (!response.ok) throw new Error(`Road routing returned ${response.status}`);
    const data = await response.json();
    return normaliseRoute(data);
  } finally {
    clearTimeout(timer);
  }
}

/** Fallback for Firebase-only deployments: the cmtCalculateRoute callable. */
async function routeFromCallable(origin, destination) {
  const [{ getFunctions }, { app }] = await Promise.all([import("firebase/functions"), import("./firebaseApp.js")]);
  const functions = getFunctions(app);
  const { httpsCallable } = await import("firebase/functions");
  const result = await httpsCallable(functions, "cmtCalculateRoute")({
    origin: { lat: Number(origin.lat), lng: Number(origin.lng) },
    destination: { lat: Number(destination.lat), lng: Number(destination.lng) },
    profile: "driving-car",
  });
  return normaliseRoute(result?.data || result);
}

const pointKey = (p) => `${Number(p.lat).toFixed(5)},${Number(p.lng).toFixed(5)}`;

/**
 * Road route geometry, distance and duration from the secure backend endpoint
 * (openrouteservice). Never fabricates a road, distance or travel time: when
 * no route can be calculated, `routeUnavailable` is true with NO
 * distanceKm/durationMinutes, so no fare can be quoted or booked. Previously
 * calculated real routes are served from the device cache while offline.
 */
export async function calculateRoute(origin, destination) {
  const key = `${pointKey(origin)}:${pointKey(destination)}`;
  if (!isOnline()) {
    const saved = readCachedRoute(origin, destination);
    if (saved) return { ...saved, points: saved.points || [], provider: "saved_route" };
  }
  try {
    const route = await routeRequest(key, async () => {
      try {
        return await routeFromEndpoint(origin, destination);
      } catch (endpointError) {
        // The HTTP endpoint may not be deployed on a Firebase-only host; try
        // the callable before giving up (never both against the provider).
        if (endpointError?.status === 404 || endpointError?.status === 405) {
          return await routeFromCallable(origin, destination);
        }
        throw endpointError;
      }
    });
    if (!route || route.routeUnavailable || !Number.isFinite(route.distanceKm) || !Number.isFinite(route.durationMinutes) || route.distanceKm <= 0) {
      throw new Error("Incomplete road route");
    }
    saveCachedRoute(origin, destination, route);
    return route;
  } catch {
    // Routing can be unreachable even while the browser still reports a
    // connection. The last real road route this device calculated for the
    // same pins is a truthful answer, so it is served instead of refusing a
    // quote the device can already support; without one the honest answer
    // remains "unavailable" — never a fabricated distance.
    const saved = readCachedRoute(origin, destination);
    if (saved) return { ...saved, points: saved.points || [], provider: "saved_route" };
    return {
      routeUnavailable: true,
      points: [],
      distanceKm: null,
      durationMinutes: null,
      source: "unavailable",
      provider: null,
      alternatives: [],
      error: ROUTE_UNAVAILABLE_MESSAGE,
    };
  }
}
