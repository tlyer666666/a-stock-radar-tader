const TENCENT_QUOTE = "https://qt.gtimg.cn/q=";
const TUSHARE_API = "https://api.tushare.pro";
const {
  fetchArrayBufferWithPolicy,
  fetchJsonWithPolicy
} = require("./http-client.cjs");
const { BoundedCache, credentialFingerprint } = require("./bounded-cache.cjs");
const { createServiceRuntime } = require("./service-runtime.cjs");
const tushareDailyCache = new BoundedCache({ maxEntries: 256, maxBytes: 512 * 1024, now: () => Date.now() });
const federationController = new AbortController();
const federationRuntime = createServiceRuntime({ controller: federationController });
const federationRequests = new Set();

function trackFederationRequest(factory) {
  const promise = federationRuntime.track(factory);
  const physical = Promise.resolve(promise?.drained ?? promise);
  federationRequests.add(physical);
  physical.then(() => federationRequests.delete(physical), () => federationRequests.delete(physical));
  return promise;
}

function shutdownDataFederation() {
  const stopping = federationRuntime.shutdown(new DOMException("应用正在退出，行情请求已取消", "AbortError"));
  tushareDailyCache.clear();
  return Promise.allSettled([stopping, ...federationRequests]).then(() => undefined);
}

function inferExchangeSuffix(security) {
  const thscode = String(security?.thscode || "").toUpperCase();
  if (thscode.endsWith(".SH")) return "SH";
  if (thscode.endsWith(".BJ")) return "BJ";
  if (thscode.endsWith(".SZ")) return "SZ";
  const secid = String(security?.secid || "");
  const code = String(security?.code || "");
  if (/^(?:(?:43|83|87|88)\d{4}|899\d{3}|920\d{3})$/.test(code)) return "BJ";
  if (secid.startsWith("1.")) return "SH";
  if (secid.startsWith("0.")) return "SZ";
  if (/^(?:6\d{5}|900\d{3}|5\d{5}|11[0138]\d{3})$/.test(code)) return "SH";
  return "SZ";
}

function marketPrefix(security) {
  return inferExchangeSuffix(security).toLowerCase();
}

function tushareCode(security) {
  return `${security.code}.${inferExchangeSuffix(security)}`;
}

function formatTencentTime(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (digits.length < 14) return "";
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}T${digits.slice(8, 10)}:${digits.slice(10, 12)}:${digits.slice(12, 14)}+08:00`;
}

// E-03 残留：腾讯原始字段的"没有这个观测值"（null / undefined / 空串 / 非有限数）
// 必须保持 null。旧实现直接用 Number(...)：空串 → 0、"-" → NaN，
// 于是"未知的昨收 / 涨停价 / 成交额"在下游变成 0 元参与比较（0 元昨收会让涨跌幅恒为无穷大，
// 0 元涨停价会让"是否涨停"恒真）。
function optionalNumber(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

// 带单位换算的版本：只有原值存在时才乘倍率，缺失仍是 null（不会 0 * 1e8 = 0）。
function scaledNumber(value, factor) {
  const parsed = optionalNumber(value);
  return parsed === null ? null : parsed * factor;
}

function requestPolicy(options = {}, timeoutMs = 5000) {
  const method = String(options?.method || "GET").toUpperCase();
  return {
    timeoutMs,
    retries: method === "GET" || method === "HEAD" ? 1 : 0,
    minimumGapMs: 100,
    headers: { "User-Agent": "AStockRadar/0.9" }
  };
}

async function tencentQuote(security, { signal } = {}) {
  federationRuntime.checkpoint();
  const effectiveSignal = federationRuntime.signal(signal);
  effectiveSignal.throwIfAborted();
  const startedAt = Date.now();
  const symbol = `${marketPrefix(security)}${security.code}`;
  const options = { signal: effectiveSignal, headers: { Referer: "https://gu.qq.com/" } };
  const buffer = await trackFederationRequest(() => fetchArrayBufferWithPolicy(
    `${TENCENT_QUOTE}${symbol}`,
    options,
    requestPolicy(options)
  ));
  federationRuntime.checkpoint();
  let text;
  try {
    text = new TextDecoder("gb18030").decode(buffer);
  } catch {
    text = new TextDecoder().decode(buffer);
  }
  const quoted = text.match(/="([^"]*)"/)?.[1] || "";
  const fields = quoted.split("~");
  const latestText = String(fields[3] || "");
  const latest = Number(latestText);
  const pricePrecision = latestText.includes(".")
    ? Math.min(6, latestText.split(".")[1].length)
    : 2;
  const tradeSummary = String(fields[35] || "").split("/");
  const rawAmount = Number(tradeSummary[2]);
  // 成交额优先级保持原样：先看 tradeSummary[2]（元），缺失时才回退 fields[37]（万元 × 10000）。
  const summaryAmount = Number.isFinite(rawAmount) && rawAmount > 0 ? rawAmount : null;
  const positivePrice = (raw) => {
    const parsedValue = optionalNumber(raw);
    return parsedValue !== null && parsedValue > 0 ? parsedValue : null;
  };
  const positiveScaled = (raw, scale) => {
    const parsedValue = scaledNumber(raw, scale);
    return parsedValue !== null && parsedValue > 0 ? parsedValue : null;
  };
  const stateTag = String(fields[40] || "").trim().toUpperCase();
  const isSuspended = stateTag === "S" || stateTag === "D" || stateTag === "U";
  const parsed = {
    preClose: positivePrice(fields[4]),
    open: positivePrice(fields[5]),
    high: positivePrice(fields[33]),
    low: positivePrice(fields[34]),
    volume: optionalNumber(fields[36]),
    amount: summaryAmount !== null ? summaryAmount : scaledNumber(fields[37], 10000),
    turnover: optionalNumber(fields[38]),
    volumeRatio: optionalNumber(fields[49]),
    amplitude: optionalNumber(fields[43]),
    floatMarketCap: positiveScaled(fields[44], 1e8),
    totalMarketCap: positiveScaled(fields[45], 1e8),
    limitUp: positivePrice(fields[47]),
    limitDown: positivePrice(fields[48]),
    change: optionalNumber(fields[31]),
    changePct: optionalNumber(fields[32])
  };
  // E-03：missingFields 覆盖全部价格/量能字段（以前只有 latest/changePct/turnover/amount 四项，
  // 下游无从得知 high/low/open/preClose/limitUp/limitDown 已经不成立）。
  const missingFields = Object.entries(parsed)
    .filter(([, value]) => value === null)
    .map(([field]) => field);
  // latest 是报价链的准入门槛，继续保持 fail-closed：无有效最新价直接抛错让链条接力。
  if (!Number.isFinite(latest) || latest <= 0) throw new Error("未返回有效行情");
  return {
    id: "tencent",
    name: "腾讯行情公开页",
    kind: "公开网页辅助",
    role: "交叉校验",
    enabled: true,
    ok: true,
    realtime: true,
    ...(isSuspended ? { suspended: true, tradeStatus: "suspended" } : {}),
    securityName: String(fields[1] || security.name || security.code),
    securityCode: String(fields[2] || security.code),
    pricePrecision,
    latest,
    ...parsed,
    volumeUnit: "lots",
    updatedAt: formatTencentTime(fields[30]),
    missingFields,
    latencyMs: Date.now() - startedAt,
    message: "仅作免费交叉校验，接口可用性以平台公开页面为准"
  };
}

function tableRows(json) {
  if (Number(json?.code || 0) !== 0) {
    throw new Error(json?.msg || `Tushare 错误 ${json?.code}`);
  }
  const fields = json?.data?.fields || [];
  return (json?.data?.items || []).map((item) =>
    Object.fromEntries(fields.map((field, index) => [field, item[index]]))
  );
}

async function tushareDailyQuote(security, token, { signal } = {}) {
  const effectiveSignal = federationRuntime.signal(signal);
  effectiveSignal.throwIfAborted();
  const cacheKey = `${tushareCode(security)}:${credentialFingerprint(token)}`;
  return federationRuntime.cached(
    tushareDailyCache,
    cacheKey,
    15 * 60 * 1000,
    () => fetchTushareDailyQuote(security, token),
    { signal: effectiveSignal }
  );
}

const finitePositive = value => {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
};

const finiteOptional = value => {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
};

const shanghaiCompactDate = ms => {
  const shanghai = new Date(ms + 8 * 3600_000);
  return `${shanghai.getUTCFullYear()}${String(shanghai.getUTCMonth() + 1).padStart(2, "0")}${String(shanghai.getUTCDate()).padStart(2, "0")}`;
};

async function fetchTushareDailyQuote(security, token, { signal } = {}) {
  federationRuntime.checkpoint();
  const effectiveSignal = federationRuntime.signal(signal);
  effectiveSignal.throwIfAborted();
  const startedAt = Date.now();
  const nowMs = Date.now();
  const options = {
    signal: effectiveSignal,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_name: "daily",
      token,
      params: {
        ts_code: tushareCode(security),
        start_date: shanghaiCompactDate(nowMs - 14 * 86400000),
        end_date: shanghaiCompactDate(nowMs)
      },
      fields: "ts_code,trade_date,open,high,low,close,pre_close,change,pct_chg,vol,amount"
    })
  };
  const payload = await trackFederationRequest(() => fetchJsonWithPolicy(TUSHARE_API, options, requestPolicy(options, 8000)));
  federationRuntime.checkpoint();
  const rows = tableRows(payload);
  const row = rows[0];
  if (!row) throw new Error("暂无最近日线");
  const latest = finitePositive(row.close);
  if (latest === null) throw new Error("Tushare 日线缺少有效收盘价");
  const date = String(row.trade_date || "").trim();
  return {
    id: "tushare",
    name: "Tushare Pro",
    kind: "官方令牌 · 盘后日线",
    role: "历史复核",
    enabled: true,
    ok: true,
    realtime: false,
    latest,
    preClose: finitePositive(row.pre_close),
    open: finitePositive(row.open),
    high: finitePositive(row.high),
    low: finitePositive(row.low),
    change: finiteOptional(row.change),
    changePct: finiteOptional(row.pct_chg),
    updatedAt: /^\d{8}$/.test(date)
      ? `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T15:00:00+08:00`
      : "",
    latencyMs: Date.now() - startedAt,
    message: "盘后数据，不参与盘中价格合成"
  };
}

async function settledSource(factory, fallback, signal) {
  try {
    return await factory();
  } catch (error) {
    federationRuntime.checkpoint();
    if (signal?.aborted) throw error;
    return {
      ...fallback,
      enabled: true,
      ok: false,
      message: error?.name === "AbortError" ? "请求超时" : String(error?.message || error)
    };
  }
}

async function collectAuxiliarySources(security, settings = {}, { signal } = {}) {
  federationRuntime.checkpoint();
  const effectiveSignal = federationRuntime.signal(signal);
  effectiveSignal.throwIfAborted();
  if (settings.multiSourceEnabled === false) return [];
  const tasks = [
    settledSource(
      () => tencentQuote(security, { signal: effectiveSignal }),
      {
        id: "tencent",
        name: "腾讯行情公开页",
        kind: "公开网页辅助",
        role: "交叉校验",
        realtime: true
      },
      effectiveSignal
    )
  ];
  if (settings.tushareToken) {
    tasks.push(
      settledSource(
        () => tushareDailyQuote(security, settings.tushareToken, { signal: effectiveSignal }),
        {
          id: "tushare",
          name: "Tushare Pro",
          kind: "官方令牌 · 盘后日线",
          role: "历史复核",
          realtime: false
        },
        effectiveSignal
      )
    );
  } else {
    tasks.push(Promise.resolve({
      id: "tushare",
      name: "Tushare Pro",
      kind: "官方令牌 · 盘后日线",
      role: "历史复核",
      enabled: false,
      ok: null,
      realtime: false,
      message: "未配置 Token"
    }));
  }
  return Promise.all(tasks);
}

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function extractConsensusQuoteDate(source) {
  const raw = String(source?.updatedAt || source?.quoteAt || "").trim();
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : "";
}

function buildQuoteConsensus(sources = []) {
  const rawLive = sources.filter(
    (source) =>
      source &&
      source.ok &&
      source.realtime &&
      !source.suspended &&
      source.latest !== null &&
      source.latest !== "" &&
      typeof source.latest !== "boolean" &&
      Number.isFinite(Number(source.latest)) &&
      Number(source.latest) > 0
  );
  const dated = rawLive.map(extractConsensusQuoteDate).filter(Boolean).sort();
  const newestDate = dated.at(-1) || "";
  const live = newestDate
    ? rawLive.filter((source) => {
        const d = extractConsensusQuoteDate(source);
        return !d || d === newestDate;
      })
    : rawLive;
  const prices = live.map((source) => Number(source.latest));
  const consensusPrice = median(prices);
  const spreadPct =
    prices.length >= 2 && consensusPrice
      ? ((Math.max(...prices) - Math.min(...prices)) / consensusPrice) * 100
      : 0;
  const status =
    live.length < 2 ? "单源运行" :
      spreadPct <= 0.05 ? "多源一致" :
        spreadPct <= 0.2 ? "轻微差异" : "需要复核";
  return {
    sources,
    activeCount: sources.filter((source) => source.ok).length,
    configuredCount: sources.filter((source) => source.enabled !== false).length,
    realtimeCount: live.length,
    consensusPrice,
    spreadPct,
    status,
    updatedAt: new Date().toISOString(),
    note:
      live.length >= 2
        ? "实时价格只做一致性校验，不把不同平台报价平均后替换主行情"
        : "当前仅一个实时源可用，策略仍使用所选主数据源"
  };
}

module.exports = {
  shutdownDataFederation,
  tencentQuote,
  tushareDailyQuote,
  collectAuxiliarySources,
  buildQuoteConsensus,
  marketPrefix,
  formatTencentTime,
  optionalNumber,
  scaledNumber
};
