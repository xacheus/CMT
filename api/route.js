// Vercel serverless road-routing endpoint.
//
// The browser never calls openrouteservice directly and never holds its API
// key. It posts pickup/destination here; this function verifies the caller's
// Firebase ID token, reads the openrouteservice key from the server environment,
// calculates a real road route, caches it briefly, and returns geometry,
// distance and duration. When routing is unavailable it returns
// `routeUnavailable: true` with no distance or time — never a fabricated value.
//
// Configure on Vercel (Project -> Settings -> Environment Variables, server
// only, Production + Preview):
//   OPENROUTESERVICE_API_KEY   (free plan key from https://openrouteservice.org/)
// The key is used only here and never reaches the browser bundle.
//
// The Firebase callable cmtCalculateRoute (functions/routing.js) is the
// equivalent for Firebase-hosted deployments; the frontend uses whichever is
// reachable.

const ORS_DIRECTIONS_URL = "https://api.openrouteservice.org/v2/directions/driving-car/geojson";
const MAX_POINTS = 120;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 200;

/** Build the openrouteservice v2 directions request body for two points. */
export function buildOrsRequest(origin, destination, profile = "driving-car") {
  return {
    coordinates: [[Number(origin.lng), Number(origin.lat)], [Number(destination.lng), Number(destination.lat)]],
    instructions: "false",
    geometry_simplify: true,
    profile,
  };
}

/** Simplify a coordinate list to at most `max` evenly spaced points. */
function simplify(points, max) {
  if (!Array.isArray(points) || points.length <= max) return points || [];
  return Array.from({ length: max }, (_, i) => points[Math.round((i * (points.length - 1)) / (max - 1))]);
}

/**
 * Parse an openrouteservice v2 GeoJSON directions response into the CMT route
 * shape. Returns null when no usable route is present, so the caller can report
 * `routeUnavailable` rather than inventing a distance or time.
 */
export function parseOrsGeoJson(geojson) {
  const features = geojson?.features || [];
  const primary = features[0];
  const summary = primary?.properties?.summary;
  const distanceM = Number(summary?.distance);
  const durationS = Number(summary?.duration);
  const coordinates = primary?.geometry?.coordinates;
  if (!Number.isFinite(distanceM) || !Number.isFinite(durationS) || !Array.isArray(coordinates) || coordinates.length < 2) {
    return null;
  }
  const summarise = (feature) => {
    const s = feature?.properties?.summary;
    const coords = feature?.geometry?.coordinates;
    return {
      points: simplify((coords || []).map(([lng, lat]) => ({ lat, lng })), MAX_POINTS),
      distanceKm: Number(s?.distance) / 1000,
      durationMinutes: Number(s?.duration) / 60,
    };
  };
  const route = summarise(primary);
  return {
    points: route.points,
    distanceKm: route.distanceKm,
    durationMinutes: route.durationMinutes,
    source: "CMT road route",
    provider: "openrouteservice",
    alternatives: features.slice(1, 3).map(summarise),
  };
}

const routeCache = new Map();
function cacheGet(key) {
  const hit = routeCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) { routeCache.delete(key); return null; }
  return hit.value;
}
function cacheSet(key, value) {
  routeCache.set(key, { value, at: Date.now() });
  if (routeCache.size > CACHE_MAX) routeCache.delete(routeCache.keys().next().value);
}

function clean(value) {
  if (value === undefined || value === null) return "";
  let v = String(value).trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) v = v.slice(1, -1).trim();
  return v;
}

function setHeader(res, name, value) {
  if (typeof res.setHeader === "function") res.setHeader(name, value);
  else if (typeof res.set === "function") res.set(name, value);
}
function sendError(res, status, message) {
  return res.status(status).json({ error: { message } });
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
  const headers = { "Content-Type": "application/json" };
  if (/^https?:\/\//i.test(origin)) headers.Referer = origin;
  const response = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
    { method: "POST", headers, body: JSON.stringify({ idToken: token }) },
  );
  if (!response.ok) throw new Error("Invalid or expired session. Please sign in again.");
  const data = await response.json();
  const uid = data?.users?.[0]?.localId;
  if (!uid) throw new Error("Invalid or expired session. Please sign in again.");
  return uid;
}

async function callOrs(origin, destination, profile, apiKey) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const response = await fetch(ORS_DIRECTIONS_URL, {
      method: "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json", Authorization: apiKey },
      body: JSON.stringify(buildOrsRequest(origin, destination, profile)),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`openrouteservice returned ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

const pointKey = (p) => `${Number(p.lat).toFixed(5)},${Number(p.lng).toFixed(5)}`;

export default async function handler(req, res) {
  const env = process.env;
  if (applyCors(req, res, env)) {
    res.status(204);
    if (typeof res.end === "function") return res.end();
    return res.send("");
  }
  if (req.method !== "POST") return sendError(res, 405, "Method not allowed");

  const apiKey = clean(env.OPENROUTESERVICE_API_KEY);
  if (!apiKey) {
    return sendError(res, 503, "Road routing is not configured on this deployment. Set OPENROUTESERVICE_API_KEY as a server-only environment variable, then redeploy.");
  }

  const authHeader = requestHeader(req, "authorization");
  if (!authHeader.startsWith("Bearer ")) return sendError(res, 401, "A Firebase ID token is required");
  try {
    await verifyFirebaseIdToken(authHeader.slice(7).trim(), env, requestHeader(req, "origin"));
  } catch {
    return sendError(res, 401, "Invalid or expired session. Please sign in again.");
  }

  const { origin, destination, profile = "driving-car" } = requestBody(req) || {};
  if (!origin || !destination
    || !Number.isFinite(Number(origin.lat)) || !Number.isFinite(Number(origin.lng))
    || !Number.isFinite(Number(destination.lat)) || !Number.isFinite(Number(destination.lng))) {
    return sendError(res, 400, "Valid pickup and destination coordinates are required");
  }

  const cacheKey = `${profile}:${pointKey(origin)}:${pointKey(destination)}`;
  const cached = cacheGet(cacheKey);
  if (cached) {
    return res.status(200).json({ ...cached, fromCache: true });
  }

  try {
    const geojson = await callOrs(origin, destination, profile, apiKey);
    const route = parseOrsGeoJson(geojson);
    if (!route) {
      return res.status(200).json({
        routeUnavailable: true, points: [], distanceKm: null, durationMinutes: null,
        source: "unavailable", provider: "openrouteservice", alternatives: [],
        error: "No road route could be calculated between these points. Check the pins and try again.",
      });
    }
    cacheSet(cacheKey, route);
    return res.status(200).json(route);
  } catch (error) {
    // Routing provider unreachable or rejected the request: report honestly,
    // never a fabricated distance or travel time.
    return res.status(200).json({
      routeUnavailable: true, points: [], distanceKm: null, durationMinutes: null,
      source: "unavailable", provider: "openrouteservice", alternatives: [],
      error: "The road route could not be calculated right now. Check your pins and try again.",
    });
  }
}
