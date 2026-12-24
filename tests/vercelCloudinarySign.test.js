import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import handler, {
  resolveCloudinaryServerConfig,
  signCloudinaryParams,
} from "../api/cloudinary-sign.js";

const ENV_KEYS = [
  "CLOUDINARY_API_KEY",
  "CLOUDINARY_API_SECRET",
  "CLOUDINARY_CLOUD_NAME",
  "CLOUDINARY_URL",
  "CLOUDINARY_UPLOAD_PRESET",
  "VITE_CLOUDINARY_API_KEY",
  "VITE_CLOUDINARY_CLOUD_NAME",
  "VITE_FIREBASE_API_KEY",
  "FIREBASE_API_KEY",
  "VITE_FIREBASE_PROJECT_ID",
  "FIREBASE_PROJECT_ID",
  "CMT_ALLOWED_ORIGINS",
];

function withEnv(values, fn) {
  return async () => {
    const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    for (const k of ENV_KEYS) delete process.env[k];
    Object.assign(process.env, values);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mockExternalFetch;
    try {
      await fn();
    } finally {
      globalThis.fetch = originalFetch;
      for (const k of ENV_KEYS) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  };
}

const CONFIGURED = {
  CLOUDINARY_API_KEY: "123456789012345",
  CLOUDINARY_API_SECRET: "test-api-secret",
  CLOUDINARY_CLOUD_NAME: "hpxm6znp",
};

// Stubs Firebase Auth (accounts:lookup), Firestore profile reads and the
// Cloudinary destroy call. Token "good-token" belongs to user-1; the
// profile is an ordinary active passenger unless ?admin= is in the body.
async function mockExternalFetch(url, options = {}) {
  const target = String(url);
  if (target.includes("identitytoolkit.googleapis.com")) {
    const token = JSON.parse(options.body || "{}").idToken;
    if (token !== "good-token" && token !== "admin-token") {
      return { ok: false, status: 401, json: async () => ({ error: { message: "INVALID_ID_TOKEN" } }) };
    }
    return { ok: true, status: 200, json: async () => ({ users: [{ localId: token === "admin-token" ? "admin-1" : "user-1" }] }) };
  }
  if (target.includes("firestore.googleapis.com")) {
    const isAdmin = (options.headers?.Authorization || "").includes("admin") || target.includes("admin-1");
    const role = isAdmin ? "admin" : "passenger";
    return {
      ok: true,
      status: 200,
      json: async () => ({
        fields: {
          role: { stringValue: role },
          status: { stringValue: "active" },
        },
      }),
    };
  }
  if (target.includes("api.cloudinary.com")) {
    return { ok: true, status: 200, json: async () => ({ result: "ok" }) };
  }
  throw new Error(`Unexpected fetch in test: ${target}`);
}

function mockReqRes({ method = "POST", body = {}, token = "good-token" } = {}) {
  const req = {
    method,
    headers: { origin: "https://cmt.vercel.app", authorization: `Bearer ${token}` },
    body,
  };
  const res = {
    statusCode: null,
    body: null,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
    setHeader(name, value) { this.headers[name] = value; return this; },
    set(name, value) { this.headers[name] = value; return this; },
    end() { return this; },
    send(payload) { this.body = payload; return this; },
  };
  return { req, res };
}

function sha1(text) {
  return createHash("sha1").update(text).digest("hex");
}

test("server config trims values, parses CLOUDINARY_URL, and ignores VITE_ secrets", () => {
  const trimmed = resolveCloudinaryServerConfig({
    CLOUDINARY_API_KEY: " 123456789012345 ",
    CLOUDINARY_API_SECRET: '"test-api-secret"',
    CLOUDINARY_CLOUD_NAME: " hpxm6znp\n",
  });
  assert.equal(trimmed.ready, true);
  assert.equal(trimmed.apiKey, "123456789012345");
  assert.equal(trimmed.apiSecret, "test-api-secret");
  assert.equal(trimmed.cloudName, "hpxm6znp");
  assert.equal(trimmed.uploadPreset, "CMT");

  const fromUrl = resolveCloudinaryServerConfig({
    CLOUDINARY_URL: "cloudinary://123456789012345:test-api-secret@hpxm6znp",
  });
  assert.equal(fromUrl.ready, true);
  assert.equal(fromUrl.cloudName, "hpxm6znp");

  // A secret given a VITE_ prefix was published in the bundle; it must be
  // renamed server-side, not silently used.
  const viteSecret = resolveCloudinaryServerConfig({ VITE_CLOUDINARY_API_SECRET: "leaked" });
  assert.equal(viteSecret.ready, false);
  assert.deepEqual(viteSecret.missing, ["CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"]);
});

test("signCloudinaryParams matches Cloudinary's sorted-params SHA-1 signature", () => {
  const params = { timestamp: 1700000000, upload_preset: "CMT", folder: "cmt/passengers/user-1" };
  assert.equal(
    signCloudinaryParams(params, "test-api-secret"),
    sha1("folder=cmt/passengers/user-1&timestamp=1700000000&upload_preset=CMTtest-api-secret"),
  );
});

test(
  "GET reports missing server variables by name (and never a secret value)",
  withEnv({}, async () => {
    const { req, res } = mockReqRes({ method: "GET" });
    await handler(req, res);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.configured, false);
    assert.deepEqual(res.body.missing, ["CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"]);
  }),
);

test(
  "POST rejects uploads before the server variables are set on Vercel",
  withEnv({}, async () => {
    const { req, res } = mockReqRes({
      body: { folder: "cmt/passengers/user-1", resourceType: "image", ownerId: "user-1" },
    });
    await handler(req, res);
    assert.equal(res.statusCode, 503);
    assert.match(res.body.error.message, /CLOUDINARY_API_KEY/);
    assert.match(res.body.error.message, /CLOUDINARY_API_SECRET/);
  }),
);

test(
  "POST signs an owned folder for a verified user, including the CMT preset",
  withEnv(CONFIGURED, async () => {
    const { req, res } = mockReqRes({
      body: { folder: "cmt/passengers/user-1", resourceType: "image", ownerId: "user-1" },
    });
    await handler(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.apiKey, CONFIGURED.CLOUDINARY_API_KEY);
    assert.equal(res.body.uploadPreset, "CMT");
    assert.equal(
      res.body.signature,
      sha1(`folder=cmt/passengers/user-1&timestamp=${res.body.timestamp}&upload_preset=CMT${CONFIGURED.CLOUDINARY_API_SECRET}`),
    );
  }),
);

test(
  "POST refuses another user's folder, banners for non-admins, and bad tokens",
  withEnv(CONFIGURED, async () => {
    const other = mockReqRes({
      body: { folder: "cmt/passengers/someone-else", resourceType: "image", ownerId: "someone-else" },
    });
    await handler(other.req, other.res);
    assert.equal(other.res.statusCode, 403);

    const banner = mockReqRes({
      body: { folder: "cmt/banners", resourceType: "image", ownerId: "user-1" },
    });
    await handler(banner.req, banner.res);
    assert.equal(banner.res.statusCode, 403);

    const badToken = mockReqRes({
      token: "bad-token",
      body: { folder: "cmt/passengers/user-1", resourceType: "image", ownerId: "user-1" },
    });
    await handler(badToken.req, badToken.res);
    assert.equal(badToken.res.statusCode, 401);
  }),
);
