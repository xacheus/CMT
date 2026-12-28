// Firebase Cloud Function: secure road-routing via openrouteservice.
//
// The browser never calls openrouteservice directly and never holds its API
// key. It calls this callable, which verifies the caller's Firebase ID token,
// reads the openrouteservice key from Firebase Secret Manager, calculates a
// real road route, caches it in Firestore `route_cache`, and returns geometry,
// distance and duration. When routing is unavailable it returns
// `routeUnavailable: true` with no distance or time — never a fabricated value.
//
// Configure the key once:
//   firebase functions:secrets:set OPENROUTESERVICE_API_KEY
//   firebase deploy --only functions
// (A plain OPENROUTESERVICE_API_KEY env var is accepted as a fallback.)
//
// This is the Firebase-hosted counterpart of the Vercel endpoint api/route.js;
// the frontend uses whichever is reachable.

const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");

const orsApiKey = defineSecret("OPENROUTESERVICE_API_KEY");

const ORS_DIRECTIONS_URL = "https://api.openrouteservice.org/v2/directions/driving-car/geojson";
const MAX_POINTS = 120;
const CACHE_TTL_MS = 10 * 60 * 1000;

function buildOrsRequest(origin, destination, profile = "driving-car") {
  return {
    coordinates: [[Number(origin.lng), Number(origin.lat)], [Number(destination.lng), Number(destination.lat)]],
    instructions: "false",
    geometry_simplify: true,
    profile,
  };
}

function simplify(points, max) {
  if (!Array.isArray(points) || points.length <= max) return points || [];
  return Array.from({ length: max }, (_, i) => points[Math.round((i * (points.length - 1)) / (max - 1))]);
}

function parseOrsGeoJson(geojson) {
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

const pointKey = (p) => `${Number(p.lat).toFixed(5)},${Number(p.lng).toFixed(5)}`;
const cacheKey = (origin, destination, profile) => `${profile}:${pointKey(origin)}:${pointKey(destination)}`;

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

exports.cmtCalculateRoute = onCall({ secrets: [orsApiKey] }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in required to calculate a road route.");
  const { origin, destination, profile = "driving-car" } = request.data || {};
  if (!origin || !destination
    || !Number.isFinite(Number(origin.lat)) || !Number.isFinite(Number(origin.lng))
    || !Number.isFinite(Number(destination.lat)) || !Number.isFinite(Number(destination.lng))) {
    throw new HttpsError("invalid-argument", "Valid pickup and destination coordinates are required");
  }
  const apiKey = orsApiKey.value() || process.env.OPENROUTESERVICE_API_KEY || "";
  if (!apiKey) {
    throw new HttpsError("failed-precondition", "Road routing is not configured. Set OPENROUTESERVICE_API_KEY in Firebase Secret Manager, then redeploy Functions.");
  }

  const db = admin.firestore();
  const key = cacheKey(origin, destination, profile);
  const cacheRef = db.doc(`route_cache/${key}`);
  try {
    const snap = await cacheRef.get();
    if (snap.exists()) {
      const data = snap.data();
      if (data.distanceKm != null && Date.now() - (data.createdAt?.toMillis?.() || 0) < CACHE_TTL_MS) {
        return { ...data, fromCache: true };
      }
    }
  } catch { /* cache read is best-effort; a miss just recalculates */ }

  try {
    const geojson = await callOrs(origin, destination, profile, apiKey);
    const route = parseOrsGeoJson(geojson);
    if (!route) {
      return {
        routeUnavailable: true, points: [], distanceKm: null, durationMinutes: null,
        source: "unavailable", provider: "openrouteservice", alternatives: [],
        error: "No road route could be calculated between these points. Check the pins and try again.",
      };
    }
    const payload = { ...route, profile, createdAt: admin.firestore.FieldValue.serverTimestamp() };
    try { await cacheRef.set(payload, { merge: true }); } catch { /* caching is best-effort */ }
    return route;
  } catch (error) {
    return {
      routeUnavailable: true, points: [], distanceKm: null, durationMinutes: null,
      source: "unavailable", provider: "openrouteservice", alternatives: [],
      error: "The road route could not be calculated right now. Check your pins and try again.",
    };
  }
});
