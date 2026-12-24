const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const originalLoad = Module._load;
const cloudinarySdk = require("cloudinary").v2;
const TIMESTAMP = Symbol("serverTimestamp");
const DELETE = Symbol("delete");
const FieldValue = { serverTimestamp: () => TIMESTAMP, delete: () => DELETE };

function loadWithMocks(modulePath, mocks) {
  const resolved = require.resolve(modulePath);
  delete require.cache[resolved];
  Module._load = function (request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(mocks, request)) return mocks[request];
    return originalLoad.call(this, request, parent, isMain);
  };
  try { return require(modulePath); } finally { Module._load = originalLoad; }
}

function loadSignFunction(overrides = {}) {
  class MockHttpsError extends Error { constructor(code, message) { super(message); this.code = code; } }
  const database = {
    doc: () => ({ get: async () => ({ exists: true, data: () => ({ role: "passenger", status: "active" }) }) }),
    collection: () => ({ doc: () => ({}) }),
  };
  const firestore = () => database;
  firestore.FieldValue = FieldValue;
  const secretValues = {
    CLOUDINARY_API_KEY: "test-api-key",
    CLOUDINARY_API_SECRET: "test-api-secret",
    CLOUDINARY_CLOUD_NAME: "hpxm6znp",
    ...overrides,
  };
  return loadWithMocks("../index.js", {
    "firebase-functions/v2/https": {
      onRequest: (_options, handler) => handler,
      onCall: (...args) => (args.length === 1 ? args[0] : args[1]),
      HttpsError: MockHttpsError,
    },
    "firebase-functions/v2/firestore": {
      onDocumentCreated: (_path, handler) => handler,
      onDocumentUpdated: (_path, handler) => handler,
    },
    "firebase-admin": {
      initializeApp: () => {},
      firestore,
      auth: () => ({
        verifyIdToken: async (token) => {
          if (token !== "good-token") throw new Error("bad token");
          return { uid: "user-1" };
        },
      }),
      messaging: () => ({ sendEachForMulticast: async () => ({ failureCount: 0, responses: [] }) }),
    },
    "firebase-admin/firestore": { FieldValue },
    "firebase-functions/params": {
      defineSecret: (name) => ({ name, value: () => secretValues[name] || "" }),
    },
    cloudinary: { v2: cloudinarySdk },
    "./emailFunctions": {},
  });
}

function mockRequestResponse(body) {
  const req = {
    method: "POST",
    body,
    get: (name) => (String(name).toLowerCase() === "authorization" ? "Bearer good-token" : undefined),
  };
  const res = {
    statusCode: null,
    payload: null,
    set() { return this; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
    send() { return this; },
  };
  return { req, res };
}

test("Cloudinary sign handler signs and returns the CMT upload preset by default", async () => {
  const previousPreset = process.env.CLOUDINARY_UPLOAD_PRESET;
  delete process.env.CLOUDINARY_UPLOAD_PRESET;
  let functions;
  try {
    functions = loadSignFunction();
  } finally {
    if (previousPreset === undefined) delete process.env.CLOUDINARY_UPLOAD_PRESET;
    else process.env.CLOUDINARY_UPLOAD_PRESET = previousPreset;
  }

  const folder = "cmt/passengers/user-1";
  const { req, res } = mockRequestResponse({ folder, resourceType: "image", ownerId: "user-1" });
  await functions.cmtCloudinarySign(req, res);

  assert.equal(res.statusCode, null);
  assert.equal(res.payload.apiKey, "test-api-key");
  assert.equal(res.payload.uploadPreset, "CMT");
  const timestamp = res.payload.timestamp;
  const expected = cloudinarySdk.utils.api_sign_request(
    { folder, timestamp, upload_preset: "CMT" },
    "test-api-secret",
  );
  const withoutPreset = cloudinarySdk.utils.api_sign_request(
    { folder, timestamp },
    "test-api-secret",
  );
  assert.equal(res.payload.signature, expected);
  assert.notEqual(res.payload.signature, withoutPreset);
});

test("Cloudinary credentials pasted with whitespace/quotes are trimmed before signing", async () => {
  const functions = loadSignFunction({
    CLOUDINARY_API_KEY: "  test-api-key\n",
    CLOUDINARY_API_SECRET: '"test-api-secret"',
    CLOUDINARY_CLOUD_NAME: " hpxm6znp ",
  });
  const folder = "cmt/passengers/user-1";
  const { req, res } = mockRequestResponse({ folder, resourceType: "image", ownerId: "user-1" });
  await functions.cmtCloudinarySign(req, res);

  assert.equal(res.statusCode, null);
  assert.equal(res.payload.apiKey, "test-api-key");
  const expected = cloudinarySdk.utils.api_sign_request(
    { folder, timestamp: res.payload.timestamp, upload_preset: "CMT" },
    "test-api-secret",
  );
  assert.equal(res.payload.signature, expected);
});

test("missing Firebase secrets return an actionable 503 naming the missing variables", async () => {
  const functions = loadSignFunction({
    CLOUDINARY_API_KEY: "",
    CLOUDINARY_API_SECRET: "",
    CLOUDINARY_CLOUD_NAME: "",
  });
  const { req, res } = mockRequestResponse({ folder: "cmt/passengers/user-1", resourceType: "image", ownerId: "user-1" });
  await functions.cmtCloudinarySign(req, res);

  assert.equal(res.statusCode, 503);
  assert.match(res.payload.error.message, /CLOUDINARY_API_KEY/);
  assert.match(res.payload.error.message, /CLOUDINARY_API_SECRET/);
  // Variables set only on Vercel never reach this function; say so.
  assert.match(res.payload.error.message, /Vercel/);
});
