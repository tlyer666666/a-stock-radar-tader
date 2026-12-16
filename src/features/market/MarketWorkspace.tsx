import "../../styles/modules/watch-ladder.css";
import "../../styles/modules/stock-chart.css";
import "../../styles/theme/watch-desk.css";
import "../../styles/routes/market-theme.css";
import "../../styles/routes/ai-review-shared.css";
import "../../styles/routes/backtest-route.css";
import "../../styles/routes/sectors-theme.css";
import "../../styles/routes/news-theme.css";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from "react";
import {
  Activity, ArrowLeftRight, BarChart3, Bell, Bookmark, BookmarkCheck, CheckCircle2, ChevronLeft, ChevronRight,
  CircleAlert, CircleDot, ClipboardPlus, ExternalLink, Gauge,
  LineChart, LoaderCircle, MessagesSquare, PlusCircle, RefreshCw, ShieldCheck,
  SlidersHorizontal, Target, TrendingDown, TrendingUp, X
} from "lucide-react";
import type { BoardStock } from "../../domain/consecutiveBoardGroups";
import { detectT0, isConvertibleBondCode, priceDecimalsOf, priceTickOf } from "../../domain/etfTradingRule";
import { tradeSignalLabel } from "../../domain/executionLabels";
import type { PaperExecutionReadiness } from "../../domain/executionReadiness";
import { fmt, fmtMoney, nullableNumber } from "../../domain/formatters";
import { paperCloseReasonLabel, type PaperClosedPosition, type PaperPosition } from "../../domain/paperSimulationTypes";
import { inferAssetType, inferSecid } from "../../domain/securityIdentifiers";
import { formatShanghaiDateTime, formatShanghaiTime } from "../../dateUtils";
import { WorkspaceErrorBoundary } from "../../components/AppErrorBoundary";
import QuickPlanModal, { usePlannedCodes, type QuickPlanTarget } from "../../components/QuickPlanModal";
import StockMonitorEditor from "../../components/StockMonitorEditor";
import { Fact, LoadingState, Metric, PageHeading, PanelTitle } from "../../components/terminal/TerminalPrimitives";
import type useStockMonitors from "../../useStockMonitors";
import { canOpenAgent, openAgentFor } from "../ai-agent/agentModel";
import { AiStockReviewPanel } from "../ai-picks/AiStockReviewPanel";
import type { BacktestHistoryRecord } from "../backtest/backtestTypes";
import { buildStopLossMonitorConfig, computeHoldingTradeSharePresets, computeMonitorStopPrice, maskSensitiveText } from "../collections/holdingsLedger";
import LimitSealPanel from "../dashboard/LimitSealPanel";
import type { LimitUpStock } from "../dashboard/limitUpPoolModel";
import QuickNote from "../notes/QuickNote";
import type { NotesApi } from "../notes/useNotes";
import type { ExecutionDecisionLog } from "../paper-simulation/paperSimulationTypes";
import { paperLotRule } from "../paper-simulation/paperTradingRules";
import { requestOpenSector } from "../sectors/sectorNavigation";
import DsaScorePanel from "./DsaScorePanel";
import {
  EmptyState,
  ExecutionQuantDetails,
  FirstBoardQualityPanel,
  HistoricalStatsPanel,
  LimitPoolWorkspaceView,
  MarketDataStatusPanel,
  MiniBar,
  PaperSimulationGovernanceSummary,
  SectorAndAnnouncementsSection,
  SignalCard,
  Timeline
} from "./MarketAnalysisPanels";
import StockDragonTigerPanel from "./StockDragonTigerPanel";
import StockPeersPanel from "./StockPeersPanel";
import StockTapePanel from "./StockTapePanel";
import { TrendChartPanel, ema } from "./TrendChartPanel";
import type { AnalysisPayload } from "./analysisTypes";
import {
  computeStockLimitPrices,
  deriveMarketWorkspaceMetrics,
  isSealWatchRelevant,
  resolvePaperCloseAllHandler,
  type DashboardPaperSummary
} from "./marketWorkspaceModel";
import type { LimitPoolMeta, LimitPoolRowRecord } from "./useMarketWorkspaceFeed";

export { computeStockLimitPrices, ema, isSealWatchRelevant, resolvePaperCloseAllHandler };

const EmbeddedAiAgentView = lazy(() => import("../ai-agent/AiAgentView"));

type DashboardMonitorsApi = ReturnType<typeof useStockMonitors>;

export type DashboardProps = {
  live: boolean;
  payload: AnalysisPayload | null;
  loading: boolean;
  error: string;
  isWatched: boolean;
  onToggleWatch: () => void;
  onDiscover: () => void;
  discovering: boolean;
  limitUps: LimitPoolRowRecord[];
  limitPoolMeta: LimitPoolMeta | null;
  onOpen: (security: Security, queue?: Security[]) => void;
  onAdd: (stock: Security) => void;
  onToggleFavorite?: ((stock: Security) => void) | undefined;
  onOpenMonitor?: ((stock: Security) => void) | undefined;
  onAddToCompare?: ((security: Security, openNow?: boolean) => void) | undefined;
  onBatchCompare?: ((securities: Security[]) => void) | undefined;
  compareCodes?: ReadonlySet<string> | undefined;
  onNavigateView?: ((view: "sectors" | "compare") => void) | undefined;
  seqPosition?: { index: number; total: number; prevName?: string | undefined; nextName?: string | undefined } | undefined;
  isFavorite: (code: string) => boolean;
  holdings: HoldingItem[];
  settings: Settings;
  analysisTarget: Security | string | null;
  mode: "pool" | "analysis";
  backLabel?: string | undefined;
  onBack?: (() => void) | undefined;
  onOpenBacktest?: ((security?: Security | null, historyItem?: BacktestHistoryRecord | null, overrides?: Record<string, unknown>) => void) | undefined;
  executionDecisionLog: ExecutionDecisionLog[];
  onClearExecutionDecisionLog: () => void;
  paperSummary: DashboardPaperSummary;
  paperExecutionReadiness: PaperExecutionReadiness;
  paperCurrentPositions: PaperPosition[];
  canPaperTrade: boolean;
  latestExecutionDecision: ExecutionDecisionLog | null;
  executePaperTrade: () => void;
  closePaperTradeForCurrent: (reason?: PaperClosedPosition["closeReason"]) => void;
  closePaperTradeForCode?: ((code: string, reason?: PaperClosedPosition["closeReason"]) => void) | undefined;
  closeAllPaperTrades?: ((reason?: PaperClosedPosition["closeReason"]) => void) | undefined;
  confirmPaperSettlementForCode?: ((code: string) => void) | undefined;
  onRetry: () => void;
  notes?: NotesApi | undefined;
  monitors?: DashboardMonitorsApi | undefined;
  privacyMask?: boolean | undefined;
  onQuickHoldingTrade?: ((trade: { code: string; name: string; secid: string; side: "buy" | "sell"; shares: number; price: number }) => Promise<boolean> | boolean) | undefined;
  onTransferToT?: ((stock: Security) => void) | undefined;
  onShowToast?: ((message: string) => void) | undefined;
  onOpenSettings?: ((category?: string) => void) | undefined;
  onPrevStock?: (() => void) | undefined;
  onNextStock?: (() => void) | undefined;
};

export function Dashboard({
  live,
  payload,
  loading,
  error,
  isWatched,
  onToggleWatch,
  onDiscover,
  discovering,
  limitUps,
  limitPoolMeta,
  onOpen,
  onAdd,
  onToggleFavorite,
  onOpenMonitor,
  onAddToCompare,
  onBatchCompare,
  compareCodes,
  onNavigateView,
  seqPosition,
  isFavorite,
  holdings,
  settings,
  analysisTarget,
  mode,
  backLabel,
  onBack,
  onOpenBacktest,
  executionDecisionLog,
  onClearExecutionDecisionLog,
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
  onRetry,
  notes,
  monitors,
  privacyMask = false,
  onQuickHoldingTrade,
  onTransferToT,
  onShowToast,
  onOpenSettings,
  onPrevStock,
  onNextStock
}: DashboardProps) {
  const [showFullExecutionDecisionLog, setShowFullExecutionDecisionLog] = useState(false);
  const [externalArchive, setExternalArchive] = useState<ExternalFactorArchiveSummary | null>(null);
  const [agentDrawerOpen, setAgentDrawerOpen] = useState(false);
  const [monitorEditorOpen, setMonitorEditorOpen] = useState(false);
  const [quickTradeOpen, setQuickTradeOpen] = useState(false);
  const [quickTradeSide, setQuickTradeSide] = useState<"buy" | "sell">("buy");
  const [quickTradeShares, setQuickTradeShares] = useState("100");
  const [quickTradePrice, setQuickTradePrice] = useState("");
  const [quickTradeSubmitting, setQuickTradeSubmitting] = useState(false);
  const [quickPlanTarget, setQuickPlanTarget] = useState<QuickPlanTarget | null>(null);
  const [plannedCodes] = usePlannedCodes(mode === "analysis");
  const agentTriggerRef = useRef<HTMLButtonElement>(null);
  const agentDrawerRef = useRef<HTMLElement>(null);
  const analysisTargetKey = typeof analysisTarget === "string"
    ? analysisTarget.trim()
    : String(analysisTarget?.code || analysisTarget?.secid || "").trim();

  useEffect(() => {
    setQuickTradeOpen(false);
    setMonitorEditorOpen(false);
    setQuickTradePrice("");
    if (/^\d{6}$/.test(analysisTargetKey)) {
      setQuickTradeShares(String(paperLotRule(analysisTargetKey).min));
    }
    setQuickPlanTarget(null);
    setAgentDrawerOpen(false);
    if (mode !== "analysis" || !analysisTargetKey) return undefined;
    let active = true;
    const fetcher = typeof window !== "undefined" ? window.stockApi?.getExternalFactorArchive : undefined;
    if (!fetcher) return undefined;
    void fetcher().then(res => {
      if (active && res) setExternalArchive(res);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [mode, analysisTargetKey]);

  useEffect(() => {
    if (!agentDrawerOpen || typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    const focusableSelector = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const focusDrawer = () => {
      const drawer = agentDrawerRef.current;
      if (!drawer) return;
      const first = drawer.querySelector<HTMLElement>(focusableSelector);
      (first || drawer).focus({ preventScroll: true });
    };
    const raf = typeof window.requestAnimationFrame === "function" ? window.requestAnimationFrame(focusDrawer) : (focusDrawer(), 0);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setAgentDrawerOpen(false);
        agentTriggerRef.current?.focus({ preventScroll: true });
        return;
      }
      if (event.key !== "Tab") return;
      const drawer = agentDrawerRef.current;
      if (!drawer) return;
      const focusables = Array.from(drawer.querySelectorAll<HTMLElement>(focusableSelector))
        .filter(el => el.offsetParent !== null || el === document.activeElement);
      if (focusables.length === 0) {
        event.preventDefault();
        drawer.focus({ preventScroll: true });
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey) {
        if (active === first || !active || !drawer.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !active || !drawer.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      if (raf && typeof window.cancelAnimationFrame === "function") window.cancelAnimationFrame(raf);
      if (typeof window.removeEventListener === "function") {
        window.removeEventListener("keydown", onKeyDown);
      }
    };
  }, [agentDrawerOpen]);

  useEffect(() => {
    if (mode !== "analysis" || typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      if (typeof document !== "undefined" && typeof document.querySelector === "function") {
        if (document.querySelector("dialog[open]") || document.querySelector('[data-overlay="open"]')) return;
      }
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = typeof target.tagName === "string" ? target.tagName.toUpperCase() : "";
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) return;
      }
      if (event.key === "Escape" && !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
        if (!agentDrawerOpen && !monitorEditorOpen && !quickTradeOpen && !quickPlanTarget && onBack) {
          event.preventDefault();
          onBack();
        }
        return;
      }
      if (!event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
        if (event.key === "[" && onPrevStock) {
          event.preventDefault();
          onPrevStock();
          return;
        }
        if (event.key === "]" && onNextStock) {
          event.preventDefault();
          onNextStock();
          return;
        }
      }
      if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      if (event.key === "ArrowLeft" && onBack) {
        event.preventDefault();
        onBack();
      } else if (event.key === "ArrowUp" && onPrevStock) {
        event.preventDefault();
        onPrevStock();
      } else if (event.key === "ArrowDown" && onNextStock) {
        event.preventDefault();
        onNextStock();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      if (typeof window.removeEventListener === "function") {
        window.removeEventListener("keydown", onKey);
      }
    };
  }, [mode, onBack, onNextStock, onPrevStock, agentDrawerOpen, monitorEditorOpen, quickTradeOpen, quickPlanTarget]);

  const normalizedLimitUps = useMemo<Array<LimitUpStock & BoardStock>>(() => (
    (limitUps || []).map((row) => ({
      ...row,
      code: String(row.code || ""),
      name: String(row.name || row.code || ""),
      secid: String(row.secid || ""),
      consecutiveBoards: Number(row.consecutiveBoards || 0)
    }))
  ), [limitUps]);

  if (mode === "analysis" && !payload) {
    return (
      <EmptyState
        analysisTarget={analysisTarget}
        backLabel={backLabel}
        onBack={onBack}
        loading={loading}
        error={error}
        onRetry={onRetry}
      />
    );
  }

  if (mode === "pool" || !payload) {
    return (
      <LimitPoolWorkspaceView
        live={live}
        loading={loading}
        error={error}
        discovering={discovering}
        onDiscover={onDiscover}
        hasLimitUps={Boolean(limitUps?.length)}
        normalizedLimitUps={normalizedLimitUps}
        limitPoolMeta={limitPoolMeta}
        onOpen={onOpen}
        onAdd={onAdd}
        onToggleFavorite={onToggleFavorite}
        onOpenMonitor={onOpenMonitor}
        isFavorite={isFavorite}
        onShowToast={onShowToast}
      />
    );
  }

  const { quote, analysis: a, sector, history, announcements, security } = payload;
  const {
    assetLabel,
    isGeneralStock,
    sealWatchRelevant,
    latestPrice,
    changePercent,
    priceAvailable,
    up,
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
  } = deriveMarketWorkspaceMetrics(payload, settings, paperSummary);

  const canDrillSector = Boolean(!assetLabel && sectorDisplayName && sectorDisplayName !== "未分类" && onNavigateView);
  const inComparePool = Boolean(activeSecurityCode && compareCodes?.has(activeSecurityCode));
  const paperExecutionButtonClass = `primary-btn paper-trade-btn ${
    paperExecutionReadiness.level === "wait" ? "paper-trade-btn--wait" : ""
  }`;
  const executionDecisionRows = Array.isArray(executionDecisionLog)
    ? (showFullExecutionDecisionLog ? executionDecisionLog : executionDecisionLog.slice(0, 5))
    : [];
  const hasMoreExecutionDecisionLog = Array.isArray(executionDecisionLog) && executionDecisionLog.length > 5;

  return (
    <div className="terminal-analysis-layout">
      <PageHeading
        eyebrow={assetLabel
          ? `${assetLabel} · 实时行情`
          : canDrillSector
            ? (
              <span className="mw-eyebrow-line">
                <button
                  type="button"
                  className="mw-eyebrow-sector-btn"
                  title={`点击查看「${sectorDisplayName}」板块成分股与强度排行`}
                  onClick={() => {
                    requestOpenSector({
                      code: /^\d{6}$/.test(String(sector?.code || "")) ? String(sector!.code) : "",
                      name: sectorDisplayName,
                      boardType: "industry"
                    });
                    onNavigateView!("sectors");
                  }}
                >
                  {sectorDisplayName} ↗
                </button>
                {` · ${stockStatusTag} · ${providerTag}`}
              </span>
            )
            : `${sectorDisplayName || "A股"} · ${stockStatusTag} · ${providerTag}`}
        title={
          <span className="stock-title">
            {quote.name}<small>{quote.code}</small>
            <em className={`market-pill ${security.thscode?.endsWith("SH") ? "sh" : "sz"}`}>
              {security.thscode?.split(".")[1] || "A"}
            </em>
          </span>
        }
        description={`数据更新于 ${formatShanghaiTime(payload.updatedAt)}`}
        actions={
          <>
            <button className="secondary-btn analysis-back-btn" onClick={onBack} title="返回来源列表 (Esc / Alt+←)">
              <ChevronLeft size={17} />
              {backLabel}
            </button>
            {(onPrevStock || onNextStock) && (
              <span className="analysis-seq-nav" role="group" aria-label="列表顺序切股">
                <button
                  type="button"
                  className="secondary-btn icon-only-btn"
                  disabled={!onPrevStock}
                  onClick={onPrevStock}
                  title={`上一只股票${seqPosition?.prevName ? `：${seqPosition.prevName}` : ""} ([ 或 Alt+↑)`}
                  aria-label="上一只股票"
                >
                  <ChevronLeft size={15} />
                </button>
                {seqPosition && seqPosition.total > 1 && (
                  <small className="analysis-seq-count" title="按 [ / ] 或 Alt+↑ / Alt+↓ 按当前列表顺序切股">
                    {seqPosition.index}/{seqPosition.total}
                  </small>
                )}
                <button
                  type="button"
                  className="secondary-btn icon-only-btn"
                  disabled={!onNextStock}
                  onClick={onNextStock}
                  title={`下一只股票${seqPosition?.nextName ? `：${seqPosition.nextName}` : ""} (] 或 Alt+↓)`}
                  aria-label="下一只股票"
                >
                  <ChevronRight size={15} />
                </button>
              </span>
            )}
            <button className="secondary-btn" onClick={onToggleWatch}>
              {isWatched ? <BookmarkCheck size={17} /> : <Bookmark size={17} />}
              {isWatched ? "已加入自选" : "加入自选"}
            </button>
            {notes && /^\d{6}$/.test(String(security?.code || "")) && <QuickNote api={notes}
              stock={{ code: security.code, name: String(quote.name || security.name || security.code).slice(0, 16), secid: String(security.secid || inferSecid(security.code)) }} />}
            {onOpenBacktest && <button className="secondary-btn" onClick={() => onOpenBacktest(security)}>
              <LineChart size={17} />
              运行回测
            </button>}
            <button className="primary-btn" onClick={onRetry} disabled={loading}>
              {loading ? <LoaderCircle className="spin" size={17} /> : <RefreshCw size={17} />}
              刷新个股
            </button>
          </>
        }
      />

      {payload.warning && <div className="warning-banner"><CircleAlert size={17} />{payload.warning}</div>}

      <section className="hero-grid">
        <div className="price-card panel">
          <div className="price-block">
            <span>最新价</span>
            <strong className={priceAvailable ? (up ? "red" : "green") : ""}>{priceAvailable ? fmt(latestPrice) : "--"}</strong>
            {priceAvailable ? (
              <div className={changePercent === null ? "" : up ? "red" : "green"}>
                {changePercent === null ? null : up ? <TrendingUp size={17} /> : <TrendingDown size={17} />}
                {changePercent === null
                  ? "涨跌幅待补"
                  : <>{up ? "+" : ""}{fmt(quote.change)} &nbsp; {up ? "+" : ""}{fmt(changePercent)}%</>}
              </div>
            ) : (
              <div>暂无有效行情</div>
            )}
          </div>
          <div className="quote-grid">
            <Metric label="今开" value={fmt(quote.open)} />
            <Metric label="最高" value={fmt(quote.high)} tone="red" />
            <Metric label="最低" value={fmt(quote.low)} tone="green" />
            <Metric label="昨收" value={fmt(quote.preClose)} />
            <Metric label="换手" value={`${fmt(quote.turnover)}%`} />
            <Metric label="成交额" value={fmtMoney(quote.amount)} />
            <Metric label="振幅" value={amplitudePct !== null ? `${fmt(amplitudePct)}%` : "--"} />
            <Metric
              label={floatCapInBn !== null ? "流通 / 总市值" : "总市值"}
              value={
                floatCapInBn !== null && marketCapInBn !== null
                  ? `${fmt(floatCapInBn)} / ${fmt(marketCapInBn)}亿`
                  : marketCapInBn !== null
                    ? `${fmt(marketCapInBn)}亿`
                    : floatCapInBn !== null
                      ? `${fmt(floatCapInBn)}亿`
                      : "--"
              }
            />
            {computedLimitPrices ? (
              <Metric
                label="涨停 / 跌停"
                value={`${computedLimitPrices.up !== null ? fmt(computedLimitPrices.up) : "--"} / ${computedLimitPrices.down !== null ? fmt(computedLimitPrices.down) : "--"}`}
              />
            ) : (
              <Metric label="量比" value={nullableNumber(a.volumeRatio) !== null ? `${fmt(a.volumeRatio)}x` : "--"} />
            )}
          </div>
        </div>

        <div className={`score-card panel ${scoreTone}`}>
          <div className="score-ring" style={{ "--score": `${(a.mrs ?? 0) * 3.6}deg` } as CSSProperties}>
            <div><strong>{a.mrs ?? 0}</strong><span>MRS</span></div>
          </div>
          <div className="score-copy">
            <span className="grade">等级 {a.grade}</span>
            <h3>{signal}</h3>
            <p>{assetLabel
              ? `${assetLabel} · 技术结构与多周期 K 线`
              : a.limitEvent
                ? `${a.exactNode || a.nextNode || "观察期"} · ${a.trendLabel}`
                : "近60个交易日暂无涨停事件 · 通用行情分析"}</p>
          </div>
          <div className="score-components">
            <MiniBar label="个股结构" value={a.structureScore ?? 0} />
            <MiniBar label="板块强度" value={a.sectorScore ?? 0} />
            <MiniBar label="资讯驱动" value={a.infoScore ?? 0} />
          </div>
        </div>
      </section>

      {(() => {
        const activeCode = String(quote.code || security.code || "");
        const activeName = String(quote.name || security.name || activeCode);
        const resolvedAssetType = security.assetType || inferAssetType(activeCode);
        const isConvertibleBond = resolvedAssetType === "convertibleBond" || isConvertibleBondCode(activeCode);
        const isT0Asset = isConvertibleBond || detectT0(activeCode, activeName);
        const priceDigits = priceDecimalsOf(activeCode);
        const priceTick = priceTickOf(activeCode);
        const matchedHoldingItem: HoldingItem | null = Array.isArray(holdings)
          ? (holdings.find((item) => item?.code === activeCode) || null)
          : null;
        const matchedHolding = Boolean(matchedHoldingItem);
        const liveLatestNum = Number(quote.latest);
        const hasLivePrice = Number.isFinite(liveLatestNum) && liveLatestNum > 0;
        const holdingCost = matchedHoldingItem ? Number(matchedHoldingItem.costPrice) : 0;
        const holdingShares = matchedHoldingItem ? Number(matchedHoldingItem.shares) : 0;
        const sellableShares = matchedHoldingItem
          ? (isT0Asset
              ? holdingShares
              : typeof matchedHoldingItem.sellableShares === "number" && Number.isFinite(matchedHoldingItem.sellableShares)
                ? Math.max(0, Math.min(holdingShares, Math.floor(matchedHoldingItem.sellableShares)))
                : holdingShares)
          : 0;
        const quickTradePresets = computeHoldingTradeSharePresets({
          code: activeCode,
          side: quickTradeSide,
          totalShares: holdingShares,
          sellableShares: matchedHoldingItem && (matchedHoldingItem.sellableShares !== undefined || isT0Asset) ? sellableShares : undefined
        });
        const holdingFloatingPnl = matchedHoldingItem && hasLivePrice ? (liveLatestNum - holdingCost) * holdingShares : null;
        const holdingFloatingPct = matchedHoldingItem && hasLivePrice && holdingCost > 0
          ? ((liveLatestNum - holdingCost) / holdingCost) * 100
          : null;
        const activeMonitorConfig = monitors?.configs?.[activeCode] || null;
        const monitorStopPrice = computeMonitorStopPrice(activeMonitorConfig);
        const planStopPrice = !assetLabel && tradePlan.stopLossPrice ? Number(tradePlan.stopLossPrice) : null;
        const effectiveStop = monitorStopPrice ?? planStopPrice;
        const stopDistancePct = effectiveStop && hasLivePrice
          ? ((liveLatestNum - effectiveStop) / liveLatestNum) * 100
          : null;

        const applyQuickStop = (stopPct: number) => {
          if (!monitors?.save) return;
          const refPrice = hasLivePrice ? liveLatestNum : (holdingCost > 0 ? holdingCost : null);
          const nextCfg = buildStopLossMonitorConfig(refPrice, stopPct, activeMonitorConfig);
          if (!nextCfg) return;
          const ok = monitors.save(activeCode, nextCfg);
          if (ok) {
            const targetStop = computeMonitorStopPrice(nextCfg);
            onShowToast?.(
              targetStop
                ? `${activeName} 已启用盯盘止损 ≤ ${targetStop.toFixed(priceDigits)} (${stopPct}%)`
                : `${activeName} 已启用盘中跌幅 ≤ ${stopPct}% 预警`
            );
          }
        };

        const submitQuickTrade = async (event: FormEvent) => {
          event.preventDefault();
          if (!onQuickHoldingTrade || quickTradeSubmitting) return;
          setQuickTradeSubmitting(true);
          try {
            const ok = await onQuickHoldingTrade({
              code: activeCode,
              name: activeName,
              secid: security.secid,
              side: quickTradeSide,
              shares: Number(quickTradeShares),
              price: Number(quickTradePrice)
            });
            if (ok) {
              setQuickTradeOpen(false);
            }
          } finally {
            setQuickTradeSubmitting(false);
          }
        };

        const topHighlight = Array.isArray(a.highlights) && a.highlights.length
          ? String(a.highlights[0])
          : String(a.trendLabel || "结构观察中");
        const topRisk = Array.isArray(a.risks) && a.risks.length
          ? String(a.risks[0])
          : (!assetLabel && !hasTradePlan && killReasonsText ? killReasonsText : "暂未发现显著风控风险");
        const stopText = tradePlan.stopLossPrice ? fmt(tradePlan.stopLossPrice, priceDigits) : "按关键支撑";
        const targetText = tradePlan.takeProfitPrice ? fmt(tradePlan.takeProfitPrice, priceDigits) : "动态跟踪";
        const humanVerdict = assetLabel
          ? `${assetLabel}实时跟踪（${a.trendLabel || signal}），支持在上方工具栏记持仓、设止损盯盘、加入驾驶舱或侧边问 AI；核心关注：${topHighlight}`
          : hasTradePlan
            ? `可按计划执行（${signal}），建议仓位 ${tradePlan.positionSizePercent ?? "--"}%，止损 ${stopText} / 止盈 ${targetText}；最大约束：${topRisk}`
            : `当前以观望等待为主（${killReasonsText || "尚未同时满足全部入场门槛"}）；核心关注：${topHighlight}`;
        const agentContext = {
          origin: "market_workspace",
          grade: a.grade,
          mrs: a.mrs,
          signal,
          watched: Boolean(isWatched),
          holding: matchedHolding,
          ...(hasLivePrice ? { latestPrice: liveLatestNum } : {}),
          ...(matchedHoldingItem ? { costPrice: matchedHoldingItem.costPrice, holdingShares: matchedHoldingItem.shares } : {}),
          topHighlight,
          topRisk
        };
        return (
          <>
            <section className="panel mw-action-bar" aria-label="交易联动工具栏">
              <div className="mw-holding-live-info">
                {matchedHoldingItem ? (
                  <>
                    <span className="mw-holding-chip">
                      <b>持仓</b>
                      {maskSensitiveText(`${fmt(holdingShares, 0)} 股`, privacyMask)}
                    </span>
                    <span className="mw-holding-stat">
                      成本 <b>{fmt(holdingCost, priceDigits)}</b>
                    </span>
                    {holdingFloatingPct !== null && (
                      <span className={`mw-holding-stat ${holdingFloatingPct >= 0 ? "tone-up" : "tone-down"}`}>
                        浮盈 <b>{holdingFloatingPct >= 0 ? "+" : ""}{holdingFloatingPct.toFixed(2)}%</b>
                        {holdingFloatingPnl !== null && (
                          <small> ({maskSensitiveText(`${holdingFloatingPnl >= 0 ? "+" : ""}${fmtMoney(holdingFloatingPnl)}`, privacyMask)})</small>
                        )}
                      </span>
                    )}
                    <span className="mw-holding-stat">
                      {effectiveStop ? (
                        <>
                          {monitorStopPrice ? "盯盘损 " : "参考损 "}
                          <b>{effectiveStop.toFixed(priceDigits)}</b>
                          {stopDistancePct !== null && <small> (距现价 {stopDistancePct.toFixed(1)}%)</small>}
                        </>
                      ) : (
                        <small className="tone-warn">尚未设止损盯盘</small>
                      )}
                    </span>
                  </>
                ) : (
                  <span className="mw-holding-empty">
                    当前未持有 {activeName} · 支持在此直接建仓记账、设自动止损或侧边问 AI
                  </span>
                )}
              </div>

              <div className="mw-action-buttons">
                {onQuickHoldingTrade && (
                  <button
                    type="button"
                    className={`secondary-btn mw-action-btn${quickTradeOpen ? " active" : ""}`}
                    onClick={() => {
                      setQuickTradeSide("buy");
                      if (!quickTradeOpen) {
                        setQuickTradeShares(String(paperLotRule(activeCode).min));
                      }
                      if (hasLivePrice) setQuickTradePrice(liveLatestNum.toFixed(priceDigits));
                      setQuickTradeOpen(v => !v);
                    }}
                  >
                    <PlusCircle size={14} />
                    {matchedHolding ? "加减仓记账" : "+ 建仓记持仓"}
                  </button>
                )}
                {monitors?.save && (
                  <button
                    type="button"
                    className={`secondary-btn mw-action-btn${activeMonitorConfig?.enabled ? " active" : ""}`}
                    onClick={() => applyQuickStop(-5)}
                    title={monitorStopPrice ? `当前盯盘止损 ≤ ${monitorStopPrice.toFixed(priceDigits)}，点击按最新价重算 -5%` : "按现价或成本 -5% 一键开启价格预警"}
                  >
                    <Bell size={14} />
                    {monitorStopPrice ? `盯盘损 ${monitorStopPrice.toFixed(priceDigits)}` : "设 -5% 止损"}
                  </button>
                )}
                {monitors?.save && !monitorStopPrice && (
                  <button
                    type="button"
                    className="secondary-btn mw-action-btn"
                    onClick={() => applyQuickStop(-7)}
                    title="按现价或成本 -7% 一键开启价格预警"
                  >
                    -7%
                  </button>
                )}
                {monitors?.save && (
                  <button
                    type="button"
                    className={`secondary-btn mw-action-btn${monitorEditorOpen ? " active" : ""}`}
                    aria-expanded={monitorEditorOpen}
                    onClick={() => setMonitorEditorOpen(v => !v)}
                    title="设置自定义价格、涨跌幅、换手或成交额提醒条件"
                  >
                    <SlidersHorizontal size={14} />
                    自定义盯盘
                  </button>
                )}
                {/^\d{6}$/.test(activeCode) && (
                  <button
                    type="button"
                    className="secondary-btn mw-action-btn"
                    onClick={() => {
                      const refPrice = hasLivePrice ? liveLatestNum : nullableNumber(quote.preClose);
                      const initialStopPrice = !assetLabel ? nullableNumber(tradePlan.stopLossPrice) : null;
                      const initialTargetPrice = !assetLabel ? nullableNumber(tradePlan.takeProfitPrice) : null;
                      setQuickPlanTarget({
                        code: activeCode,
                        name: activeName,
                        secid: security.secid,
                        assetType: resolvedAssetType,
                        referencePrice: refPrice,
                        initialStopPrice,
                        initialTargetPrice,
                        planSourceLabel: initialStopPrice || initialTargetPrice ? "个股研判计划" : undefined,
                        source: assetLabel ? `${assetLabel}详情` : "个股详情",
                        defaultNote: assetLabel ? `${assetLabel}详情加入驾驶舱` : (tradePlan.signal ? `研判信号 ${tradeSignalLabel(tradePlan.signal)}` : "个股详情加入驾驶舱")
                      });
                    }}
                    title={plannedCodes.has(activeCode) ? "已在今日驾驶舱，点击可调整买点与止损" : (!assetLabel && tradePlan.stopLossPrice ? "按个股研判止损与目标价预填加入今日驾驶舱" : "一键加入今日驾驶舱（按现价设买入区 -1%~+2%、止损 -6%，保留 5 个交易日）")}
                  >
                    <ClipboardPlus size={14} />
                    {plannedCodes.has(activeCode) ? "已在驾驶舱" : "+驾驶舱"}
                  </button>
                )}
                {onTransferToT && !isConvertibleBond && (
                  <button
                    type="button"
                    className="secondary-btn mw-action-btn"
                    onClick={() => onTransferToT({ code: activeCode, name: activeName, secid: security.secid || inferSecid(activeCode), assetType: resolvedAssetType })}
                  >
                    <ArrowLeftRight size={14} />
                    转做T
                  </button>
                )}
                {onAddToCompare && /^\d{6}$/.test(activeCode) && (
                  <button
                    type="button"
                    className={`secondary-btn mw-action-btn${inComparePool ? " active" : ""}`}
                    onClick={() => onAddToCompare({ code: activeCode, name: activeName, secid: security.secid || inferSecid(activeCode), assetType: resolvedAssetType }, false)}
                    title={inComparePool ? "已在多股对比池，点击移出" : "加入多股对比池与其他候选横向 PK"}
                  >
                    <BarChart3 size={14} />
                    {inComparePool ? "已在对比" : "+对比"}
                  </button>
                )}
                {inComparePool && onNavigateView && (
                  <button
                    type="button"
                    className="secondary-btn mw-action-btn"
                    onClick={() => onNavigateView("compare")}
                    title="打开多股对比工作区"
                  >
                    <ExternalLink size={13} />
                    看对比
                  </button>
                )}
                {canOpenAgent() && (
                  <button
                    ref={agentTriggerRef}
                    type="button"
                    className={`secondary-btn mw-action-btn${agentDrawerOpen ? " active" : ""}`}
                    aria-expanded={agentDrawerOpen}
                    aria-controls="mw-agent-drawer"
                    onClick={() => setAgentDrawerOpen(v => !v)}
                  >
                    <MessagesSquare size={14} />
                    {agentDrawerOpen ? "收起侧边 AI" : "侧边问 AI"}
                  </button>
                )}
              </div>
            </section>

            <QuickPlanModal
              target={quickPlanTarget}
              onClose={() => setQuickPlanTarget(null)}
              onSaved={res => onShowToast?.(res.message)}
              onError={msg => onShowToast?.(msg)}
            />

            {monitorEditorOpen && monitors?.save && (
              <div className="panel mw-quick-monitor-panel">
                <StockMonitorEditor
                  key={activeCode}
                  stock={{ code: activeCode, name: activeName }}
                  config={activeMonitorConfig ?? undefined}
                  onSave={nextConfig => {
                    const ok = monitors.save(activeCode, nextConfig);
                    if (ok) {
                      if (!isWatched) onAdd({ code: activeCode, name: activeName, secid: security.secid });
                      setMonitorEditorOpen(false);
                      onShowToast?.(`已保存 ${activeName} 自定义盯盘条件`);
                    }
                    return ok;
                  }}
                  onCancel={() => setMonitorEditorOpen(false)}
                />
              </div>
            )}

            {quickTradeOpen && onQuickHoldingTrade && (
              <form className="panel mw-quick-trade-panel" noValidate onSubmit={e => void submitQuickTrade(e)} aria-label="快捷加减仓记账">
                <div className="mw-quick-trade-sides" role="group" aria-label="买卖方向">
                  <button
                    type="button"
                    className={quickTradeSide === "buy" ? "active buy" : ""}
                    onClick={() => setQuickTradeSide("buy")}
                  >
                    + 买入/加仓
                  </button>
                  <button
                    type="button"
                    className={quickTradeSide === "sell" ? "active sell" : ""}
                    disabled={!matchedHolding}
                    onClick={() => setQuickTradeSide("sell")}
                  >
                    - 卖出/减仓
                  </button>
                </div>
                <label className="mw-quick-trade-field">
                  <span>
                    股数
                    {quickTradeSide === "sell" && matchedHoldingItem && (
                      <small className="mw-quick-trade-t1-hint">
                        {" · "}可卖 {maskSensitiveText(`${sellableShares.toLocaleString("zh-CN")} 股`, privacyMask)}
                        {!isT0Asset && sellableShares < holdingShares
                          ? `（T+1锁仓 ${maskSensitiveText(`${(holdingShares - sellableShares).toLocaleString("zh-CN")} 股`, privacyMask)}）`
                          : isT0Asset
                            ? "（T+0）"
                            : ""}
                      </small>
                    )}
                  </span>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={quickTradeShares}
                    onChange={e => setQuickTradeShares(e.target.value)}
                    aria-label="快捷成交股数"
                  />
                </label>
                {quickTradePresets.length > 0 && (
                  <div className="holdings-lot-pills mw-quick-trade-presets" role="group" aria-label="快捷股数档位">
                    {quickTradePresets.map(preset => (
                      <button
                        key={`${preset.label}-${preset.shares}`}
                        type="button"
                        className={`holdings-lot-pill${quickTradeShares.trim() === String(preset.shares) ? " active" : ""}`}
                        onClick={() => setQuickTradeShares(String(preset.shares))}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                )}
                <label className="mw-quick-trade-field">
                  <span>成交均价</span>
                  <input
                    type="number"
                    step={String(priceTick)}
                    min={String(priceTick)}
                    value={quickTradePrice}
                    onChange={e => setQuickTradePrice(e.target.value)}
                    placeholder={hasLivePrice ? liveLatestNum.toFixed(priceDigits) : "输入价格"}
                    aria-label="快捷成交均价"
                  />
                </label>
                <button type="submit" className="primary-btn" disabled={quickTradeSubmitting}>
                  {quickTradeSubmitting ? "记账中…" : "确认记账"}
                </button>
                <button type="button" className="secondary-btn" onClick={() => setQuickTradeOpen(false)}>取消</button>
              </form>
            )}

            <section className="panel executive-synthesis" data-executive-synthesis="true" aria-label="AI 与量化协同速览">
              <div className="executive-synthesis-meta">
                <span className={`synthesis-badge ${scoreTone}`}>{`等级 ${a.grade || "--"} · MRS ${a.mrs ?? "--"} · ${signal}`}</span>
                {matchedHolding && <span className="synthesis-pill holding">已持仓</span>}
                {isWatched && <span className="synthesis-pill watch">已自选</span>}
                {!assetLabel && hasTradePlan && <span className="synthesis-pill buy">计划可交易</span>}
              </div>
              <div className="executive-synthesis-copy">
                <span className="executive-synthesis-verdict"><b>核心结论</b>{humanVerdict}</span>
                <span><b>主看点</b>{topHighlight}</span>
                <span><b>主风险</b>{topRisk}</span>
              </div>
              {canOpenAgent() && (
                <button
                  type="button"
                  className="secondary-btn executive-synthesis-btn"
                  onClick={() => openAgentFor({ code: activeCode, name: activeName, assetType: security.assetType }, "full", agentContext)}
                >
                  <MessagesSquare size={15} />
                  全屏 AI 研报
                </button>
              )}
            </section>

            {agentDrawerOpen && canOpenAgent() && (
              <aside id="mw-agent-drawer" ref={agentDrawerRef} tabIndex={-1} className="panel mw-agent-drawer" role="dialog" aria-label="个股侧边 AI 问股">
                <header className="mw-agent-drawer-head">
                  <div>
                    <MessagesSquare size={15} />
                    <b>{activeName} ({activeCode}) · 侧边问答</b>
                  </div>
                  <div className="mw-agent-drawer-actions">
                    <button
                      type="button"
                      className="secondary-btn"
                      onClick={() => openAgentFor({ code: activeCode, name: activeName, assetType: security.assetType }, "full", agentContext)}
                    >
                      全屏对话
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="关闭侧边问股"
                      onClick={() => {
                        setAgentDrawerOpen(false);
                        agentTriggerRef.current?.focus({ preventScroll: true });
                      }}
                    >
                      <X size={15} />
                    </button>
                  </div>
                </header>
                <div className="mw-agent-drawer-body">
                  <WorkspaceErrorBoundary label="侧边 AI 问股" compact>
                    <Suspense fallback={<LoadingState />}>
                      <EmbeddedAiAgentView
                        key={activeCode}
                        holdings={holdings}
                        embeddedFocus={resolvedAssetType === "etf" ? { kind: "etf", code: activeCode, name: activeName } : { code: activeCode, name: activeName }}
                        embeddedMode="stock-drawer"
                        userContext={agentContext}
                        onOpenStock={onOpen}
                        onOpenSettings={onOpenSettings ? () => onOpenSettings("ai") : undefined}
                      />
                    </Suspense>
                  </WorkspaceErrorBoundary>
                </div>
              </aside>
            )}
          </>
        );
      })()}

      <section className="content-grid">
        <TrendChartPanel
          live={live}
          security={security}
          dailyHistory={history}
          eventDate={a.limitEvent?.date}
          support={a.limitEvent?.low}
          trendLabel={a.trendLabel}
        />

        <div className="panel node-panel">
          <PanelTitle
            title={assetLabel ? "行情结构" : isGeneralStock ? "通用行情结构" : "事件观察窗"}
            subtitle={assetLabel
              ? "主动搜索专属，不进入涨停观察池"
              : isGeneralStock
                ? "手工搜索、自选、持仓与多股对比均可分析"
                : "按交易日计算"}
            icon={Target}
          />
          {assetLabel ? (
            <div className="asset-search-scope-note">
              <b>{assetLabel} 行情已接入</b>
              <span>支持实时价格、分时与多周期 K 线；涨停日、T+节点和连板数据不适用于该标的。</span>
            </div>
          ) : isGeneralStock ? (
            <div className="asset-search-scope-note">
              <b>普通 A 股行情与技术分析已接入</b>
              <span>近期没有涨停事件，因此不生成 T+ 节点和封板质量；实时行情、趋势、量价、板块比较与回测仍可正常使用。</span>
            </div>
          ) : (
            <>
              <Timeline daysSince={a.daysSince ?? null} />
              <div className="event-facts">
                <Fact label="涨停日期" value={a.limitEvent?.date || "未识别"} />
                <Fact label="关键支撑" value={a.limitEvent ? `¥ ${fmt(a.limitEvent.low)}` : "--"} />
                <Fact label="距支撑位" value={`${(a.supportDistance ?? 0) >= 0 ? "+" : ""}${fmt(a.supportDistance)}%`} tone={a.heldSupport ? "good" : "risk"} />
                <Fact label="锚定均价" value={a.avwap ? `¥ ${fmt(a.avwap)}` : "--"} />
              </div>
            </>
          )}
        </div>
      </section>

      {!assetLabel ? <LimitSealPanel code={String(quote.code || security.code || "")} enabled={live && sealWatchRelevant} /> : null}

      {security.assetType !== "convertibleBond" ? (
        <StockTapePanel code={String(quote.code || security.code || "")} live={live} digits={security.assetType === "etf" ? 3 : 2} />
      ) : null}

      {security.assetType !== "convertibleBond" ? <DsaScorePanel history={history} /> : null}

      {!assetLabel ? <StockDragonTigerPanel code={String(quote.code || security.code || "")} /> : null}

      {!assetLabel && payload.sector && /^\d{6}$/.test(String(payload.sector.code || "")) ? (
        <StockPeersPanel
          code={String(quote.code || security.code || "")}
          selfName={String(quote.name || security.name || "")}
          sectorCode={String(payload.sector.code)}
          sectorName={payload.sector.name}
          live={live}
          compareCodes={compareCodes}
          onAddToCompare={onAddToCompare}
          onBatchCompare={onBatchCompare}
          onOpen={onOpen}
        />
      ) : null}

      {!assetLabel && (() => {
        const activeCode = quote.code || security.code;
        const activeName = quote.name || security.name;
        const matchedHoldingItem = Array.isArray(holdings) ? (holdings.find((item) => item?.code === activeCode) || null) : null;
        const liveLatestNum = Number(quote.latest);
        const hasLivePrice = Number.isFinite(liveLatestNum) && liveLatestNum > 0;
        const topHighlight = Array.isArray(a.highlights) && a.highlights.length ? String(a.highlights[0]) : String(a.trendLabel || "结构观察中");
        const topRisk = Array.isArray(a.risks) && a.risks.length ? String(a.risks[0]) : (!hasTradePlan && killReasonsText ? killReasonsText : "暂未发现显著风控风险");
        const reviewAgentContext = {
          origin: "market_workspace",
          grade: a.grade,
          mrs: a.mrs,
          signal,
          watched: Boolean(isWatched),
          holding: Boolean(matchedHoldingItem),
          ...(hasLivePrice ? { latestPrice: liveLatestNum } : {}),
          ...(matchedHoldingItem ? { costPrice: matchedHoldingItem.costPrice, holdingShares: matchedHoldingItem.shares } : {}),
          topHighlight,
          topRisk
        };
        return <AiStockReviewPanel security={{ code: activeCode, name: activeName, assetType: security.assetType }} agentContext={reviewAgentContext} />;
      })()}

      <MarketDataStatusPanel
        federation={payload.dataFederation}
        actualProvider={payload.actualProvider}
        updatedAt={payload.updatedAt}
      />

      <section className="signal-grid">
        {assetLabel ? (
          <SignalCard icon={ShieldCheck} label="标的范围" value="搜索专属" detail="默认池隐藏，不触发涨停策略" good />
        ) : isGeneralStock ? (
          <SignalCard icon={ShieldCheck} label="涨停事件" value="近60日未识别" detail="仅跳过涨停事件因子，不影响通用行情分析" good />
        ) : (
          <SignalCard
            icon={ShieldCheck}
            label="关键位防守"
            value={a.heldSupport ? "支撑有效" : "支撑失效"}
            detail={(() => {
              const lows = a.limitEvent
                ? history
                    .filter((x) => String(x.date || "") >= String(a.limitEvent?.date || ""))
                    .map((x) => nullableNumber(x.low))
                    .filter((v): v is number => v !== null && v > 0)
                : [];
              return `观察期最低价 ${lows.length ? fmt(Math.min(...lows)) : "--"}`;
            })()}
            good={Boolean(a.heldSupport)}
          />
        )}
        <SignalCard icon={Activity} label="量价状态" value={(a.volumeRatio ?? 0) < 0.8 ? "缩量整理" : (a.volumeRatio ?? 0) < 1.5 ? "量能温和" : "量能放大"} detail={`量能倍数 ${fmt(a.volumeRatio)} · 相对换手 ${fmt(a.relativeTurnover)}`} good={(a.volumeRatio ?? 0) < 1.5} />
        <SignalCard icon={TrendingUp} label="均线趋势" value={a.trendLabel || "--"} detail={`MA5-MA20 发散 ${fmt(a.divergence)}%`} good={Boolean(a.maBull && a.slopesUp)} />
        {assetLabel ? (
          <SignalCard icon={Gauge} label="市场参照" value="中性比较" detail="不纳入涨停板块强度排名" good />
        ) : (
          <SignalCard icon={Gauge} label="相对板块" value={`${(a.rsSector ?? 0) >= 0 ? "+" : ""}${fmt(a.rsSector)}%`} detail={`个股3日 ${fmt(a.stockReturn3)}%`} good={(a.rsSector ?? 0) >= 0} />
        )}
      </section>

      {a.limitEvent ? (
        <details className="mw-secondary-details">
          <summary>
            首板品质与封板明细（{a.firstBoardQuality?.score ?? "--"} 分 · 点击展开次级证据）
          </summary>
          <FirstBoardQualityPanel quality={a.firstBoardQuality} />
        </details>
      ) : null}

      <section className="panel strategy-status-panel">
        <PanelTitle
          title="当前策略组合"
          subtitle="逐项显示实际结果；风险否决始终执行"
          icon={SlidersHorizontal}
          badge={a.alertQualified ? "已达到提醒条件" : `${a.strategyMatched || 0} / ${a.strategyTotal || settings?.selectedStrategies?.length || 0} 符合`}
        />
        <div className={`qualification-strip ${a.alertQualified ? "qualified" : "waiting"}`}>
          {a.alertQualified ? <CheckCircle2 size={18} /> : <CircleDot size={18} />}
          <div>
            <b>{a.alertQualified ? "策略、分数、节点和风险过滤均通过" : "当前未触发提醒"}</b>
            <small>
              匹配率 {a.strategyMatchRate || 0}% · MRS {a.mrs}/{a.qualification?.alertScore || settings?.alertScore} ·
              {a.qualification?.exactNodesOnly ? ` 节点 ${a.exactNode || "未到"}` : " 节点不限"} ·
              风险否决 {a.qualification?.riskVetoPassed ? "通过" : "未通过"}
            </small>
          </div>
        </div>
        <details className="mw-secondary-details">
          <summary>
            展开逐项策略检查明细（匹配 {a.strategyMatched || 0} / {(a.strategyResults || []).length} 项）
          </summary>
          <div className="strategy-result-grid">
            {(a.strategyResults || []).map((item) => (
              <div className={`strategy-result ${item.matched ? "matched" : "missed"}`} key={item.id}>
                <span>{item.matched ? "✓" : "×"}</span>
                <div><b>{item.label}</b><small>{item.detail}</small></div>
              </div>
            ))}
          </div>
        </details>
      </section>

      <section className="panel execution-plan-panel">
        <PanelTitle
          title="执行计划与风控"
          subtitle="基于策略与账户风控规则输出可执行动作"
          icon={Target}
          badge={qualityIndex === null ? "未生成执行计划" : `质量评分 ${qualityIndex}`}
        />
        <div className={`qualification-strip ${hasTradePlan ? "qualified" : "waiting"}`}>
          {hasTradePlan ? <CheckCircle2 size={18} /> : <CircleDot size={18} />}
          <div>
            <b>执行信号：{tradeSignalLabel(tradePlan.signal)}</b>
            <small>
              历史边界 {historicalEdge !== null ? `${historicalEdge}%` : "--"}，
              {historicalEdgePassed ? "历史通过" : "历史未通过"}，市值 {marketCap === null ? "未知" : marketCapPassed ? "通过" : "未通过"}
            </small>
          </div>
        </div>
        <div className="mw-exec-takeaways" aria-label="交易执行四要素摘要">
          <div className={`mw-exec-takeaway-card ${hasTradePlan ? "is-buy" : "is-wait"}`}>
            <span>结论与纪律</span>
            <strong>{tradeSignalLabel(tradePlan.signal)}</strong>
            <small>
              {hasTradePlan
                ? `符合 ${passedControlsCount}/${riskControlsPass.length} 项风控门槛`
                : failedGateNames.length > 0
                  ? `受限于：${failedGateNames.slice(0, 3).join("、")}`
                  : (killReasonsText || "等待右侧共振确认")}
            </small>
          </div>
          <div className="mw-exec-takeaway-card">
            <span>建议仓位</span>
            <strong>{tradePlan.positionSizePercent != null ? `${String(tradePlan.positionSizePercent)}%` : "--"}</strong>
            <small>单票上限 {String(tradePlan.maxPositionPercent ?? "--")}% · 风险敞口 {String(tradePlan.atRiskPercent ?? "--")}%</small>
          </div>
          <div className="mw-exec-takeaway-card">
            <span>防守止损位</span>
            <strong className="green">{tradePlan.stopLossPrice ? fmtMoney(tradePlan.stopLossPrice) : "--"}</strong>
            <small>{tradePlan.stopLossDistancePercent ? `止损幅度 ${fmt(tradePlan.stopLossDistancePercent)}%` : "按关键支撑防守"}</small>
          </div>
          <div className="mw-exec-takeaway-card">
            <span>预期止盈 / 赔率</span>
            <strong className="red">{tradePlan.takeProfitPrice ? fmtMoney(tradePlan.takeProfitPrice) : "--"}</strong>
            <small>盈亏比 {String(tradePlan.riskReward ?? tradeProjection.riskReward ?? "--")} · {tradePlan.takeProfitDistancePercent ? `空间 +${fmt(tradePlan.takeProfitDistancePercent)}%` : "动态跟踪"}</small>
          </div>
        </div>
        <div className="mw-paper-inline-row">
          <div>
            <h4>纸面模拟执行</h4>
            <div className="paper-trade-controls">
              <div className="paper-trade-actions">
                <button
                  className={paperExecutionButtonClass}
                  onClick={executePaperTrade}
                  disabled={!canPaperTrade}
                  title={
                    paperExecutionReadiness.level === "block"
                      ? paperExecutionReadiness.summary
                      : paperExecutionReadiness.level === "wait"
                        ? `${paperExecutionReadiness.recommendation}（可继续确认）`
                        : "按当前执行计划模拟开仓"
                  }
                >
                  模拟下单
                </button>
                <button
                  className="secondary-btn"
                  onClick={() => closePaperTradeForCurrent("MANUAL")}
                  disabled={!paperCurrentPositions.length}
                >
                  平掉当前标的
                </button>
              </div>
              <div className="execution-decision-log panel">
                <div className="execution-decision-log-head">
                  <strong>执行决策日志</strong>
                  <div className="execution-decision-log-actions">
                    {!!hasMoreExecutionDecisionLog && (
                      <button
                        className="secondary-btn ghost-btn"
                        onClick={() => setShowFullExecutionDecisionLog((current) => !current)}
                      >
                        {showFullExecutionDecisionLog ? "收起" : "展开"}
                      </button>
                    )}
                    {!!executionDecisionLog.length && (
                      <button
                        className="secondary-btn ghost-btn danger-btn"
                        onClick={onClearExecutionDecisionLog}
                        title="清空决策日志"
                      >
                        清空
                      </button>
                    )}
                  </div>
                </div>
                {!executionDecisionRows.length ? (
                  <div className="execution-decision-empty">暂无决策记录</div>
                ) : (
                  <div className="execution-decision-list">
                    {executionDecisionRows.map((decision) => (
                      <div className={`execution-decision-item execution-decision-item--${decision.level}`} key={decision.id}>
                        <b>
                          {decision.securityCode || "--"} · {decision.summary}
                        </b>
                        <span>
                          来源：{decision.source} · 等级：{decision.level.toUpperCase()} · 结果：{decision.result}
                        </span>
                        {decision.reasons?.length ? <small>{decision.reasons.join("；")}</small> : null}
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <small style={{ color: "var(--muted)", display: "block", marginTop: latestExecutionDecision ? 4 : 8, fontSize: 11 }}>
                {paperSummary.portfolioKill
                  ? `组合风控触发：${paperSummary.portfolioKillReasons.join("；")}`
                  : paperSummary.portfolioKillWarning
                    ? `组合风控预警：${paperSummary.portfolioKillReasons.join("；")}`
                    : paperSummary.dailyStopped
                      ? "今日日内风控已触发，停止新开仓。"
                      : paperSummary.lossStreakBlocked
                        ? `日内连续亏损过载，已触发降仓停手（${paperSummary.lossStreakConsecutive || 0}笔）`
                        : paperSummary.lossStreakConsecutive > 0
                          ? `日内连续亏损 ${paperSummary.lossStreakConsecutive} 笔，减仓系数 ${Math.round((paperSummary.lossStreakMultiplier || 1) * 100)}%`
                          : `可用仓位 ${paperSummary.normalized.openPositions.length} / ${settings.maxOpenPositions}`}
              </small>
            </div>
          </div>
        </div>
        <ExecutionQuantDetails
          passedControlsCount={passedControlsCount}
          riskControlsPass={riskControlsPass}
          tradePlan={tradePlan}
          tradeProjection={tradeProjection}
          executionPolicy={executionPolicy}
          executionRiskProfileLabel={executionRiskProfileLabel}
          killReasonsText={killReasonsText}
        />
      </section>

      <section className="panel paper-sim-panel">
        <details className="mw-paper-details" open={paperSummary.normalized.openPositions.length > 0 || undefined}>
          <summary className="mw-paper-summary">
            <span className="mw-paper-summary-main">
              <Bookmark size={15} />
              <b>纸面交易日志（模拟演练）</b>
              <em className="mw-federation-badge">持仓 {paperSummary.normalized.openPositions.length} 只 · 总交易 {paperSummary.normalized.totalTradeCount || 0} 笔</em>
            </span>
            <small>模拟盘统一归档于「持仓股 → 模拟盘持仓」· 点击展开/收起演练明细</small>
          </summary>
          <div className="mw-paper-body">
            <PaperSimulationGovernanceSummary paperSummary={paperSummary} settings={settings} privacyMask={privacyMask} />
            <div style={{ marginTop: 12 }}>
              <div className="paper-summary-header">
                <h4>当前持仓</h4>
                {paperSummary.normalized.openPositions.length ? (
                  <button
                    type="button"
                    className="secondary-btn"
                    title={typeof closeAllPaperTrades === "function" ? "平掉全部持仓" : "未接入全平回调，将只平掉当前标的"}
                    onClick={() => resolvePaperCloseAllHandler(closeAllPaperTrades, closePaperTradeForCurrent)?.("MANUAL")}
                  >一键平掉所有当前标的</button>
                ) : (
                  <small style={{ color: "var(--muted)" }}>暂无持仓</small>
                )}
              </div>
              {paperSummary.normalized.openPositions.length ? (
                <div className="table paper-position-table">
                  <div className="th tr"><span>标的</span><span>仓位参数</span><span>持仓/成本</span><span>未实现/原因</span><span>操作</span></div>
                  {paperSummary.normalized.openPositions.map((position: PaperPosition) => (
                    <div className="tr" key={position.id}>
                      <span className="stock-cell">
                        <button className="table-action" onClick={() => onOpen({ code: position.code, name: position.name, secid: "", assetType: inferAssetType(position.code) } as Security)}> {position.code}</button>
                        <small>{position.name}</small>{position.settlementBlockedReason && <small className="paper-settlement-warning">{position.settlementBlockedReason}</small>}
                      </span>
                      <span>{`${maskSensitiveText(`${position.shares} 股`, privacyMask)} · 入场 ${fmt(position.entryPrice)}元`}</span>
                      <span>
                        {`持仓 ${position.holdingBars} 根`}
                        <br />
                        {`止损 ${fmtMoney(position.stopPrice)} / 止盈 ${fmtMoney(position.takePrice)}`}
                      </span>
                      <span>
                        {`最新 ${fmtMoney(position.latestPrice)}`}
                        <br />
                        {`未实 ${maskSensitiveText(`${fmt(position.latestPrice * position.shares - position.entryPrice * position.shares - (Number(position.entryFee) || 0))}元`, privacyMask)}`}
                      </span>
                      <span>
                        <button className="table-action" onClick={() => closePaperTradeForCode?.(position.code, "MANUAL")}>平仓</button>
                        {position.settlementBlockedReason && confirmPaperSettlementForCode && (
                          <button className="table-action" style={{ marginLeft: 6 }} onClick={() => confirmPaperSettlementForCode(position.code)}>确认解除</button>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
              <h4 style={{ marginTop: 12 }}>最近平仓</h4>
              {!paperSummary.normalized.closedPositions.length ? (
                <div className="empty-inline">暂无平仓记录</div>
              ) : (
                <div className="table paper-position-table">
                  <div className="th tr"><span>时间</span><span>标的</span><span>原因</span><span>盈亏</span><span>平仓价</span></div>
                  {paperSummary.normalized.closedPositions.slice(0, 6).map((position: PaperClosedPosition) => (
                    <div className="tr" key={`${position.id}-${position.closeTime}`}>
                      <span>{formatShanghaiDateTime(position.closeTime).slice(0, 16).replace(/\//g, "-")}</span>
                      <span>{position.code}</span>
                      <span>{paperCloseReasonLabel(position.closeReason)}</span>
                      <span>{`${maskSensitiveText(fmt(position.realizedPnl), privacyMask)}（${fmt(position.realizedPnlPercent)}%）`}</span>
                      <span>{fmtMoney(position.closePrice)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </details>
      </section>

      <HistoricalStatsPanel
        data={a.historicalStats}
        archive={externalArchive}
        regimeProfile={a.regimeProfile || externalArchive?.regimeAdvice}
        archiveDays={a.externalArchiveDays ?? externalArchive?.days ?? 0}
        onApplyRegimeBacktest={() => {
          const preset = (a.regimeProfile || externalArchive?.regimeAdvice)?.backtestPreset;
          if (preset && typeof onOpenBacktest === "function") {
            onOpenBacktest(security, null, {
              lookbackBars: preset.lookbackBars,
              minProjectedNetEdgePercent: preset.minProjectedNetEdgePercent,
              minExpectancyPoints: preset.minExpectancyPoints,
              minTurnoverPercent: preset.minTurnoverPercent
            });
          }
        }}
      />

      <SectorAndAnnouncementsSection sector={sector} announcements={announcements} quoteCode={quote.code} />

      {!!a.risks?.length && (
        <div className="risk-strip">
          <CircleAlert size={18} />
          <b>风险提示</b>
          {a.risks.map((risk: string) => <span key={risk}>{risk}</span>)}
        </div>
      )}
    </div>
  );
}
