"use strict";
// 全市场广度、板块目录检索、概念链提取及多源板块成分抓取（从 services/sectors.cjs 提取）。
const { createBeijingSectorSource, isBeijingSector, BEIJING_BOARD } = require("../ths-beijing.cjs");
const { readTencentBatchQuotes } = require("../tencent-batch-quote.cjs");
const { credentialFingerprint } = require("../bounded-cache.cjs");
const { fetchArrayBufferWithPolicy } = require("../http-client.cjs");
const thsFreeMarket = require("../ths-free-market.cjs");
const { thsProviderError } = require("../ths-token-manager.cjs");
const { isLimitUpPrice, upperLimitPrice } = require("../price-limit-rules.cjs");
const _runtime = require("./runtime.cjs");
const { serviceRuntime, sectorLookupCache, conceptChainCache, sectorExplorer } = _runtime;
function trackServiceRequest(...args) { return _runtime.trackServiceRequest(...args); }
function serviceSignal(...args) { return _runtime.serviceSignal(...args); }
function fetchJson(...args) { return _runtime.fetchJson(...args); }
function toSecurity(...args) { return _runtime.toSecurity(...args); }
function isAStockCode(...args) { return _runtime.isAStockCode(...args); }
function canonicalSecurityIdentifiers(...args) { return _runtime.canonicalSecurityIdentifiers(...args); }
const _limit_pool = require("./limit-pool.cjs");
function thsAllAHistory(...args) { return _limit_pool.thsAllAHistory(...args); }
function thsIndexHistory(...args) { return _limit_pool.thsIndexHistory(...args); }
function conceptRootName(...args) { return _limit_pool.conceptRootName(...args); }
const _backtest = require("./backtest.cjs");
const { EAST_QUOTE, THS_BASE } = _backtest;
function eastHistoryCached(...args) { return _backtest.eastHistoryCached(...args); }
function finiteOrNull(...args) { return _backtest.finiteOrNull(...args); }
function eastQuote(...args) { return _backtest.eastQuote(...args); }
function withThsToken(...args) { return _backtest.withThsToken(...args); }
function isRiskStockName(...args) { return _backtest.isRiskStockName(...args); }

let analyzeSectorHandler = null;
function bindAnalyzeSector(fn) { analyzeSectorHandler = fn; }

const EAST_DELAY_QUOTE = "https://push2delay.eastmoney.com/api/qt";

const beijingSectorSource = createBeijingSectorSource({
  readBatch: (members, signal) => readTencentBatchQuotes(members.map((member) => ({ code: member.code, thscode: `${member.code}.BJ` })), { signal })
    .then((result) => result.quotes)
});

const marketSnapshotCache = { value: null, expiresAt: 0, promise: null };

const sectorProviderHealth = new Map();

const sinaSectorCatalogCache = { value: null, expiresAt: 0, promise: null };

const SECTOR_PROVIDER_PRIORITY = Object.freeze([
  "同花顺 QuantAPI",
  "东方财富实时",
  "东方财富延迟节点",
  "新浪行业实时"
]);

function fetchDecodedText(url, options = {}, timeoutMs = 12000, encoding = "utf-8") {
  return Promise.resolve().then(() => serviceRuntime.track(() => trackServiceRequest(performFetchDecodedText(url, options, timeoutMs, encoding))));
}

async function performFetchDecodedText(url, options = {}, timeoutMs = 12000, encoding = "utf-8") {
  const signal = serviceSignal(options.signal);
  signal.throwIfAborted();
  // 调用方传来的 headers 必须能覆盖默认值 —— 之前这里写死了一份新浪默认头，
  // 导致同花顺板块页收到的是新浪的 Referer，被反爬降级（分页只返回首页）。
  const mergedHeaders = {
    Accept: "application/json, text/javascript, text/plain, */*",
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/138.0.0.0 Safari/537.36",
    Referer: "https://vip.stock.finance.sina.com.cn/mkt/",
    ...(options.headers && typeof options.headers === "object" ? options.headers : {})
  };
  const buffer = await fetchArrayBufferWithPolicy(url, { ...options, signal }, {
    timeoutMs, retries: 1, minimumGapMs: 450,
    headers: mergedHeaders
  });
  signal.throwIfAborted();
  return new TextDecoder(encoding).decode(buffer);
}

// E-06：K 线不足 days+1 根、或基准价缺失/为 0 时是"算不出来"，返回 null。
// 旧实现返回 0，于是"数据不足"被当成"3 日涨幅 0%"，rsSector 也就变成"0% 超额"。
function returnWindow(history, days) {
  if (!Array.isArray(history) || history.length <= days) return null;
  const endRow = history.at(-1);
  const startRow = history.at(-(days + 1));
  const latest = Number(endRow?.close);
  const base = Number(startRow?.close);
  if (!Number.isFinite(latest) || !Number.isFinite(base) || base === 0) return null;
  return {
    value: ((latest / base) - 1) * 100,
    startDate: String(startRow?.date || "").slice(0, 10),
    endDate: String(endRow?.date || "").slice(0, 10)
  };
}

function returnFor(history, days) {
  return returnWindow(history, days)?.value ?? null;
}

/** 全市场代理基准：同花顺全A为主；同花顺取不到时用东方财富中证全指应急，并如实标注。 */
async function marketProxyHistory(limit = 15, options = {}) {
  try {
    return { rows: await thsAllAHistory(limit, options), label: "同花顺全A" };
  } catch {
    serviceSignal()?.throwIfAborted();
    const rows = await eastHistoryCached({ code: "000985", secid: "1.000985", assetType: "index" }, limit, 1, 5 * 60 * 1000, options).catch(() => []);
    return { rows, label: rows.length ? "中证全指" : "全A基准" };
  }
}

/** 沪深300：同花顺 hs_1B0300 为主，东方财富应急。 */
async function hs300History(limit = 15, options = {}) {
  try {
    return await thsIndexHistory(thsFreeMarket.THS_HS300, limit, options);
  } catch {
    serviceSignal()?.throwIfAborted();
    return eastHistoryCached({ code: "000300", secid: "1.000300", assetType: "index" }, limit, 1, 5 * 60 * 1000, options);
  }
}

function withSingleFlightCache(cache, ttlMs, loader, options = {}) {
  return serviceRuntime.cachedObject(cache, ttlMs, loader, { ...options, forceRefresh: options === true || options?.forceRefresh === true, maxBytes: cache === marketSnapshotCache ? 8 * 1024 * 1024 : 2 * 1024 * 1024 });
}

const THS_UP_DOWN_URL = "https://dq.10jqka.com.cn/fuyao/up_down_distribution/distribution/v2/realtime";

/** 同花顺涨跌分布（沪深京全部A股，实时）+ 同花顺全A涨跌幅。 */
async function thsWholeMarketSnapshot() {
  const [json, allMarketQuote] = await Promise.all([
    fetchJson(THS_UP_DOWN_URL, { headers: { Referer: "https://q.10jqka.com.cn/" } }, 10000),
    thsFreeMarket.thsFreeQuote(thsFreeMarket.THS_ALL_A, { signal: serviceSignal() }).catch(() => null)
  ]);
  const data = json?.data;
  if (Number(json?.status_code) !== 0 || !data) throw new Error(`同花顺涨跌分布返回异常：${json?.status_msg || json?.status_code || "empty"}`);
  const count = (value) => {
    const parsed = finiteOrNull(value);
    if (parsed === null || parsed < 0 || !Number.isInteger(parsed)) throw new Error("同花顺涨跌分布家数缺失或无效");
    return parsed;
  };
  const upCount = count(data.up);
  const downCount = count(data.down);
  const flatCount = count(data.flat);
  const suspended = finiteOrNull(data.suspend);
  const validCount = upCount + downCount + flatCount;
  // 全市场 5000+ 只；明显偏少说明返回的是残缺数据，交给应急源。
  if (validCount < 1000) throw new Error(`同花顺涨跌分布家数异常（${validCount}）`);
  const preOpenPending = upCount === 0 && downCount === 0 && flatCount > 0;
  const indexChangePct = finiteOrNull(allMarketQuote?.changePct);
  return {
    stockCount: validCount,
    listedCount: validCount + (suspended && suspended > 0 ? suspended : 0),
    unavailableCount: suspended && suspended > 0 ? suspended : 0,
    available: !preOpenPending,
    preOpenPending,
    upCount,
    downCount,
    flatCount,
    breadth: preOpenPending ? null : upCount / validCount,
    averageReturn: indexChangePct,
    indexReturn: indexChangePct,
    pagesSampled: 1,
    source: "ths_up_down_distribution",
    sourceLabel: "同花顺涨跌分布（沪深京）",
    benchmarkLabel: indexChangePct === null ? "" : "同花顺全A(沪深京)",
    sourceUpdatedAt: String(data.last_update_time || ""),
    fetchedAt: new Date().toISOString()
  };
}

async function wholeMarketSnapshot(options = {}) {
  return withSingleFlightCache(marketSnapshotCache, 45 * 1000, async () => {
  try {
    return await thsWholeMarketSnapshot();
  } catch (error) {
    serviceSignal()?.throwIfAborted();
    if (options?.fallbackEnabled === false) throw error;
  }
  // 应急：东方财富全市场列表按涨跌幅二分计数 + 中证全指。
  const pageSize = 100;
  const pages = new Map();
  const fetchPage = async (page) => {
    if (pages.has(page)) return pages.get(page);
    const url =
      `${EAST_QUOTE}/clist/get?pn=${page}&pz=${pageSize}&po=1&np=1&fltt=2&invt=2` +
      "&ut=bd1d9ddb04089700cf9c27f6f7426281" +
      "&fs=m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23" +
      "&fid=f3&fields=f3,f12,f14";
    const json = await fetchJson(url, {}, 15000);
    const value = {
      total: Number(json?.data?.total || 0),
      rows: Array.isArray(json?.data?.diff) ? json.data.diff : []
    };
    pages.set(page, value);
    return value;
  };
  const firstPage = await fetchPage(1);
  const total = firstPage.total;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const countPrefix = async (inclusive) => {
    let low = 1;
    let high = pageCount;
    let best = 0;
    while (low <= high) {
      const page = Math.floor((low + high) / 2);
      const { rows } = await fetchPage(page);
      if (!rows.length) {
        high = page - 1;
        continue;
      }
      const qualifies = (value) => { const n = finiteOrNull(value); return n !== null && (inclusive === "valid" || (inclusive ? n >= 0 : n > 0)); };
      const firstQualifies = qualifies(rows[0].f3);
      const lastQualifies = qualifies(rows.at(-1).f3);
      if (!firstQualifies) {
        high = page - 1;
      } else if (lastQualifies) {
        best = Math.min(total, page * pageSize);
        low = page + 1;
      } else {
        best = (page - 1) * pageSize + rows.filter((item) => qualifies(item.f3)).length;
        break;
      }
    }
    return best;
  };
  const [upCount, nonNegativeCount, validCount, allMarketQuote] = await Promise.all([
    countPrefix(false),
    countPrefix(true),
    countPrefix("valid"),
    eastQuote({ code: "000985", secid: "1.000985", thscode: "000985.SH" }).catch(() => null)
  ]);
  const flatCount = Math.max(0, nonNegativeCount - upCount);
  const downCount = Math.max(0, validCount - nonNegativeCount);
  // A2-03：中证全指取不到（或命中 E-01 的 f43=0）时是"没有这个观测值"，不是"平盘 0%"。
  // 旧实现用 `Number(... || 0)` 把它写成 0，而同一结构里的 breadth 却诚实地用 null；
  // 该值经 sectorStrength({ marketAverageReturn }) 参与 relativeReturn = 个股收益 − 市场收益，
  // 0% 会被当成"市场真的没动"。现在与 breadth 同口径：未知 → null。
  const indexChangePct = finiteOrNull(allMarketQuote?.changePct);
  const preOpenPending = upCount === 0 && downCount === 0 && flatCount > 0;
  const value = {
    stockCount: validCount,
    listedCount: total,
    unavailableCount: Math.max(0, total - validCount),
    available: validCount > 0 && !preOpenPending,
    preOpenPending,
    upCount,
    downCount,
    flatCount,
    breadth: validCount && !preOpenPending ? upCount / validCount : null,
    averageReturn: indexChangePct,
    indexReturn: indexChangePct,
    pagesSampled: pages.size,
    source: "eastmoney_clist",
    sourceLabel: "东方财富全市场列表（同花顺不可用时应急）",
    benchmarkLabel: indexChangePct === null ? "" : "中证全指",
    fetchedAt: new Date().toISOString()
  };
  return value;
  }, options);
}

async function loadSectorCatalogEntries() {
  const catalog = await sectorExplorer.getSectorCatalog({});
  const entries = Array.isArray(catalog?.entries) ? catalog.entries : [];
  if (!entries.length && catalog?.status === "unavailable") {
    throw new Error("同花顺板块目录暂不可用");
  }
  return entries;
}

function rankSectorEntries(entries, rawQuery) {
  const query = String(rawQuery || "").trim().toLowerCase();
  const scored = [];
  for (const entry of entries) {
    const code = String(entry?.code || "");
    const name = String(entry?.name || "");
    if (!code || !name) continue;
    const lowerName = name.toLowerCase();
    const lowerCode = code.toLowerCase();
    let score = 0;
    if (lowerCode === query) score = 100;
    else if (lowerName === query) score = 95;
    else if (lowerName.startsWith(query)) score = 75;
    else if (lowerCode.startsWith(query)) score = 70;
    else if (lowerName.includes(query)) score = 50;
    else if (query.length >= 2 && query.includes(lowerName) && lowerName.length >= 2) score = 35;
    else continue;
    if (entry.kind === "industry") score += 4;
    scored.push({ entry, score });
  }
  scored.sort((a, b) => b.score - a.score || a.entry.name.length - b.entry.name.length || a.entry.code.localeCompare(b.entry.code));
  return scored.map(item => item.entry);
}

async function findSector(industry) {
  if (!industry || industry === "未分类") return null;
  const key = String(industry).trim().toLowerCase();
  const cached = sectorLookupCache.get(key);
  let stale = false;
  // 东方财富搜索联想（searchapi.eastmoney.com）已下线，改为基于同花顺公开行业/概念目录匹配。
  // 空结果只缓存 10 分钟，命中的正常结果缓存 6 小时。
  return serviceRuntime.cached(sectorLookupCache, key, value => stale ? 0 : value ? 6 * 60 * 60 * 1000 : 10 * 60 * 1000, async () => {
    try {
      const entries = await loadSectorCatalogEntries();
      const target = String(industry).trim();
      const match = entries.find(x => x.kind === "industry" && x.name === target)
        || entries.find(x => x.name === target)
        || entries.find(x => x.kind === "industry" && (x.name.includes(target) || target.includes(x.name)))
        || entries.find(x => x.name.includes(target) || target.includes(x.name));
      return match ? { code: match.code, name: match.name, secid: "" } : null;
    } catch (error) {
      serviceRuntime.checkpoint();
      if (cached?.value) { stale = true; return cached.value; }
      throw error;
    }
  }, { shouldCache: () => !stale });
}

async function searchSectors(query) {
  const text = String(query || "").trim();
  if (!text) return [];
  const results = [];
  if (isBeijingSector(text)) results.push({ ...BEIJING_BOARD });
  try {
    const entries = await loadSectorCatalogEntries();
    for (const entry of rankSectorEntries(entries, text)) {
      if (results.length >= 12) break;
      if (results.some(item => item.code === entry.code || item.name === entry.name)) continue;
      results.push({
        code: entry.code,
        name: entry.name,
        secid: "",
        type: entry.kind === "concept" ? "概念板块" : "行业板块",
        boardType: entry.kind === "concept" ? "concept" : "industry",
        ...(entry.kind === "concept" ? { conceptCid: entry.code } : {})
      });
    }
  } catch (error) {
    serviceRuntime.checkpoint();
    if (!results.length) throw error;
  }
  return results;
}

function collectArrays(value, path = [], result = []) {
  if (Array.isArray(value)) {
    result.push({ path, key: String(path.at(-1) || ""), values: value });
    value.forEach((item, index) => {
      if (item && typeof item === "object") collectArrays(item, [...path, String(index)], result);
    });
    return result;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      collectArrays(item, [...path, key], result);
    }
  }
  return result;
}

function commonPathScore(left, right) {
  let score = 0;
  const length = Math.min(left.length, right.length);
  while (score < length && left[score] === right[score]) score += 1;
  return score;
}

function splitConceptNames(value) {
  const items = Array.isArray(value) ? value : [value];
  return items
    .flatMap((item) =>
      String(item || "")
        .replace(/[[\]"']/g, "")
        .split(/[;,，、|/\n]+/)
    )
    .map((item) => item.trim())
    .filter((item) => item.length >= 2 && item.length <= 30);
}

function extractThsConceptRows(json) {
  const arrays = collectArrays(json);
  const conceptArrays = arrays.filter((item) => /所属.*概念|同花顺概念|概念板块|涉及概念/i.test(item.key));
  const codeArrays = arrays.filter((item) => /thscode|股票代码|证券代码|^代码$/i.test(item.key));
  const nameArrays = arrays.filter((item) => /股票简称|证券简称|股票名称|证券名称|^简称$/i.test(item.key));
  const rows = [];
  for (const concepts of conceptArrays) {
    const closest = (candidates) =>
      candidates
        .filter((item) => item.values.length === concepts.values.length)
        .sort((left, right) =>
          commonPathScore(right.path, concepts.path) - commonPathScore(left.path, concepts.path)
        )[0];
    const codes = closest(codeArrays);
    const names = closest(nameArrays);
    for (let index = 0; index < concepts.values.length; index += 1) {
      const codeText = String(codes?.values[index] || "");
      let code = "";
      try {
        code = toSecurity(codeText).code;
      } catch {
        code = "";
      }
      const name = String(names?.values[index] || "");
      const conceptNames = splitConceptNames(concepts.values[index]);
      if (code && conceptNames.length) rows.push({ code, name, concepts: conceptNames });
    }
  }
  const collectRowObjects = (value) => {
    if (Array.isArray(value)) {
      value.forEach(collectRowObjects);
      return;
    }
    if (!value || typeof value !== "object") return;
    const entries = Object.entries(value);
    const conceptEntry = entries.find(
      ([key, item]) =>
        /所属.*概念|同花顺概念|概念板块|涉及概念/i.test(key) &&
        !Array.isArray(item)
    );
    if (conceptEntry) {
      const codeEntry = entries.find(([key]) => /thscode|股票代码|证券代码|^代码$/i.test(key));
      const nameEntry = entries.find(([key]) => /股票简称|证券简称|股票名称|证券名称|^简称$/i.test(key));
      let code = "";
      try {
        code = toSecurity(String(codeEntry?.[1] || "")).code;
      } catch {
        code = "";
      }
      const name = String(nameEntry?.[1] || "");
      const concepts = splitConceptNames(conceptEntry[1]);
      if (code && concepts.length) rows.push({ code, name, concepts });
    }
    Object.values(value).forEach(collectRowObjects);
  };
  collectRowObjects(json);
  const unique = new Map();
  for (const row of rows) {
    const key = row.code || `${row.name}:${row.concepts.join("|")}`;
    const current = unique.get(key);
    if (!current) unique.set(key, row);
    else current.concepts = [...new Set([...current.concepts, ...row.concepts])];
  }
  return [...unique.values()];
}

async function thsSmartPickingConcepts(searchString, refreshToken) {
  const json = await withThsToken(refreshToken, (accessToken) =>
    fetchJson(`${THS_BASE}/smart_stock_picking`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        access_token: accessToken,
        ifindlang: "cn"
      },
      body: JSON.stringify({
        searchstring: searchString,
        searchtype: "stock"
      })
    }).then((result) => {
      if (Number(result?.errorcode || 0) !== 0) {
        throw thsProviderError(result, "同花顺问财未返回结果");
      }
      return result;
    })
  );
  return {
    query: searchString,
    rows: extractThsConceptRows(json)
  };
}

const GENERIC_CONCEPT_NAMES = new Set([
  "融资融券",
  "沪股通",
  "深股通",
  "MSCI概念",
  "证金持股",
  "标普道琼斯A股",
  "机构重仓",
  "基金重仓",
  "昨日涨停",
  "昨日连板"
]);

function conceptNameIsUseful(name, rootName) {
  const normalized = String(name || "").trim();
  if (!normalized || normalized.length < 2 || normalized.length > 30) return false;
  if (GENERIC_CONCEPT_NAMES.has(normalized)) return false;
  const compact = normalized.replace(/(?:概念|行业|板块|Ⅱ|I+)$/u, "").toLowerCase();
  const root = String(rootName || "").replace(/(?:概念|行业|板块|Ⅱ|I+)$/u, "").toLowerCase();
  return Boolean(compact && compact !== root && !compact.includes(root) && !root.includes(compact));
}

function frequencySegments(map, stockCount, role, rootName, limit) {
  return [...map.entries()]
    .map(([name, detail]) => ({
      name,
      role,
      description: detail.stocks.map((stock) => stock.name).filter(Boolean).join("、") || "免费行情成分股样本",
      stockCount: detail.count,
      thsStockCount: detail.count,
      overlapRatio: stockCount ? detail.count / stockCount : 0,
      sampleStocks: detail.stocks,
      thsQuery: `${rootName}板块且属于${name}，剔除ST`
    }))
    .filter((item) => item.stockCount >= 2)
    .sort((left, right) => right.stockCount - left.stockCount)
    .slice(0, limit);
}

function buildFreeConceptGroups(rootName, members = []) {
  const rows = members.filter((item) => item?.code && !isRiskStockName(item.name));
  const industries = new Map();
  const concepts = new Map();
  const add = (map, name, stock) => {
    if (!conceptNameIsUseful(name, rootName)) return;
    const current = map.get(name) || { count: 0, stocks: [] };
    current.count += 1;
    if (current.stocks.length < 8) current.stocks.push(stock);
    map.set(name, current);
  };
  for (const row of rows) {
    const stock = { code: String(row.code || ""), name: String(row.name || "") };
    add(industries, row.subIndustry || row.industry, stock);
    const names = Array.isArray(row.freeConcepts)
      ? row.freeConcepts
      : String(row.freeConcepts || "").split(/[，,;；]/);
    for (const name of names) add(concepts, String(name || "").trim(), stock);
  }
  const stockCount = rows.length;
  const industrySegments = frequencySegments(industries, stockCount, "成分行业", rootName, 18);
  const conceptSegments = frequencySegments(concepts, stockCount, "交叉概念", rootName, 28);
  return {
    stockCount,
    groups: [
      { name: "成分行业细分", segments: industrySegments },
      { name: "交叉概念细分", segments: conceptSegments }
    ].filter((group) => group.segments.length)
  };
}

async function freeConceptChain(input, rootName, query, fallbackNote = "") {
  let members = Array.isArray(input?.constituents) ? input.constituents : [];
  let loadWarning = "";
  if (!members.length) {
    try {
      const detail = typeof analyzeSectorHandler === "function" ? await analyzeSectorHandler(input) : null;
      members = detail?.constituents || [];
    } catch (error) {
      loadWarning = String(error?.message || error);
    }
  }
  const result = buildFreeConceptGroups(rootName, members);
  return {
    id: rootName,
    name: rootName,
    source: "免费公开行情 · 成分行业与交叉概念",
    thsStatus: result.groups.length ? "免费行情" : "暂无结果",
    dynamic: true,
    query,
    stockCount: result.stockCount,
    groups: result.groups,
    message: result.groups.length
      ? `根据 ${result.stockCount} 只板块成分股的公开行业与概念字段动态生成，不依赖 QuantAPI${fallbackNote ? `；${fallbackNote}` : ""}。`
      : `免费行情暂未返回可用细分字段${loadWarning ? `：${loadWarning}` : ""}${fallbackNote ? `；${fallbackNote}` : ""}。`,
    updatedAt: new Date().toISOString()
  };
}

async function getConceptChain(input, settings = {}) {
  const rootName = conceptRootName(input);
  if (!rootName) return null;
  const hasThsToken = Boolean(settings.refreshToken);
  const sectorCode = typeof input === "object" ? String(input?.code || "") : "";
  const cacheKey = `${rootName.toLowerCase()}:${sectorCode}:${credentialFingerprint(settings.refreshToken)}`;
  return serviceRuntime.cached(conceptChainCache, cacheKey, 30 * 60 * 1000, async () => {
    const query = `${rootName}概念股，列出所属同花顺概念、股票简称和股票代码，剔除ST`;
    if (!hasThsToken) {
      return freeConceptChain(input, rootName, query);
    }
    let smart;
    try {
      smart = await thsSmartPickingConcepts(query, settings.refreshToken);
    } catch (error) {
      return freeConceptChain(input, rootName, query, `同花顺增强查询失败：${error.message}`);
    }
    const rows = smart.rows.filter((row) => !isRiskStockName(row.name));
    const frequency = new Map();
    for (const row of rows) {
      for (const concept of row.concepts) {
        if (!conceptNameIsUseful(concept, rootName)) continue;
        const current = frequency.get(concept) || { count: 0, stocks: [] };
        current.count += 1;
        if (current.stocks.length < 8) {
          current.stocks.push({ code: row.code, name: row.name });
        }
        frequency.set(concept, current);
      }
    }
    const stockCount = rows.length;
    const segments = [...frequency.entries()]
      .map(([name, detail]) => ({
        name,
        role: `${detail.count} 只重合`,
        description: detail.stocks.map((stock) => stock.name).filter(Boolean).join("、") || "同花顺概念交叉样本",
        stockCount: detail.count,
        thsStockCount: detail.count,
        overlapRatio: stockCount ? detail.count / stockCount : 0,
        sampleStocks: detail.stocks,
        thsQuery: `${rootName}概念股且属于${name}，剔除ST`
      }))
      .filter((item) => item.thsStockCount >= 2 || item.overlapRatio >= 0.1)
      .sort((left, right) => right.thsStockCount - left.thsStockCount)
      .slice(0, 40);
    const groupFor = (name, predicate) => ({
      name,
      segments: segments.filter(predicate)
    });
    const groups = [
      groupFor("高重合细分", (item) => item.overlapRatio >= 0.35),
      groupFor("中度关联细分", (item) => item.overlapRatio >= 0.15 && item.overlapRatio < 0.35),
      groupFor("扩展关联概念", (item) => item.overlapRatio < 0.15)
    ].filter((group) => group.segments.length);
    const value = {
      id: rootName,
      name: rootName,
      source: "同花顺问财动态检索",
      thsStatus: groups.length ? "已连接" : "无细分结果",
      dynamic: true,
      query: smart.query,
      stockCount,
      groups,
      message: groups.length
        ? `根据 ${stockCount} 只问财候选股票的“所属同花顺概念”字段，按重合度动态生成。`
        : "同花顺返回的股票中没有可解析的细分概念字段，请在超级命令中确认账号字段权限。",
      updatedAt: new Date().toISOString()
    };
    return groups.length
      ? value
      : freeConceptChain(input, rootName, query, "同花顺增强未返回可解析细分，已自动切换免费行情");
  });
}

function providerCircuitOpen(id) {
  return Number(sectorProviderHealth.get(id)?.openUntil || 0) > Date.now();
}

function recordSectorProviderResult(id, ok) {
  if (ok) {
    sectorProviderHealth.delete(id);
    return;
  }
  const current = sectorProviderHealth.get(id) || { failures: 0, openUntil: 0 };
  const failures = current.failures + 1;
  sectorProviderHealth.set(id, {
    failures,
    openUntil: failures >= 2 ? Date.now() + 45 * 1000 : 0
  });
}

function normalizeEastSectorMembers(rows = []) {
  return (Array.isArray(rows) ? rows : [])
    .map((item) => {
      const code = String(item?.f12 || "").trim();
      if (!isAStockCode(code)) return null;
      const identifiers = canonicalSecurityIdentifiers(code, "stock");
      const rawPrev = finiteOrNull(item.f18);
      const previousClose = rawPrev !== null && rawPrev > 0 ? rawPrev : null;
      const rawLatest = finiteOrNull(item.f2);
      const latest = rawLatest !== null && rawLatest > 0 ? rawLatest : null;
      const rawHigh = finiteOrNull(item.f15);
      const rawLow = finiteOrNull(item.f16);
      const rawOpen = finiteOrNull(item.f17);
      const name = String(item.f14 || code);
      const target = previousClose && latest
        ? upperLimitPrice(previousClose, { preClose: previousClose, name }, code, name)
        : null;
      return {
        code,
        name,
        secid: identifiers.secid,
        thscode: identifiers.thscode,
        latest,
        changePct: rawLatest !== null && rawLatest <= 0 ? null : finiteOrNull(item.f3),
        turnover: finiteOrNull(item.f8),
        amount: finiteOrNull(item.f6),
        high: rawHigh !== null && rawHigh > 0 ? rawHigh : null,
        low: rawLow !== null && rawLow > 0 ? rawLow : null,
        open: rawOpen !== null && rawOpen > 0 ? rawOpen : null,
        preClose: previousClose,
        totalMarketCap: finiteOrNull(item.f20),
        floatMarketCap: finiteOrNull(item.f21),
        mainNetInflow: finiteOrNull(item.f62),
        subIndustry: String(item.f100 || ""),
        region: String(item.f102 || ""),
        freeConcepts: String(item.f103 || "")
          .split(/[，,;；]/)
          .map((name) => name.trim())
          .filter(Boolean),
        isLimitUp: target !== null && isLimitUpPrice(latest, target)
      };
    })
    .filter(Boolean)
    .sort((left, right) => (right.changePct ?? -Infinity) - (left.changePct ?? -Infinity));
}

function parseSinaSectorCatalog(text) {
  const source = String(text || "");
  const start = source.indexOf("{");
  const end = source.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("新浪行业目录格式异常");
  const payload = JSON.parse(source.slice(start, end + 1).replace(/,\s*}/g, "}"));
  return Object.entries(payload).map(([key, value]) => {
    const fields = String(value || "").split(",");
    return {
      key,
      node: String(fields[0] || key),
      name: String(fields[1] || "").trim(),
      memberCount: finiteOrNull(fields[2]),
      averagePrice: finiteOrNull(fields[3]),
      averageChange: finiteOrNull(fields[4]),
      changePct: finiteOrNull(fields[5]),
      volume: finiteOrNull(fields[6]),
      amount: finiteOrNull(fields[7]),
      leader: {
        symbol: String(fields[8] || ""),
        changePct: finiteOrNull(fields[9]),
        latest: finiteOrNull(fields[10]),
        change: finiteOrNull(fields[11]),
        name: String(fields.slice(12).join(",") || "").trim()
      }
    };
  }).filter((item) => item.node && item.name);
}

function normalizedSectorName(value) {
  return String(value || "")
    .replace(/\s+/g, "")
    .replace(/(?:同花顺)?(?:行业|概念|指数|板块)$/u, "")
    .toLowerCase();
}

function matchSinaSector(catalog, industry) {
  const target = normalizedSectorName(industry);
  if (!target) return null;
  const rows = Array.isArray(catalog) ? catalog : [];
  return rows.find((item) => normalizedSectorName(item.name) === target) ||
    rows.find((item) => {
      const name = normalizedSectorName(item.name);
      return target.length >= 3 && name.length >= 3 && (name.includes(target) || target.includes(name));
    }) || null;
}

function normalizeSinaSectorMembers(rows = []) {
  return (Array.isArray(rows) ? rows : [])
    .map((item) => {
      const code = String(item?.code || item?.symbol || "").match(/\d{6}/)?.[0] || "";
      if (!isAStockCode(code)) return null;
      const identifiers = canonicalSecurityIdentifiers(code, "stock");
      const name = String(item.name || code).trim();
      const rawPrev = finiteOrNull(item.settlement ?? item.preClose);
      const previousClose = rawPrev !== null && rawPrev > 0 ? rawPrev : null;
      const rawLatest = finiteOrNull(item.trade ?? item.latest ?? item.price);
      const latest = rawLatest !== null && rawLatest > 0 ? rawLatest : null;
      const rawHigh = finiteOrNull(item.high);
      const rawLow = finiteOrNull(item.low);
      const rawOpen = finiteOrNull(item.open);
      const target = previousClose && latest
        ? upperLimitPrice(previousClose, { preClose: previousClose, name }, code, name)
        : null;
      return {
        code,
        name,
        secid: identifiers.secid,
        thscode: identifiers.thscode,
        latest,
        changePct: rawLatest !== null && rawLatest <= 0 ? null : finiteOrNull(item.changepercent ?? item.changePct),
        turnover: finiteOrNull(item.turnoverratio ?? item.turnover),
        amount: finiteOrNull(item.amount),
        high: rawHigh !== null && rawHigh > 0 ? rawHigh : null,
        low: rawLow !== null && rawLow > 0 ? rawLow : null,
        open: rawOpen !== null && rawOpen > 0 ? rawOpen : null,
        preClose: previousClose,
        totalMarketCap: item.mktcap === undefined ? finiteOrNull(item.totalMarketCap) : finiteOrNull(item.mktcap) === null ? null : Number(item.mktcap) * 10000,
        floatMarketCap: item.nmc === undefined ? finiteOrNull(item.floatMarketCap) : finiteOrNull(item.nmc) === null ? null : Number(item.nmc) * 10000,
        isLimitUp: target !== null && isLimitUpPrice(latest, target)
      };
    })
    .filter(Boolean)
    .sort((left, right) => (right.changePct ?? -Infinity) - (left.changePct ?? -Infinity));
}

function extractThsSectorMembers(json) {
  const arrays = collectArrays(json);
  const candidates = (pattern) => arrays.filter((item) => pattern.test(item.key));
  const codeArrays = candidates(/thscode|股票代码|证券代码|^代码$/i);
  const fieldPatterns = {
    name: /股票简称|证券简称|股票名称|证券名称|^简称$/i,
    latest: /最新价|现价|最新收盘价/i,
    changePct: /涨跌幅|涨幅/i,
    turnover: /换手率/i,
    amount: /成交额/i,
    high: /最高价/i,
    low: /最低价/i,
    open: /开盘价/i,
    preClose: /昨收价|前收盘/i,
    totalMarketCap: /总市值/i,
    floatMarketCap: /流通市值/i
  };
  const rows = [];
  for (const codes of codeArrays) {
    const closest = (pattern) => candidates(pattern)
      .filter((item) => item.values.length === codes.values.length)
      .sort((left, right) => commonPathScore(right.path, codes.path) - commonPathScore(left.path, codes.path))[0];
    const fields = Object.fromEntries(Object.entries(fieldPatterns).map(([key, pattern]) => [key, closest(pattern)]));
    for (let index = 0; index < codes.values.length; index += 1) {
      let security;
      try {
        security = toSecurity(String(codes.values[index] || ""));
      } catch {
        continue;
      }
      if (!isAStockCode(security.code)) continue;
      const row = {
        code: security.code,
        name: String(fields.name?.values[index] || security.code),
        secid: security.secid,
        thscode: security.thscode
      };
      for (const key of ["latest", "changePct", "turnover", "amount", "high", "low", "open", "preClose", "totalMarketCap", "floatMarketCap"]) {
        const value = finiteOrNull(fields[key]?.values[index]);
        if (value !== null) row[key] = value;
      }
      const target = row.preClose && row.latest
        ? upperLimitPrice(row.preClose, { preClose: row.preClose, name: row.name }, row.code, row.name)
        : null;
      row.isLimitUp = target !== null && isLimitUpPrice(row.latest, target);
      rows.push(row);
    }
  }
  return [...new Map(rows.map((item) => [item.code, item])).values()]
    .sort((left, right) => (right.changePct ?? -Infinity) - (left.changePct ?? -Infinity));
}

async function getSinaSectorCatalog() {
  return withSingleFlightCache(sinaSectorCatalogCache, 30 * 60 * 1000, async () => {
    try {
      return parseSinaSectorCatalog(await fetchDecodedText("https://vip.stock.finance.sina.com.cn/q/view/newSinaHy.php", {}, 10000, "gb18030"));
    } catch (error) {
      serviceRuntime.checkpoint();
      if (sinaSectorCatalogCache.value) return sinaSectorCatalogCache.value;
      throw error;
    }
  });
}

async function loadSinaSector(industry) {
  const catalog = await getSinaSectorCatalog();
  const summary = matchSinaSector(catalog, industry);
  if (!summary) {
    const error = new Error(`新浪未匹配到行业：${industry}`);
    error.code = "SECTOR_NOT_FOUND";
    throw error;
  }
  if (providerCircuitOpen("sina-sector-members")) {
    return { members: [], summary, memberError: "成分节点短时熔断，稍后自动重试" };
  }
  try {
    const url = "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData" +
      `?page=1&num=500&sort=symbol&asc=1&node=${encodeURIComponent(summary.node)}&symbol=&_s_r_a=page`;
    const text = await fetchDecodedText(url, {}, 12000, "gb18030");
    const members = normalizeSinaSectorMembers(JSON.parse(text));
    if (!members.length) throw new Error("新浪行业成分为空");
    recordSectorProviderResult("sina-sector-members", true);
    return { members, summary };
  } catch (error) {
    recordSectorProviderResult("sina-sector-members", false);
    return { members: [], summary, memberError: String(error?.message || error) };
  }
}

/**
 * 同花顺**免费公开**板块行情源。
 *
 * 背景：原来的同花顺接入走 QuantAPI（quantapi.51ifind.com）的 smart_stock_picking，
 * 那是付费接口，必须配置 refreshToken；用户没配 token 时主源直接不可用，
 * 板块强度只能靠东财/新浪降级，且在提示里显示成「同花顺主源不可用」。
 *
 * 实际上同花顺的行情页 q.10jqka.com.cn/thshy/ 是**免费公开**的，
 * 一页就返回全部行业板块，字段完全够用：
 *   序号 | 板块 | 涨跌幅(%) | 总成交量 | 总成交额 | 净流入 | 上涨家数 | 下跌家数 | 均价
 * 而且天然按涨幅降序，与「板块强度按涨幅排名」的口径一致。
 *
 * 注意：翻页走 /ajax/ 路径需要反爬令牌（实测 401），
 * 但首页已包含全部行业板块（约 46 个），无需翻页。
 */
const THS_PUBLIC_SECTOR = "https://q.10jqka.com.cn/thshy";

function thsPublicHeaders(referer) {
  let token = "";
  try { token = require("../ths-hexin-v.cjs").getHexinToken(); } catch { /* ignore */ }
  const headers = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    Referer: referer,
    Accept: "text/html,application/xhtml+xml",
    "Accept-Language": "zh-CN,zh;q=0.9"
  };
  if (token) headers.Cookie = `v=${token}`;
  return headers;
}

function thsPublicTextCells(html) {
  return html.map((cell) => String(cell)
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim());
}

/** 解析行业板块行情表 → [{ code, name, changePct, amount, netInflow, rising, falling, avgPrice, volume }] */
function parseThsPublicSectorTable(html) {
  const table = html.match(/<table[^>]*m-pager-table[^>]*>([\s\S]*?)<\/table>/i);
  if (!table) return [];
  const rows = [...table[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => m[1]);
  const out = [];
  for (const row of rows) {
    const cells = [...row.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((m) => m[1]);
    if (cells.length < 8) continue;
    const text = thsPublicTextCells(cells);
    // 跳过表头
    if (!/^\d+$/.test(text[0])) continue;
    const codeMatch = row.match(/\/thshy\/detail\/code\/(\d{6})/);
    const name = text[1];
    if (!name || name.length > 20) continue;
    const num = (v) => {
      if (v === null || v === undefined) return null;
      const cleaned = String(v).replace(/[^\d.+-]/g, "");
      if (!cleaned || /^[+-]+$/.test(cleaned)) return null;
      const n = Number(cleaned);
      return Number.isFinite(n) ? n : null;
    };
    const changePct = num(text[2]);
    const volume = num(text[3]);        // 万手
    const amount = num(text[4]);        // 亿元
    const netInflow = num(text[5]);     // 亿元
    const rising = num(text[6]);
    const falling = num(text[7]);
    const avgPrice = num(text[8]);
    if (changePct === null) continue;
    out.push({
      code: codeMatch ? codeMatch[1] : "",
      name,
      changePct,
      // 统一成「元」，与其它 provider 的口径一致
      amount: amount === null ? null : amount * 1e8,
      turnover: null,
      netInflow: netInflow === null ? null : netInflow * 1e8,
      rising,
      falling,
      averagePrice: avgPrice,
      volumeHands: volume === null ? null : volume * 1e4
    });
  }
  return out;
}

/**
 * 抓取同花顺免费行业板块榜（自动翻页）。
 *
 * 实测：第 1 页 50 个板块，第 2 页 40 个，第 3 页为空 —— 共 90 个行业板块。
 * 翻页地址不能带 `/ajax/1/` 后缀（那需要反爬令牌，实测 401），
 * 必须用普通页面路径 `/thshy/index/field/199112/order/desc/page/N/`。
 * 最多取 4 页（防御性上限），遇到空页即停止。
 */
async function loadThsPublicSectorTable(signal) {
  const all = [];
  const seen = new Set();
  for (let page = 1; page <= 4; page += 1) {
    const url = page === 1
      ? `${THS_PUBLIC_SECTOR}/`
      : `${THS_PUBLIC_SECTOR}/index/field/199112/order/desc/page/${page}/`;
    const text = await fetchDecodedText(
      url,
      { headers: thsPublicHeaders(`${THS_PUBLIC_SECTOR}/`), signal },
      12000,
      "gb18030"
    );
    const rows = parseThsPublicSectorTable(text);
    if (!rows.length) break;
    for (const row of rows) {
      const key = row.code || row.name;
      if (seen.has(key)) continue;
      seen.add(key);
      all.push(row);
    }
    if (rows.length < 10) break;
  }
  return all;
}

async function loadThsSectorMembers(industry, settings = {}) {
  const result = await withThsToken(settings.refreshToken, (accessToken) =>
    fetchJson(`${THS_BASE}/smart_stock_picking`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        access_token: accessToken,
        ifindlang: "cn"
      },
      body: JSON.stringify({
        searchstring: `${industry}板块的A股，列出股票代码、股票简称、最新价、涨跌幅、成交额、换手率、最高价、最低价、开盘价、昨收价、总市值、流通市值，剔除ST`,
        searchtype: "stock"
      })
    }).then((payload) => {
      if (Number(payload?.errorcode || 0) !== 0) {
        throw thsProviderError(payload, "同花顺板块查询失败");
      }
      return payload;
    })
  );
  const members = extractThsSectorMembers(result);
  if (!members.length) throw new Error("同花顺板块查询未返回可解析成分股");
  return members;
}

async function loadEastSectorMembers(sector) {
  const query = `clist/get?pn=1&pz=500&po=1&np=1&fltt=2&invt=2&fs=${encodeURIComponent(`b:${String(sector.code)}`)}` +
    "&fid=f3&fields=f2,f3,f6,f8,f12,f14,f15,f16,f17,f18,f20,f21,f62,f100,f102,f103";
  let lastError;
  for (const origin of [EAST_QUOTE, EAST_DELAY_QUOTE]) {
    const providerId = origin === EAST_QUOTE ? "eastmoney-primary" : "eastmoney-delay";
    if (providerCircuitOpen(providerId)) continue;
    try {
      const json = await fetchJson(`${origin}/${query}`);
      const members = normalizeEastSectorMembers(json?.data?.diff || []);
      if (!members.length) throw new Error("板块成分为空");
      recordSectorProviderResult(providerId, true);
      return { members, source: origin === EAST_QUOTE ? "东方财富实时" : "东方财富延迟节点" };
    } catch (error) {
      lastError = error;
      recordSectorProviderResult(providerId, false);
    }
  }
  throw lastError || new Error("东方财富板块节点处于短时熔断");
}

module.exports = {
  beijingSectorSource,
  sectorProviderHealth,
  SECTOR_PROVIDER_PRIORITY,
  bindAnalyzeSector,
  fetchDecodedText,
  returnWindow,
  returnFor,
  marketProxyHistory,
  hs300History,
  withSingleFlightCache,
  wholeMarketSnapshot,
  loadSectorCatalogEntries,
  findSector,
  searchSectors,
  extractThsConceptRows,
  buildFreeConceptGroups,
  getConceptChain,
  providerCircuitOpen,
  recordSectorProviderResult,
  normalizeEastSectorMembers,
  parseSinaSectorCatalog,
  normalizedSectorName,
  matchSinaSector,
  normalizeSinaSectorMembers,
  extractThsSectorMembers,
  getSinaSectorCatalog,
  loadSinaSector,
  parseThsPublicSectorTable,
  loadThsPublicSectorTable,
  loadThsSectorMembers,
  loadEastSectorMembers
};
