"use strict";
// 前缀和均线/均量与原始切片实现的等价性回归测试。
// featureSnapshot 的滚动窗口统计改成 WeakMap 前缀和后，任何边界语义漂移（空窗、非有限值、越界）都会在这里红掉。
const test = require("node:test");
const assert = require("node:assert/strict");
const { __test } = require("./strategy-signal-engine.cjs");
const { meanClose, volumeAverage, averageRangePercentWindow, seriesOf } = __test;

const finite = v => typeof v === "number" && Number.isFinite(v);
const avg = values => { const valid = values.filter(Number.isFinite); return valid.length ? valid.reduce((t, v) => t + v, 0) / valid.length : null; };
const oldMeanClose = (history, endIndex, period) => {
  if (endIndex < 0) return null;
  return avg(history.slice(Math.max(0, endIndex - period + 1), endIndex + 1).map(row => Number(row.close)));
};
const oldVolumeAverage = (history, start, end) =>
  avg(history.slice(Math.max(0, start), Math.max(0, end)).map(row => finite(row.volume) ? Number(row.volume) : null).filter(Number.isFinite));
const oldRangePercent = rows => avg(rows.map(row => row.close > 0 ? ((Number(row.high) - Number(row.low)) / Number(row.close)) * 100 : null).filter(Number.isFinite));

test("prefix-sum series match the original slice implementations exactly across window edges and corrupt rows", () => {
  let seed = 42;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  let cases = 0;
  const closeEnough = (a, b) => (a === null && b === null) || (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 1e-9);
  for (let trial = 0; trial < 60; trial += 1) {
    const n = 1 + Math.floor(rnd() * 120);
    const history = Array.from({ length: n }, () => {
      const base = 10 + rnd() * 40;
      const corrupt = rnd() < 0.1;
      return {
        close: corrupt ? NaN : base + (rnd() - 0.5) * 2,
        high: base + rnd() * 2,
        low: base - rnd() * 2,
        volume: rnd() < 0.15 ? null : Math.floor(rnd() * 1e6),
        open: base
      };
    });
    for (const period of [5, 10, 20, 60]) {
      for (let index = -2; index < n + 3; index += 1) {
        cases += 1;
        assert.ok(closeEnough(oldMeanClose(history, index, period), meanClose(history, index, period)),
          `meanClose period=${period} index=${index}`);
      }
    }
    for (let start = -3; start < n; start += 7) {
      for (let end = start; end < n + 3; end += 5) {
        cases += 1;
        assert.ok(closeEnough(oldVolumeAverage(history, start, end), volumeAverage(history, start, end)),
          `volumeAverage start=${start} end=${end}`);
      }
    }
    for (let from = -2; from < n; from += 11) {
      for (let to = from; to < n + 2; to += 9) {
        cases += 1;
        assert.ok(closeEnough(oldRangePercent(history.slice(Math.max(0, from), to)), averageRangePercentWindow(history, Math.max(0, from), to)),
          `rangePercent from=${from} to=${to}`);
      }
    }
    // slice 的负下标语义（从末尾倒数）：两边喂同样的原始负数
    for (const [from, to] of [[-5, -2], [-3, n], [-1, -1], [-n - 2, n], [0, -2], [-10, 3]]) {
      cases += 1;
      assert.ok(closeEnough(oldRangePercent(history.slice(from, to)), averageRangePercentWindow(history, from, to)),
        `rangePercent negative-edge from=${from} to=${to}`);
    }
  }
  assert.ok(cases > 10000, `covers ${cases} window cases`);
});

test("series cache is keyed by history array identity and does not share across arrays", () => {
  const a = [{ close: 1, high: 1, low: 1, volume: 100 }];
  const b = [{ close: 1, high: 1, low: 1, volume: 100 }];
  assert.equal(seriesOf(a), seriesOf(a));
  assert.notEqual(seriesOf(a), seriesOf(b));
});

test("M1 & L2a: non-finite bounds, period <= 0, from > n, and negative bounds return exact results without NaN", () => {
  const history = [
    { close: 10, high: 11, low: 9, volume: 100 },
    { close: 20, high: 22, low: 18, volume: 200 },
    { close: 30, high: 33, low: 27, volume: 300 }
  ];
  // M1: non-finite bounds and invalid periods
  for (const bad of [NaN, Infinity, -Infinity, undefined]) {
    assert.equal(meanClose(history, bad, 5), null);
    assert.equal(meanClose(history, 2, bad), null);
    assert.equal(volumeAverage(history, bad, 2), null);
    assert.equal(volumeAverage(history, 0, bad), null);
    assert.equal(averageRangePercentWindow(history, bad, 2), null);
    assert.equal(averageRangePercentWindow(history, 0, bad), null);
  }
  assert.equal(meanClose(history, 2, 0), null);
  assert.equal(meanClose(history, 2, -5), null);
  // M1: from > n must return null instead of NaN
  assert.equal(meanClose(history, 20, 5), null);
  assert.equal(volumeAverage(history, 10, 20), null);
  assert.equal(averageRangePercentWindow(history, 10, 20), null);
  // L2a: symmetric negative from / toExclusive match Array.prototype.slice (including (-1, 0) truncating to 0)
  assert.equal(averageRangePercentWindow(history, -3, -1), 20);
  assert.equal(averageRangePercentWindow(history, -1, -3), null);
  assert.equal(averageRangePercentWindow(history, -10, -2), 20);
  assert.equal(averageRangePercentWindow(history, -0.5, 2), 20);
  assert.equal(averageRangePercentWindow(history, 0, -0.5), null);
});

test("L2b: mutating history length in place rebuilds the seriesOf cache instead of reading stale bounds", () => {
  const history = [
    { close: 10, high: 11, low: 9, volume: 100 },
    { close: 20, high: 22, low: 18, volume: 200 }
  ];
  const firstEntry = seriesOf(history);
  assert.equal(meanClose(history, 1, 2), 15);
  history.push({ close: 30, high: 33, low: 27, volume: 300 });
  const secondEntry = seriesOf(history);
  assert.notEqual(secondEntry, firstEntry, "cache must rebuild when history.length grows");
  assert.equal(meanClose(history, 2, 3), 20);
  assert.equal(volumeAverage(history, 0, 3), 200);
  history.pop();
  const thirdEntry = seriesOf(history);
  assert.notEqual(thirdEntry, secondEntry, "cache must rebuild when history.length shrinks");
  assert.equal(meanClose(history, 1, 2), 15);
});

test("L2c: constant prices over 600 bars have zero prefix-sum floating-point drift across MA windows", () => {
  for (const price of [10.1, 7.77, 13.33, 99.99]) {
    const history = Array.from({ length: 600 }, () => ({
      close: price,
      high: price,
      low: price,
      volume: 123456.7
    }));
    for (let index = 59; index < history.length; index += 1) {
      const ma5 = meanClose(history, index, 5);
      const ma10 = meanClose(history, index, 10);
      const ma20 = meanClose(history, index, 20);
      const ma60 = meanClose(history, index, 60);
      assert.equal(ma5, price, `exact ma5 for price=${price} at bar ${index}`);
      assert.equal(ma5, ma10, `ma5 === ma10 for price=${price} at bar ${index}`);
      assert.equal(ma10, ma20, `ma10 === ma20 for price=${price} at bar ${index}`);
      assert.equal(ma20, ma60, `ma20 === ma60 for price=${price} at bar ${index}`);
    }
  }
});
