import { arrayUnion, doc, updateDoc } from "firebase/firestore";
import { auth, getFcmMessaging } from "./firebase";
import { db } from "./firestore";

export async function enablePushNotifications() {
  if (!("Notification" in window) || !("serviceWorker" in navigator)) throw new Error("This browser does not support push notifications");
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Notification permission was not granted");
  const messaging = await getFcmMessaging();
  if (!messaging) throw new Error("Firebase Cloud Messaging is not supported in this browser");
  const vapidKey = import.meta.env.VITE_FCM_VAPID_KEY;
  if (!vapidKey) throw new Error("Add VITE_FCM_VAPID_KEY to enable web push");
  const [{ getToken }, registration] = await Promise.all([
    import("firebase/messaging"),
    navigator.serviceWorker.register("/firebase-messaging-sw.js"),
  ]);
  const token = await getToken(messaging, { vapidKey, serviceWorkerRegistration: registration });
  if (!token) throw new Error("Could not obtain a push token");
  if (auth.currentUser) await updateDoc(doc(db, "users", auth.currentUser.uid), { fcmTokens: arrayUnion(token) });
  return token;
}
