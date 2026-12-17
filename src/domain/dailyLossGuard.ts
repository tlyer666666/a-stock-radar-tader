import { shanghaiDateTag } from "../dateUtils";

/**
 * 实盘单日最大亏损上限（纯模型，无副作用）。
 * 今日盈亏 = 实盘持仓今日浮动盈亏 + 今日已实现盈亏（含摊薄进成本的部分）。
 * 亏损达到上限的 70% 进入 warn，达到 100% 进入 breached：提示停止开新仓，卖出永不拦截。
 */
export type DailyLossGuardLevel = "ok" | "warn" | "breached";

export type DailyLossGuard = {
  totalPnl: number;
  limit: number;
  /** 亏损占上限的比例（0..∞）；盈利时为 0。 */
  usedRatio: number;
  level: DailyLossGuardLevel;
  message: string;
};

export type DailyLossGuardInput = {
  limitYuan: number | null | undefined;
  unrealizedDayPnl: number | null | undefined;
  realizedTodayPnl: number | null | undefined;
};

export type RealizedLedgerRecordLike = {
  tradedAt: string;
  realizedPnl: number | null;
  dilutedPnl?: number | undefined;
};

export const DAILY_LOSS_WARN_RATIO = 0.7;

const round2 = (value: number) => Math.round(value * 100) / 100;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const yuan = (value: number) => `${Math.round(value).toLocaleString("zh-CN")}元`;
const normalizeDay = (value: string) => String(value || "").replace(/-/g, "").trim();

export function computeDailyLossGuard({ limitYuan, unrealizedDayPnl, realizedTodayPnl }: DailyLossGuardInput): DailyLossGuard | null {
  const limit = finite(limitYuan) ? limitYuan : 0;
  if (limit <= 0) return null;
  const hasUnrealized = finite(unrealizedDayPnl);
  const hasRealized = finite(realizedTodayPnl) && realizedTodayPnl !== 0;
  if (!hasUnrealized && !hasRealized) return null;
  const totalPnl = round2((hasUnrealized ? unrealizedDayPnl : 0) + (hasRealized ? realizedTodayPnl : 0));
  const usedRatio = totalPnl < 0 ? -totalPnl / limit : 0;
  const level: DailyLossGuardLevel = usedRatio >= 1 ? "breached" : usedRatio >= DAILY_LOSS_WARN_RATIO ? "warn" : "ok";
  const percent = Math.round(usedRatio * 100);
  const message = level === "breached"
    ? `今日已亏损 ${yuan(-totalPnl)}，触及单日最大亏损上限（${yuan(limit)}），建议停止开新仓`
    : level === "warn"
      ? `今日亏损已达上限的 ${percent}%（${yuan(-totalPnl)} / ${yuan(limit)}），注意控制仓位`
      : totalPnl < 0
        ? `今日亏损 ${yuan(-totalPnl)}，距单日亏损上限还剩 ${yuan(limit + totalPnl)}`
        : `今日盈亏 +${yuan(totalPnl)}，单日亏损上限 ${yuan(limit)}`;
  return { totalPnl, limit, usedRatio, level, message };
}

/** 汇总 tradedAt 落在指定北京日期（YYYY-MM-DD 或 YYYYMMDD）的已实现盈亏（realizedPnl + dilutedPnl）。 */
export function realizedPnlForDay(records: readonly RealizedLedgerRecordLike[], day: string): number {
  const target = normalizeDay(day);
  if (!target) return 0;
  let total = 0;
  for (const record of records || []) {
    if (!record || !Number.isFinite(Date.parse(record.tradedAt))) continue;
    if (normalizeDay(shanghaiDateTag(record.tradedAt)) !== target) continue;
    total += (finite(record.realizedPnl) ? record.realizedPnl : 0) + (finite(record.dilutedPnl) ? record.dilutedPnl : 0);
  }
  return round2(total);
}

/** 已触及上限且方向为买入时返回需要用户确认的文案；其余情况返回 null（卖出永不拦截）。 */
export function dailyLossBuyWarning(side: "buy" | "sell", guard: DailyLossGuard | null): string | null {
  if (side !== "buy" || !guard || guard.level !== "breached") return null;
  return `今日已触及单日最大亏损上限（${yuan(guard.limit)}），确定还要继续买入吗？`;
}
