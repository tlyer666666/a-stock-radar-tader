"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createMarketPulseFeeds, parseOrderBook, parseTicks, summarizeTicks, normalizeBreadth, normalizeHotList, tencentSymbol } = require("./market-pulse-feeds.cjs");

const quoteLine = () => {
  const f = Array(50).fill("");
  f[1] = "贵州茅台"; f[2] = "600519"; f[3] = "1488.99"; f[4] = "1481.06"; f[7] = "20083"; f[8] = "14438";
  [[9, "1488.98", "3"], [11, "1488.97", "10"], [13, "1488.96", "17"], [15, "1488.95", "24"], [17, "1488.94", "31"]].forEach(([i, p, v]) => { f[i] = p; f[i + 1] = v; });
  [[19, "1488.99", "2"], [21, "1489.00", "13"], [23, "1489.01", "24"], [25, "1489.02", "35"], [27, "1489.03", "46"]].forEach(([i, p, v]) => { f[i] = p; f[i + 1] = v; });
  f[30] = "20261202142245"; f[32] = "0.54";
  return `v_sh600519="${f.join("~")}";`;
};

test("tencent symbols route Shanghai, Shenzhen and Beijing codes", () => {
  assert.equal(tencentSymbol("600519"), "sh600519");
  assert.equal(tencentSymbol("688981"), "sh688981");
  assert.equal(tencentSymbol("510300"), "sh510300");
  assert.equal(tencentSymbol("159915"), "sz159915");
  assert.equal(tencentSymbol("300750"), "sz300750");
  assert.equal(tencentSymbol("920087"), "bj920087");
});

test("order book parses five levels, inner/outer volume and commission ratio; mismatched code is rejected", () => {
  const book = parseOrderBook(quoteLine(), "600519");
  assert.equal(book.latest, 1488.99);
  assert.equal(book.bids.length, 5);
  assert.equal(book.asks.length, 5);
  assert.deepEqual(book.bids[0], { price: 1488.98, volume: 3 });
  assert.deepEqual(book.asks[4], { price: 1489.03, volume: 46 });
  assert.equal(book.outerVolume, 20083);
  assert.equal(book.innerVolume, 14438);
  assert.equal(book.commissionRatio, Math.round(((85 - 120) / 205) * 10000) / 100);
  assert.equal(book.time, "14:22:45");
  assert.equal(parseOrderBook(quoteLine(), "000001"), null);
  assert.equal(parseOrderBook("garbage", "600519"), null);
});

test("ticks parse side and big-order flag, and summary nets big buys against big sells", () => {
  const ticks = parseTicks('v_detail_data_sh600519=[3,"1/14:22:40/1488.99/0.01/10/1488990/B|2/14:22:43/1488.98/-0.01/900/134008200/S|3/14:22:45/1489.00/0.02/700/104230000/B|bad/row"]');
  assert.equal(ticks.length, 3);
  assert.equal(ticks[0].side, "buy");
  assert.equal(ticks[0].big, true, "1,488,990 >= 1,000,000");
  assert.equal(ticks[1].side, "sell");
  const s = summarizeTicks(ticks);
  assert.equal(s.bigBuyCount, 2);
  assert.equal(s.bigSellCount, 1);
  assert.equal(s.netBigAmount, 1488990 + 104230000 - 134008200);
  assert.equal(s.from, "14:22:40");
  assert.equal(s.to, "14:22:45");
});

test("breadth folds Eastmoney buckets into 11 THS-style bands and computes temperature", () => {
  const b = normalizeBreadth({ data: { qdate: 20261202, fenbu: [{ "-11": 2 }, { "-1": 957 }, { "-2": 395 }, { "0": 161 }, { "1": 1110 }, { "2": 947 }, { "9": 22 }, { "11": 82 }] } });
  assert.equal(b.date, "2026-12-02");
  assert.equal(b.limitUp, 82);
  assert.equal(b.limitDown, 2);
  assert.equal(b.up, 1110 + 947 + 22 + 82);
  assert.equal(b.down, 2 + 957 + 395);
  assert.equal(b.flat, 161);
  assert.equal(b.buckets.length, 11);
  assert.equal(b.buckets.find(x => x.id === "gt7").count, 22);
  assert.equal(b.temperature, Math.round((b.up / b.total) * 100));
  assert.equal(normalizeBreadth({ data: {} }), null);
  assert.equal(normalizeBreadth({ data: { fenbu: [] } }), null, "zero total is not a fake 0° market");
});

test("hot list keeps rank order, reason and tags, and drops malformed rows", () => {
  const items = normalizeHotList({ data: { stock_list: [
    { order: 2, code: "000158", name: "常山北明", rise_and_fall: 10.01, rate: "1153842.0", analyse_title: "华为昇腾+算力", tag: { concept_tag: ["算力租赁"], popularity_tag: "5天5板" } },
    { order: 1, code: "002242", name: "九阳股份", rise_and_fall: -1.53, rate: "1647028", tag: { popularity_tag: "持续上榜" } },
    { order: 3, code: "bad" }
  ] } });
  assert.deepEqual(items.map(i => i.code), ["002242", "000158"]);
  assert.equal(items[1].popularity, "5天5板");
  assert.equal(items[1].reason, "华为昇腾+算力");
  assert.deepEqual(items[1].concepts, ["算力租赁"]);
});

test("feeds cache within TTL, forceRefresh refetches, and stock tape merges the last two tick pages", async () => {
  let clock = 1_700_000_000_000;
  const calls = [];
  const feeds = createMarketPulseFeeds({
    now: () => clock,
    fetchJson: async url => {
      calls.push(url);
      if (url.includes("getTopicZDFenBu")) return { data: { qdate: 20261202, fenbu: [{ "1": 10 }, { "-1": 5 }] } };
      return { data: { stock_list: [{ order: 1, code: "600519", name: "贵州茅台", rise_and_fall: 0.5 }] } };
    },
    fetchText: async url => {
      calls.push(url);
      if (url.includes("qt.gtimg.cn")) return quoteLine();
      if (url.includes("action=timeline")) return 'v_detail_time_sh600519=[20261202,"09:25:00~09:33:24|09:33:27~09:36:54|09:36:57~09:40:30"]';
      if (url.includes("&p=1")) return '[1,"5/09:36:57/1488.90/0/1/148890/S"]';
      if (url.includes("&p=2")) return '[2,"6/09:40:30/1488.99/0.09/2/297798/B"]';
      return '[0,""]';
    }
  });
  const tape = await feeds.stockTape({ code: "600519" });
  assert.equal(tape.ticks.length, 2);
  assert.equal(tape.ticks[0].time, "09:40:30", "newest tick first");
  assert.ok(calls.some(u => u.includes("&p=1")) && calls.some(u => u.includes("&p=2")));
  const before = calls.length;
  await feeds.stockTape({ code: "600519" });
  assert.equal(calls.length, before, "2s cache");
  await feeds.stockTape({ code: "600519", forceRefresh: true });
  assert.ok(calls.length > before);
  const b1 = await feeds.marketBreadth();
  const b2 = await feeds.marketBreadth();
  assert.equal(b1, b2);
  clock += 11_000;
  await feeds.marketBreadth();
  assert.equal(calls.filter(u => u.includes("getTopicZDFenBu")).length, 2);
  const hot = await feeds.hotList({ period: "day" });
  assert.equal(hot.period, "day");
  assert.match(calls.at(-1), /type=day/);
  await assert.rejects(feeds.stockTape({ code: "abc" }), /六位/);
});

test("day big trades scan every tick page, summarize all big trades, and mark only the 60 largest on the chart", async () => {
  const pages = 5;
  const feeds = createMarketPulseFeeds({
    fetchJson: async () => ({}),
    fetchText: async url => {
      if (url.includes("action=timeline")) return `v_detail_time_sh600519=[20261202,"${Array.from({ length: pages }, (_, i) => `09:${30 + i}:00~09:${30 + i}:59`).join("|")}"]`;
      const page = Number(new URL(url).searchParams.get("p"));
      const rows = Array.from({ length: 20 }, (_, i) => {
        const n = page * 20 + i;
        const amount = 1_000_000 + n * 10_000;
        return `${n}/09:${String(30 + page).padStart(2, "0")}:${String(i).padStart(2, "0")}/1480/0/700/${amount}/${n % 3 === 0 ? "S" : "B"}`;
      });
      rows.push(`999/09:${30 + page}:59/1480/0/1/148000/B`);
      return `[${page},"${rows.join("|")}"]`;
    }
  });
  const value = await feeds.dayBigTrades({ code: "600519" });
  assert.equal(value.pages, pages);
  assert.equal(value.summary.count, 100, "small trades are excluded, all big trades counted");
  assert.equal(value.summary.bigBuyCount + value.summary.bigSellCount, 100);
  assert.equal(value.trades.length, 60);
  assert.ok(value.trades.every(t => t.amount >= value.markerThreshold));
  assert.ok(value.trades.every((t, i, a) => i === 0 || a[i - 1].time <= t.time), "markers stay in time order");
});

test("Beijing stocks fall back to Eastmoney ticks when Tencent has no tick pages, computing amount from price × lots", async () => {
  const urls = [];
  const quote = (() => {
    const f = Array(50).fill("");
    f[1] = "秋乐种业"; f[2] = "920087"; f[3] = "14.08"; f[4] = "13.86"; f[7] = "63464"; f[8] = "63494"; f[9] = "14.07"; f[10] = "679"; f[19] = "14.08"; f[20] = "12"; f[30] = "20261202150000"; f[32] = "1.59";
    return `v_bj920087="${f.join("~")}";`;
  })();
  const feeds = createMarketPulseFeeds({
    fetchJson: async url => {
      urls.push(url);
      return { data: { details: ["14:59:57,14.07,16,0,1", "15:00:00,14.08,1843,0,2", "bad,row", "15:00:01,0,5,0,2"] } };
    },
    fetchText: async url => {
      urls.push(url);
      if (url.includes("qt.gtimg.cn")) return quote;
      return "";
    }
  });
  const tape = await feeds.stockTape({ code: "920087" });
  assert.match(tape.source, /东方财富逐笔/);
  assert.equal(tape.ticks.length, 2);
  assert.equal(tape.ticks[0].time, "15:00:00");
  assert.equal(tape.ticks[0].side, "buy");
  assert.equal(tape.ticks[0].amount, Math.round(14.08 * 1843 * 100));
  assert.equal(tape.ticks[0].big, true);
  assert.equal(tape.ticks[1].side, "sell");
  assert.ok(urls.some(u => u.includes("secid=0.920087")), "Beijing codes use Eastmoney market 0");
  const big = await feeds.dayBigTrades({ code: "920087" });
  assert.equal(big.summary.bigBuyCount, 1);
  assert.equal(big.summary.bigSellCount, 0);
});

test("dayBigTrades stops fetching remaining batches immediately when aborted", async () => {
  const controller = new AbortController();
  let pageCalls = 0;
  const feeds = createMarketPulseFeeds({
    fetchJson: async () => null,
    fetchText: async url => {
      if (url.includes("action=timeline")) {
        return `v_detail_timeline_sh600519="${Array.from({ length: 24 }, (_, i) => `09:${String(30 + i).padStart(2, "0")}`).join("|")}";`;
      }
      pageCalls += 1;
      if (pageCalls === 8) controller.abort(new Error("switched stock"));
      return "";
    }
  });
  await assert.rejects(feeds.dayBigTrades({ code: "600519", signal: controller.signal }), /switched stock/);
  assert.equal(pageCalls, 8, "must stop after the first 8-page batch instead of scanning all 24 pages");
});

test("pre-open all-flat breadth reports pending open and call-auction tape drops cross-day stale ticks", async () => {
  const auctionClock = Date.parse("2026-12-09T01:20:00.000Z"); // 09:20+08:00 call auction
  const quote0920 = (() => {
    const f = Array(55).fill("0");
    f[1] = "贵州茅台"; f[2] = "600519"; f[3] = "1510.00"; f[4] = "1500.00"; f[5] = "0.00"; f[6] = "0";
    f[9] = "1510.00"; f[10] = "120"; f[19] = "1510.00"; f[20] = "85";
    f[30] = "20261209092003"; f[32] = "0.67";
    return `v_sh600519="${f.join("~")}";`;
  })();
  const feeds = createMarketPulseFeeds({
    now: () => auctionClock,
    fetchJson: async url => {
      if (url.includes("getTopicZDFenBu")) {
        return { data: { qdate: 20261208, fenbu: [{ "0": 5120 }] } };
      }
      // Eastmoney details still returning yesterday's 15:00 ticks at 09:20
      return { data: { details: ["14:59:55,1500.00,20,0,2", "15:00:00,1500.00,150,0,1"] } };
    },
    fetchText: async url => {
      if (url.includes("qt.gtimg.cn")) return quote0920;
      if (url.includes("action=timeline")) return 'v_detail_time_sh600519=[20261208,"09:25:00~09:33:24|14:57:00~15:00:00"]';
      if (url.includes("&p=")) return '[1,"5/14:59:57/1500.00/0/500/75000000/B"]';
      return "";
    }
  });
  const breadth = await feeds.marketBreadth();
  assert.equal(breadth.preOpenPending, true);
  assert.equal(breadth.temperature, null);
  assert.equal(breadth.mood, "待开盘");

  const tape = await feeds.stockTape({ code: "600519" });
  assert.equal(tape.tradingDate, "2026-12-09");
  assert.equal(tape.phase, "call_auction");
  assert.deepEqual(tape.ticks, [], "09:20 call auction must not display yesterday's 15:00 ticks");

  const big = await feeds.dayBigTrades({ code: "600519" });
  assert.equal(big.tradingDate, "2026-12-08", "dayBigTrades preserves true timeline date so MarketWorkspace gates markers against share.date");
  assert.notEqual(big.tradingDate, tape.tradingDate, "mismatched timeline tradingDate vs today's tape tradingDate prevents cross-day chart overlay");
});
