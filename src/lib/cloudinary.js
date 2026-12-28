import { getCurrentIdToken, getCurrentUser } from "./firebaseApp.js";
import { connectionInfo, isLowData, isOnline } from "./network";
import {
  cloudinaryUploadUrl,
  describeEndpoint,
  resolveCloudinaryConfig,
} from "./cloudinaryConfig.js";
import {
  isRetryableUploadError,
  retryEncodeSettings,
  runUploadAttempts,
  uploadTimeoutMs,
  waitForOnline,
  xhrUploadOnce,
} from "./uploadTransport.js";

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

/**
 * Keep the provider's technical wording in the console for support, and give
 * the customer a CMT message. Nothing internal is ever rendered in the UI.
 */
function logTechnical(context, detail) {
  try { console.warn(`CMT upload: ${context}`, detail); } catch { /* console unavailable */ }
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
  const token = await getCurrentIdToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

// The XHR transport itself (progress, stall detection, timeout, typed
// retryable errors) lives in ./uploadTransport.js; uploadToCloudinary
// drives it through runUploadAttempts so a dropped connection retries
// automatically instead of surfacing "The upload was interrupted" on the
// first blip.

/**
 * A signer failure with the same user-safe wording as before, plus the
 * machine-readable `retryable`/`status` the upload retry loop needs to
 * tell a transient outage (worth another attempt in a few seconds) from
 * a refusal or misconfiguration (retrying cannot help).
 */
function signerError(message, { status = 0, retryable = false } = {}) {
  const error = new Error(message);
  error.status = status;
  error.retryable = retryable;
  return error;
}
const SIGNER_UNAVAILABLE = "Uploads are temporarily unavailable. Please try again.";

/**
 * Ask one signer for upload credentials. Provider/configuration wording is
 * logged for support and replaced with a CMT message in the interface.
 */
async function fetchUploadSignature(endpoint, payload) {
  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...await signedHeaders() },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    // A dropped connection to the signer is exactly what the retry loop
    // exists for — mark it retryable instead of giving up immediately.
    logTechnical("upload service unreachable", { endpoint: describeEndpoint(endpoint), error });
    throw signerError(SIGNER_UNAVAILABLE, { retryable: true });
  }
  let data = null;
  try { data = await response.json(); } catch { /* e.g. the SPA fallback HTML on non-Vercel hosts */ }
  if (!response.ok) {
    logTechnical("upload service refused the request", { endpoint: describeEndpoint(endpoint), status: response.status, data });
    throw signerError(SIGNER_UNAVAILABLE, {
      status: response.status,
      retryable: response.status === 429 || response.status >= 500,
    });
  }
  if (!data || data.timestamp === undefined || !data.signature || !data.apiKey) {
    logTechnical("upload service returned an unexpected response", { endpoint: describeEndpoint(endpoint), data });
    throw signerError(SIGNER_UNAVAILABLE, { status: response.status });
  }
  return data;
}

/** Try each configured signer in order until one returns a signature. */
async function requestUploadSignature(payload) {
  const failures = [];
  let lastError = null;
  for (const endpoint of SIGN_ENDPOINTS) {
    try {
      return await fetchUploadSignature(endpoint, payload);
    } catch (error) {
      failures.push(`${describeEndpoint(endpoint)}: ${error.message}`);
      lastError = error;
    }
  }
  logTechnical("no upload service accepted the request", failures);
  // Preserve whether any signer failed in a way a retry may fix; the
  // wording is the long-standing final signer message.
  throw signerError("Uploads are temporarily unavailable. Please try again in a few minutes.", {
    status: lastError?.status || 0,
    retryable: Boolean(lastError?.retryable),
  });
}

/**
 * Phone photos can be several MB at full sensor resolution, but CMT only ever
 * displays them small (avatars, payment proofs, verification documents).
 * Downscale on-device to a 1600px long edge and re-encode before upload —
 * typically a fraction of the original size, which matters on metered data.
 * Already-small files and anything the browser cannot process upload as-is.
 *
 * `settings` ({ maxEdge, quality }, from retryEncodeSettings) lets a retry
 * re-encode the ORIGINAL file smaller instead of re-sending the same bytes
 * into the connection that just dropped the upload.
 */
async function prepareForUpload(file, settings) {
  if (!file.type.startsWith("image/") || file.type === "image/gif" || typeof createImageBitmap !== "function") return file;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    try { bitmap = await createImageBitmap(file); } catch { return file; }
  }
  try {
    const { maxEdge: MAX_EDGE, quality } = settings || retryEncodeSettings(1, isLowData());
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size < 600 * 1024) return file;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext("2d");
    if (!context) return file;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const isPng = file.type === "image/png";
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, isPng ? "image/png" : "image/jpeg", quality));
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
  const uid = (await getCurrentUser())?.uid;
  const targetFolder = uid && folder !== FOLDERS.banners ? `${folder}/${uid}` : folder;
  const uploadUrl = cloudinaryUploadUrl(CLOUD, resourceType);

  // One attempt, built from scratch: fresh FormData and a FRESH signature
  // every time. A signature's timestamp goes stale while a retry waits
  // out a blackout, and a FormData body that was already (partly) sent
  // must never be resent — both were fine for a single attempt, neither
  // survives a retry. Retries also re-encode smaller (retryEncodeSettings)
  // so the payload shrinks towards what the connection can actually carry.
  const attemptUpload = async (attempt) => {
    const uploadFile = resourceType === "image"
      ? await prepareForUpload(file, retryEncodeSettings(attempt, isLowData()))
      : file;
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
    // Progress restarts from zero on a retry — say so, rather than leaving
    // the bar frozen near 100% for an upload that is starting over.
    if (attempt > 1 && onProgress) onProgress(0);
    let data;
    try {
      data = await xhrUploadOnce(uploadUrl, form, {
        onProgress,
        timeoutMs: uploadTimeoutMs(uploadFile.size),
      });
    } catch (error) {
      if (error?.kind === "rejected") {
        logTechnical("upload rejected", { status: error.status, response: error.response, attempt });
      }
      throw error;
    }
    return { url: data.secure_url, publicId: data.public_id, secureUrl: data.secure_url };
  };

  // Transient failures (dropped connection, stall, overall timeout,
  // signer unreachable, Cloudinary 5xx/429) retry automatically with
  // backoff; if the browser is offline we first wait for connectivity to
  // return (bounded) so a brief blackout heals the upload by itself.
  // Explicit refusals (401/403, bad signature) fail immediately, exactly
  // as before — and after the retries are exhausted the user still sees
  // the same "The upload was interrupted. Please try again." message,
  // now meaning "we retried and it still could not get through".
  return runUploadAttempts(attemptUpload, {
    onRetry: ({ attempt: failedAttempt, nextAttempt, error, delayMs }) => {
      logTechnical("upload interrupted; retrying", {
        attempt: failedAttempt,
        nextAttempt,
        delayMs,
        kind: error?.kind || null,
        status: error?.status || 0,
        retryable: isRetryableUploadError(error),
        fileBytes: file.size,
        connection: connectionInfo()?.effectiveType || null,
        online: isOnline(),
      });
    },
    beforeRetry: async () => {
      if (!isOnline()) {
        logTechnical("upload interrupted; waiting for connectivity", { fileBytes: file.size });
        await waitForOnline({ checkOnline: isOnline });
      }
    },
  });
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
    logTechnical("file removal refused", { endpoint: describeEndpoint(endpoint), status: r.status, data });
    if ([400, 401, 403].includes(r.status)) throw new Error("That file could not be removed. Contact CMT support if it keeps happening.");
    failures.push(`${describeEndpoint(endpoint)} (HTTP ${r.status})`);
  }
  throw new Error("The file could not be removed right now. Please try again later.");
}
export { optimized, imageWidth } from "./media.js";
