/** Small in-memory TTL cache with request deduplication. No private data is persisted. */
export function createCachedRequest(ttlMs = 10 * 60 * 1000, maxEntries = 50) {
  const entries = new Map();
  const pending = new Map();

  function cachedRequest(key, loader) {
    const now = Date.now();
    const hit = entries.get(key);
    if (hit && hit.expires > now) return Promise.resolve(hit.value);
    if (hit) entries.delete(key);
    if (pending.has(key)) return pending.get(key);

    const request = Promise.resolve()
      .then(loader)
      .then((value) => {
        entries.set(key, { value, expires: Date.now() + ttlMs });
        if (entries.size > maxEntries) entries.delete(entries.keys().next().value);
        return value;
      })
      .finally(() => pending.delete(key));
    pending.set(key, request);
    return request;
  }
  cachedRequest.clear = () => entries.clear();
  return cachedRequest;
}

/**
 * Persistent cache for PUBLIC data only (e.g. landing-page promotions).
 * Never store anything user-specific here — use the in-memory cache above
 * or Firestore's own IndexedDB cache for private data.
 * Returns { value, fresh } or null when nothing usable is stored.
 */
export function readStoredCache(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.value === undefined) return null;
    return { value: parsed.value, fresh: Date.now() < (parsed.expires || 0) };
  } catch {
    return null;
  }
}

export function writeStoredCache(key, value, ttlMs = 30 * 60 * 1000) {
  try {
    localStorage.setItem(key, JSON.stringify({ value, expires: Date.now() + ttlMs }));
  } catch { /* storage unavailable (private mode / quota): caching is best-effort */ }
}
