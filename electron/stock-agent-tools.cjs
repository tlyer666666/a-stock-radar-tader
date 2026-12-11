"use strict";

/**
 * AI 问股的「工具」（1.6.53）：AI 分析个股时可以自己决定调用哪些数据。
 * 每个工具只读软件已有的数据源（行情、日线、分时、公告、资讯、板块、同花顺扶摇短线数据、策略引擎、打分框架），
 * 返回精简后的结构化数据和一句话摘要。不含账户、持仓或密钥；结果有长度上限。
 * 同一份数据 2 分钟内重复调用直接用缓存（追问时不再重复联网）。
 */

const { createServiceRuntime } = require("./service-runtime.cjs");
const { BoundedCache } = require("./bounded-cache.cjs");
const { isBseAshareCode } = require("./price-limit-rules.cjs");
const { buildWeeklyStructure, buildChipProfile, buildRiskReward, buildRelativeStrength, summarizeFundamentals, summarizeAnnouncements, cleanRows, buildStockProfile } = require("./stock-profile.cjs");

const clip = (value, max) => {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return [...text].length > max ? `${[...text].slice(0, max - 1).join("")}…` : text;
};
const finite = value => typeof value === "number" && Number.isFinite(value) ? value : null;
const round = (value, digits = 2) => finite(value) === null ? null : Number(value.toFixed(digits));
const yi = value => finite(value) === null ? null : round(value / 1e8, 2);
const take = (value, max) => (Array.isArray(value) ? value : []).slice(0, max);
const intArg = (value, low, high, fallback) => {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return fallback;
  const parsed = Math.round(Number(value));
  return Number.isFinite(parsed) ? Math.max(low, Math.min(high, parsed)) : fallback;
};
const strictNum = value => (typeof value === "number" || (typeof value === "string" && value.trim() !== "")) && Number.isFinite(Number(value))
  ? Number(value)
  : null;
/** 资讯时间统一成北京时间「MM-DD HH:mm」。 */
const beijingTime = value => {
  const text = String(value || "").trim();
  // 不带时区的时间本来就是北京时间，直接截取；带时区的换算成北京时间。
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(text)) return text.replace("T", " ").slice(5, 16);
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? new Date(ms + 8 * 3600000).toISOString().slice(5, 16).replace("T", " ") : clip(text, 16);
};
/** 扶摇短线数据的取数日期（北京时间 YYYY-MM-DD）。涨停池等是「最近交易日」的数据，盘前/周末取到的是上一交易日。 */
const tradeDateOf = value => {
  const ms = Date.parse(String(value?.fetchedAt || ""));
  return Number.isFinite(ms) ? new Date(ms + 8 * 3600000).toISOString().slice(0, 10) : "";
};
/** 等 promise 最多 ms 毫秒；超时或失败返回 null（不影响其他数据）。 */
const within = (promise, ms) => new Promise(resolve => {
  const timer = setTimeout(() => resolve(null), ms); timer.unref?.();
  Promise.resolve(promise).then(value => { clearTimeout(timer); resolve(value); }, () => { clearTimeout(timer); resolve(null); });
});
const DIRECTION_LABEL = { positive: "利好", negative: "利空", mixed: "多空交织", neutral: "中性" };
const toolError = message => Object.assign(new Error(message), { code: "TOOL_FAILED" });

const ETF_CODE = /^(?:5\d{5}|15\d{4}|16\d{4}|184\d{3})$/;

/** 沪市（6 开头 A 股、900 开头 B 股、5 开头场内基金）secid 前缀 1；深市与北交所（含 920 新代码）为 0。 */
function exchangePrefix(code) {
  if (isBseAshareCode(code)) return "0";
  return /^(?:6\d{5}|900\d{3}|5\d{5})$/.test(code) ? "1" : "0";
}

/** 6 位代码 → 证券标识；5/15/16 开头的是场内基金。 */
function securityOf(code, name = "") {
  const value = String(code || "").match(/\d{6}/)?.[0] || "";
  if (!value) throw toolError("请给出 6 位股票代码（不知道代码时先用 search_stock 查）");
  return { code: value, name: String(name || value), secid: `${exchangePrefix(value)}.${value}`, assetType: ETF_CODE.test(value) ? "etf" : "stock" };
}

const INDEX_NAMES = ["上证指数", "深证成指", "创业板指", "沪深300", "中证全指"];
const pct = (value, base) => finite(value) !== null && finite(base) > 0 ? round((value / base - 1) * 100) : null;
const average = rows => rows.length ? rows.reduce((sum, row) => sum + row.close, 0) / rows.length : null;
function indexFacts(name, rawRows) {
  const rows = (Array.isArray(rawRows) ? rawRows : []).filter(row => finite(Number(row?.close)) > 0).map(row => ({ date: String(row.date || "").slice(0, 10), close: Number(row.close) }))
    .sort((a, b) => a.date.localeCompare(b.date));
  if (rows.length < 2) return null;
  const last = rows.at(-1);
  const ma20 = rows.length >= 20 ? average(rows.slice(-20)) : null;
  const ma60 = rows.length >= 60 ? average(rows.slice(-60)) : null;
  const aboveMa20 = ma20 === null ? null : last.close >= ma20;
  const aboveMa60 = ma60 === null ? null : last.close >= ma60;
  const trend = aboveMa20 === null || aboveMa60 === null ? "日线不足，趋势未判断"
    : aboveMa20 && aboveMa60 && ma20 >= ma60 ? "多头：站上20日线和60日线" : !aboveMa20 && !aboveMa60 && ma20 <= ma60 ? "空头：跌破20日线和60日线" : "震荡：均线方向不一致";
  return { name, date: last.date, close: round(last.close), changePct: pct(last.close, rows.at(-2).close), return5Pct: rows.length > 5 ? pct(last.close, rows.at(-6).close) : null,
    return20Pct: rows.length > 20 ? pct(last.close, rows.at(-21).close) : null, ma20: round(ma20), ma60: round(ma60), ma20GapPct: pct(last.close, ma20), ma60GapPct: pct(last.close, ma60), aboveMa20, aboveMa60, trend };
}
const ETF_SORTS = { change: "changePct", amount: "amount", premium: "premiumPct", turnover: "turnover", scale: "scale", amplitude: "amplitude" };
const etfFacts = (item, threshold) => ({
  code: item.code, name: clip(item.name, 16), category: item.category,
  ...(typeof item.t0 === "boolean" ? { tradingRule: item.t0 ? "T+0：当日买入当日可卖，可日内回转" : "T+1：当日买入次日才能卖" } : {}),
  amplitudePct: round(finite(item.amplitude)), latest: finite(item.latest), changePct: round(finite(item.changePct)), amountYi: yi(finite(item.amount)),
  scaleYi: yi(finite(item.scale)), turnoverPct: round(finite(item.turnover)), iopv: finite(item.iopv), premiumPct: round(finite(item.premiumPct)),
  ...(finite(item.premiumPct) !== null && item.premiumPct > threshold ? { warning: `价格比实时净值高 ${item.premiumPct.toFixed(2)}%，溢价回落会亏钱，不宜追高` }
    : finite(item.premiumPct) !== null && item.premiumPct < -threshold ? { warning: `价格比实时净值低 ${Math.abs(item.premiumPct).toFixed(2)}%，折价较大，留意流动性` } : {}),
  ...(finite(item.scale) !== null && item.scale < 2e8 ? { liquidity: "规模不足 2 亿，买卖价差可能较大" } : {})
});

const TOOLS = [
  { id: "search_stock", name: "查找股票", description: "按名称、代码或拼音首字母查 A 股或 ETF 代码（用户只说了名字时先查）", args: '{"query":"贵州茅台"}' },
  { id: "quote", name: "实时行情", description: "现价、涨跌幅、开高低、成交额、换手、振幅、涨跌停价、总市值和流通市值", args: '{"code":"600519"}' },
  { id: "profile", name: "日线体检", description: "近 120 日：5/20/60 日涨幅、均线排列、量比、连板与近 20 日涨停/炸板次数、MACD、RSI、乖离、跳空缺口、软件算好的支撑位和压力位、情境标签、公告摘要", args: '{"code":"600519"}' },
  { id: "kline", name: "近期K线", description: "最近 N 个交易日的日K（开高低收、涨跌幅、成交额、换手），N 最多 60", args: '{"code":"600519","days":20}' },
  { id: "intraday", name: "当日分时", description: "当日分时走势：开盘、最高最低及时间、均价线、现价相对均价、早盘尾盘涨跌、半小时节点价格、上下午成交额", args: '{"code":"600519"}' },
  { id: "strategies", name: "策略信号", description: "软件「策略选股」在用策略（含精选策略）里，这只股票按最近交易日收盘命中了哪些、理由和失效价", args: '{"code":"600519"}' },
  { id: "score", name: "框架打分", description: "按当前 AI 打分框架算的基础分（0–100）、各维度得分与说明、命中的硬规则", args: '{"code":"600519"}' },
  { id: "diagnosis", name: "软件综合研判", description: "个股分析页的综合评级（S/A/B/C）、综合分、交易信号与 ATR 止损止盈价、策略因子是否满足、风险提示、板块强弱判断（较慢）", args: '{"code":"600519"}' },
  { id: "limit_status", name: "涨停与龙虎榜", description: "最近交易日同花顺扶摇短线数据里这只股票的情况：是否涨停（连板、涨停原因、首封时间、封单）、炸板、跌停、热股榜/飙升榜排名、龙虎榜（净买入、机构与游资、上榜席位）、异动原因", args: '{"code":"600519"}' },
  { id: "sector", name: "所属板块", description: "所属行业今日涨跌（同花顺行业榜）、在全部行业里的排名、涨跌家数、涨停家数、主力净流入，这只股票在板块里的涨幅排名、板块领涨和领跌股", args: '{"code":"600519"}' },
  { id: "announcements", name: "公司公告", description: "最近 8 条公司公告（日期、标题、软件判断的利好利空方向和风险等级）", args: '{"code":"600519"}' },
  { id: "news", name: "相关资讯", description: "财联社等快讯里提到这只股票或其行业的最新资讯（标题、时间、方向）", args: '{"code":"600519"}' },
  { id: "market", name: "市场情绪", description: "当日短线情绪：涨停/跌停/炸板家数、封板率、最高连板、涨停原因前列、热股，以及行业涨幅前列和后列", args: "{}" },
  { id: "index_overview", name: "大盘指数", description: "上证指数、深证成指、创业板指、沪深300、中证全指的点位、当日涨跌、5/20 日涨幅、相对 20/60 日线的位置和趋势", args: "{}" },
  { id: "sector_detail", name: "板块详情", description: "按名称查任意行业或概念板块：成分股涨跌家数、涨停家数、领涨股和板块强弱", args: '{"name":"PCB"}' },
  { id: "etf_quote", name: "ETF 行情", description: "按代码或关键词查 ETF：现价、涨跌幅、成交额、规模、换手、实时净值估算和溢价率（溢价过高会提示风险）", args: '{"code":"510300"} 或 {"query":"半导体"}' },
  { id: "etf_rank", name: "ETF 排行", description: "按类别（宽基/行业主题/跨境/商品/债券/货币，或 T+0 = 可当日回转的跨境/商品/债券/货币 ETF）把 ETF 按涨幅、成交额、溢价率、换手、规模或振幅排序", args: '{"category":"行业主题|T+0","sortBy":"change|amount|premium|turnover|scale|amplitude","top":10}' },
  { id: "sector_rank", name: "板块排行", description: "行业或概念板块按涨幅、涨停家数或主力净流入排行", args: '{"kind":"industry|concept","sortBy":"change|limitUps|netInflow","top":10}' },
  { id: "fundamentals", name: "基本面", description: "最近 8 期业绩报表（累计值）：营收、归母净利润及同比增速、每股收益、ROE、毛利率、每股净资产、每股经营现金流，以及按现价算的滚动市盈率 PE(TTM) 和市净率 PB；只有个股有，ETF 没有", args: '{"code":"600519"}' },
  { id: "multi_timeframe", name: "多周期共振", description: "周线+日线多周期结构：周MA5/10/20、周MACD方向、周日多空共振判定、近120日价格位置分位，避免日线金叉买在周线压制位", args: '{"code":"600519"}' },
  { id: "chip_and_rr", name: "筹码与盈亏比", description: "筹码分布与精确赔率测算：20/60日成交量加权成本(AVWAP)、主筹码峰、获利盘比例、上方套牢盘厚度与压力带、ATR(14)止损、第一/二目标位及精确盈亏比 R:R", args: '{"code":"600519"}' },
  { id: "peer_compare", name: "同业横向对标", description: "把目标股与所属行业核心标的（领涨/龙头/高成交中军）横向对比涨跌幅、成交额、涨停与行业排位，并算相对板块和沪深300超额收益，辨别真龙头/中军还是跟风杂毛", args: '{"code":"600519"}' },
  { id: "fundamental_audit", name: "财报排雷与估值", description: "机构级基本面体检与排雷：连续财报增速拐点(加速/放缓/亏损)、毛利率趋势、ROE、经营现金流/盈利含金量、PE(TTM)/PB/PEG 估值匹配度与财务/公告硬伤红牌清单", args: '{"code":"600519"}' },
  { id: "f10_deep_profile", name: "F10深度基本面与一致预期", description: "机构级 F10 全景：公司主营业务分产品/分行业营收与毛利率、财报经营评述与核心题材、近6期完整财务指标(含扣非净利/单季同比环比/净利率/资产负债率/流动比率/存货与应收周转天数)、券商未来3年盈利一致预期与机构评级、行业估值(PE_TTM/PE_1Y/PB/PEG)与杜邦盈利(ROE/净利率)横向对标", args: '{"code":"600519"}' },
  { id: "shareholder_and_margin", name: "股东筹码与融资大单", description: "筹码集中度与资金微观结构：近4期股东户数增减趋势(机构集中还是散户派发)、实际控制人与十大流通股东(社保/北向/公募/国家队)、未来限售解禁排雷表、融资余额与近1/3/5/10日融资净买入、当日大单买卖与盘口资金摘要", args: '{"code":"600519"}' },
  { id: "global_markets", name: "全球市场", description: "隔夜美股（道指/标普/纳指/中概 KWEB）、美股期货、日经225、韩国KOSPI、恒生/恒生科技、台股、欧洲三大指数、富时A50期指、离岸人民币、美元指数、美债10年收益率、黄金白银原油；每条带最近成交时间（北京时间），分清隔夜收盘还是今天盘中", args: "{}" },
  { id: "global_news", name: "外围与外媒研判", description: "最近 N 小时（默认 18，覆盖隔夜到早盘）快讯里的外围市场、海外央行与宏观、外媒与国际投行观点（彭博/路透/高盛/大摩等）、机构对 A 股的研判和大宗商品消息；外媒原文多付费，只能拿到国内快讯的转述", args: '{"hours":18,"category":"可选 aShareView|foreignView|overseasMarket|macroPolicy|commodity"}' },
  { id: "rss_news", name: "自订资讯源", description: "用户自己添加的 RSS / Atom 资讯源里的最新文章（标题、摘要、时间、来源），可按关键词筛选；用户没添加资讯源时不可用", args: '{"query":"可选关键词，空格分隔","hours":72}' },
  { id: "market_news", name: "国内要闻", description: "东方财富 7×24 与财联社电报里最新的政策、监管、产业与市场要闻（按重要度挑选，含利好利空方向）", args: '{"type":"可选 政策|市场|产业","top":12}' },
  { id: "limit_reasons", name: "涨停原因", description: "当日涨停股按同花顺涨停原因归类：题材、家数和代表股，看主线集中在哪", args: '{"top":12}' },
  { id: "ladder", name: "连板梯队", description: "近 5 个交易日连板天梯（每档股票、次日是否晋级）和今日高度板，判断接力情绪", args: "{}" },
  { id: "broken_boards", name: "炸板与跌停", description: "炸板池、跌停池数量和代表股、封板率，判断亏钱效应", args: "{}" },
  { id: "hot_stocks", name: "热股榜", description: "同花顺热股榜和飙升榜（人气与资金关注）", args: '{"period":"day|hour"}' },
  { id: "dragon_tiger", name: "龙虎榜", description: "龙虎榜净买入前列个股与活跃游资、机构席位", args: "{}" },
  { id: "anomalies", name: "异动解读", description: "当日涨停、急涨、跌停、急跌个股的异动原因", args: '{"top":12}' },
  { id: "market_fund_flow", name: "市场资金流向", description: "同花顺官方零和口径全A四档资金结构（超大单/大单/中单/小单净额、全A主力净流与成交额）以及行业、概念或个股主力净流入与净流出前列", args: '{"scope":"industry|concept|stock"}' },
  { id: "my_portfolio", name: "我的持仓与关注", description: "本机持仓（代码、名称、成本价、持仓权重、备注，不含股数）、自选池与 AI 选股池状态", args: '{"code":"6 位代码，可选；不填则汇总全部持仓与自选"}' },
  { id: "get_my_t_context", name: "我的做T状态", description: "读取做T助手参数（风格、成本价、今日可卖比例、目标价差、当日做T盈亏与未完成方向，不含绝对股数或资金）", args: '{"code":"6 位代码，可选"}' },
  { id: "get_my_plans_and_notes", name: "我的计划与随心记", description: "读取本机保存的趋势计划卡片、止损/目标位、模拟持仓风控价以及随心记盯盘条件", args: '{"code":"6 位代码，可选"}' },
  { id: "get_my_recent_reviews", name: "我的近期复盘", description: "读取最近几期 AI 大盘复盘摘要、历史回看命中率与反思教训", args: '{"count":3}' }
];
const TOOL_BY_ID = new Map(TOOLS.map(tool => [tool.id, tool]));
const PERSONAL_TOOL_IDS = new Set(["my_portfolio", "get_my_t_context", "get_my_plans_and_notes", "get_my_recent_reviews"]);

/** 写进提示词的工具清单。 */
function toolCatalogText({ allowPersonalContext = true } = {}) {
  return TOOLS
    .filter(tool => allowPersonalContext || !PERSONAL_TOOL_IDS.has(tool.id))
    .map(tool => `- ${tool.id}「${tool.name}」：${tool.description}；参数 ${tool.args}`)
    .join("\n");
}

const CACHE_TTL_MS = 2 * 60 * 1000;
const CACHE_MAX = 120;
const TOOL_TIMEOUT_MS = 30_000;
const SLOW_TOOL_TIMEOUT_MS = 50_000;

/**
 * @param {object} sources 主进程提供的数据读取函数（见 main.cjs 的 stockAgentSources）。
 * @param {{ now?: () => number }} [options]
 */
function createStockAgentTools(sources, { now = () => Date.now(), toolTimeoutMs = TOOL_TIMEOUT_MS, slowToolTimeoutMs = SLOW_TOOL_TIMEOUT_MS } = {}) {
  const runtime = createServiceRuntime({ jobOptions: { maxActive: 24, maxQueued: 0 }, cacheJobOptions: { maxActive: 24, maxQueued: 0 }, now });
  const cache = new BoundedCache({ maxEntries: CACHE_MAX, maxBytes: 8 * 1024 * 1024, now });
  let sequence = 0;
  const source = (name, ...args) => runtime.track(() => sources[name](...args, { signal: runtime.signal(), track: factory => runtime.track(factory) }));
  const names = new Map();
  const remember = (code, name) => { if (/^\d{6}$/.test(String(code)) && name && name !== code) { names.set(String(code), clip(name, 12)); while (names.size > CACHE_MAX) names.delete(names.keys().next().value); } };
  const nameOf = code => names.get(code) || "";
  const cached = (key, produce) => runtime.cached(cache, key, CACHE_TTL_MS, produce);
  const fuyao = () => cached("fuyao", async () => { const value = await source("fuyao"); return value?.available ? value : null; });
  const profileOf = security => cached(`profile:${security.code}`, async () => {
    const profile = await source("profile", { code: security.code, name: security.name || nameOf(security.code) || security.code });
    if (!profile) throw toolError("日线没读到，暂时无法体检");
    remember(profile.code, profile.name);
    return profile;
  });
  const quoteOf = security => cached(`quote:${security.code}`, async () => {
    const value = await source("quote", security);
    const quote = value?.quote;
    if (!quote || !(finite(quote.latest) > 0)) throw toolError("行情没取到");
    remember(security.code, quote.name);
    return { quote, warning: value?.warning || "" };
  });
  const securityArg = args => securityOf(args?.code, nameOf(String(args?.code || "").match(/\d{6}/)?.[0] || ""));
  /** 复用 AI 复盘的市场技能（涨停原因、连板梯队、龙虎榜等），同一会话 2 分钟内只取一次。 */
  const reviewSkillTool = async (skill, args, label) => {
    const result = await cached(`review:${skill}:${JSON.stringify(args)}`, () => source("reviewSkill", skill, args));
    if (!result?.ok) throw toolError(result?.summary || `${label}暂不可用`);
    return { summary: result.summary, data: result.data };
  };

  const run = {
    async search_stock(args) {
      const query = clip(args?.query, 20);
      if (!query) throw toolError("请给出要查的股票名称或代码");
      const rows = await cached(`search:${query}`, () => source("search", query));
      const stocks = take((Array.isArray(rows) ? rows : []).filter(row => row && (row.assetType === "stock" || row.assetType === "etf") && /^\d{6}$/.test(String(row.code))), 6)
        .map(row => { remember(row.code, row.name); return { code: String(row.code), name: clip(row.name, 12), market: clip(row.marketName || "A股", 6) }; });
      if (!stocks.length) throw toolError(`没有找到「${query}」对应的 A 股或 ETF`);
      return { summary: `找到 ${stocks.map(item => `${item.name}(${item.code})`).join("、")}`, data: { query, stocks } };
    },

    async quote(args) {
      const security = securityArg(args);
      const { quote, warning } = await quoteOf(security);
      const data = {
        code: security.code, name: clip(quote.name || nameOf(security.code), 12), latest: round(finite(quote.latest)), changePct: round(finite(quote.changePct)),
        open: round(finite(quote.open)), high: round(finite(quote.high)), low: round(finite(quote.low)), preClose: round(finite(quote.preClose)),
        amountYi: yi(finite(quote.amount)), turnoverPct: round(finite(quote.turnover)), amplitudePct: round(finite(quote.amplitude)),
        limitUpPrice: round(finite(quote.limitUp)), limitDownPrice: round(finite(quote.limitDown)),
        totalMarketCapYi: finite(quote.totalMarketCap) > 0 ? yi(quote.totalMarketCap) : null, floatMarketCapYi: finite(quote.floatMarketCap) > 0 ? yi(quote.floatMarketCap) : null,
        ...(finite(quote.pe) !== null ? { pe: round(quote.pe) } : {}), ...(finite(quote.pb) !== null ? { pb: round(quote.pb) } : {}),
        industry: clip(quote.industry, 12), quoteAt: String(quote.quoteAt || ""), ...(warning ? { warning: clip(warning, 80) } : {})
      };
      const atLimit = data.limitUpPrice && data.latest !== null && Math.abs(data.latest - data.limitUpPrice) < 0.005 ? "（涨停价）" : data.limitDownPrice && data.latest !== null && Math.abs(data.latest - data.limitDownPrice) < 0.005 ? "（跌停价）" : "";
      return { summary: `${data.name} 现价 ${data.latest ?? "--"}${atLimit}，涨跌 ${data.changePct ?? "--"}%，成交 ${data.amountYi ?? "--"} 亿`, data };
    },

    async profile(args) {
      const security = securityArg(args);
      const p = await profileOf(security);
      const situation = typeof sources.situationOf === "function" ? take(sources.situationOf(p), 6) : [];
      const data = {
        code: p.code, name: p.name, industry: p.industry, asOfDate: p.asOfDate, bars: p.bars, latest: p.latest, changePct: p.changePct,
        return5: p.return5, return20: p.return20, return60: p.return60, ma: p.ma, alignment: p.alignment, trend: clip(p.trend, 40),
        volumeRatio: p.volumeRatio, amountYi: p.amountYi ?? null, avgAmount20Yi: p.avgAmount20Yi ?? null, turnover: p.turnover ?? null,
        consecutiveBoards: p.consecutiveBoards, limitUps20: p.limitUps20, broken20: p.broken20, lastLimitDate: p.lastLimitDate || "", daysSinceLimit: p.daysSinceLimit,
        high20: p.high20, low20: p.low20, high60: p.high60, low60: p.low60, fromHigh20Pct: p.fromHigh20Pct ?? null, fromLow20Pct: p.fromLow20Pct ?? null,
        macd: p.macd, rsi6: p.rsi6, rsi14: p.rsi14, bias5: p.bias5, gaps: take(p.gaps, 3),
        support: take(p.support, 3), resistance: take(p.resistance, 3), situation,
        ...(p.weekly ? { weekly: p.weekly } : {}),
        ...(p.chip ? { chip: p.chip } : {}),
        ...(p.riskReward ? { riskReward: p.riskReward } : {}),
        ...(p.relativeStrength ? { relativeStrength: p.relativeStrength } : {}),
        ...(p.fundamentals ? { fundamentals: p.fundamentals } : {}),
        ...(p.ecologicalRole ? { ecologicalRole: p.ecologicalRole } : {}),
        announcements: p.announcementsAvailable === false ? "公告未取到" : take(p.announcements, 5).map(item => ({ date: item.date, title: clip(item.title, 40), direction: item.direction, risk: item.risk }))
      };
      const levels = [data.support?.[0] ? `支撑 ${data.support[0].price}(${data.support[0].label})` : "", data.resistance?.[0] ? `压力 ${data.resistance[0].price}(${data.resistance[0].label})` : ""].filter(Boolean).join("，");
      return { summary: `${p.name}：${p.alignment || "--"}，20日 ${p.return20 ?? "--"}%，量比 ${p.volumeRatio ?? "--"}${levels ? `，${levels}` : ""}`, data };
    },

    async kline(args) {
      const security = securityArg(args);
      const days = intArg(args?.days, 5, 60, 20);
      const rows = await cached(`daily:${security.code}`, () => source("dailyRows", security, 120));
      const list = take((Array.isArray(rows) ? rows : []).slice(-days), days);
      if (!list.length) throw toolError("日K没读到");
      const bars = list.map((row, index) => {
        const previous = index ? list[index - 1].close : (rows.length > days ? rows[rows.length - days - 1]?.close : null);
        const pct = finite(row.changePct) ?? (finite(previous) > 0 && finite(row.close) ? (row.close / previous - 1) * 100 : null);
        return { date: String(row.date || "").slice(0, 10), open: round(finite(row.open)), high: round(finite(row.high)), low: round(finite(row.low)), close: round(finite(row.close)),
          pct: round(pct), amountYi: yi(finite(row.amount)), turnover: round(finite(row.turnover)) };
      });
      const first = bars[0], last = bars.at(-1);
      const firstPrevClose = rows.length > days ? finite(rows[rows.length - days - 1]?.close) : null;
      const baseRef = firstPrevClose > 0 ? firstPrevClose : finite(first?.open);
      const change = baseRef > 0 && finite(last?.close) ? round((last.close / baseRef - 1) * 100) : null;
      return { summary: `${bars.length} 根日K（${first.date}~${last.date}），区间涨跌 ${change ?? "--"}%`, data: { code: security.code, bars } };
    },

    async intraday(args) {
      const security = securityArg(args);
      const share = await cached(`time:${security.code}`, () => source("timeShare", security));
      const rows = (Array.isArray(share?.rows) ? share.rows : []).filter(row => finite(row?.close) > 0);
      if (!rows.length) throw toolError("分时没取到（休市日或数据源不可用）");
      const preClose = finite(share.preClose);
      const time = row => String(row.date || "").slice(11, 16);
      const toMinutes = hhmm => {
        const match = /^(\d{2}):(\d{2})$/.exec(String(hhmm || ""));
        return match ? Number(match[1]) * 60 + Number(match[2]) : null;
      };
      const pct = price => preClose > 0 && finite(price) !== null ? round((price / preClose - 1) * 100) : null;
      const priceDigits = /^(?:5\d{5}|15\d{4}|16\d{4}|18[04]\d{3}|11[0138]\d{3}|12[35678]\d{3})$/.test(security.code) ? 3 : 2;
      const roundP = val => round(val, priceDigits);
      let high = rows[0], low = rows[0];
      let pvSum = 0, vSum = 0;
      for (const row of rows) {
        if (row.close > high.close) high = row;
        if (row.close < low.close) low = row;
        const vol = finite(row.volume);
        if (vol !== null && vol > 0) {
          pvSum += row.close * vol;
          vSum += vol;
        }
      }
      const last = rows.at(-1), first = rows[0];
      const lastMinutes = toMinutes(time(last));
      const rawAvg = finite(last.average);
      const average = rawAvg !== null && rawAvg > 0 ? rawAvg : (vSum > 0 ? pvSum / vSum : null);
      const at = hhmm => rows.filter(row => time(row) <= hhmm).at(-1);
      const nodes = ["09:45", "10:00", "10:30", "11:00", "11:30", "13:30", "14:00", "14:30", "15:00"].map(hhmm => {
        const targetMinutes = toMinutes(hhmm);
        if (targetMinutes === null || (lastMinutes !== null && lastMinutes < targetMinutes - 2)) return null;
        const row = at(hhmm);
        const rowMinutes = row ? toMinutes(time(row)) : null;
        return row && rowMinutes !== null && rowMinutes >= targetMinutes - 15
          ? { time: hhmm, price: roundP(row.close), pct: pct(row.close) }
          : null;
      }).filter(Boolean);
      const amountOf = list => list.reduce((sum, row) => sum + (finite(row.amount) || 0), 0);
      const morning = rows.filter(row => time(row) <= "11:30"), afternoon = rows.filter(row => time(row) >= "13:00");
      let runningPv = 0, runningV = 0, above = 0;
      for (const row of rows) {
        const vol = finite(row.volume);
        if (vol !== null && vol > 0) { runningPv += row.close * vol; runningV += vol; }
        const rowAvg = finite(row.average) > 0 ? finite(row.average) : (runningV > 0 ? runningPv / runningV : null);
        if (rowAvg !== null && row.close >= rowAvg) above += 1;
      }
      const data = {
        code: security.code, date: String(share.tradingDate || share.date || String(first.date || "").slice(0, 10)), preClose: roundP(preClose),
        open: roundP(first.close), openPct: pct(first.close), latest: roundP(last.close), latestPct: pct(last.close), latestTime: time(last),
        high: { price: roundP(high.close), pct: pct(high.close), time: time(high) }, low: { price: roundP(low.close), pct: pct(low.close), time: time(low) },
        average: roundP(average), latestVsAveragePct: average ? round((last.close / average - 1) * 100) : null,
        minutesAboveAveragePct: rows.length ? Math.round(above / rows.length * 100) : null,
        morningAmountYi: yi(amountOf(morning)), afternoonAmountYi: yi(amountOf(afternoon)), nodes, ...(share.note ? { note: clip(share.note, 40) } : {})
      };
      return { summary: `分时 ${data.latestTime} ${data.latest}(${data.latestPct ?? "--"}%)，最高 ${data.high.price}@${data.high.time}，均价 ${data.average ?? "--"}`, data };
    },

    async strategies(args) {
      const security = securityArg(args);
      const value = await cached(`strategies:${security.code}`, () => source("strategies", { ...security, name: nameOf(security.code) || security.name }));
      const hits = take(value?.hits, 12).map(item => ({ name: clip(item.name, 16), featured: item.featured === true, signalDate: item.signalDate || "",
        reasons: take(item.reasons, 3).map(text => clip(text, 40)), invalidationPrice: finite(item.invalidationPrice), notes: take(item.notes, 2).map(text => clip(text, 40)) }));
      const data = { asOfDate: value?.asOfDate || "", evaluated: value?.evaluated !== false, skippedReason: clip(value?.skippedReason, 64),
        activeStrategies: value?.activeCount ?? null, featuredStrategies: value?.featuredCount ?? null, hits };
      const summary = !data.evaluated ? `没有参与策略计算：${data.skippedReason || "数据不足"}`
        : hits.length ? `命中 ${hits.length} 条：${hits.slice(0, 4).map(item => `${item.name}${item.featured ? "(精选)" : ""}`).join("、")}` : `${data.activeStrategies ?? ""} 条在用策略都没有命中`;
      return { summary, data };
    },

    async score(args) {
      const security = securityArg(args);
      const [profile, board] = await Promise.all([profileOf(security), fuyao().catch(() => null)]);
      let market = null;
      try { market = board ? sources.marketContext(board) : null; } catch { market = null; }
      // 和选股打分一致：当日涨停原因（题材）参与「题材」维度和情境判断。
      const reason = board?.limitUp?.byCode?.[security.code]?.reason;
      const evaluation = sources.score(reason && !profile.limitReason ? { ...profile, limitReason: clip(reason, 40) } : profile, market);
      const data = { framework: clip(evaluation?.name, 16), base: finite(evaluation?.base),
        dims: take(evaluation?.dims, 10).map(item => ({ label: clip(item.label, 8), weight: finite(item.weight), score: finite(item.score), note: clip(item.note, 40) })),
        caps: take(evaluation?.caps, 4).map(item => clip(item, 30)), ...(Array.isArray(evaluation?.plays) ? { plays: take(evaluation.plays, 3).map(item => clip(item?.name || item, 12)) } : {}),
        ...(Array.isArray(evaluation?.situation) ? { situation: take(evaluation.situation, 6) } : {}) };
      return { summary: `${data.framework || "框架"}基础分 ${data.base ?? "--"}${data.caps.length ? `，命中硬规则：${data.caps.join("、")}` : ""}`, data };
    },

    async diagnosis(args) {
      const security = securityArg(args);
      const value = await cached(`diagnosis:${security.code}`, () => source("diagnosis", { ...security, name: nameOf(security.code) || security.name }));
      const a = value?.analysis || {};
      const plan = a.tradePlan || {};
      const signalText = { BUY_AGGRESSIVE: "积极买入", BUY: "买入", OBSERVE: "观察", WAIT: "等待" }[String(a.actionSignal || plan.signal || "")] || String(a.actionSignal || "");
      const data = {
        grade: a.grade || "", score: finite(a.mrs) === null ? null : Math.round(a.mrs), signal: signalText,
        stopLossPrice: finite(plan.stopLossPrice), stopLossPct: finite(plan.stopLossDistancePercent), takeProfitPrice: finite(plan.takeProfitPrice),
        trend: clip(a.trendLabel, 20), structureScore: finite(a.structureScore), marketScore: finite(a.marketScore),
        factors: take(a.strategyResults, 10).map(item => ({ name: clip(item.label || item.name, 12), matched: item.matched === true, detail: clip(item.detail, 40) })),
        risks: take(a.risks, 6).map(item => clip(typeof item === "string" ? item : item?.label || item?.detail, 40)).filter(Boolean),
        sector: value?.sector ? { name: clip(value.sector.name, 12), verdict: clip(value.sector.verdict, 12), score: finite(value.sector.score) === null ? null : Math.round(value.sector.score) } : null,
        limitEvent: a.limitEvent ? { date: String(a.limitEvent.date || ""), daysSince: finite(a.daysSince), node: clip(a.exactNode?.label || a.exactNode || "", 12) } : null
      };
      return { summary: `软件评级 ${data.grade || "--"}（${data.score ?? "--"} 分），信号「${data.signal || "--"}」${data.stopLossPrice ? `，ATR 止损 ${data.stopLossPrice}` : ""}`, data };
    },

    async limit_status(args) {
      const security = securityArg(args);
      const value = await fuyao();
      if (!value) throw toolError("同花顺扶摇短线数据暂不可用（未配置 API Key 或本次没取到）");
      const code = security.code;
      const up = value.limitUp?.byCode?.[code];
      const broken = value.limitBreak?.byCode?.[code];
      const down = value.limitDown?.byCode?.[code];
      const dragon = value.dragonTiger?.byCode?.[code];
      const rankIn = list => { const row = (Array.isArray(list) ? list : []).find(item => item?.code === code); return row ? finite(row.rank) : null; };
      const lists = value.hotLists || {};
      const hot = { day: rankIn(lists.day?.hot || value.hot), daySkyrocket: rankIn(lists.day?.skyrocket || value.skyrocket), hour: rankIn(lists.hour?.hot), hourSkyrocket: rankIn(lists.hour?.skyrocket) };
      const anomalies = take((value.anomalies || []).filter(item => item?.code === code), 3).map(item => ({ tag: clip(item.tag, 6), content: clip(item.content, 120), keywords: take(item.keywords, 4) }));
      const ladderDays = take(value.ladder?.days, 5).map(day => {
        const tier = (day.tiers || []).find(item => (item.stocks || []).some(stock => stock.code === code));
        return tier ? { date: day.date, level: tier.label, nextDay: (tier.stocks.find(stock => stock.code === code)?.nextDay) || null } : null;
      }).filter(Boolean);
      const data = {
        // 扶摇数据对应的交易日（北京时间），不用 UTC 时间戳截日期。
        date: tradeDateOf(value),
        limitUp: up ? { boards: finite(up.boards), boardsText: clip(up.boardsText, 10), reason: clip(up.reason, 40), firstSealTime: String(up.limitUpTime || ""), sealYi: yi(finite(up.sealMoney)) } : null,
        limitBreak: broken ? { changePct: round(finite(broken.changePct)), openTimes: finite(broken.openTimes) } : null,
        limitDown: down ? { changePct: round(finite(down.changePct)), firstLimitTime: down.firstLimitTime || "", lastLimitTime: down.lastLimitTime || "" } : null,
        hotRank: Object.fromEntries(Object.entries(hot).filter(([, rank]) => rank !== null)),
        dragonTiger: dragon ? { date: value.dragonTiger.date || "", changePct: round(finite(dragon.changePct)), netYi: yi(finite(dragon.net)), buyYi: yi(finite(dragon.buy)), sellYi: yi(finite(dragon.sell)),
          orgNetYi: yi(finite(dragon.orgNet)), hotMoneyNetYi: yi(finite(dragon.hotMoneyNet)), reason: clip(dragon.reason, 30), concepts: take(dragon.concepts, 4), desks: take(dragon.desks, 4) } : null,
        ladder: ladderDays, anomalies,
        market: { limitUpCount: value.limitUp?.count ?? null, maxBoards: value.limitUp?.maxBoards ?? null }
      };
      const parts = [
        `最近交易日数据${data.date ? `（${data.date} 取数）` : ""}`,
        up ? `涨停（${up.boardsText || `${up.boards || 1}板`}，${clip(up.reason, 16) || "原因未注明"}）` : broken ? `炸板（开板 ${broken.openTimes ?? "--"} 次）` : down ? "跌停" : "不在涨停/炸板/跌停池",
        dragon ? `龙虎榜${value.dragonTiger?.date && value.dragonTiger.date !== data.date ? `（${value.dragonTiger.date}）` : ""}净买 ${yi(finite(dragon.net)) ?? "--"} 亿` : "",
        hot.day ? `24小时热股第 ${hot.day}` : "", anomalies.length ? `异动：${anomalies[0].tag}` : ""
      ].filter(Boolean);
      return { summary: parts.join("，"), data };
    },

    async sector(args) {
      const security = securityArg(args);
      const industry = await cached(`industry:${security.code}`, async () => {
        const value = await source("industry", security.code).catch(() => "");
        return value || quoteOf(security).then(item => String(item.quote.industry || "")).catch(() => "");
      });
      if (!industry) throw toolError("没查到所属行业");
      // 今日涨跌、涨跌家数、资金和行业排名取「板块强度」页同一份同花顺行业榜；成分股明细只用来排个股名次和找领涨股。
      // （板块指数日线可能还没更新到今天，单独用它算「今日涨幅」会和成分股对不上。）
      const [detail, board] = await Promise.all([
        cached(`sector:${industry}`, () => source("sectorDetail", industry)).catch(() => null),
        // 行业榜较慢时不拖住整个工具：最多等 15 秒，取不到就用成分股平均。
        within(cached("sector-board", () => source("sectorBoard")), 15_000)
      ]);
      const boardChange = row => finite(row?.returns?.r1 ?? row?.memberAverageReturn);
      const industries = take(board?.industries, 400).filter(row => row && boardChange(row) !== null).sort((a, b) => boardChange(b) - boardChange(a));
      const officialIndex = industries.findIndex(row => row.name === industry);
      const official = officialIndex >= 0 ? industries[officialIndex] : null;
      if (!detail && !official) throw toolError(`板块「${industry}」行情暂不可用`);
      const members = take(detail?.constituents, 600).filter(item => /^\d{6}$/.test(String(item?.code || "")));
      const quoted = members.filter(item => finite(item.changePct) !== null);
      const sorted = [...quoted].sort((a, b) => b.changePct - a.changePct);
      const position = sorted.findIndex(item => item.code === security.code);
      const memberAverage = quoted.length ? round(quoted.reduce((sum, item) => sum + item.changePct, 0) / quoted.length) : null;
      const officialChange = official ? round(boardChange(official)) : null;
      const indexChange = finite(detail?.returns?.r1);
      // 板块指数的近 5 日只有在它的「最近一日」和今日行业榜一致时才可信。
      const indexCurrent = officialChange === null || (indexChange !== null && Math.abs(indexChange - officialChange) <= 1.5);
      const rising = finite(official?.rising) ?? (quoted.length ? quoted.filter(item => item.changePct > 0).length : null);
      const falling = finite(official?.falling) ?? (quoted.length ? quoted.filter(item => item.changePct < 0).length : null);
      const memberCount = finite(official?.memberCount) ?? finite(detail?.memberCount);
      const sealed = members.filter(item => item.isLimitUp === true).length;
      const fullLiveRoster = memberCount > 0 && members.length === memberCount &&
        members.every(item => item.quoteStatus === "live" && item.preClose > 0 && item.latest > 0 && typeof item.isLimitUp === "boolean");
      const reported = finite(official?.poolLimitUps ?? official?.limitUps);
      const observed = Math.max(sealed, finite(detail?.limitUps) ?? 0);
      const limitUps = fullLiveRoster ? sealed : observed > 0 ? Math.max(reported ?? 0, observed) : reported;
      const data = {
        industry: clip(official?.name || detail?.name || industry, 12),
        changePct: officialChange ?? memberAverage, changeSource: officialChange !== null ? "同花顺行业榜" : "成分股平均",
        memberAverageChangePct: memberAverage, rising, falling, memberCount: memberCount ?? (members.length || null),
        limitUps,
        netInflowYi: yi(finite(official?.netInflow)),
        industryRank: official ? `${officialIndex + 1}/${industries.length}` : null,
        ...(indexCurrent && finite(detail?.returns?.r5) !== null ? { return5: round(detail.returns.r5) } : {}),
        rankInSector: position >= 0 ? `${position + 1}/${quoted.length}` : null,
        leaders: sorted.slice(0, 6).map(item => ({ code: item.code, name: clip(item.name, 8), changePct: round(item.changePct), limitUp: item.isLimitUp === true })),
        laggards: sorted.slice(-3).map(item => ({ name: clip(item.name, 8), changePct: round(item.changePct) }))
      };
      return { summary: `${data.industry} 今日 ${data.changePct ?? "--"}%（${data.industryRank ? `行业第 ${data.industryRank}，` : ""}涨 ${rising ?? "--"} 跌 ${falling ?? "--"}），涨停 ${data.limitUps ?? "--"}${data.rankInSector ? `，个股排第 ${data.rankInSector}` : ""}`, data };
    },

    async announcements(args) {
      const security = securityArg(args);
      const rows = await cached(`ann:${security.code}`, () => source("announcements", security.code));
      const list = take(rows, 8).map(item => ({ date: String(item.display_time || item.notice_date || item.date || "").slice(0, 10), title: clip(item.title, 60),
        category: clip(item.category, 10), direction: DIRECTION_LABEL[item.direction] || clip(item.direction, 6) || "中性", risk: finite(item.riskSeverity ?? item.risk) }));
      const negative = list.filter(item => item.direction === "利空" || (item.risk ?? 0) >= 2);
      return { summary: list.length ? `最近 ${list.length} 条公告，最新：${list[0].date} ${clip(list[0].title, 24)}${negative.length ? `；偏利空/有风险 ${negative.length} 条` : ""}` : "最近没有公告",
        data: { code: security.code, announcements: list } };
    },

    async news(args) {
      const security = securityArg(args);
      const name = nameOf(security.code) || security.name;
      const value = await cached(`news:${security.code}`, () => source("news", { code: security.code, name: name === security.code ? "" : name }));
      const items = take(value?.items, 10).map(item => ({ time: beijingTime(item.publishedAt || item.time), title: clip(item.title, 60),
        summary: clip(item.summary, 90), source: clip(item.source || item.sourceName, 10), direction: DIRECTION_LABEL[item.direction] || clip(item.direction, 6) }));
      return { summary: items.length ? `相关资讯 ${items.length} 条，最新：${clip(items[0].title, 28)}` : "最近快讯里没有提到这只股票", data: { code: security.code, items } };
    },

    async market() {
      const [value, board] = await Promise.all([fuyao(), cached("sector-board", () => source("sectorBoard")).catch(() => null)]);
      const industries = take(board?.industries, 300).map(row => ({ name: clip(row.name, 10), changePct: round(finite(row.returns?.r1) ?? finite(row.memberAverageReturn)), limitUps: finite(row.poolLimitUps ?? row.limitUps) }))
        .filter(row => row.changePct !== null).sort((a, b) => b.changePct - a.changePct);
      if (!value && !industries.length) throw toolError("市场数据暂不可用");
      const data = {
        limitUpCount: value?.limitUp?.count ?? null, maxBoards: value?.limitUp?.maxBoards ?? null, limitBreakCount: value?.limitBreak?.count ?? null, limitDownCount: value?.limitDown?.count ?? null,
        sealRatePct: finite(value?.sealRate) === null ? null : Math.round(value.sealRate * 100),
        boardCounts: take(value?.limitUp?.boardCounts, 5).map(item => `${item.label}${item.count}`),
        topReasons: take(value?.limitUp?.reasons, 8).map(item => ({ reason: clip(item.reason, 14), count: item.count })),
        leaders: take(value?.limitUp?.leaders, 6).map(item => ({ name: clip(item.name, 8), boards: finite(item.boards), reason: clip(item.reason, 16) })),
        hot: take(value?.hotLists?.day?.hot || value?.hot, 10).map(item => clip(item.name, 8)),
        strongIndustries: industries.slice(0, 6), weakIndustries: industries.slice(-4)
      };
      return { summary: `涨停 ${data.limitUpCount ?? "--"}，跌停 ${data.limitDownCount ?? "--"}，炸板 ${data.limitBreakCount ?? "--"}，封板率 ${data.sealRatePct ?? "--"}%，最高 ${data.maxBoards ?? "--"} 板`, data };
    },

    async index_overview() {
      const charts = await cached("index-overview", () => source("indexCharts"));
      const byName = new Map((Array.isArray(charts) ? charts : []).map(item => [String(item?.name || ""), item?.rows]));
      const indices = INDEX_NAMES.map(name => indexFacts(name, byName.get(name))).filter(Boolean);
      const missing = INDEX_NAMES.filter(name => !indices.some(item => item.name === name));
      if (!indices.length) throw toolError("大盘指数日线暂时没取到");
      return { summary: indices.map(item => `${item.name} ${item.close}（${item.changePct === null ? "--" : `${item.changePct > 0 ? "+" : ""}${item.changePct}%`}，${item.trend.split("：")[0]}）`).join("；"),
        data: { indices, missing, note: "盘中最后一根是当天未收盘的数据" } };
    },

    async sector_detail(args) {
      const name = clip(args?.name, 12);
      if (!name) throw toolError("请给出板块名称，例如 PCB、半导体、白酒");
      const result = await cached(`sector-detail:${name}`, () => source("reviewSkill", "sector_members", { name }));
      if (!result?.ok) throw toolError(result?.summary || `没查到「${name}」板块`);
      return { summary: result.summary, data: result.data };
    },

    async etf_quote(args) {
      const snapshot = await cached("etf-market", () => source("etfMarket"));
      const items = Array.isArray(snapshot?.items) ? snapshot.items : [];
      if (!items.length) throw toolError("ETF 行情暂时没取到");
      const code = String(args?.code || "").match(/\d{6}/)?.[0] || "";
      const query = clip(args?.query, 12);
      const found = code ? items.filter(item => item.code === code) : query ? items.filter(item => String(item.name).includes(query)).sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0)) : [];
      if (!found.length) throw toolError(code ? `没有找到代码 ${code} 的 ETF` : query ? `没有找到名称含「${query}」的 ETF` : "请给出 ETF 代码或关键词");
      const etfs = take(found, 6).map(item => etfFacts(item, finite(snapshot.highPremiumPercent) ?? 3));
      return { summary: etfs.map(item => `${item.name} ${item.latest ?? "--"}（${item.changePct ?? "--"}%，溢价 ${item.premiumPct ?? "--"}%）`).join("；"), data: { etfs, fetchedAt: String(snapshot.fetchedAt || "") } };
    },

    async etf_rank(args) {
      const snapshot = await cached("etf-market", () => source("etfMarket"));
      const items = Array.isArray(snapshot?.items) ? snapshot.items : [];
      if (!items.length) throw toolError("ETF 行情暂时没取到");
      const rawCategory = String(args?.category || "").replace(/\s+/g, "").toUpperCase();
      const t0Only = rawCategory === "T+0" || rawCategory === "T0";
      const category = !t0Only && ["宽基", "行业主题", "跨境", "商品", "债券", "货币"].includes(String(args?.category)) ? String(args.category) : "";
      const sortBy = Object.hasOwn(ETF_SORTS, String(args?.sortBy)) ? String(args.sortBy) : "change";
      const key = ETF_SORTS[sortBy];
      const top = intArg(args?.top, 1, 20, 10);
      const ranked = items.filter(item => (!category || item.category === category) && (!t0Only || item.t0 === true) && finite(item[key]) !== null && ((sortBy !== "change" && sortBy !== "amplitude") || item.category !== "货币"))
        .sort((a, b) => b[key] - a[key]).slice(0, top).map(item => etfFacts(item, finite(snapshot.highPremiumPercent) ?? 3));
      if (!ranked.length) throw toolError("没有符合条件的 ETF");
      const label = t0Only ? "T+0" : category || "全部";
      return { summary: `${label} ETF 按${{ change: "涨幅", amount: "成交额", premium: "溢价率", turnover: "换手", scale: "规模", amplitude: "振幅" }[sortBy]}：${ranked.slice(0, 5).map(item => item.name).join("、")}`,
        data: { category: label, sortBy, etfs: ranked } };
    },

    async sector_rank(args) {
      const safeArgs = args && typeof args === "object" && !Array.isArray(args) ? args : {};
      const result = await cached(`skill:sector_strength:${JSON.stringify(safeArgs)}`, () => source("reviewSkill", "sector_strength", safeArgs));
      if (!result?.ok) throw toolError(result?.summary || "板块排行暂不可用");
      return { summary: result.summary, data: result.data };
    },

    async fundamentals(args) {
      if (typeof sources.fundamentals !== "function") throw toolError("基本面数据暂不可用");
      const security = securityArg(args);
      if (security.assetType === "etf") throw toolError("ETF 没有业绩报表，请用 etf_quote 看规模和溢价");
      const value = await cached(`fundamentals:${security.code}`, () => source("fundamentals", security.code));
      const reports = take(value?.reports, 8);
      if (!reports.length) throw toolError("没有取到这只股票的业绩报表");
      // 估值要现价：行情取不到就不算，不拿旧价凑。
      let latestPrice = null;
      try { latestPrice = finite((await quoteOf(security)).quote.latest); } catch { latestPrice = null; }
      const latest = reports[0];
      const ttm = finite(value?.ttmEps);
      const peTtm = latestPrice > 0 && ttm > 0 ? round(latestPrice / ttm) : null;
      const pb = latestPrice > 0 && finite(latest.bps) > 0 ? round(latestPrice / latest.bps) : null;
      remember(security.code, value?.name);
      return {
        summary: `${latest.label}：营收 ${latest.revenueYi ?? "--"} 亿（同比 ${latest.revenueYoyPct ?? "--"}%），净利润 ${latest.netProfitYi ?? "--"} 亿（同比 ${latest.netProfitYoyPct ?? "--"}%），ROE ${latest.roePct ?? "--"}%`,
        data: { code: security.code, name: clip(value?.name, 12), latestPrice, peTtm, pb, ttmEps: ttm, peNote: ttm !== null && ttm <= 0 ? "滚动每股收益为负，市盈率没有意义" : ttm === null ? "报表期数不够，算不出滚动市盈率" : "",
          reports: reports.map(item => ({ ...item, label: clip(item.label, 12) })), note: "报表是累计值：一季报 1–3 月，半年报 1–6 月，三季报 1–9 月，年报全年；同比是和上年同期比", source: clip(value?.source, 12) }
      };
    },

    async multi_timeframe(args) {
      const security = securityArg(args);
      let p = null;
      let bars = null;
      if (cache.has(`profile:${security.code}`)) {
        try { p = await profileOf(security); } catch { p = null; }
      }
      if (!p?.weekly) {
        const rows = await cached(`daily:${security.code}`, () => source("dailyRows", security, 120));
        bars = cleanRows(rows);
        if (bars.length < 15) throw toolError("日线不足 15 根，暂时无法合成周线多周期结构");
        p = p || buildStockProfile({ code: security.code, name: nameOf(security.code) || security.name, rows: bars });
      }
      const weekly = p?.weekly || (bars ? buildWeeklyStructure(bars, p?.alignment || "") : null);
      if (!weekly) throw toolError("周线样本不足，暂时无法判断多周期共振");
      const data = {
        code: security.code,
        name: clip(p?.name || nameOf(security.code) || security.code, 12),
        asOfDate: p?.asOfDate || bars?.at(-1)?.date || "",
        latest: p?.latest ?? (bars?.length ? round(bars.at(-1).close) : null),
        dailyAlignment: p?.alignment || "",
        dailyTrend: p?.ma ? { ma5: p.ma.ma5, ma10: p.ma.ma10, ma20: p.ma.ma20, ma60: p.ma.ma60, bias5: p.bias5, macdCross: p.macd?.cross || "", rsi14: p.rsi14 } : null,
        weekly,
        support: take(p?.support, 3),
        resistance: take(p?.resistance, 3)
      };
      return {
        summary: `${data.name} ${weekly.resonance}（${weekly.alignment}，周MACD ${weekly.macdDir || "--"}，120日分位 ${weekly.pos120Pct ?? "--"}%）`,
        data
      };
    },

    async chip_and_rr(args) {
      const security = securityArg(args);
      let p = null;
      let bars = null;
      if (cache.has(`profile:${security.code}`)) {
        try { p = await profileOf(security); } catch { p = null; }
      }
      if (!p?.chip || !p?.riskReward) {
        const rows = await cached(`daily:${security.code}`, () => source("dailyRows", security, 120));
        bars = cleanRows(rows);
        if (bars.length < 10) throw toolError("日线不足 10 根，无法测算筹码与盈亏比");
        p = p || buildStockProfile({ code: security.code, name: nameOf(security.code) || security.name, rows: bars });
      }
      const chip = p?.chip || (bars ? buildChipProfile(bars) : null);
      const riskReward = p?.riskReward || (bars ? buildRiskReward(bars, p?.support || [], p?.resistance || []) : null);
      const data = {
        code: security.code,
        name: clip(p?.name || nameOf(security.code) || security.code, 12),
        asOfDate: p?.asOfDate || bars?.at(-1)?.date || "",
        latest: p?.latest ?? (bars?.length ? round(bars.at(-1).close) : null),
        chip,
        riskReward,
        support: take(p?.support, 3),
        resistance: take(p?.resistance, 3)
      };
      const rrText = riskReward?.rrRatio !== null && riskReward?.rrRatio !== undefined ? `R:R=${riskReward.rrRatio}:1(${riskReward.rrGrade})` : "R:R待确认";
      const chipText = chip ? `套牢盘${chip.pressureLevel}(${chip.overheadPressurePct}%)，获利盘${chip.profitRatioPct}%，20日成本${chip.avwap20 ?? "--"}` : "筹码样本不足";
      return {
        summary: `${data.name} ${rrText}（止损 ${riskReward?.stopPrice ?? "--"} / 目标 ${riskReward?.target1Price ?? "--"}）；${chipText}`,
        data
      };
    },

    async peer_compare(args) {
      const security = securityArg(args);
      if (security.assetType === "etf") throw toolError("ETF 没有所属个股行业成分，请用 etf_rank 做同类 ETF 横向比较");
      const stockRowsPromise = cached(`daily:${security.code}`, () => source("dailyRows", security, 120)).catch(() => []);
      const industry = await cached(`industry:${security.code}`, async () => {
        const value = await source("industry", security.code).catch(() => "");
        return value || quoteOf(security).then(item => String(item.quote.industry || "")).catch(() => "");
      });
      if (!industry) throw toolError("没查到所属行业，暂时无法做同业对标");
      const [detail, board, stockRows, indexCharts] = await Promise.all([
        cached(`sector:${industry}`, () => source("sectorDetail", industry)).catch(() => null),
        within(cached("sector-board", () => source("sectorBoard")), 12_000),
        stockRowsPromise,
        typeof sources.indexCharts === "function" ? within(cached("index-overview", () => source("indexCharts")), 10_000) : Promise.resolve(null)
      ]);
      const members = take(detail?.constituents, 600).filter(item => /^\d{6}$/.test(String(item?.code || "")) && finite(item.changePct) !== null);
      if (!members.length) throw toolError(`行业「${industry}」成分股行情暂不可用`);
      const byChange = [...members].sort((a, b) => (b.changePct ?? -99) - (a.changePct ?? -99));
      const byAmount = [...members].filter(item => finite(item.amount) > 0).sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0));
      const selfIdx = byChange.findIndex(item => item.code === security.code);
      const selfRow = selfIdx >= 0 ? byChange[selfIdx] : null;
      const picked = [];
      const seen = new Set();
      const addPeer = (row, tag) => {
        if (!row || seen.has(row.code)) return;
        seen.add(row.code);
        picked.push({
          code: row.code,
          name: clip(row.name, 10),
          tag,
          latest: round(finite(row.latest)),
          changePct: round(finite(row.changePct)),
          amountYi: yi(finite(row.amount)),
          turnoverPct: round(finite(row.turnover)),
          limitUp: row.isLimitUp === true,
          ...(finite(row.pe) !== null ? { pe: round(row.pe, 1) } : {}),
          ...(finite(row.totalMarketCap) > 0 ? { marketCapYi: yi(row.totalMarketCap) } : {})
        });
      };
      if (selfRow) addPeer(selfRow, "目标股");
      for (const row of byChange.slice(0, 4)) addPeer(row, row.isLimitUp ? "板块涨停领涨" : "板块涨幅前排");
      for (const row of byAmount.slice(0, 4)) addPeer(row, "板块成交中军");
      const memberAvg = round(members.reduce((s, item) => s + item.changePct, 0) / members.length);
      const excessVsSectorToday = selfRow && memberAvg !== null ? round(selfRow.changePct - memberAvg) : null;
      const hs300Chart = Array.isArray(indexCharts) ? indexCharts.find(item => item?.name === "沪深300") : null;
      const rsVsHs300 = stockRows?.length && hs300Chart?.rows?.length ? buildRelativeStrength(cleanRows(stockRows), hs300Chart.rows, "沪深300") : null;
      const industries = take(board?.industries, 400).filter(row => row && finite(row?.returns?.r1 ?? row?.memberAverageReturn) !== null)
        .sort((a, b) => (finite(b.returns?.r1 ?? b.memberAverageReturn) ?? -99) - (finite(a.returns?.r1 ?? a.memberAverageReturn) ?? -99));
      const indIdx = industries.findIndex(row => row.name === industry);
      const positionTier = selfIdx < 0 ? "未知" : selfIdx < Math.max(3, Math.ceil(members.length * 0.1)) ? "板块前10%(核心前排)" : selfIdx < Math.ceil(members.length * 0.35) ? "板块中前排" : selfIdx < Math.ceil(members.length * 0.7) ? "板块中后排" : "板块后排落后";
      const data = {
        code: security.code,
        name: clip(selfRow?.name || nameOf(security.code) || security.code, 12),
        industry: clip(industry, 12),
        industryRank: indIdx >= 0 ? `${indIdx + 1}/${industries.length}` : null,
        sectorAvgChangePct: memberAvg,
        sectorLimitUps: members.filter(item => item.isLimitUp === true).length,
        selfRankInSector: selfIdx >= 0 ? `${selfIdx + 1}/${members.length}` : null,
        positionTier,
        excessVsSectorToday,
        ...(rsVsHs300 ? { rsVsHs300 } : {}),
        peers: picked.slice(0, 8)
      };
      return {
        summary: `${data.name} 在「${data.industry}」排第 ${data.selfRankInSector || "--"}（${positionTier}），相对板块均值 ${excessVsSectorToday !== null ? `${excessVsSectorToday >= 0 ? "+" : ""}${excessVsSectorToday}%` : "--"}${rsVsHs300?.rs20 !== null && rsVsHs300?.rs20 !== undefined ? `，20日相对沪深300 ${rsVsHs300.rs20 >= 0 ? "+" : ""}${rsVsHs300.rs20}%` : ""}`,
        data
      };
    },

    async fundamental_audit(args) {
      if (typeof sources.fundamentals !== "function") throw toolError("基本面数据暂不可用");
      const security = securityArg(args);
      if (security.assetType === "etf") throw toolError("ETF 没有业绩报表，请用 etf_quote 看规模和溢价");
      const [rawFund, quoteVal, rawAnn] = await Promise.all([
        cached(`fundamentals:${security.code}`, () => source("fundamentals", security.code)),
        quoteOf(security).catch(() => null),
        typeof sources.announcements === "function" ? cached(`ann:${security.code}`, () => source("announcements", security.code)).catch(() => []) : Promise.resolve([])
      ]);
      const reports = take(rawFund?.reports, 8);
      if (!reports.length) throw toolError("没有取到这只股票的业绩报表");
      const latestPrice = finite(quoteVal?.quote?.latest);
      const summarizedAnn = summarizeAnnouncements(rawAnn || [], "");
      const audit = summarizeFundamentals(rawFund, latestPrice, summarizedAnn);
      const trendSeries = reports.slice(0, 6).map(item => ({
        period: item.period, label: clip(item.label, 12),
        revenueYi: item.revenueYi, revenueYoyPct: item.revenueYoyPct,
        netProfitYi: item.netProfitYi, netProfitYoyPct: item.netProfitYoyPct,
        roePct: item.roePct, grossMarginPct: item.grossMarginPct,
        eps: item.eps, opCashPerShare: item.opCashPerShare
      }));
      remember(security.code, rawFund?.name);
      const data = {
        code: security.code,
        name: clip(rawFund?.name || nameOf(security.code) || security.code, 12),
        latestPrice,
        audit,
        recentReports: trendSeries,
        riskAnnouncements: summarizedAnn.filter(item => item.risk >= 2 || item.direction === "利空").slice(0, 4)
      };
      return {
        summary: `${data.name} 基本面评级「${audit.qualityGrade}」（${audit.label} 净利同比 ${audit.netProfitYoyPct ?? "--"}%/${audit.profitAccel}，PE ${audit.peTtm ?? "--"}，现金流${audit.cashflowQuality || "--"}）${audit.redFlags.length ? `；预警：${audit.redFlags.slice(0, 2).join("、")}` : "；未见明显财务硬伤"}`,
        data
      };
    },

    async f10_deep_profile(args) {
      if (typeof sources.f10Research !== "function") throw toolError("F10 深度投研数据暂不可用");
      const security = securityArg(args);
      if (security.assetType === "etf") throw toolError("ETF 没有公司 F10 财报，请用 etf_quote 和 etf_rank");
      const [f10, quoteVal] = await Promise.all([
        cached(`f10:${security.code}`, () => source("f10Research", security.code)),
        quoteOf(security).catch(() => null)
      ]);
      if (!f10 || (!f10.company && !f10.business && !f10.finance && !f10.forecast && !f10.industryCompare)) {
        throw toolError("未取到该股的 F10 深度投研数据");
      }
      const latestPrice = finite(quoteVal?.quote?.latest);
      const forecast = f10.forecast ? {
        ...f10.forecast,
        years: (f10.forecast.years || []).map(item => ({
          ...item,
          ...(latestPrice !== null && finite(item.eps) !== null && item.eps > 0 ? { forwardPe: round(latestPrice / item.eps, 1) } : {})
        }))
      } : null;
      const name = clip(f10.company?.name || nameOf(security.code) || security.code, 12);
      remember(security.code, name);
      const parts = [];
      if (f10.company?.industry) parts.push(f10.company.industry);
      if (f10.business?.byProduct?.length) parts.push(`主营拆解 ${f10.business.byProduct.length} 项`);
      if (f10.finance?.series?.length) parts.push(`财务 ${f10.finance.series.length} 期`);
      const nextEst = forecast?.years?.find(item => item.mark === "E");
      if (nextEst) parts.push(`${nextEst.year}E一致净利 ${nextEst.netProfitYi ?? "--"}亿${nextEst.forwardPe ? `/PE ${nextEst.forwardPe}x` : ""}`);
      if (f10.industryCompare?.valuationBenchmark?.medianPeTtm) parts.push(`行业中值PE ${f10.industryCompare.valuationBenchmark.medianPeTtm}x`);
      return {
        summary: `${name} F10全景：${parts.join(" · ") || "已读取"}`,
        data: {
          code: security.code,
          name,
          latestPrice,
          company: f10.company,
          themes: f10.themes,
          business: f10.business,
          finance: f10.finance,
          forecast,
          industryCompare: f10.industryCompare,
          source: f10.source || "东方财富F10"
        }
      };
    },

    async shareholder_and_margin(args) {
      if (typeof sources.f10Research !== "function" && typeof sources.bigTrades !== "function" && typeof sources.tape !== "function") {
        throw toolError("股东筹码与融资大单数据暂不可用");
      }
      const security = securityArg(args);
      if (security.assetType === "etf") throw toolError("ETF 没有股东户数和限售解禁，请用 etf_quote");
      const [f10, bigTrades, tape] = await Promise.all([
        typeof sources.f10Research === "function" ? cached(`f10:${security.code}`, () => source("f10Research", security.code)).catch(() => null) : Promise.resolve(null),
        typeof sources.bigTrades === "function" ? cached(`big-trades:${security.code}`, () => source("bigTrades", security)).catch(() => null) : Promise.resolve(null),
        typeof sources.tape === "function" ? cached(`tape:${security.code}`, () => source("tape", security)).catch(() => null) : Promise.resolve(null)
      ]);
      const shareholders = f10?.shareholders || null;
      const margin = f10?.margin || null;
      const rawSummary = bigTrades?.summary && typeof bigTrades.summary === "object" ? bigTrades.summary : null;
      const bigTradeSummary = rawSummary && finite(rawSummary.count) && rawSummary.count > 0
        ? {
            count: rawSummary.count,
            buyCount: finite(rawSummary.bigBuyCount) ?? 0,
            sellCount: finite(rawSummary.bigSellCount) ?? 0,
            buyWan: round((finite(rawSummary.bigBuyAmount) ?? 0) / 1e4, 1),
            sellWan: round((finite(rawSummary.bigSellAmount) ?? 0) / 1e4, 1),
            netWan: round((finite(rawSummary.netBigAmount) ?? ((finite(rawSummary.bigBuyAmount) ?? 0) - (finite(rawSummary.bigSellAmount) ?? 0))) / 1e4, 1)
          }
        : (() => {
            const tradeItems = Array.isArray(bigTrades?.items || bigTrades?.trades) ? (bigTrades.items || bigTrades.trades) : [];
            if (!tradeItems.length) return null;
            let buyAmount = 0, sellAmount = 0, buyCount = 0, sellCount = 0;
            for (const item of tradeItems) {
              const amt = finite(item?.amount) ?? (finite(item?.price) && finite(item?.volume) ? item.price * item.volume * 100 : 0);
              const side = String(item?.side || item?.direction || item?.type || "").trim();
              if (/买|外盘|^(?:b|buy|up|in|bid|bull)$/i.test(side) || /(?:^|[^a-z])(?:buy|bid|inflow)(?:[^a-z]|$)/i.test(side)) { buyAmount += amt; buyCount += 1; }
              else if (/卖|内盘|^(?:s|sell|down|out|ask|bear)$/i.test(side) || /(?:^|[^a-z])(?:sell|ask|outflow)(?:[^a-z]|$)/i.test(side)) { sellAmount += amt; sellCount += 1; }
            }
            return {
              count: tradeItems.length,
              buyCount,
              sellCount,
              buyWan: round(buyAmount / 1e4, 1),
              sellWan: round(sellAmount / 1e4, 1),
              netWan: round((buyAmount - sellAmount) / 1e4, 1)
            };
          })();
      const tapeRaw = tape ? {
        buyRatioPct: round(finite(tape.commissionRatio ?? tape.buyRatio ?? tape.bidRatio)),
        outerVol: finite(tape.outerVolume ?? tape.outerVol),
        innerVol: finite(tape.innerVolume ?? tape.innerVol)
      } : null;
      const tapeSummary = tapeRaw && (tapeRaw.buyRatioPct !== null || tapeRaw.outerVol !== null || tapeRaw.innerVol !== null) ? tapeRaw : null;
      if (!shareholders && !margin && !bigTradeSummary && !tapeSummary) {
        throw toolError("未取到股东户数、融资融券或盘口大单数据");
      }
      const name = clip(f10?.company?.name || nameOf(security.code) || security.code, 12);
      const parts = [];
      if (shareholders?.chipDispersionSummary) parts.push(clip(shareholders.chipDispersionSummary, 48));
      if (margin?.balanceYi !== null && margin?.balanceYi !== undefined) {
        const net3d = finite(margin.netBuy3dYi);
        parts.push(`融资余额 ${margin.balanceYi}亿(3日净买 ${net3d !== null ? `${net3d >= 0 ? "+" : ""}${net3d}` : "--"}亿)`);
      }
      if (shareholders?.nearTermUnlockRisk) parts.push("近半年有较大限售解禁");
      if (bigTradeSummary) parts.push(`大单${bigTradeSummary.count}笔(净${bigTradeSummary.netWan >= 0 ? "+" : ""}${bigTradeSummary.netWan}万)`);
      return {
        summary: `${name} 筹码与杠杆：${parts.join("；") || "已读取"}`,
        data: {
          code: security.code,
          name,
          shareholders,
          margin,
          bigTrades: bigTradeSummary,
          tape: tapeSummary
        }
      };
    },

    async global_markets() {
      if (typeof sources.globalMarkets !== "function") throw toolError("全球市场数据暂不可用");
      const value = await cached("global-markets", () => source("globalMarkets"));
      const quotes = take(value?.quotes, 40).filter(item => finite(item?.latest) !== null).map(item => ({
        group: clip(item.group, 6), name: clip(item.name, 16), latest: finite(item.latest), changePct: round(finite(item.changePct)), time: clip(item.time, 11)
      }));
      if (!quotes.length) throw toolError("全球市场行情暂时没取到");
      return { summary: clip(value?.summary || `取到 ${quotes.length} 个外围品种`, 110),
        data: { quotes, missing: take(value?.missing, 10), note: clip(value?.note, 90), fetchedAt: String(value?.fetchedAt || "") } };
    },

    async global_news(args) {
      if (typeof sources.globalNews !== "function") throw toolError("外围资讯暂不可用");
      const hours = intArg(args?.hours, 2, 36, 18);
      const category = ["aShareView", "foreignView", "overseasMarket", "macroPolicy", "commodity"].includes(String(args?.category)) ? String(args.category) : "";
      const value = await cached(`global-news:${hours}`, () => source("globalNews", { hours, limit: 60 }));
      const all = Array.isArray(value?.items) ? value.items : [];
      const filtered = category ? all.filter(item => item.category === category) : all;
      // 优先级：对 A 股的研判 > 外媒与机构观点 > 外围市场 > 海外宏观 > 商品；同类按时间新到旧。
      const order = { aShareView: 0, foreignView: 1, overseasMarket: 2, macroPolicy: 3, commodity: 4 };
      const picked = filtered
        .map((item, index) => ({ item, index }))
        .sort((a, b) => ((order[a.item.category] ?? 9) - (order[b.item.category] ?? 9)) || a.index - b.index)
        .slice(0, 16)
        .map(({ item }) => ({ time: clip(item.time, 11), category: clip(item.categoryLabel, 8), title: clip(item.title, 60), summary: clip(item.summary, 110), source: clip(item.source, 8) }));
      const counts = {};
      for (const item of filtered) counts[item.category] = (counts[item.category] || 0) + 1;
      const summary = picked.length
        ? `近 ${hours} 小时外围资讯 ${filtered.length} 条（A股研判 ${counts.aShareView || 0}、外媒机构 ${counts.foreignView || 0}、外围市场 ${counts.overseasMarket || 0}、海外宏观 ${counts.macroPolicy || 0}）`
        : `近 ${hours} 小时快讯里没有挑到${category ? "这一类" : ""}外围相关消息`;
      return { summary, data: { windowHours: hours, items: picked, failedSources: take(value?.failedSources, 3), note: clip(value?.note, 90) } };
    },

    async rss_news(args) {
      if (typeof sources.rssNews !== "function") throw toolError("自订资讯源暂不可用");
      const query = clip(args?.query, 30);
      const hours = intArg(args?.hours, 1, 720, 72);
      const value = await cached(`rss:${query}:${hours}`, () => source("rssNews", { query, hours, limit: 16 }));
      if (!value?.configured) throw toolError("用户还没有添加自订资讯源（在 AI 问股页的「资讯源」里添加）");
      const items = take(value.items, 16).map(item => ({ time: beijingTime(item.publishedAt) || "时间未知", title: clip(item.title, 70), summary: clip(item.summary, 120), source: clip(item.source, 12) }));
      return { summary: items.length ? `自订资讯源 ${items.length} 条${query ? `（含「${query}」）` : ""}，最新：${clip(items[0].title, 28)}` : `自订资讯源近 ${hours} 小时没有${query ? `含「${query}」的` : ""}文章`,
        data: { items, failedSources: take(value.failedSources, 5).map(name => clip(name, 12)), sources: take(value.sources, 12).map(name => clip(name, 12)) } };
    },

    async market_news(args) {
      if (typeof sources.marketNews !== "function") throw toolError("国内要闻暂不可用");
      const type = ["政策", "市场", "产业"].includes(String(args?.type)) ? String(args.type) : "";
      const top = intArg(args?.top, 4, 20, 12);
      const value = await cached("market-news", () => source("marketNews"));
      const items = (Array.isArray(value?.items) ? value.items : [])
        .filter(item => item && (type ? item.eventType === type : ["政策", "市场", "产业"].includes(item.eventType) || Number(item.importanceScore) >= 60))
        .sort((a, b) => (Number(b.importanceScore) || 0) - (Number(a.importanceScore) || 0) || String(b.publishedAt || "").localeCompare(String(a.publishedAt || "")))
        .slice(0, top)
        .map(item => ({ time: beijingTime(item.publishedAt || item.time), type: clip(item.eventType, 4), title: clip(item.title, 60), summary: clip(item.summary, 90),
          direction: DIRECTION_LABEL[item.direction] || clip(item.direction, 6), importance: finite(Number(item.importanceScore)) }));
      return { summary: items.length ? `国内要闻 ${items.length} 条，最重要：${clip(items[0].title, 30)}` : "最近快讯里没有挑到重要的政策或市场要闻", data: { type: type || "全部", items } };
    },

    limit_reasons: args => reviewSkillTool("limit_reasons", { top: intArg(args?.top, 4, 20, 12) }, "涨停原因"),
    ladder: () => reviewSkillTool("ladder", {}, "连板梯队"),
    broken_boards: () => reviewSkillTool("broken_boards", {}, "炸板与跌停"),
    hot_stocks: args => reviewSkillTool("hot_stocks", { period: args?.period === "hour" ? "hour" : "day" }, "热股榜"),
    dragon_tiger: () => reviewSkillTool("dragon_tiger", {}, "龙虎榜"),
    anomalies: args => reviewSkillTool("anomalies", { top: intArg(args?.top, 4, 20, 12) }, "异动解读"),

    async market_fund_flow(args) {
      if (typeof sources.marketFundFlow !== "function") throw toolError("市场资金流向暂不可用");
      const rawScope = String(args?.scope || "industry").trim().toLowerCase();
      const scope = ["industry", "concept", "stock"].includes(rawScope) ? rawScope : "industry";
      const scopeLabel = scope === "concept" ? "概念" : scope === "stock" ? "个股" : "行业";
      const snap = await cached(`market-fund-flow:${scope}`, () => source("marketFundFlow", { scope }));
      if (!snap || (!snap.market && !(snap.inflows?.length) && !(snap.outflows?.length))) {
        throw toolError("同花顺市场资金流向暂时没取到");
      }
      const m = snap.market;
      const marketSummary = m ? {
        name: clip(m.name || "同花顺全A", 12),
        updateTime: clip(m.updateTime || "", 16),
        totalAmountYi: yi(finite(m.totalAmount)),
        mainInflowYi: yi(finite(m.mainInflow)),
        mainOutflowYi: yi(finite(m.mainOutflow)),
        mainNetYi: yi(finite(m.mainNet)),
        mainInflowRatioPct: round(finite(m.mainInflowRatio), 1),
        tiers: take(m.tiers, 4).map(t => ({
          id: t.id,
          label: clip(t.label, 8),
          inflowYi: yi(finite(t.inflow)),
          outflowYi: yi(finite(t.outflow)),
          netYi: yi(finite(t.net))
        }))
      } : null;
      const mapRow = row => ({
        code: String(row.code || ""),
        name: clip(row.name, 14),
        changePct: round(finite(row.changePct)),
        inflowYi: yi(finite(row.inflow)),
        outflowYi: yi(finite(row.outflow)),
        netInflowYi: yi(finite(row.netInflow)),
        ...(row.leaderName && scope !== "stock" ? { leader: `${clip(row.leaderName, 10)}(${finite(row.leaderChangePct) !== null ? `${row.leaderChangePct > 0 ? "+" : ""}${round(row.leaderChangePct)}%` : "--"})` } : {}),
        ...(scope === "stock" && finite(row.latest) !== null ? { latest: round(row.latest) } : {})
      });
      const inflows = take(snap.inflows, 8).map(mapRow);
      const outflows = take(snap.outflows, 8).map(mapRow);
      const parts = [];
      if (marketSummary?.mainNetYi !== null && marketSummary?.mainNetYi !== undefined) {
        parts.push(`全A主力净流 ${marketSummary.mainNetYi >= 0 ? "+" : ""}${marketSummary.mainNetYi}亿`);
      }
      if (inflows.length) {
        parts.push(`${scopeLabel}净流入前3：${inflows.slice(0, 3).map(i => `${i.name}(${i.netInflowYi !== null ? `${i.netInflowYi >= 0 ? "+" : ""}${i.netInflowYi}亿` : "--"})`).join("、")}`);
      }
      if (outflows.length) {
        parts.push(`净流出前3：${outflows.slice(0, 3).map(i => `${i.name}(${i.netInflowYi !== null ? `${i.netInflowYi}亿` : "--"})`).join("、")}`);
      }
      return {
        summary: `同花顺资金流向：${parts.join("；") || "已读取"}`,
        data: {
          scope,
          source: clip(snap.source || "同花顺资金流向", 20),
          fetchedAt: snap.fetchedAt || "",
          market: marketSummary,
          inflows,
          outflows
        }
      };
    },

    async my_portfolio(args) {
      if (typeof sources.myPortfolio !== "function") throw toolError("本机持仓与自选上下文暂不可用");
      const code = String(args?.code || "").match(/\d{6}/)?.[0] || "";
      const raw = await source("myPortfolio", code);
      if (!raw || raw.ok === false) throw toolError(raw?.summary || "本机持仓与自选上下文暂不可用");
      const rawHoldings = Array.isArray(raw.holdings) ? raw.holdings : [];
      const totalCost = rawHoldings.reduce((sum, item) => {
        const shares = strictNum(item?.shares);
        const cost = strictNum(item?.costPrice);
        return shares !== null && shares > 0 && cost !== null && cost > 0 ? sum + shares * cost : sum;
      }, 0);
      const allHoldings = take(rawHoldings, 40).filter(item => /^\d{6}$/.test(String(item?.code || ""))).map(item => {
        const shares = strictNum(item?.shares);
        const rawCost = strictNum(item?.costPrice);
        const costDigits = /^(?:5\d{5}|15\d{4}|16\d{4}|18[04]\d{3}|11[0138]\d{3}|12[35678]\d{3})$/.test(String(item.code)) ? 3 : 2;
        const costPrice = rawCost !== null && rawCost > 0 ? round(rawCost, costDigits) : null;
        const explicitWeight = strictNum(item?.weightPct);
        const weightPct = explicitWeight !== null && explicitWeight > 0 ? round(explicitWeight, 1)
          : totalCost > 0 && shares !== null && shares > 0 && costPrice !== null && costPrice > 0 ? round((shares * costPrice / totalCost) * 100, 1) : null;
        remember(item.code, item.name);
        return {
          code: String(item.code),
          name: clip(item.name || nameOf(String(item.code)) || item.code, 12),
          costPrice,
          weightPct,
          note: clip(item.note || "", 60)
        };
      });
      const allWatchlist = take(raw.watchlist, 60).filter(item => /^\d{6}$/.test(String(item?.code || ""))).map(item => {
        remember(item.code, item.name);
        return {
          code: String(item.code),
          name: clip(item.name || nameOf(String(item.code)) || item.code, 12),
          favorite: item.favorite === true,
          daysSinceLimit: finite(item.daysSinceLimit ?? item.tradingDaysSince)
        };
      });
      const allCustom = take(raw.aiCustomStocks, 40).map(item => {
        const itemCode = String(typeof item === "string" ? item : item?.code || "");
        const itemName = typeof item === "object" && item?.name ? item.name : nameOf(itemCode) || itemCode;
        if (/^\d{6}$/.test(itemCode)) remember(itemCode, itemName);
        return /^\d{6}$/.test(itemCode) ? { code: itemCode, name: clip(itemName, 12) } : null;
      }).filter(Boolean);
      const holdings = code ? allHoldings.filter(item => item.code === code) : allHoldings;
      const watchlist = code ? allWatchlist.filter(item => item.code === code) : allWatchlist;
      const aiCustomStocks = code ? allCustom.filter(item => item.code === code) : allCustom;
      const data = {
        ...(code ? {
          code,
          isHolding: holdings.length > 0,
          holding: holdings[0] || null,
          inWatchlist: watchlist.length > 0,
          watchlistItem: watchlist[0] || null,
          inAiCustomStocks: aiCustomStocks.length > 0
        } : {}),
        holdings,
        watchlist,
        aiCustomStocks
      };
      const defaultSummary = code
        ? (holdings[0]
          ? `持仓 ${holdings[0].name}(${code}) 成本 ${holdings[0].costPrice ?? "--"}（权重 ${holdings[0].weightPct ?? "--"}%）${watchlist.length ? "，在自选池" : ""}${aiCustomStocks.length ? "，在AI选股池" : ""}`
          : watchlist[0] || aiCustomStocks[0]
            ? `${(watchlist[0] || aiCustomStocks[0]).name}(${code}) 未持仓${watchlist[0] ? `，在自选池${watchlist[0].favorite ? "(星标)" : ""}` : ""}${aiCustomStocks.length ? "，在AI选股池" : ""}`
            : `${code} 当前不在本机持仓、自选或AI选股池中`)
        : `持仓 ${holdings.length} 只${holdings.length ? `（${holdings.slice(0, 3).map(h => `${h.name} 成本${h.costPrice ?? "--"}`).join("、")}）` : ""}，自选 ${watchlist.length} 只，AI选股池 ${aiCustomStocks.length} 只`;
      return { summary: clip(raw.summary || defaultSummary, 110), data };
    },

    async get_my_t_context(args) {
      if (typeof sources.myTContext !== "function") throw toolError("本机做T助手上下文暂不可用");
      const rawCode = String(args?.code || "").trim();
      const code = rawCode ? securityOf(rawCode).code : "";
      const raw = await source("myTContext", code);
      const list = Array.isArray(raw?.items) ? raw.items : [];
      const sanitized = list
        .filter(item => !code || String(item?.code || "") === code)
        .slice(0, 12)
        .map(item => ({
          code: String(item.code || ""),
          name: clip(item.name || item.code, 10),
          style: clip(item.style, 10) || "均衡",
          costPrice: finite(item.costPrice) && item.costPrice > 0 ? round(item.costPrice, 3) : null,
          sellableRatioPct: finite(item.sellableRatioPct),
          minSpreadPct: finite(item.minSpreadPct),
          roundsToday: intArg(item.roundsToday, 0, 20, 0),
          realizedToday: round(finite(item.realizedToday), 2),
          openT: item.openT ? { kind: clip(item.openT.kind, 10), time: clip(item.openT.time, 8), price: round(finite(item.openT.price), 3) } : null,
          suitability: clip(item.suitability, 16) || ""
        }));
      const summary = code
        ? (sanitized[0]
          ? `${sanitized[0].name}(${code}) 做T参数：${sanitized[0].style}、成本 ${sanitized[0].costPrice ?? "--"}、可卖比例 ${sanitized[0].sellableRatioPct ?? "--"}%、今日完成 ${sanitized[0].roundsToday} 次${sanitized[0].openT ? `（进行中：${sanitized[0].openT.kind === "reverse" ? "倒T" : "正T"}）` : ""}`
          : `${code} 当前不在做T助手跟踪池中`)
        : `做T助手跟踪 ${sanitized.length} 只股票${sanitized.length ? `（${sanitized.slice(0, 3).map(item => item.name).join("、")}）` : ""}`;
      return { summary: clip(summary, 110), data: { focusCode: code || null, items: sanitized, updatedAt: clip(raw?.updatedAt, 24) } };
    },

    async get_my_plans_and_notes(args) {
      if (typeof sources.myPlansAndNotes !== "function") throw toolError("本机计划与随心记暂不可用");
      const rawCode = String(args?.code || "").trim();
      const code = rawCode ? securityOf(rawCode).code : "";
      const raw = await source("myPlansAndNotes", code);
      const matches = itemCode => !code || String(itemCode || "") === code;
      const plans = take(raw?.plans, 20).filter(item => matches(item?.code)).slice(0, 10).map(item => ({
        code: String(item.code || ""),
        name: clip(item.name || item.code, 10),
        strategyName: clip(item.strategyName, 20),
        entryType: clip(item.entryType, 18),
        stopPrice: round(finite(item.stopPrice), 3),
        targetPrice: round(finite(item.targetPrice), 3),
        savedAt: clip(item.savedAt, 10),
        status: clip(item.status, 12)
      }));
      const paperPositions = take(raw?.paperPositions, 16).filter(item => matches(item?.code)).slice(0, 8).map(item => ({
        code: String(item.code || ""),
        name: clip(item.name || item.code, 10),
        entryPrice: round(finite(item.entryPrice), 3),
        stopPrice: round(finite(item.stopPrice), 3),
        takePrice: round(finite(item.takePrice), 3),
        holdingBars: intArg(item.holdingBars, 0, 500, 0)
      }));
      const notes = take(raw?.notes, 20).filter(item => !code || String(item?.code || "") === code).slice(0, 10).map(item => ({
        code: String(item.code || ""),
        text: clip(item.text, 60),
        when: clip(item.when, 16),
        condition: clip(item.condition, 24),
        status: clip(item.status, 12)
      }));
      const summary = code
        ? `${code} 相关：计划 ${plans.length} 条、模拟仓 ${paperPositions.length} 笔、随心记 ${notes.length} 条`
        : `本机已保存计划 ${plans.length} 条、模拟在途 ${paperPositions.length} 笔、随心记 ${notes.length} 条`;
      return { summary: clip(summary, 110), data: { focusCode: code || null, plans, paperPositions, notes } };
    },

    async get_my_recent_reviews(args) {
      if (typeof sources.myRecentReviews !== "function") throw toolError("本机近期复盘记录暂不可用");
      const count = intArg(args?.count, 1, 5, 3);
      const raw = await source("myRecentReviews", count);
      const reviews = take(raw?.reviews, 5).map(item => ({
        asOfDate: clip(item.asOfDate, 10),
        headline: clip(item.headline, 60),
        cyclePhase: clip(item.cyclePhase, 12),
        softwareRegime: clip(item.softwareRegime, 16),
        posture: clip(item.posture, 30),
        focus: take(item.focus, 4).map(f => clip(f, 18)),
        avoid: take(item.avoid, 4).map(f => clip(f, 18)),
        lookbackHitRatePct: finite(item.lookbackHitRatePct),
        lookbackLessons: take(item.lookbackLessons, 3).map(l => clip(l, 60))
      }));
      const summary = reviews.length
        ? `最近 ${reviews.length} 期复盘（最新 ${reviews[0].asOfDate} ${reviews[0].cyclePhase || "--"}）：${clip(reviews[0].headline, 36)}`
        : "本机还没有已保存的 AI 大盘复盘记录";
      return { summary: clip(summary, 110), data: { reviews } };
    }
  };

  /** 执行一个工具；失败时返回错误说明（让 AI 知道这条数据拿不到）。 */
  function runTool(id, rawArgs = {}, { signal } = {}) {
    const tool = TOOL_BY_ID.get(id);
    const args = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? rawArgs : {};
    if (!tool) return Promise.resolve({ tool: String(id).slice(0, 30), name: String(id).slice(0, 30), ok: false, summary: "没有这个工具", data: null, args });
    const limit = id === "diagnosis" || id === "strategies" ? slowToolTimeoutMs : toolTimeoutMs;
    const task = runtime.run("single", `tool:${++sequence}`, { signal, timeoutMs: limit }, async () => {
      runtime.checkpoint();
      const value = await run[id](args);
      runtime.checkpoint();
      return value;
    });
    const result = task.then(value => ({ tool: id, name: tool.name, ok: true, summary: clip(value.summary, 110), data: value.data, args }), error => {
      if (signal?.aborted) throw signal.reason ?? error;
      const message = error?.code === "JOB_TIMEOUT" ? `${tool.name}超过 ${Math.round(limit / 1000)} 秒没返回` : String(error?.message || error).replace(/^\[[A-Z_]+\]\s*/, "");
      return { tool: id, name: tool.name, ok: false, summary: clip(message, 110), data: null, args };
    });
    Object.defineProperty(result, "drained", { value: task.drained });
    return result;
  }

  return { catalog: TOOLS, runTool, remember, shutdown: reason => runtime.shutdown(reason) };
}

module.exports = { createStockAgentTools, toolCatalogText, securityOf, STOCK_AGENT_TOOLS: TOOLS, PERSONAL_TOOL_IDS };
