// Capture driver: renders the real CMT app (capture build, stubbed Firebase)
// in headless Chromium and saves full-page phone screenshots.
//
// Local mock services are injected at the network layer so the app's real
// code paths run: OpenStreetMap tiles come from locally generated tiles and
// OSRM route requests are answered by a tiny geometry synthesiser. The app
// service worker is blocked so no stale shell ever loads.

import chromium from "@sparticuz/chromium";
import puppeteer from "puppeteer-core";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE_URL || "http://127.0.0.1:5199";
const OUT = path.resolve(here, "../../store/capture/raw");
const TILES = path.join(here, "tiles");
const LEAFLET_IMAGES = path.join(here, "../capture/node_modules/leaflet/dist/images");
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- local services ----------
const tileCache = new Map();
function tileBody(url) {
  const m = url.match(/(\d+)\/(\d+)\/(\d+)(?:@\d+x)?\.png/);
  const n = m ? (Number(m[2]) + Number(m[3])) % 8 : 0;
  if (!tileCache.has(n)) tileCache.set(n, fs.readFileSync(path.join(TILES, `t${n}.png`)));
  return tileCache.get(n);
}
// Leaflet's default marker icons resolve against the page URL when the CSS
// is bundled, so serve them (whatever path they land on) from the package.
const ICON_CACHE = new Map();
function iconBody(url) {
  const name = url.match(/(marker-icon-2x|marker-icon|marker-shadow|layers-2x|layers)\.png/)?.[1] || "marker-icon";
  if (!ICON_CACHE.has(name)) ICON_CACHE.set(name, fs.readFileSync(path.join(LEAFLET_IMAGES, `${name}.png`)));
  return ICON_CACHE.get(name);
}

function haversineKm([lng1, lat1], [lng2, lat2]) {
  const R = 6371, toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function osrmBody(url) {
  const u = new URL(url);
  const coords = u.pathname.split("/").pop().split(";").map((s) => s.split(",").map(Number));
  const [o, d] = [coords[0], coords[coords.length - 1]];
  const n = 26;
  const path = (wobble, shift) => {
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const lng = o[0] + (d[0] - o[0]) * t + Math.sin(t * Math.PI * 2.3 + shift) * wobble;
      const lat = o[1] + (d[1] - o[1]) * t + Math.cos(t * Math.PI * 3.1 + shift) * wobble * 0.6;
      pts.push([Number(lng.toFixed(6)), Number(lat.toFixed(6))]);
    }
    return pts;
  };
  const km = haversineKm(o, d);
  const route = (points, factor) => {
    const distance = Math.round(km * 1.28 * factor * 1000);
    return { distance, duration: Math.round((distance / 1000 / 26) * 3600), geometry: { coordinates: points } };
  };
  return JSON.stringify({ code: "Ok", routes: [route(path(0.0011, 0), 1), route(path(0.0016, 1.4), 1.19)] });
}

// ---------- scenarios ----------
const waitPage = (page) => page.waitForSelector(".page, .hero, .auth-wrap", { timeout: 45000 });

/** Scroll through the whole page so lazy sections (maps) mount and tile in. */
async function revealPage(page) {
  await page.evaluate(async () => {
    const step = 360;
    const limit = document.documentElement.scrollHeight + 600;
    for (let y = 0; y <= limit; y += step) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 90)); }
    window.scrollTo(0, 0);
  });
  await sleep(1000);
}

const actions = {
  async "03-passenger-booking"(page) {
    await page.evaluate(() => {
      const chip = [...document.querySelectorAll("button.chip")].find((b) => b.textContent.includes("Chama District Hospital"));
      if (chip) chip.click();
    });
    await page.waitForSelector(".fare-box", { timeout: 20000 });
    await sleep(1100);
  },
  async "04-passenger-ride"(page) {
    await page.waitForSelector(".card.tracking", { timeout: 20000 });
    await sleep(1100);
  },
  async "08-driver"(page) {
    await page.waitForSelector(".trip-card", { timeout: 20000 });
    await sleep(1100);
  },
  async "11-admin-fleet"(page) {
    await page.waitForSelector('[data-testid="map"]', { timeout: 20000 });
    await sleep(1300);
  },
};

const SCENARIOS = [
  { name: "01-landing", path: "/?as=visitor", hint: null },
  { name: "02-login", path: "/login", hint: null },
  { name: "03-passenger-booking", path: "/?as=passenger", hint: "user" },
  { name: "04-passenger-ride", path: "/?as=passenger&scen=ride", hint: "user" },
  { name: "05-deliveries", path: "/deliveries?as=passenger", hint: "user" },
  { name: "06-wallet", path: "/wallet?as=passenger", hint: "user" },
  { name: "07-history", path: "/history?as=passenger", hint: "user" },
  { name: "08-driver", path: "/driver?as=driver", hint: "driver" },
  { name: "09-driver-requests", path: "/driver/requests?as=driver", hint: "driver" },
  { name: "10-admin", path: "/admin?as=admin", hint: "admin" },
  { name: "11-admin-fleet", path: "/admin/fleet?as=admin", hint: "admin" },
];

// Listing shots: 360x640 viewport captures (1080x1920 @3x) taken at the most
// presentable scroll position of each real screen.
const SHOTS = [
  { name: "shot-home", path: "/?as=visitor", hint: null, scroll: 0 },
  { name: "shot-book", path: "/?as=passenger", hint: "user", scroll: "#book", offset: -160 },
  { name: "shot-map", path: "/?as=passenger", hint: "user", scroll: ".map-card", offset: -8, act: "pick-hospital" },
  { name: "shot-ride", path: "/?as=passenger&scen=ride", hint: "user", scroll: ".card.tracking", offset: -8 },
  { name: "shot-delivery", path: "/deliveries?as=passenger", hint: "user", scroll: 0 },
  { name: "shot-wallet", path: "/wallet?as=passenger", hint: "user", scroll: 0 },
  { name: "shot-driver", path: "/driver?as=driver", hint: "driver", scroll: 0 },
  { name: "shot-driver-trip", path: "/driver?as=driver", hint: "driver", scroll: ".trip-card:nth-of-type(1)", offset: -64 },
  { name: "shot-notifications", path: "/notifications?as=passenger", hint: "user", scroll: 0 },
  { name: "shot-history", path: "/history?as=passenger", hint: "user", scroll: 0 },
];

async function pickHospital(page) {
  for (let attempt = 0; attempt < 4; attempt++) {
    await page.waitForSelector("button.chip", { timeout: 20000 });
    await page.evaluate(() => {
      const chip = [...document.querySelectorAll("button.chip")].find((b) => b.textContent.includes("Chama District Hospital"));
      if (chip) chip.click();
    });
    try {
      await page.waitForSelector(".fare-box", { timeout: 6000 });
      return;
    } catch { /* retry the click */ }
  }
  throw new Error("fare estimate never appeared");
}

async function scrollToTarget(page, target, offset = 0) {
  await page.evaluate(({ target, offset }) => {
    if (typeof target === "number") { window.scrollTo(0, Math.max(0, target + offset)); return; }
    const el = document.querySelector(target);
    if (!el) return;
    const y = el.getBoundingClientRect().top + window.scrollY + offset;
    window.scrollTo(0, Math.max(0, y));
  }, { target, offset });
  await sleep(700);
}

async function main() {
  const browser = await puppeteer.launch({
    // The bundled Lambda build disables Blink image loading by default;
    // screenshots need real images (tiles, markers, photos).
    args: [...chromium.args.filter((a) => !a.includes("imagesEnabled")),
      "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--hide-scrollbars", "--lang=en-ZM", "--force-color-profile=srgb",
      // The sandbox closes connections to map hosts, so both are served by the
      // local network harness (tools/capture/netharness.mjs) instead.
      "--host-resolver-rules=MAP tile.openstreetmap.org 127.0.0.1:5299,MAP router.project-osrm.org 127.0.0.1:5299",
      "--ignore-certificate-errors"],
    executablePath: "/tmp/chromium",
    headless: "shell",
    env: { ...process.env, LD_LIBRARY_PATH: "/tmp/al2/lib:/tmp", FONTCONFIG_PATH: "/tmp/fonts", HOME: "/home/user" },
    defaultViewport: { width: 360, height: 640, deviceScaleFactor: 3 },
  });
  const context = browser.defaultBrowserContext();
  await context.overridePermissions(BASE, ["geolocation"]);

  const page = await browser.newPage();
  await page.setGeolocation({ latitude: -11.2164, longitude: 33.1586, accuracy: 25 });
  await page.setRequestInterception(true);
    page.on("request", (req) => {
      const url = req.url();
      try {
        // Map hosts are resolved to the local harness via --host-resolver-rules;
        // let them through (fetch/XHR go through interception, images do not).
        if (url.includes("tile.openstreetmap.org") || url.includes("router.project-osrm.org")) {
          return req.continue();
        }
        if (/marker-(icon|shadow)|layers(-2x)?\.png/.test(url)) {
          return req.respond({ status: 200, contentType: "image/png", headers: { "Access-Control-Allow-Origin": "*" }, body: iconBody(url) });
        }
      if (url.includes("cmt-sw.js") || url.includes("cmt-push-sw.js")) return req.abort();
      const host = new URL(url).hostname;
      if (!["127.0.0.1", "localhost"].includes(host)) return req.abort();
      return req.continue();
    } catch {
      return req.abort();
    }
  });
  page.on("pageerror", (err) => console.log("  [pageerror]", String(err).slice(0, 200)));

  const report = [];
  for (const sc of SCENARIOS) {
    await page.evaluateOnNewDocument((hint) => {
      try {
        if (hint) { localStorage.setItem("cmt:role", hint); localStorage.setItem("cmt:signed-in", "1"); }
        else { localStorage.removeItem("cmt:role"); localStorage.removeItem("cmt:signed-in"); }
        // A real user's "off" choice: keep map tiles downloading in this session.
        localStorage.setItem("cmt:data-saver", "off");
      } catch { /* ignore */ }
    }, sc.hint);

    process.stdout.write(`→ ${sc.name} ${sc.path} ... `);
    try {
      await page.goto(BASE + sc.path, { waitUntil: "networkidle2", timeout: 60000 });
      await waitPage(page);
      const act = actions[sc.name];
      if (act) await act(page);
      else await sleep(900);
      await revealPage(page);
      const file = path.join(OUT, `${sc.name}.png`);
      await page.screenshot({ path: file, fullPage: true });
      const meta = await page.evaluate(() => ({ title: document.title, h: document.documentElement.scrollHeight, text: document.body.innerText.slice(0, 120).replace(/\s+/g, " ") }));
      report.push({ name: sc.name, file, ...meta });
      console.log(`ok (${meta.h}px)`);
    } catch (e) {
      console.log("FAILED:", String(e).slice(0, 300));
      report.push({ name: sc.name, error: String(e).slice(0, 300) });
    }
  }

  // Viewport shots for the store listing (1080x1920 each).
  const SHOT_OUT = path.resolve(OUT, "../shots");
  fs.mkdirSync(SHOT_OUT, { recursive: true });
  let shotOk = 0;
  for (const shot of SHOTS) {
    process.stdout.write(`▪ ${shot.name} ... `);
    try {
      await page.goto(BASE + shot.path, { waitUntil: "networkidle2", timeout: 60000 });
      await waitPage(page);
      if (shot.act === "pick-hospital") await pickHospital(page);
      else await sleep(1000);
      await scrollToTarget(page, shot.scroll, shot.offset || 0);
      await sleep(600);
      await page.screenshot({ path: path.join(SHOT_OUT, `${shot.name}.png`) });
      shotOk += 1;
      console.log("ok");
    } catch (e) {
      console.log("FAILED:", String(e).slice(0, 200));
    }
  }
  console.log(`\nSaved ${shotOk}/${SHOTS.length} viewport shots to ${SHOT_OUT}`);
  await browser.close();
  fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(report, null, 2));
  console.log("\nSaved", report.filter((r) => !r.error).length, "of", SCENARIOS.length, "screenshots to", OUT);
}

main().catch((e) => { console.error(e); process.exit(1); });
