import { useCallback, useEffect, useRef, useState } from "react";
import { collection, doc, limit, onSnapshot, orderBy, query, where } from "firebase/firestore";
import { db } from "./firebase";

export const FIRESTORE_REQUEST_TIMEOUT_MS = 10000;
const messageFor = (error) => error?.message || "The Firestore request could not be completed. Please try again.";
const timeoutMessage = "The Firestore request timed out. Check your connection and try again.";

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
  const queryKey = `${name}|${filterKey}|${orderByKey}|${limitTo}`;
  const [state, setState] = useState({ rows: [], error: "", loading: enabled });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const rowsRef = useRef([]);
  const keyRef = useRef(queryKey);

  useEffect(() => {
    if (!enabled) {
      if (!callerEnabled) {
        // Caller-disabled (e.g. signed out): drop the previous rows entirely.
        rowsRef.current = [];
        setState({ rows: [], error: "", loading: false });
      } else {
        // Paused because the tab is hidden: keep the last rows on screen and
        // stop the spinner; resuming replays from the local cache first.
        setState((current) => (current.loading ? { ...current, loading: false } : current));
      }
      return undefined;
    }
    const sameQuery = keyRef.current === queryKey;
    keyRef.current = queryKey;
    if (!sameQuery) rowsRef.current = [];
    // On resume/retry of the same query, keep showing the previous rows
    // instead of flashing a blank loading state.
    setState({ rows: rowsRef.current, error: "", loading: rowsRef.current.length === 0 });
    let q;
    try {
      q = collection(db, name);
      JSON.parse(filterKey).forEach(([field, op, value]) => { q = query(q, where(field, op, value)); });
      if (orderByKey) {
        const [field, direction] = JSON.parse(orderByKey);
        q = query(q, orderBy(field, direction || "asc"));
      }
      if (limitTo) q = query(q, limit(limitTo));
    } catch (error) {
      setState({ rows: [], error: messageFor(error), loading: false });
      return undefined;
    }
    let active = true;
    const timer = setTimeout(() => {
      if (active && rowsRef.current.length === 0) setState({ rows: [], error: timeoutMessage, loading: false });
    }, FIRESTORE_REQUEST_TIMEOUT_MS);
    const unsubscribe = onSnapshot(q, (snap) => {
      if (!active) return;
      clearTimeout(timer);
      const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      rowsRef.current = rows;
      setState({ rows, error: "", loading: false });
    }, (error) => {
      if (!active) return;
      clearTimeout(timer);
      setState({ rows: [], error: messageFor(error), loading: false });
    });
    return () => { active = false; clearTimeout(timer); unsubscribe(); };
  }, [name, filterKey, orderByKey, limitTo, enabled, attempt]);

  return { ...state, retry };
}

/** Subscribe to one Firestore document, including a distinct missing-document state. */
export function useFirestoreDocument(path, options = {}) {
  const pauseWhenHidden = options.pauseWhenHidden !== false;
  const visible = useVisible(pauseWhenHidden);
  const callerEnabled = options.enabled !== false && Boolean(path);
  const enabled = callerEnabled && visible;
  const [state, setState] = useState({ data: null, exists: false, error: "", loading: enabled });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const dataRef = useRef(null);
  const pathRef = useRef(path);

  useEffect(() => {
    if (!enabled) {
      if (!callerEnabled) {
        // Caller-disabled (no path yet, e.g. booking has no driver): never
        // show the previous document's data.
        dataRef.current = null;
        setState({ data: null, exists: false, error: "", loading: false });
      } else {
        setState((current) => (current.loading ? { ...current, loading: false } : current));
      }
      return undefined;
    }
    const samePath = pathRef.current === path;
    pathRef.current = path;
    if (!samePath) dataRef.current = null;
    setState((current) => ({
      data: samePath ? current.data : null,
      exists: samePath ? current.exists : false,
      error: "",
      loading: !dataRef.current,
    }));
    let active = true;
    const timer = setTimeout(() => {
      if (active && !dataRef.current) {
        setState({ data: null, exists: false, error: timeoutMessage, loading: false });
      }
    }, FIRESTORE_REQUEST_TIMEOUT_MS);
    const unsubscribe = onSnapshot(doc(db, path), (snap) => {
      if (!active) return;
      clearTimeout(timer);
      const data = snap.exists() ? { id: snap.id, ...snap.data() } : null;
      dataRef.current = data;
      setState({ data, exists: snap.exists(), error: "", loading: false });
    }, (error) => {
      if (!active) return;
      clearTimeout(timer);
      setState({ data: null, exists: false, error: messageFor(error), loading: false });
    });
    return () => { active = false; clearTimeout(timer); unsubscribe(); };
  }, [path, enabled, attempt]);

  return { ...state, retry };
}

/** Run a one-off async read with the same retryable state contract. */
export function useAsyncData(loader, deps = []) {
  const [state, setState] = useState({ data: null, error: "", loading: true });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  useEffect(() => {
    let active = true;
    setState({ data: null, error: "", loading: true });
    const timer = setTimeout(() => {
      if (active) setState({ data: null, error: timeoutMessage, loading: false });
    }, FIRESTORE_REQUEST_TIMEOUT_MS);
    Promise.resolve().then(loader).then((data) => {
      if (!active) return;
      clearTimeout(timer);
      setState({ data, error: "", loading: false });
    }).catch((error) => {
      if (!active) return;
      clearTimeout(timer);
      setState({ data: null, error: messageFor(error), loading: false });
    });
    return () => { active = false; clearTimeout(timer); };
    // The caller supplies the values that determine the request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, ...deps]);

  return { ...state, retry };
}
