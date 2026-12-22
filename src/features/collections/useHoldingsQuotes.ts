import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { startVisibleInterval } from "../../visiblePolling";
import { nullableNumber } from "../../domain/formatters";
import { inferAssetType, inferSecid } from "../../domain/securityIdentifiers";
import { shanghaiDateTag } from "../../dateUtils";
import { isQuoteFromPriorSession } from "../cockpit/cockpitModel";
import type { OptionalQuoteApi } from "./collectionShared";

export type HoldingQuoteEntry = {
  quote: Record<string, unknown> | null;
  updatedAt: string;
  failed: boolean;
};

export type HoldingPricedRow = {
  item: HoldingItem;
  quote: Record<string, unknown> | null;
  latest: number;
  changePct: number;
  quoteAvailable: boolean;
  quoteFailed: boolean;
  quoteUpdatedAt: string;
  marketValue: number;
  costValue: number;
  profit: number;
  profitPercent: number;
  dayProfit: number;
  dayBaseValue: number;
};

export type HoldingsQuoteSummary = {
  pricedCount: number;
  referenceCount: number;
  dayPricedCount: number;
  marketValue: number;
  costValue: number;
  profit: number;
  profitPercent: number;
  dayProfit: number;
  dayProfitPercent: number;
};

export function useHoldingsQuotes({
  items,
  ledgerTab,
  live,
  quoteRefreshSeconds
}: {
  items: HoldingItem[];
  ledgerTab: "real" | "paper";
  live: boolean;
  quoteRefreshSeconds: number | undefined;
}) {
  const [quotes, setQuotes] = useState<Record<string, HoldingQuoteEntry>>({});
  const [refreshing, setRefreshing] = useState(false);
  const quoteRefreshRequestId = useRef(0);
  const quoteRefreshPending = useRef<number | null>(null);

  const itemsRef = useRef(items);
  itemsRef.current = items;
  const codesKey = useMemo(() => items.map(item => `${item.code}:${item.secid || ""}`).join(","), [items]);

  const refreshQuotes = useCallback(async () => {
    if (quoteRefreshPending.current !== null) return;
    const requestId = ++quoteRefreshRequestId.current;
    const currentItems = itemsRef.current;
    if (!currentItems.length) {
      if (requestId === quoteRefreshRequestId.current) {
        setQuotes({});
        setRefreshing(false);
      }
      return;
    }
    quoteRefreshPending.current = requestId;
    setRefreshing(true);
    try {
      const results: Array<readonly [string, { quote: Record<string, unknown>; updatedAt: string } | null]> = [];
      const api: OptionalQuoteApi | undefined = typeof window !== "undefined" ? window.stockApi : undefined;
      let missingItems: HoldingItem[] = [...currentItems];
      if (typeof api?.getBatchQuotes === "function") {
        // 批量优先：一次调用最多 200 只，失败或缺失的股票落到逐只兜底（停牌、北交所边缘代码）。
        try {
          const securities = currentItems.map(item => ({ code: item.code, secid: item.secid || inferSecid(item.code), assetType: item.assetType || inferAssetType(item.code) }));
          const batch = await api.getBatchQuotes(securities);
          const rows = batch?.quotes as unknown;
          const byCode = new Map<string, Record<string, unknown>>();
          if (Array.isArray(rows)) {
            for (const row of rows) {
              if (row && typeof row === "object") {
                const rec = row as Record<string, unknown>;
                const rowCode = String(rec.code || "");
                if (rowCode) byCode.set(rowCode, rec);
              }
            }
          } else if (rows && typeof rows === "object") {
            for (const [key, row] of Object.entries(rows as Record<string, unknown>)) {
              if (row && typeof row === "object") {
                const rec = row as Record<string, unknown>;
                const rowCode = String(rec.code || key || "");
                if (rowCode) byCode.set(rowCode, rec);
              }
            }
          }
          const stillMissing: HoldingItem[] = [];
          for (const item of currentItems) {
            const row = byCode.get(item.code);
            const latest = Number(row?.latest ?? row?.price);
            if (row && Number.isFinite(latest) && latest > 0) {
              const normalizedQuote = row.latest === latest ? row : { ...row, latest };
              results.push([item.code, {
                quote: normalizedQuote,
                updatedAt: String(row.quoteAt || row.updatedAt || batch?.fetchedAt || new Date().toISOString())
              }] as const);
            } else {
              stillMissing.push(item);
            }
          }
          missingItems = stillMissing;
        } catch {
          // 批量整体失败：落到逐只兜底
        }
      }
      // 批量缺失/无效、返回空集或整体失败时，对缺失标的执行 4 并发逐只兜底。
      if (missingItems.length > 0 && requestId === quoteRefreshRequestId.current) {
        if (typeof api?.getQuoteSnapshot === "function") {
          const fetchSnapshot = api.getQuoteSnapshot;
          const pending = [...missingItems];
          const workerCount = Math.min(4, pending.length);
          await Promise.all(Array.from({ length: workerCount }, async () => {
            while (pending.length && requestId === quoteRefreshRequestId.current) {
              const item = pending.shift();
              if (!item) return;
              try {
                const snapshot = await fetchSnapshot(item);
                const rawQuote = snapshot?.quote as Record<string, unknown> | undefined;
                const latest = Number(rawQuote?.latest ?? rawQuote?.price);
                results.push([item.code, rawQuote && Number.isFinite(latest) && latest > 0
                  ? {
                      quote: rawQuote.latest === latest ? rawQuote : { ...rawQuote, latest },
                      updatedAt: snapshot.updatedAt || new Date().toISOString()
                    }
                  : null] as const);
              } catch {
                results.push([item.code, null] as const);
              }
            }
          }));
        } else {
          for (const item of missingItems) {
            results.push([item.code, null] as const);
          }
        }
      }
      if (requestId !== quoteRefreshRequestId.current) return;
      setQuotes((current) => {
        const next: typeof current = {};
        for (const [itemCode, snapshot] of results) {
          next[itemCode] = snapshot
            ? { ...snapshot, failed: false }
            : { quote: current[itemCode]?.quote || null, updatedAt: current[itemCode]?.updatedAt || "", failed: true };
        }
        const prevKeys = Object.keys(current);
        const nextKeys = Object.keys(next);
        if (prevKeys.length === nextKeys.length && nextKeys.every((key) => {
          const prevEntry = current[key];
          const nextEntry = next[key];
          if (!prevEntry || !nextEntry) return false;
          if (prevEntry.failed !== nextEntry.failed || prevEntry.updatedAt !== nextEntry.updatedAt) return false;
          const pq = prevEntry.quote;
          const nq = nextEntry.quote;
          if (pq === nq) return true;
          if (!pq || !nq) return false;
          return (
            Object.is(pq.latest, nq.latest)
            && Object.is(pq.changePct, nq.changePct)
            && Object.is(pq.preClose, nq.preClose)
          );
        })) {
          return current;
        }
        return next;
      });
    } finally {
      if (quoteRefreshPending.current === requestId) quoteRefreshPending.current = null;
      if (requestId === quoteRefreshRequestId.current) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (ledgerTab !== "real") return undefined;
    void refreshQuotes();
    const stop = live && ledgerTab === "real" && Boolean(codesKey) ? startVisibleInterval(
      () => void refreshQuotes(),
      Math.max(5, Number(quoteRefreshSeconds) || 5) * 1000
    ) : undefined;
    return () => {
      stop?.();
      quoteRefreshRequestId.current += 1;
      quoteRefreshPending.current = null;
    };
  }, [codesKey, ledgerTab, live, quoteRefreshSeconds, refreshQuotes]);

  const todayDate = shanghaiDateTag();
  const rows = useMemo<HoldingPricedRow[]>(() => items.map((item) => {
    const snapshot = quotes[item.code];
    const quote = snapshot?.quote || null;
    const priorSession = isQuoteFromPriorSession(quote, todayDate);
    const latest = Number(quote?.latest);
    const preClose = Number(quote?.preClose);
    const missingFields = Array.isArray(quote?.missingFields) ? quote.missingFields : [];
    const changePct = priorSession || missingFields.includes("changePct") ? Number.NaN : nullableNumber(quote?.changePct) ?? Number.NaN;
    const quoteAvailable = Number.isFinite(latest) && latest > 0;
    const marketValue = quoteAvailable ? latest * item.shares : Number.NaN;
    const costValue = item.costPrice * item.shares;
    const profit = quoteAvailable ? marketValue - costValue : Number.NaN;
    const profitPercent = quoteAvailable && costValue > 0 ? profit / costValue * 100 : Number.NaN;
    const dayBase = quoteAvailable && !priorSession
      ? (Number.isFinite(preClose) && preClose > 0
          ? preClose
          : Number.isFinite(changePct) && changePct > -100
            ? latest / (1 + changePct / 100)
            : Number.NaN)
      : Number.NaN;
    const dayProfit = Number.isFinite(dayBase) && dayBase > 0
      ? (latest - dayBase) * item.shares
      : Number.NaN;
    return {
      item,
      quote,
      latest,
      changePct,
      quoteAvailable,
      quoteFailed: snapshot?.failed || false,
      quoteUpdatedAt: snapshot?.updatedAt || "",
      marketValue,
      costValue,
      profit,
      profitPercent,
      dayProfit,
      dayBaseValue: Number.isFinite(dayBase) ? dayBase * item.shares : Number.NaN
    };
  }), [items, quotes, todayDate]);

  const quoteSummary = useMemo<HoldingsQuoteSummary>(() => {
    const priced = rows.filter((row) => row.quoteAvailable && !row.quoteFailed);
    const marketValue = priced.reduce((sum, row) => sum + row.marketValue, 0);
    const costValue = priced.reduce((sum, row) => sum + row.costValue, 0);
    const profit = marketValue - costValue;
    const dayPriced = priced.filter((row) => Number.isFinite(row.dayProfit));
    const dayProfit = dayPriced.reduce((sum, row) => sum + row.dayProfit, 0);
    const dayBaseValue = dayPriced.reduce((sum, row) => sum + (Number.isFinite(row.dayBaseValue) ? row.dayBaseValue : 0), 0);
    return {
      pricedCount: priced.length,
      referenceCount: rows.filter((row) => row.quoteAvailable && row.quoteFailed).length,
      dayPricedCount: dayPriced.length,
      marketValue,
      costValue,
      profit,
      profitPercent: costValue > 0 ? profit / costValue * 100 : Number.NaN,
      dayProfit,
      dayProfitPercent: dayBaseValue > 0 ? dayProfit / dayBaseValue * 100 : Number.NaN
    };
  }, [rows]);

  const riskQuotes = useMemo(
    () => Object.fromEntries(items.map(item => {
      const entry = quotes[item.code];
      const latest = Number(entry?.quote?.latest);
      return [item.code, entry ? { latest: Number.isFinite(latest) && latest > 0 ? latest : null, industry: String(entry.quote?.industry || ""), failed: entry.failed } : undefined];
    })),
    [items, quotes]
  );

  return {
    quotes,
    refreshing,
    todayDate,
    rows,
    quoteSummary,
    riskQuotes,
    refreshQuotes
  };
}
