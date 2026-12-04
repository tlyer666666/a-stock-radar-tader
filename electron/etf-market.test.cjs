"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createEtfMarket, classifyEtf, premiumPercent } = require("./etf-market.cjs");

const row = (code, name, patch = {}) => ({ f12: code, f13: code.startsWith("1") ? 0 : 1, f14: name, f2: 1.2, f3: 0.5, f5: 1000, f6: 2e8, f8: 1.2, f10: 0.9, f17: 1.19, f18: 1.194, f20: 5e9, f441: 1.2, ...patch });
const BUCKETS = {
  MK0021: [row("510300", "沪深300ETF华泰柏瑞", { f3: 1.1 }), row("588170", "科创半导体ETF华夏", { f3: 3.2, f6: 4.5e9 }), row("159915", "创业板ETF易方达", { f3: -2.56 }), row("159388", "创业板人工智能ETF", { f3: 2.1, f6: 3e8 }), row("512880", "证券ETF国泰", { f3: 4.4, f6: 1.2e9 }), row("516000", "冷门主题ETF", { f3: 9.9, f6: 2e6 })],
  MK0022: [row("511880", "银华日利ETF", { f2: 100.992, f3: 0, f441: "-" })],
  MK0023: [row("513310", "中韩半导体ETF华泰柏瑞", { f2: 3.513, f3: -2.69, f441: 3.2108 })],
  MK0024: [row("518880", "黄金ETF华安", { f3: -0.4 })],
  MK0827: [row("518880", "黄金ETF华安", { f3: -0.4 }), row("159934", "黄金ETF易方达", { f3: -0.3 })],
  MK0828: [row("511260", "十年国债ETF国泰", { f2: "-", f3: "-", f441: "-" })]
};

function fakeFetch({ pageSize = 100, failBucket = "", bucketRows = BUCKETS } = {}) {
  const calls = [];
  const fetchJson = async url => {
    const parsed = new URL(url);
    const bucket = parsed.searchParams.get("fs").replace("b:", "");
    const page = Number(parsed.searchParams.get("pn"));
    calls.push(`${bucket}#${page}`);
    if (bucket === failBucket) throw new Error("HTTP 502");
    const all = bucketRows[bucket] || [];
    return { rc: 0, data: { total: all.length, diff: all.slice((page - 1) * pageSize, page * pageSize) } };
  };
  return { fetchJson, calls };
}

test("ETFs are grouped into broad, theme, cross-border, commodity, bond and money categories", async () => {
  const { fetchJson } = fakeFetch();
  const snapshot = await createEtfMarket({ fetchJson, now: () => Date.parse("2026-11-20T02:00:00Z") }).load();
  const byCode = Object.fromEntries(snapshot.items.map(item => [item.code, item.category]));
  assert.deepEqual(byCode, {
    "510300": "宽基", "588170": "行业主题", "159915": "宽基", "159388": "行业主题", "512880": "行业主题", "516000": "行业主题",
    "511880": "货币", "513310": "跨境", "518880": "商品", "159934": "商品", "511260": "债券"
  });
  assert.equal(snapshot.items.filter(item => item.code === "518880").length, 1, "an ETF listed in two commodity groups appears once");
  assert.equal(classifyEtf("MK0021", "中证A500ETF"), "宽基");
  assert.equal(classifyEtf("MK0021", "科创50ETF华夏"), "宽基");
});

test("premium is computed from price against the real-time NAV estimate, never from the provider's signed field", async () => {
  assert.equal(premiumPercent(3.513, 3.2108), 9.41);
  assert.equal(premiumPercent(1.2, null), null);
  assert.equal(premiumPercent(null, 1.2), null);
  const { fetchJson } = fakeFetch();
  const snapshot = await createEtfMarket({ fetchJson }).load();
  const kr = snapshot.items.find(item => item.code === "513310");
  assert.equal(kr.premiumPct, 9.41);
  assert.equal(kr.iopv, 3.2108);
  assert.equal(snapshot.items.find(item => item.code === "511880").premiumPct, null);
  assert.equal(snapshot.summary.highPremium, 1);
});

test("missing numbers stay empty and the summary ignores money funds and unpriced rows", async () => {
  const { fetchJson } = fakeFetch();
  const snapshot = await createEtfMarket({ fetchJson }).load();
  const bond = snapshot.items.find(item => item.code === "511260");
  assert.deepEqual([bond.latest, bond.changePct, bond.iopv], [null, null, null]);
  assert.equal(snapshot.summary.count, 11);
  assert.equal(snapshot.summary.rising, 5);
  assert.equal(snapshot.summary.falling, 4);
  assert.equal(snapshot.summary.flat, 0);
  assert.ok(snapshot.summary.totalAmount > 0);
});

test("the strongest themes need real turnover so a thin fund cannot top the list", async () => {
  const { fetchJson } = fakeFetch();
  const snapshot = await createEtfMarket({ fetchJson }).load();
  assert.deepEqual(snapshot.topThemes.map(item => item.code), ["512880", "588170", "159388"]);
});

test("every page of a large group is read, and a failed group is reported instead of hiding the rest", async () => {
  const many = { ...BUCKETS, MK0021: Array.from({ length: 250 }, (_, i) => row(String(560000 + i), `主题${i}ETF`)) };
  const first = fakeFetch({ bucketRows: many });
  const snapshot = await createEtfMarket({ fetchJson: first.fetchJson }).load();
  assert.equal(snapshot.items.filter(item => item.category === "行业主题").length, 250);
  assert.deepEqual(first.calls.filter(call => call.startsWith("MK0021")).sort(), ["MK0021#1", "MK0021#2", "MK0021#3"]);

  const failing = fakeFetch({ failBucket: "MK0023" });
  const partial = await createEtfMarket({ fetchJson: failing.fetchJson }).load();
  assert.ok(!partial.items.some(item => item.category === "跨境"));
  assert.match(partial.warnings.join(), /跨境/);
  assert.equal(partial.complete, false);
});

test("results are cached briefly and a manual refresh always reads again", async () => {
  let clock = Date.parse("2026-11-20T02:00:00Z");
  const { fetchJson, calls } = fakeFetch();
  const market = createEtfMarket({ fetchJson, now: () => clock });
  await market.load();
  const firstCount = calls.length;
  clock += 10_000;
  await market.load();
  assert.equal(calls.length, firstCount);
  await market.load({ forceRefresh: true });
  assert.equal(calls.length, firstCount * 2);
  clock += 60_000;
  await market.load();
  assert.equal(calls.length, firstCount * 3);
});

test("strategy and theme funds built on a broad index are not mistaken for broad-index ETFs", () => {
  for (const name of ["沪深300ETF华泰柏瑞", "中证A500ETF国泰", "A500ETF南方", "中证500ETF中银证券", "上证指数ETF富国", "科创综指ETF东财", "创业板50ETF华安", "中证1000ETF南方"]) assert.equal(classifyEtf("MK0021", name), "宽基", name);
  for (const name of ["A500红利低波ETF易方达", "300现金流ETF华宝", "创业板人工智能ETF", "科创半导体ETF华夏", "证券ETF国泰", "500增强ETF博时"]) assert.equal(classifyEtf("MK0021", name), "行业主题", name);
});

test("T+0 flag follows the exchange rule: cross-border, commodity, bond and money ETFs; A-share equity ETFs stay T+1", async () => {
  const { fetchJson } = fakeFetch();
  const snapshot = await createEtfMarket({ fetchJson }).load();
  const t0 = Object.fromEntries(snapshot.items.map(item => [item.code, item.t0]));
  assert.deepEqual(t0, {
    "510300": false, "588170": false, "159915": false, "159388": false, "512880": false, "516000": false,
    "511880": true, "513310": true, "518880": true, "159934": true, "511260": true
  });
  assert.equal(snapshot.summary.t0Count, 5);
  assert.equal(snapshot.items.find(item => item.code === "510300").amplitude, null, "missing amplitude stays null, not 0");
});

test("Hong Kong / overseas ETFs mis-filed under the A-share bucket are treated as cross-border (T+0); A+H mixes are not", () => {
  const { normalizeRow, isT0Category } = require("./etf-market.cjs");
  assert.equal(classifyEtf("MK0021", "XD港股低波红利ETF摩根"), "跨境");
  assert.equal(classifyEtf("MK0021", "恒生科技ETF某某"), "跨境");
  assert.equal(classifyEtf("MK0021", "纳指ETF某某"), "跨境");
  assert.equal(classifyEtf("MK0021", "沪港深500ETF某某"), "行业主题");
  assert.equal(classifyEtf("MK0021", "黄金股ETF永赢"), "行业主题", "gold-miner equity ETF is A-share, T+1");
  const kr = normalizeRow(row("513630", "XD港股低波红利ETF摩根", { f7: 1.86 }), "MK0021");
  assert.equal(kr.category, "跨境");
  assert.equal(kr.t0, true);
  assert.equal(kr.amplitude, 1.86);
  assert.equal(isT0Category("宽基"), false);
});

test("caller abort does not fail a concurrent ETF market waiter", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { fetchJson } = fakeFetch();
  const market = createEtfMarket({
    fetchJson: async (url, options, timeoutMs) => {
      await gate;
      return fetchJson(url, options, timeoutMs);
    }
  });
  const controller = new AbortController();
  const first = market.load({ signal: controller.signal });
  const second = market.load();
  controller.abort(new Error("caller cancelled"));
  await assert.rejects(first, /caller cancelled/);
  release();
  const result = await second;
  assert.ok(result.items.length > 0);
});

test("M-9: readGroup caps pagination at 50 pages and stops early when a page returns an empty diff", async () => {
  const pageCalls = { byBucket: new Map() };
  const market = createEtfMarket({
    fetchJson: async (url) => {
      const parsed = new URL(url);
      const bucket = parsed.searchParams.get("fs").replace(/^b:/, "");
      const page = Number(parsed.searchParams.get("pn"));
      pageCalls.byBucket.set(bucket, (pageCalls.byBucket.get(bucket) || 0) + 1);
      // First bucket claims huge total (100000 -> 1000 pages) and always returns 1 row -> must stop at page 50
      if (bucket === "MK0021") {
        return { data: { total: 100000, diff: [{ f12: String(510000 + page), f14: `ETF${page}`, f13: 1, f2: 1.0, f3: 0.5, f6: 1e7 }] } };
      }
      // Second bucket claims total 5000 (50 pages) but page 2 returns empty diff -> must break early after page 2
      if (bucket === "MK0022") {
        if (page === 1) return { data: { total: 5000, diff: [{ f12: "511001", f14: "国债ETF", f13: 1, f2: 100, f3: 0.1, f6: 1e7 }] } };
        return { data: { total: 5000, diff: [] } };
      }
      return { data: { total: 0, diff: [] } };
    }
  });
  const snapshot = await market.load({ forceRefresh: true });
  assert.equal(pageCalls.byBucket.get("MK0021"), 50, "pagination must be capped at MAX_PAGES=50");
  assert.equal(pageCalls.byBucket.get("MK0022"), 2, "pagination must break immediately on empty diff");
  assert.ok(snapshot.items.length >= 50);
});

test("falls back seamlessly to Sina ETF market when Eastmoney clist resets sockets, and respects cooldown", async () => {
  let clock = Date.parse("2026-12-02T04:00:00.000Z");
  let eastCalls = 0;
  let sinaCalls = 0;
  const sinaRows = [
    { symbol: "sh511360", code: "511360", name: "短融ETF海富通", trade: "114.231", changepercent: 0.004, settlement: "114.226", open: "114.230", high: "114.232", low: "114.228", volume: 239454358, amount: 27352889987, mktcap: 9428519.77, turnoverratio: 29.91 },
    { symbol: "sh513310", code: "513310", name: "中韩半导体ETF华泰柏瑞", trade: "3.852", changepercent: 2.995, settlement: "3.740", open: "3.760", high: "3.900", low: "3.750", volume: 50000000, amount: 1920000000, mktcap: 980000, turnoverratio: 19.6 },
    { symbol: "sz159937", code: "159937", name: "黄金9999", trade: "5.820", changepercent: 0.45, settlement: "5.794", open: "5.800", high: "5.840", low: "5.790", volume: 66000000, amount: 384245869, mktcap: 1500000, turnoverratio: 2.5 },
    { symbol: "sh511880", code: "511880", name: "银华日利", trade: "100.120", changepercent: 0.001, settlement: "100.119", open: "100.119", high: "100.122", low: "100.118", volume: 20000000, amount: 2002400000, mktcap: 8000000, turnoverratio: 2.5 },
    { symbol: "sh510300", code: "510300", name: "沪深300ETF", trade: "4.146", changepercent: -0.31, settlement: "4.159", open: "4.156", high: "4.168", low: "4.128", volume: 431957900, amount: 1791212626, mktcap: 35000000, turnoverratio: 0.51 },
    { symbol: "sz158055", code: "158055", name: "创算力", trade: "1.420", changepercent: 5.05, settlement: "1.352", open: "1.360", high: "1.430", low: "1.355", volume: 120000000, amount: 170000000, mktcap: 200000, turnoverratio: 8.5 }
  ];
  const market = createEtfMarket({
    now: () => clock,
    fetchJson: async (url) => {
      if (url.includes("eastmoney.com")) {
        eastCalls += 1;
        throw new Error("fetch failed");
      }
      if (url.includes("sina.com.cn")) {
        sinaCalls += 1;
        const page = Number(new URL(url).searchParams.get("page"));
        return page === 1 ? sinaRows : [];
      }
      throw new Error(`unexpected url: ${url}`);
    }
  });

  const first = await market.load();
  assert.equal(first.items.length, 6);
  assert.equal(first.complete, true);
  assert.match(first.source, /新浪财经/);
  assert.match(first.warnings[0], /自动切换新浪财经/);
  const byCode = Object.fromEntries(first.items.map(item => [item.code, item]));
  assert.equal(byCode["511360"].category, "债券");
  assert.equal(byCode["511360"].t0, true);
  assert.equal(byCode["511360"].scale, 94285197700);
  assert.equal(byCode["513310"].category, "跨境");
  assert.equal(byCode["159937"].category, "商品");
  assert.equal(byCode["511880"].category, "货币");
  assert.equal(byCode["510300"].category, "宽基");
  assert.equal(byCode["510300"].t0, false);
  assert.equal(byCode["158055"].category, "行业主题");
  assert.equal(first.topThemes[0].code, "158055");

  // After 30s cache expires (still within 5m Eastmoney cooldown), normal load goes straight to Sina
  const eastAfterFirst = eastCalls;
  clock += 40_000;
  await market.load();
  assert.equal(eastCalls, eastAfterFirst, "must skip Eastmoney during 5m outage cooldown");
  assert.equal(sinaCalls, 2);

  // forceRefresh retries Eastmoney first to detect recovery
  await market.load({ forceRefresh: true });
  assert.ok(eastCalls > eastAfterFirst, "forceRefresh must probe Eastmoney again");
});

test("Sina fallback is enriched with Tencent IOPV and volume ratio; money ETFs never get a premium", async () => {
  const sinaRows = [
    { symbol: "sh513100", code: "513100", name: "纳指ETF国泰", trade: "2.163", changepercent: 0.5, settlement: "2.152", open: "2.15", high: "2.17", low: "2.14", volume: 1e8, amount: 2.1e8, mktcap: 500000, turnoverratio: 3 },
    { symbol: "sh511880", code: "511880", name: "银华日利", trade: "101.023", changepercent: 0, settlement: "101.02", open: "101.02", high: "101.03", low: "101.01", volume: 2e7, amount: 2e9, mktcap: 8e6, turnoverratio: 2 },
    { symbol: "sz159915", code: "159915", name: "创业板ETF易方达", trade: "2.500", changepercent: 0.6, settlement: "2.485", open: "2.49", high: "2.51", low: "2.48", volume: 3e8, amount: 7.5e8, mktcap: 9e6, turnoverratio: 4 }
  ];
  const line = (sym, iopv, vr) => { const f = Array(88).fill(""); f[2] = sym.slice(2); f[49] = vr; f[78] = iopv; return `v_${sym}="${f.join("~")}";`; };
  const tencentUrls = [];
  const market = createEtfMarket({
    fetchJson: async url => {
      if (url.includes("eastmoney.com")) throw new Error("fetch failed");
      return Number(new URL(url).searchParams.get("page")) === 1 ? sinaRows : [];
    },
    fetchText: async url => {
      tencentUrls.push(url);
      return [line("sh513100", "1.8384", "1.13"), line("sh511880", "", "0.62"), line("sz159915", "2.5020", "0.89")].join("\n");
    }
  });
  const value = await market.load();
  const by = Object.fromEntries(value.items.map(item => [item.code, item]));
  assert.equal(tencentUrls.length, 1, "three ETFs fit in one Tencent batch");
  assert.match(tencentUrls[0], /sh513100.*sh511880.*sz159915|sh513100|sz159915/);
  assert.equal(by["513100"].iopv, 1.8384);
  assert.equal(by["513100"].premiumPct, 17.66);
  assert.equal(by["513100"].volumeRatio, 1.13);
  assert.equal(by["511880"].iopv, null);
  assert.equal(by["511880"].premiumPct, null);
  assert.equal(by["511880"].volumeRatio, 0.62);
  assert.equal(by["159915"].premiumPct, -0.08);
  assert.match(value.source, /腾讯实时净值/);
  assert.match(value.warnings[0], /2\/3 只/);
  assert.equal(value.summary.highPremium, 1);
});

test("Sina fallback does not double-count duplicate Tencent lines", async () => {
  const sinaRows = [
    { symbol: "sh513100", code: "513100", name: "纳指ETF国泰", trade: "2.163", changepercent: 0.5, settlement: "2.152", open: "2.15", high: "2.17", low: "2.14", volume: 1e8, amount: 2.1e8, mktcap: 500000, turnoverratio: 3 }
  ];
  const f = Array(88).fill(""); f[2] = "513100"; f[49] = "1.1"; f[78] = "1.8384";
  const dupLine = `v_sh513100="${f.join("~")}";`;
  const market = createEtfMarket({
    fetchJson: async url => (url.includes("eastmoney.com") ? Promise.reject(new Error("fetch failed")) : Number(new URL(url).searchParams.get("page")) === 1 ? sinaRows : []),
    fetchText: async () => `${dupLine}\n${dupLine}`
  });
  const value = await market.load();
  assert.match(value.warnings[0], /1\/1 只/);
});

test("Eastmoney primary path suppresses money-ETF NAV premium and treats 0-price suspended ETFs as null", async () => {
  const moneyRows = [
    { f12: "159001", f13: 0, f14: "保证金ETF", f2: 100.002, f3: 0.01, f5: 50000, f6: 500000000, f7: 0.02, f8: 1.2, f10: 1.0, f17: 100.001, f18: 100.001, f20: 8000000000, f441: 1.0 }
  ];
  const aShareRows = [
    { f12: "510300", f13: 1, f14: "沪深300ETF", f2: 0, f3: 0, f5: 0, f6: 0, f7: 0, f8: 0, f10: 0, f17: 0, f18: 4.02, f20: 10000000000, f441: 4.02 }
  ];
  const market = createEtfMarket({
    fetchJson: async url => ({
      data: { diff: url.includes("MK0022") ? moneyRows : url.includes("MK0021") ? aShareRows : [] }
    })
  });
  const res = await market.load();
  const by = Object.fromEntries(res.items.map(item => [item.code, item]));
  assert.equal(by["159001"].category, "货币");
  assert.equal(by["159001"].premiumPct, null, "SZSE money ETF ~100 price vs 1.0000 unit NAV must never produce +9900% premium");
  assert.equal(res.summary.highPremium, 0);
  assert.equal(by["510300"].latest, null, "0-price suspended/pre-open ETF must stay null");
  assert.equal(by["510300"].changePct, null);
});
