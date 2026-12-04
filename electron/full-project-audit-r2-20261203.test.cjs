"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { registerTypeScript } = require("../qa/register-typescript.cjs");

const restoreTs = registerTypeScript();
test.after(restoreTs);

const {
  buildSectorStrengthFromData,
  parseThsPublicSectorTable,
  normalizeEastSectorMembers
} = require("./services/sectors.cjs");
const { chartAdjustment } = require("./services/quotes-and-charts.cjs");
const { createMarketPulseFeeds } = require("./market-pulse-feeds.cjs");
const { createBeijingSectorSource } = require("./ths-beijing.cjs");
const { mergeThsAndEastmoneyLimitPool } = require("./services/limit-pool.cjs");
const { buildReport: buildEtfRotationReport } = require("./etf-rotation.cjs");
const { summarizeAnomalies } = require("./market-anomalies.cjs");
const { summarizeGlobal } = require("./global-market.cjs");
const { createLimitSealStream } = require("./limit-seal-stream.cjs");
const { createBackupService } = require("./data-backup.cjs");
const { createLocalSecretStorage } = require("./local-secret-storage.cjs");
const { marketLight, createAlertRules } = require("./alert-rules.cjs");
const { createIntervalReminderScheduler } = require("./note-watch.cjs");
const { createStockAgentTools } = require("./stock-agent-tools.cjs");
const { settleScore } = require("./ai-frameworks.cjs");
const { cleanRows, summarizeFundamentals } = require("./stock-profile.cjs");
const { simulateStrategyPortfolio } = require("./portfolio-backtest.cjs");

test("[Wave 1] sectors persistence fallback, free-tier cacheable partial, THS blank cells, IPO limit-up, quotes adjustment", () => {
  // 1. THS daily history without changePct computes 5-day persistence from close/prevClose (1.0, not 0!) and free source with >=6 bars is cacheable (partial: false)
  const history = [100, 102, 104, 106, 108, 110].map((close, i) => ({
    date: `2026-11-${String(10 + i).padStart(2, "0")}`,
    open: close - 1,
    high: close + 1,
    low: close - 1,
    close,
    volume: 1000,
    amount: 1e8
  }));
  const strength = buildSectorStrengthFromData({
    sector: { code: "881101", name: "半导体", secid: "" },
    members: [{ code: "600001", name: "测试", changePct: 3, turnover: 2, amount: 1e8, isLimitUp: false }],
    history,
    benchmark: history.map(b => ({ ...b, close: 100 })),
    context: { marketBreadth: 0.5, marketAverageReturn: 0.5 },
    source: "同花顺官方行情"
  });
  assert.equal(strength.persistence, 1);
  assert.equal(strength.partial, false);

  // 2. parseThsPublicSectorTable does NOT coerce blank/"暂无" cells to 0
  const html = `<table class="m-pager-table"><tr><td>1</td><td><a href="/thshy/detail/code/881101/">半导体</a></td><td>2.50%</td><td>暂无</td><td></td><td>--</td><td>10</td><td>5</td></tr></table>`;
  const parsed = parseThsPublicSectorTable(html);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].changePct, 2.5);
  assert.equal(parsed[0].amount, null);
  assert.equal(parsed[0].netInflow, null);
  assert.equal(parsed[0].volumeHands, null);
  assert.equal(parsed[0].averagePrice, null);

  // 3. IPO N/C stock is NOT falsely flagged limit-up in normalizeEastSectorMembers
  const eastMembers = normalizeEastSectorMembers([
    { f12: "600999", f14: "N新股", f2: 11.0, f18: 10.0, f3: 10.0, f8: 20, f6: 1e8 }
  ]);
  assert.equal(eastMembers[0].isLimitUp, false);

  // 4. chartAdjustment(null / "") stays 前复权 (1), never 不复权 (0)
  assert.equal(chartAdjustment(null).value, 1);
  assert.equal(chartAdjustment("").value, 1);
  assert.equal(chartAdjustment(false).value, 1);
  assert.equal(chartAdjustment(0).value, 0);
  assert.equal(chartAdjustment("none").value, 0);
});

test("[Wave 1] market-pulse-feeds shared flight abort isolation, SSE 50/52 symbols, limit-pool, etf-rotation, anomalies, seal-stream, global-market", async () => {
  // 1. Caller 1 aborting does NOT kill Caller 2 on shared flight; SSE 508000 maps to sh508000
  let releaseFetch;
  const urls = [];
  const feeds = createMarketPulseFeeds({
    fetchJson: async (url) => {
      urls.push(url);
      if (url.includes("hot_list")) {
        await new Promise(resolve => { releaseFetch = resolve; });
        return { data: { stock_list: [{ order: 1, code: "600519", name: "贵州茅台", rise_and_fall: 2.1, rate: 90, hot_rank_chg: 1 }] } };
      }
      return { data: { details: [] } };
    },
    fetchText: async (url) => {
      urls.push(url);
      if (url.includes("qt.gtimg.cn")) return `v_sh508000="1~测试REIT~508000~3.20~3.10~3.15~100~60~40~3.20~10~3.19~10~3.18~10~3.17~10~3.16~10~3.21~10~3.22~10~3.23~10~3.24~10~3.25~10~20261203143000~0.10~3.23~3.25~3.15~0~0~0~0~0~0";`;
      return "";
    }
  });
  const c1 = new AbortController();
  const c2 = new AbortController();
  const p1 = feeds.hotList({ period: "hour", signal: c1.signal });
  const p2 = feeds.hotList({ period: "hour", signal: c2.signal });
  c1.abort(new Error("caller1 cancelled"));
  await assert.rejects(() => p1, /caller1 cancelled/);
  releaseFetch();
  const res2 = await p2;
  assert.equal(res2.items[0].code, "600519");

  const tape = await feeds.stockTape({ code: "508000" });
  assert.equal(tape.code, "508000");
  assert.ok(urls.some(u => u.includes("q=sh508000")));

  // 2. destructured load({ forceRefresh: true }) while non-forced load is pending works without `this`
  let releaseBse;
  const bse = createBeijingSectorSource({
    readUniverse: async () => {
      if (!releaseBse) await new Promise(r => { releaseBse = r; });
      return { complete: true, total: 1, members: [{ code: "920001", name: "测试北交", symbol: "bj920001" }], source: "mock", sourceUrl: "https://example.test", fetchedAt: "2026-12-03T02:00:00Z" };
    },
    readBatch: async () => new Map([["920001", { latest: 10, changePct: 1, quoteAt: "2026-12-03 14:30:00", quoteDate: "2026-12-03", source: "腾讯行情" }]]),
    readQuote: async () => { throw new Error("unused"); },
    fallbackRoster: { complete: true, total: 1, members: [{ code: "920001", name: "测试北交", symbol: "bj920001" }] }
  });
  const { load } = bse;
  const pNormal = load({ forceRefresh: false });
  const pForced = load({ forceRefresh: true });
  await Promise.resolve();
  releaseBse();
  const [snap1, snap2] = await Promise.all([pNormal, pForced]);
  assert.equal(snap1.members.length, 1);
  assert.equal(snap2.members.length, 1);

  // 3. mergeThsAndEastmoneyLimitPool rejects empty strings & preserves serverTradingDate & normalizes zero seal
  const mergedPool = mergeThsAndEastmoneyLimitPool(
    { date: "2026-12-03", serverTradingDate: "", pool: [{ code: "600001", name: "甲", consecutiveBoards: 3, openBoardCount: 1, sealedAmount: 1e7, floatMarketCap: 1e9 }] },
    { date: "2026-12-03", serverTradingDate: "2026-12-03", pool: [
      { code: "600001", name: "甲", consecutiveBoards: "", openBoardCount: " ", sealedAmount: 0, floatMarketCap: 1e9 },
      { code: "600002", name: "乙", consecutiveBoards: 1, openBoardCount: 0, sealedAmount: 0, floatMarketCap: 1e9 }
    ] }
  );
  assert.equal(mergedPool.serverTradingDate, "2026-12-03");
  assert.equal(mergedPool.pool[0].consecutiveBoards, 3);
  assert.equal(mergedPool.pool[0].openBoardCount, 1);
  assert.equal(mergedPool.pool[1].sealedAmount, null);
  assert.equal(mergedPool.pool[1].sealFloatRatio, null);

  // 4. etf-rotation 352-day span (0.96y rounding to 1.0) stays short (performance: null)
  const etfDates = Array.from({ length: 240 }, (_, i) => {
    const d = new Date(Date.UTC(2025, 0, 1 + Math.round(i * 1.47)));
    return d.toISOString().slice(0, 10);
  }).filter((v, i, a) => i === 0 || v > a[i - 1]);
  const etfSeries = {
    "510300": etfDates.map((date, i) => ({ date, open: 3 + i * 0.002, close: 3 + i * 0.002 })),
    "510500": etfDates.map((date, i) => ({ date, open: 5 + i * 0.003, close: 5 + i * 0.003 })),
    "511010": etfDates.map((date) => ({ date, open: 100, close: 100 }))
  };
  const rot = buildEtfRotationReport(etfSeries, {
    pool: [{ code: "510300", name: "沪深300" }, { code: "510500", name: "中证500" }],
    safe: { code: "511010", name: "国债" },
    lookback: 20, topN: 1, rebalance: "monthly"
  });
  assert.equal(rot.performance, null);

  // 5. summarizeAnomalies with missing tc falls back to items.length (not 0)
  const anomSummary = summarizeAnomalies([{ code: "600001", category: "surge", tone: "up", amount: 0 }], null);
  assert.equal(anomSummary.counts.marketTotal, 1);

  // 6. global-market null CNH changePct does NOT append "（持平）"
  const globalText = summarizeGlobal([{ name: "美元兑离岸人民币", latest: 7.25, changePct: null }]);
  assert.equal(globalText, "离岸人民币 7.25");

  // 7. limit-seal-stream downSealed sell-queue does NOT pollute buy-queue peak on 地天板
  let tNow = Date.parse("2026-12-03T02:00:00Z");
  const ticks = [
    new Map([["600001", { name: "地天板", latest: 9.0, limitUp: 11.0, limitDown: 9.0, changePct: -10, high: 9.5, bids: [], asks: [{ price: 9.0, volumeLots: 500000 }], quoteDate: "2026-12-03", quoteAt: "2026-12-03T02:00:00Z" }]]),
    new Map([["600001", { name: "地天板", latest: 11.0, limitUp: 11.0, limitDown: 9.0, changePct: 10, high: 11.0, bids: [{ price: 11.0, volumeLots: 100000 }], asks: [], quoteDate: "2026-12-03", quoteAt: "2026-12-03T02:02:00Z" }]])
  ];
  let pollIdx = 0;
  const emitted = [];
  const stream = createLimitSealStream({
    readSeals: async () => ({ quotes: ticks[Math.min(pollIdx++, ticks.length - 1)] }),
    emit: ev => emitted.push(ev),
    now: () => tNow,
    inSession: () => true,
    isTradingDate: () => true,
    pollMs: 10,
    idlePollMs: 10
  });
  stream.subscribe({ owner: "detail:600001", codes: ["600001"] });
  await new Promise(r => setTimeout(r, 40));
  stream.shutdown();
  const sealedItem = emitted.flatMap(e => e.items).find(i => i.status === "sealed");
  assert.ok(sealedItem, "should emit sealed buy-side state");
  assert.equal(sealedItem.peakAmount, sealedItem.sealAmount);
  assert.equal(sealedItem.fromPeakPct, 0);
});

test("[Wave 2] data-backup keep:null / numeric sort / quota check, secret-storage race, alert-rules, note-watch, agent-tools, frameworks, profile, portfolio", async () => {
  // 1. data-backup: keep:null never clamps to 3; same-second -10/-2/-1/.json sorts newest-first; prepareRestore rejects >256 keys
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "audit-r2-backup-"));
  test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  let storedCfg = { folder: tmpDir, keep: null };
  const dummyMirror = { keys: () => [], get: () => null, replaceKeys: () => {} };
  const backupSvc = createBackupService({
    readStore: () => ({}),
    writeStore: () => {},
    validateStore: () => true,
    removeStore: () => {},
    readConfig: () => storedCfg,
    writeConfig: v => { storedCfg = v; },
    encryptSecret: v => v,
    decryptSecret: v => v,
    appVersion: "1.7.0",
    localMirror: dummyMirror
  });
  assert.equal(backupSvc.status().keep, 30);
  backupSvc.configure({ keep: null });
  assert.equal(backupSvc.status().keep, 30);

  for (const name of [
    "A股雷达备份-20261203-100000.json",
    "A股雷达备份-20261203-100000-1.json",
    "A股雷达备份-20261203-100000-2.json",
    "A股雷达备份-20261203-100000-10.json"
  ]) {
    fs.writeFileSync(path.join(tmpDir, name), "{}");
  }
  assert.deepEqual(
    backupSvc.status().files.map(f => f.name),
    [
      "A股雷达备份-20261203-100000-10.json",
      "A股雷达备份-20261203-100000-2.json",
      "A股雷达备份-20261203-100000-1.json",
      "A股雷达备份-20261203-100000.json"
    ]
  );

  const overQuotaFile = "A股雷达备份-20261203-100001.json";
  const tooManyLocal = Object.fromEntries(Array.from({ length: 260 }, (_, i) => [`a-stock-radar:k${i}`, "v"]));
  fs.writeFileSync(path.join(tmpDir, overQuotaFile), JSON.stringify({
    format: "a-stock-radar-backup", version: 1, createdAt: "2026-12-03T02:00:01Z", appVersion: "1.7.0", encrypted: false,
    stores: {}, local: tooManyLocal
  }));
  await assert.rejects(() => backupSvc.prepareRestore(overQuotaFile, ""), err => err.code === "BACKUP_TOO_LARGE");

  // 2. local-secret-storage: concurrent encryptString during first setMasterPassword stays decryptable
  const keyPath = path.join(tmpDir, "local-secret.key");
  const sec = createLocalSecretStorage({ keyPath });
  const setPromise = sec.setMasterPassword("MasterPass#2026");
  const cipherDuringScrypt = sec.encryptString("concurrent-token");
  await setPromise;
  assert.equal(sec.decryptString(cipherDuringScrypt), "concurrent-token");

  // 3. alert-rules: marketLight handles string changePct without NaN; saveRule clears cooldowns when edited
  const light = marketLight({
    indices: [{ code: "000001", changePct: "1.5" }, { code: "399001", changePct: "1.2" }],
    totals: { up: 4000, down: 1000 }
  });
  assert.equal(light.status, "green");
  assert.ok(Number.isFinite(light.score) && light.score >= 70);

  let alertState = { version: 1, rules: [], history: [], cooldowns: {}, lastRunAt: "" };
  const ar = createAlertRules({
    store: { read: () => alertState, write: s => { alertState = structuredClone(s); } },
    loadBoard: async () => ({ indices: [{ code: "000001", changePct: -3 }], totals: { up: 200, down: 4500 }, tradingDate: "2026-12-03" }),
    now: () => Date.parse("2026-12-03T07:10:00Z")
  });
  const saved = ar.saveRule({ type: "market_light", scope: "market", params: { statuses: ["red"] }, cooldownHours: 72 });
  const ruleId = saved.rules[0].id;
  const firstRun = await ar.run({ onlyMarket: true });
  assert.equal(firstRun.triggered, 1);
  ar.saveRule({ id: ruleId, type: "market_light", scope: "market", params: { statuses: ["red", "yellow"] }, cooldownHours: 0 });
  const secondRun = await ar.run({ onlyMarket: true });
  assert.equal(secondRun.triggered, 1, "editing rule clears stale cooldowns");

  // 4. note-watch: interval scheduler preserves shiftedTo modular phase across background fires
  let wNow = Date.parse("2026-12-03T03:25:00Z"); // 11:25 CST
  const notifList = [];
  const sched = createIntervalReminderScheduler({
    now: () => wNow,
    notify: n => notifList.push(n),
    isTradingDate: () => true,
    setTimer: () => ({ unref() {} }),
    clearTimer: () => {}
  });
  sched.sync({ items: [{ id: "n1", text: "午后盯盘", at: wNow, intervalMinutes: 10, sessionOnly: true }], systemNotify: true });
  assert.equal(notifList.length, 1); // 11:25
  wNow = Date.parse("2026-12-03T05:00:00Z"); // 13:00 CST (shiftedTo)
  sched.tick();
  assert.equal(notifList.length, 2); // 13:00
  wNow = Date.parse("2026-12-03T05:10:00.001Z"); // 13:10:00.001 CST
  sched.tick();
  assert.equal(notifList.length, 3); // 13:10
  // Renderer acknowledges previous nextAt = 13:10 right after 13:10 fired: must NOT fire duplicate
  sched.sync({ items: [{ id: "n1", text: "午后盯盘", at: Date.parse("2026-12-03T05:10:00Z"), intervalMinutes: 10, sessionOnly: true }], systemNotify: true });
  assert.equal(notifList.length, 3);
  sched.stop();

  // 5. stock-agent-tools: shareholder_and_margin maps commissionRatio/outerVolume/innerVolume & full-day summary; intArg & my_portfolio reject null
  let rssHoursSeen = null;
  const tools = createStockAgentTools({
    tape: async () => ({ commissionRatio: 25.5, outerVolume: 12000, innerVolume: 8000 }),
    bigTrades: async () => ({
      trades: Array.from({ length: 40 }, () => ({ side: "buy", amount: 2e6 })),
      summary: { count: 90, bigBuyCount: 30, bigSellCount: 60, bigBuyAmount: 6e7, bigSellAmount: 1.4e8, netBigAmount: -8e7 }
    }),
    rssNews: async ({ hours }) => { rssHoursSeen = hours; return { configured: true, items: [] }; },
    myPortfolio: async () => ({
      ok: true,
      holdings: [{ code: "600519", name: "贵州茅台", shares: 100, costPrice: 1500, weightPct: null }],
      watchlist: [],
      aiCustomStocks: []
    })
  });
  const smRes = await tools.runTool("shareholder_and_margin", { code: "600519" });
  assert.equal(smRes.ok, true);
  assert.equal(smRes.data.tape.buyRatioPct, 25.5);
  assert.equal(smRes.data.tape.outerVol, 12000);
  assert.equal(smRes.data.bigTrades.netWan, -8000);
  await tools.runTool("rss_news", { hours: null });
  assert.equal(rssHoursSeen, 72);
  const pfRes = await tools.runTool("my_portfolio", {});
  assert.equal(pfRes.ok, true);
  assert.equal(pfRes.data.holdings[0].weightPct, 100);

  // 6. ai-frameworks: settleScore(null / "") falls back to evaluation.base (no -15 penalty)
  assert.equal(settleScore(null, { base: 78, cap: null }), 78);
  assert.equal(settleScore("", { base: 78, cap: null }), 78);

  // 7. stock-profile: cleanRows preserves noPriceLimit/isST; -25% earnings crash is "下滑" not "加速"
  const cleaned = cleanRows([{ date: "2026-12-01", open: 10, high: 15, low: 10, close: 15, noPriceLimit: true, isST: false }]);
  assert.equal(cleaned[0].noPriceLimit, true);
  assert.equal(cleaned[0].isST, false);
  const fund = summarizeFundamentals({
    ttmEps: 1.2,
    reports: [
      { period: "2026Q3", netProfitYoyPct: -25, revenueYoyPct: -10, roePct: 8, eps: 0.4, bps: 10 },
      { period: "2026Q2", netProfitYoyPct: -35, revenueYoyPct: -12, roePct: 7, eps: 0.3, bps: 9.8 }
    ]
  }, 20, []);
  assert.equal(fund.profitAccel, "下滑");

  // 8. portfolio-backtest: roundTripCostBps: "" does NOT silently zero trading fees (defaults to standard bps)
  const hist = ["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08", "2026-01-09"].map(date => ({
    date, open: 10, high: 10.2, low: 9.8, close: 10, volume: 10000
  }));
  const pbEmpty = simulateStrategyPortfolio(
    [{ code: "600001", signalDate: "2026-01-05", entryDate: "2026-01-06", exitDate: "2026-01-08", netReturn: 0, roundTripCostBps: "" }],
    { "600001": hist },
    hist,
    { startingCapital: 20000, maxPositions: 1 }
  );
  const entryPoint = pbEmpty.equityCurve.find(p => p.date === "2026-01-06");
  assert.ok(entryPoint && entryPoint.equity < 20000, "empty roundTripCostBps must default to standard costs, not zero");
  assert.throws(() => simulateStrategyPortfolio(
    [{ code: "600001", signalDate: "2026-01-05", entryDate: "2026-01-06", exitDate: "2026-01-08", netReturn: 0, roundTripCostBps: false }],
    { "600001": hist },
    hist,
    { startingCapital: 20000, maxPositions: 1 }
  ), /无效样本成本/);
});

test("[Wave 3 & 4] frontend fixes: 13:00 timeShareSlot, live seal sort, watchlist limitUp>0, drawingReferences 1-bar, normalizeCondition null, mergeObservationPool note, MasterPassword fail-closed", () => {
  const { timeShareSlot } = require("../src/features/market/timeShareModel.ts");
  assert.equal(timeShareSlot("13:00"), 120);

  const { selectLimitUpRows } = require("../src/features/dashboard/limitUpPoolModel.ts");
  const sorted = selectLimitUpRows([
    { code: "600001", name: "炸板股", liveSealStatus: "broken", liveSealLabel: "炸板" },
    { code: "600002", name: "封死股", liveSealStatus: "sealed", liveSealLabel: "封死涨停" }
  ], { query: "", sort: { key: "status", direction: "desc" } });
  assert.equal(sorted.visible[0].code, "600002");

  const { watchQuoteStats } = require("../src/features/collections/watchlistModel.ts");
  const stats = watchQuoteStats(
    [{ code: "600001" }, { code: "600002" }],
    {
      "600001": { latest: 10, changePct: 0, limitUp: 0, tradeStatus: "trading" },
      "600002": { latest: 11, changePct: 10, limitUp: 11, tradeStatus: "suspended" }
    }
  );
  assert.equal(stats.limitUp, 0, "limitUp=0 and suspended stocks must not count as limit-up");

  const { drawingReferences, drawingReferenceStatus } = require("../src/features/t-assistant/tToolboxModel.ts");
  const oneBar = [{ date: "2026-12-03", open: 10, high: 11, low: 9.5, close: 10.5, volume: 1000 }];
  const refs = drawingReferences(oneBar);
  assert.equal(refs.length, 1);
  assert.equal(drawingReferenceStatus(refs, oneBar), "valid");

  const { normalizeCondition } = require("../src/features/notes/notesModel.ts");
  assert.equal(normalizeCondition({ field: "changePct", op: "gte", value: null }), null);
  assert.equal(normalizeCondition({ field: "changePct", op: "gte", value: "" }), null);
  assert.equal(normalizeCondition({ field: "changePct", op: "gte", value: false }), null);

  const { mergeObservationPool } = require("../src/observationPool.ts");
  const merged = mergeObservationPool(
    [{ code: "600519", name: "贵州茅台", favorite: true, autoAdded: false, createdAt: "2026-11-01", note: "我的中线核心仓位" }],
    [{ code: "600519", name: "贵州茅台", limitDate: "2026-12-03", tradingDaysSince: 1 }]
  );
  assert.equal(merged[0].note, "我的中线核心仓位");

  // Source-level locks for fail-closed MasterPasswordUnlockModal & SelectionKline forceRefresh capture
  const mpSrc = fs.readFileSync(path.join(__dirname, "..", "src/components/MasterPasswordUnlockModal.tsx"), "utf8");
  assert.match(mpSrc, /if\s*\(!res\s*\|\|\s*res\.locked\s*!==\s*false\)/);
  const klineSrc = fs.readFileSync(path.join(__dirname, "..", "src/features/strategy-selection/SelectionKline.tsx"), "utf8");
  assert.ok(klineSrc.indexOf("const forceRefresh = pendingForce.current;") < klineSrc.indexOf("setState(old =>"));
});
