"use strict";

const assert = require("node:assert/strict");
const { after, test } = require("node:test");
const { registerTypeScript } = require("../../../qa/register-typescript.cjs");

const restoreTypeScript = registerTypeScript();
const L = require("./holdingsLedger.ts");
const S = require("./tradeSetups.ts");
after(restoreTypeScript);

const NOW = new Date("2026-12-16T03:00:00.000Z");
const memory = () => { const map = new Map(); return { getItem: key => map.get(key) ?? null, setItem: (key, value) => { map.set(key, String(value)); } }; };
let seq = 0;
const rec = (side, minute, extra = {}) => ({
  id: `r${seq += 1}`,
  tradedAt: new Date(Date.UTC(2026, 11, 1, 1, minute)).toISOString(),
  code: "600519",
  name: "x",
  side,
  shares: 100,
  price: 10,
  realizedPnl: side === "sell" ? 0 : null,
  ...extra
});

test("the preset tags are the agreed seven", () => {
  assert.deepEqual([...S.TRADE_SETUP_PRESETS], ["打板", "低吸", "半路", "趋势", "做T", "止损", "其他"]);
});

test("appendHoldingTradeRecord persists a trimmed setup (≤20 chars) and omits an empty one", t => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const storage = memory();
  L.appendHoldingTradeRecord({ id: "a", code: "600519", name: "x", side: "buy", shares: 100, price: 10, realizedPnl: null, setup: "  低吸  " }, storage);
  L.appendHoldingTradeRecord({ id: "b", code: "600519", name: "x", side: "buy", shares: 100, price: 10, realizedPnl: null, setup: "   " }, storage);
  L.appendHoldingTradeRecord({ id: "c", code: "600519", name: "x", side: "buy", shares: 100, price: 10, realizedPnl: null, setup: "一二三四五六七八九十一二三四五六七八九十超长" }, storage);
  const byId = Object.fromEntries(L.loadHoldingTrades(storage).map(r => [r.id, r]));
  assert.equal(byId.a.setup, "低吸");
  assert.equal(byId.a.tradedAt, NOW.toISOString());
  assert.equal("setup" in byId.b, false);
  assert.equal(byId.c.setup.length, 20);
  assert.equal(S.hasAnyTradeSetup([byId.b]), false);
  assert.equal(S.hasAnyTradeSetup(Object.values(byId)), true);
});

test("an untagged sell inherits the most recent tagged buy of the same code at or before it", () => {
  const records = [
    rec("buy", 0, { setup: "低吸" }),
    rec("sell", 1, { realizedPnl: 300 }),
    rec("buy", 2, { setup: "打板" }),
    rec("buy", 3),
    rec("sell", 4, { realizedPnl: -100 }),
    rec("sell", 5, { realizedPnl: 50, setup: "做T" }),
    rec("sell", 6, { code: "000001", realizedPnl: -40 }),
    // 卖出之后才出现的买入不能被继承
    rec("buy", 7, { code: "000001", setup: "趋势" }),
    // 同一时刻的买入视为「之前」
    rec("buy", 8, { code: "300750", setup: "半路" }),
    rec("sell", 8, { code: "300750", realizedPnl: 20 })
  ].reverse(); // 存储顺序为新→旧
  const rows = Object.fromEntries(S.summarizeTradeSetups(records).map(r => [r.setup, r]));
  assert.equal(rows["低吸"].sells, 1);
  assert.equal(rows["低吸"].realized, 300);
  assert.equal(rows["打板"].realized, -100);
  assert.equal(rows["做T"].realized, 50);
  assert.equal(rows["半路"].realized, 20);
  assert.equal(rows[S.UNTAGGED_SETUP].realized, -40);
  assert.equal(rows["趋势"], undefined);
});

test("win rate, averages and payoff use realized + diluted PnL of settled sells only, sorted by realized", () => {
  const records = [
    rec("sell", 1, { setup: "打板", realizedPnl: 600 }),
    rec("sell", 2, { setup: "打板", realizedPnl: 0, dilutedPnl: 300 }),
    rec("sell", 3, { setup: "打板", realizedPnl: -300 }),
    rec("sell", 4, { setup: "打板", realizedPnl: 0 }),
    rec("sell", 5, { setup: "打板", realizedPnl: null }), // 未结算，不计
    rec("sell", 6, { setup: "止损", realizedPnl: -200 }),
    rec("sell", 7, { setup: "止损", realizedPnl: -100 }),
    rec("sell", 8, { setup: "趋势", realizedPnl: 900 })
  ];
  const rows = S.summarizeTradeSetups(records);
  assert.deepEqual(rows.map(r => r.setup), ["趋势", "打板", "止损"]);
  const board = rows[1];
  assert.equal(board.sells, 4);
  assert.equal(board.wins, 2);
  assert.equal(board.winRate, 50);
  assert.equal(board.realized, 600);
  assert.equal(board.avgPerTrade, 150);
  assert.equal(board.avgWin, 450);
  assert.equal(board.avgLoss, -300);
  assert.equal(board.payoff, 1.5);
  const stop = rows[2];
  assert.equal(stop.winRate, 0);
  assert.equal(stop.avgWin, null);
  assert.equal(stop.avgLoss, -150);
  assert.equal(stop.payoff, null);
  assert.equal(rows[0].payoff, null);
  assert.deepEqual(S.summarizeTradeSetups([]), []);
});
