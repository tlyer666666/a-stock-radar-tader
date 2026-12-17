import { useEffect, useId, useRef, useState } from "react";
import { ChevronLeft, Download, LineChart, LoaderCircle, Search, Target } from "lucide-react";
import { ErrorState, PanelTitle } from "../../components/terminal/TerminalPrimitives";
import { shanghaiDateTag as todayTag } from "../../dateUtils";
import { inferSecid } from "../../domain/securityIdentifiers";
import { clampNumber, strategyOptions } from "../../domain/settings";
import type { StrategyDefinitionItem } from "../../shared/ipc-contract";
import { saveQuickObservationPlan } from "../../trendWorkspace";
import { userErrorText } from "../../userErrorText";
import {
  NAVIGATE_WORKSPACE_EVENT,
  navigateToBacktestWithStrategy,
  takePendingBacktestIntent
} from "../strategy-selection/selectionReportStore";
import { renderBacktestAdvancedOptions } from "./backtestAdvancedOptions";
import {
  buildSortedComparisonRows,
  buildVerifiedStrategyContext,
  renderBacktestContextDisclosure,
  renderBacktestHistoryPanel,
  renderBacktestProfileComparison,
  renderBacktestProfitOverview,
  renderBacktestStrategyBreakdown,
  renderBacktestTradeLedger,
  renderBacktestValidationDiagnostics,
  validateSingleBacktestRunFields
} from "./backtestDetailSections";
import {
  BACKTEST_RANGE_PRESETS,
  backtestRangeStartDate,
  describeBacktestOutcome,
  featuredBacktestStrategyIds,
  normalizeBacktestDraft,
  normalizeBacktestStrategyIds,
  normalizeBacktestStrategyProfile
} from "./backtestModel";
import { collectQuickBacktestStocks, normalizeVerifiedStrategyDefinitions } from "./backtestQuickTargets";
import type { BacktestDraft, BacktestHistoryRecord, BacktestStrategyProfile, BacktestViewProps } from "./backtestTypes";
import {
  buildBacktestExecutionPlan as defaultBuildBacktestExecutionPlan,
  buildBacktestProfileDiff,
  evaluateBacktestExecutionReadiness as defaultEvaluateBacktestExecutionReadiness,
  toBacktestStrategyProfile
} from "./executionGovernance";

export function BacktestView({
  draft,
  loading,
  error,
  result,
  runRecord = null,
  history,
  profileComparisons,
  onDraftChange,
  onInvalidateRun,
  onRun,
  onRunProfileComparisons,
  onApplyProfileComparison,
  onLoadHistory,
  onExportHistory,
  onExportCurrent,
  onApplyCurrent,
  onApplyHistory,
  onClearHistory,
  onBack,
  backLabel,
  entryContext,
  onTargetChange,
  currentSettings,
  executionProfile: executionProfileProp,
  profileDiff: profileDiffProp,
  evaluateBacktestExecutionReadiness = defaultEvaluateBacktestExecutionReadiness,
  buildBacktestExecutionPlan = defaultBuildBacktestExecutionPlan,
  onOpenPortfolio
}: BacktestViewProps & { runRecord?: BacktestHistoryRecord | null }) {
  const executionProfile = executionProfileProp ?? toBacktestStrategyProfile(currentSettings);
  const profileDiff = profileDiffProp ?? ((source: BacktestStrategyProfile) => buildBacktestProfileDiff(source, executionProfile));
  const resultDraft = runRecord?.draft || draft;
  const latestDraft = useRef(draft);
  latestDraft.current = draft;
  const metrics = result?.metrics && typeof result.metrics === "object" ? result.metrics : null;
  const walkForwardValidation =
    result?.walkForwardValidation && typeof result.walkForwardValidation === "object"
      ? result.walkForwardValidation
      : null;
  const strategyIds = Array.isArray(result?.strategyIds) ? result.strategyIds : [];
  const benchmark = result?.benchmarkReturns && typeof result.benchmarkReturns === "object" ? result.benchmarkReturns : null;
  const historicalSamplePath =
    result?.historicalSamplePath && typeof result.historicalSamplePath === "object"
      ? result.historicalSamplePath
      : null;
  const historicalSamplePoints = Array.isArray(historicalSamplePath?.points) ? historicalSamplePath.points : [];
  const tradeLedger = Array.isArray(result?.trades) ? result.trades : [];
  const profitSummary = result?.profitSummary && typeof result.profitSummary === "object" ? result.profitSummary : null;
  const strategyBreakdown = Array.isArray(result?.strategyBreakdown) ? result.strategyBreakdown : [];
  const backtestRange = result?.range && typeof result.range === "object" ? result.range : null;
  const contextStrategyIds = normalizeBacktestStrategyIds(
    draft.strategyContext?.strategyIds || entryContext?.strategyIds
  );
  const contextProfile = contextStrategyIds.length
    ? normalizeBacktestStrategyProfile(
        { selectedStrategies: contextStrategyIds },
        currentSettings,
        draft,
        contextStrategyIds
      )
    : executionProfile;
  const resultProfile =
    runRecord?.strategyProfile ||
    (result?.strategyProfile
      ? normalizeBacktestStrategyProfile(
          result.strategyProfile,
          currentSettings,
          draft,
          normalizeBacktestStrategyIds(result.strategyIds || executionProfile.selectedStrategies)
        )
      : contextProfile);
  const profileDiffs = result ? profileDiff(resultProfile) : [];
  const executionReadiness = evaluateBacktestExecutionReadiness(
    metrics,
    profileDiffs,
    result?.tradeExecutionReadiness || result?.executionReadiness
  );
  const executionPlan = buildBacktestExecutionPlan(metrics, executionReadiness, resultProfile);
  const isVerifiedStrategyBacktest =
    result?.strategyEngine === "verified-signal-v2" ||
    resultDraft.strategyContext?.strategyEngine === "verified-signal-v2";
  const walkForwardRejected = metrics?.walkForwardAccepted === false;
  const canApplyCurrent =
    Boolean(result) &&
    executionReadiness.level !== "block" &&
    !walkForwardRejected &&
    !isVerifiedStrategyBacktest;
  const comparisonRunning = Boolean(profileComparisons?.items.some((item) => item.loading));
  const comparisonRows = buildSortedComparisonRows(
    profileComparisons,
    profileDiff,
    evaluateBacktestExecutionReadiness
  );
  const contextSecurity = entryContext?.security?.code === draft.securityCode ? entryContext.security : null;
  const resultSecurity = result?.security?.code === draft.securityCode ? (result.security as Security) : null;
  const initialSecurity = resultSecurity || contextSecurity;
  const formatSecurityInput = (security?: Security | null, fallbackCode = "") =>
    security?.code
      ? `${security.name && security.name !== security.code ? `${security.name} · ` : ""}${security.code}`
      : fallbackCode;
  const [securityInput, setSecurityInput] = useState(() =>
    formatSecurityInput(initialSecurity, draft.securityCode)
  );
  const [selectedSecurity, setSelectedSecurity] = useState<Security | null>(initialSecurity || null);
  const [securitySuggestions, setSecuritySuggestions] = useState<Security[]>([]);
  const [securitySearching, setSecuritySearching] = useState(false);
  const [securitySuggestionOpen, setSecuritySuggestionOpen] = useState(false);
  const [activeSecurityIndex, setActiveSecurityIndex] = useState(-1);
  const [securityInputError, setSecurityInputError] = useState("");
  const [securitySearchError, setSecuritySearchError] = useState("");
  const [securitySearchCompleted, setSecuritySearchCompleted] = useState(false);
  const [securitySearchAttempt, setSecuritySearchAttempt] = useState(0);
  const [resolvingSecurity, setResolvingSecurity] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{ startDate?: string; customEntryPrice?: string }>({});
  const [customEntryPriceInput, setCustomEntryPriceInput] = useState(() =>
    draft.customEntryPrice === null ? "" : String(draft.customEntryPrice)
  );
  const securityInputRef = useRef<HTMLInputElement>(null);
  const startDateRef = useRef<HTMLInputElement>(null);
  const customEntryPriceRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const securityListId = `${inputId}-securities`;
  const securityComposing = useRef(false);
  const securityResolutionId = useRef(0);
  const securitySearchId = useRef(0);
  const securitySuggestionsDismissed = useRef(false);
  useEffect(() => () => { securityResolutionId.current += 1; }, []);
  useEffect(() => { securityResolutionId.current += 1; setResolvingSecurity(false); }, [draft]);
  useEffect(() => {
    setCustomEntryPriceInput((current) => {
      const value = current.trim() === "" ? null : Number(current);
      return Object.is(value, draft.customEntryPrice)
        ? current
        : draft.customEntryPrice === null
          ? ""
          : String(draft.customEntryPrice);
    });
  }, [draft.customEntryPrice]);
  const [verifiedStrategies, setVerifiedStrategies] = useState<StrategyDefinitionItem[]>([]);
  const [strategyDefinitionError, setStrategyDefinitionError] = useState("");
  const [tradeLedgerPage, setTradeLedgerPage] = useState(1);
  const [quickPickStocks, setQuickPickStocks] = useState<Array<{ security: Security; tag: string }>>([]);
  const [cockpitNotice, setCockpitNotice] = useState("");
  const verifiedStrategiesRef = useRef<StrategyDefinitionItem[]>([]);
  verifiedStrategiesRef.current = verifiedStrategies;
  useEffect(() => {
    setTradeLedgerPage(1);
    setCockpitNotice("");
  }, [result]);

  useEffect(() => {
    let active = true;
    void collectQuickBacktestStocks().then((collected) => {
      if (active) setQuickPickStocks(collected);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const applyPendingSingleIntent = () => {
      const pending = takePendingBacktestIntent("single");
      if (!pending?.strategyIds?.length) return;
      const defs = verifiedStrategiesRef.current;
      const nameById = new Map(defs.map((item) => [String(item.id), String(item.name)]));
      const ctx = buildVerifiedStrategyContext(pending.strategyIds, 1, nameById);
      if (ctx) onDraftChange((current) => ({ ...current, strategyContext: ctx }));
    };
    applyPendingSingleIntent();
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
    const onNavigate = (event: Event) => {
      const detail = (event as CustomEvent<{ view?: string; backtestMode?: string }>).detail;
      if (detail?.view === "backtest" && (!detail.backtestMode || detail.backtestMode === "single")) {
        applyPendingSingleIntent();
      }
    };
    window.addEventListener(NAVIGATE_WORKSPACE_EVENT, onNavigate);
    return () => {
      if (typeof window.removeEventListener === "function") {
        window.removeEventListener(NAVIGATE_WORKSPACE_EVENT, onNavigate);
      }
    };
  }, [verifiedStrategies.length]);

  useEffect(() => {
    let active = true;
    window.stockApi
      .getStrategyDefinitions()
      .then((value) => {
        if (!active) return;
        const definitions = normalizeVerifiedStrategyDefinitions(value);
        setVerifiedStrategies(definitions);
        setStrategyDefinitionError(definitions.length ? "" : "未取得可回放策略定义");
        if (!latestDraft.current.strategyContext && definitions[0]) {
          // 默认勾选全部精选策略、任一命中即买入：单勾一套在单只股票上经常没有样本。
          const ids = featuredBacktestStrategyIds(definitions);
          const nameById = new Map(definitions.map((item) => [String(item.id), String(item.name)]));
          const context = buildVerifiedStrategyContext(ids, 1, nameById);
          if (context) onDraftChange((current) => (current.strategyContext ? current : { ...current, strategyContext: context }));
        }
      })
      .catch((reason) => {
        if (active) setStrategyDefinitionError(userErrorText(reason, "策略定义加载失败"));
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    securityResolutionId.current += 1;
    setResolvingSecurity(false);
    const nextSecurity = resultSecurity || contextSecurity;
    setSelectedSecurity(nextSecurity || null);
    setSecurityInput(formatSecurityInput(nextSecurity, draft.securityCode));
    setSecuritySuggestions([]);
    setSecuritySuggestionOpen(false);
    setActiveSecurityIndex(-1);
    setSecurityInputError("");
    setSecuritySearchError("");
    setSecuritySearchCompleted(false);
  }, [
    draft.securityCode,
    contextSecurity?.code,
    contextSecurity?.name,
    resultSecurity?.code,
    resultSecurity?.name
  ]);

  useEffect(() => {
    const request = ++securitySearchId.current;
    const keyword = securityInput.trim();
    const selectedText = formatSecurityInput(selectedSecurity, selectedSecurity?.code || "");
    if (keyword.length < 2 || (selectedSecurity && keyword === selectedText)) {
      setSecuritySuggestions([]);
      setSecuritySearching(false);
      setSecuritySearchCompleted(false);
      return;
    }
    let active = true;
    setSecuritySearching(true);
    setSecuritySearchError("");
    setSecuritySearchCompleted(false);
    const timer = window.setTimeout(async () => {
      try {
        const rows = await window.stockApi.search(keyword);
        if (!active || request !== securitySearchId.current) return;
        if (!Array.isArray(rows)) throw new Error("搜索响应无效");
        const suggestions = rows
          .filter((item) => /^\d{6}$/.test(String(item?.code || "")))
          .filter((item) => !item.assetType || item.assetType === "stock")
          .slice(0, 8);
        setSecuritySuggestions(suggestions);
        setActiveSecurityIndex(suggestions.length ? 0 : -1);
        setSecuritySearchCompleted(true);
        setSecuritySuggestionOpen(!securitySuggestionsDismissed.current);
      } catch {
        if (active && request === securitySearchId.current) {
          setSecuritySuggestions([]);
          setActiveSecurityIndex(-1);
          setSecuritySearchError("股票搜索失败，请检查网络后重试");
        }
      } finally {
        if (active && request === securitySearchId.current) setSecuritySearching(false);
      }
    }, 220);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [securityInput, selectedSecurity?.code, selectedSecurity?.name, securitySearchAttempt]);

  const chooseSecurity = (security: Security, sourceLabel = "回测验证搜索") => {
    securityResolutionId.current += 1;
    securitySearchId.current += 1;
    setResolvingSecurity(false);
    setSecuritySearching(false);
    const normalized: Security = {
      ...security,
      code: String(security.code || ""),
      name: String(security.name || security.code || ""),
      secid: String(security.secid || "")
    };
    setSelectedSecurity(normalized);
    setSecurityInput(formatSecurityInput(normalized, normalized.code));
    setSecuritySuggestions([]);
    setSecuritySuggestionOpen(false);
    setActiveSecurityIndex(-1);
    setSecurityInputError("");
    setSecuritySearchError("");
    setSecuritySearchCompleted(false);
    onDraftChange((current) => ({
      ...current,
      securityCode: normalized.code,
      security: normalized
    }));
    onTargetChange(normalized, sourceLabel);
    return normalized;
  };

  const resolveSecurityInput = async (intent: number) => {
    const keyword = securityInput.trim();
    if (!keyword) {
      setSecurityInputError("请输入股票名称或6位代码");
      return null;
    }
    const selectedText = formatSecurityInput(selectedSecurity, selectedSecurity?.code || "");
    if (selectedSecurity && keyword === selectedText) return selectedSecurity;
    const embeddedCode = keyword.match(/(?:^|\D)(\d{6})(?:\D|$)/)?.[1] || "";
    let candidates = securitySuggestions;
    try {
      if (!candidates.length || embeddedCode) {
        const rows = await window.stockApi.search(embeddedCode || keyword);
        if (!Array.isArray(rows)) throw new Error("搜索响应无效");
        candidates = rows
          .filter((item) => /^\d{6}$/.test(String(item?.code || "")))
          .filter((item) => !item.assetType || item.assetType === "stock");
      }
    } catch {
      if (intent === securityResolutionId.current) {
        setSecuritySuggestions([]);
        setActiveSecurityIndex(-1);
        setSecurityInputError("");
        setSecuritySearchCompleted(false);
        setSecuritySearchError("股票搜索失败，请检查网络后重试");
      }
      return null;
    }
    if (intent !== securityResolutionId.current) return null;
    const exact =
      candidates.find((item) => item.code === embeddedCode) ||
      candidates.find((item) => item.name === keyword) ||
      (candidates.length === 1 ? candidates[0] : null);
    if (exact) return exact;
    setSecuritySuggestions(candidates.slice(0, 8));
    setActiveSecurityIndex(candidates.length ? 0 : -1);
    setSecuritySearchCompleted(true);
    setSecuritySearchError("");
    setSecuritySuggestionOpen(true);
    setSecurityInputError(
      candidates.length ? "找到多只股票，请从候选列表选择" : "未找到对应A股，请检查名称或代码"
    );
    return null;
  };

  const runWithResolvedSecurity = async (runner: (next: BacktestDraft) => void) => {
    if (resolvingSecurity || loading || comparisonRunning) return;
    const errors = validateSingleBacktestRunFields(
      draft.startDate,
      draft.customEntryPrice,
      customEntryPriceInput,
      todayTag()
    );
    setFieldErrors(errors);
    if (errors.startDate || errors.customEntryPrice) {
      (errors.startDate ? startDateRef : customEntryPriceRef).current?.focus();
      return;
    }
    const intent = ++securityResolutionId.current;
    securitySearchId.current += 1;
    setSecuritySearching(false);
    setResolvingSecurity(true);
    try {
      const security = await resolveSecurityInput(intent);
      if (intent !== securityResolutionId.current) return;
      if (!security) {
        securityInputRef.current?.focus();
        return;
      }
      let strategyContext = draft.strategyContext;
      if (!strategyContext) {
        const definition = verifiedStrategies[0];
        if (!definition) {
          setSecurityInputError(strategyDefinitionError || "请先选择一套策略");
          return;
        }
        strategyContext = {
          source: "single_strategy",
          strategyEngine: "verified-signal-v2",
          strategyId: String(definition.id),
          strategyName: String(definition.name),
          strategyVersion: "robust-v2",
          strategyIds: [String(definition.id)],
          minimumVotes: 1
        };
      }
      chooseSecurity(security);
      const next = {
        ...draft,
        securityCode: security.code,
        security,
        strategyContext
      };
      onDraftChange(() => next);
      runner(next);
    } finally {
      if (intent === securityResolutionId.current) setResolvingSecurity(false);
    }
  };

  const effectiveStrategyIds = normalizeBacktestStrategyIds(
    runRecord?.strategyIds.length
      ? runRecord.strategyIds
      : strategyIds.length
        ? strategyIds
        : contextStrategyIds.length
          ? contextStrategyIds
          : executionProfile.selectedStrategies
  );
  const strategyNameById = new Map(strategyOptions.map((item) => [item.id, item.name]));
  const verifiedStrategyNameById = new Map(
    verifiedStrategies.map((item) => [String(item.id), String(item.name)])
  );
  const selectedVerifiedStrategyIds = normalizeBacktestStrategyIds(draft.strategyContext?.strategyIds);
  const updateVerifiedStrategySelection = (
    nextStrategyIds: string[],
    requestedMinimumVotes?: number
  ) => {
    const allowedIds = new Set(verifiedStrategies.map((item) => String(item.id)));
    const nextIds = normalizeBacktestStrategyIds(nextStrategyIds).filter((id) => allowedIds.has(id));
    if (!nextIds.length) return;
    const context = buildVerifiedStrategyContext(
      nextIds,
      clampNumber(requestedMinimumVotes ?? draft.strategyContext?.minimumVotes, 1, nextIds.length, 1),
      verifiedStrategyNameById
    );
    if (context) onDraftChange((current) => ({ ...current, strategyContext: context }));
  };
  const featuredStrategyIds = featuredBacktestStrategyIds(verifiedStrategies);
  const featuredSelected =
    featuredStrategyIds.length > 0 &&
    featuredStrategyIds.length === selectedVerifiedStrategyIds.length &&
    featuredStrategyIds.every((id) => selectedVerifiedStrategyIds.includes(id));
  const toggleVerifiedStrategy = (strategyId: string) => {
    const selected = new Set(selectedVerifiedStrategyIds);
    if (selected.has(strategyId)) {
      if (selected.size === 1) return;
      selected.delete(strategyId);
    } else {
      selected.add(strategyId);
    }
    updateVerifiedStrategySelection([...selected]);
  };
  const setMinimumStrategyVotes = (value: number) => {
    updateVerifiedStrategySelection(selectedVerifiedStrategyIds, value);
  };
  const verifiedComponentNames: string[] = Array.isArray(result?.strategyContext?.componentNames)
    ? result.strategyContext.componentNames.map(String).filter(Boolean)
    : [];
  const effectiveStrategyNames = isVerifiedStrategyBacktest
    ? verifiedComponentNames.length
      ? verifiedComponentNames
      : effectiveStrategyIds.length === 1 && resultDraft.strategyContext?.strategyName
        ? [resultDraft.strategyContext.strategyName]
        : effectiveStrategyIds.map((id) => verifiedStrategyNameById.get(id) || id)
    : effectiveStrategyIds.map((id) => strategyNameById.get(id) || id);
  const displayedSecurity = selectedSecurity || resultSecurity || contextSecurity;
  const resultSetupChanged =
    Boolean(result && runRecord) &&
    (JSON.stringify(normalizeBacktestDraft(draft)) !== JSON.stringify(normalizeBacktestDraft(runRecord!.draft)) ||
      securityInput.trim() !== formatSecurityInput(selectedSecurity, draft.securityCode));

  const outcome = describeBacktestOutcome(profitSummary, {
    from: backtestRange?.signalFrom || resultDraft.startDate,
    to: backtestRange?.signalTo
  });
  const resultStrategyIds = normalizeBacktestStrategyIds(resultDraft.strategyContext?.strategyIds);
  const resultUsesFeatured =
    featuredStrategyIds.length > 0 && featuredStrategyIds.every((id) => resultStrategyIds.includes(id));
  const widerStartDate = backtestRangeStartDate(5);
  /** 没有样本时的一键补救：沿用上次运行的股票和参数，只改策略范围或起始日期后立刻重跑。 */
  const rerunWith = (patch: (current: BacktestDraft) => BacktestDraft) => {
    if (loading || comparisonRunning || resolvingSecurity) return;
    const next = patch(normalizeBacktestDraft(runRecord?.draft || draft));
    if (!/^\d{6}$/.test(next.securityCode)) return;
    onDraftChange(() => next);
    onRun(next);
  };

  const setNumber = (key: keyof BacktestDraft, value: number) => {
    if (!Number.isFinite(value)) return;
    onDraftChange((current) => ({ ...current, [key]: value }));
  };
  const canExport = Boolean(result);

  return (
    <>
      <div className="hub-toolbar">
        <p>挑一只股票和起始日期，看各个策略在它身上历史买卖的真实盈亏。</p>
        <div className="hub-toolbar-actions">
          <button className="secondary-btn" onClick={onBack}>
            <ChevronLeft size={17} />
            {backLabel}
          </button>
          <button
            className="primary-btn"
            disabled={loading || comparisonRunning || resolvingSecurity}
            onClick={() => runWithResolvedSecurity(onRun)}
          >
            {loading || resolvingSecurity ? <LoaderCircle className="spin" size={17} /> : <LineChart size={17} />}
            {resolvingSecurity ? "确认股票" : "从所选日期开始回测"}
          </button>
          {loading && <button className="secondary-btn" onClick={onInvalidateRun}>取消回测</button>}
          <button className="secondary-btn" disabled={!canExport} onClick={() => onExportCurrent("csv")}>
            <Download size={17} />
            导出CSV
          </button>
          <button className="secondary-btn" disabled={!canExport} onClick={() => onExportCurrent("json")}>
            <Download size={17} />
            导出JSON
          </button>
          <button
            className="secondary-btn"
            disabled={!canApplyCurrent}
            title={
              isVerifiedStrategyBacktest
                ? "策略信号规则与设置页执行因子属于不同口径，不会写入全局执行设置"
                : walkForwardRejected
                  ? "滚动样本外验证未通过，不能应用到执行设置"
                  : executionReadiness.level === "block"
                    ? executionReadiness.recommendation
                    : executionReadiness.level === "wait"
                      ? "建议先执行纸面验证后再应用"
                      : "应用当前回测的参数快照到执行设置"
            }
            onClick={() => onApplyCurrent()}
          >
            <Target size={17} />
            {isVerifiedStrategyBacktest
              ? "策略规则仅本次使用"
              : executionReadiness.level === "wait"
                ? "应用到执行（需确认）"
                : "应用到执行策略"}
          </button>
        </div>
      </div>

      {renderBacktestContextDisclosure({
        sourceLabel: entryContext?.sourceLabel || "回测验证手工选择",
        securityName: runRecord?.securityName || displayedSecurity?.name || "待选择股票",
        securityCode: runRecord?.securityCode || displayedSecurity?.code || "支持股票名称 / 6位代码",
        isVerifiedStrategyBacktest,
        strategyTitle: result?.strategyContext?.strategyName || resultDraft.strategyContext?.strategyName || "已验证策略",
        effectiveStrategyIdsCount: effectiveStrategyIds.length,
        minimumVotes: Number(result?.minimumVotes || resultDraft.strategyContext?.minimumVotes || 1),
        resultProfile,
        startDate: resultDraft.startDate,
        effectiveStrategyNames
      })}

      <div className="backtest-layout">
        <section className="panel backtest-setup-panel">
          <PanelTitle title="回测条件" subtitle="多选策略后设置共振门槛，再选择股票、日期和买入方式" icon={LineChart} />
          <div className="backtest-form-grid" data-single-stock-backtest>
            <div className="field backtest-primary-field backtest-strategy-picker" data-backtest-strategy-picker>
              <div className="backtest-strategy-picker-head">
                <span>1. 回测策略 <b>已选 {selectedVerifiedStrategyIds.length} 套</b></span>
                <div>
                  <button
                    type="button"
                    data-backtest-featured-strategies
                    title="全A实测留强的精选策略，任一命中即买入"
                    onClick={() => updateVerifiedStrategySelection(featuredStrategyIds, 1)}
                    disabled={!featuredStrategyIds.length || featuredSelected}
                  >精选 {featuredStrategyIds.length} 套</button>
                  <button
                    type="button"
                    onClick={() =>
                      updateVerifiedStrategySelection(
                        verifiedStrategies.map((item) => String(item.id)),
                        draft.strategyContext?.minimumVotes || 1
                      )
                    }
                    disabled={!verifiedStrategies.length || selectedVerifiedStrategyIds.length === verifiedStrategies.length}
                  >全选</button>
                  <button
                    type="button"
                    onClick={() =>
                      updateVerifiedStrategySelection(
                        [selectedVerifiedStrategyIds[0] || String(verifiedStrategies[0]?.id || "")],
                        1
                      )
                    }
                    disabled={selectedVerifiedStrategyIds.length <= 1}
                  >仅保留一套</button>
                </div>
              </div>
              <div className="backtest-strategy-options">
                {verifiedStrategies.map((item) => {
                  const strategyId = String(item.id);
                  const checked = selectedVerifiedStrategyIds.includes(strategyId);
                  return (
                    <label key={strategyId} className={checked ? "selected" : ""}>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={checked && selectedVerifiedStrategyIds.length === 1}
                        data-strategy-id={strategyId}
                        onChange={() => toggleVerifiedStrategy(strategyId)}
                      />
                      <span><b>{String(item.name)}</b><small>{String(item.detail || "同策略中心冻结规则")}</small></span>
                    </label>
                  );
                })}
              </div>
              <div className="backtest-vote-control">
                <span>同一交易日最少命中</span>
                <input
                  type="number"
                  min="1"
                  max={Math.max(1, selectedVerifiedStrategyIds.length)}
                  value={draft.strategyContext?.minimumVotes || 1}
                  data-backtest-minimum-votes
                  onChange={(event) => setMinimumStrategyVotes(Number(event.target.value))}
                />
                <b>/ {selectedVerifiedStrategyIds.length || 1} 套</b>
                <small>设为1表示任一已选策略命中即可买入；提高票数表示只测同日共振。</small>
              </div>
              {strategyDefinitionError && <small className="field-error">{strategyDefinitionError}</small>}
            </div>

            <label className="field backtest-security-field">
              <span>2. 回测股票 <b>{displayedSecurity?.code || draft.securityCode || "未选择"}</b></span>
              <div className={`backtest-security-search ${securityInputError || securitySearchError ? "invalid" : ""}`}>
                <Search size={16} />
                <input
                  ref={securityInputRef}
                  type="text"
                  maxLength={40}
                  autoComplete="off"
                  role="combobox"
                  aria-label="回测股票"
                  aria-autocomplete="list"
                  aria-expanded={securitySuggestionOpen && securitySuggestions.length > 0}
                  aria-controls={securityListId}
                  aria-activedescendant={
                    securitySuggestionOpen && activeSecurityIndex >= 0 && securitySuggestions[activeSecurityIndex]
                      ? `${securityListId}-${activeSecurityIndex}`
                      : undefined
                  }
                  aria-invalid={Boolean(securityInputError || securitySearchError)}
                  aria-describedby={`${inputId}-security-help`}
                  value={securityInput}
                  onCompositionStart={() => { securityComposing.current = true; }}
                  onCompositionEnd={() => { securityComposing.current = false; }}
                  onFocus={() => {
                    securitySuggestionsDismissed.current = false;
                    setSecuritySuggestionOpen(Boolean(securitySuggestions.length));
                  }}
                  onChange={(event) => {
                    securityResolutionId.current += 1;
                    securitySearchId.current += 1;
                    securitySuggestionsDismissed.current = false;
                    setResolvingSecurity(false);
                    onInvalidateRun();
                    setSecurityInput(event.target.value);
                    setSelectedSecurity(null);
                    setSecuritySuggestions([]);
                    setActiveSecurityIndex(-1);
                    setSecurityInputError("");
                    setSecuritySearchError("");
                    setSecuritySearchCompleted(false);
                    setSecuritySuggestionOpen(true);
                  }}
                  onKeyDown={(event) => {
                    if (securityComposing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (event.key === "Escape") {
                      event.preventDefault();
                      securitySuggestionsDismissed.current = true;
                      setSecuritySuggestionOpen(false);
                      setActiveSecurityIndex(-1);
                      return;
                    }
                    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && securitySuggestions.length) {
                      event.preventDefault();
                      securitySuggestionsDismissed.current = false;
                      setSecuritySuggestionOpen(true);
                      const direction = event.key === "ArrowDown" ? 1 : -1;
                      setActiveSecurityIndex((current) =>
                        current < 0
                          ? direction > 0
                            ? 0
                            : securitySuggestions.length - 1
                          : (current + direction + securitySuggestions.length) % securitySuggestions.length
                      );
                      return;
                    }
                    if (event.key === "Enter") {
                      event.preventDefault();
                      if (securitySuggestionOpen && securitySuggestions.length) {
                        const active = securitySuggestions[Math.max(0, activeSecurityIndex)];
                        if (active) chooseSecurity(active);
                        return;
                      }
                      void runWithResolvedSecurity(onRun);
                    }
                  }}
                  placeholder="输入股票名称或6位代码，例如 贵州茅台 / 600519"
                />
                {securitySearching && <LoaderCircle className="spin" size={15} />}
                {securitySuggestionOpen && securitySuggestions.length > 0 && (
                  <div className="backtest-security-suggestions" id={securityListId} role="listbox" aria-label="股票候选">
                    {securitySuggestions.map((item, index) => (
                      <button
                        type="button"
                        key={`${item.code}-${item.secid}`}
                        id={`${securityListId}-${index}`}
                        role="option"
                        aria-selected={activeSecurityIndex === index}
                        tabIndex={-1}
                        onMouseDown={(event) => event.preventDefault()}
                        onMouseEnter={() => setActiveSecurityIndex(index)}
                        onClick={() => chooseSecurity(item)}
                      >
                        <span><b>{item.name}</b><small>{item.code}</small></span>
                        <em>{item.marketName || item.thscode?.split(".")[1] || "A股"}</em>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <small id={`${inputId}-security-help`} className={securityInputError || securitySearchError ? "field-error" : ""} aria-live="polite">
                {securitySearchError ||
                  securityInputError ||
                  (securitySearching
                    ? "正在搜索股票…"
                    : securitySuggestionOpen && securitySearchCompleted && !securitySuggestions.length
                      ? "未找到对应A股，请检查名称或代码"
                      : entryContext?.security?.code === draft.securityCode
                        ? `已沿用${entryContext.sourceLabel}选择的股票，可直接运行`
                        : "支持中文名称、简称或6位代码；名称有重名时请从候选中选择")}
              </small>
              {securitySearchError && (
                <button
                  type="button"
                  className="secondary-btn"
                  disabled={securitySearching || resolvingSecurity}
                  onClick={() => {
                    securityResolutionId.current += 1;
                    securitySuggestionsDismissed.current = false;
                    setSecurityInputError("");
                    setSecuritySearchError("");
                    setSecuritySuggestionOpen(true);
                    setSecuritySearchAttempt((current) => current + 1);
                    securityInputRef.current?.focus();
                  }}
                >重试搜索</button>
              )}
              {quickPickStocks.length > 0 && (
                <div className="backtest-quick-stocks" role="group" aria-label="快捷选入持仓或计划标的">
                  <span>快捷带入：</span>
                  {quickPickStocks.map(({ security: sec, tag }) => (
                    <button
                      key={sec.code}
                      type="button"
                      className={`table-action${displayedSecurity?.code === sec.code ? " active" : ""}`}
                      onClick={() => chooseSecurity(sec, `${tag}快捷带入`)}
                      title={`一键选入${tag}标的 ${sec.name}（${sec.code}）`}
                    >
                      {sec.name} <small>{tag}</small>
                    </button>
                  ))}
                </div>
              )}
            </label>

            <label className="field backtest-primary-field">
              <span>3. 开始日期 <b>{draft.startDate}</b></span>
              <input
                ref={startDateRef}
                type="date"
                min="2010-01-01"
                max={todayTag()}
                value={draft.startDate}
                data-backtest-start-date
                aria-invalid={Boolean(fieldErrors.startDate)}
                aria-describedby={`${inputId}-date-help`}
                onChange={(event) => {
                  setFieldErrors((current) => ({ ...current, startDate: "" }));
                  onDraftChange((current) => ({ ...current, startDate: event.target.value }));
                }}
              />
              <div className="backtest-range-presets" role="group" aria-label="快速选择回测区间">
                {BACKTEST_RANGE_PRESETS.map((preset) => {
                  const value = backtestRangeStartDate(preset.years);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      data-backtest-range={preset.id}
                      aria-pressed={draft.startDate === value}
                      onClick={(event) => {
                        event.preventDefault();
                        setFieldErrors((current) => ({ ...current, startDate: "" }));
                        onDraftChange((current) => ({ ...current, startDate: value }));
                      }}
                    >{preset.label}</button>
                  );
                })}
              </div>
              <small id={`${inputId}-date-help`} className={fieldErrors.startDate ? "field-error" : ""} aria-live="polite">
                {fieldErrors.startDate || "只统计该日期及之后产生的策略信号；单只股票信号少，建议至少看近3年"}
              </small>
            </label>

            <label className="field backtest-primary-field">
              <span>4. 自定义买入价 <b>{fieldErrors.customEntryPrice ? "请修正买入价" : customEntryPriceInput.trim() ? `${customEntryPriceInput} 元` : "按次日开盘"}</b></span>
              <input
                ref={customEntryPriceRef}
                type="text"
                maxLength={40}
                inputMode="decimal"
                value={customEntryPriceInput}
                data-backtest-custom-entry-price
                aria-invalid={Boolean(fieldErrors.customEntryPrice)}
                aria-describedby={`${inputId}-price-help`}
                placeholder="留空则按历史次日开盘价"
                onChange={(event) => {
                  setCustomEntryPriceInput(event.target.value);
                  setFieldErrors((current) => ({ ...current, customEntryPrice: "" }));
                  onDraftChange((current) => ({
                    ...current,
                    customEntryPrice: event.target.value.trim() === "" ? null : Number(event.target.value)
                  }));
                }}
              />
              <small id={`${inputId}-price-help`} className={fieldErrors.customEntryPrice ? "field-error" : ""} aria-live="polite">
                {fieldErrors.customEntryPrice || "填写后按限价成交：下一交易日价格区间触达才买入，未触达不计收益"}
              </small>
            </label>

            {renderBacktestAdvancedOptions({
              draft,
              setNumber,
              onBenchmarkChange: (nextBenchmark) =>
                onDraftChange((current) => ({ ...current, benchmark: nextBenchmark }))
            })}
          </div>
        </section>

        <section className="panel backtest-result-panel">
          <PanelTitle
            title="回测结果"
            subtitle={result
              ? `标的 ${result.security?.name || runRecord?.securityName || resultDraft.securityCode || "--"}`
              : "运行后展示样本与收益判断"}
            icon={LineChart}
            badge={!result ? "等待运行" : outcome.tone === "empty" ? "没有成交样本" : result.metrics?.accepted ? "预检通过" : "预检未通过"}
          />
          {error && <ErrorState message={error} />}
          {resultSetupChanged && <div className="warning-banner" role="status">回测条件已更改，当前显示和导出的仍是上次完成的运行快照；应用参数也使用该快照。请重新运行以计算新条件。</div>}
          {!result && !error && (
            <div className="backtest-empty-result" data-backtest-empty-result>
              <div className="backtest-empty-result-title">
                <LineChart size={22} />
                <div>
                  <b>等待生成单股回测结果</b>
                  <small>按左侧条件运行后，这里会先展示收益，再展示逐笔交易和策略拆分。</small>
                </div>
              </div>
              <ol>
                <li><span>策略</span><b>已选 {selectedVerifiedStrategyIds.length} 套 · 至少命中 {draft.strategyContext?.minimumVotes || 1} 套</b></li>
                <li><span>标的</span><b>{displayedSecurity?.name || securityInput || "请选择一只股票"}</b></li>
                <li><span>买入</span><b>{draft.customEntryPrice ? `${draft.customEntryPrice} 元触达成交` : "信号次日开盘成交"}</b></li>
              </ol>
            </div>
          )}
          {result && metrics && (
            <>
              <div className={`backtest-verdict tone-${outcome.tone}`} data-backtest-verdict role="status">
                <b>{outcome.headline}</b>
                {outcome.caution && <small>{outcome.caution}</small>}
                {outcome.tone === "empty" && (
                  <div className="backtest-verdict-actions">
                    {!resultUsesFeatured && featuredStrategyIds.length > 1 && (
                      <button
                        type="button"
                        className="secondary-btn"
                        data-backtest-retry-featured
                        disabled={loading || comparisonRunning}
                        onClick={() =>
                          rerunWith((current) => {
                            const context = buildVerifiedStrategyContext(featuredStrategyIds, 1, verifiedStrategyNameById);
                            return context ? { ...current, strategyContext: context } : current;
                          })
                        }
                      >换成精选 {featuredStrategyIds.length} 套策略重跑</button>
                    )}
                    {resultDraft.startDate > widerStartDate && (
                      <button
                        type="button"
                        className="secondary-btn"
                        data-backtest-retry-wider
                        disabled={loading || comparisonRunning}
                        onClick={() => rerunWith((current) => ({ ...current, startDate: widerStartDate }))}
                      >把区间拉长到近5年重跑</button>
                    )}
                    <button type="button" className="secondary-btn" onClick={onOpenPortfolio}>改用多股组合回测</button>
                  </div>
                )}
                {outcome.tone !== "empty" && /^\d{6}$/.test(resultDraft.securityCode) && (
                  <div className="backtest-verdict-actions">
                    <button
                      type="button"
                      className="secondary-btn"
                      onClick={() => {
                        if (typeof window === "undefined" || !window.localStorage) return;
                        const targetName = String(
                          result?.security?.name || runRecord?.securityName || displayedSecurity?.name || resultDraft.securityCode
                        );
                        const res = saveQuickObservationPlan(window.localStorage, {
                          code: resultDraft.securityCode,
                          name: targetName,
                          secid: displayedSecurity?.secid || inferSecid(resultDraft.securityCode),
                          reason: `回测复核：${outcome.headline.slice(0, 60)}`,
                          source: "单股回测"
                        });
                        setCockpitNotice(
                          res.ok
                            ? res.created
                              ? `已将 ${targetName} 加入今日驾驶舱`
                              : `${targetName} 已在今日驾驶舱`
                            : res.error
                        );
                      }}
                    >
                      +加入今日驾驶舱
                    </button>
                    <button
                      type="button"
                      className="secondary-btn"
                      onClick={() => {
                        if (resultStrategyIds.length) {
                          navigateToBacktestWithStrategy({
                            backtestMode: "portfolio",
                            strategyIds: resultStrategyIds,
                            ...(displayedSecurity ? { securities: [displayedSecurity] } : {})
                          });
                        }
                        onOpenPortfolio();
                      }}
                    >
                      带策略转组合回测
                    </button>
                    {cockpitNotice && <small className="backtest-cockpit-notice" role="status">{cockpitNotice}</small>}
                  </div>
                )}
              </div>

              {renderBacktestProfitOverview({
                outcome,
                backtestRange,
                resultDraft,
                result,
                profitSummary
              })}

              {renderBacktestStrategyBreakdown({
                strategyBreakdown,
                loading,
                comparisonRunning,
                onRerunSingleStrategy: (itemId) =>
                  rerunWith((current) => {
                    const context = buildVerifiedStrategyContext([itemId], 1, verifiedStrategyNameById);
                    return context ? { ...current, strategyContext: context } : current;
                  })
              })}

              {renderBacktestTradeLedger({
                entryPriceMode: result.entryPriceMode,
                tradeLedger,
                tradeLedgerPage,
                onPageChange: setTradeLedgerPage,
                verifiedStrategyNameById
              })}

              {renderBacktestValidationDiagnostics({
                metrics,
                walkForwardValidation,
                executionReadiness,
                executionPlan,
                benchmark,
                historicalSamplePath,
                historicalSamplePoints,
                strategyIds,
                isVerifiedStrategyBacktest,
                profileDiffs
              })}
            </>
          )}

          {renderBacktestProfileComparison({
            profileComparisons,
            comparisonRows,
            comparisonRunning,
            loading,
            resolvingSecurity,
            isVerifiedStrategyBacktest,
            onInvalidateRun,
            onStartComparisons: () => runWithResolvedSecurity(onRunProfileComparisons),
            onApplyProfileComparison
          })}
        </section>

        {renderBacktestHistoryPanel({
          history,
          emptySampleBadge: "没有成交样本",
          detailSummaryLabel: "验证与风控明细",
          profileDiff,
          evaluateBacktestExecutionReadiness,
          onLoadHistory,
          onExportHistory,
          onApplyHistory,
          onClearHistory
        })}
      </div>
    </>
  );
}
