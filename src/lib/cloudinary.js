import { auth } from "./firebase";
import { isLowData } from "./network";

// Cloudinary upload service — the ONLY file-storage path in CMT.
// Sensitive uploads use signed uploads via the trusted Cloud Function (functions/index.js);
// otherwise an unsigned preset is used. API secrets are NEVER in frontend code.
const CLOUD = import.meta.env.VITE_CLOUDINARY_CLOUD_NAME || "";
// Unsigned-preset fallback ONLY. The signed "CMT" preset must not be used
// here (Cloudinary would reject it without a signature); in the signed flow
// the preset name comes from cmtCloudinarySign's response instead.
const PRESET = import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET || "";
const SIGN_ENDPOINT = import.meta.env.VITE_CLOUDINARY_SIGN_ENDPOINT || "";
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
    xhr.onload = () => { try { const d = JSON.parse(xhr.responseText); xhr.status >= 200 && xhr.status < 300 ? resolve(d) : reject(new Error(d.error?.message || "Upload failed")); } catch { reject(new Error("Upload failed")); } };
    xhr.onerror = () => reject(new Error("Network error during upload"));
    xhr.send(form);
  });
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
  if (!CLOUD) throw new Error("Cloudinary is not configured. Set VITE_CLOUDINARY_CLOUD_NAME in .env (see .env.example).");
  const uid = auth.currentUser?.uid;
  const targetFolder = uid && folder !== FOLDERS.banners ? `${folder}/${uid}` : folder;
  const form = new FormData();
  form.append("file", uploadFile); form.append("folder", targetFolder); form.append("resource_type", resourceType);
  if (SIGN_ENDPOINT) {
    const sigRes = await fetch(SIGN_ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json", ...await signedHeaders() }, body: JSON.stringify({ folder: targetFolder, resourceType, ownerId: uid }) });
    if (!sigRes.ok) throw new Error("Could not obtain a signed upload from the server");
    const { timestamp, signature, apiKey, uploadPreset } = await sigRes.json();
    form.append("timestamp", timestamp); form.append("signature", signature); form.append("api_key", apiKey);
    // Signed presets (e.g. "CMT") must be sent back AND included in the
    // signature — cmtCloudinarySign does both. Older Functions deployments
    // won't return uploadPreset, in which case uploads simply omit it.
    if (uploadPreset) form.append("upload_preset", uploadPreset);
  } else if (PRESET) {
    form.append("upload_preset", PRESET);
  } else throw new Error("Set VITE_CLOUDINARY_UPLOAD_PRESET (unsigned) or VITE_CLOUDINARY_SIGN_ENDPOINT (signed).");
  const data = await xhrUpload(`https://api.cloudinary.com/v1_1/${CLOUD}/${resourceType}/upload`, form, onProgress);
  return { url: data.secure_url, publicId: data.public_id, secureUrl: data.secure_url };
}

export async function deleteFromCloudinary(publicId, resourceType = "image") {
  if (!SIGN_ENDPOINT) throw new Error("Deletion requires the signed-upload Cloud Function (VITE_CLOUDINARY_SIGN_ENDPOINT).");
  const r = await fetch(SIGN_ENDPOINT, { method: "DELETE", headers: { "Content-Type": "application/json", ...await signedHeaders() }, body: JSON.stringify({ publicId, resourceType }) });
  if (!r.ok) throw new Error("Could not delete file");
  return r.json();
}
export { optimized, imageWidth } from "./media.js";
