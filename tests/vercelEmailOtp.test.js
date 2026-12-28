import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolveEmailConfig,
  otpHash,
  otpEmailContent,
  brevoRequestBody,
  makeStatelessToken,
  parseStatelessToken,
  parseServiceAccount,
} from "../api/email-otp.js";

test("Vercel email config reuses the existing Brevo names and trims pasted values", () => {
  const config = resolveEmailConfig({
    BREVO_API_KEY: '  "xkeysib-test-key"\n',
    BREVO_SENDER_EMAIL: " Notifications@CMT.example ",
    BREVO_SENDER_NAME: "",
  });
  assert.equal(config.configured, true);
  assert.equal(config.apiKey, "xkeysib-test-key", "surrounding quotes/newlines are stripped");
  assert.equal(config.senderEmail, "notifications@cmt.example");
  assert.equal(config.senderName, "CMT — Chama Mobility Transport", "default sender branding is the full CMT name");
  assert.equal(config.pepperConfigured, false);
  assert.equal(resolveEmailConfig({}).configured, false, "missing values report not-configured instead of throwing");
});

test("Brevo payload carries the CMT sender branding and the six-digit code", () => {
  const { subject, html, text } = otpEmailContent({ code: "042317", name: "Chanda" });
  assert.match(subject, /CMT/);
  assert.match(html, /042317/);
  assert.match(html, /5 minutes/);
  assert.ok(!/brevo/i.test(html + text + subject), "no provider branding reaches the customer");
  const body = brevoRequestBody({
    senderName: "CMT — Chama Mobility Transport",
    senderEmail: "notifications@cmt.example",
    to: "user@example.com",
    subject, html, text,
  });
  assert.deepEqual(body.sender, { name: "CMT — Chama Mobility Transport", email: "notifications@cmt.example" });
  assert.deepEqual(body.to, [{ email: "user@example.com" }]);
  assert.equal(body.htmlContent, html);
});

test("OTP hashes match the Firebase construction and differ per user/purpose", () => {
  const a = otpHash("pepper", "uid1", "email_verification", "123456");
  assert.equal(a, otpHash("pepper", "uid1", "email_verification", "123456"));
  assert.notEqual(a, otpHash("pepper", "uid2", "email_verification", "123456"));
  assert.notEqual(a, otpHash("pepper", "uid1", "email_verification", "654321"));
  assert.match(a, /^[0-9a-f]{64}$/);
});

test("stateless fallback tokens are signed, bound and tamper-evident", () => {
  const token = makeStatelessToken({
    pepper: "pepper", uid: "uid1", email: "User@Example.com", purpose: "email_verification",
    codeHash: otpHash("pepper", "uid1", "email_verification", "123456"),
  });
  const payload = parseStatelessToken(token, "pepper");
  assert.ok(payload, "valid token parses");
  assert.equal(payload.uid, "uid1");
  assert.equal(payload.email, "user@example.com");
  assert.ok(payload.exp > Date.now(), "token carries a future expiry");
  assert.equal(parseStatelessToken(token, "wrong-pepper"), null, "wrong pepper rejected");
  const tampered = `${token.slice(0, -2)}xx`;
  assert.equal(parseStatelessToken(tampered, "pepper"), null, "tampered token rejected");
  assert.equal(parseStatelessToken("not-a-token", "pepper"), null);
});

test("service-account detection accepts the configured names in JSON or base64 form", () => {
  const fake = { project_id: "cmt-97eeb", client_email: "svc@cmt-97eeb.iam.gserviceaccount.com", private_key: "-----BEGIN PRIVATE KEY-----\\nMIIfake\\n-----END PRIVATE KEY-----\\n" };
  const fromJson = parseServiceAccount({ FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify(fake) });
  assert.equal(fromJson?.clientEmail, fake.client_email);
  assert.match(fromJson.privateKey, /BEGIN PRIVATE KEY-----\nMIIfake/);
  const fromBase64 = parseServiceAccount({ FIREBASE_SERVICE_ACCOUNT: Buffer.from(JSON.stringify(fake)).toString("base64") });
  assert.equal(fromBase64?.projectId, "cmt-97eeb");
  assert.equal(parseServiceAccount({}), null, "no credential configured -> stateless mode");
  assert.equal(parseServiceAccount({ FIREBASE_SERVICE_ACCOUNT_JSON: "not-json" }), null);
});

/* ---------- The endpoint itself: send a code, then verify it ---------- */

const ENV_KEYS = ["BREVO_API_KEY", "BREVO_SENDER_EMAIL", "BREVO_SENDER_NAME", "CMT_OTP_PEPPER", "FIREBASE_SERVICE_ACCOUNT", "FIREBASE_SERVICE_ACCOUNT_JSON", "FIREBASE_ADMIN_CREDENTIALS", "GOOGLE_APPLICATION_CREDENTIALS_JSON", "FIREBASE_CREDENTIALS"];

/** Minimal Vercel-style req/res pair for the handler. */
function invoke(handler, { method = "POST", body = {}, token = "id-token" } = {}) {
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  const req = { method, headers, body };
  const res = {
    statusCode: 0,
    headers: {},
    payload: undefined,
    setHeader(name, value) { this.headers[String(name).toLowerCase()] = value; },
    json(value) { this.payload = value; return value; },
    end(value) { this.payload = value; },
  };
  return handler(req, res).then(() => res);
}

/** Configure the deployment endpoint and stub every outbound service. */
function withProvider({ brevoStatus = 200, brevoBody = { messageId: "brevo-1" }, googleStatus = 401 } = {}) {
  const env = process.env;
  const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, env[key]]));
  env.BREVO_API_KEY = "xkeysib-test-key";
  env.BREVO_SENDER_EMAIL = "notifications@cmt.example";
  env.CMT_OTP_PEPPER = "0123456789abcdef0123456789abcdef";
  for (const key of ENV_KEYS.filter((name) => name.startsWith("FIREBASE") || name.startsWith("GOOGLE"))) delete env[key];
  const sent = [];
  const realFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.includes("accounts:lookup")) {
      return { ok: true, status: 200, json: async () => ({ users: [{ localId: "uid-1", email: "User@Example.com" }] }) };
    }
    if (href.includes("api.brevo.com")) {
      sent.push(JSON.parse(options.body));
      return { ok: brevoStatus < 400, status: brevoStatus, json: async () => brevoBody };
    }
    return { ok: googleStatus < 400, status: googleStatus, json: async () => ({ error: "unexpected" }) };
  };
  return {
    sent,
    restore() {
      global.fetch = realFetch;
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete env[key];
        else env[key] = value;
      }
    },
  };
}

test("the same-host endpoint sends a code and verifies it, so verification never depends on the callable", async () => {
  const provider = withProvider();
  try {
    const handler = (await import("../api/email-otp.js")).default;
    const requested = await invoke(handler, { body: { action: "request", purpose: "email_verification" } });
    assert.equal(requested.statusCode, 200);
    assert.equal(requested.payload.ok, true);
    assert.equal(requested.payload.mode, "stateless");
    assert.ok(requested.payload.otpToken, "the signed token travels back to the browser");
    assert.equal(provider.sent.length, 1, "exactly one message is sent");
    assert.equal(provider.sent[0].to[0].email, "user@example.com");

    const code = String(provider.sent[0].textContent).match(/code: (\d{6})/)?.[1];
    assert.match(code || "", /^\d{6}$/, "the emailed code is six digits");

    const verified = await invoke(handler, {
      body: { action: "verify", purpose: "email_verification", code, otpToken: requested.payload.otpToken },
    });
    assert.equal(verified.statusCode, 200);
    assert.equal(verified.payload.ok, true);
  } finally {
    provider.restore();
  }
});

test("the endpoint answers a wrong code honestly and sends nothing more", async () => {
  const provider = withProvider();
  try {
    const handler = (await import("../api/email-otp.js")).default;
    const requested = await invoke(handler, { body: { action: "request" } });
    const issued = String(provider.sent[0].textContent).match(/code: (\d{6})/)[1];
    const wrong = issued === "000000" ? "111111" : "000000";
    const verified = await invoke(handler, {
      body: { action: "verify", purpose: "email_verification", code: wrong, otpToken: requested.payload.otpToken },
    });
    assert.equal(verified.statusCode, 400);
    assert.equal(verified.payload.ok, false);
    assert.match(verified.payload.error, /Invalid code/);
    assert.equal(provider.sent.length, 1, "verification never sends another message");
  } finally {
    provider.restore();
  }
});

test("a rejected sender is reported as a configuration problem, not a success or a generic failure", async () => {
  const provider = withProvider({ brevoStatus: 401, brevoBody: { message: "Key not found" } });
  try {
    const handler = (await import("../api/email-otp.js")).default;
    const requested = await invoke(handler, { body: { action: "request" } });
    assert.equal(requested.statusCode, 502);
    assert.equal(requested.payload.ok, false);
    assert.equal(requested.payload.code, "provider_auth");
    assert.match(requested.payload.error, /no code was sent/);
    assert.doesNotMatch(JSON.stringify(requested.payload), /key not found|brevo/i, "provider wording stays server-side");
  } finally {
    provider.restore();
  }
});

test("the endpoint refuses anonymous callers and missing configuration instead of pretending to send", async () => {
  const provider = withProvider();
  try {
    const handler = (await import("../api/email-otp.js")).default;
    const anonymous = await invoke(handler, { body: { action: "request" }, token: "" });
    assert.equal(anonymous.statusCode, 401);
    assert.equal(anonymous.payload.ok, false);

    delete process.env.BREVO_API_KEY;
    const unconfigured = await invoke(handler, { body: { action: "request" } });
    assert.equal(unconfigured.statusCode, 503);
    assert.equal(unconfigured.payload.code, "not_configured");
    assert.equal(provider.sent.length, 0, "nothing is attempted without credentials");
  } finally {
    provider.restore();
  }
});
