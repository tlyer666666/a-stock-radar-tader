"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildDailyPlan, DAILY_PLAN_RULE } = require("./strategy-signal-engine.cjs");

const DATE = "2026-12-02";
function market(trendPercent, count = 600) {
  const out = {};
  for (let i = 0; i < count; i++) {
    const code = String(600000 + i);
    const rows = Array.from({ length: 70 }, (_, k) => ({ date: k === 69 ? DATE : `2026-09-${String((k % 28) + 1).padStart(2, "0")}`, close: 10, low: 9.8 }));
    rows[63].close = 10; rows[69].close = 10 * (1 + trendPercent / 100);
    out[code] = rows;
  }
  return out;
}
function withPick(histories, code, close, low, ma60Level) {
  histories[code] = Array.from({ length: 70 }, (_, k) => ({ date: k === 69 ? DATE : `2026-09-${String((k % 28) + 1).padStart(2, "0")}`, close: k === 69 ? close : ma60Level, low: k === 69 ? low : ma60Level }));
  return histories;
}
const group = stocks => [{ id: DAILY_PLAN_RULE.strategyId, stocks }];

test("rising market + today's deep bottom first board → tradeable plan with buy cap, stop and position size", () => {
  const h = withPick(market(2), "603880", 6.64, 6.03, 8.2);
  const plan = buildDailyPlan(group([{ code: "603880", name: "测试股", secid: "1.603880", signalDate: DATE }]), h, DATE);
  assert.equal(plan.canTrade, true);
  assert.equal(plan.picks.length, 1);
  const p = plan.picks[0];
  assert.equal(p.maxBuyPrice, Math.round(6.64 * 1.03 * 100) / 100, "buy cap = close × (1 + 3%)");
  assert.equal(p.stopPrice, Math.round(6.03 * 0.97 * 100) / 100, "stop = signal-day low × 0.97");
  assert.equal(p.positionPercent, 20);
  assert.ok(p.ma60GapPercent < -15);
  assert.match(plan.reason, /上涨/);
});

test("falling market → no trade even when the pattern appears; the stock is listed as watch-only", () => {
  const h = withPick(market(-1.5), "603880", 6.64, 6.03, 8.2);
  const plan = buildDailyPlan(group([{ code: "603880", name: "测试股", signalDate: DATE }]), h, DATE);
  assert.equal(plan.canTrade, false);
  assert.equal(plan.picks.length, 0);
  assert.equal(plan.watch.length, 1);
  assert.match(plan.reason, /空仓/);
});

test("only today's signals count, at most five picks ranked by depth below MA60, and thin data refuses to judge", () => {
  const h = market(3);
  const stocks = [];
  for (let i = 0; i < 7; i++) { const code = String(300100 + i); withPick(h, code, 5, 4.9, 6 + i); stocks.push({ code, name: code, signalDate: DATE }); }
  stocks.push({ code: "300999", name: "昨天的信号", signalDate: "2026-12-01" });
  withPick(h, "300999", 5, 4.9, 9);
  const plan = buildDailyPlan(group(stocks), h, DATE);
  assert.equal(plan.picks.length, 5);
  assert.ok(!plan.picks.some(p => p.code === "300999"), "stale signals are not traded");
  assert.deepEqual(plan.picks.map(p => p.code), ["300106", "300105", "300104", "300103", "300102"], "deepest below MA60 first");
  const thin = buildDailyPlan(group(stocks), market(3, 100), DATE);
  assert.equal(thin.canTrade, false);
  assert.match(thin.reason, /无法判断/);
});

test("slices bars on historical asOfDate, ignores extreme corrupted outliers, deduplicates picks, and handles flat market wording", () => {
  const h = market(2);
  // Append a future bar after DATE — buildDailyPlan must still price from DATE, not the future bar.
  for (const rows of Object.values(h)) rows.push({ date: "2026-12-03", close: 99, low: 98 });
  // Inject one corrupted +5000% bar on DATE — must be filtered out instead of skewing equal-weight mean.
  h["600000"][69].close = 500;
  withPick(h, "603880", 6.64, 6.03, 8.2);
  h["603880"].push({ date: "2026-12-03", close: 7.5, low: 7.0 });
  const plan = buildDailyPlan(group([
    { code: "603880", name: "测试股", secid: "1.603880", signalDate: DATE },
    { code: "603880", name: "测试股", secid: "1.603880", signalDate: DATE }
  ]), h, DATE);
  assert.equal(plan.canTrade, true);
  assert.equal(plan.picks.length, 1, "duplicate codes are deduplicated");
  assert.equal(plan.picks[0].close, 6.64, "uses asOfDate bar even when newer bars exist");
  assert.ok(plan.market.changePercent < 5, "corrupted outlier is excluded from market trend");

  const flat = buildDailyPlan(group([]), market(0), DATE);
  assert.equal(flat.canTrade, false);
  assert.match(flat.reason, /未上涨/);
});
