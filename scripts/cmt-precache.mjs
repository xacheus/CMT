/**
 * Build-time precache manifest for the CMT app cache (public/cmt-sw.js).
 *
 * The service worker ships as a static file in `public/`, so it cannot know
 * the hashed chunk names a build produced — least of all the lazy route
 * chunks (passenger, driver, admin) that the entry page never loads up
 * front. Without this step, a first visit that never opened a tab could not
 * open that tab offline: the shell would load, then the chunk request would
 * fail. This module lets the Vite build stamp the real asset list (and a
 * content-derived cache version) into the copied worker file.
 *
 * In development the tokens are left untouched: the worker then falls back
 * to parsing the entry assets out of index.html, exactly as it did before.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const PRECACHE_URLS_TOKEN = "/*__CMT_PRECACHE_URLS__*/";
export const PRECACHE_VERSION_TOKEN = "__CMT_PRECACHE_VERSION__";

/** Normalise build output file names to sorted, de-duplicated precache URLs. */
export function precacheUrlsFromAssets(fileNames) {
  const urls = new Set();
  for (const name of fileNames || []) {
    const normalized = String(name).replaceAll("\\", "/").replace(/^\.?\//, "");
    if (normalized.startsWith("assets/") && /\.(js|css)$/.test(normalized)) urls.add(`/${normalized}`);
  }
  return [...urls].sort();
}

/** Short cache version derived from the asset list: any new build differs. */
export function precacheVersion(urls) {
  return createHash("sha256").update([...(urls || [])].sort().join("\n")).digest("hex").slice(0, 12);
}

/** Stamp the asset list and version into the worker source, token by token. */
export function injectPrecacheManifest(swSource, urls) {
  const list = [...new Set(urls || [])].sort();
  const literal = list.map((url) => JSON.stringify(url)).join(",");
  return String(swSource)
    .replace(PRECACHE_URLS_TOKEN, literal)
    .replaceAll(PRECACHE_VERSION_TOKEN, precacheVersion(list));
}

/**
 * Vite plugin: after the public files and hashed assets are written to the
 * output directory, rewrite the copied `cmt-sw.js` in place. Any failure is
 * swallowed — precaching is progressive enhancement and the worker's
 * index.html parsing fallback still arms the entry assets on its own.
 */
export function cmtPrecachePlugin() {
  let outDir = "dist";
  return {
    name: "cmt-precache",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build?.outDir || "dist");
    },
    async closeBundle() {
      try {
        const swPath = path.join(outDir, "cmt-sw.js");
        if (!fs.existsSync(swPath)) return;
        const source = fs.readFileSync(swPath, "utf8");
        if (!source.includes(PRECACHE_URLS_TOKEN) && !source.includes(PRECACHE_VERSION_TOKEN)) return;
        const assetsDir = path.join(outDir, "assets");
        const names = fs.existsSync(assetsDir) ? fs.readdirSync(assetsDir).map((n) => `assets/${n}`) : [];
        fs.writeFileSync(swPath, injectPrecacheManifest(source, precacheUrlsFromAssets(names)));
      } catch { /* the shell-parsing fallback in the worker still applies */ }
    },
  };
}
