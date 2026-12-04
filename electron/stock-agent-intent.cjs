"use strict";

/**
 * AI 问股「问题意图识别与按需取数」：
 *   - 职责只有两件：
 *     1. 按用户提问精准预取最相关的实盘数据（问短线只拉分时/涨停龙虎榜/情绪/板块/短线筹码，
 *        问基本面拉 F10/财报/估值/同业，问做T拉分时与近几日K线，简单追问不重复拉数）；
 *     2. 避免窄问题被误送进 4 席全面研报圆桌。
 *   - 绝不规定死板的小标题、固定分节或「四选一」填表模板——把组织回答、表达节奏和深度判断真正交给 AI 模型。
 */

const COMPREHENSIVE_SKILL_IDS = new Set(["expert_roundtable", "nine_dim_deep_research", "bull_bear_debate"]);

const COMPREHENSIVE_RE =
  /全面分析|深度研报|深度分析|专家圆桌|圆桌会诊|多空辩论|一页纸|综合分析|综合评估|全景分析|全面拆解|深度拆解|全面研究|深度研究/;
const EXPLICIT_DIMENSION_RE =
  /短线|超短|做\s*t|正\s*t|倒\s*t|技术面|基本面|财报|业绩|估值|消息面|公告|利好|利空|持仓|套牢|解套|同业|同行|板块地位|主力|资金流|出货|洗盘|吸筹|大单|融资|解禁|高开|低开|竞价|能追|换手|见顶|目标价|全面|深度|圆桌|多空辩论/i;
const PINPOINT_FOLLOWUP_RE =
  /^(?:那|那么|如果|请问|顺便|还有|另外)?[^，。？！]{0,20}(?:是多少|在哪|在哪里|几倍|多少(?:合适)?|有没有|算高吗|算低吗|怎么处理|怎么办|为什么|什么意思)[？?]?$/;

const INTRADAY_T_RE =
  /做\s*t|正\s*t|倒\s*t|日内回转|高抛低吸|(?:分时|日内).*(?:高抛|低吸|做差价|差价)/i;
const HOLDING_RE =
  /我持有|持仓|成本价?|被套|套牢|解套|浮盈|浮亏|加仓还是|减仓还是|该不该卖|卖不卖|割肉|清仓|止损还是|还能拿吗|继续拿吗|拿着还是|该走了吗|要不要卖/;
const FUND_FLOW_RE =
  /主力(?:资金|出货|洗盘|吸筹|流向|净流|动向|在出货|在买|在卖)|资金流向|资金流出|资金流入|大单|出货|洗盘|吸筹|筹码派发|融资净买|融资盘|杠杆资金|盘口资金/;
const SHORT_TERM_RE =
  /短线|超短|打板|连板|接力|首板|二板|反包|弱转强|涨停|炸板|龙虎榜|游资|热股|人气|短炒|短打|快进快出|情绪地位|明天|明日|次日|明后天|这几天怎么|高开|低开|集合竞价|竞价|能追吗|追高|追不追|分时.*(?:承接|怎么看|走势|强弱)/;
const NEWS_CATALYST_RE =
  /消息面|公告|资讯|新闻|利好|利空|催化|为什么(?:突然|大)?涨|为什么(?:突然|大)?跌|大涨原因|大跌原因|怎么突然|发生了什么|有什么消息|减持|增持|回购|重组|立案|问询函/;
const PEER_SECTOR_RE =
  /同业|同行|同板块|板块地位|板块里|排第几|横向对标|和龙头比|还是买|选哪只|谁更强|板块强不强|是不是龙头|(?:和|跟|与)[^，。？！]{1,12}(?:比|对比|相比)/;
const FUNDAMENTAL_RE =
  /基本面|财报|业绩|年报|季报|中报|营收|净利|扣非|roe|毛利率|现金流|负债率|估值|市盈率|市净率|\bpe\b|\bpb\b|\bpeg\b|贵不贵|便宜吗|高估|低估|主营业务|商业模式|护城河|中长线|长线|价值投资|安全边际|财务排雷|股东户数|解禁/i;
const TECHNICAL_RE =
  /技术面|均线|macd|rsi|kdj|布林|k线|形态|支撑位?|压力位?|阻力位?|筹码|套牢盘|avwap|赔率|盈亏比|量价|放量|缩量|背离|多周期|周线|趋势|破位|突破|回踩|缠论|波浪|策略信号|打分框架|见顶|见底|换手率?/i;

const MARKET_SENTIMENT_RE = /情绪周期|短线情绪|连板|涨停|炸板|冰点|退潮|高潮|封板率|接力/;
const MARKET_MAINLINE_RE = /主线|题材|热点板块|板块轮动|资金流向|最强板块|钱往哪|资金往哪|领涨板块|买什么板块|主力流向|北向资金|大盘资金|市场资金/;
const MARKET_STYLE_RE = /风格切换|大小盘|大盘股.*小盘股|小盘股.*大盘股|成长.*价值|价值.*成长|挑\s*etf|主题\s*etf/i;
const MARKET_GLOBAL_RE = /外围|美股|纳指|道指|标普|日经|韩股|韩国|港股|恒生|恒指|A50|人民币|汇率|外资|彭博|路透|外媒/i;

function classifyQuestionIntent({ question = "", focus = null, marketIntent = false, skills = [], isFollowUp = false } = {}) {
  const q = String(question || "").trim();
  const hasComprehensiveSkill = Array.isArray(skills) && skills.some(s => COMPREHENSIVE_SKILL_IDS.has(s?.id));
  const explicitComprehensive = COMPREHENSIVE_RE.test(q);
  const kind = focus?.kind || (focus ? "stock" : marketIntent ? "market" : "stock");

  if (kind === "etf") {
    if (INTRADAY_T_RE.test(q)) {
      return { id: "intraday_t", label: "ETF 分时做T", forceSinglePass: true, targetKind: "etf", isExplicitComprehensive: false };
    }
    if (isFollowUp && PINPOINT_FOLLOWUP_RE.test(q) && !explicitComprehensive) {
      return { id: "focused_qa", label: "追问", forceSinglePass: true, targetKind: "etf", isExplicitComprehensive: false };
    }
    return { id: "etf_analysis", label: "ETF 研判", forceSinglePass: true, targetKind: "etf", isExplicitComprehensive: explicitComprehensive };
  }

  if (kind === "sector") {
    if (isFollowUp && !explicitComprehensive && !/生命周期|全面|圆桌/.test(q) && PINPOINT_FOLLOWUP_RE.test(q)) {
      return { id: "focused_qa", label: "追问", forceSinglePass: true, targetKind: "sector", isExplicitComprehensive: false };
    }
    const isDeepSector = explicitComprehensive || /生命周期|龙头分层/.test(q);
    return {
      id: "sector_analysis",
      label: isDeepSector ? "板块深度研判" : "板块分析",
      forceSinglePass: !isDeepSector,
      targetKind: "sector",
      isExplicitComprehensive: isDeepSector
    };
  }

  if (kind === "market") {
    if (explicitComprehensive || /大盘专家圆桌/.test(q)) {
      return { id: "market_comprehensive", label: "大盘深度研判", forceSinglePass: false, targetKind: "market", isExplicitComprehensive: true };
    }
    if (isFollowUp && PINPOINT_FOLLOWUP_RE.test(q) && !EXPLICIT_DIMENSION_RE.test(q)) {
      return { id: "focused_qa", label: "追问", forceSinglePass: true, targetKind: "market", isExplicitComprehensive: false };
    }
    const hasGlobal = MARKET_GLOBAL_RE.test(q);
    const hasSentiment = MARKET_SENTIMENT_RE.test(q);
    const hasMainline = MARKET_MAINLINE_RE.test(q);
    const hasStyle = MARKET_STYLE_RE.test(q);
    if (hasStyle && !hasGlobal && !hasSentiment) {
      return { id: "market_style", label: "风格与 ETF", forceSinglePass: true, targetKind: "market", isExplicitComprehensive: false };
    }
    if (hasSentiment && !hasGlobal && !/大盘怎么走|明天大盘|今天大盘/.test(q)) {
      return { id: "market_sentiment", label: "短线情绪", forceSinglePass: true, targetKind: "market", isExplicitComprehensive: false };
    }
    if (hasMainline && !hasGlobal && !/大盘怎么走|明天大盘|今天大盘/.test(q)) {
      return { id: "market_mainline", label: "主线轮动", forceSinglePass: true, targetKind: "market", isExplicitComprehensive: false };
    }
    if (hasGlobal && !hasSentiment && !/大盘专家圆桌/.test(q)) {
      return { id: "market_global", label: "外围联动", forceSinglePass: true, targetKind: "market", isExplicitComprehensive: false };
    }
    return { id: "market_comprehensive", label: "大盘研判", forceSinglePass: false, targetKind: "market", isExplicitComprehensive: false };
  }

  if (explicitComprehensive) {
    return { id: "comprehensive", label: "全面分析", forceSinglePass: false, targetKind: "stock", isExplicitComprehensive: true };
  }

  if (isFollowUp && PINPOINT_FOLLOWUP_RE.test(q) && !EXPLICIT_DIMENSION_RE.test(q)) {
    return { id: "focused_qa", label: "追问", forceSinglePass: true, targetKind: "stock", isExplicitComprehensive: false };
  }

  if (INTRADAY_T_RE.test(q)) {
    return { id: "intraday_t", label: "分时做T", forceSinglePass: true, targetKind: "stock", isExplicitComprehensive: false };
  }
  if (HOLDING_RE.test(q)) {
    return { id: "holding", label: "持仓诊断", forceSinglePass: true, targetKind: "stock", isExplicitComprehensive: false };
  }
  if (FUND_FLOW_RE.test(q)) {
    return { id: "fund_flow", label: "资金筹码", forceSinglePass: true, targetKind: "stock", isExplicitComprehensive: false };
  }
  if (SHORT_TERM_RE.test(q)) {
    return { id: "short_term", label: "短线分析", forceSinglePass: true, targetKind: "stock", isExplicitComprehensive: false };
  }
  if (NEWS_CATALYST_RE.test(q)) {
    return { id: "news_catalyst", label: "消息面", forceSinglePass: true, targetKind: "stock", isExplicitComprehensive: false };
  }
  if (PEER_SECTOR_RE.test(q)) {
    return { id: "peer_sector", label: "同业对标", forceSinglePass: true, targetKind: "stock", isExplicitComprehensive: false };
  }
  if (FUNDAMENTAL_RE.test(q)) {
    return { id: "fundamental", label: "基本面估值", forceSinglePass: true, targetKind: "stock", isExplicitComprehensive: false };
  }
  if (TECHNICAL_RE.test(q)) {
    return { id: "technical", label: "技术筹码", forceSinglePass: true, targetKind: "stock", isExplicitComprehensive: false };
  }

  if (hasComprehensiveSkill && !isFollowUp) {
    return { id: "comprehensive", label: "全面分析", forceSinglePass: false, targetKind: "stock", isExplicitComprehensive: true };
  }

  if (isFollowUp) {
    return { id: "focused_qa", label: "追问", forceSinglePass: true, targetKind: "stock", isExplicitComprehensive: false };
  }

  return { id: "general_eval", label: "个股研判", forceSinglePass: false, targetKind: "stock", isExplicitComprehensive: false };
}

/** 根据问题意图精准预取真正需要的实时数据（不把无关 F10 财报硬塞给短线/做T 问题；AI 自己依然可以随时按需调任意其他工具）。 */
function intentPrefetchCalls({
  focus,
  intent,
  analysisMode = "quick",
  allowPersonalContext = false,
  hasUserContext = false,
  basePrefetchTools = [],
  deepExtraTools = [],
  roundtableExtraTools = [],
  marketPrefetch = []
}) {
  if (!focus) return [];
  const code = focus.code || "";
  const id = intent?.id || "";

  if (focus.kind === "market") {
    if (id === "market_sentiment") {
      return [
        { tool: "market", args: {} },
        { tool: "limit_reasons", args: { top: 12 } },
        { tool: "ladder", args: {} },
        { tool: "broken_boards", args: {} },
        { tool: "hot_stocks", args: {} },
        { tool: "dragon_tiger", args: {} },
        { tool: "index_overview", args: {} }
      ];
    }
    if (id === "market_mainline") {
      return [
        { tool: "market_fund_flow", args: { scope: "industry" } },
        { tool: "sector_rank", args: { kind: "industry", sortBy: "change", top: 12 } },
        { tool: "market", args: {} },
        { tool: "limit_reasons", args: { top: 12 } },
        { tool: "hot_stocks", args: {} },
        { tool: "dragon_tiger", args: {} },
        { tool: "market_news", args: {} }
      ];
    }
    if (id === "market_style") {
      return [
        { tool: "index_overview", args: {} },
        { tool: "sector_rank", args: { kind: "industry", sortBy: "change", top: 10 } },
        { tool: "etf_rank", args: { category: "行业主题", sortBy: "change", top: 10 } },
        { tool: "market", args: {} }
      ];
    }
    if (id === "market_global") {
      return [
        { tool: "global_markets", args: {} },
        { tool: "global_news", args: {} },
        { tool: "index_overview", args: {} },
        { tool: "market_news", args: {} },
        { tool: "market", args: {} }
      ];
    }
    const base = marketPrefetch.map(call => ({ tool: call.tool, args: { ...call.args } }));
    if (analysisMode !== "roundtable" || !intent?.isExplicitComprehensive) return base;
    return [
      ...base,
      { tool: "market_fund_flow", args: { scope: "industry" } },
      { tool: "limit_reasons", args: { top: 12 } },
      { tool: "ladder", args: {} },
      { tool: "broken_boards", args: {} },
      { tool: "dragon_tiger", args: {} },
      { tool: "hot_stocks", args: {} }
    ];
  }

  if (focus.kind === "sector") {
    const base = [{ tool: "sector_detail", args: { name: focus.name } }, { tool: "market", args: {} }];
    if (analysisMode !== "roundtable" && !intent?.isExplicitComprehensive) return base;
    return [
      ...base,
      { tool: "sector_rank", args: { kind: "industry", sortBy: "change", top: 10 } },
      { tool: "limit_reasons", args: { top: 12 } },
      { tool: "ladder", args: {} },
      { tool: "broken_boards", args: {} },
      { tool: "dragon_tiger", args: {} },
      { tool: "hot_stocks", args: {} },
      { tool: "index_overview", args: {} },
      { tool: "global_markets", args: {} },
      { tool: "global_news", args: {} },
      { tool: "market_news", args: {} }
    ];
  }

  if (focus.kind === "etf") {
    if (id === "intraday_t") {
      return [
        { tool: "etf_quote", args: { code } },
        { tool: "intraday", args: { code } },
        { tool: "kline", args: { code, days: 10 } }
      ];
    }
    return [
      { tool: "etf_quote", args: { code } },
      { tool: "kline", args: { code, days: 30 } },
      { tool: "index_overview", args: {} }
    ];
  }

  if (id === "focused_qa") return [];

  if (id === "fund_flow") {
    return [
      { tool: "quote", args: { code } },
      { tool: "intraday", args: { code } },
      { tool: "shareholder_and_margin", args: { code } },
      { tool: "chip_and_rr", args: { code } },
      { tool: "limit_status", args: { code } },
      { tool: "sector", args: { code } }
    ];
  }

  if (id === "short_term") {
    return [
      { tool: "quote", args: { code } },
      { tool: "profile", args: { code } },
      { tool: "intraday", args: { code } },
      { tool: "limit_status", args: { code } },
      { tool: "sector", args: { code } },
      { tool: "chip_and_rr", args: { code } },
      { tool: "market", args: {} },
      { tool: "kline", args: { code, days: 20 } },
      { tool: "announcements", args: { code } }
    ];
  }

  if (id === "intraday_t") {
    return [
      { tool: "quote", args: { code } },
      { tool: "intraday", args: { code } },
      { tool: "kline", args: { code, days: 10 } },
      { tool: "chip_and_rr", args: { code } },
      ...(allowPersonalContext
        ? [{ tool: "get_my_t_context", args: { code } }, { tool: "my_portfolio", args: { code } }]
        : [])
    ];
  }

  if (id === "holding") {
    return [
      { tool: "quote", args: { code } },
      { tool: "profile", args: { code } },
      { tool: "multi_timeframe", args: { code } },
      { tool: "chip_and_rr", args: { code } },
      { tool: "intraday", args: { code } },
      { tool: "sector", args: { code } },
      { tool: "announcements", args: { code } },
      ...(allowPersonalContext
        ? [
            { tool: "my_portfolio", args: { code } },
            { tool: "get_my_t_context", args: { code } },
            { tool: "get_my_plans_and_notes", args: { code } }
          ]
        : [])
    ];
  }

  if (id === "technical") {
    return [
      { tool: "quote", args: { code } },
      { tool: "profile", args: { code } },
      { tool: "multi_timeframe", args: { code } },
      { tool: "chip_and_rr", args: { code } },
      { tool: "kline", args: { code, days: 40 } },
      { tool: "intraday", args: { code } },
      { tool: "strategies", args: { code } },
      { tool: "diagnosis", args: { code } }
    ];
  }

  if (id === "fundamental") {
    return [
      { tool: "quote", args: { code } },
      { tool: "f10_deep_profile", args: { code } },
      { tool: "fundamental_audit", args: { code } },
      { tool: "peer_compare", args: { code } },
      { tool: "shareholder_and_margin", args: { code } },
      { tool: "announcements", args: { code } }
    ];
  }

  if (id === "news_catalyst") {
    return [
      { tool: "quote", args: { code } },
      { tool: "announcements", args: { code } },
      { tool: "news", args: { code } },
      { tool: "limit_status", args: { code } },
      { tool: "sector", args: { code } },
      { tool: "intraday", args: { code } },
      { tool: "market_news", args: {} },
      { tool: "anomalies", args: { top: 12 } }
    ];
  }

  if (id === "peer_sector") {
    return [
      { tool: "quote", args: { code } },
      { tool: "sector", args: { code } },
      { tool: "peer_compare", args: { code } },
      { tool: "sector_rank", args: { kind: "industry", sortBy: "change", top: 10 } },
      { tool: "limit_status", args: { code } },
      { tool: "fundamental_audit", args: { code } },
      { tool: "f10_deep_profile", args: { code } }
    ];
  }

  const base = basePrefetchTools.map(tool => ({ tool, args: { code } }));
  if (id === "comprehensive") {
    if (analysisMode === "roundtable") {
      const extra = roundtableExtraTools.map(tool => ({
        tool,
        args: tool === "index_overview" || tool === "market" ? {} : { code }
      }));
      const personal = allowPersonalContext && hasUserContext
        ? [{ tool: "my_portfolio", args: { code } }, { tool: "get_my_plans_and_notes", args: {} }]
        : [];
      return [...base, ...extra, ...personal];
    }
    if (analysisMode === "deep") {
      const extra = deepExtraTools.map(tool => ({ tool, args: tool === "index_overview" ? {} : { code } }));
      return [...base, ...extra];
    }
    return base;
  }
  // 普通日常一问（general_eval，如「能不能买」「怎么操作」「还会涨吗」）：即使档位在 deep/roundtable，也只给精简核心包，绝不硬塞 18 路 F10 财报；模型需要更多数据时可自己调工具。
  if (analysisMode === "deep" || analysisMode === "roundtable") {
    return [
      { tool: "quote", args: { code } },
      { tool: "profile", args: { code } },
      { tool: "intraday", args: { code } },
      { tool: "chip_and_rr", args: { code } },
      { tool: "sector", args: { code } },
      { tool: "announcements", args: { code } }
    ];
  }
  return base;
}

/**
 * 极轻量的场景侧重提示（只提醒关注方向，绝不规定固定标题、编号或填表模板，完全由 AI 模型自主组织表达）。
 */
function buildIntentFocusHint(intent) {
  const id = intent?.id || "";
  if (id === "fund_flow") return "用户本轮关注主力资金、大单、筹码或出货/吸筹动向：请聚焦大单买卖、盘口资金、融资净买入、股东户数变化和量价筹码直接作答，不必展开无关的历史财报。";
  if (id === "short_term") return "用户本轮问的是短线节奏：请聚焦短线资金博弈、情绪与板块身位、分时承接和短期量价，用自然精炼的方式直接讲透未来几天的机会与风险，不必展开长篇历史财报或远期估值。";
  if (id === "intraday_t") return "用户本轮问的是日内/次日做T：请直接围绕分时均价线、振幅空间、高抛低吸参考价和停手条件作答，不必扯无关的财报估值。";
  if (id === "holding") return "用户本轮站在已持仓/套牢视角提问：请结合成本位和当前盘面筹码，直接回答该拿、减、做T还是止损，给出贴合持仓的实操思路。";
  if (id === "technical") return "用户本轮聚焦技术面与筹码结构：请直接围绕多周期趋势、均线/指标形态、量价与筹码支撑压力展开，不必硬凑基本面大表。";
  if (id === "fundamental") return "用户本轮聚焦基本面与估值：请重点拆解业务质地、财报与现金流含金量、同业估值及潜在排雷点，不必用短线打板话术充数。";
  if (id === "news_catalyst") return "用户本轮聚焦消息面与异动归因：请如实核验公告与快讯并结合盘面消化程度回答，没查到明确消息就直说，不必硬塞无关财务大表。";
  if (id === "peer_sector") return "用户本轮聚焦板块地位与同业对比：请直接回答它在行业里的身位以及相较同行龙头/中军的优劣。";
  if (id === "focused_qa") return "这是一句简短追问或单点问题：直接一针见血简短回答（约 150–400 字即可），切忌重复铺陈长篇报告。";
  if (id === "etf_analysis") return "分析对象是 ETF：重点看溢价率风险、流动性规模、T+0/T+1 规则及所跟踪指数的位置，不要套用个股财务视角。";
  if (id === "market_sentiment") return "用户聚焦短线情绪周期：围绕涨跌停、炸板、封板率、连板高度和亏钱效应直接定性即可。";
  if (id === "market_mainline") return "用户聚焦市场主线与轮动：围绕领涨板块、涨停题材重合度和资金流向直指真主线或轮动特征。";
  if (id === "market_global") return "用户聚焦外围联动：列出隔夜外围/汇率/外媒转述及其对 A 股开盘与映射板块的影响，没看到外媒研判直说未见。";
  if (id === "market_style") return "用户聚焦市场风格与 ETF：对比宽基指数强弱与领涨方向，挑选 ETF 时重点核查溢价率与流动性。";
  return "";
}

/** 兜底纯 Markdown 模式同样不套固定八股模板，让 AI 自然直接回答用户问题。 */
function buildFinalOnlySystem(intent) {
  const hint = buildIntentFocusHint(intent);
  return `你是「A股雷达」里的资深买方分析师兼实战交易员。请根据用户的问题和已查到的真实数据（toolResults），用自然、清晰、有观点的 Markdown 直接作答。
要求：
- 问什么答什么：第一句直接回答用户问的那件事，只引用和问题直接相关的数据，与问题无关的维度不要罗列；
- 完全根据用户真正问的问题自己组织结构和篇幅，绝不要套用固定的编号模板、固定四选一口号或无关大表；
- 观点鲜明不骑墙，落到具体的关键价位/点位和失效条件（什么情况说明判断错了）；
- 只引用工具结果里出现的真实数字与价位，取不到的直说“未取到”，绝不编造；
- 用简体中文，不承诺收益，不给具体仓位比例，不写免责声明。${hint ? `\n- ${hint}` : ""}`;
}

module.exports = {
  COMPREHENSIVE_SKILL_IDS,
  COMPREHENSIVE_RE,
  classifyQuestionIntent,
  intentPrefetchCalls,
  buildIntentFocusHint,
  buildFinalOnlySystem
};
