"use strict";

const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const { registerTypeScript } = require("../../qa/register-typescript.cjs");
const { createHarness } = require("../../qa/main-ipc-test-harness.cjs");

let G;
let settings;
let runtime;
let main;
let restoreTypeScript;

before(() => {
  restoreTypeScript = registerTypeScript();
  G = require("./dailyLossGuard.ts");
  settings = require("./settings.ts");
  runtime = require("../features/collections/dailyLossGuardRuntime.ts");
  main = createHarness();
});

after(() => { main?.cleanup(); restoreTypeScript?.(); });

const NOW = new Date("2026-12-16T03:00:00.000Z"); // 北京时间 2026-12-16 11:00

test("guard is off when the limit is 0/invalid or no priced data exists", () => {
  assert.equal(G.computeDailyLossGuard({ limitYuan: 0, unrealizedDayPnl: -9999, realizedTodayPnl: 0 }), null);
  assert.equal(G.computeDailyLossGuard({ limitYuan: -5, unrealizedDayPnl: -9999, realizedTodayPnl: 0 }), null);
  assert.equal(G.computeDailyLossGuard({ limitYuan: undefined, unrealizedDayPnl: -9999, realizedTodayPnl: 0 }), null);
  assert.equal(G.computeDailyLossGuard({ limitYuan: 5000, unrealizedDayPnl: null, realizedTodayPnl: 0 }), null);
  assert.equal(G.computeDailyLossGuard({ limitYuan: 5000, unrealizedDayPnl: Number.NaN, realizedTodayPnl: undefined }), null);
});

test("guard levels: ok below 70%, warn from 70%, breached from 100% of the loss limit", () => {
  const ok = G.computeDailyLossGuard({ limitYuan: 5000, unrealizedDayPnl: -1000, realizedTodayPnl: -500 });
  assert.equal(ok.level, "ok");
  assert.equal(ok.totalPnl, -1500);
  assert.equal(ok.usedRatio, 0.3);
  const profit = G.computeDailyLossGuard({ limitYuan: 5000, unrealizedDayPnl: 800, realizedTodayPnl: 0 });
  assert.equal(profit.level, "ok");
  assert.equal(profit.usedRatio, 0);
  const warn = G.computeDailyLossGuard({ limitYuan: 5000, unrealizedDayPnl: -2000, realizedTodayPnl: -1500 });
  assert.equal(warn.level, "warn");
  assert.equal(warn.usedRatio, 0.7);
  const breached = G.computeDailyLossGuard({ limitYuan: 5000, unrealizedDayPnl: null, realizedTodayPnl: -5000 });
  assert.equal(breached.level, "breached");
  assert.equal(breached.usedRatio, 1);
  assert.match(breached.message, /触及单日最大亏损上限/);
  const deep = G.computeDailyLossGuard({ limitYuan: 1000, unrealizedDayPnl: -3000, realizedTodayPnl: 0 });
  assert.equal(deep.usedRatio, 3);
});

test("realized PnL for a day follows the Beijing calendar across midnight and includes diluted PnL", () => {
  const records = [
    // 2026-12-15T15:59:59Z = 北京 12-15 23:59:59（前一日）
    { tradedAt: "2026-12-15T15:59:59.000Z", realizedPnl: -700, side: "sell" },
    // 2026-12-15T16:00:00Z = 北京 12-16 00:00:00（当日）
    { tradedAt: "2026-12-15T16:00:00.000Z", realizedPnl: -300, side: "sell" },
    { tradedAt: "2026-12-16T02:00:00.000Z", realizedPnl: 0, dilutedPnl: -200.5, side: "sell" },
    { tradedAt: "2026-12-16T02:30:00.000Z", realizedPnl: null, side: "buy" },
    // 2026-12-16T16:00:00Z = 北京 12-17 00:00（次日）
    { tradedAt: "2026-12-16T16:00:00.000Z", realizedPnl: -900, side: "sell" },
    { tradedAt: "not-a-date", realizedPnl: -1, side: "sell" }
  ];
  assert.equal(G.realizedPnlForDay(records, "2026-12-16"), -500.5);
  assert.equal(G.realizedPnlForDay(records, "20261216"), -500.5);
  assert.equal(G.realizedPnlForDay(records, "2026-12-15"), -700);
  assert.equal(G.realizedPnlForDay(records, ""), 0);
});

test("only buys are asked to confirm once breached; sells are never blocked", t => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const breached = G.computeDailyLossGuard({ limitYuan: 5000, unrealizedDayPnl: -6000, realizedTodayPnl: 0 });
  assert.equal(G.dailyLossBuyWarning("sell", breached), null);
  assert.equal(G.dailyLossBuyWarning("buy", G.computeDailyLossGuard({ limitYuan: 5000, unrealizedDayPnl: -100, realizedTodayPnl: 0 })), null);
  assert.equal(G.dailyLossBuyWarning("buy", breached), "今日已触及单日最大亏损上限（5,000元），确定还要继续买入吗？");

  const asked = [];
  const deny = message => { asked.push(message); return false; };
  const todaySell = [{ id: "a", tradedAt: "2026-12-16T02:00:00.000Z", code: "600519", name: "x", side: "sell", shares: 100, price: 10, realizedPnl: -5200 }];
  assert.equal(runtime.confirmBuyDespiteDailyLoss({ side: "sell", limitYuan: 5000, records: todaySell, unrealizedDayPnl: null, now: NOW, confirm: deny }), true);
  assert.equal(runtime.confirmBuyDespiteDailyLoss({ side: "buy", limitYuan: 0, records: todaySell, unrealizedDayPnl: null, now: NOW, confirm: deny }), true);
  assert.equal(asked.length, 0);
  assert.equal(runtime.confirmBuyDespiteDailyLoss({ side: "buy", limitYuan: 5000, records: todaySell, unrealizedDayPnl: null, now: NOW, confirm: deny }), false);
  assert.equal(runtime.confirmBuyDespiteDailyLoss({ side: "buy", limitYuan: 5000, records: todaySell, unrealizedDayPnl: null, now: NOW, confirm: () => true }), true);
  assert.equal(asked.length, 1);

  // 没有持仓行情的入口沿用当日记住的浮动盈亏；跨日后失效。
  runtime.rememberUnrealizedDayPnl(-6000, NOW);
  assert.equal(runtime.recallUnrealizedDayPnl(NOW), -6000);
  assert.equal(runtime.confirmBuyDespiteDailyLoss({ side: "buy", limitYuan: 5000, records: [], now: NOW, confirm: deny }), false);
  assert.equal(runtime.recallUnrealizedDayPnl(new Date("2026-12-16T16:00:00.000Z")), null);
});

test("realDailyLossLimitYuan normalizes identically in renderer and main, including junk values", () => {
  assert.equal(settings.initialSettings.realDailyLossLimitYuan, 0);
  const cases = [
    [undefined, 0], [null, 0], ["bad", 0], ["", 0], ["3000", 3000], [2999.6, 3000], [-50, 0],
    [1e12, 10_000_000], [-1e12, 0], [Infinity, 0], [-Infinity, 0], [Number.NaN, 0], [[], 0], [{}, 0], [true, 1]
  ];
  for (const [value, expected] of cases) {
    const input = { ...settings.initialSettings, realDailyLossLimitYuan: value };
    const renderer = settings.normalizeSettings(input);
    const mainSide = structuredClone(main.normalizeSettings(input));
    assert.equal(renderer.realDailyLossLimitYuan, expected, `renderer ${String(value)}`);
    assert.equal(mainSide.realDailyLossLimitYuan, expected, `main ${String(value)}`);
  }
  assert.equal(structuredClone(main.normalizeSettings({})).realDailyLossLimitYuan, 0);
});
