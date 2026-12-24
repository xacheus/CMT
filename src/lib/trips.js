// Every Firestore write that moves a trip or money. Each function receives the
// database, so tests/firestore.test.js runs exactly this code against firestore.rules.
import { addDoc, collection, doc, getDocFromServer, getDocsFromServer, query, runTransaction, serverTimestamp, where, writeBatch } from "firebase/firestore";
import { cancellationCharge, driverBalance, feeTerms, PASSENGER_CANCELLABLE, priceFor, quoteTrip, rideTotal, walletEffect } from "./money.js";
import { activeFixedFare, quoteJourney } from "./pricing.js";
import { isOnline } from "./network.js";
import { SERVICE_UNAVAILABLE } from "./offlineQueue.js";

/** Booking, trip-state and money writes always need a live service. */
function assertLiveService() {
  if (!isOnline()) throw new Error(SERVICE_UNAVAILABLE);
}

export const genRef = (p) => `${p}-${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
export const genPin = () => String(Math.floor(1000 + Math.random() * 9000));
const fmt = (n) => `K ${Number(n || 0).toFixed(2)}`;

/**
 * Quote again with the approved prices stored right now, so an old tab gets a
 * clear message. Firestore rules independently re-check the final amount.
 */
async function freshQuote(db, { category, from, to, route, shownAmount, pricingRuleId = null, routeId = null }) {
  if (!route || route.routeUnavailable || !Number.isFinite(Number(route.distanceKm)) || !Number.isFinite(Number(route.durationMinutes))) {
    throw new Error("A road route could not be calculated, so no fare can be confirmed. Try again or contact CMT support.");
  }
  if (routeId) {
    const statusSnap = await getDocFromServer(doc(db, "route_status", routeId));
    if (statusSnap.exists() && (statusSnap.data().active === false || statusSnap.data().status === "suspended")) {
      throw new Error(statusSnap.data().reason || "This inter-town route is temporarily suspended. Please try again later or contact CMT support.");
    }
  }
  if (pricingRuleId && pricingRuleId !== "default") {
    const snap = await getDocFromServer(doc(db, "pricing_rules", pricingRuleId));
    if (!snap.exists()) throw new Error("The approved pricing configuration for this journey is not available yet. Contact CMT support.");
    const fixedSnap = routeId
      ? await getDocFromServer(doc(db, "fixed_route_fares", `${routeId}__${category}`))
      : null;
    const quote = quoteJourney({
      from, to, route, category,
      pricingRule: snap.data(),
      fixedFare: fixedSnap?.exists() ? activeFixedFare([{ ...fixedSnap.data(), id: fixedSnap.id }], routeId, category) : null,
      averageKmh: category === "delivery" ? 25 : 30,
    });
    if (!quote) throw new Error("A road route could not be calculated, so no fare can be confirmed.");
    if (Math.abs(quote.amount - shownAmount) > 0.01) {
      throw Object.assign(new Error(`Prices have changed. The new price is ${fmt(quote.amount)}. Check it and confirm again.`), { code: "price-changed" });
    }
    return { price: null, quote };
  }
  const snap = await getDocFromServer(doc(db, "pricing_rules", "default"));
  const price = priceFor(snap.exists() ? snap.data() : null, category);
  const quote = quoteTrip(price, from, to, route, category === "delivery" ? 25 : 30);
  if (Math.abs(quote.amount - shownAmount) > 0.005) {
    throw Object.assign(new Error(`Prices have changed. The new price is ${fmt(quote.amount)}. Check it and confirm again.`), { code: "price-changed" });
  }
  return { price, quote };
}

export async function createRide(db, {
  user, profile, category, pickup, destination, destinationName = "", route, shownAmount, paymentMethod,
  pricingRuleId = null, routeId = null, routeDirection = "", fareBreakdown = null, routeSource = "",
  originPlaceId = null, destinationPlaceId = null,
}) {
  assertLiveService();
  const bookingRef = doc(collection(db, "bookings")), lockRef = doc(db, "booking_locks", user.uid);
  const ref = genRef("CMT"), pin = genPin();
  // A per-user lock makes double taps safe. It also remembers an unpaid
  // cancellation fee, which is added to the passenger's next ride.
  const { price, quote } = await freshQuote(db, {
    category, from: pickup, to: destination, route, shownAmount, pricingRuleId, routeId,
  });
  const fees = price ? feeTerms(price) : quote.fees;
  const total = await runTransaction(db, async (tx) => {
    const lock = await tx.get(lockRef);
    if (lock.exists() && lock.data().status === "active") throw new Error("You already have an active booking. Complete or cancel it first.");
    const carriedFee = lock.exists() ? lock.data().feeDue || 0 : 0;
    tx.set(bookingRef, {
      ref, passengerId: user.uid, passengerName: profile?.fullName || "", passengerPhone: profile?.phone || "", category, isDelivery: false,
      pickup, destination, destinationName, distanceKm: quote.km, etaMinutes: quote.mins,
      fare: quote.amount, commission: quote.commission, fees, carriedFee,
      status: "requested", pin: null, driverId: null, driverName: "", driverPhone: "", driverPlate: "", driverPhoto: "",
      paymentMethod, paymentStatus: "pending", createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      ...(pricingRuleId ? { pricingRuleId } : {}),
      ...(routeId ? { routeId, routeDirection, originPlaceId, destinationPlaceId, routeSource } : {}),
      ...(fareBreakdown ? { fareBreakdown } : {}),
    });
    tx.set(lockRef, { passengerId: user.uid, bookingId: bookingRef.id, status: "active", feeDue: 0, createdAt: serverTimestamp() });
    tx.set(doc(db, "booking_pins", bookingRef.id), { bookingId: bookingRef.id, passengerId: user.uid, pin, createdAt: serverTimestamp() });
    return quote.amount + carriedFee;
  });
  return { id: bookingRef.id, ref, pin, total };
}

/** Passenger cancellation. Returns the fee that will be added to their next ride (0 when free). */
export async function cancelRide(db, { user, bookingId, expectedFee }) {
  assertLiveService();
  return runTransaction(db, async (tx) => {
    const ref = doc(db, "bookings", bookingId), snap = await tx.get(ref);
    const lockRef = doc(db, "booking_locks", user.uid), lock = await tx.get(lockRef);
    if (!snap.exists() || !PASSENGER_CANCELLABLE.includes(snap.data().status)) throw new Error("This trip can no longer be cancelled here. Contact CMT support if something is wrong.");
    const ride = snap.data(), fee = cancellationCharge(ride);
    if (fee > (expectedFee || 0)) throw new Error(`A driver has just accepted your ride, so cancelling now costs ${fmt(fee)}. Press cancel again if you still want to.`);
    tx.update(ref, { status: "cancelled", cancelledBy: user.uid, cancellationFee: fee, updatedAt: serverTimestamp() });
    if (lock.exists() && lock.data().bookingId === bookingId) tx.update(lockRef, { status: "cancelled", feeDue: fee + (ride.carriedFee || 0), updatedAt: serverTimestamp() });
    return fee;
  });
}

export async function createDelivery(db, {
  user, profile, collectionPoint, destination, collectionName = "", destinationName = "", parcel, route, shownAmount,
  paymentMethod, reference = "", photo = {}, proof = {}, pricingRuleId = null, fareBreakdown = null, routeSource = "",
}) {
  assertLiveService();
  const parcelCategory = parcel.category || "general", parcelSize = parcel.size || "medium";
  const deliveryRef = doc(collection(db, "deliveries")), lockRef = doc(db, "delivery_locks", user.uid), paymentRef = doc(collection(db, "payments"));
  const ref = genRef("DLV"), pin = genPin();
  const { quote } = await freshQuote(db, {
    category: "delivery", from: collectionPoint, to: destination, route, shownAmount, pricingRuleId,
  });
  await runTransaction(db, async (tx) => {
    const lock = await tx.get(lockRef);
    if (lock.exists() && lock.data().status === "active") throw new Error("You already have an active delivery. Complete or cancel it first.");
    tx.set(deliveryRef, {
      ref, passengerId: user.uid, passengerName: profile?.fullName || "", passengerPhone: profile?.phone || "",
      collectionPoint, destination, collectionName, destinationName, parcelDescription: parcel.description,
      recipientName: parcel.recipientName, recipientPhone: parcel.recipientPhone, recipientWeight: parcel.weight || "", parcelCategory, parcelSize,
      parcelPhotoUrl: photo.url || "", parcelPhotoPublicId: photo.publicId || "", pin: null,
      distanceKm: quote.km, etaMinutes: quote.mins, price: quote.amount, commission: quote.commission,
      status: "pending", driverId: null, driverName: "", paymentMethod, paymentReference: reference,
      paymentProofUrl: proof.url || "", paymentProofPublicId: proof.publicId || "", paymentStatus: "pending",
      createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      ...(pricingRuleId ? { pricingRuleId } : {}),
      ...(fareBreakdown ? { fareBreakdown } : {}),
      ...(routeSource ? { routeSource } : {}),
    });
    tx.set(lockRef, { passengerId: user.uid, deliveryId: deliveryRef.id, status: "active", createdAt: serverTimestamp() });
    tx.set(doc(db, "delivery_pins", deliveryRef.id), { deliveryId: deliveryRef.id, passengerId: user.uid, pin, createdAt: serverTimestamp() });
    tx.set(paymentRef, { deliveryId: deliveryRef.id, ref, userId: user.uid, amount: quote.amount, method: paymentMethod, reference, proofUrl: proof.url || "", proofPublicId: proof.publicId || "", status: "pending", createdAt: serverTimestamp() });
  });
  return { id: deliveryRef.id, ref, pin };
}

export async function cancelDelivery(db, { user, deliveryId }) {
  assertLiveService();
  await runTransaction(db, async (tx) => {
    const ref = doc(db, "deliveries", deliveryId), snap = await tx.get(ref);
    const lockRef = doc(db, "delivery_locks", user.uid), lock = await tx.get(lockRef);
    if (!snap.exists() || snap.data().status !== "pending") throw new Error("This delivery is no longer pending");
    tx.update(ref, { status: "cancelled", updatedAt: serverTimestamp() });
    if (lock.exists() && lock.data().deliveryId === deliveryId) tx.update(lockRef, { status: "cancelled", updatedAt: serverTimestamp() });
  });
}

/** Driver status change. Finishing a job also frees the customer to book again. */
export async function transitionTrip(db, collectionName, id, from, patch) {
  assertLiveService();
  const isRide = collectionName === "bookings", ref = doc(db, collectionName, id);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Request not found");
    const data = snap.data();
    if (!from.includes(data.status)) throw new Error(`Status is ${data.status}; refresh and try again`);
    const finished = (isRide ? ["completed", "cancelled"] : ["delivered", "cancelled"]).includes(patch.status);
    const lockRef = finished ? doc(db, isRide ? "booking_locks" : "delivery_locks", data.passengerId) : null;
    const lock = lockRef ? await tx.get(lockRef) : null;
    tx.update(ref, { ...patch, updatedAt: serverTimestamp() });
    if (lock?.exists() && lock.data()[isRide ? "bookingId" : "deliveryId"] === id) {
      tx.update(lockRef, { status: patch.status, updatedAt: serverTimestamp(), ...(isRide ? { feeDue: patch.status === "cancelled" ? data.carriedFee || 0 : 0 } : {}) });
    }
  }).catch((error) => {
    // The rules check the PIN, so a wrong one arrives here as a refused write.
    if (patch.pinAttempt && error.code === "permission-denied") throw Object.assign(new Error("That PIN was not accepted. Check it with the customer and try again."), { code: error.code });
    throw error;
  });
}

/** Passenger submits a payment for a ride. The amount always comes from the booking itself. */
export async function submitRidePayment(db, { user, ride, method, reference = "", proof = {} }) {
  assertLiveService();
  const batch = writeBatch(db);
  batch.set(doc(collection(db, "payments")), { bookingId: ride.id, ref: ride.ref, userId: user.uid, amount: rideTotal(ride), method, reference, proofUrl: proof.url || "", proofPublicId: proof.publicId || "", status: "pending", createdAt: serverTimestamp() });
  batch.update(doc(db, "bookings", ride.id), { paymentStatus: "pending", paymentMethod: method, paymentReference: reference, paymentSubmittedAt: serverTimestamp(), updatedAt: serverTimestamp() });
  await batch.commit();
}

/** Customer pays for a delivery again after an administrator rejected the last payment. */
export async function resubmitDeliveryPayment(db, { user, delivery, method, reference = "", proof = {} }) {
  assertLiveService();
  const batch = writeBatch(db);
  batch.set(doc(collection(db, "payments")), { deliveryId: delivery.id, ref: delivery.ref, userId: user.uid, amount: delivery.price, method, reference, proofUrl: proof.url || "", proofPublicId: proof.publicId || "", status: "pending", createdAt: serverTimestamp() });
  batch.update(doc(db, "deliveries", delivery.id), { paymentStatus: "pending", paymentMethod: method, paymentReference: reference, paymentProofUrl: proof.url || "", paymentProofPublicId: proof.publicId || "", paymentSubmittedAt: serverTimestamp(), updatedAt: serverTimestamp() });
  await batch.commit();
}

const jobRef = (db, payment) => payment.bookingId ? doc(db, "bookings", payment.bookingId) : payment.deliveryId ? doc(db, "deliveries", payment.deliveryId) : null;
const record = (tx, db, name, data) => tx.set(doc(collection(db, name)), { ...data, createdAt: serverTimestamp() });

/** Administrator decision on a payment, including the wallet credit or debit it causes. */
export async function reviewPayment(db, { adminUid, paymentId, decision, reason = "" }) {
  assertLiveService();
  await runTransaction(db, async (tx) => {
    const ref = doc(db, "payments", paymentId), snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Payment not found");
    const payment = snap.data();
    if (payment.status === "refunded") throw new Error("A refunded payment cannot be changed");
    if (payment.status === "approved") throw new Error(decision === "approved" ? "This payment is already approved" : "Approved payments must be refunded instead of rejected");
    const relatedRef = jobRef(db, payment), related = relatedRef ? await tx.get(relatedRef) : null;
    const alreadyPaid = related?.exists() && related.data().paymentStatus === "approved";
    if (alreadyPaid && decision === "approved") throw new Error("This trip is already paid by another payment. Reject this duplicate instead.");
    const effect = walletEffect(payment, decision);
    const walletRef = effect ? doc(db, "wallets", payment.userId) : null, wallet = walletRef ? await tx.get(walletRef) : null;
    const balance = wallet?.exists() ? wallet.data().balance || 0 : 0;
    if (effect && balance + effect.delta < -0.005) throw new Error(`The customer's wallet has ${fmt(balance)}, which does not cover ${fmt(payment.amount)}. Reject this payment or ask them to top up.`);
    const patch = { status: decision, reviewedBy: adminUid, reviewedAt: serverTimestamp(), ...(decision === "rejected" ? { rejectionReason: reason } : {}) };
    tx.update(ref, patch);
    // Rejecting a duplicate must not undo a payment that was already approved.
    if (related?.exists()) tx.update(relatedRef, { paymentStatus: alreadyPaid ? "approved" : decision });
    if (effect) {
      tx.set(walletRef, { userId: payment.userId, balance: +(balance + effect.delta).toFixed(2), updatedAt: serverTimestamp() }, { merge: true });
      record(tx, db, "wallet_transactions", { userId: payment.userId, amount: effect.delta, type: effect.type, paymentId });
    }
    const what = payment.ref || "CMT", decided = decision.replaceAll("_", " ");
    record(tx, db, "notifications", { userId: payment.userId, title: `Payment ${decided}`, body: decision === "rejected" ? `Your payment for ${what} was rejected: ${reason}` : `Your payment for ${what} is ${decided}.`, read: false });
    record(tx, db, "audit_logs", { adminUid, action: `payment.${decision}`, targetType: "payments", targetId: paymentId, details: { ...patch, walletChange: effect?.delta || 0, bookingId: payment.bookingId || null, deliveryId: payment.deliveryId || null } });
  });
}

/** Refund an approved payment: trips are refunded into the wallet, top-ups are reversed out of it. */
export async function refundPayment(db, { adminUid, paymentId }) {
  assertLiveService();
  await runTransaction(db, async (tx) => {
    const ref = doc(db, "payments", paymentId), snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Payment not found");
    const payment = snap.data();
    if (payment.status !== "approved") throw new Error("Only approved payments can be refunded");
    const walletRef = doc(db, "wallets", payment.userId), wallet = await tx.get(walletRef);
    const relatedRef = jobRef(db, payment), related = relatedRef ? await tx.get(relatedRef) : null;
    const isTopup = payment.type === "wallet_topup", balance = wallet.exists() ? wallet.data().balance || 0 : 0;
    if (isTopup && balance < (payment.amount || 0)) throw new Error("Wallet balance is insufficient for this top-up reversal");
    const delta = isTopup ? -(payment.amount || 0) : payment.amount || 0;
    tx.update(ref, { status: "refunded", refundedBy: adminUid, refundedAt: serverTimestamp() });
    if (related?.exists()) tx.update(relatedRef, { paymentStatus: "refunded" });
    tx.set(walletRef, { userId: payment.userId, balance: +(balance + delta).toFixed(2), updatedAt: serverTimestamp() }, { merge: true });
    record(tx, db, "wallet_transactions", { userId: payment.userId, amount: delta, type: isTopup ? "wallet_topup_refund" : "refund", paymentId });
    record(tx, db, "audit_logs", { adminUid, action: "payment.refunded", targetType: "payments", targetId: paymentId, details: { amount: payment.amount } });
    record(tx, db, "notifications", { userId: payment.userId, title: "Payment refunded", body: isTopup ? `Your wallet top-up of ${fmt(payment.amount)} was reversed.` : `${fmt(payment.amount)} was refunded to your CMT wallet.`, read: false });
  });
}

export async function requestWithdrawal(db, { driverId, driverName = "", amount, available }) {
  assertLiveService();
  if (!(amount > 0) || amount > available) throw new Error(available > 0 ? `Enter an amount between K 0.01 and ${fmt(available)}` : "You have no balance available to withdraw.");
  await addDoc(collection(db, "withdrawals"), { driverId, driverName, amount, status: "pending", createdAt: serverTimestamp() });
}

/** Administrator records commission a driver paid to CMT, which raises the driver's balance. */
export async function recordSettlement(db, { adminUid, driverId, driverName = "", amount }) {
  assertLiveService();
  if (!(amount > 0)) throw new Error("Enter the amount the driver paid.");
  const batch = writeBatch(db), ref = doc(collection(db, "withdrawals"));
  batch.set(ref, { driverId, driverName, amount, type: "settlement", status: "approved", reviewedBy: adminUid, reviewedAt: serverTimestamp(), createdAt: serverTimestamp() });
  batch.set(doc(collection(db, "audit_logs")), { adminUid, action: "driver.settlement", targetType: "withdrawals", targetId: ref.id, details: { driverId, amount }, createdAt: serverTimestamp() });
  await batch.commit();
}

/** Administrator removes a cancellation fee that has not been added to another ride yet. */
export async function waiveCancellationFee(db, { adminUid, bookingId }) {
  assertLiveService();
  await runTransaction(db, async (tx) => {
    const ref = doc(db, "bookings", bookingId), snap = await tx.get(ref);
    if (!snap.exists() || !(snap.data().cancellationFee > 0)) throw new Error("This booking has no cancellation fee.");
    const ride = snap.data(), lockRef = doc(db, "booking_locks", ride.passengerId), lock = await tx.get(lockRef);
    if (!lock.exists() || lock.data().bookingId !== bookingId) throw new Error("This fee was already added to a newer ride, so it can no longer be waived here.");
    tx.update(ref, { cancellationFee: 0, updatedAt: serverTimestamp() });
    tx.update(lockRef, { feeDue: ride.carriedFee || 0, updatedAt: serverTimestamp() });
    record(tx, db, "audit_logs", { adminUid, action: "booking.fee_waived", targetType: "bookings", targetId: bookingId, details: { amount: ride.cancellationFee } });
  });
}

/** Administrator cancellation: free for the customer, and it releases their lock. */
export async function adminCancelTrip(db, { adminUid, collectionName, id }) {
  assertLiveService();
  const isRide = collectionName === "bookings", ref = doc(db, collectionName, id);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Record not found");
    const data = snap.data();
    if (["completed", "delivered", "cancelled"].includes(data.status)) throw new Error(`This trip is already ${data.status}.`);
    const lockRef = doc(db, isRide ? "booking_locks" : "delivery_locks", data.passengerId), lock = await tx.get(lockRef);
    const patch = { status: "cancelled", cancelledBy: adminUid, cancellationReason: "Administrator investigation" };
    tx.update(ref, { ...patch, updatedAt: serverTimestamp() });
    if (lock.exists() && lock.data()[isRide ? "bookingId" : "deliveryId"] === id) tx.update(lockRef, { status: "cancelled", updatedAt: serverTimestamp(), ...(isRide ? { feeDue: data.carriedFee || 0 } : {}) });
    record(tx, db, "audit_logs", { adminUid, action: `${isRide ? "booking" : "delivery"}.cancelled`, targetType: collectionName, targetId: id, details: patch });
  });
}

/** A driver's balance calculated from server data, never from a cached copy. */
export async function loadDriverBalance(db, driverId) {
  const [rides, deliveries, withdrawals] = await Promise.all(["bookings", "deliveries", "withdrawals"].map(async (name) =>
    (await getDocsFromServer(query(collection(db, name), where("driverId", "==", driverId)))).docs.map((d) => ({ id: d.id, ...d.data() }))));
  return driverBalance({ rides, deliveries, withdrawals });
}

/** Administrator decision on a withdrawal. Approval is refused when it exceeds the driver's balance. */
export async function reviewWithdrawal(db, { adminUid, withdrawal, decision }) {
  assertLiveService();
  if (decision === "approved") {
    const { balance } = await loadDriverBalance(db, withdrawal.driverId);
    if (withdrawal.amount > balance + 0.005) throw new Error(`This driver's balance is ${fmt(balance)}, which does not cover ${fmt(withdrawal.amount)}.`);
  }
  await runTransaction(db, async (tx) => {
    const ref = doc(db, "withdrawals", withdrawal.id), snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Withdrawal not found");
    if (snap.data().status !== "pending") throw new Error(`This withdrawal is already ${snap.data().status}`);
    const patch = { status: decision, reviewedBy: adminUid, reviewedAt: serverTimestamp() };
    tx.update(ref, { ...patch, updatedAt: serverTimestamp() });
    record(tx, db, "audit_logs", { adminUid, action: `withdrawal.${decision}`, targetType: "withdrawals", targetId: withdrawal.id, details: { ...patch, amount: snap.data().amount } });
  });
}
