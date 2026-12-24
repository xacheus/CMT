import { arrayUnion, doc, updateDoc } from "firebase/firestore";
import { getCurrentUser, getFcmMessaging } from "./firebaseApp.js";
import { FCM_VAPID_KEY } from "./env.js";
import { db } from "./firestore";

export async function enablePushNotifications() {
  if (!("Notification" in window) || !("serviceWorker" in navigator)) throw new Error("This browser does not support push notifications");
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Notification permission was not granted");
  const messaging = await getFcmMessaging();
  if (!messaging) throw new Error("Push notifications are not supported in this browser.");
  const vapidKey = FCM_VAPID_KEY;
  if (!vapidKey) throw new Error("Push notifications are not available on this device right now.");
  const [{ getToken }, registration] = await Promise.all([
    import("firebase/messaging"),
    navigator.serviceWorker.register("/cmt-push-sw.js", { scope: "/cmt-push/" }),
  ]);
  const token = await getToken(messaging, { vapidKey, serviceWorkerRegistration: registration });
  if (!token) throw new Error("Could not obtain a push token");
  const user = await getCurrentUser();
  if (user) await updateDoc(doc(db, "users", user.uid), { fcmTokens: arrayUnion(token) });
  return token;
}
