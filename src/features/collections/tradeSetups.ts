import type { HoldingTradeRecord } from "./holdingsLedger";

/** 打法标签预设（单选，可留空）。 */
export const TRADE_SETUP_PRESETS = ["打板", "低吸", "半路", "趋势", "做T", "止损", "其他"] as const;
export const TRADE_SETUP_MAX_LENGTH = 20;
export const UNTAGGED_SETUP = "未标注";

export type TradeSetupStatRow = {
  setup: string;
  sells: number;
  wins: number;
  /** 胜率（%，0..100）。 */
  winRate: number;
  realized: number;
  avgPerTrade: number;
  avgWin: number | null;
  avgLoss: number | null;
  /** 盈亏比 = 平均盈利 / |平均亏损|；缺少任一侧时为 null。 */
  payoff: number | null;
};

const round2 = (value: number) => Math.round(value * 100) / 100;
const finiteOr0 = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

export function normalizeTradeSetup(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const clean = value.trim().slice(0, TRADE_SETUP_MAX_LENGTH);
  return clean || undefined;
}

export const hasAnyTradeSetup = (records: readonly HoldingTradeRecord[]) => records.some(record => Boolean(normalizeTradeSetup(record.setup)));

const isSettledSell = (record: HoldingTradeRecord) =>
  record.side === "sell" && (typeof record.realizedPnl === "number" || typeof record.dilutedPnl === "number");

/**
 * 按打法汇总已结算卖出。卖出未标注打法时，继承同代码在该笔卖出时刻及之前最近一笔已标注打法的买入；
 * 仍无则归入「未标注」。盈亏口径 = realizedPnl + dilutedPnl（与累计已实现统计一致）。
 */
export function summarizeTradeSetups(records: readonly HoldingTradeRecord[]): TradeSetupStatRow[] {
  const ordered = records
    .map((record, index) => ({ record, index, time: Date.parse(record.tradedAt) }))
    .filter(entry => Number.isFinite(entry.time))
    .sort((a, b) => a.time - b.time || (a.record.side === b.record.side ? b.index - a.index : a.record.side === "buy" ? -1 : 1));
  const lastBuySetup = new Map<string, string>();
  const buckets = new Map<string, { sells: number; wins: number; realized: number; winSum: number; winCount: number; lossSum: number; lossCount: number }>();
  for (const { record } of ordered) {
    const own = normalizeTradeSetup(record.setup);
    if (record.side === "buy") {
      if (own) lastBuySetup.set(record.code, own);
      continue;
    }
    if (!isSettledSell(record)) continue;
    const setup = own ?? lastBuySetup.get(record.code) ?? UNTAGGED_SETUP;
    const pnl = finiteOr0(record.realizedPnl) + finiteOr0(record.dilutedPnl);
    const bucket = buckets.get(setup) ?? { sells: 0, wins: 0, realized: 0, winSum: 0, winCount: 0, lossSum: 0, lossCount: 0 };
    bucket.sells += 1;
    bucket.realized += pnl;
    if (pnl > 0) { bucket.wins += 1; bucket.winSum += pnl; bucket.winCount += 1; }
    if (pnl < 0) { bucket.lossSum += pnl; bucket.lossCount += 1; }
    buckets.set(setup, bucket);
  }
  return [...buckets.entries()]
    .map(([setup, b]) => {
      const avgWin = b.winCount ? round2(b.winSum / b.winCount) : null;
      const avgLoss = b.lossCount ? round2(b.lossSum / b.lossCount) : null;
      return {
        setup,
        sells: b.sells,
        wins: b.wins,
        winRate: round2((b.wins / b.sells) * 100),
        realized: round2(b.realized),
        avgPerTrade: round2(b.realized / b.sells),
        avgWin,
        avgLoss,
        payoff: avgWin !== null && avgLoss !== null && avgLoss !== 0 ? round2(avgWin / Math.abs(avgLoss)) : null
      };
    })
    .sort((a, b) => b.realized - a.realized || b.sells - a.sells || a.setup.localeCompare(b.setup, "zh-CN"));
}
