// Road-route recovery tests.
//
// The reported failure was not "the provider is down" but "the app gives up
// too early and says nothing useful": a server answer of "unavailable" was
// treated as success, so the next route source was never tried, and the last
// resort depended on CMT's own infrastructure being correctly deployed.
// These tests pin down the behaviour that fixes it:
//   * every source is tried, in order, when the previous one cannot route,
//   * a device-level key-free provider still returns a MEASURED road route,
//   * when nothing can route, the result carries no distance, the full
//     diagnostic, and copy that names what the person can do next.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  classifyRouteFailure, osrmRouteUrl, parseOsrmRoute, routeUnavailableMessage, summariseRouteFailures,
} from "../src/lib/routeEngine.js";

const CHAMA = { lat: -11.2163888, lng: 33.1586173 };
const HOSPITAL = { lat: -11.2270129, lng: 33.1746802 };

function mockBrowser({ online = true } = {}) {
  const storage = new Map();
  const originals = {
    navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
    localStorage: Object.getOwnPropertyDescriptor(globalThis, "localStorage"),
  };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: online } });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
      clear: () => storage.clear(),
    },
  });
  return {
    restore() {
      for (const [name, descriptor] of Object.entries(originals)) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
      }
    },
  };
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const OSRM_FIXTURE = {
  code: "Ok",
  routes: [{
    distance: 2610,
    duration: 360,
    geometry: { type: "LineString", coordinates: [[CHAMA.lng, CHAMA.lat], [33.166, -11.221], [HOSPITAL.lng, HOSPITAL.lat]] },
  }],
};

test("the key-free provider URL is a real OSRM request (lng,lat order, profile, GeoJSON)", () => {
  const url = osrmRouteUrl(CHAMA, HOSPITAL, "driving-car");
  assert.match(url, /^https:\/\/router\.project-osrm\.org\/route\/v1\/driving\//);
  assert.match(url, new RegExp(`${CHAMA.lng},${CHAMA.lat};${HOSPITAL.lng},${HOSPITAL.lat}`));
  assert.match(url, /overview=simplified/);
  assert.match(url, /geometries=geojson/);
  assert.match(osrmRouteUrl(CHAMA, HOSPITAL, "cycling-regular"), /\/route\/v1\/cycling\//);
  assert.match(osrmRouteUrl(CHAMA, HOSPITAL, "foot-walking"), /\/route\/v1\/foot\//);
});

test("a provider that cannot reach the pins is reported as 'no road', not as an outage", () => {
  // openrouteservice 2010/2011: "Could not find routable point within a radius"
  assert.equal(classifyRouteFailure({ status: 404, body: '{"error":{"code":2010,"message":"Could not find routable point within a radius of 350.0 meters"}}' }).code, "no_road_route");
  // OSRM: NoRoute / NoSegment
  assert.equal(classifyRouteFailure({ status: 200, body: "NoRoute" }).code, "no_road_route");
  assert.equal(classifyRouteFailure({ status: 200, body: "NoSegment" }).code, "no_road_route");
  // A genuine service problem stays a service problem.
  assert.equal(classifyRouteFailure({ status: 429, body: "Too Many Requests" }).code, "quota_exceeded");
  assert.equal(classifyRouteFailure({ error: Object.assign(new Error("Failed to parse URL"), { name: "TypeError" }) }).code, "network_error");
});

test("failed attempts are summarised with every provider, not just the last one", () => {
  const failure = summariseRouteFailures([
    { code: "auth_failed", provider: "cmt_routing_endpoint", status: 401 },
    { code: "network_error", provider: "cmt_routing_callable", status: null, detail: "internal" },
    { code: "no_road_route", provider: "osrm_public", status: 200 },
  ]);
  assert.equal(failure.code, "no_road_route", "the closest-to-the-network attempt decides the code");
  assert.equal(failure.attempts.length, 3);
  assert.match(failure.detail, /cmt_routing_endpoint: auth_failed \(401\)/);
  assert.match(failure.detail, /osrm_public: no_road_route/);
  assert.equal(failure.retryable, false, "a pin that cannot reach a road is not a retryable outage");
});

test("the unavailable copy names the next action and never estimates", () => {
  const noRoad = routeUnavailableMessage({ code: "no_road_route", attempts: [{ code: "no_road_route" }] });
  assert.match(noRoad, /move the destination pin/i);
  assert.match(noRoad, /never estimates road distances or journey times/i);

  const offline = routeUnavailableMessage({ code: "offline" });
  assert.match(offline, /offline/i);

  const notConfigured = routeUnavailableMessage({ code: "provider_error", attempts: [{ code: "routing_not_configured" }] });
  assert.match(notConfigured, /contact cmt support/i, "a deployment that cannot route tells people who can fix it");

  const timedOut = routeUnavailableMessage({ code: "timeout" });
  assert.match(timedOut, /did not answer in time/i);

  for (const failure of [{ code: noRoad }, { code: offline }, { code: notConfigured }, { code: timedOut }]) {
    assert.doesNotMatch(routeUnavailableMessage(failure), /check your (connection|internet|wifi)|no connection/i,
      "customer copy never blames the customer's connection");
  }
});

test("the chain falls through when a source answers 'unavailable' instead of throwing", async () => {
  const maps = await import("../src/lib/maps.js");
  const calls = [];
  const { route, failures } = await maps.runRouteAttempts([
    {
      provider: "cmt_routing_endpoint",
      load: async () => { calls.push("endpoint"); return { routeUnavailable: true, failure: { code: "routing_not_configured", provider: "cmt_routing_endpoint" } }; },
    },
    {
      provider: "cmt_routing_callable",
      load: async () => { calls.push("callable"); throw Object.assign(new Error("not deployed"), { failureCode: "provider_error" }); },
    },
    {
      provider: "osrm_public",
      load: async () => { calls.push("direct"); return parseOsrmRoute(OSRM_FIXTURE, "driving-car"); },
    },
  ]);
  assert.deepEqual(calls, ["endpoint", "callable", "direct"], "every source is tried after an unusable answer");
  assert.equal(route.distanceKm, 2.61);
  assert.equal(route.provider, "osrm");
  assert.equal(failures.length, 2, "both earlier failures are kept for the admin log");
});

test("a working device-side provider still delivers a measured route when CMT's servers cannot", async () => {
  const env = mockBrowser();
  const realFetch = globalThis.fetch;
  try {
    const maps = await import("../src/lib/maps.js");
    // A pin pair this test owns, so the module-level route cache cannot serve it.
    const origin = { lat: -11.2181, lng: 33.1601 };
    const destination = { lat: -11.2255, lng: 33.1722 };
    let directCalls = 0;
    globalThis.fetch = async (url) => {
      const target = String(url);
      if (target.includes("router.project-osrm.org")) {
        directCalls += 1;
        return json(200, OSRM_FIXTURE);
      }
      if (target.includes("cloudfunctions.net")) return json(500, { error: { message: "not deployed" } });
      throw new TypeError("Failed to parse URL from /api/route");
    };

    const route = await maps.calculateRoute(origin, destination, { profile: "driving-car" });
    assert.equal(route.routeUnavailable, undefined);
    assert.equal(route.distanceKm, 2.61, "the provider's measured metres are used verbatim");
    assert.equal(route.durationMinutes, 6);
    assert.equal(route.distanceSource, "automatic");
    assert.equal(route.provider, "osrm");
    assert.equal(directCalls, 1);
  } finally {
    globalThis.fetch = realFetch;
    env.restore();
  }
});

test("when nothing can route, the answer carries no distance and says why", async () => {
  const env = mockBrowser();
  const realFetch = globalThis.fetch;
  try {
    const maps = await import("../src/lib/maps.js");
    const origin = { lat: -11.3001, lng: 33.3001 };
    const destination = { lat: -11.3102, lng: 33.3102 };
    globalThis.fetch = async (url) => {
      const target = String(url);
      if (target.includes("router.project-osrm.org")) return json(200, { code: "NoRoute", message: "Impossible route between points" });
      if (target.includes("cloudfunctions.net")) return json(500, { error: { message: "unavailable" } });
      throw new TypeError("Failed to parse URL from /api/route");
    };

    const route = await maps.calculateRoute(origin, destination, { profile: "driving-car" });
    assert.equal(route.routeUnavailable, true);
    assert.equal(route.distanceKm, null, "no distance is invented");
    assert.equal(route.durationMinutes, null, "no journey time is invented");
    assert.equal(route.distanceSource, "unavailable");
    assert.equal(route.failure.code, "no_road_route");
    assert.ok(route.failure.attempts.length >= 3, "every attempt is reported");
    assert.match(route.error, /move the destination pin/i);
    assert.match(route.error, /never estimates road distances or journey times/i);
  } finally {
    globalThis.fetch = realFetch;
    env.restore();
  }
});
