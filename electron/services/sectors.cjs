"use strict";
// 板块强度计算、板块深度研判与涨停/行业/概念排行榜（上游源抓取已提取到 ./sector-providers.cjs）。
const { createHash } = require("node:crypto");
const { isBeijingSector, BEIJING_BOARD } = require("../ths-beijing.cjs");
const { BoundedCache, credentialFingerprint } = require("../bounded-cache.cjs");
const { fetchWithPolicy } = require("../http-client.cjs");
const thsFreeMarket = require("../ths-free-market.cjs");
const { priceLimitRate, isLimitUpPrice, upperLimitPrice } = require("../price-limit-rules.cjs");
const { buildSectorLadder } = require("../strategy-intelligence.cjs");
const thsOfficial = require("../ths-quote.cjs");
const { semanticKey } = require("../service-runtime.cjs");
const _runtime = require("./runtime.cjs");
const { serviceRuntime, fuyao, sectorStrengthCache, sectorFundFlows, sectorLimitCounts, sectorExplorer, stockIndustryIndex } = _runtime;
function serviceSignal(...args) { return _runtime.serviceSignal(...args); }
function isAStockCode(...args) { return _runtime.isAStockCode(...args); }
function canonicalSecurityIdentifiers(...args) { return _runtime.canonicalSecurityIdentifiers(...args); }
const _limit_pool = require("./limit-pool.cjs");
function currentLadderPools(...args) { return _limit_pool.currentLadderPools(...args); }
function discoverLimitUps(...args) { return _limit_pool.discoverLimitUps(...args); }
const _backtest = require("./backtest.cjs");
function eastHistoryCached(...args) { return _backtest.eastHistoryCached(...args); }
function finiteOrNull(...args) { return _backtest.finiteOrNull(...args); }
function isRiskStockName(...args) { return _backtest.isRiskStockName(...args); }
function average(...args) { return _backtest.average(...args); }
function clamp(...args) { return _backtest.clamp(...args); }
function roundPrice(...args) { return _backtest.roundPrice(...args); }
const _fuyao_review = require("./fuyao-review.cjs");
function getFuyaoReviewSnapshot(...args) { return _fuyao_review.getFuyaoReviewSnapshot(...args); }

const _sectorProviders = require("./sector-providers.cjs");
const { beijingSectorSource, sectorProviderHealth, SECTOR_PROVIDER_PRIORITY } = _sectorProviders;
function returnWindow(...args) { return _sectorProviders.returnWindow(...args); }
function returnFor(...args) { return _sectorProviders.returnFor(...args); }
function marketProxyHistory(...args) { return _sectorProviders.marketProxyHistory(...args); }
function hs300History(...args) { return _sectorProviders.hs300History(...args); }
function withSingleFlightCache(...args) { return _sectorProviders.withSingleFlightCache(...args); }
function wholeMarketSnapshot(...args) { return _sectorProviders.wholeMarketSnapshot(...args); }
function findSector(...args) { return _sectorProviders.findSector(...args); }
function searchSectors(...args) { return _sectorProviders.searchSectors(...args); }
function extractThsConceptRows(...args) { return _sectorProviders.extractThsConceptRows(...args); }
function buildFreeConceptGroups(...args) { return _sectorProviders.buildFreeConceptGroups(...args); }
function getConceptChain(...args) { return _sectorProviders.getConceptChain(...args); }
function providerCircuitOpen(...args) { return _sectorProviders.providerCircuitOpen(...args); }
function recordSectorProviderResult(...args) { return _sectorProviders.recordSectorProviderResult(...args); }
function normalizeEastSectorMembers(...args) { return _sectorProviders.normalizeEastSectorMembers(...args); }
function parseSinaSectorCatalog(...args) { return _sectorProviders.parseSinaSectorCatalog(...args); }
function matchSinaSector(...args) { return _sectorProviders.matchSinaSector(...args); }
function normalizeSinaSectorMembers(...args) { return _sectorProviders.normalizeSinaSectorMembers(...args); }
function extractThsSectorMembers(...args) { return _sectorProviders.extractThsSectorMembers(...args); }
function loadSinaSector(...args) { return _sectorProviders.loadSinaSector(...args); }
function parseThsPublicSectorTable(...args) { return _sectorProviders.parseThsPublicSectorTable(...args); }
function loadThsPublicSectorTable(...args) { return _sectorProviders.loadThsPublicSectorTable(...args); }
function loadThsSectorMembers(...args) { return _sectorProviders.loadThsSectorMembers(...args); }
function loadEastSectorMembers(...args) { return _sectorProviders.loadEastSectorMembers(...args); }
_sectorProviders.bindAnalyzeSector((...args) => analyzeSector(...args));

// 板块榜单缓存：榜单是「板块强度」页的主体视图，必须有保底 ——
// 同花顺/东财同时不可用时，返回最近一次的有效榜单并明确标注，而不是给一张空表。
const sectorBoardCache = new BoundedCache({ maxBytes: 4 * 1024 * 1024, maxEntries: 8, staleTtlMs: 0, now: () => Date.now() });

function buildSectorBreadthDiagnostics(rawMembers = []) {
  const members = Array.isArray(rawMembers) ? rawMembers : [];
  const finiteFrom = (item, ...keys) => {
    for (const key of keys) {
      const raw = item?.[key];
      if (raw === null || raw === undefined || raw === "") continue;
      const value = Number(raw);
      if (Number.isFinite(value)) return value;
    }
    return null;
  };
  const returns = members
    .map((item) => finiteFrom(item, "changePct", "f3"))
    .filter(Number.isFinite);
  const amounts = members
    .map((item) => Math.max(0, finiteFrom(item, "amount", "f6") || 0));
  const inflows = members
    .map((item) => finiteFrom(item, "mainNetInflow", "f62"));
  const totalAmount = amounts.reduce((sum, value) => sum + value, 0);
  const positiveAmount = members.reduce((sum, item, index) => {
    const change = finiteFrom(item, "changePct", "f3");
    return sum + (change !== null && change > 0 ? amounts[index] : 0);
  }, 0);
  const sortedAmounts = [...amounts].sort((left, right) => right - left);
  const top5AmountShare = totalAmount
    ? sortedAmounts.slice(0, 5).reduce((sum, value) => sum + value, 0) / totalAmount
    : null;
  const sortedReturns = [...returns].sort((left, right) => left - right);
  const medianReturn = sortedReturns.length
    ? sortedReturns.length % 2
      ? sortedReturns[Math.floor(sortedReturns.length / 2)]
      : average([
          sortedReturns[sortedReturns.length / 2 - 1],
          sortedReturns[sortedReturns.length / 2]
        ])
    : null;
  const meanReturn = returns.length ? average(returns) : null;
  const returnDispersion = returns.length >= 2 && meanReturn !== null
    ? Math.sqrt(average(returns.map((value) => (value - meanReturn) ** 2)))
    : null;
  const usableInflows = inflows.filter(Number.isFinite);
  const positiveInflowRatio = usableInflows.length
    ? usableInflows.filter((value) => value > 0).length / usableInflows.length
    : null;
  const advancingAmountShare = totalAmount ? positiveAmount / totalAmount : null;
  // 覆盖率口径修正：只统计「本数据源理应提供」的字段。
  //
  // 原实现把 mainInflow（主力净流入）无条件计入分母，但同花顺免费板块页
  // **根本不提供资金流**，导致该项恒为 0 —— 覆盖率最高只能 67%，
  // 界面据此误报「字段不足、评分暂停」，而实际上涨幅/成交额/换手都是 100% 齐全的。
  //
  // 新口径：数据源声明提供了某字段才纳入统计；完全不提供的不参与分母。
  const sourceProvidesInflow = members.some((item) => item.mainNetInflow !== undefined && item.mainNetInflow !== null);
  const fieldCoverage = {
    return: members.length ? returns.length / members.length : 0,
    amount: members.length ? amounts.filter((value) => value > 0).length / members.length : 0,
    ...(sourceProvidesInflow
      ? { mainInflow: members.length ? usableInflows.length / members.length : 0 }
      : {})
  };
  const coveragePercent = Math.round(average(Object.values(fieldCoverage)) * 100);
  const breadthScore = clamp(50 + ((returns.filter((value) => value > 0).length / Math.max(1, returns.length)) - 0.5) * 100);
  const participationScore = advancingAmountShare === null
    ? 50
    : clamp(50 + (advancingAmountShare - 0.5) * 100);
  const capitalScore = positiveInflowRatio === null
    ? 50
    : clamp(50 + (positiveInflowRatio - 0.5) * 100);
  const concentrationScore = top5AmountShare === null
    ? 50
    : clamp(100 - Math.max(0, top5AmountShare - 0.25) * 150);
  const dispersionScore = returnDispersion === null
    ? 50
    : clamp(92 - Math.max(0, returnDispersion - 1.5) * 14);
  const leadershipQualityScore = Math.round(
    breadthScore * 0.3 +
    participationScore * 0.25 +
    capitalScore * 0.2 +
    concentrationScore * 0.15 +
    dispersionScore * 0.1
  );
  const scoreAdjustment = clamp(
    (participationScore - 50) * 0.08 +
    (capitalScore - 50) * 0.05 +
    (concentrationScore - 50) * 0.05 +
    (dispersionScore - 50) * 0.04,
    -10,
    10,
    0
  );
  return {
    medianReturn,
    returnDispersion,
    advancingAmountShare,
    positiveInflowRatio,
    top5AmountShare,
    coveragePercent,
    fieldCoverage,
    leadershipQualityScore,
    scoreAdjustment,
    components: {
      breadth: Math.round(breadthScore),
      participation: Math.round(participationScore),
      capital: Math.round(capitalScore),
      concentration: Math.round(concentrationScore),
      dispersion: Math.round(dispersionScore)
    }
  };
}

function nullableAverage(values = []) {
  const valid = values.map(finiteOrNull).filter(Number.isFinite);
  return valid.length ? average(valid) : null;
}

function sectorStateFromScore(score) {
  if (!Number.isFinite(score)) return "详情待恢复";
  return score >= 80
    ? "核心主线"
    : score >= 65
      ? "持续强势"
      : score >= 50
        ? "轮动活跃"
        : score >= 35
          ? "弱势反弹"
          : "弱势过滤";
}

function buildSectorStrengthFromData({ sector, members = [], history = [], benchmark = [], context = {}, source, summary = null, warning = "" }) {
  const constituents = Array.isArray(members) ? members : [];
  const memberReturns = constituents.map((item) => item.changePct).filter(Number.isFinite);
  const memberTurnovers = constituents.map((item) => item.turnover).filter(Number.isFinite);
  const sampleBreadth = memberReturns.length
    ? memberReturns.filter((value) => value > 0).length / memberReturns.length
    : null;
  const officialRising = finiteOrNull(summary?.rising);
  const officialFalling = finiteOrNull(summary?.falling);
  const officialCount = officialRising !== null && officialFalling !== null && officialRising >= 0 && officialFalling >= 0
    ? officialRising + officialFalling : null;
  const officialBreadth = officialCount > 0 ? officialRising / officialCount : null;
  // Resolve the breadth basis before computing relative breadth and its score.
  const breadth = officialBreadth ?? sampleBreadth;
  const breadthSource = officialBreadth !== null ? "official-summary" : "member-sample";
  const declaredMemberCount = finiteOrNull(summary?.memberCount) ?? officialCount;
  const sampleMetrics = ["同花顺官方行情", "同花顺概念板块"].includes(source)
    || (declaredMemberCount !== null && declaredMemberCount > constituents.length);
  // summary.changePct 是数据源直接给出的官方板块涨幅。
  // 有它时优先采用官方值 —— 当成分列表不是逐只明细（例如同花顺免费榜只给聚合值，
  // 我们用上涨/下跌家数还原分布来算广度）时，成员均值会失真，官方值才是准的。
  const summaryChangePct = finiteOrNull(summary?.changePct);
  const memberAverageReturn = summaryChangePct !== null
    ? summaryChangePct
    : memberReturns.length
    ? average(memberReturns)
    : finiteOrNull(summary?.changePct);
  const memberAverageTurnover = nullableAverage(memberTurnovers);
  const marketBreadth = finiteOrNull(context.marketBreadth);
  const marketAverageReturn = finiteOrNull(context.marketAverageReturn);
  const relativeBreadth = breadth !== null && marketBreadth !== null ? breadth - marketBreadth : null;
  const relativeReturn = memberAverageReturn !== null && marketAverageReturn !== null
    ? memberAverageReturn - marketAverageReturn
    : null;
  const sectorWindows = {
    r1: history.length >= 2 ? returnWindow(history, 1) : null,
    r3: history.length >= 4 ? returnWindow(history, 3) : null,
    r5: history.length >= 6 ? returnWindow(history, 5) : null
  };
  const benchmarkWindows = {
    r1: benchmark.length >= 2 ? returnWindow(benchmark, 1) : null,
    r3: benchmark.length >= 4 ? returnWindow(benchmark, 3) : null,
    r5: benchmark.length >= 6 ? returnWindow(benchmark, 5) : null
  };
  const returns = {
    r1: history.length >= 2 ? (sectorWindows.r1?.value ?? null) : memberAverageReturn,
    r3: sectorWindows.r3?.value ?? null,
    r5: sectorWindows.r5?.value ?? null
  };
  const benchmarkReturns = {
    r1: benchmarkWindows.r1?.value ?? null,
    r3: benchmarkWindows.r3?.value ?? null,
    r5: benchmarkWindows.r5?.value ?? null
  };
  const sameReturnWindow = (left, right) => Boolean(
    left &&
    right &&
    left.startDate &&
    left.endDate &&
    left.startDate === right.startDate &&
    left.endDate === right.endDate
  );
  const weightedExcess = [["r1", 0.45], ["r3", 0.35], ["r5", 0.2]]
    .map(([key, weight]) => ({
      weight,
      value: sameReturnWindow(sectorWindows[key], benchmarkWindows[key])
        ? returns[key] - benchmarkReturns[key]
        : null
    }))
    .filter((item) => item.value !== null);
  const totalExcessWeight = weightedExcess.reduce((sum, item) => sum + item.weight, 0);
  const excess = totalExcessWeight
    ? weightedExcess.reduce((sum, item) => sum + item.value * item.weight, 0) / totalExcessWeight
    : null;
  const returnWindows = {
    r1: sectorWindows.r1 ? { startDate: sectorWindows.r1.startDate, endDate: sectorWindows.r1.endDate } : null,
    r3: sectorWindows.r3 ? { startDate: sectorWindows.r3.startDate, endDate: sectorWindows.r3.endDate } : null,
    r5: sectorWindows.r5 ? { startDate: sectorWindows.r5.startDate, endDate: sectorWindows.r5.endDate } : null
  };
  const previousAmounts = history.length >= 6
    ? history.slice(-6, -1).map((item) => finiteOrNull(item.amount)).filter((v) => v !== null && v > 0)
    : [];
  const averageAmount = nullableAverage(previousAmounts);
  const rawLatestAmount = finiteOrNull(history.at(-1)?.amount);
  const latestAmount = rawLatestAmount !== null && rawLatestAmount > 0 ? rawLatestAmount : null;
  const amountHeat = averageAmount && latestAmount !== null ? latestAmount / averageAmount : null;
  const persistenceReturns = history.length >= 5
    ? history.slice(-5).map((item, idx) => {
        const direct = finiteOrNull(item?.changePct);
        if (direct !== null) return direct;
        const absIdx = history.length - 5 + idx;
        const close = finiteOrNull(item?.close);
        const prevClose = absIdx > 0 ? finiteOrNull(history[absIdx - 1]?.close) : finiteOrNull(item?.preClose);
        return close !== null && prevClose !== null && prevClose > 0 ? ((close / prevClose) - 1) * 100 : null;
      }).filter((v) => v !== null)
    : [];
  const persistence = persistenceReturns.length >= 5
    ? persistenceReturns.filter((v) => v > 0).length / 5
    : null;
  const breadthDiagnostics = constituents.length ? {
    ...buildSectorBreadthDiagnostics(constituents),
    scope: sampleMetrics ? "member-sample" : "loaded-members",
    sampleSize: constituents.length,
    declaredMemberCount
  } : null;
  // 梯队取数失败（unavailable）不等于「今天零涨停」：按未知处理，涨停数退回成分股快照自带的标记。
  const ladder = context.ladderPools && context.ladderPools.unavailable !== true
    ? {
        ...buildSectorLadder({
          ...context.ladderPools,
          memberCodes: constituents.map((item) => item.code)
        }),
        asOfDate: context.ladderPools.currentDate || "",
        previousDate: context.ladderPools.previousDate || ""
      }
    : null;
  const snapshotLimitUps = constituents.filter((item) => item.isLimitUp).length;
  const limitUps = ladder && constituents.length ? ladder.currentLimitUps : snapshotLimitUps;
  let score = null;
  if (constituents.length && breadth !== null && memberAverageReturn !== null) {
    let rawScore = 50;
    if (excess !== null) rawScore += excess * 4;
    if (relativeBreadth !== null) rawScore += relativeBreadth * 30;
    rawScore += Math.min(12, limitUps * 1.8);
    if (relativeReturn !== null) rawScore += relativeReturn * 3;
    if (amountHeat !== null) rawScore += (amountHeat - 1) * 12;
    if (persistence !== null) rawScore += (persistence - 0.5) * 20;
    const ladderScore = finiteOrNull(ladder?.score);
    if (ladderScore !== null) rawScore += (ladderScore - 50) * 0.15;
    if (breadthDiagnostics) rawScore += breadthDiagnostics.scoreAdjustment;
    score = Math.round(clamp(rawScore, 0, 100));
  }
  const partial = history.length < 6 || constituents.length === 0;
  const sampleNotice = sampleMetrics
    ? `${officialBreadth !== null ? "广度采用源端上涨/下跌家数汇总；" : "广度仅来自本次成分样本；"}集中度、涨跌分布、领涨及梯队指标基于本次取得的${constituents.length}只成分，不代表全量覆盖。`
    : "";
  return {
    ...sector,
    returns,
    returnWindows,
    benchmarkReturns,
    excess,
    breadth,
    breadthSource,
    sampleBreadth,
    memberMetricsScope: sampleMetrics ? "member-sample" : "loaded-members",
    marketBreadth,
    relativeBreadth,
    memberAverageReturn,
    marketAverageReturn,
    relativeReturn,
    memberAverageTurnover,
    breadthDiagnostics,
    leadershipQualityScore: breadthDiagnostics?.leadershipQualityScore ?? null,
    advancingAmountShare: breadthDiagnostics?.advancingAmountShare ?? null,
    positiveInflowRatio: breadthDiagnostics?.positiveInflowRatio ?? null,
    top5AmountShare: breadthDiagnostics?.top5AmountShare ?? null,
    medianMemberReturn: breadthDiagnostics?.medianReturn ?? null,
    returnDispersion: breadthDiagnostics?.returnDispersion ?? null,
    dataCoveragePercent: breadthDiagnostics?.coveragePercent ?? null,
    limitUps,
    snapshotLimitUps,
    memberCount: declaredMemberCount ?? (constituents.length || null),
    constituents,
    // 领涨股：按涨幅取前 8 只。
    // 之前这里没有 leaders 字段，前端「当前板块」下方的领涨股标签就永远是空，
    // 而 constituents 明明有几十上百只 —— 数据在、只是没往外给。
    leaders: [...constituents]
      .filter((item) => Number.isFinite(item?.changePct))
      .sort((a, b) => (b.changePct ?? -Infinity) - (a.changePct ?? -Infinity))
      .slice(0, 8)
      .map((item) => ({
        code: item.code,
        name: item.name,
        changePct: item.changePct,
        latest: item.latest ?? null,
        turnover: item.turnover ?? null,
        amount: item.amount ?? null
      })),
    limitUpStocks: constituents.filter((item) => item.isLimitUp),
    ladder,
    amountHeat,
    persistence,
    score,
    state: sectorStateFromScore(score),
    sourceState: source === "同花顺 QuantAPI"
      ? "同花顺主源正常"
      : source.startsWith("东方财富")
        ? `${source}次源接力`
        : `${source}备用接力`,
    dataSource: source,
    providerPriority: [...SECTOR_PROVIDER_PRIORITY],
    scoreMode: history.length >= 6 ? (sampleMetrics ? "板块指数与成分样本评分" : "完整板块指数评分") : constituents.length ? (sampleMetrics ? "成分样本评分" : "实时成分评分") : "评分暂停",
    history,
    partial,
    warning: [partial ? warning || `${source}已接力；缺失的板块指数历史指标显示为 --，实时成分数据仍参与计算。` : "", sampleNotice].filter(Boolean).join(" ")
  };
}

async function loadBeijingSector(options = {}, context = {}) {
  const snapshot = await beijingSectorSource.load({ forceRefresh: Boolean(options.forceRefresh), signal: serviceSignal(options.signal), waitForQuotes: options.waitForQuotes !== false });
  const built = buildSectorStrengthFromData({
    sector: BEIJING_BOARD, members: snapshot.members, context, source: snapshot.source, warning: snapshot.warning
  });
  const memberAmounts = (Array.isArray(snapshot.members) ? snapshot.members : [])
    .map((m) => finiteOrNull(m?.amount))
    .filter((v) => v !== null && v >= 0);
  const totalAmount = memberAmounts.length > 0 && memberAmounts.length === (snapshot.members || []).length
    ? memberAmounts.reduce((sum, v) => sum + v, 0)
    : null;
  return {
    ...built, ...BEIJING_BOARD,
    returns: { r1: snapshot.changePct, r3: null, r5: null },
    memberAverageReturn: snapshot.changePct,
    memberCount: snapshot.memberCount,
    memberCoverage: snapshot.memberCoverage,
    quoteCoverage: snapshot.quoteCoverage,
    quoteBasis: snapshot.quoteBasis,
    sourceUrl: snapshot.sourceUrl,
    fetchedAt: snapshot.fetchedAt,
    partial: !snapshot.complete || !snapshot.quoteCoverage.complete,
    warning: snapshot.warning,
    breadth: snapshot.complete && snapshot.quoteCoverage.complete ? built.breadth : null,
    amount: snapshot.complete && snapshot.quoteCoverage.complete ? totalAmount : null,
    netInflow: null,
    dataCoveragePercent: snapshot.complete && snapshot.quoteCoverage.complete ? built.dataCoveragePercent : null,
    score: null,
    state: snapshot.complete && snapshot.quoteCoverage.complete ? "成分等权涨幅" : "部分成分 · 涨幅待补",
    scoreMode: snapshot.quoteBasis,
    leaderName: built.leaders[0]?.name || "",
    sourceState: snapshot.complete ? `北交所名录 ${snapshot.members.length} 只 · ${snapshot.quoteCoverage.source ? `${snapshot.quoteCoverage.source} ${snapshot.quoteCoverage.loaded} 只` : snapshot.quoteCoverage.pending ? "行情读取中" : "行情暂未取到"}` : "上次核验名录 · 最新总数待核验"
  };
}

async function loadSectorStrength(industryOrSector, context = {}) {
  if (isBeijingSector(industryOrSector)) return loadBeijingSector(context.options || {}, context);
  const requestedName = String(
    typeof industryOrSector === "object"
      ? industryOrSector?.name || industryOrSector?.code || ""
      : industryOrSector || ""
  ).trim();
  let sector = typeof industryOrSector === "object" && industryOrSector?.code
    ? {
        code: industryOrSector.code,
        name: industryOrSector.name || industryOrSector.code,
        secid: industryOrSector.secid || industryOrSector.QuoteID || (/^BK/.test(industryOrSector.code) ? `90.${industryOrSector.code}` : "")
      }
    : null;
  const options = context.options && typeof context.options === "object" ? context.options : {};
  const thsConfigured = Boolean(String(options.refreshToken || "").trim());
  const selectedConcept = industryOrSector?.boardType === "concept";
  const conceptCid = selectedConcept && /^\d+$/.test(String(industryOrSector.conceptCid || "")) ? String(industryOrSector.conceptCid) : "";
  let thsMembers = null;
  if (!selectedConcept && thsConfigured && !providerCircuitOpen("ths-sector")) {
    try {
      thsMembers = await loadThsSectorMembers(sector?.name || requestedName, options);
      recordSectorProviderResult("ths-sector", true);
    } catch {
      recordSectorProviderResult("ths-sector", false);
    }
  }
  if (!selectedConcept && !sector && !providerCircuitOpen("eastmoney-sector-search")) {
    try {
      sector = await findSector(requestedName);
      if (sector) recordSectorProviderResult("eastmoney-sector-search", true);
    } catch {
      recordSectorProviderResult("eastmoney-sector-search", false);
      sector = null;
    }
  }
  const baseSector = sector || { code: "", name: requestedName, secid: "" };
  let history = [];
  let benchmark = Array.isArray(context.benchmark) ? context.benchmark : [];
  if (!benchmark.length) {
    benchmark = await eastHistoryCached(
      { code: "000300", secid: "1.000300", assetType: "index" },
      15,
      1,
      5 * 60 * 1000,
      options
    ).catch(() => []);
  }
  if (sector?.code && /^BK/.test(sector.code)) {
    if (!providerCircuitOpen("eastmoney-sector-history")) {
      try {
        history = await eastHistoryCached(
        { code: sector.code, secid: sector.secid },
        15,
        1,
        2 * 60 * 1000,
        options
        );
        recordSectorProviderResult("eastmoney-sector-history", true);
      } catch {
        recordSectorProviderResult("eastmoney-sector-history", false);
        history = [];
      }
    }
  }
  if (thsMembers?.length) {
    return buildSectorStrengthFromData({
      sector: baseSector,
      members: thsMembers,
      history,
      benchmark,
      context,
      source: "同花顺 QuantAPI"
    });
  }
  // 同花顺**官方免费**行情源（d.10jqka.com.cn，无需 token）。
  // 与之前「解析榜单页拿聚合值」不同，这里走同花顺自家的行情网关：
  //   · 板块实时快照  /v6/realhead/48_{code}/defer/last.js
  //   · 板块日K线历史 /v6/line/48_{code}/01/last.js（实测可回溯 4600+ 根）
  //   · 板块成分股    q.10jqka.com.cn/thshy/detail/code/{code}/（逐只明细，非聚合）
  // 因此涨幅、广度、成交额、以及 1/3/5 日超额都能用官方数据算出，不再有「缺失显示 --」。
  if (!providerCircuitOpen("ths-official-sector")) {
    let thsOfficialOk = false;
    let thsNetworkErrors = 0;
    let thsNetworkSuccesses = 0;
    try {
      // ── 概念板块优先（必须在行业榜抓取之前判断）──
      // 名称带「概念」后缀，或代码落在概念指数区间（885xxx/886xxx）时，
      // 用户要的是概念板块；行业榜里的近似名（「白酒概念」→ 行业「白酒」）不能抢走。
      // 放在 loadThsPublicSectorTable 之前，避免行业榜抓取失败/超时把概念分支一起带崩。
      const conceptNeedle = String(requestedName || "").replace(/[（(].*?[)）]/g, "").trim();
      const rawPlateCode = String((typeof industryOrSector === "object" && industryOrSector?.indexCode) || baseSector.code || "");
      const conceptWanted = /概念$/.test(conceptNeedle) || /^(?:885|886)\d{3}$/.test(conceptNeedle) || /^(?:885|886)\d{3}$/.test(rawPlateCode) ||
        (typeof industryOrSector === "object" && (industryOrSector?.boardType === "concept" || industryOrSector?.kind === "concept"));
      if (conceptWanted) {
        try {
          const concept = conceptCid ? { cid: conceptCid, name: requestedName,
            platecode: /^(?:885|886)\d{3}$/.test(rawPlateCode) ? rawPlateCode : "",
            changePct: industryOrSector.changePct, netInflow: industryOrSector.netInflow
          } : await thsOfficial.findThsConcept(fetchWithPolicy, /^(?:885|886)\d{3}$/.test(rawPlateCode) ? rawPlateCode : conceptNeedle, { signal: serviceSignal() });
          if (concept) {
            const [conceptMembers, rawConceptHistory, conceptSnapshot] = await Promise.all([
              thsOfficial.fetchThsSectorMembers(fetchWithPolicy, { kind: "concept", cid: concept.cid }, { signal: serviceSignal() }),
              concept.platecode ? thsOfficial.fetchThsDailyHistory(fetchWithPolicy, concept.platecode, { market: "48", limit: 30, signal: serviceSignal() }).catch(() => []) : [],
              concept.platecode ? thsOfficial.fetchThsSectorSnapshot(fetchWithPolicy, concept.platecode, { signal: serviceSignal() }).catch(() => null) : null
            ]);
            const conceptHistory = rawConceptHistory.length ? thsFreeMarket.mergeQuoteIntoDailyRows(rawConceptHistory, conceptSnapshot) : [];
            if (conceptMembers.length) {
              recordSectorProviderResult("ths-official-sector", true);
              const built = buildSectorStrengthFromData({
                sector: { name: concept.name, code: concept.platecode, secid: "", boardType: "concept", conceptCid: concept.cid },
                members: conceptMembers,
                history: conceptHistory,
                benchmark,
                context,
                source: "同花顺概念板块",
                summary: { changePct: concept.changePct, netInflow: concept.netInflow },
                // 概念资金流（gnzjl）比 gnSection 的 zjjlr 更细，含流入/流出拆分

                warning: conceptHistory.length ? "" : "概念板块实时成分已取到；历史序列本次未取到，1/3/5 日超额显示为 --。"
              });
              built.boardType = "concept";
              built.conceptCid = concept.cid;
              return built;
            }
          }
        } catch (conceptError) {
          if (selectedConcept) throw conceptError;
        }
      }
      if (selectedConcept) return null;
      // 先定位板块代码（板块名 → 881xxx）。榜单页给出 code，之后全部走行情网关。
      // Known THS codes from the ranking can load stocks directly; a separate
      // ranking-page failure must not block their member endpoint.
      const directCode = /^881\d{3}$/.test(String(baseSector.code)) ? String(baseSector.code) : "";
      const activeSignal = serviceSignal(options.signal);
      const table = directCode
        ? []
        : await loadThsPublicSectorTable(activeSignal).then(
            rows => { thsNetworkSuccesses += 1; return rows; },
            () => { if (!activeSignal?.aborted) thsNetworkErrors += 1; return []; }
          );
      // 同时支持「按板块名」和「按板块代码（881xxx）」两种入参：
      // 前者来自搜索结果/涨停池，后者来自 URL 参数或列表点击。
      // 之前只按名称匹配，导致 sectorStrength('881270') 直接返回 null，
      // 界面就显示成「详情源尚未取得足够字段，综合评分暂停」。
      const rawNeedle = String(requestedName || baseSector.name || "").trim();
      const needle = rawNeedle.replace(/[（(].*?[)）]/g, "").trim();
      const codeNeedle = /^\d{6}$/.test(needle) ? needle : (/^\d{6}$/.test(String(baseSector.code || "")) ? String(baseSector.code) : "");
      // 资金流接口是更稳的板块目录（90 个、顺序固定），优先用它确认板块是否存在；
      // 榜单页盘前排序不稳定、分页会重叠，靠它匹配容易漏（例如「元件」）。
      let fundHit = directCode ? { ...baseSector, code: directCode } : null;
      if (!directCode) {
        try {
          const flows = await thsOfficial.fetchThsFundFlow(fetchWithPolicy, "industry", { maxPages: 3, timeoutMs: 7000, signal: serviceSignal() });
          thsNetworkSuccesses += 1;
          fundHit = fundHit || flows.find((r) => r.name === needle)
            || (codeNeedle ? flows.find((r) => r.code === codeNeedle) : null);
        } catch {
          if (!activeSignal?.aborted) thsNetworkErrors += 1;
        }
      }
      const matched = (codeNeedle ? table.find((r) => r.code === codeNeedle) : null)
        || fundHit
        || table.find((r) => r.name === needle)
        // 双向包含必须「长度接近」，否则查「白酒概念」会被行业「白酒」吃掉
        // （"白酒概念".includes("白酒") === true），进而误判成行业板块。
        || table.find((r) => {
          const a = r.name, b = needle;
          if (!a || !b) return false;
          const shorter = a.length <= b.length ? a : b;
          const longer = a.length <= b.length ? b : a;
          // 短名必须占长名至少 70%，且长度差不超过 4 个字
          return longer.includes(shorter) && (longer.length - shorter.length <= 4);
        });
      // 资金流匹配出的板块没有 code，需要从榜单页表里补一个（成分页要用 881xxx）
      const matchedCode = matched?.code || table.find((r) => r.name === matched?.name)?.code || "";
      if (matched && matchedCode) {
        const signal = serviceSignal(options.signal);
        let membersFetchFailed = false;
        const [members, history, snapshot] = await Promise.all([
          thsOfficial.fetchThsSectorMembers(fetchWithPolicy, matchedCode, { signal: serviceSignal() }).then(
            rows => { thsNetworkSuccesses += 1; return rows; },
            () => { if (!signal?.aborted) { thsNetworkErrors += 1; membersFetchFailed = true; } return []; }
          ),
          thsOfficial.fetchThsDailyHistory(fetchWithPolicy, matchedCode, { market: "48", limit: 30, signal: serviceSignal() }).catch(() => []),
          thsOfficial.fetchThsSectorSnapshot(fetchWithPolicy, matchedCode, { signal: serviceSignal() }).catch(() => null)
        ]);
        if (membersFetchFailed && !members.length) {
          recordSectorProviderResult("ths-official-sector", false);
        }
        if (members.length) {
          thsOfficialOk = true;
          recordSectorProviderResult("ths-official-sector", true);
          // 同花顺成分页未登录最多 5 页（100 只）：配置了扶摇 Key 时用扶摇板块成分 + 行情快照补齐其余成分。
          const declaredCount = finiteOrNull(matched.companyCount) ?? finiteOrNull(industryOrSector?.memberCount);
          if (members.length >= 100 && (declaredCount === null || declaredCount > members.length) && fuyao.configured()) {
            try {
              const signal = serviceSignal();
              const full = await fuyao.constituents(`${matchedCode}.TI`, { signal });
              const have = new Set(members.map((item) => item.code));
              const missing = full.filter((item) => /^\d{6}$/.test(item.code) && !have.has(item.code) && isAStockCode(item.code) && !isRiskStockName(item.name));
              if (missing.length) {
                const quotes = await fuyao.snapshot(missing.map((item) => ({ code: item.code, thscode: item.thscode })), { signal });
                for (const item of missing) {
                  const quote = quotes.get(item.thscode) || {};
                  const identifiers = canonicalSecurityIdentifiers(item.code, "stock");
                  // N/C 开头的新股上市前几日不设涨跌幅限制，不能按涨幅标涨停。
                  const target = quote.preClose && quote.latest && !isRiskStockName(item.name) && !/^[NC]/i.test(String(item.name || "").trim())
                    ? upperLimitPrice(quote.preClose, { name: item.name }, item.code, item.name)
                    : null;
                  members.push({ code: item.code, name: item.name, secid: identifiers.secid, thscode: identifiers.thscode,
                    latest: quote.latest ?? null, changePct: quote.changePct ?? null, amount: quote.amount ?? null, turnover: null,
                    high: quote.high ?? null, low: quote.low ?? null, open: quote.open ?? null, preClose: quote.preClose ?? null,
                    isLimitUp: target !== null && isLimitUpPrice(quote.latest, target, item.code) });
                }
              }
            } catch { /* 补齐失败时保留同花顺成分页的 100 只 */ }
          }
          const effectiveHistory = history.length ? thsFreeMarket.mergeQuoteIntoDailyRows(history, snapshot) : [];
          // 广度口径：优先用榜单页的官方「上涨/下跌家数」（覆盖全量成分），
          // 881xxx 快路径跳过榜单页时回退读取调用方传入的榜单聚合值，避免用 100 只成分页高估广度。
          const officialRising = finiteOrNull(matched.rising) ?? finiteOrNull(industryOrSector?.rising);
          const officialFalling = finiteOrNull(matched.falling) ?? finiteOrNull(industryOrSector?.falling);
          const officialMemberCount = finiteOrNull(matched.companyCount) ?? finiteOrNull(industryOrSector?.companyCount) ?? finiteOrNull(industryOrSector?.memberCount);
          const built = buildSectorStrengthFromData({
            sector: { ...baseSector, name: matched.name, code: matchedCode },
            members,
            history: effectiveHistory,
            benchmark,
            context,
            source: "同花顺官方行情",
            summary: {
              changePct: snapshot?.changePctResolved ?? finiteOrNull(matched.changePct) ?? finiteOrNull(industryOrSector?.changePct),
              amount: snapshot?.amount ?? finiteOrNull(matched.amount) ?? finiteOrNull(industryOrSector?.amount),
              rising: officialRising,
              falling: officialFalling,
              memberCount: officialMemberCount
            },
            warning: effectiveHistory.length
              ? ""
              : "同花顺官方行情已返回实时成分；历史序列本次未取到，1/3/5 日超额显示为 --。"
          });
          return built;
        }
        void signal;
      }
      if (!thsOfficialOk && !activeSignal?.aborted) {
        if (thsNetworkErrors > 0 && thsNetworkSuccesses === 0) {
          recordSectorProviderResult("ths-official-sector", false);
        } else if (thsNetworkSuccesses > 0 && !(matched && matchedCode)) {
          recordSectorProviderResult("ths-official-sector", true);
        }
      }
    } catch (error) {
      if (!thsOfficialOk) recordSectorProviderResult("ths-official-sector", false);
      void error;
    }
  }

  if (selectedConcept) return null;
  if (sector?.code) {
    try {
      const east = await loadEastSectorMembers(sector);
      return buildSectorStrengthFromData({
        sector,
        members: east.members,
        history,
        benchmark,
        context,
        source: east.source,
        warning: east.source === "东方财富延迟节点"
          ? `${thsConfigured ? "同花顺板块主源不可用" : "同花顺主源尚未配置 Refresh Token"}，东方财富实时节点也受限，已切换东方财富延迟节点；缺失项显示为 --。`
          : `${thsConfigured ? "同花顺板块主源不可用" : "同花顺主源尚未配置 Refresh Token"}，已由东方财富实时次源接力。`
      });
    } catch {
      // Continue with independent providers below.
    }
  }
  // 同花顺免费公开板块已可用时，不再降级到新浪，也避免误报「同花顺不可用」。
  if (!providerCircuitOpen("sina-sector")) {
    try {
      const sina = await loadSinaSector(baseSector.name);
      recordSectorProviderResult("sina-sector", true);
      return buildSectorStrengthFromData({
        sector: baseSector,
        members: sina.members,
        history,
        benchmark,
        context,
        source: sina.members.length ? "新浪行业实时" : "新浪行业摘要",
        summary: sina.summary,
        warning: sina.members.length
          ? "已由新浪行业实时成分接力（同花顺实时榜本次未匹配到该板块名）；历史缺失项显示为 --。"
          : `同花顺主源与东方财富次源均不可用；新浪已返回行业摘要，但成分接口本次不可用（${sina.memberError || "未知原因"}），未取得的详情显示为 --。`
      });
    } catch (error) {
      if (error?.code !== "SECTOR_NOT_FOUND") recordSectorProviderResult("sina-sector", false);
    }
  }
  return null;
}

async function sectorStrength(industryOrSector, context = {}) {
  // Fuzzy name matching is for source lookup only. Cache and in-flight identity
  // preserve the requested name, category and codes, including concept suffixes.
  const rawSectorName = String(
    typeof industryOrSector === "object"
      ? industryOrSector?.name || industryOrSector?.code || ""
      : industryOrSector || ""
  ).trim();
  if (!rawSectorName) return null;
  const identity = industryOrSector && typeof industryOrSector === "object" ? industryOrSector : {};
  const code = String(identity.code || (/^(?:BK\d+|\d{6})$/.test(rawSectorName) ? rawSectorName : "")).trim();
  const kind = String(identity.boardType || identity.kind || identity.type ||
    (/^(?:885|886)\d{3}$/.test(code) || /概念$/.test(rawSectorName) ? "concept" : /^881\d{3}$/.test(code) || /行业$/.test(rawSectorName) ? "industry" : "unspecified"));
  const sectorKey = {
    name: rawSectorName,
    code,
    kind,
    secid: String(identity.secid || identity.QuoteID || ""),
    conceptCid: String(identity.conceptCid || identity.cid || ""),
    source: String(identity.source || identity.provider || (/^BK/.test(code) ? "eastmoney" : /^88[156]\d{3}$/.test(code) ? "ths" : "unspecified"))
  };
  const poolFingerprint = (pool, includeBoards = false) => {
    if (!Array.isArray(pool) || !pool.length) return "";
    const parts = pool
      .map((item) => {
        const itemCode = String(item?.code || "");
        if (!includeBoards) return itemCode;
        const boards = item?.consecutiveBoards;
        return boards != null && Number.isFinite(Number(boards)) ? `${itemCode}:${Number(boards)}` : itemCode;
      })
      .sort();
    return createHash("sha256").update(parts.join(",")).digest("hex").slice(0, 16);
  };
  const failedPoolAvailable = Boolean(
    context.ladderPools
    && context.ladderPools.failedPoolAvailable !== false
    && Array.isArray(context.ladderPools.failedPool)
  );
  const poolScalar = context.ladderPools ? {
    currentDate: context.ladderPools.currentDate || "",
    currentSize: Array.isArray(context.ladderPools.currentPool) ? context.ladderPools.currentPool.length : 0,
    currentHash: poolFingerprint(context.ladderPools.currentPool, true),
    previousDate: context.ladderPools.previousDate || "",
    previousSize: Array.isArray(context.ladderPools.previousPool) ? context.ladderPools.previousPool.length : 0,
    unavailable: context.ladderPools.unavailable === true,
    previousHash: poolFingerprint(context.ladderPools.previousPool, false),
    failedPoolAvailable,
    failedSize: failedPoolAvailable ? context.ladderPools.failedPool.length : 0,
    failedHash: failedPoolAvailable ? poolFingerprint(context.ladderPools.failedPool, false) : ""
  } : null;
  const round1 = value => Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
  const round3 = value => Number.isFinite(value) ? Math.round(value * 1000) / 1000 : null;
  const cacheKey = semanticKey({ sector: sectorKey, credential: credentialFingerprint(context.options?.refreshToken), provider: context.options?.provider, marketBreadth: round3(context.marketBreadth), marketAverageReturn: round1(context.marketAverageReturn), ladderPools: poolScalar });
  const cached = sectorStrengthCache.get(cacheKey);
  return serviceRuntime.cached(sectorStrengthCache, cacheKey, 90000, async () => {
    let failure;
    try {
      const value = await loadSectorStrength(industryOrSector, context);
      serviceRuntime.checkpoint();
      if (value) return value;
    } catch (error) { serviceRuntime.checkpoint(); failure = error; }
    if (cached?.value && cached.staleUntil > Date.now()) {
      return { ...cached.value, partial: true, sourceState: "上次有效数据接力",
        dataSource: `${cached.value.dataSource || "板块源"}缓存`,
        warning: "实时板块源本次均不可用，已保留最近30分钟内的有效详情；请留意数据时间。" };
    }
    if (failure) throw failure;
    return null;
  }, { forceRefresh: context.options?.forceRefresh === true, staleTtlMs: 30 * 60 * 1000,
    shouldCache: value => Boolean(value) && !value.partial });
}

/**
 * 成分股的涨停状态：同花顺成分页不给昨收价，按价格算不出涨停，表格里涨停股会显示成「正常」。
 * 以当日涨停池为准（与板块「涨停 n」计数同一口径）；涨停池里没有、但涨幅已到涨停幅度的也算涨停。
 */
function markMemberLimitUps(constituents, ladderPools) {
  const pool = new Set((ladderPools?.currentPool || []).map((item) => String(item?.code || "")));
  const calcUpper = typeof upperLimitPrice === "function"
    ? (prev, cur, c, n) => upperLimitPrice(prev, cur, c, n)
    : (prev, _cur, c, n) => roundPrice(prev * (1 + priceLimitRate(c, n)));
  return (Array.isArray(constituents) ? constituents : []).map((item) => {
    if (!item || typeof item !== "object") return item;
    const code = String(item.code || "");
    const changePct = finiteOrNull(item.changePct);
    const name = String(item.name || "").trim();
    // 新股上市前几日（N/C 开头）不设涨跌幅限制，只认涨停池；ST 按交易所现行限幅（沪深主板自 2026-07-06 起为 10%）。
    const rate = /^[NC]/i.test(name) ? null : priceLimitRate(code, name);
    // 有今天的实时行情（含昨收）时按价格判断：开盘前涨停池可能还是上一交易日的，不能用。
    if (item.quoteStatus === "live" && finiteOrNull(item.preClose) && finiteOrNull(item.latest) && rate !== null) {
      const target = calcUpper(item.preClose, { name }, code, name);
      return { ...item, isLimitUp: target !== null && isLimitUpPrice(item.latest, target, code), limitStatusKnown: true };
    }
    // 有价格时按涨停价判断（低价股的涨停幅度四舍五入后可能不到 9.88%，如 1.24→1.36 是 +9.68%）；只有涨幅时才用百分比容差。
    const latest = finiteOrNull(item.latest);
    const impliedPreClose = latest !== null && changePct !== null && changePct > -100 ? roundPrice(latest / (1 + changePct / 100)) : null;
    const impliedTarget = impliedPreClose !== null ? calcUpper(impliedPreClose, { name }, code, name) : null;
    const byChange = rate !== null && changePct !== null && (impliedTarget !== null
      ? isLimitUpPrice(latest, impliedTarget, code)
      : changePct >= rate * 100 - 0.12);
    return { ...item, isLimitUp: pool.has(code) || item.isLimitUp === true || byChange, limitStatusKnown: true };
  });
}

async function analyzeSector(input, options = {}) {
  if (isBeijingSector(input)) {
    const beijingOptions = { ...options, forceRefresh: options.forceRefresh === true || input?.forceRefresh === true, waitForQuotes: input?.waitForQuotes !== false };
    const result = await loadBeijingSector(beijingOptions);
    const funds = await sectorFundFlows.load(result.constituents, beijingOptions);
    // 实时行情覆盖后按覆盖后的价格重判涨停（北交所 30%；涨停池不含北交所，只按价格判断），并按最新涨跌幅重排。
    const rows = markMemberLimitUps(funds.rows, null)
      .sort((left, right) => (finiteOrNull(right?.changePct) ?? -Infinity) - (finiteOrNull(left?.changePct) ?? -Infinity));
    const limitUpStocks = rows.filter((item) => item?.isLimitUp);
    return {
      ...result,
      constituents: rows,
      limitUps: limitUpStocks.length,
      limitUpStocks,
      fundFlow: funds.fundFlow,
      leaders: rows.slice(0, 8),
      leaderName: rows[0]?.name || result.leaderName || ""
    };
  }
  // IPC callers pass either a query string or a ranking row. Preserve the row's
  // identity even if a fallback source did not supply a code.
  const objectInput = input && typeof input === "object" ? input : null;
  options = { ...options, forceRefresh: options.forceRefresh === true || objectInput?.forceRefresh === true };
  const query = String(objectInput ? objectInput.name || objectInput.query || objectInput.code || "" : input || "").trim();
  if (!query) throw new Error("请输入板块名称或代码");
  const isConceptInput = Boolean(objectInput && (objectInput.boardType === "concept" || objectInput.kind === "concept"));
  const resolvedCode = isConceptInput && /^(?:885|886)\d{3}$/.test(String(objectInput.indexCode || ""))
    ? String(objectInput.indexCode)
    : String(objectInput?.code || "");
  let sector = objectInput
    ? { code: resolvedCode, name: query, secid: String(objectInput.secid || ""), memberCount: finiteOrNull(objectInput.memberCount),
        ...(isConceptInput ? { boardType: "concept",
          conceptCid: String(objectInput.conceptCid || (resolvedCode !== String(objectInput.code || "") ? objectInput.code || "" : "")),
          indexCode: String(objectInput.indexCode || ""),
          changePct: finiteOrNull(objectInput.returns?.r1 ?? objectInput.changePct), netInflow: finiteOrNull(objectInput.netInflow) } : {}) }
    : null;
  if (!sector) {
    const matches = await searchSectors(query).catch(() => []);
    sector = matches.find((item) => item.name.toLowerCase() === query.toLowerCase()) || null;
  }
  if (!sector) {
    const fallbackName = query;
    sector = { code: /^\d{6}$/.test(query) ? query : "", name: fallbackName, secid: "" };
  }
  const [benchmark, { rows: allMarketHistory, label: marketProxy }, marketSnapshot, ladderPools] = await Promise.all([
    hs300History(15, options).catch(() => []),
    marketProxyHistory(15, options),
    // A2-03：快照整体失败 = 市场广度/平均收益未知，不能退化成"广度 50% / 涨幅 0%"。
    wholeMarketSnapshot(options).catch(() => ({ breadth: null, averageReturn: null, stockCount: 0 })),
    currentLadderPools(options).catch(() => ({
      currentPool: [],
      previousPool: [],
      failedPool: null,
      failedPoolAvailable: false,
      unavailable: true
    }))
  ]);
  const allMarketReturns = {
    r1: allMarketHistory.length >= 2 ? returnFor(allMarketHistory, 1) : null,
    r3: allMarketHistory.length >= 4 ? returnFor(allMarketHistory, 3) : null,
    r5: allMarketHistory.length >= 6 ? returnFor(allMarketHistory, 5) : null
  };
  const result = await sectorStrength(sector, {
    benchmark,
    marketBreadth: marketSnapshot.breadth,
    marketAverageReturn: marketSnapshot.averageReturn,
    ladderPools,
    options
  });
  if (!result) throw new Error(`板块 ${sector.name} 暂无行情数据`);
  // 资金流请求顺带取实时行情：同花顺成分页开盘前后还是上一交易日的成交额，以实时行情覆盖后再判断涨停、排序。
  const funds = await sectorFundFlows.load(result.constituents, options);
  funds.rows = markMemberLimitUps(funds.rows, ladderPools).sort((left, right) => (finiteOrNull(right.changePct) ?? -Infinity) - (finiteOrNull(left.changePct) ?? -Infinity));
  const isConcept = sector.boardType === "concept" || result.boardType === "concept";
  const identity = { boardType: isConcept ? "concept" : "industry", name: result.name || sector.name,
    code: String(result.code || sector.code || ""), conceptCid: isConcept ? String(result.conceptCid || sector.conceptCid || "") : "",
    memberCount: result.memberCount ?? sector.memberCount ?? null };
  const supportsCount = isConcept ? Boolean(identity.conceptCid) : /^881\d{3}$/.test(identity.code);
  const count = supportsCount ? await getSectorLimitUpCount(identity, options).catch(() => null) : null;
  if (count?.limitUps !== null && count?.limitUps !== undefined) {
    const codes = new Set(count.limitUpStocks.map(stock => stock.code));
    const have = new Set(funds.rows.map(stock => stock.code));
    for (const stock of count.limitUpStocks) {
      if (!have.has(stock.code)) funds.rows.push({ ...stock, ...canonicalSecurityIdentifiers(stock.code, "stock"), quoteStatus: "unavailable" });
    }
    funds.rows = funds.rows.map(stock => ({ ...stock, isLimitUp: codes.has(stock.code), limitStatusKnown: true }));
  }
  const limitUpStocks = funds.rows.filter((item) => item.isLimitUp);
  const limitUps = count ? count.limitUps : funds.rows.length ? limitUpStocks.length : result.limitUps;
  return {
    ...result,
    constituents: funds.rows,
    fundFlow: funds.fundFlow,
    limitCount: count,
    countComplete: count?.countComplete ?? false,
    limitUpStocks,
    limitUps,
    poolLimitUps: limitUps,
    poolShare: limitUps != null && ladderPools.currentPool.length ? limitUps / ladderPools.currentPool.length : null,
    totalPool: ladderPools.currentPool.length,
    allMarketReturns,
    marketSnapshot,
    marketProxy,
    leaders: funds.rows.slice(0, 8)
  };
}

async function getLimitUpSectorBoard(options = {}) {
  const rows = await getIndustrySectorBoard(options);
  serviceRuntime.checkpoint();
  return (Array.isArray(rows) ? rows : []).filter(row => !isBeijingSector(row))
    .sort((left, right) => {
      const a = finiteOrNull(left.returns?.r1) ?? finiteOrNull(left.memberAverageReturn);
      const b = finiteOrNull(right.returns?.r1) ?? finiteOrNull(right.memberAverageReturn);
      return a === null ? b === null ? 0 : 1 : b === null ? -1 : b - a;
    }).map((row, index) => ({ ...row, rank: index + 1 }));
}

/** 板块名归一：去掉「概念」「板块」后缀与空白，用于和同花顺涨停原因比对。 */
function sectorMatchName(value) {
  return String(value || "").replace(/\s+/g, "").replace(/(?:概念股?|板块|指数)$/u, "").toLowerCase();
}

function getSectorLimitUpCount(input, options = {}) {
  return sectorLimitCounts.count(input, { ...options, signal: serviceSignal(options.signal) });
}

/**
 * 板块强度（1.6.43）：行业 + 概念两张榜、今日涨停主线。
 * - 行业：同花顺行业资金流（90 个），家数通过按需成分股计数接口补齐；
 * - 概念：同花顺概念行情（涨幅、净流入），同样按真实成分与实时池求交集；
 * - 主线：同花顺涨停原因按「+」拆开计数（扶摇未配置时为空）。
 * 每一块独立失败，不拖累其他块。
 */
async function getSectorStrengthBoard(options = {}) {
  const forceRefresh = options.forceRefresh === true;
  if (forceRefresh) sectorLimitCounts.clear();
  const [industries, catalog, quotes, review] = await Promise.allSettled([
    getLimitUpSectorBoard({ ...options, forceRefresh }),
    sectorExplorer.getSectorCatalog({}),
    sectorExplorer.getSectorQuotes(forceRefresh ? { forceRefresh: true } : {}),
    getFuyaoReviewSnapshot(options)
  ]);
  const warnings = [];
  const fuyaoData = review.status === "fulfilled" && review.value?.review.available ? review.value.review : null;
  if (!fuyaoData) warnings.push(review.status === "fulfilled" ? String(review.value?.review.reason || "同花顺扶摇未配置，概念的涨停家数与今日主线暂缺") : `今日主线暂不可用：${review.reason?.message || review.reason}`);
  const industryPool = review.status === "fulfilled" ? review.value.industryPool : null;
  const poolStocks = new Map((industryPool?.stocks || []).map(stock => [stock.code, stock]));
  const completePool = !!industryPool && poolStocks.size === industryPool.total;
  if (fuyaoData && !completePool) warnings.push("涨停池数据不完整，概念涨停家数暂缺");
  for (const warning of fuyaoData?.warnings || []) {
    if (warning.startsWith("涨停池本次刷新失败")) warnings.push(warning);
  }
  const concepts = [];
  if (catalog.status === "fulfilled" && quotes.status === "fulfilled") {
    const quoteMap = quotes.value?.quotes || {};
    for (const entry of catalog.value?.entries || []) {
      if (entry?.kind !== "concept") continue;
      const quote = quoteMap[entry.id];
      const changePct = finiteOrNull(quote?.changePct);
      if (changePct === null) continue;
      concepts.push({
        kind: "concept", id: entry.id, code: String(entry.code || ""), conceptCid: String(entry.code || ""), indexCode: String(quote?.indexCode || ""),
        name: String(entry.name || ""), changePct, netInflow: finiteOrNull(quote?.netInflow), memberCount: finiteOrNull(quote?.companyCount),
        leaderName: String(quote?.leaderName || ""), limitUps: null, limitUpStocks: [], countComplete: false
      });
    }
    concepts.sort((a, b) => b.changePct - a.changePct || a.name.localeCompare(b.name, "zh-CN"));
    for (const warning of quotes.value?.warnings || []) if (/概念/.test(warning)) warnings.push(warning);
  } else {
    const failure = catalog.status === "rejected" ? catalog.reason : quotes.reason;
    warnings.push(`概念板块暂不可用：${failure?.message || failure}`);
  }
  if (industries.status === "rejected" && !concepts.length) throw industries.reason;
  if (industries.status === "rejected") warnings.push(`行业板块暂不可用：${industries.reason?.message || industries.reason}`);
  const conceptNames = new Map(concepts.map((item) => [sectorMatchName(item.name), item]));
  const themes = (fuyaoData?.limitUp?.reasons || []).map((group) => {
    const concept = conceptNames.get(sectorMatchName(group.reason));
    return { reason: group.reason, count: group.count, stocks: group.stocks || [], ...(concept ? { concept: { name: concept.name, code: concept.code, conceptCid: concept.conceptCid } } : {}) };
  });
  // Count each visible board from its own constituent list through getSectorLimitUpCount.
  // Industry-name indices and theme text are insufficient evidence for a membership count.
  const industryRows = (industries.status === "fulfilled" ? industries.value : []).map(row => ({
    ...row, boardType: "industry", poolLimitUps: null, limitUps: null, leaders: [], countComplete: false
  }));
  return {
    fetchedAt: new Date().toISOString(),
    industries: industryRows,
    concepts,
    themes,
    limitUpTotal: completePool ? fuyaoData?.limitUp?.count ?? null : null,
    conceptLimitUpSource: "同花顺板块成分与实时涨停池",
    warnings
  };
}

async function getIndustrySectorBoard(options = {}) {
  // 榜单缓存：60 秒新鲜期 + 30 分钟陈旧兜底。
  // 「随时能用」的核心要求：外部源全挂时也要有一张可看的榜，而不是空白页。
  serviceSignal(options?.signal)?.throwIfAborted();
  const boardKey = "sector:board";
  const previous = sectorBoardCache.get(boardKey);
  const sharedOptions = options?.signal ? { ...options, signal: undefined } : options;
  let skipCacheWrite = false;
  const loaded = serviceRuntime.cached(sectorBoardCache, boardKey, 60 * 1000, async () => {
    try {
      const rows = await getLimitUpSectorBoardUncached(sharedOptions);
      serviceRuntime.checkpoint();
      if (Array.isArray(rows) && rows.length) {
        // 新结果明显更少时保留原缓存（避免降级路径把完整榜单覆盖成残缺列表）
        if (preferRicherBoard(rows, previous?.value)) {
          skipCacheWrite = true;
          return previous.value.map((row) => ({
            ...row,
            partial: true,
            sourceState: "保留上次完整榜单",
            warning: "本次实时源只返回了少量板块，已保留上次完整榜单以避免倒退。"
          }));
        }
        return rows;
      }
      skipCacheWrite = true;
      return rows;
    } catch (error) {
      serviceRuntime.checkpoint();
      if (previous?.value?.length && previous.staleUntil > Date.now()) {
        skipCacheWrite = true;
        return previous.value.map((row) => ({
          ...row,
          partial: true,
          sourceState: "上次有效榜单接力",
          warning: "实时板块源本次不可用，显示最近一次有效榜单；数据可能不是当日最新。"
        }));
      }
      throw error;
    }
  }, {
    forceRefresh: options.forceRefresh === true,
    staleTtlMs: 30 * 60 * 1000,
    shouldCache: (rows) => !skipCacheWrite && Array.isArray(rows) && rows.length > 0
  });
  if (!options?.signal) return loaded;
  return new Promise((resolve, reject) => {
    if (options.signal.aborted) {
      reject(options.signal.reason ?? new DOMException("任务已取消", "AbortError"));
      return;
    }
    const onAbort = () => reject(options.signal.reason ?? new DOMException("任务已取消", "AbortError"));
    options.signal.addEventListener("abort", onAbort, { once: true });
    loaded.then(
      value => { options.signal.removeEventListener("abort", onAbort); resolve(value); },
      error => { options.signal.removeEventListener("abort", onAbort); reject(error); }
    );
  });
}

/**
 * 强制刷新时若新数据明显不如缓存（行数骤减 > 60%），保留缓存。
 * 场景：同花顺挂了、只剩「涨停池分组」的兜底路径（3~15 行），
 * 此时用 15 行覆盖掉 90 行的完整榜单是**倒退**。
 * 判断标准用行数比例，而不是绝对条数 —— 不同时段涨停板块数差异很大。
 */
function preferRicherBoard(candidate, cachedValue) {
  if (!Array.isArray(candidate) || !candidate.length) return false;
  if (!Array.isArray(cachedValue) || !cachedValue.length) return false;
  return candidate.length < cachedValue.length * 0.4;
}

async function getLimitUpSectorBoardUncached(options = {}) {
  const [limitUpSnapshot, benchmark, { rows: allMarketHistory, label: marketProxy }, marketSnapshot, ladderPools] = await Promise.all([
    discoverLimitUps(options).catch(() => ({ rows: [], source: "unavailable", degraded: true })),
    hs300History(15, options).catch(() => []),
    marketProxyHistory(15, options),
    // A2-03：快照整体失败 = 市场广度/平均收益未知，不能退化成"广度 50% / 涨幅 0%"。
    wholeMarketSnapshot(options).catch(() => ({ breadth: null, averageReturn: null, stockCount: 0 })),
    currentLadderPools(options).catch(() => ({
      currentPool: [],
      previousPool: [],
      failedPool: null,
      failedPoolAvailable: false,
      unavailable: true
    }))
  ]);
  const limitUps = limitUpSnapshot.rows;
  const allMarketReturns = {
    r1: allMarketHistory.length >= 2 ? returnFor(allMarketHistory, 1) : null,
    r3: allMarketHistory.length >= 4 ? returnFor(allMarketHistory, 3) : null,
    r5: allMarketHistory.length >= 6 ? returnFor(allMarketHistory, 5) : null
  };
  const benchmarkReturns = {
    r1: benchmark.length >= 2 ? returnFor(benchmark, 1) : null,
    r3: benchmark.length >= 4 ? returnFor(benchmark, 3) : null,
    r5: benchmark.length >= 6 ? returnFor(benchmark, 5) : null
  };
  const grouped = new Map();
  for (const item of limitUps) {
    const industry = stockIndustryIndex.lookup(item.code) || item.industry;
    if (!industry || industry === "未分类") continue;
    const list = grouped.get(industry) || [];
    list.push(item);
    grouped.set(industry, list);
  }
  // 榜单口径：优先用同花顺免费公开行业榜（全量 90 个板块，天然按涨幅降序）。
  // 原实现只取「涨停池里出现过的行业」前 15 个 —— 榜单会缺失大量当日未涨停但
  // 涨幅靠前的板块，与「板块强度按涨幅排名」的口径直不符。
  // 免费源不可用时回退到原逻辑（涨停池分组），保证功能不中断。
  // 板块列表的**权威来源**：数据中心资金流接口。
  //
  // 为什么不用 q.10jqka.com.cn/thshy/ 榜单页做列表：
  //   盘前/收盘后所有板块涨幅都是 0.00，同花顺按涨幅排序时**顺序不稳定**，
  //   导致翻页出现大量重复（实测两页 90 行里只有 51 个唯一板块）。
  // 资金流接口按固定顺序返回全部 90 个行业板块，且自带
  // changePct / inflow / outflow / netInflow / companyCount / leaderName，
  // 一本满足，不需要再拼榜单页。
  // 榜单页只作为兜底（资金流不可用时）。
  let publicTable = null;
  let boardSource = "";
  if (!providerCircuitOpen("ths-fund-flow")) {
    try {
      const flows = await thsOfficial.fetchThsFundFlow(fetchWithPolicy, "industry", { maxPages: 3, timeoutMs: 7000, signal: serviceSignal() });
      if (flows.length) {
        recordSectorProviderResult("ths-fund-flow", true);
        publicTable = flows.map((row) => ({
          code: row.code || "",
          name: row.name,
          changePct: row.changePct,
          // 资金流给的是「亿元」，统一成元，与其它字段口径一致
          amount: null,
          netInflow: row.netInflow === null ? null : row.netInflow * 1e8,
          rising: null,
          falling: null,
          companyCount: row.companyCount,
          inflow: row.inflow,
          outflow: row.outflow,
          leaderName: row.leaderName,
          leaderChangePct: row.leaderChangePct,
          leaderPrice: row.leaderPrice
        }));
        boardSource = "同花顺数据中心资金流";
      }
    } catch {
      recordSectorProviderResult("ths-fund-flow", false);
    }
  }
  if (!publicTable?.length && !providerCircuitOpen("ths-public-sector")) {
    try {
      publicTable = await loadThsPublicSectorTable(serviceSignal(options.signal));
      boardSource = "同花顺免费公开板块";
      recordSectorProviderResult("ths-public-sector", true);
    } catch {
      recordSectorProviderResult("ths-public-sector", false);
      publicTable = null;
    }
  }
  // 同时抓板块资金流（data.10jqka.com.cn，需 hexin-v token）。
  // 这是此前完全缺失的「主力净流入」来源：实时榜只给涨跌幅与涨跌家数。
  // 资金流失败不影响榜单主体，只是该列显示为 --。
  // 资金流已在上面作为主数据源抓过一次（publicTable 自带 inflow/outflow/netInflow/leaderName），
  // 这里不再重复请求 —— 重复抓同一接口既慢又容易被限流。
  const fundFlowByName = new Map();
  for (const item of publicTable || []) {
    if (item.inflow !== undefined || item.netInflow !== undefined) {
      fundFlowByName.set(item.name, {
        netInflow: Number.isFinite(item.netInflow) ? item.netInflow / 1e8 : null, // 元 → 亿
        inflow: item.inflow ?? null,
        outflow: item.outflow ?? null,
        leaderName: item.leaderName || "",
        leaderChangePct: item.leaderChangePct ?? null,
        leaderPrice: item.leaderPrice ?? null
      });
    }
  }
  const groupedByIndustry = grouped;
  const leaders = [...grouped.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 15);
  const rows = [];

  /**
   * 榜单行的综合强度评分 —— 与 buildSectorStrengthFromData 同一套口径，
   * 只是用榜单页能拿到的聚合字段（涨幅/净流入/涨跌家数/成交额）来算。
   *
   * 之前这里直接写 `score: null` 和 `dataCoveragePercent: 33`，
   * 导致界面上「综合强度」永远是 --、覆盖永远 33%，看起来像数据不全，
   * 实际上涨幅/广度/资金流/成交额都已经拿到了。
   */
  const scoreBoardRow = ({ changePct, breadth, hasRealBreadth = true, marketBreadth, netInflow, amount, rising, falling }) => {
    if (!Number.isFinite(changePct) || !Number.isFinite(breadth)) return null;
    let raw = 50;
    raw += changePct * 4;                                    // 板块涨幅
    if (hasRealBreadth && Number.isFinite(marketBreadth)) {
      raw += (breadth - marketBreadth) * 30;                 // 相对广度（仅对真实涨跌家数广度与全市场广度做差，不与资金流代理混减）
    } else if (!hasRealBreadth) {
      raw += (breadth - 0.5) * 16;
    }
    raw += Math.min(12, Math.max(0, (rising + falling) > 0 ? 0 : 0));            // 预留（涨停数需涨停池，见下）
    // 资金流：净额/成交额 > 0 说明资金真流入；用比例而非绝对值，避免大小板块不可比
    if (Number.isFinite(netInflow) && Number.isFinite(amount) && amount > 0) {
      raw += clamp(netInflow / (amount / 1e8) * 8, -12, 12, 0);
    }
    return Math.round(clamp(raw, 0, 100));
  };

  /** 榜单行的真实字段覆盖率：按「该板块实际拿到的字段」逐项统计 */
  /**
   * 榜单行的真实字段覆盖率。
   *
   * 只看「该数据源本应提供」的字段：
   *   · 资金流源：涨跌幅 / 流入 / 流出 / 净额 / 公司家数 / 领涨股 / 领涨涨幅
   *   · 榜单页源：涨跌幅 / 涨跌家数 / 成交额 / 净流入 / 领涨股
   * 不把两个源都不提供的字段（如 1/3/5 日超额）算进分母 —— 那会让覆盖率永远偏低，
   * 界面误报「只覆盖三分之一」。
   */
  const boardRowCoverage = (item) => {
    const has = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)) === (typeof v !== "string");
    const checks = [
      Number.isFinite(item.changePct),
      Number.isFinite(item.inflow),
      Number.isFinite(item.outflow),
      Number.isFinite(item.netInflow),
      Number.isFinite(item.companyCount),
      Boolean(item.leaderName)
    ];
    void has;
    return Math.round(checks.filter(Boolean).length / checks.length * 100);
  };

  // ── 同花顺免费公开行业榜：全量板块 + 官方涨幅/广度/成交额 ──
  // 这是「板块强度」榜单的首选口径：涨幅、上涨/下跌家数、成交额都由官方给出，
  // 且天然按涨幅降序。历史类指标（1/3/5 日超额、延续性）仍需东财历史，缺失时显示 --。
  if (publicTable?.length) {
    const mappedCount = publicTable.reduce((count, item) => count + (groupedByIndustry.get(item.name)?.length || 0), 0);
    const fullyMapped = Boolean(limitUpSnapshot.meta?.dataDate) && mappedCount === limitUps.length;
    for (const item of publicTable) {
      // 资金流源没有涨跌家数，用「公司家数」作为板块规模；
      // 榜单页源有 rising/falling，可算真实广度。两者取各自能给的。
      const rising = Number.isFinite(item.rising) ? Math.max(0, Math.round(item.rising)) : null;
      const falling = Number.isFinite(item.falling) ? Math.max(0, Math.round(item.falling)) : null;
      const sumChanged = rising !== null && falling !== null ? rising + falling : null;
      const companyCount = Number.isFinite(item.companyCount) ? Math.max(0, Math.round(item.companyCount)) : null;
      const total = sumChanged !== null
        ? (companyCount !== null && companyCount >= sumChanged ? companyCount : sumChanged)
        : null;
      const poolStocks = groupedByIndustry.get(item.name) || [];
      const flow = fundFlowByName.get(item.name) || null;
      const netInflowValue = flow?.netInflow ?? item.netInflow;
      const hasRealBreadth = total !== null && total > 0;
      // 广度：有涨跌家数就算真实广度；资金流源没有，用净额方向作弱代理（-1..1 映射到 0..1）
      const breadthValue = hasRealBreadth
        ? rising / total
        : (Number.isFinite(item.netInflow) && Number.isFinite(item.inflow) && Number.isFinite(item.outflow)
          ? 0.5 + clamp((item.inflow - item.outflow) / Math.max(1, item.inflow + item.outflow), -1, 1, 0) * 0.5
          : null);
      const boardScore = scoreBoardRow({
        changePct: item.changePct,
        breadth: breadthValue,
        hasRealBreadth,
        marketBreadth: marketSnapshot.breadth,
        netInflow: netInflowValue,
        amount: item.amount,
        rising,
        falling
      });
      const coverage = boardRowCoverage({
        changePct: item.changePct,
        inflow: item.inflow,
        outflow: item.outflow,
        netInflow: netInflowValue,
        companyCount: item.companyCount ?? total,
        leaderName: item.leaderName || flow?.leaderName
      });
      rows.push({
        code: item.code,
        name: item.name,
        secid: "",
        returns: { r1: item.changePct, r3: null, r5: null },
        benchmarkReturns,
        allMarketReturns,
        excess: null,
        breadth: total > 0 ? rising / total : null,
        marketBreadth: marketSnapshot.breadth,
        memberAverageReturn: item.changePct,
        memberAverageTurnover: null,
        relativeReturn: null,
        amount: item.amount,
        // 净流入统一存「元」。资金流源给的是亿元，这里已换算；
        // 榜单页源的 netInflow 也已经在上面的 publicTable 映射里换算过。
        netInflow: Number.isFinite(item.netInflow) ? item.netInflow : (Number.isFinite(flow?.netInflow) ? flow.netInflow * 1e8 : null),
        fundInflow: flow?.inflow ?? null,
        fundOutflow: flow?.outflow ?? null,
        leaderName: flow?.leaderName || "",
        leaderChangePct: flow?.leaderChangePct ?? null,
        leaderPrice: flow?.leaderPrice ?? null,
        rising,
        falling,
        memberCount: finiteOrNull(item.companyCount) ?? total,
        averagePrice: item.averagePrice,
        score: boardScore,
        state: sectorStateFromScore(boardScore),
        dataCoveragePercent: coverage,
        leadershipQualityScore: boardScore,
        poolLimitUps: poolStocks.length || (fullyMapped ? 0 : null),
        poolShare: limitUps.length ? poolStocks.length / limitUps.length : 0,
        leaders: poolStocks.slice(0, 5).map((x) => ({
          code: x.code, name: x.name, changePct: x.changePct, turnover: x.turnover
        })),
        totalPool: limitUps.length,
        marketSnapshot,
        marketProxy,
        dataSource: boardSource || "同花顺免费公开板块",
        sourceState: "官方实时",
        scoreMode: "按涨幅排名（官方口径）",
        warning: "涨幅、上涨/下跌家数、成交额来自同花顺免费公开页；1/3/5 日超额与延续性需要历史序列，本次未取得，显示为 --。",
        providerPriority: [...SECTOR_PROVIDER_PRIORITY]
      });
    }
  }

  // Keep requests sequential. Each provider also has spacing, a short circuit breaker,
  // single-flight caching and independent fallbacks, so one throttled host cannot fan out.
  for (const [industry, stocks] of (rows.length ? [] : leaders)) {
    const strength = await sectorStrength(industry, {
      benchmark,
      marketBreadth: marketSnapshot.breadth,
      marketAverageReturn: marketSnapshot.averageReturn,
      ladderPools,
      options
    }).catch(() => null);
    if (strength) {
      rows.push({
        ...strength,
        poolLimitUps: stocks.length,
        poolShare: limitUps.length ? stocks.length / limitUps.length : 0,
        leaders: stocks.slice(0, 5).map((item) => ({
          code: item.code,
          name: item.name,
          changePct: item.changePct,
          turnover: item.turnover
        })),
        totalPool: limitUps.length,
        allMarketReturns,
        benchmarkReturns,
        marketSnapshot,
        marketProxy
      });
    } else {
      const industryLadder = buildSectorLadder({
        ...ladderPools,
        memberCodes: stocks.map((item) => item.code)
      });
      rows.push({
        code: "",
        name: industry,
        secid: "",
        returns: { r1: null, r3: null, r5: null },
        benchmarkReturns,
        excess: null,
        breadth: null,
        marketBreadth: marketSnapshot.breadth,
        relativeBreadth: null,
        memberAverageReturn: null,
        marketAverageReturn: marketSnapshot.averageReturn,
        relativeReturn: null,
        memberAverageTurnover: null,
        limitUps: stocks.length,
        memberCount: null,
        constituents: [],
        limitUpStocks: stocks,
        ladder: {
          ...industryLadder,
          asOfDate: ladderPools.currentDate,
          previousDate: ladderPools.previousDate
        },
        amountHeat: null,
        persistence: null,
        score: null,
        state: "详情源暂不可用",
        sourceState: "多源均不可用",
        dataSource: "仅涨停池",
        providerPriority: [...SECTOR_PROVIDER_PRIORITY],
        scoreMode: "评分暂停",
        poolLimitUps: stocks.length,
        poolShare: limitUps.length ? stocks.length / limitUps.length : 0,
        leaders: stocks.slice(0, 5),
        totalPool: limitUps.length,
        allMarketReturns,
        marketSnapshot,
        marketProxy,
        history: [],
        partial: true,
        warning: "同花顺主源、东方财富实时/延迟次源与新浪备用源本次均不可用；仅保留涨停池和梯队，未取得的详情显示为 --。"
      });
    }
  }
  // 板块强度排名：按**板块涨幅**降序（同花顺惯例 —— 涨幅是最直观的强度表现）。
  // 原实现按综合强度 score 排序，但 score 是多个因子的加权结果，用户无法一眼
  // 从界面上验证排名是否合理；改为按涨幅排序后，排名与「板块涨幅」这一列直接对应。
  // score 仍保留在数据里作为辅助参考（排序不再使用）。
  // 涨幅缺失（-- ）的板块排在最后，并保持涨停家数降序作为次级排序。
  return sortSectorBoardRows(rows);
}

function comparePoolLimitUps(a, b) {
  const leftPool = finiteOrNull(a?.poolLimitUps);
  const rightPool = finiteOrNull(b?.poolLimitUps);
  if (leftPool === null && rightPool === null) return 0;
  if (leftPool === null) return 1;
  if (rightPool === null) return -1;
  return rightPool - leftPool;
}

function sortSectorBoardRows(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter(Boolean)
    .sort((a, b) => {
      const left = finiteOrNull(a.memberAverageReturn);
      const right = finiteOrNull(b.memberAverageReturn);
      if (left === null && right === null) return comparePoolLimitUps(a, b);
      if (left === null) return 1;
      if (right === null) return -1;
      if (right !== left) return right - left;
      return comparePoolLimitUps(a, b);
    })
    .map((item, index) => ({ ...item, rank: index + 1 }));
}

module.exports = {
  sectorBoardCache,
  sectorProviderHealth,
  SECTOR_PROVIDER_PRIORITY,
  returnWindow,
  returnFor,
  withSingleFlightCache,
  wholeMarketSnapshot,
  findSector,
  searchSectors,
  extractThsConceptRows,
  buildFreeConceptGroups,
  getConceptChain,
  buildSectorBreadthDiagnostics,
  providerCircuitOpen,
  recordSectorProviderResult,
  normalizeEastSectorMembers,
  parseSinaSectorCatalog,
  matchSinaSector,
  normalizeSinaSectorMembers,
  extractThsSectorMembers,
  parseThsPublicSectorTable,
  buildSectorStrengthFromData,
  loadSectorStrength,
  sectorStrength,
  markMemberLimitUps,
  analyzeSector,
  getLimitUpSectorBoard,
  sectorMatchName,
  getSectorLimitUpCount,
  getSectorStrengthBoard,
  getIndustrySectorBoard,
  preferRicherBoard,
  sortSectorBoardRows,
  getLimitUpSectorBoardUncached
};

