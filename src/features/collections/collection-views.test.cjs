"use strict";

const assert = require("node:assert/strict");
const { after, test } = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { registerTypeScript } = require("../../../qa/register-typescript.cjs");

const previousCssLoader = require.extensions[".css"];
require.extensions[".css"] = () => {};
const restoreTypeScript = registerTypeScript();
const { FavoritesView, HoldingsView, WatchlistView } = require("./CollectionViews.tsx");
const { initialSettings } = require("../../domain/settings.ts");

const noop = () => {};

test("favorites feature retains monitor status, stock actions, and alert content", () => {
  const markup = renderToStaticMarkup(React.createElement(FavoritesView, {
    items: [{ code: "600519", name: "贵州茅台", thscode: "600519.SH", createdAt: "2026-10-17T00:00:00.000Z" }],
    monitors: {
      configs: {}, runtimes: {}, latestQuotes: {}, refreshing: false, storageError: "", save: noop,
      alerts: [{ id: "alert-1", name: "贵州茅台", code: "600519", triggeredAt: "2026-10-17T00:00:00.000Z", detail: "涨幅达到提醒阈值" }]
    },
    live: false,
    onOpen: noop,
    onRemove: noop
  }));

  for (const marker of ["自选监控", "贵州茅台", "设置条件", "最近提醒"]) {
    assert.ok(markup.includes(marker), `missing favorites marker: ${marker}`);
  }
});

test("holdings feature retains summary, entry form, table, and empty state", () => {
  const markup = renderToStaticMarkup(React.createElement(HoldingsView, {
    items: [],
    settings: initialSettings,
    live: false,
    onSave: async () => true,
    onOpen: noop
  }));

  for (const marker of ["持仓总览", "持仓市值", "录入或更新持仓", "保存持仓", "持仓明细", "还没有录入持仓"]) {
    assert.ok(markup.includes(marker), `missing holdings marker: ${marker}`);
  }
});

test("watchlist feature retains node filters and stock rows; the ladder lives on the limit-up monitor", () => {
  const markup = renderToStaticMarkup(React.createElement(WatchlistView, {
    items: [{ code: "600519", name: "贵州茅台", thscode: "600519.SH", createdAt: "2026-10-17T00:00:00.000Z", observationNode: "T+1", limitDate: "2026-10-16" }],
    activeNode: "all",
    onNodeChange: noop,
    onOpen: noop,
    onRemove: noop
  }));

  for (const marker of ["十日观察池", "全部十日", "T+10", "贵州茅台"]) {
    assert.ok(markup.includes(marker), `missing watchlist marker: ${marker}`);
  }
  assert.equal(markup.includes("连板梯队"), false, "连板梯队已移到涨停监控，观察池只保留观察表");
});


test("observation filtering exposes visible coverage and links the trading-day explanation to the table", () => {
  const items = [
    { code: "600001", name: "第一只", observationNode: "T+1", limitDate: "2026-10-23", consecutiveBoards: 2 },
    { code: "600002", name: "第二只", observationNode: "T+1", limitDate: "2026-10-23" },
    { code: "600003", name: "第三只", observationNode: "T+2", limitDate: "2026-10-22" }
  ];
  const markup = renderToStaticMarkup(React.createElement(WatchlistView, { items, activeNode: "T+1", onNodeChange: noop, onOpen: noop, onRemove: noop }));
  const describedBy = markup.match(/<table[^>]*aria-describedby="([^"]+)"/);
  assert.ok(describedBy, "the table must expose the meaning of T+n and historical board counts");
  const description = markup.match(new RegExp('<p[^>]*id="'+describedBy[1]+'"[^>]*>([\\s\\S]*?)</p>'));
  assert.ok(description, "the linked explanation is visible alongside the table");
  assert.match(description[1], /2.*3.*T\+1.*交易日.*连板.*涨停日/);
  assert.equal((markup.match(/class="watch-row-number"/g) || []).length, 2);
  assert.doesNotMatch(markup, /第三只<\/strong>/);
});

test("watchlist renders sortable quote columns and a quote status line", () => {
  const items = [
    { code: "300059", name: "东方财富", thscode: "300059.SZ", observationNode: "T+1", limitDate: "2026-11-19" },
    { code: "600001", name: "停牌股", thscode: "600001.SH", observationNode: "T+1", limitDate: "2026-11-19" }
  ];
  const markup = renderToStaticMarkup(React.createElement(WatchlistView, {
    items,
    activeNode: "all",
    quotes: { "300059": { latest: 22.5, changePct: 3.21 }, "600001": { latest: 11, changePct: 0, tradeStatus: "suspended" } },
    onNodeChange: noop,
    onOpen: noop,
    onRemove: noop
  }));
  assert.match(markup, /aria-sort="none"/, "未排序列仍给出 aria-sort");
  assert.match(markup, /watch-sort-btn/, "现价与涨跌幅表头是可点击的排序按钮");
  const status = markup.match(/<p[^>]*class="watch-quote-status"[^>]*>([\s\S]*?)<\/p>/);
  assert.ok(status, "行情状态行紧贴在说明文字下方");
  assert.match(status[1], /行情 2\/2 只/);
  assert.match(status[1], /上涨 1 · 下跌 0 · 平 1 · 涨停 0/);
  assert.match(markup, /停牌/);
});

test("holdings view exposes entry mode tabs, stop-loss banner, and privacy mask mode", () => {
  const markup = renderToStaticMarkup(React.createElement(HoldingsView, {
    items: [{ code: "600519", name: "贵州茅台", secid: "1.600519", shares: 300, costPrice: 1450, createdAt: "", updatedAt: "" }],
    settings: initialSettings,
    live: false,
    privacyMask: true,
    monitors: { configs: {}, runtimes: {}, latestQuotes: {}, alerts: [], refreshing: false, storageError: "", save: noop, remove: noop },
    onTransferToT: noop,
    onSave: async () => true,
    onOpen: noop
  }));

  for (const marker of ["加减仓记账", "粘贴批量导入", "一键加 -5% 止损", "转做T", "*** 股", "未设止损预警"]) {
    assert.ok(markup.includes(marker), `missing enhanced holdings marker: ${marker}`);
  }
  assert.equal(markup.includes("300 股"), false, "privacyMask should mask share count");
});

test("HoldingsView preserves and clamps sellableShares on edit and batch-clears holding alerts via clearAlerts(codes)", async () => {
  const { createHookHarness, find, walk, text } = require("../../../qa/research-hook-harness.cjs");
  const prevWindow = global.window;
  const savedSnapshots = [];
  const clearAlertsCalls = [];
  const ackAlertCalls = [];
  let currentItems = [
    { code: "600519", name: "贵州茅台", secid: "1.600519", shares: 500, sellableShares: 300, costPrice: 1450, note: "底仓", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }
  ];
  global.window = {
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    addEventListener() {},
    removeEventListener() {},
    stockApi: {
      search: async (q) => q === "600519" ? [{ code: "600519", name: "贵州茅台", secid: "1.600519" }] : [],
      getQuoteSnapshot: async () => ({ quote: { latest: 1500, preClose: 1480, changePct: 1.35 }, updatedAt: "2026-11-22T02:00:00.000Z" })
    }
  };
  try {
    const harness = createHookHarness(() => HoldingsView({
      items: currentItems,
      settings: initialSettings,
      live: false,
      monitors: {
        configs: {},
        runtimes: {},
        latestQuotes: {},
        refreshing: false,
        storageError: "",
        save: () => true,
        remove: () => true,
        alerts: [
          { id: "a1", code: "600519", name: "贵州茅台", triggeredAt: "2026-11-22T02:00:00.000Z", detail: "跌破止损" },
          { id: "a2", code: "600519", name: "贵州茅台", triggeredAt: "2026-11-22T02:05:00.000Z", detail: "涨超 3%" },
          { id: "a3", code: "000001", name: "平安银行", triggeredAt: "2026-11-22T02:06:00.000Z", detail: "非持仓预警" }
        ],
        ackAlert: (id) => ackAlertCalls.push(id),
        clearAlerts: (codes) => clearAlertsCalls.push(codes)
      },
      onSave: async (updater) => {
        currentItems = updater(currentItems);
        savedSnapshots.push(currentItems);
        return true;
      },
      onOpen: noop
    }), { runEffects: false });
    harness.render();

    // 1. Batch clear holding alerts must use clearAlerts([...holdingCodeSet]) once instead of N ackAlert calls
    const clearBtn = find(harness.tree, n => n.type === "button" && /清空持仓预警/.test(text(n)));
    assert.ok(clearBtn, "should render clear holding alerts button");
    clearBtn.props.onClick();
    assert.deepEqual(clearAlertsCalls, [["600519"]]);
    assert.deepEqual(ackAlertCalls, []);

    // 2. Editing cost/note must preserve sellableShares (300)
    const editBtn = find(harness.tree, n => n.type === "button" && text(n).trim() === "编辑");
    editBtn.props.onClick();
    harness.render();
    const formInputs = walk(harness.tree).filter(n => n.type === "input");
    const costInput = formInputs.find(n => String(n.props.value) === "1450");
    assert.ok(costInput, "cost input should be populated");
    costInput.props.onChange({ target: { value: "1460" } });
    harness.render();
    const form = find(harness.tree, n => n.type === "form");
    await form.props.onSubmit({ preventDefault() {} });
    assert.equal(savedSnapshots.length, 1);
    assert.equal(savedSnapshots[0][0].costPrice, 1460);
    assert.equal(savedSnapshots[0][0].sellableShares, 300, "editing cost must preserve sellableShares");

    // 3. Reducing shares below sellableShares must clamp sellableShares to new shares
    harness.render();
    const editBtn2 = find(harness.tree, n => n.type === "button" && text(n).trim() === "编辑");
    editBtn2.props.onClick();
    harness.render();
    const sharesInput = walk(harness.tree).find(n => n.type === "input" && String(n.props.value) === "500");
    assert.ok(sharesInput, "shares input should be populated");
    sharesInput.props.onChange({ target: { value: "200" } });
    harness.render();
    const form2 = find(harness.tree, n => n.type === "form");
    await form2.props.onSubmit({ preventDefault() {} });
    assert.equal(savedSnapshots.length, 2);
    assert.equal(savedSnapshots[1][0].shares, 200);
    assert.equal(savedSnapshots[1][0].sellableShares, 200, "reducing shares must clamp sellableShares");

    harness.dispose();
  } finally {
    if (prevWindow === undefined) delete global.window;
    else global.window = prevWindow;
  }
});

test("H4: HoldingsView.refreshQuotes falls back on partial/empty batch responses and normalizes row.price to latest", async () => {
  const { createHookHarness, text } = require("../../../qa/research-hook-harness.cjs");
  const prevWindow = global.window;
  const prevDocument = global.document;
  const items = [
    { code: "600519", name: "贵州茅台", secid: "1.600519", shares: 100, costPrice: 1500, createdAt: "", updatedAt: "" },
    { code: "830001", name: "北交样本", secid: "0.830001", shares: 200, costPrice: 10, createdAt: "", updatedAt: "" },
    { code: "000001", name: "平安银行", secid: "0.000001", shares: 100, costPrice: 10, createdAt: "", updatedAt: "" }
  ];

  const runRefreshCase = async ({ batchQuotes, snapshots }) => {
    const singleRequested = [];
    global.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
    global.window = {
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      addEventListener() {},
      removeEventListener() {},
      stockApi: {
        getBatchQuotes: async () => batchQuotes,
        getQuoteSnapshot: async (sec) => {
          singleRequested.push(sec.code);
          return snapshots[sec.code] ?? null;
        }
      }
    };
    const harness = createHookHarness(() => HoldingsView({
      items,
      settings: initialSettings,
      live: false,
      onSave: async () => true,
      onOpen: noop
    }), { runEffects: true });
    try {
      harness.render();
      await harness.flush();
      await harness.flush();
      return { renderedText: text(harness.tree), singleRequested };
    } finally {
      harness.dispose();
    }
  };

  try {
    // (a) Partial batch misses (missing BSE code + invalid latest: 0) fall back ONLY for missing/invalid items
    const partial = await runRefreshCase({
      batchQuotes: {
        quotes: {
          "600519": { code: "600519", latest: 1550, preClose: 1500, changePct: 3.33, quoteAt: "2026-11-28T02:00:00Z" },
          "000001": { code: "000001", latest: 0, preClose: 10, changePct: 0 }
        },
        missing: ["830001"],
        source: "eastmoney",
        fetchedAt: "2026-11-28T02:00:00Z"
      },
      snapshots: {
        "830001": { quote: { latest: 12.5, preClose: 12, changePct: 4.17 }, updatedAt: "2026-11-28T02:00:01Z" },
        "000001": { quote: { latest: 11.2, preClose: 11, changePct: 1.82 }, updatedAt: "2026-11-28T02:00:01Z" }
      }
    });
    assert.deepEqual(partial.singleRequested.sort(), ["000001", "830001"], "only missing/invalid holdings should fall back");
    assert.ok(partial.renderedText.includes("1550.00"), "batch hit renders live price");
    assert.ok(partial.renderedText.includes("12.50"), "missing BSE holding renders fallback price");
    assert.ok(partial.renderedText.includes("11.20"), "invalid batch holding renders fallback price");

    // (b) Empty non-throwing batch response falls back to getQuoteSnapshot for every holding
    const empty = await runRefreshCase({
      batchQuotes: { quotes: {}, missing: ["600519", "830001", "000001"], source: "eastmoney", fetchedAt: "2026-11-28T02:00:00Z" },
      snapshots: {
        "600519": { quote: { latest: 1560, preClose: 1500, changePct: 4 }, updatedAt: "2026-11-28T02:00:02Z" },
        "830001": { quote: { latest: 13.0, preClose: 12, changePct: 8.33 }, updatedAt: "2026-11-28T02:00:02Z" },
        "000001": { quote: { latest: 11.5, preClose: 11, changePct: 4.55 }, updatedAt: "2026-11-28T02:00:02Z" }
      }
    });
    assert.deepEqual(empty.singleRequested.sort(), ["000001", "600519", "830001"], "empty non-throwing batch must fall back for all items");
    assert.ok(empty.renderedText.includes("1560.00") && empty.renderedText.includes("13.00") && empty.renderedText.includes("11.50"));

    // (c) row.price-only batch row is normalized to latest without triggering fallback
    const priceOnly = await runRefreshCase({
      batchQuotes: {
        quotes: [
          { code: "600519", price: 1520, preClose: 1500, changePct: 1.33, updatedAt: "2026-11-28T02:00:03Z" },
          { code: "830001", price: 10.8, preClose: 10, changePct: 8, updatedAt: "2026-11-28T02:00:03Z" },
          { code: "000001", price: 10.4, preClose: 10, changePct: 4, updatedAt: "2026-11-28T02:00:03Z" }
        ],
        missing: [],
        source: "tencent",
        fetchedAt: "2026-11-28T02:00:03Z"
      },
      snapshots: {}
    });
    assert.deepEqual(priceOnly.singleRequested, [], "price-only valid batch rows must not trigger single fallback");
    assert.ok(priceOnly.renderedText.includes("1520.00"), "normalized latest price must render for 600519");
    assert.ok(priceOnly.renderedText.includes("10.80"), "normalized latest price must render for 830001");
    assert.ok(priceOnly.renderedText.includes("10.40"), "normalized latest price must render for 000001");
  } finally {
    if (prevWindow === undefined) delete global.window;
    else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document;
    else global.document = prevDocument;
  }
});

test("M6: FavoritesView displays live sample freshness from evaluation.runtime.lastSampleAt on flat/limit-locked stocks", () => {
  const sampleMs = Date.parse("2026-11-28T02:15:30.000Z"); // 10:15:30 Asia/Shanghai
  const markup = renderToStaticMarkup(React.createElement(FavoritesView, {
    items: [{ code: "600519", name: "贵州茅台", thscode: "600519.SH", createdAt: "2026-10-17T00:00:00.000Z" }],
    monitors: {
      configs: { "600519": { enabled: true, mode: "all", cooldownMinutes: 5, conditions: [{ id: "p", field: "latest", operator: "gte", value: 1600 }] } },
      runtimes: {
        "600519": {
          status: "watching",
          shouldAlert: false,
          detail: "监控中，尚未满足条件",
          runtime: { configSignature: "sig", initialized: true, matched: false, lastAlertAt: null, lastSampleAt: sampleMs }
        }
      },
      latestQuotes: {
        "600519": { quote: { latest: 1500, changePct: 0 }, updatedAt: "2026-11-28T01:30:00.000Z" }
      },
      refreshing: false,
      storageError: "",
      save: noop,
      alerts: []
    },
    live: true,
    onOpen: noop,
    onRemove: noop
  }));
  assert.match(markup, /最近获取 10:15:30/, "must display runtime.lastSampleAt rather than frozen snapshot.updatedAt (09:30:00)");
});

test("watch-desk upgrade: sortFavoriteItems, buildQuickVolatilityMonitorConfig, inline quick-add, and LimitUpPool slices work end-to-end", () => {
  const { sortFavoriteItems, buildQuickVolatilityMonitorConfig } = require("./CollectionViews.tsx");
  const { normalizeStockMonitorConfig } = require("../../stockMonitorRules.ts");
  const { filterLimitPoolSlice } = require("../dashboard/LimitUpPool.tsx");
  const LimitUpPool = require("../dashboard/LimitUpPool.tsx").default;

  const cfg = normalizeStockMonitorConfig(buildQuickVolatilityMonitorConfig(3));
  assert.ok(cfg && cfg.enabled && cfg.mode === "any");
  assert.equal(cfg.conditions.length, 2);

  const items = [{ code: "600519", name: "甲" }, { code: "300750", name: "乙" }, { code: "002594", name: "丙" }];
  const changes = { "600519": -1.2, "300750": 4.5, "002594": null };
  assert.deepEqual(sortFavoriteItems(items, "gain", c => changes[c]).map(x => x.code), ["300750", "600519", "002594"]);
  assert.deepEqual(sortFavoriteItems(items, "loss", c => changes[c]).map(x => x.code), ["600519", "300750", "002594"]);

  const favMarkup = renderToStaticMarkup(React.createElement(FavoritesView, {
    items: [{ code: "600519", name: "贵州茅台", thscode: "600519.SH", createdAt: "2026-10-17T00:00:00.000Z" }],
    monitors: { configs: {}, runtimes: {}, latestQuotes: {}, refreshing: false, storageError: "", save: () => true, alerts: [] },
    live: true,
    onAddFavorite: noop,
    onOpen: noop,
    onRemove: noop
  }));
  assert.match(favMarkup, /搜索股票加入自选/);
  assert.match(favMarkup, /一键开 ±3% 异动提醒/);
  assert.match(favMarkup, /±3%异动/);
  assert.match(favMarkup, /刷新行情/);

  const poolSample = [
    { code: "600519", name: "甲", consecutiveBoards: 0, openBoardCount: 0, liveSealStatus: "broken", latest: 10, changePct: 5 },
    { code: "300750", name: "乙", consecutiveBoards: 1, openBoardCount: 0, latest: 20, changePct: 20 },
    { code: "000158", name: "丙", consecutiveBoards: 4, openBoardCount: 2, latest: 30, changePct: 10 },
    { code: "920304", name: "丁", consecutiveBoards: 2, openBoardCount: 0, latest: 15, changePct: 30 }
  ];
  assert.deepEqual(filterLimitPoolSlice(poolSample, "multi").map(x => x.code), ["000158", "920304"]);
  assert.deepEqual(filterLimitPoolSlice(poolSample, "first").map(x => x.code), ["300750"]);
  assert.deepEqual(filterLimitPoolSlice(poolSample, "elastic").map(x => x.code), ["300750", "920304"]);
  assert.deepEqual(filterLimitPoolSlice(poolSample, "diverged").map(x => x.code), ["600519", "000158"]);

  const poolMarkup = renderToStaticMarkup(React.createElement(LimitUpPool, {
    items: poolSample,
    live: false,
    onOpen: noop,
    onAdd: noop
  }));
  assert.doesNotMatch(poolMarkup, />0板</, "0 consecutiveBoards must never render as 0板");
  assert.match(poolMarkup, /涨停池快捷筛选/);
  assert.match(poolMarkup, /20\/30cm/);
  assert.match(poolMarkup, /分歧\/炸板/);
});

after(() => {
  restoreTypeScript?.();
  if (previousCssLoader) require.extensions[".css"] = previousCssLoader;
  else delete require.extensions[".css"];
});
