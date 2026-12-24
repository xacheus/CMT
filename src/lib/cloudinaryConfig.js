// Pure Cloudinary frontend configuration (no Firebase/browser dependency, so
// it can be unit-tested under plain Node).
//
// Why this exists: values set in Vercel -> Settings -> Environment Variables
// are only visible to this Vite app when they are named `VITE_*` AND were
// present at build time. The two values below are public (not secrets — the
// cloud name and function URL are already published in .env.example), so,
// exactly like the Firebase web config in ./firebase.js, they ship as
// fallbacks. That means a missing/misnamed/empty Vercel variable, or a
// deployment built before the variable was added, no longer breaks every
// upload with "Cloudinary is not configured".
//
// The API key/secret are NEVER here: they stay server-side, either in
// Firebase Secret Manager (cmtCloudinarySign) or in the Vercel serverless
// signer (api/cloudinary-sign.js), which reads the server-only
// CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET variables set on Vercel.

export const DEFAULT_CLOUDINARY_CLOUD_NAME = "hpxm6znp";
export const DEFAULT_CLOUDINARY_SIGN_ENDPOINT =
  "https://us-central1-cmt-97eeb.cloudfunctions.net/cmtCloudinarySign";
export const VERCEL_CLOUDINARY_SIGN_ENDPOINT = "/api/cloudinary-sign";
// The signed preset applied by both signers (Cloudinary Console ->
// Settings -> Upload -> Upload presets, Signing mode: Signed). It must
// never be used as an *unsigned* preset from the browser.
export const SIGNED_UPLOAD_PRESET = "CMT";

/**
 * Normalise a value pasted into a dashboard env-var field: surrounding
 * whitespace and one layer of matching quotes are the most common copy/paste
 * accidents, and a trailing slash on the sign endpoint breaks nothing much —
 * except the exact URL people then debug for an hour. Strip all three.
 */
export function normalizeEnvValue(value) {
  if (value === undefined || value === null) return "";
  let v = String(value).trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    v = v.slice(1, -1).trim();
  }
  return v;
}

export function normalizeSignEndpoint(value) {
  const v = normalizeEnvValue(value);
  return v.replace(/\/+$/, "");
}

/**
 * Resolve the ordered list of signing endpoints to try.
 *
 * Order: whatever VITE_CLOUDINARY_SIGN_ENDPOINT says (normalised) first,
 * then the same-deployment Vercel signer (/api/cloudinary-sign), then the
 * default Firebase Function. Duplicates are removed, so configuring the
 * Firebase URL explicitly (the documented Vercel setup) still falls back to
 * the Vercel signer when the Function's secrets are missing — which is the
 * state you are in when you have only set the Cloudinary vars on Vercel.
 * Relative endpoints are kept relative (same origin).
 */
export function resolveSignEndpoints(env = {}) {
  const candidates = [
    normalizeSignEndpoint(env.VITE_CLOUDINARY_SIGN_ENDPOINT),
    VERCEL_CLOUDINARY_SIGN_ENDPOINT,
    DEFAULT_CLOUDINARY_SIGN_ENDPOINT,
  ];
  return [...new Set(candidates.filter(Boolean))];
}

/**
 * Resolve frontend Cloudinary config from a Vite-style env object
 * (import.meta.env in the app, a plain object in tests).
 */
export function resolveCloudinaryConfig(env = {}) {
  const cloudName =
    normalizeEnvValue(env.VITE_CLOUDINARY_CLOUD_NAME) || DEFAULT_CLOUDINARY_CLOUD_NAME;
  const uploadPreset = normalizeEnvValue(env.VITE_CLOUDINARY_UPLOAD_PRESET);
  return {
    cloudName,
    signEndpoints: resolveSignEndpoints(env),
    // Only usable as the *unsigned* fallback when it is a real unsigned
    // preset. VITE_CLOUDINARY_UPLOAD_PRESET=CMT (the signed preset) must
    // never be sent without a signature — Cloudinary rejects it — so it is
    // treated as "no unsigned preset" here rather than failing every upload.
    unsignedPreset:
      uploadPreset && uploadPreset.toLowerCase() !== SIGNED_UPLOAD_PRESET.toLowerCase()
        ? uploadPreset
        : "",
    configuredUploadPreset: uploadPreset,
  };
}

/** Cloudinary upload URL for a cloud/resource type. */
export function cloudinaryUploadUrl(cloudName, resourceType = "image") {
  return `https://api.cloudinary.com/v1_1/${cloudName}/${resourceType}/upload`;
}

/** Short, secret-free description of a sign-endpoint failure for error text. */
export function describeEndpoint(endpoint) {
  try {
    const url = new URL(endpoint, "http://same-origin.invalid");
    return url.pathname.startsWith("/") && !/^https?:\/\//i.test(endpoint)
      ? url.pathname
      : url.host + url.pathname;
  } catch {
    return String(endpoint);
  }
}
