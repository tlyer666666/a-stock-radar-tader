"use strict";

/**
 * 同花顺风格的三块盯盘数据（全部免费公开接口，无需 API Key）：
 * 1. 个股盘口：腾讯五档买卖盘 + 逐笔成交（最近约 120 笔），统计大单买卖与内外盘。
 * 2. 同花顺热股榜：1 小时 / 24 小时人气榜（带上榜原因、连板与概念标签）。
 * 3. 市场温度计：东方财富全市场涨跌幅分布（涨停 / 跌停 / 各涨跌区间家数）。
 *
 * 网络请求全部由调用方注入（复用 http-client 的超时、字节上限和熔断）；缺失数字保持 null。
 */

const { num } = require("./num-utils.cjs");
const { tradingDateStatus } = require("./market-time-rules.cjs");

const TAPE_CACHE_MS = 2_000;
const HOT_CACHE_MS = 60_000;
const BREADTH_CACHE_MS = 10_000;
const BIG_ORDER_RMB = 1_000_000;

function tencentSymbol(code) {
  const c = String(code || "");
  if (/^(?:4|8)\d{5}$/.test(c) || /^92\d{4}$/.test(c)) return `bj${c}`;
  if (/^(?:5\d|60|68|11|90)\d{4}$/.test(c)) return `sh${c}`;
  return `sz${c}`;
}

/** 腾讯 qt 文本 → 五档与内外盘。量单位：手。 */
function parseOrderBook(text, code) {
  const match = String(text || "").match(/v_[a-z]{2}\d{6}="([^"]*)"/);
  if (!match) return null;
  const p = match[1].split("~");
  if (p.length < 40 || String(p[2]) !== String(code)) return null;
  const level = (priceIdx, volIdx) => {
    const price = num(p[priceIdx]);
    const volume = num(p[volIdx]);
    return price !== null && price > 0 ? { price, volume: volume !== null && volume >= 0 ? volume : null } : null;
  };
  const bids = [9, 11, 13, 15, 17].map(i => level(i, i + 1)).filter(Boolean);
  const asks = [19, 21, 23, 25, 27].map(i => level(i, i + 1)).filter(Boolean);
  const bidVol = bids.reduce((s, l) => s + (l.volume || 0), 0);
  const askVol = asks.reduce((s, l) => s + (l.volume || 0), 0);
  const latest = num(p[3]);
  const rawTime = String(p[30] || "");
  return {
    name: String(p[1] || ""),
    latest: latest !== null && latest > 0 ? latest : null,
    preClose: num(p[4]),
    changePct: num(p[32]),
    bids,
    asks,
    outerVolume: num(p[7]),
    innerVolume: num(p[8]),
    // 委比 = (委买 - 委卖) / (委买 + 委卖)
    commissionRatio: bidVol + askVol > 0 ? Math.round(((bidVol - askVol) / (bidVol + askVol)) * 10000) / 100 : null,
    tradingDate: /^\d{8}/.test(rawTime) ? `${rawTime.slice(0, 4)}-${rawTime.slice(4, 6)}-${rawTime.slice(6, 8)}` : "",
    time: /^\d{14}/.test(rawTime) ? `${rawTime.slice(8, 10)}:${rawTime.slice(10, 12)}:${rawTime.slice(12, 14)}` : ""
  };
}

/** 腾讯逐笔 "idx/HH:mm:ss/price/change/volume(手)/amount/B|S|M" → 结构化。 */
function parseTicks(text) {
  const match = String(text || "").match(/\[\s*\d+\s*,\s*"([^"]*)"\s*\]/);
  if (!match) return [];
  return match[1].split("|").map(row => {
    const [idx, time, price, change, volume, amount, side] = row.split("/");
    const p = num(price);
    if (!/^\d{2}:\d{2}:\d{2}$/.test(String(time)) || p === null || p <= 0) return null;
    const amt = num(amount);
    return {
      seq: Number(idx) || 0,
      time,
      price: p,
      change: num(change),
      volume: num(volume),
      amount: amt,
      side: side === "B" ? "buy" : side === "S" ? "sell" : "neutral",
      big: amt !== null && amt >= BIG_ORDER_RMB
    };
  }).filter(Boolean);
}

/** 东方财富逐笔 "HH:mm:ss,price,volume(手),?,side(1卖/2买)" → 结构化（腾讯不覆盖北交所逐笔时兜底）。 */
function parseEastTicks(json, code = "") {
  const rows = Array.isArray(json?.data?.details) ? json.data.details : [];
  const unitSize = /^(?:11|12)\d{4}$/.test(String(code || "")) ? 10 : 100;
  return rows.map((row, index) => {
    const [time, price, volume, , side] = String(row || "").split(",");
    const p = num(price);
    const v = num(volume);
    if (!/^\d{2}:\d{2}:\d{2}$/.test(String(time)) || p === null || p <= 0) return null;
    const amount = v !== null && v >= 0 ? Math.round(p * v * unitSize) : null;
    return {
      seq: index, time, price: p, change: null, volume: v, amount,
      side: side === "2" ? "buy" : side === "1" ? "sell" : "neutral",
      big: amount !== null && amount >= BIG_ORDER_RMB
    };
  }).filter(Boolean);
}

function eastSecid(code) {
  return /^(?:5\d|60|68|11|90)\d{4}$/.test(code) ? `1.${code}` : `0.${code}`;
}

function summarizeTicks(ticks) {
  let buyAmount = 0;
  let sellAmount = 0;
  let bigBuyAmount = 0;
  let bigSellAmount = 0;
  let bigBuyCount = 0;
  let bigSellCount = 0;
  for (const t of ticks) {
    const amt = t.amount || 0;
    if (t.side === "buy") { buyAmount += amt; if (t.big) { bigBuyAmount += amt; bigBuyCount += 1; } }
    else if (t.side === "sell") { sellAmount += amt; if (t.big) { bigSellAmount += amt; bigSellCount += 1; } }
  }
  return {
    count: ticks.length,
    buyAmount: Math.round(buyAmount),
    sellAmount: Math.round(sellAmount),
    bigBuyAmount: Math.round(bigBuyAmount),
    bigSellAmount: Math.round(bigSellAmount),
    bigBuyCount,
    bigSellCount,
    netBigAmount: Math.round(bigBuyAmount - bigSellAmount),
    from: ticks[0]?.time || "",
    to: ticks.at(-1)?.time || ""
  };
}

function makeBreadthBuckets(sum) {
  return [
    { id: "limitUp", label: "涨停", tone: "up", count: sum([11]) },
    { id: "gt7", label: ">7%", tone: "up", count: sum([8, 9, 10]) },
    { id: "5to7", label: "5~7%", tone: "up", count: sum([6, 7]) },
    { id: "3to5", label: "3~5%", tone: "up", count: sum([4, 5]) },
    { id: "0to3", label: "0~3%", tone: "up", count: sum([1, 2, 3]) },
    { id: "flat", label: "平", tone: "flat", count: sum([0]) },
    { id: "0toM3", label: "0~-3%", tone: "down", count: sum([-1, -2, -3]) },
    { id: "M3toM5", label: "-3~-5%", tone: "down", count: sum([-4, -5]) },
    { id: "M5toM7", label: "-5~-7%", tone: "down", count: sum([-6, -7]) },
    { id: "ltM7", label: "<-7%", tone: "down", count: sum([-8, -9, -10]) },
    { id: "limitDown", label: "跌停", tone: "down", count: sum([-11]) }
  ];
}

/** 东方财富涨跌分布桶（"-11" 跌停 … "0" 平 … "11" 涨停；k 表示 k-1%~k%）→ 同花顺式 11 档。 */
function normalizeBreadth(json) {
  const fenbu = Array.isArray(json?.data?.fenbu) ? json.data.fenbu : null;
  if (!fenbu) return null;
  const raw = {};
  for (const item of fenbu) for (const [k, v] of Object.entries(item || {})) raw[Number(k)] = Number(v) || 0;
  const sum = keys => keys.reduce((s, k) => s + (raw[k] || 0), 0);
  const buckets = makeBreadthBuckets(sum);
  const up = sum([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  const down = sum([-1, -2, -3, -4, -5, -6, -7, -8, -9, -10, -11]);
  const flat = sum([0]);
  const total = up + down + flat;
  if (total <= 0) return null;
  const qdate = String(json?.data?.qdate || "");
  const preOpenPending = up === 0 && down === 0 && flat > 0;
  const temperature = preOpenPending ? null : Math.round((up / total) * 100);
  return {
    date: /^\d{8}$/.test(qdate) ? `${qdate.slice(0, 4)}-${qdate.slice(4, 6)}-${qdate.slice(6, 8)}` : "",
    buckets,
    up,
    down,
    flat,
    total,
    limitUp: raw[11] || 0,
    limitDown: raw[-11] || 0,
    preOpenPending,
    temperature,
    mood: preOpenPending ? "待开盘" : temperature >= 70 ? "普涨" : temperature >= 55 ? "偏暖" : temperature >= 45 ? "分化" : temperature >= 30 ? "偏冷" : "普跌"
  };
}

function normalizeHotList(json) {
  const list = Array.isArray(json?.data?.stock_list) ? json.data.stock_list : null;
  if (!list) return null;
  return list.map(item => {
    const code = String(item?.code || "");
    if (!/^\d{6}$/.test(code)) return null;
    const tag = item?.tag && typeof item.tag === "object" ? item.tag : {};
    return {
      rank: Number(item?.order) || 0,
      code,
      name: String(item?.name || code),
      changePct: num(item?.rise_and_fall),
      heat: num(item?.rate),
      rankChange: num(item?.hot_rank_chg),
      reason: String(item?.analyse_title || "").trim(),
      detail: String(item?.analyse || "").replace(/\s+/g, " ").trim().slice(0, 240),
      concepts: Array.isArray(tag.concept_tag) ? tag.concept_tag.slice(0, 3).map(String) : [],
      popularity: String(tag.popularity_tag || "")
    };
  }).filter(Boolean).sort((a, b) => a.rank - b.rank);
}

function createMarketPulseFeeds({ fetchJson, fetchText, now = () => Date.now() } = {}) {
  if (typeof fetchJson !== "function") throw new TypeError("fetchJson is required");
  if (typeof fetchText !== "function") throw new TypeError("fetchText is required");
  const cache = new Map();

  function attachSignal(flight, callerSignal) {
    if (!callerSignal) {
      const token = {};
      flight.waiters.add(token);
      return flight.pending.finally(() => flight.waiters.delete(token));
    }
    callerSignal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const token = {};
      flight.waiters.add(token);
      const cleanup = () => {
        flight.waiters.delete(token);
        callerSignal.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        cleanup();
        if (flight.waiters.size === 0) flight.controller.abort(callerSignal.reason);
        reject(callerSignal.reason || new DOMException("Aborted", "AbortError"));
      };
      callerSignal.addEventListener("abort", onAbort, { once: true });
      flight.pending.then(
        value => { cleanup(); resolve(value); },
        error => { cleanup(); reject(error); }
      );
    });
  }

  function cached(key, ttl, forceRefresh, loader, callerSignal) {
    callerSignal?.throwIfAborted?.();
    const hit = cache.get(key);
    if (!forceRefresh && hit?.value && hit.expiresAt > now()) return Promise.resolve(hit.value);
    if (hit?.flight && !hit.flight.controller.signal.aborted) return attachSignal(hit.flight, callerSignal);
    const controller = new AbortController();
    const flight = { controller, waiters: new Set(), pending: null };
    const pending = Promise.resolve().then(() => loader(controller.signal)).then(value => {
      if (!controller.signal.aborted && cache.get(key)?.flight === flight) {
        cache.set(key, { value, expiresAt: now() + ttl });
        while (cache.size > 64) cache.delete(cache.keys().next().value);
      }
      return value;
    }, error => {
      if (cache.get(key)?.flight === flight) {
        if (hit?.value) cache.set(key, { value: hit.value, expiresAt: hit.expiresAt });
        else cache.delete(key);
      }
      throw error;
    });
    pending.catch(() => {});
    flight.pending = pending;
    cache.set(key, { ...(hit?.value ? { value: hit.value, expiresAt: hit.expiresAt } : {}), flight });
    return attachSignal(flight, callerSignal);
  }

  async function stockTape({ code, forceRefresh = false, signal } = {}) {
    const clean = String(code || "").trim();
    if (!/^\d{6}$/.test(clean)) throw new Error("请输入六位证券代码");
    return cached(`tape:${clean}`, TAPE_CACHE_MS, forceRefresh, async (flightSignal) => {
      const sym = tencentSymbol(clean);
      const [quoteText, timelineText] = await Promise.all([
        fetchText(`https://qt.gtimg.cn/q=${sym}`, { signal: flightSignal }, 5000, "gb18030"),
        fetchText(`https://stock.gtimg.cn/data/index.php?appn=detail&action=timeline&c=${sym}`, { signal: flightSignal }, 5000, "gb18030").catch(() => { flightSignal?.throwIfAborted?.(); return ""; })
      ]);
      const book = parseOrderBook(quoteText, clean);
      if (!book) throw new Error("盘口数据暂时没取到");
      const dateMatch = String(timelineText).match(/\[\s*(\d{8})\s*,/);
      const timelineDate = dateMatch ? `${dateMatch[1].slice(0, 4)}-${dateMatch[1].slice(4, 6)}-${dateMatch[1].slice(6, 8)}` : "";
      const inPreMatchAuction = Boolean(book.time && book.time < "09:25:00");
      const crossDayStaleTimeline = Boolean(book.tradingDate && timelineDate && timelineDate < book.tradingDate);
      let recent = [];
      let tickSource = "腾讯证券逐笔";
      const phase = inPreMatchAuction
        ? (book.time >= "09:15:00" ? "call_auction" : "pre_open")
        : crossDayStaleTimeline ? "pre_open" : "trading";
      if (!inPreMatchAuction && !crossDayStaleTimeline) {
        // timeline 给出当天逐笔分页；取最后两页拼出最近约 140 笔成交。
        const pageMatch = String(timelineText).match(/"([^"]*)"/);
        const pageCount = pageMatch ? pageMatch[1].split("|").filter(Boolean).length : 0;
        const pages = pageCount > 0 ? [...new Set([Math.max(0, pageCount - 2), pageCount - 1])] : [0];
        const texts = await Promise.all(pages.map(page =>
          fetchText(`https://stock.gtimg.cn/data/index.php?appn=detail&action=data&c=${sym}&p=${page}`, { signal: flightSignal }, 5000, "gb18030").catch(() => { flightSignal?.throwIfAborted?.(); return ""; })
        ));
        const seen = new Set();
        const ticks = texts.flatMap(parseTicks).filter(t => {
          const key = `${t.time}:${t.seq}:${t.price}:${t.volume}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        }).sort((a, b) => a.time.localeCompare(b.time) || a.seq - b.seq);
        recent = ticks.slice(-120);
        if (!recent.length) {
          flightSignal?.throwIfAborted?.();
          // 腾讯逐笔不覆盖北交所：改读东方财富逐笔（只有量，成交额按 价 × 手 × 100 计算）。
          const json = await fetchJson(`https://push2.eastmoney.com/api/qt/stock/details/get?secid=${eastSecid(clean)}&fields1=f1,f2,f3,f4&fields2=f51,f52,f53,f54,f55&pos=-120`,
            { signal: flightSignal, headers: { Referer: "https://quote.eastmoney.com/" } }, 5000).catch(() => { flightSignal?.throwIfAborted?.(); return null; });
          recent = parseEastTicks(json, clean).slice(-120);
          if (recent.length) tickSource = "东方财富逐笔";
        }
      }
      return {
        code: clean,
        fetchedAt: new Date(now()).toISOString(),
        ...book,
        phase,
        ticks: recent.slice().reverse(),
        tickSummary: summarizeTicks(recent),
        bigOrderThreshold: BIG_ORDER_RMB,
        source: `腾讯证券五档 · ${tickSource}`
      };
    }, signal);
  }

  /** 当日全部大单（≥100 万）：并发扫完腾讯逐笔全部分页，只保留大单，给分时图打点用。 */
  async function dayBigTrades({ code, forceRefresh = false, signal } = {}) {
    const clean = String(code || "").trim();
    if (!/^\d{6}$/.test(clean)) throw new Error("请输入六位证券代码");
    return cached(`big:${clean}`, 60_000, forceRefresh, async (flightSignal) => {
      const sym = tencentSymbol(clean);
      let timelineOk = false;
      let eastOk = false;
      let pageOkCount = 0;
      const timelineText = await fetchText(`https://stock.gtimg.cn/data/index.php?appn=detail&action=timeline&c=${sym}`, { signal: flightSignal }, 5000, "gb18030")
        .then(text => { timelineOk = true; return text; })
        .catch(() => { flightSignal?.throwIfAborted?.(); return ""; });
      const dateMatch = String(timelineText).match(/\[\s*(\d{8})\s*,/);
      const tradingDate = dateMatch ? `${dateMatch[1].slice(0, 4)}-${dateMatch[1].slice(4, 6)}-${dateMatch[1].slice(6, 8)}` : "";
      const pageMatch = String(timelineText).match(/"([^"]*)"/);
      const pageCount = Math.min(160, pageMatch ? pageMatch[1].split("|").filter(Boolean).length : 0);
      const trades = [];
      if (pageCount === 0) {
        flightSignal?.throwIfAborted?.();
        const json = await fetchJson(`https://push2.eastmoney.com/api/qt/stock/details/get?secid=${eastSecid(clean)}&fields1=f1,f2,f3,f4&fields2=f51,f52,f53,f54,f55&pos=-6000`,
          { signal: flightSignal, headers: { Referer: "https://quote.eastmoney.com/" } }, 8000)
          .then(res => { if (res && typeof res === "object") eastOk = true; return res; })
          .catch(() => { flightSignal?.throwIfAborted?.(); return null; });
        for (const t of parseEastTicks(json, clean)) if (t.big && t.side !== "neutral") trades.push(t);
      }
      for (let start = 0; start < pageCount; start += 8) {
        flightSignal?.throwIfAborted?.();
        const batch = Array.from({ length: Math.min(8, pageCount - start) }, (_, i) => start + i);
        const texts = await Promise.all(batch.map(page =>
          fetchText(`https://stock.gtimg.cn/data/index.php?appn=detail&action=data&c=${sym}&p=${page}`, { signal: flightSignal }, 5000, "gb18030")
            .then(text => { pageOkCount += 1; return text; })
            .catch(() => { flightSignal?.throwIfAborted?.(); return ""; })
        ));
        flightSignal?.throwIfAborted?.();
        for (const text of texts) for (const t of parseTicks(text)) if (t.big && t.side !== "neutral") trades.push(t);
      }
      if ((pageCount === 0 && !timelineOk && !eastOk) || (pageCount > 0 && pageOkCount === 0)) {
        throw new Error("大单逐笔数据暂时没取到");
      }
      trades.sort((a, b) => a.time.localeCompare(b.time) || a.seq - b.seq);
      // 汇总按全部 ≥100 万大单算；图上只打金额最大的 60 笔（大盘股一天上千笔，全画出来看不清）。
      const summary = summarizeTicks(trades);
      const MARKER_LIMIT = 60;
      const markers = trades.length <= MARKER_LIMIT ? trades : [...trades].sort((a, b) => (b.amount || 0) - (a.amount || 0)).slice(0, MARKER_LIMIT)
        .sort((a, b) => a.time.localeCompare(b.time) || a.seq - b.seq);
      const markerThreshold = markers.reduce((min, t) => Math.min(min, t.amount || Infinity), Infinity);
      return { code: clean, fetchedAt: new Date(now()).toISOString(), ...(tradingDate ? { tradingDate } : {}), pages: pageCount, trades: markers, summary,
        threshold: BIG_ORDER_RMB, markerThreshold: Number.isFinite(markerThreshold) ? Math.round(markerThreshold) : BIG_ORDER_RMB };
    }, signal);
  }

  async function hotList({ period = "hour", forceRefresh = false, signal } = {}) {
    const type = period === "day" ? "day" : "hour";
    return cached(`hot:${type}`, HOT_CACHE_MS, forceRefresh, async (flightSignal) => {
      const json = await fetchJson(
        `https://dq.10jqka.com.cn/fuyao/hot_list_data/out/hot_list/v1/stock?stock_type=a&type=${type}&list_type=normal`,
        { signal: flightSignal, headers: { Referer: "https://eq.10jqka.com.cn/" } },
        8000
      );
      const items = normalizeHotList(json);
      if (!items || !items.length) throw new Error("同花顺热股榜暂时没取到");
      return { period: type, fetchedAt: new Date(now()).toISOString(), items: items.slice(0, 50), source: "同花顺热股榜" };
    }, signal);
  }

  async function marketBreadth({ forceRefresh = false, signal } = {}) {
    return cached("breadth", BREADTH_CACHE_MS, forceRefresh, async (flightSignal) => {
      const json = await fetchJson(
        "https://push2ex.eastmoney.com/getTopicZDFenBu?ut=7eea3edcaed734bea9cbfc24409ed989&dpt=wz.ztzt",
        { signal: flightSignal, headers: { Referer: "https://quote.eastmoney.com/" } },
        8000
      );
      const currentMs = now();
      const value = normalizeBreadth(json);
      if (value) {
        return { ...value, fetchedAt: new Date(currentMs).toISOString(), source: "东方财富涨跌分布" };
      }
      const cn = new Date(currentMs + 8 * 3600_000);
      const todayCn = cn.toISOString().slice(0, 10);
      const minutes = cn.getUTCHours() * 60 + cn.getUTCMinutes();
      const inPreOpenReset = tradingDateStatus(todayCn) !== false && minutes >= 9 * 60 && minutes < 9 * 60 + 30;
      if (inPreOpenReset && Array.isArray(json?.data?.fenbu)) {
        const qdate = String(json?.data?.qdate || "");
        const parsedDate = /^\d{8}$/.test(qdate) ? `${qdate.slice(0, 4)}-${qdate.slice(4, 6)}-${qdate.slice(6, 8)}` : "";
        return {
          date: parsedDate >= todayCn ? parsedDate : todayCn,
          buckets: makeBreadthBuckets(() => 0),
          up: 0,
          down: 0,
          flat: 0,
          total: 0,
          limitUp: 0,
          limitDown: 0,
          preOpenPending: true,
          temperature: null,
          mood: "待开盘",
          fetchedAt: new Date(currentMs).toISOString(),
          source: "东方财富涨跌分布"
        };
      }
      const prior = cache.get("breadth")?.value;
      if (inPreOpenReset && prior) {
        return { ...prior, preOpenPending: true, temperature: null, mood: "待开盘", fetchedAt: new Date(currentMs).toISOString() };
      }
      throw new Error("涨跌分布暂时没取到");
    }, signal);
  }

  return { stockTape, dayBigTrades, hotList, marketBreadth };
}

module.exports = {
  createMarketPulseFeeds,
  parseOrderBook,
  parseTicks,
  summarizeTicks,
  normalizeBreadth,
  normalizeHotList,
  parseEastTicks,
  tencentSymbol
};
