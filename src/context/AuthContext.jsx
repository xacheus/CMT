import { createContext, useContext, useEffect, useState } from "react";
import { onAuthStateChanged, signOut } from "firebase/auth";
import { doc, getDocFromServer, onSnapshot } from "firebase/firestore";
import { auth, db } from "../lib/firebase";
import { isOnline } from "../lib/network";

const Ctx = createContext(null);
export const useAuth = () => useContext(Ctx);

/**
 * Administrator detection is driven ONLY by the Firestore users/{uid} document.
 * Cached profiles are never treated as verified authorization. A server snapshot
 * keeps role/status live, and reconnecting explicitly refreshes the profile.
 */
export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [profile, setProfile] = useState(null);
  const [profileReady, setProfileReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [profileError, setProfileError] = useState(null);

  useEffect(() => {
    let unsubProfile = null;
    let authVersion = 0;

    const applyServerProfile = (u, snap, version) => {
      if (version !== authVersion || auth.currentUser?.uid !== u.uid || snap.metadata.fromCache || snap.metadata.hasPendingWrites) return;
      setLoading(false);
      setProfileReady(true);
      if (!snap.exists()) {
        setProfile(null);
        setProfileError("User profile not found. Please contact CMT support or re-register.");
        return;
      }
      setProfileError(null);
      setProfile({ id: snap.id, ...snap.data() });
    };

    const unsubAuth = onAuthStateChanged(auth, (u) => {
      const version = ++authVersion;
      if (unsubProfile) { unsubProfile(); unsubProfile = null; }
      setUser(u);
      setProfile(null);
      setProfileReady(false);
      setProfileError(null);
      if (!u) { setLoading(false); return; }
      setLoading(true);
      let receivedServerSnapshot = false;

      unsubProfile = onSnapshot(doc(db, "users", u.uid), { includeMetadataChanges: true }, (snap) => {
        if (version !== authVersion) return;
        if (snap.metadata.fromCache || snap.metadata.hasPendingWrites) {
          // Cached/local-write roles are not proof of current authorization.
          if (!receivedServerSnapshot) {
            setLoading(false);
            setProfileError(isOnline() ? null : "You are offline. Reconnect to verify your account.");
          }
          return;
        }
        receivedServerSnapshot = true;
        applyServerProfile(u, snap, version);
      }, (err) => {
        if (version !== authVersion) return;
        setLoading(false);
        setProfileReady(false);
        setProfileError(err.message);
      });
    });

    const refreshProfile = async () => {
      const u = auth.currentUser;
      if (!u || !isOnline()) return;
      const version = authVersion;
      try {
        const snap = await getDocFromServer(doc(db, "users", u.uid));
        applyServerProfile(u, snap, version);
      } catch {
        if (version === authVersion && auth.currentUser?.uid === u.uid) {
          setLoading(false);
          setProfileReady(false);
          setProfileError("Could not verify your account. Check your connection and try again.");
        }
      }
    };
    if (typeof window !== "undefined") window.addEventListener("online", refreshProfile);

    return () => {
      unsubAuth();
      if (unsubProfile) unsubProfile();
      if (typeof window !== "undefined") window.removeEventListener("online", refreshProfile);
    };
  }, []);

  const role = profile?.role || null;
  const status = profile?.status || null;
  const isActive = status === "active";
  const logout = () => signOut(auth);

  return <Ctx.Provider value={{ user, profile, profileReady, role, status, isActive, loading, profileError, logout }}>{children}</Ctx.Provider>;
}

/** Route guard: requires auth + a specific role + active status. */
export function RequireRole({ roles, children }) {
  const { user, role, isActive, loading, profileError, profileReady } = useAuth();
  if (loading || (user && !profileReady && !profileError)) {
    return <div className="center"><div className="card" style={{ maxWidth: 420, textAlign: "center" }}><div className="spinner" /><h2>Verifying your account</h2><p className="muted">CMT is checking your secure profile. Reconnect if this takes too long.</p></div></div>;
  }
  if (!user) return <AuthGate />;
  if (profileError) return <div className="center"><div className="card" style={{ maxWidth: 420 }}><h2>Profile unavailable</h2><p className="muted">{profileError}</p></div></div>;
  if (!isActive) return <div className="center"><div className="card" style={{ maxWidth: 420 }}><h2>Account {role === "driver" ? "not approved" : "suspended"}</h2><p className="muted">Your account status is <b>{role}</b>. Contact CMT support if you believe this is a mistake.</p></div></div>;
  if (!roles.includes(role)) return <div className="center"><div className="card" style={{ maxWidth: 420 }}><h2>Access denied</h2><p className="muted">This area is restricted. Your role ({role || "none"}) does not have permission.</p></div></div>;
  return children;
}
function AuthGate() {
  return <div className="center"><div className="card" style={{ maxWidth: 420, textAlign: "center" }}><img src="/cmt-logo.webp" alt="CMT" style={{ width: 72 }} /><h2>Sign in required</h2><p className="muted">Please sign in to continue.</p><a className="btn primary block" href="/login">Go to sign in</a></div></div>;
}
