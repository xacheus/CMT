import { arrayRemove, arrayUnion, doc, updateDoc } from "firebase/firestore";
import { getCurrentUser, getFcmMessaging } from "./firebaseApp.js";
import { FCM_VAPID_KEY } from "./env.js";
import { db } from "./firestore.js";

/**
 * Web push registration (opt-in, per device).
 *
 * Failure taxonomy — each cause gets its own honest message instead of one
 * generic "unavailable":
 *  - unsupported: this browser/device cannot do Web Push at all;
 *  - permission: the user (or browser policy) has not granted permission —
 *    this can only be changed in the browser's site settings, re-asking
 *    forever would be dishonest;
 *  - not_configured: no public Web Push key is baked into this deployment
 *    (VITE_FCM_VAPID_KEY empty at build time). Nothing the user does can
 *    fix this on the device; CMT support must configure + redeploy;
 *  - token: permission was granted but no registration token was issued.
 *
 * Push is an enhancement only: in-app notifications (Firestore) work
 * independently whether or not any of this succeeds.
 */

export class PushUnavailableError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

const UNSUPPORTED = "Push notifications are not supported in this browser. In-app CMT notifications will still work.";
const NOT_CONFIGURED = "Push notifications are not enabled on this CMT deployment yet, so no device token was registered. Please contact CMT support. In-app CMT notifications will still work.";
const BLOCKED = "Notification permission is blocked for CMT in this browser. Allow notifications in your browser site settings, then tap Enable push again.";

function pushSupported() {
  return typeof window !== "undefined" && "Notification" in window && "serviceWorker" in navigator && "PushManager" in window;
}

export function pushPermissionState() {
  if (!pushSupported()) return "unsupported";
  return Notification.permission; // "default" | "granted" | "denied"
}

async function storeToken(token) {
  const user = await getCurrentUser();
  if (user) await updateDoc(doc(db, "users", user.uid), { fcmTokens: arrayUnion(token) });
  return token;
}

export async function enablePushNotifications() {
  if (!pushSupported()) throw new PushUnavailableError("unsupported", UNSUPPORTED);
  const permission = await Notification.requestPermission();
  if (permission === "denied") throw new PushUnavailableError("permission", BLOCKED);
  if (permission !== "granted") throw new PushUnavailableError("permission", "Notification permission was not granted. Tap Enable push and allow CMT notifications.");
  const messaging = await getFcmMessaging();
  if (!messaging) throw new PushUnavailableError("unsupported", UNSUPPORTED);
  const vapidKey = FCM_VAPID_KEY;
  if (!vapidKey) throw new PushUnavailableError("not_configured", NOT_CONFIGURED);
  let registration;
  try {
    registration = await navigator.serviceWorker.register("/cmt-push-sw.js", { scope: "/cmt-push/" });
  } catch {
    throw new PushUnavailableError("token", "CMT could not start the notification service on this device. Please try again.");
  }
  let token;
  try {
    const { getToken } = await import("firebase/messaging");
    token = await getToken(messaging, { vapidKey, serviceWorkerRegistration: registration });
  } catch (error) {
    // A permission-blocked browser surfaces here as messaging/permission-blocked.
    if (String(error?.code || "").includes("permission-blocked")) throw new PushUnavailableError("permission", BLOCKED);
    throw new PushUnavailableError("token", "CMT could not obtain a push token on this device. Please try again.");
  }
  if (!token) throw new PushUnavailableError("token", "CMT could not obtain a push token on this device. Please try again.");
  // arrayUnion de-duplicates: re-enabling on the same device never stores
  // the same token twice, so no duplicate pushes result.
  await storeToken(token);
  return token;
}

/** Remove this device's token (best effort) — used when the user opts out. */
export async function disablePushNotifications(token) {
  const value = token || null;
  if (!value) return;
  const user = await getCurrentUser();
  if (user) await updateDoc(doc(db, "users", user.uid), { fcmTokens: arrayRemove(value) }).catch(() => {});
}

/**
 * Foreground messages (app open): Firebase does not display these itself.
 * The callback receives { title, body, data } so the app can surface them
 * through its own in-app notification UI. Returns an unsubscribe function.
 */
export async function onForegroundMessage(callback) {
  if (!pushSupported() || Notification.permission !== "granted") return () => {};
  const messaging = await getFcmMessaging();
  if (!messaging) return () => {};
  const { onMessage } = await import("firebase/messaging");
  return onMessage(messaging, (payload) => {
    callback({
      title: payload?.notification?.title || payload?.data?.title || "CMT",
      body: payload?.notification?.body || payload?.data?.body || "You have a new CMT update.",
      data: payload?.data || {},
    });
  });
}
