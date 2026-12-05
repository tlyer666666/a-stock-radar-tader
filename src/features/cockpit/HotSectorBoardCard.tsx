import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Flame, MessagesSquare, RefreshCw, TrendingDown, TrendingUp, Zap } from "lucide-react";
import type {
  HotSectorBoardSnapshot,
  HotSectorCategory,
  HotSectorItem,
  HotSectorSort
} from "../../shared/ipc-contract";
import type { WorkspaceView } from "../../workspaceView";
import { inferAssetType, inferSecid } from "../../domain/securityIdentifiers";
import { startVisibleInterval } from "../../visiblePolling";
import { inMarketStreamWindow } from "./indexBoardModel";
import { canOpenAgent, openAgentWithPrompt } from "../ai-agent/agentModel";
import { requestOpenSector } from "../sectors/sectorNavigation";
import { formatClock, formatCompactMoney, formatRatio, formatSignedPct, toneOf } from "./cockpitFormatters";

type SectorBoardCategory = Exclude<HotSectorCategory, "stock">;

const CATEGORY_TABS: ReadonlyArray<{ id: SectorBoardCategory; label: string; unit: string }> = [
  { id: "industry", label: "行业", unit: "行业" },
  { id: "concept", label: "概念", unit: "概念" },
  { id: "style", label: "风格", unit: "风格" },
  { id: "region", label: "地域", unit: "地域" },
  { id: "index", label: "指数", unit: "指数" }
];

const COLLAPSED_COUNT = 6;
const EXPANDED_COUNT = 18;

function sortOptionsFor(category: SectorBoardCategory): ReadonlyArray<{ id: HotSectorSort; label: string }> {
  if (category === "index") {
    return [
      { id: "desc", label: "涨幅" },
      { id: "volumeRatio", label: "量比" },
      { id: "amount", label: "成交额" },
      { id: "asc", label: "跌幅" }
    ];
  }
  if (category === "style") {
    return [
      { id: "desc", label: "涨幅" },
      { id: "speed", label: "涨速" },
      { id: "volumeRatio", label: "量比" },
      { id: "limitUp", label: "涨停数" },
      { id: "amount", label: "成交额" },
      { id: "asc", label: "跌幅" }
    ];
  }
  return [
    { id: "desc", label: "涨幅" },
    { id: "speed", label: "涨速" },
    { id: "volumeRatio", label: "量比" },
    { id: "limitUp", label: "涨停数" },
    { id: "inflow", label: "净流" },
    { id: "asc", label: "跌幅" }
  ];
}

function defaultSortFor(category: SectorBoardCategory, current: HotSectorSort): HotSectorSort {
  const allowed = sortOptionsFor(category);
  return allowed.some(item => item.id === current) ? current : "desc";
}

function badgeTextFor(item: HotSectorItem): string {
  if (item.rising !== null && item.falling !== null) return `涨${item.rising}/跌${item.falling}`;
  if (item.subGroup) return item.subGroup;
  if (item.memberCount !== null) return `${item.memberCount}家`;
  return "";
}

function sourceBadgeLabel(source: string): string {
  if (source.includes("预览")) return "预览";
  if (source.includes("同花顺")) return "同花顺";
  if (source.includes("腾讯")) return "腾讯实时";
  return "实时行情";
}

/** 同花顺手机版「行情 · 沪深」热门板块统计：位于主要指数正下方，支持行业/概念/风格/地域/指数五维切换与涨幅/涨速/量比/涨停数/净流排行。 */
function HotSectorBoardCard({
  live,
  syncNonce = 0,
  onOpenStock,
  onNavigate
}: {
  live: boolean;
  syncNonce?: number;
  onOpenStock: (security: Security, originLabel?: string) => void;
  onNavigate: (view: WorkspaceView) => void;
}) {
  const [category, setCategory] = useState<SectorBoardCategory>("industry");
  const [sort, setSort] = useState<HotSectorSort>("desc");
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [cacheByKey, setCacheByKey] = useState<Record<string, HotSectorBoardSnapshot>>({});
  const seqRef = useRef(0);
  const lastFetchRef = useRef<Record<string, number>>({});
  const lastSyncNonceRef = useRef(syncNonce);

  const effectiveSort = defaultSortFor(category, sort);
  const activeKey = `${category}:${effectiveSort}`;
  const snapshot = cacheByKey[activeKey] ?? null;

  const load = useCallback(async (cat: SectorBoardCategory, srt: HotSectorSort, forceRefresh = false) => {
    const api = typeof window !== "undefined" ? window.stockApi : undefined;
    if (typeof api?.getHotSectorBoards !== "function") return;
    const key = `${cat}:${srt}`;
    const seq = ++seqRef.current;
    setLoading(true);
    setFailed(false);
    try {
      const result = await api.getHotSectorBoards({ category: cat, sort: srt, forceRefresh });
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
    void load(category, effectiveSort, false);
    return () => {
      seqRef.current += 1;
    };
  }, [category, effectiveSort, load]);

  useEffect(() => {
    if (syncNonce !== lastSyncNonceRef.current) {
      lastSyncNonceRef.current = syncNonce;
      if (syncNonce > 0) void load(category, effectiveSort, true);
    }
  }, [syncNonce, category, effectiveSort, load]);

  useEffect(() => {
    if (!live) return undefined;
    return startVisibleInterval(() => {
      const gap = inMarketStreamWindow(Date.now()) ? 45_000 : 300_000;
      const last = lastFetchRef.current[activeKey] || 0;
      if (Date.now() - last >= gap) {
        void load(category, effectiveSort, false);
      }
    }, 30_000, { resumeOnVisible: true });
  }, [live, activeKey, category, effectiveSort, load]);

  const sortOptions = useMemo(() => sortOptionsFor(category), [category]);
  const categoryMeta = useMemo(
    () => CATEGORY_TABS.find(t => t.id === category) ?? CATEGORY_TABS[0]!,
    [category]
  );

  if (typeof window !== "undefined" && typeof window.stockApi?.getHotSectorBoards !== "function") {
    return null;
  }

  const visibleItems = (snapshot?.items ?? []).slice(0, expanded ? EXPANDED_COUNT : COLLAPSED_COUNT);
  const summary = snapshot?.summary ?? null;
  const totalCount = summary?.total ?? 0;
  const risingPct = totalCount > 0 ? Math.round(((summary?.rising ?? 0) / totalCount) * 100) : 0;
  const fallingPct = totalCount > 0 ? Math.round(((summary?.falling ?? 0) / totalCount) * 100) : 0;
  const flatPct = Math.max(0, 100 - risingPct - fallingPct);

  const handleCategoryChange = (next: SectorBoardCategory) => {
    setCategory(next);
    setSort(prev => defaultSortFor(next, prev));
    setExpanded(false);
  };

  const openStock = (code: string, name: string) => {
    if (!/^\d{6}$/.test(code)) return;
    onOpenStock(
      { code, name, secid: inferSecid(code), assetType: inferAssetType(code) },
      "返回今日驾驶舱"
    );
  };

  const handleBoardClick = (item: HotSectorItem) => {
    if (category === "industry" || category === "concept") {
      const isThsCode = /^\d{6}$/.test(item.code);
      requestOpenSector({
        code: isThsCode ? item.code : "",
        name: item.name,
        boardType: category,
        ...(category === "concept" && isThsCode ? { conceptCid: item.code } : {}),
        changePct: item.changePct,
        netInflow: item.netInflow,
        memberCount: item.memberCount
      });
      onNavigate("sectors");
      return;
    }
    if (canOpenAgent()) {
      const sub = item.subGroup ? `（${item.subGroup}）` : "";
      const extras = [
        item.limitUpCount ? `涨停 ${item.limitUpCount} 家` : "",
        item.speed !== null ? `涨速 ${formatSignedPct(item.speed)}` : "",
        item.volumeRatio !== null ? `量比 ${formatRatio(item.volumeRatio)}` : "",
        item.netInflow !== null ? `主力净流 ${formatCompactMoney(item.netInflow, true)}` : "",
        item.leaderName ? `领涨股 ${item.leaderName}(${formatSignedPct(item.leaderChangePct)})` : ""
      ].filter(Boolean).join("，");
      openAgentWithPrompt(
        { kind: "market", name: `${categoryMeta.label} · ${item.name}` },
        `当前${categoryMeta.label}「${item.name}」${sub}涨跌幅 ${formatSignedPct(item.changePct)}${extras ? `，${extras}` : ""}。请解读该方向走强/走弱的驱动逻辑、资金持续性，以及代表性标的的观察要点。`,
        { title: `${categoryMeta.label}解读 · ${item.name}`, userContext: { origin: "cockpit-hot-sectors", category, code: item.code } }
      );
    }
  };

  const handleAskAiBoard = () => {
    if (!canOpenAgent() || !snapshot?.items.length) return;
    const topList = snapshot.items.slice(0, 6).map((item, idx) => {
      const parts = [
        `${idx + 1}. ${item.name} 涨${formatSignedPct(item.changePct)}`,
        item.speed !== null ? `速${formatSignedPct(item.speed)}` : "",
        item.volumeRatio !== null ? `量比${formatRatio(item.volumeRatio)}` : "",
        item.limitUpCount ? `${item.limitUpCount}涨停` : "",
        item.netInflow !== null ? `净流${formatCompactMoney(item.netInflow, true)}` : "",
        item.leaderName ? `领涨:${item.leaderName}(${formatSignedPct(item.leaderChangePct)})` : ""
      ].filter(Boolean);
      return parts.join(" ");
    }).join("；");
    const sortLabel = sortOptions.find(s => s.id === effectiveSort)?.label ?? "涨幅";
    openAgentWithPrompt(
      { kind: "market", name: `${categoryMeta.label}·${sortLabel}榜` },
      `当前 A 股「${categoryMeta.label} · ${sortLabel}榜」前列：${topList}。统计概览：共 ${summary?.total ?? 0} 项（涨 ${summary?.rising ?? 0} / 跌 ${summary?.falling ?? 0}，均涨 ${formatSignedPct(summary?.avgChangePct)}${summary?.limitUpTotal !== null && summary?.limitUpTotal !== undefined ? `，全市场涨停 ${summary.limitUpTotal} 家` : ""}）。请梳理今日主线结构、资金高低切特征与轮动风险，并给出后续观察主线。`,
      { title: `${categoryMeta.label}${sortLabel}榜主线分析`, userContext: { origin: "cockpit-hot-sectors", category, sort: effectiveSort } }
    );
  };

  return (
    <section className="panel cockpit-hot-sectors" aria-label="热门板块统计">
      <header className="hot-sectors-head">
        <span className="hot-sectors-title">
          <Flame size={15} />
          <h3>热门板块</h3>
          {summary?.limitUpTotal !== null && summary?.limitUpTotal !== undefined && summary.limitUpTotal > 0 && (
            <span className="hot-sectors-zt-summary" title={category === "style" ? "风格池涨停合计" : "今日全市场涨停总家数"}>
              涨停 {summary.limitUpTotal}
            </span>
          )}
          {snapshot?.source && (
            <span className="hot-sectors-source-pill" title={snapshot.source}>
              {sourceBadgeLabel(snapshot.source)}
            </span>
          )}
        </span>

        <div className="hot-sectors-tools">
          <button
            type="button"
            className="table-action"
            aria-label="刷新热门板块"
            title="刷新当前分类数据"
            disabled={loading}
            onClick={() => void load(category, effectiveSort, true)}
          >
            <RefreshCw size={11} className={loading ? "spin" : ""} />
          </button>
          {canOpenAgent() && snapshot && snapshot.items.length > 0 && (
            <button
              type="button"
              className="table-action"
              title={`让 AI 梳理当前${categoryMeta.label}主线与轮动`}
              onClick={handleAskAiBoard}
            >
              <MessagesSquare size={11} />问AI
            </button>
          )}
          <button
            type="button"
            className="link-btn hot-sectors-more-link"
            onClick={() => onNavigate("sectors")}
          >
            全部板块 <ArrowUpRight size={12} />
          </button>
        </div>
      </header>

      <div className="hot-sectors-tabs" role="tablist" aria-label="板块分类">
        {CATEGORY_TABS.map(tab => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={category === tab.id}
            className={`hot-sectors-tab${category === tab.id ? " active" : ""}`}
            onClick={() => handleCategoryChange(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="hot-sectors-subbar">
        <div className="hot-sectors-sorts" role="tablist" aria-label="板块排序">
          {sortOptions.map(opt => (
            <button
              key={opt.id}
              type="button"
              role="tab"
              aria-selected={effectiveSort === opt.id}
              className={`hot-sectors-sort${effectiveSort === opt.id ? " active" : ""}`}
              onClick={() => setSort(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {summary && totalCount > 0 && (
          <div className="hot-sectors-inline-stats" aria-label="板块涨跌统计" title={`${summary.complete ? `全量 ${totalCount}` : `前 ${totalCount}`} ${categoryMeta.unit} · 均涨 ${formatSignedPct(summary.avgChangePct)}${summary.netInflowTotal !== null ? ` · 净流 ${formatCompactMoney(summary.netInflowTotal, true)}` : ""}`}>
            <span className="hot-sectors-counts">
              <span className="rise">涨<b>{summary.rising}</b></span>
              <span className="fall">跌<b>{summary.falling}</b></span>
            </span>
            <span className="hot-sectors-bar" aria-hidden="true">
              {risingPct > 0 && <i className="up" style={{ width: `${risingPct}%` }} />}
              {flatPct > 0 && <i className="flat" style={{ width: `${flatPct}%` }} />}
              {fallingPct > 0 && <i className="down" style={{ width: `${fallingPct}%` }} />}
            </span>
            {snapshot?.fetchedAt && (
              <span className="hot-sectors-meta" title={snapshot.source}>
                {formatClock(snapshot.fetchedAt)}
              </span>
            )}
          </div>
        )}
      </div>

      {!visibleItems.length ? (
        <div className="cockpit-empty">
          <p>{failed ? `${categoryMeta.label}排行数据暂时没取到，可稍后重试` : `正在读取${categoryMeta.label}统计…`}</p>
        </div>
      ) : (
        <div className="hot-sectors-grid">
          {visibleItems.map((item, idx) => {
            const pctTone = toneOf(item.changePct);
            const speedTone = toneOf(item.speed);
            const badge = badgeTextFor(item);
            const isDrillable = category === "industry" || category === "concept";

            // 按当前排序维度自适应主副 KPI，让「涨速 / 量比 / 涨停数」一眼看清第一名原因
            const heroIsSpeed = effectiveSort === "speed" && item.speed !== null;
            const heroIsLb = effectiveSort === "volumeRatio" && item.volumeRatio !== null;
            const heroIsLimit = effectiveSort === "limitUp" && item.limitUpCount !== null;

            const secondaryMetric = (heroIsSpeed || heroIsLb || heroIsLimit)
              ? { label: "涨幅", value: formatSignedPct(item.changePct), tone: pctTone }
              : item.netInflow !== null
                ? { label: "净流", value: formatCompactMoney(item.netInflow, true), tone: toneOf(item.netInflow) }
                : item.amount !== null
                  ? { label: "成交", value: formatCompactMoney(item.amount, false), tone: "flat" as const }
                  : item.latest !== null
                    ? { label: "点位", value: item.latest.toFixed(2), tone: "flat" as const }
                    : null;

            const showMicroSpeed = item.speed !== null && !heroIsSpeed;
            const showMicroLb = item.volumeRatio !== null && !heroIsLb;
            const showMicroTurnover = item.turnoverRate !== null;
            const showMicroInflow = (heroIsSpeed || heroIsLb || heroIsLimit) && item.netInflow !== null;
            const hasMicro = showMicroSpeed || showMicroLb || showMicroTurnover || showMicroInflow;

            return (
              <article
                key={`${category}-${item.code || item.name}-${idx}`}
                className={`hot-sector-tile tone-${pctTone}`}
              >
                <div className="hot-sector-top">
                  <span className={`hot-sector-rank${idx < 3 ? ` top tone-${effectiveSort === "asc" ? "down" : "up"}` : ""}`}>
                    {idx + 1}
                  </span>
                  <button
                    type="button"
                    className="hot-sector-name"
                    title={
                      isDrillable
                        ? `点击查看「${item.name}」成分股与涨停梯队`
                        : `点击让 AI 解读「${item.name}」`
                    }
                    onClick={() => handleBoardClick(item)}
                  >
                    {item.name}
                  </button>
                  {item.limitUpCount !== null && item.limitUpCount > 0 && (
                    <span className="hot-sector-zt-badge" title={`板块内涨停 ${item.limitUpCount} 家`}>
                      {item.limitUpCount}涨停
                    </span>
                  )}
                  {badge && <span className="hot-sector-badge">{badge}</span>}
                </div>

                <div className="hot-sector-kpi">
                  {heroIsSpeed ? (
                    <strong className={`hot-sector-pct ${speedTone}`}>
                      <Zap size={13} />
                      速 {formatSignedPct(item.speed)}
                    </strong>
                  ) : heroIsLb ? (
                    <strong className="hot-sector-pct up">
                      量比 {formatRatio(item.volumeRatio)}
                    </strong>
                  ) : heroIsLimit ? (
                    <strong className="hot-sector-pct up">
                      {item.limitUpCount} 涨停
                    </strong>
                  ) : (
                    <strong className={`hot-sector-pct ${pctTone}`}>
                      {pctTone === "up" ? <TrendingUp size={13} /> : pctTone === "down" ? <TrendingDown size={13} /> : null}
                      {formatSignedPct(item.changePct)}
                    </strong>
                  )}
                  {secondaryMetric && (
                    <span className={`hot-sector-metric ${secondaryMetric.tone}`}>
                      <small>{secondaryMetric.label}</small> {secondaryMetric.value}
                    </span>
                  )}
                </div>

                {hasMicro && (
                  <div className="hot-sector-micro">
                    {showMicroSpeed && (
                      <span className={`micro-item ${speedTone}`}>
                        <small>涨速</small>{formatSignedPct(item.speed)}
                      </span>
                    )}
                    {showMicroLb && (
                      <span className={`micro-item${(item.volumeRatio ?? 0) >= 1.5 ? " hot" : ""}`}>
                        <small>量比</small>{formatRatio(item.volumeRatio)}
                      </span>
                    )}
                    {showMicroTurnover && (
                      <span className="micro-item">
                        <small>换手</small>{item.turnoverRate!.toFixed(2)}%
                      </span>
                    )}
                    {showMicroInflow && (
                      <span className={`micro-item ${toneOf(item.netInflow)}`}>
                        <small>净流</small>{formatCompactMoney(item.netInflow, true)}
                      </span>
                    )}
                  </div>
                )}

                <div className="hot-sector-foot">
                  {item.leaderName && item.leaderCode ? (
                    <button
                      type="button"
                      className="hot-sector-leader"
                      title={`打开领涨股 ${item.leaderName}（${item.leaderCode}）详情`}
                      onClick={() => openStock(item.leaderCode, item.leaderName)}
                    >
                      <span className="hot-sector-leader-tag">领涨</span>
                      <b className="hot-sector-leader-name">{item.leaderName}</b>
                      <em className={`hot-sector-leader-pct ${toneOf(item.leaderChangePct)}`}>
                        {formatSignedPct(item.leaderChangePct)}
                      </em>
                    </button>
                  ) : (
                    <span className="hot-sector-sub">
                      {item.latest !== null ? `最新 ${item.latest.toFixed(2)}` : item.code}
                      {item.amount !== null ? ` · 额 ${formatCompactMoney(item.amount)}` : ""}
                    </span>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {snapshot && snapshot.items.length > COLLAPSED_COUNT && (
        <div className="hot-sectors-footer">
          <button
            type="button"
            className="link-btn hot-sectors-expand"
            onClick={() => setExpanded(v => !v)}
          >
            {expanded
              ? "收起为精选 6 项"
              : `展开前 ${Math.min(EXPANDED_COUNT, snapshot.items.length)} 项（共 ${snapshot.items.length} 项）`}
          </button>
        </div>
      )}
    </section>
  );
}

export default memo(HotSectorBoardCard);
