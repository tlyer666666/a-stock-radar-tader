"use strict";

// 共享请求（flight）的取消竞态：最后一位订阅者取消后，底层请求被中止，但要等网络层回报才离开 inflight 表。
// 这段时间里新来的调用方（快速切页签、组件卸载又挂载）以前会搭上这次已中止的请求，拿到别人的「已取消」，
// 界面按取消处理后既不显示数据也不报错。四个服务用同一套写法，这里一起守住。
const test = require("node:test");
const assert = require("node:assert/strict");
const { createMarketFundFlow } = require("./market-fund-flow.cjs");
const { createF10Research } = require("./f10-research.cjs");
const { createFundamentals } = require("./fundamentals.cjs");
const { createHotSectorBoards } = require("./sector-hot-boards.cjs");
const { createEtfMarket } = require("./etf-market.cjs");
const { createMarketPulseFeeds } = require("./market-pulse-feeds.cjs");
const { createBeijingSectorSource } = require("./ths-beijing.cjs");
const { createConvertibleSource, normalizeBondQuote } = require("./ths-convertible.cjs");

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** 模拟真实网络：60ms 后返回；收到取消后过 20ms 才报出 AbortError（取消不是同步生效的）。 */
function slowTransport(value) {
  let calls = 0;
  const run = (_url, options = {}) => {
    calls += 1;
    const signal = options.signal;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(typeof value === "function" ? value(_url) : value), 60);
      signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        setTimeout(() => reject(new DOMException("This operation was aborted", "AbortError")), 20);
      }, { once: true });
    });
  };
  return { run, calls: () => calls };
}

async function abandonThenAskAgain(start) {
  const first = new AbortController();
  const abandoned = start(first.signal).then(() => "resolved", error => error.name);
  await wait(5);
  first.abort();
  const again = await start(new AbortController().signal).then(value => ({ value }), error => ({ error }));
  return { abandoned: await abandoned, again };
}

test("a caller arriving right after the last subscriber cancelled starts a fresh request instead of inheriting the cancellation", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-04T07:30:00.000Z") });
  const funds = slowTransport("<table><tbody><tr><td>1</td><td>半导体</td><td>1.20</td><td>3.5亿</td></tr></tbody></table>");
  const flow = createMarketFundFlow({ fetchText: funds.run });
  const flowRun = await abandonThenAskAgain(signal => flow.load({ scope: "industry", signal }));
  assert.equal(flowRun.abandoned, "AbortError");
  assert.notEqual(flowRun.again.error?.name, "AbortError", `fund flow: ${flowRun.again.error?.message}`);

  const f10Transport = slowTransport({});
  const f10 = createF10Research({ fetchJson: f10Transport.run });
  const f10Run = await abandonThenAskAgain(signal => f10.loadF10Core("600519", { signal }));
  assert.equal(f10Run.abandoned, "AbortError");
  assert.ok(f10Run.again.value, `F10: ${f10Run.again.error?.name} ${f10Run.again.error?.message}`);

  const reports = slowTransport({ result: { data: [{ SECURITY_CODE: "600519", SECURITY_NAME_ABBR: "贵州茅台", REPORTDATE: "2026-09-30 00:00:00", DATATYPE: "2026年 三季报", BASIC_EPS: 51.53 }] } });
  const fundamentals = createFundamentals({ fetchJson: reports.run });
  const fundamentalsRun = await abandonThenAskAgain(signal => fundamentals.load("600519", { signal }));
  assert.equal(fundamentalsRun.abandoned, "AbortError");
  assert.equal(fundamentalsRun.again.value?.reports?.length, 1, `fundamentals: ${fundamentalsRun.again.error?.name}`);

  const boards = slowTransport({ code: 0, data: { rank_list: [] } });
  const hot = createHotSectorBoards({ fetchJson: boards.run, fetchText: (url, options) => boards.run(url, options).then(() => "") });
  const hotRun = await abandonThenAskAgain(signal => hot.load({ category: "industry", sort: "desc", signal }));
  assert.equal(hotRun.abandoned, "AbortError");
  assert.notEqual(hotRun.again.error?.name, "AbortError", `hot boards: ${hotRun.again.error?.message}`);

  const etfTransport = slowTransport({ rc: 0, data: { total: 1, diff: [{ f12: "510300", f13: 1, f14: "沪深300ETF", f2: 4.1, f3: 0.6, f5: 1000, f6: 2e8, f8: 1.1, f10: 1.0, f17: 4.08, f18: 4.07, f20: 5e9, f441: 4.09 }] } });
  const etf = createEtfMarket({ fetchJson: etfTransport.run });
  const etfRun = await abandonThenAskAgain(signal => etf.load({ signal }));
  assert.equal(etfRun.abandoned, "AbortError");
  assert.equal(etfRun.again.value?.items?.length >= 1, true, `etf: ${etfRun.again.error?.name}`);

  const quoteFields = Array(50).fill("");
  quoteFields[1] = "贵州茅台"; quoteFields[2] = "600519"; quoteFields[3] = "1488.99"; quoteFields[4] = "1481.06";
  quoteFields[9] = "1488.98"; quoteFields[10] = "3"; quoteFields[19] = "1488.99"; quoteFields[20] = "2"; quoteFields[30] = "20261202142245";
  const tapeText = slowTransport(`v_sh600519="${quoteFields.join("~")}";`);
  const pulse = createMarketPulseFeeds({ fetchJson: async () => ({}), fetchText: tapeText.run });
  const pulseRun = await abandonThenAskAgain(signal => pulse.stockTape({ code: "600519", signal }));
  assert.equal(pulseRun.abandoned, "AbortError");
  assert.equal(pulseRun.again.value?.code, "600519", `pulse: ${pulseRun.again.error?.name} ${pulseRun.again.error?.message}`);

  const bseRoster = slowTransport({
    members: [{ code: "920001", symbol: "bj920001", name: "北交样本" }],
    total: 1, complete: true, source: "测试", sourceUrl: "https://example.com", fetchedAt: "2026-12-04T06:00:00.000Z"
  });
  const beijing = createBeijingSectorSource({
    readUniverse: opts => bseRoster.run("https://example.com/bse", opts),
    readQuote: async code => ({ code, latest: 12.5, changePct: 1.8, amount: 5e6, turnover: 2.1, quoteAsOf: "2026-12-04 14:30:00 北京时间" })
  });
  const beijingRun = await abandonThenAskAgain(signal => beijing.load({ signal }));
  assert.equal(beijingRun.abandoned, "AbortError");
  assert.equal(beijingRun.again.value?.members?.length, 1, `beijing: ${beijingRun.again.error?.name}`);

  const bondFeed = slowTransport({
    list: [{ bond_code: "123288", bond_name: "隆新转债", code: "301149", name: "隆华新材料", market_id: 35, stock_market_id: 33, sub_date: "2026-09-29", listing_date: "2026-10-19", expire_date: "2032-09-29" }]
  });
  const convertibleNow = Date.parse("2026-12-04T07:30:00.000Z");
  const convertible = createConvertibleSource({
    now: () => convertibleNow,
    store: { read: () => ({ schema: 1, discoveredAt: new Date(convertibleNow).toISOString(), bonds: [] }), write: () => {} },
    readFeed: signal => bondFeed.run("https://example.com/bonds", { signal }),
    readQuote: async (_market, code) => normalizeBondQuote(code, { items: { 5: code, 10: "131.5", 6: "130.9", 7: "130.2", 8: "132.6", 9: "130.1", 13: "9000", 19: "1200000", 199112: "0.5", 1968584: "2.1", name: "隆新转债", updateTime: "2026-12-04 15:00" } })
  });
  const convertibleRun = await abandonThenAskAgain(signal => convertible.load({ signal }));
  assert.equal(convertibleRun.abandoned, "AbortError");
  assert.ok(convertibleRun.again.value?.members?.length >= 1, `convertible: ${convertibleRun.again.error?.name}`);
});

test("callers that overlap a live request still share it", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-04T07:30:00.000Z") });
  const reports = slowTransport({ result: { data: [{ SECURITY_CODE: "600519", SECURITY_NAME_ABBR: "贵州茅台", REPORTDATE: "2026-09-30 00:00:00", DATATYPE: "2026年 三季报", BASIC_EPS: 51.53 }] } });
  const fundamentals = createFundamentals({ fetchJson: reports.run });
  const leaving = new AbortController();
  const a = fundamentals.load("600519", { signal: leaving.signal }).catch(error => error.name);
  const b = fundamentals.load("600519", { signal: new AbortController().signal });
  await wait(5);
  leaving.abort();
  assert.equal(await a, "AbortError");
  assert.equal((await b).reports.length, 1, "one subscriber leaving does not cancel the other");
  assert.equal(reports.calls(), 1, "the two callers shared one request");
});
