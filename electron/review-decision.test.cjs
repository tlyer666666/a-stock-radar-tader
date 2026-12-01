"use strict";
// 大盘复盘决策门控（是否允许开新仓的裁判）：门控矩阵 + 证据项 + 「没取到不等于 0」。
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildMarketReviewDecision, validBreadth } = require("./review-decision.cjs");

// 观测时刻：2026-11-27（周五）北京时间 16:00，已收盘
const CLOSED = "2026-11-27T08:00:00.000Z";
const index = (patch = {}) => ({ code: "000985", name: "中证全指", date: "2026-11-27", close: 5200, ma60: 5000, historyBars: 120, ...patch });
const snapshot = (patch = {}) => ({ generatedAt: CLOSED, indices: [index()], focusSectors: [{ name: "半导体", poolLimitUps: 6, relativeReturn: 1.2 }], ...patch });
const input = (patch = {}) => ({
  emotion: { date: "2026-11-27", limitUpCount: 60, limitDownCount: 5 },
  market: { stockCount: 5000, upCount: 3000, downCount: 1800, flatCount: 200 },
  ladderPools: { failedPool: [], failedPoolAvailable: true },
  ...patch
});
const ids = decision => decision.evidence.map(item => item.id);

test("market gate matrix: open, blocked, and every reason for unknown", () => {
  const open = buildMarketReviewDecision(input(), snapshot());
  assert.equal(open.marketGate, "open");
  assert.equal(open.status, "conditional");
  assert.ok(ids(open).includes("market-support"));
  assert.equal(open.canPlan, false, "the market review never authorises a trade plan by itself");

  const blocked = buildMarketReviewDecision(input(), snapshot({ indices: [index({ close: 4900 })] }));
  assert.equal(blocked.marketGate, "blocked");
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.evidence[0].id, "market-veto", "the veto is listed first");
  assert.equal(ids(blocked).includes("market-support"), false);

  // 收盘价恰好等于 60 日线：不算跌破
  assert.equal(buildMarketReviewDecision(input(), snapshot({ indices: [index({ close: 5000 })] })).marketGate, "open");

  const cases = {
    "不足 60 根日线": snapshot({ indices: [index({ historyBars: 59 })] }),
    "均线缺失": snapshot({ indices: [index({ ma60: 0 })] }),
    "历史校验未过": snapshot({ indices: [index({ historyValid: false })] }),
    "没有中证全指": snapshot({ indices: [{ code: "000300", name: "沪深300", date: "2026-11-27", close: 1, ma60: 1, historyBars: 120 }] }),
    "日期在未来": snapshot({ indices: [index({ date: "2026-11-28" })] }),
    "数据已过 7 天": snapshot({ indices: [index({ date: "2026-11-19" })] }),
    "盘中未收盘": snapshot({ generatedAt: "2026-11-27T03:00:00.000Z" })
  };
  for (const [label, snap] of Object.entries(cases)) {
    const decision = buildMarketReviewDecision(input(label === "数据已过 7 天" ? { emotion: { date: "2026-11-19", limitUpCount: 60, limitDownCount: 5 } } : {}), snap);
    assert.equal(decision.marketGate, "unknown", label);
    assert.notEqual(decision.status, "conditional", label);
    assert.ok(ids(decision).includes("market-data"), `${label}: says why no verdict is possible`);
  }
  // 情绪数据和指数不是同一天：不放在一起下结论
  const misaligned = buildMarketReviewDecision(input({ emotion: { date: "2026-11-26", limitUpCount: 60, limitDownCount: 5 } }), snapshot());
  assert.equal(misaligned.marketGate, "unknown");
  assert.match(misaligned.steps[0].facts.join(""), /日期对不上/);
  // 紧凑日期格式同样识别
  assert.equal(buildMarketReviewDecision(input({ emotion: { date: "20261127", limitUpCount: 60, limitDownCount: 5 } }), snapshot({ indices: [index({ date: "20261127" })] })).marketGate, "open");
});

test("divergence evidence fires on the right side of each comparison", () => {
  const calm = buildMarketReviewDecision(input(), snapshot());
  assert.equal(ids(calm).includes("breadth-divergence"), false);
  assert.equal(ids(calm).includes("emotion-divergence"), false);
  const weakBreadth = buildMarketReviewDecision(input({ market: { stockCount: 5000, upCount: 1800, downCount: 3000, flatCount: 200 } }), snapshot());
  assert.ok(ids(weakBreadth).includes("breadth-divergence"));
  assert.equal(weakBreadth.marketGate, "open", "breadth is evidence, not the gate");
  const weakEmotion = buildMarketReviewDecision(input({ emotion: { date: "2026-11-27", limitUpCount: 10, limitDownCount: 40 } }), snapshot());
  assert.ok(ids(weakEmotion).includes("emotion-divergence"));
  // 相等不算背离
  const tie = buildMarketReviewDecision(input({ emotion: { date: "2026-11-27", limitUpCount: 20, limitDownCount: 20 }, market: { stockCount: 5000, upCount: 2400, downCount: 2400, flatCount: 200 } }), snapshot());
  assert.equal(ids(tie).includes("emotion-divergence"), false);
  assert.equal(ids(tie).includes("breadth-divergence"), false);
  assert.deepEqual(ids(weakBreadth), [...ids(weakBreadth)].sort((a, b) => weakBreadth.evidence.find(x => x.id === a).priority - weakBreadth.evidence.find(x => x.id === b).priority), "evidence is ordered by priority");
});

test("missing data stays missing: never a zero, never a neutral placeholder", () => {
  const missing = buildMarketReviewDecision(input({ market: null, emotion: null, ladderPools: { failedPool: null, failedPoolAvailable: false } }), snapshot({ focusSectors: [] }));
  const metric = id => missing.metrics.find(item => item.id === id).value;
  assert.equal(metric("breadth"), null);
  assert.equal(metric("limitUp"), null);
  assert.equal(metric("limitDown"), null);
  assert.equal(metric("failedBoards"), null, "an unavailable failed-board pool is not zero failed boards");
  assert.ok(ids(missing).includes("coverage"));
  assert.match(missing.steps.find(step => step.id === "conflicts").facts.join(""), /没取到炸板数据/);
  assert.equal(missing.context.at(-1).id, "sector-missing");
  // 来源被标记不可用时，即使数字看着正常也不采用
  const flagged = buildMarketReviewDecision(input({ sourceAvailability: { market: false, emotion: false } }), snapshot());
  assert.equal(flagged.metrics.find(item => item.id === "breadth").value, null);
  assert.equal(flagged.metrics.find(item => item.id === "limitUp").value, null);
  // 0 家跌停是真实读数，要保留
  const zero = buildMarketReviewDecision(input({ emotion: { date: "2026-11-27", limitUpCount: 30, limitDownCount: 0 } }), snapshot());
  assert.equal(zero.metrics.find(item => item.id === "limitDown").value, 0);
  assert.equal(zero.metrics.find(item => item.id === "failedBoards").value, 0);
});

test("breadth counts must be non-negative integers that add up", () => {
  assert.equal(validBreadth({ stockCount: 10, upCount: 6, downCount: 3, flatCount: 1 }), true);
  assert.equal(validBreadth({ stockCount: 10, upCount: 6, downCount: 3, flatCount: 2 }), false, "counts must sum to the total");
  assert.equal(validBreadth({ stockCount: 0, upCount: 0, downCount: 0, flatCount: 0 }), false);
  assert.equal(validBreadth({ stockCount: 10, upCount: 6.5, downCount: 2.5, flatCount: 1 }), false);
  assert.equal(validBreadth({ stockCount: 10, upCount: null, downCount: 9, flatCount: 1 }), false, "null is not zero");
  assert.equal(validBreadth({ stockCount: 10, upCount: "", downCount: 9, flatCount: 1 }), false);
  assert.equal(validBreadth(null), false);
});
