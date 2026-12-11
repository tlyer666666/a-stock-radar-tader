/**
 * 策略选股的最新一轮结果在页面之间共享（策略选股页、AI 选股页都读写这里），
 * 切换页面时不必重新选股。另带一个“待交给我的策略编辑器的大白话描述”。
 */
type Listener = () => void;

let latest: unknown = null;
const listeners = new Set<Listener>();
let pendingStrategyText = "";

export function getSelectionReport<T>(): T | null {
  return latest as T | null;
}

export function setSelectionReport<T>(report: T | null): void {
  latest = report;
  for (const listener of [...listeners]) {
    try { listener(); } catch { /* 单个页面出错不影响其他页面 */ }
  }
}

export function subscribeSelectionReport(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** AI 选股页「用大白话建策略」：把描述交给策略选股页，打开「我的策略」编辑器后由 AI 配好条件、用户确认保存。 */
export function setPendingStrategyText(text: string): void {
  pendingStrategyText = String(text || "").trim().slice(0, 400);
}

export function takePendingStrategyText(): string {
  const text = pendingStrategyText;
  pendingStrategyText = "";
  return text;
}

export const PENDING_BACKTEST_INTENT_KEY = "a-stock-radar:pending-backtest-intent";
export const PENDING_STRATEGY_FOCUS_KEY = "a-stock-radar:pending-strategy-focus";
export const NAVIGATE_WORKSPACE_EVENT = "a-stock-radar:navigate-workspace";

export type PendingBacktestIntent = {
  backtestMode?: "single" | "portfolio" | "leaderboard";
  strategyIds?: string[];
  securities?: Security[];
  universeSource?: "strategy_current_matches" | "manual";
};

let pendingFocusStrategyId = "";
let memoryBacktestIntent: PendingBacktestIntent | null = null;

function readSessionValue(key: string): string | null {
  try {
    return typeof window !== "undefined" && window.sessionStorage
      ? window.sessionStorage.getItem(key)
      : null;
  } catch {
    return null;
  }
}

function writeSessionValue(key: string, value: string | null): void {
  try {
    if (typeof window === "undefined" || !window.sessionStorage) return;
    if (value === null) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, value);
  } catch {
    // sessionStorage unavailable in non-browser harnesses
  }
}

/** 记录跳往「策略选股」时要自动聚焦的策略 ID（实测榜 / 回测分项均可一键直达）。 */
export function setPendingFocusStrategyId(strategyId: string): void {
  const clean = String(strategyId || "").trim();
  pendingFocusStrategyId = clean;
  writeSessionValue(PENDING_STRATEGY_FOCUS_KEY, clean || null);
}

export function takePendingFocusStrategyId(): string {
  const fromMemory = pendingFocusStrategyId;
  pendingFocusStrategyId = "";
  const fromSession = readSessionValue(PENDING_STRATEGY_FOCUS_KEY) || "";
  if (fromSession) writeSessionValue(PENDING_STRATEGY_FOCUS_KEY, null);
  return fromMemory || fromSession;
}

/** 写入待回测验证页消费的策略/篮子意图（同时保存在内存和 sessionStorage）。 */
export function setPendingBacktestIntent(intent: PendingBacktestIntent | null): void {
  if (!intent) {
    memoryBacktestIntent = null;
    writeSessionValue(PENDING_BACKTEST_INTENT_KEY, null);
    return;
  }
  const normalizedIds = Array.isArray(intent.strategyIds)
    ? [...new Set(intent.strategyIds.map(id => String(id || "").trim()).filter(Boolean))]
    : undefined;
  const clean: PendingBacktestIntent = {
    ...(intent.backtestMode ? { backtestMode: intent.backtestMode } : {}),
    ...(normalizedIds?.length ? { strategyIds: normalizedIds } : {}),
    ...(Array.isArray(intent.securities) && intent.securities.length ? { securities: intent.securities } : {}),
    ...(intent.universeSource ? { universeSource: intent.universeSource } : {})
  };
  memoryBacktestIntent = clean;
  writeSessionValue(PENDING_BACKTEST_INTENT_KEY, JSON.stringify(clean));
}

/** 按目标回测子页签消费挂起的意图；不属于本子页签的意图原样保留，防止常驻挂载的兄弟页误吞。 */
export function takePendingBacktestIntent(expectedMode?: "single" | "portfolio"): PendingBacktestIntent | null {
  let candidate = memoryBacktestIntent;
  if (!candidate) {
    const raw = readSessionValue(PENDING_BACKTEST_INTENT_KEY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as PendingBacktestIntent | null;
        if (parsed && typeof parsed === "object") candidate = parsed;
      } catch {
        writeSessionValue(PENDING_BACKTEST_INTENT_KEY, null);
      }
    }
  }
  if (!candidate) return null;
  if (expectedMode && candidate.backtestMode && candidate.backtestMode !== expectedMode) {
    return null;
  }
  memoryBacktestIntent = null;
  writeSessionValue(PENDING_BACKTEST_INTENT_KEY, null);
  return candidate;
}

function dispatchWorkspaceNavigate(detail: {
  view: "signals" | "backtest";
  backtestMode?: "single" | "portfolio" | "leaderboard";
  strategyIds?: string[];
}): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  try {
    const event = typeof CustomEvent === "function"
      ? new CustomEvent(NAVIGATE_WORKSPACE_EVENT, { detail })
      : Object.assign({ type: NAVIGATE_WORKSPACE_EVENT, detail } as unknown as Event);
    window.dispatchEvent(event);
  } catch {
    // Synthetic harness without DOM Event constructor
  }
}

/** 从策略实测榜或回测结果一键跳转到「策略选股」并选中该策略。 */
export function navigateToStrategySignals(strategyId: string): void {
  const clean = String(strategyId || "").trim();
  if (!clean) return;
  setPendingFocusStrategyId(clean);
  dispatchWorkspaceNavigate({ view: "signals", strategyIds: [clean] });
}

/** 从策略实测榜或策略选股一键跳转到「回测验证」（单股回测 / 组合回测）并预选策略与候选股。 */
export function navigateToBacktestWithStrategy(intent: PendingBacktestIntent): void {
  setPendingBacktestIntent(intent);
  dispatchWorkspaceNavigate({
    view: "backtest",
    ...(intent.backtestMode ? { backtestMode: intent.backtestMode } : {}),
    ...(intent.strategyIds?.length ? { strategyIds: intent.strategyIds } : {})
  });
}
