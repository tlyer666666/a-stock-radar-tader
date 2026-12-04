"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildStockProfile,
  summarizeFundamentals,
  classifyStockRole
} = require("./stock-profile.cjs");
const fw = require("./ai-frameworks.cjs");
const { createAiSelection, sanitizeProfiles, sanitizeMarket } = require("./ai-selection.cjs");
const { createAiService, marketFromEcology } = require("./ai-service.cjs");
const { createStockAgentTools, STOCK_AGENT_TOOLS } = require("./stock-agent-tools.cjs");
const { createStockAgentService, runAgentTurn, PREFETCH_TOOLS, DEEP_PREFETCH_EXTRA } = require("./stock-agent.cjs");
const skillLib = require("./stock-agent-skills.cjs");
const { createDecisionSignals } = require("./decision-signals.cjs");

/** 生成 N 根连续交易日 K 线（自动跳过周末）。 */
function makeDailyBars({ count = 120, startPrice = 10, dailyDrift = 0.004, startDate = "2026-01-05", volume = 1e6 } = {}) {
  const rows = [];
  let price = startPrice;
  let ts = Date.parse(`${startDate}T12:00:00Z`);
  while (rows.length < count) {
    const d = new Date(ts);
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) {
      const open = price;
      const close = Number((price * (1 + dailyDrift)).toFixed(3));
      const high = Number((Math.max(open, close) * 1.015).toFixed(3));
      const low = Number((Math.min(open, close) * 0.988).toFixed(3));
      rows.push({
        date: d.toISOString().slice(0, 10),
        open,
        high,
        low,
        close,
        volume,
        amount: Math.round(close * volume),
        turnover: 2.5
      });
      price = close;
    }
    ts += 86400_000;
  }
  return rows;
}

test("stock-profile computes weekly multi-timeframe, chip/AVWAP, ATR & R:R, RS, fundamentals audit, and ecological role", () => {
  const bullBars = makeDailyBars({ count: 120, startPrice: 10, dailyDrift: 0.0055, volume: 6e7 });
  const benchBars = makeDailyBars({ count: 120, startPrice: 3000, dailyDrift: 0.0005, volume: 5e8 });
  const rawFund = {
    ttmEps: 2.0,
    reports: [
      { period: "2026-09-30", label: "2026三季报", eps: 1.6, revenueYi: 120, revenueYoyPct: 24, netProfitYi: 25, netProfitYoyPct: 38, roePct: 16.5, grossMarginPct: 42, bps: 8.5, opCashPerShare: 1.8 },
      { period: "2026-06-30", label: "2026半年报", eps: 1.0, revenueYi: 75, revenueYoyPct: 18, netProfitYi: 15, netProfitYoyPct: 22, roePct: 11, grossMarginPct: 40, bps: 8.0, opCashPerShare: 1.1 }
    ]
  };
  const profile = buildStockProfile({
    code: "600519",
    name: "核心中军",
    industry: "半导体",
    rows: bullBars,
    benchmarkRows: benchBars,
    fundamentals: rawFund,
    sectorInfo: { industryRank: "2/90", industryRankIndex: 2, changePct: 3.5, limitUps: 6, netInflowYi: 28, rankInSector: "2/80" },
    dragonTiger: { netYi: 1.8, orgNetYi: 1.2, hotMoneyNetYi: 0.6, reason: "三日涨幅偏离" }
  });

  assert.ok(profile.weekly);
  assert.equal(profile.weekly.resonance, "周日多头共振");
  assert.ok(profile.weekly.ma5 > profile.weekly.ma10);
  assert.ok(profile.chip);
  assert.ok(profile.chip.avwap20 > 0 && profile.chip.peakPrice > 0);
  assert.equal(profile.chip.pressureLevel, "轻");
  assert.ok(profile.riskReward);
  assert.ok(profile.riskReward.atr14 > 0 && profile.riskReward.rrRatio > 0);
  assert.ok(profile.relativeStrength);
  assert.ok(profile.relativeStrength.rs20 > 5);
  assert.equal(profile.relativeStrength.rsTrend, "显著跑赢");
  assert.ok(profile.fundamentals);
  assert.equal(profile.fundamentals.qualityGrade, "优");
  assert.equal(profile.fundamentals.profitAccel, "加速");
  assert.equal(profile.fundamentals.cashflowQuality, "优质");
  assert.equal(profile.fundamentals.redFlags.length, 0);
  assert.equal(profile.ecologicalRole, "趋势中军");

  // Bad fundamentals with loss + cashflow divergence + profit drop triggers red flags
  const badFund = summarizeFundamentals({
    ttmEps: -0.5,
    reports: [{ period: "2026-09-30", label: "2026三季报", eps: 0.2, revenueYi: 5, revenueYoyPct: -28, netProfitYi: -1, netProfitYoyPct: -55, roePct: -4, grossMarginPct: 12, bps: 2, opCashPerShare: -0.6 }]
  }, 15);
  assert.equal(badFund.qualityGrade, "风险");
  assert.ok(badFund.redFlags.length >= 3);
  assert.equal(classifyStockRole({ consecutiveBoards: 4 }, null, null), "空间龙头");
});

test("ai-frameworks scores 5 institutional dimensions, enforces new risk caps, and adapts to defensive market regime", () => {
  const strongInst = {
    latest: 20, changePct: 2.1, volumeRatio: 1.3, avgAmount20Yi: 15, return20: 14, bias5: 1.2, rsi14: 60,
    alignment: "多头排列", above: { ma5: true, ma10: true, ma20: true, ma60: true },
    macd: { dif: 0.4, dea: 0.2, hist: 0.4, histTrend: "放大", cross: "金叉", crossDays: 1 },
    consecutiveBoards: 0, limitUps20: 0, broken20: 0, ma: { ma5: 19.8, ma10: 19.3, ma20: 18.8, ma60: 17.5 },
    support: [{ label: "5日线", price: 19.8 }], resistance: [{ label: "前高", price: 24 }],
    weekly: { bars: 24, alignment: "周线多头", aboveMa20: true, macdDir: "多头放大", pos120Pct: 58, resonance: "周日多头共振" },
    chip: { avwap20: 19.4, vsAvwap20Pct: 3.1, profitRatioPct: 82, overheadPressurePct: 10, pressureLevel: "轻" },
    riskReward: { atr14: 0.6, atrPct: 3, stopPrice: 19.2, stopDistancePct: 4, target1Price: 23.2, upside1Pct: 16, rrRatio: 3.2, rrGrade: "高赔率", upperShadowDays20: 1 },
    relativeStrength: { benchName: "沪深300", rs5: 4.5, rs20: 14.2, rs60: 22, rsTrend: "显著跑赢" },
    fundamentals: { label: "2026三季报", peTtm: 22, pb: 3.2, peg: 0.7, roePct: 18, revenueYoyPct: 25, netProfitYoyPct: 34, profitAccel: "加速", cashflowQuality: "优质", qualityGrade: "优", redFlags: [] },
    sectorInfo: { industryRankIndex: 3 },
    ecologicalRole: "趋势中军"
  };
  const weakTrap = {
    ...strongInst,
    weekly: { bars: 24, alignment: "周线空头", aboveMa20: false, macdDir: "空头放大", pos120Pct: 22, resonance: "周日空头共振" },
    chip: { avwap20: 22, vsAvwap20Pct: -9, profitRatioPct: 15, overheadPressurePct: 48, pressureLevel: "重" },
    riskReward: { stopDistancePct: 10, rrRatio: 0.9, rrGrade: "偏低", upperShadowDays20: 5 },
    relativeStrength: { benchName: "沪深300", rs20: -12, rsTrend: "显著跑输" },
    fundamentals: { label: "2026三季报", peTtm: 110, netProfitYoyPct: -45, profitAccel: "亏损", cashflowQuality: "背离", qualityGrade: "风险", redFlags: ["滚动亏损", "现金流背离"] },
    ecologicalRole: "弱势阴跌"
  };

  for (const dimId of ["multiframe", "chip", "rs", "rr", "fundamental"]) {
    const hi = fw.DIMENSIONS[dimId].score(strongInst);
    const lo = fw.DIMENSIONS[dimId].score(weakTrap);
    assert.ok(hi.score >= 75, `${dimId} strong score ${hi.score}`);
    assert.ok(lo.score <= 35, `${dimId} weak score ${lo.score}`);
  }

  const instEval = fw.evaluateFramework(fw.PLAYBOOKS.institutional_core, weakTrap, null);
  assert.ok(instEval.caps.some(c => c.includes("周线空头")));
  assert.ok(instEval.caps.some(c => c.includes("盈亏比不足")));
  assert.equal(instEval.cap, 59);
  assert.ok(fw.settleScore(90, instEval) <= 59);

  const garpEval = fw.evaluateFramework(fw.PLAYBOOKS.garp_growth, weakTrap, null);
  assert.ok(garpEval.caps.some(c => c.includes("财务/估值硬伤")));

  // Market regime adaptation: defensive market boosts defensive/high_rr_ambush and penalizes relay
  const autoStrong = fw.evaluateAuto(strongInst, { regime: "进攻", limitUpCount: 90, sealRatePct: 75 });
  assert.equal(autoStrong.candidates[0].id, "institutional_core");

  const boardStock = { ...strongInst, consecutiveBoards: 2, daysSinceLimit: 0, limitReason: "算力" };
  const relayInBull = fw.evaluateAuto(boardStock, { regime: "进攻", limitUpCount: 95, sealRatePct: 80 }).candidates.find(c => c.id === "relay").fit;
  const relayInBear = fw.evaluateAuto(boardStock, { regime: "防守", limitUpCount: 22, sealRatePct: 48 }).candidates.find(c => c.id === "relay").fit;
  assert.ok(relayInBear < relayInBull, `relay fit drops in defensive market: ${relayInBear} vs ${relayInBull}`);
});

test("ai-selection validates institutional role/bull/bear/falsification/tradePlan and ai-service computes dimension attribution", async () => {
  const selection = createAiSelection({
    ai: {
      model: () => "pro-model",
      chat: async () => ({
        items: [{
          code: "600519", score: 82, rating: "重点关注", role: "机构趋势中军",
          highlights: "周日多头共振叠加20日跑赢大盘+14%", risks: "短线偏离20日成本3%",
          bullCase: "业绩增速34%且现金流优质，R:R 3.2:1", bearCase: "若大盘转防守可能随板块回调",
          falsification: "放量跌破19.20止损位则逻辑失效", nextDay: "回踩19.80缩量承接可跟踪",
          tradePlan: { entryZone: "19.60-20.00", stopPrice: 19.2, targetPrice: 23.2, rrText: "3.2:1" },
          reason: "六维共振且赔率高，上调6分"
        }]
      })
    }
  });
  const [clean] = sanitizeProfiles([{
    code: "600519", name: "贵州茅台", asOfDate: "2026-11-28", latest: 20,
    weekly: { alignment: "周线多头", resonance: "周日多头共振", pos120Pct: 55 },
    riskReward: { stopPrice: 19.2, target1Price: 23.2, rrRatio: 3.2, rrGrade: "高赔率" },
    ecologicalRole: "趋势中军"
  }]);
  assert.equal(clean.weekly.resonance, "周日多头共振");
  assert.equal(clean.riskReward.rrRatio, 3.2);

  const mkt = sanitizeMarket(marketFromEcology(
    { available: true, limitUp: { count: 25, maxBoards: 3, reasons: [] }, limitDown: { count: 20 }, sealRate: 0.48 },
    [{ name: "上证指数", aboveMa60: false, return20: -5 }, { name: "沪深300", aboveMa60: false, return20: -4 }, { name: "创业板指", aboveMa60: false, return20: -9 }]
  ));
  assert.equal(mkt.regime, "防守");
  assert.equal(mkt.styleBias, "大盘权重占优");

  const ranked = await selection.rankProfiles({ profiles: [clean], market: mkt, asOfDate: "2026-11-28", framework: fw.PLAYBOOKS.institutional_core });
  assert.equal(ranked.items[0].role, "机构趋势中军");
  assert.match(ranked.items[0].bullCase, /R:R 3\.2:1/);
  assert.match(ranked.items[0].falsification, /19\.20/);
  assert.equal(ranked.items[0].tradePlan.stopPrice, 19.2);

  // Phase 3: Posterior dimension attribution in outcomesLeaderboard
  const savedStore = {
    version: 1,
    entries: [{
      key: "rank:2026-11-20:m1:b1",
      kind: "rank",
      savedAt: "2026-11-20T16:00:00Z",
      value: {
        asOfDate: "2026-11-20",
        model: "m1",
        framework: { id: "institutional_core", name: "机构趋势中军" },
        items: [
          { code: "600001", name: "高赔率股A", score: 82, rating: "重点关注", dims: [{ id: "rr", label: "赔率与风控", score: 84, weight: 20, note: "高赔率" }] },
          { code: "600002", name: "高赔率股B", score: 80, rating: "重点关注", dims: [{ id: "rr", label: "赔率与风控", score: 80, weight: 20, note: "高赔率" }] },
          { code: "600003", name: "低赔率陷阱C", score: 78, rating: "重点关注", dims: [{ id: "rr", label: "赔率与风控", score: 32, weight: 20, note: "赔率极差" }] },
          { code: "600004", name: "低赔率陷阱D", score: 76, rating: "重点关注", dims: [{ id: "rr", label: "赔率与风控", score: 28, weight: 20, note: "赔率极差" }] }
        ]
      }
    }]
  };
  const service = createAiService({
    getConfig: () => ({ baseUrl: "https://example.test/v1", model: "m1", apiKey: "sk-test" }),
    store: { read: () => savedStore, write: () => {} },
    evaluateOutcomes: async () => ({
      "600001": { t1: 2.5, t3: 6.2, t5: 8.1, maxDrawdownPct: -1.2, stopHit: false },
      "600002": { t1: 1.8, t3: 4.8, t5: 6.0, maxDrawdownPct: -1.5, stopHit: false },
      "600003": { t1: -3.2, t3: -6.5, t5: -8.0, maxDrawdownPct: -8.5, stopHit: true },
      "600004": { t1: -2.1, t3: -5.0, t5: -7.5, maxDrawdownPct: -7.8, stopHit: true }
    })
  });
  const board = await service.outcomesLeaderboard({ days: 30 });
  const rrDim = board.byDimension.find(d => d.id === "rr");
  assert.ok(rrDim, "byDimension includes rr attribution");
  assert.equal(rrDim.highCount, 2);
  assert.equal(rrDim.lowCount, 2);
  assert.ok(rrDim.effectiveSpreadPct > 10, `expected strong positive spread, got ${rrDim.effectiveSpreadPct}`);
  assert.equal(rrDim.trapMissRatePct, 100);
  assert.ok(board.regimeInsights.some(line => line.includes("维度归因") && line.includes("赔率与风控")));
  assert.ok(board.recentLessons.some(line => line.includes("维度归因")));
});

test("stock-agent new institutional tools, skills, deep analysisMode, and decision-signal attribution work end-to-end", async () => {
  const bullBars = makeDailyBars({ count: 90, startPrice: 20, dailyDrift: 0.003, volume: 2e7 });
  const benchBars = makeDailyBars({ count: 90, startPrice: 3800, dailyDrift: 0.0005, volume: 1e9 });
  const sources = {
    quote: async () => ({ quote: { code: "600519", name: "贵州茅台", latest: bullBars.at(-1).close, changePct: 2.1, amount: 3e9, industry: "白酒" } }),
    profile: async () => buildStockProfile({ code: "600519", name: "贵州茅台", industry: "白酒", rows: bullBars, benchmarkRows: benchBars }),
    dailyRows: async () => bullBars,
    industry: async () => "白酒",
    sectorDetail: async () => ({
      name: "白酒",
      constituents: [
        { code: "600519", name: "贵州茅台", latest: 26, changePct: 2.1, amount: 3e9, turnover: 1.2, isLimitUp: false },
        { code: "000858", name: "五粮液", latest: 150, changePct: 4.5, amount: 4e9, turnover: 1.8, isLimitUp: false },
        { code: "000568", name: "泸州老窖", latest: 140, changePct: -0.5, amount: 1.2e9, turnover: 0.9, isLimitUp: false }
      ]
    }),
    sectorBoard: async () => ({ industries: [{ name: "白酒", returns: { r1: 2.0 }, netInflow: 1.5e9 }] }),
    indexCharts: async () => [
      { code: "000001", name: "上证指数", rows: benchBars },
      { code: "399006", name: "创业板指", rows: benchBars },
      { code: "000300", name: "沪深300", rows: benchBars },
      { code: "000985", name: "中证全指", rows: benchBars }
    ],
    fundamentals: async () => ({
      code: "600519",
      name: "贵州茅台",
      ttmEps: 5.0,
      reports: [
        { period: "2026-09-30", label: "2026三季报", eps: 4.0, revenueYi: 1200, revenueYoyPct: 16, netProfitYi: 600, netProfitYoyPct: 18, roePct: 25, grossMarginPct: 91, bps: 20, opCashPerShare: 4.2 }
      ]
    }),
    announcements: async () => [],
    fuyao: async () => ({ available: false }),
    strategies: async () => ({ evaluated: true, hits: [] }),
    score: (p) => fw.evaluateAuto(p, null),
    situationOf: p => fw.situationOf(p)
  };

  const tools = createStockAgentTools(sources);
  for (const id of ["multi_timeframe", "chip_and_rr", "peer_compare", "fundamental_audit"]) {
    assert.ok(STOCK_AGENT_TOOLS.some(t => t.id === id), `tool ${id} registered`);
    const res = await tools.runTool(id, { code: "600519" });
    assert.equal(res.ok, true, `${id} failed: ${res.summary}`);
    assert.ok(res.data && res.summary.length > 5);
  }
  const peer = await tools.runTool("peer_compare", { code: "600519" });
  assert.equal(peer.data.industry, "白酒");
  assert.equal(peer.data.selfRankInSector, "2/3");
  assert.ok(peer.data.peers.length >= 3);

  // Verify 5 new skills exist
  const resolvedSkills = skillLib.resolveSkills(["multi_timeframe_resonance", "chip_pressure", "peer_benchmark"]);
  assert.equal(resolvedSkills.length, 3);
  assert.ok(skillLib.SKILL_GROUPS.includes("基本面与估值"));

  // Verify deep analysisMode prefetches DEEP_PREFETCH_EXTRA and injects institutional prompt
  let capturedPrompt = "";
  const deepResult = await runAgentTurn({
    ai: {
      model: () => "deep-model",
      chat: async req => {
        capturedPrompt = req.system;
        return {
          thought: "输出深度研报",
          final: {
            answer: "**核心结论：偏多**",
            stance: "偏多",
            confidence: "高",
            focus: { code: "600519", name: "贵州茅台" },
            followUps: ["看估值？"],
            plan: { action: "buy", horizon: "5d", entryLow: 25, entryHigh: 26, stopLoss: 24, targetPrice: 30, invalidation: "跌破24", watch: ["量能"], reason: "共振高赔率" }
          }
        };
      }
    },
    tools,
    question: "深度分析",
    focus: { code: "600519", name: "贵州茅台" },
    prefetch: true,
    analysisMode: "deep",
    clock: { text: "2026-12-01 10:30 星期二", session: "盘中（上午）" }
  });
  const prefetchedTools = deepResult.steps[0].calls.map(c => c.tool);
  for (const t of [...PREFETCH_TOOLS, ...DEEP_PREFETCH_EXTRA]) {
    assert.ok(prefetchedTools.includes(t), `deep mode should prefetch ${t}`);
  }
  assert.match(capturedPrompt, /深度投研/);
  assert.match(capturedPrompt, /绝不套固定模板/);
  assert.match(capturedPrompt, /失效条件/);
  assert.doesNotMatch(capturedPrompt, /六维硬数据评分卡|### 00|判断确定性/);
  assert.equal(deepResult.decisionMeta.analysisMode, "deep");
  assert.ok(deepResult.decisionMeta.rrRatio > 0);
  assert.equal(deepResult.decisionMeta.regime, "进攻");

  // Service persists analysisMode (defaults to "deep") and allows switching to "quick"
  let persisted = null;
  const svc = createStockAgentService({
    clientFor: () => ({ chat: async () => ({ final: { answer: "ok", stance: "中性" } }), model: () => "m" }),
    resolveProfile: () => ({ baseUrl: "https://example.test/v1", model: "m", apiKey: "k" }),
    tools,
    store: { read: () => persisted, write: v => { persisted = v; } }
  });
  assert.equal(svc.state().analysisMode, "deep");
  assert.equal(svc.settings({ analysisMode: "quick" }).analysisMode, "quick");
  assert.equal(persisted.analysisMode, "quick");

  // Decision signals track byRegime & byRrTier attribution
  let sigStore = null;
  const hub = createDecisionSignals({
    store: { read: () => sigStore, write: v => { sigStore = v; } },
    now: () => Date.parse("2026-12-01T10:00:00+08:00")
  });
  hub.record({
    code: "600519", name: "贵州茅台",
    plan: { action: "buy", horizon: "5d", entryLow: 25, entryHigh: 26, stopLoss: 24, targetPrice: 30, invalidation: "跌破24", watch: [], reason: "共振" },
    referencePrice: 25.5,
    meta: { analysisMode: "deep", rrRatio: 2.8, regime: "进攻" }
  });
  const stats = hub.stats();
  assert.equal(stats.byRegime["进攻"].count, 1);
  assert.equal(stats.byRrTier["高赔率(≥2)"].count, 1);
});

test("audit regressions: flat-ATR R:R, date-aligned RS, badRR string guard, tradePlan price validation, regime null-guard, dimension dedupe, and ETF peer_compare guard", async () => {
  const { buildRiskReward, buildRelativeStrength } = require("./stock-profile.cjs");
  // 1. Flat bars (ATR=0) never produce stopPrice === close or inverted target2 <= target1
  const flatBars = makeDailyBars({ count: 25, startPrice: 10, dailyDrift: 0 }).map(r => ({ ...r, open: 10, high: 10, low: 10, close: 10 }));
  const flatRR = buildRiskReward(flatBars, [], [{ label: "前高", price: 10.5 }]);
  assert.ok(flatRR.stopPrice < 10, `expected stopPrice < 10, got ${flatRR.stopPrice}`);
  assert.ok(flatRR.stopDistancePct > 0);
  assert.equal(flatRR.target2Price, null, "ATR=0 should not emit a bogus target2 <= target1");

  // 2. Date-aligned RS handles a 10-day suspension gap INSIDE the 20-bar window accurately
  const bench = makeDailyBars({ count: 50, startPrice: 3000, dailyDrift: 0.01, startDate: "2026-01-05" });
  // Stock drops 10 trading days (indices 25..34), leaving 15 bars after the gap so 20 stock bars back spans 30 benchmark bars
  const stockWithGap = [...bench.slice(0, 25), ...bench.slice(35)].map(r => ({ ...r, open: 10, high: 10.1, low: 9.9, close: 10 }));
  const rs = buildRelativeStrength(stockWithGap, bench, "沪深300");
  // 20 stock bars back spans 30 benchmark bars (~+34.8% benchmark gain), whereas index-offset would only see ~+22%
  assert.ok(rs && rs.rs20 < -30, `date-aligned RS should reflect full 30-day span across suspension, got ${rs?.rs20}`);

  // 3. Non-numeric rrRatio in corrupted cache does not falsely trigger badRR cap or penalize rr dim
  const badCacheStock = { riskReward: { rrRatio: "--" } };
  assert.equal(fw.CAPS.badRR.test(badCacheStock), false);
  assert.equal(fw.DIMENSIONS.rr.score(badCacheStock).score, 52);

  // 4. Contradictory AI tradePlan (stopPrice >= latest or stopPrice >= targetPrice) falls back cleanly
  const sel = createAiSelection({
    ai: {
      model: () => "m",
      chat: async () => ({
        items: [{
          code: "600519", score: 70, rating: "关注",
          highlights: "ok", risks: "risk", nextDay: "watch",
          tradePlan: { entryZone: "20", stopPrice: 25, targetPrice: 18, rrText: "9.9:1" }
        }]
      })
    }
  });
  const res = await sel.rankProfiles({
    profiles: [{ code: "600519", name: "茅台", asOfDate: "2026-11-28", latest: 20, riskReward: { entryRef: 20, stopPrice: 19, target1Price: 22.5, rrRatio: 2.5 } }],
    asOfDate: "2026-11-28"
  });
  assert.equal(res.items[0].tradePlan.stopPrice, 19);
  assert.equal(res.items[0].tradePlan.targetPrice, 22.5);
  assert.equal(res.items[0].tradePlan.rrText, "2.5:1");

  // 5. marketFromEcology handles limitUpCount=null & limitDownCount=0 with bullish indices
  const mkt = marketFromEcology(
    { available: true, limitUp: {}, limitDown: { count: 0 } },
    [{ name: "上证指数", aboveMa60: true }, { name: "沪深300", aboveMa60: true }, { name: "创业板指", aboveMa60: true }]
  );
  assert.equal(mkt.regime, "进攻");

  // 6. collectOutcomeStats deduplicates multi-model dimension samples for the same stock/date
  const multiModelStore = {
    version: 1,
    entries: [
      { key: "rank:2026-11-20:m1:b1", kind: "rank", savedAt: "2026-11-20T16:00:00Z", value: { asOfDate: "2026-11-20", model: "m1", items: [{ code: "600001", name: "股A", score: 80, rating: "重点关注", dims: [{ id: "rr", label: "赔率与风控", score: 30, weight: 20, note: "低" }] }] } },
      { key: "rank:2026-11-20:m2:b1", kind: "rank", savedAt: "2026-11-20T16:01:00Z", value: { asOfDate: "2026-11-20", model: "m2", items: [{ code: "600001", name: "股A", score: 82, rating: "重点关注", dims: [{ id: "rr", label: "赔率与风控", score: 30, weight: 20, note: "低" }] }] } }
    ]
  };
  const svc = createAiService({
    getConfig: () => ({ baseUrl: "https://example.test/v1", model: "m1", apiKey: "sk-test" }),
    store: { read: () => multiModelStore, write: () => {} },
    evaluateOutcomes: async () => ({ "600001": { t1: -3, t3: -5, t5: -8, maxDrawdownPct: -8.5, stopHit: true } })
  });
  const lb = await svc.outcomesLeaderboard({ days: 30 });
  const rrRow = lb.byDimension.find(d => d.id === "rr");
  assert.equal(rrRow.lowCount, 1, "same stock scored by 2 models must count once in dimension attribution");
  assert.equal(rrRow.trapMissRatePct, null, "single deduplicated sample should not trigger >=2 sample trap rate");

  // 7. peer_compare rejects ETF with helpful guidance
  const tools = createStockAgentTools({ industry: async () => "", quote: async () => ({ quote: {} }) });
  const etfPeer = await tools.runTool("peer_compare", { code: "510300" });
  assert.equal(etfPeer.ok, false);
  assert.match(etfPeer.summary, /etf_rank/);
});

test("expert roundtable mode, 专家会诊 skill group, and enriched reviewStock output work end-to-end", async () => {
  assert.equal(skillLib.SKILL_GROUPS[0], "专家会诊");
  const expertSkills = skillLib.BUILTIN_SKILLS.filter(item => item.group === "专家会诊");
  assert.equal(expertSkills.length, 6);
  for (const id of ["expert_roundtable", "nine_dim_deep_research", "bull_bear_debate", "contrarian_audit", "theme_lifecycle_pro", "trade_plan_discipline"]) {
    assert.ok(expertSkills.some(skill => skill.id === id), `missing expert skill ${id}`);
  }

  const bars = makeDailyBars({ count: 140, startPrice: 20, dailyDrift: 0.004 });
  const tools = createStockAgentTools({
    quote: async () => ({ quote: { code: "600519", name: "贵州茅台", latest: 34.2, changePct: 1.8 } }),
    kline: async () => bars,
    fundamentals: async () => ({ name: "贵州茅台", reports: [{ label: "2026Q3", eps: 12, roe: 24, revenueYoy: 15, netProfitYoy: 18 }] }),
    announcements: async () => [],
    news: async () => [{ title: "行业产销稳健", date: "2026-12-01" }],
    sector: async () => ({ name: "白酒", members: [{ code: "600519", name: "贵州茅台", changePct: 1.8, amount: 5e9 }] }),
    sectorBoard: async () => ({ industries: [{ name: "白酒", returns: { r1: 1.5 }, poolLimitUps: 1 }] }),
    industry: async () => "白酒",
    indices: async () => ({ indices: [{ name: "沪深300", close: 4000, ma60: 3800, changePct: 0.8 }] }),
    fuyao: async () => ({ available: false }),
    strategies: async () => ({ hits: [] })
  });

  let capturedPrompt = "";
  let capturedMaxTokens = 0;
  const rtResult = await runAgentTurn({
    ai: {
      model: () => "roundtable-model",
      chat: async req => {
        capturedPrompt = req.system;
        capturedMaxTokens = req.maxTokens;
        return {
          thought: "输出专家圆桌会诊",
          final: {
            answer: "**偏多 · 核心结论**\n\n### 01 圆桌综合裁决与立场分布",
            stance: "偏多",
            confidence: "高",
            focus: { code: "600519", name: "贵州茅台" },
            followUps: ["看估值水位？", "看同业对标？", "看止损红线？"]
          }
        };
      }
    },
    tools,
    question: "请启动专家圆桌会诊分析贵州茅台",
    focus: { code: "600519", name: "贵州茅台" },
    prefetch: true,
    analysisMode: "roundtable",
    clock: { text: "2026-12-03 15:10 星期四", session: "收盘后" }
  });
  const prefetched = rtResult.steps[0].calls.map(c => c.tool);
  for (const requiredTool of ["peer_compare", "news", "market", "multi_timeframe", "chip_and_rr", "fundamental_audit", "index_overview"]) {
    assert.ok(prefetched.includes(requiredTool), `roundtable mode should prefetch ${requiredTool}`);
  }
  assert.match(capturedPrompt, /多视角深度/);
  assert.match(capturedPrompt, /绝不套固定模板/);
  assert.match(capturedPrompt, /失效条件/);
  assert.doesNotMatch(capturedPrompt, /一句话投资本质|### 00|六维硬数据评分卡/);
  assert.ok(capturedMaxTokens >= 8000);
  assert.equal(rtResult.decisionMeta.analysisMode, "roundtable");

  let persisted = null;
  const svc = createStockAgentService({
    clientFor: () => ({ chat: async () => ({ final: { answer: "ok", stance: "中性" } }), model: () => "m" }),
    resolveProfile: () => ({ baseUrl: "https://example.test/v1", model: "m", apiKey: "k" }),
    tools,
    store: { read: () => persisted, write: v => { persisted = v; } }
  });
  assert.equal(svc.settings({ analysisMode: "roundtable" }).analysisMode, "roundtable");
  assert.equal(persisted.analysisMode, "roundtable");

  // Enriched reviewStock carries essence, expectationGap and validated expertVotes
  const sel = createAiSelection({
    ai: {
      model: () => "review-model",
      chat: async () => ({
        score: 76,
        rating: "重点关注",
        role: "趋势中军",
        essence: "押注行业景气拐点与低估值修复共振",
        expectationGap: "市场担忧需求放缓，但现金流与毛利率已率先企稳",
        expertVotes: [
          { dimension: "技术筹码", stance: "偏多", summary: "周日共振，上方套牢盘仅 12%" },
          { dimension: "逆向风控", stance: "谨慎", summary: "短期乖离略高，需等回踩 5 日线" },
          { dimension: "无效项", stance: "随便", summary: "" }
        ],
        trend: "周日多头共振",
        volume: "缩量回踩 AVWAP20",
        highlights: "RS20 跑赢沪深300",
        risks: "大盘分化波动",
        bullCase: "趋势与盈利双改善",
        bearCase: "成交量尚未放大",
        falsification: "放量跌破 20 日线",
        keyLevels: "支撑 20，压力 24",
        nextDay: "回踩企稳低吸"
      })
    }
  });
  const stockReview = await sel.reviewStock({
    profile: { code: "600519", name: "贵州茅台", asOfDate: "2026-12-03", latest: 34.2, changePct: 1.8 }
  });
  assert.equal(stockReview.items[0].essence, "押注行业景气拐点与低估值修复共振");
  assert.equal(stockReview.items[0].expectationGap, "市场担忧需求放缓，但现金流与毛利率已率先企稳");
  assert.equal(stockReview.items[0].expertVotes.length, 2);
  assert.equal(stockReview.items[0].expertVotes[0].stance, "偏多");
});
