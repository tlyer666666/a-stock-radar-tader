"use strict";

const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const { registerTypeScript } = require("../qa/register-typescript.cjs");

let mergeObservationPool;
let refreshObservationDays;
let sameWatchlist;
let restoreTypeScript;
before(() => { restoreTypeScript = registerTypeScript(); ({ mergeObservationPool, refreshObservationDays, sameWatchlist } = require("./observationPool.ts")); });
after(() => restoreTypeScript?.());

test("用户自选的 ST/退市股保留，自动加入的涨停观察排除 ST/退", () => {
  const current = [
    { code: "600001", name: "*ST某某", favorite: true, autoAdded: false, createdAt: "2026-11-01" },
    { code: "600002", name: "某某退", favorite: false, autoAdded: false, createdAt: "2026-11-01" },
    { code: "600003", name: "旧自动", favorite: false, autoAdded: true, createdAt: "2026-11-01" }
  ];
  const recent = [
    { code: "600004", name: "ST新涨停", tradingDaysSince: 2, limitDate: "2026-11-05" },
    { code: "600005", name: "正常涨停", tradingDaysSince: 1, limitDate: "2026-11-06" }
  ];
  const codes = mergeObservationPool(current, recent).map(item => item.code).sort();
  assert.deepEqual(codes, ["600001", "600002", "600005"]);
});

test("自动合并只保留需要落盘的字段", () => {
  const recent = [{
    code: "600005", name: "正常涨停", secid: "1.600005", thscode: "600005.SH", marketName: "上海",
    assetType: "stock", limitDate: "2026-11-06", tradingDaysSince: 1, consecutiveBoards: 2,
    raw: { fat: true }, limitStats: { seals: 3 }, firstSealTime: "093000", extra: "drop-me"
  }];
  const [item] = mergeObservationPool([], recent);
  assert.deepEqual(Object.keys(item).sort(), [
    "assetType", "autoAdded", "code", "consecutiveBoards", "createdAt", "limitDate",
    "marketName", "name", "note", "observationNode", "secid", "thscode", "tradingDaysSince"
  ].sort());
  assert.equal(item.autoAdded, true);
  assert.equal(item.observationNode, "T+1");
});

test("同一批涨停数据重复合并内容不变，交易日变化才算不同", () => {
  const recent = [
    { code: "600005", name: "正常涨停", limitDate: "2026-11-06", tradingDaysSince: 1 },
    { code: "600006", name: "第二只", limitDate: "2026-11-05", tradingDaysSince: 2 }
  ];
  const first = mergeObservationPool([], recent);
  const again = mergeObservationPool(first, recent);
  assert.equal(sameWatchlist(again, first), true);
  const moved = mergeObservationPool(
    first,
    recent.map(item => item.code === "600005" ? { ...item, tradingDaysSince: 2 } : item)
  );
  assert.equal(sameWatchlist(moved, first), false);
});

test("refreshObservationDays advances T+N across trading days, skips weekends, and retires >T+10 non-favorites", () => {
  const fridayPool = mergeObservationPool([], [
    { code: "600005", name: "周五首板", limitDate: "2026-12-04", tradingDaysSince: 1 }, // Friday
    { code: "600006", name: "过期非自选", limitDate: "2026-11-18", tradingDaysSince: 10 },
    { code: "600007", name: "过期兼自选", limitDate: "2026-11-18", tradingDaysSince: 10 }
  ]);
  fridayPool[2].favorite = true;

  // Monday 2026-12-07: 2026-12-04 -> T+1; Tuesday 2026-12-08 -> T+2 (weekend Sat/Sun skipped!)
  const monday = refreshObservationDays(fridayPool, "2026-12-07");
  assert.equal(monday.items.find(i => i.code === "600005")?.observationNode, "T+1");
  assert.equal(monday.items.find(i => i.code === "600006"), undefined, ">T+10 pure observation item retired");
  const keptFav = monday.items.find(i => i.code === "600007");
  assert.equal(keptFav?.favorite, true, ">T+10 favorite item preserved as favorite");
  assert.equal(keptFav?.autoAdded, false);

  const tuesday = refreshObservationDays(monday.items, "2026-12-08");
  assert.equal(tuesday.changed, true);
  assert.equal(tuesday.items.find(i => i.code === "600005")?.observationNode, "T+2");
});
