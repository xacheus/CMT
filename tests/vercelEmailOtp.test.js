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
