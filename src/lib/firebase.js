import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import { getFirestore, initializeFirestore, persistentLocalCache, persistentMultipleTabManager } from "firebase/firestore";

export const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || "AIzaSyC-j51pp64XIRtJ2WkBR58gzo1gRdT_6JA",
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || "cmt-97eeb.firebaseapp.com",
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || "cmt-97eeb",
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || "395336450736",
  appId: import.meta.env.VITE_FIREBASE_APP_ID || "1:395336450736:web:545efd727ee90842a2f175",
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

// IndexedDB makes repeat visits and offline reads cheaper. If a browser cannot
// provide persistence (or another tab owns it), Firestore safely uses memory.
let firestore;
try {
  if (typeof window !== "undefined" && "indexedDB" in window) {
    firestore = initializeFirestore(app, {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
    });
  } else {
    firestore = getFirestore(app);
  }
} catch {
  firestore = getFirestore(app);
}
export const db = firestore;

// Firebase Storage is intentionally never imported or initialized. All media uses Cloudinary.
// Load FCM only when the user explicitly enables push notifications.
export async function getFcmMessaging() {
  try {
    const { getMessaging, isSupported } = await import("firebase/messaging");
    if (await isSupported()) return getMessaging(app);
  } catch { /* unsupported browser or unavailable FCM */ }
  return null;
}

export const GOOGLE_MAPS_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || "";
