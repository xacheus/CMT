import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";

export const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || "AIzaSyC-j51pp64XIRtJ2WkBR58gzo1gRdT_6JA",
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || "cmt-97eeb.firebaseapp.com",
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || "cmt-97eeb",
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || "395336450736",
  appId: import.meta.env.VITE_FIREBASE_APP_ID || "1:395336450736:web:545efd727ee90842a2f175",
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

// Firestore is initialized on demand in ./firestore.js so anonymous visitors
// do not download the Firestore SDK before it is needed.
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
