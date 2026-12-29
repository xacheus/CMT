import { test } from "node:test";
import assert from "node:assert/strict";
import { buildOrsRequest, buildOsrmUrl, orsBaseUrls, orsDirectionsUrl, parseOrsGeoJson, parseOsrmRoute, classifyRouteFailure } from "../api/route.js";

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

test("a provider that cannot join the pins to a road is classified as 'no road', not an outage", () => {
  // The rural-Chama failure mode: the pin is off the road network (or the
  // road is missing from OpenStreetMap) and the provider says so.
  assert.equal(classifyRouteFailure({ status: 404, body: '{"error":{"code":2010,"message":"Could not find routable point within a radius of 350.0 meters"}}' }).code, "no_road_route");
  assert.equal(classifyRouteFailure({ status: 200, body: "NoRoute" }).code, "no_road_route");
  assert.equal(classifyRouteFailure({ status: 200, body: "NoSegment" }).code, "no_road_route");
  // A busy or broken service is still a service problem.
  assert.equal(classifyRouteFailure({ status: 429, body: "Too Many Requests" }).code, "quota_exceeded");
  assert.equal(classifyRouteFailure({ status: 503, body: "Service Unavailable" }).code, "provider_error");
});

test("the Vercel function is given a budget long enough for the whole provider chain", async () => {
  const fs = await import("node:fs");
  const config = JSON.parse(fs.readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  assert.ok(config.functions?.["api/route.js"]?.maxDuration >= 15,
    "auth lookup + openrouteservice + OSRM must fit inside the function's execution limit");
});

test("both openrouteservice hosts are attempted through the provider migration", () => {
  const bases = orsBaseUrls({});
  assert.deepEqual(bases, [
    "https://api.openrouteservice.org/v2/directions",
    "https://api.heigit.org/openrouteservice/v2/directions",
  ]);
  // The current host is addressed with the same profile/geojson path shape.
  assert.equal(orsDirectionsUrl("driving-car", bases[1]), "https://api.heigit.org/openrouteservice/v2/directions/driving-car/geojson");
  // An explicit base wins and a trailing slash is tolerated.
  assert.deepEqual(orsBaseUrls({ ORS_BASE_URL: "https://routing.example.com/v2/directions/" }), ["https://routing.example.com/v2/directions"]);
  assert.equal(orsDirectionsUrl("cycling-regular", "https://routing.example.com/v2/directions/"), "https://routing.example.com/v2/directions/cycling-regular/geojson");
});
