"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { after, before, test } = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { registerTypeScript } = require("../qa/register-typescript.cjs");

const previousCssLoader = require.extensions[".css"];
require.extensions[".css"] = () => {};

let restoreTypeScript;
const PINNED_NOW_ISO = "2026-12-11T02:30:00.000Z";

before(() => {
  restoreTypeScript = registerTypeScript();
});

after(() => {
  restoreTypeScript?.();
  if (previousCssLoader) require.extensions[".css"] = previousCssLoader;
  else delete require.extensions[".css"];
});

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? String(map.get(key)) : null),
    setItem: (key, value) => {
      map.set(String(key), String(value));
    },
    removeItem: (key) => {
      map.delete(String(key));
    },
    clear: () => {
      map.clear();
    }
  };
}

test("extracted review modules preserve formatters, archive isolation, 20-factor diagnostics, and ProfessionalReview contracts", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(PINNED_NOW_ISO) });

  const reviewFormatters = require("./features/review/reviewFormatters.ts");
  const reviewArchiveStore = require("./features/review/reviewArchiveStore.ts");
  const stockReviewModel = require("./features/review/stockReviewModel.ts");
  const reviewPrimitives = require("./features/review/ReviewPrimitives.tsx");
  const { MarketReview } = require("./features/review/MarketReviewPanel.tsx");
  const { StockReviewLegacyDetails } = require("./features/review/StockReviewLegacyDetails.tsx");
  const { ArchiveView } = require("./features/review/ArchiveView.tsx");
  const reviewEntryMod = require("./ProfessionalReview.tsx");
  const { resetSafeStorageCache } = require("./safeStorage.ts");

  // 1. Formatters & tone helpers
  assert.equal(reviewFormatters.fmt(12.345), "12.3");
  assert.equal(reviewFormatters.pct(3.45), "+3.5%");
  assert.equal(reviewFormatters.pct(-1.24), "-1.2%");
  assert.equal(reviewFormatters.money(250_000_000), "2.5亿");
  assert.equal(reviewFormatters.money(45_000), "4.5万");
  assert.equal(reviewFormatters.changeTone(1.2), "up");
  assert.equal(reviewFormatters.changeTone(-0.4), "down");
  assert.equal(reviewFormatters.changeTone(0), "");
  assert.equal(reviewFormatters.verdictTone("强势共振"), "up");
  assert.equal(reviewFormatters.verdictTone("风险观察"), "down");
  assert.equal(reviewFormatters.verdictTone("震荡分歧"), "warn");
  assert.equal(reviewFormatters.factorStateLabel({ available: false, status: "pending" }), "不计入");
  assert.equal(reviewFormatters.factorStateLabel({ available: true, status: "strong" }), "强");
  assert.equal(reviewFormatters.factorStateLabel({ available: true, status: "risk" }), "风险");
  assert.equal(reviewFormatters.factorStateLabel({ available: true, status: "neutral" }), "中性");
  assert.equal(reviewFormatters.timeText("2026-12-11T02:30:05Z"), "10:30:05");
  assert.equal(reviewFormatters.dateTimeText("2026-12-11T02:30:05Z"), "2026/12/11 10:30:05");
  assert.equal(reviewFormatters.dateTimeText("bad-date"), "--");
  assert.equal(reviewFormatters.isPreviewReviewSnapshot({ dataNature: "preview" }), true);
  assert.equal(reviewFormatters.isPreviewReviewSnapshot({ dataNature: "market" }), false);
  assert.match(reviewFormatters.previewSaveBlockedMessage(true), /隔离/);

  // 2. Named function invariants & re-exports
  assert.equal(MarketReview.name, "MarketReview");
  assert.equal(ArchiveView.name, "ArchiveView");
  assert.equal(reviewEntryMod.ArchiveView, ArchiveView);
  assert.equal(reviewEntryMod.DecisionReview, reviewPrimitives.DecisionReview);
  assert.equal(reviewEntryMod.ReviewJournal, reviewPrimitives.ReviewJournal);
  assert.equal(reviewEntryMod.FACTOR_GROUPS, stockReviewModel.FACTOR_GROUPS);
  assert.equal(reviewEntryMod.stockReviewFromPayload, stockReviewModel.stockReviewFromPayload);
  assert.equal(reviewEntryMod.ProfessionalReview, reviewEntryMod.default);

  // 3. Stock diagnostics, legacy details & archive store isolation
  const history = Array.from({ length: 65 }, (_, idx) => {
    const close = 20 + idx * 0.1;
    return {
      date: new Date(Date.UTC(2026, 8, 1 + idx)).toISOString().slice(0, 10),
      open: close - 0.05,
      high: close + 0.15,
      low: close - 0.15,
      close,
      volume: 1_200_000,
      amount: 240_000_000
    };
  });
  const diag = stockReviewModel.technicalDiagnostics(history);
  assert.equal(diag.available, true);
  assert.equal(diag.volatilityAvailable, true);
  assert.ok(diag.atrPercent !== null && diag.atrPercent > 0);

  const stockSnap = stockReviewModel.stockReviewFromPayload({
    security: { code: "600519", name: "贵州茅台", assetType: "stock" },
    quote: { code: "600519", name: "贵州茅台", latest: history.at(-1).close, amount: 300_000_000, turnover: 1.5 },
    history,
    analysis: { mrs: 78, ma5: 26.2, ma10: 25.8, ma20: 25.1, maBull: true, slopesUp: true },
    actualProvider: "eastmoney",
    updatedAt: PINNED_NOW_ISO
  });
  const legacyHtml = renderToStaticMarkup(React.createElement(StockReviewLegacyDetails, { data: stockSnap }));
  assert.match(legacyHtml, /20 因子专业复盘/);
  assert.match(legacyHtml, /多周期走势与波动复核/);
  assert.match(legacyHtml, /次日三情景推演/);

  const prevWindow = global.window;
  const localStorage = createMemoryStorage();
  global.window = {
    location: { protocol: "file:" },
    localStorage
  };
  resetSafeStorageCache();
  try {
    assert.ok(reviewArchiveStore.REVIEW_ARCHIVE_STORAGE_KEY);
    assert.ok(reviewArchiveStore.REVIEW_TAB_STORAGE_KEY);
    assert.ok(reviewArchiveStore.REVIEW_STOCK_CODE_STORAGE_KEY);

    const formalRecord = {
      id: "stock-formal-1",
      type: "stock",
      title: "贵州茅台 个股复盘",
      date: "2026-12-11",
      score: 78,
      verdict: "结构可跟踪",
      note: "测试归档",
      createdAt: PINNED_NOW_ISO,
      snapshot: { ...stockSnap, dataNature: "market" }
    };
    const previewRecord = {
      ...formalRecord,
      id: "stock-preview-1",
      snapshot: { ...stockSnap, dataNature: "preview" }
    };
    assert.equal(await reviewArchiveStore.writeArchive(formalRecord, { previewMode: false }), true);
    assert.equal(await reviewArchiveStore.writeArchive(previewRecord, { previewMode: true }), true);
    assert.deepEqual(reviewArchiveStore.readArchive(false).map((r) => r.id), ["stock-formal-1"]);
    assert.deepEqual(reviewArchiveStore.readArchive(true).map((r) => r.id), ["stock-preview-1"]);
  } finally {
    resetSafeStorageCache();
    if (prevWindow === undefined) delete global.window;
    else global.window = prevWindow;
  }

  // 4. ProfessionalReview.tsx structural invariants (static imports only, no double-casts, slim size)
  const reviewSrc = fs.readFileSync(path.join(__dirname, "ProfessionalReview.tsx"), "utf8");
  assert.doesNotMatch(reviewSrc, /\bas unknown as\b/, "widened ReviewArchiveRecord['aiReview'] must eliminate double-casts");
  assert.doesNotMatch(reviewSrc, /\bimport\s*\(/, "ProfessionalReview must use static ES imports only");
  assert.doesNotMatch(reviewSrc, /\blazy\s*\(/, "ProfessionalReview must not use React.lazy");
  assert.ok(reviewSrc.split(/\r?\n/).length <= 850, "ProfessionalReview.tsx must stay modularized below 850 lines");

  const entrySrc = fs.readFileSync(path.join(__dirname, "review-entry.tsx"), "utf8");
  assert.match(entrySrc, /loadSafeLocalJson/);
  assert.doesNotMatch(entrySrc, /JSON\.parse\(window\.localStorage/);
});

test("extracted backtest modules unify quick targets, keep 0 inline style={{ in portfolio views, and avoid forbidden hooks in single-stock helpers", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(PINNED_NOW_ISO) });

  const quickTargets = require("./features/backtest/backtestQuickTargets.ts");
  const pbtModel = require("./features/backtest/portfolioBacktestModel.ts");
  const { EquityCurve } = require("./features/backtest/PortfolioEquityCurve.tsx");
  const { PortfolioResultsSection } = require("./features/backtest/PortfolioResultsSection.tsx");
  const pbtViewMod = require("./features/backtest/PortfolioBacktestView.tsx");
  const { renderBacktestAdvancedOptions } = require("./features/backtest/backtestAdvancedOptions.tsx");
  const detailSections = require("./features/backtest/backtestDetailSections.tsx");
  const { normalizeBacktestDraft } = require("./features/backtest/backtestModel.ts");
  const { saveQuickObservationPlan } = require("./trendWorkspace.ts");

  // 1. Shared strategy definitions & quick target collection
  const defs = quickTargets.normalizeVerifiedStrategyDefinitions({
    strategies: [
      { id: "pullback", name: "缩量回踩", featured: true },
      { id: "old_rule", name: "旧战法", retired: true }
    ]
  });
  assert.equal(defs.length, 2);
  assert.equal(defs[1].name, "旧战法（已下线）");

  const prevWindow = global.window;
  const localStorage = createMemoryStorage();
  saveQuickObservationPlan(localStorage, {
    code: "300750",
    name: "宁德时代",
    secid: "0.300750",
    referencePrice: 230,
    asOf: "2026-12-11",
    reason: "测试计划",
    source: "测试"
  });
  global.window = {
    localStorage,
    stockApi: {
      getHoldings: async () => [
        { code: "600519", name: "贵州茅台", shares: 100 },
        { code: "510300", name: "沪深300ETF", assetType: "etf", shares: 500 }
      ],
      getWatchlist: async () => [{ code: "002594", name: "比亚迪", favorite: true }]
    }
  };
  try {
    const quickStocks = await quickTargets.collectQuickBacktestStocks();
    assert.deepEqual(
      quickStocks.map((item) => [item.security.code, item.tag]),
      [
        ["600519", "持仓"],
        ["300750", "驾驶舱"]
      ],
      "collectQuickBacktestStocks filters non-stock ETFs and collects holdings + active cockpit plans"
    );
    const favs = await quickTargets.collectBacktestTargetItems("favorites");
    assert.equal(favs.label, "自选监控");
    assert.deepEqual(favs.items.map((s) => s.code), ["002594"]);
  } finally {
    if (prevWindow === undefined) delete global.window;
    else global.window = prevWindow;
  }

  // 2. Portfolio backtest model, curve & results section
  assert.equal(pbtViewMod.EquityCurve, EquityCurve);
  assert.equal(pbtViewMod.validateAccountField, pbtModel.validateAccountField);
  assert.equal(pbtModel.validateAccountField("startingCapital", "300000"), "");
  assert.match(pbtModel.validateAccountField("startingCapital", "500"), /10,000/);
  assert.equal(pbtModel.formatPercent(6.25), "+6.25%");
  assert.equal(pbtModel.formatPercent(0), "0.00%");
  assert.equal(pbtModel.formatPercent(-2.1), "-2.10%");

  const sampleResult = {
    generatedAt: PINNED_NOW_ISO,
    metrics: { totalReturnPercent: 8.4, maxDrawdownPercent: -3.2, winRatePercent: 66.7, completedTrades: 3 },
    settings: { startingCapital: 300_000 },
    equityCurve: [
      { date: "2026-12-09", equity: 300_000, drawdownPercent: 0 },
      { date: "2026-12-10", equity: 312_500, drawdownPercent: 0 },
      { date: "2026-12-11", equity: 325_200, drawdownPercent: 0 }
    ],
    contributions: [{ code: "600519", name: "贵州茅台", netPnl: 25_200, contributionPercent: 8.4, returnPercent: 12.1, tradeCount: 3, winRatePercent: 66.7 }],
    trades: [{ id: "t1", code: "600519", name: "贵州茅台", signalDate: "2026-12-08", entryDate: "2026-12-09", exitDate: "2026-12-11", entryPrice: 1480, exitPrice: 1606, shares: 200, netPnl: 25_200, netReturnPercent: 8.51, strategyIds: ["pullback"] }]
  };
  const curve = pbtModel.normalizeEquityCurve(sampleResult);
  const contribs = pbtModel.normalizeContributions(sampleResult);
  const trades = pbtModel.normalizeTrades(sampleResult);
  const timeline = pbtModel.normalizeSignalTimeline(sampleResult, trades, pbtModel.normalizeDefinitions(defs), []);
  const groups = pbtModel.groupSignalTimeline(timeline);

  const resultsHtml = renderToStaticMarkup(
    React.createElement(PortfolioResultsSection, {
      result: sampleResult,
      basketLength: 1,
      resultStartingCapital: 300_000,
      resultSetupChanged: false,
      equityCurve: curve,
      contributions: contribs,
      trades,
      signalTimeline: timeline,
      signalDateGroups: groups
    })
  );
  assert.match(resultsHtml, /共享账户回测结果/);
  assert.match(resultsHtml, /2026\/12\/11 10:30:00/);
  assert.match(resultsHtml, /\+8\.40%/);
  assert.match(resultsHtml, /贵州茅台/);

  // 0 style={{ strictly enforced across all portfolio backtest files
  for (const rel of [
    "features/backtest/PortfolioBacktestView.tsx",
    "features/backtest/PortfolioEquityCurve.tsx",
    "features/backtest/PortfolioResultsSection.tsx",
    "features/backtest/portfolioBacktestModel.ts"
  ]) {
    const src = fs.readFileSync(path.join(__dirname, rel), "utf8");
    assert.equal((src.match(/\bstyle=\{\{/g) || []).length, 0, `${rel} must contain 0 inline style={{`);
  }

  // 3. Single-stock BacktestView plain render helpers contain zero React hooks
  const draft = normalizeBacktestDraft({ securityCode: "600519", startDate: "2024-01-02" });
  const advHtml = renderToStaticMarkup(
    renderBacktestAdvancedOptions({
      draft,
      setNumber() {},
      onBenchmarkChange() {}
    })
  );
  assert.match(advHtml, /高级参数（成本、基准和准入条件）/);
  assert.match(advHtml, /沪深300/);

  const ledgerHtml = renderToStaticMarkup(
    detailSections.renderBacktestTradeLedger({
      entryPriceMode: "next_open",
      tradeLedger: [{ sequence: 1, strategyIds: ["pullback"], signalDate: "2026-12-01", entryDate: "2026-12-02", entryPrice: 1500, exitDate: "2026-12-09", exitPrice: 1560, netReturnPercent: 4, profitAmount: 6000, cumulativeReturnPercent: 4 }],
      tradeLedgerPage: 1,
      onPageChange() {},
      verifiedStrategyNameById: new Map([["pullback", "缩量回踩"]])
    })
  );
  assert.match(ledgerHtml, /组合逐笔买卖与收益/);
  assert.match(ledgerHtml, /缩量回踩/);

  for (const rel of [
    "features/backtest/BacktestView.tsx",
    "features/backtest/backtestAdvancedOptions.tsx",
    "features/backtest/backtestDetailSections.tsx",
    "features/backtest/backtestQuickTargets.ts"
  ]) {
    const src = fs.readFileSync(path.join(__dirname, rel), "utf8");
    assert.doesNotMatch(src, /\b(?:useMemo|useCallback|React\.memo)\b/, `${rel} must not call useMemo/useCallback/React.memo`);
  }
});

test("formatAiStamp and shortTime render deterministic Asia/Shanghai timestamps and safely guard invalid dates", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(PINNED_NOW_ISO) });
  const { formatAiStamp } = require("./features/strategy-selection/aiSelectionModel.ts");
  const { shortTime } = require("./features/ai-agent/agentModel.ts");

  const originalTz = process.env.TZ;
  try {
    process.env.TZ = "America/Los_Angeles";
    assert.equal(formatAiStamp("2026-12-11T02:30:00Z"), "2026/12/11 10:30:00");
    for (const bad of ["", null, undefined, "not-a-timestamp", Number.NaN]) {
      assert.equal(formatAiStamp(bad), "");
      assert.equal(formatAiStamp(bad, "--"), "--");
    }
    assert.equal(shortTime("2026-12-11T01:15:00Z", new Date(PINNED_NOW_ISO)), "09:15");
    assert.equal(shortTime("2026-11-05T01:15:00Z", new Date(PINNED_NOW_ISO)), "11月5日");
    assert.equal(shortTime("2025-12-31T17:00:00Z", new Date(PINNED_NOW_ISO)), "1月1日", "crosses UTC year boundary into current Shanghai year");
    assert.equal(shortTime("2025-12-31T15:00:00Z", new Date(PINNED_NOW_ISO)), "2025-12-31", "stays in prior Shanghai year");
    assert.equal(shortTime("invalid", new Date(PINNED_NOW_ISO)), "");
  } finally {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  }

  for (const rel of [
    "features/ai-picks/AiStockReviewPanel.tsx",
    "features/ai-picks/AiCustomBoard.tsx",
    "features/ai-picks/AiPicksView.tsx",
    "features/ai-review/AiMarketReviewPanel.tsx",
    "features/ai-review/AiInterpretPanel.tsx",
    "features/backtest/BacktestView.tsx",
    "features/backtest/PortfolioBacktestView.tsx",
    "features/backtest/StrategyLeaderboardView.tsx",
    "features/strategy-selection/StrategySignalsView.tsx",
    "features/strategy-selection/SelectionKline.tsx",
    "features/trend/TrendScreenerView.tsx"
  ]) {
    const src = fs.readFileSync(path.join(__dirname, rel), "utf8");
    assert.doesNotMatch(src, /Asia\/Shanghai/, `${rel} must delegate Shanghai formatting to dateUtils / formatAiStamp`);
  }
});
