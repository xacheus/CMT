/** Small in-memory TTL cache with request deduplication. No private data is persisted. */
export function createCachedRequest(ttlMs = 10 * 60 * 1000, maxEntries = 50) {
  const entries = new Map();
  const pending = new Map();

  return function cachedRequest(key, loader) {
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
  };
}
