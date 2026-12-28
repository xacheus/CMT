// Firebase Messaging stub: capture runs without push. isSupported() is
// awaited by the app's FCM helper before anything else, so a plain false
// keeps every caller on the quiet path.
export async function isSupported() { return false; }
export function getMessaging() { throw new Error("messaging is disabled in capture builds"); }
export async function getToken() { throw new Error("messaging is disabled in capture builds"); }
export function onMessage() { return () => {}; }
export async function deleteToken() { return true; }
export const vapidKey = undefined;
