"use strict";

/**
 * 盘口异动雷达（短线精灵）：实时拉取全市场极速拉升（火箭发射/快速反弹/竞价上涨）、
 * 大手笔买卖（大笔买入/大笔卖出/有大买盘/有大卖盘）、急速跳水（高台跳水/加速下跌/竞价下跌）
 * 以及涨跌停异动（封涨停板/打开涨停板/封跌停板/打开跌停板）。
 *
 * 数据源：东方财富 push2ex.eastmoney.com/getAllStockChanges，通过调用方注入的 fetchJson 复用
 * 统一超时、字节上限和熔断策略；3 秒结果缓存 + 并发合并，避免高频轮询重复打上游。
 */

const { num } = require("./num-utils.cjs");

const CHANGES_URL = "https://push2ex.eastmoney.com/getAllStockChanges";
const CHANGES_UT = "7eea3edcaed734bea9cbfc24409ed989";
const CACHE_MS = 3_000;
const MAX_CACHE_ENTRIES = 16;

const ANOMALY_META = Object.freeze({
  8201: { label: "火箭发射", category: "surge", tone: "up", kind: "speed" },
  8202: { label: "快速反弹", category: "surge", tone: "up", kind: "speed" },
  8207: { label: "竞价上涨", category: "surge", tone: "up", kind: "speed" },
  8193: { label: "大笔买入", category: "big-buy", tone: "up", kind: "order" },
  64: { label: "有大买盘", category: "big-buy", tone: "up", kind: "order" },
  8194: { label: "大笔卖出", category: "big-sell", tone: "down", kind: "order" },
  128: { label: "有大卖盘", category: "big-sell", tone: "down", kind: "order" },
  8204: { label: "高台跳水", category: "dive", tone: "down", kind: "speed" },
  8203: { label: "加速下跌", category: "dive", tone: "down", kind: "speed" },
  8208: { label: "竞价下跌", category: "dive", tone: "down", kind: "speed" },
  4: { label: "封涨停板", category: "limit", tone: "up", kind: "seal" },
  16: { label: "打开涨停", category: "limit", tone: "warn", kind: "break" },
  8: { label: "封跌停板", category: "limit", tone: "down", kind: "seal" },
  32: { label: "打开跌停", category: "limit", tone: "up", kind: "break" },
  8213: { label: "60日新高", category: "breakout", tone: "up", kind: "highlow" },
  8215: { label: "60日大涨", category: "breakout", tone: "up", kind: "speed" },
  8214: { label: "60日新低", category: "dive", tone: "down", kind: "highlow" },
  8216: { label: "60日大跌", category: "dive", tone: "down", kind: "speed" }
});

const CATEGORY_TYPES = Object.freeze({
  all: [8201, 8202, 8193, 64, 8194, 128, 8204, 8203, 4, 16, 8, 32, 8207, 8208, 8213],
  surge: [8201, 8202, 8207],
  "big-buy": [8193, 64],
  "big-sell": [8194, 128],
  dive: [8204, 8203, 8208, 8214, 8216],
  limit: [4, 16, 8, 32],
  breakout: [8213, 8215]
});

function formatTime(rawTm) {
  const n = Math.trunc(Number(rawTm));
  if (!Number.isFinite(n) || n < 0) return "--:--:--";
  const padded = String(n).padStart(6, "0").slice(-6);
  return `${padded.slice(0, 2)}:${padded.slice(2, 4)}:${padded.slice(4, 6)}`;
}

function formatAmountCn(amount) {
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) return "";
  if (amount >= 1e8) return `${(amount / 1e8).toFixed(2)}亿`;
  if (amount >= 1e6) return `${Math.round(amount / 1e4).toLocaleString("en-US")}万`;
  if (amount >= 1e4) return `${(amount / 1e4).toFixed(1)}万`;
  return `${Math.round(amount)}元`;
}

function formatHandsCn(hands) {
  if (typeof hands !== "number" || !Number.isFinite(hands) || hands <= 0) return "";
  if (hands >= 10_000) return `${(hands / 10_000).toFixed(2)}万手`;
  return `${Math.round(hands).toLocaleString("en-US")}手`;
}

function ratioToPct(raw) {
  const v = num(raw);
  if (v === null) return null;
  return Math.round(v * 10000) / 100;
}

function parseAnomalyRow(raw, idx = 0) {
  if (!raw || typeof raw !== "object") return null;
  const code = String(raw.c || "").trim();
  if (!/^\d{6}$/.test(code)) return null;
  const typeCode = Number(raw.t);
  const meta = ANOMALY_META[typeCode];
  if (!meta) return null;

  const market = raw.m === 1 || raw.m === "1" ? 1 : 0;
  const secid = `${market}.${code}`;
  const name = String(raw.n || code).trim();
  const timeNum = Number.isFinite(Number(raw.tm)) ? Math.trunc(Number(raw.tm)) : 0;
  const time = formatTime(timeNum);
  const parts = String(raw.i || "").split(",").map(s => s.trim());

  let price = null;
  let changePct = null;
  let shares = null;
  let hands = null;
  let amount = null;
  let detail = "";

  if (meta.kind === "order") {
    // 8193 / 8194 / 64 / 128: "shares,price,changeRatio,amount"
    const s = num(parts[0]);
    const p = num(parts[1]);
    const pct = ratioToPct(parts[2]);
    const amt = num(parts[3]);
    shares = s !== null && s > 0 ? Math.round(s) : null;
    hands = shares !== null ? Math.max(1, Math.round(shares / 100)) : null;
    price = p !== null && p > 0 ? p : null;
    changePct = pct;
    amount = amt !== null && amt > 0 ? amt : (shares !== null && price !== null ? shares * price : null);
    const amtText = formatAmountCn(amount);
    const handsText = formatHandsCn(hands);
    detail = [amtText, handsText].filter(Boolean).join(" · ") || meta.label;
  } else if (meta.kind === "speed") {
    // 8201 / 8202 / 8203 / 8204 / 8207 / 8208: "changeRatio,price,changeRatio"
    const pct = ratioToPct(parts[0]);
    const p = num(parts[1]);
    price = p !== null && p > 0 ? p : null;
    changePct = pct;
    detail = changePct !== null
      ? `${meta.tone === "up" ? "急速拉升" : "急速下挫"}至 ${changePct >= 0 ? "+" : ""}${changePct.toFixed(2)}%`
      : meta.label;
  } else if (meta.kind === "highlow") {
    // 8213 / 8214: "extremePrice,price,changeRatio"
    const p = num(parts[1]) ?? num(parts[0]);
    const pct = ratioToPct(parts[2]);
    price = p !== null && p > 0 ? p : null;
    changePct = pct;
    detail = typeCode === 8213
      ? `创60日新高${price ? ` ${price.toFixed(2)}` : ""}`
      : `创60日新低${price ? ` ${price.toFixed(2)}` : ""}`;
  } else if (meta.kind === "seal") {
    // 4 / 8: "limitPrice,sealShares,price,changeRatio"
    const s = num(parts[1]);
    const p = num(parts[2]) ?? num(parts[0]);
    const pct = ratioToPct(parts[3]);
    shares = s !== null && s > 0 ? Math.round(s) : null;
    hands = shares !== null ? Math.max(1, Math.round(shares / 100)) : null;
    price = p !== null && p > 0 ? p : null;
    changePct = pct;
    amount = shares !== null && price !== null ? shares * price : null;
    const amtText = formatAmountCn(amount);
    detail = amtText ? `封单 ${amtText}${hands ? ` (${formatHandsCn(hands)})` : ""}` : meta.label;
  } else {
    // 16 / 32: "price,changeRatio"
    const p = num(parts[0]);
    const pct = ratioToPct(parts[1]);
    price = p !== null && p > 0 ? p : null;
    changePct = pct;
    detail = typeCode === 16 ? "涨停开板分歧" : "跌停翘板异动";
  }

  return {
    id: `${timeNum}-${code}-${typeCode}-${idx}`,
    time,
    timeNum,
    code,
    secid,
    name,
    typeCode,
    typeLabel: meta.label,
    category: meta.category,
    tone: meta.tone,
    price,
    changePct,
    shares,
    hands,
    amount,
    detail
  };
}

function summarizeAnomalies(items, marketTotal = null) {
  const parsedTotal = num(marketTotal);
  const counts = {
    total: items.length,
    marketTotal: parsedTotal !== null && parsedTotal >= items.length ? Math.round(parsedTotal) : items.length,
    surge: 0,
    bigBuy: 0,
    bigSell: 0,
    dive: 0,
    limit: 0,
    breakout: 0
  };
  let bullCount = 0;
  let bearCount = 0;
  let bigBuyAmount = 0;
  let bigSellAmount = 0;
  const stockHits = new Map();
  for (const item of items) {
    if (item.category === "surge") counts.surge += 1;
    else if (item.category === "big-buy") counts.bigBuy += 1;
    else if (item.category === "big-sell") counts.bigSell += 1;
    else if (item.category === "dive") counts.dive += 1;
    else if (item.category === "limit") counts.limit += 1;
    else if (item.category === "breakout") counts.breakout += 1;

    if (item.tone === "up") bullCount += 1;
    else bearCount += 1;

    if (item.category === "big-buy" && typeof item.amount === "number" && item.amount > 0) {
      bigBuyAmount += item.amount;
    } else if (item.category === "big-sell" && typeof item.amount === "number" && item.amount > 0) {
      bigSellAmount += item.amount;
    }

    if (item.tone === "up") {
      const prev = stockHits.get(item.code) || {
        code: item.code,
        secid: item.secid,
        name: item.name,
        count: 0,
        latestTime: item.time,
        latestLabel: item.typeLabel,
        changePct: item.changePct,
        totalAmount: 0
      };
      prev.count += 1;
      if (item.amount && item.amount > 0) prev.totalAmount += item.amount;
      stockHits.set(item.code, prev);
    }
  }
  const hotStocks = [...stockHits.values()]
    .filter(s => s.count >= 2)
    .sort((a, b) => b.count - a.count || b.totalAmount - a.totalAmount || (b.changePct ?? -99) - (a.changePct ?? -99))
    .slice(0, 8);
  const power = {
    bullCount,
    bearCount,
    bigBuyAmount: Math.round(bigBuyAmount),
    bigSellAmount: Math.round(bigSellAmount),
    netBigAmount: Math.round(bigBuyAmount - bigSellAmount)
  };
  return { counts, hotStocks, power };
}

function normalizeCategory(raw) {
  const key = String(raw || "all").trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(CATEGORY_TYPES, key) ? key : "all";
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

function createMarketAnomalies({ fetchJson, now = () => Date.now() } = {}) {
  if (typeof fetchJson !== "function") throw new TypeError("fetchJson is required");
  const cache = new Map();

  async function fetchCategory(category, limit) {
    const types = CATEGORY_TYPES[category] || CATEGORY_TYPES.all;
    const url = `${CHANGES_URL}?type=${types.join(",")}&ut=${CHANGES_UT}&pageindex=0&pagesize=${limit}&dpt=wzchanges`;
    const json = await fetchJson(url, { headers: { Referer: "https://quote.eastmoney.com/" } }, 8000);
    const rawRows = Array.isArray(json?.data?.allstock) ? json.data.allstock : [];
    const items = rawRows
      .map((row, idx) => parseAnomalyRow(row, idx))
      .filter(Boolean)
      .slice(0, limit);
    const { counts, hotStocks, power } = summarizeAnomalies(items, json?.data?.tc);
    return {
      fetchedAt: new Date(now()).toISOString(),
      category,
      items,
      counts,
      power,
      hotStocks,
      source: "东方财富盘口异动"
    };
  }

  async function load({ category = "all", limit = 60, forceRefresh = false, signal } = {}) {
    signal?.throwIfAborted?.();
    const cleanCategory = normalizeCategory(category);
    const cleanLimit = Math.max(10, Math.min(120, Math.round(Number(limit) || 60)));
    const key = `${cleanCategory}:${cleanLimit}`;
    const hit = cache.get(key);
    if (!forceRefresh && hit?.value && hit.expiresAt > now()) return hit.value;

    let pending = hit?.pending;
    if (!pending || forceRefresh) {
      pending = fetchCategory(cleanCategory, cleanLimit)
        .then(value => {
          if (cache.get(key)?.pending === pending) {
            cache.set(key, { value, expiresAt: now() + CACHE_MS });
            for (const [k, entry] of cache) {
              if (cache.size <= MAX_CACHE_ENTRIES) break;
              if (k !== key && !entry?.pending) cache.delete(k);
            }
          }
          return value;
        })
        .catch(err => {
          const current = cache.get(key);
          if (current?.pending === pending) {
            if (hit?.value) cache.set(key, { value: hit.value, expiresAt: hit.expiresAt });
            else cache.delete(key);
          }
          throw err;
        });
      cache.set(key, { ...hit, pending });
    }
    return waitWithSignal(pending, signal);
  }

  return { load, clearCache: () => cache.clear() };
}

module.exports = {
  ANOMALY_META,
  CATEGORY_TYPES,
  createMarketAnomalies,
  formatAmountCn,
  formatTime,
  parseAnomalyRow,
  summarizeAnomalies
};
