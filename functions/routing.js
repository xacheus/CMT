// Firebase Cloud Function: secure road-routing — the CMT road-distance engine.
//
// The browser never calls a routing provider directly and never holds a
// provider key. It calls this callable, which verifies the caller's Firebase
// ID token, reads the openrouteservice key from Firebase Secret Manager,
// calculates a REAL road route over OpenStreetMap road data through a
// provider chain (openrouteservice, then a key-free OSRM fallback), caches
// successful calculations in Firestore `route_cache`, and finally falls
// back to an administrator-approved verified route distance when no provider
// can route the pins. When nothing can route it returns
// `routeUnavailable: true` with a structured `failure` diagnostic — never a
// fabricated distance or time.
//
// Root cause of the original dead end: a missing secret threw
// failed-precondition, the client only tried this callable on 404/405, and
// provider errors were swallowed into one generic message with no log.
//
// Configure:
//   firebase functions:secrets:set OPENROUTESERVICE_API_KEY
//   firebase deploy --only functions
// (OSRM_BASE_URL may override the fallback provider; a plain
// OPENROUTESERVICE_API_KEY env var is accepted as a key fallback.)
//
// This is the Firebase-hosted counterpart of api/route.js (Vercel).

const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");

const orsApiKey = defineSecret("OPENROUTESERVICE_API_KEY");

/**
 * The primary provider key is OPTIONAL: the key-free OSRM fallback is what
 * makes routing work on a deployment that has not bought a key yet. Reading a
 * Secret Manager parameter that was never given a value throws, and that
 * throw used to abort the whole callable before the fallback could run — the
 * exact "road route could not be calculated" dead end. Read it defensively.
 */
function readOrsKey() {
  const clean = (value) => String(value || "").trim().replace(/^["']|["']$/g, "");
  try {
    const fromSecret = clean(orsApiKey.value());
    if (fromSecret) return fromSecret;
  } catch { /* secret parameter unset on this deployment: fall through */ }
  return clean(process.env.OPENROUTESERVICE_API_KEY);
}

// See api/route.js: the public API is migrating to api.heigit.org. Try the
// legacy host first (existing keys/deployments keep working), then the new one.
const ORS_BASES = [
  "https://api.openrouteservice.org/v2/directions",
  "https://api.heigit.org/openrouteservice/v2/directions",
];
const orsBaseUrls = () => {
  const configured = clean(process.env.ORS_BASE_URL);
  return (configured ? [configured] : ORS_BASES).map((base) => String(base).replace(/\/$/, ""));
};
const DEFAULT_OSRM_BASE = "https://router.project-osrm.org";
const MAX_POINTS = 120;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const FAILURE_CACHE_TTL_MS = 2 * 60 * 1000;
const SUPPORTED_PROFILES = ["driving-car", "cycling-regular", "cycling-road", "foot-walking"];
const OSRM_PROFILE = { "driving-car": "driving", "cycling-regular": "cycling", "cycling-road": "cycling", "foot-walking": "foot" };

const normaliseProfile = (profile) => (SUPPORTED_PROFILES.includes(profile) ? profile : "driving-car");
const money2 = (n) => +Number(n || 0).toFixed(2);

function buildOrsRequest(origin, destination) {
  return {
    coordinates: [[Number(origin.lng), Number(origin.lat)], [Number(destination.lng), Number(destination.lat)]],
    instructions: "false",
    geometry_simplify: true,
  };
}

function simplify(points, max) {
  if (!Array.isArray(points) || points.length <= max) return points || [];
  return Array.from({ length: max }, (_, i) => points[Math.round((i * (points.length - 1)) / (max - 1))]);
}

function toRouteResult({ distanceMetres, durationSeconds, coordinates, provider, profile }) {
  const metres = Number(distanceMetres);
  const seconds = Number(durationSeconds);
  if (!Number.isFinite(metres) || metres <= 0 || !Number.isFinite(seconds) || seconds <= 0
    || !Array.isArray(coordinates) || coordinates.length < 2) return null;
  return {
    points: simplify(coordinates.map(([lng, lat]) => ({ lat: Number(lat), lng: Number(lng) }))
      .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng)), MAX_POINTS),
    distanceMetres: metres,
    distanceKm: +(metres / 1000).toFixed(4),

    displayDistanceKm: money2(metres / 1000),
    durationMinutes: money2(seconds / 60),
    durationSeconds: seconds,
    source: "CMT road route",
    provider,
    profile: normaliseProfile(profile),
    distanceSource: "automatic",
    calculatedAt: new Date().toISOString(),
    alternatives: [],
  };
}

function parseOrsGeoJson(geojson, profile = "driving-car") {
  const features = geojson?.features || [];
  const summarise = (feature) => toRouteResult({
    distanceMetres: feature?.properties?.summary?.distance,
    durationSeconds: feature?.properties?.summary?.duration,
    coordinates: feature?.geometry?.coordinates,
    provider: "openrouteservice",
    profile,
  });
  const primary = features.length ? summarise(features[0]) : null;
  if (!primary) return null;
  return { ...primary, alternatives: features.slice(1, 3).map(summarise).filter(Boolean) };
}

function parseOsrmRoute(json, profile = "driving-car") {
  const route = json?.routes?.[0];
  return toRouteResult({
    distanceMetres: route?.distance,
    durationSeconds: route?.duration,
    coordinates: route?.geometry?.coordinates,
    provider: "osrm",
    profile,
  });
}

function classifyRouteFailure({ status = null, body = "", error = null, provider = null } = {}) {
  const message = String(error?.message || error || "");
  const text = String(body || "").slice(0, 400);
  const combined = `${status || ""} ${message} ${text}`.toLowerCase();
  let code = "provider_error";
  if (/abort|timed?\s*out|timeout/.test(combined)) code = "timeout";
  else if (/not configured|no api key|missing.*key|not set|failed-precondition/.test(combined)) code = "routing_not_configured";
  else if (status === 401 || status === 403 || /invalid.*key|api key.*invalid|unauthori[sz]ed|forbidden/.test(combined)) {
    code = /quota|limit|exceeded/.test(combined) ? "quota_exceeded" : "provider_auth_failed";
  } else if (status === 429 || /quota|rate limit|too many requests|exceeded/.test(combined)) code = "quota_exceeded";
  // "No road at these pins" is a real answer, not a service fault: ORS says
  // "Could not find routable point" (2010/2011), OSRM says NoRoute/NoSegment.
  else if (status === 404 || /no route|noroute|no segment|nosegment|nonsegment|no path|not found|could not find|routable point|out of bounds|6004|2010|2011/.test(combined)) code = "no_road_route";
  else if (/fetch|network|econn|enotfound|getaddrinfo|ssl|socket|failed to parse url/.test(combined)) code = "network_error";
  const sanitize = (s) => String(s).replace(/[A-Za-z0-9_\-]{32,}/g, "[redacted]").replace(/\s+/g, " ").trim().slice(0, 200);
  return {
    code,
    provider: provider || null,
    status: Number.isFinite(Number(status)) ? Number(status) : null,
    retryable: ["timeout", "network_error", "provider_error", "quota_exceeded"].includes(code),
    detail: sanitize(text) || sanitize(message),
  };
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function tryOrs(origin, destination, profile, apiKey, base = ORS_BASES[0]) {
  try {
    const response = await fetchWithTimeout(`${String(base).replace(/\/$/, "")}/${normaliseProfile(profile)}/geojson`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: apiKey },
      body: JSON.stringify(buildOrsRequest(origin, destination)),
    }, 6500);
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      return { failure: classifyRouteFailure({ status: response.status, body: detail, provider: "openrouteservice" }) };
    }
    const route = parseOrsGeoJson(await response.json(), profile);
    if (!route) return { failure: classifyRouteFailure({ status: 200, body: "empty or malformed provider response", provider: "openrouteservice" }) };
    return { route };
  } catch (error) {
    return { failure: classifyRouteFailure({ error, provider: "openrouteservice" }) };
  }
}

async function tryOsrm(origin, destination, profile, base) {
  try {
    const osrmProfile = OSRM_PROFILE[normaliseProfile(profile)] || "driving";
    const coords = `${Number(origin.lng)},${Number(origin.lat)};${Number(destination.lng)},${Number(destination.lat)}`;
    const url = `${String(base).replace(/\/$/, "")}/route/v1/${osrmProfile}/${coords}?overview=simplified&geometries=geojson`;
    const response = await fetchWithTimeout(url, { headers: { Accept: "application/json" } }, 4500);
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      return { failure: classifyRouteFailure({ status: response.status, body: detail, provider: "osrm" }) };
    }
    const data = await response.json();
    const route = parseOsrmRoute(data, profile);
    if (!route) return { failure: classifyRouteFailure({ status: 200, body: data?.code || "no route in provider response", provider: "osrm" }) };
    return { route };
  } catch (error) {
    return { failure: classifyRouteFailure({ error, provider: "osrm" }) };
  }
}

const validPoint = (p) => p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng))
  && Math.abs(Number(p.lat)) <= 90 && Math.abs(Number(p.lng)) <= 180;
const pointKey = (p) => `${Number(p.lat).toFixed(5)},${Number(p.lng).toFixed(5)}`;
const cacheKey = (origin, destination, profile) => `${normaliseProfile(profile)}:${pointKey(origin)}:${pointKey(destination)}`;

function haversineKm(a, b) {
  const R = 6371, dLat = ((b.lat - a.lat) * Math.PI) / 180, dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Administrator-approved verified distance for these pins, if one exists.
 *  Best-effort: any lookup problem simply means "no verified fallback". */
async function verifiedFallback(db, origin, destination, routeId) {
  try {
    let record = null;
    if (routeId) {
      const snap = await db.doc(`routes/${routeId}`).get();
      if (snap.exists()) record = { id: snap.id, ...snap.data() };
    }
    if (!record || record.verificationStatus !== "approved") {
      const snap = await db.collection("routes").where("verificationStatus", "==", "approved").limit(200).get();
      const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .filter((r) => r.active !== false && Number(r.verifiedDistanceKm) > 0);
      record = rows.find((r) => {
        if (!validPoint(r.origin) || !validPoint(r.destination)) return false;
        const forward = haversineKm(origin, r.origin) <= 0.75 && haversineKm(destination, r.destination) <= 0.75;
        const reverse = haversineKm(origin, r.destination) <= 0.75 && haversineKm(destination, r.origin) <= 0.75;
        return forward || reverse;
      }) || null;
    }
    if (!record || record.verificationStatus !== "approved" || record.active === false) return null;
    const km = Number(record.verifiedDistanceKm);
    if (!Number.isFinite(km) || km <= 0) return null;
    const mins = Number(record.verifiedDurationMinutes ?? record.durationMinutes);
    return {
      points: Array.isArray(record.points) ? record.points : [],
      distanceMetres: Math.round(km * 1000),
      distanceKm: money2(km),
      displayDistanceKm: money2(km),
      durationMinutes: Number.isFinite(mins) && mins > 0 ? money2(mins) : null,
      durationSeconds: Number.isFinite(mins) && mins > 0 ? Math.round(mins * 60) : null,
      source: "CMT verified road distance",
      provider: "admin_verified",
      profile: record.profile || null,
      distanceSource: "admin_verified",
      verifiedRouteId: record.id,
      verificationStatus: "approved",
      calculatedAt: new Date().toISOString(),
      alternatives: [],
    };
  } catch {
    return null;
  }
}

exports.cmtCalculateRoute = onCall({ secrets: [orsApiKey] }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in required to calculate a road route.");
  const { origin, destination, routeId = null } = request.data || {};
  const profile = normaliseProfile(request.data?.profile || "driving-car");
  if (!validPoint(origin) || !validPoint(destination)) {
    throw new HttpsError("invalid-argument", "Valid pickup and destination coordinates are required");
  }

  const db = admin.firestore();
  const key = cacheKey(origin, destination, profile);
  const cacheRef = db.doc(`route_cache/${key}`);
  try {
    const snap = await cacheRef.get();
    if (snap.exists()) {
      const data = snap.data();
      const at = data.calculatedAtMs || data.createdAt?.toMillis?.() || 0;
      if (data.routeUnavailable && Date.now() - at < FAILURE_CACHE_TTL_MS) return { ...data, fromCache: true };
      if (data.distanceKm != null && Date.now() - at < CACHE_TTL_MS) return { ...data, fromCache: true };
    }
  } catch { /* cache read is best-effort; a miss just recalculates */ }

  const attempts = [];
  const logFailure = (failure) => {
    attempts.push(failure);
    console.error(JSON.stringify({
      event: "route.provider_failed", provider: failure.provider, code: failure.code,
      status: failure.status, profile, route: key,
    }));
  };

  const apiKey = readOrsKey();
  if (apiKey) {
    let lastFailure = null;
    for (const base of orsBaseUrls()) {
      const { route, failure } = await tryOrs(origin, destination, profile, apiKey, base);
      if (route) {
        try {
          await cacheRef.set({ ...route, profile, calculatedAtMs: Date.now(), createdAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
        } catch { /* caching is best-effort */ }
        return res.status(200).json(route);
      }
      lastFailure = failure;
      // A bad key or a retired host on one base says nothing about the other;
      // "no road here" is the same answer on every host, so stop early.
      if (failure.code === "no_road_route") break;
    }
    logFailure(lastFailure);
  } else {
    logFailure(classifyRouteFailure({
      provider: "openrouteservice",
      body: "OPENROUTESERVICE_API_KEY is not set in Firebase Secret Manager; using the key-free fallback provider",
    }));
  }

  const osrmBase = process.env.OSRM_BASE_URL || DEFAULT_OSRM_BASE;
  const fallback = await tryOsrm(origin, destination, profile, osrmBase);
  if (fallback.route) {
    try {
      await cacheRef.set({ ...fallback.route, profile, calculatedAtMs: Date.now(), createdAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
    } catch { /* caching is best-effort */ }
    return fallback.route;
  }
  logFailure(fallback.failure);

  const verified = await verifiedFallback(db, origin, destination, routeId);
  if (verified) return verified;

  const unavailable = {
    routeUnavailable: true, points: [], distanceKm: null, distanceMetres: null, displayDistanceKm: null,
    durationMinutes: null, durationSeconds: null, source: "unavailable", provider: null,
    distanceSource: "unavailable", profile, calculatedAt: new Date().toISOString(), alternatives: [],
    failure: {
      code: attempts[attempts.length - 1]?.code || "provider_error",
      attempts,
      detail: attempts.map((a) => `${a.provider}: ${a.code}${a.status ? ` (${a.status})` : ""}`).join("; "),
    },
    error: "The road route could not be calculated right now. Check your pins and try again, or contact CMT support — CMT never estimates road distances or journey times.",
  };
  try {
    await cacheRef.set({ ...unavailable, calculatedAtMs: Date.now(), createdAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
  } catch { /* caching is best-effort */ }
  return unavailable;
});

// Exported for functions/test/routing.test.js (pure helpers, no I/O).
module.exports._test = { buildOrsRequest, parseOrsGeoJson, parseOsrmRoute, classifyRouteFailure, normaliseProfile, readOrsKey };
