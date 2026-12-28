/* CMT Firebase Cloud Messaging service worker. No Firebase Storage is used. */
importScripts("https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js");
firebase.initializeApp({
  apiKey: "AIzaSyC-j51pp64XIRtJ2WkBR58gzo1gRdT_6JA",
  authDomain: "cmt-97eeb.firebaseapp.com",
  projectId: "cmt-97eeb",
  messagingSenderId: "395336450736",
  appId: "1:395336450736:web:545efd727ee90842a2f175"
});
const messaging = firebase.messaging();
messaging.onBackgroundMessage((payload) => {
  const notification = payload.notification || {};
  const data = payload.data || {};
  self.registration.showNotification(notification.title || data.title || "CMT", {
    body: notification.body || data.body || "You have a new CMT update.",
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    tag: data.notificationId || data.bookingId || data.deliveryId || undefined,
    data: { ...data, url: data.url || "/notifications" }
  });
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(clients.openWindow(event.notification.data?.url || "/notifications"));
});
