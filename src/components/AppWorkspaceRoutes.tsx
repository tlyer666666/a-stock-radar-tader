import { lazy, memo, Suspense, useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import type { SelectionHubTab } from "../features/strategy-selection/SelectionHubHeader";
import { openDecisionTab } from "../features/decision/decisionTabs";
import { LoadingState } from "./terminal/TerminalPrimitives";
import { WorkspaceErrorBoundary } from "./AppErrorBoundary";
import type { FailedBoardCache, FailedBoardViewState } from "../features/dashboard/PreviousLimitUpFailedBoards";
import { resolveInformationCenterRoute, type InformationTab } from "../features/information/informationModel";
import { sectorsForAi, type LimitPoolMeta, type LimitPoolRowRecord, type SectorStrengthExtra } from "../features/market/useMarketWorkspaceFeed";
import type { AnalysisPayload } from "../features/market/analysisTypes";
import type { BacktestHistoryRecord, BacktestViewProps } from "../features/backtest/backtestTypes";
import type { NotesApi } from "../features/notes/useNotes";
import type { NoteCondition } from "../features/notes/notesModel";
import type { TAssistantApi } from "../features/t-assistant/useTAssistant";
import type useStockMonitors from "../useStockMonitors";
import type { StockMonitorConfig } from "../stockMonitorRules";
import type { CopilotAlertItem, resolveMarketSessionPhase } from "../copilotBriefing";
import type { WorkspaceView as View } from "../workspaceView";
import type { PaperClosedPosition } from "../domain/paperSimulationTypes";
import type { ExecutionDecisionLog, PaperSimulationState } from "../features/paper-simulation/paperSimulationTypes";
import { inferSecid, inferSecurityMeta } from "../domain/securityIdentifiers";
import { detectT0 } from "../domain/etfTradingRule";
import { shanghaiDateTag } from "../dateUtils";
import { clampHoldingCostPrice } from "../features/collections/holdingsCore";
import type { useWorkspaceCollections } from "../features/collections/useWorkspaceCollections";
import type { usePaperTrading } from "../features/paper-simulation/usePaperTrading";

const SelectionHubHeader = lazy(() => import("../features/strategy-selection/SelectionHubHeader"));
const BacktestCenterHeader = lazy(() => import("../features/backtest/BacktestCenterHeader"));

const MultiStockCompareView = lazy(() => import("../features/market/MultiStockCompareView"));
// 两个常驻（hidden keep-alive）的大视图用 memo：根组件每次行情轮询更新时，props 未变就不重渲染。
const PortfolioBacktestView = lazy(() => import("../features/backtest/PortfolioBacktestView").then((module) => ({ default: memo(module.default) })));
const StrategyLeaderboardView = lazy(() => import("../features/backtest/StrategyLeaderboardView").then((module) => ({ default: memo(module.default) })));
const BacktestView = lazy(() =>
  import("../features/backtest/BacktestView").then((module) => ({ default: module.BacktestView }))
);
const ProfessionalReview = lazy(() => import("../ProfessionalReview").then((module) => ({ default: memo(module.default) })));

function KeepAliveProfessionalReview({
  active,
  openAnalysis,
  addNoteToT,
  onSaveMonitor,
  openBacktest,
  navigateTo,
  holdings
}: {
  active: boolean;
  openAnalysis: AppWorkspaceRoutesProps["openAnalysis"];
  addNoteToT: AppWorkspaceRoutesProps["addNoteToT"];
  onSaveMonitor?: AppWorkspaceRoutesProps["onSaveMonitor"];
  openBacktest: AppWorkspaceRoutesProps["openBacktest"];
  navigateTo: AppWorkspaceRoutesProps["navigateTo"];
  holdings: HoldingItem[];
}) {
  const handlersRef = useRef({ openAnalysis, openBacktest, navigateTo, onSaveMonitor });
  handlersRef.current = { openAnalysis, openBacktest, navigateTo, onSaveMonitor };
  const handleOpenStock = useCallback(
    (stock: Security) => handlersRef.current.openAnalysis(stock, { view: "review", label: "返回专业复盘" }),
    []
  );
  const handleOpenBacktest = useCallback(
    (stock?: Security) => handlersRef.current.openBacktest(stock),
    []
  );
  const handleNavigate = useCallback(
    (next: string) => (next === "backtest" ? handlersRef.current.openBacktest() : handlersRef.current.navigateTo(next as View)),
    []
  );
  const hasOnSaveMonitor = Boolean(onSaveMonitor);
  const handleSaveMonitor = useCallback(
    (config: StockMonitorConfig, security: Security) => handlersRef.current.onSaveMonitor?.(config, security),
    []
  );
  const frozenPropsRef = useRef({ holdings, addNoteToT, hasOnSaveMonitor });
  if (active) {
    frozenPropsRef.current = { holdings, addNoteToT, hasOnSaveMonitor };
  }
  return (
    <ProfessionalReview
      active={active}
      onOpenStock={handleOpenStock}
      onAddToT={frozenPropsRef.current.addNoteToT}
      onSaveMonitor={frozenPropsRef.current.hasOnSaveMonitor ? handleSaveMonitor : undefined}
      onOpenBacktest={handleOpenBacktest}
      onNavigate={handleNavigate}
      holdings={frozenPropsRef.current.holdings}
    />
  );
}

function LazyMountSectorExplorer({
  open,
  onReturnHome,
  onOpenStock
}: {
  open: boolean;
  onReturnHome: () => void;
  onOpenStock: (stock: Security) => void;
}) {
  const [everOpened, setEverOpened] = useState(open);
  useEffect(() => {
    if (open) setEverOpened(true);
  }, [open]);
  if (!everOpened) return null;
  return (
    <div hidden={!open}>
      <WorkspaceErrorBoundary label="板块目录" onReturnHome={onReturnHome}>
        <Suspense fallback={<LoadingState />}>
          <SectorExplorerPanel active={open} onOpenStock={onOpenStock} />
        </Suspense>
      </WorkspaceErrorBoundary>
    </div>
  );
}

function KeepAlivePortfolioBacktest({
  active,
  initialStrategyContext,
  initialSecurities,
  onBack,
  backLabel,
  onOpenSingle,
  onOpenSecurity
}: {
  active: boolean;
  initialStrategyContext: NonNullable<BacktestViewProps["draft"]["strategyContext"]> | null;
  initialSecurities: Security[];
  onBack: () => void;
  backLabel: string;
  onOpenSingle: () => void;
  onOpenSecurity: (security: Security) => void;
}) {
  const frozenPropsRef = useRef({ backLabel, initialStrategyContext, initialSecurities });
  if (active) {
    frozenPropsRef.current = { backLabel, initialStrategyContext, initialSecurities };
  }
  return (
    <PortfolioBacktestView
      active={active}
      initialStrategyContext={frozenPropsRef.current.initialStrategyContext}
      initialSecurities={frozenPropsRef.current.initialSecurities}
      onBack={onBack}
      backLabel={frozenPropsRef.current.backLabel}
      onOpenSingle={onOpenSingle}
      onOpenSecurity={onOpenSecurity}
    />
  );
}
const StrategySignalsView = lazy(() => import("../features/strategy-selection/StrategySignalsView").then(module => ({ default: memo(module.default) })));
const SectorExplorerPanel = lazy(() => import("../SectorExplorerPanel"));
const LazyNewsView = lazy(() => import("../features/information/NewsView").then(module => ({ default: module.NewsView })));
const SettingsView = lazy(() => import("../features/settings/SettingsView").then(module => ({ default: module.SettingsView })));
const Dashboard = lazy(() => import("../features/market/MarketWorkspace").then(module => ({ default: memo(module.Dashboard) })));
const SectorView = lazy(() => import("../features/sectors/SectorView").then(module => ({ default: module.SectorView })));
const ConvertibleBondView = lazy(() => import("../features/bonds/ConvertibleBondView"));
const EtfView = lazy(() => import("../features/etf/EtfView"));
const HsgtWebView = lazy(() => import("../features/hsgt/HsgtWebView"));
const AiPicksView = lazy(() => import("../features/ai-picks/AiPicksView"));
const AiAgentView = lazy(() => import("../features/ai-agent/AiAgentView"));
const TAssistantView = lazy(() => import("../features/t-assistant/TAssistantView"));
const NotesView = lazy(() => import("../features/notes/NotesView"));
const DecisionCenterView = lazy(() => import("../features/decision/DecisionCenterView"));
const FactorScreenPanel = lazy(() => import("../features/strategy-selection/FactorScreenPanel"));
const TodayCockpitView = lazy(() => import("../features/cockpit/TodayCockpitView").then(module => ({ default: memo(module.default) })));
const LazyFavoritesView = lazy(() => import("../features/collections/FavoritesView").then(module => ({ default: memo(module.FavoritesView) })));
const LazyHoldingsView = lazy(() => import("../features/collections/CollectionViews").then(module => ({ default: memo(module.HoldingsView) })));
const LazyWatchlistView = lazy(() => import("../features/collections/WatchlistView").then(module => ({ default: memo(module.WatchlistView) })));
const PreviousLimitUpFailedBoards = lazy(() => import("../features/dashboard/PreviousLimitUpFailedBoards"));
const AiInterpretPanel = lazy(() => import("../features/ai-review/AiInterpretPanel").then(module => ({ default: module.AiInterpretPanel })));
const EMPTY_SECTOR_ROWS: Array<Record<string, unknown>> = [];

export type StableRouteHandlers = {
  onReturnToSignals: () => void;
  onCockpitOpenStock: (stock: Security, label?: string, queue?: Security[]) => void;
  onCockpitNavigate: (next: View) => void;
  onDashboardToggleWatch: () => void;
  onToggleFavoriteSecurity: (stock: Security) => void;
  onNavigateView: (next: View) => void;
  onDashboardPrevStock: () => void;
  onDashboardNextStock: () => void;
  onDashboardOpen: (security: Security, queue?: Security[]) => void;
  onAddFavorite: (stock: Security) => void;
  isFavoriteCode: (code: string) => boolean;
  onDashboardRetry: () => void;
  onFavoritesOpen: (item: WatchItem) => void;
  onClosePaperManual: (code: string) => void;
  onHoldingsOpenPaper: (security: Security) => void;
  onHoldingsOpen: (item: HoldingItem) => void;
  onWatchlistOpen: (item: WatchItem) => void;
  onBatchAddFavorites: (securities: Security[]) => void;
  onSignalsOpen: (stock: Security, queue?: Security[]) => void;
  onOpenAiPicks: () => void;
  onOpenAiSettings: () => void;
};

export type PaperMetricsSnapshot = {
  equity: number;
  cash: number;
  openValue: number;
  openPnl: number;
  openPnlPercent: number;
  cumulativeRealizedPnl: number;
  closedCount: number;
  winCount: number;
};

export type AnalysisOrigin = {
  view: View;
  label: string;
  node?: string;
  dashboardMode?: "pool" | "analysis";
  informationTab?: InformationTab;
};

type AppWorkspaceRoutesProps = {
  view: View;
  setView: (next: View) => void;
  researchView: boolean;
  dashboardMode: "pool" | "analysis";
  informationTab: InformationTab;
  setInformationTab: (next: InformationTab) => void;
  watchlistNode: string;
  setWatchlistNode: (next: string) => void;
  analysisOrigin: AnalysisOrigin | null;
  observationReturnLabel: (node: string) => string;
  originForView: (sourceView?: View) => AnalysisOrigin;
  navigateTo: (next: View) => void;
  openAnalysis: (security: Security | string, origin?: AnalysisOrigin | null, queue?: Security[]) => void;
  analysisQueue?: Security[] | undefined;
  returnFromAnalysis: () => void;
  loadSecurity: (security: Security | string, silent?: boolean, forceRefresh?: boolean) => Promise<void>;
  latestAnalysis: MutableRefObject<AnalysisPayload | null>;
  analysisRequestId: MutableRefObject<number>;
  payload: AnalysisPayload | null;
  analysisTarget: Security | string | null;
  loading: boolean;
  error: string;
  live: boolean;
  privacyMask: boolean;
  defaultCockpit: boolean;
  toggleDefaultCockpit: (enabled: boolean) => void;
  settings: Settings;
  settingsLoadState: "loading" | "ready" | "failed";
  persistSettings: (patch: Partial<Settings>) => Promise<Settings>;
  watchlist: WatchItem[];
  holdings: HoldingItem[];
  favoriteItems: WatchItem[];
  favoriteCodes: Set<string>;
  observationItems: WatchItem[];
  isFavorite: boolean;
  toggleFavorite: (stock?: Security | WatchItem) => Promise<void>;
  removeObservation: ReturnType<typeof useWorkspaceCollections>["removeObservation"];
  saveHoldings: ReturnType<typeof useWorkspaceCollections>["saveHoldings"];
  addFavoriteSecurity: (security: Security) => Promise<void>;
  addFavoriteSecurities?: ((securities: Security[]) => Promise<void>) | undefined;
  onOpenMonitor?: ((security: Security) => void) | undefined;
  onSaveMonitor?: ((config: StockMonitorConfig, security: Security) => boolean | Promise<boolean> | void) | undefined;
  onBatchCompare?: ((securities: Security[]) => void) | undefined;
  onAddToCompare?: ((security: Security, openNow?: boolean) => void) | undefined;
  compareCodes?: ReadonlySet<string> | undefined;
  handleQuickHoldingTrade: ReturnType<typeof useWorkspaceCollections>["handleQuickHoldingTrade"];
  showToast: (message: string) => void;
  notes: NotesApi;
  tAssistant: TAssistantApi;
  stockMonitors: ReturnType<typeof useStockMonitors>;
  copilotPhase: ReturnType<typeof resolveMarketSessionPhase>;
  copilotAlerts: CopilotAlertItem[];
  newsLiveQuotes: Record<string, { code: string; name?: string | undefined; changePct: number; price?: number | undefined }>;
  addNoteToT: (security: Security) => void;
  addNoteToMonitor: (security: Security, condition?: NoteCondition | null) => Promise<void>;
  discover: () => Promise<void>;
  discovering: boolean;
  limitUps: LimitPoolRowRecord[];
  limitPoolMeta: LimitPoolMeta;
  failedBoardCache: MutableRefObject<FailedBoardCache | null>;
  failedBoardViewState: MutableRefObject<FailedBoardViewState | undefined>;
  rememberFailedBoardCache: (value: FailedBoardCache) => void;
  rememberFailedBoardViewState: (value: FailedBoardViewState) => void;
  sectorBoard: Array<Record<string, unknown>>;
  sectorExtra: SectorStrengthExtra | null;
  sectorBoardLoading: boolean;
  sectorBoardError: string;
  sectorLegacyOpen: boolean;
  setSectorLegacyOpen: React.Dispatch<React.SetStateAction<boolean>>;
  loadSectorBoard: (forceRefresh?: boolean) => Promise<boolean>;
  compareCandidates: Security[];
  reviewMounted: boolean;
  portfolioActive: boolean;
  portfolioMounted: boolean;
  portfolioInitialSecurities: Security[];
  portfolioBack: () => void;
  portfolioOpenSingle: () => void;
  portfolioOpenSecurity: (security: Security) => void;
  openBacktest: (security?: Security | null) => void;
  backtestCenterMode: "single" | "portfolio" | "leaderboard";
  setBacktestCenterMode: React.Dispatch<React.SetStateAction<"single" | "portfolio" | "leaderboard">>;
  openLeaderboard: () => void;
  backtestDraft: BacktestViewProps["draft"];
  setBacktestDraft: React.Dispatch<React.SetStateAction<BacktestViewProps["draft"]>>;
  backtestLoading: boolean;
  backtestError: string;
  backtestResult: BacktestViewProps["result"];
  backtestRunRecord: BacktestHistoryRecord | null;
  backtestHistory: BacktestViewProps["history"];
  backtestProfileComparisons: BacktestViewProps["profileComparisons"];
  backtestEntryContext: BacktestViewProps["entryContext"];
  invalidateBacktests: () => void;
  runBacktest: BacktestViewProps["onRun"];
  runBacktestProfileComparisons: BacktestViewProps["onRunProfileComparisons"];
  applyBacktestProfileWithGovernance: (
    record: BacktestViewProps["history"][number],
    source: ExecutionDecisionLog["source"],
    label: string
  ) => Promise<void>;
  loadBacktestRecord: BacktestViewProps["onLoadHistory"];
  exportBacktestPayload: BacktestViewProps["onExportHistory"];
  exportCurrentBacktest: BacktestViewProps["onExportCurrent"];
  applyCurrentBacktestToPaper: BacktestViewProps["onApplyCurrent"];
  applyHistoryToSettings: BacktestViewProps["onApplyHistory"];
  clearBacktestHistory: BacktestViewProps["onClearHistory"];
  updateBacktestTargetContext: BacktestViewProps["onTargetChange"];
  executionDecisionLog: ExecutionDecisionLog[];
  clearExecutionDecisionLog: () => void;
  paperSummary: ReturnType<typeof usePaperTrading>["paperSummary"];
  paperExecutionReadiness: ReturnType<typeof import("../features/paper-simulation/paperSimulationEngine").evaluatePaperExecutionReadiness>;
  paperCurrentPositions: PaperSimulationState["openPositions"];
  canPaperTrade: boolean;
  latestExecutionDecision: ExecutionDecisionLog | null;
  executePaperTrade: () => void;
  closePaperTradeForCurrent: (reason?: PaperClosedPosition["closeReason"]) => void;
  closePaperTradeForCode: (code: string, reason?: PaperClosedPosition["closeReason"]) => void;
  closeAllPaperTrades: (reason?: PaperClosedPosition["closeReason"]) => void;
  confirmPaperSettlementForCode?: ((code: string) => void) | undefined;
  refreshPaperPositions?: (() => Promise<void> | void) | undefined;
  settingsCategory?: string | undefined;
  settingsRequestSeq?: number | undefined;
  sourceHealth?: MarketSourceHealth | null | undefined;
  openSettings?: ((category?: string) => void) | undefined;
  stableRouteHandlers?: StableRouteHandlers | undefined;
  paperMetrics?: PaperMetricsSnapshot | undefined;
  limitUpQueue?: Security[] | undefined;
  watchlistQuotes?: Record<string, { latest: number | undefined; changePct: number }> | undefined;
  seqPosition?: { index: number; total: number; prevName?: string | undefined; nextName?: string | undefined } | undefined;
};

export function renderAppWorkspaceRoutes(props: AppWorkspaceRoutesProps) {
  const {
    view,
    setView,
    researchView,
    dashboardMode,
    informationTab,
    setInformationTab,
    watchlistNode,
    setWatchlistNode,
    analysisOrigin,
    observationReturnLabel,
    originForView,
    navigateTo,
    openAnalysis,
    analysisQueue,
    returnFromAnalysis,
    loadSecurity,
    latestAnalysis,
    analysisRequestId,
    payload,
    analysisTarget,
    loading,
    error,
    live,
    privacyMask,
    defaultCockpit,
    toggleDefaultCockpit,
    settings,
    settingsLoadState,
    persistSettings,
    watchlist,
    holdings,
    favoriteItems,
    favoriteCodes,
    observationItems,
    isFavorite,
    toggleFavorite,
    removeObservation,
    saveHoldings,
    addFavoriteSecurity,
    addFavoriteSecurities,
    onOpenMonitor,
    onSaveMonitor,
    onBatchCompare,
    onAddToCompare,
    compareCodes,
    handleQuickHoldingTrade,
    showToast,
    notes,
    tAssistant,
    stockMonitors,
    copilotPhase,
    copilotAlerts,
    newsLiveQuotes,
    addNoteToT,
    addNoteToMonitor,
    discover,
    discovering,
    limitUps,
    limitPoolMeta,
    failedBoardCache,
    failedBoardViewState,
    rememberFailedBoardCache,
    rememberFailedBoardViewState,
    sectorBoard,
    sectorExtra,
    sectorBoardLoading,
    sectorBoardError,
    sectorLegacyOpen,
    setSectorLegacyOpen,
    loadSectorBoard,
    compareCandidates,
    reviewMounted,
    portfolioActive,
    portfolioMounted,
    portfolioInitialSecurities,
    portfolioBack,
    portfolioOpenSingle,
    portfolioOpenSecurity,
    openBacktest,
    backtestCenterMode,
    setBacktestCenterMode,
    openLeaderboard,
    backtestDraft,
    setBacktestDraft,
    backtestLoading,
    backtestError,
    backtestResult,
    backtestRunRecord,
    backtestHistory,
    backtestProfileComparisons,
    backtestEntryContext,
    invalidateBacktests,
    runBacktest,
    runBacktestProfileComparisons,
    applyBacktestProfileWithGovernance,
    loadBacktestRecord,
    exportBacktestPayload,
    exportCurrentBacktest,
    applyCurrentBacktestToPaper,
    applyHistoryToSettings,
    clearBacktestHistory,
    updateBacktestTargetContext,
    executionDecisionLog,
    clearExecutionDecisionLog,
    paperSummary,
    paperExecutionReadiness,
    paperCurrentPositions,
    canPaperTrade,
    latestExecutionDecision,
    executePaperTrade,
    closePaperTradeForCurrent,
    closePaperTradeForCode,
    closeAllPaperTrades,
    confirmPaperSettlementForCode,
    refreshPaperPositions,
    settingsCategory,
    settingsRequestSeq,
    openSettings
  } = props;

  const stable = props.stableRouteHandlers;
  const currentAnalysisCode = payload?.security?.code || (typeof analysisTarget === "string" ? analysisTarget : analysisTarget?.code) || "";
  const activeNavQueue = analysisQueue && analysisQueue.length > 0 ? analysisQueue : compareCandidates;
  const seqIndex = view === "dashboard" && currentAnalysisCode ? activeNavQueue.findIndex(item => item.code === currentAnalysisCode) : -1;
  const prevStock = seqIndex > 0 ? activeNavQueue[seqIndex - 1] : undefined;
  const nextStock = seqIndex >= 0 && seqIndex + 1 < activeNavQueue.length ? activeNavQueue[seqIndex + 1] : undefined;
  const seqPosition = props.seqPosition ?? (seqIndex >= 0 && activeNavQueue.length > 1
    ? {
        index: seqIndex + 1,
        total: activeNavQueue.length,
        prevName: prevStock?.name,
        nextName: nextStock?.name
      }
    : undefined);
  const limitUpQueue: Security[] = props.limitUpQueue ?? (view === "dashboard"
    ? limitUps.map(row => ({
        code: String(row.code || ""),
        name: String(row.name || row.code || ""),
        secid: String(row.secid || "")
      })).filter(item => /^\d{6}$/.test(item.code))
    : []);
  const handleToggleFavoriteSecurity = stable?.onToggleFavoriteSecurity ?? ((stock: Security) => { void toggleFavorite(stock); });
  const handleOpenAiSettings = stable?.onOpenAiSettings ?? (() => (openSettings ? openSettings("ai") : navigateTo("settings")));
  const returnToSignals = stable?.onReturnToSignals ?? (() => navigateTo("signals"));
  const watchlistQuotes = props.watchlistQuotes ?? (view === "watchlist"
    ? Object.fromEntries(Object.entries(newsLiveQuotes).map(([code, q]) => [code, { latest: q.price, changePct: q.changePct }]))
    : {});
  const resolvedPaperMetrics = props.paperMetrics ?? {
    equity: paperSummary.equity,
    cash: paperSummary.normalized.cash,
    openValue: paperSummary.openValue,
    openPnl: paperSummary.openPnl,
    openPnlPercent: paperSummary.openPnlPercent,
    cumulativeRealizedPnl: paperSummary.cumulativeRealizedPnl,
    closedCount: paperSummary.closedCount,
    winCount: paperSummary.winCount
  };
  // 「选股」页：策略选股 / AI 选股 / 多因子选股 三个页签共用一个页头，切页签即切路由。
  const selectionHub = (active: SelectionHubTab) => (
    <WorkspaceErrorBoundary key="selection-hub" label="选股页头" onReturnHome={returnToSignals}>
      <Suspense fallback={<header className="selection-hub-head"><h1>选股</h1><span>{active === "ai-picks" ? "AI 选股" : active === "factors" ? "多因子选股" : "策略选股"}</span></header>}>
        <SelectionHubHeader active={active} onSwitch={stable?.onNavigateView ?? (tab => navigateTo(tab))} onOpenLeaderboard={openLeaderboard} />
      </Suspense>
    </WorkspaceErrorBoundary>
  );

  return (
    <div className={`page ${view === "review" ? "review-page-host" : ""}`}>
      {view === "cockpit" && (
        <WorkspaceErrorBoundary key={view} label="今日驾驶舱" onReturnHome={returnToSignals}>
          <Suspense fallback={<LoadingState />}>
            <TodayCockpitView
              phase={copilotPhase}
              holdings={holdings}
              favorites={favoriteItems}
              watchlist={observationItems}
              limitUps={limitUps}
              notesApi={notes}
              tAssistant={tAssistant}
              stockMonitors={stockMonitors}
              copilotAlerts={copilotAlerts}
              live={live}
              isDefaultView={defaultCockpit}
              privacyMask={privacyMask}
              settings={settings}
              onShowToast={showToast}
              onToggleDefaultView={toggleDefaultCockpit}
              onOpenSettings={openSettings}
              onOpenStock={stable?.onCockpitOpenStock ?? ((stock: Security, label = "返回今日驾驶舱", queue?: Security[]) => openAnalysis(stock, { view: "cockpit", label }, queue))}
              onNavigate={stable?.onCockpitNavigate ?? ((next: View) => next === "backtest" ? openBacktest() : navigateTo(next))}
            />
          </Suspense>
        </WorkspaceErrorBoundary>
      )}
      {view === "dashboard" && (
        <WorkspaceErrorBoundary key={view} label={dashboardMode === "analysis" ? "个股分析" : "涨停池"} onReturnHome={returnToSignals}>
          <Suspense fallback={<LoadingState />}>
            <Dashboard
              live={live}
              payload={payload}
              loading={loading}
              error={error}
              isWatched={isFavorite}
              onToggleWatch={stable?.onDashboardToggleWatch ?? (() => toggleFavorite())}
              notes={notes}
              monitors={stockMonitors}
              privacyMask={privacyMask}
              onQuickHoldingTrade={handleQuickHoldingTrade}
              onTransferToT={addNoteToT}
              onShowToast={showToast}
              onOpenSettings={openSettings}
              onOpenMonitor={onOpenMonitor}
              onToggleFavorite={handleToggleFavoriteSecurity}
              onAddToCompare={onAddToCompare}
              onBatchCompare={onBatchCompare}
              compareCodes={compareCodes}
              onNavigateView={stable?.onNavigateView ?? ((next) => navigateTo(next))}
              seqPosition={seqPosition}
              onPrevStock={prevStock ? (stable?.onDashboardPrevStock ?? (() => openAnalysis(prevStock, analysisOrigin, activeNavQueue))) : undefined}
              onNextStock={nextStock ? (stable?.onDashboardNextStock ?? (() => openAnalysis(nextStock, analysisOrigin, activeNavQueue))) : undefined}
              onDiscover={discover}
              discovering={discovering}
              limitUps={limitUps}
              limitPoolMeta={limitPoolMeta}
              onOpen={stable?.onDashboardOpen ?? ((security: Security, queue?: Security[]) => openAnalysis(security, { view: "dashboard", label: "返回涨停池" }, queue && queue.length ? queue : limitUpQueue))}
              onAdd={stable?.onAddFavorite ?? ((stock: Security) => {
                // 涨停池里的「监控」只加入自选，已在自选的不会被取消。
                void addFavoriteSecurity(stock);
              })}
              isFavorite={stable?.isFavoriteCode ?? ((code: string) => favoriteCodes.has(code))}
              holdings={holdings}
              settings={settings}
              analysisTarget={analysisTarget}
              mode={dashboardMode}
              backLabel={analysisOrigin?.label || "返回涨停池"}
              onBack={returnFromAnalysis}
              onOpenBacktest={openBacktest}
              executionDecisionLog={executionDecisionLog}
              onClearExecutionDecisionLog={clearExecutionDecisionLog}
              paperSummary={paperSummary}
              paperExecutionReadiness={paperExecutionReadiness}
              paperCurrentPositions={paperCurrentPositions}
              canPaperTrade={canPaperTrade}
              latestExecutionDecision={latestExecutionDecision}
              executePaperTrade={executePaperTrade}
              closePaperTradeForCurrent={closePaperTradeForCurrent}
              closePaperTradeForCode={closePaperTradeForCode}
              closeAllPaperTrades={closeAllPaperTrades}
              confirmPaperSettlementForCode={confirmPaperSettlementForCode}
              onRetry={stable?.onDashboardRetry ?? (() => analysisTarget && loadSecurity(analysisTarget, false, true))}
            />
          </Suspense>
        </WorkspaceErrorBoundary>
      )}
      {view === "previous-limit-up-failed" && (
        <WorkspaceErrorBoundary key={view} label="炸板观察" onReturnHome={() => navigateTo("signals")}>
          <Suspense fallback={<LoadingState />}>
            <PreviousLimitUpFailedBoards
              live={live}
              cache={failedBoardCache.current}
              onSnapshot={rememberFailedBoardCache}
              viewState={failedBoardViewState.current}
              onViewStateChange={rememberFailedBoardViewState}
              onOpen={(stock, queue) => openAnalysis(stock, {
                view: "previous-limit-up-failed",
                label: "返回炸板观察"
              }, queue)}
              onAdd={(stock) => {
                void addFavoriteSecurity(stock);
              }}
              onToggleFavorite={handleToggleFavoriteSecurity}
              onOpenMonitor={onOpenMonitor}
              onShowToast={showToast}
              isFavorite={(code) => favoriteCodes.has(code)}
            />
          </Suspense>
        </WorkspaceErrorBoundary>
      )}
      {view === "favorites" && (
        <WorkspaceErrorBoundary key={view} label="自选监控" onReturnHome={returnToSignals}>
          <Suspense fallback={<LoadingState />}>
            <LazyFavoritesView
              items={favoriteItems}
              monitors={stockMonitors}
              live={live}
              quoteRefreshSeconds={settings.quoteRefreshSeconds}
              onAddFavorite={stable?.onAddFavorite ?? ((stock: Security) => { void addFavoriteSecurity(stock); })}
              onOpen={stable?.onFavoritesOpen ?? ((item: WatchItem) => openAnalysis(item, { view: "favorites", label: "返回自选监控" }, favoriteItems))}
              onRemove={toggleFavorite}
              onNavigate={stable?.onNavigateView ?? navigateTo}
            />
          </Suspense>
        </WorkspaceErrorBoundary>
      )}
      {view === "holdings" && (
        <WorkspaceErrorBoundary key={view} label="持仓股" onReturnHome={returnToSignals}>
          <Suspense fallback={<LoadingState />}>
            <LazyHoldingsView
              items={holdings}
              settings={settings}
              live={live}
              monitors={stockMonitors}
              privacyMask={privacyMask}
              onTransferToT={addNoteToT}
              paperPositions={paperSummary.normalized.openPositions}
              paperClosedPositions={paperSummary.normalized.closedPositions}
              paperMetrics={resolvedPaperMetrics}
              onClosePaperPosition={stable?.onClosePaperManual ?? ((code) => closePaperTradeForCode(code, "MANUAL"))}
              onConfirmPaperSettlement={confirmPaperSettlementForCode}
              onRefreshPaperPositions={refreshPaperPositions}
              onOpenPaperStock={stable?.onHoldingsOpenPaper ?? ((security: Security) =>
                openAnalysis(security, { view: "holdings", label: "返回持仓股" })
              )}
              onSave={saveHoldings}
              onOpen={stable?.onHoldingsOpen ?? ((item: HoldingItem) =>
                openAnalysis(item, { view: "holdings", label: "返回持仓股" }, holdings)
              )}
            />
          </Suspense>
        </WorkspaceErrorBoundary>
      )}
      {view === "watchlist" && (
        <WorkspaceErrorBoundary key={view} label="股票池" onReturnHome={returnToSignals}>
          <Suspense fallback={<LoadingState />}>
            <LazyWatchlistView
              items={observationItems}
              activeNode={watchlistNode}
              onNodeChange={setWatchlistNode}
              quotes={watchlistQuotes}
              live={live}
              favoriteCodes={favoriteCodes}
              onAddFavorite={stable?.onAddFavorite ?? ((item) => { void addFavoriteSecurity(item); })}
              onToggleFavorite={handleToggleFavoriteSecurity}
              onOpenMonitor={onOpenMonitor}
              onShowToast={showToast}
              onNavigate={stable?.onNavigateView ?? navigateTo}
              onOpen={stable?.onWatchlistOpen ?? ((item: WatchItem) => openAnalysis(item, {
                view: "watchlist",
                node: watchlistNode,
                label: observationReturnLabel(watchlistNode)
              }, observationItems))}
              onRemove={removeObservation}
            />
          </Suspense>
        </WorkspaceErrorBoundary>
      )}
      {view === "beijing" && (
        <WorkspaceErrorBoundary key={view} label="北交所" onReturnHome={returnToSignals}>
          <Suspense fallback={<LoadingState />}>
            <SectorView
              dedicatedSector="北交所"
              live={live}
              rows={EMPTY_SECTOR_ROWS}
              loading={false}
              loadError=""
              favoriteCodes={favoriteCodes}
              onToggleFavorite={handleToggleFavoriteSecurity}
              onOpenMonitor={onOpenMonitor}
              onShowToast={showToast}
              onRefresh={() => true}
              onOpenStock={(stock: Security, queue?: Security[]) => openAnalysis(stock, { view: "beijing", label: "返回北交所" }, queue)}
            />
          </Suspense>
        </WorkspaceErrorBoundary>
      )}
      {view === "hsgt" && (
        <WorkspaceErrorBoundary key={view} label="沪深港通" onReturnHome={returnToSignals}>
          <Suspense fallback={<LoadingState />}>
            <HsgtWebView onOpenStock={(code) => openAnalysis(code, { view: "hsgt", label: "返回沪深港通" })} />
          </Suspense>
        </WorkspaceErrorBoundary>
      )}
      {view === "bonds" && (
        <WorkspaceErrorBoundary key={view} label="可转债" onReturnHome={returnToSignals}>
          <Suspense fallback={<LoadingState />}>
            <ConvertibleBondView
              onOpenSecurity={(security: Security, queue?: Security[]) => openAnalysis(security, { view: "bonds", label: "返回可转债" }, queue)}
              favoriteCodes={favoriteCodes}
              onToggleFavorite={handleToggleFavoriteSecurity}
              onOpenMonitor={onOpenMonitor}
              onShowToast={showToast}
              live={live}
            />
          </Suspense>
        </WorkspaceErrorBoundary>
      )}
      {view === "etf" && (
        <WorkspaceErrorBoundary key={view} label="ETF" onReturnHome={returnToSignals}>
          <Suspense fallback={<LoadingState />}>
            <EtfView
              onOpenSecurity={(security: Security, queue?: Security[]) => openAnalysis(security, { view: "etf", label: "返回 ETF" }, queue)}
              favoriteCodes={favoriteCodes}
              onToggleFavorite={handleToggleFavoriteSecurity}
              onOpenMonitor={onOpenMonitor}
              onShowToast={showToast}
              live={live}
            />
          </Suspense>
        </WorkspaceErrorBoundary>
      )}
      {view === "sectors" && <>
        {/* 板块强度：榜单（按涨幅排名）是主视图。
            原来这里放的是板块目录浏览，榜单被藏在默认收起的折叠块里，
            用户进入「板块强度」根本看不到排行 —— 现已对调。 */}
        <WorkspaceErrorBoundary key={`${view}-board`} label="板块强度" onReturnHome={returnToSignals}>
          <Suspense fallback={<LoadingState />}>
            <SectorView
              live={live}
              rows={sectorBoard}
              extra={sectorExtra}
              loading={sectorBoardLoading}
              loadError={sectorBoardError}
              favoriteCodes={favoriteCodes}
              onToggleFavorite={handleToggleFavoriteSecurity}
              onOpenMonitor={onOpenMonitor}
              onShowToast={showToast}
              aiPanel={<AiInterpretPanel kind="sectors" disabled={!sectorBoard.length && !sectorExtra?.concepts.length} getData={() => sectorsForAi(sectorBoard, sectorExtra)} />}
              onRefresh={() => loadSectorBoard(true)}
              onOpenStock={(stock: Security, queue?: Security[]) => openAnalysis(stock, { view: "sectors", label: "返回板块强度" }, queue)}
            />
          </Suspense>
        </WorkspaceErrorBoundary>
        <details className="sector-legacy-details" open={sectorLegacyOpen}>
          <summary onClick={event => { event.preventDefault(); setSectorLegacyOpen(current => !current); }}>板块目录 · 按行业分类浏览、股票查所属行业</summary>
          {/* 目录默认收起：首次展开时再按需挂载并拉取目录，展开后保持挂载避免重复请求。 */}
          <LazyMountSectorExplorer
            open={sectorLegacyOpen}
            onReturnHome={() => navigateTo("signals")}
            onOpenStock={(stock: Security) => openAnalysis(stock, { view: "sectors", label: "返回板块强度" })}
          />
        </details>
      </>}
      {(view === "news" || view === "announcements") && (
        <WorkspaceErrorBoundary key={view} label="资讯中心" onReturnHome={() => navigateTo("signals")}>
          <Suspense fallback={<LoadingState />}>
            <LazyNewsView
              payload={payload}
              watchlist={observationItems}
              holdings={holdings}
              favorites={favoriteItems}
              limitUps={limitUps}
              liveQuotes={newsLiveQuotes}
              settings={settings}
              contentType={resolveInformationCenterRoute(view, informationTab).informationTab}
              onContentTypeChange={(tab) => { setInformationTab(tab); setView("news"); }}
              onOpenStock={(stock: Security) => openAnalysis(stock, originForView(view))}
            />
          </Suspense>
        </WorkspaceErrorBoundary>
      )}
      {(researchView || view === "ai-picks" || view === "factors") &&
        selectionHub(view === "ai-picks" ? "ai-picks" : view === "factors" ? "factors" : "signals")}
      {researchView && (
        <WorkspaceErrorBoundary key="research-signals" label="策略选股" onReturnHome={returnToSignals}>
          <Suspense fallback={<LoadingState />}>
            <StrategySignalsView
              live={live}
              quoteRefreshSeconds={settings.quoteRefreshSeconds}
              initialFocus={view === "trend-screener" ? "trend" : undefined}
              favoriteCodes={favoriteCodes}
              onToggleFavorite={handleToggleFavoriteSecurity}
              onOpenMonitor={onOpenMonitor}
              onBatchAddFavorites={addFavoriteSecurities ? (stable?.onBatchAddFavorites ?? ((secs) => { void addFavoriteSecurities(secs); })) : undefined}
              onBatchCompare={onBatchCompare}
              onShowToast={showToast}
              onOpen={stable?.onSignalsOpen ?? ((stock: Security, queue?: Security[]) => openAnalysis(stock, originForView(view), queue))}
              onOpenAiPicks={stable?.onOpenAiPicks ?? (() => navigateTo("ai-picks"))}
            />
          </Suspense>
        </WorkspaceErrorBoundary>
      )}
      {view === "ai-picks" && (
        <WorkspaceErrorBoundary key={view} label="AI 选股" onReturnHome={returnToSignals}>
          <Suspense fallback={<LoadingState />}>
            <AiPicksView
              live={live}
              quoteRefreshSeconds={settings.quoteRefreshSeconds}
              favoriteCodes={favoriteCodes}
              onToggleFavorite={handleToggleFavoriteSecurity}
              onShowToast={showToast}
              onOpenSettings={handleOpenAiSettings}
              onOpen={(stock: Security) => openAnalysis(stock, { view: "ai-picks", label: "返回 AI 选股" })}
            />
          </Suspense>
        </WorkspaceErrorBoundary>
      )}
      {view === "factors" && (
        <WorkspaceErrorBoundary key={view} label="多因子选股" onReturnHome={returnToSignals}>
          <Suspense fallback={<LoadingState />}>
            <FactorScreenPanel onOpen={(stock: Security) => openAnalysis(stock, { view: "factors", label: "返回多因子选股" })} />
          </Suspense>
        </WorkspaceErrorBoundary>
      )}
      {view === "ai-agent" && (
        <WorkspaceErrorBoundary key={view} label="AI 问股" onReturnHome={returnToSignals}>
          <Suspense fallback={<LoadingState />}>
            <AiAgentView
              holdings={holdings}
              onOpenStock={(stock: Security) => openAnalysis(stock, { view: "ai-agent", label: "返回 AI 问股" })}
              onOpenSettings={handleOpenAiSettings}
              onOpenSignals={() => { openDecisionTab("signals"); navigateTo("decision"); }}
            />
          </Suspense>
        </WorkspaceErrorBoundary>
      )}
      {view === "decision" && (
        <WorkspaceErrorBoundary key={view} label="跟踪核对" onReturnHome={() => navigateTo("signals")}>
          <Suspense fallback={<LoadingState />}>
            <DecisionCenterView onOpenStock={(stock: Security) => openAnalysis(stock, { view: "decision", label: "返回跟踪核对" })} />
          </Suspense>
        </WorkspaceErrorBoundary>
      )}
      {view === "notes" && (
        <WorkspaceErrorBoundary key={view} label="随心记" onReturnHome={() => navigateTo("signals")}>
          <Suspense fallback={<LoadingState />}>
            <NotesView
              api={notes}
              holdings={holdings}
              watchlist={watchlist}
              favoriteCodes={favoriteCodes}
              onAddMonitor={(stock, condition) => { void addNoteToMonitor(stock, condition); }}
              onAddToT={addNoteToT}
              onAddFavorite={(stock) => { void addFavoriteSecurity(stock); }}
              onOpenStock={(stock: Security) => openAnalysis(stock, { view: "notes", label: "返回随心记" })}
            />
          </Suspense>
        </WorkspaceErrorBoundary>
      )}
      {view === "t-assistant" && (
        <WorkspaceErrorBoundary key={view} label="做T助手" onReturnHome={() => navigateTo("signals")}>
          <Suspense fallback={<LoadingState />}>
            <TAssistantView
              api={tAssistant}
              holdings={holdings}
              live={live}
              privacyMask={privacyMask}
              onSyncCostToHolding={(code, shares, newCost, name, remainingSellable) => {
                const clampedCost = clampHoldingCostPrice(newCost);
                const safeShares = Math.max(1, Math.round(shares));
                return saveHoldings(items => {
                  const nowIso = new Date().toISOString();
                  const todayTag = shanghaiDateTag(nowIso);
                  const meta = inferSecurityMeta(code);
                  const explicitSellable = typeof remainingSellable === "number" && Number.isFinite(remainingSellable)
                    ? Math.max(0, Math.min(Math.floor(remainingSellable), safeShares))
                    : undefined;
                  if (items.some(item => item.code === code)) {
                    return items.map(item => {
                      if (item.code !== code) return item;
                      const nextSellable = explicitSellable !== undefined
                        ? explicitSellable
                        : typeof item.sellableShares === "number" && Number.isFinite(item.sellableShares)
                          ? Math.max(0, Math.min(Math.floor(item.sellableShares), safeShares))
                          : undefined;
                      const nextSellableAsOf = explicitSellable !== undefined
                        ? todayTag
                        : item.sellableAsOf;
                      return {
                        ...meta,
                        ...item,
                        shares: safeShares,
                        ...(nextSellable !== undefined
                          ? {
                              sellableShares: nextSellable,
                              ...(nextSellableAsOf ? { sellableAsOf: nextSellableAsOf } : {})
                            }
                          : {}),
                        costPrice: clampedCost,
                        updatedAt: nowIso
                      };
                    });
                  }
                  const initialSellable = explicitSellable !== undefined
                    ? explicitSellable
                    : (meta.assetType === "convertibleBond" || detectT0(code, String(name || "")))
                      ? safeShares
                      : 0;
                  return [
                    ...items,
                    {
                      ...meta,
                      code,
                      name: String(name || code),
                      secid: meta.secid || inferSecid(code),
                      shares: safeShares,
                      sellableShares: initialSellable,
                      sellableAsOf: todayTag,
                      costPrice: clampedCost,
                      note: "做T助手同步",
                      createdAt: nowIso,
                      updatedAt: nowIso
                    }
                  ].sort((a, b) => a.code.localeCompare(b.code));
                }).then(ok => {
                  if (ok) showToast(`已同步 ${code} 做T后成本 ¥${clampedCost.toFixed(3)} 到持仓`);
                  return ok;
                });
              }}
              onOpenStock={(stock: Security) => openAnalysis(stock, { view: "t-assistant", label: "返回做T助手" })}
              onToast={showToast}
            />
          </Suspense>
        </WorkspaceErrorBoundary>
      )}
      {view === "compare" && (
        <WorkspaceErrorBoundary key={view} label="多股对比" onReturnHome={() => navigateTo("signals")}>
          <Suspense fallback={<LoadingState />}>
            <MultiStockCompareView
              candidates={compareCandidates}
              holdings={holdings}
              favorites={favoriteItems}
              live={live}
              onOpen={(stock: Security, queue?: Security[]) =>
                openAnalysis(stock, { view: "compare", label: "返回多股对比" }, queue)
              }
            />
          </Suspense>
        </WorkspaceErrorBoundary>
      )}
      {(view === "review" || reviewMounted) && (
        <div hidden={view !== "review"}>
          <WorkspaceErrorBoundary key="review" label="专业复盘" onReturnHome={() => navigateTo("signals")}>
            <Suspense fallback={<LoadingState />}>
              <KeepAliveProfessionalReview
                active={view === "review"}
                openAnalysis={openAnalysis}
                addNoteToT={addNoteToT}
                onSaveMonitor={onSaveMonitor}
                openBacktest={openBacktest}
                navigateTo={navigateTo}
                holdings={holdings}
              />
            </Suspense>
          </WorkspaceErrorBoundary>
        </div>
      )}
      {view === "backtest" && (
        <WorkspaceErrorBoundary key="backtest-center-head" label="回测页头" onReturnHome={() => navigateTo("signals")}>
          <Suspense fallback={<header className="selection-hub-head backtest-center-head"><h1>回测验证</h1></header>}>
            <BacktestCenterHeader active={backtestCenterMode} onSwitch={setBacktestCenterMode} />
          </Suspense>
        </WorkspaceErrorBoundary>
      )}
      {(portfolioActive || portfolioMounted) && (
        <div hidden={!portfolioActive}>
          <WorkspaceErrorBoundary key="portfolio" label="组合回测" onReturnHome={() => navigateTo("signals")}>
            <Suspense fallback={<LoadingState />}>
              <KeepAlivePortfolioBacktest
                active={portfolioActive}
                initialStrategyContext={backtestDraft.strategyContext || null}
                initialSecurities={portfolioInitialSecurities}
                onBack={portfolioBack}
                backLabel={analysisOrigin?.label || "返回涨停监控"}
                onOpenSingle={portfolioOpenSingle}
                onOpenSecurity={portfolioOpenSecurity}
              />
            </Suspense>
          </WorkspaceErrorBoundary>
        </div>
      )}
      {view === "backtest" && backtestCenterMode === "leaderboard" && (
        <WorkspaceErrorBoundary key="leaderboard" label="策略实测榜" onReturnHome={() => navigateTo("signals")}>
          <Suspense fallback={<LoadingState />}>
            <StrategyLeaderboardView />
          </Suspense>
        </WorkspaceErrorBoundary>
      )}
      {view === "backtest" && (
        <div hidden={backtestCenterMode !== "single"}>
          <WorkspaceErrorBoundary key={view} label="策略回测" onReturnHome={() => navigateTo("signals")}>
            <Suspense fallback={<LoadingState />}>
              <BacktestView
                draft={backtestDraft}
                loading={backtestLoading}
                error={backtestError}
                result={backtestResult}
                runRecord={backtestRunRecord}
                history={backtestHistory}
                profileComparisons={backtestProfileComparisons}
                onDraftChange={(next) => { invalidateBacktests(); setBacktestDraft(next); }}
                onInvalidateRun={invalidateBacktests}
                onRun={runBacktest}
                onRunProfileComparisons={runBacktestProfileComparisons}
                onApplyProfileComparison={(record) =>
                  applyBacktestProfileWithGovernance(record, "BACKTEST_CURRENT", "风险档位对比")
                }
                onLoadHistory={loadBacktestRecord}
                onExportHistory={exportBacktestPayload}
                onExportCurrent={exportCurrentBacktest}
                onApplyCurrent={applyCurrentBacktestToPaper}
                onApplyHistory={applyHistoryToSettings}
                onClearHistory={clearBacktestHistory}
                onBack={returnFromAnalysis}
                backLabel={analysisOrigin?.label || "返回涨停监控"}
                entryContext={backtestEntryContext}
                onTargetChange={updateBacktestTargetContext}
                currentSettings={settings}
                onOpenPortfolio={() => setBacktestCenterMode("portfolio")}
                onOpenLeaderboard={openLeaderboard}
              />
            </Suspense>
          </WorkspaceErrorBoundary>
        </div>
      )}
      {view === "settings" && (
        <WorkspaceErrorBoundary key={view} label="系统设置" onReturnHome={() => navigateTo("signals")}>
          <Suspense fallback={<LoadingState />}>
            <SettingsView
              value={settings}
              loadState={settingsLoadState}
              initialCategory={settingsCategory}
              categoryRequestSeq={settingsRequestSeq}
              sourceHealth={props.sourceHealth}
              onSave={async (next) => {
                const analysisGeneration = analysisRequestId.current;
                const refreshTarget = latestAnalysis.current?.security;
                const saved = await persistSettings(next);
                if (refreshTarget && analysisGeneration === analysisRequestId.current &&
                    latestAnalysis.current?.security.code === refreshTarget.code) {
                  await loadSecurity(refreshTarget, true);
                }
                showToast("设置已保存");
                return saved;
              }}
            />
          </Suspense>
        </WorkspaceErrorBoundary>
      )}
    </div>
  );
}
