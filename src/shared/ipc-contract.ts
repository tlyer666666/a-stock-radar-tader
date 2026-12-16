/**
 * Canonical renderer/preview IPC contract, typed channel constants, and boundary decoders.
 * Channel literals mirror `electron/ipc/contract.cjs` and are verified in lockstep by
 * `electron/ipc-contract.test.cjs`.
 */
import type { SectorExplorerApi } from "../sectorExplorerTypes";
import type { ConvertibleBondSnapshot } from "../features/bonds/bondTypes";
import type { EtfMarketSnapshot } from "../features/etf/etfTypes";
import type { EtfRotationConfig, EtfRotationReport } from "../features/etf/etfRotationModel";
import type { FactorScreenResult } from "../features/strategy-selection/factorScreenModel";
import type { IndexBoardSnapshot, IndexStreamStatus, IndexTick } from "../features/cockpit/indexBoardModel";
import type { LimitSealRecord, LimitSealTick } from "../features/dashboard/limitSealModel";
import type { DecisionSignalList } from "../features/ai-agent/decisionSignalModel";
import type { AlertRulesRequest, AlertRulesState } from "../features/collections/alertRulesModel";
import type { BatchQuoteRequest, BatchQuoteResult } from "../domain/batchQuoteTypes";
import type { AnalysisPayload } from "../features/market/analysisTypes";
import type { CustomStrategy } from "../features/strategy-selection/customStrategyModel";
import type {
  TrendExecutionCheck,
  TrendScanCursor,
  TrendScanRequest,
  TrendScanSnapshot,
  TrendScanStatus,
  TrendStrategyId
} from "../trendScreenerTypes";
import type { BackupApi } from "../features/backup/backupClient";
import type { FuyaoReview } from "../features/review/FuyaoReviewSection";

export const MAIN_IPC_CHANNELS = [
  "agent:cancel",
  "agent:conversation",
  "agent:delete",
  "agent:feeds",
  "agent:poll",
  "agent:settings",
  "agent:signal-update",
  "agent:signals",
  "agent:skill-delete",
  "agent:skill-save",
  "agent:start",
  "agent:state",
  "agent:sync-workspace",
  "ai:cached",
  "ai:custom-cached",
  "ai:custom-list",
  "ai:custom-mutate",
  "ai:custom-rank",
  "ai:custom-save",
  "ai:framework-save",
  "ai:frameworks",
  "ai:history",
  "ai:history-day",
  "ai:interpret",
  "ai:interpret-cached",
  "ai:lookback",
  "ai:market-review",
  "ai:market-review-cached",
  "ai:note-parse",
  "ai:outcomes-leaderboard",
  "ai:profile-activate",
  "ai:profile-delete",
  "ai:profile-save",
  "ai:profiles",
  "ai:rank",
  "ai:rank-models",
  "ai:review",
  "ai:review-cached",
  "ai:status",
  "ai:strategy-draft",
  "ai:summary",
  "ai:test",
  "alerts:rules",
  "app:notify",
  "app:set-theme",
  "app:set-zoom",
  "app:version",
  "app:window-control",
  "backtest:run",
  "backtest:run-portfolio",
  "backup:cancel-restore",
  "backup:choose-folder",
  "backup:configure",
  "backup:inspect",
  "backup:prepare-restore",
  "backup:restore",
  "backup:run",
  "backup:status",
  "bond:list",
  "diagnostics:corrupted-on-load",
  "diagnostics:report-renderer-error",
  "etf:list",
  "etf:rotation",
  "holdings:get",
  "holdings:save",
  "market:analyze",
  "market:analyze-sector",
  "market:anomalies",
  "market:breadth",
  "market:fund-flow",
  "market:hot-sector-boards",
  "market:hot-stocks",
  "market:stock-peers",
  "market:stock-tape",
  "market:batch-quotes",
  "market:big-trades",
  "market:index-board",
  "market:index-stream",
  "market:industries",
  "market:seal-stream",
  "market:chart",
  "market:concept-chain",
  "market:federation",
  "market:limit-ecology",
  "market:limit-up-sectors",
  "market:limit-ups",
  "market:previous-limit-up-failed-boards",
  "market:quote",
  "market:recent-limit-ups",
  "market:search",
  "market:search-sectors",
  "market:sector-limit-count",
  "market:sector-strength",
  "market:source-health",
  "market:source-reset",
  "news:analyze-impact",
  "news:get-feed",
  "news:refresh",
  "notes:interval-sync",
  "notes:watch-sync",
  "review:get-market",
  "review:open-window",
  "screen:factors",
  "sector:cancel",
  "sector:catalog",
  "sector:classifications",
  "sector:detail",
  "sector:quotes",
  "security:master-clear",
  "security:master-set",
  "security:master-status",
  "security:master-unlock",
  "service:cancel",
  "settings:get",
  "settings:save",
  "settings:test-provider",
  "shell:open-external",
  "storage:cleanup",
  "storage:kv-get",
  "storage:kv-set",
  "strategy:custom:delete",
  "strategy:custom:import-settings",
  "strategy:custom:list",
  "strategy:custom:save",
  "strategy:definitions",
  "strategy:external-archive",
  "strategy:leaderboard",
  "strategy:scan",
  "ths-web:bounds",
  "ths-web:command",
  "ths-web:hide",
  "ths-web:show",
  "ths-web:state",
  "trend-screener:cancel",
  "trend-screener:execution-check",
  "trend-screener:research",
  "trend-screener:start",
  "trend-screener:status",
  "watchlist:get",
  "watchlist:save"
] as const;

export const REVIEW_IPC_CHANNELS = [
  "review-window:analyze",
  "review-window:market",
  "review-window:search",
  "review-window:theme"
] as const;

export const IPC_EVENT_CHANNELS = [
  "ai:stream",
  "app:notification-clicked",
  "market:index-tick",
  "market:seal-tick",
  "review-window:theme-changed"
] as const;


export type RuntimeInfo = {
  versions: {
    electron?: string;
    node?: string;
    chrome?: string;
    undici?: string;
  };
  platform: string;
  arch: string;
};

export type ThsWebBridgeState = {
  open: boolean;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  error: string;
  crashed?: boolean | undefined;
  detectedStockCode?: string | null | undefined;
};

export type QuoteSnapshotPayload = {
  security: Security;
  quote: {
    code?: string;
    name?: string;
    secid?: string;
    industry?: string;
    latest?: number | null;
    price?: number | null;
    preClose?: number | null;
    changePct?: number | null;
    changePercent?: number | null;
    turnover?: number | null;
    amount?: number | null;
    volume?: number | null;
    marketStatus?: string;
    source?: string;
    quoteAt?: string;
    updatedAt?: string;
    quoteAtIsTradeTime?: boolean;
    missingFields?: string[];
    [key: string]: unknown;
  };
  updatedAt: string;
  provider?: string;
  actualProvider?: string;
  [key: string]: unknown;
};

export type ChartCandleRow = {
  date?: string;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  volume?: number | null;
  volumeUnit?: string;
  amount?: number;
  [key: string]: unknown;
};

export type StrategyDefinitionItem = {
  id: string;
  name: string;
  type?: string | undefined;
  family?: string | undefined;
  detail?: string | undefined;
  description?: string | undefined;
  retired?: boolean | undefined;
  [key: string]: unknown;
};

export type StrategyLeaderboardStrategyRow = {
  id: string;
  name: string;
  featured?: boolean | undefined;
  family?: string | undefined;
  detail?: string | undefined;
  rank?: number | undefined;
  horizons: Record<string, {
    sampleCount: number;
    independentSignalDays?: number;
    winRate: number | null;
    winRateInterval95?: [number, number] | null | undefined;
    averageReturn: number | null;
    medianReturn: number | null;
    averageExcessReturn?: number | null;
    edgeVsBaseline: number | null;
    medianEdgeVsBaseline?: number | null;
    /** 按信号日等权的优势（策略当日平均 − 基线当日平均，再对信号日取平均），百分点。 */
    dayWeightedEdge: number | null;
    comparedSignalDays?: number | undefined;
    nextDayUnbuyableRate?: number | null;
    entryGapSkippedRate?: number | null;
  }>;
  halves?: Array<{ label: string; from: string; to: string; sampleCount: number; winRate?: number | null | undefined; averageReturn?: number | null | undefined; dayWeightedEdge: number | null; comparedSignalDays?: number | undefined }>;
  verdict: { level: string; text: string };
};

export type StrategyLeaderboardReport = {
  statusOnly?: boolean | undefined;
  progress?: { active?: boolean; processed?: number; total?: number; startedAt?: string | null; etaSeconds?: number | null } | undefined;
  v?: number;
  generatedAt?: string;
  signalTo?: string;
  /** 本机日线库里最新一根日线的日期；早于 signalTo 说明库落后，结果里会提示。 */
  dataThrough?: string | undefined;
  libraryStale?: boolean | undefined;
  stockCount?: number;
  window?: { from: string; to: string };
  horizons?: number[];
  primaryHorizon?: number;
  minSamples?: number;
  minSignalDays?: number;
  edgeTolerance?: number;
  benchmarkReady?: boolean;
  universe?: { localStocks?: number; readable?: number; replayed?: number; excludedRisk?: number; namesAvailable?: boolean };
  elapsedSeconds?: number;
  method?: string;
  baselineDefinition?: string;
  edgeDefinition?: string;
  caveat?: string;
  baseline?: Record<string, { sampleCount?: number; winRate?: number | null; averageReturn?: number | null; medianReturn?: number | null }>;
  strategies?: StrategyLeaderboardStrategyRow[];
  dataQuality?: Record<string, number>;
};

export type StrategySignalScanResult = Record<string, unknown> & {
  statusOnly?: boolean | undefined;
  dailyBarsCount?: number | undefined;
  estimatedCoverageRatio?: number | undefined;
  progress?: {
    active?: boolean;
    processed?: number;
    total?: number;
    hits?: number;
    fetched?: number;
    startedAt?: string | null;
    etaSeconds?: number | null;
    [key: string]: unknown;
  } | undefined;
  strategies?: Array<Record<string, unknown>>;
  optimizedPortfolio?: {
    selectedStrategies?: Array<Record<string, unknown>>;
    publicationAccepted?: boolean;
    minimumVotes?: number;
    stocks?: Array<Record<string, unknown>>;
    [key: string]: unknown;
  } | null;
};

export type MarketAnomalyCategory = "all" | "surge" | "big-buy" | "big-sell" | "dive" | "limit" | "breakout";

export type MarketAnomalyItem = {
  id: string;
  time: string;
  timeNum: number;
  code: string;
  secid: string;
  name: string;
  typeCode: number;
  typeLabel: string;
  category: Exclude<MarketAnomalyCategory, "all">;
  tone: "up" | "down" | "warn";
  price: number | null;
  changePct: number | null;
  shares: number | null;
  hands: number | null;
  amount: number | null;
  detail: string;
};

export type MarketAnomalyHotStock = {
  code: string;
  secid: string;
  name: string;
  count: number;
  latestTime: string;
  latestLabel: string;
  changePct: number | null;
  totalAmount: number;
};

export type MarketAnomalySnapshot = {
  fetchedAt: string;
  category: MarketAnomalyCategory;
  items: MarketAnomalyItem[];
  counts: {
    total: number;
    marketTotal: number;
    surge: number;
    bigBuy: number;
    bigSell: number;
    dive: number;
    limit: number;
    breakout?: number;
  };
  power?: {
    bullCount: number;
    bearCount: number;
    bigBuyAmount: number;
    bigSellAmount: number;
    netBigAmount: number;
  };
  hotStocks: MarketAnomalyHotStock[];
  source: string;
};

export type StockTapeLevel = { price: number; volume: number | null };
export type StockTapeTick = { seq: number; time: string; price: number; change: number | null; volume: number | null; amount: number | null; side: "buy" | "sell" | "neutral"; big: boolean };
export type StockTapeSnapshot = {
  code: string; name: string; fetchedAt: string; time: string; tradingDate?: string; phase?: string;
  latest: number | null; preClose: number | null; changePct: number | null;
  bids: StockTapeLevel[]; asks: StockTapeLevel[];
  outerVolume: number | null; innerVolume: number | null; commissionRatio: number | null;
  ticks: StockTapeTick[];
  tickSummary: { count: number; buyAmount: number; sellAmount: number; bigBuyAmount: number; bigSellAmount: number; bigBuyCount: number; bigSellCount: number; netBigAmount: number; from: string; to: string };
  bigOrderThreshold: number; source: string;
};
export type StockPeer = { code: string; name: string; secid: string; latest: number | null; changePct: number; amount: number | null; turnover: number | null };
export type StockPeersSnapshot = { sectorCode: string; sectorName: string; fetchedAt: string; members: StockPeer[]; rank: number | null; total: number; up: number; down: number; averageChangePct: number; complete: boolean; source: string };
export type DayBigTrades = { code: string; fetchedAt: string; tradingDate?: string; pages: number; trades: StockTapeTick[]; summary?: StockTapeSnapshot["tickSummary"]; threshold: number; markerThreshold?: number };
export type HotStockItem = { rank: number; code: string; name: string; changePct: number | null; heat: number | null; rankChange: number | null; reason: string; detail: string; concepts: string[]; popularity: string };
export type HotStockList = { period: "hour" | "day"; fetchedAt: string; items: HotStockItem[]; source: string };
export type HotSectorCategory = "industry" | "concept" | "style" | "region" | "index" | "stock";
export type HotSectorSort = "desc" | "speed" | "volumeRatio" | "limitUp" | "inflow" | "amount" | "turnoverRate" | "asc";
export type HotStockMarketFilter = "all" | "sh" | "sz" | "main" | "cyb" | "kcb" | "bj";
export type HotSectorItem = {
  code: string;
  name: string;
  changePct: number | null;
  speed: number | null;
  volumeRatio: number | null;
  turnoverRate: number | null;
  limitUpCount: number | null;
  limitDownCount: number | null;
  latest: number | null;
  change: number | null;
  amount: number | null;
  netInflow: number | null;
  rising: number | null;
  falling: number | null;
  memberCount: number | null;
  subGroup: string;
  tag: string;
  leaderCode: string;
  leaderName: string;
  leaderPrice: number | null;
  leaderChangePct: number | null;
};
export type HotSectorBoardSummary = {
  total: number;
  rising: number;
  falling: number;
  flat: number;
  avgChangePct: number | null;
  topName: string;
  topChangePct: number | null;
  bottomName: string;
  bottomChangePct: number | null;
  netInflowTotal: number | null;
  limitUpTotal: number | null;
  complete: boolean;
};
export type HotSectorBoardSnapshot = {
  category: HotSectorCategory;
  sort: HotSectorSort;
  market?: HotStockMarketFilter;
  excludeSt?: boolean;
  fetchedAt: string;
  source: string;
  items: HotSectorItem[];
  summary: HotSectorBoardSummary;
};
export type MarketBreadthBucket = { id: string; label: string; tone: "up" | "down" | "flat"; count: number };
export type MarketBreadthSnapshot = { date: string; fetchedAt: string; buckets: MarketBreadthBucket[]; up: number; down: number; flat: number; total: number; limitUp: number; limitDown: number; temperature: number | null; mood: string; preOpenPending?: boolean; source: string };
export type MarketFundFlowScope = "industry" | "concept" | "stock";
export type MarketFundFlowTier = { id: string; label: string; inflow: number | null; outflow: number | null; net: number };
export type MarketFundFlowStructure = {
  name: string;
  updateTime: string;
  changePct: number | null;
  totalAmount: number | null;
  mainInflow: number;
  mainOutflow: number;
  mainNet: number;
  mainInflowRatio: number | null;
  tiers: MarketFundFlowTier[];
};
export type MarketFundFlowItem = {
  code: string;
  name: string;
  latest: number | null;
  changePct: number | null;
  inflow: number | null;
  outflow: number | null;
  netInflow: number;
  amount: number | null;
  turnoverRate: number | null;
  memberCount: number | null;
  leaderCode: string;
  leaderName: string;
  leaderChangePct: number | null;
};
export type MarketFundFlowSnapshot = {
  scope: MarketFundFlowScope;
  fetchedAt: string;
  source: string;
  market: MarketFundFlowStructure | null;
  inflows: MarketFundFlowItem[];
  outflows: MarketFundFlowItem[];
};

export type LimitEcologyDragonDeskDetail = { name: string; net: number | null };
export type LimitEcologyDragonEntry = {
  name: string;
  changePct: number | null;
  net: number | null;
  buy: number | null;
  sell: number | null;
  orgNet: number | null;
  hotMoneyNet: number | null;
  reason: string;
  concepts: string[];
  days: number | null;
  orgBuyCount?: number | null;
  orgSellCount?: number | null;
  netRate?: number | null;
  desks?: string[];
  deskDetails?: LimitEcologyDragonDeskDetail[];
};
export type LimitEcologyHotPeriod = NonNullable<NonNullable<FuyaoReview["hotLists"]>["day"]>;
export type LimitEcologyHotRow = NonNullable<LimitEcologyHotPeriod["hot"]>[number];
export type LimitEcologySnapshot = Omit<FuyaoReview, "dragonTiger" | "hotLists"> & {
  hotLists?:
    | FuyaoReview["hotLists"]
    | Record<string, Record<string, LimitEcologyHotRow[]>>
    | null;
  dragonTiger?: (NonNullable<FuyaoReview["dragonTiger"]> & {
    byCode?: Record<string, LimitEcologyDragonEntry>;
  }) | null;
};

export type StockRadarBridge = {
  market?: {
    getBatchQuotes?: ((securities: BatchQuoteRequest[]) => Promise<BatchQuoteResult>) | undefined;
  } | undefined;
};

export type StockApi = SectorExplorerApi & {
  search(query: string): Promise<Security[]>;
  analyze(security: Security | string, options?: { forceRefresh?: boolean }): Promise<AnalysisPayload>;
  getQuote?(security: Security | string): Promise<{
    quote?: QuoteSnapshotPayload["quote"];
    latest?: number | null;
    price?: number | null;
    changePct?: number | null;
    [key: string]: unknown;
  }>;
  getQuoteSnapshot(security: Security | string): Promise<QuoteSnapshotPayload>;
  getDataFederation(security: Security | string): Promise<Record<string, unknown>>;
  getMarketSourceHealth?(): Promise<MarketSourceHealth>;
  resetMarketSourceHealth?(): Promise<{ ok: boolean }>;
  getConvertibleBonds?(options?: { forceRefresh?: boolean; waitForQuotes?: boolean }): Promise<ConvertibleBondSnapshot>;
  getEtfMarket?(options?: { forceRefresh?: boolean }): Promise<EtfMarketSnapshot>;
  getEtfRotation?(config?: Partial<EtfRotationConfig>): Promise<EtfRotationReport>;
  screenFactors?(input?: { strategyId?: string; top?: number }): Promise<FactorScreenResult>;
  getIndexBoard?(options?: { forceRefresh?: boolean; withTrends?: boolean }): Promise<IndexBoardSnapshot>;
  getDayBigTrades?(options: { code: string; forceRefresh?: boolean }): Promise<DayBigTrades>;
  getStockPeers?(options: { code: string; sectorCode: string; sectorName?: string; forceRefresh?: boolean }): Promise<StockPeersSnapshot>;
  getStockTape?(options: { code: string; forceRefresh?: boolean }): Promise<StockTapeSnapshot>;
  getHotSectorBoards?(options?: { category?: HotSectorCategory; sort?: HotSectorSort; market?: HotStockMarketFilter; excludeSt?: boolean; forceRefresh?: boolean }): Promise<HotSectorBoardSnapshot>;
  getHotStocks?(options?: { period?: "hour" | "day"; forceRefresh?: boolean }): Promise<HotStockList>;
  getMarketBreadth?(options?: { forceRefresh?: boolean }): Promise<MarketBreadthSnapshot>;
  getMarketFundFlow?(options?: { scope?: MarketFundFlowScope; forceRefresh?: boolean }): Promise<MarketFundFlowSnapshot>;
  getMarketAnomalies?(options?: { category?: MarketAnomalyCategory; limit?: number; forceRefresh?: boolean }): Promise<MarketAnomalySnapshot>;
  alertRules?(input?: AlertRulesRequest): Promise<AlertRulesState>;
  /** 代码 → 同花顺行业；查不到的代码不出现在结果里。 */
  getStockIndustries?(codes: string[]): Promise<Record<string, string>>;
  subscribeIndexStream?(options?: { active?: boolean }): Promise<IndexStreamStatus>;
  subscribeLimitSeals?(input: { owner: string; codes?: string[]; active?: boolean; withHistory?: boolean }): Promise<{ active: boolean; items: LimitSealRecord[] }>;
  onLimitSealTick?(listener: (tick: LimitSealTick) => void): () => void;
  onIndexTick?(listener: (tick: IndexTick) => void): () => void;
  /** 策略实测榜（回测中心）：全市场日线按批回放后的排行榜；statusOnly 只取进度。 */
  getStrategyLeaderboard?(options?: { refresh?: boolean; statusOnly?: boolean; cachedOnly?: boolean }): Promise<StrategyLeaderboardReport>;
  getBatchQuotes?(securities: BatchQuoteRequest[]): Promise<BatchQuoteResult>;
  getLimitEcology?(options?: { forceRefresh?: boolean }): Promise<LimitEcologySnapshot>;
  ai?: {
    status(): Promise<{ configured: boolean; model: string; profile?: string; rankModels?: string[]; framework?: string }>;
    rank(input: AiSelectionInput): Promise<AiRanking>;
    summary(input: AiSelectionInput): Promise<AiSummary>;
    cached(input: AiSelectionInput): Promise<{ rank: AiRanking | null; summary: AiSummary | null }>;
    draftStrategy(input: { text: string; patterns: { id: string; name: string; detail?: string | undefined }[] }): Promise<{
      strategy: CustomStrategy | Record<string, unknown> | null;
      notes: string;
      model: string;
      needsClarification?: boolean;
      clarification?: string;
      unsupportedTerms?: string[];
      alternatives?: { label: string; prompt: string }[];
    }>;
    parseNote?(input: { text: string; now: string; tradingDays: string[] }): Promise<{
      text: string;
      when: string | null;
      repeat: "none" | "tradingDays" | "daily" | "weekly";
      code: string | null;
      condition: { field: "latest" | "changePct"; op: "lte" | "gte"; value: number } | null;
      note: string;
      /** 这件事是否只在盘中才有意义（做T、盯盘等）；模型没给时为 undefined，界面按关键词判断。 */
      sessionOnly?: boolean;
      model: string;
    }>;
    test(input: { id?: string | null; baseUrl: string; model: string; apiKey?: string }): Promise<{ ok: boolean; latency: number; model: string }>;
    profiles(): Promise<AiProfileList>;
    saveProfile(input: { id?: string | null; name: string; baseUrl: string; model: string; apiKey?: string; activate?: boolean }): Promise<AiProfileList & { saved: AiProfile }>;
    deleteProfile(id: string): Promise<AiProfileList>;
    activateProfile(id: string): Promise<AiProfileList>;
    setRankModels(ids: string[]): Promise<AiProfileList>;
    history(): Promise<{ asOfDate: string; rankModels: string[]; customModels?: string[] | undefined; hasSummary: boolean; savedAt: string }[]>;
    historyDay(asOfDate: string): Promise<{ asOfDate: string; rank: AiRanking | null; custom?: AiRanking | null | undefined; summary: AiSummary | null }>;
    review?(input: { security: { code: string; name: string }; force?: boolean; context?: string[] }): Promise<AiRanking>;
    cachedReview?(code: string): Promise<AiRanking | null>;
    customList?(): Promise<AiCustomStock[]>;
    saveCustomList?(items: AiCustomStock[]): Promise<AiCustomStock[]>;
    mutateCustomList?(input: AiCustomListMutation): Promise<AiCustomListMutationResult>;
    rankCustom?(input?: { force?: boolean; codes?: string[] | undefined }): Promise<AiRanking & { failed?: string[] | undefined }>;
    cachedCustom?(): Promise<AiRanking | null>;
    frameworks?(): Promise<AiFrameworkCatalog>;
    saveFramework?(input: { active?: AiFrameworkInfo["id"]; custom?: AiCustomFramework }): Promise<AiFrameworkCatalog>;
    marketReview?(input?: { force?: boolean }): Promise<AiMarketReview>;
    lookback?(input?: { force?: boolean }): Promise<AiLookback>;
    cachedMarketReview?(asOfDate: string): Promise<{ review: AiMarketReview | null; lookback: AiLookback | null; previousDate: string }>;
    interpret?(input: { kind: AiInterpretKind; data: unknown; asOfDate?: string; force?: boolean }): Promise<AiInterpretation>;
    cachedInterpret?(input: { kind: AiInterpretKind; asOfDate?: string }): Promise<AiInterpretation | null>;
    outcomesLeaderboard?(input?: { days?: number }): Promise<AiOutcomesLeaderboard>;
    onStream?(listener: (event: AiStreamEvent) => void): () => void;
    agent?: {
      feeds?(input?: { op?: "list" | "save" | "remove" | "test"; id?: string; name?: string; url?: string; enabled?: boolean }): Promise<{ feeds: Array<{ id: string; name: string; url: string; enabled: boolean }>; maxFeeds: number; test?: { count: number; sample: string[] } }>;
      signals?(input?: { status?: string; code?: string; evaluate?: boolean }): Promise<DecisionSignalList>;
      updateSignal?(input: { id: string; status?: "closed" | "invalidated"; feedback?: "useful" | "not_useful" | null; remove?: boolean }): Promise<DecisionSignalList>;
      state(): Promise<AgentState>;
      conversation(id: string): Promise<AgentConversation | null>;
      start(input: {
        message: string;
        conversationId?: string | undefined;
        focus?: AgentFocus | null | undefined;
        title?: string | undefined;
        skillIds?: string[] | undefined;
        analysisMode?: AgentAnalysisMode | undefined;
        userContext?: Record<string, unknown> | undefined;
        allowPersonalContext?: boolean | undefined;
      }): Promise<{ runId: string; conversationId: string }>;
      poll(runId: string): Promise<AgentRun>;
      cancel(runId: string): Promise<AgentRun | null>;
      remove(id: string): Promise<AgentState>;
      settings(input: { memory?: string; profileId?: string; skillIds?: string[]; analysisMode?: AgentAnalysisMode }): Promise<AgentState>;
      saveSkill?(input: { id?: string | undefined; name: string; method: string; tools: string[] }): Promise<AgentState>;
      removeSkill?(id: string): Promise<AgentState>;
      syncWorkspace?(input: { tItems?: unknown[]; plans?: unknown[]; paperPositions?: unknown[]; notes?: unknown[] }): Promise<{ ok: boolean; updatedAt: string }>;
    };
  };
  thsWeb?: {
    show(options: { bounds: { x: number; y: number; width: number; height: number }; page?: "hsgt" | "login" }): Promise<ThsWebBridgeState>;
    setBounds(options: { bounds: { x: number; y: number; width: number; height: number } }): Promise<ThsWebBridgeState>;
    hide(): Promise<ThsWebBridgeState>;
    command(options: { action: "home" | "login" | "reload" | "back" | "external" | "logout" }): Promise<ThsWebBridgeState>;
    state(): Promise<ThsWebBridgeState>;
  };
  getChart(
    security: Security | string,
    interval: string,
    options?: { range?: string; limit?: number; adjustment?: string; forceRefresh?: boolean; requestId?: string; timeoutMs?: number }
  ): Promise<{
    rows: ChartCandleRow[];
    interval: string;
    range: string;
    visibleLimit: number;
    source: string;
    sourceClass: string;
    dataSource: string;
    adjustment: string;
    updatedAt: string;
    availableFrom: string;
    availableTo: string;
    isPartial: boolean;
    note: string;
    preClose?: number | null;
    unitsPerLot?: number;
    volumeUnit?: string;
    [key: string]: unknown;
  }>;
  discoverLimitUps(options?: { forceRefresh?: boolean }): Promise<{
    rows: Array<Record<string, unknown>>;
    meta: { dataDate: string; fetchedAt: string; providers: string[]; [key: string]: unknown };
  }>;
  getLimitUpPoolSnapshot(options?: { forceRefresh?: boolean }): Promise<{
    rows: Array<Record<string, unknown>>;
    meta: { dataDate: string; fetchedAt: string; providers: string[]; [key: string]: unknown };
  }>;
  getPreviousLimitUpFailedBoardSnapshot(options?: { forceRefresh?: boolean; refreshDate?: string }): Promise<PreviousLimitUpFailedBoardSnapshot>;
  discoverRecentLimitUps(days?: number, options?: { forceRefresh?: boolean }): Promise<WatchItem[]>;
  getLimitUpSectorBoard(options?: { forceRefresh?: boolean }): Promise<Array<Record<string, unknown> & { name: string }>>;
  getSectorStrengthBoard?(options?: { forceRefresh?: boolean }): Promise<SectorStrengthBoard>;
  getSectorLimitUpCount?(
    input: { boardType: "industry" | "concept"; name: string; code?: string; indexCode?: string; conceptCid?: string; memberCount?: number | null },
    options?: { forceRefresh?: boolean }
  ): Promise<SectorLimitCount>;
  searchSectors(query: string): Promise<Array<Record<string, unknown> & { name: string }>>;
  getConceptChain(query: string | Record<string, unknown> | null): Promise<Record<string, unknown>>;
  analyzeSector(sector: string | Record<string, unknown>): Promise<Record<string, unknown> & {
    name?: string | undefined;
    constituents?: Array<Record<string, unknown>> | undefined;
    limitCount?: SectorLimitCount | null | undefined;
  }>;
  getProfessionalReview(options?: { refresh?: boolean }): Promise<Record<string, unknown>>;
  getExternalFactorArchive?(): Promise<ExternalFactorArchiveSummary>;
  openProfessionalReviewWindow?(): Promise<{ ok: boolean }>;
  getReviewTheme?(): Promise<{ theme: string }>;
  onThemeChange?(handler: (theme: string) => void): () => void;
  getNewsFeed(input: Record<string, unknown>): Promise<Record<string, unknown>>;
  refreshNewsFeed(input: Record<string, unknown>): Promise<Record<string, unknown>>;
  analyzeNewsImpact?(input: Record<string, unknown>): Promise<NewsAiImpact>;
  getStrategyDefinitions(): Promise<StrategyDefinitionItem[] | { strategies?: StrategyDefinitionItem[]; definitions?: StrategyDefinitionItem[] }>;
  listCustomStrategies?(): Promise<CustomStrategy[]>;
  saveCustomStrategy?(strategy: CustomStrategy): Promise<{ strategy: CustomStrategy; strategies: CustomStrategy[] }>;
  deleteCustomStrategy?(id: string): Promise<{ strategies: CustomStrategy[] }>;
  importSettingsStrategy?(): Promise<{ strategy: CustomStrategy; strategies: CustomStrategy[] }>;
  cancelServiceJob(requestId: string): Promise<boolean>;
  runPortfolioBacktest(options: {
    requestId?: string;
    securities: Security[];
    universe: string[];
    strategyIds: string[];
    minimumVotes: number;
    strategyContext: {
      source: string;
      strategyEngine: string;
      strategyId: string;
      strategyName: string;
      strategyVersion?: string;
      strategyIds: string[];
      minimumVotes: number;
    };
    universeSource?: "strategy_current_matches" | "manual";
    startingCapital: number;
    maxPositions: number;
    lookbackBars: number;
    commissionBps: number;
    slippageBps: number;
    benchmark: string;
    accountMode: "shared_cash";
    lotSize: number;
  }): Promise<PortfolioBacktestResult>;
  runBacktest(
    security: Security | string,
    options?: {
      requestId?: string;
      startDate?: string;
      customEntryPrice?: number | null;
      lookbackBars?: number;
      benchmarks?: number;
      benchmark?: "all" | "szzs" | "hs300";
      minSamples?: number;
      minProjectedNetEdgePercent?: number;
      minExpectancyPoints?: number;
      commissionBps?: number;
      slippageBps?: number;
      signalStrategyIds?: string[];
      strategyContext?: {
        source?: "single_strategy" | "optimized_portfolio";
        strategyEngine?: "verified-signal-v2";
        strategyId: string;
        strategyName: string;
        strategyVersion?: string;
        strategyIds: string[];
        minimumVotes: number;
      };
      settings?: Partial<Settings>;
    }
  ): Promise<Record<string, unknown>>;
  scanStrategySignals(options?: {
    requestId?: string;
    strategyIds?: string[];
    lookbackDays?: number;
    historyBars?: number;
    maxUniverse?: number;
    maxStocksPerStrategy?: number;
    minSamples?: number;
    minOutOfSampleSamples?: number;
    minIndependentSignalDays?: number;
    minWalkForwardFoldSamples?: number;
    walkForwardFolds?: number;
    refresh?: boolean;
    statusOnly?: boolean;
    cachedOnly?: boolean;
  }): Promise<StrategySignalScanResult>;
  startTrendScan(options?: TrendScanRequest): Promise<TrendScanStatus>;
  evaluateTrendResearch(options: {
    requestId?: string;
    dataset: Record<string, unknown>;
    from: string;
    to: string;
    splitDate: string;
    advancedStrategyId?: TrendStrategyId;
    advancedConfig?: Record<string, number>;
    execution?: Record<string, unknown>;
    account?: Record<string, unknown>;
  }): Promise<{
    schemaVersion: number;
    scope: string;
    range: { from: string; to: string; splitDate: string; developmentTo: string | null };
    qualification: { status: string; returnSuperiorityVerified: boolean; limitations: string[] };
    baseline: Record<string, unknown>;
    advanced: Record<string, unknown>;
    comparison: Record<string, unknown>;
    provenance: Record<string, unknown>;
    methodology: Record<string, unknown>;
    execution: Record<string, unknown>;
    dataErrors: unknown[];
    performance: Record<string, unknown>;
    [key: string]: unknown;
  }>;
  checkTrendExecution(options: { security: Security; signalDate: string }): Promise<TrendExecutionCheck>;
  getTrendScan(): Promise<TrendScanStatus>;
  getTrendScan(cursor: TrendScanCursor): Promise<TrendScanSnapshot>;
  cancelTrendScan(): Promise<TrendScanStatus>;
  getWatchlist(): Promise<WatchItem[]>;
  saveWatchlist(items: WatchItem[]): Promise<WatchItem[]>;
  getHoldings(): Promise<HoldingItem[]>;
  getCorruptedOnLoad?(): Promise<string[]>;
  reportRendererError?(payload: {
    source: string;
    message: string;
    stack?: string | undefined;
    componentStack?: string | undefined;
  }): Promise<{ ok: boolean }>;
  saveHoldings(items: HoldingItem[]): Promise<HoldingItem[]>;
  getSettings(): Promise<Settings>;
  saveSettings(settings: Settings): Promise<Settings>;
  testProvider(settings: Settings): Promise<{ ok: boolean; provider?: string; latency?: number; message?: string; error?: string; [key: string]: unknown }>;
  setTheme(theme: Settings["theme"]): Promise<void>;
  setZoomFactor?(factor: number): Promise<{ factor: number }>;
  controlWindow(action: "minimize" | "toggle-maximize" | "close"): Promise<{ ok: boolean; maximized: boolean }>;
  notify?(message: {
    title: string;
    body?: string;
    code?: string;
    name?: string;
    secid?: string;
    targetView?: string;
  }): Promise<{ shown: boolean }>;
  onNotificationClick?(listener: (payload: { code?: string; name?: string; secid?: string; targetView?: string }) => void): () => void;
  kvGet?(key: string): Promise<string | null>;
  kvSet?(key: string, value: string): Promise<boolean>;
  cleanupStorageCache?(input: { target: "web-cache" | "stale-bars" | "daily-bars" | "legacy-profile" }): Promise<{
    ok: boolean;
    message: string;
    summary?: { userDataBytes: number; dailyBarsBytes: number; dailyBarsCount: number; webCacheBytes: number };
  }>;
  getMasterPasswordStatus?(): Promise<{ enabled: boolean; locked: boolean }>;
  setMasterPassword?(input: { newPassword: string; currentPassword?: string }): Promise<{ enabled: boolean; locked: boolean }>;
  unlockMasterPassword?(input: { password: string } | string): Promise<{ enabled: boolean; locked: boolean }>;
  clearMasterPassword?(input: { currentPassword: string } | string): Promise<{ enabled: boolean; locked: boolean }>;
  syncNoteIntervals?(input: {
    items: Array<{ id: string; text: string; at: number; intervalMinutes: number; sessionOnly?: boolean }>;
    systemNotify: boolean;
  }): Promise<Array<{ id: string; at: number; lastFiredAt: number | null; nextAt: number; skipped?: boolean }>>;
  notesWatch?(input: {
    items: Array<{ id: string; code: string; name: string; secid: string; text: string; condition: { field: "latest" | "changePct"; op: "lte" | "gte"; value: number } }>;
    systemNotify: boolean;
  }): Promise<{ hits: Array<{ id: string; at: string; detail: string }>; watching: number; session: boolean; error?: string }>;
  backup?: BackupApi;
  openExternal(url: string): Promise<void>;
  getPlatform(): "win32" | "darwin" | "linux" | string;
  getVersion(): Promise<string>;
  getRuntimeInfo?(): RuntimeInfo;
};

