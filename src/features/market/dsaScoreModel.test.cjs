"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { registerTypeScript } = require("../../../qa/register-typescript.cjs");
let restore, dsaScore;
test.before(() => { restore = registerTypeScript(); ({ dsaScore } = require("./dsaScoreModel.ts")); });
test.after(() => restore?.());

const series = (closes, volumes) => closes.map((close, i) => ({ date: `d${i}`, close, volume: volumes ? volumes[i] : 1000 }));

test("steady uptrend pulling back on low volume scores like daily_stock_analysis: bull trend, near MA5, shrink pullback", () => {
  const closes = Array.from({ length: 60 }, (_, i) => 10 + i * 0.1);
  closes[59] = closes[58] - 0.02; // small dip
  const vols = Array.from({ length: 60 }, () => 1000); vols[59] = 500; // shrink
  const r = dsaScore(series(closes, vols));
  assert.ok(r);
  assert.equal(r.parts.find(p => p.label === "趋势").score >= 26, true);
  assert.equal(r.parts.find(p => p.label === "量能").score, 15, "缩量回调 = 15");
  assert.ok(r.parts.reduce((s, p) => s + p.max, 0) === 100);
  assert.equal(r.score, r.parts.reduce((s, p) => s + p.score, 0));
});

test("downtrend scores low and never says buy; far above MA5 is penalised as 严禁追高; too little data returns null", () => {
  const down = dsaScore(series(Array.from({ length: 60 }, (_, i) => 20 - i * 0.2)));
  assert.ok(down.score < 60);
  assert.ok(!["买入", "强烈买入"].includes(down.signal));
  const spike = Array.from({ length: 60 }, () => 10); spike[59] = 11;
  const s = dsaScore(series(spike));
  assert.equal(s.parts.find(p => p.label === "乖离").score, 4);
  assert.match(s.parts.find(p => p.label === "乖离").note, /严禁追高/);
  assert.equal(dsaScore(series([1, 2, 3])), null);
});

test("missing volume is scored neutral (not fake shrink pullback) and flat closes produce RSI 50 (not overbought 100)", () => {
  const closes = Array.from({ length: 60 }, (_, i) => 10 + i * 0.05);
  closes[59] = closes[58] - 0.01;
  const rowsNullVol = closes.map((close, i) => ({ date: `d${i}`, close, volume: i === 59 ? null : 1000 }));
  const r = dsaScore(rowsNullVol);
  assert.ok(r);
  assert.equal(r.parts.find(p => p.label === "量能").score, 10, "null latest volume must not become 0 and trigger 15-pt shrink pullback");

  const flat = dsaScore(series(Array.from({ length: 60 }, () => 10)));
  assert.ok(flat);
  assert.equal(flat.rsi12, 50, "flat price series has neutral RSI 50, not overbought 100");
  assert.equal(flat.parts.find(p => p.label === "RSI").score, 5);
});
