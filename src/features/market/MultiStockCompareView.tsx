import {
  BarChart3,
  ChevronRight,
  CircleAlert,
  LoaderCircle,
  MessagesSquare,
  Plus,
  RefreshCw,
  Search,
  TrendingDown,
  TrendingUp,
  X
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { loadSafeLocalJson, saveSafeLocalJson } from "../../safeStorage";
import { nullableNumber } from "../../numericValue";
import { isUsableSecurityCollection, uniqueSecurities } from "../../securitySelection";
import { startVisibleInterval } from "../../visiblePolling";
import { createNumberFormatters, fmtMoney } from "../../domain/formatters";
import { formatShanghaiTime } from "../../dateUtils";

import type { AnalysisPayload } from "./analysisTypes";
import { CockpitAddTrigger, useCockpitAdd } from "../../components/CockpitAddButton";
import { canOpenAgent, openAgentFor, openAgentWithPrompt } from "../ai-agent/agentModel";
import { readTrendPlans } from "../../trendWorkspace";
import { userErrorText } from "../../userErrorText";

type CompareRecord = Record<string, unknown>;
type ComparePayload = AnalysisPayload | {
  security: Security;
  quote: CompareRecord;
  history: Array<CompareRecord>;
  analysis: Record<string, unknown> & {
    mrs?: number;
    grade?: string;
    trendLabel?: string;
    limitEvent?: { low?: number };
    qualification?: { passed?: boolean; riskVetoPassed?: boolean };
    historicalEdge?: number | { passed?: boolean; average5?: number; sampleCount?: number; winRate5?: number; worstMdd5?: number };
    tradePlan?: { signal?: string; stopLossPrice?: number; takeProfitPrice?: number };
    signalNames?: string[];
  };
  sector?: CompareRecord | null;
  actualProvider?: string;
  updatedAt?: string;
};

type CompareResult = {
  loading: boolean;
  error: string;
  payload: ComparePayload | null;
};

const COMPARE_SELECTION_KEY = "a-stock-radar:compare-selection";
let compareSelectionCache: Security[] = [];
let compareResultsCache: Record<string, CompareResult> = {};
let compareSelectionInitialized = false;

// R-01 / S-07：改用 domain/formatters 的统一工厂，只声明本模块口径。
// B-03：金额不再保留本模块私有口径（原「亿 2 位 / 万 0 位、无空格」），改为直接调用
// domain/formatters 的 fmtMoney —— 与涨停池 / 持仓 / 板块 / 炸板观察同一套换算，
// 同一笔成交额在任何页面都是「120.00 万 / 1.23 亿」。
const { number, fmt, pct, unit, money } = createNumberFormatters(nullableNumber, {
  fmtDigits: 2,
  pctDigits: 2,
  money: fmtMoney
});

const providerLabel = (value: unknown) => {
  const provider = String(value || "").toLowerCase();
  if (provider.includes("fuyao") || provider.includes("扶摇")) return "同花顺扶摇行情";
  if (provider.includes("ths") || provider.includes("同花顺")) return "同花顺";
  if (provider.includes("tencent") || provider.includes("腾讯")) return "腾讯行情";
  if (provider.includes("eastmoney") || provider.includes("东方财富")) {
    return "东方财富";
  }
  if (provider.includes("sina") || provider.includes("新浪")) return "新浪行情";
  if (provider.includes("preview")) return "预览";
  return String(value || "行情源待确认");
};

export function buildMultiStockComparePrompt(
  selected: readonly Security[],
  results: Readonly<Record<string, { payload?: ComparePayload | null | undefined } | undefined>>
): string {
  const lines = selected.map((security, index) => {
    const payload = results[security.code]?.payload;
    if (!payload) return `${index + 1}. ${security.name}（${security.code}）`;
    const latest = nullableNumber(payload.quote?.latest);
    const changePct = nullableNumber(payload.quote?.changePct);
    const mrs = nullableNumber(payload.analysis?.mrs);
    const grade = String(payload.analysis?.grade || "--");
    const trend = String(payload.analysis?.trendLabel || "--");
    const volRatio = nullableNumber(payload.analysis?.volumeRatio);
    const sectorName = String(payload.quote?.industry || payload.sector?.name || "--");
    const rsSector = nullableNumber(payload.analysis?.rsSector);
    const risks = Array.isArray(payload.analysis?.risks) && payload.analysis.risks.length
      ? payload.analysis.risks.slice(0, 2).join("；")
      : "无硬否决";
    return `${index + 1}. ${security.name}（${security.code}）：现价 ${latest && latest > 0 ? fmt(latest) : "--"}（${latest && latest > 0 ? pct(changePct) : "--"}），MRS ${fmt(mrs, 0)}/${grade}，趋势「${trend}」，量比 ${unit(volRatio, 2, "x")}，板块「${sectorName}」（相对板块 ${pct(rsSector, 1)}），风险「${risks}」`;
  });
  return `我正在「多股对比」横向对比以下 ${selected.length} 只候选标的：\n${lines.join("\n")}\n请按买方投研标准做横向PK：对比趋势结构、板块领涨地位、量价筹码赔率（R:R）与硬伤风险，给出明确的优劣排序、首选标的（或不值得出手的理由）以及首选股的买点区间与止损纪律。`;
}

const periodReturn = (history: Array<CompareRecord>, days: number) => {
  const rows = Array.isArray(history)
    ? history.filter((item) => number(item?.close) > 0)
    : [];
  if (rows.length <= days) return null;
  const latest = number(rows.at(-1)?.close);
  const base = number(rows.at(-(days + 1))?.close);
  return base > 0 ? ((latest / base) - 1) * 100 : null;
};

export const restoredCompareSelection = () => {
  try {
    const persistent = localStorage.getItem(COMPARE_SELECTION_KEY);
    const legacySession = sessionStorage.getItem(COMPARE_SELECTION_KEY);
    const recoverable = localStorage.getItem(`${COMPARE_SELECTION_KEY}:last-good`);
    if (persistent === null && legacySession === null && recoverable === null) {
      return compareSelectionCache;
    }
    let stored = loadSafeLocalJson<unknown>(COMPARE_SELECTION_KEY, null, isUsableSecurityCollection);
    let migrateSession = false;
    if (stored === null && legacySession !== null) {
      try {
        const legacy: unknown = JSON.parse(legacySession);
        if (isUsableSecurityCollection(legacy)) { stored = legacy; migrateSession = true; }
      } catch { /* An invalid legacy session cannot hide a valid persistent backup. */ }
    }
    if (stored !== null) {
      compareSelectionInitialized = true;
      compareSelectionCache = uniqueSecurities(stored).slice(0, 6);
      if (migrateSession && saveSafeLocalJson(COMPARE_SELECTION_KEY, compareSelectionCache, isUsableSecurityCollection)) {
        sessionStorage.removeItem(COMPARE_SELECTION_KEY);
      }
    } else if (!compareSelectionInitialized) {
      compareSelectionCache = [];
    }
  } catch {
    if (!compareSelectionInitialized) compareSelectionCache = [];
  }
  return compareSelectionCache;
};

function MetricCell({
  children,
  tone = "",
  isBest = false
}: {
  children: React.ReactNode;
  tone?: "up" | "down" | "good" | "risk" | "";
  isBest?: boolean | undefined;
}) {
  return (
    <div role="cell" className={`compare-cell ${tone}${isBest ? " is-best" : ""}`.trim()}>
      {isBest && <em className="compare-best-tag" title="同行对比当前最优项">最优</em>}
      {children}
    </div>
  );
}

export default function MultiStockCompareView({
  candidates,
  holdings,
  favorites,
  live,
  onOpen
}: {
  candidates: Security[];
  holdings?: HoldingItem[] | undefined;
  favorites?: WatchItem[] | undefined;
  live: boolean;
  onOpen: (security: Security, queue?: Security[]) => void;
}) {
  const candidateList = useMemo(
    () => uniqueSecurities(candidates).slice(0, 120),
    [candidates]
  );
  const [selected, setSelected] = useState<Security[]>(restoredCompareSelection);
  const [results, setResults] =
    useState<Record<string, CompareResult>>(() => compareResultsCache);
  const [query, setQuery] = useState("");
  const [remoteCandidates, setRemoteCandidates] = useState<Security[]>([]);
  const [remoteQuery, setRemoteQuery] = useState("");
  const [composing, setComposing] = useState(false);
  const [searchState, setSearchState] = useState<"idle" | "pending" | "ready" | "empty" | "error">("idle");
  const [searchError, setSearchError] = useState("");
  const [searchRetryToken, setSearchRetryToken] = useState(0);
  const [reloadToken, setReloadToken] = useState(0);
  const previousReloadToken = useRef(reloadToken);
  const initializedSelection = useRef(
    compareSelectionInitialized || selected.length > 0
  );
  const searchTimer = useRef(0);
  const searchRequestId = useRef(0);
  const analysisRequestId = useRef(0);
  const pendingForceCodes = useRef<Set<string>>(new Set());
  const inFlightByCodeRef = useRef<Map<string, { token: number; force: boolean }>>(new Map());
  const fetchedAtByCodeRef = useRef<Map<string, number>>(new Map());
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      inFlightByCodeRef.current.clear();
    };
  }, []);

  useEffect(() => {
    if (initializedSelection.current || selected.length || !candidateList.length) return;
    initializedSelection.current = true;
    compareSelectionInitialized = true;
    setSelected(candidateList.slice(0, Math.min(4, candidateList.length)));
  }, [candidateList, selected.length]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    const onExternalUpdate = (event: Event) => {
      const detail = (event as CustomEvent<Security[]>).detail;
      if (!Array.isArray(detail) || !detail.length) return;
      const next = uniqueSecurities(detail).slice(0, 6);
      compareSelectionInitialized = true;
      compareSelectionCache = next;
      setSelected(next);
    };
    window.addEventListener("a-stock-radar:compare-selection-updated", onExternalUpdate);
    return () => window.removeEventListener("a-stock-radar:compare-selection-updated", onExternalUpdate);
  }, []);

  const signature = selected.map((item) => item.code).join(",");
  const savedSelectionSignature = useRef(signature);

  useEffect(() => {
    compareSelectionInitialized = true;
    compareSelectionCache = selected;
    if (savedSelectionSignature.current === signature) return;
    try {
      if (saveSafeLocalJson(COMPARE_SELECTION_KEY, selected, isUsableSecurityCollection)) {
        savedSelectionSignature.current = signature;
        sessionStorage.removeItem(COMPARE_SELECTION_KEY);
      }
    } catch {
      // Cross-restart persistence is a convenience; storage failures do not block analysis.
    }
  }, [signature]);

  useEffect(() => {
    compareResultsCache = results;
  }, [results]);

  useEffect(() => {
    if (!selected.length) {
      pendingForceCodes.current.clear();
      inFlightByCodeRef.current.clear();
      fetchedAtByCodeRef.current.clear();
      setResults({});
      return;
    }
    const forceReload = previousReloadToken.current !== reloadToken;
    previousReloadToken.current = reloadToken;
    const selectedCodes = new Set(selected.map((security) => security.code));
    for (const code of [...pendingForceCodes.current]) {
      if (!selectedCodes.has(code)) pendingForceCodes.current.delete(code);
    }
    for (const code of [...inFlightByCodeRef.current.keys()]) {
      if (!selectedCodes.has(code)) inFlightByCodeRef.current.delete(code);
    }
    for (const code of [...fetchedAtByCodeRef.current.keys()]) {
      if (!selectedCodes.has(code)) fetchedAtByCodeRef.current.delete(code);
    }
    if (forceReload) {
      for (const security of selected) pendingForceCodes.current.add(security.code);
    }
    const nowMs = Date.now();
    const targets = selected.filter((security) => {
      const code = security.code;
      const force = pendingForceCodes.current.has(code);
      const running = inFlightByCodeRef.current.get(code);
      if (running && (!force || running.force)) return false;
      if (force) return true;
      const existing = results[code];
      if (!existing?.payload) return true;
      const fetchedAt = fetchedAtByCodeRef.current.get(code) ?? nowMs;
      return nowMs - fetchedAt > 120_000;
    });
    setResults((current) => {
      const targetCodes = new Set(targets.map((security) => security.code));
      const next = Object.fromEntries(
        Object.entries(current).filter(([code]) => selectedCodes.has(code)).map(([code, result]) => [
          code,
          result.loading && !targetCodes.has(code) && !inFlightByCodeRef.current.has(code)
            ? { ...result, loading: false }
            : result
        ])
      );
      for (const security of targets) {
        const prevPayload = current[security.code]?.payload || null;
        next[security.code] = {
          loading: !prevPayload || pendingForceCodes.current.has(security.code),
          error: "",
          payload: prevPayload
        };
      }
      return next;
    });
    if (!targets.length) return;
    const publish = (code: string, token: number, result: CompareResult) => {
      if (!mountedRef.current || inFlightByCodeRef.current.get(code)?.token !== token) return;
      inFlightByCodeRef.current.delete(code);
      pendingForceCodes.current.delete(code);
      if (result.payload) fetchedAtByCodeRef.current.set(code, Date.now());
      setResults((current) => {
        if (!mountedRef.current) return current;
        return { ...current, [code]: result };
      });
    };
    const analyzeSecurity = async (security: Security, token: number, force: boolean): Promise<ComparePayload> => {
      try {
        return force
          ? await window.stockApi.analyze(security, { forceRefresh: true })
          : await window.stockApi.analyze(security);
      } catch (analysisError) {
        if (!mountedRef.current || inFlightByCodeRef.current.get(security.code)?.token !== token) throw analysisError;
        const [snapshot, chart] = await Promise.all([
          window.stockApi.getQuoteSnapshot(security),
          window.stockApi.getChart(security, "101", {
            range: "3m",
            limit: 90,
            adjustment: "front"
          })
        ]);
        const history = chart?.rows || [];
        return {
          security: snapshot?.security || security,
          quote: snapshot?.quote || {},
          history,
          analysis: {
            trendLabel: "深度策略暂不可用",
            risks: [
              userErrorText(analysisError, "该股票当前仅返回行情与日线数据")
            ]
          },
          sector: null,
          actualProvider:
            snapshot?.actualProvider || snapshot?.provider || chart?.source || "行情源",
          updatedAt: snapshot?.updatedAt || new Date().toISOString()
        };
      }
    };
    for (const security of targets) {
      const token = ++analysisRequestId.current;
      const force = pendingForceCodes.current.has(security.code);
      inFlightByCodeRef.current.set(security.code, { token, force });
      void analyzeSecurity(security, token, force).then(
        (payload) => publish(security.code, token, { loading: false, error: "", payload }),
        (error) => publish(security.code, token, {
          loading: false,
          error: userErrorText(error),
          payload: null
        })
      );
    }
    // Results are intentionally omitted: selection changes only analyze missing stocks,
    // while reloadToken explicitly requests a full recalculation.
  }, [signature, reloadToken]);

  useEffect(() => {
    if (!live || !selected.length) return;
    let active = true;
    let busy = false;
    const refreshQuotes = async () => {
      if (busy) return;
      busy = true;
      const positivePriceKeys = new Set(["latest", "price", "preClose", "open", "high", "low"]);
      const toFinite = (val: unknown): number | null => {
        if (typeof val === "number" && Number.isFinite(val)) return val;
        if (typeof val === "string" && val.trim() !== "" && Number.isFinite(Number(val))) return Number(val);
        return null;
      };
      try {
        const settled = await Promise.allSettled(
          selected.map(async (security) => ({ code: security.code, snapshot: await window.stockApi.getQuoteSnapshot(security) }))
        );
        if (!active) return;
        setResults((current) => {
          let changed = false;
          const next = { ...current };
          for (const entry of settled) {
            if (entry.status !== "fulfilled") continue;
            const { code, snapshot } = entry.value;
            const existing = current[code];
            if (!existing?.payload) continue;
            const incomingQuote = snapshot?.quote && typeof snapshot.quote === "object" ? snapshot.quote : null;
            const mergedQuote = { ...existing.payload.quote };
            let rowChanged = false;
            if (incomingQuote) {
              const incomingLatest = toFinite((incomingQuote as Record<string, unknown>).latest);
              const hasValidIncomingPrice = incomingLatest !== null && incomingLatest > 0;
              const missing = new Set(
                Array.isArray((incomingQuote as { missingFields?: unknown[] }).missingFields)
                  ? ((incomingQuote as { missingFields?: unknown[] }).missingFields || []).map(String)
                  : []
              );
              for (const [k, v] of Object.entries(incomingQuote)) {
                if (positivePriceKeys.has(k)) {
                  const numVal = toFinite(v);
                  if (numVal === null || numVal <= 0 || missing.has(k)) continue;
                  if (!Object.is((mergedQuote as Record<string, unknown>)[k], numVal)) {
                    (mergedQuote as Record<string, unknown>)[k] = numVal;
                    rowChanged = true;
                  }
                  continue;
                }
                if (v === null || v === undefined || missing.has(k)) {
                  if (hasValidIncomingPrice && (k === "changePct" || k === "change")) {
                    if ((mergedQuote as Record<string, unknown>)[k] !== null) {
                      (mergedQuote as Record<string, unknown>)[k] = null;
                      rowChanged = true;
                    }
                  }
                  continue;
                }
                if (k === "industry") {
                  const text = String(v).trim();
                  if (!text || text === "未分类") continue;
                }
                if (!Object.is((mergedQuote as Record<string, unknown>)[k], v)) {
                  (mergedQuote as Record<string, unknown>)[k] = v;
                  rowChanged = true;
                }
              }
            }
            const nextProvider = snapshot?.actualProvider || existing.payload.actualProvider || "";
            if (!rowChanged && nextProvider === (existing.payload.actualProvider || "")) continue;
            changed = true;
            next[code] = {
              ...existing,
              payload: {
                ...existing.payload,
                quote: mergedQuote,
                actualProvider: nextProvider,
                updatedAt: snapshot?.updatedAt || new Date().toISOString()
              }
            };
          }
          return changed ? next : current;
        });
      } finally {
        busy = false;
      }
    };
    const stopPolling = startVisibleInterval(() => {
      void refreshQuotes();
    }, 15_000);
    return () => {
      active = false;
      stopPolling();
    };
  }, [live, signature]);

  useEffect(() => {
    const requestId = ++searchRequestId.current;
    window.clearTimeout(searchTimer.current);
    const normalized = query.trim();
    setRemoteQuery(normalized);
    setRemoteCandidates([]);
    setSearchError("");
    if (!normalized || composing) {
      setSearchState("idle");
      return;
    }
    // Pending includes the debounce delay, so an empty list is never presented
    // as a completed no-match result while the remote request is still pending.
    setSearchState("pending");
    searchTimer.current = window.setTimeout(async () => {
      try {
        const rows = await window.stockApi.search(normalized);
        if (requestId === searchRequestId.current) {
          const candidates = uniqueSecurities(
            (Array.isArray(rows) ? rows : []).filter(
              (item) => !item?.assetType || item.assetType === "stock"
            )
          ).slice(0, 12);
          setRemoteCandidates(candidates);
          setSearchState(candidates.length ? "ready" : "empty");
        }
      } catch (error) {
        if (requestId === searchRequestId.current) {
          setRemoteCandidates([]);
          setSearchError(userErrorText(error, "暂时无法连接搜索服务"));
          setSearchState("error");
        }
      }
    }, 220);
    return () => {
      window.clearTimeout(searchTimer.current);
      if (requestId === searchRequestId.current) searchRequestId.current += 1;
    };
  }, [query, composing, searchRetryToken]);

  const filteredCandidates = useMemo(() => {
    if (composing) return [];
    const normalized = query.trim().toLowerCase();
    if (!normalized) return candidateList.slice(0, 20);
    const local = candidateList.filter((item: Security & { industry?: string }) =>
      [item.name, item.code, item.industry, item.marketName]
        .join(" ")
        .toLowerCase()
        .includes(normalized)
    );
    return uniqueSecurities([...local, ...(remoteQuery === query.trim() ? remoteCandidates : [])]).slice(0, 30);
  }, [candidateList, query, remoteCandidates, remoteQuery, composing]);

  const addSecurity = (security: Security) => {
    if (selected.some((item) => item.code === security.code)) {
      setQuery("");
      return;
    }
    if (selected.length >= 6) return;
    setSelected((current) => [...current, security]);
    setQuery("");
  };

  const removeSecurity = (code: string) => {
    setSelected((current) => current.filter((item) => item.code !== code));
  };

  const cockpit = useCockpitAdd();
  const planSecurities = useMemo(() => {
    try {
      if (typeof window === "undefined" || !window.localStorage) return [];
      return uniqueSecurities(
        readTrendPlans(window.localStorage).plans
          .filter(item => !item.archivedAt)
          .map(item => item.candidate?.security)
          .filter(Boolean)
      ).slice(0, 6);
    } catch {
      return [];
    }
  }, [cockpit.plannedCodes]);
  const applyPresetPool = (pool: Security[]) => {
    const next = uniqueSecurities(pool).slice(0, 6);
    if (!next.length) return;
    initializedSelection.current = true;
    compareSelectionInitialized = true;
    setSelected(next);
    setQuery("");
  };
  const resultFor = (security: Security) => results[security.code];
  const columnsStyle = {
    "--compare-columns": Math.max(1, selected.length)
  } as React.CSSProperties;

  const rows: Array<{
    label: string;
    score?: ((payload: ComparePayload) => number | null) | undefined;
    render: (payload: ComparePayload, security: Security) => React.ReactNode;
  }> = useMemo(() => [
    {
      label: "最新行情",
      score: (payload) => {
        const latest = nullableNumber(payload.quote?.latest);
        return latest !== null && latest > 0 ? nullableNumber(payload.quote?.changePct) : null;
      },
      render: (payload) => {
        // E-01：0 / 缺失 / 非数的最新价不是“真的 0 元”，不得格式化成 0.00 并染成涨红。
        const latest = nullableNumber(payload.quote?.latest);
        const changePercent = nullableNumber(payload.quote?.changePct);
        const priceAvailable = latest !== null && latest > 0;
        const tone = !priceAvailable || changePercent === null ? "" : changePercent >= 0 ? "up" : "down";
        return (
          <div className="compare-primary-value">
            <b>{priceAvailable ? fmt(latest) : "--"}</b>
            <span className={tone}>{priceAvailable ? pct(changePercent) : "--"}</span>
          </div>
        );
      }
    },
    {
      label: "1 / 3 / 5日",
      score: (payload) => periodReturn(payload.history, 5),
      render: (payload) => (
        <span>
          {pct(periodReturn(payload.history, 1), 1)} /{" "}
          {pct(periodReturn(payload.history, 3), 1)} /{" "}
          {pct(periodReturn(payload.history, 5), 1)}
        </span>
      )
    },
    {
      label: "MRS / 等级",
      score: (payload) => nullableNumber(payload.analysis?.mrs),
      render: (payload) => (
        <span>
          <b>{fmt(payload.analysis?.mrs, 0)}</b> / {payload.analysis?.grade || "--"}
        </span>
      )
    },
    {
      label: "策略信号",
      render: (payload) => {
        const signal = String(
          payload.analysis?.tradePlan?.signal ||
          payload.analysis?.actionSignal ||
          "WAIT"
        );
        const signalLabel = /^BUY_AGGRESSIVE$/.test(signal)
          ? "强势买入条件满足"
          : /^BUY$/.test(signal)
            ? "买入条件满足"
            : /^SELL$/.test(signal)
              ? "退出或回避"
              : "等待条件确认";
        return (
          <span className={/^BUY/.test(signal) ? "compare-signal-buy" : "compare-signal-wait"}>
            {signalLabel} · 匹配 {unit(payload.analysis?.strategyMatchRate, 0, "%")}
          </span>
        );
      }
    },
    {
      label: "趋势 / 均线",
      render: (payload) => (
        <span>
          {payload.analysis?.trendLabel || "--"}
          <small className="compare-essential-metric">MA5 {fmt(payload.analysis?.ma5)} · MA10 {fmt(payload.analysis?.ma10)}</small>
          <small className="compare-essential-metric">MA20 {fmt(payload.analysis?.ma20)}</small>
        </span>
      )
    },
    {
      label: "量价 / 流动性",
      render: (payload) => (
        <span>
          量能 {unit(payload.analysis?.volumeRatio, 2, "x")} ·
          换手 {unit(payload.quote?.turnover, 2, "%")}
          <small>成交额 {money(payload.quote?.amount)}</small>
        </span>
      )
    },
    {
      label: "支撑 / 成本",
      render: (payload) => (
        <span>
          距支撑 {pct(payload.analysis?.supportDistance, 1)}
          <small className="compare-essential-metric">关键位 {fmt(payload.analysis?.limitEvent?.low)}</small>
          <small className="compare-essential-metric">AVWAP {fmt(payload.analysis?.avwap)}</small>
        </span>
      )
    },
    {
      label: "板块强度",
      score: (payload) => nullableNumber(payload.analysis?.sectorScore),
      render: (payload) => (
        <span>
          {String(payload.quote?.industry || payload.sector?.name || "--")} ·{" "}
          {unit(payload.analysis?.sectorScore, 0, "分")}
          <small>相对板块 {pct(payload.analysis?.rsSector, 1)}</small>
        </span>
      )
    },
    {
      label: "历史复核",
      score: (payload) => {
        const rawEdge = payload.analysis?.historicalEdge;
        const edge = rawEdge && typeof rawEdge === "object" ? rawEdge : {};
        return Number(edge.sampleCount) > 0 ? nullableNumber(edge.winRate5) : null;
      },
      render: (payload) => {
        const rawEdge = payload.analysis?.historicalEdge;
        const edge = rawEdge && typeof rawEdge === "object" ? rawEdge : {};
        if (!(Number(edge.sampleCount) > 0)) return <span>暂无历史样本<small>近期没有同类信号可复核，不代表胜率为 0</small></span>;
        return (
          <span>
            样本 {fmt(edge.sampleCount, 0)} · 5日胜率 {unit(edge.winRate5, 1, "%")}
            <small>
              {/* B-08：历史边界统一「两位小数 + 显式正负号」，不再与 1 位小数混排。 */}
              平均 {pct(edge.average5, 2)} · 最差回撤 {pct(edge.worstMdd5, 2)}
            </small>
          </span>
        );
      }
    },
    {
      label: "风险项",
      render: (payload) => {
        const risks = Array.isArray(payload.analysis?.risks)
          ? payload.analysis.risks.slice(0, 2)
          : [];
        return (
          <span className={risks.length ? "compare-risk-copy" : "compare-safe-copy"}>
            {risks.length ? risks.join("；") : "当前未发现硬否决"}
          </span>
        );
      }
    }
  ], []);

  return (
    <div className="multi-compare-view">
      <header className="page-heading compare-workspace-toolbar">
        <div className="compare-workspace-title">
          <h1>多股对比</h1>
        </div>
        <label className="compare-toolbar-search">
          <Search size={16} />
          <input aria-label="搜索对比股票" aria-controls={query || !selected.length ? "compare-search-results" : undefined} aria-describedby="compare-search-status" value={query}
            onChange={(event) => { searchRequestId.current += 1; setRemoteCandidates([]); setSearchError(""); setSearchState(event.target.value.trim() ? "pending" : "idle"); setQuery(event.target.value); }}
            onCompositionStart={() => { searchRequestId.current += 1; window.clearTimeout(searchTimer.current); setRemoteCandidates([]); setSearchState("idle"); setComposing(true); }}
            onCompositionEnd={() => setComposing(false)}
            onKeyDown={(event) => { if (event.key === "Enter" && (composing || event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault(); }}
            placeholder="输入名称/代码，或从候选池添加" />
          {searchState === "pending" && <LoaderCircle className="spin" size={14} aria-hidden="true" />}
        </label>
        <div className="heading-actions">
          {selected.length >= 2 && canOpenAgent() && (
            <button
              type="button"
              className="secondary-btn"
              title="将当前对比标的及核心指标一键送入 AI 问股横向PK排序"
              onClick={() => {
                const anchor = selected[0]!;
                openAgentWithPrompt(
                  { code: anchor.code, name: anchor.name, assetType: anchor.assetType },
                  buildMultiStockComparePrompt(selected, results),
                  { title: `多股对比 · ${selected.slice(0, 3).map(item => item.name).join("/")}` }
                );
              }}
            >
              <MessagesSquare size={16} />
              AI 横向对比
            </button>
          )}
          <button
            className="primary-btn"
            onClick={() => setReloadToken((value) => value + 1)}
            disabled={!selected.length}
          >
            <RefreshCw size={17} />
            刷新全部分析
          </button>
        </div>
      </header>

      <section className="panel compare-selector-panel">
        <div className="compare-selector-head">
          <div>
            <BarChart3 size={18} />
            <span>对比标的</span>
            <em>{selected.length}/6</em>
          </div>
          <div className="compare-preset-actions" role="group" aria-label="快捷导入对比池">
            {holdings && holdings.length > 0 && (
              <button
                type="button"
                className="table-action"
                onClick={() => applyPresetPool(holdings)}
                title="一键载入当前实盘持仓（最多前 6 只）进行横向对比"
              >
                对比我的持仓 ({Math.min(6, holdings.length)})
              </button>
            )}
            {planSecurities.length > 0 && (
              <button
                type="button"
                className="table-action"
                onClick={() => applyPresetPool(planSecurities)}
                title="一键载入今日驾驶舱观察计划标的进行横向对比"
              >
                对比观察股 ({planSecurities.length})
              </button>
            )}
            {favorites && favorites.length > 0 && (
              <button
                type="button"
                className="table-action"
                onClick={() => applyPresetPool(favorites)}
                title="一键载入自选监控前 6 只标的"
              >
                对比自选 ({Math.min(6, favorites.length)})
              </button>
            )}
            {selected.length > 0 && (
              <button
                type="button"
                className="table-action"
                onClick={() => {
                  initializedSelection.current = true;
                  compareSelectionInitialized = true;
                  setSelected([]);
                }}
                title="清空当前对比列表重新选择"
              >
                <X size={11} />清空重选
              </button>
            )}
          </div>
        </div>
        <div className="compare-selected-chips">
          {selected.map((security) => (
            <button key={security.code} onClick={() => removeSecurity(security.code)}>
              <span>{security.name}<small>{security.code}</small></span>
              <X size={14} />
            </button>
          ))}
          {!selected.length && <span className="compare-empty-tip">请至少添加 1 只股票</span>}
        </div>
        <div id="compare-search-status" role={searchState === "error" ? "alert" : "status"} aria-atomic="true">
          {composing ? "正在输入，完成后搜索。" : !query.trim() ? "" :
            searchState === "pending" ? "正在搜索远程股票，本地匹配可先选择。" :
            searchState === "error" ? `远程搜索失败：${searchError}。${filteredCandidates.length ? "本地匹配仍可选择。" : "请重试或更换搜索词。"}` :
            searchState === "empty" ? (filteredCandidates.length ? "远程未找到更多匹配，本地匹配仍可选择。" : "未找到匹配股票，请尝试其他名称或代码。") :
            searchState === "ready" ? `找到 ${filteredCandidates.length} 只匹配股票。` : ""}
        </div>
        {searchState === "error" && query.trim() && !composing && (
          <button className="secondary-btn" type="button" onClick={() => { setSearchState("pending"); setSearchRetryToken(value => value + 1); }}>重试远程搜索</button>
        )}
        {(query || !selected.length) && (
          <div id="compare-search-results" className="compare-candidate-list" role="region" aria-label="股票搜索结果" aria-busy={searchState === "pending"}>
            {filteredCandidates.map((security: Security & { industry?: string }) => {
              const active = selected.some((item) => item.code === security.code);
              return (
                <button
                  key={security.code}
                  onClick={() => addSecurity(security)}
                  disabled={active || (!active && selected.length >= 6)}
                >
                  <Plus size={14} />
                  <span><b>{security.name}</b><small>{security.code} · {security.industry || security.marketName || "A股"}</small></span>
                  <em>{active ? "已添加" : "加入对比"}</em>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {!!selected.length && (
        <div className="compare-matrix-scroll" role="region" aria-label="多股指标对比" tabIndex={0}>
        <section className="panel compare-matrix" style={columnsStyle} role="table" aria-label="多股指标对比表" aria-colcount={selected.length + 1} aria-rowcount={rows.length + 1}>
          <div className="compare-header-row" role="row">
            <div className="compare-metric-label" role="columnheader">指标</div>
            {selected.map((security) => {
              const result = resultFor(security);
              const quote = result?.payload?.quote;
              const latest = nullableNumber(quote?.latest);
              const changePercent = nullableNumber(quote?.changePct);
              // 无有效价格或涨跌幅缺失时不给方向箭头，避免用红色箭头冒充“上涨”。
              const up = latest !== null && latest > 0 && changePercent !== null ? changePercent >= 0 : null;
              return (
                <div className="compare-stock-head" role="columnheader" key={security.code}>
                  <button onClick={() => onOpen(result?.payload?.security || security, selected)}>
                    <span>{security.name}<small>{security.code}</small></span>
                    {result?.loading ? (
                      <LoaderCircle className="spin" size={17} />
                    ) : result?.error ? (
                      <CircleAlert size={17} />
                    ) : up === null ? null : up ? (
                      <TrendingUp size={17} />
                    ) : (
                      <TrendingDown size={17} />
                    )}
                    <ChevronRight size={15} />
                  </button>
                  <div className="ai-picks-quick-actions">
                    <CockpitAddTrigger
                      security={security}
                      source="多股对比"
                      referencePrice={latest}
                      stopPrice={nullableNumber(result?.payload?.analysis?.tradePlan?.stopLossPrice ?? result?.payload?.analysis?.invalidationPrice)}
                      targetPrice={nullableNumber(result?.payload?.analysis?.tradePlan?.takeProfitPrice)}
                      defaultNote={result?.payload?.analysis
                        ? [
                            result.payload.analysis.grade ? `等级 ${result.payload.analysis.grade}` : "",
                            result.payload.analysis.trendLabel ? String(result.payload.analysis.trendLabel) : ""
                          ].filter(Boolean).join(" · ") || undefined
                        : undefined}
                      className="table-action compare-cockpit-add"
                      planned={cockpit.plannedCodes.has(security.code)}
                      onOpen={cockpit.open}
                    />
                    {canOpenAgent() && (
                      <button
                        type="button"
                        className="table-action"
                        aria-label={`向 AI 询问 ${security.name} ${security.code}`}
                        title={`打开 AI 问股深度分析 ${security.name}`}
                        onClick={() => openAgentFor({ code: security.code, name: security.name, assetType: security.assetType }, "full")}
                      >
                        <MessagesSquare size={12} />
                        问AI
                      </button>
                    )}
                  </div>
                  <small>
                    {providerLabel(result?.payload?.actualProvider)} ·{" "}
                    {/* B-04：行情时间始终按北京时间显示（跨时区机器不再跟随系统时区）。 */}
                    {formatShanghaiTime(result?.payload?.updatedAt)}
                  </small>
                </div>
              );
            })}
          </div>
          {rows.map((row) => {
            const bestCodes = new Set<string>();
            if (selected.length >= 2 && row.score) {
              const scoredItems: Array<{ code: string; value: number }> = [];
              for (const sec of selected) {
                const payload = resultFor(sec)?.payload;
                if (!payload) continue;
                const val = row.score(payload);
                if (val !== null && Number.isFinite(val)) {
                  scoredItems.push({ code: sec.code, value: val });
                }
              }
              if (scoredItems.length >= 2) {
                const maxVal = Math.max(...scoredItems.map(item => item.value));
                const minVal = Math.min(...scoredItems.map(item => item.value));
                if (maxVal > minVal) {
                  for (const item of scoredItems) {
                    if (Math.abs(item.value - maxVal) < 1e-9) bestCodes.add(item.code);
                  }
                }
              }
            }
            return (
              <div className="compare-metric-row" role="row" key={row.label}>
                <div className="compare-metric-label" role="rowheader">{row.label}</div>
                {selected.map((security) => {
                  const result = resultFor(security);
                  if (result?.loading && !result.payload) {
                    return (
                      <MetricCell key={`${row.label}-${security.code}`}>
                        <span className="compare-loading-copy"><LoaderCircle className="spin" size={14} />分析中</span>
                      </MetricCell>
                    );
                  }
                  if (result?.error || !result?.payload) {
                    return (
                      <MetricCell key={`${row.label}-${security.code}`} tone="risk">
                        <span>{result?.error || "暂无数据"}</span>
                      </MetricCell>
                    );
                  }
                  return (
                    <MetricCell key={`${row.label}-${security.code}`} isBest={bestCodes.has(security.code)}>
                      {row.render(result.payload, security)}
                    </MetricCell>
                  );
                })}
              </div>
            );
          })}
        </section>
        </div>
      )}
      {cockpit.modal}
    </div>
  );
}
