// CMT road-distance & fare engine tests (brief cases 1–12).
//
// Provider responses below are recorded-shape fixtures (the exact JSON
// shapes openrouteservice/OSRM return) fed through the real parsers — no
// distance is invented by the engine: every kilometre asserted here comes
// from the fixture's provider-reported metres, an administrator-verified
// fixture record, or a summed GPS trace. Live provider calls cannot run in
// CI sandboxes without egress/keys; the parsers + classification they feed
// are what is verified here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseOrsGeoJson as parseOrsApi, parseOsrmRoute as parseOsrmApi } from "../api/route.js";
import {
  buildRouteResult, classifyRouteFailure, findVerifiedRoute, isFresh, metresToKm,
  parseOrsGeoJson, parseOsrmRoute, profileForCategory, routeCacheKey, summariseGpsTrace,
  verifiedRouteResult,
} from "../src/lib/routeEngine.js";
import { PLACE_IDS, PRICING_CONFIG_DEFAULTS, PRICING_CONFIG_IDS, ROUTE_IDS, VERIFIED_PLACES } from "../src/lib/locationData.js";
import { activeFixedFare, buildPricingRuleDoc, quoteDelivery, quoteJourney } from "../src/lib/pricing.js";
import { normaliseRoute } from "../src/lib/maps.js";

const place = (id) => VERIFIED_PLACES.find((p) => p.id === id);
const pt = (id) => ({ lat: place(id).lat, lng: place(id).lng });
const CHAMA = pt(PLACE_IDS.chamaBoma);
const HOSPITAL = pt(PLACE_IDS.hospital);
const COUNCIL = pt(PLACE_IDS.council);
const MATUMBO = pt(PLACE_IDS.matumbo);
const LUNDAZI = pt(PLACE_IDS.lundazi);
const rule = (id) => buildPricingRuleDoc(PRICING_CONFIG_DEFAULTS[id]);
const money = (n) => +Number(n || 0).toFixed(2);

// A recorded-shape provider response for Chama Boma → District Hospital:
// 2,610 metres of road, 360 seconds, geometry in [lng, lat] order.
const ORS_FIXTURE = {
  type: "FeatureCollection",
  features: [{
    type: "Feature",
    properties: { summary: { distance: 2610, duration: 360 } },
    geometry: { type: "LineString", coordinates: [[CHAMA.lng, CHAMA.lat], [33.166, -11.221], [HOSPITAL.lng, HOSPITAL.lat]] },
  }],
};

test("metres convert to kilometres exactly (5,250 m = 5.25 km)", () => {
  assert.equal(metresToKm(5250), 5.25);
  const route = buildRouteResult({ distanceMetres: 5250, durationSeconds: 600, points: [CHAMA, HOSPITAL] });
  assert.equal(route.distanceKm, 5.25);
  assert.equal(route.displayDistanceKm, 5.25);
  assert.equal(route.durationMinutes, 10);
  assert.equal(route.distanceSource, "automatic");
});

test("1-3. Chama Boma local car, motorcycle and bicycle journeys price from the same road route at their own rates", () => {
  const route = parseOrsGeoJson(ORS_FIXTURE, "driving-car");
  assert.ok(route);
  assert.equal(route.distanceKm, 2.61);
  assert.equal(route.durationMinutes, 6);
  assert.deepEqual(route.points[0], CHAMA);

  const local = rule(PRICING_CONFIG_IDS.local);
  const car = quoteJourney({ from: CHAMA, to: HOSPITAL, route, category: "car", pricingRule: local });
  assert.equal(car.km, 2.61);
  assert.equal(car.breakdown.baseFare, 25);
  assert.equal(car.breakdown.distanceCharge, money(8 * 2.61));
  assert.equal(car.breakdown.timeCharge, money(1.5 * 6));
  assert.equal(car.amount, money(25 + 8 * 2.61 + 1.5 * 6)); // 54.88
  assert.ok(car.quoteExpiresAt > car.quotedAt);

  const moto = quoteJourney({ from: CHAMA, to: HOSPITAL, route, category: "moto", pricingRule: local });
  assert.equal(moto.km, 2.61);
  assert.ok(moto.amount < car.amount, `moto ${moto.amount} should undercut car ${car.amount}`);
  assert.equal(moto.breakdown.distanceCharge, money(moto.breakdown.perKm * 2.61));

  const bicycleRoute = parseOrsGeoJson(ORS_FIXTURE, profileForCategory("bicycle"));
  assert.equal(bicycleRoute.profile, "cycling-regular", "bicycles are routed as bicycles, not cars");
  const bicycle = quoteJourney({ from: CHAMA, to: HOSPITAL, route: bicycleRoute, category: "bicycle", pricingRule: local });
  assert.ok(bicycle.amount < moto.amount, `bicycle ${bicycle.amount} should undercut moto ${moto.amount}`);
  assert.equal(profileForCategory("car"), "driving-car");
  assert.equal(profileForCategory("moto"), "driving-car");
});

test("5-6. short and longer local routes bill their measured kilometres", () => {
  const local = rule(PRICING_CONFIG_IDS.local);
  const shortRoute = parseOrsApi({
    features: [{
      properties: { summary: { distance: 720, duration: 180 } },
      geometry: { type: "LineString", coordinates: [[CHAMA.lng, CHAMA.lat], [COUNCIL.lng, COUNCIL.lat]] },
    }],
  });
  const short = quoteJourney({ from: CHAMA, to: COUNCIL, route: shortRoute, category: "car", pricingRule: local });
  assert.equal(short.km, 0.72);
  assert.equal(short.amount, money(25 + 8 * 0.72 + 1.5 * 5)); // minimum 5 elapsed minutes in the quote

  const longRoute = parseOrsGeoJson({
    features: [{
      properties: { summary: { distance: 3900, duration: 540 } },
      geometry: { type: "LineString", coordinates: [[CHAMA.lng, CHAMA.lat], [33.166, -11.221], [HOSPITAL.lng, HOSPITAL.lat]] },
    }],
  });
  const longer = quoteJourney({ from: CHAMA, to: HOSPITAL, route: longRoute, category: "car", pricingRule: local });
  assert.equal(longer.km, 3.9);
  assert.equal(longer.amount, money(25 + 8 * 3.9 + 1.5 * 9));
  assert.ok(longer.amount > short.amount);
});

test("the fallback provider parses to the same engine shape (no straight-line substitution)", () => {
  const route = parseOsrmRoute({
    code: "Ok",
    routes: [{
      distance: 2610.4, duration: 362,
      geometry: { type: "LineString", coordinates: [[CHAMA.lng, CHAMA.lat], [HOSPITAL.lng, HOSPITAL.lat]] },
    }],
  });
  assert.ok(route);
  assert.equal(route.distanceKm, 2.6104);
  assert.equal(route.provider, "osrm");
  const apiRoute = parseOsrmApi({
    routes: [{ distance: 2610.4, duration: 362, geometry: { coordinates: [[CHAMA.lng, CHAMA.lat], [HOSPITAL.lng, HOSPITAL.lat]] } }],
  });
  assert.equal(apiRoute.distanceKm, 2.6104);
  // Even when a provider reports less than the pin-to-pin distance, the
  // engine bills the measured road distance — it never substitutes haversine.
  const quote = quoteJourney({ from: CHAMA, to: HOSPITAL, route: { distanceKm: 1, durationMinutes: 4, distanceSource: "automatic" }, category: "car", pricingRule: rule(PRICING_CONFIG_IDS.local) });
  assert.equal(quote.km, 1);
});

test("7. missing road data yields no route — and no invented distance", () => {
  assert.equal(parseOrsGeoJson({ type: "FeatureCollection", features: [] }), null);
  assert.equal(parseOrsGeoJson(null), null);
  assert.equal(parseOsrmRoute({ code: "NoRoute", routes: [] }), null);
  assert.equal(classifyRouteFailure({ status: 404, body: "Could not find a route", provider: "openrouteservice" }).code, "no_road_route");
  const unavailable = normaliseRoute({ routeUnavailable: true, error: "no road" });
  assert.equal(unavailable.distanceKm, null);
  assert.equal(quoteJourney({ from: CHAMA, to: HOSPITAL, route: unavailable, category: "car", pricingRule: rule(PRICING_CONFIG_IDS.local) }), null);
});

test("8. failed routing API: diagnostics classify the real reason and no fare is quoted", () => {
  assert.equal(classifyRouteFailure({ status: 401, body: "Invalid API key", provider: "openrouteservice" }).code, "provider_auth_failed");
  assert.equal(classifyRouteFailure({ status: 429, body: "Quota exceeded", provider: "openrouteservice" }).code, "quota_exceeded");
  assert.equal(classifyRouteFailure({ error: new Error("fetch failed: getaddrinfo ENOTFOUND"), provider: "osrm" }).code, "network_error");
  assert.equal(classifyRouteFailure({ error: Object.assign(new Error("The operation was aborted"), { name: "AbortError" }), provider: "osrm" }).code, "timeout");
  const failure = classifyRouteFailure({ status: 503, body: "OPENROUTESERVICE_API_KEY is not set", provider: "openrouteservice" });
  assert.equal(failure.code, "routing_not_configured");
  // An automatic route without a provider duration can never be quoted.
  assert.equal(quoteJourney({ from: CHAMA, to: HOSPITAL, route: { distanceKm: 4, durationMinutes: null, distanceSource: "automatic" }, category: "car", pricingRule: rule(PRICING_CONFIG_IDS.local) }), null);
});

test("9. verified fallback: only approved administrator distances are quoted, in either direction", () => {
  const approved = {
    id: ROUTE_IDS.matumbo, verificationStatus: "approved", distanceSource: "admin_verified",
    verifiedDistanceKm: 148.2, active: true,
    origin: { name: "Chama Boma Town Centre", ...CHAMA },
    destination: { name: "Matumbo", ...MATUMBO },
    originPlaceId: PLACE_IDS.chamaBoma, destinationPlaceId: PLACE_IDS.matumbo,
  };
  const pending = { ...approved, id: "pending-route", verificationStatus: "pending", verifiedDistanceKm: 999 };
  const suspended = { ...approved, id: "suspended-route", active: false };
  const rows = [pending, suspended, approved];

  assert.equal(findVerifiedRoute(rows, { origin: MATUMBO, destination: CHAMA, routeId: ROUTE_IDS.matumbo })?.id, ROUTE_IDS.matumbo);
  assert.equal(findVerifiedRoute(rows, { origin: CHAMA, destination: MATUMBO, originPlaceId: PLACE_IDS.chamaBoma, destinationPlaceId: PLACE_IDS.matumbo })?.id, ROUTE_IDS.matumbo);
  assert.equal(findVerifiedRoute([pending], { origin: CHAMA, destination: MATUMBO }), null, "pending distances are invisible to passengers");
  assert.equal(findVerifiedRoute([suspended], { origin: CHAMA, destination: MATUMBO }), null, "suspended routes are never used");

  const verified = verifiedRouteResult(approved);
  assert.equal(verified.distanceKm, 148.2);
  assert.equal(verified.distanceSource, "admin_verified");
  assert.equal(verified.durationMinutes, null, "no measured time was recorded — none is invented");
  assert.equal(verifiedRouteResult(pending), null);

  const quote = quoteJourney({ from: MATUMBO, to: CHAMA, route: verified, category: "car", pricingRule: rule(PRICING_CONFIG_IDS.matumbo) });
  assert.ok(quote);
  assert.equal(quote.km, 148.2);
  assert.equal(quote.distanceSource, "admin_verified");
  assert.equal(quote.breakdown.durationEstimated, true, "the estimated time is labelled as an estimate");
});

test("10-12. fixed inter-town fares are exact in both directions and bypass metered/demand/stop charges", () => {
  const fixedRows = [
    { routeId: ROUTE_IDS.matumbo, category: "car", amount: 400, active: true },
    { routeId: ROUTE_IDS.lundazi, category: "car", amount: 350, active: true },
  ];
  const cases = [
    [ROUTE_IDS.matumbo, CHAMA, MATUMBO, 400, 148.2, PRICING_CONFIG_IDS.matumbo],
    [ROUTE_IDS.matumbo, MATUMBO, CHAMA, 400, 148.2, PRICING_CONFIG_IDS.matumbo],
    [ROUTE_IDS.lundazi, CHAMA, LUNDAZI, 350, 121.6, PRICING_CONFIG_IDS.lundazi],
    [ROUTE_IDS.lundazi, LUNDAZI, CHAMA, 350, 121.6, PRICING_CONFIG_IDS.lundazi],
  ];
  for (const [routeId, from, to, expected, km, configId] of cases) {
    const fixedFare = activeFixedFare(fixedRows, routeId, "car");
    const verified = verifiedRouteResult({
      id: routeId, verificationStatus: "approved", distanceSource: "admin_verified", verifiedDistanceKm: km, active: true,
    });
    const quote = quoteJourney({ from, to, route: verified, category: "car", pricingRule: rule(configId), fixedFare });
    assert.equal(quote.amount, expected, `${routeId} fixed fare`);
    assert.equal(quote.fixedFareAmount, expected);
    assert.equal(quote.km, km);
    // The metered calculation would differ — proving the fixed fare bypasses it.
    const metered = quoteJourney({ from, to, route: verified, category: "car", pricingRule: rule(configId) });
    assert.notEqual(metered.amount, expected);

    const surged = quoteJourney({
      from, to, route: verified, category: "car", pricingRule: rule(configId), fixedFare,
      demandMultiplier: 2, additionalStops: 3,
    });
    assert.equal(surged.amount, expected, "demand/stops must never alter a fixed fare");
  }
  // Fixed fares are per vehicle category: no car fixed fare leaks into moto.
  assert.equal(activeFixedFare(fixedRows, ROUTE_IDS.matumbo, "moto"), null);
});

test("4. motorcycle parcel delivery prices separately from passenger rides, by vehicle and parcel", () => {
  const route = parseOrsGeoJson(ORS_FIXTURE, "driving-car");
  const deliveryRule = rule(PRICING_CONFIG_IDS.delivery);
  assert.equal(deliveryRule.delivery_moto.perKm, 4);
  assert.equal(deliveryRule.delivery_bicycle.perKm, 2.5);
  assert.equal(deliveryRule.config.deliveryCharges.weightFees.heavy, 30);

  const moto = quoteDelivery({ from: CHAMA, to: HOSPITAL, route, pricingRule: deliveryRule, vehicle: "moto", parcel: { weightCategory: "light", size: "medium" } });
  assert.ok(moto);
  assert.equal(moto.amount, money(12 + 4 * 2.61 + 0.8 * 6)); // 27.24
  assert.equal(moto.parcelCharges.total, 0);

  const bicycle = quoteDelivery({ from: CHAMA, to: HOSPITAL, route, pricingRule: deliveryRule, vehicle: "bicycle", parcel: { weightCategory: "light", size: "medium" } });
  assert.equal(bicycle.amount, money(8 + 2.5 * 2.61 + 0.5 * 6)); // 17.53
  assert.notEqual(bicycle.amount, moto.amount);

  // Passenger bicycle pricing for the same road is a different price set.
  const passengerBicycle = quoteJourney({ from: CHAMA, to: HOSPITAL, route, category: "bicycle", pricingRule: rule(PRICING_CONFIG_IDS.local) });
  assert.notEqual(bicycle.amount, passengerBicycle.amount);

  const loaded = quoteDelivery({
    from: CHAMA, to: HOSPITAL, route, pricingRule: deliveryRule, vehicle: "moto",
    parcel: { weightCategory: "heavy", size: "large", additionalStops: 1, remoteArea: true, specialHandling: true },
  });
  assert.equal(loaded.parcelCharges.weightFee, 30);
  assert.equal(loaded.parcelCharges.sizeFee, 25);
  assert.equal(loaded.parcelCharges.stopFees, 30);
  assert.equal(loaded.parcelCharges.remoteAreaSurcharge, 60);
  assert.equal(loaded.parcelCharges.specialHandlingFee, 40);
  assert.equal(loaded.parcelCharges.total, 185);
  assert.equal(loaded.amount, money(moto.amount + 185));

  // The delivery price is shown before confirmation and carries its expiry.
  assert.equal(moto.breakdown.parcelCharges.total, 0);
  assert.ok(moto.quoteExpiresAt > moto.quotedAt);
});

test("cached route keys are normalised per profile and expire sensibly", () => {
  const a = routeCacheKey({ lat: -11.21638881, lng: 33.15861731 }, HOSPITAL, "driving-car");
  const b = routeCacheKey({ lat: -11.21638884, lng: 33.15861734 }, HOSPITAL, "driving-car");
  assert.equal(a, b, "sub-metre pin jitter must hit the same cache entry");
  assert.notEqual(a, routeCacheKey(CHAMA, HOSPITAL, "cycling-regular"));
  assert.equal(isFresh(Date.now() - 1000), true);
  assert.equal(isFresh(Date.now() - 7 * 60 * 60 * 1000), false);
});

test("GPS trace sums actual travelled distance and ignores jitter/inaccurate fixes", () => {
  const trace = [
    { lat: CHAMA.lat, lng: CHAMA.lng, at: 1000, accuracy: 12 },
    { lat: CHAMA.lat - 0.01, lng: CHAMA.lng, at: 61000, accuracy: 15 },
    { lat: CHAMA.lat - 0.01, lng: CHAMA.lng, at: 90000, accuracy: 10 }, // stationary jitter
    { lat: CHAMA.lat - 0.02, lng: CHAMA.lng, at: 121000, accuracy: 18 },
    { lat: CHAMA.lat - 0.05, lng: CHAMA.lng, at: 150000, accuracy: 120 }, // too inaccurate: excluded
  ];
  const summary = summariseGpsTrace(trace);
  // Two 0.01° latitude legs ≈ 1.111949 km each.
  assert.ok(Math.abs(summary.actualDistanceKm - 2.223898) < 0.01, `actual was ${summary.actualDistanceKm}`);
  assert.equal(summary.pointCount, 4);
  assert.equal(summary.segmentCount, 2);
  assert.equal(summary.distanceSource, "gps_actual");
  assert.equal(summariseGpsTrace([]).actualDistanceKm, 0);
});

test("quote expiry and preserved breakdown are carried for booking storage", () => {
  const route = parseOrsGeoJson(ORS_FIXTURE);
  const quote = quoteJourney({ from: CHAMA, to: HOSPITAL, route, category: "moto", pricingRule: rule(PRICING_CONFIG_IDS.local), additionalStops: 1 });
  assert.equal(quote.quoteExpiresAt - quote.quotedAt, 15 * 60 * 1000);
  assert.equal(quote.breakdown.additionalStops, 1);
  assert.ok(quote.breakdown.extraCharges > 0, "the additional stop is charged in the breakdown");
  const withoutStops = quoteJourney({ from: CHAMA, to: HOSPITAL, route, category: "moto", pricingRule: rule(PRICING_CONFIG_IDS.local) });
  assert.equal(quote.amount, money(withoutStops.amount + quote.breakdown.extraCharges));
  assert.equal(quote.breakdown.total, quote.amount);
  assert.equal(quote.pricingRuleId, PRICING_CONFIG_IDS.local);
});
