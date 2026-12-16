"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Worker } = require("node:worker_threads");

const { createDailyBarStore } = require("./daily-bar-store.cjs");
const { createTradingCalendar } = require("./trend-trading-calendar.cjs");
const { createWorkerRunner } = require("./worker-runner.cjs");
const { createStrategySelectionService } = require("./strategy-selection-service.cjs");
const { createStrategyLeaderboardService } = require("./strategy-leaderboard-service.cjs");
const { summarizeStrategyLeaderboard } = require("./strategy-leaderboard.cjs");
const engine = require("./strategy-signal-engine.cjs");
const { createTrendScreenerService } = require("./trend-screener-service.cjs");
const { createTrendMarketData } = require("./trend-screener-adapter.cjs");

const calendar = createTradingCalendar();
const PINNED_AFTER_CLOSE_MS = Date.parse("2026-10-21T15:20:00+08:00");

function makeTempDir(t, prefix = "v185-slice-c-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeBar(date, close = 10) {
  return {
    date,
    open: close,
    high: Math.round(close * 101) / 100,
    low: Math.round(close * 99) / 100,
    close,
    volume: 1000,
    amount: close * 1000 * 100,
    changePct: 0,
    turnover: 1.5
  };
}

function makeHistoryPayload(throughDate, count = 330, close = 10) {
  const rows = calendar.sessionsThrough(throughDate, count).map(date => makeBar(date, close));
  return { rows, adjustment: "none", source: "ths-free" };
}

test("Slice C1: daily-bars-index.json persists O(1) lastDate metadata, skips JSON reads on cold start, and invalidates on external edit or delete", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_AFTER_CLOSE_MS });
  const dir = makeTempDir(t, "v185-bar-index-");
  const securities = Array.from({ length: 12 }, (_, idx) => {
    const code = String(600001 + idx);
    return { code, secid: `1.${code}`, name: `样本${idx + 1}` };
  });

  const store1 = createDailyBarStore({
    directory: dir,
    previousSession: d => calendar.previousSession(d),
    nextSession: d => calendar.nextSession(d),
    now: () => Date.now()
  });
  t.after(() => store1.shutdown());

  for (const sec of securities) {
    await store1.history(sec, "2026-10-20", async () => makeHistoryPayload("2026-10-20", 140, 10), { bars: 120 });
  }
  await store1.flush();

  const indexPath = path.join(dir, "daily-bars-index.json");
  assert.equal(fs.existsSync(indexPath), true, "daily-bars-index.json must be persisted");
  const savedIndex = JSON.parse(fs.readFileSync(indexPath, "utf8"));
  assert.equal(savedIndex.v, 1);
  assert.equal(Object.keys(savedIndex.entries).length, 12);
  assert.equal(savedIndex.entries["600001"].lastDate, "2026-10-20");

  // Index file must never pollute 6-digit bar code listings or storage stats.
  assert.equal((await store1.listLocalCodes()).length, 12);
  assert.equal(store1.getStorageStats().fileCount, 12);
  assert.equal((await store1.getStorageStatsAsync()).fileCount, 12);
  assert.equal((await store1.getCoverageQuickAsync()).fileCount, 12);

  // Cold store #2: prepareDay across all 12 unchanged files must open 0 bar JSON files!
  const origOpen = fs.promises.open;
  const barFileOpens = [];
  fs.promises.open = async (targetPath, ...rest) => {
    const base = path.basename(String(targetPath));
    if (/^\d{6}\.json$/.test(base)) barFileOpens.push(base);
    return origOpen(targetPath, ...rest);
  };
  t.after(() => { fs.promises.open = origOpen; });

  const requestedSnapshots = [];
  const store2 = createDailyBarStore({
    directory: dir,
    previousSession: d => calendar.previousSession(d),
    nextSession: d => calendar.nextSession(d),
    now: () => Date.now(),
    snapshot: async wanted => {
      requestedSnapshots.push(...wanted.map(item => item.code));
      return new Map();
    }
  });
  t.after(() => store2.shutdown());

  const prep2 = await store2.prepareDay(securities, "2026-10-21");
  assert.equal(prep2.requested, 12);
  assert.equal(requestedSnapshots.length, 12);
  assert.deepEqual(barFileOpens, [], "O(1) metaIndex + stat must read 0 bar JSON files on cold prepareDay");

  // External modification of 600001.json (advance to 2026-10-21) and external deletion of 600002.json
  const file1 = path.join(dir, "600001.json");
  const raw1 = JSON.parse(fs.readFileSync(file1, "utf8"));
  const lastEncoded = [...raw1.rows.at(-1)];
  lastEncoded[0] = "2026-10-21";
  raw1.rows.push(lastEncoded);
  fs.writeFileSync(file1, JSON.stringify(raw1));
  fs.unlinkSync(path.join(dir, "600002.json"));

  const requestedAfterEdit = [];
  const store3 = createDailyBarStore({
    directory: dir,
    previousSession: d => calendar.previousSession(d),
    nextSession: d => calendar.nextSession(d),
    now: () => Date.now(),
    snapshot: async wanted => {
      requestedAfterEdit.push(...wanted.map(item => item.code));
      return new Map();
    }
  });
  t.after(() => store3.shutdown());

  const prep3 = await store3.prepareDay(securities, "2026-10-21");
  // 600001 is already at 2026-10-21, 600002 was deleted -> remaining 10 codes (600003..600012) need 2026-10-21 snapshot
  assert.equal(prep3.requested, 10);
  assert.equal(requestedAfterEdit.includes("600001"), false, "externally updated bar file must invalidate stale index entry");
  assert.equal(requestedAfterEdit.includes("600002"), false, "externally deleted bar file must invalidate stale index entry");
  assert.deepEqual(barFileOpens, ["600001.json"], "only the externally edited file is re-read; untouched files stay O(1)");

  // Verify { clone: false } internal reads and default { clone: true } mutation isolation
  const fastLocal = await store3.readLocal("600003", { clone: false });
  assert.equal(fastLocal.lastDate, "2026-10-20");
  assert.equal(fastLocal.rows.length, 140);
  const safeLocal = await store3.readLocal("600003");
  safeLocal.rows[0].close = 99999;
  const rereadLocal = await store3.readLocal("600003");
  assert.equal(rereadLocal.rows[0].close, 10, "default clone:true protects in-memory LRU rows from caller mutation");
});

test("Slice C2: worker-runner reuses warm workers across 6 chunks on <= 2 Worker instances, caches benchmarkRows, preserves one-shot default, and terminates warm pool on shutdown", async () => {
  const spawnedWorkers = [];
  let exitedCount = 0;
  class TrackedWorker extends Worker {
    constructor(filename, options) {
      super(filename, options);
      spawnedWorkers.push({ worker: this, options });
      this.once("exit", () => { exitedCount += 1; });
    }
  }

  const runner = createWorkerRunner({
    WorkerClass: TrackedWorker,
    maxConcurrent: 2,
    maxQueued: 8,
    timeoutMs: 30000
  });

  const workerFile = path.join(__dirname, "strategy-signal-worker.cjs");
  const marketDates = calendar.sessionsThrough("2026-10-20", 120);
  const barDates = calendar.sessionsThrough("2026-10-20", 140);
  const sampleBars = barDates.map(date => makeBar(date, 10));
  const benchmarkRows = barDates.map(date => makeBar(date, 3200));

  try {
    // 1) Run 6 reusable chunks across maxConcurrent=2 -> must spawn <= 2 Worker instances total!
    const chunkJobs = Array.from({ length: 6 }, (_, chunkIdx) => {
      const code = String(600100 + chunkIdx);
      return runner.run(
        workerFile,
        {
          candidates: [{ code, name: `暖池样本${chunkIdx}`, secid: `1.${code}` }],
          historiesByCode: { [code]: sampleBars },
          benchmarkRows,
          benchmarkKey: "bench-2026-10-20",
          replay: {
            selectionOnly: true,
            minCurrentHistoryBars: 120,
            asOfDate: "2026-10-20",
            marketDates,
            universe: "limit_pool",
            historicalReview: false
          }
        },
        { reuse: true, timeoutMs: 30000 }
      );
    });

    const chunkReports = await Promise.all(chunkJobs);
    assert.equal(chunkReports.length, 6);
    for (const rep of chunkReports) {
      assert.equal(rep.dataQuality.processed, 1);
      assert.equal(rep.dataQuality.benchmarkReady, true);
    }
    assert.ok(spawnedWorkers.length <= 2, `expected <= 2 warm workers for 6 chunks, got ${spawnedWorkers.length}`);
    assert.equal(exitedCount, 0, "warm workers must stay parked in idlePool instead of cold-restarting per chunk");
    assert.deepEqual(runner.getDiagnostics(), { active: 0, pending: 0, retainedInputs: 0 });

    // 2) Explicitly omit benchmarkRows with matching benchmarkKey on warm workers -> worker must reuse cached benchmarkRows!
    const omittedBenchResults = await Promise.all(
      Array.from({ length: spawnedWorkers.length }, (_, idx) => {
        const code = String(600200 + idx);
        return runner.run(
          workerFile,
          {
            candidates: [{ code, name: `缓存基准${idx}`, secid: `1.${code}` }],
            historiesByCode: { [code]: sampleBars },
            benchmarkKey: "bench-2026-10-20",
            replay: {
              selectionOnly: true,
              minCurrentHistoryBars: 120,
              asOfDate: "2026-10-20",
              marketDates,
              universe: "limit_pool",
              historicalReview: false
            }
          },
          { reuse: true, timeoutMs: 30000 }
        );
      })
    );
    for (const rep of omittedBenchResults) {
      assert.equal(rep.dataQuality.benchmarkReady, true, "warm worker must reuse cached benchmarkRows by benchmarkKey");
    }

    // 3) Default reuse:false still runs one-shot and terminates immediately after completion
    const warmCountBeforeOneShot = spawnedWorkers.length;
    const oneShot = runner.run(workerFile, {
      candidates: [{ code: "600301", name: "单次样本", secid: "1.600301" }],
      historiesByCode: { "600301": sampleBars },
      benchmarkRows,
      replay: {
        selectionOnly: true,
        minCurrentHistoryBars: 120,
        asOfDate: "2026-10-20",
        marketDates,
        universe: "limit_pool",
        historicalReview: false
      }
    });
    const oneShotReport = await oneShot;
    await oneShot.drained;
    assert.equal(oneShotReport.dataQuality.processed, 1);
    assert.equal(spawnedWorkers.length, warmCountBeforeOneShot + 1, "reuse:false spawns a dedicated one-shot worker");
    assert.ok(exitedCount >= 1, "one-shot worker terminates on completion");
  } finally {
    await runner.shutdown();
  }

  assert.equal(exitedCount, spawnedWorkers.length, "shutdown() must physically terminate all parked warm workers");
});

test("Slice C3: strategy-selection-service and strategy-leaderboard-service execute chunks concurrently with deterministic merge order", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-10-21T02:00:00Z") });
  const realSetTimeout = setTimeout;
  const sleepReal = ms => new Promise(resolve => realSetTimeout(resolve, ms));

  // 1) Strategy selection parallel chunks (3 chunks of 2 stocks, finishing in reverse 2 -> 1 -> 0 order)
  const dates120 = calendar.sessionsThrough("2026-10-20", 120);
  const selectionRows = Array.from({ length: 6 }, (_, i) => ({
    code: String(600001 + i),
    name: `并行选股${i + 1}`,
    secid: `1.${600001 + i}`
  }));

  let activeSelectionEngines = 0;
  let peakSelectionEngines = 0;
  const completionOrder = [];
  const selectionService = createStrategySelectionService({
    calendar,
    now: () => new Date(),
    chunkSize: 2,
    engineConcurrency: 3,
    loadUniverse: async () => ({
      rows: selectionRows,
      boards: [{ label: "沪市主板", expected: 6, loaded: 6, complete: true }]
    }),
    loadHistory: async () => dates120.map(d => makeBar(d, 10)),
    runEngine: async (chunk, _histories, _benchmark, opts) => {
      activeSelectionEngines += 1;
      peakSelectionEngines = Math.max(peakSelectionEngines, activeSelectionEngines);
      const firstCode = chunk[0].code;
      const delayMs = firstCode === "600001" ? 45 : firstCode === "600003" ? 25 : 5;
      await sleepReal(delayMs);
      completionOrder.push(firstCode);
      activeSelectionEngines -= 1;
      return {
        mode: "selection",
        asOfDate: opts.asOfDate,
        strategies: [{
          id: `strat_${firstCode}`,
          name: `策略${firstCode}`,
          stocks: chunk.map(item => ({ code: item.code, matchRate: 90, signalStrength: Number(item.code.slice(-1)) }))
        }],
        dataQuality: { requested: chunk.length, processed: chunk.length, invalid: 0, stale: 0, missing: 0, excluded: 0, reasons: {} }
      };
    }
  });

  const selectionReport = await selectionService.load({});
  assert.equal(peakSelectionEngines, 3, "up to 3 engine chunks must execute concurrently");
  assert.deepEqual(completionOrder, ["600005", "600003", "600001"], "faster later chunks finish before slower earlier chunks");
  assert.deepEqual(
    selectionReport.strategies.map(group => group.id),
    ["strat_600001", "strat_600003", "strat_600005"],
    "merged chunk report order must remain 100% deterministic regardless of completion order"
  );
  assert.equal(selectionReport.processed, 6);
  assert.equal(selectionReport.qualifiedCount, 6);

  // 2) Strategy leaderboard parallel chunks (3 chunks of 30 stocks, finishing in reverse order)
  const lbDates = calendar.sessionsThrough("2026-10-20", 430);
  const lbHistories = {};
  const lbCandidates = [];
  let seed = 19;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let s = 0; s < 90; s += 1) {
    const code = String(600500 + s);
    const rows = [];
    const base = 20 + rnd() * 3;
    const boardIdx = lbDates.length - 55 - (s % 10);
    for (let i = 0; i < lbDates.length; i += 1) {
      const date = lbDates[i];
      const close = i === boardIdx
        ? Math.round(rows[i - 1].close * 110) / 100
        : i < boardIdx
          ? Math.round(base * Math.pow(0.6, i / boardIdx) * 100) / 100
          : Math.round(rows[i - 1].close * (1 + (rnd() - 0.5) * 0.02) * 100) / 100;
      const open = i ? rows[i - 1].close : close;
      rows.push({
        date,
        open,
        close,
        high: Math.max(open, close) * 1.01,
        low: Math.min(open, close) * 0.99,
        volume: 1e6,
        amount: 1e8
      });
    }
    lbCandidates.push({ code, name: `榜单样本${s}` });
    lbHistories[code] = rows;
  }
  const lbBenchmark = lbDates.map(date => makeBar(date, 3100));

  let activeLbChunks = 0;
  let peakLbChunks = 0;
  const lbService = createStrategyLeaderboardService({
    listCodes: async () => Object.keys(lbHistories),
    readRows: async code => ({ rows: lbHistories[code] }),
    loadNames: async () => new Map(lbCandidates.map(c => [c.code, c.name])),
    loadBenchmark: async () => lbBenchmark,
    resolveSignalTo: () => "2026-10-20",
    now: () => Date.now(),
    chunkSize: 30,
    chunkConcurrency: 3,
    minStocks: 60,
    runChunk: async (usable, histories, bench, replay) => {
      activeLbChunks += 1;
      peakLbChunks = Math.max(peakLbChunks, activeLbChunks);
      const delayMs = usable[0].code === "600500" ? 40 : usable[0].code === "600530" ? 20 : 5;
      await sleepReal(delayMs);
      activeLbChunks -= 1;
      return engine.buildStrategyLeaderboardChunk(usable, histories, bench, { signalTo: replay.signalTo });
    }
  });

  const parallelLbReport = await lbService.load();
  const singleChunkBaseline = summarizeStrategyLeaderboard(
    [engine.buildStrategyLeaderboardChunk(lbCandidates, lbHistories, lbBenchmark, { signalTo: "2026-10-20" })],
    { generatedAt: parallelLbReport.generatedAt }
  );

  assert.equal(peakLbChunks, 3, "up to 3 leaderboard chunks must execute concurrently");
  assert.equal(parallelLbReport.stockCount, 90);
  assert.deepEqual(parallelLbReport.strategies, singleChunkBaseline.strategies, "parallel leaderboard output must match single-batch deterministic summary");
  assert.equal(lbService.getProgress().active, false);
});

test("Slice C4: trend-screener fetches 5 boards in parallel, caches/recovers selection-universe.json, passes rawRows with zero duplicate raw fetch, and caches getStatus by statusVersion", async t => {
  let clockMs = Date.parse("2026-09-30T08:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now: clockMs });
  const realSetTimeout = setTimeout;
  const sleepReal = ms => new Promise(resolve => realSetTimeout(resolve, ms));

  const dir = makeTempDir(t, "v185-trend-screener-");
  const universeCacheFile = path.join(dir, "selection-universe.json");
  const dates260 = calendar.sessionsThrough("2026-09-30", 260);
  const makeTrendBars = () => {
    const out = dates260.map((date, idx) => {
      const close = 10 + idx * 0.02;
      return {
        date,
        open: Number((close - 0.05).toFixed(2)),
        high: Number((close + 0.1).toFixed(2)),
        low: Number((close - 0.1).toFixed(2)),
        close: Number(close.toFixed(2)),
        volume: 200000,
        amount: 300000000
      };
    });
    // Add a clean 10% limit-up within the last 10 sessions so prefilterTrendStock passes and triggers front-adjusted fetch!
    const limitIdx = out.length - 5;
    const prevClose = out[limitIdx - 1].close;
    const limitClose = Math.round(prevClose * 110) / 100;
    out[limitIdx] = {
      ...out[limitIdx],
      open: prevClose,
      low: prevClose,
      high: limitClose,
      close: limitClose,
      preClose: prevClose,
      upperLimit: limitClose
    };
    for (let i = limitIdx + 1; i < out.length; i += 1) {
      out[i] = {
        ...out[i],
        open: limitClose,
        low: Number((limitClose - 0.05).toFixed(2)),
        high: Number((limitClose + 0.15).toFixed(2)),
        close: Number((limitClose + 0.08).toFixed(2))
      };
    }
    return out;
  };
  const trendBars = makeTrendBars();

  const boardFixtures = {
    "m:0+t:6": ["000001", "000002"],
    "m:1+t:2": ["600000"],
    "m:0+t:80": ["300001"],
    "m:1+t:23": ["688001"],
    "m:0+t:81+s:2048": ["920001"]
  };

  let activeUniverseRequests = 0;
  let peakUniverseRequests = 0;
  let universeFetchCalls = 0;
  let failGrowthAndStar = false;

  const dailyStore = createDailyBarStore({
    directory: dir,
    previousSession: d => calendar.previousSession(d),
    nextSession: d => calendar.nextSession(d),
    now: () => clockMs
  });
  t.after(() => dailyStore.shutdown());

  // Pre-seed 600000 in dailyBarStore for 2026-09-30 so raw fetch hits local dailyStore without calling ths.history(fqt=0)!
  await dailyStore.history(
    { code: "600000", secid: "1.600000", name: "浦发样本" },
    "2026-09-30",
    async () => ({ rows: trendBars, adjustment: "none", source: "ths-free" }),
    { bars: 320 }
  );

  const thsCallsByCodeAndFqt = [];
  const marketData = createTrendMarketData({
    historyBars: 260,
    dailyStore,
    asOf: () => "2026-09-30",
    now: () => new Date(clockMs),
    clock: () => clockMs,
    fetchJson: async () => { throw new Error("unexpected public HTTP fallback"); },
    ths: {
      preferFuyao: () => true,
      benchmark: async () => trendBars.slice(-100),
      history: async (sec, opts) => {
        thsCallsByCodeAndFqt.push(`${sec.code}:fqt=${opts.fqt}`);
        return Object.assign(trendBars.map(row => ({ ...row })), { dataSource: "fuyao_raw" });
      }
    }
  });

  const settle = async service => {
    const deadline = performance.now() + 10000;
    while (!["completed", "failed", "cancelled"].includes(service.getStatus().phase)) {
      if (performance.now() > deadline) throw new Error("trend scan did not settle");
      await sleepReal(5);
    }
    return service.getStatus();
  };

  const service = createTrendScreenerService({
    ...marketData,
    now: () => new Date(clockMs),
    fetchUniversePage: async ({ filter, page }) => {
      universeFetchCalls += 1;
      activeUniverseRequests += 1;
      peakUniverseRequests = Math.max(peakUniverseRequests, activeUniverseRequests);
      await sleepReal(20);
      activeUniverseRequests -= 1;
      if (failGrowthAndStar && (filter === "m:0+t:80" || filter === "m:1+t:23")) {
        throw new Error("模拟板块临时限流");
      }
      const codes = boardFixtures[filter] || [];
      // Board 0 has 2 pages (simulate 100 on page 1 + 1 on page 2? Use simple 1-page for boards 1..4, so boards 1..4 run 4-way parallel!)
      assert.equal(page, 1);
      return {
        total: codes.length,
        rows: codes.map(code => ({ code, name: `趋势${code}`, industry: "电子" }))
      };
    }
  });

  // Run 1: Live parallel 5-board fetch + rawRows pass-through + dailyStore local hit
  service.start({ forceRefresh: true });
  const first = await settle(service);
  assert.equal(first.phase, "completed");
  assert.equal(first.coverageComplete, true);
  assert.equal(first.universeLoaded, 6);
  assert.ok(peakUniverseRequests >= 4, `expected parallel board fetches (>= 4 concurrent), got ${peakUniverseRequests}`);
  assert.equal(fs.existsSync(universeCacheFile), true, "complete live 5-board scan must persist selection-universe.json");

  // Verify zero duplicate raw history fetch:
  // - 600000 was already in dailyStore -> 0 fqt=0 calls to ths.history, and 1 fqt=1 call (paired with options.rawRows!)
  // - Every other stock that passed prefilter called fqt=0 ONCE and fqt=1 ONCE (never fqt=0 twice!)
  assert.equal(
    thsCallsByCodeAndFqt.filter(entry => entry === "600000:fqt=0").length,
    0,
    "up-to-date local dailyBarStore entry must avoid hitting network for adjust=none"
  );
  assert.equal(
    thsCallsByCodeAndFqt.filter(entry => entry === "600000:fqt=1").length,
    1,
    "prefilter-passing stock fetches front-adjusted bars once and reuses passed rawRows without re-fetching raw"
  );
  for (const code of ["000001", "000002", "300001", "688001", "920001"]) {
    assert.equal(
      thsCallsByCodeAndFqt.filter(entry => entry === `${code}:fqt=0`).length,
      1,
      `stock ${code} must never double-fetch raw history during front-adjustment pairing`
    );
  }

  // Verify monotonic statusVersion caching and snapshot mutation safety
  const completedVersion = service.getStatusVersion();
  const snapA = service.getStatus();
  snapA.errors.push({ stage: "tamper", message: "mutated" });
  const snapB = service.getStatus();
  assert.equal(service.getStatusVersion(), completedVersion, "polling getStatus() when idle/completed must not bump statusVersion");
  assert.equal(snapB.errors.length, 0, "mutating returned snapshot must never corrupt cached status");

  // Run 2: Within 6h (advance +30m, forceRefresh: false) -> reuses fresh selection-universe.json with 0 universe HTTP calls!
  const callsAfterRun1 = universeFetchCalls;
  clockMs += 30 * 60 * 1000;
  t.mock.timers.setTime(clockMs);
  service.start({ forceRefresh: false });
  const second = await settle(service);
  assert.equal(second.phase, "completed");
  assert.equal(second.universeLoaded, 6);
  assert.equal(universeFetchCalls, callsAfterRun1, "fresh (<= 6h) selection-universe.json must skip live board pagination");

  // Run 3: After 7h (> 6h fresh TTL, <= 7d fallback TTL) when 2 live boards fail -> falls back cleanly to selection-universe.json!
  clockMs += 7 * 60 * 60 * 1000;
  t.mock.timers.setTime(clockMs);
  failGrowthAndStar = true;
  service.start({ forceRefresh: false });
  const third = await settle(service);
  assert.equal(third.phase, "completed");
  assert.equal(third.universeLoaded, 6);
  assert.equal(third.coverageComplete, true, "degraded live boards must recover from selection-universe.json fallback");
  assert.ok(third.boards.find(b => b.id === "growth")?.fromCache, "recovered board marks fromCache");
});
