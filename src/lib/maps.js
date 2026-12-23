import { GOOGLE_MAPS_KEY } from "./firebase";
import { haversineKm } from "./domain";
import { createCachedRequest } from "./cache";
import { isLowData, isOnline } from "./network";

let googlePromise = null;
const placeRequest = createCachedRequest(10 * 60 * 1000, 40);
const routeRequest = createCachedRequest(10 * 60 * 1000, 40);

export function loadGoogleMaps() {
  if (window.google?.maps?.places) return Promise.resolve(window.google.maps);
  if (!GOOGLE_MAPS_KEY) return Promise.reject(new Error("Google Maps key is not configured"));
  if (!googlePromise) googlePromise = new Promise((resolve, reject) => {
    const existing = document.getElementById("cmt-google-maps");
    const script = existing || document.createElement("script");
    script.id = "cmt-google-maps";
    script.src = `https://maps.googleapis.com/maps/api/js?key=${GOOGLE_MAPS_KEY}&libraries=places`;
    script.async = true;
    script.defer = true;
    script.onload = () => window.google?.maps ? resolve(window.google.maps) : reject(new Error("Google Maps failed to load"));
    script.onerror = () => reject(new Error("Google Maps failed to load"));
    if (!existing) document.head.appendChild(script);
  });
  return googlePromise;
}

async function fetchJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(url, { headers: { Accept: "application/json" }, signal: controller.signal });
    if (!response.ok) throw new Error("The location service is unavailable");
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function googlePlaceSearch(q) {
  return loadGoogleMaps().then((maps) => new Promise((resolve, reject) => {
    const service = new maps.places.PlacesService(document.createElement("div"));
    service.textSearch({ query: q }, (results, status) => {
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
  if (!isOnline()) throw new Error("You are offline. Reconnect to search for places.");
  const data = await fetchJson(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&q=${encodeURIComponent(q)}`);
  if (!data.length) throw new Error("No places found; tap the map to set the destination");
  return data.map((p) => ({ name: p.display_name, lat: Number(p.lat), lng: Number(p.lon) }));
}

/** Real place search with a short-lived, private in-memory cache. */
export function searchPlaces(text) {
  const q = text.trim();
  if (!q) return Promise.reject(new Error("Enter a destination to search"));
  return placeRequest(q.toLocaleLowerCase(), () => searchUncached(q));
}

function simplifyPoints(points, maxPoints) {
  if (points.length <= maxPoints) return points;
  return Array.from({ length: maxPoints }, (_, index) => points[Math.round((index * (points.length - 1)) / (maxPoints - 1))]);
}

function googleRoute(origin, destination) {
  return loadGoogleMaps().then((maps) => new Promise((resolve, reject) => {
    new maps.DirectionsService().route({ origin, destination, travelMode: maps.TravelMode.DRIVING }, (result, status) => {
      if (status !== "OK" || !result.routes?.length) return reject(new Error("No driving route found"));
      const route = result.routes[0];
      const leg = route.legs.reduce((acc, l) => ({ distance: acc.distance + l.distance.value, duration: acc.duration + l.duration.value }), { distance: 0, duration: 0 });
      const path = (route.overview_path || []).map((p) => ({ lat: p.lat(), lng: p.lng() }));
      resolve({ points: simplifyPoints(path.length > 1 ? path : [origin, destination], 100), distanceKm: leg.distance / 1000, durationMinutes: leg.duration / 60, source: "Google Directions" });
    });
  }));
}

async function routeUncached(origin, destination, lowData) {
  if (GOOGLE_MAPS_KEY && !lowData) {
    try { return await googleRoute(origin, destination); } catch { /* try OSRM below */ }
  }
  if (!isOnline()) throw new Error("You are offline");
  const coordinates = `${origin.lng},${origin.lat};${destination.lng},${destination.lat}`;
  const overview = lowData ? "false" : "simplified";
  const data = await fetchJson(`https://router.project-osrm.org/route/v1/driving/${coordinates}?overview=${overview}&geometries=geojson&steps=false&alternatives=false`);
  const route = data.routes?.[0];
  if (!route) throw new Error("No route");
  const coordinatesOnRoute = route.geometry?.coordinates || [];
  const points = coordinatesOnRoute.length > 1
    ? simplifyPoints(coordinatesOnRoute.map(([lng, lat]) => ({ lat, lng })), lowData ? 20 : 100)
    : [origin, destination];
  return { points, distanceKm: route.distance / 1000, durationMinutes: route.duration / 60, source: lowData ? "OpenStreetMap low-data route" : "OpenStreetMap routing" };
}

const pointKey = (p) => `${Number(p.lat).toFixed(5)},${Number(p.lng).toFixed(5)}`;

/** Route geometry and road distance/duration, with a labelled offline estimate. */
export async function calculateRoute(origin, destination) {
  const lowData = isLowData();
  const key = `${lowData ? "low" : "full"}:${pointKey(origin)}:${pointKey(destination)}`;
  try {
    return await routeRequest(key, () => routeUncached(origin, destination, lowData));
  } catch {
    const km = haversineKm(origin, destination);
    return { points: [origin, destination], distanceKm: km, durationMinutes: Math.max(5, (km / 30) * 60), source: "straight-line estimate" };
  }
}
