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
 * Cross-origin requests (map tiles, media, account/records services) are
 * never intercepted.
 */
const VERSION = "cmt-app-v2";
const SHELL = [
  "/",
  "/index.html",
  "/cmt-wordmark.svg",
  "/cmt-wordmark-light.svg",
  "/cmt-wordmark-full.svg",
  "/cmt-favicon.svg",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
  "/manifest.webmanifest",
];
const NAV_TIMEOUT_MS = 4000;

/** Parse the built HTML for its hashed entry script and stylesheet. */
function entryAssets(html) {
  const urls = new Set();
  for (const match of String(html || "").matchAll(/<(?:script|link)\b[^>]+(?:src|href)="(\/assets\/[^"]+)"/g)) {
    urls.add(match[1]);
  }
  return [...urls];
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(VERSION).then(async (cache) => {
      // addAll rejects the whole install if one file is missing; cache each
      // entry independently so a single 404 cannot disable the app shell.
      await Promise.all(SHELL.map((url) => cache.add(url).catch(() => {})));
      // Arm the hashed entry JS/CSS too, so a single online visit is enough
      // for the next navigation to open offline without waiting for the network.
      try {
        const html = await cache.match("/index.html");
        if (html) {
          const text = await html.text();
          await Promise.all(entryAssets(text).map((url) => cache.add(url).catch(() => {})));
        }
      } catch { /* the shell still works without precached assets */ }
    }).then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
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
      const cached = (await cache.match("/index.html")) || (await cache.match("/")) || (await cache.match(request));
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

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  let url;
  try { url = new URL(request.url); } catch { return; }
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
