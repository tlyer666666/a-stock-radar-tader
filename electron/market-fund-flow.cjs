"use strict";

/**
 * 同花顺官方「资金流向（净流入 vs 净流出）」实时服务（免费公开接口，无需 API Key）：
 *   - 全 A 资金四档结构（官方零和口径）：
 *     stockpage.10jqka.com.cn/stock_page/api/v1/stockpage/funds/?code=883957&marketId=48
 *     （超大单/大单流入流出净额 + 中单/小单净额，与同花顺 App/网页端口径 100% 一致）
 *   - 全 A 成交额与涨跌幅：d.10jqka.com.cn/v6/realhead/bk_883957/defer/last.js（兼作四档结构兜底）
 *   - 行业资金流：data.10jqka.com.cn/funds/hyzjl/field/je/order/{desc,asc}/page/1/ajax/1/free/1/
 *   - 概念资金流：data.10jqka.com.cn/funds/gnzjl/field/je/order/{desc,asc}/page/1/ajax/1/free/1/
 *   - 个股资金流：data.10jqka.com.cn/funds/ggzjl/field/zjjlr/order/{desc,asc}/page/1/ajax/1/free/1/
 *
 * 并发与数值安全：
 *   - 30 秒缓存 + 引用计数单飞（single-flight），单调用方取消不污染共享请求；
 *   - 全 A 结构自带独立单飞去重，切换行业/概念/个股共享同一份全 A 快照；
 *   - 代际序号（generation）+ 中止检测防止陈旧或被取消的在途请求覆盖新缓存；
 *   - 净流入与净流出严格互斥（净流入 > 0，净流出 < 0），绝不把负值混入净流入红榜或重复显示；
 *   - 所有数值严格经 num-utils 解析，空串 / "--" 保持 null，绝不误转为 0。
 */

const { num } = require("./num-utils.cjs");
const { parseChineseMoney } = require("./sector-hot-boards.cjs");
const { tradingDateStatus } = require("./market-time-rules.cjs");

const SCOPES = Object.freeze(["industry", "concept", "stock"]);
const CACHE_TTL_MS = 30_000;
const MAX_STALE_MS = 30 * 60_000;

const THS_ALL_A_FUNDS_URL =
  "https://stockpage.10jqka.com.cn/stock_page/api/v1/stockpage/funds/?code=883957&marketId=48";
const THS_ALL_A_REALHEAD_URL =
  "https://d.10jqka.com.cn/v6/realhead/bk_883957/last.js";
const THS_REFERER = "https://q.10jqka.com.cn/";
const THS_STOCKPAGE_REFERER = "https://stockpage.10jqka.com.cn/";

function normalizeScope(value) {
  const key = String(value || "").trim().toLowerCase();
  return SCOPES.includes(key) ? key : "industry";
}

function decodeHtmlEntities(text) {
  return String(text || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function stripTags(html) {
  return decodeHtmlEntities(String(html || "").replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
}

function round2(n) {
  return n === null ? null : Math.round(n * 100) / 100;
}

function parsePct(raw) {
  const clean = stripTags(raw).replace(/%/g, "").replace(/^\+/, "").trim();
  return round2(num(clean));
}

function parseYiToYuan(raw) {
  const n = num(stripTags(raw));
  return n === null ? null : Math.round(n * 1e8);
}

function parseNonNegInt(raw) {
  const n = num(stripTags(raw));
  return n !== null && n >= 0 ? Math.round(n) : null;
}

function parsePositive(raw) {
  const n = num(stripTags(raw));
  return n !== null && n > 0 ? Math.round(n * 1000) / 1000 : null;
}

function extractTbodyRows(html) {
  const tbodyMatch = String(html || "").match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/i);
  if (!tbodyMatch) return [];
  const rows = [];
  const rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let m;
  while ((m = rowRe.exec(tbodyMatch[1])) !== null) {
    const cells = [];
    const tdRe = /<td[^>]*>([\s\S]*?)<\/td>/gi;
    let c;
    while ((c = tdRe.exec(m[1])) !== null) cells.push(c[1]);
    if (cells.length) rows.push(cells);
  }
  return rows;
}

function makeTier(id, label, inflowRaw, outflowRaw, netRaw = null) {
  const inflow = num(inflowRaw);
  const outflow = num(outflowRaw);
  const explicitNet = num(netRaw);
  if (inflow !== null && outflow !== null) {
    const roundedIn = Math.round(inflow);
    const roundedOut = Math.round(outflow);
    return {
      id,
      label,
      inflow: roundedIn,
      outflow: roundedOut,
      net: explicitNet !== null ? Math.round(explicitNet) : roundedIn - roundedOut
    };
  }
  if (explicitNet !== null) {
    return {
      id,
      label,
      inflow: null,
      outflow: null,
      net: Math.round(explicitNet)
    };
  }
  return null;
}

function computeInflowRatio(inflow, outflow) {
  const total = inflow + outflow;
  if (!(total > 0)) return null;
  const pct = Math.round((inflow / total) * 1000) / 10;
  return Math.max(0, Math.min(100, pct));
}

/**
 * 解析同花顺 stockpage 官方全 A 资金流接口（零和口径，与同花顺 App/网页端 100% 一致）：
 * mass_capital=超大单, big_capital=大单, medium_capital=中单, small_capital=小单。
 */
function parseThsOfficialMarketFunds(rawInput, meta = null) {
  let payload = rawInput;
  if (typeof rawInput === "string") {
    try {
      payload = JSON.parse(rawInput);
    } catch {
      return null;
    }
  }
  if (!payload || typeof payload !== "object") return null;
  if (payload.status_code !== undefined && Number(payload.status_code) !== 0) return null;
  const fundsData = payload?.data?.fundsData;
  const flow = fundsData?.largeOrderFlow || fundsData?.largeOrder || fundsData?.large_order_flow || fundsData;
  if (!flow || typeof flow !== "object") return null;

  const superLarge = makeTier("super", "超大单", flow.mass_capital_inflow, flow.mass_capital_outflow, flow.mass_capital_net_inflow);
  const large = makeTier("large", "大单", flow.big_capital_inflow, flow.big_capital_outflow, flow.big_capital_net_inflow);
  const medium = makeTier("medium", "中单", null, null, flow.medium_capital_net_inflow);
  const small = makeTier("small", "小单", null, null, flow.small_capital_net_inflow);
  if (!superLarge || !large || superLarge.inflow === null || superLarge.outflow === null || large.inflow === null || large.outflow === null) {
    return null;
  }

  const mainInflow = superLarge.inflow + large.inflow;
  const mainOutflow = superLarge.outflow + large.outflow;
  const mainNet = mainInflow - mainOutflow;
  const tiers = [superLarge, large, medium, small].filter(Boolean);

  return {
    name: String(meta?.name || "同花顺全A"),
    updateTime: String(meta?.updateTime || ""),
    changePct: meta?.changePct ?? null,
    totalAmount: meta?.totalAmount ?? null,
    mainInflow,
    mainOutflow,
    mainNet,
    mainInflowRatio: computeInflowRatio(mainInflow, mainOutflow),
    tiers
  };
}

/**
 * 解析同花顺全 A（bk_883957）realhead JSONP：
 * 优先提供全市场成交额(19)、涨跌幅(199112)、更新时间；同时在官方 funds 接口不可用时作兜底。
 */
function parseThsMarketFundStructure(text) {
  const raw = String(text || "");
  const left = raw.indexOf("(");
  const right = raw.lastIndexOf(")");
  if (left < 0 || right <= left) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw.slice(left + 1, right));
  } catch {
    return null;
  }
  const items = parsed?.items;
  if (!items || typeof items !== "object") return null;

  const superLarge = makeTier("super", "超大单", items["223"], items["224"]);
  const large = makeTier("large", "大单", items["225"], items["226"]);
  const medium = makeTier("medium", "中单", items["237"], items["238"]);
  const small = makeTier("small", "小单", items["259"], items["260"]);
  if (!superLarge || !large) return null;

  const mainInflow = superLarge.inflow + large.inflow;
  const mainOutflow = superLarge.outflow + large.outflow;
  const mainNet = mainInflow - mainOutflow;
  const totalAmount = num(items["19"]);
  const changePct = round2(num(items["199112"]));
  const tiers = [superLarge, large, medium, small].filter(Boolean);

  return {
    name: String(items.name || "同花顺全A"),
    updateTime: String(items.updateTime || ""),
    changePct,
    totalAmount: totalAmount !== null && totalAmount >= 0 ? Math.round(totalAmount) : null,
    mainInflow,
    mainOutflow,
    mainNet,
    mainInflowRatio: computeInflowRatio(mainInflow, mainOutflow),
    tiers
  };
}

/**
 * 解析同花顺行业 / 概念资金流表（hyzjl / gnzjl 11 列 HTML）：
 * [0]序号 [1]板块 [2]指数 [3]涨跌幅% [4]流入(亿) [5]流出(亿) [6]净额(亿)
 * [7]公司家数 [8]领涨股 [9]领涨股涨跌幅% [10]当前价
 */
function parseThsBoardFundFlow(html) {
  const rows = extractTbodyRows(html);
  const out = [];
  const seen = new Set();
  for (const cells of rows) {
    if (cells.length < 11) continue;
    const nameCell = cells[1];
    const name = stripTags(nameCell);
    const codeMatch = String(nameCell).match(/\/detail\/code\/(\d{6})/i);
    const code = codeMatch ? codeMatch[1] : "";
    const netInflow = parseYiToYuan(cells[6]);
    if (!code || !name || netInflow === null) continue;
    if (seen.has(code)) continue;
    seen.add(code);

    const leaderCell = cells[8];
    const leaderName = stripTags(leaderCell);
    const leaderCodeMatch = String(leaderCell).match(/stockpage\.10jqka\.com\.cn\/(\d{6})/i);
    const leaderCode = leaderCodeMatch ? leaderCodeMatch[1] : "";

    out.push({
      code,
      name,
      latest: parsePositive(cells[2]),
      changePct: parsePct(cells[3]),
      inflow: parseYiToYuan(cells[4]),
      outflow: parseYiToYuan(cells[5]),
      netInflow,
      amount: null,
      turnoverRate: null,
      memberCount: parseNonNegInt(cells[7]),
      leaderCode,
      leaderName: leaderName && leaderName !== "--" ? leaderName : "",
      leaderChangePct: parsePct(cells[9])
    });
  }
  return out;
}

/**
 * 解析同花顺个股资金流表（ggzjl 10 列 HTML）：
 * [0]序号 [1]代码 [2]简称 [3]最新价 [4]涨跌幅% [5]换手率% [6]流入资金 [7]流出资金 [8]净额 [9]成交额
 */
function parseThsStockFundFlow(html) {
  const rows = extractTbodyRows(html);
  const out = [];
  const seen = new Set();
  for (const cells of rows) {
    if (cells.length < 10) continue;
    const code = stripTags(cells[1]);
    const name = stripTags(cells[2]);
    const netInflow = parseChineseMoney(cells[8]);
    if (!/^\d{6}$/.test(code) || !name || netInflow === null) continue;
    if (seen.has(code)) continue;
    seen.add(code);

    out.push({
      code,
      name,
      latest: parsePositive(cells[3]),
      changePct: parsePct(cells[4]),
      inflow: parseChineseMoney(cells[6]),
      outflow: parseChineseMoney(cells[7]),
      netInflow,
      amount: parseChineseMoney(cells[9]),
      turnoverRate: parsePct(cells[5]),
      memberCount: null,
      leaderCode: code,
      leaderName: name,
      leaderChangePct: parsePct(cells[4])
    });
  }
  return out;
}

/**
 * 将同花顺降序/升序两页资金流按代码去重后严格分栏：
 *   - inflows：仅保留净流入 > 0，按净额从大到小排序；
 *   - outflows：仅保留净流出 < 0，按净额从小到大（流出绝对值从大到小）排序；
 * 两栏绝对互斥，绝不把负值误放进净流入红榜，也不会重复出现在左右两栏。
 */
function splitInflowOutflow(inflowRows, outflowRows) {
  const byCode = new Map();
  for (const item of [...(Array.isArray(inflowRows) ? inflowRows : []), ...(Array.isArray(outflowRows) ? outflowRows : [])]) {
    if (!item || typeof item.netInflow !== "number" || !Number.isFinite(item.netInflow)) continue;
    const key = item.code || item.name;
    if (!key || byCode.has(key)) continue;
    byCode.set(key, item);
  }
  const inflows = [];
  const outflows = [];
  for (const item of byCode.values()) {
    if (item.netInflow > 0) inflows.push(item);
    else if (item.netInflow < 0) outflows.push(item);
  }
  inflows.sort((a, b) => b.netInflow - a.netInflow || (b.changePct ?? -Infinity) - (a.changePct ?? -Infinity));
  outflows.sort((a, b) => a.netInflow - b.netInflow || (a.changePct ?? Infinity) - (b.changePct ?? Infinity));
  return { inflows, outflows };
}

function abortError(reason) {
  return reason instanceof Error ? reason : new DOMException("Aborted", "AbortError");
}

function attachSignal(promise, signal, onCancel) {
  if (!signal) return promise;
  if (signal.aborted) {
    onCancel?.();
    return Promise.reject(abortError(signal.reason));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      onCancel?.();
      reject(abortError(signal.reason));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener("abort", onAbort); resolve(value); },
      error => { signal.removeEventListener("abort", onAbort); reject(error); }
    );
  });
}

function createMarketFundFlow({ fetchText, getHexinToken = () => "", now = () => Date.now() }) {
  const cache = new Map();
  const inflight = new Map();
  const generations = new Map();
  let marketCache = null;
  let marketInflight = null;
  let marketInflightAt = 0;
  let marketGeneration = 0;

  const thsHeaders = (referer, withToken = true) => {
    const headers = { Referer: referer };
    if (withToken) {
      const token = String(getHexinToken() || "");
      if (token) {
        headers.Cookie = `v=${token}`;
        headers["hexin-v"] = token;
      }
    }
    return headers;
  };

  async function fetchMarketStructure(signal, forceRefresh) {
    if (signal?.aborted) throw abortError(signal.reason);
    if (!forceRefresh && marketCache && now() - marketCache.at < CACHE_TTL_MS) {
      return marketCache.value;
    }
    if (marketInflight && (!forceRefresh || now() - marketInflightAt < 5_000)) {
      return attachSignal(marketInflight, signal);
    }

    const gen = ++marketGeneration;
    marketInflightAt = now();
    const job = (async () => {
      const [officialRes, realheadRes] = await Promise.allSettled([
        fetchText(THS_ALL_A_FUNDS_URL, { headers: thsHeaders(THS_STOCKPAGE_REFERER, false) }, 5500, "utf-8"),
        fetchText(THS_ALL_A_REALHEAD_URL, { headers: thsHeaders(THS_REFERER, false) }, 5500, "utf-8")
      ]);
      const realhead = realheadRes.status === "fulfilled" ? parseThsMarketFundStructure(realheadRes.value) : null;
      const official = officialRes.status === "fulfilled"
        ? parseThsOfficialMarketFunds(officialRes.value, realhead)
        : null;
      const resolved = official || realhead;
      if (resolved && gen === marketGeneration) {
        marketCache = { at: now(), value: resolved };
      }
      const freshFallback = marketCache && now() - marketCache.at <= MAX_STALE_MS ? marketCache.value : null;
      return resolved || freshFallback || null;
    })().finally(() => {
      if (marketInflight === job) marketInflight = null;
    });

    marketInflight = job;
    try {
      return await attachSignal(job, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      return marketCache && now() - marketCache.at <= MAX_STALE_MS ? marketCache.value : null;
    }
  }

  async function fetchScope(scope, signal, forceRefresh) {
    const config = scope === "concept"
      ? {
          inUrl: "https://data.10jqka.com.cn/funds/gnzjl/field/je/order/desc/page/1/ajax/1/free/1/",
          outUrl: "https://data.10jqka.com.cn/funds/gnzjl/field/je/order/asc/page/1/ajax/1/free/1/",
          referer: "https://data.10jqka.com.cn/funds/gnzjl/",
          parser: parseThsBoardFundFlow,
          source: "同花顺概念资金流"
        }
      : scope === "stock"
        ? {
            inUrl: "https://data.10jqka.com.cn/funds/ggzjl/field/zjjlr/order/desc/page/1/ajax/1/free/1/",
            outUrl: "https://data.10jqka.com.cn/funds/ggzjl/field/zjjlr/order/asc/page/1/ajax/1/free/1/",
            referer: "https://data.10jqka.com.cn/funds/ggzjl/",
            parser: parseThsStockFundFlow,
            source: "同花顺个股资金流"
          }
        : {
            inUrl: "https://data.10jqka.com.cn/funds/hyzjl/field/je/order/desc/page/1/ajax/1/free/1/",
            outUrl: "https://data.10jqka.com.cn/funds/hyzjl/field/je/order/asc/page/1/ajax/1/free/1/",
            referer: "https://data.10jqka.com.cn/funds/hyzjl/",
            parser: parseThsBoardFundFlow,
            source: "同花顺行业资金流"
          };

    const headers = thsHeaders(config.referer, true);
    const [inRes, outRes, marketRes] = await Promise.allSettled([
      fetchText(config.inUrl, { signal, headers }, 7000, "gb18030"),
      fetchText(config.outUrl, { signal, headers }, 7000, "gb18030"),
      fetchMarketStructure(signal, forceRefresh)
    ]);

    if (signal?.aborted) throw abortError(signal.reason);

    const inOk = inRes.status === "fulfilled";
    const outOk = outRes.status === "fulfilled";
    const inRows = inOk ? config.parser(inRes.value) : [];
    const outRows = outOk ? config.parser(outRes.value) : [];
    const market = marketRes.status === "fulfilled" ? marketRes.value : null;

    const prevEntry = cache.get(scope);
    const prev = prevEntry && now() - prevEntry.at <= MAX_STALE_MS ? prevEntry.value : null;
    const cn = new Date(now() + 8 * 3600000);
    const todayCn = cn.toISOString().slice(0, 10);
    const isPreOpen = tradingDateStatus(todayCn) !== false && (cn.getUTCHours() * 60 + cn.getUTCMinutes()) < 9 * 60 + 30;

    if (!inRows.length && !outRows.length) {
      if (isPreOpen) {
        return prev
          ? { ...prev, fetchedAt: new Date(now()).toISOString(), preOpen: true }
          : { scope, fetchedAt: new Date(now()).toISOString(), source: config.source, partial: false, preOpen: true, market, inflows: [], outflows: [] };
      }
      throw new Error("同花顺资金流向明细暂时没取到");
    }

    const { inflows, outflows } = splitInflowOutflow(inRows, outRows);
    if (!inflows.length && !outflows.length && isPreOpen && prev && (prev.inflows?.length || prev.outflows?.length)) {
      return { ...prev, fetchedAt: new Date(now()).toISOString(), market: market || prev.market, preOpen: true };
    }
    const resolvedInflows = inflows.length ? inflows.slice(0, 20) : (!inOk && prev?.inflows?.length ? prev.inflows : []);
    const resolvedOutflows = outflows.length ? outflows.slice(0, 20) : (!outOk && prev?.outflows?.length ? prev.outflows : []);

    return {
      scope,
      fetchedAt: new Date(now()).toISOString(),
      source: config.source,
      partial: !inOk || !outOk,
      ...(isPreOpen && !resolvedInflows.length && !resolvedOutflows.length ? { preOpen: true } : {}),
      market,
      inflows: resolvedInflows,
      outflows: resolvedOutflows
    };
  }

  async function load({ scope: rawScope = "industry", forceRefresh = false, signal } = {}) {
    if (signal?.aborted) throw abortError(signal.reason);
    const scope = normalizeScope(rawScope);
    const cached = cache.get(scope);
    const ttlMs = cached?.value?.partial ? 5_000 : CACHE_TTL_MS;
    if (!forceRefresh && cached && now() - cached.at < ttlMs) {
      return cached.value;
    }

    // 最后一位订阅者走掉时这次请求已被中止，但要等网络层回报才会离开表：这段时间里新来的调用方不能搭上它，否则拿到的是别人的「已取消」。
    let flight = inflight.get(scope) || null;
    if (flight?.controller.signal.aborted) flight = null;
    if (flight && forceRefresh && now() - flight.startedAt >= 5_000) flight = null;
    if (!flight) {
      const generation = (generations.get(scope) || 0) + 1;
      generations.set(scope, generation);
      const controller = new AbortController();
      const promise = (async () => {
        const value = await fetchScope(scope, controller.signal, forceRefresh);
        if (!controller.signal.aborted && generations.get(scope) === generation && (!value.partial || !cached || now() - cached.at >= CACHE_TTL_MS)) {
          cache.set(scope, { at: now(), value });
        }
        return value;
      })().finally(() => {
        if (inflight.get(scope)?.generation === generation) {
          inflight.delete(scope);
        }
      });
      flight = { promise, controller, waiters: 0, generation, startedAt: now() };
      inflight.set(scope, flight);
    }

    flight.waiters += 1;
    let released = false;
    const release = (abortIfEmpty) => {
      if (released) return;
      released = true;
      flight.waiters -= 1;
      if (abortIfEmpty && flight.waiters <= 0) {
        flight.controller.abort();
      }
    };

    try {
      const value = await attachSignal(flight.promise, signal, () => release(true));
      release(false);
      return value;
    } catch (error) {
      release(false);
      if (signal?.aborted) throw error;
      if (cached && now() - cached.at <= MAX_STALE_MS) return cached.value;
      throw error;
    }
  }

  return {
    load,
    clearCache: () => {
      cache.clear();
      marketCache = null;
      marketInflight = null;
      marketGeneration += 1;
    }
  };
}

module.exports = {
  SCOPES,
  normalizeScope,
  parseThsOfficialMarketFunds,
  parseThsMarketFundStructure,
  parseThsBoardFundFlow,
  parseThsStockFundFlow,
  splitInflowOutflow,
  createMarketFundFlow
};
