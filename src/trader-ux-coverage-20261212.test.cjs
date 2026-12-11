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

let BondMod;
let NotesViewMod;
let NoteReminderMod;
let HeatCardsMod;
let LeaderboardCardMod;
let HeaderBarMod;
let SafeStorageMod;
let AgentModelMod;
let DailyPlanCardMod;
let StockTapeMod;
let DragonTigerMod;
let TodayCockpitMod;
let TToolboxMod;
let TToolboxModelMod;
let WorkspaceRoutesMod;
let SettingsDomainMod;

before(() => {
  restoreTypeScript = registerTypeScript();
  BondMod = require("./features/bonds/ConvertibleBondView.tsx");
  NotesViewMod = require("./features/notes/NotesView.tsx");
  NoteReminderMod = require("./features/notes/NoteReminderStack.tsx");
  HeatCardsMod = require("./features/cockpit/MarketHeatCards.tsx");
  LeaderboardCardMod = require("./features/cockpit/StockLeaderboardCard.tsx");
  HeaderBarMod = require("./components/AppHeaderBar.tsx");
  SafeStorageMod = require("./safeStorage.ts");
  AgentModelMod = require("./features/ai-agent/agentModel.ts");
  DailyPlanCardMod = require("./features/strategy-selection/DailyPlanCard.tsx");
  StockTapeMod = require("./features/market/StockTapePanel.tsx");
  DragonTigerMod = require("./features/market/StockDragonTigerPanel.tsx");
  TodayCockpitMod = require("./features/cockpit/TodayCockpitView.tsx");
  TToolboxMod = require("./features/t-assistant/TToolbox.tsx");
  TToolboxModelMod = require("./features/t-assistant/tToolboxModel.ts");
  WorkspaceRoutesMod = require("./components/AppWorkspaceRoutes.tsx");
  SettingsDomainMod = require("./domain/settings.ts");
});

after(() => {
  if (previousCssLoader) require.extensions[".css"] = previousCssLoader;
  else delete require.extensions[".css"];
  restoreTypeScript?.();
});

const PINNED_NOW = new Date("2026-12-11T05:35:00.000Z");

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, val) => { map.set(key, String(val)); },
    removeItem: key => { map.delete(key); },
    clear: () => { map.clear(); }
  };
}

async function withHarnessEnv(overrides, runFn) {
  const prevWindow = global.window;
  const prevDocument = global.document;
  const prevLocal = global.localStorage;
  const prevNavigator = Object.getOwnPropertyDescriptor(global, "navigator");
  const storage = overrides.localStorage || createMemoryStorage();
  const listeners = new Map();

  global.localStorage = storage;
  global.document = {
    hidden: false,
    activeElement: null,
    contains: () => false,
    querySelector: () => ({ focus() {} }),
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    ...(overrides.document || {})
  };
  global.window = {
    localStorage: storage,
    addEventListener(type, fn) {
      if (!listeners.has(`win:${type}`)) listeners.set(`win:${type}`, new Set());
      listeners.get(`win:${type}`).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(`win:${type}`)?.delete(fn);
    },
    dispatchEvent(evt) {
      const set = listeners.get(`win:${evt?.type}`);
      if (set) for (const fn of set) fn(evt);
      return true;
    },
    setTimeout: (fn) => {
      if (overrides.runTimersImmediately) fn();
      return 1;
    },
    clearTimeout() {},
    setInterval: () => 2,
    clearInterval() {},
    stockApi: {},
    ...overrides
  };
  if (overrides.navigator) {
    Object.defineProperty(global, "navigator", {
      value: overrides.navigator,
      configurable: true,
      writable: true
    });
  }
  SafeStorageMod.resetSafeStorageCache?.();
  AgentModelMod.registerAgentOpener(() => {});
  try {
    return await runFn({ storage, listeners });
  } finally {
    AgentModelMod.takeAgentHandoff();
    AgentModelMod.registerAgentOpener(null);
    SafeStorageMod.resetSafeStorageCache?.();
    if (prevWindow === undefined) delete global.window;
    else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document;
    else global.document = prevDocument;
    if (prevLocal === undefined) delete global.localStorage;
    else global.localStorage = prevLocal;
    if (prevNavigator) Object.defineProperty(global, "navigator", prevNavigator);
    else delete global.navigator;
  }
}

test("ConvertibleBondView & ConvertibleBondTable filter T+0 slices, sort columns, copy codes, toggle watchlist, and open bond/stock queues", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_NOW });
  const { default: ConvertibleBondView, ConvertibleBondTable } = BondMod;

  const makeBond = (idx, extra = {}) => ({
    code: String(113000 + idx),
    name: `样本转债${idx}`,
    secid: idx % 2 === 0 ? `1.${113000 + idx}` : `0.${123000 + idx}`,
    thscode: `${113000 + idx}.SH`,
    market: idx % 2 === 0 ? "sh" : "sz",
    latest: 105.25 + idx,
    changePct: idx % 3 === 0 ? -1.45 : 3.68,
    amount: idx === 1 ? 4.2e8 : 3.5e7,
    turnover: idx === 1 ? 26.4 : 4.2,
    stockCode: idx === 2 ? "" : "600519",
    stockName: idx === 2 ? "" : "贵州茅台",
    remainingYears: idx === 3 ? 0.55 : 3.4,
    tradeStatus: idx === 2 ? "suspended" : "trading",
    ...extra
  });

  const members = Array.from({ length: 55 }, (_, i) => makeBond(i + 1));
  let watchlistStore = [{ code: "113002", name: "样本转债2", secid: "1.113002", favorite: true, autoAdded: false, createdAt: "2026-12-10T01:00:00.000Z" }];
  const copiedTexts = [];
  const toasts = [];
  const opened = [];
  const monitored = [];

  const snapshot = {
    asOf: "2026-12-11",
    source: "同花顺+腾讯",
    fetchedAt: "2026-12-11T05:30:00.000Z",
    warnings: ["部分老券待核对"],
    quoteCoverage: { loaded: 55, total: 55, pending: false, source: "腾讯批量" },
    summary: { count: 55, rising: 38, falling: 15, flat: 2, medianChangePct: 1.25, amount: 1.85e10 },
    roster: { discovering: { checked: 20, total: 55, found: 55 }, discoveredAt: "2026-12-11T05:00:00.000Z", delistedCount: 4 },
    upcoming: [{ code: "113999", name: "待发转债", stockCode: "601318", stockName: "中国平安", listingDate: "2026-12-18" }],
    members
  };

  await withHarnessEnv({
    navigator: {
      clipboard: {
        writeText: async (str) => { copiedTexts.push(str); }
      }
    },
    stockApi: {
      getConvertibleBonds: async () => snapshot,
      getWatchlist: async () => watchlistStore,
      saveWatchlist: async (next) => { watchlistStore = next; return next; },
      ai: { agent: { ask() {} } }
    }
  }, async () => {
    const harness = createHookHarness(ConvertibleBondView, {
      props: {
        live: true,
        onOpenSecurity: (sec, queue) => opened.push({ sec, queue }),
        onOpenMonitor: (sec) => monitored.push(sec),
        onShowToast: (msg) => toasts.push(msg)
      }
    });
    try {
      harness.render();
      await harness.flush();
      const fullHtml = renderToStaticMarkup(harness.tree);
      assert.match(fullHtml, /活跃 T\+0/);
      assert.match(fullHtml, /低价防守/);
      assert.match(fullHtml, /临期\(&lt;1年\)|临期\(<1年\)/);
      assert.match(fullHtml, /待上市新券 1 只/);

      // Exercise pagination "再显示 5 只"
      const moreBtn = find(harness.tree, n => n.type === "button" && /再显示/.test(text(n)));
      moreBtn.props.onClick();
      harness.render();

      // Copy codes button
      const copyBtn = find(harness.tree, n => n.type === "button" && /复制本页代码/.test(text(n)));
      copyBtn.props.onClick();
      await harness.flush();
      assert.equal(copiedTexts.length, 1);
      assert.match(copiedTexts[0], /113001/);

      // Search & clear search
      const searchInput = find(harness.tree, n => n.type === "input" && n.props?.["aria-label"] === "搜索可转债");
      searchInput.props.onChange({ target: { value: "113001" } });
      harness.render();
      const clearBtn = find(harness.tree, n => n.type === "button" && n.props?.["aria-label"] === "清空可转债搜索");
      clearBtn.props.onClick();
      harness.render();

      // Market filter, strategy slice, price select, sort select, refresh button
      const shBtn = find(harness.tree, n => n.type === "button" && text(n) === "沪市");
      shBtn.props.onClick();
      const allMktBtn = find(harness.tree, n => n.type === "button" && text(n) === "全部");
      allMktBtn.props.onClick();
      const activeSliceBtn = find(harness.tree, n => n.type === "button" && /活跃 T\+0/.test(text(n)));
      activeSliceBtn.props.onClick();
      harness.render();
      const allSliceBtn = find(harness.tree, n => n.type === "button" && /全部策略/.test(text(n)));
      allSliceBtn.props.onClick();
      find(harness.tree, n => n.type === "select" && n.props?.["aria-label"] === "价格区间").props.onChange({ target: { value: "low" } });
      harness.render();
      find(harness.tree, n => n.type === "select" && n.props?.["aria-label"] === "价格区间").props.onChange({ target: { value: "all" } });
      find(harness.tree, n => n.type === "select" && n.props?.["aria-label"] === "可转债排序").props.onChange({ target: { value: "turnover-desc" } });
      const headingEl = find(harness.tree, n => n?.props?.title === "可转债" && n?.props?.actions);
      headingEl.props.actions.props.onClick();
      await harness.flush();

      // Exercise ConvertibleBondTable child callbacks directly
      const tableEl = find(harness.tree, n => n.type === ConvertibleBondTable);
      tableEl.props.onSort("amount");
      tableEl.props.onAddPlan(members[0]);
      tableEl.props.onToggleFavorite({ code: "113001", name: "样本转债1", secid: "0.123001", assetType: "convertibleBond" });
      await harness.flush();
      assert.ok(toasts.some(m => /自选/.test(m)));

      // Exercise QuickPlanModal callbacks on ConvertibleBondView
      const planEl = find(harness.tree, n => n && typeof n === "object" && n.props && "target" in n.props && typeof n.props.onSaved === "function");
      planEl.props.onSaved({ code: "113001", message: "计划已存" });
      planEl.props.onError("校验提示");
      planEl.props.onClose();
      harness.render();

      // Render ConvertibleBondTable directly via hook harness to trigger row buttons
      const addedFavs = [];
      const tableHarness = createHookHarness(ConvertibleBondTable, {
        runEffects: false,
        props: {
          bonds: members.slice(0, 3),
          onOpenBond: (sec, q) => opened.push({ sec, q }),
          onOpenStock: (sec) => opened.push({ sec }),
          bondQueue: [{ code: "113001", name: "样本转债1", secid: "0.123001", assetType: "convertibleBond" }],
          sort: "change-desc",
          onSort() {},
          favoriteCodes: new Set(),
          plannedCodes: new Set(["113001"]),
          onAddFavorite: (sec) => addedFavs.push(sec),
          onOpenMonitor: (sec) => monitored.push(sec),
          onAddPlan() {}
        }
      });
      tableHarness.render();
      find(tableHarness.tree, n => n.type === "button" && /按现价/.test(n.props?.["aria-label"] || "")).props.onClick();
      find(tableHarness.tree, n => n.type === "button" && n.props?.className === "bond-identity").props.onClick();
      find(tableHarness.tree, n => n.type === "button" && n.props?.className === "bond-stock-link").props.onClick();
      const rowActionsEl = find(tableHarness.tree, n => n && typeof n === "object" && n.props?.security?.code === "113001");
      rowActionsEl.props.onToggleFavorite(rowActionsEl.props.security);
      rowActionsEl.props.onAddPlan();
      rowActionsEl.props.onAskAi?.();
      assert.equal(addedFavs.length, 1);
      assert.ok(opened.length >= 2);
      tableHarness.dispose();
    } finally {
      harness.dispose();
    }
  });
});

test("NotesView, NoteCard, NoteEditor, NoteReminderStack, and AiResult execute full trader note lifecycle", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_NOW });
  const { default: NotesView } = NotesViewMod;
  const { NoteReminderStack, AiResult, AiButton } = NoteReminderMod;

  const calls = [];
  const sampleNotes = [
    {
      id: "n-hit",
      text: "贵州茅台 600519 跌破 1480 核对止损",
      createdAt: "2026-12-11T01:30:00.000Z",
      updatedAt: "2026-12-11T02:00:00.000Z",
      remindAt: "2026-12-11T05:00:00.000Z",
      firedFor: "2026-12-11T05:00:00.000Z",
      lastFiredAt: "2026-12-11T05:00:00.000Z",
      repeat: "none",
      intervalMinutes: null,
      sessionOnly: true,
      done: false,
      stock: { code: "600519", name: "贵州茅台", secid: "1.600519" },
      condition: { field: "latest", op: "lte", value: 1480 },
      conditionHit: { at: "2026-12-11T05:10:00.000Z", detail: "最新价 1478.00 ≤ 1480" },
      ai: {
        status: "done",
        stance: "防守减仓",
        answer: "跌破关键支撑位，建议按计划执行止损。",
        at: "2026-12-11T05:11:00.000Z",
        trigger: "auto",
        conversationId: "conv-600519"
      }
    },
    {
      id: "n-err",
      text: "关注 159915 创业板ETF 盘中承接",
      createdAt: "2026-12-11T02:00:00.000Z",
      updatedAt: "2026-12-11T02:00:00.000Z",
      remindAt: "2026-12-11T06:30:00.000Z",
      firedFor: null,
      lastFiredAt: "2026-12-11T04:00:00.000Z",
      repeat: "interval",
      intervalMinutes: 15,
      sessionOnly: false,
      done: false,
      stock: { code: "159915", name: "创业板ETF", secid: "0.159915" },
      condition: { field: "latest", op: "gte", value: 2.15 },
      conditionHit: null,
      ai: {
        status: "error",
        stance: null,
        answer: "API Key 401 鉴权失败",
        at: "2026-12-11T05:12:00.000Z",
        trigger: "manual",
        conversationId: "none"
      }
    },
    {
      id: "n-done",
      text: "昨日复盘已归档 113050",
      createdAt: "2026-12-10T08:00:00.000Z",
      updatedAt: "2026-12-10T09:00:00.000Z",
      remindAt: null,
      firedFor: null,
      lastFiredAt: null,
      repeat: "none",
      intervalMinutes: null,
      sessionOnly: false,
      done: true,
      stock: null,
      condition: null,
      conditionHit: null,
      ai: null
    }
  ];

  const api = {
    store: { voice: true, systemNotify: true, aiAuto: false, notes: sampleNotes },
    watch: { session: true, error: "超时重试中" },
    saveError: true,
    popupNotes: [
      { note: sampleNotes[0], kind: "condition" },
      { note: { ...sampleNotes[1], ai: null }, kind: "time" }
    ],
    setVoice: v => calls.push(["setVoice", v]),
    setSystemNotify: v => calls.push(["setSystemNotify", v]),
    setAiAuto: v => calls.push(["setAiAuto", v]),
    add: payload => { calls.push(["add", payload]); return ""; },
    update: (id, patch) => calls.push(["update", id, patch]),
    remove: id => calls.push(["remove", id]),
    clearDone: () => calls.push(["clearDone"]),
    rearm: id => calls.push(["rearm", id]),
    later: (id, at) => calls.push(["later", id, at]),
    dismiss: id => calls.push(["dismiss", id]),
    askAi: async id => calls.push(["askAi", id]),
    clearAi: id => calls.push(["clearAi", id])
  };

  await withHarnessEnv({
    __aStockOpenSettings: tab => calls.push(["openSettings", tab]),
    stockApi: {
      search: async code => [{ code, name: "贵州茅台", secid: `1.${code}` }],
      ai: {
        agent: { ask() {} },
        parseNote: async () => ({
          text: "贵州茅台 600519 跌破 1475 提醒",
          when: "2026-12-11T14:45:00+08:00",
          repeat: "daily",
          code: "600519",
          condition: { field: "latest", op: "lte", value: 1475 },
          note: "已识别盘中防守位",
          sessionOnly: true
        })
      }
    }
  }, async ({ listeners }) => {
    const viewHarness = createHookHarness(NotesView, {
      props: {
        api,
        holdings: [{ code: "600519", name: "贵州茅台" }],
        watchlist: [{ code: "159915", name: "创业板ETF" }],
        favoriteCodes: new Set(),
        onOpenStock: sec => calls.push(["openStock", sec.code]),
        onAddMonitor: (sec, cond) => calls.push(["addMonitor", sec.code, cond]),
        onAddToT: sec => calls.push(["addToT", sec.code]),
        onAddFavorite: sec => calls.push(["addFavorite", sec.code])
      }
    });

    try {
      viewHarness.render();
      const ssrHtml = renderToStaticMarkup(viewHarness.tree);
      assert.match(ssrHtml, /盘中盯着 1 个价格条件/);
      assert.match(ssrHtml, /本地保存失败/);

      // Trigger storage sync listener
      for (const fn of listeners.get("win:storage") || []) fn({ key: "a-stock-radar:stock-monitors" });

      // Header toggles
      find(viewHarness.tree, n => n.type === "button" && /语音播报/.test(text(n))).props.onClick();
      find(viewHarness.tree, n => n.type === "button" && /系统通知/.test(text(n))).props.onClick();
      find(viewHarness.tree, n => n.type === "button" && /到点自动让 AI 先看/.test(text(n))).props.onClick();

      // Filter to "已完成" -> click "清空已完成" -> resolve ConfirmDialog
      find(viewHarness.tree, n => n.type === "button" && n.props?.role === "tab" && /已完成/.test(text(n))).props.onClick();
      viewHarness.render();
      find(viewHarness.tree, n => n.type === "button" && text(n) === "清空已完成").props.onClick();
      viewHarness.render();
      const confirmEl = find(viewHarness.tree, n => typeof n.type === "function" && "onResolve" in (n.props || {}));
      confirmEl.props.onResolve(true);
      viewHarness.render();
      assert.ok(calls.some(c => c[0] === "clearDone"));

      // Switch back to "全部", search, and exercise NoteCard + NoteEditor
      find(viewHarness.tree, n => n.type === "button" && n.props?.role === "tab" && /全部/.test(text(n))).props.onClick();
      find(viewHarness.tree, n => n.type === "input" && n.props?.["aria-label"] === "搜索随心记").props.onChange({ target: { value: "" } });
      viewHarness.render();

      const cardElements = walk(viewHarness.tree).filter(n => typeof n.type === "function" && n.props?.note?.id);
      assert.ok(cardElements.length >= 2);
      const card0Harness = createHookHarness(cardElements[0].type, { props: cardElements[0].props });
      card0Harness.render();
      find(card0Harness.tree, n => n.type === "button" && n.props?.className === "notes-stock-link").props.onClick();
      find(card0Harness.tree, n => n.type === "button" && /同步盯盘/.test(text(n))).props.onClick();
      find(card0Harness.tree, n => n.type === "button" && /加入做T/.test(text(n))).props.onClick();
      find(card0Harness.tree, n => n.type === "button" && /加自选/.test(text(n))).props.onClick();
      find(card0Harness.tree, n => n.type === "button" && /重新盯/.test(text(n))).props.onClick();
      find(card0Harness.tree, n => n.type === "button" && /稍后提醒/.test(text(n))).props.onClick();
      card0Harness.render();
      find(card0Harness.tree, n => n.type === "button" && text(n) === "10 分钟后").props.onClick();
      card0Harness.render();
      find(card0Harness.tree, n => n.type === "button" && /编辑/.test(text(n))).props.onClick();
      find(card0Harness.tree, n => n.type === "button" && n.props?.["aria-label"] === "删除这条").props.onClick();
      card0Harness.dispose();

      // Re-render NotesView so editing === "n-hit" mounts NoteEditor, then exercise NoteEditor
      viewHarness.render();
      const editorEl = find(viewHarness.tree, n => typeof n.type === "function" && n.props?.note?.id === "n-hit" && typeof n.props?.onSave === "function");
      const editorHarness = createHookHarness(editorEl.type, { runEffects: false, props: editorEl.props });
      editorHarness.render();
      find(editorHarness.tree, n => n.type === "textarea" && n.props?.["aria-label"] === "编辑内容").props.onChange({ target: { value: "创业板ETF 159915 涨超 2% 观察" } });
      find(editorHarness.tree, n => n.type === "input" && n.props?.["aria-label"] === "提醒时间（北京时间）").props.onChange({ target: { value: "2026-12-11T14:45" } });
      find(editorHarness.tree, n => n.type === "select" && n.props?.["aria-label"] === "条件类型").props.onChange({ target: { value: "changePct" } });
      editorHarness.render();
      find(editorHarness.tree, n => n.type === "select" && n.props?.["aria-label"] === "条件方向").props.onChange({ target: { value: "gte" } });
      find(editorHarness.tree, n => n.type === "input" && n.props?.["aria-label"] === "条件数值").props.onChange({ target: { value: "2.5" } });
      editorHarness.render();
      find(editorHarness.tree, n => n.type === "form").props.onSubmit({ preventDefault() {} });
      editorHarness.dispose();

      // Exercise Composer quick picks, AI tidy + undo, custom time, interval repeat, sync monitor, and Enter save
      const composerEl = find(viewHarness.tree, n => typeof n.type === "function" && Array.isArray(n.props?.knownStocks) && n.props?.api);
      const compHarness = createHookHarness(composerEl.type, { props: composerEl.props });
      compHarness.render();
      find(compHarness.tree, n => n.type === "button" && text(n) === "贵州茅台").props.onClick();
      find(compHarness.tree, n => n.type === "button" && text(n) === "尾盘 14:45 决断").props.onClick();
      compHarness.render();

      // AI tidy then undo
      const aiTidyBtn = find(compHarness.tree, n => n.type === "button" && /AI 整理/.test(text(n)));
      await aiTidyBtn.props.onClick();
      compHarness.render();
      find(compHarness.tree, n => n.type === "button" && text(n) === "撤销 AI 整理").props.onClick();
      compHarness.render();

      // Custom time + repeat interval + sessionOnly + condition + sync monitor + Enter key save
      find(compHarness.tree, n => n.type === "textarea").props.onChange({ target: { value: "600519 跌破 1460 止损" } });
      find(compHarness.tree, n => n.type === "button" && text(n) === "自选时间").props.onClick();
      compHarness.render();
      find(compHarness.tree, n => n.type === "input" && n.props?.["aria-label"] === "自选提醒时间（北京时间）").props.onChange({ target: { value: "2026-12-11T14:50" } });
      compHarness.render();
      const repeatEl = find(compHarness.tree, n => typeof n.type === "function" && "onRepeat" in (n.props || {}));
      repeatEl.props.onRepeat("interval");
      compHarness.render();
      find(compHarness.tree, n => typeof n.type === "function" && "onRepeat" in (n.props || {})).props.onInterval("20");
      const sessionEl = find(compHarness.tree, n => typeof n.type === "function" && "checked" in (n.props || {}) && "auto" in (n.props || {}));
      sessionEl.props.onChange(true);
      const syncBox = find(compHarness.tree, n => n.type === "input" && n.props?.type === "checkbox");
      syncBox.props.onChange({ target: { checked: true } });
      compHarness.render();
      find(compHarness.tree, n => n.type === "textarea").props.onKeyDown({
        key: "Enter",
        shiftKey: false,
        nativeEvent: { isComposing: false },
        preventDefault() {}
      });
      assert.ok(calls.some(c => c[0] === "add"));
      assert.ok(calls.some(c => c[0] === "addMonitor" && c[1] === "600519"));
      compHarness.dispose();

      // Exercise AiButton, AiResult (done & error), and NoteReminderStack
      const aiBtnTree = AiButton({ note: sampleNotes[2], api, primary: true });
      aiBtnTree.props.onClick();
      const aiDoneHarness = createHookHarness(AiResult, {
        runEffects: false,
        props: { note: sampleNotes[0], api, now: PINNED_NOW.getTime(), compact: false, onOpenStock: s => calls.push(["aiOpenStock", s.code]) }
      });
      aiDoneHarness.render();
      find(aiDoneHarness.tree, n => n.type === "button" && /收起|展开/.test(text(n))).props.onClick();
      find(aiDoneHarness.tree, n => n.type === "button" && text(n) === "看个股").props.onClick();
      find(aiDoneHarness.tree, n => n.type === "button" && /去 AI 问股追问/.test(text(n))).props.onClick();
      find(aiDoneHarness.tree, n => n.type === "button" && n.props?.["aria-label"] === "清除 AI 的看法").props.onClick();
      aiDoneHarness.dispose();

      const aiErrHarness = createHookHarness(AiResult, {
        runEffects: false,
        props: { note: sampleNotes[1], api, now: PINNED_NOW.getTime() }
      });
      aiErrHarness.render();
      find(aiErrHarness.tree, n => n.type === "button" && text(n) === "前往 AI 设置").props.onClick();
      aiErrHarness.dispose();

      const stackHarness = createHookHarness(NoteReminderStack, {
        runEffects: false,
        props: {
          api,
          onOpenNotes: () => calls.push(["openNotes"]),
          onOpenStock: s => calls.push(["popupOpenStock", s.code]),
          onAddMonitor: (s, c) => calls.push(["popupMonitor", s.code, c]),
          onAddToT: s => calls.push(["popupT", s.code]),
          onAddFavorite: s => calls.push(["popupFav", s.code]),
          favoriteCodes: new Set()
        }
      });
      stackHarness.render();
      find(stackHarness.tree, n => n.type === "button" && text(n) === "全部收起").props.onClick();
      find(stackHarness.tree, n => n.type === "button" && n.props?.["aria-label"] === "收起这条提醒").props.onClick();
      find(stackHarness.tree, n => n.type === "button" && /重新盯/.test(text(n))).props.onClick();
      find(stackHarness.tree, n => n.type === "button" && text(n) === "今日尾盘 14:45").props.onClick();
      find(stackHarness.tree, n => n.type === "button" && /同步盯盘/.test(text(n))).props.onClick();
      find(stackHarness.tree, n => n.type === "button" && /加入做T/.test(text(n))).props.onClick();
      find(stackHarness.tree, n => n.type === "button" && /加自选/.test(text(n))).props.onClick();
      find(stackHarness.tree, n => n.type === "button" && /看 贵州茅台/.test(text(n))).props.onClick();
      find(stackHarness.tree, n => n.type === "button" && /知道了/.test(text(n))).props.onClick();
      stackHarness.dispose();
    } finally {
      viewHarness.dispose();
    }
  });
});

test("Cockpit MarketBreadthCard, HotStocksCard, StockLeaderboardCard, and AppHeaderBar interactive handlers execute cleanly", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_NOW });
  const { MarketBreadthCard, HotStocksCard } = HeatCardsMod;
  const StockLeaderboardCard = LeaderboardCardMod.default;
  const { renderAppHeaderBar } = HeaderBarMod;

  const actions = [];
  const hotItems = Array.from({ length: 12 }, (_, idx) => ({
    rank: idx + 1,
    code: String(600100 + idx),
    name: `人气股${idx + 1}`,
    changePct: idx % 2 === 0 ? 6.8 : -2.1,
    popularity: idx === 0 ? "3连板" : "高热度",
    reason: "算力主线共振",
    detail: "资金连续流入",
    concepts: ["算力", "AI"]
  }));
  const rankItems = Array.from({ length: 10 }, (_, idx) => ({
    code: String(300100 + idx),
    name: `排行股${idx + 1}`,
    latest: 25.4 + idx,
    changePct: 8.5 - idx,
    speed: 1.8,
    amount: 5.6e8,
    netInflow: 8.2e7,
    volumeRatio: 2.6,
    turnoverRate: 14.3,
    tag: idx === 0 ? "首板" : "",
    subGroup: "光模块"
  }));

  await withHarnessEnv({
    stockApi: {
      ai: { agent: { ask() {} } },
      getMarketBreadth: async () => ({
        date: "2026-12-11",
        temperature: 68,
        mood: "普涨活跃",
        preOpenPending: false,
        up: 3650,
        flat: 210,
        down: 1320,
        limitUp: 86,
        limitDown: 4,
        buckets: [
          { id: "lu", label: "涨停", count: 86, tone: "up" },
          { id: "up", label: ">0%", count: 3564, tone: "up" },
          { id: "dn", label: "<0%", count: 1320, tone: "down" }
        ]
      }),
      getHotStocks: async ({ period }) => ({ period, items: hotItems }),
      getHotSectorBoards: async ({ sort, market }) => ({
        source: "同花顺联动",
        fetchedAt: "2026-12-11T05:34:00.000Z",
        summary: { limitUpTotal: 86 },
        items: rankItems.map(it => ({ ...it, subGroup: `${market}-${sort}` }))
      })
    }
  }, async () => {
    // 1. MarketBreadthCard
    const breadthHarness = createHookHarness(MarketBreadthCard.type || MarketBreadthCard, { props: { live: true } });
    breadthHarness.render();
    await breadthHarness.flush();
    assert.match(renderToStaticMarkup(breadthHarness.tree), /68° · 普涨活跃/);
    breadthHarness.dispose();

    // 2. HotStocksCard
    const hotHarness = createHookHarness(HotStocksCard.type || HotStocksCard, {
      props: {
        live: true,
        holdingCodes: new Set(["600100"]),
        onOpenStock: (sec, origin, q) => actions.push(["hotOpen", sec.code, origin, q.length]),
        onAddToPlan: target => actions.push(["hotPlan", target.code])
      }
    });
    hotHarness.render();
    await hotHarness.flush();
    find(hotHarness.tree, n => n.type === "button" && n.props?.className === "link-btn" && /人气股1/.test(text(n))).props.onClick();
    find(hotHarness.tree, n => n.type === "button" && /观察/.test(text(n))).props.onClick();
    find(hotHarness.tree, n => n.type === "button" && /问AI/.test(text(n))).props.onClick();
    find(hotHarness.tree, n => n.type === "button" && /展开前 30 名/.test(text(n))).props.onClick();
    find(hotHarness.tree, n => n.type === "button" && text(n) === "24小时").props.onClick();
    find(hotHarness.tree, n => n.type === "button" && n.props?.["aria-label"] === "刷新热股榜").props.onClick();
    await hotHarness.flush();
    hotHarness.dispose();

    // 3. StockLeaderboardCard across dynamic metric sorts & market tabs
    const lbHarness = createHookHarness(StockLeaderboardCard.type || StockLeaderboardCard, {
      props: {
        live: true,
        syncNonce: 1,
        holdingCodes: new Set(["300100"]),
        onOpenStock: (sec, origin, q) => actions.push(["lbOpen", sec.code, origin, q.length]),
        onAddToPlan: target => actions.push(["lbPlan", target.code]),
        onNavigate: view => actions.push(["lbNav", view])
      }
    });
    lbHarness.render();
    await lbHarness.flush();
    find(lbHarness.tree, n => n.type === "button" && n.props?.className === "stock-rank-name-btn").props.onClick();
    find(lbHarness.tree, n => n.type === "button" && n.props?.className?.includes("stock-rank-add")).props.onClick();
    find(lbHarness.tree, n => n.type === "button" && /问AI/.test(text(n))).props.onClick();
    find(lbHarness.tree, n => n.type === "button" && /涨停监控/.test(text(n))).props.onClick();
    find(lbHarness.tree, n => n.type === "button" && text(n) === "去ST").props.onClick();
    find(lbHarness.tree, n => n.type === "button" && /展开前/.test(text(n))).props.onClick();
    for (const label of ["快速涨幅", "成交额", "主力净流", "量比", "换手", "涨停池"]) {
      find(lbHarness.tree, n => n.type === "button" && n.props?.role === "tab" && text(n) === label).props.onClick();
      await lbHarness.flush();
    }
    find(lbHarness.tree, n => n.type === "button" && n.props?.role === "tab" && text(n) === "创业板").props.onClick();
    await lbHarness.flush();
    find(lbHarness.tree, n => n.type === "button" && n.props?.["aria-label"] === "刷新股票排行榜").props.onClick();
    await lbHarness.flush();
    lbHarness.dispose();

    // 4. AppHeaderBar keyboard navigation, quick picks, remote suggestions, and retry handlers
    const headerTree = renderAppHeaderBar({
      workspaceLabel: "今日驾驶舱",
      view: "cockpit",
      dashboardMode: "pool",
      researchView: false,
      live: true,
      onToggleLive: () => actions.push(["toggleLive"]),
      loading: false,
      payload: { security: { code: "600519", name: "贵州茅台", secid: "1.600519", assetType: "stock" }, quote: { latest: 1500 } },
      onRefreshAnalysis: () => actions.push(["refresh"]),
      settings: { theme: "dark", newsVoiceAlert: false },
      onSetTheme: theme => actions.push(["theme", theme]),
      onToggleNewsVoice: () => actions.push(["voice"]),
      onOpenPalette: () => actions.push(["palette"]),
      privacyMask: false,
      onTogglePrivacyMask: () => actions.push(["privacy"]),
      query: "",
      setQuery: q => actions.push(["setQuery", q]),
      suggestions: [],
      setSuggestions() {},
      searching: false,
      setSearching() {},
      searchError: "",
      setSearchError() {},
      searchComplete: false,
      setSearchComplete() {},
      searchComposing: false,
      setSearchComposing() {},
      searchComposingRef: { current: false },
      searchEditVersion: { current: 0 },
      searchRequestId: { current: 0 },
      searchTimer: { current: undefined },
      searchBoxRef: { current: null },
      onSearchSubmit: e => e?.preventDefault?.(),
      onFetchSuggestions: (q) => actions.push(["fetchSug", q]),
      onSelectSuggestion: sec => actions.push(["selectSug", sec.code]),
      copilotRef: { current: null },
      copilotOpen: false,
      setCopilotOpen() {},
      copilotPhase: { id: "intraday", label: "盘中实时", tip: "聚焦" },
      copilotAlerts: [],
      onCopilotSelect() {},
      holdingsCount: 1,
      favoritesCount: 1,
      awaitingNotesCount: 1,
      tItemsCount: 1,
      onNavigateView: v => actions.push(["nav", v]),
      hasMonitorAlerts: true,
      onClearMonitorAlerts: () => actions.push(["clearAlerts"]),
      searchFocused: true,
      onSearchFocusChange: f => actions.push(["focus", f]),
      activeSuggestionIndex: 0,
      onActiveSuggestionIndexChange: idx => actions.push(["activeIdx", idx]),
      quickPicks: [{ security: { code: "600519", name: "贵州茅台", secid: "1.600519", assetType: "stock" }, badge: "最近 · 持仓" }],
      holdingCodes: new Set(["600519"]),
      favoriteCodes: new Set(["300750"]),
      onResumeAnalysis: () => actions.push(["resume"])
    });
    const searchForm = find(headerTree, n => n.type === "form" && n.props?.className === "search-box");
    searchForm.props.onBlur({ relatedTarget: null, currentTarget: { contains: () => false } });
    const searchInput = find(headerTree, n => n.type === "input" && n.props?.id === "global-security-search");
    searchInput.props.onFocus();
    searchInput.props.onCompositionStart();
    searchInput.props.onCompositionEnd();
    searchInput.props.onChange({ target: { value: "600" } });
    searchInput.props.onKeyDown({ key: "ArrowDown", nativeEvent: { isComposing: false }, preventDefault() {} });
    searchInput.props.onKeyDown({ key: "ArrowUp", nativeEvent: { isComposing: false }, preventDefault() {} });
    searchInput.props.onKeyDown({ key: "Enter", nativeEvent: { isComposing: false }, preventDefault() {} });
    searchInput.props.onKeyDown({ key: "Escape", nativeEvent: { isComposing: false }, preventDefault() {} });
    const qpOption = find(headerTree, n => n.type === "button" && n.props?.role === "option");
    qpOption.props.onMouseDown({ preventDefault() {} });
    qpOption.props.onMouseEnter();
    qpOption.props.onClick();
    find(headerTree, n => n.type === "button" && n.props?.className?.includes("recent-stock-resume-btn")).props.onClick();

    // Remote suggestions & retry branch on AppHeaderBar
    const headerWithSug = renderAppHeaderBar({
      ...headerTree.props,
      workspaceLabel: "今日驾驶舱",
      view: "cockpit",
      dashboardMode: "pool",
      researchView: false,
      live: true,
      onToggleLive() {},
      loading: false,
      payload: null,
      onRefreshAnalysis() {},
      settings: { theme: "dark", newsVoiceAlert: false },
      onSetTheme() {},
      onToggleNewsVoice() {},
      onOpenPalette() {},
      privacyMask: false,
      onTogglePrivacyMask() {},
      query: "600519",
      setQuery() {},
      suggestions: [{ code: "600519", name: "贵州茅台", secid: "1.600519", marketName: "沪A", assetType: "stock" }],
      setSuggestions() {},
      searching: false,
      setSearching() {},
      searchError: "",
      setSearchError() {},
      searchComplete: true,
      setSearchComplete() {},
      searchComposing: false,
      setSearchComposing() {},
      searchComposingRef: { current: false },
      searchEditVersion: { current: 0 },
      searchRequestId: { current: 0 },
      searchTimer: { current: undefined },
      searchBoxRef: { current: null },
      onSearchSubmit() {},
      onFetchSuggestions() {},
      onSelectSuggestion: sec => actions.push(["remoteSelect", sec.code]),
      copilotRef: { current: null },
      copilotOpen: false,
      setCopilotOpen() {},
      copilotPhase: { id: "intraday", label: "盘中", tip: "" },
      copilotAlerts: [],
      onCopilotSelect() {},
      holdingsCount: 1,
      favoritesCount: 0,
      awaitingNotesCount: 0,
      tItemsCount: 0,
      onNavigateView() {},
      hasMonitorAlerts: false,
      onClearMonitorAlerts() {},
      holdingCodes: new Set(["600519"])
    });
    find(headerWithSug, n => n.type === "button" && n.props?.["aria-label"] === "清空证券搜索").props.onClick();
    const sugOpt = find(headerWithSug, n => n.type === "button" && n.props?.role === "option");
    sugOpt.props.onMouseEnter();
    sugOpt.props.onKeyDown({ key: "ArrowDown", preventDefault() {}, currentTarget: { parentElement: { querySelectorAll: () => [{ focus() {} }] } } });
    sugOpt.props.onKeyDown({ key: "Escape", preventDefault() {}, currentTarget: {} });
    sugOpt.props.onClick();

    assert.ok(actions.some(a => a[0] === "hotOpen" && a[3] === 10));
    assert.ok(actions.some(a => a[0] === "lbOpen" && a[3] === 8));
    assert.ok(actions.some(a => a[0] === "resume"));
    assert.ok(actions.some(a => a[0] === "remoteSelect" && a[1] === "600519"));
  });
});

test("DailyPlanCard, StockTapePanel, StockDragonTigerPanel, and TodayCockpitView interactive toggles execute cleanly", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_NOW });
  const DailyPlanCard = DailyPlanCardMod.default;
  const StockTapePanel = StockTapeMod.default;
  const StockDragonTigerPanel = DragonTigerMod.default;
  const TodayCockpitView = TodayCockpitMod.default;

  const events = [];

  await withHarnessEnv({
    stockApi: {
      getStockTape: async () => ({
        code: "600519",
        time: "13:35:02",
        phase: "continuous",
        preClose: 1500,
        latest: 1518,
        changePct: 1.2,
        commissionRatio: 18.4,
        outerVolume: 26800,
        innerVolume: 14200,
        asks: [
          { price: 1518.5, volume: 120 },
          { price: 1519.0, volume: 350 },
          { price: 1519.5, volume: 80 },
          { price: 1520.0, volume: 12500 },
          { price: 1520.5, volume: 90 }
        ],
        bids: [
          { price: 1518.0, volume: 240 },
          { price: 1517.5, volume: 180 },
          { price: 1517.0, volume: 95 },
          { price: 1516.5, volume: 110 },
          { price: 1499.0, volume: 320 }
        ],
        tickSummary: {
          from: "13:30:00",
          to: "13:35:02",
          count: 42,
          bigBuyCount: 5,
          bigBuyAmount: 1.35e8,
          bigSellCount: 2,
          bigSellAmount: 4.2e6,
          netBigAmount: 1.308e8
        },
        ticks: [
          { seq: 1, time: "13:35:00", price: 1518.0, volume: 120, side: "buy", big: true },
          { seq: 2, time: "13:35:02", price: 1499.5, volume: 15, side: "sell", big: false }
        ]
      }),
      getLimitEcology: async () => ({
        available: true,
        dragonTiger: {
          date: "20261210",
          byCode: {
            "600519": {
              name: "贵州茅台",
              changePct: 10,
              net: 2.4e8,
              buy: 4.1e8,
              sell: 1.7e8,
              orgNet: 1.1e8,
              hotMoneyNet: 9.5e7,
              orgBuyCount: 2,
              orgSellCount: 1,
              netRate: 0.145,
              reason: "涨幅偏离值达7%",
              concepts: ["白酒", "核心资产"],
              days: 3,
              deskDetails: [
                { name: "章盟主", net: 6.2e7 },
                { name: "某席位", net: -1.5e7 }
              ]
            }
          }
        }
      })
    }
  }, async () => {
    // 1. DailyPlanCard empty, wait-with-watch, and go-with-journal (>10 rows)
    assert.match(renderToStaticMarkup(React.createElement(DailyPlanCard, { plan: null, onOpenStock() {} })), /重新选股/);

    const waitPlan = {
      asOfDate: "2026-12-11",
      canTrade: false,
      reason: "大盘处于防守区间",
      rule: { id: "deep", name: "深跌底部首板", holdDays: 5, steps: ["深跌首板", "次日不追高"] },
      evidence: { window: "2021-2026", trades: 128, winRate: 62.5, averageReturn: 3.4, maxDrawdown: 14.2 },
      picks: [],
      watch: [{ code: "600519", name: "贵州茅台", secid: "1.600519", close: 1500, maxBuyPrice: 1530, stopPrice: 1420, positionPercent: 25, ma60GapPercent: -8.5 }]
    };
    const waitTree = DailyPlanCard({ plan: waitPlan, onOpenStock: s => events.push(["waitOpen", s.code]) });
    find(waitTree, n => n.type === "button" && /贵州茅台/.test(text(n))).props.onClick();

    const journalPlans = Array.from({ length: 12 }, (_, idx) => ({
      asOfDate: `2026-11-${String(10 + idx).padStart(2, "0")}`,
      picks: [{
        code: String(600200 + idx),
        name: `记录股${idx + 1}`,
        secid: `1.${600200 + idx}`,
        close: 15,
        maxBuyPrice: 15.4,
        stopPrice: 14.1,
        positionPercent: 25,
        ma60GapPercent: -10,
        result: idx === 0
          ? { status: "closed", returnPercent: -4.2, how: "stop", entryDate: "2026-11-11", entryPrice: 15.1, exitDate: "2026-11-13", exitPrice: 14.46 }
          : idx === 1
            ? { status: "holding", heldDays: 3, entryDate: "2026-11-12", entryPrice: 15.0 }
            : idx === 2
              ? { status: "skipped", reason: "高开超限" }
              : idx === 3
                ? { status: "pending", note: "等待次日开盘" }
                : undefined
      }]
    }));
    const goPlan = {
      ...waitPlan,
      canTrade: true,
      reason: "市场温度配合，可按纪律低吸",
      picks: [{ code: "300750", name: "宁德时代", secid: "0.300750", close: 210, maxBuyPrice: 216, stopPrice: 198, positionPercent: 25, ma60GapPercent: -6.4 }]
    };
    const journal = {
      summary: { since: "2026-11-10", planDays: 12, tradeDays: 10, waitDays: 2, closed: 6, winRate: 66.7, averageReturn: 2.8, holding: 1, skipped: 1 },
      plans: journalPlans
    };
    const goTree = DailyPlanCard({
      plan: goPlan,
      journal,
      onOpenStock: s => events.push(["goOpen", s.code]),
      onAddPlan: p => events.push(["goPlan", p.code])
    });
    assert.match(renderToStaticMarkup(goTree), /明天可做 1 只/);
    find(goTree, n => n.type === "button" && /宁德时代/.test(text(n))).props.onClick();
    find(goTree, n => n.type === "button" && /跟踪/.test(text(n))).props.onClick();
    const journalEl = find(goTree, n => typeof n.type === "function" && n.props?.journal);
    const jHarness = createHookHarness(journalEl.type, { runEffects: false, props: journalEl.props });
    jHarness.render();
    find(jHarness.tree, n => n.type === "button" && /记录股1/.test(text(n))).props.onClick();
    find(jHarness.tree, n => n.type === "button" && /展开更多/.test(text(n))).props.onClick();
    jHarness.render();
    jHarness.dispose();

    // 2. StockTapePanel
    const tapeHarness = createHookHarness(StockTapePanel, { props: { code: "600519", live: true, digits: 2 } });
    tapeHarness.render();
    await tapeHarness.flush();
    assert.match(renderToStaticMarkup(tapeHarness.tree), /外盘 2\.68万/);
    find(tapeHarness.tree, n => n.type === "button" && text(n) === "只看大单").props.onClick();
    find(tapeHarness.tree, n => n.type === "button" && /暂停/.test(text(n))).props.onClick();
    find(tapeHarness.tree, n => n.type === "button" && n.props?.["aria-label"] === "刷新盘口").props.onClick();
    await tapeHarness.flush();
    tapeHarness.dispose();

    // 3. StockDragonTigerPanel
    const dragonHarness = createHookHarness(StockDragonTigerPanel, { props: { code: "600519" } });
    dragonHarness.render();
    await dragonHarness.flush();
    assert.match(renderToStaticMarkup(dragonHarness.tree), /章盟主/);
    assert.match(renderToStaticMarkup(dragonHarness.tree), /上一交易日/);
    dragonHarness.dispose();

    // 4. TodayCockpitView interactive focus mode, sentinel filter, and expand toggles
    const manyHoldings = Array.from({ length: 20 }, (_, idx) => {
      const code = "600" + String(300 + idx);
      return { code, name: `持仓${idx + 1}`, secid: `1.${code}`, costPrice: 20, shares: 500 };
    });
    const cockpitHarness = createHookHarness(TodayCockpitView, {
      runEffects: false,
      props: {
        phase: { id: "intraday", label: "盘中实时", tip: "测试" },
        holdings: manyHoldings,
        favorites: [],
        watchlist: [],
        limitUps: [],
        notesApi: { store: { notes: [] } },
        tAssistant: { store: { items: [], trades: {} }, runtimes: {} },
        stockMonitors: { configs: {}, runtimes: {}, latestQuotes: {}, alerts: [] },
        copilotAlerts: [],
        live: false,
        isDefaultView: true,
        onToggleDefaultView: () => events.push(["toggleDefault"]),
        onOpenStock: s => events.push(["cockpitOpen", s.code]),
        onNavigate: v => events.push(["cockpitNav", v])
      }
    });
    cockpitHarness.render();
    find(cockpitHarness.tree, n => n.type === "button" && /专注我的股/.test(text(n))).props.onClick();
    cockpitHarness.render();
    find(cockpitHarness.tree, n => n.type === "button" && /全市场盘面/.test(text(n))).props.onClick();
    cockpitHarness.render();
    find(cockpitHarness.tree, n => n.type === "button" && /全部视图/.test(text(n))).props.onClick();
    cockpitHarness.render();
    find(cockpitHarness.tree, n => n.type === "button" && /展开全部 20 只哨兵标的/.test(text(n))).props.onClick();
    cockpitHarness.render();
    const holdingFilterBtn = walk(cockpitHarness.tree).find(n => n.type === "button" && n.props?.className?.includes("cockpit-filter-pill") && /持仓/.test(text(n)));
    holdingFilterBtn?.props?.onClick?.();
    cockpitHarness.render();
    cockpitHarness.dispose();

    assert.ok(events.some(e => e[0] === "goOpen" && e[1] === "300750"));
    assert.ok(events.some(e => e[0] === "goPlan" && e[1] === "300750"));
  });
});

test("TToolbox, DrawingWorkspace, and TToolboxChart render multi-pane indicators and persist horizontal/trend drawings", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_NOW });
  const TToolbox = TToolboxMod.default;
  const { DEFAULT_CHART_PREFERENCES } = TToolboxModelMod;

  const baseMs = Date.UTC(2026, 8, 1);
  const chartRows = Array.from({ length: 65 }, (_, idx) => {
    const day = new Date(baseMs + idx * 86400_000).toISOString().slice(0, 10);
    const close = 100 + idx * 0.6;
    return {
      date: day,
      open: close - 0.4,
      high: close + 1.2,
      low: close - 1.1,
      close,
      volume: 15000 + idx * 200,
      volumeUnit: "lots"
    };
  });

  await withHarnessEnv({
    stockApi: {
      getChart: async () => ({
        rows: chartRows,
        source: "同花顺日线",
        adjustment: "前复权",
        updatedAt: "2026-12-11T05:30:00.000Z",
        note: ""
      })
    }
  }, async () => {
    let prefs = { ...DEFAULT_CHART_PREFERENCES, overlays: ["MA", "BOLL"], panes: ["VOL", "MACD", "KDJ", "RSI"] };
    const setPreferences = updater => {
      prefs = typeof updater === "function" ? updater(prefs) : updater;
    };
    const tbHarness = createHookHarness(TToolbox, {
      props: {
        security: { code: "600519", name: "贵州茅台", secid: "1.600519", assetType: "stock" },
        live: true,
        analysis: null,
        display: { preferences: prefs, setPreferences }
      }
    });
    try {
      tbHarness.render();
      await tbHarness.flush();
      const tbHtml = renderToStaticMarkup(tbHarness.tree);
      assert.match(tbHtml, /个股分析工具箱/);
      assert.match(tbHtml, /同花顺日线 · 前复权/);

      // Exercise timeframe, adjustment, overlay, pane, and refresh buttons on TToolbox
      find(tbHarness.tree, n => n.type === "button" && text(n) === "MA").props.onClick();
      find(tbHarness.tree, n => n.type === "button" && text(n) === "MACD").props.onClick();
      find(tbHarness.tree, n => n.type === "button" && text(n) === "30分").props.onClick();
      find(tbHarness.tree, n => n.type === "select" && n.props?.["aria-label"] === "K线复权方式").props.onChange({ target: { value: "none" } });
      find(tbHarness.tree, n => n.type === "button" && text(n) === "刷新K线").props.onClick();

      // Exercise DrawingWorkspace + TToolboxChart directly
      const dwEl = find(tbHarness.tree, n => typeof n.type === "function" && n.props?.contextKey && n.props?.data);
      const dwHarness = createHookHarness(dwEl.type, { props: dwEl.props });
      dwHarness.render();
      find(dwHarness.tree, n => n.type === "button" && text(n) === "水平线").props.onClick();
      find(dwHarness.tree, n => n.type === "input" && n.props?.["aria-label"] === "水平线价格").props.onChange({ target: { value: "125.5" } });
      dwHarness.render();
      find(dwHarness.tree, n => n.type === "button" && text(n) === "添加水平线").props.onClick();
      dwHarness.render();
      assert.match(renderToStaticMarkup(dwHarness.tree), /125\.50/);

      // Exercise TToolboxChart interactions (zoom, pan, pointer move, keyboard)
      const chartEl = find(dwHarness.tree, n => typeof n.type === "function" && n.props?.indicators && n.props?.onDraw);
      chartEl.props.onDraw({
        kind: "trend",
        a: { date: chartRows[10].date, price: 105 },
        b: { date: chartRows[40].date, price: 124 }
      });
      dwHarness.render();
      const chartHarness = createHookHarness(chartEl.type, { runEffects: false, props: find(dwHarness.tree, n => typeof n.type === "function" && n.props?.indicators).props });
      chartHarness.render();
      const svgEl = find(chartHarness.tree, n => n.type === "svg");
      const mockRect = { left: 0, top: 0, width: 840, height: 420 };
      svgEl.props.onMouseMove?.({ clientX: 420, clientY: 160, currentTarget: { getBoundingClientRect: () => mockRect } });
      svgEl.props.onMouseDown?.({ button: 0, clientX: 200, clientY: 150, currentTarget: { getBoundingClientRect: () => mockRect }, preventDefault() {} });
      svgEl.props.onMouseUp?.({ clientX: 260, clientY: 140, currentTarget: { getBoundingClientRect: () => mockRect } });
      svgEl.props.onMouseLeave?.();
      svgEl.props.onWheel?.({ deltaY: -120, clientX: 420, currentTarget: { getBoundingClientRect: () => mockRect }, preventDefault() {} });
      chartHarness.render();
      for (const btn of walk(chartHarness.tree).filter(n => n.type === "button")) {
        btn.props.onClick?.();
      }
      chartHarness.dispose();

      // Select saved drawing, delete selected, undo, and clear
      const savedBtns = walk(dwHarness.tree).filter(n => n.type === "button" && /^1\./.test(text(n)));
      savedBtns[0]?.props.onClick();
      dwHarness.render();
      find(dwHarness.tree, n => n.type === "button" && text(n) === "删除选中").props.onClick();
      dwHarness.render();
      find(dwHarness.tree, n => n.type === "button" && text(n) === "撤销画线").props.onClick();
      dwHarness.render();
      find(dwHarness.tree, n => n.type === "button" && text(n) === "清空本周期").props.onClick();
      dwHarness.dispose();
    } finally {
      tbHarness.dispose();
    }
  });
});

test("AppWorkspaceRoutes wires cross-view navigation, queue forwarding, T-cost holding sync, and error-boundary recovery", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: PINNED_NOW });
  const { renderAppWorkspaceRoutes } = WorkspaceRoutesMod;
  const { initialSettings } = SettingsDomainMod;

  const sampleSec = { code: "600519", name: "贵州茅台", secid: "1.600519", assetType: "stock" };
  const secondSec = { code: "000858", name: "五粮液", secid: "0.000858", assetType: "stock" };
  const thirdSec = { code: "300750", name: "宁德时代", secid: "0.300750", assetType: "stock" };
  let holdingsState = [{ ...sampleSec, shares: 400, sellableShares: 200, sellableAsOf: "2026-12-11", costPrice: 1450, createdAt: "", updatedAt: "" }];
  const routeEvents = [];

  const baseProps = {
    view: "cockpit",
    setView: v => routeEvents.push(["setView", v]),
    researchView: false,
    dashboardMode: "analysis",
    informationTab: "all",
    setInformationTab: tab => routeEvents.push(["infoTab", tab]),
    watchlistNode: 1,
    setWatchlistNode: n => routeEvents.push(["watchNode", n]),
    analysisOrigin: { view: "dashboard", label: "返回涨停池" },
    observationReturnLabel: n => `返回 T+${n}`,
    originForView: v => ({ view: v, label: `返回 ${v}` }),
    navigateTo: v => routeEvents.push(["nav", v]),
    openAnalysis: (sec, origin, q) => routeEvents.push(["openAnalysis", typeof sec === "string" ? sec : sec.code, origin?.view, q?.length ?? 0]),
    analysisQueue: [secondSec, sampleSec, thirdSec],
    returnFromAnalysis: () => routeEvents.push(["return"]),
    loadSecurity: async () => {},
    latestAnalysis: { current: { security: sampleSec } },
    analysisRequestId: { current: 1 },
    payload: { security: sampleSec, quote: { latest: 1510 } },
    analysisTarget: sampleSec,
    loading: false,
    error: "",
    live: false,
    privacyMask: false,
    defaultCockpit: true,
    toggleDefaultCockpit: () => {},
    settings: initialSettings,
    settingsLoadState: "ready",
    persistSettings: async s => s,
    watchlist: [sampleSec],
    holdings: holdingsState,
    favoriteItems: [sampleSec],
    favoriteCodes: new Set(["600519"]),
    observationItems: [sampleSec],
    isFavorite: true,
    toggleFavorite: async () => {},
    removeObservation: async () => {},
    saveHoldings: async updater => {
      holdingsState = typeof updater === "function" ? updater(holdingsState) : updater;
      return true;
    },
    addFavoriteSecurity: async () => {},
    addFavoriteSecurities: async () => {},
    onOpenMonitor: () => {},
    onSaveMonitor: () => true,
    onBatchCompare: () => {},
    onAddToCompare: () => {},
    compareCodes: new Set(["600519"]),
    handleQuickHoldingTrade: () => {},
    showToast: msg => routeEvents.push(["toast", msg]),
    notes: { store: { notes: [] } },
    tAssistant: { store: { items: [], trades: {} }, runtimes: {} },
    stockMonitors: { configs: {}, runtimes: {}, latestQuotes: {}, alerts: [] },
    copilotPhase: { id: "intraday", label: "盘中", tip: "" },
    copilotAlerts: [],
    newsLiveQuotes: { "600519": { price: 1510, changePct: 1.5 } },
    addNoteToT: () => {},
    addNoteToMonitor: async () => {},
    discover: async () => {},
    discovering: false,
    limitUps: [{ code: "600519", name: "贵州茅台", secid: "1.600519" }],
    limitPoolMeta: null,
    failedBoardCache: { current: null },
    failedBoardViewState: { current: null },
    rememberFailedBoardCache: () => {},
    rememberFailedBoardViewState: () => {},
    sectorBoard: [],
    sectorExtra: { concepts: [] },
    sectorBoardLoading: false,
    sectorBoardError: "",
    sectorLegacyOpen: true,
    setSectorLegacyOpen: fn => { if (typeof fn === "function") fn(true); },
    loadSectorBoard: async () => true,
    compareCandidates: [sampleSec, secondSec],
    reviewMounted: false,
    portfolioActive: true,
    portfolioMounted: true,
    portfolioInitialSecurities: [sampleSec],
    portfolioBack: () => {},
    portfolioOpenSingle: () => {},
    portfolioOpenSecurity: () => {},
    openBacktest: () => routeEvents.push(["openBacktest"]),
    backtestCenterMode: "leaderboard",
    setBacktestCenterMode: m => routeEvents.push(["btMode", m]),
    openLeaderboard: () => routeEvents.push(["openLb"]),
    backtestDraft: { strategyContext: null },
    setBacktestDraft: () => {},
    backtestLoading: false,
    backtestError: "",
    backtestResult: null,
    backtestRunRecord: null,
    backtestHistory: [],
    backtestProfileComparisons: [],
    backtestEntryContext: null,
    invalidateBacktests: () => {},
    runBacktest: async () => {},
    runBacktestProfileComparisons: async () => {},
    applyBacktestProfileWithGovernance: () => {},
    loadBacktestRecord: () => {},
    exportBacktestPayload: () => {},
    exportCurrentBacktest: () => {},
    applyCurrentBacktestToPaper: () => {},
    applyHistoryToSettings: async () => {},
    clearBacktestHistory: async () => {},
    updateBacktestTargetContext: () => {},
    executionDecisionLog: [],
    clearExecutionDecisionLog: () => {},
    paperSummary: {
      normalized: { openPositions: [], cash: 100000 },
      equity: 100000,
      openValue: 0,
      openPnl: 0,
      openPnlPercent: 0,
      cumulativeRealizedPnl: 0,
      closedCount: 0,
      winCount: 0
    },
    paperExecutionReadiness: null,
    paperCurrentPositions: [],
    canPaperTrade: false,
    latestExecutionDecision: null,
    executePaperTrade: () => {},
    closePaperTradeForCurrent: () => {},
    closePaperTradeForCode: () => {},
    closeAllPaperTrades: () => {},
    confirmPaperSettlementForCode: () => {},
    refreshPaperPositions: async () => {},
    settingsCategory: "data",
    settingsRequestSeq: 0,
    openSettings: cat => routeEvents.push(["openSettings", cat]),
    sourceHealth: null
  };

  await withHarnessEnv({}, async () => {
    const views = [
      "cockpit", "dashboard", "previous-limit-up-failed", "favorites", "holdings", "watchlist",
      "beijing", "hsgt", "bonds", "etf", "sectors", "news", "signals", "ai-picks", "factors",
      "ai-agent", "decision", "notes", "t-assistant", "compare", "review", "backtest", "settings"
    ];
    for (const view of views) {
      const tree = renderAppWorkspaceRoutes({
        ...baseProps,
        view,
        researchView: view === "signals"
      });
      for (const node of walk(tree)) {
        const p = node?.props || {};
        p.onReturnHome?.();
        p.onOpenStock?.(sampleSec, [sampleSec]);
        p.onOpenSecurity?.(sampleSec, [sampleSec]);
        p.onOpen?.(sampleSec, [sampleSec]);
        p.onNavigate?.("backtest");
        p.onNavigate?.("signals");
        p.onNavigateView?.("compare");
        p.onToggleWatch?.();
        p.onPrevStock?.();
        p.onNextStock?.();
        p.onAdd?.(sampleSec);
        p.isFavorite?.("600519");
        p.onRetry?.();
        p.onAddFavorite?.(sampleSec);
        p.onToggleFavorite?.(sampleSec);
        p.onClosePaperPosition?.("600519");
        p.onOpenPaperStock?.(sampleSec);
        p.onRefresh?.();
        p.onContentTypeChange?.("flash");
        p.onBatchAddFavorites?.([sampleSec]);
        p.onOpenAiPicks?.();
        p.onOpenSettings?.();
        p.onOpenSignals?.();
        p.onAddMonitor?.(sampleSec, null);
        p.onDraftChange?.(baseProps.backtestDraft);
        p.onOpenPortfolio?.();
        if (view === "sectors" && node.type === "summary") {
          p.onClick?.({ preventDefault() {} });
        }
        if (view === "t-assistant" && typeof p.onSyncCostToHolding === "function") {
          await p.onSyncCostToHolding("600519", 400, 1442.5, "贵州茅台", 200);
          await p.onSyncCostToHolding("113050", 10, 118.25, "南银转债");
        }
        if (view === "settings" && typeof p.onSave === "function") {
          await p.onSave(initialSettings);
        }
      }
    }

    assert.equal(holdingsState.find(h => h.code === "600519").costPrice, 1442.5);
    assert.equal(holdingsState.find(h => h.code === "113050").sellableShares, 10);
    assert.ok(routeEvents.some(e => e[0] === "toast" && /设置已保存/.test(e[1])));
  });
});
