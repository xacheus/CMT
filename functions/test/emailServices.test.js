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

function mockHttpsErrorClass() {
  return class MockHttpsError extends Error { constructor(code, message) { super(message); this.code = code; } };
}

/** Load the OTP callable handlers with a fake Firestore, fake Auth and a controllable OTP service. */
function loadEmailFunctions(database, overrides = {}) {
  const authState = { users: new Map(), log: [] };
  const auth = {
    getUser: async (uid) => {
      const user = authState.users.get(uid);
      if (!user) { const error = new Error("user not found"); error.code = "auth/user-not-found"; throw error; }
      return { ...user };
    },
    getUserByEmail: async (email) => {
      for (const user of authState.users.values()) if (user.email === email) return { ...user };
      const error = new Error("user not found"); error.code = "auth/user-not-found"; throw error;
    },
    updateUser: async (uid, data) => { authState.log.push({ type: data.password ? "password" : "profile", uid, data }); },
    revokeRefreshTokens: async (uid) => { authState.log.push({ type: "revoke", uid }); },
    createCustomToken: async (uid) => { authState.log.push({ type: "token", uid }); return `token-${uid}`; },
  };
  const otp = {
    otpSecrets: [],
    normalizeEmail: (value) => String(value || "").trim().toLowerCase(),
    validEmail: (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || "").trim().toLowerCase()),
    issueOtp: async () => {},
    pepperConfigured: () => true,
    validateOtp: async () => ({ ok: true }),
    ...overrides,
  };
  const functions = loadWithMocks("../emailFunctions.js", {
    "firebase-functions/v2/https": { onCall: (options, handler) => handler, HttpsError: mockHttpsErrorClass() },
    "firebase-functions/v2/firestore": { onDocumentCreated: () => async () => {}, onDocumentUpdated: () => async () => {} },
    "firebase-admin": { firestore: firestoreMock(database), auth: () => auth },
    "firebase-admin/firestore": { FieldValue },
    "./emailService": {
      brevoSecrets: [],
      sendUserEmail: async () => ({ skipped: true }),
      sendBrevoEmail: async () => ({ deliveryId: "delivery-test" }),
      brevoConfigStatus: () => ({ apiKeyConfigured: true, senderEmailConfigured: true, senderEmail: "notifications@cmt.example", senderName: "CMT — Chama Mobility Transport" }),
      safeError: (error) => String(error?.message || error),
    },
    "./otpService": otp,
    "./emailTemplates": { transactionalEmail: () => ({ subject: "CMT", html: "<p>CMT</p>", text: "CMT" }) },
  });
  return { functions, authState };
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
    pepperConfigured: () => true,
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

test("OTP validation is bound to the issuing email and a mismatched request never consumes the code", async () => {
  const database = new FakeFirestore(), sent = [];
  const service = loadOtpService(database, sent);
  await service.issueOtp({ uid: "user-4", email: "owner@example.com", purpose: "email_verification", name: "Owner" });
  const code = sent[0].code;
  const path = "email_otps/user-4_email_verification";
  await assert.rejects(
    service.validateOtp({ uid: "user-4", purpose: "email_verification", code, email: "someone-else@example.com" }),
    /invalid or has expired/
  );
  let stored = database.documents.get(path);
  assert.equal(stored.used, false);
  assert.equal(stored.attempts, 0);
  assert.ok(stored.codeHash);
  const result = await service.validateOtp({ uid: "user-4", purpose: "email_verification", code, email: " OWNER@example.com " });
  assert.equal(result.ok, true);
  stored = database.documents.get(path);
  assert.equal(stored.used, true);
  assert.equal(stored.codeHash, undefined);
});

test("a failed OTP delivery refunds the hourly send quota but keeps the resend cooldown", async () => {
  const database = new FakeFirestore();
  let calls = 0;
  const service = loadWithMocks("../otpService.js", {
    "firebase-admin": { firestore: firestoreMock(database) },
    "firebase-admin/firestore": { FieldValue },
    "firebase-functions/params": { defineSecret: () => ({ value: () => "0123456789abcdef0123456789abcdef" }) },
    "./emailService": {
      brevoSecrets: [],
      safeError: (error) => error.message,
      sendOtpEmail: async () => {
        calls += 1;
        if (calls === 1) throw new Error("Brevo API 500: provider outage");
        return { deliveryId: "delivery-test" };
      },
    },
  });
  const input = { uid: "user-9", email: "user@example.com", purpose: "email_verification" };
  const path = "email_otps/user-9_email_verification";
  await assert.rejects(service.issueOtp(input), /500/);
  let stored = database.documents.get(path);
  assert.equal(stored.deliveryStatus, "failed");
  assert.equal(stored.resendCount, 0);
  await assert.rejects(service.issueOtp(input), /wait one minute/);
  stored.lastSentAt = timestamp(Date.now() - 61000);
  await service.issueOtp(input);
  stored = database.documents.get(path);
  assert.equal(stored.deliveryStatus, "sent");
  assert.equal(stored.resendCount, 1);
});

test("verification requests issue the code before marking the profile pending and skip already-verified accounts", async () => {
  const database = new FakeFirestore();
  database.documents.set("users/u1", { uid: "u1", email: "user@example.com", fullName: "CMT User", status: "active", emailVerified: false });
  const issued = [];
  let failFirst = true;
  const cooldown = Object.assign(new Error("Please wait one minute before requesting another code"), { code: "resource-exhausted" });
  const { functions, authState } = loadEmailFunctions(database, {
    issueOtp: async (options) => {
      if (failFirst) { failFirst = false; throw cooldown; }
      issued.push(options);
    },
  });
  authState.users.set("u1", { uid: "u1", email: "user@example.com" });
  const request = { auth: { uid: "u1" }, data: {} };

  await assert.rejects(functions.requestEmailVerificationOtp(request), (error) => error.code === "resource-exhausted" && /one minute/.test(error.message));
  assert.equal(database.documents.get("users/u1").emailVerificationStatus, undefined);

  const ok = await functions.requestEmailVerificationOtp(request);
  assert.equal(ok.ok, true);
  assert.equal(database.documents.get("users/u1").emailVerificationStatus, "pending");
  assert.deepEqual(issued[0], { uid: "u1", email: "user@example.com", purpose: "email_verification", name: "CMT User" });

  database.documents.set("users/u1", { ...database.documents.get("users/u1"), emailVerified: true });
  const again = await functions.requestEmailVerificationOtp(request);
  assert.equal(again.alreadyVerified, true);
  assert.equal(issued.length, 1);
});

test("verifyEmailOtp binds the account email into validation and only verifies after it succeeds", async () => {
  const database = new FakeFirestore();
  database.documents.set("users/u1", { uid: "u1", email: "user@example.com", status: "active", emailVerified: false });
  const seen = [];
  let mode = "fail";
  const { functions, authState } = loadEmailFunctions(database, {
    validateOtp: async (options) => {
      seen.push(options);
      if (mode === "fail") { const error = new Error("Invalid code"); error.code = "invalid-argument"; throw error; }
      return { ok: true, uid: options.uid, email: options.email, purpose: options.purpose };
    },
  });
  authState.users.set("u1", { uid: "u1", email: "USER@example.com" });
  const request = { auth: { uid: "u1" }, data: { code: "000000" } };

  await assert.rejects(functions.verifyEmailOtp(request), (error) => error.code === "invalid-argument" && error.message === "Invalid code");
  assert.equal(authState.log.length, 0);

  mode = "ok";
  const result = await functions.verifyEmailOtp(request);
  assert.equal(result.ok, true);
  assert.equal(seen[0].email, "user@example.com");
  assert.equal(seen[0].purpose, "email_verification");
  assert.deepEqual(authState.log, [{ type: "profile", uid: "u1", data: { emailVerified: true } }]);
  const profile = database.documents.get("users/u1");
  assert.equal(profile.emailVerified, true);
  assert.equal(profile.emailVerificationStatus, "verified");
});

test("password reset binds the requested email and changes the password before revoking sessions", async () => {
  const database = new FakeFirestore();
  database.documents.set("users/u1", { uid: "u1", email: "ops@example.com", status: "active" });
  const seen = [];
  let mode = "fail";
  const { functions, authState } = loadEmailFunctions(database, {
    validateOtp: async (options) => {
      seen.push(options);
      if (mode === "fail") { const error = new Error("Too many attempts. Request a new code."); error.code = "resource-exhausted"; throw error; }
      return { ok: true, uid: options.uid, email: options.email, purpose: options.purpose };
    },
  });
  authState.users.set("u1", { uid: "u1", email: "ops@example.com" });
  const data = { email: " Ops@Example.com ", code: "123456", newPassword: "a-longer-password" };

  await assert.rejects(functions.verifyPasswordResetOtp({ data }), (error) => error.code === "resource-exhausted");
  assert.equal(authState.log.length, 0);

  mode = "ok";
  const result = await functions.verifyPasswordResetOtp({ data });
  assert.equal(result.ok, true);
  assert.equal(seen[0].email, "ops@example.com");
  assert.deepEqual(authState.log.map((entry) => entry.type), ["password", "revoke"]);
  assert.equal(authState.log[0].data.password, "a-longer-password");
});

test("email-code sign-in validates the requested email before minting a token", async () => {
  const database = new FakeFirestore();
  database.documents.set("users/u1", { uid: "u1", email: "user@example.com", status: "active" });
  const seen = [];
  let mode = "fail";
  const { functions, authState } = loadEmailFunctions(database, {
    validateOtp: async (options) => {
      seen.push(options);
      if (mode === "fail") { const error = new Error("Invalid code"); error.code = "invalid-argument"; throw error; }
      return { ok: true, uid: options.uid, email: options.email, purpose: options.purpose };
    },
  });
  authState.users.set("u1", { uid: "u1", email: "user@example.com" });
  const data = { email: "USER@example.com ", code: "654321" };

  await assert.rejects(functions.verifyEmailLoginOtp({ data }), (error) => error.code === "invalid-argument");
  assert.equal(authState.log.length, 0);

  mode = "ok";
  const result = await functions.verifyEmailLoginOtp({ data });
  assert.equal(result.customToken, "token-u1");
  assert.equal(seen[0].email, "user@example.com");
  assert.equal(seen[0].purpose, "email_login");
  assert.deepEqual(authState.log.map((entry) => entry.type), ["token"]);
});

test("OTP codes expire after five minutes (CMT security specification)", async () => {
  const database = new FakeFirestore(), sent = [];
  const service = loadOtpService(database, sent);
  assert.equal(service.OTP_TTL_MS, 5 * 60 * 1000);
  await service.issueOtp({ uid: "user-ttl", email: "user@example.com", purpose: "email_verification" });
  const stored = database.documents.get("email_otps/user-ttl_email_verification");
  const ttlMs = stored.expiresAt.toMillis() - stored.lastSentAt.toMillis();
  assert.ok(ttlMs > 4 * 60 * 1000 && ttlMs <= 5 * 60 * 1000 + 1000, `expected ~5 minute TTL, got ${ttlMs}ms`);
  const templates = require("../emailTemplates.js");
  const message = templates.otpEmail({ code: "123456", purpose: "email_verification" });
  assert.match(message.html, /expires in <strong[^>]*>5 minutes<\/strong>/);
  assert.match(message.text, /expires in 5 minutes/);
});

test("Brevo configuration failures surface as actionable errors, never bare INTERNAL", async () => {
  const cases = [
    ["brevo_not_configured", "failed-precondition", /not configured/],
    ["brevo_auth", "failed-precondition", /rejected the server credentials/],
    // The provider's own wording never reaches the customer (white-label).
    ["brevo_rejected", "failed-precondition", /could not deliver the message/],
    ["brevo_unavailable", "unavailable", /temporarily unavailable/],
  ];
  for (const [brevoCode, expectedCode, pattern] of cases) {
    const database = new FakeFirestore();
    database.documents.set("users/u1", { uid: "u1", email: "user@example.com", status: "active", fullName: "Test User" });
    const failure = new Error(brevoCode === "brevo_rejected" ? "Brevo API 400: Sender is not verified" : `Brevo failure (${brevoCode})`);
    failure.code = brevoCode;
    const { functions, authState } = loadEmailFunctions(database, {
      issueOtp: async () => { throw failure; },
    });
    authState.users.set("u1", { uid: "u1", email: "user@example.com" });
    await assert.rejects(
      functions.requestEmailVerificationOtp({ auth: { uid: "u1" }, data: {} }),
      (error) => error.code === expectedCode && pattern.test(error.message),
      `expected ${brevoCode} -> ${expectedCode}`);
    // No provider name or raw provider detail in customer-facing errors.
    await assert.rejects(
      functions.requestEmailVerificationOtp({ auth: { uid: "u1" }, data: {} }),
      (error) => !/Brevo|Sender is not verified/i.test(error.message),
      "customer error must be white-labelled");
    // A failed send must never mark the profile pending or verified.
    assert.equal(database.documents.get("users/u1").emailVerified, undefined);
    assert.equal(database.documents.get("users/u1").emailVerificationStatus, undefined);
  }
});

test("Firebase Auth errors surface as actionable errors, never bare INTERNAL", async () => {
  const database = new FakeFirestore();
  database.documents.set("users/u1", { uid: "u1", email: "user@example.com", status: "active", fullName: "Test User" });
  // Simulate admin.auth().getUser() throwing a Firebase Auth error.
  const authError = new Error("No user found for the given UID");
  authError.code = "auth/user-not-found";
  const { functions, authState } = loadEmailFunctions(database, {
    issueOtp: async () => { throw authError; },
  });
  authState.users.set("u1", { uid: "u1", email: "user@example.com" });
  await assert.rejects(
    functions.requestEmailVerificationOtp({ auth: { uid: "u1" }, data: {} }),
    (error) => error.code === "not-found" && /could not find this account/.test(error.message),
    "auth/user-not-found should map to not-found, not internal");
  // Ensure it's never a bare internal.
  await assert.rejects(
    functions.requestEmailVerificationOtp({ auth: { uid: "u1" }, data: {} }),
    (error) => error.code !== "internal",
    "auth errors must never collapse to bare INTERNAL");
});

test("auth/invalid-email maps to invalid-argument, not internal", async () => {
  const database = new FakeFirestore();
  database.documents.set("users/u1", { uid: "u1", email: "user@example.com", status: "active" });
  const authError = new Error("Invalid email");
  authError.code = "auth/invalid-email";
  const { functions, authState } = loadEmailFunctions(database, {
    issueOtp: async () => { throw authError; },
  });
  authState.users.set("u1", { uid: "u1", email: "user@example.com" });
  // The auth error from issueOtp should be mapped to invalid-argument.
  await assert.rejects(
    functions.requestEmailVerificationOtp({ auth: { uid: "u1" }, data: {} }),
    (error) => error.code === "invalid-argument" && /valid email/.test(error.message),
    "auth/invalid-email should map to invalid-argument");
});

test("auth/too-many-requests maps to resource-exhausted, not internal", async () => {
  const database = new FakeFirestore();
  database.documents.set("users/u1", { uid: "u1", email: "user@example.com", status: "active" });
  const authError = new Error("Too many requests");
  authError.code = "auth/too-many-requests";
  const { functions, authState } = loadEmailFunctions(database, {
    issueOtp: async () => { throw authError; },
  });
  authState.users.set("u1", { uid: "u1", email: "user@example.com" });
  await assert.rejects(
    functions.requestEmailVerificationOtp({ auth: { uid: "u1" }, data: {} }),
    (error) => error.code === "resource-exhausted" && /Too many requests/.test(error.message),
    "auth/too-many-requests should map to resource-exhausted");
});

test("a Firestore delivery-log outage never blocks a Brevo send or surfaces as INTERNAL", async () => {
  const database = new FakeFirestore();
  // Fail every write to the diagnostic delivery log: the send must still go out.
  const originalDoc = database.doc.bind(database);
  database.doc = (path) => {
    if (path.startsWith("email_deliveries")) {
      return { path, id: "log", set: async () => { throw new Error("Firestore unavailable"); }, update: async () => { throw new Error("Firestore unavailable"); } };
    }
    return originalDoc(path);
  };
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
    assert.equal(sentRequests.length, 1);
  } finally {
    global.fetch = originalFetch;
    if (originalSender === undefined) delete process.env.BREVO_SENDER_EMAIL;
    else process.env.BREVO_SENDER_EMAIL = originalSender;
  }
});

test("a Firestore outage after a successful OTP send never fails the request", async () => {
  const database = new FakeFirestore(), sent = [];
  // The email_otps doc exists (the transaction created it), but its status
  // update fails: the code was already sent, so issueOtp must still succeed.
  const originalDoc = database.doc.bind(database);
  database.doc = (path) => {
    if (path.startsWith("email_otps/")) {
      const doc = originalDoc(path);
      return { ...doc, update: async () => { throw new Error("Firestore unavailable"); } };
    }
    return originalDoc(path);
  };
  const service = loadOtpService(database, sent);
  const result = await service.issueOtp({ uid: "user-log", email: "user@example.com", purpose: "email_verification" });
  assert.equal(sent.length, 1);
  assert.match(sent[0].code, /^\d{6}$/);
  assert.equal(result.deliveryId, "delivery-test");
});

test("gRPC deadline-exceeded errors map to a typed code, never bare INTERNAL", async () => {
  const database = new FakeFirestore();
  database.documents.set("users/u1", { uid: "u1", email: "user@example.com", status: "active", fullName: "Test User" });
  const failure = new Error("Request deadline exceeded");
  failure.code = "deadline-exceeded";
  const { functions, authState } = loadEmailFunctions(database, {
    issueOtp: async () => { throw failure; },
  });
  authState.users.set("u1", { uid: "u1", email: "user@example.com" });
  await assert.rejects(
    functions.requestEmailVerificationOtp({ auth: { uid: "u1" }, data: {} }),
    (error) => error.code === "deadline-exceeded",
    "deadline-exceeded must stay a typed code, not collapse to internal");
  await assert.rejects(
    functions.requestEmailVerificationOtp({ auth: { uid: "u1" }, data: {} }),
    (error) => error.code !== "internal",
    "gRPC deadline errors must never surface as bare INTERNAL");
});

test("brevoConfigStatus is admin-only and reports presence without secret values", async () => {
  const database = new FakeFirestore();
  database.documents.set("users/admin1", { uid: "admin1", email: "admin@example.com", status: "active", role: "admin" });
  database.documents.set("users/u1", { uid: "u1", email: "user@example.com", status: "active", role: "user" });
  const { functions, authState } = loadEmailFunctions(database);
  authState.users.set("admin1", { uid: "admin1", email: "admin@example.com" });
  authState.users.set("u1", { uid: "u1", email: "user@example.com" });
  const status = await functions.brevoConfigStatus({ auth: { uid: "admin1" }, data: {} });
  assert.equal(status.apiKeyConfigured, true);
  assert.equal(status.senderEmail, "notifications@cmt.example");
  assert.equal(status.pepperConfigured, true);
  assert.equal(JSON.stringify(status).includes("api-key-value"), false);
  await assert.rejects(functions.brevoConfigStatus({ auth: { uid: "u1" }, data: {} }), (error) => error.code === "permission-denied");
});

test("numeric gRPC transport failures (Firestore/Auth) map to retryable messages, never bare INTERNAL", async () => {
  const cases = [
    { grpc: 14, expected: "unavailable" },
    { grpc: 10, expected: "unavailable" },
    { grpc: 4, expected: "deadline-exceeded" },
    { grpc: 8, expected: "resource-exhausted" },
  ];
  for (const { grpc, expected } of cases) {
    const database = new FakeFirestore();
    database.documents.set("users/u1", { uid: "u1", email: "user@example.com", status: "active", fullName: "Test User" });
    // The Admin SDK reports transport failures with numeric gRPC codes.
    const failure = new Error("14 UNAVAILABLE: DNS resolution failed");
    failure.code = grpc;
    const { functions, authState } = loadEmailFunctions(database, { issueOtp: async () => { throw failure; } });
    authState.users.set("u1", { uid: "u1", email: "user@example.com" });
    await assert.rejects(
      functions.requestEmailVerificationOtp({ auth: { uid: "u1" }, data: {} }),
      (error) => {
        assert.equal(error.code, expected, `gRPC ${grpc} should map to ${expected}`);
        assert.doesNotMatch(error.message, /unexpected|internal|unavailable:|dns/i, "customer wording stays plain");
        assert.match(error.message, /no code was sent|Too many requests/);
        return true;
      },
    );
  }
});
