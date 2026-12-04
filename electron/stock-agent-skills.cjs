"use strict";

/**
 * AI 问股的「分析打法」（1.6.54）：每种打法是一套方法论——必须查哪些数据、按哪些要点判断、回答侧重什么。
 * 用户每次可以任选 1–3 种叠加（不选 = AI 自己决定怎么分析），也可以自己写打法保存。
 * 打法里的「软件实测」只写本软件在 2021–2026 全A日线回放里两段一致的结论，不写没验证过的胜率。
 */

const MAX_SELECTED = 3;
const MAX_CUSTOM = 20;
const MAX_CUSTOM_TOOLS = 6;
const MAX_METHOD = 600;
const MAX_PREFETCH = 20;

const SKILL_GROUPS = ["专家会诊", "短线情绪", "波段趋势", "量价技术", "消息资金", "基本面与估值", "持仓风控", "大盘与ETF"];

/** tools：这个打法必须看的数据（工具 id，`kline:30` 表示看 30 根日K）。 */
const BUILTIN_SKILLS = [
  { id: "expert_roundtable", group: "专家会诊", name: "专家圆桌会诊", summary: "基本面估值、产业同业、量价筹码、逆向排雷四视角综合研判",
    tools: ["f10_deep_profile", "shareholder_and_margin", "multi_timeframe", "chip_and_rr", "peer_compare", "fundamental_audit", "announcements", "news", "market", "index_overview"],
    method: [
      "基本面与估值视角：看清主营业务结构、近几期业绩增速与扣非/现金流/负债率质地，结合券商一致预期与行业估值判断贵不贵",
      "产业与同业视角：对比同业估值、成交额与相对强弱（RS），判断所处题材阶段以及它在板块里算龙头、中军还是跟风",
      "量价与筹码资金视角：核对周/日多周期结构、AVWAP、套牢盘厚度、股东户数变化、限售解禁及近期融资与大单动向",
      "逆向排雷与决策收口：揪出眼下最关键的主矛盾和最容易误读的数据陷阱，给出清晰态度、关键价位、盈亏比（R:R）与失效条件"
    ],
    focus: "从四个专业视角把关键事实与主矛盾讲透，由 AI 自主组织结构给出明确结论与风险底线" },
  { id: "nine_dim_deep_research", group: "专家会诊", name: "九维深度一页纸", summary: "买方多维度体检：业务财务、同业估值、筹码资金与风险底线",
    tools: ["f10_deep_profile", "shareholder_and_margin", "fundamental_audit", "peer_compare", "multi_timeframe", "chip_and_rr", "announcements", "news", "sector", "index_overview"],
    method: [
      "商业模式与核心逻辑：结合主营产品拆分、毛利率变化与实控人背景，讲清这只标的真正赚什么钱、当下投资的核心主线是什么",
      "财务质地与同业对比：核对近几期营收、归母/扣非净利、ROE、负债率与经营现金流，对比同业 PE/PB/ROE 回答它是不是行业里更有优势的选择",
      "预期差与催化节点：结合券商一致预期、股东户数与融资动向，梳理近期关键公告催化与市场共识之外的预期差",
      "筹码赔率与风控底线：结合周/日周期、AVWAP、套牢盘与限售解禁，落到关键观察价位、止损位与逻辑证伪条件"
    ],
    focus: "把基本面、同业、筹码和催化有机串起来讲透，而不是机械堆表" },
  { id: "bull_bear_debate", group: "专家会诊", name: "多空投委会辩论", summary: "多头与空头正面交锋，权衡胜负手后给出明确倾向",
    tools: ["f10_deep_profile", "shareholder_and_margin", "multi_timeframe", "chip_and_rr", "peer_compare", "fundamental_audit", "announcements", "market"],
    method: [
      "看多最硬的理由（Bull Case）：用真实数据提炼最强看多逻辑（趋势共振、相对强弱、业绩与预期、资金流入、筹码优势等）",
      "看空最致命的隐患（Bear Case）：针锋相对指出能推翻看多逻辑的硬伤（周线压制、高位乖离、股东户数发散、套牢盘过重、现金流/扣非背离、估值透支、解禁/利空等）",
      "综合权衡定倾向：不要各打五十大板，明确判断当下哪一方逻辑占上风，并说明为什么另一方暂时不起主导作用",
      "关键应对与证伪线：基于占优一方的逻辑给出清晰应对思路与写清的失效条件"
    ],
    focus: "多空充分交锋后直给倾向判断与失效条件，拒绝骑墙" },
  { id: "contrarian_audit", group: "专家会诊", name: "逆向排雷与安全边际", summary: "财务排雷、解禁与股东户数穿透、估值倒推与反证清单",
    tools: ["f10_deep_profile", "shareholder_and_margin", "fundamental_audit", "announcements", "chip_and_rr", "kline:60", "diagnosis"],
    method: [
      "财务与公告红牌排雷：严查滚动亏损、扣非/净利同比大降、经营现金流长期弱于盈利（净现比偏低）、减持/质押/问询函/立案等硬伤，逐项标明高/中/低危",
      "估值与位置倒推：看PE(TTM)/PB/PEG与近60/120日位置分位，判断当前股价已透支了多少预期、是否跌出安全边际",
      "套牢盘与支撑位压力测试：核对AVWAP60、主筹码峰与下方多级强支撑，评估左侧下跌空间与上方套牢带反压",
      "反证清单：列出3–4条一旦出现就必须认错离场的客观财务或盘面证伪信号"
    ],
    focus: "先排雷再谈机会，给出安全边际评级、分批观察支撑位（不追高）和完整反证清单" },
  { id: "theme_lifecycle_pro", group: "专家会诊", name: "题材周期与龙头分层", summary: "前瞻判断题材六阶段 + 四层标的卡位与匹配战法",
    tools: ["sector", "sector_rank", "limit_reasons", "ladder", "broken_boards", "dragon_tiger", "market"],
    method: [
      "题材起点与驱动强度：拆清是政策催化、产业景气、业绩验证还是纯情绪轮动，区分3–5天短炒与机构参与的中期主线",
      "生命周期六阶段前瞻定性：依据涨停扩散度、龙头高度、板块成交额与炸板负反馈，判定处于 预热 / 启动 / 发酵 / 高潮 / 分歧 / 退潮 哪一阶段",
      "标的四层结构拆解：明确板块内的 情绪龙头（最高辨识度）、容量中军（机构大成交承接）、弹性补涨（低位跟随）、后排噪音，定位目标股所属层级",
      "阶段匹配战法：启动看龙头、发酵做分歧低吸与中军、高潮只去弱留强不追后排、退潮坚决防守"
    ],
    focus: "不做马后炮，前瞻识别题材加速或降速拐点，写清龙头切换信号与对应参与/回避策略" },
  { id: "trade_plan_discipline", group: "专家会诊", name: "作战计划与止损纪律", summary: "买点区间、硬止损、时间止损与分层止盈全案",
    tools: ["chip_and_rr", "multi_timeframe", "kline:30", "intraday", "diagnosis"],
    method: [
      "入场边界：只基于工具里的均线、AVWAP、筹码峰与前低给出精确观察买点区间，严禁偏离5日线>5%追高",
      "三层止损纪律：同时写明 技术/ATR硬止损价（触发无条件离场）、时间止损（若干交易日不按预期启动即退出）、逻辑失效止损（板块退潮或公告证伪）",
      "赔率校验：显式计算 R:R = (目标−买点)÷(买点−止损)，不足 1.5:1 直接否决出手，≥ 2:1 才具备盈亏比优势",
      "唯一最优执行清单：只选胜率×赔率最高的 1 套主方案（禁止同时推销低吸和追突破两套方案），写死未持有者的唯一动作、已持有者的持仓保护线与唯一认错退出线"
    ],
    focus: "产出可直接对照盘面执行的作战清单与止损纪律表，杜绝盘中情绪化决策" },
  { id: "relay_board", group: "短线情绪", name: "打板接力", summary: "连板股能不能接、次日怎么接",
    tools: ["limit_status", "market", "sector", "intraday", "kline:10"],
    method: [
      "先看情绪：涨停家数、封板率、最高连板、跌停家数；炸板多、跌停多、高度被压缩时属于退潮期，不接力",
      "个股地位：连板高度在市场梯队里的位置，是否板块内最高板、最先涨停；涨停原因是否在当日涨停原因前列（主线）",
      "封板质量：首封时间越早越好，开板次数少，封单额占流通市值高，换手不过度",
      "龙虎榜与热度：游资、机构净买入，热股榜排名",
      "软件实测：2021–2026 全A回放里，当日涨停或连板的股票次日开盘买入，之后 5 日平均跑输全市场（两段一致）；只有情绪上升期的龙头才值得接"
    ],
    focus: "给出可接 / 观望 / 不接，写清次日的入场条件（高开幅度、竞价与开盘承接）和放弃条件（炸板、低开破位）" },
  { id: "first_board", group: "短线情绪", name: "首板挖掘", summary: "首板的位置、质量和二板可能",
    tools: ["limit_status", "sector", "market", "kline:30", "announcements"],
    method: [
      "位置：离 60 日高点、低点和 60 日线的距离；深跌后的底部首板好于高位首板",
      "质量：首封时间、封单额、开板次数，放量倍数（对比 20 日均量）",
      "题材：涨停原因是否属于当日主线、板块有无跟风涨停，公告或消息能否持续",
      "软件实测：精选策略「深跌底部首板」在 2021–2023、2024–2026 两段的 10 日或 20 日表现都跑赢全市场；20 日涨幅大、5 日乖离大的股票之后平均跑输"
    ],
    focus: "判断首板属于哪一类（底部启动 / 题材跟风 / 高位加速），二板的条件和次日应对" },
  { id: "dragon_leader", group: "短线情绪", name: "龙头战法", summary: "是不是板块龙头、龙头还在不在",
    tools: ["limit_status", "sector", "market", "sector_rank"],
    method: [
      "辨识度：在板块内涨幅、连板高度是否第一，是否最早涨停，热股榜排名",
      "板块效应：板块涨停家数和上涨家数，有无跟风梯队；板块是否当日主线",
      "空间：与市场最高板的关系，是否空间板",
      "龙头断板后看能否守住关键位、是否出现分歧转一致；跟风股不按龙头对待"
    ],
    focus: "明确它是龙头、跟风还是补涨，龙头地位是否还在，以及对应的参与方式" },
  { id: "weak_to_strong", group: "短线情绪", name: "弱转强反包", summary: "炸板或大阴后能否转强",
    tools: ["limit_status", "intraday", "kline:10", "market"],
    method: [
      "前提：前一两日炸板、烂板或放量大阴，当前位置不在明显高位",
      "转强信号：高开、放量，股价站稳分时均价线，反包前一日阴线实体",
      "失败信号：高开低走、跌破前一日最低价、分时长时间在均价线下方",
      "情绪配合：当日市场炸板率、板块是否回流"
    ],
    focus: "判断是否出现弱转强，给出确认价位和失败离场价位" },
  { id: "pullback_low", group: "短线情绪", name: "低吸回踩", summary: "强势股回调到哪里能低吸",
    tools: ["kline:20", "intraday", "limit_status", "strategies"],
    method: [
      "前提：近 10 个交易日内有涨停或连板，属于强势股",
      "回调要缩量：回调期间日均量明显低于涨停日（不到六成为佳）",
      "支撑要守住：不破涨停日最低价，回踩 5 日或 10 日线企稳；跌破即放弃",
      "不追高、分批，止损放在涨停日低点下方",
      "软件实测：「连板后缩量回调」在 2021–2023、2024–2026 两段都好于随便买一只近期涨停股，「深跌首板后缩量回踩」两段都跑赢全市场"
    ],
    focus: "给出低吸区间、确认信号和止损位，说明现在是否已到低吸位置" },
  { id: "avoid_risk", group: "短线情绪", name: "避雷排雷", summary: "逐条排查风险，决定要不要回避",
    tools: ["announcements", "news", "limit_status", "diagnosis"],
    method: [
      "公告风险：减持、问询函、立案调查、业绩预亏或下修、质押、异常波动公告后的监管",
      "交易风险：炸板、跌停、龙虎榜机构卖出、高位放量滞涨、连板后放量长上影",
      "流动性：20 日均成交额过低、换手异常",
      "软件综合研判里的风险提示与 ATR 止损位"
    ],
    focus: "按高、中、低列出风险清单，给出是否回避及理由" },

  { id: "trend_follow", group: "波段趋势", name: "趋势跟随", summary: "趋势是否成立、能拿多久",
    tools: ["kline:30", "diagnosis", "strategies"],
    method: [
      "均线：多头排列，20 日和 60 日线向上，股价沿 10 或 20 日线运行",
      "量价：上涨放量、回调缩量；回撤幅度不破前低",
      "MACD 在零轴上方，没有明显顶背离",
      "趋势破坏：收盘有效跌破 20 日线并放量，或出现顶背离后跌破前低"
    ],
    focus: "判断趋势阶段（启动 / 主升 / 末端），给出持有条件和趋势破坏的价位" },
  { id: "bottom_reversal", group: "波段趋势", name: "底部反转", summary: "深跌之后是否止跌转向",
    tools: ["kline:40", "strategies", "score"],
    method: [
      "跌幅深度：离 60 日线的距离、60 日跌幅",
      "止跌信号：缩量、长下影、底分型，不再创新低",
      "启动信号：首次放量阳线或底部首板，收复 10 日线",
      "软件实测：离 60 日线越远的深跌股之后表现越好（2021–2023、2024–2026 两段一致）；但只看跌得深、没有止跌或启动信号的纯超跌规则，按信号日等权反而跑输",
      "失败条件：再创新低或跌破启动阳线最低价"
    ],
    focus: "判断处在下跌中继、止跌还是反转确认，给出试探买点和失败位" },
  { id: "platform_breakout", group: "波段趋势", name: "平台突破", summary: "横盘整理后的突破真假",
    tools: ["kline:40", "intraday"],
    method: [
      "平台：近 20 日高低振幅小（约 15% 以内），整理期缩量",
      "突破：放量（量比 1.5 以上）收在平台上沿之上",
      "确认：突破后回踩不破平台上沿；假突破是冲高回落、收盘回到平台内"
    ],
    focus: "给出平台上下沿价位，判断突破真假和回踩确认的位置" },
  { id: "ma_pullback", group: "波段趋势", name: "均线回踩", summary: "回踩 10/20/60 日线能否企稳",
    tools: ["kline:30"],
    method: [
      "前提：均线多头或至少 20、60 日线向上",
      "回踩：股价回到 10、20 或 60 日线附近，缩量",
      "企稳：长下影、阳包阴等止跌 K 线；有效跌破该均线即止损"
    ],
    focus: "指出正在回踩哪条均线、是否企稳，给出买点和止损" },
  { id: "swing_band", group: "波段趋势", name: "区间高抛低吸", summary: "在震荡区间里怎么做波段",
    tools: ["kline:40", "diagnosis"],
    method: [
      "区间：近 20、60 日高低点构成的震荡区间，现价在区间的位置",
      "靠近支撑、缩量时低吸；靠近压力、放量滞涨时减仓",
      "参考软件给出的支撑压力位和 ATR 止损止盈；区间被放量突破或跌破时改按趋势处理"
    ],
    focus: "给出区间上下沿、当前位置和对应的高抛低吸价位" },

  { id: "volume_price", group: "量价技术", name: "量价分析", summary: "从量价关系看资金进出",
    tools: ["kline:20", "intraday"],
    method: [
      "量比、换手、成交额与 20 日均量对比",
      "量价组合：放量上涨、缩量回调为健康；放量滞涨、高位天量、缩量上涨要警惕",
      "分时：上午与下午成交额分布，股价在均价线上方的时间占比"
    ],
    focus: "说明当前的量价关系属于哪种、透露了什么资金意图" },
  { id: "indicator_resonance", group: "量价技术", name: "指标共振", summary: "MACD、RSI、乖离是否同向",
    tools: ["kline:30", "diagnosis"],
    method: [
      "MACD：金叉死叉、零轴位置、红绿柱放大或缩小",
      "RSI6 与 RSI14：超买（80 以上）、超卖（20 到 30 以下）",
      "5 日乖离：偏离 5 日线过大容易回落；背离：价格新高而指标没新高",
      "几项同向才算共振；软件实测 RSI 过高、5 日乖离过大的股票之后平均跑输"
    ],
    focus: "逐项列出指标状态，判断是否共振以及方向" },
  { id: "intraday_t", group: "量价技术", name: "分时做T", summary: "盘中高抛低吸的价位",
    tools: ["intraday", "quote", "kline:5"],
    method: [
      "看分时均价线：价格在上方偏强、在下方偏弱",
      "早盘冲高回落、尾盘拉升或跳水，日内高低点出现的时间",
      "高抛价位、低吸价位只能用分时里出现过的价格、均价和昨收；收盘后或休市时改为次日预案"
    ],
    focus: "给出日内（或次日）的高抛价、低吸价和不做T的情形" },

  { id: "news_catalyst", group: "消息资金", name: "消息驱动", summary: "公告和消息的影响与持续性",
    tools: ["announcements", "news", "limit_status", "sector"],
    method: [
      "逐条看公告和资讯的利好利空、影响大小（订单、业绩、重组、减持等）",
      "是否已被股价反映：消息出来后的涨跌幅",
      "题材是否在当日涨停原因前列、有无异动原因说明",
      "持续性：一次性消息与业绩、订单类消息区别对待"
    ],
    focus: "说清消息的性质和力度、已反映多少、后续还能不能发酵" },
  { id: "sector_rotation", group: "消息资金", name: "板块轮动", summary: "所在板块强不强、在不在主线",
    tools: ["sector", "market", "sector_rank"],
    method: [
      "所属行业在行业榜的排名、涨跌家数、主力净流入",
      "是否当日主线：涨停原因前列、板块涨停家数",
      "个股在板块内的地位（领涨、跟风或落后）",
      "轮动节奏：强板块分歧时谁能接力，弱板块是否有补涨"
    ],
    focus: "判断板块处在启动、高潮、分歧还是退潮，个股应如何对待" },
  { id: "capital_game", group: "消息资金", name: "资金博弈", summary: "龙虎榜和热度里的资金动向",
    tools: ["limit_status", "sector", "intraday", "dragon_tiger", "hot_stocks"],
    method: [
      "龙虎榜：买卖总额、净买入、机构与游资各自净买、上榜席位",
      "热度：24 小时热股榜、飙升榜排名，异动原因",
      "板块资金净流入方向",
      "软件拿不到逐笔主力资金数据，不推测「主力」动向，只用以上数据说话"
    ],
    focus: "判断资金是在接力、分歧还是出货，以及对后续走势的含义" },

  { id: "holding_check", group: "持仓风控", name: "持仓诊断", summary: "已持有时该拿、减还是走",
    tools: ["diagnosis", "kline:20", "intraday"],
    method: [
      "问题里提到成本价时算出当前盈亏比例；没提到就按现价分析",
      "止损：软件 ATR 止损价、关键支撑位，跌破即离场",
      "止盈与减仓：接近压力位、放量滞涨、指标过热时分批",
      "继续持有的前提条件要写具体；不给具体仓位比例"
    ],
    focus: "分情景给出继续持有、减仓、离场的触发价位" },
  { id: "risk_reward", group: "持仓风控", name: "风险收益比", summary: "买点、止损、目标，值不值得做",
    tools: ["diagnosis", "kline:30"],
    method: [
      "买点：按现价或回踩到的支撑位",
      "止损：最近的有效支撑或软件 ATR 止损价，取更近、更明确的那个",
      "目标：上方第一、第二压力位（前高、缺口、均线）",
      "风险收益比 =（目标 − 买点）÷（买点 − 止损），不到 2 倍的不值得做；写出计算过程，价位只用数据里出现过的"
    ],
    focus: "列出买点、止损、目标和风险收益比，给出做或不做" },
  { id: "market_regime", group: "大盘与ETF", name: "大盘研判", summary: "现在该进攻、均衡还是防守",
    tools: ["index_overview", "market", "sector_rank", "global_markets", "global_news"],
    method: [
      "外围先行：隔夜美股与中概、A50 期指、离岸人民币、日韩港股的方向；外围普跌且人民币走弱时 A 股高开难持续，外围普涨要看 A 股能否跟上",
      "指数位置：上证、创业板、沪深300、中证全指分别在 20 日线和 60 日线的上方还是下方，均线方向是否一致；中证全指代表全市场",
      "强弱与广度：当日涨跌、5 日和 20 日涨幅；涨停与跌停家数、炸板数、封板率说明赚钱效应",
      "板块：行业涨幅前列是否集中在少数方向，领涨板块有没有涨停家数支撑",
      "三类信号一致才下重结论：指数站上 60 日线且涨停多于跌停偏进攻；跌破 60 日线且跌停增多偏防守；其余为均衡"
    ],
    focus: "给出进攻 / 均衡 / 防守的态度，写出关键指数点位（20 日线、60 日线）和判断失效的条件" },
  { id: "sentiment_cycle", group: "大盘与ETF", name: "情绪周期", summary: "短线情绪处在冰点、发酵、高潮还是退潮",
    tools: ["market", "index_overview", "ladder", "broken_boards"],
    method: [
      "冰点：涨停家数少、跌停或炸板多、最高连板被压到 3 板以内，往往是试错的低点",
      "发酵：涨停家数回升、封板率提高、出现新的连板梯队和集中题材",
      "高潮：涨停家数大增、最高连板创新高、几乎全面普涨，次日容易分歧",
      "退潮：高位股接连跌停或炸板、封板率下滑、涨停家数明显减少，不宜接力"
    ],
    focus: "判断现在处于哪个阶段并写出依据数字，说明接下来要盯的转折信号" },
  { id: "mainline", group: "大盘与ETF", name: "主线识别", summary: "今天的钱在往哪个方向走",
    tools: ["sector_rank", "market", "sector_detail", "limit_reasons"],
    method: [
      "涨幅、涨停家数、主力净流入三项都靠前的板块才算主线候选，只有一项靠前的是轮动",
      "涨停原因前列与板块排行重合的方向可信度更高；有高度板和龙头股的方向持续性更好",
      "只有当天数据时要说明“持续性需看后面几天是否延续”，不要把一日行情说成主线确立"
    ],
    focus: "列出 1–3 个主线候选、各自的证据和龙头，以及主线结束的信号" },
  { id: "etf_pick", group: "大盘与ETF", name: "ETF 选择", summary: "这只 ETF 值不值得买、同类里选哪只",
    tools: ["etf_quote", "etf_rank", "index_overview"],
    method: [
      "溢价率：超过 3% 不追高（跨境 ETF 常见高溢价，溢价回落会直接亏钱）；折价过大说明流动性差",
      "规模与成交：规模小于 2 亿或成交额很小的，买卖价差大；同一指数有多只时选规模大、成交活跃、溢价低的",
      "所跟踪方向的位置：对应指数或板块在 20/60 日线的上方还是下方，近期是否已经大涨"
    ],
    focus: "给出买 / 等 / 不买，写清合适的买入价位或溢价条件，以及放弃的条件" },
  { id: "index_timing", group: "大盘与ETF", name: "指数择时", summary: "宽基指数什么时候加仓、什么时候减仓",
    tools: ["index_overview", "market"],
    method: [
      "指数在 60 日线上方且 20 日线向上，属于可以持有的趋势；跌破 60 日线要降低仓位预期",
      "高于 60 日线超过 8% 时短期偏热，追高性价比低；低于 60 日线超过 10% 属于超跌区域，适合分批而不是一次买满",
      "结合涨跌停家数判断是否只是指数被权重股拉动"
    ],
    focus: "写出加仓、持有、减仓分别对应的指数点位，以及这套判断失效的条件" },
  { id: "style_rotation", group: "大盘与ETF", name: "风格切换", summary: "大盘还是小盘、成长还是价值更强",
    tools: ["index_overview", "sector_rank", "etf_rank"],
    method: [
      "创业板指对比沪深300 的 5 日、20 日涨幅：创业板更强偏成长，沪深300 更强偏价值和权重",
      "中证全指对比沪深300：全指更强说明中小盘活跃，反之资金抱团大盘",
      "用行业排行和主题 ETF 排行确认：领涨的是科技成长还是金融、消费、资源"
    ],
    focus: "给出当前偏向的风格和依据，说明风格可能切换的信号" },
  { id: "growth_quality", group: "波段趋势", name: "成长质量", summary: "业绩增速、盈利质量和估值配不配",
    tools: ["fundamentals", "quote", "kline:60", "sector"],
    method: [
      "增速：最近 4–8 期营收和归母净利润同比，是加速、平稳还是放缓；只有一期高增长不算成长",
      "质量：ROE 水平和趋势、毛利率是否稳定、每股经营现金流是否跟得上每股收益（长期明显低于收益要警惕）",
      "估值：滚动市盈率 PE(TTM) 和净利润增速对比，增速明显低于市盈率时估值偏贵；亏损或算不出市盈率时直接说明",
      "股价是否已反映：近 60 日涨幅和业绩披露日前后的走势",
      "只用 fundamentals 工具里的数字，没有的指标（机构预期、行业均值）不要编"
    ],
    focus: "给出「增长好且估值合理 / 增长好但偏贵 / 增长放缓 / 质量存疑」之一，写出依据数字和下一份报表要盯什么" },
  { id: "expectation_repricing", group: "消息资金", name: "预期重估", summary: "业绩或消息有没有改变市场对它的预期",
    tools: ["fundamentals", "announcements", "news", "kline:30"],
    method: [
      "最新一期业绩相对上一期是改善还是恶化（增速拐点、毛利率拐点）",
      "公告和资讯里有没有改变预期的事：订单、涨价、扩产、重组、减持、监管",
      "披露或消息之后股价和成交量怎么走：放量上涨是认可，冲高回落是兑现，不涨反跌是低于预期",
      "软件没有卖方一致预期数据，不要说“超预期多少”，只能说相对上一期和相对股价反应"
    ],
    focus: "判断预期是在上修、下修还是没变，已反映多少，以及验证这个判断的下一个时点" },
  { id: "chan_theory", group: "量价技术", name: "缠论结构", summary: "按分型、笔、中枢看现在处在哪一段",
    tools: ["kline:60", "profile", "intraday"],
    method: [
      "用最近 60 根日K 找顶分型和底分型，连成笔；至少三笔重叠的价格区间是中枢",
      "当前价格相对最近一个中枢：在中枢上方离开、在中枢内震荡、还是在中枢下方",
      "背驰：离开中枢的这一段与上一段相比，涨跌幅更大但 MACD 力度更弱是背驰；只能用工具给的 MACD 状态和量能大致判断，拿不准就说拿不准",
      "买卖点：一买（下跌背驰后）、二买（回踩不破前低）、三买（突破中枢后回踩不回中枢），卖点相反",
      "日K 划分有主观性，写出你划的中枢区间价位，方便用户自己核对"
    ],
    focus: "说明当前属于哪类买卖点或中枢震荡，给出中枢上下沿价位，以及结构被破坏的价位" },
  { id: "wave_theory", group: "量价技术", name: "波浪位置", summary: "这段走势大致处在推动浪还是调整浪",
    tools: ["kline:60", "profile"],
    method: [
      "从最近一个明显低点或高点起数：推动浪五段（1、3、5 顺势，2、4 回调），调整浪三段（A、B、C）",
      "硬规则：2 浪不破 1 浪起点；3 浪不是最短的；4 浪不进入 1 浪的价格区间。违反就换一种数法",
      "用涨跌幅和成交量佐证：3 浪通常量最大、涨得最快；5 浪常见量价背离",
      "数浪有多种可能时，给出主数法和备选数法，以及区分两者的价位",
      "只用 K 线里出现的价位，不做精确到几分钱的目标预测"
    ],
    focus: "写出主数法（现在是第几浪）、它成立的条件和被否定的价位，以及对应的操作含义" },
  { id: "global_premarket", group: "大盘与ETF", name: "全球联动盘前推演", summary: "隔夜外围、日韩港股和外媒研判对今天 A 股的影响",
    tools: ["global_markets", "global_news", "index_overview", "market_news", "market"],
    method: [
      "隔夜美股：道指、标普、纳指与中概 KWEB 的涨跌，美股期货是否延续；中概和纳指对 A 股科技成长的映射最直接",
      "亚太：日经、韩国 KOSPI 当日开盘与盘中走势，恒生与恒生科技；日韩与 A 股同向共振时方向更可信，背离时以 A 股自身量能为准",
      "A50 期指与离岸人民币：A50 夜盘与早盘涨跌是开盘方向的先行指标，人民币明显走弱压制外资偏好的权重股",
      "外媒与机构：只用 global_news 里出现的彭博、路透、国际投行和国内券商对 A 股的研判，写清来自哪条快讯转述；没有就说没有",
      "宏观与商品：美联储、美债收益率、美元指数、原油和黄金的大幅波动，对应映射到有色、石油、黄金、航空等板块",
      "最后回到国内：指数位置、昨日情绪和今日国内要闻，外围只是开盘的变量，全天方向仍看量能和主线"
    ],
    focus: "给出今天高开 / 平开 / 低开的倾向和全天进攻 / 均衡 / 防守，列出外围各项的数字和时间，写出盘中修正判断的条件（如 A50 翻绿、日韩跳水、北向流出）" },
  { id: "fx_foreign", group: "大盘与ETF", name: "外资与汇率", summary: "人民币、美元、美债和外资态度对 A 股的影响",
    tools: ["global_markets", "global_news", "index_overview", "sector_rank"],
    method: [
      "离岸人民币：升值利好外资重仓的消费、金融、龙头白马，贬值时外资偏谨慎",
      "美元指数与美债 10 年收益率：同时走高压制全球成长股估值，回落利好科技成长",
      "外资观点：国际投行对中国资产的评级变化、外资流入流出的报道，只引用快讯里出现的",
      "看行业排行里外资偏好的方向（食品饮料、家电、银行、电力设备等）是否同步走强"
    ],
    focus: "说清汇率与外资当前是顺风还是逆风，哪些方向受益或受压，以及要盯的转折信号" },
  { id: "policy_news", group: "消息资金", name: "政策消息面", summary: "国内政策、监管与产业消息对大盘和板块的影响",
    tools: ["market_news", "global_news", "sector_rank", "limit_reasons"],
    method: [
      "按力度排序：国务院、央行、证监会、部委级政策高于地方与行业协会；落地细则高于表态",
      "看市场有没有反应：相关板块是否进入行业排行前列、涨停原因里有没有对应题材",
      "区分一次性消息与持续催化（会议周期、政策落地节奏、产业数据）",
      "利空也要写：监管收紧、减持、IPO 节奏、外部制裁或关税"
    ],
    focus: "列出今天最重要的 2–4 条政策或消息、对应受益受损方向和持续性判断" },
  { id: "theme_ladder", group: "短线情绪", name: "题材与连板梯队", summary: "当日题材的强度、梯队完整度和持续性",
    tools: ["limit_reasons", "ladder", "broken_boards", "hot_stocks", "market"],
    method: [
      "题材强度：涨停原因里家数前列的题材，是否有板块排行和主力净流入支撑",
      "梯队完整度：同一题材有首板、二板、三板以上的完整梯队，持续性好于只有一只孤立高标",
      "晋级率：近 5 日各档连板次日晋级比例，晋级率低说明接力亏钱",
      "亏钱效应：炸板数、跌停数和封板率；高位股集中跌停是退潮信号",
      "人气：热股榜里的题材股，人气高但封板差的要警惕兑现"
    ],
    focus: "列出最强 1–3 个题材的梯队和龙头，判断发酵 / 高潮 / 分歧 / 退潮，以及明天要看的晋级信号" },
  { id: "hot_money", group: "消息资金", name: "游资龙虎榜", summary: "游资和机构席位今天在买什么",
    tools: ["dragon_tiger", "hot_stocks", "anomalies", "market"],
    method: [
      "龙虎榜净买入前列的个股，区分机构专用席位与知名游资席位",
      "同一题材多只股票被不同席位同时买入，比单只股票上榜更有指向性",
      "结合异动原因和热股榜，判断是题材接力还是一日游",
      "软件拿不到逐笔资金，不编造“主力意图”，只说榜单上能看到的"
    ],
    focus: "列出资金集中买入的方向与代表股，判断是接力还是兑现，以及跟随的风险" },
  { id: "multi_timeframe_resonance", group: "量价技术", name: "多周期共振", summary: "周线、日线与分时三周期是否同向",
    tools: ["multi_timeframe", "kline:30", "intraday"],
    method: [
      "先定周线大方向：周MA5/10/20排列、是否站稳20周线、周MACD柱方向；周线空头压制下的日线金叉多为反弹而非主升",
      "再看日线结构与近120日价格分位：周多+日多为顺势共振，周多+日缩量回踩为高性价比买点，高位(>85%分位)不追涨",
      "最后看当日分时承接与均价线关系，确认短期节奏"
    ],
    focus: "给出周/日/分时三周期共振结论表，明确是主升顺势、周多日调买点还是周空反弹陷阱" },
  { id: "chip_pressure", group: "量价技术", name: "筹码与套牢盘", summary: "AVWAP成本、主筹码峰与上方抛压测算",
    tools: ["chip_and_rr", "kline:30"],
    method: [
      "看20日与60日成交量加权成本(AVWAP)：现价略高于AVWAP20(0%~+6%)为良性多头成本区，偏离超过+12%存在获利回吐压力",
      "看主筹码峰与获利盘比例：获利盘65%~92%且上方套牢盘<18%阻力轻；上方套牢盘>38%且紧贴套牢带时极易冲高回落",
      "结合ATR止损和精确盈亏比(R:R)：R:R 不足 1.5 时说明上方空间已被套牢区锁死，不值得出手"
    ],
    focus: "给出筹码结构定性、精确套牢带区间、下方成本支撑与 R:R 赔率评估" },
  { id: "peer_benchmark", group: "波段趋势", name: "同业横向对标", summary: "和同行业龙头、中军横向对比强弱与身位",
    tools: ["peer_compare", "sector", "fundamental_audit"],
    method: [
      "把目标股放到所属行业里排座次：涨幅排名、成交额规模(是否容量中军)、是否涨停领涨",
      "计算超额收益：当日相对板块均值的超额、20日相对沪深300的RS超额收益",
      "回答核心问题：如果看好这个行业，为什么买这只而不买板块里的龙头或成交中军？"
    ],
    focus: "输出同业横向对标表，明确目标股属于真龙头 / 趋势中军 / 补涨 / 弱势跟风" },
  { id: "financial_redflag", group: "基本面与估值", name: "财报排雷与估值", summary: "业绩拐点、现金流含金量与估值安全边际",
    tools: ["fundamental_audit", "announcements", "quote"],
    method: [
      "增长趋势：连续4–6期营收与归母净利润同比是加速、平稳还是拐头下滑，严防单季偶发增长",
      "盈利质量：ROE水平、毛利率是否改善、每股经营现金流/EPS比值（长期<0.4或为负要警惕纸面富贵）",
      "估值匹配：PE(TTM)、PB与PEG，高估值(>80倍)无高增速支撑属透支",
      "排雷审查：滚动亏损、业绩大幅预降、减持/立案/问询函等公告硬伤直接红牌警示"
    ],
    focus: "给出基本面评级、财务与公告排雷清单、估值高低结论以及下一财报窗口的核心验证点" },
  { id: "institutional_trend", group: "基本面与估值", name: "机构趋势中军", summary: "多周期+RS超额+业绩质地+筹码稳健综合研判",
    tools: ["multi_timeframe", "chip_and_rr", "peer_compare", "fundamental_audit", "index_overview"],
    method: [
      "先定大盘风格：看沪深300/创业板指趋势，确认是否处于机构趋势友好环境",
      "中军画像：成交额充裕、周日多头共振、20日相对沪深300显著跑赢(RS>0)、上方套牢盘轻",
      "基本面底牌：业绩稳健或加速、ROE与现金流无硬伤，能承接机构资金持续配置",
      "交易纪律：不追高乖离，只在回踩均线/AVWAP20且 R:R ≥ 2 时择机介入"
    ],
    focus: "判断该股是否具备机构趋势中军质地，给出六维评分、核心多空分歧与回踩/突破应对预案" }
];

const BUILTIN_BY_ID = new Map(BUILTIN_SKILLS.map(skill => [skill.id, skill]));
const clip = (value, max) => {
  const text = String(value ?? "").replace(/\r\n?/g, "\n").trim();
  return [...text].length > max ? [...text].slice(0, max).join("") : text;
};

/** "kline:30" → { tool: "kline", args: { days: 30 } }；其他工具只需要股票代码。 */
function parseToolSpec(spec) {
  const [tool, extra] = String(spec).split(":");
  return { tool, days: extra ? Number(extra) : null };
}

/** 自定义打法：名称 ≤12 字、方法 ≤600 字、数据最多 6 项（只能从工具清单里选）。 */
function normalizeCustomSkill(raw, { toolIds, id } = {}) {
  const name = clip(raw?.name, 12).replace(/\s+/g, " ");
  if (!name) throw Object.assign(new Error("请给打法起个名字"), { code: "AGENT_INVALID" });
  const method = clip(raw?.method, MAX_METHOD);
  if ([...method].length < 6) throw Object.assign(new Error("请写下这套打法的判断要点（至少 6 个字）"), { code: "AGENT_INVALID" });
  const allowed = toolIds instanceof Set ? toolIds : new Set(toolIds || []);
  const tools = [...new Set((Array.isArray(raw?.tools) ? raw.tools : []).map(String).filter(tool => allowed.has(tool) && tool !== "search_stock"))].slice(0, MAX_CUSTOM_TOOLS);
  return { id: id || String(raw?.id || ""), name, method, tools, group: "我的打法", custom: true };
}

/** 选中的打法 id → 打法对象（内置或自定义），去重、最多 3 个，不认识的忽略。 */
function resolveSkills(ids, custom = []) {
  const byId = new Map([...BUILTIN_BY_ID, ...custom.map(skill => [skill.id, skill])]);
  return [...new Set((Array.isArray(ids) ? ids : []).map(String))].map(id => byId.get(id)).filter(Boolean).slice(0, MAX_SELECTED);
}

const MARKET_WIDE_ARGS = { market: {}, index_overview: {}, sector_rank: { kind: "industry", sortBy: "change", top: 10 }, etf_rank: { sortBy: "change", top: 10 },
  global_markets: {}, global_news: {}, market_news: {}, limit_reasons: {}, ladder: {}, broken_boards: {}, hot_stocks: {}, dragon_tiger: {}, anomalies: {} };
const ETF_CODE_TOOLS = new Set(["kline", "intraday", "quote"]);

/** 这几个打法要求的数据里，能在第一轮前直接读的：按分析对象（个股、ETF、板块、大盘）只读用得上的。 */
function skillPrefetchCalls(skills, focus, base = []) {
  const kind = focus ? focus.kind || "stock" : "";
  const calls = new Map(base.map(item => typeof item === "string" ? [item, { tool: item, args: focus?.code ? { code: focus.code } : {} }] : [item.tool, item]));
  for (const skill of skills) {
    for (const spec of skill.tools || []) {
      const { tool, days } = parseToolSpec(spec);
      if (Object.hasOwn(MARKET_WIDE_ARGS, tool)) { if (!calls.has(tool)) calls.set(tool, { tool, args: { ...MARKET_WIDE_ARGS[tool] } }); continue; }
      if (tool === "sector_detail") { if (kind === "sector" && !calls.has(tool)) calls.set(tool, { tool, args: { name: focus.name } }); continue; }
      if (tool === "etf_quote") { if (kind === "etf" && !calls.has(tool)) calls.set(tool, { tool, args: { code: focus.code } }); continue; }
      if (kind !== "stock" && !(kind === "etf" && ETF_CODE_TOOLS.has(tool))) continue;
      const previous = calls.get(tool);
      if (tool === "kline") {
        const want = Math.max(days || 20, previous?.args?.days || 0);
        calls.set(tool, { tool, args: { code: focus.code, days: Math.min(60, want) } });
      } else if (!previous) calls.set(tool, { tool, args: { code: focus.code } });
    }
  }
  return [...calls.values()].slice(0, MAX_PREFETCH);
}

/** 写进系统提示词的打法说明。 */
function skillPromptText(skills, toolName = id => id) {
  if (!skills.length) return "";
  const blocks = skills.map(skill => {
    const tools = (skill.tools || []).map(spec => { const { tool, days } = parseToolSpec(spec); return `${toolName(tool)}${days ? `（${days}根）` : ""}`; });
    const method = (Array.isArray(skill.method) ? skill.method : String(skill.method || "").split(/\n+/)).map(line => line.replace(/^[\s\-•·*\d.、]+/, "").trim()).filter(Boolean);
    return `【${skill.name}】${skill.summary ? `：${skill.summary}` : ""}${skill.custom ? "（用户自己写的打法）" : ""}
  必看数据：${tools.length ? tools.join("、") : "按需"}
  判断要点：
${method.map(line => `  - ${line}`).join("\n")}${skill.focus ? `
  回答重点：${skill.focus}` : ""}`;
  });
  return `用户这次勾选了以下分析打法，请把其中的检查要点自然融入分析中（打法是分析视角和检验标准，不需要机械套固定编号模板）：
${blocks.join("\n")}
按打法分析的要求：
- 先查齐每个打法的必看数据（initialData 里已有的不用再查）；缺关键数据时主动补查。
- 结合具体数据逐项检验这些打法的判断要点，自然组织段落与篇幅，关键结论直接给出明确态度、关键价位（或指数点位）与失效条件（出现什么情况说明判断错了）；缺项数据直说“未取到”，绝不编造。
- 在 final.skillVerdicts 里对每个打法给出 {"skill":"打法名称","verdict":"符合|接近|不符合|不适用","reason":"≤50字的依据"}；多个打法结论冲突时如实写出，并说明更倾向哪个。`;
}

const VERDICTS = ["符合", "接近", "不符合", "不适用"];
function normalizeVerdicts(raw, skills) {
  if (!skills.length || !Array.isArray(raw)) return [];
  const names = new Map(skills.map(skill => [skill.name, skill]));
  return raw.map(item => {
    const skill = names.get(String(item?.skill || "").trim());
    if (!skill) return null;
    // 依据要求 ≤40 字，模型常常多写几个字：放宽到 64 字，超出时加省略号（别把「1.3 倍」截成「1.」）。
    const reason = String(item?.reason || "").replace(/\s+/g, " ").trim();
    return { skill: skill.name, id: skill.id, verdict: VERDICTS.includes(item?.verdict) ? item.verdict : "不适用", reason: [...reason].length > 64 ? `${[...reason].slice(0, 63).join("")}…` : reason };
  }).filter(Boolean).filter((item, index, list) => list.findIndex(other => other.id === item.id) === index);
}

/** 页面用的打法目录。 */
function skillCatalog(custom = [], toolName = id => id) {
  const describe = skill => ({ id: skill.id, name: skill.name, group: skill.group, summary: skill.summary || "", custom: skill.custom === true,
    tools: (skill.tools || []).map(spec => toolName(parseToolSpec(spec).tool)), ...(skill.custom ? { method: skill.method, toolIds: skill.tools } : {}) });
  return { groups: [...SKILL_GROUPS, "我的打法"], skills: [...BUILTIN_SKILLS.map(describe), ...custom.map(describe)], maxSelected: MAX_SELECTED, maxCustom: MAX_CUSTOM };
}

module.exports = { BUILTIN_SKILLS, SKILL_GROUPS, MAX_SELECTED, MAX_PREFETCH, MAX_CUSTOM, MAX_CUSTOM_TOOLS, MAX_METHOD, VERDICTS,
  parseToolSpec, normalizeCustomSkill, resolveSkills, skillPrefetchCalls, skillPromptText, normalizeVerdicts, skillCatalog };
