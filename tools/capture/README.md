# Play Store capture & listing pipeline

Turns the **real CMT web app** into Google Play listing artwork:

```
tools/capture/capture.mjs      → renders the app in headless Chromium, saves
                                 store/capture/raw/*.png      (full pages)
                                 store/capture/shots/*.png    (1080×1920 views)
tools/capture/compose.py       → store/play-listing/screenshots/*.png (listing cards)
                                 store/play-listing/feature-graphic.png (1024×500)
tools/capture/compose_play.py  → store/play-listing/play-listing-mockup.png
                                 (Play listing page mockup in the reference style)
```

`store/play-listing/preview.png` shows everything at a glance.

## How the "real screenshot" guarantee works

- The capture build is the **production app code** (same components, styles,
  routing) with only the Firebase SDK modules swapped for in-memory stubs
  (`stubs/`), seeded with believable Chama data (users, drivers, bookings,
  deliveries, payments, notifications). Directory/pricing/payment data uses
  the app's own verified baseline fallbacks — exactly what a fresh
  deployment serves.
- Map tiles come from locally generated tiles and OSRM responses from a
  synthesising server (`netharness.mjs`). Both external host names are
  mapped to it with Chromium `--host-resolver-rules`, because the sandbox
  has no outbound access to them. Leaflet marker icons are served from the
  installed package.
- Auth roles/scenarios are chosen per page with `?as=passenger|driver|admin|visitor`
  and `?scen=ride`; the app's genuine data-saver footer switch is set to
  "off" so tiles load.

Two real app bugs were found and fixed by this pipeline (see git history):
a missing `MapPin` icon import that crashed `Layout.jsx` at load, and the
dark wordmark used on the dark hero in `Landing.jsx` (splash already used
the light variant).

## Running it

One-time (already done in this workspace):

```bash
npm install                                  # app deps
cd tools/capture && npm install              # puppeteer-core + @sparticuz/chromium
pip install pillow --break-system-packages   # compositor

# the bundled browser + AL2 libs extract to /tmp (ephemeral). Regenerate:
node -e "const z=require('zlib'),f=require('fs');const p='tools/capture/node_modules/@sparticuz/chromium/bin/';
for (const [src,out] of [['chromium.br','/tmp/chromium'],['al2023.tar.br','/tmp/al2.tar'],['fonts.tar.br','/tmp/fonts.tar'],['swiftshader.tar.br','/tmp/sw.tar']])
  f.writeFileSync(out, z.brotliDecompressSync(f.readFileSync(p+src)));
require('fs').mkdirSync('/tmp/al2',{recursive:true});
require('child_process').execSync('tar -xf /tmp/al2.tar -C /tmp/al2 && tar -xf /tmp/fonts.tar -C /tmp');
"
```

Every run:

```bash
node tools/capture/netharness.mjs &                # fake OSM/OSRM on :5299
npx vite --config tools/capture/vite.config.mjs --port 5199 &  # capture build on :5199
node tools/capture/capture.mjs                     # ~80s, all scenarios + shots
python3 tools/capture/compose.py                   # listing cards + feature graphic
python3 tools/capture/compose_play.py              # Play listing mockup
```

Chromium must be launched with `env LD_LIBRARY_PATH=/tmp/al2/lib:/tmp FONTCONFIG_PATH=/tmp/fonts`
(the capture driver does this for you).
