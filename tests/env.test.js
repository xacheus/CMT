import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const root = path.resolve(new URL("..", import.meta.url).pathname);

test("public configuration resolves with safe defaults", async () => {
  const env = await import("../src/lib/env.js");
  for (const key of ["apiKey", "authDomain", "projectId", "messagingSenderId", "appId"]) {
    assert.ok(env.firebaseConfig[key], `${key} must resolve (variable or documented fallback)`);
  }
  assert.equal(typeof env.ROUTING_ENDPOINT, "string");
  assert.equal(typeof env.FCM_VAPID_KEY, "string");
  const status = env.publicConfigStatus();
  assert.deepEqual(Object.keys(status).sort(), ["contact", "push", "routing"]);
  for (const value of Object.values(status)) assert.equal(typeof value, "boolean");
});

test("environment audit finds no naming or documentation problems", () => {
  const output = execFileSync(process.execPath, ["scripts/check-env.mjs", "--json"], { cwd: root, encoding: "utf8" });
  const report = JSON.parse(output);
  assert.deepEqual(report.problems, [], report.problems.join("\n"));
  // Public and server-side variables must never be mixed up.
  for (const name of report.publicVariables) assert.match(name, /^VITE_/);
  for (const name of report.serverVariables) assert.ok(!name.startsWith("VITE_"), `${name} must stay server-only`);
  // The public list must match what the deployment needs.
  for (const required of [
    "VITE_FIREBASE_API_KEY",
    "VITE_FIREBASE_AUTH_DOMAIN",
    "VITE_FIREBASE_PROJECT_ID",
    "VITE_FIREBASE_APP_ID",
    "VITE_CLOUDINARY_CLOUD_NAME",
    "VITE_CLOUDINARY_SIGN_ENDPOINT",
    "VITE_ROUTING_ENDPOINT",
    "VITE_FCM_VAPID_KEY",
  ]) {
    assert.ok(report.publicVariables.includes(required), `${required} is not read by the app`);
  }
});

test("server secrets are never published in the browser bundle", () => {
  const env = fs.readFileSync(path.join(root, "src/lib/env.js"), "utf8");
  for (const secret of ["BREVO_API_KEY", "CMT_OTP_PEPPER", "CLOUDINARY_API_SECRET", "CLOUDINARY_API_KEY"]) {
    assert.ok(!env.includes(secret), `${secret} must not be referenced by public configuration`);
  }
  const viteEnv = fs.readFileSync(path.join(root, ".env.example"), "utf8");
  for (const secret of ["VITE_BREVO_API_KEY", "VITE_CMT_OTP_PEPPER", "VITE_CLOUDINARY_API_SECRET"]) {
    assert.ok(!viteEnv.includes(`${secret}=`), `${secret} must never be set on a public prefix`);
  }
});
