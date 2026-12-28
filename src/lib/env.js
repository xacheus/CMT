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

export const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY || "AIzaSyC-j51pp64XIRtJ2WkBR58gzo1gRdT_6JA",
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || "cmt-97eeb.firebaseapp.com",
  projectId: env.VITE_FIREBASE_PROJECT_ID || "cmt-97eeb",
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID || "395336450736",
  appId: env.VITE_FIREBASE_APP_ID || "1:395336450736:web:545efd727ee90842a2f175",
};

/** Optional: enables web push notifications. */
export const FCM_VAPID_KEY = env.VITE_FCM_VAPID_KEY || "";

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
