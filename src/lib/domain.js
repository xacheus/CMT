// Shared domain constants, pricing, geo helpers and Firestore helpers.
import { doc, getDoc, collection, query, where, getDocs, addDoc, serverTimestamp, runTransaction, updateDoc, limit } from "firebase/firestore";
import { db } from "./firestore";
import { createCachedRequest } from "./cache";
import { DEFAULT_PRICING } from "./money";
import { DEFAULT_PAYMENT_SETTINGS } from "./constants.js";
import { VERIFIED_AREA } from "./locationData.js";
import { clearDirectoryCache } from "./locations.js";

export * from "./money";
export * from "./constants.js";

// Settings rarely change mid-session but were re-fetched (and re-billed)
// on every Passenger/Delivery/Admin mount. A short in-memory cache dedupes
// concurrent mounts; failed reads are never cached and still reach the UI.
const pricingRequest = createCachedRequest(5 * 60 * 1000, 4);
const paymentSettingsRequest = createCachedRequest(5 * 60 * 1000, 4);
const serviceAreasRequest = createCachedRequest(5 * 60 * 1000, 2);

export function getPricingRules() {
  return pricingRequest("pricing_rules/default", async () => {
    // A missing settings document has a safe default; permission/network failures
    // must reach the UI instead of silently quoting possibly stale prices.
    const s = await getDoc(doc(db, "pricing_rules", "default"));
    return s.exists() ? s.data() : DEFAULT_PRICING;
  });
}
/** Forget cached prices, payment settings, service areas and location directory after an admin edit or a price-change error. */
export const clearSettingsCache = () => { pricingRequest.clear(); paymentSettingsRequest.clear(); serviceAreasRequest.clear(); clearDirectoryCache(); };
export function getPaymentSettings() {
  return paymentSettingsRequest("payment_settings/default", async () => {
    const s = await getDoc(doc(db, "payment_settings", "default"));
    if (!s.exists()) return DEFAULT_PAYMENT_SETTINGS;
    // A saved document may predate newer methods/instructions: fill any gaps
    // from the defaults so callers can always read every method safely.
    const saved = s.data() || {};
    return {
      ...DEFAULT_PAYMENT_SETTINGS,
      ...saved,
      instructions: { ...DEFAULT_PAYMENT_SETTINGS.instructions, ...(saved.instructions || {}) },
    };
  });
}
export function getServiceAreas() {
  return serviceAreasRequest("service_areas/all", async () => {
    const snap = await getDocs(query(collection(db, "service_areas"), limit(50)));
    const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    // Before the directory is seeded, the verified Chama Boma town-centre area applies.
    return rows.length ? rows : [VERIFIED_AREA];
  });
}
export async function notify(userId, title, body, data = {}) {
  if (!userId) return;
  await addDoc(collection(db, "notifications"), { userId, title, body, data, read: false, createdAt: serverTimestamp() });
}
export async function audit(adminUid, action, targetType, targetId, details = {}) {
  await addDoc(collection(db, "audit_logs"), { adminUid, action, targetType, targetId, details, createdAt: serverTimestamp() });
}
/** Atomic booking state transition — prevents double-accept / duplicate booking races. */
export async function transitionBooking(bookingId, fromStatuses, patch) {
  const ref = doc(db, "bookings", bookingId);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Booking not found");
    if (!fromStatuses.includes(snap.data().status)) throw new Error(`Booking is ${snap.data().status}, cannot transition`);
    tx.update(ref, { ...patch, updatedAt: serverTimestamp() });
  });
}
export async function getUserDoc(uid) { const s = await getDoc(doc(db, "users", uid)); return s.exists() ? { id: s.id, ...s.data() } : null; }
export async function listCollection(name, filters = [], limitN = 50) {
  let q = collection(db, name);
  filters.forEach(([f, op, v]) => { q = query(q, where(f, op, v)); });
  if (limitN) q = query(q, limit(limitN));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}
export { updateDoc, serverTimestamp };
