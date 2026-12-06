"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createDailyPlanJournal, settlePick } = require("./daily-plan-journal.cjs");

const bar = (date, open, high, low, close) => ({ date, open, high, low, close });
const rows = [
  bar("2026-11-24", 6.0, 6.64, 5.9, 6.64),   // signal day (limit-up close)
  bar("2026-11-25", 6.70, 6.90, 6.60, 6.80), // entry at open 6.70
  bar("2026-11-26", 6.80, 7.00, 6.70, 6.95),
  bar("2026-11-27", 6.95, 7.10, 6.90, 7.05),
  bar("2026-11-28", 7.05, 7.20, 7.00, 7.10),
  bar("2026-12-01", 7.10, 7.30, 7.05, 7.25)  // day 5 close → exit
];
const pick = { code: "603880", name: "测试", close: 6.64, maxBuyPrice: 6.84, stopPrice: 5.70 };

test("time exit: buy next open, sell at the 5th trading-day close, minus 0.25% cost", () => {
  const r = settlePick(pick, rows, "2026-11-24", 5);
  assert.equal(r.status, "closed");
  assert.equal(r.how, "time");
  assert.equal(r.entryPrice, 6.70);
  assert.equal(r.exitDate, "2026-12-01");
  assert.equal(r.returnPercent, Math.round(((7.25 / 6.70 - 1) * 100 - 0.25) * 100) / 100);
});

test("stop exit sells at the next open after a close below the stop; gap above the cap and one-price limit-up are not bought", () => {
  const stopRows = rows.map(r => ({ ...r }));
  stopRows[2] = bar("2026-11-26", 6.6, 6.6, 5.5, 5.6); // close below 5.70
  stopRows[3] = bar("2026-11-27", 5.4, 5.6, 5.3, 5.5);
  const r = settlePick(pick, stopRows, "2026-11-24", 5);
  assert.equal(r.how, "stop");
  assert.equal(r.exitPrice, 5.4);
  const gap = rows.map(x => ({ ...x })); gap[1] = bar("2026-11-25", 6.90, 7.0, 6.85, 6.95);
  assert.equal(settlePick(pick, gap, "2026-11-24", 5).status, "skipped");
  const onePrice = rows.map(x => ({ ...x })); onePrice[1] = bar("2026-11-25", 7.30, 7.30, 7.30, 7.30);
  assert.match(settlePick({ ...pick, maxBuyPrice: 99 }, onePrice, "2026-11-24", 5).reason, /一字涨停/);
});

test("still-open trades are holding; journal records, settles, keeps one entry per day and summarizes", async () => {
  assert.equal(settlePick(pick, rows.slice(0, 3), "2026-11-24", 5).status, "holding");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plan-journal-"));
  const file = path.join(dir, "daily-plan-journal.json");
  let available = rows.slice(0, 3);
  const journal = createDailyPlanJournal({ file: () => file, readRows: async () => ({ rows: available }) });
  const plan = { asOfDate: "2026-11-24", canTrade: true, reason: "x", rule: { holdDays: 5 }, picks: [pick] };
  let out = await journal.record(plan);
  assert.equal(out.summary.holding, 1);
  available = rows;
  out = await journal.record({ asOfDate: "2026-12-01", canTrade: false, reason: "大盘下跌", rule: { holdDays: 5 }, picks: [] });
  assert.equal(out.summary.closed, 1);
  assert.equal(out.summary.planDays, 2);
  assert.equal(out.summary.tradeDays, 1);
  assert.equal(out.summary.waitDays, 1);
  assert.equal(out.summary.winRate, 100);
  await journal.record(plan); // same day again must not reset a settled trade
  const listed = await journal.list();
  assert.equal(listed.plans.filter(p => p.asOfDate === "2026-11-24").length, 1);
  assert.equal(listed.plans.find(p => p.asOfDate === "2026-11-24").picks[0].result.status, "closed");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("invalid bar prices never produce NaN/Infinity and summarize compounds totalReturn by position weight", () => {
  const { summarize } = require("./daily-plan-journal.cjs");
  const badOpen = rows.map(r => ({ ...r }));
  badOpen[1] = bar("2026-11-25", 0, 0, 0, 0);
  const res = settlePick(pick, badOpen, "2026-11-24", 5);
  assert.equal(res.status, "pending");

  const summary = summarize([
    { asOfDate: "2026-11-26", canTrade: true, picks: [{ code: "600002", positionPercent: 20, result: { status: "closed", returnPercent: 10 } }] },
    { asOfDate: "2026-11-20", canTrade: true, picks: [{ code: "600001", positionPercent: 20, result: { status: "closed", returnPercent: 10 } }] }
  ]);
  assert.equal(summary.since, "2026-11-20", "since picks the oldest plan date regardless of input order");
  assert.equal(summary.averageReturn, 10);
  // Two 10% trades at 20% weight each: 1.02 * 1.02 - 1 = 4.04%
  assert.equal(summary.totalReturn, 4.04);
});

test("limit-down rollover onto an incomplete zero-close bar stays holding instead of settling at -100.25%, and historical ST uses 5% limit rate", () => {
  const rolloverRows = [
    bar("2026-11-24", 10.0, 10.0, 10.0, 10.0),
    bar("2026-11-25", 10.0, 10.2, 9.9, 10.0),
    bar("2026-11-26", 10.0, 10.1, 9.9, 10.0),
    bar("2026-11-27", 10.0, 10.1, 9.9, 10.0),
    bar("2026-11-28", 10.0, 10.1, 9.9, 10.0),
    bar("2026-12-01", 9.0, 9.0, 9.0, 9.0), // day 5 closing limit-down (-10%) -> rolls forward to index 6
    bar("2026-12-02", 0, 0, 0, 0)          // incomplete placeholder bar
  ];
  const res = settlePick({ code: "600001", name: "测试", close: 10.0, maxBuyPrice: 10.3, stopPrice: 0 }, rolloverRows, "2026-11-24", 5);
  assert.equal(res.status, "holding");
  assert.equal(res.lastClose, 9.0);

  // Pre-2026-07-06 main-board *ST one-price +5% limit-up must be skipped as unbuyable
  const stRows = [
    bar("2026-05-11", 10.0, 10.0, 10.0, 10.0),
    bar("2026-05-12", 10.5, 10.5, 10.5, 10.5)
  ];
  const stRes = settlePick({ code: "600001", name: "*ST样本", close: 10.0, maxBuyPrice: 12.0, stopPrice: 9.0 }, stRows, "2026-05-11", 5);
  assert.equal(stRes.status, "skipped");
  assert.match(stRes.reason, /一字涨停/);
});

test("a damaged journal file with null or malformed entries does not stop later records from being saved and settled", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plan-journal-bad-"));
  const file = path.join(dir, "daily-plan-journal.json");
  fs.writeFileSync(file, JSON.stringify({
    v: 1,
    plans: [
      null,
      7,
      "x",
      { asOfDate: "bad" },
      {
        asOfDate: "2026-11-24",
        canTrade: true,
        holdDays: "5",
        picks: [
          null,
          { code: "" },
          { ...pick, maxBuyPrice: String(pick.maxBuyPrice), stopPrice: String(pick.stopPrice), result: { status: "closed", entryPrice: "bad", returnPercent: "oops" } },
          { ...pick }
        ]
      },
      { asOfDate: "2026-11-24", canTrade: false, picks: [] }
    ]
  }));
  const journal = createDailyPlanJournal({ file: () => file, readRows: async () => ({ rows }) });
  const listed = await journal.list();
  assert.equal(listed.plans.length, 1, "duplicate asOfDate entries are deduplicated on read");
  assert.equal(listed.plans[0].picks.length, 1, "duplicate pick codes are deduplicated on read");
  assert.equal(listed.plans[0].picks[0].result, undefined, "corrupt result fields are stripped instead of breaking toFixed");
  const out = await journal.record({ asOfDate: "2026-12-01", canTrade: false, reason: "观望", rule: { holdDays: 5 }, picks: [] });
  assert.deepEqual(out.plans.map(p => p.asOfDate), ["2026-12-01", "2026-11-24"]);
  assert.equal(out.plans[1].picks.length, 1);
  assert.equal(out.plans[1].picks[0].result.status, "closed", "the surviving pick with string numbers is coerced and settled");
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.plans.length, 2, "the damaged entries are dropped on the next write");
  fs.rmSync(dir, { recursive: true, force: true });
});
