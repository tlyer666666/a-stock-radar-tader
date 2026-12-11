"use strict";

const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { registerTypeScript } = require("../qa/register-typescript.cjs");
const { createHookHarness, find, text, walk } = require("../qa/research-hook-harness.cjs");

const previousCssLoader = require.extensions[".css"];
require.extensions[".css"] = () => {};
let restoreTypeScript;

let StockMonitorEditorMod;
let QuickMonitorModalMod;
let QuickPlanModalMod;
let HoldingsRiskMod;
let HoldingsLedgerMod;
let CollectionViewsMod;
let TAssistantViewMod;
let NotesViewMod;
let NoteReminderStackMod;
let UseStockMonitorsMod;
let TrendWorkspaceMod;
let PaperPersistenceMod;
let SettingsDomainMod;
let SafeStorageMod;

before(() => {
  restoreTypeScript = registerTypeScript();
  StockMonitorEditorMod = require("./components/StockMonitorEditor.tsx");
  QuickMonitorModalMod = require("./components/QuickMonitorModal.tsx");
  QuickPlanModalMod = require("./components/QuickPlanModal.tsx");
  HoldingsRiskMod = require("./features/collections/holdingsRisk.ts");
  HoldingsLedgerMod = require("./features/collections/holdingsLedger.ts");
  CollectionViewsMod = require("./features/collections/CollectionViews.tsx");
  TAssistantViewMod = require("./features/t-assistant/TAssistantView.tsx");
  NotesViewMod = require("./features/notes/NotesView.tsx");
  NoteReminderStackMod = require("./features/notes/NoteReminderStack.tsx");
  UseStockMonitorsMod = require("./useStockMonitors.ts");
  TrendWorkspaceMod = require("./trendWorkspace.ts");
  PaperPersistenceMod = require("./features/paper-simulation/paperSimulationPersistence.ts");
  SettingsDomainMod = require("./domain/settings.ts");
  SafeStorageMod = require("./safeStorage.ts");
});

after(() => {
  if (previousCssLoader) require.extensions[".css"] = previousCssLoader;
  else delete require.extensions[".css"];
  restoreTypeScript?.();
});

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, val) => { map.set(key, String(val)); },
    removeItem: key => { map.delete(key); },
    clear: () => { map.clear(); }
  };
}

function withMockWindow(overrides, fn) {
  const prevWindow = global.window;
  const prevDocument = global.document;
  const storage = overrides.localStorage || createMemoryStorage();
  global.document = {
    hidden: false,
    activeElement: null,
    contains: () => false,
    addEventListener() {},
    removeEventListener() {},
    ...(overrides.document || {})
  };
  global.window = {
    localStorage: storage,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return true; },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    stockApi: {},
    ...overrides
  };
  SafeStorageMod.resetSafeStorageCache?.();
  try {
    return fn(storage);
  } finally {
    SafeStorageMod.resetSafeStorageCache?.();
    if (prevWindow === undefined) delete global.window;
    else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document;
    else global.document = prevDocument;
  }
}

test("StockMonitorEditor surfaces reference context, presets, PnL distance feedback, and non-alert conflict fix", t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-12T06:00:00.000Z") });
  const { default: StockMonitorEditor, detectMonitorConflict } = StockMonitorEditorMod;

  // 1. Contradiction detector catches impossible ALL thresholds but permits valid ranges & ANY mode
  assert.match(
    detectMonitorConflict("all", [
      { field: "latest", operator: "lte", threshold: "13.8" },
      { field: "latest", operator: "gte", threshold: "16.5" }
    ]) || "",
    /互斥/
  );
  assert.equal(
    detectMonitorConflict("any", [
      { field: "latest", operator: "lte", threshold: "13.8" },
      { field: "latest", operator: "gte", threshold: "16.5" }
    ]),
    null
  );
  assert.equal(
    detectMonitorConflict("all", [
      { field: "latest", operator: "gte", threshold: "13.8" },
      { field: "latest", operator: "lte", threshold: "16.5" }
    ]),
    null
  );

  withMockWindow({}, storage => {
    TrendWorkspaceMod.saveQuickObservationPlan(storage, {
      code: "600519",
      name: "贵州茅台",
      referencePrice: 1500,
      asOf: "2026-11-12",
      stopPercent: 6
    });
    let savedConfig = null;
    const harness = createHookHarness(() =>
      StockMonitorEditor({
        stock: { code: "600519", name: "贵州茅台" },
        context: { referencePrice: 1500, changePct: 1.5, costPrice: 1450, shares: 200 },
        onSave: cfg => { savedConfig = cfg; return true; },
        onCancel() {}
      }),
    { runEffects: false });
    harness.render();

    const rendered = text(harness.tree);
    assert.match(rendered, /参考现价.*¥1500\.00/);
    assert.match(rendered, /持仓成本.*¥1450\.00（200 股）/);
    assert.match(rendered, /次日计划/);

    // Click dual-bracket preset -> auto-switches mode to "any" and fills two price conditions with PnL preview
    const dualChip = find(harness.tree, n => n.type === "button" && /攻守双线/.test(text(n)));
    dualChip.props.onClick();
    harness.render();
    assert.match(text(harness.tree), /触达盈亏 -¥14,500/);
    assert.match(text(harness.tree), /触达盈亏 \+¥29,000/);

    // Switch mode back to "all" -> conflict status banner appears (role="status", zero role="alert")
    const modeSelect = find(harness.tree, n => n.type === "select" && n.props["aria-label"] === "条件组合方式");
    modeSelect.props.onChange({ target: { value: "all" } });
    harness.render();
    const alerts = walk(harness.tree).filter(n => n.props?.role === "alert");
    assert.equal(alerts.length, 0, "conflict hint must not emit role=alert before submit error");
    const fixBtn = find(harness.tree, n => n.type === "button" && /改为「任意满足（或）」/.test(text(n)));
    fixBtn.props.onClick();
    harness.render();

    find(harness.tree, n => n.type === "form").props.onSubmit({ preventDefault() {} });
    assert.ok(savedConfig);
    assert.equal(savedConfig.mode, "any");
    assert.equal(savedConfig.conditions.length, 2);
    harness.dispose();

    const modalHtml = renderToStaticMarkup(
      React.createElement(QuickMonitorModalMod.QuickMonitorModal, {
        stock: { code: "600519", name: "贵州茅台", secid: "1.600519" },
        context: { referencePrice: 1510, costPrice: 1480, shares: 100 },
        onSave: () => true,
        onClose() {}
      })
    );
    assert.match(modalHtml, /data-quick-monitor="true"/);
    assert.match(modalHtml, /¥1480\.00/);
  });
});

test("QuickPlanModal computes A-share lot sizing, cleans prop labels, preserves qpInputs[0..4], and syncs intraday monitor", t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-12T06:00:00.000Z") });
  const { QuickPlanDialogContent, computePlanPositionPreview, buildMonitorConfigFromPlan } = QuickPlanModalMod;

  // Main-board 100-share rounding under risk budget ¥1,000 with worst-case risk ¥1.20/share -> 833 -> 800 shares
  const mainPreview = computePlanPositionPreview({
    code: "600000",
    buyLow: 14.5,
    buyHigh: 15.0,
    stopPrice: 13.8,
    targetPrice: 17.4,
    sizingMode: "risk",
    budgetYuan: 1000
  });
  assert.equal(mainPreview.shares, 800);
  assert.equal(mainPreview.maxLossYuan, 960);
  assert.equal(mainPreview.expectedProfitLowYuan, 1920);
  assert.equal(mainPreview.expectedProfitHighYuan, 2320);
  assert.equal(mainPreview.rrAtHigh.toFixed(2), "2.00");

  // STAR board (688xxx) enforces 200-share minimum + 1-share step
  const starTooSmall = computePlanPositionPreview({
    code: "688001",
    buyLow: 49,
    buyHigh: 50,
    stopPrice: 45,
    sizingMode: "risk",
    budgetYuan: 500 // 100 shares < 200 min
  });
  assert.equal(starTooSmall.shares, 0);
  assert.equal(starTooSmall.minLotShares, 200);

  // Plan -> monitor rule builder preserves non-plan rules
  const builtMonitor = buildMonitorConfigFromPlan({
    code: "600000",
    buyLow: 14.5,
    buyHigh: 15.0,
    stopPrice: 13.8,
    targetPrice: 17.4,
    referencePrice: 15.3,
    existing: {
      enabled: false,
      mode: "all",
      cooldownMinutes: 20,
      conditions: [{ id: "custom-turnover", field: "turnover", operator: "gte", value: 8 }]
    }
  });
  assert.equal(builtMonitor.enabled, true);
  assert.equal(builtMonitor.mode, "any");
  assert.ok(builtMonitor.conditions.some(c => c.id === "plan-entry" && c.operator === "lte" && c.value === 15));
  assert.ok(builtMonitor.conditions.some(c => c.id === "plan-stop" && c.operator === "lte" && c.value === 13.8));
  assert.ok(builtMonitor.conditions.some(c => c.id === "plan-target" && c.operator === "gte" && c.value === 17.4));
  assert.ok(builtMonitor.conditions.some(c => c.id === "custom-turnover"));

  withMockWindow({}, storage => {
    let savedRes = null;
    const harness = createHookHarness(() =>
      QuickPlanDialogContent({
        target: { code: "600519", name: "贵州茅台", secid: "1.600519", referencePrice: 1500 },
        onClose() {},
        onSaved: res => { savedRes = res; }
      }),
    { runEffects: false });
    harness.render();

    const dialogText = text(harness.tree);
    assert.doesNotMatch(dialogText, /\(buyLow\)|\(buyHigh\)|\(stopPrice\)|\(targetPrice\)|\(note\)/);
    assert.match(dialogText, /以损定量/);

    // Verify qpInputs[0..4] remain buyLow, buyHigh, stopPrice, targetPrice, note
    const inputs = walk(harness.tree).filter(n => n.type === "input");
    assert.equal(inputs[0].props["aria-label"], "买入区间下限");
    assert.equal(inputs[1].props["aria-label"], "买入区间上限");
    assert.equal(inputs[2].props["aria-label"], "止损价");
    assert.equal(inputs[3].props["aria-label"], "目标价");
    assert.equal(inputs[4].props["aria-label"], "观察计划备注");

    // Check "保存时同步开启盘中到价盯盘" and submit
    const syncCheckbox = inputs.find(n => n.props.type === "checkbox");
    syncCheckbox.props.onChange({ target: { checked: true } });
    harness.render();
    find(harness.tree, n => n.type === "form").props.onSubmit({ preventDefault() {} });

    assert.match(savedRes?.message || "", /已同步开启盘中到价盯盘/);
    const monitorDoc = JSON.parse(storage.getItem(UseStockMonitorsMod.STOCK_MONITOR_STORAGE_KEY) || "{}");
    assert.equal(monitorDoc.configs["600519"].enabled, true);
    assert.equal(monitorDoc.configs["600519"].mode, "any");
    harness.dispose();
  });
});

test("HoldingsRisk, HoldingsLedger, and HoldingsView surface partial stop risks, T+1 warnings, single-ledger delete, and paper history", t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-12T06:00:00.000Z") });
  const { buildRiskReport, evaluatePricedStopRisks } = HoldingsRiskMod;
  const { applyHoldingTrade, appendHoldingTradeRecord, computeHoldingTradeSharePresets, loadHoldingTradeLedger, removeHoldingTradeRecord } = HoldingsLedgerMod;
  const { HoldingsView } = CollectionViewsMod;

  // 1. Partial quote failure keeps stop flag state="unavailable" while exposing priced -10% breach
  const holdings = [
    { code: "000858", name: "五粮液", shares: 200, costPrice: 150 },
    { code: "300750", name: "宁德时代", shares: 100, costPrice: 300 }
  ];
  const partialQuotes = {
    "000858": { latest: 135, industry: "白酒", failed: false },
    "300750": { latest: null, industry: "电池", failed: true }
  };
  const pricedStops = evaluatePricedStopRisks(holdings, partialQuotes);
  assert.equal(pricedStops.breach.length, 1);
  assert.equal(pricedStops.breach[0].code, "000858");
  const report = buildRiskReport(holdings, partialQuotes, [], null);
  const stopFlag = report.flags.find(f => f.id === "stop");
  assert.equal(stopFlag.state, "unavailable");
  assert.match(stopFlag.detail, /五粮液 -10\.0%/);

  // 2. T+1 oversell warning & A-share lot presets + single record delete
  const sellPresets = computeHoldingTradeSharePresets({
    code: "600519",
    side: "sell",
    totalShares: 1000,
    sellableShares: 600
  });
  assert.deepEqual(
    sellPresets.map(p => [p.label, p.shares]),
    [["1/4", 100], ["1/3", 200], ["半仓", 300], ["全可卖(600)", 600], ["全持仓(1000)", 1000]]
  );
  const oversell = applyHoldingTrade({
    items: [{ code: "600519", name: "贵州茅台", secid: "1.600519", shares: 1000, sellableShares: 400, costPrice: 1400, createdAt: "", updatedAt: "" }],
    code: "600519",
    side: "sell",
    shares: 600,
    price: 1450,
    now: "2026-11-12T06:00:00.000Z"
  });
  assert.equal(oversell.ok, true);
  assert.match(oversell.t1Warning || "", /超出当前登记的今日可用股数（400 股，T\+1 锁仓 600 股）/);

  const mem = createMemoryStorage();
  appendHoldingTradeRecord({ id: "rec-1", code: "600519", name: "贵州茅台", side: "sell", shares: 100, price: 1500, realizedPnl: 200, note: "止盈一笔" }, mem);
  appendHoldingTradeRecord({ id: "rec-2", code: "000001", name: "平安银行", side: "buy", shares: 500, price: 12, realizedPnl: null, note: "试错底仓" }, mem);
  const removed = removeHoldingTradeRecord("rec-1", mem);
  assert.equal(removed.ok, true);
  assert.equal(loadHoldingTradeLedger(mem).records.length, 1);
  assert.equal(loadHoldingTradeLedger(mem).records[0].id, "rec-2");

  // 3. HoldingsView paper tab renders cash/utilization, win-rate, T+1 same-day lock badge, and closed history
  withMockWindow({}, storage => {
    storage.setItem(
      PaperPersistenceMod.PAPER_SIM_STATE_KEY,
      JSON.stringify({
        initialCapital: 100000,
        cash: 88000,
        dailyRealizedPnl: -320,
        lastTradeDate: "2026-11-12",
        totalTradeCount: 2,
        openPositions: [],
        closedPositions: [
          {
            id: "cp-1",
            code: "300059",
            name: "东方财富",
            shares: 500,
            entryPrice: 22,
            latestPrice: 24.2,
            closePrice: 24.2,
            stopPrice: 20.8,
            takePrice: 24,
            entryFee: 5,
            feeRatePercent: 0.025,
            realizedPnl: 1078,
            realizedPnlPercent: 9.8,
            openedAt: "2026-11-10T02:00:00.000Z",
            closeTime: "2026-11-12T05:30:00.000Z",
            holdingBars: 2,
            planSignal: "BUY",
            highWaterMark: 24.3,
            strategySignature: "s1",
            riskProfile: "balanced",
            strategyIds: [],
            entryReadinessScore: 80,
            entryExecutionFillRatePercent: 100,
            closeReason: "TP"
          }
        ]
      })
    );
    const paperHtml = renderToStaticMarkup(
      React.createElement(HoldingsView, {
        items: [],
        settings: SettingsDomainMod.initialSettings,
        live: false,
        initialLedgerTab: "paper",
        paperPositions: [
          {
            id: "pp-1",
            code: "000001",
            name: "平安银行",
            shares: 1000,
            entryPrice: 12,
            latestPrice: 12.36,
            stopPrice: 11.4,
            takePrice: 13.5,
            entryFee: 5,
            feeRatePercent: 0.025,
            openedAt: "2026-11-12T02:00:00.000Z",
            holdingBars: 0,
            planSignal: "BUY",
            highWaterMark: 12.4,
            strategySignature: "s1",
            riskProfile: "balanced",
            strategyIds: [],
            entryReadinessScore: 80,
            entryExecutionFillRatePercent: 100
          }
        ],
        paperMetrics: {
          equity: 100360,
          cash: 88000,
          openValue: 12360,
          openPnl: 355,
          openPnlPercent: 2.95,
          cumulativeRealizedPnl: 1078,
          closedCount: 4,
          winCount: 3
        },
        onClosePaperPosition() {},
        onSave: async () => true,
        onOpen() {}
      })
    );
    assert.match(paperHtml, /模拟可用现金/);
    assert.match(paperHtml, /仓位 12\.3%/);
    assert.match(paperHtml, /胜率 75%/);
    assert.match(paperHtml, /T\+1今日锁仓/);
    assert.match(paperHtml, /模拟盘历史平仓复盘明细/);
    assert.match(paperHtml, /止盈触发/);
  });
});

test("TAssistantView places intraday execution above K-line toolbox and exposes 1-click T+1 sellable unlock", t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-12T06:00:00.000Z") });
  const { default: TAssistantView } = TAssistantViewMod;

  withMockWindow({}, () => {
    const updatedConfigs = [];
    const fakeItem = {
      code: "000001",
      name: "平安银行",
      secid: "0.000001",
      addedAt: "2026-11-12T01:30:00.000Z",
      drawings: [],
      config: {
        baseShares: 2000,
        sellableShares: 0,
        costPrice: 12.3,
        tShares: 600,
        style: "balanced",
        minSpreadPct: 1,
        commissionPercent: 0.025,
        tradingRule: "auto"
      }
    };
    const fakeRuntime = {
      loading: false,
      error: "",
      signalNote: "",
      previousOpenNote: "",
      updatedAt: Date.now(),
      source: "测试源",
      share: {
        date: "2026-11-12",
        preClose: 12.0,
        points: [
          { slot: 0, time: "09:30", price: 12.05, average: 12.05, volume: 100 },
          { slot: 30, time: "10:00", price: 12.28, average: 12.14, volume: 160 }
        ]
      },
      analysis: {
        time: "10:00",
        slot: 30,
        price: 12.28,
        changePct: 2.33,
        preClose: 12.0,
        regime: "range",
        regimeText: "震荡",
        deviationPct: 1.15,
        bandPct: 0.9,
        momentumPct: -0.2,
        volumeRatio: 1.2,
        sigmaPct: 0.65,
        vwap: 12.14,
        priceDigits: 2,
        t0: false,
        levels: {
          vwap: 12.14,
          upper: 12.25,
          lower: 12.03,
          high: 12.3,
          low: 12.01,
          sellTarget: null,
          buyTarget: null,
          stop: null,
          limitUp: 13.2,
          limitDown: 10.8
        },
        open: null,
        signal: {
          action: "wait",
          strength: "watch",
          title: "今日可卖底仓为 0",
          price: 12.28,
          shares: 0,
          reasons: ["请核对今日可卖股数"]
        },
        stats: {
          rounds: 0,
          realized: 0,
          fees: 0,
          costReduction: 0,
          newCost: null,
          tradedShares: 0,
          lastClosed: null,
          soldShares: 0,
          lost: { reverse: false, forward: false }
        },
        calibration: {
          suitability: "适宜反T",
          recommendedStyle: "balanced",
          recommendedMinSpreadPct: 1,
          reason: "日内围绕均价震荡",
          historicalWinRatePct: null
        }
      },
      replay: null
    };
    const fakeApi = {
      store: { items: [fakeItem], trades: {}, voice: false, showReplay: true },
      runtimes: { "000001": fakeRuntime },
      saveError: false,
      addStock: () => "",
      removeStock() {},
      updateConfig: (code, patch) => updatedConfigs.push({ code, patch }),
      addTrade: () => "",
      removeTrade() {},
      setVoice() {},
      setShowReplay() {},
      refresh: async () => {}
    };

    const html = renderToStaticMarkup(
      React.createElement(TAssistantView, {
        api: fakeApi,
        holdings: [{ code: "000001", name: "平安银行", secid: "0.000001", shares: 2400, costPrice: 12.1, createdAt: "", updatedAt: "" }],
        live: false,
        onOpenStock() {},
        onToast() {}
      })
    );

    const signalIdx = html.indexOf("t-assistant-signal");
    const toolboxIdx = html.indexOf("t-toolbox");
    assert.ok(signalIdx > 0 && toolboxIdx > signalIdx, "intraday SignalCard should render above TToolbox");
    assert.match(html, /非今日新买 · 按底仓全解锁（2000 股）/);
    assert.match(html, /从实盘持仓同步底仓与成本（2400 股 @ ¥12\.10）/);
  });
});

test("NotesView and NoteReminderStack provide holding/template quick pills, session-aware snoozes, and popup rearm", t => {
  // Beijing 2026-11-12 (Thursday trading day) 11:35 (lunch break) = 03:35:00Z
  const lunchNow = Date.parse("2026-11-12T03:35:00.000Z");
  t.mock.timers.enable({ apis: ["Date"], now: new Date(lunchNow) });

  const lunchOptions = NoteReminderStackMod.buildPopupSnoozeOptions(lunchNow);
  assert.ok(lunchOptions.some(o => o.label === "午后开盘 13:00"));
  assert.ok(lunchOptions.some(o => o.label === "今日尾盘 14:45"));
  assert.ok(lunchOptions.some(o => o.label === "下个交易日开盘前"));

  // After 14:45 close window -> omits 今日尾盘 14:45 and keeps 下个交易日开盘前
  const lateNow = Date.parse("2026-11-12T06:50:00.000Z"); // 14:50 Beijing
  const lateOptions = NoteReminderStackMod.buildPopupSnoozeOptions(lateNow);
  assert.equal(lateOptions.some(o => o.label === "今日尾盘 14:45"), false);
  assert.ok(lateOptions.some(o => o.label === "下个交易日开盘前"));

  withMockWindow({}, storage => {
    storage.setItem(
      UseStockMonitorsMod.STOCK_MONITOR_STORAGE_KEY,
      JSON.stringify({
        configs: {
          "600519": {
            enabled: true,
            mode: "any",
            cooldownMinutes: 15,
            conditions: [{ id: "c1", field: "latest", operator: "lte", value: 1450 }]
          }
        },
        alerts: []
      })
    );
    const rearmed = [];
    const fakeNote = {
      id: "n1",
      text: "贵州茅台 600519 跌破 1450 提醒减仓",
      createdAt: "2026-11-12T01:30:00.000Z",
      updatedAt: "2026-11-12T01:30:00.000Z",
      remindAt: null,
      repeat: "none",
      intervalMinutes: null,
      stock: { code: "600519", name: "贵州茅台", secid: "1.600519" },
      done: false,
      firedFor: null,
      lastFiredAt: null,
      condition: { field: "latest", op: "lte", value: 1450 },
      conditionHit: { at: "2026-11-12T03:20:00.000Z", detail: "贵州茅台 现价 1448，已跌破 1450" },
      ai: null,
      sessionOnly: true
    };
    const fakeNotesApi = {
      store: { notes: [fakeNote], voice: false, systemNotify: false, aiAuto: false },
      watch: { session: true, watching: 0, error: "" },
      popupNotes: [{ note: fakeNote, kind: "condition" }],
      saveError: false,
      add: () => "",
      update() {},
      remove() {},
      clearDone() {},
      dismiss() {},
      later() {},
      rearm: id => rearmed.push(id),
      setVoice() {},
      setSystemNotify() {},
      setAiAuto() {},
      askAi: async () => {},
      clearAi() {}
    };

    const notesHtml = renderToStaticMarkup(
      React.createElement(NotesViewMod.default, {
        api: fakeNotesApi,
        holdings: [{ code: "600519", name: "贵州茅台" }],
        onOpenStock() {}
      })
    );
    assert.match(notesHtml, /持仓速关联/);
    assert.match(notesHtml, /明日竞价核对/);
    assert.match(notesHtml, /实时盯盘中/);

    const popupHarness = createHookHarness(() =>
      NoteReminderStackMod.NoteReminderStack({
        api: fakeNotesApi,
        onOpenNotes() {},
        onOpenStock() {}
      }),
    { runEffects: false });
    popupHarness.render();
    const rearmBtn = find(popupHarness.tree, n => n.type === "button" && /重新盯/.test(text(n)));
    rearmBtn.props.onClick();
    assert.deepEqual(rearmed, ["n1"]);
    popupHarness.dispose();
  });
});
