"use strict";

const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { registerTypeScript } = require("../../../qa/register-typescript.cjs");

let model;
let TodayCockpitView;
let restoreTypeScript;

before(() => {
  restoreTypeScript = registerTypeScript();
  model = require("./cockpitModel.ts");
  TodayCockpitView = require("./TodayCockpitView.tsx").default;
});

after(() => restoreTypeScript?.());

test("cockpitModel builds unified sentinels across holdings, paper, plans, T-items, favorites and monitors", () => {
  const sentinels = model.buildUnifiedSentinels({
    holdings: [{ code: "600519", name: "贵州茅台", secid: "1.600519", costPrice: 1450 }],
    favorites: [{ code: "000001", name: "平安银行", secid: "0.000001" }],
    openPaperPositions: [{ code: "300750", name: "宁德时代", secid: "0.300750", entryPrice: 200, latestPrice: 196, shares: 100, stopLossPrice: 195 }],
    plans: [{
      id: "plan-1",
      savedAt: "2026-11-13",
      isPreview: false,
      coverageComplete: true,
      marketGate: "open",
      candidate: {
        security: { code: "600519", name: "贵州茅台", secid: "1.600519" },
        metrics: { close: 1500 },
        plan: { entryType: "close-confirmation", stop: 1440, minEntry: 1470, maxEntry: 1510, maxRiskPercent: 2, holdingDays: "5日" }
      }
    }],
    tItems: [{
      code: "600519",
      name: "贵州茅台",
      secid: "1.600519",
      config: { sellableShares: 200, costPrice: 1450 }
    }],
    tRuntimes: {
      "600519": { analysis: { deviationPct: -1.4, signal: { action: "buy", title: "分批低吸", shares: 100, price: 1490 } } }
    },
    monitorConfigs: {
      "600519": { enabled: true, mode: "any", cooldownMinutes: 5, conditions: [{ id: "c1", field: "latest", operator: "lte", value: 1500 }] }
    },
    monitorRuntimes: {
      "600519": { status: "triggered", detail: "跌破 1500 关注位" }
    },
    monitorQuotes: {},
    liveQuotes: {
      "600519": { code: "600519", price: 1495, changePct: -0.8 },
      "300750": { code: "300750", price: 196, changePct: -2.0 }
    }
  });

  assert.equal(sentinels.length, 3);
  assert.equal(sentinels[0].code, "600519");
  assert.deepEqual(sentinels[0].roles.sort(), ["做T", "持仓", "盯盘", "计划"]);
  assert.equal(sentinels[0].monitorTone, "alert");
  assert.equal(sentinels[0].tTone, "buy");
  assert.equal(sentinels[1].code, "300750");
  assert.match(sentinels[1].paperSummary, /止损 195.00/);
});

test("cockpitModel reconciles frozen plans accurately against close prices", () => {
  const makePlan = (code, stop, minEntry, maxEntry) => ({
    id: `p-${code}`,
    savedAt: "2026-11-13",
    isPreview: false,
    coverageComplete: true,
    marketGate: "open",
    candidate: { security: { code, name: code, secid: `0.${code}` }, metrics: { close: maxEntry }, plan: { stop, minEntry, maxEntry, maxRiskPercent: 2, holdingDays: "5日" } }
  });
  const rows = model.reconcilePlansAfterClose(
    [makePlan("000001", 10, 10.5, 11.2), makePlan("000002", 10, 10.5, 11.2), makePlan("000003", 10, 10.5, 11.2)],
    {
      "000001": { code: "000001", price: 9.8, changePct: -4.2 },
      "000002": { code: "000002", price: 10.9, changePct: 1.5 },
      "000003": { code: "000003", price: 11.8, changePct: 5.4 }
    }
  );
  assert.equal(rows[0].status, "stop-hit");
  assert.equal(rows[1].status, "in-band");
  assert.equal(rows[2].status, "above-band");
});

test("TodayCockpitView renders cleanly in SSR across session phases", () => {
  const html = renderToStaticMarkup(
    React.createElement(TodayCockpitView, {
      phase: { id: "intraday", label: "盘中盯盘", tip: "测试时段" },
      holdings: [{ code: "600519", name: "贵州茅台", secid: "1.600519", costPrice: 1450 }],
      favorites: [],
      watchlist: [],
      limitUps: [],
      notesApi: { store: { notes: [] } },
      tAssistant: { store: { items: [], trades: {} }, runtimes: {} },
      stockMonitors: { configs: {}, runtimes: {}, latestQuotes: {}, alerts: [] },
      paperSummary: { equity: 102000, openPnl: 2000, closedCount: 1, winCount: 1, cumulativeReturnPercent: 2.0, normalized: { openPositions: [] } },
      copilotAlerts: [],
      live: true,
      isDefaultView: false,
      onToggleDefaultView: () => {},
      onOpenStock: () => {},
      onNavigate: () => {}
    })
  );
  assert.match(html, /今日驾驶舱/);
  assert.match(html, /贵州茅台/);
  assert.match(html, /实盘实时哨兵/);
  assert.doesNotMatch(html, /模拟盘净值/);
});

test("cockpitModel ranks preopen gaps and builds morning priority actions cleanly", () => {
  const preopen = model.buildPreopenAuctionRows({
    holdings: [
      { code: "600519", name: "贵州茅台", secid: "1.600519", costPrice: 1450 },
      { code: "000858", name: "五粮液", secid: "0.000858", costPrice: 140 }
    ],
    plans: [
      {
        id: "p-1",
        savedAt: "2026-11-14",
        isPreview: false,
        coverageComplete: true,
        marketGate: "open",
        candidate: {
          security: { code: "300059", name: "东方财富", secid: "0.300059" },
          metrics: { close: 22 },
          plan: { stop: 20.5, minEntry: 21.5, maxEntry: 22.8, maxRiskPercent: 5, holdingDays: "5日" }
        }
      }
    ],
    monitorConfigs: { "600519": { enabled: true, mode: "any", cooldownMinutes: 5, conditions: [] } },
    quotes: {
      "600519": { code: "600519", price: 1510, changePct: 4.1 },
      "000858": { code: "000858", price: 134, changePct: -3.5 },
      "300059": { code: "300059", price: 20.2, changePct: -2.0 }
    }
  });
  assert.equal(preopen[0].code, "300059");
  assert.equal(preopen[0].gapTone, "stop-hit");
  assert.equal(preopen[1].code, "000858");
  assert.equal(preopen[1].gapTone, "weak-alert");
  assert.equal(preopen[2].gapTone, "chase-warn");

  const priorities = model.buildMorningPriorities({
    holdings: [{ code: "000858", name: "五粮液", secid: "0.000858", costPrice: 140 }],
    monitorConfigs: {},
    copilotAlerts: [],
    planReconciliation: [],
    tItems: [{ code: "000858", name: "五粮液", secid: "0.000858", config: { sellableShares: 500, costPrice: 140 } }],
    urgentNotesCount: 2,
    newsItems: []
  });
  assert.equal(priorities.length, 3);
  assert.equal(priorities[0].actionKind, "enable-batch-stop");

  const maskedHtml = renderToStaticMarkup(
    React.createElement(TodayCockpitView, {
      phase: { id: "preopen", label: "盘前竞价", tip: "测试盘前" },
      holdings: [{ code: "600519", name: "贵州茅台", secid: "1.600519", costPrice: 1450 }],
      favorites: [],
      watchlist: [],
      limitUps: [],
      notesApi: { store: { notes: [] } },
      tAssistant: { store: { items: [], trades: {} }, runtimes: {} },
      stockMonitors: { configs: {}, runtimes: {}, latestQuotes: {}, alerts: [] },
      paperSummary: { equity: 102000, openPnl: 2000, closedCount: 1, winCount: 1, cumulativeReturnPercent: 2.0, normalized: { openPositions: [] } },
      copilotAlerts: [],
      live: true,
      isDefaultView: false,
      privacyMask: true,
      onToggleDefaultView: () => {},
      onOpenStock: () => {},
      onNavigate: () => {}
    })
  );
  assert.match(maskedHtml, /\*\*\*/);
  assert.match(maskedHtml, /今日先盯这/);
});

test("P1-2: buildUnifiedSentinels recognizes canonical PaperPosition stopPrice and takePrice fields", () => {
  const sentinels = model.buildUnifiedSentinels({
    holdings: [],
    favorites: [],
    openPaperPositions: [
      {
        code: "601899",
        name: "紫金矿业",
        secid: "1.601899",
        entryPrice: 16.0,
        latestPrice: 15.1,
        shares: 500,
        stopPrice: 15.0,
        takePrice: 18.5
      }
    ],
    plans: [],
    tItems: [],
    tRuntimes: {},
    monitorConfigs: {},
    monitorRuntimes: {},
    monitorQuotes: {},
    liveQuotes: {}
  });
  assert.equal(sentinels.length, 1);
  assert.match(sentinels[0].paperSummary, /止损 15\.00/);
  assert.match(sentinels[0].paperSummary, /止盈 18\.50/);
  // Near stopPrice (15.1 <= 15.0 * 1.015 = 15.225) boosts priority by +45 instead of +25
  assert.equal(sentinels[0].priority, 45);
});

const REAL_REVIEW = {
  date: "2026-11-20",
  session: "收盘复盘",
  generatedAt: "2026-11-20T07:10:00.000Z",
  regime: { id: "retreat", name: "退潮防守", tone: "defense", posture: "现金优先，等待风险释放" },
  decision: { status: "blocked", headline: "今天大盘偏弱，先别开新仓" },
  market: { available: true, upCount: 313, downCount: 5236, flatCount: 23, breadth: 0.056, averageReturn: -4.76 },
  ecology: { available: true, limitUpCount: 28, limitDownCount: 58, failedRate: 0.2, maxHeight: 4 },
  emotion: { limitUpCount: 28, limitDownCount: 58, state: "情绪退潮" },
  indices: [
    { name: "中证全指", close: 6120.4, returns: { r1: -2.1 }, trend: "偏弱", available: true },
    { name: "上证指数", close: 3533.79, returns: { r1: -1.2251 }, trend: "偏弱", available: true },
    { name: "创业板指", close: 2210.5, returns: { r1: -3.02 }, trend: "偏弱", available: true },
    { name: "深证成指", close: 10980.2, returns: { r1: -2.4 }, trend: "偏弱", available: true },
    { name: "沪深300", close: 4012.6, returns: { r1: -1.1 }, trend: "偏弱", available: true }
  ],
  focusSectors: [{ name: "保险", leaderName: "中国太保" }, { name: "银行", leaderName: "工商银行" }, { name: "贵金属", leaderName: "紫金矿业" }, { name: "第四个", leaderName: "略" }],
  riskSignals: ["上涨广度不足45%，赚钱效应偏弱", "跌停家数偏多", "", "第三条", "第四条不显示"]
};

test("buildMarketPulse turns a real review payload into a cockpit pulse", () => {
  const pulse = model.buildMarketPulse(REAL_REVIEW);
  assert.equal(pulse.tone, "defense");
  assert.equal(pulse.regimeName, "退潮防守");
  assert.equal(pulse.headline, "今天大盘偏弱，先别开新仓");
  assert.equal(pulse.provisional, false);
  assert.deepEqual(pulse.breadth, { up: 313, down: 5236, flat: 23, upRatio: 313 / 5572 });
  assert.equal(pulse.averageReturn, -4.76);
  assert.deepEqual(pulse.limit, { up: 28, down: 58, failedRate: 0.2, maxHeight: 4 });
  assert.deepEqual(pulse.indices.map((index) => index.name), ["上证指数", "深证成指", "创业板指", "沪深300", "中证全指"]);
  assert.equal(pulse.indices[0].changePct, -1.2251);
  assert.equal(pulse.sectors.length, 3);
  assert.equal(pulse.sectors[0].leaderName, "中国太保");
  assert.deepEqual(pulse.risks, ["上涨广度不足45%，赚钱效应偏弱", "跌停家数偏多", "第三条"]);
});

test("buildMarketPulse marks an intraday review as provisional", () => {
  const pulse = model.buildMarketPulse({ ...REAL_REVIEW, decision: { status: "watch", headline: "忽略这条" } });
  assert.equal(pulse.provisional, true);
  assert.equal(pulse.headline, "盘中暂看「退潮防守」：现金优先，等待风险释放");
});

test("buildMarketPulse tolerates missing market and ecology blocks", () => {
  const pulse = model.buildMarketPulse({ ...REAL_REVIEW, market: { available: false }, ecology: { available: false } });
  assert.equal(pulse.breadth, null);
  assert.equal(pulse.averageReturn, null);
  assert.deepEqual(pulse.limit, { up: 28, down: 58, failedRate: null, maxHeight: null }, "生态不可用时退回情绪统计");
});

test("buildMarketPulse rejects unusable input and never zero-fills", () => {
  assert.equal(model.buildMarketPulse(null), null);
  assert.equal(model.buildMarketPulse("garbage"), null);
  assert.equal(model.buildMarketPulse({ decision: { status: "blocked" } }), null);
  const marketOnly = model.buildMarketPulse({ market: { available: true, upCount: 1, downCount: 2 } });
  assert.ok(marketOnly);
  assert.equal(marketOnly.tone, "neutral");
  assert.equal(marketOnly.regimeName, "");
  assert.equal(marketOnly.averageReturn, null);
  const unknownTone = model.buildMarketPulse({ regime: { name: "测试", tone: "unknown" } });
  assert.equal(unknownTone.tone, "neutral");
});

test("buildMarketPulse marks yesterday's review as stale and rewrites the headline", () => {
  const pulse = model.buildMarketPulse(REAL_REVIEW, "2026-11-21");
  assert.equal(pulse.stale, true);
  assert.equal(pulse.provisional, false);
  assert.equal(pulse.headline, "上个交易日大盘偏弱，先别开新仓");
  const noToday = model.buildMarketPulse(REAL_REVIEW);
  assert.equal(noToday.stale, false);
  const sameDay = model.buildMarketPulse(REAL_REVIEW, "2026-11-20");
  assert.equal(sameDay.stale, false);
  assert.equal(sameDay.headline, "今天大盘偏弱，先别开新仓");
});

test("buildMarketPulse prefixes a stale headline without 今天 and clears provisional", () => {
  const pulse = model.buildMarketPulse({ ...REAL_REVIEW, decision: { status: "watch" } }, "2026-11-21");
  assert.equal(pulse.stale, true);
  assert.equal(pulse.provisional, false);
  assert.equal(pulse.headline, "上个交易日：盘中暂看「退潮防守」：现金优先，等待风险释放");
});

test("buildUnifiedSentinels maps all T-assistant actions to accurate tTone and ignores stale signalNote", () => {
  const cases = [
    ["600001", "buy", "buy"],
    ["600002", "buyBack", "buy"],
    ["600003", "closeBuyBack", "buy"],
    ["600004", "stopBuyBack", "buy"],
    ["600005", "sell", "sell"],
    ["600006", "sellBack", "sell"],
    ["600007", "closeSellBack", "sell"],
    ["600008", "stopSellBack", "sell"]
  ];
  const tItems = cases.map(([code]) => ({ code, name: `股${code}`, secid: `1.${code}`, config: { sellableShares: 500, costPrice: 10 } }));
  tItems.push({ code: "600009", name: "盘后参考股", secid: "1.600009", config: { sellableShares: 300, costPrice: 10 } });

  const tRuntimes = Object.fromEntries(cases.map(([code, action]) => [
    code,
    { signalNote: "", analysis: { deviationPct: 1.2, signal: { action, title: action, shares: 100, price: 10.5 } } }
  ]));
  tRuntimes["600009"] = {
    signalNote: "非交易时段参考：不发实时操作提醒",
    analysis: { deviationPct: -1.8, signal: { action: "buy", title: "低吸（正T）", shares: 200, price: 9.8 } }
  };

  const sentinels = model.buildUnifiedSentinels({
    holdings: [],
    favorites: [],
    openPaperPositions: [],
    plans: [],
    tItems,
    tRuntimes,
    monitorConfigs: {},
    monitorRuntimes: {},
    monitorQuotes: {},
    liveQuotes: {}
  });
  const byCode = new Map(sentinels.map((row) => [row.code, row]));
  for (const [code, action, expectedTone] of cases) {
    assert.equal(byCode.get(code).tTone, expectedTone, `action ${action} must map to tTone=${expectedTone}`);
    assert.equal(byCode.get(code).priority, 58, `active action ${action} should boost priority`);
  }
  const staleRow = byCode.get("600009");
  assert.equal(staleRow.tTone, "wait", "stale T signal with signalNote must not appear actionable");
  assert.equal(staleRow.priority, 18, "stale T signal must not receive +40 active signal priority");
  assert.match(staleRow.tSummary, /可卖 300股/);
});

test("fetchLatestPrice infers ETF and convertibleBond assetType instead of hardcoding stock", async () => {
  const { fetchLatestPrice } = require("./cockpitAdd.ts");
  const prevWindow = global.window;
  const seen = [];
  global.window = {
    stockApi: {
      getQuoteSnapshot: async (security) => {
        seen.push(security);
        return { quote: { latest: 3.5 } };
      }
    }
  };
  try {
    assert.equal(await fetchLatestPrice({ code: "510300", name: "沪深300ETF" }), 3.5);
    assert.equal(await fetchLatestPrice({ code: "159915", name: "创业板ETF" }), 3.5);
    assert.equal(await fetchLatestPrice({ code: "113050", name: "南银转债" }), 3.5);
    assert.equal(await fetchLatestPrice({ code: "123044", name: "红相转债" }), 3.5);
    assert.deepEqual(
      seen.map(s => [s.code, s.assetType]),
      [
        ["510300", "etf"],
        ["159915", "etf"],
        ["113050", "convertibleBond"],
        ["123044", "convertibleBond"]
      ]
    );
  } finally {
    if (prevWindow === undefined) delete global.window;
    else global.window = prevWindow;
  }
});

test("M7: TodayCockpitView stays real-time only (no offline review/leaderboard fetch) and throttles news feed independently", async (t) => {
  const { createHookHarness } = require("../../../qa/research-hook-harness.cjs");
  const prevWindow = global.window;
  const prevDocument = global.document;
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-19T02:00:00.000Z") });

  let reviewCalls = 0;
  let leaderboardCalls = 0;
  let newsCalls = 0;
  let cockpitIntervalCb = null;
  const intervalCbs = [];

  global.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  global.window = {
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    addEventListener() {},
    removeEventListener() {},
    setInterval: (fn, ms) => {
      intervalCbs.push({ fn, ms });
      if (ms === 15_000) cockpitIntervalCb = fn;
      return intervalCbs.length;
    },
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
    stockApi: {
      ai: {
        cachedMarketReview: async () => {
          reviewCalls += 1;
          return { review: { headline: "主线轮动", cycle: { phase: "分歧" }, nextDay: { posture: "低吸", focus: [] } }, lookback: null, previousDate: "2026-11-18" };
        },
        outcomesLeaderboard: async () => {
          leaderboardCalls += 1;
          return { rows: [], summary: {} };
        }
      },
      getNewsFeed: async () => {
        newsCalls += 1;
        return { items: [] };
      },
      getProfessionalReview: async () => null,
      getIndexBoard: async () => null
    }
  };

  const harness = createHookHarness(() => TodayCockpitView({
    phase: { id: "intraday", label: "盘中盯盘", tip: "测试时段" },
    holdings: [],
    favorites: [],
    watchlist: [],
    limitUps: [],
    notesApi: { store: { notes: [] } },
    tAssistant: { store: { items: [], trades: {} }, runtimes: {} },
    stockMonitors: { configs: {}, runtimes: {}, latestQuotes: {}, alerts: [] },
    paperSummary: { equity: 100000, openPnl: 0, closedCount: 0, winCount: 0, cumulativeReturnPercent: 0, normalized: { openPositions: [] } },
    copilotAlerts: [],
    live: true,
    isDefaultView: false,
    onToggleDefaultView: () => {},
    onOpenStock: () => {},
    onNavigate: () => {}
  }));

  try {
    // Initial mount: real-time cockpit fetches news feed, never offline AI review or leaderboard
    harness.render();
    await harness.flush();
    await harness.flush();
    assert.equal(reviewCalls, 0, "real-time cockpit must not fetch cachedMarketReview");
    assert.equal(leaderboardCalls, 0, "real-time cockpit must not fetch outcomesLeaderboard");
    assert.equal(newsCalls, 1);
    assert.ok(cockpitIntervalCb, "15s live refresh interval should be registered");

    // 15s auto-refresh: news stays throttled within 60s window
    t.mock.timers.tick(15_000);
    cockpitIntervalCb();
    await harness.flush();
    await harness.flush();
    assert.equal(newsCalls, 1);
    assert.equal(reviewCalls, 0);
    assert.equal(leaderboardCalls, 0);

    // After >60s: news refreshes cleanly
    t.mock.timers.tick(65_000);
    cockpitIntervalCb();
    await harness.flush();
    await harness.flush();
    assert.equal(newsCalls, 2);
  } finally {
    harness.dispose();
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document; else global.document = prevDocument;
  }
});

test("cockpitModel detects target-hit from saved targetPrice and formats post-close reconciliation note", () => {
  const plan = {
    id: "p-target",
    savedAt: "2026-12-01",
    isPreview: false,
    coverageComplete: true,
    marketGate: "open",
    candidate: {
      security: { code: "600519", name: "贵州茅台", secid: "1.600519" },
      metrics: { close: 1460 },
      plan: { stop: 1400, minEntry: 1450, maxEntry: 1470, maxRiskPercent: 4.8, holdingDays: "5日" }
    },
    reviewDraft: { fields: { targetPrice: "1560.00" }, checks: {} }
  };
  const rows = model.reconcilePlansAfterClose([plan], {
    "600519": { code: "600519", latest: 1568, changePct: 4.2 }
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "target-hit");
  assert.equal(rows[0].statusLabel, "达成目标位");
  assert.equal(rows[0].targetPrice, 1560);
  assert.match(rows[0].detail, /1560\.00/);
  const note = model.buildReconciliationNoteText(rows[0], "2026-12-01");
  assert.match(note, /\[盘后对账 2026-12-01\] 贵州茅台\(600519\) 达成目标位/);
  assert.match(note, /目标 1560\.00/);

  // Plan -> live monitor config preserves existing custom conditions while syncing plan stop & target
  const existingMonitor = {
    enabled: false,
    mode: "all",
    cooldownMinutes: 15,
    conditions: [{ id: "custom-turnover", field: "turnover", operator: "gte", value: 8 }]
  };
  const armed = model.buildPlanMonitorConfig(plan, existingMonitor);
  assert.equal(armed.enabled, true);
  assert.equal(armed.mode, "any");
  assert.equal(armed.cooldownMinutes, 15);
  assert.deepEqual(armed.conditions.map(c => c.id), ["plan-stop", "plan-target", "custom-turnover"]);
  assert.equal(armed.conditions[0].value, 1400);
  assert.equal(armed.conditions[1].value, 1560);

  // Daily reconciliation summary combines all priced rows cleanly
  const summary = model.buildDailyReconciliationSummaryNote(rows, "2026-12-01");
  assert.match(summary, /\[盘后汇总 2026-12-01\] 驾驶舱对账 1 只（达目标 1）/);
  assert.match(summary, /贵州茅台\(600519\) 达成目标位/);
});

test("cross-day pre-open quotes from prior session do not trigger false gap alerts or premature plan reconciliation", () => {
  const plan = {
    id: "p-crossday",
    savedAt: "2026-12-08",
    isPreview: false,
    coverageComplete: true,
    marketGate: "open",
    candidate: {
      security: { code: "600519", name: "贵州茅台", secid: "1.600519" },
      metrics: { close: 1460 },
      plan: { stop: 1480, minEntry: 1490, maxEntry: 1520, maxRiskPercent: 3, holdingDays: "5日" }
    }
  };
  const staleQuotes = {
    "600519": { code: "600519", latest: 1460, price: 1460, changePct: -4.2, quoteDate: "2026-12-08" }
  };
  const preopen = model.buildPreopenAuctionRows({
    holdings: [{ code: "600519", name: "贵州茅台", secid: "1.600519", costPrice: 1450 }],
    plans: [plan],
    monitorConfigs: {},
    quotes: staleQuotes,
    todayDate: "2026-12-09" // Wednesday trading day
  });
  assert.equal(preopen[0].gapTone, "neutral");
  assert.equal(preopen[0].changePct, null);
  assert.match(preopen[0].gapLabel, /昨收参考/);

  const reconciled = model.reconcilePlansAfterClose([plan], staleQuotes, "2026-12-09");
  assert.equal(reconciled[0].status, "pending");
  assert.equal(reconciled[0].latestPrice, null);
  assert.equal(reconciled[0].statusLabel, "待今日收盘价");
});

test("filterSentinelRows and summarizeSentinelRoleCounts isolate active signals and role buckets cleanly", () => {
  const rows = [
    {
      code: "600519",
      name: "贵州茅台",
      secid: "1.600519",
      roles: ["持仓", "盯盘"],
      latestPrice: 1495,
      changePct: -0.8,
      planStop: null,
      planBandLabel: "",
      monitorSummary: "跌破关注位",
      monitorTone: "alert",
      tSummary: "",
      tTone: "",
      paperSummary: "",
      holdingPnlPct: 3.1,
      priority: 80
    },
    {
      code: "300750",
      name: "宁德时代",
      secid: "0.300750",
      roles: ["计划", "做T"],
      latestPrice: 201,
      changePct: 1.5,
      planStop: 195,
      planBandLabel: "199~203 / 损 195",
      monitorSummary: "",
      monitorTone: "",
      tSummary: "可卖 200股",
      tTone: "wait",
      paperSummary: "",
      holdingPnlPct: null,
      priority: 40
    },
    {
      code: "000001",
      name: "平安银行",
      secid: "0.000001",
      roles: ["自选"],
      latestPrice: 11.2,
      changePct: 0.2,
      planStop: null,
      planBandLabel: "",
      monitorSummary: "",
      monitorTone: "",
      tSummary: "",
      tTone: "",
      paperSummary: "",
      holdingPnlPct: null,
      priority: 6
    }
  ];
  const planStatusByCode = new Map([["300750", { status: "in-band" }]]);
  const counts = model.summarizeSentinelRoleCounts(rows, planStatusByCode);
  assert.deepEqual(counts, {
    all: 3,
    signal: 2,
    "持仓": 1,
    "计划": 1,
    "做T": 1,
    "自选": 1
  });
  assert.deepEqual(model.filterSentinelRows(rows, "signal", planStatusByCode).map(r => r.code), ["600519", "300750"]);
  assert.deepEqual(model.filterSentinelRows(rows, "持仓", planStatusByCode).map(r => r.code), ["600519"]);
  assert.deepEqual(model.filterSentinelRows(rows, "自选", planStatusByCode).map(r => r.code), ["000001"]);
});
