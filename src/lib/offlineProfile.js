/**
 * Local sign-in hints and the last server-verified profile.
 *
 * `cmt:signed-in` only decides whether a returning visitor sees the
 * verification screen or the landing page while auth loads.
 * `cmt:verified-profile` lets personal pages stay readable when CMT service
 * is unavailable. It never authorises writes, elevated roles, or an offline
 * admin session — every privileged action requires a fresh server snapshot.
 */
const HINT_KEY = "cmt:signed-in";
const VERIFIED_PROFILE_KEY = "cmt:verified-profile";
const VALID_ROLES = new Set(["user", "driver", "admin"]);
const CACHED_PROFILE_FIELDS = ["uid", "role", "status", "fullName", "phone", "email", "emailVerified", "emailVerificationStatus", "category"];

export function hasSignedInHint() {
  try { return localStorage.getItem(HINT_KEY) === "1"; } catch { return false; }
}
export function setSignedInHint(value) {
  try {
    if (value) localStorage.setItem(HINT_KEY, "1");
    else localStorage.removeItem(HINT_KEY);
  } catch { /* private mode: the hint simply does not persist */ }
}

/** Read the last server-verified profile for this exact account. */
export function readVerifiedProfile(uid) {
  try {
    const raw = localStorage.getItem(VERIFIED_PROFILE_KEY);
    if (!raw || !uid) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.uid !== uid || typeof parsed.profile !== "object" || !parsed.profile) return null;
    const data = parsed.profile;
    // Admin access always requires a fresh server check; never cache it.
    if (!VALID_ROLES.has(data.role) || data.status !== "active" || data.role === "admin") return null;
    const safe = { id: uid };
    for (const key of CACHED_PROFILE_FIELDS) if (data[key] !== undefined) safe[key] = data[key];
    return safe;
  } catch {
    return null;
  }
}

export function rememberVerifiedProfile(uid, data) {
  try {
    // Deliberately excludes administrator profiles and private tokens.
    if (!uid || !data || data.role === "admin" || !VALID_ROLES.has(data.role) || data.status !== "active") return;
    const safe = { uid };
    for (const key of CACHED_PROFILE_FIELDS) if (data[key] !== undefined) safe[key] = data[key];
    localStorage.setItem(VERIFIED_PROFILE_KEY, JSON.stringify({ uid, profile: safe, at: Date.now() }));
  } catch { /* storage unavailable: cached browsing is best-effort */ }
}

export function forgetVerifiedProfile() {
  try { localStorage.removeItem(VERIFIED_PROFILE_KEY); } catch { /* optional */ }
}
