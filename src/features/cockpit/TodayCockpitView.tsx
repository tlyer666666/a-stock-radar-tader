import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, BellRing, Flame, MessagesSquare, X } from "lucide-react";
import type { QuickPlanTarget } from "../../components/quickPlanModel";
import type { CopilotAlertItem, MarketSessionPhase } from "../../copilotBriefing";
import { shanghaiDateTag } from "../../dateUtils";
import { priceDecimalsOf } from "../../domain/etfTradingRule";
import { inferAssetType, inferSecid } from "../../domain/securityIdentifiers";
import { loadSafeLocalString, saveSafeLocalString } from "../../safeStorage";
import { archiveTrendPlan, PLAN_COCKPIT_TRADING_DAYS, readTrendPlans, type SavedTrendPlan } from "../../trendWorkspace";
import { startVisibleInterval } from "../../visiblePolling";
import type { WorkspaceView } from "../../workspaceView";
import { canOpenAgent, openAgentFor, openAgentForMarket, openAgentWithPrompt } from "../ai-agent/agentBridge";
import { buildStopLossMonitorConfig } from "../collections/holdingsLedger";
import DailyLossGuardBar from "../collections/DailyLossGuardBar";
import type { NotesApi } from "../notes/useNotes";
import type { usePaperTrading } from "../paper-simulation/usePaperTrading";
import { settleTrades, type TTrade } from "../t-assistant/tEngine";
import type { TAssistantApi } from "../t-assistant/useTAssistant";
import HotSectorBoardCard from "./HotSectorBoardCard";

const LazyQuickPlanModal = lazy(() => import("../../components/QuickPlanModal"));
import IndexBoard from "./IndexBoard";
import { MemoMarketAnomalyRadar as MarketAnomalyRadar } from "./MarketAnomalyRadar";
import MarketFundFlowCard from "./MarketFundFlowCard";
import { HotStocksCard, MarketBreadthCard } from "./MarketHeatCards";
import MarketPulseCard from "./MarketPulseCard";
import StockLeaderboardCard from "./StockLeaderboardCard";
import { renderCockpitAftercloseGrid } from "./cockpitAftercloseSection";
import { COCKPIT_MODE_META, renderCockpitHeroSection, renderCockpitOnboardingCard } from "./cockpitHeroSection";
import { renderCockpitIntradayGrid, renderCockpitNewsCard } from "./cockpitIntradaySection";
import {
  buildDailyReconciliationSummaryNote,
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
  type CockpitSessionMode,
  type MorningPriorityItem,
  type PlanReconciliationRow,
  type SentinelRoleFilter
} from "./cockpitModel";
import { renderCockpitPreopenGrid, renderCockpitPriorityStrip, type HoldingLiveRow } from "./cockpitPreopenSection";
import { applyIndexTick, inMarketStreamWindow, mergeIndexSnapshot, type IndexBoardSnapshot } from "./indexBoardModel";
import { useCockpitDataSync, type CockpitNewsEntry, type CockpitStockMonitorsProp } from "./useCockpitDataSync";

const ONBOARDING_DISMISSED_KEY = "a-stock-radar:onboarding-dismissed:v1";
const EMPTY_TRADES: Record<string, TTrade[]> = {};

export interface TodayCockpitProps {
  phase: MarketSessionPhase;
  holdings: HoldingItem[];
  favorites: WatchItem[];
  watchlist: WatchItem[];
  limitUps: Array<Record<string, unknown>>;
  notesApi: NotesApi;
  tAssistant: TAssistantApi;
  stockMonitors: CockpitStockMonitorsProp;
  paperSummary?: ReturnType<typeof usePaperTrading>["paperSummary"] | undefined;
  copilotAlerts: CopilotAlertItem[];
  live: boolean;
  isDefaultView: boolean;
  privacyMask?: boolean;
  settings?: Settings | undefined;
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
  const [indexBoardData, setIndexBoardData] = useState<{ snapshot: IndexBoardSnapshot | null; tickAt: number }>({ snapshot: null, tickAt: 0 });
  const [indexBoardState, setIndexBoardState] = useState<"loading" | "ready" | "error">("loading");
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
        setIndexBoardData(prev => {
          const snapshot = mergeIndexSnapshot(prev.snapshot, next);
          return snapshot === prev.snapshot ? prev : { ...prev, snapshot };
        });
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
      setIndexBoardData(prev => {
        const snapshot = applyIndexTick(prev.snapshot, tick);
        return snapshot === prev.snapshot ? prev : { snapshot, tickAt: tickMs };
      });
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
        snapshot={indexBoardData.snapshot}
        state={indexBoardState}
        today={today}
        trendByName={trendByName}
        tickAt={live ? indexBoardData.tickAt : 0}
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
  settings,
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

  const [onboardingDismissed, setOnboardingDismissed] = useState<boolean>(
    () => loadSafeLocalString(ONBOARDING_DISMISSED_KEY) === "1"
  );
  const mode = manualMode || autoMode;

  const dismissOnboarding = () => {
    setOnboardingDismissed(true);
    saveSafeLocalString(ONBOARDING_DISMISSED_KEY, "1");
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

  const {
    setPlans,
    activePlans,
    planByCode,
    newsItems,
    refreshing,
    pulseLoading,
    lastRefreshedAt,
    marketPulse,
    pulseState,
    todayDate,
    indexTrendByName,
    mergedQuotes,
    mergedQuotesRef,
    realHoldingsSummary,
    limitUpRibbon,
    refreshCockpit,
    loadMarketPulse
  } = useCockpitDataSync({
    holdings,
    favorites,
    watchlist,
    limitUps,
    tAssistant,
    stockMonitors,
    live
  });

  const [hasIndexBoard, setHasIndexBoard] = useState(false);
  const [marketSyncNonce, setMarketSyncNonce] = useState(0);
  const [deskFocus, setDeskFocus] = useState<"all" | "mine" | "market">("all");
  const [sentinelRoleFilter, setSentinelRoleFilter] = useState<SentinelRoleFilter>("all");
  const [showAllSentinels, setShowAllSentinels] = useState(false);
  const [showAllPreopenHoldings, setShowAllPreopenHoldings] = useState(false);
  const [showAllPreopenAuction, setShowAllPreopenAuction] = useState(false);
  const [adjustTarget, setAdjustTarget] = useState<QuickPlanTarget | null>(null);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickAddQuery, setQuickAddQuery] = useState("");
  const [quickAddResults, setQuickAddResults] = useState<Security[]>([]);
  const [quickAddSearching, setQuickAddSearching] = useState(false);
  const quickAddSeqRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      quickAddSeqRef.current += 1;
    };
  }, []);
  const [reconcileSyncingCodes, setReconcileSyncingCodes] = useState<Set<string>>(() => new Set());
  const reconcileSyncingRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!quickAddOpen) {
      quickAddSeqRef.current += 1;
      return undefined;
    }
    const q = quickAddQuery.trim();
    if (!q) {
      quickAddSeqRef.current += 1;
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
    return () => {
      window.clearTimeout(timer);
      quickAddSeqRef.current += 1;
    };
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
    setDeskFocus(curr => (curr === "all" || curr === requiredView ? curr : "all"));
    if (typeof window !== "undefined") {
      window.requestAnimationFrame(() => {
        document.getElementById(sectionId)?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
  }, []);

  const liveAlerts = useMemo(() => copilotAlerts.filter(item => item.id !== "risk:paper"), [copilotAlerts]);
  const enabledMonitorCount = useMemo(
    () => Object.values(stockMonitors.configs || {}).filter(cfg => Boolean(cfg?.enabled)).length,
    [stockMonitors.configs]
  );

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

  const holdingsByCode = useMemo(() => new Map(holdings.map(h => [h.code, h])), [holdings]);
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

  const holdingLiveRows = useMemo<HoldingLiveRow[]>(() => {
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
        return { holding: h, latest: validLatest, changePct, pnlPct, hasMonitor, triggered };
      })
      .sort((a, b) => {
        const score = (r: { triggered: boolean; hasMonitor: boolean; pnlPct: number | null; changePct: number | null }) =>
          (r.triggered ? 100 : 0) + (!r.hasMonitor ? 20 : 0) + (r.pnlPct !== null && r.pnlPct <= -5 ? 30 : 0) + Math.abs(r.changePct ?? 0);
        return score(b) - score(a);
      });
  }, [mode, holdings, mergedQuotes, stockMonitors.configs, stockMonitors.runtimes, todayDate]);

  const planReconciliation = useMemo(() => reconcilePlansAfterClose(activePlans, mergedQuotes, todayDate), [activePlans, mergedQuotes, todayDate]);
  const planStatusByCode = useMemo(() => new Map(planReconciliation.map(row => [row.plan.candidate.security.code, row])), [planReconciliation]);
  const sentinelRoleCounts = useMemo(() => summarizeSentinelRoleCounts(sentinels, planStatusByCode), [sentinels, planStatusByCode]);
  const filteredSentinels = useMemo(() => filterSentinelRows(sentinels, sentinelRoleFilter, planStatusByCode), [sentinels, sentinelRoleFilter, planStatusByCode]);
  const visibleSentinels = showAllSentinels ? filteredSentinels : filteredSentinels.slice(0, 18);
  const visibleHoldingLiveRows = showAllPreopenHoldings ? holdingLiveRows : holdingLiveRows.slice(0, 6);

  const sentinelQueue = useMemo<Security[]>(() => filteredSentinels.map(row => ({ code: row.code, name: row.name, secid: row.secid, assetType: inferAssetType(row.code) })), [filteredSentinels]);
  const holdingLiveQueue = useMemo<Security[]>(() => holdingLiveRows.map(({ holding }) => ({ code: holding.code, name: holding.name, secid: holding.secid || inferSecid(holding.code), assetType: inferAssetType(holding.code) })), [holdingLiveRows]);
  const reconcileQueue = useMemo<Security[]>(() => planReconciliation.map(item => {
    const sec = item.plan.candidate.security;
    return { code: sec.code, name: sec.name, secid: sec.secid, assetType: sec.assetType || inferAssetType(sec.code) };
  }), [planReconciliation]);
  const limitUpRibbonQueue = useMemo<Security[]>(() => (limitUpRibbon ? limitUpRibbon.leaders.map(item => ({ code: item.code, name: item.name, secid: item.secid, assetType: inferAssetType(item.code) })) : []), [limitUpRibbon]);
  const tQueue = useMemo<Security[]>(() => tAssistant.store.items.map(item => ({ code: item.code, name: item.name, secid: item.secid || inferSecid(item.code), assetType: inferAssetType(item.code) })), [tAssistant.store.items]);

  const todayTradesByCode = tAssistant.store.trades[todayDate] || EMPTY_TRADES;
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

  const activeNotes = useMemo(() => notesApi.store.notes.filter(note => !note.done), [notesApi.store.notes]);
  const urgentNotes = useMemo(() => activeNotes.filter(note => Boolean(note.conditionHit || note.firedFor || note.remindAt || note.condition)).slice(0, 6), [activeNotes]);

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
  const preopenQueue = useMemo<Security[]>(() => preopenRows.map(row => ({ code: row.code, name: row.name, secid: row.secid, assetType: inferAssetType(row.code) })), [preopenRows]);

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
        if (mountedRef.current) {
          setReconcileSyncingCodes(prev => {
            const next = new Set(prev);
            next.delete(sec.code);
            return next;
          });
        }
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

  const askAiForNews = useCallback((item: CockpitNewsEntry) => {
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

  const meta = COCKPIT_MODE_META[mode];
  const phaseLabel = String(phase?.label || "").trim();
  const heroBadge = !phaseLabel
    ? meta.badge
    : phaseLabel === meta.badge || phaseLabel.includes(meta.badge)
      ? phaseLabel
      : `${phaseLabel} · ${meta.badge}`;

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
      {renderCockpitPriorityStrip({ morningPriorities, handlePriorityAction })}
      {mode === "preopen" && renderCockpitPreopenGrid({
        holdingLiveRows,
        visibleHoldingLiveRows,
        showAllPreopenHoldings,
        setShowAllPreopenHoldings,
        holdingLiveQueue,
        stockMonitors,
        enableBatchStopLoss,
        enableQuickStopLoss,
        askAiForStock,
        tAssistant,
        tQueue,
        urgentNotes,
        notesApi,
        privacyMask,
        preopenRows,
        visiblePreopenRows,
        showAllPreopenAuction,
        setShowAllPreopenAuction,
        preopenQueue,
        planChip,
        planActions,
        newsCard: renderCockpitNewsCard({ limit: 8, title: "持仓 · 自选 · 计划关联公告与实时快讯", newsItems, onNavigate, onOpenStock, askAiForNews }),
        onNavigate,
        onOpenStock
      })}
      {mode === "intraday" && renderCockpitIntradayGrid({
        sentinels,
        filteredSentinels,
        visibleSentinels,
        sentinelRoleFilter,
        setSentinelRoleFilter,
        sentinelRoleCounts,
        showAllSentinels,
        setShowAllSentinels,
        sentinelQueue,
        planByCode,
        holdingsByCode,
        stockMonitors,
        planStatusByCode,
        planChip,
        planStatusChip,
        planActions,
        enableQuickStopLoss,
        setAdjustTarget,
        askAiForStock,
        liveAlerts,
        newsCard: renderCockpitNewsCard({ limit: 5, title: "盘中关联公告与实时快讯", newsItems, onNavigate, onOpenStock, askAiForNews }),
        onOpenStock,
        onNavigate
      })}
      {mode === "afterclose" && renderCockpitAftercloseGrid({
        planReconciliation,
        reconcileQueue,
        reconcileSyncingCodes,
        recordReconciliationReview,
        saveDailyReconciliationSummary,
        planActions,
        notesApi,
        todayTradeSummary,
        holdings,
        realHoldingsSummary,
        enabledMonitorCount,
        privacyMask,
        liveAlerts,
        urgentNotes,
        onNavigate,
        onOpenStock
      })}
    </>
  );

  return (
    <div className="cockpit-view" data-cockpit-mode={mode}>
      {renderCockpitOnboardingCard({ showOnboarding, dismissOnboarding, onNavigate, openSettingsCategory })}
      {renderCockpitHeroSection({
        mode,
        heroBadge,
        focusText: meta.focus,
        setManualMode,
        quickAddOpen,
        setQuickAddOpen,
        quickAddQuery,
        setQuickAddQuery,
        quickAddSearching,
        quickAddCandidates,
        selectQuickAddSecurity,
        isDefaultView,
        onToggleDefaultView,
        refreshing,
        pulseLoading,
        lastRefreshedAt,
        onSyncAll: () => {
          void refreshCockpit(true, true);
          void loadMarketPulse(true);
          setMarketSyncNonce(n => n + 1);
        },
        liveAlerts,
        marketPulse,
        live,
        enabledMonitorCount,
        activePlans,
        planReconciliation,
        tAssistant,
        todayTradeSummary,
        todayDate,
        privacyMask,
        realHoldingsSummary,
        favorites,
        stockMonitors,
        onNavigate
      })}
      <DailyLossGuardBar limitYuan={settings?.realDailyLossLimitYuan} unrealizedDayPnl={realHoldingsSummary?.dayPricedCount ? realHoldingsSummary.dayPnl : null} masked={privacyMask} />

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
      {adjustTarget !== null && (
        <Suspense fallback={null}>
          <LazyQuickPlanModal
            target={adjustTarget}
            onClose={() => setAdjustTarget(null)}
            onSaved={res => { if (typeof window !== "undefined") setPlans(readTrendPlans(window.localStorage).plans); onShowToast?.(res.message); }}
            onError={msg => onShowToast?.(msg)}
          />
        </Suspense>
      )}
    </div>
  );
}
