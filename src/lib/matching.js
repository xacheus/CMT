/**
 * Automatic driver matching for CMT local rides.
 *
 * The rules here are deliberately conservative: a driver is only ever offered
 * a booking when CMT holds a verified, approved, online driver *with a current
 * GPS fix* in the right vehicle category. Anything else is excluded with a
 * reason the administrator can read. Ranking prefers a real road distance when
 * one is available (a driver across a river is not "near" just because the
 * straight line is short); the straight-line distance is only used to shortlist
 * candidates before routing, and is labelled as such.
 */
import { haversineKm } from "./money.js";
import { isDriverFixFresh, locationState } from "./liveTracking.js";

export const MATCH_RADIUS_KM = 8;
export const MATCH_MAX_CANDIDATES = 8;
export const MATCH_FIX_MAX_AGE_MS = 90 * 1000;

const validPoint = (p) => p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng));

/**
 * Decide whether one driver_locations record may be offered this booking.
 * Returns { eligible, reason }.
 */
export function dispatchEligibility(location, { category = "car", now = Date.now(), maxAgeMs = MATCH_FIX_MAX_AGE_MS } = {}) {
  if (!location) return { eligible: false, reason: "no driver location record" };
  if (location.isOnline !== true) return { eligible: false, reason: "driver is offline" };
  if (location.verificationStatus !== "approved") return { eligible: false, reason: "driver is not approved" };
  if (location.category !== category) return { eligible: false, reason: `driver is a ${location.category || "different"} vehicle` };
  const hasPosition = typeof location.lat === "number" && typeof location.lng === "number"
    && Number.isFinite(location.lat) && Number.isFinite(location.lng);
  if (!hasPosition) return { eligible: false, reason: "no GPS position" };
  if (!isDriverFixFresh(location, now, maxAgeMs)) {
    const state = locationState(location, { now, liveMs: maxAgeMs });
    return { eligible: false, reason: state.hasFix ? "GPS position is not recent" : "no GPS position" };
  }
  return { eligible: true, reason: "" };
}

/**
 * Rank candidates for a pickup.
 *
 * Input: driver_locations docs. Output: every eligible candidate within the
 * radius, nearest first. `distanceKm` is the straight-line distance used for
 * shortlisting; `roadDistanceKm` is filled in later by the caller when real
 * routing is available, and the ranking is re-applied with it.
 */
export function matchDrivers({
  locations = [], pickup, category = "car", now = Date.now(), radiusKm = MATCH_RADIUS_KM, max = MATCH_MAX_CANDIDATES,
} = {}) {
  const excluded = [];
  const eligible = [];
  if (!validPoint(pickup)) return { candidates: [], excluded, radiusKm };
  for (const location of locations) {
    const verdict = dispatchEligibility(location, { category, now });
    if (!verdict.eligible) {
      excluded.push({ driverId: location?.uid || null, reason: verdict.reason });
      continue;
    }
    const straightKm = haversineKm(pickup, { lat: Number(location.lat), lng: Number(location.lng) });
    if (straightKm > radiusKm) {
      excluded.push({ driverId: location.uid, reason: `outside ${radiusKm} km` });
      continue;
    }
    eligible.push({
      driverId: location.uid,
      lat: Number(location.lat),
      lng: Number(location.lng),
      category: location.category,
      straightKm: +straightKm.toFixed(3),
      roadDistanceKm: null,
      roadDurationMinutes: null,
      distanceSource: "straight_line_shortlist",
      lastFixAt: locationState(location, { now }).updatedAtMs,
    });
  }
  eligible.sort((a, b) => a.straightKm - b.straightKm);
  return { candidates: eligible.slice(0, max), excluded, radiusKm };
}

/**
 * Re-rank with road distances (metres from a routing provider). Drivers whose
 * road distance is known are ordered before ones that could not be routed, and
 * a driver outside the radius by road is dropped — the whole point is that road
 * accessibility matters.
 */
export function rankByRoadDistance(candidates = [], { radiusKm = MATCH_RADIUS_KM } = {}) {
  const scored = candidates.map((candidate) => {
    if (typeof candidate.roadDistanceKm !== "number" || !Number.isFinite(candidate.roadDistanceKm)) return candidate;
    return { ...candidate, distanceSource: "road_route" };
  });
  const hasRoad = (c) => typeof c.roadDistanceKm === "number" && Number.isFinite(c.roadDistanceKm);
  const routed = scored.filter((c) => hasRoad(c) && c.roadDistanceKm <= radiusKm);
  const unrouted = scored.filter((c) => !hasRoad(c));
  routed.sort((a, b) => Number(a.roadDistanceKm) - Number(b.roadDistanceKm));
  return [...routed, ...unrouted];
}

/** Firestore document written when a booking is dispatched to nearby drivers. */
export function buildDispatchDoc({
  bookingId, passengerId, pickup, category, candidates = [], radiusKm = MATCH_RADIUS_KM, now = Date.now(), expiresInMs = 5 * 60 * 1000,
} = {}) {
  return {
    bookingId,
    passengerId,
    category,
    pickup: { lat: Number(pickup?.lat), lng: Number(pickup?.lng) },
    driverIds: candidates.map((c) => c.driverId).filter(Boolean),
    candidates: candidates.map((c) => ({
      driverId: c.driverId,
      straightKm: c.straightKm ?? null,
      roadDistanceKm: c.roadDistanceKm ?? null,
      roadDurationMinutes: c.roadDurationMinutes ?? null,
      distanceSource: c.distanceSource || "straight_line_shortlist",
    })),
    radiusKm,
    createdAt: now,
    expiresAt: now + expiresInMs,
  };
}

/** True when a dispatch document still applies to the booking right now. */
export function dispatchIsOpen(doc, now = Date.now()) {
  if (!doc) return false;
  const expiresAt = Number(doc.expiresAt);
  return !Number.isFinite(expiresAt) || expiresAt > now;
}

/**
 * Which waiting requests a driver may see.
 *
 * A request must match the driver's own vehicle category, be untouched by that
 * driver's earlier rejection, and have its pickup within the match radius of
 * the driver's current fix. When a dispatch document exists it decides
 * eligibility; requests created before dispatch existed stay visible city-wide
 * so a booking is never orphaned.
 */
export function visibleRequests({
  requests = [], driver = null, driverLocation = null, dispatches = {}, now = Date.now(), radiusKm = MATCH_RADIUS_KM,
} = {}) {
  if (!driver) return [];
  const here = validPoint(driverLocation) ? { lat: Number(driverLocation.lat), lng: Number(driverLocation.lng) } : null;
  const categoryOk = (request) => request.category === driver.category
    || (request.isDelivery && ["delivery", "moto", "bicycle"].includes(driver.category));
  return requests
    .filter((request) => request.status === "requested" && categoryOk(request))
    .filter((request) => !(request.rejectedDriverIds || []).includes(driver.uid))
    .map((request) => {
      const distanceKm = here && validPoint(request.pickup) ? haversineKm(here, request.pickup) : null;
      const dispatch = dispatches[request.id] || null;
      return { ...request, matchDistanceKm: distanceKm == null ? null : +distanceKm.toFixed(3), dispatchedToMe: Boolean(dispatch?.driverIds?.includes(driver.uid)), hasDispatch: Boolean(dispatch) };
    })
    .filter((request) => {
      const dispatch = dispatches[request.id];
      if (dispatch) return dispatchIsOpen(dispatch, now) && (dispatch.driverIds || []).includes(driver.uid);
      return request.matchDistanceKm == null || request.matchDistanceKm <= radiusKm;
    })
    .sort((a, b) => (a.matchDistanceKm ?? Infinity) - (b.matchDistanceKm ?? Infinity));
}
