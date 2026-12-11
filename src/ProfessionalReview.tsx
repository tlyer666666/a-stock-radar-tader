import {
  Activity,
  AlertTriangle,
  Archive,
  ArrowLeft,
  BarChart3,
  BookOpenCheck,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  Download,
  Gauge,
  Layers3,
  LoaderCircle,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  Sparkles,
  Target,
  TrendingDown,
  TrendingUp,
  X
} from "lucide-react";
import { userErrorText } from "./userErrorText";
import { FormEvent, useEffect, useMemo, useRef, useState, type ComponentType, type CSSProperties, type ReactNode } from "react";
import type {
  AnalysisHistoricalEdge,
  AnalysisPayload,
  AnalysisQuote,
  AnalysisSummaryData
} from "./features/market/analysisTypes";
import { buildStockReviewDecision, legacyReviewDecision, type ReviewDecision } from "./reviewDecision";
export { buildStockReviewDecision } from "./reviewDecision";
import { loadSafeLocalJson, saveSafeLocalJson, hydrateFromNativeKv, mirrorToNativeKv } from "./safeStorage";
import { nullableNumber } from "./numericValue";
import { formatShanghaiDateTime, shanghaiDateTag, shanghaiDateTagFrom } from "./dateUtils";
import { isReviewRecord, type ReviewRecord } from "./reviewArchive";
import { createNumberFormatters } from "./domain/formatters";
import { isPreviewStockApi } from "./runtimeBridge";
import { AiMarketReviewPanel } from "./features/ai-review/AiMarketReviewPanel";
import { AiStockReviewPanel } from "./features/ai-picks/AiStockReviewPanel";
import { readTrendPlans, saveQuickObservationPlan, TREND_PLAN_STORAGE_KEY, writeTrendPlans } from "./trendWorkspace";
import { strategyName } from "./trendStrategyConfig";
import { reconcilePlansAfterClose, type PlanReconciliationRow } from "./features/cockpit/cockpitModel";
import { canOpenAgent, openAgentFor, openAgentPage } from "./features/ai-agent/agentModel";
import StockMonitorEditor from "./components/StockMonitorEditor";
import { STOCK_MONITOR_STORAGE_KEY, STOCK_MONITORS_UPDATED_EVENT, isUsableMonitorStorage, loadMonitors } from "./useStockMonitors";
import { normalizeStockMonitorConfig, type StockMonitorConfig } from "./stockMonitorRules";

type ReviewTab = "market" | "stock" | "archive";
type ReviewSecurityRef = {
  code: string;
  name?: string | undefined;
  secid?: string | undefined;
  thscode?: string | undefined;
  marketName?: string | undefined;
  assetType?: "stock" | "etf" | "convertibleBond" | undefined;
  defaultVisible?: boolean | undefined;
};

type ReviewRecordObject = Record<string, unknown>;
type ReviewHistoryBar = {
  date?: string | undefined;
  open?: number | undefined;
  high?: number | undefined;
  low?: number | undefined;
  close?: number | undefined;
  volume?: number | null | undefined;
  [key: string]: unknown;
};
type ReviewReturns = {
  r1?: number | null | undefined;
  r3?: number | null | undefined;
  r5?: number | null | undefined;
};
type MarketReviewIndexRow = {
  code: string;
  name?: string | undefined;
  date?: string | undefined;
  trend?: string | undefined;
  ma5?: number | null | undefined;
  ma20?: number | null | undefined;
  volumeRatio?: number | null | undefined;
  score?: number | null | undefined;
  returns?: ReviewReturns | undefined;
};
type MarketReviewSectorRow = {
  name: string;
  reviewRank?: number | undefined;
  state?: string | undefined;
  verdict?: string | undefined;
  poolLimitUps?: number | null | undefined;
  limitUps?: number | null | undefined;
  returns?: ReviewReturns | undefined;
  breadth?: number | null | undefined;
  amountHeat?: number | null | undefined;
  score?: number | null | undefined;
};
type MarketReviewLeaderRow = ReviewSecurityRef & {
  consecutiveBoards?: number | undefined;
  industry?: string | undefined;
  thsReason?: string | undefined;
  reason?: string | undefined;
};
type MarketReviewScenario = {
  id: string;
  tone?: string | undefined;
  name?: string | undefined;
  conditions?: string[] | undefined;
  action?: string | undefined;
  invalidation?: string | undefined;
};
type MarketReviewSnapshot = {
  date?: string | undefined;
  session?: string | undefined;
  generatedAt?: string | undefined;
  score?: number | undefined;
  verdict?: string | undefined;
  decision?: ReviewDecision | undefined;
  regime?: { tone?: string | undefined; name?: string | undefined; posture?: string | undefined } | undefined;
  market?: {
    available?: boolean | undefined;
    upCount?: number | undefined;
    flatCount?: number | undefined;
    downCount?: number | undefined;
    stockCount?: number | undefined;
    breadth?: number | undefined;
    averageReturn?: number | null | undefined;
  } | undefined;
  ecology?: {
    limitUpCount?: number | undefined;
    limitDownCount?: number | undefined;
    failedBoards?: number | undefined;
    promotionRate?: number | null | undefined;
    maxHeight?: number | null | undefined;
    sealRate?: number | null | undefined;
    firstBoards?: number | undefined;
    continuationBoards?: number | undefined;
  } | undefined;
  evidence?: string[] | undefined;
  riskSignals?: string[] | undefined;
  indices?: MarketReviewIndexRow[] | undefined;
  focusSectors?: MarketReviewSectorRow[] | undefined;
  leaders?: MarketReviewLeaderRow[] | undefined;
  dimensions?: Record<string, number> | undefined;
  scenarios?: MarketReviewScenario[] | undefined;
  nextPlan?: { focus?: string[]; observe?: string[]; avoid?: string[] } | undefined;
  methodology?: { description?: string | undefined; name?: string | undefined; note?: string | undefined } | undefined;
  sources?: string[] | undefined;
  fuyao?: FuyaoArchivePayload | undefined;
  dataNature?: string | undefined;
  [key: string]: unknown;
};
type FuyaoArchivePayload = {
  available?: boolean | undefined;
  anomalies?: unknown[] | undefined;
  limitUp?: ({ byCode?: unknown } & Record<string, unknown>) | undefined;
  [key: string]: unknown;
};
type StockReviewFactor = {
  id: string;
  name: string;
  score: number;
  passed: boolean;
  detail: string;
  weight: number;
  source: string;
  available: boolean;
  status: string;
};
type StockReviewKeyLevel = {
  id: string;
  label: string;
  tone?: string | undefined;
  value: number | null | undefined;
  source: string;
};
type StockReviewScenario = {
  id: string;
  name: string;
  probability: string;
  condition: string;
  action: string;
  invalidation: string;
};
type StockReviewPlanRow = PlanReconciliationRow;
type StockReviewSnapshot = {
  security?: Security | ReviewSecurityRef | undefined;
  quote?: AnalysisQuote | undefined;
  analysis?: AnalysisSummaryData | undefined;
  score?: number | undefined;
  grade?: string | undefined;
  verdict?: string | undefined;
  decision?: ReviewDecision | undefined;
  factors: StockReviewFactor[];
  factorEngine: {
    total: number;
    available: number;
    coverage: number;
    strong: number;
    risk: number;
    weightedScore: number;
    thsActive: boolean;
    providerLabel: string;
    note: string;
  };
  certainty?: { score?: number | undefined; label?: string | undefined; note?: string | undefined; passed?: number | undefined; available?: number | undefined; total?: number | undefined } | undefined;
  factorLeaders?: { strong: StockReviewFactor[]; risk: StockReviewFactor[]; pending: StockReviewFactor[] } | undefined;
  checklist?: { confirmed: string[]; risks: string[]; pending: string[] } | undefined;
  diagnostics?: {
    return1?: number | null | undefined;
    return3?: number | null | undefined;
    return5?: number | null | undefined;
    return10?: number | null | undefined;
    atrPercent?: number | null | undefined;
    recentAmplitude?: number | null | undefined;
    compressionRatio?: number | null | undefined;
    rangePosition20?: number | null | undefined;
    maxDrawdown?: number | null | undefined;
    maxDrawdownLabel?: string | undefined;
    closePosition?: number | null | undefined;
    volumeRatio?: number | null | undefined;
    relativeTurnover?: number | null | undefined;
    low20?: number | null | undefined;
    high20?: number | null | undefined;
    [key: string]: unknown;
  } | undefined;
  keyLevels?: StockReviewKeyLevel[] | undefined;
  scenarios?: StockReviewScenario[] | undefined;
  evidence?: string[] | undefined;
  risks?: string[] | undefined;
  plan?: { signal?: string | undefined; trigger?: number | null | undefined; stop?: number | null | undefined; target?: number | null | undefined; riskReward?: number | null | undefined; position?: number | null | undefined; invalidations: string[] } | undefined;
  updatedAt?: string | undefined;
  legacyDetailUnavailable?: boolean | undefined;
  dataNature?: string | undefined;
  [key: string]: unknown;
};


const REVIEW_ARCHIVE_KEY = "a-stock-radar-professional-review-v1";
const PREVIEW_REVIEW_ARCHIVE_KEY = `${REVIEW_ARCHIVE_KEY}:preview`;
const MAX_REVIEW_RECORDS = 80;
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

function api(): Window["stockApi"] | undefined {
  return typeof window === 'undefined' ? undefined : window.stockApi;
}

function clamp(value: number, min = 0, max = 100) {
  return Math.max(min, Math.min(max, Number(value) || 0));
}

// R-01 / S-07：改用 domain/formatters 的统一工厂，只声明本模块口径。
// 输出与替换前逐字一致：默认 1 位小数；金额 亿 1 位 / 万 1 位、无空格。
const { number, fmt, pct, unit, money } = createNumberFormatters(nullableNumber, {
  fmtDigits: 1,
  pctDigits: 1,
  money: {
    billionDigits: 1,
    tenThousandDigits: 1,
    unitSeparator: "",
    small: (value) => value.toFixed(0)
  }
});

// 说明：这个函数与 number/fmt/pct/unit/money 是同一批展示辅助，
// 但它的职责是「按正负给出涨跌语义色名」，不属于格式化收敛范围，保留在本文件。
function changeTone(value: unknown) {
  const numeric = nullableNumber(value);
  return numeric === null ? "" : numeric >= 0 ? "up" : "down";
}

function executionStatusLabel(value: unknown) {
  const status = String(value || "WAIT").toUpperCase();
  if (status === "PASS" || status === "APPROVED") return "允许执行";
  if (status === "BLOCK" || status === "BLOCKED" || status === "REJECTED") {
    return "不可执行（风险否决）";
  }
  return "等待条件确认";
}

function tradeSignalLabel(value: unknown) {
  const signal = String(value || "WAIT").toUpperCase();
  if (signal === "BUY_AGGRESSIVE") return "强势买入条件满足";
  if (signal === "BUY") return "买入条件满足";
  if (signal === "SELL") return "退出或回避";
  if (signal === "HOLD") return "继续观察";
  if (signal === "BLOCK") return "不可执行（风险否决）";
  return "等待条件确认";
}

/* B-04 / B-11：时间展示统一走 dateUtils 的北京时间格式化（显式 timeZone: Asia/Shanghai），
 * 非法时间戳兜底 “--”。原来这里用裸 toLocaleString，跨时区机器会显示系统本地时间。 */



const isReviewArchiveList = (value: unknown): value is ReviewRecord[] =>
  Array.isArray(value) && value.every(isReviewRecord);

function loadArchive(key = REVIEW_ARCHIVE_KEY): ReviewRecord[] {
  // Keep usable primary rows: an older backup must not hide newer valid data.
  // An empty array is intentional; only an unusable document needs recovery.
  const value = loadSafeLocalJson<unknown>(key, [], input =>
    Array.isArray(input) && (input.length === 0 || input.some(isReviewRecord)));
  return Array.isArray(value) ? value.filter(isReviewRecord).slice(0, MAX_REVIEW_RECORDS) : [];
}

// Existing previews already carry source labels. Preserve those labels and use
// them to keep legacy preview snapshots out of the formal journal/export.
function archivedFuyao(value: FuyaoArchivePayload | null | undefined) {
  if (!value || !value.available) return value ?? undefined;
  const { anomalies: _anomalies, ...rest } = value;
  return { ...rest, limitUp: rest.limitUp ? { ...rest.limitUp, byCode: undefined } : rest.limitUp, anomalies: (value.anomalies || []).slice(0, 8) };
}

function isPreviewReviewSnapshot(snapshot: ReviewRecordObject | null | undefined): boolean {
  if (!snapshot) return false;
  if (snapshot.dataNature === "preview") return true;
  if (snapshot.dataNature === "market") return false;
  const decision = snapshot.decision && typeof snapshot.decision === "object" ? (snapshot.decision as ReviewRecordObject) : undefined;
  const factorEngine = snapshot.factorEngine && typeof snapshot.factorEngine === "object" ? (snapshot.factorEngine as ReviewRecordObject) : undefined;
  return /preview|浏览器预览|合成 \/ 预览/i.test([
    snapshot.actualProvider, snapshot.sourceClass, snapshot.session,
    decision?.sourceNature, factorEngine?.providerLabel,
    ...(Array.isArray(snapshot.sources) ? snapshot.sources : [])
  ].filter(Boolean).join(" "));
}

function loadCurrentArchive(preview: boolean): ReviewRecord[] {
  const formal = loadArchive();
  const records = preview
    ? [...loadArchive(PREVIEW_REVIEW_ARCHIVE_KEY), ...formal.filter(record => isPreviewReviewSnapshot(record.snapshot))]
    : formal.filter(record => !isPreviewReviewSnapshot(record.snapshot));
  return records.filter((record, index) => records.findIndex(item => item.id === record.id) === index)
    .slice(0, MAX_REVIEW_RECORDS);
}

function downloadJson(value: unknown, filename: string) {
  const blob = new Blob([JSON.stringify(value, null, 2)], {
    type: "application/json;charset=utf-8"
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function average(values: number[]) {
  const valid = values.filter(Number.isFinite);
  return valid.length ? valid.reduce((sum, item) => sum + item, 0) / valid.length : 0;
}

function periodReturn(history: ReviewHistoryBar[], days: number) {
  if (!Array.isArray(history) || history.length <= days) return null;
  const latest = nullableNumber(history.at(-1)?.close);
  const base = nullableNumber(history.at(-(days + 1))?.close);
  return latest !== null && base !== null && base > 0
    ? ((latest / base) - 1) * 100
    : null;
}

function technicalDiagnostics(history: ReviewHistoryBar[]) {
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
}) {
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
) {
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

type ReviewHoldingRef = { code?: string; name?: string; secid?: string; shares?: number; costPrice?: number };

type ProfessionalReviewProps = {
  active?: boolean;
  onOpenStock?: (stock: { code: string; name: string; secid: string }) => void;
  onAddToT?: (stock: { code: string; name: string; secid: string }) => void;
  onAddQuickPlan?: ((security: { code: string; name: string; secid: string }, latestPrice?: number | null) => void) | undefined;
  onSaveMonitor?: ((config: StockMonitorConfig, security: Security) => boolean | Promise<boolean> | void) | undefined;
  onOpenBacktest?: (stock?: { code: string; name: string; secid: string }) => void;
  onNavigate?: (view: string) => void;
  holdings?: ReviewHoldingRef[];
};

export default function ProfessionalReview({
  active = true,
  onOpenStock,
  onAddToT,
  onAddQuickPlan,
  onSaveMonitor,
  onOpenBacktest,
  onNavigate,
  holdings
}: ProfessionalReviewProps = {}) {
  const [tab, setTab] = useState<ReviewTab>("market");
  const [market, setMarket] = useState<MarketReviewSnapshot | null>(null);
  const [viewingArchivedMarket, setViewingArchivedMarket] = useState(false);
  const [marketLoading, setMarketLoading] = useState(false);
  const [marketError, setMarketError] = useState("");
  const [query, setQuery] = useState("");
  const [suggestions, setSuggestions] = useState<Security[]>([]);
  const [searching, setSearching] = useState(false);
  const [stockLoading, setStockLoading] = useState(false);
  const [stockError, setStockError] = useState("");
  const [stock, setStock] = useState<StockReviewSnapshot | null>(null);
  const [marketNote, setMarketNote] = useState("");
  const [marketJournalTarget, setMarketJournalTarget] = useState("live");
  const [aiMarket, setAiMarket] = useState<AiMarketReview | null>(null);
  const [stockNote, setStockNote] = useState("");
  const [stockJournalTarget, setStockJournalTarget] = useState("live");
  const previewMode = isPreviewStockApi();
  const archiveKey = previewMode ? PREVIEW_REVIEW_ARCHIVE_KEY : REVIEW_ARCHIVE_KEY;
  const [archive, setArchive] = useState<ReviewRecord[]>(() => loadCurrentArchive(previewMode));
  const [planVersion, setPlanVersion] = useState(0);
  const [toast, setToast] = useState("");
  const [standaloneHoldings, setStandaloneHoldings] = useState<ReviewHoldingRef[]>([]);
  const effectiveHoldings = holdings ?? standaloneHoldings;
  // R-04: 把「独立窗口是否可用」提成变量，供按钮的 disabled/title 使用。
  const openReviewWindow = api()?.openProfessionalReviewWindow;
  const searchTimer = useRef<number | undefined>(undefined);
  const searchRequestId = useRef(0);
  const stockRequestId = useRef(0);
  const marketRequestId = useRef(0);
  const suppressNextSearch = useRef(false);
  const intentId = useRef(0);
  const queryRef = useRef(query);
  const suggestionQuery = useRef("");
  const marketRef = useRef(market);
  marketRef.current = market;
  const liveMarketRef = useRef<MarketReviewSnapshot | null>(null);
  const liveMarketNoteRef = useRef("");
  const [archivedAiMarket, setArchivedAiMarket] = useState<AiMarketReview | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const changeQuery = (value: string) => {
    suppressNextSearch.current = false;
    intentId.current += 1;
    stockRequestId.current += 1;
    setStockLoading(false);
    queryRef.current = value;
    suggestionQuery.current = "";
    setSuggestions([]);
    setQuery(value);
  };
  const changeTab = (value: ReviewTab) => {
    intentId.current += 1;
    setTab(value);
  };

  const notify = (message: string) => {
    setToast(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 2400);
  };

  useEffect(() => {
    let active = true;
    void hydrateFromNativeKv(archiveKey, isReviewArchiveList, undefined, { isEmpty: list => list.length === 0 }).then(hydrated => {
      if (!active || !Array.isArray(hydrated) || hydrated.length === 0) return;
      const existing = loadArchive(archiveKey);
      if (existing.length === 0) {
        saveSafeLocalJson(archiveKey, hydrated.slice(0, MAX_REVIEW_RECORDS), isReviewArchiveList);
      }
      const next = loadCurrentArchive(previewMode);
      const fallbackHydrated = previewMode
        ? hydrated.slice(0, MAX_REVIEW_RECORDS)
        : hydrated.filter(record => !isPreviewReviewSnapshot(record.snapshot)).slice(0, MAX_REVIEW_RECORDS);
      setArchive(prev => (next.length > 0 ? next : prev.length === 0 ? fallbackHydrated : prev));
    });
    return () => { active = false; };
  }, [archiveKey, previewMode]);

  const activeRef = useRef(active);
  activeRef.current = active;
  const prevActiveRef = useRef(active);
  const dirtySyncRef = useRef({ archive: false, plans: false });

  useEffect(() => {
    const wasActive = prevActiveRef.current;
    prevActiveRef.current = active;
    if (!wasActive && active) {
      if (dirtySyncRef.current.archive) {
        dirtySyncRef.current.archive = false;
        setArchive(loadCurrentArchive(previewMode));
      }
      if (dirtySyncRef.current.plans) {
        dirtySyncRef.current.plans = false;
        setPlanVersion(v => v + 1);
      }
    }
  }, [active, previewMode]);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === REVIEW_ARCHIVE_KEY || event.key === archiveKey || event.key === null) {
        if (activeRef.current) {
          setArchive(loadCurrentArchive(previewMode));
        } else {
          dirtySyncRef.current.archive = true;
        }
      }
      if (event.key === TREND_PLAN_STORAGE_KEY || event.key === null) {
        if (activeRef.current) {
          setPlanVersion(v => v + 1);
        } else {
          dirtySyncRef.current.plans = true;
        }
      }
    };
    const syncPlans = () => {
      if (activeRef.current) {
        setPlanVersion(v => v + 1);
      } else {
        dirtySyncRef.current.plans = true;
      }
    };
    window.addEventListener("storage", sync);
    window.addEventListener("a-stock-radar:trend-plans-updated", syncPlans);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener("a-stock-radar:trend-plans-updated", syncPlans);
    };
  }, [archiveKey, previewMode]);

  const persistArchive = async (record: ReviewRecord) => {
    const targetKey = isPreviewReviewSnapshot(record.snapshot) ? PREVIEW_REVIEW_ARCHIVE_KEY : REVIEW_ARCHIVE_KEY;
    const commit = () => {
      const safe = [record, ...loadArchive(targetKey).filter(item => item.id !== record.id)].slice(0, MAX_REVIEW_RECORDS);
      if (saveSafeLocalJson(targetKey, safe, input => Array.isArray(input) && input.every(isReviewRecord))) {
        mirrorToNativeKv(targetKey, JSON.stringify(safe));
        setArchive(loadCurrentArchive(previewMode));
        return true;
      }
      notify("复盘档案保存失败，原档案未被覆盖");
      return false;
    };
    const isFileProtocol = typeof window !== "undefined" && window.location?.protocol === "file:";
    if (isFileProtocol || typeof navigator === "undefined" || typeof navigator.locks?.request !== "function") {
      return commit();
    }
    return navigator.locks.request(targetKey, commit).catch(() => commit());
  };

  const handleAddQuickPlan = (sec: { code: string; name: string; secid: string }, latestPrice?: number | null) => {
    if (onAddQuickPlan) {
      onAddQuickPlan(sec, latestPrice);
      setPlanVersion(v => v + 1);
      notify(`${sec.name} 已加入今日驾驶舱`);
      return;
    }
    if (typeof window === "undefined" || !window.localStorage) {
      notify("当前环境不支持保存本地计划");
      return;
    }
    const refPrice = typeof latestPrice === "number" && Number.isFinite(latestPrice) && latestPrice > 0 ? latestPrice : null;
    const planStop = stock?.security?.code === sec.code && typeof stock?.plan?.stop === "number" && Number.isFinite(stock.plan.stop) && stock.plan.stop > 0
      ? stock.plan.stop
      : null;
    const derivedStopPct = refPrice !== null && planStop !== null && refPrice > planStop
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
    if (!res.ok) {
      notify(`加入驾驶舱失败：${res.error}`);
      return;
    }
    setPlanVersion(v => v + 1);
    notify(res.created ? "已加入今日驾驶舱" : "该股票已在今日驾驶舱");
  };

  const loadMarket = async (refresh = false) => {
    const requestId = ++marketRequestId.current;
    setMarketLoading(true);
    setMarketError("");
    try {
      const bridge = api();
      const result = bridge ? await bridge.getProfessionalReview({ refresh }) : null;
      if (requestId === marketRequestId.current) {
        liveMarketRef.current = result;
        if (viewingArchivedMarket) {
          setMarketNote(liveMarketNoteRef.current);
        }
        setViewingArchivedMarket(false);
        setArchivedAiMarket(null);
        setMarketJournalTarget(`live:${result?.date || ""}`);
        setMarket(result);
      }
    } catch (error) {
      if (requestId === marketRequestId.current) setMarketError(userErrorText(error, "市场复盘生成失败"));
    } finally {
      if (requestId === marketRequestId.current) setMarketLoading(false);
    }
  };

  useEffect(() => {
    if (holdings !== undefined) return undefined;
    const getHoldings = api()?.getHoldings;
    if (typeof getHoldings !== "function") return undefined;
    let alive = true;
    void Promise.resolve(getHoldings())
      .then(rows => {
        if (alive && Array.isArray(rows)) setStandaloneHoldings(rows);
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [holdings]);

  useEffect(() => {
    void loadMarket(false);
    return () => { marketRequestId.current += 1; stockRequestId.current += 1; intentId.current += 1; window.clearTimeout(toastTimer.current); };
  }, []);

  useEffect(() => {
    const requestId = ++searchRequestId.current;
    window.clearTimeout(searchTimer.current);
    setSuggestions([]);
    suggestionQuery.current = "";
    if (suppressNextSearch.current) {
      suppressNextSearch.current = false;
      setSuggestions([]);
      setSearching(false);
      return;
    }
    if (!query.trim()) {
      setSuggestions([]);
      setSearching(false);
      return;
    }
    const searchText = query.trim();
    searchTimer.current = window.setTimeout(async () => {
      setSearching(true);
      try {
        const bridge = api();
        const next = bridge ? await bridge.search(searchText) : [];
        if (requestId === searchRequestId.current && queryRef.current.trim() === searchText) {
          suggestionQuery.current = searchText;
          setSuggestions(Array.isArray(next) ? next : []);
        }
      } catch {
        if (requestId === searchRequestId.current) setSuggestions([]);
      } finally {
        if (requestId === searchRequestId.current) setSearching(false);
      }
    }, 240);
    return () => {
      window.clearTimeout(searchTimer.current);
      if (requestId === searchRequestId.current) searchRequestId.current += 1;
    };
  }, [query]);

  const loadStock = async (security: Security | ReviewSecurityRef | string) => {
    intentId.current += 1;
    searchRequestId.current += 1;
    const requestId = ++stockRequestId.current;
    setStockLoading(true);
    setStockError("");
    setStock(null);
    setSuggestions([]);
    setTab("stock");
    try {
      const bridge = api();
      const target =
        typeof security === "string"
          ? security
          : {
              code: security.code,
              name: security.name || security.code,
              secid: security.secid || "",
              ...(security.thscode ? { thscode: security.thscode } : {}),
              ...(security.marketName ? { marketName: security.marketName } : {}),
              ...(security.assetType ? { assetType: security.assetType } : {}),
              ...(security.defaultVisible !== undefined ? { defaultVisible: security.defaultVisible } : {})
            };
      const payload = bridge ? await bridge.analyze(target) : null;
      if (requestId !== stockRequestId.current) return;
      setStock(payload ? stockReviewFromPayload(payload, liveMarketRef.current ?? marketRef.current) : null);
      suppressNextSearch.current = true;
      const nextQuery = payload?.quote?.name || payload?.security?.name || payload?.security?.code || "";
      queryRef.current = nextQuery;
      setQuery(nextQuery);
      setSuggestions([]);
      setStockNote("");
      setStockJournalTarget(`live:${payload?.security?.code || ""}:${requestId}`);
    } catch (error) {
      if (requestId === stockRequestId.current) {
        setStockError(userErrorText(error, "个股复盘生成失败"));
      }
    } finally {
      if (requestId === stockRequestId.current) setStockLoading(false);
    }
  };

  const submitStock = async (event: FormEvent) => {
    event.preventDefault();
    if (suggestionQuery.current === query.trim() && suggestions[0]) {
      void loadStock(suggestions[0]);
      return;
    }
    const text = query.trim();
    if (!text) return;
    const submitId = ++intentId.current;
    try {
      const bridge = api();
      const matches = bridge ? await bridge.search(text) : [];
      if (submitId !== intentId.current || queryRef.current.trim() !== text) return;
      if (matches[0]) {
        void loadStock(matches[0]);
        return;
      }
    } catch {
      // Keep the user-facing search error below.
    }
    if (submitId === intentId.current) setStockError("请输入 A股、ETF 或可转债代码/名称，并从搜索建议中选择");
  };

  const saveMarketReview = async (noteOverride?: unknown): Promise<boolean> => {
    if (!market) return false;
    const resolvedNote = typeof noteOverride === "string" ? noteOverride : marketNote;
    const marketDate = market.date || shanghaiDateTag();
    const record: ReviewRecord = {
      id: `market-${marketDate}-${Date.now()}`,
      type: "market",
      title: `${marketDate} 市场复盘`,
      date: marketDate,
      score: typeof market.score === "number" && Number.isFinite(market.score) ? market.score : 50,
      verdict: market.decision?.headline || market.regime?.name || "市场复盘",
      note: resolvedNote,
      createdAt: new Date().toISOString(),
      // 当时的 AI 复盘结论一并存档，第二天「回看」与档案都能对照。
      ...(aiMarket && aiMarket.asOfDate === marketDate ? (() => {
        const { steps: _steps, ...compactAiReview } = aiMarket;
        return {
          ai: { headline: aiMarket.headline, cycle: aiMarket.cycle.phase, posture: aiMarket.nextDay.posture,
            focus: aiMarket.nextDay.focus.slice(0, 5), model: aiMarket.model, generatedAt: aiMarket.generatedAt },
          aiReview: compactAiReview as unknown as Record<string, unknown>
        };
      })() : {}),
      // 归档时不保存扶摇的逐股原始明细（每条可达数十 KB），结论、证据和题材已并入复盘本身。
      snapshot: { ...market, fuyao: archivedFuyao(market.fuyao), dataNature: previewMode || isPreviewReviewSnapshot(market) ? "preview" : "market" }
    };
    if (await persistArchive(record)) {
      setMarketNote("");
      notify("本次市场复盘已保存");
      return true;
    }
    return false;
  };

  const saveStockReview = async (noteOverride?: unknown): Promise<boolean> => {
    if (!stock) return false;
    const resolvedNote = typeof noteOverride === "string" ? noteOverride : stockNote;
    const quoteDateRaw = typeof (stock.quote as { quoteDate?: unknown } | undefined)?.quoteDate === "string"
      ? String((stock.quote as { quoteDate?: string }).quoteDate).slice(0, 10)
      : "";
    const historyRows = Array.isArray((stock as { history?: unknown }).history)
      ? ((stock as { history?: ReviewHistoryBar[] }).history || [])
      : [];
    const lastHistoryDate = typeof historyRows.at(-1)?.date === "string"
      ? String(historyRows.at(-1)?.date).slice(0, 10)
      : "";
    const resolvedReviewDate = (/^\d{4}-\d{2}-\d{2}$/.test(quoteDateRaw) ? quoteDateRaw : "")
      || (/^\d{4}-\d{2}-\d{2}$/.test(lastHistoryDate) ? lastHistoryDate : "")
      || shanghaiDateTagFrom(stock.updatedAt, new Date());
    const record: ReviewRecord = {
      id: `stock-${stock.security?.code}-${Date.now()}`,
      type: "stock",
      title: `${stock.quote?.name || stock.security?.name || stock.security?.code} 个股复盘`,
      date: resolvedReviewDate,
      score: typeof stock.score === "number" && Number.isFinite(stock.score) ? stock.score : 50,
      verdict: stock.decision?.headline || stock.verdict || "个股复盘",
      note: resolvedNote,
      createdAt: new Date().toISOString(),
      snapshot: {
        ...stock,
        security: stock.security ? { code: stock.security.code, ...(stock.security.name !== undefined ? { name: stock.security.name } : {}) } : undefined,
        dataNature: previewMode || isPreviewReviewSnapshot(stock) ? "preview" : "market"
      }
    };
    if (await persistArchive(record)) {
      setStockNote("");
      notify("个股复盘已写入档案");
      return true;
    }
    return false;
  };

  const openArchiveRecord = (record: ReviewRecord) => {
    marketRequestId.current += 1;
    stockRequestId.current += 1;
    intentId.current += 1;
    searchRequestId.current += 1;
    setSuggestions([]);
    setMarketLoading(false);
    setStockLoading(false);
    setMarketError("");
    setStockError("");
    if (record.type === "market") {
      if (!viewingArchivedMarket) {
        liveMarketNoteRef.current = marketNote;
      }
      setViewingArchivedMarket(true);
      const restoredAiReview: AiMarketReview | null = (record.aiReview as unknown as AiMarketReview | null | undefined)
        ?? (record.ai ? {
          asOfDate: record.date,
          headline: record.ai.headline,
          confidence: "中",
          softwareRegime: String((record.snapshot.regime as { name?: unknown } | undefined)?.name || ""),
          cycle: { phase: record.ai.cycle || "归档", reason: "" },
          market: "",
          mainlines: [],
          ladder: "",
          indices: "",
          nextDay: { posture: record.ai.posture || "", focus: record.ai.focus || [], avoid: [] },
          risks: [],
          model: record.ai.model || "归档",
          generatedAt: record.ai.generatedAt || record.createdAt,
          cached: true
        } : null);
      setArchivedAiMarket(restoredAiReview);
      setMarketNote(record.note || "");
      setMarketJournalTarget(`archive:${record.id}`);
      setMarket(record.snapshot);
      setTab("market");
    } else {
      setStockNote(record.note || "");
      setStockJournalTarget(`archive:${record.id}`);
      setStock(restoreStockReviewSnapshot(record.snapshot));
      const archiveQuery = record.snapshot?.security?.name || record.snapshot?.security?.code || "";
      queryRef.current = archiveQuery;
      suppressNextSearch.current = true;
      setQuery(archiveQuery);
      setTab("stock");
    }
  };

  const resolveAndLoadStock = async (target: { code?: string | undefined; name: string }) => {
    const cleanCode = String(target.code || "").trim();
    const cleanName = String(target.name || "").trim();
    if (/^\d{6}$/.test(cleanCode)) {
      void loadStock({ code: cleanCode, name: cleanName || cleanCode });
      return;
    }
    const leaderMatch = (market?.leaders || []).find(item => item.name === cleanName || item.code === cleanName);
    if (leaderMatch) {
      void loadStock(leaderMatch);
      return;
    }
    const holdingMatch = effectiveHoldings.find(item => item.name === cleanName && item.code && /^\d{6}$/.test(item.code));
    if (holdingMatch?.code) {
      void loadStock({ code: holdingMatch.code, name: holdingMatch.name || cleanName, ...(holdingMatch.secid ? { secid: holdingMatch.secid } : {}) });
      return;
    }
    if (cleanName && typeof api()?.search === "function") {
      try {
        const matches = await api()!.search(cleanName);
        if (Array.isArray(matches) && matches[0]) {
          void loadStock(matches[0]);
          return;
        }
      } catch {
        // Fallback to prefilling stock search box below
      }
    }
    changeQuery(cleanName);
    changeTab("stock");
  };

  return (
    <div className="professional-review">
      <div className="review-workspace-toolbar">
      <header className="review-heading">
        <div>
          <span className="review-eyebrow"><BookOpenCheck size={15} /> PROFESSIONAL REVIEW</span>
          <h1>专业复盘</h1>
          <p>用事实还原市场，用条件管理明天：覆盖大盘、主线、涨停生态与个股交易结构。</p>
        </div>
        <div className="review-heading-actions">
          <span><CalendarDays size={15} /> {market?.date || shanghaiDateTag()}</span>
          {/* R-04: 之前整块按钮按方法是否存在条件渲染 —— 预览模式下按钮直接消失，
              用户既不知道有这个功能，也不知道为什么没有。改为始终渲染、不可用时灰显并说明。 */}
          <button
            type="button"
            disabled={!openReviewWindow}
            title={openReviewWindow ? "在新窗口打开只读复盘" : "当前环境不支持独立窗口"}
            onClick={() => {
              if (!openReviewWindow) return;
              void openReviewWindow().catch((error: unknown) => notify(userErrorText(error, '独立复盘窗口打开失败')));
            }}
          >
            独立窗口
          </button>
          <button onClick={() => tab === "stock" && stock?.security ? void loadStock(stock.security) : void loadMarket(true)} disabled={tab === "archive" || (tab === "stock" ? stockLoading || !stock?.security : marketLoading)}>
            <RefreshCw size={16} className={(tab === "stock" ? stockLoading : marketLoading) ? "review-spin" : ""} />
            重新计算
          </button>
        </div>
      </header>

      <nav className="review-tabs" role="tablist" aria-label="专业复盘页面">
        {[
          { id: "market" as const, label: "市场复盘", icon: BarChart3 },
          { id: "stock" as const, label: "个股复盘", icon: Target },
          { id: "archive" as const, label: `复盘档案 ${archive.length}`, icon: Archive }
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={tab === item.id ? "active" : ""}
            onClick={() => changeTab(item.id)}
          >
            <item.icon size={17} /> {item.label}
          </button>
        ))}
      </nav>
      </div>

      {tab === "market" && market?.date && (
        <AiMarketReviewPanel
          asOfDate={market.date}
          onReview={viewingArchivedMarket ? undefined : setAiMarket}
          readOnly={viewingArchivedMarket}
          archivedAiReview={viewingArchivedMarket ? archivedAiMarket : undefined}
          onOpenStockReview={target => void resolveAndLoadStock(target)}
          onPlanSaved={msg => { setPlanVersion(v => v + 1); notify(msg); }}
        />
      )}

      {tab === "stock" && stock?.security?.code && !stock.analysis?.isSearchOnlyAsset && (!stock.security.assetType || stock.security.assetType === "stock") &&
        <AiStockReviewPanel security={{ code: stock.security.code, name: stock.quote?.name || stock.security.name || stock.security.code }} context={stockReviewContext(stock)} />}

      {tab === "market" && viewingArchivedMarket && (
        <div className="review-inline-notice" role="status">
          <span>正在查看历史市场复盘存档（{market?.date || "--"}）</span>
          <button type="button" className="secondary-btn" onClick={() => void loadMarket(false)}>
            返回最新市场复盘
          </button>
        </div>
      )}

      {tab === "market" && (
        <MarketReview
          data={market}
          loading={marketLoading}
          error={marketError}
          note={marketNote}
          journalTarget={marketJournalTarget}
          onNote={setMarketNote}
          onSave={saveMarketReview}
          onOpenStock={loadStock}
          onOpenBacktest={onOpenBacktest}
          onNavigate={onNavigate}
          onAskAgent={canOpenAgent() ? () => openAgentPage() : undefined}
        />
      )}

      {tab === "stock" && (
        <StockReview
          query={query}
          onQuery={changeQuery}
          suggestions={suggestions}
          searching={searching}
          onSubmit={submitStock}
          onSelect={loadStock}
          loading={stockLoading}
          error={stockError}
          data={stock}
          note={stockNote}
          journalTarget={stockJournalTarget}
          onNote={setStockNote}
          onSave={saveStockReview}
          onBack={() => changeTab("market")}
          onOpenStock={onOpenStock}
          onAddToT={onAddToT}
          onAddQuickPlan={onAddQuickPlan ? handleAddQuickPlan : undefined}
          onSaveMonitor={onSaveMonitor}
          onPlanSaved={(msg: string) => { setPlanVersion(v => v + 1); notify(msg); }}
          onNotify={notify}
          planVersion={planVersion}
          onOpenBacktest={onOpenBacktest}
          onAskAgent={canOpenAgent() ? (sec: { code: string; name: string }, costPrice?: number | null) =>
            openAgentFor(sec, "plan", costPrice && costPrice > 0 ? { costPrice } : undefined) : undefined}
          holdings={effectiveHoldings}
          marketLeaders={market?.leaders}
        />
      )}

      {tab === "archive" && (
        <ArchiveView
          records={archive}
          preview={previewMode}
          onOpen={openArchiveRecord}
          onExport={() => downloadJson(archive, `A股雷达-${previewMode ? "预览" : "专业"}复盘-${shanghaiDateTag()}.json`)}
        />
      )}
      {toast && (
        <div
          className="review-toast"
          role={/失败|错误|异常/.test(toast) ? "alert" : "status"}
          aria-live={/失败|错误|异常/.test(toast) ? "assertive" : "polite"}
        >
          {/失败|错误|异常/.test(toast) ? <AlertTriangle size={17} /> : <CheckCircle2 size={17} />}
          {toast}
        </div>
      )}
    </div>
  );
}

export function DecisionReview({ decision, journal }: { decision: ReviewDecision; journal?: ReactNode }) {
  return <section className={`review-decision status-${decision.status}`} aria-label="有序证据复盘">
    <header className="review-decision-heading">
      <div><span>大盘复盘 · 看 2–6 周趋势</span><h2>{decision.headline}</h2><p>{decision.sourceNature} · 数据截至 {decision.asOf || "未取到"}</p></div>
      {/* 复盘页不展示「规则不通过」这类校验判定；这里只标注资料完备程度 */}
      <span className="review-decision-status">{decision.status === "insufficient" ? "数据不全" : decision.status === "blocked" ? "偏弱" : "可观察"}</span>
    </header>
    <div className="review-decision-workspace">
    <aside className="review-evidence-rail" aria-label="证据顺序与复盘记录">
    <ol className="review-decision-steps">{decision.steps.map((step, index) => <li key={step.id} data-step={step.id}>
      <div className="review-step-heading"><span>{index + 1}</span><h3>{step.title}</h3><em>{step.state}</em></div>
      <ul>{step.facts.map((fact, i) => <li key={i}>{fact}</li>)}</ul>
    </li>)}</ol>
    {journal}
    </aside>
    <div className="review-decision-data">
      {!!decision.metrics?.length && <section className="review-measurements" aria-label="关键数据">
      <div className="review-section-label"><h3>关键数据</h3><span>实际数值，只作参考，不是预测</span></div>
      <div className="review-observation-table-wrap"><table className="review-observation-table"><thead><tr><th>指标</th><th>数值</th><th>说明</th></tr></thead><tbody>{decision.metrics.map(metric => <tr key={metric.id}>
        <th scope="row">{metric.label}</th><td className="review-observation-value">{metric.value === null ? "未取到" : metric.unit === "元" && metric.value >= 10000 ? money(metric.value) : `${fmt(metric.value, metric.unit === "家" || metric.unit === "根" || metric.unit === "条" || metric.unit === "板" ? 0 : 2)}${metric.unit}`}</td><td>{metric.detail}</td>
      </tr>)}</tbody></table></div>
    </section>}
      {!!decision.context?.length && <section className="review-context" aria-label="市场与板块背景"><h4>市场与板块背景</h4><div>{decision.context.map(item => <article key={item.id}><header><b>{item.label}</b><span>{item.state}</span></header>{item.facts.map((fact,i)=><p key={i}>{fact}</p>)}</article>)}</div></section>}
      {!!decision.observedLevels?.length && <section className="review-observations" aria-label="参考价位"><h4>参考价位 <span>按日线算，只作参考，不会自动下单</span></h4><div className="review-observation-table-wrap"><table className="review-observation-table"><thead><tr><th>观察位置</th><th>价位</th><th>现价相对该位</th><th>日期 / 依据</th></tr></thead><tbody>{decision.observedLevels.map(level => <tr key={level.id}><th scope="row"><span>{level.role}</span><b>{level.label}</b></th><td className="review-observation-value">{level.price === null ? "待补" : fmt(level.price,2)}</td><td>{level.distancePct === null ? "待补" : pct(level.distancePct,2)}</td><td>{level.asOf || "日期待补"} · {level.basis}</td></tr>)}</tbody></table></div></section>}
      {!!decision.evidence?.length && <section className="review-evidence" aria-label="先看风险"><h4>先看风险 <span>风险在前，没取到的数据其次，有利因素最后</span></h4>{decision.evidence.map(item => <article key={item.id} data-tone={item.tone}><span>{item.tone === "risk" ? "风险" : item.tone === "missing" ? "缺数据" : item.tone === "support" ? "有利" : "事实"}</span><div><b>{item.title}</b><p>{item.detail}</p><small>{item.basis}</small></div></article>)}</section>}
    {decision.scenarios.length > 0 && <div className="review-decision-scenarios">{decision.scenarios.map(s => <article key={s.name}><h3>{s.name}</h3><p>{s.condition}</p>{s.confirmation && <p className="review-scenario-condition"><b>怎么确认</b>{s.confirmation}</p>}{s.invalidation && <p className="review-scenario-condition"><b>什么情况说明判断错了</b>{s.invalidation}</p>}<small>{s.response}</small></article>)}</div>}
    <details className="review-decision-boundaries"><summary>这次复盘的局限</summary><ul>{decision.limitations.map(item => <li key={item}>{item}</li>)}</ul></details>
    </div>
    </div>
  </section>;
}

type MarketReviewProps = {
  data: MarketReviewSnapshot | null;
  loading: boolean;
  error: string;
  note: string;
  journalTarget?: string | undefined;
  onNote: (value: string) => void;
  onSave: (noteOverride?: string) => Promise<boolean> | boolean | void;
  onOpenStock: (stock: ReviewSecurityRef) => void;
  onOpenBacktest?: ((stock?: { code: string; name: string; secid: string }) => void) | undefined;
  onNavigate?: ((view: string) => void) | undefined;
  onAskAgent?: (() => void) | undefined;
};

function MarketReview({ data, loading, error, note, journalTarget, onNote, onSave, onOpenStock, onOpenBacktest, onNavigate, onAskAgent }: MarketReviewProps) {
  if (loading && !data) return <ReviewLoading text="正在汇总指数、市场广度、涨停生态和主线板块…" />;
  if (error && !data) return <ReviewError text={error} />;
  if (!data) return null;
  const marketBreadth = data.market?.available ? data.market : null;
  const dimensionLabels: Record<string, string> = {
    trend: "指数趋势",
    breadth: "市场广度",
    emotion: "情绪温度",
    ecology: "涨停生态",
    leadership: "主线领导力",
    confirmation: "趋势确认",
    liquidity: "成交参与",
    diffusion: "主线扩散"
  };
  return (
    <div className="review-content">
      {error && <div className="review-inline-warning"><AlertTriangle size={16} />{error}</div>}
      {(onNavigate || onOpenBacktest || onAskAgent) && (
        <div className="review-closed-loop-bar" aria-label="市场复盘闭环操作">
          {onNavigate && <button type="button" className="review-link-btn" onClick={() => onNavigate("cockpit")}>前往今日驾驶舱</button>}
          {onNavigate && <button type="button" className="review-link-btn" onClick={() => onNavigate("ai-picks")}>查看 AI 每日选股</button>}
          {onOpenBacktest && <button type="button" className="review-link-btn" onClick={() => onOpenBacktest()}>策略回测验证</button>}
          {onAskAgent && <button type="button" className="review-link-btn" onClick={() => onAskAgent()}>AI 问股推演</button>}
        </div>
      )}
      {Boolean(data.focusSectors?.length || data.leaders?.length) && (
        <section className="review-panel review-market-spotlight" aria-label="今日主线与涨停核心梯队直达">
          {!!data.focusSectors?.length && (
            <div className="review-spotlight-group">
              <span className="review-spotlight-label"><Layers3 size={14} />今日主线前排</span>
              <div className="review-spotlight-chips">
                {data.focusSectors.slice(0, 5).map((sector: MarketReviewSectorRow) => {
                  const limitCount = sector.poolLimitUps ?? sector.limitUps;
                  return (
                    <span key={`${sector.name}-${sector.reviewRank}`} className="review-spotlight-sector">
                      <b>#{sector.reviewRank} {sector.name}</b>
                      {limitCount != null && <em>{fmt(limitCount, 0)}只涨停</em>}
                      {sector.verdict && <small>{sector.verdict}</small>}
                    </span>
                  );
                })}
              </div>
            </div>
          )}
          {!!data.leaders?.length && (
            <div className="review-spotlight-group">
              <span className="review-spotlight-label"><Sparkles size={14} />涨停梯队直达个股复盘</span>
              <div className="review-spotlight-chips">
                {data.leaders.slice(0, 8).map((leader: MarketReviewLeaderRow) => (
                  <button
                    key={leader.code}
                    type="button"
                    className="review-spotlight-leader"
                    onClick={() => onOpenStock(leader)}
                    title={`${leader.name}（${leader.code}）· ${leader.industry || "A股"} · 点击直接进入个股复盘`}
                  >
                    <em>{number(leader.consecutiveBoards) > 1 ? `${leader.consecutiveBoards}连板` : "首板"}</em>
                    <b>{leader.name}</b>
                    <small>{leader.code}</small>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      )}
      <DecisionReview decision={data.decision || legacyReviewDecision("市场", data.date)} journal={<ReviewJournal title="记录你的条件判断" note={note} resetKey={journalTarget || `market:${data.date || ""}`} onNote={onNote} onSave={onSave} placeholder="记录支持证据、主要反证、明天需满足的条件，以及本次哪些数据尚未齐备。" />} />
      <details className="review-legacy-details">
        <summary>展开原 8 维市场资料与诊断详情</summary>
        <p className="review-legacy-note">保留旧诊断口径用于核对：分数含相关指标与缺数中性值，不代表胜算，也不用于仓位或入场结论。</p>
      <div className="terminal-market-grid">
        <div className="terminal-market-main">
      <section className={`review-regime-card tone-${data.regime?.tone || "neutral"}`}>
        <div className="review-score-ring" style={{ "--score": data.score } as CSSProperties}>
          <strong>{data.score}</strong><span>/100</span>
        </div>
        <div className="review-regime-main">
          <span>{data.session} · {data.date}</span>
          <h2>{data.regime?.name}</h2>
          <p>{data.regime?.posture}</p>
        </div>
        <div className="review-exposure">
          <span>诊断分不推导仓位</span>
          <small>账户风险与冻结计划另行约束</small>
        </div>
      </section>

      <section className="review-two-column">
        <div className="review-panel">
          <ReviewTitle icon={Activity} title="市场广度与情绪" subtitle="先看赚钱效应，再看指数涨跌" />
          <div className="review-breadth">
            <div>
              <span>上涨 <b className="review-up">{marketBreadth ? marketBreadth.upCount : "--"}</b></span>
              <span>平盘 <b>{marketBreadth ? marketBreadth.flatCount : "--"}</b></span>
              <span>下跌 <b className="review-down">{marketBreadth ? marketBreadth.downCount : "--"}</b></span>
            </div>
            <i>
              <em className="up" style={{ width: `${marketBreadth ? number(marketBreadth.breadth) * 100 : 50}%` }} />
              <em className="flat" style={{ width: `${marketBreadth && number(marketBreadth.stockCount) ? number(marketBreadth.flatCount) / number(marketBreadth.stockCount) * 100 : 0}%` }} />
            </i>
            <small>
              {marketBreadth
                ? `上涨广度 ${(number(marketBreadth.breadth) * 100).toFixed(1)}% · 全市场代理涨幅 ${pct(marketBreadth.averageReturn)}`
                : "涨跌家数接口暂时降级 · 广度维度按中性处理"}
            </small>
          </div>
          <div className="review-metric-grid">
            <ReviewMetric label="涨停" value={data.ecology?.limitUpCount} tone="up" />
            <ReviewMetric label="跌停" value={data.ecology?.limitDownCount} tone="down" />
            <ReviewMetric label="炸板" value={data.ecology?.failedBoards} tone="warn" />
            <ReviewMetric label="晋级率" value={data.ecology?.promotionRate == null ? "--" : `${fmt(data.ecology.promotionRate * 100)}%`} />
            <ReviewMetric label="最高板" value={data.ecology?.maxHeight == null ? "--" : `${data.ecology.maxHeight}板`} tone="up" />
            {data.ecology?.sealRate != null && <ReviewMetric label="封板率" value={`${fmt(data.ecology.sealRate * 100)}%`} />}
            <ReviewMetric label="首板/连板" value={`${data.ecology?.firstBoards ?? "--"}/${data.ecology?.continuationBoards ?? "--"}`} />
          </div>
        </div>
        <div className="review-panel">
          <ReviewTitle icon={Gauge} title="复盘结论的证据链" subtitle={data.methodology?.description} />
          <div className="review-evidence-list">
            {(data.evidence || []).map((item: string, index: number) => (
              <div key={item}><span>{index + 1}</span><p>{item}</p></div>
            ))}
          </div>
          <div className="review-risk-box">
            <b><ShieldAlert size={16} /> 风险检查</b>
            {(data.riskSignals || []).map((item: string) => <p key={item}>{item}</p>)}
          </div>
        </div>
      </section>

      <section className="review-panel">
        <ReviewTitle icon={TrendingUp} title="核心指数结构" subtitle="1/3/5日收益、均线位置与量能同步比较" />
        <div className="review-index-table">
          <div className="review-index-row head">
            <span>指数</span><span>1日</span><span>3日</span><span>5日</span><span>MA结构</span><span>量能</span><span>评分</span>
          </div>
          {(data.indices || []).map((item: MarketReviewIndexRow) => {
            const r1 = nullableNumber(item.returns?.r1);
            const r3 = nullableNumber(item.returns?.r3);
            const r5 = nullableNumber(item.returns?.r5);
            return (
              <div className="review-index-row" key={item.code}>
                <span><b>{item.name}</b><small>{item.date}</small></span>
                <span className={r1 === null || r1 === 0 ? "" : r1 > 0 ? "review-up" : "review-down"}>{pct(item.returns?.r1)}</span>
                <span className={r3 === null || r3 === 0 ? "" : r3 > 0 ? "review-up" : "review-down"}>{pct(item.returns?.r3)}</span>
                <span className={r5 === null || r5 === 0 ? "" : r5 > 0 ? "review-up" : "review-down"}>{pct(item.returns?.r5)}</span>
                <span><b>{item.trend}</b><small>MA5 {fmt(item.ma5, 0)} / MA20 {fmt(item.ma20, 0)}</small></span>
                <span>{unit(item.volumeRatio, 2, "x")}</span>
                <span><strong>{item.score}</strong></span>
              </div>
            );
          })}
        </div>
      </section>

      <section className="review-panel">
        <ReviewTitle icon={Layers3} title="主线板块复盘" subtitle="板块强度、涨停扩散、相对市场和梯队持续性综合排序" />
        <div className="review-sector-table">
          <div className="review-sector-row head">
            <span>排名/板块</span><span>结论</span><span>涨停</span><span>1/3/5日</span><span>上涨广度</span><span>成交热度</span><span>强度</span>
          </div>
          {(data.focusSectors || []).map((item: MarketReviewSectorRow) => (
            <div className="review-sector-row" key={`${item.name}-${item.reviewRank}`}>
              <span><b>#{item.reviewRank} {item.name}</b><small>{item.state || "板块跟踪"}</small></span>
              <span><em>{item.verdict}</em></span>
              <span>{unit(item.poolLimitUps ?? item.limitUps, 0, "只")}</span>
              <span>{fmt(item.returns?.r1)} / {fmt(item.returns?.r3)} / {fmt(item.returns?.r5)}</span>
              <span>{nullableNumber(item.breadth) === null ? "--" : unit(Number(item.breadth) * 100, 0, "%")}</span>
              <span>{unit(item.amountHeat, 2, "x")}</span>
              <span><strong>{fmt(item.score, 0)}</strong></span>
            </div>
          ))}
        </div>
      </section>

      <section className="review-panel">
        <ReviewTitle icon={Sparkles} title="涨停核心梯队" subtitle="点击股票直接进入该股专业复盘" />
        <div className="review-leader-grid">
          {(data.leaders || []).map((item: MarketReviewLeaderRow) => (
            <button key={item.code} onClick={() => onOpenStock(item)}>
              <span>{number(item.consecutiveBoards) > 1 ? `${item.consecutiveBoards}连板` : "首板"}</span>
              <b>{item.name}</b>
              <small>{item.code} · {item.industry || "未分类"}</small>
              <em>{item.thsReason || item.reason}<ChevronRight size={14} /></em>
            </button>
          ))}
          {!data.leaders?.length && <p className="review-empty-inline">当前无可展示的涨停梯队。</p>}
        </div>
      </section>

        </div>
        <aside className="terminal-market-side">
      <section className="review-dimension-grid">
        {Object.entries(data.dimensions || {}).map(([key, raw]) => {
          const value = number(raw);
          return (
            <div className="review-panel review-dimension" key={key}>
              <span>{dimensionLabels[key] || key}</span>
              <b>{Math.round(value)}</b>
              <i><em style={{ width: `${clamp(value)}%` }} /></i>
              <small>{value >= 70 ? "强" : value >= 55 ? "中性偏强" : value >= 40 ? "中性偏弱" : "弱"}</small>
            </div>
          );
        })}
      </section>

      <section className="review-scenario-grid">
        {(data.scenarios || []).map((scenario: MarketReviewScenario) => (
          <div className={`review-panel review-scenario tone-${scenario.tone}`} key={scenario.id}>
            <span>{scenario.name}</span>
            <ul>{(scenario.conditions || []).map((item: string) => <li key={item}>{item}</li>)}</ul>
            <b>应对</b><p>{scenario.action}</p>
            <small>失效条件：{scenario.invalidation}</small>
          </div>
        ))}
      </section>

      <section className="review-two-column">
        <div className="review-panel">
          <ReviewTitle icon={ClipboardCheck} title="次日执行清单" subtitle="只在条件满足时行动" />
          <ReviewPlanGroup title="重点" items={data.nextPlan?.focus || []} tone="up" />
          <ReviewPlanGroup title="观察" items={data.nextPlan?.observe || []} tone="warn" />
          <ReviewPlanGroup title="回避" items={data.nextPlan?.avoid || []} tone="down" />
        </div>

      </section>
        </aside>
      </div>
      <footer className="review-method-note">
        <span>{data.methodology?.name}</span>
        <p>{data.methodology?.note}</p>
        <small>数据源：{(data.sources || []).join(" · ")} · 生成时间 {formatShanghaiDateTime(data.generatedAt)}</small>
      </footer>
      </details>
    </div>
  );
}

type StockReviewProps = {
  query: string;
  onQuery: (value: string) => void;
  suggestions: Security[];
  searching: boolean;
  onSubmit: (event: FormEvent) => void;
  onSelect: (stock: Security) => void;
  loading: boolean;
  error: string;
  data: StockReviewSnapshot | null;
  note: string;
  journalTarget?: string | undefined;
  onNote: (value: string) => void;
  onSave: (noteOverride?: string) => Promise<boolean> | boolean | void;
  onBack: () => void;
  onOpenStock?: ((stock: { code: string; name: string; secid: string }) => void) | undefined;
  onAddToT?: ((stock: { code: string; name: string; secid: string }) => void) | undefined;
  onAddQuickPlan?: ((stock: { code: string; name: string; secid: string }, latestPrice?: number | null) => void) | undefined;
  onSaveMonitor?: ((config: StockMonitorConfig, security: Security) => boolean | Promise<boolean> | void) | undefined;
  onPlanSaved?: ((message: string) => void) | undefined;
  onNotify?: ((message: string) => void) | undefined;
  planVersion?: number | undefined;
  onOpenBacktest?: ((stock?: { code: string; name: string; secid: string }) => void) | undefined;
  onAskAgent?: ((stock: { code: string; name: string }, costPrice?: number | null) => void) | undefined;
  holdings?: ReviewHoldingRef[] | undefined;
  marketLeaders?: MarketReviewLeaderRow[] | undefined;
};

function StockReview({
  query,
  onQuery,
  suggestions,
  searching,
  onSubmit,
  onSelect,
  loading,
  error,
  data,
  note,
  journalTarget,
  onNote,
  onSave,
  onBack,
  onOpenStock,
  onAddToT,
  onAddQuickPlan,
  onSaveMonitor,
  onPlanSaved,
  onNotify,
  planVersion = 0,
  onOpenBacktest,
  onAskAgent,
  holdings,
  marketLeaders
}: StockReviewProps) {
  const composing = useRef(false);
  const stockCode = String(data?.security?.code || "");
  const stockName = String(data?.quote?.name || data?.security?.name || stockCode);
  const stockSecid = String(data?.security?.secid || "");
  const stockSecurity = stockCode ? { code: stockCode, name: stockName, secid: stockSecid } : null;
  const planRows = useMemo(() => data ? resolveStockReviewPlanRows(data) : [], [data, planVersion]);
  const matchedHolding = data && Array.isArray(holdings)
    ? holdings.find((item) => item?.code === stockCode && Number(item?.shares) > 0)
    : null;
  const latestPrice = Number(data?.quote?.latest ?? data?.analysis?.quote?.latest);
  const holdingCost = Number(matchedHolding?.costPrice);
  const holdingPnlPct = Number.isFinite(latestPrice) && latestPrice > 0 && Number.isFinite(holdingCost) && holdingCost > 0
    ? ((latestPrice - holdingCost) / holdingCost) * 100
    : null;
  const isActionableStock = Boolean(/^\d{6}$/.test(stockCode) && !data?.analysis?.isSearchOnlyAsset && (!data?.security?.assetType || data.security.assetType === "stock"));
  const canQuickPlan = isActionableStock;
  const canCustomMonitor = /^\d{6}$/.test(stockCode);

  const [editingMonitor, setEditingMonitor] = useState(false);
  const [monitorConfigs, setMonitorConfigs] = useState<Record<string, StockMonitorConfig>>(() => {
    try {
      return typeof window !== "undefined" ? loadMonitors().configs : {};
    } catch {
      return {};
    }
  });
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    const sync = () => {
      try { setMonitorConfigs(loadMonitors().configs); } catch { /* ignore */ }
    };
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key === STOCK_MONITOR_STORAGE_KEY) sync();
    };
    window.addEventListener(STOCK_MONITORS_UPDATED_EVENT, sync);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(STOCK_MONITORS_UPDATED_EVENT, sync);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  const [quickPlanOpen, setQuickPlanOpen] = useState(false);
  const [planEntryInput, setPlanEntryInput] = useState("");
  const [planStopInput, setPlanStopInput] = useState("");
  const [planNoteInput, setPlanNoteInput] = useState("");
  const [planDialogError, setPlanDialogError] = useState("");
  const quickPlanDialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    setEditingMonitor(false);
    setQuickPlanOpen(false);
  }, [stockCode]);

  useEffect(() => {
    const dialog = quickPlanDialogRef.current;
    if (!dialog) return undefined;
    if (quickPlanOpen) {
      if (!dialog.open && typeof dialog.showModal === "function") dialog.showModal();
    } else if (dialog.open && typeof dialog.close === "function") {
      dialog.close();
    }
    return undefined;
  }, [quickPlanOpen]);

  const openQuickPlanDialog = () => {
    if (!stockSecurity) return;
    if (onAddQuickPlan) {
      onAddQuickPlan(stockSecurity, Number.isFinite(latestPrice) && latestPrice > 0 ? latestPrice : null);
      return;
    }
    const existingSaved = typeof window !== "undefined" && window.localStorage
      ? readTrendPlans(window.localStorage).plans.find(p => !p.archivedAt && p.candidate.security.code === stockSecurity.code)
      : undefined;
    const savedEntry = existingSaved?.candidate.plan?.maxEntry;
    const savedStop = existingSaved?.candidate.plan?.stop;
    const savedNote = existingSaved?.reviewDraft?.fields?.note;
    const baseEntry = typeof savedEntry === "number" && Number.isFinite(savedEntry) && savedEntry > 0
      ? savedEntry
      : Number.isFinite(Number(data?.plan?.trigger)) && Number(data?.plan?.trigger) > 0
        ? Number(data?.plan?.trigger)
        : (Number.isFinite(latestPrice) && latestPrice > 0 ? latestPrice : 0);
    const baseStop = typeof savedStop === "number" && Number.isFinite(savedStop) && savedStop > 0
      ? savedStop
      : Number.isFinite(Number(data?.plan?.stop)) && Number(data?.plan?.stop) > 0
        ? Number(data?.plan?.stop)
        : (baseEntry > 0 ? Math.max(0.01, Math.round(baseEntry * 0.94 * 100) / 100) : 0);
    setPlanEntryInput(baseEntry > 0 ? baseEntry.toFixed(2) : "");
    setPlanStopInput(baseStop > 0 ? baseStop.toFixed(2) : "");
    setPlanNoteInput(savedNote || data?.decision?.headline || data?.verdict || "专业复盘转入次日观察");
    setPlanDialogError("");
    setQuickPlanOpen(true);
  };

  const submitQuickPlanDialog = (event: FormEvent) => {
    event.preventDefault();
    if (!stockSecurity) return;
    if (typeof window === "undefined" || !window.localStorage) {
      setPlanDialogError("当前环境不支持保存本地计划");
      return;
    }
    const entry = Number(planEntryInput);
    const stop = Number(planStopInput);
    if (!Number.isFinite(entry) || entry <= 0) {
      setPlanDialogError("请填写有效的参考入场价");
      return;
    }
    if (!Number.isFinite(stop) || stop <= 0 || stop >= entry) {
      setPlanDialogError("止损价须大于 0 且低于入场价");
      return;
    }
    const round2 = (v: number) => Math.round(v * 100) / 100;
    const minEntry = round2(Math.max(stop + 0.01, entry * 0.99));
    const maxEntry = round2(Math.max(minEntry, entry * 1.01));
    const maxRiskPercent = Math.max(0.5, round2(((maxEntry - stop) / maxEntry) * 100));
    if (maxRiskPercent > 35) {
      setPlanDialogError("止损距离超过 35% 上限，请上移止损价后重试");
      return;
    }
    const trimmedNote = planNoteInput.trim().slice(0, 120) || "专业复盘转入次日观察";
    const stopPercent = Math.max(1.5, Math.min(20, ((entry - stop) / entry) * 100));
    const res = saveQuickObservationPlan(window.localStorage, {
      code: stockSecurity.code,
      name: stockSecurity.name,
      secid: stockSecurity.secid,
      referencePrice: round2(entry),
      asOf: data?.updatedAt?.slice(0, 10),
      reason: trimmedNote,
      stopPercent,
      source: "专业复盘"
    });
    if (!res.ok) {
      setPlanDialogError(res.error);
      return;
    }
    const read = readTrendPlans(window.localStorage);
    if (!read.error && read.plans.length > 0) {
      const updated = read.plans.map(plan => {
        if (plan.id !== res.plan.id) return plan;
        const preservedEvidence = (plan.candidate.evidence || []).filter(ev => ev.label !== "驾驶舱观察计划");
        return {
          ...plan,
          candidate: {
            ...plan.candidate,
            stage: "signal" as const,
            evidence: [
              {
                label: "驾驶舱观察计划",
                passed: true,
                value: trimmedNote.slice(0, 60),
                rule: `参考入场 ${round2(entry).toFixed(2)} · 止损 ${round2(stop).toFixed(2)}`
              },
              ...preservedEvidence
            ],
            plan: {
              entryType: plan.candidate.plan?.entryType || "close-confirmation",
              stop: round2(stop),
              minEntry,
              maxEntry,
              maxRiskPercent,
              holdingDays: plan.candidate.plan?.holdingDays || "3~10 个交易日",
              manualOverride: true
            }
          },
          reviewDraft: {
            fields: { ...(plan.reviewDraft?.fields || {}), note: trimmedNote },
            checks: plan.reviewDraft?.checks || {}
          }
        };
      });
      if (!writeTrendPlans(window.localStorage, updated)) {
        setPlanDialogError("计划参数保存失败，请检查本机存储空间后重试");
        return;
      }
    }
    setQuickPlanOpen(false);
    onPlanSaved?.(res.created ? `${stockSecurity.name} 已加入今日驾驶舱` : `已更新 ${stockSecurity.name} 的驾驶舱计划`);
  };

  const quickTargets = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ security: Security; tag: string; tone: "holding" | "plan" | "leader" }> = [];
    const push = (codeRaw: unknown, nameRaw: unknown, secidRaw: unknown, tag: string, tone: "holding" | "plan" | "leader") => {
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
        const plans = readTrendPlans(window.localStorage).plans.filter(p => !p.archivedAt);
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
  }, [holdings, marketLeaders, planVersion]);

  const planTone = (status: string) =>
    status === "stop-hit" ? "down" : status === "in-band" ? "up" : status === "above-band" ? "warn" : "flat";
  return (
    <div className="review-content">
      <div className="review-stock-toolbar">
        {data && <button className="review-back" onClick={onBack}><ArrowLeft size={16} />返回市场复盘</button>}
        <form onSubmit={(event) => { if (composing.current) event.preventDefault(); else onSubmit(event); }}>
          <Search size={18} />
          <input value={query} onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }} onKeyDown={(event) => { if (event.key === "Enter" && (composing.current || event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault(); }} onChange={(event) => onQuery(event.target.value)} placeholder="搜索 A股、ETF、可转债（代码或名称）" />
          {query && <button type="button" aria-label="清空搜索" onClick={() => onQuery("")}><X size={15} /></button>}
          <button type="submit">{searching ? <LoaderCircle className="review-spin" size={17} /> : "开始复盘"}</button>
          {suggestions.length > 0 && (
            <div className="review-suggestions">
              {suggestions.map((item: Security) => (
                <button type="button" key={item.secid || item.code} onClick={() => onSelect(item)}>
                  <span><b>{item.name}</b><small>{item.code}</small></span><em>{item.marketName}</em>
                </button>
              ))}
            </div>
          )}
        </form>
      </div>
      {quickTargets.length > 0 && (
        <div className="review-quick-targets" role="region" aria-label="待复盘快捷标的">
          <span className="review-quick-targets-label">一键切股复盘：</span>
          {quickTargets.map(({ security: sec, tag, tone }) => (
            <button
              key={sec.code}
              type="button"
              className={`review-quick-target-pill tone-${tone}${stockCode === sec.code ? " active" : ""}`}
              aria-pressed={stockCode === sec.code}
              onClick={() => onSelect(sec)}
              title={`切换复盘 ${sec.name}（${sec.code}）`}
            >
              <b>{sec.name}</b>
              <small>{tag}</small>
            </button>
          ))}
        </div>
      )}
      {loading && <ReviewLoading text="正在读取行情、板块、公告与历史策略证据…" />}
      {error && !loading && <ReviewError text={error} />}
      {!loading && !error && !data && (
        <div className="review-panel review-stock-empty">
          <Target size={36} />
          <h2>选择 A股、ETF 或可转债开始专业复盘</h2>
          <p>ETF 与可转债仅在主动搜索时显示；默认涨停池、观察池和连板池仍只保留非 ST A 股。</p>
        </div>
      )}
      {!loading && data && (
        <>
          <section className="review-stock-hero">
            <div>
              <span>{data.analysis?.assetLabel || data.quote?.industry || "A股"} · {data.analysis?.isSearchOnlyAsset ? "搜索专属行情" : data.analysis?.exactNode || data.analysis?.nextNode || "结构复盘"}</span>
              <h2>{data.quote?.name || data.security?.name}<small>{data.security?.code}</small></h2>
              <p>{data.decision?.stage || "原始详情可查，阶段待重新计算"}</p>
            </div>
            <div className="review-stock-price">
              <span>最新价</span><b>{nullableNumber(data.quote?.latest) !== null && Number(data.quote?.latest) > 0 ? fmt(data.quote?.latest, 2) : "--"}</b>
              {(() => {
                const validPx = nullableNumber(data.quote?.latest) !== null && Number(data.quote?.latest) > 0;
                const chg = validPx ? nullableNumber(data.quote?.changePct) : null;
                return <em className={chg === null || chg === 0 ? "" : chg > 0 ? "review-up" : "review-down"}>{validPx ? pct(data.quote?.changePct) : "--"}</em>;
              })()}
            </div>
            <div className="review-horizon"><strong>2–6 周</strong><span>趋势观察</span></div>
          </section>

          {(stockSecurity && (onOpenStock || onAddToT || canQuickPlan || canCustomMonitor || onOpenBacktest || onAskAgent)) && (
            <div className="review-closed-loop-bar" aria-label="个股复盘闭环操作">
              {onOpenStock && (
                <button type="button" className="review-link-btn primary" onClick={() => onOpenStock(stockSecurity)}>
                  打开个股深度分析
                </button>
              )}
              {canQuickPlan && (
                <button
                  type="button"
                  className="review-link-btn"
                  onClick={openQuickPlanDialog}
                >
                  {planRows.some((r: StockReviewPlanRow) => !r.plan.archivedAt) ? "已在驾驶舱" : "+驾驶舱"}
                </button>
              )}
              {canCustomMonitor && (
                <button
                  type="button"
                  className="review-link-btn"
                  onClick={() => {
                    try {
                      if (typeof window !== "undefined") setMonitorConfigs(loadMonitors().configs);
                    } catch { /* ignore */ }
                    setEditingMonitor(value => !value);
                  }}
                >
                  {monitorConfigs[stockCode]?.enabled ? "自定义盯盘（已开）" : "自定义盯盘"}
                </button>
              )}
              {onAddToT && /^\d{6}$/.test(stockCode) && data.security?.assetType !== "convertibleBond" && !/^(?:11[0138]|12[35678]|900|200)\d{3}$/.test(stockCode) && (
                <button type="button" className="review-link-btn" onClick={() => onAddToT(stockSecurity)}>
                  加入做T助手
                </button>
              )}
              {onOpenBacktest && (
                <button type="button" className="review-link-btn" onClick={() => onOpenBacktest(stockSecurity)}>
                  带入历史回测
                </button>
              )}
              {onAskAgent && !data.analysis?.isSearchOnlyAsset && (!data.security?.assetType || data.security.assetType === "stock") && (
                <button type="button" className="review-link-btn" onClick={() => onAskAgent({ code: stockCode, name: stockName }, holdingCost)}>
                  AI 问股深入复盘
                </button>
              )}
            </div>
          )}

          {editingMonitor && stockSecurity && (
            <StockMonitorEditor
              key={stockSecurity.code}
              stock={{ code: stockSecurity.code, name: stockSecurity.name }}
              config={monitorConfigs[stockCode]}
              onCancel={() => setEditingMonitor(false)}
              onSave={async (nextConfig) => {
                const normalized = normalizeStockMonitorConfig(nextConfig);
                if (!normalized) return false;
                if (onSaveMonitor) {
                  const res = await onSaveMonitor(normalized, stockSecurity);
                  if (res === false) return false;
                  setMonitorConfigs(prev => ({ ...prev, [stockCode]: normalized }));
                  setEditingMonitor(false);
                  onNotify?.(`已保存 ${stockName} 自定义盯盘规则`);
                  return true;
                }
                const current = loadMonitors();
                const nextStore = {
                  ...current,
                  configs: { ...current.configs, [stockCode]: normalized }
                };
                const ok = saveSafeLocalJson(STOCK_MONITOR_STORAGE_KEY, nextStore, isUsableMonitorStorage);
                if (ok) {
                  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
                    const event = typeof CustomEvent === "function"
                      ? new CustomEvent(STOCK_MONITORS_UPDATED_EVENT)
                      : ({ type: STOCK_MONITORS_UPDATED_EVENT } as Event);
                    window.dispatchEvent(event);
                  }
                  setMonitorConfigs(nextStore.configs);
                  setEditingMonitor(false);
                  onNotify?.(`已保存 ${stockName} 自定义盯盘规则`);
                }
                return ok;
              }}
            />
          )}

          <dialog
            ref={quickPlanDialogRef}
            className="review-quick-plan-dialog"
            aria-label={stockSecurity ? `加入今日驾驶舱 · ${stockSecurity.name}` : "加入今日驾驶舱"}
            onCancel={event => { event.preventDefault(); setQuickPlanOpen(false); }}
          >
            {stockSecurity && (
              <form className="review-quick-plan-form" onSubmit={submitQuickPlanDialog}>
                <header>
                  <h3>加入今日驾驶舱 · {stockSecurity.name} <small>{stockSecurity.code}</small></h3>
                  <button type="button" className="secondary-btn" onClick={() => setQuickPlanOpen(false)} aria-label="关闭弹窗">
                    <X size={15} />
                  </button>
                </header>
                <div className="review-quick-plan-fields">
                  <label>
                    <span>参考入场价</span>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      aria-label="入场价"
                      value={planEntryInput}
                      onChange={event => { setPlanEntryInput(event.target.value); setPlanDialogError(""); }}
                    />
                  </label>
                  <label>
                    <span>防守止损价</span>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      aria-label="止损价"
                      value={planStopInput}
                      onChange={event => { setPlanStopInput(event.target.value); setPlanDialogError(""); }}
                    />
                  </label>
                  <label className="review-quick-plan-note">
                    <span>次日观察备注</span>
                    <input
                      type="text"
                      maxLength={120}
                      aria-label="计划备注"
                      value={planNoteInput}
                      onChange={event => setPlanNoteInput(event.target.value)}
                      placeholder="开盘承接条件或止损纪律"
                    />
                  </label>
                </div>
                {planDialogError && <p className="review-quick-plan-error" role="alert">{planDialogError}</p>}
                <footer>
                  <button type="button" className="secondary-btn" onClick={() => setQuickPlanOpen(false)}>取消</button>
                  <button type="submit" className="primary-btn">保存到驾驶舱</button>
                </footer>
              </form>
            )}
          </dialog>

          {(planRows.length > 0 || matchedHolding) && (
            <section className="review-panel review-plan-compare" aria-label="冻结计划与持仓对照">
              <div className="review-plan-compare-head">
                <b>冻结计划与持仓对照</b>
                <small>与趋势工作台冻结计划及本地持仓实时核对，不自动修改原冻结止损</small>
              </div>
              <div className="review-plan-compare-list">
                {matchedHolding && (
                  <div className="review-plan-compare-row">
                    <span>本地持仓</span>
                    <b>{matchedHolding.shares} 股 · 成本 {fmt(holdingCost, 2)}</b>
                    <em className={holdingPnlPct != null && holdingPnlPct >= 0 ? "review-up" : "review-down"}>
                      {holdingPnlPct == null ? "成本待核" : `浮盈亏 ${pct(holdingPnlPct)}`}
                    </em>
                  </div>
                )}
                {planRows.map((row: StockReviewPlanRow) => (
                  <div key={row.plan.id} className="review-plan-compare-row">
                    <span>{row.plan.candidate?.setup?.label || (row.plan.candidate?.strategy ? strategyName(row.plan.candidate.strategy) : "趋势冻结计划")}</span>
                    <b>{row.planBaseline ? `基准 ${fmt(row.planBaseline, 2)}` : "--"}{row.plan.candidate?.plan?.stop ? ` · 止损 ${fmt(row.plan.candidate.plan.stop, 2)}` : ""}</b>
                    <em className={`tone-${planTone(row.status)}`}>{row.statusLabel}</em>
                    <small>{row.detail}</small>
                  </div>
                ))}
              </div>
            </section>
          )}

          <DecisionReview decision={data.decision || legacyReviewDecision("个股", data.updatedAt?.slice(0,10))} journal={<ReviewJournal title="填写个股条件复盘" note={note} resetKey={journalTarget || `stock:${stockCode}:${data.updatedAt || ""}`} onNote={onNote} onSave={onSave} placeholder="写下已确认结构、缺失资料、反证和次日需满足的条件。" />} />
          <details className="review-legacy-details">
            <summary>展开原 20 因子与行情诊断详情</summary>
            <p className="review-legacy-note">原评分、5 日历史样本与相关指标用于诊断核对，不是 2–6 周胜率，也不能补造风险价格或执行条件。</p>
          <section className="review-panel review-factor-overview">
            <div className="review-factor-overview-copy">
              <span><Sparkles size={16} /> INTELLIGENT FACTOR REVIEW</span>
              <b>{data.factorEngine.total} 因子专业复盘</b>
              <p>{data.factorEngine.note}</p>
            </div>
            <div className="review-factor-overview-metrics">
              <div><span>诊断加权分</span><b>{data.factorEngine.weightedScore}</b></div>
              <div><span>数据覆盖</span><b>{data.factorEngine.available}/{data.factorEngine.total}</b><small>{data.factorEngine.coverage}%</small></div>
              <div className="strong"><span>强项</span><b>{data.factorEngine.strong}</b></div>
              <div className="risk"><span>风险项</span><b>{data.factorEngine.risk}</b></div>
              <div className="certainty"><span>证据确定性</span><b>{data.certainty?.score ?? "--"}</b><small>{data.certainty?.label || "待复核"}</small></div>
            </div>
            <div className={`review-provider-state ${data.factorEngine.thsActive ? "active" : ""}`}>
              <span>{data.factorEngine.thsActive ? <CheckCircle2 size={15} /> : <Gauge size={15} />}</span>
              <div><b>{data.factorEngine.providerLabel}</b><small>行情、财务、资金、分钟指标与问财数据均按实际可用性降级，不伪造缺失值</small></div>
            </div>
          </section>

          {data.legacyDetailUnavailable && (
            <div className="review-inline-warning">
              <AlertTriangle size={16} />
              这是旧版复盘档案，未保存原始日线与新版详细证据；多周期诊断、关键价位和三情景不作事后回填。
            </div>
          )}

          <div className="terminal-stock-grid">
            <div className="terminal-stock-main">
          {!data.legacyDetailUnavailable && data.diagnostics && (
            <>
            <section className="review-panel review-stock-diagnostics">
            <ReviewTitle
              icon={BarChart3}
              title="多周期走势与波动复核"
              subtitle="指标由返回日线计算；合成 / 预览资料不等于实盘验证，历史不足时显示为待补"
            />
            <div className="review-diagnostic-grid">
              <ReviewMetric label="1日涨跌" value={pct(data.diagnostics.return1)} tone={changeTone(data.diagnostics.return1)} />
              <ReviewMetric label="3日涨跌" value={pct(data.diagnostics.return3)} tone={changeTone(data.diagnostics.return3)} />
              <ReviewMetric label="5日涨跌" value={pct(data.diagnostics.return5)} tone={changeTone(data.diagnostics.return5)} />
              <ReviewMetric label="10日涨跌" value={pct(data.diagnostics.return10)} tone={changeTone(data.diagnostics.return10)} />
              <ReviewMetric label="ATR14" value={unit(data.diagnostics.atrPercent, 2, "%")} />
              <ReviewMetric label="近3日振幅" value={unit(data.diagnostics.recentAmplitude, 2, "%")} />
              <ReviewMetric label="波动收敛比" value={unit(data.diagnostics.compressionRatio, 2, "x")} />
              <ReviewMetric label="20日位置" value={unit(data.diagnostics.rangePosition20, 0, "%")} />
              <ReviewMetric
                label={data.diagnostics.maxDrawdownLabel || "最大回撤"}
                value={unit(data.diagnostics.maxDrawdown, 2, "%")}
                tone="down"
              />
              <ReviewMetric label="收盘位置" value={unit(data.diagnostics.closePosition, 0, "%")} />
              <ReviewMetric label="量能倍数" value={unit(data.diagnostics.volumeRatio, 2, "x")} />
              <ReviewMetric label="相对换手" value={unit(data.diagnostics.relativeTurnover, 2, "x")} />
            </div>
          </section>

            </>
          )}

          {FACTOR_GROUPS.map((group) => {
            const groupFactors = group.factors
              .map((id) => data.factors.find((item: StockReviewFactor) => item.id === id))
              .filter((item): item is StockReviewFactor => Boolean(item));
            return (
              <section className="review-factor-group" key={group.id}>
                <header className="review-factor-group-title">
                  <div><i /><b>{group.label}</b><span>{group.description}</span></div>
                  <span>{groupFactors.filter((item) => item.available).length}/{groupFactors.length} 可用</span>
                </header>
                <div className="review-factor-grid">
                  {groupFactors.map((item) => (
                    <div className={`review-panel review-factor ${item.status}`} key={item.id}>
                      <div className="review-factor-head">
                        <span>
                          {!item.available
                            ? <Gauge size={16} />
                            : item.passed
                              ? <CheckCircle2 size={16} />
                              : <AlertTriangle size={16} />}
                          {item.name}
                        </span>
                        <em>{item.available ? item.source : "待增强"}</em>
                      </div>
                      <b>{item.available ? Math.round(item.score) : "--"}<small>{item.available ? "/100" : ""}</small></b>
                      <i><em style={{ width: `${clamp(item.score)}%` }} /></i>
                      <p>{item.detail}</p>
                      <footer>
                        <span>权重 {item.weight}%</span>
                        <span>{!item.available ? "不计入" : item.status === "strong" ? "强" : item.status === "risk" ? "风险" : "中性"}</span>
                      </footer>
                    </div>
                  ))}
                </div>
              </section>
            );
          })}

          <section className="review-two-column">
            <div className="review-panel">
              <ReviewTitle icon={Activity} title="事实证据" subtitle="结论必须能追溯到行情与结构" />
              <div className="review-evidence-list">
                {(data.evidence || []).map((item: string, index: number) => (
                  <div key={item}><span>{index + 1}</span><p>{item}</p></div>
                ))}
              </div>
              <div className="review-stock-metrics">
                <ReviewMetric label="成交额" value={money(data.quote?.amount)} />
                <ReviewMetric label="换手率" value={unit(data.quote?.turnover, 1, "%")} />
                <ReviewMetric label="量比" value={unit(data.quote?.volumeRatio, 2, "x")} />
                <ReviewMetric label="振幅" value={unit(data.quote?.amplitude, 1, "%")} />
              </div>
            </div>
            <div className="review-panel review-trade-plan">
              <ReviewTitle icon={Target} title="原上游计划资料（未冻结）" subtitle={`旧系统信号：${tradeSignalLabel(data.plan?.signal)}`} />
              <div className="review-plan-price-grid">
                <ReviewMetric label="确认价" value={fmt(data.plan?.trigger, 2)} tone="up" />
                <ReviewMetric label="失效价" value={fmt(data.plan?.stop, 2)} tone="down" />
                <ReviewMetric label="目标参考" value={fmt(data.plan?.target, 2)} />
                <ReviewMetric label="风险收益比" value={unit(data.plan?.riskReward, 2, "x")} />
              </div>
              <b>结构失效条件</b>
              <ul>{(data.plan?.invalidations || []).map((item: string) => <li key={item}>{item}</li>)}</ul>
              <small>仅保留上游返回值，缺失不补。该资料不代表已通过新版趋势计划的价格口径、市场、限价与风险检查。</small>
            </div>
          </section>

            </div>
            <aside className="terminal-stock-side">
              {!data.legacyDetailUnavailable && (
                <>
          <section className="review-two-column review-detail-map">
            <div className="review-panel">
              <ReviewTitle icon={Target} title="关键价位地图" subtitle="确认、成本、支撑与失效边界分开呈现" />
              <div className="review-key-level-grid">
                {(data.keyLevels || []).map((item: StockReviewKeyLevel) => (
                  <div className={item.tone || ""} key={item.id}>
                    <span>{item.label}</span>
                    <b>{number(item.value) > 0 ? fmt(item.value, 2) : "--"}</b>
                    <small>{item.source}</small>
                  </div>
                ))}
              </div>
              <div className={`review-range-map ${nullableNumber(data.diagnostics?.rangePosition20) === null ? "pending" : ""}`}>
                <span>20日区间</span>
                <div>
                  {nullableNumber(data.diagnostics?.rangePosition20) !== null && (
                    <i style={{ width: `${clamp(number(data.diagnostics?.rangePosition20))}%` }} />
                  )}
                </div>
                <small>
                  {fmt(data.diagnostics?.low20, 2)} · 当前 {fmt(data.quote?.latest, 2)} · {fmt(data.diagnostics?.high20, 2)}
                </small>
              </div>
            </div>
            <div className="review-panel review-checklist-panel">
              <ReviewTitle icon={ClipboardCheck} title="复核清单" subtitle="已确认、风险与待补证据不混在一起" />
              <div className="review-checklist-columns">
                <div className="confirmed">
                  <b>已确认 {data.factorLeaders?.strong.length ?? 0}</b>
                  {(data.checklist?.confirmed || []).map((item: string) => <p key={item}>{item}</p>)}
                  {!(data.checklist?.confirmed?.length) && <p>暂无达到强项阈值的因子</p>}
                </div>
                <div className="risks">
                  <b>未通过/风险 {data.factorLeaders?.risk.length ?? 0}</b>
                  {(data.checklist?.risks || []).map((item: string) => <p key={item}>{item}</p>)}
                  {!(data.checklist?.risks?.length) && <p>当前无未通过因子</p>}
                </div>
                <div className="pending">
                  <b>待补 {data.factorLeaders?.pending.length ?? 0}</b>
                  {(data.checklist?.pending || []).map((item: string) => <p key={item}>{item}</p>)}
                  {!(data.checklist?.pending?.length) && <p>当前因子覆盖完整</p>}
                </div>
              </div>
            </div>
          </section>

          <section className="review-panel review-scenario-panel">
            <ReviewTitle icon={Sparkles} title="次日三情景推演" subtitle="每个情景均给出触发条件、观察动作与失效标准" />
            <div className="review-scenario-grid">
              {(data.scenarios || []).map((scenario: StockReviewScenario) => (
                <article className={scenario.id} key={scenario.id}>
                  <header><b>{scenario.name}</b><span>{scenario.probability}</span></header>
                  <div><span>触发</span><p>{scenario.condition}</p></div>
                  <div><span>复核动作</span><p>{scenario.action}</p></div>
                  <div><span>失效</span><p>{scenario.invalidation}</p></div>
                </article>
              ))}
            </div>
            <small className="review-scenario-note">情景推演用于盘后研究和条件复核，不构成收益承诺或自动交易指令。</small>
          </section>
                </>
              )}
          <section className="review-two-column">
            <div className="review-panel">
              <ReviewTitle icon={ShieldAlert} title="风险与反证" subtitle="先寻找自己可能错在哪里" />
              <div className="review-counter-evidence">
                {data.risks?.length
                  ? data.risks.map((item: string) => <p key={item}><TrendingDown size={15} />{item}</p>)
                  : <p className="safe"><CheckCircle2 size={15} />当前模型未发现硬否决；这不代表没有风险。</p>}
                <p><AlertTriangle size={15} />如果板块强度退潮，即使个股暂时抗跌也要降低预期。</p>
                <p><AlertTriangle size={15} />若放量跌破锚定均价，说明涨停后的平均持仓成本开始松动。</p>
              </div>
            </div>

          </section>
            </aside>
          </div>
          <footer className="review-method-note">
            <span>个股 {data.factorEngine.total} 因子复盘</span>
            <p>在结构、量价、板块、市场、历史、流动性、执行与风险否决之外，新增关键数据完整度、多源行情一致性、独立证据共振和失效边界清晰度。确定性分只表示证据可靠程度，不等同于未来收益概率。</p>
            <small>最后更新 {formatShanghaiDateTime(data.updatedAt)}</small>
          </footer>
          </details>
        </>
      )}
    </div>
  );
}

type ArchiveViewProps = {
  records: ReviewRecord[];
  preview: boolean;
  onOpen: (record: ReviewRecord) => void;
  onExport: () => void;
};

export function ArchiveView({ records, preview, onOpen, onExport }: ArchiveViewProps) {
  const [typeFilter, setTypeFilter] = useState<"all" | "market" | "stock">("all");
  const [archiveQuery, setArchiveQuery] = useState("");
  const marketCount = useMemo(() => records.filter(r => r.type === "market").length, [records]);
  const stockCount = useMemo(() => records.filter(r => r.type === "stock").length, [records]);
  const filteredRecords = useMemo(() => {
    const q = archiveQuery.trim().toLowerCase();
    return records.filter(record => {
      if (typeFilter !== "all" && record.type !== typeFilter) return false;
      if (!q) return true;
      const hay = `${record.title} ${record.date} ${record.verdict} ${record.note || ""} ${record.ai?.headline || ""}`.toLowerCase();
      return hay.includes(q);
    });
  }, [records, typeFilter, archiveQuery]);
  return (
    <div className="review-content">
      <section className="review-panel review-archive-head">
        <div><span>REVIEW JOURNAL</span><h2>{preview ? "预览复盘档案" : "复盘档案"}</h2><p>{preview ? "仅保存模拟快照，与正式复盘档案隔离。" : "保留当时看到的数据与判断，防止事后用结果改写记忆。"}</p></div>
        <button onClick={onExport} disabled={!records.length}><Download size={16} />导出全部复盘</button>
      </section>
      {records.length > 0 && (
        <div className="review-archive-toolbar" role="region" aria-label="复盘档案筛选">
          <div className="review-archive-type-tabs" role="group" aria-label="档案类型">
            <button type="button" className={typeFilter === "all" ? "active" : ""} aria-pressed={typeFilter === "all"} onClick={() => setTypeFilter("all")}>全部 {records.length}</button>
            <button type="button" className={typeFilter === "market" ? "active" : ""} aria-pressed={typeFilter === "market"} onClick={() => setTypeFilter("market")}>市场 {marketCount}</button>
            <button type="button" className={typeFilter === "stock" ? "active" : ""} aria-pressed={typeFilter === "stock"} onClick={() => setTypeFilter("stock")}>个股 {stockCount}</button>
          </div>
          <label className="review-archive-search">
            <Search size={14} />
            <input
              type="search"
              aria-label="检索复盘档案"
              placeholder="按股票、日期、结论或备注检索…"
              value={archiveQuery}
              onChange={event => setArchiveQuery(event.target.value)}
            />
            {archiveQuery && <button type="button" aria-label="清空档案检索" onClick={() => setArchiveQuery("")}><X size={13} /></button>}
          </label>
        </div>
      )}
      {records.length ? (
        filteredRecords.length ? (
          <section className="review-archive-list">
            <div className="review-archive-columns" aria-hidden="true"><span>类型</span><span>复盘 / 时间</span><span>当时备注</span><span>复盘判断</span><span>记录口径</span><span /></div>
            {filteredRecords.map((record: ReviewRecord) => (
              <button key={record.id} className="review-panel" onClick={() => onOpen(record)}>
                <span className={`type ${record.type}`}>{record.type === "market" ? "市场" : "个股"}</span>
                <div><b>{record.title}</b><small>{formatShanghaiDateTime(record.createdAt)}</small></div>
                <p>{record.note || "本次复盘未填写主观备注。"}</p>
                <em>{record.verdict}{record.ai?.headline && <small className="review-archive-ai">AI：{record.ai.cycle ? `【${record.ai.cycle}】` : ""}{record.ai.headline}</small>}</em>
                <strong>{record.snapshot?.decision ? "条件记录" : `旧诊断 ${record.score}`}</strong>
                <ChevronRight size={17} />
              </button>
            ))}
          </section>
        ) : (
          <div className="review-panel review-stock-empty">
            <Search size={30} /><h2>没有匹配的复盘档案</h2>
            <p>当前筛选条件下未找到记录。</p>
            <button type="button" className="secondary-btn" onClick={() => { setTypeFilter("all"); setArchiveQuery(""); }}>清除筛选</button>
          </div>
        )
      ) : (
        <div className="review-panel review-stock-empty">
          <Archive size={36} /><h2>还没有复盘档案</h2><p>在市场或个股复盘页填写笔记并保存后，会在这里形成时间序列记录。</p>
        </div>
      )}
    </div>
  );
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
  return lines.filter(line => typeof line === "string" && line.trim()).map(line => line.slice(0, 60)).slice(0, 8);
}

function ReviewTitle({ icon: Icon, title, subtitle }: { icon: ComponentType<{ size?: number | string }>; title: string; subtitle?: string | undefined }) {
  return <div className="review-title"><Icon size={18} /><div><b>{title}</b><small>{subtitle}</small></div></div>;
}

function ReviewMetric({ label, value, tone = "" }: { label: string; value: ReactNode; tone?: string | undefined }) {
  return <div className={`review-metric ${tone}`}><span>{label}</span><b>{value ?? "--"}</b></div>;
}

function ReviewPlanGroup({ title, items, tone }: { title: string; items: string[]; tone: string }) {
  return (
    <div className={`review-plan-group ${tone}`}>
      <b>{title}</b>
      <div>{items.map((item: string) => <p key={item}>{item}</p>)}</div>
    </div>
  );
}

export function ReviewJournal({
  title,
  note,
  onNote,
  onSave,
  placeholder,
  resetKey
}: {
  title: string;
  note: string;
  onNote: (value: string) => void;
  onSave: (noteOverride?: string) => Promise<boolean> | boolean | void;
  placeholder: string;
  resetKey?: string | undefined;
}) {
  // 草稿在本地编辑：每击键只重渲染这个小面板，不再带着整棵复盘树（证据步骤、因子卡、情景推演）刷新。
  // 失去焦点或保存时把内容上抛给父级（onNote 保持原契约：外部看到的 note 始终是已提交内容）。
  const [draft, setDraft] = useState(note);
  const dirtyRef = useRef(false);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const onNoteRef = useRef(onNote);
  onNoteRef.current = onNote;
  const prevResetKeyRef = useRef(resetKey);
  useEffect(() => {
    if (prevResetKeyRef.current !== resetKey) {
      prevResetKeyRef.current = resetKey;
      dirtyRef.current = false;
      setDraft(note);
      return;
    }
    if (!dirtyRef.current) setDraft(note);
  }, [note, resetKey]);
  // 切 tab/切股票导致 textarea 卸载时不会触发 blur：卸载前把未提交的草稿上抛给父级，不再静默丢失。
  useEffect(() => () => {
    if (dirtyRef.current) onNoteRef.current(draftRef.current);
    // 只在卸载时跑一次：draft 与 onNote 的最新值经 ref 读取，不需要进依赖。
  }, []);
  const commit = (value: string) => { dirtyRef.current = false; onNoteRef.current(value); };
  return (
    <div className="review-panel review-journal">
      <ReviewTitle icon={ClipboardCheck} title={title} subtitle="记录当时的判断，而不是事后解释" />
      <textarea aria-label={title} value={draft} placeholder={placeholder}
        onChange={(event) => { dirtyRef.current = true; setDraft(event.target.value); }}
        onBlur={() => { if (dirtyRef.current) commit(draftRef.current); }} />
      <button onClick={() => {
        const nextNote = draftRef.current;
        if (dirtyRef.current) commit(nextNote);
        else dirtyRef.current = false;
        const saved = onSave(nextNote);
        if (saved && typeof (saved as Promise<unknown>).then === "function") {
          void (saved as Promise<unknown>).then((ok) => {
            if (ok === true && !dirtyRef.current && draftRef.current === nextNote) {
              setDraft("");
            }
          });
        } else if (saved === true && !dirtyRef.current && draftRef.current === nextNote) {
          setDraft("");
        }
      }}><Save size={16} />保存本次复盘</button>
    </div>
  );
}

function ReviewLoading({ text }: { text: string }) {
  return <div className="review-panel review-loading" role="status" aria-live="polite"><LoaderCircle className="review-spin" size={27} /><b>正在生成专业复盘</b><p>{text}</p></div>;
}

function ReviewError({ text }: { text: string }) {
  return <div className="review-panel review-error" role="alert"><AlertTriangle size={27} /><b>复盘生成失败</b><p>{text}</p></div>;
}
