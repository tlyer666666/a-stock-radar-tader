"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { registerTypeScript } = require("../qa/register-typescript.cjs");
const restoreTs = registerTypeScript();
test.after(restoreTs);

const {
  buildStrategySelectionReport,
  summarizeSamples,
  DAILY_PLAN_RULE
} = require("./strategy-signal-engine.cjs");
const { mergeSelectionReports } = require("./strategy-selection-service.cjs");
const { settlePick } = require("./daily-plan-journal.cjs");
const { priceBasisIssueAt } = require("./quant-history-safety.cjs");
const {
  priceLimitRate,
  upperLimitPrice,
  isLimitUpBar
} = require("./price-limit-rules.cjs");
const { compileCustomStrategy, normalizeCustomStrategy } = require("./custom-strategy.cjs");
const { registerSectorIpc } = require("./ipc/sector.ipc.cjs");
const {
  compactExternalSnapshot,
  computeRegimeWeightProfile
} = require("./strategy-intelligence.cjs");
const { isAppDataFileName } = require("./user-data-migration.cjs");
const { repairJsonStringLiterals, parseModelJson } = require("./ai-client.cjs");
const { createAiService } = require("./ai-service.cjs");
const { normalizePlan, evaluateSignal } = require("./decision-signals.cjs");

test("[Track A / P0] mergeSelectionReports aggregates dailyPlan market trend and candidates across <500-stock chunks", () => {
  const asOfDate = "2026-12-02";
  const makeChunkHistories = (startCode, count, pct) => {
    const out = {};
    for (let i = 0; i < count; i += 1) {
      const code = String(startCode + i).padStart(6, "0");
      const rows = Array.from({ length: 70 }, (_, k) => ({
        date: k === 69 ? asOfDate : `2026-09-${String((k % 28) + 1).padStart(2, "0")}`,
        open: 10,
        high: 10.2,
        low: 9.8,
        close: k === 69 ? 10 * (1 + pct / 100) : 10,
        volume: 100000,
        amount: 100000000
      }));
      out[code] = rows;
    }
    return out;
  };

  // Chunk 1 & Chunk 2 each have 300 stocks (< 500 per chunk!), combined = 600 >= 500
  const h1 = makeChunkHistories(600000, 300, 2.5);
  const h2 = makeChunkHistories(600300, 300, 2.5);
  h2["600599"] = Array.from({ length: 70 }, (_, k) => ({
    date: k === 69 ? asOfDate : `2026-09-${String((k % 28) + 1).padStart(2, "0")}`,
    open: 6.5,
    high: 6.6,
    low: 6.0,
    close: k === 69 ? 6.6 : 8.5,
    volume: 100000,
    amount: 100000000
  }));

  const chunk1 = buildStrategySelectionReport([], h1, [], { asOfDate, includeBuiltIn: false });
  const chunk2 = buildStrategySelectionReport([], h2, [], { asOfDate, includeBuiltIn: false });
  chunk2.strategies = [{
    id: DAILY_PLAN_RULE.strategyId,
    name: "深跌底部首板",
    stocks: [{ code: "600599", name: "深跌测试", secid: "1.600599", signalDate: asOfDate, signalStrength: 88 }]
  }];
  chunk2.dailyPlanChunk.candidateMetrics["600599"] = { close: 6.6, low: 6.0, ma60Gap: -21.8 };

  assert.equal(chunk1.dailyPlan.canTrade, false, "single 300-stock chunk alone has <500 sample");
  const merged = mergeSelectionReports([chunk1, chunk2]);
  assert.equal(merged.dailyPlanChunk, undefined, "internal chunk accumulator stripped after merge");
  assert.equal(merged.dailyPlan.canTrade, true, "merged 600-stock scan unlocks dailyPlan");
  assert.equal(merged.dailyPlan.market.sample, 600);
  assert.equal(merged.dailyPlan.picks.length, 1);
  assert.equal(merged.dailyPlan.picks[0].code, "600599");
});

test("[Track A / P0] dailyPortfolioReturns preserves 1/H tranche maxDrawdown AND exposes full concurrency-adjusted activeCohortMaxDrawdown", () => {
  // Single 5-day -15% trade: 1/H tranche drawdown = -3%, activeCohortMaxDrawdown = full -15%
  const single = summarizeSamples([
    { code: "600001", signalDate: "2026-01-05", entryDate: "20260106", exitDate: "20260112", holdingTradingDays: 5, netReturn: -15, grossReturn: -15 }
  ]);
  assert.ok(Math.abs(single.maxDrawdown - (-3)) < 0.01, `expected -3% 1/H tranche drawdown, got ${single.maxDrawdown}`);
  assert.ok(Math.abs(single.activeCohortMaxDrawdown - (-15)) < 0.01, `expected -15% active cohort drawdown, got ${single.activeCohortMaxDrawdown}`);

  // Two non-overlapping -10% trades compound to -19% on activeCohortMaxDrawdown
  const sequential = summarizeSamples([
    { code: "600001", signalDate: "2026-01-05", entryDate: "2026-01-06", exitDate: "2026-01-12", holdingTradingDays: 5, netReturn: -10, grossReturn: -10 },
    { code: "600002", signalDate: "2026-02-02", entryDate: "2026-02-03", exitDate: "2026-02-09", holdingTradingDays: 5, netReturn: -10, grossReturn: -10 }
  ]);
  assert.ok(Math.abs(sequential.activeCohortMaxDrawdown - (-19)) < 0.05, `expected -19% active cohort drawdown, got ${sequential.activeCohortMaxDrawdown}`);
});

test("[Track A / P0 & P1] daily-plan-journal skips verified ex-dividend splits & defers locked limit-down exits; ETF 20% & basis safety", () => {
  // 10转10 split during hold window (preClose = 5 vs prior close = 10) must NOT settle a fake -50% stop-out
  const splitRows = [
    { date: "2026-11-24", open: 9.5, high: 10, low: 9.4, close: 10, preClose: 9.1 },
    { date: "2026-11-25", open: 10.1, high: 10.3, low: 9.9, close: 10.2, preClose: 10 },
    { date: "2026-11-26", open: 5.1, high: 5.2, low: 5.0, close: 5.1, preClose: 5.1, changePct: 0 }, // 10转10 ex-right day!
    { date: "2026-11-27", open: 5.2, high: 5.3, low: 5.1, close: 5.2, preClose: 5.1 }
  ];
  const splitResult = settlePick({ code: "600001", name: "除权样本", maxBuyPrice: 10.3, stopPrice: 9.1 }, splitRows, "2026-11-24", 5);
  assert.equal(splitResult.status, "skipped");
  assert.match(splitResult.reason, /除权除息/);

  // Verified preClose/changePct matching rawReturn does NOT trigger false-positive unexplained_price_discontinuity
  const verifiedBar = [
    { date: "2026-11-24", close: 0.65 },
    { date: "2026-11-25", close: 0.72, preClose: 0.65, changePct: 10.77 }
  ];
  assert.equal(priceBasisIssueAt(verifiedBar, 1, "600001", "低价股"), null);

  // 20% STAR/ChiNext ETFs & 0.001 tick rounding
  assert.equal(priceLimitRate("588000", "科创50ETF", "2026-11-25"), 0.2);
  assert.equal(priceLimitRate("159915", "创业板ETF", "2026-11-25"), 0.2);
  assert.equal(upperLimitPrice(1.234, { date: "2026-11-25" }, "588000", "科创50ETF"), 1.481);
  assert.equal(isLimitUpBar(1.234, { date: "2026-11-25", high: 1.481, close: 1.481 }, "588000", "科创50ETF"), true);

  // Custom strategy using ONLY pattern:* conditions is not blocked by legacy riskVeto when no recent limit-up exists
  const normalizedCustom = normalizeCustomStrategy({
    id: "custom-pattern-only",
    name: "放量大阳组合",
    universe: "limit_pool",
    minMatchPercent: 100,
    conditions: [{ ref: "pattern:volume_rebound_hold", required: true }]
  }, { patternIds: new Set(["volume_rebound_hold"]) });
  const compiled = compileCustomStrategy(normalizedCustom, {
    patternMatchers: new Map([["volume_rebound_hold", f => f.volumeRebound === true]]),
    patternNames: new Map([["volume_rebound_hold", "下跌后放量大阳"]])
  });
  const evalRes = compiled.evaluate({
    securityCode: "600001",
    volumeRebound: true,
    legacyFactors: { hasEvent: false, factors: { riskVeto: false } }
  });
  assert.equal(evalRes.passed, true);
});

test("[Track B / P1] sector.ipc & compactExternalSnapshot handle live { industries } board + review.ecology, and null emotionScore never forces ice regime", async () => {
  const handlers = new Map();
  let captured = null;
  registerSectorIpc({
    handleTrustedIpc: (ch, fn) => handlers.set(ch, fn),
    settingsForService: () => ({}),
    recordExternalFactorSnapshot: snap => { captured = snap; },
    getSectorClassifications: () => ({}),
    getSectorCatalog: () => ({}),
    getSectorQuotes: () => ({}),
    getSectorDetail: () => ({}),
    cancelSectorRequest: () => ({}),
    getLimitUpSectorBoard: () => [],
    getSectorStrengthBoard: async () => ({ industries: [{ name: "半导体", changePct: 4.1 }], concepts: [] }),
    getSectorLimitUpCount: () => ({}),
    searchSectors: () => [],
    getConceptChain: () => ({}),
    analyzeSector: () => ({})
  });
  await handlers.get("market:sector-strength")({}, {});
  assert.ok(captured && Array.isArray(captured.sectorBoard) && captured.sectorBoard[0].name === "半导体");

  const snap = compactExternalSnapshot({
    review: {
      date: "2026-12-02",
      score: 66,
      regime: { name: "主升偏强" },
      market: { upCount: 3600, stockCount: 5000, breadth: 0.72 },
      ecology: { promotionRate: 0.35, failedRate: 0.18, maxHeight: 6, limitUpCount: 78, limitDownCount: 4 },
      focusSectors: [{ name: "半导体" }, { name: "机器人" }]
    }
  });
  assert.equal(snap.promotionRate, 0.35);
  assert.equal(snap.breakRate, 0.18);
  assert.equal(snap.maxHeight, 6);
  assert.equal(snap.advanceRatio, 0.72);
  assert.deepEqual(snap.topSectors, ["半导体", "机器人"]);

  // Null emotionScore must NOT become Number(null) === 0 ("ice" regime)
  const neutralProfile = computeRegimeWeightProfile({ emotionScore: null, breakRate: null, promotionRate: null, limitUpCount: null });
  assert.notEqual(neutralProfile.regimeId, "ice");

  // User data migration includes decision-signals, alert-rules, rss-feeds, daily-plan-journal, strategy-leaderboard
  for (const name of ["decision-signals.json", "alert-rules.json", "rss-feeds.json", "daily-plan-journal.json", "strategy-leaderboard.json"]) {
    assert.equal(isAppDataFileName(name), true, name);
  }
});

test("[Track C / P0 & P1] repairJsonStringLiterals handles inline list quotes & invalid \\% escapes; ai-service string framework & empty codes; decision-signals T+1 & bearish stop/target", async () => {
  const broken = '{"answer":"关注\\"半导体\\", \\"机器人\\"两大方向，胜率约 70\\%\n第二行","stance":"偏多"}';
  const repaired = repairJsonStringLiterals(broken);
  const parsed = JSON.parse(repaired);
  assert.match(parsed.answer, /"半导体", "机器人"/);
  assert.equal(parseModelJson(broken).stance, "偏多");

  // String value.framework in saved entries + cachedCustom([]) empty guard
  const entries = [
    {
      key: "rank:2026-11-25:demo",
      kind: "rank",
      savedAt: "2026-11-25T08:00:00Z",
      value: {
        asOfDate: "2026-11-25",
        model: "deepseek-chat",
        framework: "右侧主升框架",
        items: [{ code: "600519", name: "贵州茅台", score: 82, rating: "重点关注" }]
      }
    }
  ];
  const svc = createAiService({
    getConfig: () => ({ baseUrl: "https://api.example.com/v1", model: "demo", apiKey: "k" }),
    listProfiles: () => ({ profiles: [{ id: "p1", name: "demo", baseUrl: "https://api.example.com/v1", model: "demo", apiKey: "k", useForRank: true }], activeId: "p1" }),
    resolveProfile: () => ({ id: "p1", name: "demo", baseUrl: "https://api.example.com/v1", model: "demo", apiKey: "k" }),
    evaluateOutcomes: async () => ({ "600519": { t1: 2.1, t3: 4.5, t5: 6.2, maxDrawdownPct: -1.1, stopHit: false } }),
    store: { read: () => ({ version: 1, entries }), write: () => {} }
  });
  assert.equal(svc.cachedCustom([]), null, "empty custom stock list must not return stale previously-deleted stocks");
  const board = await svc.outcomesLeaderboard({ days: 30 });
  assert.equal(board.byFramework[0].label, "右侧主升框架");

  // normalizePlan guards stopLoss >= targetPrice even without entryLow/referencePrice
  const contradicted = normalizePlan({ action: "buy", horizon: "5d", stopLoss: 15, targetPrice: 12 });
  assert.equal(contradicted.plan.action, "watch");
  assert.match(contradicted.guardrail, /止损价不低于目标价/);

  // T+1 stock limit-watch does NOT count fill-day intraday high before dip as targetHit; bearish signal tracks upside stopHit & downside targetHit
  const limitWatchOutcomes = evaluateSignal({
    code: "600519",
    assetType: "stock",
    action: "watch",
    createdAt: "2026-12-02T08:00:00Z",
    entryLow: 10.0,
    entryHigh: 10.2,
    stopLoss: 9.5,
    targetPrice: 10.8,
    guardrail: ""
  }, [
    { date: "2026-12-02", open: 10.5, high: 10.6, low: 10.4, close: 10.5 },
    { date: "2026-12-03", open: 10.6, high: 10.95, low: 10.1, close: 10.3 } // high 10.95 happened on fill day (T+1 un-sellable!)
  ]);
  assert.equal(limitWatchOutcomes[1].triggered, true);
  assert.equal(limitWatchOutcomes[1].targetHit, false, "A-share T+1 stock cannot hit take-profit target on fill day");

  const bearishOutcomes = evaluateSignal({
    code: "600519",
    assetType: "stock",
    action: "sell",
    createdAt: "2026-12-02T08:00:00Z",
    referencePrice: 20,
    stopLoss: 21.5,
    targetPrice: 18.0,
    guardrail: ""
  }, [
    { date: "2026-12-03", open: 20.2, high: 21.8, low: 19.9, close: 20.5 }
  ]);
  assert.equal(bearishOutcomes[1].stopHit, true);
  assert.equal(bearishOutcomes[1].verdict, "miss");
});

test("[Track D & E / P0 & P1] monitor cross-day/auction rules, ETF fees & T+0 paper rules, T-engine open-leg PnL, QuickPlan manualOverride, leaderboard null sort & review CSS", () => {
  const { evaluateStockMonitor } = require("../src/stockMonitorRules.ts");
  const {
    calcAshareBuyFee,
    calcAshareSellFee,
    paperMatchBlock,
    paperQuoteEvidence
  } = require("../src/features/paper-simulation/paperTradingRules.ts");
  const { settleTrades, normalizeTConfig } = require("../src/features/t-assistant/tEngine.ts");
  const { computeInitialPlanValues } = require("../src/components/QuickPlanModal.tsx");
  const { writeTrendPlans, saveQuickObservationPlan, trendPlanId } = require("../src/trendWorkspace.ts");
  const { TREND_QUALITY_PRESETS } = require("../src/trendStrategyConfig.ts");
  const { rowEdge, sortLeaderboardRows } = require("../src/features/backtest/leaderboardModel.ts");

  // 1. Monitor cross-day reset & 09:20 call-auction zero-turnover guard
  const rule = { enabled: true, mode: "all", cooldownMinutes: 5, conditions: [{ id: "1", field: "turnover", operator: "lte", value: 1 }] };
  const auctionMs = Date.parse("2026-11-19T09:20:00+08:00");
  const auctionEval = evaluateStockMonitor(rule, {
    fetchedAt: new Date(auctionMs).toISOString(),
    quote: { latest: 10, turnover: 0, updatedAt: new Date(auctionMs).toISOString() }
  }, undefined, auctionMs);
  assert.equal(auctionEval.status, "unavailable", "09:20 call-auction 0 turnover must not establish/trigger lte rule");

  const day1Ms = Date.parse("2026-11-19T14:50:00+08:00");
  const day2Ms = Date.parse("2026-11-20T09:35:00+08:00");
  const priceRule = { enabled: true, mode: "all", cooldownMinutes: 5, conditions: [{ id: "p", field: "latest", operator: "gte", value: 10 }] };
  const d1 = evaluateStockMonitor(priceRule, { fetchedAt: new Date(day1Ms).toISOString(), quote: { latest: 10.5, updatedAt: new Date(day1Ms).toISOString() } }, undefined, day1Ms);
  assert.equal(d1.runtime.matched, true);
  const d2 = evaluateStockMonitor(priceRule, { fetchedAt: new Date(day2Ms).toISOString(), quote: { latest: 10.6, updatedAt: new Date(day2Ms).toISOString() } }, d1.runtime, day2Ms);
  assert.equal(d2.status, "baseline", "new trading day resets baseline instead of staying stuck in yesterday matched state");

  // 2. ETF stamp-tax/transfer-fee exemption, T+0 same-day sell, and after-close 15:00 quoteAt staleness
  assert.equal(calcAshareBuyFee(100000, 0.03, "513180"), 30);
  assert.equal(calcAshareSellFee(100000, 0.03, "513180"), 30, "ETF sell exempts 0.05% stamp tax & transfer fee");
  assert.ok(calcAshareSellFee(100000, 0.03, "600519") > 80, "A-share stock sell includes stamp tax");

  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
  const t0EtfPos = {
    code: "513180",
    name: "恒生科技ETF",
    quoteName: "恒生科技ETF",
    latestPrice: 0.65,
    openedAt: `${today}T02:00:00Z`,
    quoteDate: today,
    quoteVolume: 100000,
    quotePreClose: 0.64
  };
  assert.equal(paperMatchBlock(t0EtfPos, "sell", 0.65, new Date("2026-11-19T10:30:00+08:00")), "", "T+0 cross-border ETF allows same-day sell");

  const afterHoursEvidence = paperQuoteEvidence({
    security: { code: "600519", name: "贵州茅台", secid: "1.600519" },
    updatedAt: "2026-11-19T19:00:00+08:00",
    quote: { name: "贵州茅台", latest: 1500, preClose: 1490, volume: 10000, quoteAt: "2026-11-19T15:00:00+08:00" },
    history: []
  });
  assert.equal(afterHoursEvidence.quoteAt, "2026-11-19T19:00:00+08:00", "15:00 closing quote fetched at 19:00 advances quoteAt to block after-hours fills");

  // 3. T-Assistant open leg does not prematurely deduct fee from realized PnL
  const openOnly = settleTrades([{ id: "1", side: "sell", price: 10.5, shares: 1000, time: "10:00" }], normalizeTConfig({ baseShares: 2000, sellableShares: 2000, costPrice: 10 }, "600000"), "600000");
  assert.ok(openOnly.stats.fees > 0);
  assert.equal(openOnly.stats.realized, 0, "unclosed open T leg has 0 realized PnL");
  assert.equal(openOnly.stats.newCost, 10, "unclosed open T leg does not inflate base cost");

  // 4. QuickPlanTarget stopPrice/targetPrice prefill & manualOverride >8% risk writeTrendPlans
  const prefilled = computeInitialPlanValues({ code: "300750", name: "宁德时代", referencePrice: 210.5, stopPrice: 198, targetPrice: 236 });
  assert.equal(prefilled.stopPrice, "198.00");
  assert.equal(prefilled.targetPrice, "236.00");
  assert.equal(prefilled.hasPrefill, true);

  const mem = new Map();
  const mockStorage = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const savedObs = saveQuickObservationPlan(mockStorage, { code: "300750", name: "宁德时代", secid: "0.300750", referencePrice: 200 });
  assert.equal(savedObs.ok, true);
  const patchedCandidate = {
    ...savedObs.plan.candidate,
    stage: "signal",
    strategy: { id: "quality-v2", version: "2.0.0", configHash: "a".repeat(64), config: { ...TREND_QUALITY_PRESETS.robust } },
    primaryPattern: "A",
    quality: { atr14Previous: 4, extensionAtr: 0.5, closeLocation: 0.8, volumeRatio: 1.1, volumeMedian20: 10000, ma60Rising: true, relativeStrengthPositive: true, holdingMa20Count: 3, stopDistanceAtr: 1.5 },
    plan: { entryType: "close-confirmation", stop: 176, minEntry: 198, maxEntry: 202, maxRiskPercent: 12.87, holdingDays: "3~10 个交易日", manualOverride: true }
  };
  const patchedPlan = {
    ...savedObs.plan,
    id: trendPlanId(patchedCandidate, savedObs.plan.isPreview),
    candidate: patchedCandidate
  };
  assert.equal(writeTrendPlans(mockStorage, [patchedPlan]), true, "manualOverride allows >8% risk plan on quality-v2 candidate");

  // 5. Leaderboard null edge stays null (never coerced to 0) and sorts below negative edges
  const nullRow = { id: "s_null", rank: 2, horizons: { "5": { dayWeightedEdge: null, edgeVsBaseline: null, winRate: null } } };
  const negRow = { id: "s_neg", rank: 1, horizons: { "5": { dayWeightedEdge: -1.8, edgeVsBaseline: -1.8, winRate: 42 } } };
  assert.equal(rowEdge(nullRow, "5"), null);
  const sorted = sortLeaderboardRows([nullRow, negRow], { column: "edge", direction: "desc" }, "5");
  assert.deepEqual(sorted.map(r => r.id), ["s_neg", "s_null"], "null edge must rank after real negative edge, not above it as 0.0%");

  // 6. Standalone review window CSS bundle includes stock-monitor.css and ai-agent.css
  const reviewCss = fs.readFileSync(path.join(__dirname, "..", "src", "styles", "review-index.css"), "utf8");
  assert.match(reviewCss, /stock-monitor\.css/);
  assert.match(reviewCss, /ai-agent\.css/);
});
