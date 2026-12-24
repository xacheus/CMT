/**
 * Selective route prefetching.
 *
 * Navigations must feel instant on a slow phone. After the current page has
 * settled, the app quietly downloads the code for the tabs that role is most
 * likely to open next. It never runs in data-saver mode or on a slow
 * connection, never blocks rendering, and never fetches page data.
 */
import { isLowData } from "./network.js";

// The landing page is deliberately absent: it ships inside the first-paint
// entry bundle (src/main.jsx), so there is nothing to prefetch for "/".
const LOADERS = {
  "/history": () => import("../pages/Passenger").then((m) => m.HistoryPage),
  "/wallet": () => import("../pages/Passenger").then((m) => m.WalletPage),
  "/account": () => import("../pages/Account"),
  "/notifications": () => import("../pages/Passenger").then((m) => m.NotificationsPage),
  "/support": () => import("../pages/Passenger").then((m) => m.SupportPage),
  "/deliveries": () => import("../pages/Delivery"),
  "/driver": () => import("../pages/Driver"),
  "/driver/requests": () => import("../pages/Driver").then((m) => m.DriverRequests),
  "/driver/trips": () => import("../pages/Driver").then((m) => m.DriverTrips),
  "/driver/earnings": () => import("../pages/Driver").then((m) => m.DriverEarnings),
  "/driver/deliveries": () => import("../pages/Driver").then((m) => m.DriverDeliveries),
  "/admin": () => import("../pages/Admin").then((m) => m.AdminDashboard),
  "/admin/bookings": () => import("../pages/Admin").then((m) => m.AdminBookings),
  "/admin/payments": () => import("../pages/Admin").then((m) => m.AdminPayments),
  "/admin/drivers": () => import("../pages/Admin").then((m) => m.AdminDrivers),
  "/admin/fleet": () => import("../pages/Admin").then((m) => m.AdminFleet),
  "/admin/locations": () => import("../pages/AdminLocations"),
};

const NEXT_BY_ROLE = {
  user: ["/history", "/wallet", "/account"],
  driver: ["/driver/requests", "/driver/trips", "/driver/earnings"],
  admin: ["/admin/bookings", "/admin/payments", "/admin/locations"],
  anonymous: ["/account", "/history"],
};

const prefetched = new Set();

function allowed() {
  if (typeof window === "undefined") return false;
  if (isLowData()) return false;
  const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  // 2G/3G and explicit savings preferences stay untouched.
  if (connection?.saveData) return false;
  if (["slow-2g", "2g", "3g"].includes(connection?.effectiveType)) return false;
  return true;
}

function run(loader) {
  try { loader()?.catch?.(() => {}); } catch { /* a failed prefetch must never surface */ }
}

function idle(callback) {
  if (typeof window === "undefined") return;
  if ("requestIdleCallback" in window) window.requestIdleCallback(callback, { timeout: 4000 });
  else setTimeout(callback, 1200);
}

/** Prefetch one route's code, at most once per session. */
export function prefetchRoute(path) {
  if (!allowed() || prefetched.has(path) || !LOADERS[path]) return;
  prefetched.add(path);
  idle(() => run(LOADERS[path]));
}

/** Prefetch the tabs this role opens most, one idle slice at a time. */
export function prefetchLikelyRoutes(role) {
  if (!allowed()) return;
  const paths = NEXT_BY_ROLE[role] || NEXT_BY_ROLE.anonymous;
  paths.forEach((path, index) => setTimeout(() => prefetchRoute(path), index * 700));
}

export const PREFETCH_ROUTES = Object.keys(LOADERS);
