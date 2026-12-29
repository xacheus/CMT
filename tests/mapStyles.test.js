import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAP_MODES, SATELLITE_LAYER_ID, SATELLITE_PROVIDERS, SATELLITE_SOURCE_ID, applyModePlan,
  layersToHide, normalizeMapMode, satelliteLicenceNotice, satelliteMapLibreObjects, satelliteProvider,
} from "../src/lib/mapStyles.js";

/** The style layers a real OpenFreeMap/OpenMapTiles style contains. */
const STYLE_LAYERS = [
  { id: "background", type: "background" },
  { id: "landcover", type: "fill" },
  { id: "water", type: "fill" },
  { id: "building", type: "fill" },
  { id: "road_motorway", type: "line" },
  { id: "road_minor", type: "line" },
  { id: "boundary", type: "line" },
  { id: "place_label_city", type: "symbol" },
  { id: "road_label", type: "symbol" },
  { id: "hillshade", type: "hillshade" },
  { id: "cmt-route-0", type: "line" },
  { id: SATELLITE_LAYER_ID, type: "raster" },
];

test("three view modes exist and an unknown stored value falls back to the road map", () => {
  assert.deepEqual(MAP_MODES.map((m) => m.id), ["road", "satellite", "hybrid"]);
  assert.equal(normalizeMapMode("satellite"), "satellite");
  assert.equal(normalizeMapMode("hybrid"), "hybrid");
  assert.equal(normalizeMapMode(""), "road");
  assert.equal(normalizeMapMode("google-maps"), "road");
});

test("the satellite layer is real raster imagery, inserted underneath the vector style", () => {
  const { source, layer } = satelliteMapLibreObjects(satelliteProvider());
  assert.equal(source.type, "raster");
  assert.ok(source.tiles.length >= 1 && source.tiles.every((t) => /^https:\/\//.test(t)));
  assert.ok(source.tiles[0].includes("{z}") && source.tiles[0].includes("{x}") && source.tiles[0].includes("{y}"));
  assert.equal(source.tileSize, 256);
  assert.ok(/Esri/.test(source.attribution));
  assert.equal(layer.id, SATELLITE_LAYER_ID);
  assert.equal(layer.source, SATELLITE_SOURCE_ID);
  assert.equal(layer.type, "raster");
  // Hidden until the user selects satellite/hybrid.
  assert.equal(layer.layout.visibility, "none");
});

test("road mode hides nothing, satellite hides every vector layer, hybrid keeps labels and roads", () => {
  assert.deepEqual(layersToHide("road", STYLE_LAYERS), []);

  const satelliteHidden = layersToHide("satellite", STYLE_LAYERS);
  // Everything except CMT's own overlays is hidden, so the imagery is pure.
  assert.ok(satelliteHidden.includes("background"));
  assert.ok(satelliteHidden.includes("road_label"));
  assert.ok(!satelliteHidden.some((id) => id.startsWith("cmt-")));

  const hybridHidden = layersToHide("hybrid", STYLE_LAYERS);
  assert.ok(hybridHidden.includes("background"));
  assert.ok(hybridHidden.includes("landcover"));
  assert.ok(hybridHidden.includes("water"));
  assert.ok(hybridHidden.includes("building"));
  assert.ok(hybridHidden.includes("hillshade"));
  // Road lines, boundaries and every label stay on top of the imagery.
  for (const kept of ["road_motorway", "road_minor", "boundary", "place_label_city", "road_label"]) {
    assert.ok(!hybridHidden.includes(kept), `${kept} must stay visible in hybrid`);
  }
  assert.ok(!hybridHidden.some((id) => id.startsWith("cmt-")));
});

test("the mode plan switches the satellite raster on and reports hidden layers", () => {
  assert.deepEqual(applyModePlan("road", STYLE_LAYERS), { mode: "road", hiddenLayerIds: [], satelliteVisible: false });
  const satellite = applyModePlan("satellite", STYLE_LAYERS);
  assert.equal(satellite.satelliteVisible, true);
  assert.ok(satellite.hiddenLayerIds.length > 5);
  assert.equal(applyModePlan("hybrid", STYLE_LAYERS).satelliteVisible, true);
});

test("the default provider is documented with a licence position, not silently paid", () => {
  const provider = satelliteProvider("esri_world_imagery");
  assert.equal(provider.requiresCommercialLicence, true);
  assert.match(provider.licence, /licence/i);
  assert.match(satelliteLicenceNotice(provider), /licence/i);
  // An openly licensed alternative is shipped as well.
  assert.equal(SATELLITE_PROVIDERS.eox_sentinel2_cloudless.requiresCommercialLicence, false);
  assert.ok(/Sentinel-2/.test(satelliteProvider("eox_sentinel2_cloudless").attribution));
});
