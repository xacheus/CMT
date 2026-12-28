import { test } from "node:test";
import assert from "node:assert/strict";

const { userMessage, authMessage, isTransient, backoffDelay } = await import("../src/lib/errors.js");

test("userMessage maps permission-denied to a friendly access error", () => {
  const error = { code: "permission-denied", message: "Insufficient permissions" };
  assert.match(userMessage(error), /permission/i);
});

test("userMessage maps network errors to a friendly connectivity message", () => {
  const error = { code: "unavailable", message: "Service unavailable" };
  assert.match(userMessage(error), /reach|connection|service/i);
});

test("userMessage maps failed-precondition (missing index) to a friendly update message", () => {
  const error = { code: "failed-precondition", message: "The query requires an index" };
  const message = userMessage(error);
  assert.match(message, /updating|index|try again/i);
  assert.doesNotMatch(message, /index.*required/i, "should not expose technical index requirement");
});

test("userMessage maps resource-exhausted to a friendly high-demand message", () => {
  const error = { code: "resource-exhausted", message: "Too many requests" };
  assert.match(userMessage(error), /demand|try again/i);
});

test("userMessage maps not-found to a friendly missing data message", () => {
  const error = { code: "not-found", message: "Document not found" };
  assert.match(userMessage(error), /not found|could not be found/i);
});

test("userMessage maps internal errors to the generic fallback", () => {
  const error = { code: "internal", message: "Internal server error" };
  const message = userMessage(error);
  assert.match(message, /request|try again/i);
  assert.doesNotMatch(message, /internal/i, "should not expose 'internal' error");
});

test("userMessage handles Firebase SDK error text without leaking it", () => {
  const error = { message: "FirebaseError: Firestore is not available" };
  const message = userMessage(error);
  assert.doesNotMatch(message, /firebase/i, "should not expose Firebase branding");
  assert.doesNotMatch(message, /firestore/i, "should not expose Firestore technical term");
});

test("userMessage handles functions/ error codes with fallback", () => {
  const error = { code: "functions/internal", message: "Some internal error" };
  const message = userMessage(error);
  assert.match(message, /request|try again/i);
});

test("isTransient returns true for network and temporary errors", () => {
  assert.equal(isTransient({ code: "unavailable" }), true);
  assert.equal(isTransient({ code: "deadline-exceeded" }), true);
  assert.equal(isTransient({ code: "network-request-failed" }), true);
  assert.equal(isTransient({ code: "aborted" }), true);
  assert.equal(isTransient({ code: "resource-exhausted" }), true);
  assert.equal(isTransient({ code: "internal" }), true);
  assert.equal(isTransient({ code: "failed-precondition" }), true);
});

test("isTransient returns false for permanent errors", () => {
  assert.equal(isTransient({ code: "permission-denied" }), false);
  assert.equal(isTransient({ code: "not-found" }), false);
  assert.equal(isTransient({ code: "invalid-argument" }), false);
});

test("isTransient detects network-related text in error messages", () => {
  assert.equal(isTransient({ message: "Failed to fetch" }), true);
  assert.equal(isTransient({ message: "Network error" }), true);
  assert.equal(isTransient({ message: "Connection timeout" }), true);
  assert.equal(isTransient({ message: "Request timed out" }), true);
});

test("backoffDelay returns increasing delays with jitter", () => {
  const delay1 = backoffDelay(1);
  const delay2 = backoffDelay(2);
  const delay3 = backoffDelay(3);
  
  // Base delays are 1.2s, 2.4s, 4.8s with up to 40% jitter
  assert.ok(delay1 >= 1200 && delay1 <= 1680, `delay1 ${delay1} should be ~1.2s`);
  assert.ok(delay2 >= 2400 && delay2 <= 3360, `delay2 ${delay2} should be ~2.4s`);
  assert.ok(delay3 >= 4800 && delay3 <= 6720, `delay3 ${delay3} should be ~4.8s`);
  assert.ok(delay2 > delay1, "delays should increase");
  assert.ok(delay3 > delay2, "delays should increase");
});

test("authMessage maps common auth errors to friendly messages", () => {
  assert.match(authMessage({ code: "auth/invalid-credential" }), /email|password|correct/i);
  assert.match(authMessage({ code: "auth/wrong-password" }), /email|password|correct/i);
  assert.match(authMessage({ code: "auth/invalid-email" }), /valid.*email/i);
  assert.match(authMessage({ code: "auth/missing-password" }), /password/i);
  assert.match(authMessage({ code: "auth/weak-password" }), /stronger|8.*characters/i);
  assert.match(authMessage({ code: "auth/email-already-in-use" }), /already.*account/i);
  assert.match(authMessage({ code: "auth/too-many-requests" }), /too many|wait/i);
  assert.match(authMessage({ code: "auth/user-disabled" }), /disabled|support/i);
});

test("authMessage handles unknown auth errors with a generic message", () => {
  const message = authMessage({ code: "auth/unknown-error" });
  assert.match(message, /sign in|check|try again/i);
  assert.doesNotMatch(message, /unknown-error/i, "should not expose error code");
});

test("userMessage never exposes technical details to users", () => {
  const technicalErrors = [
    { code: "permission-denied", message: "Missing admin privileges for collection X" },
    { code: "failed-precondition", message: "Query requires composite index on field Y" },
    { code: "internal", message: "Firestore RPC failed with code 13" },
    { code: "resource-exhausted", message: "Quota exceeded for project Z" },
    { message: "FirebaseError: [code=not-found]: No document exists" },
  ];
  
  for (const error of technicalErrors) {
    const message = userMessage(error);
    assert.doesNotMatch(message, /Firestore|Firebase|RPC|Quota|collection|index|privileges/i, 
      `Message "${message}" should not expose technical details for error: ${JSON.stringify(error)}`);
  }
});
