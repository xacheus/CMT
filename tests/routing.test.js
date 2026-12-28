import { test } from "node:test";
import assert from "node:assert/strict";
import { buildOrsRequest, parseOrsGeoJson } from "../api/route.js";

test("the openrouteservice request sends [lng,lat] coordinates and no instructions", () => {
  const body = buildOrsRequest({ lat: -11.2164, lng: 33.1586 }, { lat: -10.9607, lng: 32.0315 }, "driving-car");
  assert.deepEqual(body.coordinates, [[33.1586, -11.2164], [32.0315, -10.9607]]);
  assert.equal(body.instructions, "false");
  assert.equal(body.geometry_simplify, true);
  assert.equal(body.profile, "driving-car");
});

test("an openrouteservice GeoJSON response is parsed into a real road route", () => {
  const geojson = {
    type: "FeatureCollection",
    features: [{
      type: "Feature",
      properties: { summary: { distance: 147988.4, duration: 12550.2 } },
      geometry: { type: "LineString", coordinates: [[33.1586, -11.2164], [33.0, -11.1], [32.0315, -10.9607]] },
    }],
  };
  const route = parseOrsGeoJson(geojson);
  assert.ok(Math.abs(route.distanceKm - 147.9884) < 1e-4, `distanceKm was ${route.distanceKm}`);
  assert.ok(Math.abs(route.durationMinutes - 12550.2 / 60) < 1e-6, `durationMinutes was ${route.durationMinutes}`);
  assert.equal(route.provider, "openrouteservice");
  assert.equal(route.points.length, 3);
  assert.deepEqual(route.points[0], { lat: -11.2164, lng: 33.1586 });
});

test("a missing or malformed openrouteservice response yields no fabricated route", () => {
  assert.equal(parseOrsGeoJson(null), null);
  assert.equal(parseOrsGeoJson({ features: [] }), null);
  assert.equal(parseOrsGeoJson({ features: [{ properties: { summary: {} }, geometry: { coordinates: [] } }] }), null);
});
