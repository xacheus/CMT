/**
 * The single CMT client for the account/records service.
 *
 * Performance: only the tiny core module is imported statically, and this
 * file itself is loaded on demand (after first paint). The heavier
 * authentication SDK is fetched the first time a page actually needs it, so
 * the public homepage never waits for it.
 *
 * Nothing in this file names an internal provider in customer-facing text;
 * the technical identifiers here stay in source/deployment configuration.
 */
import { initializeApp } from "firebase/app";
import { firebaseConfig } from "./env.js";

export const app = initializeApp(firebaseConfig);

let authPromise = null;

/** Lazily initialise the authentication SDK and resolve the auth instance. */
export function getAuthInstance() {
  if (!authPromise) {
    authPromise = import("firebase/auth").then(({ getAuth }) => getAuth(app));
  }
  return authPromise;
}

/** The signed-in user's ID token (for trusted upload signers), or "". */
export async function getCurrentIdToken(forceRefresh = false) {
  try {
    const auth = await getAuthInstance();
    return (await auth.currentUser?.getIdToken(forceRefresh)) || "";
  } catch {
    return "";
  }
}

export async function signInWithEmailPassword(email, password) {
  const [{ signInWithEmailAndPassword }, auth] = await Promise.all([import("firebase/auth"), getAuthInstance()]);
  return signInWithEmailAndPassword(auth, email, password);
}

export async function createEmailAccount(email, password) {
  const [{ createUserWithEmailAndPassword }, auth] = await Promise.all([import("firebase/auth"), getAuthInstance()]);
  return createUserWithEmailAndPassword(auth, email, password);
}

export async function signInWithToken(token) {
  const [{ signInWithCustomToken }, auth] = await Promise.all([import("firebase/auth"), getAuthInstance()]);
  return signInWithCustomToken(auth, token);
}

export async function signOutCurrentUser() {
  const [{ signOut }, auth] = await Promise.all([import("firebase/auth"), getAuthInstance()]);
  return signOut(auth);
}

/** Resolve the current user without subscribing (used by upload helpers). */
export async function getCurrentUser() {
  const auth = await getAuthInstance();
  return auth.currentUser || null;
}

let fcmPromise = null;
/** Load the push SDK only when a user explicitly enables notifications. */
export async function getFcmMessaging() {
  if (!fcmPromise) {
    fcmPromise = (async () => {
      try {
        const { getMessaging, isSupported } = await import("firebase/messaging");
        if (await isSupported()) return getMessaging(app);
      } catch { /* unsupported browser or unavailable push service */ }
      return null;
    })();
  }
  return fcmPromise;
}
