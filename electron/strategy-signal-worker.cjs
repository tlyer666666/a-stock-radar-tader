"use strict";

const { parentPort, workerData } = require("node:worker_threads");
const {
  buildStrategySignalReport,
  buildStrategySelectionReport,
  buildStrategyLeaderboardChunk
} = require("./strategy-signal-engine.cjs");

const MAX_BENCHMARK_CACHE_KEYS = 2;
const benchmarkCache = new Map();

function resolveBenchmarkRows(payload) {
  const key = typeof payload?.benchmarkKey === "string" && payload.benchmarkKey
    ? payload.benchmarkKey
    : null;
  if (Array.isArray(payload?.benchmarkRows)) {
    if (key) {
      benchmarkCache.delete(key);
      benchmarkCache.set(key, payload.benchmarkRows);
      if (benchmarkCache.size > MAX_BENCHMARK_CACHE_KEYS) {
        benchmarkCache.delete(benchmarkCache.keys().next().value);
      }
    }
    return payload.benchmarkRows;
  }
  if (key && benchmarkCache.has(key)) {
    const cached = benchmarkCache.get(key);
    benchmarkCache.delete(key);
    benchmarkCache.set(key, cached);
    return cached;
  }
  return payload?.benchmarkRows;
}

function executePayload(payload) {
  // replay.leaderboard：回测中心「策略实测榜」的一批全市场回放；selectionOnly：只选股不回放。
  const build = payload?.replay?.leaderboard === true
    ? buildStrategyLeaderboardChunk
    : payload?.replay?.selectionOnly === true
      ? buildStrategySelectionReport
      : buildStrategySignalReport;
  const benchmarkRows = resolveBenchmarkRows(payload);
  return build(
    payload?.candidates,
    payload?.historiesByCode,
    benchmarkRows,
    payload?.replay
  );
}

function sendOutcome(payload) {
  try {
    const value = executePayload(payload);
    parentPort.postMessage({ ok: true, value });
  } catch (error) {
    parentPort.postMessage({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      name: error instanceof Error ? String(error.name || "Error") : "Error",
      code: typeof error?.code === "string" ? error.code : ""
    });
  }
}

if (workerData?.__persistentWorker === true) {
  parentPort.on("message", payload => {
    sendOutcome(payload);
  });
} else {
  sendOutcome(workerData);
}
