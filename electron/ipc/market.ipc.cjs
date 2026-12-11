"use strict";

function registerMarketIpc({
  handleTrustedIpc,
  serviceRequestRuntime = () => ({}),
  trackAbortableRequest = null,
  settingsForService,
  readExternalFactorStore,
  searchSecurities,
  analyzeSecurity,
  getQuoteSnapshot,
  getMarketSourceHealth,
  resetMarketSourceHealth = () => ({ ok: true }),
  getConvertibleBonds,
  getEtfMarket,
  getIndexBoard = async () => { throw new Error("指数行情暂不可用"); },
  getMarketAnomalies = async () => { throw new Error("盘口异动雷达暂不可用"); },
  getStockTape = async () => { throw new Error("个股盘口暂不可用"); },
  getStockPeers = async () => { throw new Error("同行业排行暂不可用"); },
  getDayBigTrades = async () => { throw new Error("大单数据暂不可用"); },
  getHotSectorBoards = async () => { throw new Error("热门板块统计暂不可用"); },
  getHotStocks = async () => { throw new Error("热股榜暂不可用"); },
  getMarketBreadth = async () => { throw new Error("涨跌分布暂不可用"); },
  getMarketFundFlow = async () => { throw new Error("资金流向暂不可用"); },
  subscribeIndexStream = () => ({ active: false, connected: 0, total: 0, lastTickAt: "", quotes: [] }),
  subscribeLimitSeals = () => ({ active: false, items: [] }),
  alertRules = null,
  screenFactors = async () => { throw new Error("多因子选股暂不可用"); },
  getEtfRotation = async () => { throw new Error("ETF 轮动暂不可用"); },
  resolveStockIndustries = async () => new Map(),
  getBatchQuotes,
  getFuyaoReviewData,
  getDataFederation,
  getChart,
  discoverLimitUps,
  discoverRecentLimitUps,
  getPreviousLimitUpFailedBoardSnapshot,
  thsWebView
}) {
  const withAbortableRuntime = async (event, payload, fn) => {
    const baseRuntime = typeof serviceRequestRuntime === "function" ? (serviceRequestRuntime(event, payload) || {}) : {};
    if (baseRuntime.signal) return fn(baseRuntime);
    if (typeof trackAbortableRequest === "function") {
      const tracked = trackAbortableRequest(baseRuntime);
      const runtime = { ...baseRuntime, signal: tracked.signal };
      try {
        return await fn(runtime);
      } finally {
        tracked.cleanup();
      }
    }
    return fn(baseRuntime);
  };
  const withRuntimeSignal = (event, options, fn) => {
    const canTrackSender = Boolean(
      event?.sender && Number.isInteger(event.sender.id) && event.sender.id >= 0 && typeof event.sender.once === "function"
    );
    if (!canTrackSender) return fn(undefined);
    return withAbortableRuntime(event, options, runtime => fn(runtime?.signal));
  };

  handleTrustedIpc("market:search", (_, query) => searchSecurities(query));
  handleTrustedIpc("market:analyze", (_, security, options = {}) =>
    analyzeSecurity(security, {
      ...settingsForService(),
      forceRefresh: options?.forceRefresh === true,
      externalFactorSnapshots: readExternalFactorStore().snapshots
    })
  );
  handleTrustedIpc("market:quote", (_, security) =>
    getQuoteSnapshot(security, settingsForService())
  );
  handleTrustedIpc("market:source-health", () => getMarketSourceHealth());
  handleTrustedIpc("market:source-reset", () => resetMarketSourceHealth());
  handleTrustedIpc("bond:list", (event, options = {}) =>
    withRuntimeSignal(event, options, signal => getConvertibleBonds(signal ? { ...(options && typeof options === "object" ? options : {}), signal } : options))
  );
  handleTrustedIpc("etf:list", (event, options = {}) =>
    withRuntimeSignal(event, options, signal => getEtfMarket({ forceRefresh: options?.forceRefresh === true, ...(signal ? { signal } : {}) }))
  );
  handleTrustedIpc("market:index-board", (event, options = {}) =>
    withRuntimeSignal(event, options, signal => getIndexBoard({ forceRefresh: options?.forceRefresh === true, withTrends: options?.withTrends !== false, ...(signal ? { signal } : {}) }))
  );
  handleTrustedIpc("market:stock-tape", (_, options = {}) => getStockTape({
    code: typeof options?.code === "string" ? options.code.slice(0, 6) : "",
    forceRefresh: options?.forceRefresh === true
  }));
  handleTrustedIpc("market:big-trades", (_, options = {}) => getDayBigTrades({
    code: typeof options?.code === "string" ? options.code.slice(0, 6) : "",
    forceRefresh: options?.forceRefresh === true
  }));
  handleTrustedIpc("market:stock-peers", (_, options = {}) => getStockPeers({
    code: typeof options?.code === "string" ? options.code.slice(0, 6) : "",
    sectorCode: typeof options?.sectorCode === "string" ? options.sectorCode.slice(0, 6) : "",
    sectorName: typeof options?.sectorName === "string" ? options.sectorName.slice(0, 20) : "",
    forceRefresh: options?.forceRefresh === true
  }));
  handleTrustedIpc("market:hot-sector-boards", (_, options = {}) => getHotSectorBoards({
    category: typeof options?.category === "string" ? options.category.slice(0, 16) : "industry",
    sort: typeof options?.sort === "string" ? options.sort.slice(0, 16) : "desc",
    market: typeof options?.market === "string" ? options.market.slice(0, 12) : "all",
    excludeSt: options?.excludeSt === true,
    forceRefresh: options?.forceRefresh === true
  }));
  handleTrustedIpc("market:hot-stocks", (_, options = {}) => getHotStocks({
    period: options?.period === "day" ? "day" : "hour",
    forceRefresh: options?.forceRefresh === true
  }));
  handleTrustedIpc("market:breadth", (_, options = {}) => getMarketBreadth({ forceRefresh: options?.forceRefresh === true }));
  handleTrustedIpc("market:fund-flow", (event, options = {}) =>
    withRuntimeSignal(event, options, signal => getMarketFundFlow({
      scope: typeof options?.scope === "string" ? options.scope.slice(0, 16) : "industry",
      forceRefresh: options?.forceRefresh === true,
      ...(signal ? { signal } : {})
    }))
  );
  handleTrustedIpc("market:anomalies", (event, options = {}) =>
    withRuntimeSignal(event, options, signal => getMarketAnomalies({
      category: typeof options?.category === "string" ? options.category : "all",
      limit: options?.limit,
      forceRefresh: options?.forceRefresh === true,
      ...(signal ? { signal } : {})
    }))
  );
  handleTrustedIpc("market:seal-stream", (_, input = {}) => subscribeLimitSeals({
    owner: String(input?.owner || "default"),
    codes: Array.isArray(input?.codes) ? input.codes : [],
    active: input?.active !== false,
    withHistory: input?.withHistory === true
  }));
  // 指标预警：一个通道按 op 分发（list / save / remove / run / dry / clear）。
  handleTrustedIpc("alerts:rules", async (event, input = {}) => {
    const hub = alertRules?.();
    if (!hub) throw new Error("指标预警暂不可用");
    const op = String(input?.op || "list");
    if (op === "save") return hub.saveRule(input.rule);
    if (op === "remove") return hub.removeRule(String(input.id || "").slice(0, 40));
    if (op === "clear") return hub.clearHistory();
    if (op === "run") {
      const result = await withAbortableRuntime(event, input, runtime => hub.run({ signal: runtime?.signal }));
      return { ...hub.list(), run: { at: result.at, triggered: result.triggered || 0, evaluated: result.results.length } };
    }
    if (op === "dry") {
      const result = await withAbortableRuntime(event, input, runtime => hub.run({ dryRuleId: String(input.id || "").slice(0, 40), signal: runtime?.signal }));
      return { ...hub.list(), dry: result.results.slice(0, 40) };
    }
    return hub.list();
  });
  handleTrustedIpc("market:industries", async (_, codes) => {
    const map = await resolveStockIndustries([...new Set(codes)]);
    return Object.fromEntries([...map].filter(([, industry]) => industry && industry !== "未分类"));
  });
  handleTrustedIpc("market:index-stream", (_, options = {}) => subscribeIndexStream({ active: options?.active !== false }));
  handleTrustedIpc("etf:rotation", (event, config = {}) => {
    const payload = config && typeof config === "object" ? config : {};
    return withAbortableRuntime(event, payload, runtime => getEtfRotation(payload, { signal: runtime?.signal }));
  });
  handleTrustedIpc("screen:factors", (event, input = {}) => {
    const payload = input && typeof input === "object" ? input : {};
    const top = Math.max(1, Math.min(50, Math.round(Number(payload.top) || 20)));
    return withAbortableRuntime(event, payload, runtime => screenFactors({ strategyId: String(payload.strategyId || "").slice(0, 40), top, signal: runtime?.signal }));
  });
  handleTrustedIpc("market:batch-quotes", (_, securities) => getBatchQuotes(securities));
  // 沪深港通：同花顺数据中心网页嵌入（独立会话，用户自行登录同花顺账号）。
  handleTrustedIpc("ths-web:show", (_, options = {}) =>
    thsWebView().show({
      bounds: options?.bounds,
      page: options?.page === "login" ? "login" : options?.page === "hsgt" ? "hsgt" : undefined
    })
  );
  handleTrustedIpc("ths-web:bounds", (_, options = {}) => thsWebView().setBounds({ bounds: options?.bounds }));
  handleTrustedIpc("ths-web:hide", () => thsWebView().hide());
  handleTrustedIpc("ths-web:command", (_, options = {}) => thsWebView().command({ action: typeof options?.action === "string" ? options.action : "" }));
  handleTrustedIpc("ths-web:state", () => thsWebView().state());
  handleTrustedIpc("market:limit-ecology", (event, options = {}) =>
    withRuntimeSignal(event, options, signal => getFuyaoReviewData({ forceRefresh: options?.forceRefresh === true, ...(signal ? { signal } : {}) }))
  );
  handleTrustedIpc("market:federation", (_, security) =>
    getDataFederation(security, settingsForService())
  );
  handleTrustedIpc("market:chart", (event, security, interval, options = {}) =>
    getChart(security, interval, options, serviceRequestRuntime(event, options))
  );
  handleTrustedIpc("market:limit-ups", (event, options = {}) =>
    withRuntimeSignal(event, options, signal => discoverLimitUps({
      ...settingsForService(),
      forceRefresh: options?.forceRefresh === true,
      ...(signal ? { signal } : {})
    }))
  );
  handleTrustedIpc("market:recent-limit-ups", (event, days, options = {}) =>
    withRuntimeSignal(event, options, signal => discoverRecentLimitUps(days, {
      ...settingsForService(),
      forceRefresh: options?.forceRefresh === true,
      ...(signal ? { signal } : {})
    }))
  );
  handleTrustedIpc("market:previous-limit-up-failed-boards", (event, options = {}) =>
    withRuntimeSignal(event, options, signal => getPreviousLimitUpFailedBoardSnapshot({
      ...settingsForService(),
      forceRefresh: options?.forceRefresh === true,
      refreshDate: typeof options?.refreshDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(options.refreshDate)
        ? options.refreshDate
        : undefined,
      ...(signal ? { signal } : {})
    }))
  );
}

module.exports = { registerMarketIpc };
