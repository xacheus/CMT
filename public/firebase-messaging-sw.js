/* CMT Firebase Cloud Messaging service worker. No Firebase Storage is used. */
importScripts("https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js");
firebase.initializeApp({
  apiKey: "AIzaSyC-j51pp64XIRtJ2WkBR58gzo1gRdT_6JA",
  authDomain: "cmt-97eeb.firebaseapp.com",
  projectId: "cmt-97eeb",
  storageBucket: "cmt-97eeb.firebasestorage.app",
  messagingSenderId: "395336450736",
  appId: "1:395336450736:web:545efd727ee90842a2f175"
});
const messaging = firebase.messaging();
messaging.onBackgroundMessage((payload) => {
  const notification = payload.notification || {};
  self.registration.showNotification(notification.title || "CMT", {
    body: notification.body || "You have a new CMT update.",
    icon: "/cmt-logo.webp",
    data: payload.data || {}
  });
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(clients.openWindow(event.notification.data?.url || "/notifications"));
});
