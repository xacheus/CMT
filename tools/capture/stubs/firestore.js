// In-memory Firestore stub for screenshot capture.
//
// Implements the subset of the Firebase JS SDK surface that CMT imports
// (verified by grep across src/): refs, queries, snapshots, doc writes,
// batches, transactions and the offline-persistence config symbols. Data is
// seeded per page load from the ?as= (role) and ?scen= (scenario) params so
// every screenshot shows a realistic, populated Chama-basaed account.
//
// Directory collections (service_areas, places, routes, pricing_rules,
// fixed_route_fares, payment_settings) are intentionally left EMPTY: the app
// falls back to its verified baseline data (src/lib/locationData.js) exactly
// like a freshly-seeded deployment does.

const runtime = { listeners: [], data: new Map() };

const collOf = (name) => {
  if (!runtime.data.has(name)) runtime.data.set(name, new Map());
  return runtime.data.get(name);
};

// ---------- timestamps ----------
const ts = (minsAgo) => {
  const ms = Date.now() - minsAgo * 60000;
  return { seconds: Math.floor(ms / 1000), nanoseconds: 0, toDate: () => new Date(ms), toMillis: () => ms };
};
const isTs = (v) => v && typeof v === "object" && typeof v.seconds === "number" && typeof v.toDate === "function";
const cmp = (a, b) => {
  if (isTs(a) && isTs(b)) return a.seconds - b.seconds;
  if (a === b) return 0;
  return a < b ? -1 : 1;
};
const eq = (a, b) => (isTs(a) && isTs(b) ? a.seconds === b.seconds : a === b);

export function serverTimestamp() { return { __st: true }; }
export const arrayUnion = (...v) => ({ __au: v.flat() });
export const arrayRemove = (...v) => ({ __ar: v.flat() });
export const increment = (n) => ({ __inc: n });
export const deleteField = () => ({ __del: true });

// ---------- refs & queries ----------
const isRef = (o) => o && (o.__k === "c" || o.__k === "d");
export function collection(db, name) { return { __k: "c", name }; }
export function doc(db, a, b) {
  if (b === undefined) { const [name, id] = String(a).split("/"); return { __k: "d", name, id }; }
  return { __k: "d", name: a, id: b };
}
export function query(base, ...cs) {
  const prior = base.__k === "q" ? base.cs : [];
  const priorBase = base.__k === "q" ? base.base : base;
  return { __k: "q", base: priorBase, cs: [...prior, ...cs] };
}
export const where = (field, op, value) => ({ __k: "wh", field, op, value });
export const orderBy = (field, dir) => ({ __k: "ob", field, dir: dir || "asc" });
export const limit = (n) => ({ __k: "lim", n });
export const startAfter = (...values) => ({ __k: "sa", value: values[0] });

const getPath = (o, path) => String(path).split(".").reduce((acc, k) => (acc == null ? undefined : acc[k]), o);

function matchOp(v, c) {
  switch (c.op) {
    case "==": return eq(v, c.value);
    case "!=": return v != null && !eq(v, c.value);
    case ">": return v != null && cmp(v, c.value) > 0;
    case ">=": return v != null && cmp(v, c.value) >= 0;
    case "<": return v != null && cmp(v, c.value) < 0;
    case "<=": return v != null && cmp(v, c.value) <= 0;
    case "in": return (c.value || []).some((x) => eq(v, x));
    case "not-in": return !(c.value || []).some((x) => eq(v, x));
    case "array-contains": return Array.isArray(v) && v.some((x) => eq(x, c.value));
    default: return true;
  }
}

function runQuery(q) {
  const base = q.__k === "q" ? q.base : q;
  const cs = q.__k === "q" ? q.cs : [];
  let rows = [...collOf(base.name).entries()].map(([id, data]) => ({ id, data })).sort((a, b) => (a.id < b.id ? -1 : 1));
  let lim = null, afterVal = null;
  const sorters = [];
  for (const c of cs) {
    if (c.__k === "wh") rows = rows.filter(({ data }) => matchOp(getPath(data, c.field), c));
    else if (c.__k === "ob") sorters.push(c);
    else if (c.__k === "lim") lim = c.n;
    else if (c.__k === "sa") afterVal = c.value;
  }
  for (const s of sorters) {
    const dir = s.dir === "desc" ? -1 : 1;
    rows.sort((a, b) => cmp(getPath(a.data, s.field), getPath(b.data, s.field)) * dir);
  }
  if (afterVal != null && sorters.length) {
    const f = sorters[sorters.length - 1];
    const sv = afterVal && afterVal.data !== undefined ? getPath(afterVal.data, f.field) : afterVal;
    const idx = rows.findIndex((r) => (f.dir === "desc" ? cmp(getPath(r.data, f.field), sv) < 0 : cmp(getPath(r.data, f.field), sv) > 0));
    if (idx > 0) rows = rows.slice(idx);
  }
  if (lim != null) rows = rows.slice(0, lim);
  return rows;
}

// ---------- snapshots ----------
const docSnap = (name, id, data) => ({
  id,
  ref: doc(null, name, id),
  exists: () => data != null,
  data: () => (data == null ? undefined : { ...data }),
  get: (f) => getPath(data, f),
  metadata: { fromCache: false, hasPendingWrites: false },
});
const querySnap = (name, rows) => ({
  docs: rows.map(({ id, data }) => docSnap(name, id, data)),
  size: rows.length,
  empty: rows.length === 0,
  forEach: (fn) => rows.forEach(({ id, data }) => fn(docSnap(name, id, data))),
  metadata: { fromCache: false, hasPendingWrites: false },
});

export async function getDocs(q) { return querySnap((q.__k === "q" ? q.base : q).name, runQuery(q)); }
export const getDocsFromServer = getDocs;
export async function getDoc(dRef) { return docSnap(dRef.name, dRef.id, collOf(dRef.name).get(dRef.id) || null); }
export const getDocFromServer = getDoc;

// ---------- listeners ----------
function emit(target, cb) {
  if (target.__k === "d") cb(docSnap(target.name, target.id, collOf(target.name).get(target.id) || null));
  else cb(querySnap(target.name, runQuery(target)));
}
export function onSnapshot(target, a, b, c) {
  const hasOpts = typeof a === "object" && a !== null && !Array.isArray(a);
  const cb = hasOpts ? b : a;
  const errCb = hasOpts ? c : b;
  const entry = { target, cb, errCb };
  runtime.listeners.push(entry);
  const timer = setTimeout(() => { try { emit(target, cb); } catch (e) { if (errCb) errCb(e); } }, 30);
  return () => { clearTimeout(timer); const i = runtime.listeners.indexOf(entry); if (i >= 0) runtime.listeners.splice(i, 1); };
}
function fire(name) {
  for (const { target, cb, errCb } of runtime.listeners) {
    const tname = target.__k === "d" ? target.name : target.name;
    if (tname !== name) continue;
    setTimeout(() => { try { emit(target, cb); } catch (e) { if (errCb) errCb(e); } }, 10);
  }
}

// ---------- writes ----------
let autoSeq = 0;
const genId = () => `auto${String(++autoSeq).padStart(3, "0")}`;
const resolveVal = (v) => {
  if (v && v.__st) return ts(0);
  if (Array.isArray(v)) return v.map(resolveVal);
  if (v && typeof v === "object") {
    const o = {};
    for (const k of Object.keys(v)) o[k] = resolveVal(v[k]);
    return o;
  }
  return v;
};
const mergePatch = (cur, patch) => {
  const out = { ...cur };
  for (const [k, v] of Object.entries(patch)) {
    if (v && v.__au !== undefined) out[k] = [...(Array.isArray(out[k]) ? out[k] : []), ...v.__au];
    else if (v && v.__ar !== undefined) out[k] = (Array.isArray(out[k]) ? out[k] : []).filter((x) => !v.__ar.some((y) => eq(x, y)));
    else if (v && v.__inc !== undefined) out[k] = (Number(out[k]) || 0) + v.__inc;
    else if (v && v.__del !== undefined) delete out[k];
    else out[k] = resolveVal(v);
  }
  return out;
};
export async function addDoc(cRef, data) {
  const id = genId();
  collOf(cRef.name).set(id, resolveVal(data));
  fire(cRef.name);
  return doc(null, cRef.name, id);
}
export async function setDoc(dRef, data, opts = {}) {
  const cur = opts.merge ? collOf(dRef.name).get(dRef.id) || {} : null;
  collOf(dRef.name).set(dRef.id, cur ? mergePatch(cur, data) : resolveVal(data));
  fire(dRef.name);
}
export async function updateDoc(dRef, patch) {
  const cur = collOf(dRef.name).get(dRef.id);
  if (!cur) { const e = new Error("capture: updateDoc on missing document"); e.code = "not-found"; throw e; }
  collOf(dRef.name).set(dRef.id, mergePatch(cur, patch));
  fire(dRef.name);
}
export async function deleteDoc(dRef) { collOf(dRef.name).delete(dRef.id); fire(dRef.name); }
export function writeBatch() {
  const ops = [];
  return {
    set: (r, d, o) => ops.push(() => setDoc(r, d, o)),
    update: (r, d) => ops.push(() => updateDoc(r, d)),
    delete: (r) => ops.push(() => deleteDoc(r)),
    commit: async () => { for (const op of ops) await op(); },
  };
}
export async function runTransaction(db, fn) {
  const tx = {
    get: async (r) => (r.__k === "d" ? getDoc(r) : getDocs(r)),
    set: (r, d) => setDoc(r, d),
    update: (r, p) => updateDoc(r, p),
    delete: (r) => deleteDoc(r),
  };
  return fn(tx);
}

// ---------- SDK init symbols (used by src/lib/firestore.js) ----------
export const initializeFirestore = () => ({ __db: true });
export const getFirestore = () => ({ __db: true });
export const persistentLocalCache = (o) => ({ ...o, __cache: true });
export const persistentMultipleTabManager = () => ({ __tabs: true });
export const memoryLocalCache = () => ({});
export const Timestamp = { fromDate: (d) => ts((Date.now() - d.getTime()) / 60000), now: () => ts(0) };

// ---------- seed ----------
const CHAMA = { lat: -11.2163888, lng: 33.1586173 };      // Chama Boma Town Centre
const HOSPITAL = { lat: -11.2270129, lng: 33.1746802 };   // Chama District Hospital
const FEES = { freeWaitingMinutes: 10, waitingPerMinute: 1.5, cancellation: 20 };
const tsObj = (minsAgo) => ts(minsAgo);

function seed() {
  let scen = "", as = "passenger";
  try {
    const params = new URLSearchParams(window.location.search);
    as = params.get("as") || "passenger";
    scen = params.get("scen") || "";
  } catch { /* keep defaults */ }

  const D = (name, id, data) => collOf(name).set(id, data);

  // users
  const users = [
    ["u_pass", { fullName: "Mwansa Bwalya", email: "mwansa.bwalya@example.com", phone: "+260 971 234 567", role: "user", status: "active", emailVerified: true, emailVerificationStatus: "verified", createdAt: tsObj(21000) }],
    ["u_drv", { fullName: "Chanda Mwale", email: "chanda.mwale@example.com", phone: "+260 977 114 208", role: "driver", status: "active", emailVerified: true, emailVerificationStatus: "verified", createdAt: tsObj(26000) }],
    ["u_admin", { fullName: "CMT Administrator", email: "admin@cmtchama.org", phone: "+260 955 000 111", role: "admin", status: "active", emailVerified: true, emailVerificationStatus: "verified", createdAt: tsObj(30000) }],
    ["u1", { fullName: "Esther Banda", email: "esther.banda@example.com", phone: "+260 962 887 014", role: "user", status: "active", emailVerified: true, createdAt: tsObj(18000) }],
    ["u2", { fullName: "Blessings Phiri", email: "blessings.phiri@example.com", phone: "+260 966 340 118", role: "user", status: "active", emailVerified: true, createdAt: tsObj(12000) }],
    ["u3", { fullName: "Margaret Zulu", email: "margaret.zulu@example.com", phone: "+260 976 220 451", role: "user", status: "active", emailVerified: true, createdAt: tsObj(9000) }],
    ["u4", { fullName: "Joseph Nyirenda", email: "joseph.nyirenda@example.com", phone: "+260 968 512 763", role: "driver", status: "active", emailVerified: true, createdAt: tsObj(24000) }],
    ["u5", { fullName: "Peter Mtonga", email: "peter.mtonga@example.com", phone: "+260 973 118 402", role: "user", status: "active", emailVerified: true, createdAt: tsObj(8000) }],
    ["u6", { fullName: "Grace Kasonde", email: "grace.kasonde@example.com", phone: "+260 979 664 027", role: "driver", status: "active", emailVerified: true, createdAt: tsObj(15000) }],
    ["u7", { fullName: "Daniel Mvula", email: "daniel.mvula@example.com", phone: "+260 964 780 391", role: "driver", status: "active", emailVerified: true, createdAt: tsObj(20000) }],
    ["u8", { fullName: "Sarah Gondwe", email: "sarah.gondwe@example.com", phone: "+260 971 645 882", role: "user", status: "active", emailVerified: true, createdAt: tsObj(6000) }],
    ["u9", { fullName: "Michael Tembo", email: "michael.tembo@example.com", phone: "+260 967 309 546", role: "driver", status: "active", emailVerified: true, createdAt: tsObj(11000) }],
    ["u10", { fullName: "Agness Chirwa", email: "agness.chirwa@example.com", phone: "+260 975 993 178", role: "user", status: "active", emailVerified: true, createdAt: tsObj(3000) }],
  ];
  users.forEach(([id, data]) => D("users", id, data));

  // drivers
  const drivers = [
    ["u_drv", { fullName: "Chanda Mwale", email: "chanda.mwale@example.com", phone: "+260 977 114 208", category: "car", plate: "CMX 8421", vehicle: "Toyota Axio, white", verificationStatus: "approved", isOnline: true, rating: 4.9, ratingCount: 132, nationalId: "145903/11/1", licenceNo: "DL-0041821", emergencyContact: "Rose Mwale +260 977 552 901", createdAt: tsObj(26000), reviewedAt: tsObj(25000) }],
    ["u4", { fullName: "Joseph Nyirenda", email: "joseph.nyirenda@example.com", phone: "+260 968 512 763", category: "moto", plate: "JMX 1103", vehicle: "Honda CB 125 F", verificationStatus: "approved", isOnline: true, rating: 4.8, ratingCount: 64, createdAt: tsObj(24000), reviewedAt: tsObj(23000) }],
    ["u6", { fullName: "Grace Kasonde", email: "grace.kasonde@example.com", phone: "+260 979 664 027", category: "car", plate: "GKX 0412", vehicle: "Nissan AD wagon, silver", verificationStatus: "approved", isOnline: true, rating: 4.7, ratingCount: 89, createdAt: tsObj(15000), reviewedAt: tsObj(14000) }],
    ["u7", { fullName: "Daniel Mvula", email: "daniel.mvula@example.com", phone: "+260 964 780 391", category: "moto", plate: "DMX 2210", vehicle: "Boxer BM150", verificationStatus: "approved", isOnline: true, rating: 4.8, ratingCount: 57, createdAt: tsObj(20000), reviewedAt: tsObj(19000) }],
    ["u9", { fullName: "Michael Tembo", email: "michael.tembo@example.com", phone: "+260 967 309 546", category: "delivery", plate: "MTX 3377", vehicle: "Boxer BM150 + carrier", verificationStatus: "approved", isOnline: true, rating: 4.6, ratingCount: 41, createdAt: tsObj(11000), reviewedAt: tsObj(10500) }],
    ["u2", { fullName: "Peter Mtonga", email: "peter.mtonga@example.com", phone: "+260 973 118 402", category: "bicycle", plate: "BCX 0198", vehicle: "Tiger bicycle + carrier", verificationStatus: "under_review", isOnline: false, rating: null, ratingCount: 0, createdAt: tsObj(900) }],
  ];
  drivers.forEach(([id, data]) => D("drivers", id, data));

  // driver_locations — the live pins on passenger + fleet maps
  const pins = [
    ["u_drv", { ...CHAMA, lat: -11.2225, lng: 33.1675 }],
    ["u4", { lat: -11.2145, lng: 33.1602 }],
    ["u6", { lat: -11.2187, lng: 33.1558 }],
    ["u7", { lat: -11.2160, lng: 33.1618 }],
    ["u9", { lat: -11.2209, lng: 33.1638 }],
    ["u8", { lat: -11.2155, lng: 33.1571 }],
  ];
  const pinMeta = { u_drv: ["Chanda Mwale", "car", "CMX 8421", 4.9, true], u4: ["Joseph Nyirenda", "moto", "JMX 1103", 4.8, true], u6: ["Grace Kasonde", "car", "GKX 0412", 4.7, true], u7: ["Daniel Mvula", "moto", "DMX 2210", 4.8, true], u9: ["Michael Tembo", "delivery", "MTX 3377", 4.6, true], u8: ["Agness Chirwa", "car", "ACX 5501", 4.7, false] };
  pins.forEach(([uid, point], i) => {
    const [name, category, plate, rating, online] = pinMeta[uid];
    D("driver_locations", uid, { uid, ...point, name, category, plate, rating, isOnline: online, verificationStatus: "approved", updatedAt: tsObj(1 + i) });
  });

  // bookings — history for the passenger, requests + jobs for the driver
  const bookings = {
    b_h1: { ref: "CMT-8104", passengerId: "u_pass", passengerName: "Mwansa Bwalya", driverId: "u_drv", driverName: "Chanda Mwale", driverPlate: "CMX 8421", driverPhone: "+260 977 114 208", category: "car", status: "completed", pickup: CHAMA, pickupName: "Chama Boma Town Centre", destination: HOSPITAL, destinationName: "Chama District Hospital", distanceKm: 2.5, durationMinutes: 7, fare: 85, commission: 17, paymentMethod: "mtn_momo", paymentStatus: "approved", fees: FEES, createdAt: tsObj(1490), completedAt: tsObj(1460) },
    b_h2: { ref: "CMT-8055", passengerId: "u_pass", passengerName: "Mwansa Bwalya", driverId: "u4", driverName: "Joseph Nyirenda", driverPlate: "JMX 1103", driverPhone: "+260 968 512 763", category: "moto", status: "completed", pickup: CHAMA, pickupName: "Chama Boma Town Centre", destination: { lat: -11.2179, lng: 33.1599 }, destinationName: "Chama Market", distanceKm: 1.2, durationMinutes: 4, fare: 40, commission: 8, paymentMethod: "cash", paymentStatus: null, fees: FEES, createdAt: tsObj(2880), completedAt: tsObj(2870) },
    b_h3: { ref: "CMT-7981", passengerId: "u_pass", passengerName: "Mwansa Bwalya", driverId: "u6", driverName: "Grace Kasonde", driverPlate: "GKX 0412", driverPhone: "+260 979 664 027", category: "car", status: "completed", pickup: CHAMA, pickupName: "Chama Boma Town Centre", destination: { lat: -10.6833, lng: 33.4663 }, destinationName: "Lundazi Boma", distanceKm: 62.4, durationMinutes: 128, fare: 350, commission: 70, paymentMethod: "cash", paymentStatus: null, fees: FEES, createdAt: tsObj(4300), completedAt: tsObj(4170) },
    b_h4: { ref: "CMT-7890", passengerId: "u_pass", passengerName: "Mwansa Bwalya", category: "car", status: "cancelled", pickup: CHAMA, pickupName: "Chama Boma Town Centre", destination: { lat: -11.2232, lng: 33.1554 }, destinationName: "Riverside stand", cancellationFee: 15, carriedFee: 15, fare: 38, commission: 7.6, paymentMethod: "cash", paymentStatus: null, fees: FEES, createdAt: tsObj(5200) },
    b_r1: { ref: "CMT-5120", passengerId: "u2", passengerName: "Blessings Phiri", passengerPhone: "+260 966 340 118", category: "car", status: "requested", pickup: { lat: -11.2151, lng: 33.1572 }, destination: HOSPITAL, destinationName: "Chama District Hospital", distanceKm: 2.4, durationMinutes: 7, fare: 78, commission: 15.6, paymentMethod: "cash", paymentStatus: null, fees: FEES, createdAt: tsObj(3) },
    b_r2: { ref: "CMT-5117", passengerId: "u3", passengerName: "Margaret Zulu", passengerPhone: "+260 976 220 451", category: "car", status: "requested", pickup: { lat: -11.2148, lng: 33.1569 }, destination: { lat: -11.2179, lng: 33.1599 }, destinationName: "Chama Market", distanceKm: 1.1, durationMinutes: 4, fare: 45, commission: 9, paymentMethod: "mtn_momo", paymentStatus: null, fees: FEES, createdAt: tsObj(8) },
    b_d1: { ref: "CMT-5081", passengerId: "u1", passengerName: "Esther Banda", driverId: "u_drv", driverName: "Chanda Mwale", driverPlate: "CMX 8421", driverPhone: "+260 977 114 208", category: "car", status: "completed", pickup: CHAMA, destination: HOSPITAL, destinationName: "Chama District Hospital", distanceKm: 2.5, durationMinutes: 8, fare: 120, commission: 24, paymentMethod: "cash", paymentStatus: null, fees: FEES, createdAt: tsObj(105), completedAt: tsObj(75) },
    b_d2: { ref: "CMT-5075", passengerId: "u8", passengerName: "Sarah Gondwe", driverId: "u_drv", driverName: "Chanda Mwale", driverPlate: "CMX 8421", driverPhone: "+260 977 114 208", category: "car", status: "completed", pickup: CHAMA, destination: { lat: -11.2201, lng: 33.1621 }, destinationName: "Chama Boma Primary School", distanceKm: 1.4, durationMinutes: 5, fare: 85, commission: 17, paymentMethod: "cash", paymentStatus: null, fees: FEES, createdAt: tsObj(220), completedAt: tsObj(190) },
    b_d3: { ref: "CMT-5068", passengerId: "u5", passengerName: "Peter Mtonga", driverId: "u_drv", driverName: "Chanda Mwale", driverPlate: "CMX 8421", driverPhone: "+260 977 114 208", category: "car", status: "completed", pickup: { lat: -11.2179, lng: 33.1599 }, destination: CHAMA, destinationName: "Chama Boma Town Centre", distanceKm: 0.9, durationMinutes: 3, fare: 65, commission: 13, paymentMethod: "cash", paymentStatus: null, fees: FEES, createdAt: tsObj(360), completedAt: tsObj(330) },
    b_d4: { ref: "CMT-5089", passengerId: "u2", passengerName: "Blessings Phiri", passengerPhone: "+260 966 340 118", driverId: "u_drv", driverName: "Chanda Mwale", driverPlate: "CMX 8421", driverPhone: "+260 977 114 208", category: "car", status: "in_progress", pickup: CHAMA, pickupName: "Chama Boma Town Centre", destination: HOSPITAL, destinationName: "Chama District Hospital", distanceKm: 2.5, durationMinutes: 7, fare: 130, commission: 26, paymentMethod: "cash", paymentStatus: null, pin: "3417", fees: FEES, createdAt: tsObj(45), acceptedAt: tsObj(38), startedAt: tsObj(25) },
    b_a1: { ref: "CMT-5121", passengerId: "u10", passengerName: "Agness Chirwa", driverId: "u6", driverName: "Grace Kasonde", driverPlate: "GKX 0412", driverPhone: "+260 979 664 027", category: "car", status: "accepted", pickup: CHAMA, destination: { lat: -11.2232, lng: 33.1554 }, destinationName: "Riverside stand", distanceKm: 1.8, durationMinutes: 6, fare: 52, commission: 10.4, paymentMethod: "cash", paymentStatus: null, fees: FEES, createdAt: tsObj(6), acceptedAt: tsObj(4) },
    b_x1: { ref: "CMT-5044", passengerId: "u3", passengerName: "Margaret Zulu", driverId: "u4", driverName: "Joseph Nyirenda", category: "moto", status: "completed", pickup: CHAMA, destination: { lat: -11.2201, lng: 33.1621 }, destinationName: "Chama Boma Primary School", distanceKm: 1.4, durationMinutes: 5, fare: 55, commission: 11, paymentMethod: "cash", paymentStatus: null, fees: FEES, createdAt: tsObj(400), completedAt: tsObj(375) },
    b_x2: { ref: "CMT-5039", passengerId: "u5", passengerName: "Peter Mtonga", category: "moto", status: "requested", pickup: CHAMA, destination: HOSPITAL, destinationName: "Chama District Hospital", distanceKm: 2.5, durationMinutes: 9, fare: 70, commission: 14, paymentMethod: "cash", paymentStatus: null, fees: FEES, createdAt: tsObj(12) },
    b_x3: { ref: "CMT-5010", passengerId: "u1", passengerName: "Esther Banda", driverId: "u6", category: "car", status: "cancelled", pickup: CHAMA, destination: { lat: -11.2179, lng: 33.1599 }, destinationName: "Chama Market", cancellationFee: 20, fare: 42, commission: 8.4, paymentMethod: "cash", paymentStatus: null, fees: FEES, createdAt: tsObj(800) },
  };
  if (scen === "ride") {
    bookings.b_track = { ref: "CMT-8421", passengerId: "u_pass", passengerName: "Mwansa Bwalya", driverId: "u_drv", driverName: "Chanda Mwale", driverPlate: "CMX 8421", driverPhone: "+260 977 114 208", category: "car", status: "in_progress", pickup: CHAMA, pickupName: "Chama Boma Town Centre", destination: HOSPITAL, destinationName: "Chama District Hospital", distanceKm: 2.6, durationMinutes: 7, fare: 92, commission: 18.4, paymentMethod: "cash", paymentStatus: null, pin: "4821", fees: FEES, createdAt: tsObj(42), acceptedAt: tsObj(36), startedAt: tsObj(18) };
  }
  // Completed ride waiting for the passenger's manual payment, so the
  // "Submit manual payment" box and the rating row can be captured.
  if (scen === "pay") {
    bookings.b_paid = { ref: "CMT-8433", passengerId: "u_pass", passengerName: "Mwansa Bwalya", driverId: "u4", driverName: "Joseph Nyirenda", driverPlate: "JMX 1103", driverPhone: "+260 968 512 763", category: "moto", status: "completed", pickup: CHAMA, pickupName: "Chama Boma Town Centre", destination: { lat: -11.2179, lng: 33.1599 }, destinationName: "Chama Market", distanceKm: 1.2, durationMinutes: 4, fare: 40, commission: 8, paymentMethod: "mtn_momo", paymentStatus: "pending", fees: FEES, createdAt: tsObj(9), completedAt: tsObj(4) };
  }
  // Driver job states: accepted (navigate / mark arrived) and arrived at the
  // pickup (passenger trip PIN entry). The always-seeded in-progress job is
  // finished for these scenarios so the captured card is the one under test.
  if (scen === "accepted" || scen === "pickup") {
    bookings.b_d4.status = "completed";
    bookings.b_d4.completedAt = tsObj(12);
  }
  if (scen === "accepted") {
    bookings.b_ac = { ref: "CMT-5122", passengerId: "u1", passengerName: "Esther Banda", passengerPhone: "+260 962 887 014", driverId: "u_drv", driverName: "Chanda Mwale", driverPlate: "CMX 8421", driverPhone: "+260 977 114 208", category: "car", status: "accepted", pickup: { lat: -11.2151, lng: 33.1572 }, destination: HOSPITAL, destinationName: "Chama District Hospital", distanceKm: 2.4, durationMinutes: 7, fare: 78, commission: 15.6, paymentMethod: "cash", paymentStatus: null, fees: FEES, createdAt: tsObj(20), acceptedAt: tsObj(18) };
  }
  if (scen === "pickup") {
    bookings.b_pk = { ref: "CMT-5123", passengerId: "u3", passengerName: "Margaret Zulu", passengerPhone: "+260 976 220 451", driverId: "u_drv", driverName: "Chanda Mwale", driverPlate: "CMX 8421", driverPhone: "+260 977 114 208", category: "car", status: "arrived_at_pickup", pickup: CHAMA, pickupName: "Chama Boma Town Centre", destination: { lat: -11.2232, lng: 33.1554 }, destinationName: "Riverside stand", distanceKm: 1.8, durationMinutes: 6, fare: 52, commission: 10.4, paymentMethod: "cash", paymentStatus: null, pin: "7302", fees: FEES, createdAt: tsObj(24), acceptedAt: tsObj(20), arrivedAt: tsObj(15) };
  }
  Object.entries(bookings).forEach(([id, data]) => D("bookings", id, data));

  D("booking_pins", "b_track", { pin: "4821" });
  D("booking_pins", "b_d4", { pin: "3417" });
  D("booking_locks", "u_pass", { feeDue: 0, updatedAt: tsObj(100) });
  D("booking_locks", "u2", { feeDue: 0, updatedAt: tsObj(100) });

  // deliveries
  const deliveries = {
    del1: { ref: "CMD-3120", passengerId: "u_pass", passengerName: "Mwansa Bwalya", passengerPhone: "+260 971 234 567", driverId: "u9", driverName: "Michael Tembo", driverPlate: "MTX 3377", driverPhone: "+260 967 309 546", status: "in_transit", pickup: { lat: -11.2179, lng: 33.1599 }, pickupName: "Chama Market", destination: HOSPITAL, destinationName: "Chama District Hospital", distanceKm: 2.4, description: "Medical reports envelope", size: "Medium", weightKg: 4, recipientName: "Reception desk", recipientPhone: "+260 977 000 245", price: 85, commission: 17, paymentMethod: "mtn_momo", paymentStatus: "approved", createdAt: tsObj(180) },
    del2: { ref: "CMD-3050", passengerId: "u_pass", passengerName: "Mwansa Bwalya", driverId: "u9", driverName: "Michael Tembo", status: "delivered", pickup: CHAMA, pickupName: "Chama Boma Town Centre", destination: { lat: -11.2201, lng: 33.1621 }, destinationName: "Chama Boma Primary School", distanceKm: 1.4, description: "Exam papers box", size: "Large", weightKg: 9, recipientName: "Deputy head", recipientPhone: "+260 977 552 118", price: 60, commission: 12, paymentMethod: "cash", paymentStatus: null, createdAt: tsObj(3000), deliveredAt: tsObj(2940) },
    del3: { ref: "CMD-3134", passengerId: "u5", passengerName: "Peter Mtonga", status: "pending", pickup: { lat: -11.2148, lng: 33.1569 }, pickupName: "Chama bus station", destination: HOSPITAL, destinationName: "Chama District Hospital", distanceKm: 2.6, description: "Two cartons of supplies", size: "Large", weightKg: 18, recipientName: "Stores office", recipientPhone: "+260 977 000 245", price: 110, commission: 22, paymentMethod: "airtel_money", paymentStatus: "approved", createdAt: tsObj(25) },
    del4: { ref: "CMD-3099", passengerId: "u3", passengerName: "Margaret Zulu", driverId: "u9", driverName: "Michael Tembo", status: "delivered", pickup: CHAMA, pickupName: "Chama Boma Town Centre", destination: { lat: -11.2232, lng: 33.1554 }, destinationName: "Riverside stand", distanceKm: 1.6, description: "Groceries parcel", size: "Medium", weightKg: 6, recipientName: "Stand 14", recipientPhone: "+260 976 118 660", price: 95, commission: 19, paymentMethod: "cash", paymentStatus: null, createdAt: tsObj(800), deliveredAt: tsObj(760) },
    del5: { ref: "CMD-3128", passengerId: "u10", passengerName: "Agness Chirwa", driverId: "u9", driverName: "Michael Tembo", status: "parcel_collected", pickup: CHAMA, pickupName: "Chama Boma Town Centre", destination: HOSPITAL, destinationName: "Chama District Hospital", distanceKm: 2.5, description: "Lab samples cooler box", size: "Small", weightKg: 2, recipientName: "Laboratory", recipientPhone: "+260 977 000 245", price: 75, commission: 15, paymentMethod: "mtn_momo", paymentStatus: "approved", createdAt: tsObj(90) },
  };
  Object.entries(deliveries).forEach(([id, data]) => D("deliveries", id, data));

  // payments, wallets, withdrawals
  const payments = {
    p1: { ref: "PAY-2101", type: "trip", userId: "u_pass", bookingId: "b_h1", amount: 85, method: "mtn_momo", reference: "MP240912.1834.A21945", status: "approved", createdAt: tsObj(1400), reviewedAt: tsObj(1390) },
    p2: { ref: "PAY-2098", type: "trip", userId: "u_pass", bookingId: "b_h2", amount: 130, method: "airtel_money", reference: "AT241201.0912.B77012", status: "approved", createdAt: tsObj(220) },
    p3: { ref: "PAY-2105", type: "trip", userId: "u_pass", bookingId: "b_h3", amount: 350, method: "bank_transfer", reference: "ZICB-881204", status: "approved", createdAt: tsObj(4100) },
    p4: { ref: "PAY-2112", type: "wallet_topup", userId: "u_pass", amount: 200, method: "mtn_momo", reference: "MP240913.0745.C55210", status: "pending", createdAt: tsObj(60) },
    p5: { ref: "PAY-2109", type: "trip", userId: "u3", amount: 95, method: "cash", status: "approved", createdAt: tsObj(700) },
    p6: { ref: "PAY-2111", type: "trip", userId: "u5", amount: 78, method: "zamtel_money", reference: "ZM-4451982", status: "under_review", createdAt: tsObj(90) },
    p7: { ref: "PAY-2110", type: "trip", userId: "u10", amount: 75, method: "mtn_momo", reference: "MP240913.0658.D11820", status: "approved", createdAt: tsObj(120) },
  };
  Object.entries(payments).forEach(([id, data]) => D("payments", id, data));
  D("wallets", "u_pass", { balance: 245.5, updatedAt: tsObj(4300) });
  D("wallets", "u_drv", { balance: 892.75, updatedAt: tsObj(600) });
  D("wallet_transactions", "wt1", { userId: "u_pass", type: "wallet_topup", amount: 400, createdAt: tsObj(4300) });
  D("wallet_transactions", "wt2", { userId: "u_pass", type: "ride_payment", amount: 92, createdAt: tsObj(150) });
  D("wallet_transactions", "wt3", { userId: "u_pass", type: "wallet_topup", amount: 50, createdAt: tsObj(90) });
  D("withdrawals", "w1", { driverId: "u_drv", amount: 450, type: "commission", status: "pending", createdAt: tsObj(600) });

  // notifications, ratings, promotions
  const notifications = {
    n1: { userId: "u_pass", title: "Driver on the way", body: "Chanda Mwale (CMX 8421) accepted booking CMT-8421. Tracking is live.", read: false, createdAt: tsObj(30) },
    n2: { userId: "u_pass", title: "Payment verified", body: "Your MTN MoMo payment of K 85.00 for CMT-8104 was approved.", read: false, createdAt: tsObj(1400) },
    n3: { userId: "u_pass", title: "Trip completed", body: "CMT-8055 is complete. Rate Joseph Nyirenda to help other passengers.", read: true, createdAt: tsObj(2870) },
    n4: { userId: "u_drv", title: "New booking nearby", body: "A car ride from Chama Boma Town Centre to the hospital is waiting.", read: false, createdAt: tsObj(3) },
    n5: { userId: "u_drv", title: "Application approved", body: "Your driver documents were approved. You can go online.", read: true, createdAt: tsObj(25000) },
  };
  Object.entries(notifications).forEach(([id, data]) => D("notifications", id, data));
  D("ratings", "b_h1", { bookingId: "b_h1", passengerId: "u_pass", driverId: "u_drv", stars: 5, createdAt: tsObj(1450) });
  D("ratings", "del2", { deliveryId: "del2", passengerId: "u_pass", driverId: "u9", stars: 4, createdAt: tsObj(2930) });
  D("promotions", "pr1", { active: true, title: "Fixed school-run fares", body: "K 75 flat to Chama Boma schools on weekdays, 6:30–8:00 and 14:00–15:30." });
  D("promotions", "pr2", { active: true, title: "Document parcel week", body: "Half-price document parcels inside Chama Boma until Sunday." });

  // saved addresses
  D("saved_addresses", "sa1", { userId: "u_pass", name: "Home — Chama Boma", lat: -11.2211, lng: 33.1602, createdAt: tsObj(6000) });
  D("saved_addresses", "sa2", { userId: "u_pass", name: "Market stall 22", lat: -11.2179, lng: 33.1599, createdAt: tsObj(5200) });

  void as;
}

if (typeof window !== "undefined") seed();
