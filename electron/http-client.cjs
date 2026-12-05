"use strict";

const { createTransportAdmission } = require("./transport-admission.cjs");
const transport = createTransportAdmission();
const { fetchNative, requiresNativeTransport } = require('./native-http.cjs');
// 单测（qa/test-env.cjs）把传输固定为 fetch，让用例的 fetch 替身在任何 Node/undici 版本上都生效；
// 生产环境不设此变量，仍按 undici 版本决定是否走原生传输（CVE 规避）。原生传输由 native-http.test 单独覆盖。
const nativeTransportRequired = process.env.ASTOCK_HTTP_TRANSPORT === "fetch" ? false : requiresNativeTransport();

function abortReason(signal) {
  return signal.reason ?? new DOMException("Request cancelled", "AbortError");
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortReason(signal);
}

function sleep(ms, signal) {
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const finish = () => { signal?.removeEventListener("abort", abort); resolve(); };
    const timer = setTimeout(finish, ms);
    const abort = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); reject(abortReason(signal)); };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

/**
 * 读取出错响应正文的前 limit 字节（文本），然后放弃剩余部分。
 * 报错正文只是辅助信息，不能拖住请求：对端发完响应头就卡住时最多等 waitMs，
 * 读到多少算多少，任何读取错误都只是少拿一点正文，不改变原本的 HTTP 错误。
 */
async function readErrorBodyText(response, limit, waitMs = 2_000, signal = null) {
  if (signal?.aborted || !response?.body || typeof response.body.getReader !== "function") return "";
  let reader;
  try { reader = response.body.getReader(); } catch { return ""; }
  const chunks = [];
  let total = 0;
  const cancelReader = () => { Promise.resolve().then(() => reader.cancel()).catch(() => {}); };
  const timer = setTimeout(cancelReader, waitMs);
  timer.unref?.();
  if (signal) signal.addEventListener("abort", cancelReader, { once: true });
  try {
    while (total < limit && !signal?.aborted) {
      const item = await reader.read();
      if (item.done) break;
      const bytes = item.value instanceof Uint8Array ? item.value : Buffer.from(item.value ?? []);
      const chunk = bytes.byteLength > limit - total ? bytes.subarray(0, limit - total) : bytes;
      chunks.push(chunk);
      total += chunk.byteLength;
    }
  } catch { /* 读到多少算多少 */ } finally {
    clearTimeout(timer);
    if (signal) { try { signal.removeEventListener("abort", cancelReader); } catch { /* ignore */ } }
    try { await reader.cancel(); } catch { /* 已结束 */ }
    try { reader.releaseLock(); } catch { /* 已释放 */ }
  }
  return Buffer.concat(chunks).toString("utf8");
}

function retryAfterMilliseconds(response, maximumMs = 30_000) {
  const value = response?.headers?.get?.("retry-after");
  if (!value) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.min(maximumMs, Math.max(0, seconds * 1000));
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp)
    ? Math.min(maximumMs, Math.max(0, timestamp - Date.now()))
    : 0;
}

const DEFAULT_MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

function responseTooLargeError(limit) {
  const error = new Error(`响应体超过 ${limit} 字节上限`);
  error.code = "RESPONSE_TOO_LARGE";
  return error;
}

function declaredLength(response) {
  const value = Number(response?.headers?.get?.("content-length"));
  return Number.isFinite(value) && value >= 0 ? value : null;
}

async function readBoundedBytes(response, limit) {
  if (!response?.body || typeof response.body.getReader !== "function") {
    if (typeof response?.arrayBuffer === "function") {
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.byteLength > limit) throw responseTooLargeError(limit);
      return bytes;
    }
    return null;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      total += item.value.byteLength;
      if (total > limit) {
        const error = responseTooLargeError(limit);
        await reader.cancel(error).catch(() => {});
        throw error;
      }
      chunks.push(item.value);
    }
  } finally {
    try { reader.releaseLock(); } catch { /* already released */ }
  }
  return chunks.length === 1 && Buffer.isBuffer(chunks[0]) ? chunks[0] : Buffer.concat(chunks);
}

/**
 * Read a response that was obtained outside runWithPolicy (for example through an
 * injected fetch) under the same byte ceiling: reject on content-length first, then
 * on the streamed total. Returns the raw bytes.
 */
async function readResponseBytesWithinLimit(response, limit = DEFAULT_MAX_RESPONSE_BYTES) {
  const ceiling = Math.max(1, Number(limit) || DEFAULT_MAX_RESPONSE_BYTES);
  const length = declaredLength(response);
  if (length !== null && length > ceiling) {
    try { await response?.body?.cancel?.(); } catch { /* keep the size error */ }
    throw responseTooLargeError(ceiling);
  }
  const bytes = await readBoundedBytes(response, ceiling);
  if (!bytes) return Buffer.alloc(0);
  if (bytes.byteLength > ceiling) throw responseTooLargeError(ceiling);
  return bytes;
}

const NON_RETRYABLE_CODES = new Set([
  "ERR_INVALID_URL",
  "UND_ERR_INVALID_ARG",
  "UND_ERR_INVALID_RETURN_VALUE",
  "UND_ERR_NOT_SUPPORTED",
  "QUEUE_FULL",
  "QUEUE_TIMEOUT",
  "RESPONSE_TOO_LARGE",
  "INVALID_CONTENT_ENCODING",
  "PUBLIC_IP_REQUIRED"
]);

function isRetryableRequestError(error) {
  if (error instanceof TypeError || error?.name === "TypeError") {
    // WHATWG fetch / undici 底层网络传输故障统一包成 TypeError("fetch failed", { cause })，
    // 只有带非参数/非语法 cause 的传输错误才允许重试；纯参数或策略 TypeError 仍不重试。
    const cause = error?.cause;
    if (
      error?.message === "fetch failed"
      && cause
      && typeof cause === "object"
      && !(cause instanceof SyntaxError)
      && cause.name !== "SyntaxError"
      && !(cause instanceof TypeError)
      && cause.name !== "TypeError"
      && !NON_RETRYABLE_CODES.has(cause.code)
    ) {
      return true;
    }
    return false;
  }
  if (error instanceof SyntaxError || error?.name === "SyntaxError" || NON_RETRYABLE_CODES.has(error?.code)) return false;
  const status = Number(error?.status || 0);
  return !status || status === 408 || status === 425 || status === 429 || status >= 500;
}

async function scheduleOrigin(url, minimumGapMs = 0, signal) {
  throwIfAborted(signal);
  if (!(minimumGapMs > 0)) return;
  const release = await transport.acquire(url, { minimumGapMs, signal });
  release();
}

async function runWithTransportSlot(task, { url, minimumGapMs = 0, signal, queueTimeoutMs = 30000 } = {}) {
  const release = await transport.acquire(url, { minimumGapMs, signal, queueTimeoutMs });
  try {
    throwIfAborted(signal);
    const value = await task();
    throwIfAborted(signal);
    return value;
  } finally {
    release();
  }
}

function getHttpDiagnostics() {
  // R-05：requiresNativeTransport 按内嵌 undici 版本判断 GHSA-xjj6-f33q-929c 规避区间。
  // Electron 升级会换 undici，把"运行时版本 + 是否走原生"放进诊断，方便升级后复核而不是静默偏离。
  return { ...transport.getDiagnostics(), transportMode: { undici: process.versions.undici || null, native: nativeTransportRequired } };
}

// Keep a raw response's lease and request timer attached to the actual source
// stream. Native Response methods and clone/tee consume this same bounded source.
function responseWithOwnedBody(response, signal, finish, limit = DEFAULT_MAX_RESPONSE_BYTES) {
  if (!response.body || typeof response.body.getReader !== "function") {
    finish();
    return response;
  }
  const reader = response.body.getReader();
  let controller;
  let closed = false;
  let cancellation;
  let received = 0;
  const complete = () => {
    signal.removeEventListener("abort", abort);
    try { reader.releaseLock(); } catch { /* a pending read may still hold it */ }
    finish();
  };
  const cancel = (reason, errorStream) => {
    if (cancellation) return cancellation;
    if (closed) return Promise.resolve();
    closed = true;
    if (errorStream) controller.error(reason);
    cancellation = Promise.resolve().then(() => reader.cancel(reason)).finally(complete);
    return cancellation;
  };
  const abort = () => { void cancel(abortReason(signal), true).catch(() => {}); };
  const stream = new ReadableStream({
    start(value) {
      controller = value;
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    },
    async pull(value) {
      try {
        const item = await reader.read();
        if (closed) return;
        if (item.done) {
          closed = true;
          value.close();
          complete();
        } else {
          received += item.value.byteLength;
          if (received > limit) {
            await cancel(responseTooLargeError(limit), true).catch(() => {});
            return;
          }
          value.enqueue(item.value);
        }
      } catch (error) {
        if (closed) return;
        closed = true;
        value.error(error);
        complete();
      }
    },
    cancel(reason) { return cancel(reason, false); }
  });
  function preserveMetadata(value) {
    for (const key of ["url", "redirected", "type"]) {
      Object.defineProperty(value, key, { value: response[key], configurable: true });
    }
    const clone = value.clone.bind(value);
    Object.defineProperty(value, "clone", { value: () => preserveMetadata(clone()), configurable: true });
    return value;
  }
  return preserveMetadata(new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers }));
}

async function runWithPolicy(url, options = {}, policy = {}, consume = null) {
  const timeoutMs = Math.max(1000, Number(policy.timeoutMs) || 12000);
  const retries = Math.max(0, Math.min(4, Number(policy.retries) || 0));
  const minimumGapMs = Math.max(0, Number(policy.minimumGapMs) || 0);
  const maxResponseBytes = Math.max(1, Number(policy.maxResponseBytes) || DEFAULT_MAX_RESPONSE_BYTES);
  const callerSignal = options.signal;
  let lastError;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    // Queue cancellation/deadline is independent of the physical request timer.
    // Acquisition failures never enter the retry loop or consume a network slot.
    const release = await transport.acquire(url, {
      minimumGapMs, signal: callerSignal, queueTimeoutMs: policy.queueTimeoutMs
    });
    const controller = new AbortController();
    // 超时要带明确原因：否则表现为无原因的 AbortError，会被 IPC 当成“用户取消”静默吞掉、也不提示重试。
    const timer = setTimeout(() => controller.abort(Object.assign(new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒）`), { name: "TimeoutError", code: "ETIMEDOUT" })), timeoutMs);
    const signal = callerSignal ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal;
    let response;
    let rawOwned = false;
    let retryDelay = 0;
    const finish = () => { clearTimeout(timer); release(); };
    try {
      throwIfAborted(signal);
      const headers = new Headers({ "Cache-Control": "no-cache", Pragma: "no-cache" });
      new Headers(policy.headers || {}).forEach((value, name) => headers.set(name, value));
      new Headers(options.headers || {}).forEach((value, name) => headers.set(name, value));
      const requestOptions = {
        ...options,
        signal,
        headers: Object.fromEntries(headers)
      };
      response = (nativeTransportRequired || requestOptions.publicOnly === true)
        ? await fetchNative(url, requestOptions, maxResponseBytes)
        : await fetch(url, requestOptions);
      throwIfAborted(signal);
      if (response.ok) {
        const length = declaredLength(response);
        if (length !== null && length > maxResponseBytes) throw responseTooLargeError(maxResponseBytes);
        if (!consume) {
          const value = responseWithOwnedBody(response, signal, finish, maxResponseBytes);
          rawOwned = true;
          return value;
        }
        const value = await consume(response, maxResponseBytes);
        throwIfAborted(signal);
        return value;
      }
      const error = new Error(`HTTP ${response.status}`);
      error.status = response.status;
      if (policy.captureErrorBody === true) {
        // 调用方要按报错正文区分原因（AI 接口的 400 可能是参数不支持，也可能是额度、内容审核）：
        // 只读前 16KB、最多等 2 秒（errorBodyWaitMs 可调），读不到不影响状态码。
        error.retryAfterMs = retryAfterMilliseconds(response, 120_000);
        const waitMs = Math.max(50, Math.min(10_000, Number(policy.errorBodyWaitMs) || 2_000));
        error.bodyText = await readErrorBodyText(response, 16 * 1024, waitMs, signal).catch(() => "");
      }
      throw error;
    } catch (error) {
      // Failed and cancelled attempts have no body owner. Wait for cleanup
      // before freeing the physical slot, including before any retry backoff.
      try { await response?.body?.cancel(); } catch { /* preserve original error */ }
      throwIfAborted(callerSignal);
      lastError = error;
      if (attempt >= retries || !isRetryableRequestError(error)) break;
      const serverDelay = retryAfterMilliseconds(response);
      const exponentialDelay = Math.min(5000, 300 * (2 ** attempt));
      const jitter = Math.floor(Math.random() * 120);
      retryDelay = Math.max(serverDelay, exponentialDelay + jitter);
    } finally {
      if (!rawOwned) finish();
    }
    await sleep(retryDelay, callerSignal);
  }
  throw lastError;
}

async function fetchWithPolicy(url, options = {}, policy = {}) {
  return runWithPolicy(url, options, policy);
}

async function fetchJsonWithPolicy(url, options = {}, policy = {}) {
  const { headers: policyHeaders = {}, ...restPolicy } = policy;
  const headers = new Headers({ Accept: "application/json, text/plain, */*" });
  new Headers(policyHeaders).forEach((value, name) => headers.set(name, value));
  return runWithPolicy(url, options, { ...restPolicy, headers }, async (response, limit) => {
    if (!response?.body || typeof response.body.getReader !== "function") {
      return response.json();
    }
    const bytes = await readBoundedBytes(response, limit);
    return JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
  });
}

async function fetchArrayBufferWithPolicy(url, options = {}, policy = {}) {
  return runWithPolicy(url, options, policy, async (response, limit) => {
    if (!response?.body || typeof response.body.getReader !== "function") {
      return response.arrayBuffer();
    }
    const bytes = await readBoundedBytes(response, limit);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  });
}

module.exports = {
  fetchWithPolicy,
  fetchJsonWithPolicy,
  fetchArrayBufferWithPolicy,
  readResponseBytesWithinLimit,
  DEFAULT_MAX_RESPONSE_BYTES,
  isRetryableRequestError,
  retryAfterMilliseconds,
  scheduleOrigin,
  runWithTransportSlot,
  getHttpDiagnostics
};
