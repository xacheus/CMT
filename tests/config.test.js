import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(new URL("..", import.meta.url).pathname);
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("deployment headers cache immutable assets and always revalidate the app shell", () => {
  const config = JSON.parse(read("vercel.json"));
  const headerFor = (source) => {
    const entry = config.headers.find((item) => item.source === source);
    assert.ok(entry, `no header rule for ${source}`);
    return Object.fromEntries(entry.headers.map((header) => [header.key.toLowerCase(), header.value]));
  };
  assert.match(headerFor("/assets/(.*)")["cache-control"], /immutable/);
  assert.equal(headerFor("/index.html")["cache-control"], "public, max-age=0, must-revalidate");
  assert.equal(headerFor("/cmt-sw.js")["cache-control"], "no-cache");
  assert.equal(headerFor("/cmt-sw.js")["service-worker-allowed"], "/");
  assert.equal(headerFor("/cmt-push-sw.js")["service-worker-allowed"], "/cmt-push/");
  // Privacy/security basics, without a frame blocker that would break embeds.
  const globalHeaders = Object.fromEntries(config.headers.find((item) => item.source === "/(.*)").headers.map((h) => [h.key.toLowerCase(), h.value]));
  assert.equal(globalHeaders["x-content-type-options"], "nosniff");
  assert.ok(!("x-frame-options" in globalHeaders));
  assert.match(globalHeaders["permissions-policy"], /geolocation=\(self\)/);
  // SPA fallback still exists (deep links must open the app).
  assert.ok(config.rewrites.some((rewrite) => rewrite.destination === "/index.html"));
});

test("the app cache never stores private data; only bounded public map tiles leave the origin", () => {
  const sw = read("public/cmt-sw.js");
  assert.match(sw, /url\.origin !== self\.location\.origin/, "cross-origin requests are left alone");
  assert.match(sw, /pathname\.startsWith\("\/api\/"\)/, "API calls are never cached");
  assert.match(sw, /request\.method !== "GET"/, "non-GET requests are never cached");
  assert.match(sw, /request\.mode === "navigate"/, "navigations are handled separately");
  assert.match(sw, /networkFirst/, "the app shell is fetched from the network first");
  assert.match(sw, /caches\.delete/, "old versions are cleaned up on activate");
  assert.match(sw, /NAV_TIMEOUT_MS/, "a slow network falls back to the cached shell instead of hanging");
  assert.ok(!/cdn|googleapis|cloudinary|firebase/i.test(sw), "the worker caches only CMT's own files");
  // The single cross-origin exception is public map imagery, size-bounded so
  // offline map views cannot grow without limit. No private record, payment
  // or location data is ever handled by the worker.
  assert.match(sw, /tile\.openstreetmap\.org/, "map tiles are the one cross-origin exception");
  assert.match(sw, /MAX_TILES/, "the tile cache is bounded");
  assert.match(sw, /offline\.html/, "navigations fall back to the branded offline page");
  assert.ok(fs.existsSync(path.join(root, "public", "offline.html")), "the offline page exists");
  assert.match(read("public/offline.html"), /CMT/, "the offline page is CMT-branded");
});

test("web app manifest and icons are complete and real image files", () => {
  const manifest = JSON.parse(read("public/manifest.webmanifest"));
  assert.equal(manifest.short_name, "CMT");
  assert.equal(manifest.theme_color, "#102D46");
  assert.equal(manifest.start_url, "/");
  for (const icon of manifest.icons) {
    const file = path.join(root, "public", path.basename(icon.src));
    assert.ok(fs.existsSync(file), `${icon.src} is missing`);
    if (icon.type === "image/png") {
      const bytes = fs.readFileSync(file);
      assert.equal(bytes.subarray(1, 4).toString(), "PNG", `${icon.src} is not a PNG`);
      const width = bytes.readUInt32BE(16);
      const height = bytes.readUInt32BE(20);
      assert.equal(`${width}x${height}`, icon.sizes, `${icon.src} is ${width}x${height}, manifest says ${icon.sizes}`);
    }
  }
  const html = read("index.html");
  assert.match(html, /manifest\.webmanifest/);
  assert.match(html, /apple-touch-icon/);
  assert.match(html, /theme-color" content="#102D46"/);
});

test("money, booking and driver money rules are unchanged by the optimisation", async () => {
  const { quoteTrip, DEFAULT_PRICING, driverEarning, rideTotal } = await import("../src/lib/money.js");
  const quote = quoteTrip(DEFAULT_PRICING.car, { lat: -11.2164, lng: 33.1586 }, { lat: -11.22, lng: 33.17 }, null);
  assert.ok(quote.amount > 0 && quote.commission > 0);
  assert.equal(Math.round(quote.commission * 100) / 100, Math.round(quote.amount * DEFAULT_PRICING.car.commissionRate * 100) / 100);
  assert.equal(rideTotal({ fare: 30 }), 30);
  const earning = driverEarning({ fare: 100, commission: 15, status: "completed", paymentMethod: "mtn_momo", paymentStatus: "approved" });
  assert.equal(earning.net, 85);
});
