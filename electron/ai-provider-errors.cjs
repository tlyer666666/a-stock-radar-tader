"use strict";

/**
 * AI 接口报错的识别：OpenAI 兼容格式，重点覆盖 one-api / new-api 这类中转站的报错正文
 * （{"error":{"message":"…","type":"…","code":"…"}}，以及中转站把上游报错整段塞进 message 的写法）。
 *
 * 原则：只在能确定原因时给出分类。认不出来就返回 null，调用方按原来的方式处理
 * （HTTP 400 继续换请求写法重试，其余状态码按状态码报错），不会把本来能成功的重试拦掉。
 *
 * 分类及处理（处理动作在 ai-client.cjs）：
 * - quota   额度不足        不换写法重试；同一配置冷却 60 秒
 * - auth    令牌无效/过期   同上
 * - model   模型不可用      同上（模型名不对、令牌无权用这个模型，或中转站没有可用渠道）
 * - filter  内容被审核拦截  不换写法重试（换写法结果一样）；不冷却（只和这次的内容有关）
 * - context 上下文超长      跳过中间那次重试，直接用最精简的请求再试一次；不冷却
 * - rate    限流或繁忙      不重试、不冷却（中转站换个渠道下一次往往就成功，冷却反而把能成功的请求拦掉）
 */

// 文案注意：界面上「前往 AI 设置」的链接靠报错文字里的关键词触发（Key、余额、模型、配置等，见各 AI 面板），
// 需要用户去设置里处理的几类（额度、令牌、模型）必须带着这些词；限流不带。ai-provider-errors.test.cjs 有守卫。
const KINDS = Object.freeze({
  quota: { code: "AI_QUOTA_EXHAUSTED", text: "AI 账户余额或额度不足，请到中转站充值，或换一个 API Key（令牌）", cooldownMs: 60_000 },
  auth: { code: "AI_AUTH_FAILED", text: "AI 接口拒绝访问：API Key（令牌）无效、过期或被禁用", cooldownMs: 60_000 },
  model: { code: "AI_MODEL_UNAVAILABLE", text: "这个模型在当前接口上不可用：模型名不对、令牌无权使用，或中转站暂时没有可用渠道", cooldownMs: 60_000 },
  filter: { code: "AI_CONTENT_FILTERED", text: "这次的内容被接口的安全审核拦截，换个问法或换个模型再试", cooldownMs: 0 },
  context: { code: "AI_CONTEXT_TOO_LONG", text: "内容超过了模型的上下文长度上限，请缩小范围或换上下文更大的模型", cooldownMs: 0 },
  rate: { code: "AI_RATE_LIMITED", text: "AI 接口限流或繁忙，请稍后再试", cooldownMs: 0 }
});

/** 报错原文展示前：抹掉完整 API Key（在限长截断之前，覆盖非 sk- 前缀令牌）、令牌片段和请求编号，压成一行，限长。 */
function scrub(value, apiKey = "") {
  let text = String(value || "");
  if (typeof apiKey === "string" && apiKey.length >= 8 && text.includes(apiKey)) {
    text = text.split(apiKey).join("***");
  }
  return text
    .replace(/\b(?:sk|ak|tk|key)-[A-Za-z0-9_\-*.]{6,}/gi, "***")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer ***")
    .replace(/[（(]\s*request[ _-]?id\s*[:：][^)）]*[)）]/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

const EMPTY = Object.freeze({ message: "", code: "", type: "" });
/** 只接受字符串和数字（错误码有时是数字），对象、null 一律当空。 */
const plain = value => (typeof value === "string" ? value : typeof value === "number" && Number.isFinite(value) ? String(value) : "");

/** 从已解析的报错对象里取 message / code / type；中转站把上游 JSON 整段放进 message 时再拆一层。 */
function infoFromJson(json, depth = 0) {
  if (!json || typeof json !== "object" || Array.isArray(json)) return EMPTY;
  const inner = json.error;
  let info;
  if (inner && typeof inner === "object" && !Array.isArray(inner)) {
    info = { message: plain(inner.message) || plain(inner.msg), code: plain(inner.code), type: plain(inner.type) };
  } else if (typeof inner === "string" && inner.trim()) {
    info = { message: inner, code: plain(json.code), type: plain(json.type) };
  } else {
    info = { message: plain(json.message) || plain(json.msg) || plain(json.detail), code: plain(json.code), type: plain(json.type) };
  }
  const nested = info.message.trim();
  if (depth < 2 && nested.startsWith("{") && nested.endsWith("}")) {
    try {
      const deeper = infoFromJson(JSON.parse(nested), depth + 1);
      if (deeper.message) return { message: deeper.message, code: `${info.code} ${deeper.code}`.trim(), type: `${info.type} ${deeper.type}`.trim() };
    } catch { /* 不是 JSON，按普通文字处理 */ }
  }
  return info;
}

/** 报错正文（文本或已解析对象）→ message / code / type。HTML 报错页不当消息用。 */
function parseProviderBody(body) {
  if (body && typeof body === "object") return infoFromJson(body);
  const raw = String(body || "").trim();
  if (!raw) return EMPTY;
  if (raw.startsWith("{")) {
    try { return infoFromJson(JSON.parse(raw)); } catch { /* 截断或非法 JSON：按普通文字处理 */ }
  }
  return raw.startsWith("<") ? EMPTY : { message: raw.slice(0, 600), code: "", type: "" };
}

/** 接口自己给的报错原文（已抹掉令牌、限长），用来拼进提示里；没有就是空串。 */
function providerDetail({ bodyText = "", body = null, apiKey = "" } = {}) {
  const info = parseProviderBody(body ?? bodyText);
  return scrub(info.message || info.type || info.code, apiKey);
}

/**
 * @param {{ status?: number, bodyText?: string, body?: unknown, apiKey?: string }} input body 是已经解析好的对象（流式响应里的 error 事件、HTTP 200 的报错正文）。
 * @returns {{ kind: keyof typeof KINDS, detail: string, certain: boolean } | null} certain=false 表示只凭状态码 429 判断，正文没认出来。
 */
function classifyProviderFailure({ status = 0, bodyText = "", body = null, apiKey = "" } = {}) {
  const info = parseProviderBody(body ?? bodyText);
  // 错误码多是下划线写法，足够特殊：在 code/type 和消息正文里都找（中转站常把上游的错误码拼进消息）。
  const hay = `${info.code} ${info.type} ${info.message}`.toLowerCase();
  const coded = pattern => pattern.test(hay);
  const says = pattern => pattern.test(info.message);
  // 「每分钟多少次/多少 token」这类按时间窗口的配额是限流，过一会儿自己恢复，不能当成额度用完。
  const windowed = says(/per[- ]min(?:ute)?|\b[rt]pm\b|requests per|tokens per|每分钟/i);
  let kind = null;
  if (!windowed && (coded(/insufficient(?:_user)?_quota|billing_hard_limit|insufficient_balance|pre_consume_token_quota_failed/)
    || says(/insufficient (?:quota|balance|credit)|exceeded your current quota|credit balance is too low|quota (?:is |has been )?(?:not enough|exhausted|used up)|余额不足|额度不足|额度已用[尽完]|已欠费|账户欠费|预扣费/i))) kind = "quota";
  else if (coded(/model_not_found|model_not_exist|no_available_channel|channel_not_found/)
    || says(/无可用渠道|no available channel|无权(?:访问|使用).{0,8}模型|model\b.{0,60}(?:does not exist|not found|not exist)|模型.{0,40}(?:不存在|未找到)|unsupported model(?! param)/i)) kind = "model";
  else if (coded(/invalid_api_key|invalid_token|token_invalid|authentication_error|account_deactivated/)
    || says(/无效的令牌|未提供令牌|令牌.{0,12}(?:无效|过期|禁用|不存在|不可用|验证失败)|用户已被封禁|incorrect api key|invalid api key|api key not valid|invalid token|token (?:has )?expired|invalid authentication/i)) kind = "auth";
  else if (coded(/content_filter|content_policy_violation|data_inspection_failed|sensitive_words/)
    || says(/content management policy|content policy|内容安全|敏感词|敏感内容|含有敏感|审核未通过|违规内容/i)) kind = "filter";
  // 「max_tokens 太大」是参数问题，去掉这个参数重试就能成功，不能当成上下文超长。
  else if (!says(/max_tokens|max_completion_tokens/i) && (coded(/context_length_exceeded|context_window_exceeded|string_above_max_length/)
    || says(/maximum context length|context length exceeded|context window|prompt is too long|input is too long|request too large|reduce the length of the messages|range of input length|上下文长度|上下文.{0,8}(?:超|过长)|输入.{0,8}过长/i))) kind = "context";
  else if (windowed || coded(/rate_limit|overloaded/)
    || says(/rate limit|too many requests|请求过于频繁|请求频率|频率限制|负载已饱和|(?:服务|服务器|系统)繁忙/i)) kind = "rate";
  if (kind) return { kind, detail: scrub(info.message, apiKey), certain: true };
  return Number(status) === 429 ? { kind: "rate", detail: scrub(info.message, apiKey), certain: false } : null;
}

/**
 * 能确定原因时返回一个带分类的 Error（code、status、aiFailureKind、cooldownMs），否则返回 null。
 * @param {{ status?: number, bodyText?: string, body?: unknown, retryAfterMs?: number, apiKey?: string }} input
 */
function providerFailure({ status = 0, bodyText = "", body = null, retryAfterMs = 0, apiKey = "" } = {}) {
  const found = classifyProviderFailure({ status, bodyText, body, apiKey });
  if (!found) return null;
  const spec = KINDS[found.kind];
  let message = spec.text;
  if (found.kind === "rate") {
    const seconds = Math.ceil(Math.max(0, Math.min(600_000, Number(retryAfterMs) || 0)) / 1000);
    // 只凭 429 判断时说不清是限流还是额度用完，照实说两种可能。
    message = `${found.certain ? "AI 接口限流或繁忙" : "AI 接口限流或额度已用完"}，${seconds > 0 ? `请约 ${seconds} 秒后再试` : "请稍后再试"}`;
    if (!found.certain && !found.detail) message += "（HTTP 429）";
  }
  if (found.detail) message += `。接口返回：${found.detail}`;
  return Object.assign(new Error(message), {
    code: spec.code,
    aiFailureKind: found.kind,
    cooldownMs: spec.cooldownMs,
    ...(Number(status) > 0 ? { status: Number(status) } : {})
  });
}

module.exports = { classifyProviderFailure, providerFailure, providerDetail, parseProviderBody, PROVIDER_FAILURE_KINDS: KINDS };
