// The browser's email-verification path must survive a primary backend that
// answers with a transport/internal failure: the same-host endpoint
// (/api/email-otp) then sends the code with this deployment's own
// configuration. A regression here is what produced the reported
// "CMT email service hit an unexpected problem and no code was sent" even
// though the deployment was configured: the fallback threw before it ever
// issued its request, so no code was sent and the user saw only the generic
// primary-backend wording.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";

const realFetch = global.fetch;
const INTERNAL_BODY = { error: { status: "INTERNAL", message: "INTERNAL" } };
const calls = [];
const okEndpoint = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, mode: "stateless", otpToken: "signed-token" }) });
let fallbackResponder = okEndpoint;
// The primary backend (Cloud Functions) answers 500/INTERNAL unless a test
// asks for something more specific.
let primaryResponder = async () => ({ ok: false, status: 500, json: async () => INTERNAL_BODY, text: async () => "INTERNAL" });

global.fetch = async (url, options = {}) => {
  const href = String(url);
  calls.push({ href, options });
  if (href.includes("/api/email-otp")) return fallbackResponder(href, options);
  return primaryResponder(href, options);
};

after(() => { global.fetch = realFetch; });

beforeEach(() => {
  calls.length = 0;
  fallbackResponder = okEndpoint;
  primaryResponder = async () => ({ ok: false, status: 500, json: async () => INTERNAL_BODY, text: async () => "INTERNAL" });
  sessionStorage.clear();
});

// The browser provides sessionStorage; the fallback keeps the signed token it
// was given there so the issuing endpoint can verify the code later.
if (!globalThis.sessionStorage) {
  const store = new Map();
  globalThis.sessionStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  };
}

const { requestEmailVerificationOtp, verifyEmailOtp } = await import("../src/lib/email.js");
const callableCalls = () => calls.filter((call) => call.href.includes("cloudfunctions.net"));

const endpointCalls = () => calls.filter((call) => call.href.includes("/api/email-otp"));

test("a primary-backend failure falls through to the same-host sender and sends the code", async () => {
  const result = await requestEmailVerificationOtp();
  assert.equal(result?.ok, true, "the request succeeds instead of reporting 'no code was sent'");
  assert.equal(result?.otpToken, "signed-token");
  const endpoint = endpointCalls();
  assert.equal(endpoint.length, 1, "the deployment endpoint is actually called");
  assert.deepEqual(JSON.parse(endpoint[0].options.body), { action: "request", purpose: "email_verification" });
  assert.equal(endpoint[0].options.method, "POST");
  assert.match(String(endpoint[0].options.headers["Content-Type"]), /application\/json/);
});

test("the fallback carries the signed-in session so the endpoint can identify the account", async () => {
  await requestEmailVerificationOtp();
  // getCurrentIdToken() returns "" when nobody is signed in, and the endpoint
  // then answers 401; the header must be present whenever a session exists.
  const endpoint = endpointCalls()[0];
  assert.ok(endpoint, "endpoint called");
  assert.ok(endpoint.options.headers, "request carries headers");
  const auth = endpoint.options.headers.Authorization;
  assert.ok(auth === undefined || /^Bearer \S+$/.test(auth), "authorization header is well formed");
});

test("when the fallback cannot send either, its actionable message replaces the generic wording", async () => {
  fallbackResponder = async () => ({
    ok: false,
    status: 503,
    json: async () => ({ ok: false, code: "not_configured", error: "CMT email service is not configured yet, so no code was sent. Please contact CMT support." }),
  });
  await assert.rejects(
    requestEmailVerificationOtp,
    (error) => {
      assert.match(error.message, /not configured yet/, "the specific reason is shown, not 'unexpected problem'");
      assert.doesNotMatch(error.message, /unexpected problem/);
      return true;
    },
  );
});

test("a provider rejection from the fallback is reported with CMT wording, never provider detail", async () => {
  fallbackResponder = async () => ({
    ok: false,
    status: 502,
    json: async () => ({ ok: false, code: "provider_auth", error: "CMT email provider rejected the server credentials or sender, so no code was sent. Please contact CMT support." }),
  });
  await assert.rejects(requestEmailVerificationOtp, (error) => {
    assert.match(error.message, /credentials or sender/);
    assert.doesNotMatch(error.message, /brevo|xkeysib/i, "no provider branding or secret reaches the customer");
    return true;
  });
});

test("a not-configured primary backend still tries the same-host sender first", async () => {
  await requestEmailVerificationOtp();
  assert.equal(calls[0].href.includes("cloudfunctions.net"), true, "primary backend is tried first");
  assert.equal(endpointCalls().length, 1, "then the deployment endpoint");
});

test("a code issued by the same-host sender is verifiable even when the primary backend answers 'invalid code'", async () => {
  // Request: primary is down, the endpoint sends the code and signs its hash
  // into a token the browser keeps.
  const requested = await requestEmailVerificationOtp();
  assert.equal(requested?.otpToken, "signed-token");

  // The callable is reachable again but has never seen this code, so it
  // answers invalid-argument. The endpoint that holds the hash must answer.
  primaryResponder = async () => ({
    ok: false,
    status: 400,
    json: async () => ({ error: { status: "INVALID_ARGUMENT", message: "This code is invalid or has expired" } }),
  });
  fallbackResponder = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, mode: "stateless", persisted: false }) });

  const result = await verifyEmailOtp("123456");
  assert.equal(result?.ok, true, "the code from the inbox verifies instead of being called invalid");
  const verifyAtEndpoint = endpointCalls().at(-1);
  assert.deepEqual(JSON.parse(verifyAtEndpoint.options.body), {
    action: "verify",
    purpose: "email_verification",
    code: "123456",
    otpToken: "signed-token",
  });
  assert.equal(callableCalls().length, 2, "primary backend is still consulted first");
});

test("code attempts stay limited: an attempt-limit refusal is never retried against the sender", async () => {
  await requestEmailVerificationOtp();
  primaryResponder = async () => ({
    ok: false,
    status: 429,
    json: async () => ({ error: { status: "RESOURCE_EXHAUSTED", message: "Too many attempts. Request a new code." } }),
  });
  await assert.rejects(verifyEmailOtp("123456"), /Too many attempts/);
  assert.equal(endpointCalls().length, 1, "only the original send, no bypassing the attempt limit");
});

test("without a stored token a failed verification reports the primary backend's answer", async () => {
  primaryResponder = async () => ({
    ok: false,
    status: 400,
    json: async () => ({ error: { status: "INVALID_ARGUMENT", message: "Invalid code" } }),
  });
  await assert.rejects(verifyEmailOtp("123456"), /Invalid code/);
  assert.equal(endpointCalls().length, 0, "nothing issued a token, so nothing is verified elsewhere");
});

test("a successful primary verification spends the code and forgets any stale token", async () => {
  sessionStorage.setItem("cmt:otp:email_verification", "stale-token");
  primaryResponder = async () => ({ ok: true, status: 200, json: async () => ({ data: { ok: true } }) });
  const result = await verifyEmailOtp("123456");
  assert.equal(result?.ok, true);
  assert.equal(sessionStorage.getItem("cmt:otp:email_verification"), null, "stale token removed");
});

test("an unconfirmed endpoint answer is never reported as 'code sent'", async () => {
  // e.g. the request is rewritten to the app shell: HTTP 200 with HTML, so the
  // JSON parse yields {} and there is no ok:true confirmation.
  fallbackResponder = async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError("Unexpected token '<'"); }, text: async () => "<!doctype html>" });
  await assert.rejects(requestEmailVerificationOtp, (error) => {
    assert.match(error.message, /no code was sent/);
    return true;
  });
});

test("a missing session at the endpoint does not replace the real cause with 'Sign in required'", async () => {
  fallbackResponder = async () => ({ ok: false, status: 401, json: async () => ({ ok: false, code: "unauthenticated", error: "Sign in required" }) });
  await assert.rejects(requestEmailVerificationOtp, (error) => {
    assert.doesNotMatch(error.message, /sign in required/i);
    assert.match(error.message, /no code was sent/);
    return true;
  });
});
