"use strict";

// AI 客户端的报错分流与失败冷却：报错正文按中转站（one-api / new-api）的 OpenAI 兼容格式构造。
const assert = require("node:assert/strict");
const test = require("node:test");
const { createAiClient, createFailureCooldown, sharedFailureCooldown } = require("./ai-client.cjs");
const { createAiService } = require("./ai-service.cjs");

const config = { baseUrl: "https://relay.example.test/v1", model: "devin-test", apiKey: "tok-live-1234567890abcdef" };
const reply = content => ({ json: async () => ({ choices: [{ message: { content: typeof content === "string" ? content : JSON.stringify(content) } }] }) });
/** 和 http-client 在 captureErrorBody 打开时抛出的错误同形：状态码 + 报错正文 + Retry-After。 */
const httpError = (status, body, extra = {}) => Object.assign(new Error(`HTTP ${status}`), {
  status, bodyText: body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body), ...extra
});
const sse = events => new Response(new ReadableStream({
  start(controller) {
    for (const event of events) controller.enqueue(Buffer.from(`data: ${typeof event === "string" ? event : JSON.stringify(event)}\n\n`, "utf8"));
    controller.close();
  }
}), { status: 200, headers: { "content-type": "text/event-stream" } });
const jsonResponse = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
/** 一个会按脚本依次失败/成功的传输，记录每次请求体。 */
function scripted(steps) {
  const bodies = [];
  const fetchImpl = async (_url, options) => {
    bodies.push(JSON.parse(options.body));
    const step = steps[Math.min(bodies.length - 1, steps.length - 1)];
    if (step instanceof Error) throw step;
    return typeof step === "function" ? step() : step;
  };
  return { fetchImpl, bodies };
}
const rejection = async promise => { try { await promise; } catch (error) { return error; } throw new Error("expected the call to fail"); };

test("a 400 whose body names quota, token, model or content review is reported once instead of being retried in other request shapes", async () => {
  const cases = [
    [{ error: { message: "用户额度不足", type: "one_api_error", code: "insufficient_user_quota" } }, "AI_QUOTA_EXHAUSTED", /额度不足.*接口返回：用户额度不足/],
    [{ error: { message: "无效的令牌", type: "new_api_error" } }, "AI_AUTH_FAILED", /API Key（令牌）无效.*接口返回：无效的令牌/],
    [{ error: { message: "当前分组 default 下对于模型 devin-test 无可用渠道", type: "one_api_error" } }, "AI_MODEL_UNAVAILABLE", /不可用.*无可用渠道/],
    [{ error: { message: "The response was filtered due to the prompt triggering the content management policy.", code: "content_filter" } }, "AI_CONTENT_FILTERED", /安全审核拦截/]
  ];
  for (const [body, code, pattern] of cases) {
    const { fetchImpl, bodies } = scripted([httpError(400, body)]);
    const error = await rejection(createAiClient({ getConfig: () => config, fetchImpl }).chat({ system: "s", user: "u" }));
    assert.equal(error.code, code);
    assert.equal(error.status, 400);
    assert.match(error.message, pattern);
    assert.equal(bodies.length, 1, `${code}: other request shapes would fail the same way`);
  }
});

test("an unrecognised 400 still walks the request-shape fallback, and the final error shows what the endpoint said", async () => {
  const { fetchImpl, bodies } = scripted([httpError(400, { error: { message: "Unsupported parameter: 'foo' is not supported with this model.", type: "invalid_request_error" } })]);
  const error = await rejection(createAiClient({ getConfig: () => config, fetchImpl }).chat({ system: "s", user: "u" }));
  assert.equal(bodies.length, 3);
  assert.deepEqual(Object.keys(bodies[2]).sort(), ["messages", "model", "stream"]);
  assert.equal(error.code, "AI_HTTP");
  assert.equal(error.status, 400);
  assert.equal(error.message, "AI 接口返回错误（HTTP 400）。接口返回：Unsupported parameter: 'foo' is not supported with this model.");

  // 参数被拒、换写法后成功：和以前一样，三步走完拿到结果。
  const recovering = scripted([httpError(400, { error: { message: "'response_format' of type 'json_object' is not supported with this model." } }),
    httpError(400, { error: { message: "'temperature' does not support 0.3 with this model." } }), reply({ ok: true })]);
  assert.deepEqual(await createAiClient({ getConfig: () => config, fetchImpl: recovering.fetchImpl }).chat({ system: "s", user: "u" }), { ok: true });
  assert.equal(recovering.bodies.length, 3);
});

test("a context-length error skips the middle retry and goes straight to the minimal request", async () => {
  const tooLong = httpError(400, { error: { message: "This model's maximum context length is 8192 tokens. However, you requested 9000 tokens (6000 in the messages, 3000 in the completion).", code: "context_length_exceeded" } });
  const fits = scripted([tooLong, reply({ ok: true })]);
  assert.deepEqual(await createAiClient({ getConfig: () => config, fetchImpl: fits.fetchImpl }).chat({ system: "s", user: "u" }), { ok: true });
  assert.equal(fits.bodies.length, 2, "the attempt that only drops response_format would fail identically");
  assert.equal("max_tokens" in fits.bodies[1], false, "the minimal request leaves the completion budget to the endpoint");
  assert.equal("response_format" in fits.bodies[1], false);

  const never = scripted([tooLong]);
  const error = await rejection(createAiClient({ getConfig: () => config, fetchImpl: never.fetchImpl }).chat({ system: "s", user: "u" }));
  assert.equal(never.bodies.length, 2);
  assert.equal(error.code, "AI_CONTEXT_TOO_LONG");
  assert.match(error.message, /上下文长度上限.*maximum context length/);

  // json:false 只有两种写法：超长后同样只再试一次最精简请求。
  const text = scripted([tooLong]);
  await assert.rejects(createAiClient({ getConfig: () => config, fetchImpl: text.fetchImpl }).chat({ system: "s", user: "u", json: false }), { code: "AI_CONTEXT_TOO_LONG" });
  assert.equal(text.bodies.length, 2);
});

test("rate limits are reported once with the Retry-After hint and never start a cooldown", async () => {
  const cooldown = createFailureCooldown();
  const { fetchImpl, bodies } = scripted([httpError(429, { error: { message: "当前分组上游负载已饱和，请稍后再试", type: "new_api_error" } }, { retryAfterMs: 7000 })]);
  const client = createAiClient({ getConfig: () => config, fetchImpl, cooldown });
  const error = await rejection(client.chat({ system: "s", user: "u" }));
  assert.equal(error.code, "AI_RATE_LIMITED");
  assert.equal(error.status, 429);
  assert.match(error.message, /^AI 接口限流或繁忙，请约 7 秒后再试。接口返回：当前分组上游负载已饱和/);
  assert.equal(bodies.length, 1);
  await assert.rejects(client.chat({ system: "s", user: "u" }), { code: "AI_RATE_LIMITED" });
  assert.equal(bodies.length, 2, "the next request goes out: a relay often succeeds on another channel right away");
  assert.equal(cooldown.size(), 0);
});

test("a permanent failure stops requests to that exact configuration for 60 seconds", async () => {
  let clock = 1_000_000;
  const cooldown = createFailureCooldown({ now: () => clock });
  let current = { ...config };
  const { fetchImpl, bodies } = scripted([httpError(401, { error: { message: "无效的令牌 (request id: 2026113012000099)", type: "new_api_error" } })]);
  const client = createAiClient({ getConfig: () => current, fetchImpl, cooldown });

  const first = await rejection(client.chat({ system: "s", user: "u" }));
  assert.equal(first.code, "AI_AUTH_FAILED");
  assert.equal(first.cooldown, undefined, "the failure that was actually observed is reported as-is");
  assert.equal(bodies.length, 1);

  clock += 15_000;
  const second = await rejection(client.chat({ system: "s", user: "u" }));
  assert.equal(bodies.length, 1, "no request is sent during the cooldown");
  assert.equal(second.cooldown, true);
  assert.equal(second.code, "AI_AUTH_FAILED");
  assert.equal(second.status, 401);
  assert.equal(second.message, "AI 接口拒绝访问：API Key（令牌）无效、过期或被禁用。接口返回：无效的令牌。45 秒内不再重复请求；修改接口地址、模型名或 Key，或在设置里点「测试连接」可以立即重试");

  // 改了 Key、模型或地址就是另一个配置：立刻放行。
  for (const changed of [{ apiKey: "tok-live-another-key-000000" }, { model: "devin-other" }, { baseUrl: "https://relay-b.example.test/v1" }]) {
    const before = bodies.length;
    current = { ...config, ...changed };
    await assert.rejects(client.chat({ system: "s", user: "u" }), error => error.cooldown !== true);
    assert.equal(bodies.length, before + 1, `changing ${Object.keys(changed)[0]} bypasses the cooldown`);
  }

  // 原配置：冷却被拒的那次不会续期，从真正失败那一刻起满 60 秒后放行。
  current = { ...config };
  clock += 44_000;
  await assert.rejects(client.chat({ system: "s", user: "u" }), { cooldown: true });
  clock += 2_000;
  const before = bodies.length;
  await assert.rejects(client.chat({ system: "s", user: "u" }), error => error.cooldown !== true && error.code === "AI_AUTH_FAILED");
  assert.equal(bodies.length, before + 1);
});

test("status-only failures: 401/402/403/404 cool down, 5xx and exhausted 400 fallbacks do not", async () => {
  for (const [status, cools, pattern] of [[401, true, /拒绝访问/], [402, true, /余额不足/], [403, true, /拒绝访问/], [404, true, /地址或模型名不正确/], [500, false, /暂时不可用/], [503, false, /暂时不可用/], [400, false, /HTTP 400/]]) {
    const cooldown = createFailureCooldown();
    const { fetchImpl, bodies } = scripted([httpError(status)]);
    const client = createAiClient({ getConfig: () => config, fetchImpl, cooldown });
    const error = await rejection(client.chat({ system: "s", user: "u" }));
    assert.equal(error.code, "AI_HTTP");
    assert.equal(error.status, status);
    assert.match(error.message, pattern);
    const sent = bodies.length;
    const again = await rejection(client.chat({ system: "s", user: "u" }));
    assert.equal(again.cooldown === true, cools, `HTTP ${status}`);
    assert.equal(bodies.length > sent, !cools, `HTTP ${status}`);
  }
  // 状态码之外接口还说了话的，原样带出来（认不出原因也让用户看到原文）。
  const { fetchImpl } = scripted([httpError(500, { error: { message: "upstream error: do request failed", type: "new_api_error" } })]);
  const error = await rejection(createAiClient({ getConfig: () => config, fetchImpl }).chat({ system: "s", user: "u" }));
  assert.equal(error.message, "AI 服务暂时不可用（HTTP 500）。接口返回：upstream error: do request failed");
});

test("bypassCooldown always sends a real request, and any success lifts the cooldown", async () => {
  const cooldown = createFailureCooldown();
  let healthy = false;
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (!healthy) throw httpError(403, { error: { message: "用户额度不足", code: "insufficient_user_quota" } });
    return reply({ ok: true });
  };
  const client = createAiClient({ getConfig: () => config, fetchImpl, cooldown });
  await assert.rejects(client.chat({ system: "s", user: "u" }), { code: "AI_QUOTA_EXHAUSTED" });
  await assert.rejects(client.chat({ system: "s", user: "u" }), { cooldown: true });
  assert.equal(calls, 1);
  // 「测试连接」：冷却中也真的发；仍然失败就照实报失败（不是冷却提示）。
  const probe = await rejection(client.chat({ system: "s", user: "u", bypassCooldown: true }));
  assert.equal(calls, 2);
  assert.equal(probe.cooldown, undefined);
  assert.equal(probe.code, "AI_QUOTA_EXHAUSTED");
  // 充值后测试通过：冷却解除，普通请求马上能发。
  healthy = true;
  assert.deepEqual(await client.chat({ system: "s", user: "u", bypassCooldown: true }), { ok: true });
  assert.equal(cooldown.size(), 0);
  assert.deepEqual(await client.chat({ system: "s", user: "u" }), { ok: true });
  assert.equal(calls, 4);
});

test("error events inside a 200 stream are classified like HTTP errors; unknown ones still surface the endpoint's wording", async () => {
  const cooldown = createFailureCooldown();
  let calls = 0;
  const quota = createAiClient({ getConfig: () => config, cooldown, fetchImpl: async () => { calls += 1; return sse([{ error: { message: "该令牌额度已用尽 (request id: 20261130)", type: "one_api_error" } }]); } });
  const error = await rejection(quota.chat({ system: "s", user: "u", onToken: () => {} }));
  assert.equal(error.code, "AI_QUOTA_EXHAUSTED");
  assert.equal(error.message, "AI 账户余额或额度不足，请到中转站充值，或换一个 API Key（令牌）。接口返回：该令牌额度已用尽");
  assert.equal(calls, 1, "a quota error inside the stream is not retried as a non-stream request");
  await assert.rejects(quota.chat({ system: "s", user: "u", onToken: () => {} }), { cooldown: true, code: "AI_QUOTA_EXHAUSTED" });
  assert.equal(calls, 1);

  const seen = [];
  const unknown = createAiClient({ getConfig: () => config, fetchImpl: async () => sse([{ choices: [{ delta: { content: "{\"a\":" } }] }, { error: { message: "upstream stream closed unexpectedly", type: "upstream_error" } }]) });
  const generic = await rejection(unknown.chat({ system: "s", user: "u", onToken: (_delta, full) => seen.push(full) }));
  assert.equal(generic.code, "AI_PROVIDER_ERROR");
  assert.equal(generic.message, "AI 接口返回错误：upstream stream closed unexpectedly");
  assert.deepEqual(seen, ["{\"a\":"]);

  const stringy = createAiClient({ getConfig: () => config, fetchImpl: async () => sse([{ error: "rate limit exceeded, slow down" }]) });
  await assert.rejects(stringy.chat({ system: "s", user: "u", onToken: () => {} }), { code: "AI_RATE_LIMITED" });
  // error:null 的正常数据块不受影响。
  const fine = createAiClient({ getConfig: () => config, fetchImpl: async () => sse([{ error: null, choices: [{ delta: { content: "{\"ok\":true}" } }] }, "[DONE]"]) });
  assert.deepEqual(await fine.chat({ system: "s", user: "u", onToken: () => {} }), { ok: true });
});

test("a 200 response whose JSON body is an error is reported as that error, not as an empty answer", async () => {
  const asJson = body => ({ json: async () => body });
  const auth = createAiClient({ getConfig: () => config, fetchImpl: async () => asJson({ error: { message: "无效的令牌", type: "new_api_error" } }) });
  await assert.rejects(auth.chat({ system: "s", user: "u" }), { code: "AI_AUTH_FAILED" });
  const dashboard = createAiClient({ getConfig: () => config, fetchImpl: async () => asJson({ success: false, message: "接口路径不存在" }) });
  const error = await rejection(dashboard.chat({ system: "s", user: "u" }));
  assert.equal(error.code, "AI_PROVIDER_ERROR");
  assert.equal(error.message, "AI 接口返回错误：接口路径不存在");
  // 真的什么都没返回，仍然是「没有返回内容」。
  const empty = createAiClient({ getConfig: () => config, fetchImpl: async () => asJson({ choices: [] }) });
  await assert.rejects(empty.chat({ system: "s", user: "u" }), { code: "AI_EMPTY" });
  // 带 error:null 或同时有 choices 的正常响应不受影响。
  const normal = createAiClient({ getConfig: () => config, fetchImpl: async () => asJson({ error: null, choices: [{ message: { content: "{\"ok\":true}" } }] }) });
  assert.deepEqual(await normal.chat({ system: "s", user: "u" }), { ok: true });
});

test("a non-JSON 200 (for example the relay's web page) is a bad response with an address hint, not a connection failure", async () => {
  let calls = 0;
  const client = createAiClient({ getConfig: () => config, fetchImpl: async () => { calls += 1; return { json: async () => JSON.parse("<!doctype html><html></html>") }; } });
  const error = await rejection(client.chat({ system: "s", user: "u" }));
  assert.equal(error.code, "AI_BAD_RESPONSE");
  assert.match(error.message, /不是 JSON.*AI 配置里的接口地址.*\/v1/);
  assert.equal(/连接失败/.test(error.message), false);
  assert.equal(calls, 1);
});

test("the API key never appears in an error message or in the cooldown snapshot, whatever the endpoint echoes back", async () => {
  const cooldown = createFailureCooldown();
  const echo = `Invalid token: ${config.apiKey} is not recognised`;
  const { fetchImpl } = scripted([httpError(401, { error: { message: echo } })]);
  const client = createAiClient({ getConfig: () => config, fetchImpl, cooldown });
  const first = await rejection(client.chat({ system: "s", user: "u" }));
  const second = await rejection(client.chat({ system: "s", user: "u" }));
  assert.equal(second.cooldown, true);
  for (const error of [first, second]) {
    assert.equal(error.message.includes(config.apiKey), false, error.message);
    assert.match(error.message, /\*\*\*/);
  }
  // 连不上时底层报错里带着整个请求头的情况同样抹掉。
  const leaky = createAiClient({ getConfig: () => config, fetchImpl: async () => { throw new TypeError(`Headers.append: "Bearer ${config.apiKey}" is an invalid header value.`); } });
  const transport = await rejection(leaky.chat({ system: "s", user: "u" }));
  assert.equal(transport.code, "AI_HTTP");
  assert.equal(transport.message.includes(config.apiKey), false, transport.message);
});

test("the default transport hands the error body to the classifier, and real clients share one cooldown table", async t => {
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => { calls += 1; return jsonResponse(403, { error: { message: "用户额度不足", type: "one_api_error", code: "insufficient_user_quota" } }); };
  t.after(() => { global.fetch = originalFetch; sharedFailureCooldown.reset(); });
  sharedFailureCooldown.reset();

  // 非流式：http-client 读出报错正文 → 认出是额度问题。
  const plain = await rejection(createAiClient({ getConfig: () => config }).chat({ system: "s", user: "u" }));
  assert.equal(plain.code, "AI_QUOTA_EXHAUSTED");
  assert.equal(plain.status, 403);
  assert.match(plain.message, /接口返回：用户额度不足/);
  assert.equal(calls, 1);

  // 另一个客户端实例、同一个配置：冷却结论互通，不再发请求。
  const other = await rejection(createAiClient({ getConfig: () => ({ ...config }), timeoutMs: 240_000 }).chat({ system: "s", user: "u", onToken: () => {} }));
  assert.equal(other.cooldown, true);
  assert.equal(calls, 1);

  // 流式：同样能拿到报错正文。
  sharedFailureCooldown.reset();
  const streamed = await rejection(createAiClient({ getConfig: () => config }).chat({ system: "s", user: "u", onToken: () => {} }));
  assert.equal(streamed.code, "AI_QUOTA_EXHAUSTED");
  assert.equal(calls, 2);

  // 注入了传输的客户端（测试）默认不碰共用的冷却表，传 cooldown:null 的真实客户端也不启用。
  let injected = 0;
  const isolated = createAiClient({ getConfig: () => config, fetchImpl: async () => { injected += 1; return reply({ ok: true }); } });
  assert.deepEqual(await isolated.chat({ system: "s", user: "u" }), { ok: true });
  assert.equal(injected, 1);
  await assert.rejects(createAiClient({ getConfig: () => config, cooldown: null }).chat({ system: "s", user: "u" }), error => error.cooldown !== true && error.code === "AI_QUOTA_EXHAUSTED");
  assert.equal(calls, 3);
});

test("the settings page connection test bypasses the cooldown, and a passing test lets normal requests through again", async t => {
  const originalFetch = global.fetch;
  let calls = 0;
  let healthy = false;
  global.fetch = async () => {
    calls += 1;
    return healthy
      ? jsonResponse(200, { choices: [{ message: { content: "{\"ok\":true}" } }] })
      : jsonResponse(401, { error: { message: "无效的令牌", type: "new_api_error" } });
  };
  const service = createAiService({ getConfig: () => config });
  t.after(async () => { global.fetch = originalFetch; sharedFailureCooldown.reset(); await service.shutdown(); });
  sharedFailureCooldown.reset();

  await assert.rejects(service.test(config), { code: "AI_AUTH_FAILED" });
  assert.equal(calls, 1);
  // 普通功能在冷却期内不发请求……
  await assert.rejects(service.draftStrategy({ text: "近一周首板回踩", patterns: [] }), { cooldown: true, code: "AI_AUTH_FAILED" });
  assert.equal(calls, 1);
  // ……但「测试连接」每次都真的发。
  await assert.rejects(service.test(config), error => error.cooldown !== true && error.code === "AI_AUTH_FAILED");
  assert.equal(calls, 2);
  healthy = true;
  assert.equal((await service.test(config)).ok, true);
  assert.equal(calls, 3);
  // 测试通过后冷却解除：普通功能的请求发得出去（这里的回复不是合格的策略草稿，所以业务校验报错，但请求确实发了）。
  await assert.rejects(service.draftStrategy({ text: "近一周首板回踩", patterns: [] }), error => error.cooldown !== true);
  assert.equal(calls, 4);
});

test("the cooldown table is bounded, expires entries, and never turns a clock change into a long lockout", () => {
  let clock = 5_000_000;
  const table = createFailureCooldown({ now: () => clock, maxEntries: 3 });
  const failure = { message: "m", code: "AI_AUTH_FAILED", status: 401 };
  table.note("a", failure, 60_000);
  assert.deepEqual(table.check("a"), { remainingMs: 60_000, failure });
  clock += 59_999;
  assert.equal(table.check("a").remainingMs, 1);
  clock += 1;
  assert.equal(table.check("a"), null, "expired exactly at the deadline");
  assert.equal(table.size(), 0, "expired entries are dropped when seen");

  // 时长不为正的不记；空键不记。
  table.note("b", failure, 0);
  table.note("", failure, 60_000);
  assert.equal(table.size(), 0);

  // 上限：最旧的先被挤掉。
  for (const key of ["k1", "k2", "k3", "k4"]) table.note(key, failure, 60_000);
  assert.equal(table.size(), 3);
  assert.equal(table.check("k1"), null);
  assert.notEqual(table.check("k4"), null);

  // 系统时间被往回拨一小时：剩余时间会超过原定的 60 秒，按过期处理。
  clock -= 3_600_000;
  assert.equal(table.check("k4"), null);

  table.note("c", failure, 60_000);
  table.clear("c");
  assert.equal(table.check("c"), null);
  table.note("d", failure, 60_000);
  table.reset();
  assert.equal(table.size(), 0);
});
