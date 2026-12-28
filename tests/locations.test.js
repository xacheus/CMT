import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PLACE_IDS, PRICING_CONFIG_IDS, ROUTE_IDS, VERIFIED_ALIASES, VERIFIED_AREA,
  VERIFIED_LANDMARKS, VERIFIED_PLACES, VERIFIED_ROUTES,
} from "../src/lib/locationData.js";
import { classifyJourney, searchDirectory } from "../src/lib/locations.js";

const directory = {
  areas: [VERIFIED_AREA],
  places: VERIFIED_PLACES,
  landmarks: VERIFIED_LANDMARKS,
  placeAliases: VERIFIED_ALIASES,
  routes: VERIFIED_ROUTES,
  routeStatus: VERIFIED_ROUTES.map((r) => ({ id: r.id, routeId: r.id, active: true, status: "active" })),
  fixedFares: [],
  pricingConfigs: {},
};
const place = (id) => VERIFIED_PLACES.find((p) => p.id === id);
const point = (p) => ({ lat: p.lat, lng: p.lng });
const CHAMA = point(place(PLACE_IDS.chamaBoma));
const MATUMBO = point(place(PLACE_IDS.matumbo));
const LUNDAZI = point(place(PLACE_IDS.lundazi));
const MAKENI = point(place(PLACE_IDS.makeni));
const KALINKU = point(place(PLACE_IDS.kalinku));

test("the operating area is Chama Boma Town Centre, not the district's 24 wards", () => {
  assert.equal(VERIFIED_AREA.name, "Chama Boma Town Centre");
  assert.equal(VERIFIED_AREA.scope, "town_centre");
  assert.equal(VERIFIED_AREA.district, "Chama District");
  assert.equal(VERIFIED_AREA.radiusKm, 4);
  assert.equal(VERIFIED_PLACES.filter((p) => p.scope === "local").length, 4);
  assert.equal(VERIFIED_LANDMARKS.every((l) => l.placeId !== PLACE_IDS.matumbo && l.placeId !== PLACE_IDS.lundazi), true);
});

test("every verified place has a name, category, coordinates, active status and source", () => {
  for (const p of VERIFIED_PLACES) {
    assert.ok(p.name && p.category && Number.isFinite(p.lat) && Number.isFinite(p.lng));
    assert.equal(p.active, true);
    assert.equal(p.verificationStatus, "verified");
    assert.ok(p.source && p.source.length > 10, `${p.name} needs a source`);
  }
  // Separate inter-town destinations, never Chama Boma neighbourhoods.
  for (const id of [PLACE_IDS.matumbo, PLACE_IDS.lundazi]) {
    const p = place(id);
    assert.equal(p.scope, "inter_town");
    assert.equal(p.areaId, null);
  }
});

test("the four inter-town routes are bidirectional and carry no invented distance or time", () => {
  assert.deepEqual(VERIFIED_ROUTES.map((r) => r.id), [ROUTE_IDS.matumbo, ROUTE_IDS.lundazi, ROUTE_IDS.makeni, ROUTE_IDS.kalinku]);
  for (const r of VERIFIED_ROUTES) {
    assert.equal(r.bidirectional, true);
    assert.equal(r.distanceKm, null);
    assert.equal(r.durationMinutes, null);
    assert.equal(r.routeSource, null);
  }
});

test("directory search splits Chama Boma landmarks from Matumbo and Lundazi and matches aliases", () => {
  const council = searchDirectory("council", directory);
  assert.equal(council.local.length, 1);
  assert.equal(council.local[0].id, PLACE_IDS.council);
  assert.equal(council.interTown.length, 0);
  const hospital = searchDirectory("Chama Hospital", directory);
  assert.ok(hospital.local.some((p) => p.id === PLACE_IDS.hospital));
  const matumbo = searchDirectory("Matumbo", directory);
  assert.equal(matumbo.local.length, 0);
  assert.equal(matumbo.interTown[0].id, PLACE_IDS.matumbo);
  const lundazi = searchDirectory("Lundazi", directory);
  assert.equal(lundazi.local.length, 0);
  assert.equal(lundazi.interTown[0].id, PLACE_IDS.lundazi);
});

test("local Chama Boma journeys in any direction use local pricing", () => {
  const a = CHAMA, b = point(place(PLACE_IDS.hospital));
  for (const [from, to] of [[a, b], [b, a]]) {
    const j = classifyJourney(from, to, directory);
    assert.equal(j.kind, "local");
    assert.equal(j.pricingConfigId, PRICING_CONFIG_IDS.local);
    assert.equal(j.routeId, null);
  }
});

test("all four inter-town directions resolve to the correct route and pricing config", () => {
  const cases = [
    [CHAMA, MATUMBO, ROUTE_IDS.matumbo, "chama_to_matumbo", PRICING_CONFIG_IDS.matumbo],
    [MATUMBO, CHAMA, ROUTE_IDS.matumbo, "matumbo_to_chama", PRICING_CONFIG_IDS.matumbo],
    [CHAMA, LUNDAZI, ROUTE_IDS.lundazi, "chama_to_lundazi", PRICING_CONFIG_IDS.lundazi],
    [LUNDAZI, CHAMA, ROUTE_IDS.lundazi, "lundazi_to_chama", PRICING_CONFIG_IDS.lundazi],
    [CHAMA, MAKENI, ROUTE_IDS.makeni, "chama_to_makeni", PRICING_CONFIG_IDS.makeni],
    [MAKENI, CHAMA, ROUTE_IDS.makeni, "makeni_to_chama", PRICING_CONFIG_IDS.makeni],
    [CHAMA, KALINKU, ROUTE_IDS.kalinku, "chama_to_kalinku", PRICING_CONFIG_IDS.kalinku],
    [KALINKU, CHAMA, ROUTE_IDS.kalinku, "kalinku_to_chama", PRICING_CONFIG_IDS.kalinku],
  ];
  for (const [from, to, routeId, direction, pricingConfigId] of cases) {
    const j = classifyJourney(from, to, directory);
    assert.equal(j.kind, "inter_town", `${direction} should be an inter-town journey`);
    assert.equal(j.routeId, routeId);
    assert.equal(j.direction, direction);
    assert.equal(j.pricingConfigId, pricingConfigId);
    assert.equal(j.suspended, false);
  }
});

test("suspended routes and unsupported journeys are clearly rejected", () => {
  const suspended = {
    ...directory,
    routeStatus: [{ id: ROUTE_IDS.lundazi, routeId: ROUTE_IDS.lundazi, active: false, status: "suspended", reason: "Flooding on the road" }],
  };
  const j = classifyJourney(CHAMA, LUNDAZI, suspended);
  assert.equal(j.kind, "inter_town");
  assert.equal(j.suspended, true);
  assert.equal(j.suspensionReason, "Flooding on the road");
  const cross = classifyJourney(MATUMBO, LUNDAZI, directory);
  assert.equal(cross.kind, "unsupported");
  assert.match(cross.reason, /Matumbo.*Lundazi/);
  const far = classifyJourney(CHAMA, { lat: -15.4, lng: 28.3 }, directory);
  assert.equal(far.kind, "unsupported");
});
