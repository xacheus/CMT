// CMT road-distance engine: pure helpers shared by the passenger app, the
// admin tools and the tests. No Firebase, no browser APIs, no provider SDKs.
//
// The engine distinguishes three things that must never be confused:
//   * "automatic"      — a real road route calculated by the routing
//                        provider from OpenStreetMap road data.
//   * "admin_verified" — a road distance an administrator measured in the
//                        field and approved (Chama has rural roads that are
//                        missing from provider databases).
//   * "gps_actual"     — the distance a driver actually travelled, summed
//                        from the GPS trace recorded during a live trip.
// A straight line between two pins is NONE of these and is never returned
// as a road distance here.
import { haversineKm } from "./money.js";

export const ROUTE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
export const ROUTE_FAILURE_CACHE_MS = 2 * 60 * 1000;
export const MAX_ROUTE_POINTS = 120;

/** Routing profiles by CMT vehicle/service category. The provider profile
 *  travels with every calculation so a bicycle is never silently routed as
 *  a car. Motorcycles use the driving profile (the primary provider has no
 *  motorcycle profile); the courier category keeps its own pricing. */
export const PROFILE_BY_CATEGORY = {
  car: "driving-car",
  moto: "driving-car",
  bicycle: "cycling-regular",
  delivery: "driving-car",
  delivery_moto: "driving-car",
  delivery_bicycle: "cycling-regular",
};
export const profileForCategory = (category) => PROFILE_BY_CATEGORY[category] || "driving-car";

/** Provider profiles accepted by the server-side endpoint (allowlist). */
export const SUPPORTED_PROFILES = ["driving-car", "cycling-regular", "cycling-road", "foot-walking"];
export const normaliseProfile = (profile) => (SUPPORTED_PROFILES.includes(profile) ? profile : "driving-car");

/** Public, key-free OSRM endpoints used when CMT's own serverless routing is
 *  unreachable (not deployed, misconfigured, out of quota, or blocked). The
 *  device asks the provider directly — no key and no secret is involved, so
 *  the "no provider key in the browser" rule still holds. */
export const PUBLIC_OSRM_BASE = "https://router.project-osrm.org";
export const OSRM_PROFILE = { "driving-car": "driving", "cycling-regular": "cycling", "cycling-road": "cycling", "foot-walking": "foot" };

/** OSRM route URL: `lng,lat;lng,lat` in the path (the order OSRM expects),
 *  simplified GeoJSON geometry so a low-data device is not sent a full trace. */
export function osrmRouteUrl(origin, destination, profile = "driving-car", base = PUBLIC_OSRM_BASE) {
  const osrmProfile = OSRM_PROFILE[normaliseProfile(profile)] || "driving";
  const coords = `${Number(origin.lng)},${Number(origin.lat)};${Number(destination.lng)},${Number(destination.lat)}`;
  return `${String(base || PUBLIC_OSRM_BASE).replace(/\/$/, "")}/route/v1/${osrmProfile}/${coords}?overview=simplified&geometries=geojson`;
}

const money2 = (n) => +Number(n || 0).toFixed(2);

/** 5,250 metres is 5.25 km. Metres are the provider's unit; kilometres are
 *  only a display/billing conversion of the same measured value. */
export const metresToKm = (metres) => money2(Number(metres) / 1000);

const validPoint = (p) => p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng))
  && Math.abs(Number(p.lat)) <= 90 && Math.abs(Number(p.lng)) <= 180;

/** Trim a recorded polyline to at most `max` evenly spaced points. */
export function simplifyPoints(points, max = MAX_ROUTE_POINTS) {
  const clean = (Array.isArray(points) ? points : []).filter(validPoint)
    .map((p) => ({ lat: Number(p.lat), lng: Number(p.lng) }));
  if (clean.length <= max) return clean;
  return Array.from({ length: max }, (_, i) => clean[Math.round((i * (clean.length - 1)) / (max - 1))]);
}

/**
 * Build the normalised CMT route object every surface (map, fares, admin)
 * consumes. `durationMinutes` is a separate, provider-estimated field and
 * may be null for administrator-verified distances that carry no measured
 * time; nothing here derives a distance from a duration or vice versa.
 */
export function buildRouteResult({
  distanceMetres, durationSeconds = null, points = [], provider = null, profile = "driving-car",
  source = "", distanceSource = "automatic", calculatedAt = null, alternatives = [],
} = {}) {
  const metres = Number(distanceMetres);
  const cleanPoints = simplifyPoints(points);
  if (!Number.isFinite(metres) || metres <= 0 || cleanPoints.length < 2) return null;
  const seconds = Number(durationSeconds);
  return {
    points: cleanPoints,
    distanceMetres: metres,
    distanceKm: +(metres / 1000).toFixed(4),

    displayDistanceKm: money2(metres / 1000),
    durationMinutes: Number.isFinite(seconds) && seconds > 0 ? money2(seconds / 60) : null,
    durationSeconds: Number.isFinite(seconds) && seconds > 0 ? seconds : null,
    source,
    provider,
    profile,
    distanceSource,
    calculatedAt: calculatedAt || new Date().toISOString(),
    alternatives: Array.isArray(alternatives) ? alternatives : [],
  };
}

/** Parse an OpenRouteService v2 GeoJSON directions response. Returns null
 *  when no usable road route is present — never a fabricated distance. */
export function parseOrsGeoJson(geojson, profile = "driving-car") {
  const features = geojson?.features || [];
  const summarise = (feature) => {
    const s = feature?.properties?.summary;
    const coords = feature?.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) return null;
    return buildRouteResult({
      distanceMetres: Number(s?.distance),
      durationSeconds: Number(s?.duration),
      points: coords.map(([lng, lat]) => ({ lat, lng })),
      provider: "openrouteservice",
      profile,
      source: "CMT road route",
      distanceSource: "automatic",
    });
  };
  const primary = features.length ? summarise(features[0]) : null;
  if (!primary) return null;
  return { ...primary, alternatives: features.slice(1, 3).map(summarise).filter(Boolean) };
}

/** Parse an OSRM route response (the key-free fallback provider). The
 *  request asks for simplified GeoJSON geometry so the map can draw it. */
export function parseOsrmRoute(json, profile = "driving-car") {
  const route = json?.routes?.[0];
  if (!route) return null;
  const coords = route.geometry?.coordinates;
  return buildRouteResult({
    distanceMetres: Number(route.distance),
    durationSeconds: Number(route.duration),
    points: Array.isArray(coords) ? coords.map(([lng, lat]) => ({ lat, lng })) : [],
    provider: "osrm",
    profile,
    source: "CMT road route",
    distanceSource: "automatic",
  });
}

/**
 * Classify why a routing attempt failed, in terms an administrator can act
 * on without ever exposing a secret. The provider's raw body is reduced to
 * a short sanitized snippet (API keys / tokens are stripped defensively).
 */
export function classifyRouteFailure({ status = null, body = "", error = null, provider = null } = {}) {
  const message = String(error?.message || error || "");
  const text = String(body || "").slice(0, 400);
  const combined = `${status || ""} ${message} ${text}`.toLowerCase();
  let code = "provider_error";
  if (/abort|timed?\s*out|timeout/.test(combined)) code = "timeout";
  else if (/not configured|no api key|missing.*key|not set|failed-precondition/.test(combined)) code = "routing_not_configured";
  else if (status === 401 || status === 403 || /invalid.*key|api key.*invalid|unauthori[sz]ed|forbidden/.test(combined)) {
    code = /quota|limit|exceeded/.test(combined) ? "quota_exceeded" : "provider_auth_failed";
  } else if (status === 429 || /quota|rate limit|too many requests|exceeded/.test(combined)) code = "quota_exceeded";
  // A provider that has data but no way to reach the pins is the common
  // rural-Chama case (a pin dropped off-road, or a road missing from
  // OpenStreetMap): openrouteservice answers "Could not find routable point"
  // (code 2010/2011), OSRM answers "NoRoute"/"NoSegment". Reporting it as a
  // generic provider error hid the one thing the passenger can fix — the pin.
  else if (status === 404 || /no route|noroute|no segment|nosegment|nonsegment|no path|not found|could not find|routable point|out of bounds|6004|2010|2011/.test(combined)) code = "no_road_route";
  else if (/fetch|network|econn|enotfound|getaddrinfo|ssl|socket|failed to parse url/.test(combined)) code = "network_error";
  const detail = text.replace(/[A-Za-z0-9_\-]{32,}/g, "[redacted]").replace(/\s+/g, " ").trim().slice(0, 200);
  return {
    code,
    provider: provider || null,
    status: Number.isFinite(Number(status)) ? Number(status) : null,
    retryable: ["timeout", "network_error", "provider_error", "quota_exceeded"].includes(code),
    detail: detail || message.replace(/[A-Za-z0-9_\-]{32,}/g, "[redacted]").slice(0, 200),
  };
}

/**
 * Collapse every failed routing attempt into one diagnostic the caller can
 * act on: the last attempt's code (the closest to the real network path),
 * a one-line summary naming each provider, and the full attempt list. An
 * attempt's `retryable` flag is honoured so a dead-end (no road at all) is
 * never presented as "try again".
 */
export function summariseRouteFailures(failures = []) {
  const attempts = (Array.isArray(failures) ? failures : []).filter(Boolean).map((failure) => ({
    code: failure.code || "provider_error",
    provider: failure.provider || null,
    status: Number.isFinite(Number(failure.status)) && failure.status !== null ? Number(failure.status) : null,
    detail: failure.detail ? String(failure.detail).slice(0, 200) : null,
  }));
  const last = attempts[attempts.length - 1] || null;
  return {
    code: last?.code || "provider_error",
    provider: last?.provider || null,
    status: last?.status ?? null,
    detail: attempts.map((a) => `${a.provider || "provider"}: ${a.code}${a.status ? ` (${a.status})` : ""}`).join("; ") || null,
    retryable: ["timeout", "network_error", "provider_error", "quota_exceeded"].includes(last?.code || "provider_error"),
    attempts,
  };
}

/**
 * The honest, reason-aware copy shown when no road distance could be
 * calculated. It never invents a distance or a journey time and it names the
 * thing the person can actually do: fix the pin, retry, or ask support to
 * verify the route. The technical code stays in the diagnostic for admins.
 */
export const ROUTE_UNAVAILABLE_COPY = {
  no_road_route: "No road route connects these two pins — a pin may be off the road network or that road may be missing from the map data. Move the destination pin onto a named road or place and try again.",
  offline: "CMT cannot calculate a road distance while this device is offline, and no saved or verified distance is stored for these pins. Try again once CMT is reachable.",
  auth_failed: "Your session expired, so the road distance could not be calculated. Sign in again and retry.",
  routing_not_configured: "Road routing is not set up on this CMT deployment, so no road distance can be calculated. Contact CMT support so an administrator can verify this route.",
  timeout: "CMT's road-distance service did not answer in time. Check your pins and try again in a moment.",
  network_error: "CMT's road-distance service could not be reached just now. Check your pins and try again in a moment.",
  quota_exceeded: "CMT's road-distance service is at its usage limit right now. Try again shortly, or contact CMT support so an administrator can verify this route.",
  provider_error: "The road-distance service is temporarily unavailable. Check your pins and try again, or contact CMT support — an administrator can verify this route for you.",
};

export function routeUnavailableMessage(failure = null) {
  const codes = [failure?.code, ...(Array.isArray(failure?.attempts) ? failure.attempts.map((a) => a?.code) : [])].filter(Boolean);
  // The first specific cause wins: a pin that cannot reach any road is more
  // actionable than a later provider timeout, so it outranks the network ones.
  const order = ["no_road_route", "offline", "auth_failed", "routing_not_configured", "quota_exceeded", "timeout", "network_error"];
  const key = order.find((code) => codes.includes(code)) || "provider_error";
  return `${ROUTE_UNAVAILABLE_COPY[key]} CMT never estimates road distances or journey times.`;
}

/** Normalised cache/directory key for a pin pair. Rounding to 5 decimal
 *  places (~1 m) means repeat lookups for the same pins never re-call the
 *  routing provider within the cache lifetime. */
export const pointKey = (p) => `${Number(p.lat).toFixed(5)},${Number(p.lng).toFixed(5)}`;
export const routeCacheKey = (origin, destination, profile = "driving-car") =>
  `${normaliseProfile(profile)}:${pointKey(origin)}:${pointKey(destination)}`;

export const isFresh = (calculatedAtMs, ttlMs = ROUTE_CACHE_TTL_MS, now = Date.now()) =>
  Number.isFinite(Number(calculatedAtMs)) && now - Number(calculatedAtMs) < ttlMs && now >= Number(calculatedAtMs) - 60000;

/**
 * Find an administrator-approved verified route for a journey.
 *
 * Matching is by explicit route id (inter-town journeys), by the
 * origin/destination place pair in either direction, or by both endpoint
 * coordinates within tolerance (admins may record a route from map pins
 * without directory places). A record only qualifies when it is approved,
 * carries a positive field-verified distance, and has not been suspended.
 * Pending/unverified records are deliberately invisible to passengers.
 */
export function findVerifiedRoute(routes, { origin, destination, routeId = null, originPlaceId = null, destinationPlaceId = null, toleranceKm = 0.75 } = {}) {
  const rows = (routes || []).filter((r) => r && r.active !== false
    && r.verificationStatus === "approved"
    && ["admin_verified", "verified"].includes(r.distanceSource || (r.verifiedDistanceKm ? "admin_verified" : ""))
    && Number(r.verifiedDistanceKm) > 0);
  const pick = rows.find((r) => routeId && r.id === routeId) || null;
  if (pick) return pick;
  const pairIds = (r, wantO, wantD) => wantO && wantD && (
    (r.originPlaceId === wantO && r.destinationPlaceId === wantD)
    || (r.originPlaceId === wantD && r.destinationPlaceId === wantO));
  const byPlaces = rows.find((r) => pairIds(r, originPlaceId, destinationPlaceId)) || null;
  if (byPlaces) return byPlaces;
  if (!validPoint(origin) || !validPoint(destination)) return null;
  return rows.find((r) => {
    const o = r.origin, d = r.destination;
    if (!validPoint(o) || !validPoint(d)) return false;
    const forward = haversineKm(origin, o) <= toleranceKm && haversineKm(destination, d) <= toleranceKm;
    const reverse = haversineKm(origin, d) <= toleranceKm && haversineKm(destination, o) <= toleranceKm;
    return forward || reverse;
  }) || null;
}

/** Turn an approved verified record into the same route shape the fare
 *  engine consumes, clearly labelled as administrator-verified. Geometry is
 *  empty unless the admin saved a drawn/calculated line — the distance is
 *  the approved measurement, never a line drawn between pins. */
export function verifiedRouteResult(record, { calculatedAt = null } = {}) {
  if (!record || record.verificationStatus !== "approved") return null;
  const km = Number(record.verifiedDistanceKm ?? record.distanceKm);
  if (!Number.isFinite(km) || km <= 0) return null;
  const mins = Number(record.verifiedDurationMinutes ?? record.durationMinutes);
  return {
    points: simplifyPoints(record.points || record.geometry || []),
    distanceMetres: Math.round(km * 1000),
    distanceKm: money2(km),
    displayDistanceKm: money2(km),
    durationMinutes: Number.isFinite(mins) && mins > 0 ? money2(mins) : null,
    durationSeconds: Number.isFinite(mins) && mins > 0 ? Math.round(mins * 60) : null,
    source: "CMT verified road distance",
    provider: "admin_verified",
    profile: record.profile || null,
    distanceSource: "admin_verified",
    verifiedRouteId: record.id || null,
    verificationStatus: "approved",
    calculatedAt: calculatedAt || record.verifiedAt || record.updatedAt || new Date().toISOString(),
    alternatives: [],
  };
}

/**
 * Actual travelled distance from a driver GPS trace recorded during a live
 * trip. Points are the driver's reported positions only (no interpolation,
 * no straight-line between pickup and destination): consecutive points are
 * summed with jitter filtering so a stationary phone does not accumulate
 * phantom kilometres. This is reported separately from — and never replaces
 * — the estimated/verified road distance the customer quoted.
 */
export function summariseGpsTrace(points = [], { minSegmentMetres = 5, maxAccuracyMetres = 65 } = {}) {
  const clean = (Array.isArray(points) ? points : [])
    .filter((p) => validPoint(p) && !(Number.isFinite(Number(p.accuracy)) && Number(p.accuracy) > maxAccuracyMetres))
    .map((p) => ({ lat: Number(p.lat), lng: Number(p.lng), at: Number(p.at) || 0, accuracy: Number(p.accuracy) || null }))
    .sort((a, b) => a.at - b.at);
  let metres = 0;
  let segments = 0;
  for (let i = 1; i < clean.length; i += 1) {
    const seg = haversineKm(clean[i - 1], clean[i]) * 1000;
    if (seg >= minSegmentMetres) { metres += seg; segments += 1; }
  }
  return {
    actualDistanceKm: money2(metres / 1000),
    actualDistanceMetres: Math.round(metres),
    pointCount: clean.length,
    segmentCount: segments,
    startedAt: clean.length ? clean[0].at || null : null,
    endedAt: clean.length ? clean[clean.length - 1].at || null : null,
    distanceSource: "gps_actual",
  };
}
