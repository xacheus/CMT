/*
 * CMT app cache.
 *
 * Goals, in order:
 *  1. A returning visitor gets the CMT interface from the device instead of
 *     waiting for the network (the common case on a slow Chama connection).
 *  2. A short connection drop never becomes a blank page.
 *  3. A new deployment is picked up immediately when online — the HTML is
 *     always fetched first, never served stale while a connection exists.
 *
 * Nothing user-specific is cached: no API responses, no private records.
 * Cross-origin requests are never intercepted, with one deliberate
 * exception: public map tiles from tile.openstreetmap.org, kept in a small
 * bounded cache so a previously viewed area stays visible on the map while
 * service is down. Map tiles are public imagery, never private data.
 *
 * At build time scripts/cmt-precache.mjs stamps the hashed asset list below
 * (every chunk, including lazy routes) and a matching cache version into
 * this file. The shipped source keeps empty placeholders so the worker also
 * works unbuilt (development): it then arms the entry assets it can parse
 * out of index.html, and runtime caching takes over from there.
 */
const VERSION = "cmt-app-v3-__CMT_PRECACHE_VERSION__";
const TILES_CACHE = "cmt-tiles-v1";
const MAX_TILES = 300;
const SHELL = [
  "/",
  "/index.html",
  "/offline.html",
  "/cmt-wordmark.svg",
  "/cmt-wordmark-light.svg",
  "/cmt-wordmark-full.svg",
  "/cmt-favicon.svg",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
  "/manifest.webmanifest",
];
/* Replaced by the build with the quoted, comma-separated asset URLs. */
const PRECACHE_URLS = [/*__CMT_PRECACHE_URLS__*/];
const NAV_TIMEOUT_MS = 4000;
const TILE_HOST = "tile.openstreetmap.org";

/** Parse the built HTML for its hashed entry script and stylesheet. */
function entryAssets(html) {
  const urls = new Set();
  for (const match of String(html || "").matchAll(/<(?:script|link)\b[^>]+(?:src|href)="(\/assets\/[^"]+)"/g)) {
    urls.add(match[1]);
  }
  return [...urls];
}

/** Cache each URL independently, a few at a time, so one 404 cannot fail the install. */
async function cacheAll(cache, urls) {
  const unique = [...new Set(urls)];
  for (let i = 0; i < unique.length; i += 6) {
    await Promise.all(unique.slice(i, i + 6).map((url) => cache.add(url).catch(() => {})));
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(VERSION).then(async (cache) => {
      await cacheAll(cache, [...SHELL, ...PRECACHE_URLS]);
      // Arm the hashed entry JS/CSS too, so a single online visit is enough
      // for the next navigation to open offline without waiting for the network.
      // (Redundant with the build manifest, but keeps unbuilt deployments working.)
      try {
        const html = await cache.match("/index.html");
        if (html) {
          const text = await html.text();
          await cacheAll(cache, entryAssets(text));
        }
      } catch { /* the shell still works without precached assets */ }
    }).then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      // Only app-shell versions are retired; the tiles cache survives deploys.
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith("cmt-app-") && key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

function networkFirst(request) {
  return new Promise((resolve) => {
    let settled = false;
    const fallback = async (reason) => {
      if (settled) return;
      settled = true;
      const cache = await caches.open(VERSION);
      const cached = (await cache.match("/index.html")) || (await cache.match(request)) || (await cache.match("/offline.html"));
      resolve(cached || Response.error());
    };
    const timer = setTimeout(() => fallback("timeout"), NAV_TIMEOUT_MS);
    fetch(request).then(async (response) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (response && response.ok) {
        try {
          // Keep the freshest page for offline use in the background.
          const copy = response.clone();
          caches.open(VERSION).then((cache) => cache.put("/index.html", copy)).catch(() => {});
        } catch { /* opaque or already-consumed response */ }
      }
      resolve(response);
    }).catch(() => { clearTimeout(timer); fallback("offline"); });
  });
}

function store(request, response) {
  if (response && response.ok && response.type === "basic") {
    const copy = response.clone();
    caches.open(VERSION).then((cache) => cache.put(request, copy)).catch(() => {});
  }
  return response;
}

function cacheFirst(request) {
  return caches.match(request).then((cached) => {
    if (cached) return cached;
    return fetch(request).then((response) => store(request, response));
  });
}

/* Brand files keep stable names (the wordmark, icons), so a cached copy is
   served immediately and refreshed in the background: fast, and never stuck on
   an old logo after a rebrand. */
function staleWhileRevalidate(request) {
  return caches.match(request).then((cached) => {
    const network = fetch(request)
      .then((response) => store(request, response))
      .catch(() => cached || Response.error());
    return cached || network;
  });
}

/* Map tiles: public imagery for the area on screen. Served from the device
   when available; missed tiles are fetched once, kept, and the oldest tiles
   are dropped once the bounded cache fills, so offline map views stay small. */
async function pruneTiles() {
  try {
    const cache = await caches.open(TILES_CACHE);
    const keys = await cache.keys();
    if (keys.length <= MAX_TILES) return;
    await Promise.all(keys.slice(0, keys.length - MAX_TILES).map((key) => cache.delete(key)));
  } catch { /* pruning is best-effort */ }
}

function storeTile(request, response) {
  if (response && (response.ok || response.type === "opaque")) {
    try {
      const copy = response.clone();
      caches.open(TILES_CACHE).then(async (cache) => { await cache.put(request, copy); await pruneTiles(); }).catch(() => {});
    } catch { /* already-consumed response */ }
  }
  return response;
}

async function tilesFirst(request) {
  let cached = null;
  try {
    const cache = await caches.open(TILES_CACHE);
    cached = await cache.match(request);
  } catch { /* fall through to the network */ }
  if (cached) return cached;
  try {
    return storeTile(request, await fetch(request));
  } catch {
    return Response.error();
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  let url;
  try { url = new URL(request.url); } catch { return; }
  // The one cross-origin exception: public map tiles (see header). Checked
  // before the same-origin bail-out so previously viewed areas stay visible.
  if (url.hostname === TILE_HOST && /\.png$/i.test(url.pathname)) {
    event.respondWith(tilesFirst(request));
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  if (url.pathname === "/cmt-sw.js") return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request));
    return;
  }
  // Hashed build output is immutable: serve it from the device forever.
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(cacheFirst(request));
    return;
  }
  // Brand images and fonts: serve instantly, refresh in the background.
  if (/\.(svg|png|jpe?g|webp|ico|woff2?|webmanifest)$/i.test(url.pathname)) {
    event.respondWith(staleWhileRevalidate(request));
  }
});
