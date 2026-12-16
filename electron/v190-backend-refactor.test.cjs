"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// Friday 2026-12-04 14:30:00 Beijing time (06:30:00 UTC) — regular A-share afternoon trading session.
const PINNED_NOW = Date.parse("2026-12-04T06:30:00.000Z");

test("Task 1.1: market-time-rules.cjs provides canonical UTC+8 helpers and consumer re-exports preserve parity", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_NOW });
  const timeRules = require("./market-time-rules.cjs");
  const fuyaoClient = require("./fuyao-client.cjs");
  const fuyaoQuote = require("./fuyao-quote.cjs");
  const noteWatch = require("./note-watch.cjs");

  assert.equal(timeRules.CN_OFFSET_MS, 8 * 3600_000);
  assert.equal(timeRules.beijingDate(), "2026-12-04");
  assert.equal(timeRules.beijingCompactDate(), "20261204");
  assert.equal(timeRules.beijingShortTime(PINNED_NOW), "12-04 14:30");

  const parts = timeRules.beijingParts();
  assert.deepEqual(parts, {
    date: "2026-12-04",
    minutes: 14 * 60 + 30,
    secondsOfDay: (14 * 60 + 30) * 60,
    weekday: 5
  });

  // Afternoon session [13:00, 15:00)
  assert.equal(timeRules.inTradingSession(PINNED_NOW), true);
  // Morning session [09:30, 11:30): 09:30 inclusive, 11:30 exclusive (lunch break)
  assert.equal(timeRules.inTradingSession(Date.parse("2026-12-04T01:30:00.000Z")), true);
  assert.equal(timeRules.inTradingSession(Date.parse("2026-12-04T03:30:00.000Z")), false);
  // Close 15:00 exclusive
  assert.equal(timeRules.inTradingSession(Date.parse("2026-12-04T07:00:00.000Z")), false);
  // Weekend (Saturday 2026-12-05 10:00 Beijing)
  assert.equal(timeRules.inTradingSession(Date.parse("2026-12-05T02:00:00.000Z")), false);
  // Custom isTradingDate override (simulated holiday on weekday)
  assert.equal(timeRules.inTradingSession(PINNED_NOW, () => false), false);

  // tradingSessionLagSeconds deducts 90m lunch [11:30, 13:00) and 3m close auction [14:57, 15:00)
  const quoteMorning = Date.parse("2026-12-04T03:29:00.000Z"); // 11:29:00 BJT
  const nowAfternoon = Date.parse("2026-12-04T05:01:00.000Z"); // 13:01:00 BJT
  assert.equal(timeRules.tradingSessionLagSeconds(nowAfternoon, quoteMorning), 120);

  const quoteBeforeCloseAuction = Date.parse("2026-12-04T06:56:50.000Z"); // 14:56:50 BJT
  const nowAfterClose = Date.parse("2026-12-04T07:00:10.000Z"); // 15:00:10 BJT (200s wall clock - 180s close auction = 20s)
  assert.equal(timeRules.tradingSessionLagSeconds(nowAfterClose, quoteBeforeCloseAuction), 20);

  // Consumer re-exports remain intact
  assert.equal(fuyaoClient.shanghaiDate(PINNED_NOW), "2026-12-04");
  assert.equal(fuyaoQuote.inTradingSession(PINNED_NOW), true);
  assert.equal(fuyaoQuote.sessionLagSeconds(nowAfternoon, quoteMorning), 120);
  assert.equal(noteWatch.inTradingSession(PINNED_NOW), true);
});

test("Task 1.2: num-utils.cjs distinguishes coercive vs strict numeric helpers and codepoint/multiline/plain clipping", () => {
  const u = require("./num-utils.cjs");

  assert.equal(u.num("12.345"), 12.345);
  assert.equal(u.num(""), null);
  assert.equal(u.num("-"), null);
  assert.equal(u.num(null), null);
  assert.equal(u.finiteNumber(8.5), true);
  assert.equal(u.finiteNumber("8.5"), false);
  assert.equal(u.finiteNumber(NaN), false);

  // strictFinite / roundStrict / yiStrict must reject strings and booleans for AI schema validation
  assert.equal(u.strictFinite(12.345), 12.345);
  assert.equal(u.strictFinite("12.345"), null);
  assert.equal(u.strictFinite(true), null);
  assert.equal(u.strictFinite(NaN), null);

  assert.equal(u.round("12.345", 2), 12.35);
  assert.equal(u.roundStrict("12.345", 2), null);
  assert.equal(u.roundStrict(12.345, 2), 12.35);
  assert.equal(u.round2("3.14159"), 3.14);

  assert.equal(u.yi(250_000_000, 2), 2.5);
  assert.equal(u.yi("250000000", 2), 2.5);
  assert.equal(u.yiStrict("250000000", 2), null);
  assert.equal(u.yiStrict(250_000_000, 2), 2.5);
  assert.equal(u.wan(35_600, 1), 3.6);

  // clip collapses whitespace and slices by Unicode codepoints without splitting surrogate pairs
  assert.equal(u.clip("  你好\n\n世界  ", 10), "你好 世界");
  assert.equal(u.clip("📈📉📊💹🔥", 4), "📈📉📊…");
  // clipMultiline preserves paragraph breaks
  assert.equal(u.clipMultiline("第一行\n第二行超长内容", 7), "第一行\n第二…");
  // clipPlain truncates without appending ellipsis
  assert.equal(u.clipPlain("  告警标题超长截断  ", 4), "告警标题");

  assert.deepEqual(u.take([1, 2, 3, 4], 2), [1, 2]);
  assert.deepEqual(u.take(null, 2), []);
});

test("Task 1.3: shared-flight.cjs ref-counts subscribers, starts factory synchronously, and aborts producer only after last subscriber leaves", async () => {
  const { makeAbortError, attachSignal, runDeduplicated } = require("./shared-flight.cjs");

  const errCustom = makeAbortError(null, "自定义取消", "JOB_CANCELLED");
  assert.equal(errCustom.name, "AbortError");
  assert.equal(errCustom.message, "自定义取消");
  assert.equal(errCustom.code, "JOB_CANCELLED");

  const preAborted = new AbortController();
  preAborted.abort(Object.assign(new Error("caller pre-aborted"), { name: "AbortError" }));
  await assert.rejects(() => attachSignal(new Promise(() => {}), preAborted.signal), /caller pre-aborted/);

  const inflight = new Map();
  let starts = 0;
  const producerSignals = [];
  const resolvers = [];

  const launch = (signal) => runDeduplicated(inflight, "shared-key", signal, (flightSignal) => {
    starts += 1;
    producerSignals.push(flightSignal);
    return new Promise((resolve, reject) => {
      flightSignal.addEventListener("abort", () => reject(makeAbortError(flightSignal)), { once: true });
      resolvers.push(resolve);
    });
  });

  const c1 = new AbortController();
  const c2 = new AbortController();

  const p1 = launch(c1.signal);
  // Factory must have been invoked synchronously before any microtask turn!
  assert.equal(starts, 1);
  const p2 = launch(c2.signal);
  assert.equal(starts, 1);

  // Caller 1 aborts -> p1 rejects immediately, but shared producer stays alive for caller 2
  c1.abort(new Error("c1 stopped"));
  await assert.rejects(p1, /c1 stopped/);
  assert.equal(producerSignals[0].aborted, false);
  assert.equal(inflight.size, 1);

  // Caller 2 aborts -> last subscriber gone -> shared producer aborts and inflight map evicts immediately
  c2.abort(new Error("c2 stopped"));
  await assert.rejects(p2, /c2 stopped/);
  assert.equal(producerSignals[0].aborted, true);
  assert.equal(inflight.size, 0);

  // Caller 3 immediately gets a fresh flight and resolves cleanly
  const p3 = launch(undefined);
  assert.equal(starts, 2);
  assert.equal(producerSignals[1].aborted, false);
  resolvers[1]("fresh-payload");
  assert.equal(await p3, "fresh-payload");
  assert.equal(inflight.size, 0);
});

test("Task 1.4: price-limit-rules.cjs and services/runtime.cjs expose unified A-share code, exchange, secid, and Tencent symbol helpers", () => {
  const rules = require("./price-limit-rules.cjs");
  const runtime = require("./services/runtime.cjs");

  for (const mod of [rules, runtime]) {
    assert.equal(mod.isAStockCode("600519"), true);
    assert.equal(mod.isAStockCode("000001"), true);
    assert.equal(mod.isAStockCode("300750"), true);
    assert.equal(mod.isAStockCode("688981"), true);
    assert.equal(mod.isAStockCode("830799"), true);
    assert.equal(mod.isAStockCode("920001"), true);
    assert.equal(mod.isAStockCode("510300"), false);
    assert.equal(mod.isAStockCode("113050"), false);

    assert.equal(mod.securityExchangeFromCode("600519"), "SH");
    assert.equal(mod.securityExchangeFromCode("000001"), "SZ");
    assert.equal(mod.securityExchangeFromCode("830799"), "BJ");
    assert.equal(mod.securityExchangeFromCode("510300", "etf"), "SH");
    assert.equal(mod.securityExchangeFromCode("159915", "etf"), "SZ");
    assert.equal(mod.securityExchangeFromCode("113050", "convertibleBond"), "SH");
    assert.equal(mod.securityExchangeFromCode("128136", "convertibleBond"), "SZ");
  }

  assert.equal(rules.eastSecid("600519"), "1.600519");
  assert.equal(rules.eastSecid("510300"), "1.510300");
  assert.equal(rules.eastSecid("113050"), "1.113050");
  assert.equal(rules.eastSecid("000001"), "0.000001");
  assert.equal(rules.eastSecid("830799"), "0.830799");

  assert.equal(rules.tencentSymbol("600519"), "sh600519");
  assert.equal(rules.tencentSymbol("000001"), "sz000001");
  assert.equal(rules.tencentSymbol("830799"), "bj830799");
});

test("Task 2: strategy-signal-engine.cjs facade preserves 100% export and __test parity across all 5 strategy-engine modules", () => {
  const facadePath = path.join(__dirname, "strategy-signal-engine.cjs");
  const facadeLines = fs.readFileSync(facadePath, "utf8").split("\n").length;
  assert.ok(facadeLines <= 120, `strategy-signal-engine.cjs should stay a compact facade (got ${facadeLines} lines)`);

  const facade = require("./strategy-signal-engine.cjs");
  const mathAndSeries = require("./strategy-engine/math-and-series.cjs");
  const features = require("./strategy-engine/features.cjs");
  const definitions = require("./strategy-engine/definitions.cjs");
  const validation = require("./strategy-engine/validation-and-portfolio.cjs");
  const reports = require("./strategy-engine/reports-and-replay.cjs");

  const expectedTopKeys = [
    "buildStrategySelectionReport",
    "buildStrategySignalReport",
    "buildSelectedStrategyReplay",
    "buildSelectedStrategyReplayBundle",
    "buildSelectedStrategyPortfolioReplay",
    "STRATEGY_DEFINITIONS",
    "RETIRED_STRATEGY_DEFINITIONS",
    "ALL_STRATEGY_DEFINITIONS",
    "summarizeSamples",
    "temporalSplit",
    "strategyDependence",
    "robustStrategyScore",
    "buildSelectionHistoricalReview",
    "buildStrategyLeaderboardChunk",
    "buildDailyPlan",
    "buildDailyPlanFromAggregates",
    "DAILY_PLAN_RULE",
    "LEADERBOARD_HORIZONS",
    "compileCustomDefinitions",
    "__test"
  ];
  assert.deepEqual(Object.keys(facade), expectedTopKeys);

  assert.equal(facade.STRATEGY_DEFINITIONS, definitions.STRATEGY_DEFINITIONS);
  assert.equal(facade.ALL_STRATEGY_DEFINITIONS, definitions.ALL_STRATEGY_DEFINITIONS);
  assert.equal(facade.compileCustomDefinitions, definitions.compileCustomDefinitions);
  assert.equal(facade.summarizeSamples, validation.summarizeSamples);
  assert.equal(facade.temporalSplit, validation.temporalSplit);
  assert.equal(facade.strategyDependence, validation.strategyDependence);
  assert.equal(facade.robustStrategyScore, validation.robustStrategyScore);
  assert.equal(facade.buildStrategySignalReport, reports.buildStrategySignalReport);
  assert.equal(facade.buildSelectedStrategyReplay, reports.buildSelectedStrategyReplay);
  assert.equal(facade.__test.isLimitUpAt, mathAndSeries.isLimitUpAt);
  assert.equal(facade.__test.buildFeatureTimeline, features.buildFeatureTimeline);

  const expectedTestKeys = [
    "equalWeightMarketTrend",
    "selectionExecutionNotes",
    "volumeReboundHoldAt",
    "VOLUME_REBOUND_HOLD",
    "buildFeatureTimeline",
    "featureSnapshot",
    "enhanceCurrentFeature",
    "isLimitUpAt",
    "replayStrategy",
    "resolvedOptions",
    "buildValidation",
    "lowerBoundPasses",
    "buildWalkForward",
    "meanClose",
    "volumeAverage",
    "averageRangePercentWindow",
    "seriesOf"
  ];
  assert.deepEqual(Object.keys(facade.__test), expectedTestKeys);

  // Veltkamp double-double prefix sum maintains mean accuracy even after huge magnitude offset
  const bars = [{ close: 1e12 }, { close: 10 }, { close: 20 }, { close: 30 }, { close: -1e12 }];
  assert.equal(facade.__test.meanClose(bars, 3, 3), 20);
});

test("Task 3: services/market-providers.cjs & sector-providers.cjs preserve 135-key services contract, VM clock pinning, and _backtest setter hooks", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_NOW });
  const services = require("./services.cjs");
  const snapshot = JSON.parse(fs.readFileSync(path.join(__dirname, "services-contract-snapshot.json"), "utf8"));

  const actualSignature = Object.keys(services).sort().map((key) => `${key}:${typeof services[key]}`);
  assert.equal(actualSignature.length, 135);
  assert.deepEqual(actualSignature, snapshot);

  const { loadServices } = require("../qa/service-fixture.cjs");
  const vmServices = loadServices(
    "module.exports.__probe = { today: todayInShanghai(), hasWholeMarket: typeof wholeMarketSnapshot === 'function', hasLane: Boolean(trendThsLane) };",
    { Date }
  );
  assert.equal(vmServices.__probe.today, "20261204");
  assert.equal(vmServices.__probe.hasWholeMarket, true);
  assert.equal(vmServices.__probe.hasLane, true);

  // Mutating _backtest hooks propagates directly to market-providers.cjs
  const backtestMod = require("./services/backtest.cjs");
  const providersMod = require("./services/market-providers.cjs");
  const origStop = backtestMod.chainShouldStop;
  const customStop = () => true;
  try {
    backtestMod.chainShouldStop = customStop;
    assert.equal(providersMod.chainShouldStop, customStop);
  } finally {
    backtestMod.chainShouldStop = origStop;
  }
  assert.equal(providersMod.chainShouldStop, origStop);
});

test("Task 4: main.cjs defers heavy modules via lazy literal-require getters and main/streams-and-watchers.cjs initializes streams on demand", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_NOW });
  const mainSource = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");

  // Top-level eager destructured requires for heavy feature modules must be gone; only lazy literal-require getters remain.
  const deferredModules = [
    "./custom-strategy-store.cjs",
    "./local-kv-sqlite.cjs",
    "./review-service.cjs",
    "./trend-screener-service.cjs",
    "./trend-screener-adapter.cjs",
    "./review-window.cjs",
    "./ths-web-view.cjs",
    "./ai-service.cjs",
    "./stock-profile.cjs",
    "./ai-frameworks.cjs",
    "./review-skills.cjs",
    "./ai-profile-store.cjs",
    "./ai-client.cjs",
    "./stock-agent.cjs",
    "./data-backup.cjs",
    "./stock-agent-tools.cjs",
    "./f10-research.cjs",
    "./portfolio-backtest.cjs",
    "./news-service.cjs",
    "./main/streams-and-watchers.cjs"
  ];
  for (const spec of deferredModules) {
    const escaped = spec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert.match(
      mainSource,
      new RegExp(`\\|\\|=\\s*require\\(["']${escaped}["']\\)`),
      `${spec} must be loaded via a lazy ||= require("${spec}") getter`
    );
    assert.doesNotMatch(
      mainSource,
      new RegExp(`^const\\s+\\{[^}]+\\}\\s*=\\s*require\\(["']${escaped}["']\\);`, "m"),
      `${spec} must not be eagerly required at main.cjs top level`
    );
  }

  // Evaluate reviewWindows lazy proxy snippet from main.cjs to verify cold non-loading and stable getWebContents identity
  const rwStart = mainSource.indexOf("let _reviewWindowMod;");
  const rwEnd = mainSource.indexOf("\nlet _thsWebViewMod;", rwStart);
  assert.ok(rwStart > 0 && rwEnd > rwStart);
  let loadedReviewMod = 0;
  let appliedZoom = null;
  const rwCtx = {
    path,
    __dirname,
    process: { env: {} },
    BrowserWindow: function FakeWin() {},
    screen: {},
    app: { isPackaged: false, getPath: () => "/tmp" },
    shell: { openExternal: () => {} },
    debugLog: () => {},
    restoredProfilePendingRestart: false,
    restoreInProgress: false,
    require: (id) => {
      assert.equal(id, "./review-window.cjs");
      loadedReviewMod += 1;
      return {
        createReviewWindowManager: () => ({
          getWebContents: () => "live-review-contents",
          setZoomFactor: (z) => { appliedZoom = z; return true; },
          closeWindow: () => true,
          broadcastTheme: () => true,
          open: async () => ({ ok: true })
        })
      };
    }
  };
  vm.runInNewContext(`${mainSource.slice(rwStart, rwEnd)}\nthis.rw = reviewWindows;`, rwCtx);
  const stableGetWebContents = rwCtx.rw.getWebContents;
  assert.equal(stableGetWebContents(), undefined);
  assert.equal(rwCtx.rw.broadcastTheme("dark"), false);
  assert.equal(rwCtx.rw.closeWindow(), false);
  assert.equal(rwCtx.rw.setZoomFactor(1.25), true);
  assert.equal(loadedReviewMod, 0, "cold getWebContents/broadcastTheme/closeWindow/setZoomFactor must not load ./review-window.cjs");

  // Opening initializes manager once, preserves getWebContents reference identity, and forwards pending zoom factor
  void rwCtx.rw.open();
  assert.equal(loadedReviewMod, 1);
  assert.equal(rwCtx.rw.getWebContents, stableGetWebContents);
  assert.equal(rwCtx.rw.getWebContents(), "live-review-contents");
  assert.equal(appliedZoom, 1.25);

  // Verify electron/main/streams-and-watchers.cjs helpers and lazy lifecycle
  const {
    createMainStreamsAndWatchers,
    buildChartSecurity,
    marketStreamLive
  } = require("./main/streams-and-watchers.cjs");

  assert.deepEqual(buildChartSecurity("600519", "贵州茅台"), {
    code: "600519",
    name: "贵州茅台",
    secid: "1.600519",
    assetType: "stock"
  });
  assert.deepEqual(buildChartSecurity("159915", "创业板ETF"), {
    code: "159915",
    name: "创业板ETF",
    secid: "0.159915",
    assetType: "etf"
  });
  assert.deepEqual(buildChartSecurity("113050", "南银转债"), {
    code: "113050",
    name: "南银转债",
    secid: "1.113050",
    assetType: "convertibleBond"
  });

  // PINNED_NOW is Friday 2026-12-04 14:30 BJT -> stream is live; lunch 12:00 BJT -> stream is idle
  assert.equal(marketStreamLive(PINNED_NOW), true);
  assert.equal(marketStreamLive(Date.parse("2026-12-04T04:00:00.000Z")), false);

  const hub = createMainStreamsAndWatchers({
    readJson: () => null,
    writeJson: (_k, v) => v,
    getChart: async () => ({ rows: [] }),
    loadStoredWatchlist: () => [],
    loadStoredHoldings: () => [],
    getIndexBoard: async () => ({ items: [] }),
    showSystemNotification: () => ({ shown: true }),
    pollIndexQuotes: async () => [],
    readLimitSeals: async () => new Map(),
    getQuoteSnapshot: async () => ({ quote: null }),
    settingsForService: () => ({}),
    redactRuntimeText: (s) => String(s || "")
  });

  // No-op before sync/use; shutdown does not throw or construct unused streams
  hub.pauseIndexStream();
  hub.intervalReminders.tick();
  hub.intervalReminders.stop();
  hub.shutdown();

  // Lazy singletons return identical instance across repeated calls
  assert.equal(hub.rssFeeds(), hub.rssFeeds());
  assert.equal(hub.alertRules(), hub.alertRules());
  assert.equal(hub.decisionSignals(), hub.decisionSignals());
  hub.shutdown();
});
