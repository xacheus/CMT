import { useCallback, useEffect, useState } from "react";
import { isOnline, useOnline } from "./network.js";
import { flushPendingWrites, listPendingWrites, onQueueChange } from "./offlineQueue.js";

/** Reactive outbox state: pending changes, sync progress, and a manual sync. */
export function useOfflineSync(uid) {
  const online = useOnline();
  const [pending, setPending] = useState(() => listPendingWrites(uid));
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(() => setPending(listPendingWrites(uid)), [uid]);
  useEffect(() => onQueueChange(refresh), [refresh]);

  const syncNow = useCallback(() => {
    if (!uid || !isOnline()) return Promise.resolve();
    setSyncing(true);
    return flushPendingWrites(uid).then(({ pending: remaining }) => {
      setError(remaining ? "Some saved changes could not be sent. They are still on this device." : "");
    }).finally(() => { setSyncing(false); refresh(); });
  }, [uid, refresh]);

  // Flush automatically as soon as service returns or a new change is queued
  // while online. A failed flush does not loop: it waits for another online
  // event or an explicit "Sync now" tap.
  useEffect(() => {
    if (online && uid && pending.length) syncNow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online, uid, pending.length]);

  return { pending, syncing, error, syncNow };
}
