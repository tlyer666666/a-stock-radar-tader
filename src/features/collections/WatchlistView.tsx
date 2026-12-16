import { useEffect, useMemo, useRef, useState } from "react";
import { Bookmark, Search, X } from "lucide-react";
import QuickPlanModal, { usePlannedCodes, type QuickPlanTarget } from "../../components/QuickPlanModal";
import StockRowActions from "../../components/StockRowActions";
import { useVirtualWindow } from "../../components/useVirtualWindow";
import { startVisibleInterval } from "../../visiblePolling";
import { fmt, fmtSignedPercent } from "../../domain/formatters";
import { inferAssetType, inferSecid } from "../../domain/securityIdentifiers";
import type { BatchQuoteRequest } from "../../domain/batchQuoteTypes";
import { formatShanghaiTime, shanghaiDateTag } from "../../dateUtils";
import { isQuoteFromPriorSession } from "../cockpit/cockpitModel";
import type { WorkspaceView } from "../../workspaceView";
import { nextWatchSort, sortWatchItems, toWatchQuotes, watchQuoteStats, type WatchSort } from "./watchlistModel";
import { MonitorSubTabs, type OptionalQuoteApi, type WatchQuoteValue } from "./collectionShared";

export function WatchlistView({
  items,
  activeNode,
  quotes,
  favoriteCodes,
  live = true,
  onAddFavorite,
  onToggleFavorite,
  onOpenMonitor,
  onNavigate,
  onShowToast,
  onNodeChange,
  onOpen,
  onRemove
}: {
  items: WatchItem[];
  activeNode: string;
  quotes?: Record<string, WatchQuoteValue> | undefined;
  favoriteCodes?: ReadonlySet<string> | undefined;
  live?: boolean | undefined;
  onAddFavorite?: ((item: WatchItem) => void) | undefined;
  onToggleFavorite?: ((security: Security) => void) | undefined;
  onOpenMonitor?: ((security: Security) => void) | undefined;
  onNavigate?: ((view: WorkspaceView) => void) | undefined;
  onShowToast?: ((message: string) => void) | undefined;
  onNodeChange: (node: string) => void;
  onOpen: (item: WatchItem) => void;
  onRemove: (item: WatchItem) => void;
}) {
  const [filter, setFilter] = useState("");
  const [fetchedQuotes, setFetchedQuotes] = useState<Record<string, WatchQuoteValue>>({});
  const [sort, setSort] = useState<WatchSort>(null);
  const [batchFailed, setBatchFailed] = useState(false);
  const [quoteMeta, setQuoteMeta] = useState<{ source: string; at: number } | null>(null);
  const [planTarget, setPlanTarget] = useState<QuickPlanTarget | null>(null);
  const [plannedCodes] = usePlannedCodes();
  const tableScroll = useRef<HTMLDivElement>(null);
  const fetchSeqRef = useRef(0);
  const batchSeqRef = useRef(0);
  const tabs = [{ id: "all", label: "全部十日" }, ...Array.from({ length: 10 }, (_, index) => ({ id: `T+${index + 1}`, label: `T+${index + 1}` }))];
  const nodeFor = (item: WatchItem) => item.observationNode || (
    Number(item.tradingDaysSince) >= 1 && Number(item.tradingDaysSince) <= 10
      ? `T+${item.tradingDaysSince}` : "手动"
  );
  const counts = Object.fromEntries(tabs.map(tab => [tab.id, tab.id === "all" ? items.length : items.filter(item => nodeFor(item) === tab.id).length]));
  const visibleItems = useMemo(
    () => items.filter(item => (activeNode === "all" || nodeFor(item) === activeNode) &&
      (!filter.trim() || `${item.name} ${item.code}`.toLowerCase().includes(filter.trim().toLowerCase()))),
    [items, activeNode, filter]
  );
  const mergedQuotes = useMemo(() => ({ ...(quotes || {}), ...fetchedQuotes }), [quotes, fetchedQuotes]);
  const displayedItems = useMemo(() => sortWatchItems(visibleItems, mergedQuotes, sort), [visibleItems, mergedQuotes, sort]);
  const virtual = useVirtualWindow({
    itemCount: displayedItems.length,
    rowHeight: 29,
    overscan: 10,
    threshold: 80,
    containerRef: tableScroll
  });
  const windowedItems = virtual.enabled
    ? displayedItems.slice(virtual.startIndex, virtual.endIndex)
    : displayedItems;
  const windowedKey = useMemo(
    () => windowedItems.slice(0, 60).map(item => item.code).join(","),
    [windowedItems]
  );
  const windowedRef = useRef(windowedItems);
  windowedRef.current = windowedItems;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const allCodesKey = useMemo(() => [...new Set(items.map(item => item.code))].sort().join(","), [items]);

  useEffect(() => { tableScroll.current?.scrollTo({ top: 0, left: 0 }); }, [activeNode, filter, sort]);

  useEffect(() => {
    const api: OptionalQuoteApi | undefined = typeof window !== "undefined" ? window.stockApi : undefined;
    const getBatchQuotes = api?.getBatchQuotes;
    if (typeof getBatchQuotes !== "function" || !allCodesKey) return undefined;
    let active = true;
    const runBatch = async () => {
      const seq = ++batchSeqRef.current;
      const seen = new Set<string>();
      const securities: BatchQuoteRequest[] = [];
      for (const item of itemsRef.current) {
        if (seen.has(item.code) || securities.length >= 1200) continue;
        seen.add(item.code);
        securities.push({
          code: item.code,
          secid: item.secid || inferSecid(item.code),
          ...(item.thscode ? { thscode: item.thscode } : {}),
          assetType: item.assetType || inferAssetType(item.code)
        });
      }
      try {
        const result = await getBatchQuotes(securities);
        if (!active || batchSeqRef.current !== seq) return;
        const incoming = toWatchQuotes(result);
        setFetchedQuotes(prev => {
          const next: Record<string, WatchQuoteValue> = {};
          let changed = false;
          for (const code of seen) {
            const updated = incoming[code] ?? prev[code];
            if (updated) {
              next[code] = updated;
              const old = prev[code];
              if (!old || old.latest !== updated.latest || old.changePct !== updated.changePct || old.tradeStatus !== updated.tradeStatus || old.quoteDate !== updated.quoteDate) {
                changed = true;
              }
            }
          }
          if (!changed && Object.keys(prev).length === Object.keys(next).length) return prev;
          return next;
        });
        setQuoteMeta({ source: result?.source || "腾讯行情", at: Date.now() });
        setBatchFailed(false);
      } catch {
        if (active && batchSeqRef.current === seq) setBatchFailed(true);
      }
    };
    void runBatch();
    if (!live) return () => { active = false; batchSeqRef.current += 1; };
    const stop = startVisibleInterval(() => { void runBatch(); }, 15_000);
    return () => {
      active = false;
      batchSeqRef.current += 1;
      stop();
    };
  }, [allCodesKey, live]);

  const batchApiMissing = typeof window !== "undefined" &&
    typeof window.stockApi?.getBatchQuotes !== "function";
  const fallbackActive = batchApiMissing || batchFailed;

  useEffect(() => {
    const api: OptionalQuoteApi | undefined = typeof window !== "undefined" ? window.stockApi : undefined;
    const fetchOne = api?.getQuote ?? api?.getQuoteSnapshot;
    if (!fallbackActive || typeof fetchOne !== "function" || !windowedKey) return undefined;
    let active = true;
    const runFetch = async () => {
      const seq = ++fetchSeqRef.current;
      const queue = windowedRef.current.slice(0, 60);
      if (!queue.length) return;
      const updates: Array<readonly [string, WatchQuoteValue]> = [];
      const workerCount = Math.min(3, queue.length);
      await Promise.all(Array.from({ length: workerCount }, async () => {
        while (queue.length && active && fetchSeqRef.current === seq) {
          const item = queue.shift();
          if (!item) return;
          try {
            const res = await fetchOne({
              code: item.code,
              name: item.name,
              secid: item.secid || inferSecid(item.code),
              assetType: item.assetType || inferAssetType(item.code)
            });
            const q = res && "quote" in res && res.quote ? res.quote : (res as { latest?: number | null; price?: number | null; changePct?: number | null } | undefined);
            const rawLatest = Number(q?.latest ?? q?.price);
            const rawChange = q?.changePct === null || q?.changePct === undefined ? Number.NaN : Number(q.changePct);
            if (Number.isFinite(rawLatest) && rawLatest > 0) {
              updates.push([item.code, {
                latest: rawLatest,
                changePct: Number.isFinite(rawChange) ? rawChange : null
              }] as const);
            }
          } catch {
            // Keep prior quote on transient failure
          }
        }
      }));
      if (!active || fetchSeqRef.current !== seq || !updates.length) return;
      setFetchedQuotes(prev => {
        const next = { ...prev };
        for (const [itemCode, value] of updates) {
          next[itemCode] = value;
        }
        return next;
      });
      setQuoteMeta({ source: "同花顺", at: Date.now() });
    };
    void runFetch();
    if (!live) return () => { active = false; fetchSeqRef.current += 1; };
    const stop = startVisibleInterval(() => { void runFetch(); }, 15_000);
    return () => {
      active = false;
      fetchSeqRef.current += 1;
      stop();
    };
  }, [windowedKey, live, fallbackActive]);

  const quoteStats = useMemo(() => watchQuoteStats(visibleItems, mergedQuotes), [visibleItems, mergedQuotes]);
  const quoteStatusText = batchFailed
    ? "批量行情暂时没取到，正在逐只读取前 60 只"
    : !quoteMeta && quoteStats.quoted === 0
      ? "正在读取行情…"
      : `行情 ${quoteStats.quoted}/${visibleItems.length} 只${quoteMeta ? `（${quoteMeta.source} ${formatShanghaiTime(quoteMeta.at)}）` : ""} · 上涨 ${quoteStats.up} · 下跌 ${quoteStats.down} · 平 ${quoteStats.flat} · 涨停 ${quoteStats.limitUp}`;
  const todayTag = shanghaiDateTag();

  return (
    <div className="ten-day-workspace">
      <header className="watch-toolbar">
        <div><h1>十日观察池</h1><span>{items.length} 只</span></div>
        <label className="watch-filter"><Search size={15} /><input aria-label="筛选观察池股票名称或代码" placeholder="名称 / 代码" value={filter} onChange={event => setFilter(event.target.value)} />{filter && <button aria-label="清空观察池筛选" onClick={() => setFilter("")}><X size={14} /></button>}</label>
      </header>
      <MonitorSubTabs active="watchlist" onNavigate={onNavigate} />
      <p className="watch-table-guide" id="watch-observation-guide">当前显示 {visibleItems.length} / {items.length} 只 · T+1 为涨停后的第 1 个交易日，依次观察至 T+10；连板为涨停日记录。</p>
      <p className="watch-quote-status" role="status">{quoteStatusText}</p>
      <div className="watch-node-tabs" role="group" aria-label="观察交易日">
        {tabs.map(tab => (
          <button key={tab.id} className={activeNode === tab.id ? "active" : ""} aria-pressed={activeNode === tab.id} onClick={() => onNodeChange(tab.id)}>
            <span>{tab.label}</span><b>{counts[tab.id]}</b>
          </button>
        ))}
      </div>
      <div className="watch-workspace-columns">
        <section className="panel watch-stock-panel" aria-label="十日观察股票">
          {visibleItems.length ? <>
            <div
              className="watch-table-scroll"
              ref={tableScroll}
              onScroll={virtual.enabled ? virtual.onScroll : undefined}
              style={virtual.enabled ? { maxHeight: 620, overflowY: "auto" } : undefined}
            >
              <table className="watch-stock-table" aria-describedby="watch-observation-guide">
                <colgroup><col className="watch-col-index" /><col className="watch-col-name" /><col className="watch-col-code" /><col className="watch-col-price" /><col className="watch-col-change" /><col className="watch-col-node" /><col className="watch-col-date" /><col className="watch-col-boards" /><col className="watch-col-actions" /></colgroup>
                <thead><tr><th scope="col">序号</th><th scope="col">股票</th><th scope="col">代码</th><th scope="col" aria-sort={sort?.key === "latest" ? (sort.dir === "desc" ? "descending" : "ascending") : "none"}><button type="button" className="watch-sort-btn" onClick={() => setSort(nextWatchSort(sort, "latest"))}>现价{sort?.key === "latest" ? <span className="watch-sort-arrow">{sort.dir === "desc" ? "▼" : "▲"}</span> : null}</button></th><th scope="col" aria-sort={sort?.key === "changePct" ? (sort.dir === "desc" ? "descending" : "ascending") : "none"}><button type="button" className="watch-sort-btn" onClick={() => setSort(nextWatchSort(sort, "changePct"))}>涨跌幅{sort?.key === "changePct" ? <span className="watch-sort-arrow">{sort.dir === "desc" ? "▼" : "▲"}</span> : null}</button></th><th scope="col">观察日</th><th scope="col">涨停日期</th><th scope="col">连板</th><th scope="col">操作</th></tr></thead>
                <tbody>
                  {virtual.enabled && virtual.topSpacerHeight > 0 && (
                    <tr aria-hidden="true"><td colSpan={9} style={{ height: virtual.topSpacerHeight, padding: 0, border: 0 }} /></tr>
                  )}
                  {windowedItems.map((item, offset) => {
                    const rowIndex = (virtual.enabled ? virtual.startIndex : 0) + offset;
                    const q = mergedQuotes[item.code];
                    const priorSession = isQuoteFromPriorSession(q, todayTag);
                    const suspended = q?.tradeStatus === "suspended";
                    const latest = !suspended && typeof q?.latest === "number" && Number.isFinite(q.latest) && q.latest > 0 ? q.latest : null;
                    const chg = !suspended && !priorSession && typeof q?.changePct === "number" && Number.isFinite(q.changePct) ? q.changePct : null;
                    const isFav = Boolean(favoriteCodes?.has(item.code));
                    const sec: Security = {
                      code: item.code,
                      name: item.name,
                      secid: item.secid || inferSecid(item.code),
                      ...(item.thscode ? { thscode: item.thscode } : {}),
                      assetType: item.assetType || inferAssetType(item.code)
                    };
                    const handleFav = onToggleFavorite
                      ? onToggleFavorite
                      : onAddFavorite
                        ? () => { if (!isFav) onAddFavorite(item); }
                        : undefined;
                    return <tr key={item.code}>
                    <td className="watch-row-number">{rowIndex + 1}</td>
                    <td>
                      <button className="watch-stock-open" aria-label={`${item.name} ${item.code}`} onClick={() => onOpen(item)}><strong>{item.name}</strong></button>
                    </td>
                    <td className="watch-security-code">{item.code}<small>{item.thscode?.split(".")[1] || "A"}</small></td>
                    <td>{suspended ? <span className="bond-status-tag">停牌</span> : latest !== null ? fmt(latest) : "—"}</td>
                    <td className={chg === null ? "" : chg >= 0 ? "up" : "down"}>{chg !== null ? fmtSignedPercent(chg, 2, { plusOnZero: true }) : "—"}</td>
                    <td><span className="watch-day-badge">{nodeFor(item)}</span></td>
                    <td>{item.limitDate || (item.createdAt ? new Date(item.createdAt).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" }) : "—")}</td>
                    <td>{Number(item.consecutiveBoards) > 1 ? <b className="watch-board-count">{item.consecutiveBoards} 板</b> : Number(item.consecutiveBoards) === 1 ? "首板" : "—"}</td>
                    <td>
                      <div className="watch-row-actions">
                        <StockRowActions
                          security={sec}
                          isFavorite={isFav}
                          isPlanned={plannedCodes.has(item.code)}
                          onToggleFavorite={handleFav}
                          onOpenMonitor={onOpenMonitor}
                          onAddPlan={() => setPlanTarget({
                            code: item.code,
                            name: item.name,
                            secid: sec.secid,
                            referencePrice: latest,
                            source: "观察池",
                            defaultNote: `十日观察 ${nodeFor(item)}${item.limitDate ? ` · 涨停日 ${item.limitDate}` : ""}`
                          })}
                          compact
                        />
                        <button onClick={() => onOpen(item)} aria-label={`分析${item.name}`}>分析</button>
                        <button onClick={() => onRemove(item)} title="移出观察池" aria-label={`移出观察池${item.name}`}><X size={14} /></button>
                      </div>
                    </td>
                  </tr>;
                  })}
                  {virtual.enabled && virtual.bottomSpacerHeight > 0 && (
                    <tr aria-hidden="true"><td colSpan={9} style={{ height: virtual.bottomSpacerHeight, padding: 0, border: 0 }} /></tr>
                  )}
                </tbody>
              </table>
            </div>
          </> : <div className="empty-state"><Bookmark size={32} /><h3>{filter.trim() ? "没有匹配的股票" : "该观察节点暂无股票"}</h3><p>{filter.trim() ? "修改名称或代码，或清空筛选。" : "切换 T+1 至 T+10 查看其他交易日节点。"}</p></div>}
        </section>
      </div>
      <QuickPlanModal
        target={planTarget}
        onClose={() => setPlanTarget(null)}
        onSaved={res => onShowToast?.(res.message)}
        onError={msg => onShowToast?.(msg)}
      />
    </div>
  );
}
