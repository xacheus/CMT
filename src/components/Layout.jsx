import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { Home, History, Wallet, User, LayoutDashboard, Car, ShieldCheck, LogOut, Menu, X, Bell, Package, CreditCard, BarChart3, Users, FileCheck, Tag, Megaphone, ScrollText, LifeBuoy } from "lucide-react";
import { Suspense, useEffect, useState } from "react";
import { AuthLoading, useAuth } from "../context/AuthContext";
import { useFirestoreCollection } from "../lib/firestoreData";
import { dataSaverState, isLowData, setDataSaverOverride, watchDataSaver } from "../lib/network";
import ConnectionStatus from "./ConnectionStatus";
import PageErrorBoundary from "./PageErrorBoundary";

export function Logo({ light }) {
  // Transparent SVG lockup (CMT letters + full-name pill + tagline). The old
  // header squeezed the wide raster icon into 46px beside HTML text, so the
  // wordmark never actually displayed; the SVG keeps its natural 560:96
  // ratio at every size and stays readable on mobile.
  return <Link to="/" className="logo" aria-label="CMT — Chama Mobility Transport home"><img src={light ? "/cmt-wordmark-light.svg" : "/cmt-wordmark.svg"} alt="CMT — Chama Mobility Transport" width={560} height={96} decoding="async" className="logo-img" /></Link>;
}
export function Header() {
  const { user, profile, role, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  // Only the newest 50 notifications are needed for the unread badge; an
  // unbounded listener re-downloaded the user's entire notification history.
  const notificationsRequest = useFirestoreCollection("notifications", [["userId", "==", user?.uid]], { enabled: !!user, orderBy: ["createdAt", "desc"], limitTo: 50 });
  const unread = notificationsRequest.rows.filter((n) => !n.read).length;
  const links = role === "admin"
    ? [["/admin", "Dashboard", LayoutDashboard], ["/admin/users", "Users", Users], ["/admin/drivers", "Drivers", FileCheck], ["/admin/bookings", "Bookings", Car], ["/admin/deliveries", "Deliveries", Package], ["/admin/payments", "Payments", CreditCard], ["/admin/pricing", "Pricing", Tag], ["/admin/notifications", "Broadcasts", Megaphone], ["/admin/reports", "Reports", BarChart3], ["/admin/support", "Support", LifeBuoy], ["/admin/audit", "Audit log", ScrollText]]
    : role === "driver"
    ? [["/driver", "Dashboard", LayoutDashboard], ["/driver/trips", "Trips", Car], ["/driver/earnings", "Earnings", Wallet], ["/driver/deliveries", "Deliveries", Package], ["/driver/support", "Support", LifeBuoy], ["/account", "Account", User]]
    : [["/", "Home", Home], ["/history", "My trips", History], ["/deliveries", "Deliveries", Package], ["/wallet", "Wallet & payments", Wallet], ["/support", "Support", LifeBuoy], ["/account", "Account", User]];
  return (
    <header className="header">
      <Logo />
      <button className="icon-btn nav-toggle" onClick={() => setOpen(!open)} aria-label="Menu">{open ? <X size={22} /> : <Menu size={22} />}</button>
      <nav className={open ? "nav open" : "nav"}>
        {links.map(([to, label, Icon]) => <NavLink key={to} to={to} end={to === "/"} onClick={() => setOpen(false)}><Icon size={17} /> {label}</NavLink>)}
        {user ? <>
          <Link to="/notifications" className="icon-btn" aria-label="Notifications"><Bell size={19} />{unread > 0 && <span className="dot">{unread}</span>}</Link>
          {notificationsRequest.error && <span className="nav-alert" role="alert">Alerts unavailable <button className="link" onClick={notificationsRequest.retry}>Retry</button></span>}
          <Link to="/account" className="user-chip" aria-label="Your account" onClick={() => setOpen(false)}>{profile?.fullName || user.email}<small>{role}</small></Link>
          <button className="btn ghost sm" onClick={async () => { await logout(); navigate("/login"); }}><LogOut size={15} /> Logout</button>
        </> : <>
          <Link className="btn ghost sm" to="/login">Sign in</Link>
          <Link className="btn primary sm" to="/register">Get started</Link>
        </>}
      </nav>
    </header>
  );
}
export function Shell() {
  const location = useLocation();
  return <><Header /><ConnectionStatus /><main className="main"><PageErrorBoundary key={location.pathname}><Suspense fallback={<AuthLoading label="Loading page…" message="The requested page is loading. Your navigation will remain available." />}><Outlet /></Suspense></PageErrorBoundary></main><footer className="footer"><img src="/cmt-wordmark-light.svg" loading="lazy" decoding="async" width={720} height={232} alt="CMT — Every Ride. One Platform." className="footer-logo" /><p>CMT · Chama Mobility Transport · Every Ride. One Platform. · Chama, Zambia</p><p><Link to="/privacy">Privacy policy</Link> · <Link to="/terms">Terms of service</Link></p><p><DataSaverToggle /></p></footer></>; }

function DataSaverToggle() {
  const [state, setState] = useState(dataSaverState);
  const [low, setLow] = useState(isLowData);
  useEffect(() => watchDataSaver(() => { setState(dataSaverState()); setLow(isLowData()); }), []);
  const cycle = () => setDataSaverOverride(state === "auto" ? "on" : state === "on" ? "off" : null);
  const label = state === "auto" ? (low ? "on (auto)" : "off (auto)") : state;
  return <button type="button" className="data-saver-toggle" onClick={cycle} aria-label="Change data saver setting">Data saver: {label} — tap to change</button>;
}
export const AdminBadge = () => <span className="badge danger"><ShieldCheck size={12} /> Admin</span>;
