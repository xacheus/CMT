const { onRequest, onCall, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentCreated, onDocumentUpdated } = require("firebase-functions/v2/firestore");
const admin = require("firebase-admin");
const cloudinary = require("cloudinary").v2;
const { defineSecret } = require("firebase-functions/params");

const cloudinaryApiKey = defineSecret("CLOUDINARY_API_KEY");
const cloudinaryApiSecret = defineSecret("CLOUDINARY_API_SECRET");
const cloudinaryCloudName = defineSecret("CLOUDINARY_CLOUD_NAME");
const cloudinarySecrets = [cloudinaryApiKey, cloudinaryApiSecret, cloudinaryCloudName];

// Signed upload preset applied to every browser upload. Not a secret: it is
// the "CMT" preset in Cloudinary Console → Settings → Upload → Upload
// presets for cloud hpxm6znp (Signing mode: Signed). Rename only if that
// preset is renamed/replaced; an empty override disables the preset.
const CLOUDINARY_UPLOAD_PRESET = process.env.CLOUDINARY_UPLOAD_PRESET === undefined
  ? "CMT"
  : process.env.CLOUDINARY_UPLOAD_PRESET.trim();

admin.initializeApp();
const db = admin.firestore();
const { FieldValue } = admin.firestore;

/**
 * Resolve Cloudinary credentials for the sign function: Secret Manager values
 * (bound via `secrets` on cmtCloudinarySign) first, plain env vars second, and
 * a single CLOUDINARY_URL (cloudinary://<api_key>:<api_secret>@<cloud>) as a
 * parsed fallback. Called per-request so config reads bound secret values.
 */
function cloudinaryCredentials() {
  // Trim every source: secrets/values pasted into a dashboard frequently
  // carry a trailing newline or surrounding quotes, which would otherwise
  // make Cloudinary reject an otherwise-correct signature.
  const cleanValue = (value) => {
    let v = String(value || "").trim();
    if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
      v = v.slice(1, -1).trim();
    }
    return v;
  };
  let apiKey = cleanValue(cloudinaryApiKey.value()) || cleanValue(process.env.CLOUDINARY_API_KEY);
  let apiSecret = cleanValue(cloudinaryApiSecret.value()) || cleanValue(process.env.CLOUDINARY_API_SECRET);
  let cloudName = cleanValue(cloudinaryCloudName.value()) || cleanValue(process.env.CLOUDINARY_CLOUD_NAME);
  if (process.env.CLOUDINARY_URL) {
    try {
      const parsed = new URL(cleanValue(process.env.CLOUDINARY_URL));
      apiKey = apiKey || cleanValue(decodeURIComponent(parsed.username || ""));
      apiSecret = apiSecret || cleanValue(decodeURIComponent(parsed.password || ""));
      cloudName = cloudName || cleanValue(parsed.host || "");
    } catch { /* malformed CLOUDINARY_URL: fall through to missing-config handling */ }
  }
  const missing = [];
  if (!apiKey) missing.push("CLOUDINARY_API_KEY");
  if (!apiSecret) missing.push("CLOUDINARY_API_SECRET");
  if (!cloudName) missing.push("CLOUDINARY_CLOUD_NAME");
  const ready = missing.length === 0;
  if (ready) cloudinary.config({ cloud_name: cloudName, api_key: apiKey, api_secret: apiSecret, secure: true });
  return { ready, missing, apiKey, apiSecret, cloudName };
}

const ACTIVE_FOLDERS = new Set(["passengers", "drivers", "vehicles", "verification", "deliveries", "payments"]);
const allowedOrigins = () => (process.env.CMT_ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
function originAllowed(origin) {
  if (!origin) return true;
  if (allowedOrigins().includes(origin)) return true;
  if (/^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin)) return true;
  if (/^https:\/\/[a-z0-9-]+\.e2b\.app$/i.test(origin)) return true;
  if (["http://localhost:5173", "https://cmt-97eeb.web.app", "https://cmt-97eeb.firebaseapp.com"].includes(origin)) return true;
  return false;
}
function cors(req, res) {
  const origin = req.get("origin");
  if (origin && originAllowed(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Vary", "Origin");
  }
  res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.set("Access-Control-Allow-Methods", "POST, DELETE, OPTIONS");
  if (req.method === "OPTIONS") { res.status(204).send(""); return true; }
  return false;
}
async function requestUser(req) {
  const header = req.get("authorization") || "";
  if (!header.startsWith("Bearer ")) throw new Error("A Firebase ID token is required");
  const decoded = await admin.auth().verifyIdToken(header.slice(7));
  const profile = await db.doc(`users/${decoded.uid}`).get();
  if (!profile.exists || profile.data().status !== "active") throw new Error("Account is not active");
  return { uid: decoded.uid, profile: profile.data() };
}
function httpError(res, status, message) { res.status(status).json({ error: { message } }); }

/** Signed Cloudinary uploads/deletes. The API secret never leaves this function. */
exports.cmtCloudinarySign = onRequest({ secrets: cloudinarySecrets }, async (req, res) => {
  if (cors(req, res)) return;
  try {
    const cloudinaryCreds = cloudinaryCredentials();
    if (!cloudinaryCreds.ready) return httpError(res, 503, `Cloudinary signed uploads are not configured. Set ${cloudinaryCreds.missing.join(", ")} in Firebase Secret Manager (see scripts/setup-cloudinary.sh), then redeploy Functions. Variables set only on Vercel do not reach this function.`);
    const user = await requestUser(req);
    if (req.method === "POST") {
      const { folder, resourceType = "image", ownerId } = req.body || {};
      if (!folder || !["image", "raw"].includes(resourceType)) return httpError(res, 400, "Invalid folder or resource type");
      const parts = folder.split("/");
      if (parts[0] !== "cmt" || parts.length < 2) return httpError(res, 400, "Invalid CMT folder");
      if (parts[1] === "banners") {
        if (user.profile.role !== "admin") return httpError(res, 403, "Only administrators can upload banners");
      } else {
        if (!ACTIVE_FOLDERS.has(parts[1]) || parts.length !== 3 || parts[2] !== user.uid || ownerId !== user.uid) return httpError(res, 403, "Upload folder does not belong to this user");
      }
      const timestamp = Math.floor(Date.now() / 1000);
      const paramsToSign = { folder, timestamp };
      if (CLOUDINARY_UPLOAD_PRESET) paramsToSign.upload_preset = CLOUDINARY_UPLOAD_PRESET;
      const signature = cloudinary.utils.api_sign_request(paramsToSign, cloudinaryCreds.apiSecret);
      return res.json({ timestamp, signature, apiKey: cloudinaryCreds.apiKey, uploadPreset: CLOUDINARY_UPLOAD_PRESET || undefined });
    }
    if (req.method === "DELETE") {
      const { publicId, resourceType = "image" } = req.body || {};
      if (!publicId || !publicId.startsWith("cmt/") || publicId.includes("..") || !["image", "raw"].includes(resourceType)) return httpError(res, 400, "Invalid Cloudinary public ID");
      if (user.profile.role !== "admin" && !publicId.includes(`/${user.uid}/`)) return httpError(res, 403, "You can only delete your own uploads");
      const result = await cloudinary.uploader.destroy(publicId, { resource_type: resourceType });
      return res.json({ result });
    }
    return httpError(res, 405, "Method not allowed");
  } catch (error) {
    return httpError(res, 401, error.message || "Unauthorized");
  }
});

async function requireAdmin(request) {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in required");
  const profile = await db.doc(`users/${request.auth.uid}`).get();
  if (!profile.exists || profile.data().role !== "admin" || profile.data().status !== "active") throw new HttpsError("permission-denied", "Administrator role required");
  return request.auth.uid;
}
async function notifyUsers(userIds, title, body, data = {}) {
  const ids = [...new Set(userIds.filter(Boolean))];
  for (let i = 0; i < ids.length; i += 400) {
    const batch = db.batch();
    ids.slice(i, i + 400).forEach((userId) => batch.set(db.collection("notifications").doc(), { userId, title, body, data, read: false, createdAt: FieldValue.serverTimestamp() }));
    await batch.commit();
  }
}
async function adminIds() {
  const snap = await db.collection("users").where("role", "==", "admin").get();
  return snap.docs.filter((d) => d.data().status === "active").map((d) => d.id);
}
async function audit(adminUid, action, targetType, targetId, details = {}) {
  await db.collection("audit_logs").add({ adminUid, action, targetType, targetId, details, createdAt: FieldValue.serverTimestamp() });
}

exports.reviewPayment = onCall(async (request) => {
  const adminUid = await requireAdmin(request);
  const { paymentId, decision, reason = "" } = request.data || {};
  if (!paymentId || !["approved", "rejected", "under_review"].includes(decision)) throw new HttpsError("invalid-argument", "Valid payment and decision required");
  if (decision === "rejected" && !reason.trim()) throw new HttpsError("invalid-argument", "Rejection reason required");
  const ref = db.doc(`payments/${paymentId}`);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref); if (!snap.exists) throw new HttpsError("not-found", "Payment not found");
    const payment = snap.data();
    if (["refunded", "approved"].includes(payment.status)) throw new HttpsError("failed-precondition", "This payment is already finalized");
    const booking = payment.bookingId ? db.doc(`bookings/${payment.bookingId}`) : payment.deliveryId ? db.doc(`deliveries/${payment.deliveryId}`) : null;
    const bookingSnap = booking ? await tx.get(booking) : null;
    const alreadyPaid = bookingSnap?.exists && bookingSnap.data().paymentStatus === "approved";
    if (alreadyPaid && decision === "approved") throw new HttpsError("failed-precondition", "This trip is already paid by another payment");
    // Same rule as walletEffect() in src/lib/money.js: top-ups credit the wallet,
    // wallet payments debit only the wallet portion (a split payment leaves the
    // cash remainder with the driver, so it must never leave the wallet too).
    const isTopup = payment.type === "wallet_topup", amount = payment.amount || 0;
    const walletPortion = () => {
      if (payment.method !== "cmt_wallet") return 0;
      const split = Number(payment.walletAmount);
      return Number.isFinite(split) && split >= 0 ? Math.min(split, amount) : amount;
    };
    const delta = decision !== "approved" ? 0 : isTopup ? amount : -walletPortion();
    const wallet = delta ? db.doc(`wallets/${payment.userId}`) : null;
    const walletSnap = wallet ? await tx.get(wallet) : null;
    const balance = walletSnap?.exists ? walletSnap.data().balance || 0 : 0;
    if (balance + delta < -0.005) throw new HttpsError("failed-precondition", "The customer's wallet does not cover this payment");
    tx.update(ref, { status: decision, reviewedBy: adminUid, reviewedAt: FieldValue.serverTimestamp(), ...(decision === "rejected" ? { rejectionReason: reason } : {}) });
    if (bookingSnap?.exists) tx.update(booking, { paymentStatus: alreadyPaid ? "approved" : decision });
    if (wallet) {
      tx.set(wallet, { userId: payment.userId, balance: +(balance + delta).toFixed(2), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      tx.set(db.collection("wallet_transactions").doc(), { userId: payment.userId, amount: delta, type: isTopup ? "wallet_topup" : "trip_payment", paymentId, createdAt: FieldValue.serverTimestamp() });
    }
    tx.set(db.collection("notifications").doc(), { userId: payment.userId, title: isTopup ? `Wallet deposit ${decision}` : `Payment ${decision}`, body: decision === "approved" ? (isTopup ? `Your wallet deposit of ${amount} ZMW was approved and credited.` : `Your payment for ${payment.ref || "CMT"} was approved.`) : (isTopup ? `Your wallet deposit was rejected: ${reason}` : `Your payment was rejected: ${reason}`), read: false, createdAt: FieldValue.serverTimestamp() });
    tx.set(db.collection("audit_logs").doc(), { adminUid, action: `payment.${decision}`, targetType: "payments", targetId: paymentId, details: { decision, reason, bookingId: payment.bookingId || null, deliveryId: payment.deliveryId || null }, createdAt: FieldValue.serverTimestamp() });
  });
  return { ok: true };
});

exports.refundPayment = onCall(async (request) => {
  const adminUid = await requireAdmin(request);
  const { paymentId } = request.data || {}; if (!paymentId) throw new HttpsError("invalid-argument", "paymentId required");
  const ref = db.doc(`payments/${paymentId}`);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref); if (!snap.exists) throw new HttpsError("not-found", "Payment not found");
    const payment = snap.data(); if (payment.status !== "approved") throw new HttpsError("failed-precondition", "Only approved payments can be refunded");
    const wallet = db.doc(`wallets/${payment.userId}`); const ws = await tx.get(wallet);
    const booking = payment.bookingId ? db.doc(`bookings/${payment.bookingId}`) : payment.deliveryId ? db.doc(`deliveries/${payment.deliveryId}`) : null;
    const bookingSnap = booking ? await tx.get(booking) : null;
    const isTopup = payment.type === "wallet_topup";
    const currentBalance = ws.exists ? ws.data().balance || 0 : 0;
    if (isTopup && currentBalance < (payment.amount || 0)) throw new HttpsError("failed-precondition", "Insufficient wallet balance for top-up reversal");
    // Refunds keep the established behaviour: a wallet payment returns what the
    // wallet actually paid, and a cash/mobile-money refund is compensated in the
    // wallet with the full amount. On a SPLIT wallet+cash payment the cash
    // remainder was handed to the driver in person, so only the wallet portion
    // returns through the balance — the cash part is a separate admin decision.
    const walletPortion = () => {
      const split = Number(payment.walletAmount);
      return Number.isFinite(split) && split >= 0 ? Math.min(split, payment.amount || 0) : payment.amount || 0;
    };
    const delta = isTopup ? -(payment.amount || 0) : payment.method === "cmt_wallet" ? walletPortion() : (payment.amount || 0);
    tx.update(ref, { status: "refunded", refundedBy: adminUid, refundedAt: FieldValue.serverTimestamp() });
    if (bookingSnap?.exists) tx.update(booking, { paymentStatus: "refunded" });
    tx.set(wallet, { userId: payment.userId, balance: Math.round((currentBalance + delta) * 100) / 100, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    tx.set(db.collection("wallet_transactions").doc(), { userId: payment.userId, amount: delta, type: isTopup ? "wallet_topup_refund" : "refund", paymentId, createdAt: FieldValue.serverTimestamp() });
    tx.set(db.collection("notifications").doc(), { userId: payment.userId, title: "Payment refunded", body: isTopup ? `Your wallet top-up of ${payment.amount || 0} ZMW was reversed.` : `Your CMT wallet was credited with ${delta} ZMW.`, read: false, createdAt: FieldValue.serverTimestamp() });
    tx.set(db.collection("audit_logs").doc(), { adminUid, action: "payment.refunded", targetType: "payments", targetId: paymentId, details: { amount: payment.amount, walletCredited: delta, cashHeldByDriver: payment.method === "cmt_wallet" && payment.walletAmount != null ? Math.max(0, (payment.amount || 0) - Number(payment.walletAmount || 0)) : 0 }, createdAt: FieldValue.serverTimestamp() });
  });
  return { ok: true };
});

exports.reviewDriver = onCall(async (request) => {
  const adminUid = await requireAdmin(request);
  const { driverId, status } = request.data || {};
  if (!driverId || !["pending", "under_review", "approved", "rejected", "suspended", "deactivated"].includes(status)) throw new HttpsError("invalid-argument", "Valid driver and status required");
  const ref = db.doc(`drivers/${driverId}`);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref); if (!snap.exists) throw new HttpsError("not-found", "Driver not found");
    const account = await tx.get(db.doc(`users/${driverId}`));
    tx.update(ref, { verificationStatus: status, reviewedBy: adminUid, reviewedAt: FieldValue.serverTimestamp(), ...(status === "approved" ? {} : { isOnline: false }) });
    // Only approval lifts a suspension; a deleted account is never brought back by a review.
    if (status === "suspended") tx.update(account.ref, { status: "suspended" });
    else if (status === "approved" && account.data()?.status === "suspended") tx.update(account.ref, { status: "active" });
    tx.set(db.collection("notifications").doc(), { userId: driverId, title: `Driver application ${status}`, body: `CMT updated your verification status to ${status}.`, read: false, createdAt: FieldValue.serverTimestamp() });
    tx.set(db.collection("audit_logs").doc(), { adminUid, action: `driver.${status}`, targetType: "drivers", targetId: driverId, details: { status }, createdAt: FieldValue.serverTimestamp() });
  });
  return { ok: true };
});

exports.broadcastNotification = onCall(async (request) => {
  const adminUid = await requireAdmin(request);
  const { audience = "all", title, body } = request.data || {};
  if (!title?.trim() || !body?.trim() || !["all", "user", "driver", "admin"].includes(audience)) throw new HttpsError("invalid-argument", "Audience, title and body required");
  const snap = await db.collection("users").get();
  const recipients = snap.docs.map((d) => d.data()).filter((u) => audience === "all" || u.role === audience);
  await notifyUsers(recipients.map((u) => u.uid), title.trim(), body.trim(), { audience });
  await audit(adminUid, "notification.broadcast", "notifications", audience, { recipients: recipients.length });
  return { recipients: recipients.length };
});

// Server-side triggers notify eligible online drivers and administrators without trusting browser messages.
exports.onBookingCreated = onDocumentCreated("bookings/{bookingId}", async (event) => {
  const booking = event.data.data();
  const drivers = await db.collection("drivers").where("isOnline", "==", true).get();
  const eligible = drivers.docs.map((d) => d.data()).filter((d) => d.verificationStatus === "approved" && d.category === booking.category);
  await notifyUsers(eligible.map((d) => d.uid), "New CMT ride request", `${booking.ref || "Ride"} · ${booking.distanceKm || ""} km · ${booking.fare || 0} ZMW`, { bookingId: event.params.bookingId });
});
exports.onDeliveryCreated = onDocumentCreated("deliveries/{deliveryId}", async (event) => {
  const delivery = event.data.data();
  const drivers = await db.collection("drivers").where("isOnline", "==", true).get();
  const eligible = drivers.docs.map((d) => d.data()).filter((d) => d.verificationStatus === "approved" && ["delivery", "moto", "bicycle"].includes(d.category));
  await notifyUsers(eligible.map((d) => d.uid), "New CMT delivery request", `${delivery.ref || "Delivery"} · ${delivery.parcelDescription || "Parcel"}`, { deliveryId: event.params.deliveryId });
});
exports.onDriverUpdated = onDocumentUpdated("drivers/{driverId}", async (event) => {
  const driver = event.data.after.data();
  if (driver.verificationStatus !== "approved" || driver.isOnline !== true) {
    await db.doc(`driver_locations/${event.params.driverId}`).set({ uid: event.params.driverId, category: driver.category, isOnline: false, verificationStatus: driver.verificationStatus, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  }
});
exports.onUserUpdated = onDocumentUpdated("users/{userId}", async (event) => {
  const user = event.data.after.data();
  if (user.status === "active" && user.role === "driver") return;
  const driver = await db.doc(`drivers/${event.params.userId}`).get();
  if (!driver.exists) return;
  await db.doc(`drivers/${event.params.userId}`).update({ isOnline: false });
  await db.doc(`driver_locations/${event.params.userId}`).set({ uid: event.params.userId, category: driver.data().category, isOnline: false, verificationStatus: driver.data().verificationStatus, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
});
exports.onPaymentCreated = onDocumentCreated("payments/{paymentId}", async (event) => {
  const payment = event.data.data();
  const title = payment.type === "wallet_topup" ? "New wallet deposit" : "New manual payment";
  await notifyUsers(await adminIds(), title, `${payment.ref || "Payment"} · ${payment.amount || 0} ZMW · ${(payment.method || "").replaceAll("_", " ")}`, { paymentId: event.params.paymentId });
});
exports.onDriverCreated = onDocumentCreated("drivers/{driverId}", async (event) => {
  const driver = event.data.data(); await notifyUsers(await adminIds(), "New driver application", `${driver.fullName || "Driver"} · ${driver.category || ""}`, { driverId: event.params.driverId });
});
for (const [name, collection] of [["onSupportTicketCreated", "support_tickets"], ["onComplaintCreated", "complaints"]]) {
  exports[name] = onDocumentCreated(`${collection}/{documentId}`, async (event) => {
    const ticket = event.data.data(); await notifyUsers(await adminIds(), `New CMT ${collection === "complaints" ? "complaint" : "support ticket"}`, ticket.subject || ticket.message || "New request", { ticketId: event.params.documentId });
  });
}
exports.onBookingUpdated = onDocumentUpdated("bookings/{bookingId}", async (event) => {
  const before = event.data.before.data(), after = event.data.after.data();
  if (after.pinAttempt) await db.doc(`bookings/${event.params.bookingId}`).update({ pinAttempt: FieldValue.delete() });
  if (before.status === after.status) return;
  if (after.status === "cancelled" && before.driverId) await notifyUsers([before.driverId], "Booking cancelled", `${after.ref || "Your booking"} was cancelled.`, { bookingId: event.params.bookingId });
  if (after.status === "cancelled" && after.cancelledBy !== after.passengerId) await notifyUsers([after.passengerId], "Booking cancelled", `CMT cancelled ${after.ref || "your booking"}. You can book again.`, { bookingId: event.params.bookingId });
  const messages = {
    arriving_at_pickup: "Your driver is approaching the pickup.",
    arrived_at_pickup: "Your driver has arrived at the pickup.",
    in_progress: "Your trip has started.",
    completed: "Your trip is complete. Please rate your driver and review your payment.",
  };
  if (messages[after.status] && after.passengerId) await notifyUsers([after.passengerId], `Booking ${after.status.replaceAll("_", " ")}`, messages[after.status], { bookingId: event.params.bookingId });
});
exports.onDeliveryUpdated = onDocumentUpdated("deliveries/{deliveryId}", async (event) => {
  const before = event.data.before.data(), after = event.data.after.data();
  if (after.pinAttempt) await db.doc(`deliveries/${event.params.deliveryId}`).update({ pinAttempt: FieldValue.delete() });
  if (before.status === after.status) return;
  const messages = {
    accepted: "A courier accepted your delivery.",
    arriving_at_pickup: "Your courier is approaching the collection point.",
    arrived_at_pickup: "Your courier has arrived at the collection point.",
    parcel_collected: "Your parcel has been collected.",
    in_transit: "Your parcel is in transit.",
    delivered: "Your parcel was delivered. Please confirm the recipient PIN was verified.",
    cancelled: "Your delivery was cancelled.",
  };
  if (messages[after.status] && after.passengerId) await notifyUsers([after.passengerId], `Delivery ${after.status.replaceAll("_", " ")}`, messages[after.status], { deliveryId: event.params.deliveryId });
  if (after.status === "cancelled" && before.driverId) await notifyUsers([before.driverId], "Delivery cancelled", `${after.ref || "Delivery"} was cancelled.`, { deliveryId: event.params.deliveryId });
});
exports.onRatingCreated = onDocumentCreated("ratings/{ratingId}", async (event) => {
  const rating = event.data.data();
  // Ride ratings reference a completed booking; delivery ratings (bookingId
  // absent) reference a delivered delivery. Both update the same driver
  // aggregate, and only for the passenger/driver pair on the job itself.
  const job = rating.deliveryId
    ? await db.doc(`deliveries/${rating.deliveryId}`).get()
    : rating.bookingId ? await db.doc(`bookings/${rating.bookingId}`).get() : null;
  const jobOkStatus = rating.deliveryId ? "delivered" : "completed";
  if (!job?.exists || job.data().status !== jobOkStatus || job.data().passengerId !== rating.passengerId || job.data().driverId !== rating.driverId) return;
  const driverRef = db.doc(`drivers/${rating.driverId}`);
  await db.runTransaction(async (tx) => {
    const driver = await tx.get(driverRef); if (!driver.exists) return;
    const data = driver.data(), count = (data.ratingCount || 0) + 1;
    tx.update(driverRef, { rating: +(((data.rating || 0) * (data.ratingCount || 0) + rating.stars) / count).toFixed(2), ratingCount: count });
  });
});
// Brevo transactional email and trusted OTP endpoints are registered separately
// so email failures never interrupt the existing booking/payment workflows.
Object.assign(exports, require("./emailFunctions"));

// Secure road-routing callable (openrouteservice), registered separately so a
// routing-provider outage never interrupts booking/payment workflows.
Object.assign(exports, require("./routing"));

exports.onNotificationCreated = onDocumentCreated("notifications/{notificationId}", async (event) => {
  const notification = event.data.data();
  if (!notification?.userId) return;
  // Push is best-effort by design: the in-app notification document above is
  // already delivered, so a push failure must never fail (and retry — and
  // duplicate) this trigger. Log the real error server-side and stop.
  try {
    const user = await db.doc(`users/${notification.userId}`).get();
    const stored = user.exists ? user.data().fcmTokens : [];
    // Tolerate a legacy single string as well as the current token array.
    const rawTokens = Array.isArray(stored) ? stored : (stored ? [stored] : []);
    const tokens = [...new Set(rawTokens.map((t) => String(t || "").trim()).filter(Boolean))];
    if (!tokens.length) return;
    const url = notification.data?.url || "/notifications";
    const data = { ...Object.fromEntries(Object.entries(notification.data || {}).map(([k, v]) => [k, String(v ?? "")])), url };
    const invalid = [];
    // FCM multicasts accept at most 500 tokens per call.
    for (let i = 0; i < tokens.length; i += 500) {
      const chunk = tokens.slice(i, i + 500);
      const response = await admin.messaging().sendEachForMulticast({
        tokens: chunk,
        notification: { title: notification.title || "CMT", body: notification.body || "" },
        data,
        webpush: { fcmOptions: { link: url } },
      });
      response.responses.forEach((r, j) => {
        if (!r.success) {
          if (["messaging/registration-token-not-registered", "messaging/invalid-registration-token", "messaging/invalid-argument"].includes(r.error?.code)) invalid.push(chunk[j]);
          else console.warn(`CMT push token send failed (${r.error?.code || "unknown"}): ${String(r.error?.message || "").slice(0, 300)}`);
        }
      });
    }
    if (invalid.length) {
      await db.doc(`users/${notification.userId}`).update({ fcmTokens: FieldValue.arrayRemove(...new Set(invalid)) }).catch((error) => {
        console.error(`CMT invalid-token cleanup failed for ${notification.userId}: ${String(error?.message || error).slice(0, 300)}`);
      });
    }
  } catch (error) {
    // Distinguish credential/config failures (messaging/*_credential, app
    // not initialized) from transient ones in the log; either way the
    // in-app notification remains delivered and this trigger must not
    // retry into duplicates.
    console.error(`CMT push send failed for notification ${event.params.notificationId}: code=${error?.code || "unknown"} ${String(error?.message || error).slice(0, 500)}`);
  }
});
