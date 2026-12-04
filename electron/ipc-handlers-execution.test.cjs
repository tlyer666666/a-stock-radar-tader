"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Module = require("node:module");

const { registerAllIpc } = require("./ipc/register-all.cjs");
const { registerMarketIpc } = require("./ipc/market.ipc.cjs");
const { registerSectorIpc } = require("./ipc/sector.ipc.cjs");
const { registerStrategyIpc } = require("./ipc/strategy.ipc.cjs");
const { registerBacktestIpc } = require("./ipc/backtest.ipc.cjs");
const { createExternalFactorArchive } = require("./ipc/external-factors.cjs");
const { ALL_IPC_CHANNELS } = require("./ipc/contract.cjs");

function loadPreload(fileName, invokeImpl) {
  let exposed = null;
  const listeners = new Map();
  const invoked = [];
  const source = fs.readFileSync(path.join(__dirname, fileName), "utf8");
  vm.runInNewContext(source, {
    process: {
      platform: "darwin",
      arch: "arm64",
      versions: { electron: "43.0.0", node: "22.0.0", chrome: "136.0.0", undici: "6.0.0" }
    },
    require: (id) => {
      assert.equal(id, "electron");
      return {
        contextBridge: {
          exposeInMainWorld: (_name, api) => { exposed = api; }
        },
        ipcRenderer: {
          invoke: async (channel, ...args) => {
            invoked.push([channel, ...args]);
            return invokeImpl ? invokeImpl(channel, ...args) : { ok: true, value: { channel, args } };
          },
          on: (channel, fn) => {
            if (!listeners.has(channel)) listeners.set(channel, new Set());
            listeners.get(channel).add(fn);
          },
          removeListener: (channel, fn) => {
            listeners.get(channel)?.delete(fn);
          }
        }
      };
    }
  });
  return { api: exposed, invoked, listeners };
}

test("H12: preload.cjs invokes canonical channels, handles event subscriptions, and propagates typed errors", async () => {
  const { api, invoked, listeners } = loadPreload("preload.cjs");
  assert.ok(api && typeof api.search === "function");
  assert.equal(api.getPlatform(), "darwin");
  assert.equal(api.getRuntimeInfo().arch, "arm64");

  await api.search("600519");
  await api.reportRendererError({ source: "AppErrorBoundary", message: "boom" });
  await api.ai.status();
  await api.ai.agent.state();
  await api.thsWeb.state();
  await api.backup.status();
  assert.deepEqual(
    invoked.map(row => row[0]),
    ["market:search", "diagnostics:report-renderer-error", "ai:status", "agent:state", "ths-web:state", "backup:status"]
  );

  // Event listeners subscribe/unsubscribe cleanly and ignore non-function listeners
  assert.equal(typeof api.onIndexTick("not-a-fn"), "function");
  const ticks = [];
  const offIndex = api.onIndexTick(payload => ticks.push(payload));
  for (const fn of listeners.get("market:index-tick")) fn({}, { code: "000001" });
  offIndex();
  assert.deepEqual(ticks, [{ code: "000001" }]);
  assert.equal(listeners.get("market:index-tick").size, 0);

  const streams = [];
  const offStream = api.ai.onStream(payload => streams.push(payload));
  for (const fn of listeners.get("ai:stream")) fn({}, { delta: "hi" });
  offStream();
  assert.deepEqual(streams, [{ delta: "hi" }]);

  // Error envelope unwrapping
  const errPreload = loadPreload("preload.cjs", () => ({
    ok: false,
    error: { code: "RATE_LIMITED", message: "too fast", retryable: true }
  }));
  await assert.rejects(
    () => errPreload.api.openExternal("https://example.com"),
    err => err.code === "RATE_LIMITED" && err.retryable === true && /too fast/.test(err.message)
  );
});

test("H12: review-preload.cjs exposes review APIs and reportRendererError with error unwrapping", async () => {
  const { api, invoked } = loadPreload("review-preload.cjs");
  await api.search("000001");
  await api.analyze("000001");
  await api.analyze("000001", { forceRefresh: true });
  await api.getProfessionalReview({ refresh: true });
  await api.getReviewTheme();
  await api.reportRendererError({ source: "review-entry", message: "err" });
  assert.deepEqual(
    invoked.map(row => row[0]),
    [
      "review-window:search",
      "review-window:analyze",
      "review-window:analyze",
      "review-window:market",
      "review-window:theme",
      "diagnostics:report-renderer-error"
    ]
  );
  assert.equal(invoked[1].length, 2);
  assert.equal(invoked[2].length, 3);
});

test("H12: registerAllIpc registers every canonical main & review IPC channel", () => {
  const registered = new Map();
  registerAllIpc({
    handleTrustedIpc: (channel, handler) => registered.set(channel, handler),
    app: { getVersion: () => "1.0.0" },
    fs: { unlinkSync: () => {} },
    dialog: {},
    shell: {},
    powerMonitor: { on: () => {} },
    BrowserWindow: {},
    getMainWindow: () => null,
    trustedMainWebContents: () => null,
    readJson: (_name, fallback) => fallback,
    writeJson: () => {},
    jsonPath: n => n,
    backupJsonPath: n => n,
    createBackupService: () => ({ status: () => ({}), suggestions: () => [] }),
    readMigratedBackupConfig: () => ({}),
    intervalReminders: { tick: () => {} },
    reviewWindows: { getWebContents: () => null, open: async () => ({ ok: true }), broadcastTheme: () => {} },
    getThemeMode: () => "dark"
  });
  for (const channel of ALL_IPC_CHANNELS) {
    assert.equal(registered.has(channel), true, `missing handler for ${channel}`);
  }
});

test("H12: market.ipc.cjs executes handlers, filters industries, clamps factor top, and handles alerts:rules ops", async () => {
  const handlers = new Map();
  const seen = [];
  const abortController = new AbortController();
  let cleanupCalls = 0;

  registerMarketIpc({
    handleTrustedIpc: (ch, fn) => handlers.set(ch, fn),
    serviceRequestRuntime: (_ev, payload) => ({ owner: 1, requestId: payload?.requestId }),
    trackAbortableRequest: () => ({
      signal: abortController.signal,
      cleanup: () => { cleanupCalls += 1; }
    }),
    settingsForService: () => ({ provider: "ths" }),
    readExternalFactorStore: () => ({ snapshots: { "2026-11-28": { up: 10 } } }),
    searchSecurities: q => [{ code: q }],
    analyzeSecurity: (sec, opts) => ({ sec, opts }),
    getQuoteSnapshot: (sec, opts) => ({ sec, opts }),
    getMarketSourceHealth: () => ({ ok: true }),
    resetMarketSourceHealth: () => ({ ok: true, reset: true }),
    getConvertibleBonds: opts => ({ bonds: [], opts }),
    getEtfMarket: opts => ({ etfs: [], opts }),
    getIndexBoard: opts => ({ board: [], opts }),
    subscribeIndexStream: opts => opts,
    subscribeLimitSeals: opts => opts,
    alertRules: () => ({
      list: () => ({ rules: [{ id: "r1" }], history: [] }),
      saveRule: rule => ({ saved: rule }),
      removeRule: id => ({ removed: id }),
      clearHistory: () => ({ cleared: true }),
      run: async opts => ({ at: "2026-11-29", triggered: 1, results: [{ id: opts.dryRuleId || "r1", signal: opts.signal }] })
    }),
    screenFactors: async opts => { seen.push(opts); return { items: [], top: opts.top }; },
    getEtfRotation: async (cfg, opts) => { seen.push({ cfg, signal: opts.signal }); return { ok: true }; },
    resolveStockIndustries: async codes => new Map([[codes[0], "白酒"], [codes[1], "未分类"]]),
    getBatchQuotes: list => list,
    getFuyaoReviewData: opts => opts,
    getDataFederation: (sec, opts) => ({ sec, opts }),
    getChart: (sec, interval, opts, rt) => ({ sec, interval, opts, rt }),
    discoverLimitUps: opts => opts,
    discoverRecentLimitUps: (days, opts) => ({ days, opts }),
    getPreviousLimitUpFailedBoardSnapshot: opts => opts,
    thsWebView: () => ({
      show: o => o,
      setBounds: o => o,
      hide: () => ({ open: false }),
      command: o => o,
      state: () => ({ open: true })
    })
  });

  assert.deepEqual(handlers.get("market:search")({}, "600519"), [{ code: "600519" }]);
  assert.deepEqual(
    await handlers.get("market:industries")({}, ["600519", "000001", "600519"]),
    { "600519": "白酒" }
  );

  // alerts:rules dispatch
  const alerts = handlers.get("alerts:rules");
  assert.equal((await alerts({}, { op: "list" })).rules.length, 1);
  assert.deepEqual(await alerts({}, { op: "save", rule: { id: "r2" } }), { saved: { id: "r2" } });
  assert.deepEqual(await alerts({}, { op: "remove", id: "r2" }), { removed: "r2" });
  assert.deepEqual(await alerts({}, { op: "clear" }), { cleared: true });
  const runRes = await alerts({}, { op: "run" });
  assert.equal(runRes.run.triggered, 1);
  const dryRes = await alerts({}, { op: "dry", id: "r1" });
  assert.equal(dryRes.dry[0].signal, abortController.signal);

  // screen:factors clamps top to [1, 50] and forwards signal
  const factorRes = await handlers.get("screen:factors")({}, { strategyId: "quality", top: 999 });
  assert.equal(factorRes.top, 50);
  await handlers.get("etf:rotation")({}, { topN: 2 });
  assert.equal(cleanupCalls, 4);

  // failed boards validates refreshDate format
  assert.equal(
    handlers.get("market:previous-limit-up-failed-boards")({}, { refreshDate: "2026-11-28" }).refreshDate,
    "2026-11-28"
  );
  assert.equal(
    handlers.get("market:previous-limit-up-failed-boards")({}, { refreshDate: "bad-date" }).refreshDate,
    undefined
  );
});

test("H12: strategy.ipc.cjs handles async getDailyBarCoverage, custom strategy validation, and trend screener ownership", async () => {
  const handlers = new Map();
  let scanInput = null;
  let trendOwner = null;
  registerStrategyIpc({
    handleTrustedIpc: (ch, fn) => handlers.set(ch, fn),
    serviceRequestId: (v) => String(v),
    serviceRequestRuntime: (_ev, opts) => ({ owner: 1, requestId: opts?.requestId }),
    settingsForService: () => ({ provider: "ths", fallbackEnabled: true, multiSourceEnabled: true }),
    customStrategiesForScan: () => [{ id: "c1", universe: "watchlist" }],
    readJson: (name) => (name === "watchlist" ? [{ code: "600519", name: "样本A", secid: "1.600519" }] : []),
    normalizeWatchlist: x => x,
    normalizeHoldings: x => x,
    usableWatchlist: () => true,
    usableHoldings: () => true,
    scanStrategySignals: (input) => { scanInput = input; return { strategies: [] }; },
    getStrategyScanProgress: () => ({ active: false, processed: 10, total: 10 }),
    strategyLeaderboard: null,
    getStrategyLeaderboardProgress: () => ({ active: true }),
    getDailyBarCoverage: async () => ({ fileCount: 5100, estimatedRatio: 0.95 }),
    cancelServiceJob: rt => Boolean(rt.requestId),
    getStrategyDefinitions: () => [{ id: "s1" }],
    customStrategyStore: {
      list: () => [],
      save: input => ({ saved: input }),
      remove: id => ({ removed: id }),
      importLegacy: () => ({ imported: true })
    },
    externalArchiveSummary: () => ({ days: 2 }),
    evaluateTrendResearch: (safe) => safe,
    checkTrendExecution: (safe) => safe,
    trendScreener: {
      start: () => ({ jobId: "job-1" }),
      getStatus: () => ({ jobId: "job-1", running: true }),
      cancel: () => ({ jobId: "job-1", cancelled: true })
    },
    setTrendScanOwner: owner => { trendOwner = owner; }
  });

  const status = await handlers.get("strategy:scan")({}, { statusOnly: true });
  assert.equal(status.dailyBarsCount, 5100);
  assert.equal(status.estimatedCoverageRatio, 0.95);

  await handlers.get("strategy:scan")({}, { requestId: "scan-1" });
  assert.equal(scanInput.watchlistSecurities.length, 1);
  assert.equal(scanInput.watchlistSecurities[0].code, "600519");

  assert.equal(handlers.get("strategy:leaderboard")({}, { statusOnly: true }).progress.active, true);
  assert.throws(() => handlers.get("strategy:leaderboard")({}, {}), /策略实测服务未注册/);
  assert.throws(() => handlers.get("strategy:custom:save")({}, "bad"), { code: "INVALID_IPC_PAYLOAD" });
  assert.throws(() => handlers.get("strategy:custom:delete")({}, ""), { code: "INVALID_IPC_PAYLOAD" });

  const sender = { id: 9 };
  handlers.get("trend-screener:start")({ sender }, {});
  assert.deepEqual(trendOwner, { sender, jobId: "job-1" });
  handlers.get("trend-screener:cancel")({});
  assert.equal(trendOwner, undefined);
});

test("H12: sector.ipc.cjs, backtest.ipc.cjs, and external-factors.cjs execute cleanly", async () => {
  const sectorHandlers = new Map();
  let recordedBoard = null;
  registerSectorIpc({
    handleTrustedIpc: (ch, fn) => sectorHandlers.set(ch, fn),
    settingsForService: () => ({ provider: "ths" }),
    recordExternalFactorSnapshot: snap => { recordedBoard = snap; },
    getSectorClassifications: o => ({ type: "cls", o }),
    getSectorCatalog: o => ({ type: "cat", o }),
    getSectorQuotes: o => ({ type: "quotes", o }),
    getSectorDetail: o => ({ type: "detail", o }),
    cancelSectorRequest: id => ({ cancelled: id }),
    getLimitUpSectorBoard: o => o,
    getSectorStrengthBoard: async () => [{ name: "半导体", changePct: 3.2 }],
    getSectorLimitUpCount: (input, opts) => ({ input, opts }),
    searchSectors: q => [q],
    getConceptChain: (q, s) => ({ q, s }),
    analyzeSector: (sec, s) => ({ sec, s })
  });

  const board = await sectorHandlers.get("market:sector-strength")({}, { forceRefresh: true });
  assert.equal(board.length, 1);
  assert.ok(recordedBoard && Array.isArray(recordedBoard.sectorBoard));
  assert.deepEqual(sectorHandlers.get("sector:cancel")({}, "req-9"), { cancelled: "req-9" });

  const btHandlers = new Map();
  registerBacktestIpc({
    handleTrustedIpc: (ch, fn) => btHandlers.set(ch, fn),
    serviceRequestRuntime: (_ev, input) => ({ owner: 2, requestId: input?.requestId }),
    prepareSingleBacktestRequest: (input, options, helpers) => ({
      input,
      settings: helpers.settingsForService(),
      options: { ...options, snapshots: helpers.readExternalFactorSnapshots() },
      runtimeInput: options
    }),
    readExternalFactorStore: () => ({ snapshots: { "2026-11-28": {} } }),
    settingsForService: () => ({ provider: "ths" }),
    runBacktest: (input, settings, options, rt) => ({ input, settings, options, rt }),
    runPortfolioBacktest: (input, settings, rt) => ({ input, settings, rt })
  });
  const btRes = btHandlers.get("backtest:run")({}, "600519", { requestId: "bt-1" });
  assert.equal(btRes.input, "600519");
  assert.equal(btRes.rt.requestId, "bt-1");
  const pbtRes = btHandlers.get("backtest:run-portfolio")({}, { requestId: "pbt-1" });
  assert.equal(pbtRes.rt.requestId, "pbt-1");

  // external-factors.cjs archive lifecycle
  let persisted = null;
  const archive = createExternalFactorArchive({
    readJson: (_name, fallback) => persisted ?? fallback,
    writeJson: (_name, val) => { persisted = val; }
  });
  assert.equal(archive.summary().days, 0);
  const stored = archive.recordSnapshot({
    review: { date: "2026-11-28", marketSentiment: { score: 72 }, limitUpCount: 65, limitDownCount: 5 },
    sectorBoard: [{ name: "AI算力", changePct: 4.1, limitUpCount: 8 }]
  });
  assert.ok(stored && stored.snapshots["2026-11-28"]);
  assert.equal(archive.summary().days, 1);
  assert.equal(archive.summary().latestDate, "2026-11-28");
});

test("H12: portfolio-backtest-worker.cjs executes single-stock replay, portfolio replay, and error paths", () => {
  const workerPath = require.resolve("./portfolio-backtest-worker.cjs");
  const originalLoad = Module._load;

  function runWorkerWith(workerData, stubs = {}) {
    const messages = [];
    delete require.cache[workerPath];
    Module._load = function patchedLoad(request, parent, isMain) {
      if (request === "node:worker_threads") {
        return {
          parentPort: { postMessage: msg => messages.push(msg) },
          workerData
        };
      }
      if (request === "./strategy-signal-engine.cjs" && stubs.engine) {
        return stubs.engine;
      }
      if (request === "./portfolio-backtest.cjs" && stubs.portfolio) {
        return stubs.portfolio;
      }
      return originalLoad.call(this, request, parent, isMain);
    };
    try {
      require(workerPath);
    } finally {
      Module._load = originalLoad;
      delete require.cache[workerPath];
    }
    return messages;
  }

  // 1) single-stock-replay path
  const singleMsgs = runWorkerWith(
    { task: "single-stock-replay", strategyIds: ["s1"], security: { code: "600519" }, history: [], benchmarkHistory: [], replayOptions: {} },
    {
      engine: {
        buildSelectedStrategyReplayBundle: (ids, sec) => ({ ids, code: sec.code }),
        buildSelectedStrategyPortfolioReplay: () => { throw new Error("unexpected"); }
      }
    }
  );
  assert.deepEqual(singleMsgs, [{ ok: true, value: { ids: ["s1"], code: "600519" } }]);

  // 2) portfolio replay path
  const portfolioMsgs = runWorkerWith(
    {
      strategyIds: ["s1"],
      securities: [{ code: "600519" }],
      historiesByCode: {},
      benchmarkHistory: [],
      replayOptions: {},
      portfolioOptions: { rangeFrom: "2026-01-01", rangeTo: "2026-11-28" }
    },
    {
      engine: {
        buildSelectedStrategyReplayBundle: () => { throw new Error("unexpected"); },
        buildSelectedStrategyPortfolioReplay: () => ({
          samples: [{ code: "600519", entryDate: "2026-05-01" }],
          pendingSignals: [{ code: "000001", entryDate: "2026-05-02" }, { code: "000002" }]
        })
      },
      portfolio: {
        simulateStrategyPortfolio: (entries) => ({ tradeCount: entries.length })
      }
    }
  );
  assert.equal(portfolioMsgs.length, 1);
  assert.equal(portfolioMsgs[0].ok, true);
  assert.equal(portfolioMsgs[0].value.portfolio.tradeCount, 2);

  // 3) error handling path
  const errorMsgs = runWorkerWith(
    { task: "single-stock-replay" },
    {
      engine: {
        buildSelectedStrategyReplayBundle: () => { throw new Error("worker boom"); },
        buildSelectedStrategyPortfolioReplay: () => ({})
      }
    }
  );
  assert.deepEqual(errorMsgs, [{ ok: false, error: "worker boom", name: "Error", code: "" }]);
});

test("external-factors archive skips redundant disk writes when factor values are unchanged and prefers writeJsonHot", () => {
  let hotWrites = 0;
  let syncWrites = 0;
  let stored = null;
  const archive = createExternalFactorArchive({
    readJson: (_name, fallback) => stored ?? fallback,
    writeJson: (_name, val) => { syncWrites += 1; stored = val; },
    writeJsonHot: (_name, val) => { hotWrites += 1; stored = val; }
  });
  const payload = {
    review: { date: "2026-12-04", score: 68, emotion: { score: 68, limitUpCount: 55, limitDownCount: 4 } },
    sectorBoard: [{ name: "固态电池", changePct: 3.2 }]
  };
  archive.recordSnapshot(payload);
  assert.equal(hotWrites, 1);
  assert.equal(syncWrites, 0);

  // Repeated identical poll on the same trading day must not trigger another disk write
  archive.recordSnapshot(payload);
  assert.equal(hotWrites, 1);

  // Changed factor value writes once via writeJsonHot
  archive.recordSnapshot({
    ...payload,
    review: { ...payload.review, emotion: { score: 72, limitUpCount: 62, limitDownCount: 3 } }
  });
  assert.equal(hotWrites, 2);
});
