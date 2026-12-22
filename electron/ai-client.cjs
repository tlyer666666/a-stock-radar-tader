"use strict";

/**
 * AI 助手：兼容 OpenAI Chat Completions 接口的大模型客户端（直连的模型服务，或 one-api / new-api 这类中转站）。
 * 接口地址、模型名、API Key 都在设置页填写；Key 只加密保存在本机。
 *
 * - 只走 https（本机 localhost / 127.0.0.1 允许 http，方便接本地模型）。
 * - 复用 http-client 的超时、并发和响应体字节上限。
 * - 要求模型输出 JSON；先带 response_format，接口不支持（HTTP 400）时去掉再试一次。
 * - 报错按原因分流（ai-provider-errors.cjs）：额度、令牌、模型、内容审核这些换写法也没用的不再重试；
 *   额度/令牌/模型这类「短时间内必然再失败」的，同一配置 60 秒内不再发请求（失败冷却）。
 */
const { createHash } = require("node:crypto");
const { fetchWithPolicy, fetchJsonWithPolicy, retryAfterMilliseconds } = require("./http-client.cjs");
const { providerFailure, providerDetail } = require("./ai-provider-errors.cjs");

const AI_TIMEOUT_MS = 120_000;
// 流式请求的墙钟兜底放宽到 20 分钟：真正的截停靠 consumeSseResponse 的 90 秒停滞看门狗。
const STREAM_WALL_CLOCK_MS = 20 * 60_000;
const AI_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const AI_STREAM_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const AI_MAX_ACCUMULATED_CHARS = 512 * 1024;
// 没有可识别的报错正文、只有状态码时，这几个状态码同样说明「换个时间再发也一样」：密钥、欠费、地址或模型名。
const PERMANENT_STATUS = new Set([401, 402, 403, 404]);
const PERMANENT_STATUS_COOLDOWN_MS = 60_000;

function aiError(message, code) {
  return Object.assign(new Error(message), { code });
}

/**
 * 失败冷却表：确认某个配置（接口地址 + 模型 + Key）眼下必然失败后，短时间内不再向它发请求。
 * - 只记「换个时间再发也一样失败」的原因；限流、超时、5xx、内容审核、上下文超长都不进来。
 * - 键是配置的 SHA-256 指纹：改了地址、模型或 Key 就是另一个键，立刻放行；表里不存 Key 本身。
 * - 记下的是报错的文字快照（不留 Error 对象），冷却期内原样再报一次并注明还剩几秒。
 */
function createFailureCooldown({ now = () => Date.now(), maxEntries = 32 } = {}) {
  const entries = new Map();
  return {
    /** @returns {{ remainingMs: number, failure: { message: string, code: string, status?: number, aiFailureKind?: string } } | null} */
    check(key) {
      const entry = entries.get(key);
      if (!entry) return null;
      const remainingMs = entry.until - now();
      // 系统时间被往回拨时剩余时间会超过原定时长：按已过期处理，不能让冷却变成长期封锁。
      if (!(remainingMs > 0) || remainingMs > entry.durationMs) { entries.delete(key); return null; }
      return { remainingMs, failure: entry.failure };
    },
    note(key, failure, durationMs) {
      if (!key || !(durationMs > 0)) return;
      entries.delete(key);
      entries.set(key, { until: now() + durationMs, durationMs, failure });
      while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
    },
    clear(key) { entries.delete(key); },
    reset() { entries.clear(); },
    size: () => entries.size
  };
}
// 进程内共用一张表：打分、复盘、问股各自建客户端，但对同一个配置的失败结论应该互通。
const sharedFailureCooldown = createFailureCooldown();

function configFingerprint(url, model, apiKey) {
  return createHash("sha256").update(JSON.stringify([url, model, apiKey])).digest("hex");
}

/** 设置里填的接口地址 → chat/completions 完整地址；不合法返回 null。 */
function chatCompletionsUrl(baseUrl) {
  const raw = String(baseUrl || "").trim();
  if (!raw) return null;
  let url;
  try { url = new URL(raw); } catch { return null; }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
  if (url.username || url.password) return null;
  url.search = ""; url.hash = "";
  const path = url.pathname.replace(/\/+$/, "");
  url.pathname = /\/chat\/completions$/.test(path) ? path : `${path}/chat/completions`;
  return url.href;
}

const MAX_JSON_SCAN_STEPS = 500_000;

/**
 * 按字符串状态与引号转义惰性扫描平衡 JSON 片段，避免注释里的散落括号干扰截取。
 * 使用总扫描步数预算而非硬截断起点/片段数：既不误伤正文前含多个 [趋势]/[量能]/[板块]/[风控]
 * 标签的中文回复，又能把 100KB 截断输出的最坏耗时稳定控在数毫秒内。
 */
function* extractBalancedJsonCandidates(text) {
  let steps = 0;
  for (let i = 0; i < text.length; i += 1) {
    const startCh = text[i];
    if (startCh !== "{" && startCh !== "[") continue;
    const stack = [startCh === "{" ? "}" : "]"];
    let inString = false;
    let escaped = false;
    for (let j = i + 1; j < text.length; j += 1) {
      if (++steps > MAX_JSON_SCAN_STEPS) return;
      const ch = text[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === "\"") inString = false;
        continue;
      }
      if (ch === "\"") { inString = true; continue; }
      if (ch === "{") stack.push("}");
      else if (ch === "[") stack.push("]");
      else if (ch === "}" || ch === "]") {
        if (stack[stack.length - 1] !== ch) break;
        stack.pop();
        if (stack.length === 0) {
          yield text.slice(i, j + 1);
          break;
        }
      }
    }
  }
}

/**
 * 修复大模型在长段中文 Markdown JSON 字符串里夹杂未转义半角引号（如 "反弹修复段"）或裸换行导致的语法错误。
 * 仅在标准 JSON.parse 失败时作为 O(N) 兜底运行；修复后仍须通过标准 JSON.parse 严格校验。
 */
function repairJsonStringLiterals(text) {
  if (!text || text.length > 120_000 || !text.includes("\"")) return null;
  const firstBrace = text.indexOf("{");
  const firstBracket = text.indexOf("[");
  const start = firstBrace === -1 ? firstBracket : firstBracket === -1 ? firstBrace : Math.min(firstBrace, firstBracket);
  if (start === -1) return null;
  const end = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
  if (end <= start) return null;
  const body = text.slice(start, end + 1);

  const skipWs = idx => {
    let k = idx;
    while (k < body.length) {
      const c = body[k];
      if (c === " " || c === "\t" || c === "\n" || c === "\r") k += 1;
      else break;
    }
    return k;
  };
  const isValidArrayElementStartAt = pos => {
    const ch = body[pos];
    if (ch === "\"" || ch === "{" || ch === "[" || ch === "]") return true;
    const rest = body.slice(pos, pos + 48);
    if (ch === "t" || ch === "f" || ch === "n") {
      return /^(?:true|false|null)\s*(?:,|\]|\}|$)/.test(rest);
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      return /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?\s*(?:,|\]|\}|$)/.test(rest);
    }
    return false;
  };

  const isValidQuotedKeyAt = pos => {
    if (body[pos] !== "\"") return false;
    let p = pos + 1;
    while (p < body.length) {
      const c = body[p];
      if (c === "\\") { p += 2; continue; }
      if (c === "\n" || c === "\r") return false;
      if (c === "\"") {
        const afterKey = skipWs(p + 1);
        return body[afterKey] === ":";
      }
      if (p - pos > 64) return false;
      p += 1;
    }
    return false;
  };

  const stack = [];
  let inString = false;
  let stringKind = "val";
  let escaped = false;
  let out = "";

  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (inString) {
      if (escaped) {
        escaped = false;
        out += ch;
        continue;
      }
      if (ch === "\\") {
        const nextEsc = body[i + 1];
        const validEsc = nextEsc === "\"" || nextEsc === "\\" || nextEsc === "/"
          || nextEsc === "b" || nextEsc === "f" || nextEsc === "n" || nextEsc === "r" || nextEsc === "t"
          || (nextEsc === "u" && /^[0-9a-fA-F]{4}$/.test(body.slice(i + 2, i + 6)));
        if (validEsc) {
          escaped = true;
          out += ch;
        } else {
          out += "\\\\";
        }
        continue;
      }
      if (ch === "\n") { out += "\\n"; continue; }
      if (ch === "\r") { out += "\\r"; continue; }
      if (ch === "\t") { out += "\\t"; continue; }
      const codePoint = ch.charCodeAt(0);
      if (codePoint < 0x20) {
        out += `\\u${codePoint.toString(16).padStart(4, "0")}`;
        continue;
      }
      if (ch === "\"") {
        const k = skipWs(i + 1);
        const next = body[k];
        const top = stack[stack.length - 1];
        let closesString = false;
        if (stringKind === "key") {
          closesString = next === ":";
        } else if (!top) {
          closesString = k >= body.length;
        } else if (next === top.close || k >= body.length) {
          closesString = true;
        } else if (next === ",") {
          const m = skipWs(k + 1);
          const afterComma = body[m];
          closesString = top.close === "}"
            ? (afterComma === "}" || isValidQuotedKeyAt(m))
            : isValidArrayElementStartAt(m);
        }
        if (closesString) {
          inString = false;
          if (top) top.state = stringKind === "key" ? "expectColon" : "expectCommaOrEnd";
          out += "\"";
        } else {
          out += "\\\"";
        }
        continue;
      }
      out += ch;
      continue;
    }

    if (ch === "\"") {
      const top = stack[stack.length - 1];
      inString = true;
      stringKind = top?.close === "}" && top.state === "expectKeyOrEnd" ? "key" : "val";
      out += ch;
      continue;
    }
    if (ch === "{") {
      stack.push({ close: "}", state: "expectKeyOrEnd" });
    } else if (ch === "[") {
      stack.push({ close: "]", state: "expectVal" });
    } else if (ch === "}" || ch === "]") {
      if (stack.length && stack[stack.length - 1].close === ch) {
        stack.pop();
        const parent = stack[stack.length - 1];
        if (parent && parent.state === "expectVal") parent.state = "expectCommaOrEnd";
      }
    } else if (ch === ":") {
      const top = stack[stack.length - 1];
      if (top && top.state === "expectColon") top.state = "expectVal";
    } else if (ch === ",") {
      const top = stack[stack.length - 1];
      if (top) top.state = top.close === "}" ? "expectKeyOrEnd" : "expectVal";
    }
    out += ch;
  }
  return out;
}

/** 从模型回复里取出 JSON：容忍 ```json 代码块、前后多余文字及中文正文内未转义引号。 */
function parseModelJson(text) {
  const source = String(text || "").trim();
  const fencedMatches = [...source.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map(match => match[1]);
  const candidates = [...fencedMatches, source];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try { return JSON.parse(candidate); } catch { /* 先尝试整段字符串的引号/换行修复，避免平衡扫描误切出内部子数组 */ }
    const trimmed = candidate.trim();
    const repairedWhole = (trimmed.startsWith("{") || trimmed.startsWith("[")) ? repairJsonStringLiterals(trimmed) : null;
    if (repairedWhole) {
      try { return JSON.parse(repairedWhole); } catch { /* 继续走平衡括号提取 */ }
    }
    for (const slice of extractBalancedJsonCandidates(candidate)) {
      try { return JSON.parse(slice); } catch { /* 继续尝试下一个候选 */ }
    }
    const repaired = repairedWhole || repairJsonStringLiterals(candidate);
    if (repaired) {
      try { return JSON.parse(repaired); } catch { /* 再试修复后的平衡片段 */ }
      for (const slice of extractBalancedJsonCandidates(repaired)) {
        try { return JSON.parse(slice); } catch { /* 继续尝试下一个候选 */ }
      }
    }
  }
  throw Object.assign(aiError("AI 返回的内容不是有效的 JSON，请重试或换一个模型", "AI_BAD_JSON"), { rawText: source });
}

function statusMessage(status) {
  if (status === 401 || status === 403) return "AI 接口拒绝访问：API Key 无效或没有该模型的权限";
  if (status === 404) return "AI 接口地址或模型名不正确（HTTP 404）";
  if (status === 402) return "AI 账户余额不足（HTTP 402）";
  if (status === 429) return "AI 接口限流或额度已用完，请稍后再试（HTTP 429）";
  if (status >= 500) return `AI 服务暂时不可用（HTTP ${status}）`;
  return `AI 接口返回错误（HTTP ${status}）`;
}

/** HTTP 200 但正文是报错（流里的 error 事件、非流式的 {"error":…}）：能认出原因就带分类，认不出也把原文报出来。 */
function bodyFailure(body, apiKey = "") {
  return providerFailure({ body, apiKey })
    || aiError(`AI 接口返回错误：${providerDetail({ body, apiKey }) || "未知错误"}`, "AI_PROVIDER_ERROR");
}

/** 非流式响应是不是「200 + 报错正文」：没有可用的 choices，且带 error 字段或 success:false + message。 */
function isErrorPayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  if (Array.isArray(payload.choices) && payload.choices.length) return false;
  const error = payload.error;
  if (error && (typeof error === "object" || (typeof error === "string" && error.trim()))) return true;
  return payload.success === false && typeof payload.message === "string" && Boolean(payload.message.trim());
}

/**
 * @param {{ getConfig?: Function, fetchImpl?: Function, getSignal?: Function, track?: Function, timeoutMs?: number, cooldown?: ReturnType<typeof createFailureCooldown> | null }} [options]
 * timeoutMs：单次请求超时（默认 120 秒；AI 问股给推理模型放宽）。
 * cooldown：失败冷却表。不传时真实联网的客户端用进程共用的那张；注入了 fetchImpl 的（测试）默认不启用，传 null 也是不启用。
 */
function createAiClient({ getConfig, fetchImpl, getSignal = () => undefined, track = factory => factory(), timeoutMs = AI_TIMEOUT_MS, cooldown } = {}) {
  const requestTimeoutMs = Math.max(10_000, Math.min(600_000, Number(timeoutMs) || AI_TIMEOUT_MS));
  const failureCooldown = cooldown === undefined ? (fetchImpl ? null : sharedFailureCooldown) : (cooldown || null);
  function config() {
    const raw = typeof getConfig === "function" ? getConfig() || {} : {};
    return { baseUrl: String(raw.baseUrl || "").trim(), model: String(raw.model || "").trim(), apiKey: String(raw.apiKey || "").trim() };
  }

  function isLocalLoopbackUrl(url) {
    if (!url) return false;
    try {
      const hostname = new URL(url).hostname.toLowerCase();
      return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "::1";
    } catch {
      return false;
    }
  }

  function configured() {
    const { baseUrl, model, apiKey } = config();
    const url = chatCompletionsUrl(baseUrl);
    return Boolean(url && model && (apiKey || isLocalLoopbackUrl(url)));
  }

  // 流式看门狗：90 秒没有任何字节才算停滞；每收到一个 chunk 重置。
  // 这是「停滞超时」而不是墙钟——推理模型边思考边产出不应被总时长杀掉。
  // 停滞时取消 reader 使挂起的 read() 抛出，再由 stalled 标记翻译成明确的停滞错误。
  function attachStreamWatchdog(reader) {
    let watchdog = null;
    const state = { stalled: false };
    const arm = () => {
      if (watchdog) clearTimeout(watchdog);
      watchdog = setTimeout(() => {
        state.stalled = true;
        reader.cancel(Object.assign(new Error("流式响应停滞超过 90 秒（可能是接口或网络卡死），请重试"), { name: "TimeoutError", code: "ETIMEDOUT" })).catch(() => {});
      }, 90_000);
      if (typeof watchdog.unref === "function") watchdog.unref();
    };
    const wrap = {
      async read() {
        const chunk = await reader.read();
        if (!chunk.done) arm(); // 有字节就重置看门狗；done 后不再续命，由调用方收尾
        return chunk;
      },
      cancel(reason) { if (watchdog) clearTimeout(watchdog); return reader.cancel(reason); },
      releaseLock() { if (watchdog) clearTimeout(watchdog); return reader.releaseLock(); },
      get closed() { return reader.closed; },
      state
    };
    arm();
    return wrap;
  }

  async function consumeSseResponse(response, signal, onToken, apiKey = "") {
    if (response && response.ok === false) {
      const error = new Error(`HTTP ${response.status}`);
      error.status = response.status;
      // 只有注入的传输会走到这里（默认传输在 http-client 里就按状态码抛出，并已带上 bodyText）：
      // 同样把报错正文和 Retry-After 带上，两条路径的报错识别保持一致。
      error.retryAfterMs = retryAfterMilliseconds(response, 120_000);
      try { if (typeof response.text === "function") error.bodyText = String(await response.text()).slice(0, 16 * 1024); }
      catch { /* 正文读不到不影响状态码 */ }
      throw error;
    }
    const contentType = String(response?.headers?.get?.("content-type") || "").toLowerCase();
    if (!contentType.includes("text/event-stream") || !response?.body?.getReader) {
      return response.json();
    }
    const reader = attachStreamWatchdog(response.body.getReader());
    const decoder = new TextDecoder();
    let buffer = "";
    let content = "";
    let reasoning = "";
    let sawSseEvent = false;
    let nonSseFallback = "";
    const handleLine = line => {
      const trimmed = line.trim();
      if (!trimmed) return;
      if (!trimmed.startsWith("data:")) {
        if (!sawSseEvent && nonSseFallback.length < 16 * 1024) {
          nonSseFallback += `${line}\n`;
        }
        return;
      }
      sawSseEvent = true;
      const data = trimmed.slice(5).trim();
      if (!data || data === "[DONE]") return;
      let parsed;
      try { parsed = JSON.parse(data); } catch { return; }
      // one-api/new-api 类网关在 200 状态的流里推 {"error":{"message":…}}（欠费/限流）：
      // 必须抛出原文，不能静默吞掉后报「AI 没有返回内容，请重试」让用户对着欠费故障反复付费。
      // 能认出原因的（额度、令牌、模型、审核、超长、限流）带上分类，和 HTTP 报错走同一套处理。
      if (parsed?.error && (typeof parsed.error === "object" || (typeof parsed.error === "string" && parsed.error.trim()))) {
        throw bodyFailure(parsed, apiKey);
      }
      const delta = parsed?.choices?.[0]?.delta;
      if (!delta || typeof delta !== "object") return;
      const textDelta = typeof delta.content === "string" ? delta.content : "";
      const reasonDelta = typeof delta.reasoning_content === "string"
        ? delta.reasoning_content
        : typeof delta.reasoning === "string"
          ? delta.reasoning
          : "";
      if (!textDelta && !reasonDelta) return;
      content += textDelta;
      reasoning += reasonDelta;
      if (content.length + reasoning.length > AI_MAX_ACCUMULATED_CHARS) {
        throw aiError("AI 流式返回内容过长，已中止读取", "AI_RESPONSE_TOO_LARGE");
      }
      try { onToken(textDelta, content, { reasoningDelta: reasonDelta, reasoning }); } catch { /* ignore UI progress errors */ }
    };
    const onAbort = () => {
      reader.cancel(signal?.reason ?? Object.assign(new Error("请求已取消"), { name: "AbortError" })).catch(() => {});
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
    try {
      while (true) {
        signal?.throwIfAborted();
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newlineIndex;
        while ((newlineIndex = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, newlineIndex);
          buffer = buffer.slice(newlineIndex + 1);
          handleLine(line);
        }
      }
      signal?.throwIfAborted();
      buffer += decoder.decode();
      if (buffer) {
        for (const line of buffer.split(/\r?\n/)) handleLine(line);
      }
    } catch (error) {
      try { await reader.cancel(error); } catch { /* preserve stream error */ }
      if (signal?.aborted) signal.throwIfAborted();
      if (reader.state?.stalled) {
        throw Object.assign(new Error("流式响应停滞超过 90 秒（可能是接口或网络卡死），请重试"), { name: "TimeoutError", code: "ETIMEDOUT" });
      }
      throw error;
    } finally {
      if (signal) { try { signal.removeEventListener("abort", onAbort); } catch { /* ignore */ } }
      try { reader.releaseLock(); } catch { /* already released */ }
    }
    // 停滞 cancel 也可能让 read() 返回 done 而不是抛出：循环正常退出时同样按停滞处理。
    if (reader.state?.stalled) {
      throw Object.assign(new Error("流式响应停滞超过 90 秒（可能是接口或网络卡死），请重试"), { name: "TimeoutError", code: "ETIMEDOUT" });
    }
    if (!sawSseEvent && !content && !reasoning && nonSseFallback.trim()) {
      let parsedFallback = null;
      try { parsedFallback = JSON.parse(nonSseFallback); } catch { parsedFallback = null; }
      if (parsedFallback && isErrorPayload(parsedFallback)) throw bodyFailure(parsedFallback, apiKey);
      if (parsedFallback && Array.isArray(parsedFallback.choices)) return parsedFallback;
    }
    return { choices: [{ message: { content, ...(reasoning ? { reasoning_content: reasoning } : {}) } }] };
  }

  async function post(url, apiKey, body, signal, onToken) {
    signal?.throwIfAborted();
    const authHeader = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
    if (body?.stream && typeof onToken === "function") {
      if (fetchImpl) {
        const response = await track(() => fetchImpl(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...authHeader, Accept: "text/event-stream, application/json" },
          body: JSON.stringify(body),
          redirect: "error",
          signal
        }));
        signal?.throwIfAborted();
        return track(() => consumeSseResponse(response, signal, onToken, apiKey));
      }
      const response = await track(() => fetchWithPolicy(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeader, Accept: "text/event-stream, application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        streamResponse: true,
        signal
      }, { timeoutMs: STREAM_WALL_CLOCK_MS, retries: 0, maxResponseBytes: AI_STREAM_MAX_RESPONSE_BYTES, captureErrorBody: true }));
      signal?.throwIfAborted();
      return track(() => consumeSseResponse(response, signal, onToken, apiKey));
    }
    const response = await track(() => (fetchImpl || fetchJsonWithPolicy)(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeader },
      body: JSON.stringify(body),
      // 不跟随重定向：带着 API Key 的请求不能被转到别的地址。
      redirect: "error",
      signal
    }, { timeoutMs: requestTimeoutMs, retries: 0, maxResponseBytes: AI_MAX_RESPONSE_BYTES, headers: { Accept: "application/json" }, captureErrorBody: true }));
    signal?.throwIfAborted();
    // The default JSON transport owns the source body through cancellation.
    // An injected transport retains the Response contract used by callers.
    return fetchImpl ? track(() => response.json()) : response;
  }

  /** 冷却期内的再次请求：原样报出上次确认的原因，注明还要等多久、怎样可以马上重试。不发任何请求。 */
  function cooldownRejection(hit) {
    const seconds = Math.max(1, Math.ceil(hit.remainingMs / 1000));
    const { message, code, status, aiFailureKind } = hit.failure;
    return Object.assign(
      aiError(`${String(message).replace(/[。.\s]+$/, "")}。${seconds} 秒内不再重复请求；修改接口地址、模型名或 Key，或在设置里点「测试连接」可以立即重试`, code),
      { cooldown: true, ...(status ? { status } : {}), ...(aiFailureKind ? { aiFailureKind } : {}) }
    );
  }

  /**
   * 发一轮对话，返回模型文本（json=true 时返回解析后的对象）。
   * 多轮对话时传 messages（[{ role: "user" | "assistant", content }]），代替 user。
   * bypassCooldown：不看失败冷却、一定真的发一次请求（设置页「测试连接」用）；结果仍会更新冷却表。
   * @param {{ system: string, user?: string, messages?: Array<{role: string, content: string}>, json?: boolean, temperature?: number, maxTokens?: number, signal?: AbortSignal, onToken?: Function, bypassCooldown?: boolean }} options
   */
  async function chat({ system, user, messages, json = true, temperature = 0.3, maxTokens = 3000, signal, onToken, bypassCooldown = false } = {}) {
    const signals = [...new Set([getSignal(), signal].filter(Boolean))];
    signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
    signal?.throwIfAborted();
    const { baseUrl, model, apiKey } = config();
    const url = chatCompletionsUrl(baseUrl);
    if (!url) throw aiError("请先在「设置 → AI 助手」填写 https 开头的接口地址", "AI_NOT_CONFIGURED");
    if (!model) throw aiError("请先在「设置 → AI 助手」填写模型名称", "AI_NOT_CONFIGURED");
    if (!apiKey && !isLocalLoopbackUrl(url)) throw aiError("请先在「设置 → AI 助手」填写 API Key", "AI_NOT_CONFIGURED");
    const cooldownKey = failureCooldown ? configFingerprint(url, model, apiKey) : "";
    if (failureCooldown && bypassCooldown !== true) {
      const hit = failureCooldown.check(cooldownKey);
      if (hit) throw cooldownRejection(hit);
    }
    // 报出去之前的统一收口：报错文字里万一原样带着这次用的 Key（个别接口会回显）先抹掉；
    // cooldownMs > 0 的记进冷却表。
    const fail = (error, cooldownMs = 0) => {
      if (apiKey.length >= 8 && error && typeof error === "object") {
        for (const field of ["message", "stack", "bodyText"]) {
          try {
            if (typeof error[field] === "string" && error[field].includes(apiKey)) {
              error[field] = error[field].split(apiKey).join("***");
            }
          } catch { /* message 等属性只读（DOMException）时保持原样 */ }
        }
      }
      if (failureCooldown && cooldownMs > 0) {
        failureCooldown.note(cooldownKey, {
          message: String(error?.message || ""), code: String(error?.code || "AI_HTTP"),
          ...(Number(error?.status) > 0 ? { status: Number(error.status) } : {}),
          ...(error?.aiFailureKind ? { aiFailureKind: error.aiFailureKind } : {})
        }, cooldownMs);
      }
      return error;
    };
    const turns = Array.isArray(messages) && messages.length
      ? messages.filter(item => item && (item.role === "user" || item.role === "assistant")).map(item => ({ role: item.role, content: String(item.content || "") }))
      : [{ role: "user", content: String(user || "") }];
    const useStream = typeof onToken === "function";
    const base = { model, temperature, max_tokens: maxTokens, stream: useStream,
      messages: [{ role: "system", content: String(system || "") }, ...turns] };
    // 依次尝试：带 JSON 输出格式 → 去掉输出格式 → 降级非流式最小请求（部分模型拒绝 stream / temperature / response_format）。
    // 只有「参数不被接受」的 HTTP 400 才换下一种写法；报错正文认得出原因的按原因处理（见下），其他错误直接报出。
    const attempts = [
      ...(json ? [{ ...base, response_format: { type: "json_object" } }] : []),
      base,
      { model, stream: false, messages: base.messages }
    ];
    let payload;
    for (let index = 0; index < attempts.length; index += 1) {
      signal?.throwIfAborted();
      try {
        payload = await post(url, apiKey, attempts[index], signal, attempts[index].stream ? onToken : undefined);
        // 个别中转站对非流式请求也用「HTTP 200 + {"error":…}」报错：和流里的 error 事件一样处理，
        // 不能落到后面变成「AI 没有返回内容，请重试」。
        if (isErrorPayload(payload)) throw bodyFailure(payload, apiKey);
        break;
      } catch (error) {
        signal?.throwIfAborted();
        const status = Number(error?.status) || 0;
        // 流里的 error 事件在抛出时已经分好类；HTTP 报错在这里按状态码 + 报错正文识别。
        const failure = error?.aiFailureKind
          ? error
          : providerFailure({ status, bodyText: error?.bodyText, retryAfterMs: error?.retryAfterMs, apiKey });
        if (failure) {
          // 上下文超长：中间那次（只是去掉输出格式）必然同样失败，直接跳到最后的最精简请求——
          // 它不带 max_tokens，「正文 + 预留输出」超限的情况能成功；连它也超长才报出来。
          if (failure.aiFailureKind === "context" && index < attempts.length - 1) { index = attempts.length - 2; continue; }
          // 额度、令牌、模型、内容审核、限流：换请求写法结果一样，不再重试；前三种进冷却。
          throw fail(failure, failure.cooldownMs);
        }
        if (status === 400 && index < attempts.length - 1) continue;
        // 已带明确应用级错误码（超时停滞、响应过大、内容非法、公网限制、队列满等）原样上抛，
        // 系统级底层网络异常码（ECONNREFUSED / ENOTFOUND / ECONNRESET 等）落入下方包装成 AI_HTTP。
        if (typeof error?.code === "string" && /^(?:AI_[A-Z0-9_]+|RESPONSE_TOO_LARGE|QUEUE_(?:FULL|TIMEOUT)|PUBLIC_IP_REQUIRED|INVALID_CONTENT_ENCODING)$/.test(error.code)) throw fail(error);
        if (error?.name === "TimeoutError" || error?.code === "ETIMEDOUT") throw error;
        // 连上了但回来的不是 JSON（常见于地址填成了中转站的网页地址）：这不是「连接失败」。
        if (error?.name === "SyntaxError") {
          throw aiError("AI 接口返回的内容不是 JSON；如果一直这样，请检查 AI 配置里的接口地址（中转站的地址一般以 /v1 结尾）", "AI_BAD_RESPONSE");
        }
        const detail = status ? providerDetail({ bodyText: error?.bodyText, apiKey }) : "";
        const summary = status ? statusMessage(status) : `AI 接口连接失败：${error?.message || error}`;
        throw fail(
          Object.assign(aiError(detail ? `${summary}。接口返回：${detail}` : summary, "AI_HTTP"), status ? { status } : {}),
          PERMANENT_STATUS.has(status) ? PERMANENT_STATUS_COOLDOWN_MS : 0
        );
      }
    }
    signal?.throwIfAborted();
    // 请求成功说明这个配置是通的：清掉之前的失败结论（「测试连接」通过，或并发的另一个请求成功）。
    failureCooldown?.clear(cooldownKey);
    const message = payload?.choices?.[0]?.message;
    const content = message?.content;
    const reasoning = typeof message?.reasoning_content === "string" ? message.reasoning_content.trim()
      : typeof message?.reasoning === "string" ? message.reasoning.trim() : "";
    if (typeof content !== "string" || !content.trim()) {
      if (reasoning) throw aiError("AI 思考过程超出输出上限，未生成最终回答，请重试或切换非推理模型", "AI_EMPTY");
      throw aiError("AI 没有返回内容，请重试", "AI_EMPTY");
    }
    return json ? parseModelJson(content) : content.trim();
  }

  return { configured, chat, model: () => config().model };
}

module.exports = { createAiClient, chatCompletionsUrl, parseModelJson, repairJsonStringLiterals, createFailureCooldown, sharedFailureCooldown };
