import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatAge, isDriverFixFresh, LIVE_WINDOW_MS, locationState, timestampMs, trackingMessage,
} from "../src/lib/liveTracking.js";

const NOW = 1_800_000_000_000;
const doc = (agoMs) => ({ lat: -10.956, lng: 32.034, updatedAt: NOW - agoMs });

test("timestamps from Firestore, Date and numbers all resolve to milliseconds", () => {
  assert.equal(timestampMs({ seconds: 1_700_000_000, nanoseconds: 0 }), 1_700_000_000_000);
  assert.equal(timestampMs(new Date(1_700_000_000_000)), 1_700_000_000_000);
  assert.equal(timestampMs(1_700_000_000_000), 1_700_000_000_000);
  assert.equal(timestampMs({ toMillis: () => 42 }), 42);
  assert.equal(timestampMs(null), null);
  assert.equal(timestampMs("not a time"), null);
});

test("ages are shown in plain language", () => {
  assert.equal(formatAge(2000), "just now");
  assert.equal(formatAge(35_000), "35 s ago");
  assert.equal(formatAge(3 * 60_000), "3 min ago");
  assert.equal(formatAge(90 * 60_000), "1 h 30 min ago");
  assert.equal(formatAge(2 * 60 * 60_000), "2 h ago");
});

test("a fix is live only inside the live window, otherwise it is last-known", () => {
  assert.equal(locationState(doc(10_000), { now: NOW }).state, "live");
  assert.equal(locationState(doc(10_000), { now: NOW }).live, true);
  const recent = locationState(doc(LIVE_WINDOW_MS + 30_000), { now: NOW });
  assert.equal(recent.state, "recent");
  assert.equal(recent.live, false);
  const stale = locationState(doc(30 * 60_000), { now: NOW });
  assert.equal(stale.state, "stale");
  assert.equal(stale.stale, true);
  assert.match(stale.label, /Last known location/);
  assert.match(stale.label, /not live|ago/);
});

test("a position without a timestamp is never presented as live", () => {
  const untimed = locationState({ lat: 1, lng: 2 }, { now: NOW });
  assert.equal(untimed.hasFix, true);
  assert.equal(untimed.live, false);
  assert.equal(untimed.stale, true);
  assert.match(untimed.label, /update time unavailable/);
});

test("missing or impossible coordinates mean no fix", () => {
  assert.equal(locationState(null, { now: NOW }).hasFix, false);
  assert.equal(locationState({ lat: "abc", lng: 2, updatedAt: NOW }, { now: NOW }).hasFix, false);
  assert.equal(locationState({ lat: 120, lng: 2, updatedAt: NOW }, { now: NOW }).hasFix, false);
});

test("only a fresh fix makes a driver dispatchable", () => {
  assert.equal(isDriverFixFresh(doc(5_000), NOW), true);
  assert.equal(isDriverFixFresh(doc(LIVE_WINDOW_MS + 1_000), NOW), false);
  assert.equal(isDriverFixFresh({ lat: 1, lng: 2 }, NOW), false);
});

test("passenger copy never claims a stale pin is live", () => {
  const live = locationState(doc(5_000), { now: NOW });
  assert.match(trackingMessage({ location: live, driverName: "Dan" }), /live location/i);
  const stale = locationState(doc(30 * 60_000), { now: NOW });
  const staleText = trackingMessage({ location: stale, driverName: "Dan" });
  assert.match(staleText, /not live/i);
  assert.doesNotMatch(staleText, /sharing live/i);
  assert.match(trackingMessage({ location: null, driverName: "Dan" }), /not available yet/i);
});
