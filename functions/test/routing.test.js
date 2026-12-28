// Pure-helper tests for the Firebase routing callable (functions/routing.js).
// The callable itself needs the emulator/live deploy; the provider-chain
// parsing and failure classification it shares with api/route.js are
// verified here against recorded-shape fixtures.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const { _test } = require("../routing");
const { buildOrsRequest, parseOrsGeoJson, parseOsrmRoute, classifyRouteFailure, normaliseProfile } = _test;

const CHAMA = { lat: -11.2163888, lng: 33.1586173 };
const HOSPITAL = { lat: -11.2270129, lng: 33.1746802 };

test("builds [lng,lat] coordinates with no profile in the body", () => {
  const body = buildOrsRequest(CHAMA, HOSPITAL);
  assert.deepEqual(body.coordinates, [[CHAMA.lng, CHAMA.lat], [HOSPITAL.lng, HOSPITAL.lat]]);
  assert.equal(body.profile, undefined);
});

test("parses provider responses into metres, kilometres and minutes", () => {
  const ors = parseOrsGeoJson({
    features: [{
      properties: { summary: { distance: 5250, duration: 600 } },
      geometry: { coordinates: [[CHAMA.lng, CHAMA.lat], [HOSPITAL.lng, HOSPITAL.lat]] },
    }],
  }, "driving-car");
  assert.equal(ors.distanceKm, 5.25);
  assert.equal(ors.distanceMetres, 5250);
  assert.equal(ors.durationMinutes, 10);
  assert.equal(ors.provider, "openrouteservice");

  const osrm = parseOsrmRoute({
    routes: [{ distance: 5250, duration: 600, geometry: { coordinates: [[CHAMA.lng, CHAMA.lat], [HOSPITAL.lng, HOSPITAL.lat]] } }],
  }, "cycling-regular");
  assert.equal(osrm.distanceKm, 5.25);
  assert.equal(osrm.provider, "osrm");
  assert.equal(osrm.profile, "cycling-regular");
});

test("empty provider responses never fabricate a route", () => {
  assert.equal(parseOrsGeoJson({ features: [] }), null);
  assert.equal(parseOsrmRoute({ routes: [] }), null);
  assert.equal(parseOrsGeoJson(null), null);
});

test("profiles are allowlisted and failures classify the real reason", () => {
  assert.equal(normaliseProfile("cycling-regular"), "cycling-regular");
  assert.equal(normaliseProfile("hovercraft"), "driving-car");
  assert.equal(classifyRouteFailure({ status: 401, body: "Invalid API key" }).code, "provider_auth_failed");
  assert.equal(classifyRouteFailure({ status: 429, body: "quota" }).code, "quota_exceeded");
  assert.equal(classifyRouteFailure({ body: "OPENROUTESERVICE_API_KEY is not set" }).code, "routing_not_configured");
});

test("a missing primary-provider secret never aborts the callable", () => {
  // defineSecret(...).value() throws when the secret was never given a value.
  // That throw used to kill the whole callable before the key-free OSRM
  // fallback could run, which is the "road route could not be calculated"
  // dead end on a deployment without a provider key.
  const { readOrsKey } = _test;
  const original = process.env.OPENROUTESERVICE_API_KEY;
  try {
    delete process.env.OPENROUTESERVICE_API_KEY;
    assert.equal(readOrsKey(), "", "an unset secret degrades to an empty key instead of throwing");
    process.env.OPENROUTESERVICE_API_KEY = "  env-key  ";
    assert.equal(readOrsKey(), "env-key", "the plain environment variable is still honoured");
  } finally {
    if (original === undefined) delete process.env.OPENROUTESERVICE_API_KEY;
    else process.env.OPENROUTESERVICE_API_KEY = original;
  }
});
