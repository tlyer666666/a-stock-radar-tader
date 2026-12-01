"use strict";

require('node:test')('malformed JSON responses are not retried as network failures',async()=>{
 const assert=require('node:assert/strict');
 const {fetchJsonWithPolicy}=require('./http-client.cjs');
 const original=global.fetch;let calls=0;
 global.fetch=async()=>{calls++;return new Response('{bad json',{status:200});};
 try {await assert.rejects(fetchJsonWithPolicy('https://syntax-error.test',{},{retries:2}),SyntaxError);assert.equal(calls,1);}
 finally {global.fetch=original;}
});

const assert = require("node:assert/strict");
const test = require("node:test");
const http = require("node:http");
const {
  fetchWithPolicy,
  scheduleOrigin,
  isRetryableRequestError,
  retryAfterMilliseconds
} = require("./http-client.cjs");

test("HTTP client parses Retry-After seconds", () => {
  const response = { headers: { get: () => "2" } };
  assert.equal(retryAfterMilliseconds(response), 2000);
});

test("an already cancelled caller never starts an HTTP request", async (t) => {
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => { calls += 1; return { ok: true }; };
  t.after(() => { global.fetch = originalFetch; });
  const controller = new AbortController();
  const reason = new Error("scan cancelled");
  controller.abort(reason);
  await assert.rejects(fetchWithPolicy("https://cancel-before.test/data", { signal: controller.signal }, { retries: 2 }), error => error === reason);
  assert.equal(calls, 0);
});

test("caller cancellation aborts an active HTTP request without retrying", async (t) => {
  const originalFetch = global.fetch;
  let calls = 0;
  let started;
  const entered = new Promise(resolve => { started = resolve; });
  global.fetch = async (_url, options) => {
    calls += 1;
    started();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve({ ok: true }), 80);
      options.signal.addEventListener("abort", () => { clearTimeout(timer); reject(options.signal.reason); }, { once: true });
    });
  };
  t.after(() => { global.fetch = originalFetch; });
  const controller = new AbortController();
  const reason = new Error("cancel active scan");
  const request = fetchWithPolicy("https://cancel-active.test/data", { signal: controller.signal }, { retries: 3 });
  await entered;
  controller.abort(reason);
  await assert.rejects(request, error => error === reason);
  assert.equal(calls, 1);
});

test("caller cancellation interrupts Retry-After instead of issuing another request", async (t) => {
  const originalFetch = global.fetch;
  let calls = 0;
  let started;
  const entered = new Promise(resolve => { started = resolve; });
  global.fetch = async () => {
    calls += 1; started();
    return { ok: false, status: 429, headers: { get: () => "0.2" } };
  };
  t.after(() => { global.fetch = originalFetch; });
  const controller = new AbortController();
  const request = fetchWithPolicy("https://cancel-retry.test/data", { signal: controller.signal }, { retries: 1 });
  await entered;
  await new Promise(resolve => setImmediate(resolve));
  const reason = new Error("cancel retry");
  controller.abort(reason);
  await assert.rejects(request, error => error === reason);
  assert.equal(calls, 1);
});

test("cancelled origin queue entries finish promptly without blocking the next request", async () => {
  const url = "https://cancel-queue.test/data";
  await scheduleOrigin(url, 120);
  const controller = new AbortController();
  const reason = new Error("cancel queued request");
  const queued = scheduleOrigin(url, 120, controller.signal);
  const rejected = assert.rejects(queued, error => error === reason);
  controller.abort(reason);
  const result = await Promise.race([rejected.then(() => "cancelled"), new Promise(resolve => setTimeout(() => resolve("still waiting"), 60))]);
  assert.equal(result, "cancelled");
  await scheduleOrigin(url, 1);
});

test("HTTP client ignores invalid Retry-After values", () => {
  const response = { headers: { get: () => "not-a-date" } };
  assert.equal(retryAfterMilliseconds(response), 0);
});

test("HTTP client caps remote Retry-After delays", () => {
  const response = { headers: { get: () => "3600" } };
  assert.equal(retryAfterMilliseconds(response), 30_000);
});

test("HTTP client does not retry permanent client errors", async (t) => {
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    return { ok: false, status: 400, headers: { get: () => null } };
  };
  t.after(() => {
    global.fetch = originalFetch;
  });

  await assert.rejects(
    fetchWithPolicy("https://example.test/input", {}, { retries: 3, timeoutMs: 1000 }),
    /HTTP 400/
  );
  assert.equal(calls, 1);
  assert.equal(isRetryableRequestError({ status: 429 }), true);
  assert.equal(isRetryableRequestError({ status: 503 }), true);
});

test("an unsuccessful streaming response releases its socket before returning", async (t) => {
  let streamClosed = false;
  const server = http.createServer((_request, response) => {
    response.writeHead(503, { "Content-Type": "text/plain" });
    response.write("provider unavailable\n");
    const timer = setInterval(() => response.write("still streaming\n"), 20);
    response.on("close", () => { streamClosed = true; clearInterval(timer); });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  await assert.rejects(fetchWithPolicy(`http://127.0.0.1:${server.address().port}/error`, {}, { retries: 0 }), /HTTP 503/);
  const deadline = Date.now() + 500;
  while (!streamClosed && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(streamClosed, true, "failed response must not leave an unread stream and connection active");
});

test("cleanup rejection preserves the original HTTP status and permanent-error policy", async (t) => {
  const originalFetch = global.fetch;
  let cancels = 0;
  let calls = 0;
  global.fetch = async () => ({ ok: false, status: (++calls, 400), body: { cancel: async () => { cancels++; throw new Error("already closed"); } } });
  t.after(() => { global.fetch = originalFetch; });
  await assert.rejects(fetchWithPolicy("https://cleanup.test/", {}, { retries: 2 }), /HTTP 400/);
  assert.equal(calls, 1);
  assert.equal(cancels, 1);
});

test("a successful raw response keeps its body available to the caller", async (t) => {
  const originalFetch = global.fetch;
  const response = new Response("successful payload");
  global.fetch = async () => response;
  t.after(() => { global.fetch = originalFetch; });
  const actual = await fetchWithPolicy("https://success.test/", {}, { retries: 0 });
  assert.ok(actual instanceof Response);
  assert.equal(actual.status, response.status);
  assert.equal(await actual.text(), "successful payload");
});

function oversizedResponse({ chunks, chunkBytes, contentLength } = {}) {
  let sent = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (sent >= chunks) { controller.close(); return; }
      sent += 1;
      controller.enqueue(new Uint8Array(chunkBytes).fill(32));
    }
  });
  const headers = contentLength ? { "content-length": String(contentLength) } : {};
  return { response: new Response(body, { status: 200, headers }), sentChunks: () => sent };
}

test("a declared oversized response is rejected before its body is read and is not retried", async (t) => {
  const { fetchJsonWithPolicy } = require("./http-client.cjs");
  const originalFetch = global.fetch;
  let calls = 0;
  let fixture;
  global.fetch = async () => { calls += 1; fixture = oversizedResponse({ chunks: 4, chunkBytes: 1024, contentLength: 4096 }); return fixture.response; };
  t.after(() => { global.fetch = originalFetch; });
  await assert.rejects(
    fetchJsonWithPolicy("https://size-declared.test/data", {}, { retries: 2, maxResponseBytes: 1024 }),
    error => error.code === "RESPONSE_TOO_LARGE"
  );
  assert.equal(calls, 1);
  assert.equal(fixture.sentChunks() <= 1, true);
});

test("an undeclared oversized JSON body stops streaming once the byte limit is crossed", async (t) => {
  const { fetchJsonWithPolicy } = require("./http-client.cjs");
  const originalFetch = global.fetch;
  let fixture;
  global.fetch = async () => { fixture = oversizedResponse({ chunks: 1000, chunkBytes: 1024 }); return fixture.response; };
  t.after(() => { global.fetch = originalFetch; });
  await assert.rejects(
    fetchJsonWithPolicy("https://size-stream.test/data", {}, { maxResponseBytes: 4096 }),
    error => error.code === "RESPONSE_TOO_LARGE"
  );
  assert.equal(fixture.sentChunks() < 20, true);
});

test("a raw response body is bounded by the same byte limit", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => oversizedResponse({ chunks: 1000, chunkBytes: 1024 }).response;
  t.after(() => { global.fetch = originalFetch; });
  const response = await fetchWithPolicy("https://size-raw.test/data", {}, { maxResponseBytes: 4096 });
  await assert.rejects(response.text(), error => error.code === "RESPONSE_TOO_LARGE");
});

test("responses within the byte limit are delivered unchanged", async (t) => {
  const { fetchJsonWithPolicy } = require("./http-client.cjs");
  const originalFetch = global.fetch;
  global.fetch = async () => new Response(JSON.stringify({ ok: true, rows: [1, 2, 3] }), { status: 200, headers: { "content-type": "application/json" } });
  t.after(() => { global.fetch = originalFetch; });
  assert.deepEqual(await fetchJsonWithPolicy("https://size-ok.test/data", {}, { maxResponseBytes: 4096 }), { ok: true, rows: [1, 2, 3] });
});
test('RequestInit Headers survive policy merging and override policy values case-insensitively',async t=>{
 const server=http.createServer((req,res)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(req.headers));});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
 const {fetchJsonWithPolicy}=require('./http-client.cjs');const headers=new Headers({'X-Shared':'request','X-Extra':'kept'});
 const result=await fetchJsonWithPolicy(`http://127.0.0.1:${server.address().port}`,{headers},{headers:{'X-Shared':'policy','X-Base':'base'}});
 assert.equal(result['x-shared'],'request');assert.equal(result['x-extra'],'kept');assert.equal(result['x-base'],'base');
});
test('JSON policy accepts Headers and pair arrays without dropping or misnaming fields',async t=>{
 const server=http.createServer((req,res)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(req.headers));});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
 const {fetchJsonWithPolicy}=require('./http-client.cjs');
 for(const headers of [new Headers({'X-Policy':'kept'}),[['X-Policy','kept']]]){
  const result=await fetchJsonWithPolicy(`http://127.0.0.1:${server.address().port}`,{},{headers});assert.equal(result['x-policy'],'kept');assert.equal(result['0'],undefined);
 }
});

test('1.6.52: a request timeout is reported as a retryable timeout, not as a user cancellation', async () => {
  const http = require('node:http');
  const server = http.createServer(() => { /* never answers */ });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const { fetchJsonWithPolicy } = require('./http-client.cjs');
    const { withIpcResult } = require('./security-policy.cjs');
    const error = await fetchJsonWithPolicy(`http://127.0.0.1:${server.address().port}/`, {}, { timeoutMs: 1000, retries: 0 }).then(() => null, reason => reason);
    assert.equal(error?.code, 'ETIMEDOUT');
    assert.match(error.message, /超时/);
    const result = await withIpcResult(async () => { throw error; })();
    assert.deepEqual([result.error.code, result.error.retryable], ['ETIMEDOUT', true]);
  } finally { server.closeAllConnections?.(); server.close(); }
});

test("market reads ask intermediate caches to revalidate so a manual refresh is never served a stale CDN copy", async (t) => {
  const originalFetch = global.fetch;
  const seen = [];
  global.fetch = async (_url, options) => { seen.push(options.headers); return new Response("{}", { status: 200 }); };
  t.after(() => { global.fetch = originalFetch; });
  const { fetchJsonWithPolicy } = require("./http-client.cjs");
  await fetchJsonWithPolicy("https://data.example.test/limit_up_pool", {}, { retries: 0 });
  await fetchJsonWithPolicy("https://data.example.test/explicit", { headers: { "Cache-Control": "max-age=30" } }, { retries: 0 });
  assert.equal(seen[0]["cache-control"], "no-cache");
  assert.equal(seen[0].pragma, "no-cache");
  assert.equal(seen[1]["cache-control"], "max-age=30");
});

test("L4: isRetryableRequestError returns false for TypeError instances and TypeError-named errors", () => {
  assert.equal(isRetryableRequestError(new TypeError("invalid header")), false);
  assert.equal(isRetryableRequestError({ name: "TypeError", message: "cross-realm type error" }), false);
});

test("M1: WHATWG/undici TypeError('fetch failed', { cause }) retries on network causes but not on invalid-arg/URL causes", async (t) => {
  assert.equal(isRetryableRequestError(new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) })), true);
  assert.equal(isRetryableRequestError(new TypeError("fetch failed", { cause: { code: "ECONNRESET" } })), true);
  assert.equal(isRetryableRequestError(new TypeError("fetch failed")), false);
  assert.equal(isRetryableRequestError(new TypeError("fetch failed", { cause: { code: "ERR_INVALID_URL" } })), false);
  assert.equal(isRetryableRequestError(new TypeError("fetch failed", { cause: { code: "UND_ERR_INVALID_ARG" } })), false);
  assert.equal(isRetryableRequestError(new TypeError("fetch failed", { cause: new SyntaxError("bad syntax") })), false);
  assert.equal(isRetryableRequestError(new TypeError("invalid header")), false);

  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });

  let retryCalls = 0;
  global.fetch = async () => {
    retryCalls += 1;
    if (retryCalls === 1) {
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) });
    }
    return new Response("recovered", { status: 200 });
  };
  const okResponse = await fetchWithPolicy("https://m1-retry.test/data", {}, { retries: 1, timeoutMs: 2000 });
  assert.equal(retryCalls, 2);
  assert.equal(await okResponse.text(), "recovered");

  let badUrlCalls = 0;
  global.fetch = async () => {
    badUrlCalls += 1;
    throw new TypeError("fetch failed", { cause: { code: "ERR_INVALID_URL" } });
  };
  await assert.rejects(
    fetchWithPolicy("https://m1-no-retry.test/data", {}, { retries: 2, timeoutMs: 2000 }),
    TypeError
  );
  assert.equal(badUrlCalls, 1);
});

test("captureErrorBody attaches a bounded slice of the error body and the Retry-After delay; without it the body is not read", async (t) => {
  const { fetchJsonWithPolicy } = require("./http-client.cjs");
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  const body = JSON.stringify({ error: { message: "用户额度不足", type: "one_api_error", code: "insufficient_user_quota" } });

  global.fetch = async () => new Response(body, { status: 403, headers: { "retry-after": "7" } });
  const captured = await fetchJsonWithPolicy("https://error-body.test/v1/chat/completions", {}, { retries: 0, captureErrorBody: true }).catch(error => error);
  assert.equal(captured.message, "HTTP 403");
  assert.equal(captured.status, 403);
  assert.equal(captured.bodyText, body);
  assert.equal(captured.retryAfterMs, 7000);

  // 没开的调用方（行情等）行为不变：不读正文，也不多出字段。
  const plain = await fetchJsonWithPolicy("https://error-body.test/v1/other", {}, { retries: 0 }).catch(error => error);
  assert.equal(plain.status, 403);
  assert.equal("bodyText" in plain, false);
  assert.equal("retryAfterMs" in plain, false);

  // 超大的报错页只取前 16KB；流式（原始响应）路径同样带上正文。
  global.fetch = async () => new Response("x".repeat(64 * 1024), { status: 502 });
  const large = await fetchWithPolicy("https://error-body.test/large", { streamResponse: true }, { retries: 0, captureErrorBody: true }).catch(error => error);
  assert.equal(large.status, 502);
  assert.equal(large.bodyText.length, 16 * 1024);

  // 没有正文、正文读取对象不规范：只是拿不到正文，状态码照常。
  global.fetch = async () => new Response(null, { status: 401 });
  const empty = await fetchWithPolicy("https://error-body.test/empty", {}, { retries: 0, captureErrorBody: true }).catch(error => error);
  assert.equal(empty.status, 401);
  assert.equal(empty.bodyText, "");
  global.fetch = async () => ({ ok: false, status: 500, headers: { get: () => null }, body: { cancel: async () => {} } });
  const odd = await fetchWithPolicy("https://error-body.test/odd", {}, { retries: 0, captureErrorBody: true }).catch(error => error);
  assert.equal(odd.status, 500);
  assert.equal(odd.bodyText, "");
});

test("a stalled error body cannot hold the request: capture gives up after errorBodyWaitMs and keeps what arrived", async (t) => {
  let streamClosed = false;
  const server = http.createServer((_request, response) => {
    response.writeHead(503, { "Content-Type": "application/json" });
    response.write("{\"error\":{\"message\":\"upstream is");
    // 之后既不继续写也不结束：模拟发完响应头就卡死的网关。
    response.on("close", () => { streamClosed = true; });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const started = Date.now();
  const error = await fetchWithPolicy(`http://127.0.0.1:${server.address().port}/stalled`, { streamResponse: true },
    { retries: 0, timeoutMs: 20 * 60_000, captureErrorBody: true, errorBodyWaitMs: 150 }).catch(reason => reason);
  const elapsed = Date.now() - started;
  assert.equal(error.status, 503);
  assert.equal(error.bodyText, "{\"error\":{\"message\":\"upstream is");
  assert.ok(elapsed < 3000, `the 20-minute request timer must not be what ends the read (took ${elapsed} ms)`);
  const deadline = Date.now() + 500;
  while (!streamClosed && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(streamClosed, true, "the abandoned error response releases its connection");
});

test("cancelling while the error body is being read surfaces the cancellation, not the HTTP error", async (t) => {
  const server = http.createServer((_request, response) => {
    response.writeHead(500, { "Content-Type": "text/plain" });
    response.write("partial");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const controller = new AbortController();
  const reason = new DOMException("user cancelled", "AbortError");
  setTimeout(() => controller.abort(reason), 80);
  const started = Date.now();
  await assert.rejects(
    fetchWithPolicy(`http://127.0.0.1:${server.address().port}/cancel`, { signal: controller.signal, streamResponse: true },
      { retries: 0, timeoutMs: 60_000, captureErrorBody: true, errorBodyWaitMs: 5000 }),
    error => error === reason
  );
  assert.ok(Date.now() - started < 3000);
});
