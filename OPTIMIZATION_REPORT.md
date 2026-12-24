# CMT — Performance, White-Label & Reliability Report

**Application:** CMT — Chama Mobility Transport · *Every Ride. One Platform.*
**Date:** 24 December 2026 · **Branch:** `arena/28a537a6-cmt`
**Architecture:** Vite + React 18 + React Router, with Firestore, Auth, Brevo (email), Cloudinary (media) and Vercel hosting kept exactly as they were. Nothing was rebuilt or replaced with placeholders.

---

## 0. Read this first: what I could and could not verify

I had the repository, the build toolchain and the test runners — **not** your Vercel dashboard, your Firebase project, your Brevo account or your production URL. The sandbox's outbound network is limited to code registries, and there is no browser installed. So:

| Verified here (real evidence) | **Not** verifiable from this environment |
|---|---|
| Source audit of every customer-facing string, page and provider integration | Values actually stored on Vercel |
| Production build, bundle sizes, first-paint dependency graph | Lighthouse on a real phone / real 4G-3G profile |
| 46 frontend tests + 19 Cloud Functions tests, all passing | A live OTP arriving in a real inbox |
| Chama geometry, pricing rules, white-label guard, cache policy, headers | Live Chama road routes through your map key |
| Static check that no secret can reach a public variable | End-to-end booking/payment with real test accounts |
| Environment audit of every variable the code reads | That the deployment was redeployed after this change |

Every claim below is marked accordingly. Nothing in this report is described as "working" unless it was actually executed.

---

## 1. Problems found, root causes and fixes

| # | Problem | Root cause | Fix (file) |
|---|---|---|---|
| 1 | Homepage waited on the account SDK and the **records SDK (~80 KB gzip) before showing content** | `Landing → domain.js → firestore.js` import chain, plus eager `firebase/app` + `firebase/auth` in `AuthContext` | Split pure constants into `src/lib/constants.js`; public config into `src/lib/env.js`; deleted the eager `src/lib/firebase.js` and introduced `src/lib/firebaseApp.js` that is **only** reached through `import()`; `AuthContext` now loads auth after mount |
| 2 | Blank screen until the bundle downloaded | `index.html` had an empty `<div id="root">` and no critical CSS | Inline (≈1.9 KB) critical CSS + branded CMT splash painted from HTML, removed after React's first commit; 15 s fallback message; `<noscript>` CMT message (`index.html`, `src/main.jsx`) |
| 3 | Every upload failure showed **provider names and env-var names** to customers ("Cloudinary… CLOUDINARY_API_KEY… Vercel… Firebase Secret Manager") | `cloudinary.js` deliberately returned server error text | Provider detail now goes to `console.warn` only; customers see CMT wording (`src/lib/cloudinary.js`) |
| 4 | Provider names in labels: "Proof photo (Cloudinary)", "Profile photograph (Cloudinary)", "Parcel photograph (Cloudinary)", "Uploads go to Cloudinary (never Firebase Storage)" | Copy drift from earlier rounds | Replaced with plain labels (`Passenger.jsx`, `Account.jsx`, `Delivery.jsx`, `Auth.jsx`) |
| 5 | Map failure said "Google Maps could not load. Check the API key and authorized domains."; place-search errors said "Google Maps key is not configured"; route source labels read "Google Directions" / "OpenStreetMap routing" | Internal error strings reused as UI copy | CMT wording everywhere; route sources are now "CMT road route" / "CMT route (low data)" (`MapViewInner.jsx`, `maps.js`) |
| 6 | Admin dashboard named Brevo/Firestore/Cloudinary/OpenStreetMap in headings, buttons and copy | Internal diagnostics left in the interface | Copy rewritten in CMT language; the exact variable names now live in a collapsed *Technical diagnostic names (internal)* block (`Admin.jsx`) — allowed by policy and useful to support |
| 7 | Privacy policy listed five provider brand names | Written as an engineering inventory | Rewritten as contracted service categories (hosting/records, media storage, email delivery, mapping), which is what the Act actually requires (`Legal.jsx`) |
| 8 | Raw SDK text could reach users: `authMessage` fell back to `error.message` ("Firebase: Error (auth/…)"); Firestore hooks said "The Firestore request could not be completed"; the error boundary printed `error.message` | No single customer-facing error layer | New `src/lib/errors.js` (`userMessage`, `authMessage`, `isTransient`, `backoffDelay`); 50+ call sites converted; error boundary no longer prints internals; hooks return CMT messages (`firestoreData.js`, all pages/components) |
| 9 | Email failures could expose the email provider's own rejection text | `toHttpsError` embedded the provider detail in a `failed-precondition` message | Detail stays in server logs; customers get a CMT message; test updated to enforce it (`functions/emailFunctions.js`, `functions/test/emailServices.test.js`) |
| 10 | Push notifications would have broken the new app cache: the notification worker controlled `/` | FCM worker registered at origin scope | Renamed to `/cmt-push-sw.js`, registered at `/cmt-push/`; previous registration is retired once (`src/lib/fcm.js`, `src/main.jsx`, `vercel.json`) |
| 11 | No offline/returning-visit strategy; a dropped connection = blank page | No service worker, no shell cache | `public/cmt-sw.js`: network-first HTML with a 4 s fallback, cache-first immutable assets, **no** cross-origin/API/private caching, versioned cleanup (`vercel.json` headers: `no-cache` + `Service-Worker-Allowed`) |
| 12 | Connection banner appeared instantly and could not be dismissed; requirement is a quiet experience | Tested `navigator.onLine` directly | Banner waits 4 s, disappears on reconnect, is dismissible, and is worded as CMT service status (`ConnectionStatus.jsx`) |
| 13 | A single dropped query left a page stuck until the customer tapped Retry | No automatic retry | Bounded automatic retry (2 attempts) with exponential backoff + jitter for transient failures only; place/route requests retry once with timeout (`firestoreData.js`, `maps.js`, `errors.js`) |
| 13b | Copy blamed the customer: "You are offline. Reconnect to search for places", "Check your internet", "You are offline. Location tracking has stopped" | Network conditions used as explanations | Replaced with neutral CMT states ("Place search is unavailable right now", "Location sharing is paused"); a test now fails on connection-blaming copy (`maps.js`, `errors.js`, `AuthContext.jsx`, `Driver.jsx`, `ConnectionStatus.jsx`) |
| 14 | Prefetching did not exist; tab switches paid a full chunk round trip | — | Idle-time, role-aware route prefetch that refuses to run in data-saver/2G/3G (`src/lib/prefetch.js`, `main.jsx`, `Layout.jsx`) |
| 15 | Landing promotions query fired immediately (another 80 KB SDK fetch during first paint) | Unconditional loader | Stored copy renders instantly; refresh waits for `requestIdleCallback`, and is skipped in data-saver mode when a copy exists (`Landing.jsx`) |
| 16 | No guard against white-label regressions | — | `tests/whitelabel.test.js` tokenises all source and fails on any provider name in a string literal, JSX text or the HTML shell; includes a self-test proving the detector is not vacuous |
| 17 | No way to know whether a deployment's variables match the source | — | `scripts/check-env.mjs` + `npm run check:env` / `npm run audit:env` (names only, never values) and `tests/env.test.js` |
| 18 | Deployment headers lacked security basics and the new worker rules | — | `vercel.json`: `nosniff`, strict referrer policy, permissions policy, immutable assets, no-cache worker, `Service-Worker-Allowed` |

---

## 2. Performance — measured, not claimed

Measured with the production build (`npm run build`) on the same machine, `gzip -9` (Vercel serves Brotli, which is smaller):

| Metric | Before | After | Change |
|---|---|---|---|
| Modules preloaded before first paint | 5 (entry + React + **auth + core** + CSS) | 3 (entry + React + CSS) | −2 requests |
| First-paint transfer | **126.4 KiB** | **73.2 KiB** | **−42 %** |
| Homepage content ready | **211.0 KiB** (added landing + domain + records SDK 80 KB) | **73.2 KiB** (landing lives in the entry) | **−65 %** |
| Route-chunk waterfall on `/` | yes (landing → domain → records SDK) | none | removed |
| Blank-screen time | until JS parsed | ~0 (branded shell from HTML, 4.3 KB) | removed |
| Backend SDK on the homepage critical path | auth + records | none (loaded after first paint, on demand) | removed |
| Repeat visit | HTML + CSS + entry each time | hashed assets and last shell from cache; HTML revalidated when online | faster, works offline |

Sections that intentionally stay lazy (unchanged behaviour, now also prefetched on idle): maps/Leaflet (43 KiB), record SDK (80 KiB), auth (37 KiB), every dashboard and admin page.

**Estimates vs. measurements:** I can measure bytes and the dependency graph precisely here; I cannot measure a real device's timing. On Lighthouse's mobile profile (1.6 Mbps, 150 ms RTT) the arithmetic is roughly 1.0 s to first content (vs ~2.3 s) and the branded shell appears in a few hundred ms instead of after the whole bundle — but that is an estimate, not a measurement. Please confirm with Lighthouse/WebPageTest against the deployed URL; the 2 s shell / 3 s content targets should now be comfortably met on 3G-class links.

Also still true and verified by the build: one shared stream per query, listeners paused when the tab is hidden, bounded `limitTo` queries, on-device image downscaling, low-data map tiles, throttled GPS, 5-minute settings cache, 30-minute public promotions cache, immutable asset caching.

---

## 3. White-label status

- **Customer surfaces:** homepage, navigation, passenger/driver/courier dashboards, registration, login, email verification, booking, delivery, payments, wallet, receipts, notifications, loading and error states, footer, legal/help pages — **no provider name, logo or claim**.
- **Email:** templates and all OTP/reset/receipt copy are CMT-branded; server rejections are logged, never shown (test-enforced).
- **Enforced by test:** `tests/whitelabel.test.js` fails the build on a regression.
- **Two licensed exceptions remain, both unavoidable and not "branding":**
  1. **Map attribution.** When Google Maps is used, Google's logo/attribution is part of the licence; when the OpenStreetMap fallback is used, the tiles require "© OpenStreetMap contributors" (one small credit on the map only). Removing these would violate the map data licences. Setting `VITE_GOOGLE_MAPS_API_KEY` means users see Google's map credit instead; either way it is a small map credit, not CMT branding.
  2. **Browser-level requests** to the map/push/email-records endpoints are visible in a developer's network panel. That is how the web works and is outside the interface; nothing in CMT's own UI references them.

---

## 4. Environment variables

Audited with `npm run check:env` (names only; no values were read, printed or invented). The audit is now part of `npm test`.

**Public (12, baked into the bundle at build time):**
`VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`, `VITE_CLOUDINARY_CLOUD_NAME`, `VITE_CLOUDINARY_SIGN_ENDPOINT`, `VITE_CLOUDINARY_UPLOAD_PRESET`, `VITE_GOOGLE_MAPS_API_KEY`, `VITE_FCM_VAPID_KEY`, `VITE_CONTACT_EMAIL`, `VITE_CONTACT_PHONE`.

**Server-only (11):**
Vercel serverless signer: `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `CLOUDINARY_CLOUD_NAME` (or `CLOUDINARY_URL`), `CLOUDINARY_UPLOAD_PRESET`, `CMT_ALLOWED_ORIGINS`.
Cloud Functions secrets/env: `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`, `CMT_OTP_PEPPER`, plus the same Cloudinary names for the Firebase signer.

Checks that now pass automatically:
- every variable the source reads is referenced by the same name (no typos/renames);
- every public variable is `VITE_`-prefixed, and no secret has a `VITE_` prefix in source or in `.env.example`;
- server code reads secrets only on the server (`.env.example` and `tests/env.test.js` enforce this);
- Cloudinary and the account/records/map configuration still resolve from the documented fallbacks, so a missing variable degrades gracefully rather than blank-screening.

**Important:** `VITE_*` values are baked in at **build** time. After changing any of them on Vercel, a **new deployment** is required (see §9). I cannot read your Vercel values from here; `npm run audit:env` run in CI or locally with the environment loaded will report presence for each name.

---

## 5. Email / OTP

- Six-digit OTP, 5-minute expiry, HMAC-hashed at rest, single use, 5 attempts, 60 s resend cooldown, hourly cap, verified-sender requirement — unchanged and still covered by 19 Cloud Functions tests (all passing here).
- **Fixed this round:** a provider rejection could reach the customer with the provider's own error text; it is now a CMT message with the detail only in server logs. A test asserts no "Brevo"/raw sender text can appear in a customer error.
- **Not tested here:** an actual delivered email. That needs your Brevo key, verified sender and `firebase deploy --only functions`.

---

## 6. GPS, maps and Chama

Unchanged geometry, still correct: Chama town centre `-11.2163888, 33.1586173` (town node, not the district centroid), 20 km default service area, Zambia bounds rejection, place search restricted to Zambia and biased to Chama, manual pin fallback, honest `routeUnavailable` when no road exists (never a fabricated road or distance).
Added: one jittered retry and an 8 s timeout per place/route request; map/route labels no longer name the provider; map failure copy is CMT wording.
**Not tested here:** live Google Places/route results (no key) and live OSM/OSRM results from this sandbox (network restricted).

---

## 7. Booking, driver, delivery, payment, admin

No business rule was weakened. `money.js`, `trips.js` and `firestore.rules` were **not** changed; the pricing/money tests still pass (fares, commission, waiting fee, cancellation fee, carried fee, driver balance). The concurrency protections already in place were preserved: per-passenger booking/delivery locks, atomic transitions, PIN verification enforced in rules, manual-only payment approval, withdrawal balance checks, audit logging, role checks from `users/{uid}.role`.

UI/UX verification done by code review and build: every bottom-navigation tab maps to a real route (passenger Home/Book/Activity/Wallet/Profile, driver Home/Requests/Trips/Earnings/Profile, courier variant, admin sidebar on desktop), Arabic-safe-area padding, reduced-motion support, and all previously-implemented features remain wired.

**Live end-to-end workflows (register → OTP → ride → PIN → payment → admin approval) were not executed** — they need your deployed project and real accounts. `tests/firestore.test.js` (rules emulator) also could not run here: the emulator binary cannot be downloaded in this sandbox. Run `npm run test:rules` locally before deploying any rules change (none were made).

---

## 8. Improvements that are not code

Shipping the gains requires a redeploy: the app cache and splash are new files, and the service-worker migration only runs on the next visit.

---

## 9. Deploy checklist (in this order)

1. `npm run check:env` locally with your Vercel values loaded — confirm 12 public + server names are present.
2. `npm run build` (already green here) and deploy the branch (Vercel will build on merge; a **redeploy** is required so the new `VITE_*` values, splash, worker and headers ship).
3. If you changed Cloud Functions code this round (email error wording): `cd functions && npm install && firebase deploy --only functions`.
4. `firebase deploy --only firestore:indexes` if you have not since the last release (index list unchanged).
5. On the deployed site: hard-reload once, confirm the CMT splash → homepage, then **Notifications → Enable push** once (push is re-registered under its own scope after the migration).
6. Test: OTP sign-up, Chama place search (Kasangani/Kampemba/town), a booking with PIN, a delivery with recipient PIN, an admin payment approval, and one upload (profile photo) — these are the paths that depend on your credentials.

---

## 10. Remaining issues and honest scope

1. **Live verification** of email, maps, payments and the production deployment is still yours to do (§9). No credential was used, invented or printed.
2. **Map attribution** must stay (licensed data) — see §3.
3. **Not implemented as products** (unchanged, no fake UI): scheduled rides, multi-stop trips, referral codes, promotions beyond the existing admin banner. These need product decisions (lock/matching semantics for scheduled rides, per-leg fare rules for stops, payout rules for referrals) and are deliberately not half-built.
4. **Rules emulator suite** must be run where the Firebase CLI can download its emulator (`npm run test:rules`).
5. The internal `/api/cloudinary-sign` GET still reports which configuration names are missing to help operators. It is not linked from the UI and returns names only. If you prefer, restrict it to an allow-listed IP or move it behind admin auth.

---

## 11. Files changed

**New:** `src/lib/env.js`, `src/lib/firebaseApp.js`, `src/lib/constants.js`, `src/lib/errors.js`, `src/lib/prefetch.js`, `public/cmt-sw.js`, `scripts/check-env.mjs`, `tests/whitelabel.test.js`, `tests/bootstrap.test.js`, `tests/config.test.js`, `tests/env.test.js`, `OPTIMIZATION_REPORT.md`.

**Modified:** `index.html`, `vercel.json`, `package.json`, `.env.example`, `src/main.jsx`, `src/context/AuthContext.jsx`, `src/components/{Layout,ConnectionStatus,MapViewInner,PageErrorBoundary,PlaceSearch,PushToggle,EmailLoginOtp,PasswordResetOtp,EmailVerificationPanel}.jsx`, `src/lib/{domain,firestore,firestoreData,maps,cloudinary,email,fcm}.js`, `src/pages/{Landing,Auth,Passenger,Driver,Delivery,Admin,Account,Legal}.jsx`, `src/styles.css`, `functions/emailFunctions.js`, `functions/test/emailServices.test.js`, `README.md`.

**Removed:** `src/lib/firebase.js` (eager SDK facade), `public/firebase-messaging-sw.js` (renamed to `public/cmt-push-sw.js`).

**Test results in this environment:** frontend 46/46 pass, Cloud Functions 19/19 pass, production build succeeds (4.6 s, no warnings), `check:env` reports no naming or documentation problems.
