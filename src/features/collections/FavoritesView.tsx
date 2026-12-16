import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bell,
  Check,
  ChevronRight,
  LoaderCircle,
  MessagesSquare,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Star,
  X
} from "lucide-react";
import { PageHeading } from "../../components/terminal/TerminalPrimitives";
import StockMonitorEditor from "../../components/StockMonitorEditor";
import { emitAppToast } from "../cockpit/cockpitAdd";
import { CockpitAddTrigger, useCockpitAdd } from "../../components/CockpitAddButton";
import { canOpenAgent, openAgentFor, openAgentWithPrompt } from "../ai-agent/agentModel";
import { useVirtualWindow } from "../../components/useVirtualWindow";
import type useStockMonitors from "../../useStockMonitors";
import { useSelectionQuotes } from "../strategy-selection/useSelectionQuotes";
import { fmt, fmtSignedPercent, toneClassOf } from "../../domain/formatters";
import { inferAssetType, inferSecid } from "../../domain/securityIdentifiers";
import { formatShanghaiDateTime, formatShanghaiTime, shanghaiDateTag } from "../../dateUtils";
import { isQuoteFromPriorSession } from "../cockpit/cockpitModel";
import { summarizeStockMonitor } from "../../stockMonitorRules";
import type { WorkspaceView } from "../../workspaceView";
import { MonitorSubTabs } from "./collectionShared";

export type FavoriteSort = "added" | "gain" | "loss";

/** 一键自选异动模板：盘中涨跌幅 ≥ +3% 或 ≤ -3% 时提醒（30 分钟冷却）。 */
export function buildQuickVolatilityMonitorConfig(thresholdPct = 3) {
  const safe = Math.max(1, Math.min(20, Math.abs(thresholdPct)));
  return {
    enabled: true,
    mode: "any" as const,
    cooldownMinutes: 30,
    conditions: [
      { id: `quick-up-${safe}`, field: "changePct" as const, operator: "gte" as const, value: safe },
      { id: `quick-down-${safe}`, field: "changePct" as const, operator: "lte" as const, value: -safe }
    ]
  };
}

/** 自选排序：涨幅 / 跌幅按当前涨跌幅排，没有行情的股票排在最后，同值保持添加顺序。 */
export function sortFavoriteItems<T extends { code: string }>(items: T[], sort: FavoriteSort, changeOf: (code: string) => number | null): T[] {
  if (sort === "added") return items;
  const direction = sort === "gain" ? -1 : 1;
  return items
    .map((item, index) => ({ item, index, change: changeOf(item.code) }))
    .sort((a, b) => {
      if (a.change === null && b.change === null) return a.index - b.index;
      if (a.change === null) return 1;
      if (b.change === null) return -1;
      return a.change === b.change ? a.index - b.index : (a.change - b.change) * direction;
    })
    .map(row => row.item);
}

export function FavoritesView({
  items,
  monitors,
  live,
  quoteRefreshSeconds = 15,
  onAddFavorite,
  onOpen,
  onRemove,
  onNavigate
}: {
  items: WatchItem[];
  monitors: ReturnType<typeof useStockMonitors>;
  live: boolean;
  quoteRefreshSeconds?: number | undefined;
  onAddFavorite?: ((security: Security) => void) | undefined;
  onOpen: (item: WatchItem) => void;
  onRemove: (item: WatchItem) => void;
  onNavigate?: ((view: WorkspaceView) => void) | undefined;
}) {
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [sort, setSort] = useState<FavoriteSort>("added");
  const [quickQuery, setQuickQuery] = useState("");
  const [quickResults, setQuickResults] = useState<Security[]>([]);
  const [quickResolvedQuery, setQuickResolvedQuery] = useState("");
  const [quickSearching, setQuickSearching] = useState(false);
  const [quickComposing, setQuickComposing] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const quickSeqRef = useRef(0);
  const quickAddRef = useRef<HTMLDivElement>(null);
  const cockpit = useCockpitAdd();
  const listScrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!quickOpen || typeof document === "undefined") return undefined;
    const onPointerDown = (event: PointerEvent) => {
      if (quickAddRef.current && !quickAddRef.current.contains(event.target as Node | null)) {
        setQuickOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [quickOpen]);
  useEffect(() => {
    if (!onAddFavorite || quickComposing || typeof window === "undefined" || typeof window.stockApi?.search !== "function") return;
    const keyword = quickQuery.trim();
    if (!keyword) {
      setQuickResults([]);
      setQuickResolvedQuery("");
      setQuickSearching(false);
      return;
    }
    const seq = ++quickSeqRef.current;
    setQuickSearching(true);
    const timer = window.setTimeout(() => {
      void window.stockApi.search(keyword)
        .then(rows => {
          if (seq !== quickSeqRef.current) return;
          setQuickResults(Array.isArray(rows) ? rows.slice(0, 6) : []);
          setQuickResolvedQuery(keyword);
          setQuickSearching(false);
        })
        .catch(() => {
          if (seq !== quickSeqRef.current) return;
          setQuickResults([]);
          setQuickResolvedQuery(keyword);
          setQuickSearching(false);
        });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [onAddFavorite, quickComposing, quickQuery]);
  const virtual = useVirtualWindow({
    itemCount: items.length,
    rowHeight: 164,
    overscan: 6,
    threshold: 80,
    containerRef: listScrollRef,
    resetKey: sort
  });
  // 自选首先要看到价格：没设监控条件、或监控已暂停的股票也取实时行情（活跃监控快照优先，其余走轻量报价，跟随实时刷新开关）。
  const quoteTargets = useMemo(
    () => items
      .filter(item => !live || !monitors.configs[item.code]?.enabled)
      .map(item => ({ code: item.code, name: item.name, secid: item.secid || inferSecid(item.code), assetType: item.assetType || inferAssetType(item.code) })),
    [items, live, monitors.configs]
  );
  const lightQuotes = useSelectionQuotes(quoteTargets as Security[], live, quoteRefreshSeconds);
  const todayTagForFavorites = shanghaiDateTag();
  const quoteOf = (code: string): { latest: number | null; change: number | null; at: string } => {
    const snapshot = monitors.latestQuotes[code];
    const light = lightQuotes.entries[code]?.quote;
    const monitorActivelyPolling = live && Boolean(monitors.configs[code]?.enabled);
    if (snapshot?.quote && (monitorActivelyPolling || !light)) {
      const priorSession = isQuoteFromPriorSession(snapshot.quote as Record<string, unknown>, todayTagForFavorites);
      const missing = Array.isArray(snapshot.quote.missingFields) ? snapshot.quote.missingFields : [];
      const latest = typeof snapshot.quote.latest === "number" && Number.isFinite(snapshot.quote.latest) && snapshot.quote.latest > 0 ? snapshot.quote.latest : null;
      const change = !priorSession && !missing.includes("changePct") && typeof snapshot.quote.changePct === "number" && Number.isFinite(snapshot.quote.changePct) ? snapshot.quote.changePct : null;
      return { latest, change, at: String(snapshot.updatedAt || "") };
    }
    const priorLight = light ? isQuoteFromPriorSession({ quoteAt: light.quoteAt, quoteAtIsTradeTime: Boolean(light.quoteAt) }, todayTagForFavorites) : false;
    return {
      latest: light && Number.isFinite(light.latest) && light.latest > 0 ? light.latest : null,
      change: !priorLight && light && typeof light.changePct === "number" && Number.isFinite(light.changePct) ? light.changePct : null,
      at: light?.quoteAt || light?.fetchedAt || ""
    };
  };
  const orderedItems = sortFavoriteItems(items, sort, code => quoteOf(code).change);
  const visibleItems = virtual.enabled ? orderedItems.slice(virtual.startIndex, virtual.endIndex) : orderedItems;
  const quotedChanges = items.map(item => quoteOf(item.code).change).filter((value): value is number => value !== null);
  const upCount = quotedChanges.filter(value => value > 0).length;
  const downCount = quotedChanges.filter(value => value < 0).length;
  const configuredCount = items.filter(item => monitors.configs[item.code]).length;
  const unconfiguredItems = items.filter(item => !monitors.configs[item.code]);
  const favoriteCodeSet = useMemo(() => new Set(items.map(item => item.code)), [items]);
  const enabledCount = items.filter(item => monitors.configs[item.code]?.enabled).length;
  const applyQuickMonitor = (code: string, name: string) => {
    if (typeof monitors.save !== "function") return;
    if (monitors.save(code, buildQuickVolatilityMonitorConfig(3))) {
      emitAppToast(`已为 ${name} 开启 ±3% 盘中异动提醒`);
    }
  };
  const applyBatchQuickMonitor = () => {
    if (typeof monitors.save !== "function" || !unconfiguredItems.length) return;
    const cfg = buildQuickVolatilityMonitorConfig(3);
    let saved = 0;
    if (typeof (monitors as { saveBatch?: (patches: Record<string, typeof cfg>) => number }).saveBatch === "function") {
      const patches = Object.fromEntries(unconfiguredItems.map(item => [item.code, cfg]));
      saved = (monitors as { saveBatch: (p: Record<string, typeof cfg>) => number }).saveBatch(patches);
    } else {
      for (const item of unconfiguredItems) {
        if (monitors.save(item.code, cfg)) saved += 1;
      }
    }
    if (saved > 0) emitAppToast(`已为 ${saved} 只自选开启 ±3% 盘中异动提醒`);
  };
  const selectQuickFavorite = (sec: Security) => {
    if (!onAddFavorite) return;
    if (!favoriteCodeSet.has(sec.code)) {
      onAddFavorite(sec);
      emitAppToast(`已添加 ${sec.name}（${sec.code}）到自选监控`);
    }
    setQuickQuery("");
    setQuickResults([]);
    setQuickResolvedQuery("");
    setQuickOpen(false);
  };
  const statusLabels: Record<string, string> = { waiting: "等待行情", stale: "报价待更新", unavailable: "行情待恢复", baseline: "监控中", watching: "监控中", matched: "条件满足", triggered: "已提醒", cooldown: "冷却中", disabled: "已暂停" };
  const openAlertStock = (alert: { code: string; name: string }) => {
    const matched = items.find(entry => entry.code === alert.code);
    onOpen(matched || {
      code: alert.code,
      name: alert.name,
      secid: inferSecid(alert.code),
      assetType: inferAssetType(alert.code),
      createdAt: ""
    });
  };
  return (
    <div className="personal-workspace">
      <PageHeading
        title="自选监控"
        description="实时跟踪自选涨跌，并为重点标的设置盘中价格、涨跌幅、换手或成交额提醒。"
        actions={
          <>
            {onAddFavorite && (
              <div className="favorites-quick-add" ref={quickAddRef}>
                <label className="favorites-quick-add-input">
                  <Search size={14} />
                  <input
                    aria-label="搜索股票加入自选"
                    placeholder="添加自选：代码 / 名称 / 拼音"
                    value={quickQuery}
                    onFocus={() => setQuickOpen(true)}
                    onChange={event => {
                      const next = event.target.value;
                      quickSeqRef.current += 1;
                      if (!next.trim()) {
                        setQuickResults([]);
                        setQuickResolvedQuery("");
                        setQuickSearching(false);
                      } else {
                        if (next.trim() !== quickResolvedQuery) {
                          setQuickResults([]);
                          setQuickResolvedQuery("");
                        }
                        setQuickSearching(true);
                      }
                      setQuickOpen(true);
                      setQuickQuery(next);
                    }}
                    onCompositionStart={() => setQuickComposing(true)}
                    onCompositionEnd={() => setQuickComposing(false)}
                    onKeyDown={event => {
                      if (event.key === "Escape") {
                        setQuickQuery("");
                        setQuickResults([]);
                        setQuickResolvedQuery("");
                        setQuickOpen(false);
                      } else if (event.key === "Enter" && !quickComposing && !event.nativeEvent.isComposing) {
                        if (!quickSearching && quickQuery.trim() !== "" && quickResolvedQuery === quickQuery.trim()) {
                          const first = quickResults.find(row => !favoriteCodeSet.has(row.code)) || quickResults[0];
                          if (first) {
                            event.preventDefault();
                            selectQuickFavorite(first);
                          }
                        }
                      }
                    }}
                  />
                  {quickSearching && <LoaderCircle size={13} className="spin" />}
                  {quickQuery && (
                    <button
                      type="button"
                      className="favorites-quick-clear"
                      aria-label="清空添加自选输入"
                      onClick={() => { quickSeqRef.current += 1; setQuickQuery(""); setQuickResults([]); setQuickResolvedQuery(""); setQuickSearching(false); setQuickOpen(false); }}
                    >
                      <X size={13} />
                    </button>
                  )}
                </label>
                {quickOpen && quickQuery.trim() !== "" && !quickSearching && quickResolvedQuery === quickQuery.trim() && (
                  <div className="favorites-quick-dropdown" role="listbox" aria-label="添加自选候选列表">
                    {quickResults.length > 0 ? quickResults.map(sec => {
                      const exists = favoriteCodeSet.has(sec.code);
                      return (
                        <button
                          key={sec.code}
                          type="button"
                          disabled={exists}
                          onClick={() => selectQuickFavorite(sec)}
                        >
                          <span><b>{sec.name}</b> <small>{sec.code}</small></span>
                          <em>{exists ? "已在自选" : "+ 加自选"}</em>
                        </button>
                      );
                    }) : <small className="favorites-quick-empty">未找到匹配证券</small>}
                  </div>
                )}
              </div>
            )}
            <button type="button" className="secondary-btn" onClick={() => { lightQuotes.refresh(); monitors.refresh?.(); }} disabled={lightQuotes.loading || monitors.refreshing}>
              {lightQuotes.loading || monitors.refreshing ? <LoaderCircle size={15} className="spin" /> : <RefreshCw size={15} />}
              刷新行情
            </button>
          </>
        }
      />
      <MonitorSubTabs active="favorites" onNavigate={onNavigate} />
      <section className="panel personal-monitor-panel">
        <header className="personal-monitor-heading"><div><Star size={18} /><h3>我的监控</h3><span>{items.length} 只自选</span>{quotedChanges.length > 0 && <span className="favorites-breadth" aria-label="自选涨跌家数"><em className="up">涨 {upCount}</em> · <em className="down">跌 {downCount}</em></span>}</div><div>
          {items.length > 1 && <span className="favorites-sort" role="group" aria-label="自选排序">{([["added", "添加顺序"], ["gain", "涨幅"], ["loss", "跌幅"]] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={sort === id} className={sort === id ? "active" : ""} onClick={() => setSort(id)}>{label}</button>)}</span>}
          <span>{configuredCount} 只已配置</span><b>{live ? `${enabledCount} 只监控中` : "实时监控已暂停"}</b>{(monitors.refreshing || lightQuotes.loading) && <LoaderCircle size={15} className="spin" />}</div></header>
        {items.length > 0 && unconfiguredItems.length > 0 && typeof monitors.save === "function" && (
          <div className="holdings-quick-bar favorites-quick-bar">
            <span>还有 <b>{unconfiguredItems.length}</b> 只自选仅看行情、未设盘中提醒，可一键开启 ±3% 异动预警。</span>
            <button type="button" className="secondary-btn" onClick={applyBatchQuickMonitor}>
              <Bell size={13} />一键开 ±3% 异动提醒
            </button>
          </div>
        )}
        {monitors.storageError && <p className="monitor-storage-error" role="alert">{monitors.storageError}</p>}
        {items.length ? (
          <div
            className="personal-monitor-list"
            ref={listScrollRef}
            onScroll={virtual.enabled ? virtual.onScroll : undefined}
            style={virtual.enabled ? { maxHeight: 680, overflowY: "auto" } : undefined}
          >
            <div className="personal-monitor-columns" aria-hidden="true"><span>股票</span><span>最新行情 / 状态</span><span>监控条件</span><span>最近状态</span><span>操作</span></div>
            {virtual.enabled && virtual.topSpacerHeight > 0 && <div aria-hidden="true" style={{ height: virtual.topSpacerHeight }} />}
            <div className="personal-monitor-grid">{visibleItems.map(item => {
              const config = monitors.configs[item.code];
              const evaluation = monitors.runtimes[item.code];
              const rowQuote = quoteOf(item.code);
              const latest = rowQuote.latest;
              const change = rowQuote.change;
              const lastSampleAt = evaluation?.runtime?.lastSampleAt ?? (rowQuote.at || undefined);
              const status = !config ? "未配置" : !config.enabled || !live ? "已暂停" : statusLabels[evaluation?.status || "waiting"];
              const statusDetail = !config ? "添加价格、涨跌幅、换手率或成交额条件" : !config.enabled || !live ? "恢复后从新行情开始监控" : evaluation?.detail || "等待获取有效行情";
              return <article key={item.code} className={`personal-monitor-card ${editingCode === item.code ? "is-editing" : ""}`}>
                <header><button className="monitor-stock-name" onClick={() => onOpen(item)}><strong>{item.name}</strong><span>{item.code} · {item.thscode?.split(".")[1] || "A"}</span></button><button className="monitor-remove-stock" title="移出自选" aria-label={`移出自选${item.name}`} onClick={() => onRemove(item)}><X size={16} /></button></header>
                <div className="monitor-card-quote"><strong className={toneClassOf(change)}>{latest !== null ? fmt(latest) : "—"}</strong>{change !== null && <span className={toneClassOf(change, "up-down-flat")}>{fmtSignedPercent(change)}</span>}<span className={`monitor-status ${config?.enabled && live ? "is-on" : ""}`}>{status}</span></div>
                <p className="monitor-rule-summary">{config ? summarizeStockMonitor(config) : "尚未设置监控条件"}</p>
                <div className="monitor-card-detail"><span>{statusDetail}</span>{lastSampleAt != null && lastSampleAt !== "" && <time>最近获取 {formatShanghaiTime(lastSampleAt)}</time>}</div>
                <footer>
                  <button className="monitor-configure" onClick={() => setEditingCode(editingCode === item.code ? null : item.code)}><SlidersHorizontal size={14} />{config ? "编辑条件" : "设置条件"}</button>
                  {!config && typeof monitors.save === "function" && <button type="button" onClick={() => applyQuickMonitor(item.code, item.name)} title="一键开启涨跌幅 ±3% 盘中异动提醒">±3%异动</button>}
                  {config && <button onClick={() => { if (monitors.save(item.code, { ...config, enabled: !config.enabled })) setEditingCode(null); }}>{config.enabled ? "暂停监控" : "启用监控"}</button>}
                  <CockpitAddTrigger
                    security={{ code: item.code, name: item.name, secid: item.secid || inferSecid(item.code) }}
                    source="自选监控"
                    referencePrice={latest}
                    defaultNote={config ? summarizeStockMonitor(config) : undefined}
                    planned={cockpit.plannedCodes.has(item.code)}
                    onOpen={cockpit.open}
                  />
                  {canOpenAgent() && /^\d{6}$/.test(item.code) && (
                    <button
                      type="button"
                      onClick={() => {
                        if (config) {
                          openAgentWithPrompt(
                            { code: item.code, name: item.name, assetType: item.assetType },
                            `我正在自选监控 ${item.name}（${item.code}），设置的盯盘条件是「${summarizeStockMonitor(config)}」${evaluation?.detail ? `，当前状态：${evaluation.detail}` : ""}。请结合多周期趋势、筹码成本与风险收益比，评估该盯盘条件是否合理，以及触发后该如何操作。`,
                            { title: `盯盘复核 · ${item.name}` }
                          );
                        } else {
                          openAgentFor({ code: item.code, name: item.name, assetType: item.assetType }, "full");
                        }
                      }}
                    >
                      <MessagesSquare size={13} />问AI
                    </button>
                  )}
                  <button onClick={() => onOpen(item)}>个股分析<ChevronRight size={14} /></button>
                </footer>
                {editingCode === item.code && <StockMonitorEditor stock={item} config={config} context={{ referencePrice: latest, changePct: change }} onCancel={() => setEditingCode(null)} onSave={next => { const ok = monitors.save(item.code, next); if (ok) setEditingCode(null); return ok; }} />}
              </article>;
            })}</div>
            {virtual.enabled && virtual.bottomSpacerHeight > 0 && <div aria-hidden="true" style={{ height: virtual.bottomSpacerHeight }} />}
          </div>
        ) : (
          <div className="favorites-empty">
            <Star size={32} />
            <b>自选监控还是空的</b>
            <span>在涨停池、策略选股点击“+自选”，或在个股分析顶栏点击“加入自选”，即可持续盯盘提醒。</span>
            {onNavigate && (
              <div className="ai-picks-quick-actions" style={{ marginTop: 8 }}>
                <button type="button" className="secondary-btn" onClick={() => onNavigate("dashboard")}>去涨停池挑股</button>
                <button type="button" className="secondary-btn" onClick={() => onNavigate("signals")}>去策略选股</button>
              </div>
            )}
          </div>
        )}
      </section>
      {cockpit.modal}
      {monitors.alerts.length > 0 && (
        <section className="panel monitor-alert-panel">
          <header>
            <Bell size={17} />
            <h3>最近提醒</h3>
            <span>保留最近 20 条</span>
            {monitors.clearAlerts && (
              <button type="button" className="secondary-btn" onClick={() => monitors.clearAlerts()}>
                清空提醒
              </button>
            )}
          </header>
          <div>
            {monitors.alerts.map(alert => (
              <article
                key={alert.id}
                className="monitor-alert-clickable"
                style={{ cursor: "pointer" }}
                onClick={() => openAlertStock(alert)}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, justifyContent: "space-between" }}>
                  <button
                    type="button"
                    className="link-btn"
                    style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: 0, textAlign: "left" }}
                    onClick={event => {
                      event.stopPropagation();
                      openAlertStock(alert);
                    }}
                  >
                    <b>{alert.name}</b>
                    <span>{alert.code}</span>
                    <time>{formatShanghaiDateTime(alert.triggeredAt)}</time>
                  </button>
                  {monitors.ackAlert && (
                    <button
                      type="button"
                      className="table-action"
                      aria-label={`确认提醒 ${alert.name} ${alert.code}`}
                      onClick={event => {
                        event.stopPropagation();
                        monitors.ackAlert(alert.id);
                      }}
                    >
                      <Check size={12} />已读
                    </button>
                  )}
                </div>
                <p>{alert.detail}</p>
              </article>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
