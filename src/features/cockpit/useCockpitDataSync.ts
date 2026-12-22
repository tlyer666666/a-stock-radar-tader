import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatShanghaiTime, shanghaiDateTag } from "../../dateUtils";
import { inferAssetType, inferSecid } from "../../domain/securityIdentifiers";
import { nullableNumber } from "../../numericValue";
import {
  expireStaleTrendPlans,
  readTrendPlans,
  TREND_PLAN_STORAGE_KEY,
  type SavedTrendPlan
} from "../../trendWorkspace";
import { startVisibleInterval } from "../../visiblePolling";
import type { StockMonitorAlert } from "../../useStockMonitors";
import type { StockMonitorConfig, StockMonitorEvaluation } from "../../stockMonitorRules";
import type { TAssistantApi } from "../t-assistant/useTAssistant";
import { buildMarketPulse, isQuoteFromPriorSession, type CockpitQuote, type MarketPulse } from "./cockpitModel";
import { inMarketStreamWindow } from "./indexBoardModel";

export const COCKPIT_BATCH_QUOTE_CAP = 160;
export const COCKPIT_SINGLE_QUOTE_CAP = 28;
const COCKPIT_BATCH_FAVORITES_CAP = 120;
const COCKPIT_SINGLE_FAVORITES_CAP = 18;

export type CockpitNewsEntry = {
  id?: string;
  title?: string;
  type?: string;
  sourceName?: string;
  publishedAt?: string;
  importance?: string;
  importanceScore?: number;
  tags?: string[];
  codes?: string[];
  relatedStocks?: Array<{ code?: string; name?: string; secid?: string }>;
  confirmation?: { status?: string; label?: string; summary?: string };
};

export type RealHoldingsSummary = {
  count: number;
  totalValue: number;
  costBasisTotal: number;
  totalPnl: number;
  pricedCount: number;
  dayPnl: number;
  dayPricedCount: number;
};

export type LimitUpRibbonLeader = {
  code: string;
  name: string;
  secid: string;
  boards: number;
  firstSealTime: string;
  changePct: number | null;
  reason: string;
};

export type LimitUpRibbon = {
  total: number;
  maxBoards: number;
  leaders: LimitUpRibbonLeader[];
};

export type CockpitStockMonitorsProp = {
  configs: Record<string, StockMonitorConfig>;
  runtimes: Record<string, StockMonitorEvaluation>;
  latestQuotes: Record<string, Record<string, unknown>>;
  alerts: StockMonitorAlert[];
  save?: ((code: string, config: StockMonitorConfig) => boolean) | undefined;
};

export function extractCockpitQuote(rawInput: unknown, fallbackCode = ""): CockpitQuote | null {
  if (!rawInput || typeof rawInput !== "object") return null;
  const raw = rawInput as Record<string, unknown>;
  const security = raw.security && typeof raw.security === "object" ? (raw.security as Record<string, unknown>) : null;
  const q = raw.quote && typeof raw.quote === "object" ? (raw.quote as Record<string, unknown>) : raw;
  const code = String(q.code || security?.code || fallbackCode || "").trim();
  const numericPrice = nullableNumber(q.latest ?? q.price ?? null);
  const numericPct = nullableNumber(q.changePct);
  const toOptionalPositive = (v: unknown): number | null => {
    const num = nullableNumber(v);
    return num !== null && num > 0 ? num : null;
  };
  const rawQuoteDate = typeof q.quoteDate === "string" ? q.quoteDate.slice(0, 10) : "";
  return {
    code,
    name: typeof q.name === "string" ? q.name : typeof security?.name === "string" ? security.name : undefined,
    price: numericPrice,
    latest: numericPrice,
    changePct: numericPct,
    open: toOptionalPositive(q.open),
    high: toOptionalPositive(q.high),
    low: toOptionalPositive(q.low),
    prevClose: toOptionalPositive(q.preClose ?? q.prevClose),
    quoteDate: /^\d{4}-\d{2}-\d{2}$/.test(rawQuoteDate) ? rawQuoteDate : undefined,
    quoteAt: typeof q.quoteAt === "string" ? q.quoteAt : undefined,
    quoteAtIsTradeTime: typeof q.quoteAtIsTradeTime === "boolean" ? q.quoteAtIsTradeTime : undefined,
    updatedAt: typeof q.updatedAt === "string" ? q.updatedAt : typeof raw.updatedAt === "string" ? raw.updatedAt : undefined
  };
}

export function useCockpitDataSync({
  holdings,
  favorites,
  watchlist,
  limitUps,
  tAssistant,
  stockMonitors,
  live
}: {
  holdings: HoldingItem[];
  favorites: WatchItem[];
  watchlist: WatchItem[];
  limitUps: Array<Record<string, unknown>>;
  tAssistant: TAssistantApi;
  stockMonitors: CockpitStockMonitorsProp;
  live: boolean;
}) {
  const [plans, setPlans] = useState<SavedTrendPlan[]>(() => {
    try {
      return typeof window !== "undefined" ? readTrendPlans(window.localStorage).plans : [];
    } catch {
      return [];
    }
  });
  const [newsItems, setNewsItems] = useState<CockpitNewsEntry[]>([]);
  const [liveQuotes, setLiveQuotes] = useState<Record<string, CockpitQuote>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [pulseLoading, setPulseLoading] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState("");
  const generation = useRef(0);
  const manualRefreshInFlight = useRef(false);
  const [marketPulse, setMarketPulse] = useState<MarketPulse | null>(null);
  const [pulseState, setPulseState] = useState<"loading" | "ready" | "error">("loading");
  const pulseSeqRef = useRef(0);
  const pulseLastOkRef = useRef(0);
  const pulseLastTryRef = useRef(0);
  const lastAutoCockpitAtRef = useRef(0);
  const mergedQuotesRef = useRef<Record<string, CockpitQuote>>({});

  const activePlans = useMemo(() => plans.filter(item => !item.archivedAt), [plans]);
  const planByCode = useMemo(() => new Map(activePlans.map(plan => [plan.candidate.security.code, plan])), [activePlans]);

  const sentinelCodes = useMemo(() => {
    const hasBatchQuotes = typeof window !== "undefined" && (
      typeof window.stockApi?.getBatchQuotes === "function" ||
      typeof window.stockRadar?.market?.getBatchQuotes === "function"
    );
    const codes = new Set<string>();
    holdings.forEach(item => /^\d{6}$/.test(item.code) && codes.add(item.code));
    activePlans.forEach(plan => /^\d{6}$/.test(plan.candidate?.security?.code || "") && codes.add(plan.candidate.security.code));
    tAssistant.store.items.forEach(item => /^\d{6}$/.test(item.code) && codes.add(item.code));
    favorites.slice(0, hasBatchQuotes ? COCKPIT_BATCH_FAVORITES_CAP : COCKPIT_SINGLE_FAVORITES_CAP).forEach(item => /^\d{6}$/.test(item.code) && codes.add(item.code));
    return [...codes].slice(0, hasBatchQuotes ? COCKPIT_BATCH_QUOTE_CAP : COCKPIT_SINGLE_QUOTE_CAP);
  }, [holdings, activePlans, tAssistant.store.items, favorites]);

  const refreshContextRef = useRef({
    favorites,
    holdings,
    limitUps,
    sentinelCodes,
    latestQuotes: stockMonitors.latestQuotes,
    monitorConfigs: stockMonitors.configs,
    tItems: tAssistant.store.items,
    watchlist
  });
  refreshContextRef.current = {
    favorites,
    holdings,
    limitUps,
    sentinelCodes,
    latestQuotes: stockMonitors.latestQuotes,
    monitorConfigs: stockMonitors.configs,
    tItems: tAssistant.store.items,
    watchlist
  };

  const dailyFetchRef = useRef<{ newsAt: number; expiredDay?: string }>({ newsAt: 0 });
  const refreshCockpit = useCallback(async (withQuotes = true, manual = false) => {
    if (!manual && manualRefreshInFlight.current) return;
    const requestId = ++generation.current;
    if (manual) {
      manualRefreshInFlight.current = true;
      setRefreshing(true);
    }
    lastAutoCockpitAtRef.current = Date.now();
    const ctx = refreshContextRef.current;
    const currentCodes = new Set<string>(ctx.sentinelCodes);
    try {
      try {
        if (typeof window !== "undefined") {
          const todayKey = shanghaiDateTag();
          if (manual || dailyFetchRef.current.expiredDay !== todayKey) {
            expireStaleTrendPlans(window.localStorage);
            dailyFetchRef.current.expiredDay = todayKey;
            const freshPlans = readTrendPlans(window.localStorage).plans;
            freshPlans
              .filter(item => !item.archivedAt)
              .forEach(plan => /^\d{6}$/.test(plan.candidate?.security?.code || "") && currentCodes.add(plan.candidate.security.code));
            setPlans(prev => (
              !manual && JSON.stringify(prev) === JSON.stringify(freshPlans)
                ? prev
                : freshPlans
            ));
          } else {
            const freshPlans = readTrendPlans(window.localStorage).plans;
            freshPlans
              .filter(item => !item.archivedAt)
              .forEach(plan => /^\d{6}$/.test(plan.candidate?.security?.code || "") && currentCodes.add(plan.candidate.security.code));
          }
        }
      } catch {
        // ignore storage restrictions
      }
      const api = typeof window !== "undefined" ? window.stockApi : undefined;
      const radarBatchFn = typeof window !== "undefined" ? window.stockRadar?.market?.getBatchQuotes : undefined;
      const batchQuotesFn = typeof api?.getBatchQuotes === "function"
        ? api.getBatchQuotes.bind(api)
        : typeof radarBatchFn === "function"
          ? radarBatchFn
          : undefined;
      const quoteCap = batchQuotesFn ? COCKPIT_BATCH_QUOTE_CAP : COCKPIT_SINGLE_QUOTE_CAP;
      const focusCodes = [...currentCodes].slice(0, quoteCap);
      const fetchedAt = dailyFetchRef.current;
      const at = Date.now();
      const needNews = manual || at - fetchedAt.newsAt > 60_000;
      const feedData = needNews && api?.getNewsFeed
        ? await api.getNewsFeed({
            scope: "all",
            limit: 40,
            limitUps: ctx.limitUps,
            watchlist: ctx.watchlist,
            holdings: ctx.holdings,
            favorites: ctx.favorites,
            contentType: "all"
          }).catch(() => null)
        : null;
      if (generation.current !== requestId) return;

      if (feedData && Array.isArray(feedData.items)) {
        dailyFetchRef.current.newsAt = Date.now();
        const focusCodeSet = new Set(focusCodes);
        const focused = feedData.items.filter((item: CockpitNewsEntry) => {
          const itemCodes = [
            ...(Array.isArray(item.codes) ? item.codes.map(String) : []),
            ...(Array.isArray(item.relatedStocks) ? item.relatedStocks.map(stock => String(stock?.code || "")).filter(Boolean) : [])
          ];
          return item.type === "announcement"
            || itemCodes.some(c => focusCodeSet.has(c))
            || item.importance === "high"
            || Number(item.importanceScore || 0) >= 75;
        });
        setNewsItems((focused.length ? focused : (feedData.items as CockpitNewsEntry[])).slice(0, 8));
      }

      if (withQuotes && (batchQuotesFn || api?.getQuoteSnapshot) && focusCodes.length > 0) {
        const todayNow = shanghaiDateTag();
        const toFetch = manual
          ? focusCodes.slice(0, quoteCap)
          : focusCodes.filter(code => {
              if (!refreshContextRef.current.monitorConfigs?.[code]?.enabled) return true;
              const existingRaw = refreshContextRef.current.latestQuotes[code];
              if (!existingRaw) return true;
              return isQuoteFromPriorSession(extractCockpitQuote(existingRaw, code), todayNow);
            }).slice(0, quoteCap);
        if (toFetch.length > 0) {
          const nextMap: Record<string, CockpitQuote> = {};
          let remaining = toFetch;
          if (batchQuotesFn) {
            try {
              const batch = await batchQuotesFn(
                toFetch.map(code => ({ code, secid: inferSecid(code), name: code, assetType: inferAssetType(code) }))
              );
              if (generation.current !== requestId) return;
              const rawQuotes = batch?.quotes as unknown;
              const entries: Array<readonly [string, unknown]> = Array.isArray(rawQuotes)
                ? rawQuotes.map(q => [String((q as { code?: unknown })?.code || ""), q] as const)
                : rawQuotes && typeof rawQuotes === "object"
                  ? Object.entries(rawQuotes as Record<string, unknown>)
                  : [];
              for (const [code, row] of entries) {
                const extracted = extractCockpitQuote(row, code);
                if (extracted && ((extracted.latest ?? extracted.price ?? 0) > 0)) {
                  nextMap[extracted.code] = extracted;
                }
              }
              remaining = toFetch.filter(code => !nextMap[code]);
            } catch {
              remaining = toFetch;
            }
          }
          if (remaining.length > 0 && typeof api?.getQuoteSnapshot === "function") {
            const fallbackCodes = remaining.slice(0, COCKPIT_SINGLE_QUOTE_CAP);
            const settled = await Promise.allSettled(
              fallbackCodes.map(code => {
                const secid = inferSecid(code);
                return api.getQuoteSnapshot({ code, secid, name: code, assetType: inferAssetType(code) });
              })
            );
            if (generation.current !== requestId) return;
            settled.forEach((res, idx) => {
              if (res.status !== "fulfilled" || !res.value) return;
              const extracted = extractCockpitQuote(res.value, fallbackCodes[idx]);
              if (extracted && extracted.code) nextMap[extracted.code] = extracted;
            });
          }
          if (Object.keys(nextMap).length > 0) {
            setLiveQuotes(prev => {
              let changed = false;
              const next: Record<string, CockpitQuote> = {};
              for (const code of currentCodes) {
                if (prev[code]) next[code] = prev[code];
              }
              if (Object.keys(next).length !== Object.keys(prev).length) changed = true;
              for (const [code, incoming] of Object.entries(nextMap)) {
                const existing = next[code];
                if (
                  !existing ||
                  !Object.is(existing.latest, incoming.latest) ||
                  !Object.is(existing.price, incoming.price) ||
                  !Object.is(existing.changePct, incoming.changePct) ||
                  !Object.is(existing.open, incoming.open) ||
                  !Object.is(existing.high, incoming.high) ||
                  !Object.is(existing.low, incoming.low) ||
                  !Object.is(existing.prevClose, incoming.prevClose) ||
                  !Object.is(existing.quoteDate, incoming.quoteDate)
                ) {
                  next[code] = incoming;
                  changed = true;
                }
              }
              return changed ? next : prev;
            });
          }
        }
      }
      const clock = formatShanghaiTime(new Date());
      if (manual) {
        setLastRefreshedAt(clock);
      } else {
        setLastRefreshedAt(prev => prev || clock);
      }
    } finally {
      if (generation.current === requestId) {
        manualRefreshInFlight.current = false;
        setRefreshing(false);
      }
    }
  }, []);

  const loadMarketPulse = useCallback(async (refresh = false) => {
    const api = typeof window !== "undefined" ? window.stockApi : undefined;
    if (typeof api?.getProfessionalReview !== "function") {
      setPulseState("error");
      return;
    }
    const seq = ++pulseSeqRef.current;
    pulseLastTryRef.current = Date.now();
    setPulseLoading(true);
    try {
      const review = await api.getProfessionalReview({ refresh });
      if (pulseSeqRef.current !== seq) return;
      const next = buildMarketPulse(review, shanghaiDateTag());
      if (next) {
        setMarketPulse(next);
        pulseLastOkRef.current = Date.now();
      }
      setPulseState(next ? "ready" : "error");
    } catch {
      if (pulseSeqRef.current === seq) setPulseState("error");
    } finally {
      if (pulseSeqRef.current === seq) setPulseLoading(false);
    }
  }, []);

  const indexTrendByName = useMemo(
    () => Object.fromEntries((marketPulse?.indices || []).filter(item => item.trend).map(item => [item.name, item.trend])),
    [marketPulse]
  );

  useEffect(() => {
    void loadMarketPulse(false);
    return () => {
      pulseSeqRef.current += 1;
    };
  }, [loadMarketPulse]);

  useEffect(() => {
    if (!live) return;
    return startVisibleInterval(() => {
      const at = Date.now();
      if (at - pulseLastOkRef.current > 180_000 && at - pulseLastTryRef.current > 60_000) void loadMarketPulse(false);
    }, 15_000);
  }, [live, loadMarketPulse]);

  useEffect(() => {
    void refreshCockpit(true, false);
    return () => {
      generation.current += 1;
      manualRefreshInFlight.current = false;
    };
  }, [refreshCockpit]);

  useEffect(() => {
    if (!live) return;
    return startVisibleInterval(() => {
      const now = Date.now();
      if (!inMarketStreamWindow(now) && now - lastAutoCockpitAtRef.current < 180_000) return;
      void refreshCockpit(true, false);
    }, 15_000);
  }, [live, refreshCockpit]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    const syncPlansFromStorage = () => {
      try {
        expireStaleTrendPlans(window.localStorage);
        const freshPlans = readTrendPlans(window.localStorage).plans;
        setPlans(prev => (JSON.stringify(prev) === JSON.stringify(freshPlans) ? prev : freshPlans));
      } catch {
        // ignore storage access errors
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key === TREND_PLAN_STORAGE_KEY) syncPlansFromStorage();
    };
    window.addEventListener("a-stock-radar:trend-plans-updated", syncPlansFromStorage);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("a-stock-radar:trend-plans-updated", syncPlansFromStorage);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const todayDate = shanghaiDateTag();

  const mergedQuotes = useMemo(() => {
    const merged: Record<string, CockpitQuote> = { ...liveQuotes };
    const quoteTimestampMs = (quote: CockpitQuote): number => {
      const ms = Date.parse(String(quote.quoteAt || quote.updatedAt || ""));
      return Number.isFinite(ms) ? ms : Number.NaN;
    };
    for (const [code, raw] of Object.entries(stockMonitors.latestQuotes || {})) {
      const extracted = extractCockpitQuote(raw, code);
      if (!extracted) continue;
      const current = merged[code];
      if (!current) {
        merged[code] = extracted;
        continue;
      }
      const currentPrior = isQuoteFromPriorSession(current, todayDate);
      const nextPrior = isQuoteFromPriorSession(extracted, todayDate);
      if (!currentPrior && nextPrior) continue;
      if (currentPrior && !nextPrior) {
        merged[code] = extracted;
        continue;
      }
      const currentMs = quoteTimestampMs(current);
      const nextMs = quoteTimestampMs(extracted);
      if (Number.isFinite(currentMs) && Number.isFinite(nextMs)) {
        if (nextMs >= currentMs) merged[code] = extracted;
      } else if (!Number.isFinite(currentMs) && Number.isFinite(nextMs)) {
        merged[code] = extracted;
      } else if (!Number.isFinite(currentMs) && !Number.isFinite(nextMs)) {
        merged[code] = extracted;
      }
    }
    return merged;
  }, [liveQuotes, stockMonitors.latestQuotes, todayDate]);
  mergedQuotesRef.current = mergedQuotes;

  const realHoldingsSummary = useMemo<RealHoldingsSummary | null>(() => {
    if (!holdings.length) return null;
    let totalValue = 0;
    let costBasisTotal = 0;
    let totalPnl = 0;
    let pricedCount = 0;
    let dayPnl = 0;
    let dayPricedCount = 0;
    for (const h of holdings) {
      const shares = Number(h.shares) || 0;
      const cost = Number(h.costPrice) || 0;
      const q = mergedQuotes[h.code];
      const latest = Number(q?.latest ?? q?.price);
      if (shares > 0 && cost > 0) {
        costBasisTotal += cost * shares;
      }
      if (shares > 0 && Number.isFinite(latest) && latest > 0) {
        totalValue += latest * shares;
        pricedCount += 1;
        if (cost > 0) {
          totalPnl += (latest - cost) * shares;
        }
        if (!isQuoteFromPriorSession(q, todayDate)) {
          const preClose = Number(q?.prevClose);
          const changePct = q?.changePct;
          const base = Number.isFinite(preClose) && preClose > 0
            ? preClose
            : typeof changePct === "number" && Number.isFinite(changePct) && changePct > -100 ? latest / (1 + changePct / 100) : Number.NaN;
          if (Number.isFinite(base) && base > 0) {
            dayPnl += (latest - base) * shares;
            dayPricedCount += 1;
          }
        }
      }
    }
    return { count: holdings.length, totalValue, costBasisTotal, totalPnl, pricedCount, dayPnl, dayPricedCount };
  }, [holdings, mergedQuotes, todayDate]);

  const limitUpRibbon = useMemo<LimitUpRibbon | null>(() => {
    const valid = (Array.isArray(limitUps) ? limitUps : [])
      .map(raw => {
        const code = String(raw?.code || "").trim();
        if (!/^\d{6}$/.test(code)) return null;
        const name = String(raw?.name || code).trim();
        const secid = String(raw?.secid || inferSecid(code));
        const boardsRaw = Number(raw?.consecutiveBoards ?? raw?.boards ?? raw?.limitDays ?? 1);
        const boards = Number.isFinite(boardsRaw) && boardsRaw >= 1 ? Math.round(boardsRaw) : 1;
        const firstSealTime = String(raw?.firstSealTime || "").trim();
        const pctRaw = Number(raw?.changePct);
        const changePct = Number.isFinite(pctRaw) ? pctRaw : null;
        const reason = String(raw?.limitReason || raw?.industry || "").trim();
        return { code, name, secid, boards, firstSealTime, changePct, reason };
      })
      .filter((item): item is LimitUpRibbonLeader => Boolean(item));
    if (!valid.length) return null;
    const maxBoards = valid.reduce((max, item) => Math.max(max, item.boards), 1);
    const leaders = [...valid]
      .sort((a, b) =>
        b.boards - a.boards
        || (a.firstSealTime || "99:99:99").localeCompare(b.firstSealTime || "99:99:99")
        || (b.changePct ?? 0) - (a.changePct ?? 0)
      )
      .slice(0, 6);
    return { total: valid.length, maxBoards, leaders };
  }, [limitUps]);

  return {
    plans,
    setPlans,
    activePlans,
    planByCode,
    newsItems,
    refreshing,
    pulseLoading,
    lastRefreshedAt,
    marketPulse,
    pulseState,
    todayDate,
    indexTrendByName,
    mergedQuotes,
    mergedQuotesRef,
    realHoldingsSummary,
    limitUpRibbon,
    refreshCockpit,
    loadMarketPulse
  };
}
