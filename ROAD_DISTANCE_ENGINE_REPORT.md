# CMT Road Distance & Fare Engine — Completion Report

## Root cause of "The road route could not be calculated right now"

The message was not one failure but a chain of compounding faults in the
routing path (`api/route.js`, `functions/routing.js`, `src/lib/maps.js`).
Coordinates, payload shape and `[lng, lat]` order were correct — the
failure was configuration + fallthrough + swallowed diagnostics:

1. **Single provider, server-key dependent.** The only routing provider in
   code was openrouteservice, called with a server-only key
   (`OPENROUTESERVICE_API_KEY`). That key must be set separately on each
   host (Vercel env for `/api/route`, Firebase Secret Manager for the
   callable). When it is unset — as it is in this sandbox
   (`node scripts/check-env.mjs --check-present` → not present) and
   evidently on the affected deployment — `api/route.js` returned **503**
   and the callable threw `failed-precondition`. No fallback provider
   existed in code (OSRM was mentioned in the README but not implemented).
2. **Dead-end fallthrough in the client.** `routeFromEndpoint` only
   attached an HTTP status for 404/405, and `calculateRoute` only tried
   the Firebase callable for 404/405. A 503 (unconfigured), 401 (session
   lookup rejected — the server-side token check used a referer-restricted
   browser key and forwarded the page `Referer`), 500, timeout or network
   error therefore never reached the second endpoint. Either host being
   misconfigured guaranteed the generic failure message.
3. **Diagnostics were swallowed.** Both backends caught every provider
   error (401 bad key, 403/quota, 404 no road, timeout) and returned the
   same generic text; the client then discarded even that and substituted
   its own message. `route_error_logs` stored only the generic sentence,
   so the actual reason was unrecoverable from any log.
4. **Wrong profile handling.** The profile was hardcoded to `driving-car`
   in the endpoint path, sent again as a meaningless body field, and the
   client always requested `driving-car` — including bicycle journeys,
   which were routed (and priced) as cars.
5. **Timeout race.** Client (9 s) and server (9 s) timeouts were equal, so
   the browser routinely aborted first and reported "unavailable".
6. **Fixed fares still needed a live route.** Chama ↔ Matumbo (K400) and
   Chama ↔ Lundazi (K350) are fixed fares, but `quoteJourney` refused to
   quote without provider distance **and** duration, so a provider outage
   blocked even fixed-fare routes that have an approved verified distance.
7. **Straight-line flooring.** `quoteJourney`/`quoteTrip` silently raised
   any route distance below the pin-to-pin straight line to that straight
   line — corrupting measured distances instead of reporting them.

Outbound network from this sandbox is restricted to GitHub/npm/PyPI
hosts, so live provider endpoints cannot be called from here
(`curl https://api.openrouteservice.org` and `…router.project-osrm.org`
both fail TLS connect; the new probe script reports
`routing_not_configured` + `network_error` honestly instead of inventing
results). The fixes below were therefore verified against the providers'
recorded response shapes through the real parsers, and
`scripts/probe-routing.mjs` produces the live distances on a deployed
host with egress and (optionally) a provider key.

## Round 2: why the message still appeared after the first fix

The first round built the provider chain, but four defects still produced the
same dead end on a real deployment. Each is fixed and covered by a test:

1. **"Unavailable" was treated as success in the client.** `runRouteAttempts`
   only advanced to the next source when the previous one *threw*. The
   endpoint answers a failed calculation with HTTP 200 and
   `routeUnavailable: true`, so the callable — and everything after it — was
   never tried, even when a working key or verified distance was available
   on the Firebase side. Every source is now tried when the previous one is
   unusable, and the reasons from all attempts are preserved.
2. **The Vercel function was killed before its own fallback ran.** Auth
   lookup + openrouteservice (8 s) + OSRM (6 s) could exceed the default
   10 s execution ceiling, so the browser only ever saw a generic failure.
   Provider budgets are now 6.5 s / 4.5 s with a 5 s auth lookup, and
   `vercel.json` gives `api/route.js` `maxDuration: 30`.
3. **A missing secret aborted the whole callable.** `defineSecret(...).value()`
   throws when the secret was never given a value, so on a deployment with no
   provider key `cmtCalculateRoute` failed before the key-free OSRM fallback
   could run. `readOrsKey()` now degrades to the plain environment variable
   (or an empty key) and the chain continues.
4. **The last resort depended on CMT's own infrastructure.** If `/api/route`
   was not deployed, or the callable was missing or unauthenticated, there
   was no source left. `calculateRoute` now ends with a **device-side,
   key-free OSRM request** (`routeFromDirectProvider`). It is a real provider
   measurement (labelled `provider: "osrm"`, `distanceSource: "automatic"`),
   not an estimate: only the two pins leave the device, exactly as they
   already do for place search, and no key or account data is involved.

Two correctness improvements came with it:

- **"No road at these pins" is now its own answer.** openrouteservice's
  `2010`/`2011` ("Could not find routable point") and OSRM's
  `NoRoute`/`NoSegment` were classified as generic provider errors, so the
  passenger was told to "try again" about a road that does not exist. They
  classify as `no_road_route`, and the copy tells them to move the
  destination pin onto a named road — still with "CMT never estimates road
  distances or journey times".
- **Every message names the next action.** `routeUnavailableMessage()` maps
  the diagnostic to copy: off-road pin → move the pin; deployment not
  configured → contact support (an admin can verify the route); timeout /
  usage limit → retry shortly. The technical code and per-provider attempts
  stay in `failure` for `route_error_logs` and the admin screens.

Recovery order (client, first usable answer wins):
`/api/route` → `cmtCalculateRoute` → device-side key-free OSRM →
administrator-approved verified distance → last real route saved on the
device. When none applies the result keeps `distanceKm: null` and no fare is
quoted.

Tests added: `tests/routeFallback.test.js` (6 cases — fall-through on an
"unavailable" answer, device-side provider delivering a measured route,
no-road classification, no fabricated distance, customer copy),
`tests/routing.test.js` (no-road classification, function budget guard) and
`functions/test/routing.test.js` (missing secret never aborts the callable).
`npm test` → **102 passed**, `functions` → **27 passed**, `npm run build` and
`npm run check:env` clean.

## Routing provider used

Server-side chain, identical in `api/route.js` (Vercel) and
`functions/routing.js` (`cmtCalculateRoute`, Firebase):

1. **openrouteservice** (`/v2/directions/{profile}/geojson`) when
   `OPENROUTESERVICE_API_KEY` is set — profile now correctly in the URL
   path; body is `[lng, lat]` coordinates, no instructions, simplified
   geometry.
2. **OSRM fallback** (`OSRM_BASE_URL`, default the public demo server —
   fair-use; point it at a self-hosted instance for production) with
   simplified GeoJSON geometry. Works with no key, so the app routes even
   before the primary key is configured.
3. **Administrator-verified route** (approved records only) — see below.

Profiles: car and motorcycle → `driving-car` (the primary provider has no
motorcycle profile; courier pricing remains separate), bicycle →
`cycling-regular`, parcel delivery → vehicle profile. Every result
carries `distanceMetres`, `distanceKm` (metres ÷ 1000;
5,250 m = 5.25 km), `displayDistanceKm`, route geometry (`points`),
`durationMinutes` as a separate field, `provider`, `profile`,
`calculatedAt` and `distanceSource`
(`automatic` | `admin_verified` | `gps_actual` | `unavailable`).
Successful calculations are cached 6 hours (server memory/Firestore
`route_cache`, device cache) under a normalised pin-pair + profile key;
failures are cached 2 minutes to avoid hammering a quota-dead provider.
Admin edits clear the directory cache; a suspended route is never served
from the verified fallback.

Every provider attempt failure is now logged server-side as structured
JSON (`route.provider_failed`: provider, classified code, HTTP status,
profile, route key — never keys/tokens) and returned as a sanitized
`failure` diagnostic (`routing_not_configured`, `provider_auth_failed`,
`quota_exceeded`, `no_road_route`, `timeout`, `network_error`,
`provider_error`, with per-attempt detail). The client preserves it into
`route_error_logs` (`failureCode`, `provider`, `detail`) for admin
review. The auth lookup also retries once without a `Referer` header
(referer-restricted browser keys reject unlisted origins), and the client
now falls through to the callable on **any** endpoint failure.

## Fallback for Chama (missing rural roads)

`src/lib/routeEngine.js` (`findVerifiedRoute`/`verifiedRouteResult`):
when the provider chain fails, the app looks for an **approved**
verified record matching the route id, the origin/destination place pair
(either direction), or both endpoint coordinates within 0.75 km. Pending
or suspended records are invisible to passengers — an unverified estimate
is never presented as a confirmed distance. The Firebase callable does
the same lookup server-side via Admin SDK; `trips.js` also re-reads the
stored approved distance for configured routes at booking time, so a
browser-supplied kilometre value cannot override it. When nothing
applies, the passenger is offered manual pin correction on the map
(“Move the destination pin…”) and support can verify the route.

Admins record verified distances in **Admin → Locations & routes →
Routes & Distance Management**: search origin/destination from the place
directory (or pick pins on the map — no manual lat/lng entry), enter the
field-measured distance in km (and optional measured minutes + how it
was measured), save as pending or approved, and approve pending records
from the table. Calculated geometry is stored on the route and drawn in
the route detail view.

## Pricing engine

Pure, configurable engine in `src/lib/pricing.js`, mirrored in
`firestore.rules` (the trusted check — browser-submitted fares that do
not recompute exactly are rejected):

- **Passenger (metered):** Fare = base fare + (road km × per-km) +
  (minutes × per-minute, configurable, may be 0) + demand adjustment
  (configured multiplier, default 1 = off) + additional-stop charges,
  subject to the minimum fare, then any promotion. Separate car /
  motorcycle / bicycle rates per pricing configuration; waiting and
  cancellation fees carried onto every booking.
- **Fixed inter-town fares bypass the metered formula entirely** —
  including demand and stop charges: Chama Boma ↔ Matumbo **K400**,
  Chama Boma ↔ Lundazi **K350**, both directions (seeded in
  `fixed_route_fares`, admin-editable, per vehicle category).
- **Parcel delivery (`quoteDelivery`):** courier base fee + road km ×
  that vehicle's courier rate + time charge + parcel charges (weight
  category, size category, additional stops, remote-area surcharge,
  special handling), subject to the vehicle minimum fee. Motorcycle and
  bicycle courier rates are configured separately
  (`deliveryRates`) and never reuse passenger prices. The customer sees
  the full breakdown before confirming.
- Every quote stores origin/destination, road distance + source, vehicle
  category, pricing-rule id, full breakdown, final price and a 15-minute
  quote expiry (`fareBreakdown`, `distanceSource`, `quoteExpiresAt`).
  Booking re-quotes against the stored approved prices; a changed price
  is refused with “Prices have changed…” rather than silently raised.

## GPS actual distance

While a ride is `in_progress` (or a parcel is collected/in transit), the
driver app appends the already-throttled live-location points (30 s /
60 s low-data, ≥25 m movement) to `gps_traces/{jobId}` — rules allow only
the assigned driver, only while the job is live, capped at 600 points;
readable by the driver, that customer, and admins. On completion the
driver app sums the trace (`summariseGpsTrace`: jitter < 5 m segments and
fixes with accuracy > 65 m excluded) and stores `actualDistanceKm` on the
job next to the quoted `distanceKm`. The customer fare never changes;
screens label the two distances distinctly (“Quoted road distance” vs
“Actual travelled (GPS)”).

## Admin management

**Admin → Locations & routes → Routes & Distance Management** lists every
configured route with Route ID, Origin, Destination, Route category,
Distance (km), Distance source, Verification status, Passenger fare,
Delivery fare, Active status, Last updated and Actions (edit, verify,
suspend/reactivate with reason, fares, map/detail, bookings, errors).
Filters: Chama Boma local, inter-town, motorcycle, bicycle, delivery,
unverified, failed route calculations. The Pricing tab now also
configures additional-stop fees, demand multipliers, verified-time
average speeds, motorcycle/bicycle courier rates and all parcel charges.

## Test results (actual output)

`npm test`: **95 passed, 0 failed** (81 pre-existing, updated where the
old behaviour was wrong: straight-line flooring removed, profile moved
to the provider URL, realistic inter-town route in the config test).
`functions` tests: **26 passed**. `npm run build`: passes.
`node scripts/check-env.mjs`: clean.

The Firestore emulator suite (`tests/firestore.test.js`, updated for the
new delivery/parcel/stop/trace rules) could not be executed in this
sandbox — no Java/emulator is installed and emulator downloads are
egress-blocked. Run `npm run test:rules` where the emulator is available.

Engine test breakdowns (recorded-shape provider fixtures through the
real parsers; verified-route fixtures are administrator records):

| # | Case | Distance | Breakdown | Total |
|---|---|---|---|---|
| 1 | Local car Chama Boma → Hospital | 2.61 km, 6 min | 25 + 20.88 (2.61×8) + 9.00 | **K54.88** |
| 2 | Local moto, same road | 2.61 km, 6 min | 15 + 12.53 (2.61×4.8) + 5.40 | **K32.93** |
| 3 | Local bicycle, same road (cycling profile) | 2.61 km, 12 min | 9.38 + 7.83 (2.61×3) + 6.72 | **K23.93** |
| 4 | Motorcycle parcel, same road | 2.61 km, 6 min | 12 + 10.44 (2.61×4) + 4.80 + parcel 0 | **K27.24** |
| 4b | Bicycle parcel, same road | 2.61 km, 6 min | 8 + 6.52 (2.61×2.5) + 3.00 | **K17.52** |
| 4c | Moto parcel heavy+large+1 stop+remote+handling | 2.61 km | 27.24 + parcel 185 (30+25+30+60+40) | **K212.24** |
| 5 | Short local car | 0.72 km, 5 min | 25 + 5.76 + 7.50 | **K38.26** |
| 6 | Longer local car | 3.9 km, 9 min | 25 + 31.20 + 13.50 | **K69.70** |
| 7 | Missing road data | provider returns no route → `no_road_route`, distance null, no quote | — | — |
| 8 | Failed routing API | 401→`provider_auth_failed`, 429→`quota_exceeded`, abort→`timeout`, DNS→`network_error`, no key→`routing_not_configured`; secrets redacted | — | — |
| 9 | Verified fallback | approved 148.2 km record quoted in both directions; pending (999 km) and suspended records refused; time labelled estimated (223 min at configured avg speed) | 25 + 1,185.60 + 334.50 | K1,545.10 metered |
| 10 | Chama → Matumbo | fixed fare (metered would be K1,545.10) | **K400 exactly** |
| 11 | Chama → Lundazi | fixed fare | **K350 exactly** |
| 12 | Reverse directions | Matumbo → Chama **K400**, Lundazi → Chama **K350**; demand ×2 and 3 additional stops do not change either fixed fare | — |

GPS trace check: three fixes 0.01° of latitude apart sum to
**2.22 km actual** over 2 segments (jitter and >65 m-accuracy fixes
excluded), reported separately from the quoted distance.

Live Chama routes still need one networked run on the deployment:
`node scripts/probe-routing.mjs` prints the real provider metres/km/min
and fare breakdowns for Chama ↔ Hospital/Council/Matumbo/Lundazi in both
directions, or the classified reason each pair cannot route.

## Remaining limitations / deployment checklist

1. **Set the primary key** (`scripts/setup-routing.sh` → Firebase Secret
   Manager; same unprefixed variable on Vercel + redeploy). Until then
   routing relies on the public OSRM demo server (fair-use, driving
   profile only) — set `OSRM_BASE_URL` to a self-hosted OSRM for
   production reliability and bicycle routing.
2. **Field-verify the inter-town distances**: no road distance was
   invented or seeded. An admin must calculate the routes live (provider
   reachable) or enter odometer-measured Matumbo/Lundazi distances and
   approve them; until then fixed-fare bookings on those routes wait for
   a routable road or a verified record, by design.
3. Deploy the updated **Firestore rules**
   (`firebase deploy --only firestore:rules`) and functions, then run
   `npm run test:rules` against an emulator and the probe script against
   the live deployment.
4. GPS traces are capped at 600 points per job and stored on the job's
   trace document; retention/deletion follows the app's privacy policy
   (admins can delete `gps_traces` documents). Actual distance is a
   driver-device report validated for shape, not for truth — it never
   affects the fare.
5. Automatic-route distance truth still originates from the provider
   response relayed by the backend (the pre-existing trust model the
   rules enforce around it: kilometres must be ≥ the straight-line
   distance and the fare must recompute). For configured routes the
   stored approved verified distance is authoritative at booking time.
