import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isTradingDay } from "./features/notes/notesModel";
import { loadSafeLocalJson, saveSafeLocalJson } from "./safeStorage";
import { startVisibleInterval, whenVisible } from "./visiblePolling";

export function isBeijingTradingSession(now = Date.now()): boolean {
  const cn = new Date(now + 8 * 3600_000);
  const date = cn.toISOString().slice(0, 10);
  if (!isTradingDay(date)) return false;
  const minute = cn.getUTCHours() * 60 + cn.getUTCMinutes();
  return (minute >= 9 * 60 + 25 && minute < 11 * 60 + 30) || (minute >= 13 * 60 && minute < 15 * 60);
}
import {
  evaluateStockMonitor,
  normalizeStockMonitorConfig,
  normalizeStockMonitorRules,
  type StockMonitorConfig,
  type StockMonitorEvaluation,
  type StockMonitorSnapshot
} from "./stockMonitorRules";

export type StockMonitorAlert = { id: string; code: string; name: string; triggeredAt: string; detail: string };
type MonitorStorage = { configs: Record<string, StockMonitorConfig>; alerts: StockMonitorAlert[] };
export const STOCK_MONITOR_STORAGE_KEY = "a-stock-radar:stock-monitors:v1";
export const STOCK_MONITORS_UPDATED_EVENT = "a-stock-radar:stock-monitors-updated";

type PollingOptions = {
  getSnapshot: (item: Security) => Promise<StockMonitorSnapshot>;
  onSnapshot: (item: Security, snapshot: StockMonitorSnapshot, config: StockMonitorConfig) => void;
  onError: (item: Security, error: unknown, config: StockMonitorConfig) => void;
  onRefreshing: (refreshing: boolean) => void;
};

// One shared in-flight batch survives reconfiguration so replacing a rule or
// pausing never creates another set of four concurrent requests.
export function createStockMonitorPolling(options: PollingOptions) {
  let generation = 0;
  let enabled = false;
  let busy = false;
  let fingerprint = "";
  let items: Security[] = [];
  let configs: Record<string, StockMonitorConfig> = {};
  const configure = (nextItems: Security[], nextConfigs: Record<string, StockMonitorConfig>, live: boolean) => {
    items = nextItems;
    configs = nextConfigs;
    const nextFingerprint = JSON.stringify([live, nextItems.filter(item => nextConfigs[item.code]?.enabled).map(item => [item.code, nextConfigs[item.code]]).sort((left, right) => String(left[0]).localeCompare(String(right[0])))]);
    if (fingerprint === nextFingerprint) return false;
    fingerprint = nextFingerprint;
    generation += 1;
    enabled = live;
    if (!live) options.onRefreshing(false);
    return true;
  };
  const poll = async (): Promise<void> => {
    if (busy || !enabled) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    const epoch = generation;
    const pending = items.filter(item => configs[item.code]?.enabled);
    if (!pending.length) return;
    busy = true;
    options.onRefreshing(true);
    try {
      await Promise.all(Array.from({ length: Math.min(4, pending.length) }, async () => {
        while (pending.length && enabled && epoch === generation) {
          const item = pending.shift();
          if (!item) return;
          const config = configs[item.code];
          if (!config?.enabled) continue;
          try {
            const snapshot = await options.getSnapshot(item);
            if (enabled && epoch === generation) options.onSnapshot(item, snapshot, config);
          } catch (error) {
            if (enabled && epoch === generation) options.onError(item, error, config);
          }
        }
      }));
    } finally {
      busy = false;
      if (enabled) options.onRefreshing(false);
      if (enabled && epoch !== generation) await poll();
    }
  };
  return { configure, poll, stop: () => configure([], {}, false) };
}

export const sameRuntimeEvaluation = (a: StockMonitorEvaluation | undefined, b: StockMonitorEvaluation | undefined): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.status === b.status
    && a.detail === b.detail
    && a.shouldAlert === b.shouldAlert
    && a.runtime.configSignature === b.runtime.configSignature
    && a.runtime.initialized === b.runtime.initialized
    && a.runtime.matched === b.runtime.matched
    && a.runtime.lastAlertAt === b.runtime.lastAlertAt
    && a.runtime.lastSampleAt === b.runtime.lastSampleAt;
};

const sameMissingFields = (a: unknown, b: unknown): boolean => {
  const left = Array.isArray(a) ? a : [];
  const right = Array.isArray(b) ? b : [];
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (!Object.is(left[i], right[i])) return false;
  }
  return true;
};

const sameRuntimesMap = (a: Record<string, StockMonitorEvaluation>, b: Record<string, StockMonitorEvaluation>): boolean => {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysB.every(key => sameRuntimeEvaluation(a[key], b[key]));
};

export function reconcileStockMonitorRuntimes(current: Record<string, StockMonitorEvaluation>, items: Security[], configs: Record<string, StockMonitorConfig>, live: boolean): Record<string, StockMonitorEvaluation> {
  const next: Record<string, StockMonitorEvaluation> = {};
  for (const item of items) {
    const config = configs[item.code];
    if (!config) continue;
    const previous = current[item.code];
    const waiting = evaluateStockMonitor(config, null, previous?.runtime);
    if (!live) {
      next[item.code] = { ...waiting, status: "disabled", detail: "实时刷新已暂停", runtime: { ...waiting.runtime, initialized: false, lastSampleAt: null } };
    } else if (previous && config.enabled && previous.status !== "disabled" && waiting.runtime.configSignature === previous.runtime.configSignature) {
      next[item.code] = previous;
    } else {
      next[item.code] = waiting;
    }
  }
  return next;
}

export function isUsableMonitorStorage(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const configs = (value as Partial<MonitorStorage>).configs;
  if (!configs || typeof configs !== "object" || Array.isArray(configs)) return false;
  // An empty dictionary is an intentional clear. Mixed documents keep their
  // usable current rules; a wholly corrupt dictionary may recover the backup.
  return Object.keys(configs).length === 0 || Object.keys(normalizeStockMonitorRules(configs)).length > 0;
}

export function loadMonitors(): MonitorStorage {
  const saved = loadSafeLocalJson<unknown>(STOCK_MONITOR_STORAGE_KEY, {}, isUsableMonitorStorage);
  if (!saved || typeof saved !== "object") return { configs: {}, alerts: [] };
  const value = saved as Partial<MonitorStorage>;
  const alerts = Array.isArray(value.alerts) ? value.alerts.filter(alert => alert && typeof alert.id === "string" && /^\d{6}$/.test(alert.code) && typeof alert.name === "string" && typeof alert.detail === "string" && Number.isFinite(Date.parse(alert.triggeredAt))).slice(0, 20) : [];
  return { configs: normalizeStockMonitorRules(value.configs), alerts };
}

export default function useStockMonitors({ items, live, refreshSeconds, trackRefreshing = true, onAlert }: {
  items: Security[];
  live: boolean;
  refreshSeconds: number;
  trackRefreshing?: boolean | undefined;
  onAlert?: (alert: StockMonitorAlert) => void;
}) {
  const [saved, setSaved] = useState<MonitorStorage>(loadMonitors);
  const [runtimes, setRuntimes] = useState<Record<string, StockMonitorEvaluation>>({});
  const [latestQuotes, setLatestQuotes] = useState<Record<string, StockMonitorSnapshot>>({});
  const [storageError, setStorageError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const trackRefreshingRef = useRef(trackRefreshing);
  trackRefreshingRef.current = trackRefreshing;
  useEffect(() => {
    if (!trackRefreshing) setRefreshing(prev => (prev ? false : prev));
  }, [trackRefreshing]);
  const savedRef = useRef(saved);
  const runtimeRef = useRef(runtimes);
  const alertRef = useRef(onAlert);
  alertRef.current = onAlert;
  const inBgSessionRef = useRef(false);
  const pollerRef = useRef<ReturnType<typeof createStockMonitorPolling> | null>(null);
  // 行情快照按股陆续返回：每只一次 setState 会让 App 根组件（本 hook 挂在根上）每股渲染两次、
  // 4 路并发错开到达无法自动合批。这里只在 ref 上即时更新（评估链的正确性依赖 ref），
  // React 状态 250ms 合帧提交一次：一轮 N 只监控股从 2N 次全树渲染降到 1~2 次。
  const quotesRef = useRef<Record<string, StockMonitorSnapshot>>({});
  type FlushController = {
    schedule: (dirty: { runtimes?: boolean; quotes?: boolean; immediate?: boolean }) => void;
    cancel: () => void;
  };
  const flushRef = useRef<FlushController | null>(null);
  if (!flushRef.current) {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let runtimesDirty = false;
    let quotesDirty = false;
    const flush = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (runtimesDirty) {
        runtimesDirty = false;
        setRuntimes(runtimeRef.current);
      }
      if (quotesDirty) {
        quotesDirty = false;
        setLatestQuotes(quotesRef.current);
      }
    };
    flushRef.current = {
      schedule: ({ runtimes: dirtyRuntimes = false, quotes: dirtyQuotes = false, immediate = false }) => {
        if (dirtyRuntimes) runtimesDirty = true;
        if (dirtyQuotes) quotesDirty = true;
        if (!runtimesDirty && !quotesDirty) return;
        if (immediate) {
          flush();
          return;
        }
        if (timer === null) timer = setTimeout(flush, 250);
      },
      cancel: () => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        runtimesDirty = false;
        quotesDirty = false;
      }
    };
  }
  useEffect(() => () => flushRef.current?.cancel(), []);
  if (!pollerRef.current) pollerRef.current = createStockMonitorPolling({
    getSnapshot: item => window.stockApi.getQuoteSnapshot(item),
    onRefreshing: next => {
      if (trackRefreshingRef.current) setRefreshing(next);
      else if (!next) setRefreshing(prev => (prev ? false : prev));
    },
    onSnapshot: (item, snapshot, fallbackConfig) => {
      const config = savedRef.current.configs[item.code] ?? fallbackConfig;
      if (!config) return;
      const previousAlert = savedRef.current.alerts.find(alert => alert.code === item.code);
      const previous = runtimeRef.current[item.code]?.runtime;
      const lastAlertAt = previous?.lastAlertAt ?? (previousAlert ? Date.parse(previousAlert.triggeredAt) : null);
      const evaluation = evaluateStockMonitor(config, snapshot, previous ? { ...previous, lastAlertAt } : { configSignature: "", initialized: false, matched: null, lastAlertAt, lastSampleAt: null });
      const runtimeChanged = !sameRuntimeEvaluation(runtimeRef.current[item.code], evaluation);
      if (runtimeChanged) {
        runtimeRef.current = { ...runtimeRef.current, [item.code]: evaluation };
      }
      // 行情展示字段与缺数字段都没变就保留旧引用：下游按引用比较的 memo 才不会被快照时间戳牵着重渲染；
      // 「最近获取」时间由 runtimes[code].runtime.lastSampleAt 提供，横盘/封板股依然实时刷新。
      const previousQuote = quotesRef.current[item.code];
      const pq = (previousQuote?.quote || {}) as Record<string, unknown>;
      const nq = (snapshot?.quote || {}) as Record<string, unknown>;
      const quoteSame = Boolean(previousQuote && snapshot
        && Object.is(pq.latest ?? pq.price, nq.latest ?? nq.price)
        && Object.is(pq.changePct ?? pq.changePercent, nq.changePct ?? nq.changePercent)
        && Object.is(pq.high, nq.high)
        && Object.is(pq.low, nq.low)
        && Object.is(pq.turnover, nq.turnover)
        && Object.is(pq.volume, nq.volume)
        && Object.is(pq.amount, nq.amount)
        && sameMissingFields(pq.missingFields, nq.missingFields));
      const quoteChanged = !quoteSame;
      if (quoteChanged) {
        quotesRef.current = { ...quotesRef.current, [item.code]: snapshot };
      }
      flushRef.current?.schedule({
        runtimes: runtimeChanged,
        quotes: quoteChanged,
        immediate: evaluation.shouldAlert
      });
      if (!evaluation.shouldAlert) return;
      const triggeredAt = new Date(evaluation.runtime.lastAlertAt!).toISOString();
      const alert: StockMonitorAlert = { id: `${item.code}-${triggeredAt}`, code: item.code, name: item.name, triggeredAt, detail: evaluation.detail };
      // 警报写入也是整文档落盘（含 configs）：先重读磁盘，不能把复盘窗口刚保存的规则覆盖回去。
      const disk = loadMonitors();
      const nextSaved = { ...disk, alerts: [alert, ...disk.alerts].slice(0, 20) };
      if (!saveSafeLocalJson(STOCK_MONITOR_STORAGE_KEY, nextSaved, isUsableMonitorStorage)) setStorageError("提醒记录保存失败；本次提醒仍已显示，请检查本机存储空间。");
      savedRef.current = nextSaved;
      setSaved(nextSaved);
      alertRef.current?.(alert);
    },
    onError: (item, _error, config) => {
      const waiting = evaluateStockMonitor(config, null, runtimeRef.current[item.code]?.runtime);
      const nextEvaluation = { ...waiting, status: "unavailable" as const, detail: "行情获取失败，等待下次重试" };
      if (!sameRuntimeEvaluation(runtimeRef.current[item.code], nextEvaluation)) {
        runtimeRef.current = { ...runtimeRef.current, [item.code]: nextEvaluation };
        flushRef.current?.schedule({ runtimes: true });
      }
    }
  });

  useEffect(() => {
    const poller = pollerRef.current!;
    // List identity/name changes preserve the baseline; the pure evaluator
    // resets only a changed stock's configuration. Pauses reset all baselines.
    const activeCodes = new Set(items.map(item => item.code));
    const nextRuntimes = reconcileStockMonitorRuntimes(runtimeRef.current, items, saved.configs, live);
    if (!sameRuntimesMap(runtimeRef.current, nextRuntimes)) {
      runtimeRef.current = nextRuntimes;
      setRuntimes(nextRuntimes);
    }
    const filteredQuotes = Object.fromEntries(Object.entries(quotesRef.current).filter(([code]) => activeCodes.has(code)));
    if (Object.keys(filteredQuotes).length !== Object.keys(quotesRef.current).length) quotesRef.current = filteredQuotes;
    setLatestQuotes(current => {
      if (Object.keys(current).every(code => activeCodes.has(code))) return current;
      return Object.fromEntries(Object.entries(current).filter(([code]) => activeCodes.has(code)));
    });
    if (poller.configure(items, saved.configs, live)) whenVisible(() => void poller.poll())();
  }, [items, live, saved.configs]);

  useEffect(() => {
    if (!live) return undefined;
    inBgSessionRef.current = isBeijingTradingSession();
    const intervalMs = Math.max(5, Number(refreshSeconds) || 5) * 1000;
    const stopVisible = startVisibleInterval(
      () => {
        if (typeof navigator !== "undefined" && navigator.onLine === false) return;
        void pollerRef.current?.poll();
      },
      intervalMs,
      { resumeOnVisible: true }
    );
    // 桌面端盘中最小化或切去券商软件下单时，保持后台降频巡检，防止漏报止损或突破预警。
    const canBackgroundNotify = typeof window !== "undefined" && typeof window.stockApi?.notify === "function";
    const bgTimer = canBackgroundNotify
      ? window.setInterval(() => {
          const inSession = isBeijingTradingSession();
          const exitedSession = !inSession && inBgSessionRef.current;
          inBgSessionRef.current = inSession;
          if (typeof document === "undefined" || !document.hidden) return;
          if (typeof navigator !== "undefined" && navigator.onLine === false) return;
          const hasEnabledRule = Object.values(savedRef.current.configs).some(cfg => cfg?.enabled);
          if (hasEnabledRule && (inSession || exitedSession)) void pollerRef.current?.poll();
        }, Math.max(15_000, intervalMs))
      : undefined;
    return () => {
      stopVisible();
      if (bgTimer !== undefined) window.clearInterval(bgTimer);
    };
  }, [live, refreshSeconds]);

  useEffect(() => () => { pollerRef.current?.stop(); }, []);

  // 跨窗口/同窗口同步：复盘窗口（同源 file://）或复盘页 fallback 写入的盯盘规则经 storage / 自定义事件进入；
  // 不监听的话，本窗口拿着启动时的旧快照做整文档读-改-写，会把那边保存的规则静默覆盖掉。
  useEffect(() => {
    const syncFromDisk = () => {
      const fresh = loadMonitors();
      if (JSON.stringify(savedRef.current) === JSON.stringify(fresh)) return;
      // 合并而不是整取：本窗口在事件到达前刚写入的内容（同一 tick 里 storage 事件先于写后读）可能被对面旧值覆盖，
      // 以「磁盘值」为准即可——两窗口都是写完立刻落盘，磁盘整表就是最新事实。
      savedRef.current = fresh;
      setSaved(fresh);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STOCK_MONITOR_STORAGE_KEY) return;
      syncFromDisk();
    };
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    window.addEventListener("storage", onStorage);
    window.addEventListener(STOCK_MONITORS_UPDATED_EVENT, syncFromDisk);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(STOCK_MONITORS_UPDATED_EVENT, syncFromDisk);
    };
  }, []);

  // 写入前重读磁盘：另一个窗口（复盘页）可能刚改过规则——用旧快照整表写回会覆盖掉对方的修改。
  const reloadDisk = () => {
    const fresh = loadMonitors();
    savedRef.current = fresh;
    return fresh;
  };

  const emitMonitorsUpdated = () => {
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      try {
        const evt = typeof CustomEvent === "function"
          ? new CustomEvent(STOCK_MONITORS_UPDATED_EVENT)
          : ({ type: STOCK_MONITORS_UPDATED_EVENT } as Event);
        window.dispatchEvent(evt);
      } catch { /* ignore synthetic test environments */ }
    }
  };

  const save = useCallback((code: string, config: StockMonitorConfig): boolean => {
    const normalized = normalizeStockMonitorConfig(config);
    if (!/^\d{6}$/.test(code) || !normalized) { setStorageError("监控条件无效，请检查数值后重试。"); return false; }
    const disk = reloadDisk();
    const next = { ...disk, configs: { ...disk.configs, [code]: normalized } };
    if (!saveSafeLocalJson(STOCK_MONITOR_STORAGE_KEY, next, isUsableMonitorStorage)) { setStorageError("监控条件保存失败，已保留原配置。请检查本机存储空间。"); return false; }
    savedRef.current = next;
    setSaved(next);
    setStorageError("");
    emitMonitorsUpdated();
    return true;
  }, []);

  const saveBatch = useCallback((patches: Record<string, StockMonitorConfig>): number => {
    const entries = Object.entries(patches || {});
    if (!entries.length) return 0;
    const disk = reloadDisk();
    const nextConfigs = { ...disk.configs };
    let applied = 0;
    for (const [code, cfg] of entries) {
      const normalized = normalizeStockMonitorConfig(cfg);
      if (!/^\d{6}$/.test(code) || !normalized) continue;
      nextConfigs[code] = normalized;
      applied += 1;
    }
    if (!applied) {
      setStorageError("监控条件无效，请检查数值后重试。");
      return 0;
    }
    const next = { ...disk, configs: nextConfigs };
    if (!saveSafeLocalJson(STOCK_MONITOR_STORAGE_KEY, next, isUsableMonitorStorage)) {
      setStorageError("监控条件保存失败，已保留原配置。请检查本机存储空间。");
      return 0;
    }
    savedRef.current = next;
    setSaved(next);
    setStorageError("");
    emitMonitorsUpdated();
    return applied;
  }, []);

  const remove = useCallback((code: string): boolean => {
    const disk = reloadDisk();
    const configs = { ...disk.configs };
    delete configs[code];
    const next = { ...disk, configs };
    if (!saveSafeLocalJson(STOCK_MONITOR_STORAGE_KEY, next, isUsableMonitorStorage)) { setStorageError("移除监控条件失败，已保留原配置。"); return false; }
    savedRef.current = next;
    setSaved(next);
    setStorageError("");
    emitMonitorsUpdated();
    return true;
  }, []);

  const ackAlert = useCallback((alertId: string) => {
    const disk = reloadDisk();
    const nextAlerts = disk.alerts.filter(item => item.id !== alertId);
    const next = { ...disk, alerts: nextAlerts };
    saveSafeLocalJson(STOCK_MONITOR_STORAGE_KEY, next, isUsableMonitorStorage);
    savedRef.current = next;
    setSaved(next);
  }, []);

  const clearAlerts = useCallback((codes?: string[]) => {
    const disk = reloadDisk();
    if (!disk.alerts.length) return;
    const codeSet = Array.isArray(codes) ? new Set(codes) : null;
    if (codeSet && codeSet.size === 0) return;
    const nextAlerts = codeSet
      ? disk.alerts.filter(item => !codeSet.has(item.code))
      : [];
    if (nextAlerts.length === disk.alerts.length) return;
    const next = { ...disk, alerts: nextAlerts };
    saveSafeLocalJson(STOCK_MONITOR_STORAGE_KEY, next, isUsableMonitorStorage);
    savedRef.current = next;
    setSaved(next);
  }, []);

  const refresh = useCallback(() => {
    void pollerRef.current?.poll();
  }, []);

  return useMemo(
    () => ({ configs: saved.configs, runtimes, latestQuotes, alerts: saved.alerts, save, saveBatch, remove, ackAlert, clearAlerts, refresh, storageError, refreshing }),
    [saved.configs, runtimes, latestQuotes, saved.alerts, save, saveBatch, remove, ackAlert, clearAlerts, refresh, storageError, refreshing]
  );
}
