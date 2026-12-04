"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  CATEGORIES,
  SORTS,
  MARKETS,
  STYLE_BROAD_INDICES,
  STYLE_THS_BOARDS,
  FALLBACK_INDICES,
  normalizeCategory,
  normalizeSort,
  normalizeMarket,
  matchesMarket,
  isStStockName,
  normalizeBoardMatchName,
  parseThsBoardTable,
  parseThsFundFlowBoardTable,
  parseThsStockFundFlowTable,
  parseChineseMoney,
  parseThsIndexTable,
  parseTencentBoardRank,
  parseTencentStockRank,
  parseThsLimitUpPool,
  parseTencentStyleQuotes,
  parseTencentIndexMetrics,
  parseThsStyleRealhead,
  sortHotBoardItems,
  summarizeHotBoard,
  createHotSectorBoards
} = require("./sector-hot-boards.cjs");

const SAMPLE_THSHY_HTML = `
<table><tbody>
  <tr>
    <td>1</td>
    <td><a href="http://q.10jqka.com.cn/thshy/detail/code/881108/">化学原料</a></td>
    <td class="c-rise">3.51</td>
    <td>1581.40</td>
    <td>145.77</td>
    <td>-3.10</td>
    <td class="c-rise">53</td>
    <td class="c-fall">6</td>
    <td>9.22</td>
    <td><a href="http://stockpage.10jqka.com.cn/920304/">迪尔化工</a></td>
    <td>10.08</td>
    <td class="c-rise">29.90</td>
  </tr>
  <tr>
    <td>2</td>
    <td><a href="http://q.10jqka.com.cn/thshy/detail/code/881274/">影视院线</a></td>
    <td class="c-fall">-2.20</td>
    <td>1582.20</td>
    <td>--</td>
    <td></td>
    <td>4</td>
    <td>16</td>
    <td>5.75</td>
    <td><a href="http://stockpage.10jqka.com.cn/000802/">北京文化</a></td>
    <td>--</td>
    <td></td>
  </tr>
  <tr>
    <td>3</td>
    <td><a href="http://q.10jqka.com.cn/thshy/detail/code/881999/">空数据项</a></td>
    <td>--</td>
    <td>--</td><td>--</td><td>--</td><td>--</td><td>--</td><td>--</td><td>--</td><td>--</td><td>--</td>
  </tr>
</tbody></table>
`;

const SAMPLE_DY_HTML = `
<table><tbody>
  <tr>
    <td>1</td>
    <td><a href="http://q.10jqka.com.cn/dy/detail/code/882016/">吉林</a></td>
    <td class="c-rise">1.75</td>
    <td>1026.53</td>
    <td>66.22</td>
    <td>-1.46</td>
    <td>33</td>
    <td>13</td>
    <td>6.45</td>
    <td><a href="http://stockpage.10jqka.com.cn/003029/">吉大正元</a></td>
    <td>23.40</td>
    <td>9.98</td>
  </tr>
  <tr>
    <td>2</td>
    <td><a href="http://q.10jqka.com.cn/dy/detail/code/882030/">西藏</a></td>
    <td class="c-rise">1.65</td>
    <td>420.10</td>
    <td>43.29</td>
    <td>1.86</td>
    <td>18</td>
    <td>4</td>
    <td>12.10</td>
    <td><a href="http://stockpage.10jqka.com.cn/002827/">高争民爆</a></td>
    <td>32.10</td>
    <td>9.71</td>
  </tr>
</tbody></table>
`;

const SAMPLE_GNZJL_HTML = `
<table><tbody>
  <tr>
    <td class="first tc">1</td>
    <td class="tl"><a href="http://q.10jqka.com.cn/gn/detail/code/308834/">民爆概念</a></td>
    <td>1562.76</td>
    <td>5.79%</td>
    <td>26.92</td>
    <td>26.88</td>
    <td>0.04</td>
    <td>25</td>
    <td><a href="http://stockpage.10jqka.com.cn/300722/">新余国科</a></td>
    <td>12.77%</td>
    <td>22.17</td>
  </tr>
  <tr>
    <td class="first tc">2</td>
    <td class="tl"><a href="http://q.10jqka.com.cn/gn/detail/code//"></a></td>
    <td></td>
    <td>0.00%</td>
    <td>0.00</td>
    <td>0.00</td>
    <td>0.00</td>
    <td></td>
    <td><a href="http://stockpage.10jqka.com.cn//"></a></td>
    <td></td>
    <td></td>
  </tr>
</tbody></table>
`;

const SAMPLE_ZS_HTML = `
<table><tbody>
  <tr>
    <td>1</td>
    <td><a href="http://q.10jqka.com.cn/zs/detail/code/399805/">399805</a></td>
    <td><a href="http://q.10jqka.com.cn/zs/detail/code/399805/">互联金融</a></td>
    <td>2691.15</td>
    <td>80.54</td>
    <td>3.08</td>
    <td>2610.61</td>
    <td>2592.96</td>
    <td>2704.98</td>
    <td>2591.10</td>
    <td>2803.89</td>
    <td>411.89</td>
  </tr>
  <tr>
    <td>2</td>
    <td><a href="http://q.10jqka.com.cn/zs/detail/code/000001/">000001</a></td>
    <td><a href="http://q.10jqka.com.cn/zs/detail/code/000001/">上证指数</a></td>
    <td>3530.12</td>
    <td>16.86</td>
    <td>0.48</td>
    <td>3513.26</td>
    <td>3515.00</td>
    <td>3536.00</td>
    <td>3509.00</td>
    <td>41200.00</td>
    <td>5210.40</td>
  </tr>
</tbody></table>
`;

const SAMPLE_QQ_BOARD_JSON = {
  code: 0,
  data: {
    rank_list: [
      {
        code: "pt02GN2451",
        name: "民爆",
        zdf: "5.79",
        speed: "0.46",
        lb: "2.14",
        hsl: "3.08",
        turnover: "145526",
        zljlr: "9338.08",
        zgb: "23/25",
        zxj: "1562.76",
        zd: "85.5",
        lzg: { code: "sz300722", name: "新余国科", zdf: "12.77", zxj: "22.17" }
      }
    ]
  }
};

const SAMPLE_QQ_STOCK_JSON = {
  code: 0,
  data: {
    rank_list: [
      {
        code: "sz002146",
        name: "荣盛发展",
        zdf: "4.26",
        speed: "3.16",
        lb: "1.59",
        hsl: "6.83",
        turnover: "24812",
        zljlr: "1200.5",
        zxj: "1.96",
        zd: "0.08",
        stock_type: "GP-A"
      },
      {
        code: "sh688435",
        name: "英方软件",
        zdf: "10.97",
        speed: "2.66",
        lb: "2.08",
        hsl: "9.37",
        turnover: "35100",
        zljlr: "4210.0",
        zxj: "34.12",
        zd: "3.37",
        stock_type: "GP-A"
      }
    ]
  }
};

const SAMPLE_LIMIT_UP_POOL_JSON = {
  data: {
    page: { total: 87 },
    info: [
      {
        code: "002642",
        name: "荣联科技",
        change_rate: 10.04,
        latest: 12.16,
        turnover_rate: 15.67,
        order_amount: 125000000,
        high_days: "10天7板",
        high_days_value: 458762,
        reason_type: "网络安全+算力租赁"
      },
      {
        code: "300722",
        name: "新余国科",
        change_rate: 20.0,
        latest: 22.17,
        turnover_rate: 11.2,
        order_amount: 98000000,
        high_days: "首板",
        high_days_value: 65537,
        reason_type: "民爆+网络安全"
      }
    ]
  }
};

function makeTencentLine(symbol, name, code, latest, change, pct, amountWan, hs = "", lb = "") {
  const fields = Array.from({ length: 55 }, () => "");
  fields[1] = name;
  fields[2] = code;
  fields[3] = String(latest);
  fields[31] = String(change);
  fields[32] = String(pct);
  fields[37] = String(amountWan);
  fields[38] = String(hs);
  fields[49] = String(lb);
  return `v_${symbol}="${fields.join("~")}";`;
}

test("normalizeCategory, normalizeSort, normalizeMarket, and matchesMarket support all filters and sorts", () => {
  assert.deepEqual(CATEGORIES, ["industry", "concept", "style", "region", "index", "stock"]);
  assert.deepEqual(SORTS, ["desc", "speed", "volumeRatio", "limitUp", "inflow", "amount", "turnoverRate", "asc"]);
  assert.deepEqual(MARKETS, ["all", "sh", "sz", "main", "cyb", "kcb", "bj"]);
  assert.equal(normalizeCategory("STOCK"), "stock");
  assert.equal(normalizeCategory("unknown"), "industry");
  assert.equal(normalizeSort("industry", "speed"), "speed");
  assert.equal(normalizeSort("industry", "volumeRatio"), "volumeRatio");
  assert.equal(normalizeSort("industry", "limitUp"), "limitUp");
  assert.equal(normalizeSort("industry", "inflow"), "inflow");
  assert.equal(normalizeSort("industry", "amount"), "desc");
  assert.equal(normalizeSort("style", "limitUp"), "limitUp");
  assert.equal(normalizeSort("index", "volumeRatio"), "volumeRatio");
  assert.equal(normalizeSort("index", "speed"), "desc");
  assert.equal(normalizeSort("stock", "limitUp"), "limitUp");
  assert.equal(normalizeSort("stock", "turnoverRate"), "turnoverRate");
  assert.equal(normalizeMarket("KCB"), "kcb");
  assert.equal(normalizeMarket("bad"), "all");
  assert.equal(matchesMarket("600519", "sh"), true);
  assert.equal(matchesMarket("688171", "sh"), true);
  assert.equal(matchesMarket("688171", "main"), false);
  assert.equal(matchesMarket("688171", "kcb"), true);
  assert.equal(matchesMarket("300641", "cyb"), true);
  assert.equal(matchesMarket("300641", "sz"), true);
  assert.equal(matchesMarket("920304", "bj"), true);
  assert.equal(matchesMarket("430047", "bj"), true);
  assert.equal(matchesMarket("832566", "bj"), true);
  assert.equal(matchesMarket("873122", "bj"), true);
  assert.equal(matchesMarket("43004", "bj"), false);
  assert.equal(matchesMarket("83256", "bj"), false);
  assert.equal(isStStockName("*ST京文"), true);
  assert.equal(isStStockName("ST东洋"), true);
  assert.equal(isStStockName("贵州茅台"), false);
  assert.equal(normalizeBoardMatchName("IT服务Ⅱ"), "it服务");
  assert.equal(normalizeBoardMatchName("民爆概念"), "民爆");
  assert.equal(normalizeBoardMatchName("广东(除深圳)"), "广东");
});

test("parseThsBoardTable extracts industry and region rows while preserving null for blank cells", () => {
  const industries = parseThsBoardTable(SAMPLE_THSHY_HTML, { detailKind: "thshy" });
  assert.equal(industries.length, 2);
  assert.equal(industries[0].code, "881108");
  assert.equal(industries[0].name, "化学原料");
  assert.equal(industries[0].changePct, 3.51);
  assert.equal(industries[0].speed, null);
  assert.equal(industries[0].volumeRatio, null);
  assert.equal(industries[0].limitUpCount, null);
  assert.equal(industries[0].amount, 14577000000);
  assert.equal(industries[0].netInflow, -310000000);
  assert.equal(industries[0].rising, 53);
  assert.equal(industries[0].falling, 6);
  assert.equal(industries[0].leaderCode, "920304");

  assert.equal(industries[1].amount, null);
  assert.equal(industries[1].netInflow, null);
  assert.equal(industries[1].leaderPrice, null);
  assert.equal(industries[1].leaderChangePct, null);

  const regions = parseThsBoardTable(SAMPLE_DY_HTML, { detailKind: "dy" });
  assert.equal(regions.length, 2);
  assert.equal(regions[0].code, "882016");
  assert.equal(regions[1].netInflow, 186000000);
});

test("parseThsFundFlowBoardTable, parseTencentBoardRank, parseTencentStockRank, and parseThsLimitUpPool parse accurately", () => {
  const concepts = parseThsFundFlowBoardTable(SAMPLE_GNZJL_HTML);
  assert.equal(concepts.length, 1);
  assert.equal(concepts[0].code, "308834");
  assert.equal(concepts[0].changePct, 5.79);

  const qqBoards = parseTencentBoardRank(SAMPLE_QQ_BOARD_JSON);
  assert.equal(qqBoards.length, 1);
  assert.equal(qqBoards[0].speed, 0.46);
  assert.equal(qqBoards[0].volumeRatio, 2.14);
  assert.equal(qqBoards[0].turnoverRate, 3.08);
  assert.equal(qqBoards[0].rising, 23);
  assert.equal(qqBoards[0].falling, 2);
  assert.equal(qqBoards[0].leaderCode, "300722");

  const qqStocks = parseTencentStockRank(SAMPLE_QQ_STOCK_JSON);
  assert.equal(qqStocks.length, 2);
  assert.equal(qqStocks[0].code, "002146");
  assert.equal(qqStocks[0].speed, 3.16);
  assert.equal(qqStocks[0].volumeRatio, 1.59);
  assert.equal(qqStocks[0].subGroup, "主板");
  assert.equal(qqStocks[1].subGroup, "科创板");

  const pool = parseThsLimitUpPool(SAMPLE_LIMIT_UP_POOL_JSON);
  assert.equal(pool.total, 87);
  assert.equal(pool.stocks.length, 2);
  // Bit-packed high_days_value (458762) must decode to 7 boards, never raw 458762
  assert.equal(pool.stocks[0].limitUpCount, 7);
  assert.equal(pool.stocks[0].tag, "10天7板");
  assert.equal(pool.stocks[1].limitUpCount, 1);
  assert.equal(pool.themeCounts.get("网络安全"), 2);
  assert.equal(pool.themeCounts.get("民爆"), 1);
});

test("parseThsIndexTable, parseTencentStyleQuotes, parseTencentIndexMetrics, and parseThsStyleRealhead extract speed/lb/zt", () => {
  const indices = parseThsIndexTable(SAMPLE_ZS_HTML);
  assert.equal(indices.length, 2);
  assert.equal(indices[0].code, "399805");
  assert.equal(indices[1].subGroup, "核心宽基");

  const tencentText = [
    makeTencentLine("sz399372", "大盘成长", "399372", 5180.2, 16.5, 0.32, 19450000, "0.64", "1.14"),
    makeTencentLine("sh000922", "中证红利", "000922", 5412.8, -24.5, -0.45, 9654000, "0.26", "0.70")
  ].join("\n");
  const broad = parseTencentStyleQuotes(tencentText, STYLE_BROAD_INDICES);
  assert.equal(broad.length, 2);
  assert.equal(broad[0].volumeRatio, 1.14);
  assert.equal(broad[0].turnoverRate, 0.64);

  const metrics = parseTencentIndexMetrics(tencentText);
  assert.equal(metrics.get("399372").volumeRatio, 1.14);
  assert.equal(metrics.get("000922").turnoverRate, 0.26);

  const realhead = parseThsStyleRealhead(
    'quotebridge_v6_realhead_bk_883900_defer_last({"items":{"name":"昨日涨停表现","10":"6754.314","264648":"75.806","199112":"1.14","2942":"0.34","1771976":"1.62","1968584":"13.23","276":"14.000","277":"1.000","19":"137362690000.000","37":"89","38":"50","39":"39"}})',
    STYLE_THS_BOARDS[0]
  );
  assert.ok(realhead);
  assert.equal(realhead.speed, 0.34);
  assert.equal(realhead.volumeRatio, 1.62);
  assert.equal(realhead.turnoverRate, 13.23);
  assert.equal(realhead.limitUpCount, 14);
  assert.equal(realhead.limitDownCount, 1);
});

test("sortHotBoardItems and summarizeHotBoard handle speed, volumeRatio, limitUp, and limitUpTotal", () => {
  const items = [
    { code: "1", name: "甲", changePct: 1.5, speed: 0.12, volumeRatio: 2.8, limitUpCount: 2, netInflow: -2e8, amount: 50e8 },
    { code: "2", name: "乙", changePct: 3.0, speed: 0.45, volumeRatio: 1.2, limitUpCount: 8, netInflow: 8e8, amount: 120e8 },
    { code: "3", name: "丙", changePct: -1.5, speed: -0.2, volumeRatio: 1.9, limitUpCount: null, netInflow: null, amount: 300e8 },
    { code: "4", name: "丁", changePct: 0, speed: null, volumeRatio: null, limitUpCount: 5, netInflow: 1e8, amount: null }
  ];
  assert.deepEqual(sortHotBoardItems(items, "desc").map(i => i.code), ["2", "1", "4", "3"]);
  assert.deepEqual(sortHotBoardItems(items, "asc").map(i => i.code), ["3", "4", "1", "2"]);
  assert.deepEqual(sortHotBoardItems(items, "speed").map(i => i.code), ["2", "1", "3", "4"]);
  assert.deepEqual(sortHotBoardItems(items, "volumeRatio").map(i => i.code), ["1", "3", "2", "4"]);
  assert.deepEqual(sortHotBoardItems(items, "limitUp").map(i => i.code), ["2", "4", "1", "3"]);
  assert.deepEqual(sortHotBoardItems(items, "inflow").map(i => i.code), ["2", "4", "1", "3"]);
  assert.deepEqual(sortHotBoardItems(items, "amount").map(i => i.code), ["3", "2", "1", "4"]);

  const summary = summarizeHotBoard(items, { complete: true, limitUpTotal: 87 });
  assert.equal(summary.limitUpTotal, 87);
  assert.equal(summary.avgChangePct, 0.75);
});

test("createHotSectorBoards enriches speed/volumeRatio/limitUpCount across categories and supports stock rankings", async () => {
  const calls = [];
  let clock = 1_700_000_000_000;
  const service = createHotSectorBoards({
    now: () => clock,
    getHexinToken: () => "VALID_MOCK_HEXIN_TOKEN_1234567890",
    fetchJson: async (url) => {
      calls.push({ url });
      if (url.includes("limit_up_pool")) return SAMPLE_LIMIT_UP_POOL_JSON;
      if (url.includes("rank/pt/getRank")) return SAMPLE_QQ_BOARD_JSON;
      if (url.includes("rank/hs/getBoardRankList")) return SAMPLE_QQ_STOCK_JSON;
      throw new Error(`unexpected json ${url}`);
    },
    fetchText: async (url) => {
      calls.push({ url });
      if (url.includes("/dy/index/")) return SAMPLE_DY_HTML;
      if (url.includes("/bk_882016/")) {
        return 'cb({"items":{"name":"吉林","199112":"1.75","2942":"0.15","1771976":"1.44","1968584":"2.06","276":"4.000","277":"0.000"}})';
      }
      if (url.includes("/bk_882030/")) {
        return 'cb({"items":{"name":"西藏","199112":"1.65","2942":"0.22","1771976":"1.12","1968584":"2.48","276":"3.000","277":"0.000"}})';
      }
      if (url.includes("/funds/gnzjl/")) return SAMPLE_GNZJL_HTML;
      if (url.includes("/zs/index/")) throw new Error("zs down");
      if (url.includes("qt.gtimg.cn")) {
        return FALLBACK_INDICES.slice(0, 3).map((m, i) =>
          makeTencentLine(m.tencent, m.name, m.code, 3000 + i * 100, 10 - i * 15, 0.5 - i * 0.4, 1000000, "1.2", String(1.5 - i * 0.2))
        ).join("\n");
      }
      throw new Error(`unexpected text ${url}`);
    }
  });

  // Region: enriches official THS realhead 涨停数/涨速/量比 and reuses cache across sorts
  const regionZt = await service.load({ category: "region", sort: "limitUp" });
  assert.equal(regionZt.items[0].name, "吉林");
  assert.equal(regionZt.items[0].limitUpCount, 4);
  assert.equal(regionZt.items[0].volumeRatio, 1.44);
  assert.equal(regionZt.items[0].speed, 0.15);
  assert.equal(regionZt.summary.limitUpTotal, 87);

  const regionSpeed = await service.load({ category: "region", sort: "speed" });
  assert.equal(regionSpeed.items[0].name, "西藏");
  assert.equal(calls.filter(c => c.url.includes("/dy/index/")).length, 1);

  // Concept limitUp: matches "民爆概念" -> "民爆" (1) and synthesizes "网络安全" (2) with changePct = null (never faking board gain!)
  const conceptLimit = await service.load({ category: "concept", sort: "limitUp" });
  const cyber = conceptLimit.items.find(i => i.name === "网络安全");
  assert.ok(cyber);
  assert.equal(cyber.limitUpCount, 2);
  assert.equal(cyber.changePct, null);
  const blast = conceptLimit.items.find(i => i.name === "民爆概念");
  assert.equal(blast.limitUpCount, 1);
  assert.equal(blast.speed, 0.46);
  assert.equal(blast.volumeRatio, 2.14);

  // Stock speed & market filtering (reuses cached aStock payload across all/sh/sz/main!)
  const stockSpeed = await service.load({ category: "stock", sort: "speed", market: "all" });
  assert.equal(stockSpeed.items.length, 2);
  assert.equal(stockSpeed.items[0].name, "荣盛发展");
  assert.equal(stockSpeed.items[0].speed, 3.16);

  const stockSpeedSh = await service.load({ category: "stock", sort: "speed", market: "sh" });
  assert.deepEqual(stockSpeedSh.items.map(i => i.code), ["688435"]);
  assert.equal(calls.filter(c => c.url.includes("board_code=aStock")).length, 1);

  const stockLimit = await service.load({ category: "stock", sort: "limitUp" });
  assert.equal(stockLimit.items[0].name, "荣联科技");
  assert.equal(stockLimit.items[0].limitUpCount, 7);
  assert.equal(stockLimit.items[0].tag, "10天7板");

  // Index fallback preserves Tencent volumeRatio
  const indexFallback = await service.load({ category: "index", sort: "volumeRatio" });
  assert.equal(indexFallback.items[0].volumeRatio, 1.5);

  clock += 35_000;
  await service.load({ category: "region", sort: "desc" });
  assert.equal(calls.filter(c => c.url.includes("/dy/index/")).length, 2);
});

test("createHotSectorBoards isolates caller abort so one cancelled caller does not abort shared flight", async () => {
  let resolveFetch;
  let upstreamAborted = false;
  const service = createHotSectorBoards({
    fetchJson: async () => ({ code: 0, data: { rank_list: [] } }),
    fetchText: (url, options) => {
      if (url.includes("/bk_")) return Promise.resolve('cb({"items":{}})');
      return new Promise((resolve, reject) => {
        options?.signal?.addEventListener("abort", () => {
          upstreamAborted = true;
          reject(new DOMException("Aborted", "AbortError"));
        }, { once: true });
        resolveFetch = () => resolve(SAMPLE_DY_HTML);
      });
    }
  });

  const acA = new AbortController();
  const acB = new AbortController();
  const pA = service.load({ category: "region", signal: acA.signal });
  const pB = service.load({ category: "region", signal: acB.signal });

  acA.abort();
  await assert.rejects(pA, { name: "AbortError" });
  assert.equal(upstreamAborted, false, "shared flight must remain alive while caller B waits");

  resolveFetch();
  const resultB = await pB;
  assert.equal(resultB.items.length, 2);
});

test("HotSectorBoardCard and StockLeaderboardCard render side-by-side below IndexBoard with full Tonghuashun filters", () => {
  const cockpitSrc = fs.readFileSync(path.resolve(__dirname, "../src/features/cockpit/TodayCockpitView.tsx"), "utf8");
  const indexPos = cockpitSrc.indexOf('aria-label="主要指数"');
  const hotSectorPos = cockpitSrc.indexOf("<HotSectorBoardCard");
  const stockRankPos = cockpitSrc.indexOf("<StockLeaderboardCard");
  const pulsePos = cockpitSrc.indexOf('aria-label="今日大盘"');
  assert.ok(indexPos > 0 && hotSectorPos > indexPos && stockRankPos > hotSectorPos && pulsePos > stockRankPos);

  const cardSrc = fs.readFileSync(path.resolve(__dirname, "../src/features/cockpit/HotSectorBoardCard.tsx"), "utf8");
  for (const label of ["行业", "概念", "风格", "地域", "指数"]) {
    assert.ok(cardSrc.includes(`label: "${label}"`), `HotSectorBoardCard must expose ${label} tab`);
  }
  for (const sortLabel of ["涨幅", "涨速", "量比", "涨停数", "净流", "跌幅"]) {
    assert.ok(cardSrc.includes(`label: "${sortLabel}"`), `HotSectorBoardCard must expose ${sortLabel} sort`);
  }

  const rankSrc = fs.readFileSync(path.resolve(__dirname, "../src/features/cockpit/StockLeaderboardCard.tsx"), "utf8");
  for (const tabLabel of ["涨幅榜", "跌幅榜", "快速涨幅", "成交额", "主力净流", "量比", "换手", "涨停池"]) {
    assert.ok(rankSrc.includes(`label: "${tabLabel}"`), `StockLeaderboardCard must expose ${tabLabel} tab`);
  }
  for (const mktLabel of ["全部A", "沪市", "深市", "主板", "创业板", "科创板", "北交所"]) {
    assert.ok(rankSrc.includes(`label: "${mktLabel}"`), `StockLeaderboardCard must expose ${mktLabel} market filter`);
  }
});

test("parseChineseMoney and parseThsStockFundFlowTable parse THS ggzjl stock ranking accurately", () => {
  assert.equal(parseChineseMoney("1.58亿"), 158000000);
  assert.equal(parseChineseMoney("-6644.20万"), -66442000);
  assert.equal(parseChineseMoney("--"), null);
  assert.equal(parseChineseMoney(""), null);

  const ggzjlHtml = `<table><tbody>
    <tr>
      <td>1</td>
      <td><a href="http://stockpage.10jqka.com.cn/300641/">300641</a></td>
      <td><a href="http://stockpage.10jqka.com.cn/300641/">正丹股份</a></td>
      <td>13.42</td>
      <td>20.04%</td>
      <td>3.65%</td>
      <td>9172.70万</td>
      <td>1.58亿</td>
      <td>-6644.20万</td>
      <td>2.50亿</td>
    </tr>
    <tr>
      <td>2</td>
      <td><a href="http://stockpage.10jqka.com.cn/688171/">688171</a></td>
      <td><a href="http://stockpage.10jqka.com.cn/688171/">纬德信息</a></td>
      <td>25.06</td>
      <td>20.02%</td>
      <td>--</td>
      <td>--</td>
      <td>--</td>
      <td>2689.85万</td>
      <td>2.04亿</td>
    </tr>
  </tbody></table>`;
  const rows = parseThsStockFundFlowTable(ggzjlHtml);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].code, "300641");
  assert.equal(rows[0].name, "正丹股份");
  assert.equal(rows[0].latest, 13.42);
  assert.equal(rows[0].changePct, 20.04);
  assert.equal(rows[0].turnoverRate, 3.65);
  assert.equal(rows[0].netInflow, -66442000);
  assert.equal(rows[0].amount, 250000000);
  assert.equal(rows[0].subGroup, "创业板");
  assert.equal(rows[1].subGroup, "科创板");
  assert.equal(rows[1].turnoverRate, null);
});

test("createHotSectorBoards deduplicates concurrent limit_up_pool fetches and clears fake-zero BJ netInflow", async () => {
  let limitUpCalls = 0;
  const service = createHotSectorBoards({
    fetchJson: async (url) => {
      if (url.includes("limit_up_pool")) {
        limitUpCalls += 1;
        await new Promise(r => setTimeout(r, 15));
        return SAMPLE_LIMIT_UP_POOL_JSON;
      }
      if (url.includes("board_code=bjs")) {
        return {
          code: 0,
          data: {
            rank_list: [
              { code: "bj920304", name: "迪尔化工", zdf: "29.90", zxj: "10.08", zd: "2.32", turnover: "11756", zljlr: "0.00", lb: "3.49", hsl: "8.94", speed: "0.85" },
              { code: "bj430047", name: "诺思兰德", zdf: "5.20", zxj: "18.20", zd: "0.90", turnover: "5200", zljlr: "0.00", lb: "1.42", hsl: "2.10", speed: "0.15" }
            ]
          }
        };
      }
      return SAMPLE_QQ_BOARD_JSON;
    },
    fetchText: async (url) => {
      if (url.includes("/dy/")) return SAMPLE_DY_HTML;
      if (url.includes("/bk_")) return 'cb({"items":{}})';
      return "";
    }
  });

  const [regionRes, bjRes] = await Promise.all([
    service.load({ category: "region", sort: "desc" }),
    service.load({ category: "stock", sort: "inflow", market: "bj" })
  ]);
  assert.equal(limitUpCalls, 1, "concurrent cold-start callers must share ONE limit_up_pool request");
  assert.equal(regionRes.items.length, 2);
  assert.equal(bjRes.items.length, 2);
  assert.equal(bjRes.items[0].code, "920304");
  assert.equal(bjRes.items[1].code, "430047");
  assert.equal(bjRes.items[0].netInflow, null, "Tencent BSE fake 0.00 zljlr must be normalized to null");
  assert.equal(bjRes.items[1].netInflow, null);
});

test("createHotSectorBoards uses dedicated sub-board feed for kcb/cyb and detects 30cm limit-ups for bj+limitUp", async () => {
  const seenUrls = [];
  const service = createHotSectorBoards({
    fetchJson: async (url) => {
      seenUrls.push(url);
      if (url.includes("limit_up_pool")) return SAMPLE_LIMIT_UP_POOL_JSON;
      if (url.includes("board_code=kcb")) {
        return {
          code: 0,
          data: {
            rank_list: [
              { code: "sh688171", name: "纬德信息", zdf: "20.02", zxj: "25.06", zd: "4.18", turnover: "20400", zljlr: "2689.8", lb: "2.35", hsl: "14.20", speed: "1.12" },
              { code: "sh688435", name: "英方软件", zdf: "10.97", zxj: "34.12", zd: "3.37", turnover: "35100", zljlr: "4210.0", lb: "2.08", hsl: "9.37", speed: "0.85" }
            ]
          }
        };
      }
      if (url.includes("board_code=bjs")) {
        return {
          code: 0,
          data: {
            rank_list: [
              { code: "bj920304", name: "迪尔化工", zdf: "29.90", zxj: "10.08", zd: "2.32", turnover: "11756", zljlr: "0.00", lb: "3.49", hsl: "8.94", speed: "0.85" },
              { code: "bj430047", name: "诺思兰德", zdf: "8.50", zxj: "18.20", zd: "1.42", turnover: "5200", zljlr: "0.00", lb: "1.42", hsl: "2.10", speed: "0.15" }
            ]
          }
        };
      }
      return { code: 0, data: { rank_list: [] } };
    },
    fetchText: async () => {
      throw new Error("kcb and bj+limitUp must not depend on All-A ggzjl top 100");
    }
  });

  const kcbRes = await service.load({ category: "stock", sort: "amount", market: "kcb" });
  assert.ok(seenUrls.some(u => u.includes("board_code=kcb")), "kcb must query dedicated board_code=kcb");
  assert.equal(kcbRes.items.length, 2);
  assert.equal(kcbRes.items[0].code, "688435");

  const bjLimitRes = await service.load({ category: "stock", sort: "limitUp", market: "bj" });
  assert.equal(bjLimitRes.items.length, 1, "only >=29.5% BSE stocks qualify as 30cm limit-ups");
  assert.equal(bjLimitRes.items[0].code, "920304");
  assert.equal(bjLimitRes.items[0].tag, "30cm涨停");
  assert.equal(bjLimitRes.items[0].netInflow, null);
});
