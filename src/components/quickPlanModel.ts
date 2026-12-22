import { useEffect, useState } from "react";
import { TREND_PLAN_STORAGE_KEY, readTrendPlans } from "../trendPlanStorage";

function readPlannedCodeSet(): Set<string> {
  try {
    if (typeof window === "undefined" || !window.localStorage) return new Set();
    return new Set(
      readTrendPlans(window.localStorage)
        .plans.filter(plan => !plan.archivedAt)
        .map(plan => plan.candidate.security.code)
    );
  } catch {
    return new Set();
  }
}

export function usePlannedCodes(enabled = true) {
  const [plannedCodes, setPlannedCodes] = useState<Set<string>>(() => (enabled ? readPlannedCodeSet() : new Set()));

  useEffect(() => {
    if (!enabled) return undefined;
    const applyLatest = () => {
      const nextCodes = readPlannedCodeSet();
      setPlannedCodes(prev =>
        prev.size === nextCodes.size && [...prev].every(code => nextCodes.has(code)) ? prev : nextCodes
      );
    };
    applyLatest();
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    const sync = (event?: Event) => {
      if (event && "key" in event) {
        const storageEvent = event as StorageEvent;
        if (storageEvent.key !== null && storageEvent.key !== TREND_PLAN_STORAGE_KEY) return;
      }
      applyLatest();
    };
    window.addEventListener("focus", sync);
    window.addEventListener("storage", sync);
    window.addEventListener("a-stock-radar:trend-plans-updated", sync);
    return () => {
      if (typeof window.removeEventListener === "function") {
        window.removeEventListener("focus", sync);
        window.removeEventListener("storage", sync);
        window.removeEventListener("a-stock-radar:trend-plans-updated", sync);
      }
    };
  }, [enabled]);

  return [plannedCodes, setPlannedCodes] as const;
}

export type QuickPlanTarget = {
  code: string;
  name: string;
  secid?: string | undefined;
  assetType?: Security["assetType"] | undefined;
  referencePrice?: number | null | undefined;
  atr?: number | null | undefined;
  asOf?: string | undefined;
  defaultNote?: string | undefined;
  source?: string | undefined;
  initialBuyLow?: number | null | undefined;
  initialBuyHigh?: number | null | undefined;
  initialStopPrice?: number | null | undefined;
  initialTargetPrice?: number | null | undefined;
  entryLow?: number | null | undefined;
  entryHigh?: number | null | undefined;
  stopPrice?: number | null | undefined;
  targetPrice?: number | null | undefined;
  planSourceLabel?: string | undefined;
};

export const roundDigits = (value: number, digits = 2): number => {
  const factor = digits === 3 ? 1000 : 100;
  return Math.round(value * factor) / factor;
};

export const positivePrice = (value: unknown, digits = 3): number | null => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? roundDigits(n, digits) : null;
};

/** 从「14.50~15.00」「回踩 14.5-15.0 元」或单个价位文本中解析买入参考区间。 */
export function parseEntryZone(zone: string | null | undefined): { low: number | null; high: number | null } {
  const raw = String(zone || "").trim();
  if (!raw) return { low: null, high: null };
  // 去掉百分比、均线天数、金额单位等干扰数字，避免把「5日线」「-2%」误当价格。
  const cleaned = raw.replace(/[+-]?\d+(?:\.\d+)?\s*(?:%|％|日线|日均线|周线|月线|交易日|天|亿|万|倍|分)/g, " ");
  const rangeMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*(?:~|～|–|—|-|至|到)\s*(\d+(?:\.\d+)?)/);
  if (rangeMatch) {
    const a = positivePrice(rangeMatch[1]);
    const b = positivePrice(rangeMatch[2]);
    if (a !== null && b !== null) {
      const low = Math.min(a, b);
      const high = Math.max(a, b);
      if (high / low <= 1.5) return { low, high };
    }
  }
  const singleMatch = cleaned.match(/(\d+(?:\.\d+)?)/);
  if (singleMatch) {
    const p = positivePrice(singleMatch[1]);
    if (p !== null) return { low: p, high: p };
  }
  return { low: null, high: null };
}
