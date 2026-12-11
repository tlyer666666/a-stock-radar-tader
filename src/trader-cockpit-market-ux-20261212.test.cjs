"use strict";

const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { registerTypeScript } = require("../qa/register-typescript.cjs");
const { createHookHarness, find, walk, text } = require("../qa/research-hook-harness.cjs");

const previousCssLoader = require.extensions[".css"];
require.extensions[".css"] = () => {};
let restoreTypeScript;

let renderAppHeaderBar;
let LimitUpPoolModule;
let FailedBoardsModule;
let TodayCockpitView;
let StockPeersPanel;
let MultiStockCompareView;
let EtfView;
let BondModule;
let AppModule;

before(() => {
  restoreTypeScript = registerTypeScript();
  ({ renderAppHeaderBar } = require("./components/AppHeaderBar.tsx"));
  LimitUpPoolModule = require("./features/dashboard/LimitUpPool.tsx");
  FailedBoardsModule = require("./features/dashboard/PreviousLimitUpFailedBoards.tsx");
  TodayCockpitView = require("./features/cockpit/TodayCockpitView.tsx").default;
  StockPeersPanel = require("./features/market/StockPeersPanel.tsx").default;
  MultiStockCompareView = require("./features/market/MultiStockCompareView.tsx").default;
  EtfView = require("./features/etf/EtfView.tsx").default;
  BondModule = require("./features/bonds/ConvertibleBondView.tsx");
  AppModule = require("./App.tsx");
});

after(() => {
  restoreTypeScript?.();
  if (previousCssLoader) require.extensions[".css"] = previousCssLoader;
  else delete require.extensions[".css"];
});

const PINNED_NOW = new Date("2026-12-11T06:30:00.000Z");

function makeHeaderProps(overrides = {}) {
  return {
    workspaceLabel: "今日驾驶舱",
    view: "cockpit",
    dashboardMode: "pool",
    researchView: false,
    live: true,
    onToggleLive() {},
    loading: false,
    payload: {
      security: { code: "600519", name: "贵州茅台", secid: "1.600519", assetType: "stock" },
      quote: { code: "600519", name: "贵州茅台", latest: 1510 }
    },
    onRefreshAnalysis() {},
    settings: { theme: "dark", newsVoiceAlert: false },
    onSetTheme() {},
    onToggleNewsVoice() {},
    onOpenPalette() {},
    privacyMask: false,
    onTogglePrivacyMask() {},
    query: "",
    setQuery() {},
    suggestions: [],
    setSuggestions() {},
    searching: false,
    setSearching() {},
    searchError: "",
    setSearchError() {},
    searchComplete: false,
    setSearchComplete() {},
    searchComposing: false,
    setSearchComposing() {},
    searchComposingRef: { current: false },
    searchEditVersion: { current: 0 },
    searchRequestId: { current: 0 },
    searchTimer: { current: undefined },
    searchBoxRef: { current: null },
    onSearchSubmit(e) { e?.preventDefault?.(); },
    onFetchSuggestions() {},
    onSelectSuggestion() {},
    copilotRef: { current: null },
    copilotOpen: false,
    setCopilotOpen() {},
    copilotPhase: { id: "intraday", label: "盘中实时", tip: "聚焦异动" },
    copilotAlerts: [],
    onCopilotSelect() {},
    holdingsCount: 1,
    favoritesCount: 1,
    awaitingNotesCount: 0,
    tItemsCount: 0,
    onNavigateView() {},
    hasMonitorAlerts: false,
    onClearMonitorAlerts() {},
    searchFocused: true,
    onSearchFocusChange() {},
    activeSuggestionIndex: 0,
    onActiveSuggestionIndexChange() {},
    quickPicks: [
      { security: { code: "600519", name: "贵州茅台", secid: "1.600519", assetType: "stock" }, badge: "最近 · 持仓" },
      { security: { code: "300750", name: "宁德时代", secid: "0.300750", assetType: "stock" }, badge: "自选" }
    ],
    holdingCodes: new Set(["600519"]),
    favoriteCodes: new Set(["300750"]),
    onResumeAnalysis() {},
    ...overrides
  };
}

test("1. AppHeaderBar surfaces empty-query quick picks on focus and 1-click resume button outside analysis view", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_NOW });
  const html = renderToStaticMarkup(renderAppHeaderBar(makeHeaderProps()));
  assert.match(html, /class="suggestions security-quick-picks"[^>]*id="global-security-suggestions"/);
  assert.match(html, /最近浏览 · 持仓速选/);
  assert.match(html, /最近 · 持仓/);
  assert.match(html, /class="secondary-btn recent-stock-resume-btn"[\s\S]*回到 贵州茅台/);

  // Inside individual stock analysis view, the redundant "回到 贵州茅台" button hides cleanly
  const inAnalysisHtml = renderToStaticMarkup(
    renderAppHeaderBar(makeHeaderProps({ view: "dashboard", dashboardMode: "analysis", searchFocused: false }))
  );
  assert.doesNotMatch(inAnalysisHtml, /recent-stock-resume-btn/);
  assert.doesNotMatch(inAnalysisHtml, /security-quick-picks/);
});

test("2. LimitUpPool aggregates hot limit-up sectors (>=2 stocks) and forwards full visibleQueue on stock open", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_NOW });
  const { summarizeHotLimitIndustries, default: LimitUpPool } = LimitUpPoolModule;
  const rows = [
    { code: "300308", name: "中际旭创", secid: "0.300308", industry: "光模块", latest: 132, changePct: 20, consecutiveBoards: 2 },
    { code: "300502", name: "新易盛", secid: "0.300502", industry: "光模块", latest: 115, changePct: 20, consecutiveBoards: 1 },
    { code: "688981", name: "中芯国际", secid: "1.688981", industry: "半导体", latest: 92, changePct: 20, consecutiveBoards: 1 },
    { code: "603501", name: "韦尔股份", secid: "1.603501", industry: "半导体", latest: 108, changePct: 10, consecutiveBoards: 1 },
    { code: "600519", name: "贵州茅台", secid: "1.600519", industry: "白酒", latest: 1550, changePct: 10, consecutiveBoards: 1 },
    { code: "000001", name: "未分类样本", secid: "0.000001", industry: "未分类", latest: 11, changePct: 10, consecutiveBoards: 1 }
  ];
  const hot = summarizeHotLimitIndustries(rows);
  assert.deepEqual(hot, [
    { industry: "半导体", count: 2 },
    { industry: "光模块", count: 2 }
  ]);

  const prevWindow = global.window;
  const prevRO = global.ResizeObserver;
  const prevLayout = React.useLayoutEffect;
  React.useLayoutEffect = (...args) => React.useEffect(...args);
  global.window = {
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout: () => 1,
    clearTimeout() {},
    addEventListener() {},
    removeEventListener() {}
  };
  global.ResizeObserver = class { observe() {} disconnect() {} };

  const opened = [];
  const Component = LimitUpPool.type || LimitUpPool;
  const harness = createHookHarness(Component, {
    props: {
      items: rows,
      meta: { dataDate: "2026-12-11" },
      live: false,
      onOpen: (stock, queue) => opened.push({ stock, queue }),
      onAdd() {}
    }
  });
  try {
    harness.render();
    const html = renderToStaticMarkup(harness.tree);
    assert.match(html, /class="limit-pool-hot-sectors"/);
    assert.match(html, /涨停风口/);
    assert.match(html, /光模块/);

    // Click hot sector pill -> filters table to 光模块 (2 stocks)
    const opticalBtn = walk(harness.tree).find(
      n => n.type === "button" && text(n).includes("光模块")
    );
    assert.ok(opticalBtn, "hot sector pill button for 光模块 should exist");
    opticalBtn.props.onClick();
    harness.render();

    const openLink = walk(harness.tree).find(
      n => n.type === "button" && n.props?.className === "limit-stock-link" && text(n) === "中际旭创"
    );
    assert.ok(openLink, "filtered stock link should exist");
    openLink.props.onClick();
    assert.equal(opened.length, 1);
    assert.equal(opened[0].stock.code, "300308");
    assert.deepEqual(opened[0].queue.map(s => s.code), ["300308", "300502"]);
  } finally {
    harness.dispose();
    React.useLayoutEffect = prevLayout;
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
    if (prevRO === undefined) delete global.ResizeObserver; else global.ResizeObserver = prevRO;
  }
});

test("3. PreviousLimitUpFailedBoards provides trader reception slices, red/green summary, and 1-click stock link with queue", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_NOW });
  const { matchesFailedBoardSlice, default: PreviousLimitUpFailedBoards } = FailedBoardsModule;
  assert.equal(matchesFailedBoardSlice({ changePct: 4.2, consecutiveBoards: 1 }, "strong-hold"), true);
  assert.equal(matchesFailedBoardSlice({ changePct: 2.9, consecutiveBoards: 1 }, "strong-hold"), false);
  assert.equal(matchesFailedBoardSlice({ changePct: -3.1, consecutiveBoards: 1 }, "underwater"), true);
  assert.equal(matchesFailedBoardSlice({ changePct: 1.0, consecutiveBoards: 3 }, "multi-board"), true);

  const daySnapshot = {
    date: "2026-12-11",
    status: "ready",
    source: { providers: ["ths_public_open_limit"], requestedDate: "2026-12-11", sourceLatestDate: "2026-12-11", fetchedAt: "2026-12-11T06:25:00.000Z" },
    rows: [
      { code: "600001", name: "强承接股", industry: "算力", consecutiveBoards: 2, firstSealTime: "09:35:00", lastSealTime: "10:12:00", openBoardCount: 2, latest: 15.6, changePct: 5.2, amount: 8.4e8, turnover: 18.2 },
      { code: "600002", name: "核按钮股", industry: "消费", consecutiveBoards: 1, firstSealTime: "09:42:00", lastSealTime: "09:45:00", openBoardCount: 4, latest: 9.1, changePct: -4.8, amount: 5.1e8, turnover: 24.5 }
    ]
  };
  const cache = {
    latestResponse: { status: "ready", currentDate: "2026-12-11", previousDate: "2026-12-10", rows: [], previousLimitUpRows: [], failedBoardDays: [daySnapshot], sources: {}, errors: {} },
    lastGoodSnapshot: null,
    lastGoodDailyDays: [daySnapshot],
    failureMessage: "",
    lastAttemptAt: "2026-12-11T06:25:00.000Z"
  };

  const opened = [];
  const harness = createHookHarness(PreviousLimitUpFailedBoards, {
    runEffects: false,
    props: {
      live: false,
      cache,
      onSnapshot() {},
      onOpen: (sec, queue) => opened.push({ sec, queue }),
      onAdd() {},
      isFavorite: () => false
    }
  });
  try {
    harness.render();
    const html = renderToStaticMarkup(harness.tree);
    assert.match(html, /红盘 1 \/ 翻绿 1/);
    assert.match(html, /class="puf-slice-pills"/);
    assert.match(html, /红盘承接 ≥3%/);
    assert.match(html, /水下大面 &lt;0%|水下大面 <0%/);

    const stockLink = walk(harness.tree).find(
      n => n.type === "button" && n.props?.className === "puf-stock-link" && text(n).includes("强承接股")
    );
    assert.ok(stockLink, "stock name/code should be a direct 1-click button");
    stockLink.props.onClick();
    assert.equal(opened.length, 1);
    assert.equal(opened[0].sec.code, "600001");
    assert.deepEqual(opened[0].queue.map(s => s.code), ["600002", "600001"]);
  } finally {
    harness.dispose();
  }
});

test("4. TodayCockpitView renders focus bar below IndexBoard, keeps MarketPulse below fund-flow contract, and provides sentinel role filters & expand toggles", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_NOW });
  const manyHoldings = Array.from({ length: 20 }, (_, idx) => {
    const code = "600" + String(100 + idx);
    return { code, name: `持仓样本${idx + 1}`, secid: `1.${code}`, costPrice: 10 + idx, shares: 1000 };
  });

  const intradayHtml = renderToStaticMarkup(
    React.createElement(TodayCockpitView, {
      phase: { id: "intraday", label: "盘中实时", tip: "测试盘中" },
      holdings: manyHoldings,
      favorites: [],
      watchlist: [],
      limitUps: [],
      notesApi: { store: { notes: [] } },
      tAssistant: { store: { items: [], trades: {} }, runtimes: {} },
      stockMonitors: { configs: {}, runtimes: {}, latestQuotes: {}, alerts: [] },
      copilotAlerts: [],
      live: false,
      isDefaultView: true,
      onToggleDefaultView() {},
      onOpenStock() {},
      onNavigate() {}
    })
  );

  // Focus bar sits directly below IndexBoard; MarketPulse remains below cockpit-market-split & MarketFundFlowCard
  const indexPos = intradayHtml.indexOf('aria-label="主要指数"');
  const focusPos = intradayHtml.indexOf('aria-label="驾驶舱焦点与区块快跳"');
  const personalPos = intradayHtml.indexOf('id="cockpit-sec-personal"');
  const boardsPos = intradayHtml.indexOf('id="cockpit-sec-boards"');
  const pulsePos = intradayHtml.indexOf('aria-label="今日大盘"');
  assert.ok(indexPos >= 0 && focusPos > indexPos, "Focus bar must render directly below IndexBoard");
  assert.ok(personalPos > focusPos && boardsPos > personalPos && pulsePos > boardsPos, "MarketPulse sits cleanly below market boards per contract");

  assert.match(intradayHtml, /全部视图/);
  assert.match(intradayHtml, /专注我的股/);
  assert.match(intradayHtml, /全市场盘面/);
  assert.match(intradayHtml, /aria-label="哨兵身份与信号筛选"/);
  assert.match(intradayHtml, /有信号/);
  assert.match(intradayHtml, /展开全部 20 只哨兵标的/);

  const preopenHtml = renderToStaticMarkup(
    React.createElement(TodayCockpitView, {
      phase: { id: "preopen", label: "盘前竞价", tip: "测试盘前" },
      holdings: manyHoldings,
      favorites: [],
      watchlist: [],
      limitUps: [],
      notesApi: { store: { notes: [] } },
      tAssistant: { store: { items: [], trades: {} }, runtimes: {} },
      stockMonitors: { configs: {}, runtimes: {}, latestQuotes: {}, alerts: [] },
      copilotAlerts: [],
      live: false,
      isDefaultView: true,
      onToggleDefaultView() {},
      onOpenStock() {},
      onNavigate() {}
    })
  );
  assert.match(preopenHtml, /展开全部 20 只实盘持仓/);
  assert.match(preopenHtml, /展开全部 20 只持仓与计划竞价/);
});

test("5. MultiStockCompareView highlights best metric cells + renders 1-click presets, and StockPeersPanel wires batch & row compare", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_NOW });
  const prevWindow = global.window;
  const prevLocal = global.localStorage;
  const prevSession = global.sessionStorage;
  const store = new Map();
  const mockStorage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: k => { store.delete(k); }
  };
  const mockSession = { getItem: () => null, setItem() {}, removeItem() {} };
  const payloads = {
    "600519": {
      security: { code: "600519", name: "贵州茅台", secid: "1.600519", assetType: "stock" },
      quote: { latest: 1520, changePct: 3.5, industry: "白酒" },
      history: [
        { date: "2026-12-04", close: 1430 },
        { date: "2026-12-05", close: 1440 },
        { date: "2026-12-08", close: 1455 },
        { date: "2026-12-09", close: 1470 },
        { date: "2026-12-10", close: 1468 },
        { date: "2026-12-11", close: 1520 }
      ],
      analysis: {
        mrs: 82,
        grade: "A",
        trendLabel: "多头主升",
        maBull: true,
        slopesUp: true,
        sectorScore: 76,
        rsSector: 2.4,
        historicalEdge: { sampleCount: 18, winRate5: 68.5, average5: 3.4, worstMdd5: -2.1 },
        historicalEdgePassed: true,
        tradePlan: { stopLoss: 1460, supportPrice: 1480 }
      }
    },
    "000858": {
      security: { code: "000858", name: "五粮液", secid: "0.000858", assetType: "stock" },
      quote: { latest: 138, changePct: 0.8, industry: "白酒" },
      history: [
        { date: "2026-12-04", close: 136.8 },
        { date: "2026-12-05", close: 137 },
        { date: "2026-12-08", close: 136.5 },
        { date: "2026-12-09", close: 137.2 },
        { date: "2026-12-10", close: 136.9 },
        { date: "2026-12-11", close: 138 }
      ],
      analysis: {
        mrs: 61,
        grade: "B",
        trendLabel: "震荡整理",
        maBull: false,
        slopesUp: false,
        sectorScore: 60,
        rsSector: -0.5,
        historicalEdge: { sampleCount: 14, winRate5: 52.0, average5: 1.1, worstMdd5: -3.2 },
        historicalEdgePassed: true,
        tradePlan: { stopLoss: 132, supportPrice: 134 }
      }
    }
  };
  store.set("a-stock-radar:compare-selection", JSON.stringify([
    { code: "600519", name: "贵州茅台", secid: "1.600519", assetType: "stock" },
    { code: "000858", name: "五粮液", secid: "0.000858", assetType: "stock" }
  ]));
  global.localStorage = mockStorage;
  global.sessionStorage = mockSession;
  global.window = {
    localStorage: mockStorage,
    sessionStorage: mockSession,
    stockApi: {
      analyze: async (sec) => payloads[sec.code],
      getStockPeers: async () => ({
        sectorCode: "881133",
        sectorName: "白酒",
        source: "同花顺",
        fetchedAt: "2026-12-11T06:25:00.000Z",
        rank: 1,
        total: 2,
        up: 2,
        down: 0,
        averageChangePct: 2.15,
        complete: true,
        members: [
          { rank: 1, code: "600519", name: "贵州茅台", secid: "1.600519", latest: 1520, changePct: 3.5, amount: 6.5e9, turnover: 0.8, isLimitUp: false },
          { rank: 2, code: "000858", name: "五粮液", secid: "0.000858", latest: 138, changePct: 0.8, amount: 2.8e9, turnover: 1.1, isLimitUp: false }
        ]
      })
    },
    setTimeout: () => 1,
    clearTimeout() {},
    addEventListener() {},
    removeEventListener() {}
  };

  const compareHarness = createHookHarness(MultiStockCompareView, {
    props: {
      candidates: [
        { code: "600519", name: "贵州茅台", secid: "1.600519", assetType: "stock" },
        { code: "000858", name: "五粮液", secid: "0.000858", assetType: "stock" }
      ],
      holdings: [{ code: "600519", name: "贵州茅台", secid: "1.600519", costPrice: 1450, shares: 100 }],
      favorites: [{ code: "000858", name: "五粮液", secid: "0.000858" }],
      live: false,
      onOpen() {}
    }
  });

  const peerBatchCalls = [];
  const peerSingleCalls = [];
  const PeerFn = StockPeersPanel.type || StockPeersPanel;
  const peersHarness = createHookHarness(PeerFn, {
    props: {
      code: "600519",
      selfName: "贵州茅台",
      sectorCode: "881133",
      sectorName: "白酒",
      live: false,
      compareCodes: new Set(["600519"]),
      onOpen() {},
      onAddToCompare: (sec) => peerSingleCalls.push(sec),
      onBatchCompare: (secs) => peerBatchCalls.push(secs)
    }
  });

  try {
    compareHarness.render();
    await compareHarness.flush();
    await compareHarness.flush();
    const compareHtml = renderToStaticMarkup(compareHarness.tree);
    assert.match(compareHtml, /对比我的持仓/);
    assert.match(compareHtml, /对比自选/);
    assert.match(compareHtml, /清空重选/);
    assert.equal((compareHtml.match(/class="compare-best-tag"[^>]*>最优<\/em>/g) || []).length, 5, "5 quantitative rows highlight the winner while leaving essential-metric rows untouched");
    assert.doesNotMatch(compareHtml, /compare-essential-metric is-best/);

    peersHarness.render();
    await peersHarness.flush();
    await peersHarness.flush();
    const peersHtml = renderToStaticMarkup(peersHarness.tree);
    assert.match(peersHtml, /对比行业前4/);
    assert.match(peersHtml, /\+对比/);

    const batchBtn = walk(peersHarness.tree).find(n => n.type === "button" && text(n).includes("对比行业前4"));
    batchBtn.props.onClick();
    assert.equal(peerBatchCalls.length, 1);
    assert.deepEqual(peerBatchCalls[0].map(s => s.code), ["600519", "000858"]);

    const peerRowNode = walk(peersHarness.tree).find(n => typeof n.type === "function" && n.props?.peer?.code === "000858");
    assert.ok(peerRowNode, "PeerRow for 000858 should be mounted with onAddToCompare");
    const peerRowRendered = peerRowNode.type(peerRowNode.props);
    const rowAddBtn = walk(peerRowRendered).find(n => n.type === "button" && text(n).trim() === "+对比");
    rowAddBtn.props.onClick();
    assert.equal(peerSingleCalls.length, 1);
    assert.equal(peerSingleCalls[0].code, "000858");
  } finally {
    compareHarness.dispose();
    peersHarness.dispose();
    global.localStorage = prevLocal;
    global.sessionStorage = prevSession;
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
  }
});

test("6. EtfView discloses Dual-Momentum Rotation lazily without startup IPC and ConvertibleBondView classifies T+0 slices accurately", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_NOW });
  const { matchesBondQuickSlice } = BondModule;
  assert.equal(matchesBondQuickSlice({ code: "123001", turnover: 22, amount: 1e8, latest: 128, remainingYears: 3.2 }, "active-t0"), true);
  assert.equal(matchesBondQuickSlice({ code: "113001", turnover: 3, amount: 4e8, latest: 118, remainingYears: 4.0 }, "active-t0"), true);
  assert.equal(matchesBondQuickSlice({ code: "113002", turnover: 2, amount: 5e7, latest: 105.5, remainingYears: 2.5 }, "low-defense"), true);
  assert.equal(matchesBondQuickSlice({ code: "113003", turnover: 2, amount: 5e7, latest: 105.5, remainingYears: 0.4 }, "low-defense"), false);
  assert.equal(matchesBondQuickSlice({ code: "113003", turnover: 2, amount: 5e7, latest: 105.5, remainingYears: 0.4 }, "expiring"), true);

  const prevWindow = global.window;
  let rotationCalls = 0;
  global.window = {
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    stockApi: {
      getEtfMarket: async () => ({
        fetchedAt: "2026-12-11T06:25:00.000Z",
        source: "东方财富",
        highPremiumPercent: 3,
        summary: { count: 1, quotedCount: 1, rising: 1, falling: 0, flat: 0, totalAmount: 5e8, highPremium: 0 },
        topThemes: [],
        warnings: [],
        items: [{ code: "510300", name: "沪深300ETF", secid: "1.510300", category: "宽基", latest: 4.12, changePct: 1.1, amplitude: 1.4, amount: 5e8, turnover: 1.2, volumeRatio: 1.1, scale: 2e11, iopv: 4.118, premiumPct: 0.05 }]
      }),
      getEtfRotation: async () => {
        rotationCalls += 1;
        return { config: { lookback: 60, topN: 2, rebalance: "weekly", costBps: 5, safeAsset: true, pool: [] }, warnings: [], signal: null, performance: null, yearly: [], sweep: [], rebalances: [] };
      }
    },
    setTimeout: () => 1,
    clearTimeout() {},
    addEventListener() {},
    removeEventListener() {}
  };
  const harness = createHookHarness(EtfView, {
    props: { onOpenSecurity() {}, live: false }
  });
  try {
    harness.render();
    await harness.flush();
    const html = renderToStaticMarkup(harness.tree);
    assert.match(html, /class="panel etf-rotation-disclosure"/);
    assert.match(html, /ETF 双动量轮动信号与历史回测/);
    assert.equal(rotationCalls, 0, "collapsed ETF rotation disclosure must incur zero startup IPC calls");
  } finally {
    harness.dispose();
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
  }
});

test("7. App.tsx wires cross-slice a-stock-radar:navigate-workspace CustomEvent and persists pending-backtest-intent", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_NOW });
  assert.equal(AppModule.WORKSPACE_NAVIGATE_EVENT, "a-stock-radar:navigate-workspace");

  const prevWindow = global.window;
  const prevDocument = global.document;
  const prevNavigator = global.navigator;
  const prevLocal = global.localStorage;
  const prevSession = global.sessionStorage;

  const localStore = new Map();
  const sessionStore = new Map();
  const listeners = new Map();
  const mockLocal = {
    getItem: k => localStore.get(k) ?? null,
    setItem: (k, v) => { localStore.set(k, String(v)); },
    removeItem: k => { localStore.delete(k); }
  };
  const mockSession = {
    getItem: k => sessionStore.get(k) ?? null,
    setItem: (k, v) => { sessionStore.set(k, String(v)); },
    removeItem: k => { sessionStore.delete(k); }
  };

  global.localStorage = mockLocal;
  global.sessionStorage = mockSession;
  Object.defineProperty(global, "navigator", { value: { onLine: true }, configurable: true });
  global.document = {
    hidden: false,
    documentElement: { dataset: {}, style: {} },
    querySelector: () => null,
    addEventListener() {},
    removeEventListener() {}
  };
  global.window = {
    localStorage: mockLocal,
    sessionStorage: mockSession,
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    addEventListener(type, fn) {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type) || [];
      listeners.set(type, list.filter(item => item !== fn));
    },
    dispatchEvent(evt) {
      for (const fn of listeners.get(evt.type) || []) fn(evt);
    },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    stockApi: {
      getAppVersion: async () => "1.8.3",
      getSettings: async () => ({ provider: "eastmoney", theme: "dark", quoteRefreshSeconds: 15 }),
      getWatchlist: async () => [],
      getHoldings: async () => [],
      getLimitUpPool: async () => ({ items: [], meta: {} }),
      getSectorBoard: async () => ({ rows: [], extra: null })
    }
  };

  const harness = createHookHarness(AppModule.default);
  try {
    harness.render();
    await harness.flush();
    assert.ok((listeners.get("a-stock-radar:navigate-workspace") || []).length >= 1, "App must subscribe to a-stock-radar:navigate-workspace");

    // Dispatch cross-slice backtest intent event
    const intentDetail = {
      view: "backtest",
      backtestMode: "portfolio",
      strategyIds: ["trend_breakout", "volume_pocket"],
      strategyName: "突破共振组合"
    };
    global.window.dispatchEvent({ type: "a-stock-radar:navigate-workspace", detail: intentDetail });
    harness.render();

    const storedIntent = JSON.parse(sessionStore.get("a-stock-radar:pending-backtest-intent"));
    assert.deepEqual(storedIntent, intentDetail);
    const rootShell = find(harness.tree, n => n.type === "div" && typeof n.props?.className === "string" && n.props.className.includes("app-shell"));
    assert.equal(rootShell.props["data-view"], "backtest");

    // Dispatch plain view navigation event
    global.window.dispatchEvent({ type: "a-stock-radar:navigate-workspace", detail: { view: "previous-limit-up-failed" } });
    harness.render();
    const updatedShell = find(harness.tree, n => n.type === "div" && typeof n.props?.className === "string" && n.props.className.includes("app-shell"));
    assert.equal(updatedShell.props["data-view"], "previous-limit-up-failed");
  } finally {
    harness.dispose();
    global.localStorage = prevLocal;
    global.sessionStorage = prevSession;
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document; else global.document = prevDocument;
    if (prevNavigator === undefined) delete global.navigator;
    else Object.defineProperty(global, "navigator", { value: prevNavigator, configurable: true });
  }
});
