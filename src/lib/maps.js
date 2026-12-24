import { GOOGLE_MAPS_KEY } from "./env.js";
import { haversineKm } from "./domain";
import { CHAMA_TOWN, nominatimViewbox } from "./geo";
import { createCachedRequest } from "./cache";
import { readCachedRoute, saveCachedRoute, searchLocalPlaces } from "./offlinePlaces";
import { isLowData, isOnline } from "./network";

let googlePromise = null;
const placeRequest = createCachedRequest(10 * 60 * 1000, 40);
const routeRequest = createCachedRequest(10 * 60 * 1000, 40);

export function loadGoogleMaps() {
  if (window.google?.maps?.places) return Promise.resolve(window.google.maps);
  if (!GOOGLE_MAPS_KEY || !isOnline()) return Promise.reject(new Error("Map search is not available right now. Tap the map to set the location instead."));
  if (!googlePromise) googlePromise = new Promise((resolve, reject) => {
    const existing = document.getElementById("cmt-google-maps");
    const script = existing || document.createElement("script");
    script.id = "cmt-google-maps";
    script.src = `https://maps.googleapis.com/maps/api/js?key=${GOOGLE_MAPS_KEY}&libraries=places`;
    script.async = true;
    script.defer = true;
    script.onload = () => window.google?.maps ? resolve(window.google.maps) : reject(new Error("The map could not load. Tap the map to set the location instead."));
    script.onerror = () => reject(new Error("The map could not load. Tap the map to set the location instead."));
    if (!existing) document.head.appendChild(script);
  });
  return googlePromise;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One request with a hard timeout plus one jittered retry. Place search and
 * routing are the two calls most likely to hit a flaky mobile connection, and
 * a silent second attempt is far better than making the customer retype.
 */
async function fetchJson(url, { attempts = 2, timeoutMs = 8000 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { headers: { Accept: "application/json" }, signal: controller.signal });
      if (!response.ok) throw new Error("The location service is unavailable");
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

function googlePlaceSearch(q) {
  return loadGoogleMaps().then((maps) => new Promise((resolve, reject) => {
    const service = new maps.places.PlacesService(document.createElement("div"));
    // Bias results toward the Chama service area; results outside it can
    // still be returned when they genuinely match.
    service.textSearch({ query: q, location: new maps.LatLng(CHAMA_TOWN.lat, CHAMA_TOWN.lng), radius: 30000 }, (results, status) => {
      if (status !== maps.places.PlacesServiceStatus.OK || !results?.length) return reject(new Error("No places found for this search"));
      resolve(results.slice(0, 6).map((p) => ({
        name: p.name || p.formatted_address || q,
        lat: p.geometry.location.lat(),
        lng: p.geometry.location.lng(),
      })));
    });
  }));
}

async function searchUncached(q) {
  if (GOOGLE_MAPS_KEY) {
    try { return await googlePlaceSearch(q); } catch { /* use the lighter OSM provider as a fallback */ }
  }
  if (!isOnline()) {
    const local = searchLocalPlaces(q);
    if (local.length) return local;
    throw new Error("Place search is unavailable right now. Please try again in a moment.");
  }
  // Zambia-only results, soft-biased toward Chama town: a search for
  // "Chama Market" must not return a same-named place in another country.
  const limit = isLowData() ? 3 : 6;
  const data = await fetchJson(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=${limit}&countrycodes=zm&viewbox=${encodeURIComponent(nominatimViewbox())}&bounded=0&q=${encodeURIComponent(q)}`);
  if (!data.length) throw new Error("No places found; tap the map to set the destination");
  return data.map((p) => ({ name: p.display_name, lat: Number(p.lat), lng: Number(p.lon) }));
}

/** Real place search with a short-lived, private in-memory cache. */
export function searchPlaces(text) {
  const q = text.trim();
  if (!q) return Promise.reject(new Error("Enter a destination to search"));
  return placeRequest(q.toLocaleLowerCase(), () => searchUncached(q));
}

/**
 * Autocomplete suggestions for the search box.
 * With a Google key: Places Autocomplete predictions biased to the Chama
 * service area and restricted to Zambia (results carry a placeId; call
 * placeDetails to resolve coordinates on selection). Without a key: the
 * OpenStreetMap search above, which returns coordinates directly. Local
 * villages missing from both providers simply do not appear — the manual
 * map pin + saved places flow covers them; nothing is fabricated.
 */
export async function placePredictions(text, sessionToken = null) {
  const q = text.trim();
  if (!q) return [];
  if (GOOGLE_MAPS_KEY) {
    try {
      const maps = await loadGoogleMaps();
      const service = new maps.places.AutocompleteService();
      const request = {
        input: q,
        componentRestrictions: { country: "zm" },
        location: new maps.LatLng(CHAMA_TOWN.lat, CHAMA_TOWN.lng),
        radius: 50000,
      };
      if (sessionToken && maps.places.AutocompleteSessionToken) request.sessionToken = sessionToken;
      const predictions = await new Promise((resolve, reject) => {
        service.getPlacePredictions(request, (results, status) => {
          if (status === maps.places.PlacesServiceStatus.OK && results?.length) resolve(results);
          else if (status === maps.places.PlacesServiceStatus.ZERO_RESULTS) resolve([]);
          else reject(new Error("Place suggestions are unavailable"));
        });
      });
      return predictions.slice(0, 6).map((p) => ({
        name: p.structured_formatting?.main_text || p.description || q,
        detail: p.structured_formatting?.secondary_text || "",
        placeId: p.place_id,
        lat: null, lng: null,
      }));
    } catch { /* fall through to the OSM provider */ }
  }
  const results = await searchPlaces(q);
  return results.map((p) => ({ name: p.name.split(",")[0], detail: p.name, placeId: null, lat: p.lat, lng: p.lng }));
}

/** Resolve a Google placeId to coordinates (used after a prediction pick). */
export async function placeDetails(placeId) {
  const maps = await loadGoogleMaps();
  const service = new maps.places.PlacesService(document.createElement("div"));
  const place = await new Promise((resolve, reject) => {
    service.getDetails({ placeId, fields: ["name", "formatted_address", "geometry"] }, (result, status) => {
      if (status === maps.places.PlacesServiceStatus.OK && result?.geometry?.location) resolve(result);
      else reject(new Error("That place could not be loaded. Tap the map to set it instead."));
    });
  });
  return {
    name: place.formatted_address || place.name || "Selected place",
    lat: place.geometry.location.lat(),
    lng: place.geometry.location.lng(),
  };
}

function simplifyPoints(points, maxPoints) {
  if (points.length <= maxPoints) return points;
  return Array.from({ length: maxPoints }, (_, index) => points[Math.round((index * (points.length - 1)) / (maxPoints - 1))]);
}

function summariseGoogleRoute(maps, route, origin, destination) {
  const leg = route.legs.reduce((acc, l) => ({ distance: acc.distance + l.distance.value, duration: acc.duration + l.duration.value }), { distance: 0, duration: 0 });
  const path = (route.overview_path || []).map((p) => ({ lat: p.lat(), lng: p.lng() }));
  return { points: simplifyPoints(path.length > 1 ? path : [origin, destination], 100), distanceKm: leg.distance / 1000, durationMinutes: leg.duration / 60 };
}

function googleRoute(origin, destination) {
  return loadGoogleMaps().then((maps) => new Promise((resolve, reject) => {
    // Traffic-aware duration (best-guess model for leaving now) and up to
    // three route alternatives where Google has them. The primary route
    // stays routes[0] (Google's recommendation); the rest are surfaced as
    // `alternatives` so the UI can report that options exist.
    const request = { origin, destination, travelMode: maps.TravelMode.DRIVING, provideRouteAlternatives: true };
    if (maps.TrafficModel) request.drivingOptions = { departureTime: new Date(), trafficModel: maps.TrafficModel.BEST_GUESS };
    new maps.DirectionsService().route(request, (result, status) => {
      if (status !== "OK" || !result.routes?.length) return reject(new Error("No driving route found"));
      const [primary, ...rest] = result.routes;
      resolve({ ...summariseGoogleRoute(maps, primary, origin, destination), source: "CMT road route", alternatives: rest.slice(0, 2).map((r) => summariseGoogleRoute(maps, r, origin, destination)) });
    });
  }));
}

async function routeUncached(origin, destination, lowData) {
  if (GOOGLE_MAPS_KEY && !lowData) {
    try { return await googleRoute(origin, destination); } catch { /* try OSRM below */ }
  }
  if (!isOnline()) throw new Error("The route could not be calculated just now. Please try again in a moment.");
  const coordinates = `${origin.lng},${origin.lat};${destination.lng},${destination.lat}`;
  const overview = lowData ? "false" : "simplified";
  const alternatives = lowData ? "false" : "true";
  const data = await fetchJson(`https://router.project-osrm.org/route/v1/driving/${coordinates}?overview=${overview}&geometries=geojson&steps=false&alternatives=${alternatives}&continue-straight=true`);
  const route = data.routes?.[0];
  if (!route) throw new Error("No route");
  const summarise = (r) => {
    const coords = r.geometry?.coordinates || [];
    return {
      points: coords.length > 1 ? simplifyPoints(coords.map(([lng, lat]) => ({ lat, lng })), lowData ? 20 : 100) : [origin, destination],
      distanceKm: r.distance / 1000, durationMinutes: r.duration / 60,
    };
  };
  return { ...summarise(route), source: lowData ? "CMT route (low data)" : "CMT road route", alternatives: (data.routes || []).slice(1, 3).map(summarise) };
}

const pointKey = (p) => `${Number(p.lat).toFixed(5)},${Number(p.lng).toFixed(5)}`;

/** Road route geometry, distance and duration.
 *  When no provider has a road between the points we deliberately do NOT
 *  invent one: `routeUnavailable` is set, no polyline should be drawn as a
 *  road, and the distance is the clearly-labelled straight-line estimate
 *  used only for an indicative fare (the UI must say so). */
export async function calculateRoute(origin, destination) {
  const lowData = isLowData();
  const key = `${lowData ? "low" : "full"}:${pointKey(origin)}:${pointKey(destination)}`;
  if (!isOnline()) {
    const saved = readCachedRoute(origin, destination);
    if (saved) return saved;
  }
  try {
    const route = await routeRequest(key, () => routeUncached(origin, destination, lowData));
    if (!route.routeUnavailable) saveCachedRoute(origin, destination, route);
    return route;
  } catch {
    const km = haversineKm(origin, destination);
    return { points: [origin, destination], distanceKm: km, durationMinutes: Math.max(5, (km / 30) * 60), source: "No road route found — straight-line estimate only", routeUnavailable: true, alternatives: [] };
  }
}
