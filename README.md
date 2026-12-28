# CMT — Chama Mobility Transport

**Every Ride. One Platform.**

CMT is a responsive ride-hailing and parcel-delivery platform for Chama, Zambia, with passenger, driver, and administrator applications sharing one Firebase backend. The interface uses the supplied CMT logo/wordmark and a navy/orange design system with Lucide SVG icons.

## Included applications

- **Passenger:** email/password, six-digit email sign-in/verification codes, OTP password reset, profile/photo management, saved addresses, live maps, place search, route/distance estimates, car/moto/bicycle booking, delivery booking, trip tracking, private trip PINs, ratings, manual payments, wallet top-ups, support, complaints, and notifications.
- **Driver:** application and Cloudinary verification documents, vehicle details, approval workflow, online/offline availability, live location sharing only while online, incoming requests, accept/reject, arrival and PIN-verified trip states, completion, delivery handoff, earnings reports, and withdrawal requests.
- **Administrator:** live role-based dashboard, user/role/status management, driver and vehicle review, ride/delivery management, manual payment verification, proof review, refunds, wallet top-up crediting, withdrawals, pricing, payment instructions, service areas, broadcasts, Cloudinary banners, reports/CSV export, support, and immutable audit logs.

## Architecture

- React 18 + Vite, React Router, route-level lazy loading.
- Firebase Authentication, Cloud Firestore, and Firebase Cloud Messaging.
- **Firebase Storage is not imported or initialized anywhere in the application.** All media uses Cloudinary.
- Cloudinary signed uploads/deletes through a trusted Cloud Function. An unsigned preset is available only as an alternative for non-sensitive media.
- MapLibre GL on OpenStreetMap vector tiles for display; place search via Nominatim. Road distance is calculated only by the trusted backend routing chain (openrouteservice primary, OSRM fallback — see `ROAD_DISTANCE_ENGINE_REPORT.md`), then administrator-verified fallback distances. A straight-line distance is never substituted.
- Firestore transactions and security rules protect booking locks, request acceptance, state transitions, PIN verification, roles, and financial decisions.
- `users/{firebaseAuthUid}` is the sole source of role/status authorization. `onSnapshot` updates access live when an administrator changes a role.

### Performance and data usage

- **Fast first paint (measured):** `index.html` paints a CMT-branded shell from ~1.9 kB of inline critical CSS before any JavaScript runs. The first payload is only the entry, React and the stylesheet — **73.2 KiB gzip** in total, down from 126.4 KiB before the optimisation round. Neither the account SDK nor the records SDK is imported on the first-paint path any more: `src/lib/env.js` holds public configuration, `src/lib/constants.js` holds the dependency-free domain constants the landing page needs, and `src/lib/firebaseApp.js` (the only place the account SDK is initialised) is reached exclusively through `import()` — by `AuthContext` after mount, by `firestore.js` on demand, and by the pages that need a write. The previous eager facade (`src/lib/firebase.js`) is gone, so the records SDK (~80 KiB gzip) and auth (~37 KiB) never delay the homepage. `tests/bootstrap.test.js` walks the static import graph and fails if that ever regresses. FCM is loaded only after the user explicitly enables push notifications.
- Firestore uses IndexedDB persistent caching where supported, with an in-memory fallback. While online, `src/lib/offlineWarm.js` quietly fills that cache with bounded, user-scoped reads for the signed-in role so trips, deliveries, wallet, notifications, saved addresses and settings can be browsed when service drops. A cached profile (`src/lib/offlineProfile.js`) grants **read-only** personal access only for the same signed-in account with an active non-admin role; privileged writes and every administrator view still require a fresh server verification, which runs automatically on reconnect.
- **One live stream per query:** `src/lib/subscriptions.js` reference-counts `onSnapshot` channels and caches the last snapshot for 60 seconds. Components asking for the same query (the header badge and notifications page, the bottom nav and driver pages, etc.) share a single stream instead of downloading duplicates, and remounts render from memory immediately. Realtime listeners pause when the tab is hidden and resume cache-first on return.
- Display lists and broadcast queries are bounded newest-first (`limitTo` in `src/lib/firestoreData.js`): header badge and notifications (50, with on-demand "Load older"), ride history and passenger bookings/deliveries (50), wallet transactions (50), the driver dashboard's own jobs and trip history (50 — which also covers the dashboard's today's-earnings figure), driver incoming-requests / pending-deliveries broadcasts (50), admin audit/support/promotion lists (100), and the admin management tables for users, drivers, bookings and deliveries (100, with a visible "newest 100" note). A source-level guard in `tests/performance.test.js` fails the build when a new live stream is added without a `limitTo` bound or an explicit money/review-queue exception. Live fleet queries only online drivers. Deploy with `firebase deploy --only firestore:indexes` (composites in `firestore.indexes.json`). Queries that feed money totals (driver earnings, wallet payment sums, admin stats, report exports) and the payment review queue intentionally stay unbounded so balances remain exact and no pending item can fall off the list. The passenger nearby-driver stream stops once a booking is active and in data-saver mode.
- Pricing, payment settings and service areas are cached in-memory for 5 minutes per session (`clearSettingsCache` invalidates them on admin edits); failed reads are never cached. Landing promotions are public data: a fresh localStorage copy renders instantly and skips the network for 30 minutes, otherwise refreshes in the background with a capped query.
- Place and route lookups use TTL caches and share duplicate requests (routes: 6-hour cache keyed by normalised pins + routing profile, on device and server). Nominatim returns 3 results instead of 6 in low-data mode, and autocomplete waits 600 ms between keystrokes. The footer toggle (Auto follows the browser's Data Saver and slow-connection hints) updates open screens immediately via `useLowData()`.
- Driver GPS updates are throttled to 30 seconds (60 seconds in data-saver mode), with movement thresholds and lower-power GPS settings. Changing the data-saver setting restarts tracking with the new interval. Location sharing still stops when the driver goes offline.
- Delivery PINs are immutable, so each is fetched once and cached for the session; a missing PIN degrades one row instead of failing the page. Saved addresses use one-time reads; active bookings, payments, notifications and roles remain live where needed.
- The Leaflet/Google map bundle and its tiles load only when the map scrolls near the viewport; maps reuse layers and pan instead of recreating on every center update. Data-saver mode pauses map tiles while retaining map selection. Branding is served as small SVGs (the unused full-size PNGs are not deployed), below-the-fold images use lazy loading, Cloudinary URLs are sized once and re-sized idempotently (`src/lib/media.js`: 360 px in low-data mode, 800 px otherwise), and photos/proofs/documents are downscaled on-device to a 1600 px long edge (1200 px / lower quality in low-data mode) before upload. Hashed build assets are cached immutably for a year (`vercel.json`), so repeat visits transfer mainly HTML.

### Offline, caching and slow networks

- **Offline-first data:** signed-in passengers and drivers keep browsing their last verified profile, bookings, deliveries, wallet, payments, notifications, saved addresses and settings from the on-device cache. `src/lib/firestoreData.js` exposes `fromCache` and settles cached views quickly instead of spinning, while `src/lib/offlineWarm.js` warms the bounded queries behind those screens when the browser is idle and the connection is healthy. Records remain scoped to the signed-in account by the security rules; the service worker itself never stores private data.
- **Reachability, not just the online flag:** a browser can report a connection that never reaches CMT (connected Wi-Fi without internet). When profile verification, road routing or place search cannot actually reach the service — timed out, unreachable, or refused transport — CMT serves the same saved profile, last real road route and saved places it serves while offline. An explicit server refusal (a revoked or deleted account) still surfaces as an error and never falls back to cached access.
- **Queued changes (`src/lib/offlineQueue.js`):** low-risk, user-owned edits — profile and driver contact details, saved destinations, support tickets, notification read state and ratings — are saved in a small local outbox when service is unavailable and replayed in order, once, when it returns. Only allowlisted fields are rebuilt at sync time against the currently signed-in account; bookings, cancellations, trip state transitions, payments, withdrawals, photo uploads and administrator actions always require a live service and are never queued. The status banner shows how many changes are waiting and offers a manual sync.
- **Offline maps:** recent and saved destinations stay searchable from `src/lib/offlinePlaces.js`, last-known road routes are reused, and the Leaflet view keeps markers and route lines while service is down — previously viewed map tiles are served from a bounded on-device tile cache (see the app cache below), while data-saver mode still pauses tile downloads entirely.
- **App cache (`public/cmt-sw.js`), i.e. the installable offline app:** at build time `scripts/cmt-precache.mjs` (wired in `vite.config.js`) stamps every hashed chunk — entry, lazy passenger/driver/admin routes and vendor bundles — plus a content-derived cache version into the copied worker, so **one online visit makes the whole interface available offline**, not just tabs already opened. On install the worker precaches that manifest and the shell (and, unbuilt, falls back to parsing the entry assets from `index.html`). Afterwards navigations are network-first with a 4 s fallback to the cached shell, then to the precached branded `public/offline.html` page if no shell is cached yet; hashed assets are cache-first and brand images stale-while-revalidate. `/api/*`, non-GET and cross-origin requests are never cached — no private record, payment or location can be stored by the worker — with one deliberate exception: public map tiles from `tile.openstreetmap.org` are kept in a separate cache bounded at 300 tiles (oldest evicted, survives deploys) so a viewed area stays mapped offline. The app also requests persistent storage (`navigator.storage.persist()`) so phones do not evict the caches under pressure, and open tabs reload once when a new deployment takes control instead of outliving their hashed chunks. A new deployment is picked up immediately when online; a dropped connection shows the last shell instead of a blank page. Old app-shell caches are deleted on activation; `vercel.json` serves the worker with `no-cache` and `Service-Worker-Allowed: /`.
- **Quiet, bounded retries:** transient query failures retry twice with exponential backoff plus jitter (never permission errors, never an infinite spinner). Place/route requests have an 8 s timeout and one jittered retry. Every data hook has a visible retry, and auth/profile verification has a 10 s ceiling.
- **Offline messaging:** the connection banner only appears after four seconds without service, disappears once CMT is reachable and can be dismissed; it is worded as CMT service status, never as network diagnostics.
- **Prefetching:** after the page is interactive, the tabs for the signed-in role are prefetched while the browser is idle, and hovering or keyboard-focusing any nav link warms that route's chunk so the tap that follows is instant (each route at most once per session). Prefetching is skipped in data-saver mode and on 2G/3G/save-data connections.

### White-label policy

CMT customers must never see an internal provider's name. Public-facing copy, labels, placeholders, errors, emails, legal pages and the admin interface use CMT language only; provider names are allowed in source comments, module specifiers, identifiers, server logs and deployment configuration. `tests/whitelabel.test.js` tokenises every source file (string literals + JSX text, comments and code excluded) and fails the build on a leak, and also checks the HTML shell. Two licensed credits remain on the map itself (Google's map attribution, or "© OpenStreetMap contributors" when the fallback tiles are used) because the map data licences require them. The only provider names left in the admin dashboard are inside a collapsed *Technical diagnostic names (internal)* block.

### Environment variables

`npm run check:env` audits configuration without ever printing a value: it checks that every variable the source reads is documented, that public variables use the `VITE_` prefix, that no server secret is exposed publicly, and (with `--check-present` via `npm run audit:env`) which names are present in the current environment. `tests/env.test.js` runs the same audit. Remember that `VITE_*` values are inlined at **build** time: after changing one on the host, redeploy.

## Run locally

```bash
cp .env.example .env
npm install
npm run dev
npm test          # 166 tests: money, map modes, live tracking, matching,
                  # destinations and fixed fares, routing, white-label guards
npm run check:env # configuration audit (names only)
```

Use Node 24 for the web app (see `.nvmrc` and the `engines` field in `package.json`): the Firebase 13 web SDK requires Node ≥24.12. The Cloud Functions package under `functions/` is deployed separately to the `nodejs22` runtime configured in `firebase.json`.

The dev server binds to `0.0.0.0:5173` and accepts the Arena preview host. Create a production build with:

```bash
npm run build
npm run preview
```

`.env` is ignored. Do not commit Cloudinary secrets or Firebase service-account credentials.

## Play Store listing assets

`store/` holds the Play Store artwork, generated **from real screenshots of this app** (headless-Chromium renders of the production components with stubbed Firebase data, see `tools/capture/README.md`):

- `store/play-listing/screenshots/` — 8 listing screenshots, 1080×1920 PNG (Play's required aspect ratio), banner + framed phone art over the navy/orange brand palette.
- `store/play-listing/feature-graphic.png` — 1024×500 promotion graphic.
- `store/play-listing/play-listing-mockup.png` — a Play listing page mockup in the style of the AliExpress reference screenshots (dark Play UI, CMT identity, carousel, about text and chips).
- `store/play-listing/preview.png` — everything at a glance.
- `store/capture/` — intermediate captures (full-page renders and 1080×1920 viewport shots) and `store/reference/` the original reference screenshots.

Regenerate everything with `node tools/capture/capture.mjs && python3 tools/capture/compose.py && python3 tools/capture/compose_play.py` (servers and prerequisites documented in `tools/capture/README.md`).

## Firebase setup

The supplied web configuration is centralized in `src/lib/firebase.js` and can also be supplied through the `VITE_FIREBASE_*` variables in `.env.example`.

1. In Firebase Console, enable **Email/Password** authentication only. Phone-number OTP sign-in is not used — email verification/reset/sign-in codes use the trusted Brevo functions below; the old email-link flow is no longer used by the app.
2. Create a Cloud Firestore database in a region appropriate for Zambia/users.
3. Add the local, Firebase Hosting, and Vercel domains to Authentication → Settings → Authorized domains. Add any custom pilot domain as well.
4. Deploy the rules and indexes:

   ```bash
   firebase deploy --only firestore
   ```

5. Deploy the trusted functions:

   ```bash
   firebase deploy --only functions
   ```

### First administrator

There is deliberately no hardcoded administrator email or self-assignable admin role. Create a normal Firebase user, copy its UID, then either set `users/{uid}.role` to `admin` in Firebase Console or run the trusted bootstrap script with a service account:

```bash
GOOGLE_APPLICATION_CREDENTIALS=/secure/path/service-account.json \
  node functions/bootstrapAdmin.js <firebase-auth-uid>
```

Only an existing active administrator can subsequently change roles. Changing `user → admin` grants access on the next Firestore snapshot; changing `admin → user` immediately revokes it.

## Cloudinary

For the recommended signed flow, configure these **frontend** values (no secret):

```dotenv
VITE_CLOUDINARY_CLOUD_NAME=hpxm6znp
VITE_CLOUDINARY_SIGN_ENDPOINT=https://us-central1-cmt-97eeb.cloudfunctions.net/cmtCloudinarySign
```

Signed uploads automatically apply the Cloudinary upload preset **`CMT`** (Cloudinary Console → Settings → Upload → Upload presets, Signing mode: **Signed**): the signer includes `upload_preset` in the signature it generates and returns the preset name to the browser, which sends it with the upload. No preset variable is needed on Vercel for the signed flow — in particular, do **not** set `VITE_CLOUDINARY_UPLOAD_PRESET=CMT`, because that variable belongs to the unsigned fallback (below) and Cloudinary rejects a signed preset used without a signature (the app now ignores `CMT` there, but delete the variable if you set it). If the preset is ever renamed, set the non-secret signer env var `CLOUDINARY_UPLOAD_PRESET` to the new name instead.

Those two public frontend values also ship as fallbacks in `src/lib/cloudinaryConfig.js` (like the Firebase web config), because they are not secrets — uploads no longer fail just because a Vercel variable is missing, empty, misnamed, or was added after the last build. Values pasted with surrounding quotes/whitespace or a trailing slash are normalised. Remember that `VITE_*` values are baked in at **build time**: after changing them on Vercel, redeploy, and set them for Production *and* Preview if preview deployments should upload.

The API secret itself must live server-side, in **one** of these two signers — the app tries the Firebase signer first and then the Vercel signer, so either one alone is enough:

- **Vercel signer** (`api/cloudinary-sign.js`, deployed with the site): set the server-only variables `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET` (plus optionally `CLOUDINARY_CLOUD_NAME=hpxm6znp`, or a single `CLOUDINARY_URL=cloudinary://<api_key>:<api_secret>@hpxm6znp`) in **Vercel → Project → Settings → Environment Variables** — *without* a `VITE_` prefix, which would publish the secret in the built site. Variables set on Vercel are invisible to the browser bundle and to Firebase, so before this function existed, setting them there had no effect on uploads. It verifies the caller's Firebase ID token, enforces the same folder/ownership/admin rules as `cmtCloudinarySign`, and never exposes the secret. Visit `https://<deployment>/api/cloudinary-sign` to see which variables are missing.
- **Firebase signer** (`cmtCloudinarySign` in `functions/index.js`): store the same three values in the Functions environment/secrets, never in `src`:

```bash
firebase functions:secrets:set CLOUDINARY_CLOUD_NAME
firebase functions:secrets:set CLOUDINARY_API_KEY
firebase functions:secrets:set CLOUDINARY_API_SECRET
```

Run `./scripts/setup-cloudinary.sh` to insert all three values into Secret Manager with hidden prompts (or set them manually as above). As an alternative, a single `CLOUDINARY_URL=cloudinary://<api_key>:<api_secret>@hpxm6znp` env var on the sign function is parsed as a fallback — it contains the API secret, so keep it in Firebase env/secrets only, never in Git or in any `VITE_*` variable. Verify anytime with `./scripts/setup-cloudinary.sh --check`.

Upload errors now surface the signer's own message (for example which secret is missing, or `Account is not active`) instead of a generic failure, and a failed signer automatically falls through to the other one. Set `CMT_ALLOWED_ORIGINS` in the signer environment to a comma-separated list of additional pilot origins if needed. Both signers also accept the configured Vercel/Arena preview origins and verify a Firebase ID token on every signed request.

Uploads are limited to 10 MB images/raw files and organized as `cmt/{passengers|drivers|vehicles|verification|deliveries|payments|banners}` with per-user subfolders where applicable. The frontend shows progress and success/failure feedback, stores Cloudinary URLs/public IDs in Firestore, and supports profile-photo replacement/deletion. `optimized()` applies Cloudinary width/quality/format transformations.

An unsigned preset can be used instead with `VITE_CLOUDINARY_UPLOAD_PRESET`, but that requires a separate preset whose signing mode is **Unsigned** (the `CMT` preset is Signed and will not work there), and signed uploads are required for sensitive verification and payment documents.

## Brevo transactional email and OTP

Brevo is the primary transactional email provider. The backend sends branded OTP, booking, driver assignment, trip/delivery completion, receipt, payment-status, driver-review, and administrator support emails through Brevo's API. The API key and OTP pepper are Firebase backend secrets; sender configuration is backend-only. Run `./scripts/setup-brevo.sh` to insert the Brevo variables into the Firebase Functions environment/secrets (never Vercel), and see [EMAIL_SETUP.md](EMAIL_SETUP.md) for the Brevo dashboard steps, SPF/DKIM/DMARC authentication, deployment, and real-email validation.

- Six-digit email verification and password-reset codes are issued and validated by trusted callable functions. Codes expire after 5 minutes and have resend, hourly-send, and validation-attempt limits. Validation is bound to the address the code was issued for — a mismatched request never consumes the code — and a failed delivery does not consume the hourly send quota.
- Only successful backend OTP validation changes `users/{uid}.emailVerified`; legacy Firebase email-link flags are not accepted as CMT verification.
- `email_otps` stores hashes, not raw codes. `email_deliveries` records pending/sent/failed attempts and sanitized failures. Client writes to both collections are denied.
- Email triggers are isolated from booking/payment transactions so a provider outage does not block the underlying Firestore workflow.
- No Brevo credential is included in frontend/Vercel environment variables, and email delivery does not use Firebase Storage.

## Maps and push notifications

- Road routing is calculated server-side and never on CMT's own guesswork: the browser posts pickup/destination to `/api/route` (Vercel) or the `cmtCalculateRoute` callable (Firebase), which verify the caller's ID token and calculate a real road route over OpenStreetMap data — openrouteservice primary (server-only `OPENROUTESERVICE_API_KEY`, see `scripts/setup-routing.sh`), OSRM fallback (`OSRM_BASE_URL`, defaults to the public demo server). Vehicle profiles travel with the request (car/motorcycle driving, bicycle cycling).
- Route recovery when a host is not configured or unreachable: every source is tried in order — `/api/route` → the `cmtCalculateRoute` callable → a **key-free OSRM server queried by the device itself** → an administrator-approved verified distance → the last real route this device calculated. The device-side step needs no key and no CMT server, so a deployment with no routing key (or a missing function) no longer leaves passengers with "the road route could not be calculated"; it is still a measured road route, labelled with its provider, never an estimate or a straight line. If no source can route, no fare is shown and booking is disabled, and the message says what to do (move the pin, retry, contact support) rather than "try again" for a road that does not exist. Verify a deployment with `node scripts/probe-routing.mjs`; full diagnosis, engine design and test breakdowns: `ROAD_DISTANCE_ENGINE_REPORT.md`.
- Set `VITE_FCM_VAPID_KEY` and enable Cloud Messaging in Firebase. The passenger/driver/admin Notifications page has an explicit **Enable push** opt-in. `public/firebase-messaging-sw.js` handles background messages.
- FCM is optional; in-app notifications work without it.

## Chama Boma operating area and inter-town routes

The initial local operating area is **Chama Boma Town Centre, Chama District, Zambia** (OSM town node `-11.2163888, 33.1586173`, 4 km local radius). The 24 wards of Chama District are deliberately **not** loaded as town locations, and Matumbo/Lundazi are separate inter-town destinations — never Chama Boma neighbourhoods.

Two bidirectional routes are available in passenger pickup and destination search:

1. Chama Boma ↔ Matumbo (`chama-boma-matumbo`)
2. Chama Boma ↔ Lundazi (`chama-boma-lundazi`)

Structured directory collections (`service_areas`, `places`, `landmarks`, `place_aliases`, `routes`, `pricing_rules`, `fixed_route_fares`, `route_status`, plus `route_error_logs` for failed calculations) are readable by signed-in users and writable only by administrators. Verified baseline coordinates include source/verification details in `src/lib/locationData.js`; **no road distances, travel times or confirmed fares are stored in code**.

**Admin → Locations & routes** lets an administrator:

- Initialize the verified directory into Firestore (idempotent; never overwrites custom pricing, route status or calculated road data).
- Edit the Chama Boma operating area; add, edit, verify, deactivate and photograph (via Cloudinary) local places and landmarks; manage aliases and local place names.
- Manage the Matumbo and Lundazi destination records; activate or temporarily suspend either route with a reason.
- Calculate real road distances and estimated travel times in **both directions** and review unavailable-route errors.
- Configure the four separate pricing groups — `local_chama_boma`, `chama_matumbo`, `chama_lundazi`, `parcel_delivery` — including base/minimum/per-km rates, vehicle-category multipliers, waiting and cancellation charges, optional fixed route fares and promotional discounts.

## Vercel

`vercel.json` serves static files first and uses the SPA fallback for application routes. Vite bakes `VITE_*` values into the bundle at **build time**, so set them before deploying and **redeploy after any change** — editing a variable alone does not update an existing deployment.

Add these in **Vercel → Project → Settings → Environment Variables** for **Production** (and Preview if you want uploads/push on preview deployments). The canonical list with comments is [`.env.example`](.env.example):

| Variable | Required | Value / notes |
| --- | --- | --- |
| `VITE_CLOUDINARY_CLOUD_NAME` | No (public fallback ships in the app) | Your Cloudinary cloud name (`hpxm6znp`); set it explicitly so Production/Preview can differ |
| `VITE_CLOUDINARY_SIGN_ENDPOINT` | No (signed flow) | `https://us-central1-cmt-97eeb.cloudfunctions.net/cmtCloudinarySign` (adjust region if Functions were deployed elsewhere); the same-deployment Vercel signer at `/api/cloudinary-sign` is tried as a fallback either way |
| `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | One signer must have both | **Server-only** (no `VITE_` prefix) values for the Vercel signer in `api/cloudinary-sign.js`; or keep them in Firebase Secret Manager for `cmtCloudinarySign` instead — configure one side, not both |
| `VITE_CLOUDINARY_UPLOAD_PRESET` | Alternative to a signer | Name of a separate **Unsigned** preset only — the signed `CMT` preset is applied automatically by the signer and must not be set here (delete it if it is set to `CMT`); prefer signed for verification/payment documents |
| `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID` | No | Values in `.env.example`; `src/lib/firebase.js` ships them as fallbacks, setting them keeps deployments explicit and per-environment |
| `VITE_GOOGLE_MAPS_API_KEY` | No | Empty = OpenStreetMap fallback |
| `VITE_FCM_VAPID_KEY` | No | Empty disables the web-push opt-in |
| `VITE_CONTACT_EMAIL`, `VITE_CONTACT_PHONE` | Recommended | Contact details on the `/privacy` and `/terms` pages; empty points people to in-app support |

Never add secrets to Vercel *as `VITE_*` variables*: `BREVO_API_KEY`, `CMT_OTP_PEPPER`, `BREVO_SENDER_*`, `CLOUDINARY_API_SECRET` and `CLOUDINARY_API_KEY` would be published in the built site. The Brevo/OTP secrets belong only in Firebase Functions secrets/env (see `functions/.env.example`); the Cloudinary pair may sit on Vercel only as the unprefixed server-only variables read by `api/cloudinary-sign.js`, or in Firebase Secret Manager for `cmtCloudinarySign`. Every `VITE_*` value is publicly visible in the built site by design — if a secret was ever given a `VITE_` prefix here, delete that variable and rotate the secret.

If production uses a custom domain (not `*.vercel.app`), also allow that origin on the Cloudinary signer: set `CMT_ALLOWED_ORIGINS=https://your-domain` in the signer environment (Vercel server variables and/or the Functions environment) and redeploy that side. `*.vercel.app` origins are already accepted.

```bash
vercel --prod
```

## Data and security notes

Collections include `users`, `drivers`, `vehicles`, `bookings`, `deliveries`, `driver_locations`, `payments`, `wallets`, `wallet_transactions`, `withdrawals`, `ratings`, `notifications`, `support_tickets`, `complaints`, `promotions`, `pricing_rules`, `service_areas`, `payment_settings`, `audit_logs`, the location/route directory (`places`, `landmarks`, `place_aliases`, `routes`, `fixed_route_fares`, `route_status`, `route_error_logs`), server-only `email_otps`/`email_deliveries`, plus private `booking_pins`/`delivery_pins` and duplicate-prevention lock collections.

- Users cannot assign their own admin role or change their own role/status except soft-deleting their account.
- Full driver identity/payment documents are readable only by that driver and admins.
- PINs are stored in owner/admin-only documents. Drivers submit an attempt; Firestore rules compare it with the private PIN before allowing trip start/delivery completion.
- Manual payments always start `pending`; only an administrator can approve/reject/refund them. Financial actions create audit records and notifications.
- After a rejection the customer can submit the payment again, for rides and for deliveries.
- **Require payment reference** and **Require payment proof** (Admin → Pricing) apply to rides, deliveries and wallet top-ups, but not to cash or wallet payments. They are checked in the app, not in the security rules.
- Banners can be turned off or deleted under **Admin → Broadcasts**.
- Wallet top-ups are credited once on approval. Approving a payment made with `cmt_wallet` takes it from the wallet, and is refused if the balance is too low. Refunds either credit a trip refund or reverse a top-up appropriately.
- Account deletion is a soft delete for audit safety: the profile is blocked and the user is signed out.
- No payment gateway is called automatically. Mobile-money instructions must contain real administrator-configured merchant details.

## Fares, fees and driver balances

The formulas are in `src/lib/money.js`, the directory-based quote engine in `src/lib/pricing.js`, and `src/lib/trips.js` holds the writes that move a trip or money. `firestore.rules` recomputes fares and commission from the saved route-specific pricing (including fixed route fares, promotions and route suspension), so a changed browser request is refused. **The rules contain a copy of the default prices and formulas: change both files together.** `functions/emailFunctions.js` has its own copy of the waiting-fee formula.

- **Fare:** base + distance + time, at least the minimum fare. Commission is a percentage of the fare.
- **Waiting:** charged per whole minute after the free minutes, from the driver's arrival to the trip start. It goes to the driver in full.
- **Cancelling a ride:** free until a driver accepts, then the category's cancellation fee. The fee is added to the passenger's next ride and belongs to CMT. A trip in progress can only be cancelled by an administrator. An administrator can remove a fee until it has been added to another ride. Deliveries have no waiting or cancellation fee.
- **Driver balance:** non-cash jobs add the driver's share once the payment is approved. Drivers keep the cash they collect, so cash jobs subtract CMT's commission. Approved and pending withdrawals are subtracted. The balance can go below zero; when a driver pays CMT, record it under **Admin → Reports → Driver balances**.
- **Service areas:** pickup must be inside an active area. With no active area, CMT accepts pickups anywhere. This is checked in the app, not in the security rules.

## Tests

```bash
npm test                      # money formulas
npm run test:rules            # booking, payment and access rules (needs the Firebase CLI and Java)
cd functions && npm test      # email, OTP and Cloudinary signing
```

`tests/firestore.test.js` runs the code in `src/lib/trips.js` against `firestore.rules` in an emulator. It never connects to the live project.

## Validation performed

- `npm run build` — production bundle succeeds with route-level code splitting.
- `cd functions && npm test` — eight local tests pass for Cloudinary signing, branded templates, hashed/single-use OTPs, expiry, resend/attempt limits, Brevo delivery logging, and the admin-only Brevo test function.
- `node --check` passes for the Functions entry point, email/OTP modules, and admin bootstrap script.
- Vite preview host, service worker, and optimized WebP branding responses return HTTP 200.
- Cache deduplication/TTL and network-helper utility checks pass.
- Static checks confirm no Firebase Storage imports and no Cloudinary API secret in frontend code.

Brevo code, templates, delivery logging, and an admin test-email check are implemented and unit-tested with mocked providers, but no real Brevo account provisioning has been done from this repo: complete the Brevo dashboard sender/domain authentication, set the Firebase secrets and sender parameters, deploy the Functions, and send the admin test email in [EMAIL_SETUP.md](EMAIL_SETUP.md) before production use.

The rules tests and a browser run of the main passenger, driver and administrator screens were done against third-party Firestore emulators (`fireemu` and `firenook`), not Google's emulator or the live project. Cloudinary, Brevo, push notifications and the deployed Functions still need to be exercised after deployment. Use the following pilot checklist against the deployed project or a local emulator:

1. Register/login with email and password or a six-digit email code; verify email and reset a password through Brevo. Phone-number OTP sign-in is not used.
2. Change a Firestore user role `user → admin → user` and verify immediate access changes.
3. Register/review/approve a driver; verify only approved online drivers appear.
4. Book a ride, accept/reject requests, update location, verify the PIN, complete, and rate.
5. Book/track a delivery through recipient PIN confirmation.
6. Upload/replace/delete Cloudinary media and inspect progress/errors.
7. Submit manual payments/top-ups; approve, reject, and refund them as an admin.
8. Verify notifications, audit logs, CSV reports, mobile layouts, offline state, and security-rule denials.
