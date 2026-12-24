import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { isOnline } from "../lib/network";

const Ctx = createContext(null);
export const useAuth = () => useContext(Ctx);
export const PROFILE_VERIFICATION_TIMEOUT_MS = 10000;
const VALID_ROLES = new Set(["user", "driver", "admin"]);
const PROFILE_ERROR = "We could not verify your CMT profile just now. Please try again.";
const OFFLINE_PROFILE = "We could not verify your CMT profile just now. Please try again in a moment.";

/**
 * A local, non-sensitive hint that this device has signed in before. It is
 * never used for authorisation — only to decide whether a returning visitor
 * should see the verification screen (yes) or the landing page immediately
 * (no). The role always comes from a fresh server snapshot.
 */
const HINT_KEY = "cmt:signed-in";
export function hasSignedInHint() {
  try { return localStorage.getItem(HINT_KEY) === "1"; } catch { return false; }
}
function setSignedInHint(value) {
  try {
    if (value) localStorage.setItem(HINT_KEY, "1");
    else localStorage.removeItem(HINT_KEY);
  } catch { /* private mode: the hint simply does not persist */ }
}

export function AuthLoading({ label = "Verifying your account", message = "CMT is checking your secure account. This will finish or show a retry option shortly." }) {
  return <div className="center" role="status"><div className="card auth-state-card"><div className="spinner" aria-hidden="true" /><h2>{label}</h2><p className="muted">{message}</p></div></div>;
}

export function ProfileUnavailable({ message }) {
  const { user, refreshProfile } = useAuth();
  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    setRetrying(true);
    try { await refreshProfile(); } finally { setRetrying(false); }
  };
  return <div className="center" role="alert"><div className="card auth-state-card"><h2>Profile unavailable</h2><p className="muted">{message || PROFILE_ERROR}</p><div className="row auth-state-actions">{user && <button className="btn primary" onClick={retry} disabled={retrying}>{retrying ? "Retrying…" : "Retry verification"}</button>}<a className="btn ghost" href="/login">Go to sign in</a></div></div></div>;
}

/**
 * Authentication and profile state are deliberately separate. A cached
 * snapshot can make the header render, but it is never proof of a current
 * role. Only a fresh server snapshot can make protected content available.
 */
export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [profile, setProfile] = useState(null);
  const [profileReady, setProfileReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [profileError, setProfileError] = useState(null);
  const [hint, setHint] = useState(hasSignedInHint);
  const authVersion = useRef(0);
  const verificationTimer = useRef(null);
  const mounted = useRef(true);
  const authRef = useRef(null);

  const rememberHint = useCallback((value) => {
    setSignedInHint(value);
    setHint(value);
  }, []);

  const clearVerificationTimer = useCallback(() => {
    if (verificationTimer.current) clearTimeout(verificationTimer.current);
    verificationTimer.current = null;
  }, []);

  const isCurrent = useCallback((u, version) => mounted.current && authVersion.current === version && authRef.current?.currentUser?.uid === u.uid, []);

  const failProfile = useCallback((u, version, message) => {
    if (!isCurrent(u, version)) return;
    clearVerificationTimer();
    setLoading(false);
    setProfileReady(false);
    setProfile(null);
    // Never surface provider or SDK wording to the customer.
    setProfileError(message || PROFILE_ERROR);
  }, [clearVerificationTimer, isCurrent]);

  const applyServerProfile = useCallback((u, snap, version) => {
    if (!isCurrent(u, version) || snap.metadata?.fromCache || snap.metadata?.hasPendingWrites) return;
    clearVerificationTimer();
    setLoading(false);
    setProfileReady(true);
    setProfileError(null);
    if (!snap.exists()) {
      setProfile(null);
      setProfileError("Your CMT profile was not found. Please contact CMT support or sign in again.");
      return;
    }
    const data = snap.data();
    if (!data || !VALID_ROLES.has(data.role) || !data.status) {
      setProfile(null);
      setProfileError("Your CMT profile is incomplete. Please contact CMT support; access has not been granted.");
      return;
    }
    setProfile({ id: snap.id, ...data });
    try { localStorage.setItem("cmt:role", data.role); } catch { /* the hint is optional */ }
  }, [clearVerificationTimer, isCurrent]);

  const scheduleVerificationTimeout = useCallback((u, version) => {
    if (!isCurrent(u, version) || verificationTimer.current) return;
    verificationTimer.current = setTimeout(() => {
      verificationTimer.current = null;
      failProfile(u, version, isOnline() ? PROFILE_ERROR : OFFLINE_PROFILE);
    }, PROFILE_VERIFICATION_TIMEOUT_MS);
  }, [failProfile, isCurrent]);

  const refreshProfile = useCallback(async () => {
    const u = authRef.current?.currentUser;
    if (!u) return;
    const version = authVersion.current;
    if (!isOnline()) {
      failProfile(u, version, OFFLINE_PROFILE);
      return;
    }
    clearVerificationTimer();
    // Do not leave a previously verified role visible while re-verifying it.
    setProfile(null);
    setProfileReady(false);
    setProfileError(null);
    setLoading(true);
    scheduleVerificationTimeout(u, version);
    let requestTimer;
    try {
      const request = import("../lib/firestore.js").then(({ db, doc, getDocFromServer }) =>
        getDocFromServer(doc(db, "users", u.uid)));
      const timeout = new Promise((_, reject) => {
        requestTimer = setTimeout(() => reject(new Error(PROFILE_ERROR)), PROFILE_VERIFICATION_TIMEOUT_MS);
      });
      const snap = await Promise.race([request, timeout]);
      if (isCurrent(u, version)) applyServerProfile(u, snap, version);
    } catch (error) {
      failProfile(u, version, isOnline() ? PROFILE_ERROR : OFFLINE_PROFILE);
    } finally {
      if (requestTimer) clearTimeout(requestTimer);
    }
  }, [applyServerProfile, clearVerificationTimer, failProfile, isCurrent, scheduleVerificationTimeout]);

  useEffect(() => {
    mounted.current = true;
    let unsubProfile = null;
    let unsubscribeAuth = null;
    let receivedServerSnapshot = false;

    const start = async () => {
      let auth;
      try {
        // Loaded on demand: the account SDK is not part of the first paint.
        auth = await (await import("../lib/firebaseApp.js")).getAuthInstance();
      } catch {
        if (mounted.current) {
          setLoading(false);
          setProfileError("CMT sign-in is temporarily unavailable. Please try again.");
        }
        return;
      }
      if (!mounted.current) return;
      authRef.current = auth;
      const { onAuthStateChanged } = await import("firebase/auth");
      // The component may have unmounted while the SDK was loading.
      if (!mounted.current) return;

      unsubscribeAuth = onAuthStateChanged(auth, (u) => {
        const version = ++authVersion.current;
        clearVerificationTimer();
        if (unsubProfile) { unsubProfile(); unsubProfile = null; }
        receivedServerSnapshot = false;
        setUser(u);
        setProfile(null);
        setProfileReady(false);
        setProfileError(null);
        rememberHint(Boolean(u));
        if (!u) { setLoading(false); return; }

        setLoading(true);
        scheduleVerificationTimeout(u, version);
        import("../lib/firestore.js").then(({ db, doc, onSnapshot }) => {
          if (!isCurrent(u, version)) return;
          unsubProfile = onSnapshot(doc(db, "users", u.uid), { includeMetadataChanges: true }, (snap) => {
            if (!isCurrent(u, version)) return;
            if (snap.metadata?.fromCache || snap.metadata?.hasPendingWrites) {
              // Cached/local-write roles are not proof of current authorization.
              if (!isOnline()) failProfile(u, version, OFFLINE_PROFILE);
              else if (!receivedServerSnapshot) scheduleVerificationTimeout(u, version);
              return;
            }
            receivedServerSnapshot = true;
            applyServerProfile(u, snap, version);
          }, () => {
            failProfile(u, version, isOnline() ? PROFILE_ERROR : OFFLINE_PROFILE);
          });
        }).catch(() => {
          failProfile(u, version, isOnline() ? PROFILE_ERROR : OFFLINE_PROFILE);
        });
      }, () => {
        const version = ++authVersion.current;
        clearVerificationTimer();
        if (unsubProfile) { unsubProfile(); unsubProfile = null; }
        setUser(null);
        setProfile(null);
        setProfileReady(false);
        setLoading(false);
        setProfileError("Sign-in could not be verified. Please try again.");
      });
    };
    start();

    const refreshOnReconnect = () => { if (authRef.current?.currentUser) refreshProfile(); };
    const handleOffline = () => {
      const u = authRef.current?.currentUser;
      if (u) failProfile(u, authVersion.current, OFFLINE_PROFILE);
    };
    if (typeof window !== "undefined") {
      window.addEventListener("online", refreshOnReconnect);
      window.addEventListener("offline", handleOffline);
    }

    return () => {
      mounted.current = false;
      authVersion.current += 1;
      clearVerificationTimer();
      if (unsubscribeAuth) unsubscribeAuth();
      if (unsubProfile) unsubProfile();
      if (typeof window !== "undefined") {
        window.removeEventListener("online", refreshOnReconnect);
        window.removeEventListener("offline", handleOffline);
      }
    };
  }, [applyServerProfile, clearVerificationTimer, failProfile, refreshProfile, scheduleVerificationTimeout, isCurrent, rememberHint]);

  const role = profile?.role || null;
  const status = profile?.status || null;
  const isActive = status === "active";
  const logout = useCallback(async () => {
    setSignedInHint(false);
    setHint(false);
    try { localStorage.removeItem("cmt:role"); } catch { /* optional hint */ }
    await import("../lib/firebaseApp.js").then((m) => m.signOutCurrentUser()).catch(() => {});
  }, []);

  return <Ctx.Provider value={{ user, profile, profileReady, role, status, isActive, loading, profileError, refreshProfile, logout, hasHint: hint }}>{children}</Ctx.Provider>;
}

/** Route guard: requires auth + a specific role + active status. */
export function RequireRole({ roles, children }) {
  const { user, role, status, isActive, loading, profileError, profileReady } = useAuth();
  if (loading || (user && !profileReady && !profileError)) return <AuthLoading />;
  if (profileError) return <ProfileUnavailable message={profileError} />;
  if (!user) return <AuthGate />;
  if (!isActive) return <div className="center"><div className="card auth-state-card"><h2>Account access unavailable</h2><p className="muted">Your CMT account status is <b>{status || "unknown"}</b>. Contact CMT support if you believe this is a mistake.</p></div></div>;
  if (!roles.includes(role)) return <div className="center"><div className="card auth-state-card"><h2>Access denied</h2><p className="muted">This area is restricted. Your role ({role || "none"}) does not have permission.</p></div></div>;
  return children;
}

function AuthGate() {
  return <div className="center"><div className="card auth-state-card"><img src="/cmt-wordmark.svg" alt="CMT — Chama Mobility Transport" width={560} height={96} style={{ width: "min(260px, 80%)", height: "auto" }} /><h2>Sign in required</h2><p className="muted">Please sign in to continue.</p><a className="btn primary block" href="/login">Go to sign in</a></div></div>;
}
