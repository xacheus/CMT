import { useEffect, useState } from "react";

/**
 * A clock that re-renders on an interval.
 *
 * Live/stale location labels are a function of wall-clock time, not of the
 * Firestore document: a driver whose phone stops sending updates must stop
 * being shown as "live" even though no new snapshot arrives. Components that
 * classify a fix use this so the label ages out on its own.
 */
export default function useNow(intervalMs = 30_000, enabled = true) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return undefined;
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs, enabled]);
  return now;
}
