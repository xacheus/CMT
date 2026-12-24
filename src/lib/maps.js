import { GOOGLE_MAPS_KEY } from "./env.js";
import { CHAMA_TOWN, nominatimViewbox } from "./geo.js";
import { searchDirectory } from "./locations.js";
import { createCachedRequest } from "./cache.js";
import { readCachedRoute, saveCachedRoute, searchLocalPlaces } from "./offlinePlaces.js";
import { isLowData, isOnline } from "./network.js";

let googlePromise = null;
const placeRequest = createCachedRequest(10 * 60 * 1000, 40);
const routeRequest = createCachedRequest(10 * 60 * 1000, 40);

export const ROUTE_UNAVAILABLE_MESSAGE = "The road route could not be calculated right now. Roads around Chama can be difficult, and we never estimate road distances or journey times. Check your pins, try again, or contact CMT support.";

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
    try { return await googlePlaceSearch(q); } catch { /* fall back to OSM place search */ }
  }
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
 * followed by Google Maps Places Autocomplete (restricted to Zambia, biased to
 * Chama town). Google place IDs are resolved with placeDetails on selection.
 */
export async function placePredictions(text, sessionToken = null, directory = null) {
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
      const seen = new Set(known.map((p) => p.name.toLowerCase()));
      const googleRows = predictions.slice(0, 8).map((p) => ({
        name: p.structured_formatting?.main_text || p.description || q,
        detail: p.structured_formatting?.secondary_text || "CMT place search",
        placeId: p.place_id,
        lat: null, lng: null,
        verified: false,
      })).filter((p) => !seen.has(p.name.toLowerCase()));
      return [...known, ...googleRows].slice(0, 8);
    } catch { /* use verified directory + OSM results below */ }
  }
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

/** Google's encoded polyline (routes.polyline.encodedPolyline) → {lat,lng}[]. */
export function decodePolyline(encoded) {
  if (!encoded || typeof encoded !== "string") return [];
  const points = [];
  let index = 0, lat = 0, lng = 0;
  while (index < encoded.length) {
    let shift = 0, result = 0, byte;
    do {
      if (index >= encoded.length) return points;
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    const dLat = (result & 1) ? ~(result >> 1) : (result >> 1);
    shift = 0; result = 0;
    do {
      if (index >= encoded.length) return points;
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    const dLng = (result & 1) ? ~(result >> 1) : (result >> 1);
    lat += dLat; lng += dLng;
    points.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return points;
}

function simplifyPoints(points, maxPoints) {
  if (points.length <= maxPoints) return points;
  return Array.from({ length: maxPoints }, (_, index) => points[Math.round((index * (points.length - 1)) / (maxPoints - 1))]);
}

/** Primary road-route provider: Google Maps Routes API (REST v2). */
export async function googleRoutesApi(origin, destination, apiKey = GOOGLE_MAPS_KEY) {
  if (!apiKey || !isOnline()) throw new Error("CMT road routing is not available");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const response = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": "routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline,routes.legs.distanceMeters,routes.legs.duration",
      },
      body: JSON.stringify({
        origin: { location: { latLng: { latitude: Number(origin.lat), longitude: Number(origin.lng) } } },
        destination: { location: { latLng: { latitude: Number(destination.lat), longitude: Number(destination.lng) } } },
        travelMode: "DRIVE",
        computeAlternativeRoutes: true,
        polylineQuality: "OVERVIEW",
        polylineEncoding: "ENCODED_POLYLINE",
        languageCode: "en",
        regionCode: "ZM",
      }),
    });
    if (!response.ok) throw new Error(`Road routing returned ${response.status}`);
    const data = await response.json();
    const routes = data.routes || [];
    if (!routes.length || !Number.isFinite(Number(routes[0].distanceMeters))) throw new Error("No road route found");
    const summarise = (r) => ({
      points: simplifyPoints(decodePolyline(r.polyline?.encodedPolyline), 100),
      distanceKm: Number(r.distanceMeters) / 1000,
      durationMinutes: parseFloat(r.duration || "0s") / 60,
    });
    return {
      ...summarise(routes[0]),
      source: "CMT road route",
      provider: "google_routes",
      alternatives: routes.slice(1, 3).map(summarise),
    };
  } finally {
    clearTimeout(timer);
  }
}

function summariseGoogleRoute(maps, route, origin, destination) {
  const leg = route.legs.reduce((acc, l) => ({ distance: acc.distance + l.distance.value, duration: acc.duration + l.duration.value }), { distance: 0, duration: 0 });
  const path = (route.overview_path || []).map((p) => ({ lat: p.lat(), lng: p.lng() }));
  return { points: simplifyPoints(path.length > 1 ? path : [origin, destination], 100), distanceKm: leg.distance / 1000, durationMinutes: leg.duration / 60 };
}

function googleDirectionsRoute(origin, destination) {
  return loadGoogleMaps().then((maps) => new Promise((resolve, reject) => {
    const request = { origin, destination, travelMode: maps.TravelMode.DRIVING, provideRouteAlternatives: true };
    if (maps.TrafficModel) request.drivingOptions = { departureTime: new Date(), trafficModel: maps.TrafficModel.BEST_GUESS };
    new maps.DirectionsService().route(request, (result, status) => {
      if (status !== "OK" || !result.routes?.length) return reject(new Error("No driving route found"));
      const [primary, ...rest] = result.routes;
      resolve({
        ...summariseGoogleRoute(maps, primary, origin, destination),
        source: "CMT road route (traffic-aware)",
        provider: "google_directions",
        alternatives: rest.slice(0, 2).map((r) => summariseGoogleRoute(maps, r, origin, destination)),
      });
    });
  }));
}

/** Real road routing from OpenStreetMap, used only when Google Maps cannot
 *  calculate a route (e.g. key not yet configured on the deployment). */
async function osrmRoute(origin, destination, lowData) {
  if (!isOnline()) throw new Error("Offline");
  const coordinates = `${origin.lng},${origin.lat};${destination.lng},${destination.lat}`;
  const overview = lowData ? "false" : "simplified";
  const alternatives = lowData ? "false" : "true";
  const data = await fetchJson(`https://router.project-osrm.org/route/v1/driving/${coordinates}?overview=${overview}&geometries=geojson&steps=false&alternatives=${alternatives}&continue-straight=true`);
  const route = data.routes?.[0];
  if (!route) throw new Error("No road route");
  const summarise = (r) => ({
    points: r.geometry?.coordinates?.length > 1
      ? simplifyPoints(r.geometry.coordinates.map(([lng, lat]) => ({ lat, lng })), lowData ? 20 : 100)
      : [],
    distanceKm: r.distance / 1000,
    durationMinutes: r.duration / 60,
  });
  return {
    ...summarise(route),
    source: "CMT road route (fallback map data)",
    provider: "osrm",
    alternatives: (data.routes || []).slice(1, 3).map(summarise),
  };
}

async function routeUncached(origin, destination, lowData) {
  if (GOOGLE_MAPS_KEY && !lowData) {
    try { return await googleRoutesApi(origin, destination); } catch { /* try Google JS Directions next */ }
    try { return await googleDirectionsRoute(origin, destination); } catch { /* try real OSM road routing next */ }
  } else if (GOOGLE_MAPS_KEY && lowData) {
    try { return await googleRoutesApi(origin, destination); } catch { /* low-data fallback */ }
  }
  return osrmRoute(origin, destination, lowData);
}

const pointKey = (p) => `${Number(p.lat).toFixed(5)},${Number(p.lng).toFixed(5)}`;

/**
 * Road route geometry, distance and duration. Never fabricates a road,
 * distance or travel time: when no provider returns a real road route,
 * `routeUnavailable` is true with NO distanceKm/durationMinutes, so no fare
 * can be quoted or booked. Previously calculated real routes are served from
 * the device cache while offline.
 */
export async function calculateRoute(origin, destination) {
  const lowData = isLowData();
  const key = `${lowData ? "low" : "full"}:${pointKey(origin)}:${pointKey(destination)}`;
  if (!isOnline()) {
    const saved = readCachedRoute(origin, destination);
    if (saved) return { ...saved, points: saved.points || [], provider: "saved_route" };
  }
  try {
    const route = await routeRequest(key, () => routeUncached(origin, destination, lowData));
    if (!Number.isFinite(route.distanceKm) || !Number.isFinite(route.durationMinutes) || route.distanceKm <= 0) {
      throw new Error("Incomplete road route");
    }
    if (!route.routeUnavailable) saveCachedRoute(origin, destination, route);
    return route;
  } catch {
    // Routing can be unreachable even while the browser still reports a
    // connection. The last real road route this device calculated for the
    // same pins is a truthful answer, so it is served instead of refusing
    // a quote the device can already support; without one the honest
    // answer remains "unavailable" — never a fabricated distance.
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
