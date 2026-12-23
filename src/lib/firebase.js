import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import { getFirestore } from "firebase/firestore";
import { getMessaging, isSupported } from "firebase/messaging";

export const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || "AIzaSyC-j51pp64XIRtJ2WkBR58gzo1gRdT_6JA",
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || "cmt-97eeb.firebaseapp.com",
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || "cmt-97eeb",
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || "cmt-97eeb.firebasestorage.app",
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || "395336450736",
  appId: import.meta.env.VITE_FIREBASE_APP_ID || "1:395336450736:web:545efd727ee90842a2f175",
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
// NOTE: Firebase Storage is intentionally NEVER imported/initialised. All media -> Cloudinary.

export async function getFcmMessaging() {
  try { if (await isSupported()) return getMessaging(app); } catch { /* unsupported */ }
  return null;
}
export const GOOGLE_MAPS_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || "";
