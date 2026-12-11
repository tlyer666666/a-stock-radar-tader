import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, BarChart3, MessagesSquare, Plus, RefreshCw } from "lucide-react";
import type {
  HotSectorBoardSnapshot,
  HotSectorItem,
  HotSectorSort,
  HotStockMarketFilter
} from "../../shared/ipc-contract";
import type { WorkspaceView } from "../../workspaceView";
import type { QuickPlanTarget } from "../../components/QuickPlanModal";
import { inferAssetType, inferSecid } from "../../domain/securityIdentifiers";
import { startVisibleInterval } from "../../visiblePolling";
import { inMarketStreamWindow } from "./indexBoardModel";
import { canOpenAgent, openAgentWithPrompt } from "../ai-agent/agentModel";
import { formatClock, formatCompactMoney, formatSignedPct, toneOf } from "./cockpitFormatters";

type StockRankSort = Extract<HotSectorSort, "desc" | "asc" | "speed" | "amount" | "inflow" | "volumeRatio" | "turnoverRate" | "limitUp">;

const RANK_TABS: ReadonlyArray<{ id: StockRankSort; label: string; colLabel: string }> = [
  { id: "desc", label: "涨幅榜", colLabel: "成交/量比" },
  { id: "asc", label: "跌幅榜", colLabel: "成交/量比" },
  { id: "speed", label: "快速涨幅", colLabel: "5分涨速" },
  { id: "amount", label: "成交额", colLabel: "成交额" },
  { id: "inflow", label: "主力净流", colLabel: "主力净流" },
  { id: "volumeRatio", label: "量比", colLabel: "量比" },
  { id: "turnoverRate", label: "换手", colLabel: "换手率" },
  { id: "limitUp", label: "涨停池", colLabel: "封单额" }
];

const MARKET_FILTERS: ReadonlyArray<{ id: HotStockMarketFilter; label: string }> = [
  { id: "all", label: "全部A" },
  { id: "sh", label: "沪市" },
  { id: "sz", label: "深市" },
  { id: "main", label: "主板" },
  { id: "cyb", label: "创业板" },
  { id: "kcb", label: "科创板" },
  { id: "bj", label: "北交所" }
];

const COLLAPSED_ROWS = 8;
const EXPANDED_ROWS = 30;

function sourceBadgeLabel(source: string): string {
  if (source.includes("预览")) return "预览";
  if (source.includes("联动")) return "同花顺联动";
  if (source.includes("同花顺")) return "同花顺";
  return "实时行情";
}

function renderDynamicMetric(item: HotSectorItem, sort: StockRankSort) {
  if (sort === "speed") {
    const tone = toneOf(item.speed);
    return (
      <span className={`stock-rank-dyn ${tone}`}>
        <b>{formatSignedPct(item.speed)}</b>
        {item.volumeRatio !== null && <small>量 {item.volumeRatio.toFixed(2)}</small>}
      </span>
    );
  }
  if (sort === "amount") {
    return (
      <span className="stock-rank-dyn">
        <b>{formatCompactMoney(item.amount)}</b>
        {item.turnoverRate !== null && <small>换 {item.turnoverRate.toFixed(1)}%</small>}
      </span>
    );
  }
  if (sort === "inflow") {
    const tone = toneOf(item.netInflow);
    return (
      <span className={`stock-rank-dyn ${tone}`}>
        <b>{formatCompactMoney(item.netInflow, true)}</b>
        {item.amount !== null && <small>额 {formatCompactMoney(item.amount)}</small>}
      </span>
    );
  }
  if (sort === "volumeRatio") {
    return (
      <span className={`stock-rank-dyn${(item.volumeRatio ?? 0) >= 2 ? " up" : ""}`}>
        <b>{item.volumeRatio !== null ? item.volumeRatio.toFixed(2) : "--"}</b>
        {item.amount !== null && <small>{formatCompactMoney(item.amount)}</small>}
      </span>
    );
  }
  if (sort === "turnoverRate") {
    return (
      <span className="stock-rank-dyn">
        <b>{item.turnoverRate !== null ? `${item.turnoverRate.toFixed(2)}%` : "--"}</b>
        {item.amount !== null && <small>{formatCompactMoney(item.amount)}</small>}
      </span>
    );
  }
  if (sort === "limitUp") {
    return (
      <span className="stock-rank-dyn up">
        <b>{formatCompactMoney(item.amount)}</b>
        {item.turnoverRate !== null && <small>换 {item.turnoverRate.toFixed(1)}%</small>}
      </span>
    );
  }
  return (
    <span className="stock-rank-dyn">
      <b>{formatCompactMoney(item.amount)}</b>
      {item.volumeRatio !== null && <small>量 {item.volumeRatio.toFixed(2)}</small>}
    </span>
  );
}

/** 同花顺手机版「股票排行」：支持沪深/主板/创业板/科创板/北交所过滤 + 去ST，以及涨幅榜/跌幅榜/快速涨幅/成交额/主力净流/量比/换手/涨停池实时排行。 */
function StockLeaderboardCard({
  live,
  syncNonce = 0,
  holdingCodes,
  onOpenStock,
  onAddToPlan,
  onNavigate
}: {
  live: boolean;
  syncNonce?: number;
  holdingCodes: ReadonlySet<string>;
  onOpenStock: (security: Security, originLabel?: string, queue?: Security[]) => void;
  onAddToPlan: (target: QuickPlanTarget) => void;
  onNavigate: (view: WorkspaceView) => void;
}) {
  const [sort, setSort] = useState<StockRankSort>("desc");
  const [market, setMarket] = useState<HotStockMarketFilter>("all");
  const [excludeSt, setExcludeSt] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [cacheByKey, setCacheByKey] = useState<Record<string, HotSectorBoardSnapshot>>({});
  const seqRef = useRef(0);
  const lastFetchRef = useRef<Record<string, number>>({});
  const lastSyncNonceRef = useRef(syncNonce);

  const activeKey = `${sort}:${market}:${excludeSt ? "1" : "0"}`;
  const snapshot = cacheByKey[activeKey] ?? null;

  const load = useCallback(async (srt: StockRankSort, mkt: HotStockMarketFilter, noSt: boolean, forceRefresh = false) => {
    const api = typeof window !== "undefined" ? window.stockApi : undefined;
    if (typeof api?.getHotSectorBoards !== "function") return;
    const key = `${srt}:${mkt}:${noSt ? "1" : "0"}`;
    const seq = ++seqRef.current;
    setLoading(true);
    setFailed(false);
    try {
      const result = await api.getHotSectorBoards({
        category: "stock",
        sort: srt,
        market: mkt,
        excludeSt: noSt,
        forceRefresh
      });
      if (seq !== seqRef.current) return;
      lastFetchRef.current[key] = Date.now();
      setCacheByKey(prev => ({ ...prev, [key]: result }));
      setFailed(false);
    } catch {
      if (seq === seqRef.current) setFailed(true);
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(sort, market, excludeSt, false);
    return () => {
      seqRef.current += 1;
    };
  }, [sort, market, excludeSt, load]);

  useEffect(() => {
    if (syncNonce !== lastSyncNonceRef.current) {
      lastSyncNonceRef.current = syncNonce;
      if (syncNonce > 0) void load(sort, market, excludeSt, true);
    }
  }, [syncNonce, sort, market, excludeSt, load]);

  useEffect(() => {
    if (!live) return undefined;
    return startVisibleInterval(() => {
      const gap = inMarketStreamWindow(Date.now()) ? 25_000 : 300_000;
      const last = lastFetchRef.current[activeKey] || 0;
      if (Date.now() - last >= gap) {
        void load(sort, market, excludeSt, false);
      }
    }, 20_000, { resumeOnVisible: true });
  }, [live, activeKey, sort, market, excludeSt, load]);

  const activeRankMeta = useMemo(
    () => RANK_TABS.find(tab => tab.id === sort) ?? RANK_TABS[0]!,
    [sort]
  );
  const activeMarketMeta = useMemo(
    () => MARKET_FILTERS.find(m => m.id === market) ?? MARKET_FILTERS[0]!,
    [market]
  );

  if (typeof window !== "undefined" && typeof window.stockApi?.getHotSectorBoards !== "function") {
    return null;
  }

  const allItems = snapshot?.items ?? [];
  const visibleItems = allItems.slice(0, expanded ? EXPANDED_ROWS : COLLAPSED_ROWS);
  const rankQueue: Security[] = visibleItems
    .filter(item => /^\d{6}$/.test(item.code))
    .map(item => ({ code: item.code, name: item.name, secid: inferSecid(item.code), assetType: inferAssetType(item.code) }));

  const openStock = (item: HotSectorItem) => {
    if (!/^\d{6}$/.test(item.code)) return;
    onOpenStock(
      { code: item.code, name: item.name, secid: inferSecid(item.code), assetType: inferAssetType(item.code) },
      "返回今日驾驶舱",
      rankQueue
    );
  };

  const handleAskAi = () => {
    if (!canOpenAgent() || !allItems.length) return;
    const sample = allItems.slice(0, 8).map((item, idx) =>
      `${idx + 1}. ${item.name}(${item.code}) 价${item.latest?.toFixed(2) ?? "--"} 涨${formatSignedPct(item.changePct)}${item.speed !== null ? ` 速${formatSignedPct(item.speed)}` : ""}${item.volumeRatio !== null ? ` 量比${item.volumeRatio.toFixed(2)}` : ""}${item.amount !== null ? ` 额${formatCompactMoney(item.amount)}` : ""}${item.tag ? ` [${item.tag}]` : ""}`
    ).join("；");
    openAgentWithPrompt(
      { kind: "market", name: `${activeMarketMeta.label}·${activeRankMeta.label}` },
      `当前「${activeMarketMeta.label} · ${activeRankMeta.label}」前列：${sample}。请分析这批活跃个股的资金风格、题材共振特征、情绪温度以及追高/低吸的纪律要点。`,
      { title: `${activeMarketMeta.label}${activeRankMeta.label}盘面诊断`, userContext: { origin: "cockpit-stock-rank", sort, market } }
    );
  };

  return (
    <section className="panel cockpit-stock-rank" aria-label="股票排行榜">
      <header className="stock-rank-head">
        <span className="stock-rank-title">
          <BarChart3 size={15} />
          <h3>股票排行</h3>
          {snapshot?.summary?.limitUpTotal !== null && snapshot?.summary?.limitUpTotal !== undefined && snapshot.summary.limitUpTotal > 0 && (
            <span className="stock-rank-zt-pill" title="今日实时涨停总数">
              涨停 {snapshot.summary.limitUpTotal}
            </span>
          )}
          {snapshot?.source && (
            <span className="hot-sectors-source-pill" title={snapshot.source}>
              {sourceBadgeLabel(snapshot.source)}
            </span>
          )}
        </span>
        <div className="stock-rank-tools">
          <button
            type="button"
            className={`table-action${excludeSt ? " active" : ""}`}
            aria-pressed={excludeSt}
            title="过滤 ST / *ST / 退市整理股"
            onClick={() => setExcludeSt(v => !v)}
          >
            去ST
          </button>
          <button
            type="button"
            className="table-action"
            aria-label="刷新股票排行榜"
            title="刷新实时排行"
            disabled={loading}
            onClick={() => void load(sort, market, excludeSt, true)}
          >
            <RefreshCw size={11} className={loading ? "spin" : ""} />
          </button>
          {canOpenAgent() && allItems.length > 0 && (
            <button
              type="button"
              className="table-action"
              title="让 AI 分析当前榜单资金特征"
              onClick={handleAskAi}
            >
              <MessagesSquare size={11} />问AI
            </button>
          )}
          <button
            type="button"
            className="link-btn stock-rank-more-link"
            onClick={() => onNavigate("dashboard")}
          >
            涨停监控 <ArrowUpRight size={12} />
          </button>
        </div>
      </header>

      <div className="stock-rank-tabs" role="tablist" aria-label="股票排行类型">
        {RANK_TABS.map(tab => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={sort === tab.id}
            className={`stock-rank-tab${sort === tab.id ? " active" : ""}`}
            onClick={() => { setSort(tab.id); setExpanded(false); }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="stock-rank-markets" role="tablist" aria-label="市场过滤">
        {MARKET_FILTERS.map(m => (
          <button
            key={m.id}
            type="button"
            role="tab"
            aria-selected={market === m.id}
            className={`stock-rank-market${market === m.id ? " active" : ""}`}
            onClick={() => { setMarket(m.id); setExpanded(false); }}
          >
            {m.label}
          </button>
        ))}
        {snapshot?.fetchedAt && (
          <span className="stock-rank-clock">{formatClock(snapshot.fetchedAt)}</span>
        )}
      </div>

      {!visibleItems.length ? (
        <div className="cockpit-empty">
          <p>{failed ? `${activeMarketMeta.label}${activeRankMeta.label}暂时没取到` : loading ? `正在读取${activeMarketMeta.label}${activeRankMeta.label}…` : `当前「${activeMarketMeta.label}」暂无符合条件的标的`}</p>
        </div>
      ) : (
        <div className="stock-rank-table-wrap">
          <table className="stock-rank-table">
            <thead>
              <tr>
                <th scope="col" className="col-name">名称代码</th>
                <th scope="col" className="col-num">最新价</th>
                <th scope="col" className="col-num">涨跌幅</th>
                <th scope="col" className="col-num">{sort === "limitUp" && market === "bj" ? "成交额" : activeRankMeta.colLabel}</th>
                <th scope="col" className="col-act">操作</th>
              </tr>
            </thead>
            <tbody>
              {visibleItems.map((item, idx) => {
                const pctTone = toneOf(item.changePct);
                return (
                  <tr key={`${item.code}-${idx}`} className="stock-rank-row">
                    <td className="col-name">
                      <span className={`hot-sector-rank${idx < 3 ? ` top tone-${sort === "asc" ? "down" : "up"}` : ""}`}>
                        {idx + 1}
                      </span>
                      <button
                        type="button"
                        className="stock-rank-name-btn"
                        title={`点击打开 ${item.name}（${item.code}）分析`}
                        onClick={() => openStock(item)}
                      >
                        <span className="stock-rank-name-line">
                          <b>{item.name}</b>
                          {holdingCodes.has(item.code) && <span className="cockpit-chip">持仓</span>}
                          {item.tag && <span className="hot-sector-zt-badge">{item.tag}</span>}
                        </span>
                        <small className="stock-rank-code-line">
                          {item.code}
                          {item.subGroup ? ` · ${item.subGroup}` : ""}
                        </small>
                      </button>
                    </td>
                    <td className={`col-num stock-rank-price ${pctTone}`}>
                      {item.latest !== null ? item.latest.toFixed(2) : "--"}
                    </td>
                    <td className="col-num">
                      <span className={`stock-rank-pct-pill ${pctTone}`}>
                        {formatSignedPct(item.changePct)}
                      </span>
                    </td>
                    <td className="col-num">
                      {renderDynamicMetric(item, sort)}
                    </td>
                    <td className="col-act">
                      <button
                        type="button"
                        className="table-action stock-rank-add"
                        aria-label={`将 ${item.name} 加入观察计划`}
                        title="加入驾驶舱观察计划"
                        onClick={() => onAddToPlan({
                          code: item.code,
                          name: item.name,
                          secid: inferSecid(item.code),
                          assetType: inferAssetType(item.code),
                          referencePrice: item.latest,
                          source: `${activeMarketMeta.label}${activeRankMeta.label}`,
                          defaultNote: `${activeRankMeta.label}第${idx + 1} · 涨${formatSignedPct(item.changePct)}${item.speed !== null ? ` · 速${formatSignedPct(item.speed)}` : ""}`
                        })}
                      >
                        <Plus size={12} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {allItems.length > COLLAPSED_ROWS && (
        <div className="hot-sectors-footer">
          <button
            type="button"
            className="link-btn hot-sectors-expand"
            onClick={() => setExpanded(v => !v)}
          >
            {expanded
              ? `收起为前 ${COLLAPSED_ROWS} 名`
              : `展开前 ${Math.min(EXPANDED_ROWS, allItems.length)} 名（共 ${allItems.length} 只）`}
          </button>
        </div>
      )}
    </section>
  );
}

export default memo(StockLeaderboardCard);
