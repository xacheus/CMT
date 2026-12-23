import { createContext, useContext, useEffect, useState } from "react";
import { onAuthStateChanged, signOut } from "firebase/auth";
import { doc, onSnapshot } from "firebase/firestore";
import { auth, db } from "../lib/firebase";

const Ctx = createContext(null);
export const useAuth = () => useContext(Ctx);

/**
 * CRITICAL: Administrator detection is driven ONLY by the Firestore users/{uid} document.
 * No hardcoded emails, no localStorage roles, no user-selected roles.
 * onSnapshot keeps role/status live: user->admin grants access, admin->user revokes it immediately.
 */
export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);       // Firebase Auth user
  const [profile, setProfile] = useState(null); // users/{uid} document
  const [loading, setLoading] = useState(true);
  const [profileError, setProfileError] = useState(null);

  useEffect(() => {
    let unsubProfile = null;
    const unsubAuth = onAuthStateChanged(auth, (u) => {
      setUser(u);
      if (unsubProfile) { unsubProfile(); unsubProfile = null; }
      if (!u) { setProfile(null); setProfileError(null); setLoading(false); return; }
      setLoading(true);
      unsubProfile = onSnapshot(doc(db, "users", u.uid), (snap) => {
        setLoading(false);
        if (!snap.exists()) { setProfile(null); setProfileError("User profile not found. Please contact CMT support or re-register."); return; }
        setProfileError(null);
        setProfile({ id: snap.id, ...snap.data() });
      }, (err) => { setLoading(false); setProfileError(err.message); });
    });
    return () => { unsubAuth(); if (unsubProfile) unsubProfile(); };
  }, []);

  const role = profile?.role || null;
  const status = profile?.status || null;
  const isActive = status === "active";
  const logout = () => signOut(auth);

  return <Ctx.Provider value={{ user, profile, role, status, isActive, loading, profileError, logout }}>{children}</Ctx.Provider>;
}

/** Route guard: requires auth + a specific role + active status. */
export function RequireRole({ roles, children }) {
  const { user, role, isActive, loading, profileError } = useAuth();
  if (loading) return <div className="center"><div className="spinner" /></div>;
  if (!user) return <AuthGate />;
  if (profileError) return <div className="center"><div className="card" style={{ maxWidth: 420 }}><h2>Profile unavailable</h2><p className="muted">{profileError}</p></div></div>;
  if (!isActive) return <div className="center"><div className="card" style={{ maxWidth: 420 }}><h2>Account {role === "driver" ? "not approved" : "suspended"}</h2><p className="muted">Your account status is <b>{role}</b>. Contact CMT support if you believe this is a mistake.</p></div></div>;
  if (!roles.includes(role)) return <div className="center"><div className="card" style={{ maxWidth: 420 }}><h2>Access denied</h2><p className="muted">This area is restricted. Your role ({role || "none"}) does not have permission.</p></div></div>;
  return children;
}
function AuthGate() {
  return <div className="center"><div className="card" style={{ maxWidth: 420, textAlign: "center" }}><img src="/cmt-logo.png" alt="CMT" style={{ width: 72 }} /><h2>Sign in required</h2><p className="muted">Please sign in to continue.</p><a className="btn primary block" href="/login">Go to sign in</a></div></div>;
}
