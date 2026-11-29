"use strict";

require("../qa/test-env.cjs");
const assert = require("node:assert/strict");
const { test } = require("node:test");
const services = require("./services.cjs");
const securityAnalysis = require("./services/security-analysis.cjs");

test("security-analysis exposes non-empty pattern catalog and deterministic ATR/plan gating", () => {
  const ids = services.getStrategyPatternIds();
  assert.ok(ids instanceof Set && ids.size > 0);

  const history = Array.from({ length: 20 }, (_, i) => ({
    date: `2026-10-${String(i + 1).padStart(2, "0")}`,
    open: 10 + i * 0.1,
    high: 10.6 + i * 0.1,
    low: 9.6 + i * 0.1,
    close: 10.2 + i * 0.1,
    volume: 100000
  }));

  assert.equal(securityAnalysis.calculateAtr(history.slice(0, 10), 14), null);
  const atr = securityAnalysis.calculateAtr(history, 14);
  assert.ok(Number.isFinite(atr) && atr > 0);
  assert.equal(securityAnalysis.clampScore(150), 100);
  assert.equal(securityAnalysis.clampScore("bad", 5, 95), 5);
  assert.ok(securityAnalysis.movingAverage(history, 5) > 0);

  const analysis = {
    mrs: 84,
    exactNode: true,
    alertQualified: true,
    strategyQualified: true,
    riskPenalty: 5,
    qualification: { riskVetoPassed: true },
    historicalEdge: { passed: true }
  };
  const plan = securityAnalysis.buildTradePlan(
    analysis,
    { latest: 12.1, open: 12.0, preClose: 11.9 },
    history,
    { stopLossATRMultiple: 2, takeProfitATRMultiple: 4, maxRiskPerTradePercent: 1, maxPositionPercent: 30, maxHoldingBars: 20 }
  );
  assert.equal(plan.signal, "BUY_AGGRESSIVE");
  assert.ok(plan.stopLossPrice < plan.entryPrice);
  assert.ok(plan.takeProfitPrice > plan.entryPrice);
});

test("buildTradeExecutionReadiness enforces blockers vs warnings accurately", () => {
  const blocked = services.buildTradeExecutionReadiness(
    {
      mrs: 60,
      riskPenalty: 40,
      qualification: { riskVetoPassed: false },
      historicalEdge: { passed: false, passReason: "收益不足" }
    },
    { signal: "WAIT", positionSizePercent: 0, executionFillRatePercent: 50, killSwitchTriggered: true, riskReward: 1.0 },
    { minExecutionRatePercent: 85 }
  );
  assert.equal(blocked.level, "block");
  assert.equal(blocked.status, "BLOCK");
  assert.equal(blocked.canExecute, false);
  assert.ok(blocked.reasons.length >= 4);

  const passed = services.buildTradeExecutionReadiness(
    {
      mrs: 85,
      riskPenalty: 5,
      qualification: { riskVetoPassed: true },
      historicalEdge: { passed: true }
    },
    { signal: "BUY", positionSizePercent: 15, executionFillRatePercent: 98, killSwitchTriggered: false, riskReward: 2.0 },
    { minExecutionRatePercent: 85 }
  );
  assert.equal(passed.level, "pass");
  assert.equal(passed.status, "PASS");
  assert.equal(passed.canExecute, true);
});

test("edgeGateFromStats evaluates sample thresholds, win rate, average return, and strictGate", () => {
  const weak = services.edgeGateFromStats({
    stats: [{ id: "currentCombination", sampleCount: 15, winRate5: 40, average5: 0.1, worstMdd5: -25, confidence: "低" }]
  });
  assert.equal(weak.passed, false);
  assert.ok(weak.penalty > 0);
  assert.ok(weak.reasons.length >= 1);

  const poorStats = services.edgeGateFromStats(
    { stats: [{ id: "currentCombination", sampleCount: 40, winRate5: 40, average5: 0.1, worstMdd5: -25, confidence: "中" }] },
    { minimumSamples: 30, strictGate: true }
  );
  assert.equal(poorStats.passed, false);
  assert.ok(poorStats.reasons.length >= 4);

  const strong = services.edgeGateFromStats(
    { stats: [{ id: "currentCombination", sampleCount: 80, winRate5: 65, average5: 1.5, worstMdd5: -6, confidence: "高" }] },
    { minimumSamples: 30, strictGate: true }
  );
  assert.equal(strong.passed, true);
  assert.equal(strong.penalty, 0);
});

test("analyzeSecurity fails closed with a degraded marker when unadjusted replayHistory fails (no forward-adjusted fallback)", async (t) => {
  const { resetMarketSourceHealth } = require("./market-source-health.cjs");
  const originalFetch = global.fetch;
  resetMarketSourceHealth();
  t.after(() => {
    global.fetch = originalFetch;
    resetMarketSourceHealth();
  });

  // Build 30 recent weekday trading sessions ending on/near today with a clear +10% limit-up bar on bar 25
  const dates = [];
  for (let offset = 60; offset >= 0 && dates.length < 30; offset -= 1) {
    const d = new Date(Date.now() - offset * 86400000);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) dates.push(d.toISOString().slice(0, 10));
  }
  while (dates.length < 30) {
    const prev = Date.parse(`${dates[0]}T00:00:00Z`) - 86400000;
    const d = new Date(prev);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) dates.unshift(d.toISOString().slice(0, 10));
  }
  const qfqKlines = dates.map((date, i) => {
    const prev = i < 25 ? 10 : 11;
    const close = i < 25 ? 10 : 11;
    const open = i === 25 ? 10.1 : prev;
    const high = i === 25 ? 11 : close + 0.1;
    const low = i === 25 ? 10.05 : close - 0.1;
    const pct = i === 25 ? 10 : 0;
    const chg = i === 25 ? 1 : 0;
    return `${date},${open},${close},${high},${low},10000,${close * 10000 * 100},2,${pct},${chg},1.5`;
  });

  global.fetch = async (url) => {
    const textUrl = String(url);
    // Eastmoney stock quote
    if (textUrl.includes("/api/qt/stock/get")) {
      return new Response(JSON.stringify({
        data: { f57: "600999", f58: "回归测试股", f127: "电子", f43: 1100, f46: 1100, f44: 1110, f45: 1090, f60: 1100, f47: 10000, f48: 11000000, f168: 150, f170: 0 }
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    // Eastmoney kline: fqt=1 succeeds (forward-adjusted), fqt=0 fails (simulates unadjusted replayHistory outage)
    if (textUrl.includes("/api/qt/stock/kline/get")) {
      const parsed = new URL(textUrl);
      if (parsed.searchParams.get("fqt") === "1" && parsed.searchParams.get("secid") === "1.600999") {
        return new Response(JSON.stringify({
          data: { code: "600999", name: "回归测试股", klines: qfqKlines }
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("unavailable", { status: 503 });
    }
    // All secondary/optional calls fail gracefully
    return new Response("unavailable", { status: 503 });
  };

  const result = await securityAnalysis.analyzeSecurity(
    { code: "600999", secid: "1.600999", name: "回归测试股" },
    { provider: "eastmoney", fallbackEnabled: true }
  );
  // fail-closed 语义（2026-11-29 修正）：不复权源失败时不得退回前复权序列——
  // 除权附近的涨停目标价用前复权价算是错的。「未识别事件」必须带着 degraded 标记，
  // 让界面知道这是取数失败而不是真的没有涨停事件。
  assert.equal(result.analysis.limitEvent ?? null, null, "unadjusted history missing must fail closed, not fall back to forward-adjusted prices");
  assert.ok(result.degradedSources.includes("unadjusted_history"), "degraded source must be surfaced");
  assert.match(String(result.warning || ""), /不复权历史行情获取失败/);
});

test("C-4 & C-5: edgeGateFromStats deducts costs for gross stats, uses settled independent samples, and never coerces null metrics to zero", () => {
  // Gross 0.35% cannot pass a 0.3% net hurdle once A-share round-trip costs (~0.232%) are deducted
  const grossEdge = services.edgeGateFromStats({
    stats: [{ id: "currentCombination", sampleCount: 40, n5: 40, independentN5: 40, winRate5: 55, average5: 0.35, worstMdd5: -8, confidence: "中等" }]
  });
  assert.equal(grossEdge.passed, false);
  assert.ok(grossEdge.average5 < 0.3);

  // Overlapping T+3/5/7/9 nodes cannot inflate 10 independent events into 40 samples
  const inflated = services.edgeGateFromStats({
    costsIncluded: true,
    stats: [{ id: "currentCombination", sampleCount: 40, n5: 40, independentEventCount: 10, independentN5: 10, winRate5: 65, average5: 1.5, worstMdd5: -5, confidence: "偏低" }]
  });
  assert.equal(inflated.passed, false);
  assert.equal(inflated.sampleCount, 10);

  // Unsettled samples (sampleCount=40, n5=0) and null metrics must never coerce to 0
  const unsettled = services.edgeGateFromStats({
    costsIncluded: true,
    stats: [{ id: "currentCombination", sampleCount: 40, n5: 0, winRate5: null, average5: null, worstMdd5: null, confidence: "不足" }]
  });
  assert.equal(unsettled.passed, false);
  assert.equal(unsettled.sampleCount, 0);
  assert.equal(unsettled.winRate5, null);
  assert.equal(unsettled.average5, null);
  assert.equal(unsettled.worstMdd5, null);
});

test("H-9: calculateAtr averages all 14 true ranges for a 15-bar history and buildTradePlan keeps stop positive and respects risk budget", () => {
  // 15 bars: bar 1..13 have TR=1.0, bar 14 has TR=15.0 -> true 14-period ATR = (13*1 + 15) / 14 = 2.0 (NOT 15.0!)
  const bars15 = Array.from({ length: 15 }, (_, i) => ({
    date: `2026-10-${String(i + 1).padStart(2, "0")}`,
    open: 10,
    high: i === 14 ? 25 : 11,
    low: 10,
    close: 10,
    volume: 10000
  }));
  const atr15 = securityAnalysis.calculateAtr(bars15, 14);
  assert.ok(Math.abs(atr15 - 2.0) < 1e-9, `expected 14-bar average TR=2.0, got ${atr15}`);

  const baseAnalysis = {
    mrs: 85,
    exactNode: true,
    alertQualified: true,
    strategyQualified: true,
    riskPenalty: 0,
    qualification: { riskVetoPassed: true },
    historicalEdge: { passed: true }
  };

  // Wide stop (>20%): 1% max risk budget requires <5% position; must NOT enforce 5% floor or hide risk overshoot
  const wideStopHistory = Array.from({ length: 16 }, (_, i) => ({
    date: `2026-10-${String(i + 1).padStart(2, "0")}`,
    open: 10,
    high: 12,
    low: 10,
    close: 10,
    volume: 10000
  }));
  const widePlan = securityAnalysis.buildTradePlan(
    baseAnalysis,
    { latest: 10, open: 10, preClose: 10 },
    wideStopHistory,
    { stopLossATRMultiple: 2, takeProfitATRMultiple: 3.2, maxRiskPerTradePercent: 1, maxPositionPercent: 30 }
  );
  // Stop distance = 2 * 2 / 10 = 40%; 1% risk budget => max position = 2.5% * confidence <= 2.5%
  assert.ok(widePlan.positionSizePercent > 0 && widePlan.positionSizePercent < 5, `expected position < 5%, got ${widePlan.positionSizePercent}`);
  assert.ok(widePlan.maxLossBudgetPercent <= 1.0 + 1e-9, `maxLossBudgetPercent must stay within 1% risk budget`);
  assert.ok(Math.abs(widePlan.maxLossBudgetPercent - Number(((widePlan.positionSizePercent * widePlan.stopLossDistancePercent) / 100).toFixed(2))) <= 0.02);

  // Extreme ATR where stop distance >= 100% of price: stopLossPrice stays strictly positive and plan is blocked (WAIT, 0% size)
  const extremePlan = securityAnalysis.buildTradePlan(
    baseAnalysis,
    { latest: 1.0, open: 1.0, preClose: 1.0 },
    wideStopHistory,
    { stopLossATRMultiple: 2, takeProfitATRMultiple: 3.2, maxRiskPerTradePercent: 1, maxPositionPercent: 30 }
  );
  assert.ok(extremePlan.stopLossPrice > 0, `stopLossPrice must stay strictly positive, got ${extremePlan.stopLossPrice}`);
  assert.equal(extremePlan.stopInvalid, true);
  assert.equal(extremePlan.signal, "WAIT");
  assert.equal(extremePlan.positionSizePercent, 0);
  assert.equal(extremePlan.maxLossBudgetPercent, 0);
});
