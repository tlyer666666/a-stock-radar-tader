"use strict";

/**
 * 驾驶舱指数条（对照同花顺手机版首页的指数区）：上证、深证、创业板、科创50、北证50、沪深300、上证50、
 * 中证500、中证1000、中证2000 的实时点位、涨跌、成交额、涨跌家数和当日分时。
 *
 * - 行情：东方财富 ulist 一次批量取（1 秒缓存，实时跳动走 index-stream.cjs 推送）；上证指数、深证成指的成交额与涨跌家数就是沪市、深市全市场口径，
 *   两者相加 = 沪深两市成交额（不含北交所）。
 * - 分时：东方财富 trends2 逐个取，60 秒缓存，压到最多 121 个点，只给迷你走势图用。分时失败不影响行情。
 * 所有请求走调用方注入的 fetchJson（复用 http-client 的超时、字节上限和熔断）。取不到的数字保持 null。
 */

const ULIST_URL = "https://push2.eastmoney.com/api/qt/ulist.np/get";
const TRENDS_URL = "https://push2his.eastmoney.com/api/qt/stock/trends2/get";
const TENCENT_QUOTE_URL = "https://qt.gtimg.cn/q=";
const QUOTE_CACHE_MS = 1_000;
const TREND_CACHE_MS = 60_000;
const EAST_COOLDOWN_MS = 5 * 60_000;
const MAX_TREND_POINTS = 121;

const INDEX_BOARD = Object.freeze([
  { secid: "1.000001", code: "000001", name: "上证指数", major: true, tencent: "sh000001" },
  { secid: "0.399001", code: "399001", name: "深证成指", major: true, tencent: "sz399001" },
  { secid: "0.399006", code: "399006", name: "创业板指", major: true, tencent: "sz399006" },
  { secid: "1.000688", code: "000688", name: "科创50", major: true, tencent: "sh000688" },
  { secid: "0.899050", code: "899050", name: "北证50", major: false, tencent: "bj899050" },
  { secid: "1.000300", code: "000300", name: "沪深300", major: false, tencent: "sh000300" },
  { secid: "1.000016", code: "000016", name: "上证50", major: false, tencent: "sh000016" },
  { secid: "1.000905", code: "000905", name: "中证500", major: false, tencent: "sh000905" },
  { secid: "1.000852", code: "000852", name: "中证1000", major: false, tencent: "sh000852" },
  { secid: "2.932000", code: "932000", name: "中证2000", major: false, tencent: "sh932000" }
]);

const { num } = require("./num-utils.cjs");
const count = value => { const n = num(value); return n !== null && n >= 0 ? Math.round(n) : null; };
const positive = value => { const n = num(value); return n !== null && n > 0 ? n : null; };

/** 接口时间戳（秒）→ 北京时间 { date: "YYYY-MM-DD", time: "HH:mm" }。 */
function shanghaiParts(seconds) {
  const s = num(seconds);
  if (s === null || s <= 0) return { date: "", time: "" };
  const iso = new Date(s * 1000 + 8 * 3600_000).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

function normalizeIndexQuote(raw, meta) {
  const rawLatest = num(raw?.f2);
  const latest = rawLatest !== null && rawLatest > 0 ? rawLatest : null;
  const stamp = shanghaiParts(raw?.f124);
  return {
    code: meta.code, secid: meta.secid, name: meta.name, major: meta.major,
    latest, change: num(raw?.f4), changePct: num(raw?.f3),
    open: positive(raw?.f17), high: positive(raw?.f15), low: positive(raw?.f16), preClose: positive(raw?.f18),
    amount: num(raw?.f6), up: count(raw?.f104), down: count(raw?.f105), flat: count(raw?.f106),
    date: stamp.date, time: stamp.time
  };
}

/**
 * 分时（每分钟一个点，全天 241 个）→ 每 2 分钟取一个，全天最多 121 个；按固定步长抽样，
 * 这样盘中半天的走势只占图宽的一半（和同花顺一样），最后一个点总是保留。
 */
function downsample(values, step = 2) {
  if (values.length <= 2) return values.slice();
  const out = values.filter((_, index) => index % step === 0);
  if ((values.length - 1) % step !== 0) out.push(values.at(-1));
  return out.slice(0, MAX_TREND_POINTS);
}

function parseTrends(json) {
  const rows = Array.isArray(json?.data?.trends) ? json.data.trends : [];
  const prices = [];
  let date = "";
  for (const row of rows) {
    const [stamp, price] = String(row).split(",");
    const value = num(price);
    if (value === null || value <= 0) continue;
    prices.push(value);
    date = String(stamp || "").slice(0, 10) || date;
  }
  return { date, points: downsample(prices), preClose: num(json?.data?.preClose) };
}

/** 沪深两市合计：上证指数 + 深证成指的全市场成交额与涨跌家数。任何一边缺就不合计，避免只算半个市场。 */
function marketTotals(indices) {
  const sh = indices.find(item => item.code === "000001");
  const sz = indices.find(item => item.code === "399001");
  if (!sh || !sz) return null;
  const both = (key) => sh[key] !== null && sz[key] !== null ? sh[key] + sz[key] : null;
  const amount = both("amount");
  const up = both("up");
  const down = both("down");
  if (amount === null && up === null) return null;
  return { amount, up, down, flat: both("flat"), scope: "沪深两市（不含北交所）" };
}

function waitWithSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason || new DOMException("Aborted", "AbortError"));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason || new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(promise).then(
      value => { signal.removeEventListener("abort", onAbort); resolve(value); },
      error => { signal.removeEventListener("abort", onAbort); reject(error); }
    );
  });
}

function parseTencentIndexText(text) {
  const bySymbol = new Map();
  for (const line of String(text || "").split(";")) {
    const match = line.trim().match(/^v_([a-z0-9_]+)="([^"]*)"/i);
    if (!match || !match[2]) continue;
    const parts = match[2].split("~");
    if (parts.length < 38) continue;
    const latest = num(parts[3]);
    if (latest === null || latest <= 0) continue;
    const rawTime = String(parts[30] || "").replace(/\D/g, "");
    const date = rawTime.length >= 8 ? `${rawTime.slice(0, 4)}-${rawTime.slice(4, 6)}-${rawTime.slice(6, 8)}` : "";
    const time = rawTime.length >= 12 ? `${rawTime.slice(8, 10)}:${rawTime.slice(10, 12)}` : "";
    const stampSec = rawTime.length >= 14
      ? Math.floor(Date.parse(`${date}T${rawTime.slice(8, 10)}:${rawTime.slice(10, 12)}:${rawTime.slice(12, 14)}+08:00`) / 1000)
      : null;
    const amtWan = num(parts[37]);
    bySymbol.set(match[1].toLowerCase(), {
      latest,
      preClose: positive(parts[4]),
      open: positive(parts[5]),
      change: num(parts[31]),
      changePct: num(parts[32]),
      high: positive(parts[33]),
      low: positive(parts[34]),
      amount: amtWan !== null && amtWan >= 0 ? Math.round(amtWan * 10_000) : null,
      date,
      time,
      stampSec: Number.isFinite(stampSec) ? stampSec : null
    });
  }
  return INDEX_BOARD.map(meta => {
    const hit = bySymbol.get(meta.tencent);
    if (!hit) {
      return {
        code: meta.code, secid: meta.secid, name: meta.name, major: meta.major,
        latest: null, change: null, changePct: null, open: null, high: null, low: null, preClose: null,
        amount: null, up: null, down: null, flat: null, date: "", time: "", stampSec: null
      };
    }
    return {
      code: meta.code, secid: meta.secid, name: meta.name, major: meta.major,
      latest: hit.latest, change: hit.change, changePct: hit.changePct,
      open: hit.open, high: hit.high, low: hit.low, preClose: hit.preClose,
      amount: hit.amount, up: null, down: null, flat: null,
      date: hit.date, time: hit.time, stampSec: hit.stampSec
    };
  });
}

function createIndexBoard({ fetchJson, fetchText = null, fetchBreadth = null, now = () => Date.now() } = {}) {
  if (typeof fetchJson !== "function") throw new TypeError("fetchJson is required");
  let quoteCache = null;
  let quotePending = null;
  let lastSource = "东方财富指数行情";
  let eastmoneyDownUntil = 0;
  let trendDownUntil = 0;
  let trendFailures = 0;
  const trendCache = new Map();

  async function fetchTencentQuotes(signal) {
    if (typeof fetchText !== "function") return null;
    const syms = INDEX_BOARD.map(item => item.tencent).join(",");
    const text = await fetchText(`${TENCENT_QUOTE_URL}${syms}`, { signal }, 6000, "gb18030");
    const list = parseTencentIndexText(text);
    return list.some(item => item.latest !== null) ? list : null;
  }

  async function fetchQuotes(signal, { skipEastmoney = false } = {}) {
    if (skipEastmoney && typeof fetchText === "function") {
      const fallback = await fetchTencentQuotes(signal).catch(() => { signal?.throwIfAborted?.(); return null; });
      if (fallback) {
        lastSource = "腾讯证券指数行情（备用通道）";
        return fallback;
      }
    }
    const fields = "f2,f3,f4,f6,f12,f13,f14,f15,f16,f17,f18,f104,f105,f106,f124";
    const url = `${ULIST_URL}?fltt=2&invt=2&fields=${fields}&secids=${INDEX_BOARD.map(item => item.secid).join(",")}`;
    try {
      const json = await fetchJson(url, { signal, headers: { Referer: "https://quote.eastmoney.com/" } }, 8000);
      const rows = Array.isArray(json?.data?.diff) ? json.data.diff : [];
      const bySecid = new Map(rows.map(row => [`${row?.f13}.${row?.f12}`, row]));
      const list = INDEX_BOARD.map(meta => normalizeIndexQuote(bySecid.get(meta.secid) || {}, meta));
      if (list.some(item => item.latest !== null)) {
        eastmoneyDownUntil = 0;
        lastSource = "东方财富指数行情";
        if (typeof fetchText === "function" && list.some(item => item.major && item.latest === null)) {
          const fallback = await fetchTencentQuotes(signal).catch(() => { signal?.throwIfAborted?.(); return null; });
          if (fallback) {
            const fbByCode = new Map(fallback.map(item => [item.code, item]));
            return list.map(item => item.latest !== null ? item : (fbByCode.get(item.code) || item));
          }
        }
        return list;
      }
      const fallback = await fetchTencentQuotes(signal).catch(() => { signal?.throwIfAborted?.(); return null; });
      if (fallback) {
        eastmoneyDownUntil = now() + EAST_COOLDOWN_MS;
        lastSource = "腾讯证券指数行情（备用通道）";
        return fallback;
      }
      return list;
    } catch (error) {
      signal?.throwIfAborted?.();
      const fallback = await fetchTencentQuotes(signal).catch(() => { signal?.throwIfAborted?.(); return null; });
      if (fallback) {
        eastmoneyDownUntil = now() + EAST_COOLDOWN_MS;
        lastSource = "腾讯证券指数行情（备用通道）";
        return fallback;
      }
      throw error;
    }
  }

  let cacheGeneration = 0;

  async function quotes(forceRefresh, signal) {
    signal?.throwIfAborted?.();
    if (!forceRefresh && quoteCache && quoteCache.expiresAt > now()) return quoteCache.value;
    if (forceRefresh || !quotePending) {
      const reqGen = forceRefresh ? ++cacheGeneration : cacheGeneration;
      const skipEastmoney = !forceRefresh && eastmoneyDownUntil > now();
      // 共用的这一次请求不带任何调用方的取消信号：否则第一个调用方取消，会连累后面搭车的调用方。
      const flight = fetchQuotes(undefined, { skipEastmoney }).then(value => {
        if (reqGen === cacheGeneration && value.some(item => item.latest !== null)) {
          quoteCache = { value, expiresAt: now() + QUOTE_CACHE_MS };
        }
        return value;
      }).finally(() => { if (quotePending === flight) quotePending = null; });
      quotePending = flight;
    }
    return waitWithSignal(quotePending, signal);
  }

  async function trendOf(meta, forceRefresh, signal) {
    signal?.throwIfAborted?.();
    const hit = trendCache.get(meta.secid);
    if (!forceRefresh && hit?.value && hit.expiresAt > now()) return hit.value;
    if (!forceRefresh && trendDownUntil > now()) return hit?.value || null;
    let pending = !forceRefresh ? hit?.pending : null;
    if (!pending) {
      const reqGen = cacheGeneration;
      const url = `${TRENDS_URL}?secid=${meta.secid}&fields1=f1,f2,f8&fields2=f51,f53&iscr=0&ndays=1`;
      // 分时请求同样不绑定单个调用方的取消信号，避免首个调用方取消导致并发调用方分时退化为 null。
      pending = fetchJson(url, { headers: { Referer: "https://quote.eastmoney.com/" } }, 4500)
        .then(parseTrends)
        .then(value => {
          trendFailures = 0;
          trendDownUntil = 0;
          if (reqGen === cacheGeneration) {
            trendCache.set(meta.secid, { value, expiresAt: now() + TREND_CACHE_MS });
          }
          return value;
        })
        .catch(() => {
          trendFailures += 1;
          if (trendFailures >= 3) trendDownUntil = now() + 3 * 60_000;
          const current = trendCache.get(meta.secid);
          if (current?.pending === pending) {
            if (hit?.value) trendCache.set(meta.secid, { value: hit.value, expiresAt: hit.expiresAt });
            else trendCache.delete(meta.secid);
          }
          return hit?.value || null;
        });
      trendCache.set(meta.secid, { ...hit, pending });
    }
    return waitWithSignal(pending, signal);
  }

  /**
   * @param {{ forceRefresh?: boolean, withTrends?: boolean, signal?: AbortSignal }} [options]
   */
  async function load({ forceRefresh = false, withTrends = true, signal } = {}) {
    signal?.throwIfAborted?.();
    const [indices, trends] = await Promise.all([
      quotes(forceRefresh, signal),
      withTrends ? Promise.all(INDEX_BOARD.map(meta => trendOf(meta, forceRefresh, signal))) : Promise.resolve([])
    ]);
    signal?.throwIfAborted?.();
    if (!indices.some(item => item.latest !== null)) throw new Error("指数行情暂时没取到，请稍后重试");
    const merged = indices.map((item, index) => {
      const trend = trends[index];
      // 只用和行情同一交易日的分时，避免开盘前把昨天的走势画成今天的。
      const points = trend && trend.points.length && (!item.date || !trend.date || trend.date === item.date) ? trend.points : [];
      return { ...item, trend: points };
    });
    const tradingDate = merged.map(item => item.date).filter(Boolean).sort().at(-1) || "";
    const missing = merged.filter(item => item.latest === null).map(item => item.name);
    let totals = marketTotals(merged);
    // 腾讯备用通道不含两市涨跌家数：若提供了市场宽度源（push2ex 涨跌分布），补齐 totals，让大盘红绿灯与指数条完整工作。
    if ((!totals || (totals.up === null && totals.down === null)) && typeof fetchBreadth === "function") {
      const breadth = await fetchBreadth({ signal }).catch(() => { signal?.throwIfAborted?.(); return null; });
      if (breadth && num(breadth.up) !== null && num(breadth.down) !== null) {
        totals = {
          amount: totals?.amount ?? null,
          up: num(breadth.up),
          down: num(breadth.down),
          flat: num(breadth.flat),
          scope: breadth.scope || totals?.scope || "沪深两市（不含北交所）"
        };
      }
    }
    return {
      fetchedAt: new Date(now()).toISOString(),
      tradingDate,
      indices: merged,
      totals,
      ...(missing.length ? { missing } : {}),
      source: lastSource
    };
  }

  /**
   * 给实时推送用的高频快照：不走缓存，直接返回「东方财富 stock 字段格式」（f43 最新价、f86 时间戳…），
   * 方便和 SSE 推送合并。交易所指数快照约每 3 秒一次，1 秒轮询一次能在快照出来后 1 秒内拿到。
   */
  async function pollRaw({ signal } = {}) {
    if (!(eastmoneyDownUntil > now() && typeof fetchText === "function")) {
      const fields = "f2,f3,f4,f6,f12,f13,f15,f16,f17,f18,f104,f105,f106,f124";
      const url = `${ULIST_URL}?fltt=2&invt=2&fields=${fields}&secids=${INDEX_BOARD.map(item => item.secid).join(",")}`;
      try {
        const json = await fetchJson(url, { signal, headers: { Referer: "https://quote.eastmoney.com/" } }, 3000);
        const rows = Array.isArray(json?.data?.diff) ? json.data.diff : [];
        if (rows.length > 0) {
          eastmoneyDownUntil = 0;
          return rows.map(row => ({ secid: `${row?.f13}.${row?.f12}`, data: ulistToStockFields(row) }))
            .filter(item => INDEX_BOARD.some(meta => meta.secid === item.secid));
        }
      } catch (error) {
        signal?.throwIfAborted?.();
        if (typeof fetchText !== "function") throw error;
      }
    }
    const fallback = await fetchTencentQuotes(signal);
    if (!fallback) return [];
    if (eastmoneyDownUntil <= now()) eastmoneyDownUntil = now() + EAST_COOLDOWN_MS;
    return fallback
      .filter(item => item.latest !== null)
      .map(item => ({
        secid: item.secid,
        data: {
          f43: item.latest,
          ...(item.changePct !== null ? { f170: item.changePct } : {}),
          ...(item.change !== null ? { f169: item.change } : {}),
          ...(item.high !== null ? { f44: item.high } : {}),
          ...(item.low !== null ? { f45: item.low } : {}),
          ...(item.open !== null ? { f46: item.open } : {}),
          ...(item.preClose !== null ? { f60: item.preClose } : {}),
          ...(item.amount !== null ? { f48: item.amount } : {}),
          ...(item.stampSec ? { f86: item.stampSec } : {})
        }
      }));
  }

  return {
    load,
    pollRaw,
    clearCache: () => {
      cacheGeneration += 1;
      quoteCache = null;
      quotePending = null;
      eastmoneyDownUntil = 0;
      trendDownUntil = 0;
      trendFailures = 0;
      trendCache.clear();
    }
  };
}

/** ulist 字段 → stock/sse 字段（两者含义相同、编号不同）。缺的字段不放进去，避免把已知值合并成空。 */
function ulistToStockFields(row) {
  const map = { f2: "f43", f3: "f170", f4: "f169", f15: "f44", f16: "f45", f17: "f46", f18: "f60", f6: "f48", f104: "f113", f105: "f114", f106: "f115", f124: "f86" };
  const out = {};
  for (const [from, to] of Object.entries(map)) {
    const value = num(row?.[from]);
    if (value !== null && (from !== "f2" || value > 0)) out[to] = value;
  }
  return out;
}

module.exports = { createIndexBoard, ulistToStockFields, normalizeIndexQuote, parseTrends, marketTotals, downsample, INDEX_BOARD };
