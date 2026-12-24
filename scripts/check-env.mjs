#!/usr/bin/env node
/**
 * CMT environment audit.
 *
 * Verifies, statically and without ever printing a value, that:
 *   1. every environment variable the source reads is documented;
 *   2. every documented VITE_ variable is actually read somewhere;
 *   3. no server-only secret is read through a VITE_ (public) name, which
 *      would publish it inside the browser bundle;
 *   4. optionally (--check-present) reports which of the variables are
 *      present in the current process environment — presence only.
 *
 * Usage:
 *   node scripts/check-env.mjs                 # static audit
 *   node scripts/check-env.mjs --check-present # + presence check of this shell
 *   node scripts/check-env.mjs --json          # machine-readable summary
 *
 * Exit code 1 means the configuration is inconsistent with the source.
 */
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(new URL("..", import.meta.url).pathname);
const args = new Set(process.argv.slice(2));
const checkPresent = args.has("--check-present");
const json = args.has("--json");

const SKIP_DIRS = new Set(["node_modules", "dist", ".git", ".vercel", "coverage"]);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const files = [
  ...walk(path.join(root, "src")),
  ...walk(path.join(root, "api")),
  ...walk(path.join(root, "functions")),
  ...walk(path.join(root, "scripts")),
].filter((file) => /\.(js|jsx|mjs|cjs|ts|tsx)$/.test(file));

const read = (name) => (fs.existsSync(path.join(root, name)) ? fs.readFileSync(path.join(root, name), "utf8") : "");

const publicVars = new Set();
const serverVars = new Set();
for (const file of files) {
  const source = fs.readFileSync(file, "utf8");
  // Every VITE_ token in the frontend is public and is inlined at build time,
  // whether it is read as import.meta.env.X or via a passed-in env object.
  if (/[\\/]src[\\/]/.test(file)) {
    for (const match of source.matchAll(/\bVITE_[A-Z0-9_]+\b/g)) publicVars.add(match[0]);
  }
  for (const match of source.matchAll(/process\.env\.([A-Z0-9_]+)/g)) serverVars.add(match[1]);
  for (const match of source.matchAll(/process\.env\[\s*["']([A-Z0-9_]+)["']\s*\]/g)) serverVars.add(match[1]);
  for (const match of source.matchAll(/define(?:Secret|String|Int)\(\s*["']([A-Z0-9_]+)["']/g)) serverVars.add(match[1]);
  for (const match of source.matchAll(/resolveCloudinaryServerConfig|CLOUDINARY_[A-Z_]+/g)) {
    if (match[0].startsWith("CLOUDINARY_")) serverVars.add(match[0]);
  }
  if (/api\/cloudinary-sign\.js$/.test(file)) ["CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET", "CLOUDINARY_CLOUD_NAME", "CLOUDINARY_URL"].forEach((name) => serverVars.add(name));
}

const documented = new Set([...read(".env.example").matchAll(/([A-Z][A-Z0-9_]{2,})=/g)].map((m) => m[1]));
const exampleText = read(".env.example");

const problems = [];
const notes = [];

// Vite only exposes VITE_* to the browser, so public usage must be prefixed.
for (const name of publicVars) {
  if (!name.startsWith("VITE_")) problems.push(`src reads import.meta.env.${name} — public variables must start with VITE_`);
  if (!documented.has(name)) problems.push(`${name} is read by the app but missing from .env.example`);
}
for (const name of documented) {
  if (name.startsWith("VITE_") && !publicVars.has(name)) notes.push(`${name} is documented but no longer read by the frontend`);
}

// Secrets must never be public.
const SECRET_HINTS = /(SECRET|API_KEY|PEPPER|PASSWORD|TOKEN|PRIVATE)/i;
const KNOWN_PUBLIC = /^VITE_(FIREBASE|CLOUDINARY_CLOUD_NAME|CLOUDINARY_SIGN_ENDPOINT|CLOUDINARY_UPLOAD_PRESET|GOOGLE_MAPS_API_KEY|FCM_VAPID_KEY|CONTACT_)/;
for (const name of publicVars) {
  if (!KNOWN_PUBLIC.test(name) && SECRET_HINTS.test(name)) {
    problems.push(`${name} looks like a secret but is exposed to the browser`);
  }
}

// Server variables: scoped, never VITE_.
for (const name of serverVars) {
  if (name.startsWith("VITE_")) problems.push(`${name} is read on the server but uses the public VITE_ prefix`);
  if (/^(NODE|NPM|PATH|HOME|PWD|LANG|TZ|VERCEL|CI|AWS_|FIREBASE_CONFIG|GCLOUD|K_SERVICE|FUNCTION_|PORT$)/.test(name)) continue;
  if (!documented.has(name) && !exampleText.includes(name) && !/^(NODE_|npm_)/.test(name)) {
    notes.push(`${name} is read on the server but not mentioned in .env.example`);
  }
}
for (const name of ["BREVO_API_KEY", "CMT_OTP_PEPPER", "CLOUDINARY_API_SECRET"]) {
  if (new RegExp(`VITE_${name}`).test(exampleText)) problems.push(`VITE_${name} appears in .env.example — that would publish a secret`);
}

const presence = {};
if (checkPresent) {
  const required = ["VITE_FIREBASE_API_KEY", "VITE_FIREBASE_AUTH_DOMAIN", "VITE_FIREBASE_PROJECT_ID", "VITE_FIREBASE_APP_ID"];
  for (const name of [...publicVars, ...serverVars, ...required].sort()) {
    presence[name] = Boolean(process.env[name]);
  }
  for (const name of required) if (!presence[name]) notes.push(`${name} is not set in this shell (the app ships a working default for the CMT project)`);
}

const summary = {
  publicVariables: [...publicVars].sort(),
  serverVariables: [...serverVars].sort(),
  documentedInExample: [...documented].sort(),
  problems,
  notes,
  presence: checkPresent ? presence : undefined,
};

if (json) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log("CMT environment audit (names only — values are never printed)\n");
  console.log(`Public (browser) variables (${summary.publicVariables.length}):`);
  console.log(`  ${summary.publicVariables.join(", ") || "—"}\n`);
  console.log(`Server / Functions variables (${summary.serverVariables.length}):`);
  console.log(`  ${summary.serverVariables.join(", ") || "—"}\n`);
  if (checkPresent) {
    const missing = Object.entries(presence).filter(([, ok]) => !ok).map(([name]) => name);
    console.log(`Present in this environment: ${Object.values(presence).filter(Boolean).length}/${Object.keys(presence).length}`);
    if (missing.length) console.log(`Not set here: ${missing.join(", ")}`);
    console.log("");
  }
  if (problems.length) {
    console.log(`PROBLEMS (${problems.length}):`);
    problems.forEach((p) => console.log(`  ✗ ${p}`));
  } else {
    console.log("No naming or documentation problems found.");
  }
  if (notes.length) {
    console.log(`\nNotes (${notes.length}):`);
    notes.forEach((n) => console.log(`  · ${n}`));
  }
}

if (problems.length) process.exitCode = 1;
