"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { DatabaseSync } = require("node:sqlite");

const { buildStockProfile, trendText, summarizeAnnouncements } = require("./stock-profile.cjs");
const { createStockAgentTools } = require("./stock-agent-tools.cjs");
const { runAgentTurn, dedupePrefetchInitialData } = require("./stock-agent.cjs");
const { writeJsonAtomic, writeJsonAtomicAsync, readJsonWithBackup, flushAsyncWrites } = require("./persistence.cjs");
const { createAiService, MAX_CACHE_BYTES, MAX_CACHE_ENTRIES } = require("./ai-service.cjs");
const { createLocalKvStore } = require("./local-kv-sqlite.cjs");
const { createRuntimeLogger, DEFAULT_RUNTIME_LOG_DEDUPE_MS } = require("./runtime-diagnostics.cjs");
const { createLocalSecretStorage, createLocalFirstSecretStorage, hasSystemCiphertext } = require("./local-secret-storage.cjs");
const { migrateLegacyStoredSecrets } = require("./security-policy.cjs");

const PINNED_NOW = Date.parse("2026-12-04T02:30:00.000Z"); // 2026-12-04 10:30 北京时间（周五盘中）
const PINNED_CLOCK = Object.freeze({ text: "2026-12-04 10:30 星期五", session: "盘中（上午）", date: "2026-12-04" });

function makeTradingBars(count = 120, startDate = "2026-06-01") {
  const rows = [];
  let price = 20;
  let ts = Date.parse(`${startDate}T04:00:00.000Z`);
  while (rows.length < count) {
    const d = new Date(ts);
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) {
      const open = price;
      const close = Number((price * (1 + (rows.length % 4 === 0 ? 0.008 : 0.002))).toFixed(2));
      rows.push({
        date: d.toISOString().slice(0, 10),
        open,
        high: Number((Math.max(open, close) * 1.018).toFixed(2)),
        low: Number((Math.min(open, close) * 0.985).toFixed(2)),
        close,
        volume: 150000 + rows.length * 400,
        amount: Math.round(close * (150000 + rows.length * 400)),
        turnover: 2.8
      });
      price = close;
    }
    ts += 86_400_000;
  }
  return rows;
}

function mkTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return dir;
}

test("Task 1A: concurrent profile + multi_timeframe + chip_and_rr coalesce onto 1 single in-flight profile load and fall back cleanly if profile fails", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_NOW });
  const bars = makeTradingBars(120);
  let profileCalls = 0;
  let dailyRowsCalls = 0;

  const tools = createStockAgentTools({
    profile: async (security) => {
      profileCalls += 1;
      await new Promise((resolve) => setImmediate(resolve));
      return buildStockProfile({
        code: security.code,
        name: "贵州茅台",
        industry: "白酒",
        rows: bars,
        nowMs: PINNED_NOW
      });
    },
    dailyRows: async () => {
      dailyRowsCalls += 1;
      return bars;
    }
  }, { now: () => PINNED_NOW });
  t.after(() => tools.shutdown("test-done"));

  const [profRes, mtfRes, chipRes] = await Promise.all([
    tools.runTool("profile", { code: "600519" }),
    tools.runTool("multi_timeframe", { code: "600519" }),
    tools.runTool("chip_and_rr", { code: "600519" })
  ]);

  assert.equal(profRes.ok, true);
  assert.equal(mtfRes.ok, true);
  assert.equal(chipRes.ok, true);
  assert.equal(profileCalls, 1, "all 3 concurrent callers must share 1 single in-flight profile computation");
  assert.equal(dailyRowsCalls, 0, "multi_timeframe and chip_and_rr must not redundantly fetch dailyRows when profile succeeds");
  assert.deepEqual(mtfRes.data.weekly, profRes.data.weekly);
  assert.deepEqual(chipRes.data.chip, profRes.data.chip);
  assert.deepEqual(chipRes.data.riskReward, profRes.data.riskReward);

  // Fallback check when profile source fails: multi_timeframe and chip_and_rr still recover via dailyRows
  let fallbackDailyCalls = 0;
  const fallbackTools = createStockAgentTools({
    profile: async () => { throw new Error("profile upstream failed"); },
    dailyRows: async () => {
      fallbackDailyCalls += 1;
      return bars;
    }
  }, { now: () => PINNED_NOW });
  t.after(() => fallbackTools.shutdown("test-done"));

  const [fbMtf, fbChip] = await Promise.all([
    fallbackTools.runTool("multi_timeframe", { code: "600519" }),
    fallbackTools.runTool("chip_and_rr", { code: "600519" })
  ]);
  assert.equal(fbMtf.ok, true);
  assert.equal(fbChip.ok, true);
  assert.equal(fallbackDailyCalls, 1, "dailyRows fallback itself is coalesced across concurrent tools");
});

test("Task 1B: dedupePrefetchInitialData strips duplicated heavy sub-objects from profile/stock_overview in prompt without mutating BoundedCache", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_NOW });
  const bars = makeTradingBars(120);
  const rawFund = {
    name: "贵州茅台",
    ttmEps: 5.2,
    reports: [
      { period: "2026-09-30", label: "2026三季报", eps: 4.1, revenueYi: 1200, revenueYoyPct: 16, netProfitYi: 600, netProfitYoyPct: 18, roePct: 24, grossMarginPct: 91, bps: 22, opCashPerShare: 4.5 },
      { period: "2026-06-30", label: "2026半年报", eps: 2.6, revenueYi: 780, revenueYoyPct: 15, netProfitYi: 390, netProfitYoyPct: 16, roePct: 16, grossMarginPct: 91, bps: 20, opCashPerShare: 2.9 }
    ]
  };
  const rawAnn = [{ notice_date: "2026-12-02", title: "关于实施中期分红的公告", direction: "positive", riskSeverity: 0, category: "分红" }];

  const tools = createStockAgentTools({
    quote: async () => ({ quote: { code: "600519", name: "贵州茅台", latest: bars.at(-1).close, changePct: 1.5, amount: 4.2e9, industry: "白酒" } }),
    profile: async () => buildStockProfile({ code: "600519", name: "贵州茅台", industry: "白酒", rows: bars, fundamentals: rawFund, announcements: rawAnn, nowMs: PINNED_NOW }),
    dailyRows: async () => bars,
    fundamentals: async () => rawFund,
    announcements: async () => rawAnn,
    industry: async () => "白酒",
    sectorDetail: async () => ({ name: "白酒", constituents: [{ code: "600519", name: "贵州茅台", latest: bars.at(-1).close, changePct: 1.5, amount: 4.2e9 }] }),
    sectorBoard: async () => ({ industries: [{ name: "白酒", returns: { r1: 1.4 } }] }),
    f10Research: async () => ({ code: "600519", company: { name: "贵州茅台", industry: "白酒" } }),
    indexCharts: async () => [{ code: "000001", name: "上证指数", rows: bars }],
    fuyao: async () => ({ available: false }),
    strategies: async () => ({ evaluated: true, hits: [] }),
    score: () => ({ name: "技术面综合", base: 76, dims: [], caps: [] }),
    situationOf: () => ["多头趋势"]
  }, { now: () => PINNED_NOW });
  t.after(() => tools.shutdown("test-done"));

  let promptPayload = null;
  const result = await runAgentTurn({
    ai: {
      model: () => "dedupe-test-model",
      chat: async (req) => {
        promptPayload = JSON.parse(req.messages.at(-1).content);
        return {
          thought: "给出判断",
          final: {
            answer: "**偏多持有**",
            stance: "偏多",
            confidence: "高",
            focus: { code: "600519", name: "贵州茅台" },
            followUps: ["看分红除权？"]
          }
        };
      }
    },
    tools,
    question: "请全面分析一下贵州茅台",
    focus: { code: "600519", name: "贵州茅台" },
    prefetch: true,
    multiPass: false,
    analysisMode: "deep",
    clock: PINNED_CLOCK,
    now: () => PINNED_NOW
  });

  assert.ok(promptPayload && Array.isArray(promptPayload.initialData));
  const promptProfile = promptPayload.initialData.find((item) => item.tool === "profile");
  assert.ok(promptProfile?.ok);
  for (const dupKey of ["weekly", "chip", "riskReward", "announcements", "fundamentals"]) {
    assert.equal(dupKey in promptProfile.data, false, `duplicate key ${dupKey} must be stripped from prompt profile copy`);
  }
  // Core non-duplicated overview fields remain intact
  assert.ok(promptProfile.data.ma && promptProfile.data.alignment);
  assert.ok(result.decisionMeta.rrRatio > 0, "decisionMeta still reads full riskReward from unmutated turn results");

  // Cached object in BoundedCache must remain 100% unmutated
  const cachedProfile = await tools.runTool("profile", { code: "600519" });
  for (const key of ["weekly", "chip", "riskReward", "announcements", "fundamentals"]) {
    assert.ok(cachedProfile.data[key], `cached profile in BoundedCache must still retain ${key}`);
  }

  // Also verify stock_overview alias and failed-detail preservation
  const sampleOverview = {
    tool: "stock_overview",
    args: { code: "600519" },
    ok: true,
    summary: "overview",
    data: { code: "600519", ma: { ma5: 10 }, weekly: { resonance: "多头" }, chip: { avwap20: 10 }, riskReward: { rrRatio: 2 }, announcements: [{ title: "A" }], fundamentals: { peTtm: 20 } }
  };
  const partialDeduped = dedupePrefetchInitialData([
    sampleOverview,
    { tool: "multi_timeframe", args: { code: "600519" }, ok: true, summary: "ok", data: { code: "600519", weekly: { resonance: "多头" } } },
    { tool: "chip_and_rr", args: { code: "600519" }, ok: false, summary: "failed", data: null }
  ]);
  assert.equal("weekly" in partialDeduped[0].data, false, "succeeded multi_timeframe strips weekly");
  assert.equal("chip" in partialDeduped[0].data, true, "failed chip_and_rr preserves chip on stock_overview");
  assert.equal("weekly" in sampleOverview.data, true, "original stock_overview.data object is not mutated");
});

test("Task 1C: multi-expert mode feeds Expert #4 contrarian_risk_plan into Stage 4 and skips redundant Stage 5 risk LLM call", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_NOW });
  const bars = makeTradingBars(120);
  const tools = createStockAgentTools({
    quote: async () => ({ quote: { code: "000657", name: "中钨高新", latest: 39.26, changePct: 1.1, amount: 12e8 } }),
    profile: async () => buildStockProfile({ code: "000657", name: "中钨高新", industry: "小金属", rows: bars, nowMs: PINNED_NOW }),
    dailyRows: async () => bars,
    fundamentals: async () => ({ name: "中钨高新", reports: [{ period: "2026-09-30", label: "2026三季报", eps: 1.31, revenueYi: 237, revenueYoyPct: 85, netProfitYi: 29.8, netProfitYoyPct: 228, roePct: 26, grossMarginPct: 31, opCashPerShare: -0.25 }] }),
    f10Research: async () => ({ code: "000657", company: { name: "中钨高新", industry: "小金属" } }),
    announcements: async () => [],
    news: async () => ({ items: [] }),
    industry: async () => "小金属",
    sectorDetail: async () => ({ name: "小金属", constituents: [{ code: "000657", name: "中钨高新", latest: 39.26, changePct: 1.1, amount: 12e8 }] }),
    sectorBoard: async () => ({ industries: [{ name: "小金属", returns: { r1: 1.2 } }] }),
    indexCharts: async () => [{ code: "000300", name: "沪深300", rows: bars }],
    fuyao: async () => ({ available: false }),
    strategies: async () => ({ hits: [] }),
    score: () => ({ base: 72, dims: [], caps: [] }),
    timeShare: async () => ({ preClose: 38.8, tradingDate: "2026-12-04", rows: [{ date: "2026-12-04 10:00", close: 39.26, average: 39.1, amount: 5e7 }] }),
    diagnosis: async () => ({ analysis: { grade: "A", mrs: 78, actionSignal: "BUY", tradePlan: { stopLossPrice: 37.1, takeProfitPrice: 43.2 } } })
  }, { now: () => PINNED_NOW });
  t.after(() => tools.shutdown("test-done"));

  const chatCalls = [];
  let stage4UserPrompt = "";

  const result = await runAgentTurn({
    ai: {
      model: () => "roundtable-model",
      chat: async (req) => {
        chatCalls.push(req.system);
        if (req.json === false && /基本面与估值定价专家/.test(req.system)) return "基本面高增但经营现金流偏弱。";
        if (req.json === false && /产业趋势与同业生态位专家/.test(req.system)) return "板块容量中军，钨价高位支撑。";
        if (req.json === false && /量价多周期与筹码资金专家/.test(req.system)) return "周日多头共振，支撑 37.11，R:R=2.4:1。";
        if (req.json === false && /逆向排雷官与主矛盾裁判官/.test(req.system)) {
          return "核心隐患：股东户数短期发散+经营现金流每股 -0.25 元，虽可回踩买入但需降级防追高，跌破 37.11 严格止损。";
        }
        if (req.json === false && /首席投资官（CIO）/.test(req.system)) {
          return "### 核心判断\n建议依托 38.2-38.8 支撑分批买入，止损 37.11，目标 43.20。";
        }
        if (req.json === true && /结构化交易决策提取器/.test(req.system)) {
          stage4UserPrompt = req.user;
          return {
            stance: "偏多",
            confidence: "中",
            focus: { code: "000657", name: "中钨高新" },
            followUps: ["跟踪现金流？"],
            plan: { action: "buy", horizon: "5d", entryLow: 38.2, entryHigh: 38.8, stopLoss: 37.11, targetPrice: 43.2, invalidation: "跌破37.11", watch: ["量能"], reason: "钨价景气+多周期支撑" },
            riskReview: { verdict: "downgrade", reasons: ["股东户数发散且经营现金流每股-0.25元"] }
          };
        }
        if (req.json === true && /独立风控复核员/.test(req.system)) {
          throw new Error("Stage 5 independent risk review must be skipped when contrarian_risk_plan succeeded");
        }
        throw new Error(`Unexpected chat call: ${req.system.slice(0, 50)}`);
      }
    },
    tools,
    question: "请启动专家圆桌全面分析中钨高新",
    focus: { code: "000657", name: "中钨高新" },
    prefetch: true,
    independentRiskReview: true,
    multiPass: true,
    analysisMode: "roundtable",
    clock: PINNED_CLOCK,
    now: () => PINNED_NOW
  });

  // 4 parallel experts + 1 CIO + 1 Stage 4 extractor = 6 calls (0 redundant Stage 5 call!)
  assert.equal(chatCalls.length, 6);
  assert.match(stage4UserPrompt, /逆向排雷与主矛盾裁判官独立排雷摘要/);
  assert.match(stage4UserPrompt, /经营现金流每股 -0\.25 元/);
  assert.equal(result.rawPlan.action, "buy");
  assert.deepEqual(result.riskReview, {
    verdict: "downgrade",
    reasons: ["股东户数发散且经营现金流每股-0.25元"],
    independent: true
  });
});

test("Task 2: main.cjs parallelizes loadAiStockProfiles industry lookup, passes scheduled:true in startAlertRulesSchedule, caches .keychain-migrated-v1, and coalesces compact ai-selection hot writes", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_NOW });
  const mainSource = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");

  // 2.1: loadAiStockProfiles launches getChart, sharedMeta, notices, and fundamentals BEFORE resolveStockIndustries settles
  {
    const loadStart = mainSource.indexOf("async function loadAiStockProfiles(");
    const loadEnd = mainSource.indexOf("\nconst latestDate", loadStart);
    assert.ok(loadStart > 0 && loadEnd > loadStart);

    const bars = makeTradingBars(80);
    const events = [];
    let releaseIndustries;
    const industriesGate = new Promise((resolve) => { releaseIndustries = resolve; });

    const ctx = {
      Promise, Map, Array, Number, String, Date, Error, Math, Object,
      setTimeout, clearTimeout,
      normalizeAiCustomItems: (items) => items,
      resolveStockIndustries: async () => {
        events.push("industries:start");
        await industriesGate;
        events.push("industries:resolved");
        return new Map([["600519", "白酒"]]);
      },
      getReviewIndexChart: async () => {
        events.push("benchmark:start");
        return { rows: bars };
      },
      getSectorStrengthBoard: async () => {
        events.push("sectorBoard:start");
        return { industries: [{ name: "白酒", returns: { r1: 1.8 }, poolLimitUps: 2, netInflow: 5e8 }] };
      },
      settingsForService: () => ({}),
      getFuyaoReviewData: async () => ({ available: false }),
      stockAnnouncements: async () => {
        events.push("notices:start");
        return [];
      },
      getFundamentals: async () => {
        events.push("fundamentals:start");
        return { reports: [] };
      },
      getChart: async () => {
        events.push("getChart:start");
        return { rows: bars };
      },
      buildStockProfile,
      summarizeAnnouncements,
      trendText
    };
    vm.runInNewContext(mainSource.slice(loadStart, loadEnd), ctx);

    const pending = ctx.loadAiStockProfiles([{ code: "600519", name: "贵州茅台" }]);
    await new Promise((resolve) => setImmediate(resolve));

    // All parallel producers must have started BEFORE industriesGate resolves!
    for (const expected of ["industries:start", "benchmark:start", "sectorBoard:start", "notices:start", "fundamentals:start", "getChart:start"]) {
      assert.ok(events.includes(expected), `${expected} must launch in parallel without waiting for resolveStockIndustries`);
    }
    assert.equal(events.includes("industries:resolved"), false);

    releaseIndustries();
    const { profiles, failed } = await pending;
    assert.equal(failed.length, 0);
    assert.equal(profiles.length, 1);
    assert.equal(profiles[0].industry, "白酒");
  }

  // 2.2: startAlertRulesSchedule passes scheduled: true in both missedClose and inTradingSession branches
  {
    const schedStart = mainSource.indexOf("function startAlertRulesSchedule()");
    const schedEnd = mainSource.indexOf("\n// AI 建议池", schedStart);
    assert.ok(schedStart > 0 && schedEnd > schedStart);

    const runCalls = [];
    let currentLastRunAt = "2026-12-02T07:20:00.000Z"; // older than previous trading close -> triggers missedClose
    let tickCallback = null;
    const abortController = new AbortController();

    const ctx = {
      Date, Boolean, Number, String,
      alertRulesTimer: null,
      alertRulesStartTimer: null,
      isQuitting: false,
      alertRulesAbortController: abortController,
      lastDecisionEvalClose: 0,
      decisionSignals: () => ({ evaluatePending: async () => ({}) }),
      alertRules: () => ({
        list: () => ({ rules: [{ id: "r1", enabled: true }], lastRunAt: currentLastRunAt }),
        run: async (opts) => { runCalls.push(opts); }
      }),
      debugLog: () => {},
      require: (mod) => require(path.join(__dirname, mod)),
      setInterval: () => ({ unref() {} }),
      setTimeout: (fn) => { tickCallback = fn; return { unref() {} }; }
    };
    vm.runInNewContext(mainSource.slice(schedStart, schedEnd), ctx);
    ctx.startAlertRulesSchedule();
    assert.equal(typeof tickCallback, "function");

    // First tick: missedClose === true -> full scheduled run
    tickCallback();
    assert.equal(runCalls.length, 1);
    assert.equal(runCalls[0].scheduled, true);
    assert.equal(runCalls[0].onlyMarket, undefined);
    assert.equal(runCalls[0].signal, abortController.signal);

    // Second tick: lastRunAt caught up, PINNED_NOW is Friday 10:30 Beijing time (intraday trading session) -> market-only scheduled run
    currentLastRunAt = new Date(PINNED_NOW).toISOString();
    tickCallback();
    assert.equal(runCalls.length, 2);
    assert.equal(runCalls[1].scheduled, true);
    assert.equal(runCalls[1].onlyMarket, true);
    assert.equal(runCalls[1].signal, abortController.signal);
  }

  // 2.3A: Fast startup .keychain-migrated-v1 marker avoids 6x readFileSync + JSON.parse and invalidates on backup restore
  {
    const dir = mkTempDir(t, "astock-keychain-marker-");
    const markerStart = mainSource.indexOf("function keychainMarkerPath(");
    const markerEnd = mainSource.indexOf("\nif (process.platform === \"darwin\" && !keychainMigrationPending)", markerStart);
    assert.ok(markerStart > 0 && markerEnd > markerStart);
    const markerSnippet = mainSource.slice(markerStart, markerEnd);

    const legacyCipher = `safe:${Buffer.from("v10LEGACY_KEYCHAIN_SECRET").toString("base64")}`;
    fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ fuyaoApiKey: legacyCipher }), "utf8");

    let readCount = 0;
    const instrumentedFs = Object.create(fs);
    instrumentedFs.readFileSync = (...args) => {
      readCount += 1;
      return fs.readFileSync(...args);
    };

    const runBootCheck = () => {
      const bootCtx = {
        fs: instrumentedFs,
        path,
        hasSingleInstanceLock: true,
        hasSystemCiphertext,
        app: { getPath: () => dir }
      };
      vm.runInNewContext(`${markerSnippet}\nthis.pending = keychainMigrationPending;`, bootCtx);
      return bootCtx;
    };

    // Boot 1: legacy system ciphertext present -> pending === true, marker NOT written
    const boot1 = runBootCheck();
    assert.equal(boot1.pending, true);
    assert.equal(fs.existsSync(path.join(dir, ".keychain-migrated-v1")), false);

    // Migrate secret to local AS1 storage and mark migrated
    const localSecret = createLocalSecretStorage({ keyPath: path.join(dir, "local-secret.key") });
    const migrating = createLocalFirstSecretStorage(localSecret, {
      isEncryptionAvailable: () => true,
      decryptString: (bytes) => Buffer.from(bytes).toString("utf8").slice(3)
    });
    const migrated = migrateLegacyStoredSecrets(
      JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")),
      ["fuyaoApiKey"],
      migrating
    );
    fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify(migrated.settings), "utf8");
    assert.equal(boot1.hasPendingKeychainCiphertext(dir), false);
    assert.equal(boot1.writeKeychainMigratedMarker(dir), true);
    assert.equal(fs.existsSync(path.join(dir, ".keychain-migrated-v1")), true);

    // Boot 2: marker exists -> 0 readFileSync calls!
    readCount = 0;
    const boot2 = runBootCheck();
    assert.equal(boot2.pending, false);
    assert.equal(readCount, 0, "subsequent boots must use 1 stat on .keychain-migrated-v1 without reading 6 JSON files");

    // Backup restore clears marker -> restored legacy backup is detected on next boot!
    boot2.clearKeychainMigratedMarker(dir);
    fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ fuyaoApiKey: legacyCipher }), "utf8");
    const boot3 = runBootCheck();
    assert.equal(boot3.pending, true);
  }

  // 2.3B: writeJsonHot coalesces rapid ai-selection writes (250ms debounce), serves mirror immediately, and writes compact JSON on flushHotWrites
  {
    const dir = mkTempDir(t, "astock-hot-coalesce-");
    const hotStart = mainSource.indexOf("const asyncWriteMirrors = new Map();");
    const hotEnd = mainSource.indexOf("\nfunction isSettingsRecord(", hotStart);
    assert.ok(hotStart > 0 && hotEnd > hotStart);

    let atomicCalls = 0;
    const seenOptions = [];
    const ctx = {
      Map, Error, Object, Math, Promise,
      setTimeout, clearTimeout,
      restoredProfilePendingRestart: false,
      restoreCommitting: false,
      jsonPath: (name) => path.join(dir, `${name}.json`),
      backupJsonPath: (name) => path.join(dir, `${name}.last-good.json`),
      readJson: (name, fallback, validator) => readJsonWithBackup(
        path.join(dir, `${name}.json`), path.join(dir, `${name}.last-good.json`), fallback, validator
      ).value,
      writeJsonAtomicAsync: (fp, bp, val, valFn, onErr, opts) => {
        atomicCalls += 1;
        seenOptions.push({ fp: path.basename(fp), opts });
        return writeJsonAtomicAsync(fp, bp, val, valFn, onErr, opts);
      },
      flushAsyncWrites,
      runtimeErrorLog: () => {}
    };
    vm.runInNewContext(mainSource.slice(hotStart, hotEnd), ctx);

    const isAi = (v) => Boolean(v && typeof v === "object" && Array.isArray(v.entries));
    for (let i = 1; i <= 8; i += 1) {
      ctx.writeJsonHot("ai-selection", { version: 1, entries: [{ key: `k${i}`, nested: { score: 80 + i } }] }, isAi);
    }
    assert.equal(atomicCalls, 0, "rapid ai-selection writes within 250ms window must coalesce before hitting disk");
    assert.equal(ctx.readJsonHot("ai-selection", null, isAi).entries[0].key, "k8", "readJsonHot must return latest in-memory mirror while timer is pending");

    // Non-ai-selection store dispatches immediately with pretty: true
    ctx.writeJsonHot("convertible-roster", { items: [{ code: "113050" }] }, (v) => Array.isArray(v?.items));
    assert.equal(atomicCalls, 1);
    assert.equal(seenOptions[0].opts.pretty, true);

    // flushHotWrites immediately cancels the 250ms timer, dispatches 1 compact write, and waits for disk completion
    const t0 = performance.now();
    await ctx.flushHotWrites();
    const elapsed = performance.now() - t0;
    assert.ok(elapsed < 200, `flushHotWrites must flush immediately without waiting 250ms (took ${elapsed.toFixed(1)}ms)`);
    assert.equal(atomicCalls, 2, "8 rapid ai-selection writes coalesced into 1 single disk write");

    const rawAiDisk = fs.readFileSync(path.join(dir, "ai-selection.json"), "utf8");
    assert.equal(rawAiDisk.includes("\n"), false, "ai-selection.json must be serialized compactly without indentation bloat");
    assert.equal(JSON.parse(rawAiDisk).entries[0].key, "k8");

    const rawRosterDisk = fs.readFileSync(path.join(dir, "convertible-roster.json"), "utf8");
    assert.equal(rawRosterDisk.includes("\n  "), true, "small config/roster files keep human-readable pretty formatting");
  }
});

test("Task 3: persistence.cjs supports pretty:false compact writes and ai-service.cjs enforces MAX_CACHE_BYTES (4MB) while preserving newest entry", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_NOW });
  const dir = mkTempDir(t, "astock-compact-persist-");

  // 3A: writeJsonAtomic & writeJsonAtomicAsync compact mode
  const syncPrimary = path.join(dir, "compact-sync.json");
  const syncBackup = path.join(dir, "compact-sync.last-good.json");
  const sample = { version: 1, entries: [{ key: "a", scores: [1, 2, 3] }] };
  writeJsonAtomic(syncPrimary, syncBackup, sample, undefined, undefined, { pretty: false });
  const rawSync = fs.readFileSync(syncPrimary, "utf8");
  assert.equal(rawSync, JSON.stringify(sample));
  assert.equal(fs.readFileSync(syncBackup, "utf8"), JSON.stringify(sample));

  const asyncPrimary = path.join(dir, "compact-async.json");
  const asyncBackup = path.join(dir, "compact-async.last-good.json");
  await writeJsonAtomicAsync(asyncPrimary, asyncBackup, sample, undefined, undefined, { pretty: false });
  assert.equal(fs.readFileSync(asyncPrimary, "utf8"), JSON.stringify(sample));

  // 3B: ai-service MAX_CACHE_BYTES pruning
  assert.equal(MAX_CACHE_ENTRIES, 150);
  assert.equal(MAX_CACHE_BYTES, 4 * 1024 * 1024);

  let persisted = null;
  let tickMs = PINNED_NOW;
  const maxBytesBudget = 2400;
  const service = createAiService({
    getConfig: () => ({ id: "p1", name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", apiKey: "sk-test" }),
    store: {
      read: () => persisted,
      write: (val) => { persisted = val; }
    },
    now: () => (tickMs += 1000),
    maxCacheBytes: maxBytesBudget,
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      const user = JSON.parse(body.messages[1].content);
      return {
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                items: user.stocks.map((s) => ({
                  code: s.code,
                  score: 82,
                  highlights: "核心逻辑扎实".repeat(12),
                  risks: "短线波动".repeat(10)
                }))
              })
            }
          }]
        })
      };
    }
  });
  t.after(() => service.shutdown());

  for (let day = 1; day <= 8; day += 1) {
    const asOfDate = `2026-11-${String(day).padStart(2, "0")}`;
    await service.rank({
      asOfDate,
      picks: [{ code: "600519", name: "贵州茅台", changePct: 1.5, amount: 3e9 }]
    });
  }

  assert.ok(persisted && Array.isArray(persisted.entries));
  assert.ok(persisted.entries.length >= 1 && persisted.entries.length < 8, "oldest entries must be evicted once byte budget is reached");
  const serializedBytes = Buffer.byteLength(JSON.stringify(persisted), "utf8");
  assert.ok(serializedBytes <= maxBytesBudget, `persisted store (${serializedBytes}B) must stay within maxCacheBytes (${maxBytesBudget}B)`);
  assert.equal(persisted.entries[0].value.asOfDate, "2026-11-08", "newest entry must always be retained first");
});

test("Task 4: local-kv-sqlite migrates pre-v1.8.5 tables to add & backfill value_bytes and performs only 1 UTF-8 byte scan per write", (t) => {
  const dir = mkTempDir(t, "astock-kv-v185-");
  const dbPath = path.join(dir, "legacy-kv.sqlite");

  // 1) Build a pre-v1.8.5 database WITHOUT value_bytes column
  const v1Text = JSON.stringify({ title: "茅台复盘笔记 🚀", tags: ["核心资产", "高股息"] });
  const v2Text = JSON.stringify({ plan: "回踩20日线低吸", price: 1488.5 });
  {
    const legacyDb = new DatabaseSync(dbPath);
    legacyDb.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE kv_store (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    const ins = legacyDb.prepare("INSERT INTO kv_store (key, value, updated_at) VALUES (?, ?, ?)");
    ins.run("a-stock-radar:notes:v1", v1Text, PINNED_NOW - 5000);
    ins.run("a-stock-radar:plan:v1", v2Text, PINNED_NOW - 1000);
    legacyDb.close();
  }

  // 2) Open with createLocalKvStore -> must ALTER TABLE and backfill value_bytes accurately
  const store = createLocalKvStore({ filePath: dbPath, now: () => PINNED_NOW });
  t.after(() => store.close());

  const expectedInitialBytes = Buffer.byteLength(v1Text, "utf8") + Buffer.byteLength(v2Text, "utf8");
  assert.equal(store.stats().keyCount, 2);
  assert.equal(store.stats().totalBytes, expectedInitialBytes);

  // 3) Spy on Buffer.byteLength to prove set() and replaceKeys() scan UTF-8 bytes only ONCE per value
  const realByteLength = Buffer.byteLength;
  let byteLengthCalls = 0;
  Buffer.byteLength = (...args) => {
    byteLengthCalls += 1;
    return realByteLength(...args);
  };
  t.after(() => { Buffer.byteLength = realByteLength; });

  const newNote = JSON.stringify({ title: "更新后的多字节中文笔记", at: "2026-12-04" });
  store.set("a-stock-radar:notes:v1", newNote);
  assert.equal(byteLengthCalls, 1, "set() must call Buffer.byteLength exactly once");

  byteLengthCalls = 0;
  store.replaceKeys([
    ["a-stock-radar:k1", "值一"],
    ["a-stock-radar:k2", "值二"]
  ], ["a-stock-radar:plan:v1"]);
  assert.equal(byteLengthCalls, 2, "replaceKeys() must call Buffer.byteLength once per entry");

  assert.equal(
    store.stats().totalBytes,
    realByteLength(newNote, "utf8") + realByteLength("值一", "utf8") + realByteLength("值二", "utf8")
  );
  store.close();

  // 4) Inspect raw SQLite schema & rows directly to verify value_bytes column is populated with exact integers
  const inspectDb = new DatabaseSync(dbPath);
  t.after(() => { try { inspectDb.close(); } catch { /* ignore */ } });
  const cols = inspectDb.prepare("PRAGMA table_info(kv_store)").all().map((c) => c.name);
  assert.ok(cols.includes("value_bytes"), "kv_store schema must contain value_bytes column");
  const rows = inspectDb.prepare("SELECT key, value, value_bytes FROM kv_store ORDER BY key ASC").all();
  for (const row of rows) {
    assert.equal(row.value_bytes, realByteLength(row.value, "utf8"), `value_bytes mismatch for ${row.key}`);
  }
  inspectDb.close();
});

test("Task 5: runtime-diagnostics eliminates redundant steady-state lstat/chmod syscalls, batches async writes, flushes cleanly, and suppresses duplicate transient error bursts", async (t) => {
  const dir = mkTempDir(t, "astock-diag-v185-");

  // 5A: Sync mode caches tracked size & permissions so steady-state appends skip lstatSync and chmodSync
  const syncDir = path.join(dir, "sync");
  fs.mkdirSync(syncDir, { recursive: true });
  const syncLog = createRuntimeLogger({
    isEnabled: () => true,
    getDirectory: () => syncDir,
    now: () => PINNED_NOW
  });
  syncLog("first-open", new Error("init log file"));

  const realLstatSync = fs.lstatSync;
  const realChmodSync = fs.chmodSync;
  let lstatCalls = 0;
  let chmodCalls = 0;
  fs.lstatSync = (...args) => { lstatCalls += 1; return realLstatSync(...args); };
  fs.chmodSync = (...args) => { chmodCalls += 1; return realChmodSync(...args); };
  try {
    for (let i = 0; i < 10; i += 1) {
      syncLog("steady-append", new Error(`transient-${i}`));
    }
  } finally {
    fs.lstatSync = realLstatSync;
    fs.chmodSync = realChmodSync;
  }
  assert.equal(lstatCalls, 0, "steady-state appends within budget must not call lstatSync on every error");
  assert.equal(chmodCalls, 0, "steady-state appends must not call chmodSync once 0600 is already tightened");

  // 5B: Async micro-batched mode + 15s duplicate burst suppression + flush()
  const asyncDir = path.join(dir, "async");
  fs.mkdirSync(asyncDir, { recursive: true });
  let clockMs = PINNED_NOW;
  const asyncLog = createRuntimeLogger({
    isEnabled: () => true,
    getDirectory: () => asyncDir,
    async: true,
    dedupeWindowMs: DEFAULT_RUNTIME_LOG_DEDUPE_MS,
    now: () => clockMs
  });

  // 25 identical feed errors within 5 seconds -> only 1 full stack written + 1 [repeated 24 times] summary!
  for (let i = 0; i < 25; i += 1) {
    clockMs += 200;
    const err = new Error("connect ETIMEDOUT 101.226.30.1:443");
    err.stack = `Error: connect ETIMEDOUT 101.226.30.1:443\n    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1611:16)\n    at frame-${i}`;
    asyncLog("ipc-error", err, "quote:snapshot");
  }

  // Next distinct error flushes the [repeated 24 times] summary for the burst and logs the new error
  clockMs += 100;
  asyncLog("persistence-backup-degraded", new Error("EIO backup warning"), "watchlist");

  // Burst 2: 4 identical errors flushed explicitly on shutdown via await asyncLog.flush()
  for (let i = 0; i < 4; i += 1) {
    clockMs += 50;
    asyncLog("renderer-error", new Error("ResizeObserver loop completed"), "window.error");
  }

  await asyncLog.flush();

  const asyncText = fs.readFileSync(path.join(asyncDir, "runtime-errors.log"), "utf8");
  const fullStackMatches = asyncText.match(/TCPConnectWrap\.afterConnect/g) || [];
  assert.equal(fullStackMatches.length, 1, "25 identical errors in 15s burst must write full stack trace only once");
  assert.match(asyncText, /ipc-error quote:snapshot \[repeated 24 times\]/);
  assert.match(asyncText, /persistence-backup-degraded watchlist/);
  assert.match(asyncText, /renderer-error window\.error \[repeated 3 times\]/);
});
