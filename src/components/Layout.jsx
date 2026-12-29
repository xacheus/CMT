import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { Home, History, Wallet, User, LayoutDashboard, Car, ShieldCheck, LogOut, X, Bell, Package, CreditCard, BarChart3, Users, FileCheck, Tag, Megaphone, ScrollText, LifeBuoy, Navigation, MapPin, Map as MapIcon, MoreHorizontal, ClipboardList, Mail } from "lucide-react";
import { Suspense, useEffect, useState } from "react";
import { AuthLoading, useAuth } from "../context/AuthContext";
import { useFirestoreCollection, useFirestoreDocument } from "../lib/firestoreData";
import { dataSaverState, isLowData, setDataSaverOverride, watchDataSaver } from "../lib/network";
import ConnectionStatus from "./ConnectionStatus";
import PageErrorBoundary from "./PageErrorBoundary";
import { prefetchLikelyRoutes, prefetchRoute } from "../lib/prefetch.js";
import { warmOfflineCache } from "../lib/offlineWarm";

/**
 * Warm the chunk behind a nav link when the pointer hovers it or the
 * keyboard focuses it, so the click that follows feels instant. Runs only
 * when prefetching is allowed (never in data-saver mode or on 2G/3G) and
 * at most once per route per session — see src/lib/prefetch.js.
 */
const prefetchOnHover = (to) => ({
  onMouseEnter: () => prefetchRoute(to),
  onFocus: () => prefetchRoute(to),
});

export function Logo({ light }) {
  // Transparent SVG lockup (CMT letters + full-name pill + tagline). The old
  // header squeezed the wide raster icon into 46px beside HTML text, so the
  // wordmark never actually displayed; the SVG keeps its natural 560:96
  // ratio at every size and stays readable on mobile.
  return <Link to="/" className="logo" aria-label="CMT — Chama Mobility Transport home"><img src={light ? "/cmt-wordmark-light.svg" : "/cmt-wordmark.svg"} alt="CMT — Chama Mobility Transport" width={560} height={96} decoding="async" className="logo-img" /></Link>;
}

const ADMIN_LINKS = [
  ["/admin", "Dashboard", LayoutDashboard], ["/admin/fleet", "Live fleet", MapIcon], ["/admin/users", "Users", Users],
  ["/admin/drivers", "Drivers", FileCheck], ["/admin/bookings", "Bookings", Car], ["/admin/deliveries", "Deliveries", Package],
  ["/admin/payments", "Payments", CreditCard], ["/admin/wallets", "Wallets & deposits", Wallet],
  ["/admin/locations", "Locations & routes", MapPin], ["/admin/pricing", "Pricing & areas", Tag],
  ["/admin/email-logs", "Email delivery logs", Mail], ["/admin/notifications", "Broadcasts", Megaphone], ["/admin/reports", "Reports", BarChart3],
  ["/admin/support", "Support", LifeBuoy], ["/admin/audit", "Audit log", ScrollText],
];

const PASSENGER_LINKS = [["/", "Home", Home], ["/history", "My trips", History], ["/deliveries", "Deliveries", Package], ["/wallet", "Wallet & payments", Wallet], ["/support", "Support", LifeBuoy], ["/account", "Account", User]];
const DRIVER_LINKS = [["/driver", "Dashboard", LayoutDashboard], ["/driver/requests", "Requests", ClipboardList], ["/driver/trips", "Trips", Car], ["/driver/earnings", "Earnings", Wallet], ["/driver/deliveries", "Deliveries", Package], ["/driver/support", "Support", LifeBuoy], ["/account", "Account", User]];

/** Header alerts retry: a real re-subscription of the notifications
 *  listener, with a loading state and duplicate-tap protection. The error
 *  itself clears only when a fresh snapshot arrives (or the fallback in
 *  firestoreData serves rows without the composite index). */
function AlertsRetry({ request }) {
  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    if (retrying) return;
    setRetrying(true);
    try { await request.retry(); } finally { setRetrying(false); }
  };
  return <span className="nav-alert" role="alert">Alerts unavailable <button type="button" className="link" onClick={retry} disabled={retrying} aria-busy={retrying}>{retrying ? "Retrying…" : "Retry"}</button></span>;
}

export function Header() {
  const { user, profile, role, logout } = useAuth();
  const navigate = useNavigate();
  // Only the newest 50 notifications are needed for the unread badge; an
  // unbounded listener re-downloaded the user's entire notification history.
  const notificationsRequest = useFirestoreCollection("notifications", [["userId", "==", user?.uid]], { enabled: !!user, orderBy: ["createdAt", "desc"], limitTo: 50 });
  const unread = notificationsRequest.rows.filter((n) => !n.read).length;
  const links = role === "admin" ? ADMIN_LINKS : role === "driver" ? DRIVER_LINKS : PASSENGER_LINKS;
  return (
    <header className="header">
      <Logo />
      {/* Desktop link bar (hidden on mobile — bottom navigation takes over —
          and hidden for admins on desktop, where the sidebar is primary). */}
      <nav className="nav" aria-label="Primary">
        {links.map(([to, label, Icon]) => <NavLink key={to} to={to} end={to === "/" || to === "/admin" || to === "/driver"} {...prefetchOnHover(to)}><Icon size={17} /> {label}</NavLink>)}
      </nav>
      <div className="header-actions">
        {user ? <>
          <Link to="/notifications" className="icon-btn" aria-label="Notifications"><Bell size={19} />{unread > 0 && <span className="dot">{unread}</span>}</Link>
          {notificationsRequest.error && <AlertsRetry request={notificationsRequest} />}
          <Link to="/account" className="user-chip" aria-label="Your account">{profile?.fullName || user.email}<small>{role}</small></Link>
          <button className="btn ghost sm" onClick={async () => { await logout(); navigate("/login"); }}><LogOut size={15} /> <span className="logout-label">Logout</span></button>
        </> : <>
          <Link className="btn ghost sm" to="/login">Sign in</Link>
          <Link className="btn primary sm" to="/register">Get started</Link>
        </>}
      </div>
    </header>
  );
}

/** Desktop admin sidebar (mobile uses the bottom bar + More sheet below). */
function AdminSidebar() {
  return <aside className="admin-sidebar" aria-label="Admin sections">
    <p className="admin-sidebar-title">CMT Administration</p>
    {ADMIN_LINKS.map(([to, label, Icon]) => <NavLink key={to} to={to} end={to === "/admin"} {...prefetchOnHover(to)}><Icon size={17} /> {label}</NavLink>)}
  </aside>;
}

/**
 * Fixed bottom navigation for signed-in users (mobile/tablet widths).
 * Tabs are role-specific from Firestore `users/{uid}.role` — drivers never
 * see passenger tabs and vice versa. Delivery-category drivers get the
 * courier tab set (Deliveries instead of Trips) because their work lives
 * there. Every tab opens a real route.
 */
export function BottomNav() {
  const { user, role } = useAuth();
  const location = useLocation();
  const [moreOpen, setMoreOpen] = useState(false);
  const driverRequest = useFirestoreDocument(role === "driver" && user ? `drivers/${user.uid}` : null, { enabled: role === "driver" && !!user });
  useEffect(() => { setMoreOpen(false); }, [location.pathname]);
  if (!user || !role) return null;

  const isActive = (to) => {
    if (to.includes("#")) return location.pathname === "/" && location.hash === "#book";
    if (to === "/") return location.pathname === "/" && !location.hash;
    return location.pathname === to || location.pathname.startsWith(`${to}/`);
  };
  const tab = ([to, label, Icon]) => (
    <NavLink key={to} to={to} className={isActive(to) ? "bottom-tab active" : "bottom-tab"} aria-current={isActive(to) ? "page" : undefined} {...prefetchOnHover(to)}>
      <Icon size={21} aria-hidden="true" /><span>{label}</span>
    </NavLink>
  );

  let tabs;
  if (role === "admin") {
    tabs = [
      tab(["/admin", "Dashboard", LayoutDashboard]),
      tab(["/admin/fleet", "Fleet", MapIcon]),
      tab(["/admin/bookings", "Bookings", Car]),
      tab(["/admin/payments", "Payments", CreditCard]),
      <button key="more" type="button" className={moreOpen ? "bottom-tab active" : "bottom-tab"} onClick={() => setMoreOpen(true)} aria-haspopup="dialog"><MoreHorizontal size={21} aria-hidden="true" /><span>More</span></button>,
    ];
  } else if (role === "driver") {
    const courier = driverRequest.data?.category === "delivery";
    tabs = courier
      ? [["/driver", "Home", Home], ["/driver/requests", "Requests", ClipboardList], ["/driver/deliveries", "Deliveries", Package], ["/driver/earnings", "Earnings", Wallet], ["/account", "Profile", User]].map(tab)
      : [["/driver", "Home", Home], ["/driver/requests", "Requests", ClipboardList], ["/driver/trips", "Trips", Car], ["/driver/earnings", "Earnings", Wallet], ["/account", "Profile", User]].map(tab);
  } else {
    tabs = [["/", "Home", Home], ["/#book", "Book", Navigation], ["/history", "Activity", History], ["/wallet", "Wallet", Wallet], ["/account", "Profile", User]].map(tab);
  }
  return <>
    <nav className="bottom-nav" aria-label="Primary">{tabs}</nav>
    {moreOpen && role === "admin" && <div className="more-sheet-backdrop" role="dialog" aria-modal="true" aria-label="More admin sections" onClick={(e) => { if (e.target === e.currentTarget) setMoreOpen(false); }}>
      <div className="more-sheet">
        <div className="row-between"><h2>All admin sections</h2><button className="icon-btn" onClick={() => setMoreOpen(false)} aria-label="Close"><X size={20} /></button></div>
        <div className="more-grid">{ADMIN_LINKS.map(([to, label, Icon]) => <NavLink key={to} to={to} end={to === "/admin"} onClick={() => setMoreOpen(false)} {...prefetchOnHover(to)}><Icon size={18} /> {label}</NavLink>)}</div>
      </div>
    </div>}
  </>;
}

export function Shell() {
  const location = useLocation();
  const { user, role } = useAuth();
  const isAdmin = role === "admin";
  // Warm the tabs this role opens most and fill the on-device data cache
  // needed for offline browsing, once the page is interactive.
  useEffect(() => {
    if (user && role) {
      prefetchLikelyRoutes(role);
      warmOfflineCache(user.uid, role);
    }
  }, [user?.uid, role]);
  return <div className={isAdmin ? "shell shell-admin" : "shell"}>
    <Header />{isAdmin && <AdminSidebar />}<ConnectionStatus />
    <main className={user ? "main has-bottom-nav" : "main"}><PageErrorBoundary key={location.pathname}><Suspense fallback={<AuthLoading label="Loading page…" message="The requested page is loading. Your navigation will remain available." />}><Outlet /></Suspense></PageErrorBoundary></main>
    <footer className="footer"><img src="/cmt-wordmark-light.svg" loading="lazy" decoding="async" width={720} height={232} alt="CMT — Every Ride. One Platform." className="footer-logo" /><p>CMT · Chama Mobility Transport · Every Ride. One Platform. · Chama, Zambia</p><p><Link to="/privacy">Privacy policy</Link> · <Link to="/terms">Terms of service</Link></p><p><DataSaverToggle /></p></footer>
    <BottomNav />
  </div>; }

function DataSaverToggle() {
  const [state, setState] = useState(dataSaverState);
  const [low, setLow] = useState(isLowData);
  useEffect(() => watchDataSaver(() => { setState(dataSaverState()); setLow(isLowData()); }), []);
  const cycle = () => setDataSaverOverride(state === "auto" ? "on" : state === "on" ? "off" : null);
  const label = state === "auto" ? (low ? "on (auto)" : "off (auto)") : state;
  return <button type="button" className="data-saver-toggle" onClick={cycle} aria-label="Change data saver setting">Data saver: {label} — tap to change</button>;
}
export const AdminBadge = () => <span className="badge danger"><ShieldCheck size={12} /> Admin</span>;
