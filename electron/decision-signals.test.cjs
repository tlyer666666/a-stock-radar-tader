"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createDecisionSignals, normalizePlan, evaluateSignal, summarize, MIN_SAMPLE } = require("./decision-signals.cjs");

const cn = text => Date.parse(`${text}+08:00`);
function hub(start = cn("2026-11-20T10:00:00"), bars = {}) {
  let state = null;
  let clock = start;
  let seq = 0;
  const api = createDecisionSignals({
    store: { read: () => state, write: value => { state = structuredClone(value); } },
    loadBars: async ({ code }) => { if (!bars[code]) throw new Error("no bars"); return bars[code]; },
    now: () => clock, id: () => `sig_${++seq}`
  });
  return { api, set: value => { clock = value; }, state: () => state };
}
const plan = extra => normalizePlan({ action: "buy", horizon: "5d", entryLow: 10, entryHigh: 10.2, stopLoss: 9.6, targetPrice: 11.5, invalidation: "跌破 9.6", watch: ["放量站上 10.5"], reason: "回踩 20 日线企稳", ...extra }, { referencePrice: 10.1 });
const bar = (date, close, low = close, high = close) => ({ date, close, low, high });

test("plans are validated: a buy without a stop or with contradictory prices is recorded as watch, with the reason", () => {
  const ok = plan();
  assert.equal(ok.plan.action, "buy");
  assert.equal(ok.guardrail, "");
  const noStop = plan({ stopLoss: null, invalidation: "" });
  assert.equal(noStop.plan.action, "watch");
  assert.equal(noStop.rawAction, "buy");
  assert.match(noStop.guardrail, /没有给出止损价或失效条件/);
  assert.match(plan({ stopLoss: 10.4 }).guardrail, /止损价不低于入场价/);
  assert.match(plan({ targetPrice: 10 }).guardrail, /目标价不高于入场价/);
  assert.match(plan({ stopLoss: 5 }).guardrail, /超过 30%/);
  const swapped = plan({ entryLow: 10.3, entryHigh: 10 });
  assert.deepEqual([swapped.plan.entryLow, swapped.plan.entryHigh], [10, 10.3]);
  assert.equal(normalizePlan({ action: "moon" }), null);
  assert.equal(normalizePlan(null), null);
  assert.equal(normalizePlan({ action: "sell", stopLoss: "abc", entryLow: -1 }).plan.stopLoss, null, "bad numbers stay null");
  assert.equal(normalizePlan({ action: "hold", horizon: "forever" }).plan.horizon, "5d");
});

test("a signal is recorded once per day, an opposite view invalidates it, and old ones expire", () => {
  const { api, set } = hub();
  const first = api.record({ code: "600519", name: "贵州茅台", ...plan(), stance: "偏多", confidence: "中", referencePrice: 10.1, source: { conversationId: "c1", model: "m" } });
  assert.equal(first.created, true);
  assert.equal(first.signal.status, "active");
  assert.equal(first.signal.referencePrice, 10.1);
  const again = api.record({ code: "600519", name: "贵州茅台", ...plan({ targetPrice: 12 }), referencePrice: 10.3 });
  assert.equal(again.created, false);
  assert.equal(again.signal.targetPrice, 12);
  assert.equal(again.signal.referencePrice, 10.1, "the price at first advice is kept");
  assert.equal(api.list().length, 1);
  set(cn("2026-11-23T10:00:00"));
  const sell = api.record({ code: "600519", name: "贵州茅台", ...normalizePlan({ action: "sell", horizon: "3d", reason: "跌破支撑" }), referencePrice: 9.5 });
  assert.equal(sell.created, true);
  const [latest, old] = api.list();
  assert.equal(latest.action, "sell");
  assert.equal(old.status, "invalidated");
  assert.match(old.endedReason, /方向相反的新建议：卖出/);
  set(cn("2026-12-20T10:00:00"));
  assert.equal(api.list({ status: "active" }).length, 0);
  assert.equal(api.list()[0].status, "expired");
  assert.equal(api.record({ code: "bad", ...plan() }), null);
});

test("outcomes: bullish advice is right at +1%, wrong at -1% or when the stop breaks; bearish is mirrored; watch is not judged", () => {
  const signal = { createdAt: new Date(cn("2026-11-20T10:00:00")).toISOString(), action: "buy", stopLoss: 9.6, targetPrice: 11.5, referencePrice: 10, outcomes: {} };
  const bars = [bar("2026-11-19", 9.9), bar("2026-11-20", 10.05), bar("2026-11-23", 10.3, 10.0, 10.4), bar("2026-11-24", 10.1), bar("2026-11-25", 10.6, 10.2, 10.7)];
  const out = evaluateSignal(signal, bars);
  assert.equal(out[1].verdict, "hit");
  assert.equal(out[1].returnPct, 3);
  assert.equal(out[3].verdict, "hit");
  assert.equal(out[3].maxAdversePct, 0);
  assert.equal(out[5], undefined, "not enough forward bars yet → evaluated later");
  const broken = evaluateSignal(signal, [bar("2026-11-23", 10.4, 9.5, 10.5)]);
  assert.equal(broken[1].verdict, "miss");
  assert.equal(broken[1].stopHit, true);
  assert.equal(broken[1].maxAdversePct, 5);
  const flat = evaluateSignal(signal, [bar("2026-11-23", 10.05, 9.9, 10.1)]);
  assert.equal(flat[1].verdict, "neutral");
  const bearish = evaluateSignal({ ...signal, action: "sell", stopLoss: null, targetPrice: null }, [bar("2026-11-23", 9.6, 9.5, 10.2)]);
  assert.equal(bearish[1].verdict, "hit");
  assert.equal(bearish[1].maxAdversePct, 2);
  assert.equal(evaluateSignal({ ...signal, action: "watch" }, bars)[1].status, "unable");
  assert.equal(evaluateSignal({ ...signal, referencePrice: null }, [bar("2026-11-23", 10.3)])[1].status, "unable", "no price at advice time and no earlier bar");
  assert.deepEqual(evaluateSignal({ ...signal, outcomes: { 1: { status: "done" } } }, [bar("2026-11-23", 10.3)]), {}, "already judged days are not redone");
});

test("statistics hide hit rates until there are enough judged samples", () => {
  const done = verdict => ({ status: "done", verdict, returnPct: verdict === "hit" ? 2 : -2, maxAdversePct: 1 });
  const few = summarize([done("hit"), done("miss"), { status: "unable", reason: "x" }]);
  assert.equal(few.completed, 2);
  assert.equal(few.enough, false);
  assert.equal(few.hitRatePct, null);
  assert.equal(few.avgReturnPct, null);
  const many = summarize([...Array(MIN_SAMPLE - 3).fill(done("hit")), ...Array(3).fill(done("miss"))]);
  assert.equal(many.enough, true);
  assert.equal(many.hitRatePct, 70);
  assert.equal(many.maxAdversePct, 1);
});

test("pending evaluation reads bars once per stock, survives a failing stock, and feeds review, feedback and stats", async () => {
  const bars = { "600519": [bar("2026-11-20", 10), bar("2026-11-23", 10.5, 10.1, 10.6)] };
  const { api, set } = hub(cn("2026-11-20T10:00:00"), bars);
  const a = api.record({ code: "600519", name: "贵州茅台", ...plan(), referencePrice: 10 }).signal;
  api.record({ code: "000001", name: "平安银行", ...plan(), referencePrice: 12 });
  set(cn("2026-11-23T16:00:00"));
  const result = await api.evaluatePending();
  assert.deepEqual(result, { evaluated: 1, failed: 1 });
  assert.equal(api.list({ code: "600519" })[0].outcomes[1].verdict, "hit");
  assert.equal(api.update(a.id, { feedback: "useful" }).feedback, "useful");
  assert.equal(api.update(a.id, { status: "closed" }).status, "closed");
  assert.throws(() => api.update(a.id, { status: "active" }), /只能把建议关闭或标记为失效/);
  assert.throws(() => api.update("nope", { feedback: "useful" }), /已不存在/);
  const stats = api.stats();
  assert.equal(stats.total, 2);
  assert.equal(stats.byDays[1].completed, 1);
  assert.equal(stats.byDays[1].hitRatePct, null, "one sample is not a hit rate");
  assert.equal(stats.feedback.useful, 1);
  const review = api.review("600519");
  assert.equal(review.sampleSize, 1);
  assert.equal(review.adjustment, "observe");
  assert.match(review.note, /不足 10 条/);
  assert.equal(api.remove(a.id).removed, 1);
  assert.equal(api.list().length, 1);
});

test("a risk-review veto turns a buy into watch and records why; other verdicts and actions are untouched", () => {
  const { applyRiskReview } = require("./decision-signals.cjs");
  const vetoed = applyRiskReview(plan(), { verdict: "veto", reasons: ["大盘退潮", "高位放量滞涨"] });
  assert.equal(vetoed.plan.action, "watch");
  assert.equal(vetoed.rawAction, "buy");
  assert.equal(vetoed.guardrail, "风险复核否决：大盘退潮；高位放量滞涨");
  assert.equal(applyRiskReview(plan(), { verdict: "downgrade", reasons: ["x"] }).plan.action, "buy");
  assert.equal(applyRiskReview(plan(), null).plan.action, "buy");
  const sell = normalizePlan({ action: "sell", horizon: "3d" });
  assert.equal(applyRiskReview(sell, { verdict: "veto" }).plan.action, "sell");
  assert.equal(applyRiskReview(null, { verdict: "veto" }), null);
});

test("grading ignores today's unfinished bar, keeps changes made while bars were loading, and tolerates malformed stored records", async () => {
  let state = { version: 1, signals: [{ id: "old", code: "600000", action: "hold", createdAt: "2026-11-10T02:00:00.000Z", updatedAt: "", expiresAt: "2026-12-30T00:00:00.000Z", status: "active", horizon: "5d" }, { junk: true }] };
  let clock = cn("2026-11-20T10:00:00");
  let release;
  let seq = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const api = createDecisionSignals({
    store: { read: () => structuredClone(state), write: value => { state = structuredClone(value); } }, now: () => clock, id: () => `sig_new${++seq}`,
    loadBars: async ({ code }) => { if (code === "600519") await gate; return [bar("2026-11-19", 10), bar("2026-11-20", 10.8, 9.2, 10.9), bar("2026-11-23", 10.5, 10.1, 10.6)]; }
  });
  assert.equal(api.list().length, 1, "a record without code/action is dropped on read");
  assert.deepEqual(api.list()[0].watch, [], "missing array fields are filled in");
  const made = api.record({ code: "600519", name: "贵州茅台", ...plan(), referencePrice: 10 }).signal;
  clock = cn("2026-11-21T10:00:00");
  // 11-21 盘中：11-20 是已收盘的建议日，之后没有已收盘的 K 线 → 不评。
  const early = createDecisionSignals({ store: { read: () => structuredClone(state), write: value => { state = structuredClone(value); } }, now: () => cn("2026-11-20T14:00:00"),
    loadBars: async () => [bar("2026-11-19", 10), bar("2026-11-20", 9.0, 8.8, 10.2)] });
  await early.evaluatePending();
  assert.equal(api.list({ code: "600519" })[0].outcomes[1], undefined, "an intraday bar never produces a permanent verdict");
  clock = cn("2026-11-23T16:00:00");
  const running = api.evaluatePending();
  api.update(made.id, { feedback: "not_useful" });            // 读日线期间用户点了反馈
  api.record({ code: "000001", name: "平安银行", ...plan(), referencePrice: 12 }); // 读日线期间又来了一条新建议
  release();
  await running;
  const after = api.list();
  assert.equal(after.find(item => item.id === made.id).feedback, "not_useful", "feedback given during evaluation survives");
  assert.ok(after.some(item => item.code === "000001"), "a suggestion recorded during evaluation survives");
  assert.equal(after.find(item => item.id === made.id).outcomes[1].verdict, "hit");
  assert.equal(api.record({ code: "510300", name: "沪深300ETF", ...plan(), referencePrice: 4 }).signal.assetType, "etf", "ETF codes are stored as ETFs even when the caller says stock");
});

test("H7, M3 & L2: invalid createdAt/expiresAt do not throw, stopLoss>=entryLow and null-ref 30% distance caught, active signals capped at 600, rawAction cleared on overwrite, evaluatePending is single-flight", async () => {
  // H7: invalid createdAt is dropped by tidy(), invalid expiresAt is repaired, evaluateSignal handles invalid createdAt safely
  let state = {
    version: 1,
    signals: [
      { id: "bad_ts", code: "600519", action: "buy", createdAt: "not-a-date", status: "active", horizon: "5d" },
      { id: "bad_exp", code: "600036", action: "hold", createdAt: "2026-11-10T02:00:00.000Z", expiresAt: "invalid", status: "active", horizon: "5d" }
    ]
  };
  let seq = 0;
  let loadCount = 0;
  let releaseBars;
  const gate = new Promise(resolve => { releaseBars = resolve; });
  const api = createDecisionSignals({
    store: { read: () => structuredClone(state), write: value => { state = structuredClone(value); } },
    loadBars: async () => { loadCount += 1; await gate; return [bar("2026-11-10", 10), bar("2026-11-11", 10.5)]; },
    now: () => cn("2026-11-20T10:00:00"),
    id: () => `s_${++seq}`
  });
  assert.equal(api.list().length, 1, "record with invalid createdAt is dropped instead of throwing RangeError");
  assert.equal(api.list()[0].id, "bad_exp");
  assert.equal(api.list()[0].status, "expired", "repaired expiresAt allows normal expiration");
  assert.deepEqual(evaluateSignal({ createdAt: "broken", action: "buy", referencePrice: 10 }, [bar("2026-11-20", 10.5)]), {});

  // M3: guardrail catches entryLow <= stopLoss < entryHigh and 30% distance when referencePrice is null
  const midStop = normalizePlan({ action: "buy", entryLow: 10, entryHigh: 11, stopLoss: 10.5, targetPrice: 13 }, { referencePrice: 10.6 });
  assert.equal(midStop.plan.action, "watch");
  assert.match(midStop.guardrail, /止损价不低于入场价/);
  const noRefFarStop = normalizePlan({ action: "buy", entryLow: 10, entryHigh: 10.2, stopLoss: 6, targetPrice: 12 }, { referencePrice: null });
  assert.equal(noRefFarStop.plan.action, "watch");
  assert.match(noRefFarStop.guardrail, /超过 30%/);

  // L2: same-day overwrite with empty rawAction removes stale rawAction
  const downgraded = api.record({ code: "600519", name: "贵州茅台", ...plan({ stopLoss: null, invalidation: "" }), referencePrice: 10 });
  assert.equal(downgraded.signal.action, "watch");
  assert.equal(downgraded.signal.rawAction, "buy");
  const cleanWatch = api.record({ code: "600519", name: "贵州茅台", ...normalizePlan({ action: "watch", horizon: "5d", reason: "主动观望" }), referencePrice: 10 });
  assert.equal(cleanWatch.created, false);
  assert.equal(cleanWatch.signal.rawAction, undefined, "stale rawAction is cleared when overwritten cleanly");

  // M3: evaluatePending single-flight lock deduplicates concurrent runs
  api.record({ code: "000001", name: "平安银行", ...plan(), referencePrice: 10 });
  // 今天盘中给的建议还没有可评的交易日，会被跳过——把这两条拨到昨天，模拟隔夜后的补评
  for (const s of state.signals) if (s.code === "600519" || s.code === "000001") s.createdAt = "2026-11-19T02:00:00.000Z";
  const p1 = api.evaluatePending();
  const p2 = api.evaluatePending();
  releaseBars();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.deepEqual(r1, r2);
  assert.equal(loadCount, 3, "concurrent evaluatePending calls share a single run (3 unique codes loaded once each, not 6)");

  // M3: > 600 active signals are strictly capped at MAX_SIGNALS (600)
  const overflow = Array.from({ length: 615 }, (_, i) => ({
    id: `act_${i}`, code: String(600000 + (i % 500)), action: "hold", status: "active", horizon: "swing",
    createdAt: new Date(cn("2026-11-19T10:00:00") + i * 1000).toISOString(),
    expiresAt: new Date(cn("2026-12-30T10:00:00")).toISOString()
  }));
  state = { version: 1, signals: overflow };
  api.record({ code: "600999", name: "测试", ...plan(), referencePrice: 10 });
  assert.equal(state.signals.length, 600, "active signals are strictly capped at MAX_SIGNALS");
});

test("H1, M1 & L4: pre-open signal without referencePrice uses prior close, evaluates same day after 15:05, and rejects malformed stopLoss/targetPrice", async () => {
  // H1: pre-open signal without referencePrice must anchor on previous trading day's close, NOT day-1 close
  const preOpenSignal = {
    createdAt: new Date(cn("2026-11-20T09:00:00")).toISOString(),
    action: "buy",
    stopLoss: null,
    targetPrice: null,
    referencePrice: null,
    outcomes: {}
  };
  const bars = [
    bar("2026-11-19", 10.0),
    bar("2026-11-20", 9.0, 8.9, 10.0),
    bar("2026-11-23", 9.1, 8.95, 9.2),
    bar("2026-11-24", 9.2, 9.0, 9.3)
  ];
  const evalOut = evaluateSignal(preOpenSignal, bars);
  assert.equal(evalOut[1].startPrice, 10, "base price must come from 2026-11-19 close (< created), not 2026-11-20 close");
  assert.equal(evalOut[1].endDate, "2026-11-20");
  assert.equal(evalOut[1].returnPct, -10);
  assert.equal(evalOut[1].verdict, "miss", "a -10% drop on day 1 must be a miss, not 0% neutral");
  assert.equal(evalOut[3].returnPct, -8);
  assert.equal(evalOut[3].verdict, "miss", "day-3 rebound from 9.0 to 9.2 is still -8% below pre-open close 10.0");

  // If no bar exists strictly before created date and referencePrice is null, signal is unable (not anchored on day-1 close)
  const noPrior = evaluateSignal(preOpenSignal, [bar("2026-11-20", 9.0)]);
  assert.equal(noPrior[1].status, "unable");

  // L4: corrupted targetPrice / stopLoss ("", 0, undefined, "bad") must not falsely trigger targetHit / stopHit
  for (const badTarget of ["", 0, -5, undefined, "NaN"]) {
    const out = evaluateSignal(
      { createdAt: new Date(cn("2026-11-20T10:00:00")).toISOString(), action: "buy", referencePrice: 10, stopLoss: "", targetPrice: badTarget, outcomes: {} },
      [bar("2026-11-20", 10), bar("2026-11-23", 10.3, 9.9, 10.5)]
    );
    assert.equal(out[1].targetHit, false, `bad targetPrice=${String(badTarget)} must not trigger targetHit`);
    assert.equal(out[1].stopHit, false, "empty stopLoss must not trigger stopHit");
    assert.equal(out[1].verdict, "hit");
  }

  // M1: evaluatePending evaluates same-day pre-open signals after 15:05, skips before 15:05, and skips same-day intraday signals
  let loadCalls = 0;
  let state = null;
  let clock = cn("2026-11-20T09:10:00");
  let seq = 0;
  const api = createDecisionSignals({
    store: { read: () => state, write: value => { state = structuredClone(value); } },
    loadBars: async ({ code }) => {
      loadCalls += 1;
      if (code === "600519") return [bar("2026-11-19", 10), bar("2026-11-20", 10.5, 9.9, 10.6)];
      return [bar("2026-11-19", 10), bar("2026-11-20", 10.5, 9.9, 10.6)];
    },
    now: () => clock,
    id: () => `m1_${++seq}`
  });
  const pre = api.record({ code: "600519", name: "贵州茅台", ...plan(), referencePrice: null }).signal;
  clock = cn("2026-11-20T10:00:00");
  const intra = api.record({ code: "000001", name: "平安银行", ...plan(), referencePrice: 10 }).signal;

  // Before 15:05: neither signal should trigger bar loads
  clock = cn("2026-11-20T14:50:00");
  assert.deepEqual(await api.evaluatePending(), { evaluated: 0, failed: 0 });
  assert.equal(loadCalls, 0, "before 15:05 today's pre-open signal should not fetch bars yet");

  // After 15:05: pre-open signal evaluates 1d using prior close; intraday signal is still skipped
  clock = cn("2026-11-20T15:06:00");
  assert.deepEqual(await api.evaluatePending(), { evaluated: 1, failed: 0 });
  assert.equal(loadCalls, 1, "only the pre-open signal's code should be fetched");
  const after = api.list();
  const preAfter = after.find(item => item.id === pre.id);
  const intraAfter = after.find(item => item.id === intra.id);
  assert.equal(preAfter.outcomes[1].verdict, "hit");
  assert.equal(preAfter.outcomes[1].startPrice, 10);
  assert.equal(preAfter.outcomes[1].returnPct, 5);
  assert.equal(intraAfter.outcomes[1], undefined, "intraday signal waits until next trading day");
});

test("M5: aborting Caller A on a shared evaluatePending flight leaves Caller B completing normally; aborting all callers aborts the producer", async () => {
  let state = null;
  let clock = cn("2026-11-19T10:00:00");
  let seq = 0;
  let releaseBars;
  const barsGate = new Promise(resolve => { releaseBars = resolve; });
  const producerSignals = [];
  const api = createDecisionSignals({
    store: { read: () => state, write: value => { state = structuredClone(value); } },
    loadBars: async ({ code }, { signal } = {}) => {
      producerSignals.push(signal);
      await new Promise((resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason || Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
        barsGate.then(resolve, reject);
      });
      return [bar("2026-11-19", 10), bar("2026-11-20", code === "600519" ? 10.6 : 10.4, 9.9, 10.7)];
    },
    now: () => clock,
    id: () => `m5_${++seq}`
  });
  api.record({ code: "600519", name: "贵州茅台", ...plan(), referencePrice: 10 });
  api.record({ code: "000001", name: "平安银行", ...plan(), referencePrice: 10 });
  clock = cn("2026-11-20T15:30:00");

  const acA = new AbortController();
  const acB = new AbortController();
  const pA = api.evaluatePending({ signal: acA.signal });
  const pB = api.evaluatePending({ signal: acB.signal });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(producerSignals.length, 2, "both codes share one producer flight");

  acA.abort(Object.assign(new Error("caller A aborted"), { name: "AbortError" }));
  await assert.rejects(pA, /caller A aborted/);
  assert.ok(producerSignals.every(sig => !sig.aborted), "producer must not abort while Caller B is active");

  releaseBars();
  const resB = await pB;
  assert.deepEqual(resB, { evaluated: 2, failed: 0 }, "Caller B completes with full results (no truncation)");

  // Second scenario: all subscribers abort -> producer aborts and Caller 2 rejects promptly
  const signals2 = [];
  let state2 = null;
  clock = cn("2026-11-19T10:00:00");
  const api2 = createDecisionSignals({
    store: { read: () => state2, write: value => { state2 = structuredClone(value); } },
    loadBars: (_target, { signal } = {}) => {
      signals2.push(signal);
      return new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason || Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
      });
    },
    now: () => clock,
    id: () => `m5b_${++seq}`
  });
  api2.record({ code: "600519", name: "贵州茅台", ...plan(), referencePrice: 10 });
  clock = cn("2026-11-20T15:30:00");

  const c1 = new AbortController();
  const c2 = new AbortController();
  const r1 = api2.evaluatePending({ signal: c1.signal });
  const r2 = api2.evaluatePending({ signal: c2.signal });
  await new Promise(resolve => setTimeout(resolve, 10));
  c1.abort(Object.assign(new Error("c1 abort"), { name: "AbortError" }));
  await assert.rejects(r1, /c1 abort/);
  assert.ok(signals2.every(sig => !sig.aborted), "producer still alive while c2 is subscribed");
  c2.abort(Object.assign(new Error("c2 abort"), { name: "AbortError" }));
  await assert.rejects(r2, /c2 abort/);
  assert.ok(signals2.every(sig => sig.aborted), "producer aborts once all subscribers abort");
});

test("H4: when Caller 1 aborts a slow-settling evaluatePending upstream and Caller 2 arrives before Caller 1 settles, Caller 2 starts a fresh flight and succeeds", async () => {
  let state = null;
  let clock = cn("2026-11-19T10:00:00");
  let seq = 0;
  let loadCalls = 0;
  let settleSlow = null;
  const api = createDecisionSignals({
    store: { read: () => state, write: value => { state = structuredClone(value); } },
    loadBars: async ({ code }, { signal } = {}) => {
      loadCalls += 1;
      if (loadCalls === 1) {
        // Slow-settling upstream: ignores abort synchronously until explicitly released later
        return new Promise((_resolve, reject) => {
          settleSlow = () => reject(signal?.reason || Object.assign(new Error("slow abort"), { name: "AbortError" }));
        });
      }
      assert.equal(signal?.aborted, false, "Caller 2's fresh flight must have a live signal");
      return [bar("2026-11-19", 10), bar("2026-11-20", code === "600519" ? 10.6 : 10.4, 9.9, 10.7)];
    },
    now: () => clock,
    id: () => `h4_${++seq}`
  });
  api.record({ code: "600519", name: "贵州茅台", ...plan(), referencePrice: 10 });
  clock = cn("2026-11-20T15:30:00");

  const ac1 = new AbortController();
  const p1 = api.evaluatePending({ signal: ac1.signal });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(loadCalls, 1);
  ac1.abort(Object.assign(new Error("caller 1 aborted"), { name: "AbortError" }));
  await assert.rejects(p1, /caller 1 aborted/);

  // Caller 2 arrives BEFORE Caller 1's slow-settling loadBars settles
  const res2 = await api.evaluatePending();
  assert.equal(loadCalls, 2, "Caller 2 must start a fresh flight instead of piggybacking onto aborted flight");
  assert.deepEqual(res2, { evaluated: 1, failed: 0 });
  assert.equal(api.list({ code: "600519" })[0].outcomes[1].verdict, "hit");

  settleSlow?.();
  await new Promise(resolve => setImmediate(resolve));
});

test("limit-buy watch signals preserve roundtable meta and verify trigger vs untriggered vs stopHit honestly", () => {
  const { api } = hub(cn("2026-12-03T12:20:00"));
  const watchPlan = normalizePlan({
    action: "watch",
    horizon: "5d",
    entryLow: 30.6,
    entryHigh: 31.4,
    stopLoss: 29.4,
    targetPrice: 40.89,
    invalidation: "收盘跌破29.57",
    reason: "等回踩AVWAP20低吸"
  });
  const saved = api.record({
    code: "000636",
    name: "风华高科",
    ...watchPlan,
    stance: "偏多",
    confidence: "中",
    referencePrice: 35.1,
    meta: { analysisMode: "roundtable", rrRatio: 6.18, regime: "防守" }
  });
  assert.equal(saved.signal.meta.analysisMode, "roundtable", "roundtable analysisMode must be preserved");
  assert.equal(saved.signal.meta.rrRatio, 6.18);

  // Case 1: Price stays above 31.4 -> untriggered ("未回踩到低吸区")
  const notTriggered = evaluateSignal(saved.signal, [
    bar("2026-12-03", 35.1, 34.5, 35.4),
    bar("2026-12-04", 36.2, 34.8, 36.5)
  ]);
  assert.equal(notTriggered[1].status, "unable");
  assert.equal(notTriggered[1].reason, "未回踩到低吸区");

  // Case 2: Day 2 dips to 31.0 (triggered at 31.4) and closes Day 3 at 34.0 -> hit!
  const triggeredHit = evaluateSignal(saved.signal, [
    bar("2026-12-03", 35.1, 34.5, 35.4),
    bar("2026-12-04", 34.9, 34.2, 35.2),
    bar("2026-12-07", 32.2, 31.0, 32.8),
    bar("2026-12-08", 34.0, 32.0, 34.5)
  ]);
  assert.equal(triggeredHit[3].status, "done");
  assert.equal(triggeredHit[3].triggered, true);
  assert.equal(triggeredHit[3].startPrice, 31.4);
  assert.equal(triggeredHit[3].verdict, "hit");
  assert.ok(triggeredHit[3].returnPct > 8);

  // Case 3: Triggered at 31.4 then slices through stopLoss 29.4 -> miss with stopHit
  const triggeredStop = evaluateSignal(saved.signal, [
    bar("2026-12-03", 35.1, 34.5, 35.4),
    bar("2026-12-04", 29.1, 29.0, 32.0)
  ]);
  assert.equal(triggeredStop[1].status, "done");
  assert.equal(triggeredStop[1].stopHit, true);
  assert.equal(triggeredStop[1].verdict, "miss");
});
