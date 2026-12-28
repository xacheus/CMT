#!/usr/bin/env node
/**
 * Live road-distance probe for a CMT deployment.
 *
 * Calculates REAL road routes for the verified Chama test pairs through the
 * same provider chain the app uses (openrouteservice when a key is present,
 * then the OSRM fallback) and prints the measured metres/kilometres/minutes
 * plus the fare-engine breakdown for each. Nothing is invented: a pair the
 * providers cannot route is reported as unavailable with the classified
 * reason, exactly as the app would log it.
 *
 * Usage:
 *   OPENROUTESERVICE_API_KEY=... node scripts/probe-routing.mjs
 *   OSRM_BASE_URL=https://router.project-osrm.org node scripts/probe-routing.mjs
 *
 * Exit code 0 when every pair routes, 1 when any pair fails.
 */
import { CHAMA_TOWN } from "../src/lib/geo.js";
import { parseOrsGeoJson, parseOsrmRoute, classifyRouteFailure } from "../api/route.js";
import { buildPricingRuleDoc, quoteJourney, quoteDelivery } from "../src/lib/pricing.js";
import { PRICING_CONFIG_DEFAULTS, PRICING_CONFIG_IDS, VERIFIED_PLACES, PLACE_IDS } from "../src/lib/locationData.js";

const place = (id) => VERIFIED_PLACES.find((p) => p.id === id);
const pt = (id) => ({ lat: place(id).lat, lng: place(id).lng });

const PAIRS = [
  ["Chama Boma -> District Hospital (local car)", CHAMA_TOWN, pt(PLACE_IDS.hospital), "driving-car"],
  ["Chama Boma -> Town Council (short local)", CHAMA_TOWN, pt(PLACE_IDS.council), "driving-car"],
  ["Chama Boma -> District Hospital (bicycle)", CHAMA_TOWN, pt(PLACE_IDS.hospital), "cycling-regular"],
  ["Chama Boma -> Matumbo (inter-town)", CHAMA_TOWN, pt(PLACE_IDS.matumbo), "driving-car"],
  ["Matumbo -> Chama Boma (inter-town reverse)", pt(PLACE_IDS.matumbo), CHAMA_TOWN, "driving-car"],
  ["Chama Boma -> Lundazi (inter-town)", CHAMA_TOWN, pt(PLACE_IDS.lundazi), "driving-car"],
  ["Lundazi -> Chama Boma (inter-town reverse)", pt(PLACE_IDS.lundazi), CHAMA_TOWN, "driving-car"],
];

const apiKey = (process.env.OPENROUTESERVICE_API_KEY || "").trim();
const osrmBase = (process.env.OSRM_BASE_URL || "https://router.project-osrm.org").replace(/\/$/, "");
const OSRM_PROFILE = { "driving-car": "driving", "cycling-regular": "cycling" };

async function tryOrs(from, to, profile) {
  const response = await fetch(`https://api.openrouteservice.org/v2/directions/${profile}/geojson`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: apiKey },
    body: JSON.stringify({
      coordinates: [[from.lng, from.lat], [to.lng, to.lat]],
      instructions: "false",
      geometry_simplify: true,
    }),
  });
  if (!response.ok) return { failure: classifyRouteFailure({ status: response.status, body: await response.text().catch(() => ""), provider: "openrouteservice" }) };
  const route = parseOrsGeoJson(await response.json(), profile);
  return route ? { route } : { failure: classifyRouteFailure({ status: 200, body: "empty provider response", provider: "openrouteservice" }) };
}

async function tryOsrm(from, to, profile) {
  const osrmProfile = OSRM_PROFILE[profile] || "driving";
  const url = `${osrmBase}/route/v1/${osrmProfile}/${from.lng},${from.lat};${to.lng},${to.lat}?overview=simplified&geometries=geojson`;
  const response = await fetch(url, { headers: { Accept: "application/json" } });
  if (!response.ok) return { failure: classifyRouteFailure({ status: response.status, body: await response.text().catch(() => ""), provider: "osrm" }) };
  const route = parseOsrmRoute(await response.json(), profile);
  return route ? { route } : { failure: classifyRouteFailure({ status: 200, body: "no route in provider response", provider: "osrm" }) };
}

let failures = 0;
for (const [label, from, to, profile] of PAIRS) {
  const attempts = [];
  let route = null;
  if (apiKey) {
    const result = await tryOrs(from, to, profile).catch((error) => ({ failure: classifyRouteFailure({ error, provider: "openrouteservice" }) }));
    if (result.route) route = result.route; else attempts.push(result.failure);
  } else {
    attempts.push(classifyRouteFailure({ provider: "openrouteservice", body: "OPENROUTESERVICE_API_KEY is not set" }));
  }
  if (!route) {
    const result = await tryOsrm(from, to, profile).catch((error) => ({ failure: classifyRouteFailure({ error, provider: "osrm" }) }));
    if (result.route) route = result.route; else attempts.push(result.failure);
  }
  if (!route) {
    failures += 1;
    console.log(`UNAVAILABLE  ${label}\n  attempts: ${attempts.map((a) => `${a.provider}/${a.code}${a.status ? ` (${a.status})` : ""}`).join("; ")}`);
    continue;
  }
  const localRule = buildPricingRuleDoc(PRICING_CONFIG_DEFAULTS[PRICING_CONFIG_IDS.local]);
  const deliveryRule = buildPricingRuleDoc(PRICING_CONFIG_DEFAULTS[PRICING_CONFIG_IDS.delivery]);
  const car = quoteJourney({ from, to, route, category: "car", pricingRule: localRule });
  const delivery = quoteDelivery({ from, to, route, pricingRule: deliveryRule, vehicle: "moto", parcel: {} });
  console.log([
    `OK           ${label}`,
    `  provider=${route.provider} profile=${route.profile} distance=${route.distanceMetres} m (${route.displayDistanceKm} km) duration=${route.durationMinutes} min points=${route.points.length}`,
    car ? `  car fare:    base ${car.breakdown.baseFare} + distance ${car.breakdown.distanceCharge} + time ${car.breakdown.timeCharge} = K${car.amount}` : "  car fare:    (no quote)",
    delivery ? `  moto delivery: base ${delivery.breakdown.baseFare} + distance ${delivery.breakdown.distanceCharge} + time ${delivery.breakdown.timeCharge} + parcel ${delivery.parcelCharges.total} = K${delivery.amount}` : "  moto delivery: (no quote)",
  ].join("\n"));
}
process.exitCode = failures ? 1 : 0;
