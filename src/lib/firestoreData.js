import { useCallback, useEffect, useState } from "react";
import { collection, doc, onSnapshot, query, where } from "firebase/firestore";
import { db } from "./firebase";

export const FIRESTORE_REQUEST_TIMEOUT_MS = 10000;
const messageFor = (error) => error?.message || "The Firestore request could not be completed. Please try again.";
const timeoutMessage = "The Firestore request timed out. Check your connection and try again.";

/**
 * Subscribe to a collection query and expose explicit loading/error states.
 * Filters are primitive field/operator/value tuples, as used by the existing pages.
 */
export function useFirestoreCollection(name, filters = [], options = {}) {
  const enabled = options.enabled !== false;
  const filterKey = JSON.stringify(filters);
  const [state, setState] = useState({ rows: [], error: "", loading: enabled });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  useEffect(() => {
    let active = true;
    if (!enabled) {
      setState({ rows: [], error: "", loading: false });
      return () => { active = false; };
    }
    setState({ rows: [], error: "", loading: true });
    let q;
    try {
      q = collection(db, name);
      JSON.parse(filterKey).forEach(([field, op, value]) => { q = query(q, where(field, op, value)); });
    } catch (error) {
      setState({ rows: [], error: messageFor(error), loading: false });
      return () => { active = false; };
    }
    const timer = setTimeout(() => {
      if (active) setState({ rows: [], error: timeoutMessage, loading: false });
    }, FIRESTORE_REQUEST_TIMEOUT_MS);
    const unsubscribe = onSnapshot(q, (snap) => {
      if (!active) return;
      clearTimeout(timer);
      setState({ rows: snap.docs.map((d) => ({ id: d.id, ...d.data() })), error: "", loading: false });
    }, (error) => {
      if (!active) return;
      clearTimeout(timer);
      setState({ rows: [], error: messageFor(error), loading: false });
    });
    return () => { active = false; clearTimeout(timer); unsubscribe(); };
  }, [name, filterKey, enabled, attempt]);

  return { ...state, retry };
}

/** Subscribe to one Firestore document, including a distinct missing-document state. */
export function useFirestoreDocument(path, options = {}) {
  const enabled = options.enabled !== false && Boolean(path);
  const [state, setState] = useState({ data: null, exists: false, error: "", loading: enabled });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  useEffect(() => {
    let active = true;
    if (!enabled) {
      setState({ data: null, exists: false, error: "", loading: false });
      return () => { active = false; };
    }
    setState({ data: null, exists: false, error: "", loading: true });
    const timer = setTimeout(() => {
      if (active) setState({ data: null, exists: false, error: timeoutMessage, loading: false });
    }, FIRESTORE_REQUEST_TIMEOUT_MS);
    const unsubscribe = onSnapshot(doc(db, path), (snap) => {
      if (!active) return;
      clearTimeout(timer);
      setState({ data: snap.exists() ? { id: snap.id, ...snap.data() } : null, exists: snap.exists(), error: "", loading: false });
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
