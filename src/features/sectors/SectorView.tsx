import { Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Activity, CircleAlert, Database, Flame, Layers3, LayoutDashboard, LoaderCircle, MessagesSquare, Radar, RefreshCw, Search, Target } from "lucide-react";
import { usePlannedCodes, type QuickPlanTarget } from "../../components/quickPlanModel";
import { canOpenAgent, openAgentForSector } from "../ai-agent/agentBridge";
import StockRowActions from "../../components/StockRowActions";
import { useVirtualWindow } from "../../components/useVirtualWindow";
import { EmptyInline, Metric, PageHeading, PanelTitle } from "../../components/terminal/TerminalPrimitives";
import { fmt, fmtMoney, nullableNumber, subtractNullable } from "../../domain/formatters";
import { inferSecid } from "../../domain/securityIdentifiers";
import { safeNumber } from "../../domain/settings";
import { formatShanghaiDateTime } from "../../dateUtils";
import { inTradingSession } from "../notes/notesModel";
import { startVisibleInterval } from "../../visiblePolling";
import { ariaSortOf, sortButtonLabel, sortGlyph, sortRowsBy, toggleColumnSort, type ColumnSort } from "../../domain/columnSort";
import { consumePendingSector, OPEN_SECTOR_EVENT, type OpenSectorDetail } from "./sectorNavigation";
import "./sector-workflow.css";

const LazyQuickPlanModal = lazy(() => import("../../components/QuickPlanModal"));

/** 市场平均收益的基准名：同花顺全A为主，应急时为中证全指；没有就写“全A基准”。 */
const marketReturnLabel = (snapshot: unknown) => {
  const label = (snapshot as { benchmarkLabel?: unknown } | null | undefined)?.benchmarkLabel;
  return typeof label === "string" && label ? label : "全A基准";
};

/* B-04：资金流时间与全站其它时间一样走 dateUtils 的北京时间格式化（输出格式不变，非法值兜底）。 */
const formatFundFlowTime = (value: unknown) =>
  formatShanghaiDateTime(value ? String(value) : undefined, "时间待确认");

type ConceptChainSegment = {
  name: string;
  role?: string | undefined;
  description?: string | undefined;
  matchedBoard?: string | Record<string, unknown> | undefined;
  thsQuery?: string | undefined;
  stockCount?: number | undefined;
  thsStockCount?: number | undefined;
  overlapRatio?: number | undefined;
};

type ConceptChainGroup = {
  name: string;
  segments?: ConceptChainSegment[] | undefined;
};

type ConceptChainData = {
  name?: string | undefined;
  source?: string | undefined;
  thsStatus?: string | undefined;
  message?: string | undefined;
  stockCount?: number | undefined;
  query?: string | undefined;
  groups?: ConceptChainGroup[] | undefined;
};

type SectorReturnsMap = {
  r1: number | null;
  r3: number | null;
  r5: number | null;
};

type SectorHistoryPoint = {
  date?: string | undefined;
  changePct?: number | null | undefined;
  amount?: number | null | undefined;
};

type SectorLadderStock = {
  code: string;
  name: string;
  secid?: string | undefined;
  firstSealTime?: string | undefined;
  openBoardCount?: number | null | undefined;
};

type SectorLadderLevel = {
  height: number | string;
  label: string;
  stocks: SectorLadderStock[];
};

type SectorLadderData = {
  score?: number | null | undefined;
  state?: string | undefined;
  maxHeight?: number | undefined;
  firstBoards?: number | undefined;
  continuationBoards?: number | undefined;
  promotionRate?: number | undefined;
  failedBoards?: number | null | undefined;
  breakRate?: number | null | undefined;
  currentLimitUps?: number | undefined;
  previousLimitUps?: number | undefined;
  promotedCount?: number | undefined;
  failedPoolAvailable?: boolean | undefined;
  levels?: SectorLadderLevel[] | undefined;
};

type SectorFundFlowInfo = {
  source?: string | undefined;
  loaded: number;
  total: number;
  asOf?: string | undefined;
  cacheSeconds?: number | undefined;
  status?: string | undefined;
  quotes?: {
    loaded: number;
    total: number;
    source?: string | undefined;
    asOf?: string | undefined;
  } | undefined;
};

export type SectorMemberItem = {
  code: string;
  name: string;
  secid: string;
  latest: number | null;
  changePct: number | null;
  turnover: number | null;
  amount: number | null;
  mainNetInflow: number | null;
  firstSealTime: string;
  openBoardCount: number | null;
  consecutiveBoards: number | null;
  limitStatusKnown: boolean;
  isLimitUp: boolean;
  quoteStatus?: string | undefined;
  preClose?: number | null | undefined;
  fundFlowSource?: string | undefined;
  fundFlowAsOf?: string | undefined;
  fundFlowCheckedAt?: string | undefined;
  [key: string]: unknown;
};

type SectorViewRow = {
  code?: string | undefined;
  displayCode?: string | undefined;
  boardType?: string | undefined;
  conceptCid?: string | undefined;
  name: string;
  rank: number;
  state: string;
  score: number | null;
  netInflow?: number | null | undefined;
  leaderName?: string | undefined;
  returns: SectorReturnsMap;
  benchmarkReturns: SectorReturnsMap;
  allMarketReturns: SectorReturnsMap;
  constituents: SectorMemberItem[];
  leaders: SectorMemberItem[];
  history: SectorHistoryPoint[];
  memberCount: number | null;
  limitUps: number | null;
  poolLimitUps: number | null;
  rankLimitUpStocks?: Array<{ code?: string | undefined; name?: string | undefined }> | undefined;
  limitCount?: SectorLimitCount | null | undefined;
  poolShare: number | null;
  breadth: number | null;
  memberAverageReturn: number | null;
  relativeReturn: number | null;
  amountHeat: number | null;
  persistence: number | null;
  memberAverageTurnover: number | null;
  leadershipQualityScore: number | null;
  advancingAmountShare: number | null;
  positiveInflowRatio: number | null;
  top5AmountShare: number | null;
  medianMemberReturn: number | null;
  returnDispersion: number | null;
  dataCoveragePercent: number | null;
  dataSource?: string | undefined;
  marketProxy?: string | undefined;
  marketSnapshot?: unknown;
  warning?: string | undefined;
  quoteBasis?: string | undefined;
  memberCoverage?: { complete?: boolean | undefined; loaded?: number | undefined; total?: number | undefined } | undefined;
  quoteCoverage?: { loaded?: number | undefined; total?: number | undefined; pending?: boolean | undefined; asOf?: string | undefined; source?: string | undefined } | undefined;
  fundFlow?: SectorFundFlowInfo | undefined;
  ladder?: SectorLadderData | undefined;
  breadthDiagnostics: Record<string, unknown> | null;
  [key: string]: unknown;
};

type SectorSuggestionItem = Record<string, unknown> & {
  name: string;
  code?: string | undefined;
  secid?: string | undefined;
  type?: string | undefined;
};

type SectorQueryTarget =
  | string
  | (Record<string, unknown> & {
      name?: string | undefined;
      query?: string | undefined;
      code?: string | undefined;
      memberCount?: number | null | undefined;
      forceRefresh?: boolean | undefined;
    });

export function ConceptChainPanel({
  data,
  loading,
  onOpen
}: {
  data: ConceptChainData | null;
  loading: boolean;
  onOpen: (sector: SectorQueryTarget) => void;
}) {
  if (loading) {
    return (
      <section className="panel concept-chain-panel">
        <PanelTitle title="产业链细分概览" subtitle="正在读取免费行情成分股与交叉概念" icon={Layers3} />
        <div className="concept-chain-loading" role="status" aria-live="polite"><LoaderCircle className="spin" size={18} />加载细分概念...</div>
      </section>
    );
  }
  if (!data) return null;
  return (
    <section className="panel concept-chain-panel">
      <PanelTitle
        title={`${data.name} · 细分概念`}
        subtitle={data.source}
        icon={Layers3}
        badge={data.thsStatus === "已连接" ? "动态已校验" : data.thsStatus}
      />
      <div className="concept-chain-notice">
        <Database size={16} />
        <span>{data.message}</span>
      </div>
      <div className="concept-chain-groups">
        {(data.groups || []).map((group: ConceptChainGroup) => (
          <div className="concept-chain-group" key={group.name}>
            <h3>{group.name}</h3>
            <div>
              {(group.segments || []).map((segment: ConceptChainSegment) => (
                <button
                  key={segment.name}
                  onClick={() => onOpen(segment.matchedBoard || segment.name)}
                  title={segment.thsQuery}
                >
                  <span><b>{segment.name}</b><em>{segment.role}</em></span>
                  <small>{segment.description}</small>
                  <i>
                    重合 {segment.stockCount ?? segment.thsStockCount ?? "--"} / {data.stockCount ?? "--"} 只
                    {typeof segment.overlapRatio === "number" && Number.isFinite(segment.overlapRatio)
                      ? ` · ${(segment.overlapRatio * 100).toFixed(1)}%`
                      : ""}
                  </i>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
      {!data.groups?.length && (
        <div className="concept-chain-empty">
          <Search size={22} />
          <b>暂未取得可用细分概念</b>
          <span>{data.query}</span>
        </div>
      )}
    </section>
  );
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const normalizeSectorViewRow = (value: unknown, index = 0): SectorViewRow => {
  const item = asRecord(value);
  const normalizeMember = (rawMember: unknown, memberIndex = 0): SectorMemberItem => {
    const member = asRecord(rawMember);
    const code = String(member.code || "").trim();
    return {
      ...member,
      code,
      name: String(member.name || code || `成分股${memberIndex + 1}`),
      secid: String(member.secid || ""),
      latest: nullableNumber(member.latest) ?? nullableNumber(member.price),
      changePct: nullableNumber(member.changePct),
      turnover: nullableNumber(member.turnover),
      amount: nullableNumber(member.amount),
      mainNetInflow: nullableNumber(member.mainNetInflow),
      firstSealTime: String(member.firstSealTime || ""),
      openBoardCount: member.openBoardCount == null ? null : safeNumber(member.openBoardCount),
      consecutiveBoards: member.consecutiveBoards == null ? null : safeNumber(member.consecutiveBoards),
      limitStatusKnown: typeof member.limitStatusKnown === "boolean" ? member.limitStatusKnown : typeof member.isLimitUp === "boolean",
      isLimitUp: Boolean(member.isLimitUp)
    };
  };
  const normalizeReturns = (rawReturns: unknown): SectorReturnsMap => {
    const returns = asRecord(rawReturns);
    return {
      r1: nullableNumber(returns.r1),
      r3: nullableNumber(returns.r3),
      r5: nullableNumber(returns.r5)
    };
  };
  const rawConstituents = Array.isArray(item.constituents)
    ? item.constituents
    : Array.isArray(item.members)
      ? item.members
      : [];
  const constituents: SectorMemberItem[] = rawConstituents
    .filter((member): member is Record<string, unknown> => Boolean(member && typeof member === "object"))
    .map(normalizeMember);
  const poolLimitUps = nullableNumber(item.poolLimitUps) ?? nullableNumber(item.limitUps);
  const memberCount = nullableNumber(item.memberCount) ??
    (typeof item.members === "number" ? nullableNumber(item.members) : constituents.length || null);
  const netInflow = nullableNumber(item.netInflow);

  return {
    ...item,
    name: String(item.name || "未命名板块"),
    rank: Math.max(1, safeNumber(item.rank, index + 1)),
    state: String(item.state || "数据待补"),
    score: nullableNumber(item.score),
    ...(item.netInflow !== undefined ? { netInflow } : {}),
    returns: normalizeReturns(item.returns),
    benchmarkReturns: normalizeReturns(item.benchmarkReturns),
    allMarketReturns: normalizeReturns(item.allMarketReturns),
    constituents,
    leaders: Array.isArray(item.leaders)
      ? item.leaders.filter((member): member is Record<string, unknown> => Boolean(member && typeof member === "object")).map(normalizeMember)
      : constituents.slice(0, 8),
    history: Array.isArray(item.history) ? (item.history as SectorHistoryPoint[]) : [],
    memberCount,
    limitUps: nullableNumber(item.limitUps) ?? poolLimitUps,
    poolLimitUps,
    limitCount: item.limitCount as SectorLimitCount | null | undefined,
    poolShare: nullableNumber(item.poolShare),
    breadth: nullableNumber(item.breadth),
    memberAverageReturn: nullableNumber(item.memberAverageReturn),
    relativeReturn: nullableNumber(item.relativeReturn),
    amountHeat: nullableNumber(item.amountHeat),
    persistence: nullableNumber(item.persistence),
    memberAverageTurnover: nullableNumber(item.memberAverageTurnover),
    leadershipQualityScore: nullableNumber(item.leadershipQualityScore),
    advancingAmountShare: item.advancingAmountShare == null ? null : safeNumber(item.advancingAmountShare),
    positiveInflowRatio: item.positiveInflowRatio == null ? null : safeNumber(item.positiveInflowRatio),
    top5AmountShare: item.top5AmountShare == null ? null : safeNumber(item.top5AmountShare),
    medianMemberReturn: item.medianMemberReturn == null ? null : safeNumber(item.medianMemberReturn),
    returnDispersion: item.returnDispersion == null ? null : safeNumber(item.returnDispersion),
    dataCoveragePercent: nullableNumber(item.dataCoveragePercent),
    breadthDiagnostics: item.breadthDiagnostics && typeof item.breadthDiagnostics === "object"
      ? (item.breadthDiagnostics as Record<string, unknown>)
      : null
  };
};

/* ── B-09 / B-10 / B-12：成分股与板块榜改用原生表格语义 ───────────────────────
 *
 * 修复前两处「表格」都是 button + div 拼的：读屏/键盘用户拿不到「第几列是什么指标」，
 * 整行还是一个巨大的可聚焦按钮；北交所还把上限写成 1000 行，且成员列表在每次渲染时
 * 全量排序 + 过滤。
 *
 * 现在：
 *   · 语义用原生 <table>/<thead>/<th scope="col">/<tbody>/<tr>/<td>，首列是 <th scope="row">；
 *     “打开个股分析”“展开个股”都是真正的按钮，键盘可达（不再整行 button）。
 *   · 排序+过滤统一由 orderSectorMembers 处理并用 useMemo 缓存；默认每页 50 行，
 *     “加载更多”每次追加 50 行（北交所同样从 50 行起步，不再一次挂 1000 行）。
 *   · 成员表默认按涨幅降序；最新价/涨幅/换手/成交额/主力净流入点表头可在从大到小、从小到大之间切换
 *     （aria-sort 跟随当前列）；板块榜的板块涨幅/资金净流入/个股数量同样可点。筛选按钮用 aria-pressed。
 *
 * 布局兼容：行元素保留原有 class（.member-row / .sector-row），这些 class 本身是
 * display: grid，因此表格在视觉上与改造前一致（原生语义 + grid 布局），无需改样式表。
 */
export const MEMBER_PAGE_SIZE = 50;

/** B-10：成员排序（涨幅降序，未知值排尾）+ 过滤。纯函数，便于单测与缓存。 */
export function orderSectorMembers(constituents: SectorMemberItem[], filter: string, query: string) {
  const normalizedQuery = query.trim().toLowerCase();
  return constituents
    .filter((item: SectorMemberItem) => {
      const filterMatched =
        filter === "all" ||
        (filter === "limitUp" && item.isLimitUp) ||
        (filter === "up" && item.changePct != null && item.changePct > 0) ||
        (filter === "down" && item.changePct != null && item.changePct < 0);
      if (!filterMatched) return false;
      if (!normalizedQuery) return true;
      const name = String(item?.name ?? "").toLowerCase();
      const code = String(item?.code ?? "").toLowerCase();
      return name.includes(normalizedQuery) || code.includes(normalizedQuery);
    })
    .sort((left: SectorMemberItem, right: SectorMemberItem) => (right.changePct ?? -Infinity) - (left.changePct ?? -Infinity));
}

const TABLE_BLOCK: CSSProperties = { display: "block", width: "100%" };
const TABLE_SECTION: CSSProperties = { display: "block" };
const TABLE_CELL: CSSProperties = { display: "flex", flexDirection: "column", gap: 3, minWidth: 0, padding: 0, textAlign: "left", fontWeight: 400, color: "inherit" };
const TABLE_HEAD_CELL: CSSProperties = { ...TABLE_CELL, cursor: "default" };
const MEMBER_CELL: CSSProperties = { ...TABLE_CELL, gap: 2 };
const STACKED: CSSProperties = { display: "flex", flexDirection: "column", gap: 2 };
const ROW_OPEN_BUTTON: CSSProperties = { display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 2, padding: 0, border: 0, background: "transparent", color: "inherit", font: "inherit", textAlign: "left", cursor: "pointer" };
const EXPAND_BUTTON: CSSProperties = { padding: 0, border: 0, background: "transparent", font: "inherit", cursor: "pointer" };

/** 可点击排序的表头：第一次点从大到小，再点从小到大。 */
function SortableHead<K extends string>({ label, sortKey, sort, onSort, style }: { label: string; sortKey: K; sort: ColumnSort<K>; onSort: (key: K) => void; style: CSSProperties }) {
  const active = sort.key === sortKey;
  return (
    <th scope="col" style={style} aria-sort={ariaSortOf(sort, sortKey)}>
      <button type="button" className={`column-sort-button${active ? " active" : ""}`}
        aria-label={sortButtonLabel(sort, sortKey, label)} onClick={() => onSort(sortKey)}>
        {label}{sortGlyph(sort, sortKey)}
      </button>
    </th>
  );
}

type MemberSortKey = "latest" | "changePct" | "turnover" | "amount" | "mainNetInflow";
const MEMBER_COLUMNS: Array<{ key: string; label: string; sortKey?: MemberSortKey }> = [
  { key: "stock", label: "股票" },
  { key: "latest", label: "最新价", sortKey: "latest" },
  { key: "changePct", label: "涨幅", sortKey: "changePct" },
  { key: "turnover", label: "换手", sortKey: "turnover" },
  { key: "amount", label: "成交额", sortKey: "amount" },
  { key: "mainNetInflow", label: "主力净流入", sortKey: "mainNetInflow" },
  { key: "status", label: "状态" }
];
const DEFAULT_MEMBER_SORT: ColumnSort<MemberSortKey> = { key: "changePct", direction: "desc" };

/** B-09：成分股明细表（原生 table；首屏 limit 行 + “加载更多”；>80 行自动虚拟滚动）。 */
export function SectorMemberTable({
  members,
  limit,
  exchangeBoard,
  emptyText,
  onOpenStock,
  onLoadMore,
  resetKey,
  favoriteCodes,
  plannedCodes,
  onToggleFavorite,
  onAddFavorite,
  onOpenMonitor,
  onAddPlan
}: {
  members: SectorMemberItem[];
  limit: number;
  exchangeBoard: boolean;
  emptyText: string;
  onOpenStock: (stock: Security, queue?: Security[]) => void;
  onLoadMore: () => void;
  resetKey?: string | undefined;
  favoriteCodes?: ReadonlySet<string> | undefined;
  plannedCodes?: ReadonlySet<string> | undefined;
  onToggleFavorite?: ((stock: Security) => void) | undefined;
  onAddFavorite?: ((stock: Security) => void) | undefined;
  onOpenMonitor?: ((stock: Security) => void) | undefined;
  onAddPlan?: ((member: SectorMemberItem) => void) | undefined;
}) {
  const [sort, setSort] = useState<ColumnSort<MemberSortKey>>(DEFAULT_MEMBER_SORT);
  const tbodyRef = useRef<HTMLTableSectionElement>(null);
  const sorted = useMemo(() => sortRowsBy(members, (item: SectorMemberItem) => item?.[sort.key], sort.direction), [members, sort]);
  const memberQueue = useMemo<Security[]>(
    () => sorted.slice(0, 120).map((m: SectorMemberItem) => ({
      code: m.code,
      name: m.name,
      secid: m.secid || inferSecid(m.code),
      assetType: "stock"
    })),
    [sorted]
  );
  const visible = sorted.slice(0, limit);
  const virtual = useVirtualWindow({
    itemCount: visible.length,
    rowHeight: 54,
    overscan: 8,
    threshold: 80,
    containerRef: tbodyRef,
    resetKey: `${resetKey ?? ""}|${sort.key}:${sort.direction}`
  });
  const windowed = virtual.enabled ? visible.slice(virtual.startIndex, virtual.endIndex) : visible;
  // 资金源整体不可用（一只都没取到）时不显示整列「暂缺」。
  const showFunds = members.some((item: SectorMemberItem) => item?.mainNetInflow != null);
  const columns = showFunds ? MEMBER_COLUMNS : MEMBER_COLUMNS.filter(column => column.key !== "mainNetInflow");
  const handleFav = onToggleFavorite ?? (onAddFavorite ? (sec: Security) => {
    if (!favoriteCodes?.has(sec.code)) onAddFavorite(sec);
  } : undefined);
  return (
    <>
      <table style={TABLE_BLOCK}>
        <thead style={TABLE_SECTION}>
          <tr className={`member-row member-head${showFunds ? "" : " no-funds"}`}>
            {columns.map((column) => column.sortKey ? (
              <SortableHead key={column.key} label={column.label} sortKey={column.sortKey} sort={sort} style={TABLE_HEAD_CELL}
                onSort={(key) => setSort((current) => toggleColumnSort(current, key))} />
            ) : (
              <th key={column.key} scope="col" style={TABLE_HEAD_CELL}>
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody
          ref={tbodyRef}
          style={virtual.enabled ? { ...TABLE_SECTION, maxHeight: 560, overflowY: "auto" } : TABLE_SECTION}
          onScroll={virtual.enabled ? virtual.onScroll : undefined}
        >
          {virtual.enabled && virtual.topSpacerHeight > 0 && (
            <tr aria-hidden="true"><td colSpan={columns.length} style={{ height: virtual.topSpacerHeight, padding: 0, border: 0 }} /></tr>
          )}
          {windowed.map((item: SectorMemberItem) => {
            const sec: Security = {
              code: item.code,
              name: item.name,
              secid: item.secid || inferSecid(item.code),
              assetType: "stock"
            };
            return (
              <tr className={`member-row${showFunds ? "" : " no-funds"}`} key={item.code}>
                <th scope="row" style={MEMBER_CELL}>
                  <button type="button" style={ROW_OPEN_BUTTON} onClick={() => onOpenStock(sec, memberQueue)}>
                    <span style={STACKED}><b>{item.name}</b><small>{item.code}</small></span>
                  </button>
                </th>
                <td style={MEMBER_CELL}><span>{fmt(item.latest)}</span></td>
                <td style={MEMBER_CELL}>
                  <span className={item.changePct == null ? "" : item.changePct > 0 ? "red" : item.changePct < 0 ? "green" : ""}>
                    {item.changePct == null ? "--" : `${item.changePct > 0 ? "+" : ""}${fmt(item.changePct)}%`}
                  </span>
                </td>
                <td style={MEMBER_CELL}><span>{item.turnover == null ? "--" : `${fmt(item.turnover)}%`}</span></td>
                <td style={MEMBER_CELL}><span>{fmtMoney(item.amount)}</span></td>
                {showFunds && <td style={MEMBER_CELL}>
                  <span
                    className={item.mainNetInflow == null || item.mainNetInflow === 0 ? "" : item.mainNetInflow > 0 ? "red" : "green"}
                    title={item.mainNetInflow == null ? "资金源暂未返回该股票的有效主力净流入，可刷新重试" : `${item.fundFlowSource || "来源待确认"} · 源数据 ${formatFundFlowTime(item.fundFlowAsOf)} · 本地获取 ${formatFundFlowTime(item.fundFlowCheckedAt)}`}
                  >
                    {item.mainNetInflow == null ? "暂缺" : `${item.mainNetInflow > 0 ? "+" : ""}${fmtMoney(item.mainNetInflow)}`}
                  </span>
                </td>}
                <td style={MEMBER_CELL}>
                  <span>
                    {item.quoteStatus === "unavailable" ? "行情暂缺" : item.quoteStatus === "stale" ? "较早行情" : exchangeBoard && !item.limitStatusKnown ? "--" : item.isLimitUp ? <em className="limit-status">涨停</em> : "正常"}
                  </span>
                  <StockRowActions
                    security={sec}
                    isFavorite={Boolean(favoriteCodes?.has(item.code))}
                    isPlanned={Boolean(plannedCodes?.has(item.code))}
                    onToggleFavorite={handleFav}
                    onOpenMonitor={onOpenMonitor}
                    onAddPlan={onAddPlan ? () => onAddPlan(item) : undefined}
                    compact
                  />
                </td>
              </tr>
            );
          })}
          {virtual.enabled && virtual.bottomSpacerHeight > 0 && (
            <tr aria-hidden="true"><td colSpan={columns.length} style={{ height: virtual.bottomSpacerHeight, padding: 0, border: 0 }} /></tr>
          )}
        </tbody>
      </table>
      {!members.length && <EmptyInline text={emptyText} />}
      {members.length > limit && (
        <button type="button" className="member-load-more" onClick={onLoadMore}>
          加载更多（还有 {members.length - limit} 只，共 {members.length} 只）
        </button>
      )}
    </>
  );
}

type GainerSortKey = "change" | "limitUps" | "netInflow" | "memberCount";
const gainerValue = (item: SectorViewRow, key: GainerSortKey) => key === "change"
  ? item?.returns?.r1 ?? item?.memberAverageReturn
  : key === "limitUps" ? item?.poolLimitUps ?? item?.limitUps : key === "netInflow" ? item?.netInflow : item?.memberCount;

/** 板块资金净流入：源头精度是 0.01 亿，万元档不再显示「2400.00 万」这类假精度。 */
export function formatSectorFlow(value: unknown) {
  const amount = nullableNumber(value);
  if (amount == null) return "--";
  const sign = amount > 0 ? "+" : amount < 0 ? "-" : "";
  const absolute = Math.abs(amount);
  if (absolute >= 1e8) return `${sign}${(absolute / 1e8).toFixed(2)} 亿`;
  if (absolute >= 1e4) return `${sign}${Math.round(absolute / 1e4)} 万`;
  return amount === 0 ? "0" : `${sign}${Math.round(absolute)}`;
}

/** 涨停家数来自真实成分名单与当日涨停池交集；悬停显示是哪几只。 */
const limitUpCount = (item: SectorViewRow | Record<string, unknown>): number | null => nullableNumber(item?.poolLimitUps ?? item?.limitUps);
const limitUpNames = (item: SectorViewRow): string => (item?.rankLimitUpStocks ?? item?.leaders ?? []).map((stock) => stock?.name).filter(Boolean).slice(0, 8).join("、");

/** B-09：板块涨幅排行表（原生 table；展开的个股明细作为整行 <td> 附属行）。 */
export function SectorGainersTable({
  rows,
  boardSnapshot,
  limit,
  expandedName,
  detailOrigin,
  expandedRowRef,
  onToggle,
  renderDetail,
  onCountVisible,
  onOpenStock
}: {
  rows: SectorViewRow[];
  boardSnapshot?: BoardSnapshotRef | undefined;
  /** 只显示排序后的前 limit 行（概念榜很长，分批显示）。 */
  limit?: number | undefined;
  expandedName: string;
  detailOrigin: "board" | "search";
  expandedRowRef: { current: HTMLButtonElement | null };
  onToggle: (item: SectorViewRow, expanded: boolean) => void;
  renderDetail: () => ReactNode;
  onCountVisible?: ((item: SectorViewRow) => void | Promise<void>) | undefined;
  onOpenStock?: ((stock: Security, queue?: Security[]) => void) | undefined;
}) {
  // 排名固定为当日涨幅名次；点表头只改变显示顺序。
  const [sort, setSort] = useState<ColumnSort<GainerSortKey>>({ key: "change", direction: "desc" });
  const sorted = useMemo(() => {
    const ordered = sortRowsBy(rows, (item: SectorViewRow) => gainerValue(item, sort.key), sort.direction);
    return limit ? ordered.slice(0, limit) : ordered;
  }, [rows, sort, limit]);
  const bodyRef = useRef<HTMLTableSectionElement | null>(null);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const sortedRef = useRef(sorted);
  sortedRef.current = sorted;
  // 200ms 批量回填 detailCounts 只更新已有行的统计值，不改变上游榜单快照；
  // 用 boardSnapshot（缺省时退化为行名签名）做依赖，避免反复重启全表队列或重建 IntersectionObserver。
  const fallbackSnapshotKey = useMemo(
    () => (boardSnapshot === undefined ? rows.map(row => row.name).join("\n") : ""),
    [boardSnapshot, rows]
  );
  const snapshotIdentity = boardSnapshot ?? fallbackSnapshotKey;
  useEffect(() => {
    if (!onCountVisible || (sort.key !== "limitUps" && sort.key !== "memberCount")) return;
    // Sorting a lazy column needs the entire board, including concepts beyond
    // the first rendered page. Two consumers prevent an IPC request burst.
    let active = true;
    const queue = [...rowsRef.current];
    const drain = async () => {
      while (active && queue.length) {
        const row = queue.shift();
        if (row) await onCountVisible(row);
      }
    };
    void Promise.all([drain(), drain()]);
    return () => { active = false; };
  }, [sort.key, snapshotIdentity, onCountVisible]);
  useEffect(() => {
    if (!onCountVisible || !bodyRef.current) return;
    if (typeof IntersectionObserver === "undefined") {
      sortedRef.current.slice(0, 12).forEach(onCountVisible);
      return;
    }
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const item = sortedRef.current[Number((entry.target as HTMLElement).dataset.countIndex)];
        if (item) void onCountVisible(item);
      }
    }, { rootMargin: "180px" });
    bodyRef.current.querySelectorAll("[data-count-index]").forEach(row => observer.observe(row));
    return () => observer.disconnect();
  }, [snapshotIdentity, limit, sort.key, sort.direction, sorted.length, onCountVisible]);
  const onSort = (key: GainerSortKey) => setSort((current) => toggleColumnSort(current, key));
  return (
    <table className="sector-comparison-table" style={TABLE_BLOCK}>
      <thead style={TABLE_SECTION}>
        <tr className="sector-row sector-row-head sector-gainers-row">
          <th scope="col" style={TABLE_HEAD_CELL}>排名 / 板块</th>
          <SortableHead label="板块涨幅" sortKey="change" sort={sort} onSort={onSort} style={TABLE_HEAD_CELL} />
          <SortableHead label="涨停" sortKey="limitUps" sort={sort} onSort={onSort} style={TABLE_HEAD_CELL} />
          <SortableHead label="资金净流入" sortKey="netInflow" sort={sort} onSort={onSort} style={TABLE_HEAD_CELL} />
          <SortableHead label="个股数量" sortKey="memberCount" sort={sort} onSort={onSort} style={TABLE_HEAD_CELL} />
          <th scope="col" style={TABLE_HEAD_CELL}>领涨股</th>
          <th scope="col" style={TABLE_HEAD_CELL}>个股明细</th>
        </tr>
      </thead>
      <tbody ref={bodyRef} style={TABLE_SECTION}>
        {sorted.map((item: SectorViewRow, countIndex: number) => {
          const expanded = detailOrigin === "board" && expandedName === item.name;
          const change = item.returns.r1 ?? item.memberAverageReturn;
          const detailId = `sector-gainers-detail-${item.rank}`;
          const limits = limitUpCount(item);
          const names = limitUpNames(item);
          const leaderLabel = item.leaderName || item.leaders[0]?.name || "";
          const firstLeader = item.leaders?.[0];
          const leaderMatch = (item.leaders || []).find(m => m.name === leaderLabel && /^\d{6}$/.test(m.code))
            || (firstLeader && /^\d{6}$/.test(firstLeader.code) && (!item.leaderName || firstLeader.name === item.leaderName) ? firstLeader : undefined)
            || (item.rankLimitUpStocks || []).find(s => s.name === leaderLabel && s.code && /^\d{6}$/.test(s.code));
          return (
            <Fragment key={`${item.code || ""}:${item.name}`}>
              <tr
                data-count-index={countIndex}
                className={`sector-row sector-gainers-row ${expanded ? "active" : ""}`}
                aria-expanded={expanded}
                aria-label={`${item.name}，${expanded ? "收起" : "展开"}个股`}
              >
                <td style={TABLE_CELL}>
                  <button
                    type="button"
                    className="sector-name-toggle-btn"
                    title="点击展开或收起板块成分股"
                    onClick={() => onToggle(item, expanded)}
                  >
                    <b>#{item.rank} {item.name}</b>
                  </button>
                  <small>{item.displayCode || item.code || (item.boardType === "concept" ? "同花顺概念" : "代码待补")}{item.boardType === "exchange" ? ` · ${item.state}` : ""}</small>
                </td>
                <td style={TABLE_CELL}><b className={change == null ? "" : change > 0 ? "red" : change < 0 ? "green" : ""}>{change == null ? "--" : `${change > 0 ? "+" : ""}${fmt(change)}%`}</b></td>
                <td style={TABLE_CELL} className="sector-limit-cell" title={item.limitCount?.warning || (names ? `涨停：${names}` : undefined)}>
                  {limits == null ? <span className="muted">--</span> : limits > 0 ? <><b className="red">{item.limitCount?.countComplete === false ? "≥" : ""}{limits} 家</b>{names && <small>{names}</small>}</> : <span className="muted">0</span>}
                </td>
                <td style={TABLE_CELL} className={item.netInflow == null ? "" : item.netInflow > 0 ? "red" : item.netInflow < 0 ? "green" : ""}>{formatSectorFlow(item.netInflow)}</td>
                <td style={TABLE_CELL}>{item.memberCoverage && !item.memberCoverage.complete ? `已取 ${item.memberCoverage.loaded} 只` : (item.memberCount == null ? "--" : `${item.memberCount} 只`)}</td>
                <td style={TABLE_CELL}>
                  {onOpenStock && leaderLabel && leaderMatch?.code ? (
                    <button
                      type="button"
                      className="sector-leader-open-btn"
                      title={`直接查看领涨股 ${leaderLabel}（${leaderMatch.code}）分时与K线`}
                      onClick={() => {
                        const code = leaderMatch.code!;
                        const secid = "secid" in leaderMatch && typeof leaderMatch.secid === "string" && leaderMatch.secid ? leaderMatch.secid : inferSecid(code);
                        onOpenStock({ code, name: leaderLabel, secid, assetType: "stock" });
                      }}
                    >
                      {leaderLabel}
                    </button>
                  ) : (
                    leaderLabel || "--"
                  )}
                </td>
                <td style={TABLE_CELL}>
                  <button
                    ref={expanded ? expandedRowRef : null}
                    type="button"
                    className="sector-expand-label"
                    aria-expanded={expanded}
                    aria-label={`${item.name}，${expanded ? "收起" : "展开"}个股`}
                    aria-controls={expanded ? detailId : undefined}
                    style={EXPAND_BUTTON}
                    onClick={() => onToggle(item, expanded)}
                  >
                    {expanded ? "收起个股 ▴" : "展开个股 ▾"}
                  </button>
                </td>
              </tr>
              {expanded && (
                <tr style={TABLE_SECTION}>
                  <td id={detailId} colSpan={7} style={{ display: "block", width: "100%", padding: 0 }}>{renderDetail()}</td>
                </tr>
              )}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}

/** 概念榜行 → 与行业榜同形的行（同一张表展示）；代码用 885/886 指数代码，展开时按概念板块读取成分。 */
export function conceptBoardRows(concepts: SectorConceptRow[] | undefined) {
  return (Array.isArray(concepts) ? concepts : []).map((item, index) => normalizeSectorViewRow({
    name: item.name, code: item.indexCode || "", displayCode: item.indexCode || "", conceptCid: item.conceptCid, boardType: "concept",
    returns: { r1: item.changePct }, netInflow: item.netInflow, memberCount: item.memberCount, leaderName: item.leaderName,
    poolLimitUps: item.limitUps, limitUps: item.limitUps, leaders: item.limitUpStocks
  }, index));
}

const CONCEPT_PAGE = 60;

/** 今日涨停主线：同花顺涨停原因按「+」拆开计数；点一下打开同名概念板块。 */
function SectorThemeStrip({ themes, total, onOpen }: { themes: SectorTheme[]; total: number | null; onOpen: (theme: SectorTheme) => void }) {
  if (!themes.length) return null;
  return <section className="panel sector-theme-strip" aria-label="今日涨停主线">
    <div className="sector-theme-head"><Flame size={16} /><b>今日涨停主线</b><small>同花顺涨停原因归类{total != null ? ` · 全市场涨停 ${total} 家` : ""} · 有同名概念板块的可点开看成分股</small></div>
    <div className="sector-theme-list">{themes.slice(0, 12).map(theme => <button key={theme.reason} type="button" onClick={() => onOpen(theme)} disabled={!theme.concept}
      title={`${theme.stocks.map(stock => `${stock.name}${stock.boards && stock.boards > 1 ? `(${stock.boards}板)` : ""}`).join("、")}${theme.concept ? "" : "（同花顺没有同名概念板块）"}`}>
      <span><b>{theme.reason}</b><em>{theme.count} 家</em></span>
      <small>{theme.stocks.slice(0, 3).map(stock => stock.name).join("、")}{theme.stocks.length > 3 ? " 等" : ""}</small>
    </button>)}</div>
  </section>;
}

type BoardSnapshotRef = ReadonlyArray<Record<string, unknown>>;
type DetailCountEntry = {
  count: number | null;
  stocks: Array<{ code?: string | undefined; name?: string | undefined }>;
  limitCount?: SectorLimitCount | null | undefined;
};

function SectorView({ rows, extra, loading, loadError, onRefresh, onOpenStock, favoriteCodes, onToggleFavorite, onAddFavorite, onOpenMonitor, onShowToast, dedicatedSector, live = false, aiPanel }: {
  /** 板块强度页标题下方的「AI 解读」。 */
  aiPanel?: ReactNode;
  /** 概念榜、今日涨停主线（1.6.43 起与行业榜一起取回）。 */
  extra?: { concepts: SectorConceptRow[]; themes: SectorTheme[]; warnings: string[]; conceptLimitUpSource: string; limitUpTotal: number | null } | null | undefined;
  dedicatedSector?: "北交所";
  live?: boolean | undefined;
  rows: BoardSnapshotRef;
  loading: boolean;
  loadError: string;
  onRefresh: () => Promise<boolean | void> | boolean | void;
  onOpenStock: (stock: Security, queue?: Security[]) => void;
  favoriteCodes?: ReadonlySet<string> | undefined;
  onToggleFavorite?: ((stock: Security) => void) | undefined;
  onAddFavorite?: ((stock: Security) => void) | undefined;
  onOpenMonitor?: ((stock: Security) => void) | undefined;
  onShowToast?: ((message: string) => void) | undefined;
}) {
  const [planTarget, setPlanTarget] = useState<QuickPlanTarget | null>(null);
  const [plannedCodes, setPlannedCodes] = usePlannedCodes();
  const [selectedName, setSelectedName] = useState(dedicatedSector || "");
  const [expandedName, setExpandedName] = useState("");
  const expandedRow = useRef<HTMLButtonElement | null>(null);
  const [detailOrigin, setDetailOrigin] = useState<"board" | "search">("board");
  const composing = useRef(false);
  const [sectorQuery, setSectorQuery] = useState("");
  const [sectorSuggestions, setSectorSuggestions] = useState<SectorSuggestionItem[]>([]);
  const [sectorSearchFocused, setSectorSearchFocused] = useState(false);
  const [sectorSearching, setSectorSearching] = useState(false);
  const [sectorAnalyzing, setSectorAnalyzing] = useState(Boolean(dedicatedSector));
  const [customSector, setCustomSector] = useState<SectorViewRow | null>(null);
  const [sectorError, setSectorError] = useState("");
  useEffect(() => {
    if (!expandedName) return;
    const frame = window.requestAnimationFrame(() => expandedRow.current?.scrollIntoView({ block: "start" }));
    return () => window.cancelAnimationFrame(frame);
  }, [expandedName, sectorAnalyzing, customSector?.name]);

  const [preferredBoardKind, setBoardKind] = useState<"industry" | "concept">("industry");
  const [conceptLimit, setConceptLimit] = useState(CONCEPT_PAGE);
  const rawConceptRows = useMemo(() => conceptBoardRows(extra?.concepts), [extra?.concepts]);
  const [memberFilter, setMemberFilter] = useState("all");
  const [memberQuery, setMemberQuery] = useState("");
  const [showAnalysis, setShowAnalysis] = useState(false);
  const [conceptChain, setConceptChain] = useState<ConceptChainData | null>(null);
  const [conceptChainLoading, setConceptChainLoading] = useState(false);
  const sectorSearchTimer = useRef<number | undefined>(undefined);
  const sectorBlurTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => {
    if (sectorBlurTimer.current !== undefined) window.clearTimeout(sectorBlurTimer.current);
  }, []);
  const sectorSearchRequest = useRef(0);
  const sectorAnalysisRequest = useRef(0);
  const selectedSnapshot = useRef<BoardSnapshotRef | undefined>(undefined);
  const selectedSectorRequest = useRef<Record<string, unknown> | null>(null);
  const conceptChainRequest = useRef(0);
  const [detailCounts, setDetailCounts] = useState<{ snapshot: BoardSnapshotRef; byName: Map<string, DetailCountEntry> } | null>(null);
  const normalizedRows = useMemo(
    () => (Array.isArray(rows) ? rows : [])
      .filter((item) => item && item.code !== "THS:BJ" && item.name !== "北交所")
      .map((item, index) => {
        const row = normalizeSectorViewRow(item, index);
        const detail = detailCounts?.snapshot === rows ? detailCounts.byName.get(row.name) : undefined;
        return detail ? { ...row, poolLimitUps: detail.count, limitUps: detail.count, rankLimitUpStocks: detail.stocks, limitCount: detail.limitCount, memberCount: detail.limitCount?.memberCount ?? row.memberCount } : row;
      })
      .sort((a, b) => {
        const left = a.returns.r1 ?? a.memberAverageReturn;
        const right = b.returns.r1 ?? b.memberAverageReturn;
        if (left == null) return right == null ? a.name.localeCompare(b.name, "zh-CN") : 1;
        if (right == null) return -1;
        return right - left || a.name.localeCompare(b.name, "zh-CN");
      })
      .map((item, index) => ({ ...item, rank: index + 1 })),
    [rows, detailCounts]
  );

  const conceptRows = useMemo(() => rawConceptRows.map(row => {
    const detail = detailCounts?.snapshot === rawConceptRows ? detailCounts.byName.get(row.name) : undefined;
    return detail ? { ...row, poolLimitUps: detail.count, limitUps: detail.count, rankLimitUpStocks: detail.stocks, limitCount: detail.limitCount, memberCount: detail.limitCount?.memberCount ?? row.memberCount } : row;
  }), [rawConceptRows, detailCounts]);
  const boardKind = !normalizedRows.length && conceptRows.length ? "concept"
    : !conceptRows.length ? "industry" : preferredBoardKind;
  const boardSnapshot: BoardSnapshotRef = boardKind === "concept" ? rawConceptRows : rows;
  const boardRows = boardKind === "concept" ? conceptRows : normalizedRows;

  const countRequests = useRef<{ snapshot: BoardSnapshotRef; requests: Map<string, Promise<void>> } | null>(null);
  const currentBoardSnapshot = useRef(boardSnapshot);
  currentBoardSnapshot.current = boardSnapshot;
  const countRevision = useRef(new Map<string, number>());
  const pendingDetailBatch = useRef<{ snapshot: BoardSnapshotRef; entries: Map<string, DetailCountEntry> } | null>(null);
  const detailFlushTimer = useRef<number | undefined>(undefined);
  const countRetryTimers = useRef<Set<number>>(new Set());
  const lastDetailFlushAt = useRef(0);

  const flushPendingDetailCounts = useCallback(() => {
    detailFlushTimer.current = undefined;
    const batch = pendingDetailBatch.current;
    if (!batch || !batch.entries.size) return;
    pendingDetailBatch.current = null;
    lastDetailFlushAt.current = Date.now();
    if (currentBoardSnapshot.current !== batch.snapshot) return;
    setDetailCounts(previous => {
      const byName = new Map(previous?.snapshot === batch.snapshot ? previous.byName : []);
      for (const [name, entry] of batch.entries) {
        byName.set(name, entry);
      }
      return { snapshot: batch.snapshot, byName };
    });
  }, []);

  const countVisible = useCallback((item: SectorViewRow) => {
    const api = window.stockApi.getSectorLimitUpCount;
    if (!api || dedicatedSector) return;
    if (countRequests.current?.snapshot !== boardSnapshot) {
      countRequests.current = { snapshot: boardSnapshot, requests: new Map() };
      countRevision.current.clear();
    }
    const pending = countRequests.current.requests.get(item.name);
    if (pending) return pending;
    const revision = countRevision.current.get(item.name) ?? 0;
    const request = api({ boardType: item.boardType === "concept" ? "concept" : "industry", name: item.name,
      ...(item.code !== undefined ? { code: item.code } : {}),
      ...(item.conceptCid !== undefined ? { conceptCid: item.conceptCid } : {}),
      memberCount: item.memberCount }).then(result => {
      if (currentBoardSnapshot.current !== boardSnapshot || (countRevision.current.get(item.name) ?? 0) !== revision) return;
      if (!pendingDetailBatch.current || pendingDetailBatch.current.snapshot !== boardSnapshot) {
        pendingDetailBatch.current = { snapshot: boardSnapshot, entries: new Map() };
      }
      pendingDetailBatch.current.entries.set(item.name, { count: result.limitUps, stocks: result.limitUpStocks, limitCount: result });
      const elapsed = Date.now() - lastDetailFlushAt.current;
      if (elapsed >= 200) {
        window.clearTimeout(detailFlushTimer.current);
        flushPendingDetailCounts();
      } else if (detailFlushTimer.current === undefined) {
        detailFlushTimer.current = window.setTimeout(flushPendingDetailCounts, Math.max(16, 200 - elapsed));
      }
      }).catch(() => {
      if (countRequests.current?.snapshot === boardSnapshot && countRequests.current.requests.get(item.name) === request) {
        const retryTimer = window.setTimeout(() => {
          countRetryTimers.current.delete(retryTimer);
          if (countRequests.current?.snapshot === boardSnapshot && countRequests.current.requests.get(item.name) === request) {
            countRequests.current.requests.delete(item.name);
          }
        }, 5_000);
        countRetryTimers.current.add(retryTimer);
      }
    });
    countRequests.current.requests.set(item.name, request);
    return request;
  }, [boardSnapshot, dedicatedSector, flushPendingDetailCounts]);

  useEffect(() => () => {
    currentBoardSnapshot.current = [];
    sectorSearchRequest.current += 1;
    sectorAnalysisRequest.current += 1;
    conceptChainRequest.current += 1;
    window.clearTimeout(sectorSearchTimer.current);
    window.clearTimeout(detailFlushTimer.current);
    for (const timer of countRetryTimers.current) window.clearTimeout(timer);
    countRetryTimers.current.clear();
    pendingDetailBatch.current = null;
  }, []);

  const changeSectorQuery = useCallback((value: string) => {
    sectorSearchRequest.current += 1;
    window.clearTimeout(sectorSearchTimer.current);
    setSectorQuery(value);
    setSectorSuggestions([]);
    setSectorSearching(false);
  }, []);

  useEffect(() => {
    const requestId = ++sectorSearchRequest.current;
    window.clearTimeout(sectorSearchTimer.current);
    if (!sectorQuery.trim()) {
      setSectorSuggestions([]);
      return;
    }
    sectorSearchTimer.current = window.setTimeout(async () => {
      setSectorSearching(true);
      try {
        const suggestions = await window.stockApi.searchSectors(sectorQuery);
        if (requestId === sectorSearchRequest.current) setSectorSuggestions(suggestions);
      } catch {
        if (requestId === sectorSearchRequest.current) setSectorSuggestions([]);
      } finally {
        if (requestId === sectorSearchRequest.current) setSectorSearching(false);
      }
    }, 220);
    return () => {
      window.clearTimeout(sectorSearchTimer.current);
      if (requestId === sectorSearchRequest.current) sectorSearchRequest.current += 1;
    };
  }, [sectorQuery]);

  const openSector = useCallback(async (item: SectorQueryTarget, origin: "board" | "search" = "search", snapshot?: BoardSnapshotRef, background = false) => {
    const itemRecord = typeof item === "object" && item ? item : null;
    const requestedName = typeof item === "string"
      ? item
      : String(itemRecord?.name || itemRecord?.query || itemRecord?.code || "");
    const request = {
      ...(itemRecord || {}),
      ...(dedicatedSector ? { waitForQuotes: false } : {}),
      name: requestedName
    };
    const requestId = ++sectorAnalysisRequest.current;
    const persistedRequest = { ...request };
    delete persistedRequest.forceRefresh;
    selectedSectorRequest.current = persistedRequest;
    selectedSnapshot.current = snapshot;
    setDetailOrigin(origin);
    setSelectedName(requestedName);
    setExpandedName(origin === "board" ? requestedName : "");
    if (!background) {
      setShowAnalysis(false);
      setCustomSector(null);
      setMemberFilter("all");
      setMemberQuery("");
      setSectorAnalyzing(true);
      setSectorSearchFocused(false);
    }
    setSectorError("");
    setSectorSuggestions([]);
    try {
      const detail = await window.stockApi.analyzeSector(request);
      if (!detail || typeof detail !== "object") throw new Error("未取得板块成分股，请重试");
      const normalizedDetail = normalizeSectorViewRow({
        ...detail,
        name: String(detail.name || requestedName)
      });
      if (requestId !== sectorAnalysisRequest.current) return;
      setCustomSector(normalizedDetail);
      const itemMemberCount = itemRecord ? nullableNumber(itemRecord.memberCount) : null;
      if (snapshot && origin === "board" && Array.isArray(detail.constituents)) {
        const stocks = normalizedDetail.constituents.filter((stock) => stock?.isLimitUp);
        const fullLiveRoster = (itemMemberCount ?? 0) > 0 && normalizedDetail.constituents.length >= (itemMemberCount ?? 0) &&
          normalizedDetail.constituents.every((stock) => stock?.quoteStatus === "live" && (stock.latest ?? 0) > 0 && (stock.preClose ?? 0) > 0);
        if (detail.limitCount || fullLiveRoster || stocks.length > (itemRecord ? limitUpCount(itemRecord) ?? 0 : 0)) {
          countRevision.current.set(requestedName, (countRevision.current.get(requestedName) ?? 0) + 1);
          if (pendingDetailBatch.current?.snapshot === snapshot) {
            pendingDetailBatch.current.entries.delete(requestedName);
          }
          setDetailCounts(previous => {
            const byName = new Map(previous?.snapshot === snapshot ? previous.byName : []);
            byName.set(requestedName, { count: detail.limitCount ? detail.limitCount.limitUps : stocks.length, stocks: detail.limitCount?.limitUpStocks ?? stocks, limitCount: detail.limitCount ?? null });
            return { snapshot, byName };
          });
        }
      }
      if (origin === "search" && !dedicatedSector) changeSectorQuery(normalizedDetail.name);
    } catch (error) {
      if (requestId === sectorAnalysisRequest.current) {
        setSectorError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (requestId === sectorAnalysisRequest.current) setSectorAnalyzing(false);
    }
  }, [dedicatedSector, changeSectorQuery]);

  useEffect(() => {
    if (detailOrigin !== "board" || !expandedName || selectedSnapshot.current === boardSnapshot) return;
    const sameKind = (selectedSectorRequest.current?.boardType === "concept") === (boardKind === "concept");
    const row = sameKind && boardRows.find(item => item.name === expandedName);
    if (row) {
      void openSector(row, "board", boardSnapshot, true);
    } else {
      sectorAnalysisRequest.current += 1;
      setExpandedName("");
      setCustomSector(null);
      setSectorAnalyzing(false);
      setSectorError("");
    }
  }, [boardSnapshot, boardRows, boardKind, expandedName, detailOrigin, openSector]);

  useEffect(() => {
    if (dedicatedSector) void openSector({ name: dedicatedSector, code: "THS:BJ" });
  }, [dedicatedSector, openSector]);

  // 驾驶舱「热门板块」点击行业/概念卡片跳转至此，自动切到对应榜单并展开该板块成分股。
  useEffect(() => {
    if (dedicatedSector) return undefined;
    const apply = (detail: OpenSectorDetail | null) => {
      if (!detail || !detail.name) return;
      setBoardKind(detail.boardType === "concept" ? "concept" : "industry");
      void openSector({
        code: detail.code,
        name: detail.name,
        boardType: detail.boardType,
        ...(detail.conceptCid ? { conceptCid: detail.conceptCid } : {}),
        ...(detail.changePct !== undefined ? { changePct: detail.changePct } : {}),
        ...(detail.netInflow !== undefined ? { netInflow: detail.netInflow } : {}),
        ...(detail.memberCount !== undefined ? { memberCount: detail.memberCount } : {})
      }, "search");
    };
    apply(consumePendingSector());
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<OpenSectorDetail>).detail;
      if (detail) {
        consumePendingSector();
        apply(detail);
      }
    };
    window.addEventListener(OPEN_SECTOR_EVENT, handler);
    return () => {
      if (typeof window.removeEventListener === "function") {
        window.removeEventListener(OPEN_SECTOR_EVENT, handler);
      }
    };
  }, [dedicatedSector, openSector]);

  useEffect(() => {
    if (!dedicatedSector || !customSector?.quoteCoverage?.pending) return;
    let stopped = false;
    let busy = false;
    const stopTimer = startVisibleInterval(() => {
      if (busy) return;
      busy = true;
      const activeRequestId = sectorAnalysisRequest.current;
      void window.stockApi.analyzeSector({ code: "THS:BJ", name: dedicatedSector, waitForQuotes: false })
        .then(result => {
          if (!stopped && activeRequestId === sectorAnalysisRequest.current) {
            setCustomSector(normalizeSectorViewRow(result));
          }
        })
        .catch(() => {
          // Preserve the full roster on a transient progress-read failure; retry next visible tick.
        })
        .finally(() => { busy = false; });
    }, 1500);
    return () => { stopped = true; stopTimer(); };
  }, [dedicatedSector, customSector?.quoteCoverage?.pending]);

  useEffect(() => {
    if (!live || !dedicatedSector || customSector?.quoteCoverage?.pending) return;
    let stopped = false;
    let busy = false;
    const stopTimer = startVisibleInterval(() => {
      if (busy || !inTradingSession()) return;
      busy = true;
      const activeRequestId = sectorAnalysisRequest.current;
      void window.stockApi.analyzeSector({ code: "THS:BJ", name: dedicatedSector, waitForQuotes: false })
        .then(result => {
          if (!stopped && activeRequestId === sectorAnalysisRequest.current) {
            setCustomSector(normalizeSectorViewRow(result));
          }
        })
        .catch(() => undefined)
        .finally(() => { busy = false; });
    }, 45_000);
    return () => { stopped = true; stopTimer(); };
  }, [live, dedicatedSector, customSector?.quoteCoverage?.pending]);

  // B-10：customSector / boardRows / normalizedRows 已完成 normalizeSectorViewRow 归一化，直接复用稳定引用。
  const sector = customSector || boardRows.find((item) => item.name === selectedName) || normalizedRows.find((item) => item.name === selectedName) || boardRows[0] || normalizedRows[0] || null;

  const refreshSectorBoard = async () => {
    if (loading) return;
    sectorAnalysisRequest.current += 1;
    setSectorAnalyzing(false);
    const refreshed = await onRefresh();
    if (refreshed === false) return;
    sectorAnalysisRequest.current += 1;
    setSectorAnalyzing(false);
    setCustomSector(null);
    setSelectedName("");
    setDetailOrigin("board");
    setExpandedName("");
    changeSectorQuery("");
    setSectorError("");
    setMemberFilter("all");
    setMemberQuery("");
  };

  useEffect(() => {
    const name = showAnalysis ? customSector?.name || "" : "";
    const requestId = ++conceptChainRequest.current;
    if (!name) {
      setConceptChain(null);
      setConceptChainLoading(false);
      return;
    }
    setConceptChainLoading(true);
    window.stockApi
      .getConceptChain(customSector)
      .then((value) => {
        if (requestId === conceptChainRequest.current) setConceptChain(value);
      })
      .catch(() => {
        if (requestId === conceptChainRequest.current) setConceptChain(null);
      })
      .finally(() => {
        if (requestId === conceptChainRequest.current) setConceptChainLoading(false);
      });
    return () => {
      conceptChainRequest.current += 1;
    };
  }, [customSector?.name, showAnalysis]);

  // B-10：北交所（服务端上限 1000 只）不再一次渲染 1000 行，与普通板块一致按 50 行分页，
  // “加载更多”每次追加 50 行；排序+过滤结果按依赖缓存，键盘输入筛选词时不再全量重排。
  const [memberLimit, setMemberLimit] = useState(MEMBER_PAGE_SIZE);
  useEffect(() => { setMemberLimit(MEMBER_PAGE_SIZE); }, [sector?.name, memberQuery, memberFilter]);

  const members = useMemo(
    () => orderSectorMembers(sector?.constituents || [], memberFilter, memberQuery),
    [sector?.constituents, memberFilter, memberQuery]
  );
  const sectorHistory = sector?.history || [];
  const historyAmounts = sectorHistory.map((day: SectorHistoryPoint) => Number(day.amount || 0));
  const positiveHistoryAmounts = historyAmounts.filter((amount: number) => amount > 0);
  const maxHistoryAmount = Math.max(1, ...historyAmounts);
  const averageHistoryAmount = positiveHistoryAmounts.length
    ? positiveHistoryAmounts.reduce((sum: number, amount: number) => sum + amount, 0) / positiveHistoryAmounts.length
    : 0;
  const historyWindowLabel = sectorHistory.length ? `近${sectorHistory.length}日` : "近期";

  const memberLimitStatusKnown = sector?.boardType !== "exchange" || sector?.constituents.some((item: SectorMemberItem) => item.limitStatusKnown);

  const memberPanel = sector ? (
<div className="panel sector-members-panel">
              <PanelTitle title={dedicatedSector ? "北交所个股行情" : `${sector.name} 成分股明细`} subtitle={dedicatedSector ? "名单：新浪财经北交所名录 · 行情：腾讯批量快照，取不到的用同花顺逐股补齐 · 涨停按 30% 涨停价判断 · 可搜索全部股票" : "按个股涨幅排序；点击股票打开分析"} icon={LayoutDashboard} badge={sector.quoteCoverage ? `名单 ${sector.constituents.length}${sector.memberCoverage?.complete ? `/${sector.memberCoverage.total}` : " · 最新总数待核验"} 只 · 行情 ${sector.quoteCoverage.loaded}/${sector.quoteCoverage.total} 只${sector.quoteCoverage.source ? `（${sector.quoteCoverage.source}）` : ""}${sector.quoteCoverage.pending ? " · 读取中" : ""}` : sector.memberCoverage && !sector.memberCoverage.complete
                ? `已加载 ${sector.constituents.length} 只 · 非全量`
                : `已加载 ${sector.constituents.length} 只${(sector.memberCount ?? 0) > sector.constituents.length ? ` / 板块 ${sector.memberCount} 只` : ""}`} />
              {sector.boardType === "exchange" && <div className={`beijing-coverage-note ${sector.warning ? "warning-banner" : "sector-fund-flow-source"}`} role="status">{sector.warning || `名单总数及全部分页已核验。${sector.quoteBasis}`} {sector.quoteCoverage?.asOf && `行情日期：${sector.quoteCoverage.asOf}。`}</div>}
              {sector.fundFlow?.quotes && <p className="sector-fund-flow-source" role="status">
                {sector.fundFlow.quotes.loaded > 0
                  ? `个股行情：${sector.fundFlow.quotes.source} 实时 · ${sector.fundFlow.quotes.loaded}/${sector.fundFlow.quotes.total} 只 · 行情时间 ${formatFundFlowTime(sector.fundFlow.quotes.asOf)}${sector.fundFlow.quotes.loaded < sector.fundFlow.quotes.total ? dedicatedSector ? "；其余股票显示上方批量行情" : "；其余股票显示同花顺成分页数据（开盘前可能是上一交易日）" : ""}`
                  : dedicatedSector
                    ? "个股行情：东方财富实时行情本次没取到，表格显示上方批量行情，可点「刷新个股数据」重试。"
                    : "个股行情：实时行情本次没取到，显示的是同花顺成分页数据，集合竞价和开盘前可能还是上一交易日的成交额与换手，可点「刷新个股数据」重试。"}
              </p>}
              {sector.fundFlow && (sector.fundFlow.loaded > 0 ? <p className="sector-fund-flow-source" role="status">
                主力净流入：{sector.fundFlow.source} · {sector.fundFlow.loaded}/{sector.fundFlow.total} 只 · 源数据 {formatFundFlowTime(sector.fundFlow.asOf)} · 展开或刷新时读取，缓存 {sector.fundFlow.cacheSeconds || 60} 秒。
                {sector.fundFlow.status === "partial" ? "部分股票的资金数据暂缺。" : ""}
              </p> : <p className="sector-fund-flow-source" role="status">个股主力净流入：{sector.fundFlow.source || "资金源"}本次没有返回数据，已隐藏该列，可点「刷新个股数据」重试。</p>)}
            <div className="member-toolbar">
                <div>
                  {[
                    { id: "all", label: "全部" },
                    { id: "limitUp", label: `涨停 ${memberLimitStatusKnown ? `${sector.limitCount?.countComplete === false && sector.limitUps != null ? "≥" : ""}${sector.limitUps ?? "--"}` : "--"}` },
                    { id: "up", label: "上涨" },
                    { id: "down", label: "下跌" }
                  ].map((item) => <button key={item.id} disabled={item.id === "limitUp" && !memberLimitStatusKnown} aria-pressed={memberFilter === item.id} className={memberFilter === item.id ? "active" : ""} onClick={() => setMemberFilter(item.id)}>{item.label}</button>)}
                  <button type="button" onClick={() => reloadSelectedSector(true)}>刷新个股数据</button>
                  {!dedicatedSector && canOpenAgent() && sector.name && (
                    <button type="button" onClick={() => openAgentForSector(sector.name)} title={`用 AI 深度分析「${sector.name}」板块强弱、龙头与主线地位`}>
                      <MessagesSquare size={13} />问 AI 板块
                    </button>
                  )}
                </div>
                <label><Search size={15} /><input value={memberQuery} onChange={(event) => setMemberQuery(event.target.value)} aria-label="筛选当前板块个股" placeholder="筛选股票名称或代码" /></label>
              </div>
              <div className="sector-member-table">
                <SectorMemberTable
                  members={members}
                  limit={memberLimit}
                  exchangeBoard={sector.boardType === "exchange"}
                  emptyText={sector.constituents.length ? "当前筛选条件下没有成分股" : "本次未取得成分股，请重试"}
                  onOpenStock={onOpenStock}
                  onLoadMore={() => setMemberLimit((current) => current + MEMBER_PAGE_SIZE)}
                  resetKey={`${sector.name}|${memberFilter}|${memberQuery}`}
                  favoriteCodes={favoriteCodes}
                  plannedCodes={plannedCodes}
                  onToggleFavorite={onToggleFavorite}
                  onAddFavorite={onAddFavorite}
                  onOpenMonitor={onOpenMonitor}
                  onAddPlan={(member) => setPlanTarget({
                    code: member.code,
                    name: member.name,
                    secid: member.secid || inferSecid(member.code),
                    referencePrice: member.latest ?? null,
                    source: "板块",
                    defaultNote: `${sector.name} 成分股观察`
                  })}
                />
              </div>
            </div>
  ) : null;

  const reloadSelectedSector = (forceRefresh = false) => void openSector(
    { ...(selectedSectorRequest.current || {}), name: selectedName, ...(forceRefresh ? { forceRefresh: true } : {}),
      ...(selectedName === "北交所" ? { code: "THS:BJ", forceRefresh: true } : {}) }, detailOrigin, detailOrigin === "board" ? boardSnapshot : undefined
  );

  // B-09：整行不再是 button，展开/收起由行内按钮触发；行的 aria-expanded 仅作状态说明。
  const toggleSectorRow = (item: SectorViewRow, expanded: boolean) => {
    if (expanded) {
      sectorAnalysisRequest.current += 1;
      setSectorAnalyzing(false);
      setExpandedName("");
      setSectorError("");
    } else {
      void openSector(item, "board", boardSnapshot);
    }
  };

  const detailPanel = (
    <section className="sector-inline-detail" role="region" aria-label={`${selectedName} 成分股`} aria-busy={sectorAnalyzing}>
      {sectorAnalyzing ? (
        <div className="sector-members-feedback" role="status"><LoaderCircle className="spin" size={18} />正在加载 {selectedName} 的具体个股…</div>
      ) : sectorError ? (
        <div className="sector-members-error">
          <div className="sector-members-feedback sector-members-error-feedback" role="alert">
            <CircleAlert size={18} />
            <div className="sector-feedback-copy">
              <b>暂未取得 {selectedName} 的板块行情</b>
              <span>可能是网络连接或行情数据暂不完整。请检查或更换板块名称或代码，或稍后重试。</span>
            </div>
            <button onClick={() => reloadSelectedSector()}>重试加载个股</button>
          </div>
          <details className="sector-technical-details">
            <summary>技术详情</summary>
            <p>{sectorError}</p>
          </details>
        </div>
      ) : (
        <>
          {memberPanel}
          {!sector?.constituents.length && <div className="sector-members-feedback"><button onClick={() => reloadSelectedSector()}>重试加载个股</button></div>}
        </>
      )}
    </section>
  );

  const quickPlanModal = planTarget !== null ? (
    <Suspense fallback={null}>
      <LazyQuickPlanModal
        target={planTarget}
        onClose={() => setPlanTarget(null)}
        onSaved={res => {
          setPlannedCodes(prev => {
            const next = new Set(prev);
            next.add(res.code);
            return next;
          });
          onShowToast?.(res.message);
        }}
        onError={msg => onShowToast?.(msg)}
      />
    </Suspense>
  ) : null;

  if (dedicatedSector) {
    return (
      <>
        <PageHeading eyebrow="BEIJING STOCKS" title="北交所"
          actions={<button className="primary-btn" onClick={() => void openSector({ name: dedicatedSector, code: "THS:BJ", forceRefresh: true })} disabled={sectorAnalyzing}><RefreshCw size={17} className={sectorAnalyzing ? "spin" : ""} />刷新北交所行情</button>} />
        {detailPanel}
        {quickPlanModal}
      </>
    );
  }

  return (
    <>
      <PageHeading
        eyebrow="SECTOR GAINERS"
        title="板块强度"
        actions={<button className="primary-btn" onClick={refreshSectorBoard} disabled={loading}><RefreshCw size={17} className={loading ? "spin" : ""} />刷新板块排行</button>}
      />
      {aiPanel}
      {loadError && <div className="sector-board-feedback">
        <div className="warning-banner" role="alert"><CircleAlert size={17} />
          暂未取得最新板块排行，可能是网络连接或行情数据暂不完整。请稍后点击“刷新板块排行”重试。
          {normalizedRows.length ? "当前继续显示上一次有效结果。" : "也可输入板块名称或代码查询。"}
        </div>
        <details className="sector-technical-details">
          <summary>技术详情</summary>
          <p>{loadError}</p>
        </details>
      </div>}
      {!!extra?.themes.length && <SectorThemeStrip themes={extra.themes} total={extra.limitUpTotal} onOpen={theme =>
        void openSector(theme.concept ? conceptRows.find(row => row.conceptCid === theme.concept?.conceptCid) ?? { name: theme.concept.name, conceptCid: theme.concept.conceptCid, boardType: "concept" } : theme.reason, "search")} />}
      <div className="panel sector-search-panel">
        <div className="sector-search-copy">
          <Search size={22} />
          <div><b>搜索任意板块</b><small>输入板块名称或代码查看成分股</small></div>
        </div>
        <form
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              if (sectorBlurTimer.current !== undefined) window.clearTimeout(sectorBlurTimer.current);
              sectorBlurTimer.current = window.setTimeout(() => { sectorBlurTimer.current = undefined; setSectorSearchFocused(false); }, 150);
            }
          }}
          onSubmit={(event) => { event.preventDefault(); if (composing.current) return; if (sectorSuggestions[0]) void openSector(sectorSuggestions[0]); else if (sectorQuery.trim()) void openSector(sectorQuery.trim()); }}
        >
          <Search size={18} />
          <input
            value={sectorQuery}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={() => { composing.current = false; }}
            onKeyDown={(event) => { if (event.key === "Enter" && (composing.current || event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault(); }}
            onChange={(event) => changeSectorQuery(event.target.value)}
            onFocus={() => {
              if (sectorBlurTimer.current !== undefined) { window.clearTimeout(sectorBlurTimer.current); sectorBlurTimer.current = undefined; }
              setSectorSearchFocused(true);
            }}
            placeholder="输入 PCB、CPO、机器人、算力、低空经济等"
          />
          {sectorSearching && <LoaderCircle size={17} className="spin" />}
          <button type="submit" disabled={sectorAnalyzing}>{sectorAnalyzing ? <LoaderCircle size={17} className="spin" /> : "查询板块"}</button>
          {sectorSearchFocused && sectorSuggestions.length > 0 && (
            <div className="sector-suggestions">
              {sectorSuggestions.map((item, idx) => (
                <button
                  type="button"
                  key={`${item.secid || item.code || item.name}-${idx}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => openSector(item)}
                >
                  <span><b>{item.name}</b><small>{item.code}</small></span><em>{item.type}</em>
                </button>
              ))}
            </div>
          )}
        </form>
        <div className="sector-quick-search">
          {["PCB", "CPO", "机器人", "算力", "低空经济"].map((item) => <button key={item} onClick={() => { changeSectorQuery(item); void openSector(item); }}>{item}</button>)}
        </div>
      </div>

      {detailOrigin === "search" && selectedName && (
        <div className="sector-search-detail">
          <div className="sector-query-result"><span>板块个股</span><b>{selectedName}</b><button onClick={() => { sectorAnalysisRequest.current += 1; setSectorAnalyzing(false); setCustomSector(null); setSectorError(""); setDetailOrigin("board"); setExpandedName(""); }}>返回板块涨幅排行</button></div>
          {detailPanel}
        </div>
      )}
      {loading && !boardRows.length ? <div className="loading-state" role="status" aria-live="polite"><Radar size={42} /><h2>正在加载板块涨幅排行</h2><p>正在读取板块行情与当日涨幅，请稍候。</p></div> : boardRows.length ? (
        <div className="panel sector-board-panel sector-gainers-panel">
          <div className="sector-board-head">
            <div className="sector-board-tabs" role="tablist" aria-label="板块类别">
              <button type="button" role="tab" aria-selected={boardKind === "industry"} disabled={!normalizedRows.length} className={boardKind === "industry" ? "active" : ""} onClick={() => setBoardKind("industry")}>行业<small>{normalizedRows.length}</small></button>
              <button type="button" role="tab" aria-selected={boardKind === "concept"} className={boardKind === "concept" ? "active" : ""} disabled={!conceptRows.length} onClick={() => setBoardKind("concept")}>概念<small>{conceptRows.length || "--"}</small></button>
            </div>
          </div>
          {!!extra?.warnings.length && <p className="sector-board-warning" role="status">{extra.warnings.slice(0, 2).join("；")}</p>}
          <SectorGainersTable
            key={boardKind}
            rows={boardRows}
            boardSnapshot={boardSnapshot}
            limit={boardKind === "concept" ? conceptLimit : undefined}
            expandedName={expandedName}
            detailOrigin={detailOrigin}
            expandedRowRef={expandedRow}
            onToggle={toggleSectorRow}
            renderDetail={() => detailPanel}
            onCountVisible={countVisible}
            onOpenStock={onOpenStock}
          />
          {boardKind === "concept" && conceptRows.length > conceptLimit && <button type="button" className="member-load-more" onClick={() => setConceptLimit(value => value + CONCEPT_PAGE)}>
            显示更多概念（还有 {conceptRows.length - conceptLimit} 个，共 {conceptRows.length} 个）</button>}
        </div>
      ) : <div className="panel empty-state"><Layers3 size={32} /><h3>暂无板块排行</h3><p>可刷新排行，或输入板块名称查看具体个股。</p></div>}
      {customSector && !sectorAnalyzing && !sectorError && sector && (
        <details className="sector-extra-analysis" open={showAnalysis} onToggle={event => setShowAnalysis(event.currentTarget.open)}>
          <summary>{sector.name} · 更多强度分析</summary>
          <ConceptChainPanel
            data={conceptChain}
            loading={conceptChainLoading}
            onOpen={openSector}
          />

          <div className="market-summary-grid">
            <div className="panel"><span>板块成分股</span><b>{sector.memberCount}</b><small>{sector.name}</small></div>
            <div className="panel"><span>板块涨停股</span><b>{sector.limitUps ?? "--"}</b><small>当前交易日</small></div>
            <div className="panel"><span>{sector.marketProxy || "全A基准"} 1日</span><b className={sector.allMarketReturns?.r1 == null ? "" : sector.allMarketReturns.r1 > 0 ? "red" : sector.allMarketReturns.r1 < 0 ? "green" : ""}>{sector.allMarketReturns?.r1 == null ? "--" : `${sector.allMarketReturns.r1 > 0 ? "+" : ""}${fmt(sector.allMarketReturns.r1)}%`}</b><small>全市场代理基准</small></div>
            <div className="panel"><span>沪深300 1日</span><b className={sector.benchmarkReturns?.r1 == null ? "" : sector.benchmarkReturns.r1 > 0 ? "red" : sector.benchmarkReturns.r1 < 0 ? "green" : ""}>{sector.benchmarkReturns?.r1 == null ? "--" : `${sector.benchmarkReturns.r1 > 0 ? "+" : ""}${fmt(sector.benchmarkReturns.r1)}%`}</b><small>大盘权重基准</small></div>
          </div>

          {sector.ladder && (
            <div className="panel sector-ladder-panel">
              <PanelTitle
                title="涨停梯队与扩散"
                subtitle="对比今日涨停、昨日晋级与当前炸板，判断板块持续性"
                icon={Target}
                badge={`${sector.ladder.score == null ? "评分暂停" : `${sector.ladder.score}分`} · ${sector.ladder.state}`}
              />
              <div className="ladder-metric-grid">
                <Metric label="板块高度" value={sector.ladder.maxHeight ? `${sector.ladder.maxHeight} 板` : "无连板"} />
                <Metric label="首板家数" value={sector.ladder.firstBoards == null ? "--" : String(sector.ladder.firstBoards)} tone="red" />
                <Metric label="连板家数" value={sector.ladder.continuationBoards == null ? "--" : String(sector.ladder.continuationBoards)} tone="red" />
                <Metric label="昨日晋级率" value={sector.ladder.promotionRate == null ? "--" : `${fmt(sector.ladder.promotionRate * 100, 1)}%`} />
                <Metric
                  label="当前炸板数"
                  value={sector.ladder.failedBoards == null ? "--" : String(sector.ladder.failedBoards)}
                  tone={(sector.ladder.failedBoards ?? 0) > 0 ? "green" : ""}
                />
                <Metric
                  label="炸板率"
                  value={sector.ladder.breakRate == null ? "--" : `${fmt(sector.ladder.breakRate * 100, 1)}%`}
                  tone={sector.ladder.breakRate != null && sector.ladder.breakRate > 0.35 ? "green" : ""}
                />
              </div>
              <div className="ladder-levels">
                {(() => {
                  const levels = sector.ladder.levels || [];
                  const ladderQueue: Security[] = levels
                    .flatMap(l => l.stocks)
                    .map(s => ({ code: s.code, name: s.name, secid: s.secid || inferSecid(s.code), assetType: "stock" as const }));
                  return levels.map((level: SectorLadderLevel) => (
                    <div key={level.height}>
                      <b>{level.label}</b>
                      <span>
                        {level.stocks.map((stock: SectorLadderStock) => (
                          <button key={stock.code} onClick={() => onOpenStock({ code: stock.code, name: stock.name, secid: stock.secid || inferSecid(stock.code), assetType: "stock" }, ladderQueue)}>
                            {stock.name}<small>{stock.firstSealTime || "--"} · 开板{stock.openBoardCount ?? 0}</small>
                          </button>
                        ))}
                      </span>
                    </div>
                  ));
                })()}
                {!sector.ladder.levels?.length && <EmptyInline text="当前板块暂无涨停梯队" />}
              </div>
              <div className="ladder-explain">
                今日涨停 {sector.ladder.currentLimitUps} 家，昨日该板块涨停 {sector.ladder.previousLimitUps} 家，
                实际晋级 {sector.ladder.promotedCount} 家；
                {sector.ladder.failedPoolAvailable === false
                  ? "炸板源本次不可用，风险分与炸板率暂停计算，避免把缺失数据误判为零。"
                  : "炸板股单独计入风险，不再用“最新价等于最高价”近似判断。"}
              </div>
            </div>
          )}

          <div className="sector-analysis-grid">
            <div className="panel sector-score-summary">
              <span>当前板块</span><h2>{sector.name}</h2><strong>{sector.score ?? "--"}</strong><em>{sector.state}</em>
              <p>
                板块代码 {sector.code || "--"}。
                {sector.score == null
                  ? (sector.dataCoveragePercent == null
                    ? "该板块名称未在同花顺行业榜中匹配到，请确认板块名或用 6 位板块代码（881xxx）查询；也可在上方搜索框按股票反查所属行业。"
                    : `综合评分暂不可用（覆盖 ${fmt(sector.dataCoveragePercent, 0)}%）；涨幅、成交额、成分明细仍可见。`)
                  : `综合强度 ${sector.score} 分，内部质量 ${fmt(sector.leadershipQualityScore, 0)} 分，证据覆盖 ${fmt(sector.dataCoveragePercent, 0)}%。`}
                {" "}数据源：{sector.dataSource || "--"}；评分用于横向比较，不直接等同于买入信号。
              </p>
              <div className="leader-tags">
                {(sector.leaders || []).slice(0, 8).map((item: SectorMemberItem) => <span key={item.code}>{item.name} <b className={item.changePct == null ? "" : item.changePct > 0 ? "red" : item.changePct < 0 ? "green" : ""}>{item.changePct == null ? "--" : `${item.changePct != null && item.changePct > 0 ? "+" : ""}${fmt(item.changePct)}%`}</b></span>)}
              </div>
            </div>
            <div className="panel comparison-detail">
              <PanelTitle title="完整收益对比" subtitle={`${sector.name} vs ${sector.marketProxy || "全A基准"} / 沪深300`} icon={Activity} />
              <div className="comparison-periods">
                {([1, 3, 5] as const).map((day) => {
                  const key = `r${day}` as const;
                  const sectorReturn = nullableNumber(sector.returns[key]);
                  const hs300Excess = subtractNullable(sectorReturn, sector.benchmarkReturns[key]);
                  const marketExcess = subtractNullable(sectorReturn, sector.allMarketReturns?.[key]);
                  return (
                    <div key={day}>
                      <span>{day} 日板块</span>
                      <b className={sectorReturn == null ? "" : sectorReturn > 0 ? "red" : sectorReturn < 0 ? "green" : ""}>{sectorReturn == null ? "--" : `${sectorReturn > 0 ? "+" : ""}${fmt(sectorReturn)}%`}</b>
                      <small>{sector.marketProxy || "全A基准"} {sector.allMarketReturns?.[key] == null ? "--" : `${fmt(sector.allMarketReturns[key])}%`} · 沪深300 {sector.benchmarkReturns[key] == null ? "--" : `${fmt(sector.benchmarkReturns[key])}%`}</small>
                      <em className={marketExcess == null ? "" : marketExcess > 0 ? "red" : marketExcess < 0 ? "green" : ""}>全市场超额 {marketExcess == null ? "--" : `${marketExcess > 0 ? "+" : ""}${fmt(marketExcess)}%`}</em>
                      <em className={hs300Excess == null ? "" : hs300Excess > 0 ? "red" : hs300Excess < 0 ? "green" : ""}>沪深300超额 {hs300Excess == null ? "--" : `${hs300Excess > 0 ? "+" : ""}${fmt(hs300Excess)}%`}</em>
                    </div>
                  );
                })}
              </div>
              <div className="detail-factor-grid">
                <div><span>板块上涨广度</span><b>{sector.breadth == null ? "--" : `${fmt(sector.breadth * 100, 1)}%`}</b><small>{sector.memberCount ?? "--"} 只成分股内部比较</small></div>
                <div><span>成分股平均涨幅</span><b>{sector.memberAverageReturn == null ? "--" : `${sector.memberAverageReturn > 0 ? "+" : ""}${fmt(sector.memberAverageReturn)}%`}</b><small>相对{marketReturnLabel(sector.marketSnapshot)} {sector.relativeReturn == null ? "--" : `${sector.relativeReturn > 0 ? "+" : ""}${fmt(sector.relativeReturn)}%`}</small></div>
                <div><span>涨停扩散</span><b>{sector.limitUps == null ? "--" : `${sector.limitUps} 家`}</b><small>占全市场涨停池 {sector.poolShare == null ? "--" : `${fmt(sector.poolShare * 100, 1)}%`}</small></div>
                <div><span>成交热度</span><b>{sector.amountHeat == null ? "--" : `${fmt(sector.amountHeat)}x`}</b><small>板块成交额 / 前5日均额</small></div>
                <div><span>五日持续性</span><b>{sector.persistence == null ? "--" : `${fmt(sector.persistence * 100, 0)}%`}</b><small>5日板块指数收涨比率</small></div>
                <div><span>成分平均换手</span><b>{sector.memberAverageTurnover == null ? "--" : `${fmt(sector.memberAverageTurnover)}%`}</b><small>用于识别热度是否过高</small></div>
                <div><span>上涨股成交参与</span><b>{sector.advancingAmountShare == null ? "--" : `${fmt(sector.advancingAmountShare * 100, 1)}%`}</b><small>上涨成分成交额 / 板块总成交额</small></div>
                <div><span>主力净流入广度</span><b>{sector.positiveInflowRatio == null ? "--" : `${fmt(sector.positiveInflowRatio * 100, 1)}%`}</b><small>主力净流入为正的成分占比</small></div>
                <div><span>头部成交集中度</span><b>{sector.top5AmountShare == null ? "--" : `${fmt(sector.top5AmountShare * 100, 1)}%`}</b><small>前5大成交股占比，过高表示少数股独撑</small></div>
                <div><span>成分涨幅中位数</span><b>{sector.medianMemberReturn == null ? "--" : `${sector.medianMemberReturn > 0 ? "+" : ""}${fmt(sector.medianMemberReturn, 2)}%`}</b><small>比平均数更不易被极端龙头扭曲</small></div>
                <div><span>涨跌离散度</span><b>{sector.returnDispersion == null ? "--" : `${fmt(sector.returnDispersion, 2)}%`}</b><small>越低代表板块内部同步性越高</small></div>
                <div><span>内部质量评分</span><b>{fmt(sector.leadershipQualityScore, 0)}</b><small>广度、成交参与、资金、集中度、离散度</small></div>
              </div>
            </div>
            <div className="panel sector-history">
              <PanelTitle title={`${historyWindowLabel}强弱轨迹`} subtitle="上方为每日涨跌，下方为成交额柱" icon={Activity} />
              <div className="bar-chart">
                {sectorHistory.map((day: SectorHistoryPoint, index: number) => (
                  <div key={day.date || index} title={`${day.date || ""} ${day.changePct ?? "--"}%`}>
                    <span className={day.changePct == null ? "" : day.changePct > 0 ? "up" : day.changePct < 0 ? "down" : ""} style={{ height: `${Math.max(6, Math.min(100, Math.abs(day.changePct ?? 0) * 20))}%` }} />
                  </div>
                ))}
              </div>
              <div className="sector-volume-head">
                <span>成交量能</span>
                <b className={sector.amountHeat == null ? "" : sector.amountHeat >= 1 ? "red" : "green"}>
                  当日 / 前5日均额 {sector.amountHeat == null ? "--" : `${fmt(sector.amountHeat)}x`}
                </b>
              </div>
              <div className="sector-volume-chart">
                {sectorHistory.map((day: SectorHistoryPoint, index: number) => {
                  const amount = Number(day.amount || 0);
                  const aboveAverage = averageHistoryAmount > 0 && amount >= averageHistoryAmount;
                  return (
                    <div key={day.date || index} title={`${day.date || ""} · 成交额 ${fmtMoney(amount)}`}>
                      <span
                        className={aboveAverage ? "hot" : "normal"}
                        style={{ height: `${Math.max(5, (amount / maxHistoryAmount) * 100)}%` }}
                      />
                    </div>
                  );
                })}
              </div>
              <div className="sector-volume-legend">
                <span><i className="hot" />高于{historyWindowLabel}均额</span>
                <span><i />低于{historyWindowLabel}均额</span>
              </div>
            </div>
          </div>
        </details>
      )}
      {quickPlanModal}
    </>
  );
}

export { SectorView };
