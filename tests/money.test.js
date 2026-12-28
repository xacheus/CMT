import { test } from "node:test";
import assert from "node:assert/strict";
import { canResubmitDeliveryPayment, cancellationCharge, DEFAULT_PRICING, driverBalance, feeTerms, inServiceArea, missingPaymentDetail, priceFor, quoteTrip, recordedRevenue, rideTotal, waitingFee, walletEffect } from "../src/lib/money.js";

const at = (minute) => ({ toMillis: () => minute * 60000 });
const A = { lat: -11.2163888, lng: 33.1586173 }, B = { lat: -11.2613888, lng: 33.1586173 }; // Chama town, and a point about 5 km south

test("quote bills the route's own road distance, never the straight line", () => {
  const routed = quoteTrip(DEFAULT_PRICING.car, A, B, { distanceKm: 7, durationMinutes: 12 });
  assert.equal(routed.km, 7);
  assert.equal(routed.mins, 12);
  assert.equal(routed.amount, 99);
  assert.equal(routed.commission, 14.85);
  assert.equal(routed.breakdown.distanceCharge, 56); // 7 km × K8
  // A provider distance below the straight line is reported as measured,
  // not silently raised to the pin-to-pin distance.
  assert.equal(quoteTrip(DEFAULT_PRICING.car, A, B, { distanceKm: 1, durationMinutes: 12 }).km, 1);
  assert.equal(quoteTrip(DEFAULT_PRICING.car, A, A).amount, 32.5);
  assert.equal(quoteTrip({ ...DEFAULT_PRICING.car, minimumFare: 40 }, A, A).amount, 40);
});

test("pricing saved without newer fields falls back to the defaults", () => {
  assert.equal(priceFor({ car: { baseFare: 99 } }, "car").freeWaitingMinutes, 5);
  assert.equal(priceFor({ car: { baseFare: 99 } }, "car").baseFare, 99);
  assert.equal(priceFor(null, "moto").baseFare, 15);
});

test("waiting is free for the first minutes, then charged per whole minute", () => {
  const fees = feeTerms(DEFAULT_PRICING.car);
  assert.equal(waitingFee({ fees, arrivedAt: at(0), startedAt: at(5) }), 0);
  assert.equal(waitingFee({ fees, arrivedAt: at(0), startedAt: at(9.9) }), 8);
  assert.equal(waitingFee({ fees, arrivedAt: at(0) }), 0);
  assert.equal(waitingFee({ arrivedAt: at(0), startedAt: at(60) }), 0, "bookings from before this change have no waiting terms");
  assert.equal(rideTotal({ fare: 50, fees, arrivedAt: at(0), startedAt: at(10), carriedFee: 10 }), 70);
});

test("cancelling is free until a driver accepts", () => {
  const fees = feeTerms(DEFAULT_PRICING.car);
  assert.equal(cancellationCharge({ status: "requested", fees }), 0);
  assert.equal(cancellationCharge({ status: "arrived_at_pickup", fees }), 10);
});

test("approving a wallet payment debits the wallet; a top-up credits it", () => {
  assert.deepEqual(walletEffect({ method: "cmt_wallet", amount: 40, status: "pending" }, "approved"), { delta: -40, type: "trip_payment" });
  assert.deepEqual(walletEffect({ type: "wallet_topup", method: "mtn_momo", amount: 40, status: "pending" }, "approved"), { delta: 40, type: "wallet_topup" });
  assert.equal(walletEffect({ method: "cmt_wallet", amount: 40, status: "pending" }, "rejected"), null);
  assert.equal(walletEffect({ method: "cash", amount: 40, status: "pending" }, "approved"), null);
});

test("driver balance: cash trips owe commission, digital trips are credited once paid", () => {
  const cash = { status: "completed", paymentMethod: "cash", fare: 100, commission: 15, paymentStatus: "pending" };
  const paid = { status: "completed", paymentMethod: "mtn_momo", fare: 100, commission: 15, paymentStatus: "approved" };
  assert.equal(driverBalance({ rides: [cash] }).available, -15, "cash already collected is not owed to the driver");
  assert.equal(driverBalance({ rides: [paid] }).available, 85);
  assert.equal(driverBalance({ rides: [cash, paid] }).available, 70);
  const waiting = driverBalance({ rides: [{ ...paid, paymentStatus: "pending" }] });
  assert.deepEqual([waiting.available, waiting.awaiting], [0, 85]);
});

test("driver balance includes deliveries and subtracts pending and approved withdrawals", () => {
  const drop = { status: "delivered", paymentMethod: "airtel_money", price: 200, commission: 30, paymentStatus: "approved" };
  const result = driverBalance({ deliveries: [drop], withdrawals: [{ status: "approved", amount: 50 }, { status: "pending", amount: 100 }, { status: "rejected", amount: 999 }] });
  assert.deepEqual([result.balance, result.available], [120, 20]);
  const carried = { status: "completed", paymentMethod: "cash", fare: 100, commission: 15, carriedFee: 10 };
  assert.equal(driverBalance({ rides: [carried] }).available, -25, "an earlier cancellation fee collected in cash belongs to CMT");
});

test("recorded revenue does not count wallet money twice", () => {
  const payments = [{ status: "approved", type: "wallet_topup", amount: 100 }, { status: "approved", method: "cmt_wallet", amount: 40 }, { status: "pending", amount: 5 }];
  assert.equal(recordedRevenue(payments, [{ status: "completed", paymentMethod: "cash", paymentStatus: "pending", fare: 30 }]), 70);
});

test("service areas limit pickups only when an active one exists", () => {
  const chama = { ...A, radiusKm: 10, active: true };
  assert.equal(inServiceArea([], B), true);
  assert.equal(inServiceArea([chama], B), true);
  assert.equal(inServiceArea([chama], { lat: -12.8, lng: 28.2 }), false);
  assert.equal(inServiceArea([{ ...chama, active: false }], { lat: -12.8, lng: 28.2 }), true);
});

test("the administrator's payment settings decide what a payment must include", () => {
  const strict = { requireReference: true, requireProof: true }, relaxed = { requireReference: false, requireProof: false };
  assert.match(missingPaymentDetail({ method: "mtn_momo", reference: " ", settings: strict }), /reference/);
  assert.match(missingPaymentDetail({ method: "mtn_momo", reference: "MP1", settings: strict }), /proof/);
  assert.equal(missingPaymentDetail({ method: "mtn_momo", reference: "MP1", proof: {}, settings: strict }), "");
  assert.equal(missingPaymentDetail({ method: "mtn_momo", reference: "", settings: relaxed }), "");
  assert.match(missingPaymentDetail({ method: "mtn_momo", reference: "", settings: null }), /reference/);
  for (const method of ["cash", "cmt_wallet"]) assert.equal(missingPaymentDetail({ method, settings: strict }), "");
});

test("a delivery can be paid again only after its payment was rejected", () => {
  assert.ok(canResubmitDeliveryPayment({ status: "delivered", paymentStatus: "rejected" }));
  for (const paymentStatus of ["pending", "under_review", "approved", "refunded"]) assert.ok(!canResubmitDeliveryPayment({ status: "delivered", paymentStatus }));
  assert.ok(!canResubmitDeliveryPayment({ status: "cancelled", paymentStatus: "rejected" }));
});
