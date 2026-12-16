import type { FormEvent } from "react";
import type { AnalysisPayload, AnalysisQuote, AnalysisSummaryData } from "../market/analysisTypes";
import type { PlanReconciliationRow } from "../cockpit/cockpitModel";
import type { ReviewDecision } from "../../reviewDecision";
import type { ReviewArchiveRecord, ReviewRecord } from "../../reviewArchive";
import type { StockMonitorConfig } from "../../stockMonitorRules";

export type { AnalysisPayload, ReviewArchiveRecord, ReviewDecision, ReviewRecord };

export type ReviewTab = "market" | "stock" | "archive";

export type ReviewSecurityRef = {
  code: string;
  name?: string | undefined;
  secid?: string | undefined;
  thscode?: string | undefined;
  marketName?: string | undefined;
  assetType?: "stock" | "etf" | "convertibleBond" | undefined;
  defaultVisible?: boolean | undefined;
};

export type ReviewRecordObject = Record<string, unknown>;

export type ReviewHistoryBar = {
  date?: string | undefined;
  open?: number | undefined;
  high?: number | undefined;
  low?: number | undefined;
  close?: number | undefined;
  volume?: number | null | undefined;
  [key: string]: unknown;
};

export type ReviewReturns = {
  r1?: number | null | undefined;
  r3?: number | null | undefined;
  r5?: number | null | undefined;
};

export type MarketReviewIndexRow = {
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

export type MarketReviewSectorRow = {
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

export type MarketReviewLeaderRow = ReviewSecurityRef & {
  consecutiveBoards?: number | undefined;
  industry?: string | undefined;
  thsReason?: string | undefined;
  reason?: string | undefined;
};

export type MarketReviewScenario = {
  id: string;
  tone?: string | undefined;
  name?: string | undefined;
  conditions?: string[] | undefined;
  action?: string | undefined;
  invalidation?: string | undefined;
};

export type FuyaoArchivePayload = {
  available?: boolean | undefined;
  anomalies?: unknown[] | undefined;
  limitUp?: ({ byCode?: unknown } & Record<string, unknown>) | undefined;
  [key: string]: unknown;
};

export type MarketReviewSnapshot = {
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

export type StockReviewFactor = {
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

export type StockReviewKeyLevel = {
  id: string;
  label: string;
  tone?: string | undefined;
  value: number | null | undefined;
  source: string;
};

export type StockReviewScenario = {
  id: string;
  name: string;
  probability: string;
  condition: string;
  action: string;
  invalidation: string;
};

export type StockReviewPlanRow = PlanReconciliationRow;

export type StockReviewSnapshot = {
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
    neutral?: number | undefined;
    risk: number;
    weightedScore: number;
    thsActive: boolean;
    providerLabel: string;
    note: string;
  };
  certainty?: {
    score?: number | undefined;
    label?: string | undefined;
    note?: string | undefined;
    passed?: number | undefined;
    available?: number | undefined;
    total?: number | undefined;
  } | undefined;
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
  plan?: {
    signal?: string | undefined;
    trigger?: number | null | undefined;
    stop?: number | null | undefined;
    target?: number | null | undefined;
    riskReward?: number | null | undefined;
    position?: number | null | undefined;
    invalidations: string[];
  } | undefined;
  updatedAt?: string | undefined;
  legacyDetailUnavailable?: boolean | undefined;
  dataNature?: string | undefined;
  [key: string]: unknown;
};

export type ReviewHoldingRef = {
  code?: string;
  name?: string;
  secid?: string;
  shares?: number;
  costPrice?: number;
};

export type ProfessionalReviewProps = {
  active?: boolean;
  onOpenStock?: (stock: { code: string; name: string; secid: string }) => void;
  onAddToT?: (stock: { code: string; name: string; secid: string }) => void;
  onAddQuickPlan?: ((security: { code: string; name: string; secid: string }, latestPrice?: number | null) => void) | undefined;
  onSaveMonitor?: ((config: StockMonitorConfig, security: Security) => boolean | Promise<boolean> | void) | undefined;
  onOpenBacktest?: (stock?: { code: string; name: string; secid: string }) => void;
  onNavigate?: (view: string) => void;
  holdings?: ReviewHoldingRef[];
};

export type MarketReviewProps = {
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

export type StockReviewProps = {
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
  onAskAgent?: ((stock: { code: string; name: string; assetType?: Security["assetType"] | undefined }, costPrice?: number | null) => void) | undefined;
  holdings?: ReviewHoldingRef[] | undefined;
  marketLeaders?: MarketReviewLeaderRow[] | undefined;
};

export type ArchiveViewProps = {
  records: ReviewRecord[];
  preview: boolean;
  onOpen: (record: ReviewRecord) => void;
  onExport: () => void;
};
