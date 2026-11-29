"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const thsFreeMarket = require("./ths-free-market.cjs");
const _runtime = require("./services/runtime.cjs");
const _backtest = require("./services/backtest.cjs");
const { eastChart } = require("./services/quotes-and-charts.cjs");

test("M6: eastChart stops immediately on AbortError instead of cascading into tencentHistory or sinaKline", async () => {
  const security = { code: "600519", secid: "1.600519", assetType: "stock" };
  const origThsSupports = thsFreeMarket.thsFreeSupports;
  const origFetchJson = _runtime.fetchJson;
  const origChainShouldStop = _backtest.chainShouldStop;
  const origTencentHistory = _backtest.tencentHistory;
  const origSinaKline = _backtest.sinaKline;

  let tencentCalls = 0;
  let sinaCalls = 0;
  let stopped = false;

  try {
    // Skip THS primary so we hit the Eastmoney -> Tencent -> Sina fallback chain directly
    thsFreeMarket.thsFreeSupports = () => false;
    _backtest.chainShouldStop = () => stopped;
    _backtest.tencentHistory = async () => {
      tencentCalls += 1;
      stopped = true;
      throw Object.assign(new Error("tencent aborted"), { name: "AbortError" });
    };
    _backtest.sinaKline = async () => {
      sinaCalls += 1;
      return [];
    };

    // Case 1: klt="101" aborts during Eastmoney fetchJson -> must NOT call tencentHistory or sinaKline
    _runtime.fetchJson = async () => {
      stopped = true;
      throw Object.assign(new Error("eastmoney aborted"), { name: "AbortError" });
    };
    await assert.rejects(eastChart(security, "101", 60, 1), /eastmoney aborted/);
    assert.equal(tencentCalls, 0, "aborted eastChart(101) must not cascade to tencentHistory");
    assert.equal(sinaCalls, 0, "aborted eastChart(101) must not cascade to sinaKline");

    // Case 2: klt="101" Eastmoney fails normally, then aborts during tencentHistory -> must NOT call sinaKline
    stopped = false;
    _runtime.fetchJson = async () => {
      throw new Error("eastmoney 502");
    };
    await assert.rejects(eastChart(security, "101", 60, 1), /tencent aborted/);
    assert.equal(tencentCalls, 1, "non-abort Eastmoney failure falls back to tencentHistory");
    assert.equal(sinaCalls, 0, "aborted tencentHistory must not cascade to sinaKline");

    // Case 3: klt="102" (weekly) aborts during tencentHistory -> must NOT call sinaKline
    tencentCalls = 0;
    stopped = false;
    await assert.rejects(eastChart(security, "102", 60, 1), /tencent aborted/);
    assert.equal(tencentCalls, 1);
    assert.equal(sinaCalls, 0, "aborted weekly tencentHistory must not cascade to sinaKline");

    // Case 4: klt="15" (intraday) aborts during Eastmoney -> must NOT call sinaKline
    stopped = false;
    _runtime.fetchJson = async () => {
      stopped = true;
      throw Object.assign(new Error("intraday aborted"), { name: "AbortError" });
    };
    await assert.rejects(eastChart(security, "15", 60, 1), /intraday aborted/);
    assert.equal(sinaCalls, 0, "aborted intraday eastChart must not cascade to sinaKline");
  } finally {
    thsFreeMarket.thsFreeSupports = origThsSupports;
    _runtime.fetchJson = origFetchJson;
    _backtest.chainShouldStop = origChainShouldStop;
    _backtest.tencentHistory = origTencentHistory;
    _backtest.sinaKline = origSinaKline;
  }
});
