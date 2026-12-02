"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createMarketAnomalies,
  formatAmountCn,
  formatTime,
  parseAnomalyRow
} = require("./market-anomalies.cjs");

test("formatTime zero-pads morning timestamps and handles invalid values safely", () => {
  assert.equal(formatTime(94015), "09:40:15");
  assert.equal(formatTime(112954), "11:29:54");
  assert.equal(formatTime(92500), "09:25:00");
  assert.equal(formatTime(-1), "--:--:--");
  assert.equal(formatTime(NaN), "--:--:--");
});

test("parseAnomalyRow accurately decodes rocket surge, big buy/sell, dive, and limit seal events", () => {
  const bigBuy = parseAnomalyRow({
    tm: 112952, c: "603881", m: 1, n: "数据港", t: 8193,
    i: "2551025,20.86000,0.091245,53214381.50"
  }, 0);
  assert.equal(bigBuy.secid, "1.603881");
  assert.equal(bigBuy.time, "11:29:52");
  assert.equal(bigBuy.typeLabel, "大笔买入");
  assert.equal(bigBuy.category, "big-buy");
  assert.equal(bigBuy.tone, "up");
  assert.equal(bigBuy.price, 20.86);
  assert.equal(bigBuy.changePct, 9.12);
  assert.equal(bigBuy.hands, 25510);
  assert.equal(bigBuy.amount, 53214381.5);
  assert.match(bigBuy.detail, /5,321万/);

  const rocket = parseAnomalyRow({
    tm: 94015, c: "000151", m: 0, n: "中成股份", t: 8201,
    i: "0.029412,9.10000,0.029412"
  }, 1);
  assert.equal(rocket.secid, "0.000151");
  assert.equal(rocket.time, "09:40:15");
  assert.equal(rocket.typeLabel, "火箭发射");
  assert.equal(rocket.category, "surge");
  assert.equal(rocket.price, 9.1);
  assert.equal(rocket.changePct, 2.94);

  const seal = parseAnomalyRow({
    tm: 112952, c: "603881", m: 1, n: "数据港", t: 4,
    i: "20.860000,21623975,20.86000,0.100211"
  }, 2);
  assert.equal(seal.typeLabel, "封涨停板");
  assert.equal(seal.category, "limit");
  assert.equal(seal.price, 20.86);
  assert.equal(seal.changePct, 10.02);
  assert.match(seal.detail, /封单 4\.51亿/);

  const dive = parseAnomalyRow({
    tm: 105637, c: "300469", m: 0, n: "信息发展", t: 8204,
    i: "-0.125332,26.38000,-0.125332"
  }, 3);
  assert.equal(dive.typeLabel, "高台跳水");
  assert.equal(dive.category, "dive");
  assert.equal(dive.tone, "down");
  assert.equal(dive.changePct, -12.53);

  const high60 = parseAnomalyRow({
    tm: 112913, c: "688629", m: 1, n: "华丰科技", t: 8213,
    i: "145.180000,145.18000,0.107399"
  }, 4);
  assert.equal(high60.typeLabel, "60日新高");
  assert.equal(high60.category, "breakout");
  assert.equal(high60.tone, "up");
  assert.equal(high60.price, 145.18);
  assert.equal(high60.changePct, 10.74);

  assert.equal(parseAnomalyRow({ tm: 100000, c: "BAD", m: 0, n: "坏代码", t: 8201, i: "" }), null);
  assert.equal(parseAnomalyRow({ tm: 100000, c: "600519", m: 1, n: "未知类型", t: 99999, i: "" }), null);
});

test("createMarketAnomalies caches within 3s, counts categories, and detects repeated hot sweep stocks", async () => {
  let clock = 1_700_000_000_000;
  let calls = 0;
  const service = createMarketAnomalies({
    now: () => clock,
    fetchJson: async (url) => {
      calls += 1;
      assert.match(url, /push2ex\.eastmoney\.com\/getAllStockChanges/);
      return {
        rc: 0,
        data: {
          tc: 688,
          allstock: [
            { tm: 112954, c: "603881", m: 1, n: "数据港", t: 4, i: "20.860000,21623975,20.86000,0.100211" },
            { tm: 112952, c: "603881", m: 1, n: "数据港", t: 8193, i: "2551025,20.86000,0.091245,53214381.50" },
            { tm: 112951, c: "000151", m: 0, n: "中成股份", t: 8201, i: "0.029412,9.10000,0.029412" },
            { tm: 112950, c: "301042", m: 0, n: "安联锐视", t: 8194, i: "143400,23.10000,0.047101,3312540.00" }
          ]
        }
      };
    }
  });

  const first = await service.load({ category: "all", limit: 40 });
  assert.equal(calls, 1);
  assert.equal(first.items.length, 4);
  assert.equal(first.counts.marketTotal, 688);
  assert.equal(first.counts.surge, 1);
  assert.equal(first.counts.bigBuy, 1);
  assert.equal(first.counts.bigSell, 1);
  assert.equal(first.counts.limit, 1);
  assert.equal(first.power.bullCount, 3);
  assert.equal(first.power.bearCount, 1);
  assert.equal(first.power.bigBuyAmount, 53214382);
  assert.equal(first.power.bigSellAmount, 3312540);
  assert.equal(first.power.netBigAmount, 53214382 - 3312540);
  assert.equal(first.hotStocks.length, 1);
  assert.equal(first.hotStocks[0].code, "603881");
  assert.equal(first.hotStocks[0].count, 2);

  // Within 3s cache window: no refetch
  clock += 1_500;
  const cached = await service.load({ category: "all", limit: 40 });
  assert.equal(calls, 1);
  assert.equal(cached, first);

  // Force refresh bypasses cache
  await service.load({ category: "all", limit: 40, forceRefresh: true });
  assert.equal(calls, 2);

  assert.equal(formatAmountCn(1.52e8), "1.52亿");
  assert.equal(formatAmountCn(3.2e5), "32.0万");
});
