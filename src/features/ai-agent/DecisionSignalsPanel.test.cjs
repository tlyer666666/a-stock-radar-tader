"use strict";

const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { registerTypeScript } = require("../../../qa/register-typescript.cjs");
const { createHookHarness, find } = require("../../../qa/research-hook-harness.cjs");

let restoreTypeScript;
let panel;
let model;
before(() => { restoreTypeScript = registerTypeScript(); panel = require("./DecisionSignalsPanel.tsx"); model = require("./decisionSignalModel.ts"); });
after(() => restoreTypeScript?.());

const summary = extra => ({ total: 0, completed: 0, hit: 0, miss: 0, neutral: 0, unable: 0, enough: false, minSample: 10, hitRatePct: null, avgReturnPct: null, maxAdversePct: null, ...extra });
const signal = extra => ({
  id: "s1", code: "600519", name: "贵州茅台", assetType: "stock", status: "active", createdAt: "2026-11-20T02:00:00.000Z", updatedAt: "2026-11-20T02:00:00.000Z", expiresAt: "2026-11-28T02:00:00.000Z",
  action: "buy", horizon: "5d", entryLow: 1450, entryHigh: 1470, stopLoss: 1400, targetPrice: 1560, invalidation: "跌破 1400", watch: ["放量过 1480"], reason: "回踩企稳", guardrail: "",
  stance: "偏多", confidence: "中", referencePrice: 1466.5, source: { conversationId: "c", messageId: "", model: "m", skills: [] },
  outcomes: { 1: { status: "done", verdict: "hit", returnPct: 2.1, maxAdversePct: 0.4, stopHit: false, targetHit: false, endDate: "2026-11-23", endClose: 1497, startPrice: 1466.5 }, 3: { status: "done", verdict: "miss", returnPct: -5, maxAdversePct: 5, stopHit: true, targetHit: false, endDate: "2026-11-25", endClose: 1393, startPrice: 1466.5 } },
  feedback: "useful", ...extra
});

test("plan and outcome text read plainly; thin samples never show a hit rate", () => {
  assert.equal(model.planText(signal()), "入场 1450–1470 · 止损 1400 · 目标 1560");
  assert.equal(model.planText({ entryLow: null, entryHigh: null, stopLoss: null, targetPrice: null }), "");
  assert.deepEqual(model.outcomeText(signal().outcomes[1]), { text: "对 +2.1%", tone: "good" });
  assert.deepEqual(model.outcomeText(signal().outcomes[3]), { text: "破止损 -5.0%", tone: "bad" });
  assert.deepEqual(model.outcomeText(undefined), { text: "待评", tone: "muted" });
  assert.deepEqual(model.outcomeText({ status: "unable", reason: "x" }), { text: "不评", tone: "muted" });
  assert.match(model.summaryText(summary({ completed: 4 })), /已评 4 条，不足 10 条，暂不给命中率/);
  assert.match(model.summaryText(summary({ completed: 12, enough: true, hit: 7, miss: 3, neutral: 2, hitRatePct: 70, avgReturnPct: 1.3 })), /命中率 70%（对 7 \/ 错 3 \/ 平 2）· 平均涨跌 \+1.3%/);
  assert.equal(model.actionTone("avoid"), "down");
  assert.equal(model.actionTone("watch"), "muted");
});

test("the advice table shows plan, per-horizon results, status, guardrail and an honest stats row", () => {
  const data = { signals: [signal(), signal({ id: "s2", action: "watch", rawAction: "buy", guardrail: "没有给出止损价或失效条件，按观望记录", status: "expired", outcomes: {}, feedback: null })],
    stats: { total: 2, active: 1, byDays: { 1: summary({ completed: 1 }), 3: summary({ completed: 1 }), 5: summary(), 10: summary({ completed: 12, enough: true, hit: 7, miss: 3, neutral: 2, hitRatePct: 70, avgReturnPct: 1.3 }) }, byAction: {}, feedback: { useful: 1, notUseful: 0 }, minSample: 10, hitPct: 1 },
    evaluation: { evaluated: 1, failed: 2 } };
  const html = renderToStaticMarkup(React.createElement(panel.DecisionSignalsTable, { data, busy: false, filter: "", onFilter() {}, onRefresh() {}, onUpdate() {} }));
  for (const text of ["AI 建议", "贵州茅台", "买入", "入场 1450–1470 · 止损 1400 · 目标 1560", "失效：跌破 1400", "对 +2.1%", "破止损 -5.0%", "待评", "生效中", "已过期", "没有给出止损价或失效条件，按观望记录", "70%", "不足 10 条", "有 2 只股票的日线没读到"]) assert.ok(html.includes(text), text);
  const empty = renderToStaticMarkup(React.createElement(panel.DecisionSignalsTable, { data: { signals: [], stats: null, evaluation: null }, busy: false, filter: "", onFilter() {}, onRefresh() {}, onUpdate() {} }));
  assert.match(empty, /还没有建议/);
  const card = renderToStaticMarkup(React.createElement(panel.DecisionCard, { decision: { id: "s1", action: "buy", actionLabel: "买入", horizon: "5d", horizonLabel: "5 个交易日", entryLow: 1450, entryHigh: 1470, stopLoss: 1400, targetPrice: 1560, invalidation: "跌破 1400", watch: [], guardrail: "", expiresAt: "", created: true } }));
  assert.match(card, /已记入 AI 建议/);
  assert.match(card, /管 5 个交易日/);
  const cardWithOpen = renderToStaticMarkup(React.createElement(panel.DecisionCard, { decision: { id: "s1", action: "buy", actionLabel: "买入", horizon: "5d", horizonLabel: "5 个交易日", entryLow: 1450, entryHigh: 1470, stopLoss: 1400, targetPrice: 1560, invalidation: "跌破 1400", watch: [], guardrail: "", expiresAt: "", created: true }, onOpen() {} }));
  assert.match(cardWithOpen, /查看全部建议/);
});

test("handles failed evaluation, all-neutral summaries, non-finite numbers, capped totals and tabpanel a11y", () => {
  assert.equal(model.planText({ entryLow: Number.NaN, entryHigh: Infinity, stopLoss: Number.NaN, targetPrice: null }), "");
  assert.deepEqual(model.outcomeText({ status: "done", verdict: "neutral", returnPct: Number.NaN, maxAdversePct: null, stopHit: false, targetHit: false, endDate: "", endClose: null, startPrice: 10 }), { text: "平", tone: "muted" });
  const allNeutral = summary({ completed: 10, enough: true, hit: 0, miss: 0, neutral: 10, hitRatePct: null, avgReturnPct: 0.1 });
  assert.match(model.summaryText(allNeutral), /全持平（平 10）/);
  assert.doesNotMatch(model.summaryText(allNeutral), /命中率 --%/);

  const failedData = {
    signals: [signal()],
    stats: { total: 350, active: 12, byDays: { 1: allNeutral, 3: summary(), 5: summary(), 10: summary() }, byAction: {}, feedback: { useful: 0, notUseful: 0 }, minSample: 10, hitPct: 1 },
    evaluation: { evaluated: 0, failed: -1 }
  };
  const html = renderToStaticMarkup(React.createElement(panel.DecisionSignalsTable, { data: failedData, busy: false, filter: "", onFilter() {}, onRefresh() {}, onUpdate() {} }));
  assert.match(html, /role="alert"[^>]*>事后验证未能完成，请稍后重试/);
  assert.match(html, /全部 350/);
  assert.match(html, /列表最多展示最近 1 条，共 350 条记录/);
  assert.match(html, /<strong>全持平<\/strong>/);
  assert.match(html, /aria-controls="agent-signals-tabpanel"/);
  assert.match(html, /role="tabpanel"/);
});

test("DecisionSignalsPanel prevents slow load from overwriting newer mutation and caches filter + data within 60s", async () => {
  const prevWindow = global.window;
  const prevNow = Date.now;
  let now = 1_760_000_000_000;
  Date.now = () => now;
  panel.resetDecisionSignalsCache();

  const signalCalls = [];
  const pendingSignals = [];
  const pendingUpdates = [];
  const s1 = signal({ id: "s1", status: "active" });
  const s2 = signal({ id: "s2", code: "300750", name: "宁德时代", status: "closed" });

  global.window = {
    stockApi: {
      ai: {
        agent: {
          signals(input) {
            signalCalls.push(input);
            return new Promise((resolve, reject) => pendingSignals.push({ input, resolve, reject }));
          },
          updateSignal(input) {
            return new Promise((resolve, reject) => pendingUpdates.push({ input, resolve, reject }));
          }
        }
      }
    }
  };

  try {
    const first = createHookHarness(panel.default, { props: {} });
    first.render();
    first.render();
    assert.deepEqual(signalCalls, [{ evaluate: true }]);
    const table = () => find(first.tree, node => node.type === panel.DecisionSignalsTable);
    assert.equal(table().props.busy, true);

    // While slow initial load is in flight, user closes s1 via updateSignal
    table().props.onUpdate({ id: "s1", status: "closed" });
    pendingUpdates.shift().resolve({ signals: [s2], stats: null, evaluation: null });
    await first.flush();
    assert.deepEqual(table().props.data.signals.map(item => item.id), ["s2"]);

    // Slow initial load now resolves with stale [s1, s2]: must NOT overwrite [s2], but MUST clear busy
    pendingSignals.shift().resolve({ signals: [s1, s2], stats: null, evaluation: null });
    await first.flush();
    assert.deepEqual(table().props.data.signals.map(item => item.id), ["s2"], "stale load does not overwrite newer mutation");
    assert.equal(table().props.busy, false, "finally still clears busy");

    // Manual refresh always evaluates and populates cache; filter is also cached
    table().props.onFilter("closed");
    first.render();
    table().props.onRefresh();
    first.render();
    assert.deepEqual(signalCalls.at(-1), { evaluate: true });
    pendingSignals.shift().resolve({ signals: [s2], stats: null, evaluation: null });
    await first.flush();
    first.dispose();

    // Remount within 60s restores filter + data immediately and skips evaluate: true
    now += 15_000;
    const second = createHookHarness(panel.default, { props: {} });
    second.render();
    const secondTable = () => find(second.tree, node => node.type === panel.DecisionSignalsTable);
    assert.equal(secondTable().props.filter, "closed", "cached filter restored immediately");
    assert.deepEqual(secondTable().props.data.signals.map(item => item.id), ["s2"], "cached data restored immediately");
    assert.deepEqual(signalCalls.at(-1), { evaluate: false }, "remount within 60s skips redundant evaluate:true");
    pendingSignals.shift().resolve({ signals: [s2], stats: null, evaluation: null });
    await second.flush();

    // Manual refresh still runs evaluate: true even within 60s
    secondTable().props.onRefresh();
    second.render();
    assert.deepEqual(signalCalls.at(-1), { evaluate: true }, "manual refresh always runs evaluate:true");
    pendingSignals.shift().resolve({ signals: [s2], stats: null, evaluation: null });
    await second.flush();
    second.dispose();

    // Remount after 60s runs evaluate: true again
    now += 61_000;
    const third = createHookHarness(panel.default, { props: {} });
    third.render();
    assert.deepEqual(signalCalls.at(-1), { evaluate: true }, "remount after 60s evaluates again");
    pendingSignals.shift().resolve({ signals: [s2], stats: null, evaluation: null });
    await third.flush();
    third.dispose();
  } finally {
    panel.resetDecisionSignalsCache();
    Date.now = prevNow;
    global.window = prevWindow;
  }
});

test("renders signal meta (R:R, regime, deep mode) and byRrTier / byRegime attribution honestly", () => {
  assert.equal(model.signalMetaText({ rrRatio: 2.35, regime: "进攻", analysisMode: "deep" }), "R:R 2.4:1 · 大盘进攻 · 深度");
  assert.equal(model.signalMetaText({ rrRatio: 2.5, regime: "进攻", analysisMode: "roundtable" }), "R:R 2.5:1 · 大盘进攻 · 专家圆桌");
  assert.equal(model.signalMetaText({ rrRatio: Number.NaN, regime: "", analysisMode: "quick" }), "");
  assert.equal(model.attributionBucketText({ count: 14, d5: summary({ completed: 12, enough: true, hit: 8, miss: 4, hitRatePct: 67, avgReturnPct: 2.4 }) }), "14条 · 5日命中 67% / +2.4%");
  assert.equal(model.attributionBucketText({ count: 3, d5: summary({ completed: 2, enough: false }) }), "3条 · 已评2");

  const data = {
    signals: [signal({ meta: { rrRatio: 2.2, regime: "进攻", analysisMode: "deep" } })],
    stats: {
      total: 12, active: 2,
      byDays: { 1: summary(), 3: summary(), 5: summary(), 10: summary() },
      byAction: {},
      byRrTier: { "高赔率(≥2)": { count: 12, d5: summary({ completed: 10, enough: true, hit: 7, miss: 3, hitRatePct: 70, avgReturnPct: 1.9 }) } },
      byRegime: { "进攻": { count: 5, d5: summary({ completed: 3, enough: false }) } },
      feedback: { useful: 1, notUseful: 0 }, minSample: 10, hitPct: 1
    },
    evaluation: null
  };
  const html = renderToStaticMarkup(React.createElement(panel.DecisionSignalsTable, { data, busy: false, filter: "", onFilter() {}, onRefresh() {}, onUpdate() {} }));
  for (const text of ["赔率归因", "高赔率(≥2)", "5日命中 70% / +1.9%", "周期归因", "进攻", "5条 · 已评3", "R:R 2.2:1 · 大盘进攻 · 深度"]) {
    assert.ok(html.includes(text), `missing expected text: ${text}`);
  }
});

test("closed-loop cockpit prefill: parseEntryZone, computeInitialPlanValues, AI picks/decision targets & cockpit buttons", () => {
  const qp = require("../../components/QuickPlanModal.tsx");
  const customModel = require("../ai-picks/aiCustomModel.ts");

  // Entry zone parsing ignores MA/percentage noise and handles ranges or single prices
  assert.deepEqual(qp.parseEntryZone("回踩5日线 14.50~15.20 元"), { low: 14.5, high: 15.2 });
  assert.deepEqual(qp.parseEntryZone("1450-1470"), { low: 1450, high: 1470 });
  assert.deepEqual(qp.parseEntryZone("关注 -2% 回踩 20.5"), { low: 20.5, high: 20.5 });
  assert.deepEqual(qp.parseEntryZone("观望等待"), { low: null, high: null });

  // Explicit AI prices pre-fill cleanly while keeping form invariants valid
  const prefilled = qp.computeInitialPlanValues({
    code: "600519", name: "贵州茅台", referencePrice: 1465,
    initialBuyLow: 1450, initialBuyHigh: 1470, initialStopPrice: 1400, initialTargetPrice: 1560
  });
  assert.deepEqual(prefilled, { buyLow: "1450.00", buyHigh: "1470.00", stopPrice: "1400.00", targetPrice: "1560.00", hasPrefill: true });

  // AI picks target builder prefers AI tradePlan and falls back to profile ATR riskReward
  const fromAi = customModel.buildAiQuickPlanTarget({
    code: "600519", name: "贵州茅台", referencePrice: 1465,
    ai: { code: "600519", name: "贵州茅台", score: 82, rating: "重点关注", highlights: "核心龙头", risks: "高估值", nextDay: "关注放量", falsification: "跌破1400", tradePlan: { entryZone: "1450~1470", stopPrice: 1400, targetPrice: 1580, rrText: "2.3:1" } },
    profile: { latest: 1465, riskReward: { atrPct: 2.5, stopPrice: 1390, target1Price: 1550 } }
  });
  assert.equal(fromAi.initialBuyLow, 1450);
  assert.equal(fromAi.initialBuyHigh, 1470);
  assert.equal(fromAi.initialStopPrice, 1400);
  assert.equal(fromAi.initialTargetPrice, 1580);
  assert.equal(fromAi.planSourceLabel, "AI 交易计划");
  assert.match(fromAi.defaultNote, /证伪：跌破1400/);

  const fromRr = customModel.buildAiQuickPlanTarget({
    code: "300750", name: "宁德时代", referencePrice: 200,
    profile: { latest: 200, riskReward: { atrPct: 3, stopPrice: 191, target1Price: 222 } }
  });
  assert.equal(fromRr.initialStopPrice, 191);
  assert.equal(fromRr.initialTargetPrice, 222);
  assert.equal(fromRr.atr, 6);
  assert.equal(fromRr.planSourceLabel, "ATR 赔率测算");

  // DecisionSignalsPanel helpers and button visibility (active buy gets +驾驶舱, avoid/expired does not)
  assert.equal(panel.isCockpitEligibleAction("buy"), true);
  assert.equal(panel.isCockpitEligibleAction("watch"), true);
  assert.equal(panel.isCockpitEligibleAction("avoid"), false);
  const decTarget = panel.quickPlanFromDecision({
    code: "600519", name: "贵州茅台", assetType: "stock",
    decision: signal(), referencePrice: 1466.5
  });
  assert.equal(decTarget.initialBuyLow, 1450);
  assert.equal(decTarget.initialStopPrice, 1400);
  assert.equal(decTarget.initialTargetPrice, 1560);

  const cardHtml = renderToStaticMarkup(React.createElement(panel.DecisionCard, {
    decision: { id: "s1", action: "buy", actionLabel: "买入", horizon: "5d", horizonLabel: "5 个交易日", entryLow: 1450, entryHigh: 1470, stopLoss: 1400, targetPrice: 1560, invalidation: "跌破 1400", watch: [], guardrail: "", expiresAt: "", created: true },
    onAddToCockpit() {}
  }));
  assert.match(cardHtml, /\+加入驾驶舱/);

  const tableHtml = renderToStaticMarkup(React.createElement(panel.DecisionSignalsTable, {
    data: {
      signals: [
        signal({ id: "s1", status: "active", action: "buy" }),
        signal({ id: "s2", status: "active", action: "avoid", code: "000001", name: "平安银行" }),
        signal({ id: "s3", status: "expired", action: "buy", code: "300750", name: "宁德时代" })
      ],
      stats: null, evaluation: null
    },
    busy: false, filter: "", onFilter() {}, onRefresh() {}, onUpdate() {},
    onAddToCockpit() {}
  }));
  assert.equal((tableHtml.match(/\+驾驶舱/g) || []).length, 1, "only active long/watch signal renders +驾驶舱 button");

  // Limit-buy watch signals display 等低吸 + R:R and 未到价 outcome, while guardrailed watch stays 观望
  const limitWatch = signal({ id: "w1", action: "watch", entryLow: 30.6, entryHigh: 31.4, stopLoss: 29.4, targetPrice: 40.89, guardrail: "" });
  const downgradedWatch = signal({ id: "w2", action: "watch", entryLow: 30.6, entryHigh: 31.4, guardrail: "风险复核否决" });
  assert.equal(model.displayActionLabel(limitWatch), "等低吸");
  assert.equal(model.displayActionTone(limitWatch), "limit");
  assert.equal(model.displayActionLabel(downgradedWatch), "观望");
  assert.equal(model.planRrText(limitWatch), "R:R 6.2:1");
  assert.deepEqual(model.outcomeText({ status: "unable", reason: "未回踩到低吸区" }), { text: "未到价", tone: "muted" });
});
