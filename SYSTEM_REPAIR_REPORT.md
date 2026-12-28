# CMT — Complete System Repair Report

Date: 2026-12-24 · Branch: `arena/2e51ff85-cmt`
Architecture note: the existing project is **Vite + React + Firebase** (not Next.js).
Per instructions the existing architecture was preserved; nothing was rebuilt.

## 1. Root cause of the Brevo "INTERNAL" error

Code inspection shows the Brevo call itself was already correct: endpoint
`https://api.brevo.com/v3/smtp/email`, `api-key` header from a backend secret,
sender/recipient/subject/HTML/text payload. The failure was in **error handling
and deployment configuration**, in this order of likelihood:

1. **Missing values on the deployed Functions.** `BREVO_API_KEY`,
   `CMT_OTP_PEPPER` (Secret Manager) or `BREVO_SENDER_EMAIL` (`functions/.env`,
   baked in at deploy time) absent ⇒ every OTP request throws.
2. **Unverified Brevo sender** (or sender value differs from the verified one)
   ⇒ Brevo 400/403. **Invalid/expired API key** ⇒ Brevo 401.
3. Functions deployed to a different region/project than the web app calls.

All three collapsed into a bare `functions/internal` because they were plain
`Error`s and the callable wrapper mapped everything unknown to `internal`.
**Fix:** `functions/emailService.js` now throws typed `BrevoError`s
(`brevo_not_configured`, `brevo_auth`, `brevo_rejected`, `brevo_unavailable`);
`functions/otpService.js` throws a typed `failed-precondition` when the OTP
pepper is missing; `functions/emailFunctions.js` logs the full detail
server-side and returns a specific, actionable message; `src/lib/email.js`
never shows a raw `INTERNAL` to users and adds a 30 s request timeout.
Which exact sub-cause applies to the live deployment can only be confirmed
with Firebase/Brevo account access (not available to this session) — run
`./scripts/setup-brevo.sh --check`, redeploy Functions, then use the Admin
dashboard Brevo test button; the returned message now names the problem.

## 2. Brevo integration confirmation

Implemented and hardened (existing pipeline preserved): transactional API from
Cloud Functions only, branded navy/orange/white templates, delivery logging in
`email_deliveries` (no key, no raw OTP), bounded retries on temporary failures
only. **Not live-verified** — no real Brevo message was sent in this session
because no credentials were provided and none may be invented.

## 3. Environment variables still requiring your credentials

| Variable | Where | Purpose |
|---|---|---|
| `BREVO_API_KEY` | Firebase Secret Manager (`firebase functions:secrets:set`) | Brevo transactional key |
| `CMT_OTP_PEPPER` | Firebase Secret Manager | HMAC pepper for OTP hashes (≥32 chars) |
| `BREVO_SENDER_EMAIL` | `functions/.env` (git-ignored, deploy-time) | Verified Brevo sender |
| `BREVO_SENDER_NAME` | `functions/.env` | Defaults to `CMT — Chama Mobility Transport` |
| `VITE_GOOGLE_MAPS_API_KEY` | Vercel (optional) | Enables Google Maps/Places/Directions; OSM/OSRM fallback works without it |

Never put the first four on Vercel or in `VITE_*` variables.

## 4. Sender verification status

**Unknown — owner action required.** Verify the sender/domain in Brevo
(Settings → Senders, Domains, IPs) and complete SPF/DKIM/DMARC per
`EMAIL_SETUP.md` §2. Code cannot verify this.

## 5. OTP test results

Unit-tested (16/16 in `functions/`): issuance stores only an HMAC hash,
single-use consumption, expiry, 5-attempt limit, 60 s resend cooldown,
3 sends/hour cap, email binding, quota refund on delivery failure, and the
new typed-error mapping. **Expiry is now 5 minutes** (`OTP_TTL_MS`, template
and all UI copy updated; previously 10). A real-email delivery test was **not**
run — it requires your Brevo credentials (see §1 steps).

## 6. Chama GPS configuration

**Bug found and fixed:** every page centred on `-11.8333, 31.9167`, which is
~140 km west of Chama town. Verified town position: OpenStreetMap town node
`2700186407` ("Chama, Chama District, Eastern Province, Zambia") =
**-11.2163888, 33.1586173**, cross-checked against GeoNames
(-11.21303, 33.15210) and Wikipedia (-11.217, 33.150). All hard-coded centres
now come from one module, `src/lib/geo.js` (`CHAMA_TOWN`,
`DEFAULT_SERVICE_AREA` = Chama town + 20 km, Zambia bounds helpers,
`directionsUrl`). Passenger/delivery GPS is best-effort (refusal never blocks
booking), falls back to Chama town, and can be retried via "Use my GPS
location"; pickup is now adjustable by map tap or place search, not only GPS.

## 7. Mapping provider configuration status

Google Maps (JS + Places + Directions) is used when `VITE_GOOGLE_MAPS_API_KEY`
is set; otherwise OpenStreetMap tiles/search and OSRM routing are the fallback,
so the app works today without a key. Improvements made: place search is
Zambia-only (`countrycodes=zm`) and soft-biased to Chama; Google routing now
requests alternatives and traffic-aware durations (`BEST_GUESS`); OSRM requests
alternatives. **Live provider checks could not be run from this sandbox**
(outbound network is restricted to code registries) — verify on deployment
with your key, domain restriction and billing enabled.

## 8. Routes successfully tested

Unit-tested: fallback/route-unavailable logic, directions links, geocoding
bias, coordinates. **No live Chama road route was driven end-to-end in this
session.** When no provider has a road, the app now sets `routeUnavailable`,
draws no fake road polyline, and warns that the fare is straight-line only.
On deployment, test: Chama town centre → points north/south/east/west on the
Lundazi road and in-town pairs (market, hospital, schools) using map pins.

## 9–13. Workflow test results (booking / driver / delivery / payment / admin)

- **Automated:** frontend 15/15 (`money`, `geo`), functions 16/16 (templates,
  OTP lifecycle, Brevo sender logging/failure recording, callable auth and
  error mapping). Production build passes. Audit of the workflows found the
  booking lock, atomic transitions, PIN checks, manual-payment review with
  wallet effects, withdrawal balance checks and admin role checks
  (`users/{uid}.role` + Firestore rules) already sound; preserved.
- **Added this session:** driver/courier "Navigate to pickup/destination"
  deep links (Google Maps directions, works without an API key); withdrawal
  request/decision emails and a password-changed security email (previously
  missing); passenger pickup-by-search/map mode; route-unavailable warnings.
- **Not live-tested:** real Firebase end-to-end flows (registration → OTP →
  ride → payment → admin approval) need your deployed project and test
  accounts; `tests/firestore.test.js` (rules emulator) could not run here
  (no Firebase CLI in the sandbox) and `firestore.rules` was not changed.
- **Not built (no dead UI for them):** scheduled rides, multi-stop, trip
  sharing, referral/promo codes beyond admin promotional banners. Bicycle
  passenger rides exist as a category — legality/safety is an owner decision.

## 14. Wordmark logo corrections

Diagnosis: both raster assets have a **baked-in black background** (the navy
tagline/service text is illegible on it), the header never showed the
wordmark (46 px squeezed icon + HTML text), the auth gate distorted it
(72×23), and the footer colour-inverted it onto an off-brand red background.
Fix: rebuilt as transparent SVGs preserving the brand (navy C, orange M,
navy T, speed lines, navy pill, tagline) — `cmt-wordmark.svg` (header/auth,
560×96, minimum 158 px wide on mobile), `cmt-wordmark-full.svg` (landing),
`cmt-wordmark-light.svg` (footer on brand dark navy `#091C2E`), plus
`cmt-favicon.svg`, `apple-touch-icon.png`, `icon-192/512.png` and a web app
manifest. Old WebP assets removed; cache headers updated in `vercel.json`.

## 15. Files modified

Backend: `functions/emailService.js`, `functions/emailFunctions.js`,
`functions/otpService.js`, `functions/emailTemplates.js`,
`functions/test/emailServices.test.js`.
Frontend: `src/lib/geo.js` (new), `src/lib/maps.js`, `src/lib/email.js`,
`src/pages/Passenger.jsx`, `src/pages/Delivery.jsx`, `src/pages/Driver.jsx`,
`src/pages/Admin.jsx`, `src/pages/Landing.jsx`, `src/components/Layout.jsx`,
`src/components/EmailVerificationPanel.jsx`, `src/components/PasswordResetOtp.jsx`,
`src/components/EmailLoginOtp.jsx`, `src/context/AuthContext.jsx`, `src/styles.css`.
Assets/config: `public/cmt-wordmark.svg`, `public/cmt-wordmark-full.svg`,
`public/cmt-wordmark-light.svg`, `public/cmt-favicon.svg` (new),
`public/apple-touch-icon.png`, `public/icon-192.png`, `public/icon-512.png`,
`public/manifest.webmanifest` (new), `public/firebase-messaging-sw.js`,
`index.html`, `vercel.json`, `.env.example`.
Tests/docs: `tests/geo.test.js` (new), `tests/money.test.js`,
`tests/firestore.test.js`, `package.json`, `EMAIL_SETUP.md`, `README.md`,
`scripts/setup-brevo.sh`. Removed: `public/cmt-logo.webp`,
`public/cmt-wordmark.webp` (broken black-background rasters).

## 16. Remaining errors / external configuration required

1. Set Brevo secrets + sender (§3), verify sender/DNS, `firebase deploy --only functions`, send the admin test email, then run a real OTP registration test.
2. Redeploy the frontend (Vercel) so the new build, logos and 5-minute OTP copy ship; set `VITE_GOOGLE_MAPS_API_KEY` with billing + API/domain restrictions if you want Google routing.
3. Confirm the Cloudinary `CMT` signed preset exists for cloud `hpxm6znp` (existing wiring unchanged).
4. Live-test Chama routes (§8) and the full money workflows with real test accounts on the deployed project.
5. Optional feature scope (not started): scheduled rides, multi-stop, trip sharing, referral codes, payment-gateway integration (architecture already manual-payment-first).

Nothing above is claimed operational until your credentials, permissions and
real deployment tests confirm it.

---

## Round 2 addendum — mobile navigation, Places autocomplete, Brevo diagnostics

### 1–4. Brevo INTERNAL: deeper hardening (still requires owner credentials to fully verify)
The deployed app reportedly still shows INTERNAL. Code-level escape hatches were closed: secret/param `.value()` reads that throw when a secret is unbound are now caught (`paramValue`, `functions/emailService.js`; same in `otpService.hashCode`) and surface as the typed configuration errors from round 1 instead of escaping as a bare INTERNAL. A new **admin-only `brevoConfigStatus` callable** reports presence (never values) of `BREVO_API_KEY`, `BREVO_SENDER_EMAIL` and `CMT_OTP_PEPPER`, shown in Admin → Security via "Check email configuration" — this identifies the exact missing piece on the live deployment without server-log access. **A real Brevo delivery still cannot be tested from this sandbox** (no credentials; outbound network restricted): owner must set the secrets/sender (`scripts/setup-brevo.sh`), verify the sender in Brevo, redeploy Functions, then use the diagnostics panel + test-email button + a real OTP signup. The frontend never reports success unless the backend confirms it.

### 5–9. Google Maps, Chama search, GPS, routes
- Places autocomplete rebuilt (`PlaceSearch.jsx` + `placePredictions`/`placeDetails` in `maps.js`): Google Places predictions with Chama location bias, `country: zm` restriction and session tokens when a key is configured; OpenStreetMap fallback otherwise. Debounced suggestions, clear button, **recent places** (localStorage), and saved places (existing saved-addresses flow). Manual pin remains available everywhere.
- **Live provider test (OpenStreetMap/Nominatim, from this session):** "Kampemba, Chama" resolves to Kampemba, Chama District at **-11.1940531, 33.0943945** (OSM river feature; no settlement polygon). **"Kasangani" returns no result in OSM anywhere in Zambia** — so with the OSM fallback, Kasangani must be set by manual pin + saved place (the app says so instead of fabricating a result). Google Places may know Kasangani; that can only be checked with your `VITE_GOOGLE_MAPS_API_KEY` on the deployed site.
- GPS accuracy (± metres) now shown for passenger pickup and delivery collection; driver distance-to-pickup ("You are about X km from the pickup") shown on trip cards and delivery requests.
- Routing unchanged from round 1 (Google alternatives/traffic when keyed, OSRM fallback, honest `routeUnavailable`).

### 10–12. Navigation, animations, wordmark
- **Mobile bottom navigation** (`Layout.jsx` `BottomNav`, ≤1100px, safe-area aware, content padding added): passenger Home / Book (`/#book` scrolls to the booking form) / Activity / Wallet / Profile; driver Home / Requests (new `/driver/requests` page) / Trips / Earnings / Profile; delivery-category drivers get Home / Requests / **Deliveries** / Earnings / Profile; admin Dashboard / Fleet / Bookings / Payments / **More** (bottom sheet with all sections). Tabs come from Firestore role; every tab opens a real route. Desktop header is simplified (logo, notifications, account, logout).
- **Admin desktop sidebar** (`≥1101px`, fixed left rail with all sections incl. new **Live fleet map** `/admin/fleet`); header link bar hidden for admins on desktop.
- **Animations (CSS only, no new dependencies):** page rise, modal entrance, More-sheet slide, notification entrance, feature-card hover, button press feedback, active-tab indicator transition. `@media (prefers-reduced-motion: reduce)` disables them.
- Wordmark: unchanged from round 1 (transparent SVG lockups, favicons, app icons, manifest).

### 13–16. Workflows & tests (round 2 changes)
- Delivery: parcel **category + size** fields (form → Firestore, with matching `firestore.rules` keys) and **courier ratings** after delivery (UI + rules allowing delivery-keyed ratings + aggregate trigger in `functions/index.js`). Rules emulator tests could not run in this sandbox (no Firebase CLI) — deploy rules with the frontend.
- Automated: frontend 15/15, functions **17/17** (new admin-only config-status test), production build passes. Live end-to-end workflows still require the deployed Firebase project + test accounts.
- **Still not implemented (no fake UI added):** scheduled rides, multi-stop routing, trip sharing, referral codes. These need product decisions (lock/matching semantics for scheduled rides; fare rules for multi-stop) and are listed as remaining scope, not claimed done.

### 17. Round-2 modified files
`functions/emailService.js`, `functions/emailFunctions.js`, `functions/otpService.js`, `functions/index.js`, `functions/test/emailServices.test.js`, `src/lib/email.js`, `src/lib/maps.js`, `src/lib/trips.js`, `src/components/PlaceSearch.jsx`, `src/components/Layout.jsx`, `src/pages/Passenger.jsx`, `src/pages/Delivery.jsx`, `src/pages/Driver.jsx`, `src/pages/Admin.jsx`, `src/pages/Account.jsx`, `src/main.jsx`, `src/styles.css`, `firestore.rules`, `SYSTEM_REPAIR_REPORT.md`.

---

## Round 3 addendum — the reported "unexpected problem / no code was sent" error

### Root cause (verified by reproduction, not inspection alone)
`src/lib/email.js` called `getCurrentIdToken(true)` inside the same-host
fallback (`/api/email-otp`) without importing it from `firebaseApp.js`. Every
fallback attempt therefore threw a `ReferenceError` **before** its fetch, so
the rescue path documented in `EMAIL_SETUP.md` never ran. When the primary
callable fails (Functions not deployed for the region, or any transport
failure), the user was left with the generic wording — exactly the reported
message — even though the deployment was configured on the Vercel side.
Reproduced in Node with a mocked `fetch`: before the fix the only request
leaving the browser was the failing callable; after it, `/api/email-otp`
receives the request and issues the code.

### Fixes
1. `src/lib/email.js`: import `getCurrentIdToken`; the fallback now actually
   sends. Its own safe message is preferred over the generic primary one, so a
   future failure names the reason (not configured / sender rejected /
   temporarily unavailable) instead of "unexpected problem".
2. `src/lib/email.js`: success must be confirmed (`ok: true`) — a rewritten or
   HTML answer can no longer be shown as "code sent".
3. `src/lib/email.js`: a code issued by the same-host endpoint is verified by
   the endpoint that holds its hash, so reconnecting the callable midway no
   longer returns "this code is invalid". Stale tokens are cleared whenever the
   primary backend issues or consumes a code; attempt limits stay enforced on
   the primary path (a `resource-exhausted` answer is never bypassed).
4. `functions/emailFunctions.js`: Admin-SDK transport failures arrive with
   numeric gRPC codes (4/8/10/14) and used to collapse into a bare `internal`.
   They now map to `deadline-exceeded`/`resource-exhausted`/`unavailable` with
   honest, retryable CMT wording — which also lets the browser fallback engage.

### Tests added
`tests/emailFallback.test.js` (10 tests: fallback reached, session carried,
actionable wording, no provider wording, unconfirmed answer never success,
endpoint-issued code verifiable, attempt limit not bypassed, stale-token
cleanup) and four handler-level tests in `tests/vercelEmailOtp.test.js` (send →
verify round trip, wrong code, rejected sender, anonymous/unconfigured), plus a
numeric-gRPC mapping test in `functions/test/emailServices.test.js`.
Frontend 140/140, functions 23/23, production build passes.

### Still owner-side
Brevo credentials/sender verification and the actual `firebase deploy --only
functions` remain external: no real message can be sent or received from this
session. Everything above is verified with mocked providers only.
