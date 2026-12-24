import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const root = path.resolve(new URL("..", import.meta.url).pathname);

function mockBrowser({ online = true } = {}) {
  const storage = new Map();
  const listeners = new Map();
  const originalNavigator = globalThis.navigator;
  const originalLocalStorage = globalThis.localStorage;
  const originalWindow = globalThis.window;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: online } });
  globalThis.localStorage = {
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
    clear: () => storage.clear(),
  };
  globalThis.window = {
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name) => listeners.delete(name),
    dispatchEvent: () => {},
  };
  return {
    storage,
    restore() {
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: originalNavigator });
      if (originalLocalStorage === undefined) delete globalThis.localStorage;
      else globalThis.localStorage = originalLocalStorage;
      if (originalWindow === undefined) delete globalThis.window;
      else globalThis.window = originalWindow;
    },
  };
}

test("a cached profile grants only matching, active, non-admin sessions", async () => {
  const env = mockBrowser();
  try {
    const { readVerifiedProfile } = await import("../src/lib/offlineProfile.js");
    assert.equal(readVerifiedProfile("u1"), null, "nothing cached initially");
    localStorage.setItem("cmt:verified-profile", JSON.stringify({
      uid: "u1", at: Date.now(),
      profile: { uid: "u1", role: "user", status: "active", fullName: "Chanda", phone: "+260", fcmTokens: ["secret-token"] },
    }));
    const profile = readVerifiedProfile("u1");
    assert.equal(profile.role, "user");
    assert.equal(profile.fullName, "Chanda");
    assert.equal(profile.fcmTokens, undefined, "private tokens are never cached");
    assert.equal(readVerifiedProfile("u2"), null, "another account cannot use the cached profile");

    // Administrator access is deliberately never served from a cached role.
    localStorage.setItem("cmt:verified-profile", JSON.stringify({
      uid: "a1", at: Date.now(), profile: { uid: "a1", role: "admin", status: "active" },
    }));
    assert.equal(readVerifiedProfile("a1"), null, "admins must verify on the server");

    localStorage.setItem("cmt:verified-profile", JSON.stringify({
      uid: "u1", at: Date.now(), profile: { uid: "u1", role: "driver", status: "suspended" },
    }));
    assert.equal(readVerifiedProfile("u1"), null, "a cached inactive status grants nothing");

    localStorage.setItem("cmt:verified-profile", "{broken");
    assert.equal(readVerifiedProfile("u1"), null);
  } finally {
    env.restore();
  }
});

test("offline cache warming is bounded and excludes admin dashboards", async () => {
  const { queriesForRole } = await import("../src/lib/offlineWarm.js");
  assert.deepEqual(queriesForRole("a1", "admin"), []);
  assert.deepEqual(queriesForRole("", "user"), []);

  const passenger = queriesForRole("u1", "user");
  const driver = queriesForRole("d1", "driver");
  assert.ok(passenger.length >= 10);
  assert.ok(driver.length >= 8);
  for (const spec of [...passenger, ...driver]) {
    if (spec.kind === "doc") continue;
    assert.ok(spec.limitTo > 0 && spec.limitTo <= 100, `${spec.name} must stay bounded`);
    for (const [field, op, value] of spec.filters || []) {
      assert.equal(op, "==");
      assert.ok(value === "u1" || value === "d1" || value.startsWith("u1") || value.startsWith("d1"), "queries must be scoped to the signed-in user");
    }
  }
  const paths = passenger.map((q) => q.path);
  for (const needed of ["pricing_rules/default", "payment_settings/default", "wallets/u1", "bookings|passengerId|u1", "deliveries|passengerId|u1", "payments|userId|u1", "notifications|userId|u1"]) {
    assert.ok(paths.includes(needed), `${needed} should be warm for offline browsing`);
  }
});

test("the offline outbox enforces a strict whitelist and deduplicates by key", async () => {
  const env = mockBrowser({ online: false });
  try {
    const q = await import("../src/lib/offlineQueue.js");
    assert.equal(q.QUEUEABLE_KINDS.has("payment.submit"), false);
    assert.equal(q.QUEUEABLE_KINDS.has("booking.create"), false);
    assert.equal(q.QUEUEABLE_KINDS.has("admin.role.change"), false);
    assert.throws(() => q.enqueueOfflineWrite({ uid: "u1", kind: "payments.add", payload: {} }), /CMT cannot complete/);

    const first = q.enqueueOfflineWrite({ uid: "u1", kind: "notification.markRead", payload: { notificationId: "n1" }, key: "n1" });
    const again = q.enqueueOfflineWrite({ uid: "u1", kind: "notification.markRead", payload: { notificationId: "n1" }, key: "n1" });
    assert.equal(first.id, again.id);
    assert.equal(q.listPendingWrites("u1").length, 1, "repeated taps produce one queued change");
    assert.equal(q.listPendingWrites("u2").length, 0, "queues are scoped by account");
    q.discardPendingWrite(first.id);
    assert.equal(q.listPendingWrites("u1").length, 0);
  } finally {
    env.restore();
  }
});

test("queued writes are rebuilt with allowlisted fields only", async () => {
  const { sanitizedWrite } = await import("../src/lib/offlineQueue.js");
  const calls = [];
  const fs = {
    db: "DB",
    doc: (_, col, id) => `${col}/${id}`,
    collection: (_, col) => col,
    updateDoc: (ref, patch) => calls.push(["update", ref, patch]),
    setDoc: (ref, data) => calls.push(["set", ref, data]),
    addDoc: (col, data) => calls.push(["add", col, data]),
    serverTimestamp: () => "TS",
    writeBatch: () => ({ update: (ref, patch) => calls.push(["batch.update", ref, patch]), commit: () => calls.push(["batch.commit"]) }),
  };

  const profile = sanitizedWrite({ uid: "u1", kind: "profile.update", payload: { fullName: "Chanda", role: "admin", status: "active" } }, fs);
  profile();
  assert.deepEqual(calls[0], ["update", "users/u1", { fullName: "Chanda" }], "privileged fields cannot slip into a queued write");

  const address = sanitizedWrite({ uid: "u1", kind: "savedAddress.add", payload: { name: "Market", lat: -11.2, lng: 33.1, userId: "someone-else" } }, fs);
  address();
  assert.equal(calls[1][2].userId, "u1", "the authenticated uid always owns the queued document");

  const support = sanitizedWrite({ uid: "u1", kind: "support.submit", payload: { type: "complaint", subject: "Help", message: "Hi", status: "approved" } }, fs);
  support();
  assert.equal(calls[2][1], "complaints");
  assert.equal(calls[2][2].status, "open");

  const rating = sanitizedWrite({ uid: "u1", kind: "rating.submit", payload: { id: "b1", kind: "booking", driverId: "d1", stars: 5, passengerId: "someone-else" } }, fs);
  rating();
  assert.equal(calls[3][1], "ratings/b1");
  assert.equal(calls[3][2].passengerId, "u1");
  assert.equal(calls[3][2].bookingId, "b1");

  assert.equal(sanitizedWrite({ uid: "u1", kind: "profile.update", payload: {} }, fs), null, "empty writes are dropped");
  assert.equal(sanitizedWrite({ uid: "u1", kind: "support.submit", payload: { type: "admin.broadcast", subject: "x", message: "y" } }, fs), null, "unknown ticket types are dropped");
});

test("tryOfflineWrite queues safe changes offline and refuses privileged ones", async () => {
  const env = mockBrowser({ online: false });
  try {
    const { tryOfflineWrite, listPendingWrites, SERVICE_UNAVAILABLE } = await import("../src/lib/offlineQueue.js");
    let ran = false;
    const queued = await tryOfflineWrite({
      uid: "u1", kind: "profile.update", payload: { phone: "+260" },
      run: () => { ran = true; },
    });
    assert.equal(queued.queued, true);
    assert.equal(ran, false, "nothing is written while service is unavailable");
    assert.equal(listPendingWrites("u1").length, 1);

    await assert.rejects(
      () => tryOfflineWrite({ uid: "u1", kind: "payment.submit", run: () => { ran = true; } }),
      (error) => error.message === SERVICE_UNAVAILABLE,
    );
    assert.equal(ran, false, "payments are never queued or written offline");

    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });
    const live = await tryOfflineWrite({ uid: "u1", kind: "profile.update", payload: { phone: "+260" }, run: () => "ok" });
    assert.equal(live, "ok", "write runs immediately when service is available");
  } finally {
    env.restore();
  }
});

test("an offline flush makes no writes", async () => {
  const env = mockBrowser({ online: false });
  try {
    const q = await import("../src/lib/offlineQueue.js");
    q.enqueueOfflineWrite({ uid: "u1", kind: "notification.markRead", payload: { notificationId: "n1" }, key: "n1" });
    const result = await q.flushPendingWrites("u1");
    assert.equal(result.synced, 0);
    assert.equal(result.pending, 1);
  } finally {
    env.restore();
  }
});

test("saved places and routes support offline map views", async () => {
  const env = mockBrowser();
  try {
    const places = await import("../src/lib/offlinePlaces.js");
    places.saveRecent({ name: "Chama Market", lat: -11.216, lng: 33.159 });
    places.saveLocalPlaces([{ name: "Chama Boma", lat: -11.22, lng: 33.16 }, { name: "Market", lat: -11.217, lng: 33.158 }]);
    assert.deepEqual(places.searchLocalPlaces("market").map((p) => p.name).sort(), ["Chama Market", "Market"]);
    assert.equal(places.searchLocalPlaces("nowhere").length, 0);

    const origin = { lat: -11.2164, lng: 33.1586 }, destination = { lat: -11.22, lng: 33.17 };
    assert.equal(places.readCachedRoute(origin, destination), null);
    places.saveCachedRoute(origin, destination, { points: [origin, destination], distanceKm: 2.1, durationMinutes: 6 });
    const saved = places.readCachedRoute(origin, destination);
    assert.equal(saved.distanceKm, 2.1);
    assert.equal(saved.fromCache, true);
    places.clearLocalPlaces();
    assert.equal(places.readRecents().length, 0);
    assert.equal(places.readCachedRoute(origin, destination), null);
  } finally {
    env.restore();
  }
});

test("the app cache arms hashed entry assets without touching private data", () => {
  const swSource = fs.readFileSync(path.join(root, "public", "cmt-sw.js"), "utf8");
  const added = new Set();
  let installed = null;
  let handler = null;
  const cache = {
    add: async (url) => { added.add(url); return new Response("ok"); },
    match: async (url) => (url === "/index.html"
      ? new Response('<script type="module" src="/assets/index-ABC.js"></script><link rel="stylesheet" href="/assets/index-ABC.css">')
      : null),
  };
  const sandbox = {
    URL,
    Response,
    console,
    setTimeout,
    clearTimeout,
    caches: { open: async () => cache, match: async () => null, keys: async () => [] },
    self: {
      location: { origin: "https://cmt.example" },
      addEventListener: (name, fn) => { if (name === "install") installed = fn; if (name === "fetch") handler = fn; },
      skipWaiting: () => {},
      clients: { claim: () => {} },
    },
  };
  vm.runInNewContext(swSource, sandbox);
  assert.ok(installed, "an install handler is registered");
  assert.ok(handler, "a fetch handler is registered");
  let installWork = null;
  installed({ waitUntil: (promise) => { installWork = promise; } });
  assert.ok(installWork, "install uses waitUntil");
  return installWork.then(() => {
    assert.ok(added.has("/index.html"), "the shell is cached on install");
    assert.ok(added.has("/assets/index-ABC.js"), "the entry script is cached on install");
    assert.ok(added.has("/assets/index-ABC.css"), "the entry stylesheet is cached on install");
    assert.match(swSource, /url\.origin !== self\.location\.origin/);
    assert.match(swSource, /pathname\.startsWith\("\/api\/"\)/);
  });
});
