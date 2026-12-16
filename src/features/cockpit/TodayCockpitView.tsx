import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowDownUp,
  ArrowUpRight,
  BellRing,
  BookOpenCheck,
  Bot,
  Check,
  Crosshair,
  Flame,
  Gauge,
  Layers3,
  MessagesSquare,
  Newspaper,
  NotebookPen,
  Plus,
  Radar,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Target,
  TrendingUp,
  WalletCards,
  X
} from "lucide-react";
import { archiveTrendPlan, expireStaleTrendPlans, readTrendPlans, PLAN_COCKPIT_TRADING_DAYS, TREND_PLAN_STORAGE_KEY, type SavedTrendPlan } from "../../trendWorkspace";
import QuickPlanModal, { type QuickPlanTarget } from "../../components/QuickPlanModal";
import type { WorkspaceView } from "../../workspaceView";
import type { CopilotAlertItem, MarketSessionPhase } from "../../copilotBriefing";
import { inferAssetType, inferSecid } from "../../domain/securityIdentifiers";
import { priceDecimalsOf } from "../../domain/etfTradingRule";
import { startVisibleInterval } from "../../visiblePolling";
import { newsTimeText, shanghaiDateTag } from "../../dateUtils";
import type { NotesApi } from "../notes/useNotes";
import type { TAssistantApi } from "../t-assistant/useTAssistant";
import type { StockMonitorAlert } from "../../useStockMonitors";
import type { StockMonitorConfig, StockMonitorEvaluation } from "../../stockMonitorRules";
import { settleTrades } from "../t-assistant/tEngine";
import { buildStopLossMonitorConfig, maskSensitiveText } from "../collections/holdingsLedger";
import {
  buildDailyReconciliationSummaryNote,
  buildMarketPulse,
  buildMorningPriorities,
  buildPlanMonitorConfig,
  buildPreopenAuctionRows,
  buildReconciliationNoteText,
  buildUnifiedSentinels,
  filterSentinelRows,
  isQuoteFromPriorSession,
  reconcilePlansAfterClose,
  resolveDefaultCockpitMode,
  summarizeSentinelRoleCounts,
  type CockpitQuote,
  type CockpitSessionMode,
  type MarketPulse,
  type MorningPriorityItem,
  type PlanReconciliationRow,
  type SentinelRoleFilter
} from "./cockpitModel";
import MarketPulseCard from "./MarketPulseCard";
import IndexBoard from "./IndexBoard";
import HotSectorBoardCard from "./HotSectorBoardCard";
import StockLeaderboardCard from "./StockLeaderboardCard";
import MarketFundFlowCard from "./MarketFundFlowCard";
import { MemoMarketAnomalyRadar as MarketAnomalyRadar } from "./MarketAnomalyRadar";
import { HotStocksCard, MarketBreadthCard } from "./MarketHeatCards";
import { applyIndexTick, inMarketStreamWindow, mergeIndexSnapshot, type IndexBoardSnapshot } from "./indexBoardModel";
import { canOpenAgent, openAgentFor, openAgentForMarket, openAgentWithPrompt } from "../ai-agent/agentModel";

const MODE_META: Record<CockpitSessionMode, { label: string; badge: string; focus: string }> = {
  preopen: {
    label: "盘前竞价",
    badge: "开盘前",
    focus: "开盘前实时准备：实盘持仓风控、竞价异动、今日可卖底仓与关联公告"
  },
  intraday: {
    label: "盘中哨兵",
    badge: "盘中实时",
    focus: "实盘持仓、观察股、价格盯盘、做T信号与实时快讯，触发项自动置顶"
  },
  afterclose: {
    label: "收盘核对",
    badge: "收盘核对",
    focus: "核对观察股触达状态、当日做T盈亏与实时预警明细；深度复盘请前往专业复盘"
  }
};

function todayShanghaiDate() {
  return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
}

type NewsEntry = {
  id?: string;
  title?: string;
  type?: string;
  sourceName?: string;
  publishedAt?: string;
  importance?: string;
  importanceScore?: number;
  tags?: string[];
  codes?: string[];
  relatedStocks?: Array<{ code?: string; name?: string; secid?: string }>;
  confirmation?: { status?: string; label?: string; summary?: string };
};

import type { usePaperTrading } from "../paper-simulation/usePaperTrading";

const extractCockpitQuote = (rawInput: unknown, fallbackCode = ""): CockpitQuote | null => {
  if (!rawInput || typeof rawInput !== "object") return null;
  const raw = rawInput as Record<string, unknown>;
  const security = raw.security && typeof raw.security === "object" ? (raw.security as Record<string, unknown>) : null;
  const q = raw.quote && typeof raw.quote === "object" ? (raw.quote as Record<string, unknown>) : raw;
  const code = String(q.code || security?.code || fallbackCode || "").trim();
  const price = q.latest ?? q.price ?? null;
  const numericPrice = typeof price === "number" && Number.isFinite(price)
    ? price
    : (typeof price === "string" && price.trim() !== "" && Number.isFinite(Number(price)) ? Number(price) : null);
  const pct = q.changePct;
  const numericPct = typeof pct === "number" && Number.isFinite(pct)
    ? pct
    : (typeof pct === "string" && pct.trim() !== "" && Number.isFinite(Number(pct)) ? Number(pct) : null);
  const toOptionalPositive = (v: unknown): number | null => {
    const num = typeof v === "number" ? v : (typeof v === "string" && v.trim() !== "" ? Number(v) : Number.NaN);
    return Number.isFinite(num) && num > 0 ? num : null;
  };
  const rawQuoteDate = typeof q.quoteDate === "string" ? q.quoteDate.slice(0, 10) : "";
  return {
    code,
    name: typeof q.name === "string" ? q.name : typeof security?.name === "string" ? security.name : undefined,
    price: numericPrice,
    latest: numericPrice,
    changePct: numericPct,
    open: toOptionalPositive(q.open),
    high: toOptionalPositive(q.high),
    low: toOptionalPositive(q.low),
    prevClose: toOptionalPositive(q.preClose ?? q.prevClose),
    quoteDate: /^\d{4}-\d{2}-\d{2}$/.test(rawQuoteDate) ? rawQuoteDate : undefined,
    quoteAt: typeof q.quoteAt === "string" ? q.quoteAt : undefined,
    quoteAtIsTradeTime: typeof q.quoteAtIsTradeTime === "boolean" ? q.quoteAtIsTradeTime : undefined,
    updatedAt: typeof q.updatedAt === "string" ? q.updatedAt : typeof raw.updatedAt === "string" ? raw.updatedAt : undefined
  };
};

const ONBOARDING_DISMISSED_KEY = "a-stock-radar:onboarding-dismissed:v1";

export interface TodayCockpitProps {
  phase: MarketSessionPhase;
  holdings: HoldingItem[];
  favorites: WatchItem[];
  watchlist: WatchItem[];
  limitUps: Array<Record<string, unknown>>;
  notesApi: NotesApi;
  tAssistant: TAssistantApi;
  stockMonitors: {
    configs: Record<string, StockMonitorConfig>;
    runtimes: Record<string, StockMonitorEvaluation>;
    latestQuotes: Record<string, Record<string, unknown>>;
    alerts: StockMonitorAlert[];
    save?: ((code: string, config: StockMonitorConfig) => boolean) | undefined;
  };
  paperSummary?: ReturnType<typeof usePaperTrading>["paperSummary"] | undefined;
  copilotAlerts: CopilotAlertItem[];
  live: boolean;
  isDefaultView: boolean;
  privacyMask?: boolean;
  onShowToast?: ((msg: string) => void) | undefined;
  onToggleDefaultView: (enabled: boolean) => void;
  onOpenStock: (security: Security, originLabel?: string, queue?: Security[]) => void;
  onNavigate: (view: WorkspaceView) => void;
  onOpenSettings?: ((category?: string) => void) | undefined;
}

export const CockpitIndexBoardSection = memo(function CockpitIndexBoardSection({
  live,
  today,
  trendByName,
  syncNonce,
  onAskAi,
  onHasBoardChange
}: {
  live: boolean;
  today: string;
  trendByName: Record<string, string>;
  syncNonce: number;
  onAskAi?: (() => void) | undefined;
  onHasBoardChange: (hasBoard: boolean) => void;
}) {
  const [indexBoard, setIndexBoard] = useState<IndexBoardSnapshot | null>(null);
  const [indexBoardState, setIndexBoardState] = useState<"loading" | "ready" | "error">("loading");
  const [indexTickAt, setIndexTickAt] = useState(0);
  const indexSeqRef = useRef(0);
  const indexTickRef = useRef(0);
  const indexFullRef = useRef(0);
  const indexTryRef = useRef(0);
  const indexLoadingRef = useRef(false);
  const indexLastFailedRef = useRef(false);
  const hasBoardRef = useRef(false);
  const onHasBoardChangeRef = useRef(onHasBoardChange);
  onHasBoardChangeRef.current = onHasBoardChange;

  const updateHasBoard = useCallback((next: boolean) => {
    if (hasBoardRef.current !== next) {
      hasBoardRef.current = next;
      onHasBoardChangeRef.current(next);
    }
  }, []);

  const loadIndexBoard = useCallback(async (refresh = false) => {
    const api = typeof window !== "undefined" ? window.stockApi : undefined;
    if (typeof api?.getIndexBoard !== "function") { setIndexBoardState("error"); return; }
    if (!refresh && indexLoadingRef.current) return;
    const seq = ++indexSeqRef.current;
    indexTryRef.current = Date.now();
    indexLoadingRef.current = true;
    try {
      const next = await api.getIndexBoard({ forceRefresh: refresh });
      if (indexSeqRef.current !== seq) return;
      if (next && Array.isArray(next.indices)) {
        indexFullRef.current = Date.now();
        indexLastFailedRef.current = false;
        setIndexBoard(prev => mergeIndexSnapshot(prev, next));
        setIndexBoardState("ready");
        updateHasBoard(true);
      } else {
        indexLastFailedRef.current = true;
        setIndexBoardState("error");
      }
    } catch {
      if (indexSeqRef.current === seq) {
        indexLastFailedRef.current = true;
        setIndexBoardState("error");
      }
    } finally {
      if (indexSeqRef.current === seq) indexLoadingRef.current = false;
    }
  }, [updateHasBoard]);

  useEffect(() => {
    void loadIndexBoard(false);
    return () => {
      indexSeqRef.current += 1;
      indexLoadingRef.current = false;
    };
  }, [loadIndexBoard]);

  const prevSyncNonceRef = useRef(syncNonce);
  useEffect(() => {
    if (prevSyncNonceRef.current !== syncNonce) {
      prevSyncNonceRef.current = syncNonce;
      void loadIndexBoard(true);
    }
  }, [syncNonce, loadIndexBoard]);

  useEffect(() => {
    if (!live) return;
    const api = typeof window !== "undefined" ? window.stockApi : undefined;
    const canStream = typeof api?.subscribeIndexStream === "function" && typeof api?.onIndexTick === "function";
    const unlisten = canStream ? api!.onIndexTick!(tick => {
      if (!tick || !Array.isArray(tick.quotes)) return;
      const tickMs = Number(tick.atMs) || Date.now();
      indexTickRef.current = tickMs;
      let didMerge = false;
      setIndexBoard(prev => {
        const merged = applyIndexTick(prev, tick);
        didMerge = merged !== prev;
        return merged;
      });
      if (didMerge) setIndexTickAt(tickMs);
    }) : () => {};
    const renew = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      if (canStream && inMarketStreamWindow(Date.now())) {
        void api!.subscribeIndexStream!({ active: true }).catch(() => undefined);
      }
    };
    const onVisibility = () => {
      if (typeof document !== "undefined" && document.hidden && canStream) {
        void api!.subscribeIndexStream!({ active: false }).catch(() => undefined);
      }
    };
    const canListenVis = typeof document !== "undefined" && typeof document.addEventListener === "function";
    if (canListenVis) document.addEventListener("visibilitychange", onVisibility);
    renew();
    const stopRenew = startVisibleInterval(renew, 10_000, { resumeOnVisible: true });
    const stopFallback = startVisibleInterval(() => {
      if (indexLoadingRef.current) return;
      const at = Date.now();
      if (!inMarketStreamWindow(at)) {
        if (at - indexFullRef.current > 5 * 60_000 && at - indexTryRef.current > 5 * 60_000) void loadIndexBoard(false);
        return;
      }
      if (indexLastFailedRef.current) {
        if (at - indexTryRef.current > 60_000) void loadIndexBoard(false);
        return;
      }
      const pushQuiet = at - indexTickRef.current > 8_000;
      if (pushQuiet || at - indexFullRef.current > 60_000) void loadIndexBoard(false);
    }, 2_000, { resumeOnVisible: true });
    return () => {
      if (canListenVis) document.removeEventListener("visibilitychange", onVisibility);
      unlisten();
      stopRenew();
      stopFallback();
      if (canStream) void api!.subscribeIndexStream!({ active: false }).catch(() => undefined);
    };
  }, [live, loadIndexBoard]);

  const handleRetry = useCallback(() => { void loadIndexBoard(true); }, [loadIndexBoard]);

  return (
    <section className="panel index-board" aria-label="主要指数">
      <IndexBoard
        snapshot={indexBoard}
        state={indexBoardState}
        today={today}
        trendByName={trendByName}
        tickAt={live ? indexTickAt : 0}
        defaultCompact
        onRetry={handleRetry}
        onAskAi={onAskAi}
      />
    </section>
  );
});

export default function TodayCockpitView({
  phase,
  holdings,
  favorites,
  watchlist,
  limitUps,
  notesApi,
  tAssistant,
  stockMonitors,
  copilotAlerts,
  live,
  isDefaultView,
  privacyMask = false,
  onShowToast,
  onToggleDefaultView,
  onOpenStock,
  onNavigate,
  onOpenSettings
}: TodayCockpitProps) {
  const [manualMode, setManualMode] = useState<CockpitSessionMode | null>(null);
  const autoMode = resolveDefaultCockpitMode(phase);
  const prevAutoModeRef = useRef(autoMode);
  useEffect(() => {
    if (prevAutoModeRef.current !== autoMode) {
      prevAutoModeRef.current = autoMode;
      setManualMode(null);
    }
  }, [autoMode]);
  const [onboardingDismissed, setOnboardingDismissed] = useState<boolean>(() => {
    try {
      return typeof window !== "undefined" && window.localStorage?.getItem(ONBOARDING_DISMISSED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const mode = manualMode || autoMode;

  const dismissOnboarding = () => {
    setOnboardingDismissed(true);
    try {
      window.localStorage?.setItem(ONBOARDING_DISMISSED_KEY, "1");
    } catch {
      // ignore storage restrictions
    }
  };

  const openSettingsCategory = (category: "ai" | "sources") => {
    if (onOpenSettings) {
      onOpenSettings(category);
      return;
    }
    if (typeof window !== "undefined" && typeof window.__aStockOpenSettings === "function") {
      window.__aStockOpenSettings(category);
      return;
    }
    onNavigate("settings");
  };

  const showOnboarding = holdings.length === 0 && favorites.length === 0 && !onboardingDismissed;

  const [plans, setPlans] = useState<SavedTrendPlan[]>(() => {
    try {
      return typeof window !== "undefined" ? readTrendPlans(window.localStorage).plans : [];
    } catch {
      return [];
    }
  });
  const [newsItems, setNewsItems] = useState<NewsEntry[]>([]);
  const [liveQuotes, setLiveQuotes] = useState<Record<string, CockpitQuote>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [pulseLoading, setPulseLoading] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState("");
  const generation = useRef(0);
  const manualRefreshInFlight = useRef(false);
  const [marketPulse, setMarketPulse] = useState<MarketPulse | null>(null);
  const [pulseState, setPulseState] = useState<"loading" | "ready" | "error">("loading");
  const pulseSeqRef = useRef(0);
  const pulseLastOkRef = useRef(0);
  const pulseLastTryRef = useRef(0);
  const [hasIndexBoard, setHasIndexBoard] = useState(false);
  const [marketSyncNonce, setMarketSyncNonce] = useState(0);
  const [deskFocus, setDeskFocus] = useState<"all" | "mine" | "market">("all");
  const [sentinelRoleFilter, setSentinelRoleFilter] = useState<SentinelRoleFilter>("all");
  const [showAllSentinels, setShowAllSentinels] = useState(false);
  const [showAllPreopenHoldings, setShowAllPreopenHoldings] = useState(false);
  const [showAllPreopenAuction, setShowAllPreopenAuction] = useState(false);

  const activePlans = useMemo(() => plans.filter(item => !item.archivedAt), [plans]);
  const planByCode = useMemo(() => new Map(activePlans.map(plan => [plan.candidate.security.code, plan])), [activePlans]);
  const [adjustTarget, setAdjustTarget] = useState<QuickPlanTarget | null>(null);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickAddQuery, setQuickAddQuery] = useState("");
  const [quickAddResults, setQuickAddResults] = useState<Security[]>([]);
  const [quickAddSearching, setQuickAddSearching] = useState(false);
  const quickAddSeqRef = useRef(0);
  const lastAutoCockpitAtRef = useRef(0);
  const [reconcileSyncingCodes, setReconcileSyncingCodes] = useState<Set<string>>(() => new Set());
  const reconcileSyncingRef = useRef<Set<string>>(new Set());
  const mergedQuotesRef = useRef<Record<string, CockpitQuote>>({});
  useEffect(() => {
    if (!quickAddOpen) return undefined;
    const q = quickAddQuery.trim();
    if (!q) {
      setQuickAddResults([]);
      setQuickAddSearching(false);
      return undefined;
    }
    const seq = ++quickAddSeqRef.current;
    const searchFn = typeof window !== "undefined" ? window.stockApi?.search : undefined;
    if (typeof searchFn !== "function") return undefined;
    setQuickAddSearching(true);
    const timer = window.setTimeout(() => {
      void Promise.resolve(searchFn(q))
        .then(rows => {
          if (quickAddSeqRef.current !== seq) return;
          setQuickAddResults(Array.isArray(rows) ? rows.slice(0, 8) : []);
        })
        .catch(() => {
          if (quickAddSeqRef.current === seq) setQuickAddResults([]);
        })
        .finally(() => {
          if (quickAddSeqRef.current === seq) setQuickAddSearching(false);
        });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [quickAddOpen, quickAddQuery]);

  const quickAddCandidates = useMemo(() => {
    const q = quickAddQuery.trim().toLowerCase();
    const pool = [...favorites, ...holdings, ...watchlist];
    const seen = new Set<string>();
    const out: Security[] = [];
    const push = (item: { code?: string; name?: string; secid?: string; assetType?: Security["assetType"] }) => {
      const code = String(item?.code || "").trim();
      if (!/^\d{6}$/.test(code) || seen.has(code)) return;
      const name = String(item?.name || code);
      if (q && !code.includes(q) && !name.toLowerCase().includes(q)) return;
      seen.add(code);
      out.push({ code, name, secid: item.secid || inferSecid(code), assetType: item.assetType || inferAssetType(code) });
    };
    quickAddResults.forEach(push);
    pool.forEach(push);
    if (/^\d{6}$/.test(q) && !seen.has(q)) {
      out.push({ code: q, name: q, secid: inferSecid(q), assetType: inferAssetType(q) });
    }
    return out.slice(0, 8);
  }, [quickAddQuery, quickAddResults, favorites, holdings, watchlist]);

  const selectQuickAddSecurity = (sec: Security) => {
    const liveQ = mergedQuotesRef.current[sec.code];
    const refPrice = liveQ?.latest ?? liveQ?.price ?? null;
    setQuickAddOpen(false);
    setQuickAddQuery("");
    setQuickAddResults([]);
    setAdjustTarget({
      code: sec.code,
      name: sec.name,
      secid: sec.secid || inferSecid(sec.code),
      assetType: sec.assetType || inferAssetType(sec.code),
      referencePrice: refPrice,
      source: "驾驶舱添加"
    });
  };

  const adjustPlan = (plan: SavedTrendPlan) => {
    const sec = plan.candidate.security;
    const liveQ = mergedQuotesRef.current[sec.code];
    const refPrice = liveQ?.latest ?? liveQ?.price ?? plan.candidate.metrics.close;
    setAdjustTarget({ code: sec.code, name: sec.name, secid: sec.secid, assetType: sec.assetType || inferAssetType(sec.code), referencePrice: refPrice });
  };
  const removePlan = (plan: SavedTrendPlan) => {
    if (typeof window === "undefined" || !window.localStorage) return;
    const ok = archiveTrendPlan(window.localStorage, plan.id);
    if (ok) setPlans(readTrendPlans(window.localStorage).plans);
    onShowToast?.(ok ? `${plan.candidate.security.name} 已移出今日驾驶舱，需要时在原页面再点「+驾驶舱」即可加回` : `${plan.candidate.security.name} 移出失败：本地存储不可写`);
  };
  const armPlanMonitor = useCallback((plan: SavedTrendPlan) => {
    const sec = plan.candidate.security;
    if (!stockMonitors.save) {
      onNavigate("favorites");
      return;
    }
    const cfg = buildPlanMonitorConfig(plan, stockMonitors.configs[sec.code]);
    if (!cfg) {
      onShowToast?.(`${sec.name} 暂未设置有效止损或目标价`);
      return;
    }
    if (stockMonitors.save(sec.code, cfg)) {
      const digits = priceDecimalsOf(sec.code);
      const stopCond = cfg.conditions.find(c => c.id === "plan-stop");
      const targetCond = cfg.conditions.find(c => c.id === "plan-target");
      const parts = [
        stopCond ? `止损 ≤ ${stopCond.value.toFixed(digits)}` : "",
        targetCond ? `目标 ≥ ${targetCond.value.toFixed(digits)}` : ""
      ].filter(Boolean);
      onShowToast?.(`${sec.name} 已挂实时盯盘（${parts.join(" / ")}）`);
    }
  }, [stockMonitors, onNavigate, onShowToast]);
  const askAiForPlan = useCallback((plan: SavedTrendPlan) => {
    const sec = plan.candidate.security;
    const digits = priceDecimalsOf(sec.code);
    const p = plan.candidate.plan;
    const holding = holdings.find(h => h.code === sec.code);
    const targetPrice = plan.reviewDraft?.fields?.targetPrice;
    openAgentFor(
      { code: sec.code, name: sec.name, assetType: sec.assetType || inferAssetType(sec.code) },
      "plan",
      {
        origin: "cockpit",
        ...(p ? { planStop: p.stop, planEntry: p.minEntry ? `${p.minEntry.toFixed(digits)}~${p.maxEntry.toFixed(digits)}` : p.maxEntry.toFixed(digits) } : {}),
        ...(targetPrice ? { planTarget: Number(targetPrice) } : {}),
        ...(holding ? { isHolding: true, ...(holding.costPrice > 0 ? { costPrice: holding.costPrice } : {}) } : {})
      }
    );
  }, [holdings]);
  const planActions = (code: string) => {
    const plan = planByCode.get(code);
    if (!plan) return null;
    const sec = plan.candidate.security;
    const existingCfg = stockMonitors.configs[code];
    const hasArmedPlanMonitor = Boolean(existingCfg?.enabled && existingCfg.conditions.some(c => c.id === "plan-stop"));
    return <span className="cockpit-plan-actions">
      {stockMonitors.save && plan.candidate.plan?.stop ? (
        <button
          type="button"
          className={`table-action${hasArmedPlanMonitor ? " active" : ""}`}
          onClick={() => armPlanMonitor(plan)}
          title={hasArmedPlanMonitor ? "已按计划价位开启实时盯盘，点击可同步最新止损/目标位" : "一键按计划止损/目标价开启盘中弹窗提醒"}
          aria-label={`为 ${sec.name} 按计划挂实时盯盘`}
        >
          <BellRing size={11} />{hasArmedPlanMonitor ? "已盯盘" : "挂盯盘"}
        </button>
      ) : null}
      {canOpenAgent() && (
        <button type="button" className="table-action" onClick={() => askAiForPlan(plan)} aria-label={`带计划问 AI 分析 ${sec.name}`} title="带此股计划买点、止损与目标位问 AI">
          <MessagesSquare size={11} />问AI
        </button>
      )}
      <button type="button" className="table-action" onClick={() => adjustPlan(plan)} aria-label={`调整 ${sec.name} 的买点与止损`}>调整</button>
      <button type="button" className="table-action" onClick={() => removePlan(plan)} aria-label={`把 ${sec.name} 移出今日驾驶舱`}><X size={11} />移出</button>
    </span>;
  };
  /** 盘中哨兵表里给观察计划补一个当前状态标签：破止损、达目标、在买点区、已高于买点。 */
  const planStatusChip = (code: string) => {
    const row = planStatusByCode.get(code);
    if (!row || row.status === "pending" || row.status === "below-band") return null;
    const tone = row.status === "stop-hit" ? "danger" : row.status === "target-hit" || row.status === "in-band" ? "good" : "muted";
    const label = row.status === "stop-hit" ? "已破止损" : row.status === "target-hit" ? "达目标位" : row.status === "in-band" ? "在买点区" : "高于买点";
    return <span className={`cockpit-chip ${tone}`} title={row.detail}>{label}</span>;
  };
  const planChip = (code: string) => {
    const plan = planByCode.get(code);
    return <span key="计划" className="cockpit-chip muted" title={plan ? `加入于 ${shanghaiDateTag(plan.savedAt)}，${PLAN_COCKPIT_TRADING_DAYS} 个交易日后自动移出` : undefined}>观察{plan?.source ? ` · ${plan.source}` : ""}</span>;
  };
  const liveAlerts = useMemo(
    () => copilotAlerts.filter(item => item.id !== "risk:paper"),
    [copilotAlerts]
  );

  const enabledMonitorCount = useMemo(
    () => Object.values(stockMonitors.configs || {}).filter(cfg => Boolean(cfg?.enabled)).length,
    [stockMonitors.configs]
  );

  const sentinelCodes = useMemo(() => {
    const hasBatchQuotes = typeof window !== "undefined" && (
      typeof window.stockApi?.getBatchQuotes === "function" ||
      typeof (window as unknown as { stockRadar?: { market?: { getBatchQuotes?: unknown } } }).stockRadar?.market?.getBatchQuotes === "function"
    );
    const codes = new Set<string>();
    holdings.forEach(item => /^\d{6}$/.test(item.code) && codes.add(item.code));
    activePlans.forEach(plan => /^\d{6}$/.test(plan.candidate?.security?.code || "") && codes.add(plan.candidate.security.code));
    tAssistant.store.items.forEach(item => /^\d{6}$/.test(item.code) && codes.add(item.code));
    favorites.slice(0, hasBatchQuotes ? 120 : 18).forEach(item => /^\d{6}$/.test(item.code) && codes.add(item.code));
    return [...codes].slice(0, hasBatchQuotes ? 160 : 28);
  }, [holdings, activePlans, tAssistant.store.items, favorites]);

  const refreshContextRef = useRef({
    favorites,
    holdings,
    limitUps,
    sentinelCodes,
    latestQuotes: stockMonitors.latestQuotes,
    monitorConfigs: stockMonitors.configs,
    tItems: tAssistant.store.items,
    watchlist
  });
  refreshContextRef.current = {
    favorites,
    holdings,
    limitUps,
    sentinelCodes,
    latestQuotes: stockMonitors.latestQuotes,
    monitorConfigs: stockMonitors.configs,
    tItems: tAssistant.store.items,
    watchlist
  };

  const dailyFetchRef = useRef<{ newsAt: number; expiredDay?: string }>({ newsAt: 0 });
  const refreshCockpit = useCallback(async (withQuotes = true, manual = false) => {
    if (!manual && manualRefreshInFlight.current) return;
    const requestId = ++generation.current;
    if (manual) {
      manualRefreshInFlight.current = true;
      setRefreshing(true);
    }
    lastAutoCockpitAtRef.current = Date.now();
    const ctx = refreshContextRef.current;
    const currentCodes = new Set<string>(ctx.sentinelCodes);
    try {
      try {
        if (typeof window !== "undefined") {
          const todayKey = todayShanghaiDate();
          if (manual || dailyFetchRef.current.expiredDay !== todayKey) {
            expireStaleTrendPlans(window.localStorage);
            dailyFetchRef.current.expiredDay = todayKey;
            const freshPlans = readTrendPlans(window.localStorage).plans;
            freshPlans
              .filter(item => !item.archivedAt)
              .forEach(plan => /^\d{6}$/.test(plan.candidate?.security?.code || "") && currentCodes.add(plan.candidate.security.code));
            setPlans(prev => (
              !manual && JSON.stringify(prev) === JSON.stringify(freshPlans)
                ? prev
                : freshPlans
            ));
          } else {
            const freshPlans = readTrendPlans(window.localStorage).plans;
            freshPlans
              .filter(item => !item.archivedAt)
              .forEach(plan => /^\d{6}$/.test(plan.candidate?.security?.code || "") && currentCodes.add(plan.candidate.security.code));
          }
        }
      } catch {
        // ignore storage restrictions
      }
      const api = typeof window !== "undefined" ? window.stockApi : undefined;
      const radarBatchFn = typeof window !== "undefined"
        ? (window as unknown as { stockRadar?: { market?: { getBatchQuotes?: NonNullable<typeof api>["getBatchQuotes"] } } }).stockRadar?.market?.getBatchQuotes
        : undefined;
      const batchQuotesFn = typeof api?.getBatchQuotes === "function"
        ? api.getBatchQuotes.bind(api)
        : typeof radarBatchFn === "function"
          ? radarBatchFn
          : undefined;
      const quoteCap = batchQuotesFn ? 160 : 28;
      const focusCodes = [...currentCodes].slice(0, quoteCap);
      // 实时驾驶舱只同步快讯与实时报价，不再拉取离线复盘/胜率榜（复盘已独立在「专业复盘」页面）。
      const fetchedAt = dailyFetchRef.current;
      const at = Date.now();
      const needNews = manual || at - fetchedAt.newsAt > 60_000;
      const feedData = needNews && api?.getNewsFeed
        ? await api.getNewsFeed({
            scope: "all",
            limit: 40,
            limitUps: ctx.limitUps,
            watchlist: ctx.watchlist,
            holdings: ctx.holdings,
            favorites: ctx.favorites,
            contentType: "all"
          }).catch(() => null)
        : null;
      if (generation.current !== requestId) return;

      if (feedData && Array.isArray(feedData.items)) {
        dailyFetchRef.current.newsAt = Date.now();
        const focusCodeSet = new Set(focusCodes);
        const focused = feedData.items.filter((item: NewsEntry) => {
          const itemCodes = [
            ...(Array.isArray(item.codes) ? item.codes.map(String) : []),
            ...(Array.isArray(item.relatedStocks) ? item.relatedStocks.map(stock => String(stock?.code || "")).filter(Boolean) : [])
          ];
          return item.type === "announcement"
            || itemCodes.some(c => focusCodeSet.has(c))
            || item.importance === "high"
            || Number(item.importanceScore || 0) >= 75;
        });
        setNewsItems((focused.length ? focused : feedData.items).slice(0, 8));
      }

      if (withQuotes && (batchQuotesFn || api?.getQuoteSnapshot) && focusCodes.length > 0) {
        const todayNow = todayShanghaiDate();
        const toFetch = manual
          ? focusCodes.slice(0, quoteCap)
          : focusCodes.filter(code => {
              if (!refreshContextRef.current.monitorConfigs?.[code]?.enabled) return true;
              const existingRaw = refreshContextRef.current.latestQuotes[code];
              if (!existingRaw) return true;
              return isQuoteFromPriorSession(extractCockpitQuote(existingRaw, code), todayNow);
            }).slice(0, quoteCap);
        if (toFetch.length > 0) {
          const nextMap: Record<string, CockpitQuote> = {};
          let remaining = toFetch;
          if (batchQuotesFn) {
            try {
              const batch = await batchQuotesFn(
                toFetch.map(code => ({ code, secid: inferSecid(code), name: code, assetType: inferAssetType(code) }))
              );
              if (generation.current !== requestId) return;
              const rawQuotes = batch?.quotes as unknown;
              const entries: Array<readonly [string, unknown]> = Array.isArray(rawQuotes)
                ? rawQuotes.map(q => [String((q as { code?: unknown })?.code || ""), q] as const)
                : rawQuotes && typeof rawQuotes === "object"
                  ? Object.entries(rawQuotes as Record<string, unknown>)
                  : [];
              for (const [code, row] of entries) {
                const extracted = extractCockpitQuote(row, code);
                if (extracted && ((extracted.latest ?? extracted.price ?? 0) > 0)) {
                  nextMap[extracted.code] = extracted;
                }
              }
              remaining = toFetch.filter(code => !nextMap[code]);
            } catch {
              remaining = toFetch;
            }
          }
          if (remaining.length > 0 && typeof api?.getQuoteSnapshot === "function") {
            const fallbackCodes = remaining.slice(0, 28);
            const settled = await Promise.allSettled(
              fallbackCodes.map(code => {
                const secid = inferSecid(code);
                return api.getQuoteSnapshot({ code, secid, name: code, assetType: inferAssetType(code) });
              })
            );
            if (generation.current !== requestId) return;
            settled.forEach((res, idx) => {
              if (res.status !== "fulfilled" || !res.value) return;
              const extracted = extractCockpitQuote(res.value, fallbackCodes[idx]);
              if (extracted && extracted.code) nextMap[extracted.code] = extracted;
            });
          }
          if (Object.keys(nextMap).length > 0) {
            setLiveQuotes(prev => {
              let changed = false;
              const next: Record<string, CockpitQuote> = {};
              for (const code of currentCodes) {
                if (prev[code]) next[code] = prev[code];
              }
              if (Object.keys(next).length !== Object.keys(prev).length) changed = true;
              for (const [code, incoming] of Object.entries(nextMap)) {
                const existing = next[code];
                if (
                  !existing ||
                  !Object.is(existing.latest, incoming.latest) ||
                  !Object.is(existing.price, incoming.price) ||
                  !Object.is(existing.changePct, incoming.changePct) ||
                  !Object.is(existing.open, incoming.open) ||
                  !Object.is(existing.high, incoming.high) ||
                  !Object.is(existing.low, incoming.low) ||
                  !Object.is(existing.prevClose, incoming.prevClose) ||
                  !Object.is(existing.quoteDate, incoming.quoteDate)
                ) {
                  next[code] = incoming;
                  changed = true;
                }
              }
              return changed ? next : prev;
            });
          }
        }
      }
      if (manual) {
        setLastRefreshedAt(new Date().toLocaleTimeString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" }));
      } else {
        setLastRefreshedAt(prev => prev || new Date().toLocaleTimeString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" }));
      }
    } finally {
      if (generation.current === requestId) {
        manualRefreshInFlight.current = false;
        setRefreshing(false);
      }
    }
  }, []);

  const loadMarketPulse = useCallback(async (refresh = false) => {
    const api = typeof window !== "undefined" ? window.stockApi : undefined;
    if (typeof api?.getProfessionalReview !== "function") {
      setPulseState("error");
      return;
    }
    const seq = ++pulseSeqRef.current;
    pulseLastTryRef.current = Date.now();
    setPulseLoading(true);
    try {
      const review = await api.getProfessionalReview({ refresh });
      if (pulseSeqRef.current !== seq) return;
      const next = buildMarketPulse(review, todayShanghaiDate());
      if (next) {
        setMarketPulse(next);
        pulseLastOkRef.current = Date.now();
      }
      setPulseState(next ? "ready" : "error");
    } catch {
      if (pulseSeqRef.current === seq) setPulseState("error");
    } finally {
      if (pulseSeqRef.current === seq) setPulseLoading(false);
    }
  }, []);

  const indexTrendByName = useMemo(
    () => Object.fromEntries((marketPulse?.indices || []).filter(item => item.trend).map(item => [item.name, item.trend])),
    [marketPulse]
  );

  const cockpitCallbacksRef = useRef({ onOpenStock, onNavigate, loadMarketPulse });
  cockpitCallbacksRef.current = { onOpenStock, onNavigate, loadMarketPulse };
  const handlePulseRetry = useCallback(() => { void cockpitCallbacksRef.current.loadMarketPulse(true); }, []);
  const handleOpenReview = useCallback(() => cockpitCallbacksRef.current.onNavigate("review"), []);
  const handleAskAiMarket = useCallback(() => { void openAgentForMarket(); }, []);
  const handleStableOpenStock = useCallback((security: Security, originLabel?: string, queue?: Security[]) =>
    cockpitCallbacksRef.current.onOpenStock(security, originLabel, queue), []);
  const handleStableNavigate = useCallback((next: WorkspaceView) =>
    cockpitCallbacksRef.current.onNavigate(next), []);
  const handleAddToPlan = useCallback((target: QuickPlanTarget) => setAdjustTarget(target), []);

  const jumpToCockpitSection = useCallback((sectionId: string, requiredView: "mine" | "market") => {
    setDeskFocus(curr => {
      if (curr === "all" || curr === requiredView) return curr;
      return "all";
    });
    if (typeof window !== "undefined") {
      window.requestAnimationFrame(() => {
        document.getElementById(sectionId)?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
  }, []);

  useEffect(() => {
    void loadMarketPulse(false);
    return () => {
      pulseSeqRef.current += 1;
    };
  }, [loadMarketPulse]);

  useEffect(() => {
    if (!live) return;
    return startVisibleInterval(() => {
      const at = Date.now();
      if (at - pulseLastOkRef.current > 180_000 && at - pulseLastTryRef.current > 60_000) void loadMarketPulse(false);
    }, 15_000);
  }, [live, loadMarketPulse]);

  useEffect(() => {
    void refreshCockpit(true, false);
    return () => {
      generation.current += 1;
    };
  }, [refreshCockpit]);

  useEffect(() => {
    if (!live) return;
    return startVisibleInterval(() => {
      const now = Date.now();
      if (!inMarketStreamWindow(now) && now - lastAutoCockpitAtRef.current < 180_000) return;
      void refreshCockpit(true, false);
    }, 15_000);
  }, [live, refreshCockpit]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    const syncPlansFromStorage = () => {
      try {
        expireStaleTrendPlans(window.localStorage);
        const freshPlans = readTrendPlans(window.localStorage).plans;
        setPlans(prev => (JSON.stringify(prev) === JSON.stringify(freshPlans) ? prev : freshPlans));
      } catch {
        // ignore storage access errors
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key === TREND_PLAN_STORAGE_KEY) syncPlansFromStorage();
    };
    window.addEventListener("a-stock-radar:trend-plans-updated", syncPlansFromStorage);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("a-stock-radar:trend-plans-updated", syncPlansFromStorage);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const todayDate = todayShanghaiDate();

  const mergedQuotes = useMemo(() => {
    const merged: Record<string, CockpitQuote> = { ...liveQuotes };
    const quoteTimestampMs = (quote: CockpitQuote): number => {
      const ms = Date.parse(String(quote.quoteAt || quote.updatedAt || ""));
      return Number.isFinite(ms) ? ms : Number.NaN;
    };
    for (const [code, raw] of Object.entries(stockMonitors.latestQuotes || {})) {
      const extracted = extractCockpitQuote(raw, code);
      if (!extracted) continue;
      const current = merged[code];
      if (!current) {
        merged[code] = extracted;
        continue;
      }
      const currentPrior = isQuoteFromPriorSession(current, todayDate);
      const nextPrior = isQuoteFromPriorSession(extracted, todayDate);
      if (!currentPrior && nextPrior) continue;
      if (currentPrior && !nextPrior) {
        merged[code] = extracted;
        continue;
      }
      const currentMs = quoteTimestampMs(current);
      const nextMs = quoteTimestampMs(extracted);
      if (Number.isFinite(currentMs) && Number.isFinite(nextMs)) {
        if (nextMs >= currentMs) merged[code] = extracted;
      } else if (!Number.isFinite(currentMs) && Number.isFinite(nextMs)) {
        merged[code] = extracted;
      } else if (!Number.isFinite(currentMs) && !Number.isFinite(nextMs)) {
        merged[code] = extracted;
      }
    }
    return merged;
  }, [liveQuotes, stockMonitors.latestQuotes, todayDate]);
  mergedQuotesRef.current = mergedQuotes;

  const sentinels = useMemo(
    () =>
      mode !== "intraday"
        ? []
        : buildUnifiedSentinels({
            holdings,
            favorites,
            openPaperPositions: [],
            plans: activePlans,
            tItems: tAssistant.store.items,
            tRuntimes: tAssistant.runtimes,
            monitorConfigs: stockMonitors.configs,
            monitorRuntimes: stockMonitors.runtimes,
            monitorQuotes: stockMonitors.latestQuotes,
            liveQuotes: mergedQuotes,
            todayDate
          }),
    [mode, holdings, favorites, activePlans, tAssistant.store.items, tAssistant.runtimes, stockMonitors.configs, stockMonitors.runtimes, stockMonitors.latestQuotes, mergedQuotes, todayDate]
  );

  const holdingsByCode = useMemo(
    () => new Map(holdings.map(h => [h.code, h])),
    [holdings]
  );
  const holdingSetCacheRef = useRef<{ sig: string; set: Set<string> }>({ sig: "\0", set: new Set() });
  const favoriteSetCacheRef = useRef<{ sig: string; set: Set<string> }>({ sig: "\0", set: new Set() });
  const planSetCacheRef = useRef<{ sig: string; set: Set<string> }>({ sig: "\0", set: new Set() });
  const holdingCodeSet = useMemo(() => {
    const codes = holdings.map(h => h.code);
    const sig = [...codes].sort().join(",");
    if (sig !== holdingSetCacheRef.current.sig) holdingSetCacheRef.current = { sig, set: new Set(codes) };
    return holdingSetCacheRef.current.set;
  }, [holdings]);
  const favoriteCodeSet = useMemo(() => {
    const codes = favorites.map(f => f.code);
    const sig = [...codes].sort().join(",");
    if (sig !== favoriteSetCacheRef.current.sig) favoriteSetCacheRef.current = { sig, set: new Set(codes) };
    return favoriteSetCacheRef.current.set;
  }, [favorites]);
  const planCodeSet = useMemo(() => {
    const codes = activePlans.map(p => p.candidate.security.code);
    const sig = [...codes].sort().join(",");
    if (sig !== planSetCacheRef.current.sig) planSetCacheRef.current = { sig, set: new Set(codes) };
    return planSetCacheRef.current.set;
  }, [activePlans]);

  const holdingLiveRows = useMemo(() => {
    if (mode !== "preopen") return [];
    return holdings
      .filter(h => /^\d{6}$/.test(h.code))
      .map(h => {
        const q = mergedQuotes[h.code];
        const priorSession = isQuoteFromPriorSession(q, todayDate);
        const latest = Number(q?.latest ?? q?.price);
        const validLatest = Number.isFinite(latest) && latest > 0 ? latest : null;
        const rawPct = q?.changePct;
        const changePct = !priorSession && typeof rawPct === "number" && Number.isFinite(rawPct) ? rawPct : null;
        const cost = Number(h.costPrice) || 0;
        const pnlPct = validLatest !== null && cost > 0 ? ((validLatest - cost) / cost) * 100 : null;
        const hasMonitor = Boolean(stockMonitors.configs[h.code]?.enabled);
        const triggered = stockMonitors.runtimes[h.code]?.status === "triggered";
        return {
          holding: h,
          latest: validLatest,
          changePct,
          pnlPct,
          hasMonitor,
          triggered
        };
      })
      .sort((a, b) => {
        const score = (r: { triggered: boolean; hasMonitor: boolean; pnlPct: number | null; changePct: number | null }) =>
          (r.triggered ? 100 : 0) + (!r.hasMonitor ? 20 : 0) + (r.pnlPct !== null && r.pnlPct <= -5 ? 30 : 0) + Math.abs(r.changePct ?? 0);
        return score(b) - score(a);
      });
  }, [mode, holdings, mergedQuotes, stockMonitors.configs, stockMonitors.runtimes, todayDate]);

  const limitUpRibbon = useMemo(() => {
    const valid = (Array.isArray(limitUps) ? limitUps : [])
      .map(raw => {
        const code = String(raw?.code || "").trim();
        if (!/^\d{6}$/.test(code)) return null;
        const name = String(raw?.name || code).trim();
        const secid = String(raw?.secid || inferSecid(code));
        const boardsRaw = Number(raw?.consecutiveBoards ?? raw?.boards ?? raw?.limitDays ?? 1);
        const boards = Number.isFinite(boardsRaw) && boardsRaw >= 1 ? Math.round(boardsRaw) : 1;
        const firstSealTime = String(raw?.firstSealTime || "").trim();
        const pctRaw = Number(raw?.changePct);
        const changePct = Number.isFinite(pctRaw) ? pctRaw : null;
        const reason = String(raw?.limitReason || raw?.industry || "").trim();
        return { code, name, secid, boards, firstSealTime, changePct, reason };
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item));
    if (!valid.length) return null;
    const maxBoards = valid.reduce((max, item) => Math.max(max, item.boards), 1);
    const leaders = [...valid]
      .sort((a, b) =>
        b.boards - a.boards
        || (a.firstSealTime || "99:99:99").localeCompare(b.firstSealTime || "99:99:99")
        || (b.changePct ?? 0) - (a.changePct ?? 0)
      )
      .slice(0, 6);
    return { total: valid.length, maxBoards, leaders };
  }, [limitUps]);

  const planReconciliation = useMemo(
    () => reconcilePlansAfterClose(activePlans, mergedQuotes, todayDate),
    [activePlans, mergedQuotes, todayDate]
  );
  const planStatusByCode = useMemo(
    () => new Map(planReconciliation.map(row => [row.plan.candidate.security.code, row])),
    [planReconciliation]
  );

  const sentinelRoleCounts = useMemo(
    () => summarizeSentinelRoleCounts(sentinels, planStatusByCode),
    [sentinels, planStatusByCode]
  );
  const filteredSentinels = useMemo(
    () => filterSentinelRows(sentinels, sentinelRoleFilter, planStatusByCode),
    [sentinels, sentinelRoleFilter, planStatusByCode]
  );
  const visibleSentinels = showAllSentinels ? filteredSentinels : filteredSentinels.slice(0, 18);
  const visibleHoldingLiveRows = showAllPreopenHoldings ? holdingLiveRows : holdingLiveRows.slice(0, 6);

  const sentinelQueue = useMemo<Security[]>(
    () => filteredSentinels.map(row => ({ code: row.code, name: row.name, secid: row.secid, assetType: inferAssetType(row.code) })),
    [filteredSentinels]
  );
  const holdingLiveQueue = useMemo<Security[]>(
    () => holdingLiveRows.map(({ holding }) => ({ code: holding.code, name: holding.name, secid: holding.secid || inferSecid(holding.code), assetType: inferAssetType(holding.code) })),
    [holdingLiveRows]
  );
  const reconcileQueue = useMemo<Security[]>(
    () => planReconciliation.map(item => {
      const sec = item.plan.candidate.security;
      return { code: sec.code, name: sec.name, secid: sec.secid, assetType: sec.assetType || inferAssetType(sec.code) };
    }),
    [planReconciliation]
  );
  const limitUpRibbonQueue = useMemo<Security[]>(
    () => (limitUpRibbon ? limitUpRibbon.leaders.map(item => ({ code: item.code, name: item.name, secid: item.secid, assetType: inferAssetType(item.code) })) : []),
    [limitUpRibbon]
  );
  const tQueue = useMemo<Security[]>(
    () => tAssistant.store.items.map(item => ({ code: item.code, name: item.name, secid: item.secid || inferSecid(item.code), assetType: inferAssetType(item.code) })),
    [tAssistant.store.items]
  );

  const todayTradesByCode = tAssistant.store.trades[todayDate] || {};
  const todayTradeSummary = useMemo(() => {
    let count = 0;
    let realized = 0;
    for (const item of tAssistant.store.items) {
      const list = todayTradesByCode[item.code] || [];
      if (!list.length) continue;
      count += list.length;
      realized += settleTrades(list, item.config, item.code).stats.realized;
    }
    return { count, realized };
  }, [tAssistant.store.items, todayTradesByCode]);

  const activeNotes = useMemo(
    () => notesApi.store.notes.filter(note => !note.done),
    [notesApi.store.notes]
  );
  const urgentNotes = useMemo(
    () => activeNotes.filter(note => Boolean(note.conditionHit || note.firedFor || note.remindAt || note.condition)).slice(0, 6),
    [activeNotes]
  );

  const preopenRows = useMemo(
    () =>
      mode !== "preopen"
        ? []
        : buildPreopenAuctionRows({
            holdings,
            plans: activePlans,
            monitorConfigs: stockMonitors.configs,
            quotes: mergedQuotes,
            todayDate
          }),
    [mode, holdings, activePlans, stockMonitors.configs, mergedQuotes, todayDate]
  );
  const visiblePreopenRows = showAllPreopenAuction ? preopenRows : preopenRows.slice(0, 10);
  const preopenQueue = useMemo<Security[]>(
    () => preopenRows.map(row => ({ code: row.code, name: row.name, secid: row.secid, assetType: inferAssetType(row.code) })),
    [preopenRows]
  );

  const morningPriorities = useMemo(
    () =>
      buildMorningPriorities({
        holdings,
        monitorConfigs: stockMonitors.configs,
        copilotAlerts: liveAlerts,
        planReconciliation,
        tItems: tAssistant.store.items,
        urgentNotesCount: urgentNotes.length,
        newsItems
      }),
    [holdings, stockMonitors.configs, liveAlerts, planReconciliation, tAssistant.store.items, urgentNotes.length, newsItems]
  );

  const enableQuickStopLoss = useCallback((code: string, name: string, refPrice?: number | null) => {
    if (!stockMonitors.save) {
      onNavigate("holdings");
      return;
    }
    const qPrice = mergedQuotes[code]?.latest ?? mergedQuotes[code]?.price;
    const base = Number(qPrice) > 0 ? Number(qPrice) : Number(refPrice) > 0 ? Number(refPrice) : null;
    const cfg = buildStopLossMonitorConfig(base, -5, stockMonitors.configs[code]);
    if (cfg && stockMonitors.save(code, cfg)) {
      onShowToast?.(`${name} 已启用 -5% 止损盯盘`);
    }
  }, [stockMonitors, mergedQuotes, onNavigate, onShowToast]);

  const enableBatchStopLoss = useCallback(() => {
    if (!stockMonitors.save) {
      onNavigate("holdings");
      return;
    }
    let count = 0;
    for (const h of holdings) {
      if (!/^\d{6}$/.test(h.code) || stockMonitors.configs[h.code]?.enabled) continue;
      const qPrice = mergedQuotes[h.code]?.latest ?? mergedQuotes[h.code]?.price;
      const base = Number(qPrice) > 0 ? Number(qPrice) : h.costPrice;
      const cfg = buildStopLossMonitorConfig(base, -5, stockMonitors.configs[h.code]);
      if (cfg && stockMonitors.save(h.code, cfg)) count += 1;
    }
    onShowToast?.(count > 0 ? `已为 ${count} 只未设预警持仓开启 -5% 止损盯盘` : "所有持仓均已启用盯盘");
  }, [stockMonitors, holdings, mergedQuotes, onNavigate, onShowToast]);

  const recordReconciliationReview = useCallback(async (row: PlanReconciliationRow) => {
    const sec = row.plan.candidate.security;
    const noteText = buildReconciliationNoteText(row, todayDate);
    const dedupeTag = `[盘后对账 ${todayDate}] ${sec.name}(${sec.code})`;
    if (reconcileSyncingRef.current.has(sec.code)) return;
    const alreadyLogged = (notesApi.store?.notes || []).some(note => note.text.includes(dedupeTag));
    let noteSaved = false;
    if (!alreadyLogged && typeof notesApi.add === "function") {
      const err = notesApi.add({
        text: noteText,
        remindAt: null,
        repeat: "none",
        stock: { code: sec.code, name: sec.name, secid: sec.secid || inferSecid(sec.code) },
        sessionOnly: false
      });
      if (err) {
        onShowToast?.(`记入随心记失败：${err}`);
        return;
      }
      noteSaved = true;
    }

    // 若计划已触发止损或达成目标，顺手把「AI 建议池」里同只股票生效中的建议同步标为失效/关闭，形成复盘闭环。
    let syncedSignals = 0;
    const agentApi = typeof window !== "undefined" ? window.stockApi?.ai?.agent : undefined;
    if ((row.status === "stop-hit" || row.status === "target-hit") && typeof agentApi?.signals === "function" && typeof agentApi?.updateSignal === "function") {
      reconcileSyncingRef.current.add(sec.code);
      setReconcileSyncingCodes(prev => new Set(prev).add(sec.code));
      try {
        const res = await agentApi.signals({ evaluate: false, status: "active", code: sec.code });
        const nextStatus = row.status === "stop-hit" ? "invalidated" : "closed";
        for (const sig of (res?.signals || []).filter(item => item.status === "active" && item.code === sec.code)) {
          await agentApi.updateSignal({ id: sig.id, status: nextStatus });
          syncedSignals += 1;
        }
      } catch {
        // AI 建议池不可用不影响本地复盘笔记保存
      } finally {
        reconcileSyncingRef.current.delete(sec.code);
        setReconcileSyncingCodes(prev => {
          const next = new Set(prev);
          next.delete(sec.code);
          return next;
        });
      }
    }

    const parts = [
      noteSaved ? `已将 ${sec.name} 盘后对账写入随心记` : alreadyLogged ? `${sec.name} 今日对账已在随心记中` : "",
      syncedSignals > 0 ? `并同步${row.status === "stop-hit" ? "失效" : "关闭"} ${syncedSignals} 条 AI 建议` : ""
    ].filter(Boolean);
    if (parts.length) onShowToast?.(parts.join("，"));
  }, [notesApi, todayDate, onShowToast]);

  const saveDailyReconciliationSummary = useCallback(() => {
    const text = buildDailyReconciliationSummaryNote(planReconciliation, todayDate);
    if (!text) {
      onShowToast?.("暂无已刷新收盘价的观察股可汇总");
      return;
    }
    const dedupeTag = `[盘后汇总 ${todayDate}]`;
    if ((notesApi.store?.notes || []).some(note => note.text.includes(dedupeTag))) {
      onShowToast?.(`今日（${todayDate}）盘后汇总复盘已写入随心记`);
      return;
    }
    if (typeof notesApi.add !== "function") return;
    const err = notesApi.add({ text, remindAt: null, repeat: "none", stock: null, sessionOnly: false });
    onShowToast?.(err ? `写入汇总复盘失败：${err}` : `已将今日 ${planReconciliation.filter(r => r.latestPrice !== null).length} 只观察股盘后汇总写入随心记`);
  }, [planReconciliation, todayDate, notesApi, onShowToast]);

  const handlePriorityAction = (item: MorningPriorityItem) => {
    if (item.actionKind === "enable-batch-stop") {
      enableBatchStopLoss();
    } else if (item.actionKind === "open-stock" && item.stock) {
      onOpenStock({ code: item.stock.code, name: item.stock.name, secid: item.stock.secid || "", assetType: inferAssetType(item.stock.code) }, "返回今日驾驶舱");
    } else if (item.targetView) {
      onNavigate(item.targetView as WorkspaceView);
    }
  };

  const realHoldingsSummary = useMemo(() => {
    if (!holdings.length) return null;
    let totalValue = 0;
    let costBasisTotal = 0;
    let totalPnl = 0;
    let pricedCount = 0;
    // 今日盈亏：盯盘时最先看的数字。优先用昨收，没有昨收时用涨跌幅反推。
    let dayPnl = 0;
    let dayPricedCount = 0;
    for (const h of holdings) {
      const shares = Number(h.shares) || 0;
      const cost = Number(h.costPrice) || 0;
      const q = mergedQuotes[h.code];
      const latest = Number(q?.latest ?? q?.price);
      if (shares > 0 && cost > 0) {
        costBasisTotal += cost * shares;
      }
      if (shares > 0 && Number.isFinite(latest) && latest > 0) {
        totalValue += latest * shares;
        pricedCount += 1;
        if (cost > 0) {
          totalPnl += (latest - cost) * shares;
        }
        if (!isQuoteFromPriorSession(q, todayDate)) {
          const preClose = Number(q?.prevClose);
          const changePct = q?.changePct;
          const base = Number.isFinite(preClose) && preClose > 0
            ? preClose
            : typeof changePct === "number" && Number.isFinite(changePct) && changePct > -100 ? latest / (1 + changePct / 100) : Number.NaN;
          if (Number.isFinite(base) && base > 0) {
            dayPnl += (latest - base) * shares;
            dayPricedCount += 1;
          }
        }
      }
    }
    return { count: holdings.length, totalValue, costBasisTotal, totalPnl, pricedCount, dayPnl, dayPricedCount };
  }, [holdings, mergedQuotes, todayDate]);

  const askAiForStock = useCallback((code: string, name: string) => {
    const holding = holdingsByCode.get(code);
    openAgentFor(
      { code, name, assetType: inferAssetType(code) },
      holding ? "holding" : "stock",
      {
        origin: "cockpit",
        ...(holding ? { isHolding: true, ...(holding.costPrice > 0 ? { costPrice: holding.costPrice } : {}) } : {})
      }
    );
  }, [holdingsByCode]);

  const askAiForNews = useCallback((item: NewsEntry) => {
    const related = Array.isArray(item.relatedStocks)
      ? item.relatedStocks.find(s => /^\d{6}$/.test(String(s?.code || "")))
      : undefined;
    const rawCode = related?.code || (Array.isArray(item.codes) ? item.codes.find(c => /^\d{6}$/.test(String(c))) : undefined);
    const focus = rawCode
      ? { code: String(rawCode), name: String(related?.name || rawCode), assetType: inferAssetType(String(rawCode)) }
      : { kind: "market" as const, name: "大盘与持仓快讯" };
    const headline = String(item.title || "").trim();
    const kindLabel = item.type === "announcement" ? "公告" : item.sourceName || "快讯";
    const prompt = `请快速解读这条${kindLabel}对${rawCode ? `${related?.name || rawCode}（${rawCode}）` : "相关板块与持仓"}的实时影响，判断偏利好/中性/利空，并给出盘中应对要点：${headline}`;
    openAgentWithPrompt(focus, prompt, {
      title: `解读 · ${headline.slice(0, 18)}`,
      userContext: { origin: "cockpit-news", newsType: item.type || "news" }
    });
  }, []);

  const renderNewsCard = (limit: number, title: string) => (
    <section className="panel cockpit-card cockpit-card-wide">
      <header className="cockpit-card-head">
        <div><Newspaper size={16} /><h3>{title}</h3></div>
        <button type="button" className="link-btn" onClick={() => onNavigate("news")}>全部资讯 <ArrowUpRight size={13} /></button>
      </header>
      {newsItems.length === 0 ? (
        <div className="cockpit-empty"><p>暂未匹配到关联公告或高重要度快讯。</p></div>
      ) : (
        <ul className="cockpit-news-list">
          {newsItems.slice(0, limit).map((item, idx) => {
            const relatedList = (Array.isArray(item.relatedStocks) ? item.relatedStocks : [])
              .filter(s => /^\d{6}$/.test(String(s?.code || "")))
              .slice(0, 3);
            const fallbackCodes = relatedList.length
              ? []
              : (Array.isArray(item.codes) ? item.codes : [])
                  .filter(c => /^\d{6}$/.test(String(c)))
                  .slice(0, 2);
            return (
              <li key={item.id || idx}>
                <div className="cockpit-news-meta">
                  <span className="cockpit-chip">{item.type === "announcement" ? "公告" : item.sourceName || "资讯"}</span>
                  {item.confirmation?.label && <span className="cockpit-chip muted">{item.confirmation.label}</span>}
                  {relatedList.map(stock => (
                    <button
                      key={stock.code}
                      type="button"
                      className="table-action cockpit-news-stock-btn"
                      onClick={() => onOpenStock({ code: String(stock.code), name: String(stock.name || stock.code), secid: stock.secid || inferSecid(String(stock.code)), assetType: inferAssetType(String(stock.code)) }, "返回今日驾驶舱")}
                    >
                      {stock.name || stock.code}
                    </button>
                  ))}
                  {fallbackCodes.map(code => (
                    <button
                      key={code}
                      type="button"
                      className="table-action cockpit-news-stock-btn"
                      onClick={() => onOpenStock({ code: String(code), name: String(code), secid: inferSecid(String(code)), assetType: inferAssetType(String(code)) }, "返回今日驾驶舱")}
                    >
                      {code}
                    </button>
                  ))}
                  {item.publishedAt && <small>{newsTimeText(item.publishedAt)}</small>}
                  {canOpenAgent() && item.title && (
                    <button
                      type="button"
                      className="table-action cockpit-news-ai-btn"
                      onClick={() => askAiForNews(item)}
                      title="让 AI 实时解读这条公告或快讯对个股/持仓的影响"
                    >
                      <MessagesSquare size={11} />问AI解读
                    </button>
                  )}
                </div>
                <p>{item.title}</p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );

  const meta = MODE_META[mode];
  const phaseLabel = String(phase?.label || "").trim();
  const heroBadge = !phaseLabel
    ? meta.badge
    : phaseLabel === meta.badge || phaseLabel.includes(meta.badge)
      ? phaseLabel
      : `${phaseLabel} · ${meta.badge}`;

  // 有实盘持仓、自选、观察计划、做T或预警时（或手动切换「盘前竞价 / 盘中哨兵 / 收盘核对」时），
  // 把个人盯盘台提到公共榜单前面，打开驾驶舱第一屏就能盯自己的票，切换时段也立即可见。
  const showPersonalDeskFirst =
    manualMode !== null ||
    morningPriorities.length > 0 ||
    holdings.length > 0 ||
    favorites.length > 0 ||
    activePlans.length > 0 ||
    tAssistant.store.items.length > 0 ||
    liveAlerts.length > 0 ||
    urgentNotes.length > 0;

  const personalDeskSection = (
    <>
      {morningPriorities.length > 0 && (
        <section className="panel cockpit-priority-strip" aria-label="今日开盘先盯事项">
          <header className="cockpit-priority-head">
            <div>
              <ShieldAlert size={15} />
              <b>今日先盯这 {morningPriorities.length} 件事</b>
              <small>从风险提醒、没设止损的持仓、观察股买点和持仓公告里自动挑出来</small>
            </div>
          </header>
          <div className="cockpit-priority-grid">
            {morningPriorities.map(item => (
              <article key={item.id} className={`cockpit-priority-item tone-${item.tone}`}>
                <div className="cockpit-priority-meta">
                  <span className={`cockpit-chip ${item.tone}`}>{item.tag}</span>
                  {item.actionLabel && (
                    <button type="button" className="table-action" onClick={() => handlePriorityAction(item)}>
                      {item.actionLabel}
                    </button>
                  )}
                </div>
                <strong>{item.title}</strong>
                <small>{item.detail}</small>
              </article>
            ))}
          </div>
        </section>
      )}

      {mode === "preopen" && (
        <div className="cockpit-grid">
          <section className="panel cockpit-card">
            <header className="cockpit-card-head">
              <div><WalletCards size={16} /><h3>实盘持仓实时盯盘</h3></div>
              <div className="cockpit-plan-actions">
                {holdingLiveRows.some(r => !r.hasMonitor) && stockMonitors.save && (
                  <button type="button" className="table-action" onClick={enableBatchStopLoss} title="为所有未设预警的实盘持仓一键挂 -5% 止损盯盘">
                    <ShieldAlert size={11} />全员挂 -5% 止损
                  </button>
                )}
                <button type="button" className="link-btn" onClick={() => onNavigate("holdings")}>管理持仓 <ArrowUpRight size={13} /></button>
              </div>
            </header>
            {holdingLiveRows.length === 0 ? (
              <div className="cockpit-empty">
                <p>当前未录入实盘持仓。录入持仓成本后，盘前与盘中会自动计算实时浮盈亏并提示未设止损标的。</p>
                <div className="cockpit-action-row">
                  <button type="button" className="primary-btn" onClick={() => onNavigate("holdings")}>录入实盘持仓</button>
                  <button type="button" className="secondary-btn" onClick={() => onNavigate("signals")}>去策略选股</button>
                </div>
              </div>
            ) : (
              <>
                <ul className="cockpit-compact-list">
                  {visibleHoldingLiveRows.map(({ holding, latest, changePct, pnlPct, hasMonitor, triggered }) => (
                    <li key={holding.code} className="cockpit-note-item cockpit-note-action-row">
                      <div className="cockpit-holding-live-main">
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() => onOpenStock({ code: holding.code, name: holding.name, secid: holding.secid, assetType: inferAssetType(holding.code) }, "返回今日驾驶舱", holdingLiveQueue)}
                        >
                          <b>{holding.name}</b> <small>{holding.code}</small>
                        </button>
                        <span className={changePct === null ? "cockpit-muted" : changePct >= 0 ? "tone-up" : "tone-down"}>
                          {latest !== null ? latest.toFixed(priceDecimalsOf(holding.code)) : "--"}{changePct !== null ? ` (${changePct >= 0 ? "+" : ""}${changePct.toFixed(2)}%)` : ""}
                        </span>
                        {pnlPct !== null && (
                          <small className={pnlPct >= 0 ? "tone-up" : "tone-down"}>
                            浮盈亏 {pnlPct >= 0 ? "+" : ""}{pnlPct.toFixed(1)}%
                          </small>
                        )}
                        {triggered ? (
                          <span className="cockpit-chip danger">预警触发</span>
                        ) : hasMonitor ? (
                          <span className="cockpit-chip good">盯盘中</span>
                        ) : (
                          <span className="cockpit-chip muted">未设止损</span>
                        )}
                      </div>
                      <span className="cockpit-plan-actions">
                        {!hasMonitor && stockMonitors.save && (
                          <button
                            type="button"
                            className="table-action"
                            onClick={() => enableQuickStopLoss(holding.code, holding.name, holding.costPrice)}
                          >
                            -5% 止损
                          </button>
                        )}
                        {canOpenAgent() && (
                          <button
                            type="button"
                            className="table-action"
                            onClick={() => askAiForStock(holding.code, holding.name)}
                          >
                            <MessagesSquare size={11} />问AI
                          </button>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
                {holdingLiveRows.length > 6 && (
                  <button
                    type="button"
                    className="link-btn cockpit-expand-more-btn"
                    onClick={() => setShowAllPreopenHoldings(v => !v)}
                  >
                    {showAllPreopenHoldings ? "收起为前 6 只持仓" : `展开全部 ${holdingLiveRows.length} 只实盘持仓`}
                  </button>
                )}
              </>
            )}
          </section>

          <section className="panel cockpit-card">
            <header className="cockpit-card-head">
              <div><ArrowDownUp size={16} /><h3>今天能卖的仓位与随心记待办</h3></div>
              <button type="button" className="link-btn" onClick={() => onNavigate("t-assistant")}>做T助手 <ArrowUpRight size={13} /></button>
            </header>
            {tAssistant.store.items.length === 0 && urgentNotes.length === 0 ? (
              <div className="cockpit-empty">
                <p>做T队列和待提醒随心记均为空。可以在持仓、随心记或个股页一键加入做T跟踪。</p>
              </div>
            ) : (
              <div className="cockpit-split-lists">
                {tAssistant.store.items.length > 0 && (
                  <ul className="cockpit-compact-list">
                    {tAssistant.store.items.map(item => {
                      const runtime = tAssistant.runtimes[item.code];
                      return (
                        <li key={item.code}>
                          <button
                            type="button"
                            className="cockpit-link-row"
                            onClick={() => onOpenStock({ code: item.code, name: item.name, secid: item.secid, assetType: inferAssetType(item.code) }, "返回今日驾驶舱", tQueue)}
                          >
                            <span><b>{item.name}</b> <small>{item.code}</small></span>
                            <span>
                              可卖 {maskSensitiveText(`${item.config.sellableShares} 股`, privacyMask)} · 成本 {item.config.costPrice > 0 ? item.config.costPrice.toFixed(priceDecimalsOf(item.code)) : "未设"}
                              {runtime?.analysis ? ` · 偏离 ${runtime.analysis.deviationPct >= 0 ? "+" : ""}${runtime.analysis.deviationPct.toFixed(2)}%` : ""}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {urgentNotes.length > 0 && (
                  <div className="cockpit-list-block">
                    <b>随心记条件与提醒（{urgentNotes.length}）</b>
                    <ul className="cockpit-compact-list">
                      {urgentNotes.map(note => (
                        <li key={note.id} className="cockpit-note-item cockpit-note-action-row">
                          <div className="cockpit-note-text">
                            <span>{note.text}</span>
                            {note.stock && (
                              <button
                                type="button"
                                className="link-btn"
                                onClick={() => onOpenStock({ code: note.stock!.code, name: note.stock!.name, secid: note.stock!.secid || "", assetType: inferAssetType(note.stock!.code) }, "返回今日驾驶舱")}
                              >
                                {note.stock.name} {note.stock.code}
                              </button>
                            )}
                          </div>
                          {typeof notesApi.update === "function" && (
                            <button
                              type="button"
                              className="table-action"
                              title="标记这条随心记已完成"
                              onClick={() => notesApi.update(note.id, { done: true })}
                            >
                              <Check size={12} />完成
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </section>

          <section className="panel cockpit-card cockpit-card-wide">
            <header className="cockpit-card-head">
              <div><Activity size={16} /><h3>持仓与计划竞价异动速览</h3></div>
              <small className="cockpit-muted">按涨跌幅绝对值与止损风险排序 · 高开 ≥3.5% 防追高 / 低开 ≤-3% 警惕止损</small>
            </header>
            {preopenRows.length === 0 ? (
              <div className="cockpit-empty"><p>暂无持仓或观察股。在 AI 选股、策略选股、涨停池等页面点「+驾驶舱」后，盘前会在这里汇总竞价与止损状态。</p></div>
            ) : (
              <div className="cockpit-table-wrap">
                <table className="cockpit-table">
                  <thead>
                    <tr>
                      <th>股票 / 身份</th>
                      <th>现价 / 竞价涨跌</th>
                      <th>成本或计划止损</th>
                      <th>盘前状态</th>
                      <th>快捷动作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visiblePreopenRows.map(row => {
                      const digits = priceDecimalsOf(row.code);
                      return (
                      <tr key={row.code} className={row.gapTone === "stop-hit" ? "cockpit-row-danger" : undefined}>
                        <td>
                          <button
                            type="button"
                            className="link-btn"
                            onClick={() => onOpenStock({ code: row.code, name: row.name, secid: row.secid, assetType: inferAssetType(row.code) }, "返回今日驾驶舱", preopenQueue)}
                          >
                            <b>{row.name}</b> <small>{row.code}</small>
                          </button>{" "}
                          {row.isHolding && <span className="cockpit-chip muted">持仓</span>}
                          {row.hasPlan && planChip(row.code)}
                        </td>
                        <td className={row.changePct === null ? "" : row.changePct >= 0 ? "tone-up" : "tone-down"}>
                          {row.latestPrice !== null ? row.latestPrice.toFixed(digits) : "--"}{" "}
                          <small>{row.changePct !== null ? `${row.changePct >= 0 ? "+" : ""}${row.changePct.toFixed(2)}%` : ""}</small>
                        </td>
                        <td>
                          {row.planStop ? `止损 ${row.planStop.toFixed(digits)}` : row.referencePrice ? `基准 ${row.referencePrice.toFixed(digits)}` : "--"}
                        </td>
                        <td>
                          <span className={`cockpit-chip ${row.gapTone === "stop-hit" || row.gapTone === "weak-alert" ? "danger" : row.gapTone === "chase-warn" ? "warn" : row.gapTone === "in-band" ? "good" : "muted"}`}>
                            {row.gapLabel}
                          </span>
                        </td>
                        <td>
                          {!row.hasMonitor && row.isHolding && stockMonitors.save ? (
                            <button
                              type="button"
                              className="table-action"
                              onClick={() => enableQuickStopLoss(row.code, row.name, row.referencePrice)}
                            >
                              加 -5% 止损
                            </button>
                          ) : row.hasMonitor ? (
                            <span className="cockpit-muted">盯盘中</span>
                          ) : (
                            <button
                              type="button"
                              className="link-btn"
                              onClick={() => onOpenStock({ code: row.code, name: row.name, secid: row.secid, assetType: inferAssetType(row.code) }, "返回今日驾驶舱", preopenQueue)}
                            >
                              看图
                            </button>
                          )}
                          {planActions(row.code)}
                        </td>
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
                {preopenRows.length > 10 && (
                  <button
                    type="button"
                    className="link-btn cockpit-expand-more-btn"
                    onClick={() => setShowAllPreopenAuction(v => !v)}
                  >
                    {showAllPreopenAuction ? "收起为前 10 只" : `展开全部 ${preopenRows.length} 只持仓与计划竞价`}
                  </button>
                )}
              </div>
            )}
          </section>

          {renderNewsCard(8, "持仓 · 自选 · 计划关联公告与实时快讯")}
        </div>
      )}

      {mode === "intraday" && (
        <div className="cockpit-grid">
          <section className="panel cockpit-card cockpit-card-wide">
            <header className="cockpit-card-head">
              <div><Activity size={16} /><h3>实盘实时哨兵（持仓 · 观察 · 做T · 盯盘）</h3></div>
              <small className="cockpit-muted">按风险/信号优先级自动排序，点击标名进入个股工作台</small>
            </header>
            {sentinels.length > 0 && (
              <div className="cockpit-sentinel-filters" role="group" aria-label="哨兵身份与信号筛选">
                {([
                  ["all", "全部", sentinelRoleCounts.all],
                  ["signal", "有信号", sentinelRoleCounts.signal],
                  ["持仓", "持仓", sentinelRoleCounts["持仓"]],
                  ["计划", "观察计划", sentinelRoleCounts["计划"]],
                  ["做T", "做T", sentinelRoleCounts["做T"]],
                  ["自选", "自选", sentinelRoleCounts["自选"]]
                ] as const).map(([roleId, label, count]) => (
                  <button
                    key={roleId}
                    type="button"
                    aria-pressed={sentinelRoleFilter === roleId}
                    className={`table-action${sentinelRoleFilter === roleId ? " active" : ""}`}
                    onClick={() => {
                      setSentinelRoleFilter(roleId);
                      setShowAllSentinels(false);
                    }}
                  >
                    {label}
                    <small>{count}</small>
                  </button>
                ))}
              </div>
            )}
            {sentinels.length === 0 ? (
              <div className="cockpit-empty"><p>暂未添加实盘持仓、自选、观察股或做T标的。点右上「添加观察股」或前往选股页加入。</p></div>
            ) : filteredSentinels.length === 0 ? (
              <div className="cockpit-empty">
                <p>当前筛选分类下暂无标的。</p>
                <button type="button" className="table-action" onClick={() => setSentinelRoleFilter("all")}>显示全部 ({sentinels.length})</button>
              </div>
            ) : (
              <div className="cockpit-table-wrap">
                <table className="cockpit-table">
                  <thead>
                    <tr>
                      <th>标的</th>
                      <th>来源标签</th>
                      <th>现价 / 涨跌</th>
                      <th>盯盘与风控位</th>
                      <th>持仓 / 做T 实时状态</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleSentinels.map(row => {
                      const hasPlan = planByCode.has(row.code);
                      const holding = holdingsByCode.get(row.code);
                      const hasMonitor = Boolean(stockMonitors.configs[row.code]?.enabled);
                      return (
                        <tr key={row.code} className={planStatusByCode.get(row.code)?.status === "stop-hit" ? "cockpit-row-danger" : undefined}>
                          <td>
                            <button
                              type="button"
                              className="link-btn"
                              onClick={() => onOpenStock({ code: row.code, name: row.name, secid: row.secid, assetType: inferAssetType(row.code) }, "返回今日驾驶舱", sentinelQueue)}
                            >
                              <b>{row.name}</b> <small>{row.code}</small>
                            </button>
                          </td>
                          <td>
                            <div className="cockpit-role-tags">
                              {row.roles.map(role => role === "计划" ? planChip(row.code) : <span key={role} className="cockpit-chip muted">{role}</span>)}
                            </div>
                          </td>
                          <td className={row.changePct === null ? "" : row.changePct >= 0 ? "tone-up" : "tone-down"}>
                            {row.latestPrice !== null ? row.latestPrice.toFixed(priceDecimalsOf(row.code)) : "--"}{" "}
                            <small>{row.changePct !== null ? `${row.changePct >= 0 ? "+" : ""}${row.changePct.toFixed(2)}%` : ""}</small>
                          </td>
                          <td>
                            {row.monitorSummary ? (
                              <span className={row.monitorTone === "alert" ? "tone-warn" : ""}>
                                <Crosshair size={12} /> {row.monitorSummary}
                              </span>
                            ) : row.planBandLabel ? (
                              <span className="cockpit-plan-band"><Target size={12} /> 计划 {row.planBandLabel} {planStatusChip(row.code)}</span>
                            ) : (
                              <span className="cockpit-muted">{holding ? "未设止损盯盘" : "未设阈值"}</span>
                            )}
                          </td>
                          <td>
                            {row.tSummary ? (
                              <span className={row.tTone === "buy" ? "tone-up" : row.tTone === "sell" ? "tone-down" : ""}>
                                {row.tSummary}
                              </span>
                            ) : row.holdingPnlPct !== null ? (
                              <span className={row.holdingPnlPct >= 0 ? "tone-up" : "tone-down"}>
                                持仓浮盈亏 {row.holdingPnlPct >= 0 ? "+" : ""}{row.holdingPnlPct.toFixed(1)}%
                              </span>
                            ) : (
                              <span className="cockpit-muted">--</span>
                            )}
                          </td>
                          <td>
                            <span className="cockpit-plan-actions">
                              {holding && !hasMonitor && stockMonitors.save && (
                                <button
                                  type="button"
                                  className="table-action"
                                  onClick={() => enableQuickStopLoss(row.code, row.name, holding.costPrice)}
                                  title="为该实盘持仓一键挂 -5% 止损提醒"
                                >
                                  -5% 止损
                                </button>
                              )}
                              {!hasPlan && (
                                <button
                                  type="button"
                                  className="table-action"
                                  onClick={() => setAdjustTarget({
                                    code: row.code,
                                    name: row.name,
                                    secid: row.secid,
                                    assetType: inferAssetType(row.code),
                                    referencePrice: row.latestPrice,
                                    source: "盘中哨兵"
                                  })}
                                  title="设定买点区间与止损位加入观察计划"
                                >
                                  <Plus size={11} />观察
                                </button>
                              )}
                              {!hasPlan && canOpenAgent() && (
                                <button
                                  type="button"
                                  className="table-action"
                                  onClick={() => askAiForStock(row.code, row.name)}
                                  aria-label={`向 AI 询问 ${row.name}`}
                                >
                                  <MessagesSquare size={11} />问AI
                                </button>
                              )}
                              {planActions(row.code)}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {filteredSentinels.length > 18 && (
                  <button
                    type="button"
                    className="link-btn cockpit-expand-more-btn"
                    onClick={() => setShowAllSentinels(v => !v)}
                  >
                    {showAllSentinels ? "收起为前 18 只" : `展开全部 ${filteredSentinels.length} 只哨兵标的`}
                  </button>
                )}
              </div>
            )}
          </section>

          <section className="panel cockpit-card">
            <header className="cockpit-card-head">
              <div><BellRing size={16} /><h3>实时预警与动作优先队列</h3></div>
              <span className="cockpit-muted">{liveAlerts.length} 条</span>
            </header>
            {liveAlerts.length === 0 ? (
              <div className="cockpit-empty"><ShieldCheck size={20} /><p>当前没有触发的价格预警、做T信号或数据异常。</p></div>
            ) : (
              <ul className="cockpit-alert-feed">
                {liveAlerts.slice(0, 8).map(alert => (
                  <li key={alert.id}>
                    <button
                      type="button"
                      className="cockpit-alert-row"
                      onClick={() => {
                        if (alert.stock && alert.targetView === "dashboard") {
                          onOpenStock({ code: alert.stock.code, name: alert.stock.name, secid: alert.stock.secid || "", assetType: inferAssetType(alert.stock.code) }, "返回今日驾驶舱");
                        } else {
                          onNavigate(alert.targetView);
                        }
                      }}
                    >
                      <span className={`copilot-tag kind-${alert.kind}`}>{alert.tag}</span>
                      <div>
                        <strong>{alert.title}</strong>
                        <small>{alert.detail}</small>
                      </div>
                      <ArrowUpRight size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel cockpit-card">
            <header className="cockpit-card-head">
              <div><ZapIcon /><h3>常用入口</h3></div>
            </header>
            <div className="cockpit-quick-grid">
              <button type="button" className="cockpit-quick-tile" onClick={() => onNavigate("signals")}>
                <TrendingUp size={18} />
                <b>策略选股与趋势雷达</b>
                <small>按条件扫一遍全市场</small>
              </button>
              <button type="button" className="cockpit-quick-tile" onClick={() => onNavigate("ai-picks")}>
                <Sparkles size={18} />
                <b>AI 多模型一起打分</b>
                <small>看几个模型的看法是否一致</small>
              </button>
              <button type="button" className="cockpit-quick-tile" onClick={() => onNavigate("ai-agent")}>
                <Bot size={18} />
                <b>AI 问股（已连账户）</b>
                <small>自动读取持仓 / 做T / 计划</small>
              </button>
              <button type="button" className="cockpit-quick-tile" onClick={() => onNavigate("notes")}>
                <NotebookPen size={18} />
                <b>随心记与盘中盯盘</b>
                <small>到点提醒 · 条件单直转做T</small>
              </button>
            </div>
          </section>

          {renderNewsCard(5, "盘中关联公告与实时快讯")}
        </div>
      )}

      {mode === "afterclose" && (
        <div className="cockpit-grid">
          <section className="panel cockpit-card cockpit-card-wide">
            <header className="cockpit-card-head">
              <div><Target size={16} /><h3>观察股收盘核对</h3></div>
              <div className="cockpit-plan-actions">
                {planReconciliation.some(r => r.latestPrice !== null) && typeof notesApi.add === "function" && (
                  <button type="button" className="table-action" onClick={saveDailyReconciliationSummary} title="把今天全部已核对观察股一键汇总成一条记录写入随心记">
                    <NotebookPen size={12} />汇总记入随心记
                  </button>
                )}
                <button type="button" className="link-btn" onClick={() => onNavigate("review")}>前往专业复盘 <ArrowUpRight size={13} /></button>
              </div>
            </header>
            {planReconciliation.length === 0 ? (
              <div className="cockpit-empty">
                <p>驾驶舱里还没有观察股。点右上「添加观察股」或在选股页点「+驾驶舱」，收盘后会在这里核对买点与止损触达状态。</p>
              </div>
            ) : (
              <div className="cockpit-table-wrap">
                <table className="cockpit-table">
                  <thead>
                    <tr>
                      <th>股票</th>
                      <th>计划买入区 / 止损</th>
                      <th>现价 / 涨跌</th>
                      <th>偏离基准</th>
                      <th>结论</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {planReconciliation.map(item => {
                      const sec = item.plan.candidate.security;
                      const digits = priceDecimalsOf(sec.code);
                      const p = item.plan.candidate.plan;
                      return (
                        <tr key={item.plan.id} className={item.status === "stop-hit" ? "cockpit-row-danger" : undefined}>
                          <td>
                            <button
                              type="button"
                              className="link-btn"
                              onClick={() => onOpenStock({ code: sec.code, name: sec.name, secid: sec.secid, assetType: sec.assetType || inferAssetType(sec.code) }, "返回今日驾驶舱", reconcileQueue)}
                            >
                              <b>{sec.name}</b> <small>{sec.code}</small>
                            </button>
                          </td>
                          <td>{p ? `${p.minEntry ? `${p.minEntry.toFixed(digits)}~` : ""}${p.maxEntry.toFixed(digits)} / 损 ${p.stop.toFixed(digits)}${item.targetPrice ? ` / 目标 ${item.targetPrice.toFixed(digits)}` : ""}` : "--"}</td>
                          <td className={item.changePct === null ? "" : item.changePct >= 0 ? "tone-up" : "tone-down"}>
                            {item.latestPrice !== null ? item.latestPrice.toFixed(digits) : "--"}{" "}
                            <small>{item.changePct !== null ? `${item.changePct >= 0 ? "+" : ""}${item.changePct.toFixed(2)}%` : ""}</small>
                          </td>
                          <td>{item.diffFromEntryPct !== null ? `${item.diffFromEntryPct >= 0 ? "+" : ""}${item.diffFromEntryPct.toFixed(1)}%` : "--"}</td>
                          <td>
                            <span className={`cockpit-chip ${item.status === "stop-hit" ? "danger" : item.status === "target-hit" || item.status === "in-band" || item.status === "above-band" ? "good" : "muted"}`}>
                              {item.statusLabel}
                            </span>{" "}
                            <small className="cockpit-muted">{item.detail}</small>
                          </td>
                          <td>
                            <span className="cockpit-plan-actions">
                              {item.latestPrice !== null && (
                                <button
                                  type="button"
                                  className="table-action"
                                  disabled={reconcileSyncingCodes.has(sec.code)}
                                  title={item.status === "stop-hit" || item.status === "target-hit" ? "写入随心记，并同步更新该股在 AI 建议池的生效状态" : "把今日核对结论写入随心记"}
                                  onClick={() => void recordReconciliationReview(item)}
                                >
                                  <NotebookPen size={11} />
                                  {reconcileSyncingCodes.has(sec.code) ? "同步中" : "记随心记"}
                                </button>
                              )}
                              {planActions(sec.code)}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="panel cockpit-card">
            <header className="cockpit-card-head">
              <div><Gauge size={16} /><h3>当日做T与实盘持仓核对</h3></div>
              <button type="button" className="link-btn" onClick={() => onNavigate("t-assistant")}>做T记录 <ArrowUpRight size={13} /></button>
            </header>
            <div className="cockpit-review-box">
              <p>今日登记做T成交：<b>{todayTradeSummary.count}</b> 笔 · 净差价：
                <b className={todayTradeSummary.realized >= 0 ? "tone-up" : "tone-down"}>
                  {maskSensitiveText(`${todayTradeSummary.realized >= 0 ? "+" : ""}${todayTradeSummary.realized.toFixed(2)} 元`, privacyMask)}
                </b>
              </p>
              <p>
                实盘持仓：<b>{holdings.length}</b> 只
                {realHoldingsSummary && realHoldingsSummary.pricedCount > 0 ? (
                  <>
                    {realHoldingsSummary.dayPricedCount > 0 && (
                      <>
                        {" · "}今日：
                        <b className={realHoldingsSummary.dayPnl >= 0 ? "tone-up" : "tone-down"}>
                          {maskSensitiveText(`${realHoldingsSummary.dayPnl >= 0 ? "+" : ""}${realHoldingsSummary.dayPnl.toLocaleString("zh-CN", { maximumFractionDigits: 0 })} 元`, privacyMask)}
                        </b>
                      </>
                    )}
                    {" · "}实时总浮盈亏：
                    <b className={realHoldingsSummary.totalPnl >= 0 ? "tone-up" : "tone-down"}>
                      {maskSensitiveText(`${realHoldingsSummary.totalPnl >= 0 ? "+" : ""}${realHoldingsSummary.totalPnl.toLocaleString("zh-CN", { maximumFractionDigits: 0 })} 元`, privacyMask)}
                    </b>
                  </>
                ) : (
                  <span className="cockpit-muted"> · 盯盘启用 {enabledMonitorCount} 只</span>
                )}
              </p>
              <div className="cockpit-action-row">
                <button type="button" className="secondary-btn" onClick={() => onNavigate("holdings")}>管理实盘持仓</button>
                <button type="button" className="secondary-btn" onClick={() => onNavigate("t-assistant")}>做T助手</button>
              </div>
            </div>
          </section>

          <section className="panel cockpit-card">
            <header className="cockpit-card-head">
              <div><BellRing size={16} /><h3>今日预警触发与待办</h3></div>
              <button type="button" className="link-btn" onClick={() => onNavigate("review")}><BookOpenCheck size={13} />前往专业复盘 <ArrowUpRight size={13} /></button>
            </header>
            {liveAlerts.length === 0 && urgentNotes.length === 0 ? (
              <div className="cockpit-empty">
                <p>今日暂无未处理的盘中预警或随心记待办。深度市场复盘、连板梯队与 AI 后验回看已独立收纳在「专业复盘」。</p>
                <div className="cockpit-action-row">
                  <button type="button" className="primary-btn" onClick={() => onNavigate("review")}><BookOpenCheck size={14} />进入专业复盘</button>
                  <button type="button" className="secondary-btn" onClick={() => onNavigate("notes")}>查看随心记</button>
                </div>
              </div>
            ) : (
              <div className="cockpit-review-box">
                {liveAlerts.slice(0, 4).map(alert => (
                  <div key={alert.id} className="cockpit-note-item cockpit-note-action-row">
                    <div className="cockpit-note-text">
                      <span><b>[{alert.tag}]</b> {alert.title}</span>
                      <small className="cockpit-muted">{alert.detail}</small>
                    </div>
                    {alert.stock && (
                      <button
                        type="button"
                        className="table-action"
                        onClick={() => onOpenStock({ code: alert.stock!.code, name: alert.stock!.name, secid: alert.stock!.secid || "", assetType: inferAssetType(alert.stock!.code) }, "返回今日驾驶舱")}
                      >
                        看图
                      </button>
                    )}
                  </div>
                ))}
                {urgentNotes.slice(0, 3).map(note => (
                  <div key={note.id} className="cockpit-note-item cockpit-note-action-row">
                    <div className="cockpit-note-text">
                      <span>{note.text}</span>
                    </div>
                    {typeof notesApi.update === "function" && (
                      <button type="button" className="table-action" onClick={() => notesApi.update(note.id, { done: true })}>
                        <Check size={11} />完成
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </>
  );
  return (
    <div className="cockpit-view" data-cockpit-mode={mode}>
      {showOnboarding && (
        <section className="panel cockpit-onboarding" aria-label="3 步快速启用引导">
          <header className="cockpit-onboarding-head">
            <div>
              <span className="cockpit-pill-badge"><Sparkles size={13} />快速上手</span>
              <h3>3 步快速启用引导卡</h3>
              <p>还没有持仓和自选股。按下面三步设置好，盘中就能自动帮你盯盘和复盘。</p>
            </div>
            <button
              type="button"
              className="secondary-btn cockpit-onboarding-dismiss"
              aria-label="关闭快速启用引导"
              onClick={dismissOnboarding}
            >
              <X size={14} />不再提示
            </button>
          </header>
          <div className="cockpit-onboarding-steps">
            <article className="cockpit-onboarding-step">
              <span className="cockpit-onboarding-num">1</span>
              <div>
                <b>导入或添加持仓与自选</b>
                <small>录入持仓成本和股数，或者添加自选，就能开启止损和异动提醒。</small>
                <div className="cockpit-onboarding-actions">
                  <button type="button" className="primary-btn" onClick={() => onNavigate("holdings")}>去添加持仓</button>
                  <button type="button" className="secondary-btn" onClick={() => onNavigate("favorites")}>去添加自选</button>
                </div>
              </div>
            </article>
            <article className="cockpit-onboarding-step">
              <span className="cockpit-onboarding-num">2</span>
              <div>
                <b>1 分钟配置扶摇行情或 AI 助手</b>
                <small>填入同花顺扶摇 API Key 让行情更快；配置 AI 模型后可以用 AI 问股和 AI 复盘。</small>
                <div className="cockpit-onboarding-actions">
                  <button type="button" className="secondary-btn" onClick={() => openSettingsCategory("sources")}>配置扶摇行情</button>
                  <button type="button" className="secondary-btn" onClick={() => openSettingsCategory("ai")}>配置 AI 助手</button>
                </div>
              </div>
            </article>
            <article className="cockpit-onboarding-step">
              <span className="cockpit-onboarding-num">3</span>
              <div>
                <b>开始盘中盯盘或按需运行策略选股</b>
                <small>选出的股票点「+驾驶舱」一键加入，这里会跟踪买点与止损 5 个交易日。</small>
                <div className="cockpit-onboarding-actions">
                  <button type="button" className="primary-btn" onClick={() => onNavigate("signals")}>去运行策略选股</button>
                </div>
              </div>
            </article>
          </div>
        </section>
      )}
      <section className="panel cockpit-hero">
        <div className="cockpit-hero-head">
          <div className="cockpit-hero-title">
            <span className="cockpit-pill-badge"><Radar size={14} />{heroBadge}</span>
            <h1>今日驾驶舱</h1>
            <p>{meta.focus}</p>
          </div>
          <div className="cockpit-hero-controls">
            <div className="cockpit-mode-switch" role="tablist" aria-label="交易时段模式">
              {(["preopen", "intraday", "afterclose"] as CockpitSessionMode[]).map(item => (
                <button
                  key={item}
                  type="button"
                  role="tab"
                  aria-selected={mode === item}
                  className={mode === item ? "active" : ""}
                  onClick={() => setManualMode(item)}
                >
                  {MODE_META[item].label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className={`primary-btn cockpit-quick-add-toggle${quickAddOpen ? " active" : ""}`}
              aria-expanded={quickAddOpen}
              onClick={() => setQuickAddOpen(v => !v)}
              title="直接搜索股票并设定买点区间与止损位加入今日驾驶舱"
            >
              <Plus size={14} />
              添加观察股
            </button>
            <label className="cockpit-default-toggle" title="下次打开软件直接进入今日驾驶舱">
              <input
                type="checkbox"
                checked={isDefaultView}
                onChange={event => onToggleDefaultView(event.target.checked)}
              />
              <span>设为默认启动页</span>
            </label>
            <button
              type="button"
              className="secondary-btn"
              onClick={() => {
                void refreshCockpit(true, true);
                void loadMarketPulse(true);
                setMarketSyncNonce(n => n + 1);
              }}
              disabled={refreshing || pulseLoading}
            >
              <RefreshCw size={14} className={refreshing || pulseLoading ? "spin" : ""} />
              {refreshing || pulseLoading ? "同步中…" : lastRefreshedAt ? `已同步 ${lastRefreshedAt}` : "同步驾驶舱"}
            </button>
          </div>
        </div>

        {quickAddOpen && (
          <div className="cockpit-quick-add-bar" role="region" aria-label="快速添加观察股到驾驶舱">
            <label className="cockpit-quick-add-input">
              <Search size={14} />
              <input
                type="search"
                autoFocus
                value={quickAddQuery}
                onChange={e => setQuickAddQuery(e.target.value)}
                onKeyDown={e => {
                  if (e.key === "Escape") {
                    setQuickAddOpen(false);
                  } else if (e.key === "Enter" && quickAddCandidates[0]) {
                    e.preventDefault();
                    selectQuickAddSecurity(quickAddCandidates[0]);
                  }
                }}
                placeholder="输入代码 / 名称 / 拼音，回车直接设定买点与止损加入驾驶舱…"
                aria-label="搜索要加入驾驶舱的股票"
              />
              {quickAddSearching && <small>搜索中…</small>}
            </label>
            <div className="cockpit-quick-add-chips">
              {quickAddCandidates.map(sec => (
                <button
                  key={sec.code}
                  type="button"
                  className="table-action"
                  onClick={() => selectQuickAddSecurity(sec)}
                >
                  <Plus size={11} />
                  <b>{sec.name}</b>
                  <small>{sec.code}</small>
                </button>
              ))}
              {!quickAddCandidates.length && quickAddQuery.trim() && !quickAddSearching && (
                <small className="cockpit-muted">未找到匹配标的，请输入 6 位证券代码或简称</small>
              )}
            </div>
            <button type="button" className="table-action" onClick={() => setQuickAddOpen(false)} aria-label="收起添加观察股"><X size={12} />收起</button>
          </div>
        )}

        <div className="cockpit-kpi-strip">
          <button
            type="button"
            className="cockpit-kpi is-interactive"
            onClick={() => (liveAlerts.length > 0 ? setManualMode("intraday") : onNavigate("dashboard"))}
            title={liveAlerts.length > 0 ? "切换到盘中哨兵查看实时预警明细" : "查看实时涨停池与短线热度"}
          >
            <span>实时预警 <ArrowUpRight size={12} /></span>
            <strong className={liveAlerts.length > 0 || marketPulse?.tone === "defense" || marketPulse?.tone === "warning" ? "tone-warn" : "tone-ok"}>
              {liveAlerts.length > 0 ? `${liveAlerts.length} 项待看` : marketPulse?.tone === "defense" ? (marketPulse.stale ? "上个交易日偏弱" : "大盘偏弱") : marketPulse?.tone === "warning" ? (marketPulse.stale ? "上个交易日有分歧" : "大盘有分歧") : "盘面平稳"}
            </strong>
            <small>{live ? (enabledMonitorCount > 0 ? `正在盯盘 ${enabledMonitorCount} 只标的` : "正在实时同步 · 点击看涨停池") : "实时轮询已暂停"}</small>
          </button>
          <button
            type="button"
            className="cockpit-kpi is-interactive"
            onClick={() => (activePlans.length > 0 ? setManualMode("afterclose") : setQuickAddOpen(true))}
            title={activePlans.length > 0 ? "查看观察股买点与止损触达状态" : "点击添加第一只观察股"}
          >
            <span>驾驶舱观察 <ArrowUpRight size={12} /></span>
            <strong>{activePlans.length} 只待跟踪</strong>
            <small>
              {planReconciliation.filter(r => r.status === "stop-hit").length > 0
                ? `${planReconciliation.filter(r => r.status === "stop-hit").length} 只触发止损`
                : planReconciliation.filter(r => r.status === "target-hit").length > 0
                  ? `${planReconciliation.filter(r => r.status === "target-hit").length} 只达成目标位`
                  : planReconciliation.filter(r => r.status === "in-band").length > 0
                    ? `${planReconciliation.filter(r => r.status === "in-band").length} 只处于买点区`
                    : activePlans.length === 0
                      ? "点击直接添加观察股"
                      : `${PLAN_COCKPIT_TRADING_DAYS} 个交易日后自动移出`}
            </small>
          </button>
          <button
            type="button"
            className="cockpit-kpi is-interactive"
            onClick={() => onNavigate("t-assistant")}
            title="进入做T助手查看分时偏离与可卖底仓"
          >
            <span>T+1 与做T队列 <ArrowUpRight size={12} /></span>
            <strong>{tAssistant.store.items.length} 只跟踪</strong>
            <small>
              {todayTradeSummary.count > 0
                ? `今日成交 ${todayTradeSummary.count} 笔 · 净盈亏 ${maskSensitiveText(`${todayTradeSummary.realized >= 0 ? "+" : ""}${todayTradeSummary.realized.toFixed(0)}`, privacyMask)}`
                : tAssistant.store.lastRolloverDay === todayDate
                  ? "今日已自动完成 T+1 仓位结转"
                  : "点击进入做T助手"}
            </small>
          </button>
          {realHoldingsSummary ? (
            <button
              type="button"
              className="cockpit-kpi is-interactive"
              onClick={() => onNavigate("holdings")}
              title="进入持仓股查看实盘成本与止损盯盘"
            >
              <span>实盘持仓 / 浮盈亏 <ArrowUpRight size={12} /></span>
              <strong>
                {realHoldingsSummary.pricedCount > 0 && realHoldingsSummary.totalValue > 0
                  ? maskSensitiveText(`${realHoldingsSummary.totalValue.toLocaleString("zh-CN", { maximumFractionDigits: 0 })} 元${realHoldingsSummary.pricedCount < realHoldingsSummary.count ? `（${realHoldingsSummary.pricedCount}/${realHoldingsSummary.count}只已报价）` : ""}`, privacyMask)
                  : realHoldingsSummary.costBasisTotal > 0
                    ? `成本 ${maskSensitiveText(`${realHoldingsSummary.costBasisTotal.toLocaleString("zh-CN", { maximumFractionDigits: 0 })} 元`, privacyMask)}`
                    : `${maskSensitiveText(String(realHoldingsSummary.count), privacyMask)} 只持仓`}
              </strong>
              <small>
                {realHoldingsSummary.pricedCount > 0
                  ? <>
                      {realHoldingsSummary.dayPricedCount > 0 && <em className={realHoldingsSummary.dayPnl > 0 ? "tone-up" : realHoldingsSummary.dayPnl < 0 ? "tone-down" : ""}>今日 {maskSensitiveText(`${realHoldingsSummary.dayPnl >= 0 ? "+" : ""}${realHoldingsSummary.dayPnl.toLocaleString("zh-CN", { maximumFractionDigits: 0 })} 元`, privacyMask)}</em>}
                      {realHoldingsSummary.dayPricedCount > 0 && " · "}
                      <em className={realHoldingsSummary.totalPnl > 0 ? "tone-up" : realHoldingsSummary.totalPnl < 0 ? "tone-down" : ""}>浮盈亏 {maskSensitiveText(`${realHoldingsSummary.totalPnl >= 0 ? "+" : ""}${realHoldingsSummary.totalPnl.toLocaleString("zh-CN", { maximumFractionDigits: 0 })} 元`, privacyMask)}</em>
                      {realHoldingsSummary.dayPricedCount === 0 && <> · 持仓 {realHoldingsSummary.count} 只</>}
                    </>
                  : `持仓 ${maskSensitiveText(String(realHoldingsSummary.count), privacyMask)} 只 · 点击管理成本与止损`}
              </small>
            </button>
          ) : (
            <button
              type="button"
              className="cockpit-kpi is-interactive"
              onClick={() => onNavigate(favorites.length > 0 ? "favorites" : "holdings")}
              title={favorites.length > 0 ? "进入自选监控管理实时价格预警" : "进入持仓股录入实盘持仓"}
            >
              <span>自选与实时盯盘 <ArrowUpRight size={12} /></span>
              <strong>{maskSensitiveText(`${favorites.length} 只自选`, privacyMask)}</strong>
              <small>
                {enabledMonitorCount > 0
                  ? `盯盘中 ${enabledMonitorCount} 只 · 触发预警 ${stockMonitors.alerts.length} 条`
                  : favorites.length > 0
                    ? "点击为自选开启价格盯盘"
                    : "点击录入实盘持仓或添加自选"}
              </small>
            </button>
          )}
        </div>
      </section>

      <CockpitIndexBoardSection
        live={live}
        today={todayDate}
        trendByName={indexTrendByName}
        syncNonce={marketSyncNonce}
        onAskAi={canOpenAgent() ? handleAskAiMarket : undefined}
        onHasBoardChange={setHasIndexBoard}
      />

      <nav className="panel cockpit-focus-bar" aria-label="驾驶舱焦点与区块快跳">
        <div className="cockpit-focus-modes" role="group" aria-label="驾驶舱视图聚焦">
          {([
            ["all", "全部视图"],
            ["mine", "专注我的股"],
            ["market", "全市场盘面"]
          ] as const).map(([focusId, label]) => (
            <button
              key={focusId}
              type="button"
              aria-pressed={deskFocus === focusId}
              className={`table-action${deskFocus === focusId ? " active" : ""}`}
              onClick={() => setDeskFocus(focusId)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="cockpit-focus-jumps" role="group" aria-label="快速跳到驾驶舱分区">
          <span className="cockpit-focus-jumps-label">直达</span>
          <button type="button" className="link-btn" onClick={() => jumpToCockpitSection("cockpit-sec-personal", "mine")}>我的盯盘台</button>
          <button type="button" className="link-btn" onClick={() => jumpToCockpitSection("cockpit-sec-boards", "market")}>板块/排行</button>
          <button type="button" className="link-btn" onClick={() => jumpToCockpitSection("cockpit-sec-fundflow", "market")}>资金流向</button>
          <button type="button" className="link-btn" onClick={() => jumpToCockpitSection("cockpit-sec-pulse", "market")}>今日大盘</button>
          <button type="button" className="link-btn" onClick={() => jumpToCockpitSection("cockpit-sec-anomaly", "market")}>异动雷达</button>
          <button type="button" className="link-btn" onClick={() => jumpToCockpitSection("cockpit-sec-heat", "market")}>温度/热榜</button>
        </div>
      </nav>

      {deskFocus !== "market" && showPersonalDeskFirst && (
        <div id="cockpit-sec-personal" className="cockpit-personal-anchor">
          {personalDeskSection}
        </div>
      )}

      {deskFocus !== "mine" && (
        <>
          <div id="cockpit-sec-boards" className="cockpit-market-split">
            <HotSectorBoardCard
              live={live}
              syncNonce={marketSyncNonce}
              onOpenStock={handleStableOpenStock}
              onNavigate={handleStableNavigate}
            />
            <StockLeaderboardCard
              live={live}
              syncNonce={marketSyncNonce}
              holdingCodes={holdingCodeSet}
              onOpenStock={handleStableOpenStock}
              onAddToPlan={handleAddToPlan}
              onNavigate={handleStableNavigate}
            />
          </div>

          <div id="cockpit-sec-fundflow" className="cockpit-section-anchor">
            <MarketFundFlowCard
              live={live}
              syncNonce={marketSyncNonce}
              holdingCodes={holdingCodeSet}
              onOpenStock={handleStableOpenStock}
              onAddToPlan={handleAddToPlan}
              onNavigate={handleStableNavigate}
            />
          </div>

          <section id="cockpit-sec-pulse" className={`panel cockpit-pulse${hasIndexBoard ? " is-compact" : ""}`} aria-label="今日大盘">
            <MarketPulseCard
              showIndices={!hasIndexBoard}
              compact={hasIndexBoard}
              pulse={marketPulse}
              state={pulseState}
              onRetry={handlePulseRetry}
              onOpenReview={handleOpenReview}
              onAskAi={canOpenAgent() ? handleAskAiMarket : undefined}
            />
          </section>

          {limitUpRibbon && (
            <section className="panel cockpit-limitup-ribbon" aria-label="实时涨停热度">
              <div className="cockpit-limitup-head">
                <span className="cockpit-limitup-title">
                  <Flame size={14} />
                  <b>实时涨停</b>
                  <em>{limitUpRibbon.total} 家</em>
                </span>
                <span className="cockpit-chip muted">最高 {limitUpRibbon.maxBoards} 连板</span>
              </div>
              <div className="cockpit-limitup-leaders">
                {limitUpRibbon.leaders.map(item => (
                  <button
                    key={item.code}
                    type="button"
                    className="cockpit-limitup-chip"
                    title={[item.code, item.firstSealTime ? `首封 ${item.firstSealTime}` : "", item.reason].filter(Boolean).join(" · ")}
                    onClick={() => onOpenStock({ code: item.code, name: item.name, secid: item.secid, assetType: inferAssetType(item.code) }, "返回今日驾驶舱", limitUpRibbonQueue)}
                  >
                    <b>{item.name}</b>
                    <small>{item.boards > 1 ? `${item.boards}板` : item.firstSealTime ? item.firstSealTime.slice(0, 5) : "首板"}</small>
                  </button>
                ))}
              </div>
              <button type="button" className="link-btn cockpit-limitup-more" onClick={() => onNavigate("dashboard")}>
                全部涨停 <ArrowUpRight size={13} />
              </button>
            </section>
          )}

          <div id="cockpit-sec-anomaly" className="cockpit-section-anchor">
            <MarketAnomalyRadar
              live={live}
              holdingCodes={holdingCodeSet}
              favoriteCodes={favoriteCodeSet}
              planCodes={planCodeSet}
              onOpenStock={handleStableOpenStock}
              onAddToPlan={handleAddToPlan}
            />
          </div>

          <div id="cockpit-sec-heat" className="cockpit-heat-grid">
            <MarketBreadthCard live={live} />
            <HotStocksCard
              live={live}
              holdingCodes={holdingCodeSet}
              onOpenStock={handleStableOpenStock}
              onAddToPlan={handleAddToPlan}
            />
          </div>
        </>
      )}

      {deskFocus !== "market" && !showPersonalDeskFirst && (
        <div id="cockpit-sec-personal" className="cockpit-personal-anchor">
          {personalDeskSection}
        </div>
      )}
      <QuickPlanModal
        target={adjustTarget}
        onClose={() => setAdjustTarget(null)}
        onSaved={res => { if (typeof window !== "undefined") setPlans(readTrendPlans(window.localStorage).plans); onShowToast?.(res.message); }}
        onError={msg => onShowToast?.(msg)}
      />
    </div>
  );
}

function ZapIcon() {
  return <Layers3 size={16} />;
}
