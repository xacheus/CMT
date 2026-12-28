import { useCallback, useEffect, useRef, useState } from "react";
import { subscriptions } from "./subscriptions";
import { backoffDelay, isTransient, userMessage } from "./errors.js";
import { isOnline } from "./network.js";

export const FIRESTORE_REQUEST_TIMEOUT_MS = 10000;
/** How long to wait for a local-cache snapshot before showing a saved empty view. */
export const OFFLINE_CACHE_WAIT_MS = 1200;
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

/**
 * Shared live-channel lifecycle: a short wait for the on-device cache when
 * service is down, a longer timeout when it is up, and explicit cleanup.
 *
 * `options.document` marks a single-document subscription. A document has no
 * honest "saved empty" answer the way a collection does: "no snapshot
 * received" and "the document does not exist" are different states. Serving
 * the latter whenever a dropped connection cuts a document read short would
 * report profiles and records that exist on CMT as missing, so a document
 * subscription only settles offline when it already holds a saved value.
 * `options.getState` reads the channel's current state for that check.
 */
function attachListener(emit, attach, { document = false, getState } = {}) {
  let active = true, unsubscribe = null, gotSnapshot = false;
  let slowTimer = null, offlineTimer = null;
  let lastState = getState?.() ?? null;
  const clearTimers = () => {
    clearTimeout(slowTimer);
    clearTimeout(offlineTimer);
  };
  const trackedEmit = (update) => {
    const next = emit(update);
    lastState = next;
    return next;
  };
  const onNext = (update) => {
    if (!active) return;
    gotSnapshot = true;
    clearTimers();
    trackedEmit(update);
  };
  const onError = (error) => {
    if (!active) return;
    gotSnapshot = true;
    clearTimers();
    trackedEmit((prev) => ({ ...prev, error: messageFor(error), loading: false }));
  };
  offlineTimer = setTimeout(() => {
    if (active && !gotSnapshot && !isOnline()) {
      // The saved view is a settled result for a collection. For a document,
      // a missing saved value means the document's state is simply unknown:
      // never claim it does not exist off a dropped connection, or a profile
      // that exists on CMT would be reported as not found. The request
      // timeout below then shows the honest "taking longer" message.
      if (document && !lastState?.data && !lastState?.exists) return;
      gotSnapshot = true;
      trackedEmit((prev) => ({ ...prev, error: "", loading: false, fromCache: true }));
    }
  }, OFFLINE_CACHE_WAIT_MS);
  slowTimer = setTimeout(() => {
    if (active && !gotSnapshot) trackedEmit((prev) => ({ ...prev, error: timeoutMessage, loading: false }));
  }, FIRESTORE_REQUEST_TIMEOUT_MS);

  import("./firestore.js").then((fs) => {
    if (!active) return;
    unsubscribe = attach(fs, onNext, onError);
  }).catch(onError);

  return () => { active = false; clearTimers(); unsubscribe?.(); };
}

/** Millis for client-side ordering (Firestore Timestamps, Dates or numbers). */
function orderMillis(value) {
  if (value?.toMillis) return value.toMillis();
  if (value instanceof Date) return value.getTime();
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Subscribe to a collection query; the records SDK loads on demand.
 *
 * Index resilience: a filtered + ordered query needs its composite index
 * deployed (firestore.indexes.json). If the live project is missing that
 * index the server answers failed-precondition forever and Retry can never
 * succeed — the header then shows a permanent "Alerts unavailable". So on
 * exactly that error the subscription falls back once to the same filter
 * without server ordering/limit, sorts newest-first on the device and
 * applies the same limit. Once the index is deployed the server-ordered
 * query succeeds directly and the fallback is never used.
 */
function subscribeCollection(chan, emit, name, filters, orderBy, limitTo) {
  let fallbackUnsub = null;
  const detachFallback = () => { try { fallbackUnsub?.(); } catch { /* already closed */ } fallbackUnsub = null; };
  const stop = attachListener(emit, (fs, onNext, onError) => {
    const handleError = (error) => {
      const needsIndex = orderBy && filters.length > 0
        && (error?.code === "failed-precondition" || /failed-precondition|index/i.test(String(error?.message || "")));
      if (!needsIndex || fallbackUnsub) { onError(error); return; }
      try {
        let q = fs.collection(fs.db, name);
        filters.forEach(([field, op, value]) => { q = fs.query(q, fs.where(field, op, value)); });
        fallbackUnsub = fs.onSnapshot(q, { includeMetadataChanges: true }, (snap) => {
          const fromCache = Boolean(snap.metadata?.fromCache);
          const dir = orderBy[1] === "asc" ? 1 : -1;
          const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
            .sort((a, b) => dir * (orderMillis(a[orderBy[0]]) - orderMillis(b[orderBy[0]])));
          onNext((prev) => ({ ...prev, rows: limitTo ? rows.slice(0, limitTo) : rows, error: "", loading: false, fetched: true, fromCache }));
        }, onError);
      } catch {
        onError(error);
      }
    };
    let q;
    try {
      q = fs.collection(fs.db, name);
      filters.forEach(([field, op, value]) => { q = fs.query(q, fs.where(field, op, value)); });
      if (orderBy) q = fs.query(q, fs.orderBy(orderBy[0], orderBy[1] || "asc"));
      if (limitTo) q = fs.query(q, fs.limit(limitTo));
    } catch (error) {
      handleError(error);
      return null;
    }
    return fs.onSnapshot(q, { includeMetadataChanges: true }, (snap) => {
      const fromCache = Boolean(snap.metadata?.fromCache);
      // Offline cached snapshots are the saved view, not an error.
      if (fromCache && !isOnline()) {
        onNext((prev) => ({ ...prev, rows: snap.docs.map((d) => ({ id: d.id, ...d.data() })), error: "", loading: false, fetched: true, fromCache: true }));
      } else {
        onNext((prev) => ({ ...prev, rows: snap.docs.map((d) => ({ id: d.id, ...d.data() })), error: "", loading: false, fetched: true, fromCache }));
      }
    }, handleError);
  }, { getState: () => chan.state });
  return () => { detachFallback(); stop(); };
}

/** Subscribe to one document; the records SDK loads on demand. */
function subscribeDocument(chan, emit, path) {
  return attachListener(emit, (fs, onNext, onError) => fs.onSnapshot(fs.doc(fs.db, path), { includeMetadataChanges: true }, (snap) => {
    const fromCache = Boolean(snap.metadata?.fromCache);
    onNext((prev) => ({
      ...prev,
      data: snap.exists() ? { id: snap.id, ...snap.data() } : null,
      exists: snap.exists(),
      // `fetched` distinguishes "a snapshot actually arrived and the
      // document is absent" from "still loading / paused / offline". Only
      // the former may be reported to the user as a missing profile.
      fetched: true,
      error: "",
      loading: false,
      fromCache,
    }));
  }, onError), { document: true, getState: () => chan.state });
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
 *
 * `fromCache` is true when the rows came from the device's saved data.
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
  const [state, setState] = useState({ rows: [], error: "", loading: enabled, fetched: false, fromCache: false });

  useEffect(() => {
    if (!enabled) {
      if (!callerEnabled) {
        setState({ rows: [], error: "", loading: false, fetched: false, fromCache: false });
      } else {
        // Paused because the tab is hidden: keep the last rows on screen.
        setState((current) => (current.loading ? { ...current, loading: false } : current));
      }
      return undefined;
    }
    const channel = subscriptions.acquire(queryKey, (chan, emit) => subscribeCollection(chan, emit, name, JSON.parse(filterKey), options.orderBy, limitTo));
    let active = true;
    const listener = (next) => { if (active) setState({ rows: next.rows, error: next.error, loading: next.loading, fetched: Boolean(next.fetched), fromCache: Boolean(next.fromCache) }); };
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
  const [state, setState] = useState({ data: null, exists: false, fetched: false, error: "", loading: enabled, fromCache: false });

  useEffect(() => {
    if (!enabled) {
      if (!callerEnabled) {
        setState({ data: null, exists: false, fetched: false, error: "", loading: false, fromCache: false });
      } else {
        setState((current) => (current.loading ? { ...current, loading: false } : current));
      }
      return undefined;
    }
    const channel = subscriptions.acquire(key, (chan, emit) => subscribeDocument(chan, emit, path));
    let active = true;
    const listener = (next) => { if (active) setState({ data: next.data, exists: next.exists, fetched: Boolean(next.fetched), error: next.error, loading: next.loading, fromCache: Boolean(next.fromCache) }); };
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
