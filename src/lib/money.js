// Pricing and money rules. Pure functions only (no Firebase, no browser APIs),
// so the same code runs in the app and in the tests under tests/.
//
// firestore.rules re-checks these amounts on the server. If a formula or a
// default changes here, change it there too; tests/firestore.test.js covers both.

// additionalStopFee / demandMultiplier / avgSpeedKmh are administrator
// configurable extras: the demand multiplier defaults to 1 (off), the stop
// fee is charged per additional stop, and avgSpeedKmh is only used to label
// an estimated duration for verified distances that carry no measured time.
// delivery_moto / delivery_bicycle are the separate courier rate sets —
// passenger ride prices are never reused for parcel delivery.
export const DEFAULT_PRICING = {
  car: { baseFare: 25, perKm: 8, perMinute: 1.5, minimumFare: 30, waitingPerMinute: 2, freeWaitingMinutes: 5, cancellationFee: 10, commissionRate: 0.15, additionalStopFee: 40, demandMultiplier: 1, avgSpeedKmh: 40 },
  moto: { baseFare: 15, perKm: 5, perMinute: 1, minimumFare: 20, waitingPerMinute: 1.5, freeWaitingMinutes: 5, cancellationFee: 5, commissionRate: 0.15, additionalStopFee: 25, demandMultiplier: 1, avgSpeedKmh: 35 },
  bicycle: { baseFare: 8, perKm: 3, perMinute: 0.5, minimumFare: 12, waitingPerMinute: 1, freeWaitingMinutes: 5, cancellationFee: 3, commissionRate: 0.1, additionalStopFee: 15, demandMultiplier: 1, avgSpeedKmh: 15 },
  delivery: { baseFare: 12, perKm: 4, perMinute: 0.8, minimumFare: 18, waitingPerMinute: 1.5, freeWaitingMinutes: 5, cancellationFee: 5, commissionRate: 0.15, additionalStopFee: 30, demandMultiplier: 1, avgSpeedKmh: 35 },
  delivery_moto: { baseFare: 12, perKm: 4, perMinute: 0.8, minimumFare: 18, waitingPerMinute: 1.5, freeWaitingMinutes: 5, cancellationFee: 5, commissionRate: 0.15, additionalStopFee: 30, demandMultiplier: 1, avgSpeedKmh: 35 },
  delivery_bicycle: { baseFare: 8, perKm: 2.5, perMinute: 0.5, minimumFare: 12, waitingPerMinute: 1, freeWaitingMinutes: 5, cancellationFee: 3, commissionRate: 0.15, additionalStopFee: 20, demandMultiplier: 1, avgSpeedKmh: 15 },
};

const money = (n) => +Number(n || 0).toFixed(2);
const sum = (rows, pick) => money(rows.reduce((total, row) => total + (pick(row) || 0), 0));

export const haversineKm = (a, b) => {
  const R = 6371, dLat = ((b.lat - a.lat) * Math.PI) / 180, dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

/** Pricing for one category, using the defaults for anything the admin has not saved yet. */
export const priceFor = (pricing, category) => ({ ...DEFAULT_PRICING[category], ...(pricing?.[category] || {}) });

/**
 * Quote a trip from a calculated road route. The billable distance is the
 * route's own road distance (automatic provider result or administrator-
 * verified distance) — never the straight line between the pins. With no
 * route there is no road distance to bill (km = 0); callers must refuse to
 * quote in that case. The security rules independently require the quoted
 * kilometres to be at least the straight-line distance, which a genuine
 * road route satisfies.
 */
export function quoteTrip(price, from, to, route, averageKmh = 30) {
  const km = Number.isFinite(Number(route?.distanceKm)) ? money(route.distanceKm) : 0;
  const mins = Math.max(5, Math.round(Number(route?.durationMinutes) || (km / averageKmh) * 60), Math.ceil(km * 0.5));
  const amount = money(Math.max(price.minimumFare, price.baseFare + price.perKm * km + price.perMinute * mins));
  const breakdown = {
    baseFare: money(price.baseFare),
    distanceKm: km,
    perKm: money(price.perKm),
    distanceCharge: money(price.perKm * km),
    durationMinutes: mins,
    perMinute: money(price.perMinute),
    timeCharge: money(price.perMinute * mins),
    minimumFare: money(price.minimumFare),
    total: amount,
  };
  return { km, mins, amount, commission: money(amount * price.commissionRate), breakdown };
}

/** Charge terms copied onto a booking, so later price changes never alter an existing trip. */
export const feeTerms = (price) => ({
  waitingPerMinute: price.waitingPerMinute, freeWaitingMinutes: price.freeWaitingMinutes, cancellation: price.cancellationFee,
});

/** Waiting charge: whole minutes between "arrived" and "trip started", after the free minutes. */
export function waitingFee(ride) {
  if (!ride?.fees || !ride.arrivedAt?.toMillis || !ride.startedAt?.toMillis) return 0;
  const waited = Math.floor((ride.startedAt.toMillis() - ride.arrivedAt.toMillis()) / 60000);
  return money(Math.max(0, waited - ride.fees.freeWaitingMinutes) * ride.fees.waitingPerMinute);
}

/** A payment can be submitted once the trip has started, and again only if the last one was rejected. */
export const canSubmitPayment = (ride) => ["in_progress", "completed"].includes(ride?.status)
  && (ride.paymentStatus === "rejected" || (ride.paymentStatus === "pending" && !ride.paymentSubmittedAt));

/** What the administrator's payment settings still require before a payment can be submitted ("" when complete). */
export function missingPaymentDetail({ method, reference, proof, settings }) {
  if (["cash", "cmt_wallet"].includes(method)) return "";
  if (settings?.requireReference !== false && !reference?.trim()) return "Enter your payment reference.";
  if (settings?.requireProof && !proof) return "Add a photo of your payment proof.";
  return "";
}

/** A delivery is paid when it is booked, so it can only be paid again after that payment was rejected. */
export const canResubmitDeliveryPayment = (delivery) => delivery?.paymentStatus === "rejected" && delivery.status !== "cancelled";

/** Everything the passenger owes for a ride: fare, waiting, and any earlier cancellation fee. */
export const rideTotal = (ride) => money((ride?.fare || 0) + waitingFee(ride) + (ride?.carriedFee || 0));

/** Cancelling is free until a driver has accepted. */
export const cancellationCharge = (ride) => (ride.status === "requested" ? 0 : ride.fees?.cancellation || 0);
export const PASSENGER_CANCELLABLE = ["requested", "accepted", "arriving_at_pickup", "arrived_at_pickup"];

/**
 * Wallet portion of a wallet payment. A full wallet payment debits the whole
 * amount; a partial wallet payment (wallet + cash combination) debits only
 * the recorded walletAmount, never more than the payment itself.
 */
export const splitWalletAmount = (payment) => {
  const total = money(payment?.amount || 0);
  const wallet = Number(payment?.walletAmount);
  return Number.isFinite(wallet) && wallet >= 0 && wallet <= total ? money(wallet) : total;
};

/** Cash remainder the driver collects in person on a partial wallet payment. */
export const splitCashAmount = (payment) => {
  const total = money(payment?.amount || 0);
  if (String(payment?.secondaryMethod || "") !== "cash") return 0;
  const cash = Number(payment?.secondaryAmount);
  return Number.isFinite(cash) && cash >= 0 && cash <= total ? money(cash) : 0;
};

/** What reviewing a payment does to the customer's wallet, or null when it does nothing. */
export function walletEffect(payment, decision) {
  if (decision !== "approved" || payment.status === "approved") return null;
  if (payment.type === "wallet_topup") return { delta: money(payment.amount), type: "wallet_topup" };
  if (payment.method === "cmt_wallet") return { delta: -splitWalletAmount(payment), type: "trip_payment" };
  return null;
}

/** Normalise a finished ride or delivery into the driver's side of the money. */
export function driverEarning(job) {
  const isDelivery = job.price !== undefined;
  const gross = money(isDelivery ? job.price : (job.fare || 0) + waitingFee(job));
  const commission = money(job.commission);
  // A partial wallet payment (wallet + cash) leaves the cash remainder with
  // the driver in person. It is part of the driver's own share of the fare —
  // money they already hold, not money owed to CMT — so the digital credit is
  // the net minus what they collected in cash.
  const cashHeld = job.paymentMethod === "cmt_wallet" && job.secondaryMethod === "cash"
    ? money(Math.max(0, Math.min(Number(job.secondaryAmount) || 0, gross)))
    : 0;
  return { gross, commission, net: money(gross - commission), cashHeld, digital: money(gross - commission - cashHeld), carried: money(job.carriedFee), cash: job.paymentMethod === "cash", cleared: job.paymentStatus === "approved" };
}

/**
 * A driver's balance with CMT.
 *  - Cash jobs: the driver already holds the money, so CMT is owed the
 *    commission (plus any earlier cancellation fee collected with the fare).
 *  - Other jobs: the driver is credited once an administrator has approved the
 *    customer's payment. Until then the amount is only "awaiting".
 *  - Approved and pending withdrawals both reduce what can still be requested.
 *  - Settlements are commission payments the driver made to CMT.
 * A negative balance means the driver owes CMT.
 */
export function driverBalance({ rides = [], deliveries = [], withdrawals = [] }) {
  const jobs = [...rides.filter((r) => r.status === "completed"), ...deliveries.filter((d) => d.status === "delivered")].map(driverEarning);
  const cash = jobs.filter((j) => j.cash), digital = jobs.filter((j) => !j.cash);
  const owedOnCash = sum(cash, (j) => j.commission + j.carried);
  // Split wallet jobs credit only the digital remainder: the cash part is
  // already with the driver.
  const credited = sum(digital.filter((j) => j.cleared), (j) => j.digital);
  const approved = withdrawals.filter((w) => w.status === "approved");
  const withdrawn = sum(approved.filter((w) => w.type !== "settlement"), (w) => w.amount);
  const settled = sum(approved.filter((w) => w.type === "settlement"), (w) => w.amount);
  const pending = sum(withdrawals.filter((w) => w.status === "pending"), (w) => w.amount);
  const balance = money(credited + settled - owedOnCash - withdrawn);
  return {
    gross: sum(jobs, (j) => j.gross), commission: sum(jobs, (j) => j.commission), net: sum(jobs, (j) => j.net),
    cashHeld: sum(jobs, (j) => j.cashHeld || 0),
    owedOnCash, credited, awaiting: sum(digital.filter((j) => !j.cleared), (j) => j.digital),
    withdrawn, settled, pending, balance, available: money(balance - pending),
  };
}

/** Customer money for completed work. Wallet top-ups are excluded: they are counted when they are spent. */
export function recordedRevenue(payments, rides) {
  return money(sum(payments.filter((p) => p.status === "approved" && p.type !== "wallet_topup"), (p) => p.amount)
    + sum(rides.filter((r) => r.status === "completed" && r.paymentMethod === "cash" && r.paymentStatus !== "approved"), rideTotal));
}

/** True when the point can be served. With no active service area configured, CMT serves everywhere. */
export function inServiceArea(areas, point) {
  const active = (areas || []).filter((a) => a.active !== false);
  return active.length === 0 || active.some((a) => haversineKm(a, point) <= a.radiusKm);
}
