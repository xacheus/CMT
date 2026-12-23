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

class FakeFirestore {
  constructor() { this.documents = new Map(); }
  doc(path) {
    const database = this;
    const getSnapshot = () => {
      const data = database.documents.get(path);
      return { exists: data !== undefined, data: () => data ? clone(data) : undefined, id: path.split("/").pop() };
    };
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
      get: async () => getSnapshot(),
      set: async (values, options) => apply(values, options?.merge),
      update: async (values) => {
        if (!database.documents.has(path)) throw new Error(`Missing document ${path}`);
        apply(values, true);
      },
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
    // Firestore commits writes made during a transaction even when the callback
    // returns an unsuccessful validation result.
    for (const write of pending) await write();
    return result;
  }
  collection(name) { return { doc: (id) => this.doc(`${name}/${id}`) }; }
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

function loadOtpService(database, sent) {
  return loadWithMocks("../otpService.js", {
    "firebase-admin": { firestore: firestoreMock(database) },
    "firebase-admin/firestore": { FieldValue },
    "firebase-functions/params": { defineSecret: () => ({ value: () => "0123456789abcdef0123456789abcdef" }) },
    "./emailService": {
      brevoSecrets: [],
      safeError: (error) => error.message,
      sendOtpEmail: async (message) => { sent.push(message); return { deliveryId: "delivery-test" }; },
    },
  });
}

test("branded templates escape untrusted values and keep OTP codes out of subjects", () => {
  const templates = require("../emailTemplates.js");
  const otp = templates.otpEmail({ code: "012345", purpose: "password_reset", name: "<Driver>" });
  assert.match(otp.html, /&lt;Driver&gt;/);
  assert.match(otp.html, /012345/);
  assert.doesNotMatch(otp.subject, /012345/);
  assert.match(otp.html, /#102D46/);
  assert.match(otp.html, /#F47A20/);
  const receipt = templates.receiptEmail({ reference: "<REF>", amount: 125.5, status: "approved", method: "mtn_momo" });
  assert.match(receipt.html, /&lt;REF&gt;/);
  assert.match(receipt.html, /K 125\.50/);
  assert.match(receipt.html, /mtn momo/);
});

test("OTP issuance stores only a hash and a valid code is consumed once", async () => {
  const database = new FakeFirestore(), sent = [];
  const service = loadOtpService(database, sent);
  await service.issueOtp({ uid: "user-1", email: "PASSENGER@example.com", purpose: "email_verification", name: "Passenger" });
  assert.equal(sent.length, 1);
  assert.match(sent[0].code, /^\d{6}$/);
  const stored = database.documents.get("email_otps/user-1_email_verification");
  assert.equal(stored.email, "passenger@example.com");
  assert.equal(stored.deliveryStatus, "sent");
  assert.ok(stored.codeHash);
  assert.equal(stored.code, undefined);
  assert.notEqual(stored.codeHash, sent[0].code);
  const result = await service.validateOtp({ uid: "user-1", purpose: "email_verification", code: sent[0].code });
  assert.equal(result.email, "passenger@example.com");
  assert.equal(database.documents.get("email_otps/user-1_email_verification").used, true);
  assert.equal(database.documents.get("email_otps/user-1_email_verification").codeHash, undefined);
  await assert.rejects(service.validateOtp({ uid: "user-1", purpose: "email_verification", code: sent[0].code }), /already been used/);
});

test("OTP expiry and five-attempt limit are enforced", async () => {
  const database = new FakeFirestore(), sent = [];
  const service = loadOtpService(database, sent);
  await service.issueOtp({ uid: "user-2", email: "user@example.com", purpose: "password_reset" });
  const path = "email_otps/user-2_password_reset";
  database.documents.get(path).expiresAt = timestamp(Date.now() - 1);
  await assert.rejects(service.validateOtp({ uid: "user-2", purpose: "password_reset", code: sent[0].code }), /expired/);
  database.documents.get(path).expiresAt = timestamp(Date.now() + 60000);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await assert.rejects(service.validateOtp({ uid: "user-2", purpose: "password_reset", code: "000000" }));
  }
  await assert.rejects(service.validateOtp({ uid: "user-2", purpose: "password_reset", code: sent[0].code }), /Too many attempts/);
});

test("OTP resend cooldown and hourly send cap are enforced", async () => {
  const database = new FakeFirestore(), sent = [];
  const service = loadOtpService(database, sent);
  const input = { uid: "user-3", email: "user@example.com", purpose: "email_login" };
  await service.issueOtp(input);
  await assert.rejects(service.issueOtp(input), /wait one minute/);
  const path = "email_otps/user-3_email_login";
  database.documents.get(path).lastSentAt = timestamp(Date.now() - 61000);
  database.documents.get(path).windowStartedAt = timestamp(Date.now());
  database.documents.get(path).resendCount = service.MAX_SENDS_PER_HOUR;
  await assert.rejects(service.issueOtp(input), /hourly code limit/);
});

test("Brevo permanent failures are recorded without retrying or leaking credentials", async () => {
  const database = new FakeFirestore();
  const originalFetch = global.fetch;
  const originalSender = process.env.BREVO_SENDER_EMAIL;
  process.env.BREVO_SENDER_EMAIL = "sender@example.com";
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    return { ok: false, status: 400, json: async () => ({ message: "Invalid recipient" }) };
  };
  try {
    const service = loadWithMocks("../emailService.js", {
      "firebase-admin": { firestore: firestoreMock(database) },
      "firebase-admin/firestore": { FieldValue },
      "firebase-functions/params": {
        defineSecret: () => ({ value: () => "secret-test-key" }),
        defineString: (name) => ({ value: () => process.env[name] || "" }),
      },
    });
    await assert.rejects(service.sendBrevoEmail({ to: "bad@example.com", subject: "CMT", html: "<p>Hello</p>", text: "Hello" }), /400/);
    assert.equal(calls, 1);
    const delivery = [...database.documents.values()].find((item) => item.provider === "brevo");
    assert.equal(delivery.status, "failed");
    assert.equal(delivery.attempts, 1);
    assert.match(delivery.error, /Invalid recipient/);
    assert.equal(JSON.stringify(delivery).includes("secret-test-key"), false);
  } finally {
    global.fetch = originalFetch;
    if (originalSender === undefined) delete process.env.BREVO_SENDER_EMAIL;
    else process.env.BREVO_SENDER_EMAIL = originalSender;
  }
});

test("Brevo sender records pending, sent, and failed delivery attempts without exposing the key", async () => {
  const database = new FakeFirestore();
  const sentRequests = [];
  const originalFetch = global.fetch;
  const originalSender = process.env.BREVO_SENDER_EMAIL;
  process.env.BREVO_SENDER_EMAIL = "sender@example.com";
  global.fetch = async (url, options) => {
    sentRequests.push({ url, options });
    return { ok: true, status: 200, json: async () => ({ messageId: "brevo-message" }) };
  };
  try {
    const service = loadWithMocks("../emailService.js", {
      "firebase-admin": { firestore: firestoreMock(database) },
      "firebase-admin/firestore": { FieldValue },
      "firebase-functions/params": {
        defineSecret: (name) => ({ value: () => name === "BREVO_API_KEY" ? "secret-test-key" : "" }),
        defineString: (name) => ({ value: () => process.env[name] || "" }),
      },
    });
    const result = await service.sendBrevoEmail({ to: "person@example.com", subject: "CMT", html: "<p>Hello</p>", text: "Hello", userId: "user-1" });
    assert.equal(result.providerMessageId, "brevo-message");
    assert.equal(sentRequests[0].options.headers["api-key"], "secret-test-key");
    const delivery = [...database.documents.values()].find((item) => item.provider === "brevo");
    assert.equal(delivery.status, "sent");
    assert.equal(delivery.attempts, 1);
    assert.equal(JSON.stringify(delivery).includes("secret-test-key"), false);
  } finally {
    global.fetch = originalFetch;
    if (originalSender === undefined) delete process.env.BREVO_SENDER_EMAIL;
    else process.env.BREVO_SENDER_EMAIL = originalSender;
  }
});

test("Brevo test email is admin-only and sends through the configured sender pipeline", async () => {
  const database = new FakeFirestore();
  database.documents.set("users/admin-1", { role: "admin", status: "active", email: "admin@example.com" });
  database.documents.set("users/driver-1", { role: "driver", status: "active", email: "driver@example.com" });
  const sent = [];
  class MockHttpsError extends Error { constructor(code, message) { super(message); this.code = code; } }
  const functions = loadWithMocks("../emailFunctions.js", {
    "firebase-functions/v2/https": { onCall: (options, handler) => handler, HttpsError: MockHttpsError },
    "firebase-functions/v2/firestore": { onDocumentCreated: () => async () => {}, onDocumentUpdated: () => async () => {} },
    "firebase-admin": { firestore: firestoreMock(database) },
    "firebase-admin/firestore": { FieldValue },
    "./emailService": {
      brevoSecrets: [{ name: "BREVO_API_KEY" }],
      sendUserEmail: async () => ({ skipped: true }),
      sendBrevoEmail: async (message) => { sent.push(message); return { deliveryId: "delivery-test", providerMessageId: "brevo-message-1" }; },
      safeError: (error) => String(error?.message || error),
    },
    "./otpService": {
      otpSecrets: [],
      normalizeEmail: (email) => String(email || "").trim().toLowerCase(),
      validEmail: (email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || "").trim().toLowerCase()),
      issueOtp: async () => {},
      validateOtp: async () => {},
    },
    "./emailTemplates": {
      transactionalEmail: () => ({ subject: "CMT Brevo test email", html: "<p>test</p>", text: "test" }),
    },
  });
  await assert.rejects(functions.testBrevoEmail({ data: {} }), (error) => error.code === "unauthenticated");
  await assert.rejects(functions.testBrevoEmail({ auth: { uid: "driver-1" }, data: {} }), (error) => error.code === "permission-denied");
  const result = await functions.testBrevoEmail({ auth: { uid: "admin-1" }, data: {} });
  assert.equal(result.sent, true);
  assert.equal(result.providerMessageId, "brevo-message-1");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "admin@example.com");
  assert.equal(sent[0].template, "brevo_test");
  const rerouted = await functions.testBrevoEmail({ auth: { uid: "admin-1" }, data: { email: "Ops@Example.com " } });
  assert.equal(rerouted.sent, true);
  assert.equal(sent[1].to, "ops@example.com");
});
