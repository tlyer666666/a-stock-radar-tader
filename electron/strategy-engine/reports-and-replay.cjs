"use strict";

const selectionRules = require("../strategy-selection-rules.cjs");
const { isRiskSecurityName } = require("../strategy-intelligence.cjs");
const { isOnePriceLimitUpEntry } = require("../price-limit-rules.cjs");
const { priceBasisIssueAt } = require("../quant-history-safety.cjs");
const fieldRules = require("../strategy-field-rules.cjs");
const { roundTripBps } = require("../backtest-costs.cjs");
const {
  DEFAULT_OPTIONS,
  finite,
  numberOrNull,
  clamp,
  round,
  roundNullable,
  average,
  median,
  cmpAscii,
  normalizeDate,
  replayQuality,
  normalizeHistory
} = require("./math-and-series.cjs");
const {
  featureSnapshot,
  priceSafeCombinationTimeline,
  buildFeatureTimeline,
  candidateIdentity,
  historyEntries,
  historyForCode,
  candidateAnalysis,
  enhanceCurrentFeature
} = require("./features.cjs");
const {
  STRATEGY_DEFINITIONS,
  ALL_STRATEGY_DEFINITIONS,
  STRATEGY_DEFINITION_BY_ID,
  compileCustomDefinitions
} = require("./definitions.cjs");
const {
  summarizeSamples,
  replayStrategy,
  validationHurdles,
  buildValidation,
  marketRegimeState,
  buildRegimeEvidence,
  buildOptimizedPortfolio
} = require("./validation-and-portfolio.cjs");

function stockSignal(definition, candidate, identity, feature, historyLength) {
  const analysis = candidateAnalysis(candidate);
  const reasons = definition.reasons(feature).filter(Boolean);
  const risks = [];
  if (feature.heldSupport === false) risks.push("已跌破涨停日低点");
  if (finite(feature.volumeRatio) && Number(feature.volumeRatio) > 2.5) {
    risks.push("量能偏热");
  }
  if (analysis.riskVeto === false || candidate?.riskVeto === false) {
    risks.push("候选数据触发风险否决");
  }
  // 排序分按 2021–2026 全A实测重写（strategy-field-rules.fieldSignalStrength）：
  // 旧公式奖励的“均线多头、收盘在日内高位”在实测中对应更差的后续收益。
  if (Array.isArray(feature.overheatFlags) && feature.overheatFlags.length) {
    risks.push(`过热指标：${feature.overheatFlags.join("、")}`);
  }
  const strength = fieldRules.fieldSignalStrength(feature);
  const latest = numberOrNull(
    candidate?.latest,
    candidate?.price,
    candidate?.close,
    candidate?.quote?.latest,
    candidate?.quote?.close,
    feature.latest
  );
  const evidenceIds =
    definition.type === "composite" && Array.isArray(definition.components)
      ? definition.components
      : [definition.id];
  const componentEvidence = definition.componentEvidence ? definition.componentEvidence(feature) : evidenceIds.map((id) => {
    const component = STRATEGY_DEFINITION_BY_ID.get(id);
    return {
      id,
      name: component?.name || id,
      passed: component ? component.matches(feature) === true : false,
      source: "ohlcv_rule_engine",
      sourceDate: feature.date || ""
    };
  });
  return {
    code: identity.code,
    name: identity.name,
    industry: identity.industry,
    latest,
    changePct: feature.changePct ?? null,
    signalDate: feature.date || normalizeDate(candidate?.limitDate),
    signalStrength: Math.round(clamp(strength, 0, 100)),
    reasons,
    risks,
    historyBars: historyLength,
    matchSource: feature?.matchSource || "ohlcv",
    matchedStrategyIds: componentEvidence
      .filter((item) => item.passed)
      .map((item) => item.id),
    componentEvidence,
    strategyVersion: definition.version,
    ...(definition.technicalId && feature.signalCombinations ? { signalEvidence: {
      limit: feature.signalCombinations.limit, indicators: feature.signalCombinations.indicators,
      calendarComplete: feature.signalCombinations.calendarComplete,
      basis: "原始日线+板块常规限价；缺公司行为和官方历史状态完整性证明，收益为诊断"
    } } : {}),
    riskVetoStatus:
      feature?.riskVeto === false
        ? "failed"
        : feature?.matchSource === "ohlcv"
          ? "passed"
          : "unknown",
    metrics: {
      daysSinceLimit: feature.daysSinceLimit ?? null,
      consecutiveBoards: feature.consecutiveBoards ?? null,
      ma20ExtensionPercent: roundNullable(feature.ma20ExtensionPercent),
      return60Percent: roundNullable(feature.return60Percent),
      overheatCount: Number.isInteger(feature.overheatCount) ? feature.overheatCount : null,
      preLimitReturn20: roundNullable(feature.preLimitReturn20),
      boxWidth: roundNullable(feature.boxWidth),
      volumeRatio: roundNullable(feature.volumeRatio),
      postVolumeRatio: roundNullable(feature.postVolumeRatio),
      postRangePercent: roundNullable(feature.postRangePercent),
      eventGapPercent: roundNullable(feature.eventGapPercent),
      daysBetweenLimits: roundNullable(feature.daysBetweenLimits, 0),
      threeDayVolumeRatio: roundNullable(feature.threeDayVolumeRatio),
      eventLowerShadowRatio:
        finite(feature.eventLowerShadowRatio)
          ? round(Number(feature.eventLowerShadowRatio) * 100, 1)
          : null,
      closePosition:
        finite(feature.closePosition)
          ? round(Number(feature.closePosition) * 100, 1)
          : null,
      maxDrawdownSinceLimit: roundNullable(feature.maxDrawdownSinceLimit),
      heldSupport: feature.heldSupport ?? null,
      ma5: roundNullable(feature.ma5),
      ma10: roundNullable(feature.ma10),
      ma20: roundNullable(feature.ma20)
    }
  };
}

function resolvedOptions(raw = {}) {
  const rawSignalFrom = String(raw.signalFrom || "").slice(0, 10);
  const rawSignalTo = String(raw.signalTo || "").slice(0, 10);
  return {
    signalFrom: /^\d{4}-\d{2}-\d{2}$/.test(rawSignalFrom)
      ? rawSignalFrom
      : "",
    signalTo: /^\d{4}-\d{2}-\d{2}$/.test(rawSignalTo)
      ? rawSignalTo
      : "",
    customEntryPrice: finite(raw.customEntryPrice) && Number(raw.customEntryPrice) > 0
      ? clamp(Number(raw.customEntryPrice), 0.001, 1000000)
      : null,
    horizonDays: Math.round(
      clamp(numberOrNull(raw.horizonDays, DEFAULT_OPTIONS.horizonDays), 1, 20)
    ),
    cooldownDays: Math.round(
      clamp(numberOrNull(raw.cooldownDays, raw.horizonDays, DEFAULT_OPTIONS.cooldownDays), 0, 30)
    ),
    minSamples: Math.round(
      clamp(numberOrNull(raw.minSamples, DEFAULT_OPTIONS.minSamples), 6, 500)
    ),
    minOutOfSampleSamples: Math.round(
      clamp(
        numberOrNull(
          raw.minOutOfSampleSamples,
          DEFAULT_OPTIONS.minOutOfSampleSamples
        ),
        6,
        200
      )
    ),
    minIndependentSignalDays: Math.round(
      clamp(
        numberOrNull(
          raw.minIndependentSignalDays,
          DEFAULT_OPTIONS.minOutOfSampleSamples
        ),
        6,
        200
      )
    ),
    minWinRate: clamp(
      numberOrNull(raw.minWinRate, DEFAULT_OPTIONS.minWinRate),
      0,
      100
    ),
    minAverageReturn: clamp(
      numberOrNull(raw.minAverageReturn, DEFAULT_OPTIONS.minAverageReturn),
      -10,
      20
    ),
    maxDrawdown: clamp(
      numberOrNull(raw.maxDrawdown, DEFAULT_OPTIONS.maxDrawdown),
      -100,
      0
    ),
    roundTripCostBps: clamp(
      numberOrNull(raw.roundTripCostBps, DEFAULT_OPTIONS.roundTripCostBps),
      0,
      200
    ),
    outOfSampleRatio: clamp(
      numberOrNull(raw.outOfSampleRatio, DEFAULT_OPTIONS.outOfSampleRatio),
      0.15,
      0.5
    ),
    maxSingleStockShare: clamp(
      numberOrNull(raw.maxSingleStockShare, 0.35),
      0.05,
      1
    ),
    walkForwardFolds: Math.round(
      clamp(
        numberOrNull(raw.walkForwardFolds, DEFAULT_OPTIONS.walkForwardFolds),
        2,
        5
      )
    ),
    minWalkForwardFoldSamples: Math.round(
      clamp(
        numberOrNull(
          raw.minWalkForwardFoldSamples,
          DEFAULT_OPTIONS.minWalkForwardFoldSamples
        ),
        2,
        20
      )
    ),
    minCurrentHistoryBars: Math.round(
      clamp(
        numberOrNull(raw.minCurrentHistoryBars, DEFAULT_OPTIONS.minCurrentHistoryBars),
        20,
        420
      )
    ),
    minReturnLowerBound: clamp(
      numberOrNull(raw.minReturnLowerBound, DEFAULT_OPTIONS.minReturnLowerBound),
      -10,
      10
    ),
    maxStrategyOverlap: clamp(
      numberOrNull(raw.maxStrategyOverlap, DEFAULT_OPTIONS.maxStrategyOverlap),
      0.2,
      0.95
    ),
    optimizedMinVotes: Math.round(
      clamp(numberOrNull(raw.optimizedMinVotes, DEFAULT_OPTIONS.optimizedMinVotes), 2, 4)
    ),
    terminalHoldoutRatio: clamp(
      numberOrNull(raw.terminalHoldoutRatio, DEFAULT_OPTIONS.terminalHoldoutRatio),
      0.15,
      0.35
    ),
    strategyCount: ALL_STRATEGY_DEFINITIONS.length
  };
}

function derivedGeneratedAt(candidates, historiesByCode, benchmarkHistory, options) {
  if (options?.generatedAt) return String(options.generatedAt);
  const dates = [];
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    const value = normalizeDate(
      candidate?.date ?? candidate?.tradeDate ?? candidate?.limitDate
    );
    if (value) dates.push(value);
  }
  for (const [, rawHistory] of historyEntries(historiesByCode)) {
    const latest = normalizeHistory(rawHistory).at(-1)?.date;
    if (latest) dates.push(latest);
  }
  const benchmarkLatest = normalizeHistory(benchmarkHistory).at(-1)?.date;
  if (benchmarkLatest) dates.push(benchmarkLatest);
  const latestDate = dates.sort().at(-1);
  return latestDate ? `${latestDate}T15:00:00+08:00` : "";
}

const HISTORICAL_REVIEW_DEFAULTS = Object.freeze({
  horizonDays: 5,
  cooldownDays: 5,
  roundTripCostBps: roundTripBps(),
  minSamples: 20,
  minSignalDays: 8,
  baselineMaxDaysSinceLimit: 15,
  // 1：按“次日竞价高开超过4%或低开超过5%不买”统计（strategy-field-rules）；0：不加此规则。
  entryGapRule: 1
});

function reviewVerdict(summary, baseline, minSamples, minSignalDays) {
  if (!summary || summary.sampleCount < minSamples || summary.independentSignalDays < minSignalDays) {
    return { level: "insufficient", text: "历史样本不足，仅供观察" };
  }
  const edge = finite(baseline?.averageReturn) ? summary.averageReturn - baseline.averageReturn : null;
  const medianEdge = finite(baseline?.medianReturn) ? summary.medianReturn - baseline.medianReturn : null;
  if (edge !== null && edge > 0 && medianEdge !== null && medianEdge >= 0 && finite(summary.averageReturnLowerBound95) && summary.averageReturnLowerBound95 > 0) {
    return { level: "neutral", text: "本候选篮子的均值和中位数高于基线，历史股票池覆盖不足，仅作样本描述" };
  }
  if (edge !== null && edge < 0 && medianEdge !== null && medianEdge < 0) {
    return { level: "weak", text: "历史均值与中位数均低于同期近期涨停股基线" };
  }
  return { level: "neutral", text: "相对同期近期涨停股基线无稳定优势" };
}

/**
 * Historical reference for the selection page. Replays each rule over the
 * already-loaded daily bars with next-open entry, fixed holding and cost, and
 * compares it with buying any recent limit-up stock on the same days.
 * Only outcomes completed on or before `signalTo` count, so the limit-pool
 * window that chose these stocks cannot leak into the statistics. It is
 * reference information only and never filters or reorders current picks.
 */
function buildSelectionHistoricalReview(definitions, candidates, historiesByCode, benchmarkHistory, rawReview = {}) {
  const signalTo = normalizeDate(rawReview?.signalTo);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(signalTo)) return null;
  const cfg = { ...HISTORICAL_REVIEW_DEFAULTS, ...Object.fromEntries(Object.entries(rawReview || {}).filter(([key, value]) => key in HISTORICAL_REVIEW_DEFAULTS && finite(value))) };
  const options = resolvedOptions({ horizonDays: cfg.horizonDays, cooldownDays: cfg.cooldownDays, roundTripCostBps: cfg.roundTripCostBps, signalTo });
  const benchmark = normalizeHistory(benchmarkHistory);
  const benchmarkByDate = new Map(benchmark.map(row => [row.date, row]));
  const marketDates = benchmark.map(row => row.date);
  const nextMarketDateByDate = new Map(marketDates.slice(0, -1).map((date, index) => [date, marketDates[index + 1]]));
  const pooled = definitions.map(() => ({ samples: [], observedEntries: 0, onePrice: 0, gapSkipped: 0 }));
  const policyUsesGapRule = cfg.entryGapRule !== 0;
  const baselineDefinition = {
    id: "recent_limit_baseline",
    matches: feature => Number.isInteger(feature.daysSinceLimit) && feature.daysSinceLimit <= cfg.baselineMaxDaysSinceLimit
  };
  const baselineReturns = [];
  const dataQuality = replayQuality();
  let stocks = 0;
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    const identity = candidateIdentity(candidate);
    if (!identity.code) { dataQuality.missingCodes++; continue; }
    const history = normalizeHistory(historyForCode(historiesByCode, identity.code), dataQuality, signalTo);
    if (history.length < 80) { dataQuality.insufficientHistories++; continue; }
    stocks += 1;
    const featureTimeline = buildFeatureTimeline(history, identity.code, identity.name, benchmark);
    const policy = { featureTimeline, requireNextMarketDay: marketDates.length > 0, nextMarketDateByDate, entryGapRule: policyUsesGapRule };
    definitions.forEach((definition, index) => {
      const replay = replayStrategy(definition, identity.code, identity.name, history, benchmarkByDate, options, policy);
      pooled[index].samples.push(...replay.samples);
      // Entry feasibility is already known for pending exits. Signals without
      // an observed next-market-day open must not dilute the unbuyable rate.
      pooled[index].observedEntries += replay.samples.length
        + replay.pendingSignals.filter(signal => signal.entryDate).length
        + replay.rejectedSignals.filter(signal => signal.entryDate && signal.reason !== "missingNextMarketDay").length;
      pooled[index].onePrice += replay.untradeableReasons.nextDayOnePriceLimitUp;
      pooled[index].gapSkipped += replay.untradeableReasons.entryGapOutOfRange || 0;
    });
    // Keep entry dates, delayed untradeable exits, costs and same-stock signal
    // spacing identical to the strategies; only the selection rule differs.
    const baselineReplay = replayStrategy(baselineDefinition, identity.code, identity.name, history, benchmarkByDate, options, policy);
    baselineReturns.push(...baselineReplay.samples.map(sample => sample.netReturn));
  }
  const baseline = baselineReturns.length ? {
    sampleCount: baselineReturns.length,
    averageReturn: round(average(baselineReturns)),
    medianReturn: round(median(baselineReturns)),
    winRate: round(baselineReturns.filter(value => value > 0).length / baselineReturns.length * 100, 2)
  } : null;
  const strategies = {};
  definitions.forEach((definition, index) => {
    const entry = pooled[index];
    const summary = entry.samples.length ? summarizeSamples(entry.samples) : null;
    const attempted = entry.observedEntries;
    strategies[definition.id] = {
      sampleCount: summary?.sampleCount || 0,
      independentSignalDays: summary?.independentSignalDays || 0,
      winRate: summary?.winRate ?? null,
      winRateInterval95: summary?.winRateInterval95 ?? null,
      averageReturn: summary?.averageReturn ?? null,
      medianReturn: summary?.medianReturn ?? null,
      averageReturnLowerBound95: summary?.averageReturnLowerBound95 ?? null,
      averageExcessReturn: summary?.averageExcessReturn ?? null,
      worstTradeDrawdown: summary?.worstTradeDrawdown ?? null,
      edgeVsBaseline: summary && baseline ? round(summary.averageReturn - baseline.averageReturn) : null,
      medianEdgeVsBaseline: summary && baseline ? round(summary.medianReturn - baseline.medianReturn) : null,
      // Practicality: share of signals whose next open was already limit-up (not buyable).
      nextDayUnbuyableRate: attempted ? round(entry.onePrice / attempted * 100, 1) : null,
      entryGapSkippedRate: attempted && policyUsesGapRule ? round(entry.gapSkipped / attempted * 100, 1) : null,
      range: summary?.range || { from: "", to: "" },
      verdict: reviewVerdict(summary, baseline, cfg.minSamples, cfg.minSignalDays)
    };
  });
  return {
    method: `次日开盘买入、持有${options.horizonDays}个交易日收盘卖出、双边成本${options.roundTripCostBps / 100}%；同股信号间隔${options.cooldownDays}日；退出日跌停或无成交则顺延；基线采用相同撮合与信号间隔。次日开盘即涨停视为买不到并剔除，比例按已观察到次日开盘的信号统计。${policyUsesGapRule ? `${fieldRules.ENTRY_GAP_TEXT}，这部分信号放弃、不计收益（基线同样处理）。` : ""}`,
    entryRule: policyUsesGapRule ? fieldRules.ENTRY_GAP_TEXT : "",
    baselineDefinition: `基线：同期任一近${cfg.baselineMaxDaysSinceLimit}个交易日内涨停过的候选股，次日开盘买入的同口径收益。`,
    caveat: "样本只来自本轮候选股在入选窗口之前的日线（约1年），存在幸存者与样本选择偏差；仅作参考，不代表未来收益，也不参与选股。",
    dataQuality, universe: { pointInTime: false, survivorBias: true },
    signalTo, stockCount: stocks, horizonDays: options.horizonDays, roundTripCostBps: options.roundTripCostBps,
    baseline, strategies
  };
}

const LEADERBOARD_HORIZONS = Object.freeze([5, 10, 20]);

/**
 * 全市场策略实测（回测中心「策略实测榜」）的一批回放。
 *
 * 与 buildSelectionHistoricalReview 用同一套撮合：次日开盘买入、固定持有 N 个交易日收盘卖出、扣双边成本、
 * 同股信号间隔、次日一字涨停买不到、竞价缺口过大不买、退出日跌停顺延。区别是：
 * - 候选是本机日线库里的全市场股票，而不是本轮选出的股票，避免“只看选中的股票”的偏差；
 * - 一次算 5 / 10 / 20 日三个持有期；
 * - 只返回可跨批合并的紧凑样本（[信号日, 净收益, 相对指数超额]），由 strategy-leaderboard.cjs 合并汇总，
 *   这样主进程按 400 只一批调用计算线程，内存有上限。
 *
 * 只统计 signalTo（最近完整交易日）及之前已经走完持有期的信号，不看未来数据；不改变任何选股结果。
 */
function buildStrategyLeaderboardChunk(candidates = [], historiesByCode = {}, benchmarkHistory = [], rawOptions = {}) {
  const signalTo = normalizeDate(rawOptions?.signalTo);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(signalTo)) throw new Error("策略实测缺少有效的截止交易日");
  const wanted = Array.isArray(rawOptions?.strategyIds) && rawOptions.strategyIds.length ? new Set(rawOptions.strategyIds.map(String)) : null;
  const definitions = STRATEGY_DEFINITIONS.filter(definition => !wanted || wanted.has(definition.id));
  const cooldownDays = finite(rawOptions?.cooldownDays) ? Number(rawOptions.cooldownDays) : HISTORICAL_REVIEW_DEFAULTS.cooldownDays;
  const roundTripCostBps = finite(rawOptions?.roundTripCostBps) ? Number(rawOptions.roundTripCostBps) : HISTORICAL_REVIEW_DEFAULTS.roundTripCostBps;
  const baselineMaxDaysSinceLimit = HISTORICAL_REVIEW_DEFAULTS.baselineMaxDaysSinceLimit;
  const benchmark = normalizeHistory(benchmarkHistory);
  const benchmarkByDate = new Map(benchmark.map(row => [row.date, row]));
  const marketDates = benchmark.map(row => row.date);
  const nextMarketDateByDate = new Map(marketDates.slice(0, -1).map((date, index) => [date, marketDates[index + 1]]));
  const baselineDefinition = {
    id: "recent_limit_baseline",
    matches: feature => Number.isInteger(feature.daysSinceLimit) && feature.daysSinceLimit <= baselineMaxDaysSinceLimit
  };
  const horizonOptions = LEADERBOARD_HORIZONS.map(horizonDays => resolvedOptions({ horizonDays, cooldownDays, roundTripCostBps, signalTo }));
  const horizons = Object.fromEntries(LEADERBOARD_HORIZONS.map(horizonDays => [String(horizonDays), {
    strategies: Object.fromEntries(definitions.map(definition => [definition.id, { samples: [], observedEntries: 0, onePrice: 0, gapSkipped: 0 }])),
    baseline: []
  }]));
  const dataQuality = replayQuality();
  const compact = value => Math.round(Number(value) * 1000) / 1000;
  let stockCount = 0;
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    const identity = candidateIdentity(candidate);
    if (!identity.code) { dataQuality.missingCodes++; continue; }
    const history = normalizeHistory(historyForCode(historiesByCode, identity.code), dataQuality, signalTo);
    if (history.length < 80) { dataQuality.insufficientHistories++; continue; }
    stockCount += 1;
    const featureTimeline = buildFeatureTimeline(history, identity.code, identity.name, benchmark);
    const basePolicy = {
      featureTimeline,
      requireNextMarketDay: marketDates.length > 0,
      nextMarketDateByDate,
      entryGapRule: true,
      minimalSample: true
    };
    const startIdx = Math.max(20, 1);
    const matchedByDef = definitions.map(definition => {
      const indices = [];
      for (let idx = startIdx; idx < history.length; idx += 1) {
        const feat = featureTimeline[idx];
        if (history[idx].isST !== true && feat && definition.matches(feat)) indices.push(idx);
      }
      return indices;
    });
    const baselineMatched = [];
    for (let idx = startIdx; idx < history.length; idx += 1) {
      const feat = featureTimeline[idx];
      if (history[idx].isST !== true && feat && baselineDefinition.matches(feat)) baselineMatched.push(idx);
    }
    horizonOptions.forEach((options, horizonIndex) => {
      const bucket = horizons[String(LEADERBOARD_HORIZONS[horizonIndex])];
      for (let dIdx = 0; dIdx < definitions.length; dIdx += 1) {
        const definition = definitions[dIdx];
        const replay = replayStrategy(definition, identity.code, identity.name, history, benchmarkByDate, options, {
          ...basePolicy,
          matchedIndices: matchedByDef[dIdx]
        });
        const entry = bucket.strategies[definition.id];
        for (const sample of replay.samples) {
          entry.samples.push([sample.signalDate, compact(sample.netReturn), finite(sample.excessReturn) ? compact(sample.excessReturn) : null]);
        }
        entry.observedEntries += replay.samples.length
          + replay.pendingSignals.filter(signal => signal.entryDate).length
          + replay.rejectedSignals.filter(signal => signal.entryDate && signal.reason !== "missingNextMarketDay").length;
        entry.onePrice += replay.untradeableReasons.nextDayOnePriceLimitUp;
        entry.gapSkipped += replay.untradeableReasons.entryGapOutOfRange || 0;
      }
      const baselineReplay = replayStrategy(baselineDefinition, identity.code, identity.name, history, benchmarkByDate, options, {
        ...basePolicy,
        matchedIndices: baselineMatched
      });
      for (const sample of baselineReplay.samples) bucket.baseline.push([sample.signalDate, compact(sample.netReturn)]);
    });
  }
  return {
    v: 1, signalTo, stockCount, dataQuality, benchmarkReady: marketDates.length > 0,
    cooldownDays, roundTripCostBps, baselineMaxDaysSinceLimit, entryRule: fieldRules.ENTRY_GAP_TEXT,
    definitions: definitions.map(definition => ({ id: definition.id, name: definition.name, featured: definition.featured === true,
      family: definition.family || "", detail: definition.detail || "" })),
    horizons
  };
}

/** Expose only an already-validated support used by this strategy; this never changes qualification. */
function selectionInvalidation(definition, feature) {
  if (definition.id === "volume_rebound_hold") {
    const detail = feature.volumeReboundHoldDetail;
    return detail?.passed && detail.heldBigYangLow && finite(detail.bigYangLow) && detail.bigYangLow > 0
      ? { price: round(detail.bigYangLow, 2), note: `失效依据：${detail.bigYangDate} 大阳最低价；跌破该价即反弹失败。` }
      : { price: null };
  }
  if (definition.id === "youzi_dragon_pullback") {
    const detail = feature.youziDetail?.dragonPullback;
    return finite(detail?.pullbackLow) && detail.pullbackLow > 0 && detail.pullbackLow >= detail.launchPrice
      ? { price: round(detail.pullbackLow, 2), note: "失效依据：本轮回调低点；再次放量跌破该价时龙回头逻辑失效。" }
      : { price: null };
  }
  // 底部趋势：以底部首板最低价为界。已经跌破的不给失效价，但写明（实测这类样本 20 日超额不低于守住的，胜率较低，保留选出）。
  if (definition.family === "bottom_trend") {
    if (feature.bottomHeldLow === true && finite(feature.bottomBoardLow) && feature.bottomBoardLow > 0) {
      return { price: round(Number(feature.bottomBoardLow) * 0.995, 2), note: `失效依据：底部首板（${feature.bottomBoardDate || "--"}）最低价×0.995。` };
    }
    return feature.bottomHeldLow === false && finite(feature.bottomBoardLow)
      ? { price: null, note: `已跌破底部首板（${feature.bottomBoardDate || "--"}）最低价 ${round(Number(feature.bottomBoardLow), 2)}：胜率较守住的低，仓位从轻，无明确失效价。` }
      : { price: null };
  }
  // Other youzi rules and arbitrary custom conditions have no proven numeric exit boundary.
  if (definition.custom || definition.family === "youzi") return { price: null };
  return feature.heldSupport === true && finite(feature.eventLow) && feature.eventLow > 0
    ? { price: round(Number(feature.eventLow) * 0.995, 2), note: "失效依据：涨停日最低价×0.995（原有涨停日支撑边界）。" }
    : { price: null };
}

/**
 * 「今日操作」：只用一条经过全A日线实测、前后两段都赚钱的规则，给出明天能不能做、做哪几只。
 * 规则（与实测口径完全一致）：
 *   1) 只在「全市场等权指数近 5 个交易日上涨」时出手，否则空仓；
 *   2) 只做「深跌底部首板」：今天出现首个涨停、收盘仍低于 60 日线 15% 以上；
 *   3) 明天开盘买，高开超过 3% 不追（一字涨停买不到）；
 *   4) 同时最多 5 只，每只 1/5 仓位，按离 60 日线越远越优先；
 *   5) 拿满 5 个交易日收盘卖出；收盘跌破首板最低价 3% 时次日开盘提前卖。
 * 2025-08~2026-11 全A回放：58 笔，胜率 53%，平均每笔 +2.7%，最大回撤约 -22%；前后两段平均都约 +2.7%。
 */
const DAILY_PLAN_RULE = Object.freeze({
  strategyId: "bottom_deep_first_board", marketLookback: 5, gapMax: 3, maxPositions: 5, holdDays: 5, stopBuffer: 3,
  evidence: { trades: 58, winRate: 53, averageReturn: 2.7, maxDrawdown: -21.8, window: "2025-08 至 2026-11" }
});

function findBarIndexOnDate(rows, asOfDate) {
  if (!Array.isArray(rows) || !rows.length) return -1;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const d = String(rows[i]?.date || "").slice(0, 10);
    if (d === asOfDate) return i;
    if (d && d < asOfDate) return -1;
  }
  return -1;
}

function hasVerifiedBasisDiscontinuity(rows, fromIdx, toIdx, code) {
  for (let i = Math.max(1, fromIdx); i <= Math.min(rows.length - 1, toIdx); i += 1) {
    const issue = priceBasisIssueAt(rows, i, code, rows[i]?.name || "");
    if (issue && issue.source !== "unexplained_price_discontinuity") return true;
  }
  return false;
}

function collectDailyPlanMarketStats(historiesByCode, asOfDate, lookback) {
  let sum = 0;
  let sample = 0;
  for (const [code, rows] of Object.entries(historiesByCode || {})) {
    const idx = findBarIndexOnDate(rows, asOfDate);
    if (idx < lookback) continue;
    if (hasVerifiedBasisDiscontinuity(rows, idx - lookback + 1, idx, code)) continue;
    const base = rows[idx - lookback];
    const last = rows[idx];
    const a = Number(base?.close), b = Number(last?.close);
    if (!(a > 0 && b > 0 && Number.isFinite(a) && Number.isFinite(b))) continue;
    const pct = (b / a - 1) * 100;
    if (pct > -95 && pct < 300) {
      sum += pct;
      sample += 1;
    }
  }
  return { sum, sample };
}

function marketTrendFromStats(stats) {
  if (!stats || !(stats.sample >= 500)) return null;
  const mean = stats.sum / stats.sample;
  return { changePercent: round(mean, 2), sample: stats.sample, rising: mean > 0 };
}

function equalWeightMarketTrend(historiesByCode, asOfDate, lookback) {
  // 全市场等权均值：每只股票截至 asOfDate 的最近 lookback 个交易日涨跌幅，剔除除权未复权跳变与异常跳变并要求覆盖足够多的股票。
  return marketTrendFromStats(collectDailyPlanMarketStats(historiesByCode, asOfDate, lookback));
}

function collectDailyPlanCandidateMetrics(strategies, historiesByCode, asOfDate) {
  const rule = DAILY_PLAN_RULE;
  const group = (strategies || []).find(item => item.id === rule.strategyId);
  const metricsByCode = {};
  for (const stock of group?.stocks || []) {
    const code = String(stock?.code || "");
    if (!/^\d{6}$/.test(code) || metricsByCode[code]) continue;
    if (String(stock.signalDate || stock.limitDate || "") !== asOfDate) continue;
    const rows = historiesByCode?.[code] || [];
    const idx = findBarIndexOnDate(rows, asOfDate);
    if (idx < 0) continue;
    const last = rows[idx] || {};
    const close = Number(last.close);
    const low = Number(last.low);
    if (!(Number.isFinite(close) && close > 0 && Number.isFinite(low) && low > 0)) continue;
    const hasSplitInWindow = hasVerifiedBasisDiscontinuity(rows, Math.max(1, idx - 59), idx, code);
    const closes = !hasSplitInWindow
      ? rows.slice(Math.max(0, idx - 59), idx + 1).map(row => Number(row.close)).filter(value => Number.isFinite(value) && value > 0)
      : [];
    const ma60 = closes.length >= 60 ? closes.reduce((sum, value) => sum + value, 0) / closes.length : null;
    metricsByCode[code] = {
      close,
      low,
      ma60Gap: ma60 && close > 0 ? (close / ma60 - 1) * 100 : null
    };
  }
  return metricsByCode;
}

function buildDailyPlanFromAggregates(strategies, marketStats, candidateMetricsByCode, asOfDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(asOfDate || ""))) return null;
  const rule = DAILY_PLAN_RULE;
  const market = marketTrendFromStats(marketStats);
  const group = (strategies || []).find(item => item.id === rule.strategyId);
  const seenCodes = new Set();
  const fresh = (group?.stocks || []).filter(stock => {
    const code = String(stock?.code || "");
    if (!/^\d{6}$/.test(code) || seenCodes.has(code)) return false;
    if (String(stock.signalDate || stock.limitDate || "") !== asOfDate) return false;
    seenCodes.add(code);
    return true;
  });
  const ranked = fresh.map(stock => {
    const metric = candidateMetricsByCode?.[stock.code];
    if (!metric) return { stock, close: 0, low: 0, ma60Gap: null };
    return { stock, close: Number(metric.close), low: Number(metric.low), ma60Gap: metric.ma60Gap ?? null };
  }).filter(item => Number.isFinite(item.close) && item.close > 0 && Number.isFinite(item.low) && item.low > 0)
    .sort((a, b) => (a.ma60Gap ?? 0) - (b.ma60Gap ?? 0));
  const picks = ranked.slice(0, rule.maxPositions).map(item => ({
    code: item.stock.code, name: item.stock.name, secid: item.stock.secid, industry: item.stock.industry,
    close: round(item.close, 2),
    maxBuyPrice: round(item.close * (1 + rule.gapMax / 100), 2),
    stopPrice: round(item.low * (1 - rule.stopBuffer / 100), 2),
    ma60GapPercent: item.ma60Gap === null ? null : round(item.ma60Gap, 1),
    positionPercent: round(100 / rule.maxPositions, 0)
  }));
  const canTrade = Boolean(market?.rising) && picks.length > 0;
  const reason = !market
    ? "全市场日线不足，无法判断大盘方向，今天不出手"
    : !market.rising
      ? `大盘近 ${rule.marketLookback} 日${market.changePercent < 0 ? "下跌" : "未上涨"}（全市场平均 ${market.changePercent}%），按规则空仓等待`
      : !picks.length
        ? "大盘向上，但今天没有符合条件的深跌底部首板，空仓等待"
        : `大盘近 ${rule.marketLookback} 日上涨（全市场平均 +${market.changePercent}%），今天有 ${picks.length} 只符合条件`;
  return {
    asOfDate, canTrade, reason, market, picks: canTrade ? picks : [], watch: canTrade ? [] : picks,
    rule: {
      name: "深跌底部首板 · 持有5天",
      steps: [
        `只在大盘近 ${rule.marketLookback} 日上涨时做，否则空仓`,
        `明天开盘买入，高开超过 ${rule.gapMax}% 不追`,
        `最多 ${rule.maxPositions} 只，每只 ${round(100 / rule.maxPositions, 0)}% 仓位`,
        `拿满 ${rule.holdDays} 个交易日收盘卖出；收盘跌破止损价则次日开盘先卖`
      ],
      holdDays: rule.holdDays, maxPositions: rule.maxPositions, gapMax: rule.gapMax
    },
    evidence: rule.evidence
  };
}

function buildDailyPlan(strategies, historiesByCode, asOfDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(asOfDate || ""))) return null;
  const marketStats = collectDailyPlanMarketStats(historiesByCode, asOfDate, DAILY_PLAN_RULE.marketLookback);
  const candidateMetrics = collectDailyPlanCandidateMetrics(strategies, historiesByCode, asOfDate);
  return buildDailyPlanFromAggregates(strategies, marketStats, candidateMetrics, asOfDate);
}

/** Run the current rule snapshot; optionally attach a historical reference that never gates picks. */
function buildStrategySelectionReport(candidates = [], historiesByCode = {}, benchmarkHistory = [], rawOptions = {}) {
  const context = selectionRules.selectionContext(rawOptions, benchmarkHistory);
  const benchmark = normalizeHistory(context.benchmark);
  const requestedIds = new Set(Array.isArray(rawOptions.strategyIds) ? rawOptions.strategyIds.map(String) : []);
  // 默认（策略选股页）只跑在用策略；明确按 id 指定时（研究、回测联动）也可以跑已下线的策略。
  const builtIns = rawOptions.includeBuiltIn === false ? [] : requestedIds.size
    ? ALL_STRATEGY_DEFINITIONS.filter(definition => requestedIds.has(definition.id)) : STRATEGY_DEFINITIONS;
  const custom = compileCustomDefinitions(rawOptions.customStrategies, rawOptions.universe || "limit_pool");
  const definitions = [...builtIns, ...custom.definitions];
  const strategies = definitions.map(({ matches: _matches, reasons: _reasons, componentEvidence: _evidence, evaluate: _evaluate, ...definition }) => ({ ...definition, stocks: [] }));
  const byCode = new Map();
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    const identity = candidateIdentity(candidate);
    if (identity.code) byCode.set(identity.code, { candidate, identity });
  }
  const dataQuality = { requested: byCode.size, processed: 0, invalid: 0, stale: 0, missing: 0, excluded: 0,
    benchmarkReady: context.benchmarkReady, benchmarkReason: context.benchmarkReason,
    calendarState: context.calendarReady ? "ready" : "unknown", requiredBars: context.requiredBars, reasons: {} };
  const countIssue = reason => { dataQuality.reasons[reason] = (dataQuality.reasons[reason] || 0) + 1; };
  for (const { candidate, identity } of byCode.values()) {
    if (isRiskSecurityName(identity.name) || [candidate?.isST, candidate?.st, candidate?.security?.isST, candidate?.quote?.isST].some(value => value === true)) {
      dataQuality.excluded++; countIssue("risk_security"); continue;
    }
    // A supplied listing date inside the required window proves ineligibility.
    // A short history alone cannot distinguish a new listing from recoverable missing data.
    if (context.calendarReady && context.stockDates.indexOf(candidate?.listingDate) > 0) {
      dataQuality.excluded++; countIssue("insufficient_listing_sessions"); continue;
    }
    const prepared = selectionRules.prepareStock(historyForCode(historiesByCode, identity.code), context);
    if (prepared.state !== "ready") {
      dataQuality[prepared.state]++; countIssue(prepared.reason); continue;
    }
    const history = normalizeHistory(prepared.rows);
    if (history.at(-1)?.isST === true) { dataQuality.excluded++; countIssue("risk_security"); continue; }
    // Combination indicators need their causal timeline; base features need only the latest snapshot.
    const combinationTimeline = priceSafeCombinationTimeline(history, identity.code, identity.name, benchmark, null, {
      targetIndex: history.length - 1
    });
    const baseFeature = featureSnapshot(history, history.length - 1, identity.code, identity.name, null, combinationTimeline);
    if (!baseFeature) { dataQuality.invalid++; countIssue("unresolved_price_basis"); continue; }
    dataQuality.processed++;
    const feature = baseFeature;
    // 外部明确否决的候选整体排除；日线风险否决（跌破涨停日低点、量能异常）交给各策略自己判断：
    // 绝大多数策略的条件里本来就要求它，龙回头、下跌后放量大阳等自带承接规则的策略不要求。
    if (candidate?.riskVeto === false) {
      dataQuality.excluded++; countIssue("risk_veto"); continue;
    }
    if (feature.riskVeto === false) countIssue("risk_veto_flagged");
    const executionNotes = selectionExecutionNotes(history, feature, identity);
    definitions.forEach((definition, index) => {
      const evaluation = definition.custom ? definition.evaluate(feature) : null;
      if (evaluation ? !evaluation.passed : !definition.matches(feature)) return;
      // A historical limit-pool quote must not replace the latest daily bar.
      const stock = stockSignal(definition, {}, identity, feature, history.length);
      const invalidation = selectionInvalidation(definition, feature);
      strategies[index].stocks.push({
        code: stock.code, name: stock.name, industry: stock.industry,
        secid: String(candidate?.secid || `${stock.code.startsWith("6") ? "1" : "0"}.${stock.code}`),
        latest: stock.latest, changePct: feature.currentReturn,
        turnover: numberOrNull(history.at(-1)?.turnover),
        amount: numberOrNull(history.at(-1)?.amount),
        limitDate: feature.eventDate || "", signalDate: stock.signalDate,
        daysSinceLimit: Number.isInteger(feature.daysSinceLimit) ? feature.daysSinceLimit : null,
        invalidationPrice: invalidation.price,
        consecutiveBoards: Number.isInteger(feature.consecutiveBoards) ? feature.consecutiveBoards : null,
        signalStrength: stock.signalStrength,
        overheatCount: Number.isInteger(feature.overheatCount) ? feature.overheatCount : null,
        reasons: stock.reasons.slice(0, 3),
        executionNotes: invalidation.note ? [...executionNotes, invalidation.note] : executionNotes,
        ...(evaluation ? { matchRate: evaluation.matchRate, needsConfirmation: evaluation.needsConfirmation, pendingConditions: evaluation.pending } : {})
      });
    });
  }
  for (const strategy of strategies) {
    // Custom strategies rank by how many of the user's own conditions hold first.
    strategy.stocks.sort((left, right) => (right.matchRate ?? 0) - (left.matchRate ?? 0) || right.signalStrength - left.signalStrength || cmpAscii(left.code, right.code));
  }
  strategies.push(...custom.errors);
  let historicalReview = null;
  if (rawOptions.historicalReview && typeof rawOptions.historicalReview === "object") {
    try {
      historicalReview = buildSelectionHistoricalReview(definitions, [...byCode.values()].map(item => item.candidate), historiesByCode, benchmarkHistory, rawOptions.historicalReview);
    } catch (error) {
      historicalReview = { error: error instanceof Error ? error.message : String(error) };
    }
    if (historicalReview?.strategies) {
      for (const strategy of strategies) {
        if (strategy.error) continue;
        strategy.history = historicalReview.strategies[strategy.id] || null;
        if (strategy.history && strategy.hasExternal) strategy.history.pendingAssumed = true;
      }
    }
  }
  const dailyPlanMarketStats = /^\d{4}-\d{2}-\d{2}$/.test(String(context.asOfDate || ""))
    ? collectDailyPlanMarketStats(historiesByCode, context.asOfDate, DAILY_PLAN_RULE.marketLookback)
    : null;
  const dailyPlanCandidateMetrics = /^\d{4}-\d{2}-\d{2}$/.test(String(context.asOfDate || ""))
    ? collectDailyPlanCandidateMetrics(strategies, historiesByCode, context.asOfDate)
    : null;
  const dailyPlan = dailyPlanMarketStats
    ? buildDailyPlanFromAggregates(strategies, dailyPlanMarketStats, dailyPlanCandidateMetrics, context.asOfDate)
    : null;
  return {
    mode: "selection", generatedAt: rawOptions.generatedAt || new Date().toISOString(),
    asOfDate: context.asOfDate, dataQuality,
    qualifiedCount: new Set(strategies.flatMap(group => group.stocks.map(stock => stock.code))).size,
    strategies,
    ...(dailyPlan ? { dailyPlan, dailyPlanChunk: { asOfDate: context.asOfDate, marketStats: dailyPlanMarketStats, candidateMetrics: dailyPlanCandidateMetrics } } : {}),
    ...(historicalReview ? { historicalReview: { ...historicalReview, strategies: undefined } } : {})
  };
}

/** Practical next-session cautions for a current pick; descriptive only, never a filter. */
function selectionExecutionNotes(history, feature, identity) {
  const notes = [];
  const latest = history.at(-1), previous = history.at(-2);
  if (feature.isCurrentLimit === true) {
    const onePrice = latest && previous && isOnePriceLimitUpEntry(Number(previous.close), latest, identity.code, identity.name);
    notes.push(onePrice ? "今日一字涨停：次日大概率高开或继续一字，难以按计划买入" : `今日涨停：${fieldRules.ENTRY_GAP_TEXT}`);
  }
  if (Array.isArray(feature.overheatFlags) && feature.overheatFlags.length) notes.push(`过热指标：${feature.overheatFlags.join("、")}`);
  if (Number.isInteger(feature.consecutiveBoards) && feature.consecutiveBoards >= 3 && feature.daysSinceLimit !== null && feature.daysSinceLimit <= 3) {
    notes.push(`近期${feature.consecutiveBoards}连板，高位分歧风险大`);
  }
  const amount = numberOrNull(latest?.amount);
  if (amount !== null && amount < 1e8) notes.push("当日成交额不足1亿元，注意冲击成本与流动性");
  if (finite(feature.maxDrawdownSinceLimit) && feature.maxDrawdownSinceLimit < -10) notes.push("涨停后最大回撤超过10%");
  return notes;
}

/**
 * Build a deterministic strategy signal and validation report from caller-provided
 * candidate snapshots and OHLCV histories. This function performs no I/O.
 */
function buildStrategySignalReport(
  candidates = [],
  historiesByCode = {},
  benchmarkHistory = [],
  rawOptions = {}
) {
  const options = resolvedOptions(rawOptions);
  const candidateRows = Array.isArray(candidates) ? candidates : [];
  const candidateByCode = new Map();
  for (const candidate of candidateRows) {
    const identity = candidateIdentity(candidate);
    if (identity.code) candidateByCode.set(identity.code, { candidate, identity });
  }
  const benchmark = normalizeHistory(benchmarkHistory);
  const benchmarkByDate = new Map(benchmark.map((row) => [row.date, row]));
  const regimeState = marketRegimeState(benchmark);
  const requestedCurrentCodes = Array.isArray(rawOptions?.currentCandidateCodes)
    ? new Set(rawOptions.currentCandidateCodes.map(String))
    : null;
  const replayHistories = new Map();
  const historicalDataQuality = replayQuality();
  for (const [rawCode, rawHistory] of historyEntries(historiesByCode)) {
    const fallbackIdentity = candidateIdentity(undefined, rawCode);
    const identity =
      candidateByCode.get(fallbackIdentity.code)?.identity || fallbackIdentity;
    const history = normalizeHistory(rawHistory, historicalDataQuality);
    if (identity.code && history.length) replayHistories.set(identity.code, history);
  }
  const marketDateSet = new Set(benchmark.map((row) => row.date));
  if (Array.isArray(rawOptions?.marketDates)) {
    for (const rawDate of rawOptions.marketDates) {
      const normalized = normalizeDate(rawDate);
      if (normalized) marketDateSet.add(normalized);
    }
  }
  for (const history of replayHistories.values()) {
    for (const row of history) {
      if (row?.date) marketDateSet.add(row.date);
    }
  }
  const observedMarketDates = [...marketDateSet].sort();
  const nextMarketDateByDate = new Map(
    observedMarketDates.slice(0, -1).map((date, idx) => [date, observedMarketDates[idx + 1]])
  );
  const requireNextMarketDay = observedMarketDates.length > 0;

  const replayByStrategyId = new Map(
    ALL_STRATEGY_DEFINITIONS.map((definition) => [
      definition.id,
      {
        allSamples: [],
        untradeableCount: 0,
        untradeableReasons: {
          nextDayOnePriceLimitUp: 0,
          suspendedOrNoLiquidity: 0,
          invalidPrice: 0,
          missingNextMarketDay: 0
        }
      }
    ])
  );
  const latestFeatureByCode = new Map();

  // Stock-first execution keeps only one feature timeline in memory at a time.
  // Every definition then consumes the exact same precomputed
  // daily evidence instead of independently rescanning the same OHLCV history.
  for (const [code, history] of replayHistories.entries()) {
    const candidateRecord = candidateByCode.get(code);
    const name = candidateRecord?.identity?.name || code;
    const featureTimeline = buildFeatureTimeline(history, code, name, benchmark);
    latestFeatureByCode.set(code, featureTimeline.at(-1) || null);
    for (const definition of ALL_STRATEGY_DEFINITIONS) {
      const replay = replayStrategy(
        definition,
        code,
        name,
        history,
        benchmarkByDate,
        options,
        { featureTimeline, requireNextMarketDay, nextMarketDateByDate }
      );
      const accumulator = replayByStrategyId.get(definition.id);
      accumulator.allSamples.push(...replay.samples);
      accumulator.untradeableCount += replay.untradeableCount;
      accumulator.untradeableReasons.nextDayOnePriceLimitUp +=
        Number(replay.untradeableReasons?.nextDayOnePriceLimitUp) || 0;
      accumulator.untradeableReasons.suspendedOrNoLiquidity +=
        Number(replay.untradeableReasons?.suspendedOrNoLiquidity) || 0;
      accumulator.untradeableReasons.invalidPrice +=
        Number(replay.untradeableReasons?.invalidPrice) || 0;
      accumulator.untradeableReasons.missingNextMarketDay +=
        Number(replay.untradeableReasons?.missingNextMarketDay) || 0;
    }
  }

  const preparedCurrentStocks = [];
  for (const { candidate, identity } of candidateByCode.values()) {
    if (isRiskSecurityName(identity.name)) continue;
    if (requestedCurrentCodes && !requestedCurrentCodes.has(identity.code)) continue;
    const history =
      replayHistories.get(identity.code) ||
      normalizeHistory(historyForCode(historiesByCode, identity.code));
    if (history.length < options.minCurrentHistoryBars) continue;
    const baseFeature = replayHistories.has(identity.code)
      ? latestFeatureByCode.get(identity.code) || null
      : history.length
        ? featureSnapshot(history, history.length - 1, identity.code, identity.name)
        : null;
    if (!baseFeature) continue;
    const feature = enhanceCurrentFeature(
      baseFeature,
      candidate,
      identity.code,
      identity.name
    );
    if (feature.riskVeto === false) continue;
    const isFlaggedSt = [candidate?.isST, candidate?.st, candidate?.security?.isST, candidate?.quote?.isST].some((value) => value === true);
    preparedCurrentStocks.push({ candidate, identity, feature, historyLength: history.length, isFlaggedSt });
  }

  const strategies = ALL_STRATEGY_DEFINITIONS.map((definition) => {
    const accumulator = replayByStrategyId.get(definition.id);
    const allSamples = accumulator.allSamples;
    const untradeableCount = accumulator.untradeableCount;
    const untradeableReasons = accumulator.untradeableReasons;
    const rawValidation = buildValidation(
      allSamples,
      untradeableCount,
      untradeableReasons,
      options
    );
    const regimeEvidence = buildRegimeEvidence(allSamples, regimeState, options);
    const validation = {
      ...rawValidation,
      regimes: regimeEvidence.regimes,
      currentRegimeFit: regimeEvidence.currentFit,
      validationVersion: "robust-v2"
    };
    const stocks = [];
    const requiresTechnicalEligibility = Boolean(definition.technicalId) || definition.id === "relative_strength_pullback";
    for (let sIdx = 0; sIdx < preparedCurrentStocks.length; sIdx += 1) {
      const entry = preparedCurrentStocks[sIdx];
      if (requiresTechnicalEligibility && entry.isFlaggedSt) continue;
      if (!definition.matches(entry.feature)) continue;
      stocks.push(
        stockSignal(definition, entry.candidate, entry.identity, entry.feature, entry.historyLength)
      );
    }
    stocks.sort(
      (left, right) =>
        right.signalStrength - left.signalStrength ||
        left.code.localeCompare(right.code)
    );
    return {
      id: definition.id,
      type: definition.type || "base",
      name: definition.name,
      ...(definition.version ? { version: definition.version, parameters: { ...definition.parameters },
        sources: definition.sources.map(item => ({ ...item })), adaptationNote: definition.adaptationNote,
        componentNames: [...definition.componentNames] } : {}),
      detail: definition.detail,
      conditions: [...definition.conditions],
      risk: definition.risk,
      components: Array.isArray(definition.components)
        ? [...definition.components]
        : [],
      voteRule: definition.voteRule || "",
      validation,
      _samples: allSamples,
      stocks: stocks.map((stock, index) => ({
        ...stock,
        rank: index + 1,
        validationPassed: validation.accepted
      }))
    };
  });

  const optimizedPortfolio = buildOptimizedPortfolio(
    strategies.map((strategy) => ({
      id: strategy.id,
      name: strategy.name,
      type: strategy.type,
      samples: strategy._samples,
      untradeableCount: strategy.validation.untradeableCount,
      untradeableReasons: strategy.validation.untradeableReasons,
      stocks: strategy.stocks
    })),
    regimeState,
    options
  );
  const publicStrategies = strategies.map(({ _samples, ...strategy }) => strategy);

  return {
    generatedAt: derivedGeneratedAt(
      candidateRows,
      historiesByCode,
      benchmarkHistory,
      rawOptions
    ),
    source: "provided_ohlcv_replay",
    currentRegime: regimeState.current,
    sourceNote: "仅使用调用方提供的候选快照、个股OHLCV与基准OHLCV；未联网且未补造行情。",
    methodology: {
      signalTiming: "每个历史信号只使用信号日及以前的数据",
      entry: "次一交易日开盘价",
      exit: `入场后第${options.horizonDays}个交易日收盘价`,
      costs: `双边合计 ${options.roundTripCostBps} bps`,
      maxDrawdown: "同一信号日股票先等权聚合，按持有期分摊仓位后顺序复利估算回撤；真实账户以组合盯市曲线为准",
      split: `前 ${(1 - options.outOfSampleRatio) * 100}% 训练 / 后 ${options.outOfSampleRatio * 100}% 样本外`,
      splitGuard: "同一信号日的全部股票只会落在训练集或样本外之一，禁止跨集合泄漏",
      walkForward: "按独立信号日执行扩展训练窗 + 不重叠连续样本外窗口",
      multipleTesting: validationHurdles(options).method,
      stability: "至少三个时间分段，要求三分之二以上分段为正且单股样本占比不超过35%"
    },
    optimizedPortfolio,
    historicalDataQuality, universe: { pointInTime: false, survivorBias: true },
    coverage: {
      candidateCount: candidateRows.length,
      currentCandidateCount: requestedCurrentCodes
        ? requestedCurrentCodes.size
        : candidateRows.length,
      historiesProvided: historyEntries(historiesByCode).length,
      historiesUsed: replayHistories.size,
      benchmarkBars: benchmark.length
    },
    strategies: publicStrategies
  };
}

function benchmarkReplayContext(rawBenchmarkHistory) {
  const benchmark = normalizeHistory(rawBenchmarkHistory);
  return {
    benchmark,
    benchmarkByDate: new Map(benchmark.map(row => [row.date, row])),
    nextMarketDateByDate: new Map(benchmark.map((row, index) => [row.date, benchmark[index + 1]?.date || ""])),
    regimeState: marketRegimeState(benchmark)
  };
}

function stockReplayContext(security, rawHistory, benchmarkContext) {
  const historicalDataQuality = replayQuality();
  const history = normalizeHistory(rawHistory, historicalDataQuality);
  const code = String(security?.code || "").match(/\d{6}/)?.[0] || "";
  const securityName = String(security?.name || security?.quote?.name || code);
  return { ...benchmarkContext, history, historicalDataQuality, featureTimeline: buildFeatureTimeline(history, code, securityName, benchmarkContext.benchmark) };
}

function buildSelectedStrategyReplayBundle(strategyIds, security, history, benchmarkHistory, options = {}) {
  const context = stockReplayContext(security, history, benchmarkReplayContext(benchmarkHistory));
  const replay = buildSelectedStrategyReplay(strategyIds, security, history, benchmarkHistory, options, context);
  const replaysById = {};
  if (strategyIds.length > 1) for (const id of strategyIds) {
    replaysById[id] = buildSelectedStrategyReplay([id], security, history, benchmarkHistory, {
      ...options, strategyId: id, strategyName: String(STRATEGY_DEFINITION_BY_ID.get(id)?.name || id), minimumVotes: 1
    }, context);
  }
  return { replay, replaysById };
}

/**
 * Replay one selected signal strategy (or a low-correlation strategy vote)
 * against a single stock history. Unlike the legacy analysis-factor replay,
 * this uses the exact same versioned definitions as the strategy-signal page.
 */
function buildSelectedStrategyReplay(
  rawStrategyIds = [],
  security = {},
  rawHistory = [],
  rawBenchmarkHistory = [],
  rawOptions = {},
  preparedContext = null
) {
  const requestedIds = Array.isArray(rawStrategyIds)
    ? rawStrategyIds
    : [rawStrategyIds];
  const strategyIds = [...new Set(
    requestedIds.map((item) => String(item || "").trim()).filter(Boolean)
  )];
  const definitions = strategyIds
    .map((id) => STRATEGY_DEFINITION_BY_ID.get(id))
    .filter(Boolean);
  const unknownIds = strategyIds.filter(
    (id) => !STRATEGY_DEFINITION_BY_ID.has(id)
  );
  if (unknownIds.length) {
    throw new Error(`未知策略：${unknownIds.join("、")}`);
  }
  if (!definitions.length) {
    throw new Error("未选择可回放的策略信号");
  }

  const code = String(security?.code || "").match(/\d{6}/)?.[0] || "";
  const name = String(security?.name || code || "").trim() || code;
  if (!code) throw new Error("缺少可回放的股票代码");
  const context = preparedContext || stockReplayContext(security, rawHistory, benchmarkReplayContext(rawBenchmarkHistory));
  const { history, benchmark, benchmarkByDate, nextMarketDateByDate, regimeState, featureTimeline } = context;
  const options = resolvedOptions({ maxSingleStockShare: 1, ...rawOptions });
  const minimumVotes = Math.round(
    clamp(
      numberOrNull(rawOptions.minimumVotes, definitions.length > 1 ? 2 : 1),
      1,
      definitions.length
    )
  );
  const definition = definitions.length === 1
    ? definitions[0]
    : {
        id: String(rawOptions.strategyId || "optimized_strategy_vote"),
        type: "optimized",
        name: String(rawOptions.strategyName || "稳健优选组合"),
        detail: `${definitions.length}套已选策略中至少${minimumVotes}票同日共振`,
        conditions: definitions.map((item) => item.name),
        risk: "组合投票降低单一规则偶然性，但不消除行情切换与样本不足风险。",
        components: definitions.map((item) => item.id),
        voteRule: `至少 ${minimumVotes}/${definitions.length} 套策略在同一交易日命中`,
        matches: (feature) =>
          feature?.riskVeto !== false &&
          definitions.filter((item) => item.matches(feature) === true).length >= minimumVotes,
        reasons: () => []
      };
  const replay = replayStrategy(
    definition,
    code,
    name,
    history,
    benchmarkByDate,
    options,
    {
      requireNextMarketDay: true,
      nextMarketDateByDate,
      featureTimeline
    }
  );
  const validation = buildValidation(
    replay.samples,
    replay.untradeableCount,
    replay.untradeableReasons,
    options
  );
  const regimeEvidence = buildRegimeEvidence(
    replay.samples,
    regimeState,
    options
  );

  return {
    id: definition.id,
    type: definition.type || "base",
    name: definition.name,
    ...(definition.version ? { version: definition.version, parameters: { ...definition.parameters },
      sources: definition.sources.map(item => ({ ...item })), adaptationNote: definition.adaptationNote } : {}),
    detail: definition.detail,
    components: Array.isArray(definition.components)
      ? [...definition.components]
      : definitions.map((item) => item.id),
    componentNames: definition.componentNames?.length ? [...definition.componentNames] : definitions.map((item) => item.name),
    voteRule: definition.voteRule || "单策略逐日命中",
    validation: {
      ...validation,
      regimes: regimeEvidence.regimes,
      currentRegimeFit: regimeEvidence.currentFit,
      validationVersion: "robust-v2-single-stock"
    },
    currentRegime: regimeState.current,
    historicalDataQuality: context.historicalDataQuality,
    universe: { pointInTime: false, survivorBias: true },
    historyBars: history.length,
    benchmarkBars: benchmark.length,
    matchedSignalCount: replay.matchedSignalCount,
    pendingCount: replay.pendingCount,
    untradeableCount: replay.untradeableCount,
    untradeableReasons: { ...replay.untradeableReasons },
    samples: replay.samples.map((sample) => ({ ...sample })),
    rejectedSignals: replay.rejectedSignals.map((signal) => ({ ...signal })),
    pendingSignals: replay.pendingSignals.map((signal) => ({ ...signal }))
  };
}

/**
 * Replay the same selected strategy definition across multiple securities and
 * return one combined validation/sample contract for the shared-account
 * portfolio simulator. No current candidate fields or network data are used.
 */
function buildSelectedStrategyPortfolioReplay(
  rawStrategyIds = [],
  securities = [],
  historiesByCode = {},
  benchmarkHistory = [],
  rawOptions = {}
) {
  if (!Array.isArray(securities) || !securities.length) {
    throw new TypeError("securities 必须包含至少一只股票");
  }
  const securityByCode = new Map();
  for (const raw of securities) {
    const security = typeof raw === "string" ? { code: raw } : (raw || {});
    const code = String(security.code || "").match(/\d{6}/)?.[0] || "";
    if (!code) throw new TypeError("securities 中存在无效股票代码");
    if (!securityByCode.has(code)) {
      securityByCode.set(code, {
        ...security,
        code,
        name: String(security.name || code)
      });
    }
  }
  const benchmarkContext = benchmarkReplayContext(benchmarkHistory);
  const { benchmark, nextMarketDateByDate: nextBenchmarkDate, regimeState } = benchmarkContext;
  const benchmarkDates = benchmark.map(row => row.date);
  const options = resolvedOptions(rawOptions);
  const perSecurity = [];
  const samples = [];
  let untradeableCount = 0;
  const untradeableReasons = {
    nextDayOnePriceLimitUp: 0,
    suspendedOrNoLiquidity: 0,
    invalidPrice: 0,
    missingNextMarketDay: 0
  };
  const rejections = [];
  const pendingSignals = [];
  let portfolioIdentity = null;
  for (const security of [...securityByCode.values()].sort((left, right) =>
    left.code.localeCompare(right.code)
  )) {
    const rawHistory = historyForCode(historiesByCode, security.code);
    if (!Array.isArray(rawHistory) || !rawHistory.length) {
      throw new TypeError(`股票 ${security.code} 缺少策略回放历史`);
    }
    const replay = buildSelectedStrategyReplay(
      rawStrategyIds,
      security,
      rawHistory,
      benchmark,
      rawOptions,
      stockReplayContext(security, rawHistory, benchmarkContext)
    );
    portfolioIdentity ||= replay;
    const perSecurityRejections = replay.rejectedSignals.map((signal) => ({
      ...signal,
      status: "rejected"
    }));
    const perSecurityPending = replay.pendingSignals.map((signal) => ({
      ...signal,
      status: "pending"
    }));
    rejections.push(...perSecurityRejections);
    pendingSignals.push(...perSecurityPending);
    let missingNextMarketDayCount = 0;
    const tradableSamples = replay.samples.filter((sample) => {
      if (!benchmarkDates.length) return true;
      const expectedEntryDate = nextBenchmarkDate.get(sample.signalDate) || "";
      if (sample.entryDate === expectedEntryDate) return true;
      const rejection = {
        sampleId: sample.sampleId,
        code: security.code,
        name: security.name,
        strategyId: sample.strategyId,
        strategyIds: [...(sample.strategyIds || [sample.strategyId])],
        signalDate: sample.signalDate,
        entryDate: sample.entryDate,
        exitDate: sample.exitDate,
        expectedEntryDate,
        status: "rejected",
        reason: "missingNextMarketDay",
        reasonText: "信号后的下一市场交易日缺少可成交K线，按停牌或缺失行情剔除"
      };
      missingNextMarketDayCount += 1;
      perSecurityRejections.push(rejection);
      rejections.push(rejection);
      return false;
    });
    samples.push(...tradableSamples.map((sample) => ({ ...sample })));
    untradeableCount += Number(replay.untradeableCount || 0);
    untradeableCount += missingNextMarketDayCount;
    untradeableReasons.nextDayOnePriceLimitUp +=
      Number(replay.untradeableReasons?.nextDayOnePriceLimitUp || 0);
    untradeableReasons.suspendedOrNoLiquidity +=
      Number(replay.untradeableReasons?.suspendedOrNoLiquidity || 0);
    untradeableReasons.invalidPrice +=
      Number(replay.untradeableReasons?.invalidPrice || 0);
    const replayMissingNextMarketDayCount = Number(
      replay.untradeableReasons?.missingNextMarketDay || 0
    );
    untradeableReasons.missingNextMarketDay +=
      replayMissingNextMarketDayCount + missingNextMarketDayCount;
    const perSecurityValidation = missingNextMarketDayCount === 0 ? replay.validation : buildValidation(
      tradableSamples,
      Number(replay.untradeableCount || 0) + missingNextMarketDayCount,
      {
        ...replay.untradeableReasons,
        missingNextMarketDay:
          replayMissingNextMarketDayCount + missingNextMarketDayCount
      },
      { ...options, maxSingleStockShare: 1 }
    );
    const perSecurityRegime = buildRegimeEvidence(
      tradableSamples,
      regimeState,
      options
    );
    perSecurity.push({
      code: security.code,
      name: security.name,
      historicalDataQuality: replay.historicalDataQuality,
      historyBars: replay.historyBars,
      sampleCount: tradableSamples.length,
      matchedSignalCount:
        tradableSamples.length + perSecurityRejections.length + perSecurityPending.length,
      rejectedSampleCount: perSecurityRejections.length,
      pendingCount: perSecurityPending.length,
      validation: {
        ...perSecurityValidation,
        regimes: perSecurityRegime.regimes,
        currentRegimeFit: perSecurityRegime.currentFit,
        validationVersion: "robust-v2-multi-stock-security"
      },
      samples: tradableSamples.map((sample) => ({ ...sample })),
      rejections: perSecurityRejections,
      pendingSignals: perSecurityPending
    });
  }
  samples.sort((left, right) =>
    `${left.signalDate}:${left.code}:${left.strategyId}`.localeCompare(
      `${right.signalDate}:${right.code}:${right.strategyId}`
    )
  );
  rejections.sort((left, right) =>
    `${left.signalDate}:${left.code}:${left.strategyId}`.localeCompare(
      `${right.signalDate}:${right.code}:${right.strategyId}`
    )
  );
  pendingSignals.sort((left, right) =>
    `${left.signalDate}:${left.code}:${left.strategyId}`.localeCompare(
      `${right.signalDate}:${right.code}:${right.strategyId}`
    )
  );
  const rawValidation = buildValidation(
    samples,
    untradeableCount,
    untradeableReasons,
    options
  );
  const regimeEvidence = buildRegimeEvidence(samples, regimeState, options);
  return {
    id: portfolioIdentity.id,
    type: "multi_stock_portfolio",
    name: `${portfolioIdentity.name} · 多股票统一组合`,
    ...(portfolioIdentity.version ? { version: portfolioIdentity.version, parameters: { ...portfolioIdentity.parameters },
      sources: portfolioIdentity.sources.map(item => ({ ...item })), adaptationNote: portfolioIdentity.adaptationNote } : {}),
    detail: portfolioIdentity.detail,
    components: [...portfolioIdentity.components],
    componentNames: [...portfolioIdentity.componentNames],
    voteRule: portfolioIdentity.voteRule,
    validation: {
      ...rawValidation,
      regimes: regimeEvidence.regimes,
      currentRegimeFit: regimeEvidence.currentFit,
      validationVersion: "robust-v2-multi-stock"
    },
    currentRegime: regimeState.current,
    benchmarkBars: benchmark.length,
    securityCount: perSecurity.length,
    sampleCount: samples.length,
    matchedSignalCount: samples.length + rejections.length + pendingSignals.length,
    pendingCount: pendingSignals.length,
    untradeableCount,
    untradeableReasons,
    rejections,
    rejectedSignals: rejections,
    pendingSignals,
    samples,
    perSecurity
  };
}

module.exports = {
  stockSignal,
  resolvedOptions,
  derivedGeneratedAt,
  HISTORICAL_REVIEW_DEFAULTS,
  reviewVerdict,
  buildSelectionHistoricalReview,
  LEADERBOARD_HORIZONS,
  buildStrategyLeaderboardChunk,
  selectionInvalidation,
  DAILY_PLAN_RULE,
  equalWeightMarketTrend,
  buildDailyPlanFromAggregates,
  buildDailyPlan,
  selectionExecutionNotes,
  buildStrategySelectionReport,
  buildStrategySignalReport,
  benchmarkReplayContext,
  stockReplayContext,
  buildSelectedStrategyReplayBundle,
  buildSelectedStrategyReplay,
  buildSelectedStrategyPortfolioReplay
};
