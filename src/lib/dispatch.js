/**
 * Booking dispatch: send a waiting booking to eligible nearby drivers.
 *
 * The security model is unchanged: a booking is still claimed by an atomic
 * Firestore transaction on the booking itself (`transitionTrip`), and the rules
 * only allow that claim from an approved, online driver with a current GPS fix
 * whose vehicle category matches the booking. The dispatch document is what
 * targets the request at the drivers CMT matched, so an eligible driver sees
 * "sent to you" instead of every online driver seeing every request.
 */
import { doc, serverTimestamp, setDoc } from "firebase/firestore";
import { buildDispatchDoc, matchDrivers, rankByRoadDistance } from "./matching.js";
import { calculateRoute } from "./maps.js";

/** How many shortlisted drivers get a real road-distance check. */
export const ROAD_DISTANCE_LIMIT = 5;

/**
 * Match, score and dispatch one booking.
 *
 * Road distance is calculated for the nearest shortlisted drivers using the
 * same road-routing chain as the fare (server endpoint → callable → key-free
 * OSRM). A driver the provider cannot route is kept as a straight-line
 * shortlist candidate rather than being invented as "near"; the passenger is
 * told the number of drivers the request actually reached.
 */
export async function dispatchBooking(db, {
  bookingId, passengerId, pickup, category, locations = [], now = Date.now(), radiusKm,
} = {}) {
  if (!bookingId || !passengerId || !pickup) return { dispatched: 0, candidates: [], excluded: [] };
  const { candidates, excluded, radiusKm: usedRadius } = matchDrivers({
    locations, pickup, category, now, radiusKm,
  });
  const routed = await Promise.all(candidates.map(async (candidate, index) => {
    if (index >= ROAD_DISTANCE_LIMIT) return candidate;
    try {
      const route = await calculateRoute({ lat: candidate.lat, lng: candidate.lng }, pickup, { category });
      if (route && !route.routeUnavailable && Number.isFinite(Number(route.distanceKm))) {
        return {
          ...candidate,
          roadDistanceKm: Number(route.distanceKm),
          roadDurationMinutes: Number.isFinite(Number(route.durationMinutes)) ? Number(route.durationMinutes) : null,
          distanceSource: "road_route",
        };
      }
    } catch { /* routing unavailable: keep the labelled shortlist distance */ }
    return candidate;
  }));
  const ranked = rankByRoadDistance(routed, { radiusKm: usedRadius }).slice(0, 8);
  if (!ranked.length) return { dispatched: 0, candidates: [], excluded, radiusKm: usedRadius };
  await setDoc(doc(db, "dispatch_offers", bookingId), {
    ...buildDispatchDoc({ bookingId, passengerId, pickup, category, candidates: ranked, radiusKm: usedRadius, now }),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return { dispatched: ranked.length, candidates: ranked, excluded, radiusKm: usedRadius };
}

/** Honest sentence for the passenger after dispatch. */
export function dispatchMessage({ dispatched, radiusKm = 8 } = {}) {
  if (!dispatched) {
    return `No approved driver with a current location is online within ${radiusKm} km right now. Your request stays pending — you can retry the search in a moment.`;
  }
  return `Your request was sent to ${dispatched} nearby approved driver${dispatched === 1 ? "" : "s"}. The first driver to accept gets the trip.`;
}
