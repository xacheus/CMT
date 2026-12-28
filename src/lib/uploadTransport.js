// Resilient upload transport: bounded retries, stall detection and a
// generous overall timeout around a single XHR POST (used for Cloudinary).
//
// Why this exists: the previous uploader made exactly one attempt and mapped
// every `xhr.onerror` to "The upload was interrupted. Please try again.".
// On the connections CMT actually runs on — metered mobile data, networks
// that switch between Wi-Fi and data, phones that lock mid-upload — a single
// dropped packet or a brief blackout killed the whole upload and the user
// had to resubmit from zero. Cloudinary's plain upload endpoint cannot
// resume a half-sent XHR, so the honest recovery is to restart the upload,
// with a fresh signature (timestamps go stale) and with a smaller re-encoded
// file on later attempts (see retryEncodeSettings, consumed by the caller).
//
// This module has no Firebase/browser imports at module scope so the retry
// and transport logic can be unit-tested under plain Node with a fake XHR.

export const UPLOAD_INTERRUPTED_MESSAGE =
  "The upload was interrupted. Please try again.";
export const UPLOAD_REJECTED_MESSAGE =
  "Your file could not be uploaded. Please try again.";
export const UPLOAD_UNAUTHORISED_MESSAGE =
  "Your upload was not authorised. Sign out, sign in again and retry.";

/** Total attempts per upload (initial try + automatic retries). */
export const MAX_UPLOAD_ATTEMPTS = 4;
/** Abort an attempt that has made no upload progress for this long. */
export const DEFAULT_STALL_TIMEOUT_MS = 45_000;

export class UploadError extends Error {
  constructor(message, { kind = "network", status = 0, retryable = false } = {}) {
    super(message);
    this.name = "UploadError";
    this.kind = kind; // network | timeout | stall | aborted | rejected
    this.status = status;
    this.retryable = retryable;
  }
}

const RETRYABLE_KINDS = new Set(["network", "timeout", "stall", "aborted"]);

/**
 * Whether another attempt could plausibly succeed. Network drops, timeouts
 * and stalls are worth retrying; an explicit refusal (bad signature, wrong
 * folder, unauthorised) is not — repeating it only wastes metered data.
 * HTTP 408/429/5xx are the retryable refusals.
 */
export function isRetryableUploadError(error) {
  if (!error || typeof error !== "object") return false;
  if (typeof error.retryable === "boolean") return error.retryable;
  if (RETRYABLE_KINDS.has(error.kind)) return true;
  const status = Number(error.status) || 0;
  return status === 408 || status === 429 || status >= 500;
}

/**
 * Exponential backoff with jitter for the retry after `attempt` (1-based)
 * fails: 1.2s, 2.4s, 4.8s… capped, plus up to 40% random. `random` is
 * injectable for deterministic tests.
 */
export function retryDelayMs(attempt, { baseMs = 1200, maxMs = 12_000, random = Math.random } = {}) {
  const exponential = baseMs * Math.pow(2, Math.max(0, attempt - 1));
  const capped = Math.min(maxMs, exponential);
  return Math.round(capped + random() * capped * 0.4);
}

/**
 * Overall per-attempt timeout, scaled to the payload so a slow-but-alive
 * connection is never cut off mid-transfer: assume a worst-case sustained
 * throughput of 8 KB/s, with a 2-minute floor and a 10-minute cap. Dead
 * connections are still caught much sooner by the stall detector.
 */
export function uploadTimeoutMs(
  fileSizeBytes,
  { minMs = 120_000, maxMs = 600_000, minThroughputBytesPerSecond = 8 * 1024 } = {},
) {
  const size = Number(fileSizeBytes) || 0;
  if (size <= 0) return minMs;
  const scaled = Math.ceil(size / minThroughputBytesPerSecond) * 1000;
  return Math.min(maxMs, Math.max(minMs, scaled));
}

/**
 * Re-encode settings for an upload attempt. Attempt 1 matches the long
 * standing behaviour (1600px edge at 0.82, or 1200px at 0.72 on low-data
 * connections). Each retry shrinks the image further — a smaller payload
 * is far more likely to survive a flaky link than re-sending the same
 * bytes into the same blackout — floored so documents stay readable.
 */
export function retryEncodeSettings(attempt, lowData) {
  const retries = Math.max(0, Math.floor(Number(attempt) || 1) - 1);
  const baseEdge = lowData ? 1200 : 1600;
  const baseQuality = lowData ? 0.72 : 0.82;
  return {
    maxEdge: Math.max(800, Math.round(baseEdge * Math.pow(0.75, retries))),
    quality: Math.max(0.55, Math.round((baseQuality - 0.1 * retries) * 100) / 100),
  };
}

/**
 * Wait until the browser reports connectivity again (or `timeoutMs`
 * passes). Used before a retry so a phone that lost signal mid-upload
 * resumes by itself when the signal — or Wi-Fi — comes back, instead of
 * failing the upload. Resolves false on timeout/non-browser environments;
 * callers proceed with the attempt either way (the online flag is a hint,
 * not proof).
 */
export function waitForOnline({ timeoutMs = 60_000, checkOnline, target } = {}) {
  const eventTarget =
    target ||
    (typeof globalThis.addEventListener === "function" ? globalThis : null);
  const onlineNow = () => {
    try { return typeof checkOnline === "function" ? Boolean(checkOnline()) : true; }
    catch { return true; }
  };
  if (onlineNow()) return Promise.resolve(true);
  if (!eventTarget) return Promise.resolve(false);
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { eventTarget.removeEventListener?.("online", onOnline); } catch { /* noop */ }
      resolve(value);
    };
    const onOnline = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    try { eventTarget.addEventListener?.("online", onOnline); }
    catch { finish(false); }
  });
}

/**
 * One upload attempt: POST `form` to `url` via XHR (for progress events).
 * Rejects with an UploadError describing the failure kind:
 *  - `network`  — xhr.onerror (connection dropped / reset / CORS): retryable
 *  - `timeout`  — xhr.ontimeout (overall deadline passed): retryable
 *  - `stall`    — no upload progress for `stallTimeoutMs`: retryable
 *  - `aborted`  — xhr.onabort not caused by the stall detector: retryable
 *  - `rejected` — HTTP response; retryable only for 408/429/5xx
 */
export function xhrUploadOnce(url, form, {
  onProgress,
  stallTimeoutMs = DEFAULT_STALL_TIMEOUT_MS,
  timeoutMs = 0,
  xhrFactory,
  messages = {},
} = {}) {
  const interrupted = messages.interrupted || UPLOAD_INTERRUPTED_MESSAGE;
  const rejected = messages.rejected || UPLOAD_REJECTED_MESSAGE;
  const unauthorised = messages.unauthorised || UPLOAD_UNAUTHORISED_MESSAGE;
  const createXhr = xhrFactory || (() => new XMLHttpRequest());

  return new Promise((resolve, reject) => {
    const xhr = createXhr();
    let settled = false;
    let stallTimer = null;
    let stallTriggered = false;
    let lastLoaded = -1;

    const clearStall = () => { if (stallTimer !== null) clearTimeout(stallTimer); stallTimer = null; };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      clearStall();
      reject(error);
    };
    const armStallTimer = () => {
      clearStall();
      if (!(stallTimeoutMs > 0)) return;
      stallTimer = setTimeout(() => {
        stallTriggered = true;
        try { xhr.abort(); } catch { /* already gone */ }
        fail(new UploadError(interrupted, { kind: "stall", retryable: true }));
      }, stallTimeoutMs);
    };

    xhr.open("POST", url);
    if (timeoutMs > 0) { try { xhr.timeout = timeoutMs; } catch { /* stubborn XHR */ } }

    xhr.upload.onprogress = (event) => {
      if (event?.lengthComputable && onProgress) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
      // Any forward movement counts as alive; repeated events with the
      // same byte count (some browsers throttle) must not reset the timer.
      if (!event || event.loaded > lastLoaded) {
        lastLoaded = event?.loaded ?? lastLoaded;
        armStallTimer();
      }
    };

    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* non-JSON error page */ }
      if (xhr.status >= 200 && xhr.status < 300 && data) {
        if (settled) return;
        settled = true;
        clearStall();
        resolve(data);
        return;
      }
      const status = Number(xhr.status) || 0;
      const error = new UploadError(
        status === 401 || status === 403 ? unauthorised : rejected,
        {
          kind: "rejected",
          status,
          retryable: status === 408 || status === 429 || status >= 500,
        },
      );
      // For support logs only — callers must not render this to customers.
      error.response = data;
      fail(error);
    };
    xhr.onerror = () => fail(new UploadError(interrupted, { kind: "network", retryable: true }));
    xhr.ontimeout = () => fail(new UploadError(interrupted, { kind: "timeout", retryable: true }));
    xhr.onabort = () => {
      // Our own stall abort has already settled the promise as `stall`.
      if (stallTriggered) return;
      fail(new UploadError(interrupted, { kind: "aborted", retryable: true }));
    };

    armStallTimer();
    xhr.send(form);
  });
}

const defaultSleep = (ms) => new Promise((resolveSleep) => { setTimeout(resolveSleep, ms); });

/**
 * Run `attemptFn(attemptNumber)` until it succeeds, retrying retryable
 * failures with backoff. The attempt function is re-invoked from scratch
 * each time — callers build a fresh FormData (and fresh upload signature)
 * inside it, never resending a consumed one. `beforeRetry` runs before
 * the backoff sleep (e.g. waiting for connectivity); `onRetry` observes
 * each scheduled retry for logging.
 */
export async function runUploadAttempts(attemptFn, {
  maxAttempts = MAX_UPLOAD_ATTEMPTS,
  baseDelayMs = 1200,
  maxDelayMs = 12_000,
  random = Math.random,
  sleep = defaultSleep,
  isRetryable = isRetryableUploadError,
  onRetry,
  beforeRetry,
} = {}) {
  const attemptsAllowed = Math.max(1, Math.floor(Number(maxAttempts) || 1));
  let attempt = 1;
  for (;;) {
    try {
      return await attemptFn(attempt);
    } catch (error) {
      if (attempt >= attemptsAllowed || !isRetryable(error)) throw error;
      const delayMs = retryDelayMs(attempt, { baseMs: baseDelayMs, maxMs: maxDelayMs, random });
      try { onRetry?.({ attempt, nextAttempt: attempt + 1, error, delayMs }); }
      catch { /* logging must never break the retry loop */ }
      if (beforeRetry) await beforeRetry({ attempt, error });
      if (delayMs > 0) await sleep(delayMs);
      attempt += 1;
    }
  }
}
