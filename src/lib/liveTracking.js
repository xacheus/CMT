/**
 * Honest live-location state for CMT tracking.
 *
 * A driver's GPS document is only ever presented as "live" while it is
 * genuinely recent. Older values are still useful (the passenger needs to know
 * where the driver was last seen) but they are labelled as the last known
 * position and drawn as a stale (dashed, grey) marker — never as if the driver
 * were there now. This module is pure so the rules are unit-tested.
 */

/** A fix this recent is shown as live tracking. */
export const LIVE_WINDOW_MS = 90 * 1000;
/** Between live and this, a fix is "updating" (still shown, but not live). */
export const RECENT_WINDOW_MS = 4 * 60 * 1000;
/** Past this, the location is only a last-known point. */
export const STALE_WINDOW_MS = 20 * 60 * 1000;

/** Milliseconds for Firestore Timestamps, Dates, {seconds} maps or numbers. */
export function timestampMs(value) {
  if (value == null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value.toMillis === "function") {
    const ms = Number(value.toMillis());
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value.seconds === "number") return value.seconds * 1000 + Math.floor((value.nanoseconds || 0) / 1e6);
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatAge(ageMs) {
  if (!Number.isFinite(ageMs) || ageMs < 0) return "unknown";
  const seconds = Math.round(ageMs / 1000);
  if (seconds <= 5) return "just now";
  if (seconds < 60) return `${seconds} s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min ago` : `${hours} h ago`;
}

/**
 * Classify a driver location document.
 *
 * Returns hasFix:false for a missing document or missing/invalid coordinates,
 * and never marks a point live when the timestamp is unknown — an untimed fix
 * could be hours old, so it is treated as stale.
 */
export function locationState(doc, { now = Date.now(), liveMs = LIVE_WINDOW_MS, recentMs = RECENT_WINDOW_MS } = {}) {
  // Strict: a null/empty/string value is not a GPS fix. (Number(null) is 0,
  // which would otherwise look like a valid position in the Gulf of Guinea.)
  const lat = doc?.lat, lng = doc?.lng;
  const hasFix = typeof lat === "number" && typeof lng === "number"
    && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  const updatedAtMs = timestampMs(doc?.updatedAt);
  if (!hasFix) {
    return { hasFix: false, state: "none", live: false, lat: null, lng: null, updatedAtMs, ageMs: null, label: "Location not shared yet", stale: false };
  }
  if (updatedAtMs == null) {
    return {
      hasFix: true, state: "untimed", live: false, stale: true, lat, lng, updatedAtMs: null, ageMs: null,
      label: "Last known location (update time unavailable)",
    };
  }
  const ageMs = Math.max(0, now - updatedAtMs);
  if (ageMs <= liveMs) {
    return { hasFix: true, state: "live", live: true, stale: false, lat, lng, updatedAtMs, ageMs, label: `Live · updated ${formatAge(ageMs)}` };
  }
  if (ageMs <= recentMs) {
    return { hasFix: true, state: "recent", live: false, stale: false, lat, lng, updatedAtMs, ageMs, label: `Updating · last fix ${formatAge(ageMs)}` };
  }
  return { hasFix: true, state: "stale", live: false, stale: true, lat, lng, updatedAtMs, ageMs, label: `Last known location · ${formatAge(ageMs)}` };
}

/** Whether a driver location document is fresh enough to dispatch a trip. */
export const isDriverFixFresh = (doc, now = Date.now(), maxAgeMs = LIVE_WINDOW_MS) => {
  const state = locationState(doc, { now, liveMs: maxAgeMs });
  return state.hasFix && state.state === "live";
};

/** One-line status for the passenger tracking card. */
export function trackingMessage({ bookingStatus = "", location = null, driverName = "" } = {}) {
  if (!driverName) return "Waiting for a CMT driver to accept your request.";
  if (!location?.hasFix) return "Your driver is assigned. Live location is not available yet.";
  if (location.live) return `${driverName} is sharing live location.`;
  if (location.state === "recent") return `${driverName}'s location is updating — last fix ${formatAge(location.ageMs)}.`;
  if (location.state === "untimed") return `${driverName}'s location was shared without an update time, so it is shown as last known.`;
  return `${driverName}'s last known location (${formatAge(location.ageMs)}) — not live right now.`;
}
