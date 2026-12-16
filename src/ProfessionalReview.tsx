import "./styles/modules/review.css";
import "./styles/modules/terminal-research.css";
import "./styles/modules/analysis-workspace.css";
import "./styles/routes/review-theme.css";
import "./styles/routes/ai-review-shared.css";
import { Archive, BarChart3, Target } from "lucide-react";
import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import QuickPlanModal, { type QuickPlanTarget } from "./components/QuickPlanModal";
import StockMonitorEditor from "./components/StockMonitorEditor";
import { shanghaiDateTag, shanghaiDateTagFrom } from "./dateUtils";
import { isConvertibleBondCode, priceDecimalsOf } from "./domain/etfTradingRule";
import { canOpenAgent, openAgentFor, openAgentPage } from "./features/ai-agent/agentModel";
import { AiStockReviewPanel } from "./features/ai-picks/AiStockReviewPanel";
import { AiMarketReviewPanel } from "./features/ai-review/AiMarketReviewPanel";
import { ArchiveView } from "./features/review/ArchiveView";
import { MarketReview } from "./features/review/MarketReviewPanel";
import {
  buildMarketReviewArchiveRecord,
  downloadReviewJson,
  hydrateReviewArchive,
  PREVIEW_REVIEW_ARCHIVE_STORAGE_KEY,
  readArchive,
  restoreArchivedAiMarketReview,
  REVIEW_ARCHIVE_STORAGE_KEY,
  writeArchive
} from "./features/review/reviewArchiveStore";
import { isPreviewReviewSnapshot } from "./features/review/reviewFormatters";
import {
  DecisionReview,
  renderReviewToast,
  renderReviewToolbarHeading,
  renderStockClosedLoopBar,
  ReviewError,
  ReviewJournal,
  ReviewLoading,
  StockReviewHero,
  StockReviewPlanCompare,
  StockReviewSearchToolbar
} from "./features/review/ReviewPrimitives";
import type {
  MarketReviewSnapshot,
  ProfessionalReviewProps,
  ReviewHistoryBar,
  ReviewHoldingRef,
  ReviewRecord,
  ReviewSecurityRef,
  ReviewTab,
  StockReviewProps,
  StockReviewSnapshot
} from "./features/review/reviewTypes";
import { StockReviewLegacyDetails } from "./features/review/StockReviewLegacyDetails";
import {
  buildStockQuickPlanModalTarget,
  buildStockReviewQuickTargets,
  FACTOR_GROUPS,
  normalizeReviewAnalyzeTarget,
  persistLocalStockMonitor,
  resolveReviewStockTarget,
  resolveStockReviewPlanRows,
  restoreStockReviewSnapshot,
  saveFallbackStockQuickPlan,
  stockReviewContext,
  stockReviewFromPayload
} from "./features/review/stockReviewModel";
import { nullableNumber } from "./numericValue";
import { buildStockReviewDecision, legacyReviewDecision } from "./reviewDecision";
import { isPreviewStockApi } from "./runtimeBridge";
import { normalizeStockMonitorConfig, type StockMonitorConfig } from "./stockMonitorRules";
import { TREND_PLAN_STORAGE_KEY } from "./trendWorkspace";
import { userErrorText } from "./userErrorText";
import {
  loadMonitors,
  STOCK_MONITOR_STORAGE_KEY,
  STOCK_MONITORS_UPDATED_EVENT
} from "./useStockMonitors";

export type * from "./features/review/reviewTypes";
export {
  ArchiveView,
  buildStockReviewDecision,
  DecisionReview,
  FACTOR_GROUPS,
  resolveStockReviewPlanRows,
  restoreStockReviewSnapshot,
  ReviewJournal,
  stockReviewContext,
  stockReviewFromPayload
};

function api(): Window["stockApi"] | undefined {
  return typeof window === "undefined" ? undefined : window.stockApi;
}

export function ProfessionalReview({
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
  const archiveKey = previewMode ? PREVIEW_REVIEW_ARCHIVE_STORAGE_KEY : REVIEW_ARCHIVE_STORAGE_KEY;
  const [archive, setArchive] = useState<ReviewRecord[]>(() => readArchive(previewMode));
  const [planVersion, setPlanVersion] = useState(0);
  const [toast, setToast] = useState("");
  const [standaloneHoldings, setStandaloneHoldings] = useState<ReviewHoldingRef[]>([]);
  const effectiveHoldings = holdings ?? standaloneHoldings;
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
    let alive = true;
    void hydrateReviewArchive(previewMode).then((hydrated) => {
      if (!alive || !hydrated) return;
      const { next, fallbackHydrated } = hydrated;
      setArchive((prev) => (next.length > 0 ? next : prev.length === 0 ? fallbackHydrated : prev));
    });
    return () => {
      alive = false;
    };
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
        setArchive(readArchive(previewMode));
      }
      if (dirtySyncRef.current.plans) {
        dirtySyncRef.current.plans = false;
        setPlanVersion((v) => v + 1);
      }
    }
  }, [active, previewMode]);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === REVIEW_ARCHIVE_STORAGE_KEY || event.key === archiveKey || event.key === null) {
        if (activeRef.current) {
          setArchive(readArchive(previewMode));
        } else {
          dirtySyncRef.current.archive = true;
        }
      }
      if (event.key === TREND_PLAN_STORAGE_KEY || event.key === null) {
        if (activeRef.current) {
          setPlanVersion((v) => v + 1);
        } else {
          dirtySyncRef.current.plans = true;
        }
      }
    };
    const syncPlans = () => {
      if (activeRef.current) {
        setPlanVersion((v) => v + 1);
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
    const ok = await writeArchive(record, {
      previewMode,
      onCommitted: (next) => setArchive(next)
    });
    if (!ok) notify("复盘档案保存失败，原档案未被覆盖");
    return ok;
  };

  const handleAddQuickPlan = (sec: { code: string; name: string; secid: string }, latestPrice?: number | null) => {
    if (onAddQuickPlan) {
      onAddQuickPlan(sec, latestPrice);
      setPlanVersion((v) => v + 1);
      notify(`${sec.name} 已加入今日驾驶舱`);
      return;
    }
    const res = saveFallbackStockQuickPlan(stock, sec, latestPrice);
    if (res.ok) setPlanVersion((v) => v + 1);
    notify(res.message);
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
      .then((rows) => {
        if (alive && Array.isArray(rows)) setStandaloneHoldings(rows);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [holdings]);

  useEffect(() => {
    void loadMarket(false);
    return () => {
      marketRequestId.current += 1;
      stockRequestId.current += 1;
      intentId.current += 1;
      window.clearTimeout(toastTimer.current);
    };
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
      const payload = bridge ? await bridge.analyze(normalizeReviewAnalyzeTarget(security)) : null;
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
    const record = buildMarketReviewArchiveRecord(market, resolvedNote, aiMarket, previewMode);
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
      if (!viewingArchivedMarket) liveMarketNoteRef.current = marketNote;
      setViewingArchivedMarket(true);
      setArchivedAiMarket(restoreArchivedAiMarketReview(record));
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
    const resolved = await resolveReviewStockTarget(target, market?.leaders, effectiveHoldings, api()?.search?.bind(api()));
    if ("matched" in resolved) {
      void loadStock(resolved.matched);
      return;
    }
    changeQuery(resolved.fallbackQuery);
    changeTab("stock");
  };

  return (
    <div className="professional-review">
      <div className="review-workspace-toolbar">
        {renderReviewToolbarHeading({
          dateText: market?.date || shanghaiDateTag(),
          canOpenWindow: Boolean(openReviewWindow),
          recalculateDisabled: tab === "archive" || (tab === "stock" ? stockLoading || !stock?.security : marketLoading),
          spinning: Boolean(tab === "stock" ? stockLoading : marketLoading),
          onOpenWindow: () => {
            if (!openReviewWindow) return;
            void openReviewWindow().catch((error: unknown) => notify(userErrorText(error, "独立复盘窗口打开失败")));
          },
          onRecalculate: () => (tab === "stock" && stock?.security ? void loadStock(stock.security) : void loadMarket(true))
        })}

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
          onOpenStockReview={(target) => void resolveAndLoadStock(target)}
          onPlanSaved={(msg) => {
            setPlanVersion((v) => v + 1);
            notify(msg);
          }}
        />
      )}

      {tab === "stock" && stock?.security?.code && !stock.analysis?.isSearchOnlyAsset && (!stock.security.assetType || stock.security.assetType === "stock") && (
        <AiStockReviewPanel
          security={{ code: stock.security.code, name: stock.quote?.name || stock.security.name || stock.security.code }}
          context={stockReviewContext(stock)}
        />
      )}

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
          onPlanSaved={(msg: string) => {
            setPlanVersion((v) => v + 1);
            notify(msg);
          }}
          onNotify={notify}
          planVersion={planVersion}
          onOpenBacktest={onOpenBacktest}
          onAskAgent={
            canOpenAgent()
              ? (sec: { code: string; name: string; assetType?: Security["assetType"] | undefined }, costPrice?: number | null) =>
                  openAgentFor(sec, sec.assetType === "etf" ? "etf_buy" : "plan", costPrice && costPrice > 0 ? { costPrice } : undefined)
              : undefined
          }
          holdings={effectiveHoldings}
          marketLeaders={market?.leaders}
        />
      )}

      {tab === "archive" && (
        <ArchiveView
          records={archive}
          preview={previewMode}
          onOpen={openArchiveRecord}
          onExport={() => downloadReviewJson(archive, `A股雷达-${previewMode ? "预览" : "专业"}复盘-${shanghaiDateTag()}.json`)}
        />
      )}

      {renderReviewToast(toast)}
    </div>
  );
}

export default ProfessionalReview;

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
  const stockCode = String(data?.security?.code || "");
  const stockName = String(data?.quote?.name || data?.security?.name || stockCode);
  const stockSecid = String(data?.security?.secid || "");
  const stockSecurity = stockCode
    ? { code: stockCode, name: stockName, secid: stockSecid, ...(data?.security?.assetType ? { assetType: data.security.assetType } : {}) }
    : null;
  const planRows = useMemo(() => (data ? resolveStockReviewPlanRows(data) : []), [data, planVersion]);
  const matchedHolding =
    data && Array.isArray(holdings)
      ? holdings.find((item) => item?.code === stockCode && Number(item?.shares) > 0) || null
      : null;
  const latestPrice = Number(data?.quote?.latest ?? data?.analysis?.quote?.latest);
  const holdingCost = Number(matchedHolding?.costPrice);
  const holdingPnlPct =
    Number.isFinite(latestPrice) && latestPrice > 0 && Number.isFinite(holdingCost) && holdingCost > 0
      ? ((latestPrice - holdingCost) / holdingCost) * 100
      : null;
  const canQuickPlan = Boolean(/^\d{6}$/.test(stockCode));
  const canCustomMonitor = /^\d{6}$/.test(stockCode);
  const canAskAgent = Boolean(
    /^\d{6}$/.test(stockCode) &&
      (!data?.security?.assetType || data.security.assetType === "stock" || data.security.assetType === "etf") &&
      !isConvertibleBondCode(stockCode)
  );
  const priceDigits = priceDecimalsOf(stockCode);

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
      try {
        setMonitorConfigs(loadMonitors().configs);
      } catch {
        /* ignore */
      }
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
  const [quickPlanTarget, setQuickPlanTarget] = useState<QuickPlanTarget | null>(null);

  useEffect(() => {
    setEditingMonitor(false);
    setQuickPlanTarget(null);
  }, [stockCode]);

  const openQuickPlanDialog = () => {
    if (!stockSecurity) return;
    if (onAddQuickPlan) {
      const refPrice =
        Number.isFinite(latestPrice) && latestPrice > 0
          ? latestPrice
          : nullableNumber(data?.plan?.trigger ?? data?.quote?.preClose);
      onAddQuickPlan(stockSecurity, refPrice);
      return;
    }
    setQuickPlanTarget(buildStockQuickPlanModalTarget(data, stockSecurity, latestPrice));
  };

  const quickTargets = useMemo(
    () => buildStockReviewQuickTargets(holdings, marketLeaders),
    [holdings, marketLeaders, planVersion]
  );

  return (
    <div className="review-content">
      <StockReviewSearchToolbar
        hasData={Boolean(data)}
        query={query}
        suggestions={suggestions}
        searching={searching}
        quickTargets={quickTargets}
        stockCode={stockCode}
        onBack={onBack}
        onQuery={onQuery}
        onSubmit={onSubmit}
        onSelect={onSelect}
      />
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
          <StockReviewHero data={data} priceDigits={priceDigits} />

          {renderStockClosedLoopBar({
            stockSecurity,
            stockCode,
            stockName,
            assetType: data.security?.assetType,
            planRows,
            monitorConfigs,
            canQuickPlan,
            canCustomMonitor,
            canAskAgent,
            holdingCost,
            onOpenStock,
            onOpenQuickPlan: openQuickPlanDialog,
            onToggleMonitor: () => {
              try {
                if (typeof window !== "undefined") setMonitorConfigs(loadMonitors().configs);
              } catch {
                /* ignore */
              }
              setEditingMonitor((value) => !value);
            },
            onAddToT,
            onOpenBacktest,
            onAskAgent
          })}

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
                  setMonitorConfigs((prev) => ({ ...prev, [stockCode]: normalized }));
                  setEditingMonitor(false);
                  onNotify?.(`已保存 ${stockName} 自定义盯盘规则`);
                  return true;
                }
                const { ok, configs } = persistLocalStockMonitor(stockCode, normalized);
                if (ok) {
                  setMonitorConfigs(configs);
                  setEditingMonitor(false);
                  onNotify?.(`已保存 ${stockName} 自定义盯盘规则`);
                }
                return ok;
              }}
            />
          )}

          <QuickPlanModal
            target={quickPlanTarget}
            onClose={() => setQuickPlanTarget(null)}
            onSaved={(res) => onPlanSaved?.(res.message)}
            onError={(msg) => onNotify?.(msg)}
          />

          <StockReviewPlanCompare
            planRows={planRows}
            matchedHolding={matchedHolding}
            holdingCost={holdingCost}
            holdingPnlPct={holdingPnlPct}
            priceDigits={priceDigits}
          />

          <DecisionReview
            decision={data.decision || legacyReviewDecision("个股", data.updatedAt?.slice(0, 10))}
            journal={
              <ReviewJournal
                title="填写个股条件复盘"
                note={note}
                resetKey={journalTarget || `stock:${stockCode}:${data.updatedAt || ""}`}
                onNote={onNote}
                onSave={onSave}
                placeholder="写下已确认结构、缺失资料、反证和次日需满足的条件。"
              />
            }
          />
          <StockReviewLegacyDetails data={data} />
        </>
      )}
    </div>
  );
}
