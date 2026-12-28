import { test } from "node:test";
import assert from "node:assert/strict";
import { buildOrsRequest, buildOsrmUrl, orsDirectionsUrl, parseOrsGeoJson, parseOsrmRoute, classifyRouteFailure } from "../api/route.js";

test("the openrouteservice request sends [lng,lat] coordinates and carries the profile in the URL", () => {
  const body = buildOrsRequest({ lat: -11.2164, lng: 33.1586 }, { lat: -10.9607, lng: 32.0315 });
  assert.deepEqual(body.coordinates, [[33.1586, -11.2164], [32.0315, -10.9607]]);
  assert.equal(body.instructions, "false");
  assert.equal(body.geometry_simplify, true);
  assert.equal(body.profile, undefined, "the profile is selected by the endpoint path, not the body");
  assert.match(orsDirectionsUrl("driving-car"), /\/driving-car\/geojson$/);
  assert.match(orsDirectionsUrl("cycling-regular"), /\/cycling-regular\/geojson$/);
  assert.match(orsDirectionsUrl("not-a-profile"), /\/driving-car\/geojson$/, "unknown profiles fall back to driving-car");
});

test("the fallback provider URL maps CMT profiles and asks for simplified geometry", () => {
  const url = buildOsrmUrl({ lat: -11.2164, lng: 33.1586 }, { lat: -11.2270, lng: 33.1747 }, "driving-car");
  assert.match(url, /\/route\/v1\/driving\/33\.1586,-11\.2164;33\.1747,-11\.227\?/);
  assert.match(url, /overview=simplified/);
  assert.match(buildOsrmUrl({ lat: 0, lng: 0 }, { lat: 1, lng: 1 }, "cycling-regular"), /\/cycling\//);
});

test("provider failures are classified without leaking secrets", () => {
  assert.equal(classifyRouteFailure({ status: 401, body: "Invalid API key", provider: "p" }).code, "provider_auth_failed");
  assert.equal(classifyRouteFailure({ status: 429, body: "quota exceeded", provider: "p" }).code, "quota_exceeded");
  assert.equal(classifyRouteFailure({ status: 404, body: "Could not find route", provider: "p" }).code, "no_road_route");
  assert.equal(classifyRouteFailure({ error: Object.assign(new Error("aborted"), { name: "AbortError" }), provider: "p" }).code, "timeout");
  const classified = classifyRouteFailure({ status: 401, body: `bad key ${"x".repeat(48)}`, provider: "p" });
  assert.ok(!classified.detail.includes("x".repeat(48)), "long secret-like tokens are redacted from diagnostics");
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
