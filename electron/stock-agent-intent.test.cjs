"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createStockAgentService,
  runAgentTurn,
  classifyQuestionIntent,
  shouldUseMultiExpert
} = require("./stock-agent.cjs");
const { createStockAgentTools } = require("./stock-agent-tools.cjs");
const skillLib = require("./stock-agent-skills.cjs");

function sampleBars(count = 120) {
  const out = [];
  let close = 20;
  for (let i = 0; i < count; i += 1) {
    close = Number((close * (1 + (i % 4 === 0 ? 0.012 : 0.002))).toFixed(2));
    out.push({
      date: `2026-${String(Math.floor(i / 28) + 7).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`,
      open: Number((close * 0.99).toFixed(2)),
      high: Number((close * 1.025).toFixed(2)),
      low: Number((close * 0.975).toFixed(2)),
      close,
      volume: 120000 + i * 500,
      amount: close * (120000 + i * 500) * 100,
      turnover: 3.2
    });
  }
  return out;
}

function makeTools() {
  const bars = sampleBars();
  return createStockAgentTools({
    quote: async () => ({ quote: { code: "000657", name: "中钨高新", latest: 39.26, changePct: 2.35, amount: 18.6e8 } }),
    dailyRows: async () => bars,
    kline: async () => bars,
    timeShare: async () => ({ points: [{ time: "10:00", price: 39.3, avgPrice: 39.0, volume: 5200 }] }),
    profile: async () => ({ code: "000657", name: "中钨高新", asOfDate: "2026-12-04", latest: 39.26, changePct: 2.35, ma: { ma5: 38.4, ma20: 37.1, ma60: 35.8 }, alignment: "多头排列" }),
    fundamentals: async () => ({ name: "中钨高新", reports: [{ period: "2026-09-30", label: "2026三季报", eps: 1.31, revenueYi: 236.99, revenueYoyPct: 85.6, netProfitYi: 29.79, netProfitYoyPct: 227.9, roePct: 26.4, grossMarginPct: 31.0, opCashPerShare: 0.85 }] }),
    f10Research: async () => ({
      code: "000657",
      company: { name: "中钨高新", fullName: "中钨高新材料股份有限公司", industry: "有色金属-小金属" },
      business: { byProduct: [{ period: "2026-06-30", name: "精矿及粉末", revenueYi: 27.27, ratioPct: 34.7, grossMarginPct: 25.1 }] },
      finance: { series: [{ period: "2026-09-30", label: "2026三季报", revenueYi: 236.99, netProfitYi: 29.79, deductedProfitYi: 29.66, debtRatioPct: 52.3 }], flags: [] },
      forecast: { ratings: [{ period: "6月内", consensus: "买入", orgCount: 12 }], years: [{ year: 2026, mark: "E", revenueYi: 335.44, netProfitYi: 43.28, eps: 1.9, roePct: 34.5, orgCount: 12 }] },
      industryCompare: { valuationBenchmark: { medianPeTtm: 24.8, medianPbMrq: 3.76 }, peers: [{ code: "000657", name: "中钨高新", isSelf: true, peTtm: 26.6, pbMrq: 7.3 }] },
      shareholders: { controller: "五矿集团", holderCountTrend: [{ date: "2026-09-30", count: 185000, changePct: -5.2 }], topHolders: [], institutionTags: [], unlockSchedule: [], nearTermUnlockRisk: false },
      margin: { date: "2026-12-03", balanceYi: 25.68, balanceRatioPct: 4.5, netBuy1dYi: 1.56, netBuy3dYi: 3.44, netBuy5dYi: 2.98 }
    }),
    announcements: async () => [{ date: "2026-12-03", title: "关于产能扩张进展公告" }],
    news: async () => ({ items: [{ title: "钨精矿报价续创年内新高", date: "2026-12-04" }] }),
    marketNews: async () => ({ items: [{ title: "工信部支持稀有金属产业链升级", importanceScore: 82, direction: "positive", publishedAt: "2026-12-04T01:00:00.000Z" }] }),
    industry: async () => "小金属",
    sectorDetail: async () => ({ name: "小金属", constituents: [{ code: "000657", name: "中钨高新", latest: 39.26, changePct: 2.35, amount: 18.6e8 }] }),
    sectorBoard: async () => ({ industries: [{ name: "小金属", returns: { r1: 2.8 }, poolLimitUps: 3 }] }),
    indexCharts: async () => [{ code: "000300", name: "沪深300", rows: bars }],
    fuyao: async () => ({ available: false }),
    strategies: async () => ({ hits: [] }),
    score: () => ({ score: 74, rating: "重点关注", dims: [] }),
    reviewSkill: async () => ({ ok: true, summary: "模拟短线数据", data: { items: [] } }),
    holdings: () => [{ code: "000657", name: "中钨高新", costPrice: 41.2, note: "底仓" }],
    tContext: () => ({ code: "000657", style: "balanced", costPrice: 41.2, sellableRatio: 0.6 }),
    plansAndNotes: () => ({ plans: [], notes: [] })
  });
}

test("classifyQuestionIntent routes every stock, market, and follow-up question to its dedicated intent", () => {
  const stockFocus = { code: "000657", name: "中钨高新" };
  const marketFocus = { kind: "market", code: "", name: "大盘" };

  assert.equal(classifyQuestionIntent({ question: "短线怎么样", focus: stockFocus }).id, "short_term");
  assert.equal(classifyQuestionIntent({ question: "中钨高新明天怎么走，能不能接力打板", focus: stockFocus }).id, "short_term");
  assert.equal(classifyQuestionIntent({ question: "我持有中钨高新的底仓，想今天做T", focus: stockFocus }).id, "intraday_t");
  assert.equal(classifyQuestionIntent({ question: "我持有中钨高新，成本价 41 元，套牢了怎么办", focus: stockFocus }).id, "holding");
  assert.equal(classifyQuestionIntent({ question: "看看技术面：均线排列、MACD、筹码压力位在哪", focus: stockFocus }).id, "technical");
  assert.equal(classifyQuestionIntent({ question: "基本面财报有没有雷，PE 估值贵不贵", focus: stockFocus }).id, "fundamental");
  assert.equal(classifyQuestionIntent({ question: "最近有哪些公告和资讯？今天为什么大跌？", focus: stockFocus }).id, "news_catalyst");
  assert.equal(classifyQuestionIntent({ question: "同行业横向对标，它在板块里排第几，和龙头比谁更强", focus: stockFocus }).id, "peer_sector");
  assert.equal(classifyQuestionIntent({ question: "全面分析一下中钨高新", focus: stockFocus }).id, "comprehensive");
  assert.equal(classifyQuestionIntent({ question: "请启动专家圆桌会诊", focus: stockFocus }).id, "comprehensive");
  assert.equal(classifyQuestionIntent({ question: "中钨高新怎么样", focus: stockFocus }).id, "general_eval");

  // Pinpoint follow-up in an existing conversation stays focused_qa instead of triggering a giant report
  assert.equal(classifyQuestionIntent({ question: "那止损位放多少？", focus: stockFocus, isFollowUp: true }).id, "focused_qa");
  assert.equal(classifyQuestionIntent({ question: "为什么你偏空？", focus: stockFocus, isFollowUp: true }).id, "focused_qa");
  // Explicit dimension switch inside an existing conversation routes to the new dimension!
  assert.equal(classifyQuestionIntent({ question: "那它短线怎么样？", focus: stockFocus, isFollowUp: true }).id, "short_term");
  assert.equal(classifyQuestionIntent({ question: "再全面分析一下", focus: stockFocus, isFollowUp: true }).id, "comprehensive");

  // Market sub-intents
  assert.equal(classifyQuestionIntent({ question: "短线情绪现在处在冰点还是退潮？连板封板率如何？", focus: marketFocus }).id, "market_sentiment");
  assert.equal(classifyQuestionIntent({ question: "今天主线题材是什么？最强板块和资金流向在哪？", focus: marketFocus }).id, "market_mainline");
  assert.equal(classifyQuestionIntent({ question: "隔夜美股和A50、离岸人民币对今天A股开盘影响大吗", focus: marketFocus }).id, "market_global");
  assert.equal(classifyQuestionIntent({ question: "最近大小盘风格切换怎么看，挑一只主题ETF", focus: marketFocus }).id, "market_style");
  assert.equal(classifyQuestionIntent({ question: "请启动大盘专家圆桌会诊", focus: marketFocus }).id, "market_comprehensive");
});

test("asking 短线怎么样 even in roundtable mode with leftover expert_roundtable skill stays surgical (no 4-expert F10 boilerplate)", async () => {
  const tools = makeTools();
  const focus = { code: "000657", name: "中钨高新" };
  const leftoverSkills = skillLib.resolveSkills(["expert_roundtable"]);
  const shortIntent = classifyQuestionIntent({ question: "中钨高新短线怎么样", focus, skills: leftoverSkills });

  assert.equal(shortIntent.id, "short_term");
  assert.equal(shortIntent.forceSinglePass, true);
  assert.equal(shouldUseMultiExpert({
    multiPass: true,
    mode: "roundtable",
    question: "中钨高新短线怎么样",
    focus,
    skills: leftoverSkills,
    intent: shortIntent
  }), false, "short_term must NEVER be hijacked by the 4-expert F10 roundtable");

  let capturedSystem = "";
  let chatCalls = 0;
  const result = await runAgentTurn({
    ai: {
      model: () => "test-model",
      chat: async req => {
        chatCalls += 1;
        capturedSystem = req.system;
        return {
          thought: "输出短线实战研判",
          final: {
            answer: "**【只等分歧低吸 · 严禁追高】**\n\n### 短线情绪与资金辨识度\n短线结构清晰。",
            stance: "偏多",
            confidence: "中",
            focus,
            followUps: ["明日竞价怎么看？"]
          }
        };
      }
    },
    tools,
    question: "中钨高新短线怎么样",
    focus,
    prefetch: true,
    multiPass: true,
    analysisMode: "roundtable",
    skills: leftoverSkills,
    clock: { text: "2026-12-04 10:30 星期五", session: "盘中（上午）" }
  });

  assert.equal(chatCalls, 1, "short_term runs single-pass, not 6-call 4-expert roundtable");
  assert.equal(result.intent, "short_term");
  assert.equal(result.intentLabel, "短线分析");
  assert.match(capturedSystem, /问什么答什么/);
  assert.match(capturedSystem, /绝不套固定模板/);
  assert.match(capturedSystem, /聚焦短线资金博弈/);
  assert.doesNotMatch(capturedSystem, /六维硬数据评分卡/);
  assert.doesNotMatch(capturedSystem, /### 00|### 02 核心硬数据实证总表|判断确定性：XX%|一句话投资本质/);
  assert.doesNotMatch(capturedSystem, /按以下 4 点直接输出|短线实战研判模式/);

  const prefetched = result.steps[0].calls.map(c => c.tool);
  assert.ok(prefetched.includes("intraday"), "short_term must prefetch intraday");
  assert.ok(prefetched.includes("limit_status"), "short_term must prefetch limit_status");
  assert.ok(prefetched.includes("market"), "short_term must prefetch market sentiment");
  assert.ok(prefetched.includes("chip_and_rr"), "short_term must prefetch short-term chip & R:R");
  assert.ok(!prefetched.includes("f10_deep_profile"), "short_term must NOT bloat prefetch with f10_deep_profile");
  assert.ok(!prefetched.includes("fundamental_audit"), "short_term must NOT bloat prefetch with fundamental_audit");
  assert.ok(!prefetched.includes("shareholder_and_margin"), "short_term must NOT bloat prefetch with shareholder_and_margin");
});

test("switching dimensions in the same thread prefetches only missing tools for the new intent, while pinpoint follow-up does zero prefetch", async () => {
  const tools = makeTools();
  const focus = { code: "000657", name: "中钨高新" };
  const history = [
    { role: "user", content: "中钨高新短线怎么样" },
    { role: "assistant", content: "短线承接尚可，关注 38.4 支撑。" }
  ];

  // Turn 2 switches from short_term -> fundamental: should prefetch ONLY missing fundamental tools (not re-fetch quote/announcements)
  let capturedFundamentalSystem = "";
  const turn2 = await runAgentTurn({
    ai: {
      model: () => "test-model",
      chat: async req => {
        capturedFundamentalSystem = req.system;
        return {
          thought: "输出基本面估值分析",
          final: { answer: "**【合理成长】** 业绩加速。", stance: "偏多", confidence: "中", focus, followUps: [] }
        };
      }
    },
    tools,
    history,
    question: "那它基本面财报和估值贵不贵？",
    focus,
    prefetch: false,
    priorTools: ["quote", "profile", "intraday", "limit_status", "sector", "chip_and_rr", "market", "kline", "announcements"],
    multiPass: true,
    analysisMode: "deep",
    clock: { text: "2026-12-04 10:35 星期五", session: "盘中（上午）" }
  });

  assert.equal(turn2.intent, "fundamental");
  assert.equal(turn2.intentLabel, "基本面估值");
  assert.match(capturedFundamentalSystem, /绝不套固定模板/);
  assert.match(capturedFundamentalSystem, /聚焦基本面与估值/);
  assert.doesNotMatch(capturedFundamentalSystem, /### 00|四选一【|判断确定性/);
  const turn2Prefetched = turn2.steps[0].calls.map(c => c.tool);
  assert.ok(turn2Prefetched.includes("f10_deep_profile"));
  assert.ok(turn2Prefetched.includes("fundamental_audit"));
  assert.ok(turn2Prefetched.includes("peer_compare"));
  assert.ok(turn2Prefetched.includes("shareholder_and_margin"));
  assert.ok(!turn2Prefetched.includes("quote"), "already fetched quote is not redundantly refetched");
  assert.ok(!turn2Prefetched.includes("announcements"), "already fetched announcements is not redundantly refetched");

  // Turn 3 is a pinpoint follow-up: zero prefetch + concise non-template focus hint
  let capturedQaSystem = "";
  const turn3 = await runAgentTurn({
    ai: {
      model: () => "test-model",
      chat: async req => {
        capturedQaSystem = req.system;
        return {
          thought: "直接答复止损位",
          final: { answer: "止损位建议设在 37.10 元（20日均线下方）。", stance: "偏多", confidence: "中", focus, followUps: [] }
        };
      }
    },
    tools,
    history: [...history, { role: "user", content: "那它基本面财报和估值贵不贵？" }, { role: "assistant", content: "合理成长。" }],
    question: "那止损位放多少合适？",
    focus,
    prefetch: false,
    priorTools: ["quote", "profile", "chip_and_rr", "f10_deep_profile"],
    multiPass: true,
    analysisMode: "roundtable",
    clock: { text: "2026-12-04 10:36 星期五", session: "盘中（上午）" }
  });

  assert.equal(turn3.intent, "focused_qa");
  assert.equal(turn3.intentLabel, "追问");
  assert.equal(turn3.steps.some(s => s.kind === "prefetch"), false, "pinpoint follow-up must not re-prefetch");
  assert.match(capturedQaSystem, /简短追问或单点问题/);
  assert.doesNotMatch(capturedQaSystem, /### 00|六维硬数据评分卡|精准追问直答模式/);
});

test("single-turn analysisMode='roundtable' in start() does NOT permanently overwrite persisted default analysisMode", async () => {
  const tools = makeTools();
  let persisted = null;
  const svc = createStockAgentService({
    clientFor: () => ({
      model: () => "m",
      chat: async () => ({
        thought: "done",
        final: { answer: "分析完成", stance: "中性", confidence: "中", focus: { code: "000657", name: "中钨高新" }, followUps: [] }
      })
    }),
    resolveProfile: () => ({ baseUrl: "https://example.test/v1", model: "m", apiKey: "k" }),
    tools,
    store: { read: () => persisted, write: v => { persisted = v; } }
  });

  assert.equal(svc.state().analysisMode, "deep");
  const started = svc.start({
    message: "请启动专家圆桌会诊分析中钨高新",
    focus: { code: "000657", name: "中钨高新" },
    analysisMode: "roundtable"
  });
  for (let i = 0; i < 40; i += 1) {
    const snap = svc.poll(started.runId);
    if (snap.status !== "running") break;
    await new Promise(r => setTimeout(r, 15));
  }
  assert.equal(svc.state().analysisMode, "deep", "one-off roundtable task must not silently hijack global analysisMode");
  assert.equal(persisted.analysisMode, "deep");
  await svc.shutdown();
});

test("roundtable mode only launches the 4-expert long report when the user explicitly asks for a comprehensive analysis", () => {
  const focus = { code: "002463", name: "沪电股份" };
  const market = { kind: "market", code: "", name: "大盘" };
  const route = (question, f = focus, extra = {}) => {
    const intent = classifyQuestionIntent({ question, focus: f, ...extra });
    return shouldUseMultiExpert({ multiPass: true, mode: "roundtable", question, focus: f, skills: [], intent, ...extra });
  };
  for (const q of ["短线趋势", "沪电股份怎么样", "明天怎么做", "能买吗", "估值贵不贵", "最近有什么消息"]) {
    assert.equal(route(q), false, `「${q}」must be answered directly, not by the 4-expert report`);
  }
  assert.equal(route("今天A股短线情绪怎么样？主线题材是什么？", market), false);
  assert.equal(route("现在大盘应该进攻、均衡还是防守？", market), false);
  assert.equal(route("全面分析一下沪电股份"), true);
  assert.equal(route("请启动专家圆桌会诊分析沪电股份"), true);
  assert.equal(route("请启动大盘专家圆桌会诊", market), true);
});

test("no rigid boilerplate templates remain in multi-expert prompts, CIO synthesis, or fallback markdown system prompt", async () => {
  const { buildFinalOnlySystem } = require("./stock-agent-intent.cjs");
  const { buildStockExperts, buildMarketExperts, runMultiExpertResearch } = require("./stock-agent-multi-expert.cjs");
  const banned = /### 00|判断确定性：XX%|一句话投资本质|六维硬数据评分卡|按以下 4 节输出|按以下 4 张高密度硬表|必须严格按以下|#### 1\. 估值与基本面唯一硬定性|只能四选一/;

  for (const id of ["short_term", "intraday_t", "holding", "technical", "fundamental", "comprehensive", "focused_qa"]) {
    const prompt = buildFinalOnlySystem({ id });
    assert.doesNotMatch(prompt, banned, `buildFinalOnlySystem(${id}) must stay template-free`);
  }

  const clock = { text: "2026-12-04 10:30 星期五", session: "盘中（上午）" };
  for (const expert of [...buildStockExperts("中钨高新（000657）", clock), ...buildMarketExperts("A股大盘", clock)]) {
    assert.doesNotMatch(expert.system, banned, `expert ${expert.id} must not enforce rigid numbered form templates`);
  }

  let capturedCioSystem = "";
  const steps = [];
  await runMultiExpertResearch({
    ai: {
      chat: async req => {
        if (req.json === false && /首席投资官（CIO）/.test(req.system)) {
          capturedCioSystem = req.system;
          return "直接回答你的问题：这只股当前的核心矛盾在于业绩高增与筹码分散的拉锯。";
        }
        if (req.json === true) {
          return { stance: "中性", confidence: "中", focus: { code: "000657", name: "中钨高新" }, followUps: [] };
        }
        return "本维度分析完成。";
      }
    },
    question: "请全面分析一下中钨高新",
    focus: { code: "000657", name: "中钨高新" },
    clock,
    packedInitialResults: [],
    fitJson: value => JSON.stringify(value),
    steps,
    emit: () => {}
  });
  assert.match(capturedCioSystem, /绝不套固定模板/);
  assert.doesNotMatch(capturedCioSystem, banned, "CIO synthesis prompt must not enforce rigid numbered templates");
});

test("everyday stock questions stay lean in roundtable mode (no 18-tool F10 bloat) and market_fund_flow tool integrates cleanly", async () => {
  const { intentPrefetchCalls } = require("./stock-agent-intent.cjs");
  const focus = { code: "002463", name: "沪电股份" };
  const marketFocus = { kind: "market", code: "", name: "大盘" };

  assert.equal(classifyQuestionIntent({ question: "主力在出货吗", focus }).id, "fund_flow");
  assert.equal(classifyQuestionIntent({ question: "主力在出货吗？", focus, isFollowUp: true }).id, "fund_flow");
  assert.equal(classifyQuestionIntent({ question: "中钨高新短线怎么样？结合今天大盘情绪、所属板块强弱、分时承接和短期量价筹码，说说未来几天有没有短线机会、要注意什么风险和关键价位？", focus }).id, "short_term", "短线怎么样 quick button mentioning 分时承接 must route to short_term, never intraday_t");
  assert.equal(classifyQuestionIntent({ question: "今天分时走势和承接怎么看", focus }).id, "short_term");
  assert.equal(classifyQuestionIntent({ question: "结合今天的分时均价线告诉我高抛和低吸做差价位置", focus }).id, "intraday_t");
  assert.equal(classifyQuestionIntent({ question: "明天高开怎么办", focus }).id, "short_term");
  assert.equal(classifyQuestionIntent({ question: "现在能追吗", focus }).id, "short_term");
  assert.equal(classifyQuestionIntent({ question: "有没有解禁风险", focus }).id, "fundamental");
  assert.equal(classifyQuestionIntent({ question: "和胜宏科技比怎么样", focus }).id, "peer_sector");
  assert.equal(classifyQuestionIntent({ question: "换手率这么高正常吗", focus }).id, "technical");
  assert.equal(classifyQuestionIntent({ question: "是不是见顶了", focus }).id, "technical");
  assert.equal(classifyQuestionIntent({ question: "今天适合买什么板块，北向资金流向怎么样", focus: marketFocus }).id, "market_mainline");

  // general_eval in roundtable mode must stay compact (6 tools, NOT 18-tool roundtable F10 bundle)
  const generalIntent = classifyQuestionIntent({ question: "沪电股份能不能买", focus });
  assert.equal(generalIntent.id, "general_eval");
  const generalCalls = intentPrefetchCalls({
    focus,
    intent: generalIntent,
    analysisMode: "roundtable",
    basePrefetchTools: ["quote", "profile", "limit_status", "sector", "announcements", "strategies", "score"],
    deepExtraTools: ["multi_timeframe", "chip_and_rr", "fundamental_audit", "f10_deep_profile", "shareholder_and_margin", "index_overview"],
    roundtableExtraTools: ["multi_timeframe", "chip_and_rr", "fundamental_audit", "f10_deep_profile", "shareholder_and_margin", "index_overview", "peer_compare", "news", "market", "intraday", "diagnosis"]
  }).map(c => c.tool);
  assert.ok(generalCalls.length <= 7, `general_eval must stay lean, got ${generalCalls.length}`);
  assert.ok(!generalCalls.includes("f10_deep_profile"), "general_eval must not force F10 prefetch");
  assert.ok(!generalCalls.includes("diagnosis"), "general_eval must not force slow diagnosis prefetch");

  // fund_flow prefetches shareholder_and_margin + chip_and_rr + intraday without F10 financials
  const fundFlowCalls = intentPrefetchCalls({
    focus,
    intent: classifyQuestionIntent({ question: "主力在出货吗", focus }),
    analysisMode: "roundtable"
  }).map(c => c.tool);
  assert.ok(fundFlowCalls.includes("shareholder_and_margin"));
  assert.ok(fundFlowCalls.includes("chip_and_rr"));
  assert.ok(fundFlowCalls.includes("intraday"));
  assert.ok(!fundFlowCalls.includes("f10_deep_profile"));

  // market_fund_flow tool returns Tonghuashun 4-tier market flow and top inflows/outflows
  const tools = createStockAgentTools({
    marketFundFlow: async ({ scope }) => ({
      scope,
      source: "同花顺行业资金流",
      fetchedAt: "2026-12-04T02:00:00.000Z",
      market: {
        name: "同花顺全A",
        updateTime: "2026-12-04 10:00",
        totalAmount: 9850e8,
        mainInflow: 1620e8,
        mainOutflow: 1748.5e8,
        mainNet: -128.5e8,
        mainInflowRatio: 48.1,
        tiers: [
          { id: "super", label: "超大单", inflow: 820e8, outflow: 900.2e8, net: -80.2e8 },
          { id: "large", label: "大单", inflow: 800e8, outflow: 848.3e8, net: -48.3e8 },
          { id: "medium", label: "中单", inflow: null, outflow: null, net: 25.1e8 },
          { id: "small", label: "小单", inflow: null, outflow: null, net: 103.4e8 }
        ]
      },
      inflows: [{ code: "881121", name: "半导体", changePct: 3.12, inflow: 88e8, outflow: 55.9e8, netInflow: 32.1e8, leaderName: "中芯国际", leaderChangePct: 5.4 }],
      outflows: [{ code: "881155", name: "银行", changePct: -0.85, inflow: 20e8, outflow: 38.4e8, netInflow: -18.4e8, leaderName: "招商银行", leaderChangePct: -1.1 }]
    })
  });
  const flowRes = await tools.runTool("market_fund_flow", { scope: "industry" });
  assert.equal(flowRes.ok, true);
  assert.match(flowRes.summary, /全A主力净流 -128\.5亿/);
  assert.match(flowRes.summary, /半导体\(\+32\.1亿\)/);
  assert.equal(flowRes.data.market.tiers.length, 4);
  assert.equal(flowRes.data.inflows[0].netInflowYi, 32.1);
  assert.equal(flowRes.data.outflows[0].netInflowYi, -18.4);
});

test("when every expert fails for the same classified reason, the roundtable reports that reason instead of a generic retry hint", async () => {
  const { runMultiExpertResearch } = require("./stock-agent-multi-expert.cjs");
  const base = {
    question: "全面分析一下", focus: { code: "000657", name: "中钨高新" }, clock: { text: "2026-12-04 10:30", session: "盘中" },
    packedInitialResults: [], fitJson: value => JSON.stringify(value), emit: () => {}
  };
  const quota = Object.assign(new Error("AI 账户余额或额度不足，请到中转站充值"), { code: "AI_QUOTA_EXHAUSTED", status: 403 });
  let calls = 0;
  await assert.rejects(
    runMultiExpertResearch({ ...base, steps: [], ai: { chat: async () => { calls += 1; throw quota; } } }),
    error => error === quota
  );
  assert.equal(calls, 4, "the four experts run once each; quota errors are not retried");
  // 若首席返回 AI_EMPTY 而其余席位返回额度/鉴权错误，仍优先抛出可操作的账户/配置错误码。
  let mixedIdx = 0;
  await assert.rejects(
    runMultiExpertResearch({
      ...base,
      steps: [],
      ai: {
        chat: async () => {
          mixedIdx += 1;
          if (mixedIdx === 1) throw Object.assign(new Error("AI 模型返回为空"), { code: "AI_EMPTY" });
          throw quota;
        }
      }
    }),
    error => error === quota
  );
  // 没有错误码的失败（模型返回空等）仍是原来的通用提示。
  await assert.rejects(
    runMultiExpertResearch({ ...base, steps: [], ai: { chat: async () => "" } }),
    /四席专家均未返回有效分析/
  );
});
