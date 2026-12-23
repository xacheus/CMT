// Shared domain constants, pricing, geo helpers and Firestore helpers.
import { doc, getDoc, collection, query, where, getDocs, addDoc, serverTimestamp, runTransaction, updateDoc, limit } from "firebase/firestore";
import { db } from "./firebase";
import { createCachedRequest } from "./cache";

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

export const DEFAULT_PRICING = {
  car: { baseFare: 25, perKm: 8, perMinute: 1.5, minimumFare: 30, waitingPerMinute: 2, cancellationFee: 10, commissionRate: 0.15 },
  moto: { baseFare: 15, perKm: 5, perMinute: 1, minimumFare: 20, waitingPerMinute: 1.5, cancellationFee: 5, commissionRate: 0.15 },
  bicycle: { baseFare: 8, perKm: 3, perMinute: 0.5, minimumFare: 12, waitingPerMinute: 1, cancellationFee: 3, commissionRate: 0.1 },
  delivery: { baseFare: 12, perKm: 4, perMinute: 0.8, minimumFare: 18, waitingPerMinute: 1.5, cancellationFee: 5, commissionRate: 0.15 },
};
export const DEFAULT_PAYMENT_SETTINGS = {
  currency: "ZMW", methods: ["cash", "mtn_momo", "airtel_money", "zamtel_money", "cmt_wallet"],
  instructions: { mtn_momo: "", airtel_money: "", zamtel_money: "", bank_transfer: "", cash: "Pay the driver in cash at the end of your trip. An administrator confirms the payment.", cmt_wallet: "Charged to your CMT wallet balance after administrator verification." },
  requireProof: false, requireReference: true,
};

export function calcFare(pricing, distanceKm, minutes) {
  const p = pricing || DEFAULT_PRICING.car;
  return Math.max(p.minimumFare, p.baseFare + p.perKm * distanceKm + p.perMinute * minutes);
}
export const fmtZMW = (n) => `K ${Number(n || 0).toFixed(2)}`;
export const haversineKm = (a, b) => {
  const R = 6371, dLat = ((b.lat - a.lat) * Math.PI) / 180, dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
export const genRef = (p) => `${p}-${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
export const genPin = () => String(Math.floor(1000 + Math.random() * 9000));

// Settings rarely change mid-session but were re-fetched (and re-billed)
// on every Passenger/Delivery/Admin mount. A short in-memory cache dedupes
// concurrent mounts; failed reads are never cached and still reach the UI.
const pricingRequest = createCachedRequest(5 * 60 * 1000, 4);
const paymentSettingsRequest = createCachedRequest(5 * 60 * 1000, 4);

export function getPricingRules() {
  return pricingRequest("pricing_rules/default", async () => {
    // A missing settings document has a safe default; permission/network failures
    // must reach the UI instead of silently quoting possibly stale prices.
    const s = await getDoc(doc(db, "pricing_rules", "default"));
    return s.exists() ? s.data() : DEFAULT_PRICING;
  });
}
export function getPaymentSettings() {
  return paymentSettingsRequest("payment_settings/default", async () => {
    const s = await getDoc(doc(db, "payment_settings", "default"));
    return s.exists() ? s.data() : DEFAULT_PAYMENT_SETTINGS;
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
