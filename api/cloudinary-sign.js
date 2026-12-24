// Vercel serverless Cloudinary signer — the Vercel-side counterpart of the
// Firebase Function in functions/index.js (cmtCloudinarySign).
//
// Why this exists: environment variables set on Vercel are NOT visible to
// the browser bundle unless they are named `VITE_*`, and a `VITE_*` secret
// would be published in the built site. Previously there was no server code
// on Vercel at all, so setting CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET on
// Vercel did nothing and signed uploads only worked via Firebase secrets.
// This function runs on Vercel, reads those server-only variables, verifies
// the caller's Firebase ID token, enforces the same folder/ownership rules
// as cmtCloudinarySign, and returns a short-lived Cloudinary signature. The
// API secret never leaves the server. The frontend tries the Firebase
// signer and this one (see src/lib/cloudinaryConfig.js), so configuring
// either side is enough.
//
// Configure on Vercel (Project -> Settings -> Environment Variables,
// server-only names, Production + Preview):
//   CLOUDINARY_API_KEY       (from Cloudinary Console -> Settings -> API Keys)
//   CLOUDINARY_API_SECRET    (never prefix with VITE_ — that would publish it)
//   CLOUDINARY_CLOUD_NAME    optional, defaults to hpxm6znp
// or a single CLOUDINARY_URL=cloudinary://<api_key>:<api_secret>@<cloud>.
// Visit /api/cloudinary-sign on the deployment to see the (secret-free)
// configuration status.
import { createHash } from "node:crypto";

const DEFAULT_CLOUD_NAME = "hpxm6znp";
const DEFAULT_UPLOAD_PRESET = "CMT";
const DEFAULT_FIREBASE_API_KEY = "AIzaSyC-j51pp64XIRtJ2WkBR58gzo1gRdT_6JA";
const DEFAULT_FIREBASE_PROJECT_ID = "cmt-97eeb";
const ACTIVE_FOLDERS = new Set(["passengers", "drivers", "vehicles", "verification", "deliveries", "payments"]);

function clean(value) {
  if (value === undefined || value === null) return "";
  let v = String(value).trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    v = v.slice(1, -1).trim();
  }
  return v;
}

/**
 * Resolve server-side Cloudinary credentials from an env object.
 * Server names win; the public VITE_ cloud name / API key are accepted as
 * fallbacks, but a VITE_-prefixed *secret* is deliberately not read — if one
 * was set on Vercel it was baked into the public bundle and must be removed
 * and rotated, then set again under the server-only name.
 */
export function resolveCloudinaryServerConfig(env = process.env) {
  let apiKey = clean(env.CLOUDINARY_API_KEY) || clean(env.VITE_CLOUDINARY_API_KEY);
  let apiSecret = clean(env.CLOUDINARY_API_SECRET);
  let cloudName = clean(env.CLOUDINARY_CLOUD_NAME) || clean(env.VITE_CLOUDINARY_CLOUD_NAME);

  const cloudinaryUrl = clean(env.CLOUDINARY_URL);
  if (cloudinaryUrl) {
    try {
      const parsed = new URL(cloudinaryUrl);
      apiKey = apiKey || decodeURIComponent(parsed.username || "");
      apiSecret = apiSecret || decodeURIComponent(parsed.password || "");
      cloudName = cloudName || parsed.host || "";
    } catch { /* malformed CLOUDINARY_URL: reported as missing config below */ }
  }
  cloudName = cloudName || DEFAULT_CLOUD_NAME;

  const uploadPreset = env.CLOUDINARY_UPLOAD_PRESET === undefined
    ? DEFAULT_UPLOAD_PRESET
    : clean(env.CLOUDINARY_UPLOAD_PRESET);

  const missing = [];
  if (!apiKey) missing.push("CLOUDINARY_API_KEY");
  if (!apiSecret) missing.push("CLOUDINARY_API_SECRET");
  return { ready: missing.length === 0, missing, apiKey, apiSecret, cloudName, uploadPreset };
}

/** Cloudinary request signature: SHA-1 of sorted `key=value` pairs + secret. */
export function signCloudinaryParams(params, apiSecret) {
  const toSign = Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
  return createHash("sha1").update(`${toSign}${apiSecret}`).digest("hex");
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
  setHeader(res, "Access-Control-Allow-Methods", "POST, DELETE, OPTIONS, GET");
  return req.method === "OPTIONS";
}

function requestHeader(req, name) {
  if (typeof req.get === "function") {
    try { return req.get(name) || ""; } catch { /* fall through to headers */ }
  }
  return req.headers?.[name] || req.headers?.[name.toLowerCase()] || "";
}

function requestBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string" && req.body.trim()) {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  return {};
}

/**
 * Verify a Firebase ID token via the Auth REST API (needs only the public
 * web API key — no service account). Returns the user's uid.
 */
async function verifyFirebaseIdToken(token, env, origin = "") {
  const apiKey = clean(env.VITE_FIREBASE_API_KEY) || clean(env.FIREBASE_API_KEY) || DEFAULT_FIREBASE_API_KEY;
  // Web API keys are often referer-restricted to the deployed domains;
  // forward the caller's Origin so the lookup is not rejected server-side.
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

/**
 * Read the caller's own Firestore profile with their ID token (the rules
 * allow owners read access to users/{uid}). Returns null when it cannot be
 * read; callers fail closed for admin-only actions in that case.
 */
async function fetchUserProfile(uid, token, env) {
  const projectId = clean(env.FIREBASE_PROJECT_ID) || clean(env.VITE_FIREBASE_PROJECT_ID) || DEFAULT_FIREBASE_PROJECT_ID;
  try {
    const response = await fetch(
      `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/users/${encodeURIComponent(uid)}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!response.ok) return null;
    const data = await response.json();
    const fields = data?.fields || {};
    const text = (field) => fields[field]?.stringValue || "";
    return { role: text("role"), status: text("status") };
  } catch {
    return null;
  }
}

const isActiveAdmin = (profile) => Boolean(profile && profile.role === "admin" && profile.status === "active");

async function handlePost(req, res, env, config) {
  const body = requestBody(req);
  const { folder, resourceType = "image", ownerId } = body;
  if (!folder || !["image", "raw"].includes(resourceType)) {
    return sendError(res, 400, "Invalid folder or resource type");
  }
  const authHeader = requestHeader(req, "authorization");
  if (!authHeader.startsWith("Bearer ")) return sendError(res, 401, "A Firebase ID token is required");
  const token = authHeader.slice(7).trim();
  let uid;
  try {
    uid = await verifyFirebaseIdToken(token, env, requestHeader(req, "origin"));
  } catch {
    return sendError(res, 401, "Invalid or expired session. Please sign in again.");
  }

  const parts = String(folder).split("/");
  if (parts[0] !== "cmt" || parts.length < 2) return sendError(res, 400, "Invalid CMT folder");
  if (parts[1] === "banners") {
    const profile = await fetchUserProfile(uid, token, env);
    if (!isActiveAdmin(profile)) return sendError(res, 403, "Only administrators can upload banners");
  } else {
    if (!ACTIVE_FOLDERS.has(parts[1]) || parts.length !== 3 || parts[2] !== uid || ownerId !== uid) {
      return sendError(res, 403, "Upload folder does not belong to this user");
    }
    const profile = await fetchUserProfile(uid, token, env);
    if (profile && profile.status && profile.status !== "active") {
      return sendError(res, 403, "Account is not active");
    }
  }

  const timestamp = Math.floor(Date.now() / 1000);
  const paramsToSign = { folder, timestamp };
  if (config.uploadPreset) paramsToSign.upload_preset = config.uploadPreset;
  return res.status(200).json({
    timestamp,
    signature: signCloudinaryParams(paramsToSign, config.apiSecret),
    apiKey: config.apiKey,
    uploadPreset: config.uploadPreset || undefined,
  });
}

async function handleDelete(req, res, env, config) {
  const body = requestBody(req);
  const { publicId, resourceType = "image" } = body;
  if (!publicId || !String(publicId).startsWith("cmt/") || String(publicId).includes("..") || !["image", "raw"].includes(resourceType)) {
    return sendError(res, 400, "Invalid Cloudinary public ID");
  }
  const authHeader = requestHeader(req, "authorization");
  if (!authHeader.startsWith("Bearer ")) return sendError(res, 401, "A Firebase ID token is required");
  const token = authHeader.slice(7).trim();
  let uid;
  try {
    uid = await verifyFirebaseIdToken(token, env, requestHeader(req, "origin"));
  } catch {
    return sendError(res, 401, "Invalid or expired session. Please sign in again.");
  }
  const profile = await fetchUserProfile(uid, token, env);
  if (!isActiveAdmin(profile) && !String(publicId).includes(`/${uid}/`)) {
    return sendError(res, 403, "You can only delete your own uploads");
  }

  const timestamp = Math.floor(Date.now() / 1000);
  const signature = signCloudinaryParams({ public_id: publicId, timestamp }, config.apiSecret);
  const form = new FormData();
  form.append("public_id", publicId);
  form.append("timestamp", String(timestamp));
  form.append("signature", signature);
  form.append("api_key", config.apiKey);
  let response;
  try {
    response = await fetch(`https://api.cloudinary.com/v1_1/${config.cloudName}/${resourceType}/destroy`, {
      method: "POST",
      body: form,
    });
  } catch {
    return sendError(res, 502, "Could not reach Cloudinary to delete the file");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    return sendError(res, 502, data?.error?.message || `Cloudinary delete failed (HTTP ${response.status})`);
  }
  return res.status(200).json({ result: data?.result || "ok" });
}

export default async function handler(req, res) {
  const env = process.env;
  if (applyCors(req, res, env)) {
    res.status(204);
    if (typeof res.end === "function") return res.end();
    return res.send("");
  }

  const config = resolveCloudinaryServerConfig(env);

  // Secret-free configuration status, handy from a browser address bar:
  // GET /api/cloudinary-sign shows exactly which server variables are missing.
  if (req.method === "GET" || req.method === "HEAD") {
    const body = {
      configured: config.ready,
      cloudName: config.cloudName,
      uploadPreset: config.uploadPreset || null,
      missing: config.missing,
      message: config.ready
        ? "Cloudinary signing is configured on this deployment."
        : `Set ${config.missing.join(" and ")} as server-only environment variables on Vercel (Project -> Settings -> Environment Variables), then redeploy. Never prefix the secret with VITE_.`,
    };
    return res.status(config.ready ? 200 : 503).json(body);
  }

  if (!config.ready) {
    return sendError(
      res,
      503,
      `Cloudinary signed uploads are not configured on this deployment. Set ${config.missing.join(", ")} in the server environment (Vercel Project -> Settings -> Environment Variables, or Firebase Secret Manager for cmtCloudinarySign), then redeploy.`,
    );
  }

  try {
    if (req.method === "POST") return await handlePost(req, res, env, config);
    if (req.method === "DELETE") return await handleDelete(req, res, env, config);
  } catch (error) {
    return sendError(res, 500, error?.message || "Upload signer failed");
  }
  return sendError(res, 405, "Method not allowed");
}
