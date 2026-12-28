// Local network harness: an HTTPS server that impersonates the two external
// map services CMT talks to (OpenStreetMap tiles and OSRM routing) so the
// real app code can run end-to-end inside the sandbox. The browser maps
// both host names to this server via --host-resolver-rules, with
// --ignore-certificate-errors accepting the self-signed certificate.
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const TILES = path.join(here, "tiles");
const PORT = Number(process.env.HARNESS_PORT || 5299);

function haversineKm([lng1, lat1], [lng2, lat2]) {
  const R = 6371, toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function osrmJson(pathname, search) {
  const coords = pathname.split("/").pop().split(";").map((s) => s.split(",").map(Number));
  const o = coords[0], d = coords[coords.length - 1];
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
  const alternatives = search.get("alternatives") === "true";
  return JSON.stringify({ code: "Ok", routes: alternatives ? [route(path(0.0011, 0), 1), route(path(0.0016, 1.4), 1.19)] : [route(path(0.0011, 0), 1)] });
}

const tileCache = new Map();
function tileBody(url) {
  const n = Number(url.match(/(\d+)\.png/)?.[1] || 0) % 8;
  if (!tileCache.has(n)) tileCache.set(n, fs.readFileSync(path.join(TILES, `t${n}.png`)));
  return tileCache.get(n);
}

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Cache-Control": "public, max-age=3600" };

const server = https.createServer({ key: fs.readFileSync(path.join(here, "harness-key.pem")), cert: fs.readFileSync(path.join(here, "harness-cert.pem")) }, (req, res) => {
  const url = new URL(req.url, `https://${req.headers.host || "tile.openstreetmap.org"}`);
  try {
    if (url.pathname.startsWith("/route/")) {
      res.writeHead(200, { "Content-Type": "application/json", ...CORS });
      return res.end(osrmJson(url.pathname, url.searchParams));
    }
    if (/\.png$/.test(url.pathname)) {
      res.writeHead(200, { "Content-Type": "image/png", ...CORS });
      return res.end(tileBody(url.pathname));
    }
    res.writeHead(404, { ...CORS, "Content-Type": "text/plain" });
    res.end("not found");
  } catch (e) {
    res.writeHead(500, CORS); res.end("harness error");
  }
});

server.listen(PORT, "127.0.0.1", () => console.log(`netharness on https://127.0.0.1:${PORT}`));
