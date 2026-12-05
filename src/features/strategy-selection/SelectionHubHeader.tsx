import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Bot, ChevronRight, Filter, Target, Trophy } from "lucide-react";
import type { StrategyLeaderboardReport } from "../../shared/ipc-contract";

/** 「选股」页的三种找股方式；对应三个路由，切页签就是切路由（地址、返回按钮、保活都沿用原来的）。 */
export type SelectionHubTab = "signals" | "ai-picks" | "factors";

export const SELECTION_HUB_TABS: Array<{ id: SelectionHubTab; label: string; hint: string; icon: typeof Target }> = [
  { id: "signals", label: "策略选股", hint: "按规则扫全市场", icon: Target },
  { id: "ai-picks", label: "AI 选股", hint: "让 AI 给候选打分", icon: Bot },
  { id: "factors", label: "多因子选股", hint: "业绩 · 估值 · 量价", icon: Filter }
];

type BestStrategy = { name: string; win: number | null; avg: number | null; horizon: number } | null;

// 实测榜在多个页面之间共享：切页时先用上次结果避免闪烁，超过 30 秒再静默更新。
const CACHE_TTL_MS = 30_000;
const EMPTY_CACHE_TTL_MS = 10_000;
let bestCache: { value: BestStrategy; at: number } | undefined;
const bestListeners = new Set<(next: BestStrategy) => void>();

export function bestStrategyFromLeaderboard(report: StrategyLeaderboardReport | null | undefined): BestStrategy {
  if (!report || !Array.isArray(report.strategies) || !report.strategies.length) return null;
  const h = String(report.primaryHorizon ?? 5);
  const top = report.strategies
    .filter(row => !["insufficient", "weak", "behind"].includes(row.verdict?.level || ""))
    .map(row => {
      const stat = row.horizons?.[h];
      const edge = stat?.dayWeightedEdge ?? stat?.edgeVsBaseline ?? NaN;
      return { row, stat, edge };
    })
    .filter(x => x.stat && Number.isFinite(x.edge) && (!x.row.verdict || x.edge > 0))
    .sort((a, b) => b.edge - a.edge)[0];
  if (!top) return null;
  return { name: top.row.name, win: top.stat!.winRate ?? null, avg: top.stat!.averageReturn ?? null, horizon: Number(h) };
}

export function primeSelectionHubCache(report: StrategyLeaderboardReport | null | undefined) {
  const next = bestStrategyFromLeaderboard(report);
  bestCache = { value: next, at: Date.now() };
  bestListeners.forEach(fn => fn(next));
}

const pct = (v: number | null | undefined, signed = false) =>
  v === null || v === undefined || !Number.isFinite(v) ? "--" : `${signed && v > 0 ? "+" : ""}${v.toFixed(1)}%`;

/**
 * 「选股」页头：一个标题 + 三个页签（策略选股 / AI 选股 / 多因子选股），右侧一句话给出回测里当前最有效的策略。
 * 取代原来压在页面顶部的三步大卡片——找股票的地方只留找股票需要的东西。
 */
export default function SelectionHubHeader({ active, onSwitch, onOpenLeaderboard }: {
  active: SelectionHubTab;
  onSwitch: (tab: SelectionHubTab) => void;
  onOpenLeaderboard?: (() => void) | undefined;
}) {
  const [best, setBest] = useState<BestStrategy | undefined>(bestCache?.value);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    const sub = (next: BestStrategy) => setBest(next);
    bestListeners.add(sub);
    return () => { bestListeners.delete(sub); };
  }, []);

  useEffect(() => {
    const api = typeof window !== "undefined" ? window.stockApi : undefined;
    const ttl = bestCache?.value ? CACHE_TTL_MS : EMPTY_CACHE_TTL_MS;
    if (bestCache && Date.now() - bestCache.at <= ttl) return;
    if (typeof api?.getStrategyLeaderboard !== "function") return;
    let alive = true;
    // cachedOnly 只读已有榜单，没有就返回 null，绝不在这里启动几分钟的全市场回放。
    void api.getStrategyLeaderboard({ cachedOnly: true })
      .then(value => (value && !value.statusOnly ? value : null))
      .then(value => {
        const next = bestStrategyFromLeaderboard(value);
        bestCache = { value: next, at: Date.now() };
        if (alive) setBest(next);
      })
      .catch(() => { if (alive && !bestCache) setBest(null); });
    return () => { alive = false; };
  }, [active]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = SELECTION_HUB_TABS.findIndex(tab => tab.id === active);
    if (index < 0) return;
    let next: number | null = null;
    if (event.key === "ArrowRight") next = (index + 1) % SELECTION_HUB_TABS.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + SELECTION_HUB_TABS.length) % SELECTION_HUB_TABS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = SELECTION_HUB_TABS.length - 1;
    if (next === null) return;
    event.preventDefault();
    onSwitch(SELECTION_HUB_TABS[next]!.id);
    tabRefs.current[next]?.focus();
  };

  return (
    <header className="selection-hub-head">
      <h1>选股</h1>
      <div className="selection-hub-tabs" role="tablist" aria-label="选股方式" onKeyDown={onKeyDown}>
        {SELECTION_HUB_TABS.map((tab, index) => (
          <button
            key={tab.id}
            ref={node => { tabRefs.current[index] = node; }}
            type="button"
            role="tab"
            aria-selected={active === tab.id}
            tabIndex={active === tab.id ? 0 : -1}
            className={active === tab.id ? "active" : ""}
            onClick={() => { if (active !== tab.id) onSwitch(tab.id); }}
          >
            <tab.icon size={15} aria-hidden="true" />
            <span>{tab.label}</span>
            <small>{tab.hint}</small>
          </button>
        ))}
      </div>
      {best && onOpenLeaderboard && (
        <button type="button" className="selection-hub-best" onClick={onOpenLeaderboard} title="回测验证 · 策略实测榜">
          <Trophy size={14} aria-hidden="true" />
          <span>回测最有效</span>
          <b>{best.name}</b>
          <small>{best.horizon} 日胜率 {pct(best.win)} · 平均 <em className={(best.avg ?? 0) >= 0 ? "rise" : "fall"}>{pct(best.avg, true)}</em></small>
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      )}
    </header>
  );
}

/** 测试用：清掉模块级缓存。 */
export function resetSelectionHubCache() { bestCache = undefined; }
