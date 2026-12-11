import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { loadSafeLocalJson, saveSafeLocalJson } from "../../safeStorage";
import { startVisibleInterval } from "../../visiblePolling";
import { buildTimeShare, type TimeShare } from "../market/timeShareModel";
import { analyzeT, isActionable, normalizeTConfig, settleTrades, type TAnalysis, type TConfig, type TReplay, type TTrade } from "./tEngine";
import {
  EMPTY_T_STORE, MAX_T_ITEMS, T_STORE_KEY, collectRolledTradeIdsThrough, configBeforeRolledTradesForDate, inTradingSession, normalizeTStore, rolloverTStoreForDay, secidForCode, shanghaiClock, shanghaiDay, isFreshTQuote, previousOpenT, shouldAlert, withTrades,
  type AlertMemory, type TItem, type TStore
} from "./tStore";
import { userErrorText } from "../../userErrorText";
import { inferAssetType } from "../../domain/securityIdentifiers";

export type TRuntime = {
  share: TimeShare | null;
  analysis: TAnalysis | null;
  replay?: TReplay | null;
  loading: boolean;
  error: string;
  updatedAt: number | null;
  source: string;
  signalNote: string;
  previousOpenNote: string;
};
export type TAssistantApi = ReturnType<typeof useTAssistant>;

const REFRESH_MS = 10_000;
const isStore = (value: unknown) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * 做T助手的数据层（挂在 App 上，切到别的页面也继续跟踪和提醒）：
 * 交易时段每 10 秒（窗口可见时）刷新一次跟踪股票的分时，算出当前信号；出现新的操作信号时弹提示、可选语音播报。
 */
export function useTAssistant({ live, holdings, onAlert, privacyMask = false }: { live: boolean; holdings?: Array<{ code: string; shares?: number; costPrice?: number }> | undefined; onAlert: (message: string) => void; privacyMask?: boolean | undefined }) {
  const [store, setStore] = useState<TStore>(() => normalizeTStore(loadSafeLocalJson<unknown>(T_STORE_KEY, EMPTY_T_STORE, isStore)));
  const [shares, setShares] = useState<Record<string, { share: TimeShare | null; loading: boolean; error: string; updatedAt: number | null; source: string }>>({});
  // 分时按股陆续到达：每只一次根部 setState 会带着整棵应用树重渲染（本 hook 挂在 App 上）。
  // 最新数据即时写 ref（信号计算不等 React），React 状态 250ms 合帧一次提交。
  const sharesRef = useRef<Record<string, { share: TimeShare | null; loading: boolean; error: string; updatedAt: number | null; source: string }>>({});
  type SharesFlushFn = (() => void) & { cancel?: () => void };
  const sharesFlushRef = useRef<SharesFlushFn | null>(null);
  if (!sharesFlushRef.current) {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => { timer = null; setShares({ ...sharesRef.current }); };
    const schedule: SharesFlushFn = () => { if (!timer) timer = setTimeout(flush, 250); };
    schedule.cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
    sharesFlushRef.current = schedule;
  }
  useEffect(() => () => sharesFlushRef.current?.cancel?.(), []);
  const patchShare = (code: string, patch: { share: TimeShare | null; loading: boolean; error: string; updatedAt: number | null; source: string }) => {
    const previous = sharesRef.current[code];
    // 价格与分时点没变就不换引用：下游按引用比较的行组件才不会被牵着渲染。
    const lastOf = (share: TimeShare | null) => share?.points.at(-1);
    const sameShare = previous?.share && patch.share
      && previous.share.date === patch.share.date
      && previous.share.points.length === patch.share.points.length
      && lastOf(previous.share)?.price === lastOf(patch.share)?.price
      && lastOf(previous.share)?.slot === lastOf(patch.share)?.slot
      && lastOf(previous.share)?.time === lastOf(patch.share)?.time
      // 量与均价必须参与比较：分钟进行中的成交量随逐笔增长、VWAP 漂移，
      // 横盘放量/缩量正是信号翻转的场景——不比它们会把整个一分钟内的刷新全部丢弃。
      && lastOf(previous.share)?.volume === lastOf(patch.share)?.volume
      && lastOf(previous.share)?.average === lastOf(patch.share)?.average;
    const nextEntry = sameShare && previous.share && patch.share
      ? { ...patch, share: previous.share }
      : patch;
    if (previous
      && previous.share === nextEntry.share
      && previous.loading === nextEntry.loading
      && previous.error === nextEntry.error
      && previous.source === nextEntry.source) {
      // 内容完全一样：连 updatedAt 的刷新都省掉（否则每轮都有一次全树渲染）
      return;
    }
    sharesRef.current = { ...sharesRef.current, [code]: nextEntry };
    sharesFlushRef.current?.();
  };
  const [volatilities, setVolatilities] = useState<Record<string, number | null>>({});
  const volatilitiesRef = useRef(volatilities);
  volatilitiesRef.current = volatilities;
  const volatilityRetryRef = useRef<Record<string, number>>({});
  const [saveError, setSaveError] = useState(false);
  const [clockTick, setClockTick] = useState(Date.now);
  const storeRef = useRef(store);
  const alerted = useRef<AlertMemory>({});
  const onAlertRef = useRef(onAlert);
  onAlertRef.current = onAlert;
  const privacyMaskRef = useRef(Boolean(privacyMask));
  privacyMaskRef.current = Boolean(privacyMask);
  const mountedRef = useRef(true);
  const inSessionRef = useRef(inTradingSession());

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const commit = useCallback((update: (current: TStore) => TStore) => {
    const next = normalizeTStore(update(storeRef.current));
    storeRef.current = next;
    setStore(next);
    setSaveError(!saveSafeLocalJson(T_STORE_KEY, next, isStore));
  }, []);

  const holdingsRef = useRef(holdings);
  holdingsRef.current = holdings;
  const clockTickRef = useRef(clockTick);
  clockTickRef.current = clockTick;
  const todayKey = shanghaiDay(new Date(clockTick));
  const prevTodayKeyRef = useRef(todayKey);
  useEffect(() => {
    if (prevTodayKeyRef.current !== todayKey) {
      prevTodayKeyRef.current = todayKey;
      volatilitiesRef.current = {};
      setVolatilities({});
    }
    const result = rolloverTStoreForDay(storeRef.current, todayKey, holdingsRef.current);
    if (!result.changed) return;
    storeRef.current = result.store;
    setStore(result.store);
    setSaveError(!saveSafeLocalJson(T_STORE_KEY, result.store, isStore));
    if (result.rolled.length) {
      onAlertRef.current(
        privacyMaskRef.current
          ? `做T助手新交易日已自动滚动 T+1 可卖底仓（${result.rolled.map(r => r.name).join("、")}）`
          : `做T助手新交易日已自动滚动 T+1 可卖底仓：${result.rolled.map(r => `${r.name} ${r.sellableShares}股`).join("、")}`
      );
    }
  }, [todayKey, holdings]);

  useEffect(() => {
    return startVisibleInterval(() => {
      if (shanghaiDay() !== shanghaiDay(new Date(clockTickRef.current))) {
        setClockTick(Date.now());
      }
    }, 30_000, { resumeOnVisible: true });
  }, []);

  const busy = useRef(new Set<string>());
  const queuedManual = useRef(new Map<string, Pick<TItem, "code" | "name" | "secid">>());
  const loadOne = useCallback(async (item: Pick<TItem, "code" | "name" | "secid">, silent: boolean): Promise<void> => {
    if (!window.stockApi?.getChart) return;
    if (busy.current.has(item.code)) {
      if (!silent) {
        queuedManual.current.set(item.code, item);
        patchShare(item.code, { ...(sharesRef.current[item.code] || { share: null, updatedAt: null, source: "" }), loading: true, error: "" });
      }
      return;
    }
    busy.current.add(item.code);
    if (!silent) patchShare(item.code, { ...(sharesRef.current[item.code] || { share: null, updatedAt: null, source: "" }), loading: true, error: "" });
    try {
      const assetType = inferAssetType(item.code) === "etf" ? "etf" : "stock";
      const security: Security = { code: item.code, name: item.name, secid: item.secid, assetType };
      const response = await window.stockApi.getChart(security, "time", { forceRefresh: true });
      const rows = Array.isArray(response) ? response : response?.rows || [];
      const preClose = Number(response?.preClose);
      const volumeUnit = response?.volumeUnit === "lots" || response?.volumeUnit === "shares" ? response.volumeUnit : undefined;
      const share = buildTimeShare(rows, { preClose: Number.isFinite(preClose) && preClose > 0 ? preClose : null, assetType, unitsPerLot: response?.unitsPerLot, volumeUnit });
      if (!share) throw new Error("暂无分时数据");
      const hasItem = () => storeRef.current.items.some(entry => entry.code === item.code);
      if (mountedRef.current && hasItem()) {
        patchShare(item.code, { share, loading: false, error: "", updatedAt: Date.now(), source: String(response?.source || "") });
      }
      const volatilityRetryAt = volatilityRetryRef.current[item.code] || 0;
      if (hasItem() && volatilitiesRef.current[item.code] === undefined && Date.now() >= volatilityRetryAt && window.stockApi?.getChart) {
        // 先占位 5 分钟：请求在途或失败期间不重复发；成功后由 volatilities 的值接管。
        volatilityRetryRef.current[item.code] = Date.now() + 5 * 60_000;
        void window.stockApi.getChart(security, "101", { limit: 15 }).then((dailyRes) => {
          const bars = Array.isArray(dailyRes) ? dailyRes : dailyRes?.rows || [];
          const amplitudes: number[] = [];
          for (let i = Math.max(1, bars.length - 10); i < bars.length; i += 1) {
            const prevClose = Number(bars[i - 1]?.close);
            const high = Number(bars[i]?.high);
            const low = Number(bars[i]?.low);
            if (Number.isFinite(prevClose) && prevClose > 0 && Number.isFinite(high) && Number.isFinite(low) && low > 0 && high >= low) {
              amplitudes.push(((high - low) / prevClose) * 100);
            }
          }
          const avgVol = amplitudes.length ? Number((amplitudes.reduce((s, v) => s + v, 0) / amplitudes.length).toFixed(2)) : null;
          if (mountedRef.current && storeRef.current.items.some(entry => entry.code === item.code)) {
            setVolatilities(curr => ({ ...curr, [item.code]: avgVol }));
          }
        }).catch(() => {
          // Leave transient fetch failures unset (undefined) instead of caching permanent null so subsequent refreshes retry.
        });
      }
    } catch (reason) {
      if (mountedRef.current && storeRef.current.items.some(entry => entry.code === item.code)) {
        const message = userErrorText(reason);
        patchShare(item.code, { ...(sharesRef.current[item.code] || { share: null, updatedAt: null, source: "" }), loading: false, error: message || "分时读取失败" });
      }
    } finally {
      busy.current.delete(item.code);
      const pendingItem = queuedManual.current.get(item.code);
      if (pendingItem) {
        queuedManual.current.delete(item.code);
        if (mountedRef.current && storeRef.current.items.some(entry => entry.code === item.code)) void loadOneRef.current(pendingItem, false);
      }
    }
  }, []);
  const loadOneRef = useRef(loadOne);
  loadOneRef.current = loadOne;

  const loadAll = useCallback(async (silent: boolean) => {
    const queue = [...storeRef.current.items];
    await Promise.all(Array.from({ length: Math.min(2, queue.length) }, async () => {
      while (queue.length) {
        const item = queue.shift();
        if (item) await loadOne(item, silent);
      }
    }));
  }, [loadOne]);

  // 新加的股票、或打开软件时：读一次（非交易时段显示最近一个交易日的分时，方便复盘）。
  const codes = store.items.map(item => item.code).join(",");
  useEffect(() => {
    const missing = storeRef.current.items.filter(item => !sharesRef.current[item.code]);
    missing.forEach(item => { void loadOne(item, false); });
  }, [codes, loadOne]);

  useEffect(() => {
    if (!live || !codes) return;
    const bumpClock = () => setClockTick(current => Math.floor(Date.now() / 30_000) === Math.floor(current / 30_000) ? current : Date.now());
    const stopVisible = startVisibleInterval(() => {
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      const inSession = inTradingSession();
      if (inSession) {
        inSessionRef.current = true;
        bumpClock();
        void loadAll(true);
      } else if (inSessionRef.current) {
        inSessionRef.current = false;
        bumpClock();
        void loadAll(true);
      }
    }, REFRESH_MS);
    const canBgPoll =
      typeof window !== "undefined" &&
      typeof window.setInterval === "function" &&
      typeof document !== "undefined" &&
      Boolean(window.stockApi?.notify || storeRef.current.voice);
    const bgTimer = canBgPoll
      ? window.setInterval(() => {
          if (!window.stockApi?.notify && !storeRef.current.voice) return;
          if (typeof document === "undefined" || !document.hidden) return;
          if (typeof navigator !== "undefined" && navigator.onLine === false) return;
          const inSession = inTradingSession();
          if (inSession) {
            inSessionRef.current = true;
            bumpClock();
            void loadAll(true);
          } else if (inSessionRef.current) {
            inSessionRef.current = false;
            bumpClock();
            void loadAll(true);
          }
        }, 20_000)
      : undefined;
    return () => {
      stopVisible();
      if (bgTimer !== undefined) window.clearInterval(bgTimer);
    };
  }, [live, codes, loadAll, store.voice]);

  const priorStatsByCode = useMemo(() => {
    const byCode: Record<string, Record<string, { rounds: number; wins: number }>> = {};
    for (const item of store.items) {
      const perDay: Record<string, { rounds: number; wins: number }> = {};
      for (const [dayKey, dayMap] of Object.entries(store.trades || {})) {
        const list = dayMap?.[item.code];
        if (!Array.isArray(list) || !list.length) continue;
        const settled = settleTrades(list, item.config, item.code).stats;
        perDay[dayKey] = { rounds: settled.rounds, wins: settled.wins ?? 0 };
      }
      byCode[item.code] = perDay;
    }
    return byCode;
  }, [store.items, store.trades]);

  const runtimes = useMemo(() => {
    const result: Record<string, TRuntime> = {};
    const now = new Date();
    for (const item of store.items) {
      const entry = shares[item.code];
      const share = entry?.share || null;
      const trades = share ? store.trades[share.date]?.[item.code] || [] : [];
      let priorRounds = 0;
      let priorWins = 0;
      const perDay = priorStatsByCode[item.code] || {};
      for (const [dayKey, dayStat] of Object.entries(perDay)) {
        if (share && dayKey === share.date) continue;
        priorRounds += dayStat.rounds;
        priorWins += dayStat.wins;
      }
      const context = { code: item.code, name: item.name };
      const prior = share ? previousOpenT(store, item.code, share.date) : null;
      const effectiveConfig = configBeforeRolledTradesForDate(item, trades, share?.date);
      result[item.code] = {
        share,
        analysis: analyzeT(share, context, effectiveConfig, trades, {
          priorRounds,
          priorWins,
          dailyVolatilityPct: volatilities[item.code] ?? null
        }),
        loading: entry?.loading ?? true,
        error: entry?.error || "",
        updatedAt: entry?.updatedAt ?? null,
        source: entry?.source || "",
        previousOpenNote: prior ? `${prior.date} 登记的${prior.open.kind === "reverse" ? "倒T未接回" : "正T未卖出"} ${prior.open.shares} 股。请核对券商实际持仓及今日可卖；旧成交不会自动转成今天的操作。` : "",
        signalNote: !live ? "已暂停实时刷新，下面保留上次分析供参考"
          : entry?.error ? "行情读取失败，暂停操作提示；下面保留上次分析供参考"
          : share && share.date !== shanghaiDay(now) ? `历史参考：${share.date} 分时，不是当前交易日的操作信号`
          : !inTradingSession(now) ? "非交易时段参考：不发实时操作提醒"
          : share && !isFreshTQuote(share.date, share.points.at(-1)?.time, now) ? "行情延迟或时间异常，暂停操作提示，请刷新核对"
          : ""
      };
    }
    return result;
  }, [store, shares, volatilities, clockTick, live, priorStatsByCode]);

  // 新信号提醒：只在交易时段、只提醒最新一分钟的信号。
  useEffect(() => {
    if (!live || !inTradingSession()) return;
    const nowMs = Date.now(), clock = shanghaiClock();
    const messages: string[] = [];
    let primaryItem: TItem | null = null;
    for (const item of store.items) {
      const runtime = runtimes[item.code];
      const analysis = runtime?.analysis;
      if (!analysis || runtime.signalNote || !isActionable(analysis.signal)) continue;
      const { signal } = analysis;
      if (!shouldAlert(alerted.current, item.code, signal.action, analysis.time, nowMs, clock, runtime.share?.date)) continue;
      alerted.current[item.code] = { action: signal.action, at: nowMs, date: runtime.share?.date || "", signalTime: analysis.time };
      if (!primaryItem) primaryItem = item;
      const digits = analysis.priceDigits ?? 2;
      messages.push(
        privacyMaskRef.current
          ? `${item.name}：${signal.title}，参考价 ${signal.price.toFixed(digits)}`
          : `${item.name}：${signal.title} ${signal.shares} 股，参考价 ${signal.price.toFixed(digits)}`
      );
    }
    if (!messages.length) return;
    const alertText = `做T提示 · ${messages.join("；")}`;
    onAlertRef.current(alertText);
    const isBackgrounded =
      typeof document !== "undefined" &&
      (document.hidden || (typeof document.hasFocus === "function" && !document.hasFocus()));
    if (isBackgrounded && typeof window !== "undefined" && typeof window.stockApi?.notify === "function") {
      type NotifyFn = (message: {
        title: string;
        body?: string;
        code?: string;
        name?: string;
        secid?: string;
        targetView?: string;
      }) => Promise<{ shown: boolean }>;
      const notify = window.stockApi.notify as unknown as NotifyFn;
      const target = primaryItem;
      void notify({
        title: "做T助手盘中信号",
        body: alertText,
        ...(target ? { code: target.code, name: target.name, secid: target.secid, targetView: "dashboard" } : {})
      }).catch(() => undefined);
    }
    const synthesis = typeof window !== "undefined" ? window.speechSynthesis : undefined;
    if (store.voice && synthesis && typeof SpeechSynthesisUtterance !== "undefined") {
      const utterance = new SpeechSynthesisUtterance(`做T提示，${messages.join("。")}`);
      utterance.lang = "zh-CN";
      utterance.rate = 1.05;
      synthesis.speak(utterance);
    }
  }, [runtimes, live, store.items, store.voice]);

  const addStock = useCallback((security: { code: string; name: string; secid?: string; assetType?: Security["assetType"] }, config?: Partial<TConfig>) => {
    const code = String(security.code || "").trim();
    if (
      !/^\d{6}$/.test(code) ||
      security.assetType === "convertibleBond" ||
      inferAssetType(code) === "convertibleBond" ||
      /^(?:900|200)\d{3}$/.test(code)
    ) {
      return "只支持 6 位代码的 A 股或 ETF";
    }
    const exists = storeRef.current.items.find(item => item.code === code);
    if (!exists && storeRef.current.items.length >= MAX_T_ITEMS) return `最多同时跟踪 ${MAX_T_ITEMS} 只`;
    commit(current => {
      const others = current.items.filter(item => item.code !== code);
      const base = exists ? exists.config : null;
      const resolvedName = security.name || exists?.name || code;
      const merged = normalizeTConfig({ ...(base || {}), ...(config || {}) }, code, resolvedName);
      const rolledTradeIds = exists
        ? (config?.baseShares !== undefined && merged.baseShares !== exists.config.baseShares
            ? collectRolledTradeIdsThrough(current, code, shanghaiDay())
            : exists.rolledTradeIds)
        : (config?.baseShares !== undefined ? collectRolledTradeIdsThrough(current, code, shanghaiDay()) : undefined);
      const next: TItem = {
        code,
        name: resolvedName,
        secid: security.secid || exists?.secid || secidForCode(code),
        config: merged,
        addedAt: exists?.addedAt || new Date().toISOString(),
        ...(rolledTradeIds ? { rolledTradeIds } : {})
      };
      return { ...current, items: exists ? current.items.map(item => item.code === code ? next : item) : [...others, next] };
    });
    return "";
  }, [commit]);

  const removeStock = useCallback((code: string) => {
    commit(current => ({ ...current, items: current.items.filter(item => item.code !== code) }));
    queuedManual.current.delete(code);
    delete alerted.current[code];
    delete volatilitiesRef.current[code];
    delete volatilityRetryRef.current[code];
    const nextShares = { ...sharesRef.current };
    delete nextShares[code];
    sharesRef.current = nextShares;
    setVolatilities(current => { const next = { ...current }; delete next[code]; return next; });
    setShares(current => { const next = { ...current }; delete next[code]; return next; });
  }, [commit]);

  const updateConfig = useCallback((code: string, patch: Partial<TConfig>) => {
    commit(current => ({
      ...current,
      items: current.items.map(item => {
        if (item.code !== code) return item;
        const nextConfig = normalizeTConfig({ ...item.config, ...patch }, code, item.name);
        const rolledTradeIds = patch.baseShares !== undefined && nextConfig.baseShares !== item.config.baseShares
          ? collectRolledTradeIdsThrough(current, code, shanghaiDay())
          : item.rolledTradeIds;
        return {
          ...item,
          config: nextConfig,
          ...(rolledTradeIds ? { rolledTradeIds } : {})
        };
      })
    }));
  }, [commit]);

  const addTrade = useCallback((day: string, code: string, trade: Omit<TTrade, "id">) => {
    try {
      commit(current => withTrades(current, day, code, list => [...list, { ...trade, id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}` }]));
      return "";
    } catch (error) {
      return userErrorText(error, "成交登记失败");
    }
  }, [commit]);

  const removeTrade = useCallback((day: string, code: string, id: string) => {
    commit(current => withTrades(current, day, code, list => list.filter(trade => trade.id !== id)));
  }, [commit]);

  const setVoice = useCallback((voice: boolean) => {
    if (!voice) window.speechSynthesis?.cancel();
    commit(current => ({ ...current, voice }));
  }, [commit]);
  const setShowReplay = useCallback((showReplay: boolean) => commit(current => ({ ...current, showReplay })), [commit]);
  const refresh = useCallback((code?: string) => {
    const item = code ? storeRef.current.items.find(entry => entry.code === code) : null;
    return item ? loadOne(item, false) : loadAll(false);
  }, [loadAll, loadOne]);

  return { store, runtimes, saveError, addStock, removeStock, updateConfig, addTrade, removeTrade, setVoice, setShowReplay, refresh };
}
