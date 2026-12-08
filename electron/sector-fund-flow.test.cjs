'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadServices, rebindAll } = require('../qa/service-fixture.cjs');

// P0-2b 拆分后改为共享夹具：services/*.cjs 子模块每次 fixture 都是全新实例。
// 通过 rebindAll 在各子模块声明处重绑定（sectors / backtest / limit-pool / runtime）。
const FIXED_NOW = Date.parse('2026-11-12T02:30:00Z');

function fixture(t, members, read, quoteFallback = null) {
  try { t.mock.timers.reset(); } catch { /* not yet enabled */ }
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW });
  const service = loadServices(`
    module.exports.fixture = {
      close: () => serviceRuntime.shutdown()
    };`);
  rebindAll(service, 'sectorStrength', async () => ({ name: '元件', code: '881270', constituents: members, score: 65 }));
  rebindAll(service, 'eastHistoryCached', async () => []);
  rebindAll(service, 'wholeMarketSnapshot', async () => ({ breadth: .5, averageReturn: 0, stockCount: 0 }));
  rebindAll(service, 'currentLadderPools', async () => ({ currentPool: [], previousPool: [], failedPool: [] }));
  rebindAll(service, 'readSectorQuoteFallback', quoteFallback);
  rebindAll(service, 'fetchJson', read);
  t.after(() => service.fixture.close());
  return options => service.analyzeSector({ code: '881270', name: '元件', ...options });
}
const member = (code, extra = {}) => ({ code, name: code, latest: 10, changePct: 1, ...extra });
const epoch = Math.floor(FIXED_NOW / 1000) - 10;
const payload = rows => ({ rc: 0, data: { total: rows.length, diff: rows } });
const money = (code, value, market = 1) => ({ f12: code, f13: market, f62: value, f124: epoch });

test('THS sector stocks receive independent Eastmoney main-net amounts in yuan without changing prices or scores', async t => {
  const original = [member('600519'), member('688981')];
  const load = fixture(t, original, async url => {
    const query = new URL(url).searchParams;
    assert.equal(query.get('fltt'), '2');
    assert.equal(query.get('secids'), '1.600519,1.688981');
    assert.ok(query.get('fields').split(',').includes('f62'));
    return payload([money('600519', 60852848), money('688981', -3474000)]);
  });
  const result = await load();
  assert.equal(result.constituents[0].mainNetInflow, 60852848);
  assert.equal(result.constituents[1].mainNetInflow, -3474000);
  assert.equal(result.constituents[0].latest, 10);
  assert.equal(result.score, 65);
  assert.equal(result.fundFlow.loaded, 2);
  assert.equal(result.fundFlow.status, 'ready');
  assert.equal(result.constituents[0].fundFlowSource, '东方财富');
  assert.equal(result.constituents[0].fundFlowAsOf, new Date(epoch * 1000).toISOString());
  assert.equal(original[0].mainNetInflow, undefined);
});

test('missing amounts remain unknown, explicit zero survives, and exchange mismatches cannot attach money to another security', async t => {
  const load = fixture(t, [member('600519'), member('688981'), member('000001'), member('920096')], async () => payload([
    money('600519', 900, 0), money('688981', '--'), money('000001', 0, 0), money('920096', -10000, 0), money('600999', 1234)
  ]));
  const result = await load();
  assert.equal(result.constituents[0].mainNetInflow, null);
  assert.equal(result.constituents[1].mainNetInflow, null);
  assert.equal(result.constituents[2].mainNetInflow, 0);
  assert.equal(result.constituents[3].mainNetInflow, -10000);
  assert.equal(result.fundFlow.status, 'partial');
  assert.equal(result.fundFlow.loaded, 2);
});

test('primary funds failure uses the independent delayed endpoint and retains source provenance', async t => {
  const origins = [];
  const load = fixture(t, [member('600519')], async url => {
    origins.push(new URL(url).hostname);
    if (origins.length === 1) throw Error('primary offline');
    return payload([money('600519', 1000)]);
  });
  const result = await load();
  assert.deepEqual(origins, ['push2.eastmoney.com', 'push2delay.eastmoney.com']);
  assert.equal(result.constituents[0].mainNetInflow, 1000);
  assert.match(result.constituents[0].fundFlowSource, /延迟/);
});

test('funds outages preserve stock rows and unknown values, and the next request can recover', async t => {
  let failed = true;
  const load = fixture(t, [member('600519')], async () => {
    if (failed) throw Error('funds unavailable');
    return payload([money('600519', 500)]);
  });
  const first = await load();
  assert.equal(first.constituents.length, 1);
  assert.equal(first.constituents[0].latest, 10);
  assert.equal(first.constituents[0].mainNetInflow, null);
  assert.equal(first.fundFlow.status, 'unavailable');
  failed = false;
  assert.equal((await load()).constituents[0].mainNetInflow, 500);
});

test('identical concurrent requests share funds work and explicit refresh bypasses its minute cache', async t => {
  let calls = 0;
  const load = fixture(t, [member('600519')], async () => {
    calls++;
    await new Promise(resolve => setImmediate(resolve));
    return payload([money('600519', calls * 100)]);
  });
  const [a, b] = await Promise.all([load(), load()]);
  assert.equal(calls, 1);
  assert.equal(a.constituents[0].mainNetInflow, 100);
  assert.equal(b.constituents[0].mainNetInflow, 100);
  assert.equal((await load()).constituents[0].mainNetInflow, 100);
  assert.equal((await load({ forceRefresh: true })).constituents[0].mainNetInflow, 200);
  assert.equal(calls, 2);
});

test('large sectors use batches of at most 100 with at most two physical loaders', async t => {
  let active = 0, peak = 0, calls = 0;
  const stocks = Array.from({ length: 251 }, (_, i) => member(String(600100 + i)));
  const load = fixture(t, stocks, async url => {
    calls++; peak = Math.max(peak, ++active);
    const ids = new URL(url).searchParams.get('secids').split(',');
    assert.ok(ids.length <= 100);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return payload(ids.map(id => money(id.split('.')[1], 100)));
  });
  const result = await load();
  assert.equal(result.fundFlow.loaded, 251);
  assert.equal(calls, 3);
  assert.ok(peak <= 2);
});

test('local transport overload and oversized responses cannot trigger extra fallback traffic', async t => {
  for (const code of ['QUEUE_FULL', 'QUEUE_TIMEOUT', 'RESPONSE_TOO_LARGE']) {
    let calls = 0;
    const load = fixture(t, [member('600519')], async () => {
      calls++;
      throw Object.assign(new Error('local transport rejection'), { code });
    });
    assert.equal((await load()).fundFlow.status, 'unavailable');
    assert.equal(calls, 1, code);
  }
});

test('live quotes from the same request replace the member page values (pre-open the page still shows yesterday), and limit-ups follow the live price', async t => {
  const stale = [member('600519', { latest: 12.79, changePct: 3.23, amount: 1.94e8, turnover: 5.27 }), member('000001', { latest: 9, changePct: 1, amount: 5e8, turnover: 2 })];
  const load = fixture(t, stale, async url => {
    const query = new URL(url).searchParams;
    assert.match(query.get('fields'), /f2,f3,f5,f6,f8/);
    return payload([{ f12: '600519', f13: 1, f62: 0, f124: epoch, f2: 13.2, f3: 10, f6: 3.1e6, f8: 0.08, f18: 12 },
      { f12: '000001', f13: 0, f62: 0, f124: epoch - 86400 * 2, f2: 9.1, f3: 1.1, f6: 6e8, f8: 2.1, f18: 9 }]);
  });
  const result = await load();
  const live = result.constituents.find(row => row.code === '600519');
  assert.deepEqual([live.latest, live.changePct, live.amount, live.turnover, live.quoteStatus], [13.2, 10, 3.1e6, 0.08, 'live']);
  assert.equal(live.isLimitUp, true, 'limit-up by today\'s price against the live previous close');
  const old = result.constituents.find(row => row.code === '000001');
  assert.equal(old.amount, 5e8, 'a quote not stamped today does not overwrite the page values');
  assert.equal(old.quoteStatus, undefined);
  assert.deepEqual([result.fundFlow.quotes.loaded, result.fundFlow.quotes.total], [1, 2]);
  assert.equal(result.constituents[0].code, '600519', 'members are re-sorted by the live change');
  assert.equal(result.limitUps, null, 'individual live quotes cannot establish the full sector count without a complete membership/pool snapshot');
  assert.equal(result.countComplete, false);
});

test('Eastmoney outage falls back to Tencent live quotes while keeping mainNetInflow null, and cooldown skips repeated resets', async t => {
  let eastCalls = 0, tencentCalls = 0;
  const nowIso = new Date(FIXED_NOW).toISOString();
  const load = fixture(
    t,
    [member('600519', { latest: 10, changePct: 1, amount: 1e8, turnover: 1 })],
    async () => { eastCalls += 1; throw new Error('fetch failed'); },
    async (secs) => {
      tencentCalls += 1;
      return { quotes: Object.fromEntries(secs.map(sec => [sec.code, { latest: 1500, changePct: 2.5, amount: 3e9, turnover: 0.45, preClose: 1463.4, quoteAt: nowIso }])) };
    }
  );
  const first = await load();
  assert.equal(first.constituents[0].latest, 1500);
  assert.equal(first.constituents[0].quoteStatus, 'live');
  assert.equal(first.constituents[0].mainNetInflow, null, 'fallback never fabricates mainNetInflow');
  assert.equal(first.fundFlow.status, 'unavailable');
  assert.equal(tencentCalls, 1);
  // Second forced miss engages the 5-minute Eastmoney cooldown
  await load({ forceRefresh: true });
  const eastAfterSecond = eastCalls;
  assert.ok(eastAfterSecond >= 4);
  // A third non-forced load with a fresh key skips Eastmoney during cooldown
  const { createSectorFundFlowSource } = require('./sector-fund-flow.cjs');
  const { createServiceRuntime } = require('./service-runtime.cjs');
  let clock = 1000, eCalls = 0, qCalls = 0;
  const rt = createServiceRuntime({ controller: new AbortController(), now: () => clock });
  t.after(() => rt.shutdown());
  const src = createSectorFundFlowSource({
    fetchJson: async () => { eCalls += 1; throw new Error('reset'); },
    readQuoteFallback: async (secs) => { qCalls += 1; return { quotes: Object.fromEntries(secs.map(s => [s.code, { latest: 20, changePct: 1, quoteAt: new Date(clock).toISOString() }])) }; },
    runtime: rt,
    identify: m => ({ code: m.code, secid: `1.${m.code}`, assetType: 'stock' }),
    now: () => clock
  });
  await src.load([member('600001')]);
  await src.load([member('600002')]);
  const after2 = eCalls;
  await src.load([member('600003')]);
  assert.equal(eCalls, after2, '3rd request during 5m cooldown skips Eastmoney completely');
  assert.equal(qCalls, 3);
});
