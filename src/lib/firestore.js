import { getFirestore, initializeFirestore, persistentLocalCache, persistentMultipleTabManager } from "firebase/firestore";
import { app } from "./firebaseApp.js";

// Firestore lives in its own module so that code on the critical boot path
// (App shell, auth state, landing page) can load it on demand instead of
// paying for the SDK before a visitor has signed in or needed any app data.
// IndexedDB makes repeat visits and offline reads cheaper; if a browser cannot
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
// Explicit re-exports keep the on-demand Firestore chunk lean.
export { collection, doc, getDocFromServer, getDocs, limit, onSnapshot, orderBy, query, where } from "firebase/firestore";
