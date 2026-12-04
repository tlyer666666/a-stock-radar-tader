"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  SCOPES,
  normalizeScope,
  parseThsOfficialMarketFunds,
  parseThsMarketFundStructure,
  parseThsBoardFundFlow,
  parseThsStockFundFlow,
  splitInflowOutflow,
  createMarketFundFlow
} = require("./market-fund-flow.cjs");

const SAMPLE_OFFICIAL_FUNDS_JSON = JSON.stringify({
  status_code: 0,
  status_msg: "",
  data: {
    code: "883957",
    marketId: "48",
    fundsData: {
      largeOrderFlow: {
        mass_capital_inflow: 232439439030,
        mass_capital_outflow: 240644353369,
        mass_capital_net_inflow: -8204914339,
        big_capital_inflow: 246604274054,
        big_capital_outflow: 258931749875,
        big_capital_net_inflow: -12327475822,
        medium_capital_net_inflow: -10056338064,
        small_capital_net_inflow: 30582602466
      }
    }
  }
});

const SAMPLE_ALL_A_JSONP =
  'quotebridge_v6_realhead_bk_883957_defer_last({"items":{"name":"同花顺全A(沪深京)","updateTime":"2026-12-03 15:00","199112":"0.70","19":"1644281000000.000","223":"121629000000.000","224":"132283000000.000","225":"128629000000.000","226":"142040000000.000","237":"294168000000.000","238":"296986000000.000","259":"251934000000.000","260":"275998000000.000"}})';

const SAMPLE_HYZJL_IN_HTML = `
<table><tbody>
  <tr>
    <td>1</td>
    <td><a href="http://q.10jqka.com.cn/thshy/detail/code/881169/">贵金属</a></td>
    <td>4259.57</td>
    <td>2.75%</td>
    <td>66.29</td>
    <td>53.69</td>
    <td>12.60</td>
    <td>12</td>
    <td><a href="http://stockpage.10jqka.com.cn/600547/">山东黄金</a></td>
    <td>5.82%</td>
    <td>28.40</td>
  </tr>
  <tr>
    <td>2</td>
    <td><a href="http://q.10jqka.com.cn/thshy/detail/code//"></a></td>
    <td></td><td>0.00%</td><td>0.00</td><td>0.00</td><td>0.00</td><td></td><td></td><td></td><td></td>
  </tr>
</tbody></table>
`;

const SAMPLE_HYZJL_OUT_HTML = `
<table><tbody>
  <tr>
    <td>1</td>
    <td><a href="http://q.10jqka.com.cn/thshy/detail/code/881121/">半导体</a></td>
    <td>13570.1</td>
    <td>-0.39%</td>
    <td>716.27</td>
    <td>808.60</td>
    <td>-92.33</td>
    <td>159</td>
    <td><a href="http://stockpage.10jqka.com.cn/688981/">中芯国际</a></td>
    <td>5.12%</td>
    <td>92.60</td>
  </tr>
</tbody></table>
`;

const SAMPLE_GGZJL_IN_HTML = `
<table><tbody>
  <tr>
    <td>1</td>
    <td><a href="http://stockpage.10jqka.com.cn/601899/">601899</a></td>
    <td><a href="http://stockpage.10jqka.com.cn/601899/">紫金矿业</a></td>
    <td>18.42</td>
    <td>3.45%</td>
    <td>1.42%</td>
    <td>26.70亿</td>
    <td>19.03亿</td>
    <td>7.67亿</td>
    <td>45.73亿</td>
  </tr>
</tbody></table>
`;

const SAMPLE_GGZJL_OUT_HTML = `
<table><tbody>
  <tr>
    <td>1</td>
    <td><a href="http://stockpage.10jqka.com.cn/000034/">000034</a></td>
    <td><a href="http://stockpage.10jqka.com.cn/000034/">神州数码</a></td>
    <td>38.42</td>
    <td>-4.18%</td>
    <td>--</td>
    <td>24.59亿</td>
    <td>40.65亿</td>
    <td>-16.06亿</td>
    <td>65.24亿</td>
  </tr>
</tbody></table>
`;

test("normalizeScope, parseThsOfficialMarketFunds, and parseThsMarketFundStructure compute exact 4-tier A-share main flow", () => {
  assert.deepEqual(SCOPES, ["industry", "concept", "stock"]);
  assert.equal(normalizeScope("STOCK"), "stock");
  assert.equal(normalizeScope("unknown"), "industry");

  const realhead = parseThsMarketFundStructure(SAMPLE_ALL_A_JSONP);
  assert.ok(realhead);
  assert.equal(realhead.name, "同花顺全A(沪深京)");
  assert.equal(realhead.totalAmount, 1644281000000);

  const official = parseThsOfficialMarketFunds(SAMPLE_OFFICIAL_FUNDS_JSON, realhead);
  assert.ok(official);
  assert.equal(official.name, "同花顺全A(沪深京)");
  assert.equal(official.totalAmount, 1644281000000);
  assert.equal(official.mainInflow, 232439439030 + 246604274054);
  assert.equal(official.mainOutflow, 240644353369 + 258931749875);
  assert.equal(official.mainNet, official.mainInflow - official.mainOutflow);
  assert.equal(official.mainInflowRatio, 49);
  assert.equal(official.tiers.length, 4);
  assert.equal(official.tiers[0].id, "super");
  assert.equal(official.tiers[0].label, "超大单");
  assert.equal(official.tiers[2].inflow, null);
  assert.equal(official.tiers[2].outflow, null);
  assert.equal(official.tiers[3].net, 30582602466);

  // Error status_code or blank realhead returns null (never fake zero)
  assert.equal(parseThsOfficialMarketFunds(JSON.stringify({ status_code: 1, data: {} })), null);
  assert.equal(parseThsMarketFundStructure('cb({"items":{"223":"","224":""}})'), null);
});

test("parseThsBoardFundFlow, parseThsStockFundFlow, and splitInflowOutflow preserve null and strict disjoint split", () => {
  const hyIn = parseThsBoardFundFlow(SAMPLE_HYZJL_IN_HTML);
  const hyOut = parseThsBoardFundFlow(SAMPLE_HYZJL_OUT_HTML);
  assert.equal(hyIn.length, 1);
  assert.equal(hyIn[0].code, "881169");
  assert.equal(hyIn[0].name, "贵金属");
  assert.equal(hyIn[0].inflow, 6629000000);
  assert.equal(hyIn[0].outflow, 5369000000);
  assert.equal(hyIn[0].netInflow, 1260000000);
  assert.equal(hyIn[0].leaderCode, "600547");

  assert.equal(hyOut.length, 1);
  assert.equal(hyOut[0].netInflow, -9233000000);

  const ggIn = parseThsStockFundFlow(SAMPLE_GGZJL_IN_HTML);
  const ggOut = parseThsStockFundFlow(SAMPLE_GGZJL_OUT_HTML);
  assert.equal(ggIn[0].netInflow, 767000000);
  assert.equal(ggOut[0].netInflow, -1606000000);
  assert.equal(ggOut[0].turnoverRate, null);

  // Deduplicates across both pages and strictly separates netInflow > 0 vs netInflow < 0
  const split = splitInflowOutflow(
    [{ code: "a", netInflow: 10 }, { code: "b", netInflow: -5 }, { code: "c", netInflow: 30 }],
    [{ code: "d", netInflow: -40 }, { code: "e", netInflow: 8 }, { code: "b", netInflow: -5 }, { code: "f", netInflow: -12 }, { code: "z", netInflow: 0 }]
  );
  assert.deepEqual(split.inflows.map(x => x.code), ["c", "a", "e"]);
  assert.deepEqual(split.outflows.map(x => x.code), ["d", "f", "b"]);

  // All-negative market day must NEVER leak negative rows into inflows or duplicate across columns
  const allNeg = splitInflowOutflow(
    [{ code: "x", netInflow: -10 }, { code: "y", netInflow: -50 }],
    [{ code: "y", netInflow: -50 }, { code: "x", netInflow: -10 }]
  );
  assert.deepEqual(allNeg.inflows, []);
  assert.deepEqual(allNeg.outflows.map(x => x.code), ["y", "x"]);
});

test("createMarketFundFlow prefers official stockpage funds, deduplicates concurrent market calls, and preserves cache on transient failure", async () => {
  const calls = [];
  let clock = 1_700_000_000_000;
  let failTables = false;
  const service = createMarketFundFlow({
    now: () => clock,
    getHexinToken: () => "MOCK_HEXIN_TOKEN_12345678901234567890",
    fetchText: async (url, options) => {
      calls.push({ url, headers: options?.headers || {} });
      if (url.includes("/stockpage/funds/")) return SAMPLE_OFFICIAL_FUNDS_JSON;
      if (url.includes("bk_883957")) return SAMPLE_ALL_A_JSONP;
      if (failTables) throw new Error("upstream 503");
      if (url.includes("/hyzjl/") && url.includes("/order/desc/")) return SAMPLE_HYZJL_IN_HTML;
      if (url.includes("/hyzjl/") && url.includes("/order/asc/")) return SAMPLE_HYZJL_OUT_HTML;
      if (url.includes("/ggzjl/") && url.includes("/order/desc/")) return SAMPLE_GGZJL_IN_HTML;
      if (url.includes("/ggzjl/") && url.includes("/order/asc/")) return SAMPLE_GGZJL_OUT_HTML;
      throw new Error(`unexpected ${url}`);
    }
  });

  // Launching industry and stock concurrently must share ONE market structure fetch
  const [hy, gg] = await Promise.all([
    service.load({ scope: "industry" }),
    service.load({ scope: "stock" })
  ]);
  assert.equal(hy.source, "同花顺行业资金流");
  assert.equal(hy.inflows[0].name, "贵金属");
  assert.equal(hy.outflows[0].name, "半导体");
  assert.equal(hy.market.tiers[0].label, "超大单");
  assert.equal(hy.market.tiers[3].net, 30582602466);
  assert.equal(gg.inflows[0].name, "紫金矿业");
  assert.equal(gg.outflows[0].name, "神州数码");
  assert.equal(calls.filter(c => c.url.includes("/stockpage/funds/")).length, 1);
  assert.equal(calls.filter(c => c.url.includes("bk_883957")).length, 1);

  // Calling industry again within TTL hits cache (0 extra requests)
  const before = calls.length;
  await service.load({ scope: "industry" });
  assert.equal(calls.length, before);

  // When tables transiently fail after TTL expiry while market endpoint still responds,
  // service must preserve prior cached non-empty tables instead of caching empty arrays
  clock += 35_000;
  failTables = true;
  const fallback = await service.load({ scope: "industry" });
  assert.equal(fallback.inflows.length, 1);
  assert.equal(fallback.inflows[0].name, "贵金属");
});

test("createMarketFundFlow isolates single caller abort from shared flight", async () => {
  let resolveIn;
  let upstreamAborted = false;
  const service = createMarketFundFlow({
    fetchText: (url, options) => {
      if (url.includes("/stockpage/funds/")) return Promise.resolve(SAMPLE_OFFICIAL_FUNDS_JSON);
      if (url.includes("bk_883957")) return Promise.resolve(SAMPLE_ALL_A_JSONP);
      if (url.includes("/order/asc/")) return Promise.resolve(SAMPLE_HYZJL_OUT_HTML);
      return new Promise((resolve, reject) => {
        options?.signal?.addEventListener("abort", () => {
          upstreamAborted = true;
          reject(new DOMException("Aborted", "AbortError"));
        }, { once: true });
        resolveIn = () => resolve(SAMPLE_HYZJL_IN_HTML);
      });
    }
  });

  const acA = new AbortController();
  const acB = new AbortController();
  const pA = service.load({ scope: "industry", signal: acA.signal });
  const pB = service.load({ scope: "industry", signal: acB.signal });

  acA.abort();
  await assert.rejects(pA, { name: "AbortError" });
  assert.equal(upstreamAborted, false, "shared flight must remain alive while caller B waits");

  resolveIn();
  const resB = await pB;
  assert.equal(resB.inflows[0].name, "贵金属");
});

test("MarketFundFlowCard is mounted below HotSectorBoardCard + StockLeaderboardCard in TodayCockpitView", () => {
  const cockpitSrc = fs.readFileSync(path.resolve(__dirname, "../src/features/cockpit/TodayCockpitView.tsx"), "utf8");
  const splitPos = cockpitSrc.indexOf("cockpit-market-split");
  const flowPos = cockpitSrc.indexOf("<MarketFundFlowCard");
  const pulsePos = cockpitSrc.indexOf('aria-label="今日大盘"');
  assert.ok(splitPos > 0 && flowPos > splitPos && pulsePos > flowPos,
    "MarketFundFlowCard must sit cleanly below cockpit-market-split and above MarketPulseCard");
});
