/**
 * Public, build-time configuration for the CMT web app.
 *
 * Vite inlines every VITE_* value into the built bundle at BUILD TIME, so a
 * variable added on the host after a deployment was built has no effect until
 * that deployment is rebuilt. Everything exported here is therefore public by
 * design (the project identifier, the browser key, map and push keys).
 *
 * Documentation of every variable lives in `.env.example`. Secrets never
 * belong here: they are read only by the serverless functions / Cloud
 * Functions (see api/ and functions/).
 *
 * The identifiers below are CMT's own project values. They ship as fallbacks
 * so that a missing or misnamed variable on a deployment degrades into a
 * working app instead of a blank screen; set the real variables anyway so
 * each environment is explicit.
 */

const env = import.meta.env || {};

/** Dashboard-pasted values often carry a trailing newline or surrounding
 *  quotes; trim them so a correctly configured deployment is not rejected
 *  for formatting alone. */
const cleanEnv = (value) => {
  let v = String(value || "").trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) v = v.slice(1, -1).trim();
  return v;
};

export const firebaseConfig = {
  apiKey: cleanEnv(env.VITE_FIREBASE_API_KEY) || "AIzaSyC-j51pp64XIRtJ2WkBR58gzo1gRdT_6JA",
  authDomain: cleanEnv(env.VITE_FIREBASE_AUTH_DOMAIN) || "cmt-97eeb.firebaseapp.com",
  projectId: cleanEnv(env.VITE_FIREBASE_PROJECT_ID) || "cmt-97eeb",
  messagingSenderId: cleanEnv(env.VITE_FIREBASE_MESSAGING_SENDER_ID) || "395336450736",
  appId: cleanEnv(env.VITE_FIREBASE_APP_ID) || "1:395336450736:web:545efd727ee90842a2f175",
};

/**
 * Optional: enables web push notifications. This is the PUBLIC Web Push
 * certificate key (Firebase Console → Project settings → Cloud Messaging →
 * Web Push certificates), baked in at build time — changing it on Vercel
 * requires a redeploy. The primary name is VITE_FCM_VAPID_KEY;
 * VITE_FIREBASE_VAPID_KEY is accepted as an alias for deployments that were
 * configured under that name. It is safe to publish (it identifies the
 * browser subscription, it cannot send messages).
 */
export const FCM_VAPID_KEY = cleanEnv(env.VITE_FCM_VAPID_KEY) || cleanEnv(env.VITE_FIREBASE_VAPID_KEY) || "";

/** Optional: contact details shown on the legal pages (empty = in-app Support). */
export const CONTACT_EMAIL = env.VITE_CONTACT_EMAIL || "";
export const CONTACT_PHONE = env.VITE_CONTACT_PHONE || "";

/**
 * Secure road-routing endpoint. The browser never calls the routing provider
 * directly and never holds its API key: it posts pickup/destination to this
 * server-side endpoint, which holds the openrouteservice key and returns the
 * calculated road route. A relative path works on the deployed site; the
 * Firebase callable is used as a fallback when the endpoint is absent.
 */
export const ROUTING_ENDPOINT = env.VITE_ROUTING_ENDPOINT || "/api/route";

/**
 * Presence-only diagnostics for the internal admin panel. Values are never
 * exposed — only whether the public configuration exists, which is the usual
 * cause of "maps do nothing" or "push cannot be enabled" after a deploy.
 */
export function publicConfigStatus() {
  return {
    routing: Boolean(ROUTING_ENDPOINT),
    push: Boolean(FCM_VAPID_KEY),
    contact: Boolean(CONTACT_EMAIL || CONTACT_PHONE),
  };
}
