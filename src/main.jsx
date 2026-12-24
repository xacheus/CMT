import React, { lazy } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider, AuthLoading, ProfileUnavailable, RequireRole, useAuth } from "./context/AuthContext";
import { Shell } from "./components/Layout";
import "./styles.css";

const Landing = lazy(() => import("./pages/Landing"));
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
const AdminNotifications = lazy(() => import("./pages/Admin").then((m) => ({ default: m.AdminNotifications })));
const AdminReports = lazy(() => import("./pages/Admin").then((m) => ({ default: m.AdminReports })));
const AdminSupport = lazy(() => import("./pages/Admin").then((m) => ({ default: m.AdminSupport })));
const AdminAudit = lazy(() => import("./pages/Admin").then((m) => ({ default: m.AdminAudit })));
const AdminFleet = lazy(() => import("./pages/Admin").then((m) => ({ default: m.AdminFleet })));

function RoleHome() {
  const { user, role, loading, profileReady, profileError } = useAuth();
  if (loading || (user && !profileReady && !profileError)) return <AuthLoading />;
  if (profileError) return <ProfileUnavailable message={profileError} />;
  if (!user) return <Landing />;
  if (role === "admin") return <Navigate to="/admin" replace />;
  if (role === "driver") return <Navigate to="/driver" replace />;
  return <RequireRole roles={["user"]}><PassengerHome /></RequireRole>;
}
const guard = (roles, element) => <RequireRole roles={roles}>{element}</RequireRole>;

function App() {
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
    <Route path="/admin/pricing" element={guard(["admin"], <AdminPricing />)} />
    <Route path="/admin/notifications" element={guard(["admin"], <AdminNotifications />)} />
    <Route path="/admin/reports" element={guard(["admin"], <AdminReports />)} />
    <Route path="/admin/support" element={guard(["admin"], <AdminSupport />)} />
    <Route path="/admin/audit" element={guard(["admin"], <AdminAudit />)} />
    <Route path="*" element={<Navigate to="/" replace />} />
  </Route></Routes></AuthProvider></BrowserRouter>;
}

createRoot(document.getElementById("root")).render(<App />);
