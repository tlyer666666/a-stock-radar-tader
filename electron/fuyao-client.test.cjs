'use strict';
// 同花顺扶摇接口客户端：字段口径取自官方文档 https://fuyao.aicubes.cn/docs/api-reference/overview/
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFuyaoClient, fuyaoThscode, isIndexSecurity, fuyaoHistorySupports, isFuyaoKey } = require('./fuyao-client.cjs');

const KEY = 'sk-fuyao-test_key_000000000000';
const NOW = Date.parse('2026-10-23T07:30:00Z'); // 北京时间 15:30
const dayMs = (date) => Date.parse(`${date}T00:00:00+08:00`);
const bar = (date, close) => ({ date_ms: dayMs(date), open_price: close - 1, high_price: close + 1, low_price: close - 2, close_price: close, volume: 123400, turnover: 5e6 });

function client(routes, calls = []) {
  return createFuyaoClient({ getApiKey: () => KEY, now: () => NOW, fetchJson: async (url, options, policy) => {
    const parsed = new URL(url);
    calls.push({ path: parsed.pathname, params: Object.fromEntries(parsed.searchParams), key: policy.headers['X-api-key'] });
    const route = routes[parsed.pathname];
    if (!route) throw Object.assign(new Error('HTTP 404'), { status: 404 });
    return typeof route === 'function' ? route(parsed) : route;
  } });
}

test('codes map to THS thscodes and indices are recognised', () => {
  assert.equal(fuyaoThscode({ code: '600519', secid: '1.600519' }), '600519.SH');
  assert.equal(fuyaoThscode({ code: '000001', secid: '0.000001' }), '000001.SZ');
  assert.equal(fuyaoThscode({ code: '000985', secid: '1.000985' }), '000985.SH');
  assert.equal(fuyaoThscode({ code: '920001', secid: '0.920001' }), '920001.BJ');
  assert.equal(isIndexSecurity({ code: '000985', secid: '1.000985' }), true);
  assert.equal(isIndexSecurity({ code: '000001', secid: '0.000001' }), false, '平安银行 is a stock');
  assert.equal(isIndexSecurity({ code: '399006', secid: '0.399006' }), true);
  assert.equal(isFuyaoKey(KEY), true);
  assert.equal(isFuyaoKey('abc'), false);
});

test('stock history sends the key, the adjustment and a millisecond window, and converts shares to lots', async () => {
  const calls = [];
  const c = client({ '/api/a-share/prices/historical': { code: 0, data: { timestamp: NOW, item: [bar('2026-10-21', 10), bar('2026-10-22', 11), bar('2026-10-22', 11)] } } }, calls);
  const rows = await c.dailyHistory({ code: '600000', secid: '1.600000' }, { limit: 120, fqt: 0 });
  assert.equal(calls[0].key, KEY);
  assert.equal(calls[0].params.thscode, '600000.SH');
  assert.equal(calls[0].params.interval, '1d');
  assert.equal(calls[0].params.adjust, 'none');
  assert.ok(Number(calls[0].params.end) === NOW && Number(calls[0].params.start) < NOW - 120 * 86400000);
  assert.deepEqual(rows.map((row) => row.date), ['2026-10-21', '2026-10-22'], 'sorted, de-duplicated Shanghai dates');
  assert.equal(rows[0].volume, 1234);
  assert.equal(rows[0].amount, 5e6);
  assert.equal(rows.index, false);
});

test('index history uses the index endpoint without an adjustment (中证全指 000985.SH)', async () => {
  const calls = [];
  const c = client({ '/api/a-share-index/prices/historical': { code: 0, data: { item: [bar('2026-10-22', 5000)] } } }, calls);
  const rows = await c.dailyHistory({ code: '000985', secid: '1.000985' }, { limit: 300, fqt: 1 });
  assert.equal(calls[0].path, '/api/a-share-index/prices/historical');
  assert.equal(calls[0].params.thscode, '000985.SH');
  assert.equal(calls[0].params.adjust, undefined);
  assert.ok(NOW - Number(calls[0].params.start) <= 5 * 365 * 86400000, 'index window stays within five years');
  assert.equal(rows.index, true);
});

test('business errors keep their meaning', async () => {
  await assert.rejects(client({ '/api/a-share/prices/snapshot': { code: 2001, message: 'invalid key' } }).snapshot([{ code: '600000', secid: '1.600000' }]), { code: 'FUYAO_AUTH' });
  await assert.rejects(client({ '/api/a-share/prices/snapshot': { code: 4001, message: 'slow down' } }).snapshot([{ code: '600000', secid: '1.600000' }]), { code: 'FUYAO_RATE_LIMITED' });
  const noKey = createFuyaoClient({ getApiKey: () => '', fetchJson: async () => { throw new Error('must not request'); } });
  assert.equal(noKey.configured(), false);
  await assert.rejects(noKey.snapshot([{ code: '600000', secid: '1.600000' }]), { code: 'FUYAO_NO_KEY' });
});

test('snapshots are batched by thscode and normalised', async () => {
  const calls = [];
  const c = client({ '/api/a-share/prices/snapshot': (url) => ({ code: 0, data: { timestamp: NOW, item: url.searchParams.get('thscodes').split(',').map((thscode) => ({
    thscode, ticker: thscode.slice(0, 6), last_price: 10.5, price_change: 0.5, price_change_ratio_pct: 5, open_price: 10, high_price: 10.6, low_price: 9.9, prev_price: 10, volume: 1e6, turnover: 1.05e7 })) } }) }, calls);
  const securities = Array.from({ length: 60 }, (_, i) => ({ code: String(600000 + i), secid: `1.${600000 + i}` }));
  const quotes = await c.snapshot(securities);
  assert.equal(calls.length, 2, '50 per request');
  assert.equal(quotes.size, 60);
  const first = quotes.get('600000.SH');
  assert.equal(first.latest, 10.5);
  assert.equal(first.changePct, 5);
  assert.equal(first.volume, 10000);
  assert.equal(first.quoteAt, new Date(NOW).toISOString());
  assert.equal(first.quoteAtIsBatchTime, true);
  assert.equal(first.quoteAtIsTradeTime, false);
});

test('per-stock snapshot trade time takes precedence over batch timestamp', async () => {
  const itemTradeAt = Date.parse('2026-10-22T06:55:00.000Z');
  const c = client({
    '/api/a-share/prices/snapshot': {
      code: 0,
      data: {
        timestamp: NOW,
        item: [
          { thscode: '600000.SH', ticker: '600000', last_price: 10.5, trade_time: itemTradeAt },
          { thscode: '600001.SH', ticker: '600001', last_price: 11.0 }
        ]
      }
    }
  });
  const quotes = await c.snapshot([{ code: '600000', secid: '1.600000' }, { code: '600001', secid: '1.600001' }]);
  assert.equal(quotes.get('600000.SH').quoteAt, new Date(itemTradeAt).toISOString());
  assert.equal(quotes.get('600000.SH').quoteAtIsTradeTime, true);
  assert.equal(quotes.get('600000.SH').quoteAtIsBatchTime, false);
  assert.equal(quotes.get('600001.SH').quoteAt, new Date(NOW).toISOString());
  assert.equal(quotes.get('600001.SH').quoteAtIsTradeTime, false);
  assert.equal(quotes.get('600001.SH').quoteAtIsBatchTime, true);
});

test('constituents and trading days', async () => {
  const c = client({
    '/api/a-share-index/constituents/ths-stock-list': { code: 0, data: { item: [{ thscode: '600519.SH', ticker: '600519', name: '贵州茅台' }, { thscode: 'X', ticker: '', name: '' }] } },
    '/api/a-share/calendar/trading-days': { code: 0, data: { item: [{ date: '20261022' }, { date: '20261021' }] } }
  });
  assert.deepEqual(await c.constituents('881101.TI'), [{ thscode: '600519.SH', code: '600519', name: '贵州茅台' }]);
  assert.deepEqual(await c.tradingDays(), ['20261021', '20261022']);
});

test('special data: limit-up pool pages by Shanghai day start, ladder tiers and dragon-tiger rows are normalised', async () => {
  const calls = [];
  const c = client({
    '/api/a-share/special-data/limit-up-pool': () => ({ code: 0, data: { timestamp: NOW, pagination: { total: 1 }, item: [{ thscode: '600001.SH', ticker: '600001', name: '甲', is_st: false,
      last_price: 11, price_change_ratio_pct: 10, limit_up_time: '09:31', limit_up_reason: '机器人+业绩', continue_day_text: '3连板', continue_day_cnt: 3, seal_money: 2e8 }] } }),
    '/api/a-share/special-data/limit-up-ladder': { code: 0, data: { timestamp: NOW, item: [{ date: '20261022', boards: { three_board: [{ thscode: '600001.SH', ticker: '600001', name: '甲', board_num: 3, seal_nextday: null }], two_board: [] } }] } },
    '/api/a-share/special-data/dragon-tiger-list': { code: 0, data: { trade_date: '2026-10-22', count: 1, stock_items: [{ thscode: '600002.SH', ticker: '600002', name: '乙', change: 0.0998, net_value: 1.2e8, org_net_value: 5e7, concept_list: ['机器人'] }],
      hot_money_items: [{ name: '某营业部', buying: 3e7, rows: [{ thscode: '600002.SH', ticker: '600002', name: '乙', hot_money_item_net_value: 2e7 }] }] } }
  }, calls);
  const pool = await c.limitUpPool({ date: '2026-10-22' });
  assert.equal(calls[0].params.date_ms, String(Date.parse('2026-10-22T00:00:00+08:00')));
  assert.equal(calls[0].params.size, '200');
  assert.deepEqual({ code: pool.rows[0].code, boards: pool.rows[0].boards, reason: pool.rows[0].reason }, { code: '600001', boards: 3, reason: '机器人+业绩' });
  const ladder = await c.limitUpLadder();
  assert.equal(ladder.days[0].date, '2026-10-22');
  assert.equal(ladder.days[0].tiers.find((tier) => tier.level === 3).stocks[0].name, '甲');
  const lhb = await c.dragonTiger();
  assert.equal(lhb.stocks[0].net, 1.2e8);
  assert.equal(lhb.stocks[0].changePct, 9.98, '龙虎榜 change 是小数比例，换成百分数');
  assert.equal(lhb.desks[0].stocks[0].net, 2e7);
});

test('dragon-tiger merges hot-money desks (only on board_type=hot_money) and org seat counts into each stock', async () => {
  const calls = [];
  const c = client({
    '/api/a-share/special-data/dragon-tiger-list': (url) => {
      const params = Object.fromEntries(url.searchParams);
      if (params.board_type === 'hot_money') return { code: 0, data: { trade_date: '2026-12-01', stock_items: [], hot_money_items: [
        { name: '章盟主', buying: 3e7, rows: [{ thscode: '600002.SH', ticker: '600002', name: '乙', change: 0.1, hot_money_item_net_value: 2e7, limit_reason: '机器人' }] },
        { name: '赵老哥', buying: 1e7, rows: [{ thscode: '600002.SH', ticker: '600002', name: '乙', hot_money_item_net_value: -5e6 }] }] } };
      if (params.board_type === 'org') return { code: 0, data: { trade_date: '2026-12-01', stock_items: [{ thscode: '600002.SH', ticker: '600002', name: '乙', org_buy_num: 3, org_sell_num: 1 }], hot_money_items: [] } };
      return { code: 0, data: { trade_date: '2026-12-01', count: 2, hot_money_items: [], stock_items: [
        { thscode: '600002.SH', ticker: '600002', name: '乙', change: 0.0998, net_value: 1.2e8, org_net_value: 5e7, hot_money_net_value: 1.5e7, concept_list: [{ name: '机器人' }, { name: '减速器' }] },
        { thscode: '600003.SH', ticker: '600003', name: '丙', change: -0.05, net_value: -3e7 }] } };
    }
  }, calls);
  const lhb = await c.dragonTiger();
  assert.deepEqual(calls.map(call => call.params.board_type).sort(), ['all', 'hot_money', 'org']);
  const yi = lhb.stocks.find(row => row.code === '600002');
  assert.deepEqual(yi.concepts, ['机器人', '减速器'], 'concept objects become names, not "[object Object]"');
  assert.equal(yi.orgBuyCount, 3);
  assert.equal(yi.orgSellCount, 1);
  assert.deepEqual(yi.desks, [{ name: '章盟主', net: 2e7 }, { name: '赵老哥', net: -5e6 }]);
  assert.deepEqual(lhb.stocks.find(row => row.code === '600003').desks, []);
  assert.equal(lhb.desks.length, 2);
  assert.equal(lhb.desks[0].stocks[0].changePct, 10);
});

test('成交额量纲校验：换手率不会被当成成交额，缺失量/价时保留原值', async () => {
  const daily = (item) => client({ '/api/a-share/prices/historical': { code: 0, data: { item: [item] } } });
  const row = (patch) => ({ date_ms: dayMs('2026-10-22'), open_price: 9, high_price: 11, low_price: 8, close_price: 10, volume: 123400, ...patch });
  const history = (c) => c.dailyHistory({ code: '600000', secid: '1.600000' }, { limit: 10, fqt: 1 });

  // turnover=2.5 是换手率量级（额/量×价 ≈ 2e-6），必须判为「不是成交额」
  assert.equal((await history(daily(row({ turnover: 2.5 })))).at(-1).amount, null);
  // 真实成交额量级（123400 股 × 10 元 = 1.234e6）→ 保留
  assert.equal((await history(daily(row({ turnover: 1.2e6 })))).at(-1).amount, 1.2e6);
  // 成交量缺失时无法核对量纲 → 保留上游值（不猜测）
  assert.equal((await history(daily(row({ volume: null, turnover: 5e6 })))).at(-1).amount, 5e6);
  // 快照路径同样校验
  const snap = client({ '/api/a-share/prices/snapshot': { code: 0, data: { timestamp: NOW, item: [
    { thscode: '600000.SH', ticker: '600000', last_price: 10, volume: 1e6, turnover: 1e7 },
    { thscode: '600001.SH', ticker: '600001', last_price: 10, volume: 1e6, turnover: 3.2 }
  ] } } });
  const quotes = await snap.snapshot([{ code: '600000', secid: '1.600000' }, { code: '600001', secid: '1.600001' }]);
  assert.equal(quotes.get('600000.SH').amount, 1e7);
  assert.equal(quotes.get('600001.SH').amount, null, '换手率量级不得进入快照成交额');
});

test('hot lists follow THS 1-hour / 24-hour tabs and keep the raw heat text', async () => {
  const calls = [];
  const rows = { code: 0, data: { timestamp: NOW, item: [
    { thscode: '600002.SH', ticker: '600002', name: '乙', rank: 2, heat: '8.6万', rank_change: -1, rank_trend: 'down' },
    { thscode: '600001.SH', ticker: '600001', name: '甲', rank: 1, heat: '1.2亿', rank_change: 3, rank_trend: 'up' }] } };
  const c = client({ '/api/a-share/special-data/hot-stock-list': rows, '/api/a-share/special-data/skyrocket-list': rows }, calls);
  const hour = await c.hotStocks({ period: 'hour' });
  await c.skyrocket({ period: 'day' });
  assert.deepEqual(calls.map((call) => call.params.period), ['hour', 'day']);
  assert.deepEqual(hour.map((row) => [row.code, row.rank, row.heat, row.heatText, row.rankChange]), [['600001', 1, 1.2e8, '1.2亿', 3], ['600002', 2, 86000, '8.6万', -1]]);
  await assert.rejects(c.hotStocks({ period: 'week' }), { code: 'FUYAO_UNSUPPORTED' });
});

test('M3: getFuyaoReviewData isolates single-flight signal inside serviceRuntime.cached so Caller A aborting does not abort Caller B, while sole abort aborts all endpoints', async t => {
  const { loadServices } = require('../qa/service-fixture.cjs');
  const s = loadServices('module.exports.probe = { fuyao: _runtime.fuyao };');
  t.after(() => s.shutdownServiceResources());
  s.configureFuyao({ getApiKey: () => KEY });

  const fuyaoClient = s.probe.fuyao;
  const endpointNames = ['limitUpPool', 'limitBreakPool', 'limitDownPool', 'limitUpLadder', 'hotStocks', 'skyrocket', 'dragonTiger', 'anomalies', 'snapshot'];
  const originals = Object.fromEntries(endpointNames.map(name => [name, fuyaoClient[name]]));
  t.after(() => Object.assign(fuyaoClient, originals));

  let release;
  let gate = new Promise(resolve => { release = resolve; });
  let seenSignals = [];
  let poolCalls = 0;

  const waitGate = signal => {
    seenSignals.push(signal);
    return new Promise((resolve, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason || Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
      gate.then(resolve, reject);
    });
  };
  fuyaoClient.limitUpPool = async ({ signal } = {}) => {
    poolCalls += 1;
    await waitGate(signal);
    return { total: 1, rows: [{ code: '600001', name: '甲', isSt: false, boards: 3, boardsText: '3连板', reason: '机器人', sealMoney: 1e8, limitUpTime: '09:35' }], fetchedAt: new Date(NOW).toISOString() };
  };
  fuyaoClient.limitBreakPool = async ({ signal } = {}) => { await waitGate(signal); return { total: 0, rows: [] }; };
  fuyaoClient.limitDownPool = async ({ signal } = {}) => { await waitGate(signal); return { total: 0, rows: [] }; };
  fuyaoClient.limitUpLadder = async ({ signal } = {}) => { await waitGate(signal); return { days: [] }; };
  fuyaoClient.hotStocks = async ({ signal } = {}) => { await waitGate(signal); return []; };
  fuyaoClient.skyrocket = async ({ signal } = {}) => { await waitGate(signal); return []; };
  fuyaoClient.dragonTiger = async ({ signal } = {}) => { await waitGate(signal); return { date: '2026-10-23', count: 0, stocks: [], desks: [] }; };
  fuyaoClient.anomalies = async ({ signal } = {}) => { await waitGate(signal); return { rows: [] }; };
  fuyaoClient.snapshot = async () => new Map();

  // 1) Shared single-flight: Caller A aborts, Caller B still completes with full review
  const acA = new AbortController();
  const acB = new AbortController();
  const pA = s.getFuyaoReviewData({ signal: acA.signal });
  const pB = s.getFuyaoReviewData({ signal: acB.signal });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(poolCalls, 1, 'Caller A and Caller B share one Fuyao flight');
  assert.equal(seenSignals.length, 10, 'all 10 Fuyao endpoints received the flight signal');
  assert.ok(seenSignals.every(sig => sig instanceof AbortSignal && sig !== acA.signal && sig !== acB.signal));

  acA.abort(Object.assign(new Error('caller A cancelled'), { name: 'AbortError' }));
  await assert.rejects(pA, /caller A cancelled/);
  assert.ok(seenSignals.every(sig => !sig.aborted), 'flight signals stay alive while Caller B is still subscribed');

  release();
  const reviewB = await pB;
  assert.equal(reviewB.available, true);
  assert.equal(reviewB.limitUp.count, 1);

  // 2) Sole caller aborts on forceRefresh -> all 10 endpoint signals abort and cache is not overwritten with degraded data
  let release2;
  gate = new Promise(resolve => { release2 = resolve; });
  seenSignals = [];
  const acSole = new AbortController();
  const sole = s.getFuyaoReviewData({ forceRefresh: true, signal: acSole.signal });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(seenSignals.length, 10);
  acSole.abort(Object.assign(new Error('sole cancelled'), { name: 'AbortError' }));
  await assert.rejects(sole, /sole cancelled/);
  assert.ok(seenSignals.every(sig => sig.aborted), 'aborting the sole subscriber aborts all 10 Fuyao endpoints');
  release2();
  await new Promise(resolve => setImmediate(resolve));
});

test('cross-day & post-close: dragonTiger drops mismatched trade_date sub-boards and getFuyaoReviewData falls back at 09:28 & 15:30', async t => {
  // 1) Staggered evening publication (16:45): all=2026-12-09 while hot_money/org still=2026-12-08
  const c = client({
    '/api/a-share/special-data/dragon-tiger-list': parsed => {
      const type = parsed.searchParams.get('board_type');
      if (type === 'all') {
        return { code: 0, data: { trade_date: '20261209', count: 1, hot_money_items: [], stock_items: [{ thscode: '600002.SH', ticker: '600002', name: '乙', change: 0.1, net_value: 5e7 }] } };
      }
      if (type === 'hot_money') {
        return { code: 0, data: { trade_date: '2026-12-08', stock_items: [], hot_money_items: [{ name: '章盟主', buying: 3e7, rows: [{ thscode: '600002.SH', ticker: '600002', hot_money_item_net_value: 2e7 }] }] } };
      }
      return { code: 0, data: { trade_date: '20261208', hot_money_items: [], stock_items: [{ thscode: '600002.SH', ticker: '600002', org_buy_num: 4, org_sell_num: 1 }] } };
    }
  });
  const lhb = await c.dragonTiger();
  assert.equal(lhb.date, '2026-12-09');
  assert.deepEqual(lhb.stocks[0].desks, [], 'stale T-1 hot_money desks must not merge onto T dragon-tiger rows');
  assert.equal(lhb.stocks[0].orgBuyCount, null, 'stale T-1 org seat counts must not merge onto T dragon-tiger rows');

  // 2) Pre-open 09:28 (between 09:25 auction match and 09:30 continuous open):
  //    code=5003 missing required pagination is absorbed as a clean 0-row pre-open pool without warning,
  //    while empty undated dragon-tiger falls back to previous session (2026-12-08)
  const { loadServices } = require('../qa/service-fixture.cjs');
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-09T01:28:00.000Z') }); // 09:28+08:00 Wednesday
  const s = loadServices('module.exports.probe = { fuyao: _runtime.fuyao };', { Date });
  t.after(() => s.shutdownServiceResources());
  s.configureFuyao({ getApiKey: () => KEY });
  const fuyaoClient = s.probe.fuyao;
  const endpointNames = ['limitUpPool', 'limitBreakPool', 'limitDownPool', 'limitUpLadder', 'hotStocks', 'skyrocket', 'dragonTiger', 'anomalies', 'snapshot'];
  const originals = Object.fromEntries(endpointNames.map(name => [name, fuyaoClient[name]]));
  t.after(() => Object.assign(fuyaoClient, originals));

  fuyaoClient.limitUpPool = async () => { throw new Error('missing required pagination'); };
  fuyaoClient.limitBreakPool = async () => { throw new Error('missing required pagination'); };
  fuyaoClient.limitDownPool = async () => { throw new Error('missing required pagination'); };
  fuyaoClient.limitUpLadder = async () => ({ days: [] });
  fuyaoClient.hotStocks = async () => [];
  fuyaoClient.skyrocket = async () => [];
  fuyaoClient.dragonTiger = async ({ date } = {}) => date
    ? { date, count: 1, stocks: [{ code: '600001', name: '甲', net: 3e7, desks: [] }], desks: [] }
    : { date: '2026-12-09', count: 0, stocks: [], desks: [] };
  fuyaoClient.anomalies = async () => ({ rows: [] });
  fuyaoClient.snapshot = async () => new Map();

  const review0928 = await s.getFuyaoReviewData({ forceRefresh: true });
  assert.equal(review0928.limitUp.count, 0, '09:28 missing required pagination becomes clean 0-row pre-open pool');
  assert.deepEqual([...review0928.warnings], [], '09:28 pre-open empty pools must not emit warning banners');
  assert.equal(review0928.dragonTiger.date, '2026-12-08', 'empty undated dragon-tiger falls back to previous session');
});

test('v1.9.2 Fuyao fixes: pre-open probe/testProvider accept prev_price, error codes map cleanly, 000985 skips fuyao_history, and code=3002 pre-open anomalies emit 0 warnings', async t => {
  const { isProviderFault, humanizeSourceError } = require('./market-source-health.cjs');

  // 1) fuyaoHistorySupports excludes legacy 43/83 BSE codes, ETFs, and bonds while supportsHistory caches Unknown thscode (e.g. 000985.SH) for 12h
  assert.equal(fuyaoHistorySupports({ code: '000985', secid: '1.000985', assetType: 'index' }), true);
  assert.equal(fuyaoHistorySupports({ code: '000300', secid: '1.000300', assetType: 'index' }), true);
  assert.equal(fuyaoHistorySupports({ code: '399006', secid: '0.399006', assetType: 'index' }), true);
  assert.equal(fuyaoHistorySupports({ code: '899050', thscode: '899050.BJ', assetType: 'index' }), true);
  assert.equal(fuyaoHistorySupports({ code: '881121', thscode: '881121.TI', assetType: 'index' }), true);
  assert.equal(fuyaoHistorySupports({ code: '600519', secid: '1.600519', assetType: 'stock' }), true);
  assert.equal(fuyaoHistorySupports({ code: '920001', secid: '0.920001', assetType: 'stock' }), true);
  assert.equal(fuyaoHistorySupports({ code: '835185', secid: '0.835185', assetType: 'stock' }), false);
  assert.equal(fuyaoHistorySupports({ code: '510300', secid: '1.510300', assetType: 'etf' }), false);
  assert.equal(fuyaoHistorySupports({ code: '113050', secid: '1.113050', assetType: 'convertibleBond' }), false);

  // 2) Official Fuyao error codes map to distinct provider/data fault categories
  for (const [code, expectedKind, providerFault] of [
    [1002, 'FUYAO_BAD_REQUEST', false],
    [2001, 'FUYAO_AUTH', true],
    [3001, 'FUYAO_NOT_FOUND', false],
    [3002, 'FUYAO_NOT_READY', false],
    [3004, 'FUYAO_UNSUPPORTED', false],
    [4001, 'FUYAO_RATE_LIMITED', true],
    [5002, 'FUYAO_TIMEOUT', true],
    [5003, 'FUYAO_UPSTREAM', true]
  ]) {
    let caught = null;
    try {
      await client({ '/api/a-share/prices/snapshot': { code, message: `err-${code}` } }).snapshot([{ code: '600519', secid: '1.600519' }]);
    } catch (err) {
      caught = err;
    }
    assert.equal(caught?.code, expectedKind);
    assert.equal(isProviderFault(caught), providerFault, `code=${code} (${expectedKind}) isProviderFault`);
  }
  assert.match(humanizeSourceError({ code: 'FUYAO_AUTH', message: 'invalid' }), /API Key 无效/);
  assert.match(humanizeSourceError({ code: 'FUYAO_RATE_LIMITED', message: 'limit' }), /频率限制/);

  // 3) Pre-open 08:55 probe() passes when last_price is null and prev_price > 0, but rejects at 10:05 intraday
  const preOpenSnapRoute = {
    '/api/a-share/prices/snapshot': {
      code: 0,
      data: {
        timestamp: Date.parse('2026-12-17T00:55:00.000Z'),
        item: [{ thscode: '600519.SH', ticker: '600519', last_price: null, prev_price: 1514.02 }]
      }
    }
  };
  const preOpenClient = createFuyaoClient({
    getApiKey: () => KEY,
    now: () => Date.parse('2026-12-17T00:55:00.000Z'), // 08:55 Beijing Thursday
    fetchJson: async () => preOpenSnapRoute['/api/a-share/prices/snapshot']
  });
  const probeOk = await preOpenClient.probe();
  assert.equal(probeOk.ok, true);
  assert.match(probeOk.sample, /1514\.02（昨收·待开盘）/);

  const intradayClient = createFuyaoClient({
    getApiKey: () => KEY,
    now: () => Date.parse('2026-12-17T02:05:00.000Z'), // 10:05 Beijing Thursday
    fetchJson: async () => preOpenSnapRoute['/api/a-share/prices/snapshot']
  });
  await assert.rejects(() => intradayClient.probe(), { code: 'FUYAO_EMPTY' });

  // 4) Pre-open 08:55 services: testProvider passes on prev_price, code=3002 anomalies emit 0 warnings,
  //    hotLists fall back to preClose, and trendThsLane.benchmark('000985') skips Fuyao with 0 failures
  const { loadServices } = require('../qa/service-fixture.cjs');
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-17T00:55:00.000Z') }); // 08:55+08:00 Thursday
  const path = require('node:path');
  const nestedAppends = new Map([
    [path.join(__dirname, 'services', 'backtest.cjs'), '\nmodule.exports.__fuyaoBenchHooks = { trendThsLane };']
  ]);
  const s = loadServices(
    'module.exports.probe = { fuyao: _runtime.fuyao, bench: _backtest.__fuyaoBenchHooks.trendThsLane };',
    { Date },
    {
      './fuyao-client.cjs': {
        ...require('./fuyao-client.cjs'),
        createFuyaoClient: ({ getApiKey }) => createFuyaoClient({
          getApiKey,
          now: () => Date.now(),
          fetchJson: async (url) => {
            const u = new URL(String(url));
            if (u.pathname === '/api/a-share/prices/snapshot') {
              return {
                code: 0,
                data: {
                  timestamp: Date.now(),
                  item: [{ thscode: '600000.SH', ticker: '600000', last_price: null, prev_price: 10.28 }]
                }
              };
            }
            if (u.pathname === '/api/a-share-index/prices/historical' && u.searchParams.get('thscode') === '000985.SH') {
              return { code: 1002, message: 'Unknown thscode: 000985.SH' };
            }
            throw new Error(`offline: ${url}`);
          }
        })
      },
      './http-client.cjs': {
        fetchWithPolicy: async () => { throw new Error('offline'); },
        fetchJsonWithPolicy: async (url) => { throw new Error(`offline: ${url}`); },
        fetchArrayBufferWithPolicy: async () => { throw new Error('offline'); }
      }
    },
    { nestedAppends }
  );
  t.after(() => s.shutdownServiceResources());
  s.configureFuyao({ getApiKey: () => KEY });

  let hist000985Calls = 0;
  const origDailyHistory = s.probe.fuyao.dailyHistory.bind(s.probe.fuyao);
  s.probe.fuyao.dailyHistory = async (...args) => {
    hist000985Calls += 1;
    return origDailyHistory(...args);
  };
  t.after(() => { s.probe.fuyao.dailyHistory = origDailyHistory; });

  const bench000985First = await s.probe.bench.benchmark({ code: '000985', secid: '1.000985' }, { limit: 120 });
  assert.equal(bench000985First, null);
  assert.equal(hist000985Calls, 1, 'first call probes Fuyao once');
  assert.equal(s.getMarketSourceHealth().history.find(x => x.id === 'fuyao_history')?.failureCount, 0, 'code=1002 Unknown thscode must not count as provider failure');
  const bench000985Second = await s.probe.bench.benchmark({ code: '000985', secid: '1.000985' }, { limit: 120 });
  assert.equal(bench000985Second, null);
  assert.equal(hist000985Calls, 1, 'subsequent 000985 calls skip Fuyao via 12h unsupported cache');

  const tp = await s.testProvider({ provider: 'ths', fuyaoApiKey: KEY });
  const fyLane = tp.lanes.find(l => l.id === 'fuyao');
  assert.equal(fyLane?.ok, true);
  assert.equal(fyLane?.latest, 10.28);

  const fc = s.probe.fuyao;
  const endpointNames = ['limitUpPool', 'limitBreakPool', 'limitDownPool', 'limitUpLadder', 'hotStocks', 'skyrocket', 'dragonTiger', 'anomalies', 'snapshot'];
  const originals = Object.fromEntries(endpointNames.map(name => [name, fc[name]]));
  t.after(() => Object.assign(fc, originals));
  fc.limitUpPool = async () => ({ rows: [], total: 0, fetchedAt: '' });
  fc.limitBreakPool = async () => ({ rows: [], total: 0, fetchedAt: '' });
  fc.limitDownPool = async () => ({ rows: [], total: 0, fetchedAt: '' });
  fc.limitUpLadder = async () => ({ days: [] });
  fc.hotStocks = async () => [{ thscode: '600519.SH', code: '600519', name: '贵州茅台', rank: 1, heat: 100000, heatText: '10万', rankChange: 0 }];
  fc.skyrocket = async () => [];
  fc.dragonTiger = async ({ date } = {}) => ({ date: date || '2026-12-16', count: 1, stocks: [{ code: '600519', name: '贵州茅台', net: 1e8, desks: [] }], desks: [] });
  fc.anomalies = async () => { throw Object.assign(new Error('同花顺扶摇接口返回 code=3002：数据未就绪'), { code: 'FUYAO_NOT_READY', providerCode: 3002 }); };
  fc.snapshot = async () => new Map([['600519.SH', { thscode: '600519.SH', code: '600519', latest: null, preClose: 1514.02, changePct: null }]]);

  const reviewPreOpen = await s.getFuyaoReviewData({ forceRefresh: true });
  assert.deepEqual([...reviewPreOpen.warnings], [], 'code=3002 anomalies before 09:35 must not emit warnings');
  assert.equal(reviewPreOpen.hotLists.day.hot[0].latest, 1514.02, 'pre-open hot list falls back to valid preClose');
});
