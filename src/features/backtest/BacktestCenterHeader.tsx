import { useRef, type KeyboardEvent } from "react";
import { BarChart3, Layers3, LineChart } from "lucide-react";

export type BacktestCenterMode = "single" | "portfolio" | "leaderboard";

export const BACKTEST_CENTER_TABS: Array<{ id: BacktestCenterMode; label: string; hint: string; icon: typeof LineChart }> = [
  { id: "single", label: "单股回测", hint: "一只股票的历史买卖", icon: LineChart },
  { id: "portfolio", label: "组合回测", hint: "多只股票共用资金", icon: Layers3 },
  { id: "leaderboard", label: "策略实测榜", hint: "全市场看哪个策略灵", icon: BarChart3 }
];

/** 「回测验证」页头：三种回测方式做成页签，取代各子页里互相跳转的按钮。 */
export default function BacktestCenterHeader({ active, onSwitch }: {
  active: BacktestCenterMode;
  onSwitch: (mode: BacktestCenterMode) => void;
}) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = BACKTEST_CENTER_TABS.findIndex(tab => tab.id === active);
    if (index < 0) return;
    let next: number | null = null;
    if (event.key === "ArrowRight") next = (index + 1) % BACKTEST_CENTER_TABS.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + BACKTEST_CENTER_TABS.length) % BACKTEST_CENTER_TABS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = BACKTEST_CENTER_TABS.length - 1;
    if (next === null) return;
    event.preventDefault();
    onSwitch(BACKTEST_CENTER_TABS[next]!.id);
    tabRefs.current[next]?.focus();
  };
  return (
    <header className="selection-hub-head backtest-center-head">
      <h1>回测验证</h1>
      <div className="selection-hub-tabs" role="tablist" aria-label="回测方式" onKeyDown={onKeyDown}>
        {BACKTEST_CENTER_TABS.map((tab, index) => (
          <button
            key={tab.id}
            ref={node => { tabRefs.current[index] = node; }}
            type="button"
            role="tab"
            aria-selected={active === tab.id}
            tabIndex={active === tab.id ? 0 : -1}
            className={active === tab.id ? "active" : ""}
            data-backtest-leaderboard-entry={tab.id === "leaderboard" ? true : undefined}
            onClick={() => { if (active !== tab.id) onSwitch(tab.id); }}
          >
            <tab.icon size={15} aria-hidden="true" />
            <span>{tab.label}</span>
            <small>{tab.hint}</small>
          </button>
        ))}
      </div>
    </header>
  );
}
