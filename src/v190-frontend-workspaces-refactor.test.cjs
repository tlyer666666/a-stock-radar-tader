"use strict";

const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const React = require("react");

const { registerTypeScript } = require("../qa/register-typescript.cjs");
const { createHookHarness, walk, text, find } = require("../qa/research-hook-harness.cjs");
const { resetSafeStorageCache } = (() => {
  const restoreBoot = registerTypeScript();
  const safeStorage = require("./safeStorage.ts");
  restoreBoot();
  return safeStorage;
})();

const restoreTs = registerTypeScript();
after(() => {
  restoreTs();
});

const PINNED_NOW_ISO = "2026-12-16T02:30:00.000Z";

function withMockBrowserEnv(overrides, run) {
  const prevWindow = global.window;
  const prevDocument = global.document;
  const prevNavigator = global.navigator;
  const prevLocalStorage = global.localStorage;
  const prevSessionStorage = global.sessionStorage;

  const localStore = new Map();
  const sessionStore = new Map();
  const listeners = new Map();

  const makeStorage = (backing) => ({
    getItem: (key) => (backing.has(key) ? backing.get(key) : null),
    setItem: (key, value) => {
      backing.set(String(key), String(value));
    },
    removeItem: (key) => {
      backing.delete(String(key));
    },
    clear: () => {
      backing.clear();
    }
  });

  const localStorageMock = makeStorage(localStore);
  const sessionStorageMock = makeStorage(sessionStore);

  const documentMock = {
    hidden: false,
    documentElement: { dataset: {}, style: {} },
    querySelector: () => null,
    addEventListener() {},
    removeEventListener() {},
    ...(overrides?.document || {})
  };

  const windowMock = {
    localStorage: localStorageMock,
    sessionStorage: sessionStorageMock,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener(type, handler) {
      const list = listeners.get(type) || [];
      list.push(handler);
      listeners.set(type, list);
    },
    removeEventListener(type, handler) {
      const list = listeners.get(type) || [];
      listeners.set(
        type,
        list.filter((item) => item !== handler)
      );
    },
    dispatchEvent(event) {
      for (const handler of listeners.get(event.type) || []) {
        handler(event);
      }
      return true;
    },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    stockApi: {},
    ...(overrides?.window || {})
  };

  resetSafeStorageCache();
  global.localStorage = localStorageMock;
  global.sessionStorage = sessionStorageMock;
  global.document = documentMock;
  global.window = windowMock;
  Object.defineProperty(global, "navigator", {
    value: { onLine: true, ...(overrides?.navigator || {}) },
    configurable: true
  });

  const finish = () => {
    resetSafeStorageCache();
    if (prevWindow === undefined) delete global.window;
    else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document;
    else global.document = prevDocument;
    if (prevNavigator === undefined) delete global.navigator;
    else Object.defineProperty(global, "navigator", { value: prevNavigator, configurable: true });
    if (prevLocalStorage === undefined) delete global.localStorage;
    else global.localStorage = prevLocalStorage;
    if (prevSessionStorage === undefined) delete global.sessionStorage;
    else global.sessionStorage = prevSessionStorage;
  };

  try {
    const result = run({ localStore, sessionStore, listeners, windowMock, documentMock });
    if (result && typeof result.then === "function") {
      return result.finally(finish);
    }
    finish();
    return result;
  } catch (err) {
    finish();
    throw err;
  }
}

test("1. Collections split isolates FavoritesView, WatchlistView, and HoldingsView route chunks while keeping HoldingsView useId-free", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(PINNED_NOW_ISO) });

  const favMod = require("./features/collections/FavoritesView.tsx");
  const watchMod = require("./features/collections/WatchlistView.tsx");
  const colMod = require("./features/collections/CollectionViews.tsx");

  assert.equal(colMod.FavoritesView, favMod.FavoritesView);
  assert.equal(colMod.WatchlistView, watchMod.WatchlistView);
  assert.equal(colMod.sortFavoriteItems, favMod.sortFavoriteItems);
  assert.equal(colMod.buildQuickVolatilityMonitorConfig, favMod.buildQuickVolatilityMonitorConfig);

  const quickCfg = favMod.buildQuickVolatilityMonitorConfig(3);
  assert.equal(quickCfg.enabled, true);
  assert.equal(quickCfg.mode, "any");
  assert.equal(quickCfg.cooldownMinutes, 30);
  assert.deepEqual(
    quickCfg.conditions.map((item) => `${item.field}:${item.operator}:${item.value}`),
    ["changePct:gte:3", "changePct:lte:-3"]
  );

  const changeMap = { "600519": 1.8, "000001": 4.2 };
  const sorted = favMod.sortFavoriteItems(
    [
      { code: "600519", name: "贵州茅台", secid: "1.600519", createdAt: "2026-12-10T01:00:00Z" },
      { code: "000001", name: "平安银行", secid: "0.000001", createdAt: "2026-12-12T01:00:00Z" }
    ],
    "gain",
    (code) => changeMap[code] ?? null
  );
  assert.deepEqual(
    sorted.map((item) => item.code),
    ["000001", "600519"]
  );

  const routesSrc = fs.readFileSync(path.join(__dirname, "components/AppWorkspaceRoutes.tsx"), "utf8");
  assert.match(routesSrc, /import\("\.\.\/features\/collections\/FavoritesView"\)\.then\(module => \(\{ default: memo\(module\.FavoritesView\) \}\)\)/);
  assert.match(routesSrc, /import\("\.\.\/features\/collections\/CollectionViews"\)\.then\(module => \(\{ default: memo\(module\.HoldingsView\) \}\)\)/);
  assert.match(routesSrc, /import\("\.\.\/features\/collections\/WatchlistView"\)\.then\(module => \(\{ default: memo\(module\.WatchlistView\) \}\)\)/);

  const appSrc = fs.readFileSync(path.join(__dirname, "App.tsx"), "utf8");
  assert.match(appSrc, /import\("\.\/features\/collections\/FavoritesView"\)/);
  assert.match(appSrc, /import\("\.\/features\/collections\/WatchlistView"\)/);

  // Verify HoldingsView renders without React.useId and exposes inline paper & entry controls in shallow tree
  withMockBrowserEnv({}, () => {
    const prevUseId = React.useId;
    const harness = createHookHarness(colMod.HoldingsView, {
      runEffects: false,
      props: {
        items: [{ code: "600519", name: "贵州茅台", secid: "1.600519", shares: 100, costPrice: 1500, createdAt: PINNED_NOW_ISO, updatedAt: PINNED_NOW_ISO }],
        settings: require("./domain/settings.ts").initialSettings,
        onSave: async () => true,
        onSaveSettings: async () => true,
        onOpen: () => {},
        onNavigateToView: () => {},
        paperMetrics: {
          equity: 205000,
          cash: 190000,
          openValue: 15000,
          openPnl: 500,
          openPnlPercent: 3.33,
          cumulativeRealizedPnl: 0,
          closedCount: 0,
          winCount: 0
        },
        paperPositions: [],
        onClosePaper: () => {},
        onOpenPaperSecurity: () => {}
      }
    });
    try {
      // Simulate 5-hook-only environment by ensuring HoldingsView module & sub-modules contain no useId usage
      for (const rel of [
        "features/collections/CollectionViews.tsx",
        "features/collections/useHoldingsQuotes.ts",
        "features/collections/holdingsPaperSection.tsx",
        "features/collections/holdingsEntrySection.tsx"
      ]) {
        const src = fs.readFileSync(path.join(__dirname, rel), "utf8");
        assert.doesNotMatch(src, /\buseId\b/, `${rel} must not use useId`);
      }
      harness.render();
      const renderedText = text(harness.tree);
      assert.match(renderedText, /贵州茅台/);
      assert.match(renderedText, /模拟盘概览|模拟盘|持仓/);
    } finally {
      React.useId = prevUseId;
      harness.dispose();
    }
  });
});

test("2. MarketWorkspace decomposition preserves model helpers, TrendChartPanel direct TimeShareChart child, and re-export contract", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(PINNED_NOW_ISO) });

  const modelMod = require("./features/market/marketWorkspaceModel.ts");
  const chartMod = require("./features/market/TrendChartPanel.tsx");
  const panelsMod = require("./features/market/MarketAnalysisPanels.tsx");
  const workspaceMod = require("./features/market/MarketWorkspace.tsx");

  assert.equal(workspaceMod.computeStockLimitPrices, modelMod.computeStockLimitPrices);
  assert.equal(workspaceMod.resolvePaperCloseAllHandler, modelMod.resolvePaperCloseAllHandler);
  assert.equal(workspaceMod.isSealWatchRelevant, modelMod.isSealWatchRelevant);
  assert.equal(workspaceMod.ema, chartMod.ema);
  assert.equal("TrendChartPanel" in workspaceMod, false, "MarketWorkspace must not pre-export TrendChartPanel so QA harnesses can append export { TrendChartPanel }");

  assert.deepEqual(
    modelMod.computeStockLimitPrices(
      { code: "600519", name: "贵州茅台", preClose: 10 },
      { code: "600519", name: "贵州茅台" },
      "股票"
    ),
    { up: 11, down: 9 }
  );
  assert.deepEqual(
    modelMod.computeStockLimitPrices(
      { code: "300750", name: "宁德时代", preClose: 10 },
      { code: "300750", name: "宁德时代" },
      "股票"
    ),
    { up: 12, down: 8 }
  );
  assert.equal(modelMod.sourceDisplayName({ id: "fuyao" }), "同花顺扶摇");

  const series = chartMod.ema([10, 11, 12, 13, 14], 3);
  assert.equal(series.length, 5);
  assert.ok(series[4] > series[0]);

  const bars = Array.from({ length: 20 }, (_, idx) => ({
    date: `2026-11-${String(idx + 1).padStart(2, "0")}`,
    open: 10 + idx * 0.1,
    high: 10.3 + idx * 0.1,
    low: 9.8 + idx * 0.1,
    close: 10.1 + idx * 0.1,
    volume: 100000 + idx * 1000
  }));
  const macdSeries = chartMod.fullIndicatorSeries(bars, "MACD");
  const kdjSeries = chartMod.fullIndicatorSeries(bars, "KDJ");
  const rsiSeries = chartMod.fullIndicatorSeries(bars, "RSI");
  assert.equal(macdSeries.series[0].values.length, 20);
  assert.equal(kdjSeries.series[0].values.length, 20);
  assert.equal(rsiSeries.series[0].values.length, 20);

  assert.equal(typeof panelsMod.LimitPoolWorkspaceView, "function");
  assert.equal(typeof panelsMod.FirstBoardQualityPanel, "function");
  assert.equal(typeof panelsMod.HistoricalStatsPanel, "function");

  const TimeShareChart = require("./features/market/TimeShareChart.tsx").default;
  await withMockBrowserEnv(
    {
      window: {
        stockApi: {
          getChart: async () => ({
            preClose: 11.8,
            rows: [
              { date: "2026-12-16 09:30", close: 11.9, average: 11.9, volume: 1000, amount: 1190000 },
              { date: "2026-12-16 09:31", close: 12.0, average: 11.95, volume: 1200, amount: 1440000 }
            ]
          })
        }
      }
    },
    async () => {
      const chartHarness = createHookHarness(chartMod.TrendChartPanel, {
        props: {
          dailyHistory: bars,
          security: { code: "600519", name: "贵州茅台", secid: "1.600519", assetType: "stock" },
          live: false
        }
      });
      try {
        chartHarness.render();
        await chartHarness.flush();
        const timeShareEl = walk(chartHarness.tree).find((node) => node.type === TimeShareChart);
        assert.ok(timeShareEl, "TrendChartPanel must render TimeShareChart as a direct child element");
      } finally {
        chartHarness.dispose();
      }
    }
  );
});

test("3. TodayCockpitView decomposition preserves quote caps, plain section renderers, and positional indexOf contracts", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(PINNED_NOW_ISO) });

  const syncMod = require("./features/cockpit/useCockpitDataSync.ts");
  const heroMod = require("./features/cockpit/cockpitHeroSection.tsx");
  const preopenMod = require("./features/cockpit/cockpitPreopenSection.tsx");
  const intradayMod = require("./features/cockpit/cockpitIntradaySection.tsx");
  const aftercloseMod = require("./features/cockpit/cockpitAftercloseSection.tsx");

  assert.equal(syncMod.COCKPIT_BATCH_QUOTE_CAP, 160);
  assert.equal(syncMod.COCKPIT_SINGLE_QUOTE_CAP, 28);
  const extractedQuote = syncMod.extractCockpitQuote({
    quote: { code: "600519", name: "贵州茅台", latest: 18.56, changePct: 3.45, preClose: 17.94, high: 18.8, low: 17.9 }
  });
  assert.equal(extractedQuote.code, "600519");
  assert.equal(extractedQuote.price, 18.56);
  assert.equal(extractedQuote.changePct, 3.45);
  assert.equal(extractedQuote.prevClose, 17.94);
  assert.equal(extractedQuote.high, 18.8);
  assert.equal(extractedQuote.low, 17.9);

  assert.equal(typeof heroMod.renderCockpitHeroSection, "function");
  assert.equal(typeof preopenMod.renderCockpitPreopenGrid, "function");
  assert.equal(typeof intradayMod.renderCockpitIntradayGrid, "function");
  assert.equal(typeof aftercloseMod.renderCockpitAftercloseGrid, "function");

  const cockpitSrc = fs.readFileSync(path.join(__dirname, "features/cockpit/TodayCockpitView.tsx"), "utf8");
  const orderedTokens = [
    'aria-label="主要指数"',
    "cockpit-market-split",
    "<HotSectorBoardCard",
    "<StockLeaderboardCard",
    "<MarketFundFlowCard",
    'aria-label="今日大盘"'
  ];
  let prevIdx = -1;
  for (const token of orderedTokens) {
    const idx = cockpitSrc.indexOf(token);
    assert.ok(idx > prevIdx, `Expected "${token}" after index ${prevIdx} in TodayCockpitView.tsx (found ${idx})`);
    prevIdx = idx;
  }
});

test("4. Extracted App hooks manage toast queue, compare/recent stocks, global shortcuts, and workspace navigation events", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(PINNED_NOW_ISO) });

  const toastMod = require("./hooks/useToastQueue.ts");
  const compareMod = require("./hooks/useCompareAndRecentStocks.ts");
  const shortcutsMod = require("./hooks/useGlobalWorkspaceShortcuts.ts");
  const navEventsMod = require("./hooks/useWorkspaceNavigationEvents.ts");

  assert.equal(toastMod.classifyToastTone("保存失败：网络不可用"), "error");
  assert.equal(toastMod.classifyToastTone("已开启隐私脱敏"), "warn");
  assert.equal(toastMod.classifyToastTone("已加入自选"), "info");

  const candidates = compareMod.buildCompareCandidates({
    payloadSecurity: { code: "600519", name: "贵州茅台", secid: "1.600519", assetType: "stock" },
    limitUps: [{ code: "000001", name: "平安银行", secid: "0.000001" }],
    holdings: [{ code: "600519", name: "贵州茅台", secid: "1.600519" }],
    favoriteItems: [{ code: "159915", name: "创业板ETF", secid: "0.159915", assetType: "etf" }],
    observationItems: []
  });
  assert.deepEqual(
    candidates.map((item) => item.code),
    ["600519", "000001", "159915"]
  );

  const picks = compareMod.buildQuickPicks({
    recentStocks: [{ code: "600519", name: "贵州茅台", secid: "1.600519" }],
    holdings: [{ code: "600519", name: "贵州茅台", secid: "1.600519" }],
    favoriteItems: [{ code: "000001", name: "平安银行", secid: "0.000001" }],
    holdingCodeSet: new Set(["600519"]),
    favoriteCodes: new Set(["000001"])
  });
  assert.deepEqual(
    picks.map((entry) => `${entry.security.code}:${entry.badge}`),
    ["600519:最近·持仓", "000001:自选"]
  );

  withMockBrowserEnv({}, ({ listeners, localStore, sessionStore, windowMock }) => {
    const navigatedViews = [];
    const backtestCalls = [];
    let paletteOpen = false;
    let currentView = "cockpit";

    function HookHost() {
      const toast = toastMod.useToastQueue();
      shortcutsMod.useGlobalWorkspaceShortcuts({
        masterLocked: false,
        setView: (next) => {
          currentView = typeof next === "function" ? next(currentView) : next;
        },
        setPaletteOpen: (next) => {
          paletteOpen = typeof next === "function" ? next(paletteOpen) : next;
        },
        showToast: toast.showToast
      });
      const compare = compareMod.useCompareAndRecentStocks({
        payload: {
          security: { code: "600519", name: "贵州茅台", secid: "1.600519", assetType: "stock" },
          quote: { name: "贵州茅台", latest: 1520 }
        },
        limitUps: [],
        holdings: [],
        favoriteItems: [],
        observationItems: [],
        holdingCodeSet: new Set(),
        favoriteCodes: new Set(),
        onNavigateCompare: () => {
          navigatedViews.push("compare");
        },
        showToast: toast.showToast
      });
      const navRef = React.useRef({
        navigateTo: (next) => navigatedViews.push(next),
        openBacktest: (_sec, req) => backtestCalls.push(req || null),
        openLeaderboard: () => navigatedViews.push("leaderboard"),
        setBacktestCenterMode: (mode) => navigatedViews.push(`mode:${mode}`),
        holdings: [{ code: "600519", name: "贵州茅台", secid: "1.600519" }],
        favoriteItems: []
      });
      navEventsMod.useWorkspaceNavigationEvents(navRef);
      return React.createElement(
        "div",
        { "data-recent-count": compare.recentStocks.length, "data-compare-count": compare.compareCodes.size },
        toastMod.renderAppToastStack({
          toasts: toast.toasts,
          dismissToast: toast.dismissToast,
          pauseToastTimers: toast.pauseToastTimers,
          resumeToastTimers: toast.resumeToastTimers,
          onNavigate: (v) => navigatedViews.push(v)
        }),
        React.createElement("button", {
          type: "button",
          "data-add-compare": true,
          onClick: () => compare.handleAddToCompare({ code: "000001", name: "平安银行", secid: "0.000001" })
        })
      );
    }

    const harness = createHookHarness(HookHost);
    try {
      harness.render();
      harness.render();
      assert.equal(harness.tree.props["data-recent-count"], 1);

      // Add to compare triggers toast with action button
      const addBtn = find(harness.tree, (node) => node.props?.["data-add-compare"]);
      addBtn.props.onClick();
      harness.render();
      assert.equal(harness.tree.props["data-compare-count"], 1);
      assert.match(text(harness.tree), /加入多股对比/);

      const actionBtn = find(harness.tree, (node) => node.props?.className === "toast-action-btn");
      actionBtn.props.onClick();
      harness.render();
      assert.ok(navigatedViews.includes("compare"));

      // Global shortcuts: Cmd+3 -> favorites, Cmd+K -> toggle palette, Cmd+= -> scale 110%
      assert.ok((listeners.get("keydown") || []).length >= 1);
      windowMock.dispatchEvent({ type: "keydown", key: "3", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, preventDefault() {} });
      assert.equal(currentView, "favorites");
      windowMock.dispatchEvent({ type: "keydown", key: "k", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, preventDefault() {} });
      assert.equal(paletteOpen, true);
      windowMock.dispatchEvent({ type: "keydown", key: "=", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, preventDefault() {} });
      assert.equal(localStore.get("a-stock-radar:ui-scale:v1"), "110");

      // Cross-workspace navigation event with sessionStorage handoff
      windowMock.dispatchEvent({
        type: navEventsMod.WORKSPACE_NAVIGATE_EVENT,
        detail: {
          view: "backtest",
          backtestMode: "portfolio",
          strategyIds: ["leader_pullback"],
          strategyName: "龙头回踩"
        }
      });
      assert.equal(backtestCalls.length, 1);
      assert.equal(backtestCalls[0].strategyId, "leader_pullback");
      assert.deepEqual(
        backtestCalls[0].securities.map((item) => item.code),
        ["600519"]
      );
      assert.equal(JSON.parse(sessionStore.get(navEventsMod.PENDING_BACKTEST_INTENT_KEY)).strategyName, "龙头回踩");
    } finally {
      harness.dispose();
    }
  });
});

test("5. Unified quote merge, IPC bridge typing without unknown casts, and modular file line budgets stay intact", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(PINNED_NOW_ISO) });

  const { mergeIncomingQuoteFields } = require("./domain/quoteMerge.ts");
  const { applyIndexTick } = require("./features/cockpit/indexBoardModel.ts");

  const mergedResult = mergeIncomingQuoteFields(
    { latest: 15.2, preClose: 15.0, changePercent: 1.33, volume: 85000 },
    { latest: null, preClose: null, changePercent: null, volume: 92000 }
  );
  assert.equal(mergedResult.changed, true);
  assert.equal(mergedResult.merged.latest, 15.2);
  assert.equal(mergedResult.merged.preClose, 15.0);
  assert.equal(mergedResult.merged.changePercent, 1.33);
  assert.equal(mergedResult.merged.volume, 92000);

  const tickedSnapshot = applyIndexTick(
    {
      tradingDate: "2026-12-16",
      updatedAt: PINNED_NOW_ISO,
      indices: [
        {
          code: "000001",
          name: "上证指数",
          secid: "1.000001",
          latest: 3350,
          change: 12.5,
          changePct: 0.37,
          open: 3340,
          high: 3358,
          low: 3335,
          preClose: 3337.5,
          amount: 420000000000,
          up: 3100,
          down: 1800,
          flat: 120,
          date: "2026-12-16",
          time: "10:29:55",
          trend: [3340, 3350]
        }
      ],
      totals: null
    },
    {
      quotes: [{ code: "000001", latest: 3352, change: null, changePct: null, time: "10:30:00", date: "2026-12-16" }]
    }
  );
  assert.equal(tickedSnapshot.indices[0].latest, 3352);
  assert.equal(tickedSnapshot.indices[0].changePct, 0.37);
  assert.deepEqual(tickedSnapshot.indices[0].trend, [3340, 3352]);

  // Verify bridge cast removal across typed IPC consumers
  for (const rel of [
    "SectorExplorerPanel.tsx",
    "features/dashboard/LimitEcologyPanel.tsx",
    "features/market/StockDragonTigerPanel.tsx",
    "features/t-assistant/useTAssistant.ts",
    "features/collections/CollectionViews.tsx",
    "features/collections/WatchlistView.tsx",
    "features/collections/useHoldingsQuotes.ts",
    "features/cockpit/TodayCockpitView.tsx",
    "features/cockpit/useCockpitDataSync.ts"
  ]) {
    const src = fs.readFileSync(path.join(__dirname, rel), "utf8");
    assert.doesNotMatch(src, /as unknown as/, `${rel} must use typed IPC contracts instead of 'as unknown as' bridge casts`);
  }

  // Verify modular line-count reductions (>50% reductions on Collections, MarketWorkspace, TodayCockpitView, plus App hooks)
  const budgets = [
    ["features/collections/CollectionViews.tsx", 1200],
    ["features/market/MarketWorkspace.tsx", 1500],
    ["features/cockpit/TodayCockpitView.tsx", 1150],
    ["App.tsx", 1350]
  ];
  for (const [rel, maxLines] of budgets) {
    const lines = fs.readFileSync(path.join(__dirname, rel), "utf8").split("\n").length;
    assert.ok(lines <= maxLines, `Expected ${rel} <= ${maxLines} lines after refactor (got ${lines})`);
  }
});
