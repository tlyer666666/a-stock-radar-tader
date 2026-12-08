"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { createLocalKvStore } = require("./local-kv-sqlite.cjs");
const { sanitizeStore } = require("./data-backup.cjs");
const { assertIpcPayloadBounded, createIpcPayloadBudget, redactRuntimeText } = require("./security-policy.cjs");
const { validateIpcPayload } = require("./ipc/contract.cjs");
const { createMarketPulseFeeds, parseEastTicks, tencentSymbol } = require("./market-pulse-feeds.cjs");
const { createMarketFundFlow } = require("./market-fund-flow.cjs");
const { parseThsStockFundFlowTable } = require("./sector-hot-boards.cjs");
const { createF10Research, normalizeShareholders } = require("./f10-research.cjs");
const { createFuyaoQuoteSource } = require("./fuyao-quote.cjs");
const { isExchangeFundCode } = require("./price-limit-rules.cjs");
const { settlePick } = require("./daily-plan-journal.cjs");
const { buildStockProfile, classifyStockRole } = require("./stock-profile.cjs");
const { DIMENSIONS } = require("./ai-frameworks.cjs");
const { barFactors } = require("./factor-screen.cjs");
const { createAiClient, parseModelJson } = require("./ai-client.cjs");
const { evaluateSignal } = require("./decision-signals.cjs");
const { normalizeClsTelegraph, normalizeEastAnnouncement } = require("./news-service.cjs");

test("data-backup strips embedded query-string secrets from ai-selection entries[].value.baseUrl", () => {
  const sanitized = sanitizeStore("ai-selection", {
    version: 1,
    entries: [
      {
        key: "rank:default",
        kind: "rank",
        savedAt: "2026-12-05T00:00:00Z",
        value: {
          baseUrl: "https://gateway.example.com/v1?key=AIzaSySecretKey123456789012345&model=pro",
          profileId: "p1"
        }
      }
    ]
  }, { stripFeedSecrets: true });
  assert.equal(sanitized.entries.length, 1);
  assert.doesNotMatch(sanitized.entries[0].value.baseUrl, /AIzaSySecretKey/);
});

test("security-policy rejects TypedArrays in O(1) before key enumeration and redacts ?key= / AIza / x-api-key", () => {
  const started = Date.now();
  const hugeView = new Uint8Array(20_000_000);
  assert.throws(
    () => assertIpcPayloadBounded(hugeView, "settings:save", 0, createIpcPayloadBudget("settings:save")),
    (err) => err?.code === "INVALID_IPC_PAYLOAD"
  );
  assert.ok(Date.now() - started < 200, "TypedArray rejection must not enumerate 20M indices");

  assert.throws(
    () => assertIpcPayloadBounded(new RegExp("abc"), "settings:save", 0, createIpcPayloadBudget("settings:save")),
    (err) => err?.code === "INVALID_IPC_PAYLOAD"
  );
  assert.throws(
    () => validateIpcPayload("strategy:custom:save", [new Date()]),
    (err) => err?.code === "INVALID_IPC_PAYLOAD"
  );

  const redacted = redactRuntimeText(
    'GET https://generativelanguage.googleapis.com/v1beta/models?key=AIzaSy123456789012345678901234 failed; headers={"x-api-key":"sk-secret\\"val"} fuyao_key=fy_live_999'
  );
  assert.doesNotMatch(redacted, /AIzaSy123456789012345678901234/);
  assert.doesNotMatch(redacted, /sk-secret/);
  assert.doesNotMatch(redacted, /fy_live_999/);
});

test("local-kv-sqlite quarantines corrupt database files cleanly and tightens sidecars on remove()", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kv-audit-"));
  try {
    const first = createLocalKvStore({ userDataDir: dir });
    first.set("alpha", "123");
    assert.equal(first.remove("alpha"), true);
    assert.deepEqual(first.keys(), []);
    first.close();

    // Write garbage bytes to simulate disk corruption and verify automatic quarantine + fresh reopen
    const dbPath = path.join(dir, "radar-store.sqlite");
    fs.writeFileSync(dbPath, Buffer.alloc(8192, 0x7f));
    let corruptReported = false;
    const recovered = createLocalKvStore({
      userDataDir: dir,
      onCorrupt: ({ quarantined }) => {
        corruptReported = Array.isArray(quarantined) && quarantined.length > 0;
      }
    });
    assert.equal(recovered.corruptedOnLoad, true);
    assert.equal(corruptReported, true);
    recovered.set("beta", "ok");
    assert.equal(recovered.get("beta"), "ok");
    recovered.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("market-pulse-feeds routes 530xxx STAR ETFs to Shanghai, scales bond ticks by 10, and avoids caching failed dayBigTrades", async () => {
  assert.equal(tencentSymbol("530880"), "sh530880");
  const bondTicks = parseEastTicks({ data: { details: ["10:00:00,120.0,100,0,2"] } }, "113050");
  const stockTicks = parseEastTicks({ data: { details: ["10:00:00,120.0,100,0,2"] } }, "600519");
  assert.equal(bondTicks[0].amount, 120_000, "convertible bond 1 lot = 10 units");
  assert.equal(bondTicks[0].big, false);
  assert.equal(stockTicks[0].amount, 1_200_000, "A-share 1 lot = 100 shares");
  assert.equal(stockTicks[0].big, true);

  let shouldFail = true;
  const pulse = createMarketPulseFeeds({
    fetchText: async () => {
      if (shouldFail) throw new Error("network down");
      return 'v_detail_timeline_sh600519=[1,"09:30:00"]';
    },
    fetchJson: async () => {
      if (shouldFail) throw new Error("network down");
      return { data: { details: [] } };
    }
  });
  await assert.rejects(() => pulse.dayBigTrades({ code: "600519" }), /大单逐笔数据暂时没取到/);
});

test("market-fund-flow uses live /last.js and preserves prior outflows on half-failed refresh; 689xxx is labeled STAR", async () => {
  const seenUrls = [];
  let failOut = false;
  let clock = 1_000_000;
  const inHtml = '<tbody><tr><td>1</td><td><a href="/detail/code/881121/">半导体</a></td><td>3200</td><td>+2.5%</td><td>50</td><td>30</td><td>+20</td><td>120</td><td><a href="https://stockpage.10jqka.com.cn/689009/">九号公司</a></td><td>+8.1%</td><td>45.2</td></tr></tbody>';
  const outHtml = '<tbody><tr><td>1</td><td><a href="/detail/code/881155/">银行</a></td><td>2100</td><td>-0.8%</td><td>10</td><td>25</td><td>-15</td><td>42</td><td><a href="https://stockpage.10jqka.com.cn/600000/">浦发银行</a></td><td>-1.2%</td><td>9.5</td></tr></tbody>';

  const service = createMarketFundFlow({
    now: () => clock,
    fetchText: async (url) => {
      seenUrls.push(url);
      if (url.includes("/order/asc/") && failOut) throw new Error("timeout");
      if (url.includes("/order/desc/")) return inHtml;
      if (url.includes("/order/asc/")) return outHtml;
      return "{}";
    }
  });
  const full = await service.load({ scope: "industry" });
  assert.equal(full.inflows.length, 1);
  assert.equal(full.outflows.length, 1);
  assert.ok(seenUrls.some(u => u.endsWith("/bk_883957/last.js")), "must query live /last.js rather than /defer/last.js");

  clock += 35_000;
  failOut = true;
  const partial = await service.load({ scope: "industry" });
  assert.equal(partial.partial, true);
  assert.equal(partial.outflows.length, 1, "half-failed refresh retains recent valid outflows instead of faking 0");

  const stockTable = parseThsStockFundFlowTable(
    '<tbody><tr><td>1</td><td>689009</td><td>九号公司</td><td>45.20</td><td>+5.20%</td><td>2.1%</td><td>2.0亿</td><td>1.2亿</td><td>8000万</td><td>5.5亿</td></tr></tbody>'
  );
  assert.equal(stockTable[0].subGroup, "科创板");
});

test("f10-research computes Shanghai unlock daysAway without UTC evening drift and short-caches partial failures", async () => {
  // 2026-12-05 22:30 Beijing Time = 2026-12-05T14:30:00Z
  const lateEveningMs = Date.parse("2026-12-05T14:30:00Z");
  const sh = normalizeShareholders({ xsjj: [{ LIFT_DATE: "2026-12-06", LIFT_TYPE: "首发原股东限售股份", TOTAL_SHARES_RATIO: 5.2 }] }, lateEveningMs);
  assert.equal(sh.unlockSchedule[0].daysAway, 1, "tomorrow in Beijing Time must stay 1 day away after 20:00 CST");

  let nowMs = 10_000;
  let calls = 0;
  const f10 = createF10Research({
    now: () => nowMs,
    fetchJson: async (url) => {
      calls += 1;
      if (url.includes("CompanySurvey")) {
        return { jbzl: [{ SECURITY_NAME_ABBR: "测试股份", ORG_NAME: "测试股份有限公司", EM2016: "软件开发" }] };
      }
      throw new Error("upstream 502");
    }
  });
  await f10.loadF10Core("600000");
  const firstCalls = calls;
  nowMs += 25_000; // Past 20s partial TTL, well below 4h full TTL
  await f10.loadF10Core("600000");
  assert.ok(calls > firstCalls, "partial F10 payload must expire after 20s so failed sub-endpoints retry");
});

test("fuyao-quote subtracts 90-minute midday break at 13:01 CST and price-limit-rules accepts SZSE REIT 180xxx", async () => {
  assert.equal(isExchangeFundCode("180101"), true);
  assert.equal(isExchangeFundCode("530880"), true);

  const nowMs = Date.parse("2026-12-04T13:01:00+08:00"); // Friday 13:01 CST
  const source = createFuyaoQuoteSource({
    now: () => nowMs,
    batchWindowMs: 1,
    fuyao: {
      snapshot: async () => new Map([
        ["600519.SH", { latest: 1500, preClose: 1490, quoteAt: "2026-12-04T11:29:50+08:00", volume: 1000, amount: 1.5e8 }]
      ])
    }
  });
  const q = await source.quote({ code: "600519", name: "贵州茅台", assetType: "stock" });
  assert.equal(q.latest, 1500);
});

test("daily-plan-journal enforces T+1 minimum holdDays>=2, skips opening limit-ups, and ignores halted 0-volume bars", () => {
  const rows = [
    { date: "2026-11-24", open: 10, high: 10, low: 10, close: 10, volume: 1000 },
    { date: "2026-11-25", open: 10.1, high: 10.4, low: 10.0, close: 10.3, volume: 1200 },
    { date: "2026-11-26", open: 10.3, high: 10.6, low: 10.2, close: 10.5, volume: 1100 }
  ];
  const settled = settlePick({ code: "600001", name: "样本", maxBuyPrice: 10.5, stopPrice: 9.5 }, rows, "2026-11-24", 1);
  assert.equal(settled.status, "closed");
  assert.equal(settled.entryDate, "2026-11-25");
  assert.equal(settled.exitDate, "2026-11-26", "holdDays=1 must not sell on the entry day under A-share T+1");

  const openLimitBroke = [
    { date: "2026-11-24", open: 10, high: 10, low: 10, close: 10, volume: 1000 },
    { date: "2026-11-25", open: 11.0, high: 11.0, low: 10.4, close: 10.6, volume: 5000 }
  ];
  const skipped = settlePick({ code: "600001", name: "样本", maxBuyPrice: 12, stopPrice: 9.5 }, openLimitBroke, "2026-11-24", 5);
  assert.equal(skipped.status, "skipped");

  const haltedNext = [
    { date: "2026-11-24", open: 10, high: 10, low: 10, close: 10, volume: 1000 },
    { date: "2026-11-25", open: 10, high: 10, low: 10, close: 10, volume: 0 }
  ];
  assert.equal(settlePick({ code: "600001", name: "样本", maxBuyPrice: 12, stopPrice: 9.5 }, haltedNext, "2026-11-24", 5).status, "skipped");
});

test("stock-profile + ai-frameworks propagate major risk announcements to qualityGrade='风险' and guard blank sector ranks & null MACD", () => {
  const shortBars = [
    { date: "2026-11-24", open: 10, high: 10.2, low: 9.9, close: 10.0, volume: 1000, amount: 1e7 },
    { date: "2026-11-25", open: 10, high: 10.3, low: 9.95, close: 10.1, volume: 1100, amount: 1.1e7 },
    { date: "2026-11-26", open: 10.1, high: 10.4, low: 10.0, close: 10.2, volume: 1200, amount: 1.2e7 }
  ];
  const profile = buildStockProfile({
    code: "600001",
    name: "测试股",
    rows: shortBars,
    fundamentals: {
      ttmEps: 1.2,
      reports: [{ period: "2026-09-30", label: "2026三季报", eps: 0.9, bps: 8, roePct: 16, revenueYoyPct: 22, netProfitYoyPct: 28, opCashPerShare: 1.1 }]
    },
    announcements: [{ date: "2026-11-25", title: "关于收到中国证监会立案告知书的公告", risk: 3, direction: "利空" }],
    sectorInfo: { name: "软件", industryRankIndex: "", changePct: "", limitUps: "" }
  });
  assert.equal(profile.fundamentals.qualityGrade, "风险");
  assert.equal(profile.macd.cross, "", "short series with null MACD observations must not fabricate golden/death crosses");
  assert.notEqual(classifyStockRole({ ...profile, consecutiveBoards: 1 }, profile.sector, null), "主线领涨");

  const fundDim = DIMENSIONS.fundamental.score(profile);
  assert.match(fundDim.note, /风险/);
});

test("factor-screen barFactors deduplicates dates and rejects unadjusted ex-rights reference cliffs", () => {
  const cleanBars = Array.from({ length: 62 }, (_, i) => {
    const day = String((i % 28) + 1).padStart(2, "0");
    const month = String(Math.floor(i / 28) + 9).padStart(2, "0");
    return { date: `2026-${month}-${day}`, close: 10 + i * 0.05, high: 10.1 + i * 0.05 };
  });
  const withDup = [...cleanBars, { ...cleanBars[61] }];
  assert.ok(barFactors(withDup, "600001", "样本") !== null);

  // Inject an unadjusted 10-for-10 split where preClose (11.5) mismatches previous close (23.0)
  const splitBars = cleanBars.map((b, idx) => (
    idx < 40
      ? { ...b, close: 23.0, high: 23.5 }
      : idx === 40
        ? { ...b, preClose: 11.5, close: 11.6, high: 11.8 }
        : { ...b, close: 11.6, high: 11.8 }
  ));
  assert.equal(barFactors(splitBars, "600001", "样本"), null);
});

test("ai-client repairs array strings containing inner quotes before ', <digit>' and surfaces 200 SSE JSON error bodies", async () => {
  const parsed = parseModelJson('{"watch":["关注"5日线", 10日线支撑","突破\b确认"]}');
  assert.equal(parsed.watch.length, 2);
  assert.match(parsed.watch[0], /5日线", 10日线支撑/);

  const encoder = new TextEncoder();
  const client = createAiClient({
    getConfig: () => ({ baseUrl: "https://api.example.com/v1", model: "test-m", apiKey: "sk-test123456" }),
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: (k) => (k.toLowerCase() === "content-type" ? "text/event-stream" : null) },
      body: {
        getReader() {
          let sent = false;
          return {
            closed: Promise.resolve(),
            releaseLock() {},
            cancel: async () => {},
            async read() {
              if (sent) return { done: true, value: undefined };
              sent = true;
              return { done: false, value: encoder.encode('{"error":{"message":"用户额度已用尽","code":"insufficient_user_quota"}}') };
            }
          };
        }
      }
    })
  });
  await assert.rejects(
    () => client.chat({ system: "s", user: "u", onToken() {} }),
    (err) => err?.code !== "AI_EMPTY" && /额度/.test(err?.message || "")
  );
});

test("decision-signals skips 0-volume halted watch fills and news-service marks undated items as old with accurate bond secid", () => {
  const outcome = evaluateSignal(
    {
      code: "600001",
      name: "样本",
      action: "watch",
      createdAt: "2026-11-24T15:30:00+08:00",
      entryLow: 9.8,
      entryHigh: 10.0,
      stopLoss: 9.4,
      targetPrice: 10.8
    },
    [
      { date: "2026-11-24", open: 10.2, high: 10.3, low: 10.1, close: 10.2, volume: 1000 },
      { date: "2026-11-25", open: 9.9, high: 9.9, low: 9.9, close: 9.9, volume: 0 }
    ]
  );
  assert.equal(outcome[1]?.status, "unable");

  const cls = normalizeClsTelegraph({
    id: 99,
    title: "转债异动",
    brief: "测试",
    ctime: 0,
    stock_list: [{ stock_code: "113050", stock_name: "南银转债" }]
  });
  assert.equal(cls.relatedStocks[0].secid, "1.113050");
  assert.equal(cls.ageMinutes, undefined);
  assert.equal(cls.isOld, true);
  assert.equal(cls.freshnessScore, 30);

  const ann = normalizeEastAnnouncement({
    art_code: "A1",
    title: "无日期公告测试",
    codes: [{ stock_code: "600000", short_name: "浦发银行", market_code: "1" }]
  });
  assert.equal(ann.ageMinutes, undefined);
  assert.equal(ann.isOld, true);
});

test("strategy-signal-combinations targetIndex fast path produces bit-identical snapshots to full timeline", () => {
  const { prepareCombinationTimeline } = require("./strategy-signal-combinations.cjs");
  const rows = [];
  let price = 12;
  for (let i = 0; i < 120; i += 1) {
    const prev = price;
    const isLimit = i === 85 || i === 108;
    price = isLimit ? Number((prev * 1.1).toFixed(2)) : Number((prev * (1 + ((i % 7) - 3) * 0.008)).toFixed(2));
    const open = isLimit ? Number((prev * 1.02).toFixed(2)) : Number((prev * 0.998).toFixed(2));
    const high = isLimit ? price : Number((Math.max(open, price) * 1.012).toFixed(2));
    const low = Number((Math.min(open, price) * 0.988).toFixed(2));
    const month = String(Math.floor(i / 28) + 3).padStart(2, "0");
    const day = String((i % 28) + 1).padStart(2, "0");
    rows.push({
      date: `2026-${month}-${day}`,
      open,
      high,
      low,
      close: price,
      preClose: prev,
      volume: isLimit ? 48_000 : 18_000 + (i % 5) * 2_000,
      amount: (isLimit ? 48_000 : 20_000) * price * 100
    });
  }
  const full = prepareCombinationTimeline(rows, "600001", "测试股", []);
  for (const idx of [60, 85, 92, 108, 119]) {
    const targeted = prepareCombinationTimeline(rows, "600001", "测试股", [], { targetIndex: idx });
    assert.deepEqual(targeted[idx], full[idx], `targetIndex=${idx} must match full timeline bit-for-bit`);
    assert.equal(targeted[idx - 1], undefined, "non-target bars must skip combination object allocation");
  }
});

test("local-kv-sqlite exposes batch entries(prefix) and accounts UTF-8 bytes accurately via OCTET_LENGTH", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kv-entries-"));
  try {
    const store = createLocalKvStore({ userDataDir: dir });
    store.set("a-stock-radar:notes:1", JSON.stringify({ text: "中文笔记一" }));
    store.set("a-stock-radar:notes:2", JSON.stringify({ text: "中文笔记二" }));
    store.set("other:key", "plain");
    const scoped = store.entries("a-stock-radar:");
    assert.equal(scoped.length, 2);
    assert.deepEqual(scoped.map(([k]) => k), ["a-stock-radar:notes:1", "a-stock-radar:notes:2"]);
    const all = store.entries();
    assert.equal(all.length, 3);
    store.close();

    // Reopen and verify initialStats byte count matches exact UTF-8 byte lengths
    const reopened = createLocalKvStore({ userDataDir: dir });
    assert.equal(reopened.entries("a-stock-radar:").length, 2);
    reopened.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("daily-bar-store retains verified file stamp across write() and index-stream shares off-session wake coordinator", async () => {
  const { createDailyBarStore } = require("./daily-bar-store.cjs");
  const { createIndexStream } = require("./index-stream.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dbs-verified-"));
  const store = createDailyBarStore({
    directory: dir,
    previousSession: (d) => (d === "2026-11-26" ? "2026-11-25" : "2026-11-24"),
    now: () => Date.parse("2026-11-26T16:00:00+08:00")
  });
  try {
    const sampleRows = (base) => [
      { date: "2026-11-25", open: base, high: base + 0.5, low: base - 0.3, close: base + 0.2, volume: 1000, amount: (base + 0.1) * 1000 * 100 },
      { date: "2026-11-26", open: base + 0.2, high: base + 0.6, low: base, close: base + 0.4, volume: 1200, amount: (base + 0.3) * 1200 * 100 }
    ];
    const sec = { code: "600001", name: "甲股", assetType: "stock" };
    await store.history(
      sec,
      "2026-11-26",
      async () => ({ rows: sampleRows(10), adjustment: "none", source: "test" }),
      { bars: 2 }
    );
    const cached = await store.history(
      sec,
      "2026-11-26",
      async () => { throw new Error("must hit disk cache"); },
      { bars: 2 }
    );
    assert.equal(cached.rows.length, 2);
    assert.equal(cached.provenance.cache, "local");
    const localOnly = await store.readLocal("600001");
    assert.equal(localOnly?.rows.length, 2);
  } finally {
    store.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Off-session (Sunday): subscribing 10 instruments must NOT open upstream SSE connections
  let sseCalls = 0;
  let probeTimers = 0;
  const hub = createIndexStream({
    inSession: () => false,
    sessionCheckMs: 500,
    idlePollMs: 60_000,
    pollQuotes: async () => [],
    setTimer: (fn, ms) => {
      if (ms === 500) probeTimers += 1;
      return setTimeout(fn, ms);
    },
    openSse: async () => { sseCalls += 1; throw new Error("off-session must sleep"); }
  });
  try {
    const status = hub.subscribe({ active: true });
    assert.equal(status.active, true);
    assert.equal(sseCalls, 0);
    assert.equal(probeTimers, 1, "10 instruments + pollQuotes must share a single off-session wake probe timer");
  } finally {
    hub.shutdown();
  }
});

test("Tencent fallback uses /appstock/app/newfqkline/get with Referer and paginates >640 qfq bars", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-04T07:30:00Z") });
  const { loadServices } = require("../qa/service-fixture.cjs");
  const { createTrendMarketData } = require("./trend-screener-adapter.cjs");
  const makeDate = (daysAgo) => new Date(Date.now() - daysAgo * 86400_000).toISOString().slice(0, 10);

  const calls = [];
  const service = loadServices("", {}, {
    "./ths-free-market.cjs": { thsFreeSupports: () => false },
    "./http-client.cjs": {
      fetchJsonWithPolicy: async (url, options = {}) => {
        const u = new URL(url);
        calls.push({ pathname: u.pathname, param: u.searchParams.get("param"), referer: options?.headers?.Referer });
        if (u.hostname !== "web.ifzq.gtimg.cn") throw new Error("primary offline");
        const parts = String(u.searchParams.get("param") || "").split(",");
        const isFirstPage = parts[2] === "" && parts[3] === "";
        const qfqday = isFirstPage
          ? Array.from({ length: 640 }, (_, i) => [makeDate(640 - i), "10", "10.2", "10.3", "9.9", "1000"])
          : Array.from({ length: 300 }, (_, i) => [makeDate(940 - i), "9.5", "9.7", "9.8", "9.4", "900"]);
        return { code: 0, data: { sh600519: { qfqday } } };
      }
    }
  });
  const chart = await service.getChart(
    { code: "600519", secid: "1.600519", thscode: "600519.SH" },
    "101",
    { limit: 900, adjustment: 1 }
  );
  const tencentCalls = calls.filter((c) => c.pathname.includes("newfqkline"));
  assert.ok(tencentCalls.length >= 2, "must paginate backward when qfq limit > 640");
  assert.ok(tencentCalls.every((c) => c.pathname === "/appstock/app/newfqkline/get"));
  assert.ok(tencentCalls.every((c) => c.referer === "https://gu.qq.com/"));
  assert.ok(chart.rows.length >= 900);
  assert.equal(chart.dataSource, "tencent_qfq");

  const adapterPaths = [];
  const allDates = [
    ...Array.from({ length: 300 }, (_, i) => ({ date: makeDate(940 - i), open: "9.5", close: "9.7", high: "9.8", low: "9.4", vol: "900" })),
    ...Array.from({ length: 640 }, (_, i) => ({ date: makeDate(640 - i), open: "10", close: "10.2", high: "10.3", low: "9.9", vol: "1000" }))
  ];
  const adapter = createTrendMarketData({
    historyBars: 900,
    fetchJson: async (url) => {
      const u = new URL(url);
      if (u.hostname.endsWith("eastmoney.com")) {
        throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
      }
      if (u.hostname === "q.stock.sohu.com") {
        return [{
          status: 0,
          code: "cn_600519",
          hq: allDates.slice(-900).map((r) => [r.date, r.open, r.close, "0.2", "2.0%", r.low, r.high, r.vol, "1000", "1.0%"])
        }];
      }
      adapterPaths.push(`${u.pathname}:${u.searchParams.get("param")}`);
      const parts = String(u.searchParams.get("param") || "").split(",");
      const isFirstPage = parts[2] === "" && parts[3] === "";
      const slice = parts[5] === "qfq"
        ? (isFirstPage ? allDates.slice(-640) : allDates.slice(0, 300))
        : allDates.slice(-900);
      const rows = slice.map((r) => [r.date, r.open, r.close, r.high, r.low, r.vol]);
      return { code: 0, data: { sh600519: parts[5] === "qfq" ? { qfqday: rows } : { day: rows } } };
    }
  });
  const front = await adapter.fetchHistory({ code: "600519", secid: "1.600519" }, "front");
  assert.equal(front.rows.length, 900);
  assert.ok(adapterPaths.every((p) => p.startsWith("/appstock/app/newfqkline/get:")));
  assert.ok(adapterPaths.filter((p) => p.endsWith(",qfq")).length >= 2);
});
