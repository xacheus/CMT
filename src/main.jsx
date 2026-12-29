import React, { lazy, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider, AuthLoading, ProfileUnavailable, RequireRole, useAuth } from "./context/AuthContext";
import { Shell } from "./components/Layout";
import Landing from "./pages/Landing";
import { prefetchLikelyRoutes } from "./lib/prefetch.js";
import "./styles.css";

// The landing page is part of the first payload (it is what a new visitor
// sees immediately). Everything else — dashboards, booking, delivery, admin —
// is a separate chunk that is only downloaded when that route is opened or
// prefetched while idle.
const Login = lazy(() => import("./pages/Auth").then((m) => ({ default: m.Login })));
const Register = lazy(() => import("./pages/Auth").then((m) => ({ default: m.Register })));
const DriverRegister = lazy(() => import("./pages/Auth").then((m) => ({ default: m.DriverRegister })));
const PassengerHome = lazy(() => import("./pages/Passenger"));
const HistoryPage = lazy(() => import("./pages/Passenger").then((m) => ({ default: m.HistoryPage })));
const WalletPage = lazy(() => import("./pages/Passenger").then((m) => ({ default: m.WalletPage })));
const AccountPage = lazy(() => import("./pages/Account"));
const PrivacyPage = lazy(() => import("./pages/Legal").then((m) => ({ default: m.PrivacyPage })));
const TermsPage = lazy(() => import("./pages/Legal").then((m) => ({ default: m.TermsPage })));
const SupportPage = lazy(() => import("./pages/Passenger").then((m) => ({ default: m.SupportPage })));
const NotificationsPage = lazy(() => import("./pages/Passenger").then((m) => ({ default: m.NotificationsPage })));
const DeliveryPage = lazy(() => import("./pages/Delivery"));
const DriverDashboard = lazy(() => import("./pages/Driver"));
const DriverTrips = lazy(() => import("./pages/Driver").then((m) => ({ default: m.DriverTrips })));
const DriverRequests = lazy(() => import("./pages/Driver").then((m) => ({ default: m.DriverRequests })));
const DriverEarnings = lazy(() => import("./pages/Driver").then((m) => ({ default: m.DriverEarnings })));
const DriverDeliveries = lazy(() => import("./pages/Driver").then((m) => ({ default: m.DriverDeliveries })));
const AdminDashboard = lazy(() => import("./pages/Admin").then((m) => ({ default: m.AdminDashboard })));
const AdminUsers = lazy(() => import("./pages/Admin").then((m) => ({ default: m.AdminUsers })));
const AdminDrivers = lazy(() => import("./pages/Admin").then((m) => ({ default: m.AdminDrivers })));
const AdminBookings = lazy(() => import("./pages/Admin").then((m) => ({ default: m.AdminBookings })));
const AdminDeliveries = lazy(() => import("./pages/Admin").then((m) => ({ default: m.AdminDeliveries })));
const AdminPayments = lazy(() => import("./pages/Admin").then((m) => ({ default: m.AdminPayments })));
const AdminPricing = lazy(() => import("./pages/Admin").then((m) => ({ default: m.AdminPricing })));
const AdminLocations = lazy(() => import("./pages/AdminLocations"));
const AdminNotifications = lazy(() => import("./pages/Admin").then((m) => ({ default: m.AdminNotifications })));
const AdminReports = lazy(() => import("./pages/Admin").then((m) => ({ default: m.AdminReports })));
const AdminSupport = lazy(() => import("./pages/Admin").then((m) => ({ default: m.AdminSupport })));
const AdminAudit = lazy(() => import("./pages/Admin").then((m) => ({ default: m.AdminAudit })));
const AdminFleet = lazy(() => import("./pages/Admin").then((m) => ({ default: m.AdminFleet })));
const AdminWallets = lazy(() => import("./pages/Admin").then((m) => ({ default: m.AdminWallets })));
const AdminEmailLogs = lazy(() => import("./pages/Admin").then((m) => ({ default: m.AdminEmailLogs })));

/**
 * "/" is the public homepage for a visitor, the passenger app for a
 * passenger, and a redirect for a driver/administrator.
 *
 * While the account check is still running we show the page the device is
 * most likely to need: visitors (no local sign-in hint) get the landing page
 * immediately instead of a spinner, returning users get the short
 * verification screen so they never see the marketing page flash and then
 * disappear.
 */
function RoleHome() {
  const { user, role, loading, profileReady, profileError, hasHint } = useAuth();
  if (loading && !user) return hasHint ? <AuthLoading /> : <Landing />;
  if (loading || (user && !profileReady && !profileError)) return <AuthLoading />;
  if (profileError) return <ProfileUnavailable message={profileError} />;
  if (!user) return <Landing />;
  if (role === "admin") return <Navigate to="/admin" replace />;
  if (role === "driver") return <Navigate to="/driver" replace />;
  return <RequireRole roles={["user"]}><PassengerHome /></RequireRole>;
}
const guard = (roles, element) => <RequireRole roles={roles}>{element}</RequireRole>;

function App() {
  // The branded splash in index.html is removed as soon as React has painted
  // the real interface, so a slow bundle can never leave a blank screen.
  useEffect(() => { document.getElementById("cmt-splash")?.remove(); }, []);
  return <BrowserRouter><AuthProvider><Routes><Route element={<Shell />}>
    <Route path="/" element={<RoleHome />} />
    <Route path="/login" element={<Login />} />
    <Route path="/register" element={<Register />} />
    <Route path="/driver-register" element={<DriverRegister />} />
    <Route path="/privacy" element={<PrivacyPage />} />
    <Route path="/terms" element={<TermsPage />} />
    <Route path="/history" element={guard(["user"], <HistoryPage />)} />
    <Route path="/deliveries" element={guard(["user"], <DeliveryPage />)} />
    <Route path="/wallet" element={guard(["user"], <WalletPage />)} />
    <Route path="/account" element={guard(["user", "driver", "admin"], <AccountPage />)} />
    <Route path="/support" element={guard(["user", "driver"], <SupportPage />)} />
    <Route path="/notifications" element={guard(["user", "driver", "admin"], <NotificationsPage />)} />
    <Route path="/driver" element={guard(["driver"], <DriverDashboard />)} />
    <Route path="/driver/requests" element={guard(["driver"], <DriverRequests />)} />
    <Route path="/driver/trips" element={guard(["driver"], <DriverTrips />)} />
    <Route path="/driver/earnings" element={guard(["driver"], <DriverEarnings />)} />
    <Route path="/driver/deliveries" element={guard(["driver"], <DriverDeliveries />)} />
    <Route path="/driver/support" element={guard(["driver"], <SupportPage />)} />
    <Route path="/admin" element={guard(["admin"], <AdminDashboard />)} />
    <Route path="/admin/fleet" element={guard(["admin"], <AdminFleet />)} />
    <Route path="/admin/users" element={guard(["admin"], <AdminUsers />)} />
    <Route path="/admin/drivers" element={guard(["admin"], <AdminDrivers />)} />
    <Route path="/admin/bookings" element={guard(["admin"], <AdminBookings />)} />
    <Route path="/admin/deliveries" element={guard(["admin"], <AdminDeliveries />)} />
    <Route path="/admin/payments" element={guard(["admin"], <AdminPayments />)} />
    <Route path="/admin/wallets" element={guard(["admin"], <AdminWallets />)} />
    <Route path="/admin/email-logs" element={guard(["admin"], <AdminEmailLogs />)} />
    <Route path="/admin/pricing" element={guard(["admin"], <AdminPricing />)} />
    <Route path="/admin/locations" element={guard(["admin"], <AdminLocations />)} />
    <Route path="/admin/notifications" element={guard(["admin"], <AdminNotifications />)} />
    <Route path="/admin/reports" element={guard(["admin"], <AdminReports />)} />
    <Route path="/admin/support" element={guard(["admin"], <AdminSupport />)} />
    <Route path="/admin/audit" element={guard(["admin"], <AdminAudit />)} />
    <Route path="*" element={<Navigate to="/" replace />} />
  </Route></Routes></AuthProvider></BrowserRouter>;
}

createRoot(document.getElementById("root")).render(<App />);

// Post-render work: warm the next likely screens and install the app cache.
// Neither is required for the app to work, and both refuse to run in
// data-saver mode or on a slow connection.
function afterPaint(callback) {
  if (typeof window === "undefined") return;
  if ("requestIdleCallback" in window) window.requestIdleCallback(callback, { timeout: 3000 });
  else window.addEventListener("load", () => setTimeout(callback, 600), { once: true });
}

function roleHint() {
  try { return localStorage.getItem("cmt:role"); } catch { return null; }
}

afterPaint(() => {
  prefetchLikelyRoutes(roleHint() || "anonymous");
  if (!("serviceWorker" in navigator)) return;
  // Only in a real deployment (https). The worker caches the app shell so a
  // returning visitor gets the interface instantly and a short connection
  // drop does not turn into a blank page.
  if (location.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(location.hostname)) return;
  // Retire the previous notification worker (it controlled the whole origin,
  // so it would block the app cache). Push can be re-enabled in one tap.
  navigator.serviceWorker.getRegistrations?.().then((list) => {
    list.forEach((registration) => {
      const url = registration.active?.scriptURL || registration.installing?.scriptURL || registration.waiting?.scriptURL || "";
      if (url.includes("firebase-messaging-sw")) registration.unregister().catch(() => {});
    });
  }).catch(() => {});
  // Ask the browser to keep the app cache and on-device data instead of
  // evicting them under storage pressure — the difference between a saved
  // offline app and a blank page on a low-end phone. Best-effort only.
  try { navigator.storage?.persist?.().catch(() => {}); } catch { /* optional */ }
  // When a newer deployment takes control of already-open tabs, reload once
  // (visible tabs only, and never twice in quick succession) so the page
  // cannot outlive its hashed chunks. The first install claims clients too,
  // so only reload when a previous controller existed at page load.
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloading || document.visibilityState !== "visible") return;
    reloading = true;
    try {
      const last = Number(sessionStorage.getItem("cmt:sw-reloaded") || 0);
      if (Date.now() - last < 30000) return;
      sessionStorage.setItem("cmt:sw-reloaded", String(Date.now()));
    } catch { /* storage unavailable: still reload below */ }
    location.reload();
  });
  navigator.serviceWorker.register("/cmt-sw.js", { scope: "/" }).catch(() => { /* caching is optional */ });
});
