/**
 * Offline write outbox.
 *
 * Safe, user-owned changes made while the app cannot reach CMT are kept on
 * this device and replayed in order when service resumes. Only an explicit
 * whitelist of low-risk kinds/fields may be queued; bookings, cancellations,
 * trip states, payments, withdrawals, account deletion and every admin action
 * always require a live service and are never stored here.
 *
 * Nothing in this module imports the records SDK at load time: the replay
 * runner loads it only when actually syncing.
 */
import { isOnline } from "./network.js";
import { isTransient, userMessage } from "./errors.js";

const QUEUE_KEY = "cmt:offline-queue:v1";
const QUEUE_EVENT = "cmt:offline-queue-changed";
const MAX_ITEMS = 40;
const MAX_ATTEMPTS = 3;

/** Neutral CMT wording for actions that cannot be queued. */
export const SERVICE_UNAVAILABLE = "CMT cannot complete this action right now. Please try again in a moment.";
export const QUEUED_NOTICE = "Saved on this device. CMT will send it automatically when service resumes.";

/** Pick only named, primitive-ish fields so a tampered queue cannot widen a write. */
function pick(source, fields) {
  const out = {};
  for (const key of fields) {
    const value = source?.[key];
    if (value !== undefined && (typeof value === "string" || typeof value === "number" || typeof value === "boolean")) {
      out[key] = value;
    }
  }
  return out;
}

/** The only kinds this device is allowed to hold and replay. */
export const QUEUEABLE_KINDS = new Set([
  "profile.update",
  "driverDetails.update",
  "savedAddress.add",
  "support.submit",
  "notification.markRead",
  "rating.submit",
]);

function storage() {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}

function notify() {
  try { if (typeof window !== "undefined") window.dispatchEvent(new Event(QUEUE_EVENT)); } catch { /* non-browser */ }
}

export function onQueueChange(callback) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(QUEUE_EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(QUEUE_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

export function readQueue() {
  const store = storage();
  if (!store) return [];
  try {
    const parsed = JSON.parse(store.getItem(QUEUE_KEY) || "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => item && typeof item.id === "string" && typeof item.uid === "string"
      && QUEUEABLE_KINDS.has(item.kind) && item.payload && typeof item.payload === "object");
  } catch {
    return [];
  }
}

function writeQueue(items) {
  const store = storage();
  if (!store) return;
  try { store.setItem(QUEUE_KEY, JSON.stringify(items.slice(-MAX_ITEMS))); } catch { /* quota / private mode */ }
  notify();
}

export function listPendingWrites(uid = null) {
  const items = readQueue();
  return uid ? items.filter((item) => item.uid === uid) : items;
}

/** Drop one queued change (e.g. when the customer explicitly discards it). */
export function discardPendingWrite(id) {
  writeQueue(readQueue().filter((item) => item.id !== id));
}

/** Remove all queued changes for a uid — used when an account is deleted locally. */
export function clearPendingWrites(uid) {
  writeQueue(readQueue().filter((item) => item.uid !== uid));
}

/**
 * Store a safe write for later. `key` makes repeated taps on the same change
 * idempotent (e.g. marking the same notification read twice).
 */
export function enqueueOfflineWrite({ uid, kind, payload = {}, key = "", label = "" }) {
  if (!uid || !QUEUEABLE_KINDS.has(kind)) throw new Error(SERVICE_UNAVAILABLE);
  const id = `${uid}:${kind}:${key || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`}`;
  const items = readQueue().filter((item) => item.id !== id);
  items.push({ id, uid, kind, payload, label: String(label).slice(0, 120), createdAt: Date.now(), attempts: 0, lastError: "" });
  writeQueue(items);
  return items[items.length - 1];
}

/**
 * Rebuild a sanitized write from a queued item. Imported SDK functions are
 * supplied by the caller so this dispatch table stays easy to unit-test.
 */
export function sanitizedWrite(item, fs) {
  const p = item.payload || {};
  switch (item.kind) {
    case "profile.update": {
      const patch = pick(p, ["fullName", "phone"]);
      if (!patch.fullName && !patch.phone) return null;
      return () => fs.updateDoc(fs.doc(fs.db, "users", item.uid), patch);
    }
    case "driverDetails.update": {
      const patch = pick(p.driver, ["phone", "emergencyContact", "paymentMethod", "paymentAccount"]);
      if (!patch.phone) return null;
      return () => {
        const batch = fs.writeBatch(fs.db);
        batch.update(fs.doc(fs.db, "drivers", item.uid), { ...patch, updatedAt: fs.serverTimestamp() });
        batch.update(fs.doc(fs.db, "users", item.uid), { phone: patch.phone });
        return batch.commit();
      };
    }
    case "savedAddress.add": {
      const address = pick(p, ["name", "lat", "lng"]);
      if (!address.name || !Number.isFinite(address.lat) || !Number.isFinite(address.lng)) return null;
      return () => fs.addDoc(fs.collection(fs.db, "saved_addresses"), {
        userId: item.uid, ...address, createdAt: fs.serverTimestamp(),
      });
    }
    case "support.submit": {
      const form = pick(p, ["type", "subject", "message"]);
      if (!form.subject || !form.message || !["support", "complaint"].includes(form.type)) return null;
      return () => fs.addDoc(fs.collection(fs.db, form.type === "complaint" ? "complaints" : "support_tickets"), {
        userId: item.uid, ...form, status: "open", createdAt: fs.serverTimestamp(),
      });
    }
    case "notification.markRead": {
      const id = typeof p.notificationId === "string" ? p.notificationId : "";
      if (!id || id.length > 200) return null;
      return () => fs.updateDoc(fs.doc(fs.db, "notifications", id), { read: true });
    }
    case "rating.submit": {
      const rating = pick(p, ["id", "kind", "driverId", "stars"]);
      if (!rating.id || !rating.driverId || ![1, 2, 3, 4, 5].includes(Number(rating.stars))) return null;
      const isDelivery = rating.kind === "delivery";
      const docId = rating.id;
      return () => fs.setDoc(fs.doc(fs.db, "ratings", docId), {
        ...(isDelivery ? { deliveryId: docId } : { bookingId: docId }),
        passengerId: item.uid,
        driverId: rating.driverId,
        stars: Number(rating.stars),
        createdAt: fs.serverTimestamp(),
      });
    }
    default:
      return null;
  }
}

/** Load the SDK only during an actual sync. */
async function loadFirestore() {
  const [fs, ff] = await Promise.all([import("./firestore.js"), import("firebase/firestore")]);
  return {
    db: fs.db,
    doc: ff.doc,
    collection: ff.collection,
    updateDoc: ff.updateDoc,
    setDoc: ff.setDoc,
    addDoc: ff.addDoc,
    writeBatch: ff.writeBatch,
    serverTimestamp: ff.serverTimestamp,
  };
}

let inFlight = null;

/**
 * Replay every pending change for the signed-in user, in order. Stops at the
 * first failure so ordering is preserved; transient failures stay queued for
 * the next sync, and a permanently refused change is flagged for the customer.
 */
export function flushPendingWrites(uid) {
  if (!uid || !isOnline()) return Promise.resolve({ synced: 0, pending: listPendingWrites(uid).length });
  if (inFlight) return inFlight;

  inFlight = (async () => {
    const items = listPendingWrites(uid);
    let synced = 0;
    let fs = null;
    for (const item of items) {
      if (!isOnline()) break;
      try {
        // Never apply a queued change for a different signed-in account.
        const { getCurrentUser } = await import("./firebaseApp.js");
        const current = await getCurrentUser();
        if (!current || current.uid !== item.uid) break;
        if (!fs) fs = await loadFirestore();
        const write = sanitizedWrite(item, fs);
        if (!write) {
          discardPendingWrite(item.id);
          continue;
        }
        await write();
        discardPendingWrite(item.id);
        synced += 1;
      } catch (error) {
        const attempts = (item.attempts || 0) + 1;
        const lastError = userMessage(error);
        const remaining = readQueue();
        const found = remaining.find((entry) => entry.id === item.id);
        if (found) {
          found.attempts = attempts;
          found.lastError = lastError;
          if (attempts >= MAX_ATTEMPTS && !isTransient(error)) {
            // A refused write will never succeed by retrying; keep it visible
            // with its reason so the customer can discard it deliberately.
            found.failed = true;
          }
          writeQueue(remaining);
        }
        break;
      }
    }
    return { synced, pending: listPendingWrites(uid).length };
  })().finally(() => { inFlight = null; });

  return inFlight;
}

/**
 * Run a write now when CMT is reachable; otherwise queue it when it is on the
 * safe whitelist, or surface a neutral service message when it is not.
 * Returns { queued: true } for deferred writes, or the result of `run()`.
 */
export async function tryOfflineWrite({ uid, kind, payload = {}, key = "", label = "", run }) {
  if (!QUEUEABLE_KINDS.has(kind)) {
    if (!isOnline()) throw new Error(SERVICE_UNAVAILABLE);
    return run();
  }
  if (isOnline()) {
    try {
      return await run();
    } catch (error) {
      if (!isTransient(error) || !uid) throw error;
      enqueueOfflineWrite({ uid, kind, payload, key, label });
      return { queued: true, message: QUEUED_NOTICE };
    }
  }
  if (!uid) throw new Error(SERVICE_UNAVAILABLE);
  enqueueOfflineWrite({ uid, kind, payload, key, label });
  return { queued: true, message: QUEUED_NOTICE };
}
