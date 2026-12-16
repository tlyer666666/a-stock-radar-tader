import { marketCapitalization } from "../../domain/marketCapitalization";
import { fmt, fmtMoney, nullableNumber } from "../../domain/formatters";
import { clampNumber, normalizeRiskProfile, riskProfileLabel } from "../../domain/settings";
import type { PaperClosedPosition } from "../../domain/paperSimulationTypes";
import { paperPriceLimitRate } from "../paper-simulation/paperTradingRules";
import type { usePaperTrading } from "../paper-simulation/usePaperTrading";
import type { AnalysisPayload, AnalysisQuote } from "./analysisTypes";

export type DashboardPaperSummary = ReturnType<typeof usePaperTrading>["paperSummary"];

export function computeStockLimitPrices(
  quote: Pick<AnalysisQuote, "code" | "name" | "preClose" | "limitUp" | "limitDown"> & { quoteDate?: string | undefined },
  security: Pick<Security, "code" | "name">,
  assetLabel = ""
): { up: number | null; down: number | null } | null {
  if (assetLabel && assetLabel !== "股票") return null;
  const explicitUp = nullableNumber(quote.limitUp);
  const explicitDown = nullableNumber(quote.limitDown);
  const preClose = nullableNumber(quote.preClose);
  const qDate = typeof quote.quoteDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(quote.quoteDate.slice(0, 10))
    ? quote.quoteDate.slice(0, 10)
    : undefined;
  const rate = paperPriceLimitRate(
    String(quote.code || security.code || ""),
    String(quote.name || security.name || ""),
    qDate
  );
  if (rate === null) {
    return explicitUp || explicitDown ? { up: explicitUp, down: explicitDown } : null;
  }
  const preCents = preClose !== null && preClose > 0 ? Math.round(preClose * 100) : null;
  const ratePct = Math.round(rate * 100);
  const up = explicitUp !== null && explicitUp > 0
    ? explicitUp
    : preCents !== null
      ? Math.floor((preCents * (100 + ratePct)) / 100 + 0.5) / 100
      : null;
  const down = explicitDown !== null && explicitDown > 0
    ? explicitDown
    : preCents !== null
      ? Math.floor((preCents * (100 - ratePct)) / 100 + 0.5) / 100
      : null;
  return up !== null || down !== null ? { up, down } : null;
}

/**
 * 「一键平掉所有当前标的」必须走全平回调（closeAllPaperTrades）。
 * 未接线时回退到旧的“只平当前标的”，保证旧调用方/旧测试行为不变（向后兼容）。
 * 抽成纯函数是为了在没有 DOM 的测试环境里也能断言按钮实际绑定的回调。
 */
export const resolvePaperCloseAllHandler = (
  closeAll: ((reason?: PaperClosedPosition["closeReason"]) => void) | undefined,
  closeCurrent: ((reason?: PaperClosedPosition["closeReason"]) => void) | undefined
) => (typeof closeAll === "function" ? closeAll : closeCurrent);

/**
 * 判断个股今天是否摸到过涨/跌停价（是否需要订阅实时封单）：
 * 优先采用上游返回的正值涨跌停价，否则按整数分做四舍五入（避免二进制浮点 .xx5 边界差 1 分）；
 * 盘前/停牌 0 价不触发订阅；IPO 无涨跌幅时不订阅；算不出昨收时放行交给数据源判定。
 */
export function isSealWatchRelevant(
  quote: Pick<AnalysisQuote, "code" | "name" | "preClose" | "high" | "low" | "latest" | "limitUp" | "limitDown">,
  security: Pick<Security, "code" | "name">,
  assetLabel = ""
): boolean {
  if (assetLabel) return false;
  const preClose = nullableNumber(quote.preClose);
  if (preClose === null || preClose <= 0) return true;
  const rate = paperPriceLimitRate(String(quote.code || security.code || ""), String(quote.name || security.name || ""));
  if (rate === null) return false;
  const high = nullableNumber(quote.high);
  const low = nullableNumber(quote.low);
  const latest = nullableNumber(quote.latest);
  const explicitUp = nullableNumber(quote.limitUp);
  const explicitDown = nullableNumber(quote.limitDown);
  const preCents = Math.round(preClose * 100);
  const ratePct = Math.round(rate * 100);
  const upLimit = explicitUp !== null && explicitUp > 0
    ? explicitUp
    : Math.floor((preCents * (100 + ratePct)) / 100 + 0.5) / 100;
  const downLimit = explicitDown !== null && explicitDown > 0
    ? explicitDown
    : Math.floor((preCents * (100 - ratePct)) / 100 + 0.5) / 100;
  const nearUp = (value: number | null) => value !== null && value > 0 && value >= upLimit - 0.005;
  const nearDown = (value: number | null) => value !== null && value > 0 && value <= downLimit + 0.005;
  return nearUp(high) || nearUp(latest) || nearDown(low) || nearDown(latest);
}

export function sourceDisplayName(source: { id?: string | undefined; name?: string | undefined } | null | undefined): string {
  const id = String(source?.id || "").toLowerCase();
  if (id === "ths") return "同花顺";
  if (id === "eastmoney") return "东方财富";
  if (id === "tencent") return "腾讯";
  if (id === "fuyao") return "同花顺扶摇";
  if (id === "ths_free" || id === "ths-free") return "同花顺免费行情";
  if (id === "sina") return "新浪";
  if (id === "sohu") return "搜狐";
  return String(source?.name || "行情源");
}

export type RiskControlCheckItem = {
  name: string;
  ok: boolean;
  value: string;
};

export function deriveMarketWorkspaceMetrics(
  payload: AnalysisPayload,
  settings: Settings,
  paperSummary: DashboardPaperSummary,
  nowMs = Date.now()
) {
  const { quote, analysis: a, sector, security } = payload;
  const assetLabel = a.isSearchOnlyAsset
    ? String(a.assetLabel || quote.assetLabel || (security.assetType === "etf" ? "ETF" : "可转债"))
    : "";
  const isGeneralStock = !assetLabel && !a.limitEvent;
  const sealWatchRelevant = isSealWatchRelevant(quote, security, assetLabel);
  const latestPrice = nullableNumber(quote.latest);
  const changePercent = nullableNumber(quote.changePct);
  const priceAvailable = latestPrice !== null && latestPrice > 0;
  const up = priceAvailable && changePercent !== null && changePercent >= 0;
  const mrsScore = a.mrs ?? 0;
  const scoreTone: "good" | "warn" | "risk" = mrsScore >= 75 ? "good" : mrsScore >= 60 ? "warn" : "risk";
  const signal =
    a.grade === "S" ? "主线核心" : a.grade === "A" ? "主线回踩" : a.grade === "B" ? "等待确认" : "风险观察";
  const tradePlan = a.tradePlan || {};
  const tradeProjection = a.tradeProjection?.projection || {};
  const executionPolicy = a.executionPolicy || {};
  const edgeObject = a.historicalEdge && typeof a.historicalEdge === "object" ? a.historicalEdge : null;
  const historicalEdge = edgeObject
    ? (Number.isFinite(edgeObject.average5) ? edgeObject.average5 : Number.isFinite(edgeObject.winRate5) ? edgeObject.winRate5 : null)
    : Number.isFinite(a.historicalEdge) ? a.historicalEdge : null;
  const historicalEdgePassed = a.qualification?.historicalEdgePassed === true
    || (edgeObject?.passed === true);
  const qualityIndex = Number.isFinite(a.qualityIndex) ? a.qualityIndex : null;
  const marketCap = marketCapitalization(quote, a.marketCap);
  const marketCapInBn = marketCap === null ? null : marketCap / 1e8;
  const marketCapPassed =
    settings.minMarketCap <= 0 || (marketCap !== null && marketCap >= settings.minMarketCap * 1e8);
  const hasTradePlan = tradePlan.signal === "BUY" || tradePlan.signal === "BUY_AGGRESSIVE";
  const killReasons: string[] = Array.isArray(tradePlan.killSwitchReasons)
    ? tradePlan.killSwitchReasons.filter((reason: unknown): reason is string => typeof reason === "string")
    : [];
  const killReasonsText = killReasons
    .filter((reason) => !(hasTradePlan && reason === "未触发买入信号"))
    .slice(0, 3)
    .join("；");
  const executionFillRate = clampNumber(tradePlan.executionFillRatePercent, 0, 100, 100);
  const minExecutionRate = clampNumber(
    executionPolicy.minExecutionRatePercent ?? settings.minExecutionRatePercent,
    40,
    100,
    90
  );
  const minProjectedNetEdge = clampNumber(executionPolicy.minProjectedNetEdgePercent ?? settings.minProjectedNetEdgePercent, -2, 10, 0.2);
  const minExpectancy = clampNumber(executionPolicy.minExpectancyPoints ?? settings.minExpectancyPoints, -2, 8, 0.2);
  const minPaperWinRatePercent = clampNumber(settings.minPaperWinRatePercent ?? 52, 40, 90, 52);
  const minPaperRiskRewardRatio = clampNumber(settings.minPaperRiskRewardRatio ?? 1.15, 1, 3, 1.15);
  const executionRiskProfile = normalizeRiskProfile(executionPolicy.riskProfile);
  const executionRiskProfileLabel = riskProfileLabel(executionRiskProfile);
  const quoteAmount = nullableNumber(quote.amount);
  const turnoverPercent = nullableNumber(quote.turnover);
  const updatedAtSeconds = Number.isFinite(Date.parse(payload.updatedAt))
    ? Math.max(0, Math.round((nowMs - Date.parse(payload.updatedAt)) / 1000))
    : null;
  const marketReadinessPolicy = {
    minTurnoverPercent: clampNumber(settings.minTurnoverPercent ?? 0.4, 0, 20, 0.4),
    minQuoteAmount: clampNumber(settings.minQuoteAmount ?? 1200000, 0, 1_000_000_000, 1200000),
    maxQuoteAgeSeconds: clampNumber(settings.maxQuoteAgeSeconds ?? 480, 30, 1800, 480)
  };
  const riskControlsPass: RiskControlCheckItem[] = [
    {
      name: "市值过滤",
      ok: marketCapPassed,
      value: `${marketCapInBn !== null ? `${fmt(marketCapInBn)}亿` : "未知"}`
    },
    {
      name: "行情新鲜度",
      ok: updatedAtSeconds === null ? true : updatedAtSeconds <= marketReadinessPolicy.maxQuoteAgeSeconds,
      value: `${updatedAtSeconds === null ? "未知" : `${updatedAtSeconds}s / 阈值 ${marketReadinessPolicy.maxQuoteAgeSeconds}s`}`
    },
    {
      name: "成交额门槛",
      ok: quoteAmount !== null && quoteAmount >= 0 ? quoteAmount >= marketReadinessPolicy.minQuoteAmount : false,
      value: `${quoteAmount !== null && quoteAmount >= 0 ? fmtMoney(quoteAmount) : "未知"} / 阈值 ${fmtMoney(marketReadinessPolicy.minQuoteAmount)}`
    },
    {
      name: "换手率门槛",
      ok: turnoverPercent !== null && turnoverPercent >= 0 ? turnoverPercent >= marketReadinessPolicy.minTurnoverPercent : false,
      value: `${turnoverPercent !== null && turnoverPercent >= 0 ? `${turnoverPercent.toFixed(2)}%` : "未知"} / 阈值 ${marketReadinessPolicy.minTurnoverPercent}%`
    },
    {
      name: "历史边界",
      ok: historicalEdgePassed,
      value: historicalEdge !== null ? `${historicalEdge}%` : "待计算"
    },
    {
      name: "当日风险限额",
      ok: (executionPolicy.maxDailyRiskPercent || 0) > 0,
      value: `${executionPolicy.maxDailyRiskPercent || "--"}%`
    },
    {
      name: "成交率",
      ok: executionFillRate >= minExecutionRate,
      value: `${executionFillRate.toFixed(1)}% / 阈值 ${minExecutionRate}%`
    },
    {
      name: "最小预期净收益",
      ok: Number.isFinite(tradeProjection.projectedNetEdge) && (tradeProjection.projectedNetEdge ?? Number.NEGATIVE_INFINITY) >= minProjectedNetEdge,
      value: `${minProjectedNetEdge}%`
    },
    {
      name: "最小期望值",
      ok: Number.isFinite(tradeProjection.expectancyPoints) && (tradeProjection.expectancyPoints ?? Number.NEGATIVE_INFINITY) >= minExpectancy,
      value: `${minExpectancy}`
    },
    {
      name: "组合仓位上限",
      ok: (executionPolicy.maxPortfolioRiskPercent || 0) > 0,
      value: `${executionPolicy.maxPortfolioRiskPercent || "--"}%`
    },
    {
      name: "行业集中度",
      ok: Number.isFinite(executionPolicy.maxSectorExposurePercent ?? 45)
        ? paperSummary.currentSectorExposurePercent <= Number(executionPolicy.maxSectorExposurePercent ?? 45)
        : true,
      value: `${paperSummary.currentSectorName || "未知行业"} ${paperSummary.currentSectorExposurePercent.toFixed(1)}% / ${executionPolicy.maxSectorExposurePercent || "--"}%`
    },
    {
      name: "日内交易上限",
      ok: !paperSummary.dailyTradeSignal.blockedByDailyLimit,
      value: `${paperSummary.dailyTradeSignal.todayTradeCount}/${paperSummary.dailyTradeSignal.maxDailyTrades} 笔`
    },
    {
      name: "日内胜率",
      ok: paperSummary.dailyTradeSignal.todayClosedCount === 0 || paperSummary.dailyTradeSignal.todayWinRate >= minPaperWinRatePercent,
      value: `${paperSummary.dailyTradeSignal.todayClosedCount > 0 ? `${paperSummary.dailyTradeSignal.todayWinRate.toFixed(1)}%` : "--"} / 阈值 ${minPaperWinRatePercent}%`
    },
    {
      name: "风险收益比",
      ok: Number.isFinite(Number(tradeProjection.riskReward)) && Number(tradeProjection.riskReward) >= minPaperRiskRewardRatio,
      value: `风险收益比 ${tradeProjection.riskReward ?? "--"} / 阈值 ${minPaperRiskRewardRatio}`
    },
    {
      name: "仓位限额",
      ok: Number.isFinite(tradePlan.positionSizePercent) && Number(tradePlan.positionSizePercent) > 0,
      value: `${tradePlan.positionSizePercent ?? 0}%`
    }
  ];
  const computedLimitPrices = computeStockLimitPrices(quote, security, assetLabel);
  const isAtLimitUpToday = Boolean(
    !assetLabel &&
    priceAvailable &&
    computedLimitPrices?.up !== null &&
    computedLimitPrices?.up !== undefined &&
    latestPrice! >= computedLimitPrices.up - 0.005
  );
  const stockStatusTag = isAtLimitUpToday
    ? "当日涨停"
    : a.limitEvent
      ? (a.exactNode || a.nextNode || "涨停观察期")
      : "实时复盘";
  const providerTag = payload.actualProvider === "ths"
    ? "同花顺实时"
    : payload.actualProvider === "ths_free"
      ? "同花顺免费实时"
      : "免费实时行情";
  const sectorDisplayName = String(quote.industry || sector?.name || "").trim();
  const quoteRecord = quote as Record<string, unknown>;
  const floatCapRaw = nullableNumber(quoteRecord.floatMarketCap ?? quoteRecord.circulatingMarketCap);
  const floatCapInBn = floatCapRaw !== null && floatCapRaw > 0 ? floatCapRaw / 1e8 : null;
  const preCloseNum = nullableNumber(quote.preClose);
  const highNum = nullableNumber(quote.high);
  const lowNum = nullableNumber(quote.low);
  const amplitudePct = preCloseNum !== null && preCloseNum > 0 && highNum !== null && highNum > 0 && lowNum !== null && lowNum > 0 && highNum >= lowNum
    ? ((highNum - lowNum) / preCloseNum) * 100
    : null;
  const activeSecurityCode = String(quote.code || security.code || "").trim();
  const passedControlsCount = riskControlsPass.filter(item => item.ok).length;
  const failedGateNames = riskControlsPass.filter(item => !item.ok).map(item => item.name);

  return {
    assetLabel,
    isGeneralStock,
    sealWatchRelevant,
    latestPrice,
    changePercent,
    priceAvailable,
    up,
    mrsScore,
    scoreTone,
    signal,
    tradePlan,
    tradeProjection,
    executionPolicy,
    historicalEdge,
    historicalEdgePassed,
    qualityIndex,
    marketCap,
    marketCapInBn,
    marketCapPassed,
    hasTradePlan,
    killReasonsText,
    executionRiskProfileLabel,
    riskControlsPass,
    computedLimitPrices,
    stockStatusTag,
    providerTag,
    sectorDisplayName,
    floatCapInBn,
    amplitudePct,
    activeSecurityCode,
    passedControlsCount,
    failedGateNames
  };
}
