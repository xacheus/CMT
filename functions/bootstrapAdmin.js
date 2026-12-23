/* Trusted first-admin bootstrap. Usage: GOOGLE_APPLICATION_CREDENTIALS=/path/service-account.json node functions/bootstrapAdmin.js <firebase-auth-uid> */
const admin = require("firebase-admin");
if (!admin.apps.length) admin.initializeApp();

async function main() {
  const uid = process.argv[2];
  if (!uid) throw new Error("Pass the Firebase Authentication UID of the intended administrator");
  const authUser = await admin.auth().getUser(uid);
  await admin.firestore().doc(`users/${uid}`).set({
    uid,
    fullName: authUser.displayName || "CMT Administrator",
    email: authUser.email || "",
    phone: authUser.phoneNumber || "",
    role: "admin",
    status: "active",
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  }, { merge: true });
  console.log(`Administrator role granted to Firebase UID ${uid}. No email address is hardcoded.`);
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
