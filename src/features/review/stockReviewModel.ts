import type {
  AnalysisHistoricalEdge,
  AnalysisPayload,
  AnalysisQuote,
  AnalysisSummaryData
} from "../market/analysisTypes";
import type { QuickPlanTarget } from "../../components/QuickPlanModal";
import { reconcilePlansAfterClose } from "../cockpit/cockpitModel";
import { buildStockReviewDecision } from "../../reviewDecision";
import { nullableNumber } from "../../numericValue";
import { saveSafeLocalJson } from "../../safeStorage";
import type { StockMonitorConfig } from "../../stockMonitorRules";
import { readTrendPlans, saveQuickObservationPlan } from "../../trendWorkspace";
import {
  isUsableMonitorStorage,
  loadMonitors,
  STOCK_MONITOR_STORAGE_KEY,
  STOCK_MONITORS_UPDATED_EVENT
} from "../../useStockMonitors";
import { clamp, executionStatusLabel, fmt, money, number, pct, unit } from "./reviewFormatters";
import type {
  MarketReviewLeaderRow,
  MarketReviewSnapshot,
  ReviewHistoryBar,
  ReviewHoldingRef,
  ReviewSecurityRef,
  StockReviewFactor,
  StockReviewPlanRow,
  StockReviewSnapshot
} from "./reviewTypes";

export const FACTOR_GROUPS = [
  {
    id: "structure",
    label: "结构与筹码",
    description: "关键位、成本、趋势、动量、量价与波动形态",
    factors: ["support", "avwap", "trend", "momentum", "volume", "volatility", "pattern"]
  },
  {
    id: "leadership",
    label: "主线与地位",
    description: "板块强度、涨停梯队、封板质量与市场环境",
    factors: ["sector", "ladder", "firstBoard", "market"]
  },
  {
    id: "catalyst",
    label: "催化与交易条件",
    description: "信息催化与成交流动性",
    factors: ["information", "liquidity"]
  },
  {
    id: "validation",
    label: "验证与风控",
    description: "历史样本、执行准备度与风险否决",
    factors: ["historical", "execution", "risk"]
  },
  {
    id: "certainty",
    label: "证据确定性",
    description: "数据完整、多源一致、独立证据共振与失效边界；不是收益保证",
    factors: ["dataCertainty", "sourceConsensus", "evidenceConvergence", "boundaryClarity"]
  }
];

function average(values: number[]): number {
  const valid = values.filter(Number.isFinite);
  return valid.length ? valid.reduce((sum, item) => sum + item, 0) / valid.length : 0;
}

function periodReturn(history: ReviewHistoryBar[], days: number): number | null {
  if (!Array.isArray(history) || history.length <= days) return null;
  const latest = nullableNumber(history.at(-1)?.close);
  const base = nullableNumber(history.at(-(days + 1))?.close);
  return latest !== null && base !== null && base > 0
    ? ((latest / base) - 1) * 100
    : null;
}

export function technicalDiagnostics(history: ReviewHistoryBar[]) {
  const rows = Array.isArray(history) ? history.filter((item) => number(item?.close) > 0) : [];
  const amplitudes = rows.slice(1).map((item, index) => {
    const previousClose = number(rows[index]?.close);
    return previousClose
      ? ((number(item.high) - number(item.low)) / previousClose) * 100
      : 0;
  });
  const trueRanges = rows.slice(1).map((item, index) => {
    const previousClose = number(rows[index]?.close);
    return Math.max(
      number(item.high) - number(item.low),
      Math.abs(number(item.high) - previousClose),
      Math.abs(number(item.low) - previousClose)
    );
  });
  const latest = nullableNumber(rows.at(-1)?.close);
  const atr14 = average(trueRanges.slice(-14));
  const recentAmplitude = amplitudes.length >= 3
    ? average(amplitudes.slice(-3))
    : null;
  const previousAmplitude = amplitudes.length >= 8
    ? average(amplitudes.slice(-8, -3))
    : null;
  return {
    available: rows.length >= 11,
    volatilityAvailable: rows.length >= 15,
    return1: periodReturn(rows, 1),
    return3: periodReturn(rows, 3),
    return5: periodReturn(rows, 5),
    return10: periodReturn(rows, 10),
    atrPercent:
      rows.length >= 15 && latest !== null && latest > 0
        ? (atr14 / latest) * 100
        : null,
    recentAmplitude,
    compressionRatio:
      recentAmplitude !== null &&
      previousAmplitude !== null &&
      previousAmplitude > 0
        ? recentAmplitude / previousAmplitude
        : null
  };
}

function factor(input: {
  id: string;
  name: string;
  score: number;
  passed: boolean;
  detail: string;
  weight: number;
  source: string;
  available?: boolean;
}): StockReviewFactor {
  const available = input.available !== false;
  const score = available ? Math.round(clamp(input.score)) : 50;
  const passed = available && input.passed;
  return {
    ...input,
    available,
    score,
    passed,
    status: !available
      ? "pending"
      : passed
        ? score >= 70
          ? "strong"
          : "neutral"
        : "risk"
  };
}

export function stockReviewFromPayload(
  payload: AnalysisPayload | null | undefined,
  marketSnapshot?: MarketReviewSnapshot | null
): StockReviewSnapshot {
  const quote: AnalysisQuote = payload?.quote || {};
  const analysis: AnalysisSummaryData = payload?.analysis || {};
  const history = Array.isArray(payload?.history) ? payload.history : [];
  const diagnostics = technicalDiagnostics(history);
  const latest = number(quote.latest || payload?.history?.at(-1)?.close);
  const support = number(analysis.limitEvent?.low || analysis.supportLow);
  const avwap = number(analysis.avwap);
  const platformHigh = number(analysis.platformHigh);
  const score = Math.round(clamp(analysis.mrs ?? analysis.score ?? 50));
  const qualification = analysis.qualification || {};
  const risks = Array.isArray(analysis.risks) ? analysis.risks : [];
  const tradePlan = analysis.tradePlan || {};
  const isSearchOnlyAsset = Boolean(analysis.isSearchOnlyAsset);
  const assetLabel = analysis.assetLabel || quote.assetLabel || "证券";
  const firstBoard = analysis.firstBoardQuality || {};
  const ladder = analysis.sectorLadder || {};
  const historicalEdge: AnalysisHistoricalEdge =
    typeof analysis.historicalEdge === "object" && analysis.historicalEdge !== null
      ? analysis.historicalEdge
      : {};
  const executionReadiness = analysis.tradeExecutionReadiness || analysis.executionReadiness || {};
  const announcements = Array.isArray(payload?.announcements) ? payload.announcements : [];
  const actualProvider = String(payload?.actualProvider || "");
  const thsActive = /ths|同花顺/i.test(actualProvider);
  const quoteSource = thsActive ? "同花顺行情·本地计算" : "公开行情·本地计算";
  const stockReturn3 =
    nullableNumber(analysis.stockReturn3) ?? diagnostics.return3;
  const stockReturn5 = diagnostics.return5;
  const hasValidLatest = latest > 0;
  const momentumScore = clamp(
    50 +
      number(stockReturn3) * 4 +
      number(stockReturn5) * 2 +
      (hasValidLatest && number(analysis.ma5) > 0 ? (latest >= number(analysis.ma5) ? 10 : -10) : 0)
  );
  const volumeAvailable = number(analysis.volumeRatio) > 0;
  const volumePassed =
    volumeAvailable &&
    number(analysis.volumeRatio) <= 1.5 &&
    number(analysis.relativeTurnover) <= 1.8 &&
    number(analysis.closePosition) >= 0.5;
  const volumeScore = volumePassed
    ? number(analysis.volumeRatio) <= 0.9 ? 92 : 82
    : number(analysis.volumeRatio) > 2.2 || number(analysis.closePosition) < 0.25
      ? 25
      : 52;
  const volatilityPassed =
    diagnostics.volatilityAvailable &&
    nullableNumber(diagnostics.compressionRatio) !== null &&
    number(diagnostics.compressionRatio) <= 0.9 &&
    number(analysis.maxDrawdown) <= 10;
  const volatilityScore = diagnostics.volatilityAvailable
    ? clamp(
        88 -
          Math.max(0, number(diagnostics.compressionRatio) - 0.75) * 45 -
          Math.max(0, number(analysis.maxDrawdown) - 6) * 2
      )
    : 50;
  const sectorAvailable = !isSearchOnlyAsset && Boolean(payload?.sector || quote.industry);
  const ladderAvailable = !isSearchOnlyAsset && Boolean(analysis.sectorLadder);
  const firstBoardAvailable = !isSearchOnlyAsset && firstBoard.available === true && firstBoard.dataComplete !== false;
  const marketEmotion = analysis.marketEmotion || {};
  const marketAvailable = Boolean(analysis.marketEmotion) || nullableNumber(analysis.marketScore) !== null;
  const historicalAvailable = number(historicalEdge.sampleCount) > 0;
  const historicalScore = historicalAvailable
    ? clamp(
        42 +
          (number(historicalEdge.winRate5) - 45) * 1.25 +
          number(historicalEdge.average5) * 6 -
          Math.max(0, Math.abs(number(historicalEdge.worstMdd5)) - 12) * 0.8 +
          (historicalEdge.passed ? 15 : 0)
      )
    : 50;
  const amount = number(quote.amount);
  const turnover = number(quote.turnover);
  const liquidityAvailable = amount > 0;
  const liquidityPassed = liquidityAvailable && amount >= 1e8 && turnover >= 0.3 && turnover <= 25;
  const liquidityScore = !liquidityAvailable
    ? 50
    : amount >= 5e8 && turnover >= 1 && turnover <= 15
      ? 92
      : amount >= 1e8 && turnover <= 25
        ? 78
        : amount >= 3e7
          ? 58
          : 32;
  const patternLabels = [
    analysis.originBreakout ? "起涨突破" : "",
    analysis.vcpCompression ? "VCP收敛" : "",
    analysis.chipLock ? "筹码锁定" : "",
    analysis.weakToStrong ? "弱转强" : "",
    analysis.secondBreakout ? "二次突破" : ""
  ].filter(Boolean);
  const patternAvailable = !isSearchOnlyAsset && Boolean(analysis.limitEvent);
  const informationAvailable =
    nullableNumber(analysis.infoScore) !== null || announcements.length > 0;
  const patternScore = clamp(
    35 +
      patternLabels.length * 13 +
      Math.max(0, number(analysis.chipLockScore) - 50) * 0.25
  );
  const executionAvailable = nullableNumber(executionReadiness.score) !== null;
  const executionScore = number(executionReadiness.score, 50);
  const riskVetoPassed =
    qualification.riskVetoPassed !== false && risks.length === 0;
  const supportPassed = isSearchOnlyAsset
    ? true
    : support && hasValidLatest
      ? latest >= support
      : Boolean(analysis.heldSupport);
  const federation = payload?.dataFederation || {};
  const realtimeSourceCount = number(federation.realtimeCount);
  const quoteSpreadPct = nullableNumber(federation.spreadPct);
  const dataChecks = [
    latest > 0,
    history.length >= 60,
    number(analysis.ma5) > 0 && number(analysis.ma10) > 0 && number(analysis.ma20) > 0,
    amount > 0 && turnover > 0,
    marketAvailable,
    Boolean(tradePlan && Object.keys(tradePlan).length),
    isSearchOnlyAsset || sectorAvailable,
    isSearchOnlyAsset || historicalAvailable
  ];
  const dataCoverageRatio = dataChecks.filter(Boolean).length / dataChecks.length;
  const dataCertaintyScore = clamp(dataCoverageRatio * 100);
  const sourceConsensusAvailable = realtimeSourceCount > 0;
  const sourceConsensusScore = !sourceConsensusAvailable
    ? 50
    : realtimeSourceCount >= 2 && quoteSpreadPct !== null
      ? clamp(100 - quoteSpreadPct * 220)
      : 58;
  const convergenceChecks = [
    Boolean(analysis.maBull && analysis.slopesUp),
    volumePassed,
    isSearchOnlyAsset ? momentumScore >= 60 : number(analysis.sectorScore) >= 60 && number(analysis.rsSector) >= 0,
    marketAvailable && number(analysis.marketScore) >= 55,
    historicalAvailable && historicalEdge.passed === true,
    riskVetoPassed
  ];
  const convergenceCount = convergenceChecks.filter(Boolean).length;
  const convergenceScore = clamp((convergenceCount / convergenceChecks.length) * 100);
  const preliminaryTrigger = Math.max(0, number(tradePlan.triggerPrice || tradePlan.entryPrice));
  const preliminaryStop = tradePlan.stopInvalid ? 0 : Math.max(0, number(tradePlan.stopLossPrice ?? tradePlan.stopPrice));
  const preliminaryTarget = Math.max(0, number(tradePlan.takeProfitPrice || tradePlan.targetPrice));
  const preliminaryRiskReward = preliminaryTrigger > preliminaryStop
    ? (preliminaryTarget - preliminaryTrigger) / (preliminaryTrigger - preliminaryStop)
    : 0;
  const boundaryAvailable = preliminaryTrigger > 0 && preliminaryStop > 0 && preliminaryStop < preliminaryTrigger;
  const boundaryScore = boundaryAvailable
    ? clamp(48 + Math.min(2.5, preliminaryRiskReward) * 18 - Math.max(0, ((preliminaryTrigger - preliminaryStop) / preliminaryTrigger * 100) - 10) * 2)
    : 50;
  const factors = [
    factor({
      id: "support",
      name: "关键位防守",
      score: supportPassed ? 100 : 20,
      passed: supportPassed,
      available: !isSearchOnlyAsset && Boolean(support && hasValidLatest),
      weight: 8,
      source: quoteSource,
      detail: isSearchOnlyAsset
        ? `${assetLabel} 不适用涨停日低点锚定`
        : support && hasValidLatest
          ? `涨停日低点 ${fmt(support, 2)}，现价距离 ${fmt(((latest / support) - 1) * 100)}%`
          : "近期未识别到可用涨停锚点或有效现价"
    }),
    factor({
      id: "avwap",
      name: isSearchOnlyAsset ? "近期均价" : "资金成本",
      score: avwap && hasValidLatest ? (latest >= avwap ? 90 : 30) : 45,
      passed: Boolean(avwap && hasValidLatest && latest >= avwap),
      available: Boolean(avwap && hasValidLatest),
      weight: 6,
      source: quoteSource,
      detail: avwap && hasValidLatest
        ? `${isSearchOnlyAsset ? "近10日成交均价" : "涨停锚定均价"} ${fmt(avwap, 2)}，现价 ${latest >= avwap ? "位于上方" : "位于下方"}`
        : "锚定均价或有效现价暂不可用"
    }),
    factor({
      id: "trend",
      name: "趋势结构",
      score: analysis.maBull && analysis.slopesUp ? 95 : analysis.maBull ? 72 : 38,
      passed: Boolean(analysis.maBull && analysis.slopesUp),
      available: Boolean(number(analysis.ma5) && number(analysis.ma10) && number(analysis.ma20)),
      weight: 8,
      source: quoteSource,
      detail: `${analysis.trendLabel || "趋势待确认"} · MA5 ${fmt(analysis.ma5, 2)} / MA10 ${fmt(analysis.ma10, 2)} / MA20 ${fmt(analysis.ma20, 2)}`
    }),
    factor({
      id: "momentum",
      name: "多周期动量",
      score: momentumScore,
      passed:
        stockReturn3 !== null &&
        stockReturn5 !== null &&
        stockReturn3 >= 0 &&
        stockReturn5 >= 0 &&
        latest >= number(analysis.ma5),
      available: diagnostics.available,
      weight: 5,
      source: quoteSource,
      detail: `1/3/5/10日 ${pct(diagnostics.return1)} / ${pct(stockReturn3)} / ${pct(stockReturn5)} / ${pct(diagnostics.return10)}`
    }),
    factor({
      id: "volume",
      name: "量价承接",
      score: volumeScore,
      passed: volumePassed,
      available: volumeAvailable,
      weight: 7,
      source: quoteSource,
      detail: `量能倍数 ${fmt(analysis.volumeRatio, 2)}x · 收盘位置 ${fmt(number(analysis.closePosition) * 100)}% · 相对换手 ${fmt(analysis.relativeTurnover, 2)}x`
    }),
    factor({
      id: "volatility",
      name: "波动收敛",
      score: volatilityScore,
      passed: volatilityPassed,
      available: diagnostics.volatilityAvailable,
      weight: 5,
      source: quoteSource,
      detail: `ATR14 ${fmt(diagnostics.atrPercent, 2)}% · 近3日振幅 ${fmt(diagnostics.recentAmplitude, 2)}% · 收敛比 ${fmt(diagnostics.compressionRatio, 2)}x`
    }),
    factor({
      id: "pattern",
      name: "形态与筹码",
      score: patternScore,
      passed: patternLabels.length >= 2 && !analysis.chipLocalVeto,
      available: patternAvailable,
      weight: 5,
      source: "事件形态·筹码代理",
      detail: patternAvailable
        ? `${patternLabels.join("、") || "暂未形成共振形态"} · 筹码锁定 ${fmt(analysis.chipLockScore, 0)}${nullableNumber(analysis.chipLockScore) === null ? "" : "分"} · 下跌量占比 ${nullableNumber(analysis.downVolumeShare) === null ? "--" : `${fmt(number(analysis.downVolumeShare) * 100)}%`}`
        : "缺少涨停事件锚点，形态因子不计入"
    }),
    factor({
      id: "sector",
      name: "相对板块",
      score: clamp(number(analysis.sectorScore) * 0.55 + clamp(55 + number(analysis.rsSector) * 8) * 0.45),
      passed: number(analysis.rsSector) >= 0 && number(analysis.sectorScore) >= 60,
      available: sectorAvailable,
      weight: 8,
      source: "板块横向比较",
      detail: isSearchOnlyAsset
        ? `${assetLabel} 不纳入涨停板块横向排名`
        : `板块 ${fmt(analysis.sectorScore, 0)} 分 · 近3日相对强度 ${pct(analysis.rsSector)} · 个股排名 ${analysis.sectorRank ? `#${analysis.sectorRank}` : "--"}`
    }),
    factor({
      id: "ladder",
      name: "板块涨停梯队",
      score: number(analysis.sectorLadderScore),
      passed: number(analysis.sectorLadderScore) >= 65 && number(ladder.breakRate) <= 0.32,
      available: ladderAvailable,
      weight: 5,
      source: "涨停专题·梯队模型",
      detail: ladderAvailable
        ? `${ladder.state || "梯队待确认"} ${fmt(analysis.sectorLadderScore, 0)}分 · ${number(ladder.currentLimitUps)}只涨停 · 最高${number(ladder.maxHeight)}板 · 晋级${fmt(number(ladder.promotionRate) * 100)}%`
        : "板块梯队数据暂不可用，按缺失处理而非记0分"
    }),
    factor({
      id: "firstBoard",
      name: "涨停质量",
      score: number(firstBoard.score),
      passed: Boolean(firstBoard.matched),
      available: firstBoardAvailable,
      weight: 5,
      source: "涨停专题·封板字段",
      detail: firstBoardAvailable
        ? `${firstBoard.summary} · 首封 ${firstBoard.firstSealTime || "--"} · 开板 ${number(firstBoard.openBoardCount)}次 · 涨停换手 ${fmt(firstBoard.turnover)}%`
        : "首次封板、开板次数、封单/流通市值等待专题字段"
    }),
    factor({
      id: "market",
      name: "市场情绪",
      score: number(analysis.marketScore, 50),
      passed: number(analysis.marketScore) >= 60 && number(marketEmotion.limitDownRatio) <= 0.35,
      available: marketAvailable,
      weight: 5,
      source: "全市场宽度·涨跌停",
      detail: `${marketEmotion.state || "环境评分"} ${fmt(analysis.marketScore, 0)}${nullableNumber(analysis.marketScore) === null ? "" : "分"} · 涨停 ${fmt(marketEmotion.limitUpCount, 0)} / 跌停 ${fmt(marketEmotion.limitDownCount, 0)}`
    }),
    factor({
      id: "information",
      name: "信息催化",
      score: number(analysis.infoScore, 50),
      passed: number(analysis.infoScore) >= 60 && number(analysis.infoRiskSeverity) < 2,
      available: informationAvailable,
      weight: 6,
      source: thsActive ? "同花顺/公告/资讯聚合" : "公告/资讯聚合",
      detail: informationAvailable
        ? `有效事件 ${announcements.length} 条 · 催化 ${fmt(analysis.infoScore, 0)}${nullableNumber(analysis.infoScore) === null ? "" : "分"} · 风险级别 ${fmt(analysis.infoRiskSeverity, 0)}`
        : "公告与资讯催化字段暂不可用，本次不计入诊断分"
    }),
    factor({
      id: "historical",
      name: "历史有效性",
      score: historicalScore,
      passed: Boolean(historicalEdge.passed),
      available: historicalAvailable,
      weight: 6,
      source: "历史回放·样本门槛",
      detail: historicalAvailable
        ? `样本 ${number(historicalEdge.sampleCount)} · 5日胜率 ${fmt(historicalEdge.winRate5)}% · 均值 ${pct(historicalEdge.average5, 2)} · 最差回撤 ${fmt(historicalEdge.worstMdd5)}%`
        : "相同策略组合样本不足，不把未知结果当作负分"
    }),
    factor({
      id: "liquidity",
      name: "流动性质量",
      score: liquidityScore,
      passed: liquidityPassed,
      available: liquidityAvailable,
      weight: 4,
      source: quoteSource,
      detail: `成交额 ${money(amount)} · 换手 ${fmt(turnover)}% · ${liquidityPassed ? "满足基础流动性门槛" : "需注意冲击成本"}`
    }),
    factor({
      id: "execution",
      name: "执行准备度",
      score: executionScore,
      passed: Boolean(executionReadiness.canExecute) && executionScore >= 68,
      available: executionAvailable,
      weight: 7,
      source: "风控预算·成交条件",
      detail: executionAvailable
        ? `${executionStatusLabel(executionReadiness.status)} · ${executionReadiness.summary || "等待条件确认"} · 风险收益比 ${unit(tradePlan.riskReward, 2, "x")}`
        : "执行准备度尚未计算"
    }),
    factor({
      id: "risk",
      name: "风险否决",
      score: riskVetoPassed ? clamp(100 - number(analysis.riskPenalty)) : 15,
      passed: riskVetoPassed,
      available: true,
      weight: 10,
      source: "硬规则·反证优先",
      detail: risks.length ? risks.slice(0, 3).join("；") : "未发现系统级硬风险；仍需服从结构失效价"
    }),
    factor({
      id: "dataCertainty",
      name: "关键数据完整度",
      score: dataCertaintyScore,
      passed: dataCoverageRatio >= 0.75,
      available: true,
      weight: 4,
      source: "行情·历史·板块·策略证据清单",
      detail: `${dataChecks.filter(Boolean).length}/${dataChecks.length} 类关键证据可用 · 日线 ${history.length} 根 · 缺失项不按0分伪装`
    }),
    factor({
      id: "sourceConsensus",
      name: "多源行情一致性",
      score: sourceConsensusScore,
      passed: realtimeSourceCount >= 2 && quoteSpreadPct !== null && quoteSpreadPct <= 0.2,
      available: sourceConsensusAvailable,
      weight: 4,
      source: "同花顺主线·东方财富·腾讯交叉校验",
      detail: sourceConsensusAvailable
        ? `${federation.status || "行情源状态待确认"} · 实时源 ${realtimeSourceCount} 个 · 价差 ${quoteSpreadPct === null ? "--" : `${fmt(quoteSpreadPct, 3)}%`}`
        : "本轮没有可核验的实时行情源状态"
    }),
    factor({
      id: "evidenceConvergence",
      name: "独立证据共振",
      score: convergenceScore,
      passed: convergenceCount >= 4 && riskVetoPassed,
      available: true,
      weight: 5,
      source: "趋势·量价·板块·市场·历史·风控",
      detail: `${convergenceCount}/${convergenceChecks.length} 类相互独立证据同向；同类技术指标不重复计票`
    }),
    factor({
      id: "boundaryClarity",
      name: "失效边界清晰度",
      score: boundaryScore,
      passed: boundaryAvailable && preliminaryRiskReward >= 1.5,
      available: boundaryAvailable,
      weight: 5,
      source: "确认价·失效价·目标参考",
      detail: boundaryAvailable
        ? `确认 ${fmt(preliminaryTrigger, 2)} · 失效 ${fmt(preliminaryStop, 2)} · 风险收益比 ${fmt(preliminaryRiskReward, 2)}x`
        : "确认位或结构失效位不足，不能形成可复核预案"
    })
  ];
  const availableFactors = factors.filter((item) => item.available);
  const availableWeight = availableFactors.reduce((sum, item) => sum + item.weight, 0);
  const weightedScore = availableWeight
    ? Math.round(
        availableFactors.reduce((sum, item) => sum + item.score * item.weight, 0) /
          availableWeight
      )
    : 50;
  const factorEngine = {
    total: factors.length,
    available: availableFactors.length,
    coverage: Math.round((availableFactors.length / factors.length) * 100),
    strong: availableFactors.filter((item) => item.status === "strong").length,
    neutral: availableFactors.filter((item) => item.status === "neutral").length,
    risk: availableFactors.filter((item) => !item.passed).length,
    weightedScore,
    thsActive,
    providerLabel: thsActive
      ? "同花顺行情增强已启用"
      : "免费行情计算模式（可选同花顺增强）",
    note: "缺失因子显示“待增强”且不按0分计入；确定性只衡量证据质量、来源一致和边界清晰，不代表收益确定。"
  };
  const certaintyFactors = factors.filter((item) =>
    ["dataCertainty", "sourceConsensus", "evidenceConvergence", "boundaryClarity"].includes(item.id)
  );
  const availableCertaintyFactors = certaintyFactors.filter((item) => item.available);
  const certaintyScore = availableCertaintyFactors.length
    ? Math.round(availableCertaintyFactors.reduce((sum, item) => sum + item.score, 0) / availableCertaintyFactors.length)
    : 50;
  const verdict =
    !supportPassed || qualification.riskVetoPassed === false || score < 50
      ? "风险观察"
      : score >= 80 && analysis.alertQualified
        ? "强势共振"
        : score >= 65
          ? "结构可跟踪"
          : "等待确认";
  const trigger = preliminaryTrigger;
  const stop = preliminaryStop;
  const target = preliminaryTarget;
  const invalidations = isSearchOnlyAsset
    ? [
        "跌破近期结构低点且量能同步放大",
        avwap ? `放量跌破 ${fmt(avwap, 2)} 且次日不能收回` : "放量下跌且趋势同步转弱",
        "均线转为空头排列或波动率异常放大"
      ]
    : [
        support ? `收盘有效跌破 ${fmt(support, 2)}（涨停日最低价）` : "结构低点被有效跌破",
        avwap ? `放量跌破 ${fmt(avwap, 2)} 且次日不能收回` : "放量下跌且板块同步转弱",
        "板块强度连续两日跌出市场前50%"
      ];
  const validHistory = history.filter((item: ReviewHistoryBar) => number(item?.close) > 0);
  const recent20 = validHistory.slice(-20);
  const recent60 = validHistory.slice(-60);
  const high20 = recent20.length >= 20
    ? Math.max(...recent20.map((item: ReviewHistoryBar) => number(item.high)))
    : null;
  const low20 = recent20.length >= 20
    ? Math.min(...recent20.map((item: ReviewHistoryBar) => number(item.low)))
    : null;
  const high60 = recent60.length >= 60
    ? Math.max(...recent60.map((item: ReviewHistoryBar) => number(item.high)))
    : null;
  const low60 = recent60.length >= 60
    ? Math.min(...recent60.map((item: ReviewHistoryBar) => number(item.low)))
    : null;
  const rangePosition20 =
    high20 !== null && low20 !== null && high20 > low20
      ? clamp(((latest - low20) / (high20 - low20)) * 100)
      : null;
  const strongFactors = availableFactors
    .filter((item) => item.passed && item.status === "strong")
    .sort((left, right) => right.score - left.score)
    .slice(0, 4);
  const riskFactors = availableFactors
    .filter((item) => !item.passed)
    .sort((left, right) => left.score - right.score)
    .slice(0, 4);
  const pendingFactors = factors.filter((item) => !item.available);
  const attackTrigger = Math.max(trigger, platformHigh || 0, number(analysis.ma5), latest);
  const balanceLevel = avwap || number(analysis.ma10) || support || latest;
  const defenseLevel = stop || support || low20 || null;
  const volumeCondition = volumeAvailable
    ? `${fmt(analysis.volumeRatio, 2)}x`
    : "待补";
  const attackCondition = isSearchOnlyAsset
    ? `收盘站稳 ${fmt(attackTrigger, 2)}，MA5/MA10 保持上行，量能 ${volumeCondition} 不出现失控放大`
    : `收盘站稳 ${fmt(attackTrigger, 2)}，量能 ${volumeCondition} 不出现失控放大，板块强度不低于 65 分`;
  const balanceInvalidation = isSearchOnlyAsset
    ? `放量跌破 ${fmt(balanceLevel, 2)}，或 MA20 与市场环境同步转弱`
    : `放量跌破 ${fmt(balanceLevel, 2)}，或相对板块强度继续转负`;
  const defenseCondition = isSearchOnlyAsset
    ? `收盘跌破 ${fmt(defenseLevel, 2)}，或风险否决、趋势转空、公告风险任一项触发`
    : `收盘跌破 ${fmt(defenseLevel, 2)}，或风险否决、板块退潮、公告风险任一项触发`;
  const scenarios = [
    {
      id: "attack",
      name: "进攻确认",
      probability:
        score >= 75 &&
        (isSearchOnlyAsset
          ? Boolean(analysis.maBull && analysis.slopesUp)
          : number(analysis.sectorScore) >= 65)
          ? "优先观察"
          : "条件不足",
      condition: attackCondition,
      action: "只记录突破后的承接和收盘质量；未同时满足量价与板块条件时不升级结论。",
      invalidation: `盘中突破但收盘重新跌回 ${fmt(balanceLevel, 2)} 下方`
    },
    {
      id: "balance",
      name: "承接整理",
      probability:
        supportPassed && volumeAvailable && number(analysis.volumeRatio) <= 1.5
          ? "基准情景"
          : volumeAvailable
            ? "需谨慎"
            : "量能待补",
      condition: `价格运行在 ${fmt(defenseLevel, 2)} 至 ${fmt(attackTrigger, 2)} 之间，量能保持温和或继续收敛`,
      action: "观察关键成本、MA5/MA10 与板块相对强度是否同步改善，等待新的确认信号。",
      invalidation: balanceInvalidation
    },
    {
      id: "defense",
      name: "防守触发",
      probability: riskFactors.length || !supportPassed ? "风险偏高" : "备用预案",
      condition: defenseCondition,
      action: "将结论降为风险观察，停止沿用原确认价和目标参考，重新等待结构建立。",
      invalidation: `重新站回 ${fmt(balanceLevel, 2)} 且风险项完成复核`
    }
  ];
  return {
    decision: buildStockReviewDecision(payload, marketSnapshot),
    security: payload?.security || {
      code: quote.code || "",
      name: quote.name || quote.code || "",
      secid: quote.secid || ""
    },
    quote,
    analysis,
    score,
    grade: analysis.grade || (score >= 85 ? "S" : score >= 75 ? "A" : score >= 60 ? "B" : "C"),
    verdict,
    factors,
    factorEngine,
    certainty: {
      score: certaintyScore,
      label: certaintyScore >= 80 ? "证据较完整" : certaintyScore >= 65 ? "中等确定性" : "仍需补证据",
      passed: availableCertaintyFactors.filter((item) => item.passed).length,
      available: availableCertaintyFactors.length,
      total: certaintyFactors.length,
      note: "该分数回答“证据有多可靠”，不回答“未来一定涨不涨”。"
    },
    risks,
    plan: {
      signal: supportPassed
        ? (tradePlan.signal || analysis.actionSignal || "WAIT")
        : "WAIT",
      trigger: trigger || null,
      stop: stop || null,
      target: target || null,
      riskReward: trigger > stop && stop > 0 && target > trigger ? (target - trigger) / (trigger - stop) : null,
      position: number(tradePlan.positionSizePercent),
      invalidations
    },
    diagnostics: {
      available: diagnostics.available,
      volatilityAvailable: diagnostics.volatilityAvailable,
      return1: diagnostics.return1,
      return3: stockReturn3,
      return5: diagnostics.return5,
      return10: diagnostics.return10,
      atrPercent: diagnostics.atrPercent,
      recentAmplitude: diagnostics.recentAmplitude,
      compressionRatio: diagnostics.compressionRatio,
      high20,
      low20,
      high60,
      low60,
      rangePosition20,
      maxDrawdown: nullableNumber(analysis.maxDrawdown),
      maxDrawdownLabel: isSearchOnlyAsset ? "20日区间幅度" : "最大回撤",
      closePosition:
        nullableNumber(analysis.closePosition) === null
          ? null
          : number(analysis.closePosition) * 100,
      volumeRatio: nullableNumber(analysis.volumeRatio),
      relativeTurnover: nullableNumber(analysis.relativeTurnover)
    },
    keyLevels: [
      { id: "trigger", label: "确认位", value: attackTrigger, tone: "up", source: platformHigh ? "平台高点/系统触发" : "系统触发价" },
      { id: "avwap", label: "成本锚", value: avwap, tone: "", source: avwap ? (isSearchOnlyAsset ? "近10日成交均价" : "涨停锚定均价") : "当前缺失" },
      { id: "support", label: isSearchOnlyAsset ? "近期支撑" : "关键支撑", value: support, tone: "", source: support ? (isSearchOnlyAsset ? "近期结构低点" : "涨停日低点") : "当前缺失" },
      { id: "defense", label: "结构失效", value: defenseLevel, tone: "down", source: "系统止损/结构低点" },
      { id: "high20", label: "20日高点", value: high20, tone: "", source: high20 === null ? "历史不足" : "日线计算" },
      { id: "low20", label: "20日低点", value: low20, tone: "", source: low20 === null ? "历史不足" : "日线计算" }
    ],
    scenarios,
    factorLeaders: {
      strong: strongFactors,
      risk: riskFactors,
      pending: pendingFactors
    },
    checklist: {
      confirmed: strongFactors.map((item) => `${item.name}：${item.detail}`),
      risks: riskFactors.map((item) => `${item.name}：${item.detail}`),
      pending: pendingFactors.map((item) => `${item.name}：${item.detail}`)
    },
    evidence: isSearchOnlyAsset
      ? [
          `${assetLabel} 主动搜索结果，结构评分 ${score} 分，策略匹配率 ${number(analysis.strategyMatchRate)}%。`,
          `近3日涨跌 ${pct(analysis.stockReturn3)}，量能倍数 ${fmt(analysis.volumeRatio, 2)}x。`,
          `${analysis.trendLabel || "趋势待确认"}，收盘位置 ${fmt(number(analysis.closePosition) * 100)}%。`
        ]
      : [
          `当前 ${analysis.exactNode || analysis.nextNode || "非精确观察节点"}，MRS ${score} 分，策略匹配率 ${number(analysis.strategyMatchRate)}%。`,
          `最大回撤 ${fmt(analysis.maxDrawdown)}%，板前20日涨幅 ${fmt(analysis.preLimitReturn20)}%，近60日涨停 ${number(analysis.eventCount60)} 次。`,
          `个股近3/5日 ${pct(analysis.stockReturn3)} / ${pct(stockReturn5)}，相对板块 ${pct(analysis.rsSector)}。`,
          ladderAvailable
            ? `板块梯队 ${ladder.state || "待确认"}，最高 ${number(ladder.maxHeight)} 板，晋级率 ${fmt(number(ladder.promotionRate) * 100)}%，炸板率 ${fmt(number(ladder.breakRate) * 100)}%。`
            : "板块涨停梯队数据暂缺，本次不会用缺失字段推断强弱。",
          firstBoardAvailable
            ? `${firstBoard.summary}，首封 ${firstBoard.firstSealTime || "--"}，开板 ${number(firstBoard.openBoardCount)} 次。`
            : "封板专题字段暂缺；涨停质量因子标记为待增强。",
          historicalAvailable
            ? `历史同组合 ${number(historicalEdge.sampleCount)} 个样本，5日胜率 ${fmt(historicalEdge.winRate5)}%，平均收益 ${pct(historicalEdge.average5, 2)}。`
            : "历史同组合样本不足，当前不据此放大仓位。"
        ],
    updatedAt: payload?.updatedAt || new Date().toISOString()
  };
}

export function restoreStockReviewSnapshot(snapshot: StockReviewSnapshot | Record<string, unknown> | null | undefined): StockReviewSnapshot | null {
  if (!snapshot || typeof snapshot !== "object") return null;
  const typed = snapshot as Partial<StockReviewSnapshot>;
  const hasDetailedEvidence =
    typed.diagnostics &&
    Array.isArray(typed.keyLevels) &&
    typed.factorLeaders &&
    typed.checklist &&
    Array.isArray(typed.scenarios);
  if (hasDetailedEvidence) return typed as StockReviewSnapshot;
  const factors: StockReviewFactor[] = Array.isArray(typed.factors) ? typed.factors : [];
  const rawPlan = typed.plan;
  return {
    ...typed,
    factors,
    factorEngine: typed.factorEngine || {
      total: factors.length,
      available: factors.filter((item) => item?.available !== false).length,
      coverage: 0,
      strong: 0,
      risk: 0,
      weightedScore: number(typed.score, 50),
      thsActive: false,
      providerLabel: "旧版复盘档案",
      note: "该档案未保存新版详细证据，系统不会用缺失字段回填历史结论。"
    },
    certainty: typed.certainty || {
      score: 50,
      label: "旧档案不可回填",
      passed: 0,
      available: 0,
      total: 4,
      note: "旧版没有保存确定性证据，不根据事后数据补写。"
    },
    risks: Array.isArray(typed.risks) ? typed.risks : [],
    evidence: Array.isArray(typed.evidence) ? typed.evidence : [],
    plan: {
      ...(rawPlan || {}),
      invalidations: Array.isArray(rawPlan?.invalidations)
        ? rawPlan.invalidations
        : []
    },
    legacyDetailUnavailable: true
  };
}

export function resolveStockReviewPlanRows(data: StockReviewSnapshot | null | undefined): StockReviewPlanRow[] {
  const code = String(data?.security?.code || "");
  if (!code || typeof window === "undefined") return [];
  try {
    const matched = readTrendPlans(window.localStorage).plans.filter((item) => item.candidate?.security?.code === code);
    if (!matched.length) return [];
    const latest = nullableNumber(data?.quote?.latest ?? data?.analysis?.quote?.latest);
    const changePct = nullableNumber(data?.quote?.changePct);
    const quotes = latest !== null && latest > 0
      ? { [code]: { code, name: data?.quote?.name || data?.security?.name || code, latest, changePct } }
      : {};
    return reconcilePlansAfterClose(matched, quotes);
  } catch {
    return [];
  }
}

/** 个股复盘页给 AI 的补充要点：复盘结论、已确认事实、风险和强弱因子（只取文字，最多 8 条）。 */
export function stockReviewContext(stock: StockReviewSnapshot | null | undefined): string[] {
  const lines = [
    stock?.decision?.headline ? `复盘结论：${stock.decision.headline}` : "",
    stock?.verdict ? `诊断：${stock.verdict}` : "",
    ...(Array.isArray(stock?.checklist?.confirmed) ? stock.checklist.confirmed.slice(0, 2).map((item: string) => `已确认：${item}`) : []),
    ...(Array.isArray(stock?.checklist?.risks) ? stock.checklist.risks.slice(0, 2).map((item: string) => `风险：${item}`) : []),
    ...(Array.isArray(stock?.factorLeaders?.strong) && stock.factorLeaders.strong.length ? [`强势因子：${stock.factorLeaders.strong.slice(0, 4).map((item) => item?.name).filter(Boolean).join("、")}`] : []),
    ...(Array.isArray(stock?.factorLeaders?.risk) && stock.factorLeaders.risk.length ? [`风险因子：${stock.factorLeaders.risk.slice(0, 4).map((item) => item?.name).filter(Boolean).join("、")}`] : [])
  ];
  return lines.filter((line) => typeof line === "string" && line.trim()).map((line) => line.slice(0, 60)).slice(0, 8);
}

export type StockReviewQuickTarget = {
  security: Security;
  tag: string;
  tone: "holding" | "plan" | "leader";
};

export function buildStockReviewQuickTargets(
  holdings: ReviewHoldingRef[] | undefined,
  marketLeaders: MarketReviewLeaderRow[] | undefined
): StockReviewQuickTarget[] {
  const seen = new Set<string>();
  const list: StockReviewQuickTarget[] = [];
  const push = (codeRaw: unknown, nameRaw: unknown, secidRaw: unknown, tag: string, tone: StockReviewQuickTarget["tone"]) => {
    const code = String(codeRaw || "").trim();
    if (!/^\d{6}$/.test(code) || seen.has(code) || list.length >= 12) return;
    seen.add(code);
    list.push({
      security: { code, name: String(nameRaw || code), secid: String(secidRaw || "") },
      tag,
      tone
    });
  };
  for (const h of Array.isArray(holdings) ? holdings : []) {
    if (Number(h?.shares) > 0) push(h.code, h.name, h.secid, "持仓", "holding");
  }
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const plans = readTrendPlans(window.localStorage).plans.filter((p) => !p.archivedAt);
      for (const p of plans) {
        push(p.candidate.security.code, p.candidate.security.name, p.candidate.security.secid, "计划", "plan");
      }
    }
  } catch {
    // ignore localStorage restrictions
  }
  for (const leader of Array.isArray(marketLeaders) ? marketLeaders : []) {
    const boards = number(leader.consecutiveBoards);
    push(leader.code, leader.name, leader.secid, boards > 1 ? `${boards}板` : "首板", "leader");
  }
  return list;
}

export function buildStockQuickPlanModalTarget(
  data: StockReviewSnapshot | null | undefined,
  stockSecurity: { code: string; name: string; secid: string; assetType?: Security["assetType"] | undefined },
  latestPrice: number
): QuickPlanTarget {
  const refPrice =
    Number.isFinite(latestPrice) && latestPrice > 0
      ? latestPrice
      : nullableNumber(data?.plan?.trigger ?? data?.quote?.preClose);
  const initialStopPrice = nullableNumber(data?.plan?.stop ?? data?.decision?.levels?.stop);
  const initialTargetPrice = nullableNumber(data?.plan?.target ?? data?.decision?.levels?.target);
  const triggerEntry = nullableNumber(data?.plan?.trigger);
  return {
    code: stockSecurity.code,
    name: stockSecurity.name,
    secid: stockSecurity.secid,
    assetType: data?.security?.assetType,
    referencePrice: refPrice,
    ...(triggerEntry ? { initialBuyLow: triggerEntry, initialBuyHigh: triggerEntry } : {}),
    initialStopPrice,
    initialTargetPrice,
    asOf: data?.updatedAt?.slice(0, 10),
    planSourceLabel: initialStopPrice || initialTargetPrice || triggerEntry ? "复盘计划价位" : undefined,
    defaultNote: data?.decision?.headline || data?.verdict || "专业复盘转入次日观察",
    source: "专业复盘"
  };
}

export function saveFallbackStockQuickPlan(
  stock: StockReviewSnapshot | null,
  sec: { code: string; name: string; secid: string },
  latestPrice?: number | null
): { ok: true; message: string } | { ok: false; message: string } {
  if (typeof window === "undefined" || !window.localStorage) {
    return { ok: false, message: "当前环境不支持保存本地计划" };
  }
  const refPrice = typeof latestPrice === "number" && Number.isFinite(latestPrice) && latestPrice > 0 ? latestPrice : null;
  const planStop =
    stock?.security?.code === sec.code && typeof stock?.plan?.stop === "number" && Number.isFinite(stock.plan.stop) && stock.plan.stop > 0
      ? stock.plan.stop
      : null;
  const derivedStopPct =
    refPrice !== null && planStop !== null && refPrice > planStop
      ? Math.round(((refPrice - planStop) / refPrice) * 10000) / 100
      : null;
  const stopPercent = derivedStopPct !== null && derivedStopPct >= 1 && derivedStopPct <= 20 ? derivedStopPct : undefined;
  const res = saveQuickObservationPlan(window.localStorage, {
    code: sec.code,
    name: sec.name,
    secid: sec.secid,
    referencePrice: refPrice,
    ...(stopPercent !== undefined ? { stopPercent } : {}),
    asOf: stock?.updatedAt?.slice(0, 10),
    reason: stock?.decision?.headline || stock?.verdict || "专业复盘转入次日观察",
    source: "专业复盘"
  });
  if (!res.ok) return { ok: false, message: `加入驾驶舱失败：${res.error}` };
  return { ok: true, message: res.created ? "已加入今日驾驶舱" : "该股票已在今日驾驶舱" };
}

export function persistLocalStockMonitor(
  stockCode: string,
  normalized: StockMonitorConfig
): { ok: boolean; configs: Record<string, StockMonitorConfig> } {
  const current = loadMonitors();
  const nextStore = {
    ...current,
    configs: { ...current.configs, [stockCode]: normalized }
  };
  const ok = saveSafeLocalJson(STOCK_MONITOR_STORAGE_KEY, nextStore, isUsableMonitorStorage);
  if (ok && typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    const event =
      typeof CustomEvent === "function"
        ? new CustomEvent(STOCK_MONITORS_UPDATED_EVENT)
        : ({ type: STOCK_MONITORS_UPDATED_EVENT } as Event);
    window.dispatchEvent(event);
  }
  return { ok, configs: nextStore.configs };
}

export async function resolveReviewStockTarget(
  target: { code?: string | undefined; name: string },
  marketLeaders: MarketReviewLeaderRow[] | undefined,
  holdings: ReviewHoldingRef[],
  searchFn: ((keyword: string) => Promise<Security[]>) | undefined
): Promise<{ matched: Security | ReviewSecurityRef } | { fallbackQuery: string }> {
  const cleanCode = String(target.code || "").trim();
  const cleanName = String(target.name || "").trim();
  if (/^\d{6}$/.test(cleanCode)) {
    return { matched: { code: cleanCode, name: cleanName || cleanCode } };
  }
  const leaderMatch = (marketLeaders || []).find((item) => item.name === cleanName || item.code === cleanName);
  if (leaderMatch) return { matched: leaderMatch };
  const holdingMatch = holdings.find((item) => item.name === cleanName && item.code && /^\d{6}$/.test(item.code));
  if (holdingMatch?.code) {
    return {
      matched: {
        code: holdingMatch.code,
        name: holdingMatch.name || cleanName,
        ...(holdingMatch.secid ? { secid: holdingMatch.secid } : {})
      }
    };
  }
  if (cleanName && typeof searchFn === "function") {
    try {
      const matches = await searchFn(cleanName);
      if (Array.isArray(matches) && matches[0]) return { matched: matches[0] };
    } catch {
      // Fallback to prefilling stock search box below
    }
  }
  return { fallbackQuery: cleanName };
}

export function normalizeReviewAnalyzeTarget(security: Security | ReviewSecurityRef | string): Security | string {
  if (typeof security === "string") return security;
  return {
    code: security.code,
    name: security.name || security.code,
    secid: security.secid || "",
    ...(security.thscode ? { thscode: security.thscode } : {}),
    ...(security.marketName ? { marketName: security.marketName } : {}),
    ...(security.assetType ? { assetType: security.assetType } : {}),
    ...(security.defaultVisible !== undefined ? { defaultVisible: security.defaultVisible } : {})
  };
}
