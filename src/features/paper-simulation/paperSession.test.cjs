'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { registerTypeScript } = require('../../../qa/register-typescript.cjs');
const restore = registerTypeScript();
const { paperSessionBlock, paperMatchBlock } = require('./paperTradingRules.ts');
const { openPaperPositionFromSignal, advancePaperSimulationByQuote } = require('./paperSimulationEngine.ts');
const { normalizeSettings } = require('../../domain/settings.ts');
const { normalizePaperState } = require('./paperSimulationState.ts');
test.after(restore);

const at = text => new Date(text);

test('模拟撮合只在连续竞价与收盘集合竞价时段放行（交易日 9:30–11:30、13:00–15:00）', () => {
  for (const time of ['2026-11-19T09:30:00+08:00', '2026-11-19T11:30:00+08:00', '2026-11-19T13:00:00+08:00', '2026-11-19T14:59:59+08:00']) {
    assert.equal(paperSessionBlock(at(time)), '', time);
  }
});

test('盘前、午休、收盘后不撮合，避免收盘后按收盘价成交让模拟业绩虚高', () => {
  for (const time of ['2026-11-19T09:25:00+08:00', '2026-11-19T12:00:00+08:00', '2026-11-19T15:00:01+08:00', '2026-11-19T22:53:00+08:00']) {
    assert.match(paperSessionBlock(at(time)), /非交易时段/, time);
  }
});

test('周末和法定休市日不撮合', () => {
  assert.match(paperSessionBlock(at('2026-11-21T10:00:00+08:00')), /休市/);
  assert.match(paperSessionBlock(at('2026-10-05T10:00:00+08:00')), /休市/);
});

test('paperMatchBlock 在传入非交易时刻或报价自带收盘后 quoteAt 时拒绝撮合', () => {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
  const pos = { code: '600519', name: '贵州茅台', latestPrice: 1500, openedAt: '2026-01-05T02:00:00Z', quoteDate: today, quoteName: '贵州茅台', quoteVolume: 10000, quotePreClose: 1490 };
  assert.match(paperMatchBlock(pos, 'buy', 1500, at('2026-11-19T22:53:00+08:00')), /非交易时段/);
  assert.match(paperMatchBlock({ ...pos, quoteAt: `${today}T15:05:00+08:00` }, 'buy', 1500), /非交易时段|休市/);
});

test('收盘后的真实报价快照不能触发模拟买入或自动止损平仓', () => {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
  const settings = normalizeSettings({ minExecutionRatePercent: 40 });
  const afterCloseQuoteAt = `${today}T15:02:00+08:00`;
  const payload = {
    security: { code: '600519', secid: '1.600519', name: '贵州茅台', assetType: 'stock' },
    updatedAt: new Date().toISOString(),
    quote: { name: '贵州茅台', latest: 100, preClose: 100, high: 101, low: 99, volume: 1000000, changePct: 0, amount: 8e8, turnover: 2.5, quoteAt: afterCloseQuoteAt },
    analysis: { tradePlan: { signal: 'BUY', positionSizePercent: 20, stopLossDistancePercent: 5, stopLossPrice: 95, takeProfitPrice: 112 }, qualityIndex: 85, historicalEdge: 10, strategyResults: [], risks: [] },
    history: []
  };
  const opened = openPaperPositionFromSignal(normalizePaperState({ initialCapital: 100000, cash: 100000 }), payload, settings);
  assert.equal(opened.changed, false);
  assert.match(opened.message, /非交易时段|休市/);

  const held = normalizePaperState({
    initialCapital: 100000, cash: 99000,
    openPositions: [{ id: 'p1', code: '600519', name: '贵州茅台', shares: 100, entryPrice: 100, latestPrice: 100, stopPrice: 98, takePrice: 120, holdingBars: 1, highWaterMark: 100, openedAt: '2026-01-05T02:00:00Z', quoteDate: today, quotePreClose: 100, quoteVolume: 10000 }]
  });
  const stopped = advancePaperSimulationByQuote(held, { ...payload, quote: { ...payload.quote, latest: 96 } }, settings);
  assert.equal(stopped.state.openPositions.length, 1);
  assert.equal(stopped.state.closedPositions.length, 0);
  assert.match(stopped.message, /非交易时段|休市/);
});

test('usePaperTrading refreshPaperPositions infers assetType for ETFs and convertible bonds', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const source = fs.readFileSync(path.join(__dirname, 'usePaperTrading.ts'), 'utf8');
  assert.match(source, /assetType:\s*inferAssetType\(code\)/);
  assert.doesNotMatch(source, /assetType:\s*"stock"/);
});

test('C3: multi-position refreshPaperPositions preserves SL close across showToast re-render and unmount mid-loop', async (t) => {
  const { createHookHarness } = require('../../../qa/research-hook-harness.cjs');
  const { usePaperTrading } = require('./usePaperTrading.ts');
  const { PAPER_SIM_STATE_KEY } = require('./paperSimulationPersistence.ts');
  const { resetSafeStorageCache } = require('../../safeStorage.ts');
  const prevWindow = global.window;
  const prevDocument = global.document;
  const prevNavigator = global.navigator;
  // Use a known trading-session timestamp (2026-11-19 10:30:00+08:00, Thursday)
  const tradingNowIso = '2026-11-19T10:30:00+08:00';
  const tradingDay = '2026-11-19';
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(tradingNowIso) });

  const makeInitialState = () => normalizePaperState({
    initialCapital: 100000,
    cash: 97000,
    lastTradeDate: tradingDay,
    openPositions: [
      {
        id: 'pos-1', code: '600001', name: '持仓一', shares: 100,
        entryPrice: 10, latestPrice: 10, stopPrice: 9.5, takePrice: 15,
        holdingBars: 1, highWaterMark: 10, openedAt: '2026-11-16T02:00:00.000Z',
        entryFee: 5.01, feeRatePercent: 0.03,
        quoteDate: tradingDay, quotePreClose: 10, quoteVolume: 10000, quoteName: '持仓一'
      },
      {
        id: 'pos-2', code: '600002', name: '持仓二', shares: 100,
        entryPrice: 20, latestPrice: 20, stopPrice: 18, takePrice: 26,
        holdingBars: 1, highWaterMark: 20, openedAt: '2026-11-16T02:00:00.000Z',
        entryFee: 5.02, feeRatePercent: 0.03,
        quoteDate: tradingDay, quotePreClose: 20, quoteVolume: 10000, quoteName: '持仓二'
      }
    ],
    closedPositions: []
  });

  const runScenario = async (unmountMidLoop) => {
    const store = new Map([[PAPER_SIM_STATE_KEY, JSON.stringify(makeInitialState())]]);
    let resolvePos2 = null;
    const toasts = [];
    const settings = normalizeSettings({
      trailingStopPercent: 0,
      maxHoldingBars: 120,
      maxDailyRiskPercent: 100,
      maxPortfolioRiskPercent: 100,
      slippageBps: 0
    });
    const settingsRef = { current: settings };
    const latestAnalysis = { current: null };
    global.window = {
      localStorage: {
        getItem: k => store.get(k) ?? null,
        setItem: (k, v) => { store.set(k, String(v)); },
        removeItem: k => { store.delete(k); }
      },
      addEventListener() {},
      removeEventListener() {},
      setInterval: () => 1,
      clearInterval() {},
      setTimeout: () => 1,
      clearTimeout() {},
      stockApi: {
        getQuoteSnapshot: (sec) => {
          if (sec.code === '600001') {
            return Promise.resolve({
              quote: { name: '持仓一', latest: 9.2, preClose: 10, high: 10, low: 9.2, volume: 20000, quoteAt: tradingNowIso },
              actualProvider: 'eastmoney',
              updatedAt: tradingNowIso
            });
          }
          return new Promise(resolve => {
            resolvePos2 = () => resolve({
              quote: { name: '持仓二', latest: 21.5, preClose: 20, high: 21.6, low: 20, volume: 30000, quoteAt: tradingNowIso },
              actualProvider: 'eastmoney',
              updatedAt: tradingNowIso
            });
          });
        }
      }
    };
    global.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
    Object.defineProperty(global, 'navigator', { value: { onLine: true }, configurable: true });
    resetSafeStorageCache();

    let harness;
    harness = createHookHarness(() => usePaperTrading({
      payload: null,
      latestAnalysis,
      settings,
      settingsRef,
      settingsLoadState: 'ready',
      live: false,
      view: 'holdings',
      dashboardMode: 'pool',
      askConfirm: async () => true,
      showToast: (msg) => {
        toasts.push(msg);
        // Simulate App re-rendering immediately on setToast while position 2 is still awaiting!
        harness.render();
      }
    }));
    harness.render();
    const pollPromise = harness.tree.refreshPaperPositions();
    // Wait until pos-1 finishes and pos-2's getQuoteSnapshot is in flight
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(resolvePos2, 'position 2 snapshot should be in flight after position 1 processed');

    if (unmountMidLoop) {
      harness.dispose();
      resolvePos2();
      await pollPromise;
    } else {
      // Trigger an additional unrelated root re-render mid-loop before pos-2 resolves
      harness.render();
      resolvePos2();
      await pollPromise;
      harness.render();
      harness.dispose();
    }
    const persisted = JSON.parse(store.get(PAPER_SIM_STATE_KEY));
    return { state: harness.tree.paperState, persisted, toasts };
  };

  try {
    // Case 1: showToast & unrelated re-render occur between pos-1 SL close and pos-2 mark-to-market update
    const normal = await runScenario(false);
    assert.equal(normal.state.openPositions.length, 1, 'position 1 SL close must not be wiped by re-render');
    assert.equal(normal.state.openPositions[0].code, '600002');
    assert.equal(normal.state.openPositions[0].latestPrice, 21.5, 'position 2 mark-to-market update must also be preserved');
    assert.equal(normal.state.closedPositions.length, 1);
    assert.equal(normal.state.closedPositions[0].code, '600001');
    assert.equal(normal.state.closedPositions[0].closeReason, 'SL');
    assert.equal(normal.persisted.closedPositions.length, 1, 'SL close must be persisted to localStorage');
    assert.ok(normal.toasts.some(msg => /模拟持仓巡检/.test(msg)), 'SL close toast should emit after commit');

    // Case 2: unmount mid-loop after pos-1 SL close while pos-2 is still in flight
    const unmounted = await runScenario(true);
    assert.equal(unmounted.persisted.closedPositions.length, 1, 'unmounting mid-loop must still persist pos-1 SL close');
    assert.equal(unmounted.persisted.closedPositions[0].code, '600001');
    assert.equal(unmounted.persisted.closedPositions[0].closeReason, 'SL');
  } finally {
    resetSafeStorageCache();
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document; else global.document = prevDocument;
    if (prevNavigator === undefined) delete global.navigator;
    else Object.defineProperty(global, 'navigator', { value: prevNavigator, configurable: true });
  }
});
