import { test } from "node:test";
import assert from "node:assert/strict";
import { PLACE_IDS, PRICING_CONFIG_DEFAULTS, PRICING_CONFIG_IDS, ROUTE_IDS, VERIFIED_PLACES } from "../src/lib/locationData.js";
import { activeFixedFare, applyPromotion, buildPricingRuleDoc, configCategoryPrice, quoteJourney } from "../src/lib/pricing.js";
import { normaliseRoute, routeFromEndpoint } from "../src/lib/maps.js";

const place = (id) => VERIFIED_PLACES.find((p) => p.id === id);
const CHAMA = { lat: place(PLACE_IDS.chamaBoma).lat, lng: place(PLACE_IDS.chamaBoma).lng };
const HOSPITAL = { lat: place(PLACE_IDS.hospital).lat, lng: place(PLACE_IDS.hospital).lng };
const MATUMBO = { lat: place(PLACE_IDS.matumbo).lat, lng: place(PLACE_IDS.matumbo).lng };
const config = (id) => buildPricingRuleDoc(PRICING_CONFIG_DEFAULTS[id]);

test("four separate pricing configurations build category rate maps for server validation", () => {
  for (const id of Object.values(PRICING_CONFIG_IDS)) {
    const doc = config(id);
    assert.equal(doc.configId, id);
    for (const category of ["car", "moto", "bicycle", "delivery"]) {
      assert.ok(Number.isFinite(doc[category].baseFare));
      assert.ok(Number.isFinite(doc[category].minimumFare));
      assert.ok(Number.isFinite(doc[category].perKm));
      assert.ok(Number.isFinite(doc[category].waitingPerMinute));
      assert.ok(Number.isFinite(doc[category].cancellationFee));
      assert.ok(Number.isFinite(doc[category].commissionRate));
    }
    assert.equal(doc.promotions.active, false);
  }
  const local = config(PRICING_CONFIG_IDS.local);
  const matumbo = config(PRICING_CONFIG_IDS.matumbo);
  const lundazi = config(PRICING_CONFIG_IDS.lundazi);
  assert.notEqual(local.moto.perKm, local.car.perKm, "vehicle category rate must affect the quote");
  assert.notEqual(matumbo.configId, lundazi.configId, "each route has its own configuration");
  assert.equal(configCategoryPrice(matumbo, "car").minimumFare, matumbo.car.minimumFare);
});

test("no fare estimate is produced without a real calculated road route", () => {
  assert.equal(quoteJourney({ from: CHAMA, to: MATUMBO, route: null, category: "car", pricingRule: config(PRICING_CONFIG_IDS.matumbo) }), null);
  assert.equal(quoteJourney({ from: CHAMA, to: MATUMBO, route: { routeUnavailable: true, distanceKm: null, durationMinutes: null }, category: "car", pricingRule: config(PRICING_CONFIG_IDS.matumbo) }), null);
});

test("quotes follow metered rates, fixed route fares and promotional discounts", () => {
  const route = { distanceKm: 147.988, durationMinutes: 209.18 };
  const rule = config(PRICING_CONFIG_IDS.matumbo);
  const metered = quoteJourney({ from: CHAMA, to: MATUMBO, route, category: "car", pricingRule: rule });
  assert.equal(metered.km, 147.99);
  assert.equal(metered.mins, 209);
  assert.equal(metered.amount, +(25 + 8 * metered.km + 1.5 * metered.mins).toFixed(2));
  assert.equal(metered.commission, +(metered.amount * rule.car.commissionRate).toFixed(2));
  assert.equal(metered.pricingRuleId, PRICING_CONFIG_IDS.matumbo);

  const fixed = { routeId: ROUTE_IDS.matumbo, category: "car", amount: 180, active: true };
  const fixedQuote = quoteJourney({ from: CHAMA, to: MATUMBO, route, category: "car", pricingRule: rule, fixedFare: fixed });
  assert.equal(fixedQuote.amount, 180);
  assert.equal(fixedQuote.fixedFareAmount, 180);

  const promoRule = { ...rule, promotions: { active: true, type: "percent", value: 10, label: "Chama Week" } };
  const discounted = quoteJourney({ from: CHAMA, to: MATUMBO, route, category: "car", pricingRule: promoRule, fixedFare: fixed });
  assert.equal(discounted.discountAmount, 18);
  assert.equal(discounted.amount, 162);
  assert.equal(discounted.promotionLabel, "Chama Week");
  assert.equal(applyPromotion(100, { active: true, type: "fixed", value: 15 }), 15);
  assert.equal(activeFixedFare([fixed], ROUTE_IDS.matumbo, "moto"), null);
});

test("local and inter-town quotes use their separate configurations", () => {
  const route = { distanceKm: 3, durationMinutes: 8 };
  const local = quoteJourney({ from: CHAMA, to: HOSPITAL, route, category: "moto", pricingRule: config(PRICING_CONFIG_IDS.local) });
  const interTown = quoteJourney({ from: CHAMA, to: MATUMBO, route: { distanceKm: 148.2, durationMinutes: 210 }, category: "moto", pricingRule: config(PRICING_CONFIG_IDS.matumbo) });
  assert.equal(local.pricingRuleId, PRICING_CONFIG_IDS.local);
  assert.equal(interTown.pricingRuleId, PRICING_CONFIG_IDS.matumbo);
  assert.notEqual(local.amount, interTown.amount);
});

test("backend route responses are normalised without fabricating a distance", () => {
  const route = normaliseRoute({
    points: [{ lat: -11.2, lng: 33.1 }, { lat: -11.3, lng: 33.2 }],
    distanceKm: 14.5, durationMinutes: 22.3, source: "CMT road route", provider: "openrouteservice",
  });
  assert.equal(route.distanceKm, 14.5);
  assert.equal(route.durationMinutes, 22.3);
  assert.equal(route.provider, "openrouteservice");
  assert.equal(route.points.length, 2);

  const unavailable = normaliseRoute({ routeUnavailable: true, error: "no road" });
  assert.equal(unavailable.routeUnavailable, true);
  assert.equal(unavailable.distanceKm, null);
  assert.equal(unavailable.durationMinutes, null);
  assert.equal(unavailable.points.length, 0);
});

test("the secure routing endpoint receives coordinates and a token, and returns a real road route", async () => {
  const originalFetch = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (url, options) => {
    captured = { url, options };
    return {
      ok: true,
      json: async () => ({
        points: [{ lat: CHAMA.lat, lng: CHAMA.lng }, { lat: MATUMBO.lat, lng: MATUMBO.lng }],
        distanceKm: 147.988, durationMinutes: 209.17,
        source: "CMT road route", provider: "openrouteservice", alternatives: [],
      }),
    };
  };
  try {
    const result = await routeFromEndpoint(CHAMA, MATUMBO, "test-token");
    assert.equal(captured.url, "/api/route");
    assert.equal(captured.options.method, "POST");
    assert.equal(captured.options.headers.Authorization, "Bearer test-token");
    const body = JSON.parse(captured.options.body);
    assert.equal(body.origin.lat, CHAMA.lat);
    assert.equal(body.destination.lng, MATUMBO.lng);
    assert.equal(body.profile, "driving-car");
    assert.equal(result.distanceKm, 147.988);
    assert.equal(result.durationMinutes, 209.17);
    assert.equal(result.provider, "openrouteservice");
    assert.equal(result.points.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
