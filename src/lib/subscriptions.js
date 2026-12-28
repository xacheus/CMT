/**
 * Shared, reference-counted subscription channels with a short-lived snapshot
 * cache. Multiple components asking for the same query share one live stream;
 * the channel is torn down when its last consumer unsubscribes.
 *
 * Kept free of React and Firebase imports so the deduplication logic can be
 * unit-tested directly.
 */
export const SNAPSHOT_TTL_MS = 60 * 1000;
export const MAX_CACHED_SNAPSHOTS = 60;

export function createSubscriptionRegistry({
  ttlMs = SNAPSHOT_TTL_MS,
  maxEntries = MAX_CACHED_SNAPSHOTS,
  now = Date.now,
} = {}) {
  const channels = new Map();
  const snapshots = new Map();

  function remember(key, state) {
    snapshots.set(key, {
      value: { rows: state.rows, data: state.data, exists: state.exists, fetched: Boolean(state.fetched), fromCache: Boolean(state.fromCache) },
      expires: now() + ttlMs,
    });
    if (snapshots.size > maxEntries) snapshots.delete(snapshots.keys().next().value);
  }

  function recall(key) {
    const hit = snapshots.get(key);
    if (!hit) return null;
    if (hit.expires <= now()) { snapshots.delete(key); return null; }
    return hit.value;
  }

  function acquire(key, createListener) {
    let channel = channels.get(key);
    if (!channel) {
      const cached = recall(key);
      const hasValue = Boolean(cached?.rows?.length || cached?.data);
      channel = {
        listeners: new Set(),
        state: {
          rows: cached?.rows || [],
          data: cached?.data ?? null,
          exists: cached?.exists ?? false,
          fetched: Boolean(cached?.fetched),
          error: "",
          loading: !hasValue,
        },
        cancel: null,
        emit(update) {
          const next = typeof update === "function" ? update(this.state) : update;
          this.state = next;
          remember(key, next);
          this.listeners.forEach((fn) => fn(next));
          return next;
        },
        start() {
          this.cancel?.();
          this.cancel = createListener(this, (update) => this.emit(update));
        },
        retry() {
          this.emit((prev) => ({ ...prev, error: "", loading: !(prev.rows?.length || prev.data) }));
          this.start();
        },
      };
      channels.set(key, channel);
      channel.start();
    }
    return channel;
  }

  function release(key, channel, listener) {
    channel.listeners.delete(listener);
    if (channel.listeners.size === 0 && channels.get(key) === channel) {
      channel.cancel?.();
      channels.delete(key);
    }
  }

  function retry(key) {
    channels.get(key)?.retry();
  }

  return {
    acquire,
    release,
    retry,
    get: (key) => channels.get(key) || null,
    get size() { return channels.size; },
    get cachedSize() { return snapshots.size; },
  };
}

export const subscriptions = createSubscriptionRegistry();
