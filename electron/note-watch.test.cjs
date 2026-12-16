'use strict';
// 随心记价格条件（1.6.66）：主进程盯报价、只在交易时段取数、触发一次就交给页面并发系统通知。
require('../qa/test-env.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createNoteWatcher, evaluateCondition, normalizeItem, inTradingSession } = require('./note-watch.cjs');

const cn = text => Date.parse(`${text}+08:00`);
const item = (id, code, condition, extra = {}) => ({ id, code, name: code === '600519' ? '贵州茅台' : '比亚迪', secid: '', text: `记录${id}`, condition, ...extra });

function harness({ quotes, session = true, clock = cn('2026-11-12T10:00:00') } = {}) {
  const calls = [], notices = [];
  let timerFn = null;
  const watcher = createNoteWatcher({
    getQuote: async security => { calls.push(security.code); const quote = quotes[security.code]; if (quote instanceof Error) throw quote; return { quote }; },
    notify: message => notices.push(message), inSession: () => session, now: () => clock,
    setTimer: fn => { timerFn = fn; return 1; }, clearTimer: () => { timerFn = null; }
  });
  return { watcher, calls, notices, timer: () => timerFn };
}

test('条件判断：价格和涨跌幅，缺报价或 0 价不触发', () => {
  assert.match(evaluateCondition({ field: 'latest', op: 'lte', value: 280 }, { latest: 279.5 }), /现价 279\.5，已跌到 280 以下/);
  assert.equal(evaluateCondition({ field: 'latest', op: 'lte', value: 280 }, { latest: 281 }), null);
  assert.equal(evaluateCondition({ field: 'latest', op: 'lte', value: 280 }, { latest: 0 }), null, '0 价是没拿到报价');
  assert.equal(evaluateCondition({ field: 'latest', op: 'lte', value: 280 }, null), null);
  assert.match(evaluateCondition({ field: 'changePct', op: 'gte', value: 5 }, { changePct: 5.21 }), /涨跌幅 \+5\.21%，已涨超 5%/);
  assert.match(evaluateCondition({ field: 'changePct', op: 'lte', value: -3 }, { changePct: -3.4 }), /已跌超 3%/);
  assert.equal(normalizeItem({ id: 'x', code: '12345', condition: { field: 'latest', op: 'lte', value: 1 } }), null);
  assert.equal(normalizeItem({ id: 'x', code: '600519', condition: { field: 'latest', op: 'lte', value: -1 } }), null);
  assert.equal(normalizeItem({ id: 'x', code: '600519', condition: { field: 'latest', op: 'lte', value: 1 } }).secid, '1.600519');
});

test('交易时段内触发一次：从盯的列表移除、发系统通知、下次同步交给页面', async () => {
  const h = harness({ quotes: { '600519': { latest: 1490, changePct: -1 }, '002594': { latest: 300, changePct: 1 } } });
  const first = h.watcher.sync({ items: [item('a', '600519', { field: 'latest', op: 'lte', value: 1500 }), item('b', '002594', { field: 'latest', op: 'lte', value: 280 }),
    item('c', '600519', { field: 'changePct', op: 'gte', value: 5 })] });
  assert.deepEqual(first.hits, []);
  assert.equal(first.watching, 3);
  await h.watcher.tick();
  assert.deepEqual(h.calls.sort(), ['002594', '600519'], '同一只股票只取一次报价');
  assert.equal(h.notices.length, 1);
  assert.match(h.notices[0].title, /贵州茅台 价格条件到了/);
  assert.match(h.notices[0].body, /现价 1490，已跌到 1500 以下 — 记录a/);
  // 页面同步：拿到触发记录；页面还没更新时又交来 a，也不会重复盯。
  const second = h.watcher.sync({ items: [item('a', '600519', { field: 'latest', op: 'lte', value: 1500 }), item('b', '002594', { field: 'latest', op: 'lte', value: 280 })] });
  assert.deepEqual(second.hits.map(hit => hit.id), ['a']);
  assert.match(second.hits[0].detail, /^贵州茅台 现价 1490/);
  assert.equal(second.watching, 1);
  await h.watcher.tick();
  assert.equal(h.notices.length, 1, '没有新触发');
  assert.deepEqual(h.watcher.sync({ items: [] }).hits, []);
  assert.equal(h.timer(), null, '没有要盯的就停掉定时器');
});

test('非交易时段不取报价；关了系统通知只记录；取数失败带回原因', async () => {
  const closed = harness({ quotes: { '600519': { latest: 1 } }, session: false });
  closed.watcher.sync({ items: [item('a', '600519', { field: 'latest', op: 'lte', value: 1500 })] });
  await closed.watcher.tick();
  assert.deepEqual(closed.calls, []);
  assert.equal(closed.watcher.sync({ items: [item('a', '600519', { field: 'latest', op: 'lte', value: 1500 })] }).session, false);

  const quiet = harness({ quotes: { '600519': { latest: 1 }, '002594': new Error('超时') } });
  quiet.watcher.sync({ items: [item('a', '600519', { field: 'latest', op: 'lte', value: 1500 }), item('b', '002594', { field: 'latest', op: 'lte', value: 280 })], systemNotify: false });
  await quiet.watcher.tick();
  assert.equal(quiet.notices.length, 0);
  const result = quiet.watcher.sync({ items: [item('b', '002594', { field: 'latest', op: 'lte', value: 280 })], systemNotify: false });
  assert.deepEqual(result.hits.map(hit => hit.id), ['a']);
  assert.match(result.error, /超时/);
});

test('交易时段判断按北京时间', () => {
  const open = () => true;
  assert.equal(inTradingSession(cn('2026-11-12T09:30:00'), open), true);
  assert.equal(inTradingSession(cn('2026-11-12T09:29:00'), open), false);
  assert.equal(inTradingSession(cn('2026-11-12T11:29:00'), open), true);
  assert.equal(inTradingSession(cn('2026-11-12T11:30:00'), open), false, '11:30 午休已开始，不再发盘中提醒');
  assert.equal(inTradingSession(cn('2026-11-12T12:00:00'), open), false);
  assert.equal(inTradingSession(cn('2026-11-12T13:00:00'), open), true);
  assert.equal(inTradingSession(cn('2026-11-12T14:59:00'), open), true);
  assert.equal(inTradingSession(cn('2026-11-12T15:00:00'), open), false, '15:00 已收盘，不再发做T提醒');
  assert.equal(inTradingSession(cn('2026-11-12T10:00:00'), () => false), false);
});

test('兜底 secid 与 assetType 正确区分北交所、沪深 ETF 及可转债', async () => {
  const cond = { field: 'latest', op: 'gte', value: 1 };
  const cases = [
    ['920001', '0.920001', 'stock'],
    ['430047', '0.430047', 'stock'],
    ['830799', '0.830799', 'stock'],
    ['872953', '0.872953', 'stock'],
    ['880001', '0.880001', 'stock'],
    ['900901', '1.900901', 'stock'],
    ['510300', '1.510300', 'etf'],
    ['159915', '0.159915', 'etf'],
    ['110059', '1.110059', 'convertibleBond'],
    ['123001', '0.123001', 'convertibleBond']
  ];
  for (const [code, expectedSecid, expectedAssetType] of cases) {
    const normalized = normalizeItem({ id: `id-${code}`, code, condition: cond });
    assert.equal(normalized.secid, expectedSecid, `code=${code}`);
    assert.equal(normalized.assetType, expectedAssetType, `code=${code}`);
  }
  assert.equal(normalizeItem({ id: 'explicit-etf', code: '510300', assetType: 'etf', condition: cond }).assetType, 'etf');
  assert.equal(normalizeItem({ id: 'bond-alias', code: '110059', assetType: 'bond', condition: cond }).assetType, 'convertibleBond');

  const received = [];
  const watcher = createNoteWatcher({
    getQuote: async security => {
      received.push(security);
      return { quote: { latest: 2, changePct: 1 } };
    },
    inSession: () => true,
    now: () => cn('2026-11-12T10:00:00'),
    setTimer: () => 1,
    clearTimer: () => {}
  });
  watcher.sync({
    items: [
      { id: 'bse', code: '920001', name: '北交所', secid: '', text: '', condition: cond },
      { id: 'etf', code: '510300', name: '沪深300ETF', secid: '', text: '', condition: cond },
      { id: 'cb', code: '110059', name: '福能转债', secid: '', text: '', condition: cond }
    ]
  });
  await watcher.tick();
  assert.deepEqual(
    received.map(({ code, secid, assetType }) => ({ code, secid, assetType })),
    [
      { code: '920001', secid: '0.920001', assetType: 'stock' },
      { code: '510300', secid: '1.510300', assetType: 'etf' },
      { code: '110059', secid: '1.110059', assetType: 'convertibleBond' }
    ]
  );
});

test("minute reminders run without a renderer tick, survive late sync, and cancel on removal", () => {
  const { createIntervalReminderScheduler } = require("./note-watch.cjs");
  let now = cn("2026-11-13T16:00:00");
  const first = now + 900_000;
  const item = { id: "minute", text: "15分钟", at: first, intervalMinutes: 15 };
  const notices = [];
  let timer = null;
  const scheduler = createIntervalReminderScheduler({
    now: () => now, notify: value => notices.push(value),
    setTimer(fn, delay) { timer = { fn, delay }; return timer; },
    clearTimer() { timer = null; }
  });
  assert.deepEqual(scheduler.sync({ items: [item], systemNotify: true }), []);
  assert.equal(timer.delay, 900_000);
  now = first;
  timer.fn();
  now += 900_000;
  timer.fn();
  assert.equal(notices.length, 2);
  assert.deepEqual(scheduler.sync({ items: [item], systemNotify: true }), [{ id: item.id, at: first, lastFiredAt: now, nextAt: now + 900_000 }]);
  assert.equal(notices.length, 2);
  assert.deepEqual(scheduler.sync({ items: [{ ...item, at: now + 900_000 }], systemNotify: false }), []);
  now += 900_000;
  timer.fn();
  assert.equal(notices.length, 2, "系统通知关闭后仍记触发，界面可以取到");
  assert.equal(scheduler.sync({ items: [{ ...item, at: now }] })[0].lastFiredAt, now);
  scheduler.sync({ items: [] });
  assert.equal(timer, null);
});

test("缺失涨跌幅不是零，也不能触发下跌条件", () => {
  const condition = { field: "changePct", op: "lte", value: 0 };
  assert.equal(evaluateCondition(condition, { changePct: null }), null);
  assert.equal(evaluateCondition(condition, { changePct: "" }), null);
  assert.match(evaluateCondition(condition, { changePct: 0 }), /涨跌幅 0%/);
});

test("报价请求在途时修改条件，旧报价不会触发新条件", async () => {
  const original = item("edited", "600519", { field: "latest", op: "lte", value: 100 });
  const edited = { ...original, condition: { field: "latest", op: "lte", value: 200 } };
  let resolveQuote;
  const notices = [];
  const watcher = createNoteWatcher({
    getQuote: () => new Promise(resolve => { resolveQuote = resolve; }),
    notify: value => notices.push(value),
    now: () => cn("2026-11-13T10:00:00"), inSession: () => true,
    setTimer: () => 1, clearTimer() {}
  });
  watcher.sync({ items: [original] });
  const first = watcher.tick();
  watcher.sync({ items: [edited] });
  resolveQuote({ quote: { latest: 150 } });
  await first;
  assert.deepEqual(notices, []);
  const second = watcher.tick();
  resolveQuote({ quote: { latest: 150 } });
  await second;
  assert.equal(notices.length, 1);
});

test("session-only minute loops stay silent outside trading hours and resume at the next open", () => {
  const { createIntervalReminderScheduler, nextSessionStart } = require("./note-watch.cjs");
  const weekday = date => { const d = new Date(`${date}T00:00:00Z`).getUTCDay(); return d !== 0 && d !== 6; };
  assert.equal(nextSessionStart(cn("2026-11-13T15:00:00"), weekday), cn("2026-11-16T09:30:00"), "15:00 收盘整点直接顺延到下一交易日 09:30");
  assert.equal(nextSessionStart(cn("2026-11-13T15:30:00"), weekday), cn("2026-11-16T09:30:00"));
  assert.equal(nextSessionStart(cn("2026-11-13T11:30:00"), weekday), cn("2026-11-13T13:00:00"), "11:30 午休整点直接顺延到 13:00");
  assert.equal(nextSessionStart(cn("2026-11-13T12:10:00"), weekday), cn("2026-11-13T13:00:00"));
  let now = cn("2026-11-13T20:00:00");
  const notices = [];
  let timer = null;
  const scheduler = createIntervalReminderScheduler({
    now: () => now, notify: value => notices.push(value), isTradingDate: weekday,
    setTimer(fn, delay) { timer = { fn, delay }; return timer; }, clearTimer() { timer = null; }
  });
  const item = { id: "t", text: "盘中做T注意关键词", at: cn("2026-11-13T20:00:00"), intervalMinutes: 30, sessionOnly: true };
  const first = scheduler.sync({ items: [item], systemNotify: true });
  assert.equal(notices.length, 0, "no notification on Friday night");
  assert.deepEqual(first, [{ id: "t", at: item.at, lastFiredAt: null, nextAt: cn("2026-11-16T09:30:00"), skipped: true }]);
  // 页面把顺延后的时刻回传：仍是同一排程，不重复回报。
  assert.deepEqual(scheduler.sync({ items: [{ ...item, at: cn("2026-11-16T09:30:00") }], systemNotify: true }), []);
  now = cn("2026-11-16T09:30:00");
  timer.fn();
  assert.equal(notices.length, 1, "Monday open fires");
  now = cn("2026-11-16T11:00:00");
  timer.fn();
  assert.equal(notices.length, 2, "11:00 fires and immediately skips 11:30 lunch close to 13:00");
  const lunchHits = scheduler.sync({ items: [{ ...item, at: cn("2026-11-16T09:30:00") }], systemNotify: true });
  assert.equal(lunchHits[0].nextAt, cn("2026-11-16T13:00:00"), "11:30 is lunch close → 13:00");
  now = cn("2026-11-16T14:30:00");
  timer.fn();
  assert.equal(notices.length, 3, "14:30 fires as last afternoon reminder and skips 15:00 close");
  const closeHits = scheduler.sync({ items: [{ ...item, at: cn("2026-11-16T13:00:00") }], systemNotify: true });
  assert.equal(closeHits[0].nextAt, cn("2026-11-17T09:30:00"), "15:00 market close is skipped → next trading day 09:30");
  const plain = createIntervalReminderScheduler({ now: () => cn("2026-11-13T20:00:00"), notify: value => notices.push(value), setTimer: () => null, clearTimer() {} });
  plain.sync({ items: [{ ...item, id: "p", sessionOnly: false }], systemNotify: true });
  assert.equal(notices.length, 4, "a normal minute loop still fires at night");
});
