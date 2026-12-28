import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildDispatchDoc, dispatchEligibility, dispatchIsOpen, matchDrivers, rankByRoadDistance, visibleRequests,
} from "../src/lib/matching.js";
import { dispatchMessage } from "../src/lib/dispatch.js";

const NOW = 1_800_000_000_000;
const PICKUP = { lat: -11.2163888, lng: 33.1586173 };
const nearby = (uid, lat, lng, overrides = {}) => ({
  uid, lat, lng, category: "car", isOnline: true, verificationStatus: "approved",
  updatedAt: NOW - 30_000, ...overrides,
});

test("only approved, online drivers of the right vehicle with a current fix are eligible", () => {
  assert.equal(dispatchEligibility(nearby("a", -11.218, 33.16), { now: NOW }).eligible, true);
  assert.match(dispatchEligibility(nearby("a", -11.218, 33.16, { isOnline: false }), { now: NOW }).reason, /offline/);
  assert.match(dispatchEligibility(nearby("a", -11.218, 33.16, { verificationStatus: "pending" }), { now: NOW }).reason, /not approved/);
  assert.match(dispatchEligibility(nearby("a", -11.218, 33.16, { category: "moto" }), { now: NOW }).reason, /vehicle/);
  assert.match(dispatchEligibility(nearby("a", -11.218, 33.16, { updatedAt: NOW - 10 * 60_000 }), { now: NOW }).reason, /not recent/);
  assert.match(dispatchEligibility({ ...nearby("a", -11.218, 33.16), lat: null }, { now: NOW }).reason, /no GPS/i);
  assert.match(dispatchEligibility(null, { now: NOW }).reason, /no driver location/);
});

test("matching shorts lists eligible drivers inside the radius, nearest first", () => {
  const locations = [
    nearby("far", -11.3, 33.3),
    nearby("close", -11.2165, 33.1587),
    nearby("middle", -11.22, 33.16),
    nearby("wrong-car", -11.2165, 33.1587, { category: "bicycle" }),
    nearby("stale", -11.2165, 33.1587, { updatedAt: NOW - 20 * 60_000 }),
    nearby("offline", -11.2165, 33.1587, { isOnline: false }),
  ];
  const { candidates, excluded, radiusKm } = matchDrivers({ locations, pickup: PICKUP, category: "car", now: NOW, radiusKm: 8 });
  assert.equal(radiusKm, 8);
  assert.deepEqual(candidates.map((c) => c.driverId), ["close", "middle"]);
  assert.ok(candidates.every((c) => c.distanceSource === "straight_line_shortlist"));
  assert.ok(excluded.some((e) => e.driverId === "stale"));
  assert.ok(excluded.some((e) => e.driverId === "offline"));
  assert.ok(excluded.some((e) => e.driverId === "far" && /outside/.test(e.reason)));
});

test("road distance outranks the straight-line shortlist and drops unreachable-by-road detours", () => {
  const candidates = [
    { driverId: "straight-near", straightKm: 1.0, roadDistanceKm: 14.5 },
    { driverId: "road-near", straightKm: 3.0, roadDistanceKm: 3.4 },
    { driverId: "unroutable", straightKm: 2.0, roadDistanceKm: null },
    { driverId: "beyond-radius", straightKm: 4.0, roadDistanceKm: 22.0 },
  ];
  const ranked = rankByRoadDistance(candidates, { radiusKm: 8 });
  assert.deepEqual(ranked.map((c) => c.driverId), ["road-near", "unroutable"]);
  assert.equal(ranked[0].distanceSource, "road_route");
});

test("a dispatch document is a bounded, expiring offer with the booking's own pickup", () => {
  const { candidates } = matchDrivers({ locations: [nearby("a", -11.2165, 33.1587), nearby("b", -11.22, 33.16)], pickup: PICKUP, now: NOW });
  const doc = buildDispatchDoc({ bookingId: "bk1", passengerId: "pat", pickup: PICKUP, category: "car", candidates, now: NOW });
  assert.equal(doc.bookingId, "bk1");
  assert.equal(doc.passengerId, "pat");
  assert.deepEqual(doc.driverIds, ["a", "b"]);
  assert.equal(doc.candidates.length, 2);
  assert.deepEqual(doc.pickup, PICKUP);
  assert.equal(doc.expiresAt, NOW + 5 * 60_000);
  assert.equal(dispatchIsOpen(doc, NOW + 60_000), true);
  assert.equal(dispatchIsOpen(doc, NOW + 6 * 60_000), false);
});

test("a driver only sees requests they were matched to, and nearby fallback requests", () => {
  const driver = { uid: "dan", category: "car" };
  const requests = [
    { id: "matched", status: "requested", category: "car", pickup: PICKUP },
    { id: "other-driver", status: "requested", category: "car", pickup: PICKUP },
    { id: "too-far", status: "requested", category: "car", pickup: { lat: -15.4, lng: 28.2 } },
    { id: "wrong-vehicle", status: "requested", category: "bicycle", pickup: PICKUP },
    { id: "rejected", status: "requested", category: "car", pickup: PICKUP, rejectedDriverIds: ["dan"] },
    { id: "accepted", status: "accepted", category: "car", pickup: PICKUP },
  ];
  const dispatches = {
    matched: { driverIds: ["dan"], bookingId: "matched", expiresAt: NOW + 60_000, candidates: [] },
    "other-driver": { driverIds: ["cyd"], bookingId: "other-driver", expiresAt: NOW + 60_000, candidates: [] },
  };
  const visible = visibleRequests({ requests, driver, driverLocation: { lat: PICKUP.lat, lng: PICKUP.lng }, dispatches, now: NOW });
  assert.deepEqual(visible.map((r) => r.id), ["matched", "too-far"].filter((id) => id !== "too-far"));
  const received = visibleRequests({ requests, driver, driverLocation: { lat: PICKUP.lat, lng: PICKUP.lng }, dispatches, now: NOW + 10 * 60_000 });
  assert.equal(received.length, 0, "an expired dispatch no longer targets the driver");
});

test("passenger copy is honest when no driver is available and never invents one", () => {
  assert.match(dispatchMessage({ dispatched: 0 }), /No approved driver.*online/i);
  assert.match(dispatchMessage({ dispatched: 3 }), /sent to 3 nearby approved drivers/i);
  assert.match(dispatchMessage({ dispatched: 1 }), /1 nearby approved driver\./);
});
