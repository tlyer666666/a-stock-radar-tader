"use strict";

const { getStrategyScanProgress: defaultGetStrategyScanProgress } = require("../strategy-selection-service.cjs");

function registerStrategyIpc({
  handleTrustedIpc,
  serviceRequestId,
  serviceRequestRuntime,
  settingsForService,
  customStrategiesForScan,
  readJson,
  normalizeWatchlist,
  normalizeHoldings,
  usableWatchlist,
  usableHoldings,
  loadStoredWatchlist = null,
  loadStoredHoldings = null,
  scanStrategySignals,
  getStrategyScanProgress = defaultGetStrategyScanProgress,
  strategyLeaderboard,
  getStrategyLeaderboardProgress = null,
  getDailyBarCoverage = null,
  cancelServiceJob,
  getStrategyDefinitions,
  customStrategyStore,
  externalArchiveSummary,
  evaluateTrendResearch,
  checkTrendExecution,
  trendScreener,
  setTrendScanOwner
}) {
  handleTrustedIpc("strategy:scan", (event, options = {}) => {
    const safeOptions = options && typeof options === "object" && !Array.isArray(options) ? options : {};
    if (safeOptions.statusOnly === true) {
      return (async () => {
        const progress = typeof getStrategyScanProgress === "function"
          ? getStrategyScanProgress()
          : { active: false, processed: 0, total: 0, hits: 0, fetched: 0, startedAt: null, etaSeconds: null };
        const barSummary = typeof getDailyBarCoverage === "function" ? await getDailyBarCoverage() : null;
        return {
          statusOnly: true,
          progress,
          ...(barSummary ? { dailyBarsCount: barSummary.fileCount, estimatedCoverageRatio: barSummary.estimatedRatio } : {})
        };
      })();
    }
    const runtime = serviceRequestRuntime(event, safeOptions);
    const settings = settingsForService();
    const customStrategies = customStrategiesForScan();
    const readWatchlist = () => (typeof loadStoredWatchlist === "function" ? loadStoredWatchlist() : normalizeWatchlist(readJson("watchlist", [], usableWatchlist)));
    const readHoldings = () => (typeof loadStoredHoldings === "function" ? loadStoredHoldings() : normalizeHoldings(readJson("holdings", [], usableHoldings)));
    const watchlistSecurities = customStrategies.some(item => item.universe === "watchlist")
      ? [...readWatchlist(), ...readHoldings()]
        .map(({ code, name, secid }) => ({ code, name, secid }))
      : [];
    return scanStrategySignals({
      ...safeOptions,
      customStrategies,
      watchlistSecurities,
      provider: settings.provider,
      fallbackEnabled: settings.fallbackEnabled,
      multiSourceEnabled: settings.multiSourceEnabled
    }, runtime);
  });
  handleTrustedIpc("service:cancel", (event, requestId) =>
    cancelServiceJob(serviceRequestRuntime(event, { requestId: serviceRequestId(requestId, true) }))
  );
  handleTrustedIpc("strategy:leaderboard", (event, options = {}) => {
    const safeOptions = options && typeof options === "object" && !Array.isArray(options) ? options : {};
    if (safeOptions.statusOnly === true) {
      return { statusOnly: true, progress: typeof getStrategyLeaderboardProgress === "function" ? getStrategyLeaderboardProgress() : { active: false } };
    }
    if (typeof strategyLeaderboard !== "function") throw new Error("策略实测服务未注册");
    return strategyLeaderboard(safeOptions, serviceRequestRuntime(event, safeOptions));
  });
  handleTrustedIpc("strategy:definitions", () => getStrategyDefinitions());
  handleTrustedIpc("strategy:external-archive", () => externalArchiveSummary());
  handleTrustedIpc("strategy:custom:list", () => customStrategyStore.list());
  handleTrustedIpc("strategy:custom:save", (_, input) => {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw Object.assign(new TypeError("策略保存参数无效"), { code: "INVALID_IPC_PAYLOAD" });
    }
    return customStrategyStore.save(input);
  });
  handleTrustedIpc("strategy:custom:delete", (_, id) => {
    if (typeof id !== "string" || !id) throw Object.assign(new TypeError("策略编号无效"), { code: "INVALID_IPC_PAYLOAD" });
    return customStrategyStore.remove(id);
  });
  handleTrustedIpc("strategy:custom:import-settings", () => customStrategyStore.importLegacy());
  handleTrustedIpc("trend-screener:research", (event, input = {}) => {
    const safe = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    return evaluateTrendResearch(safe, serviceRequestRuntime(event, safe));
  });
  handleTrustedIpc("trend-screener:execution-check", (event, input = {}) => {
    const safe = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    return checkTrendExecution(safe, settingsForService(), serviceRequestRuntime(event, safe));
  });
  handleTrustedIpc("trend-screener:start", (event, options = {}) => {
    serviceRequestRuntime(event);
    const status = trendScreener.start(options);
    setTrendScanOwner({ sender: event.sender, jobId: status.jobId });
    return status;
  });
  handleTrustedIpc("trend-screener:status", (_, cursor) => trendScreener.getStatus(cursor));
  handleTrustedIpc("trend-screener:cancel", () => {
    setTrendScanOwner(undefined);
    return trendScreener.cancel();
  });
}

module.exports = { registerStrategyIpc };
