"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { after, before, test } = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { registerTypeScript } = require("../qa/register-typescript.cjs");
const { createHookHarness, walk, text, find, button } = require("../qa/research-hook-harness.cjs");

let restoreTypeScript;

before(() => {
  restoreTypeScript = registerTypeScript();
});

after(() => {
  restoreTypeScript?.();
});

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: key => (map.has(key) ? String(map.get(key)) : null),
    setItem: (key, value) => { map.set(String(key), String(value)); },
    removeItem: key => { map.delete(String(key)); },
    clear: () => { map.clear(); }
  };
}

function createEventWindow(extra = {}) {
  const listeners = new Map();
  const localStorage = extra.localStorage || createMemoryStorage();
  const sessionStorage = extra.sessionStorage || createMemoryStorage();
  const unrefTimer = fn => (...args) => {
    const handle = fn(...args);
    handle?.unref?.();
    return handle;
  };
  const win = {
    localStorage,
    sessionStorage,
    setTimeout: unrefTimer(setTimeout),
    clearTimeout,
    setInterval: unrefTimer(setInterval),
    clearInterval,
    requestAnimationFrame: unrefTimer(cb => setTimeout(cb, 0)),
    cancelAnimationFrame: id => clearTimeout(id),
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      for (const fn of listeners.get(event?.type) || []) fn(event);
      return true;
    },
    ...extra
  };
  if (typeof global.document === "undefined") {
    global.document = {
      hidden: false,
      visibilityState: "visible",
      addEventListener() {},
      removeEventListener() {}
    };
  }
  if (typeof global.CustomEvent !== "function") {
    global.CustomEvent = class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    };
  }
  return win;
}

test("cross-slice navigation bridge isolates single vs portfolio backtest intents and dispatches workspace events", t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T08:00:00Z") });
  const originalWindow = global.window;
  const events = [];
  const win = createEventWindow();
  win.addEventListener("a-stock-radar:navigate-workspace", event => events.push(event.detail));
  global.window = win;
  t.after(() => { global.window = originalWindow; });

  const store = require("./features/strategy-selection/selectionReportStore.ts");
  t.after(() => {
    store.takePendingFocusStrategyId();
    store.takePendingBacktestIntent();
  });

  store.navigateToStrategySignals("pullback");
  assert.equal(events.at(-1)?.view, "signals");
  assert.deepEqual(events.at(-1)?.strategyIds, ["pullback"]);
  assert.equal(store.takePendingFocusStrategyId(), "pullback");
  assert.equal(store.takePendingFocusStrategyId(), "");

  store.navigateToBacktestWithStrategy({
    backtestMode: "portfolio",
    strategyIds: ["leader_dragon", "leader_dragon"],
    securities: [
      { code: "600519", name: "贵州茅台", secid: "1.600519", assetType: "stock" },
      { code: "300750", name: "宁德时代", secid: "0.300750", assetType: "stock" }
    ]
  });
  assert.equal(events.at(-1)?.view, "backtest");
  assert.equal(events.at(-1)?.backtestMode, "portfolio");
  // Keep-alive single-stock backtest view must not steal a portfolio intent.
  assert.equal(store.takePendingBacktestIntent("single"), null);
  const portfolioIntent = store.takePendingBacktestIntent("portfolio");
  assert.ok(portfolioIntent);
  assert.equal(portfolioIntent.backtestMode, "portfolio");
  assert.deepEqual(portfolioIntent.strategyIds, ["leader_dragon"]);
  assert.deepEqual(portfolioIntent.securities?.map(s => s.code), ["600519", "300750"]);
  assert.equal(store.takePendingBacktestIntent("portfolio"), null);
});

test("StrategyLeaderboard supports 10d/20d edge sorting, inline detail row, and 1-click strategy/backtest handoffs", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T08:00:00Z") });
  const { sortLeaderboardRows } = require("./features/backtest/leaderboardModel.ts");
  const StrategyLeaderboardView = require("./features/backtest/StrategyLeaderboardView.tsx").default;
  const store = require("./features/strategy-selection/selectionReportStore.ts");

  const rows = [
    {
      id: "alpha",
      name: "策略甲",
      rank: 1,
      signals: 120,
      horizons: {
        "5": { winRate: 55, dayWeightedEdge: 0.4 },
        "10": { winRate: 58, dayWeightedEdge: 1.9 },
        "20": { winRate: 60, dayWeightedEdge: 0.8 }
      }
    },
    {
      id: "beta",
      name: "策略乙",
      rank: 2,
      signals: 140,
      horizons: {
        "5": { winRate: 61, dayWeightedEdge: 0.9 },
        "10": { winRate: 53, dayWeightedEdge: 0.3 },
        "20": { winRate: 64, dayWeightedEdge: 2.7 }
      }
    },
    {
      id: "gamma",
      name: "样本不足策略",
      rank: 3,
      signals: 5,
      horizons: {}
    }
  ];

  assert.deepEqual(sortLeaderboardRows(rows, { column: "edge10", direction: "desc" }).map(r => r.id), ["alpha", "beta", "gamma"]);
  assert.deepEqual(sortLeaderboardRows(rows, { column: "edge20", direction: "desc" }).map(r => r.id), ["beta", "alpha", "gamma"]);

  const originalWindow = global.window;
  const dispatched = [];
  const win = createEventWindow({
    stockApi: {
      getStrategyLeaderboard: async () => ({
        generatedAt: "2026-11-20T08:00:00Z",
        stockCount: 5100,
        primaryHorizon: 5,
        horizons: [5, 10, 20],
        window: { from: "2024-01-02", to: "2026-11-20" },
        baseline: { name: "全市场基线", horizons: { "5": { avgReturn: 0.2, winRate: 49.5 } } },
        strategies: [
          {
            id: "alpha",
            name: "策略甲",
            rank: 1,
            familyName: "趋势",
            summary: "测试策略说明",
            signals: 150,
            verdict: { level: "strong", reason: "稳定跑赢" },
            horizons: {
              "5": { avgReturn: 1.2, medianReturn: 0.9, winRate: 58.2, profitFactor: 1.6, dayWeightedEdge: 1.0 },
              "10": { avgReturn: 2.4, medianReturn: 1.8, winRate: 60.1, profitFactor: 1.7, dayWeightedEdge: 1.9 },
              "20": { avgReturn: 3.1, medianReturn: 2.2, winRate: 61.5, profitFactor: 1.8, dayWeightedEdge: 2.3 }
            }
          }
        ]
      })
    }
  });
  win.addEventListener("a-stock-radar:navigate-workspace", e => dispatched.push(e.detail));
  global.window = win;
  const h = createHookHarness(StrategyLeaderboardView, { props: { active: true } });
  t.after(() => {
    h.dispose();
    store.takePendingFocusStrategyId();
    store.takePendingBacktestIntent();
    global.window = originalWindow;
  });
  h.render();
  await h.flush();

  // Raw internal strategy ID is not rendered as inline <code> noise in cells
  assert.equal(walk(h.tree).filter(n => n.type === "code" && text(n) === "alpha").length, 0);
  // Sortable 10d and 20d edge headers exist
  assert.ok(walk(h.tree).some(n => n.type === "button" && /10日\s*优势/.test(text(n))));
  assert.ok(walk(h.tree).some(n => n.type === "button" && /20日\s*优势/.test(text(n))));

  // Expand strategy row -> renders inline .lb-detail-row inside tbody with 3 handoff actions
  const expandBtn = find(h.tree, n => n.type === "button" && /策略甲/.test(text(n)));
  expandBtn.props.onClick({ stopPropagation() {} });
  h.render();
  assert.ok(walk(h.tree).some(n => n.type === "tr" && n.props?.className === "lb-detail-row"));

  button(h.tree, "看今日选股").props.onClick({ stopPropagation() {} });
  assert.equal(store.takePendingFocusStrategyId(), "alpha");
  assert.equal(dispatched.at(-1)?.view, "signals");

  button(h.tree, "组合回测此套").props.onClick({ stopPropagation() {} });
  assert.equal(dispatched.at(-1)?.view, "backtest");
  assert.equal(dispatched.at(-1)?.backtestMode, "portfolio");
  assert.deepEqual(store.takePendingBacktestIntent("portfolio")?.strategyIds, ["alpha"]);
});

test("PortfolioBacktestView and BacktestView consume cross-slice intents and expose trader quick presets", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T08:00:00Z") });
  const PortfolioBacktestView = require("./features/backtest/PortfolioBacktestView.tsx").default;
  const { BacktestView } = require("./features/backtest/BacktestView.tsx");
  const { normalizeBacktestDraft, normalizeBacktestStrategyProfile } = require("./features/backtest/backtestModel.ts");
  const { initialSettings } = require("./domain/settings.ts");
  const store = require("./features/strategy-selection/selectionReportStore.ts");
  const { saveQuickObservationPlan } = require("./trendWorkspace.ts");

  const originalWindow = global.window;
  const localStorage = createMemoryStorage();
  saveQuickObservationPlan(localStorage, {
    code: "300750",
    name: "宁德时代",
    secid: "0.300750",
    referencePrice: 220,
    asOf: "2026-11-20",
    reason: "测试计划",
    source: "测试"
  });
  const win = createEventWindow({
    localStorage,
    stockApi: {
      getStrategyDefinitions: async () => [
        { id: "pullback", name: "缩量回踩", recommended: true },
        { id: "leader_dragon", name: "龙头首阴", recommended: false }
      ],
      getHoldings: async () => [{ code: "600519", name: "贵州茅台", costPrice: 1500, shares: 100 }],
      getWatchlist: async () => [{ code: "002594", name: "比亚迪", favorite: true }],
      search: async () => []
    }
  });
  global.window = win;

  store.setPendingBacktestIntent({
    backtestMode: "portfolio",
    strategyIds: ["pullback"],
    securities: [
      { code: "600519", name: "贵州茅台", secid: "1.600519", assetType: "stock" },
      { code: "300750", name: "宁德时代", secid: "0.300750", assetType: "stock" }
    ]
  });
  const ph = createHookHarness(PortfolioBacktestView, { props: { active: true } });
  ph.render();
  await ph.flush();

  const pText = text(ph.tree);
  assert.match(pText, /全选在用/);
  assert.match(pText, /清空重选/);
  assert.match(pText, /导入持仓/);
  assert.match(pText, /导入驾驶舱计划/);
  assert.match(pText, /30万/);
  assert.match(pText, /100万/);
  assert.match(pText, /600519/);
  assert.match(pText, /300750/);

  // Single-stock backtest view quick target pills
  const noop = () => {};
  const stock = { code: "000001", name: "平安银行", secid: "0.000001", assetType: "stock" };
  const btDraft = normalizeBacktestDraft({
    securityCode: stock.code,
    security: stock,
    startDate: "2024-01-02",
    strategyContext: { strategyId: "pullback", strategyIds: ["pullback"], strategyName: "缩量回踩", source: "single_strategy", strategyEngine: "verified-signal-v2", minimumVotes: 1 }
  });
  const sh = createHookHarness(BacktestView, {
    props: {
      draft: btDraft,
      loading: false,
      error: "",
      result: null,
      history: [],
      profileComparisons: null,
      onDraftChange: noop,
      onInvalidateRun: noop,
      onRun: noop,
      onRunProfileComparisons: noop,
      onApplyProfileComparison: noop,
      onLoadHistory: noop,
      onExportHistory: noop,
      onExportCurrent: noop,
      onApplyCurrent: noop,
      onApplyHistory: noop,
      onClearHistory: noop,
      onBack: noop,
      backLabel: "返回",
      entryContext: { security: stock, sourceLabel: "测试" },
      onTargetChange: noop,
      currentSettings: initialSettings,
      executionProfile: normalizeBacktestStrategyProfile({}, initialSettings, btDraft, []),
      profileDiff: () => [],
      evaluateBacktestExecutionReadiness: () => ({ level: "wait", status: "WAIT", score: 0, recommendation: "等待" }),
      buildBacktestExecutionPlan: () => ({ rationale: [] }),
      onOpenPortfolio: noop,
      holdings: [{ code: "600519", name: "贵州茅台", costPrice: 1500, shares: 100 }]
    }
  });
  t.after(() => {
    ph.dispose();
    sh.dispose();
    store.takePendingBacktestIntent();
    global.window = originalWindow;
  });
  sh.render();
  await sh.flush();
  const sText = text(sh.tree);
  assert.match(sText, /贵州茅台\s*持仓/);
  assert.match(sText, /宁德时代\s*驾驶舱/);
});

test("ProfessionalReview ArchiveView and AiMarketReviewPanel surface archive filters and actionable watch targets", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T08:00:00Z") });
  const { default: ProfessionalReview, ArchiveView } = require("./ProfessionalReview.tsx");
  const { AiMarketReviewPanel } = require("./features/ai-review/AiMarketReviewPanel.tsx");
  const { readTrendPlans } = require("./trendWorkspace.ts");

  const sampleRecords = [
    { id: "m1", type: "market", date: "2026-11-20", title: "2026-11-20 市场复盘", createdAt: "2026-11-20T10:00:00Z", verdict: "偏强", score: 78, note: "半导体领涨" },
    { id: "s1", type: "stock", date: "2026-11-20", title: "贵州茅台 个股复盘", createdAt: "2026-11-20T10:05:00Z", verdict: "观察", score: 72, note: "缩量回踩" }
  ];

  const archiveHtml = renderToStaticMarkup(React.createElement(ArchiveView, {
    records: sampleRecords,
    preview: false,
    onOpen() {},
    onExport() {}
  }));
  assert.match(archiveHtml, /全部 2/);
  assert.match(archiveHtml, /市场 1/);
  assert.match(archiveHtml, /个股 1/);
  // Preserve direct-child button selector contract `.review-archive-list > button`
  assert.match(archiveHtml, /class="review-archive-list"><div class="review-archive-columns"[^>]*>.*?<\/div><button class="review-panel"/);

  // ArchiveView type filtering works interactively
  const ah = createHookHarness(ArchiveView, {
    props: {
      records: sampleRecords,
      preview: false,
      onOpen() {},
      onExport() {}
    }
  });
  t.after(() => ah.dispose());
  ah.render();
  find(ah.tree, n => n.type === "button" && /个股 1/.test(text(n))).props.onClick();
  ah.render();
  assert.match(text(ah.tree), /贵州茅台 个股复盘/);
  assert.doesNotMatch(text(ah.tree), /2026-11-20 市场复盘/);

  // AiMarketReviewPanel watchTargets -> +驾驶舱 saves plan with auction anchor note
  const originalWindow = global.window;
  const localStorage = createMemoryStorage();
  const openedReviews = [];
  global.window = createEventWindow({
    localStorage,
    stockApi: {
      getQuoteSnapshot: async () => ({ quote: { latest: 385.6 } }),
      ai: {
        status: async () => ({ configured: true }),
        cachedMarketReview: async () => ({
          previousDate: "2026-11-19",
          lookback: null,
          review: {
            asOfDate: "2026-11-20",
            model: "test-model",
            generatedAt: "2026-11-20T08:00:00Z",
            headline: "主线分歧转一致",
            confidence: "中等",
            cycle: { phase: "发酵期", reason: "连板晋级顺畅" },
            mainlines: [],
            watchTargets: [
              { name: "北方华创(002371)", role: "容量中军", note: "次日竞价量比>2且高开1%~3%观察承接" }
            ],
            nextDay: { posture: "控仓低吸", focus: [], avoid: [] },
            risks: []
          }
        }),
        marketReview: async () => null,
        lookback: async () => null
      }
    }
  });
  const mh = createHookHarness(AiMarketReviewPanel, {
    props: {
      asOfDate: "2026-11-20",
      onOpenStockReview: target => openedReviews.push(target)
    }
  });
  t.after(() => {
    mh.dispose();
    global.window = originalWindow;
  });
  mh.render();
  await mh.flush();

  button(mh.tree, "个股复盘").props.onClick();
  assert.equal(openedReviews.length, 1);
  assert.equal(openedReviews[0].code, "002371");

  await button(mh.tree, "+驾驶舱").props.onClick();
  await mh.flush();
  const plans = readTrendPlans(localStorage).plans;
  assert.equal(plans.length, 1);
  assert.equal(plans[0].candidate.security.code, "002371");
  assert.match(plans[0].note || "", /次日竞价量比>2/);
  assert.ok(ProfessionalReview);
});

test("TrendStrategyPanel, AiAgentView, AiStockReviewPanel, NewsView, and Settings safeguards work end to end", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T08:00:00Z") });
  const TrendStrategyPanel = require("./features/trend/TrendStrategyPanel.tsx").default;
  const AiAgentView = require("./features/ai-agent/AiAgentView.tsx").default;
  const { AiStockReviewPanel } = require("./features/ai-picks/AiStockReviewPanel.tsx");
  const { NewsView } = require("./features/information/NewsView.tsx");
  const { SettingsView } = require("./features/settings/SettingsView.tsx");
  const { AiSettingsCard, AI_PRESETS } = require("./features/settings/AiSettingsCard.tsx");
  const { initialSettings } = require("./domain/settings.ts");
  const { TREND_QUALITY_PRESETS } = require("./trendStrategyConfig.ts");

  // 1. TrendStrategyPanel custom-research quick reason pills when qualityDraft diverges from frozen presets
  const customQualityDraft = Object.fromEntries(
    Object.entries(TREND_QUALITY_PRESETS.balanced).map(([k, v]) => [k, k === "maxExtensionAtr" ? "2.9" : String(v)])
  );
  let changedReason = "";
  const trendHtml = renderToStaticMarkup(React.createElement(TrendStrategyPanel, {
    mode: "multi",
    onMode() {},
    strategyId: "quality-v2",
    onStrategy() {},
    selected: ["classic-v1", "quality-v2"],
    onSelected() {},
    qualityDraft: customQualityDraft,
    onQuality() {},
    scanReason: "",
    onReason: r => { changedReason = r; },
    researchStart: "",
    researchEnd: "",
    onResearchStart() {},
    onResearchEnd() {},
    onExportJournal() {},
    forceRefresh: false,
    onRefresh() {},
    disabled: false,
    status: null
  }));
  assert.match(trendHtml, /放宽均线偏离观察/);
  assert.match(trendHtml, /盘后参数探索实验/);
  assert.equal(changedReason, "");

  // 2. AiAgentView, AiStockReviewPanel, NewsView, SettingsView, AiSettingsCard
  const originalWindow = global.window;
  const localStorage = createMemoryStorage();
  const startedCalls = [];
  global.window = createEventWindow({
    localStorage,
    stockApi: {
      getQuoteSnapshot: async () => ({ quote: { latest: 385.6 } }),
      ai: {
        status: async () => ({ configured: true }),
        cachedReview: async () => null,
        review: async () => null,
        profiles: async () => ({
          profiles: [{ id: "p1", name: "Devin主力", baseUrl: "https://relay.example.com/v1", model: "claude-sonnet", hasKey: true }],
          activeId: "p1",
          max: 8
        }),
        agent: {
          state: async () => ({
            configured: true,
            model: "deepseek-chat",
            profileName: "DeepSeek",
            profileId: "",
            activeProfileId: "p1",
            profiles: [{ id: "p1", name: "DeepSeek", model: "deepseek-chat" }],
            memory: "",
            conversations: [],
            tools: []
          }),
          start: async input => {
            startedCalls.push(input);
            return { runId: "r1", conversationId: "c1" };
          },
          run: async () => ({ id: "r1", conversationId: "c1", status: "done", elapsedMs: 10, steps: [] }),
          conversation: async () => ({ id: "c1", title: "测试", focus: null, createdAt: "2026-11-20T08:00:00Z", updatedAt: "2026-11-20T08:00:00Z", messages: [] }),
          settings: async () => ({
            configured: true,
            model: "deepseek-chat",
            profileName: "DeepSeek",
            profileId: "",
            activeProfileId: "p1",
            profiles: [{ id: "p1", name: "DeepSeek", model: "deepseek-chat" }],
            memory: "",
            conversations: [],
            tools: []
          })
        }
      },
      getNewsFeed: async () => ({
        items: [
          {
            id: "n-high",
            type: "flash",
            title: "半导体大基金三期重磅投资落地",
            direction: "positive",
            importanceScore: 88,
            riskSeverity: 0,
            source: "财联社",
            sourceLevel: "B",
            sourceUrl: "https://example.com/news/1",
            publishedAt: "2026-11-20 15:10:00",
            relatedSectors: ["半导体"],
            relatedStocks: [{ code: "600519", name: "贵州茅台", secid: "1.600519", assetType: "stock" }]
          },
          {
            id: "n-low",
            type: "flash",
            title: "一般行业会议简讯",
            direction: "neutral",
            importanceScore: 40,
            riskSeverity: 0,
            source: "快讯",
            sourceLevel: "B",
            publishedAt: "2026-11-20 15:05:00",
            relatedSectors: ["综合"],
            relatedStocks: []
          }
        ],
        sourceStatus: [{ id: "cls", name: "财联社", ok: true, stale: false }],
        updatedAt: "2026-11-20T07:15:00Z",
        refreshAfterSeconds: 3600
      }),
      refreshNewsFeed: async () => ({ items: [], sourceStatus: [] })
    }
  });
  const disposers = [];
  t.after(() => {
    for (const fn of disposers) fn();
    global.window = originalWindow;
  });

  const agentHtml = renderToStaticMarkup(React.createElement(AiAgentView, {
    holdings: [{ code: "600519", name: "贵州茅台", costPrice: 1480, shares: 100 }]
  }));
  assert.match(agentHtml, /快速问我的股/);
  assert.match(agentHtml, /持仓 · 贵州茅台 ¥1480/);

  // 3. AiStockReviewPanel exposes +加入驾驶舱 for 6-digit stock
  const reviewHarness = createHookHarness(AiStockReviewPanel, {
    props: { security: { code: "600519", name: "贵州茅台", assetType: "stock" } }
  });
  disposers.push(() => reviewHarness.dispose());
  reviewHarness.render();
  await reviewHarness.flush();
  assert.match(text(reviewHarness.tree), /\+加入驾驶舱/);

  // 4. NewsView keeps 全部重要性 exclusive to announcement, supports 仅看重磅与风险 and clickable sector chip
  const flashHtml = renderToStaticMarkup(React.createElement(NewsView, {
    payload: null,
    watchlist: [],
    holdings: [{ code: "600519", name: "贵州茅台", costPrice: 1480, shares: 100 }],
    limitUps: [],
    settings: initialSettings,
    contentType: "flash",
    onContentTypeChange() {},
    onOpenStock() {}
  }));
  assert.match(flashHtml, /仅看重磅与风险/);
  assert.doesNotMatch(flashHtml, /全部重要性/);

  const nh = createHookHarness(NewsView, {
    props: {
      payload: null,
      watchlist: [],
      holdings: [{ code: "600519", name: "贵州茅台", costPrice: 1480, shares: 100 }],
      limitUps: [],
      settings: initialSettings,
      contentType: "all",
      onContentTypeChange() {},
      onOpenStock() {}
    }
  });
  disposers.push(() => nh.dispose());
  nh.render();
  await nh.flush();
  assert.match(text(nh.tree), /半导体大基金三期重磅投资落地/);
  assert.match(text(nh.tree), /一般行业会议简讯/);
  // Toggle 仅看重磅与风险 -> filters out low-importance neutral item
  button(nh.tree, "仅看重磅与风险").props.onClick();
  nh.render();
  assert.match(text(nh.tree), /半导体大基金三期重磅投资落地/);
  assert.doesNotMatch(text(nh.tree), /一般行业会议简讯/);

  // 5. SettingsView unsaved changes safeguard & 21 strategy presets contract
  const sh = createHookHarness(SettingsView, {
    props: {
      value: initialSettings,
      loadState: "ready",
      onSave: async patch => ({ ...initialSettings, ...patch })
    }
  });
  disposers.push(() => sh.dispose());
  sh.render();
  assert.doesNotMatch(text(sh.tree), /项设置修改尚未保存/);
  const presetsBox = find(sh.tree, n => n.props?.className === "strategy-presets");
  assert.equal(walk(presetsBox).filter(n => n.type === "button").length, 21);

  const slider = find(sh.tree, n => n.type === "input" && n.props?.type === "range" && n.props?.min === "3");
  slider.props.onChange({ target: { value: "12" } });
  sh.render();
  assert.match(text(sh.tree), /当前有 1 项设置修改尚未保存/);
  button(sh.tree, "放弃未保存修改").props.onClick();
  sh.render();
  assert.doesNotMatch(text(sh.tree), /项设置修改尚未保存/);

  // 6. AiSettingsCard keeps AI_PRESETS empty and 同接口新增 clones relay baseUrl
  assert.equal(AI_PRESETS.length, 0);
  const aih = createHookHarness(AiSettingsCard, {
    props: {
      hidden: false,
      draft: initialSettings,
      setDraft() {},
      onSave() {},
      saving: false,
      saveError: "",
      loadState: "ready"
    }
  });
  disposers.push(() => aih.dispose());
  aih.render();
  await aih.flush();
  button(aih.tree, "同接口新增").props.onClick();
  aih.render();
  assert.match(text(aih.tree), /已带入「Devin主力」的接口地址/);
  const inputs = walk(aih.tree).filter(n => n.type === "input");
  assert.ok(inputs.some(n => n.props?.value === "https://relay.example.com/v1"));
  assert.equal(startedCalls.length, 0);
});

test("Wave 2 research/AI UX files introduce zero new inline style={{...}} attributes under strict CSP", () => {
  const baselineMax = new Map([
    ["src/ProfessionalReview.tsx", 6],
    ["src/features/backtest/StrategyLeaderboardView.tsx", 1],
    ["src/features/backtest/BacktestView.tsx", 1],
    ["src/features/strategy-selection/StrategySignalsView.tsx", 9],
    ["src/features/trend/TrendScreenerView.tsx", 1]
  ]);
  const checkedFiles = [
    "src/ProfessionalReview.tsx",
    "src/features/ai-review/AiMarketReviewPanel.tsx",
    "src/features/backtest/StrategyLeaderboardView.tsx",
    "src/features/backtest/PortfolioBacktestView.tsx",
    "src/features/backtest/BacktestView.tsx",
    "src/features/strategy-selection/FactorScreenPanel.tsx",
    "src/features/strategy-selection/StrategySignalsView.tsx",
    "src/features/trend/TrendScreenerView.tsx",
    "src/features/trend/TrendStrategyPanel.tsx",
    "src/features/ai-agent/AiAgentView.tsx",
    "src/features/ai-picks/AiStockReviewPanel.tsx",
    "src/features/ai-picks/AiPicksView.tsx",
    "src/features/ai-picks/AiCustomBoard.tsx",
    "src/features/information/NewsView.tsx",
    "src/features/settings/SettingsView.tsx",
    "src/features/settings/AiSettingsCard.tsx"
  ];
  const root = path.resolve(__dirname, "..");
  for (const rel of checkedFiles) {
    const source = fs.readFileSync(path.join(root, rel), "utf8");
    const count = (source.match(/\bstyle=\{\{/g) || []).length;
    const allowed = baselineMax.get(rel) ?? 0;
    assert.ok(count <= allowed, `${rel} inline style={{ count (${count}) exceeded baseline (${allowed})`);
  }
});
