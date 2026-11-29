"use strict";

const assert = require("node:assert/strict");
const { before, after, test } = require("node:test");
const { registerTypeScript } = require("../qa/register-typescript.cjs");
let polling;
let reconcile;
let evaluate;
let restore;
before(() => { restore = registerTypeScript(); const module = require("./useStockMonitors.ts"); polling = module.createStockMonitorPolling; reconcile = module.reconcileStockMonitorRuntimes; evaluate = require("./stockMonitorRules.ts").evaluateStockMonitor; });
after(() => restore?.());

const config = { enabled: true, mode: "all", cooldownMinutes: 5, conditions: [{ id: "price", field: "latest", operator: "gte", value: 10 }] };
const items = Array.from({ length: 9 }, (_, index) => ({ code: `60000${index}`, name: `股票${index}`, secid: `1.60000${index}` }));
const configs = Object.fromEntries(items.map(item => [item.code, config]));

test("stock polling never exceeds four external requests, including a config change mid-flight", async () => {
  let active = 0;
  let peak = 0;
  let started = 0;
  const gates = [];
  const accepted = [];
  const poller = polling({
    getSnapshot: () => new Promise(resolve => { active += 1; started += 1; peak = Math.max(active, peak); gates.push(() => { active -= 1; resolve({ quote: { latest: 11 } }); }); }),
    onSnapshot: item => accepted.push(item.code),
    onError: () => {},
    onRefreshing: () => {}
  });
  poller.configure(items, configs, true);
  const done = poller.poll();
  assert.equal(started, 4);
  await poller.poll();
  assert.equal(started, 4);
  poller.configure(items.slice(0, 2), configs, true);
  await poller.poll();
  assert.equal(started, 4);
  while (gates.length) { gates.shift()(); await new Promise(resolve => setImmediate(resolve)); }
  await done;
  assert.equal(peak, 4);
  assert.deepEqual(accepted.sort(), ["600000", "600001"]);
});

test("pausing invalidates late quote responses and stops queued securities", async () => {
  const gates = [];
  let accepted = 0;
  let failed = 0;
  const poller = polling({
    getSnapshot: () => new Promise((resolve, reject) => gates.push({ resolve, reject })),
    onSnapshot: () => { accepted += 1; },
    onError: () => { failed += 1; },
    onRefreshing: () => {}
  });
  poller.configure(items, configs, true);
  const done = poller.poll();
  assert.equal(gates.length, 4);
  poller.configure(items, configs, false);
  gates.forEach((gate, index) => index === 0 ? gate.reject(new Error("late failure")) : gate.resolve({ quote: { latest: 11 } }));
  await done;
  assert.equal(accepted, 0);
  assert.equal(failed, 0);
  assert.equal(gates.length, 4);
  await poller.poll();
  assert.equal(gates.length, 4);
});

test("one quote failure does not interrupt later stocks and disabled rules do not request quotes", async () => {
  const accepted = [];
  const failed = [];
  const requested = [];
  const poller = polling({
    getSnapshot: async item => { requested.push(item.code); if (item.code === "600000") throw new Error("offline"); return { quote: { latest: 11 } }; },
    onSnapshot: item => accepted.push(item.code),
    onError: item => failed.push(item.code),
    onRefreshing: () => {}
  });
  poller.configure(items, { ...configs, "600001": { ...config, enabled: false } }, true);
  await poller.poll();
  assert.equal(requested.length, 8);
  assert.equal(accepted.length, 7);
  assert.deepEqual(failed, ["600000"]);
  assert.equal(requested.includes("600001"), false);
});

test("a metadata-only watchlist refresh does not discard in-flight samples", async () => {
  let resolve;
  let accepted = 0;
  let requested = 0;
  const poller = polling({ getSnapshot: () => { requested += 1; return requested === 1 ? new Promise(done => { resolve = done; }) : Promise.resolve({ quote: { latest: 11 } }); }, onSnapshot: () => { accepted += 1; }, onError: () => {}, onRefreshing: () => {} });
  poller.configure(items.slice(0, 1), configs, true);
  const done = poller.poll();
  poller.configure([{ ...items[0], name: "更新后的名称" }], { ...configs }, true);
  resolve({ quote: { latest: 11 } });
  await done;
  assert.equal(requested, 1);
  assert.equal(accepted, 1);
});

test("only a changed stock rule or live pause resets an established baseline", () => {
  const now = Date.parse("2026-09-30T02:00:00Z");
  const quote = (latest, offset) => ({ quote: { latest, source: "eastmoney" }, updatedAt: new Date(now + offset).toISOString() });
  const initial = evaluate(config, quote(9, 0), undefined, now);
  const runtimes = { "600000": initial, "600001": initial };
  const changed = { ...configs, "600001": { ...config, conditions: [{ ...config.conditions[0], value: 12 }] } };
  const reconciled = reconcile(runtimes, items.map(item => ({ ...item })), changed, true);
  assert.equal(reconciled["600000"].runtime.initialized, true);
  assert.equal(reconciled["600001"].runtime.initialized, false);
  assert.equal(evaluate(config, quote(11, 1000), reconciled["600000"].runtime, now + 1000).shouldAlert, true);
  const paused = reconcile(reconciled, items, changed, false);
  assert.equal(paused["600000"].runtime.initialized, false);
  assert.equal(evaluate(config, quote(11, 1000), paused["600000"].runtime, now + 1000).shouldAlert, false);
});

test('monitor storage recovers all-invalid rules, keeps mixed and empty primary, and never writes during recovery', () => {
  const subject = require('./useStockMonitors.ts');
  assert.equal(typeof subject.loadMonitors, 'function');
  const key=subject.STOCK_MONITOR_STORAGE_KEY, backup={configs:{600002:config},alerts:[]};
  for(const [primary, expected] of [[{configs:{600001:null},alerts:[]},['600002']],[{configs:{600001:config,600003:null},alerts:[]},['600001']],[{configs:{},alerts:[]},[]]]) {
    const data=new Map([[key,JSON.stringify(primary)],[key+':last-good',JSON.stringify(backup)]]);
    global.window={localStorage:{getItem:k=>data.get(k)??null,setItem(){throw Error('Recovery must not write');}}};
    try{assert.deepEqual(Object.keys(subject.loadMonitors().configs),expected);assert.equal(data.get(key),JSON.stringify(primary));}finally{delete global.window;}
  }
});

test('saving recovered monitor rules cannot rotate a corrupt primary over a valid backup',()=>{
 const subject=require('./useStockMonitors.ts'),{saveSafeLocalJson}=require('./safeStorage.ts'),key=subject.STOCK_MONITOR_STORAGE_KEY;
 const backup=JSON.stringify({configs:{600002:config},alerts:[]}),data=new Map([[key,JSON.stringify({configs:{600001:null},alerts:[]})],[key+':last-good',backup]]);
 global.window={localStorage:{getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)}};
 try{assert.equal(saveSafeLocalJson(key,{configs:{600003:config},alerts:[]},subject.isUsableMonitorStorage),true);assert.equal(data.get(key+':last-good'),backup);assert.deepEqual(Object.keys(subject.loadMonitors().configs),['600003']);}finally{delete global.window;}
});

test('M6: useStockMonitors preserves latestQuotes reference on flat ticks, tracks missingFields, and flushes alerts immediately', async (t) => {
  const { createHookHarness } = require('../qa/research-hook-harness.cjs');
  const subject = require('./useStockMonitors.ts');
  const { resetSafeStorageCache } = require('./safeStorage.ts');
  const useStockMonitors = subject.default;
  const prevWindow = global.window;
  const prevDocument = global.document;
  const prevNavigator = global.navigator;
  const baseMs = Date.parse('2026-11-19T02:00:00.000Z'); // 10:00:00 Asia/Shanghai (Thursday)
  t.mock.timers.enable({ apis: ['Date'], now: baseMs });

  const store = new Map([[
    subject.STOCK_MONITOR_STORAGE_KEY,
    JSON.stringify({
      configs: {
        '600000': { enabled: true, mode: 'all', cooldownMinutes: 5, conditions: [{ id: 'p', field: 'latest', operator: 'gte', value: 12 }] }
      },
      alerts: []
    })
  ]]);
  let pollFn = null;
  let pendingTimer = null;
  let snapshotQueue = [];
  const alerted = [];
  const origSetTimeout = global.setTimeout;
  const origClearTimeout = global.clearTimeout;
  global.setTimeout = (fn, ms) => { pendingTimer = { fn, ms }; return pendingTimer; };
  global.clearTimeout = (id) => { if (pendingTimer === id) pendingTimer = null; };
  global.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  Object.defineProperty(global, 'navigator', { value: { onLine: true }, configurable: true });
  global.window = {
    localStorage: {
      getItem: k => store.get(k) ?? null,
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: k => { store.delete(k); }
    },
    setInterval: (fn) => { pollFn = fn; return 1; },
    clearInterval() {},
    addEventListener() {},
    removeEventListener() {},
    stockApi: {
      getQuoteSnapshot: async () => snapshotQueue.shift()
    }
  };
  resetSafeStorageCache();

  const watched = [{ code: '600000', name: '浦发银行', secid: '1.600000' }];
  const harness = createHookHarness(() => useStockMonitors({
    items: watched,
    live: true,
    refreshSeconds: 5,
    onAlert: alert => alerted.push(alert)
  }));
  try {
    // Poll 1: baseline at T0 (latest=10)
    snapshotQueue.push({
      quote: { latest: 10, changePct: 0, high: 10, low: 10, turnover: 1.2, volume: 5000, amount: 50000, missingFields: [] },
      updatedAt: new Date(baseMs).toISOString(),
      actualProvider: 'eastmoney'
    });
    harness.render();
    await harness.flush();
    assert.ok(pendingTimer, 'non-alert snapshot should batch via 250ms timer');
    pendingTimer.fn(); pendingTimer = null;
    harness.render();
    const quotesAfterPoll1 = harness.tree.latestQuotes;
    assert.equal(harness.tree.runtimes['600000'].runtime.lastSampleAt, baseMs);
    assert.equal(quotesAfterPoll1['600000'].quote.latest, 10);

    // Poll 2: flat/limit-locked tick at T0 + 5s (same market fields, new updatedAt)
    t.mock.timers.tick(5000);
    snapshotQueue.push({
      quote: { latest: 10, changePct: 0, high: 10, low: 10, turnover: 1.2, volume: 5000, amount: 50000, missingFields: [] },
      updatedAt: new Date(baseMs + 5000).toISOString(),
      actualProvider: 'eastmoney'
    });
    pollFn();
    await harness.flush();
    assert.ok(pendingTimer, 'runtime lastSampleAt change schedules flush');
    pendingTimer.fn(); pendingTimer = null;
    harness.render();
    assert.equal(harness.tree.runtimes['600000'].runtime.lastSampleAt, baseMs + 5000, 'runtime lastSampleAt advances on flat tick');
    assert.equal(harness.tree.latestQuotes, quotesAfterPoll1, 'latestQuotes reference MUST remain identical on flat tick');

    // Poll 3: missingFields changes while price stays identical -> latestQuotes MUST update reference
    t.mock.timers.tick(5000);
    snapshotQueue.push({
      quote: { latest: 10, changePct: 0, high: 10, low: 10, turnover: 1.2, volume: 5000, amount: 50000, missingFields: ['changePct'] },
      updatedAt: new Date(baseMs + 10000).toISOString(),
      actualProvider: 'eastmoney'
    });
    pollFn();
    await harness.flush();
    pendingTimer.fn(); pendingTimer = null;
    harness.render();
    assert.notEqual(harness.tree.latestQuotes, quotesAfterPoll1, 'missingFields transition must update latestQuotes reference');
    assert.deepEqual(harness.tree.latestQuotes['600000'].quote.missingFields, ['changePct']);

    // Poll 4: alert condition triggers (latest=12.5 >= 12) -> flushes IMMEDIATELY without waiting for 250ms timer!
    t.mock.timers.tick(5000);
    snapshotQueue.push({
      quote: { latest: 12.5, changePct: 2.5, high: 12.5, low: 10, turnover: 2.0, volume: 8000, amount: 90000, missingFields: [] },
      updatedAt: new Date(baseMs + 15000).toISOString(),
      actualProvider: 'eastmoney'
    });
    pollFn();
    await harness.flush();
    assert.equal(pendingTimer, null, 'shouldAlert must flush immediately and clear any deferred timer');
    assert.equal(alerted.length, 1);
    assert.equal(harness.tree.runtimes['600000'].status, 'triggered', 'card status synced immediately with alert');
    assert.equal(harness.tree.latestQuotes['600000'].quote.latest, 12.5, 'latestQuotes synced immediately with alert');
  } finally {
    harness.dispose();
    global.setTimeout = origSetTimeout;
    global.clearTimeout = origClearTimeout;
    resetSafeStorageCache();
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document; else global.document = prevDocument;
    if (prevNavigator === undefined) delete global.navigator;
    else Object.defineProperty(global, 'navigator', { value: prevNavigator, configurable: true });
  }
});

test('L8: ackAlert and clearAlerts reload from disk so concurrent localStorage writes are not clobbered', () => {
  const { createHookHarness } = require('../qa/research-hook-harness.cjs');
  const subject = require('./useStockMonitors.ts');
  const { resetSafeStorageCache } = require('./safeStorage.ts');
  const useStockMonitors = subject.default;
  const prevWindow = global.window;
  const prevDocument = global.document;
  const prevNavigator = global.navigator;

  const alertA = { id: 'a-1', code: '600000', name: '浦发银行', triggeredAt: '2026-11-20T02:00:00.000Z', detail: '突破 12' };
  const alertB = { id: 'b-1', code: '000001', name: '平安银行', triggeredAt: '2026-11-20T02:01:00.000Z', detail: '突破 15' };
  const alertC = { id: 'c-1', code: '600519', name: '贵州茅台', triggeredAt: '2026-11-20T02:02:00.000Z', detail: '突破 1600' };

  const store = new Map([[
    subject.STOCK_MONITOR_STORAGE_KEY,
    JSON.stringify({
      configs: {
        '600000': { enabled: true, mode: 'all', cooldownMinutes: 5, conditions: [{ id: 'p', field: 'latest', operator: 'gte', value: 12 }] }
      },
      alerts: [alertA, alertB]
    })
  ]]);

  global.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  Object.defineProperty(global, 'navigator', { value: { onLine: true }, configurable: true });
  global.window = {
    localStorage: {
      getItem: k => store.get(k) ?? null,
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: k => { store.delete(k); }
    },
    setInterval: () => 1,
    clearInterval() {},
    addEventListener() {},
    removeEventListener() {},
    stockApi: {}
  };
  resetSafeStorageCache();

  const harness = createHookHarness(() => useStockMonitors({
    items: [],
    live: false,
    refreshSeconds: 10
  }));
  try {
    harness.render();
    assert.equal(harness.tree.alerts.length, 2);

    // Simulate another window/tab adding a new config (000001) and alertC to localStorage
    store.set(subject.STOCK_MONITOR_STORAGE_KEY, JSON.stringify({
      configs: {
        '600000': { enabled: true, mode: 'all', cooldownMinutes: 5, conditions: [{ id: 'p', field: 'latest', operator: 'gte', value: 12 }] },
        '000001': { enabled: true, mode: 'any', cooldownMinutes: 5, conditions: [{ id: 'p2', field: 'latest', operator: 'gte', value: 15 }] }
      },
      alerts: [alertA, alertB, alertC]
    }));
    resetSafeStorageCache();

    // ackAlert('a-1') must reload disk first, preserving 000001 config and alertC
    harness.tree.ackAlert('a-1');
    harness.render();
    const afterAck = JSON.parse(store.get(subject.STOCK_MONITOR_STORAGE_KEY));
    assert.ok(afterAck.configs['000001'], 'ackAlert must preserve concurrent config written on disk');
    assert.deepEqual(afterAck.alerts.map(a => a.id), ['b-1', 'c-1'], 'ackAlert must preserve concurrent alertC on disk');

    // Simulate another concurrent config (600519) written on disk before clearAlerts(['000001'])
    store.set(subject.STOCK_MONITOR_STORAGE_KEY, JSON.stringify({
      configs: {
        ...afterAck.configs,
        '600519': { enabled: true, mode: 'any', cooldownMinutes: 5, conditions: [{ id: 'p3', field: 'latest', operator: 'gte', value: 1600 }] }
      },
      alerts: afterAck.alerts
    }));
    resetSafeStorageCache();

    harness.tree.clearAlerts(['000001']);
    harness.render();
    const afterClear = JSON.parse(store.get(subject.STOCK_MONITOR_STORAGE_KEY));
    assert.ok(afterClear.configs['600519'], 'clearAlerts must preserve concurrent config written on disk');
    assert.deepEqual(afterClear.alerts.map(a => a.id), ['c-1'], 'clearAlerts should only remove alerts for specified codes');
  } finally {
    harness.dispose();
    resetSafeStorageCache();
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document; else global.document = prevDocument;
    if (prevNavigator === undefined) delete global.navigator;
    else Object.defineProperty(global, 'navigator', { value: prevNavigator, configurable: true });
  }
});


test('H5: same-window custom event STOCK_MONITORS_UPDATED_EVENT reloads monitor configs from disk', () => {
  const { createHookHarness } = require('../qa/research-hook-harness.cjs');
  const subject = require('./useStockMonitors.ts');
  const { resetSafeStorageCache } = require('./safeStorage.ts');
  const useStockMonitors = subject.default;
  const prevWindow = global.window;
  const prevDocument = global.document;
  const prevNavigator = global.navigator;

  const store = new Map();
  const listeners = new Map();
  global.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  Object.defineProperty(global, 'navigator', { value: { onLine: true }, configurable: true });
  global.window = {
    localStorage: {
      getItem: k => store.get(k) ?? null,
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: k => { store.delete(k); }
    },
    setInterval: () => 1,
    clearInterval() {},
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent: (event) => {
      const fns = listeners.get(event.type);
      if (fns) for (const fn of [...fns]) fn(event);
      return true;
    },
    stockApi: {}
  };
  resetSafeStorageCache();

  const harness = createHookHarness(() => useStockMonitors({
    items: [],
    live: false,
    refreshSeconds: 10
  }));
  try {
    harness.render();
    assert.deepEqual(harness.tree.configs, {});

    // Write directly to localStorage (simulating same-window fallback save) and dispatch custom event
    store.set(subject.STOCK_MONITOR_STORAGE_KEY, JSON.stringify({
      configs: {
        '600519': { enabled: true, mode: 'all', cooldownMinutes: 5, conditions: [{ id: 'p', field: 'latest', operator: 'gte', value: 1500 }] }
      },
      alerts: []
    }));
    resetSafeStorageCache();
    global.window.dispatchEvent({ type: subject.STOCK_MONITORS_UPDATED_EVENT });
    harness.render();
    assert.equal(harness.tree.configs['600519']?.enabled, true);
    assert.equal(harness.tree.configs['600519']?.conditions[0]?.value, 1500);
  } finally {
    harness.dispose();
    resetSafeStorageCache();
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document; else global.document = prevDocument;
    if (prevNavigator === undefined) delete global.navigator;
    else Object.defineProperty(global, 'navigator', { value: prevNavigator, configurable: true });
  }
});
