// Server-side money tests for the reviewPayment/refundPayment callables in
// functions/index.js. A partial (wallet + cash) payment must debit and refund
// only the wallet portion — the cash remainder is held by the driver in person.
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const originalLoad = Module._load;
const TIMESTAMP = Symbol("serverTimestamp");
const FieldValue = { serverTimestamp: () => TIMESTAMP };

function timestamp(ms) { return { toMillis: () => ms, toDate: () => new Date(ms) }; }
function clone(value) {
  if (value && value.toMillis) return value;
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]));
  return value;
}

class FakeFirestore {
  constructor() { this.documents = new Map(); this.autoId = 0; }
  doc(path) {
    const database = this;
    const apply = (values, merge = false) => {
      const current = merge ? (database.documents.get(path) || {}) : {};
      const next = { ...current };
      for (const [key, value] of Object.entries(values)) {
        if (value === TIMESTAMP) next[key] = timestamp(Date.now());
        else next[key] = clone(value);
      }
      database.documents.set(path, next);
    };
    return {
      path, id: path.split("/").pop(),
      get: async () => {
        const data = database.documents.get(path);
        return { exists: data !== undefined, data: () => (data ? clone(data) : undefined), id: path.split("/").pop() };
      },
      set: async (values, options) => apply(values, options?.merge),
      update: async (values) => { if (!database.documents.has(path)) throw new Error(`Missing document ${path}`); apply(values, true); },
      create: async (values) => { if (database.documents.has(path)) { const e = new Error("exists"); e.code = 6; throw e; } apply(values); },
    };
  }
  collection(name) {
    const database = this;
    return {
      doc: (id) => database.doc(id ? `${name}/${id}` : `${name}/auto-${++database.autoId}`),
      where: () => ({
        get: async () => ({
          docs: [...database.documents.entries()]
            .filter(([path]) => path.startsWith(`${name}/`))
            .map(([path, data]) => ({ id: path.split("/").pop(), data: () => clone(data) })),
        }),
      }),
    };
  }
  async runTransaction(callback) {
    const pending = [];
    const tx = {
      get: async (ref) => ref.get(),
      set: (ref, values, options) => pending.push(() => ref.set(values, options)),
      update: (ref, values) => pending.push(() => ref.update(values)),
    };
    const result = await callback(tx);
    for (const write of pending) await write();
    return result;
  }
}

function loadIndex(database) {
  const captured = { https: {}, created: {}, updated: {} };
  function firestoreMock(db) {
    const firestore = () => db;
    firestore.Timestamp = { fromMillis: timestamp };
    firestore.FieldValue = FieldValue;
    return firestore;
  }
  const mocks = {
    "firebase-functions/v2/https": {
      onCall: (options, handler) => {
        const fn = typeof options === "function" ? options : handler;
        const name = typeof options === "function" ? `callable-${Object.keys(captured.https).length}` : options?.name;
        captured.https[name || `callable-${Object.keys(captured.https).length}`] = fn;
        return fn;
      },
      onRequest: (options, handler) => { captured.https[options?.name || `request-${Object.keys(captured.https).length}`] = handler; return handler; },
      HttpsError: class MockHttpsError extends Error { constructor(code, message) { super(message); this.code = code; } },
    },
    "firebase-functions/v2/firestore": {
      onDocumentCreated: (options, handler) => { captured.created[options?.document || options] = handler; return handler; },
      onDocumentUpdated: (options, handler) => { captured.updated[options?.document || options] = handler; return handler; },
    },
    "firebase-functions/params": { defineSecret: () => ({ value: () => "" }), defineString: () => ({ value: () => "" }), defineInt: () => ({ value: () => 0 }), defineBoolean: () => ({ value: () => false }) },
    "firebase-admin": { firestore: firestoreMock(database), initializeApp: () => {}, auth: () => ({ verifyIdToken: async () => ({ uid: "x" }) }) },
    cloudinary: { v2: { config: () => {}, uploader: { destroy: async () => ({}) } } },
  };
  const resolved = require.resolve("../index.js");
  delete require.cache[resolved];
  Module._load = function (request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(mocks, request)) return mocks[request];
    return originalLoad.call(this, request, parent, isMain);
  };
  let moduleExports;
  try { moduleExports = require("../index.js"); } finally { Module._load = originalLoad; }
  return { captured, exports: moduleExports };
}

function adminRequest(uid = "admin-9") {
  return { auth: { uid }, data: {} };
}

function seedAdmin(database, uid = "admin-9") {
  database.documents.set(`users/${uid}`, { role: "admin", status: "active" });
}

const splitPayment = {
  bookingId: "job-10", ref: "CMT-10", userId: "passenger-10", amount: 150,
  method: "cmt_wallet", walletAmount: 100, secondaryMethod: "cash", secondaryAmount: 50,
  status: "pending",
};

test("approving a split wallet payment debits only the wallet portion", async () => {
  const database = new FakeFirestore();
  seedAdmin(database);
  database.documents.set("payments/pay-split", { ...splitPayment });
  database.documents.set("wallets/passenger-10", { userId: "passenger-10", balance: 200 });
  database.documents.set("bookings/job-10", { ref: "CMT-10", passengerId: "passenger-10", fare: 150, paymentStatus: "pending" });
  const { exports: fns } = loadIndex(database);
  const review = fns.reviewPayment;
  await review({ ...adminRequest(), data: { paymentId: "pay-split", decision: "approved", reason: "" } });
  const wallet = database.documents.get("wallets/passenger-10");
  assert.equal(wallet.balance, 100, "only the wallet portion (K100 of K150) leaves the balance");
  const transactions = [...database.documents.entries()].filter(([path]) => path.startsWith("wallet_transactions/"));
  assert.equal(transactions.length, 1);
  assert.equal(transactions[0][1].amount, -100);
  assert.equal(database.documents.get("payments/pay-split").status, "approved");
  assert.equal(database.documents.get("bookings/job-10").paymentStatus, "approved");
});

test("reviewing a payment refuses a wallet portion the balance cannot cover", async () => {
  const database = new FakeFirestore();
  seedAdmin(database);
  database.documents.set("payments/pay-tight", { ...splitPayment });
  database.documents.set("wallets/passenger-10", { userId: "passenger-10", balance: 40 });
  database.documents.set("bookings/job-10", { ref: "CMT-10", passengerId: "passenger-10", fare: 150, paymentStatus: "pending" });
  const { exports: fns } = loadIndex(database);
  await assert.rejects(
    fns.reviewPayment({ ...adminRequest(), data: { paymentId: "pay-tight", decision: "approved" } }),
    (error) => error.code === "failed-precondition",
  );
  assert.equal(database.documents.get("wallets/passenger-10").balance, 40, "the balance is untouched");
  assert.equal(database.documents.get("payments/pay-tight").status, "pending", "the payment stays pending");
});

test("a full wallet payment keeps debiting the whole fare (no regression)", async () => {
  const database = new FakeFirestore();
  seedAdmin(database);
  database.documents.set("payments/pay-full", { bookingId: "job-11", ref: "CMT-11", userId: "passenger-11", amount: 90, method: "cmt_wallet", status: "pending" });
  database.documents.set("wallets/passenger-11", { userId: "passenger-11", balance: 90 });
  database.documents.set("bookings/job-11", { ref: "CMT-11", passengerId: "passenger-11", fare: 90, paymentStatus: "pending" });
  const { exports: fns } = loadIndex(database);
  await fns.reviewPayment({ ...adminRequest(), data: { paymentId: "pay-full", decision: "approved" } });
  assert.equal(database.documents.get("wallets/passenger-11").balance, 0);
});

test("refunding an approved split payment credits back only the wallet portion and records the cash held", async () => {
  const database = new FakeFirestore();
  seedAdmin(database);
  database.documents.set("payments/pay-refund", { ...splitPayment, status: "approved", reviewedBy: "admin-9" });
  database.documents.set("wallets/passenger-10", { userId: "passenger-10", balance: 30 });
  database.documents.set("bookings/job-10", { ref: "CMT-10", passengerId: "passenger-10", fare: 150, paymentStatus: "approved" });
  const { exports: fns } = loadIndex(database);
  await fns.refundPayment({ ...adminRequest(), data: { paymentId: "pay-refund" } });
  assert.equal(database.documents.get("wallets/passenger-10").balance, 130, "30 + 100 back — the cash 50 stays out of the wallet");
  const audits = [...database.documents.entries()].filter(([path, data]) => path.startsWith("audit_logs/") && data.action === "payment.refunded");
  assert.equal(audits.length, 1);
  assert.equal(audits[0][1].details.walletCredited, 100);
  assert.equal(audits[0][1].details.cashHeldByDriver, 50);
  assert.equal(database.documents.get("payments/pay-refund").status, "refunded");
});

test("a cash payment refund still compensates the wallet with the full amount (no regression)", async () => {
  const database = new FakeFirestore();
  seedAdmin(database);
  database.documents.set("payments/pay-cash", { bookingId: "job-12", ref: "CMT-12", userId: "passenger-12", amount: 80, method: "cash", status: "approved" });
  database.documents.set("bookings/job-12", { ref: "CMT-12", passengerId: "passenger-12", fare: 80, paymentStatus: "approved" });
  const { exports: fns } = loadIndex(database);
  await fns.refundPayment({ ...adminRequest(), data: { paymentId: "pay-cash" } });
  assert.equal(database.documents.get("wallets/passenger-12").balance, 80);
});

test("rejecting a wallet deposit leaves every balance untouched", async () => {
  const database = new FakeFirestore();
  seedAdmin(database);
  database.documents.set("payments/pay-dep", { type: "wallet_topup", ref: "TOP-20", userId: "passenger-13", amount: 250, method: "mtn_momo", status: "pending" });
  database.documents.set("wallets/passenger-13", { userId: "passenger-13", balance: 0 });
  const { exports: fns } = loadIndex(database);
  await fns.reviewPayment({ ...adminRequest(), data: { paymentId: "pay-dep", decision: "rejected", reason: "Reference not found" } });
  assert.equal(database.documents.get("wallets/passenger-13").balance, 0);
  const transactions = [...database.documents.entries()].filter(([path]) => path.startsWith("wallet_transactions/"));
  assert.equal(transactions.length, 0, "no ledger entry for a rejected deposit");
  assert.equal(database.documents.get("payments/pay-dep").status, "rejected");
});
