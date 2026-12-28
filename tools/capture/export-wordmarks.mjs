// Export brand SVGs as transparent PNGs for the compositor (PIL cannot
// rasterise SVG). The SVG is inlined directly, so no file:// access needed.
import chromium from "@sparticuz/chromium";
import puppeteer from "puppeteer-core";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const OUT = path.resolve(repo, "store/play-listing/assets");
fs.mkdirSync(OUT, { recursive: true });

const browser = await puppeteer.launch({
  args: [...chromium.args.filter((a) => !a.includes("imagesEnabled")), "--no-sandbox", "--disable-gpu"],
  executablePath: "/tmp/chromium", headless: "shell",
  env: { ...process.env, LD_LIBRARY_PATH: "/tmp/al2/lib:/tmp", FONTCONFIG_PATH: "/tmp/fonts", HOME: "/home/user" },
  defaultViewport: { width: 1500, height: 500, deviceScaleFactor: 1 },
});
const page = await browser.newPage();

const jobs = [
  { svg: "cmt-wordmark-light.svg", out: "wordmark-light.png", w: 1440 },
  { svg: "cmt-wordmark.svg", out: "wordmark-dark.png", w: 1440 },
  { svg: "cmt-wordmark-full.svg", out: "wordmark-full.png", w: 1440 },
];

for (const job of jobs) {
  const svg = fs.readFileSync(path.join(repo, "public", job.svg), "utf8");
  const scaled = svg.replace("<svg ", `<svg width="${job.w}" height="${Math.round(job.w * 232 / 720)}" `);
  await page.setContent(`<!doctype html><html><body style="margin:0;padding:0;background:transparent">${scaled}</body></html>`, { waitUntil: "load" });
  await new Promise((r) => setTimeout(r, 250));
  await page.screenshot({ path: path.join(OUT, job.out), omitBackground: true, clip: { x: 0, y: 0, width: job.w, height: Math.round(job.w * 232 / 720) } });
  console.log("exported", job.out);
}
await browser.close();
