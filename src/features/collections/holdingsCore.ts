import { shanghaiDateTag } from "../../dateUtils";
import { detectT0 } from "../../domain/etfTradingRule";
import { nextTradingDay } from "../notes/notesModel";

export type HoldingTradeSide = "buy" | "sell";

export const roundPrice = (value: number): number => Math.round(value * 1000) / 1000;

export function clampHoldingCostPrice(value: number): number {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.max(0.001, roundPrice(numeric)) : 0.001;
}

/**
 * 实盘持仓跨交易日 T+1 可卖股数自动解锁：
 * - 可转债（T+0）始终等于总持仓；
 * - 股票 / ETF 的 `sellableShares < shares` 时，只要当前上海日期已到达或超过 `nextTradingDay(sellableAsOf)`，
 *   自动解锁 `sellableShares = shares`（周末与节假日不会提前解锁）。
 */
export function settleHoldingsForDay(
  items: HoldingItem[],
  today = shanghaiDateTag()
): { items: HoldingItem[]; changed: boolean } {
  if (!Array.isArray(items) || !items.length || !/^\d{4}-\d{2}-\d{2}$/.test(today)) {
    return { items, changed: false };
  }
  let changed = false;
  const next = items.map(item => {
    if (
      typeof item.sellableShares !== "number"
      || !Number.isFinite(item.sellableShares)
      || item.sellableShares >= item.shares
    ) {
      return item;
    }
    if (item.assetType === "convertibleBond" || detectT0(item.code, item.name)) {
      changed = true;
      return { ...item, sellableShares: item.shares, sellableAsOf: today };
    }
    const rawAsOf = typeof item.sellableAsOf === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.sellableAsOf)
      ? item.sellableAsOf
      : shanghaiDateTag(item.updatedAt || item.createdAt, new Date(Number.NaN));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rawAsOf)) return item;
    if (nextTradingDay(rawAsOf) <= today) {
      changed = true;
      return { ...item, sellableShares: item.shares, sellableAsOf: today };
    }
    return item;
  });
  return { items: changed ? next : items, changed };
}
