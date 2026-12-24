// CMT service geography: Chama District, Zambia.
//
// CHAMA_TOWN is the verified position of Chama *town* (the district
// headquarters): the OpenStreetMap town node for "Chama, Chama District,
// Eastern Province, Zambia" (-11.2163888, 33.1586173), within 700 m of the
// GeoNames town point (-11.21303, 33.15210, Mindat feature 920901) and
// Wikipedia's -11.217, 33.150.
// It is the map centre, place-search bias and default service-area centre.
// It is NOT the centroid of Chama District and NOT a device location:
// passenger/driver GPS always wins when available, and the map only falls
// back to this point when GPS is unavailable or refused.
//
// The previous hard-coded value (-11.8333, 31.9167) was roughly 140 km west
// of Chama town and has been removed everywhere; tests/geo.test.js guards
// against it coming back.
import { haversineKm } from "./money.js";

export const CHAMA_TOWN = { lat: -11.2163888, lng: 33.1586173, name: "Chama Town", country: "ZM" };

/** Default launch service area. Admins can add more areas (other districts
 *  and provinces) in Admin -> Pricing & service areas without code changes. */
export const DEFAULT_SERVICE_AREA = {
  name: "Chama District",
  lat: CHAMA_TOWN.lat,
  lng: CHAMA_TOWN.lng,
  radiusKm: 20,
  active: true,
};

/** Rough Zambia bounding box (WGS 84) used to reject impossible coordinates. */
export const ZAMBIA_BOUNDS = { minLat: -18.1, maxLat: -8.0, minLng: 21.9, maxLng: 33.7 };

export const isValidCoordinate = (p) =>
  !!p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng)) &&
  Math.abs(Number(p.lat)) <= 90 && Math.abs(Number(p.lng)) <= 180;

export const isInZambia = (p) =>
  isValidCoordinate(p) &&
  p.lat >= ZAMBIA_BOUNDS.minLat && p.lat <= ZAMBIA_BOUNDS.maxLat &&
  p.lng >= ZAMBIA_BOUNDS.minLng && p.lng <= ZAMBIA_BOUNDS.maxLng;

export const distanceToChamaKm = (p) => (isValidCoordinate(p) ? haversineKm(CHAMA_TOWN, p) : Infinity);

/** Is a point inside the default launch area (Chama town + 20 km)? */
export const isNearChama = (p, radiusKm = DEFAULT_SERVICE_AREA.radiusKm) => distanceToChamaKm(p) <= radiusKm;

/** OpenStreetMap search bias: soft-bias results toward the Chama service area
 *  while still allowing results elsewhere in Zambia. */
export const nominatimViewbox = (spanLat = 1.1, spanLng = 1.1) =>
  `${CHAMA_TOWN.lng - spanLng},${CHAMA_TOWN.lat + spanLat},${CHAMA_TOWN.lng + spanLng},${CHAMA_TOWN.lat - spanLat}`;

/** Google Maps universal directions link (works with no API key, on web and
 *  in the Google Maps app). Origin is omitted when unknown so the device's
 *  own GPS is used. Used by driver "Navigate" buttons. */
export function directionsUrl(origin, destination, { mode = "driving" } = {}) {
  if (!isValidCoordinate(destination)) return "";
  const params = new URLSearchParams({ api: "1", destination: `${destination.lat},${destination.lng}`, travelmode: mode });
  if (isValidCoordinate(origin)) params.set("origin", `${origin.lat},${origin.lng}`);
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

export { haversineKm };
