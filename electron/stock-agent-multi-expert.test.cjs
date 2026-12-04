"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { runAgentTurn } = require("./stock-agent.cjs");
const { createStockAgentTools } = require("./stock-agent-tools.cjs");

function sampleBars(count = 120) {
  const out = [];
  let close = 30;
  for (let i = 0; i < count; i += 1) {
    close = Number((close * (1 + (i % 5 === 0 ? 0.01 : 0.002))).toFixed(2));
    out.push({
      date: `2026-${String(Math.floor(i / 28) + 7).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`,
      open: Number((close * 0.99).toFixed(2)),
      high: Number((close * 1.02).toFixed(2)),
      low: Number((close * 0.98).toFixed(2)),
      close,
      volume: 100000 + i * 500,
      amount: close * (100000 + i * 500) * 100,
      turnover: 2.5
    });
  }
  return out;
}

function makeRichTools() {
  const bars = sampleBars();
  return createStockAgentTools({
    quote: async () => ({ quote: { code: "000657", name: "中钨高新", latest: 39.26, changePct: 0.1, amount: 11.9e8 } }),
    dailyRows: async () => bars,
    kline: async () => bars,
    timeShare: async () => ({ points: [{ time: "10:00", price: 39.3, avgPrice: 39.1, volume: 5000 }] }),
    profile: async () => ({ code: "000657", name: "中钨高新", asOfDate: "2026-12-03", latest: 39.26, changePct: 0.1, ma: { ma5: 38.9, ma20: 37.1, ma60: 45.9 }, alignment: "反弹修复" }),
    fundamentals: async () => ({ name: "中钨高新", reports: [{ period: "2026-09-30", label: "2026三季报", eps: 1.31, revenueYi: 236.99, revenueYoyPct: 85.6, netProfitYi: 29.79, netProfitYoyPct: 227.9, roePct: 26.4, grossMarginPct: 31.0, opCashPerShare: -0.25 }] }),
    f10Research: async () => ({
      code: "000657",
      company: { name: "中钨高新", fullName: "中钨高新材料股份有限公司", industry: "有色金属-稀有金属-钨" },
      themes: [{ keyword: "主营业务", content: "全球领先的钨精矿与硬质合金一体化龙头。" }],
      business: { byProduct: [{ period: "2025-06-30", name: "精矿及粉末产品", revenueYi: 27.27, ratioPct: 34.7, grossMarginPct: 25.1 }] },
      finance: { series: [{ period: "2026-09-30", label: "2026三季报", revenueYi: 236.99, netProfitYi: 29.79, deductedProfitYi: 29.66, debtRatioPct: 52.3 }], flags: ["连续经营现金流为负"] },
      forecast: { ratings: [{ period: "6月内", consensus: "买入", orgCount: 13, buy: 10, add: 3 }], years: [{ year: 2026, mark: "E", revenueYi: 335.44, netProfitYi: 43.28, eps: 1.9, roePct: 34.5, orgCount: 12 }] },
      industryCompare: { valuationBenchmark: { medianPeTtm: 24.8, medianPbMrq: 3.76 }, peers: [{ code: "000657", name: "中钨高新", isSelf: true, peTtm: 26.6, pbMrq: 7.3 }] },
      shareholders: { controller: "中国五矿集团有限公司", chipDispersionSummary: "股东户数激增+150%，筹码显著向散户发散", holderCountTrend: [{ date: "2026-09-30", count: 287502, changePct: 10.7 }], topHolders: [{ name: "全国社保基金五零二组合", ratioPct: 0.47 }], institutionTags: ["社保基金"], unlockSchedule: [], nearTermUnlockRisk: false },
      margin: { date: "2026-12-02", balanceYi: 25.68, balanceRatioPct: 4.5, netBuy1dYi: 1.56, netBuy3dYi: 3.44, netBuy5dYi: 2.98 }
    }),
    bigTrades: async () => ({ items: [{ side: "买盘", amount: 500e4 }, { side: "卖盘", amount: 200e4 }] }),
    tape: async () => ({ buyRatio: 58.2, outerVol: 12000, innerVol: 8000 }),
    announcements: async () => [{ date: "2026-12-01", title: "关于控股股东筹划股份无偿划转的提示性公告" }],
    news: async () => ({ items: [{ title: "钨精矿价格维持高位", date: "2026-12-02" }] }),
    industry: async () => "小金属",
    sectorDetail: async () => ({ name: "小金属", constituents: [{ code: "000657", name: "中钨高新", latest: 39.26, changePct: 0.1, amount: 11.9e8 }, { code: "002378", name: "章源钨业", latest: 12.5, changePct: 2.4, amount: 8.5e8 }] }),
    sectorBoard: async () => ({ industries: [{ name: "小金属", returns: { r1: 0.45 }, poolLimitUps: 1 }] }),
    indexCharts: async () => [{ code: "000300", name: "沪深300", rows: bars }],
    fuyao: async () => ({ available: false }),
    strategies: async () => ({ hits: [] }),
    score: () => ({ score: 62, rating: "关注", dims: [] })
  });
}

test("multiPass deep comprehensive analysis runs 4 parallel experts, streams CIO single-verdict synthesis, stores raw dossiers in expertReports, and runs independent risk review", async () => {
  const tools = makeRichTools();
  const chatCalls = [];
  const streamed = [];

  const result = await runAgentTurn({
    ai: {
      model: () => "multi-expert-model",
      chat: async req => {
        chatCalls.push({ json: req.json, system: req.system, user: req.user, maxTokens: req.maxTokens });
        if (req.json === false && /基本面与估值定价专家/.test(req.system)) {
          assert.match(req.user, /f10_deep_profile/, "fundamental expert receives F10 deep profile");
          return "#### 1. 估值与基本面唯一硬定性\n低估且高质量：2026E 一致净利 43.28 亿，前瞻 PE 20.7x。";
        }
        if (req.json === false && /产业趋势与同业生态位专家/.test(req.system)) {
          return "#### 1. 同业对标\n中钨高新对比章源钨业与行业中值 PE 24.8x。";
        }
        if (req.json === false && /量价多周期与筹码资金专家/.test(req.system)) {
          assert.match(req.user, /shareholder_and_margin/, "technical/chip expert receives shareholders & margin data");
          return "#### 1. 双层筹码穿透\n股东户数暴增至 287,502 户，但近3日融资净买 +3.44 亿。";
        }
        if (req.json === false && /逆向排雷官与主矛盾裁判官/.test(req.system)) {
          // Simulate a non-retryable expert failure to verify graceful degradation!
          throw new Error("模拟单席模型拒绝");
        }
        if (req.json === false && /首席投资官（CIO）/.test(req.system)) {
          assert.match(req.user, /2026E 一致净利 43\.28 亿/);
          assert.match(req.user, /股东户数暴增至 287,502 户/);
          const text = "### 00 首席投资官唯一硬裁决\n- **最终硬指令**：**【现在不买 · 只等特定低吸位】** ｜ **判断确定性：72%**\n\nCIO 高确定性终极裁决完成。";
          req.onToken?.(text, text);
          return text;
        }
        if (req.json === true && /结构化交易决策提取器/.test(req.system)) {
          return {
            stance: "偏多",
            confidence: "中",
            focus: { code: "000657", name: "中钨高新" },
            followUps: ["看股东户数拐点？", "看年报现金流？", "看 37.11 支撑？"],
            plan: { action: "buy", horizon: "5d", entryLow: 38.2, entryHigh: 38.9, stopLoss: 37.11, targetPrice: 43.16, invalidation: "放量跌破37.11", watch: ["成交额>30亿"], reason: "前瞻估值低+融资回流" },
            riskReview: { verdict: "pass", reasons: [] }
          };
        }
        if (req.json === true && /独立风控复核员/.test(req.system)) {
          return { verdict: "downgrade", reasons: ["股东户数大幅发散且经营现金流为负，不宜激进"] };
        }
        throw new Error(`unexpected chat call: ${req.system.slice(0, 60)}`);
      }
    },
    tools,
    question: "请全面分析一下中钨高新",
    focus: { code: "000657", name: "中钨高新" },
    prefetch: true,
    independentRiskReview: true,
    multiPass: true,
    analysisMode: "deep",
    clock: { text: "2026-12-03 11:00 星期四", session: "盘中（上午）" },
    onStream: evt => streamed.push(evt)
  });

  // 4 parallel experts + 1 CIO synthesis + 1 metadata extractor + 1 independent risk review = 7 calls
  assert.equal(chatCalls.length, 7);
  assert.ok(streamed.length >= 1, "CIO streams pure Markdown live");
  assert.match(result.answer, /CIO 高确定性终极裁决完成/);
  assert.doesNotMatch(result.answer, /附：四大专家独立深度会诊全文/, "raw expert essays must stay in collapsible expertReports rather than bloating main verdict");
  assert.equal(result.expertReports.length, 4);
  assert.equal(result.expertReports.filter(item => item.ok).length, 3);
  assert.match(result.expertReports[0].content, /2026E 一致净利 43\.28 亿/);
  assert.match(result.expertReports[2].content, /股东户数暴增至 287,502 户/);
  assert.equal(result.expertReports[3].ok, false);
  assert.match(result.expertReports[3].error, /模拟单席模型拒绝/);
  assert.equal(result.stance, "偏多");
  assert.equal(result.rawPlan.action, "buy");
  assert.equal(result.riskReview.verdict, "downgrade");
  assert.equal(result.riskReview.independent, true);

  const prefetchedTools = result.steps[0].calls.map(c => c.tool);
  assert.ok(prefetchedTools.includes("f10_deep_profile"));
  assert.ok(prefetchedTools.includes("shareholder_and_margin"));
  assert.ok(prefetchedTools.includes("peer_compare"));
});

test("multiPass expert automatically retries once on transient OpenSSL TLS / network error", async () => {
  const tools = makeRichTools();
  let fundamentalAttempts = 0;

  const result = await runAgentTurn({
    ai: {
      model: () => "retry-model",
      chat: async req => {
        if (req.json === false && /基本面与估值定价专家/.test(req.system)) {
          fundamentalAttempts += 1;
          if (fundamentalAttempts === 1) {
            throw new Error("error:1e000065:Cipher functions:OPENSSL_internal:BAD_DECRYPT");
          }
          return "#### 1. 重试成功\n基本面数据穿透完成。";
        }
        if (req.json === false && /产业趋势与同业生态位专家/.test(req.system)) return "#### 1. 同业\n行业中军。";
        if (req.json === false && /量价多周期与筹码资金专家/.test(req.system)) return "#### 1. 筹码\n缩量回踩。";
        if (req.json === false && /逆向排雷官与主矛盾裁判官/.test(req.system)) return "#### 1. 主矛盾\n等待低吸。";
        if (req.json === false && /首席投资官（CIO）/.test(req.system)) return "### 00 首席投资官唯一硬裁决\n**【现在不买 · 只等特定低吸位】**";
        if (req.json === true && /结构化交易决策提取器/.test(req.system)) {
          return { stance: "中性", confidence: "高", focus: { code: "000657", name: "中钨高新" }, followUps: ["何时低吸？"], plan: { action: "watch", horizon: "5d", entryLow: 37.5, entryHigh: 38.2, stopLoss: 36.8, targetPrice: 43.0, invalidation: "跌破36.8", watch: ["缩量回踩"], reason: "等低吸位" } };
        }
        throw new Error(`unexpected chat call: ${req.system.slice(0, 60)}`);
      }
    },
    tools,
    question: "请启动专家圆桌会诊分析中钨高新",
    focus: { code: "000657", name: "中钨高新" },
    prefetch: true,
    independentRiskReview: false,
    multiPass: true,
    analysisMode: "roundtable",
    clock: { text: "2026-12-03 11:00 星期四", session: "盘中（上午）" }
  });

  assert.equal(fundamentalAttempts, 2, "transient OpenSSL TLS error must be retried once automatically");
  assert.equal(result.expertReports.length, 4);
  assert.equal(result.expertReports.every(item => item.ok), true, "all 4 expert seats succeed after 1x transient retry");
  assert.match(result.expertReports[0].content, /重试成功/);
});
