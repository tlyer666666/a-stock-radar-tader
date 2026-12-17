import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createCollectionWriter } from "../../collectionWriter";
import { mutateWatchlist } from "./watchlistIO";
import { initialSettings, normalizeSettings } from "../../domain/settings";
import { createLatestSettingsWriter } from "../../latestSettingsWriter";
import { shanghaiDateTag } from "../../dateUtils";
import { mergeObservationPool, refreshObservationDays } from "../../observationPool";
import type { AnalysisPayload } from "../market/analysisTypes";
import { settleHoldingsForDay, type HoldingTradeSide } from "./holdingsCore";
import { userErrorText } from "../../userErrorText";

type UseWorkspaceCollectionsOptions = {
  payload: AnalysisPayload | null;
  showToast: (message: string) => void;
  privacyMask?: boolean | undefined;
};

export function useWorkspaceCollections({
  payload,
  showToast,
  privacyMask = false
}: UseWorkspaceCollectionsOptions) {
  const [watchlist, setWatchlist] = useState<WatchItem[]>([]);
  const [holdings, setHoldings] = useState<HoldingItem[]>([]);
  const [settings, setSettings] = useState<Settings>(initialSettings);
  const [settingsLoadState, setSettingsLoadState] = useState<"loading" | "ready" | "failed">("loading");
  const [version, setVersion] = useState("0.1.0");

  const watchlistRef = useRef<WatchItem[]>([]);
  const holdingsRef = useRef<HoldingItem[]>([]);
  const watchlistLoaded = useRef(false);
  const watchlistReady = useRef<Promise<boolean>>(Promise.resolve(false));
  const holdingsLoaded = useRef(false);
  const settingsRef = useRef<Settings>(normalizeSettings(initialSettings));
  const settingsLoaded = useRef(false);
  const settingsMountedRef = useRef(true);
  const settingsLoadRequestId = useRef(0);
  const privacyMaskRef = useRef(Boolean(privacyMask));
  privacyMaskRef.current = Boolean(privacyMask);

  const holdingsWriter = useRef<ReturnType<typeof createCollectionWriter<HoldingItem>> | null>(null);
  const settingsWriterRef = useRef<ReturnType<typeof createLatestSettingsWriter<Settings>> | null>(null);

  if (!holdingsWriter.current) {
    holdingsWriter.current = createCollectionWriter<HoldingItem>({
      read: () => holdingsRef.current,
      persist: next => window.stockApi.saveHoldings(next),
      accept: saved => {
        holdingsRef.current = saved;
        setHoldings(saved);
      }
    });
  }
  if (!settingsWriterRef.current) {
    settingsWriterRef.current = createLatestSettingsWriter<Settings>({
      read: () => settingsRef.current,
      normalize: normalizeSettings,
      persist: next => window.stockApi.saveSettings(next),
      accept: saved => {
        settingsLoadRequestId.current += 1;
        settingsRef.current = saved;
        setSettings(saved);
      }
    });
  }

  useEffect(() => {
    settingsRef.current = normalizeSettings(settings);
  }, [settings]);

  useEffect(() => {
    let active = true;
    let reportedFailure = false;
    const failed = () => {
      if (active && !reportedFailure) {
        reportedFailure = true;
        showToast("部分本地设置未加载，可继续使用趋势工作台");
      }
    };
    // Independent reads publish independently; a slow collection must not hide
    // another successful read. The promise boundary also contains sync bridges.
    watchlistReady.current = Promise.resolve().then(() => window.stockApi.getWatchlist()).then(value => {
      if (!active) return false;
      if (!Array.isArray(value)) { failed(); return false; }
      const refreshed = refreshObservationDays(value);
      watchlistLoaded.current = true;
      watchlistRef.current = refreshed.items;
      setWatchlist(refreshed.items);
      if (refreshed.changed) {
        void mutateWatchlist(current => refreshObservationDays(current).items, {
          accept: saved => {
            if (!active) return;
            watchlistRef.current = saved;
            setWatchlist(saved);
          }
        }).catch(() => undefined);
      }
      return true;
    }).catch(() => { failed(); return false; });
    Promise.resolve().then(() => window.stockApi.getHoldings()).then(value => {
      if (!active) return;
      if (!Array.isArray(value)) { failed(); return; }
      const settled = settleHoldingsForDay(value);
      holdingsLoaded.current = true;
      holdingsRef.current = settled.items;
      setHoldings(settled.items);
      if (settled.changed) {
        void holdingsWriter.current!(current => settleHoldingsForDay(current).items).catch(() => undefined);
      }
    }).catch(failed);
    Promise.resolve().then(() => window.stockApi.getVersion()).then(value => {
      if (active) setVersion(value);
    }).catch(failed);
    return () => { active = false; };
  }, [showToast]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.setInterval !== "function") return undefined;
    let lastDay = shanghaiDateTag();
    const timer = window.setInterval(() => {
      const today = shanghaiDateTag();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(today) || today === lastDay) return;
      lastDay = today;
      if (holdingsLoaded.current && settleHoldingsForDay(holdingsRef.current, today).changed) {
        void holdingsWriter.current!(current => settleHoldingsForDay(current, today).items).catch(() => undefined);
      }
      if (watchlistLoaded.current && refreshObservationDays(watchlistRef.current, today).changed) {
        void mutateWatchlist(current => refreshObservationDays(current, today).items, {
          accept: saved => {
            watchlistRef.current = saved;
            setWatchlist(saved);
          }
        }).catch(() => undefined);
      }
    }, 30_000);
    return () => {
      if (typeof window.clearInterval === "function") window.clearInterval(timer);
    };
  }, []);

  const refreshSettings = useCallback(() => {
    const requestId = ++settingsLoadRequestId.current;
    return Promise.resolve().then(() => window.stockApi.getSettings()).then(value => {
      if (!settingsMountedRef.current || requestId !== settingsLoadRequestId.current) return null;
      const loaded = normalizeSettings(value);
      settingsRef.current = loaded;
      settingsLoaded.current = true;
      setSettings(loaded);
      setSettingsLoadState("ready");
      return loaded;
    }).catch(() => {
      if (settingsMountedRef.current && requestId === settingsLoadRequestId.current && !settingsLoaded.current) {
        setSettingsLoadState("failed");
      }
      return null;
    });
  }, []);

  useEffect(() => {
    settingsMountedRef.current = true;
    void refreshSettings();
    return () => { settingsMountedRef.current = false; };
  }, [refreshSettings]);

  const persistSettings = useCallback((patch: Partial<Settings> | ((current: Settings) => Partial<Settings>)) => {
    if (!settingsLoaded.current) {
      return Promise.reject(new Error("本地设置尚未成功读取，请重新加载后再保存，原配置未更改。"));
    }
    settingsLoadRequestId.current += 1;
    return settingsWriterRef.current!(patch);
  }, []);

  const setThemeMode = useCallback(async (theme: Settings["theme"]) => {
    try { await persistSettings({ theme }); }
    catch { showToast("主题保存失败"); }
  }, [persistSettings, showToast]);

  const mergeWatchlistObservations = useCallback(async (recent: WatchItem[], waitForReady = false) => {
    if (!recent.length) return;
    if (waitForReady && !(await watchlistReady.current)) return;
    if (!watchlistLoaded.current) return;
    await mutateWatchlist(current => mergeObservationPool(current, recent), { accept: saved => { watchlistRef.current = saved; setWatchlist(saved); } });
  }, []);

  const observationItems = useMemo(
    () => watchlist.filter(item =>
      item.autoAdded &&
      Number(item.tradingDaysSince) >= 1 &&
      Number(item.tradingDaysSince) <= 10
    ),
    [watchlist]
  );
  const favoriteItems = useMemo(
    () => watchlist.filter(item => item.favorite || !item.autoAdded),
    [watchlist]
  );
  const favoriteCodes = useMemo(() => new Set(favoriteItems.map(item => item.code)), [favoriteItems]);
  const isFavorite = useMemo(
    () => !!payload && favoriteItems.some(item => item.code === payload.security.code),
    [payload, favoriteItems]
  );

  const toggleFavorite = useCallback(async (security = payload?.security) => {
    if (!security) return;
    if (!watchlistLoaded.current) { showToast("自选列表尚未加载，请稍后重试"); return; }
    let removed = false;
    try {
      await mutateWatchlist(current => {
        const existing = current.find(item => item.code === security.code);
        const currentlyFavorite = Boolean(existing && (existing.favorite || !existing.autoAdded));
        removed = currentlyFavorite;
        const next: WatchItem[] = currentlyFavorite
          ? existing?.autoAdded
            ? current.map(item =>
                item.code === security.code
                  ? (() => {
                      const updated = { ...item, favorite: false };
                      delete updated.favoriteAddedAt;
                      return updated;
                    })()
                  : item
              )
            : current.filter(item => item.code !== security.code)
          : existing
            ? current.map(item =>
                item.code === security.code
                  ? { ...item, favorite: true, favoriteAddedAt: new Date().toISOString() }
                  : item
              )
            : [
                ...current,
                {
                  ...security,
                  createdAt: new Date().toISOString(),
                  favoriteAddedAt: new Date().toISOString(),
                  favorite: true,
                  autoAdded: false,
                  note: ""
                }
              ];
        return next;
      }, { accept: saved => { watchlistRef.current = saved; setWatchlist(saved); } });
      showToast(removed ? "已移出自选监控" : "已加入自选监控");
    } catch { showToast("自选保存失败，已保留原有列表"); }
  }, [payload?.security, showToast]);

  const removeObservation = useCallback(async (security: WatchItem) => {
    if (!watchlistLoaded.current) { showToast("观察列表尚未加载，请稍后重试"); return; }
    try {
      await mutateWatchlist(current => current.flatMap(item => item.code !== security.code
        ? [item]
        : item.favorite || !item.autoAdded ? [{ ...item, autoAdded: false }] : []),
        { accept: saved => { watchlistRef.current = saved; setWatchlist(saved); } });
      showToast("已从当前观察列表移除");
    } catch { showToast("观察列表保存失败，已保留原有列表"); }
  }, [showToast]);

  const saveHoldings = useCallback(async (update: (items: HoldingItem[]) => HoldingItem[]) => {
    if (!holdingsLoaded.current) { showToast("持仓列表尚未加载，请稍后重试"); return false; }
    let validationError: Error | null = null;
    try {
      await holdingsWriter.current!(current => {
        try {
          return update(current);
        } catch (err) {
          validationError = err instanceof Error ? err : new Error(String(err));
          throw validationError;
        }
      });
      return true;
    } catch {
      if (validationError) throw validationError;
      showToast("持仓保存失败，未覆盖原有数据");
      return false;
    }
  }, [showToast]);

  const addFavoriteSecurity = useCallback(async (security: Security) => {
    const code = String(security?.code || "").trim();
    if (!code) return;
    if (!watchlistLoaded.current) { showToast("自选列表尚未加载，请稍后重试"); return; }
    let alreadyFavorite = false;
    try {
      await mutateWatchlist(current => {
        const existing = current.find(item => item.code === code);
        const currentlyFavorite = Boolean(existing && (existing.favorite || !existing.autoAdded));
        if (currentlyFavorite) {
          alreadyFavorite = true;
          return current;
        }
        const nowIso = new Date().toISOString();
        if (existing) {
          return current.map(item =>
            item.code === code
              ? { ...item, favorite: true, favoriteAddedAt: nowIso }
              : item
          );
        }
        return [
          ...current,
          {
            ...security,
            code,
            name: String(security.name || code),
            secid: String(security.secid || ""),
            createdAt: nowIso,
            favoriteAddedAt: nowIso,
            favorite: true,
            autoAdded: false,
            note: ""
          }
        ];
      }, { accept: saved => { watchlistRef.current = saved; setWatchlist(saved); } });
      showToast(alreadyFavorite ? `${security.name || code} ${code} 已在自选股中` : "已加入自选监控");
    } catch {
      showToast("自选保存失败，已保留原有列表");
    }
  }, [showToast]);

  const addFavoriteSecurities = useCallback(async (securities: Security[]) => {
    if (!securities.length) return;
    if (!watchlistLoaded.current) { showToast("自选列表尚未加载，请稍后重试"); return; }
    let addedCount = 0;
    try {
      await mutateWatchlist(current => {
        const next = [...current];
        const byCode = new Map(next.map((item, idx) => [item.code, idx]));
        const nowIso = new Date().toISOString();
        for (const sec of securities) {
          const code = String(sec?.code || "").trim();
          if (!/^\d{6}$/.test(code)) continue;
          const idx = byCode.get(code);
          if (idx === undefined) {
            byCode.set(code, next.length);
            next.push({
              ...sec,
              code,
              name: String(sec.name || code),
              secid: String(sec.secid || ""),
              createdAt: nowIso,
              favoriteAddedAt: nowIso,
              favorite: true,
              autoAdded: false,
              note: ""
            });
            addedCount += 1;
          } else {
            const existing = next[idx];
            if (existing && !existing.favorite && existing.autoAdded) {
              next[idx] = { ...existing, favorite: true, favoriteAddedAt: nowIso };
              addedCount += 1;
            }
          }
        }
        return next;
      }, { accept: saved => { watchlistRef.current = saved; setWatchlist(saved); } });
      showToast(addedCount > 0 ? `已批量加入 ${addedCount} 只股票到自选监控` : "所选股票均已在自选监控中");
    } catch {
      showToast("批量加入自选保存失败，已保留原有列表");
    }
  }, [showToast]);

  const handleQuickHoldingTrade = useCallback(async (input: {
    code: string;
    name?: string;
    secid?: string;
    side: HoldingTradeSide;
    shares: number;
    price: number;
    diluteCost?: boolean;
  }) => {
    const { applyHoldingTrade, appendHoldingTradeRecord } = await import("./holdingsLedger");
    const preview = applyHoldingTrade({
      items: holdingsRef.current,
      code: input.code,
      ...(input.name ? { name: input.name } : {}),
      ...(input.secid ? { secid: input.secid } : {}),
      side: input.side,
      shares: input.shares,
      price: input.price,
      ...(input.diluteCost !== undefined ? { diluteCost: input.diluteCost } : {})
    });
    if (!preview.ok) {
      showToast(preview.error);
      return false;
    }
    let feedback = preview.summary;
    let settledRealizedPnl: number | null = preview.realizedPnl;
    let settledDilutedPnl: number | undefined = preview.dilutedPnl;
    let settledName = input.name || holdingsRef.current.find(item => item.code === input.code)?.name || input.code;
    let validationMessage = "";
    try {
      const saved = await saveHoldings(current => {
        const prevItem = current.find(item => item.code === input.code);
        const outcome = applyHoldingTrade({
          items: current,
          code: input.code,
          ...(input.name ? { name: input.name } : {}),
          ...(input.secid ? { secid: input.secid } : {}),
          side: input.side,
          shares: input.shares,
          price: input.price,
          ...(input.diluteCost !== undefined ? { diluteCost: input.diluteCost } : {})
        });
        if (!outcome.ok) {
          validationMessage = outcome.error;
          throw new Error(outcome.error);
        }
        feedback = outcome.summary;
        settledRealizedPnl = outcome.realizedPnl;
        settledDilutedPnl = outcome.dilutedPnl;
        settledName = input.name || prevItem?.name || outcome.nextItems.find(item => item.code === input.code)?.name || input.code;
        return outcome.nextItems;
      });
      if (saved && feedback) {
        // 持仓已落盘：流水写失败只提示并照常返回 true（关闭弹窗），避免用户重复提交造成重复记账。
        let ledgerWarning = "";
        try {
          appendHoldingTradeRecord({
            code: input.code,
            name: settledName,
            side: input.side,
            shares: input.shares,
            price: input.price,
            realizedPnl: settledRealizedPnl,
            dilutedPnl: settledDilutedPnl
          });
        } catch (ledgerError) {
          ledgerWarning = userErrorText(ledgerError, "持仓已更新，但这笔成交流水未能保存，请勿重复提交本笔交易");
        }
        const visibleFeedback = privacyMaskRef.current
          ? `${settledName} 已完成${input.side === "buy" ? "加仓" : "减仓"}记账`
          : feedback;
        showToast(ledgerWarning ? `${visibleFeedback}；${ledgerWarning}` : visibleFeedback);
        return true;
      }
      return false;
    } catch (error) {
      showToast(validationMessage || (userErrorText(error, "加减仓记账失败")));
      return false;
    }
  }, [saveHoldings, showToast]);

  return {
    watchlist,
    holdings,
    settings,
    settingsRef,
    settingsLoadState,
    version,
    refreshSettings,
    persistSettings,
    setThemeMode,
    mergeWatchlistObservations,
    observationItems,
    favoriteItems,
    favoriteCodes,
    isFavorite,
    toggleFavorite,
    removeObservation,
    saveHoldings,
    addFavoriteSecurity,
    addFavoriteSecurities,
    handleQuickHoldingTrade
  };
}
