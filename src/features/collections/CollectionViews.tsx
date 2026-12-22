import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import HoldingsRiskBoard from "./HoldingsRiskBoard";
import {
  ArrowLeftRight,
  Bell,
  Check,
  History,
  LineChart,
  LoaderCircle,
  MessagesSquare,
  RefreshCw,
  ShieldAlert,
  Trash2,
  WalletCards
} from "lucide-react";
import { PageHeading, PanelTitle, Fact } from "../../components/terminal/TerminalPrimitives";
import { ConfirmDialog, type ConfirmDialogRequest } from "../../components/terminal/ConfirmDialog";
import { emitAppToast } from "../cockpit/cockpitAdd";
import { CockpitAddTrigger, useCockpitAdd } from "../../components/CockpitAddButton";
import { canOpenAgent, openAgentFor } from "../ai-agent/agentBridge";
import type useStockMonitors from "../../useStockMonitors";
import { fmt, fmtMoney, fmtPercent } from "../../domain/formatters";
import { inferAssetType, inferSecid } from "../../domain/securityIdentifiers";
import type { PaperClosedPosition, PaperPosition } from "../../domain/paperSimulationTypes";
import { loadPaperState } from "../paper-simulation/paperSimulationPersistence";
import { evaluatePricedStopRisks } from "./holdingsRisk";
import { formatShanghaiDateTime, shanghaiDateTag } from "../../dateUtils";
import {
  HOLDING_TRADES_STORAGE_KEY,
  MAX_HOLDINGS_COUNT,
  appendHoldingTradeRecord,
  applyHoldingTrade,
  buildStopLossMonitorConfig,
  clampHoldingCostPrice,
  clearHoldingTrades,
  computeHoldingTradeSharePresets,
  computeMonitorStopPrice,
  loadHoldingTradeLedger,
  loadHoldingTrades,
  maskSensitiveText,
  mergeImportedHoldings,
  parseHoldingsPaste,
  removeHoldingTradeRecord,
  summarizeHoldingTrades,
  type HoldingItemWithSellable,
  type HoldingTradeRecord,
  type HoldingTradeSide
} from "./holdingsLedger";
import { userErrorText } from "../../userErrorText";
import { useHoldingsQuotes } from "./useHoldingsQuotes";
import { renderHoldingsPaperSection, type HoldingsPaperMetrics } from "./holdingsPaperSection";
import { renderHoldingsEntrySection } from "./holdingsEntrySection";
import DailyLossGuardBar from "./DailyLossGuardBar";
import TradeSetupStats from "./TradeSetupStats";
import { confirmBuyDespiteDailyLoss } from "./dailyLossGuardRuntime";

export { FavoritesView, buildQuickVolatilityMonitorConfig, sortFavoriteItems } from "./FavoritesView";
export { WatchlistView } from "./WatchlistView";

const LazyStockMonitorEditor = lazy(() => import("../../components/StockMonitorEditor"));

export function HoldingsView({
  items,
  settings,
  live,
  monitors,
  privacyMask = false,
  onTransferToT,
  paperPositions,
  paperClosedPositions: paperClosedPositionsProp,
  paperMetrics,
  onClosePaperPosition,
  onConfirmPaperSettlement,
  onRefreshPaperPositions,
  onOpenPaperStock,
  initialLedgerTab = "real",
  onSave,
  onOpen
}: {
  items: HoldingItem[];
  settings: Settings;
  live: boolean;
  monitors?: ReturnType<typeof useStockMonitors> | undefined;
  privacyMask?: boolean;
  onTransferToT?: ((item: HoldingItem) => void) | undefined;
  paperPositions?: PaperPosition[] | undefined;
  paperClosedPositions?: PaperClosedPosition[] | undefined;
  paperMetrics?: HoldingsPaperMetrics | undefined;
  onClosePaperPosition?: ((code: string) => void) | undefined;
  onConfirmPaperSettlement?: ((code: string) => void) | undefined;
  onRefreshPaperPositions?: (() => Promise<void> | void) | undefined;
  onOpenPaperStock?: ((security: Security) => void) | undefined;
  initialLedgerTab?: "real" | "paper" | undefined;
  onSave: (update: (items: HoldingItem[]) => HoldingItem[]) => Promise<boolean>;
  onOpen: (item: HoldingItem) => void;
}) {
  const hasPaperSwitch = paperPositions !== undefined || paperMetrics !== undefined;
  const [ledgerTab, setLedgerTab] = useState<"real" | "paper">(initialLedgerTab);
  const [entryMode, setEntryMode] = useState<"single" | "trade" | "paste">("single");
  const [code, setCode] = useState("");
  const [shares, setShares] = useState("");
  const [availableSharesInput, setAvailableSharesInput] = useState("");
  const [costPrice, setCostPrice] = useState("");
  const [note, setNote] = useState("");
  const [tradeSide, setTradeSide] = useState<HoldingTradeSide>("buy");
  const [tradeCode, setTradeCode] = useState("");
  const [tradeShares, setTradeShares] = useState("100");
  const [tradePrice, setTradePrice] = useState("");
  const [tradeDiluteCost, setTradeDiluteCost] = useState(false);
  const [tradeNote, setTradeNote] = useState("");
  const [tradeSetup, setTradeSetup] = useState("");
  const [pasteText, setPasteText] = useState("");
  const [batchMessage, setBatchMessage] = useState("");
  const [editingMonitorCode, setEditingMonitorCode] = useState<string | null>(null);
  const [holdingSort, setHoldingSort] = useState<{ key: "marketValue" | "profit" | "profitPercent" | "changePct" | "dayProfit"; dir: "desc" | "asc" } | null>(null);
  const [tradeRecords, setTradeRecords] = useState<HoldingTradeRecord[]>(() => loadHoldingTrades());
  const [ledgerCodeFilter, setLedgerCodeFilter] = useState("all");
  const [ledgerSideFilter, setLedgerSideFilter] = useState<"all" | "buy" | "sell">("all");
  const [stopAnchorMode, setStopAnchorMode] = useState<"latest" | "cost">("latest");
  const cockpit = useCockpitAdd(msg => setBatchMessage(msg));
  const [clearTradesConfirm, setClearTradesConfirm] = useState<ConfirmDialogRequest | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState("");
  const [removedHolding, setRemovedHolding] = useState<HoldingItem | null>(null);
  const [removingCode, setRemovingCode] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [removalError, setRemovalError] = useState("");
  const holdingEditRevision = useRef(0);
  const availableSharesTouched = useRef(false);

  const {
    quotes,
    refreshing,
    todayDate,
    rows,
    quoteSummary: summary,
    riskQuotes,
    refreshQuotes
  } = useHoldingsQuotes({
    items,
    ledgerTab,
    live,
    quoteRefreshSeconds: settings.quoteRefreshSeconds
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    const syncTrades = (event?: Event) => {
      if (event && "key" in event) {
        const storageEvent = event as StorageEvent;
        if (storageEvent.key !== null && storageEvent.key !== HOLDING_TRADES_STORAGE_KEY) return;
      }
      setTradeRecords(loadHoldingTrades());
    };
    window.addEventListener("storage", syncTrades);
    window.addEventListener("a-stock-radar:holding-trades-updated", syncTrades);
    return () => {
      if (typeof window.removeEventListener === "function") {
        window.removeEventListener("storage", syncTrades);
        window.removeEventListener("a-stock-radar:holding-trades-updated", syncTrades);
      }
    };
  }, []);

  const signedMoney = (value: number) => `${value >= 0 ? "+" : ""}${fmtMoney(value)}`;
  const editHolding = (item: HoldingItem) => {
    holdingEditRevision.current += 1;
    availableSharesTouched.current = false;
    setCode(item.code);
    setShares(String(item.shares));
    setAvailableSharesInput(
      typeof item.sellableShares === "number" && Number.isFinite(item.sellableShares)
        ? String(item.sellableShares)
        : ""
    );
    setCostPrice(String(item.costPrice));
    setNote(item.note || "");
    setFormError("");
  };
  const saveHolding = async (event: FormEvent) => {
    event.preventDefault();
    const normalizedCode = code.trim();
    const normalizedShares = Number(shares);
    const normalizedCost = Number(costPrice);
    const trimmedAvailable = availableSharesInput.trim();
    const explicitAvailableTouched = availableSharesTouched.current;
    if (!/^\d{6}$/.test(normalizedCode)) {
      setFormError("请输入 6 位证券代码");
      return;
    }
    if (!/^\d+$/.test(shares.trim()) || !Number.isSafeInteger(normalizedShares) || normalizedShares <= 0) {
      setFormError("持仓数量必须是大于 0 的安全整数，请检查原始输入");
      return;
    }
    let explicitSellable: number | undefined;
    if (trimmedAvailable !== "") {
      const parsedAvailable = Number(trimmedAvailable);
      if (!/^\d+$/.test(trimmedAvailable) || !Number.isSafeInteger(parsedAvailable) || parsedAvailable < 0) {
        setFormError("可用股数必须是大于或等于 0 的安全整数");
        return;
      }
      if (explicitAvailableTouched && parsedAvailable > normalizedShares) {
        setFormError("可用股数不能超过持仓数量");
        return;
      }
      explicitSellable = Math.min(parsedAvailable, normalizedShares);
    }
    if (!Number.isFinite(normalizedCost) || normalizedCost <= 0) {
      setFormError("成本价必须大于 0");
      return;
    }
    if (submitting) return;
    const submittedRevision = holdingEditRevision.current;
    const existing = items.find(item => item.code === normalizedCode);
    if (!existing && items.length >= MAX_HOLDINGS_COUNT) {
      setFormError(`最多保存 ${MAX_HOLDINGS_COUNT} 只持仓，请先清理部分已清仓标的后再添加`);
      return;
    }
    setSubmitting(true);
    setFormError("");
    try {
      const choices = await window.stockApi.search(normalizedCode);
      const security = choices.find((item) => item.code === normalizedCode);
      if (!security) throw new Error("未找到该证券，请确认代码后重试");
      const timestamp = new Date().toISOString();
      const saveDay = shanghaiDateTag(timestamp);
      const validSaveDay = /^\d{4}-\d{2}-\d{2}$/.test(saveDay) ? saveDay : undefined;
      const resolvedSellable = explicitSellable !== undefined
        ? explicitSellable
        : !explicitAvailableTouched && typeof existing?.sellableShares === "number" && Number.isFinite(existing.sellableShares)
          ? Math.max(0, Math.min(Math.floor(existing.sellableShares), normalizedShares))
          : undefined;
      const nextItem: HoldingItem = {
        ...security,
        shares: normalizedShares,
        ...(resolvedSellable !== undefined ? { sellableShares: resolvedSellable, ...(validSaveDay ? { sellableAsOf: validSaveDay } : {}) } : {}),
        costPrice: clampHoldingCostPrice(normalizedCost),
        note: note.trim().slice(0, 160),
        createdAt: existing?.createdAt || timestamp,
        updatedAt: timestamp
      };
      if (!await onSave(current => {
        const currentItem = current.find(item => item.code === normalizedCode);
        if (existing && !currentItem) return current;
        const preservedSellable = explicitSellable !== undefined
          ? explicitSellable
          : !explicitAvailableTouched && typeof currentItem?.sellableShares === "number" && Number.isFinite(currentItem.sellableShares)
            ? Math.max(0, Math.min(Math.floor(currentItem.sellableShares), normalizedShares))
            : undefined;
        const mergedItem: HoldingItem = {
          ...nextItem,
          createdAt: currentItem?.createdAt || nextItem.createdAt
        };
        if (preservedSellable !== undefined) {
          mergedItem.sellableShares = preservedSellable;
          const preservedAsOf = explicitSellable !== undefined ? validSaveDay : currentItem?.sellableAsOf;
          if (preservedAsOf) mergedItem.sellableAsOf = preservedAsOf;
          else delete mergedItem.sellableAsOf;
        } else {
          delete mergedItem.sellableShares;
          delete mergedItem.sellableAsOf;
        }
        return [...current.filter(item => item.code !== normalizedCode), mergedItem]
          .sort((left, right) => left.code.localeCompare(right.code));
      })) return;
      if (holdingEditRevision.current !== submittedRevision) return;
      availableSharesTouched.current = false;
      setCode("");
      setShares("");
      setAvailableSharesInput("");
      setCostPrice("");
      setNote("");
    } catch (error) {
      setFormError(userErrorText(error, "持仓保存失败"));
    } finally {
      setSubmitting(false);
    }
  };
  const removeHolding = async (item: HoldingItem) => {
    if (removingCode || restoring) return;
    setRemovingCode(item.code);
    setRemovalError("");
    let removed: HoldingItem | undefined;
    try {
      const saved = await onSave(current => {
        removed = current.find(entry => entry.code === item.code);
        return current.filter(entry => entry.code !== item.code);
      });
      if (saved && removed) setRemovedHolding(removed);
      else if (!saved) setRemovalError("持仓移除失败，原有持仓已保留，请重试。");
    } catch {
      setRemovalError("持仓移除失败，原有持仓已保留，请重试。");
    } finally {
      setRemovingCode(null);
    }
  };
  const pasteParsed = useMemo(() => parseHoldingsPaste(pasteText), [pasteText]);
  const tradePreview = useMemo(() => {
    const cleanCode = tradeCode.trim();
    if (!/^\d{6}$/.test(cleanCode)) return null;
    return applyHoldingTrade({
      items,
      code: cleanCode,
      side: tradeSide,
      shares: Number(tradeShares),
      price: Number(tradePrice),
      diluteCost: tradeSide === "sell" ? tradeDiluteCost : false,
      note: tradeNote
    });
  }, [items, tradeCode, tradeSide, tradeShares, tradePrice, tradeDiluteCost, tradeNote]);

  const sortedRows = useMemo(() => {
    if (!holdingSort) return rows;
    const { key, dir } = holdingSort;
    return rows.slice().sort((left, right) => {
      const lv = left[key];
      const rv = right[key];
      const lValid = Number.isFinite(lv);
      const rValid = Number.isFinite(rv);
      if (!lValid && !rValid) return left.item.code.localeCompare(right.item.code);
      if (!lValid) return 1;
      if (!rValid) return -1;
      return (dir === "desc" ? rv - lv : lv - rv) || left.item.code.localeCompare(right.item.code);
    });
  }, [rows, holdingSort]);

  const toggleHoldingSort = (key: "marketValue" | "profit" | "profitPercent" | "changePct" | "dayProfit") => {
    setHoldingSort(prev => (prev && prev.key === key ? { key, dir: prev.dir === "desc" ? "asc" : "desc" } : { key, dir: "desc" }));
  };

  const holdingCodeSet = useMemo(() => new Set(items.map(i => i.code)), [items]);
  const holdingAlerts = useMemo(
    () => (monitors?.alerts || []).filter(alert => holdingCodeSet.has(alert.code)),
    [monitors?.alerts, holdingCodeSet]
  );
  const tradeSummary = useMemo(() => summarizeHoldingTrades(tradeRecords, loadHoldingTradeLedger().archived), [tradeRecords]);

  const unmonitoredRows = useMemo(
    () => (monitors ? rows.filter(row => !monitors.configs[row.item.code]?.enabled) : []),
    [monitors, rows]
  );

  const partialStopRisks = useMemo(() => evaluatePricedStopRisks(items, riskQuotes), [items, riskQuotes]);
  const selectedTradeHolding = useMemo(() => {
    const clean = tradeCode.trim();
    return /^\d{6}$/.test(clean) ? (items.find(i => i.code === clean) as HoldingItemWithSellable | undefined) : undefined;
  }, [items, tradeCode]);
  const tradeSharePresets = useMemo(
    () =>
      computeHoldingTradeSharePresets({
        code: tradeCode,
        side: tradeSide,
        totalShares: selectedTradeHolding?.shares ?? 0,
        sellableShares: selectedTradeHolding?.sellableShares
      }),
    [selectedTradeHolding?.sellableShares, selectedTradeHolding?.shares, tradeCode, tradeSide]
  );
  const singleExistingHolding = useMemo(() => {
    const clean = code.trim();
    return /^\d{6}$/.test(clean) ? items.find(i => i.code === clean) : undefined;
  }, [code, items]);
  const singleEntryPreview = useMemo(() => {
    const nShares = Number(shares);
    const nCost = Number(costPrice);
    if (!Number.isSafeInteger(nShares) || nShares <= 0 || !Number.isFinite(nCost) || nCost <= 0) return null;
    const estCostValue = nShares * nCost;
    const otherCost = items.filter(i => i.code !== code.trim()).reduce((acc, i) => acc + i.shares * i.costPrice, 0);
    const weightPct = otherCost + estCostValue > 0 ? (estCostValue / (otherCost + estCostValue)) * 100 : 100;
    return { estCostValue, weightPct };
  }, [code, costPrice, items, shares]);
  const filteredTradeRecords = useMemo(
    () =>
      tradeRecords.filter(
        rec =>
          (ledgerCodeFilter === "all" || rec.code === ledgerCodeFilter) &&
          (ledgerSideFilter === "all" || rec.side === ledgerSideFilter)
      ),
    [ledgerCodeFilter, ledgerSideFilter, tradeRecords]
  );
  const ledgerStockOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const rec of tradeRecords) {
      if (!seen.has(rec.code)) seen.set(rec.code, rec.name || rec.code);
    }
    return [...seen.entries()];
  }, [tradeRecords]);
  const paperClosedPositions = useMemo<PaperClosedPosition[]>(() => {
    if (ledgerTab !== "paper") return [];
    if (paperClosedPositionsProp !== undefined) return paperClosedPositionsProp.slice(0, 40);
    try {
      return (loadPaperState().closedPositions || []).slice(0, 40);
    } catch {
      return [];
    }
  }, [ledgerTab, paperClosedPositionsProp]);

  const prefillQuickTrade = (item: HoldingItemWithSellable, defaultSide: HoldingTradeSide) => {
    setEntryMode("trade");
    setFormError("");
    setTradeSide(defaultSide);
    setTradeCode(item.code);
    const livePrice = Number(quotes[item.code]?.quote?.latest);
    setTradePrice(Number.isFinite(livePrice) && livePrice > 0 ? livePrice.toFixed(2) : String(item.costPrice));
    const presets = computeHoldingTradeSharePresets({
      code: item.code,
      side: defaultSide,
      totalShares: item.shares,
      sellableShares: item.sellableShares
    });
    const halfPreset = presets.find(p => p.label === "半仓") || presets[0];
    setTradeShares(String(halfPreset?.shares ?? 100));
  };

  const submitTradeLedger = async (event: FormEvent) => {
    event.preventDefault();
    const cleanCode = tradeCode.trim();
    if (!/^\d{6}$/.test(cleanCode)) { setFormError("请输入 6 位证券代码"); return; }
    if (submitting) return;
    if (!confirmBuyDespiteDailyLoss({ side: tradeSide, limitYuan: settings.realDailyLossLimitYuan, records: tradeRecords,
      unrealizedDayPnl: summary.dayPricedCount ? summary.dayProfit : null })) return;
    setSubmitting(true);
    setFormError("");
    setBatchMessage("");
    try {
      let resolved: Security | undefined;
      if (tradeSide === "buy" && !items.some(item => item.code === cleanCode) && typeof window !== "undefined" && typeof window.stockApi?.search === "function") {
        const choices = await window.stockApi.search(cleanCode);
        resolved = Array.isArray(choices) ? choices.find(entry => entry.code === cleanCode) : undefined;
        if (!resolved) throw new Error("未找到该证券，请确认代码后重试");
      }
      let summaryText = "";
      let settledPnl: number | null = null;
      let settledDilutedPnl: number | undefined;
      let settledName = resolved?.name || cleanCode;
      const numericShares = Number(tradeShares);
      const numericPrice = Number(tradePrice);
      const saved = await onSave(current => {
        const prevItem = current.find(item => item.code === cleanCode);
        const outcome = applyHoldingTrade({
          items: current,
          code: cleanCode,
          name: resolved?.name,
          secid: resolved?.secid,
          thscode: resolved?.thscode,
          marketName: resolved?.marketName,
          side: tradeSide,
          shares: numericShares,
          price: numericPrice,
          diluteCost: tradeSide === "sell" ? tradeDiluteCost : false,
          note: tradeNote
        });
        if (!outcome.ok) throw new Error(outcome.error);
        summaryText = outcome.summary;
        settledPnl = outcome.realizedPnl;
        settledDilutedPnl = outcome.dilutedPnl;
        settledName = resolved?.name || prevItem?.name || outcome.nextItems.find(item => item.code === cleanCode)?.name || cleanCode;
        return outcome.nextItems;
      });
      if (saved) {
        // 持仓已落盘：流水写失败只提示，不能走外层 catch，否则表单保留会诱导用户重复提交、重复记账。
        let ledgerWarning = "";
        try {
          setTradeRecords(appendHoldingTradeRecord({
            code: cleanCode,
            name: settledName,
            side: tradeSide,
            shares: numericShares,
            price: numericPrice,
            realizedPnl: settledPnl,
            dilutedPnl: settledDilutedPnl,
            note: tradeNote,
            setup: tradeSetup
          }));
        } catch (ledgerError) {
          ledgerWarning = userErrorText(ledgerError, "持仓已更新，但这笔成交流水未能保存，请勿重复提交本笔交易");
        }
        setBatchMessage(ledgerWarning ? `${summaryText}；${ledgerWarning}` : summaryText);
        setTradeCode("");
        setTradeShares("100");
        setTradePrice("");
        setTradeNote("");
        setTradeSetup("");
      }
    } catch (error) {
      setFormError(userErrorText(error, "加减仓记账失败"));
    } finally {
      setSubmitting(false);
    }
  };

  const submitPasteImport = async (event: FormEvent) => {
    event.preventDefault();
    if (!pasteParsed.entries.length) {
      setFormError("请至少粘贴 1 行有效的持仓记录（例如：600519 贵州茅台 200 1480.5）");
      return;
    }
    if (submitting) return;
    setSubmitting(true);
    setFormError("");
    setBatchMessage("");
    try {
      const resolvedNames: Record<string, Security> = {};
      if (typeof window !== "undefined" && typeof window.stockApi?.search === "function") {
        const existingByCode = new Map(items.map(item => [item.code, item]));
        const needLookup = pasteParsed.entries.filter(row => {
          if (row.name !== row.code) return false;
          const cached = existingByCode.get(row.code);
          return !cached || !cached.name || cached.name === row.code;
        });
        const chunkSize = 8;
        for (let i = 0; i < needLookup.length; i += chunkSize) {
          const chunk = needLookup.slice(i, i + chunkSize);
          await Promise.allSettled(
            chunk.map(async row => {
              const choices = await window.stockApi.search(row.code);
              const hit = Array.isArray(choices) ? choices.find(entry => entry.code === row.code) : undefined;
              if (hit) resolvedNames[row.code] = hit;
            })
          );
        }
      }
      const saved = await onSave(current => mergeImportedHoldings(current, pasteParsed.entries, resolvedNames));
      if (saved) {
        setBatchMessage(`已导入或更新 ${pasteParsed.entries.length} 只持仓${pasteParsed.errors.length ? `（跳过 ${pasteParsed.errors.length} 行格式异常）` : ""}`);
        setPasteText("");
        setEntryMode("single");
      }
    } catch (error) {
      setFormError(userErrorText(error, "批量导入失败"));
    } finally {
      setSubmitting(false);
    }
  };

  const handlePasteFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const buffer = await file.arrayBuffer();
      let decoded = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
      if (decoded.includes("\uFFFD")) {
        try {
          decoded = new TextDecoder("gbk").decode(buffer);
        } catch {
          // Keep UTF-8 decoded fallback when GBK decoder is unavailable.
        }
      }
      setPasteText(decoded.replace(/^\uFEFF/, ""));
      setFormError("");
      setBatchMessage(`已读取文件「${file.name}」，请核对下方导入预览后点击确认导入`);
    } catch {
      setFormError("持仓文件读取失败，请确认为 .csv / .tsv / .txt 文本格式");
    }
  };

  const applyBatchStopLoss = (anchorOverride?: "latest" | "cost") => {
    if (!monitors?.save || !unmonitoredRows.length) return;
    const anchor = anchorOverride ?? stopAnchorMode;
    const patches: Record<string, NonNullable<ReturnType<typeof buildStopLossMonitorConfig>>> = {};
    for (const row of unmonitoredRows) {
      const refPrice = anchor === "cost"
        ? row.item.costPrice
        : (row.quoteAvailable && row.latest > 0 ? row.latest : row.item.costPrice);
      const cfg = buildStopLossMonitorConfig(refPrice, -5, monitors.configs[row.item.code]);
      if (cfg) patches[row.item.code] = cfg;
    }
    let enabledCount = 0;
    if (typeof (monitors as { saveBatch?: (p: typeof patches) => number }).saveBatch === "function") {
      enabledCount = (monitors as { saveBatch: (p: typeof patches) => number }).saveBatch(patches);
    } else {
      for (const [c, cfg] of Object.entries(patches)) {
        if (monitors.save(c, cfg)) enabledCount += 1;
      }
    }
    setBatchMessage(`已为 ${enabledCount} 只未设预警持仓统一按${anchor === "cost" ? "成本价" : "现价"}启用 -5% 止损盯盘`);
  };

  const undoRemoval = async () => {
    if (!removedHolding || restoring || removingCode) return;
    const removed = removedHolding;
    setRestoring(true);
    setRemovalError("");
    try {
      const saved = await onSave(current => current.some(entry => entry.code === removed.code)
        ? current
        : [...current, removed].sort((left, right) => left.code.localeCompare(right.code)));
      if (saved) setRemovedHolding(current => current === removed ? null : current);
      else setRemovalError("撤销移除失败，恢复记录已保留，请重试。");
    } catch {
      setRemovalError("撤销移除失败，恢复记录已保留，请重试。");
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div className="holdings-workspace">
      <PageHeading
        title="持仓股"
        description="持仓数据仅保存在本机；支持单只录入、买卖加减仓自动摊薄成本、多行粘贴导入及一键止损盯盘。"
        actions={<button className="secondary-btn" onClick={() => { void refreshQuotes(); if (ledgerTab === "paper") void onRefreshPaperPositions?.(); }} disabled={refreshing}>{refreshing ? <LoaderCircle className="spin" size={16} /> : <RefreshCw size={16} />}刷新行情</button>}
      />
      {hasPaperSwitch && (
        <div className="holdings-mode-tabs holdings-account-tabs" role="tablist" aria-label="实盘与模拟盘持仓切换">
          <button type="button" role="tab" aria-selected={ledgerTab === "real"} className={ledgerTab === "real" ? "active" : ""} onClick={() => setLedgerTab("real")}>
            实盘持仓 ({items.length})
          </button>
          <button type="button" role="tab" aria-selected={ledgerTab === "paper"} className={ledgerTab === "paper" ? "active" : ""} onClick={() => { setLedgerTab("paper"); void onRefreshPaperPositions?.(); }}>
            模拟盘持仓 ({paperPositions?.length ?? 0})
          </button>
        </div>
      )}
      {hasPaperSwitch && ledgerTab === "paper" ? (
        renderHoldingsPaperSection({
          paperPositions,
          paperClosedPositions,
          paperMetrics,
          privacyMask,
          todayDate,
          cockpit,
          signedMoney,
          signedPercent: fmtPercent,
          onOpenPaperStock,
          onConfirmPaperSettlement,
          onClosePaperPosition
        })
      ) : (
        <>
          <section className="panel holdings-summary-panel">
            <PanelTitle title="持仓总览" subtitle={`本轮有效报价 ${summary.pricedCount}/${items.length} 条；汇总仅覆盖本轮有效报价的持仓`} icon={WalletCards} badge={`${items.length} 只`} />
            {summary.referenceCount > 0 && <p className="warning-banner" role="status">{summary.referenceCount} 只持仓刷新失败，上次报价仅供参考，不计入汇总。</p>}
            <div className="fact-grid holdings-summary-grid">
              <Fact label="持仓市值" value={summary.pricedCount ? maskSensitiveText(fmtMoney(summary.marketValue), privacyMask) : "--"} />
              <Fact label="持仓成本" value={summary.pricedCount ? maskSensitiveText(fmtMoney(summary.costValue), privacyMask) : "--"} />
              <Fact
                label="浮动盈亏"
                value={summary.pricedCount ? `${maskSensitiveText(signedMoney(summary.profit), privacyMask)}（${fmtPercent(summary.profitPercent)}）` : "--"}
                tone={summary.pricedCount && summary.profit !== 0 ? summary.profit > 0 ? "up" : "down" : ""}
              />
              <Fact
                label="今日盈亏"
                value={summary.dayPricedCount ? `${maskSensitiveText(signedMoney(summary.dayProfit), privacyMask)}${Number.isFinite(summary.dayProfitPercent) ? `（${fmtPercent(summary.dayProfitPercent)}）` : ""}` : "--"}
                tone={summary.dayPricedCount && summary.dayProfit !== 0 ? summary.dayProfit > 0 ? "up" : "down" : ""}
              />
            </div>
            <DailyLossGuardBar limitYuan={settings.realDailyLossLimitYuan} unrealizedDayPnl={summary.dayPricedCount ? summary.dayProfit : null} records={tradeRecords} masked={privacyMask} />
          </section>
          <div className="holdings-workspace-grid">
            {renderHoldingsEntrySection({
              entryMode,
              setEntryMode,
              setFormError,
              items,
              quotes,
              privacyMask,
              submitting,
              formError,
              batchMessage,
              holdingEditRevision,
              availableSharesTouched,
              code,
              setCode,
              shares,
              setShares,
              availableSharesInput,
              setAvailableSharesInput,
              costPrice,
              setCostPrice,
              note,
              setNote,
              singleExistingHolding,
              singleEntryPreview,
              saveHolding,
              prefillQuickTrade,
              tradeSide,
              setTradeSide,
              tradeCode,
              setTradeCode,
              tradeShares,
              setTradeShares,
              tradePrice,
              setTradePrice,
              tradeDiluteCost,
              setTradeDiluteCost,
              tradeNote,
              setTradeNote,
              tradeSetup,
              setTradeSetup,
              selectedTradeHolding,
              tradeSharePresets,
              tradePreview,
              submitTradeLedger,
              pasteText,
              setPasteText,
              pasteParsed,
              handlePasteFileChange,
              submitPasteImport
            })}
            <section className="panel holdings-table-panel">
              <PanelTitle
                title="持仓明细"
                subtitle="报价暂不可用时保留持仓，不使用成本价伪造实时盈亏。"
                icon={LineChart}
                badge={rows.length && monitors ? (unmonitoredRows.length ? `${unmonitoredRows.length} 只未设止损` : "已全设盯盘") : undefined}
              />
              {rows.length > 0 && monitors && unmonitoredRows.length > 0 && (
                <div className="holdings-quick-bar">
                  <span>还有 <b>{unmonitoredRows.length}</b> 只持仓未启用条件盯盘，建议至少设定 -5% 止损防守线。</span>
                  <div className="holdings-quick-bar-actions">
                    <button
                      type="button"
                      className={`holdings-lot-pill${stopAnchorMode === "latest" ? " active" : ""}`}
                      onClick={() => setStopAnchorMode("latest")}
                      title="按当前最新报价下移 5% 作为动态回撤防守线"
                    >
                      基准：按现价
                    </button>
                    <button
                      type="button"
                      className={`holdings-lot-pill${stopAnchorMode === "cost" ? " active" : ""}`}
                      onClick={() => setStopAnchorMode("cost")}
                      title="按你的持仓成本价下移 5% 作为本金硬止损线"
                    >
                      基准：按成本价
                    </button>
                    <button type="button" className="secondary-btn" onClick={() => applyBatchStopLoss()}>
                      <ShieldAlert size={14} />为未设盯盘持仓一键加 -5% 止损
                    </button>
                  </div>
                </div>
              )}
              {partialStopRisks.missingCount > 0 && (partialStopRisks.breach.length > 0 || partialStopRisks.near.length > 0) && (
                <div className="holdings-partial-stop-banner">
                  <span>
                    <ShieldAlert size={14} />{" "}
                    虽有 {partialStopRisks.missingCount} 只持仓暂无报价，但已报价持仓中发现风控警报：
                    {[
                      ...partialStopRisks.breach.map(b => `${b.name} (${b.pnlPct.toFixed(1)}%，已破 -8% 止损线)`),
                      ...partialStopRisks.near.map(n => `${n.name} (${n.pnlPct.toFixed(1)}%，临近 -5% 止损线)`)
                    ].slice(0, 3).join("；")}
                  </span>
                  {(() => {
                    const topHit = partialStopRisks.breach[0] || partialStopRisks.near[0];
                    const hitHolding = topHit ? items.find(i => i.code === topHit.code) : undefined;
                    return hitHolding ? (
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => prefillQuickTrade(hitHolding as HoldingItemWithSellable, "sell")}
                      >
                        快捷减仓 {hitHolding.name}
                      </button>
                    ) : null;
                  })()}
                </div>
              )}
              {removedHolding && <div className="warning-banner" role="status">已移除 {removedHolding.name}（{removedHolding.code}）<button type="button" className="table-action" aria-label="撤销移除" disabled={restoring || Boolean(removingCode)} onClick={() => void undoRemoval()}>{restoring ? "正在恢复" : "撤销"}</button></div>}
              {removalError && <p className="holdings-form-error" role="alert">{removalError}</p>}
              {rows.length ? (
                <>
                  <div className="table holdings-table" role="table" aria-label="持仓明细">
                    <div className="th tr" role="row">
                      <span role="columnheader">股票 / 备注</span>
                      <span role="columnheader">持仓 / 成本 / 止损</span>
                      <span role="columnheader" aria-sort={holdingSort?.key === "changePct" || holdingSort?.key === "dayProfit" ? (holdingSort.dir === "desc" ? "descending" : "ascending") : "none"}>
                        <button type="button" className={`column-sort-button${holdingSort?.key === "changePct" ? " active" : ""}`} onClick={() => toggleHoldingSort("changePct")}>
                          今日涨跌{holdingSort?.key === "changePct" ? (holdingSort.dir === "desc" ? " ▾" : " ▴") : ""}
                        </button>
                        {" / "}
                        <button type="button" className={`column-sort-button${holdingSort?.key === "dayProfit" ? " active" : ""}`} onClick={() => toggleHoldingSort("dayProfit")}>
                          今日盈亏{holdingSort?.key === "dayProfit" ? (holdingSort.dir === "desc" ? " ▾" : " ▴") : ""}
                        </button>
                      </span>
                      <span role="columnheader" aria-sort={holdingSort?.key === "marketValue" ? (holdingSort.dir === "desc" ? "descending" : "ascending") : "none"}>
                        <button type="button" className={`column-sort-button${holdingSort?.key === "marketValue" ? " active" : ""}`} onClick={() => toggleHoldingSort("marketValue")}>
                          市值{holdingSort?.key === "marketValue" ? (holdingSort.dir === "desc" ? " ▾" : " ▴") : ""}
                        </button>
                      </span>
                      <span role="columnheader" aria-sort={holdingSort?.key === "profit" || holdingSort?.key === "profitPercent" ? (holdingSort.dir === "desc" ? "descending" : "ascending") : "none"}>
                        <button type="button" className={`column-sort-button${holdingSort?.key === "profit" ? " active" : ""}`} onClick={() => toggleHoldingSort("profit")}>
                          浮盈额{holdingSort?.key === "profit" ? (holdingSort.dir === "desc" ? " ▾" : " ▴") : ""}
                        </button>
                        {" / "}
                        <button type="button" className={`column-sort-button${holdingSort?.key === "profitPercent" ? " active" : ""}`} onClick={() => toggleHoldingSort("profitPercent")}>
                          浮盈率{holdingSort?.key === "profitPercent" ? (holdingSort.dir === "desc" ? " ▾" : " ▴") : ""}
                        </button>
                      </span>
                      <span role="columnheader">操作</span>
                    </div>
                    {sortedRows.map((row) => {
                      const holdingWithSellable = row.item as HoldingItemWithSellable;
                      const sellableShares =
                        typeof holdingWithSellable.sellableShares === "number" && Number.isFinite(holdingWithSellable.sellableShares)
                          ? holdingWithSellable.sellableShares
                          : undefined;
                      const cfg = monitors?.configs?.[row.item.code];
                      const stopPrice = computeMonitorStopPrice(cfg);
                      const stopGapPct = stopPrice && row.quoteAvailable && row.latest > 0
                        ? ((row.latest - stopPrice) / row.latest) * 100
                        : null;
                      return (
                        <div className="tr" key={row.item.code} role="row">
                          <span role="rowheader" className="stock-cell" title={row.item.note || row.item.name}>
                            <b>{row.item.name}</b>
                            <small>{row.item.code}</small>
                            <small>
                              <button
                                type="button"
                                className="link-btn holdings-inline-link"
                                onClick={() => prefillQuickTrade(holdingWithSellable, "sell")}
                                title="一键带入该持仓到左侧加减仓记账"
                              >
                                加减仓
                              </button>
                              {"·"}
                              <CockpitAddTrigger
                                security={{
                                  code: row.item.code,
                                  name: row.item.name,
                                  secid: row.item.secid || inferSecid(row.item.code),
                                  assetType: row.item.assetType || inferAssetType(row.item.code)
                                }}
                                source="实盘持仓"
                                referencePrice={row.quoteAvailable ? row.latest : row.item.costPrice}
                                stopPrice={stopPrice ?? undefined}
                                defaultNote={row.item.note ? `持仓成本 ${fmt(row.item.costPrice)} · ${row.item.note}` : `持仓成本 ${fmt(row.item.costPrice)}`}
                                className="link-btn holdings-inline-link"
                                planned={cockpit.plannedCodes.has(row.item.code)}
                                onOpen={cockpit.open}
                              />
                              {onTransferToT && (
                                <>
                                  {"·"}
                                  <button type="button" className="link-btn holdings-inline-link" onClick={() => onTransferToT(holdingWithSellable)}><ArrowLeftRight size={11} />转做T</button>
                                </>
                              )}
                            </small>
                            {row.item.note && <small className="holdings-note-snippet">{row.item.note}</small>}
                          </span>
                          <span role="cell">
                            {maskSensitiveText(row.item.shares.toLocaleString("zh-CN"), privacyMask)} 股
                            {sellableShares !== undefined && (
                              <small> · 可用 {maskSensitiveText(sellableShares.toLocaleString("zh-CN"), privacyMask)} 股</small>
                            )}{" "}
                            <small>成本 {fmt(row.item.costPrice)} 元</small>
                            <small className={stopPrice ? "tone-ok" : cfg?.enabled ? "tone-ok" : "tone-warn"}>
                              {stopPrice
                                ? `止损 ≤ ${stopPrice.toFixed(2)}${stopGapPct !== null ? ` (距 ${stopGapPct.toFixed(1)}%)` : ""}`
                                : cfg?.enabled
                                  ? "已设条件盯盘"
                                  : "未设止损预警"}
                            </small>
                          </span>
                          <span role="cell">{row.quoteAvailable ? <><b>{fmt(row.latest)} 元</b><small className={Number.isFinite(row.changePct) ? row.changePct >= 0 ? "holding-pnl up" : "holding-pnl down" : ""}>{Number.isFinite(row.changePct) ? fmtPercent(row.changePct) : "--"}</small>{Number.isFinite(row.dayProfit) ? <small className={row.dayProfit >= 0 ? "holding-pnl up" : "holding-pnl down"}>今日 {maskSensitiveText(signedMoney(row.dayProfit), privacyMask)}</small> : null}<small>{row.quoteFailed ? "上次报价" : "报价更新"} {formatShanghaiDateTime(row.quoteUpdatedAt)}{row.quoteFailed ? " · 刷新失败" : ""}</small></> : <small>{row.quoteFailed ? "刷新失败，报价待恢复" : "等待报价"}</small>}</span>
                          <span role="cell">{row.quoteAvailable ? <>{maskSensitiveText(fmtMoney(row.marketValue), privacyMask)}{row.quoteFailed && <small>参考市值</small>}</> : "--"}</span>
                          <span role="cell" className={row.quoteAvailable && Number.isFinite(row.profit) ? (row.profit >= 0 ? "holding-pnl up" : "holding-pnl down") : ""}>{row.quoteAvailable ? <><b>{maskSensitiveText(signedMoney(row.profit), privacyMask)}</b><small>{fmtPercent(row.profitPercent)}{row.quoteFailed ? " · 参考盈亏" : ""}</small></> : "--"}</span>
                          <span role="cell" className="holdings-row-actions">
                            <button className="table-action" onClick={() => onOpen(row.item)}>分析</button>
                            {canOpenAgent() && (
                              <button
                                type="button"
                                className="table-action"
                                title="带入持仓成本价与备注，让 AI 诊断去留与风控位"
                                onClick={() => openAgentFor(
                                  { code: row.item.code, name: row.item.name, assetType: row.item.assetType },
                                  "holding",
                                  {
                                    origin: "holdings",
                                    isHolding: true,
                                    ...(row.item.costPrice > 0 ? { costPrice: row.item.costPrice } : {}),
                                    ...(row.item.note ? { holdingNote: row.item.note } : {})
                                  }
                                )}
                              >
                                <MessagesSquare size={12} />AI 诊断
                              </button>
                            )}
                            <button className="table-action" onClick={() => { setEntryMode("single"); editHolding(row.item); }}>编辑</button>
                            {monitors && <button className="table-action" onClick={() => setEditingMonitorCode(editingMonitorCode === row.item.code ? null : row.item.code)}>{monitors.configs[row.item.code]?.enabled ? "盯盘中" : "盯盘"}</button>}
                            <button className="table-action danger" disabled={Boolean(removingCode) || restoring} onClick={() => void removeHolding(row.item)}>{removingCode === row.item.code ? "正在移除" : "移除"}</button>
                          </span>
                        </div>
                      );
                    })}
                  </div>
                  {monitors && editingMonitorCode && (() => {
                    const target = items.find(entry => entry.code === editingMonitorCode);
                    if (!target) return null;
                    const targetRow = rows.find(r => r.item.code === target.code);
                    return (
                      <Suspense fallback={null}>
                        <LazyStockMonitorEditor
                          key={target.code}
                          stock={target}
                          config={monitors.configs[target.code]}
                          context={{
                            referencePrice: targetRow?.quoteAvailable ? targetRow.latest : null,
                            changePct: targetRow && Number.isFinite(targetRow.changePct) ? targetRow.changePct : null,
                            costPrice: target.costPrice,
                            shares: target.shares
                          }}
                          onCancel={() => setEditingMonitorCode(null)}
                          onSave={next => {
                            const ok = monitors.save(target.code, next);
                            if (ok) setEditingMonitorCode(null);
                            return ok;
                          }}
                        />
                      </Suspense>
                    );
                  })()}
                </>
              ) : (
                <div className="favorites-empty holdings-empty"><WalletCards size={32} /><b>还没有录入持仓</b><span>输入证券代码、数量和成本价后保存；数据只留在本机。</span></div>
              )}
            </section>
          </div>
          <HoldingsRiskBoard holdings={items} quotes={riskQuotes} />
          {holdingAlerts.length > 0 && (
            <section className="panel monitor-alert-panel holdings-alert-panel">
              <header>
                <Bell size={17} />
                <h3>持仓盯盘预警记录</h3>
                <span>共 {holdingAlerts.length} 条</span>
                {(monitors?.ackAlert || monitors?.clearAlerts) && (
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() => {
                      if (monitors?.clearAlerts) {
                        monitors.clearAlerts([...holdingCodeSet]);
                      } else {
                        holdingAlerts.forEach(alert => monitors?.ackAlert?.(alert.id));
                      }
                    }}
                  >
                    清空持仓预警
                  </button>
                )}
              </header>
              <div>
                {holdingAlerts.map(alert => {
                  const matchedHolding = items.find(entry => entry.code === alert.code);
                  const openAlertHolding = () => {
                    onOpen(matchedHolding || {
                      code: alert.code,
                      name: alert.name,
                      secid: inferSecid(alert.code),
                      assetType: inferAssetType(alert.code),
                      shares: 0,
                      costPrice: 0,
                      createdAt: "",
                      updatedAt: ""
                    });
                  };
                  return (
                    <article
                      key={alert.id}
                      className="monitor-alert-clickable"
                      style={{ cursor: "pointer" }}
                      onClick={openAlertHolding}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 8, justifyContent: "space-between" }}>
                        <button
                          type="button"
                          className="link-btn"
                          style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: 0, textAlign: "left" }}
                          onClick={event => {
                            event.stopPropagation();
                            openAlertHolding();
                          }}
                        >
                          <b>{alert.name}</b>
                          <span>{alert.code}</span>
                          <time>{formatShanghaiDateTime(alert.triggeredAt)}</time>
                        </button>
                        {monitors?.ackAlert && (
                          <button
                            type="button"
                            className="table-action"
                            aria-label={`确认持仓预警 ${alert.name} ${alert.code}`}
                            onClick={event => {
                              event.stopPropagation();
                              monitors.ackAlert(alert.id);
                            }}
                          >
                            <Check size={12} />已读
                          </button>
                        )}
                      </div>
                      <p>{alert.detail}</p>
                    </article>
                  );
                })}
              </div>
            </section>
          )}
          <details className="panel holdings-trades-ledger-panel">
            <summary>
              <History size={16} />
              <b>实盘成交流水与累计已实现盈亏</b>
              <span>
                共 {tradeSummary.totalCount} 笔成交
                {tradeSummary.sellCount > 0 ? ` · 卖出结算 ${tradeSummary.sellCount} 笔（胜 ${tradeSummary.winCount}）· 累计已实现盈亏 ${maskSensitiveText(signedMoney(tradeSummary.cumulativeRealizedPnl), privacyMask)}${tradeSummary.cumulativeDilutedPnl ? `（历史减仓累计抵扣成本 ${maskSensitiveText(signedMoney(tradeSummary.cumulativeDilutedPnl), privacyMask)}，随清仓兑现入已实现）` : ""}` : ""}
              </span>
            </summary>
            {tradeRecords.length > 0 ? (
              <div className="holdings-trades-ledger-body">
                <div className="holdings-trades-ledger-actions">
                  <div className="holdings-ledger-filters">
                    <select
                      aria-label="按股票筛选成交流水"
                      value={ledgerCodeFilter}
                      onChange={event => setLedgerCodeFilter(event.target.value)}
                    >
                      <option value="all">全部股票（{tradeRecords.length}）</option>
                      {ledgerStockOptions.map(([optCode, optName]) => (
                        <option key={optCode} value={optCode}>{optName} ({optCode})</option>
                      ))}
                    </select>
                    <select
                      aria-label="按方向筛选成交流水"
                      value={ledgerSideFilter}
                      onChange={event => setLedgerSideFilter(event.target.value as "all" | "buy" | "sell")}
                    >
                      <option value="all">全部方向</option>
                      <option value="buy">仅看买入/加仓</option>
                      <option value="sell">仅看卖出/减仓</option>
                    </select>
                  </div>
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() => {
                      setClearTradesConfirm({
                        title: "清空实盘成交流水",
                        message: "将永久删除本机保存的全部实盘成交流水与累计已实现盈亏统计，且无法撤销。",
                        details: ["当前持仓数量和成本不会受影响，仅清空历史成交归档记录。"],
                        confirmLabel: "清空记录",
                        tone: "danger"
                      });
                    }}
                  >
                    <Trash2 size={14} />清空成交流水
                  </button>
                </div>
                <TradeSetupStats records={tradeRecords} masked={privacyMask} />
                <table className="watch-stock-table">
                  <thead>
                    <tr>
                      <th scope="col">时间</th>
                      <th scope="col">股票</th>
                      <th scope="col">方向</th>
                      <th scope="col">股数</th>
                      <th scope="col">成交均价</th>
                      <th scope="col">实现盈亏</th>
                      <th scope="col">备注</th>
                      <th scope="col">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredTradeRecords.slice(0, 50).map(rec => {
                      const hasDiluted = rec.realizedPnl === 0 && typeof rec.dilutedPnl === "number" && Number.isFinite(rec.dilutedPnl) && rec.dilutedPnl !== 0;
                      const displayPnl = hasDiluted ? (rec.dilutedPnl as number) : rec.realizedPnl;
                      return (
                        <tr key={rec.id}>
                          <td>{formatShanghaiDateTime(rec.tradedAt)}</td>
                          <td><b>{rec.name}</b> <small>{rec.code}</small></td>
                          <td className={rec.side === "buy" ? "up" : "down"}>{rec.side === "buy" ? "买入/加仓" : "卖出/减仓"}</td>
                          <td>{maskSensitiveText(rec.shares.toLocaleString("zh-CN"), privacyMask)} 股</td>
                          <td>{fmt(rec.price)} 元</td>
                          <td className={displayPnl === null ? "" : displayPnl > 0 ? "up" : displayPnl < 0 ? "down" : ""}>
                            {displayPnl === null
                              ? "—"
                              : hasDiluted
                                ? `摊薄 ${maskSensitiveText(signedMoney(displayPnl), privacyMask)}`
                                : maskSensitiveText(signedMoney(displayPnl), privacyMask)}
                          </td>
                          <td title={rec.note || ""}>{rec.note || "—"}{rec.setup && <span className="setup-tag-badge">{rec.setup}</span>}</td>
                          <td>
                            <button
                              type="button"
                              className="link-btn danger"
                              aria-label={`删除流水 ${rec.name} ${rec.code}`}
                              onClick={() => {
                                const res = removeHoldingTradeRecord(rec.id);
                                if (res.ok) {
                                  setTradeRecords(res.records);
                                  emitAppToast(`已移除 ${rec.name} 的单笔成交流水`);
                                } else {
                                  emitAppToast("移除单笔流水失败，本机存储写入受限");
                                }
                              }}
                            >
                              删除
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="empty-inline">尚无实盘成交流水；在「加减仓记账」或个股分析页快捷加减仓后会自动归档。</p>
            )}
          </details>
        </>
      )}
      {cockpit.modal}
      <ConfirmDialog
        request={clearTradesConfirm}
        onResolve={(confirmed) => {
          setClearTradesConfirm(null);
          if (!confirmed) return;
          if (!clearHoldingTrades()) {
            emitAppToast("清空成交流水失败，本机存储写入受限，已保留原有记录");
            return;
          }
          setTradeRecords([]);
          emitAppToast("已清空实盘成交流水");
        }}
      />
    </div>
  );
}
