"use strict";
// 回测与走步统计引擎（行情检索/报价/日K线通道已提取到 ./market-providers.cjs）。
const thsFreeMarket = require("../ths-free-market.cjs");
const { fuyaoThscode, isIndexSecurity } = require("../fuyao-client.cjs");
const { shanghaiClock, createTradingCalendar } = require("../trend-trading-calendar.cjs");
const { workerScriptPath } = require("../worker-runner.cjs");
const { DEFAULT_OPERATION_TIMEOUTS } = require("../job-lifecycle.cjs");
const { semanticKey } = require("../service-runtime.cjs");
const { roundTripBps, DEFAULT_COSTS } = require("../backtest-costs.cjs");
const { loadNamedConfig } = require("../config-loader.cjs");
const _runtime = require("./runtime.cjs");
const { serviceRuntime, workerRunner } = _runtime;
function trackServiceRequest(...args) { return _runtime.trackServiceRequest(...args); }
function serviceSignal(...args) { return _runtime.serviceSignal(...args); }
function isAStockCode(...args) { return _runtime.isAStockCode(...args); }

const _providers = require("./market-providers.cjs");
const {
  THS_BASE,
  EAST_QUOTE,
  EAST_HISTORY,
  marketSourceHealth,
  fuyaoQuoteSource,
  QUOTE_SOURCE_LABELS,
  trendThsLane,
  dailyBarCalendar
} = _providers;
function eastPriceFromRaw(...args) { return _providers.eastPriceFromRaw(...args); }
function searchableAssetType(...args) { return _providers.searchableAssetType(...args); }
function normalizeSearchSecurity(...args) { return _providers.normalizeSearchSecurity(...args); }
function assetTypeFromExactCode(...args) { return _providers.assetTypeFromExactCode(...args); }
function isRiskStockName(...args) { return _providers.isRiskStockName(...args); }
function searchSecurities(...args) { return _providers.searchSecurities(...args); }
function thsSearchSuggestions(...args) { return _providers.thsSearchSuggestions(...args); }
function tencentSearchSuggestions(...args) { return _providers.tencentSearchSuggestions(...args); }
function resolveBacktestSecurity(...args) { return _providers.resolveBacktestSecurity(...args); }
function missingMonitorQuoteFields(...args) { return _providers.missingMonitorQuoteFields(...args); }
function eastQuote(...args) { return _providers.eastQuote(...args); }
function normalizeTencentQuote(...args) { return _providers.normalizeTencentQuote(...args); }
function rememberIndustry(...args) { return _providers.rememberIndustry(...args); }
function knownIndustry(...args) { return _providers.knownIndustry(...args); }
function chainShouldStop(...args) { return _providers.chainShouldStop(...args); }
function trackedThsFreeQuote(...args) { return _providers.trackedThsFreeQuote(...args); }
function marketQuoteChain(...args) { return _providers.marketQuoteChain(...args); }
function publicQuoteWithFallback(...args) { return _providers.publicQuoteWithFallback(...args); }
function fuyaoQuoteBelongsAfter(...args) { return _providers.fuyaoQuoteBelongsAfter(...args); }
function fuyaoDailyHistory(...args) { return _providers.fuyaoDailyHistory(...args); }
function fuyaoUsable(...args) { return _providers.fuyaoUsable(...args); }
function fuyaoHistoryStep(...args) { return _providers.fuyaoHistoryStep(...args); }
function thsFreeHistory(...args) { return _providers.thsFreeHistory(...args); }
function eastmoneyKlineRow(...args) { return _providers.eastmoneyKlineRow(...args); }
function eastMoneyHistory(...args) { return _providers.eastMoneyHistory(...args); }
function eastHistory(...args) { return _providers.eastHistory(...args); }
function tencentHistory(...args) { return _providers.tencentHistory(...args); }
function sinaKline(...args) { return _providers.sinaKline(...args); }
function historyEndsRecently(...args) { return _providers.historyEndsRecently(...args); }
function validateHistoryRows(...args) { return _providers.validateHistoryRows(...args); }
function eastHistoryCached(...args) { return _providers.eastHistoryCached(...args); }
function withThsToken(...args) { return _providers.withThsToken(...args); }
function extractThsTable(...args) { return _providers.extractThsTable(...args); }
function normalizeThsHistoryTable(...args) { return _providers.normalizeThsHistoryTable(...args); }
function thsHistory(...args) { return _providers.thsHistory(...args); }
function thsHistoryCached(...args) { return _providers.thsHistoryCached(...args); }
function average(...args) { return _providers.average(...args); }
function roundPrice(...args) { return _providers.roundPrice(...args); }
function clamp(...args) { return _providers.clamp(...args); }
function displayDate(...args) { return _providers.displayDate(...args); }
function todayInShanghai(...args) { return _providers.todayInShanghai(...args); }
function finiteOrNull(...args) { return _providers.finiteOrNull(...args); }
function finiteOrDefault(...args) { return _providers.finiteOrDefault(...args); }

// 策略引擎约 150KB，计算已在 worker 里做；主进程只在用到定义表时才加载（启动更快）。
let strategyDefinitionsCache = null;

// 完整策略库（含已下线、标 retired）：回测中心和策略目录用；策略选股本身只跑在用策略（由引擎决定）。
function strategyDefinitions() {
  strategyDefinitionsCache ||= require("../strategy-signal-engine.cjs").ALL_STRATEGY_DEFINITIONS;
  return strategyDefinitionsCache;
}

const PORTFOLIO_BACKTEST_MIN_BARS = 120;

const PORTFOLIO_BACKTEST_MAX_BARS = 120;

const PORTFOLIO_BACKTEST_WARMUP_BARS = 80;

function buildBacktestExecutionReadinessFromMetrics(metrics = {}, options = {}) {
  const safeOptions = options || {};
  const blockers = [];
  const warnings = [];

  const accepted = Boolean(metrics.accepted);
  const replayableSignals = finiteOrNull(metrics.replayableSignals) ?? Number.NaN;
  const projectedNetEdge = finiteOrNull(metrics.projectedNetEdge) ?? Number.NaN;
  const expectancy5 = finiteOrNull(metrics.expectancy5) ?? Number.NaN;
  const winRate5 = finiteOrNull(metrics.winRate5) ?? Number.NaN;
  const worstMdd5 = finiteOrNull(metrics.worstMdd5) ?? Number.NaN;
  const walkForwardAvailable = metrics.walkForwardAvailable === true;
  const oosProjectedNetEdge = finiteOrNull(metrics.oosProjectedNetEdge) ?? Number.NaN;
  const walkForwardPassRate = finiteOrNull(metrics.walkForwardPassRate) ?? Number.NaN;
  const overfitRisk = String(metrics.overfitRisk || "insufficient");
  const minHistorySamples = Math.max(
    8,
    Math.round(Number(safeOptions.minHistorySamples ?? safeOptions.minSamples ?? 12))
  );
  const minProjectedNetEdgePercent = clamp(
    Number(safeOptions.minProjectedNetEdgePercent ?? 0.2),
    -5,
    10,
    0.2
  );
  const minExpectancyPoints = clamp(
    Number(safeOptions.minExpectancyPoints ?? 0.2),
    -5,
    8,
    0.2
  );

  if (!accepted) {
    blockers.push(metrics.passReason || "回测预检未通过");
  }
  if (!Number.isFinite(replayableSignals) || replayableSignals < minHistorySamples) {
    blockers.push(`样本不足：${Number.isFinite(replayableSignals)
      ? replayableSignals.toFixed(0)
      : "--"}/${minHistorySamples}`);
  }
  if (!Number.isFinite(projectedNetEdge) || projectedNetEdge < minProjectedNetEdgePercent) {
    blockers.push(`净收益低于阈值：${Number.isFinite(projectedNetEdge) ? projectedNetEdge.toFixed(2) : "--"}%`);
  }
  if (!Number.isFinite(expectancy5) || expectancy5 < minExpectancyPoints) {
    blockers.push(`盈亏期望偏低：${Number.isFinite(expectancy5) ? expectancy5.toFixed(2) : "--"}`);
  }
  if (Number.isFinite(worstMdd5) && worstMdd5 <= -16) {
    blockers.push(`回撤过深：${worstMdd5.toFixed(2)}%`);
  } else if (Number.isFinite(worstMdd5) && worstMdd5 <= -9) {
    warnings.push(`回撤偏大：${worstMdd5.toFixed(2)}%`);
  }
  if (Number.isFinite(winRate5) && winRate5 < 45) {
    blockers.push(`5日胜率不足：${winRate5.toFixed(1)}%`);
  } else if (Number.isFinite(winRate5) && winRate5 < 52) {
    warnings.push(`5日胜率偏弱：${winRate5.toFixed(1)}%`);
  }

  if (!walkForwardAvailable) {
    blockers.push("缺少可用的滚动样本外验证");
  } else {
    if (!Number.isFinite(oosProjectedNetEdge) || oosProjectedNetEdge < minProjectedNetEdgePercent) {
      blockers.push(`样本外净边际不足：${Number.isFinite(oosProjectedNetEdge) ? oosProjectedNetEdge.toFixed(2) : "--"}%`);
    }
    if (!Number.isFinite(walkForwardPassRate) || walkForwardPassRate < 2 / 3) {
      blockers.push(`样本外窗口通过率不足：${Number.isFinite(walkForwardPassRate) ? (walkForwardPassRate * 100).toFixed(0) : "--"}%`);
    }
    if (overfitRisk === "high") {
      blockers.push("训练与样本外表现差异过大，过拟合风险高");
    } else if (overfitRisk === "medium") {
      warnings.push("样本外表现有一定退化，过拟合风险中等");
    }
  }

  const reasons = [...blockers, ...warnings];
  const score = clamp(
    Math.round(100 - blockers.length * 30 - warnings.length * 8),
    0,
    100,
    0
  );

  let level = "pass";
  let status = "PASS";
  let recommendation = "可进入执行评估。";
  let summary = "回测执行评估通过。";

  if (blockers.length > 0) {
    level = "block";
    status = "BLOCK";
    recommendation = "当前不建议执行：补齐样本与边界。";
    summary = "回测预检不满足执行条件。";
  } else if (warnings.length > 2 || reasons.length > 4) {
    level = "wait";
    status = "WAIT";
    recommendation = "建议先复核再执行。";
    summary = "执行条件接近阈值，建议观察。";
  }

  return {
    score,
    level,
    status,
    summary,
    recommendation,
    reasons: reasons.length ? reasons : ["执行评估已完成。"],
    canRunLive: level !== "block"
  };
}

function summarizeWalkForwardSamples(samples = [], expectedCostPercent = 0) {
  const usable = (Array.isArray(samples) ? samples : []).filter((item) => finiteOrNull(item?.r5) !== null);
  const returns = usable.map((item) => Number(item.r5));
  const averageReturn = returns.length ? average(returns) : 0;
  const wins = returns.filter((value) => value - expectedCostPercent > 0).length;
  const winRate5 = returns.length ? (wins / returns.length) * 100 : 0;
  const mddValues = usable.map((item) => finiteOrNull(item?.mdd5)).filter((value) => value !== null);
  const worstMdd5 = mddValues.length ? Math.min(...mddValues) : null;
  return {
    samples: usable.length,
    winRate5,
    expectancy5: averageReturn,
    projectedNetEdge: averageReturn - expectedCostPercent,
    worstMdd5
  };
}

function buildWalkForwardValidationFromSamples(samples = [], options = {}) {
  const expectedCostPercent = Math.max(0, Number(options.expectedCostPercent) || 0);
  const minProjectedNetEdgePercent = Number(options.minProjectedNetEdgePercent) || 0;
  const minExpectancyPoints = Number(options.minExpectancyPoints) || 0;
  const minimumSamples = Math.max(18, Math.round(Number(options.minSamples) || 18));
  const usable = (Array.isArray(samples) ? samples : [])
    .filter((item) => finiteOrNull(item?.r5) !== null)
    .sort((left, right) =>
      String(left.entryDate || left.date || "").localeCompare(String(right.entryDate || right.date || ""))
    );

  if (usable.length < minimumSamples) {
    return {
      available: false,
      accepted: false,
      sampleCount: usable.length,
      minimumSamples,
      folds: [],
      foldPassRate: 0,
      positiveFoldRate: 0,
      oosSampleCount: 0,
      oosWinRate5: 0,
      oosExpectancy5: 0,
      oosProjectedNetEdge: 0,
      oosWorstMdd5: null,
      degradationPercent: 100,
      overfitRisk: "insufficient",
      reason: `滚动样本外验证不足：${usable.length}/${minimumSamples}`
    };
  }

  const purgeTrainingForTestStart = (rawTrain, testStart) => {
    const boundary = String(testStart || "").slice(0, 10);
    if (!boundary) return rawTrain;
    return rawTrain.filter((item) => {
      const exitDate = String(item?.exitDate || "").slice(0, 10);
      return !exitDate || exitDate < boundary;
    });
  };

  const initialTrainSize = Math.max(9, Math.floor(usable.length * 0.5));
  const folds = [];
  let cursor = initialTrainSize;
  for (let index = 0; index < 3; index += 1) {
    const remaining = usable.length - cursor;
    const remainingFolds = 3 - index;
    const testSize = Math.max(1, Math.floor(remaining / remainingFolds));
    const end = index === 2 ? usable.length : Math.min(usable.length, cursor + testSize);
    const rawTrainSamples = usable.slice(0, cursor);
    const testSamples = usable.slice(cursor, end);
    const testStart = testSamples[0]?.entryDate || testSamples[0]?.date || "";
    const trainSamples = purgeTrainingForTestStart(rawTrainSamples, testStart);
    const train = summarizeWalkForwardSamples(trainSamples, expectedCostPercent);
    const test = summarizeWalkForwardSamples(testSamples, expectedCostPercent);
    const accepted =
      test.samples > 0 &&
      test.projectedNetEdge >= minProjectedNetEdgePercent &&
      test.expectancy5 >= minExpectancyPoints &&
      (test.worstMdd5 === null || test.worstMdd5 > -22);
    folds.push({
      fold: index + 1,
      trainStart: trainSamples[0]?.entryDate || trainSamples[0]?.date || "",
      trainEnd: trainSamples.at(-1)?.entryDate || trainSamples.at(-1)?.date || "",
      testStart,
      testEnd: testSamples.at(-1)?.entryDate || testSamples.at(-1)?.date || "",
      trainSamples: train.samples,
      purgedTrainingSamples: rawTrainSamples.length - trainSamples.length,
      testSamples: test.samples,
      trainProjectedNetEdge: Number(train.projectedNetEdge.toFixed(3)),
      oosProjectedNetEdge: Number(test.projectedNetEdge.toFixed(3)),
      oosWinRate5: Number(test.winRate5.toFixed(3)),
      oosWorstMdd5: test.worstMdd5 === null ? null : Number(test.worstMdd5.toFixed(3)),
      accepted
    });
    cursor = end;
  }

  const rawInitialTrain = usable.slice(0, initialTrainSize);
  const oosSamples = usable.slice(initialTrainSize);
  const oosStart = oosSamples[0]?.entryDate || oosSamples[0]?.date || "";
  const initialTrainSamples = purgeTrainingForTestStart(rawInitialTrain, oosStart);
  const training = summarizeWalkForwardSamples(initialTrainSamples, expectedCostPercent);
  const outOfSample = summarizeWalkForwardSamples(oosSamples, expectedCostPercent);
  const passedFolds = folds.filter((item) => item.accepted).length;
  const positiveFolds = folds.filter((item) => item.oosProjectedNetEdge > 0).length;
  const foldPassRate = passedFolds / folds.length;
  const positiveFoldRate = positiveFolds / folds.length;
  const hasTraining = training.samples > 0;
  const degradationPercent = !hasTraining
    ? null
    : training.projectedNetEdge > 0
      ? Math.max(
        0,
        ((training.projectedNetEdge - outOfSample.projectedNetEdge) /
          Math.max(Math.abs(training.projectedNetEdge), 0.01)) * 100
      )
      : outOfSample.projectedNetEdge < training.projectedNetEdge
        ? 100
        : 0;
  const overfitRisk =
    outOfSample.projectedNetEdge <= 0 || foldPassRate < 0.5 || (degradationPercent !== null && degradationPercent > 70)
      ? "high"
      : !hasTraining
        ? "unknown"
        : foldPassRate < 2 / 3 || degradationPercent > 40
          ? "medium"
          : "low";
  const accepted =
    outOfSample.samples >= 9 &&
    foldPassRate >= 2 / 3 &&
    positiveFoldRate >= 2 / 3 &&
    outOfSample.projectedNetEdge >= minProjectedNetEdgePercent &&
    outOfSample.expectancy5 >= minExpectancyPoints &&
    (outOfSample.worstMdd5 === null || outOfSample.worstMdd5 > -22) &&
    overfitRisk !== "high";
  const reason = accepted
    ? `样本外通过：${passedFolds}/${folds.length} 个窗口，净边际 ${outOfSample.projectedNetEdge.toFixed(2)}%`
    : [
      foldPassRate >= 2 / 3 ? "" : `样本外窗口仅通过 ${passedFolds}/${folds.length}`,
      positiveFoldRate >= 2 / 3 ? "" : `正净边际窗口仅 ${positiveFolds}/${folds.length}`,
      outOfSample.projectedNetEdge >= minProjectedNetEdgePercent
        ? ""
        : `样本外净边际 ${outOfSample.projectedNetEdge.toFixed(2)}% 低于阈值`,
      outOfSample.expectancy5 >= minExpectancyPoints
        ? ""
        : `样本外期望 ${outOfSample.expectancy5.toFixed(2)} 低于阈值`,
      degradationPercent === null || degradationPercent <= 70 ? "" : `训练至样本外退化 ${degradationPercent.toFixed(0)}%`,
      overfitRisk !== "high" ? "" : "过拟合风险高"
    ].filter(Boolean).join("；");

  return {
    available: true,
    accepted,
    sampleCount: usable.length,
    minimumSamples,
    trainingSamples: training.samples,
    purgedInitialTrainingSamples: rawInitialTrain.length - initialTrainSamples.length,
    oosSampleCount: outOfSample.samples,
    foldPassRate: Number(foldPassRate.toFixed(4)),
    positiveFoldRate: Number(positiveFoldRate.toFixed(4)),
    trainingProjectedNetEdge: hasTraining ? Number(training.projectedNetEdge.toFixed(3)) : null,
    oosWinRate5: Number(outOfSample.winRate5.toFixed(3)),
    oosExpectancy5: Number(outOfSample.expectancy5.toFixed(3)),
    oosProjectedNetEdge: Number(outOfSample.projectedNetEdge.toFixed(3)),
    oosWorstMdd5: outOfSample.worstMdd5 === null ? null : Number(outOfSample.worstMdd5.toFixed(3)),
    degradationPercent: degradationPercent === null ? null : Number(degradationPercent.toFixed(2)),
    overfitRisk,
    reason,
    folds
  };
}

async function strategySignalMapConcurrent(items, concurrency, worker) {
  const source = Array.isArray(items) ? items : [];
  const results = new Array(source.length);
  let cursor = 0;
  const runners = Array.from(
    { length: Math.min(Math.max(1, concurrency), source.length) },
    async () => {
      while (cursor < source.length) {
        serviceRuntime.checkpoint();
        const index = cursor;
        cursor += 1;
        try {
          results[index] = {
            ok: true,
            value: await worker(source[index], index)
          };
        } catch (error) {
          serviceRuntime.checkpoint();
          results[index] = {
            ok: false,
            error: error instanceof Error ? error.message : String(error)
          };
        }
      }
    }
  );
  await Promise.all(runners);
  serviceRuntime.checkpoint();
  return results;
}

function buildHistoricalStrategyStatsInWorker(history, code, name, selectedIds, benchmarkHistory, options = {}, signal) {
  return serviceRuntime.track(() => workerRunner.run(workerScriptPath(__dirname, "../legacy-analysis-worker.cjs"), {
    history, code, name, selectedIds, benchmarkHistory, options
  }, {
    signal: serviceSignal(signal),
    timeoutMs: DEFAULT_OPERATION_TIMEOUTS.single,
    timeoutMessage: "历史策略分析计算超时，已停止本轮任务以保证软件可用"
  }));
}

function buildSingleStockReplaysInWorker(strategyIds, security, history, benchmarkHistory, replayOptions) {
  return serviceRuntime.track(() => workerRunner.run(workerScriptPath(__dirname, "../portfolio-backtest-worker.cjs"), {
    task: "single-stock-replay", strategyIds, security, history, benchmarkHistory, replayOptions
  }, {
    signal: serviceSignal(),
    timeoutMs: DEFAULT_OPERATION_TIMEOUTS.single,
    timeoutMessage: "个股回测计算超时，已停止本轮任务以保证软件可用"
  }));
}

function buildSequentialSamplePath(samples = [], options = {}) {
  const startingCapital = Math.max(1000, Number(options.startingCapital) || 200000);
  const positionPercent = clamp(Number(options.positionPercent ?? 100), 1, 100);
  const roundTripCostPercent = Math.max(0, Number(options.roundTripCostPercent) || 0);
  const ordered = (Array.isArray(samples) ? samples : [])
    .filter((sample) =>
      /^\d{4}-\d{2}-\d{2}$/.test(String(sample?.entryDate || "")) &&
      /^\d{4}-\d{2}-\d{2}$/.test(String(sample?.exitDate || "")) &&
      Number.isFinite(Number(sample?.r5))
    )
    .sort((left, right) => {
      const byEntry = String(left.entryDate).localeCompare(String(right.entryDate));
      if (byEntry) return byEntry;
      return Number(left.node || 0) - Number(right.node || 0);
    });
  let capital = startingCapital;
  let lastExitDate = "";
  let skippedOverlaps = 0;
  const points = [];
  for (const sample of ordered) {
    const entryDate = String(sample.entryDate).slice(0, 10);
    const exitDate = String(sample.exitDate).slice(0, 10);
    if (lastExitDate && entryDate <= lastExitDate) {
      skippedOverlaps += 1;
      continue;
    }
    const grossReturnPercent = Number(sample.r5);
    const netReturnPercent = grossReturnPercent - roundTripCostPercent;
    const allocatedCapital = capital * positionPercent / 100;
    capital += allocatedCapital * netReturnPercent / 100;
    points.push({
      entryDate,
      exitDate,
      node: sample.node,
      grossReturnPercent: Number(grossReturnPercent.toFixed(4)),
      netReturnPercent: Number(netReturnPercent.toFixed(4)),
      capital: Number(capital.toFixed(2))
    });
    lastExitDate = exitDate;
  }
  return {
    startingCapital,
    endingCapital: Number(capital.toFixed(2)),
    positionPercent,
    roundTripCostPercent,
    skippedOverlaps,
    points
  };
}

function backtestAmountWindow(strategyIds) {
  return Math.max(0, ...loadNamedConfig("strategy-signal-combinations")
    .filter(item => strategyIds.includes(item.id))
    .map(item => item.parameters.marketCalendarLookback));
}

function incompleteBacktestHistory(message) {
  return Object.assign(new Error(`回测数据不足：${message}`), { code: "BACKTEST_DATA_INCOMPLETE" });
}

function requireBacktestAmountRows(rows, security, requirements, minimumRows) {
  if (!Array.isArray(rows) || rows.length < minimumRows) {
    throw incompleteBacktestHistory(`请求窗口 ${minimumRows} 根，实际仅 ${rows?.length || 0} 根，不能缩短窗口后当作完整回测`);
  }
  const requiredWindow = Math.max(1, Math.round(Number(requirements.windowBars) || 80));
  const marketDates = requirements.marketDates;
  const signalFrom = requirements.signalFrom;
  const firstSignal = marketDates?.indexOf(signalFrom) ?? -1;
  const warmupFrom = firstSignal >= 0 ? marketDates[Math.max(0, firstSignal - requiredWindow + 1)] : "";
  const eligibleRows = warmupFrom ? rows.filter(row => row.date >= warmupFrom && row.date <= marketDates.at(-1)) : rows;
  const missing = ["volume", "amount"].map(field => ({
    field,
    count: eligibleRows.filter(row => row?.[field] === null || row?.[field] === undefined ||
      row[field] === "" || !Number.isFinite(Number(row[field])) || Number(row[field]) < 0).length
  })).filter(item => item.count);
  if (missing.length) {
    throw incompleteBacktestHistory(`${security.code} ${missing.map(item => `${item.field} 缺失/无效 ${item.count}/${eligibleRows.length} 根`).join("；")}；所选量价组合不能将缺数解释为0信号`);
  }
  const marketPositions = marketDates && new Map(marketDates.map((date, index) => [date, index]));
  let positiveRun = 0;
  let previousPosition = -2;
  for (const row of eligibleRows) {
    const position = marketPositions?.get(row.date);
    const positive = Number(row.volume) > 0 && Number(row.amount) > 0;
    if (!positive || (marketPositions && position === undefined)) positiveRun = 0;
    else positiveRun = !marketPositions || position === previousPosition + 1 ? positiveRun + 1 : 1;
    if (positiveRun >= requiredWindow && (!signalFrom || row.date >= signalFrom)) return rows;
    previousPosition = position;
  }
  throw incompleteBacktestHistory(`请求信号区间没有连续${requiredWindow}根正量额可评估窗口（包含停牌、日线缺页或零量额区间）；不能将不可评估解释为0信号`);
}

async function loadBacktestHistory(
  security,
  settings = {},
  limit = 260,
  loaders = {},
  requirements = {}
) {
  serviceRuntime.checkpoint();
  const loadThs = loaders.ths || ((target, bars) =>
    thsHistoryCached(target, settings, bars));
  const loadEastmoney = loaders.eastmoney || ((target, bars) =>
    eastMoneyHistory(target, bars, 0));
  const loadPublic = loaders.public || ((target, bars) =>
    eastHistoryCached(target, bars, 0, 20 * 60 * 1000));
  // 回测原价日线：同花顺扶摇（有 Key）→ 同花顺免费日线；都取不到才走东方财富等应急源。
  const loadThsPublic = loaders.thsPublic || (async (target, bars) => {
    if (fuyaoUsable() && fuyaoThscode(target) && (isIndexSecurity(target) || isAStockCode(target.code))) {
      try { return await fuyaoHistoryStep(target, bars, 0); }
      catch { serviceRuntime.checkpoint(); }
    }
    if (thsFreeMarket.thsFreeSupports(target) && !marketSourceHealth.isOpen("ths_free_history")) return thsFreeHistory(target, bars, 0);
    throw new Error("同花顺日线不支持该证券");
  });
  const loadStandard = async () => {
    serviceRuntime.checkpoint();
    const thsSelected = settings?.provider === "ths";
    const hasThsToken = Boolean(String(settings?.refreshToken || "").trim());
    if (thsSelected && hasThsToken) {
      try {
        const rows = await serviceRuntime.track(() => loadThs(security, limit));
        serviceRuntime.checkpoint();
        if (!Array.isArray(rows) || !rows.length) {
          throw new Error("历史行情为空");
        }
        return rows;
      } catch (error) {
        serviceRuntime.checkpoint();
        if (settings?.fallbackEnabled === false) {
          throw new Error(
            `同花顺历史行情获取失败，且已关闭备用行情：${error?.message || error}`,
            { cause: error }
          );
        }
      }
    }
    try {
      const rows = await serviceRuntime.track(() => loadThsPublic(security, limit));
      serviceRuntime.checkpoint();
      if (Array.isArray(rows) && rows.length >= Math.min(limit, 20)) return rows;
    } catch {
      serviceRuntime.checkpoint();
    }
    try {
      const rows = await serviceRuntime.track(() => loadEastmoney(security, limit));
      serviceRuntime.checkpoint();
      if (!Array.isArray(rows) || !rows.length) {
        throw new Error("东方财富历史行情为空");
      }
      return rows;
    } catch (eastmoneyError) {
      serviceRuntime.checkpoint();
      if (settings?.fallbackEnabled === false) {
        throw new Error(
          `东方财富历史行情获取失败，且已关闭后续备用行情：${eastmoneyError?.message || eastmoneyError}`,
          { cause: eastmoneyError }
        );
      }
      return serviceRuntime.track(() => loadPublic(security, limit));
    }
  };
  if (requirements.requireAmount !== true) return loadStandard();
  const minimumRows = Number.isSafeInteger(requirements.minimumRows) && requirements.minimumRows > 0 && requirements.minimumRows <= limit
    ? requirements.minimumRows : limit;
  const check = inputRows => {
    const rows = requirements.completedThrough
      ? completedBacktestRows(inputRows, requirements.completedThrough, limit)
      : requirements.completedAt
        ? completedBacktestRows(inputRows, completedBacktestDate(requirements.completedAt, inputRows), minimumRows)
        : inputRows;
    return requireBacktestAmountRows(rows, security, requirements, minimumRows);
  };
  let originalError;
  try { return check(await loadStandard()); }
  catch (error) {
    serviceRuntime.checkpoint();
    if (settings?.fallbackEnabled === false) throw error;
    originalError = error;
  }
  try {
    // The scanner's raw path uses documented Sohu volume/amount units and
    // independently cross-checks raw OHLC with Tencent. Never estimate C*V.
    const loadCompleteRaw = loaders.completeRaw || ((target, bars) => {
      if (bars > 1500) throw incompleteBacktestHistory(`公开量额备用源最多1500根，请求${bars}根超出来源窗口`);
      return require("../trend-screener-adapter.cjs").createTrendMarketData({ historyBars: bars, ths: trendThsLane, marketSourceHealth })
        .fetchHistory(target, "none", { signal: serviceSignal() });
    });
    const completeRawLimit = minimumRows <= 1500 ? Math.min(limit, 1500) : limit;
    const result = await serviceRuntime.track(() => trackServiceRequest(Promise.resolve(loadCompleteRaw(security, completeRawLimit))));
    serviceRuntime.checkpoint();
    if (result?.adjustment !== "none") throw incompleteBacktestHistory("备用日线没有明确不复权口径，不能替换原价回测");
    const completedRows = check(result.rows);
    const rows = validateHistoryRows(completedRows.slice(-limit), {source:result.source || "verified raw",minimumRows});
    check(rows);
    Object.defineProperties(rows, {
      dataSource:{value:result.source || "verified-raw",enumerable:false},
      actualAdjustment:{value:0,enumerable:false},
      provenance:{value:result.provenance || null,enumerable:false}
    });
    return rows;
  } catch (error) {
    serviceRuntime.checkpoint();
    throw incompleteBacktestHistory(`${originalError?.message || "原来源未满足量额要求"}；核验量额备用失败：${error?.message || error}`);
  }
}

function buildPortfolioBacktestInWorker(payload = {}) {
  return serviceRuntime.track(() => workerRunner.run(workerScriptPath(__dirname, "../portfolio-backtest-worker.cjs"), payload, {
    signal: serviceSignal(),
    timeoutMs: DEFAULT_OPERATION_TIMEOUTS.portfolio,
    timeoutMessage: "组合回测计算超时，已停止本轮任务以保证软件可正常使用"
  }));
}

function buildPortfolioSignalTimeline(replay = {}, portfolio = {}) {
  const tradesBySampleId = new Map(
    (portfolio.trades || []).map((trade) => [String(trade.sampleId || ""), trade])
  );
  const holdingsBySampleId = new Map((portfolio.holdings || []).map(holding => [String(holding.sampleId || ""), holding]));
  const portfolioRejectionsBySampleId = new Map(
    (portfolio.rejections || []).map((rejection) => [
      String(rejection.sampleId || ""),
      rejection
    ])
  );
  const signalEvents = [];
  const normalizeStrategyIds = (row) => [...new Set(
    (Array.isArray(row?.strategyIds) && row.strategyIds.length
      ? row.strategyIds
      : [row?.strategyId])
      .map((item) => String(item || "").trim())
      .filter(Boolean)
  )];
  const addEvent = (row, status, execution = {}) => {
    const strategyIds = normalizeStrategyIds(row);
    signalEvents.push({
      sampleId: String(row?.sampleId || ""),
      code: String(row?.code || ""),
      name: String(row?.name || row?.code || ""),
      strategyId: String(row?.strategyId || strategyIds[0] || ""),
      strategyIds,
      matchedStrategyIds: strategyIds,
      signalDate: String(row?.signalDate || ""),
      entryDate: String(row?.entryDate || ""),
      exitDate: String(row?.exitDate || ""),
      status,
      executed: status === "filled" || status === "held",
      reason: String(execution?.reason || row?.reason || ""),
      reasonText: String(execution?.reasonText || row?.reasonText || ""),
      allocation: execution?.allocation ?? null,
      shares: execution?.shares ?? null,
      netReturnPercent: execution?.netReturnPercent ?? null,
      pnl: execution?.pnl ?? null
    });
  };

  for (const sample of replay.samples || []) {
    const sampleId = String(sample?.sampleId || "");
    const trade = tradesBySampleId.get(sampleId);
    if (trade) {
      addEvent(sample, "filled", trade);
      continue;
    }
    const holding = holdingsBySampleId.get(sampleId);
    if (holding) { addEvent(sample, "held", { ...holding, reasonText: "已入场，期末仍占用资金与席位，收益未结算" }); continue; }
    const rejection = portfolioRejectionsBySampleId.get(sampleId);
    addEvent(sample, "rejected", rejection || {
      reason: "not_executed",
      reasonText: "策略已命中，但共享资金账户未形成实际成交"
    });
  }
  for (const rejection of replay.rejectedSignals || replay.rejections || []) {
    addEvent(rejection, "rejected", rejection);
  }
  for (const pending of replay.pendingSignals || []) {
    const id = String(pending.sampleId || "");
    const rejection = portfolioRejectionsBySampleId.get(id);
    const holding = holdingsBySampleId.get(id);
    if (rejection) addEvent(pending, "rejected", rejection);
    else if (holding) addEvent(pending, "held", { ...holding, reasonText: "已入场，期末仍占用资金与席位，收益未结算" });
    else addEvent(pending, "pending", pending);
  }

  signalEvents.sort((left, right) =>
    right.signalDate.localeCompare(left.signalDate) ||
    left.code.localeCompare(right.code) ||
    left.strategyId.localeCompare(right.strategyId) ||
    left.sampleId.localeCompare(right.sampleId)
  );
  const timelineByDate = new Map();
  for (const event of signalEvents) {
    const row = timelineByDate.get(event.signalDate) || {
      date: event.signalDate,
      signalDate: event.signalDate,
      matchedStockCount: 0,
      filledCount: 0,
      rejectedCount: 0,
      pendingCount: 0,
      stocks: []
    };
    row.matchedStockCount += 1;
    if (event.status === "filled" || event.status === "held") row.filledCount += 1;
    if (event.status === "rejected") row.rejectedCount += 1;
    if (event.status === "pending") row.pendingCount += 1;
    row.stocks.push(event);
    timelineByDate.set(event.signalDate, row);
  }
  return {
    signalEvents,
    signalTimeline: [...timelineByDate.values()]
  };
}

const BACKTEST_NUMERIC_SETTING_KEYS = Object.freeze([
  "minProjectedNetEdgePercent",
  "minExpectancyPoints",
  "minTurnoverPercent",
  "minQuoteAmount",
  "maxQuoteAgeSeconds",
  "commissionBps",
  "slippageBps",
  "maxPositionPercent",
  "maxRiskPerTradePercent",
  "stopLossATRMultiple",
  "takeProfitATRMultiple",
  "maxHoldingBars",
  "maxOpenPositions",
  "maxDailyRiskPercent",
  "maxPortfolioRiskPercent",
  "maxSectorExposurePercent",
  "minExecutionRatePercent",
  "trailingStopPercent",
  "maxConsecutiveLossesForStop",
  "lossStreakStepPercent",
  "lossStreakFloorPercent",
  "lossStepPercent",
  "lossFloorPercent",
  "timeDecayPerBarPercent",
  "minPaperWinRatePercent",
  "minPaperRiskRewardRatio",
  "minSamples"
]);

function sanitizeBacktestSettingOverrides(settings = {}) {
  const source = settings && typeof settings === "object" && !Array.isArray(settings)
    ? settings
    : {};
  const safe = {};
  if (Array.isArray(source.selectedStrategies)) {
    safe.selectedStrategies = [...new Set(
      source.selectedStrategies
        .map((item) => String(item || "").trim())
        .filter((item) => /^[A-Za-z0-9_-]{1,64}$/.test(item))
    )];
  }
  if (["conservative", "balanced", "aggressive"].includes(source.riskProfile)) {
    safe.riskProfile = source.riskProfile;
  }
  for (const key of BACKTEST_NUMERIC_SETTING_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    const value = Number(source[key]);
    if (Number.isFinite(value)) safe[key] = value;
  }
  return safe;
}

function mergeBacktestSettings(serviceSettings = {}, optionSettings = {}) {
  const trusted = serviceSettings && typeof serviceSettings === "object" && !Array.isArray(serviceSettings)
    ? serviceSettings
    : {};
  const untrusted = optionSettings && typeof optionSettings === "object" && !Array.isArray(optionSettings)
    ? optionSettings
    : {};
  const merged = { ...trusted };
  // main.cjs historically pre-merged options.settings into serviceSettings.
  // Remove every renderer-provided key first so a sensitive value cannot survive
  // that earlier merge, then add back only the explicitly safe backtest fields.
  for (const key of Object.keys(untrusted)) delete merged[key];
  return {
    ...merged,
    ...sanitizeBacktestSettingOverrides(untrusted)
  };
}

function safeBacktestStrategyProfile(settings = {}, selectedStrategies = []) {
  const safe = sanitizeBacktestSettingOverrides(settings);
  const profile = {};
  const publicNumericKeys = [
    "minProjectedNetEdgePercent",
    "minExpectancyPoints",
    "minTurnoverPercent",
    "minQuoteAmount",
    "maxQuoteAgeSeconds",
    "commissionBps",
    "slippageBps",
    "maxPositionPercent",
    "maxRiskPerTradePercent",
    "stopLossATRMultiple",
    "takeProfitATRMultiple",
    "maxHoldingBars",
    "maxOpenPositions",
    "maxDailyRiskPercent",
    "maxPortfolioRiskPercent",
    "maxSectorExposurePercent",
    "minExecutionRatePercent",
    "trailingStopPercent",
    "maxConsecutiveLossesForStop",
    "timeDecayPerBarPercent"
  ];
  if (safe.riskProfile) profile.riskProfile = safe.riskProfile;
  for (const key of publicNumericKeys) {
    if (Object.prototype.hasOwnProperty.call(safe, key)) profile[key] = safe[key];
  }
  const lossStepPercent = safe.lossStepPercent ?? safe.lossStreakStepPercent;
  const lossFloorPercent = safe.lossFloorPercent ?? safe.lossStreakFloorPercent;
  if (Number.isFinite(lossStepPercent)) profile.lossStepPercent = lossStepPercent;
  if (Number.isFinite(lossFloorPercent)) profile.lossFloorPercent = lossFloorPercent;
  profile.selectedStrategies = [...new Set(
    (Array.isArray(selectedStrategies) ? selectedStrategies : [])
      .map((item) => String(item || "").trim())
      .filter((item) => /^[A-Za-z0-9_-]{1,64}$/.test(item))
  )];
  return profile;
}

// One job freezes its clock before any I/O. A gateway may append a live daily
// quote; neither that row nor future-dated rows are settled backtest prices.
function incompleteBacktestBarAllowance(now) {
  const clock = shanghaiClock(now);
  return clock.minute < 15 * 60 + 10 && createTradingCalendar().isSession(clock.date) !== false ? 1 : 0;
}

function completedBacktestDate(now, benchmarkRows) {
  const calendar = createTradingCalendar(undefined, {
    observedSessions: (Array.isArray(benchmarkRows) ? benchmarkRows : []).map(row => String(row?.date || "").slice(0, 10))
  });
  const boundary = calendar.expectedCloseDate(now);
  if (!boundary.date) throw new Error(`回测无法确定完整收盘日期：${boundary.reason}`);
  return boundary.date;
}

function completedBacktestRows(rows, cutoffDate, limit) {
  const completed = (Array.isArray(rows) ? rows : [])
    .filter(row => /^\d{4}-\d{2}-\d{2}$/.test(String(row?.date || "")) && row.date <= cutoffDate)
    .sort((left, right) => left.date.localeCompare(right.date))
    .slice(-limit);
  // Data-source and adjustment evidence lives on non-enumerable array fields.
  for (const key of ["dataSource", "actualAdjustment", "provenance"]) {
    const descriptor = Array.isArray(rows) && Object.getOwnPropertyDescriptor(rows, key);
    if (descriptor) Object.defineProperty(completed, key, descriptor);
  }
  return completed;
}

function runPortfolioBacktest(input = {}, serviceSettings = {}, runtime = {}) {
  return serviceRuntime.run("portfolio", semanticKey([input, serviceSettings]), runtime, () => executePortfolioBacktest(input, serviceSettings, runtime));
}

async function executePortfolioBacktest(input = {}, serviceSettings = {}, runtime = {}) {
  const backtestNow = new Date();
  const pendingBarAllowance = incompleteBacktestBarAllowance(backtestNow);
  const request = input && typeof input === "object" ? input : {};
  const rawSecurities = Array.isArray(request.securities)
    ? request.securities
    : Array.isArray(request.universe)
      ? request.universe
      : [];
  if (rawSecurities.length < 1) {
    throw new Error("回测中心至少需要选择1只A股");
  }
  if (rawSecurities.length > 30) {
    throw new Error("为保证半年数据回放不影响软件使用，股票篮子最多30只");
  }

  const resolveSecurity = runtime.resolveSecurity || resolveBacktestSecurity;
  const resolvedResults = await strategySignalMapConcurrent(
    rawSecurities,
    4,
    async (item) => resolveSecurity(item)
  );
  const resolutionFailure = resolvedResults.find((result) => !result?.ok);
  if (resolutionFailure) {
    throw new Error(`股票篮子解析失败：${resolutionFailure.error || "未知股票"}`);
  }
  const resolvedRows = resolvedResults.map((result) => result.value);
  const securityByCode = new Map();
  for (const security of resolvedRows) {
    if (security?.code && !securityByCode.has(security.code)) {
      securityByCode.set(security.code, security);
    }
  }
  const securities = [...securityByCode.values()];
  if (securities.length < 1) {
    throw new Error("股票篮子去重后为空，请至少添加1只A股");
  }

  const strategyIds = [...new Set(
    (Array.isArray(request.strategyIds)
      ? request.strategyIds
      : request.strategyContext?.strategyIds || [])
      .map((item) => String(item || "").trim())
      .filter(Boolean)
  )];
  if (!strategyIds.length) throw new Error("请至少选择1套可回放策略");
  const verifiedStrategyLibrary = new Set(
    strategyDefinitions().map((definition) => definition.id)
  );
  const unknownStrategyIds = strategyIds.filter(
    (strategyId) => !verifiedStrategyLibrary.has(strategyId)
  );
  if (unknownStrategyIds.length) {
    throw new Error(`组合回测包含未知策略：${unknownStrategyIds.join("、")}`);
  }

  const settings = mergeBacktestSettings(serviceSettings, request.settings);
  const lookbackBars = Math.round(clamp(
    Number(request.lookbackBars) || PORTFOLIO_BACKTEST_MAX_BARS,
    PORTFOLIO_BACKTEST_MIN_BARS,
    PORTFOLIO_BACKTEST_MAX_BARS
  ));
  const warmupBars = PORTFOLIO_BACKTEST_WARMUP_BARS;
  const historyRequestBars = lookbackBars + warmupBars;
  const startingCapital = clamp(Number(request.startingCapital) || 500000, 10000, 100000000);
  const maxPositions = Math.round(clamp(
    Number(request.maxPositions) || Number(settings.maxOpenPositions) || 5,
    1,
    Math.min(20, securities.length)
  ));
  const maxPositionPercent = clamp(
    Number(request.maxPositionPercent) || Number(settings.maxPositionPercent) || 28,
    1,
    100
  );
  const lotSize = Math.round(clamp(Number(request.lotSize) || 100, 1, 10000));
  const commissionBps = clamp(
    finiteOrDefault(request.commissionBps, settings.commissionBps, 7),
    0,
    60
  );
  const slippageBps = clamp(
    finiteOrDefault(request.slippageBps, settings.slippageBps, 2),
    0,
    60
  );
  const minimumVotes = Math.round(clamp(
    Number(request.minimumVotes ?? request.strategyContext?.minimumVotes) ||
      (strategyIds.length > 1 ? 2 : 1),
    1,
    strategyIds.length
  ));
  const benchmarkCode = ["000001", "000300", "000985"].includes(
    String(request.benchmark || "")
  )
    ? String(request.benchmark)
    : "000985";
  const benchmarkByCode = {
    "000001": { code: "000001", name: "上证指数", secid: "1.000001", thscode: "000001.SH", assetType: "index" },
    "000300": { code: "000300", name: "沪深300", secid: "1.000300", thscode: "000300.SH", assetType: "index" },
    "000985": { code: "000985", name: "中证全指", secid: "1.000985", thscode: "000985.SH", assetType: "index" }
  };
  const benchmarkSecurity = benchmarkByCode[benchmarkCode];
  const historyLimit = historyRequestBars + pendingBarAllowance;
  const loadHistory = (security, requirements) => runtime.loadHistory
    ? serviceRuntime.track(() => runtime.loadHistory(security, settings, historyLimit))
    : loadBacktestHistory(security, settings, historyLimit, {}, requirements);

  const rawBenchmarkHistory = await loadHistory(benchmarkSecurity).catch((error) => {
    serviceRuntime.checkpoint();
    throw new Error(`基准交易日历获取失败：${error?.message || error}`);
  });
  const completedThrough = completedBacktestDate(backtestNow, rawBenchmarkHistory);
  const benchmarkHistory = completedBacktestRows(rawBenchmarkHistory, completedThrough, historyRequestBars);
  if (!Array.isArray(benchmarkHistory) || benchmarkHistory.length < 120) {
    throw new Error("中证全指历史交易日历不足，无法进行最近半年回测");
  }
  const allBenchmarkDates = benchmarkHistory.map(row => row.date);
  const benchmarkDates = allBenchmarkDates.slice(-lookbackBars);
  const requiredAmountWindow = backtestAmountWindow(strategyIds);
  const amountRequirements = requiredAmountWindow > 0 ? {
    requireAmount: true,
    windowBars: requiredAmountWindow,
    minimumRows: requiredAmountWindow,
    marketDates: [...new Set(allBenchmarkDates)],
    signalFrom: benchmarkDates[0],
    completedThrough
  } : undefined;

  const rawHistoryResults = await strategySignalMapConcurrent(
    securities,
    4,
    async (security) => {
      try {
        const loadedHistory = await loadHistory(security, amountRequirements);
        serviceRuntime.checkpoint();
        const history = completedBacktestRows(loadedHistory, completedThrough, historyRequestBars);
        if (amountRequirements && runtime.loadHistory) {
          requireBacktestAmountRows(history, security, amountRequirements, requiredAmountWindow);
        }
        if (!Array.isArray(history) || history.length < 80) {
          throw new Error(`历史日线仅 ${Array.isArray(history) ? history.length : 0} 根`);
        }
        return { security, history, error: "" };
      } catch (error) {
        serviceRuntime.checkpoint();
        return {
          security,
          history: [],
          error: error?.message || String(error)
        };
      }
    }
  );
  const historyResults = rawHistoryResults.map((result, index) =>
    result?.ok
      ? result.value
      : {
          security: securities[index],
          history: [],
          error: result?.error || "历史行情加载失败"
        }
  );
  const usableResults = historyResults.filter((item) => item.history.length >= 80);
  const failedStocks = historyResults
    .filter((item) => !item.history.length)
    .map((item) => ({
      code: item.security.code,
      name: item.security.name,
      reason: item.error || "历史行情不足"
    }));
  if (usableResults.length < 1) {
    const details = failedStocks.slice(0, 5)
      .map((item) => `${item.name}（${item.code}）：${item.reason}`)
      .join("；");
    throw new Error(`没有可用于最近半年回测的股票${details ? `：${details}` : ""}`);
  }

  const usableSecurities = usableResults.map((item) => item.security);
  const historiesByCode = Object.fromEntries(
    usableResults.map((item) => [item.security.code, item.history])
  );
  const minSamples = Math.max(120, Math.round(Number(request.minSamples) || 120));
  const minOutOfSampleSamples = Math.max(
    36,
    Math.round(Number(request.minOutOfSampleSamples) || 36)
  );
  const actualWarmupBars = Math.max(
    0,
    allBenchmarkDates.length - benchmarkDates.length
  );
  const stockWarmupBarsAvailable = usableResults.map((item) =>
    item.history.filter((row) =>
      String(row?.date || "").slice(0, 10) < benchmarkDates[0]
    ).length
  );
  const minimumWarmupBarsAvailable = Math.min(
    actualWarmupBars,
    ...stockWarmupBarsAvailable
  );
  const replayOptions = {
      strategyId: String(
        request.strategyContext?.strategyId ||
        (strategyIds.length > 1 ? "custom_portfolio_vote" : strategyIds[0])
      ),
      strategyName: String(
        request.strategyContext?.strategyName ||
        (strategyIds.length > 1
          ? "自定义多策略投票"
          : strategyDefinitions().find((item) => item.id === strategyIds[0])?.name || strategyIds[0])
      ),
      minimumVotes,
      signalFrom: benchmarkDates[0],
      signalTo: benchmarkDates.at(-1),
      horizonDays: 5,
      cooldownDays: 5,
      minSamples,
      minOutOfSampleSamples,
      minIndependentSignalDays: 60,
      minWalkForwardFoldSamples: 10,
      walkForwardFolds: 4,
      minWinRate: 45,
      minAverageReturn: clamp(Number(settings.minProjectedNetEdgePercent ?? 0.2), -5, 10),
      minReturnLowerBound: 0,
      maxDrawdown: -22,
      roundTripCostBps: roundTripBps({ ...DEFAULT_COSTS, commissionBps, slippageBps }),
      outOfSampleRatio: 0.3
  };
  const portfolioOptions = {
    costModel: { ...DEFAULT_COSTS, commissionBps, slippageBps },
    startingCapital,
    maxPositions,
    maxPositionPercent,
    lotSize,
    rangeFrom: benchmarkDates[0],
    rangeTo: benchmarkDates.at(-1)
  };
  const { replay, portfolio } = await buildPortfolioBacktestInWorker({
    strategyIds,
    securities: usableSecurities,
    historiesByCode,
    benchmarkHistory,
    replayOptions,
    portfolioOptions
  });
  const { signalEvents, signalTimeline } = buildPortfolioSignalTimeline(
    replay,
    portfolio
  );

  const contributionByCode = new Map(
    (portfolio.contributions || []).map((row) => [row.code, row])
  );
  const contributions = usableSecurities.map((security) => {
    const row = contributionByCode.get(security.code) || {};
    const trades = (portfolio.trades || []).filter((trade) => trade.code === security.code);
    const allocated = trades.reduce((sum, trade) => sum + Number(trade.allocation || 0), 0);
    const pnl = Number(row.pnl || 0);
    return {
      code: security.code,
      name: security.name,
      pnl: Number(pnl.toFixed(2)),
      contributionPercent: Number(((pnl / startingCapital) * 100).toFixed(4)),
      returnPercent: allocated > 0
        ? Number(((pnl / allocated) * 100).toFixed(4))
        : null,
      tradeCount: Number(row.tradeCount || 0),
      winningTrades: Number(row.winningTrades || 0),
      losingTrades: Number(row.losingTrades || 0),
      winRatePercent: row.winRatePercent ?? null,
      signalSamples: Number(
        replay.perSecurity?.find((item) => item.code === security.code)?.sampleCount || 0
      )
    };
  }).sort((left, right) => right.pnl - left.pnl || left.code.localeCompare(right.code));

  const warmupPartial = minimumWarmupBarsAvailable < warmupBars;
  const partial = failedStocks.length > 0 || warmupPartial;
  const strategyEvidenceAccepted = replay.validation?.accepted === true;
  const strategySelectedUniverse = request.universeSource === "strategy_current_matches";
  const statusReasons = [
    strategySelectedUniverse
      ? "股票池由所选策略在策略信号页的本轮真实命中生成，并非手工先选股；但仍是当前候选队列，缺少完整历史时点全市场成分，因此保留幸存者偏差提示。"
      : "当前股票篮子由用户按今天可见成分手工选择，存在成分选择与幸存者偏差，因此结果只标记为组合诊断。",
    usableSecurities.length < 30
      ? `实际股票仅 ${usableSecurities.length} 只，少于跨股票验证所需的30只。`
      : strategySelectedUniverse
        ? "达到30只只改善股票覆盖，当前策略命中池仍不能替代历史时点全市场样本外验证。"
        : "即使达到30只，手工篮子仍未提供历史时点成分，不能替代全市场样本外验证。",
    strategyEvidenceAccepted
      ? strategySelectedUniverse
        ? "策略事件样本门槛已通过，但当前命中池仍不具备完整历史时点成分，结果保持诊断属性。"
        : "策略事件样本门槛已通过，但不改变手工篮子的诊断属性。"
      : replay.validation?.reason || "策略事件样本、样本外或走步稳定性未达到强验证门槛。",
    failedStocks.length ? `${failedStocks.length} 只股票因历史行情不足被排除，结果为部分覆盖。` : "",
    ...(portfolio.validation?.reasons || []),
    warmupPartial
      ? `指标预热仅完整覆盖 ${minimumWarmupBarsAvailable}/${warmupBars} 根，窗口前段信号会因指标不足自然缺失。`
      : ""
  ].filter(Boolean);
  const metrics = {
    ...(portfolio.metrics || {}),
    totalSignals: Number(replay.matchedSignalCount || signalEvents.length),
    replayableSignals: Number(replay.sampleCount || 0),
    untradeableSignals: Number(replay.untradeableCount || 0),
    pendingSignals: Number(replay.pendingCount || 0),
    filledSignals: Number(portfolio.metrics?.tradeCount || 0),
    sharpeRatio: portfolio.metrics?.sharpeRatio ?? portfolio.metrics?.sharpe ?? null,
    winRate: portfolio.metrics?.winRate ?? portfolio.metrics?.winRatePercent ?? null
  };
  const providerPolicy =
    settings.provider === "ths" && String(settings.refreshToken || "").trim()
      ? "同花顺历史行情主线；失败时按设置使用公共行情回退"
      : "公共历史行情；同花顺未启用或未配置令牌";

  return {
    source: "verified strategy shared-account portfolio replay",
    generatedAt: new Date().toISOString(),
    backtestMode: "verified_strategy_portfolio",
    strategyEngine: "verified-signal-v2",
    strategyVersion: String(request.strategyContext?.strategyVersion || "robust-v2"),
    status: "DIAGNOSTIC",
    statusReasons,
    lookbackBars,
    strategyIds,
    minimumVotes,
    strategyContext: {
      strategyEngine: "verified-signal-v2",
      strategyId: replay.id,
      strategyName: replay.name.replace(/ · 多股票统一组合$/, ""),
      strategyIds,
      componentNames: replay.componentNames,
      minimumVotes,
      voteRule: replay.voteRule,
      rulesSource: "strategy-signal-engine robust-v2",
      frozenAt: new Date().toISOString()
    },
    universe: {
      selectionMode: strategySelectedUniverse
        ? "strategy_current_matches"
        : "manual_current_basket",
      selectionLabel: strategySelectedUniverse
        ? "所选策略本轮命中股票"
        : "用户自定义股票篮子",
      pointInTime: false,
      survivorBias: true,
      requestedCount: securities.length,
      usedCount: usableSecurities.length,
      failedCount: failedStocks.length,
      requestedCodes: securities.map((item) => item.code),
      usableCodes: usableSecurities.map((item) => item.code),
      securities: usableSecurities,
      excluded: failedStocks,
      coveragePercent: Number((usableSecurities.length / securities.length * 100).toFixed(2))
    },
    settings: {
      startingCapital,
      maxPositions,
      maxPositionPercent,
      commissionBps,
      slippageBps,
      roundTripCostBps: roundTripBps({ ...DEFAULT_COSTS, commissionBps, slippageBps }),
      lotSize,
      costModel: { ...DEFAULT_COSTS, commissionBps, slippageBps },
      capitalModel: "shared_cash_account"
    },
    methodology: {
      version: "shared-account-v1",
      ...portfolio.methodology,
      summary: "信号在T日收盘冻结，T+1市场交易日开盘按共享现金与空闲席位买入；持仓逐日盯市，退出日收盘释放资金。所有股票共用一份现金，结果不是单股收益平均。"
    },
    metrics,
    benchmark: {
      code: benchmarkSecurity.code,
      name: benchmarkSecurity.name,
      returnType: "price_index",
      totalReturnPercent: metrics.benchmarkReturnPercent,
      excessReturnPercent: metrics.excessReturnPercent
    },
    equityCurve: portfolio.equityCurve,
    holdings: portfolio.holdings || [],
    contributions,
    signalEvents,
    signalTimeline,
    trades: (portfolio.trades || []).map((trade) => ({
      ...trade,
      id: trade.sampleId,
      pnlPercent: trade.netReturnPercent,
      exitReason: "固定5日规则退出"
    })),
    rejections: portfolio.rejections,
    strategyRejections: replay.rejectedSignals || replay.rejections || [],
    signalAudit: {
      matched: signalEvents.length,
      generated: signalEvents.length,
      replayable: Number(replay.sampleCount || 0),
      untradeable: Number(replay.untradeableCount || 0),
      pending: Number(replay.pendingCount || 0),
      filled: Number(portfolio.metrics?.enteredCount ?? portfolio.metrics?.tradeCount ?? 0),
      openPositionCount: Number(portfolio.metrics?.openPositionCount || 0),
      rejected: signalEvents.filter((item) => item.status === "rejected").length,
      portfolioRejected: Number(portfolio.metrics?.rejectedSignalCount || 0),
      rejectedCapacity: Number(portfolio.metrics?.capacityRejected || 0),
      rejectedAlreadyHeld: Number(portfolio.metrics?.overlapRejected || 0),
      rejectedMissingNextMarketDay: Number(portfolio.metrics?.missingNextMarketDayRejected || 0),
      rejectedInsufficientLot: Number(portfolio.metrics?.insufficientLotRejected || 0)
    },
    validation: {
      ...replay.validation,
      accepted: false,
      status: "DIAGNOSTIC",
      strategyEvidenceAccepted,
      reason: statusReasons.join("；"),
      reasons: statusReasons,
      portfolio: portfolio.validation
    },
    dataQuality: {
      requestedStocks: securities.length,
      loadedStocks: usableSecurities.length,
      historicalDataQuality: replay.perSecurity.reduce((totals, item) => {
        for (const [key, value] of Object.entries(item.historicalDataQuality || {})) totals[key] = (totals[key] || 0) + value;
        return totals;
      }, {}),
      failedStocks,
      benchmarkBars: benchmarkDates.length,
      benchmarkHistoryBarsLoaded: benchmarkHistory.length,
      historyBarsRequested: historyRequestBars,
      lookbackBars,
      warmupBarsRequested: warmupBars,
      warmupBarsAvailable: minimumWarmupBarsAvailable,
      benchmarkWarmupBarsAvailable: actualWarmupBars,
      minimumStockWarmupBarsAvailable: Math.min(...stockWarmupBarsAvailable),
      signalWindow: {
        from: benchmarkDates[0],
        to: benchmarkDates.at(-1),
        bars: portfolio.equityCurve?.length || 0,
        maximumBars: PORTFOLIO_BACKTEST_MAX_BARS
      },
      minimumStockBars: Math.min(...usableResults.map((item) => item.history.length)),
      maximumStockBars: Math.max(...usableResults.map((item) => item.history.length)),
      providerPolicy,
      partial
    },
    perSecurityReplay: replay.perSecurity.map((item) => ({
      code: item.code,
      name: item.name,
      historicalDataQuality: item.historicalDataQuality,
      historyBars: item.historyBars,
      sampleCount: item.sampleCount,
      matchedSignalCount: item.matchedSignalCount,
      rejectedSampleCount: item.rejectedSampleCount,
      pendingCount: item.pendingCount,
      rejections: item.rejections,
      pendingSignals: item.pendingSignals,
      validation: item.validation
    }))
  };
}

const SINGLE_STOCK_BACKTEST_MAX_BARS = 4000;

const SINGLE_STOCK_BACKTEST_WARMUP_BARS = 120;

function normalizeSingleBacktestDate(value) {
  const text = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return "";
  const parsed = Date.parse(`${text}T00:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === text
    ? text
    : "";
}

function singleStockBacktestLookbackBars(rawLookbackBars, startDate = "", now = new Date()) {
  const normalizedStartDate = normalizeSingleBacktestDate(startDate);
  if (normalizedStartDate) {
    const nowDate = now instanceof Date ? now : new Date(now);
    const safeNow = Number.isFinite(nowDate.getTime()) ? nowDate : new Date();
    const startTime = Date.parse(`${normalizedStartDate}T00:00:00Z`);
    const elapsedCalendarDays = Math.max(
      0,
      Math.ceil((safeNow.getTime() - startTime) / 86400000)
    );
    const estimatedTradingBars = Math.ceil(elapsedCalendarDays * 5 / 7);
    return Math.round(clamp(
      estimatedTradingBars + SINGLE_STOCK_BACKTEST_WARMUP_BARS,
      PORTFOLIO_BACKTEST_MAX_BARS,
      SINGLE_STOCK_BACKTEST_MAX_BARS
    ));
  }
  return Math.round(clamp(
    Number(rawLookbackBars) || PORTFOLIO_BACKTEST_MAX_BARS,
    PORTFOLIO_BACKTEST_MAX_BARS,
    SINGLE_STOCK_BACKTEST_MAX_BARS
  ));
}

function buildSingleStockTradeLedger(samples = [], options = {}) {
  const startingCapital = Math.max(1000, Number(options.startingCapital) || 200000);
  const positionPercent = clamp(Number(options.positionPercent ?? 100), 1, 100);
  const roundTripCostPercent = Math.max(0, Number(options.roundTripCostPercent) || 0);
  const ordered = (Array.isArray(samples) ? samples : [])
    .filter((sample) =>
      /^\d{4}-\d{2}-\d{2}$/.test(String(sample?.signalDate || "")) &&
      /^\d{4}-\d{2}-\d{2}$/.test(String(sample?.entryDate || "")) &&
      /^\d{4}-\d{2}-\d{2}$/.test(String(sample?.exitDate || "")) &&
      finiteOrNull(sample?.grossReturn) !== null
    )
    .sort((left, right) => {
      const entryOrder = String(left.entryDate).localeCompare(String(right.entryDate));
      return entryOrder || String(left.signalDate).localeCompare(String(right.signalDate));
    });
  let capital = startingCapital;
  let peakCapital = startingCapital;
  let maxDrawdownPercent = 0;
  let lastExitDate = "";
  let skippedOverlaps = 0;
  const trades = [];
  for (const sample of ordered) {
    const entryDate = String(sample.entryDate).slice(0, 10);
    const exitDate = String(sample.exitDate).slice(0, 10);
    if (lastExitDate && entryDate <= lastExitDate) {
      skippedOverlaps += 1;
      continue;
    }
    const grossReturnPercent = Number(sample.grossReturn);
    const netReturnPercent = finiteOrNull(sample.netReturn) !== null
      ? Number(sample.netReturn)
      : grossReturnPercent - roundTripCostPercent;
    const allocatedCapital = capital * positionPercent / 100;
    const profitAmount = allocatedCapital * netReturnPercent / 100;
    capital += profitAmount;
    peakCapital = Math.max(peakCapital, capital);
    const drawdownPercent = peakCapital > 0
      ? ((capital / peakCapital) - 1) * 100
      : 0;
    maxDrawdownPercent = Math.min(maxDrawdownPercent, drawdownPercent);
    trades.push({
      sequence: trades.length + 1,
      strategyId: String(sample.strategyId || ""),
      strategyIds: [...new Set(
        (Array.isArray(sample.strategyIds) ? sample.strategyIds : [sample.strategyId])
          .map((item) => String(item || "").trim())
          .filter(Boolean)
      )],
      entryPriceSource: sample.entryPriceSource === "custom_limit_price"
        ? "custom_limit_price"
        : "next_market_open",
      signalDate: String(sample.signalDate).slice(0, 10),
      entryDate,
      exitDate,
      entryPrice: finiteOrNull(sample.entryPrice),
      exitPrice: finiteOrNull(sample.exitPrice),
      grossReturnPercent: Number(grossReturnPercent.toFixed(4)),
      netReturnPercent: Number(netReturnPercent.toFixed(4)),
      benchmarkReturnPercent: finiteOrNull(sample.benchmarkReturn) !== null
        ? Number(Number(sample.benchmarkReturn).toFixed(4))
        : null,
      excessReturnPercent: finiteOrNull(sample.excessReturn) !== null
        ? Number(Number(sample.excessReturn).toFixed(4))
        : null,
      maxAdverseExcursionPercent: finiteOrNull(sample.maxAdverseExcursion) !== null
        ? Number(Number(sample.maxAdverseExcursion).toFixed(4))
        : null,
      positionPercent: Number(positionPercent.toFixed(2)),
      profitAmount: Number(profitAmount.toFixed(2)),
      endingCapital: Number(capital.toFixed(2)),
      cumulativeReturnPercent: Number((((capital / startingCapital) - 1) * 100).toFixed(4)),
      drawdownPercent: Number(drawdownPercent.toFixed(4))
    });
    lastExitDate = exitDate;
  }
  const profitableTrades = trades.filter((trade) => trade.netReturnPercent > 0).length;
  const losingTrades = trades.filter((trade) => trade.netReturnPercent < 0).length;
  const flatTrades = trades.length - profitableTrades - losingTrades;
  return {
    trades,
    summary: {
      startingCapital: Number(startingCapital.toFixed(2)),
      endingCapital: Number(capital.toFixed(2)),
      totalProfitAmount: Number((capital - startingCapital).toFixed(2)),
      totalNetReturnPercent: Number((((capital / startingCapital) - 1) * 100).toFixed(4)),
      positionPercent: Number(positionPercent.toFixed(2)),
      roundTripCostPercent: Number(roundTripCostPercent.toFixed(4)),
      tradeCount: trades.length,
      profitableTrades,
      losingTrades,
      flatTrades,
      winRatePercent: trades.length
        ? Number((profitableTrades / trades.length * 100).toFixed(3))
        : 0,
      maxDrawdownPercent: Number(maxDrawdownPercent.toFixed(4)),
      skippedOverlaps
    }
  };
}

function runBacktest(input, serviceSettings = {}, options = {}, runtime = {}) {
  return serviceRuntime.run("single", semanticKey([input, serviceSettings, options]), runtime, () => executeBacktest(input, serviceSettings, options));
}

async function executeBacktest(input, serviceSettings = {}, options = {}) {
  const backtestNow = new Date();
  const pendingBarAllowance = incompleteBacktestBarAllowance(backtestNow);
  const security = await resolveBacktestSecurity(input);

  const rawStartDate = String(options?.startDate || "").trim();
  const requestedStartDate = normalizeSingleBacktestDate(rawStartDate);
  if (rawStartDate && !requestedStartDate) {
    throw new Error("回测起始日期格式无效，请重新选择日期");
  }
  const today = displayDate(todayInShanghai());
  if (requestedStartDate && requestedStartDate > today) {
    throw new Error("回测起始日期不能晚于今天");
  }
  const rawCustomEntryPrice = options?.customEntryPrice;
  const hasCustomEntryPrice = rawCustomEntryPrice !== "" &&
    rawCustomEntryPrice !== null &&
    rawCustomEntryPrice !== undefined;
  const customEntryPrice = hasCustomEntryPrice ? Number(rawCustomEntryPrice) : null;
  if (hasCustomEntryPrice && (!Number.isFinite(customEntryPrice) || customEntryPrice <= 0)) {
    throw new Error("自定义买入价必须是大于0的有效价格");
  }

  const serviceBacktestSettings = mergeBacktestSettings(
    serviceSettings,
    options?.settings
  );

  const verifiedStrategyIds = [...new Set(
    (Array.isArray(options?.signalStrategyIds)
      ? options.signalStrategyIds
      : Array.isArray(options?.strategyContext?.strategyIds)
        ? options.strategyContext.strategyIds
        : [])
      .map((item) => String(item || "").trim())
      .filter(Boolean)
  )];
  const verifiedStrategyLibrary = new Set(
    strategyDefinitions().map((item) => item.id)
  );
  const invalidVerifiedStrategyIds = verifiedStrategyIds.filter(
    (id) => !verifiedStrategyLibrary.has(id)
  );
  if (invalidVerifiedStrategyIds.length) {
    throw new Error(
      `回测请求包含未知策略：${invalidVerifiedStrategyIds.join("、")}`
    );
  }
  const usesVerifiedSignalStrategy = verifiedStrategyIds.length > 0;
  const requiredAmountWindow = backtestAmountWindow(verifiedStrategyIds);
  const requiresAmount = requiredAmountWindow > 0;

  const safeLookbackBars = singleStockBacktestLookbackBars(
    options.lookbackBars,
    requestedStartDate
  );
  const requestedBenchmarks = Number(options.benchmarks) || 2;
  const benchmarkSecurity =
    options.benchmark === "szzs"
      ? { code: "000001", secid: "1.000001", thscode: "000001.SH", assetType: "index" }
      : options.benchmark === "hs300"
        ? { code: "000300", secid: "1.000300", thscode: "000300.SH", assetType: "index" }
        : { code: "000985", secid: "1.000985", thscode: "000985.SH", assetType: "index" };
  const selectedIds = Array.isArray(serviceBacktestSettings.selectedStrategies)
    ? serviceBacktestSettings.selectedStrategies
    : [];
  const strategyIds = [...new Set([...selectedIds, "riskVeto"])]
    .filter(Boolean);
  const minProjectedNetEdgePercent = clamp(
    finiteOrDefault(serviceBacktestSettings.minProjectedNetEdgePercent, 0.2),
    -5,
    10
  );
  const minExpectancyPoints = clamp(
    finiteOrDefault(serviceBacktestSettings.minExpectancyPoints, 0.2),
    -5,
    8
  );
  const minHistorySamples = Number.isFinite(Number(options.minSamples))
    ? Math.max(8, Math.round(Number(options.minSamples)))
    : Math.max(8, Math.round(Number(serviceBacktestSettings.minSamples || 8)));
  const commissionBps = clamp(finiteOrDefault(serviceBacktestSettings.commissionBps, 7), 0, 60);
  const slippageBps = clamp(finiteOrDefault(serviceBacktestSettings.slippageBps, 2), 0, 60);
  const expectedCostPercent = (roundTripBps({ ...DEFAULT_COSTS, commissionBps, slippageBps })) / 100;

  const [historyResult, benchmarkResult] = await Promise.allSettled([
    loadBacktestHistory(
      security,
      serviceBacktestSettings,
      safeLookbackBars + pendingBarAllowance,
      {},
      { requireAmount: requiresAmount, windowBars: requiredAmountWindow, signalFrom: requestedStartDate, minimumRows: safeLookbackBars, completedAt: backtestNow }
    ),
    loadBacktestHistory(
      benchmarkSecurity,
      serviceBacktestSettings,
      safeLookbackBars + pendingBarAllowance
    )
  ]);
  if (historyResult.status === "rejected") {
    const detail = historyResult.reason instanceof Error
      ? historyResult.reason.message
      : String(historyResult.reason || "未知数据源错误");
    throw new Error(`个股历史数据加载失败：${detail}`);
  }
  if (benchmarkResult.status === "rejected") {
    const detail = benchmarkResult.reason instanceof Error
      ? benchmarkResult.reason.message
      : String(benchmarkResult.reason || "未知数据源错误");
    throw new Error(`基准历史数据加载失败：${detail}`);
  }
  const completedThrough = completedBacktestDate(backtestNow, benchmarkResult.value);
  const history = completedBacktestRows(historyResult.value, completedThrough, safeLookbackBars);
  const benchmarkHistory = completedBacktestRows(benchmarkResult.value, completedThrough, safeLookbackBars);
  if (!history.length || history.length < 80) {
    throw new Error("历史数据不足，无法进行回测。请扩大历史时间窗口后重试");
  }
  const signalFrom = requestedStartDate || String(
    history[Math.max(0, history.length - PORTFOLIO_BACKTEST_MAX_BARS)]?.date || ""
  ).slice(0, 10);
  const signalTo = String(history.at(-1)?.date || "").slice(0, 10);
  let requiredCalendarCoverage = null;
  if (requiresAmount) {
    if (history.length < safeLookbackBars) throw new Error(`回测数据不足：个股完整收盘窗口要求${safeLookbackBars}根，实际仅${history.length}根，不能把窗口不足解释为0信号`);
    if (benchmarkHistory.length < safeLookbackBars) throw new Error(`回测数据不足：基准请求窗口${safeLookbackBars}根，实际仅${benchmarkHistory.length}根，不能把日历不足解释为0信号`);
    const firstSignalIndex = history.findIndex(row => row.date >= signalFrom);
    if (firstSignalIndex < 0) throw new Error("回测数据不足：请求信号区间没有个股日线");
    const requiredStockRows = history.slice(Math.max(0, firstSignalIndex - requiredAmountWindow + 1));
    const from = requiredStockRows[0].date, to = requiredStockRows.at(-1).date;
    const requiredMarketRows = benchmarkHistory.filter(row => row.date >= from && row.date <= to);
    const marketDates = new Set(requiredMarketRows.map(row => row.date));
    const stockDates = new Set(requiredStockRows.map(row => row.date));
    const missingBenchmark = requiredStockRows.filter(row => !marketDates.has(row.date));
    const missingStock = requiredMarketRows.filter(row => !stockDates.has(row.date));
    if (missingBenchmark.length || missingStock.length) throw new Error(`回测数据不足：信号与预热日历不齐，基准缺${missingBenchmark.length}日、个股缺${missingStock.length}日；首个缺口${missingBenchmark[0]?.date || missingStock[0]?.date}，不能把缺页解释为0信号`);
    requiredCalendarCoverage = { from, to, stockDays:requiredStockRows.length, benchmarkDays:requiredMarketRows.length, matched:true };
  }
  const backtestRange = {
    requestedFrom: requestedStartDate,
    signalFrom,
    signalTo,
    historyFrom: String(history[0]?.date || "").slice(0, 10),
    historyTo: signalTo,
    historyBars: history.length
  };

  const toPercentReturn = (rows, bars) => {
    if (!Array.isArray(rows) || rows.length <= bars) return null;
    const rightIndex = rows.length - 1;
    const leftIndex = rows.length - 1 - bars;
    const right = Number(rows[rightIndex]?.close);
    const left = Number(rows[leftIndex]?.close);
    return Number.isFinite(right) && Number.isFinite(left) && right > 0 && left > 0
      ? Number((((right / left) - 1) * 100).toFixed(2))
      : null;
  };
  const benchmarkReturns = {
    r1: toPercentReturn(benchmarkHistory, 1),
    r3: toPercentReturn(benchmarkHistory, 3),
    r5: toPercentReturn(benchmarkHistory, 5),
    spanBars: Math.min(requestedBenchmarks, benchmarkHistory.length)
  };

  if (usesVerifiedSignalStrategy) {
    const strategyName = String(
      options?.strategyContext?.strategyName ||
      options?.signalStrategyName ||
      "已验证策略"
    ).trim();
    const strategyId = String(
      options?.strategyContext?.strategyId ||
      (verifiedStrategyIds.length > 1 ? "optimized_strategy_vote" : verifiedStrategyIds[0])
    ).trim();
    const minimumVotes = Math.max(
      1,
      Math.min(
        verifiedStrategyIds.length,
        Math.round(Number(options?.strategyContext?.minimumVotes) ||
          (verifiedStrategyIds.length > 1 ? 2 : 1))
      )
    );
    const replayOptions = {
      strategyId,
      strategyName,
      minimumVotes,
      horizonDays: 5,
      cooldownDays: 5,
      minSamples: minHistorySamples,
      minOutOfSampleSamples: Math.max(6, Math.ceil(minHistorySamples * 0.3)),
      minIndependentSignalDays: minHistorySamples,
      minWalkForwardFoldSamples: Math.max(2, Math.min(10, Math.floor(minHistorySamples / 3))),
      walkForwardFolds: 4,
      minWinRate: 45,
      minAverageReturn: minProjectedNetEdgePercent,
      minReturnLowerBound: 0,
      maxDrawdown: -22,
      roundTripCostBps: roundTripBps({ ...DEFAULT_COSTS, commissionBps, slippageBps }),
      outOfSampleRatio: 0.3,
      maxSingleStockShare: 1,
      signalFrom,
      signalTo,
      customEntryPrice
    };
    const { replay, replaysById } = await buildSingleStockReplaysInWorker(
      verifiedStrategyIds,
      security,
      history,
      benchmarkHistory,
      replayOptions
    );
    const validation = replay.validation || {};
    const outOfSample = validation.outOfSample || {};
    const rawWalkForwardValidation = validation.walkForward || {
      available: false,
      accepted: false,
      reason: "走步验证证据未返回",
      folds: []
    };
    const walkForwardValidation = {
      ...rawWalkForwardValidation,
      foldPassRate: Number(rawWalkForwardValidation.passRate || 0),
      oosSampleCount: Number(outOfSample.sampleCount || 0),
      oosWinRate5: outOfSample.winRate,
      oosProjectedNetEdge: outOfSample.averageReturn,
      oosWorstMdd5: outOfSample.maxDrawdown,
      folds: (rawWalkForwardValidation.folds || []).map((fold) => ({
        ...fold,
        testStart: fold.testRange?.from || "",
        testEnd: fold.testRange?.to || "",
        oosProjectedNetEdge: fold.testAverageReturn
      }))
    };
    const tradeSamples = Number(validation.sampleCount || 0);
    const averageGrossReturn = finiteOrNull(validation.averageGrossReturn) ?? 0;
    const averageNetReturn = finiteOrNull(validation.averageReturn) ?? 0;
    const medianReturn = finiteOrNull(validation.medianReturn) ?? 0;
    const winRate = finiteOrNull(validation.winRate) ?? 0;
    const maxDrawdown = finiteOrNull(validation.maxDrawdown) ?? 0;
    const accepted = validation.accepted === true;
    const metrics = {
      totalSignals: tradeSamples + Number(validation.untradeableCount || 0),
      replayableSignals: tradeSamples,
      untradeableSignals: Number(validation.untradeableCount || 0),
      winRate5: Number(winRate.toFixed(3)),
      averageR5: Number(averageGrossReturn.toFixed(3)),
      medianR5: Number(medianReturn.toFixed(3)),
      expectancy5: Number(averageNetReturn.toFixed(3)),
      projectedNetEdge: Number(averageNetReturn.toFixed(3)),
      worstMdd5: Number(maxDrawdown.toFixed(3)),
      avgExcess5: Number(Number(validation.averageExcessReturn || 0).toFixed(3)),
      averageReturnLowerBound95: validation.averageReturnLowerBound95,
      walkForwardAvailable: walkForwardValidation.available === true,
      walkForwardAccepted: walkForwardValidation.accepted === true,
      walkForwardPassRate: Number(walkForwardValidation.passRate || 0),
      oosSampleCount: Number(outOfSample.sampleCount || 0),
      oosWinRate5: outOfSample.winRate,
      oosExpectancy5: outOfSample.averageReturn,
      oosProjectedNetEdge: outOfSample.averageReturn,
      oosWorstMdd5: outOfSample.maxDrawdown,
      overfitRisk: walkForwardValidation.overfitRisk || "unknown",
      degradationPercent: Number(walkForwardValidation.degradationPercent || 0),
      accepted,
      passReason: accepted
        ? "所选策略在该股票的历史回放、样本外和走步验证均通过"
        : validation.reason || "所选策略在该股票上的样本或稳定性未达标"
    };
    const historicalSamplePath = buildSequentialSamplePath(
      (replay.samples || []).map((sample) => ({
        entryDate: sample.entryDate,
        exitDate: sample.exitDate,
        node: 0,
        r5: sample.grossReturn
      })),
      {
        startingCapital: 200000,
        positionPercent: clamp(
          Number(serviceBacktestSettings.maxPositionPercent ?? 100),
          1,
          100
        ),
        roundTripCostPercent: expectedCostPercent
      }
    );
    const ledgerOptions = {
      startingCapital: 200000,
      positionPercent: clamp(
        Number(serviceBacktestSettings.maxPositionPercent ?? 100),
        1,
        100
      ),
      roundTripCostPercent: expectedCostPercent
    };
    const tradeLedger = buildSingleStockTradeLedger(replay.samples || [], ledgerOptions);
    const strategyDefinitionById = new Map(
      strategyDefinitions().map((definition) => [definition.id, definition])
    );
    const strategyBreakdown = verifiedStrategyIds.map((id) => {
      const definition = strategyDefinitionById.get(id);
      const singleReplay = verifiedStrategyIds.length === 1 ? replay : replaysById[id];
      const singleLedger = buildSingleStockTradeLedger(
        singleReplay.samples || [],
        ledgerOptions
      );
      const singleValidation = singleReplay.validation || {};
      return {
        strategyId: id,
        strategyName: String(definition?.name || id),
        matchedSignals: Number(singleReplay.matchedSignalCount || 0),
        replayableSignals: Number(singleReplay.samples?.length || 0),
        pendingSignals: Number(singleReplay.pendingCount || 0),
        untradeableSignals: Number(singleReplay.untradeableCount || 0),
        averageNetReturnPercent: Number(Number(singleValidation.averageReturn || 0).toFixed(4)),
        ...singleLedger.summary
      };
    });
    metrics.tradeCount = tradeLedger.summary.tradeCount;
    metrics.profitableTrades = tradeLedger.summary.profitableTrades;
    metrics.losingTrades = tradeLedger.summary.losingTrades;
    metrics.totalNetReturnPercent = tradeLedger.summary.totalNetReturnPercent;
    metrics.totalProfitAmount = tradeLedger.summary.totalProfitAmount;
    metrics.winRatePercent = tradeLedger.summary.winRatePercent;
    metrics.accountMaxDrawdownPercent = tradeLedger.summary.maxDrawdownPercent;
    metrics.sequentialSettledSamples = historicalSamplePath.points.length;
    metrics.overlappingSamplesSkipped = historicalSamplePath.skippedOverlaps;
    const backtestExecutionReadiness = buildBacktestExecutionReadinessFromMetrics(
      metrics,
      {
        minHistorySamples,
        minProjectedNetEdgePercent,
        minExpectancyPoints
      }
    );
    return {
      source: "verified strategy signal replay",
      generatedAt: new Date().toISOString(),
      lookbackBars: safeLookbackBars,
      range: backtestRange,
      universe: { pointInTime: false, survivorBias: true },
      costModel: { ...DEFAULT_COSTS, commissionBps, slippageBps },
      dataCoverage: {
        historicalDataQuality: replay.historicalDataQuality,
        amountRequired: requiresAmount,
        requiredPositiveAmountWindow: requiredAmountWindow,
        requestedCalendarCoverage: requiredCalendarCoverage,
        requestedHistoryBars: safeLookbackBars,
        stock: { source: history.dataSource || "provider-history", bars: history.length, from: history[0]?.date || "", to: history.at(-1)?.date || "", amountPresentBars: history.filter(row => row.amount !== null && row.amount !== undefined && row.amount !== "" && Number.isFinite(Number(row.amount)) && Number(row.amount) >= 0).length, provenance: history.provenance || null },
        benchmark: { source: benchmarkHistory.dataSource || "provider-history", bars: benchmarkHistory.length, from: benchmarkHistory[0]?.date || "", to: benchmarkHistory.at(-1)?.date || "", amountRequired: false },
        note: "根数与所需量额字段覆盖；不等于官方交易日历、证券状态或历史限价完整验证。"
      },
      entryPriceMode: customEntryPrice
        ? "custom_limit_price"
        : "next_market_open",
      customEntryPrice,
      backtestMode: "verified_signal_strategy",
      strategyEngine: "verified-signal-v2",
      strategyMode: verifiedStrategyIds.length > 1
        ? "multi_strategy_vote"
        : "single_verified_strategy",
      strategyVersion: String(options?.strategyContext?.strategyVersion || "robust-v2"),
      minimumVotes,
      security: {
        code: security.code,
        name: security.name,
        secid: security.secid,
        thscode: security.thscode
      },
      strategyIds: verifiedStrategyIds,
      strategyContext: {
        strategyEngine: "verified-signal-v2",
        strategyId: replay.id,
        strategyName: replay.name,
        strategyIds: verifiedStrategyIds,
        componentNames: replay.componentNames,
        minimumVotes,
        voteRule: replay.voteRule,
        rulesSource: "strategy-signal-engine robust-v2"
      },
      strategyProfile: safeBacktestStrategyProfile(
        serviceBacktestSettings,
        verifiedStrategyIds
      ),
      metrics,
      nodeStats: [],
      rawStats: replay,
      benchmarkReturns,
      trades: tradeLedger.trades,
      profitSummary: tradeLedger.summary,
      strategyBreakdown,
      historicalSamplePath,
      walkForwardValidation,
      tradeExecutionReadiness: backtestExecutionReadiness,
      executionReadiness: backtestExecutionReadiness
    };
  }

  const externalSnapshots = options?.externalFactorSnapshots && typeof options.externalFactorSnapshots === "object"
    ? options.externalFactorSnapshots
    : null;
  const historicalStats = await buildHistoricalStrategyStatsInWorker(
    history,
    security.code,
    security.name,
    strategyIds,
    benchmarkHistory,
    { includeSamples: true, roundTripCostBps: 0, ...(externalSnapshots ? { externalSnapshots } : {}) }
  );
  const combination = Array.isArray(historicalStats?.stats)
    ? historicalStats.stats.find((item) => item?.id === "currentCombination")
    : null;
  const walkForwardValidation = buildWalkForwardValidationFromSamples(
    historicalStats?.combinationSamples,
    {
      expectedCostPercent,
      minProjectedNetEdgePercent,
      minExpectancyPoints,
      minSamples: minHistorySamples
    }
  );
  const {
    combinationSamples: _combinationSamples,
    ...publicHistoricalStats
  } = historicalStats;

  const n5 = finiteOrNull(combination?.n5) ?? 0;
  const tradeSamples = n5;
  const avgR5 = finiteOrNull(combination?.average5);
  const medianR5 = finiteOrNull(combination?.median5);
  const winRate5 = finiteOrNull(combination?.winRate5);
  const worstMdd5 = finiteOrNull(combination?.worstMdd5);
  const avgExcess5 = finiteOrNull(combination?.averageExcess5);
  const expectancy5 = n5 > 0 && avgR5 !== null ? avgR5 : null;
  const projectedNetEdge = expectancy5 !== null ? expectancy5 - expectedCostPercent : null;
  const edgePass = projectedNetEdge !== null && projectedNetEdge >= minProjectedNetEdgePercent;
  const expectancyPass = expectancy5 !== null && expectancy5 >= minExpectancyPoints;
  const samplePass = tradeSamples >= minHistorySamples;
  const maxDdOk = worstMdd5 !== null && worstMdd5 > -22;
  const accepted =
    samplePass &&
    edgePass &&
    expectancyPass &&
    maxDdOk &&
    walkForwardValidation.accepted;

  const nodeSummary = (historicalStats.nodeStats || []).map((node) => ({
    node: node.node,
    sampleCount: Number(node.sampleCount || 0),
    winRate5: finiteOrNull(node.winRate5) ?? 0,
    average5: finiteOrNull(node.average5) ?? 0,
    averageExcess5: finiteOrNull(node.averageExcess5) ?? 0
  }));
  const stats = {
    source: "historical backtest",
    generatedAt: new Date().toISOString(),
    lookbackBars: safeLookbackBars,
    strategyIds,
    security: {
      code: security.code,
      name: security.name,
      secid: security.secid,
      thscode: security.thscode
    },
    metrics: {
      totalSignals: Number(historicalStats.totalEvents || 0),
      replayableSignals: tradeSamples,
      untradeableSignals: Number(historicalStats.untradeableCount || 0),
      winRate5: winRate5 === null ? null : Number(winRate5.toFixed(3)),
      averageR5: avgR5 === null ? null : Number(avgR5.toFixed(3)),
      medianR5: medianR5 === null ? null : Number(medianR5.toFixed(3)),
      expectancy5: expectancy5 === null ? null : Number(expectancy5.toFixed(3)),
      projectedNetEdge: projectedNetEdge === null ? null : Number(projectedNetEdge.toFixed(3)),
      worstMdd5: worstMdd5 === null ? null : Number(worstMdd5.toFixed(3)),
      avgExcess5: avgExcess5 === null ? null : Number(avgExcess5.toFixed(3)),
      walkForwardAvailable: walkForwardValidation.available,
      walkForwardAccepted: walkForwardValidation.accepted,
      walkForwardPassRate: walkForwardValidation.foldPassRate,
      oosSampleCount: walkForwardValidation.oosSampleCount,
      oosWinRate5: walkForwardValidation.oosWinRate5,
      oosExpectancy5: walkForwardValidation.oosExpectancy5,
      oosProjectedNetEdge: walkForwardValidation.oosProjectedNetEdge,
      oosWorstMdd5: walkForwardValidation.oosWorstMdd5,
      overfitRisk: walkForwardValidation.overfitRisk,
      degradationPercent: walkForwardValidation.degradationPercent,
      accepted,
      passReason: accepted
        ? "满足回测门槛"
        : [
            tradeSamples >= minHistorySamples ? "" : `样本不足：${tradeSamples}/${minHistorySamples}`,
            edgePass ? "" : `期望净值不足：${projectedNetEdge === null ? "--" : `${projectedNetEdge.toFixed(2)}%`}`,
            expectancyPass ? "" : `期望值不足：${expectancy5 === null ? "--" : expectancy5.toFixed(2)}`,
            maxDdOk ? "" : `最差回撤${worstMdd5 === null ? "缺失" : `过深：${worstMdd5.toFixed(2)}%`}`,
            walkForwardValidation.accepted ? "" : walkForwardValidation.reason
          ].filter(Boolean).join("；") || "不满足回测条件"
    },
    nodeStats: nodeSummary,
    rawStats: publicHistoricalStats
  };

  const historicalSamplePath = buildSequentialSamplePath(
    historicalStats?.combinationSamples,
    {
      startingCapital: 200000,
      positionPercent: clamp(Number(serviceBacktestSettings.maxPositionPercent ?? 100), 1, 100),
      roundTripCostPercent: expectedCostPercent
    }
  );
  stats.metrics.sequentialSettledSamples = historicalSamplePath.points.length;
  stats.metrics.overlappingSamplesSkipped = historicalSamplePath.skippedOverlaps;

  const backtestExecutionReadiness = buildBacktestExecutionReadinessFromMetrics(
    stats.metrics,
    {
      minHistorySamples,
      minProjectedNetEdgePercent,
      minExpectancyPoints
    }
  );

  return {
    ...stats,
    benchmarkReturns,
    historicalSamplePath,
    walkForwardValidation,
    tradeExecutionReadiness: backtestExecutionReadiness,
    executionReadiness: backtestExecutionReadiness
  };
}

module.exports = {
  THS_BASE,
  EAST_QUOTE,
  EAST_HISTORY,
  marketSourceHealth,
  strategyDefinitions,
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
  trendThsLane,
  eastmoneyKlineRow,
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
  buildBacktestExecutionReadinessFromMetrics,
  summarizeWalkForwardSamples,
  buildWalkForwardValidationFromSamples,
  displayDate,
  todayInShanghai,
  finiteOrNull,
  buildHistoricalStrategyStatsInWorker,
  buildSingleStockReplaysInWorker,
  dailyBarCalendar,
  buildSequentialSamplePath,
  loadBacktestHistory,
  buildPortfolioBacktestInWorker,
  sanitizeBacktestSettingOverrides,
  mergeBacktestSettings,
  safeBacktestStrategyProfile,
  incompleteBacktestBarAllowance,
  runPortfolioBacktest,
  normalizeSingleBacktestDate,
  singleStockBacktestLookbackBars,
  buildSingleStockTradeLedger,
  runBacktest
};

Object.defineProperties(module.exports, {
  chainShouldStop: { enumerable: true, configurable: true, get: () => _providers.chainShouldStop, set: (fn) => { _providers.chainShouldStop = fn; } },
  tencentHistory: { enumerable: true, configurable: true, get: () => _providers.tencentHistory, set: (fn) => { _providers.tencentHistory = fn; } },
  sinaKline: { enumerable: true, configurable: true, get: () => _providers.sinaKline, set: (fn) => { _providers.sinaKline = fn; } }
});
