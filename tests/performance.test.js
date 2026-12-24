import { test } from "node:test";
import assert from "node:assert/strict";
import { createCachedRequest, readStoredCache, writeStoredCache } from "../src/lib/cache.js";
import { imageWidth, optimized } from "../src/lib/media.js";
import { dataSaverState, getDataSaverOverride, isLowData, setDataSaverOverride } from "../src/lib/network.js";
import { createSubscriptionRegistry } from "../src/lib/subscriptions.js";

test("Cloudinary display URLs are sized once and are safe to re-optimize", () => {
  const raw = "https://res.cloudinary.com/cmt/image/upload/v1700000000/cmt/banners/a.jpg";
  assert.equal(
    optimized(raw, 800),
    "https://res.cloudinary.com/cmt/image/upload/w_800,q_auto,f_auto/v1700000000/cmt/banners/a.jpg",
  );
  // Re-optimizing for low data must replace the width, not stack a second transform.
  assert.equal(optimized(optimized(raw, 800), 360), optimized(raw, 360));
  assert.equal(optimized(""), "");
  assert.equal(imageWidth(true), 360);
  assert.equal(imageWidth(false), 800);
});

test("cached requests deduplicate concurrent calls and honour TTL", async () => {
  let calls = 0;
  const load = createCachedRequest(1000, 2);
  const job = () => { calls += 1; return Promise.resolve("value"); };
  const [a, b] = await Promise.all([load("k", job), load("k", job)]);
  assert.equal(a, "value");
  assert.equal(b, "value");
  assert.equal(calls, 1, "duplicate in-flight requests share one loader");
  assert.equal(await load("k", job), "value");
  assert.equal(calls, 1, "cached result avoids a second read");

  load.clear();
  await load("k", job);
  assert.equal(calls, 2, "clear invalidates the cache");

  let failures = 0;
  const fail = createCachedRequest(1000, 2);
  await assert.rejects(() => fail("bad", () => { failures += 1; throw new Error("offline"); }));
  await assert.rejects(() => fail("bad", () => { failures += 1; throw new Error("offline"); }));
  assert.equal(failures, 2, "failed reads are never cached");
});

test("stored public cache reports freshness and survives bad JSON", () => {
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, v),
    removeItem: (k) => storage.delete(k),
  };
  writeStoredCache("public", ["a"], 60_000);
  assert.deepEqual(readStoredCache("public"), { value: ["a"], fresh: true });
  storage.set("public", "{not json");
  assert.equal(readStoredCache("public"), null);
  delete globalThis.localStorage;
});

test("data-saver override wins over network hints", () => {
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, v),
    removeItem: (k) => storage.delete(k),
  };
  const originalConnection = globalThis.navigator?.connection;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { connection: { saveData: false, effectiveType: "4g" } },
  });
  setDataSaverOverride(null);
  assert.equal(getDataSaverOverride(), null);
  assert.equal(dataSaverState(), "auto");
  assert.equal(isLowData(), false);
  globalThis.navigator.connection = { saveData: false, effectiveType: "3g" };
  assert.equal(isLowData(), true, "3G uses low-data paths automatically");
  setDataSaverOverride("off");
  assert.equal(isLowData(), false, "manual off overrides a slow connection");
  setDataSaverOverride("on");
  assert.equal(isLowData(), true);
  assert.equal(dataSaverState(), "on");
  setDataSaverOverride(null);
  if (originalConnection && globalThis.navigator) globalThis.navigator.connection = originalConnection;
  delete globalThis.localStorage;
});

test("identical queries share one live subscription and reuse its last snapshot", () => {
  let clock = 1000;
  const registry = createSubscriptionRegistry({ ttlMs: 500, now: () => clock });
  let starts = 0, cancels = 0, emit = null;
  const createListener = (fn) => {
    starts += 1;
    emit = fn;
    return () => { cancels += 1; };
  };

  const a = registry.acquire("notifications", createListener);
  const b = registry.acquire("notifications", createListener);
  assert.equal(starts, 1, "two consumers open only one stream");
  const seenA = [], seenB = [];
  const listenerA = (s) => seenA.push(s), listenerB = (s) => seenB.push(s);
  a.listeners.add(listenerA);
  b.listeners.add(listenerB);

  emit(() => ({ ...a.state, rows: [{ id: "n1" }], loading: false }));
  assert.equal(seenA.length, 1);
  assert.equal(seenB.length, 1);
  assert.equal(registry.size, 1);

  registry.release("notifications", a, listenerA);
  assert.equal(cancels, 0, "stream stays alive while one consumer remains");

  // Simulate unmounting the last consumer, then remounting for the same query.
  registry.release("notifications", b, listenerB);
  assert.equal(cancels, 1, "last consumer leaving tears the stream down");
  assert.equal(registry.size, 0);

  clock += 100;
  const c = registry.acquire("notifications", createListener);
  assert.equal(starts, 2, "a fresh stream is opened on remount");
  assert.equal(c.state.rows.length, 1, "cached snapshot renders instantly");
  assert.equal(c.state.loading, false);
  assert.equal(registry.get("notifications"), c);

  // Retry restarts the shared stream and clears the error without losing rows.
  const listenerC = () => {};
  c.listeners.add(listenerC);
  registry.retry("notifications");
  assert.equal(starts, 3);
  assert.equal(c.state.error, "");
  assert.equal(c.state.rows.length, 1);

  // Expired cached snapshots are not reused.
  registry.release("notifications", c, listenerC);
  clock += 600;
  const d = registry.acquire("notifications", createListener);
  assert.equal(d.state.loading, true);
  assert.equal(d.state.rows.length, 0);
});
