import { Link, NavLink, Outlet, useNavigate } from "react-router-dom";
import { Home, History, Wallet, User, LayoutDashboard, Car, ShieldCheck, LogOut, Menu, X, Bell, Package, CreditCard, BarChart3, Users, FileCheck, Tag, Megaphone, ScrollText, LifeBuoy } from "lucide-react";
import { useState, useEffect } from "react";
import { useAuth } from "../context/AuthContext";
import { collection, query, where, onSnapshot } from "firebase/firestore";
import { db } from "../lib/firebase";
import ConnectionStatus from "./ConnectionStatus";

export function Logo({ light }) {
  return <Link to="/" className="logo"><img src="/cmt-logo.webp" alt="CMT" /><span className={light ? "light" : ""}>CMT<small>Chama Mobility Transport</small></span></Link>;
}
export function Header() {
  const { user, profile, role, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const navigate = useNavigate();
  useEffect(() => {
    if (!user) return;
    return onSnapshot(query(collection(db, "notifications"), where("userId", "==", user.uid)), (s) => setUnread(s.docs.filter((d) => !d.data().read).length), () => setUnread(0));
  }, [user]);
  const links = role === "admin"
    ? [["/admin", "Dashboard", LayoutDashboard], ["/admin/users", "Users", Users], ["/admin/drivers", "Drivers", FileCheck], ["/admin/bookings", "Bookings", Car], ["/admin/deliveries", "Deliveries", Package], ["/admin/payments", "Payments", CreditCard], ["/admin/pricing", "Pricing", Tag], ["/admin/notifications", "Broadcasts", Megaphone], ["/admin/reports", "Reports", BarChart3], ["/admin/support", "Support", LifeBuoy], ["/admin/audit", "Audit log", ScrollText]]
    : role === "driver"
    ? [["/driver", "Dashboard", LayoutDashboard], ["/driver/trips", "Trips", Car], ["/driver/earnings", "Earnings", Wallet], ["/driver/deliveries", "Deliveries", Package], ["/driver/support", "Support", LifeBuoy]]
    : [["/", "Home", Home], ["/history", "My trips", History], ["/deliveries", "Deliveries", Package], ["/wallet", "Wallet & payments", Wallet], ["/support", "Support", LifeBuoy], ["/account", "Account", User]];
  return (
    <header className="header">
      <Logo />
      <button className="icon-btn nav-toggle" onClick={() => setOpen(!open)} aria-label="Menu">{open ? <X size={22} /> : <Menu size={22} />}</button>
      <nav className={open ? "nav open" : "nav"}>
        {links.map(([to, label, Icon]) => <NavLink key={to} to={to} end={to === "/"} onClick={() => setOpen(false)}><Icon size={17} /> {label}</NavLink>)}
        {user ? <>
          <Link to="/notifications" className="icon-btn" aria-label="Notifications"><Bell size={19} />{unread > 0 && <span className="dot">{unread}</span>}</Link>
          <span className="user-chip">{profile?.fullName || user.email}<small>{role}</small></span>
          <button className="btn ghost sm" onClick={async () => { await logout(); navigate("/login"); }}><LogOut size={15} /> Logout</button>
        </> : <>
          <Link className="btn ghost sm" to="/login">Sign in</Link>
          <Link className="btn primary sm" to="/register">Get started</Link>
        </>}
      </nav>
    </header>
  );
}
export function Shell() { return <><Header /><ConnectionStatus /><main className="main"><Outlet /></main><footer className="footer"><img src="/cmt-wordmark.webp" loading="lazy" decoding="async" alt="CMT — Every Ride. One Platform." /><p>CMT · Chama Mobility Transport · Every Ride. One Platform. · Chama, Zambia</p></footer></>; }
export const AdminBadge = () => <span className="badge danger"><ShieldCheck size={12} /> Admin</span>;
