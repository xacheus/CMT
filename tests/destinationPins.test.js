import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PLACE_IDS, PRICING_CONFIG_IDS, ROUTE_IDS, VERIFIED_ALIASES, VERIFIED_AREA, VERIFIED_LANDMARKS,
  VERIFIED_PLACES, VERIFIED_ROUTES,
} from "../src/lib/locationData.js";
import { classifyJourney, searchDirectory, withVerifiedBaselinePlaces } from "../src/lib/locations.js";
import { activeFixedFare, approvedFixedFare, quoteJourney } from "../src/lib/pricing.js";
import { PRICING_CONFIG_DEFAULTS } from "../src/lib/locationData.js";

const directory = {
  areas: [VERIFIED_AREA], places: VERIFIED_PLACES, landmarks: VERIFIED_LANDMARKS,
  placeAliases: VERIFIED_ALIASES, routes: VERIFIED_ROUTES,
  routeStatus: VERIFIED_ROUTES.map((r) => ({ id: r.id, routeId: r.id, active: true, status: "active" })),
  fixedFares: [
    { routeId: ROUTE_IDS.matumbo, category: "car", amount: 400, active: true },
    { routeId: ROUTE_IDS.matumbo, category: "moto", amount: 400, active: true },
    { routeId: ROUTE_IDS.lundazi, category: "car", amount: 350, active: true },
    { routeId: ROUTE_IDS.lundazi, category: "moto", amount: 350, active: true },
  ],
  pricingConfigs: {},
};
const place = (id) => VERIFIED_PLACES.find((p) => p.id === id);
const point = (id) => ({ lat: place(id).lat, lng: place(id).lng });
const CHAMA = point(PLACE_IDS.chamaBoma), MATUMBO = point(PLACE_IDS.matumbo), LUNDAZI = point(PLACE_IDS.lundazi);

test("Matumbo is the town area on the Great North Road, not the health centre or gazetteer village pin", () => {
  const matumbo = place(PLACE_IDS.matumbo);
  assert.equal(matumbo.name, "Matumbo Town — Great North Road");
  assert.equal(matumbo.scope, "inter_town");
  // OSM node 309726252 is a vertex of the T2 Great North Road through the town.
  assert.equal(matumbo.lat, -10.9561586);
  assert.equal(matumbo.lng, 32.0340567);
  assert.match(matumbo.source, /309726252/);
  assert.ok(matumbo.localNames.includes("Matumbo Town"));
  // Deliberately different from the rural health centre and the old village pin.
  assert.notEqual(matumbo.lat, -10.9632510);
  assert.notEqual(matumbo.lat, -10.9606913);
  assert.equal(matumbo.pinConfirmedByOwner, false, "the owner still confirms the exact booth-level pin");
  assert.match(matumbo.ownerConfirmationNote, /Aaron Silomba/);
});

test("Lundazi is the main bus station, not an arbitrary point in the town", () => {
  const lundazi = place(PLACE_IDS.lundazi);
  assert.equal(lundazi.name, "Lundazi Town — Main Bus Station");
  assert.equal(lundazi.lat, -12.2977454);
  assert.equal(lundazi.lng, 33.1693540);
  assert.match(lundazi.source, /6026621602/);
  assert.ok(lundazi.localNames.includes("Lundazi Bus Station"));
});

test("both inter-town routes point at the approved destinations", () => {
  const matumboRoute = VERIFIED_ROUTES.find((r) => r.id === ROUTE_IDS.matumbo);
  const lundaziRoute = VERIFIED_ROUTES.find((r) => r.id === ROUTE_IDS.lundazi);
  assert.deepEqual(matumboRoute.destination, { name: "Matumbo Town — Great North Road", lat: MATUMBO.lat, lng: MATUMBO.lng });
  assert.deepEqual(lundaziRoute.destination, { name: "Lundazi Town — Main Bus Station", lat: LUNDAZI.lat, lng: LUNDAZI.lng });
});

test("the destination names are searchable, with local aliases", () => {
  for (const query of ["Matumbo", "Matumbo Town", "Great North Road", "Lundazi", "bus station"]) {
    const result = searchDirectory(query, directory);
    assert.equal(result.local.length, 0, `${query} must not appear as a Chama Boma local place`);
    assert.ok(result.interTown.length >= 1, `${query} must find an inter-town destination`);
  }
});

test("the fixed K400 and K350 fares apply in both directions and are never doubled", () => {
  const cases = [
    [CHAMA, MATUMBO, ROUTE_IDS.matumbo, "chama_to_matumbo", 400],
    [MATUMBO, CHAMA, ROUTE_IDS.matumbo, "matumbo_to_chama", 400],
    [CHAMA, LUNDAZI, ROUTE_IDS.lundazi, "chama_to_lundazi", 350],
    [LUNDAZI, CHAMA, ROUTE_IDS.lundazi, "lundazi_to_chama", 350],
  ];
  for (const [from, to, routeId, direction, amount] of cases) {
    const journey = classifyJourney(from, to, directory);
    assert.equal(journey.kind, "inter_town");
    assert.equal(journey.routeId, routeId);
    assert.equal(journey.direction, direction);
    const fixed = activeFixedFare(directory.fixedFares, routeId, "car");
    assert.equal(fixed.amount, amount);
    const rule = PRICING_CONFIG_DEFAULTS[journey.pricingConfigId];
    // A real measured road distance for the route (as a provider would return).
    const route = { distanceKm: routeId === ROUTE_IDS.matumbo ? 147.53 : 148.68, durationMinutes: routeId === ROUTE_IDS.matumbo ? 192 : 211, distanceSource: "automatic" };
    const quote = quoteJourney({ from, to, route, category: "car", pricingRule: rule, fixedFare: fixed });
    assert.equal(quote.amount, amount, `${direction} must stay K${amount}, not the metered or doubled fare`);
    // A motorcycle on the same route carries the same published fare.
    const motoFixed = activeFixedFare(directory.fixedFares, routeId, "moto");
    assert.equal(motoFixed.amount, amount);
    assert.equal(quoteJourney({ from, to, route, category: "moto", pricingRule: PRICING_CONFIG_DEFAULTS[journey.pricingConfigId], fixedFare: motoFixed }).amount, amount);
  }
});

test("an un-seeded or stale deployment still shows the approved destinations", () => {
  // What production held before this update: generic names and the old pins.
  const stored = [
    { id: PLACE_IDS.matumbo, name: "Matumbo", lat: -10.9606913, lng: 32.0315, scope: "inter_town", active: true, pinConfirmedByOwner: false },
    { id: PLACE_IDS.lundazi, name: "Lundazi", lat: -12.3, lng: 33.17, scope: "inter_town", active: true },
  ];
  const corrected = withVerifiedBaselinePlaces(stored);
  const matumbo = corrected.find((p) => p.id === PLACE_IDS.matumbo);
  const lundazi = corrected.find((p) => p.id === PLACE_IDS.lundazi);
  assert.equal(matumbo.name, "Matumbo Town — Great North Road");
  assert.equal(matumbo.lat, -10.9561586);
  assert.equal(lundazi.name, "Lundazi Town — Main Bus Station");
  assert.equal(lundazi.lng, 33.1693540);

  // An admin-confirmed pin is authoritative and is never overwritten.
  const confirmed = withVerifiedBaselinePlaces([
    { id: PLACE_IDS.matumbo, name: "Matumbo Town — Great North Road", lat: -10.9559, lng: 32.0342, pinConfirmedByOwner: true, scope: "inter_town" },
  ]);
  assert.equal(confirmed[0].lat, -10.9559);
});

test("the published fare applies even when the fare rows were never seeded", () => {
  // No stored rows at all: baseline fare, not metered.
  assert.equal(approvedFixedFare([], ROUTE_IDS.matumbo, "car").amount, 400);
  assert.equal(approvedFixedFare([], ROUTE_IDS.lundazi, "car").amount, 350);
  assert.equal(approvedFixedFare([], ROUTE_IDS.lundazi, "moto").amount, 350);
  // An edited active row wins.
  assert.equal(approvedFixedFare([{ routeId: ROUTE_IDS.lundazi, category: "car", amount: 420, active: true }], ROUTE_IDS.lundazi, "car").amount, 420);
  // An explicitly inactive row means the administrator chose metered pricing.
  assert.equal(approvedFixedFare([{ routeId: ROUTE_IDS.lundazi, category: "car", amount: 350, active: false }], ROUTE_IDS.lundazi, "car"), null);
  // No fixed fare is invented for a route that has none.
  assert.equal(approvedFixedFare([], ROUTE_IDS.kalinku, "car"), null);
});
