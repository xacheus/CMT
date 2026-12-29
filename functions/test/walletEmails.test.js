const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const originalLoad = Module._load;
const TIMESTAMP = Symbol("serverTimestamp");
const DELETE = Symbol("delete");
const FieldValue = { serverTimestamp: () => TIMESTAMP, delete: () => DELETE };

function timestamp(milliseconds) {
  return { toMillis: () => milliseconds, toDate: () => new Date(milliseconds) };
}

function clone(value) {
  if (value && value.toMillis) return value;
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]));
  return value;
}

/** Fake Firestore with create() support, needed by the event dedup locks. */
class FakeFirestore {
  constructor() { this.documents = new Map(); }
  doc(path) {
    const database = this;
    const apply = (values, merge = false) => {
      const current = merge ? (database.documents.get(path) || {}) : {};
      const next = { ...current };
      for (const [key, value] of Object.entries(values)) {
        if (value === DELETE) delete next[key];
        else if (value === TIMESTAMP) next[key] = timestamp(Date.now());
        else next[key] = clone(value);
      }
      database.documents.set(path, next);
    };
    return {
      path,
      id: path.split("/").pop(),
      get: async () => {
        const data = database.documents.get(path);
        return { exists: data !== undefined, data: () => (data ? clone(data) : undefined), id: path.split("/").pop() };
      },
      set: async (values, options) => apply(values, options?.merge),
      update: async (values) => {
        if (!database.documents.has(path)) throw new Error(`Missing document ${path}`);
        apply(values, true);
      },
      create: async (values) => {
        if (database.documents.has(path)) {
          const error = new Error("already exists");
          error.code = 6; // ALREADY_EXISTS
          throw error;
        }
        apply(values);
      },
    };
  }
  collection(name) {
    const database = this;
    return {
      doc: (id) => this.doc(`${name}/${id}`),
      where: () => ({
        get: async () => ({
          docs: [...database.documents.entries()]
            .filter(([path]) => path.startsWith(`${name}/`))
            .map(([path, data]) => ({ id: path.split("/").pop(), data: () => clone(data) })),
        }),
      }),
    };
  }
}

function firestoreMock(database) {
  const firestore = () => database;
  firestore.Timestamp = { fromMillis: timestamp };
  return firestore;
}

function loadWithMocks(modulePath, mocks) {
  const resolved = require.resolve(modulePath);
  delete require.cache[resolved];
  Module._load = function (request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(mocks, request)) return mocks[request];
    return originalLoad.call(this, request, parent, isMain);
  };
  try { return require(modulePath); } finally { Module._load = originalLoad; }
}

/** Load the email trigger functions with capturing trigger mocks so the
 *  payment/payment-update handlers can be invoked directly. */
function loadEmailTriggers(database) {
  const captured = { created: {}, updated: {} };
  const emails = [];
  const functions = loadWithMocks("../emailFunctions.js", {
    "firebase-functions/v2/https": { onCall: (options, handler) => handler, HttpsError: class extends Error { constructor(code) { super(code); this.code = code; } } },
    "firebase-functions/v2/firestore": {
      onDocumentCreated: (options, handler) => { captured.created[options.document] = handler; return handler; },
      onDocumentUpdated: (options, handler) => { captured.updated[options.document] = handler; return handler; },
    },
    "firebase-admin": { firestore: firestoreMock(database), auth: () => ({}) },
    "firebase-admin/firestore": { FieldValue },
    "./emailService": {
      brevoSecrets: [],
      sendUserEmail: async (options) => { emails.push(options); return { deliveryId: "delivery-test" }; },
      sendBrevoEmail: async () => ({ deliveryId: "delivery-test" }),
      brevoConfigStatus: () => ({}),
      safeError: (error) => String(error?.message || error),
    },
    "./otpService": { otpSecrets: [], normalizeEmail: (v) => String(v || "").toLowerCase(), validEmail: () => true, issueOtp: async () => {}, pepperConfigured: () => true, validateOtp: async () => ({}) },
    "./emailTemplates": {
      transactionalEmail: ({ title, message, details = [] }) => ({ subject: title, html: `<p>${title}</p><p>${message}</p>`, text: `${title}\n${message}` }),
      receiptEmail: ({ reference, amount, kind }) => ({ subject: `${kind} receipt ${reference}`, html: "<p>receipt</p>", text: "receipt" }),
    },
  });
  return { captured, emails, functions };
}

const paymentCreatedEvent = (paymentId, payment) => ({
  id: `evt-created-${paymentId}`,
  params: { paymentId },
  data: { data: () => payment },
});

const paymentUpdatedEvent = (paymentId, before, after) => ({
  id: `evt-updated-${paymentId}-${after.status}`,
  params: { paymentId },
  data: { before: { data: () => before }, after: { data: () => after } },
});

test("a wallet deposit submission emails the passenger and administrators that the deposit was received", async () => {
  const database = new FakeFirestore();
  database.documents.set("users/admin-1", { role: "admin", status: "active", email: "admin1@cmt.example" });
  const { captured, emails } = loadEmailTriggers(database);
  await captured.created["payments/{paymentId}"](paymentCreatedEvent("dep-1", {
    type: "wallet_topup", ref: "TOP-1", userId: "passenger-1", amount: 200, method: "mtn_momo", reference: "MP26012.1234.A12345", status: "pending",
  }));
  const passenger = emails.filter((e) => e.userId === "passenger-1");
  assert.ok(passenger.some((e) => e.data.title === "Wallet deposit received"), "passenger learns the deposit was received");
  const admins = emails.filter((e) => e.data.title === "New wallet deposit for verification");
  assert.equal(admins.length >= 1, true, "administrators are alerted");
  assert.ok(passenger.every((e) => !/top-up was approved|credited/i.test(e.data.message)), "nothing is credited before approval");
});

test("approving a wallet deposit confirms the credit and sends a receipt", async () => {
  const database = new FakeFirestore();
  const { captured, emails } = loadEmailTriggers(database);
  const before = { type: "wallet_topup", ref: "TOP-2", userId: "passenger-2", amount: 350, method: "airtel_money", status: "pending" };
  const after = { ...before, status: "approved", reviewedBy: "admin-1" };
  await captured.updated["payments/{paymentId}"](paymentUpdatedEvent("dep-2", before, after));
  const titles = emails.filter((e) => e.userId === "passenger-2").map((e) => e.data.title);
  assert.ok(titles.includes("Wallet deposit approved"), "passenger is told the deposit was approved");
  assert.ok(emails.some((e) => e.userId === "passenger-2" && e.template === "receipt"), "a receipt email is sent");
});

test("rejecting a wallet deposit tells the passenger nothing was credited", async () => {
  const database = new FakeFirestore();
  const { captured, emails } = loadEmailTriggers(database);
  const before = { type: "wallet_topup", ref: "TOP-3", userId: "passenger-3", amount: 100, method: "zamtel_money", status: "pending" };
  const after = { ...before, status: "rejected", rejectionReason: "Reference not found on the merchant statement" };
  await captured.updated["payments/{paymentId}"](paymentUpdatedEvent("dep-3", before, after));
  const passenger = emails.filter((e) => e.userId === "passenger-3");
  assert.ok(passenger.some((e) => e.data.title === "Wallet deposit rejected"));
  assert.ok(passenger.some((e) => /nothing was credited/i.test(e.data.message)), "the message is explicit that nothing was credited");
  assert.ok(!passenger.some((e) => e.template === "receipt"), "no receipt for a rejected deposit");
});

test("approving a job payment emails the driver that earnings became payable, including a cash remainder", async () => {
  const database = new FakeFirestore();
  const { captured, emails } = loadEmailTriggers(database);
  database.documents.set("bookings/job-1", {
    ref: "CMT-1", passengerId: "passenger-4", driverId: "driver-1", fare: 150, commission: 22.5,
    paymentMethod: "cmt_wallet", secondaryMethod: "cash", secondaryAmount: 50, status: "completed",
  });
  const before = { bookingId: "job-1", ref: "CMT-1", userId: "passenger-4", amount: 150, method: "cmt_wallet", walletAmount: 100, secondaryMethod: "cash", secondaryAmount: 50, status: "pending" };
  const after = { ...before, status: "approved", reviewedBy: "admin-1" };
  await captured.updated["payments/{paymentId}"](paymentUpdatedEvent("pay-1", before, after));
  const driver = emails.filter((e) => e.userId === "driver-1");
  assert.ok(driver.some((e) => e.data.title === "Earnings updated"), "the driver is told earnings were updated");
  const earnings = driver.find((e) => e.data.title === "Earnings updated");
  const labels = Object.fromEntries(earnings.data.details);
  assert.equal(labels["Gross"], "K 150.00");
  assert.equal(labels["CMT commission"], "K 22.50");
  assert.equal(labels["Cash collected from the passenger"], "K 50.00");
  assert.equal(labels["Payable digitally"], "K 77.50");
});

test("a retried Firestore event never sends the same email twice (dedup lock)", async () => {
  const database = new FakeFirestore();
  const { captured, emails } = loadEmailTriggers(database);
  const payment = { type: "wallet_topup", ref: "TOP-5", userId: "passenger-5", amount: 60, method: "mtn_momo", status: "pending" };
  const event = paymentCreatedEvent("dep-5", payment);
  await captured.created["payments/{paymentId}"](event);
  const afterFirst = emails.length;
  await captured.created["payments/{paymentId}"](event); // same CloudEvent id: redelivery
  assert.equal(emails.length, afterFirst, "the redelivered event sends nothing");
  const other = { ...event, id: "evt-created-other" };
  await captured.created["payments/{paymentId}"](other);
  assert.ok(emails.length > afterFirst, "a genuinely new event still sends");
});
