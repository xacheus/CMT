// Firebase Auth stub for screenshot capture. The real AuthContext runs
// unmodified against this: it registers onAuthStateChanged, we hand it a
// fake signed-in user chosen by the ?as= query param, and the profile is
// read from the seeded users collection in the Firestore stub.
const listeners = [];

function roleFromUrl() {
  try {
    const as = new URLSearchParams(window.location.search).get("as") || "passenger";
    if (as === "visitor") return "visitor";
    return as === "driver" ? "driver" : as === "admin" ? "admin" : "passenger";
  } catch {
    return "passenger";
  }
}

export const UIDS = { passenger: "u_pass", driver: "u_drv", courier: "u9", admin: "u_admin", visitor: null };
const EMAILS = {
  u_pass: "mwansa.bwalya@example.com",
  u_drv: "chanda.mwale@example.com",
  u9: "michael.tembo@example.com",
  u_admin: "admin@cmtchama.org",
};

/** `?scen=courier` signs in as the delivery courier (u9) so the courier job
 *  screens can be captured with real seeded parcels. */
function uidFor(role) {
  try {
    if (role === "driver" && new URLSearchParams(window.location.search).get("scen") === "courier") return UIDS.courier;
  } catch { /* fall through */ }
  return UIDS[role];
}

function fakeUser() {
  const role = roleFromUrl();
  if (role === "visitor") return null;
  const uid = uidFor(role);
  return {
    uid,
    email: EMAILS[uid],
    emailVerified: true,
    displayName: "",
    photoURL: null,
    isAnonymous: false,
    metadata: { creationTime: new Date().toISOString(), lastSignInTime: new Date().toISOString() },
    providerData: [],
    getIdToken: async () => "capture-token",
    getIdTokenResult: async () => ({ token: "capture-token", claims: {} }),
    delete: async () => {},
    toJSON: () => ({ uid }),
  };
}

export function getAuth(app) {
  if (!getAuth.instance) getAuth.instance = { app, currentUser: null, __stub: true };
  return getAuth.instance;
}

export function onAuthStateChanged(authInstance, cb, errCb) {
  listeners.push(cb);
  const timer = setTimeout(() => {
    const u = fakeUser();
    if (u && authInstance) authInstance.currentUser = u;
    try { cb(u); } catch (e) { if (errCb) errCb(e); }
  }, 80);
  return () => clearTimeout(timer);
}

async function signedIn(authInstance) {
  const u = fakeUser();
  if (u && authInstance) authInstance.currentUser = u;
  listeners.forEach((cb) => { try { cb(u); } catch { /* ignore */ } });
  return { user: u };
}

export const signInWithEmailAndPassword = (a) => signedIn(a);
export const createUserWithEmailAndPassword = (a) => signedIn(a);
export const signInWithCustomToken = (a) => signedIn(a);
export async function signOut(a) {
  if (a) a.currentUser = null;
  listeners.forEach((cb) => { try { cb(null); } catch { /* ignore */ } });
}
export const sendPasswordResetEmail = async () => {};
export const updateProfile = async () => {};
export const sendEmailVerification = async () => {};
