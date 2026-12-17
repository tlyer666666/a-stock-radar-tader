import { useEffect, useMemo, useState } from "react";
import { shanghaiDateTag } from "../../dateUtils";
import { computeDailyLossGuard, realizedPnlForDay } from "../../domain/dailyLossGuard";
import { rememberUnrealizedDayPnl } from "./dailyLossGuardRuntime";
import { HOLDING_TRADES_STORAGE_KEY, loadHoldingTrades, type HoldingTradeRecord } from "./holdingsLedger";

type DailyLossGuardBarProps = {
  limitYuan: number | null | undefined;
  unrealizedDayPnl: number | null | undefined;
  /** 不传时自行读取本机成交流水并监听更新（驾驶舱）。 */
  records?: readonly HoldingTradeRecord[] | undefined;
  masked?: boolean | undefined;
};

const LEVEL_LABEL = { ok: "风控正常", warn: "接近上限", breached: "已触及上限" } as const;

function useLedgerRecords(enabled: boolean): readonly HoldingTradeRecord[] {
  const [records, setRecords] = useState<HoldingTradeRecord[]>(() => (enabled ? loadHoldingTrades() : []));
  useEffect(() => {
    if (!enabled || typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    setRecords(loadHoldingTrades());
    const sync = (event?: Event) => {
      if (event && "key" in event) {
        const key = (event as StorageEvent).key;
        if (key !== null && key !== HOLDING_TRADES_STORAGE_KEY) return;
      }
      setRecords(loadHoldingTrades());
    };
    window.addEventListener("storage", sync);
    window.addEventListener("a-stock-radar:holding-trades-updated", sync);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener("a-stock-radar:holding-trades-updated", sync);
    };
  }, [enabled]);
  return records;
}

/** 单日最大亏损进度条；上限为 0 或无可用数据时不渲染任何内容。 */
export default function DailyLossGuardBar({ limitYuan, unrealizedDayPnl, records, masked = false }: DailyLossGuardBarProps) {
  const active = Number(limitYuan) > 0;
  const ownRecords = useLedgerRecords(active && !records);
  const ledger = records ?? ownRecords;
  const today = shanghaiDateTag();
  const realizedToday = useMemo(() => (active ? realizedPnlForDay(ledger, today) : 0), [active, ledger, today]);
  useEffect(() => {
    if (active) rememberUnrealizedDayPnl(unrealizedDayPnl);
  }, [active, unrealizedDayPnl]);
  const guard = active ? computeDailyLossGuard({ limitYuan, unrealizedDayPnl, realizedTodayPnl: realizedToday }) : null;
  if (!guard) return null;
  const fill = Math.min(100, Math.round(guard.usedRatio * 100));
  const text = masked ? `今日亏损占单日上限 ${Math.round(guard.usedRatio * 100)}%` : guard.message;
  return (
    <div
      className={`loss-guard-bar loss-guard-${guard.level}`}
      role={guard.level === "breached" ? "alert" : "status"}
      aria-label="单日最大亏损上限"
    >
      <span className="loss-guard-label">{LEVEL_LABEL[guard.level]}</span>
      <progress className="loss-guard-progress" max={100} value={fill} aria-hidden="true" />
      <span className="loss-guard-text">{text}</span>
    </div>
  );
}
