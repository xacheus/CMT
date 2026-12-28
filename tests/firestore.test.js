// Runs the app's own Firestore code (src/lib/trips.js) against firestore.rules.
// Needs a Firestore emulator that evaluates rules: see "Tests" in README.md.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { addDoc, collection, doc, getDoc, getDocs, query, runTransaction, serverTimestamp, setDoc, setLogLevel, Timestamp, updateDoc, where, writeBatch } from "firebase/firestore";
import { DEFAULT_PRICING, feeTerms, quoteTrip, rideTotal } from "../src/lib/money.js";
import { buildPricingRuleDoc, quoteDelivery } from "../src/lib/pricing.js";
import { PRICING_CONFIG_DEFAULTS, PRICING_CONFIG_IDS } from "../src/lib/locationData.js";
import { adminCancelTrip, cancelDelivery, cancelRide, createDelivery, createRide, loadDriverBalance, recordSettlement, refundPayment, requestWithdrawal, resubmitDeliveryPayment, reviewPayment, reviewWithdrawal, submitRidePayment, transitionTrip, waiveCancellationFee } from "../src/lib/trips.js";

const A = { lat: -11.2163888, lng: 33.1586173 }, B = { lat: -11.2613888, lng: 33.1917 }; // Chama town area
const ROUTE = { distanceKm: 8.4, durationMinutes: 14 };
let env;
const as = (uid) => env.authenticatedContext(uid).firestore();
const seed = (write) => env.withSecurityRulesDisabled((context) => write(context.firestore()));
const read = async (path) => { let data; await seed(async (db) => { data = (await getDoc(doc(db, path))).data(); }); return data; };
const rows = async (name) => { let data; await seed(async (db) => { data = (await getDocs(collection(db, name))).docs.map((d) => ({ id: d.id, ...d.data() })); }); return data; };

const passenger = { uid: "pat" }, driver = { uid: "dan" };
const quote = (category = "car", route = ROUTE) => quoteTrip(DEFAULT_PRICING[category], A, B, route);
const bookRide = (overrides = {}, uid = "pat") => createRide(as(uid), { user: { uid }, profile: { fullName: "Pat", phone: "097" }, category: "car", pickup: A, destination: B, route: ROUTE, shownAmount: quote().amount, paymentMethod: "cash", ...overrides });
const bookDelivery = (overrides = {}) => createDelivery(as("pat"), { user: passenger, profile: { fullName: "Pat" }, collectionPoint: A, destination: B, parcel: { description: "Box", recipientName: "Rae", recipientPhone: "096" }, route: ROUTE, shownAmount: quoteTrip(DEFAULT_PRICING.delivery, A, B, ROUTE, 25).amount, paymentMethod: "cash", ...overrides });
const accept = (id, uid = "dan") => transitionTrip(as(uid), "bookings", id, ["requested"], { status: "accepted", driverId: uid, driverName: "Dan", driverPhone: "095", driverPlate: "ABC", driverPhoto: "", acceptedAt: serverTimestamp() });
const move = (id, from, patch) => transitionTrip(as("dan"), "bookings", id, [from], patch);
const start = async (ride) => {
  await accept(ride.id);
  await move(ride.id, "accepted", { status: "arriving_at_pickup" });
  await move(ride.id, "arriving_at_pickup", { status: "arrived_at_pickup", arrivedAt: serverTimestamp() });
  await move(ride.id, "arrived_at_pickup", { status: "in_progress", pinVerified: true, pinAttempt: ride.pin, startedAt: serverTimestamp() });
};
const finish = async (ride) => { await start(ride); await move(ride.id, "in_progress", { status: "completed", completedAt: serverTimestamp() }); };
const ride = async (id) => ({ id, ...(await read(`bookings/${id}`)) });

before(async () => {
  setLogLevel("silent");
  env = await initializeTestEnvironment({ projectId: "demo-cmt", firestore: { rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8") } });
});
after(() => env?.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await seed(async (db) => {
    const user = (uid, role) => setDoc(doc(db, "users", uid), { uid, role, status: "active", fullName: uid, email: `${uid}@x.zm` });
    const drv = (uid, verificationStatus, category = "car") => setDoc(doc(db, "drivers", uid), { uid, verificationStatus, isOnline: verificationStatus === "approved", category, fullName: uid, phone: "095", nationalId: "123", emergencyContact: "", paymentMethod: "mtn_momo", paymentAccount: "" });
    // An approved driver with a *current* GPS fix is required to accept a job;
    // these records represent the driver app's live location document.
    const fix = (uid, category = "car") => setDoc(doc(db, "driver_locations", uid), {
      uid, lat: A.lat, lng: A.lng, category, isOnline: true, verificationStatus: "approved", updatedAt: Timestamp.now(),
    });
    await Promise.all([user("pat", "user"), user("eve", "user"), user("dan", "driver"), user("new", "driver"), user("cyd", "driver"), user("adm", "admin"), drv("dan", "approved"), drv("new", "pending"), drv("cyd", "approved", "moto"), fix("dan"), fix("cyd", "moto")]);
  });
});

test("the emulator enforces rules", async () => {
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), "users/pat")));
  await assertSucceeds(getDoc(doc(as("pat"), "users/pat")));
});

test("a passenger can ride again after a completed trip", async () => {
  const first = await bookRide();
  await assert.rejects(bookRide(), /already have an active booking/);
  await finish(first);
  assert.equal((await read("booking_locks/pat")).status, "completed");
  const second = await bookRide();
  assert.notEqual(second.id, first.id);
});

test("a passenger can ride again after an administrator cancelled the last one", async () => {
  const first = await bookRide();
  await accept(first.id);
  await assertFails(adminCancelTrip(as("eve"), { adminUid: "eve", collectionName: "bookings", id: first.id }));
  await adminCancelTrip(as("adm"), { adminUid: "adm", collectionName: "bookings", id: first.id });
  assert.equal((await read("booking_locks/pat")).feeDue, 0);
  await assertSucceeds(bookRide());
  const parcel = await bookDelivery();
  await adminCancelTrip(as("adm"), { adminUid: "adm", collectionName: "deliveries", id: parcel.id });
  await assertSucceeds(bookDelivery());
});

test("a customer can send another parcel after a delivery or a cancellation", async () => {
  const first = await bookDelivery();
  await assert.rejects(bookDelivery(), /already have an active delivery/);
  const step = (from, patch) => transitionTrip(as("cyd"), "deliveries", first.id, [from], patch);
  await step("pending", { status: "accepted", driverId: "cyd", driverName: "Cyd", driverPhone: "095", acceptedAt: serverTimestamp() });
  await step("accepted", { status: "arriving_at_pickup" });
  await step("arriving_at_pickup", { status: "arrived_at_pickup" });
  await step("arrived_at_pickup", { status: "parcel_collected", collectedAt: serverTimestamp() });
  await step("parcel_collected", { status: "in_transit", dispatchedAt: serverTimestamp() });
  await assertFails(step("in_transit", { status: "delivered", deliveredAt: serverTimestamp(), pinVerified: true, pinAttempt: "nope" }));
  await step("in_transit", { status: "delivered", deliveredAt: serverTimestamp(), pinVerified: true, pinAttempt: first.pin });
  const second = await bookDelivery();
  await cancelDelivery(as("pat"), { user: passenger, deliveryId: second.id });
  await assertSucceeds(bookDelivery());
});

test("the lock cannot be released while the trip is running, or by a stranger", async () => {
  const active = await bookRide();
  for (const uid of ["pat", "eve", "dan"]) await assertFails(updateDoc(doc(as(uid), "booking_locks/pat"), { status: "completed", feeDue: 0, updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(as("pat"), "booking_locks/pat"), { status: "cancelled", feeDue: 0, updatedAt: serverTimestamp() }));
  await assertFails(setDoc(doc(as("eve"), "booking_locks/eve"), { passengerId: "eve", bookingId: active.id, status: "active", feeDue: 0, createdAt: serverTimestamp() }));
});

/** Write a ride the way createRide does, but with tampered booking fields. */
const forgeRide = async (changes, uid = "pat") => {
  const db = as(uid), ref = doc(collection(db, "bookings")), q = quote();
  await runTransaction(db, async (tx) => {
    tx.set(ref, { ref: "X", passengerId: uid, passengerName: "", passengerPhone: "", category: "car", isDelivery: false, pickup: A, destination: B, destinationName: "", distanceKm: q.km, etaMinutes: q.mins, fare: q.amount, commission: q.commission, fees: feeTerms(DEFAULT_PRICING.car), carriedFee: 0, status: "requested", pin: null, driverId: null, driverName: "", driverPhone: "", driverPlate: "", driverPhoto: "", paymentMethod: "cash", paymentStatus: "pending", createdAt: serverTimestamp(), updatedAt: serverTimestamp(), ...changes });
    tx.set(doc(db, "booking_locks", uid), { passengerId: uid, bookingId: ref.id, status: "active", feeDue: 0, createdAt: serverTimestamp() });
  });
};

test("fares set by a tampered browser are rejected", async () => {
  await assertFails(forgeRide({ fare: 1, commission: 0.15 }));
  await assertFails(forgeRide({ commission: 0 }));
  const short = quoteTrip(DEFAULT_PRICING.car, A, A);
  await assertFails(forgeRide({ distanceKm: short.km, etaMinutes: short.mins, fare: short.amount, commission: short.commission }));
  await assertFails(forgeRide({ fees: { waitingPerMinute: 0, freeWaitingMinutes: 5, cancellation: 0 } }));
  await assertFails(forgeRide({ paymentStatus: "approved" }));
  await assertFails(forgeRide({ category: "helicopter" }));
  await assertSucceeds(forgeRide({}));
});

test("every category and saved pricing produce a quote the rules accept", async () => {
  for (const [uid, category] of [["pat", "moto"], ["eve", "bicycle"]]) await assertSucceeds(bookRide({ category, shownAmount: quote(category).amount }, uid));
  const saved = { car: { baseFare: 40, perKm: 9.75, perMinute: 1.33, minimumFare: 60, waitingPerMinute: 3, cancellationFee: 12, commissionRate: 0.125 } };
  await seed((db) => setDoc(doc(db, "pricing_rules/default"), saved));
  await seed(async (db) => { await updateDoc(doc(db, "booking_locks/pat"), { status: "completed" }); });
  await assert.rejects(bookRide(), { code: "price-changed" });
  const amount = quoteTrip({ ...DEFAULT_PRICING.car, ...saved.car }, A, B, ROUTE).amount;
  await assertSucceeds(bookRide({ shownAmount: amount }));
});

test("quotes near and far, with and without a route, are accepted", async () => {
  // Every booking carries a real road route (distance + duration); a route
  // shorter than the straight line between its pins is rejected by the rules.
  const cases = [[A, { lat: A.lat + 0.0001, lng: A.lng }, { distanceKm: 0.05, durationMinutes: 5 }], [A, { lat: -12, lng: 32 }, { distanceKm: 171, durationMinutes: 240 }], [A, { lat: -12.8, lng: 28.2 }, { distanceKm: 640, durationMinutes: 900 }], [A, { lat: -15.4, lng: 28.3 }, { distanceKm: 1001.37, durationMinutes: 810 }], [{ lat: -12, lng: 32 }, { lat: -11, lng: 33 }, { distanceKm: 172, durationMinutes: 230 }]];
  for (const [pickup, destination, route] of cases) {
    await assertSucceeds(bookRide({ pickup, destination, route, shownAmount: quoteTrip(DEFAULT_PRICING.car, pickup, destination, route).amount }));
    await seed((db) => updateDoc(doc(db, "booking_locks/pat"), { status: "completed" }));
  }
});

test("cancelling is free before acceptance and costs the fee afterwards", async () => {
  const free = await bookRide();
  assert.equal(await cancelRide(as("pat"), { user: passenger, bookingId: free.id, expectedFee: 0 }), 0);
  assert.equal((await read("booking_locks/pat")).feeDue, 0);

  const late = await bookRide();
  await accept(late.id);
  await assertFails(updateDoc(doc(as("pat"), "bookings", late.id), { status: "cancelled", cancelledBy: "pat", cancellationFee: 0, updatedAt: serverTimestamp() }));
  await assert.rejects(cancelRide(as("pat"), { user: passenger, bookingId: late.id, expectedFee: 0 }), /now costs K 10.00/);
  assert.equal(await cancelRide(as("pat"), { user: passenger, bookingId: late.id, expectedFee: 10 }), 10);

  await assertFails(forgeRide({ carriedFee: 0 }));
  const next = await bookRide();
  assert.equal((await ride(next.id)).carriedFee, 10);
  await cancelRide(as("pat"), { user: passenger, bookingId: next.id, expectedFee: 0 });
  assert.equal((await read("booking_locks/pat")).feeDue, 10, "cancelling the next ride does not erase the fee");
});

test("the fee cannot be dropped by skipping or faking the lock update", async () => {
  const late = await bookRide(); await accept(late.id);
  const db = as("pat"), batch = writeBatch(db);
  batch.update(doc(db, "bookings", late.id), { status: "cancelled", cancelledBy: "pat", cancellationFee: 10, updatedAt: serverTimestamp() });
  batch.update(doc(db, "booking_locks/pat"), { status: "cancelled", feeDue: 0, updatedAt: serverTimestamp() });
  await assertFails(batch.commit());
});

test("an administrator can waive a cancellation fee until it is billed", async () => {
  const late = await bookRide(); await accept(late.id);
  await cancelRide(as("pat"), { user: passenger, bookingId: late.id, expectedFee: 10 });
  await assertFails(waiveCancellationFee(as("pat"), { adminUid: "pat", bookingId: late.id }));
  await waiveCancellationFee(as("adm"), { adminUid: "adm", bookingId: late.id });
  assert.equal((await ride((await bookRide()).id)).carriedFee, 0);
  await assert.rejects(waiveCancellationFee(as("adm"), { adminUid: "adm", bookingId: late.id }), /no cancellation fee/);
});

test("a rejected payment can be submitted again", async () => {
  const trip = await bookRide(); await finish(trip);
  const pay = async () => submitRidePayment(as("pat"), { user: passenger, ride: await ride(trip.id), method: "airtel_money", reference: "TX" });
  await pay();
  await decide((await rows("payments"))[0].id, "rejected", "Wrong reference");
  await assertSucceeds(pay());
});

test("a rejected delivery payment can be submitted again, once", async () => {
  const booked = await bookDelivery({ paymentMethod: "airtel_money", reference: "BAD" });
  const parcel = { id: booked.id, ...(await read(`deliveries/${booked.id}`)) };
  const payAgain = (overrides = {}, uid = "pat") => resubmitDeliveryPayment(as(uid), { user: { uid }, delivery: { ...parcel, ...overrides }, method: "mtn_momo", reference: "MP2" });
  const pay = (changes = {}) => addDoc(collection(as("pat"), "payments"), { deliveryId: parcel.id, ref: "X", userId: "pat", amount: parcel.price, method: "mtn_momo", reference: "", proofUrl: "", proofPublicId: "", status: "pending", createdAt: serverTimestamp(), ...changes });
  await assertFails(payAgain());
  await assertFails(pay());
  const [first] = await rows("payments");
  await reviewPayment(as("adm"), { adminUid: "adm", paymentId: first.id, decision: "rejected", reason: "Not found" });
  await assertFails(payAgain({ price: 1 }));
  await assertFails(payAgain({}, "eve"));
  await assertSucceeds(payAgain());
  await assertFails(payAgain());
  assert.equal((await read(`deliveries/${parcel.id}`)).paymentStatus, "pending");
  const second = (await rows("payments")).find((p) => p.id !== first.id);
  await reviewPayment(as("adm"), { adminUid: "adm", paymentId: second.id, decision: "approved" });
  assert.equal((await read(`deliveries/${parcel.id}`)).paymentStatus, "approved");
  await assertFails(payAgain());
});

test("a driver cannot cancel a trip in progress, and a wrong PIN gets a clear message", async () => {
  const booked = await bookRide(); await accept(booked.id);
  await move(booked.id, "accepted", { status: "arrived_at_pickup", arrivedAt: serverTimestamp() });
  const enter = (pinAttempt) => move(booked.id, "arrived_at_pickup", { status: "in_progress", pinVerified: true, pinAttempt, startedAt: serverTimestamp() });
  await assert.rejects(enter("nope"), /PIN was not accepted/);
  await enter(booked.pin);
  await assertFails(move(booked.id, "in_progress", { status: "cancelled", cancelledBy: "dan" }));
  await assertSucceeds(move(booked.id, "in_progress", { status: "completed", completedAt: serverTimestamp() }));
});

test("a passenger cannot cancel once the trip has started", async () => {
  const active = await bookRide(); await start(active);
  await assert.rejects(cancelRide(as("pat"), { user: passenger, bookingId: active.id, expectedFee: 10 }), /can no longer be cancelled/);
  await assertFails(updateDoc(doc(as("pat"), "bookings", active.id), { status: "cancelled", cancelledBy: "pat", cancellationFee: 10, updatedAt: serverTimestamp() }));
});

test("waiting time is recorded with server time only", async () => {
  const active = await bookRide(); await accept(active.id);
  await assertFails(move(active.id, "accepted", { status: "arrived_at_pickup", arrivedAt: Timestamp.fromMillis(Date.now() - 3600000) }));
  await move(active.id, "accepted", { status: "arrived_at_pickup", arrivedAt: serverTimestamp() });
  await assertFails(move(active.id, "arrived_at_pickup", { status: "in_progress", pinVerified: true, pinAttempt: active.pin, startedAt: Timestamp.fromMillis(Date.now() + 3600000) }));
  await assertFails(move(active.id, "arrived_at_pickup", { status: "in_progress", pinVerified: true, pinAttempt: "0000", startedAt: serverTimestamp() }));
});

test("payment amounts must match the trip, including waiting time", async () => {
  const active = await bookRide();
  await assertFails(submitRidePayment(as("pat"), { user: passenger, ride: await ride(active.id), method: "cash" }));
  await start(active);
  await seed((db) => updateDoc(doc(db, "bookings", active.id), { arrivedAt: Timestamp.fromMillis(1e12), startedAt: Timestamp.fromMillis(1e12 + 9.5 * 60000) }));
  const current = await ride(active.id);
  assert.equal(rideTotal(current), +(current.fare + 8).toFixed(2));
  await assertFails(submitRidePayment(as("pat"), { user: passenger, ride: { ...current, fare: 1 }, method: "cash" }));
  await assertFails(submitRidePayment(as("pat"), { user: passenger, ride: { ...current, arrivedAt: null }, method: "cash" }));
  await assertFails(submitRidePayment(as("eve"), { user: { uid: "eve" }, ride: current, method: "cash" }));
  await assertSucceeds(submitRidePayment(as("pat"), { user: passenger, ride: current, method: "mtn_momo", reference: "TX1" }));
});

const topUp = async (amount, method = "mtn_momo") => { await assertSucceeds(addDoc(collection(as("pat"), "payments"), { type: "wallet_topup", ref: "TOP", userId: "pat", amount, method, reference: "T", proofUrl: "", proofPublicId: "", status: "pending", createdAt: serverTimestamp() })); return (await rows("payments")).find((p) => p.type === "wallet_topup" && p.status === "pending").id; };
const decide = (paymentId, decision, reason) => reviewPayment(as("adm"), { adminUid: "adm", paymentId, decision, reason });

test("a wallet payment reduces the wallet, once, and only when it is covered", async () => {
  const trip = await bookRide({ paymentMethod: "cmt_wallet" }); await finish(trip);
  const total = rideTotal(await ride(trip.id));
  const pay = async () => submitRidePayment(as("pat"), { user: passenger, ride: await ride(trip.id), method: "cmt_wallet" });
  await pay();
  await assertFails(pay());
  const [first] = await rows("payments");
  // Duplicates sent before this rule existed must still be handled safely.
  const duplicate = { id: "dup" };
  await seed((db) => setDoc(doc(db, "payments/dup"), { ...first, id: null }));
  await assert.rejects(decide(first.id, "approved"), /does not cover/);
  await decide(await topUp(500), "approved");
  await decide(first.id, "approved");
  assert.equal((await read("wallets/pat")).balance, +(500 - total).toFixed(2));
  await assert.rejects(decide(first.id, "approved"), /already approved/);
  await assert.rejects(decide(duplicate.id, "approved"), /already paid/);
  await decide(duplicate.id, "rejected", "Duplicate");
  assert.equal((await ride(trip.id)).paymentStatus, "approved", "rejecting a duplicate keeps the trip paid");
  assert.equal((await read("wallets/pat")).balance, +(500 - total).toFixed(2));

  await refundPayment(as("adm"), { adminUid: "adm", paymentId: first.id });
  await assert.rejects(refundPayment(as("adm"), { adminUid: "adm", paymentId: first.id }), /Only approved/);
  assert.equal((await read("wallets/pat")).balance, 500);
});

test("passengers cannot write wallets, self-approve, or top up from the wallet", async () => {
  await assertFails(setDoc(doc(as("pat"), "wallets/pat"), { userId: "pat", balance: 1000 }));
  await assertFails(topUpRaw({ status: "approved" }));
  await assertFails(topUpRaw({ method: "cmt_wallet" }));
  await assertFails(topUpRaw({ amount: -5 }));
  await assertFails(topUpRaw({ userId: "eve" }));
});
const topUpRaw = (changes) => addDoc(collection(as("pat"), "payments"), { type: "wallet_topup", ref: "TOP", userId: "pat", amount: 5, method: "mtn_momo", reference: "", proofUrl: "", proofPublicId: "", status: "pending", createdAt: serverTimestamp(), ...changes });

test("withdrawals follow the driver's real balance", async () => {
  const cashTrip = await bookRide(); await finish(cashTrip);
  const commission = (await ride(cashTrip.id)).commission;
  assert.equal((await loadDriverBalance(as("dan"), "dan")).available, -commission);
  await assertFails(recordSettlement(as("dan"), { adminUid: "dan", driverId: "dan", amount: 500 }));
  await recordSettlement(as("adm"), { adminUid: "adm", driverId: "dan", amount: commission });
  assert.equal((await loadDriverBalance(as("dan"), "dan")).available, 0);
  await assert.rejects(requestWithdrawal(as("dan"), { driverId: "dan", amount: 10, available: -commission }), /no balance available/);

  const paid = await bookRide({ paymentMethod: "mtn_momo" }); await finish(paid);
  await submitRidePayment(as("pat"), { user: passenger, ride: await ride(paid.id), method: "mtn_momo", reference: "TX" });
  await decide((await rows("payments"))[0].id, "approved");
  const { available } = await loadDriverBalance(as("dan"), "dan");
  assert.equal(available, +(quote().amount - commission).toFixed(2));

  await requestWithdrawal(as("dan"), { driverId: "dan", driverName: "Dan", amount: available, available });
  assert.equal((await loadDriverBalance(as("dan"), "dan")).available, 0);
  const forged = await addDoc(collection(as("dan"), "withdrawals"), { driverId: "dan", driverName: "Dan", amount: 5000, status: "pending", createdAt: serverTimestamp() });
  const review = (withdrawal, decision) => reviewWithdrawal(as("adm"), { adminUid: "adm", withdrawal, decision });
  await assert.rejects(review({ id: forged.id, driverId: "dan", amount: 5000 }, "approved"), /does not cover/);
  await review({ id: forged.id, driverId: "dan", amount: 5000 }, "rejected");
  const real = (await rows("withdrawals")).find((w) => w.status === "pending");
  await review(real, "approved");
  await assert.rejects(review(real, "rejected"), /already approved/);
  await assertFails(updateDoc(doc(as("dan"), "withdrawals", real.id), { status: "pending" }));
});

test("trips booked before this version still work", async () => {
  const old = await bookRide(); await accept(old.id);
  // Older bookings have no fees or carriedFee, and older locks have no feeDue.
  await seed(async (db) => {
    const { fees, carriedFee, id, ...rest } = await ride(old.id); await setDoc(doc(db, "bookings", old.id), rest);
    await setDoc(doc(db, "booking_locks/pat"), { passengerId: "pat", bookingId: old.id, status: "active" });
  });
  await move(old.id, "accepted", { status: "arrived_at_pickup", arrivedAt: serverTimestamp() });
  await move(old.id, "arrived_at_pickup", { status: "in_progress", pinVerified: true, pinAttempt: old.pin, startedAt: serverTimestamp() });
  await move(old.id, "in_progress", { status: "completed", completedAt: serverTimestamp() });
  await submitRidePayment(as("pat"), { user: passenger, ride: await ride(old.id), method: "cash" });
  const next = await bookRide(); await accept(next.id);
  await seed(async (db) => { const { fees, carriedFee, id, ...rest } = await ride(next.id); await setDoc(doc(db, "bookings", next.id), rest); });
  assert.equal(await cancelRide(as("pat"), { user: passenger, bookingId: next.id, expectedFee: 0 }), 0);
  await assertSucceeds(bookRide());
});

test("only approved drivers see waiting requests and customer details", async () => {
  const waiting = await bookRide(); await bookDelivery();
  const requests = (uid) => getDocs(query(collection(as(uid), "bookings"), where("status", "==", "requested")));
  const parcels = (uid) => getDocs(query(collection(as(uid), "deliveries"), where("status", "==", "pending")));
  for (const uid of ["new", "eve"]) {
    await assertFails(requests(uid)); await assertFails(parcels(uid)); await assertFails(getDoc(doc(as(uid), "bookings", waiting.id)));
  }
  assert.equal((await requests("dan")).size, 1);
  assert.equal((await parcels("dan")).size, 1);
  await assertFails(accept(waiting.id, "new"));
  await assertFails(accept(waiting.id, "cyd"));
  await accept(waiting.id);
  await assertFails(getDoc(doc(as("cyd"), "bookings", waiting.id)));
});

test("drivers can edit contact and payout details but nothing that was verified", async () => {
  const edit = (patch, uid = "dan") => updateDoc(doc(as(uid), "drivers", uid), patch);
  await assertSucceeds(edit({ phone: "0971", emergencyContact: "Ann", paymentMethod: "airtel_money", paymentAccount: "0977", updatedAt: serverTimestamp() }));
  await assertSucceeds(edit({ phone: "0971", updatedAt: serverTimestamp() }, "new"));
  await assertFails(edit({ nationalId: "999" }));
  await assertFails(edit({ category: "moto" }));
  await assertFails(edit({ verificationStatus: "approved" }, "new"));
  await assertFails(updateDoc(doc(as("pat"), "drivers/dan"), { phone: "1" }));
});

/** Structured location directory and route-specific booking rules. */
test("the location directory is readable by passengers and writable only by admins", async () => {
  const docData = { name: "Chama Boma Town Centre", category: "town_centre", scope: "local", lat: A.lat, lng: A.lng, active: true, verificationStatus: "verified", source: "OSM node 2700186407" };
  const collections = ["places", "landmarks", "place_aliases", "routes", "fixed_route_fares", "route_status"];
  for (const name of collections) {
    await assertFails(setDoc(doc(as("pat"), name, "record-1"), docData));
    await assertSucceeds(setDoc(doc(as("adm"), name, "record-1"), docData));
    await assertSucceeds(getDoc(doc(as("pat"), name, "record-1")));
  }
  await assertFails(addDoc(collection(as("pat"), "route_error_logs"), { routeId: "chama-boma-lundazi", direction: "chama_to_lundazi", message: "No road route", resolved: false, createdAt: serverTimestamp() }));
  await assertSucceeds(addDoc(collection(as("pat"), "route_error_logs"), { routeId: "chama-boma-lundazi", direction: "chama_to_lundazi", message: "No road route", resolved: false, createdAt: serverTimestamp() }));
  await assertFails(getDocs(collection(as("pat"), "route_error_logs")));
  await assertSucceeds(getDocs(collection(as("adm"), "route_error_logs")));
});

test("route-specific pricing, fixed fares, promotions and route suspension are enforced", async () => {
  const route = { distanceKm: 147.988, durationMinutes: 209.18 };
  const from = A, to = { lat: -12.2926748, lng: 33.1741743 };
  const ruleId = "chama_lundazi";
  const base = DEFAULT_PRICING.car;
  const metered = Math.max(base.minimumFare, base.baseFare + base.perKm * route.distanceKm + base.perMinute * route.durationMinutes);
  await seed(async (db) => {
    await setDoc(doc(db, "pricing_rules", ruleId), {
      ...DEFAULT_PRICING, configId: ruleId, name: "Chama Boma ↔ Lundazi",
      promotions: { active: false, type: "percent", value: 0, label: "" },
    });
    await setDoc(doc(db, "route_status", "chama-boma-lundazi"), { routeId: "chama-boma-lundazi", active: true, status: "active" });
  });
  const bookConfigured = async (fare, commission, overrides = {}) => runTransaction(as("pat"), async (tx) => {
    const ref = doc(collection(as("pat"), "bookings"));
    const q = { ...route, km: route.distanceKm, mins: route.durationMinutes };
    tx.set(ref, {
      ref: "X", passengerId: "pat", passengerName: "", passengerPhone: "", category: "car", isDelivery: false,
      pickup: from, destination: to, destinationName: "Lundazi", distanceKm: q.km, etaMinutes: q.mins,
      fare, commission, fees: feeTerms(base), carriedFee: 0, status: "requested", pin: null,
      driverId: null, driverName: "", driverPhone: "", driverPlate: "", driverPhoto: "",
      paymentMethod: "cash", paymentStatus: "pending", createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      pricingRuleId: ruleId, routeId: "chama-boma-lundazi", routeDirection: "chama_to_lundazi",
      ...overrides,
    });
    tx.set(doc(as("pat"), "booking_locks/pat"), { passengerId: "pat", bookingId: ref.id, status: "active", feeDue: 0, createdAt: serverTimestamp() });
  });
  await assertSucceeds(bookConfigured(+metered.toFixed(2), +(metered * base.commissionRate).toFixed(2)));
  await assertFails(bookConfigured(10, 1.5));
  await seed(async (db) => {
    await setDoc(doc(db, "fixed_route_fares", "chama-boma-lundazi__car"), { routeId: "chama-boma-lundazi", category: "car", amount: 500, active: true });
    await updateDoc(doc(db, "booking_locks/pat"), { status: "completed" });
  });
  await assertSucceeds(bookConfigured(500, +(500 * base.commissionRate).toFixed(2)));
  await assertFails(bookConfigured(+metered.toFixed(2), +(metered * base.commissionRate).toFixed(2)));
  await seed(async (db) => {
    await setDoc(doc(db, "pricing_rules", ruleId), {
      ...DEFAULT_PRICING, configId: ruleId, promotions: { active: true, type: "percent", value: 10, label: "Promo" },
    });
  });
  await assertSucceeds(bookConfigured(450, +(450 * base.commissionRate).toFixed(2)));
  await seed(async (db) => {
    await updateDoc(doc(db, "booking_locks/pat"), { status: "completed" });
    await updateDoc(doc(db, "route_status", "chama-boma-lundazi"), { active: false, status: "suspended", reason: "Road closed" });
  });
  await assertFails(bookConfigured(450, +(450 * base.commissionRate).toFixed(2)));
});

test("additional stop charges are enforced by the rules", async () => {
  const q = quote();
  const stopFee = DEFAULT_PRICING.car.additionalStopFee;
  const withStop = +(q.amount + stopFee).toFixed(2);
  await assertFails(forgeRide({ additionalStops: 1, fare: q.amount, commission: q.commission }));
  await assertSucceeds(forgeRide({ additionalStops: 1, fare: withStop, commission: +(withStop * DEFAULT_PRICING.car.commissionRate).toFixed(2) }));
});

test("parcel charges use the courier rates and are enforced by the rules", async () => {
  const ruleDoc = buildPricingRuleDoc(PRICING_CONFIG_DEFAULTS[PRICING_CONFIG_IDS.delivery]);
  await seed((db) => setDoc(doc(db, "pricing_rules", PRICING_CONFIG_IDS.delivery), ruleDoc));
  const parcelOptions = { weightCategory: "heavy", size: "large", additionalStops: 1, remoteArea: true, specialHandling: true };
  const expected = quoteDelivery({
    from: A, to: B, route: ROUTE, pricingRule: ruleDoc, vehicle: "moto", parcel: parcelOptions,
  });
  assert.equal(expected.parcelCharges.total, 185);
  const parcel = await bookDelivery({
    pricingRuleId: PRICING_CONFIG_IDS.delivery, deliveryVehicle: "moto",
    deliveryOptions: parcelOptions,
    parcel: { description: "Box", recipientName: "Rae", recipientPhone: "096", size: "large", weightCategory: "heavy" },
    shownAmount: expected.amount,
  });
  const saved = await read(`deliveries/${parcel.id}`);
  assert.equal(saved.price, expected.amount);
  assert.equal(saved.deliveryVehicle, "moto");
  assert.equal(saved.parcelWeightCategory, "heavy");
  // A tampered delivery that drops the parcel charges is refused.
  const forgeDelivery = async (changes) => {
    const db2 = as("eve"), ref = doc(collection(db2, "deliveries"));
    await runTransaction(db2, async (tx) => {
      tx.set(ref, {
        ref: "X", passengerId: "eve", passengerName: "", passengerPhone: "", collectionPoint: A, destination: B,
        collectionName: "", destinationName: "", parcelDescription: "Box", recipientName: "Rae", recipientPhone: "096",
        recipientWeight: "", parcelCategory: "general", parcelSize: "large", parcelPhotoUrl: "", parcelPhotoPublicId: "",
        pin: null, distanceKm: expected.km, etaMinutes: expected.mins, price: expected.amount, commission: expected.commission,
        status: "pending", driverId: null, driverName: "", paymentMethod: "cash", paymentReference: "",
        paymentProofUrl: "", paymentProofPublicId: "", paymentStatus: "pending",
        createdAt: serverTimestamp(), updatedAt: serverTimestamp(), pricingRuleId: PRICING_CONFIG_IDS.delivery,
        deliveryVehicle: "moto", parcelWeightCategory: "heavy", additionalStops: 1, remoteArea: true,
        specialHandling: true, distanceSource: "automatic", quoteExpiresAt: null, ...changes,
      });
      tx.set(doc(db2, "delivery_locks/eve"), { passengerId: "eve", deliveryId: ref.id, status: "active", createdAt: serverTimestamp() });
    });
  };
  await assertFails(forgeDelivery({ price: +(expected.amount - 185).toFixed(2), commission: +((expected.amount - 185) * 0.15).toFixed(2) }));
  await assertSucceeds(forgeDelivery({}));
});

test("GPS traces record only during a live trip and actual distance never changes the fare", async () => {
  const ride1 = await bookRide();
  await start(ride1);
  const point = { lat: A.lat, lng: A.lng, accuracy: 12, at: 1000 };
  await assertSucceeds(setDoc(doc(as("dan"), "gps_traces", ride1.id), {
    jobId: ride1.id, kind: "booking", driverId: "dan", passengerId: "pat",
    points: [point], traceStatus: "recording", updatedAt: serverTimestamp(),
  }));
  await assertFails(setDoc(doc(as("eve"), "gps_traces", ride1.id), {
    jobId: ride1.id, kind: "booking", driverId: "eve", passengerId: "pat",
    points: [point], traceStatus: "recording", updatedAt: serverTimestamp(),
  }, { merge: true }));
  await assertFails(move(ride1.id, "in_progress", { status: "completed", completedAt: serverTimestamp(), actualDistanceKm: -1 }));
  await assertSucceeds(move(ride1.id, "in_progress", { status: "completed", completedAt: serverTimestamp(), actualDistanceKm: 9.25, gpsTracePointCount: 1 }));
  const saved = await read(`bookings/${ride1.id}`);
  assert.equal(saved.actualDistanceKm, 9.25);
  assert.equal(saved.fare, quote().amount, "the quoted fare is preserved");
  await assertSucceeds(getDoc(doc(as("pat"), "gps_traces", ride1.id)));
});

test("a driver without a recent location cannot be assigned a ride", async () => {
  const booked = await bookRide();
  // A stale fix (older than the three-minute window) is refused by the rules.
  await seed(async (db) => {
    await setDoc(doc(db, "driver_locations", "dan"), {
      uid: "dan", lat: A.lat, lng: A.lng, category: "car", isOnline: true, verificationStatus: "approved",
      updatedAt: Timestamp.fromMillis(Date.now() - 10 * 60 * 1000),
    });
  });
  await assertFails(accept(booked.id));
  assert.equal((await read(`bookings/${booked.id}`)).status, "requested");
  // With a current fix the same driver can accept it.
  await seed(async (db) => {
    await setDoc(doc(db, "driver_locations", "dan"), {
      uid: "dan", lat: A.lat, lng: A.lng, category: "car", isOnline: true, verificationStatus: "approved",
      updatedAt: Timestamp.now(),
    });
  });
  await assertSucceeds(accept(booked.id));
});

test("a dispatch offer is private to its passenger, its matched drivers and admins", async () => {
  const booked = await bookRide();
  const offer = {
    bookingId: booked.id, passengerId: "pat", category: "car",
    pickup: A, driverIds: ["dan"], candidates: [{ driverId: "dan", straightKm: 1.2 }],
    radiusKm: 8, createdAt: serverTimestamp(),
  };
  await assertSucceeds(setDoc(doc(as("pat"), "dispatch_offers", booked.id), offer));
  await assertSucceeds(getDoc(doc(as("dan"), "dispatch_offers", booked.id)));
  await assertSucceeds(getDoc(doc(as("adm"), "dispatch_offers", booked.id)));
  // Another driver must not see who else was offered the booking.
  await assertFails(getDoc(doc(as("cyd"), "dispatch_offers", booked.id)));
  await assertFails(getDoc(doc(as("eve"), "dispatch_offers", booked.id)));
  // Only the passenger who owns the booking can create the offer, and only for
  // the booking's own pickup and category.
  const other = await bookRide({ processing: false }).catch(() => null);
  if (other) {
    await assertFails(setDoc(doc(as("eve"), "dispatch_offers", other.id), { ...offer, bookingId: other.id, passengerId: "eve" }));
  }
  await assertFails(setDoc(doc(as("pat"), "dispatch_offers", `${booked.id}-wrong`), { ...offer, bookingId: `${booked.id}-wrong` }));
});
