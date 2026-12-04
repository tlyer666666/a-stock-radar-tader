"use strict";

const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { registerTypeScript } = require("../qa/register-typescript.cjs");
const { createHookHarness, walk } = require("../qa/research-hook-harness.cjs");

let restoreTypeScript;
let agentModel;
let useAgentConversation;
let visualPreferences;
let CockpitAddTrigger;
let StockRowActions;
let LimitUpPool;
let buildMultiStockComparePrompt;
let FactorScreenView;
let EtfRotationView;
let FavoritesView;
let TodayCockpitView;
let MarketPulseCard;
let WorkspaceNavigation;
let buildMarketPulse;

before(() => {
  restoreTypeScript = registerTypeScript();
  agentModel = require("./features/ai-agent/agentModel.ts");
  ({ useAgentConversation } = require("./features/ai-agent/useAgentConversation.ts"));
  visualPreferences = require("./domain/visualPreferences.ts");
  ({ CockpitAddTrigger } = require("./components/CockpitAddButton.tsx"));
  StockRowActions = require("./components/StockRowActions.tsx").default;
  LimitUpPool = require("./features/dashboard/LimitUpPool.tsx").default;
  ({ buildMultiStockComparePrompt } = require("./features/market/MultiStockCompareView.tsx"));
  ({ FactorScreenView } = require("./features/strategy-selection/FactorScreenPanel.tsx"));
  ({ EtfRotationView } = require("./features/etf/EtfRotationPanel.tsx"));
  ({ FavoritesView } = require("./features/collections/CollectionViews.tsx"));
  TodayCockpitView = require("./features/cockpit/TodayCockpitView.tsx").default;
  MarketPulseCard = require("./features/cockpit/MarketPulseCard.tsx").default;
  WorkspaceNavigation = require("./components/WorkspaceNavigation.tsx").default;
  ({ buildMarketPulse } = require("./features/cockpit/cockpitModel.ts"));
});

after(() => restoreTypeScript?.());

test("openAgentWithPrompt & useAgentConversation interpolate holding costPrice and preserve custom prompt drafts", async () => {
  const prevWindow = global.window;
  global.window = { setInterval: () => 1, clearInterval() {} };
  assert.equal(agentModel.openAgentWithPrompt({ code: "600519", name: "贵州茅台" }, "测试问题"), false);
  let openedCount = 0;
  agentModel.registerAgentOpener(() => { openedCount += 1; });
  try {
    assert.equal(agentModel.openAgentWithPrompt({ code: "600519", name: "贵州茅台" }, "   "), false);
    assert.equal(
      agentModel.openAgentWithPrompt(
        { code: "510300", name: "沪深300ETF", assetType: "etf" },
        "  请分析沪深300ETF轮动买点  ",
        { title: "轮动诊断 · 沪深300ETF", userContext: { source: "rotation" } }
      ),
      true
    );
    assert.equal(openedCount, 1);
    const customHandoff = agentModel.takeAgentHandoff();
    assert.deepEqual(customHandoff, {
      focus: { kind: "etf", code: "510300", name: "沪深300ETF" },
      task: "custom",
      prompt: "请分析沪深300ETF轮动买点",
      title: "轮动诊断 · 沪深300ETF",
      userContext: { source: "rotation" }
    });

    // 1. Holding handoff WITH costPrice auto-sends interpolated prompt instead of blank "成本价 元"
    const startedPayloads = [];
    const configuredApi = {
      async state() {
        return { configured: true, conversations: [], skillIds: [], memory: "" };
      },
      async start(payload) {
        startedPayloads.push(payload);
        return { conversationId: "conv-1", runId: "run-1" };
      },
      async conversation(id) {
        return { id, title: "持仓诊断", focus: { code: "600519", name: "贵州茅台" }, createdAt: "", updatedAt: "", messages: [] };
      },
      async poll() {
        return { runId: "run-1", conversationId: "conv-1", status: "done", steps: [], startedAt: "", elapsedMs: 10, model: "test" };
      }
    };
    agentModel.openAgentFor({ code: "600519", name: "贵州茅台" }, "holding", { costPrice: 1480.5 });
    const harness = createHookHarness(() => useAgentConversation(configuredApi));
    try {
      harness.render();
      await harness.flush();
      await harness.flush();
      assert.equal(startedPayloads.length, 1);
      assert.match(startedPayloads[0].message, /成本价 1480\.5 元/);
      assert.doesNotMatch(startedPayloads[0].message, /成本价 元/);
    } finally {
      harness.dispose();
    }

    // 2. Custom prompt handoff when AI is unconfigured preserves prompt into draft instead of dropping it
    const unconfiguredApi = {
      ...configuredApi,
      async state() {
        return { configured: false, conversations: [], skillIds: [], memory: "" };
      }
    };
    agentModel.openAgentWithPrompt({ code: "000001", name: "平安银行" }, "请对比平安银行与招商银行", { title: "多股对比" });
    const draftHarness = createHookHarness(() => useAgentConversation(unconfiguredApi));
    try {
      draftHarness.render();
      await draftHarness.flush();
      await draftHarness.flush();
      assert.equal(draftHarness.tree.draft, "请对比平安银行与招商银行");
      assert.deepEqual(draftHarness.tree.focus, { code: "000001", name: "平安银行" });
    } finally {
      draftHarness.dispose();
    }
  } finally {
    agentModel.registerAgentOpener(null);
    global.window = prevWindow;
  }
});

test("applyUiScale dispatches same-window UI_SCALE_CHANGED_EVENT", () => {
  const prevWindow = global.window;
  const prevDocument = global.document;
  const prevCustomEvent = global.CustomEvent;
  const received = [];
  global.CustomEvent = class MockCustomEvent {
    constructor(type, init) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
  global.document = { documentElement: { style: {}, dataset: {} } };
  global.window = {
    dispatchEvent(evt) {
      received.push(evt);
      return true;
    }
  };
  try {
    const applied = visualPreferences.applyUiScale(120);
    assert.equal(applied, 120);
    assert.equal(global.document.documentElement.style.zoom, "120%");
    assert.equal(received.length, 1);
    assert.equal(received[0].type, visualPreferences.UI_SCALE_CHANGED_EVENT);
    assert.equal(received[0].detail, 120);
  } finally {
    global.window = prevWindow;
    global.document = prevDocument;
    global.CustomEvent = prevCustomEvent;
  }
});

test("CockpitAddTrigger forwards strategy stop/target levels and LimitUpPool never renders duplicate +自选 buttons", () => {
  let openedTarget = null;
  const triggerTree = CockpitAddTrigger({
    security: { code: "300750", name: "宁德时代", secid: "0.300750" },
    source: "多股对比",
    referencePrice: 210.5,
    stopPrice: 198,
    targetPrice: 236,
    defaultNote: "等级 A · 主升趋势",
    planned: false,
    onOpen: (target) => { openedTarget = target; }
  });
  assert.match(triggerTree.props.title, /自动带入当前策略止损\/目标位/);
  triggerTree.props.onClick({ stopPropagation() {} });
  assert.deepEqual(openedTarget, {
    code: "300750",
    name: "宁德时代",
    secid: "0.300750",
    referencePrice: 210.5,
    stopPrice: 198,
    targetPrice: 236,
    defaultNote: "等级 A · 主升趋势",
    source: "多股对比"
  });

  // StockRowActions renders 问AI button when onAskAi is supplied
  const actionsHtml = renderToStaticMarkup(React.createElement(StockRowActions, {
    security: { code: "600519", name: "贵州茅台", secid: "1.600519", assetType: "stock" },
    onAskAi() {},
    compact: true
  }));
  assert.match(actionsHtml, /向 AI 询问 贵州茅台 600519/);
  assert.match(actionsHtml, /问AI/);

  // LimitUpPool with onToggleFavorite renders exactly ONE +自选 button per row (no duplicate standalone button)
  const poolHtml = renderToStaticMarkup(React.createElement(LimitUpPool, {
    items: [{ code: "600519", name: "贵州茅台", secid: "1.600519", latest: 1500, changePct: 10 }],
    onOpen() {},
    onAdd() {},
    onToggleFavorite() {},
    isFavorite: () => false
  }));
  assert.equal((poolHtml.match(/\+自选/g) || []).length, 1);
});

test("buildMultiStockComparePrompt, FactorScreenView, EtfRotationView, and FavoritesView expose complete closed-loop actions", () => {
  const prompt = buildMultiStockComparePrompt(
    [
      { code: "600519", name: "贵州茅台", secid: "1.600519", assetType: "stock" },
      { code: "000858", name: "五粮液", secid: "0.000858", assetType: "stock" }
    ],
    {
      "600519": {
        payload: {
          security: { code: "600519", name: "贵州茅台", secid: "1.600519" },
          quote: { latest: 1520, changePct: 2.35, industry: "白酒" },
          history: [],
          analysis: { mrs: 82, grade: "A", trendLabel: "多头主升", volumeRatio: 1.45, rsSector: 3.2, risks: [] }
        }
      }
    }
  );
  assert.match(prompt, /贵州茅台（600519）：现价 1520\.00（\+2\.35%），MRS 82\/A/);
  assert.match(prompt, /2\. 五粮液（000858）/);
  assert.match(prompt, /横向PK/);

  const factorHtml = renderToStaticMarkup(React.createElement(FactorScreenView, {
    result: {
      strategy: { id: "quality_value", name: "质量价值", summary: "高ROE低估值", weights: [] },
      strategies: [],
      reportPeriod: "2026-09-30",
      generatedAt: "",
      warnings: [],
      note: "测试",
      funnel: { universe: 100, tradable: 80, passedFilters: 20, scored: 20, candidates: 10, barsFailed: 0, qualified: 1 },
      picks: [{
        rank: 1,
        code: "600519",
        name: "贵州茅台",
        industry: "白酒",
        score: 91.2,
        coveragePct: 100,
        latest: 1520,
        changePct: 1.5,
        marketCapYi: 19000,
        factors: {},
        whySelected: [{ code: "roe", text: "ROE 前 5%", quality: "observed", source: "财报" }],
        whyNow: [],
        explanationQuality: { whySelected: "ok", whyNow: "ok" },
        reportLabel: "2026Q3",
        reportPeriod: "2026-09-30"
      }]
    },
    plannedCodes: new Set(),
    onOpenPlan() {},
    onAskAi() {}
  }));
  assert.match(factorHtml, /\+驾驶舱/);
  assert.match(factorHtml, /问AI/);

  const rotationHtml = renderToStaticMarkup(React.createElement(EtfRotationView, {
    report: {
      config: { pool: ["513100"], safeAsset: "511880", lookback: 60, rebalance: "weekly", topN: 1, bufferPct: 2, costBps: 10, years: 5 },
      warnings: [],
      asOf: "2026-11-28",
      signal: {
        asOf: "2026-11-28",
        holdings: [],
        targets: [{ code: "513100", name: "纳指ETF", weightPct: 100 }],
        idleWeightPct: 0,
        idleTo: "银华日利",
        needRebalance: true,
        isRebalanceDay: true,
        ranking: [{ code: "513100", name: "纳指ETF", momentumPct: 7.5, selected: true, positive: true }]
      },
      performance: null,
      yearly: [],
      sweep: [],
      rebalances: []
    },
    onOpen() {},
    plannedCodes: new Set(["513100"]),
    onOpenPlan() {},
    onAskAi() {}
  }));
  assert.match(rotationHtml, /已在驾驶舱/);
  assert.match(rotationHtml, /问AI/);

  const navigated = [];
  const favHarness = createHookHarness(() => FavoritesView({
    items: [],
    monitors: { configs: {}, runtimes: {}, latestQuotes: {}, alerts: [], refreshing: false, storageError: "", save: () => true },
    live: true,
    onOpen() {},
    onRemove() {},
    onNavigate: (view) => navigated.push(view)
  }), { runEffects: false });
  try {
    favHarness.render();
    const emptyButtons = walk(favHarness.tree).filter(n => n.type === "button" && /去涨停池挑股|去策略选股/.test(String(n.props?.children || "")));
    assert.equal(emptyButtons.length, 2);
    emptyButtons[0].props.onClick();
    emptyButtons[1].props.onClick();
    assert.deepEqual(navigated, ["dashboard", "signals"]);
  } finally {
    favHarness.dispose();
  }
});

test("TodayCockpitView deduplicates badge, surfaces real holdings KPI & quick-add, MarketPulseCard supports compact mode, and WorkspaceNavigation surfaces hidden module count", () => {
  const cockpitHtml = renderToStaticMarkup(React.createElement(TodayCockpitView, {
    phase: { id: "preopen", label: "开盘前", tip: "盘前准备" },
    holdings: [{ code: "600519", name: "贵州茅台", secid: "1.600519", shares: 200, costPrice: 1500 }],
    favorites: [],
    watchlist: [],
    limitUps: [],
    notesApi: { store: { notes: [] } },
    tAssistant: { store: { items: [], trades: {} }, runtimes: {} },
    stockMonitors: { configs: {}, runtimes: {}, latestQuotes: {}, alerts: [] },
    paperSummary: { equity: 200000, openPnl: 0, closedCount: 0, winCount: 0, cumulativeReturnPercent: 0, normalized: { openPositions: [] } },
    copilotAlerts: [],
    live: true,
    isDefaultView: true,
    onToggleDefaultView() {},
    onOpenStock() {},
    onNavigate() {}
  }));
  assert.doesNotMatch(cockpitHtml, /开盘前 · 开盘前/);
  assert.match(cockpitHtml, /添加观察股/);
  assert.match(cockpitHtml, /实盘持仓 \/ 浮盈亏/);
  assert.match(cockpitHtml, /300,000 元/);

  const pulse = buildMarketPulse({
    date: "2026-12-01",
    session: "收盘复盘",
    generatedAt: "2026-12-01T07:10:00.000Z",
    regime: { id: "attack", name: "主升进攻", tone: "attack", posture: "围绕主线积极做多" },
    decision: { status: "ok", headline: "量价齐升，情绪回暖" },
    market: { available: true, upCount: 3800, downCount: 1200, flatCount: 100 },
    ecology: { available: true, limitUpCount: 72, limitDownCount: 3, failedRate: 0.18, maxHeight: 6 },
    focusSectors: [{ name: "半导体", leaderName: "北方华创" }],
    indices: [],
    riskSignals: []
  });
  const compactPulseHtml = renderToStaticMarkup(React.createElement(MarketPulseCard, {
    pulse,
    state: "ready",
    compact: true,
    onRetry() {},
    onOpenReview() {},
    onAskAi() {}
  }));
  assert.match(compactPulseHtml, /cockpit-pulse-inner is-compact/);
  assert.match(compactPulseHtml, /主升进攻/);
  assert.match(compactPulseHtml, /较强方向：半导体（北方华创）/);

  const icon = () => null;
  const ids = ["cockpit", "dashboard", "previous-limit-up-failed", "sectors", "favorites", "holdings", "t-assistant", "signals", "ai-picks", "ai-agent", "compare", "decision", "backtest", "review", "news", "notes", "beijing", "bonds", "etf", "hsgt"];
  const navHtml = renderToStaticMarkup(React.createElement(WorkspaceNavigation, {
    items: ids.map(id => ({ id, label: id, icon })),
    active: "cockpit",
    counts: {},
    collapsed: false,
    coreOnly: true,
    onToggleCoreOnly() {},
    onCollapse() {},
    onNavigate() {}
  }));
  // 盯盘（含板块强度）与选股决策全部入口保留在精简侧栏；收起的是炸板观察与北交所 / 可转债 / ETF / 沪深港通 5 个。
  assert.ok(navHtml.includes('aria-label="sectors"'), "板块强度 stays visible in compact watch sidebar");
  assert.match(navHtml, /展开更多 5 个工具/);
});

test("TodayCockpitView separates review and paper simulation cleanly, surfaces live limit-up ribbon and full sentinel actions", () => {
  const baseProps = {
    holdings: [],
    favorites: [{ code: "000858", name: "五粮液", secid: "0.000858", assetType: "stock" }],
    watchlist: [],
    limitUps: [
      { code: "300750", name: "宁德时代", secid: "0.300750", consecutiveBoards: 3, firstSealTime: "09:32:00", changePct: 20.0 },
      { code: "600519", name: "贵州茅台", secid: "1.600519", consecutiveBoards: 1, firstSealTime: "10:05:00", changePct: 10.0 }
    ],
    notesApi: { store: { notes: [] } },
    tAssistant: { store: { items: [], trades: {} }, runtimes: {} },
    stockMonitors: { configs: {}, runtimes: {}, latestQuotes: {}, alerts: [] },
    paperSummary: {
      equity: 205000,
      openPnl: 5000,
      closedCount: 2,
      winCount: 1,
      cumulativeReturnPercent: 2.5,
      portfolioKill: true,
      normalized: { openPositions: [{ id: "p1", code: "601318", name: "中国平安", shares: 100, entryPrice: 45, latestPrice: 48 }] }
    },
    copilotAlerts: [
      { id: "risk:paper", kind: "risk", tag: "风控", title: "模拟风控提示", detail: "测试", targetView: "holdings" }
    ],
    live: true,
    isDefaultView: true,
    onToggleDefaultView() {},
    onOpenStock() {},
    onNavigate() {}
  };

  // Preopen: no AI review card, no paper simulation KPI, shows real holdings monitor + live limit-up ribbon
  const preopenHtml = renderToStaticMarkup(React.createElement(TodayCockpitView, {
    ...baseProps,
    phase: { id: "preopen", label: "开盘前", tip: "盘前" }
  }));
  assert.doesNotMatch(preopenHtml, /最近 AI 市场复盘策略/);
  assert.doesNotMatch(preopenHtml, /模拟盘净值/);
  assert.doesNotMatch(preopenHtml, /模拟风控提示/);
  assert.match(preopenHtml, /自选与实时盯盘/);
  assert.match(preopenHtml, /实盘持仓实时盯盘/);
  assert.match(preopenHtml, /实时涨停/);
  assert.match(preopenHtml, /最高 3 连板/);
  assert.match(preopenHtml, /宁德时代/);

  // Intraday: real-time sentinels exclude paper positions (中国平安) and include quick actions (+观察)
  const intradayHtml = renderToStaticMarkup(React.createElement(TodayCockpitView, {
    ...baseProps,
    phase: { id: "intraday", label: "盘中盯盘", tip: "盘中" }
  }));
  assert.match(intradayHtml, /实盘实时哨兵/);
  assert.doesNotMatch(intradayHtml, /中国平安/);
  assert.doesNotMatch(intradayHtml, /模拟仓状态/);
  assert.match(intradayHtml, /五粮液/);
  assert.match(intradayHtml, /观察/);
  assert.match(intradayHtml, /盘中关联公告与实时快讯/);

  // Afterclose: no AI review / leaderboard card, no paper settlement card
  const aftercloseHtml = renderToStaticMarkup(React.createElement(TodayCockpitView, {
    ...baseProps,
    phase: { id: "afterclose", label: "盘后复盘", tip: "收盘" }
  }));
  assert.doesNotMatch(aftercloseHtml, /收盘后 AI 复盘与回看/);
  assert.doesNotMatch(aftercloseHtml, /当日做T与模拟交易结算/);
  assert.doesNotMatch(aftercloseHtml, /模拟组合累计已平仓/);
  assert.match(aftercloseHtml, /当日做T与实盘持仓核对/);
  assert.match(aftercloseHtml, /今日预警触发与待办/);
  assert.match(aftercloseHtml, /前往专业复盘/);
});

test("MarketAnomalyRadar renders live surges, big buy/sell tape, hot repeats, and filters by my stocks & whale orders", async () => {
  const MarketAnomalyRadar = require("./features/cockpit/MarketAnomalyRadar.tsx").default;
  const prevWindow = global.window;
  const prevDocument = global.document;
  const requested = [];
  const addedPlans = [];
  global.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  global.window = {
    addEventListener() {},
    removeEventListener() {},
    setInterval: () => 1,
    clearInterval() {},
    stockApi: {
      getStockIndustries: async () => ({
        "300750": "电池",
        "000151": "专业工程",
        "301042": "安防设备"
      }),
      getMarketAnomalies: async (opts) => {
        requested.push(opts);
        return {
          fetchedAt: "2026-12-02T03:30:00.000Z",
          category: opts?.category || "all",
          counts: { total: 4, marketTotal: 6791, surge: 1, bigBuy: 1, bigSell: 1, dive: 0, limit: 0, breakout: 0 },
          power: { bullCount: 3, bearCount: 1, bigBuyAmount: 59412500, bigSellAmount: 3312540, netBigAmount: 56099960 },
          hotStocks: [{ code: "603881", secid: "1.603881", name: "数据港", count: 3, latestTime: "11:29:52", latestLabel: "封涨停板", changePct: 10.02, totalAmount: 53214381 }],
          source: "东方财富盘口异动",
          items: [
            { id: "1", time: "11:29:54", timeNum: 112954, code: "300750", secid: "0.300750", name: "宁德时代", typeCode: 8193, typeLabel: "大笔买入", category: "big-buy", tone: "up", price: 242.5, changePct: 4.82, shares: 245000, hands: 2450, amount: 59412500, detail: "5,941万 · 2,450手" },
            { id: "2", time: "11:29:51", timeNum: 112951, code: "000151", secid: "0.000151", name: "中成股份", typeCode: 8201, typeLabel: "火箭发射", category: "surge", tone: "up", price: 9.1, changePct: 2.94, shares: null, hands: null, amount: null, detail: "急速拉升至 +2.94%" },
            { id: "3", time: "11:29:40", timeNum: 112940, code: "301042", secid: "0.301042", name: "安联锐视", typeCode: 8194, typeLabel: "大笔卖出", category: "big-sell", tone: "down", price: 23.1, changePct: 4.71, shares: 143400, hands: 1434, amount: 3312540, detail: "331.3万 · 1,434手" },
            { id: "4", time: "11:29:30", timeNum: 112930, code: "000826", secid: "0.000826", name: "*ST启环", typeCode: 8202, typeLabel: "快速反弹", category: "surge", tone: "up", price: 0.87, changePct: 1.16, shares: null, hands: null, amount: null, detail: "急速拉升至 +1.16%" }
          ]
        };
      }
    }
  };
  const harness = createHookHarness(() => MarketAnomalyRadar({
    live: true,
    holdingCodes: new Set(["300750"]),
    favoriteCodes: new Set(),
    planCodes: new Set(),
    onOpenStock() {},
    onAddToPlan: target => addedPlans.push(target)
  }));
  try {
    harness.render();
    await harness.flush();
    await harness.flush();
    assert.equal(requested.length, 1);
    assert.equal(requested[0].category, "all");

    const bodyRows = () => {
      const tbody = walk(harness.tree).find(n => n.type === "tbody");
      return tbody ? walk(tbody).filter(n => n.type === "tr") : [];
    };
    assert.equal(bodyRows().length, 3);

    // Click "只看我的股" -> only 300750 remains
    const mineBtn = walk(harness.tree).find(n => n.type === "button" && String(n.props?.title || "").includes("只看持仓"));
    assert.ok(mineBtn);
    mineBtn.props.onClick();
    harness.render();
    assert.equal(bodyRows().length, 1);

    // Toggle off "只看我的股" and toggle on "≥1000万" -> only 5941万 order remains
    walk(harness.tree).find(n => n.type === "button" && String(n.props?.title || "").includes("只看持仓")).props.onClick();
    walk(harness.tree).find(n => n.type === "button" && String(n.props?.children || "") === "≥1000万").props.onClick();
    harness.render();
    assert.equal(bodyRows().length, 1);

    // Reset amount tier to 全部金额, verify 仅主板 filters to 000151 (since *ST is excluded by default)
    walk(harness.tree).find(n => n.type === "button" && String(n.props?.children || "") === "全部金额").props.onClick();
    walk(harness.tree).find(n => n.type === "button" && String(n.props?.title || "").includes("仅显示沪深主板")).props.onClick();
    harness.render();
    assert.equal(bodyRows().length, 1);
    // Toggle off 仅主板, click sector pill "电池" -> only 300750 remains
    walk(harness.tree).find(n => n.type === "button" && String(n.props?.title || "").includes("仅显示沪深主板")).props.onClick();
    harness.render();
    const sectorBtn = walk(harness.tree).find(n => n.type === "button" && String(n.props?.title || "").includes("点击只看「电池」"));
    assert.ok(sectorBtn);
    sectorBtn.props.onClick();
    harness.render();
    assert.equal(bodyRows().length, 1);

    // Clicking "+观察" passes live anomaly context into QuickPlanTarget
    const planBtn = walk(harness.tree).find(n => n.type === "button" && String(n.props?.title || "").includes("按当前异动价"));
    assert.ok(planBtn);
    planBtn.props.onClick();
    assert.equal(addedPlans.length, 1);
    assert.equal(addedPlans[0].code, "300750");
    assert.match(addedPlans[0].defaultNote, /大笔买入/);

    // Switch tab to 极速拉升 -> triggers backend fetch for category="surge"
    const surgeTab = walk(harness.tree).find(n => n.type === "button" && n.props?.role === "tab" && String(n.props?.title || "").includes("火箭发射"));
    assert.ok(surgeTab);
    surgeTab.props.onClick();
    harness.render();
    await harness.flush();
    assert.equal(requested.at(-1).category, "surge");
  } finally {
    harness.dispose();
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document; else global.document = prevDocument;
  }
});

