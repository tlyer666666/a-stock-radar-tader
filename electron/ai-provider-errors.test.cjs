"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { classifyProviderFailure, providerFailure, providerDetail, parseProviderBody, PROVIDER_FAILURE_KINDS } = require("./ai-provider-errors.cjs");

const body = value => JSON.stringify(value);
const kindOf = (status, bodyText) => classifyProviderFailure({ status, bodyText })?.kind ?? null;

test("relay (one-api / new-api) token, quota and channel errors are recognised from the error body", () => {
  const cases = [
    [401, { error: { message: "无效的令牌 (request id: 20261130120000123456789)", type: "one_api_error" } }, "auth"],
    [401, { error: { message: "该令牌已过期", type: "one_api_error" } }, "auth"],
    [401, { error: { message: "该令牌状态不可用", type: "one_api_error" } }, "auth"],
    [401, { error: { message: "未提供令牌", type: "new_api_error" } }, "auth"],
    [403, { error: { message: "用户已被封禁", type: "one_api_error" } }, "auth"],
    // 「令牌额度已用尽」里也有「令牌」二字：必须先认成额度问题，提示去充值而不是去换令牌。
    [401, { error: { message: "该令牌额度已用尽", type: "one_api_error" } }, "quota"],
    [403, { error: { message: "用户额度不足", type: "one_api_error", code: "insufficient_user_quota" } }, "quota"],
    [403, { error: { message: "token quota is not enough, token remain quota: ¥0.01, need quota: ¥0.20", type: "new_api_error", code: "pre_consume_token_quota_failed" } }, "quota"],
    [503, { error: { message: "当前分组 default 下对于模型 devin-x 无可用渠道", type: "one_api_error" } }, "model"],
    [403, { error: { message: "该令牌无权访问模型 gpt-4o", type: "new_api_error" } }, "model"],
    [429, { error: { message: "当前分组上游负载已饱和，请稍后再试", type: "new_api_error" } }, "rate"]
  ];
  for (const [status, payload, expected] of cases) {
    assert.equal(kindOf(status, body(payload)), expected, `${status} ${payload.error.message}`);
  }
});

test("upstream errors passed through in OpenAI format are recognised by code and by wording", () => {
  const cases = [
    [429, { error: { message: "You exceeded your current quota, please check your plan and billing details.", type: "insufficient_quota", code: "insufficient_quota" } }, "quota"],
    [400, { error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } }, "quota"],
    [401, { error: { message: "Incorrect API key provided: sk-abcd****wxyz.", type: "invalid_request_error", code: "invalid_api_key" } }, "auth"],
    [404, { error: { message: "The model `gpt-9` does not exist or you do not have access to it.", type: "invalid_request_error", code: "model_not_found" } }, "model"],
    [400, { error: { message: "This model's maximum context length is 8192 tokens. However, you requested 9000 tokens (6000 in the messages, 3000 in the completion).", code: "context_length_exceeded" } }, "context"],
    [400, { error: { message: "prompt is too long: 250000 tokens > 200000 maximum", type: "invalid_request_error" } }, "context"],
    [400, { error: { message: "The response was filtered due to the prompt triggering Azure OpenAI's content management policy.", code: "content_filter" } }, "filter"],
    [400, { error: { message: "Input data may contain inappropriate content.", code: "data_inspection_failed" } }, "filter"],
    [429, { error: { message: "Rate limit reached for gpt-4o on requests per min (RPM): Limit 3, Used 3.", code: "rate_limit_exceeded" } }, "rate"],
    [529, { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, "rate"]
  ];
  for (const [status, payload, expected] of cases) {
    assert.equal(kindOf(status, body(payload)), expected, `${status} ${payload.error.message}`);
  }
});

test("parameter-rejection 400s stay unclassified so the request-shape fallback still runs", () => {
  const messages = [
    "Invalid parameter: 'response_format' of type 'json_object' is not supported with this model.",
    "Unsupported value: 'temperature' does not support 0.3 with this model. Only the default (1) value is supported.",
    "This model does not support streaming",
    "该模型不支持 json_object 输出格式",
    "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
    // 「max_tokens 太大」去掉这个参数就能成功：不能当成上下文超长而跳过中间的重试。
    "max_tokens is too large: 9000. This model supports at most 8192 completion tokens, whereas you provided 9000.",
    "max_tokens: 9000 > 8192, which is the maximum allowed number of output tokens for this model"
  ];
  for (const message of messages) {
    assert.equal(kindOf(400, body({ error: { message, type: "invalid_request_error" } })), null, message);
    assert.equal(providerFailure({ status: 400, bodyText: body({ error: { message } }) }), null, message);
  }
  for (const [status, bodyText] of [[400, ""], [500, ""], [401, ""], [502, "<!doctype html><html><body>Bad gateway</body></html>"], [502, "upstream connect error or disconnect/reset before headers"]]) {
    assert.equal(kindOf(status, bodyText), null, `${status} ${bodyText.slice(0, 20)}`);
  }
});

test("per-minute quota wording is a rate limit, not an exhausted balance", () => {
  const perMinute = body({ error: { message: "Quota exceeded for quota metric 'Generate Content API requests per minute'", code: 429, status: "RESOURCE_EXHAUSTED" } });
  assert.equal(kindOf(429, perMinute), "rate");
  // 单次请求就超过每分钟 token 上限：等多久都没用，按「内容太长」处理。
  const tooLarge = body({ error: { message: "Request too large for gpt-4o on tokens per min (TPM): Limit 30000, Requested 45000.", code: "rate_limit_exceeded" } });
  assert.equal(kindOf(429, tooLarge), "context");
});

test("a bare 429 is a rate limit whose message admits it could also be an exhausted quota", () => {
  const bare = providerFailure({ status: 429 });
  assert.equal(bare.code, "AI_RATE_LIMITED");
  assert.equal(bare.status, 429);
  assert.equal(bare.cooldownMs, 0);
  assert.equal(bare.message, "AI 接口限流或额度已用完，请稍后再试（HTTP 429）");
  assert.equal(classifyProviderFailure({ status: 429 }).certain, false);
  const html = providerFailure({ status: 429, bodyText: "<html>Too Many Requests</html>" });
  assert.equal(html.message, "AI 接口限流或额度已用完，请稍后再试（HTTP 429）");
  const hinted = providerFailure({ status: 429, bodyText: body({ error: { message: "当前分组上游负载已饱和，请稍后再试" } }), retryAfterMs: 20_000 });
  assert.match(hinted.message, /^AI 接口限流或繁忙，请约 20 秒后再试。接口返回：当前分组上游负载已饱和/);
});

test("classified failures carry a stable code, the cooldown policy and the provider's own wording", () => {
  const quota = providerFailure({ status: 403, bodyText: body({ error: { message: "用户额度不足", code: "insufficient_user_quota" } }) });
  assert.equal(quota.code, "AI_QUOTA_EXHAUSTED");
  assert.equal(quota.aiFailureKind, "quota");
  assert.equal(quota.status, 403);
  assert.equal(quota.cooldownMs, 60_000);
  assert.equal(quota.message, "AI 账户余额或额度不足，请到中转站充值，或换一个 API Key（令牌）。接口返回：用户额度不足");
  // 只有「换个时间再发也一样」的三类进冷却；审核、超长只和这次内容有关，限流马上可能恢复。
  assert.deepEqual(Object.fromEntries(Object.entries(PROVIDER_FAILURE_KINDS).map(([kind, spec]) => [kind, spec.cooldownMs])),
    { quota: 60_000, auth: 60_000, model: 60_000, filter: 0, context: 0, rate: 0 });
  for (const spec of Object.values(PROVIDER_FAILURE_KINDS)) assert.match(spec.code, /^AI_[A-Z_]+$/);
  // 流里的 error 事件没有 HTTP 状态码：不带 status 字段。
  const streamed = providerFailure({ body: { error: { message: "该令牌额度已用尽", type: "one_api_error" } } });
  assert.equal(streamed.code, "AI_QUOTA_EXHAUSTED");
  assert.equal("status" in streamed, false);
});

test("provider wording is scrubbed before it is shown: keys, bearer tokens and request ids go, length is bounded", () => {
  const detail = providerDetail({ bodyText: body({ error: { message: "Incorrect API key provided: sk-abcd1234efgh5678ijkl. Authorization: Bearer abcdef1234567890 (request id: 20261130120000987654321)" } }) });
  assert.equal(detail.includes("sk-abcd1234efgh5678ijkl"), false);
  assert.equal(detail.includes("abcdef1234567890"), false);
  assert.equal(/request id/i.test(detail), false);
  assert.match(detail, /^Incorrect API key provided: \*\*\*/);
  assert.equal(providerDetail({ bodyText: body({ error: { message: "x".repeat(900) } }) }).length, 160);
  assert.equal(providerDetail({ bodyText: "line one\n\n   line two" }), "line one line two");
  // HTML 报错页（网关 502、防护页）不当成接口的话展示。
  assert.equal(providerDetail({ bodyText: "<html><body>502 Bad Gateway</body></html>" }), "");
  assert.equal(providerDetail({ bodyText: "" }), "");
});

test("error bodies in every common envelope are understood, including upstream JSON nested inside the relay message", () => {
  assert.deepEqual(parseProviderBody(body({ error: { message: "m", type: "t", code: "c" } })), { message: "m", type: "t", code: "c" });
  assert.deepEqual(parseProviderBody(body({ error: "plain string" })), { message: "plain string", code: "", type: "" });
  assert.deepEqual(parseProviderBody(body({ success: false, message: "无效的令牌" })), { message: "无效的令牌", code: "", type: "" });
  assert.deepEqual(parseProviderBody(body({ error: { message: "m", code: 429 } })), { message: "m", code: "429", type: "" });
  assert.deepEqual(parseProviderBody({ error: { message: "from object" } }), { message: "from object", code: "", type: "" });
  assert.deepEqual(parseProviderBody(body({ error: { message: { nested: true }, code: null } })), { message: "", code: "", type: "" });
  assert.deepEqual(parseProviderBody("not json at all"), { message: "not json at all", code: "", type: "" });
  assert.deepEqual(parseProviderBody(body(["array"])), { message: body(["array"]), code: "", type: "" });
  const nested = body({ error: { message: body({ error: { message: "Incorrect API key provided", code: "invalid_api_key" } }), type: "upstream_error" } });
  assert.equal(parseProviderBody(nested).message, "Incorrect API key provided");
  assert.equal(kindOf(401, nested), "auth");
  assert.equal(kindOf(200, body({ success: false, message: "无效的令牌" })), "auth");
});

test("failures the user has to fix in settings carry the wording that makes the AI panels show their settings link", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  // 各 AI 面板用同一个正则决定要不要显示「前往 AI 设置」：从界面源码里取出来，文案和它必须对得上。
  const panels = ["ai-review/AiInterpretPanel.tsx", "ai-review/AiMarketReviewPanel.tsx", "ai-picks/AiStockReviewPanel.tsx", "notes/NotesView.tsx", "notes/NoteReminderStack.tsx"];
  const sources = panels.map(file => fs.readFileSync(path.join(__dirname, "..", "src", "features", file), "utf8"));
  const literals = sources.map(source => source.match(/\/(Key\|[^/\n]+)\/i/)?.[1]);
  assert.equal(literals.every(Boolean), true, "every AI panel still gates its settings link on an error-wording pattern");
  assert.equal(new Set(literals).size, 1, "all panels use the same pattern");
  const settingsHint = new RegExp(literals[0], "i");
  for (const kind of ["quota", "auth", "model"]) {
    assert.match(PROVIDER_FAILURE_KINDS[kind].text, settingsHint, `${kind} failures point the user at AI settings`);
  }
  assert.doesNotMatch(PROVIDER_FAILURE_KINDS.rate.text, settingsHint, "a rate limit is not a settings problem");
  assert.doesNotMatch(providerFailure({ status: 429 }).message, settingsHint);
});
