import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_UPLOAD_ATTEMPTS,
  UPLOAD_INTERRUPTED_MESSAGE,
  isRetryableUploadError,
  retryDelayMs,
  retryEncodeSettings,
  runUploadAttempts,
  uploadTimeoutMs,
  waitForOnline,
  xhrUploadOnce,
} from "../src/lib/uploadTransport.js";

// Minimal XHR double driven by a per-attempt behaviour script. `send`
// fires the handlers the transport assigned, on a microtask, like a real
// (very fast) network would.
class FakeXhr {
  constructor(behaviour) {
    this.behaviour = behaviour;
    this.upload = {};
    this.status = 0;
    this.responseText = "";
    this.timeout = 0;
    this.sentForm = null;
    this.aborted = false;
  }

  open(method, url) {
    this.method = method;
    this.url = url;
  }

  send(form) {
    this.sentForm = form;
    const b = this.behaviour;
    if (b.type === "stall") return; // never progresses, never completes
    if (b.type === "success") {
      this.status = 200;
      this.responseText = JSON.stringify(b.body || { secure_url: "https://cdn.example/img.jpg", public_id: "cmt/x" });
      this.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 });
      queueMicrotask(() => this.onload?.());
    } else if (b.type === "status") {
      this.status = b.status;
      this.responseText = JSON.stringify({ error: { message: "provider wording" } });
      queueMicrotask(() => this.onload?.());
    } else if (b.type === "error") {
      queueMicrotask(() => this.onerror?.());
    } else if (b.type === "timeout") {
      queueMicrotask(() => this.ontimeout?.());
    }
  }

  abort() {
    this.aborted = true;
    this.onabort?.();
  }
}

function scriptedXhrs(behaviours) {
  const created = [];
  const factory = () => {
    const xhr = new FakeXhr(behaviours[created.length] || { type: "success" });
    created.push(xhr);
    return xhr;
  };
  return { factory, created };
}

const instantSleep = async () => {};
const noJitter = () => 0;

test("a dropped connection is retried with a fresh form and signature instead of failing the upload", async () => {
  // Regression for "The upload was interrupted. Please try again.": the
  // old uploader made one attempt, so the first network blip surfaced
  // that message immediately. Now a fresh attempt (new FormData, as a
  // fresh signature would accompany it) goes out after backoff.
  const { factory, created } = scriptedXhrs([
    { type: "error" },
    { type: "error" },
    { type: "success" },
  ]);
  const forms = [];
  const progress = [];
  const result = await runUploadAttempts(
    async (attempt) => {
      const form = { attempt, signature: `sig-${attempt}` };
      forms.push(form);
      return xhrUploadOnce("https://api.cloudinary.com/v1_1/cloud/image/upload", form, {
        xhrFactory: factory,
        onProgress: (pct) => progress.push(pct),
      });
    },
    { sleep: instantSleep, random: noJitter },
  );

  assert.equal(result.secure_url, "https://cdn.example/img.jpg");
  assert.equal(created.length, 3, "two network failures, then the successful third attempt");
  assert.deepEqual(forms.map((f) => f.signature), ["sig-1", "sig-2", "sig-3"]);
  assert.equal(new Set(forms).size, 3, "each attempt sends its own FormData object");
  assert.deepEqual(created.map((x) => x.sentForm), forms);
  assert.ok(progress.includes(50), "upload progress is still reported on the successful attempt");
});

test("exhausted network retries still surface the familiar interrupted message", async () => {
  const { factory, created } = scriptedXhrs(
    Array.from({ length: MAX_UPLOAD_ATTEMPTS }, () => ({ type: "error" })),
  );
  await assert.rejects(
    runUploadAttempts(() => xhrUploadOnce("https://upload.example/", {}, { xhrFactory: factory }),
      { sleep: instantSleep, random: noJitter }),
    (error) => {
      assert.equal(error.message, UPLOAD_INTERRUPTED_MESSAGE);
      assert.equal(error.kind, "network");
      return true;
    },
  );
  assert.equal(created.length, MAX_UPLOAD_ATTEMPTS, "attempts are bounded");
});

test("an explicit refusal is never retried, and keeps its specific message", async () => {
  const { factory, created } = scriptedXhrs([{ type: "status", status: 403 }]);
  await assert.rejects(
    runUploadAttempts(() => xhrUploadOnce("https://upload.example/", {}, { xhrFactory: factory }),
      { sleep: instantSleep, random: noJitter }),
    /not authorised/,
  );
  assert.equal(created.length, 1, "401/403 must fail fast, not burn metered data on retries");

  const badRequest = scriptedXhrs([{ type: "status", status: 400 }]);
  await assert.rejects(
    runUploadAttempts(() => xhrUploadOnce("https://upload.example/", {}, { xhrFactory: badRequest.factory }),
      { sleep: instantSleep, random: noJitter }),
    /could not be uploaded/,
  );
  assert.equal(badRequest.created.length, 1);
});

test("transient provider failures (5xx) are retried", async () => {
  const { factory, created } = scriptedXhrs([
    { type: "status", status: 500 },
    { type: "status", status: 429 },
    { type: "success" },
  ]);
  const result = await runUploadAttempts(
    () => xhrUploadOnce("https://upload.example/", {}, { xhrFactory: factory }),
    { sleep: instantSleep, random: noJitter },
  );
  assert.equal(result.public_id, "cmt/x");
  assert.equal(created.length, 3);
});

test("a stalled upload is aborted and retried rather than hanging forever", async () => {
  const { factory, created } = scriptedXhrs([{ type: "stall" }, { type: "success" }]);
  const result = await runUploadAttempts(
    () => xhrUploadOnce("https://upload.example/", {}, { xhrFactory: factory, stallTimeoutMs: 20 }),
    { sleep: instantSleep, random: noJitter },
  );
  assert.equal(result.secure_url, "https://cdn.example/img.jpg");
  assert.equal(created[0].aborted, true, "the stalled attempt is aborted");
  assert.equal(created.length, 2);
});

test("xhr timeout is a retryable failure, not a hang", async () => {
  const { factory, created } = scriptedXhrs([{ type: "timeout" }, { type: "success" }]);
  const result = await runUploadAttempts(
    () => xhrUploadOnce("https://upload.example/", {}, { xhrFactory: factory, timeoutMs: 1234 }),
    { sleep: instantSleep, random: noJitter },
  );
  assert.equal(result.secure_url, "https://cdn.example/img.jpg");
  assert.equal(created[0].timeout, 1234, "the overall per-attempt timeout is applied to the XHR");
  assert.equal(created.length, 2);
});

test("retry classification: network/timeout/stall and 408/429/5xx retry, refusals do not", () => {
  for (const error of [
    { kind: "network" },
    { kind: "timeout", retryable: true },
    { kind: "stall", retryable: true },
    { status: 408 },
    { status: 429 },
    { status: 503 },
    { retryable: true }, // signer unreachable (cloudinary.js tags fetch failures)
  ]) {
    assert.equal(isRetryableUploadError(error), true, JSON.stringify(error));
  }
  for (const error of [
    { kind: "rejected", status: 400, retryable: false },
    { status: 401 },
    { status: 403 },
    { status: 404 },
    new Error("Only image files are allowed"),
    null,
    "nope",
  ]) {
    assert.equal(isRetryableUploadError(error), false, JSON.stringify(error));
  }
});

test("backoff doubles with a cap, and an offline retry waits for connectivity", async () => {
  assert.deepEqual(
    [1, 2, 3, 4, 5].map((attempt) => retryDelayMs(attempt, { random: noJitter })),
    [1200, 2400, 4800, 9600, 12_000],
  );

  let online = false;
  const listeners = {};
  const target = {
    addEventListener: (name, fn) => { listeners[name] = fn; },
    removeEventListener: (name) => { delete listeners[name]; },
  };
  const waiting = waitForOnline({
    timeoutMs: 5_000,
    checkOnline: () => online,
    target,
  });
  online = true;
  listeners.online();
  assert.equal(await waiting, true, "resolves when the browser reports connectivity again");
  assert.equal(listeners.online, undefined, "the online listener is cleaned up");

  const timedOut = await waitForOnline({ timeoutMs: 10, checkOnline: () => false, target });
  assert.equal(timedOut, false, "and gives up (bounded) if connectivity never returns");
});

test("beforeRetry runs between attempts (offline wait) and backoff sleep is honoured", async () => {
  const events = [];
  const { factory } = scriptedXhrs([{ type: "error" }, { type: "success" }]);
  await runUploadAttempts(
    () => xhrUploadOnce("https://upload.example/", {}, { xhrFactory: factory }),
    {
      random: noJitter,
      sleep: async (ms) => { events.push(`sleep:${ms}`); },
      onRetry: ({ attempt, nextAttempt, delayMs }) => events.push(`retry:${attempt}->${nextAttempt}:${delayMs}`),
      beforeRetry: async ({ attempt }) => { events.push(`beforeRetry:${attempt}`); },
    },
  );
  assert.deepEqual(events, ["retry:1->2:1200", "beforeRetry:1", "sleep:1200"]);
});

test("per-attempt timeout scales with payload but is floored and capped", () => {
  assert.equal(uploadTimeoutMs(0), 120_000);
  assert.equal(uploadTimeoutMs(100 * 1024), 120_000, "small files get the 2-minute floor: slow links still finish");
  // 2 MB at the assumed worst-case 8 KB/s sustained throughput:
  assert.equal(uploadTimeoutMs(2 * 1024 * 1024), 256_000);
  assert.equal(uploadTimeoutMs(100 * 1024 * 1024), 600_000, "huge payloads are capped at 10 minutes");
});

test("retries re-encode smaller while attempt 1 keeps today's settings", () => {
  assert.deepEqual(retryEncodeSettings(1, false), { maxEdge: 1600, quality: 0.82 });
  assert.deepEqual(retryEncodeSettings(1, true), { maxEdge: 1200, quality: 0.72 });
  assert.deepEqual(retryEncodeSettings(2, false), { maxEdge: 1200, quality: 0.72 });
  assert.deepEqual(retryEncodeSettings(3, true), { maxEdge: 800, quality: 0.55 });
  // Floors keep verification documents readable even on the last retry:
  assert.deepEqual(retryEncodeSettings(9, false), { maxEdge: 800, quality: 0.55 });
});

test("cloudinary.js drives uploads through the retrying transport with a fresh signature per attempt", async () => {
  const fs = await import("node:fs");
  const source = fs.readFileSync(new URL("../src/lib/cloudinary.js", import.meta.url), "utf8");
  assert.match(source, /from "\.\/uploadTransport\.js"/);
  assert.match(source, /runUploadAttempts\(attemptUpload/);
  assert.match(source, /requestUploadSignature\(/, "signature is requested inside the attempt…");
  assert.equal(
    source.match(/requestUploadSignature\(/g).length >= 2,
    true,
    "…so rethrows/fallbacks aside, it is not a one-shot call outside the loop",
  );
  assert.match(source, /new FormData\(\)/, "FormData is rebuilt per attempt");
  assert.doesNotMatch(source, /xhr\.onerror = \(\) => reject\(new Error\("The upload was interrupted/);
});
