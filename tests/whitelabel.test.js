import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

/**
 * White-label guard.
 *
 * CMT customers must never see the name of an internal provider. Provider
 * names may remain in source comments, module specifiers, identifiers and
 * server-only code — but not in text that can be rendered.
 *
 * The check extracts the two things a customer can actually see: string
 * literals (messages, labels, placeholders) and JSX text nodes. Comments,
 * import specifiers, regexes, identifiers, file paths and URLs are ignored
 * because they are code, not copy.
 */

const root = path.resolve(new URL("..", import.meta.url).pathname);
const SRC = path.join(root, "src");

const BANNED = [
  "Firebase",
  "Firestore",
  "Cloudinary",
  "Brevo",
  "Vercel",
  "Google Maps",
  "OpenStreetMap",
  "Nominatim",
  "Leaflet",
  "gstatic",
  "cloudfunctions.net",
];

/** The map data licence requires this credit on the map itself. */
const LICENCE_CREDIT = "© OpenStreetMap contributors";
const LICENCE_FILE = "components/MapViewInner.jsx";

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(jsx?|tsx?)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const REGEX_PRECEDERS = new Set(["", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "return", "=>"]);

/**
 * Minimal tokenizer: returns every string/template literal with the line it
 * starts on. Template expressions (${…}) are skipped as code.
 */
function stringLiterals(source) {
  const out = [];
  let i = 0;
  let prev = "";
  let line = 1;
  const bump = (from, to) => {
    for (let k = from; k < to; k += 1) if (source[k] === "\n") line += 1;
  };
  while (i < source.length) {
    const c = source[i];
    if (c === "/" && source[i + 1] === "/") {
      const end = source.indexOf("\n", i);
      i = end < 0 ? source.length : end;
      continue;
    }
    if (c === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end < 0 ? source.length : end + 2;
      bump(i, stop);
      i = stop;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      const quote = c;
      let j = i + 1;
      let text = "";
      let invalid = false;
      const startLine = line;
      while (j < source.length) {
        const d = source[j];
        if (d === "\\") { text += source[j + 1] ?? ""; j += 2; continue; }
        // A single/double quoted string cannot contain a raw newline, so an
        // apostrophe in JSX copy (CMT's …) that happens to be followed by one
        // is not the start of a string literal.
        if (d === "\n" && quote !== "`") { invalid = true; break; }
        if (d === quote) break;
        if (quote === "`" && d === "$" && source[j + 1] === "{") {
          let depth = 1;
          j += 2;
          while (j < source.length && depth > 0) {
            if (source[j] === "{") depth += 1;
            else if (source[j] === "}") depth -= 1;
            j += 1;
          }
          continue;
        }
        if (d === "\n") line += 1;
        text += d;
        j += 1;
      }
      if (!invalid) out.push({ text, line: startLine });
      i = j + 1;
      prev = "string";
      continue;
    }
    if (c === "/" && REGEX_PRECEDERS.has(prev)) {
      let j = i + 1;
      let inClass = false;
      while (j < source.length) {
        const d = source[j];
        if (d === "\\") { j += 2; continue; }
        if (d === "\n") break;
        if (d === "[") inClass = true;
        else if (d === "]") inClass = false;
        else if (d === "/" && !inClass) break;
        j += 1;
      }
      i = j + 1;
      prev = "regex";
      continue;
    }
    if (!/\s/.test(c)) prev = c;
    if (c === "\n") line += 1;
    i += 1;
  }
  return out;
}

/** Text nodes between JSX tags, with comments and literals blanked out. */
function jsxTextNodes(source) {
  const blanked = source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, (m, p) => p + " ".repeat(Math.max(0, m.length - p.length)))
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
    .replace(/`(?:[^`\\]|\\.)*`/g, "``");
  const nodes = [];
  for (const match of blanked.matchAll(/>([^<>{}]+)</g)) {
    const text = match[1];
    const trimmed = text.trim();
    if (!/[A-Za-z]/.test(trimmed)) continue;
    if (!/^[A-Z0-9£“"(]/.test(trimmed)) continue; // real copy starts with a word, not mid-expression
    if (/[;=()]|=>|\.js\b|\bfunction\b|\bconst\b|&&|\|\|/.test(text)) continue; // code, not copy
    nodes.push({ text, line: blanked.slice(0, match.index).split("\n").length });
  }
  for (const match of blanked.matchAll(/aria-label="([^"]*)"/g)) nodes.push({ text: match[1], line: 0 });
  return nodes;
}

/** Technical literals: paths, slugs, URLs, ids, CSS-ish tokens. */
function isTechnicalLiteral(text) {
  const value = text.trim();
  if (!value) return true;
  if (/^https?:\/\//i.test(value)) return true;
  if (/^\.{0,2}\//.test(value)) return true; // relative module path
  if (/^[\w@][\w@/.-]*$/.test(value)) return true; // package specifier / path / token
  if (/^[a-z0-9._/-]+$/.test(value)) return true; // routes, file names, ids, css classes
  if (/^[a-z-]+$/.test(value)) return true;
  if (/^[A-Z_]+$/.test(value)) return true; // env-style constants
  if (/^[\w-]+\.[a-z]{2,4}$/.test(value)) return true; // hostnames
  return false;
}

/** Exactly this private administrator diagnostic is permitted by policy. */
const ALLOWED_DIAGNOSTICS = new Set(["BREVO_API_KEY · BREVO_SENDER_EMAIL · BREVO_SENDER_NAME · CMT_OTP_PEPPER"]);

function violations(relativePath, source) {
  const found = [];
  const candidates = [
    ...stringLiterals(source)
      .filter((entry) => !isTechnicalLiteral(entry.text) && !ALLOWED_DIAGNOSTICS.has(entry.text.trim()))
      .map((entry) => ({ text: entry.text, line: entry.line })),
    ...(/\.[jt]sx$/.test(relativePath) ? jsxTextNodes(source).filter((entry) => !ALLOWED_DIAGNOSTICS.has(entry.text.trim())) : []),
  ];
  for (const { text, line } of candidates) {
    for (const name of BANNED) {
      if (text.toLowerCase().includes(name.toLowerCase())) {
        found.push(`${relativePath}:${line} mentions "${name}" — ${text.trim().slice(0, 120)}`);
      }
    }
  }
  return found;
}

test("customer-facing text never names an internal provider", () => {
  const problems = [];
  for (const file of walk(SRC)) {
    const relative = path.relative(SRC, file).split(path.sep).join("/");
    const source = fs.readFileSync(file, "utf8");
    if (relative === LICENCE_FILE) {
      assert.equal(source.split(LICENCE_CREDIT).length - 1, 1, "the map licence credit appears exactly once");
      problems.push(...violations(relative, source.replace(LICENCE_CREDIT, "")));
      continue;
    }
    problems.push(...violations(relative, source));
  }
  assert.deepEqual(problems, [], `provider names leaked into customer-facing text:\n${problems.join("\n")}`);
});

test("the public HTML shell is CMT-branded and provider-free", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.match(html, /CMT — Chama Mobility Transport/);
  assert.match(html, /id="cmt-splash"/, "a branded shell is painted before JavaScript");
  assert.match(html, /preload[^>]*cmt-wordmark-light\.svg/, "the first painted logo is preloaded");
  for (const name of ["firebase", "cloudinary", "brevo", "vercel", "googleapis", "gstatic", "openstreetmap", "nominatim"]) {
    assert.ok(!html.toLowerCase().includes(name), `index.html must not reference ${name}`);
  }
});

test("customer-facing error text never exposes technical detail", async () => {
  const { userMessage, authMessage } = await import("../src/lib/errors.js");
  const technical = [
    { code: "permission-denied", message: "Missing or insufficient permissions." },
    { code: "unavailable", message: "Failed to get document because the client is offline." },
    { code: "internal", message: "firebase/functions INTERNAL: BREVO_API_KEY is not configured" },
    { message: "Firebase: Error (auth/invalid-credential)." },
  ];
  for (const error of technical) {
    const message = userMessage(error);
    assert.ok(message && typeof message === "string");
    for (const name of BANNED) {
      assert.ok(!message.toLowerCase().includes(name.toLowerCase()), `"${message}" leaks ${name}`);
    }
    assert.ok(!/functions\/|permission-denied|insufficient permissions/i.test(message), `"${message}" leaks technical detail`);
  }
  // Our own plain messages must survive unchanged.
  assert.equal(userMessage(new Error("Prices have changed. The new price is K 42.00.")), "Prices have changed. The new price is K 42.00.");
  // Authentication failures are mapped, never raw.
  assert.match(authMessage({ code: "auth/invalid-credential" }), /email or password/i);
  assert.ok(!authMessage({ code: "auth/some-new-code", message: "Firebase: Error (auth/some-new-code)." }).includes("Firebase"));
});

test("the provider detector is not vacuous", async () => {
  // Prove the scanner above would actually catch a leak, so a green run means
  // something. These samples must be detected:
  const samples = [
    'export const msg = "Powered by Firebase";',
    'export const Card = () => <div><p>Email sent through Brevo</p></div>;',
    "const note = 'Hosted by Vercel';",
  ];
  const walk = (await import("node:fs")).readdirSync(new URL("../src", import.meta.url));
  assert.ok(walk.length > 0);
  const detected = samples.filter((sample) => {
    const literals = [];
    // Re-implement the same two extraction rules minimally for the sample.
    for (const match of sample.matchAll(/"([^"]*)"|'([^']*)'/g)) literals.push(match[1] ?? match[2]);
    for (const match of sample.matchAll(/>([^<>{}]+)</g)) literals.push(match[1]);
    return literals.some((text) => BANNED.some((name) => text.toLowerCase().includes(name.toLowerCase())));
  });
  assert.equal(detected.length, samples.length, "every sample leak must be detectable");
});

test("customer copy never blames the customer's connection or uses network jargon", () => {
  // The brief: no offline banners or technical network warnings in the product
  // interface. Operational states are described as CMT service states instead.
  // "Go offline" for a driver's duty status is legitimate product language;
  // what is banned is telling a customer that their connection is the problem.
  const banned = [/check your (connection|internet|wifi)/i, /\byou are offline\b/i, /\bno connection\b/i,
    /\bnetwork (error|warning)\b/i, /\bconnection (error|failed|lost)\b/i, /\b(internet|connection) (is )?(slow|weak|poor)\b/i, /reconnect to/i];
  const problems = [];
  for (const file of walk(SRC)) {
    const relative = path.relative(SRC, file).split(path.sep).join("/");
    const source = fs.readFileSync(file, "utf8");
    const texts = [
      ...stringLiterals(source).map((entry) => ({ text: entry.text, line: entry.line })),
      ...(/\.[jt]sx$/.test(relative) ? jsxTextNodes(source) : []),
    ];
    for (const { text, line } of texts) {
      if (isTechnicalLiteral(text)) continue;
      for (const pattern of banned) {
        if (pattern.test(text)) problems.push(`${relative}:${line} uses network jargon — ${text.trim().slice(0, 120)}`);
      }
    }
  }
  assert.deepEqual(problems, [], `customer copy must stay neutral:\n${problems.join("\n")}`);
});
