const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentCreated, onDocumentUpdated } = require("firebase-functions/v2/firestore");
const admin = require("firebase-admin");
const { FieldValue } = require("firebase-admin/firestore");
const { brevoSecrets, sendBrevoEmail, sendUserEmail, safeError, brevoConfigStatus: readBrevoConfigStatus } = require("./emailService");
const templates = require("./emailTemplates");
const { otpSecrets, normalizeEmail, validEmail, issueOtp, validateOtp, pepperConfigured } = require("./otpService");

function db() { return admin.firestore(); }
/**
 * Firestore/Auth transport failures do not use the string codes matched below:
 * the Admin SDK reports them with numeric gRPC codes, so they used to fall
 * through every branch and collapse to a bare INTERNAL ("unexpected problem").
 * The retryable ones get a typed, honest message instead.
 */
const TRANSIENT_GRPC = new Map([
  [4, { code: "deadline-exceeded", message: "CMT email service took too long to respond, so no code was sent. Please try again in a few minutes." }],
  [8, { code: "resource-exhausted", message: "Too many requests just now. Please try again in a few minutes." }],
  [10, { code: "unavailable", message: "CMT email service is temporarily unavailable, so no code was sent. Please try again in a few minutes." }],
  [14, { code: "unavailable", message: "CMT email service is temporarily unavailable, so no code was sent. Please try again in a few minutes." }],
]);

/**
 * Map any thrown error to a callable error the user can act on.
 *
 * Root cause of the reported bare "INTERNAL" on email verification: missing
 * backend configuration (BREVO_API_KEY / BREVO_SENDER_EMAIL / CMT_OTP_PEPPER
 * on the deployed Functions) and Brevo rejections (bad key, unverified
 * sender) were plain Errors, so every failure collapsed to functions/internal
 * with no hint which part was broken. Typed BrevoError/OtpError codes now
 * map to failed-precondition/unavailable with a specific message, while the
 * full detail is always logged server-side with safeError().
 */
function toHttpsError(error) {
  if (error instanceof HttpsError) return error;
  const transient = TRANSIENT_GRPC.get(Number(error?.code));
  if (transient) return new HttpsError(transient.code, transient.message);
  const allowed = new Set(["invalid-argument", "unauthenticated", "permission-denied", "not-found", "resource-exhausted", "failed-precondition", "unavailable", "internal", "deadline-exceeded", "aborted"]);
  if (allowed.has(error?.code)) return new HttpsError(error.code, error.message || "Email request failed");
  // Firebase Admin Auth errors (auth/user-not-found, auth/invalid-email, etc.)
  // and Firestore/gRPC errors must not collapse to a bare INTERNAL. Map them
  // to actionable callable codes so the user gets a useful message.
  if (typeof error?.code === "string" && error.code.startsWith("auth/")) {
    switch (error.code) {
      case "auth/user-not-found":
      case "auth/invalid-uid":
        return new HttpsError("not-found", "CMT could not find this account. Please sign in again or contact CMT support.");
      case "auth/invalid-email":
        return new HttpsError("invalid-argument", "Enter a valid email address");
      case "auth/too-many-requests":
        return new HttpsError("resource-exhausted", "Too many requests. Please try again in a few minutes.");
      default:
        return new HttpsError("failed-precondition", "CMT could not verify the account. Please sign in again or contact CMT support.");
    }
  }
  switch (error?.code) {
    case "brevo_not_configured":
      return new HttpsError("failed-precondition", "CMT email service is not configured yet, so no code was sent. Please contact CMT support.");
    case "brevo_auth":
      return new HttpsError("failed-precondition", "CMT email provider rejected the server credentials or sender, so no code was sent. Please contact CMT support.");
    case "brevo_rejected":
      // The provider's own wording (which can name the provider) stays in the
      // server log; the customer gets a CMT message only.
      return new HttpsError("failed-precondition", "CMT could not deliver the message, so no code was sent. Please try again in a few minutes, or contact CMT support.");
    case "brevo_unavailable":
      return new HttpsError("unavailable", "CMT email service is temporarily unavailable, so no code was sent. Please try again in a few minutes.");
    default:
      return new HttpsError("internal", "Email request failed unexpectedly. Please try again, and contact CMT support if it keeps happening.");
  }
}
function callable(handler) {
  return async (request) => {
    try { return await handler(request); } catch (error) {
      // Detail stays in server logs; the user gets the mapped message above.
      console.error(`CMT email callable failed: ${safeError(error)}`);
      throw toHttpsError(error);
    }
  };
}
function requireAuth(request) {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in required");
  return request.auth.uid;
}
async function activeProfile(uid) {
  const profile = await db().doc(`users/${uid}`).get();
  if (!profile.exists) throw new HttpsError("not-found", "CMT profile not found");
  if (profile.data().status !== "active") throw new HttpsError("permission-denied", "Account is not active");
  return profile.data();
}
async function userByEmail(email) {
  try { return await admin.auth().getUserByEmail(email); } catch (error) {
    // auth/user-not-found means no account — return null so callers can treat
    // it as "unknown email". Other auth errors (invalid-email, too-many-
    // requests) are re-thrown so toHttpsError can map them to a typed code
    // instead of collapsing to a bare INTERNAL.
    if (error?.code === "auth/user-not-found") return null;
    throw error;
  }
}
async function publicOtpRequest(purpose, email) {
  const normalized = normalizeEmail(email);
  if (!validEmail(normalized)) throw new HttpsError("invalid-argument", "Enter a valid email address");
  try {
    const user = await userByEmail(normalized);
    if (!user?.email || user.disabled) return { ok: true };
    const profile = await db().doc(`users/${user.uid}`).get();
    if (!profile.exists || profile.data().status !== "active" || normalizeEmail(profile.data().email) !== normalized) return { ok: true };
    await issueOtp({ uid: user.uid, email: normalized, purpose, name: profile.data().fullName || "" });
  } catch (error) {
    // Public requests deliberately return the same response for unknown emails,
    // rate limits and provider failures to avoid account enumeration.
    console.warn(`CMT public OTP request was not sent (${purpose}): ${safeError(error)}`);
  }
  return { ok: true };
}

async function requestEmailVerification(request) {
  const uid = requireAuth(request);
  const profile = await activeProfile(uid);
  if (profile.emailVerified) return { ok: true, alreadyVerified: true };
  // admin.auth().getUser() can throw auth/* errors (user deleted, invalid
  // UID, transient failures). The callable wrapper's catch + toHttpsError
  // maps them to actionable codes instead of a bare INTERNAL.
  const authUser = await admin.auth().getUser(uid);
  const email = normalizeEmail(authUser.email);
  if (!validEmail(email)) throw new HttpsError("invalid-argument", "This account has no email address to verify");
  if (profile.email && normalizeEmail(profile.email) !== email) throw new HttpsError("invalid-argument", "The account email does not match the CMT profile");
  // Issue the code before touching the profile: a cooldown, hourly limit or
  // provider failure must not leave the profile marked pending when no code
  // was sent, and this update never writes emailVerified — a concurrent
  // verification in another tab would otherwise be flipped back to false.
  await issueOtp({ uid, email, purpose: "email_verification", name: profile.fullName || "" });
  await db().doc(`users/${uid}`).update({
    emailVerificationStatus: "pending",
    emailVerificationRequestedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  return { ok: true };
}

async function verifyEmail(request) {
  const uid = requireAuth(request);
  await activeProfile(uid);
  // admin.auth().getUser() can throw auth/* errors; toHttpsError maps them
  // to actionable codes (see the callable wrapper).
  const authUser = await admin.auth().getUser(uid);
  const email = normalizeEmail(authUser.email);
  if (!validEmail(email)) throw new HttpsError("invalid-argument", "This account has no email address to verify");
  // validateOtp binds the code to this address inside the transaction and only
  // consumes it on a full match, so a mismatched or wrong code can never burn
  // a valid one.
  await validateOtp({ uid, purpose: "email_verification", code: request.data?.code, email });
  await admin.auth().updateUser(uid, { emailVerified: true });
  await db().doc(`users/${uid}`).update({
    emailVerified: true,
    emailVerificationStatus: "verified",
    emailVerifiedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  return { ok: true };
}

async function verifyPasswordReset(request) {
  const email = normalizeEmail(request.data?.email);
  const newPassword = String(request.data?.newPassword || "");
  if (!validEmail(email)) throw new HttpsError("invalid-argument", "Enter a valid email address");
  if (newPassword.length < 8 || newPassword.length > 128) throw new HttpsError("invalid-argument", "Password must be between 8 and 128 characters");
  const user = await userByEmail(email);
  if (!user || user.disabled) throw new HttpsError("invalid-argument", "Invalid or expired code. Request a new one.");
  const profile = await db().doc(`users/${user.uid}`).get();
  if (!profile.exists || profile.data().status !== "active" || normalizeEmail(profile.data().email) !== email) throw new HttpsError("invalid-argument", "Invalid or expired code. Request a new one.");
  try {
    await validateOtp({ uid: user.uid, purpose: "password_reset", code: request.data?.code, email });
  } catch (error) {
    throw new HttpsError(error?.code === "resource-exhausted" ? "resource-exhausted" : "invalid-argument", error?.message || "Invalid or expired code");
  }
  // Change the password first, then revoke sessions: if the password write
  // fails, existing sessions must not be killed for a reset that never
  // happened. Revocation is best-effort — the password has already changed,
  // so a revocation outage must not report the whole reset as failed.
  try {
    await admin.auth().updateUser(user.uid, { password: newPassword });
  } catch (error) {
    throw new HttpsError("internal", "Could not reset the password. Request a new code and try again.");
  }
  try {
    await admin.auth().revokeRefreshTokens(user.uid);
  } catch (error) {
    console.error(`CMT session revocation failed after password reset for ${user.uid}: ${safeError(error)}`);
  }
  await db().doc(`users/${user.uid}`).update({ passwordResetAt: FieldValue.serverTimestamp(), passwordResetMethod: "otp", updatedAt: FieldValue.serverTimestamp() });
  return { ok: true };
}

async function verifyEmailLogin(request) {
  const email = normalizeEmail(request.data?.email);
  if (!validEmail(email)) throw new HttpsError("invalid-argument", "Enter a valid email address");
  const user = await userByEmail(email);
  if (!user || user.disabled) throw new HttpsError("invalid-argument", "Invalid or expired code");
  const profile = await db().doc(`users/${user.uid}`).get();
  if (!profile.exists || profile.data().status !== "active" || normalizeEmail(profile.data().email) !== email) throw new HttpsError("permission-denied", "Account is not active");
  try {
    await validateOtp({ uid: user.uid, purpose: "email_login", code: request.data?.code, email });
  } catch (error) {
    throw new HttpsError(error?.code === "resource-exhausted" ? "resource-exhausted" : "invalid-argument", error?.message || "Invalid or expired code");
  }
  const customToken = await admin.auth().createCustomToken(user.uid);
  return { customToken };
}

const requestEmailVerificationOtp = onCall({ secrets: otpSecrets }, callable(requestEmailVerification));
const verifyEmailOtp = onCall({ secrets: otpSecrets }, callable(verifyEmail));
const requestPasswordResetOtp = onCall({ secrets: otpSecrets }, callable((request) => publicOtpRequest("password_reset", request.data?.email)));
const verifyPasswordResetOtp = onCall({ secrets: otpSecrets }, callable(verifyPasswordReset));
const requestEmailLoginOtp = onCall({ secrets: otpSecrets }, callable((request) => publicOtpRequest("email_login", request.data?.email)));
const verifyEmailLoginOtp = onCall({ secrets: otpSecrets }, callable(verifyEmailLogin));

/**
 * Admin-only Brevo configuration check (see EMAIL_SETUP.md). Sends one branded
 * test message through the real Brevo pipeline to the admin's own email (or an
 * address the admin supplies) so key, sender authentication, and delivery
 * logging can be verified end-to-end. The result is recorded in email_deliveries.
 */
async function sendBrevoTestEmail(request) {
  const uid = requireAuth(request);
  const profile = await activeProfile(uid);
  if (profile.role !== "admin") throw new HttpsError("permission-denied", "Admin only");
  const requested = normalizeEmail(request.data?.email);
  const to = requested && validEmail(requested) ? requested : normalizeEmail(profile.email);
  if (!to) throw new HttpsError("invalid-argument", "No recipient email available for the test");
  const message = templates.transactionalEmail({
    title: "CMT email delivery test",
    message: "This test message confirms CMT can send email with the configured credentials and authenticated sender. No action is needed.",
    details: [["Sent to", to], ["Time (UTC)", new Date().toISOString()]],
  });
  const result = await sendBrevoEmail({ to, subject: message.subject, html: message.html, text: message.text, userId: uid, template: "brevo_test", relatedType: "brevo_test" });
  return { sent: true, deliveryId: result.deliveryId, providerMessageId: result.providerMessageId };
}
const testBrevoEmail = onCall({ secrets: brevoSecrets }, callable(sendBrevoTestEmail));

/** Admin-only presence diagnostics: tells the owner exactly which piece of
 *  Brevo/OTP configuration is missing on the deployed Functions, without
 *  ever exposing a secret value. This is the first thing to check when
 *  verification fails with a configuration error. */
async function getBrevoConfigStatus(request) {
  const uid = requireAuth(request);
  const profile = await activeProfile(uid);
  if (profile.role !== "admin") throw new HttpsError("permission-denied", "Admin only");
  return { ...readBrevoConfigStatus(), pepperConfigured: pepperConfigured() };
}
const brevoConfigStatus = onCall({ secrets: otpSecrets }, callable(getBrevoConfigStatus));

function emailTrigger(handler) {
  return async (event) => {
    // Firestore triggers fire at-least-once: a retried delivery of the same
    // event must never resend the same email. One create() per CloudEvent id
    // turns a redelivery into a no-op (ALREADY_EXISTS → return quietly).
    const lockId = event?.id || null;
    if (lockId) {
      try {
        await db().collection("email_event_locks").doc(lockId).create({ createdAt: FieldValue.serverTimestamp() });
      } catch (error) {
        if (error?.code === 6) return; // ALREADY_EXISTS: this event was already processed.
        console.error(`CMT email event lock check failed (processing anyway): ${safeError(error)}`);
      }
    }
    try { await handler(event); } catch (error) { console.error(`CMT email trigger failed: ${safeError(error)}`); }
  };
}
async function sendSafely(options) {
  try { return await sendUserEmail(options); } catch (error) { console.error(`CMT email delivery failed: ${safeError(error)}`); return null; }
}
async function sendTransactional(userId, title, message, details = [], relatedId = null, relatedType = null) {
  if (!userId) return null;
  return sendSafely({ userId, template: "transactional", data: { title, message, details }, relatedId, relatedType });
}
async function sendToUsers(userIds, optionsFor) {
  const ids = [...new Set((userIds || []).filter(Boolean))];
  // Limit concurrent Brevo requests so recipient batches cannot exhaust sandbox
  // connections or trigger unnecessary provider rate limiting.
  for (let index = 0; index < ids.length; index += 10) {
    await Promise.all(ids.slice(index, index + 10).map(async (uid) => {
      try { await sendSafely(optionsFor(uid)); } catch (error) { console.error(`CMT email delivery failed: ${safeError(error)}`); }
    }));
  }
}
async function adminIds() {
  const snap = await db().collection("users").where("role", "==", "admin").get();
  return snap.docs.filter((doc) => doc.data().status === "active").map((doc) => doc.id);
}
function dateString(value) {
  const date = value?.toDate ? value.toDate() : value ? new Date(value) : new Date();
  return date.toISOString();
}
function amount(value) { return `K ${Number(value || 0).toFixed(2)}`; }

const emailOnUserCreated = onDocumentCreated({ document: "users/{userId}", secrets: brevoSecrets }, emailTrigger(async (event) => {
  const user = event.data.data();
  await sendTransactional(event.params.userId, "Welcome to CMT", `Your ${user.role === "driver" ? "driver" : user.role === "admin" ? "administrator" : "passenger"} account has been created. Every Ride. One Platform.`, [["Account", user.email || "CMT account"]], event.params.userId, "user");
}));

const emailOnBookingCreated = onDocumentCreated({ document: "bookings/{bookingId}", secrets: brevoSecrets }, emailTrigger(async (event) => {
  const booking = event.data.data(), bookingId = event.params.bookingId;
  const details = [["Reference", booking.ref || bookingId], ["Category", booking.category || "ride"], ["Fare", amount(booking.fare)], ["Status", "Requested"]];
  await sendTransactional(booking.passengerId, `Booking received: ${booking.ref || "CMT ride"}`, `Your ${booking.category || "ride"} booking has been received and is waiting for a driver.`, details, bookingId, "booking");
  await sendToUsers(await adminIds(), (uid) => ({ userId: uid, template: "transactional", data: { title: "New CMT booking", message: "A new passenger booking was created.", details }, relatedId: bookingId, relatedType: "booking" }));
}));

const emailOnDeliveryCreated = onDocumentCreated({ document: "deliveries/{deliveryId}", secrets: brevoSecrets }, emailTrigger(async (event) => {
  const delivery = event.data.data(), deliveryId = event.params.deliveryId;
  const details = [["Reference", delivery.ref || deliveryId], ["Price", amount(delivery.price)], ["Status", "Pending"]];
  await sendTransactional(delivery.passengerId, `Delivery received: ${delivery.ref || "CMT delivery"}`, "Your parcel delivery has been received and is waiting for a courier.", details, deliveryId, "delivery");
  await sendToUsers(await adminIds(), (uid) => ({ userId: uid, template: "transactional", data: { title: "New CMT delivery", message: "A new parcel delivery was created.", details }, relatedId: deliveryId, relatedType: "delivery" }));
}));

// Same rules as waitingFee() and rideTotal() in src/lib/money.js.
function waitingFee(ride) {
  if (!ride.fees || !ride.arrivedAt?.toMillis || !ride.startedAt?.toMillis) return 0;
  const waited = Math.floor((ride.startedAt.toMillis() - ride.arrivedAt.toMillis()) / 60000) - ride.fees.freeWaitingMinutes;
  return Math.max(0, waited) * ride.fees.waitingPerMinute;
}

const emailOnBookingUpdated = onDocumentUpdated({ document: "bookings/{bookingId}", secrets: brevoSecrets }, emailTrigger(async (event) => {
  const before = event.data.before.data(), after = event.data.after.data(), bookingId = event.params.bookingId;
  const statusChanged = before.status !== after.status, assignmentChanged = before.driverId !== after.driverId;
  if (!statusChanged && !assignmentChanged) return;
  const details = [["Reference", after.ref || bookingId], ["Fare", amount(after.fare)], ["Status", String(after.status).replaceAll("_", " ")]];
  if (assignmentChanged && after.driverId) {
    await sendTransactional(after.passengerId, "Driver assigned", `${after.driverName || "Your CMT driver"} accepted your booking.`, details, bookingId, "booking");
    await sendTransactional(after.driverId, "Ride request accepted", `You accepted booking ${after.ref || bookingId}.`, details, bookingId, "booking");
  }
  if (!statusChanged) return;
  if (after.status === "completed") {
    const waiting = waitingFee(after), carried = Number(after.carriedFee || 0), gross = Number(after.fare || 0) + waiting, total = gross + carried;
    const charges = [...details, ...(waiting ? [["Waiting", amount(waiting)]] : []), ...(carried ? [["Earlier cancellation fee", amount(carried)]] : []), ["Total", amount(total)]];
    await sendTransactional(after.passengerId, "Trip completed", "Your CMT trip is complete. Your receipt is included in a separate email.", charges, bookingId, "booking");
    const commission = Number(after.commission || 0);
    await sendTransactional(after.driverId, "Trip completed", `Booking ${after.ref || bookingId} is complete. Your earnings summary is ready.`, [...details, ["Gross", amount(gross)], ["Commission", amount(commission)], ["Net earnings", amount(gross - commission)]], bookingId, "booking_driver_completion");
    await sendSafely({ userId: after.passengerId, template: "receipt", data: { reference: after.ref || bookingId, amount: total, status: after.paymentStatus || "pending", method: after.paymentMethod, kind: "Trip", date: dateString(after.completedAt) }, relatedId: bookingId, relatedType: "booking_receipt" });
  } else if (after.status === "cancelled") {
    await sendTransactional(after.passengerId, "Booking cancelled", after.cancellationFee > 0 ? "Your CMT booking was cancelled. The cancellation fee will be added to your next ride." : "Your CMT booking was cancelled.", after.cancellationFee > 0 ? [...details, ["Cancellation fee", amount(after.cancellationFee)]] : details, bookingId, "booking");
    if (before.driverId) await sendTransactional(before.driverId, "Booking cancelled", `Booking ${after.ref || bookingId} was cancelled.`, details, bookingId, "booking");
  } else if (!(after.status === "accepted" && assignmentChanged)) {
    const messages = { arriving_at_pickup: "Your driver is approaching the pickup.", arrived_at_pickup: "Your driver has arrived at the pickup.", in_progress: "Your trip has started." };
    if (messages[after.status]) await sendTransactional(after.passengerId, `Booking ${String(after.status).replaceAll("_", " ")}`, messages[after.status], details, bookingId, "booking");
  }
}));

const emailOnDeliveryUpdated = onDocumentUpdated({ document: "deliveries/{deliveryId}", secrets: brevoSecrets }, emailTrigger(async (event) => {
  const before = event.data.before.data(), after = event.data.after.data(), deliveryId = event.params.deliveryId;
  const statusChanged = before.status !== after.status, assignmentChanged = before.driverId !== after.driverId;
  if (!statusChanged && !assignmentChanged) return;
  const details = [["Reference", after.ref || deliveryId], ["Price", amount(after.price)], ["Status", String(after.status).replaceAll("_", " ")]];
  if (assignmentChanged && after.driverId) {
    await sendTransactional(after.passengerId, "Courier assigned", `${after.driverName || "Your CMT courier"} accepted your delivery.`, details, deliveryId, "delivery");
    await sendTransactional(after.driverId, "Delivery request accepted", `You accepted delivery ${after.ref || deliveryId}.`, details, deliveryId, "delivery");
  }
  if (!statusChanged) return;
  if (after.status === "delivered") {
    await sendTransactional(after.passengerId, "Delivery completed", "Your parcel was delivered after recipient PIN verification.", details, deliveryId, "delivery");
    const commission = Number(after.commission || 0);
    await sendTransactional(after.driverId, "Delivery completed", `Delivery ${after.ref || deliveryId} is complete. Your earnings summary is ready.`, [...details, ["Gross", amount(after.price)], ["Commission", amount(commission)], ["Net earnings", amount(Number(after.price || 0) - commission)]], deliveryId, "delivery_driver_completion");
    await sendSafely({ userId: after.passengerId, template: "receipt", data: { reference: after.ref || deliveryId, amount: after.price, status: after.paymentStatus || "pending", method: after.paymentMethod, kind: "Delivery", date: dateString(after.deliveredAt) }, relatedId: deliveryId, relatedType: "delivery_receipt" });
  } else if (after.status === "cancelled") {
    await sendTransactional(after.passengerId, "Delivery cancelled", "Your CMT delivery was cancelled.", details, deliveryId, "delivery");
    if (before.driverId) await sendTransactional(before.driverId, "Delivery cancelled", `Delivery ${after.ref || deliveryId} was cancelled.`, details, deliveryId, "delivery");
  } else if (!(after.status === "accepted" && assignmentChanged)) {
    const messages = { arriving_at_pickup: "Your courier is approaching the collection point.", arrived_at_pickup: "Your courier has arrived at the collection point.", parcel_collected: "Your parcel has been collected.", in_transit: "Your parcel is in transit." };
    if (messages[after.status]) await sendTransactional(after.passengerId, `Delivery ${String(after.status).replaceAll("_", " ")}`, messages[after.status], details, deliveryId, "delivery");
  }
}));

const emailOnPaymentCreated = onDocumentCreated({ document: "payments/{paymentId}", secrets: brevoSecrets }, emailTrigger(async (event) => {
  const payment = event.data.data(), paymentId = event.params.paymentId;
  const paymentStatus = String(payment.status || "pending").replaceAll("_", " ");
  const details = [["Reference", payment.ref || paymentId], ["Amount", amount(payment.amount)], ["Method", String(payment.method || "").replaceAll("_", " ")], ["Status", paymentStatus]];
  if (payment.type === "wallet_topup") {
    const depositDetails = [...details, ...(payment.reference ? [["Transaction reference", payment.reference]] : [])];
    await sendTransactional(payment.userId, "Wallet deposit received", `Your CMT wallet deposit of ${amount(payment.amount)} was submitted for verification. Your balance will not change until an administrator approves it.`, depositDetails, paymentId, "wallet_deposit");
    await sendToUsers(await adminIds(), (uid) => ({ userId: uid, template: "transactional", data: { title: "New wallet deposit for verification", message: "A passenger wallet deposit is waiting for verification.", details: depositDetails }, relatedId: paymentId, relatedType: "wallet_deposit" }));
    return;
  }
  await sendToUsers(await adminIds(), (uid) => ({ userId: uid, template: "transactional", data: { title: "New manual payment for review", message: `A CMT manual payment is ${paymentStatus}.`, details }, relatedId: paymentId, relatedType: "payment" }));
  await sendTransactional(payment.userId, "Payment submitted", `Your manual payment was submitted with status ${paymentStatus}. Administrator verification is required before approval.`, details, paymentId, "payment");
}));

const emailOnPaymentUpdated = onDocumentUpdated({ document: "payments/{paymentId}", secrets: brevoSecrets }, emailTrigger(async (event) => {
  const before = event.data.before.data(), after = event.data.after.data();
  if (before.status === after.status) return;
  const paymentId = event.params.paymentId;
  const details = [["Reference", after.ref || paymentId], ["Amount", amount(after.amount)], ["Status", String(after.status).replaceAll("_", " ")], ...(after.status === "rejected" && after.rejectionReason ? [["Reason", after.rejectionReason]] : [])];
  if (after.type === "wallet_topup") {
    const isDepositApproval = after.status === "approved", walletPart = Number(after.walletAmount);
    if (isDepositApproval) {
      await sendTransactional(after.userId, "Wallet deposit approved", `Your CMT wallet deposit of ${amount(after.amount)} was verified and credited to your wallet.`, details, paymentId, "wallet_deposit");
      await sendSafely({ userId: after.userId, template: "receipt", data: { reference: after.ref || paymentId, amount: after.amount, status: after.status, method: after.method, kind: "Wallet top-up", date: dateString(after.reviewedAt) }, relatedId: paymentId, relatedType: "wallet_deposit_receipt" });
    } else if (after.status === "rejected") {
      await sendTransactional(after.userId, "Wallet deposit rejected", `Your CMT wallet deposit of ${amount(after.amount)} was not approved, so nothing was credited to your wallet. You can submit the deposit again after checking the details.`, details, paymentId, "wallet_deposit");
    } else {
      await sendTransactional(after.userId, `Wallet deposit ${String(after.status).replaceAll("_", " ")}`, `Your CMT wallet deposit status is now ${String(after.status).replaceAll("_", " ")}.`, details, paymentId, "wallet_deposit");
    }
    if (isDepositApproval) await notifyDriverOfEarnings(after);
    return;
  }
  await sendTransactional(after.userId, `Payment ${String(after.status).replaceAll("_", " ")}`, `Your CMT payment status is now ${String(after.status).replaceAll("_", " ")}.`, details, paymentId, "payment");
  if (after.status === "approved") {
    await sendSafely({ userId: after.userId, template: "receipt", data: { reference: after.ref || paymentId, amount: after.amount, status: after.status, method: after.method, kind: "Payment", date: dateString(after.reviewedAt) }, relatedId: paymentId, relatedType: "payment_receipt" });
    await notifyDriverOfEarnings(after);
  }
}));

/** A driver's earnings change when the customer's payment for their completed
 *  job is approved. Tell that driver what became payable, from the job record. */
async function notifyDriverOfEarnings(payment) {
  try {
    const jobId = payment.bookingId || payment.deliveryId;
    const collectionName = payment.bookingId ? "bookings" : payment.deliveryId ? "deliveries" : null;
    if (!jobId || !collectionName) return;
    const job = await db().doc(`${collectionName}/${jobId}`).get();
    if (!job.exists || !job.data().driverId) return;
    const data = job.data();
    const gross = Number(collectionName === "deliveries" ? data.price : data.fare) || 0;
    const commission = Number(data.commission) || 0;
    // A partial wallet payment leaves the cash remainder with the driver in person.
    const cashHeld = String(data.secondaryMethod || "") === "cash" ? Math.max(0, Math.min(Number(data.secondaryAmount) || 0, gross)) : 0;
    await sendTransactional(data.driverId, "Earnings updated", `The payment for ${payment.ref || jobId} was approved. Your earnings from this job are now payable according to CMT's withdrawal rules.`, [
      ["Reference", payment.ref || jobId],
      ["Gross", amount(gross)],
      ["CMT commission", amount(commission)],
      ...(cashHeld > 0 ? [["Cash collected from the passenger", amount(cashHeld)]] : []),
      ["Payable digitally", amount(gross - commission - cashHeld)],
    ], jobId, "driver_earnings");
  } catch (error) {
    console.error(`CMT driver earnings email failed: ${safeError(error)}`);
  }
}

const emailOnDriverCreated = onDocumentCreated({ document: "drivers/{driverId}", secrets: brevoSecrets }, emailTrigger(async (event) => {
  const driver = event.data.data(), driverId = event.params.driverId;
  const details = [["Driver", driver.fullName || driverId], ["Category", driver.category || "—"], ["Status", "Pending review"]];
  await sendToUsers(await adminIds(), (uid) => ({ userId: uid, template: "transactional", data: { title: "New CMT driver application", message: "A driver application is waiting for review.", details }, relatedId: driverId, relatedType: "driver" }));
  const ownerId = driver.uid || event.params.driverId;
  await sendTransactional(ownerId, "Driver application received", "Your CMT driver application was submitted. An administrator will review your documents.", details, driverId, "driver");
}));

const emailOnDriverUpdated = onDocumentUpdated({ document: "drivers/{driverId}", secrets: brevoSecrets }, emailTrigger(async (event) => {
  const before = event.data.before.data(), after = event.data.after.data();
  if (before.verificationStatus === after.verificationStatus) return;
  const driverId = after.uid || event.params.driverId;
  await sendTransactional(driverId, `Driver application ${String(after.verificationStatus).replaceAll("_", " ")}`, `CMT updated your driver application status to ${String(after.verificationStatus).replaceAll("_", " ")}.`, [["Status", String(after.verificationStatus).replaceAll("_", " ")]], event.params.driverId, "driver");
}));

async function supportEmail(collection, event) {
  const ticket = event.data.data(), ticketId = event.params.ticketId || event.params.complaintId || event.params.documentId;
  await sendToUsers(await adminIds(), (uid) => ({ userId: uid, template: "transactional", data: { title: `New CMT ${collection === "complaints" ? "complaint" : "support ticket"}`, message: ticket.subject || ticket.message || "A new CMT request was submitted.", details: [["Reference", ticketId], ["Status", ticket.status || "open"]] }, relatedId: ticketId, relatedType: collection }));
}
const emailOnSupportTicketCreated = onDocumentCreated({ document: "support_tickets/{ticketId}", secrets: brevoSecrets }, emailTrigger((event) => supportEmail("support_tickets", event)));
const emailOnComplaintCreated = onDocumentCreated({ document: "complaints/{complaintId}", secrets: brevoSecrets }, emailTrigger((event) => supportEmail("complaints", event)));

async function supportStatusEmail(collection, event) {
  const before = event.data.before.data(), after = event.data.after.data();
  if (before.status === after.status) return;
  const ticketId = event.params.ticketId || event.params.complaintId;
  const status = String(after.status || "updated").replaceAll("_", " ");
  await sendTransactional(after.userId, `CMT ${collection === "complaints" ? "complaint" : "support ticket"} ${status}`, `Your CMT ${collection === "complaints" ? "complaint" : "support ticket"} status is now ${status}.`, [["Reference", ticketId], ["Status", status]], ticketId, collection);
}
const emailOnSupportTicketUpdated = onDocumentUpdated({ document: "support_tickets/{ticketId}", secrets: brevoSecrets }, emailTrigger((event) => supportStatusEmail("support_tickets", event)));
const emailOnComplaintUpdated = onDocumentUpdated({ document: "complaints/{complaintId}", secrets: brevoSecrets }, emailTrigger((event) => supportStatusEmail("complaints", event)));

const emailOnWithdrawalCreated = onDocumentCreated({ document: "withdrawals/{withdrawalId}", secrets: brevoSecrets }, emailTrigger(async (event) => {
  const withdrawal = event.data.data(), withdrawalId = event.params.withdrawalId;
  const details = [["Reference", withdrawalId], ["Amount", amount(withdrawal.amount)], ["Status", String(withdrawal.status || "pending").replaceAll("_", " ")]];
  if (withdrawal.type === "settlement") {
    await sendTransactional(withdrawal.driverId, "Commission payment recorded", "CMT recorded your commission payment. It has been added back to your driver balance.", details, withdrawalId, "withdrawal");
    return;
  }
  await sendTransactional(withdrawal.driverId, "Withdrawal request received", "Your withdrawal request is waiting for administrator review. No payment is made automatically.", details, withdrawalId, "withdrawal");
  await sendToUsers(await adminIds(), (uid) => ({ userId: uid, template: "transactional", data: { title: "New CMT withdrawal request", message: "A driver withdrawal request is waiting for review.", details: [...details, ["Driver", withdrawal.driverName || withdrawal.driverId || ""]] }, relatedId: withdrawalId, relatedType: "withdrawal" }));
}));

const emailOnWithdrawalUpdated = onDocumentUpdated({ document: "withdrawals/{withdrawalId}", secrets: brevoSecrets }, emailTrigger(async (event) => {
  const before = event.data.before.data(), after = event.data.after.data();
  if (before.status === after.status || after.type === "settlement") return;
  const withdrawalId = event.params.withdrawalId;
  const details = [["Reference", withdrawalId], ["Amount", amount(after.amount)], ["Status", String(after.status).replaceAll("_", " ")]];
  await sendTransactional(after.driverId, `Withdrawal ${String(after.status).replaceAll("_", " ")}`, `Your CMT withdrawal request is now ${String(after.status).replaceAll("_", " ")}.`, details, withdrawalId, "withdrawal");
}));

// Security notification: a password reset through the OTP flow updates
// passwordResetAt on the profile; tell the account holder immediately.
const emailOnUserUpdated = onDocumentUpdated({ document: "users/{userId}", secrets: brevoSecrets }, emailTrigger(async (event) => {
  const before = event.data.before.data(), after = event.data.after.data();
  const stamp = (v) => v?.toMillis ? v.toMillis() : (v ? String(v) : null);
  if (stamp(before.passwordResetAt) === stamp(after.passwordResetAt) || !after.passwordResetAt) return;
  await sendTransactional(event.params.userId, "Security: your CMT password was changed", "Your CMT password was just changed using an email verification code. If this was not you, contact CMT support immediately and secure your email account.", [["Time (UTC)", dateString(after.passwordResetAt)]], event.params.userId, "security");
}));

module.exports = {
  testBrevoEmail,
  brevoConfigStatus,
  emailOnWithdrawalCreated,
  emailOnWithdrawalUpdated,
  emailOnUserUpdated,
  requestEmailVerificationOtp,
  verifyEmailOtp,
  requestPasswordResetOtp,
  verifyPasswordResetOtp,
  requestEmailLoginOtp,
  verifyEmailLoginOtp,
  emailOnUserCreated,
  emailOnBookingCreated,
  emailOnDeliveryCreated,
  emailOnBookingUpdated,
  emailOnDeliveryUpdated,
  emailOnPaymentCreated,
  emailOnPaymentUpdated,
  emailOnDriverCreated,
  emailOnDriverUpdated,
  emailOnSupportTicketCreated,
  emailOnComplaintCreated,
  emailOnSupportTicketUpdated,
  emailOnComplaintUpdated,
};
