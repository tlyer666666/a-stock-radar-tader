"use strict";

require("../qa/test-env.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const { before, after } = require("node:test");
const { registerTypeScript } = require("../qa/register-typescript.cjs");

const { createMarketPulseFeeds } = require("./market-pulse-feeds.cjs");
const { createMarketFundFlow } = require("./market-fund-flow.cjs");
const { createHotSectorBoards } = require("./sector-hot-boards.cjs");
const { registerWorkspaceIpc } = require("./ipc/workspace.ipc.cjs");
const thsFree = require("./ths-free-market.cjs");
const { createFuyaoQuoteSource, inTradingSession: fuyaoInSession, sessionLagSeconds } = require("./fuyao-quote.cjs");
const { createNoteWatcher } = require("./note-watch.cjs");
const { createAlertRules } = require("./alert-rules.cjs");
const {
  analyzeHistory,
  resolveSessionVolumeFraction,
  syncLiveQuoteIntoHistory,
  strategyDefinitionsFor
} = require("./services/security-analysis.cjs");

let restoreTs = null;
before(() => {
  restoreTs = registerTypeScript();
});
after(() => {
  restoreTs?.();
});

const cn = text => Date.parse(`${text}+08:00`);

test("Task 1A: market-pulse-feeds returns preOpenPending on 09:00-09:30 empty fenbu and coalesces concurrent forceRefresh flights", async () => {
  let clock = cn("2026-12-16T09:18:00"); // Wednesday trading day, call-auction reset
  let breadthCalls = 0;
  let resolveSlowBreadth = null;
  let mode = "empty_fenbu";

  const feeds = createMarketPulseFeeds({
    now: () => clock,
    fetchText: async () => "",
    fetchJson: async url => {
      if (!url.includes("getTopicZDFenBu")) return {};
      breadthCalls += 1;
      if (mode === "empty_fenbu") {
        return { data: { qdate: 20261215, fenbu: [] } };
      }
      if (mode === "malformed") {
        return { data: null };
      }
      return new Promise(resolve => {
        resolveSlowBreadth = () =>
          resolve({
            data: { qdate: 20261216, fenbu: [{ "1": 2600 }, { "0": 200 }, { "-1": 2200 }] }
          });
      });
    }
  });

  const pending = await feeds.marketBreadth({ forceRefresh: true });
  assert.equal(pending.preOpenPending, true);
  assert.equal(pending.temperature, null);
  assert.equal(pending.mood, "待开盘");
  assert.equal(pending.date, "2026-12-16");
  assert.equal(pending.total, 0);
  assert.equal(pending.buckets.length, 11);

  // Outside pre-open (10:15) or on a statutory holiday (2026-10-05 09:18), empty fenbu or malformed JSON still throws
  clock = cn("2026-12-16T10:15:00");
  await assert.rejects(() => feeds.marketBreadth({ forceRefresh: true }), /涨跌分布暂时没取到/);

  clock = cn("2026-10-05T09:18:00"); // Monday National Day holiday
  await assert.rejects(() => feeds.marketBreadth({ forceRefresh: true }), /涨跌分布暂时没取到/);

  // Concurrent forceRefresh: true calls within milliseconds coalesce onto ONE upstream request
  clock = cn("2026-12-16T10:20:00");
  mode = "slow_valid";
  breadthCalls = 0;
  const p1 = feeds.marketBreadth({ forceRefresh: true });
  const p2 = feeds.marketBreadth({ forceRefresh: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(breadthCalls, 1, "concurrent forceRefresh calls must coalesce onto active flight");
  resolveSlowBreadth();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.up, 2600);
  assert.equal(r2.up, 2600);
});

test("Task 1B: market-fund-flow & sector-hot-boards coalesce concurrent forceRefresh flights and honor statutory holiday calendar", async () => {
  const hyHtml = `<table><tbody><tr>
    <td>1</td><td><a href="http://q.10jqka.com.cn/thshy/detail/code/881169/">贵金属</a></td>
    <td>4259.57</td><td>2.75%</td><td>66.29</td><td>53.69</td><td>12.60</td><td>12</td>
    <td><a href="http://stockpage.10jqka.com.cn/600547/">山东黄金</a></td><td>5.82%</td><td>28.40</td>
  </tr></tbody></table>`;

  let clock = cn("2026-10-05T09:10:00"); // Monday statutory holiday before 09:30
  let descCalls = 0;
  let emptyMode = true;
  const flow = createMarketFundFlow({
    now: () => clock,
    fetchText: async url => {
      if (url.includes("/order/desc/")) {
        descCalls += 1;
        await new Promise(resolve => setTimeout(resolve, 10));
        return emptyMode ? "<table><tbody></tbody></table>" : hyHtml;
      }
      if (url.includes("/order/asc/")) return "<table><tbody></tbody></table>";
      return "{}";
    }
  });

  // Statutory holiday before 09:30 must NOT misclassify empty tables as pre-open placeholder
  await assert.rejects(() => flow.load({ scope: "industry", forceRefresh: true }), /暂时没取到/);

  // Real trading day before 09:30 returns preOpen: true
  clock = cn("2026-12-16T09:10:00");
  const preOpenRes = await flow.load({ scope: "industry", forceRefresh: true });
  assert.equal(preOpenRes.preOpen, true);

  // Concurrent forceRefresh: true calls share one in-flight upstream fetch
  clock = cn("2026-12-16T10:05:00");
  emptyMode = false;
  descCalls = 0;
  const [f1, f2] = await Promise.all([
    flow.load({ scope: "industry", forceRefresh: true }),
    flow.load({ scope: "industry", forceRefresh: true })
  ]);
  assert.equal(descCalls, 1, "concurrent forceRefresh calls in market-fund-flow must coalesce");
  assert.equal(f1.inflows[0].name, "贵金属");
  assert.equal(f2.inflows[0].name, "贵金属");

  let dyCalls = 0;
  const dyHtml = `<table><tbody><tr>
    <td>1</td><td><a href="http://q.10jqka.com.cn/dy/detail/code/882016/">吉林</a></td>
    <td>1.75</td><td>1026.53</td><td>66.22</td><td>-1.46</td><td>33</td><td>13</td><td>6.45</td>
    <td><a href="http://stockpage.10jqka.com.cn/003029/">吉大正元</a></td><td>23.40</td><td>9.98</td>
  </tr></tbody></table>`;
  const boards = createHotSectorBoards({
    now: () => clock,
    fetchJson: async () => ({ code: 0, data: { rank_list: [] } }),
    fetchText: async url => {
      if (url.includes("/dy/index/")) {
        dyCalls += 1;
        await new Promise(resolve => setTimeout(resolve, 10));
        return dyHtml;
      }
      return 'cb({"items":{}})';
    }
  });
  const [b1, b2] = await Promise.all([
    boards.load({ category: "region", sort: "desc", forceRefresh: true }),
    boards.load({ category: "region", sort: "desc", forceRefresh: true })
  ]);
  assert.equal(dyCalls, 1, "concurrent forceRefresh calls in sector-hot-boards must coalesce");
  assert.equal(b1.items[0].name, "吉林");
  assert.equal(b2.items[0].name, "吉林");
});

test("Task 1C: workspace.ipc backup:run coalesces concurrent auto-backups onto active promise while manual collides with BACKUP_BUSY", async () => {
  const handlers = new Map();
  let runCalls = 0;
  let resolveBackup = null;

  registerWorkspaceIpc({
    handleTrustedIpc: (channel, handler) => handlers.set(channel, handler),
    app: { getVersion: () => "1.8.5", relaunch: () => {}, quit: () => {} },
    fs: { unlinkSync: () => {} },
    dialog: {},
    shell: {},
    powerMonitor: { on: () => {} },
    BrowserWindow: {},
    getMainWindow: () => null,
    trustedMainWebContents: () => ({ id: 1 }),
    readJson: () => null,
    writeJson: () => {},
    flushHotWrites: async () => {},
    clearHotMirrors: () => {},
    jsonPath: n => n,
    backupJsonPath: n => n,
    isSettingsRecord: () => true,
    usableWatchlist: () => true,
    usableHoldings: () => true,
    isCustomStrategyStore: () => true,
    isAiProfileStore: () => true,
    isAiFrameworkState: () => true,
    isAiCustomList: () => true,
    isAiStore: () => true,
    isAgentStore: () => true,
    createBackupService: () => ({
      status: () => ({ files: [{ name: "A股雷达备份-20261216-100000.json" }] }),
      suggestions: () => [],
      run: () => {
        runCalls += 1;
        return new Promise(resolve => {
          resolveBackup = () => resolve({ name: "A股雷达备份-20261216-100000.json" });
        });
      },
      prepareRestore: async () => ({ local: {}, stores: {} }),
      applyRestore: async () => {}
    }),
    readMigratedBackupConfig: () => ({}),
    loadStoredSettings: () => ({}),
    settingsForService: () => ({}),
    intervalReminders: { tick: () => {} },
    getRestoredProfilePendingRestart: () => false,
    setRestoredProfilePendingRestart: () => {},
    setRestoreInProgress: () => {},
    setRestoreCommitting: () => {}
  });

  const backupRun = handlers.get("backup:run");
  const firstAuto = backupRun({}, { "a-stock-radar:notes:v1": "{}" }, { reason: "auto" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runCalls, 1);

  // Second concurrent auto-backup (e.g. from secondary/review window) coalesces instead of throwing BACKUP_BUSY
  const secondAuto = backupRun({}, { "a-stock-radar:notes:v1": "{}" }, { reason: "auto" });
  // Concurrent manual backup still throws BACKUP_BUSY
  await assert.rejects(() => backupRun({}, {}, { reason: "manual" }), { code: "BACKUP_BUSY" });

  resolveBackup();
  const [res1, res2] = await Promise.all([firstAuto, secondAuto]);
  assert.equal(runCalls, 1);
  assert.equal(res1.name, "A股雷达备份-20261216-100000.json");
  assert.equal(res2.name, "A股雷达备份-20261216-100000.json");
});

test("Task 2 & Task 3: THS & Fuyao 14:57-15:00 closing auction lag deduction, prior-day CDN guard, half-open session, and 09:25-09:27 time-share", async () => {
  const sec = { code: "000001", name: "平安银行", secid: "0.000001", thscode: "000001.SZ", assetType: "stock" };
  const baseItems = {
    5: "000001", 10: "11.41", 6: "11.44", 7: "11.44", 8: "11.51", 9: "11.39",
    13: "81354137.00", 19: "930546790.00", 199112: "-0.26", 1968584: "0.419",
    name: "平安银行"
  };

  // 1) 14:56 last continuous print evaluated at 14:59:55 during closing call auction must NOT throw THS_FREE_STALE
  const closingAuctionQuote = thsFree.normalizeThsFreeQuote(sec, {
    ...baseItems,
    stockStatus: "连续竞价",
    updateTime: "2026-12-16 14:56",
    time: "2026-12-16 14:59:55 北京时间"
  });
  assert.equal(closingAuctionQuote.lagSeconds, 60);

  // Truly stale quote from 14:52 at 14:59:55 still throws THS_FREE_STALE (300s > 180s)
  assert.throws(
    () => thsFree.normalizeThsFreeQuote(sec, {
      ...baseItems,
      stockStatus: "连续竞价",
      updateTime: "2026-12-16 14:52",
      time: "2026-12-16 14:59:55 北京时间"
    }),
    err => err.code === "THS_FREE_STALE" && err.lagSeconds === 300
  );

  // 2) Prior-day CDN cache guard during active trading session throws THS_FREE_STALE even with stockStatus: "闭市"
  assert.throws(
    () => thsFree.normalizeThsFreeQuote(sec, {
      ...baseItems,
      stockStatus: "闭市",
      updateTime: "2026-12-15 15:00",
      time: "2026-12-16 09:35:10 北京时间"
    }),
    err => err.code === "THS_FREE_STALE"
  );
  // Suspended stock or statutory holiday does NOT throw THS_FREE_STALE for prior-day updateTime
  assert.equal(
    thsFree.normalizeThsFreeQuote(sec, {
      ...baseItems,
      stockStatus: "停牌",
      updateTime: "2026-12-15 15:00",
      time: "2026-12-16 09:35:10 北京时间"
    }).suspended,
    true
  );
  assert.equal(
    thsFree.normalizeThsFreeQuote(sec, {
      ...baseItems,
      stockStatus: "闭市",
      updateTime: "2026-09-30 15:00",
      time: "2026-10-05 10:00:00 北京时间"
    }).latest,
    11.41
  );

  // 3) Fuyao half-open session boundaries, closing auction lag deduction, and 13:00:05 session-adjusted lagSeconds
  assert.equal(fuyaoInSession(cn("2026-12-16T09:30:00")), true);
  assert.equal(fuyaoInSession(cn("2026-12-16T11:29:59")), true);
  assert.equal(fuyaoInSession(cn("2026-12-16T11:30:00")), false);
  assert.equal(fuyaoInSession(cn("2026-12-16T13:00:00")), true);
  assert.equal(fuyaoInSession(cn("2026-12-16T14:59:59")), true);
  assert.equal(fuyaoInSession(cn("2026-12-16T15:00:00")), false);
  assert.equal(sessionLagSeconds(cn("2026-12-16T14:59:55"), cn("2026-12-16T14:56:10")), 50);

  let fuyaoClock = cn("2026-12-16T13:00:05");
  let snapQuoteAt = new Date(cn("2026-12-16T11:29:55")).toISOString();
  const fuyaoSource = createFuyaoQuoteSource({
    now: () => fuyaoClock,
    batchWindowMs: 1,
    fuyao: {
      snapshot: async () => new Map([
        ["600519.SH", { latest: 1500, preClose: 1490, open: 1495, high: 1505, low: 1490, volume: 1000, amount: 1.5e8, quoteAt: snapQuoteAt, quoteAtIsTradeTime: true }]
      ])
    }
  });
  const afterLunchQuote = await fuyaoSource.quote({ code: "600519", name: "贵州茅台", assetType: "stock" });
  assert.equal(afterLunchQuote.lagSeconds, 10, "13:00:05 lagSeconds must deduct 90-minute lunch break");

  fuyaoClock = cn("2026-12-16T14:59:55");
  snapQuoteAt = new Date(cn("2026-12-16T14:56:10")).toISOString();
  const closingFuyaoQuote = await fuyaoSource.quote({ code: "600519", name: "贵州茅台", assetType: "stock" });
  assert.equal(closingFuyaoQuote.lagSeconds, 50, "14:59:55 lagSeconds must deduct [14:57, 15:00) closing auction");

  // 4) Task 3: rebaseStaleTimeShare preserves today's 09:30 opening-auction point at 09:25-09:27
  const matchedAuctionShare = {
    date: "2026-12-16",
    preClose: 15.0,
    rows: [{ date: "2026-12-16 09:30", close: 15.3 }]
  };
  assert.equal(
    thsFree.rebaseStaleTimeShare(matchedAuctionShare, { date: "2026-12-16", minute: 9 * 60 + 25 }, "2026-12-15"),
    matchedAuctionShare
  );
  assert.equal(
    thsFree.rebaseStaleTimeShare(matchedAuctionShare, { date: "2026-12-16", minute: 9 * 60 + 27 }, "2026-12-15"),
    matchedAuctionShare
  );
});

test("Task 4: note-watch single-quote prior-day guard & pre-first-tick guard, stockMonitorRules suspended filter, and session exit polls", async (t) => {
  // 1) note-watch single-quote prior-day quoteAt & Fuyao pre-first-tick volume===0 guard
  let clock = cn("2026-12-16T09:30:10");
  const notices = [];
  let currentQuote = { latest: 1480, changePct: -1.3, quoteAt: "2026-12-15T07:00:00.000Z" }; // yesterday 15:00 CST, no quoteDate
  const watcher = createNoteWatcher({
    getQuote: async () => ({ quote: currentQuote }),
    notify: msg => notices.push(msg),
    inSession: () => true,
    now: () => clock,
    setTimer: () => 1,
    clearTimer: () => {}
  });
  watcher.sync({
    items: [{ id: "n1", code: "600519", name: "贵州茅台", secid: "1.600519", condition: { field: "latest", op: "lte", value: 1500 } }]
  });
  await watcher.tick();
  assert.equal(notices.length, 0, "prior-day quoteAt without quoteDate must not fire today's note condition");

  // Bare Beijing time string from yesterday also skipped
  currentQuote = { latest: 1480, changePct: -1.3, quoteAt: "2026-12-15 15:00:00" };
  await watcher.tick();
  assert.equal(notices.length, 0);

  // Fuyao pre-first-tick fallback (quoteAtIsTradeTime: false, volume: 0) during [09:15, 09:35) skipped
  currentQuote = { latest: 1480, changePct: -1.3, quoteAt: new Date(clock).toISOString(), quoteAtIsTradeTime: false, volume: 0 };
  await watcher.tick();
  assert.equal(notices.length, 0);

  // Once today's real trade arrives, condition fires
  currentQuote = { latest: 1480, changePct: -1.3, quoteAt: new Date(clock).toISOString(), quoteAtIsTradeTime: true, volume: 120 };
  await watcher.tick();
  assert.equal(notices.length, 1);

  // 2) stockMonitorRules suspended filter
  const { evaluateStockMonitor } = require("../src/stockMonitorRules.ts");
  const rule = {
    enabled: true,
    mode: "any",
    cooldownMinutes: 5,
    conditions: [
      { id: "c1", field: "turnover", operator: "lte", value: 1 },
      { id: "c2", field: "changePct", operator: "lte", value: 0 }
    ]
  };
  const nowIso = new Date(clock).toISOString();
  for (const suspendedPatch of [{ suspended: true }, { tradeStatus: "suspended" }]) {
    const evalRes = evaluateStockMonitor(
      rule,
      {
        quote: { code: "600000", latest: 10, changePct: 0, turnover: 0, amount: 0, source: "eastmoney", ...suspendedPatch },
        updatedAt: nowIso,
        actualProvider: "eastmoney"
      },
      undefined,
      clock
    );
    assert.equal(evalRes.shouldAlert, false);
    assert.equal(evalRes.status, "unavailable");
    assert.equal(evalRes.detail, "停牌中，暂停条件判断");
  }

  // 3) useStockMonitors isBeijingTradingSession boundaries & bgTimer one-shot exit poll + useTToolbox exit poll
  const monitorsMod = require("../src/useStockMonitors.ts");
  assert.equal(monitorsMod.isBeijingTradingSession(cn("2026-12-16T09:24:00")), false);
  assert.equal(monitorsMod.isBeijingTradingSession(cn("2026-12-16T09:25:00")), true);
  assert.equal(monitorsMod.isBeijingTradingSession(cn("2026-12-16T11:29:00")), true);
  assert.equal(monitorsMod.isBeijingTradingSession(cn("2026-12-16T11:30:00")), false);
  assert.equal(monitorsMod.isBeijingTradingSession(cn("2026-12-16T13:00:00")), true);
  assert.equal(monitorsMod.isBeijingTradingSession(cn("2026-12-16T14:59:00")), true);
  assert.equal(monitorsMod.isBeijingTradingSession(cn("2026-12-16T15:00:00")), false);
  assert.equal(monitorsMod.isBeijingTradingSession(cn("2026-10-05T10:00:00")), false);

  const { createHookHarness } = require("../qa/research-hook-harness.cjs");
  const { resetSafeStorageCache } = require("../src/safeStorage.ts");
  const { useTToolbox } = require("../src/features/t-assistant/useTToolbox.ts");
  const prevWindow = global.window;
  const prevDocument = global.document;
  const prevNavigator = global.navigator;

  t.mock.timers.enable({ apis: ["Date"], now: cn("2026-12-16T14:59:50") });
  try {
    const store = new Map([[
      monitorsMod.STOCK_MONITOR_STORAGE_KEY,
      JSON.stringify({
        configs: { "600000": { enabled: true, mode: "all", cooldownMinutes: 5, conditions: [{ id: "p", field: "latest", operator: "gte", value: 12 }] } },
        alerts: []
      })
    ]]);
    const intervals = [];
    let quotePolls = 0;
    let chartLoads = 0;
    const docListeners = new Map();
    global.document = {
      hidden: true,
      addEventListener: (ev, fn) => docListeners.set(ev, fn),
      removeEventListener: (ev) => docListeners.delete(ev)
    };
    Object.defineProperty(global, "navigator", { value: { onLine: true }, configurable: true });
    global.window = {
      localStorage: {
        getItem: k => store.get(k) ?? null,
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: k => store.delete(k)
      },
      setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
      clearInterval: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      stockApi: {
        notify: () => {},
        getQuoteSnapshot: async () => {
          quotePolls += 1;
          return { quote: { latest: 10, source: "eastmoney" }, updatedAt: new Date().toISOString(), actualProvider: "eastmoney" };
        },
        getChart: async () => {
          chartLoads += 1;
          return { bars: [{ date: "2026-12-16 15:00", open: 10, high: 10.2, low: 9.9, close: 10.1, volume: 1000 }] };
        }
      }
    };
    resetSafeStorageCache();

    const monitorHarness = createHookHarness(() =>
      monitorsMod.default({ items: [{ code: "600000", name: "浦发银行", secid: "1.600000" }], live: true, refreshSeconds: 5 })
    );
    monitorHarness.render();
    assert.ok(docListeners.has("visibilitychange"), "startVisibleInterval should register visibilitychange for resumeOnVisible");
    const bgInterval = intervals.find(entry => entry.ms === 15_000);
    assert.ok(bgInterval, "background 15s monitor timer should be registered");
    const pollsBeforeClose = quotePolls;

    // Cross 15:00:00 -> one-shot exit-transition poll fires once, then subsequent off-session ticks stay silent
    t.mock.timers.tick(15_000); // 15:00:05
    bgInterval.fn();
    await monitorHarness.flush();
    assert.equal(quotePolls, pollsBeforeClose + 1, "15:00:05 exit transition must poll closing print once");

    t.mock.timers.tick(15_000); // 15:00:20
    bgInterval.fn();
    await monitorHarness.flush();
    assert.equal(quotePolls, pollsBeforeClose + 1, "subsequent off-session background ticks must not poll");
    monitorHarness.dispose();

    // Verify useTToolbox exit-transition load across 15:00
    t.mock.timers.reset();
    t.mock.timers.enable({ apis: ["Date"], now: cn("2026-12-16T14:59:45") });
    intervals.length = 0;
    global.document.hidden = false;
    const toolboxHarness = createHookHarness(() =>
      useTToolbox({ code: "600000", name: "浦发银行", secid: "1.600000" }, "101", "front", true)
    );
    toolboxHarness.render();
    await toolboxHarness.flush();
    const initialLoads = chartLoads;
    assert.equal(initialLoads, 1);
    const toolboxInterval = intervals.find(entry => entry.ms === 30_000);
    assert.ok(toolboxInterval);

    t.mock.timers.tick(30_000); // 15:00:15 -> outside session, wasInSessionRef was true -> 1 final load!
    toolboxInterval.fn();
    await toolboxHarness.flush();
    assert.equal(chartLoads, initialLoads + 1, "crossing 15:00 must run one final load() for closing candle");

    t.mock.timers.tick(30_000); // 15:00:45 -> remains outside session -> 0 extra loads
    toolboxInterval.fn();
    await toolboxHarness.flush();
    assert.equal(chartLoads, initialLoads + 1);
    toolboxHarness.dispose();
  } finally {
    resetSafeStorageCache();
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document; else global.document = prevDocument;
    if (prevNavigator === undefined) delete global.navigator;
    else Object.defineProperty(global, "navigator", { value: prevNavigator, configurable: true });
  }
});

test("Task 5: alert-rules scheduled morning run skips market_light, labels D-1 catch-up bar date, and retries at 15:10 until today's D bar arrives", async () => {
  const makeBars = (lastDate, closes) =>
    closes.map((close, i, arr) => ({
      date: new Date(Date.parse(`${lastDate}T00:00:00Z`) - (arr.length - 1 - i) * 86_400_000).toISOString().slice(0, 10),
      close,
      high: close * 1.01,
      low: close * 0.99
    }));

  let state = null;
  let clock = cn("2026-12-16T09:05:00"); // Wednesday morning pre-open
  let boardCalls = 0;
  const notices = [];
  let currentBars = makeBars("2026-12-15", [...Array(25).fill(10), 9.8, 10.6]);

  const hub = createAlertRules({
    store: { read: () => state && structuredClone(state), write: v => { state = structuredClone(v); } },
    loadBars: async () => currentBars,
    loadTargets: async () => ({ watchlist: [], holdings: [] }),
    loadBoard: async () => {
      boardCalls += 1;
      return { tradingDate: "2026-12-15", indices: [{ code: "000001", changePct: -2 }], totals: { up: 500, down: 4500 } };
    },
    notify: n => notices.push(n),
    now: () => clock
  });

  hub.saveRule({ type: "market_light", params: { statuses: ["red"] } });
  hub.saveRule({ type: "ma_cross", scope: "symbol", code: "600519", name: "贵州茅台", params: { direction: "above", window: 5 } });

  // 1) Scheduled morning catch-up skips market_light before 09:30 and appends （2026-12-15 收盘）
  const morningScheduled = await hub.run({ scheduled: true });
  assert.equal(boardCalls, 0, "scheduled morning <09:30 run must skip market_light");
  assert.equal(morningScheduled.triggered, 1);
  assert.match(notices[0].body, /贵州茅台：.*（2026-12-15 收盘）/);

  // Manual run without scheduled: true still evaluates market_light before 09:30
  await hub.run();
  assert.equal(boardCalls, 1, "manual run() without scheduled:true continues evaluating market_light before 09:30");

  // 2) At 15:10 on trading day 2026-12-16, if upstream daily K-line still ends on D-1 (2026-12-15), scheduled run must NOT stamp lastRunAt
  state.lastRunAt = "2026-12-16T01:05:00.000Z";
  clock = cn("2026-12-16T15:10:00");
  await hub.run({ scheduled: true });
  assert.equal(hub.list().lastRunAt, "2026-12-16T01:05:00.000Z", "stale D-1 bars at 15:10 must not advance lastRunAt");

  // At 15:20 once today's 2026-12-16 D bar arrives, scheduled run advances lastRunAt
  clock = cn("2026-12-16T15:20:00");
  currentBars = makeBars("2026-12-16", [...Array(25).fill(10), 9.8, 10.6, 10.7]);
  await hub.run({ scheduled: true });
  assert.equal(hub.list().lastRunAt, new Date(clock).toISOString());
});

test("Task 6: paper trading closes 90s post-close hindsight window, suppresses T+1/off-session toast spam, avoids off-session localStorage churn, and stops 15s polling after close", async (t) => {
  const { paperEffectiveQuoteIso } = require("../src/features/paper-simulation/paperTradingRules.ts");
  const {
    evaluatePaperExecutionReadiness,
    openPaperPositionFromSignal,
    advancePaperSimulationByQuote
  } = require("../src/features/paper-simulation/paperSimulationEngine.ts");
  const { normalizePaperState } = require("../src/features/paper-simulation/paperSimulationState.ts");
  const { normalizeSettings } = require("../src/domain/settings.ts");
  const { usePaperTrading } = require("../src/features/paper-simulation/usePaperTrading.ts");
  const { PAPER_SIM_STATE_KEY } = require("../src/features/paper-simulation/paperSimulationPersistence.ts");
  const { resetSafeStorageCache } = require("../src/safeStorage.ts");
  const { createHookHarness } = require("../qa/research-hook-harness.cjs");

  // 1) 5 seconds after market close (15:00:05) with frozen 15:00:00 quoteAt -> immediately off-session (no 90s grace window!)
  t.mock.timers.enable({ apis: ["Date"], now: cn("2026-12-16T15:00:05") });
  const settings = normalizeSettings({ minExecutionRatePercent: 40, slippageBps: 0 });
  const postClosePayload = {
    security: { code: "600519", secid: "1.600519", name: "贵州茅台", assetType: "stock" },
    updatedAt: "2026-12-16T15:00:05+08:00",
    quote: {
      name: "贵州茅台", latest: 100, preClose: 100, high: 101, low: 99,
      volume: 500000, amount: 5e8, turnover: 2.0, changePct: 0,
      quoteAt: "2026-12-16T15:00:00+08:00"
    },
    analysis: {
      tradePlan: { signal: "BUY", positionSizePercent: 20, stopLossDistancePercent: 5, stopLossPrice: 95, takeProfitPrice: 112, executionFillRatePercent: 98 },
      qualityIndex: 85,
      historicalEdge: 10,
      strategyResults: [],
      risks: []
    },
    history: []
  };

  assert.equal(paperEffectiveQuoteIso(postClosePayload), "2026-12-16T15:00:05+08:00");
  const emptyAccount = normalizePaperState({ initialCapital: 100000, cash: 100000 });
  const readiness = evaluatePaperExecutionReadiness(emptyAccount, postClosePayload, settings);
  assert.equal(readiness.level, "block");
  assert.ok(readiness.reasons.some(r => /非交易时段/.test(r)));

  const openAttempt = openPaperPositionFromSignal(emptyAccount, postClosePayload, settings);
  assert.equal(openAttempt.changed, false);
  assert.match(openAttempt.message, /非交易时段/);

  // 2) Repeated off-session advancePaperSimulationByQuote polls with only updatedAt advancing do NOT dirty state
  const firstOffSession = advancePaperSimulationByQuote(
    normalizePaperState({
      initialCapital: 100000,
      cash: 90000,
      lastTradeDate: "2026-12-16",
      openPositions: [{
        id: "p1", code: "600519", name: "贵州茅台", shares: 100,
        entryPrice: 100, latestPrice: 100, stopPrice: 95, takePrice: 115,
        holdingBars: 1, lastHoldingBarDate: "2026-12-16", highWaterMark: 100,
        openedAt: "2026-12-15T02:00:00.000Z",
        quoteDate: "2026-12-16", quoteAt: "2026-12-16T14:59:50+08:00",
        quoteName: "贵州茅台", quoteVolume: 500000, quotePreClose: 100,
        lastObservedClose: 100, lastObservedCloseDate: "2026-12-16"
      }]
    }),
    postClosePayload,
    settings
  );
  const secondOffSession = advancePaperSimulationByQuote(
    firstOffSession.state,
    { ...postClosePayload, updatedAt: "2026-12-16T15:00:20+08:00" },
    settings
  );
  assert.equal(secondOffSession.changed, false, "repeated off-session poll with only updatedAt advancing must not dirty state");

  // 3) usePaperTrading: T+1 position poll emits ZERO toast spam, and 15s interval stops after 1 exit-transition poll
  const prevWindow = global.window;
  const prevDocument = global.document;
  const prevNavigator = global.navigator;
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: cn("2026-12-16T14:59:50") });

  try {
    const initialT1State = normalizePaperState({
      initialCapital: 100000,
      cash: 90000,
      lastTradeDate: "2026-12-16",
      openPositions: [{
        id: "t1-pos", code: "600001", name: "当日新仓", shares: 100,
        entryPrice: 10, latestPrice: 10, stopPrice: 9.8, takePrice: 12,
        holdingBars: 0, lastHoldingBarDate: "2026-12-16", highWaterMark: 10,
        openedAt: "2026-12-16T02:00:00.000Z", // bought TODAY -> T+1 blocked even when price <= stopPrice!
        quoteDate: "2026-12-16", quoteAt: "2026-12-16T14:59:40+08:00",
        quoteName: "当日新仓", quoteVolume: 20000, quotePreClose: 10
      }]
    });
    const store = new Map([[PAPER_SIM_STATE_KEY, JSON.stringify(initialT1State)]]);
    const toasts = [];
    let intervalCb = null;
    let snapshotCalls = 0;
    let setItemCalls = 0;
    global.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
    Object.defineProperty(global, "navigator", { value: { onLine: true }, configurable: true });
    global.window = {
      localStorage: {
        getItem: k => store.get(k) ?? null,
        setItem: (k, v) => { setItemCalls += 1; store.set(k, String(v)); },
        removeItem: k => store.delete(k)
      },
      setInterval: fn => { intervalCb = fn; return 1; },
      clearInterval() {},
      setTimeout: () => 1,
      clearTimeout() {},
      addEventListener() {},
      removeEventListener() {},
      stockApi: {
        getQuoteSnapshot: async () => {
          snapshotCalls += 1;
          return {
            quote: {
              name: "当日新仓", latest: 9.6, preClose: 10, high: 10, low: 9.6,
              volume: 25000, quoteAt: "2026-12-16T14:59:50+08:00"
            },
            actualProvider: "eastmoney",
            updatedAt: new Date().toISOString()
          };
        }
      }
    };
    resetSafeStorageCache();
    const settingsRef = { current: settings };
    const latestAnalysis = { current: null };
    const harness = createHookHarness(() =>
      usePaperTrading({
        payload: null,
        latestAnalysis,
        settings,
        settingsRef,
        settingsLoadState: "ready",
        live: true,
        view: "holdings",
        dashboardMode: "pool",
        askConfirm: async () => true,
        showToast: msg => toasts.push(msg)
      })
    );
    harness.render();
    assert.ok(intervalCb, "15s paper position interval should be registered");

    // In-session poll at 14:59:50: price 9.6 <= stopPrice 9.8, blocked by T+1 -> must NOT toast!
    intervalCb();
    await harness.flush();
    harness.render();
    assert.equal(snapshotCalls, 1);
    assert.deepEqual(toasts, [], "T+1 block during background patrol must not spam showToast");

    // Cross 15:00:00 -> 15:00:05: runs 1 exit-transition poll, still 0 toasts
    t.mock.timers.tick(15_000);
    intervalCb();
    await harness.flush();
    harness.render();
    assert.equal(snapshotCalls, 2, "15:00:05 exit transition runs one closing poll");
    assert.deepEqual(toasts, [], "off-session block must not spam showToast");

    // Subsequent off-session ticks at 15:00:20 and 15:00:35: 0 getQuoteSnapshot calls and 0 localStorage writes!
    const writesAfterExit = setItemCalls;
    t.mock.timers.tick(15_000);
    intervalCb();
    t.mock.timers.tick(15_000);
    intervalCb();
    await harness.flush();
    assert.equal(snapshotCalls, 2, "15s interval must stop polling off-session after exit transition");
    assert.equal(setItemCalls, writesAfterExit, "off-session ticks must not rewrite localStorage");
    harness.dispose();
  } finally {
    resetSafeStorageCache();
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document; else global.document = prevDocument;
    if (prevNavigator === undefined) delete global.navigator;
    else Object.defineProperty(global, "navigator", { value: prevNavigator, configurable: true });
  }
});

test("Task 7: security-analysis skips <15m early-open volume projection, fixes null<1 volumeRatioNormalized, and uses live quote volume over stale caches", (t) => {
  // 1) resolveSessionVolumeFraction returns null for 09:30-09:44 (elapsed < 15), avoiding 12.5x early-open false risk veto
  assert.equal(resolveSessionVolumeFraction("2026-12-16", cn("2026-12-16T09:30:05")), null);
  assert.equal(resolveSessionVolumeFraction("2026-12-16", cn("2026-12-16T09:44:59")), null);
  assert.equal(resolveSessionVolumeFraction("2026-12-16", cn("2026-12-16T09:45:00")), 15 / 240);
  assert.equal(resolveSessionVolumeFraction("2026-12-16", cn("2026-12-16T11:30:00")), 0.5);
  assert.equal(resolveSessionVolumeFraction("2026-12-16", cn("2026-12-16T15:00:00")), 1);

  // Build 30 trading days ending on 2026-12-16
  const makeHistory = (todayVol, todayTurn = 0.2) =>
    Array.from({ length: 30 }, (_, idx) => {
      const date = idx === 29
        ? "2026-12-16"
        : new Date(Date.UTC(2026, 10, 10) + idx * 86_400_000).toISOString().slice(0, 10);
      return {
        date,
        open: 10,
        high: 10.3,
        low: 9.9,
        close: 10.1,
        volume: idx === 29 ? todayVol : 100_000,
        amount: (idx === 29 ? todayVol : 100_000) * 1010,
        turnover: idx === 29 ? todayTurn : 2.0
      };
    });

  // At 09:30:05 with 20,000 lots (20% of 100,000 avg daily volume in first 5s):
  // Old 0.08 floor projected 20,000 / (0.08 * 100,000) = 2.5x -> falsely triggered "成交量超过2倍" risk veto!
  // New behavior: sessionVolumeFraction === null -> volumeRatio === 1, volumeRatioNormalized === false, relativeTurnover === null, no false veto!
  t.mock.timers.enable({ apis: ["Date"], now: cn("2026-12-16T09:30:05") });
  const earlyQuote = {
    code: "600000", name: "样本股", latest: 10.2, open: 10.05, high: 10.25, low: 10.0,
    preClose: 10.0, volume: 20_000, amount: 2.04e7, turnover: 0.4,
    quoteAt: "2026-12-16T09:30:05+08:00"
  };
  const cached8MinHistory = makeHistory(5_000, 0.1);
  Object.defineProperty(cached8MinHistory, "actualAdjustment", { value: 1, enumerable: false });
  const syncedHistory = syncLiveQuoteIntoHistory(cached8MinHistory, earlyQuote);
  assert.equal(cached8MinHistory.at(-1).volume, 5_000, "cached history array must not be mutated in place");
  assert.equal(syncedHistory.actualAdjustment, 1, "non-enumerable actualAdjustment must be preserved");
  assert.equal(syncedHistory.at(-1).close, 10.2);
  assert.equal(syncedHistory.at(-1).volume, 20_000);

  const stale30MinReplay = makeHistory(3_000, 0.06);
  const earlyAnalysis = analyzeHistory({ code: "600000" }, earlyQuote, syncedHistory, null, null, [], stale30MinReplay);
  assert.equal(earlyAnalysis.sessionVolumeFraction, null);
  assert.equal(earlyAnalysis.volumeRatioNormalized, false, "null < 1 must NOT coerce to volumeRatioNormalized: true");
  assert.equal(earlyAnalysis.volumeRatio, 1);
  assert.equal(earlyAnalysis.relativeTurnover, null);
  const earlyRiskVeto = strategyDefinitionsFor(earlyAnalysis, earlyQuote).find(s => s.id === "riskVeto");
  assert.equal(earlyRiskVeto.matched, true, "09:30:05 opening prints must not trip false 成交量超过2倍 risk veto");

  // 2) At 11:30 (half-day, sessionVolumeFraction === 0.5):
  // Even when 30-min-cached replayHistory still has stale volume 10,000, live quote.volume = 80,000 gives comparableVolume = 80,000 -> volumeRatio = 80,000 / (0.5 * 100,000) = 1.6x!
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: cn("2026-12-16T11:30:00") });
  const middayQuote = {
    code: "600000", name: "样本股", latest: 10.4, open: 10.05, high: 10.45, low: 10.0,
    preClose: 10.0, volume: 80_000, amount: 8.3e7, turnover: 1.6,
    quoteAt: "2026-12-16T11:29:58+08:00"
  };
  const syncedMidday = syncLiveQuoteIntoHistory(cached8MinHistory, middayQuote);
  const staleMiddayReplay = makeHistory(10_000, 0.2);
  const middayAnalysis = analyzeHistory({ code: "600000" }, middayQuote, syncedMidday, null, null, [], staleMiddayReplay);
  assert.equal(middayAnalysis.sessionVolumeFraction, 0.5);
  assert.equal(middayAnalysis.volumeRatioNormalized, true);
  assert.ok(Math.abs(middayAnalysis.volumeRatio - 1.6) < 1e-9, `expected 1.6x from live quote.volume, got ${middayAnalysis.volumeRatio}`);
  assert.ok(Math.abs(middayAnalysis.relativeTurnover - 1.6) < 1e-9, `expected 1.6x relativeTurnover from live quote.turnover, got ${middayAnalysis.relativeTurnover}`);
});
