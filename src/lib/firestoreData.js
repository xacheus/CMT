import { useCallback, useEffect, useRef, useState } from "react";
import { subscriptions } from "./subscriptions";
import { backoffDelay, isTransient, userMessage } from "./errors.js";

export const FIRESTORE_REQUEST_TIMEOUT_MS = 10000;
/** Automatic retries for a dropped connection (never for permission errors). */
export const MAX_AUTO_RETRIES = 2;
const messageFor = (error) => userMessage(error);
const timeoutMessage = "This is taking longer than usual. Please tap Retry.";

/**
 * Track tab visibility so realtime listeners can pause while the app is in
 * the background (the common case on phones) and resume — cache-first —
 * when it returns. Pass { pauseWhenHidden: false } for the rare listener
 * that must never pause.
 */
function useVisible(pauseWhenHidden) {
  const [visible, setVisible] = useState(
    () => !pauseWhenHidden || typeof document === "undefined" || document.visibilityState !== "hidden",
  );
  useEffect(() => {
    if (!pauseWhenHidden || typeof document === "undefined") return undefined;
    const update = () => setVisible(document.visibilityState !== "hidden");
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, [pauseWhenHidden]);
  return visible;
}

/** Subscribe to a collection query; Firestore and the query builders load on demand. */
function subscribeCollection(emit, name, filters, orderBy, limitTo) {
  let active = true, unsubscribe = null;
  const timer = setTimeout(() => {
    if (active) emit((prev) => ({ ...prev, error: timeoutMessage, loading: false }));
  }, FIRESTORE_REQUEST_TIMEOUT_MS);
  import("./firestore.js").then((fs) => {
    if (!active) return;
    let q;
    try {
      q = fs.collection(fs.db, name);
      filters.forEach(([field, op, value]) => { q = fs.query(q, fs.where(field, op, value)); });
      if (orderBy) q = fs.query(q, fs.orderBy(orderBy[0], orderBy[1] || "asc"));
      if (limitTo) q = fs.query(q, fs.limit(limitTo));
    } catch (error) {
      clearTimeout(timer);
      emit((prev) => ({ ...prev, error: messageFor(error), loading: false }));
      return;
    }
    unsubscribe = fs.onSnapshot(q, (snap) => {
      if (!active) return;
      clearTimeout(timer);
      emit((prev) => ({ ...prev, rows: snap.docs.map((d) => ({ id: d.id, ...d.data() })), error: "", loading: false }));
    }, (error) => {
      if (!active) return;
      clearTimeout(timer);
      emit((prev) => ({ ...prev, error: messageFor(error), loading: false }));
    });
  }).catch((error) => {
    if (!active) return;
    clearTimeout(timer);
    emit((prev) => ({ ...prev, error: messageFor(error), loading: false }));
  });
  return () => { active = false; clearTimeout(timer); unsubscribe?.(); };
}

/** Subscribe to one Firestore document; Firestore loads on demand. */
function subscribeDocument(emit, path) {
  let active = true, unsubscribe = null;
  const timer = setTimeout(() => {
    if (active) emit((prev) => ({ ...prev, error: timeoutMessage, loading: false }));
  }, FIRESTORE_REQUEST_TIMEOUT_MS);
  import("./firestore.js").then((fs) => {
    if (!active) return;
    unsubscribe = fs.onSnapshot(fs.doc(fs.db, path), (snap) => {
      if (!active) return;
      clearTimeout(timer);
      emit((prev) => ({
        ...prev,
        data: snap.exists() ? { id: snap.id, ...snap.data() } : null,
        exists: snap.exists(),
        error: "",
        loading: false,
      }));
    }, (error) => {
      if (!active) return;
      clearTimeout(timer);
      emit((prev) => ({ ...prev, error: messageFor(error), loading: false }));
    });
  }).catch((error) => {
    if (!active) return;
    clearTimeout(timer);
    emit((prev) => ({ ...prev, error: messageFor(error), loading: false }));
  });
  return () => { active = false; clearTimeout(timer); unsubscribe?.(); };
}

/**
 * Retry a failed live query a couple of times with jittered backoff. A phone
 * that briefly loses signal recovers without the customer having to tap
 * anything; a non-transient failure (e.g. permission) is left to the user.
 */
function useAutoRetry(error, retry, resetKey) {
  const attempts = useRef(0);
  useEffect(() => { attempts.current = 0; }, [resetKey]);
  useEffect(() => {
    if (!error || !isTransient(error) || attempts.current >= MAX_AUTO_RETRIES) return undefined;
    const timer = setTimeout(() => {
      attempts.current += 1;
      retry();
    }, backoffDelay(attempts.current + 1));
    return () => clearTimeout(timer);
  }, [error, retry]);
}

/**
 * Subscribe to a collection query and expose explicit loading/error states.
 * Filters are primitive field/operator/value tuples, as used by the existing pages.
 *
 * Data-saving options:
 *  - orderBy: ["createdAt", "desc"] — newest first (needs the composite
 *    index defined in firestore.indexes.json when combined with a filter).
 *  - limitTo: maximum documents received. Bounds first sync and the fan-out
 *    of every later change; prefer it on display lists and broadcast queries
 *    (e.g. status == "requested"), never on queries that feed money totals.
 *  - pauseWhenHidden (default true): unsubscribe while the tab is hidden.
 */
export function useFirestoreCollection(name, filters = [], options = {}) {
  const pauseWhenHidden = options.pauseWhenHidden !== false;
  const visible = useVisible(pauseWhenHidden);
  const callerEnabled = options.enabled !== false;
  const enabled = callerEnabled && visible;
  const filterKey = JSON.stringify(filters);
  const orderByKey = options.orderBy ? JSON.stringify(options.orderBy) : "";
  const limitTo = options.limitTo || 0;
  const queryKey = `col|${name}|${filterKey}|${orderByKey}|${limitTo}`;
  const [state, setState] = useState({ rows: [], error: "", loading: enabled });

  useEffect(() => {
    if (!enabled) {
      if (!callerEnabled) {
        setState({ rows: [], error: "", loading: false });
      } else {
        // Paused because the tab is hidden: keep the last rows on screen.
        setState((current) => (current.loading ? { ...current, loading: false } : current));
      }
      return undefined;
    }
    const channel = subscriptions.acquire(queryKey, (emit) => subscribeCollection(emit, name, JSON.parse(filterKey), options.orderBy, limitTo));
    let active = true;
    const listener = (next) => { if (active) setState({ rows: next.rows, error: next.error, loading: next.loading }); };
    channel.listeners.add(listener);
    listener(channel.state);
    return () => { active = false; subscriptions.release(queryKey, channel, listener); };
    // queryKey captures name, filters, orderBy and limitTo; options.orderBy is
    // reflected in orderByKey and may be a fresh array literal each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryKey, enabled]);

  const retry = useCallback(() => subscriptions.retry(queryKey), [queryKey]);
  useAutoRetry(state.error, retry, queryKey);
  return { ...state, retry };
}

/** Subscribe to one Firestore document, including a distinct missing-document state. */
export function useFirestoreDocument(path, options = {}) {
  const pauseWhenHidden = options.pauseWhenHidden !== false;
  const visible = useVisible(pauseWhenHidden);
  const callerEnabled = options.enabled !== false && Boolean(path);
  const enabled = callerEnabled && visible;
  const key = path ? `doc|${path}` : "";
  const [state, setState] = useState({ data: null, exists: false, error: "", loading: enabled });

  useEffect(() => {
    if (!enabled) {
      if (!callerEnabled) {
        setState({ data: null, exists: false, error: "", loading: false });
      } else {
        setState((current) => (current.loading ? { ...current, loading: false } : current));
      }
      return undefined;
    }
    const channel = subscriptions.acquire(key, (emit) => subscribeDocument(emit, path));
    let active = true;
    const listener = (next) => { if (active) setState({ data: next.data, exists: next.exists, error: next.error, loading: next.loading }); };
    channel.listeners.add(listener);
    listener(channel.state);
    return () => { active = false; subscriptions.release(key, channel, listener); };
  }, [key, path, enabled]);

  const retry = useCallback(() => (key ? subscriptions.retry(key) : undefined), [key]);
  useAutoRetry(state.error, retry, key);
  return { ...state, retry };
}

/** Run a one-off async read with the same retryable state contract. */
export function useAsyncData(loader, deps = []) {
  const depsKey = JSON.stringify(deps);
  const [state, setState] = useState({ data: null, error: "", loading: true });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const dataRef = useRef(null);
  const keyRef = useRef(depsKey);

  useEffect(() => {
    let active = true;
    const sameKey = keyRef.current === depsKey;
    keyRef.current = depsKey;
    if (!sameKey) dataRef.current = null;
    // Show the last known value while revalidating the same request.
    setState({ data: dataRef.current, error: "", loading: true });
    const timer = setTimeout(() => {
      if (active) setState({ data: dataRef.current, error: timeoutMessage, loading: false });
    }, FIRESTORE_REQUEST_TIMEOUT_MS);
    Promise.resolve().then(loader).then((data) => {
      if (!active) return;
      clearTimeout(timer);
      dataRef.current = data;
      setState({ data, error: "", loading: false });
    }).catch((error) => {
      if (!active) return;
      clearTimeout(timer);
      setState({ data: sameKey ? dataRef.current : null, error: messageFor(error), loading: false });
    });
    return () => { active = false; clearTimeout(timer); };
    // The caller supplies the values that determine the request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, depsKey]);

  useAutoRetry(state.error, retry, depsKey);
  return { ...state, retry };
}
