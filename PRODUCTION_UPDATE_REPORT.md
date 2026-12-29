# CMT — Production update report

**Every Ride. One Platform.**
Repository: `xacheus/CMT` · Branch: `arena/11c9a7a5-cmt` (base `a2ad909`) · Date: 28 December 2026

This is an update of the existing application. No framework, dependency, Firebase
project, auth, Firestore collection, Cloudinary, Brevo, Vercel or branding change
was made. MapLibre GL remains the only map renderer and OpenFreeMap/OpenMapTiles
(OpenStreetMap data) remains the road map.

Status words used below are exactly the ones requested:
**FIXED AND TESTED** · **IMPLEMENTED BUT NOT TESTED** · **STILL FAILING** · **REQUIRES OWNER ACTION**.

---

## 1. What was verified in this workspace, and what was not

| Check | Result |
| --- | --- |
| `npm test` (unit + regression suite) | **166 tests, 166 pass, 0 fail** |
| `npm run build` | **success** (only the pre-existing >500 kB chunk notices) |
| Vite dev server + every changed module transformed | **served 200** for `main.jsx`, `Passenger`, `Driver`, `Delivery`, `AdminLocations`, `AdminOperationsMap`, `MapViewInner` and the four new libs |
| `npm run check:env` | clean (satellite + `ORS_BASE_URL` names documented) |
| Firestore emulator rules suite (`npm run test:rules`) | **not run — no JDK/Firebase CLI in this workspace**; the suite was extended and awaits CI/owner run |
| Signed-in device pass on the live app (20 cases) | **not done — no production credentials in this workspace** |

So: code-level behaviour is tested; browser/device behaviour is implemented and
needs the owner's production pass. Nothing below is described as tested when it
was only compiled.

---

## 2. Files changed

New:

| File | Lines | Purpose |
| --- | --- | --- |
| `src/lib/mapStyles.js` | 162 | Three view modes, satellite providers, licence/attribution copy, layer plan |
| `src/lib/liveTracking.js` | 91 | Live / updating / last-known / untimed classification, ages, passenger sentences |
| `src/lib/matching.js` | 159 | Eligibility, radius shortlist, road re-rank, dispatch doc, driver request filter |
| `src/lib/dispatch.js` | 65 | Passenger-side dispatch: match → route → write offer → honest message |
| `src/lib/useNow.js` | 19 | Clock so a stale fix ages out without a new snapshot |
| `src/components/AdminOperationsMap.jsx` | 314 | Admin map & operations page |
| `docs/SATELLITE_IMAGERY.md` | — | Provider, licence and limitation record |
| `tests/mapStyles.test.js` | 84 | Mode/layer/provider tests |
| `tests/liveTracking.test.js` | 68 | Freshness and copy tests |
| `tests/matching.test.js` | 92 | Matching/dispatch/visibility tests |
| `tests/destinationPins.test.js` | 91 | Pin, route and fixed-fare tests |
| `PRODUCTION_UPDATE_REPORT.md` | this file | Report |

Modified:

| File | What changed |
| --- | --- |
| `src/components/MapViewInner.jsx` | MapLibre rewrite: satellite/hybrid raster layer, mode control, keyed markers, animated + draggable markers, multi-route lines, fit logic, stale styling |
| `src/styles.css` | Mode switcher, marker kinds, safe-area and mobile map-control rules |
| `src/pages/Passenger.jsx` | Tracking card, road ETA to pickup, dispatch on booking + retry, new map API |
| `src/pages/Driver.jsx` | Dispatch-aware request lists, GPS-fix acceptance guards, parcel accept guard, distance-to-pickup text |
| `src/pages/Delivery.jsx` | Courier live position for the active delivery, tracking sentence, new map API |
| `src/pages/AdminLocations.jsx` | New **Map & operations** tab; lat/lng fields are read-only (map-picked) |
| `src/lib/locationData.js` | Matumbo Town — Great North Road, Lundazi Town — Main Bus Station, route endpoints/notes |
| `src/lib/locations.js` | Fixed-fare seed rows (car **and** moto) for both routes |
| `firestore.rules` | `freshDriverFix()` required to accept a ride **or** a parcel; `dispatch_offers/{bookingId}` |
| `api/route.js` | openrouteservice host migration + fallback order, `ORS_BASE_URL` |
| `functions/routing.js` | Same provider migration in the callable |
| `.env.example` | `ORS_BASE_URL` documented |
| `tests/firestore.test.js` | Driver location seed, stale-fix refusal test, dispatch privacy test |
| `tests/routing.test.js` | Provider-host test |
| `package.json` | New test files registered |

Reused map components: `src/components/MapView.jsx` (lazy shell) and
`src/components/MapViewInner.jsx` — extended, not replaced. All admin, passenger,
driver and courier maps go through them.

---

## 3. Satellite imagery — provider and licensing

**IMPLEMENTED; tile service reachability verified; visual check pending.**

* Renderer: MapLibre GL (unchanged), one map component, same markers/routes.
* Modes: **Map** (OpenFreeMap vector, unchanged) · **Satellite** (raster only) ·
  **Hybrid** (raster + OSM road lines, names and settlement labels; the style's
  fill/background layers are hidden so the imagery shows).
* Default provider: **Esri World Imagery**
  `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}`.
  Verified December 2026: the public MapServer reports a 256 × 256 JPEG tile
  cache in Web Mercator with worldwide coverage; attribution returned by the
  service is *“Source: Esri, Vantor, Earthstar Geographics, and the GIS User
  Community”* and is rendered by MapLibre's attribution control.
* **Licensing position (stated, not hidden):** use of these tiles in commercial
  production requires the owner to hold an Esri/ArcGIS licence. The app surfaces
  that requirement on the admin page. No key is bottled into the frontend and no
  paid service is used silently.
* Openly licensed alternative, selectable by configuration: **EOX Sentinel-2
  cloudless** (contains modified Copernicus Sentinel data, CC BY 4.0), ≈10 m
  resolution — a regional view, not street level.
* Free, fully licensed, building-level satellite coverage for rural Zambia does
  not exist. That is the honest limitation; the two options above are the real ones.
* Tested: layer plan hides/keeps the expected layers for all three modes; the
  provider's attribution is present; the raster layer is inserted beneath the
  vector style and hidden by default (no imagery cost until selected).

**REQUIRES OWNER ACTION:** confirm the Esri licence, or set
`VITE_SATELLITE_PROVIDER=eox_sentinel2_cloudless`, or supply a licensed
`VITE_SATELLITE_TILES` URL.

---

## 4. Confirmed destinations

| Place | Coordinates | Verification method |
| --- | --- | --- |
| Chama Boma (service base) | **-11.2163888, 33.1586173** | Existing verified town centre pin |
| Matumbo Town — Great North Road | **-10.9561586, 32.0340567** | OSM node **309726252**, a vertex of the **T2 “Great North Road”** through Matumbo's built-up street (Overpass T2 query); OSRM nearest-road snapped to “Great North Road” at 0–7 m |
| Lundazi Town — Main Bus Station | **-12.2977454, 33.1693540** | OSM node **6026621602**, “Lundazi Bus Terminal” |

* Matumbo is **not** the health centre and **not** the rural village node used
  earlier. The exact booth-level pin (`Aaron Silomba MTN`) is not resolvable from
  open data, so the place is seeded as *Matumbo Town — Great North Road* with
  `pinConfirmedByOwner: false` and the owner note attached.
* Both destinations are used for pickup, destination and return journeys, and by
  parcel booking (search returns them as inter-town destinations in both directions).
* **Deployment resilience:** stored `places` records that the owner has not
  confirmed (`pinConfirmedByOwner !== true`) are corrected at read time to the
  verified baseline, so an old "Matumbo" health-centre pin or a bare "Lundazi"
  cannot reach customers on a deployment that has not been re-seeded. A
  confirmed pin is authoritative and is never overwritten.
* **REQUIRES OWNER ACTION:** in Admin → *Map & operations → Confirm destination
  pins*, drag the Matumbo marker onto the booth on the satellite view and press
  **Confirm & save pin**. The same click confirms Lundazi. Confirmation writes
  `pinConfirmedByOwner`, `verificationStatus: verified`, `verifiedBy/At`, moves
  the route endpoints with the pin and writes an audit entry (`place.pin_confirmed`).

**Local search:** Chama Boma, its verified places/landmarks and aliases are
searchable; Matumbo and Lundazi appear as inter-town destinations.
**Kalinku** is seeded from the gazetteer (≈15 km NW of Chama) and searchable.
**Makeni A / Makeni B** have no reliable coordinates in public map data for
Chama District (the only OSM “Makeni” is the Lusaka suburb already used as an
inter-town route), so they are **not invented**. The admin “search → drag pin →
save verified location” flow exists for exactly this case.
**REQUIRES OWNER ACTION:** pin Makeni A / Makeni B (and re-check Kalinku) once.

---

## 5. Road distances and routing

Measured with the OSRM driving profile over OpenStreetMap roads (public demo
server), December 2026:

| Journey | Distance | Duration |
| --- | --- | --- |
| Chama Boma → Matumbo Town | **147.53 km** | 11,515 s ≈ **3 h 12 min** |
| Matumbo Town → Chama Boma | **148.00 km** | 11,522 s ≈ 3 h 12 min |
| Chama Boma → Lundazi Bus Station | **148.68 km** | 12,633 s ≈ **3 h 30 min** |
| Lundazi Bus Station → Chama Boma | **148.71 km** | 12,636 s ≈ 3 h 30 min |

The 0.3–0.5 km difference between directions is normal provider snapping to the
carriageway/side street, not a fare change.

**Route-calculation failure investigation (fixed):** the server provider list used
only the legacy openrouteservice host. openrouteservice has moved its public API
to `api.heigit.org/openrouteservice/v2`, leaving the old host on a reduced quota
and announced retirement, and a stale host/key combination silently degraded to
the key-free fallback (or a generic failure when that was blocked). The engine now
tries, in order:

1. `ORS_BASE_URL` if configured (self-hosted/staging),
2. `https://api.openrouteservice.org/v2/directions`,
3. `https://api.heigit.org/openrouteservice/v2/directions`,

then the key-free OSRM fallback, with per-provider diagnostics. It still returns
**no distance/time** when every provider fails — the verified-route fallback and
admin verification take over; nothing is estimated.

Free-tier limits (December 2026): openrouteservice **Standard: 2,000 directions/day,
40/min** (the retired legacy host ran at a fraction of that); OSRM demo server has
no quota but no SLA either — self-host or use a paid OSRM host for production
volume. Local Chama Boma journeys stay metered by road distance.

---

## 6. Fixed fares

**FIXED AND TESTED** (unit level) and enforced server-side.

| Route | Direction | Car | Motorcycle |
| --- | --- | --- | --- |
| Chama Boma ↔ Matumbo Town | both | **K400** | K400 |
| Chama Boma ↔ Lundazi Bus Station | both | **K350** | K350 |

* Written as `fixed_route_fares/{routeId}__{category}`; `quoteJourney` returns the
  fixed amount and never the per-km formula, so neither distance nor direction can
  change it. Tests assert all four direction/category combinations stay at K400/K350.
* `createRide` recomputes the quote **inside the Firestore transaction**
  (`freshQuote`) and rejects the booking if the amount shown in the browser differs —
  a browser-supplied fare is never trusted.
* Shown before confirmation, and editable by an admin.
* Parcel pricing stays as specified separately (base + road distance × per-km +
  parcel charges, admin-configurable); a parcel is a different product from a
  fixed passenger fare.
* **Deployment resilience:** the published fares are a code-level baseline
  (`DEFAULT_FIXED_FARES`). An active `fixed_route_fares` row still wins and an
  explicitly inactive row still means metered pricing, but a deployment whose
  seed has not been re-run charges K400/K350 instead of quietly metering a
  151 km journey at K1 560.44. Both the passenger quote and the server-side
  re-quote inside `createRide` use the same helper, so the displayed and
  confirmed price agree.

---

## 7. Automatic driver matching

**IMPLEMENTED; logic tested; live dispatch needs a device pass.**

* On booking confirmation the passenger client asks `dispatchBooking` for a
  shortlist: drivers **online**, **approved**, **matching vehicle category**, with
  a **GPS fix ≤ 90 s old**, inside **8 km** straight-line (shortlist only, labelled
  `straight_line_shortlist`), maximum 8 candidates.
* The top candidates are re-ranked by **real road distance** from the routing
  engine (top 5 get a road route). A driver across a river is no longer “near”.
* An offer document `dispatch_offers/{bookingId}` lists the drivers, distances,
  radius and a **5-minute expiry**. Its Firestore rules allow creation only by the
  booking's own passenger, against a `requested` booking with identical pickup and
  category, and read only by that passenger, the listed drivers and admins.
* Drivers only see offers naming them; pre-dispatch bookings stay visible city-wide
  so nothing is orphaned. Expired offers drop out; rejected drivers stop seeing them.
* **Acceptance is compare-and-set on the booking document**: rules allow the
  transition only from `requested`, only by an approved online driver of the right
  category with `freshDriverFix(uid)`, and only with `driverId == request.auth.uid`.
  Two simultaneous accepts therefore cannot both succeed — the loser gets
  permission-denied and is told so in plain words.
* No eligible driver → honest “No approved driver is online nearby” plus **Retry
  driver search**.
* Excluded and reported with reasons: offline, unapproved, wrong vehicle, stale fix,
  no GPS, outside radius.

---

## 8. Live driver tracking

**IMPLEMENTED; classifier tested; device pass pending.**

* The driver app shares position only while online/eligible: `watchPosition`,
  throttled to 30 s (60 s in data-saver mode), movement-gated, written to
  `driver_locations/{uid}` with `updatedAt`, `isOnline`, `category`,
  `verificationStatus`. Sharing stops when the driver goes offline or has no active
  job; documents are kept but stop being updated.
* Passenger/courier views read **only the assigned driver's** document (rules:
  owner, that passenger, admins — not the whole driver population).
* Freshness: **live ≤ 90 s**, “updating” ≤ 4 min, otherwise **last known**; a
  position **without a timestamp is never shown as live**. A 30-second clock
  re-evaluates the label, so a phone that stops sending does not stay “live”.
* The map draws pickup and destination pins, the road route, and the driver marker
  smoothly (animated interpolation) with a distinct grey marker when stale.
* ETA to pickup appears **only** when the routing engine returns a real road route,
  recalculated when the driver has moved ~100 m and at most every 45 s.
* Copy is explicit: last-update time, “the driver's phone has stopped sending
  updates, so this is not a live position”, “Waiting for your driver's first
  location update”, “Location sharing is off…” on the driver side.

---

## 9. Admin map and route management

**IMPLEMENTED; compiles and renders in dev; device pass pending.**

New tab **Admin → Map & operations** (`AdminOperationsMap.jsx`), on the same map
component as the passenger app:

* Road / Satellite / Satellite + labels switch, plus the map's own control.
* Layers: Chama Boma, Matumbo Town, Lundazi Bus Station, approved landmarks,
  online drivers with their last fix (live vs last-known), active bookings and
  active delivery journeys.
* **Confirm destination pins**: select a place, inspect the satellite imagery and
  labels, drag the marker, **Confirm & save pin** → writes coords, verification,
  audit entry, moves route endpoints.
* **Add a verified location**: search map data, pick a result, drag the pin, choose
  category/scope/aliases, save → `places`, `landmarks`, `place_aliases`, audit.
  **No latitude/longitude typing anywhere** (the legacy forms' coordinate inputs are
  now read-only and filled from the map).
* Configured route table (visible with or without an active booking) with origin,
  destination, category, distance, travel time, passenger fare, delivery fare,
  status, verification and last-updated columns, and “Show on map”.
* Online-driver table and active-journey table (passenger and parcel).

Existing admin route tools (calculate/verify distance, edit distance, suspend/
activate, aliases, fixed fares) remain in the same page.

---

## 10. Parcel delivery

**IMPLEMENTED (existing engine) + live courier tracking added; device pass pending.**

Motorcycle and bicycle pricing = base fee + road distance × per-km + parcel charges
(weight, size, special handling, additional stops, remote-area surcharge),
admin-configurable in `pricing_rules`; price shown before confirmation; server
recomputes it. The customer now sees the courier's live position, freshness and
last-update time for their own delivery only, and the courier's accept requires a
current GPS fix (rules-enforced).

---

## 11. Security / data model

* Existing collections reused: `users`, `drivers`, `bookings`, `deliveries`,
  `driver_locations`, `places`, `landmarks`, `place_aliases`, `routes`,
  `route_status`, `fixed_route_fares`, `pricing_rules`, `audit_logs`, wallets,
  payments. One new collection: `dispatch_offers/{bookingId}`.
* Fares, distances and assignments are validated server-side (transaction +
  rules), not in the browser. No provider secret is in frontend code.
* Location documents are readable only by the driver, their assigned passenger and
  admins; dispatch offers by the passenger, the listed drivers and admins.

---

## 12. Branding and responsiveness

Brand colours and layout are unchanged; the satellite control is a small segmented
control (not provider-branded) that respects safe areas, wraps on narrow screens,
and the admin tables scroll horizontally inside their own container rather than
pushing the page sideways. Map heights are explicit so controls are never clipped.
No provider logo/name is shown in customer UI — only the attribution MapLibre
renders, as licensing requires.

---

## 13. Twenty-case verification matrix

| # | Case | Status | Evidence / what is left |
| --- | --- | --- | --- |
| 1 | Map displays (road) | **IMPLEMENTED BUT NOT TESTED** | MapLibre rewrite builds and dev-serves; OpenFreeMap style endpoint confirmed reachable; needs signed-in device look |
| 2 | Satellite mode | **IMPLEMENTED BUT NOT TESTED** | Layer/provider tests pass, Esri tile-cache metadata verified; browser render needs owner pass |
| 3 | Chama Boma search | **FIXED AND TESTED** (unit) | Directory/search tests; device pass pending |
| 4 | Matumbo pin | **FIXED AND TESTED** (coordinates) / **REQUIRES OWNER ACTION** (visual confirmation) | OSM node 309726252 on T2; admin confirm flow built |
| 5 | Lundazi pin | **FIXED AND TESTED** (coordinates) / visual confirmation pending | OSM node 6026621602 |
| 6 | Chama → Matumbo distance | **FIXED AND TESTED** (provider measurement) | 147.53 km / 3 h 12 min via OSRM; app displays its own engine's answer at runtime |
| 7 | Chama → Lundazi distance | **FIXED AND TESTED** (provider measurement) | 148.68 km / 3 h 30 min |
| 8 | Fixed fares both directions | **FIXED AND TESTED** | K400/K350 × both directions × car/moto asserted; server recompute |
| 9 | Local distance pricing | **FIXED AND TESTED** (unit) | Existing distance-engine suite + road-route requirement |
| 10 | Booking | **IMPLEMENTED BUT NOT TESTED** (device) | Booking transaction tests exist in rules suite (not run here: no emulator) |
| 11 | Matching | **FIXED AND TESTED** (logic) | Eligibility/rank/dispatch tests |
| 12 | Accept | **IMPLEMENTED BUT NOT TESTED** (emulator) | Rules enforce fresh fix + compare-and-set; suite extended, needs emulator run |
| 13 | Live tracking | **FIXED AND TESTED** (classification) | Live/stale/untimed tests; device pass pending |
| 14 | Driver updates position | **IMPLEMENTED BUT NOT TESTED** | Watch/throttle code path; device pass pending |
| 15 | Completion | **IMPLEMENTED BUT NOT TESTED** | Uses existing transition; rules suite covers completion |
| 16 | Motorcycle parcel delivery | **IMPLEMENTED BUT NOT TESTED** | Existing pricing engine + courier tracking; device pass pending |
| 17 | Admin route management | **IMPLEMENTED BUT NOT TESTED** | Compiles/serves; needs signed-in admin pass |
| 18 | Mobile responsiveness | **IMPLEMENTED BUT NOT TESTED** | CSS media queries + safe-area; needs a phone/emulation pass |
| 19 | Dispatch with no drivers (honest message + retry) | **FIXED AND TESTED** (copy/logic) | `dispatchMessage` tests |
| 20 | Stale driver location never shown as live | **FIXED AND TESTED** (logic) | Freshness tests + ticking clock in all three views |

Nothing in this table is marked tested on the strength of a compile.

---

## 14. Deployment status

* **Not deployed from this workspace.** No Vercel/Firebase credentials exist here,
  and the production project (`cmt-97eeb`) belongs to the owner.
* Code is committed on branch `arena/11c9a7a5-cmt`; the build artifact is green.
* Deployment steps for the owner:
  1. Set `OPENROUTESERVICE_API_KEY` (optional but recommended) and, if using a
     self-hosted router, `ORS_BASE_URL` / `OSRM_BASE_URL` in Vercel **and** Firebase
     Functions secrets; redeploy `api/route.js` and the callable (`functions/`).
  2. Deploy `firestore.rules` (`firebase deploy --only firestore:rules`) — without
     it the freshness and dispatch rules are not live.
  3. Re-run the location seed once (Admin → locations seed, or `npm run` seed) so
     the stored place names, coordinates and the **moto** fixed-fare rows match
     the baseline. The app is already correct without it (see §4 and §6), but the
     seed makes the admin tables show the same values customers see.
  4. Deploy the web build, then do the signed-in 20-case device pass on a phone.

---

## 15. Remaining issues / owner actions

1. **Esri licence** for commercial satellite use, or switch to the open Sentinel-2
   layer (lower resolution).
2. **Confirm the Matumbo pin visually** (booth-level) and confirm Lundazi.
3. **Pin Makeni A / Makeni B** — no reliable public coordinates exist; the admin
   map flow is built for exactly this. Re-check Kalinku's gazetteer pin too.
4. **openrouteservice key/host**: the provider is mid-migration to `api.heigit.org`;
   both hosts are tried, but the key must be present on the deployment for the
   primary provider (otherwise only the key-free OSRM demo is used, which has no SLA).
5. **Rules suite must be run in CI** (`npm run test:rules`) — it could not run here.
6. **Device pass** for the 20 cases, and a Playwright/emulator pass on the three map
   modes; this workspace has no browser and no outbound tile access.
7. Stored place/fare documents only catch up after a seed re-run; the read-time
   baseline keeps customers correct until then, and the admin map should be used
   to confirm the pins.
8. Parcel journeys to Matumbo/Lundazi remain distance-priced by design; if the owner
   wants a fixed parcel price for those towns, add a `delivery` fixed-fare row in
   Admin → Fixed fares (the engine already honours it for rides; delivery documents
   currently price by rule).
