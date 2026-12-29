// Guide capture driver: renders the real CMT app (capture build, stubbed
// Firebase) and saves one viewport screenshot per guide figure, together with
// the viewport-relative bounding boxes of the elements the guide points at.
//
// The boxes let tools/capture/build-guide.mjs draw arrows and labels at the
// exact on-screen position of each control, so the guide never guesses where a
// button or field is.
//
// Usage:
//   node tools/capture/netharness.mjs &
//   npx vite --config tools/capture/vite.config.mjs --port 5199 &
//   node tools/capture/guide.mjs

import puppeteer from "puppeteer-core";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE_URL || "http://127.0.0.1:5199";
const OUT = path.resolve(here, "../../store/guide/shots");
const BOXES = path.resolve(here, "../../store/guide/boxes.json");
const LEAFLET_IMAGES = path.join(here, "node_modules/leaflet/dist/images");
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ICON_CACHE = new Map();
function iconBody(url) {
  const name = url.match(/(marker-icon-2x|marker-icon|marker-shadow|layers-2x|layers)\.png/)?.[1] || "marker-icon";
  if (!ICON_CACHE.has(name)) ICON_CACHE.set(name, fs.readFileSync(path.join(LEAFLET_IMAGES, `${name}.png`)));
  return ICON_CACHE.get(name);
}

// ---------- figure definitions ----------
// sel: CSS selector. text: narrow a selector to the element whose text
// contains it. cardText: nearest ancestor with class "card" around the text.
const C = (label, sel, extra = {}) => ({ label, sel, ...extra });

const SCREENS = [
  {
    name: "p-landing", path: "/?as=visitor", hint: null, scroll: 0,
    callouts: [
      C("CMT wordmark and headline", ".hero-logo"),
      C("“Book a ride” — creates a passenger account", ".hero-cta .btn.primary"),
      C("“Become a driver” — opens the driver application", ".hero-cta .btn.outline"),
      C("The four CMT services", ".hero-cats"),
      C("What CMT does, in one line", ".hero p"),
    ],
  },
  {
    name: "p-register", path: "/register", hint: null, scroll: 0,
    callouts: [
      C("Full name", "label", { text: "Full name" }),
      C("Email", "label", { text: "Email" }),
      C("Phone number (optional)", "label", { text: "Phone number" }),
      C("Password — at least 6 characters", "label", { text: "Password" }),
      C("Terms and privacy consent — tick before signing up", ".check"),
      C("Create account", ".btn.primary.block"),
      C("“Apply as a driver” — switch to the driver form", "a", { text: "Apply as a driver" }),
    ],
  },
  {
    name: "p-login", path: "/login", hint: null, scroll: 0,
    callouts: [
      C("Email", "label", { text: "Email" }),
      C("Password", "label", { text: "Password" }),
      C("Sign in", ".btn.primary.block"),
      C("Forgot password? — reset by email code", ".link", { text: "Forgot password?" }),
      C("Email me a six-digit code — passwordless sign-in", ".link", { text: "Email me a six-digit code" }),
      C("Create a passenger account", "a", { text: "Create a passenger account" }),
      C("Apply as a driver", "a", { text: "Apply as a driver" }),
    ],
  },
  {
    name: "p-book-1", path: "/?as=passenger", hint: "passenger", scroll: 0,
    callouts: [
      C("Page heading", "h1"),
      C("“Plan your journey” booking card", "#book h2"),
      C("Step 1 — current pickup location", ".step-block", { text: "Current pickup location" }),
      C("Selected pickup place and coordinates", ".selected-place"),
      C("Use my GPS location", ".btn.ghost", { text: "Use my GPS location" }),
      C("Search a pickup place", "label", { text: "Search pickup place" }),
      C("Verified pickup shortcuts", ".quick-places"),
      C("Bottom navigation — Home, Book, Activity, Wallet, Profile", ".bottom-nav"),
    ],
  },
  {
    name: "p-book-2", path: "/?as=passenger", hint: "passenger", scroll: ".destination-groups", scrollOffset: -170,
    callouts: [
      C("Step 2 — choose destination", ".step-block", { text: "Choose destination" }),
      C("Search destination", "label", { text: "Search destination" }),
      C("Chama Boma local destinations", ".group-label", { text: "Chama Boma local destinations" }),
      C("Inter-town route cards (Matumbo, Lundazi)", ".route-cards"),
      C("Tap map to drop a pin", ".btn.ghost", { text: "Tap map to drop a pin" }),
      C("Save destination for next time", ".btn.ghost", { text: "Save destination" }),
      C("Destination pin readout", "label", { text: "Destination pin" }),
    ],
  },
  {
    name: "p-book-3", path: "/?as=passenger", hint: "passenger", scroll: ".cats", scrollOffset: -90,
    callouts: [
      C("Step 3 — vehicle selection", ".step-block", { text: "Vehicle selection" }),
      C("CMT Car", ".cat", { text: "CMT Car" }),
      C("CMT Moto", ".cat", { text: "CMT Moto" }),
      C("CMT Bicycle", ".cat", { text: "CMT Bicycle" }),
      C("CMT Delivery — opens the parcel form", ".cat", { text: "CMT Delivery" }),
      C("Step 4 — fare estimate", ".step-block", { text: "Fare estimate" }),
      C("Fare box — distance, time and price", ".fare-box"),
      C("Payment method", "label", { text: "Payment method" }),
      C("Confirm booking", ".btn.primary.block"),
    ],
  },
  {
    name: "p-map", path: "/?as=passenger", hint: "passenger", scroll: ".map-card", scrollOffset: -6, act: "pick-hospital",
    callouts: [
      C("Live map — pickup pin, destination pin and nearby drivers", ".map-card"),
      C("Set destination on map", ".map-card .btn.ghost", { text: "Set destination on map" }),
      C("Set pickup on map", ".map-card .btn.ghost", { text: "Set pickup on map" }),
      C("Map hint — tap the map to place the pin", ".map-card .muted"),
    ],
  },
  {
    name: "p-ride", path: "/?as=passenger&scen=ride", hint: "passenger", scroll: ".card.tracking", scrollOffset: -8,
    callouts: [
      C("Active booking reference", ".card.tracking h2"),
      C("Booking status", ".card.tracking .badge"),
      C("Amount to pay", ".card.tracking p", { text: "To pay:" }),
      C("Trip PIN — give it to your driver to start the trip", ".card.tracking .pin"),
      C("Your driver, plate and phone", ".card.tracking p", { text: "Driver:" }),
      C("Cancel booking", ".btn.danger-ghost"),
    ],
  },
  {
    name: "p-pay", path: "/?as=passenger&scen=pay", hint: "passenger", scroll: ".pay-box", scrollOffset: -150,
    callouts: [
      C("Latest booking card", ".card.tracking h2"),
      C("Amount to pay", ".card.tracking p", { text: "To pay:" }),
      C("“Submit manual payment” box", ".pay-box h3"),
      C("Paid with — choose how you paid", "label", { text: "Paid with" }),
      C("Payment reference (transaction ID)", "label", { text: "Payment reference" }),
      C("Payment proof photo", "label", { text: "Payment proof photo" }),
      C("Submit for verification", ".pay-box .btn.primary"),
      C("Rate your driver", "label", { text: "Rate driver" }),
    ],
  },
  {
    name: "p-delivery", path: "/deliveries?as=passenger", hint: "passenger", scroll: 0,
    callouts: [
      C("Page heading", "h1"),
      C("Parcel details card", "h2", { text: "Parcel details" }),
      C("Collection place search", "label", { text: "Collection place" }),
      C("Destination place search", "label", { text: "Destination place" }),
      C("Parcel description", "label", { text: "Parcel description" }),
      C("Recipient name", "label", { text: "Recipient name" }),
      C("Recipient phone", "label", { text: "Recipient phone" }),
      C("Parcel category and size", "label", { text: "Parcel category" }),
      C("Courier vehicle", "label", { text: "Courier vehicle" }),
      C("Parcel photograph", "label", { text: "Parcel photograph" }),
    ],
  },
  {
    name: "p-delivery-pay", path: "/deliveries?as=passenger", hint: "passenger", scroll: ".fare-box", scrollOffset: -130, act: "delivery-destination",
    callouts: [
      C("Delivery price box", ".fare-box"),
      C("Payment method", "label", { text: "Payment method" }),
      C("Payment reference", "label", { text: "Payment reference" }),
      C("Payment proof photo", "label", { text: "Payment proof" }),
      C("Payment stays pending until CMT verifies it", ".alert.warn"),
      C("Book delivery", ".btn.primary.block"),
    ],
  },
  {
    name: "p-delivery-list", path: "/deliveries?as=passenger", hint: "passenger", scroll: ".delivery-card", scrollOffset: -70,
    callouts: [
      C("Your deliveries list", "h2", { text: "Your deliveries" }),
      C("Delivery reference", ".delivery-card b"),
      C("Status badge", ".delivery-card .badge"),
      C("Collection → destination", ".delivery-card p", { text: "→" }),
      C("Recipient and delivery PIN", ".delivery-card p", { text: "Delivery PIN:" }),
      C("Price and payment status", ".delivery-card p", { text: "Price:" }),
      C("Courier name and phone", ".delivery-card p", { text: "Courier:" }),
    ],
  },
  {
    name: "p-wallet", path: "/wallet?as=passenger", hint: "passenger", scroll: 0,
    callouts: [
      C("Wallet balance", ".stat", { text: "CMT wallet balance" }),
      C("Approved manual payments", ".stat", { text: "Approved manual payments" }),
      C("Manual wallet top-up card", "h2", { text: "Manual wallet top-up" }),
      C("Amount (ZMW)", "label", { text: "Amount (ZMW)" }),
      C("Payment method", "label", { text: "Payment method" }),
      C("Payment reference", "label", { text: "Payment reference" }),
      C("Payment proof photo", "label", { text: "Payment proof photo" }),
      C("Submit top-up for verification", ".btn.primary"),
    ],
  },
  {
    name: "p-history", path: "/history?as=passenger", hint: "passenger", scroll: 0,
    callouts: [
      C("Page heading", "h1"),
      C("Ref — booking reference", "th", { text: "Ref" }),
      C("Service — car, moto or bicycle", "th", { text: "Service" }),
      C("Route — where you went", "th", { text: "Route" }),
      C("Charge", "th", { text: "Charge" }),
      C("Status", "th", { text: "Status" }),
      C("Your newest trip — swipe the table sideways for more columns", "tbody tr"),
    ],
  },
  {
    name: "p-notifications", path: "/notifications?as=passenger", hint: "passenger", scroll: 0,
    callouts: [
      C("Page heading", "h1"),
      C("Push notifications card", ".push-card"),
      C("Notification title", ".notif b"),
      C("Notification body", ".notif p"),
      C("Mark read", ".notif .link"),
      C("Load older notifications", ".btn.ghost.block"),
    ],
  },
  {
    name: "p-support", path: "/support?as=passenger", hint: "passenger", scroll: 0,
    callouts: [
      C("Page heading", "h1"),
      C("Request type — support or complaint", "label", { text: "Request type" }),
      C("Subject", "label", { text: "Subject" }),
      C("Message", "label", { text: "Message" }),
      C("Submit ticket", ".btn.primary"),
      C("Urgent help card", "h3", { text: "Need urgent help?" }),
    ],
  },
  {
    name: "p-account", path: "/account?as=passenger", hint: "passenger", scroll: 0,
    callouts: [
      C("Page heading", "h1"),
      C("Email verification status", ".alert.success"),
      C("Quick links to your pages", "h2", { text: "Quick links" }),
      C("Full name", "label", { text: "Full name" }),
      C("Phone", "label", { text: "Phone" }),
      C("Email (read only)", "label", { text: "Email" }),
      C("Profile photograph", "label", { text: "Profile photograph" }),
      C("Save changes", ".btn.primary"),
      C("Delete account", ".btn.danger-ghost"),
    ],
  },
  {
    name: "d-dashboard", path: "/driver?as=driver", hint: "driver", scroll: 0,
    callouts: [
      C("Driver dashboard heading", "h1"),
      C("Verification status badge", ".badge"),
      C("Availability — go online / go offline", ".stat", { text: "Availability" }),
      C("Today's gross earnings", ".stat", { text: "Today's gross" }),
      C("Your rating", ".stat", { text: "Rating" }),
      C("Live location sharing", ".stat", { text: "Live location" }),
      C("Incoming requests", "h2", { text: "Incoming requests" }),
      C("Current trip", "h2", { text: "Current trip" }),
    ],
  },
  {
    name: "d-requests", path: "/driver/requests?as=driver", hint: "driver", scroll: 0,
    callouts: [
      C("Page heading", "h1"),
      C("Request card — reference and status", ".trip-card .row-between"),
      C("Pickup → destination", ".trip-card .route"),
      C("Distance, fare and passenger", ".trip-card p", { text: "Passenger:" }),
      C("Accept request", ".btn.primary", { text: "Accept request" }),
      C("Reject — the ride stays available to others", ".btn.danger-ghost"),
    ],
  },
  {
    name: "d-trip-accepted", path: "/driver?as=driver&scen=accepted", hint: "driver", scroll: ".grid-2 > section:nth-child(2) .trip-card", scrollOffset: -90,
    callouts: [
      C("Accepted job — reference and status", ".grid-2 > section:nth-child(2) .trip-card .row-between"),
      C("Pickup → destination", ".grid-2 > section:nth-child(2) .trip-card .route"),
      C("Navigate to pickup", ".btn.secondary", { text: "Navigate to pickup" }),
      C("Mark approaching", ".btn.secondary", { text: "Mark approaching" }),
      C("Mark arrived", ".btn.primary", { text: "Mark arrived" }),
    ],
  },
  {
    name: "d-trip-pickup", path: "/driver?as=driver&scen=pickup", hint: "driver", scroll: ".grid-2 > section:nth-child(2) .trip-card", scrollOffset: -90,
    callouts: [
      C("Arrived at pickup — job card", ".grid-2 > section:nth-child(2) .trip-card .row-between"),
      C("Waiting fee note", ".grid-2 > section:nth-child(2) .trip-card p", { text: "Waiting is free" }),
      C("Passenger trip PIN field", "label", { text: "Passenger trip PIN" }),
      C("Verify PIN & start trip", ".btn.primary", { text: "Verify PIN & start trip" }),
    ],
  },
  {
    name: "d-trip-progress", path: "/driver?as=driver", hint: "driver", scroll: ".grid-2 > section:nth-child(2) .trip-card", scrollOffset: -90,
    callouts: [
      C("Trip in progress — job card", ".grid-2 > section:nth-child(2) .trip-card .row-between"),
      C("What the passenger owes", ".grid-2 > section:nth-child(2) .trip-card p", { text: "Collect in cash" }),
      C("Navigate to destination", ".btn.secondary", { text: "Navigate to destination" }),
      C("Complete trip", ".btn.primary", { text: "Complete trip" }),
    ],
  },
  {
    name: "d-deliveries", path: "/driver/deliveries?as=driver&scen=courier", hint: "driver", scroll: 0,
    callouts: [
      C("Page heading", "h1"),
      C("Parcel collected — ready to move", ".trip-card", { cardText: "CMD-3128" }),
      C("Start transit", ".btn.primary", { text: "Start transit" }),
      C("In transit — deliver to the recipient", ".trip-card", { cardText: "CMD-3120" }),
      C("Recipient delivery PIN field", "label", { text: "Recipient delivery PIN" }),
      C("Verify PIN & deliver", ".btn.primary", { text: "Verify PIN & deliver" }),
      C("Navigate to destination", ".btn.secondary", { text: "Navigate to destination" }),
    ],
  },
  {
    name: "d-delivery-accept", path: "/driver/deliveries?as=driver&scen=courier", hint: "driver", scroll: { cardText: "CMD-3134" }, scrollOffset: -80,
    callouts: [
      C("New delivery job", ".trip-card", { cardText: "CMD-3134" }),
      C("Collection → destination", ".trip-card p", { text: "Collection:" }),
      C("Accept delivery", ".btn.primary", { text: "Accept delivery" }),
    ],
  },
  {
    name: "d-earnings", path: "/driver/earnings?as=driver", hint: "driver", scroll: 0,
    callouts: [
      C("Page heading", "h1"),
      C("Report period", "label", { text: "Report period" }),
      C("Gross earnings", ".stat", { text: "Gross earnings" }),
      C("CMT commission", ".stat", { text: "CMT commission" }),
      C("Net earnings", ".stat", { text: "Net earnings" }),
      C("Available to withdraw", ".stat", { text: "Available to withdraw" }),
      C("Your balance breakdown", "h2", { text: "Your balance" }),
      C("Request withdrawal card", "h2", { text: "Request withdrawal" }),
      C("Amount (ZMW)", "label", { text: "Amount (ZMW)" }),
      C("Submit withdrawal", ".btn.primary"),
    ],
  },
  {
    name: "d-account", path: "/account?as=driver", hint: "driver", scroll: 0,
    callouts: [
      C("Page heading", "h1"),
      C("Quick links to driver pages", "h2", { text: "Quick links" }),
      C("Driver details card", "h2", { text: "Driver details" }),
      C("Verification status", ".badge"),
      C("Phone", "label", { text: "Phone" }),
      C("Emergency contact", "label", { text: "Emergency contact" }),
      C("Payout method", "label", { text: "Payout method" }),
      C("Payout account", "label", { text: "Payout account" }),
      C("Save driver details", ".btn.primary"),
      C("Name, ID, licence and vehicle (verified by CMT)", ".card p", { text: "National ID:" }),
    ],
  },
  {
    name: "d-register", path: "/driver-register", hint: null, scroll: 0,
    callouts: [
      C("Page heading", "h1"),
      C("Full name", "label", { text: "Full name" }),
      C("Email", "label", { text: "Email" }),
      C("Phone", "label", { text: "Phone" }),
      C("National ID number", "label", { text: "National ID number" }),
      C("Driving licence number", "label", { text: "Driving licence number" }),
      C("Vehicle category", "label", { text: "Vehicle category" }),
      C("Vehicle registration (plate)", "label", { text: "Vehicle registration" }),
      C("Payment method", "label", { text: "Payment method" }),
      C("Emergency contact", "label", { text: "Emergency contact" }),
      C("Profile, vehicle and licence photos", "label", { text: "Profile photo" }),
      C("Consent — identity check and live location", ".check"),
      C("Submit application", ".btn.primary.block"),
    ],
  },
];

// ---------- page-side element resolution ----------
const RESOLVE = `
  (spec) => {
    const { sel, text: t, cardText } = spec;
    let el = null;
    if (cardText) {
      const hit = [...document.querySelectorAll("body *")].find((e) => e.children.length === 0 && e.textContent.includes(cardText));
      if (hit) el = hit.closest(".card") || hit;
    } else if (sel && t) {
      el = [...document.querySelectorAll(sel)].find((e) => e.textContent.trim().includes(t)) || null;
    } else if (sel) {
      el = document.querySelector(sel);
    }
    return el;
  }
`;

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
    } catch { /* retry */ }
  }
  throw new Error("fare estimate never appeared");
}

async function chooseDeliveryDestination(page) {
  const input = await page.$('input[aria-label^="Destination place"]');
  if (!input) throw new Error("destination search input not found");
  await input.click();
  await input.type("Chama District Hospital", { delay: 20 });
  await page.waitForSelector(".place-suggestion", { timeout: 15000 });
  await page.evaluate(() => {
    const pick = [...document.querySelectorAll(".place-suggestion")].find((b) => b.textContent.includes("Chama District Hospital"));
    if (pick) pick.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  });
  await page.waitForSelector(".fare-box", { timeout: 15000 });
}

async function scrollToTarget(page, target, offset) {
  await page.evaluate(({ target, offset, resolve }) => {
    const el = typeof target === "object" && target ? eval(resolve)(target) : (typeof target === "string" ? document.querySelector(target) : null);
    if (typeof target === "number") { window.scrollTo(0, Math.max(0, target + (offset || 0))); return; }
    if (!el) return;
    const y = el.getBoundingClientRect().top + window.scrollY + (offset || 0);
    window.scrollTo(0, Math.max(0, y));
  }, { target, offset: offset || 0, resolve: RESOLVE });
  await sleep(900);
}

const waitPage = (page) => page.waitForSelector(".page, .hero, .auth-wrap", { timeout: 45000 });

async function main() {
  const browser = await puppeteer.launch({
    args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer", "--use-gl=disabled", "--disable-dev-shm-usage",
      "--hide-scrollbars", "--lang=en-ZM", "--force-color-profile=srgb",
      // Map hosts are served by the local network harness (netharness.mjs).
      "--host-resolver-rules=MAP tile.openstreetmap.org 127.0.0.1:5299,MAP router.project-osrm.org 127.0.0.1:5299",
      "--ignore-certificate-errors"],
    executablePath: "/tmp/chromium",
    headless: "shell",
    protocolTimeout: 120000,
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
      if (url.includes("tile.openstreetmap.org") || url.includes("router.project-osrm.org")) return req.continue();
      if (/marker-(icon|shadow)|layers(-2x)?\.png/.test(url)) {
        return req.respond({ status: 200, contentType: "image/png", headers: { "Access-Control-Allow-Origin": "*" }, body: iconBody(url) });
      }
      if (url.includes("cmt-sw.js") || url.includes("cmt-push-sw.js")) return req.abort();
      const host = new URL(url).hostname;
      if (!["127.0.0.1", "localhost"].includes(host)) return req.abort();
      return req.continue();
    } catch { return req.abort(); }
  });
  page.on("pageerror", (err) => console.log("  [pageerror]", String(err).slice(0, 200)));

  const report = { viewport: { w: 360, h: 640, dsf: 3 }, figures: [] };

  for (const sc of SCREENS) {
    process.stdout.write(`→ ${sc.name} ... `);
    try {
      await page.evaluateOnNewDocument((hint) => {
        try {
          if (hint) { localStorage.setItem("cmt:role", hint); localStorage.setItem("cmt:signed-in", "1"); }
          else { localStorage.removeItem("cmt:role"); localStorage.removeItem("cmt:signed-in"); }
          localStorage.setItem("cmt:data-saver", "off");
        } catch { /* ignore */ }
      }, sc.hint);

      await page.goto(BASE + sc.path, { waitUntil: "networkidle2", timeout: 60000 });
      await waitPage(page);
      if (sc.act === "pick-hospital") await pickHospital(page);
      else if (sc.act === "delivery-destination") await chooseDeliveryDestination(page);
      else await sleep(1000);
      await scrollToTarget(page, sc.scroll, sc.scrollOffset);
      await sleep(500);

      const file = path.join(OUT, `${sc.name}.png`);
      await page.screenshot({ path: file });

      const { boxes, text, scrollY } = await page.evaluate(({ callouts, resolve }) => {
        const r = eval(resolve);
        return {
          boxes: callouts.map((c) => {
            const el = r(c);
            if (!el) return { label: c.label, box: null };
            const b = el.getBoundingClientRect();
            if (!b.width && !b.height) return { label: c.label, box: null };
            return { label: c.label, box: { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) } };
          }),
          text: document.body.innerText.slice(0, 400).replace(/\s+/g, " "),
          scrollY: Math.round(window.scrollY),
        };
      }, { callouts: sc.callouts, resolve: RESOLVE });

      const visible = boxes.filter((b) => b.box && b.box.y < 640 && b.box.y + b.box.h > 0 && b.box.x < 360);
      const dropped = boxes.filter((b) => !visible.includes(b)).map((b) => b.label);
      report.figures.push({ name: sc.name, path: sc.path, file: path.basename(file), scrollY, boxes: visible, dropped, text });
      console.log(`ok (${visible.length}/${boxes.length}${dropped.length ? `, off-screen: ${dropped.join(" | ")}` : ""})`);
    } catch (e) {
      console.log("FAILED:", String(e).slice(0, 300));
      report.figures.push({ name: sc.name, path: sc.path, error: String(e).slice(0, 300) });
    }
  }

  await browser.close();
  fs.writeFileSync(BOXES, JSON.stringify(report, null, 2));
  console.log(`\nSaved ${report.figures.filter((f) => !f.error).length}/${SCREENS.length} figures to ${OUT}`);
  console.log("Boxes:", BOXES);
}

main().catch((e) => { console.error(e); process.exit(1); });
