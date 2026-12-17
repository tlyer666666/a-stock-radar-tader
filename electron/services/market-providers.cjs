"use strict";
// 行情检索、三路实时报价接力、历史日K线多源容灾通道（从 services/backtest.cjs 提取）。
const { sharedMarketSourceHealth } = require("../market-source-health.cjs");
const { fetchArrayBufferWithPolicy } = require("../http-client.cjs");
const thsOfficial = require("../ths-quote.cjs");
const { BoundedCache, credentialFingerprint } = require("../bounded-cache.cjs");
const thsFreeMarket = require("../ths-free-market.cjs");
const { createFuyaoQuoteSource } = require("../fuyao-quote.cjs");
const { tencentQuote } = require("../data-federation.cjs");
const { fuyaoThscode, isIndexSecurity, fuyaoHistorySupports } = require("../fuyao-client.cjs");
const { shanghaiClock, validDate, createTradingCalendar } = require("../trend-trading-calendar.cjs");
const { beijingCompactDate } = require("../market-time-rules.cjs");
const { isBseAshareCode } = require("../price-limit-rules.cjs");
const { withThsAccessToken, thsProviderError } = require("../ths-token-manager.cjs");
const _runtime = require("./runtime.cjs");
const { serviceController, serviceRuntime, securitySearchCache, fuyao, historyCache } = _runtime;
function isConvertibleBondCode(...args) { return _runtime.isConvertibleBondCode(...args); }
function canonicalSecurityIdentifiers(...args) { return _runtime.canonicalSecurityIdentifiers(...args); }
function hasIdentifierValue(...args) { return _runtime.hasIdentifierValue(...args); }
function matchesCanonicalIdentifier(...args) { return _runtime.matchesCanonicalIdentifier(...args); }
function trackServiceRequest(...args) { return _runtime.trackServiceRequest(...args); }
function serviceSignal(...args) { return _runtime.serviceSignal(...args); }
function isAStockCode(...args) { return _runtime.isAStockCode(...args); }
function fetchJson(...args) { return _runtime.fetchJson(...args); }
function toSecurity(...args) { return _runtime.toSecurity(...args); }
function fetchJsonWithCurl(...args) { return _runtime.fetchJsonWithCurl(...args); }
function curlFallbackEnabled(...args) { return _runtime.curlFallbackEnabled(...args); }

const THS_BASE = "https://quantapi.51ifind.com/api/v1";
const EAST_QUOTE = "https://push2.eastmoney.com/api/qt";
const EAST_HISTORY = "https://push2his.eastmoney.com/api/qt";
const marketSourceHealth = sharedMarketSourceHealth;
const dailyBarCalendar = createTradingCalendar();

function eastPriceFromRaw(value, precision = 2) {
  const numeric = Number(value);
  const digits = Number(precision);
  if (value === null || value === undefined || value === "" || !Number.isFinite(numeric)) return null;
  const safePrecision =
    Number.isInteger(digits) && digits >= 0 && digits <= 6 ? digits : 2;
  return numeric / (10 ** safePrecision);
}

function searchableAssetType(item = {}) {
  const classify = String(item.Classify || "");
  const code = String(item.Code || "");
  const name = String(item.Name || "");
  if (classify === "AStock") return "stock";
  if (classify === "Fund" && /ETF/i.test(name) && /^\d{6}$/.test(code)) return "etf";
  if (
    classify === "Bond" &&
    /^\d{6}$/.test(code) &&
    (isConvertibleBondCode(code) || /转债|可转债/i.test(name))
  ) {
    return "convertibleBond";
  }
  return null;
}

function normalizeSearchSecurity(item = {}) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const assetType = searchableAssetType(item);
  if (!assetType) return null;
  const code = String(item.Code || "");
  let identifiers;
  try {
    identifiers = canonicalSecurityIdentifiers(code, assetType);
  } catch {
    return null;
  }
  const expectedMktNum = identifiers.exchange === "SH" ? "1" : "0";
  if (
    (hasIdentifierValue(item.MktNum) && String(item.MktNum) !== expectedMktNum) ||
    !matchesCanonicalIdentifier(item.QuoteID, identifiers.secid) ||
    !matchesCanonicalIdentifier(item.secid, identifiers.secid) ||
    !matchesCanonicalIdentifier(
      item.thscode ?? item.ThsCode ?? item.THSCODE,
      identifiers.thscode,
      true
    )
  ) {
    return null;
  }
  const assetLabel =
    assetType === "etf" ? "ETF" :
      assetType === "convertibleBond" ? "可转债" :
        item.SecurityTypeName || "A股";
  return {
    code,
    name: String(item.Name || code),
    secid: identifiers.secid,
    thscode: identifiers.thscode,
    marketName: assetLabel,
    assetType,
    defaultVisible: assetType === "stock"
  };
}

function assetTypeFromExactCode(code = "") {
  const normalized = String(code);
  if (/^(?:5\d{5}|159\d{3}|16\d{4}|18[04]\d{3})$/.test(normalized)) return "etf";
  if (isConvertibleBondCode(normalized)) return "convertibleBond";
  return null;
}

async function directSearchAsset(code) {
  const assetType = assetTypeFromExactCode(code);
  if (!assetType) return null;
  const shanghai =
    assetType === "etf" ? String(code).startsWith("5") : /^(110|111|113|118)/.test(code);
  const marketName = assetType === "etf" ? "ETF" : "可转债";
  const security = {
    code,
    name: code,
    secid: `${shanghai ? 1 : 0}.${code}`,
    thscode: `${code}.${shanghai ? "SH" : "SZ"}`,
    marketName,
    assetType,
    defaultVisible: false
  };
  const { quote } = await publicQuoteWithFallback(security, 5000);
  if (!quote?.name || String(quote.name) === code) return null;
  return { ...security, name: quote.name };
}

function isRiskStockName(name = "") {
  const normalized = String(name).replace(/\s+/g, "").toUpperCase();
  return normalized.includes("ST") || normalized.includes("退");
}

async function searchSecurities(query) {
  const text = String(query || "").trim();
  if (!text) return [];
  return serviceRuntime.cached(securitySearchCache, text.toLowerCase(), 5 * 60 * 1000,
    () => loadSecuritySuggestions(text), { shouldCache: rows => rows.length > 0 && !rows.partial });
}

/**
 * 同花顺搜索联想（news.10jqka.com.cn 键盘精灵 JSONP）。
 * 响应形如 jsonp([["1||600519 贵州茅台 股票", …], [基金…], ["24||123288 隆新转债 债券"]])：
 * 第 1 组为股票，第 3 组为债券。2026-10-23 实测 ETF 查不到，ETF 由东方财富搜索应急。
 */
async function thsSearchSuggestions(text) {
  const url = `https://news.10jqka.com.cn/public/index_keyboard_${encodeURIComponent(text)}_stock,fund,bond_20_jsonp.html`;
  // 实测该接口稳定需要 3.2~3.9 秒：原来 3.5 秒超时 + 重试一次，经常两次都卡在超时边缘，
  // 7 秒后返回空，导致可转债 / 北交所搜不到。改为单次 6 秒（常用 A 股与 ETF 由腾讯联想秒出）。
  const bytes = await Promise.resolve().then(() => serviceRuntime.track(() => trackServiceRequest(fetchArrayBufferWithPolicy(url, {
    signal: serviceSignal(), headers: { ...thsOfficial.thsHeaders("https://www.10jqka.com.cn/"), Accept: "*/*" }
  }, { timeoutMs: 6000, retries: 0, minimumGapMs: 80, maxResponseBytes: 256 * 1024 }))));
  const groups = thsOfficial.unwrapJsonp(new TextDecoder("utf-8").decode(bytes));
  if (!Array.isArray(groups)) throw new Error("同花顺搜索响应格式异常");
  const out = [];
  const seen = new Set();
  for (const entry of groups.flat()) {
    const match = String(entry || "").match(/^\d+\|\|(\d{6})\s+(.+?)\s+(股票|债券)$/);
    if (!match || seen.has(match[1])) continue;
    const [, code, name, kind] = match;
    const assetType = kind === "债券" ? (isConvertibleBondCode(code) ? "convertibleBond" : "") : (isAStockCode(code) ? "stock" : "");
    if (!assetType) continue;
    let identifiers;
    try { identifiers = canonicalSecurityIdentifiers(code, assetType); } catch { continue; }
    seen.add(code);
    out.push({ code, name, secid: identifiers.secid, thscode: identifiers.thscode,
      marketName: assetType === "convertibleBond" ? "可转债" : "A股", assetType, defaultVisible: assetType === "stock", source: "ths" });
  }
  return out;
}

/**
 * 腾讯证券键盘精灵（smartbox.gtimg.cn）：实测 50~300ms 返回，覆盖沪深 A 股（含科创/创业）与 ETF，
 * 但不含北交所和可转债 —— 这两类仍由同花顺联想补齐。响应形如
 * v_hint="sz~300750~\u5b81\u5fb7\u65f6\u4ee3~ndsd~GP-A^sh~510300~...~ETF"。
 */
async function tencentSearchSuggestions(text) {
  const url = `https://smartbox.gtimg.cn/s3/?v=2&q=${encodeURIComponent(text)}&t=all&c=1`;
  const bytes = await Promise.resolve().then(() => serviceRuntime.track(() => trackServiceRequest(fetchArrayBufferWithPolicy(url, {
    signal: serviceSignal(), headers: { "User-Agent": "Mozilla/5.0", Accept: "*/*" }
  }, { timeoutMs: 2500, retries: 0, maxResponseBytes: 128 * 1024 }))));
  const match = new TextDecoder("utf-8").decode(bytes).match(/v_hint="([^"]*)"/);
  if (!match) throw new Error("腾讯搜索响应格式异常");
  const out = [];
  const seen = new Set();
  for (const entry of match[1].split("^")) {
    const [market, code, rawName, , type] = entry.split("~");
    if (!/^(sh|sz)$/.test(String(market)) || !/^\d{6}$/.test(String(code)) || seen.has(code)) continue;
    const assetType = /^GP-A/.test(String(type)) ? (isAStockCode(code) ? "stock" : "") : type === "ETF" ? "etf" : "";
    if (!assetType) continue;
    let name = String(rawName || code);
    try { name = JSON.parse(`"${name.replace(/"/g, "")}"`); } catch { /* 保留原始名称 */ }
    let identifiers;
    try { identifiers = canonicalSecurityIdentifiers(code, assetType); } catch { continue; }
    if ((identifiers.exchange === "SH") !== (market === "sh")) continue;
    seen.add(code);
    out.push({ code, name, secid: identifiers.secid, thscode: identifiers.thscode,
      marketName: assetType === "etf" ? "ETF" : "A股", assetType, defaultVisible: assetType === "stock", source: "tencent" });
  }
  return out;
}

const SEARCH_THS_GRACE_MS = 450;

function rankSuggestions(rows, text) {
  const order = { stock: 0, etf: 1, convertibleBond: 2 };
  return rows
    .sort((left, right) => {
      const exactLeft = left.code === text ? 1 : 0;
      const exactRight = right.code === text ? 1 : 0;
      if (exactLeft !== exactRight) return exactRight - exactLeft;
      return (order[left.assetType] ?? 9) - (order[right.assetType] ?? 9);
    })
    .slice(0, 12);
}

async function loadSecuritySuggestions(text) {
  // 腾讯（快，A 股 + ETF）与同花顺（慢 3s 左右，A 股 + 可转债 + 北交所）并发查询：
  // 腾讯先有结果时只再给同花顺一个很短的宽限期合并可转债，避免全局搜索每次卡 3 秒以上；
  // 两者都没有结果时，六位代码仍可直接按行情接口识别 ETF / 可转债。
  const notRisk = item => item.assetType !== "stock" || !isRiskStockName(item.name);
  const thsTask = thsSearchSuggestions(text).then(rows => rows.filter(notRisk), () => null);
  const tencentRows = await tencentSearchSuggestions(text).then(rows => rows.filter(notRisk), () => []);
  let thsRows = null;
  let thsPending = false;
  if (tencentRows.length) {
    const graceTimer = { id: null };
    thsRows = await Promise.race([
      thsTask,
      new Promise(resolve => { graceTimer.id = setTimeout(() => { thsPending = true; resolve(null); }, SEARCH_THS_GRACE_MS); })
    ]);
    clearTimeout(graceTimer.id);
  } else {
    thsRows = await thsTask;
  }
  serviceRuntime.checkpoint();
  const merged = [];
  const seen = new Set();
  for (const row of [...(thsRows || []), ...tencentRows]) {
    if (seen.has(row.code)) continue;
    seen.add(row.code);
    merged.push(row);
  }
  if (merged.length) {
    const ranked = rankSuggestions(merged, text);
    // 同花顺还没回来时结果可能缺可转债：照常返回，但不进 5 分钟缓存，下次搜索再补齐。
    if (thsPending) Object.defineProperty(ranked, "partial", { value: true, enumerable: false });
    return ranked;
  }
  // 东方财富搜索联想（searchapi.eastmoney.com）2026-12 起只返回通行证账号、不再返回证券列表，
  // 已不作为兜底；六位代码仍可直接按行情接口识别 ETF / 可转债。
  if (!/^\d{6}$/.test(text)) return [];
  const direct = await directSearchAsset(text).catch(() => null);
  return direct ? [direct] : [];
}

function securityLookupKey(value = "") {
  return String(value).replace(/\s+/g, "").toUpperCase();
}

async function resolveBacktestSecurity(input, search = searchSecurities) {
  const explicit = input && typeof input === "object" ? input : null;
  const explicitCode = explicit?.code === undefined
    ? ""
    : String(explicit.code);
  if (explicitCode) {
    if (!/^\d{6}$/.test(explicitCode)) {
      throw new Error("Backtest security code must be exactly 6 digits");
    }
    if (explicit.assetType && explicit.assetType !== "stock") {
      throw new Error("回测仅支持A股股票，不支持ETF、可转债或其他证券");
    }
    if (!isAStockCode(explicitCode)) {
      throw new Error(`“${explicitCode}”不是可回测的A股股票代码`);
    }
    return toSecurity({ ...explicit, code: explicitCode, assetType: "stock" });
  }

  const text = String(explicit?.name ?? input ?? "").trim();
  if (!text) {
    throw new Error("请输入股票名称或6位A股代码");
  }
  const directCode = text.match(/^(\d{6})(?:\.(?:SH|SZ|BJ))?$/i)?.[1] || "";
  if (directCode) {
    if (!isAStockCode(directCode)) {
      throw new Error(`“${directCode}”不是可回测的A股股票代码`);
    }
    return toSecurity(directCode);
  }

  const rows = await search(text);
  const uniqueStocks = [
    ...(Array.isArray(rows) ? rows : []).reduce((byCode, item) => {
      const code = String(item?.code || "");
      if (
        item?.assetType === "stock" &&
        isAStockCode(code) &&
        !isRiskStockName(item?.name) &&
        !byCode.has(code)
      ) {
        byCode.set(code, item);
      }
      return byCode;
    }, new Map()).values()
  ];
  const lookupKey = securityLookupKey(text);
  const exactMatches = uniqueStocks.filter(
    (item) => securityLookupKey(item.name) === lookupKey
  );
  const candidates = exactMatches.length ? exactMatches : uniqueStocks;
  if (candidates.length === 1) {
    return toSecurity({ ...candidates[0], assetType: "stock" });
  }
  if (!candidates.length) {
    throw new Error(`未找到“${text}”对应的A股，请输入完整股票名称或6位代码`);
  }
  const choices = candidates
    .slice(0, 6)
    .map((item) => `${item.name}（${item.code}）`)
    .join("、");
  throw new Error(
    `“${text}”对应多只A股：${choices}；请改用完整名称或6位代码`
  );
}

// Preserve quote completeness before legacy numeric defaults erase the
// distinction between a real zero and an absent provider field.
function missingMonitorQuoteFields(values, upstream = []) {
  const prior = new Set(Array.isArray(upstream) ? upstream : []);
  return ["latest", "changePct", "turnover", "amount"].filter((field) => {
    const value = values[field];
    return prior.has(field) ||
      !["number", "string"].includes(typeof value) ||
      (typeof value === "string" && !value.trim()) ||
      !Number.isFinite(Number(value));
  });
}

const EAST_MARKET_STATUS_MAP = Object.freeze({
  1: { marketStatus: "集合竞价", suspended: false },
  2: { marketStatus: "交易中", suspended: false },
  3: { marketStatus: "午间休市", suspended: false },
  4: { marketStatus: "已收盘", suspended: false },
  5: { marketStatus: "停牌", suspended: true },
  6: { marketStatus: "退市", suspended: true },
  10: { marketStatus: "盘前交易", suspended: false },
  11: { marketStatus: "盘后交易", suspended: false }
});

function parseExplicitSuspendedStatus(status) {
  if (typeof status === "boolean") return status;
  const text = String(status || "").trim();
  if (!text) return null;
  if (/^(?:suspended|delisted|halted)$/i.test(text) || /停牌|暂停交易|暂停上市/.test(text)) return true;
  if (/^(?:trading|open|closed|normal)$/i.test(text) || /交易|竞价|盘中|闭市|收盘|休市|午间|午休|未开盘|盘后|正常|开市/.test(text)) return false;
  return null;
}

function normalizeQuoteIsoTimestamp(value) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return new Date(value < 1e12 ? value * 1000 : value).toISOString();
  }
  const text = String(value || "").trim();
  if (!text) return "";
  if (/^\d{14}$/.test(text)) {
    return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}T${text.slice(8, 10)}:${text.slice(10, 12)}:${text.slice(12, 14)}+08:00`;
  }
  const localMatch = text.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)$/);
  if (localMatch) {
    const timePart = localMatch[2].length === 5 ? `${localMatch[2]}:00` : localMatch[2];
    return `${localMatch[1]}T${timePart}+08:00`;
  }
  if (/(?:Z|[+-]\d{2}:\d{2})$/.test(text) && Number.isFinite(Date.parse(text))) {
    return text;
  }
  return "";
}

async function eastQuote(security, timeoutMs = 12000) {
  const fields =
    "f43,f44,f45,f46,f47,f48,f50,f51,f52,f57,f58,f59,f60,f86,f116,f117,f127,f168,f169,f170,f171,f292";
  const json = await fetchJson(
    `${EAST_QUOTE}/stock/get?secid=${encodeURIComponent(String(security.secid))}&fields=${fields}`,
    {},
    timeoutMs
  );
  const d = json.data;
  if (!d) throw new Error("未找到股票行情");
  const rawPrecision = Number(d.f59);
  const pricePrecision =
    Number.isInteger(rawPrecision) && rawPrecision >= 0 && rawPrecision <= 6
      ? rawPrecision
      : 2;
  const price = (value) => eastPriceFromRaw(value, pricePrecision);
  const percent = (value) =>
    finiteOrNull(value) === null ? null : Number(value) / 100;
  // E-01：f43 是"最新价"。东方财富在盘前 / 停牌 / 无成交 / 接口降级时会返回 0 或缺字段，
  // 那不是"真实价格为 0"，而是"没有可用报价"。以前这里照样返回 latest=0 且
  // missingFields=[]，下游会把一次数据缺失当成有效行情（健康度还记成功）。
  // 现在改为抛可分类错误，让报价链正常接力。
  // 注意：f168(换手率) / f170(涨跌幅) / f48(成交额) 的 0 是合法值，不在此处拦截。
  const latestPrice = price(d.f43);
  if (latestPrice === null || !(latestPrice > 0)) {
    throw Object.assign(new Error("东方财富无有效最新价（f43 缺失或非正数，不能当作 0 元行情）"), {
      code: "EAST_NO_PRICE",
      provider: "eastmoney"
    });
  }
  const statusCode = finiteOrNull(d.f292);
  const mappedStatus = statusCode !== null && Object.hasOwn(EAST_MARKET_STATUS_MAP, statusCode)
    ? EAST_MARKET_STATUS_MAP[statusCode]
    : null;
  const suspended = typeof d.suspended === "boolean"
    ? d.suspended
    : mappedStatus
      ? mappedStatus.suspended
      : parseExplicitSuspendedStatus(d.tradeStatus ?? d.marketStatus);
  const marketStatus = mappedStatus
    ? mappedStatus.marketStatus
    : String(d.marketStatus || "");
  return {
    code: d.f57,
    name: d.f58,
    ...(Number.isFinite(Number(d.f86)) && Number(d.f86) > 0 && Number(d.f86) < 8640000000000 ? { quoteAt: new Date(Number(d.f86) * 1000).toISOString() } : {}),
    ...(marketStatus ? { marketStatus } : {}),
    ...(suspended !== null ? { suspended } : {}),
    secid: security.secid,
    thscode: security.thscode,
    assetType: security.assetType || "stock",
    assetLabel: security.marketName || "A股",
    pricePrecision,
    latest: latestPrice,
    high: price(d.f44),
    low: price(d.f45),
    open: price(d.f46),
    volume: finiteOrNull(d.f47),
    volumeUnit: "lots",
    amount: finiteOrNull(d.f48),
    volumeRatio: percent(d.f50),
    limitUp: price(d.f51),
    limitDown: price(d.f52),
    preClose: price(d.f60),
    totalMarketCap: optionalQuoteNumber(d.f116),
    floatMarketCap: optionalQuoteNumber(d.f117),
    industry: d.f127 || "未分类",
    turnover: percent(d.f168),
    change: price(d.f169),
    changePct: percent(d.f170),
    amplitude: percent(d.f171),
    source: "eastmoney",
    missingFields: missingMonitorQuoteFields({
      latest: d.f43, changePct: d.f170, turnover: d.f168, amount: d.f48
    })
  };
}

// E-03：缺失的数值字段一律输出 null，绝不输出 0。
// 以前这里把 NaN / undefined / "" 全部折成 0，于是"未知的涨停价"变成"涨停价 0 元"、
// "未知的日内位置"退化成固定值，下游再也分不清"真的 0"与"源上没有这个字段"。
const TENCENT_TRACKED_FIELDS = Object.freeze([
  "latest", "high", "low", "open", "preClose", "limitUp", "limitDown",
  "volume", "amount", "change", "changePct", "turnover", "amplitude"
]);

function optionalQuoteNumber(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeTencentQuote(security, quote = {}) {
  const rawPrecision = Number(quote.pricePrecision);
  const pricePrecision =
    Number.isInteger(rawPrecision) && rawPrecision >= 0 && rawPrecision <= 6
      ? rawPrecision
      : 2;
  const quoteAt = normalizeQuoteIsoTimestamp(quote.quoteAt ?? quote.updatedAt);
  const suspended = typeof quote.suspended === "boolean"
    ? quote.suspended
    : parseExplicitSuspendedStatus(quote.tradeStatus ?? quote.marketStatus);
  const normalized = {
    code: String(quote.securityCode || security.code),
    name: String(quote.securityName || security.name || security.code),
    secid: security.secid,
    thscode: security.thscode,
    assetType: security.assetType || "stock",
    assetLabel: security.marketName || "A股",
    pricePrecision,
    latest: optionalQuoteNumber(quote.latest),
    high: optionalQuoteNumber(quote.high),
    low: optionalQuoteNumber(quote.low),
    open: optionalQuoteNumber(quote.open),
    volume: optionalQuoteNumber(quote.volume),
    volumeUnit: "lots",
    amount: optionalQuoteNumber(quote.amount),
    volumeRatio: optionalQuoteNumber(quote.volumeRatio),
    limitUp: optionalQuoteNumber(quote.limitUp),
    limitDown: optionalQuoteNumber(quote.limitDown),
    preClose: optionalQuoteNumber(quote.preClose),
    totalMarketCap: optionalQuoteNumber(quote.totalMarketCap),
    floatMarketCap: optionalQuoteNumber(quote.floatMarketCap),
    industry: String(security.industry || "未分类"),
    turnover: optionalQuoteNumber(quote.turnover),
    change: optionalQuoteNumber(quote.change),
    changePct: optionalQuoteNumber(quote.changePct),
    amplitude: optionalQuoteNumber(quote.amplitude),
    updatedAt: String(quote.updatedAt || quoteAt || ""),
    ...(quoteAt ? { quoteAt } : {}),
    ...(suspended !== null ? { suspended } : {}),
    ...(quote.tradeStatus ? { tradeStatus: String(quote.tradeStatus) } : {}),
    ...(quote.marketStatus ? { marketStatus: String(quote.marketStatus) } : {}),
    source: "tencent"
  };
  // 缺失清单覆盖全部价格/量能字段。上游（data-federation）声明的缺失项只保留本模块
  // 认得的键，避免把任意字符串透传给渲染层。
  const upstream = Array.isArray(quote.missingFields) ? quote.missingFields : [];
  const missing = new Set(upstream.filter((field) => TENCENT_TRACKED_FIELDS.includes(field)));
  // 上游已声明缺失的字段，即使被上游折成 0 也要还原成 null，避免"0 元涨停价"。
  for (const field of missing) normalized[field] = null;
  for (const field of TENCENT_TRACKED_FIELDS) {
    if (normalized[field] === null) missing.add(field);
  }
  return {
    ...normalized,
    missingFields: TENCENT_TRACKED_FIELDS.filter((field) => missing.has(field))
  };
}

// ---------------------------------------------------------------------------
// 个股实时报价：三路接力 + 熔断（见 market-source-health.cjs）
//
//   marketQuoteChain        同花顺免费行情 → 东方财富 → 腾讯   （默认，未配置 QuantAPI 时）
//   publicQuoteWithFallback 东方财富 → 腾讯 → 同花顺免费行情   （显式选择东方财富、或 QuantAPI 失败后）
//
// 每一路失败都记入健康度；连续失败的线路熔断一段时间，避免每轮轮询都在坏线路上等满超时。
// ---------------------------------------------------------------------------
const industryByCode = new BoundedCache({ maxBytes: 256 * 1024, maxEntries: 4000, staleTtlMs: 0, now: () => Date.now() });

function rememberIndustry(quote) {
  const code = String(quote?.code || "");
  const industry = String(quote?.industry || "").trim();
  if (/^\d{6}$/.test(code) && industry && industry !== "未分类") {
    industryByCode.set(code, { value: industry, expiresAt: Date.now() + 12 * 3600 * 1000 });
  }
}

function knownIndustry(security) {
  return String(security?.industry || "").trim() || String(industryByCode.get(security?.code)?.value || "");
}

let chainShouldStop = function chainShouldStop() {
  return serviceSignal().aborted;
}

function trackedThsFreeQuote(security) {
  return Promise.resolve().then(() => serviceRuntime.track(() => trackServiceRequest(
    thsFreeMarket.thsFreeQuote(security, { signal: serviceSignal() })
  ))).then((quote) => ({ ...quote, industry: quote.industry || knownIndustry(security) }));
}

const fuyaoQuoteSource = createFuyaoQuoteSource({ fuyao, loadProfile: (security) => trackedThsFreeQuote(security) });
_runtime.bindShutdownResources?.({ fuyaoQuoteSource });

function quoteSteps(security, order, { timeoutMs = 6000, eastFactory } = {}) {
  const factories = {
    fuyao: fuyao.configured() && fuyaoQuoteSource.supports(security)
      ? { id: "fuyao", run: async () => {
        const quote = await Promise.resolve().then(() => serviceRuntime.track(() => trackServiceRequest(fuyaoQuoteSource.quote(security))));
        return { ...quote, industry: quote.industry || knownIndustry(security) };
      } }
      : null,
    ths_free: thsFreeMarket.thsFreeSupports(security)
      ? { id: "ths_free", run: () => trackedThsFreeQuote(security) }
      : null,
    eastmoney: {
      id: "eastmoney",
      run: async () => {
        const quote = await (eastFactory ? eastFactory() : eastQuote(security, timeoutMs));
        rememberIndustry(quote);
        return quote;
      }
    },
    tencent: {
      id: "tencent",
      run: async () => {
        const quote = normalizeTencentQuote(security, await tencentQuote(security));
        return { ...quote, industry: knownIndustry(security) || quote.industry };
      }
    }
  };
  return order.map((id) => factories[id]).filter(Boolean);
}

const QUOTE_SOURCE_LABELS = Object.freeze({ fuyao: "同花顺扶摇行情", ths_free: "同花顺免费行情", eastmoney: "东方财富", tencent: "腾讯行情" });

function relayWarning(result, preferred) {
  if (result.id === preferred) return "";
  const preferredAttempt = result.attempts.find((item) => item.id === preferred);
  const label = QUOTE_SOURCE_LABELS[preferred] || preferred;
  const relay = QUOTE_SOURCE_LABELS[result.id] || result.id;
  if (!preferredAttempt) return `${label}不适用于该证券，当前由${relay}提供行情。`;
  const reason = preferredAttempt.skipped
    ? "连续失败，正在等待自动重试"
    : String(preferredAttempt.error || "请求失败").slice(0, 60);
  return `${label}暂不可用（${reason}），已由${relay}接力；恢复后自动切回。`;
}

async function runQuoteChain(security, order, options = {}) {
  try {
    const result = await marketSourceHealth.runChain(quoteSteps(security, order, options), { signal: serviceSignal(options.signal), shouldStop: chainShouldStop });
    return {
      quote: result.value,
      actualProvider: result.id,
      warning: relayWarning(result, order[0]),
      attempts: result.attempts
    };
  } catch (error) {
    if (chainShouldStop() || options.signal?.aborted) throw error;
    const relayError = new Error(`公开行情暂不可用：${order.map((id) => QUOTE_SOURCE_LABELS[id]).join("、")}均失败。${error.message}`);
    relayError.cause = error;
    relayError.attempts = error.attempts;
    throw relayError;
  }
}

/** 默认报价链：配置了扶摇 Key 时扶摇为主（沪深A股），同花顺免费行情接力，东方财富、腾讯应急。 */
function marketQuoteChain(security, options = {}) {
  return runQuoteChain(security, fuyao.configured() && fuyaoQuoteSource.supports(security)
    ? ["fuyao", "ths_free", "eastmoney", "tencent"] : ["ths_free", "eastmoney", "tencent"], options);
}

/** 东方财富为主的报价链（显式选择东方财富或作为 QuantAPI 的接力）。 */
function publicQuoteWithFallback(security, timeoutMs = 12000) {
  return runQuoteChain(security, ["eastmoney", "tencent", "ths_free"], { timeoutMs });
}

/**
 * 扶摇历史日线（个股或指数）；仅有逐股成交时间证据时允许快照补日K。返回行与其他日线同形，dataSource = fuyao_*。
 * 前复权当天：快照价是原价，只有当天无除权时与前复权一致——扶摇当天的前复权因子尚未可知，
 * 所以前复权日线只在快照日期晚于最后一根时追加，不覆盖已有行。
 */
// 同一证券的扶摇快照在几秒内复用：不复权与前复权两次取日线时只请求一次快照。
const fuyaoSnapshotCache = new Map();

function raceSnapshotWithSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException("任务已取消", "AbortError"));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException("任务已取消", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener("abort", onAbort); resolve(value); },
      error => { signal.removeEventListener("abort", onAbort); reject(error); }
    );
  });
}

function cachedFuyaoSnapshot(security, { signal, index } = {}) {
  signal?.throwIfAborted();
  serviceController.signal.throwIfAborted();
  const nowMs = Date.now();
  const key = `${index ? "i" : "s"}:${fuyaoThscode(security)}`;
  const hit = fuyaoSnapshotCache.get(key);
  if (hit && nowMs - hit.at < 8000) return raceSnapshotWithSignal(hit.promise, signal);
  if (fuyaoSnapshotCache.size >= 128) {
    for (const [k, entry] of fuyaoSnapshotCache) {
      if (nowMs - entry.at >= 8000) fuyaoSnapshotCache.delete(k);
    }
    if (fuyaoSnapshotCache.size >= 128) fuyaoSnapshotCache.delete(fuyaoSnapshotCache.keys().next().value);
  }
  const promise = fuyao.snapshot([security], { signal: serviceController.signal, index }).then((quotes) => quotes.get(fuyaoThscode(security)) || null);
  fuyaoSnapshotCache.set(key, { at: nowMs, promise });
  promise.catch(() => { if (fuyaoSnapshotCache.get(key)?.promise === promise) fuyaoSnapshotCache.delete(key); });
  if (fuyaoSnapshotCache.size > 64) fuyaoSnapshotCache.delete(fuyaoSnapshotCache.keys().next().value);
  return raceSnapshotWithSignal(promise, signal);
}

/**
 * 扶摇快照只给“数据就绪时间”，不给逐只行情时间：盘前它可能仍是上一交易日的价格。
 * 新增/刷新日线需要逐只真实成交时间、有效交易日和成交证据，再校验昨收连续。
 * 仅有扶摇出数时间时不合成日K，以历史接口返回的数据为准。
 */
function fuyaoQuoteBelongsAfter(rows, quote, quoteDate) {
  if (!quote || !quoteDate || !(quote.preClose > 0) || !(quote.latest > 0) || !(quote.open > 0)) return false;
  // Provider response timestamps cannot establish a new per-security trading day.
  // Without genuine trade-time evidence the history endpoint remains authoritative.
  if (quote.quoteAtIsTradeTime !== true || dailyBarCalendar.isSession(quoteDate) !== true) return false;
  const tradedAt = Date.parse(quote.quoteAt || "");
  if (!Number.isFinite(tradedAt)) return false;
  const clock = shanghaiClock(new Date(tradedAt));
  if (clock.date !== quoteDate || clock.minute < 9 * 60 + 30 || !(quote.volume > 0) || !(quote.amount > 0)) return false;
  const last = rows.at(-1);
  const reference = !last ? null : quoteDate > last.date ? last : quoteDate === last.date ? rows.at(-2) : null;
  if (!reference) return !last;
  return Math.abs(quote.preClose / Number(reference.close) - 1) <= 0.002;
}

async function fuyaoDailyHistory(security, { limit = 160, fqt = 1, signal } = {}) {
  const bars = await fuyao.dailyHistory(security, { limit, fqt, signal });
  let rows = [...bars];
  if (Number(fqt) !== 2) {
    try {
      const quote = await cachedFuyaoSnapshot(security, { signal, index: bars.index });
      const last = rows.at(-1);
      const quoteDate = quote?.quoteAt ? thsFreeShanghaiDate(quote.quoteAt) : "";
      const sameDayRefresh = Number(fqt) === 0 && last && quoteDate === last.date;
      if ((!last || quoteDate > last.date || sameDayRefresh) && fuyaoQuoteBelongsAfter(rows, quote, quoteDate)) {
        rows = thsFreeMarket.mergeQuoteIntoDailyRows(rows, quote);
      }
    } catch (error) {
      if (signal?.aborted) throw error;
    }
  }
  const adjustment = bars.index ? 0 : Number(fqt) === 0 ? 0 : Number(fqt) === 2 ? 2 : 1;
  const result = thsFreeMarket.withDerivedFields(rows, { preserveMissingBasis: adjustment === 0 }).slice(-Math.max(1, Number(limit) || 160));
  Object.defineProperty(result, "dataSource", { value: bars.index ? "fuyao_index" : adjustment === 1 ? "fuyao_qfq" : adjustment === 2 ? "fuyao_hfq" : "fuyao_unadjusted", enumerable: false });
  Object.defineProperty(result, "actualAdjustment", { value: adjustment, enumerable: false });
  return result;
}

function thsFreeShanghaiDate(iso) {
  const ms = Date.parse(String(iso || ""));
  return Number.isFinite(ms) ? new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10) : "";
}

function fuyaoUsable() {
  return fuyao.configured() && !marketSourceHealth.isOpen("fuyao_history");
}

function untrackedFuyaoHistory(security, options) {
  return Promise.resolve().then(() => serviceRuntime.track(() => trackServiceRequest(
    fuyaoDailyHistory(security, { ...options, signal: options?.signal || serviceSignal() })
  )));
}

async function trackedFuyaoHistory(security, options) {
  const started = Date.now();
  try {
    const rows = await untrackedFuyaoHistory(security, options);
    marketSourceHealth.recordSuccess("fuyao_history", Date.now() - started);
    return rows;
  } catch (error) {
    if (!serviceSignal()?.aborted && !options?.signal?.aborted) marketSourceHealth.recordFailure("fuyao_history", error, Date.now() - started);
    throw error;
  }
}

/**
 * 给趋势/策略扫描用的同花顺日线通道：扶摇（有 Key 时）→ 同花顺免费网页日线。
 * 扶摇未收录的指数基准（如中证全指 000985）直接返回 null，由扫描器走东方财富/腾讯基准源，不误记 fuyao_history 失败。
 */
function fuyaoSupportsHistory(security) {
  return typeof fuyao.supportsHistory === "function" ? fuyao.supportsHistory(security) : fuyaoHistorySupports(security);
}

const trendThsLane = Object.freeze({
  preferFuyao: () => fuyaoUsable(),
  quote: (security, options) => thsFreeMarket.thsFreeQuote(security, options),
  history: async (security, options = {}) => {
    if (fuyaoUsable() && fuyaoSupportsHistory(security)) {
      const started = Date.now();
      try {
        // 成功路径由扫描适配器统一记录一次 fuyao_history；此处仅在吞掉扶摇异常并降级到免费源时记录失败，避免双重计数。
        return await untrackedFuyaoHistory(security, { limit: options.limit, fqt: options.fqt, signal: options.signal });
      } catch (error) {
        if (options.signal?.aborted || serviceSignal()?.aborted) throw error;
        marketSourceHealth.recordFailure("fuyao_history", error, Date.now() - started);
      }
    }
    return thsFreeMarket.thsFreeDailyHistory(security, options);
  },
  benchmark: async (security, options = {}) => {
    const indexTarget = { ...security, assetType: "index" };
    if (!fuyaoUsable() || !fuyaoSupportsHistory(indexTarget)) return null;
    try { return await trackedFuyaoHistory(indexTarget, { limit: options.limit, fqt: 0, signal: options.signal }); }
    catch (error) { if (options.signal?.aborted) throw error; return null; }
  }
});

/** One Eastmoney kline CSV line → OHLCV row. The column order is fixed by the `fields2`
 * request parameter and is shared by the history and chart endpoints. */
function eastmoneyKlineRow(line) {
  const v = line.split(",");
  const closeVal = Number(v[2]);
  const changeVal = finiteOrNull(v[9]);
  const rawPreClose = changeVal !== null ? Math.round((closeVal - changeVal) * 10000) / 10000 : 0;
  return {
    date: v[0],
    open: Number(v[1]),
    close: closeVal,
    high: Number(v[3]),
    low: Number(v[4]),
    volume: finiteOrNull(v[5]),
    volumeUnit: "lots",
    ...(changeVal !== null && rawPreClose > 0 ? { preClose: rawPreClose } : {}),
    amount: finiteOrNull(v[6]),
    amplitude: finiteOrNull(v[7]),
    changePct: finiteOrNull(v[8]),
    change: changeVal,
    turnover: finiteOrNull(v[10])
  };
}

async function eastMoneyHistory(security, limit = 160, fqt = 1) {
  const url =
    `${EAST_HISTORY}/stock/kline/get?secid=${encodeURIComponent(String(security.secid))}` +
    `&klt=101&fqt=${fqt}&lmt=${limit}&end=20500101` +
    "&fields1=f1,f2,f3,f4,f5,f6" +
    "&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61";
  const json = await fetchJson(url);
  const lines = json?.data?.klines || [];
  const rows = validateHistoryRows(lines.map(eastmoneyKlineRow), {
    source: "eastmoney",
    minimumRows: Math.min(20, Math.max(1, Number(limit) || 1))
  });
  Object.defineProperty(rows, "actualAdjustment", { value: Number(fqt), enumerable: false });
  Object.defineProperty(rows, "dataSource", {
    value: "eastmoney",
    enumerable: false
  });
  return rows;
}

async function thsFreeHistory(security, limit = 160, fqt = 1) {
  const raw = await Promise.resolve().then(() => serviceRuntime.track(() => trackServiceRequest(
    thsFreeMarket.thsFreeDailyHistory(security, { limit, fqt, signal: serviceSignal() })
  )));
  const rows = validateHistoryRows(raw, {
    source: "ths_free",
    minimumRows: Math.min(20, Math.max(1, Number(limit) || 1))
  });
  Object.defineProperty(rows, "dataSource", { value: raw.dataSource, enumerable: false });
  Object.defineProperty(rows, "actualAdjustment", { value: raw.actualAdjustment, enumerable: false });
  return rows;
}

async function fuyaoHistoryStep(security, limit, fqt) {
  // runChain 外层已统一负责 fuyao_history 的成功/失败健康统计，内部不再走 trackedFuyaoHistory 以免双倍记账。
  const raw = await untrackedFuyaoHistory(security, { limit, fqt });
  const rows = validateHistoryRows(raw, { source: "fuyao", minimumRows: Math.min(20, Math.max(1, Number(limit) || 1)) });
  Object.defineProperty(rows, "dataSource", { value: raw.dataSource, enumerable: false });
  Object.defineProperty(rows, "actualAdjustment", { value: raw.actualAdjustment, enumerable: false });
  return rows;
}

async function eastHistory(security, limit = 160, fqt = 1) {
  // 同花顺扶摇（有 Key 且收录该品种时）为第一路：覆盖沪深A股、北交所920及主流沪深/同花顺指数。
  const fuyaoStep = fuyao.configured() && fuyaoSupportsHistory(security)
    ? { id: "fuyao_history", run: () => fuyaoHistoryStep(security, limit, fqt) }
    : null;
  const thsStep = thsFreeMarket.thsFreeSupports(security)
    ? { id: "ths_free_history", run: () => thsFreeHistory(security, limit, fqt) }
    : null;
  // 同花顺免费日线为主源；东方财富、腾讯、新浪只在同花顺失败或不支持该品种时应急。
  const steps = Number(fqt) === 0
    ? [
        fuyaoStep,
        thsStep,
        ...(isIndexSecurity(security) ? [{ id: "eastmoney_history", run: () => eastMoneyHistory(security, limit, 0) }] : []),
        {
          id: "sina_history",
          run: async () => {
            const rows = await sinaKline(security, "101", limit);
            if (!historyEndsRecently(rows, 45)) throw new Error("新浪日线最新日期过旧，切换备用源");
            return rows;
          }
        },
        { id: "tencent_history", run: () => tencentHistory(security, limit, 0) }
      ]
    : [
        fuyaoStep,
        thsStep,
        { id: "eastmoney_history", run: () => eastMoneyHistory(security, limit, fqt) },
        { id: "tencent_history", run: () => tencentHistory(security, limit, fqt) },
        { id: "sina_history", run: () => sinaKline(security, "101", limit) }
      ];
  return (await marketSourceHealth.runChain(steps, { signal: serviceSignal(), shouldStop: chainShouldStop })).value;
}

let tencentHistory = async function tencentHistory(security, limit = 160, fqt = 0) {
  const directCode = String(security?.code || "");
  const secid = String(security?.secid || "");
  const secidMatch = secid.match(/^[01]\.(\d{6})$/);
  const code = /^\d{6}$/.test(directCode) ? directCode : secidMatch?.[1] || "";
  if (!/^\d{6}$/.test(code)) throw new Error("腾讯历史行情缺少有效证券代码");
  if ((secid && !secidMatch) || (secidMatch && secidMatch[1] !== code)) {
    throw new Error("腾讯历史行情证券标识不一致");
  }
  const prefix = secid.startsWith("1.")
    ? "sh"
    : isBseAshareCode(code)
      ? "bj"
      : "sz";
  const symbol = `${prefix}${code}`;
  const adjustment =
    Number(fqt) === 1 ? "qfq" : Number(fqt) === 2 ? "hfq" : "";
  const safeLimit = Math.max(20, Math.min(1500, Math.round(Number(limit) || 160)));
  const fetchTencentPage = async (startDate = "", endDate = "", count = safeLimit) => {
    const url =
      "https://web.ifzq.gtimg.cn/appstock/app/newfqkline/get" +
      `?param=${encodeURIComponent(`${symbol},day,${startDate},${endDate},${count},${adjustment}`)}`;
    try {
      return await fetchJson(url, { headers: { Referer: "https://gu.qq.com/" } }, 15000);
    } catch (error) {
      serviceRuntime.checkpoint();
      if (!curlFallbackEnabled()) throw error;
      return fetchJsonWithCurl(url, 15000, "https://gu.qq.com/", serviceSignal());
    }
  };
  const json = await fetchTencentPage("", "", safeLimit);
  if (json?.code !== undefined && Number(json.code) !== 0) {
    throw new Error(json?.msg || `腾讯历史行情错误 ${json.code}`);
  }
  const payload = json?.data?.[symbol] || {};
  const field = adjustment ? `${adjustment}day` : "day";
  const usedAdjustedField = Boolean(adjustment && Array.isArray(payload[field]));
  const extractLines = (pagePayload) => (
    usedAdjustedField
      ? (Array.isArray(pagePayload?.[field]) ? pagePayload[field] : [])
      : (Array.isArray(pagePayload?.day) ? pagePayload.day : [])
  );
  let lines = extractLines(payload);
  if (!lines.length) throw new Error(`腾讯历史行情为空：${symbol}`);
  if (safeLimit > 640 && lines.length >= 640 && lines.length < safeLimit) {
    const maxExtraPages = Math.min(8, Math.ceil((safeLimit - lines.length) / 600) + 1);
    for (let pageIndex = 0; pageIndex < maxExtraPages && lines.length < safeLimit; pageIndex += 1) {
      serviceRuntime.checkpoint();
      const earliestDate = String(lines[0]?.[0] || "");
      const earliestMs = Date.parse(`${earliestDate}T00:00:00Z`);
      if (!Number.isFinite(earliestMs)) break;
      const endDate = new Date(earliestMs - 86400_000).toISOString().slice(0, 10);
      const startDate = new Date(earliestMs - 4 * 366 * 86400_000).toISOString().slice(0, 10);
      const olderJson = await fetchTencentPage(startDate, endDate, 640);
      if (olderJson?.code !== undefined && Number(olderJson.code) !== 0) break;
      const olderLines = extractLines(olderJson?.data?.[symbol]).filter(
        (row) => String(row?.[0] || "") && String(row[0]) < earliestDate
      );
      if (!olderLines.length) break;
      lines = [...olderLines, ...lines];
      if (olderLines.length < 640) break;
    }
    if (lines.length > safeLimit) lines = lines.slice(-safeLimit);
  }
  const rows = validateHistoryRows(lines.map((row) => ({
    date: String(row?.[0] || ""),
    open: Number(row?.[1]),
    close: Number(row?.[2]),
    high: Number(row?.[3]),
    low: Number(row?.[4]),
    volume: Number(row?.[5]),
    volumeUnit: "lots",
    amount: null,
    amplitude: null,
    changePct: null,
    change: null,
    turnover: null
  })), {
    source: "tencent",
    minimumRows: Math.min(20, Math.max(1, Number(limit) || 1))
  });
  Object.defineProperty(rows, "dataSource", {
    value: usedAdjustedField ? `tencent_${adjustment}` : "tencent_unadjusted",
    enumerable: false
  });
  Object.defineProperty(rows, "actualAdjustment", {
    value: adjustment && !usedAdjustedField ? 0 : Number(fqt),
    enumerable: false
  });
  return rows;
}

let sinaKline = async function sinaKline(security, interval = "101", limit = 160) {
  const directCode = String(security?.code || "");
  const secid = String(security?.secid || "");
  const secidMatch = secid.match(/^[01]\.(\d{6})$/);
  const code = /^\d{6}$/.test(directCode) ? directCode : secidMatch?.[1] || "";
  if (!/^\d{6}$/.test(code)) throw new Error("新浪历史行情缺少有效证券代码");
  if ((secid && !secidMatch) || (secidMatch && secidMatch[1] !== code)) {
    throw new Error("新浪历史行情证券标识不一致");
  }
  const prefix = secid.startsWith("1.")
    ? "sh"
    : isBseAshareCode(code)
      ? "bj"
      : "sz";
  const symbol = `${prefix}${code}`;
  const frame = String(interval);
  const scale = frame === "101" ? "240" : frame;
  const safeLimit = Math.max(20, Math.min(1500, Math.round(Number(limit) || 160)));
  const url =
    "https://quotes.sina.cn/cn/api/openapi.php/CN_MarketDataService.getKLineData" +
    `?symbol=${encodeURIComponent(symbol)}&scale=${encodeURIComponent(scale)}&ma=no&datalen=${safeLimit}`;
  let json;
  try {
    json = await fetchJson(
      url,
      {
        headers: {
          "Referer": "https://finance.sina.com.cn/"
        }
      },
      15000
    );
  } catch (error) {
    serviceRuntime.checkpoint();
    if (!curlFallbackEnabled()) throw error;
    json = await fetchJsonWithCurl(url, 15000, "https://finance.sina.com.cn/", serviceSignal());
  }
  const lines = Array.isArray(json?.result?.data)
    ? json.result.data
    : Array.isArray(json)
      ? json
      : [];
  if (!lines.length) throw new Error(`新浪历史行情为空：${symbol}/${scale}`);
  const volumeDivisor = String(security?.assetType || "stock") === "convertibleBond" ? 10 : 100;
  const rows = validateHistoryRows(lines.map((row) => ({
    date: String(row?.day || row?.date || ""),
    open: Number(row?.open),
    close: Number(row?.close),
    high: Number(row?.high),
    low: Number(row?.low),
    volume: finiteOrNull(row?.volume) === null ? null : Number(row.volume) / volumeDivisor,
    volumeUnit: "lots",
    amount: finiteOrNull(row?.amount),
    amplitude: null,
    changePct: null,
    change: null,
    turnover: null
  })), {
    source: "sina",
    preserveTime: !["101", "102", "103"].includes(String(frame)),
    minimumRows: Math.min(20, Math.max(1, Number(limit) || 1))
  });
  Object.defineProperty(rows, "dataSource", {
    value: frame === "101" ? "sina_unadjusted" : `sina_${scale}m`,
    enumerable: false
  });
  Object.defineProperty(rows, "actualAdjustment", {
    value: 0,
    enumerable: false
  });
  return rows;
}

function historyEndsRecently(rows, maximumAgeDays = 45) {
  if (!Array.isArray(rows) || !rows.length) return false;
  const latestDate = rows
    .map((row) => String(row?.date || "").slice(0, 10))
    .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))
    .sort()
    .at(-1);
  if (!latestDate) return false;
  const timestamp = Date.parse(`${latestDate}T23:59:59+08:00`);
  if (!Number.isFinite(timestamp)) return false;
  const ageDays = (Date.now() - timestamp) / 86400000;
  return ageDays <= Math.max(1, Number(maximumAgeDays) || 45) && ageDays >= -7;
}

function validateHistoryRows(rows, options = {}) {
  const source = String(options.source || "history");
  const minimumRows = Math.max(1, Math.round(Number(options.minimumRows) || 1));
  const maximumAgeDays = Math.max(1, Number(options.maximumAgeDays) || 45);
  const seenDates = new Set();
  const usable = (Array.isArray(rows) ? rows : [])
    .map((row) => {
      // Minute candles must retain their timestamp: deduplicating by date alone
      // collapses a full trading day to one bar and rejects valid fallback data.
      const rawDate = String(row?.date || "").replace("T", " ");
      const date = rawDate.slice(0, options.preserveTime ? 16 : 10);
      const open = Number(row?.open);
      const close = Number(row?.close);
      const high = Number(row?.high);
      const low = Number(row?.low);
      const rawVolume = row?.volume;
      const volume = rawVolume === null || rawVolume === undefined || rawVolume === ""
        ? Number.NaN
        : Number(rawVolume);
      if (!validDate(date.slice(0, 10))) return null;
      if (options.preserveTime && !/ (?:[01]\d|2[0-3]):[0-5]\d$/.test(date)) return null;
      if (![open, close, high, low, volume].every(Number.isFinite)) return null;
      if (open <= 0 || close <= 0 || high <= 0 || low <= 0 || volume < 0) return null;
      if (low > Math.min(open, close) || high < Math.max(open, close) || high < low) return null;
      if (seenDates.has(date)) return null;
      seenDates.add(date);
      return { ...row, date, open, close, high, low, volume };
    })
    .filter(Boolean)
    .sort((left, right) => left.date.localeCompare(right.date));

  if (usable.length < minimumRows) {
    throw new Error(`${source} history has only ${usable.length} usable rows`);
  }
  if (options.requireRecent !== false && !historyEndsRecently(usable, maximumAgeDays)) {
    throw new Error(`${source} history is stale or has no valid latest date`);
  }
  return usable;
}

async function eastHistoryCached(security, limit = 160, fqt = 1, ttlMs = 8 * 60 * 1000, options = {}) {
  return serviceRuntime.cached(historyCache, `${security.secid}:${limit}:${fqt}`, ttlMs,
    () => eastHistory(security, limit, fqt), options);
}

function withThsToken(refreshToken, request) {
  return withThsAccessToken(refreshToken, fetchJson, request, {
    baseUrl: THS_BASE,
    cacheKey: "ths-quant-api",
    missingMessage: "请先填写同花顺 refresh token",
    failureMessage: "同花顺 access token 获取失败"
  });
}

function extractThsTable(json) {
  const envelope = Array.isArray(json?.tables) ? json.tables[0] : json?.tables;
  if (!envelope || typeof envelope !== "object") {
    throw new Error(json?.message || json?.errorcode || "同花顺未返回数据");
  }
  // QuantAPI 的正式 HTTP 契约把指标列放在 tables[0].table 中，
  // time/thscode 等元数据仍位于外层。兼容少数旧响应直接把指标放外层。
  const indicatorTable = envelope.table && typeof envelope.table === "object"
    ? envelope.table
    : {};
  return { ...envelope, ...indicatorTable };
}

function thsSeries(table, keys) {
  for (const key of keys) {
    let value = table?.[key];
    while (Array.isArray(value) && value.length === 1 && Array.isArray(value[0])) {
      value = value[0];
    }
    if (Array.isArray(value)) return value;
    if (value !== undefined && value !== null) return [value];
  }
  return [];
}

function thsHistoryNumber(value) {
  if (value === null || value === undefined || value === "") return Number.NaN;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function normalizeThsHistoryTable(table, limit = 160, volumeDivisor = 100) {
  const dates = thsSeries(table, ["time", "date"]);
  const columns = {
    open: thsSeries(table, ["open"]),
    high: thsSeries(table, ["high"]),
    low: thsSeries(table, ["low"]),
    close: thsSeries(table, ["close"]),
    volume: thsSeries(table, ["volume"]),
    amount: thsSeries(table, ["amount"]),
    changePct: thsSeries(table, ["changeRatio", "changePct"]),
    turnover: thsSeries(table, ["turnoverRatio", "turnover"])
  };
  const safeLimit = Math.max(1, Math.round(Number(limit) || 160));
  const divisor = Number.isFinite(Number(volumeDivisor)) && Number(volumeDivisor) > 0 ? Number(volumeDivisor) : 100;
  const start = Math.max(0, dates.length - safeLimit);
  return dates.slice(start).map((date, offset) => {
    const index = start + offset;
    return {
      date: String(date).slice(0, 10),
      open: thsHistoryNumber(columns.open[index]),
      high: thsHistoryNumber(columns.high[index]),
      low: thsHistoryNumber(columns.low[index]),
      close: thsHistoryNumber(columns.close[index]),
      volume: thsHistoryNumber(columns.volume[index]) / divisor,
      volumeUnit: "lots",
      amount: finiteOrNull(columns.amount[index]),
      changePct: finiteOrNull(columns.changePct[index]),
      turnover: finiteOrNull(columns.turnover[index])
    };
  });
}

async function thsHistory(security, settings, limit = 160) {
  // 按北京时间取日期：UTC 日期在每天 0–8 点会比北京时间晚一天。
  const end = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const startDate = new Date(Date.now() + 8 * 3600000 - limit * 2 * 86400000)
    .toISOString()
    .slice(0, 10);
  const json = await withThsToken(settings.refreshToken, (token) =>
    fetchJson(`${THS_BASE}/cmd_history_quotation`, {
      method: "POST",
      headers: { "Content-Type": "application/json", access_token: token },
      body: JSON.stringify({
        codes: security.thscode,
        indicators: "open,high,low,close,volume,amount,changeRatio,turnoverRatio",
        startdate: startDate,
        enddate: end,
        functionpara: { Fill: "Blank" }
      })
    }).then((result) => {
      if (Number(result?.errorcode || 0) !== 0) {
        throw thsProviderError(result, `同花顺错误 ${result?.errorcode}`);
      }
      return result;
    })
  );
  const t = extractThsTable(json);
  const volumeDivisor = String(security?.assetType || "stock") === "convertibleBond" ? 10 : 100;
  const rows = validateHistoryRows(normalizeThsHistoryTable(t, limit, volumeDivisor), {
    source: "ths",
    minimumRows: Math.min(20, Math.max(1, Number(limit) || 1))
  });
  Object.defineProperty(rows, "dataSource", { value: "ths", enumerable: false });
  Object.defineProperty(rows, "actualAdjustment", { value: 0, enumerable: false });
  return rows;
}

async function thsHistoryCached(security, settings, limit = 160) {
  const key = `ths:${security.thscode}:${limit}:${credentialFingerprint(settings?.refreshToken)}`;
  return serviceRuntime.cached(historyCache, key, 15 * 60 * 1000, () => thsHistory(security, settings, limit), settings);
}

// E-06：空样本 = "没有这个观测值"，不是"均值 0"。
// 旧实现 average([]) 返回 0，于是"没有 5 日均量"被写成"均量 0 手"、"无样本期望"被写成"0%"，
// 与真实的平盘/零成交无法区分。现在空集返回 null，调用点必须显式区分三态。
function average(values) {
  const valid = values.filter(Number.isFinite);
  if (!valid.length) return null;
  return valid.reduce((a, b) => a + b, 0) / valid.length;
}

function roundPrice(value) {
  return Math.round(value * 100 + 1e-7) / 100;
}

function clamp(value, min = 0, max = 100, fallback = min) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    const fallbackNumber = Number(fallback);
    return Math.max(min, Math.min(max, Number.isFinite(fallbackNumber) ? fallbackNumber : min));
  }
  return Math.max(min, Math.min(max, number));
}

function displayDate(compactDate) {
  const value = String(compactDate || "").replaceAll("-", "");
  return value.length === 8
    ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`
    : String(compactDate || "");
}

function todayInShanghai() {
  return beijingCompactDate(new Date().getTime());
}

function finiteOrNull(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const cleaned = value.trim().replace(/,/g, "").replace(/%$/, "").trim();
  if (!cleaned || cleaned === "-" || cleaned === "--") return null;
  const numeric = Number(cleaned);
  return Number.isFinite(numeric) ? numeric : null;
}

function finiteOrDefault(...candidates) {
  for (const candidate of candidates) {
    const parsed = finiteOrNull(candidate);
    if (parsed !== null) return parsed;
  }
  return 0;
}

module.exports = {
  THS_BASE,
  EAST_QUOTE,
  EAST_HISTORY,
  marketSourceHealth,
  dailyBarCalendar,
  eastPriceFromRaw,
  searchableAssetType,
  normalizeSearchSecurity,
  assetTypeFromExactCode,
  isRiskStockName,
  searchSecurities,
  thsSearchSuggestions,
  tencentSearchSuggestions,
  resolveBacktestSecurity,
  missingMonitorQuoteFields,
  eastQuote,
  normalizeTencentQuote,
  rememberIndustry,
  knownIndustry,
  chainShouldStop,
  trackedThsFreeQuote,
  fuyaoQuoteSource,
  QUOTE_SOURCE_LABELS,
  marketQuoteChain,
  publicQuoteWithFallback,
  fuyaoQuoteBelongsAfter,
  fuyaoDailyHistory,
  fuyaoUsable,
  fuyaoHistoryStep,
  thsFreeHistory,
  trendThsLane,
  eastmoneyKlineRow,
  eastMoneyHistory,
  eastHistory,
  tencentHistory,
  sinaKline,
  historyEndsRecently,
  validateHistoryRows,
  eastHistoryCached,
  withThsToken,
  extractThsTable,
  normalizeThsHistoryTable,
  thsHistory,
  thsHistoryCached,
  average,
  roundPrice,
  clamp,
  displayDate,
  todayInShanghai,
  finiteOrNull,
  finiteOrDefault
};
Object.defineProperties(module.exports, {
  chainShouldStop: { enumerable: true, configurable: true, get: () => chainShouldStop, set: (fn) => { chainShouldStop = fn; } },
  tencentHistory: { enumerable: true, configurable: true, get: () => tencentHistory, set: (fn) => { tencentHistory = fn; } },
  sinaKline: { enumerable: true, configurable: true, get: () => sinaKline, set: (fn) => { sinaKline = fn; } }
});
