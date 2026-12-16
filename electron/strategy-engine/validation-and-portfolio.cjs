"use strict";

const { isOpeningLimitUpEntry, isClosingLimitDownExit } = require("../price-limit-rules.cjs");
const { intervalPriceBasisIssue } = require("../quant-history-safety.cjs");
const fieldRules = require("../strategy-field-rules.cjs");
const {
  finite,
  clamp,
  round,
  roundNullable,
  lowerBoundPasses,
  average,
  median,
  standardDeviation,
  cmpAscii,
  dailyPortfolioReturns,
  normalizeDate
} = require("./math-and-series.cjs");
const { featureSnapshot, buildFeatureTimeline } = require("./features.cjs");
const { STRATEGY_DEFINITION_BY_ID } = require("./definitions.cjs");

function wilsonInterval(wins, total, z = 1.96) {
  if (!total) return null;
  const ratio = wins / total;
  const denominator = 1 + (z * z) / total;
  const center = (ratio + (z * z) / (2 * total)) / denominator;
  const margin =
    (z * Math.sqrt((ratio * (1 - ratio)) / total + (z * z) / (4 * total * total))) /
    denominator;
  return [
    round(Math.max(0, (center - margin) * 100), 2),
    round(Math.min(100, (center + margin) * 100), 2)
  ];
}

function sequenceMaxDrawdown(returns) {
  let equity = 1;
  let peak = 1;
  let worst = 0;
  for (const value of returns.filter(Number.isFinite)) {
    equity *= Math.max(0, 1 + value / 100);
    peak = Math.max(peak, equity);
    const drawdown = peak > 0 ? ((equity / peak) - 1) * 100 : -100;
    worst = Math.min(worst, drawdown);
  }
  return worst;
}

function summarizeSamples(samples) {
  const usable = samples
    .filter((sample) => finite(sample?.netReturn))
    .sort((left, right) =>
      `${left.signalDate}:${left.code}`.localeCompare(`${right.signalDate}:${right.code}`)
    );
  const netReturns = usable.map((sample) => Number(sample.netReturn));
  const grossReturns = usable.map((sample) => Number(sample.grossReturn)).filter(Number.isFinite);
  const excessReturns = usable
    .filter(
      (sample) =>
        sample.excessReturn !== null &&
        sample.excessReturn !== undefined &&
        sample.excessReturn !== "" &&
        Number.isFinite(Number(sample.excessReturn))
    )
    .map((sample) => Number(sample.excessReturn));
  const wins = netReturns.filter((value) => value > 0).length;
  const adverse = usable
    .map((sample) => Number(sample.maxAdverseExcursion))
    .filter(Number.isFinite);
  const dailyReturns = dailyPortfolioReturns(usable);
  const maxDrawdown = sequenceMaxDrawdown(
    dailyReturns.map((row) => Number(row.return))
  );
  const activeCohortMaxDrawdown = sequenceMaxDrawdown(
    dailyReturns.map((row) => Number(row.activeReturn))
  );
  const averageReturn = average(netReturns);
  // Keep the point estimate and confidence bound sample weighted. Cluster by
  // signal day and reduce effective degrees of freedom for overlapping holds.
  const clusters = new Map();
  for (const sample of usable) {
    const key = normalizeDate(sample.signalDate);
    const group = clusters.get(key) || [];
    group.push(sample); clusters.set(key, group);
  }
  const horizons = usable.map(sample => {
    const days = (Date.parse(sample.exitDate) - Date.parse(sample.entryDate)) / 86400000 + 1;
    return finite(sample.holdingTradingDays) ? Math.max(1, Number(sample.holdingTradingDays)) : Number.isFinite(days) ? Math.max(1, days) : 1;
  });
  const overlapHorizon = average(horizons) || 1;
  const effectiveIndependentSamples = Math.floor(clusters.size / overlapHorizon);
  const degreesOfFreedom = effectiveIndependentSamples - 1;
  const criticalValues = [null, 6.314, 2.920, 2.353, 2.132, 2.015, 1.943, 1.895, 1.860, 1.833, 1.812];
  const critical = degreesOfFreedom <= 10 ? criticalValues[degreesOfFreedom] : degreesOfFreedom <= 20 ? 1.812 : degreesOfFreedom <= 30 ? 1.725 : degreesOfFreedom <= 60 ? 1.697 : degreesOfFreedom <= 120 ? 1.671 : 1.658;
  const clusterScoreSquared = [...clusters.values()].reduce((sum, group) => sum + group.reduce((score, sample) => score + Number(sample.netReturn) - averageReturn, 0) ** 2, 0);
  // C-06：持有期重叠只通过 effectiveIndependentSamples（自由度）折减一次。
  // 旧式 SE 在信号日聚类之外又乘了 √H，等于对同一份重叠重复惩罚两遍，
  // 与对外文案「信号日聚类标准误，按平均持有期折减自由度」不符，也让下限虚低。
  // 这里保留聚类稳健标准误（CR1 形式：G/(G-1) × Σ 簇内离差平方和 / n），
  // 自由度仍由 effectiveIndependentSamples 承担。
  const standardError = clusters.size > 1 ? Math.sqrt(clusters.size / (clusters.size - 1) * clusterScoreSquared) / usable.length : null;
  const averageReturnLowerBound95 = effectiveIndependentSamples >= 2 && Number.isFinite(standardError)
    ? averageReturn - critical * standardError : null;
  const grossProfit = netReturns
    .filter((value) => value > 0)
    .reduce((total, value) => total + value, 0);
  const grossLoss = Math.abs(
    netReturns
      .filter((value) => value < 0)
      .reduce((total, value) => total + value, 0)
  );
  const first = usable[0];
  const last = usable.at(-1);
  return {
    sampleCount: usable.length,
    winCount: wins,
    lossCount: netReturns.filter(value => value < 0).length,
    flatCount: netReturns.filter(value => value === 0).length,
    winRate: usable.length ? round((wins / usable.length) * 100, 2) : null,
    winRateInterval95: wilsonInterval(wins, usable.length),
    averageReturn: round(averageReturn),
    averageReturnPct: round(averageReturn),
    averageGrossReturn: round(average(grossReturns)),
    medianReturn: round(median(netReturns)),
    returnVolatility: round(standardDeviation(netReturns)),
    averageReturnLowerBound95: roundNullable(averageReturnLowerBound95),
    profitFactor:
      grossLoss > 0
        ? round(grossProfit / grossLoss)
        : null,
    profitFactorStatus: grossLoss > 0 ? "finite" : grossProfit > 0 ? "no_losses" : "no_profit_or_loss",
    maxDrawdown: round(maxDrawdown),
    maxDrawdownPct: round(maxDrawdown),
    activeCohortMaxDrawdown: round(activeCohortMaxDrawdown),
    independentSignalDays: dailyReturns.length,
    effectiveIndependentSamples,
    confidenceMethod: "样本等权均值；信号日聚类标准误，按平均持有期折减自由度；单侧95% Student-t下限",
    maxSameDayStockCount: dailyReturns.length
      ? Math.max(...dailyReturns.map((row) => row.stockCount))
      : 0,
    equityAggregation: "同一信号日股票等权聚合，按持有期分摊仓位后顺序复利（诊断近似）",
    worstTradeDrawdown: adverse.length ? round(Math.min(...adverse)) : null,
    benchmarkSampleCount: excessReturns.length,
    averageExcessReturn: round(average(excessReturns)),
    range:
      first && last
        ? { from: first.signalDate, to: last.signalDate }
        : { from: "", to: "" }
  };
}

function benchmarkCoverageForSummary(summary, label) {
  const sampleCount = Math.max(0, Number(summary?.sampleCount) || 0);
  const matchedSampleCount = Math.max(
    0,
    Math.min(sampleCount, Number(summary?.benchmarkSampleCount) || 0)
  );
  const missingSampleCount = Math.max(0, sampleCount - matchedSampleCount);
  const complete = sampleCount > 0 && missingSampleCount === 0;
  return {
    required: true,
    complete,
    sampleCount,
    matchedSampleCount,
    missingSampleCount,
    reason: complete
      ? `${label}基准可比交易完整：${matchedSampleCount}/${sampleCount}`
      : sampleCount > 0
        ? `${label}基准可比交易不足：${matchedSampleCount}/${sampleCount}，缺少 ${missingSampleCount} 笔，不能通过复核`
        : `${label}暂无可核对的交易样本`
  };
}

function matchedStrategyIdsForReplay(definition, feature) {
  if (definition.componentEvidence) return definition.componentEvidence(feature).filter(item => item.passed).map(item => item.id);
  const componentIds = Array.isArray(definition?.components) && definition.components.length
    ? definition.components
    : [definition?.id];
  const matchedIds = componentIds.filter((id) => {
    const component = STRATEGY_DEFINITION_BY_ID.get(id);
    return component?.matches?.(feature) === true;
  });
  return matchedIds.length
    ? [...new Set(matchedIds)]
    : [String(definition?.id || "selected_strategy")];
}

function replaySignalBase(definition, code, name, signal, feature) {
  const strategyId = String(definition?.id || "selected_strategy");
  const signalDate = String(signal?.date || "");
  return {
    sampleId: `${strategyId}:${code}:${signalDate}`,
    code,
    name,
    strategyId,
    strategyIds: matchedStrategyIdsForReplay(definition, feature),
    signalDate
  };
}

function replayStrategy(
  definition,
  code,
  name,
  history,
  benchmarkByDate,
  options,
  executionPolicy = {}
) {
  const samples = [];
  const rejectedSignals = [];
  const pendingSignals = [];
  let untradeableCount = 0;
  const untradeableReasons = {
    nextDayOnePriceLimitUp: 0,
    ...(executionPolicy.entryGapRule === true ? { entryGapOutOfRange: 0 } : {}),
    suspendedOrNoLiquidity: 0,
    customEntryPriceNotReached: 0,
    invalidPrice: 0,
    missingNextMarketDay: 0
  };
  const requireNextMarketDay = executionPolicy.requireNextMarketDay === true;
  const nextMarketDateByDate = executionPolicy.nextMarketDateByDate instanceof Map
    ? executionPolicy.nextMarketDateByDate
    : new Map();
  const featureTimeline = Array.isArray(executionPolicy.featureTimeline)
    ? executionPolicy.featureTimeline
    : buildFeatureTimeline(history, code, name, [...benchmarkByDate.values()]);
  const observationEndIndex = options.signalTo
    ? history.findLastIndex(row => row.date <= options.signalTo)
    : history.length - 1;
  let lastSignalIndex = -Infinity;
  let lastOccupiedExitIndex = -Infinity;
  const startIndex = Math.max(20, 1);
  const minimalSample = executionPolicy.minimalSample === true;
  const prematched = Array.isArray(executionPolicy.matchedIndices) ? executionPolicy.matchedIndices : null;
  const candidateCount = prematched ? prematched.length : Math.max(0, history.length - startIndex);
  for (let step = 0; step < candidateCount; step += 1) {
    const index = prematched ? prematched[step] : startIndex + step;
    const feature = featureTimeline
      ? featureTimeline[index]
      : featureSnapshot(history, index, code, name);
    if (!prematched && (history[index].isST === true || !feature || !definition.matches(feature))) continue;
    if (index - lastSignalIndex <= options.cooldownDays) continue;
    if (index < lastOccupiedExitIndex) continue;
    const signal = history[index];
    if (
      (options.signalFrom && signal.date < options.signalFrom) ||
      (options.signalTo && signal.date > options.signalTo)
    ) {
      continue;
    }
    const signalBase = minimalSample
      ? { signalDate: signal.date }
      : replaySignalBase(
        definition,
        code,
        name,
        signal,
        feature
      );
    if (!minimalSample) {
      signalBase.historicalStStatus = signal.isST === false ? "ordinary" : "unknown";
    }
    const entryIndex = index + 1;
    let exitIndex = entryIndex + Math.max(2, options.horizonDays) - 1;
    const entry = entryIndex <= observationEndIndex ? history[entryIndex] : undefined;
    while (exitIndex <= observationEndIndex && ((!finite(history[exitIndex].volume) || Number(history[exitIndex].volume) <= 0) ||
      isClosingLimitDownExit(history[exitIndex - 1]?.close, history[exitIndex], code, name))) exitIndex += 1;
    const exitRow = exitIndex <= observationEndIndex ? history[exitIndex] : undefined;
    const expectedEntryDate = requireNextMarketDay
      ? String(nextMarketDateByDate.get(signal.date) || "")
      : "";
    if (
      requireNextMarketDay &&
      (
        (expectedEntryDate && entry?.date !== expectedEntryDate) ||
        (!expectedEntryDate && Boolean(entry))
      )
    ) {
      untradeableCount += 1;
      untradeableReasons.missingNextMarketDay += 1;
      rejectedSignals.push({
        ...signalBase,
        entryDate: entry?.date || "",
        exitDate: exitRow?.date || "",
        expectedEntryDate,
        status: "rejected",
        reason: "missingNextMarketDay",
        reasonText: expectedEntryDate
          ? `信号后的下一主市场交易日 ${expectedEntryDate} 缺少可成交K线，按停牌或缺失行情剔除`
          : "无法从中证全指交易日历核对信号后的下一主市场交易日，按基准日历缺失剔除"
      });
      continue;
    }
    if (!entry) {
      pendingSignals.push({
        ...signalBase,
        entryDate: "",
        exitDate: "",
        status: "pending",
        reason: "pending_next_trading_day",
        reasonText: "信号已命中，尚未出现可观察的下一交易日，暂不计入收益"
      });
      continue;
    }
    let entryPrice = Number(entry.open);
    const nextDayOnePriceLimit = isOpeningLimitUpEntry(Number(signal.close), entry, code, name);
    if (nextDayOnePriceLimit) {
      untradeableCount += 1;
      untradeableReasons.nextDayOnePriceLimitUp += 1;
      rejectedSignals.push({
        ...signalBase,
        entryDate: entry.date,
        exitDate: exitRow?.date || "",
        status: "rejected",
        reason: "nextDayOnePriceLimitUp",
        reasonText: "信号次日开盘达到涨停价，无法证明开盘可成交"
      });
      continue;
    }
    // 可选执行规则（选股页历史参考使用）：次日竞价高开或低开过多时按规则放弃，不计收益。
    const gapRule = executionPolicy.entryGapRule === true ? fieldRules.entryGapOutOfRange(signal.close, entry.open) : null;
    if (gapRule) {
      untradeableCount += 1;
      untradeableReasons.entryGapOutOfRange += 1;
      rejectedSignals.push({
        ...signalBase,
        entryDate: entry.date,
        exitDate: exitRow?.date || "",
        status: "rejected",
        reason: "entryGapOutOfRange",
        reasonText: `信号次日开盘${gapRule.side === "high" ? "高开" : "低开"} ${round(Math.abs(gapRule.gapPercent), 2)}%，按“${fieldRules.ENTRY_GAP_TEXT}”放弃`
      });
      continue;
    }
    const nextDayNoLiquidity = !finite(entry.volume) || Number(entry.volume) <= 0;
    if (nextDayNoLiquidity) {
      untradeableCount += 1;
      untradeableReasons.suspendedOrNoLiquidity += 1;
      rejectedSignals.push({
        ...signalBase,
        entryDate: entry.date,
        exitDate: exitRow?.date || "",
        status: "rejected",
        reason: "suspendedOrNoLiquidity",
        reasonText: "信号次日无有效流动性，按停牌或不可成交剔除"
      });
      continue;
    }
    if (Number.isFinite(options.customEntryPrice) && options.customEntryPrice > 0) {
      const customEntryPrice = Number(options.customEntryPrice);
      const entryLow = Number(entry.low);
      const entryHigh = Number(entry.high);
      if (
        !Number.isFinite(entryLow) ||
        !Number.isFinite(entryHigh) ||
        customEntryPrice < entryLow ||
        customEntryPrice > entryHigh
      ) {
        untradeableCount += 1;
        untradeableReasons.customEntryPriceNotReached += 1;
        rejectedSignals.push({
          ...signalBase,
          entryDate: entry.date,
          exitDate: exitRow?.date || "",
          customEntryPrice,
          entryLow: Number.isFinite(entryLow) ? entryLow : null,
          entryHigh: Number.isFinite(entryHigh) ? entryHigh : null,
          status: "rejected",
          reason: "customEntryPriceNotReached",
          reasonText: `下一交易日价格区间未触达自定义买入价 ${customEntryPrice}`
        });
        continue;
      }
      entryPrice = customEntryPrice;
    }
    const entryEvidence = { entryDate: entry.date, entryPrice, roundTripCostBps: options.roundTripCostBps };
    const priceBasisIssue = intervalPriceBasisIssue(history, entryIndex, Math.min(exitIndex, observationEndIndex), code, name);
    if (priceBasisIssue) {
      pendingSignals.push({ ...signalBase, ...entryEvidence, exitDate: "", status: "pending",
        reason: "corporate_action_unresolved", priceBasisIssue,
        reasonText: "持有区间原始价格与涨跌幅或参考价不一致，缺少可核验的除权结算数据，收益不可结算" });
      lastSignalIndex = index;
      lastOccupiedExitIndex = Math.max(lastOccupiedExitIndex, Math.min(exitIndex, observationEndIndex));
      continue;
    }
    lastSignalIndex = index;
    if (!exitRow || (options.signalTo && exitRow.date > options.signalTo)) {
      pendingSignals.push({
        ...signalBase,
        ...entryEvidence,
        exitDate: "",
        status: "pending",
        reason: "pending_exit_horizon",
        reasonText: `信号已命中，但尚未走完${options.horizonDays}个交易日持有期，暂不计入收益`
      });
      lastOccupiedExitIndex = Math.max(lastOccupiedExitIndex, Math.min(exitIndex, observationEndIndex));
      continue;
    }
    const exitPrice = Number(exitRow.close);
    if (!entryPrice || !exitPrice) {
      untradeableCount += 1;
      untradeableReasons.invalidPrice += 1;
      rejectedSignals.push({
        ...signalBase,
        entryDate: entry.date,
        exitDate: exitRow.date,
        status: "rejected",
        reason: "invalidPrice",
        reasonText: "入场开盘价或退出收盘价无效，无法可靠计算收益"
      });
      continue;
    }
    lastOccupiedExitIndex = Math.max(lastOccupiedExitIndex, exitIndex);
    const grossReturn = ((exitPrice / entryPrice) - 1) * 100;
    const netReturn = grossReturn - options.roundTripCostBps / 100;
    let maxAdverseExcursion = null;
    if (!minimalSample) {
      let minLow = Infinity;
      for (let h = entryIndex; h <= exitIndex; h += 1) {
        const lowVal = Number(history[h].low);
        if (lowVal < minLow) minLow = lowVal;
      }
      maxAdverseExcursion = ((minLow / entryPrice) - 1) * 100;
    }
    const benchmarkEntry = benchmarkByDate.get(entry.date);
    const benchmarkExit = benchmarkByDate.get(exitRow.date);
    const benchmarkReturn =
      benchmarkEntry?.open && benchmarkExit?.close
        ? ((Number(benchmarkExit.close) / Number(benchmarkEntry.open)) - 1) * 100
        : null;
    samples.push({
      ...signalBase,
      entryDate: entry.date,
      exitDate: exitRow.date,
      holdingTradingDays: exitIndex - entryIndex + 1,
      entryPrice,
      entryPriceSource: Number.isFinite(options.customEntryPrice) && options.customEntryPrice > 0
        ? "custom_limit_price"
        : "next_market_open",
      exitPrice,
      grossReturn,
      roundTripCostBps: options.roundTripCostBps,
      netReturn,
      benchmarkReturn,
      excessReturn:
        Number.isFinite(benchmarkReturn) ? netReturn - benchmarkReturn : null,
      maxAdverseExcursion
    });
  }
  return {
    samples,
    rejectedSignals,
    pendingSignals,
    matchedSignalCount:
      samples.length + rejectedSignals.length + pendingSignals.length,
    pendingCount: pendingSignals.length,
    untradeableCount,
    untradeableReasons
  };
}

function temporalSplit(samples, outOfSampleRatio) {
  const ordered = [...samples].sort((left, right) =>
    cmpAscii(left.signalDate, right.signalDate) || cmpAscii(left.code, right.code)
  );
  const signalDates = [...new Set(ordered.map((sample) => sample.signalDate))].sort();
  if (ordered.length < 2 || signalDates.length < 2) {
    return {
      inSample: ordered,
      outOfSample: [],
      splitDate: "",
      purgedTrainingSamples: 0,
      independentSignalDays: signalDates.length
    };
  }
  const ratio = clamp(outOfSampleRatio, 0.15, 0.5);
  const splitDateIndex = clamp(
    Math.floor(signalDates.length * (1 - ratio)),
    1,
    signalDates.length - 1
  );
  const splitDate = signalDates[splitDateIndex];
  const rawInSample = ordered.filter((sample) => sample.signalDate < splitDate);
  const inSample = rawInSample.filter((sample) => {
    const exitDate = normalizeDate(sample?.exitDate);
    return !exitDate || exitDate < splitDate;
  });
  return {
    inSample,
    outOfSample: ordered.filter((sample) => sample.signalDate >= splitDate),
    splitDate,
    purgedTrainingSamples: rawInSample.length - inSample.length,
    independentSignalDays: signalDates.length
  };
}

function validationHurdles(options) {
  const strategyCount = Math.max(1, Number(options.strategyCount) || 1);
  const multiplicity = Math.log2(strategyCount);
  const returnPenalty = multiplicity * 0.05;
  const winRatePenalty = Math.min(5, multiplicity);
  return {
    strategyCount,
    method: "按同时检验策略数施加对数型收益/胜率门槛惩罚",
    baseAverageReturn: round(options.minAverageReturn, 3),
    adjustedAverageReturn: round(options.minAverageReturn + returnPenalty, 3),
    baseWinRate: round(options.minWinRate, 2),
    adjustedWinRate: round(options.minWinRate + winRatePenalty, 2),
    returnPenalty: round(returnPenalty, 3),
    winRatePenalty: round(winRatePenalty, 2)
  };
}

function buildStabilityAudit(samples, options) {
  const ordered = [...samples].sort((left, right) =>
    `${left.signalDate}:${left.code}`.localeCompare(`${right.signalDate}:${right.code}`)
  );
  const daily = dailyPortfolioReturns(ordered);
  const codeCounts = new Map();
  for (const sample of ordered) {
    codeCounts.set(sample.code, (codeCounts.get(sample.code) || 0) + 1);
  }
  const maxCodeSamples = codeCounts.size
    ? Math.max(...codeCounts.values())
    : 0;
  const maxCodeShare = ordered.length ? maxCodeSamples / ordered.length : 1;
  const available =
    ordered.length >= options.minSamples &&
    daily.length >= options.minIndependentSignalDays;
  if (!available) {
    return {
      available: false,
      accepted: false,
      sampleCount: ordered.length,
      independentSignalDays: daily.length,
      minimumIndependentSignalDays: options.minIndependentSignalDays,
      distinctStocks: codeCounts.size,
      maxSingleStockShare: round(maxCodeShare, 4),
      buckets: [],
      positiveBucketRate: 0,
      reason:
        daily.length < options.minIndependentSignalDays
          ? `独立信号日不足：${daily.length}/${options.minIndependentSignalDays}`
          : `稳定性样本不足：${ordered.length}/${options.minSamples}`
    };
  }

  const bucketCount = Math.max(3, Math.min(4, Math.floor(daily.length / 3)));
  const buckets = [];
  let cursor = 0;
  for (let index = 0; index < bucketCount; index += 1) {
    const remaining = daily.length - cursor;
    const remainingBuckets = bucketCount - index;
    const size = Math.max(1, Math.floor(remaining / remainingBuckets));
    const end = index === bucketCount - 1 ? daily.length : cursor + size;
    const rows = daily.slice(cursor, end);
    const returns = rows.map((row) => Number(row.return));
    buckets.push({
      bucket: index + 1,
      from: rows[0]?.date || "",
      to: rows.at(-1)?.date || "",
      independentSignalDays: rows.length,
      averageReturn: round(average(returns)),
      winRate: rows.length
        ? round((returns.filter((value) => value > 0).length / rows.length) * 100, 2)
        : null,
      maxDrawdown: round(sequenceMaxDrawdown(returns))
    });
    cursor = end;
  }
  const positiveBuckets = buckets.filter(
    (bucket) => Number(bucket.averageReturn) > 0
  ).length;
  const positiveBucketRate = buckets.length
    ? positiveBuckets / buckets.length
    : 0;
  const worstBucketDrawdown = buckets.length
    ? Math.min(...buckets.map((bucket) => Number(bucket.maxDrawdown)))
    : null;
  const maxAllowedShare = Number.isFinite(Number(options?.maxSingleStockShare))
    ? Math.max(0.05, Math.min(1, Number(options.maxSingleStockShare)))
    : 0.35;
  const accepted =
    positiveBucketRate >= 2 / 3 &&
    Number(worstBucketDrawdown) >= options.maxDrawdown &&
    maxCodeShare <= maxAllowedShare;
  const reasons = [];
  if (positiveBucketRate < 2 / 3) reasons.push("少于三分之二时间分段取得正收益");
  if (Number(worstBucketDrawdown) < options.maxDrawdown) {
    reasons.push(`分段最差回撤低于 ${options.maxDrawdown}% 底线`);
  }
  if (maxCodeShare > maxAllowedShare) {
    reasons.push(`单只股票样本占比超过${Math.round(maxAllowedShare * 100)}%`);
  }
  return {
    available: true,
    accepted,
    sampleCount: ordered.length,
    independentSignalDays: daily.length,
    minimumIndependentSignalDays: options.minIndependentSignalDays,
    distinctStocks: codeCounts.size,
    maxSingleStockShare: round(maxCodeShare, 4),
    buckets,
    positiveBuckets,
    positiveBucketRate: round(positiveBucketRate, 4),
    worstBucketDrawdown: round(worstBucketDrawdown),
    reason: accepted ? "时间分段与样本分散度均达标" : reasons.join("；")
  };
}

function buildWalkForward(samples, options) {
  const ordered = [...samples].sort((left, right) =>
    `${left.signalDate}:${left.code}`.localeCompare(`${right.signalDate}:${right.code}`)
  );
  const signalDates = [...new Set(ordered.map((sample) => sample.signalDate))].sort();
  if (
    ordered.length < options.minSamples ||
    signalDates.length < options.minIndependentSignalDays
  ) {
    return {
      available: false,
      accepted: false,
      sampleCount: ordered.length,
      minimumSamples: options.minSamples,
      independentSignalDays: signalDates.length,
      minimumIndependentSignalDays: options.minIndependentSignalDays,
      folds: [],
      passedFolds: 0,
      passRate: 0,
      positiveFoldRate: 0,
      outOfSample: summarizeSamples([]),
      degradationPercent: null,
      overfitRisk: "insufficient",
      reason:
        ordered.length < options.minSamples
          ? `走步样本不足：${ordered.length}/${options.minSamples}`
          : `走步独立信号日不足：${signalDates.length}/${options.minIndependentSignalDays}`
    };
  }

  const initialTrainDateCount = Math.max(
    3,
    Math.floor(signalDates.length * (1 - options.outOfSampleRatio))
  );
  const availableTestDates = signalDates.length - initialTrainDateCount;
  const possibleFolds = Math.floor(
    availableTestDates / options.minWalkForwardFoldSamples
  );
  const foldCount = Math.min(options.walkForwardFolds, possibleFolds);
  if (foldCount < 2) {
    return {
      available: false,
      accepted: false,
      sampleCount: ordered.length,
      minimumSamples: options.minSamples,
      independentSignalDays: signalDates.length,
      minimumIndependentSignalDays: options.minIndependentSignalDays,
      folds: [],
      passedFolds: 0,
      passRate: 0,
      positiveFoldRate: 0,
      outOfSample: summarizeSamples([]),
      degradationPercent: null,
      overfitRisk: "insufficient",
      reason:
        `走步样本外窗口不足：${availableTestDates}个独立信号日，` +
        `每窗至少${options.minWalkForwardFoldSamples}日`
    };
  }
  const hurdles = validationHurdles(options);
  const rowsForDates = (dates) => {
    const dateSet = new Set(dates);
    return ordered.filter((sample) => dateSet.has(sample.signalDate));
  };
  const initialTrainingDates = signalDates.slice(0, initialTrainDateCount);
  const outOfSampleDates = signalDates.slice(initialTrainDateCount);
  const folds = [];
  let dateCursor = initialTrainDateCount;
  for (let index = 0; index < foldCount; index += 1) {
    const remaining = signalDates.length - dateCursor;
    const remainingFolds = foldCount - index;
    const testDateCount = Math.max(
      options.minWalkForwardFoldSamples,
      Math.floor(remaining / remainingFolds)
    );
    const endDateIndex =
      index === foldCount - 1
        ? signalDates.length
        : Math.min(signalDates.length, dateCursor + testDateCount);
    const trainDates = signalDates.slice(0, dateCursor);
    const testDates = signalDates.slice(dateCursor, endDateIndex);
    const rawTrainRows = rowsForDates(trainDates);
    const testStartDate = testDates[0] || "";
    const purgedTrainRows = rawTrainRows.filter((sample) => {
      const exitDate = normalizeDate(sample?.exitDate);
      return !testStartDate || !exitDate || exitDate < testStartDate;
    });
    const train = summarizeSamples(purgedTrainRows);
    const test = summarizeSamples(rowsForDates(testDates));
    const testBenchmarkCoverage = benchmarkCoverageForSummary(
      test,
      `走步第${index + 1}窗`
    );
    const accepted =
      test.sampleCount >= options.minWalkForwardFoldSamples &&
      test.independentSignalDays >= options.minWalkForwardFoldSamples &&
      Number(test.averageReturn) >= hurdles.adjustedAverageReturn &&
      lowerBoundPasses(test.averageReturnLowerBound95, options.minReturnLowerBound) &&
      testBenchmarkCoverage.complete &&
      Number(test.averageExcessReturn) > 0 &&
      Number(test.winRate) >= hurdles.adjustedWinRate &&
      Number(test.maxDrawdown) >= options.maxDrawdown;
    folds.push({
      fold: index + 1,
      trainRange: train.range,
      testRange: test.range,
      trainSampleCount: train.sampleCount,
      trainIndependentSignalDays: train.independentSignalDays,
      purgedTrainingSamples: rawTrainRows.length - purgedTrainRows.length,
      testSampleCount: test.sampleCount,
      testIndependentSignalDays: test.independentSignalDays,
      trainAverageReturn: train.averageReturn,
      testAverageReturn: test.averageReturn,
      testAverageReturnLowerBound95: test.averageReturnLowerBound95,
      testAverageExcessReturn: test.averageExcessReturn,
      testBenchmarkSampleCount: test.benchmarkSampleCount,
      benchmarkCoverage: testBenchmarkCoverage,
      testWinRate: test.winRate,
      testMaxDrawdown: test.maxDrawdown,
      accepted
    });
    dateCursor = endDateIndex;
  }

  const rawInitialTraining = rowsForDates(initialTrainingDates);
  const initialTrainingRows = rawInitialTraining.filter(sample => !sample.exitDate || normalizeDate(sample.exitDate) < outOfSampleDates[0]);
  const training = summarizeSamples(initialTrainingRows);
  const outOfSample = summarizeSamples(rowsForDates(outOfSampleDates));
  const outOfSampleBenchmarkCoverage = benchmarkCoverageForSummary(
    outOfSample,
    "走步样本外"
  );
  const passedFolds = folds.filter((fold) => fold.accepted).length;
  const positiveFolds = folds.filter(
    (fold) => Number(fold.testAverageReturn) > 0
  ).length;
  const passRate = folds.length ? passedFolds / folds.length : 0;
  const positiveFoldRate = folds.length ? positiveFolds / folds.length : 0;
  const hasInitialTraining =
    initialTrainingRows.length > 0 &&
    training.averageReturn !== null &&
    Number.isFinite(Number(training.averageReturn));
  const degradationPercent = !hasInitialTraining
    ? null
    : Number(training.averageReturn) > 0 && outOfSample.averageReturn !== null && Number.isFinite(Number(outOfSample.averageReturn))
      ? Math.max(
        0,
        ((Number(training.averageReturn) - Number(outOfSample.averageReturn)) /
          Math.max(Math.abs(Number(training.averageReturn)), 0.01)) * 100
      )
      : outOfSample.averageReturn !== null && Number(outOfSample.averageReturn) < Number(training.averageReturn) ? 100 : 0;
  const overfitRisk = !hasInitialTraining
    ? "unknown"
    : Number(outOfSample.averageReturn) <= 0 ||
      passRate < 0.5 ||
      degradationPercent > 70
      ? "high"
      : passRate < 2 / 3 || degradationPercent > 40
        ? "medium"
        : "low";
  const accepted =
    outOfSample.sampleCount >= options.minOutOfSampleSamples &&
    outOfSample.independentSignalDays >= options.minOutOfSampleSamples &&
    passRate >= 2 / 3 &&
    positiveFoldRate >= 2 / 3 &&
    Number(outOfSample.averageReturn) >= hurdles.adjustedAverageReturn &&
    lowerBoundPasses(outOfSample.averageReturnLowerBound95, options.minReturnLowerBound) &&
    outOfSampleBenchmarkCoverage.complete &&
    Number(outOfSample.averageExcessReturn) > 0 &&
    Number(outOfSample.winRate) >= hurdles.adjustedWinRate &&
    Number(outOfSample.maxDrawdown) >= options.maxDrawdown &&
    overfitRisk !== "high";

  return {
    available: true,
    accepted,
    sampleCount: ordered.length,
    minimumSamples: options.minSamples,
    independentSignalDays: signalDates.length,
    minimumIndependentSignalDays: options.minIndependentSignalDays,
    minimumOutOfSampleSamples: options.minOutOfSampleSamples,
    minimumFoldSignalDays: options.minWalkForwardFoldSamples,
    multipleTesting: hurdles,
    initialTraining: training,
    purgedInitialTrainingSamples: rawInitialTraining.length - initialTrainingRows.length,
    outOfSample,
    benchmarkCoverage: outOfSampleBenchmarkCoverage,
    folds,
    passedFolds,
    passRate: round(passRate, 4),
    positiveFoldRate: round(positiveFoldRate, 4),
    degradationPercent: degradationPercent === null ? null : round(degradationPercent, 2),
    overfitRisk,
    reason: accepted
      ? `走步验证通过：${passedFolds}/${folds.length} 个样本外窗口达标`
      : outOfSample.sampleCount > 0 && !outOfSampleBenchmarkCoverage.complete
        ? `走步验证未通过：${outOfSampleBenchmarkCoverage.reason}`
        : `走步验证未通过：${passedFolds}/${folds.length} 个样本外窗口达标`
  };
}

function confidenceLevel(sampleCount) {
  if (sampleCount >= 100) return "high";
  if (sampleCount >= 30) return "medium";
  if (sampleCount >= 18) return "low";
  return "insufficient";
}

function buildValidation(
  samples,
  untradeableCount,
  untradeableReasons,
  options
) {
  const summary = summarizeSamples(samples);
  const split = temporalSplit(samples, options.outOfSampleRatio);
  const inSample = summarizeSamples(split.inSample);
  const outOfSample = summarizeSamples(split.outOfSample);
  const walkForward = buildWalkForward(samples, options);
  const stability = buildStabilityAudit(samples, options);
  const hurdles = validationHurdles(options);
  const overallBenchmarkCoverage = benchmarkCoverageForSummary(
    summary,
    "全部样本"
  );
  const outOfSampleBenchmarkCoverage = benchmarkCoverageForSummary(
    outOfSample,
    "样本外"
  );
  const benchmarkCoverage = {
    required: true,
    complete:
      overallBenchmarkCoverage.complete &&
      outOfSampleBenchmarkCoverage.complete,
    overall: overallBenchmarkCoverage,
    outOfSample: outOfSampleBenchmarkCoverage,
    reason: [overallBenchmarkCoverage, outOfSampleBenchmarkCoverage]
      .filter((item) => item.sampleCount > 0 && !item.complete)
      .map((item) => item.reason)
      .join("；")
  };
  const accepted =
    summary.sampleCount >= options.minSamples &&
    summary.independentSignalDays >= options.minIndependentSignalDays &&
    outOfSample.sampleCount >= options.minOutOfSampleSamples &&
    outOfSample.independentSignalDays >= options.minOutOfSampleSamples &&
    Number(outOfSample.averageReturn) >= hurdles.adjustedAverageReturn &&
    lowerBoundPasses(outOfSample.averageReturnLowerBound95, options.minReturnLowerBound) &&
    benchmarkCoverage.complete &&
    Number(outOfSample.averageExcessReturn) > 0 &&
    Number(outOfSample.winRate) >= hurdles.adjustedWinRate &&
    Number(outOfSample.maxDrawdown) >= options.maxDrawdown &&
    walkForward.accepted &&
    stability.accepted;
  const reasons = [];
  if (summary.sampleCount < options.minSamples) {
    reasons.push(`样本不足：${summary.sampleCount}/${options.minSamples}`);
  }
  if (summary.independentSignalDays < options.minIndependentSignalDays) {
    reasons.push(
      `独立信号日不足：${summary.independentSignalDays}/${options.minIndependentSignalDays}`
    );
  }
  if (outOfSample.sampleCount < options.minOutOfSampleSamples) {
    reasons.push(
      `样本外记录不足：${outOfSample.sampleCount}/${options.minOutOfSampleSamples}`
    );
  }
  if (outOfSample.independentSignalDays < options.minOutOfSampleSamples) {
    reasons.push(
      `样本外独立信号日不足：${outOfSample.independentSignalDays}/${options.minOutOfSampleSamples}`
    );
  } else {
    if (Number(outOfSample.averageReturn) < hurdles.adjustedAverageReturn) {
      reasons.push(
        `样本外平均收益 ${outOfSample.averageReturn}% 低于多策略修正门槛 ${hurdles.adjustedAverageReturn}%`
      );
    }
    if (!lowerBoundPasses(outOfSample.averageReturnLowerBound95, options.minReturnLowerBound)) {
      reasons.push(
        finite(outOfSample.averageReturnLowerBound95)
          ? `样本外平均收益95%单侧下限 ${outOfSample.averageReturnLowerBound95}% 低于 ${options.minReturnLowerBound}%`
          : "样本外独立信号日不足（有效独立样本少于2），无法计算95%单侧下限，按不通过处理"
      );
    }
    if (
      outOfSampleBenchmarkCoverage.complete &&
      Number(outOfSample.averageExcessReturn) <= 0
    ) {
      reasons.push(`样本外相对中证全指超额收益 ${outOfSample.averageExcessReturn}% 未转正`);
    }
    if (Number(outOfSample.winRate) < hurdles.adjustedWinRate) {
      reasons.push(
        `样本外胜率 ${outOfSample.winRate}% 低于多策略修正门槛 ${hurdles.adjustedWinRate}%`
      );
    }
    if (Number(outOfSample.maxDrawdown) < options.maxDrawdown) {
      reasons.push(
        `样本外最大回撤 ${outOfSample.maxDrawdown}% 低于底线 ${options.maxDrawdown}%`
      );
    }
  }
  if (summary.sampleCount > 0 && !overallBenchmarkCoverage.complete) {
    reasons.push(overallBenchmarkCoverage.reason);
  }
  if (outOfSample.sampleCount > 0 && !outOfSampleBenchmarkCoverage.complete) {
    reasons.push(outOfSampleBenchmarkCoverage.reason);
  }
  if (!walkForward.accepted) reasons.push(walkForward.reason);
  if (!stability.accepted) reasons.push(stability.reason);
  return {
    ...summary,
    horizonDays: options.horizonDays,
    entryRule: `信号次一交易日开盘买入（必须为下一主市场交易日），持有${options.horizonDays}个交易日；剔除次日一字涨停、停牌及缺失行情样本`,
    returnType: "扣除双边交易成本后的区间收益率（百分比）",
    roundTripCostBps: options.roundTripCostBps,
    untradeableCount,
    untradeableReasons: {
      nextDayOnePriceLimitUp:
        Number(untradeableReasons?.nextDayOnePriceLimitUp) || 0,
      suspendedOrNoLiquidity:
        Number(untradeableReasons?.suspendedOrNoLiquidity) || 0,
      invalidPrice:
        Number(untradeableReasons?.invalidPrice) || 0,
      missingNextMarketDay:
        Number(untradeableReasons?.missingNextMarketDay) || 0
    },
    confidence: confidenceLevel(summary.sampleCount),
    thresholds: {
      minSamples: options.minSamples,
      minIndependentSignalDays: options.minIndependentSignalDays,
      minOutOfSampleSamples: options.minOutOfSampleSamples,
      minWalkForwardFoldSamples: options.minWalkForwardFoldSamples,
      minWinRate: options.minWinRate,
      minAverageReturn: options.minAverageReturn,
      minReturnLowerBound: options.minReturnLowerBound,
      maxDrawdown: options.maxDrawdown
    },
    multipleTesting: hurdles,
    benchmarkCoverage,
    inSample,
    outOfSample,
    walkForward,
    stability,
    accepted,
    reason: accepted ? "历史回放、时间切分样本外与走步验证均通过" : reasons.join("；")
  };
}

function marketRegimeState(benchmarkRows) {
  const rows = Array.isArray(benchmarkRows) ? benchmarkRows : [];
  const byDate = new Map();
  const closes = [];
  const dailyChanges = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const close = Number(row?.close);
    if (!Number.isFinite(close) || close <= 0) continue;
    closes.push(close);
    if (index > 0 && Number(rows[index - 1]?.close) > 0) {
      dailyChanges.push((close / Number(rows[index - 1].close) - 1) * 100);
    } else {
      dailyChanges.push(0);
    }
    const ma20 = average(closes.slice(-20));
    const ma60 = average(closes.slice(-60));
    const return20 = closes.length > 20
      ? (close / closes.at(-21) - 1) * 100
      : null;
    const volatility20 = standardDeviation(dailyChanges.slice(-20));
    let id = "balanced";
    if (
      closes.length >= 60 &&
      close > Number(ma60) &&
      Number(ma20) > Number(ma60) &&
      Number(return20) > 2
    ) {
      id = "risk_on";
    } else if (
      closes.length >= 60 &&
      close < Number(ma60) &&
      Number(ma20) < Number(ma60) &&
      Number(return20) < -2
    ) {
      id = "risk_off";
    }
    const value = {
      id,
      label:
        id === "risk_on" ? "趋势进攻" : id === "risk_off" ? "退潮防守" : "震荡均衡",
      date: normalizeDate(row.date),
      close: round(close),
      ma20: roundNullable(ma20),
      ma60: roundNullable(ma60),
      return20: roundNullable(return20),
      volatility20: roundNullable(volatility20),
      volatility: Number(volatility20) >= 1.8 ? "high" : "normal"
    };
    byDate.set(value.date, value);
  }
  return {
    byDate,
    current: rows.length
      ? byDate.get(normalizeDate(rows.at(-1)?.date)) || null
      : null
  };
}

function buildRegimeEvidence(samples, regimeState, options) {
  const buckets = new Map();
  for (const sample of Array.isArray(samples) ? samples : []) {
    const regime = regimeState?.byDate?.get(normalizeDate(sample?.signalDate));
    const id = regime?.id || "unknown";
    const rows = buckets.get(id) || [];
    rows.push(sample);
    buckets.set(id, rows);
  }
  const orderedIds = ["risk_on", "balanced", "risk_off", "unknown"];
  const minimumSignalDays = Math.max(
    6,
    Math.min(12, Number(options.minWalkForwardFoldSamples) || 6)
  );
  const regimes = orderedIds
    .filter((id) => buckets.has(id))
    .map((id) => {
      const summary = summarizeSamples(buckets.get(id));
      const benchmarkReady =
        summary.sampleCount > 0 &&
        summary.benchmarkSampleCount >= summary.sampleCount;
      const supported =
        summary.independentSignalDays >= minimumSignalDays &&
        lowerBoundPasses(summary.averageReturnLowerBound95, options.minReturnLowerBound) &&
        benchmarkReady &&
        Number(summary.averageExcessReturn) > 0 &&
        Number(summary.maxDrawdown) >= options.maxDrawdown;
      return {
        id,
        label:
          id === "risk_on"
            ? "趋势进攻"
            : id === "risk_off"
              ? "退潮防守"
              : id === "balanced"
                ? "震荡均衡"
                : "状态未知",
        minimumSignalDays,
        benchmarkComplete: benchmarkReady,
        supported,
        ...summary
      };
    });
  const currentId = regimeState?.current?.id || "unknown";
  const current = regimes.find((item) => item.id === currentId);
  const currentFit = {
    regimeId: currentId,
    regimeLabel: regimeState?.current?.label || "状态未知",
    available: Boolean(current),
    supported: current?.supported === true,
    sampleCount: Number(current?.sampleCount || 0),
    independentSignalDays: Number(current?.independentSignalDays || 0),
    averageReturn: current?.averageReturn ?? null,
    averageReturnLowerBound95: current?.averageReturnLowerBound95 ?? null,
    averageExcessReturn: current?.averageExcessReturn ?? null,
    benchmarkComplete: current?.benchmarkComplete === true,
    maxDrawdown: current?.maxDrawdown ?? null,
    reason: !current
      ? "当前市场状态没有可复核样本"
      : current.supported
        ? "当前市场状态的历史样本、置信下限、超额收益与回撤均达标"
        : current.benchmarkComplete !== true
          ? `当前市场状态基准可比交易不足：${Number(current.benchmarkSampleCount || 0)}/${Number(current.sampleCount || 0)}`
          : `当前市场状态未达标：独立信号日 ${current.independentSignalDays}/${minimumSignalDays}`
  };
  return { regimes, currentFit };
}

function sampleKey(sample) {
  return `${normalizeDate(sample?.signalDate)}:${String(sample?.code || "")}`;
}

function pearsonCorrelation(leftValues, rightValues) {
  if (leftValues.length < 3 || leftValues.length !== rightValues.length) return null;
  const leftMean = average(leftValues);
  const rightMean = average(rightValues);
  let numerator = 0;
  let leftSquare = 0;
  let rightSquare = 0;
  for (let index = 0; index < leftValues.length; index += 1) {
    const left = leftValues[index] - leftMean;
    const right = rightValues[index] - rightMean;
    numerator += left * right;
    leftSquare += left * left;
    rightSquare += right * right;
  }
  const denominator = Math.sqrt(leftSquare * rightSquare);
  return denominator > 0 ? numerator / denominator : null;
}

function strategyDependence(left, right) {
  const leftMap = new Map((left.samples || []).map((sample) => [sampleKey(sample), sample]));
  const rightMap = new Map((right.samples || []).map((sample) => [sampleKey(sample), sample]));
  const leftKeys = new Set(leftMap.keys());
  const rightKeys = new Set(rightMap.keys());
  const commonKeys = [...leftKeys].filter((key) => rightKeys.has(key));
  const unionSize = new Set([...leftKeys, ...rightKeys]).size;
  const smallerSize = Math.min(leftKeys.size, rightKeys.size);
  const leftReturns = [];
  const rightReturns = [];
  for (const key of commonKeys) {
    const leftReturn = Number(leftMap.get(key)?.netReturn);
    const rightReturn = Number(rightMap.get(key)?.netReturn);
    if (Number.isFinite(leftReturn) && Number.isFinite(rightReturn)) {
      leftReturns.push(leftReturn);
      rightReturns.push(rightReturn);
    }
  }
  return {
    leftId: left.id,
    rightId: right.id,
    commonSignals: commonKeys.length,
    jaccard: round(unionSize ? commonKeys.length / unionSize : 0, 4),
    containment: round(smallerSize ? commonKeys.length / smallerSize : 0, 4),
    returnCorrelation: roundNullable(pearsonCorrelation(leftReturns, rightReturns)),
    redundant: smallerSize > 0 && commonKeys.length / smallerSize > 0.72
  };
}

function robustStrategyScore(validation) {
  const outOfSample = validation?.outOfSample || {};
  const walkForward = validation?.walkForward || {};
  const stability = validation?.stability || {};
  const wilsonLow = Array.isArray(outOfSample.winRateInterval95)
    ? Number(outOfSample.winRateInterval95[0])
    : 0;
  let score = 25;
  score += clamp(Number(outOfSample.averageReturnLowerBound95 || 0) * 8, -20, 20);
  score += clamp(Number(outOfSample.averageExcessReturn || 0) * 5, -15, 15);
  score += clamp((wilsonLow - 40) * 0.65, -10, 15);
  score += clamp(Number(walkForward.passRate || 0) * 20, 0, 20);
  score += clamp(Number(stability.positiveBucketRate || 0) * 10, 0, 10);
  score += clamp((Number(outOfSample.maxDrawdown || -30) + 30) * 0.35, 0, 10);
  score -= clamp(Number(walkForward.degradationPercent || 0) / 10, 0, 10);
  if (validation?.accepted === true) score += 10;
  return round(clamp(score, 0, 100), 1);
}

function terminalSplitDate(strategyRows, ratio) {
  const dates = [
    ...new Set(
      strategyRows.flatMap((row) =>
        (row.samples || []).map((sample) => normalizeDate(sample.signalDate)).filter(Boolean)
      )
    )
  ].sort();
  if (dates.length < 2) return "";
  const index = clamp(Math.floor(dates.length * (1 - ratio)), 1, dates.length - 1);
  return dates[index] || "";
}

function splitForTerminalHoldout(samples, splitDate) {
  const source = Array.isArray(samples) ? samples : [];
  if (!splitDate) return { development: source, holdout: [], purged: 0 };
  const rawDevelopment = source.filter(
    (sample) => normalizeDate(sample.signalDate) < splitDate
  );
  const development = rawDevelopment.filter((sample) => {
    const exitDate = normalizeDate(sample.exitDate);
    return !exitDate || exitDate < splitDate;
  });
  return {
    development,
    holdout: source.filter(
      (sample) => normalizeDate(sample.signalDate) >= splitDate
    ),
    purged: rawDevelopment.length - development.length
  };
}

function consensusSamples(strategyRows, minimumVotes) {
  const votesByKey = new Map();
  for (const row of strategyRows) {
    for (const sample of row.samples || []) {
      const key = sampleKey(sample);
      if (!key.endsWith(":")) {
        const record = votesByKey.get(key) || {
          sample,
          strategyIds: new Set()
        };
        record.strategyIds.add(row.id);
        votesByKey.set(key, record);
      }
    }
  }
  return [...votesByKey.values()]
    .filter((record) => record.strategyIds.size >= minimumVotes)
    .map((record) => ({
      ...record.sample,
      strategyId: "optimized_robust_consensus",
      matchedStrategyIds: [...record.strategyIds].sort(),
      voteCount: record.strategyIds.size
    }));
}

function terminalHoldoutAudit(samples, options, splitDate, purgedSamples) {
  const summary = summarizeSamples(samples);
  const minimumSamples = Math.max(12, options.minOutOfSampleSamples);
  const hurdles = validationHurdles(options);
  const benchmarkCoverage = benchmarkCoverageForSummary(summary, "终端留出");
  const accepted =
    summary.sampleCount >= minimumSamples &&
    summary.independentSignalDays >= minimumSamples &&
    Number(summary.averageReturn) >= hurdles.adjustedAverageReturn &&
    lowerBoundPasses(summary.averageReturnLowerBound95, options.minReturnLowerBound) &&
    benchmarkCoverage.complete &&
    Number(summary.averageExcessReturn) > 0 &&
    Number(summary.winRate) >= hurdles.adjustedWinRate &&
    Number(summary.maxDrawdown) >= options.maxDrawdown;
  const reasons = [];
  if (summary.sampleCount < minimumSamples) {
    reasons.push(`终端留出样本不足：${summary.sampleCount}/${minimumSamples}`);
  }
  if (summary.independentSignalDays < minimumSamples) {
    reasons.push(`终端留出独立信号日不足：${summary.independentSignalDays}/${minimumSamples}`);
  }
  if (!lowerBoundPasses(summary.averageReturnLowerBound95, options.minReturnLowerBound)) {
    reasons.push(finite(summary.averageReturnLowerBound95)
      ? "终端留出收益置信下限未达标"
      : "终端留出独立信号日不足（有效独立样本少于2），无法计算95%单侧下限，按不通过处理");
  }
  if (summary.sampleCount > 0 && !benchmarkCoverage.complete) {
    reasons.push(benchmarkCoverage.reason);
  } else if (benchmarkCoverage.complete && Number(summary.averageExcessReturn) <= 0) {
    reasons.push("终端留出相对中证全指超额收益未转正");
  }
  if (Number(summary.maxDrawdown) < options.maxDrawdown) {
    reasons.push("终端留出最大回撤超出底线");
  }
  return {
    ...summary,
    splitDate,
    minimumSamples,
    purgedDevelopmentSamples: purgedSamples,
    benchmarkCoverage,
    accepted,
    reason: accepted ? "未参与选优的终端留出样本通过" : reasons.join("；")
  };
}

function buildOptimizedPortfolio(strategyRows, regimeState, options) {
  const baseRows = strategyRows.filter((row) => row.type !== "composite");
  const splitDate = terminalSplitDate(baseRows, options.terminalHoldoutRatio);
  const candidates = baseRows.map((row) => {
    const split = splitForTerminalHoldout(row.samples, splitDate);
    const developmentValidation = buildValidation(split.development, row.untradeableCount || 0, row.untradeableReasons || {}, options);
    return {
      ...row,
      samples: split.development,
      holdoutSamples: split.holdout,
      purgedSamples: split.purged,
      developmentValidation,
      robustScore: robustStrategyScore(developmentValidation)
    };
  }).sort(
    (left, right) =>
      Number(right.developmentValidation.accepted) -
        Number(left.developmentValidation.accepted) ||
      right.robustScore - left.robustScore ||
      left.id.localeCompare(right.id)
  );
  const eligible = candidates.filter(
    (row) => row.developmentValidation.accepted === true
  );
  const viableCandidates = candidates.filter(
    (row) => row.developmentValidation.sampleCount > 0
  );
  const selectionPool = eligible.length >= options.optimizedMinVotes
    ? eligible
    : viableCandidates;
  const selected = [];
  const rejectedForOverlap = [];
  for (const row of selectionPool) {
    if (selected.length >= 4) break;
    const comparisons = selected.map((existing) => strategyDependence(existing, row));
    const conflict = comparisons.find(
      (item) => Number(item.containment) > options.maxStrategyOverlap
    );
    if (conflict) {
      rejectedForOverlap.push({
        strategyId: row.id,
        blockedBy: conflict.leftId,
        containment: conflict.containment,
        reason: "与已选策略信号高度重叠"
      });
      continue;
    }
    selected.push(row);
  }
  const developmentConsensus = consensusSamples(
    selected.map((row) => ({ id: row.id, samples: row.samples })),
    options.optimizedMinVotes
  );
  const holdoutConsensus = consensusSamples(
    selected.map((row) => ({ id: row.id, samples: row.holdoutSamples })),
    options.optimizedMinVotes
  );
  const combinedValidation = buildValidation(developmentConsensus, 0, {}, options);
  const terminalHoldout = terminalHoldoutAudit(
    holdoutConsensus,
    options,
    splitDate,
    selected.reduce((total, row) => total + row.purgedSamples, 0)
  );
  const allConsensus = [...developmentConsensus, ...holdoutConsensus];
  const regimeEvidence = buildRegimeEvidence(allConsensus, regimeState, options);
  const dependence = [];
  for (let leftIndex = 0; leftIndex < selected.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < selected.length; rightIndex += 1) {
      dependence.push(strategyDependence(selected[leftIndex], selected[rightIndex]));
    }
  }
  const currentVotes = new Map();
  for (const row of selected) {
    for (const stock of row.stocks || []) {
      const code = String(stock?.code || "");
      if (!code) continue;
      const record = currentVotes.get(code) || {
        stock,
        strategyIds: new Set(),
        scores: []
      };
      record.strategyIds.add(row.id);
      record.scores.push(Number(stock.signalStrength || 0));
      currentVotes.set(code, record);
    }
  }
  const stocks = [...currentVotes.values()]
    .filter((record) => record.strategyIds.size >= options.optimizedMinVotes)
    .map((record) => ({
      ...record.stock,
      matchedStrategyIds: [...record.strategyIds].sort(),
      voteCount: record.strategyIds.size,
      signalStrength: Math.round(
        clamp(average(record.scores) + (record.strategyIds.size - 1) * 4, 0, 100)
      )
    }))
    .sort(
      (left, right) =>
        Number(right.voteCount) - Number(left.voteCount) ||
        Number(right.signalStrength) - Number(left.signalStrength) ||
        String(left.code).localeCompare(String(right.code))
    )
    .map((stock, index) => ({ ...stock, rank: index + 1 }));
  const selectedAccepted =
    selected.length >= options.optimizedMinVotes &&
    selected.every((row) => row.developmentValidation.accepted === true);
  const selectedBenchmarkComplete =
    selected.length >= options.optimizedMinVotes &&
    selected.every(
      (row) => row.developmentValidation?.benchmarkCoverage?.complete === true
    );
  const benchmarkCoverage = {
    required: true,
    complete:
      selectedBenchmarkComplete &&
      combinedValidation?.benchmarkCoverage?.complete === true &&
      terminalHoldout?.benchmarkCoverage?.complete === true,
    selectedComponentsComplete: selectedBenchmarkComplete,
    combinedDevelopment:
      combinedValidation?.benchmarkCoverage || null,
    terminalHoldout: terminalHoldout?.benchmarkCoverage || null
  };
  const accepted =
    selectedAccepted &&
    benchmarkCoverage.complete &&
    combinedValidation.accepted === true &&
    terminalHoldout.accepted === true &&
    regimeEvidence.currentFit.supported === true;
  const reasons = [];
  if (selected.length < options.optimizedMinVotes) {
    reasons.push(`低相关达标策略不足：${selected.length}/${options.optimizedMinVotes}`);
  }
  if (!selectedAccepted) reasons.push("入选组件未全部通过开发期历史复核");
  if (!benchmarkCoverage.complete) {
    const benchmarkReasons = [
      !selectedBenchmarkComplete
        ? "入选组件的开发期基准可比交易不完整"
        : "",
      combinedValidation?.benchmarkCoverage?.reason || "",
      terminalHoldout?.benchmarkCoverage?.reason || ""
    ].filter(Boolean);
    reasons.push(`组合基准复核未完成：${benchmarkReasons.join("；")}`);
  }
  if (!combinedValidation.accepted) reasons.push("历史共识组合未通过走步与稳定性复核");
  if (!terminalHoldout.accepted) reasons.push(terminalHoldout.reason);
  if (!regimeEvidence.currentFit.supported) reasons.push(regimeEvidence.currentFit.reason);
  return {
    id: "optimized_robust_consensus",
    name: "稳健优选组合",
    version: "robust-v2",
    accepted,
    publicationAccepted: false,
    selectedStrategies: selected.map((row) => ({
      id: row.id,
      name: row.name,
      robustScore: row.robustScore,
      developmentAccepted: row.developmentValidation.accepted === true,
      developmentOutOfSample: row.developmentValidation.outOfSample,
      developmentBenchmarkCoverage:
        row.developmentValidation.benchmarkCoverage,
      currentMatchCount: row.stocks.length
    })),
    minimumVotes: options.optimizedMinVotes,
    maxAllowedContainment: options.maxStrategyOverlap,
    dependence,
    rejectedForOverlap,
    splitDate,
    selectionWindow: "终端留出日期之前；持仓跨界样本已清洗",
    terminalHoldout,
    validation: combinedValidation,
    benchmarkCoverage,
    currentRegime: regimeState?.current || null,
    regimes: regimeEvidence.regimes,
    currentRegimeFit: regimeEvidence.currentFit,
    stocks,
    reason: accepted
      ? "低重叠组件、开发期共识回放、终端留出与当前市场状态均通过"
      : reasons.join("；"),
    methodology: {
      selection: "仅用终端留出之前的数据按样本外置信下限、超额收益、走步通过率、回撤与稳定性排序",
      dependence: "用同股同日信号包含率去除高度重复组件",
      consensus: `同一股票同一交易日至少 ${options.optimizedMinVotes} 个低相关策略同时命中`,
      holdout: `最后约 ${Math.round(options.terminalHoldoutRatio * 100)}% 独立信号日期只用于终端考试，不参与组件选优`,
      regime: "依据中证全指当时可见的MA20、MA60与20日收益划分趋势进攻、震荡均衡、退潮防守"
    }
  };
}

module.exports = {
  wilsonInterval,
  sequenceMaxDrawdown,
  summarizeSamples,
  benchmarkCoverageForSummary,
  matchedStrategyIdsForReplay,
  replaySignalBase,
  replayStrategy,
  temporalSplit,
  validationHurdles,
  buildStabilityAudit,
  buildWalkForward,
  confidenceLevel,
  buildValidation,
  marketRegimeState,
  buildRegimeEvidence,
  sampleKey,
  pearsonCorrelation,
  strategyDependence,
  robustStrategyScore,
  terminalSplitDate,
  splitForTerminalHoldout,
  consensusSamples,
  terminalHoldoutAudit,
  buildOptimizedPortfolio
};
