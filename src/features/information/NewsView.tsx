import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Activity, CircleAlert, ExternalLink, FileText, Filter, Gauge, MessagesSquare, Newspaper, Pin, RefreshCw, Search, ShieldAlert, ShieldCheck, Sparkles, Wifi, Zap } from "lucide-react";
import { PageHeading, PanelTitle, LoadingState } from "../../components/terminal/TerminalPrimitives";
import { whenVisible } from "../../visiblePolling";
import { formatShanghaiTime, formatShanghaiDateTime, newsTimeText } from "../../dateUtils";
import { informationTabs, type InformationTab } from "./informationModel";
import type { AnalysisPayload } from "../market/analysisTypes";
import { CockpitAddTrigger, useCockpitAdd } from "../../components/CockpitAddButton";
import { canOpenAgent, openAgentFor, openAgentForMarket, openAgentForSector } from "../ai-agent/agentModel";
import { userErrorText } from "../../userErrorText";
import { normalizeSafeExternalHttpsUrl } from "../../domain/externalUrl";
import { nullableNumber } from "../../numericValue";

const EMPTY_FAVORITES: Array<string | { code?: string; name?: string; industry?: string }> = [];
type NewsQuoteMap = Record<string, { code?: string; name?: string | undefined; changePct?: number; price?: number | undefined }>;
const EMPTY_LIVE_QUOTES: NewsQuoteMap = {};

type NewsSourceStatus = {
  id: string;
  name?: string;
  level?: string;
  ok?: boolean | null;
  disabled?: boolean;
  stale?: boolean;
  fetchedAt?: string;
  message?: string;
  pollSeconds?: number;
};

type NewsFeedItem = {
  id: string;
  type?: string;
  title?: string;
  summary?: string;
  source?: string;
  sourceLevel?: string;
  eventType?: string;
  direction?: string;
  importanceScore?: number;
  credibilityScore?: number;
  freshnessScore?: number;
  impactHorizon?: string;
  riskSeverity?: number;
  status?: string;
  ageMinutes?: number;
  publishedAt?: string;
  firstSeenAt?: string;
  duplicateCount?: number;
  portfolioImpact?: string;
  marketConfirmed?: boolean;
  marketConfirmation?: string;
  sourceUrl?: string;
  reasons?: string[];
  codes?: unknown[];
  relatedSectors?: string[];
  relatedStocks?: Security[];
};

type NewsFeedState = {
  items?: NewsFeedItem[];
  sourceStatus?: NewsSourceStatus[];
  mode?: string;
  updatedAt?: string;
  collectionPolicy?: string;
  refreshAfterSeconds?: number;
  [key: string]: unknown;
};

const rememberedNewsFilters = {
  scope: "all",
  query: "",
  direction: "all",
  onlyFavorites: false
};

export function NewsView({
  payload,
  watchlist,
  holdings,
  favorites = EMPTY_FAVORITES,
  limitUps,
  liveQuotes = EMPTY_LIVE_QUOTES,
  settings,
  contentType = "all",
  onContentTypeChange,
  onOpenStock
}: {
  payload: AnalysisPayload | null;
  watchlist: WatchItem[];
  holdings: HoldingItem[];
  favorites?: Array<string | { code?: string; name?: string; industry?: string }>;
  limitUps: Array<Record<string, unknown>>;
  liveQuotes?: NewsQuoteMap;
  settings: Settings;
  contentType?: InformationTab;
  onContentTypeChange: (type: InformationTab) => void;
  onOpenStock: (stock: Security) => void;
}) {
  // 整页共用一份驾驶舱状态和一个弹窗，每行只放轻量按钮（资讯列表未虚拟化，最多 8 只/条）。
  const cockpit = useCockpitAdd();
  const announcementOnly = contentType === "announcement";
  const scopes = [
    { id: "all", label: "全市场" },
    { id: "limitUp", label: "涨停池", count: limitUps.length },
    { id: "watchlist", label: "观察池", count: watchlist.length },
    { id: "holdings", label: "持仓股", count: holdings.length },
    { id: "stock", label: "当前个股", disabled: !payload },
    { id: "sector", label: "当前板块", disabled: !payload?.sector }
  ];
  const [scope, setScopeState] = useState(() => {
    const remembered = rememberedNewsFilters.scope;
    if (remembered === "stock" && !payload) return "all";
    if (remembered === "sector" && !payload?.sector) return "all";
    return remembered;
  });
  const [onlyFavorites, setOnlyFavoritesState] = useState(() => rememberedNewsFilters.onlyFavorites);
  const [query, setQueryState] = useState(() => rememberedNewsFilters.query);
  const [direction, setDirectionState] = useState(() => rememberedNewsFilters.direction);
  const [highImpactOnly, setHighImpactOnly] = useState(false);
  const [importance, setImportance] = useState("all");
  const [eventType, setEventType] = useState("all");
  const setScope = (value: string) => { rememberedNewsFilters.scope = value; rememberedNewsFilters.onlyFavorites = false; setOnlyFavoritesState(false); setScopeState(value); };
  useEffect(() => {
    if ((scope === "stock" && !payload) || (scope === "sector" && !payload?.sector)) {
      rememberedNewsFilters.scope = "all";
      setScopeState("all");
    }
  }, [scope, payload]);
  const setOnlyFavorites = (next: boolean) => { rememberedNewsFilters.onlyFavorites = next; setOnlyFavoritesState(next); };
  const setQuery = (value: string) => { rememberedNewsFilters.query = value; setQueryState(value); };
  const setDirection = (value: string) => { rememberedNewsFilters.direction = value; setDirectionState(value); };
  const [feed, setFeed] = useState<NewsFeedState>({ items: [], sourceStatus: [] });
  const [loading, setLoading] = useState(true);
  const [hasLoadedFeed, setHasLoadedFeed] = useState(false);
  const [impactById, setImpactById] = useState<Record<string, { loading?: boolean; error?: string; data?: NewsAiImpact }>>({});
  const mountedRef = useRef(true);
  const impactInFlightRef = useRef(new Set<string>());
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const analyzeImpact = useCallback(async (item: NewsFeedItem) => {
    const id = String(item?.id || "");
    if (!id || impactInFlightRef.current.has(id)) return;
    if (impactById[id]?.data) {
      setImpactById(prev => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      return;
    }
    const runner = window.stockApi?.analyzeNewsImpact;
    if (!runner) {
      setImpactById(prev => ({ ...prev, [id]: { error: "需在桌面版配置 AI 模型后使用公告/供应链影响拆解。" } }));
      return;
    }
    impactInFlightRef.current.add(id);
    setImpactById(prev => ({ ...prev, [id]: { loading: true } }));
    try {
      const data = await runner({ item, holdings, watchlist, favorites });
      if (mountedRef.current) {
        setImpactById(prev => ({ ...prev, [id]: { data } }));
      }
    } catch (reason) {
      if (mountedRef.current) {
        setImpactById(prev => ({
          ...prev,
          [id]: { error: userErrorText(reason, "AI 影响拆解失败") }
        }));
      }
    } finally {
      impactInFlightRef.current.delete(id);
    }
  }, [favorites, holdings, impactById, watchlist]);
  const openNewsSource = useCallback((rawUrl: string | undefined) => {
    const safeUrl = normalizeSafeExternalHttpsUrl(rawUrl);
    if (!safeUrl) {
      if (mountedRef.current) setError("仅允许打开不含账号凭据的 HTTPS 原文链接");
      return;
    }
    void Promise.resolve(window.stockApi?.openExternal?.(safeUrl)).catch(reason => {
      if (mountedRef.current) setError(userErrorText(reason, "打开原文链接失败"));
    });
  }, []);
  const [error, setError] = useState("");
  const [autoRefresh, setAutoRefresh] = useState(true);
  const feedRequestId = useRef(0);
  const [refreshCycle, setRefreshCycle] = useState({ requestId: 0, failures: 0 });

  useEffect(() => () => {
    feedRequestId.current += 1;
  }, []);

  const activeScope = onlyFavorites ? "favorites" : scope;
  const liveQuotesRef = useRef(liveQuotes);
  liveQuotesRef.current = liveQuotes;
  const currentChangeRef = useRef(payload?.quote?.changePct);
  currentChangeRef.current = payload?.quote?.changePct;

  const collectionsRef = useRef({ limitUps, watchlist, holdings, favorites });
  collectionsRef.current = { limitUps, watchlist, holdings, favorites };

  const feedInput = useMemo(() => ({
    scope: activeScope,
    limit: 160,
    contentType,
    currentStock: payload?.security || null,
    currentSector: payload?.sector?.name || payload?.quote?.industry || ""
  }), [activeScope, contentType, payload?.security, payload?.sector?.name, payload?.quote?.industry]);

  const loadFeed = useCallback(async (force = false) => {
    const requestId = ++feedRequestId.current;
    let failed = false;
    setLoading(true);
    setError("");
    const currentChangePct = nullableNumber(currentChangeRef.current);
    const latestCollections = collectionsRef.current;
    const requestInput = {
      ...feedInput,
      limitUps: latestCollections.limitUps,
      watchlist: latestCollections.watchlist,
      holdings: latestCollections.holdings,
      favorites: latestCollections.favorites,
      liveQuotes: liveQuotesRef.current,
      currentStock: feedInput.currentStock
        ? { ...feedInput.currentStock, ...(currentChangePct !== null ? { changePct: currentChangePct } : {}) }
        : null
    };
    try {
      const next = force
        ? await window.stockApi.refreshNewsFeed(requestInput)
        : await window.stockApi.getNewsFeed(requestInput);
      if (requestId === feedRequestId.current) {
        setFeed(next as NewsFeedState);
        setHasLoadedFeed(true);
      }
    } catch (reason) {
      failed = true;
      if (requestId === feedRequestId.current) {
        setError(userErrorText(reason));
      }
    } finally {
      if (requestId === feedRequestId.current) {
        setLoading(false);
        setRefreshCycle(current => ({ requestId, failures: failed ? Math.min(5, current.failures + 1) : 0 }));
      }
    }
  }, [feedInput]);

  useEffect(() => {
    setError("");
    void loadFeed(false);
    return () => { feedRequestId.current += 1; };
  }, [loadFeed]);

  useEffect(() => {
    if (!autoRefresh || loading) return;
    const baseSeconds = Math.max(
      5,
      Number(feed.refreshAfterSeconds || settings.newsRefreshSeconds || 6)
    );
    const retrySeconds = refreshCycle.failures > 0
      ? Math.min(60, baseSeconds * 2 ** Math.max(0, refreshCycle.failures - 1))
      : baseSeconds;
    let timer: number | undefined;
    const refreshWhenVisible = whenVisible(() => void loadFeed(false));
    const schedule = () => {
      window.clearTimeout(timer);
      timer = undefined;
      if (document.hidden) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        refreshWhenVisible();
      }, retrySeconds * 1000);
    };
    const onVisibilityChange = () => {
      if (document.hidden) {
        window.clearTimeout(timer);
        timer = undefined;
      } else if (timer === undefined) {
        refreshWhenVisible();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    schedule();
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [autoRefresh, hasLoadedFeed, loading, refreshCycle, settings.newsRefreshSeconds, feed.refreshAfterSeconds, feed.updatedAt, loadFeed]);

  const visibleItems = useMemo(() => {
    const trimmedQuery = query.trim().toLowerCase();
    return (feed.items || []).filter((item) => {
      if (contentType !== "all" && item.type !== contentType) return false;
      if (direction !== "all" && item.direction !== direction) return false;
      if (!announcementOnly && highImpactOnly) {
        const isHighImpact = Number(item.importanceScore || 0) >= 75 || Number(item.riskSeverity || 0) >= 1 || item.direction === "negative";
        if (!isHighImpact) return false;
      }
      if (announcementOnly && eventType !== "all" && item.eventType !== eventType) return false;
      if (announcementOnly && importance !== "all") {
        const matchesImportance =
          (importance === "major" && Number(item.importanceScore || 0) >= 75) ||
          (importance === "risk" && (Number(item.riskSeverity || 0) >= 1 || item.direction === "negative")) ||
          (importance === "corrected" && item.status === "corrected");
        if (!matchesImportance) return false;
      }
      if (!trimmedQuery) return true;
      const text = [
        item.title,
        item.summary,
        item.source,
        item.eventType,
        ...(item.relatedSectors || []),
        ...(item.relatedStocks || []).flatMap((stock) => [stock.code, stock.name])
      ].join(" ").toLowerCase();
      return text.includes(trimmedQuery);
    });
  }, [feed.items, contentType, query, direction, highImpactOnly, announcementOnly, eventType, importance]);
  const sourceStatus = announcementOnly
    ? (feed.sourceStatus || []).filter((source) => ["announcement", "ths"].includes(source.id))
    : contentType === "flash"
      ? (feed.sourceStatus || []).filter((source) => !["announcement", "ths"].includes(source.id))
      : (feed.sourceStatus || []);
  const staleSources = sourceStatus.filter((source) => source.stale);
  const enabledSources = sourceStatus.filter((source) => !source.disabled && (source.ok === true || source.ok === false));
  const failedSources = enabledSources.filter((source) => source.ok === false);
  const sourceFailureNames = failedSources.map((source) => source.name).join("；");
  const hasRelevantItems = (feed.items || []).some((item) => contentType === "all" || item.type === contentType);
  const sourceLoadError = !hasRelevantItems && enabledSources.length > 0 && failedSources.length === enabledSources.length
    ? `当前${announcementOnly ? "公告" : "资讯"}来源加载失败：${sourceFailureNames}，请重试。`
    : "";
  const feedError = error || sourceLoadError;
  const countsAvailable = hasLoadedFeed && !sourceLoadError;
  const levelACount = visibleItems.filter((item) => item.sourceLevel === "A").length;
  const freshCount = visibleItems.filter((item) => (item.ageMinutes ?? Number.POSITIVE_INFINITY) <= 30).length;
  const riskCount = visibleItems.filter((item) => (item.riskSeverity ?? 0) >= 2).length;
  const personalMatches = useMemo(() => {
    const holdingMap = new Map<string, string>();
    for (const h of holdings || []) {
      if (h?.code) holdingMap.set(h.code, h.name || h.code);
    }
    const watchSet = new Set<string>([
      ...(watchlist || []).map(w => w.code),
      ...(favorites || []).map(f => (typeof f === "string" ? f : f?.code || "")).filter(Boolean)
    ]);
    const planSet = cockpit.plannedCodes;

    const hits: Array<{ item: NewsFeedItem; badges: string[]; stocks: Security[]; priority: number }> = [];
    for (const item of visibleItems) {
      const stocks: Security[] = Array.isArray(item.relatedStocks) ? item.relatedStocks : [];
      const codes = new Set<string>([
        ...(Array.isArray(item.codes) ? item.codes.map((c: unknown) => String(c)) : []),
        ...stocks.map(s => String(s?.code || "")).filter(Boolean)
      ]);
      const badges: string[] = [];
      let priority = 0;

      const hitHolding = item.portfolioImpact === "holding" || [...codes].some(c => holdingMap.has(c));
      if (hitHolding) { badges.push("持仓"); priority += 30; }
      const hitPlan = [...codes].some(c => planSet.has(c));
      if (hitPlan) { badges.push("观察计划"); priority += 20; }
      const hitWatch = item.portfolioImpact === "watchlist" || item.portfolioImpact === "favorite" || [...codes].some(c => watchSet.has(c));
      if (hitWatch) { badges.push("自选/观察"); priority += 10; }

      if (badges.length > 0) {
        if (Number(item.riskSeverity || 0) >= 2) priority += 8;
        if (Number(item.importanceScore || 0) >= 75) priority += 4;
        hits.push({ item, badges, stocks, priority });
      }
    }
    return hits.sort((a, b) => b.priority - a.priority).slice(0, 6);
  }, [visibleItems, holdings, watchlist, favorites, cockpit.plannedCodes]);
  const directionName: Record<string, string> = {
    positive: "正向",
    negative: "风险",
    mixed: "多空混合",
    neutral: "中性"
  };
  const ageText = (minutes: number) =>
    minutes < 1 ? "刚刚" :
      minutes < 60 ? `${minutes}分钟前` :
        minutes < 1440 ? `${Math.floor(minutes / 60)}小时前` : `${Math.floor(minutes / 1440)}天前`;
  const openNewsAgent = (item: NewsFeedItem) => {
    const firstStock = item.relatedStocks?.[0];
    const firstSector = item.relatedSectors?.[0];
    if (firstStock && /^\d{6}$/.test(String(firstStock.code || ""))) {
      openAgentFor(
        { code: firstStock.code, name: firstStock.name || firstStock.code, assetType: firstStock.assetType },
        "news",
        {
          origin: "news",
          newsTitle: String(item.title || "").slice(0, 80),
          ...(item.summary ? { newsSummary: String(item.summary).slice(0, 120) } : {}),
          ...(item.direction ? { newsDirection: item.direction } : {})
        }
      );
    } else if (firstSector) {
      openAgentForSector(firstSector, "sector_view");
    } else {
      openAgentForMarket("market");
    }
  };
  const renderImpactBox = (id: string) => {
    const impact = impactById[id];
    if (!impact) return null;
    const d = impact.data;
    return (
      <div className="news-ai-impact-box" role="region" aria-label="AI 影响拆解">
        {impact.loading && <p className="news-ai-muted">正在结合持仓、自选与当前板块强度拆解传导链…</p>}
        {impact.error && <p className="news-ai-error">{impact.error}</p>}
        {d && (
          <>
            <div className="news-ai-head">
              <strong>{d.headline}</strong>
              <span>影响 {d.impactLevel} · {d.direction}{d.model ? ` · ${d.model}` : ""}</span>
            </div>
            {(d.supplyChain.upstream.length > 0 || d.supplyChain.peers.length > 0 || d.supplyChain.downstream.length > 0) && (
              <div className="news-ai-chains">
                {d.supplyChain.upstream.length > 0 && <span><b>上游</b>：{d.supplyChain.upstream.join("、")}</span>}
                {d.supplyChain.peers.length > 0 && <span><b>同业</b>：{d.supplyChain.peers.join("、")}</span>}
                {d.supplyChain.downstream.length > 0 && <span><b>下游</b>：{d.supplyChain.downstream.join("、")}</span>}
              </div>
            )}
            {d.portfolioExposure.length > 0 && (
              <p className="news-ai-row"><b>持仓/自选传导</b>：{d.portfolioExposure.join("；")}</p>
            )}
            {d.actionWatch.length > 0 && (
              <p className="news-ai-row"><b>盘面验证锚点</b>：{d.actionWatch.join("；")}</p>
            )}
          </>
        )}
      </div>
    );
  };

  return (
    <div className="information-workspace">
      <PageHeading
        eyebrow="INFORMATION CENTER"
        title="资讯中心"
        description={announcementOnly
          ? "集中查看沪深北A股公司公告，按持仓、自选、事件类型、重要性与风险快速筛选。"
          : contentType === "flash"
            ? "查看 7×24 市场快讯，按股票、板块与关键词筛选；可信度、方向和影响强度分别呈现。"
            : "准实时聚合 7×24 快讯与公司公告；可信度、方向和影响强度分别计算。"}
        actions={
          <>
            <button className={`secondary-btn news-live-switch ${autoRefresh ? "active" : ""}`} onClick={() => setAutoRefresh((value) => !value)}>
              <span className="live-dot" />{autoRefresh ? "自动刷新中" : "自动刷新已停"}
            </button>
            <button className="primary-btn" onClick={() => loadFeed(true)}>
              <RefreshCw size={17} className={loading ? "spin" : ""} />立即刷新
            </button>
          </>
        }
      />

      <div className="news-scope-tabs information-type-tabs" role="tablist" aria-label="资讯类型">
        {informationTabs.map(tab => (
          <button key={tab.id} type="button" role="tab" aria-selected={contentType === tab.id}
            className={contentType === tab.id ? "active" : ""}
            onClick={() => {
              if (tab.id === contentType) return;
              feedRequestId.current += 1;
              setFeed({ items: [], sourceStatus: [] });
              setHasLoadedFeed(false);
              setError("");
              setLoading(true);
              onContentTypeChange(tab.id);
            }}>{tab.label}</button>
        ))}
      </div>


      <div className="information-layout"><aside className="information-filter-rail">      <div className="panel news-control-panel">
        <div className="news-scope-tabs">
          {scopes.map((item) => (
            <button
              key={item.id}
              disabled={item.disabled}
              className={!onlyFavorites && scope === item.id ? "active" : ""}
              aria-pressed={!onlyFavorites && scope === item.id}
              onClick={() => setScope(item.id)}
            >
              <span className="news-scope-label">{item.label}</span>{item.count !== undefined && <b className="news-scope-count">{item.count}</b>}
            </button>
          ))}
        </div>
        <div className="news-filters">
          <label><Search size={16} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={announcementOnly ? "搜索股票、公告标题、事件关键词" : "搜索股票、板块、事件关键词"} /></label>
          {favorites.length > 0 && <div>
            <button type="button" className={onlyFavorites ? "active" : ""} aria-pressed={onlyFavorites} onClick={() => setOnlyFavorites(!onlyFavorites)}>仅看自选监控 ({favorites.length})</button>
          </div>}
          <div><Filter size={15} />
            {[
              { id: "all", label: "全部方向" },
              { id: "positive", label: "正向" },
              { id: "negative", label: "风险" },
              { id: "mixed", label: "多空混合" },
              { id: "neutral", label: "中性" }
            ].map((item) => <button key={item.id} className={direction === item.id ? "active" : ""} onClick={() => setDirection(item.id)}>{item.label}</button>)}
          </div>
          {!announcementOnly && <div><Gauge size={15} />
            <button
              type="button"
              className={highImpactOnly ? "active" : ""}
              aria-pressed={highImpactOnly}
              onClick={() => setHighImpactOnly(prev => !prev)}
            >
              仅看重磅与风险
            </button>
          </div>}
          {announcementOnly && <div><Gauge size={15} />
            {[
              { id: "all", label: "全部重要性" },
              { id: "major", label: "重大" },
              { id: "risk", label: "风险" },
              { id: "corrected", label: "更正/修订" }
            ].map((item) => <button key={item.id} className={importance === item.id ? "active" : ""} onClick={() => setImportance(item.id)}>{item.label}</button>)}
          </div>}
          {announcementOnly && <div><FileText size={15} />
            {["all", "业绩", "股东行为", "并购重组", "监管风险", "经营订单", "公司公告"].map((item) => (
              <button key={item} className={eventType === item ? "active" : ""} onClick={() => setEventType(item)}>
                {item === "all" ? "全部类型" : item}
              </button>
            ))}
          </div>}
        </div>
      </div>


        <details className="information-disclosure"><summary>来源状态</summary>      <div
        className="news-mode-banner"
        data-announcement-module={announcementOnly ? true : undefined}
        data-content-type={contentType}
      >
        <Wifi size={17} />
        <b>{feed.mode || "准实时"}</b>
        <span>最后更新 {formatShanghaiTime(feed.updatedAt)}</span>
        <small>{announcementOnly ? "公司公告15秒复核；同花顺增强源30秒复核" : (feed.collectionPolicy || "快讯10秒轮询；公告低频复核")}。源平台发布时间延迟另计，“待行情确认”不会被伪装成已确认。</small>
      </div>

      <div className="news-source-strip">
        {sourceStatus.map((source) => (
          <div className={source.ok === false ? "failed" : source.ok === null ? "idle" : "online"} key={source.id}>
            <span /><b>{source.name}</b><em>{source.level}级</em><small>{source.message}{source.pollSeconds ? ` · ${source.pollSeconds}秒轮询` : ""}</small>
          </div>
        ))}
      </div>

</details>
        <details className="information-disclosure"><summary>{announcementOnly ? "公告判定规则" : "信息判定规则"}</summary>        <aside className="panel news-method-panel">
          <PanelTitle title={announcementOnly ? "公告判定规则" : "信息判定规则"} subtitle="不把“重要利空”误判为低价值" icon={Gauge} />
          {announcementOnly ? <>
            <div><b>官方原文优先</b><p>A级表示链接可核验至交易所或巨潮等官方披露平台；聚合页面明确标记为B级。</p></div>
            <div><b>公告分类</b><p>业绩、股东行为、并购重组、监管风险和经营订单按标题关键词分类。</p></div>
            <div><b>重大与风险分开</b><p>重要性衡量潜在影响，风险等级衡量负面强度；重大利空不会被隐藏。</p></div>
            <div><b>更正与修订</b><p>标题包含“更正”或“修订”的公告可单独筛选，避免沿用旧版本结论。</p></div>
            <div><b>行情确认</b><p>公告事实与市场反应分开呈现，初始保持“待行情确认”。</p></div>
          </> : <>
            <div><b>A级来源</b><p>公司公告和官方披露，用于确认事实。</p></div>
            <div><b>B级来源</b><p>7×24市场快讯，用于快速发现，仍需公告或行情验证。</p></div>
            <div><b>方向与重要性分开</b><p>重大利空会显示“高重要性、高风险”，不会因为方向为负而被隐藏。</p></div>
            <div><b>旧闻与重复</b><p>按原始发布时间判断新鲜度；标题相同且时间接近的转载会合并。</p></div>
            <div><b>市场确认</b><p>只有后续量价与板块扩散满足条件才会改为“已确认”，初始一律待确认。</p></div>
          </>}
        </aside></details>
      </aside><div className="information-feed">      <div className="news-overview-grid">
        <div className="panel">{announcementOnly ? <FileText size={19} /> : <Newspaper size={19} />}<span>当前范围</span><b>{countsAvailable ? visibleItems.length : "--"}</b><small>{announcementOnly ? "去重后的公司公告" : "去重后的资讯事件"}</small></div>
        <div className="panel"><ShieldCheck size={19} /><span>A级原始源</span><b>{countsAvailable ? levelACount : "--"}</b><small>官方披露或官方接口</small></div>
        <div className="panel"><Zap size={19} /><span>30分钟内</span><b>{countsAvailable ? freshCount : "--"}</b><small>按原始发布时间</small></div>
        <div className={`panel ${riskCount ? "risk" : ""}`}><ShieldAlert size={19} /><span>重要风险</span><b>{countsAvailable ? riskCount : "--"}</b><small>风险等级高</small></div>
      </div>

      {error && (feed.items?.length ?? 0) > 0 && <div className="warning-banner" role="alert"><CircleAlert size={17} />刷新失败，已保留上次成功加载的资讯{feed.updatedAt ? `（${formatShanghaiDateTime(feed.updatedAt)}）` : ""}：{error}</div>}
      {!error && staleSources.length > 0 && <div className="warning-banner" role="alert"><CircleAlert size={17} />部分来源更新失败，暂用缓存：{staleSources.map((source) => `${source.name}${source.fetchedAt ? `（${formatShanghaiDateTime(source.fetchedAt)}）` : ""}`).join("；")}。可立即刷新重试。</div>}
      {!feedError && failedSources.length > 0 && <div className="warning-banner" role="alert"><CircleAlert size={17} />资讯来源加载失败：{sourceFailureNames}。当前仅展示可用内容，可立即刷新重试。</div>}


        {personalMatches.length > 0 && (
          <section className="panel news-personal-pinned" aria-label="与我相关置顶">
            <header className="news-pinned-head">
              <div>
                <Pin size={15} />
                <b>与我相关 · 持仓 / 观察计划 / 自选命中</b>
              </div>
              <span className="news-pinned-count">优先置顶 {personalMatches.length} 条</span>
            </header>
            <div className="news-pinned-list">
              {personalMatches.map(({ item, badges, stocks }) => {
                const directionKey = item.direction || "neutral";
                return (
                <article
                  key={`pinned-${item.id}`}
                  className={`news-pinned-card ${directionKey} ${(item.riskSeverity ?? 0) >= 2 ? "major-risk" : ""}`}
                >
                  <div className="news-pinned-meta">
                    {badges.map(badge => (
                      <em key={badge} className={badge === "持仓" ? "direction negative" : "direction positive"}>{badge}</em>
                    ))}
                    <em className={`direction ${directionKey}`}>{directionName[directionKey] || directionKey}</em>
                    <time>{newsTimeText(item.publishedAt)}{typeof item.ageMinutes === "number" ? ` · ${ageText(item.ageMinutes)}` : ""}</time>
                    <span>{item.source}</span>
                  </div>
                  <h4>{item.title}</h4>
                  {stocks.length > 0 && (
                    <div className="news-pinned-stocks">
                      {stocks.slice(0, 4).map(stock => (
                        <button
                          key={stock.code}
                          type="button"
                          className="table-action"
                          onClick={() => onOpenStock(stock)}
                        >
                          {stock.name} {stock.code}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="news-pinned-actions">
                    <button type="button" className="news-ai-btn" disabled={Boolean(impactById[item.id]?.loading)} onClick={() => void analyzeImpact(item)}>
                      <Sparkles size={12} />
                      {impactById[item.id]?.loading ? "拆解中…" : impactById[item.id]?.data ? "收起拆解" : "AI 拆解"}
                    </button>
                    {canOpenAgent() && (
                      <button
                        type="button"
                        className="news-ai-btn"
                        title="带此条快讯/公告上下文进入 AI 问股深入追问"
                        onClick={() => openNewsAgent(item)}
                      >
                        <MessagesSquare size={12} />问AI
                      </button>
                    )}
                    <button
                      type="button"
                      className="news-ai-btn"
                      disabled={!item.sourceUrl?.trim()}
                      title={normalizeSafeExternalHttpsUrl(item.sourceUrl) ? "在浏览器中查看原文" : item.sourceUrl?.trim() ? "仅支持打开安全的 HTTPS 原文链接" : "暂无原文链接"}
                      onClick={() => openNewsSource(item.sourceUrl)}
                    >
                      查看原文 <ExternalLink size={12} />
                    </button>
                  </div>
                  {renderImpactBox(item.id)}
                </article>
                );
              })}
            </div>
          </section>
        )}

        <div className="panel realtime-news-list">
          <PanelTitle
            title={`${informationTabs.find(tab => tab.id === contentType)?.label} · ${onlyFavorites ? "自选监控" : scopes.find((item) => item.id === scope)?.label || "全市场"}`}
            subtitle={announcementOnly ? "按披露时间倒序；同一公告的聚合转载自动合并" : "按原始发布时间倒序；重复转载自动合并"}
            icon={announcementOnly ? FileText : Activity}
            badge={`${countsAvailable ? visibleItems.length : "--"} 条`}
          />
          {loading && !visibleItems.length ? <LoadingState /> : visibleItems.map((item) => {
            const severity = item.riskSeverity ?? 0;
            const duplicates = item.duplicateCount ?? 0;
            const directionKey = item.direction || "neutral";
            return (
            <article className={`realtime-news-card ${directionKey} ${severity >= 2 ? "major-risk" : ""}`} key={item.id}>
              <div className="news-card-rail">
                <span className={`source-level level-${item.sourceLevel}`}>{item.sourceLevel}</span>
                <i />
              </div>
              <div className="news-card-body">
                <div className="news-card-meta">
                  <time>{newsTimeText(item.publishedAt)}{typeof item.ageMinutes === "number" ? ` · ${ageText(item.ageMinutes)}` : ""}</time>
                  <span>{item.source}</span>
                  <em className={`direction ${directionKey}`}>{directionName[directionKey] || directionKey}</em>
                  <em>{item.eventType}</em>
                  {duplicates > 1 && <em>合并 {duplicates} 条</em>}
                  {item.portfolioImpact === "holding" && <em className="direction negative">持仓关联</em>}
                  {item.portfolioImpact === "watchlist" && <em className="direction positive">自选关注</em>}
                  {item.portfolioImpact === "favorite" && <em className="direction positive">自选监控</em>}
                  {item.portfolioImpact === "limitUp" && <em className="direction positive">涨停标的</em>}
                </div>
                <h3>{item.title}</h3>
                {item.summary && <p>{item.summary}</p>}
                <div className="news-score-row">
                  <span>可信度 <b>{item.credibilityScore}</b></span>
                  <span>重要性 <b>{item.importanceScore}</b></span>
                  <span>新鲜度 <b>{item.freshnessScore}</b></span>
                  <span>影响周期 <b>{item.impactHorizon}</b></span>
                  <span className={item.marketConfirmed ? "confirmed" : "pending"}>行情确认 <b>{item.marketConfirmation}</b></span>
                </div>
                <div className="news-relations">
                  {(item.relatedSectors || []).map((sector: string) => (
                    <button
                      type="button"
                      key={sector}
                      className={`news-sector-chip${query.trim() === sector ? " active" : ""}`}
                      title={`点击按板块「${sector}」过滤资讯`}
                      onClick={() => setQuery(query.trim() === sector ? "" : sector)}
                    >
                      板块 · {sector}
                    </button>
                  ))}
                  {(item.relatedStocks || []).slice(0, 8).map((stock) => (
                    <Fragment key={`${item.id}-${stock.code}`}>
                      <button onClick={() => onOpenStock(stock)}>
                        {stock.name || stock.code}<small>{stock.code}</small>
                      </button>
                      <CockpitAddTrigger security={stock} source="资讯" className="news-cockpit-add" planned={cockpit.plannedCodes.has(stock.code)} onOpen={cockpit.open} />
                    </Fragment>
                  ))}
                  {!item.relatedSectors?.length && !item.relatedStocks?.length && <small>尚未建立A股直接映射</small>}
                </div>
                <div className="news-card-footer">
                  <span>首次发现 {formatShanghaiTime(item.firstSeenAt)}</span>
                  <span>{item.reasons?.[0]}</span>
                  <div className="news-card-actions">
                    <button type="button" className="news-ai-btn" disabled={Boolean(impactById[item.id]?.loading)} onClick={() => void analyzeImpact(item)}>
                      <Sparkles size={13} />
                      {impactById[item.id]?.loading ? "拆解中…" : impactById[item.id]?.data ? "收起拆解" : "AI 拆解供应链与持仓"}
                    </button>
                    {canOpenAgent() && (
                      <button
                        type="button"
                        className="news-ai-btn"
                        title="带此条快讯/公告上下文进入 AI 问股深入追问"
                        onClick={() => openNewsAgent(item)}
                      >
                        <MessagesSquare size={13} />问AI
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={!item.sourceUrl?.trim()}
                      title={normalizeSafeExternalHttpsUrl(item.sourceUrl) ? "在浏览器中查看原文" : item.sourceUrl?.trim() ? "仅支持打开安全的 HTTPS 原文链接" : "暂无原文链接"}
                      onClick={() => openNewsSource(item.sourceUrl)}
                    >查看原文 <ExternalLink size={14} /></button>
                  </div>
                </div>
                {renderImpactBox(item.id)}
              </div>
            </article>
            );
          })}
          {!loading && !visibleItems.length && (feedError && (!feed.items?.length || sourceLoadError) ? (
            <div className="empty-state error" role="alert"><CircleAlert size={32} /><h3>{announcementOnly ? "公告" : "资讯"}加载失败</h3><p>{feedError}</p><button type="button" className="secondary-btn" onClick={() => void loadFeed(true)}>重新加载{announcementOnly ? "公告" : "资讯"}</button></div>
          ) : (
            <div className="empty-state">{announcementOnly ? <FileText size={32} /> : <Newspaper size={32} />}<h3>{feed.items?.length ? "当前筛选暂无匹配" : "当前范围暂无"}{announcementOnly ? "公告" : "资讯"}</h3><p>{feed.items?.length ? "可清除关键词或切换筛选条件。" : "当前范围暂未返回内容，可稍后刷新或切换到全市场。"}</p></div>
          ))}
        </div>


      </div></div>
      {cockpit.modal}
    </div>
  );
}
