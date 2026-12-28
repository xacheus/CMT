// Vercel serverless road-routing endpoint — the CMT road-distance engine.
//
// The browser never calls a routing provider directly and never holds a
// provider key. It posts pickup/destination here; this function verifies the
// caller's Firebase ID token, then calculates a REAL road route over
// OpenStreetMap road data through a provider chain:
//   1. openrouteservice (primary, when OPENROUTESERVICE_API_KEY is set)
//   2. OSRM (key-free fallback; OSRM_BASE_URL can point at a self-hosted
//      instance with cycling/foot profiles)
// When every provider fails it returns `routeUnavailable: true`, NO
// distance/time, and a structured `failure` diagnostic (provider, HTTP
// status, classified code, sanitized detail) so the actual technical
// reason is logged server-side and shown to administrators — never a
// fabricated road distance. The client then applies the verified-route
// fallback (administrator-approved distances) on its side.
//
// Root cause of the original "route could not be calculated" dead end:
// a missing server key returned 503, the client only fell through to its
// second endpoint on 404/405, and every provider error was swallowed into
// the same generic message. The chain + diagnostics below fix all three.
//
// Configure on Vercel (server-only, Production + Preview):
//   OPENROUTESERVICE_API_KEY   (free plan key from openrouteservice.org)
//   OSRM_BASE_URL              (optional, default https://router.project-osrm.org)
// The Firebase callable cmtCalculateRoute mirrors this for Firebase hosts.

// openrouteservice moved its public API to HeiGIT (api.heigit.org). The legacy
// host still answers but with a reduced quota, and the provider has announced
// its retirement. Both are tried, in order, so a key keeps working through the
// migration; ORS_BASE_URL overrides the list entirely (self-hosted, staging).
const ORS_BASES = [
  "https://api.openrouteservice.org/v2/directions",
  "https://api.heigit.org/openrouteservice/v2/directions",
];

/** The openrouteservice bases this deployment will try, in order. */
export function orsBaseUrls(env = {}) {
  const configured = clean(env.ORS_BASE_URL);
  const bases = configured ? [configured] : ORS_BASES;
  return bases.map((base) => String(base).replace(/\/$/, ""));
}
const DEFAULT_OSRM_BASE = "https://router.project-osrm.org";
const MAX_POINTS = 120;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const FAILURE_CACHE_TTL_MS = 30 * 1000;
const CACHE_MAX = 200;
// Provider budgets. The whole chain (auth lookup + openrouteservice + OSRM)
// must finish inside the serverless function's execution limit: the original
// 8 s + 6 s pair plus auth could exceed the default 10 s Vercel ceiling, so
// the function was killed before the fallback ran and the browser saw only a
// generic failure. vercel.json raises maxDuration and these budgets fit it.
const AUTH_TIMEOUT_MS = 5000;
const ORS_TIMEOUT_MS = 6500;
const OSRM_TIMEOUT_MS = 4500;
const SUPPORTED_PROFILES = ["driving-car", "cycling-regular", "cycling-road", "foot-walking"];
const OSRM_PROFILE = { "driving-car": "driving", "cycling-regular": "cycling", "cycling-road": "cycling", "foot-walking": "foot" };

const clean = (value) => {
  if (value === undefined || value === null) return "";
  let v = String(value).trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) v = v.slice(1, -1).trim();
  return v;
};
const normaliseProfile = (profile) => (SUPPORTED_PROFILES.includes(profile) ? profile : "driving-car");
const money2 = (n) => +Number(n || 0).toFixed(2);

/** openrouteservice v2 directions URL — the profile belongs in the path. */
export function orsDirectionsUrl(profile = "driving-car", base = ORS_BASES[0]) {
  return `${String(base).replace(/\/$/, "")}/${normaliseProfile(profile)}/geojson`;
}

/** Build the openrouteservice v2 directions request body for two points.
 *  Coordinates are [lng, lat] pairs, as the provider requires. */
export function buildOrsRequest(origin, destination) {
  return {
    coordinates: [[Number(origin.lng), Number(origin.lat)], [Number(destination.lng), Number(destination.lat)]],
    instructions: "false",
    geometry_simplify: true,
  };
}

/** OSRM route URL with simplified GeoJSON geometry (no turn-by-turn data). */
export function buildOsrmUrl(origin, destination, profile = "driving-car", base = DEFAULT_OSRM_BASE) {
  const osrmProfile = OSRM_PROFILE[normaliseProfile(profile)] || "driving";
  const coords = `${Number(origin.lng)},${Number(origin.lat)};${Number(destination.lng)},${Number(destination.lat)}`;
  return `${String(base).replace(/\/$/, "")}/route/v1/${osrmProfile}/${coords}?overview=simplified&geometries=geojson`;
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

/** Parse an openrouteservice v2 GeoJSON directions response. Null when no
 *  usable road route is present — never a fabricated distance/time. */
export function parseOrsGeoJson(geojson, profile = "driving-car") {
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

/** Parse an OSRM route response. Null when no usable road route exists. */
export function parseOsrmRoute(json, profile = "driving-car") {
  const route = json?.routes?.[0];
  return toRouteResult({
    distanceMetres: route?.distance,
    durationSeconds: route?.duration,
    coordinates: route?.geometry?.coordinates,
    provider: "osrm",
    profile,
  });
}

/**
 * Classify a provider failure into an actionable, secret-free code.
 * The raw provider body is kept only as a short sanitized snippet for
 * server logs / admin diagnostics.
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
  // "No road at these pins" is a real answer, not a service fault: ORS says
  // "Could not find routable point" (2010/2011), OSRM says NoRoute/NoSegment.
  // Classifying it correctly lets the app tell the passenger to move the pin
  // instead of showing a generic outage message.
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

const routeCache = new Map();
const failureCache = new Map();
function cacheGet(map, key, ttlMs) {
  const hit = map.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > ttlMs) { map.delete(key); return null; }
  return hit.value;
}
function cacheSet(map, key, value) {
  map.set(key, { value, at: Date.now() });
  if (map.size > CACHE_MAX) map.delete(map.keys().next().value);
}

function setHeader(res, name, value) {
  if (typeof res.setHeader === "function") res.setHeader(name, value);
  else if (typeof res.set === "function") res.set(name, value);
}
function sendError(res, status, message, extra = {}) {
  return res.status(status).json({ error: { message }, ...extra });
}
function allowedOrigins(env) {
  return clean(env.CMT_ALLOWED_ORIGINS).split(",").map((s) => s.trim()).filter(Boolean);
}
function originAllowed(origin, env) {
  if (!origin) return true;
  if (allowedOrigins(env).includes(origin)) return true;
  if (/^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin)) return true;
  if (/^https:\/\/[a-z0-9-]+\.e2b\.app$/i.test(origin)) return true;
  return ["http://localhost:5173", "https://cmt-97eeb.web.app", "https://cmt-97eeb.firebaseapp.com"].includes(origin);
}
function applyCors(req, res, env) {
  const origin = req.headers?.origin || req.headers?.Origin;
  if (origin && originAllowed(origin, env)) {
    setHeader(res, "Access-Control-Allow-Origin", origin);
    setHeader(res, "Vary", "Origin");
  }
  setHeader(res, "Access-Control-Allow-Headers", "Content-Type, Authorization");
  setHeader(res, "Access-Control-Allow-Methods", "POST, OPTIONS");
  return req.method === "OPTIONS";
}
function requestHeader(req, name) {
  if (typeof req.get === "function") { try { return req.get(name) || ""; } catch { /* fall through */ } }
  return req.headers?.[name] || req.headers?.[name.toLowerCase()] || "";
}
function requestBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string" && req.body.trim()) { try { return JSON.parse(req.body); } catch { return {}; } }
  return {};
}

const DEFAULT_FIREBASE_API_KEY = "AIzaSyC-j51pp64XIRtJ2WkBR58gzo1gRdT_6JA";
async function verifyFirebaseIdToken(token, env, origin = "") {
  const apiKey = clean(env.VITE_FIREBASE_API_KEY) || clean(env.FIREBASE_API_KEY) || DEFAULT_FIREBASE_API_KEY;
  const url = `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`;
  const attempt = async (withReferer) => {
    const headers = { "Content-Type": "application/json" };
    if (withReferer && /^https?:\/\//i.test(origin)) headers.Referer = origin;
    const response = await fetchWithTimeout(url, { method: "POST", headers, body: JSON.stringify({ idToken: token }) }, AUTH_TIMEOUT_MS);
    return response;
  };
  let response = await attempt(true);
  if (!response.ok) {
    // A browser key restricted by HTTP referrer can reject server-to-server
    // calls that carry an unlisted Referer. Retry once without it before
    // declaring the session invalid — the token itself is still verified
    // by the lookup either way.
    const body = await response.clone().text().catch(() => "");
    console.error(JSON.stringify({ event: "route.auth_lookup_failed", status: response.status, detail: body.slice(0, 160) }));
    response = await attempt(false);
  }
  if (!response.ok) throw new Error("Invalid or expired session. Please sign in again.");
  const data = await response.json();
  const uid = data?.users?.[0]?.localId;
  if (!uid) throw new Error("Invalid or expired session. Please sign in again.");
  return uid;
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

const pointKey = (p) => `${Number(p.lat).toFixed(5)},${Number(p.lng).toFixed(5)}`;

/** One provider attempt. Returns { route } or { failure } — never throws. */
async function tryOrs(origin, destination, profile, apiKey, base = ORS_BASES[0]) {
  try {
    const response = await fetchWithTimeout(orsDirectionsUrl(profile, base), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: apiKey },
      body: JSON.stringify(buildOrsRequest(origin, destination)),
    }, ORS_TIMEOUT_MS);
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
    const response = await fetchWithTimeout(buildOsrmUrl(origin, destination, profile, base), {
      headers: { Accept: "application/json" },
    }, OSRM_TIMEOUT_MS);
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      return { failure: classifyRouteFailure({ status: response.status, body: detail, provider: "osrm" }) };
    }
    const data = await response.json();
    const route = parseOsrmRoute(data, profile);
    if (!route) {
      return {
        failure: classifyRouteFailure({
          status: 200,
          body: data?.code || "no route in provider response",
          provider: "osrm",
        }),
      };
    }
    return { route };
  } catch (error) {
    return { failure: classifyRouteFailure({ error, provider: "osrm" }) };
  }
}

export default async function handler(req, res) {
  const env = process.env;
  if (applyCors(req, res, env)) {
    res.status(204);
    if (typeof res.end === "function") return res.end();
    return res.send("");
  }
  if (req.method !== "POST") return sendError(res, 405, "Method not allowed");

  const authHeader = requestHeader(req, "authorization");
  if (!authHeader.startsWith("Bearer ")) return sendError(res, 401, "A Firebase ID token is required", { failureCode: "auth_failed" });
  try {
    await verifyFirebaseIdToken(authHeader.slice(7).trim(), env, requestHeader(req, "origin"));
  } catch {
    return sendError(res, 401, "Invalid or expired session. Please sign in again.", { failureCode: "auth_failed" });
  }

  const body = requestBody(req) || {};
  const origin = body.origin, destination = body.destination;
  const profile = normaliseProfile(body.profile || "driving-car");
  const validPoint = (p) => p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng))
    && Math.abs(Number(p.lat)) <= 90 && Math.abs(Number(p.lng)) <= 180;
  if (!validPoint(origin) || !validPoint(destination)) {
    return sendError(res, 400, "Valid pickup and destination coordinates are required", { failureCode: "invalid_coordinates" });
  }

  const cacheKey = `${profile}:${pointKey(origin)}:${pointKey(destination)}`;
  const cached = cacheGet(routeCache, cacheKey, CACHE_TTL_MS);
  if (cached) return res.status(200).json({ ...cached, fromCache: true });
  const cachedFailure = cacheGet(failureCache, cacheKey, FAILURE_CACHE_TTL_MS);
  if (cachedFailure) return res.status(200).json({ ...cachedFailure, fromCache: true });

  const attempts = [];
  const logFailure = (failure) => {
    attempts.push(failure);
    console.error(JSON.stringify({
      event: "route.provider_failed", provider: failure.provider, code: failure.code,
      status: failure.status, profile, route: cacheKey,
    }));
  };

  const apiKey = clean(env.OPENROUTESERVICE_API_KEY);
  if (apiKey) {
    for (const base of orsBaseUrls(env)) {
      const { route, failure } = await tryOrs(origin, destination, profile, apiKey, base);
      if (route) { cacheSet(routeCache, cacheKey, route); return res.status(200).json(route); }
      logFailure(failure);
      // A bad key or a dead host on one base says nothing about the other, but
      // "no road here" is the same answer everywhere — stop early on that.
      if (failure.code === "no_road_route") break;
    }
  } else {
    logFailure(classifyRouteFailure({
      provider: "openrouteservice",
      body: "OPENROUTESERVICE_API_KEY is not set on this deployment; using the key-free fallback provider",
    }));
  }

  const osrmBase = clean(env.OSRM_BASE_URL) || DEFAULT_OSRM_BASE;
  const fallback = await tryOsrm(origin, destination, profile, osrmBase);
  if (fallback.route) { cacheSet(routeCache, cacheKey, fallback.route); return res.status(200).json(fallback.route); }
  logFailure(fallback.failure);

  const failure = {
    code: attempts[attempts.length - 1]?.code || "provider_error",
    attempts,
    detail: attempts.map((a) => `${a.provider}: ${a.code}${a.status ? ` (${a.status})` : ""}`).join("; "),
  };
  const unavailable = {
    routeUnavailable: true, points: [], distanceKm: null, distanceMetres: null, displayDistanceKm: null,
    durationMinutes: null, durationSeconds: null, source: "unavailable", provider: null,
    distanceSource: "unavailable", profile, calculatedAt: new Date().toISOString(), alternatives: [],
    failure,
    error: "The road route could not be calculated right now. Check your pins and try again, or contact CMT support — CMT never estimates road distances or journey times.",
  };
  cacheSet(failureCache, cacheKey, unavailable);
  return res.status(200).json(unavailable);
}
