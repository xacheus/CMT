/**
 * Background cache warming for offline-first browsing.
 *
 * Firestore's persistent local cache only holds documents the app has already
 * read. While the customer is online, this module quietly reads the small,
 * bounded queries behind the screens they use most so those same screens can
 * open from saved data when service drops. Every query mirrors a query the
 * pages already run (and the composite indexes in firestore.indexes.json).
 *
 * Admin dashboards are deliberately excluded: privileged views need a fresh
 * server verification and must never be served from a stale cache.
 */
import { isLowData, isOnline } from "./network.js";

const warmed = new Set();

function afterIdle(callback) {
  if (typeof window === "undefined") return;
  if ("requestIdleCallback" in window) window.requestIdleCallback(callback, { timeout: 5000 });
  else setTimeout(callback, 1200);
}

export function queriesForRole(uid, role) {
  if (!uid || role === "admin") return [];
  const common = [
    { path: "pricing_rules/default", kind: "doc" },
    { path: "payment_settings/default", kind: "doc" },
    { path: `notifications|userId|${uid}`, name: "notifications", filters: [["userId", "==", uid]], orderBy: ["createdAt", "desc"], limitTo: 50 },
  ];
  if (role === "driver") {
    return [
      { path: `drivers/${uid}`, kind: "doc" },
      { path: `driver_locations/${uid}`, kind: "doc" },
      ...common,
      { path: `bookings|driverId|${uid}`, name: "bookings", filters: [["driverId", "==", uid]], orderBy: ["createdAt", "desc"], limitTo: 50 },
      { path: `deliveries|driverId|${uid}`, name: "deliveries", filters: [["driverId", "==", uid]], orderBy: ["createdAt", "desc"], limitTo: 50 },
      { path: `payments|userId|${uid}`, name: "payments", filters: [["userId", "==", uid]], orderBy: ["createdAt", "desc"], limitTo: 50 },
      { path: `withdrawals|driverId|${uid}`, name: "withdrawals", filters: [["driverId", "==", uid]], limitTo: 50 },
    ];
  }
  return [
    { path: `wallets/${uid}`, kind: "doc" },
    { path: `booking_locks/${uid}`, kind: "doc" },
    { path: `delivery_locks/${uid}`, kind: "doc" },
    ...common,
    { path: "service_areas", name: "service_areas", limitTo: 50 },
    { path: `saved_addresses|userId|${uid}`, name: "saved_addresses", filters: [["userId", "==", uid]], limitTo: 50 },
    { path: `bookings|passengerId|${uid}`, name: "bookings", filters: [["passengerId", "==", uid]], orderBy: ["createdAt", "desc"], limitTo: 50 },
    { path: `deliveries|passengerId|${uid}`, name: "deliveries", filters: [["passengerId", "==", uid]], orderBy: ["createdAt", "desc"], limitTo: 50 },
    { path: `payments|userId|${uid}`, name: "payments", filters: [["userId", "==", uid]], orderBy: ["createdAt", "desc"], limitTo: 50 },
    { path: `wallet_transactions|userId|${uid}`, name: "wallet_transactions", filters: [["userId", "==", uid]], orderBy: ["createdAt", "desc"], limitTo: 50 },
  ];
}

/** Warm at most once per account per page load, when online and not in low-data mode. */
export function warmOfflineCache(uid, role, runner = null) {
  const key = `${uid}:${role}`;
  if (!uid || !role || role === "admin" || warmed.has(key) || !isOnline() || isLowData()) return Promise.resolve(0);
  warmed.add(key);
  const queries = queriesForRole(uid, role);
  return new Promise((resolve) => {
    afterIdle(async () => {
      if (!isOnline()) { resolve(0); return; }
      try {
        const fs = runner || await import("./firestore.js");
        let count = 0;
        // Sequential, bounded reads: warming must never compete with the UI.
        for (const spec of queries) {
          if (!isOnline()) break;
          try {
            if (spec.kind === "doc") await fs.getDoc(fs.doc(fs.db, ...spec.path.split("/")));
            else {
              let q = fs.collection(fs.db, spec.name);
              for (const [field, op, value] of spec.filters || []) q = fs.query(q, fs.where(field, op, value));
              if (spec.orderBy) q = fs.query(q, fs.orderBy(spec.orderBy[0], spec.orderBy[1] || "asc"));
              if (spec.limitTo) q = fs.query(q, fs.limit(spec.limitTo));
              await fs.getDocs(q);
            }
            count += 1;
          } catch { /* one unavailable collection must not stop the rest */ }
        }
        resolve(count);
      } catch {
        resolve(0);
      }
    });
  });
}

/** Clear the per-session warm marker (used on sign-out / tests). */
export function resetOfflineWarm() { warmed.clear(); }
