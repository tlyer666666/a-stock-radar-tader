import { shanghaiDateTag } from "../../dateUtils";
import { computeDailyLossGuard, dailyLossBuyWarning, realizedPnlForDay } from "../../domain/dailyLossGuard";
import { loadHoldingTrades, type HoldingTradeRecord } from "./holdingsLedger";

/**
 * 单日亏损上限的运行时胶水：记住最近一次在持仓页/驾驶舱看到的实盘今日浮动盈亏（仅当日有效），
 * 供没有持仓行情的入口（个股页快捷加减仓）在买入前复核。纯计算全部在 domain/dailyLossGuard。
 */
let lastUnrealized: { day: string; value: number } | null = null;
let subscribedToLedger = false;

export function clearUnrealizedDayPnl(): void {
  lastUnrealized = null;
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function" && !subscribedToLedger) {
  subscribedToLedger = true;
  window.addEventListener("a-stock-radar:holding-trades-updated", clearUnrealizedDayPnl);
}

export function rememberUnrealizedDayPnl(value: number | null | undefined, now: Date = new Date()): void {
  if (value === null) {
    lastUnrealized = null;
    return;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) return;
  lastUnrealized = { day: shanghaiDateTag(now), value };
}

export function recallUnrealizedDayPnl(now: Date = new Date()): number | null {
  return lastUnrealized && lastUnrealized.day === shanghaiDateTag(now) ? lastUnrealized.value : null;
}

/** 买入前复核：已触及上限时弹出 confirm，返回 false 表示用户取消、应中止提交。卖出永远放行。 */
export function confirmBuyDespiteDailyLoss(options: {
  side: "buy" | "sell";
  limitYuan: number | null | undefined;
  unrealizedDayPnl?: number | null | undefined;
  records?: readonly HoldingTradeRecord[] | undefined;
  now?: Date | undefined;
  confirm?: ((message: string) => boolean) | undefined;
}): boolean {
  if (options.side !== "buy" || !(Number(options.limitYuan) > 0)) return true;
  const now = options.now ?? new Date();
  const guard = computeDailyLossGuard({
    limitYuan: options.limitYuan,
    unrealizedDayPnl: options.unrealizedDayPnl === undefined ? recallUnrealizedDayPnl(now) : options.unrealizedDayPnl,
    realizedTodayPnl: realizedPnlForDay(options.records ?? loadHoldingTrades(), shanghaiDateTag(now))
  });
  const warning = dailyLossBuyWarning(options.side, guard);
  if (!warning) return true;
  const ask = options.confirm ?? (typeof window !== "undefined" && typeof window.confirm === "function" ? (text: string) => window.confirm(text) : null);
  return ask ? ask(warning) : true;
}
