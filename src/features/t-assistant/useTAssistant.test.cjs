"use strict";

const assert = require("node:assert/strict");
const { before, after, test } = require("node:test");
const { registerTypeScript } = require("../../../qa/register-typescript.cjs");
const { createHookHarness } = require("../../../qa/research-hook-harness.cjs");

let useTAssistant;
let resetSafeStorageCache;
let restore;

before(() => {
  restore = registerTypeScript();
  ({ useTAssistant } = require("./useTAssistant.ts"));
  ({ resetSafeStorageCache } = require("../../safeStorage.ts"));
});

after(() => restore?.());

test("H5: removeStock clears sharesRef, prevents 250ms flush resurrection, and re-add fetches fresh time-share", async () => {
  const prevWindow = global.window;
  const prevDocument = global.document;
  const prevNavigator = global.navigator;
  const origSetTimeout = global.setTimeout;
  const origClearTimeout = global.clearTimeout;

  const store = new Map();
  const pendingTimers = [];
  let chartCalls = 0;

  global.setTimeout = (fn, ms) => {
    const id = { fn, ms, cleared: false };
    pendingTimers.push(id);
    return id;
  };
  global.clearTimeout = (id) => {
    if (id && typeof id === "object") id.cleared = true;
  };
  global.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  Object.defineProperty(global, "navigator", { value: { onLine: true }, configurable: true });

  const makeTimeShareResponse = (price) => ({
    source: "eastmoney",
    preClose: 10,
    rows: [
      { date: "2026-11-20 09:30", open: price, high: price, low: price, close: price, avg: price, volume: 1000, amount: price * 100000 },
      { date: "2026-11-20 09:31", open: price, high: price, low: price, close: price, avg: price, volume: 1200, amount: price * 120000 }
    ]
  });

  global.window = {
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); }
    },
    setInterval: () => 1,
    clearInterval() {},
    addEventListener() {},
    removeEventListener() {},
    stockApi: {
      getChart: async (_security, frame) => {
        if (frame === "time") {
          chartCalls += 1;
          return makeTimeShareResponse(chartCalls === 1 ? 10.5 : 11.2);
        }
        return { rows: [] };
      }
    }
  };
  resetSafeStorageCache();

  const flushTimers = () => {
    const batch = pendingTimers.splice(0, pendingTimers.length);
    for (const timer of batch) {
      if (!timer.cleared) timer.fn();
    }
  };

  const harness = createHookHarness(() => useTAssistant({ live: false, onAlert: () => {} }));
  try {
    harness.render();
    // 1. Add stock 600519 -> triggers initial time-share fetch
    const err1 = harness.tree.addStock({ code: "600519", name: "贵州茅台", secid: "1.600519" });
    assert.equal(err1, "");
    harness.render();
    await harness.flush();
    assert.equal(chartCalls, 1, "first add should fetch time-share");
    assert.ok(pendingTimers.some((t) => !t.cleared && t.ms === 250), "250ms flush timer should be scheduled");

    // 2. Remove stock BEFORE 250ms flush runs, then run the pending 250ms flush
    harness.tree.removeStock("600519");
    harness.render();
    flushTimers();
    harness.render();
    assert.equal(harness.tree.store.items.length, 0);
    assert.equal(harness.tree.runtimes["600519"], undefined, "removed stock must not resurrect on 250ms flush");

    // 3. Re-add stock 600519 -> must fetch fresh time-share because sharesRef was cleared
    const err2 = harness.tree.addStock({ code: "600519", name: "贵州茅台", secid: "1.600519" });
    assert.equal(err2, "");
    harness.render();
    await harness.flush();
    flushTimers();
    harness.render();
    assert.equal(chartCalls, 2, "re-adding removed stock must fetch fresh time-share data");
    assert.equal(harness.tree.runtimes["600519"]?.share?.points.at(-1)?.price, 11.2);
  } finally {
    harness.dispose();
    global.setTimeout = origSetTimeout;
    global.clearTimeout = origClearTimeout;
    resetSafeStorageCache();
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document; else global.document = prevDocument;
    if (prevNavigator === undefined) delete global.navigator;
    else Object.defineProperty(global, "navigator", { value: prevNavigator, configurable: true });
  }
});

test("H6: name-detected T+0 ETFs (513100 纳指ETF, 159934 黄金ETF) preserve tShares > sellableShares in addStock and updateConfig", () => {
  const prevWindow = global.window;
  const prevDocument = global.document;
  const prevNavigator = global.navigator;
  const store = new Map();

  global.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  Object.defineProperty(global, "navigator", { value: { onLine: true }, configurable: true });
  global.window = {
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); }
    },
    setInterval: () => 1,
    clearInterval() {},
    addEventListener() {},
    removeEventListener() {},
    stockApi: {
      getChart: async () => ({ rows: [] })
    }
  };
  resetSafeStorageCache();

  const harness = createHookHarness(() => useTAssistant({ live: false, onAlert: () => {} }));
  try {
    harness.render();

    // 1. Cross-border ETF: 513100 纳指ETF with sellableShares (0) < tShares (500)
    const err1 = harness.tree.addStock(
      { code: "513100", name: "纳指ETF", secid: "1.513100" },
      { baseShares: 1000, sellableShares: 0, tShares: 500, tradingRule: "auto" }
    );
    assert.equal(err1, "");
    harness.render();
    const nasdaq = harness.tree.store.items.find((item) => item.code === "513100");
    assert.equal(nasdaq?.config.tShares, 500, "addStock must preserve tShares for name-detected T+0 ETF 513100");

    harness.tree.updateConfig("513100", { sellableShares: 100, tShares: 800 });
    harness.render();
    const nasdaqUpdated = harness.tree.store.items.find((item) => item.code === "513100");
    assert.equal(nasdaqUpdated?.config.tShares, 800, "updateConfig must preserve tShares for name-detected T+0 ETF 513100");

    // 2. Commodity ETF: 159934 黄金ETF with sellableShares (200) < tShares (600)
    const err2 = harness.tree.addStock(
      { code: "159934", name: "黄金ETF", secid: "0.159934" },
      { baseShares: 1000, sellableShares: 200, tShares: 600, tradingRule: "auto" }
    );
    assert.equal(err2, "");
    harness.render();
    const gold = harness.tree.store.items.find((item) => item.code === "159934");
    assert.equal(gold?.config.tShares, 600, "addStock must preserve tShares for name-detected T+0 ETF 159934");

    harness.tree.updateConfig("159934", { sellableShares: 100, tShares: 900 });
    harness.render();
    const goldUpdated = harness.tree.store.items.find((item) => item.code === "159934");
    assert.equal(goldUpdated?.config.tShares, 900, "updateConfig must preserve tShares for name-detected T+0 ETF 159934");
  } finally {
    harness.dispose();
    resetSafeStorageCache();
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document; else global.document = prevDocument;
    if (prevNavigator === undefined) delete global.navigator;
    else Object.defineProperty(global, "navigator", { value: prevNavigator, configurable: true });
  }
});
