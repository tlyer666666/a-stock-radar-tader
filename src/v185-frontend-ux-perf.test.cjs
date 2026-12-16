"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { after, before, test } = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { registerTypeScript } = require("../qa/register-typescript.cjs");
const { createHookHarness, find, walk, text } = require("../qa/research-hook-harness.cjs");

const previousCssLoader = require.extensions[".css"];
require.extensions[".css"] = () => {};

let restoreTypeScript;
let Dashboard;
let ProfessionalReviewMod;
let TodayCockpitView;
let cockpitModel;
let notesModel;
let NoteReminderStackMod;
let NotesViewMod;
let copilotBriefing;
let agentModel;
let useAgentConversationMod;
let CopyCodesButtonMod;
let StrategySignalsMod;
let CollectionViewsMod;
let useWorkspaceCopilotMod;
let AppMod;
let initialSettings;
let registerAgentOpener;

before(() => {
  restoreTypeScript = registerTypeScript();
  ({ Dashboard } = require("./features/market/MarketWorkspace.tsx"));
  ProfessionalReviewMod = require("./ProfessionalReview.tsx");
  TodayCockpitView = require("./features/cockpit/TodayCockpitView.tsx").default;
  cockpitModel = require("./features/cockpit/cockpitModel.ts");
  notesModel = require("./features/notes/notesModel.ts");
  NoteReminderStackMod = require("./features/notes/NoteReminderStack.tsx");
  NotesViewMod = require("./features/notes/NotesView.tsx");
  copilotBriefing = require("./copilotBriefing.ts");
  agentModel = require("./features/ai-agent/agentModel.ts");
  useAgentConversationMod = require("./features/ai-agent/useAgentConversation.ts");
  CopyCodesButtonMod = require("./features/strategy-selection/CopyCodesButton.tsx");
  StrategySignalsMod = require("./features/strategy-selection/StrategySignalsView.tsx");
  CollectionViewsMod = require("./features/collections/CollectionViews.tsx");
  useWorkspaceCopilotMod = require("./features/copilot/useWorkspaceCopilot.ts");
  AppMod = require("./App.tsx");
  ({ initialSettings } = require("./domain/settings.ts"));
  ({ registerAgentOpener } = agentModel);
});

after(() => {
  restoreTypeScript?.();
  if (previousCssLoader) require.extensions[".css"] = previousCssLoader;
  else delete require.extensions[".css"];
});

// 2026-12-11 is Friday (A-share trading day); 02:30Z = 10:30 Beijing intraday
const PINNED_INTRADAY_ISO = "2026-12-11T02:30:00.000Z";
const cnMs = (clockText) => Date.parse(`${clockText}+08:00`);

const paperSummaryFixture = {
  normalized: {
    initialCapital: 200000,
    cash: 200000,
    openPositions: [],
    closedPositions: [],
    dailyRealizedPnl: 0,
    totalTradeCount: 0,
    lastTradeDate: "2026-12-11",
    lastOpenAt: ""
  },
  strategyGovernance: {
    stage: "candidate",
    status: "观察中",
    positionMultiplier: 1,
    canPromoteToLive: false,
    tradeCount: 0,
    minimumPromotionTrades: 20,
    score: 50,
    winRate: 0,
    profitFactor: 0,
    maxDrawdownPercent: 0,
    averageExecutionFillRatePercent: 0,
    recentTenPnl: 0,
    reasons: [],
    suspendedUntil: null
  },
  dailyTradeSignal: {
    blockedByDailyLimit: false,
    todayTradeCount: 0,
    maxDailyTrades: 12,
    todayClosedCount: 0,
    todayWinRate: 0
  },
  equity: 200000,
  openValue: 0,
  openCost: 0,
  openPnl: 0,
  openPnlPercent: 0,
  closedCount: 0,
  winCount: 0,
  cumulativeRealizedPnl: 0,
  realizedReturnPercent: 0,
  cumulativeNetPnl: 0,
  cumulativeReturnPercent: 0,
  profitFactor: 0,
  maxDrawdownPercent: 0,
  avgHoldingBars: 0,
  grossProfit: 0,
  grossLoss: 0,
  portfolioRiskPercent: 0,
  maxPortfolioRiskPercent: 70,
  portfolioKill: false,
  portfolioKillWarning: false,
  portfolioKillReasons: [],
  lossPressureRatio: 0,
  portfolioUnrealizedLoss: 0,
  currentSectorName: "",
  currentSectorExposurePercent: 0,
  maxSectorExposurePercent: 45,
  lossStreakState: {},
  lossStreakConsecutive: 0,
  lossStreakMultiplier: 1,
  lossStreakBlocked: false,
  lossStreakStepPercent: 18,
  lossStreakFloorPercent: 30,
  lossStreakLimit: 4,
  dailyLossLimit: 6400,
  dailyStopped: false,
  winRate: 0
};

function buildAnalysisPayload({
  code = "600519",
  name = "贵州茅台",
  secid = "1.600519",
  assetType = "stock",
  latest = 1510.25,
  isSearchOnlyAsset = false,
  assetLabel = ""
} = {}) {
  return {
    security: { code, name, secid, assetType },
    quote: {
      code,
      name,
      latest,
      change: 0.12,
      changePct: 1.5,
      open: latest * 0.99,
      high: latest * 1.01,
      low: latest * 0.98,
      preClose: latest * 0.985,
      turnover: 2.1,
      amount: 350_000_000,
      ...(assetLabel ? { assetLabel } : { industry: "食品饮料" })
    },
    history: Array.from({ length: 8 }, (_, idx) => ({
      date: `2026-12-0${idx + 1}`,
      open: latest,
      high: latest,
      low: latest,
      close: latest,
      volume: 1_000_000,
      amount: 100_000_000
    })),
    analysis: {
      mrs: 72,
      grade: "A",
      structureScore: 70,
      sectorScore: 68,
      infoScore: 60,
      trendLabel: "均线多头",
      volumeRatio: 1.2,
      isSearchOnlyAsset,
      ...(assetLabel ? { assetLabel } : {}),
      tradePlan: {},
      tradeProjection: {},
      executionPolicy: {},
      risks: [],
      strategyResults: [],
      qualification: {},
      historicalEdge: 2.1,
      marketCap: 20_000_000_000
    },
    sector: null,
    announcements: [],
    actualProvider: "eastmoney",
    updatedAt: PINNED_INTRADAY_ISO
  };
}

function withMockBrowser(overrides, fn) {
  const prevWindow = global.window;
  const prevDocument = global.document;
  const prevNavigator = Object.getOwnPropertyDescriptor(global, "navigator");
  const prevLocal = global.localStorage;
  const prevSession = global.sessionStorage;

  const store = new Map();
  const listeners = new Map();
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); }
  };
  const session = {
    getItem: () => null,
    setItem() {},
    removeItem() {}
  };
  global.localStorage = storage;
  global.sessionStorage = session;
  Object.defineProperty(global, "navigator", { value: { onLine: true }, configurable: true });
  global.document = {
    hidden: false,
    visibilityState: "visible",
    documentElement: { dataset: {}, style: {} },
    querySelector: () => null,
    addEventListener() {},
    removeEventListener() {}
  };
  global.window = {
    localStorage: storage,
    sessionStorage: session,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener(type, cb) {
      const list = listeners.get(type) || [];
      list.push(cb);
      listeners.set(type, list);
    },
    removeEventListener(type, cb) {
      const list = listeners.get(type) || [];
      listeners.set(type, list.filter((item) => item !== cb));
    },
    dispatchEvent(evt) {
      for (const cb of listeners.get(evt.type) || []) cb(evt);
      return true;
    },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    requestAnimationFrame: (cb) => { cb?.(); return 1; },
    cancelAnimationFrame() {},
    stockApi: {},
    ...overrides
  };
  const cleanup = () => {
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document; else global.document = prevDocument;
    if (prevLocal === undefined) delete global.localStorage; else global.localStorage = prevLocal;
    if (prevSession === undefined) delete global.sessionStorage; else global.sessionStorage = prevSession;
    if (!prevNavigator) delete global.navigator;
    else Object.defineProperty(global, "navigator", prevNavigator);
  };
  try {
    const out = fn({ store, storage, listeners });
    if (out && typeof out.then === "function") {
      return out.finally(cleanup);
    }
    cleanup();
    return out;
  } catch (err) {
    cleanup();
    throw err;
  }
}

test("Task 1: MarketWorkspace inline quick-trade fixes stepMismatch, adds lot/T+1 presets, and uses 3-decimal ETF step", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(PINNED_INTRADAY_ISO) });
  await withMockBrowser({}, async () => {
    const submittedTrades = [];
    const etfPayload = buildAnalysisPayload({
      code: "510300",
      name: "沪深300ETF",
      secid: "1.510300",
      assetType: "etf",
      latest: 4.126,
      isSearchOnlyAsset: true,
      assetLabel: "ETF"
    });
    const etfHolding = {
      code: "510300",
      name: "沪深300ETF",
      secid: "1.510300",
      assetType: "etf",
      shares: 1000,
      sellableShares: 400,
      sellableAsOf: "2026-12-11",
      costPrice: 4.015,
      createdAt: PINNED_INTRADAY_ISO,
      updatedAt: PINNED_INTRADAY_ISO
    };

    const harness = createHookHarness(Dashboard, {
      runEffects: false,
      props: {
        mode: "analysis",
        live: false,
        payload: etfPayload,
        loading: false,
        error: "",
        settings: initialSettings,
        isWatched: false,
        holdings: [etfHolding],
        onToggleWatch() {},
        onOpen() {},
        onAdd() {},
        onBack() {},
        backLabel: "返回 ETF",
        executionDecisionLog: [],
        onClearExecutionDecisionLog() {},
        paperSummary: paperSummaryFixture,
        paperExecutionReadiness: { level: "block", status: "BLOCK", score: 0, summary: "", recommendation: "", reasons: [], canExecute: false },
        paperCurrentPositions: [],
        canPaperTrade: false,
        latestExecutionDecision: null,
        executePaperTrade() {},
        closePaperTradeForCurrent() {},
        closePaperTradeForCode() {},
        onRetry() {},
        onQuickHoldingTrade: async (trade) => {
          submittedTrades.push(trade);
          return true;
        }
      }
    });

    try {
      harness.render();
      const openTradeBtn = find(harness.tree, (n) => n.type === "button" && /加减仓记账/.test(text(n)));
      openTradeBtn.props.onClick();
      harness.render();

      const form = find(harness.tree, (n) => n.type === "form" && n.props?.["aria-label"] === "快捷加减仓记账");
      assert.equal(form.props.noValidate, true, "quick-trade form must set noValidate");

      const sharesInput = find(form, (n) => n.type === "input" && n.props?.["aria-label"] === "快捷成交股数");
      assert.equal(sharesInput.props.min, "1");
      assert.equal(sharesInput.props.step, "1", "must not use min=1 + step=100 stepMismatch trap");

      const priceInput = find(form, (n) => n.type === "input" && n.props?.["aria-label"] === "快捷成交均价");
      assert.equal(priceInput.props.step, "0.001", "ETF price input must use 0.001 tick");
      assert.equal(priceInput.props.value, "4.126", "ETF price must prefill 3 decimals");

      // Buy presets exist and clicking "加半仓" sets 500 shares cleanly
      const halfBuyPreset = find(form, (n) => n.type === "button" && text(n) === "加半仓");
      halfBuyPreset.props.onClick();
      harness.render();

      // Switch to sell -> shows T+1 sellable hint (400 sellable, 600 T+1 locked) and sell presets
      const sellTab = find(harness.tree, (n) => n.type === "button" && /卖出\/减仓/.test(text(n)));
      sellTab.props.onClick();
      harness.render();

      const sellForm = find(harness.tree, (n) => n.type === "form" && n.props?.["aria-label"] === "快捷加减仓记账");
      assert.match(text(sellForm), /可卖 400 股（T\+1锁仓 600 股）/);
      const halfSellPreset = find(sellForm, (n) => n.type === "button" && text(n) === "半仓");
      halfSellPreset.props.onClick();
      harness.render();

      const updatedForm = find(harness.tree, (n) => n.type === "form" && n.props?.["aria-label"] === "快捷加减仓记账");
      await updatedForm.props.onSubmit({ preventDefault() {} });
      assert.equal(submittedTrades.length, 1);
      assert.deepEqual(submittedTrades[0], {
        code: "510300",
        name: "沪深300ETF",
        secid: "1.510300",
        side: "sell",
        shares: 200,
        price: 4.126
      });
    } finally {
      harness.dispose();
    }
  });
});

test("Task 2: MarketWorkspace unlocks ETF/bond action bar & QuickNote, and ProfessionalReview upgrades +驾驶舱 to QuickPlanModal", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(PINNED_INTRADAY_ISO) });
  withMockBrowser({}, () => {
    registerAgentOpener(() => {});
    try {
      const fakeNotes = { store: { notes: [] }, add: () => "" };
      const fakeMonitors = { configs: {}, runtimes: {}, latestQuotes: {}, alerts: [], save: () => true };
      const baseProps = {
        mode: "analysis",
        live: false,
        loading: false,
        error: "",
        settings: initialSettings,
        isWatched: false,
        notes: fakeNotes,
        monitors: fakeMonitors,
        holdings: [],
        onToggleWatch() {},
        onOpen() {},
        onAdd() {},
        onBack() {},
        backLabel: "返回",
        onQuickHoldingTrade: async () => true,
        onTransferToT() {},
        onAddToCompare() {},
        executionDecisionLog: [],
        onClearExecutionDecisionLog() {},
        paperSummary: paperSummaryFixture,
        paperExecutionReadiness: { level: "block", status: "BLOCK", score: 0, summary: "", recommendation: "", reasons: [], canExecute: false },
        paperCurrentPositions: [],
        canPaperTrade: false,
        latestExecutionDecision: null,
        executePaperTrade() {},
        closePaperTradeForCurrent() {},
        closePaperTradeForCode() {},
        onRetry() {}
      };

      const etfMarkup = renderToStaticMarkup(
        React.createElement(Dashboard, {
          ...baseProps,
          payload: buildAnalysisPayload({
            code: "513180",
            name: "恒生科技ETF",
            secid: "1.513180",
            assetType: "etf",
            latest: 0.654,
            isSearchOnlyAsset: true,
            assetLabel: "ETF"
          })
        })
      );
      assert.match(etfMarkup, /aria-label="交易联动工具栏"/);
      assert.match(etfMarkup, /class="quick-note"[\s\S]*记一笔/);
      assert.match(etfMarkup, /\+ 建仓记持仓/);
      assert.match(etfMarkup, /自定义盯盘/);
      assert.match(etfMarkup, /\+驾驶舱/);
      assert.match(etfMarkup, /转做T/, "ETFs (including T+0 ETFs) must show 转做T");
      assert.match(etfMarkup, /\+对比/);
      assert.match(etfMarkup, /侧边问 AI/);

      const bondMarkup = renderToStaticMarkup(
        React.createElement(Dashboard, {
          ...baseProps,
          payload: buildAnalysisPayload({
            code: "113050",
            name: "南银转债",
            secid: "1.113050",
            assetType: "convertibleBond",
            latest: 118.456,
            isSearchOnlyAsset: true,
            assetLabel: "可转债"
          })
        })
      );
      assert.match(bondMarkup, /aria-label="交易联动工具栏"/);
      assert.match(bondMarkup, /class="quick-note"[\s\S]*记一笔/);
      assert.match(bondMarkup, /\+驾驶舱/);
      assert.match(bondMarkup, /\+对比/);
      assert.doesNotMatch(bondMarkup, /转做T/, "Convertible bonds must hide 转做T");

      // ProfessionalReview ETF & Convertible Bond actions + QuickPlanModal mount
      const etfReviewSnap = {
        ...ProfessionalReviewMod.stockReviewFromPayload(
          buildAnalysisPayload({
            code: "510300",
            name: "沪深300ETF",
            secid: "1.510300",
            assetType: "etf",
            latest: 4.125,
            isSearchOnlyAsset: true,
            assetLabel: "ETF"
          })
        ),
        security: { code: "510300", name: "沪深300ETF", secid: "1.510300", assetType: "etf" }
      };

      const reviewSrc = fs.readFileSync(path.join(__dirname, "ProfessionalReview.tsx"), "utf8");
      assert.doesNotMatch(reviewSrc, /review-quick-plan-dialog/, "bespoke 3-field quick-plan dialog must be removed");
      assert.match(reviewSrc, /<QuickPlanModal/);

      // Render ProfessionalReview on archive / stock snapshot via StockReview child
      const reviewHarness = createHookHarness(ProfessionalReviewMod.default, { runEffects: false, props: {} });
      reviewHarness.render();
      const archiveRecord = {
        id: "etf-rec",
        type: "stock",
        title: "沪深300ETF 个股复盘",
        date: "2026-12-11",
        score: 70,
        verdict: "ETF 趋势跟踪",
        note: "",
        createdAt: PINNED_INTRADAY_ISO,
        snapshot: etfReviewSnap
      };
      // Switch to archive tab and open ETF record
      const tabs = walk(reviewHarness.tree).filter((n) => n.type === "button" && n.props?.role === "tab");
      tabs[2].props.onClick();
      reviewHarness.render();
      const archiveEl = find(reviewHarness.tree, (n) => typeof n.type === "function" && n.type.name === "ArchiveView");
      archiveEl.props.onOpen(archiveRecord);
      reviewHarness.render();

      const stockReviewEl = find(reviewHarness.tree, (n) => typeof n.type === "function" && n.type.name === "StockReview");
      const stockHarness = createHookHarness(stockReviewEl.type, {
        runEffects: false,
        props: {
          ...stockReviewEl.props,
          data: {
            ...stockReviewEl.props.data,
            security: { code: "510300", name: "沪深300ETF", secid: "1.510300", assetType: "etf" },
            plan: { trigger: 4.12, stop: 3.98, target: 4.45, invalidations: [] }
          }
        }
      });
      try {
        stockHarness.render();
        const planBtn = find(stockHarness.tree, (n) => n.type === "button" && /\+驾驶舱/.test(text(n)));
        const aiBtn = find(stockHarness.tree, (n) => n.type === "button" && /AI 问股深入复盘/.test(text(n)));
        assert.ok(planBtn, "ETF in ProfessionalReview must expose +驾驶舱");
        assert.ok(aiBtn, "ETF in ProfessionalReview must expose AI 问股深入复盘");

        planBtn.props.onClick();
        stockHarness.render();
        const modalNode = walk(stockHarness.tree).find((n) => n.props?.target?.code === "510300");
        assert.ok(modalNode, "clicking +驾驶舱 must pass QuickPlanTarget to QuickPlanModal");
        assert.equal(modalNode.props.target.source, "专业复盘");
        assert.equal(modalNode.props.target.assetType, "etf");
        assert.equal(modalNode.props.target.initialStopPrice, 3.98);
        assert.equal(modalNode.props.target.initialTargetPrice, 4.45);
      } finally {
        stockHarness.dispose();
        reviewHarness.dispose();
      }
    } finally {
      registerAgentOpener(null);
    }
  });
});

test("Task 3: TodayCockpitView raises batch-quote cap to 160 while capping fallback single quotes at 28, and formats ETFs to 3 decimals", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(PINNED_INTRADAY_ISO) });
  let batchSizes = [];
  let fallbackCalls = 0;

  const holdings45 = Array.from({ length: 45 }, (_, idx) => {
    const code = idx === 0 ? "510300" : String(600100 + idx);
    return {
      code,
      name: idx === 0 ? "沪深300ETF" : `样本股${idx}`,
      secid: `1.${code}`,
      costPrice: idx === 0 ? 4.015 : 10 + idx,
      shares: 1000
    };
  });

  await withMockBrowser(
    {
      stockApi: {
        getBatchQuotes: async (securities) => {
          batchSizes.push(securities.length);
          // Return quotes for first 10 only so 35 remain -> fallback must cap at 28!
          const quotes = Object.fromEntries(
            securities.slice(0, 10).map((sec, idx) => [
              sec.code,
              { code: sec.code, latest: sec.code === "510300" ? 4.128 : 20 + idx, changePct: 1.25, quoteDate: "2026-12-11" }
            ])
          );
          // Also populate row #40 to prove >28 batch quotes render after 展开全部!
          const row40 = securities[39];
          if (row40) {
            quotes[row40.code] = { code: row40.code, latest: 88.66, changePct: 3.14, quoteDate: "2026-12-11" };
          }
          return { quotes };
        },
        getQuoteSnapshot: async (sec) => {
          fallbackCalls += 1;
          return { quote: { code: sec.code, latest: 33.33, changePct: 0.5, quoteDate: "2026-12-11" } };
        },
        getNewsFeed: async () => ({ items: [] }),
        getProfessionalReview: async () => null,
        getIndexBoard: async () => null
      }
    },
    async () => {
      const harness = createHookHarness(TodayCockpitView, {
        props: {
          phase: { id: "intraday", label: "盘中实时", tip: "测试" },
          holdings: holdings45,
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
        }
      });

      try {
        harness.render();
        await harness.flush();
        await harness.flush();

        assert.deepEqual(batchSizes, [45], "getBatchQuotes must request all 45 holdings beyond old 28 cap");
        assert.equal(fallbackCalls, 28, "fallback getQuoteSnapshot must remain capped at 28");

        // Expand all 45 sentinels and verify ETF 3-decimal price (4.128) and row #40 price (88.66)
        const expandBtn = find(harness.tree, (n) => n.type === "button" && /展开全部 45 只哨兵标的/.test(text(n)));
        expandBtn.props.onClick();
        harness.render();
        const html = renderToStaticMarkup(harness.tree);
        assert.match(html, /4\.128/, "ETF live price in cockpit must render 3 decimals");
        assert.match(html, /88\.66/, "row #40 beyond old 28 cap must render live batch quote");
      } finally {
        harness.dispose();
      }
    }
  );

  // Verify cockpitModel 3-decimal ETF plan & reconciliation formatting
  const etfPlan = {
    id: "etf-p1",
    savedAt: "2026-12-11",
    isPreview: false,
    coverageComplete: true,
    marketGate: "open",
    candidate: {
      security: { code: "510300", name: "沪深300ETF", secid: "1.510300", assetType: "etf" },
      metrics: { close: 4.1 },
      plan: { entryType: "close-confirmation", stop: 3.925, minEntry: 4.055, maxEntry: 4.145, maxRiskPercent: 5, holdingDays: "5日" }
    },
    reviewDraft: { fields: { targetPrice: "4.455" }, checks: {} }
  };
  const sentinels = cockpitModel.buildUnifiedSentinels({
    holdings: [],
    favorites: [],
    openPaperPositions: [],
    plans: [etfPlan],
    tItems: [{ code: "510300", name: "沪深300ETF", secid: "1.510300", config: { sellableShares: 1000, costPrice: 4.015 } }],
    tRuntimes: { "510300": { analysis: { deviationPct: -1.1, signal: { action: "buy", title: "低吸", shares: 500, price: 4.065 } } } },
    monitorConfigs: {},
    monitorRuntimes: {},
    monitorQuotes: {},
    liveQuotes: { "510300": { code: "510300", latest: 4.085, changePct: -0.35 } }
  });
  assert.equal(sentinels[0].planBandLabel, "4.055~4.145 / 损 3.925");
  assert.match(sentinels[0].tSummary, /@4\.065/);

  const reconciled = cockpitModel.reconcilePlansAfterClose([etfPlan], {
    "510300": { code: "510300", latest: 4.462, changePct: 1.8 }
  });
  assert.equal(reconciled[0].status, "target-hit");
  assert.match(reconciled[0].detail, /4\.462.*4\.455/);
  const noteText = cockpitModel.buildReconciliationNoteText(reconciled[0], "2026-12-11");
  assert.match(noteText, /4\.055~4\.145 \/ 止损 3\.925 \/ 目标 4\.455/);
});

test("Task 4: Note snooze preserves sessionOnly, targets today 09:15 before 09:15, adds batch awaiting complete, and buildCopilotAlerts never starves live signals", (t) => {
  // 2026-12-11 (Friday trading day) 08:30 Beijing = 00:30:00Z
  const pre0915Ms = cnMs("2026-12-11T08:30:00");
  t.mock.timers.enable({ apis: ["Date"], now: new Date(pre0915Ms) });

  assert.equal(notesModel.nextOpenPreMarketDay(pre0915Ms), "2026-12-11", "before 09:15 on trading day must target today");
  assert.equal(notesModel.nextOpenPreMarketDay(cnMs("2026-12-11T09:15:00")), "2026-12-14", "at >=09:15 on Friday must target Monday");

  const earlySnooze = NoteReminderStackMod.buildPopupSnoozeOptions(pre0915Ms);
  const preOpenOpt = earlySnooze.find((o) => /开盘前/.test(o.label));
  assert.ok(preOpenOpt);
  assert.equal(preOpenOpt.at, cnMs("2026-12-11T09:15:00"), "pre-09:15 snooze option must target today 09:15");

  const earlyLater = NotesViewMod.laterOptions(pre0915Ms);
  assert.ok(earlyLater.some((o) => o.at === cnMs("2026-12-11T09:15:00")));

  // At 11:25 intraday: +10m (11:35) and +1h (12:25) fall in lunch -> suppressed in favor of 午后开盘 13:00
  const nearLunchMs = cnMs("2026-12-11T11:25:00");
  const nearLunchSnooze = NoteReminderStackMod.buildPopupSnoozeOptions(nearLunchMs, { sessionOnly: true });
  assert.equal(nearLunchSnooze.some((o) => o.label === "10 分钟后"), false);
  assert.equal(nearLunchSnooze.some((o) => o.label === "1 小时后"), false);
  assert.ok(nearLunchSnooze.some((o) => o.label === "午后开盘 13:00"));

  // snooze() preserves sessionOnly: true on interval notes AND lets explicit 09:15 snooze fire once
  const intervalNote = notesModel.normalizeNote({
    id: "int-1",
    text: "盘中做T每15分钟看盘口",
    createdAt: new Date(pre0915Ms).toISOString(),
    remindAt: new Date(cnMs("2026-12-10T14:45:00")).toISOString(),
    repeat: "interval",
    intervalMinutes: 15,
    sessionOnly: true
  });
  const snoozedToPreOpen = notesModel.snooze(intervalNote, cnMs("2026-12-11T09:15:00"));
  assert.equal(snoozedToPreOpen.sessionOnly, true, "snooze must never overwrite sessionOnly: true to false");
  assert.deepEqual(
    notesModel.deferOutOfSession([snoozedToPreOpen], cnMs("2026-12-11T09:15:05")),
    [],
    "explicit user snooze to 09:15 must not be deferred away before firing"
  );
  assert.equal(notesModel.dueToFire([snoozedToPreOpen], cnMs("2026-12-11T09:15:05")).length, 1);
  const afterSnoozeFire = notesModel.markFired(snoozedToPreOpen, cnMs("2026-12-11T09:15:05"));
  assert.equal(afterSnoozeFire.sessionOnly, true);
  assert.equal(afterSnoozeFire.snoozedFor, undefined);
  assert.equal(afterSnoozeFire.remindAt, new Date(cnMs("2026-12-11T09:30:00")).toISOString());

  // NotesView "到点待处理" filter tab renders batch "全部标为已完成" button
  withMockBrowser({}, () => {
    const completedIds = [];
    const awaitingNotes = [
      notesModel.normalizeNote({
        id: "aw-1",
        text: "待处理1",
        createdAt: "2026-12-11T01:00:00.000Z",
        remindAt: "2026-12-11T01:30:00.000Z",
        firedFor: "2026-12-11T01:30:00.000Z"
      }),
      notesModel.normalizeNote({
        id: "aw-2",
        text: "待处理2",
        createdAt: "2026-12-11T01:05:00.000Z",
        remindAt: "2026-12-11T01:35:00.000Z",
        firedFor: "2026-12-11T01:35:00.000Z"
      })
    ];
    const fakeApi = {
      store: { notes: awaitingNotes, voice: false, systemNotify: false, aiAuto: false },
      watch: { watching: 0, session: false, error: "" },
      popupNotes: [],
      saveError: false,
      add: () => "",
      update: (id, patch) => { if (patch.done) completedIds.push(id); },
      remove() {},
      clearDone() {},
      dismiss() {},
      later() {},
      rearm() {},
      setVoice() {},
      setSystemNotify() {},
      setAiAuto() {},
      askAi: async () => {},
      clearAi() {}
    };
    const notesHarness = createHookHarness(NotesViewMod.default, {
      runEffects: false,
      props: { api: fakeApi, onOpenStock() {} }
    });
    try {
      notesHarness.render();
      const awaitingTab = find(notesHarness.tree, (n) => n.type === "button" && n.props?.role === "tab" && /到点待处理/.test(text(n)));
      awaitingTab.props.onClick();
      notesHarness.render();
      const batchDoneBtn = find(notesHarness.tree, (n) => n.type === "button" && /全部标为已完成/.test(text(n)));
      batchDoneBtn.props.onClick();
      assert.deepEqual(completedIds, ["aw-1", "aw-2"]);
    } finally {
      notesHarness.dispose();
    }
  });

  // Copilot briefing reserves slots for live t-signal & monitor alerts even with 30 awaiting notes, sorting notes newest-first
  const thirtyOldNotes = Array.from({ length: 30 }, (_, idx) => {
    const minute = String(idx % 60).padStart(2, "0");
    const ts = `2026-12-10T02:${minute}:00.000Z`;
    return {
      id: `old-${idx}`,
      text: `历史待办 ${idx}`,
      done: false,
      remindAt: ts,
      firedFor: ts
    };
  });
  const alerts = copilotBriefing.buildCopilotAlerts({
    sourceNotice: { key: "down", tone: "down", message: "主源降级" },
    paperSummary: { dailyStopped: true },
    notes: thirtyOldNotes,
    tItems: [
      { code: "600519", name: "贵州茅台" },
      { code: "510300", name: "沪深300ETF" }
    ],
    tRuntimes: {
      "600519": { analysis: { signal: { action: "sell", strength: "strong", title: "高抛", price: 1520, shares: 100, reasons: ["分时急拉"] } } },
      "510300": { analysis: { signal: { action: "buy", strength: "normal", title: "低吸", price: 4.105, shares: 500, reasons: [] } } }
    },
    monitorAlerts: [
      { id: "m1", code: "300750", name: "宁德时代", triggeredAt: "2026-12-11T02:20:00Z", detail: "突破 210" },
      { id: "m2", code: "002594", name: "比亚迪", triggeredAt: "2026-12-11T02:25:00Z", detail: "跌破 280" }
    ]
  });
  assert.equal(alerts.length, 12);
  assert.equal(alerts[0].kind, "source");
  assert.equal(alerts[1].kind, "risk");
  const noteResults = alerts.filter((a) => a.kind === "note");
  const tResults = alerts.filter((a) => a.kind === "t-signal");
  const monitorResults = alerts.filter((a) => a.kind === "monitor");
  assert.equal(tResults.length, 2, "all live T-signals must survive 30 old notes");
  assert.equal(monitorResults.length, 2, "all live monitor alerts must survive 30 old notes");
  assert.equal(noteResults[0].id, "note:old-29", "awaiting notes must be sorted newest-first");
  assert.match(tResults[1].detail, /4\.105/, "ETF T-signal fallback price uses 3 decimals");
});

test("Task 5: Bundle slimming isolates openAgentConversation, CopyCodesButton, lazy NoteReminderStack, and lazy EtfRotationPanel", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(PINNED_INTRADAY_ISO) });

  // 1. openAgentConversation bridge in agentModel + re-export from useAgentConversation
  assert.equal(agentModel.openAgentConversation, useAgentConversationMod.openAgentConversation);
  let navigated = 0;
  registerAgentOpener(() => { navigated += 1; });
  try {
    assert.equal(agentModel.openAgentConversation("conv-185"), true);
    assert.equal(navigated, 1);
    assert.equal(agentModel.consumePendingAgentConversation(), "conv-185");
  } finally {
    registerAgentOpener(null);
  }

  const reminderSrc = fs.readFileSync(path.join(__dirname, "features/notes/NoteReminderStack.tsx"), "utf8");
  assert.doesNotMatch(reminderSrc, /useAgentConversation/, "NoteReminderStack must not pull in useAgentConversation");
  assert.match(reminderSrc, /useCockpitAdd\(undefined,\s*notes\.length\s*>\s*0\)/);

  // 2. Standalone CopyCodesButton preserves exact function name and avoids StrategySignalsView imports
  assert.equal(CopyCodesButtonMod.CopyCodesButton.name, "CopyCodesButton");
  assert.equal(StrategySignalsMod.CopyCodesButton, CopyCodesButtonMod.CopyCodesButton);
  for (const rel of [
    "features/strategy-selection/FactorScreenPanel.tsx",
    "features/ai-picks/AiPicksView.tsx",
    "features/ai-picks/AiCustomBoard.tsx"
  ]) {
    const src = fs.readFileSync(path.join(__dirname, rel), "utf8");
    assert.doesNotMatch(src, /from\s+["'][^"']*StrategySignalsView["']/, `${rel} must import CopyCodesButton directly`);
    assert.match(src, /CopyCodesButton/);
  }

  // 3. EtfView lazy-loads EtfRotationPanel inside Suspense
  const etfSrc = fs.readFileSync(path.join(__dirname, "features/etf/EtfView.tsx"), "utf8");
  assert.match(etfSrc, /lazy\(\(\)\s*=>\s*import\(["']\.\/EtfRotationPanel["']\)\)/);
  assert.doesNotMatch(etfSrc, /^import\s+EtfRotationPanel\s+from/m);

  // 4. App.tsx lazy-loads NoteReminderStack and unmounts it when popupNotes is empty
  withMockBrowser(
    { stockApi: { search: async () => [], analyze: () => new Promise(() => {}) } },
    () => {
      const appHarness = createHookHarness(AppMod.default, { runEffects: false });
      try {
        appHarness.render();
        const reminderBoundary = walk(appHarness.tree).find((n) => n.props?.label === "随心记提醒");
        assert.equal(reminderBoundary, undefined, "App must not mount NoteReminderStack boundary when popupNotes is empty");
      } finally {
        appHarness.dispose();
      }
    }
  );
});

test("Task 6: Eliminate every-5s localStorage reads in useWorkspaceCopilot & HoldingsView, gate real-quote polling, and memoize workspace routes", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(PINNED_INTRADAY_ISO) });

  withMockBrowser({}, ({ store, storage }) => {
    const planReads = [];
    const monitorReads = [];
    const paperReads = [];
    const origGetItem = storage.getItem;
    storage.getItem = (key) => {
      if (key === "a-stock-radar:trend-plans:v1") planReads.push(key);
      if (key === "a-stock-radar:stock-monitors:v1") monitorReads.push(key);
      if (key === "a-stock-radar:paper-simulation:v3" || String(key).includes("paper")) paperReads.push(key);
      return origGetItem(key);
    };
    store.set("a-stock-radar:trend-plans:v1", JSON.stringify([]));
    store.set("a-stock-radar:stock-monitors:v1", JSON.stringify({ configs: { "600519": { enabled: true, mode: "any", cooldownMinutes: 5, conditions: [] } }, alerts: [] }));

    let currentPaperSummary = {
      ...paperSummaryFixture,
      normalized: {
        ...paperSummaryFixture.normalized,
        openPositions: [{ id: "p1", code: "600519", name: "贵州茅台", shares: 100, entryPrice: 1500, latestPrice: 1510, stopPrice: 1450, takePrice: 1600, holdingBars: 1, entryFee: 5 }]
      }
    };
    const settingsRef = { current: initialSettings };
    const favoriteCodes = new Set(["000001"]);
    const favoriteItems = [{ code: "000001", name: "平安银行", secid: "0.000001" }];
    const holdings = [];

    const copilotHarness = createHookHarness(
      () =>
        useWorkspaceCopilotMod.useWorkspaceCopilot({
          view: "cockpit",
          live: false,
          payload: null,
          holdings,
          favoriteItems,
          favoriteCodes,
          paperSummary: currentPaperSummary,
          settings: initialSettings,
          settingsRef,
          settingsLoadState: "ready",
          persistSettings: async () => initialSettings,
          sourceHealth: null,
          addFavoriteSecurity: async () => {},
          showToast() {},
          onOpenStock() {},
          onNavigateView() {}
        }),
      { runEffects: true }
    );

    try {
      // Initial mount + settle one-time T+1 rollover mount effect before simulating 5s quote ticks
      copilotHarness.render();
      const firstOut = copilotHarness.render();
      const initialPlanReads = planReads.length;
      const initialMonitorReads = monitorReads.length;
      assert.ok(initialPlanReads >= 1, "initial mount reads trend plans once");
      assert.ok(initialMonitorReads >= 1, "initial mount reads stock monitors");
      const firstNotesRef = firstOut.notes;
      const firstTRef = firstOut.tAssistant;
      const firstAlertsRef = firstOut.copilotAlerts;

      // Simulate three 5-second ticks where openPositions array & latestPrice change (same stock identity)
      for (const nextPx of [1512, 1515, 1518]) {
        currentPaperSummary = {
          ...currentPaperSummary,
          openValue: nextPx * 100,
          openPnl: (nextPx - 1500) * 100,
          normalized: {
            ...currentPaperSummary.normalized,
            openPositions: [{ id: "p1", code: "600519", name: "贵州茅台", shares: 100, entryPrice: 1500, latestPrice: nextPx, stopPrice: 1450, takePrice: 1600, holdingBars: 1, entryFee: 5 }]
          }
        };
        const nextOut = copilotHarness.render();
        assert.equal(nextOut.notes, firstNotesRef, "notes API reference must stay stable across 5s ticks");
        assert.equal(nextOut.tAssistant, firstTRef, "tAssistant API reference must stay stable across 5s ticks");
        assert.equal(nextOut.copilotAlerts, firstAlertsRef, "copilotAlerts reference must stay stable when alerts do not change");
      }

      assert.equal(planReads.length, initialPlanReads, "5s paper quote ticks must incur 0 readTrendPlans localStorage reads");
      assert.equal(monitorReads.length, initialMonitorReads, "5s paper quote ticks must incur 0 loadMonitors localStorage reads");

      // Dispatching plan update event refreshes memoized plans cleanly
      global.window.dispatchEvent({ type: "a-stock-radar:trend-plans-updated" });
      copilotHarness.render();
      assert.equal(planReads.length, initialPlanReads + 1, "trend-plans-updated event triggers exactly 1 plan storage read");
    } finally {
      copilotHarness.dispose();
    }

    // HoldingsView: passing paperClosedPositions prop avoids loadPaperState() reads AND ledgerTab="paper" gates real-quote polling
    let intervalCount = 0;
    global.window.setInterval = () => {
      intervalCount += 1;
      return intervalCount;
    };
    paperReads.length = 0;
    let metricsTick = { equity: 200000, cash: 200000, openValue: 0, openPnl: 0, openPnlPercent: 0, cumulativeRealizedPnl: 120, closedCount: 1, winCount: 1 };
    const closedList = [{ id: "c1", code: "600519", name: "贵州茅台", shares: 100, entryPrice: 1480, exitPrice: 1492, netPnl: 120, returnPercent: 0.81, holdingBars: 2, closeReason: "MANUAL", closedAt: PINNED_INTRADAY_ISO }];
    const holdingsHarness = createHookHarness(
      () =>
        CollectionViewsMod.HoldingsView({
          items: [{ code: "000001", name: "平安银行", secid: "0.000001", shares: 200, costPrice: 11.2, createdAt: "", updatedAt: "" }],
          settings: initialSettings,
          live: true,
          initialLedgerTab: "paper",
          paperPositions: [],
          paperClosedPositions: closedList,
          paperMetrics: metricsTick,
          onSave: async () => true,
          onOpen() {}
        }),
      { runEffects: true }
    );
    try {
      holdingsHarness.render();
      assert.equal(intervalCount, 0, "real-holdings quote polling must not start while ledgerTab === 'paper'");
      metricsTick = { ...metricsTick, openValue: 100 };
      holdingsHarness.render();
      assert.equal(paperReads.length, 0, "provided paperClosedPositions prop must eliminate loadPaperState() localStorage reads");
    } finally {
      holdingsHarness.dispose();
    }

    // Verify memo(...) wrapping in AppWorkspaceRoutes.tsx and conditional limitUpQueue computation
    const routesSrc = fs.readFileSync(path.join(__dirname, "components/AppWorkspaceRoutes.tsx"), "utf8");
    for (const pattern of [
      /StrategySignalsView\s*=\s*lazy\([\s\S]*memo\(module\.default\)/,
      /Dashboard\s*=\s*lazy\([\s\S]*memo\(module\.Dashboard\)/,
      /TodayCockpitView\s*=\s*lazy\([\s\S]*memo\(module\.default\)/,
      /LazyFavoritesView\s*=\s*lazy\([\s\S]*memo\(module\.FavoritesView\)/,
      /LazyHoldingsView\s*=\s*lazy\([\s\S]*memo\(module\.HoldingsView\)/,
      /LazyWatchlistView\s*=\s*lazy\([\s\S]*memo\(module\.WatchlistView\)/
    ]) {
      assert.match(routesSrc, pattern);
    }

    // App.tsx passes stable callbacks & paperMetrics across re-renders
    global.window.stockApi = { search: async () => [], analyze: () => new Promise(() => {}) };
    const appHarness = createHookHarness(AppMod.default, { runEffects: false });
    try {
      appHarness.render();
      const cockpit1 = find(appHarness.tree, (n) => n.props?.onToggleDefaultView && n.props?.notesApi);
      appHarness.render();
      const cockpit2 = find(appHarness.tree, (n) => n.props?.onToggleDefaultView && n.props?.notesApi);
      assert.equal(cockpit1.props.onOpenStock, cockpit2.props.onOpenStock);
      assert.equal(cockpit1.props.onNavigate, cockpit2.props.onNavigate);
      assert.equal(cockpit1.props.notesApi, cockpit2.props.notesApi);
      assert.equal(cockpit1.props.tAssistant, cockpit2.props.tAssistant);
    } finally {
      appHarness.dispose();
    }
  });
});
