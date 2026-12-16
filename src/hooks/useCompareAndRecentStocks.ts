import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { inferAssetType, inferSecid } from "../domain/securityIdentifiers";
import type { AppToastAction } from "../features/cockpit/cockpitAdd";
import type { AnalysisPayload } from "../features/market/analysisTypes";
import { loadSafeLocalJson, saveSafeLocalJson } from "../safeStorage";
import { isUsableSecurityCollection, uniqueSecurities } from "../securitySelection";

export const RECENT_STOCKS_STORAGE_KEY = "a-stock-radar:recent-stocks:v1";
export const COMPARE_SELECTION_STORAGE_KEY = "a-stock-radar:compare-selection";
export const COMPARE_SELECTION_UPDATED_EVENT = "a-stock-radar:compare-selection-updated";

type CandidateSourceItem = {
  code?: unknown;
  name?: unknown;
  secid?: unknown;
  thscode?: unknown;
  marketName?: unknown;
  assetType?: unknown;
};

export function buildCompareCandidates(sources: {
  payloadSecurity?: CandidateSourceItem | null | undefined;
  limitUps: readonly CandidateSourceItem[];
  holdings: readonly CandidateSourceItem[];
  favoriteItems: readonly CandidateSourceItem[];
  observationItems: readonly CandidateSourceItem[];
}): Security[] {
  const merged = new Map<string, Security>();
  const add = (item: CandidateSourceItem) => {
    const code = String(item?.code || "");
    if (!/^\d{6}$/.test(code) || merged.has(code)) return;
    merged.set(code, {
      code,
      name: String(item?.name || code),
      secid: String(item?.secid || ""),
      ...(typeof item?.thscode === "string" ? { thscode: item.thscode } : {}),
      ...(typeof item?.marketName === "string" ? { marketName: item.marketName } : {}),
      ...(item?.assetType === "convertibleBond" || item?.assetType === "etf" || item?.assetType === "stock"
        ? { assetType: item.assetType }
        : {})
    });
  };
  if (sources.payloadSecurity) add(sources.payloadSecurity);
  sources.limitUps.forEach(add);
  sources.holdings.forEach(add);
  sources.favoriteItems.forEach(add);
  sources.observationItems.forEach(add);
  return [...merged.values()];
}

export function buildQuickPicks(sources: {
  recentStocks: readonly Security[];
  holdings: readonly Security[];
  favoriteItems: readonly Security[];
  holdingCodeSet: ReadonlySet<string>;
  favoriteCodes: ReadonlySet<string>;
}): Array<{ security: Security; badge: string }> {
  const out: Array<{ security: Security; badge: string }> = [];
  const seen = new Set<string>();
  const push = (sec: Security, badge: string) => {
    if (!sec?.code || !/^\d{6}$/.test(sec.code) || seen.has(sec.code)) return;
    seen.add(sec.code);
    out.push({ security: sec, badge });
  };
  sources.recentStocks.forEach(sec =>
    push(
      sec,
      sources.holdingCodeSet.has(sec.code)
        ? "最近·持仓"
        : sources.favoriteCodes.has(sec.code)
          ? "最近·自选"
          : "最近"
    )
  );
  sources.holdings.forEach(h => push(h, "持仓"));
  sources.favoriteItems.forEach(f => push(f, "自选"));
  return out.slice(0, 7);
}

export type UseCompareAndRecentStocksOptions = {
  payload: AnalysisPayload | null;
  limitUps: readonly CandidateSourceItem[];
  holdings: readonly Security[];
  favoriteItems: readonly Security[];
  observationItems: readonly Security[];
  holdingCodeSet: ReadonlySet<string>;
  favoriteCodes: ReadonlySet<string>;
  onNavigateCompare: () => void;
  showToast: (message: string, action?: AppToastAction) => void;
};

export function useCompareAndRecentStocks({
  payload,
  limitUps,
  holdings,
  favoriteItems,
  observationItems,
  holdingCodeSet,
  favoriteCodes,
  onNavigateCompare,
  showToast
}: UseCompareAndRecentStocksOptions) {
  const [recentStocks, setRecentStocks] = useState<Security[]>(() =>
    uniqueSecurities(loadSafeLocalJson<unknown>(RECENT_STOCKS_STORAGE_KEY, [], isUsableSecurityCollection)).slice(0, 8)
  );
  const [compareSelection, setCompareSelection] = useState<Security[]>(() =>
    uniqueSecurities(loadSafeLocalJson<unknown>(COMPARE_SELECTION_STORAGE_KEY, [], isUsableSecurityCollection)).slice(0, 6)
  );

  const onNavigateCompareRef = useRef(onNavigateCompare);
  onNavigateCompareRef.current = onNavigateCompare;

  useEffect(() => {
    const code = String(payload?.security?.code || "").trim();
    if (!/^\d{6}$/.test(code)) return;
    const resolvedName = String(payload?.quote?.name || payload?.security?.name || code).trim() || code;
    const entry: Security = {
      code,
      name: resolvedName,
      secid: payload?.security?.secid || inferSecid(code),
      ...(payload?.security?.assetType ? { assetType: payload.security.assetType } : { assetType: inferAssetType(code) }),
      ...(payload?.security?.marketName ? { marketName: payload.security.marketName } : {})
    };
    setRecentStocks(prev => {
      if (prev[0]?.code === entry.code && prev[0]?.name === entry.name) return prev;
      const next = [entry, ...prev.filter(item => item.code !== entry.code)].slice(0, 8);
      try {
        saveSafeLocalJson(RECENT_STOCKS_STORAGE_KEY, next, isUsableSecurityCollection);
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, [
    payload?.security?.code,
    payload?.security?.name,
    payload?.security?.secid,
    payload?.security?.assetType,
    payload?.security?.marketName,
    payload?.quote?.name
  ]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    const onCompareSync = (event: Event) => {
      const detail = (event as CustomEvent<Security[]>).detail;
      if (Array.isArray(detail)) {
        setCompareSelection(uniqueSecurities(detail).slice(0, 6));
      }
    };
    window.addEventListener(COMPARE_SELECTION_UPDATED_EVENT, onCompareSync);
    return () => {
      if (typeof window.removeEventListener === "function") {
        window.removeEventListener(COMPARE_SELECTION_UPDATED_EVENT, onCompareSync);
      }
    };
  }, []);

  const compareCandidates = useMemo(
    () =>
      buildCompareCandidates({
        payloadSecurity: payload?.security,
        limitUps,
        holdings,
        favoriteItems,
        observationItems
      }),
    [payload?.security, limitUps, holdings, favoriteItems, observationItems]
  );

  const compareCodes = useMemo(() => new Set(compareSelection.map(s => s.code)), [compareSelection]);

  const quickPicks = useMemo(
    () =>
      buildQuickPicks({
        recentStocks,
        holdings,
        favoriteItems,
        holdingCodeSet,
        favoriteCodes
      }),
    [recentStocks, holdings, favoriteItems, holdingCodeSet, favoriteCodes]
  );

  const handleBatchCompare = useCallback((securities: Security[]) => {
    const next = uniqueSecurities(securities).slice(0, 6);
    if (!next.length) return;
    setCompareSelection(next);
    saveSafeLocalJson(COMPARE_SELECTION_STORAGE_KEY, next, isUsableSecurityCollection);
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(new CustomEvent(COMPARE_SELECTION_UPDATED_EVENT, { detail: next }));
    }
    onNavigateCompareRef.current();
    showToast(`已将 ${next.length} 只股票送入多股对比`);
  }, [showToast]);

  const handleAddToCompare = useCallback((security: Security, openNow = false) => {
    if (!security?.code || !/^\d{6}$/.test(security.code)) return;
    const current = uniqueSecurities(
      loadSafeLocalJson<unknown>(COMPARE_SELECTION_STORAGE_KEY, compareSelection, isUsableSecurityCollection)
    ).slice(0, 6);
    const exists = current.some(item => item.code === security.code);
    if (exists && openNow) {
      onNavigateCompareRef.current();
      return;
    }
    if (exists) {
      const removed = current.filter(item => item.code !== security.code);
      setCompareSelection(removed);
      saveSafeLocalJson(COMPARE_SELECTION_STORAGE_KEY, removed, isUsableSecurityCollection);
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(new CustomEvent(COMPARE_SELECTION_UPDATED_EVENT, { detail: removed }));
      }
      showToast(`已将 ${security.name || security.code} 移出多股对比`);
      return;
    }
    const next = uniqueSecurities([security, ...current]).slice(0, 6);
    setCompareSelection(next);
    saveSafeLocalJson(COMPARE_SELECTION_STORAGE_KEY, next, isUsableSecurityCollection);
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(new CustomEvent(COMPARE_SELECTION_UPDATED_EVENT, { detail: next }));
    }
    if (openNow) {
      onNavigateCompareRef.current();
    } else {
      showToast(`已将 ${security.name || security.code} 加入多股对比（共 ${next.length}/6 只）`, {
        label: "去看对比",
        view: "compare"
      });
    }
  }, [compareSelection, showToast]);

  return {
    recentStocks,
    compareSelection,
    compareCodes,
    compareCandidates,
    quickPicks,
    handleBatchCompare,
    handleAddToCompare
  };
}
