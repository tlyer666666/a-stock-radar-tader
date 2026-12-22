import { memo, useCallback, useEffect, useLayoutEffect, useId, useMemo, useRef, useState, type PointerEvent } from 'react';
import { Activity, Bookmark, BookmarkCheck, MessagesSquare, Search, Sparkles } from 'lucide-react';
import QuickPlanModal, { usePlannedCodes, type QuickPlanTarget } from '../../components/QuickPlanModal';
import StockRowActions from '../../components/StockRowActions';
import { canOpenAgent, openAgentWithPrompt } from '../ai-agent/agentModel';
import { PanelTitle } from '../../components/terminal/TerminalPrimitives';
import { fmt, fmtMoney, nullableNumber } from '../../domain/formatters';
import { shanghaiDateTag } from '../../dateUtils';
import { inferSecid } from '../../domain/securityIdentifiers';
import { loadSafeLocalJson, saveSafeLocalJson } from '../../safeStorage';
import { useLimitSeals } from './useLimitSeals';
import { formatSealAmount, type LimitSealRecord } from './limitSealModel';
import { LIMIT_COLUMNS, limitPoolWindow, limitUpMarketAnalysis, normalizeColumnPreferences, selectLimitUpRows, type LimitPoolSort, type LimitUpStock } from './limitUpPoolModel';

const STORAGE_KEY = 'a-stock-radar:limit-pool-columns:v4';
const LEGACY_STORAGE_KEY = 'a-stock-radar:limit-pool-columns:v3';
const isColumnPrefsRecord = (value: unknown): boolean => value !== null && typeof value === 'object' && !Array.isArray(value);
/** v4 起「封单额」「封板状态」默认显示（实时刷新）；老用户的列设置迁移时补上这两列。 */
function loadColumnPreferences() {
  const current = loadSafeLocalJson<{ visible?: unknown; widths?: unknown } | null>(STORAGE_KEY, null, isColumnPrefsRecord);
  if (current) return normalizeColumnPreferences(current);
  const legacy = loadSafeLocalJson<{ visible?: unknown; widths?: unknown } | null>(LEGACY_STORAGE_KEY, null, isColumnPrefsRecord);
  if (legacy && Array.isArray(legacy.visible)) return normalizeColumnPreferences({ ...legacy, visible: [...legacy.visible, 'sealedAmount', 'status'] });
  return normalizeColumnPreferences(null);
}

function buildLimitUpAiPrompt(item: LimitUpStock, dataDate?: string): string {
  const boards = nullableNumber(item.consecutiveBoards);
  const openBoards = nullableNumber(item.openBoardCount);
  const boardText = boards !== null && boards > 1 ? `${boards}连板涨停` : '首板涨停';
  const sealDetail = [
    item.firstSealTime ? `首封 ${item.firstSealTime}` : '',
    openBoards !== null ? `开板 ${openBoards} 次` : '',
    item.liveSealLabel ? `实时状态 ${item.liveSealLabel}` : ''
  ].filter(Boolean).join('，');
  return `${item.name}（${item.code}）${dataDate ? `在 ${dataDate} ` : ''}${boardText}${sealDetail ? `（${sealDetail}）` : ''}${item.limitReason ? `，涨停原因：${item.limitReason}` : ''}。请结合封单强度、换手率、板块梯队地位与上方筹码结构，评估封板成色、次日溢价预期及分歧接力/止盈纪律。`;
}

/** 把实时封单合并进涨停池行：封单额、封单/流通、现价、涨幅用实时值；炸板时封单额为空（不是 0）。跨日盘前展示上日涨停池时不覆盖今日竞价态。 */
function withLiveSeal(item: LimitUpStock, live: LimitSealRecord | undefined, poolDataDate?: string): LimitUpStock {
  if (!live) return item;
  if (poolDataDate && live.quoteDate && live.quoteDate !== poolDataDate) return item;
  const nextLatest = live.latest ?? item.latest;
  const nextChangePct = live.changePct ?? item.changePct;
  const nextSealedAmount = live.status === 'sealed' || live.status === 'contested' ? live.sealAmount : null;
  const nextSealFloatRatio = live.status === 'sealed' || live.status === 'contested' ? live.sealFloatRatio : null;
  if (
    Object.is(item.latest, nextLatest)
    && Object.is(item.changePct, nextChangePct)
    && Object.is(item.sealedAmount, nextSealedAmount)
    && Object.is(item.sealFloatRatio, nextSealFloatRatio)
    && item.liveSealStatus === live.status
    && item.liveSealLabel === live.statusLabel
    && Object.is(item.liveSealChange1mPct, live.change1mPct)
  ) {
    return item;
  }
  return {
    ...item,
    latest: nextLatest,
    changePct: nextChangePct,
    sealedAmount: nextSealedAmount,
    sealFloatRatio: nextSealFloatRatio,
    liveSealStatus: live.status,
    liveSealLabel: live.statusLabel,
    liveSealChange1mPct: live.change1mPct
  };
}
const limitAnalysisMemo = new WeakMap<LimitUpStock, ReturnType<typeof limitUpMarketAnalysis>>();
function cachedLimitAnalysis(item: LimitUpStock) {
  let hit = limitAnalysisMemo.get(item);
  if (!hit) {
    hit = limitUpMarketAnalysis(item);
    limitAnalysisMemo.set(item, hit);
  }
  return hit;
}
const percent = (value: unknown, signed = false) => {
  const n = nullableNumber(value);
  return n === null ? '--' : `${signed && n > 0 ? '+' : ''}${fmt(n)}%`;
};

const SHRINKABLE_LIMIT_COLUMNS = new Set(['name', 'quality', 'industry', 'limitReason', 'status']);
/** 所有单元格单行显示（折行会让行高参差、第二行被截）；文字列放不下时省略，悬停看全文。 */
const TITLE_LIMIT_COLUMNS = new Set(['name', 'quality', 'status', 'industry', 'limitReason']);
/**
 * 按内容定的最小宽度（含左右内边距），保证「10.25%」「1860.78万」「11.80%」「强势封板 · 100分」、
 * 五个字的股票名不被截断、不换行（2026-11-06 实机问题）；放不下时整表横向滚动，「操作」列固定在右侧。
 */
const CONTENT_MIN_WIDTH: Record<string, number> = { name: 84, latest: 60, changePct: 66, turnover: 66, amount: 88, firstSealTime: 76, sealFloatRatio: 70, quality: 114, sealedAmount: 88, status: 72 };
// 数字列内容短，可再收窄 15%。
const COMPACT_LIMIT_COLUMNS = new Set(['latest', 'turnover', 'amount', 'firstSealTime', 'lastSealTime', 'openBoardCount', 'consecutiveBoards']);

export type LimitPoolSlice = 'all' | 'multi' | 'first' | 'elastic' | 'diverged';

const ELASTIC_BOARD_CODE = /^(?:30[012]\d{3}|68[89]\d{3}|(?:43|83|87|88)\d{4}|920\d{3})$/;

/** 盘中盯涨停池最常用的五种切片：全部 / 连板晋级 / 首板发酵 / 20·30cm 弹性 / 分歧炸板。 */
export function filterLimitPoolSlice(items: LimitUpStock[], slice: LimitPoolSlice): LimitUpStock[] {
  if (slice === 'all') return items;
  return items.filter(item => {
    const boards = nullableNumber(item.consecutiveBoards);
    if (slice === 'multi') return boards !== null && boards >= 2;
    if (slice === 'first') return boards === 1;
    if (slice === 'elastic') return ELASTIC_BOARD_CODE.test(String(item.code || ''));
    if (slice === 'diverged') {
      const opens = nullableNumber(item.openBoardCount);
      return item.liveSealStatus === 'broken' || item.liveSealStatus === 'contested' || (opens !== null && opens > 0);
    }
    return true;
  });
}

/** 聚合当前涨停列表里的风口行业（默认 ≥2 只涨停才算成团风口，按涨停家数降序最多 8 个）。 */
export function summarizeHotLimitIndustries(items: LimitUpStock[], minCount = 2, maxItems = 8): Array<{ industry: string; count: number }> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const industry = String(item.industry || '').trim();
    if (!industry || industry === '未分类' || industry === '--') continue;
    counts.set(industry, (counts.get(industry) || 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, count]) => count >= minCount)
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0], 'zh-CN'))
    .slice(0, maxItems)
    .map(([industry, count]) => ({ industry, count }));
}

export default memo(function LimitUpPool({
  items: snapshotItems,
  meta,
  live = true,
  onOpen,
  onAdd,
  isFavorite,
  onToggleFavorite,
  onAddFavorite,
  onOpenMonitor,
  onShowToast
}: {
  items: LimitUpStock[];
  meta?: { dataDate?: string } | null;
  live?: boolean | undefined;
  onOpen: (stock: LimitUpStock, queue?: Security[]) => void;
  onAdd: (stock: LimitUpStock) => void;
  /** 已在自选里的股票显示「已自选」，不会再点一次就取消。 */
  isFavorite?: ((code: string) => boolean) | undefined;
  onToggleFavorite?: ((security: Security) => void) | undefined;
  onAddFavorite?: ((security: Security) => void) | undefined;
  onOpenMonitor?: ((security: Security) => void) | undefined;
  onShowToast?: ((message: string) => void) | undefined;
}) {
  const [query, setQuery] = useState('');
  const [slice, setSlice] = useState<LimitPoolSlice>('all');
  const [sort, setSort] = useState<LimitPoolSort>({ key: 'changePct', direction: 'desc' });
  const [preferences, setPreferences] = useState(loadColumnPreferences);
  // 实时封单：订阅当日涨停池（最多 300 只），封单一变就更新封单额、封单/流通和封板状态；盘前/休市展示上日涨停池时不叠加今日盘前报价。
  const poolDataDate = String(meta?.dataDate || '').trim();
  const isTodayPool = !poolDataDate || poolDataDate === shanghaiDateTag();
  const poolCodes = useMemo(() => snapshotItems.map(item => item.code), [snapshotItems]);
  const { records: liveSeals, lastTickAt: sealTickAt } = useLimitSeals(poolCodes, { owner: 'pool', enabled: live && isTodayPool });
  const hasLiveSeal = sealTickAt > 0;
  const prevItemsRef = useRef<LimitUpStock[]>([]);
  const items = useMemo(() => {
    const next = snapshotItems.map(item => withLiveSeal(item, liveSeals[item.code], poolDataDate));
    const prev = prevItemsRef.current;
    if (prev.length === next.length && prev.every((item, idx) => Object.is(item, next[idx]))) return prev;
    prevItemsRef.current = next;
    return next;
  }, [snapshotItems, liveSeals, poolDataDate]);
  const brokenCount = useMemo(() => {
    const active = new Set(poolCodes);
    return Object.values(liveSeals).filter(seal => seal.status === 'broken' && active.has(seal.code)).length;
  }, [liveSeals, poolCodes]);
  const [selectedCode, setSelectedCode] = useState('');
  const [storageError, setStorageError] = useState(false);
  const [planTarget, setPlanTarget] = useState<QuickPlanTarget | null>(null);
  const [plannedCodes, setPlannedCodes] = usePlannedCodes();
  const grid = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const rowHeightRef = useRef(28);
  const [viewport, setViewport] = useState({top: 0, height: 480, rowHeight: 28});
  const measureViewport = useCallback(() => {
    const node = scroll.current;
    if (!node) return;
    const measuredRowHeight = head.current?.getBoundingClientRect().height || 28;
    rowHeightRef.current = measuredRowHeight;
    const box = { top: node.scrollTop, height: node.clientHeight, rowHeight: measuredRowHeight };
    setViewport(previous => previous.top === box.top && previous.height === box.height && previous.rowHeight === box.rowHeight ? previous : box);
  }, []);
  const handleScroll = useCallback(() => {
    const node = scroll.current;
    if (!node) return;
    const top = node.scrollTop;
    const height = node.clientHeight;
    const rowHeight = rowHeightRef.current;
    setViewport(previous => previous.top === top && previous.height === height && previous.rowHeight === rowHeight ? previous : { top, height, rowHeight });
  }, []);
  const hasItems = items.length > 0;
  useLayoutEffect(() => {
    if (!scroll.current || !head.current) return;
    const observer = new ResizeObserver(measureViewport);
    observer.observe(scroll.current);
    observer.observe(head.current);
    measureViewport();
    return () => observer.disconnect();
  }, [hasItems, measureViewport]);
  const resize = useRef<{ key: string; start: number; width: number } | null>(null);
  const latestPreferences = useRef(preferences);
  const rowPrefix = useId();
  const sliceCounts = useMemo(() => {
    let multi = 0;
    let first = 0;
    let elastic = 0;
    let diverged = 0;
    for (const item of items) {
      const boards = nullableNumber(item.consecutiveBoards);
      if (boards !== null && boards >= 2) multi += 1;
      else if (boards === 1) first += 1;
      if (ELASTIC_BOARD_CODE.test(String(item.code || ''))) elastic += 1;
      const opens = nullableNumber(item.openBoardCount);
      if (item.liveSealStatus === 'broken' || item.liveSealStatus === 'contested' || (opens !== null && opens > 0)) {
        diverged += 1;
      }
    }
    return { multi, first, elastic, diverged };
  }, [items]);
  const slicedItems = useMemo(() => filterLimitPoolSlice(items, slice), [items, slice]);
  const hotIndustries = useMemo(() => summarizeHotLimitIndustries(slicedItems), [slicedItems]);
  const insights = useMemo(() => new Map(items.map(item => [item.code, cachedLimitAnalysis(item)])), [items]);
  const { filtered, visible } = useMemo(() => selectLimitUpRows(slicedItems, { query, sort, insights }), [slicedItems, query, sort, insights]);
  const visibleQueue = useMemo<Security[]>(() => visible.map(row => ({
    code: row.code,
    name: row.name,
    secid: row.secid || inferSecid(row.code),
    assetType: 'stock'
  })), [visible]);
  const columns = useMemo(() => LIMIT_COLUMNS.filter(column => preferences.visible.includes(column.key)), [preferences.visible]);
  const windowRows = limitPoolWindow(visible.length, viewport.top, viewport.height, viewport.rowHeight);
  const selected = visible.find(item => item.code === selectedCode) || visible[0];
  const selectedIndex = visible.indexOf(selected!);
  const mountedSelection = selectedIndex >= windowRows.start && selectedIndex < windowRows.end;
  const selectIndex = (index: number) => {
    const item = visible[index], node = scroll.current;
    if (!item || !node) return;
    const top = index * viewport.rowHeight;
    const bottom = top + viewport.rowHeight * 2; // Keep the sticky header above the selected row.
    if (top < node.scrollTop) node.scrollTop = top;
    else if (bottom > node.scrollTop + node.clientHeight) node.scrollTop = bottom - node.clientHeight;
    measureViewport(); setSelectedCode(item.code);
  };
  useEffect(() => {
    latestPreferences.current = preferences;
    const timer = window.setTimeout(() => setStorageError(!saveSafeLocalJson(STORAGE_KEY, preferences)), 250);
    return () => window.clearTimeout(timer);
  }, [preferences]);
  useEffect(() => () => { saveSafeLocalJson(STORAGE_KEY, latestPreferences.current); }, []);


  const widthFor = (key: string) => preferences.widths[key] ?? LIMIT_COLUMNS.find(column => column.key === key)?.width ?? 80;
  const setWidth = (key: string, width: number) => setPreferences(current => normalizeColumnPreferences({ ...current, widths: { ...current.widths, [key]: width } }));
  const beginResize = (event: PointerEvent<HTMLSpanElement>, key: string) => {
    if (event.button !== 0) return;
    event.preventDefault(); event.stopPropagation();
    resize.current = { key, start: event.clientX, width: widthFor(key) };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const endResize = (event: PointerEvent<HTMLSpanElement>) => {
    resize.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  // 1.6.47：各列按设定宽度成比例伸缩（最窄到 82%），常见窗口宽度下「操作」列不再被截掉；更窄时才出现横向滚动。
  // 数字列保持设定宽度；名称、质量、板块等文字列最窄到 70%（单行，放不下省略），且不小于 CONTENT_MIN_WIDTH。
  const minColumn = (key: string) => Math.max(CONTENT_MIN_WIDTH[key] ?? 0, SHRINKABLE_LIMIT_COLUMNS.has(key) ? Math.max(56, Math.round(widthFor(key) * 0.7))
    : COMPACT_LIMIT_COLUMNS.has(key) ? Math.max(44, Math.round(widthFor(key) * 0.85)) : widthFor(key));
  const actionColWidth = onOpenMonitor || onToggleFavorite || onAddFavorite ? 272 : 208;
  const template = [...columns.map(column => `minmax(${minColumn(column.key)}px, ${widthFor(column.key)}fr)`), `${actionColWidth}px`].join(' ');
  const minWidth = columns.reduce((sum, column) => sum + minColumn(column.key), actionColWidth);
  const cell = (item: LimitUpStock, key: string) => {
    const insight = insights.get(item.code)!;
    const value = nullableNumber(item[key]);
    switch (key) {
      case 'code': case 'name': return <button className="limit-stock-link" onClick={() => onOpen(item, visibleQueue)}>{String(item[key] || '--')}</button>;
      case 'latest': return fmt(value);
      case 'changePct': return <em className={value === null || value === 0 ? '' : value > 0 ? 'up' : 'down'}>{percent(value, true)}</em>;
      case 'turnover': return percent(value);
      case 'sealFloatRatio': return percent(value === null ? null : value * 100);
      case 'amount': return value === null ? '--' : fmtMoney(value);
      case 'sealedAmount': {
        if (item.liveSealStatus === 'broken') return <em className="seal-cell broken">炸板</em>;
        const change = nullableNumber(item.liveSealChange1mPct);
        const arrow = change !== null && change <= -10 ? <i className="seal-arrow down" title={`1 分钟 ${change.toFixed(0)}%`}>▼</i> : change !== null && change >= 10 ? <i className="seal-arrow up" title={`1 分钟 +${change.toFixed(0)}%`}>▲</i> : null;
        return value === null ? '--' : <span className="seal-cell">{item.liveSealStatus ? formatSealAmount(value) : fmtMoney(value)}{arrow}</span>;
      }
      case 'consecutiveBoards': return value === null || value <= 0 ? '--' : <b className={`board-tag ${value >= 3 ? 'high' : ''}`}>{value === 1 ? '首板' : `${value}板`}</b>;
      case 'quality': return insight.qualityScore === null ? `${insight.state} · ${insight.coreFieldCount}/3` : `${insight.state} · ${insight.qualityScore}分`;
      case 'status': return item.liveSealLabel ? <em className={`seal-cell status-${String(item.liveSealStatus)}`}>{String(item.liveSealLabel)}</em> : insight.state;
      case 'openBoardCount': return value === null ? '--' : value;
      default: return String(item[key] || '--');
    }
  };
  const cellTitle = (item: LimitUpStock, key: string) => {
    const insight = insights.get(item.code)!;
    if (key === 'quality') return insight.qualityScore === null ? `${insight.state} · 核心字段 ${insight.coreFieldCount}/3` : `${insight.state} · ${insight.qualityScore}分`;
    if (key === 'status') return item.liveSealLabel ? `${String(item.liveSealLabel)}（实时） · 质量：${insight.state}` : insight.state;
    return String(item[key] || '');
  };
  if (!items.length) return null;
  return <section className="panel discover-panel discover-panel-top compact-limit-pool">
    <PanelTitle title="涨停池" subtitle={`${meta?.dataDate ? `完整涨停名单 · 数据日 ${meta.dataDate}` : '最近交易日完整涨停名单'}${hasLiveSeal ? ' · 封单：同花顺涨停池实时' : ''}`} icon={Sparkles} badge={`${items.length} 只${brokenCount > 0 ? ` · 炸板 ${brokenCount}` : ''}`} />
    <div className="limit-pool-tools">
      <label className="limit-pool-search"><Search size={14} /><input aria-label="筛选涨停池" value={query} onChange={event => {setQuery(event.target.value); if (scroll.current) scroll.current.scrollTop = 0;}} placeholder="筛选股票、代码、板块或原因" />{query && <button aria-label="清除涨停池筛选" onClick={() => { setQuery(''); if (scroll.current) { scroll.current.scrollTop = 0; measureViewport(); } }}>×</button>}</label>
      <div className="limit-pool-slices" role="group" aria-label="涨停池快捷筛选">
        {([
          ['all', '全部', items.length],
          ['multi', '连板', sliceCounts.multi],
          ['first', '首板', sliceCounts.first],
          ['elastic', '20/30cm', sliceCounts.elastic],
          ['diverged', '分歧/炸板', sliceCounts.diverged]
        ] as const).map(([id, label, count]) => (
          <button
            key={id}
            type="button"
            aria-pressed={slice === id}
            className={slice === id ? 'active' : ''}
            onClick={() => { setSlice(id); if (scroll.current) { scroll.current.scrollTop = 0; measureViewport(); } }}
          >
            {label}
            {id !== 'all' && <small>{count}</small>}
          </button>
        ))}
      </div>
      <span className="limit-keyboard-hint" title={`↑↓ / Home / End 选择 · 回车打开${canOpenAgent() ? ' · Shift+回车问AI' : ''}`}>{query.trim() || slice !== 'all' ? `匹配 ${filtered.length}` : `显示 ${visible.length}`} / {items.length} 只</span>
      {selected && canOpenAgent() && (
        <button
          type="button"
          className="secondary-btn"
          title={`让 AI 评估 ${selected.name}（${selected.code}）的封板成色与次日溢价`}
          onClick={() => openAgentWithPrompt({ code: selected.code, name: selected.name }, buildLimitUpAiPrompt(selected, meta?.dataDate), { title: `涨停诊断 · ${selected.name}` })}
        >
          <MessagesSquare size={13} />问 AI · {selected.name}
        </button>
      )}
      <details className="limit-columns-settings" onKeyDown={event => {
        if (event.key !== 'Escape' || !event.currentTarget.open) return;
        event.preventDefault(); event.currentTarget.open = false;
        event.currentTarget.querySelector('summary')?.focus();
      }}><summary>列设置</summary><div className="limit-columns-panel" role="group" aria-label="列显示设置">
        {LIMIT_COLUMNS.map(column => <label key={column.key}><input type="checkbox" checked={preferences.visible.includes(column.key)} disabled={['code', 'name'].includes(column.key)} onChange={() => setPreferences(current => normalizeColumnPreferences({ ...current, visible: current.visible.includes(column.key) ? current.visible.filter(key => key !== column.key) : [...current.visible, column.key] }))} />{column.label}</label>)}
        <button className="secondary-btn" onClick={() => setPreferences(normalizeColumnPreferences(null))}>恢复默认列设置</button>
      </div></details>
      {storageError && <small role="status">列设置未能保存，当前会话仍可使用。</small>}
    </div>
    {hotIndustries.length > 0 && (
      <div className="limit-pool-hot-sectors" role="group" aria-label="涨停风口板块快捷筛选">
        <span className="limit-hot-sectors-label">涨停风口</span>
        {hotIndustries.map(({ industry, count }) => {
          const active = query.trim() === industry;
          return (
            <button
              key={industry}
              type="button"
              aria-pressed={active}
              className={active ? 'active' : ''}
              title={active ? `点击取消「${industry}」筛选` : `筛选「${industry}」涨停股（${count}只）`}
              onClick={() => {
                setQuery(active ? '' : industry);
                if (scroll.current) {
                  scroll.current.scrollTop = 0;
                  measureViewport();
                }
              }}
            >
              {industry}
              <small>{count}</small>
            </button>
          );
        })}
      </div>
    )}
    <div className="limit-grid-scroll" ref={scroll} onScroll={handleScroll}>
      <div className="limit-analysis-table compact-limit-grid" ref={grid} tabIndex={0} role="grid" aria-label="涨停池表格：方向键选择，回车打开个股复盘" aria-rowcount={filtered.length + 1} aria-colcount={columns.length + 1} aria-activedescendant={selected && mountedSelection ? `${rowPrefix}-${selected.code}` : undefined} style={{ minWidth }} onKeyDown={event => {
        if (event.target !== event.currentTarget || !visible.length) return;
        const index = mountedSelection ? selectedIndex : Math.min(visible.length - 1, Math.floor(viewport.top / viewport.rowHeight));
        const next = event.key === 'ArrowDown' ? Math.min(index + 1, visible.length - 1) : event.key === 'ArrowUp' ? Math.max(index - 1, 0) : event.key === 'Home' ? 0 : event.key === 'End' ? visible.length - 1 : null;
        if (next !== null) { event.preventDefault(); selectIndex(next); }
        else if (event.key === 'Enter' && visible[index]) {
          event.preventDefault();
          const target = visible[index]!;
          if (event.shiftKey && canOpenAgent()) {
            openAgentWithPrompt({ code: target.code, name: target.name }, buildLimitUpAiPrompt(target, meta?.dataDate), { title: `涨停诊断 · ${target.name}` });
          } else {
            onOpen(target, visibleQueue);
          }
        }
      }}>
        <div className="limit-analysis-row limit-analysis-head" ref={head} role="row" style={{ gridTemplateColumns: template }}>
          {columns.map(column => <div role="columnheader" className={'numeric' in column ? 'num' : ''} key={column.key} aria-sort={sort.key === column.key ? sort.direction === 'asc' ? 'ascending' : 'descending' : 'none'}>
            <button onClick={() => setSort(current => ({ key: column.key, direction: current.key === column.key && current.direction === 'desc' ? 'asc' : 'desc' }))}>{column.label}{sort.key === column.key ? sort.direction === 'asc' ? ' ▴' : ' ▾' : ''}</button>
            <span className="limit-column-resize" role="separator" aria-orientation="vertical" aria-label={`调整${column.label}列宽`} aria-valuemin={48} aria-valuemax={480} aria-valuenow={widthFor(column.key)} tabIndex={0} onPointerDown={event => beginResize(event, column.key)} onPointerMove={event => { if (resize.current?.key === column.key) setWidth(column.key, resize.current.width + event.clientX - resize.current.start); }} onPointerUp={endResize} onPointerCancel={endResize} onLostPointerCapture={() => { resize.current = null; }} onDoubleClick={() => setWidth(column.key, column.width)} onKeyDown={event => { if (['ArrowLeft', 'ArrowRight', 'Home'].includes(event.key)) { event.preventDefault(); setWidth(column.key, event.key === 'Home' ? column.width : widthFor(column.key) + (event.key === 'ArrowRight' ? 8 : -8)); } }} />
          </div>)}<div role="columnheader">操作</div>
        </div>
        {windowRows.start > 0 && <div aria-hidden="true" style={{height: windowRows.start * viewport.rowHeight}} />}
        {visible.slice(windowRows.start, windowRows.end).map((item, index) => {
          const fav = Boolean(isFavorite?.(item.code));
          const sec: Security = {
            code: item.code,
            name: item.name,
            secid: item.secid || inferSecid(item.code),
            assetType: 'stock'
          };
          const handleFav = onToggleFavorite ?? (onAddFavorite ? (s: Security) => {
            if (!isFavorite?.(s.code)) onAddFavorite(s);
          } : undefined);
          return <div key={item.code} id={`${rowPrefix}-${item.code}`} role="row" aria-rowindex={windowRows.start + index + 2} aria-selected={selected?.code === item.code} className="limit-analysis-row" style={{ gridTemplateColumns: template }} onClick={event => { setSelectedCode(item.code); if (!(event.target as HTMLElement).closest('button')) grid.current?.focus({ preventScroll: true }); }} onDoubleClick={event => { if (!(event.target as HTMLElement).closest('button')) onOpen(item, visibleQueue); }}>
            {columns.map(column => <div role="gridcell" key={column.key} className={('numeric' in column) ? 'num' : undefined} title={TITLE_LIMIT_COLUMNS.has(column.key) ? cellTitle(item, column.key) : undefined}>{cell(item, column.key)}</div>)}
            <div role="gridcell" className="limit-row-actions">
              <button className="table-action" aria-label={`分析${item.name}`} onClick={() => onOpen(item, visibleQueue)}><Activity size={12} />分析</button>
              {!handleFav && (fav ? <button className="table-action" disabled aria-label={`${item.name}已在自选`} title="已在自选监控"><BookmarkCheck size={12} />已自选</button>
                : <button className="table-action" aria-label={`加入自选 ${item.name}`} title="加入自选监控" onClick={() => onAdd(item)}><Bookmark size={12} />+自选</button>)}
              <StockRowActions
                security={sec}
                isFavorite={fav}
                isPlanned={plannedCodes.has(item.code)}
                onToggleFavorite={handleFav}
                onOpenMonitor={onOpenMonitor}
                onAddPlan={() => setPlanTarget({
                  code: item.code,
                  name: item.name,
                  secid: sec.secid,
                  referencePrice: nullableNumber(item.latest),
                  asOf: meta?.dataDate,
                  source: '涨停池',
                  defaultNote: [
                    typeof item.consecutiveBoards === 'number' && item.consecutiveBoards > 1 ? `${item.consecutiveBoards}连板` : '首板涨停',
                    item.limitReason ? String(item.limitReason) : ''
                  ].filter(Boolean).join(' · ')
                })}
                compact
              />
            </div>
          </div>;
        })}
        {windowRows.end < visible.length && <div aria-hidden="true" style={{height: (visible.length - windowRows.end) * viewport.rowHeight}} />}
        {!visible.length && <div className="empty-inline">没有匹配的涨停股。</div>}
      </div>
    </div>
    <QuickPlanModal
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
  </section>;
});
