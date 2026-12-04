import type { WorkspaceView } from "./workspaceView";

/** Stable route IDs are also used by saved navigation state. */
export function simpleAnalysisOrigin(view: WorkspaceView): { view: WorkspaceView; label: string } | null {
  const labels: Partial<Record<WorkspaceView, string>> = {
    "trend-screener": "返回策略选股",
    "previous-limit-up-failed": "返回炸板观察",
    favorites: "返回自选监控",
    holdings: "返回持仓股",
    sectors: "返回板块强度",
    beijing: "返回北交所",
    bonds: "返回可转债",
    signals: "返回策略选股",
    "ai-picks": "返回 AI 选股",
    factors: "返回多因子选股",
    "ai-agent": "返回 AI 问股",
    decision: "返回跟踪核对",
    cockpit: "返回今日驾驶舱",
    etf: "返回 ETF",
    hsgt: "返回沪深港通",
    "t-assistant": "返回做T助手",
    notes: "返回随心记",
    compare: "返回多股对比",
    review: "返回专业复盘",
    settings: "返回数据源设置",
    backtest: "返回回测结果"
  };
  return labels[view] ? { view, label: labels[view]! } : null;
}

export function canRefreshAnalysis(view: WorkspaceView, mode: "pool" | "analysis") {
  return view === "dashboard" && mode === "analysis";
}
