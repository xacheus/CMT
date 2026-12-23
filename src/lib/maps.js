import { GOOGLE_MAPS_KEY } from "./firebase";
import { haversineKm } from "./domain";

let googlePromise = null;
export function loadGoogleMaps() {
  if (window.google?.maps?.places) return Promise.resolve(window.google.maps);
  if (!GOOGLE_MAPS_KEY) return Promise.reject(new Error("Google Maps key is not configured"));
  if (!googlePromise) googlePromise = new Promise((resolve, reject) => {
    const existing = document.getElementById("cmt-google-maps");
    const script = existing || document.createElement("script");
    script.id = "cmt-google-maps";
    script.src = `https://maps.googleapis.com/maps/api/js?key=${GOOGLE_MAPS_KEY}&libraries=places`;
    script.async = true; script.defer = true;
    script.onload = () => window.google?.maps ? resolve(window.google.maps) : reject(new Error("Google Maps failed to load"));
    script.onerror = () => reject(new Error("Google Maps failed to load"));
    if (!existing) document.head.appendChild(script);
  });
  return googlePromise;
}

/** Real place search: Google Places when configured, otherwise OpenStreetMap Nominatim. */
export async function searchPlaces(text) {
  const q = text.trim(); if (!q) throw new Error("Enter a destination to search");
  if (GOOGLE_MAPS_KEY) {
    const maps = await loadGoogleMaps();
    return new Promise((resolve, reject) => {
      const service = new maps.places.PlacesService(document.createElement("div"));
      service.textSearch({ query: q }, (results, status) => {
        if (status !== maps.places.PlacesServiceStatus.OK) return reject(new Error("No places found for this search"));
        resolve(results.slice(0, 6).map((p) => ({ name: p.name || p.formatted_address || q, lat: p.geometry.location.lat(), lng: p.geometry.location.lng() })));
      });
    });
  }
  const response = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&q=${encodeURIComponent(q)}`, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error("Place search is temporarily unavailable; tap the map instead");
  const results = await response.json();
  if (!results.length) throw new Error("No places found; tap the map to set the destination");
  return results.map((p) => ({ name: p.display_name, lat: Number(p.lat), lng: Number(p.lon) }));
}

/** Route geometry and road distance/duration where a routing provider is available. */
export async function calculateRoute(origin, destination) {
  if (GOOGLE_MAPS_KEY) {
    try {
      const maps = await loadGoogleMaps();
      return await new Promise((resolve, reject) => {
        new maps.DirectionsService().route({ origin, destination, travelMode: maps.TravelMode.DRIVING }, (result, status) => {
          if (status !== "OK" || !result.routes?.length) return reject(new Error("No driving route found"));
          const route = result.routes[0], leg = route.legs.reduce((acc, l) => ({ distance: acc.distance + l.distance.value, duration: acc.duration + l.duration.value }), { distance: 0, duration: 0 });
          resolve({ points: route.overview_path.map((p) => ({ lat: p.lat(), lng: p.lng() })), distanceKm: leg.distance / 1000, durationMinutes: leg.duration / 60, source: "Google Directions" });
        });
      });
    } catch { /* fall through to a real OSM router, then a labelled estimate */ }
  }
  try {
    const coordinates = `${origin.lng},${origin.lat};${destination.lng},${destination.lat}`;
    const response = await fetch(`https://router.project-osrm.org/route/v1/driving/${coordinates}?overview=full&geometries=geojson`);
    if (!response.ok) throw new Error("Routing unavailable");
    const data = await response.json(), route = data.routes?.[0];
    if (!route) throw new Error("No route");
    return { points: route.geometry.coordinates.map(([lng, lat]) => ({ lat, lng })), distanceKm: route.distance / 1000, durationMinutes: route.duration / 60, source: "OpenStreetMap routing" };
  } catch {
    const km = haversineKm(origin, destination);
    return { points: [origin, destination], distanceKm: km, durationMinutes: Math.max(5, (km / 30) * 60), source: "straight-line estimate" };
  }
}
