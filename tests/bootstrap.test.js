import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

/**
 * First-paint budget guard.
 *
 * The homepage must not depend on the records SDK, the authentication SDK,
 * the mapping engine or any other heavy vendor code: the whole point of the
 * 2026 optimisation round was to move them off the critical path. This test
 * walks the *static* import graph from src/main.jsx (dynamic import() points
 * are intentionally excluded, because those load after paint) and asserts
 * which modules may appear.
 */

const root = path.resolve(new URL("..", import.meta.url).pathname);
const SRC = path.join(root, "src");

function resolveImport(fromFile, specifier) {
  if (!specifier.startsWith(".")) return null; // bare package: reported directly
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [base, `${base}.js`, `${base}.jsx`, path.join(base, "index.js"), path.join(base, "index.jsx")];
  return candidates.find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile()) || null;
}

const STATIC_IMPORT_RE = /(?:^|\n)\s*(?:import\s+(?:[\w*{}\s,$]+)\s+from\s+|import\s+|export\s+(?:[\w*{}\s,$]+)\s+from\s+)(["'])([^"']+)\1/g;

function staticGraph(entry) {
  const seen = new Set();
  const barePackages = new Set();
  const queue = [entry];
  while (queue.length) {
    const file = queue.pop();
    if (!file || seen.has(file)) continue;
    seen.add(file);
    if (!/\.(m?jsx?|css)$/.test(file)) continue;
    if (file.endsWith(".css")) continue;
    const source = fs.readFileSync(file, "utf8");
    for (const match of source.matchAll(STATIC_IMPORT_RE)) {
      const specifier = match[2];
      if (!specifier.startsWith(".")) {
        barePackages.add(specifier);
        continue;
      }
      const resolved = resolveImport(file, specifier);
      if (resolved) queue.push(resolved);
      else barePackages.add(`unresolved:${specifier}`);
    }
  }
  return { files: [...seen].map((file) => path.relative(root, file)), barePackages: [...barePackages] };
}

test("the first-paint import graph stays free of backend, auth and map SDKs", () => {
  const graph = staticGraph(path.join(SRC, "main.jsx"));
  const heavy = graph.barePackages.filter((specifier) => /^firebase\//.test(specifier) || specifier === "leaflet");
  assert.deepEqual(heavy, [], `these packages must not load before first paint: ${heavy.join(", ")}`);
  const mapCode = graph.files.filter((file) => /MapView|maps\.js|cloudinary/.test(file));
  assert.deepEqual(mapCode, [], `map/upload code must not be in the first payload: ${mapCode.join(", ")}`);
  // The landing page and its data-free constants must be in it.
  assert.ok(graph.files.some((file) => file.endsWith("src/pages/Landing.jsx")), "the landing page paints first");
  assert.ok(graph.files.some((file) => file.endsWith("src/lib/constants.js")), "the landing page uses dependency-free constants");
  // No accidental escape hatch: nothing on the first-paint path may import the
  // eager SDK facade.
  assert.deepEqual(
    graph.files.filter((file) => /lib\/firebase(App)?\.js$/.test(file)),
    [],
    "firebaseApp.js must only be reached through dynamic import()",
  );
});

test("the app shell renders before the account check finishes", async () => {
  const main = fs.readFileSync(path.join(SRC, "main.jsx"), "utf8");
  assert.match(main, /import Landing from "\.\/pages\/Landing"/, "Landing is part of the first payload");
  assert.match(main, /if \(loading && !user\) return hasHint \? <AuthLoading \/> : <Landing \/>/);
  assert.match(main, /getElementById\("cmt-splash"\)/, "the branded splash is removed after paint");
});

test("route code is split so navigation loads a page, not the app", () => {
  const main = fs.readFileSync(path.join(SRC, "main.jsx"), "utf8");
  const lazyRoutes = main.match(/lazy\(\(\) => import\(/g) || [];
  assert.ok(lazyRoutes.length >= 20, `expected every non-landing route to be lazy (found ${lazyRoutes.length})`);
  const prefetch = fs.readFileSync(path.join(SRC, "lib/prefetch.js"), "utf8");
  assert.match(prefetch, /isLowData\(\)/, "prefetching respects data-saver / slow networks");
  assert.match(prefetch, /requestIdleCallback/, "prefetching runs while the browser is idle");
});

test("the landing page is never prefetched — it already ships in the first payload", () => {
  const prefetch = fs.readFileSync(path.join(SRC, "lib/prefetch.js"), "utf8");
  assert.ok(!prefetch.includes("pages/Landing"), "Landing lives in the entry chunk; a dynamic copy would only duplicate it");
  assert.ok(!/["']\/["']\s*:/.test(prefetch), "no prefetch loader for the homepage route");
});
