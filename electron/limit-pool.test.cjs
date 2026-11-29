"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { discoverRecentLimitUpSnapshot } = require("./services/limit-pool.cjs");

function withMockedNow(isoBeijing, fn) {
  // Parse Beijing time (UTC+8) into epoch ms
  const fixedMs = Date.parse(`${isoBeijing}+08:00`);
  const originalNow = Date.now;
  Date.now = () => fixedMs;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      Date.now = originalNow;
    });
}

function makePools(dates) {
  return dates.map((date, idx) => ({
    date,
    provider: "ths_public_limit_up",
    providers: ["ths_public_limit_up"],
    fetchedAt: `${date}T07:05:00.000Z`,
    pool: [{ code: `60000${idx + 1}`, name: `涨停样本${idx + 1}` }]
  }));
}

test("H2: weekend and holiday keep Friday's limit-up pool at tradingDaysSince=0 (T), while trading-day pre-open marks T+1", async () => {
  // 2026-10-16 is Friday (trading day), 2026-10-17 Saturday, 2026-10-18 Sunday, 2026-10-19 Monday
  const friPools = makePools(["2026-10-16", "2026-10-15"]);

  await withMockedNow("2026-10-17T10:00:00", async () => {
    const snap = await discoverRecentLimitUpSnapshot(2, { loadPools: async () => friPools });
    assert.equal(snap.rows[0].code, "600001");
    assert.equal(snap.rows[0].tradingDaysSince, 0, "Saturday must keep Friday's pool at tradingDaysSince=0");
    assert.equal(snap.rows[0].observationNode, "T");
    assert.equal(snap.rows[1].tradingDaysSince, 1);
    assert.equal(snap.rows[1].observationNode, "T+1");
  });

  await withMockedNow("2026-10-18T14:00:00", async () => {
    const snap = await discoverRecentLimitUpSnapshot(2, { loadPools: async () => friPools });
    assert.equal(snap.rows[0].tradingDaysSince, 0, "Sunday must keep Friday's pool at tradingDaysSince=0");
    assert.equal(snap.rows[0].observationNode, "T");
  });

  // 2026-10-01 is National Day holiday (Thursday, non-trading session in calendar)
  const preHolidayPools = makePools(["2026-09-30", "2026-09-29"]);
  await withMockedNow("2026-10-01T10:00:00", async () => {
    const snap = await discoverRecentLimitUpSnapshot(2, { loadPools: async () => preHolidayPools });
    assert.equal(snap.rows[0].tradingDaysSince, 0, "National Day holiday must keep pre-holiday pool at T");
    assert.equal(snap.rows[0].observationNode, "T");
  });

  // 2026-10-10 is make-up working Saturday (still non-trading session in A-share calendar)
  const preMakeupPools = makePools(["2026-10-09", "2026-09-30"]);
  await withMockedNow("2026-10-10T10:00:00", async () => {
    const snap = await discoverRecentLimitUpSnapshot(2, { loadPools: async () => preMakeupPools });
    assert.equal(snap.rows[0].tradingDaysSince, 0, "make-up Saturday is non-trading and must stay at T");
    assert.equal(snap.rows[0].observationNode, "T");
  });

  // 2026-10-19 is Monday (trading day) pre-open before Monday's pool arrives
  await withMockedNow("2026-10-19T08:30:00", async () => {
    const snap = await discoverRecentLimitUpSnapshot(2, { loadPools: async () => friPools });
    assert.equal(snap.rows[0].tradingDaysSince, 1, "trading-day pre-open marks Friday's pool as T+1");
    assert.equal(snap.rows[0].observationNode, "T+1");
    assert.equal(snap.rows[1].tradingDaysSince, 2);
    assert.equal(snap.rows[1].observationNode, "T+2");
  });

  // Out-of-calendar-bounds fallback uses weekday check: 2035-06-09 (Saturday) vs 2035-06-11 (Monday)
  const futurePools = makePools(["2035-06-08"]);
  await withMockedNow("2035-06-09T10:00:00", async () => {
    const snap = await discoverRecentLimitUpSnapshot(1, { loadPools: async () => futurePools });
    assert.equal(snap.rows[0].tradingDaysSince, 0, "out-of-calendar Saturday falls back to weekday check (T)");
    assert.equal(snap.rows[0].observationNode, "T");
  });
  await withMockedNow("2035-06-11T08:30:00", async () => {
    const snap = await discoverRecentLimitUpSnapshot(1, { loadPools: async () => futurePools });
    assert.equal(snap.rows[0].tradingDaysSince, 1, "out-of-calendar Monday falls back to weekday check (T+1)");
    assert.equal(snap.rows[0].observationNode, "T+1");
  });
});
