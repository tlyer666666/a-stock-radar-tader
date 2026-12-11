"use strict";

const EAST_LIST = "https://push2.eastmoney.com/api/qt/clist/get";
const SINA_ETF_LIST = "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData";
const FIELDS = "f2,f3,f5,f6,f7,f8,f10,f12,f13,f14,f17,f18,f20,f441";
const PAGE_SIZE = 100;
const SINA_MAX_PAGES = 18;
const CACHE_MS = 30_000;
const EAST_COOLDOWN_MS = 5 * 60_000;
const HIGH_PREMIUM_PERCENT = 3;
const THEME_MIN_AMOUNT = 1e8;

const GROUPS = [
  { bucket: "MK0021", label: "A股" },
  { bucket: "MK0022", label: "货币", category: "货币" },
  { bucket: "MK0023", label: "跨境", category: "跨境" },
  { bucket: "MK0024", label: "商品", category: "商品" },
  { bucket: "MK0827", label: "商品", category: "商品" },
  { bucket: "MK0828", label: "债券", category: "债券" }
];

const CATEGORY_ORDER = ["宽基", "行业主题", "跨境", "商品", "债券", "货币"];
const BROAD_INDEX = /沪深300|中证500|中证1000|中证2000|中证800|中证全指|上证50|上证180|上证380|上证指数|深证100|深证50|深证成指|科创50|科创100|科创200|科创综指|科创创业50|创业板50|创业板200|创业板指|创业板|双创|A500|A100|A50|中小100|国证2000|北证50|综指/g;
const STRATEGY = /红利|低波|现金流|增强|价值|成长|质量|动量|等权|ESG|央企|国企|民企/;
// 东财「A股」分组偶尔混入投资港股/海外的 ETF（如港股低波红利），按名称兜底归入跨境；
// 沪港深、A+H 等同时投 A 股和港股的跨市场 ETF 不属于跨境，仍按 A 股处理。
const CROSS_BORDER_NAME = /港股|恒生|香港|H股|中概|纳指|纳斯达克|标普|道琼斯|美国|日经|日本|东证|德国|法国|英国|欧洲|亚太|东南亚|沙特|巴西|越南|印度|新兴市场|全球|海外|中韩|QDII/;
const DOMESTIC_MIX_NAME = /沪港深|A\+H|AH|两岸|中华/;
const MONEY_NAME = /货币|日利|添益|快线|快钱|保证金|日增利|理财金|活期|添富快线|现金添富|交易货币/;
const BOND_NAME = /债|短融|政金|国开|信用|城投|存单|利率|久期|可转债/;
const COMMODITY_NAME = /黄金(?!股)|金ETF|上海金|豆粕|有色期货|能源化工|白银|原油|商品期货|黄金9999/;
// 交易所规定可当日回转（T+0）交易的 ETF：跨境、商品（黄金/商品期货）、债券、货币；A 股股票型 ETF 为 T+1。
const T0_CATEGORIES = new Set(["跨境", "商品", "债券", "货币"]);
const isT0Category = category => T0_CATEGORIES.has(category);

function num(value) {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() && value !== "-" ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

function premiumPercent(price, iopv) {
  const p = num(price), nav = num(iopv);
  if (p === null || nav === null || p <= 0 || nav <= 0) return null;
  return Math.round((p / nav - 1) * 10000) / 100;
}

function classifyEtf(bucket, name) {
  const group = GROUPS.find(item => item.bucket === bucket);
  if (group?.category) return group.category;
  const base = String(name || "").replace(/^XD/, "").split(/ETF|LOF/i)[0];
  if (MONEY_NAME.test(base)) return "货币";
  if (CROSS_BORDER_NAME.test(base) && !DOMESTIC_MIX_NAME.test(base)) return "跨境";
  if (STRATEGY.test(base)) return "行业主题";
  const matched = base.match(BROAD_INDEX);
  const rest = base.replace(BROAD_INDEX, "").replace(/^(中证|国证|上证|深证)/, "").replace(/\d+|指数/g, "").trim();
  return matched && !rest ? "宽基" : "行业主题";
}

function normalizeRow(raw, bucket) {
  const code = String(raw?.f12 || "").trim();
  if (!/^\d{6}$/.test(code)) return null;
  const name = String(raw?.f14 || code).trim();
  const market = Number(raw?.f13) === 1 ? 1 : 0;
  const rawLatest = num(raw?.f2);
  const latest = rawLatest !== null && rawLatest > 0 ? rawLatest : null;
  const rawOpen = num(raw?.f17);
  const open = rawOpen !== null && rawOpen > 0 ? rawOpen : null;
  const rawPreClose = num(raw?.f18);
  const preClose = rawPreClose !== null && rawPreClose > 0 ? rawPreClose : null;
  const iopv = num(raw?.f441);
  const category = classifyEtf(bucket, name);
  return {
    code, name, secid: `${market}.${code}`, category, t0: isT0Category(category),
    latest, changePct: latest !== null ? num(raw?.f3) : null, amplitude: num(raw?.f7), volume: num(raw?.f5), amount: num(raw?.f6), turnover: num(raw?.f8), volumeRatio: num(raw?.f10),
    open, preClose, scale: num(raw?.f20), iopv, premiumPct: category === "货币" ? null : premiumPercent(latest, iopv)
  };
}

function classifySinaEtf(code, name) {
  const cleanName = String(name || "").trim();
  const cleanCode = String(code || "").trim();
  if (BOND_NAME.test(cleanName)) return "债券";
  if (MONEY_NAME.test(cleanName)) return "货币";
  if (/^511(?:6\d\d|7\d\d|8\d\d|9\d\d)$/.test(cleanCode)) return "货币";
  if (/^511(?:0\d\d|1\d\d|2\d\d|3\d\d|5\d\d)$/.test(cleanCode)) return "债券";
  if (COMMODITY_NAME.test(cleanName)) return "商品";
  if (CROSS_BORDER_NAME.test(cleanName) && !DOMESTIC_MIX_NAME.test(cleanName)) return "跨境";
  if (/^(?:513\d{3}|15950\d|15951\d|15952\d|159605|159612|159632|159655|159660|159696|159740|159742|159792|159920|159941)$/.test(cleanCode) && !DOMESTIC_MIX_NAME.test(cleanName)) {
    return "跨境";
  }
  const normalized = cleanName
    .replace(/^创50/, "创业板50")
    .replace(/^双创50/, "科创创业50");
  return classifyEtf("MK0021", normalized);
}

function normalizeSinaRow(raw) {
  const code = String(raw?.code || "").trim();
  if (!/^\d{6}$/.test(code)) return null;
  const name = String(raw?.name || code).trim();
  const sym = String(raw?.symbol || "").toLowerCase();
  const market = sym.startsWith("sh") || (!sym.startsWith("sz") && code.startsWith("5")) ? 1 : 0;
  const rawTrade = num(raw?.trade);
  const latest = rawTrade !== null && rawTrade > 0 ? rawTrade : null;
  const rawPreClose = num(raw?.settlement);
  const preClose = rawPreClose !== null && rawPreClose > 0 ? rawPreClose : null;
  const rawOpen = num(raw?.open);
  const open = rawOpen !== null && rawOpen > 0 ? rawOpen : null;
  const rawHigh = num(raw?.high);
  const rawLow = num(raw?.low);
  const amplitude = rawHigh !== null && rawLow !== null && rawHigh > 0 && rawLow > 0 && preClose !== null
    ? Math.round(((rawHigh - rawLow) / preClose) * 10000) / 100
    : null;
  const rawVol = num(raw?.volume);
  const volume = rawVol !== null && rawVol >= 0 ? Math.round(rawVol / 100) : null;
  const rawAmount = num(raw?.amount);
  const amount = rawAmount !== null && rawAmount >= 0 ? rawAmount : null;
  const rawMktCap = num(raw?.mktcap);
  const scale = rawMktCap !== null && rawMktCap > 0 ? Math.round(rawMktCap * 10_000) : null;
  const category = classifySinaEtf(code, name);
  return {
    code, name, secid: `${market}.${code}`, category, t0: isT0Category(category),
    latest,
    changePct: latest !== null ? num(raw?.changepercent) : null,
    amplitude,
    volume,
    amount,
    turnover: num(raw?.turnoverratio),
    volumeRatio: null,
    open,
    preClose,
    scale,
    iopv: null,
    premiumPct: null
  };
}

function summarize(items, nowMs = Date.now()) {
  let rising = 0, falling = 0, flat = 0, totalAmount = 0, highPremium = 0, quotedCount = 0;
  for (const item of items) {
    if (item.amount !== null) totalAmount += item.amount;
    if (item.category === "货币") continue;
    if (item.premiumPct !== null && item.premiumPct > HIGH_PREMIUM_PERCENT) highPremium += 1;
    if (item.changePct === null || item.latest === null) continue;
    quotedCount += 1;
    if (item.changePct > 0) rising += 1;
    else if (item.changePct < 0) falling += 1;
    else flat += 1;
  }
  const cn = new Date(nowMs + 8 * 3600000);
  const preOpenNoTrade = cn.getUTCDay() !== 0 && cn.getUTCDay() !== 6 && (cn.getUTCHours() * 60 + cn.getUTCMinutes()) < 9 * 60 + 30 && totalAmount === 0;
  const byCategory = Object.fromEntries(CATEGORY_ORDER.map(category => [category, items.filter(item => item.category === category).length]));
  const t0Count = items.filter(item => item.t0).length;
  return { count: items.length, quotedCount, rising, falling, flat, totalAmount, highPremium: preOpenNoTrade ? 0 : highPremium, byCategory, t0Count };
}

function topThemes(items, limit = 5) {
  return items
    .filter(item => item.category === "行业主题" && item.changePct !== null && (item.amount ?? 0) >= THEME_MIN_AMOUNT)
    .sort((a, b) => b.changePct - a.changePct || (b.amount ?? 0) - (a.amount ?? 0))
    .slice(0, limit)
    .map(({ code, name, secid, changePct, amount }) => ({ code, name, secid, changePct, amount }));
}

function createEtfMarket({ fetchJson, fetchText = null, now = () => Date.now(), concurrency = 3 } = {}) {
  if (typeof fetchJson !== "function") throw new TypeError("fetchJson is required");
  let cached = null;
  let generation = 0;
  let eastmoneyDownUntil = 0;

  const MAX_PAGES = 50;
  const pageUrl = (bucket, page) => `${EAST_LIST}?pn=${page}&pz=${PAGE_SIZE}&po=1&np=1&fltt=2&invt=2&fid=f6&fs=b:${bucket}&fields=${FIELDS}`;
  const sinaPageUrl = (page) => `${SINA_ETF_LIST}?page=${page}&num=${PAGE_SIZE}&sort=amount&asc=0&node=etf_hq_fund`;

  async function readGroup(group, signal) {
    const first = await fetchJson(pageUrl(group.bucket, 1), { signal }, 15000);
    const total = Math.max(0, Number(first?.data?.total) || 0);
    const rows = Array.isArray(first?.data?.diff) ? [...first.data.diff] : [];
    const pages = Math.min(MAX_PAGES, Math.ceil(total / PAGE_SIZE));
    let partialError = null;
    for (let page = 2; page <= pages; page += 1) {
      signal?.throwIfAborted?.();
      try {
        const next = await fetchJson(pageUrl(group.bucket, page), { signal }, 15000);
        const diff = Array.isArray(next?.data?.diff) ? next.data.diff : [];
        if (!diff.length) break;
        rows.push(...diff);
      } catch (error) {
        signal?.throwIfAborted?.();
        partialError = error;
        break;
      }
    }
    return { items: rows.map(raw => normalizeRow(raw, group.bucket)).filter(Boolean), partialError };
  }

  async function readSinaFallback(signal) {
    const byCode = new Map();
    const headers = { Referer: "https://vip.stock.finance.sina.com.cn/mkt/" };
    const first = await fetchJson(sinaPageUrl(1), { signal, headers }, 12000);
    if (!Array.isArray(first) || !first.length) return { items: [], failedPages: 0 };
    for (const raw of first) {
      const item = normalizeSinaRow(raw);
      if (item && !byCode.has(item.code)) byCode.set(item.code, item);
    }
    if (first.length < PAGE_SIZE) {
      return {
        items: [...byCode.values()].sort((a, b) => (b.amount ?? -1) - (a.amount ?? -1)),
        failedPages: 0
      };
    }

    // 按批并发读取剩余页（按成交额降序），遇到不足一页或空页停止，单页失败不中断后续页并标记不完整。
    const batchSize = Math.max(2, Math.min(4, concurrency + 1));
    let nextPage = 2;
    let failedPages = 0;
    while (nextPage <= SINA_MAX_PAGES) {
      signal?.throwIfAborted?.();
      const batchPages = [];
      for (let i = 0; i < batchSize && nextPage <= SINA_MAX_PAGES; i += 1, nextPage += 1) {
        batchPages.push(nextPage);
      }
      const settled = await Promise.allSettled(
        batchPages.map(page => fetchJson(sinaPageUrl(page), { signal, headers }, 12000))
      );
      let reachedEnd = false;
      for (const res of settled) {
        if (res.status !== "fulfilled") {
          failedPages += 1;
          continue;
        }
        if (!Array.isArray(res.value) || res.value.length === 0) {
          reachedEnd = true;
          continue;
        }
        for (const raw of res.value) {
          const item = normalizeSinaRow(raw);
          if (item && !byCode.has(item.code)) byCode.set(item.code, item);
        }
        if (res.value.length < PAGE_SIZE) reachedEnd = true;
      }
      if (reachedEnd) break;
    }
    return {
      items: [...byCode.values()].sort((a, b) => (b.amount ?? -1) - (a.amount ?? -1)),
      failedPages
    };
  }

  /**
   * 新浪通道没有盘中 IOPV 与量比：用腾讯批量行情补齐（字段 78 = 实时净值估算 IOPV，49 = 量比），
   * 每批 60 只、最多 4 批并发；补不到的保持 null，不影响其余字段。
   */
  async function enrichFromTencent(items, signal) {
    if (typeof fetchText !== "function" || !items.length) return 0;
    const batches = [];
    for (let i = 0; i < items.length; i += 60) batches.push(items.slice(i, i + 60));
    const byCode = new Map(items.map(item => [item.code, item]));
    let enriched = 0;
    for (let i = 0; i < batches.length; i += 4) {
      signal?.throwIfAborted?.();
      const texts = await Promise.all(batches.slice(i, i + 4).map(batch =>
        fetchText(`https://qt.gtimg.cn/q=${batch.map(item => `${item.secid.startsWith("1.") ? "sh" : "sz"}${item.code}`).join(",")}`, { signal }, 6000, "gb18030")
          .catch(() => { signal?.throwIfAborted?.(); return ""; })
      ));
      signal?.throwIfAborted?.();
      for (const text of texts) {
        for (const line of String(text).split(";")) {
          const match = line.trim().match(/^v_(?:sh|sz)(\d{6})="([^"]*)"/);
          if (!match) continue;
          const item = byCode.get(match[1]);
          const p = match[2].split("~");
          if (!item || p.length < 80) continue;
          const iopv = num(p[78]);
          const volumeRatio = num(p[49]);
          if (iopv !== null && iopv > 0) {
            if (item.iopv === null) enriched += 1;
            item.iopv = iopv;
            item.premiumPct = item.category === "货币" ? null : premiumPercent(item.latest, iopv);
          }
          if (volumeRatio !== null && volumeRatio >= 0) item.volumeRatio = volumeRatio;
        }
      }
    }
    return enriched;
  }

  async function build(signal, { skipEastmoney = false } = {}) {
    const byCode = new Map();
    const warnings = [];
    let coreEquityMissing = false;
    const collectEastmoneyGroups = async () => {
      const groupWarnings = [];
      let missingCore = false;
      const results = new Array(GROUPS.length);
      let cursor = 0;
      const worker = async () => {
        while (cursor < GROUPS.length) {
          const index = cursor++;
          try {
            const { items, partialError } = await readGroup(GROUPS[index], signal);
            results[index] = { ok: true, items, partialError };
          } catch (error) {
            signal?.throwIfAborted?.();
            results[index] = { ok: false, error };
          }
        }
      };
      await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, GROUPS.length)) }, worker));
      results.forEach((result, index) => {
        if (!result.ok) {
          groupWarnings.push(`${GROUPS[index].label} ETF 本轮没读到（${String(result.error?.message || result.error).slice(0, 40)}），稍后自动重试`);
          if (index === 0) missingCore = true;
          return;
        }
        if (result.partialError) {
          groupWarnings.push(`${GROUPS[index].label} ETF 分页未读全（${String(result.partialError?.message || result.partialError).slice(0, 40)}），稍后自动重试`);
        }
        if (index === 0 && result.items.length === 0) missingCore = true;
        for (const item of result.items) if (!byCode.has(item.code)) byCode.set(item.code, item);
      });
      return { groupWarnings, missingCore };
    };

    if (!skipEastmoney) {
      const { groupWarnings, missingCore } = await collectEastmoneyGroups();
      warnings.push(...groupWarnings);
      coreEquityMissing = missingCore;
    }

    if (byCode.size === 0 || coreEquityMissing) {
      if (byCode.size === 0 && !skipEastmoney) eastmoneyDownUntil = now() + EAST_COOLDOWN_MS;
      let sinaFailureWarning = "";
      try {
        const sinaResult = await readSinaFallback(signal);
        const sinaItems = sinaResult.items;
        const sinaFailedPages = sinaResult.failedPages;
        if (sinaItems.length > 0) {
          const enriched = await enrichFromTencent(sinaItems, signal).catch(() => { signal?.throwIfAborted?.(); return 0; });
          if (byCode.size === 0) {
            const sinaWarnings = [enriched > 0
              ? `东方财富列表通道暂不可用，已自动切换新浪财经 ETF 行情；溢价率与量比由腾讯实时净值补齐（${enriched}/${sinaItems.length} 只）`
              : "东方财富列表通道暂不可用，已自动切换新浪财经 ETF 实时行情（暂不含盘中 IOPV 溢价率与量比）"];
            if (sinaFailedPages > 0) sinaWarnings.push(`新浪备用通道有 ${sinaFailedPages} 页读取失败，当前 ETF 列表可能不完整`);
            return {
              fetchedAt: new Date(now()).toISOString(),
              items: sinaItems,
              summary: summarize(sinaItems, now()),
              topThemes: topThemes(sinaItems),
              highPremiumPercent: HIGH_PREMIUM_PERCENT,
              complete: sinaFailedPages === 0,
              source: enriched > 0 ? "新浪财经 ETF 行情 + 腾讯实时净值（备用通道）" : "新浪财经 ETF 实时行情（备用通道）",
              warnings: sinaWarnings
            };
          }
          for (const item of sinaItems) {
            if (!byCode.has(item.code)) byCode.set(item.code, item);
          }
        } else {
          sinaFailureWarning = "新浪备用通道本轮未返回有效 ETF 行情，稍后自动重试";
        }
      } catch (sinaError) {
        signal?.throwIfAborted?.();
        sinaFailureWarning = `新浪备用通道暂不可用（${String(sinaError?.message || sinaError).slice(0, 40)}），稍后自动重试`;
      }
      if (skipEastmoney && byCode.size === 0) {
        // 冷却期内新浪备用也失败时立即回探东方财富，避免静默返回空列表且无告警。
        const { groupWarnings } = await collectEastmoneyGroups();
        if (byCode.size > 0 && groupWarnings.length === 0) {
          eastmoneyDownUntil = 0;
        } else {
          warnings.push(...groupWarnings);
          if (sinaFailureWarning) warnings.push(sinaFailureWarning);
        }
      } else if (sinaFailureWarning && byCode.size === 0) {
        warnings.push(sinaFailureWarning);
      }
    } else if (warnings.length === 0) {
      eastmoneyDownUntil = 0;
    }

    const items = [...byCode.values()].sort((a, b) => (b.amount ?? -1) - (a.amount ?? -1));
    return {
      fetchedAt: new Date(now()).toISOString(),
      items,
      summary: summarize(items, now()),
      topThemes: topThemes(items),
      highPremiumPercent: HIGH_PREMIUM_PERCENT,
      complete: items.length > 0 && warnings.length === 0,
      source: "东方财富 ETF 行情",
      warnings: [...new Set(warnings)]
    };
  }

  let activeFlight = null;

  function attachFlightSignal(flight, signal) {
    if (!signal) {
      const token = {};
      flight.waiters.add(token);
      return flight.promise.finally(() => flight.waiters.delete(token));
    }
    signal.throwIfAborted?.();
    return new Promise((resolve, reject) => {
      const token = {};
      flight.waiters.add(token);
      const cleanup = () => {
        flight.waiters.delete(token);
        signal.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        cleanup();
        if (flight.waiters.size === 0) {
          if (activeFlight === flight) activeFlight = null;
          flight.controller.abort(signal.reason);
        }
        reject(signal.reason || new DOMException("Aborted", "AbortError"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      flight.promise.then(
        value => { cleanup(); resolve(value); },
        error => { cleanup(); reject(error); }
      );
    });
  }

  return {
    async load({ forceRefresh = false, signal } = {}) {
      signal?.throwIfAborted?.();
      if (!forceRefresh && cached && cached.expiresAt > now()) return cached.value;
      if (!forceRefresh && activeFlight && !activeFlight.controller.signal.aborted) return attachFlightSignal(activeFlight, signal);
      const currentGen = ++generation;
      const skipEastmoney = !forceRefresh && eastmoneyDownUntil > now();
      const controller = new AbortController();
      const flightObj = { controller, waiters: new Set(), promise: null };
      const promise = build(controller.signal, { skipEastmoney }).then(value => {
        const keepPrevComplete = cached?.value?.complete
          && !value.complete
          && value.items.length < cached.value.items.length * 0.5
          && (now() - Date.parse(cached.value.fetchedAt || "") <= 5 * 60_000);
        if (keepPrevComplete) {
          if (currentGen === generation && !controller.signal.aborted) {
            cached = { value: cached.value, expiresAt: now() + 10_000 };
          }
          return cached.value;
        }
        if (currentGen === generation && !controller.signal.aborted && value.items.length) {
          cached = { value, expiresAt: now() + (value.complete ? CACHE_MS : 10_000) };
        }
        return value;
      }).finally(() => {
        if (activeFlight === flightObj) {
          activeFlight = null;
        }
      });
      promise.catch(() => {});
      flightObj.promise = promise;
      activeFlight = flightObj;
      return attachFlightSignal(flightObj, signal);
    }
  };
}

module.exports = { createEtfMarket, classifyEtf, premiumPercent, normalizeRow, isT0Category };
