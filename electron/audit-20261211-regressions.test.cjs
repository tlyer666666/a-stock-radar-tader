"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { loadServices } = require("../qa/service-fixture.cjs");
const { registerTypeScript } = require("../qa/register-typescript.cjs");

const PINNED_NOW = Date.parse("2026-12-11T10:30:00+08:00");

test("P0-1 & P1-6 & P1-7 & P1-9 & P2-2: fuyao unadjusted bars preserve missing preClose, fuyao_history counts once, runtime exports live fuyaoApiKeyProvider, finiteOrNull is strict, and 120m Sina bars preserve intraday time", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_NOW });

  let fuyaoHistoryMode = "unadjusted";
  const fakeFuyaoClient = ({ getApiKey }) => ({
    configured: () => Boolean(String(getApiKey?.() || "").trim()),
    dailyHistory: async (_security, { fqt }) => {
      if (fuyaoHistoryMode === "fail") {
        throw Object.assign(new Error("HTTP 502"), { code: "FUYAO_NETWORK" });
      }
      const rows = [
        { date: "2026-12-09", open: 20, high: 20.4, low: 19.8, close: 20.0, volume: 1000, amount: 2_000_000, preClose: null, changePct: null, change: null, turnover: 1.2 },
        // Simulate 10-for-10 split / ex-rights drop without upstream preClose on raw fqt=0 bars
        { date: "2026-12-10", open: 10, high: 10.3, low: 9.9, close: 10.1, volume: 2200, amount: 2_200_000, preClose: null, changePct: null, change: null, turnover: 1.5 }
      ];
      if (Number(fqt) === 1) {
        rows[0] = { ...rows[0], open: 10, high: 10.2, low: 9.9, close: 10.0 };
      }
      return rows;
    },
    snapshot: async () => new Map([["600000.SH", { latest: 10.5, preClose: 10.2, open: 10.25, high: 10.6, low: 10.15, amount: 5e8 }]])
  });

  const sina120Payload = JSON.stringify([
    { day: "2026-12-10 11:30:00", open: "10.00", high: "10.30", low: "9.95", close: "10.20", volume: "100000", amount: "1010000" },
    { day: "2026-12-10 15:00:00", open: "10.20", high: "10.50", low: "10.10", close: "10.45", volume: "120000", amount: "1240000" }
  ]);

  const nestedAppends = new Map([
    [
      path.join(__dirname, "services", "backtest.cjs"),
      "\nmodule.exports.__testHooks = { fuyaoDailyHistory, eastHistory, trendThsLane, finiteOrNull, sinaKline };"
    ]
  ]);

  const services = loadServices(
    "\nmodule.exports.__backtestHooks = _backtest.__testHooks; module.exports.__runtime = _runtime;",
    { Date },
    {
      "./fuyao-client.cjs": {
        ...require("./fuyao-client.cjs"),
        createFuyaoClient: fakeFuyaoClient
      },
      "./ths-free-market.cjs": {
        ...require("./ths-free-market.cjs"),
        thsFreeSupports: () => false
      },
      "./http-client.cjs": {
        fetchWithPolicy: async () => { throw new Error("offline"); },
        fetchJsonWithPolicy: async (url) => {
          if (String(url).includes("CN_MarketDataService.getKLineData") && String(url).includes("scale=120")) {
            return JSON.parse(sina120Payload);
          }
          throw new Error(`offline: ${url}`);
        },
        fetchArrayBufferWithPolicy: async () => { throw new Error("offline"); }
      }
    },
    { nestedAppends }
  );

  try {
    services.configureFuyao({ getApiKey: () => "fy-live-key-123456" });
    assert.equal(services.__runtime.fuyaoApiKeyProvider(), "fy-live-key-123456", "P1-7: runtime must export live fuyaoApiKeyProvider closure");

    // P0-1: unadjusted (fqt=0) must NOT fabricate preClose / changePct across ex-rights boundary
    const rawBars = await services.__backtestHooks.fuyaoDailyHistory({ code: "600519", secid: "1.600519", thscode: "600519.SH" }, { limit: 30, fqt: 0 });
    assert.equal(rawBars.actualAdjustment, 0);
    assert.equal(rawBars[1].preClose ?? null, null, "unadjusted fqt=0 bar must preserve missing preClose");
    assert.equal(rawBars[1].changePct ?? null, null, "unadjusted fqt=0 bar must not fabricate -49.5% changePct");

    const qfqBars = await services.__backtestHooks.fuyaoDailyHistory({ code: "600519", secid: "1.600519", thscode: "600519.SH" }, { limit: 30, fqt: 1 });
    assert.equal(qfqBars.actualAdjustment, 1);
    assert.equal(qfqBars[1].preClose, 10);
    assert.equal(qfqBars[1].changePct, 1);

    // P1-7: testProvider records fuyao health when key matches configured provider
    const probe = await services.testProvider({ provider: "ths", fuyaoApiKey: "fy-live-key-123456" });
    const fuyaoLane = probe.lanes.find(item => item.id === "fuyao");
    assert.equal(fuyaoLane?.ok, true);
    const quoteHealth = services.getMarketSourceHealth().quotes.find(item => item.id === "fuyao");
    assert.equal(quoteHealth?.successCount, 1, "testProvider must update fuyao source health");
    assert.equal(quoteHealth?.failureCount, 0);

    // P1-6: single fuyao_history failure in eastHistory must record failureCount === 1 (not 2 -> circuit open)
    fuyaoHistoryMode = "fail";
    await assert.rejects(() => services.__backtestHooks.eastHistory({ code: "600519", secid: "1.600519", thscode: "600519.SH" }, 30, 1));
    const histHealth = services.getMarketSourceHealth().history.find(item => item.id === "fuyao_history");
    assert.equal(histHealth?.failureCount, 1, "single fuyao failure must not be double-counted");
    assert.equal(Boolean(histHealth?.open), false, "single failure must not trip circuit breaker");

    // P1-9: finiteOrNull rejects whitespace, bare symbols, arrays, and booleans
    for (const invalid of ["", "   ", "%", ",", ",,%", "-", "--", [], {}, true, false, null, undefined]) {
      assert.equal(services.__backtestHooks.finiteOrNull(invalid), null, `finiteOrNull(${JSON.stringify(invalid)}) must be null`);
    }
    assert.equal(services.__backtestHooks.finiteOrNull("1,234.5%"), 1234.5);
    assert.equal(services.__backtestHooks.finiteOrNull(0), 0);

    // P2-2: Sina 120m fallback preserves both 11:30 and 15:00 bars on the same day
    const bars120 = await services.__backtestHooks.sinaKline({ code: "600519", secid: "1.600519" }, "120", 2);
    assert.equal(bars120.length, 2);
    assert.deepEqual(bars120.map(r => r.date), ["2026-12-10 11:30", "2026-12-10 15:00"]);
  } finally {
    await services.shutdownServiceResources();
  }
});

test("P1-2: native-http publicOnly does not reuse keep-alive sockets opened to loopback/private hosts", async (t) => {
  const { fetchNative } = require("./native-http.cjs");
  let hits = 0;
  const srv = http.createServer((_req, res) => {
    hits += 1;
    res.writeHead(200, { "Content-Type": "text/plain", Connection: "keep-alive" });
    res.end("local-ok");
  });
  await new Promise(resolve => srv.listen(0, "127.0.0.1", resolve));
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  const url = `http://localhost:${srv.address().port}/rss.xml`;

  // 1) Non-publicOnly request warms up pooledHttpAgent to localhost
  const warm = await fetchNative(url, {});
  assert.equal(await warm.text(), "local-ok");
  assert.equal(hits, 1);

  // 2) Immediately following publicOnly request to the same origin must NOT reuse the pooled loopback socket
  await assert.rejects(
    () => fetchNative(url, { publicOnly: true }),
    { code: "PUBLIC_IP_REQUIRED" }
  );
  assert.equal(hits, 1);
});

test("P1-3 & P1-4 & P2-6: backup blocks unencrypted cloud writes without consent, reads full localMirror.entries(''), and preserves encrypted aiBaseUrl tokens on restore", async (t) => {
  const backup = require("./data-backup.cjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "astock-audit-bkp-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const cloudDir = path.join(root, "iCloud", "A股雷达备份");
  let savedCfg = { folder: cloudDir, auto: true, keep: 30 };
  const stores = {
    settings: {
      provider: "ths",
      aiBaseUrl: "https://relay.example.com/v1?api_token=secret_relay_param&keywords=keep",
      aiApiKey: "safe:LOCAL_KEY"
    },
    holdings: [{ code: "600519", shares: 200, costPrice: 1450 }]
  };
  const mirrorMap = new Map([
    ["a-stock-radar:notes:v1", "{\"notes\":[\"n1\"]}"],
    ["ai-picks-excluded", "[\"000001\"]"],
    ["astock:display-density:v1", "compact"],
    ["unrelated:key", "ignore"]
  ]);
  let entriesPrefixSeen = null;
  const svc = backup.createBackupService({
    readStore: name => structuredClone(stores[name] ?? null),
    writeStore: (name, value) => { stores[name] = structuredClone(value); },
    readConfig: () => savedCfg,
    writeConfig: next => { savedCfg = structuredClone(next); },
    encryptSecret: v => `enc:${v}`,
    decryptSecret: v => String(v).replace(/^enc:/, ""),
    localMirror: {
      entries: (prefix = "") => {
        entriesPrefixSeen = prefix;
        return [...mirrorMap.entries()].filter(([k]) => k.startsWith(prefix));
      },
      keys: () => [...mirrorMap.keys()],
      get: k => mirrorMap.get(k) ?? null,
      replaceKeys: () => {}
    },
    appVersion: "1.8.2",
    now: () => PINNED_NOW
  });

  // P1-3: unencrypted cloud sync folder rejects both auto and manual run until consent or password
  await assert.rejects(() => svc.run({}, { reason: "auto" }), { code: "BACKUP_CLOUD_PLAINTEXT_BLOCKED" });
  svc.configure({ allowPlaintextCloud: true });
  const plainRes = await svc.run({}, { reason: "auto" });
  assert.equal(entriesPrefixSeen, "", "P1-4: localMirror.entries must query empty prefix so a-stock-radar* keys are included");
  const plainDecoded = await backup.decodeBackup(fs.readFileSync(path.join(cloudDir, plainRes.name), "utf8"));
  assert.deepEqual(Object.keys(plainDecoded.local).sort(), [
    "a-stock-radar:notes:v1",
    "ai-picks-excluded",
    "astock:display-density:v1"
  ]);
  assert.doesNotMatch(plainDecoded.stores.settings.aiBaseUrl, /secret_relay_param/, "unencrypted backup still strips feed secrets");

  // Changing folder resets allowPlaintextCloud; setting password encrypts and preserves aiBaseUrl token across restore
  const cloudDir2 = path.join(root, "OneDrive", "A股雷达备份");
  svc.configure({ folder: cloudDir2 });
  assert.equal(svc.status().allowPlaintextCloud, false);
  await assert.rejects(() => svc.run({}), { code: "BACKUP_CLOUD_PLAINTEXT_BLOCKED" });

  svc.configure({ password: "StrongPassword123" });
  const encRes = await svc.run({});
  stores.settings.aiBaseUrl = "https://old.example.com/v1";
  await svc.restore(encRes.name);
  assert.equal(
    stores.settings.aiBaseUrl,
    "https://relay.example.com/v1?api_token=secret_relay_param&keywords=keep",
    "P2-6: restoring encrypted backup must preserve aiBaseUrl query parameters"
  );
});

test("P1-5: ETF market never returns complete:true with empty items when Sina fallback fails during Eastmoney cooldown", async () => {
  const { createEtfMarket } = require("./etf-market.cjs");
  let clock = PINNED_NOW;
  let eastFails = true;
  const market = createEtfMarket({
    now: () => clock,
    fetchJson: async (url) => {
      if (url.includes("eastmoney.com")) {
        if (eastFails) throw new Error("eastmoney 502");
        return {
          rc: 0,
          data: {
            total: 1,
            diff: [{ f12: "510300", f13: 1, f14: "沪深300ETF", f2: 4.12, f3: 0.8, f5: 1000, f6: 5e8 }]
          }
        };
      }
      if (url.includes("sina.com.cn")) {
        throw new Error("sina socket hang up");
      }
      throw new Error(`unexpected ${url}`);
    }
  });

  // First call trips Eastmoney cooldown and Sina also fails
  const first = await market.load();
  assert.equal(first.items.length, 0);
  assert.equal(first.complete, false);
  assert.ok(first.warnings.length > 0);

  // Within 5m cooldown, Sina fails again -> must still report complete:false and warnings (never silent fake success)
  clock += 35_000;
  const second = await market.load();
  assert.equal(second.items.length, 0);
  assert.equal(second.complete, false);
  assert.ok(second.warnings.some(w => /新浪备用通道/.test(w)));

  // If Eastmoney recovers while Sina is down during cooldown, fallback re-probe recovers items
  eastFails = false;
  clock += 35_000;
  const recovered = await market.load();
  assert.equal(recovered.items.length, 1);
  assert.equal(recovered.complete, true);
});

test("P1-10 & P1-11: daily-bar-store sorts descending upstream rows on cache miss, and decision-signals enforces next-day T+1 target check for ETFs", async (t) => {
  const { createDailyBarStore } = require("./daily-bar-store.cjs");
  const { createTradingCalendar } = require("./trend-trading-calendar.cjs");
  const { evaluateSignal } = require("./decision-signals.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "astock-audit-bars-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const cal = createTradingCalendar();
  const store = createDailyBarStore({ directory: dir, previousSession: cal.previousSession, nextSession: cal.nextSession, maxRows: 2, now: () => PINNED_NOW });
  const descendingRows = [
    { date: "2026-12-10", open: 12, high: 12.5, low: 11.8, close: 12.2, volume: 300, amount: 360000, extraField: "drop-me" },
    { date: "2026-12-09", open: 11, high: 11.5, low: 10.8, close: 11.2, volume: 200, amount: 220000 },
    { date: "2026-12-08", open: 10, high: 10.5, low: 9.8, close: 10.2, volume: 100, amount: 100000 }
  ];
  const miss = await store.history(
    { code: "600519" },
    "2026-12-10",
    async () => ({ rows: descendingRows, adjustment: "none", source: "test" }),
    { bars: 2 }
  );
  const hit = await store.history(
    { code: "600519" },
    "2026-12-10",
    async () => { throw new Error("should hit cache"); },
    { bars: 2 }
  );
  assert.deepEqual(miss.rows.map(r => r.date), ["2026-12-09", "2026-12-10"], "cache miss must return newest ascending rows");
  assert.deepEqual(miss.rows, hit.rows, "cache miss and cache hit must return identical rows");

  // P1-11: ETF limit-buy signal triggered on 2026-12-09 where same-day morning high was 4.30 before dipping to 3.98
  const etfSignal = {
    code: "510300",
    name: "沪深300ETF",
    assetType: "etf",
    createdAt: "2026-12-08T07:30:00.000Z",
    action: "watch",
    entryLow: 3.95,
    entryHigh: 4.00,
    stopLoss: 3.85,
    targetPrice: 4.25,
    referencePrice: 4.10,
    outcomes: {}
  };
  const evalOut = evaluateSignal(etfSignal, [
    { date: "2026-12-08", open: 4.10, high: 4.12, low: 4.08, close: 4.10, volume: 1000 },
    { date: "2026-12-09", open: 4.15, high: 4.30, low: 3.98, close: 4.02, volume: 1500 },
    { date: "2026-12-10", open: 4.02, high: 4.10, low: 4.00, close: 4.08, volume: 1200 },
    { date: "2026-12-11", open: 4.08, high: 4.12, low: 4.04, close: 4.09, volume: 1100 }
  ]);
  assert.equal(evalOut[3].triggered, true);
  assert.equal(evalOut[3].targetHit, false, "same-day high on fill bar must not count as T+0 targetHit for ETF daily bars");
});

test("P2-7 & P2-9 & P2-11: AI provider errors scrub non-sk keys before 160-char slice, big_sell is not counted as buy, master-password IPC enforces strings, and fuse pack context resolves macOS/Linux paths", async () => {
  const { providerFailure } = require("./ai-provider-errors.cjs");
  const { createStockAgentTools } = require("./stock-agent-tools.cjs");
  const { validateIpcPayload } = require("./ipc/contract.cjs");
  const { resolvePackContextFromBinary } = require("./build-runtime-fuses.cjs");

  // P2-7a: custom non-sk API key crossing 160-char truncation boundary is scrubbed before slicing
  const customKey = "customRelayToken9876543210ABCDEF";
  const longPrefix = "Authentication rejected by upstream gateway channel #42 because credential verification failed for key ".padEnd(148, "x");
  const err = providerFailure({
    status: 401,
    bodyText: JSON.stringify({ error: { message: `${longPrefix} ${customKey} please rotate immediately`, code: "invalid_api_key" } }),
    apiKey: customKey
  });
  assert.ok(err);
  assert.equal(err.message.includes("customRelay"), false, "non-sk API key prefix must be scrubbed before 160-char truncation");

  // P2-7b: big_sell / main_sell fallback aggregation in stock-agent-tools
  const tools = createStockAgentTools({
    bigTrades: async () => ({
      items: [
        { side: "big_sell", amount: 500_000 },
        { side: "main_sell", amount: 300_000 },
        { side: "big_buy", amount: 200_000 }
      ]
    })
  }, { now: () => PINNED_NOW });
  const micro = await tools.runTool("shareholder_and_margin", { code: "600519" });
  assert.equal(micro.ok, true);
  assert.equal(micro.data.bigTrades.buyCount, 1);
  assert.equal(micro.data.bigTrades.sellCount, 2);
  assert.equal(micro.data.bigTrades.netWan, -60);
  await tools.shutdown("test-complete");

  // P2-9: master password IPC validators reject non-string fields
  assert.throws(() => validateIpcPayload("security:master-set", [{}]), { code: "INVALID_IPC_PAYLOAD" });
  assert.throws(() => validateIpcPayload("security:master-set", [{ newPassword: 12345678 }]), { code: "INVALID_IPC_PAYLOAD" });
  assert.throws(() => validateIpcPayload("security:master-unlock", [{ password: { bad: 1 } }]), { code: "INVALID_IPC_PAYLOAD" });
  assert.throws(() => validateIpcPayload("security:master-clear", [{}]), { code: "INVALID_IPC_PAYLOAD" });
  assert.doesNotThrow(() => validateIpcPayload("security:master-set", [{ newPassword: "valid-password" }]));
  assert.doesNotThrow(() => validateIpcPayload("security:master-unlock", [{ password: "valid-password" }]));
  assert.doesNotThrow(() => validateIpcPayload("security:master-clear", [{ currentPassword: "valid-password" }]));

  // P2-11: resolvePackContextFromBinary handles macOS .app bundle executable and Linux mixed-case binary
  const macBinary = path.join(path.sep, "builds", "release-builder", "mac-arm64", "A股雷达趋势版.app", "Contents", "MacOS", "A股雷达趋势版");
  const macCtx = resolvePackContextFromBinary(macBinary, "darwin");
  assert.equal(macCtx.appOutDir, path.resolve(path.sep, "builds", "release-builder", "mac-arm64"));
  assert.equal(macCtx.productFilename, "A股雷达趋势版");
  const linuxCtx = resolvePackContextFromBinary(path.join(path.sep, "builds", "linux-unpacked", "AStockRadar"), "linux");
  assert.equal(linuxCtx.executableName, "AStockRadar");
});

test("P1-3 & P1-12 & P1-13 & P2-12: frontend TypeScript modules enforce cloud autoBackupDue consent, T+1 lock preservation, monitor lastSampleAt updates, and copilot ack tokens", () => {
  const restoreTs = registerTypeScript();
  try {
    const { autoBackupDue } = require("../src/features/backup/backupClient.ts");
    const { configBeforeRolledTradesForDate } = require("../src/features/t-assistant/tStore.ts");
    const { settleHoldingsForDay } = require("../src/features/collections/holdingsLedger.ts");
    const { evaluateStockMonitor } = require("../src/stockMonitorRules.ts");
    const { sameRuntimeEvaluation } = require("../src/useStockMonitors.ts");
    const { buildCopilotAlerts, copilotAlertAckKey } = require("../src/copilotBriefing.ts");

    // P1-3: autoBackupDue blocks unencrypted iCloud path without allowPlaintextCloud
    const icloudFolder = "/Users/u/Library/Mobile Documents/com~apple~CloudDocs/A股雷达备份";
    assert.equal(
      autoBackupDue({ auto: true, folder: icloudFolder, lastBackupAt: "", hasPassword: false, allowPlaintextCloud: false }, PINNED_NOW),
      false
    );
    assert.equal(
      autoBackupDue({ auto: true, folder: icloudFolder, lastBackupAt: "", hasPassword: false, allowPlaintextCloud: true }, PINNED_NOW),
      true
    );

    // P1-12: configBeforeRolledTradesForDate keeps same-day T+1 lock while restoring prior-day preRollBase
    const tItem = {
      code: "600519",
      name: "贵州茅台",
      addedAt: "2026-12-10T01:00:00.000Z",
      rolledTradeIds: ["2026-12-10:t1", "2026-12-11:t2"],
      config: { baseShares: 1200, sellableShares: 600, lotShares: 200, costPrice: 1500, targetNetPct: 1.2 }
    };
    const sameDayCfg = configBeforeRolledTradesForDate(
      tItem,
      [{ id: "t2", at: "10:05", side: "buy", price: 1490, shares: 200 }],
      "2026-12-11",
      "2026-12-11"
    );
    assert.equal(sameDayCfg.baseShares, 1000);
    assert.equal(sameDayCfg.sellableShares, 600, "same-day T+1 sellable cap must not be unlocked to preRollBase");

    const priorDayCfg = configBeforeRolledTradesForDate(
      tItem,
      [{ id: "t1", at: "14:10", side: "buy", price: 1480, shares: 200 }],
      "2026-12-10",
      "2026-12-11"
    );
    assert.equal(priorDayCfg.baseShares, 1000);
    assert.equal(priorDayCfg.sellableShares, 1000, "prior trading day opening sellable restores to preRollBase");

    // Refreshed sellableAsOf = today prevents premature T+0 unlock in settleHoldingsForDay
    const settled = settleHoldingsForDay([
      {
        code: "600519",
        name: "贵州茅台",
        secid: "1.600519",
        assetType: "stock",
        shares: 1000,
        sellableShares: 600,
        sellableAsOf: "2026-12-11",
        costPrice: 1495,
        note: "",
        createdAt: "2026-12-01T02:00:00.000Z",
        updatedAt: "2026-12-11T02:30:00.000Z"
      }
    ], "2026-12-11");
    assert.equal(settled.changed, false);
    assert.equal(settled.items[0].sellableShares, 600);

    // P1-13: sameRuntimeEvaluation detects lastSampleAt advances across sideways quotes so out-of-order samples are rejected
    const rule = {
      enabled: true,
      mode: "any",
      cooldownMinutes: 15,
      conditions: [{ id: "c1", field: "latest", operator: "gte", value: 11 }]
    };
    const e1 = evaluateStockMonitor(rule, { updatedAt: "2026-12-11T02:29:10.000Z", quote: { latest: 10.5, quoteAt: "2026-12-11T02:29:10.000Z" } }, undefined, PINNED_NOW);
    const e2 = evaluateStockMonitor(rule, { updatedAt: "2026-12-11T02:29:30.000Z", quote: { latest: 10.5, quoteAt: "2026-12-11T02:29:30.000Z" } }, e1.runtime, PINNED_NOW);
    const e3 = evaluateStockMonitor(rule, { updatedAt: "2026-12-11T02:29:50.000Z", quote: { latest: 10.5, quoteAt: "2026-12-11T02:29:50.000Z" } }, e2.runtime, PINNED_NOW);
    assert.equal(sameRuntimeEvaluation(e2, e3), false, "sameRuntimeEvaluation must detect advancing lastSampleAt");
    assert.notEqual(e2.runtime.lastSampleAt, e3.runtime.lastSampleAt);
    // Out-of-order delayed spike from 02:29:40 must NOT trigger alert when e3.runtime (02:29:50) was persisted
    const delayedSpike = evaluateStockMonitor(rule, { updatedAt: "2026-12-11T02:29:55.000Z", quote: { latest: 11.5, quoteAt: "2026-12-11T02:29:40.000Z" } }, e3.runtime, PINNED_NOW);
    assert.equal(delayedSpike.shouldAlert, false, "out-of-order delayed sample must be ignored once latest lastSampleAt is retained");

    // P2-12: copilotAlertAckKey differentiates escalated paper risk and recurring note timestamps
    const warnAlert = buildCopilotAlerts({ paperSummary: { portfolioKillWarning: true } })[0];
    const killAlert = buildCopilotAlerts({ paperSummary: { portfolioKill: true } })[0];
    assert.equal(warnAlert.id, "risk:paper");
    assert.equal(killAlert.id, "risk:paper");
    assert.notEqual(copilotAlertAckKey(warnAlert), copilotAlertAckKey(killAlert));
  } finally {
    restoreTs?.();
  }
});
