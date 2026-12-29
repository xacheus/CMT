import { test } from "node:test";
import assert from "node:assert/strict";
import {
  driverBalance, driverEarning, splitWalletAmount, splitCashAmount, walletEffect,
} from "../src/lib/money.js";

test("splitWalletAmount debits only the wallet portion of a partial wallet payment", () => {
  assert.equal(splitWalletAmount({ amount: 150, walletAmount: 100 }), 100);
  assert.equal(splitWalletAmount({ amount: 150 }), 150, "a full wallet payment debits everything");
  assert.equal(splitWalletAmount({ amount: 150, walletAmount: 999 }), 150, "a walletAmount above the payment is ignored");
  assert.equal(splitWalletAmount({ amount: 150, walletAmount: -5 }), 150, "a negative walletAmount is ignored");
  assert.equal(splitWalletAmount(null), 0);
});

test("splitCashAmount reads only a real cash secondary", () => {
  assert.equal(splitCashAmount({ amount: 150, secondaryMethod: "cash", secondaryAmount: 50 }), 50);
  assert.equal(splitCashAmount({ amount: 150, secondaryMethod: "mtn_momo", secondaryAmount: 50 }), 0);
  assert.equal(splitCashAmount({ amount: 150, secondaryMethod: "cash", secondaryAmount: 500 }), 0, "more than the payment is refused");
});

test("walletEffect for an approved partial wallet payment debits the wallet portion only", () => {
  const effect = walletEffect({ method: "cmt_wallet", amount: 150, walletAmount: 100, secondaryMethod: "cash", secondaryAmount: 50, status: "pending" }, "approved");
  assert.deepEqual(effect, { delta: -100, type: "trip_payment" });
  assert.equal(walletEffect({ method: "cmt_wallet", amount: 150, walletAmount: 100, status: "approved" }, "approved"), null, "an already-approved payment never debits twice");
  assert.equal(walletEffect({ method: "mtn_momo", amount: 150 }, "approved"), null, "a mobile-money approval never touches the wallet");
});

test("driverEarning separates the cash remainder a driver holds on a split wallet job", () => {
  const job = {
    fare: 150, commission: 22.5, paymentMethod: "cmt_wallet",
    secondaryMethod: "cash", secondaryAmount: 50, paymentStatus: "approved",
  };
  const earning = driverEarning(job);
  assert.equal(earning.gross, 150);
  assert.equal(earning.net, 127.5);
  assert.equal(earning.cashHeld, 50, "the driver already holds their cash share");
  assert.equal(earning.digital, 77.5, "only the remainder is credited digitally");
});

test("driverBalance credits split jobs with the digital remainder only", () => {
  const rides = [{
    status: "completed", fare: 150, commission: 22.5, paymentMethod: "cmt_wallet",
    secondaryMethod: "cash", secondaryAmount: 50, paymentStatus: "approved",
  }];
  const balance = driverBalance({ rides, deliveries: [], withdrawals: [] });
  assert.equal(balance.credited, 77.5, "the cash portion is not paid out again digitally");
  assert.equal(balance.cashHeld, 50);
  assert.equal(balance.balance, 77.5);
  assert.equal(balance.available, 77.5);
  assert.equal(balance.owedOnCash, 0, "the driver owes CMT nothing on their own cash share");
});

test("an awaiting (unapproved) split payment shows the digital remainder as pending, not payable", () => {
  const rides = [{
    status: "completed", fare: 150, commission: 22.5, paymentMethod: "cmt_wallet",
    secondaryMethod: "cash", secondaryAmount: 50, paymentStatus: "pending",
  }];
  const balance = driverBalance({ rides, deliveries: [], withdrawals: [] });
  assert.equal(balance.awaiting, 77.5);
  assert.equal(balance.credited, 0);
  assert.equal(balance.available, 0);
});

test("pure cash and full wallet jobs keep their existing accounting (no regression)", () => {
  const cashJob = driverEarning({ fare: 100, commission: 15, paymentMethod: "cash", paymentStatus: "approved" });
  assert.equal(cashJob.cashHeld, 0, "a cash job holds the whole fare, not a split");
  const cashBalance = driverBalance({ rides: [{ status: "completed", fare: 100, commission: 15, paymentMethod: "cash", paymentStatus: "approved" }], deliveries: [], withdrawals: [] });
  assert.equal(cashBalance.owedOnCash, 15, "the cash job's commission is still owed to CMT");
  const walletBalance = driverBalance({ rides: [{ status: "completed", fare: 100, commission: 15, paymentMethod: "cmt_wallet", paymentStatus: "approved" }], deliveries: [], withdrawals: [] });
  assert.equal(walletBalance.credited, 85, "a full wallet job credits the whole net");
  assert.equal(walletBalance.cashHeld, 0);
});

test("mixed job histories combine correctly", () => {
  const balance = driverBalance({
    rides: [
      { status: "completed", fare: 200, commission: 30, paymentMethod: "cmt_wallet", paymentStatus: "approved" },
      { status: "completed", fare: 120, commission: 18, paymentMethod: "cmt_wallet", secondaryMethod: "cash", secondaryAmount: 20, paymentStatus: "approved" },
      { status: "completed", fare: 90, commission: 13.5, paymentMethod: "cash", paymentStatus: "approved" },
    ],
    deliveries: [],
    withdrawals: [{ status: "pending", amount: 50 }],
  });
  // credited: 170 (full wallet) + 82 (120-18 net, minus 20 held) = 252
  // owedOnCash: 13.5; pending withdrawal: 50
  assert.equal(balance.credited, 252);
  assert.equal(balance.cashHeld, 20);
  assert.equal(balance.owedOnCash, 13.5);
  assert.equal(balance.balance, 238.5);
  assert.equal(balance.available, 188.5);
});
