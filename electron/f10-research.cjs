"use strict";

/**
 * A 股机构级 F10 深度投研数据采集器：
 * 并行读取公开 F10（公司概况与核心题材、分产品主营业务与经营评述、多年/多季完整财务指标、
 * 券商一致盈利预测与评级、行业估值与杜邦横向对标、股东户数/十大流通股东/限售解禁、融资融券杠杆资金）。
 *
 * 任一子接口失败时降级返回 null，不阻塞其余维度；F10 基础数据缓存 4 小时，融资融券缓存 15 分钟。
 */

const { num } = require("./num-utils.cjs");
const EXCHANGE_FUND_RE = /^(?:5(?:0|1|2|6|8)\d{4}|159\d{3}|16\d{4}|184\d{3})$/;

const EM_HEADERS = {
  Referer: "https://emweb.securities.eastmoney.com/",
  "User-Agent": "Mozilla/5.0"
};
const DC_HEADERS = {
  Referer: "https://data.eastmoney.com/",
  "User-Agent": "Mozilla/5.0"
};

const F10_CACHE_MS = 4 * 3600_000;
const MARGIN_CACHE_MS = 15 * 60_000;
const MAX_CACHE_ENTRIES = 160;

const round = (value, digits = 2) => {
  const n = num(value);
  return n === null ? null : Number(n.toFixed(digits));
};
const yi = (value, digits = 2) => {
  const n = num(value);
  return n === null ? null : Number((n / 1e8).toFixed(digits));
};
const wan = (value, digits = 1) => {
  const n = num(value);
  return n === null ? null : Number((n / 1e4).toFixed(digits));
};
const pct = (value, digits = 1) => {
  const n = num(value);
  return n === null ? null : Number((n * 100).toFixed(digits));
};
const clip = (value, max) => {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return [...text].length > max ? `${[...text].slice(0, max - 1).join("")}…` : text;
};
const take = (value, max) => (Array.isArray(value) ? value : []).slice(0, max);

/** 6 位 A 股代码 → 东财 F10 证券代码（SH/SZ/BJ）；场内 ETF/LOF 基金直接返回空串。 */
function toEmSecCode(code) {
  const clean = String(code || "").trim();
  if (!/^\d{6}$/.test(clean) || EXCHANGE_FUND_RE.test(clean)) return "";
  if (clean.startsWith("6")) return `SH${clean}`;
  if (clean.startsWith("92") || clean.startsWith("8") || clean.startsWith("4")) return `BJ${clean}`;
  if (clean.startsWith("0") || clean.startsWith("3")) return `SZ${clean}`;
  return "";
}

function normalizeBusiness(bizRaw) {
  if (!bizRaw || typeof bizRaw !== "object") return null;
  const rows = Array.isArray(bizRaw.zygcfx) ? bizRaw.zygcfx : [];
  const pickLatestGroup = (type) => {
    const matching = rows.filter(item => String(item?.MAINOP_TYPE) === String(type) && item?.REPORT_DATE);
    if (!matching.length) return [];
    const dates = [...new Set(matching.map(item => String(item.REPORT_DATE).slice(0, 10)))].sort((a, b) => b.localeCompare(a));
    // 如果最新一期合并披露成 1 条总类，向下再找最近一期分产品明细，方便看到真正的业务结构。
    let chosenDate = dates[0];
    let picked = matching.filter(item => String(item.REPORT_DATE).slice(0, 10) === chosenDate);
    if (type === "2" && picked.length <= 1 && dates.length > 1) {
      const detailedDate = dates.find(date => matching.filter(item => String(item.REPORT_DATE).slice(0, 10) === date).length >= 2);
      if (detailedDate) {
        const detailed = matching.filter(item => String(item.REPORT_DATE).slice(0, 10) === detailedDate);
        picked = [...picked, ...detailed];
      }
    }
    return picked.slice(0, 8).map(item => ({
      period: String(item.REPORT_DATE).slice(0, 10),
      name: clip(item.ITEM_NAME, 24),
      revenueYi: yi(item.MAIN_BUSINESS_INCOME),
      ratioPct: pct(item.MBI_RATIO),
      grossMarginPct: pct(item.GROSS_RPOFIT_RATIO)
    })).filter(item => item.name);
  };
  const byIndustry = pickLatestGroup("1");
  const byProduct = pickLatestGroup("2");
  const reviewEntry = Array.isArray(bizRaw.jyps) ? bizRaw.jyps[0] : null;
  const managementReview = reviewEntry?.BUSINESS_REVIEW ? clip(reviewEntry.BUSINESS_REVIEW, 620) : "";
  const scope = Array.isArray(bizRaw.zyfw) && bizRaw.zyfw[0]?.MS ? clip(bizRaw.zyfw[0].MS, 220) : "";
  if (!byIndustry.length && !byProduct.length && !managementReview && !scope) return null;
  return {
    ...(scope ? { scope } : {}),
    ...(byIndustry.length ? { byIndustry } : {}),
    ...(byProduct.length ? { byProduct } : {}),
    ...(managementReview ? { managementReviewPeriod: String(reviewEntry.REPORT_DATE || "").slice(0, 10), managementReview } : {})
  };
}

function normalizeFinance(finRaw) {
  const rows = Array.isArray(finRaw?.data) ? finRaw.data : [];
  const series = rows.slice(0, 6).map(row => ({
    period: String(row?.REPORT_DATE || "").slice(0, 10),
    label: clip(row?.REPORT_DATE_NAME || "", 14),
    revenueYi: yi(row?.TOTALOPERATEREVE),
    revenueYoyPct: round(row?.TOTALOPERATEREVETZ, 1),
    netProfitYi: yi(row?.PARENTNETPROFIT),
    netProfitYoyPct: round(row?.PARENTNETPROFITTZ, 1),
    deductedProfitYi: yi(row?.KCFJCXSYJLR),
    deductedProfitYoyPct: round(row?.KCFJCXSYJLRTZ, 1),
    qRevYoyPct: round(row?.DJD_TOI_YOY, 1),
    qProfitYoyPct: round(row?.DJD_DPNP_YOY, 1),
    qProfitQoqPct: round(row?.DJD_DPNP_QOQ, 1),
    grossMarginPct: round(row?.XSMLL, 1),
    netMarginPct: round(row?.XSJLL, 1),
    roePct: round(row?.ROEJQ, 1),
    roicPct: round(row?.ROIC, 1),
    debtRatioPct: round(row?.ZCFZL, 1),
    currentRatio: round(row?.LD, 2),
    quickRatio: round(row?.SD, 2),
    inventoryDays: round(row?.CHZZTS, 1),
    receivableDays: round(row?.YSZKZZTS, 1),
    eps: round(row?.EPSJB, 3),
    opCashPerShare: round(row?.MGJYXJJE, 3),
    cashToRevPct: round(row?.JYXJLYYSR, 1)
  })).filter(item => item.period);
  if (!series.length) return null;

  const latest = series[0];
  const flags = [];
  if (latest.deductedProfitYi !== null && latest.netProfitYi !== null && latest.netProfitYi > 0 && latest.deductedProfitYi < latest.netProfitYi * 0.65) {
    flags.push(`扣非净利(${latest.deductedProfitYi}亿)明显低于归母净利(${latest.netProfitYi}亿)，存在非经常性损益依赖`);
  }
  if (latest.debtRatioPct !== null && latest.debtRatioPct >= 70) {
    flags.push(`资产负债率偏高(${latest.debtRatioPct}%)`);
  }
  if (latest.currentRatio !== null && latest.currentRatio < 1.0) {
    flags.push(`流动比率偏紧(${latest.currentRatio})`);
  }
  const negCashCount = series.slice(0, 3).filter(item => item.opCashPerShare !== null && item.opCashPerShare < 0).length;
  if (negCashCount >= 2) {
    flags.push(`近3期中有${negCashCount}期每股经营现金流为负，需重点核查回款与存货占用`);
  }
  return { series, flags };
}

function normalizeForecast(forecastRaw) {
  if (!forecastRaw || typeof forecastRaw !== "object") return null;
  const ratings = take(forecastRaw.pjtj, 4).map(item => ({
    period: clip(item?.DATE_TYPE, 10),
    consensus: clip(item?.COMPRE_RATING, 10),
    orgCount: num(item?.RATING_ORG_NUM),
    buy: num(item?.RATING_BUY_NUM) || 0,
    add: num(item?.RATING_ADD_NUM) || 0,
    neutral: num(item?.RATING_NEUTRAL_NUM) || 0,
    reduce: (num(item?.RATING_REDUCE_NUM) || 0) + (num(item?.RATING_SALE_NUM) || 0)
  })).filter(item => item.period && item.orgCount);

  const years = take(forecastRaw.yctj_list, 8).map(item => ({
    year: num(item?.YEAR),
    mark: String(item?.YEAR_MARK || ""),
    revenueYi: yi(item?.TOTAL_OPERATE_INCOME),
    netProfitYi: yi(item?.PARENT_NETPROFIT),
    eps: round(item?.EPS, 2),
    roePct: round(item?.ROE, 1),
    orgCount: num(item?.EPS_COUNT)
  })).filter(item => item.year !== null);

  const recentReports = take(forecastRaw.ycmx, 5).map(item => ({
    date: String(item?.PUBLISH_DATE || "").slice(0, 10),
    org: clip(item?.ORG_NAME_ABBR, 14),
    rating: clip(item?.RATING, 10),
    forecasts: [2, 3, 4].map(idx => ({
      year: num(item?.[`YEAR${idx}`]),
      eps: round(item?.[`EPS${idx}`], 2),
      netProfitYi: yi(item?.[`PARENT_NETPROFIT${idx}`])
    })).filter(row => row.year !== null && (row.eps !== null || row.netProfitYi !== null))
  })).filter(item => item.org);

  if (!ratings.length && !years.length && !recentReports.length) return null;
  return { ratings, years, recentReports };
}

function normalizeIndustryCompare(indRaw, targetCode) {
  if (!indRaw || typeof indRaw !== "object") return null;
  const gzbj = Array.isArray(indRaw.gzbj) ? indRaw.gzbj : [];
  const dbfx = Array.isArray(indRaw.dbfxbj) ? indRaw.dbfxbj : [];
  const dupontByCode = new Map(dbfx.map(item => [String(item?.CORRE_SECURITY_CODE || ""), item]));
  const summaryRows = {
    avg: gzbj.find(item => item?.CORRE_SECURITY_NAME === "行业平均"),
    median: gzbj.find(item => item?.CORRE_SECURITY_NAME === "行业中值")
  };
  const dupontMedian = dbfx.find(item => item?.CORRE_SECURITY_NAME === "行业中值");

  const companyRows = gzbj.filter(item => /^\d{6}$/.test(String(item?.CORRE_SECURITY_CODE || "")));
  const selfRow = companyRows.find(item => String(item.CORRE_SECURITY_CODE) === targetCode);
  const picked = [
    ...(selfRow ? [selfRow] : []),
    ...companyRows.filter(item => String(item.CORRE_SECURITY_CODE) !== targetCode)
  ].slice(0, 8).map(item => {
    const code = String(item.CORRE_SECURITY_CODE);
    const dp = dupontByCode.get(code);
    return {
      code,
      name: clip(item.CORRE_SECURITY_NAME, 12),
      isSelf: code === targetCode,
      peTtm: round(item.PE_TTM, 1),
      pe1Y: round(item.PE_1Y, 1),
      pbMrq: round(item.PB_MRQ, 2),
      peg: round(item.PEG, 2),
      roePct: round(dp?.ROEPJ_L1 ?? dp?.ROE_AVG, 1),
      netMarginPct: round(dp?.XSJLL_L1 ?? dp?.XSJLL_AVG, 1)
    };
  });

  if (!picked.length && !summaryRows.median) return null;
  return {
    valuationBenchmark: {
      avgPeTtm: round(summaryRows.avg?.PE_TTM, 1),
      medianPeTtm: round(summaryRows.median?.PE_TTM, 1),
      medianPe1Y: round(summaryRows.median?.PE_1Y, 1),
      avgPbMrq: round(summaryRows.avg?.PB_MRQ, 2),
      medianPbMrq: round(summaryRows.median?.PB_MRQ, 2),
      medianPeg: round(summaryRows.median?.PEG, 2),
      medianRoePct: round(dupontMedian?.ROEPJ_L1 ?? dupontMedian?.ROE_AVG, 1),
      medianNetMarginPct: round(dupontMedian?.XSJLL_L1 ?? dupontMedian?.XSJLL_AVG, 1)
    },
    peers: picked
  };
}

function normalizeShareholders(shRaw, nowMs = Date.now()) {
  if (!shRaw || typeof shRaw !== "object") return null;
  const controller = take(shRaw.sjkzr, 2).map(item => clip(item?.HOLDER_NAME, 30)).filter(Boolean).join("、");
  const holderCountTrend = take(shRaw.gdrs, 5).map(item => ({
    date: String(item?.END_DATE || "").slice(0, 10),
    count: num(item?.HOLDER_TOTAL_NUM),
    changePct: round(item?.TOTAL_NUM_RATIO, 1),
    avgFreeShares: num(item?.AVG_FREE_SHARES),
    focus: clip(item?.HOLD_FOCUS, 10),
    top10RatioPct: round(item?.HOLD_RATIO_TOTAL, 1)
  })).filter(item => item.date && item.count !== null);

  let chipDispersionSummary = "";
  if (holderCountTrend.length >= 2) {
    const newest = holderCountTrend[0];
    const oldest = holderCountTrend[holderCountTrend.length - 1];
    if (oldest.count > 0) {
      const spanPct = round(((newest.count - oldest.count) / oldest.count) * 100, 1);
      const direction = spanPct >= 30 ? "筹码显著向散户发散（警示）"
        : spanPct <= -15 ? "筹码持续向主力/机构集中（偏积极）"
          : "筹码集中度基本平稳";
      chipDispersionSummary = `${oldest.date}→${newest.date} 股东户数从 ${Math.round(oldest.count).toLocaleString("en-US")} 变至 ${Math.round(newest.count).toLocaleString("en-US")}（${spanPct >= 0 ? "+" : ""}${spanPct}%），${direction}`;
    }
  }

  const topHolders = take(shRaw.sdltgd, 6).map(item => ({
    name: clip(item?.HOLDER_NAME, 36),
    ratioPct: round(item?.FREE_HOLDNUM_RATIO, 2),
    change: clip(item?.HOLDNUM_CHANGE_NAME || item?.HOLD_NUM_CHANGE || "", 12),
    type: clip(item?.HOLDER_TYPE, 12)
  })).filter(item => item.name);

  const instTags = new Set();
  for (const h of topHolders) {
    if (/社保/.test(h.name) || /社保/.test(h.type)) instTags.add("社保基金");
    if (/香港中央结算/.test(h.name)) instTags.add("北向陆股通");
    if (/汇金|证金|国新|诚通/.test(h.name)) instTags.add("国家队/央企资本");
    if (/保险|人寿|养老/.test(h.name) || /保险/.test(h.type)) instTags.add("险资/养老金");
    if (/ETF|基金/.test(h.name) || /基金/.test(h.type)) instTags.add("公募/ETF");
  }

  const todayShanghai = new Date(nowMs + 8 * 3600_000).toISOString().slice(0, 10);
  const todayUtcMs = Date.parse(`${todayShanghai}T00:00:00Z`);
  const allUnlocks = (Array.isArray(shRaw.xsjj) ? shRaw.xsjj : []).map(item => {
    const date = String(item?.LIFT_DATE || "").slice(0, 10);
    const daysAway = /^\d{4}-\d{2}-\d{2}$/.test(date) ? Math.round((Date.parse(`${date}T00:00:00Z`) - todayUtcMs) / 86400_000) : null;
    return {
      date,
      daysAway,
      type: clip(item?.LIFT_TYPE, 22),
      totalShareRatioPct: round(item?.TOTAL_SHARES_RATIO, 2),
      freeShareRatioPct: round(item?.UNLIMITED_A_SHARES_RATIO, 2)
    };
  }).filter(item => item.date);
  const nearFutureUnlocks = allUnlocks
    .filter(item => item.daysAway !== null && item.daysAway >= -7)
    .sort((a, b) => a.daysAway - b.daysAway);
  const pastUnlocks = allUnlocks
    .filter(item => item.daysAway === null || item.daysAway < -7)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const unlockSchedule = [...nearFutureUnlocks, ...pastUnlocks].slice(0, 4);
  const nearTermUnlockRisk = allUnlocks.some(item => item.daysAway !== null && item.daysAway >= -7 && item.daysAway <= 180 && (item.totalShareRatioPct || 0) >= 3);

  if (!controller && !holderCountTrend.length && !topHolders.length && !unlockSchedule.length) return null;
  return {
    ...(controller ? { controller } : {}),
    ...(chipDispersionSummary ? { chipDispersionSummary } : {}),
    holderCountTrend,
    topHolders,
    institutionTags: [...instTags],
    unlockSchedule,
    nearTermUnlockRisk
  };
}

function normalizeMargin(rzrqRaw) {
  const rows = Array.isArray(rzrqRaw?.result?.data) ? rzrqRaw.result.data : [];
  const latest = rows[0];
  if (!latest) return null;
  return {
    date: String(latest.DATE || "").slice(0, 10),
    balanceYi: yi(latest.RZYE),
    balanceRatioPct: round(latest.RZYEZB, 2),
    netBuy1dYi: yi(latest.RZJME),
    netBuy3dYi: yi(latest.RZJME3D),
    netBuy5dYi: yi(latest.RZJME5D),
    netBuy10dYi: yi(latest.RZJME10D),
    shortBalanceWan: wan(latest.RQYE)
  };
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

function createF10Research({ fetchJson, now = () => Date.now() } = {}) {
  if (typeof fetchJson !== "function") throw new TypeError("fetchJson is required");
  const f10Cache = new Map();
  const marginCache = new Map();
  const f10Inflight = new Map();
  const marginInflight = new Map();

  const prune = (map, nowMs = now()) => {
    for (const [k, v] of map) {
      if (v.expiresAt <= nowMs) map.delete(k);
    }
    while (map.size > MAX_CACHE_ENTRIES) map.delete(map.keys().next().value);
  };

  async function safeFetch(url, headers, signal, tracker = null) {
    try {
      return await fetchJson(url, { signal, headers }, 8000);
    } catch (error) {
      if (error?.name === "AbortError" || signal?.aborted) throw error;
      if (tracker) tracker.failed += 1;
      return null;
    }
  }

  function runDeduplicated(inflightMap, key, signal, factory) {
    if (signal?.aborted) return Promise.reject(abortError(signal.reason));
    // 最后一位订阅者走掉时这次请求已被中止，但要等网络层回报才会离开表：这段时间里新来的调用方不能搭上它，否则拿到的是别人的「已取消」。
    let flight = inflightMap.get(key);
    if (flight?.controller.signal.aborted) flight = null;
    if (!flight) {
      const controller = new AbortController();
      const promise = (async () => factory(controller.signal))().finally(() => {
        if (inflightMap.get(key) === flight) inflightMap.delete(key);
      });
      flight = { promise, controller, waiters: 0 };
      inflightMap.set(key, flight);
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
    return attachSignal(flight.promise, signal, () => release(true)).then(
      value => { release(false); return value; },
      error => { release(false); throw error; }
    );
  }

  async function loadF10Core(code, { signal, forceRefresh = false } = {}) {
    const key = String(code || "").trim();
    const secCode = toEmSecCode(key);
    if (!secCode) throw new Error("请给出 6 位 A 股代码");
    const hit = !forceRefresh ? f10Cache.get(key) : null;
    if (hit && hit.expiresAt > now()) {
      f10Cache.delete(key);
      f10Cache.set(key, hit);
      return hit.value;
    }

    return runDeduplicated(f10Inflight, key, signal, async sharedSignal => {
      const status = { failed: 0 };
      const [surveyRaw, bizRaw, finRaw, shRaw, themeRaw, forecastRaw, indRaw] = await Promise.all([
        safeFetch(`https://emweb.securities.eastmoney.com/PC_HSF10/CompanySurvey/PageAjax?code=${secCode}`, EM_HEADERS, sharedSignal, status),
        safeFetch(`https://emweb.securities.eastmoney.com/PC_HSF10/BusinessAnalysis/PageAjax?code=${secCode}`, EM_HEADERS, sharedSignal, status),
        safeFetch(`https://emweb.securities.eastmoney.com/PC_HSF10/NewFinanceAnalysis/ZYZBAjaxNew?type=0&code=${secCode}`, EM_HEADERS, sharedSignal, status),
        safeFetch(`https://emweb.securities.eastmoney.com/PC_HSF10/ShareholderResearch/PageAjax?code=${secCode}`, EM_HEADERS, sharedSignal, status),
        safeFetch(`https://emweb.securities.eastmoney.com/PC_HSF10/CoreConception/PageAjax?code=${secCode}`, EM_HEADERS, sharedSignal, status),
        safeFetch(`https://emweb.securities.eastmoney.com/PC_HSF10/ProfitForecast/PageAjax?code=${secCode}`, EM_HEADERS, sharedSignal, status),
        safeFetch(`https://emweb.securities.eastmoney.com/PC_HSF10/IndustryAnalysis/PageAjax?code=${secCode}`, EM_HEADERS, sharedSignal, status)
      ]);

      const jbzl = Array.isArray(surveyRaw?.jbzl) ? surveyRaw.jbzl[0] : null;
      const company = jbzl ? {
        name: clip(jbzl.SECURITY_NAME_ABBR, 16),
        fullName: clip(jbzl.ORG_NAME, 36),
        industry: clip(jbzl.EM2016 || jbzl.INDUSTRYCSRC1, 30),
        market: clip(jbzl.SECURITY_TYPE || jbzl.TRADE_MARKET, 16),
        chairman: clip(jbzl.CHAIRMAN, 16)
      } : null;
      const themes = take(themeRaw?.hxtc, 4).map(item => ({
        keyword: clip(item?.KEY_CLASSIF, 16),
        content: clip(item?.MAINPOINT_CONTENT, 180)
      })).filter(item => item.content);

      const value = {
        code: key,
        secCode,
        company,
        themes,
        business: normalizeBusiness(bizRaw),
        finance: normalizeFinance(finRaw),
        forecast: normalizeForecast(forecastRaw),
        industryCompare: normalizeIndustryCompare(indRaw, key),
        shareholders: normalizeShareholders(shRaw, now()),
        fetchedAt: new Date(now()).toISOString(),
        source: "东方财富F10"
      };
      const hasAny = Boolean(value.company || value.business || value.finance || value.forecast || value.industryCompare || value.shareholders);
      if (hasAny && !sharedSignal.aborted) {
        const ttl = status.failed === 0 ? F10_CACHE_MS : 20_000;
        f10Cache.set(key, { value, expiresAt: now() + ttl });
        prune(f10Cache, now());
      }
      return value;
    });
  }

  async function loadMargin(code, { signal, forceRefresh = false } = {}) {
    const key = String(code || "").trim();
    if (!toEmSecCode(key)) return null;
    const hit = !forceRefresh ? marginCache.get(key) : null;
    if (hit && hit.expiresAt > now()) {
      marginCache.delete(key);
      marginCache.set(key, hit);
      return hit.value;
    }
    return runDeduplicated(marginInflight, key, signal, async sharedSignal => {
      const url = `https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPTA_WEB_RZRQ_GGMX&columns=ALL&filter=(SCODE%3D%22${key}%22)&pageSize=3&pageNumber=1&sortColumns=DATE&sortTypes=-1`;
      const raw = await safeFetch(url, DC_HEADERS, sharedSignal);
      const value = normalizeMargin(raw);
      if (value && !sharedSignal.aborted) {
        marginCache.set(key, { value, expiresAt: now() + MARGIN_CACHE_MS });
        prune(marginCache);
      }
      return value;
    });
  }

  async function load(code, { signal } = {}) {
    const [core, margin] = await Promise.all([
      loadF10Core(code, { signal }),
      loadMargin(code, { signal })
    ]);
    return { ...core, margin };
  }

  return { load, loadF10Core, loadMargin };
}

module.exports = {
  createF10Research,
  toEmSecCode,
  normalizeShareholders
};
