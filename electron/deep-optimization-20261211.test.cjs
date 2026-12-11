"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { loadServices } = require("../qa/service-fixture.cjs");
const { registerTypeScript } = require("../qa/register-typescript.cjs");

const PINNED_TRADING_NOW = Date.parse("2026-12-11T10:30:00+08:00");
const PINNED_AFTERNOON_OPEN = Date.parse("2026-12-11T13:00:05+08:00");
const PINNED_MONDAY_OPEN = Date.parse("2026-12-14T09:35:00+08:00");

function buildTrendingBars(count, startPrice = 10, endDate = "2026-12-11") {
  const endMs = Date.parse(`${endDate}T00:00:00Z`);
  const dates = [];
  let cursor = endMs;
  while (dates.length < count) {
    const d = new Date(cursor);
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      dates.push(d.toISOString().slice(0, 10));
    }
    cursor -= 86_400_000;
  }
  dates.reverse();
  const rows = [];
  let prevClose = startPrice;
  for (let i = 0; i < dates.length; i += 1) {
    const close = Number((prevClose * (1 + (i % 5 === 2 ? -0.008 : 0.012))).toFixed(2));
    const open = Number((prevClose * 1.001).toFixed(2));
    const high = Number((Math.max(open, close) * 1.01).toFixed(2));
    const low = Number((Math.min(open, close) * 0.992).toFixed(2));
    rows.push({
      date: dates[i],
      open,
      high,
      low,
      close,
      preClose: prevClose,
      change: Number((close - prevClose).toFixed(2)),
      changePct: Number((((close - prevClose) / prevClose) * 100).toFixed(2)),
      volume: 150_000 + i * 1000,
      amount: Math.round((150_000 + i * 1000) * 100 * close),
      turnover: 2.4
    });
    prevClose = close;
  }
  return rows;
}

test("P0-1: single-stock verified strategy backtest passes maxSingleStockShare=1 so buildStabilityAudit does not fail 35% cap", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_TRADING_NOW });
  const engine = require("./strategy-signal-engine.cjs");
  const { buildValidation, resolvedOptions } = engine.__test;

  const samples = Array.from({ length: 80 }, (_, idx) => {
    const signalMs = Date.UTC(2025, 6, 1) + idx * 10 * 86_400_000;
    const signalDate = new Date(signalMs).toISOString().slice(0, 10);
    const entryDate = new Date(signalMs + 86_400_000).toISOString().slice(0, 10);
    const exitDate = new Date(signalMs + 6 * 86_400_000).toISOString().slice(0, 10);
    const netReturn = 1.8 + (idx % 4) * 0.5;
    return {
      code: "600519",
      name: "贵州茅台",
      signalDate,
      entryDate,
      exitDate,
      holdingTradingDays: 5,
      netReturn,
      grossReturn: netReturn + 0.25,
      benchmarkReturn: 0.3,
      excessReturn: netReturn - 0.3,
      maxAdverseExcursion: -1.5
    };
  });

  const defaultOpts = resolvedOptions({
    minSamples: 6,
    minIndependentSignalDays: 6,
    minOutOfSampleSamples: 4,
    minWalkForwardFoldSamples: 2,
    walkForwardFolds: 2
  });
  assert.equal(defaultOpts.maxSingleStockShare, 0.35);

  const singleStockOpts = resolvedOptions({
    minSamples: 6,
    minIndependentSignalDays: 6,
    minOutOfSampleSamples: 4,
    minWalkForwardFoldSamples: 2,
    walkForwardFolds: 2,
    maxSingleStockShare: 1
  });
  assert.equal(singleStockOpts.maxSingleStockShare, 1);

  const validationDefault = buildValidation(samples, 0, {}, defaultOpts);
  const validationSingle = buildValidation(samples, 0, {}, singleStockOpts);

  assert.equal(validationDefault.stability.maxSingleStockShare, 1);
  assert.equal(validationDefault.stability.accepted, false);
  assert.match(String(validationDefault.stability.reason), /单只股票样本占比超过35%/);

  assert.equal(
    validationSingle.stability.accepted,
    true,
    `single-stock stability should pass when maxSingleStockShare=1, got: ${validationSingle.stability.reason}`
  );
  assert.equal(
    validationSingle.accepted,
    true,
    `single-stock validation should pass end-to-end when maxSingleStockShare=1, got: ${validationSingle.reason}`
  );
});

test("P0-2: security-analysis bridges <21-bar unadjusted ex-rights cliff without crashing and excludes limit-up day morning low from post-limit maxDrawdown", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_TRADING_NOW });
  const secAnalysis = require("./services/security-analysis.cjs");

  // 1) Post-limit maxDrawdown excludes limit-up day's own pre-seal morning low (-5% dip before sealing +10%)
  const baseBars = buildTrendingBars(35, 10, "2026-12-08");
  const preLimitClose = baseBars.at(-1).close;
  const limitClose = Number((Math.round(preLimitClose * 1.1 * 100) / 100).toFixed(2));
  const post1Close = Number((limitClose * 0.99).toFixed(2));
  const post2Close = Number((limitClose * 1.005).toFixed(2));
  const historyWithLimit = [
    ...baseBars,
    {
      date: "2026-12-09",
      open: Number((preLimitClose * 0.98).toFixed(2)),
      high: limitClose,
      low: Number((preLimitClose * 0.95).toFixed(2)), // -13.6% below limitClose, happened BEFORE sealing!
      close: limitClose,
      preClose: preLimitClose,
      changePct: Number((((limitClose - preLimitClose) / preLimitClose) * 100).toFixed(2)),
      volume: 320_000,
      amount: Math.round(320_000 * 100 * limitClose),
      turnover: 5.1
    },
    {
      date: "2026-12-10",
      open: post1Close,
      high: Number((limitClose * 1.01).toFixed(2)),
      low: Number((limitClose * 0.985).toFixed(2)), // true post-limit low: 1.5% drawdown
      close: post1Close,
      preClose: limitClose,
      changePct: -1,
      volume: 180_000,
      amount: Math.round(180_000 * 100 * post1Close),
      turnover: 2.8
    },
    {
      date: "2026-12-11",
      open: post1Close,
      high: Number((limitClose * 1.012).toFixed(2)),
      low: Number((limitClose * 0.99).toFixed(2)),
      close: post2Close,
      preClose: post1Close,
      changePct: 1.52,
      volume: 190_000,
      amount: Math.round(190_000 * 100 * post2Close),
      turnover: 2.9
    }
  ];

  const analyzed = secAnalysis.analyzeHistory(
    { code: "600000", name: "浦发银行", secid: "1.600000", assetType: "stock" },
    {
      code: "600000",
      name: "浦发银行",
      latest: post2Close,
      preClose: post1Close,
      open: post1Close,
      high: Number((limitClose * 1.012).toFixed(2)),
      low: Number((limitClose * 0.99).toFixed(2)),
      changePct: 1.52,
      volume: 190_000,
      amount: Math.round(190_000 * 100 * post2Close),
      turnover: 2.9
    },
    historyWithLimit,
    {}
  );
  assert.ok(analyzed.limitEvent, "should detect 2026-12-09 limit-up event");
  assert.ok(analyzed.maxDrawdown < 3, `post-limit maxDrawdown should ignore limit-up day pre-seal low (~1.5%, got ${analyzed.maxDrawdown})`);

  // 2) <21-bar recent ex-rights cliff on unadjusted emergency bars bridges proportionally instead of crashing analyzeSecurity
  const rawExRightsBars = buildTrendingBars(45, 20, "2026-12-11");
  // Simulate a 10-for-10 split 5 bars ago (index = 40, only 5 bars remain < 21!) with missing preClose/changePct
  for (let i = 40; i < rawExRightsBars.length; i += 1) {
    rawExRightsBars[i] = {
      ...rawExRightsBars[i],
      open: Number((rawExRightsBars[i].open * 0.5).toFixed(2)),
      high: Number((rawExRightsBars[i].high * 0.5).toFixed(2)),
      low: Number((rawExRightsBars[i].low * 0.5).toFixed(2)),
      close: Number((rawExRightsBars[i].close * 0.5).toFixed(2)),
      preClose: null,
      change: null,
      changePct: null
    };
  }
  rawExRightsBars.actualAdjustment = 0;

  const lastBar = rawExRightsBars.at(-1);
  const services = loadServices(
    "",
    { Date },
    {
      "./daily-bar-store.cjs": {
        ...require("./daily-bar-store.cjs"),
        createDailyBarStore: () => ({
          readHistory: async () => rawExRightsBars,
          close: () => {}
        })
      },
      "./ths-free-market.cjs": {
        ...require("./ths-free-market.cjs"),
        thsFreeSupports: () => true,
        thsFreeQuote: async () => ({
          code: "600000",
          name: "浦发银行",
          latest: lastBar.close,
          price: lastBar.close,
          preClose: rawExRightsBars.at(-2).close,
          open: lastBar.open,
          high: lastBar.high,
          low: lastBar.low,
          changePct: 1.1,
          volume: lastBar.volume,
          amount: lastBar.amount,
          turnover: 2.1,
          industry: "银行",
          quoteDate: "2026-12-11",
          quoteAt: "2026-12-11T10:29:55+08:00",
          quoteAtIsTradeTime: true
        }),
        thsFreeDailyHistory: async () => rawExRightsBars
      },
      "./http-client.cjs": {
        fetchWithPolicy: async () => { throw new Error("offline"); },
        fetchJsonWithPolicy: async () => { throw new Error("offline"); },
        fetchArrayBufferWithPolicy: async () => { throw new Error("offline"); }
      }
    }
  );
  try {
    const res = await services.analyzeSecurity(
      { code: "600000", name: "浦发银行", secid: "1.600000", assetType: "stock" },
      { provider: "eastmoney", multiSourceEnabled: false }
    );
    assert.ok(res && res.analysis, "analyzeSecurity should succeed without throwing <21 bars error");
    assert.match(String(res.warning || ""), /比例桥接/);
    assert.ok(Math.abs(res.analysis.ma20 - lastBar.close) / lastBar.close < 0.25, `bridged MA20 (${res.analysis.ma20}) must align with post-split close (${lastBar.close})`);
  } finally {
    await services.shutdownServiceResources();
  }
});

test("Backend feeds: THS 13:00 lunch-break lag subtraction, circuit-breaker half-open single-probe gate, and convertible bond ±20% price-limit rules", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_AFTERNOON_OPEN });
  const { normalizeThsFreeQuote } = require("./ths-free-market.cjs");
  const { createMarketSourceHealth } = require("./market-source-health.cjs");
  const priceRules = require("./price-limit-rules.cjs");

  // 1) THS 11:30:00 quote observed at 13:00:05 has 5s trading lag (not 5405s THS_FREE_STALE!), and "0.00" open/high/low parse as null
  const quote = normalizeThsFreeQuote(
    { code: "000001", name: "平安银行", secid: "0.000001", assetType: "stock" },
    {
      5: "000001",
      updateTime: "2026-12-11 11:30:00",
      time: "2026-12-11 13:00:05",
      stockStatus: "盘中交易",
      10: "12.35",
      6: "12.20",
      7: "12.25",
      8: "12.48",
      9: "12.18",
      13: "560000",
      19: "6880000",
      1968584: "2.35",
      name: "平安银行"
    }
  );
  assert.equal(quote.latest, 12.35);

  const auctionZeroOhl = normalizeThsFreeQuote(
    { code: "000001", name: "平安银行", secid: "0.000001", assetType: "stock" },
    {
      5: "000001",
      updateTime: "2026-12-11 09:20:00",
      time: "2026-12-11 09:20:02",
      stockStatus: "集合竞价",
      10: "12.25",
      6: "12.20",
      7: "0.00",
      8: "0.00",
      9: "0.00",
      name: "平安银行"
    }
  );
  assert.equal(auctionZeroOhl.open, null);
  assert.equal(auctionZeroOhl.high, null);
  assert.equal(auctionZeroOhl.low, null);
  assert.equal(auctionZeroOhl.preClose, 12.2);

  // 2) Circuit breaker half-open single-probe gate prevents concurrent probe stampede
  let fakeNow = 10_000;
  const health = createMarketSourceHealth({ now: () => fakeNow });
  const fault = Object.assign(new Error("HTTP 503 Service Unavailable"), { status: 503 });
  health.recordFailure("eastmoney", fault);
  health.recordFailure("eastmoney", fault);
  health.recordFailure("eastmoney", fault);
  fakeNow += 125_000; // Cooldown expired (3 failures => 60s openUntil) -> half-open

  let eastProbes = 0;
  let releaseProbe;
  const probeGate = new Promise((resolve) => { releaseProbe = resolve; });

  const callA = health.runChain([
    { id: "eastmoney", run: async () => { eastProbes += 1; await probeGate; return "east-ok"; } },
    { id: "tencent", run: async () => "tencent-fallback" }
  ]);
  // Concurrent callB arrives while callA is probing half-open eastmoney: must skip eastmoney and fall back immediately!
  const callB = await health.runChain([
    { id: "eastmoney", run: async () => { eastProbes += 1; return "should-not-run"; } },
    { id: "tencent", run: async () => "tencent-fallback" }
  ]);
  assert.equal(callB.id, "tencent");
  assert.equal(callB.value, "tencent-fallback");
  assert.equal(eastProbes, 1, "only one half-open probe may execute concurrently");
  releaseProbe();
  const resA = await callA;
  assert.equal(resA.id, "eastmoney");

  // 3) Convertible bond ±20% & 0.001 tick rules
  assert.equal(priceRules.isConvertibleBondCode("113050"), true);
  assert.equal(priceRules.isConvertibleBondCode("128136"), true);
  assert.equal(priceRules.priceLimitRate("113050", "南银转债", "2026-12-11"), 0.2);
  assert.equal(priceRules.upperLimitPrice(100.123, { date: "2026-12-11" }, "113050", "南银转债"), 120.148);
  assert.equal(priceRules.lowerLimitPrice(100, { date: "2026-12-11" }, "113050", "南银转债"), 80);
});

test("Frontend multi-asset rules, holdings T+1 cross-day buy rollover, T-assistant weekend guard, QuickPlan 3-decimal ETF, DSA 0-volume guard, and cockpit cross-day isolation", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_MONDAY_OPEN });
  const restoreTs = registerTypeScript();
  t.after(() => restoreTs?.());

  const etfRule = require(path.join(__dirname, "..", "src", "domain", "etfTradingRule.ts"));
  const execProj = require(path.join(__dirname, "..", "src", "domain", "executionProjection.ts"));
  const paperRules = require(path.join(__dirname, "..", "src", "features", "paper-simulation", "paperTradingRules.ts"));
  const ledger = require(path.join(__dirname, "..", "src", "features", "collections", "holdingsLedger.ts"));
  const tStore = require(path.join(__dirname, "..", "src", "features", "t-assistant", "tStore.ts"));
  const quickPlan = require(path.join(__dirname, "..", "src", "components", "QuickPlanModal.tsx"));
  const trendWs = require(path.join(__dirname, "..", "src", "trendWorkspace.ts"));
  const dsa = require(path.join(__dirname, "..", "src", "features", "market", "dsaScoreModel.ts"));
  const cockpitModel = require(path.join(__dirname, "..", "src", "features", "cockpit", "cockpitModel.ts"));
  const indexBoardModel = require(path.join(__dirname, "..", "src", "features", "cockpit", "indexBoardModel.ts"));

  // 1) SZ REIT 180101 & Convertible bond 113050 unified precision, fee & T+0 rules
  assert.equal(etfRule.isExchangeFundCode("180101"), true);
  assert.equal(etfRule.priceDecimalsOf("180101"), 3);
  assert.equal(etfRule.priceTickOf("180101"), 0.001);
  assert.equal(etfRule.isConvertibleBondCode("113050"), true);
  assert.equal(etfRule.detectT0("113050", "南银转债"), true);

  assert.deepEqual(paperRules.paperLotRule("113050"), { min: 10, step: 10 });
  assert.equal(paperRules.paperPriceLimitRate("113050", "南银转债", "2026-12-14"), 0.2);
  // Convertible bond sell fee exempts 5bps stamp tax (only commission)
  assert.equal(paperRules.calcAshareSellFee(100_000, 3, "113050"), paperRules.calcAshareBuyFee(100_000, 3, "113050"));

  const bondProj = execProj.computeExecutionProjection(
    { assetType: "convertibleBond", tradePlan: { signal: "BUY", triggerPrice: 110, stopLossPrice: 106, takeProfitPrice: 118 } },
    { code: "113050", latest: 110, amount: 5e8, turnover: 8 },
    { commissionBps: 3, slippageBps: 2 }
  );
  const stockProj = execProj.computeExecutionProjection(
    { assetType: "stock", tradePlan: { signal: "BUY", triggerPrice: 110, stopLossPrice: 106, takeProfitPrice: 118 } },
    { code: "600519", latest: 110, amount: 5e8, turnover: 8 },
    { commissionBps: 3, slippageBps: 2 }
  );
  assert.ok(
    bondProj.tradePlan.projectedCommissionPercent < stockProj.tradePlan.projectedCommissionPercent,
    "convertible bond projection must exempt 5bps stamp tax"
  );
  assert.equal(
    Math.round(stockProj.executionPolicy.expectedCostBps - bondProj.executionPolicy.expectedCostBps),
    5
  );

  // 2) Holdings T+1 cross-day buy rollover: Friday locked shares unlock before Monday add-on buy!
  const fridayHoldings = [
    {
      code: "600519",
      name: "贵州茅台",
      secid: "1.600519",
      assetType: "stock",
      shares: 800,
      sellableShares: 500,
      sellableAsOf: "2026-12-11", // Friday
      costPrice: 1500,
      createdAt: "2026-12-11T02:00:00Z",
      updatedAt: "2026-12-11T07:00:00Z"
    }
  ];
  const mondayBuy = ledger.applyHoldingTrade({
    items: fridayHoldings,
    code: "600519",
    name: "贵州茅台",
    secid: "1.600519",
    side: "buy",
    shares: 200,
    price: 1510,
    now: new Date(PINNED_MONDAY_OPEN).toISOString()
  });
  assert.equal(mondayBuy.ok, true);
  const updatedMoutai = mondayBuy.nextItems.find((h) => h.code === "600519");
  assert.equal(updatedMoutai.shares, 1000);
  assert.equal(updatedMoutai.sellableShares, 800, "Friday's 300 locked shares must settle to 800 sellable on Monday before new 200 buy");

  // T+0 ETF buy unlocks sellableShares immediately on the same day
  const t0Buy = ledger.applyHoldingTrade({
    items: [
      {
        code: "518880",
        name: "黄金ETF",
        secid: "1.518880",
        assetType: "etf",
        shares: 1000,
        sellableShares: 1000,
        sellableAsOf: "2026-12-14",
        costPrice: 5.5,
        createdAt: "2026-12-14T01:30:00Z",
        updatedAt: "2026-12-14T01:30:00Z"
      }
    ],
    code: "518880",
    name: "黄金ETF",
    secid: "1.518880",
    assetType: "etf",
    side: "buy",
    shares: 500,
    price: 5.55,
    now: new Date(PINNED_MONDAY_OPEN).toISOString()
  });
  assert.equal(t0Buy.ok, true);
  assert.equal(t0Buy.nextItems[0].sellableShares, 1500, "T+0 Gold ETF same-day buy must be immediately sellable");

  // 3) T-assistant rollover skips weekend (2026-12-12 Saturday) and rolls on Monday (2026-12-14)
  const fridayTStore = tStore.normalizeTStore({
    lastRolloverDay: "2026-12-11",
    items: [
      {
        code: "600519",
        name: "贵州茅台",
        secid: "1.600519",
        addedAt: "2026-12-11T02:00:00Z",
        config: { baseShares: 1000, sellableShares: 500, tShares: 200, costPrice: 1500, style: "steady", minSpreadPct: 0.8, commissionBps: 2.5, minCommission: 5, tradingRule: "auto" }
      }
    ],
    trades: {}
  });
  const satRoll = tStore.rolloverTStoreForDay(fridayTStore, "2026-12-12", []);
  assert.equal(satRoll.changed, false, "Saturday must NOT unlock T+1 shares");
  assert.equal(satRoll.store.items[0].config.sellableShares, 500);
  const monRoll = tStore.rolloverTStoreForDay(fridayTStore, "2026-12-14", []);
  assert.equal(monRoll.changed, true, "Monday trading day must unlock T+1 shares");
  assert.equal(monRoll.store.items[0].config.sellableShares, 1000);

  // 4) QuickPlanModal & trendWorkspace preserve 3-decimal ETF precision and assetType="etf"
  const etfDefaults = quickPlan.computeInitialPlanValues({
    code: "510300",
    name: "沪深300ETF",
    assetType: "etf",
    referencePrice: 0.513
  });
  assert.equal(etfDefaults.buyLow.split(".")[1]?.length, 3, `expected 3 decimals for ETF buyLow, got ${etfDefaults.buyLow}`);
  assert.equal(etfDefaults.stopPrice.split(".")[1]?.length, 3);

  const memStorage = (() => {
    const map = new Map();
    return {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => { map.set(k, String(v)); }
    };
  })();
  const savedEtfPlan = trendWs.saveQuickObservationPlan(memStorage, {
    code: "510300",
    name: "沪深300ETF",
    referencePrice: 0.513,
    asOf: "2026-12-14"
  });
  assert.equal(savedEtfPlan.ok, true);
  assert.equal(savedEtfPlan.plan.candidate.security.assetType, "etf");

  // 5) DSA score treats 0-volume suspended/pre-open candle as neutral 10/15 (not 15/15 washout buy!)
  const dsaBars = buildTrendingBars(35, 10, "2026-12-11");
  const prevC = dsaBars.at(-2).close;
  dsaBars[dsaBars.length - 1] = {
    ...dsaBars.at(-1),
    open: prevC,
    high: prevC,
    low: prevC,
    close: prevC,
    volume: 0
  };
  const dsaRes = dsa.dsaScore(dsaBars);
  const volPart = dsaRes.parts.find((p) => p.label === "量能");
  assert.equal(volPart.score, 10);
  assert.match(volPart.note, /无成交/);

  // 6) Cockpit ignores disabled monitors and prevents cross-day SH+SZ index total mixing
  const sentinels = cockpitModel.buildUnifiedSentinels({
    holdings: [],
    favorites: [{ code: "600519", name: "贵州茅台", secid: "1.600519", createdAt: "" }],
    openPaperPositions: [],
    plans: [],
    tItems: [],
    tRuntimes: {},
    monitorConfigs: {
      "600519": { enabled: false, cooldownMinutes: 30, rules: [] }
    },
    monitorRuntimes: {
      "600519": { status: "disabled", detail: "条件监控已暂停", matchedRuleIds: [], evaluations: [] }
    },
    monitorQuotes: {},
    liveQuotes: {},
    todayDate: "2026-12-14"
  });
  assert.equal(sentinels[0].roles.includes("盯盘"), false);
  assert.equal(sentinels[0].monitorSummary, "");

  const crossDaySnap = indexBoardModel.applyIndexTick(
    {
      tradingDate: "2026-12-11",
      fetchedAt: "2026-12-11T07:05:00Z",
      totals: { amount: 1.5e12, up: 3200, down: 1800, flat: 120, scope: "沪深A股" },
      indices: [
        { code: "000001", name: "上证指数", secid: "1.000001", major: true, latest: 3400, change: 10, changePct: 0.3, open: 3390, high: 3410, low: 3385, preClose: 3390, amount: 6e11, up: 1300, down: 800, flat: 50, date: "2026-12-11", time: "15:00:00", trend: [3390, 3400] },
        { code: "399001", name: "深证成指", secid: "0.399001", major: true, latest: 11000, change: 50, changePct: 0.45, open: 10950, high: 11050, low: 10940, preClose: 10950, amount: 9e11, up: 1900, down: 1000, flat: 70, date: "2026-12-11", time: "15:00:00", trend: [10950, 11000] }
      ]
    },
    {
      quotes: [
        { code: "000001", latest: 3405, change: 5, changePct: 0.15, amount: 4e9, up: 900, down: 700, flat: 550, date: "2026-12-14", time: "09:15:03" }
      ]
    }
  );
  assert.equal(crossDaySnap.tradingDate, "2026-12-14");
  assert.equal(crossDaySnap.totals.amount, null, "must not mix Monday SH call-auction amount with Friday SZ full-day amount");
});
