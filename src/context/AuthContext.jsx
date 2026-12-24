import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { isOnline } from "../lib/network";
import { isTransient } from "../lib/errors.js";
import { forgetVerifiedProfile, hasSignedInHint, readVerifiedProfile, rememberVerifiedProfile, setSignedInHint } from "../lib/offlineProfile";

const Ctx = createContext(null);
export const useAuth = () => useContext(Ctx);
export const PROFILE_VERIFICATION_TIMEOUT_MS = 10000;
const VALID_ROLES = new Set(["user", "driver", "admin"]);
const PROFILE_ERROR = "We could not verify your CMT profile just now. Please try again.";
const OFFLINE_PROFILE = "We could not verify your CMT profile just now. Please try again in a moment.";
const ADMIN_OFFLINE = "Administrator tools need a fresh CMT verification. Please try again in a moment.";

/**
 * True when verification failed because CMT could not be reached — not
 * because the server refused this account. A browser can report a
 * connection that never arrives (signed-in Wi-Fi without internet), so the
 * online flag alone is not proof either way: only a reachability failure
 * may fall back to the saved profile. An explicit refusal never does.
 */
const serviceUnreachable = (error) => !isOnline() || isTransient(error);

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
 * snapshot can keep the header and personal pages readable while service is
 * down, but it is never proof of a current role for privileged operations.
 * Only a fresh server snapshot can grant a live or administrator session.
 */
export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [profile, setProfile] = useState(null);
  const [profileReady, setProfileReady] = useState(false);
  const [offlineMode, setOfflineMode] = useState(false);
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
    setOfflineMode(false);
    setProfile(null);
    // Never surface provider or SDK wording to the customer.
    setProfileError(message || PROFILE_ERROR);
  }, [clearVerificationTimer, isCurrent]);

  /** Use the last verified profile for read-only browsing when service is down. */
  const applyCachedProfile = useCallback((u, version) => {
    if (!isCurrent(u, version)) return false;
    const cached = readVerifiedProfile(u.uid);
    if (!cached) return false;
    clearVerificationTimer();
    setLoading(false);
    setProfileReady(true);
    setOfflineMode(true);
    setProfileError(null);
    setProfile(cached);
    return true;
  }, [clearVerificationTimer, isCurrent]);

  const applyServerProfile = useCallback((u, snap, version) => {
    if (!isCurrent(u, version) || snap.metadata?.fromCache || snap.metadata?.hasPendingWrites) return;
    clearVerificationTimer();
    setLoading(false);
    setProfileReady(true);
    setOfflineMode(false);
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
    rememberVerifiedProfile(u.uid, data);
    try { localStorage.setItem("cmt:role", data.role); } catch { /* the hint is optional */ }
  }, [clearVerificationTimer, isCurrent]);

  const scheduleVerificationTimeout = useCallback((u, version) => {
    if (!isCurrent(u, version) || verificationTimer.current) return;
    verificationTimer.current = setTimeout(() => {
      verificationTimer.current = null;
      // No server answer arrived within the window — a refusal reaches the
      // error paths long before this, so an unanswered verification means
      // the service could not be reached. The last verified profile, when
      // this device holds one, stands in until CMT responds again, whatever
      // the browser's own online flag reports.
      if (applyCachedProfile(u, version)) return;
      failProfile(u, version, OFFLINE_PROFILE);
    }, PROFILE_VERIFICATION_TIMEOUT_MS);
  }, [applyCachedProfile, failProfile, isCurrent]);

  const refreshProfile = useCallback(async () => {
    const u = authRef.current?.currentUser;
    if (!u) return;
    const version = authVersion.current;
    if (!isOnline()) {
      if (!applyCachedProfile(u, version)) failProfile(u, version, OFFLINE_PROFILE);
      return;
    }
    clearVerificationTimer();
    // Do not leave a previously verified role visible while re-verifying it.
    setProfile(null);
    setProfileReady(false);
    setOfflineMode(false);
    setProfileError(null);
    setLoading(true);
    scheduleVerificationTimeout(u, version);
    let requestTimer;
    try {
      const request = import("../lib/firestore.js").then(({ db, doc, getDocFromServer }) =>
        getDocFromServer(doc(db, "users", u.uid)));
      const timeout = new Promise((_, reject) => {
        requestTimer = setTimeout(() => {
          // Never answered in time: flagged as a reachability failure so the
          // catch below serves the saved profile instead of an error screen.
          const error = new Error(PROFILE_ERROR);
          error.code = "deadline-exceeded";
          reject(error);
        }, PROFILE_VERIFICATION_TIMEOUT_MS);
      });
      const snap = await Promise.race([request, timeout]);
      if (isCurrent(u, version)) applyServerProfile(u, snap, version);
    } catch (error) {
      const unreachable = serviceUnreachable(error);
      if (unreachable && applyCachedProfile(u, version)) return;
      failProfile(u, version, unreachable ? OFFLINE_PROFILE : PROFILE_ERROR);
    } finally {
      if (requestTimer) clearTimeout(requestTimer);
    }
  }, [applyCachedProfile, applyServerProfile, clearVerificationTimer, failProfile, isCurrent, scheduleVerificationTimeout]);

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
        setOfflineMode(false);
        setProfileError(null);
        rememberHint(Boolean(u));
        if (!u) { setLoading(false); return; }

        setLoading(true);
        // A returning signed-in account sees its saved details right away
        // while the live profile listener waits to reconnect.
        if (!isOnline() && applyCachedProfile(u, version)) {
          // Listener still starts below so access refreshes on reconnect.
        } else {
          scheduleVerificationTimeout(u, version);
        }
        import("../lib/firestore.js").then(({ db, doc, onSnapshot }) => {
          if (!isCurrent(u, version)) return;
          unsubProfile = onSnapshot(doc(db, "users", u.uid), { includeMetadataChanges: true }, (snap) => {
            if (!isCurrent(u, version)) return;
            if (snap.metadata?.fromCache || snap.metadata?.hasPendingWrites) {
              // Cached/local-write roles are not proof of current authorization.
              if (!isOnline()) {
                if (!applyCachedProfile(u, version)) failProfile(u, version, OFFLINE_PROFILE);
              } else if (!receivedServerSnapshot) scheduleVerificationTimeout(u, version);
              return;
            }
            receivedServerSnapshot = true;
            applyServerProfile(u, snap, version);
          }, (error) => {
            // A reachability failure serves the saved profile; an explicit
            // server refusal (revoked or deleted account) is surfaced.
            const unreachable = serviceUnreachable(error);
            if (unreachable && applyCachedProfile(u, version)) return;
            failProfile(u, version, unreachable ? OFFLINE_PROFILE : PROFILE_ERROR);
          });
        }).catch((error) => {
          const unreachable = serviceUnreachable(error);
          if (unreachable && applyCachedProfile(u, version)) return;
          failProfile(u, version, unreachable ? OFFLINE_PROFILE : PROFILE_ERROR);
        });
      }, () => {
        const version = ++authVersion.current;
        clearVerificationTimer();
        if (unsubProfile) { unsubProfile(); unsubProfile = null; }
        setUser(null);
        setProfile(null);
        setProfileReady(false);
        setOfflineMode(false);
        setLoading(false);
        setProfileError("Sign-in could not be verified. Please try again.");
      });
    };
    start();

    const refreshOnReconnect = () => { if (authRef.current?.currentUser) refreshProfile(); };
    const handleOffline = () => {
      const u = authRef.current?.currentUser;
      if (u && !applyCachedProfile(u, authVersion.current)) failProfile(u, authVersion.current, OFFLINE_PROFILE);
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
  }, [applyCachedProfile, applyServerProfile, clearVerificationTimer, failProfile, refreshProfile, scheduleVerificationTimeout, isCurrent, rememberHint]);

  const role = profile?.role || null;
  const status = profile?.status || null;
  const isActive = status === "active";
  const logout = useCallback(async () => {
    setSignedInHint(false);
    setHint(false);
    forgetVerifiedProfile();
    import("../lib/offlinePlaces.js").then((m) => m.clearLocalPlaces()).catch(() => {});
    try { localStorage.removeItem("cmt:role"); } catch { /* optional hint */ }
    await import("../lib/firebaseApp.js").then((m) => m.signOutCurrentUser()).catch(() => {});
  }, []);

  return <Ctx.Provider value={{ user, profile, profileReady, offlineMode, verified: profileReady && !offlineMode, role, status, isActive, loading, profileError, refreshProfile, logout, hasHint: hint }}>{children}</Ctx.Provider>;
}

/** Route guard: requires auth + a specific role + active status. */
export function RequireRole({ roles, children }) {
  const { user, role, status, isActive, loading, profileError, profileReady, offlineMode } = useAuth();
  if (loading || (user && !profileReady && !profileError)) return <AuthLoading />;
  if (offlineMode && roles.includes("admin")) return <ProfileUnavailable message={ADMIN_OFFLINE} />;
  if (profileError) return <ProfileUnavailable message={profileError} />;
  if (!user) return <AuthGate />;
  if (!isActive) return <div className="center"><div className="card auth-state-card"><h2>Account access unavailable</h2><p className="muted">Your CMT account status is <b>{status || "unknown"}</b>. Contact CMT support if you believe this is a mistake.</p></div></div>;
  if (!roles.includes(role)) return <div className="center"><div className="card auth-state-card"><h2>Access denied</h2><p className="muted">This area is restricted. Your role ({role || "none"}) does not have permission.</p></div></div>;
  return children;
}

function AuthGate() {
  return <div className="center"><div className="card auth-state-card"><img src="/cmt-wordmark.svg" alt="CMT — Chama Mobility Transport" width={560} height={96} style={{ width: "min(260px, 80%)", height: "auto" }} /><h2>Sign in required</h2><p className="muted">Please sign in to continue.</p><a className="btn primary block" href="/login">Go to sign in</a></div></div>;
}
