// Shared domain constants, pricing, geo helpers and Firestore helpers.
import { doc, getDoc, collection, query, where, getDocs, addDoc, serverTimestamp, runTransaction, updateDoc, limit } from "firebase/firestore";
import { db } from "./firestore";
import { createCachedRequest } from "./cache";
import { DEFAULT_PRICING } from "./money";

export * from "./money";

export const CATEGORIES = [
  { id: "car", label: "CMT Car", desc: "Cars & taxis", icon: "car" },
  { id: "moto", label: "CMT Moto", desc: "Motorbikes", icon: "bike" },
  { id: "bicycle", label: "CMT Bicycle", desc: "Bicycles", icon: "bicycle" },
  { id: "delivery", label: "CMT Delivery", desc: "Parcels & goods", icon: "package" },
];
export const BOOKING_STATUSES = ["requested", "accepted", "arriving_at_pickup", "arrived_at_pickup", "in_progress", "completed", "cancelled"];
export const DELIVERY_STATUSES = ["pending", "accepted", "arriving_at_pickup", "arrived_at_pickup", "parcel_collected", "in_transit", "delivered", "cancelled"];
export const PAYMENT_STATUSES = ["pending", "under_review", "approved", "rejected", "refunded", "cancelled"];
export const VERIFICATION_STATUSES = ["pending", "under_review", "approved", "rejected", "suspended", "deactivated"];
export const PAYMENT_METHODS = ["cash", "mtn_momo", "airtel_money", "zamtel_money", "bank_transfer", "cmt_wallet"];

export const DEFAULT_PAYMENT_SETTINGS = {
  currency: "ZMW", methods: ["cash", "mtn_momo", "airtel_money", "zamtel_money", "cmt_wallet"],
  instructions: { mtn_momo: "", airtel_money: "", zamtel_money: "", bank_transfer: "", cash: "Pay the driver in cash at the end of your trip. An administrator confirms the payment.", cmt_wallet: "Taken from your CMT wallet balance once an administrator approves the payment." },
  requireProof: false, requireReference: true,
};

export const fmtZMW = (n) => `K ${Number(n || 0).toFixed(2)}`;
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
/** Forget cached prices, payment settings and service areas after an admin edit or a price-change error. */
export const clearSettingsCache = () => { pricingRequest.clear(); paymentSettingsRequest.clear(); serviceAreasRequest.clear(); };
export function getPaymentSettings() {
  return paymentSettingsRequest("payment_settings/default", async () => {
    const s = await getDoc(doc(db, "payment_settings", "default"));
    return s.exists() ? s.data() : DEFAULT_PAYMENT_SETTINGS;
  });
}
export function getServiceAreas() {
  return serviceAreasRequest("service_areas/all", async () => {
    const snap = await getDocs(query(collection(db, "service_areas"), limit(50)));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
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
