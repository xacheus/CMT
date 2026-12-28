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

test("an offline query settles on the saved view and is never later turned into a timeout error", () => {
  // Regression: the offline-cache fallback emitted the saved-empty view but
  // did not mark the request settled, so the request timeout scheduled at
  // attach time fired ten seconds later and turned the saved view into a
  // false error ("Alerts unavailable" in the header notification badge).
  const source = fs.readFileSync(path.join(root, "src", "lib", "firestoreData.js"), "utf8");
  const offlineFallback = source.match(/offlineTimer = setTimeout\([\s\S]*?OFFLINE_CACHE_WAIT_MS\);/);
  assert.ok(offlineFallback, "the offline saved-view fallback timer is present");
  assert.match(offlineFallback[0], /gotSnapshot = true/, "the offline fallback must mark the request settled so the timeout timer cannot fire afterwards");
  assert.match(offlineFallback[0], /error: "", loading: false, fromCache: true/, "the fallback keeps the saved view, not an error");
});

test("an offline document subscription never reports a document as missing without a saved value", () => {
  // Regression: the offline saved-view fallback settled a single-document
  // channel as exists:false whenever no snapshot had arrived yet, so the
  // driver dashboard showed "Your driver profile was not found" for profiles
  // that exist on CMT whenever a dropped connection cut the document read
  // short. A document has no honest saved-empty answer: "no snapshot
  // received" is not "the document does not exist".
  const source = fs.readFileSync(path.join(root, "src", "lib", "firestoreData.js"), "utf8");
  const offlineFallback = source.match(/offlineTimer = setTimeout\([\s\S]*?OFFLINE_CACHE_WAIT_MS\);/);
  assert.ok(offlineFallback, "the offline saved-view fallback timer is present");
  assert.match(offlineFallback[0], /if \(document && !lastState\?\.data && !lastState\?\.exists\) return;/,
    "a document channel holding no saved value must not settle as missing offline");
  const subscribeDocument = source.match(/function subscribeDocument\(chan, emit, path\)[\s\S]*?\{ document: true, getState: \(\) => chan\.state \}/);
  assert.ok(subscribeDocument, "document subscriptions opt into the missing-guard");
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

test("payment settings defaults are imported where they are used (DEFAULT_PAYMENT_SETTINGS regression)", async () => {
  // `export * from "./constants.js"` re-exports a name without binding it in
  // domain.js, so getPaymentSettings() threw "DEFAULT_PAYMENT_SETTINGS is not
  // defined" whenever the settings document was missing (fresh deployments).
  const domainSource = fs.readFileSync(path.join(root, "src", "lib", "domain.js"), "utf8");
  assert.match(
    domainSource,
    /import\s*\{[^}]*\bDEFAULT_PAYMENT_SETTINGS\b[^}]*\}\s*from\s*["']\.\/constants\.js["']/,
    "domain.js must import DEFAULT_PAYMENT_SETTINGS locally, not only re-export it",
  );
  const { DEFAULT_PAYMENT_SETTINGS } = await import("../src/lib/constants.js");
  assert.equal(DEFAULT_PAYMENT_SETTINGS.currency, "ZMW");
  assert.ok(DEFAULT_PAYMENT_SETTINGS.methods.includes("cash"));
  assert.ok(DEFAULT_PAYMENT_SETTINGS.instructions.cmt_wallet.length > 0);
  // domain.js itself is bundler-resolved (extensionless "./firestore"), so the
  // regression guard is the import above plus the defaults' shape here; the
  // production build additionally proves the name is no longer a free variable.
  assert.ok(domainSource.includes("DEFAULT_PAYMENT_SETTINGS.instructions"), "getPaymentSettings merges missing documents over the defaults");
});

test("the build-time precache manifest covers lazy route chunks and versions itself", async () => {
  const { precacheUrlsFromAssets, precacheVersion, injectPrecacheManifest } = await import("../scripts/cmt-precache.mjs");
  const urls = precacheUrlsFromAssets([
    "assets/index-ABC123.js",
    "assets/Passenger-XYZ.js",
    "assets/Admin-QWE.css",
    "index.html",
    "assets/logo.png",
    "cmt-sw.js",
  ]);
  assert.deepEqual(urls, ["/assets/Admin-QWE.css", "/assets/Passenger-XYZ.js", "/assets/index-ABC123.js"]);

  const swSource = fs.readFileSync(path.join(root, "public", "cmt-sw.js"), "utf8");
  const injected = injectPrecacheManifest(swSource, urls);
  assert.ok(!injected.includes("__CMT_PRECACHE"), "both build tokens are replaced");
  assert.match(injected, /"\/assets\/Passenger-XYZ\.js"/, "lazy route chunks are precached, not just the entry");
  assert.notEqual(precacheVersion(urls), precacheVersion([...urls, "/assets/NewChunk-1.js"]), "a changed asset list changes the cache version");
  assert.equal(precacheVersion(urls), precacheVersion([...urls].reverse()), "version is order-independent");
});

/** In-memory CacheStorage stand-in keyed by URL, close enough for worker tests. */
function mockCaches() {
  const byName = new Map();
  const keyOf = (req) => (typeof req === "string" ? req : req.url);
  const makeCache = (store) => ({
    add: async (url) => { store.set(keyOf(url), new Response(`cached:${keyOf(url)}`)); },
    match: async (req) => store.get(keyOf(req)) || null,
    put: async (req, res) => { store.set(keyOf(req), res); },
    keys: async () => [...store.keys()].map((url) => ({ url })),
    delete: async (req) => store.delete(keyOf(req)),
  });
  const open = async (name) => {
    if (!byName.has(name)) byName.set(name, makeCache(new Map()));
    return byName.get(name);
  };
  return {
    open,
    match: async (req) => {
      for (const cache of byName.values()) {
        const hit = await cache.match(req);
        if (hit) return hit;
      }
      return null;
    },
    keys: async () => [...byName.keys()],
    delete: async (name) => byName.delete(name),
    seed: async (name, url, body) => { await (await open(name)).put(url, new Response(body)); },
  };
}

function loadWorker(source, { caches, fetchImpl } = {}) {
  const handlers = {};
  const sandbox = {
    URL,
    Response,
    console,
    setTimeout,
    clearTimeout,
    fetch: fetchImpl || (async () => { throw new Error("service unavailable"); }),
    caches,
    self: {
      location: { origin: "https://cmt.example" },
      addEventListener: (name, fn) => { handlers[name] = fn; },
      skipWaiting: () => {},
      clients: { claim: () => {} },
    },
  };
  vm.runInNewContext(source, sandbox);
  assert.ok(handlers.install && handlers.fetch, "worker registers install and fetch handlers");
  return handlers;
}

const flushAsync = () => new Promise((resolve) => setTimeout(resolve, 20));

test("install precaches the build-manifest assets, including lazy chunks and the offline page", async () => {
  const { injectPrecacheManifest } = await import("../scripts/cmt-precache.mjs");
  const swSource = fs.readFileSync(path.join(root, "public", "cmt-sw.js"), "utf8");
  const injected = injectPrecacheManifest(swSource, ["/assets/Passenger-XYZ.js", "/assets/Admin-QWE.css"]);

  const added = new Set();
  let installed = null;
  const cache = {
    add: async (url) => { added.add(url); },
    match: async (url) => (url === "/index.html"
      ? new Response('<script type="module" src="/assets/index-ABC.js"></script>')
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
      addEventListener: (name, fn) => { if (name === "install") installed = fn; },
      skipWaiting: () => {},
      clients: { claim: () => {} },
    },
  };
  vm.runInNewContext(injected, sandbox);
  await new Promise((resolve) => installed({ waitUntil: resolve }));
  assert.ok(added.has("/offline.html"), "the offline fallback page is precached");
  assert.ok(added.has("/assets/Passenger-XYZ.js"), "lazy passenger chunk is precached from the build manifest");
  assert.ok(added.has("/assets/Admin-QWE.css"), "lazy admin stylesheet is precached from the build manifest");
  assert.ok(added.has("/assets/index-ABC.js"), "entry assets parsed from index.html still arm the shell");
});

test("a navigation with no cached shell falls back to the branded offline page", async () => {
  const swSource = fs.readFileSync(path.join(root, "public", "cmt-sw.js"), "utf8");
  const version = swSource.match(/const VERSION = "([^"]+)"/)[1];
  const caches = mockCaches();
  await caches.seed(version, "/offline.html", "CMT saved pages offline body");
  const handlers = loadWorker(swSource, { caches }); // fetch rejects: service is down

  let responsePromise = null;
  handlers.fetch({
    request: { method: "GET", mode: "navigate", url: "https://cmt.example/driver" },
    respondWith: (promise) => { responsePromise = promise; },
  });
  const response = await responsePromise;
  assert.equal(await response.text(), "CMT saved pages offline body");
});

test("previously viewed map tiles are served from the device while service is down", async () => {
  const swSource = fs.readFileSync(path.join(root, "public", "cmt-sw.js"), "utf8");
  const caches = mockCaches();
  let fetches = 0;
  const handlers = loadWorker(swSource, {
    caches,
    fetchImpl: async () => { fetches += 1; return new Response("tile-bytes", { status: 200 }); },
  });
  const tileRequest = () => ({ method: "GET", mode: "cors", url: "https://tile.openstreetmap.org/14/100/200.png" });
  const ask = (request) => {
    let promise = null;
    handlers.fetch({ request, respondWith: (p) => { promise = p; } });
    return promise;
  };

  const first = await ask(tileRequest());
  assert.equal(await first.text(), "tile-bytes");
  assert.equal(fetches, 1);
  await flushAsync(); // the worker stores the tile clone asynchronously

  const second = await ask(tileRequest());
  assert.equal(await second.text(), "tile-bytes", "the saved tile is served without the network");
  assert.equal(fetches, 1, "a cached tile is never re-fetched");

  // Private cross-origin traffic is still left completely alone.
  let otherPromise = null;
  handlers.fetch({
    request: { method: "GET", mode: "cors", url: "https://example.com/private.json" },
    respondWith: (p) => { otherPromise = p; },
  });
  assert.equal(otherPromise, null, "other cross-origin requests are not intercepted");
});

test("profile verification serves the saved profile only for reachability failures", async () => {
  const { isTransient } = await import("../src/lib/errors.js");
  // Failures that mean CMT could not be reached — the saved profile stands in.
  for (const error of [
    { code: "unavailable" },
    { code: "deadline-exceeded" },
    new Error("Failed to fetch"),
    new Error("network request failed"),
  ]) {
    assert.equal(isTransient(error), true, `${JSON.stringify(error)} is a reachability failure`);
  }
  // An explicit server refusal must never be papered over with cached access.
  for (const error of [
    { code: "permission-denied", message: "Missing or insufficient permissions." },
    { code: "unauthenticated", message: "Request is missing authentication credentials." },
    new Error("Your CMT profile was not found."),
  ]) {
    assert.equal(isTransient(error), false, `${JSON.stringify(error)} is a refusal`);
  }

  // The component classifies every verification failure before choosing
  // between the saved profile and an error screen.
  const source = fs.readFileSync(path.join(root, "src", "context", "AuthContext.jsx"), "utf8");
  assert.match(source, /import \{ isTransient \} from "\.\.\/lib\/errors\.js"/);
  assert.match(source, /const serviceUnreachable = \(error\) => !isOnline\(\) \|\| isTransient\(error\)/);
  const timeout = source.match(/scheduleVerificationTimeout = useCallback[\s\S]*?\}, \[applyCachedProfile/);
  assert.ok(timeout, "the verification timeout helper is present");
  assert.match(timeout[0], /if \(applyCachedProfile\(u, version\)\) return;/,
    "an unanswered verification serves the saved profile");
  assert.doesNotMatch(timeout[0], /!isOnline\(\) && applyCachedProfile/,
    "the browser's online flag is not the only trigger for the fallback");
  assert.match(source, /serviceUnreachable\(error\)/,
    "listener and refresh failures are classified before choosing cache or error");
});

test("a saved road route answers when the routing services cannot be reached", async () => {
  const env = mockBrowser(); // the browser still reports a connection
  const realFetch = globalThis.fetch;
  try {
    const places = await import("../src/lib/offlinePlaces.js");
    const maps = await import("../src/lib/maps.js");
    const origin = { lat: -11.2164, lng: 33.1586 }, destination = { lat: -11.22, lng: 33.17 };
    places.saveCachedRoute(origin, destination, { points: [origin, destination], distanceKm: 2.1, durationMinutes: 6 });
    globalThis.fetch = async () => { throw new Error("Failed to fetch"); };

    const route = await maps.calculateRoute(origin, destination);
    assert.equal(route.distanceKm, 2.1, "the last real road route is served");
    assert.equal(route.durationMinutes, 6);
    assert.equal(route.provider, "saved_route");
    assert.equal(route.fromCache, true);
    assert.notEqual(route.routeUnavailable, true);

    // Without a saved route the honest answer is still "unavailable" —
    // a distance is never fabricated.
    const other = await maps.calculateRoute({ lat: -10.5, lng: 30.5 }, { lat: -10.6, lng: 30.7 });
    assert.equal(other.routeUnavailable, true);
    assert.equal(other.distanceKm, null);
    assert.equal(other.points.length, 0);
  } finally {
    globalThis.fetch = realFetch;
    env.restore();
  }
});

test("place search answers from places this device already knows when the search service is unreachable", async () => {
  const env = mockBrowser(); // the browser still reports a connection
  const realFetch = globalThis.fetch;
  try {
    const places = await import("../src/lib/offlinePlaces.js");
    const maps = await import("../src/lib/maps.js");
    places.saveLocalPlaces([
      { name: "Chama Market", lat: -11.216, lng: 33.159 },
      { name: "Chama Boma Clinic", lat: -11.23, lng: 33.17 },
    ]);
    globalThis.fetch = async () => { throw new Error("Failed to fetch"); };

    const results = await maps.searchPlaces("market");
    assert.deepEqual(results.map((p) => p.name), ["Chama Market"], "a saved place answers the query");
    assert.equal(Number.isFinite(results[0].lat), true);

    // Nothing known for this query still fails honestly instead of guessing.
    await assert.rejects(() => maps.searchPlaces("zzzz-nowhere-known"));
  } finally {
    globalThis.fetch = realFetch;
    env.restore();
  }
});

test("an online write that fails for reachability reasons is queued; a refusal is not", async () => {
  const env = mockBrowser({ online: true });
  try {
    const q = await import("../src/lib/offlineQueue.js");
    const queued = await q.tryOfflineWrite({
      uid: "u1", kind: "profile.update", payload: { phone: "+260 970 000 000" },
      run: () => { throw new Error("Failed to fetch"); },
    });
    assert.equal(queued.queued, true, "a write that could not reach CMT is kept on the device");
    assert.equal(q.listPendingWrites("u1").length, 1);

    await assert.rejects(
      () => q.tryOfflineWrite({
        uid: "u1", kind: "profile.update", payload: { phone: "+260 970 000 001" },
        run: () => {
          const error = new Error("Missing or insufficient permissions.");
          error.code = "permission-denied";
          throw error;
        },
      }),
      /insufficient permissions/,
      "a server refusal reaches the customer and is never queued",
    );
    assert.equal(q.listPendingWrites("u1").length, 1, "only the reachability failure is queued");
    q.clearPendingWrites("u1");
  } finally {
    env.restore();
  }
});
