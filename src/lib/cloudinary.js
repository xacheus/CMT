import { auth } from "./firebase";
import { isLowData } from "./network";
import {
  cloudinaryUploadUrl,
  describeEndpoint,
  resolveCloudinaryConfig,
} from "./cloudinaryConfig.js";

// Cloudinary upload service — the ONLY file-storage path in CMT.
// Sensitive uploads use signed uploads via a trusted signer; the API secret
// is NEVER in frontend code. Two signers are tried in order (see
// ./cloudinaryConfig.js): the Firebase Cloud Function (cmtCloudinarySign,
// secrets in Firebase Secret Manager) and the Vercel serverless signer in
// api/cloudinary-sign.js (server-only CLOUDINARY_API_KEY /
// CLOUDINARY_API_SECRET set on Vercel). Either one alone is enough, so
// setting the Cloudinary variables on Vercel works even when the Firebase
// secrets were never configured, and vice versa.
const CONFIG = resolveCloudinaryConfig(import.meta.env);
const CLOUD = CONFIG.cloudName;
const PRESET = CONFIG.unsignedPreset;
const SIGN_ENDPOINTS = CONFIG.signEndpoints;

/** Secret-free snapshot of the effective config, for support/debugging. */
export function cloudinaryConfig() {
  return {
    cloudName: CLOUD,
    signEndpoints: [...SIGN_ENDPOINTS],
    unsignedPreset: PRESET || undefined,
  };
}

function errorMessage(data, fallback) {
  const message = data?.error?.message || data?.error || data?.message;
  return typeof message === "string" && message.trim() ? message : fallback;
}

export const FOLDERS = { passengers: "cmt/passengers", drivers: "cmt/drivers", vehicles: "cmt/vehicles", verification: "cmt/verification", deliveries: "cmt/deliveries", banners: "cmt/banners", payments: "cmt/payments" };
const MAX_MB = 10;

export function validateFile(file, { imagesOnly = true } = {}) {
  if (!file) return "No file selected";
  if (imagesOnly && !file.type.startsWith("image/")) return "Only image files are allowed";
  if (file.size > MAX_MB * 1024 * 1024) return `File must be under ${MAX_MB} MB`;
  return null;
}

async function signedHeaders() {
  const token = await auth.currentUser?.getIdToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function xhrUpload(url, form, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100)); };
    xhr.onload = () => {
      let d = null;
      try { d = JSON.parse(xhr.responseText); } catch { /* non-JSON (e.g. a hosting error page) */ }
      if (xhr.status >= 200 && xhr.status < 300 && d) resolve(d);
      else reject(new Error(errorMessage(d, `Cloudinary upload failed (HTTP ${xhr.status})`)));
    };
    xhr.onerror = () => reject(new Error("Network error during upload"));
    xhr.send(form);
  });
}

/**
 * Ask one signer for upload credentials. Rejects with the signer's own
 * message (e.g. "Cloudinary signed uploads are not configured … Set
 * CLOUDINARY_API_KEY … on Vercel or in Firebase Secret Manager") instead of
 * a generic failure, so the cause is visible in the app and the logs.
 */
async function fetchUploadSignature(endpoint, payload) {
  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...await signedHeaders() },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error(`Could not reach the upload signer at ${describeEndpoint(endpoint)}`);
  }
  let data = null;
  try { data = await response.json(); } catch { /* e.g. the SPA fallback HTML on non-Vercel hosts */ }
  if (!response.ok) {
    throw new Error(errorMessage(data, `Upload signer failed (HTTP ${response.status})`));
  }
  if (!data || data.timestamp === undefined || !data.signature || !data.apiKey) {
    throw new Error(`Upload signer at ${describeEndpoint(endpoint)} returned an unexpected response`);
  }
  return data;
}

/** Try each configured signer in order until one returns a signature. */
async function requestUploadSignature(payload) {
  const failures = [];
  for (const endpoint of SIGN_ENDPOINTS) {
    try {
      return await fetchUploadSignature(endpoint, payload);
    } catch (error) {
      failures.push(`${describeEndpoint(endpoint)}: ${error.message}`);
    }
  }
  throw new Error(
    `Could not obtain a signed upload from the server (${failures.join("; ")}). ` +
    "Check the signer secrets: CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET in Firebase Secret Manager (see scripts/setup-cloudinary.sh) " +
    "or as server-only variables on Vercel, then redeploy.",
  );
}

/**
 * Phone photos can be several MB at full sensor resolution, but CMT only ever
 * displays them small (avatars, payment proofs, verification documents).
 * Downscale on-device to a 1600px long edge and re-encode before upload —
 * typically a fraction of the original size, which matters on metered data.
 * Already-small files and anything the browser cannot process upload as-is.
 */
async function prepareForUpload(file) {
  if (!file.type.startsWith("image/") || file.type === "image/gif" || typeof createImageBitmap !== "function") return file;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    try { bitmap = await createImageBitmap(file); } catch { return file; }
  }
  try {
    const lowData = isLowData();
    const MAX_EDGE = lowData ? 1200 : 1600;
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size < 600 * 1024) return file;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext("2d");
    if (!context) return file;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const isPng = file.type === "image/png";
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, isPng ? "image/png" : "image/jpeg", lowData ? 0.72 : 0.82));
    if (!blob) return file;
    const name = `${file.name.replace(/\.[^.]+$/, "")}${isPng ? ".png" : ".jpg"}`;
    return new File([blob], name, { type: blob.type || file.type });
  } catch {
    return file;
  } finally {
    bitmap.close?.();
  }
}

/** Upload a file to Cloudinary. Returns { url, publicId, secureUrl }. */
export async function uploadToCloudinary(file, folder, { onProgress, resourceType = "image" } = {}) {
  const err = validateFile(file); if (err) throw new Error(err);
  const uploadFile = resourceType === "image" ? await prepareForUpload(file) : file;
  const uid = auth.currentUser?.uid;
  const targetFolder = uid && folder !== FOLDERS.banners ? `${folder}/${uid}` : folder;
  const form = new FormData();
  form.append("file", uploadFile); form.append("folder", targetFolder);
  // NOTE: resource_type belongs in the upload URL path, not the form —
  // sending it as an unsigned form field is at best ignored by Cloudinary.
  try {
    const { timestamp, signature, apiKey, uploadPreset } = await requestUploadSignature({
      folder: targetFolder, resourceType, ownerId: uid,
    });
    form.append("timestamp", timestamp); form.append("signature", signature); form.append("api_key", apiKey);
    // Signed presets (e.g. "CMT") must be sent back AND included in the
    // signature — both signers do both. Older signers that return no
    // preset simply upload without one.
    if (uploadPreset) form.append("upload_preset", uploadPreset);
  } catch (signedError) {
    // Last resort only: a genuinely UNSIGNED preset configured on purpose.
    // CONFIG.unsignedPreset is "" when VITE_CLOUDINARY_UPLOAD_PRESET=CMT
    // (the signed preset), so that common Vercel mistake can never turn a
    // diagnosable signer failure into a confusing Cloudinary rejection.
    if (!PRESET) throw signedError;
    form.append("upload_preset", PRESET);
  }
  const data = await xhrUpload(cloudinaryUploadUrl(CLOUD, resourceType), form, onProgress);
  return { url: data.secure_url, publicId: data.public_id, secureUrl: data.secure_url };
}

export async function deleteFromCloudinary(publicId, resourceType = "image") {
  const failures = [];
  for (const endpoint of SIGN_ENDPOINTS) {
    let r;
    try {
      r = await fetch(endpoint, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", ...await signedHeaders() },
        body: JSON.stringify({ publicId, resourceType }),
      });
    } catch {
      failures.push(`${describeEndpoint(endpoint)}: could not reach the signer`);
      continue;
    }
    let data = null;
    try { data = await r.json(); } catch { /* non-JSON response */ }
    if (r.ok && data) return data;
    // A definitive refusal (bad folder/ownership) will not differ between
    // signers; config/network failures might, so only fall through on
    // those. 401/403/400 messages are surfaced immediately.
    const message = errorMessage(data, `Could not delete file (HTTP ${r.status})`);
    if ([400, 401, 403].includes(r.status)) throw new Error(message);
    failures.push(`${describeEndpoint(endpoint)}: ${message}`);
  }
  throw new Error(`Could not delete file (${failures.join("; ")})`);
}
export { optimized, imageWidth } from "./media.js";
