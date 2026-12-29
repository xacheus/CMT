import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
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
  const createListener = (channel, fn) => {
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

/**
 * Data-usage guard for live streams.
 *
 * Every `useFirestoreCollection` / admin `useCollection` call downloads its
 * documents on every open and re-sends every later change, so each one must
 * either be bounded with `limitTo` (or the shared RECENT_PAGE option) or sit
 * on a short, documented exception list: money totals that must stay exact,
 * review queues where an old pending item must never fall out, one-row
 * equality lookups, and small fixed directories.
 */
test("every live collection stream is bounded or explicitly justified", () => {
  const root = path.resolve(new URL("..", import.meta.url).pathname);
  const srcRoot = path.join(root, "src");
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.jsx?$/.test(entry.name)) files.push(full);
    }
  };
  walk(srcRoot);

  /** Extract every hook call with its full argument text (paren-balanced). */
  function extractCalls(source) {
    const calls = [];
    const re = /\buseFirestoreCollection\s*\(|\buseCollection\s*\(/g;
    let match;
    while ((match = re.exec(source))) {
      // The hook/wrapper declarations themselves are not call sites.
      const before = source.slice(Math.max(0, match.index - 24), match.index);
      if (/(?:export\s+)?function\s+$/.test(before)) continue;
      const open = match.index + match[0].length - 1;
      let depth = 0, quote = null, end = open;
      for (let i = open; i < source.length; i++) {
        const ch = source[i];
        if (quote) {
          if (ch === "\\") { i += 1; continue; }
          if (ch === quote) quote = null;
          continue;
        }
        if (ch === '"' || ch === "'" || ch === "`") { quote = ch; continue; }
        if (ch === "(") depth += 1;
        else if (ch === ")") { depth -= 1; if (depth === 0) { end = i; break; } }
      }
      calls.push({ offset: match.index, args: source.slice(open + 1, end) });
    }
    return calls;
  }

  function enclosingFunction(source, offset) {
    const re = /function\s+([A-Za-z_$][\w$]*)\s*\(/g;
    let name = null, match;
    const head = source.slice(0, offset);
    while ((match = re.exec(head))) name = match[1];
    return name || "(module)";
  }

  // file::function::collection — the documented unbounded exceptions.
  const ALLOWED_UNBOUNDED = new Set([
    // Wallet page sums every payment into the "approved payments" total.
    "Passenger.jsx::WalletPage::payments",
    // Single-row lookups: two equality filters pin at most one rating doc.
    "Passenger.jsx::PassengerHome::ratings",
    "Delivery.jsx::DeliveryRating::ratings",
    // Exact lifetime driver balance (money totals stay unbounded by policy).
    "Driver.jsx::DriverEarnings::bookings",
    "Driver.jsx::DriverEarnings::deliveries",
    "Driver.jsx::DriverEarnings::withdrawals",
    // Live all-time operational and financial totals on the admin overview.
    "Admin.jsx::AdminDashboard::users",
    "Admin.jsx::AdminDashboard::drivers",
    "Admin.jsx::AdminDashboard::bookings",
    "Admin.jsx::AdminDashboard::deliveries",
    "Admin.jsx::AdminDashboard::payments",
    // Wallet liabilities and withdrawal totals must stay exact (money policy).
    "Admin.jsx::AdminDashboard::wallets",
    "Admin.jsx::AdminDashboard::withdrawals",
    // Payment review queue: an old pending item must never leave the list.
    "Admin.jsx::AdminPayments::payments",
    "Admin.jsx::AdminPayments::withdrawals",
    // Wallet deposit queue and customer balances (money policy).
    "Admin.jsx::AdminWallets::payments",
    "Admin.jsx::AdminWallets::wallets",
    // Report exports and totals need the complete history (money policy).
    "Admin.jsx::AdminReports::bookings",
    "Admin.jsx::AdminReports::deliveries",
    "Admin.jsx::AdminReports::payments",
    "Admin.jsx::AdminReports::drivers",
    "Admin.jsx::AdminReports::withdrawals",
    // Small fixed directories: fleet roster and configured service areas.
    "Admin.jsx::AdminFleet::drivers",
    "Admin.jsx::AdminPricing::service_areas",
  ]);

  const offenders = [];
  let seen = 0;
  let indirect = 0;
  for (const file of files) {
    const source = fs.readFileSync(file, "utf8");
    const relative = path.relative(srcRoot, file);
    const base = path.basename(file);
    for (const call of extractCalls(source)) {
      const firstArg = call.args.trimStart();
      const literal = /^"([^"]+)"/.exec(firstArg);
      if (!literal) {
        // The admin useCollection wrapper forwards a variable collection name;
        // anything else indirect would dodge this guard.
        assert.match(firstArg, /^name\b/, `${relative}: indirect collection call must go through the useCollection wrapper`);
        indirect += 1;
        continue;
      }
      seen += 1;
      const collection = literal[1];
      const fn = enclosingFunction(source, call.offset);
      // limitTo: 0 is falsy in the hook, so it would not actually bound
      // anything; any other positive or computed value (e.g. lowData ? 20 : 100) does.
      const bounded = (/limitTo\s*:/.test(call.args) && !/limitTo\s*:\s*0\b/.test(call.args))
        || /\bRECENT_PAGE\b/.test(call.args);
      if (!bounded && !ALLOWED_UNBOUNDED.has(`${base}::${fn}::${collection}`)) {
        offenders.push(`${relative} ${fn}() → "${collection}"`);
      }
    }
  }
  assert.ok(seen >= 35, `expected the extractor to find every stream (found ${seen})`);
  assert.equal(indirect, 1, "only the useCollection wrapper may forward a variable collection name");
  assert.deepEqual(offenders, [], `live streams must be bounded with limitTo/RECENT_PAGE or allowlisted:\n${offenders.join("\n")}`);
});
