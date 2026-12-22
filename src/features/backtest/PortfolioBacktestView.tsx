import "../../styles/theme/portfolio-audit.css";
import {
  ArrowLeft,
  CheckCircle2,
  CircleAlert,
  Database,
  Layers3,
  LoaderCircle,
  Play,
  Search,
  Target,
  Trash2,
  Users,
  WalletCards,
  X
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatShanghaiDateTime } from "../../dateUtils";
import { saveSafeLocalJson } from "../../safeStorage";
import { createServiceJobScope } from "../../serviceJobClient";
import { userErrorText } from "../../userErrorText";
import { NAVIGATE_WORKSPACE_EVENT, takePendingBacktestIntent } from "../strategy-selection/selectionReportStore";
import { collectBacktestTargetItems, type BacktestImportKind } from "./backtestQuickTargets";
import { EquityCurve } from "./PortfolioEquityCurve";
import {
  ACCOUNT_FIELDS,
  activePortfolioStrategyIds,
  BASKET_STORAGE_KEY,
  buildPortfolioRunStrategyContext,
  clamp,
  extractStrategyUniverseFromReport,
  featuredPortfolioStrategyIds,
  formatMoney,
  groupSignalTimeline,
  HALF_YEAR_LOOKBACK_BARS,
  loadStoredBasket,
  loadStoredSetup,
  MAX_BASKET_SIZE,
  mergeEffectiveStrategyDefinitions,
  normalizeContributions,
  normalizeDefinitions,
  normalizeEquityCurve,
  normalizeSignalTimeline,
  normalizeTrades,
  numberOrNull,
  SETUP_STORAGE_KEY,
  setupSignature,
  strategyIdsFrom,
  uniqueSecurities,
  usableBasket,
  validateAccountField,
  type AccountDraft,
  type AccountField,
  type AccountValues,
  type BasketSource,
  type PortfolioBacktestResult,
  type PortfolioBacktestViewProps,
  type RunSetup,
  type StrategyDefinition,
  type StrategyUniverseMeta
} from "./portfolioBacktestModel";
import { PortfolioWorkspaceResultPane, renderPortfolioMethodDisclosure } from "./PortfolioResultsSection";

export { EquityCurve, groupSignalTimeline, normalizeSignalTimeline, validateAccountField };

export default function PortfolioBacktestView({
  active = true,
  initialStrategyContext,
  initialSecurities = [],
  onBack,
  backLabel = "返回",
  onOpenSecurity,
  onResult
}: PortfolioBacktestViewProps) {
  const storedSetup = useMemo(loadStoredSetup, []);
  const storedBasket = useMemo(loadStoredBasket, []);
  const contextStrategyIds = strategyIdsFrom(initialStrategyContext?.strategyIds);
  const [basket, setBasket] = useState<Security[]>(() =>
    initialStrategyContext?.universeSource === "strategy_current_matches" && initialSecurities.length
      ? uniqueSecurities(initialSecurities)
      : uniqueSecurities([...initialSecurities, ...storedBasket])
  );
  const [basketSource, setBasketSource] = useState<BasketSource>(() =>
    initialStrategyContext?.universeSource === "strategy_current_matches" && initialSecurities.length
      ? "strategy_current_matches"
      : "manual"
  );
  const [strategyUniverseLoading, setStrategyUniverseLoading] = useState(false);
  const [strategyUniverseError, setStrategyUniverseError] = useState("");
  const [strategyUniverseMeta, setStrategyUniverseMeta] = useState<StrategyUniverseMeta | null>(null);
  const [definitions, setDefinitions] = useState<StrategyDefinition[]>([]);
  const [definitionLoading, setDefinitionLoading] = useState(true);
  const [definitionError, setDefinitionError] = useState("");
  const [selectedStrategyIds, setSelectedStrategyIds] = useState<string[]>(() =>
    contextStrategyIds.length ? contextStrategyIds : strategyIdsFrom(storedSetup.strategyIds)
  );
  const [minimumVotes, setMinimumVotes] = useState(() =>
    Math.round(clamp(initialStrategyContext?.minimumVotes ?? storedSetup.minimumVotes, 1, 30, 1))
  );
  const [accountDraft, setAccountDraft] = useState<AccountDraft>(() => ({
    startingCapital: String(Math.round(clamp(storedSetup.startingCapital, 10_000, 100_000_000, 500_000))),
    maxPositions: String(Math.round(clamp(storedSetup.maxPositions, 1, 20, 5))),
    commissionBps: String(clamp(storedSetup.commissionBps, 0, 60, 7)),
    slippageBps: String(clamp(storedSetup.slippageBps, 0, 60, 2))
  }));
  const [accountErrors, setAccountErrors] = useState<Partial<Record<AccountField, string>>>({});
  const accountPanelRef = useRef<HTMLDetailsElement>(null);
  const accountValues: AccountValues = {
    startingCapital: Number(accountDraft.startingCapital),
    maxPositions: Number(accountDraft.maxPositions),
    commissionBps: Number(accountDraft.commissionBps),
    slippageBps: Number(accountDraft.slippageBps)
  };
  const { startingCapital, maxPositions, commissionBps, slippageBps } = accountValues;
  const lookbackBars = HALF_YEAR_LOOKBACK_BARS;
  const [searchText, setSearchText] = useState("");
  const [searching, setSearching] = useState(false);
  const [rawSuggestions, setRawSuggestions] = useState<Security[]>([]);
  const [suggestionQuery, setSuggestionQuery] = useState("");
  const basketCodeSet = useMemo(() => new Set(basket.map((item) => item.code)), [basket]);
  const suggestions = useMemo(
    () => rawSuggestions.filter((item) => !basketCodeSet.has(item.code)).slice(0, 8),
    [rawSuggestions, basketCodeSet]
  );
  const [searchComposing, setSearchComposing] = useState(false);
  const searchGeneration = useRef(0);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [basketImportNotice, setBasketImportNotice] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<PortfolioBacktestResult | null>(null);
  const backtestJobs = useRef(createServiceJobScope());
  const universeJobs = useRef(createServiceJobScope());
  const requestId = useRef(0);
  const strategyUniverseRequestId = useRef(0);
  const blurTimerRef = useRef<number | undefined>(undefined);

  const initialSecuritySignature = initialSecurities.map((item) => item.code).join(",");
  const contextSignature = contextStrategyIds.join(",");

  useEffect(() => {
    if (!initialSecurities.length) return;
    requestId.current += 1;
    void backtestJobs.current.cancelAll();
    setRunning(false);
    strategyUniverseRequestId.current += 1;
    void universeJobs.current.cancelAll();
    setStrategyUniverseLoading(false);
    setStrategyUniverseError("");
    if (initialStrategyContext?.universeSource === "strategy_current_matches") {
      setBasket(uniqueSecurities(initialSecurities));
      setBasketSource("strategy_current_matches");
      setStrategyUniverseMeta({
        generatedAt: new Date().toISOString(),
        matchedCount: Math.max(initialSecurities.length, Number(initialStrategyContext.universeTotalCount || 0)),
        loadedCount: initialSecurities.length,
        source: "策略选股页本轮命中"
      });
    } else {
      setBasket((current) => uniqueSecurities([...initialSecurities, ...current]));
    }
  }, [initialSecuritySignature]);

  useEffect(() => {
    if (!contextStrategyIds.length) return;
    requestId.current += 1;
    void backtestJobs.current.cancelAll();
    setRunning(false);
    strategyUniverseRequestId.current += 1;
    void universeJobs.current.cancelAll();
    setStrategyUniverseLoading(false);
    if (!(initialSecurities.length > 0 && initialStrategyContext?.universeSource === "strategy_current_matches")) {
      setStrategyUniverseMeta(null);
    }
    setSelectedStrategyIds(contextStrategyIds);
    setMinimumVotes(Math.min(contextStrategyIds.length, Math.max(1, initialStrategyContext?.minimumVotes || 1)));
  }, [contextSignature, initialStrategyContext?.minimumVotes, initialStrategyContext?.universeSource, initialSecuritySignature]);

  useEffect(() => {
    let alive = true;
    setDefinitionLoading(true);
    window.stockApi
      .getStrategyDefinitions()
      .then((response) => {
        if (!alive) return;
        const next = normalizeDefinitions(response);
        setDefinitions(next);
        setDefinitionError(next.length ? "" : "策略服务未返回可选策略");
      })
      .catch((reason) => {
        if (alive) setDefinitionError(userErrorText(reason, "策略定义加载失败"));
      })
      .finally(() => {
        if (alive) setDefinitionLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const savedBasketSignature = useRef<string | undefined>(undefined);
  savedBasketSignature.current ??= JSON.stringify(storedBasket);
  useEffect(() => {
    const signature = JSON.stringify(basket);
    if (signature === savedBasketSignature.current) return;
    if (saveSafeLocalJson(BASKET_STORAGE_KEY, basket, usableBasket)) savedBasketSignature.current = signature;
  }, [basket]);

  useEffect(() => {
    if ((Object.keys(ACCOUNT_FIELDS) as AccountField[]).some((key) => validateAccountField(key, accountDraft[key]))) return;
    saveSafeLocalJson(SETUP_STORAGE_KEY, {
      strategyIds: selectedStrategyIds,
      minimumVotes,
      startingCapital,
      maxPositions,
      lookbackBars,
      commissionBps,
      slippageBps
    });
  }, [selectedStrategyIds, minimumVotes, accountDraft, lookbackBars]);

  useEffect(() => {
    setMinimumVotes((current) => Math.min(Math.max(1, current), Math.max(1, selectedStrategyIds.length)));
  }, [selectedStrategyIds.length]);

  useEffect(() => {
    const generation = ++searchGeneration.current;
    if (!active || searchComposing) {
      setSearching(false);
      setSuggestionsOpen(false);
      setRawSuggestions([]);
      return;
    }
    const keyword = searchText.trim();
    if (keyword.length < 2) {
      setRawSuggestions([]);
      setSearching(false);
      return;
    }
    let current = true;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const rows = uniqueSecurities(await window.stockApi.search(keyword));
        if (!current || generation !== searchGeneration.current) return;
        setRawSuggestions(rows);
        setSuggestionQuery(keyword);
        setSuggestionsOpen(true);
        setSearchError("");
      } catch {
        if (current && generation === searchGeneration.current) {
          setRawSuggestions([]);
          setSearchError("股票搜索暂不可用，请稍后重试");
        }
      } finally {
        if (current && generation === searchGeneration.current) setSearching(false);
      }
    }, 220);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [active, searchText, searchComposing]);

  useEffect(() => () => {
    window.clearTimeout(blurTimerRef.current);
    requestId.current += 1;
    void backtestJobs.current.cancelAll();
    strategyUniverseRequestId.current += 1;
    void universeJobs.current.cancelAll();
  }, []);

  useEffect(() => {
    if (!active) return;
    const consumePending = () => {
      const pending = takePendingBacktestIntent("portfolio");
      if (!pending) return;
      requestId.current += 1;
      void backtestJobs.current.cancelAll();
      setRunning(false);
      strategyUniverseRequestId.current += 1;
      void universeJobs.current.cancelAll();
      setStrategyUniverseLoading(false);
      if (pending.strategyIds?.length) {
        setSelectedStrategyIds(pending.strategyIds);
        setMinimumVotes(1);
      }
      if (pending.securities?.length) {
        const nextBasket = uniqueSecurities(pending.securities);
        setBasket(nextBasket);
        setBasketSource(pending.universeSource || "manual");
        setBasketImportNotice(`已带入 ${nextBasket.length} 只候选股票`);
      } else if (pending.strategyIds?.length) {
        setBasketSource("manual");
        setStrategyUniverseMeta(null);
      }
    };
    consumePending();
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
    const onNavigate = (event: Event) => {
      const detail = (event as CustomEvent<{ view?: string; backtestMode?: string }>).detail;
      if (detail?.view === "backtest" && (!detail.backtestMode || detail.backtestMode === "portfolio")) {
        consumePending();
      }
    };
    window.addEventListener(NAVIGATE_WORKSPACE_EVENT, onNavigate);
    return () => {
      if (typeof window.removeEventListener === "function") {
        window.removeEventListener(NAVIGATE_WORKSPACE_EVENT, onNavigate);
      }
    };
  }, [active]);

  useEffect(() => {
    if (active) return;
    strategyUniverseRequestId.current += 1;
    void universeJobs.current.cancelAll();
    setStrategyUniverseLoading(false);
  }, [active]);

  const effectiveDefinitions = useMemo(
    () => mergeEffectiveStrategyDefinitions(definitions, selectedStrategyIds, initialStrategyContext),
    [definitions, selectedStrategyIds, initialStrategyContext?.strategyId, initialStrategyContext?.strategyName]
  );

  const addSecurity = (security: Security) => {
    if (basket.some((item) => item.code === security.code)) {
      setSearchError("该股票已在篮子中");
      return;
    }
    if (basket.length >= MAX_BASKET_SIZE) {
      setSearchError(`股票篮子最多 ${MAX_BASKET_SIZE} 只`);
      return;
    }
    strategyUniverseRequestId.current += 1;
    void universeJobs.current.cancelAll();
    setStrategyUniverseLoading(false);
    setBasket((current) => [...current, security]);
    setBasketSource("manual");
    setStrategyUniverseMeta(null);
    setSearchText("");
    setRawSuggestions([]);
    setSuggestionsOpen(false);
    setSearchError("");
  };

  const activeStrategyIds = useMemo(() => activePortfolioStrategyIds(effectiveDefinitions), [effectiveDefinitions]);
  const featuredStrategyIds = useMemo(
    () => featuredPortfolioStrategyIds(effectiveDefinitions, activeStrategyIds),
    [effectiveDefinitions, activeStrategyIds]
  );

  const applyQuickStrategies = (ids: string[]) => {
    strategyUniverseRequestId.current += 1;
    void universeJobs.current.cancelAll();
    setStrategyUniverseLoading(false);
    setSelectedStrategyIds(ids);
    setMinimumVotes(1);
    setBasketSource("manual");
    setStrategyUniverseMeta(null);
    setStrategyUniverseError("");
  };

  const importBasketFrom = async (kind: BacktestImportKind) => {
    setSearchError("");
    setBasketImportNotice("");
    try {
      const { label, items: incoming } = await collectBacktestTargetItems(kind, MAX_BASKET_SIZE);
      if (!incoming.length) {
        setBasketImportNotice(`${label}暂无可回测的 A 股标的`);
        return;
      }
      strategyUniverseRequestId.current += 1;
      void universeJobs.current.cancelAll();
      setStrategyUniverseLoading(false);
      setBasket((current) => {
        const merged = uniqueSecurities([...current, ...incoming], MAX_BASKET_SIZE);
        const added = merged.length - current.length;
        setBasketImportNotice(
          added > 0
            ? `已从${label}导入 ${added} 只股票（共 ${merged.length} 只）`
            : `${label}中的 ${incoming.length} 只股票均已在篮子中`
        );
        return merged;
      });
      setBasketSource("manual");
      setStrategyUniverseMeta(null);
    } catch (reason) {
      setSearchError(userErrorText(reason, "导入股票篮子失败"));
    }
  };

  const toggleStrategy = (id: string) => {
    strategyUniverseRequestId.current += 1;
    void universeJobs.current.cancelAll();
    setStrategyUniverseLoading(false);
    setSelectedStrategyIds((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
    );
    setBasketSource("manual");
    setStrategyUniverseMeta(null);
    setStrategyUniverseError("");
  };

  const loadStrategyUniverse = async () => {
    if (strategyUniverseLoading || !selectedStrategyIds.length) return;
    const currentRequest = ++strategyUniverseRequestId.current;
    const requestedStrategyIds = [...selectedStrategyIds];
    const requestedMinimumVotes = Math.min(requestedStrategyIds.length, Math.max(1, minimumVotes));
    setStrategyUniverseLoading(true);
    setStrategyUniverseError("");
    try {
      const report = await universeJobs.current.run((jobRequestId) =>
        window.stockApi.scanStrategySignals({
          requestId: jobRequestId,
          strategyIds: [],
          historyBars: 720,
          maxUniverse: 300,
          maxStocksPerStrategy: 200,
          minSamples: 120,
          minOutOfSampleSamples: 36,
          minIndependentSignalDays: 60,
          minWalkForwardFoldSamples: 10,
          walkForwardFolds: 4,
          refresh: false
        })
      );
      const { securities, meta } = extractStrategyUniverseFromReport(report, requestedStrategyIds, requestedMinimumVotes);
      if (currentRequest !== strategyUniverseRequestId.current) return;
      setBasket(securities);
      setBasketSource("strategy_current_matches");
      setStrategyUniverseMeta(meta);
      setSearchError("");
    } catch (reason) {
      if (currentRequest === strategyUniverseRequestId.current) {
        setStrategyUniverseError(userErrorText(reason));
      }
    } finally {
      if (currentRequest === strategyUniverseRequestId.current) {
        setStrategyUniverseLoading(false);
      }
    }
  };

  const execute = async () => {
    if (running) return;
    const fieldErrors = Object.fromEntries(
      (Object.keys(ACCOUNT_FIELDS) as AccountField[]).map((key) => [key, validateAccountField(key, accountDraft[key])])
    ) as Record<AccountField, string>;
    setAccountErrors(fieldErrors);
    const invalidField = (Object.keys(ACCOUNT_FIELDS) as AccountField[]).find((key) => fieldErrors[key]);
    if (invalidField) {
      setError(`请修正账户与执行假设：${ACCOUNT_FIELDS[invalidField].label}，${fieldErrors[invalidField]}`);
      if (accountPanelRef.current) {
        accountPanelRef.current.open = true;
        accountPanelRef.current.querySelector<HTMLInputElement>(`[name="${invalidField}"]`)?.focus();
      }
      return;
    }
    if (basket.length < 1) {
      setError("请至少添加 1 只股票后再回测");
      return;
    }
    if (!selectedStrategyIds.length) {
      setError("请至少选择 1 套策略");
      return;
    }
    const safeVotes = Math.min(selectedStrategyIds.length, Math.max(1, minimumVotes));
    const primaryStrategyId = selectedStrategyIds[0];
    if (!primaryStrategyId) {
      setError("请选择有效策略后再运行回测");
      return;
    }
    const currentRequest = ++requestId.current;
    const requestedSetup: RunSetup = {
      ...accountValues,
      strategyIds: [...selectedStrategyIds],
      minimumVotes: safeVotes,
      universe: basket.map((item) => item.code),
      universeSource: basketSource,
      lookbackBars
    };
    setRunning(true);
    setError("");
    try {
      const strategyContext = buildPortfolioRunStrategyContext(
        initialStrategyContext,
        selectedStrategyIds,
        safeVotes,
        effectiveDefinitions
      );
      const next = await backtestJobs.current.run((jobRequestId) =>
        window.stockApi.runPortfolioBacktest({
          requestId: jobRequestId,
          securities: basket,
          universe: basket.map((item) => item.code),
          strategyIds: selectedStrategyIds,
          minimumVotes: safeVotes,
          strategyContext,
          universeSource: basketSource,
          startingCapital,
          maxPositions: Math.min(maxPositions, basket.length),
          lookbackBars,
          commissionBps,
          slippageBps,
          benchmark: "000985",
          accountMode: "shared_cash",
          lotSize: 100
        })
      );
      if (requestId.current !== currentRequest) return;
      const completedResult = { ...next, uiRunSetup: requestedSetup };
      setResult(completedResult);
      onResult?.(completedResult);
    } catch (reason) {
      if (requestId.current === currentRequest) {
        setError(userErrorText(reason));
      }
    } finally {
      if (requestId.current === currentRequest) setRunning(false);
    }
  };

  const equityCurve = useMemo(() => normalizeEquityCurve(result), [result]);
  const resultStartingCapital = numberOrNull(
    result?.settings?.startingCapital,
    result?.account?.startingCapital,
    result?.metrics?.startingCapital,
    result?.startingCapital,
    result?.uiRunSetup?.startingCapital
  );
  const currentSetup: RunSetup = {
    ...accountValues,
    strategyIds: selectedStrategyIds,
    minimumVotes,
    universe: basket.map((item) => item.code),
    universeSource: basketSource,
    lookbackBars
  };
  const accountDraftInvalid = (Object.keys(ACCOUNT_FIELDS) as AccountField[]).some((key) =>
    validateAccountField(key, accountDraft[key])
  );
  const uiRunSetup = result?.uiRunSetup;
  const resultSetupChanged =
    Boolean(uiRunSetup) &&
    (accountDraftInvalid || (uiRunSetup ? setupSignature(currentSetup) !== setupSignature(uiRunSetup) : false));
  const contributions = useMemo(() => normalizeContributions(result), [result]);
  const trades = useMemo(() => normalizeTrades(result), [result]);
  const signalTimeline = useMemo(
    () => normalizeSignalTimeline(result, trades, effectiveDefinitions, basket),
    [result, trades, effectiveDefinitions, basket]
  );
  const signalDateGroups = useMemo(() => groupSignalTimeline(signalTimeline), [signalTimeline]);

  if (!active) return null;

  const renderAccountField = (key: AccountField, hint: string, label: string = ACCOUNT_FIELDS[key].label) => (
    <label>
      <span>{label}</span>
      <input
        name={key}
        type="text"
        inputMode={ACCOUNT_FIELDS[key].integer ? "numeric" : "decimal"}
        value={accountDraft[key]}
        aria-invalid={Boolean(accountErrors[key])}
        aria-describedby={`pbt-${key}-hint${accountErrors[key] ? ` pbt-${key}-error` : ""}`}
        onChange={(event) => {
          const value = event.target.value;
          setAccountDraft((current) => ({ ...current, [key]: value }));
          setAccountErrors((current) => ({ ...current, [key]: "" }));
        }}
        onBlur={() => setAccountErrors((current) => ({ ...current, [key]: validateAccountField(key, accountDraft[key]) }))}
      />
      <small id={`pbt-${key}-hint`}>{hint}</small>
      {accountErrors[key] && <small id={`pbt-${key}-error`} className="pbt-field-error" role="alert">{accountErrors[key]}</small>}
    </label>
  );

  return (
    <div className="portfolio-backtest-view">
      <header className="hub-toolbar pbt-page-head">
        <p>先选策略生成股票池，再选单只、部分或全部股票，共用一笔资金回放最近半年的信号、成交和收益。</p>
        <div className="hub-toolbar-actions pbt-head-actions">
          {onBack && <button className="secondary-btn" onClick={onBack}><ArrowLeft size={16} />{backLabel}</button>}
          {running && <button className="secondary-btn" onClick={() => { requestId.current += 1; void backtestJobs.current.cancelAll(); setRunning(false); }}>取消回测</button>}
          <button className="primary-btn" disabled={running} onClick={execute}>
            {running ? <LoaderCircle className="spin" size={17} /> : <Play size={17} />}
            {running ? "策略回放中" : "执行策略回测"}
          </button>
        </div>
      </header>

      {renderPortfolioMethodDisclosure(basket.length, basketSource)}

      <div className="pbt-workspace">
        <aside className="pbt-workspace-config" aria-label="回测配置">
          <section className="pbt-setup-grid">
            <div className="panel pbt-config-panel">
              <div className="pbt-panel-title">
                <Layers3 size={18} />
                <div><b>策略投票</b><small>多选策略，并设置同股同日最低命中票数</small></div>
                <em>{selectedStrategyIds.length} 已选</em>
              </div>
              {initialStrategyContext?.strategyName && (
                <div className="pbt-upstream-context">
                  <CheckCircle2 size={16} />
                  <span><b>已预载：{initialStrategyContext.strategyName}</b><small>{initialStrategyContext.strategyVersion || "verified-signal-v2"}</small></span>
                </div>
              )}
              {definitionLoading && <div className="pbt-inline-state"><LoaderCircle className="spin" size={17} />加载策略定义</div>}
              {definitionError && <div className="pbt-inline-state warning"><CircleAlert size={17} />{definitionError}</div>}
              {effectiveDefinitions.length > 0 && (
                <div className="pbt-quick-pills" role="group" aria-label="策略快捷选择">
                  {featuredStrategyIds.length > 0 && (
                    <button
                      type="button"
                      className="secondary-btn"
                      disabled={strategyUniverseLoading || (featuredStrategyIds.length === selectedStrategyIds.length && featuredStrategyIds.every((id) => selectedStrategyIds.includes(id)))}
                      onClick={() => applyQuickStrategies(featuredStrategyIds)}
                    >
                      精选 {featuredStrategyIds.length} 套
                    </button>
                  )}
                  {activeStrategyIds.length > 0 && (
                    <button
                      type="button"
                      className="secondary-btn"
                      disabled={strategyUniverseLoading || (activeStrategyIds.length === selectedStrategyIds.length && activeStrategyIds.every((id) => selectedStrategyIds.includes(id)))}
                      onClick={() => applyQuickStrategies(activeStrategyIds)}
                    >
                      全选在用 ({activeStrategyIds.length})
                    </button>
                  )}
                  <button
                    type="button"
                    className="secondary-btn"
                    disabled={strategyUniverseLoading || selectedStrategyIds.length === 0}
                    onClick={() => applyQuickStrategies([])}
                  >
                    清空重选
                  </button>
                </div>
              )}
              <div className="pbt-strategy-grid">
                {effectiveDefinitions.map((strategy) => {
                  const selected = selectedStrategyIds.includes(strategy.id);
                  return (
                    <button key={strategy.id} className={selected ? "selected" : ""} disabled={strategyUniverseLoading} onClick={() => toggleStrategy(strategy.id)}>
                      <span>{selected ? "✓" : "+"}</span>
                      <div><b>{strategy.name}</b><small>{strategy.detail}</small></div>
                      <em className={strategy.publicationAccepted === true ? "passed" : strategy.publicationAccepted === false ? "review" : ""}>
                        {strategy.type === "composite" ? "组合" : "基础"}
                      </em>
                    </button>
                  );
                })}
              </div>
              <label className="pbt-vote-setting">
                <span>最低同时命中 <b>{minimumVotes} / {Math.max(1, selectedStrategyIds.length)} 票</b></span>
                <input
                  type="range"
                  min="1"
                  max={Math.max(1, selectedStrategyIds.length)}
                  value={Math.min(minimumVotes, Math.max(1, selectedStrategyIds.length))}
                  onChange={(event) => {
                    strategyUniverseRequestId.current += 1;
                    void universeJobs.current.cancelAll();
                    setStrategyUniverseLoading(false);
                    setMinimumVotes(Number(event.target.value));
                    setBasketSource("manual");
                    setStrategyUniverseMeta(null);
                  }}
                  disabled={!selectedStrategyIds.length || strategyUniverseLoading}
                />
                <small>票数越高，信号更少且更严格；组合回测不会自动放宽门槛凑交易。</small>
              </label>
              <div className="pbt-strategy-universe-action">
                {strategyUniverseLoading && <button className="secondary-btn" onClick={() => { strategyUniverseRequestId.current += 1; void universeJobs.current.cancelAll(); setStrategyUniverseLoading(false); }}>取消选股</button>}
                <button
                  className="primary-btn"
                  disabled={!selectedStrategyIds.length || strategyUniverseLoading}
                  onClick={loadStrategyUniverse}
                >
                  {strategyUniverseLoading ? <LoaderCircle className="spin" size={16} /> : <Target size={16} />}
                  {strategyUniverseLoading ? "正在复核策略股票池" : "按所选策略生成股票池"}
                </button>
                <small>只采用策略选股页已经通过发布复核且本轮真实命中的股票；不会为了产生回测交易而降低门槛。</small>
              </div>
              {strategyUniverseError && (
                <div className="pbt-inline-state warning"><CircleAlert size={17} />{strategyUniverseError}</div>
              )}
            </div>

            <div className="panel pbt-basket-panel">
              <div className="pbt-panel-title">
                <Users size={18} />
                <div>
                  <b>{basketSource === "strategy_current_matches" ? "策略对应股票" : "自定义验证股票"}</b>
                  <small>策略池可保留单只、部分或全部；手工搜索仅作补充验证，最多 {MAX_BASKET_SIZE} 只</small>
                </div>
                <em>{basket.length} / {MAX_BASKET_SIZE}</em>
              </div>
              {strategyUniverseMeta && (
                <div className="pbt-universe-evidence">
                  <CheckCircle2 size={16} />
                  <div>
                    <b>{strategyUniverseMeta.source} · 命中 {strategyUniverseMeta.matchedCount || basket.length} 只，已带入 {strategyUniverseMeta.loadedCount || basket.length} 只</b>
                    {strategyUniverseMeta.generatedAt && (
                      <small>
                        生成于 {formatShanghaiDateTime(strategyUniverseMeta.generatedAt)}；执行后按历史信号日重新判断，不用今天的分数代替历史分数。
                      </small>
                    )}
                  </div>
                </div>
              )}
              <div className="pbt-quick-pills" role="group" aria-label="一键导入股票篮子">
                <button type="button" className="secondary-btn" onClick={() => void importBasketFrom("holdings")}>导入持仓</button>
                <button type="button" className="secondary-btn" onClick={() => void importBasketFrom("favorites")}>导入自选监控</button>
                <button type="button" className="secondary-btn" onClick={() => void importBasketFrom("plans")}>导入驾驶舱计划</button>
              </div>
              {basketImportNotice && <small className="pbt-import-notice" role="status">{basketImportNotice}</small>}
              <div className={`pbt-stock-search ${searchError ? "invalid" : ""}`}>
                <Search size={16} />
                <input
                  value={searchText}
                  onChange={(event) => {
                    searchGeneration.current += 1;
                    setRawSuggestions([]);
                    setSearching(false);
                    setSearchText(event.target.value);
                    setSearchError("");
                    setSuggestionsOpen(true);
                  }}
                  onCompositionStart={() => {
                    searchGeneration.current += 1;
                    setSearchComposing(true);
                    setRawSuggestions([]);
                    setSuggestionsOpen(false);
                    setSearching(false);
                  }}
                  onCompositionEnd={() => setSearchComposing(false)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && (searchComposing || event.nativeEvent.isComposing || event.keyCode === 229)) {
                      event.preventDefault();
                    }
                  }}
                  onFocus={() => {
                    window.clearTimeout(blurTimerRef.current);
                    setSuggestionsOpen(Boolean(suggestions.length));
                  }}
                  onBlur={() => {
                    window.clearTimeout(blurTimerRef.current);
                    blurTimerRef.current = window.setTimeout(() => setSuggestionsOpen(false), 150);
                  }}
                  placeholder="输入股票名称或6位代码添加"
                  autoComplete="off"
                />
                {searching && <LoaderCircle className="spin" size={15} />}
                {suggestionsOpen && !searchComposing && suggestionQuery === searchText.trim() && suggestions.length > 0 && (
                  <div className="pbt-stock-suggestions">
                    {suggestions.map((item) => (
                      <button type="button" key={`${item.code}-${item.secid}`} onMouseDown={(event) => event.preventDefault()} onClick={() => addSecurity(item)}>
                        <span><b>{item.name}</b><small>{item.code}</small></span>
                        <em>{item.marketName || item.thscode?.split(".")[1] || "A股"}</em>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {searchError && <small className="pbt-field-error">{searchError}</small>}
              <div className="pbt-basket-actions">
                <span>当前篮子</span>
                <button disabled={!basket.length} onClick={() => { strategyUniverseRequestId.current += 1; void universeJobs.current.cancelAll(); setStrategyUniverseLoading(false); setBasket([]); setBasketSource("manual"); setStrategyUniverseMeta(null); }}><Trash2 size={14} />清空</button>
              </div>
              <div className="pbt-basket-chips">
                {basket.map((item) => (
                  <span key={item.code}>
                    <b>{item.name}</b><small>{item.code}</small>
                    <button aria-label={`删除${item.name}`} onClick={() => { strategyUniverseRequestId.current += 1; void universeJobs.current.cancelAll(); setStrategyUniverseLoading(false); setBasketSource("manual"); setStrategyUniverseMeta(null); setBasket((current) => current.filter((row) => row.code !== item.code)); }}><X size={13} /></button>
                  </span>
                ))}
                {!basket.length && <div className="pbt-empty-basket"><Database size={23} /><span>先选择策略并生成对应股票池，也可以手工添加单只股票作补充验证</span></div>}
              </div>
            </div>
          </section>

          <details className="panel pbt-account-panel" ref={accountPanelRef}>
            <summary className="pbt-panel-title">
              <WalletCards size={18} />
              <div><b>账户与执行假设</b><small>参数会保存在本机，下次继续沿用</small></div>
            </summary>
            <div className="pbt-account-fields">
              {renderAccountField("startingCapital", validateAccountField("startingCapital", accountDraft.startingCapital) ? ACCOUNT_FIELDS.startingCapital.hint : formatMoney(startingCapital))}
              <div className="pbt-capital-presets" role="group" aria-label="起始资金快捷档位">
                {([
                  ["100000", "10万"],
                  ["300000", "30万"],
                  ["500000", "50万"],
                  ["1000000", "100万"]
                ] as const).map(([amount, label]) => (
                  <button
                    key={amount}
                    type="button"
                    className={`secondary-btn${accountDraft.startingCapital === amount ? " active" : ""}`}
                    aria-pressed={accountDraft.startingCapital === amount}
                    onClick={() => {
                      setAccountDraft((current) => ({ ...current, startingCapital: amount }));
                      setAccountErrors((current) => ({ ...current, startingCapital: "" }));
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {renderAccountField("maxPositions", "1 至 20 只；实际不超过篮子股票数")}
              <label><span>历史窗口（日线）</span><input type="number" value={lookbackBars} readOnly aria-label="固定最近半年120个交易日" /><small>固定 120 根，约半年</small></label>
              {renderAccountField("commissionBps", "0 至 60 bps，每边最低佣金 5 元", "佣金（bps/边）")}
              {renderAccountField("slippageBps", "0 至 60 bps；与佣金分别计算", "滑点（bps/边）")}
            </div>
          </details>
        </aside>

        <PortfolioWorkspaceResultPane
          error={error}
          running={running}
          result={result}
          onRetry={execute}
          basketLength={basket.length}
          resultStartingCapital={resultStartingCapital}
          resultSetupChanged={resultSetupChanged}
          equityCurve={equityCurve}
          contributions={contributions}
          trades={trades}
          signalTimeline={signalTimeline}
          signalDateGroups={signalDateGroups}
          onOpenSecurity={onOpenSecurity}
        />
      </div>
    </div>
  );
}
