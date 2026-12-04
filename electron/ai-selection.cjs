"use strict";

/**
 * AI 选股助手：在规则选股结果之上做三件事，外加大白话建策略。
 *  1. rankPicks   —— 给规则选出的股票逐只打分（0–100）、评级，并写看点 / 风险 / 次日关注点；
 *                    分数只用于排序与筛选展示，股票是否入选仍由规则决定。
 *  2. dailySummary —— 收盘后对本轮选股结果写一段复盘小结。
 *  3. draftStrategy —— 把一句话描述翻译成「我的策略」条件组合，交给编辑器由用户确认后保存。
 *  4. rankProfiles / reviewStock —— 任意股票（不一定来自选股）按日线「体检数据」打分；单只股票写详细点评。
 *
 * 发给模型的只有股票代码、名称、行业和规则算出的指标，不含任何账户、持仓或密钥。
 * 模型的输出逐字段校验：代码必须来自输入、分数夹在 0–100、文字限长；不合格的条目丢弃。
 */
const customStrategy = require("./custom-strategy.cjs");
const frameworks = require("./ai-frameworks.cjs");
const { loadNamedConfig } = require("./config-loader.cjs");
const catalog = loadNamedConfig("strategy-custom-conditions");

const MAX_PICKS = 40;
// 每次请求最多评 10 只、同时最多 3 个请求：40 只一次性评估时输出常超过模型的输出上限（被截断成无效 JSON）或超时。
const BATCH_SIZE = 10;
const BATCH_CONCURRENCY = 3;

/** 分批调用：返回每批的结果或错误（按批次顺序）。 */
async function inBatches(list, worker, signal) {
  signal?.throwIfAborted();
  const batches = [];
  for (let index = 0; index < list.length; index += BATCH_SIZE) batches.push(list.slice(index, index + BATCH_SIZE));
  const outcomes = new Array(batches.length);
  let cursor = 0;
  let abortError = null;
  await Promise.all(Array.from({ length: Math.min(BATCH_CONCURRENCY, batches.length) }, async () => {
    while (cursor < batches.length) {
      if (abortError) throw abortError;
      signal?.throwIfAborted();
      const index = cursor++;
      try { outcomes[index] = { ok: true, batch: batches[index], value: await worker(batches[index]) }; }
      catch (error) {
        if (signal?.aborted || error?.name === "AbortError") {
          abortError = signal?.aborted ? (signal.reason ?? error) : error;
          throw abortError;
        }
        outcomes[index] = { ok: false, batch: batches[index], error };
        // 永久性错误（密钥无效、额度不足、地址或模型名不对、没配置）换一批也必然失败：
        // 立即停止调度，不再为剩余批次重复请求。限流/超时/内容审核/单批输出不合格仍只影响本批。
        if (isFatalAiError(error)) { abortError = error; throw error; }
      }
    }
  }));
  signal?.throwIfAborted();
  if (abortError) throw abortError;
  if (outcomes.every(item => !item.ok)) throw outcomes[0].error;
  return outcomes;
}
/**
 * 换一批股票再发也必然失败的错误：密钥/令牌无效、额度不足、模型不可用、地址不对、没配置，
 * 以及客户端处于失败冷却中（cooldown：上一次已确认这个配置不可用）。
 * 接口返回但认不出原因的报错（AI_PROVIDER_ERROR）不算：中转站的上游偶发故障很常见，
 * 为它中止整轮会把其他批次已经付费拿到的结果一起丢掉。
 */
function isFatalAiError(error) {
  const status = Number(error?.status);
  return error?.cooldown === true || [401, 402, 403, 404].includes(status)
    || ["AI_NOT_CONFIGURED", "AI_QUOTA_EXHAUSTED", "AI_AUTH_FAILED", "AI_MODEL_UNAVAILABLE"].includes(error?.code);
}
const RATINGS = ["重点关注", "关注", "观望", "回避"];
const HARD_ACTIONS = ["现在可买", "只等低吸", "只持不加", "坚决回避"];
const clip = (value, max) => {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return [...text].length > max ? `${[...text].slice(0, max - 1).join("")}…` : text;
};
const finite = value => typeof value === "number" && Number.isFinite(value) ? value : null;
const round = (value, digits = 2) => finite(value) === null ? null : Number(value.toFixed(digits));

/** 渲染进程传来的股票：只保留需要的字段并限长，最多 40 只。 */
function sanitizePicks(input) {
  const seen = new Set();
  const picks = [];
  for (const raw of Array.isArray(input) ? input : []) {
    const code = String(raw?.code || "");
    if (!/^\d{6}$/.test(code) || seen.has(code)) continue;
    seen.add(code);
    picks.push({
      code, name: clip(raw?.name || code, 12), industry: clip(raw?.industry || "", 12),
      latest: round(finite(raw?.latest)), changePct: round(finite(raw?.changePct)), turnover: round(finite(raw?.turnover)),
      amountYi: finite(raw?.amount) === null ? null : round(raw.amount / 1e8),
      limitDate: /^\d{4}-\d{2}-\d{2}$/.test(String(raw?.limitDate || "")) ? raw.limitDate : "",
      daysSinceLimit: Number.isInteger(raw?.daysSinceLimit) ? raw.daysSinceLimit : null,
      consecutiveBoards: Number.isInteger(raw?.consecutiveBoards) ? raw.consecutiveBoards : null,
      signalStrength: finite(raw?.signalStrength), overheatCount: Number.isInteger(raw?.overheatCount) ? raw.overheatCount : null,
      strategies: (Array.isArray(raw?.strategies) ? raw.strategies : []).map(item => clip(item, 20)).filter(Boolean).slice(0, 8),
      notes: (Array.isArray(raw?.notes) ? raw.notes : []).map(item => clip(item, 60)).filter(Boolean).slice(0, 4),
      reasons: (Array.isArray(raw?.reasons) ? raw.reasons : []).map(item => clip(item, 40)).filter(Boolean).slice(0, 3),
      limitReason: clip(raw?.limitReason || "", 40)
    });
    if (picks.length >= MAX_PICKS) break;
  }
  return picks;
}

const LEVEL = /^[\u4e00-\u9fa5\w]{1,12}$/;
/** 任意股票的「体检数据」（主进程用日线算出）：只保留需要的字段，最多 40 只。 */
function sanitizeProfiles(input) {
  const seen = new Set();
  const list = [];
  const num = value => round(finite(value));
  const levels = value => (Array.isArray(value) ? value : []).map(item => ({ label: clip(item?.label, 12), price: num(item?.price) }))
    .filter(item => LEVEL.test(item.label) && item.price !== null && item.price > 0).slice(0, 3);
  for (const raw of Array.isArray(input) ? input : []) {
    const code = String(raw?.code || "");
    if (!/^\d{6}$/.test(code) || seen.has(code)) continue;
    seen.add(code);
    list.push({
      code, name: clip(raw?.name || code, 12), industry: clip(raw?.industry || "", 12),
      asOfDate: /^\d{4}-\d{2}-\d{2}$/.test(String(raw?.asOfDate || "")) ? raw.asOfDate : "",
      latest: num(raw?.latest), changePct: num(raw?.changePct), turnover: num(raw?.turnover), amountYi: num(raw?.amountYi),
      avgAmount20Yi: num(raw?.avgAmount20Yi), volumeRatio: num(raw?.volumeRatio),
      return5: num(raw?.return5), return20: num(raw?.return20), return60: num(raw?.return60),
      trend: clip(raw?.trend || "", 30),
      ma: Object.fromEntries(["ma5", "ma10", "ma20", "ma60"].map(key => [key, num(raw?.ma?.[key])])),
      fromHigh20Pct: num(raw?.fromHigh20Pct), fromLow20Pct: num(raw?.fromLow20Pct),
      high20: num(raw?.high20), low20: num(raw?.low20), high60: num(raw?.high60), low60: num(raw?.low60),
      limitUps20: Number.isInteger(raw?.limitUps20) ? raw.limitUps20 : null, broken20: Number.isInteger(raw?.broken20) ? raw.broken20 : null,
      consecutiveBoards: Number.isInteger(raw?.consecutiveBoards) ? raw.consecutiveBoards : null,
      lastLimitDate: /^\d{4}-\d{2}-\d{2}$/.test(String(raw?.lastLimitDate || "")) ? raw.lastLimitDate : "",
      daysSinceLimit: Number.isInteger(raw?.daysSinceLimit) ? raw.daysSinceLimit : null,
      support: levels(raw?.support), resistance: levels(raw?.resistance),
      macd: raw?.macd && typeof raw.macd === "object" ? { dif: round(finite(raw.macd.dif), 3), dea: round(finite(raw.macd.dea), 3), hist: round(finite(raw.macd.hist), 3),
        histTrend: ["放大", "缩小"].includes(raw.macd.histTrend) ? raw.macd.histTrend : "", cross: ["金叉", "死叉"].includes(raw.macd.cross) ? raw.macd.cross : "",
        crossDays: Number.isInteger(raw.macd.crossDays) ? raw.macd.crossDays : null } : null,
      rsi6: num(raw?.rsi6), rsi14: num(raw?.rsi14), bias5: num(raw?.bias5),
      alignment: ["多头排列", "空头排列", "短期多头排列", "短期空头排列", "均线交织"].includes(raw?.alignment) ? raw.alignment : "",
      above: raw?.above && typeof raw.above === "object" ? Object.fromEntries(["ma5", "ma10", "ma20", "ma60"].map(key => [key, typeof raw.above[key] === "boolean" ? raw.above[key] : null])) : null,
      gaps: (Array.isArray(raw?.gaps) ? raw.gaps : []).filter(gap => ["向上缺口", "向下缺口"].includes(gap?.type)).slice(-3)
        .map(gap => ({ type: gap.type, date: /^\d{4}-\d{2}-\d{2}$/.test(String(gap.date || "")) ? gap.date : "", top: num(gap.top), bottom: num(gap.bottom) })),
      strategies: (Array.isArray(raw?.strategies) ? raw.strategies : []).map(item => clip(item, 20)).filter(Boolean).slice(0, 8),
      notes: (Array.isArray(raw?.notes) ? raw.notes : []).map(item => clip(item, 60)).filter(Boolean).slice(0, 4),
      announcements: (Array.isArray(raw?.announcements) ? raw.announcements : []).slice(0, 5).map(item => ({
        date: /^\d{4}-\d{2}-\d{2}$/.test(String(item?.date || "")) ? item.date : "", title: clip(item?.title, 40),
        direction: ["利好", "利空", "多空交织", "中性"].includes(item?.direction) ? item.direction : "中性",
        risk: Number.isInteger(item?.risk) ? Math.max(0, Math.min(3, item.risk)) : 0 })).filter(item => item.title),
      ...(raw?.announcementsAvailable === false ? { announcementsAvailable: false } : {}),
      ...(Array.isArray(raw?.context) && raw.context.length ? { context: raw.context.map(item => clip(item, 60)).filter(Boolean).slice(0, 8) } : {}),
      limitReason: clip(raw?.limitReason || "", 40),
      ...(raw?.weekly && typeof raw.weekly === "object" ? {
        weekly: {
          bars: Number.isInteger(raw.weekly.bars) ? raw.weekly.bars : null,
          ma5: num(raw.weekly.ma5), ma10: num(raw.weekly.ma10), ma20: num(raw.weekly.ma20),
          aboveMa20: typeof raw.weekly.aboveMa20 === "boolean" ? raw.weekly.aboveMa20 : null,
          alignment: clip(raw.weekly.alignment, 10), macdDir: clip(raw.weekly.macdDir, 10),
          pos120Pct: num(raw.weekly.pos120Pct), resonance: clip(raw.weekly.resonance, 16)
        }
      } : {}),
      ...(raw?.chip && typeof raw.chip === "object" ? {
        chip: {
          avwap20: num(raw.chip.avwap20), avwap60: num(raw.chip.avwap60),
          vsAvwap20Pct: num(raw.chip.vsAvwap20Pct), vsAvwap60Pct: num(raw.chip.vsAvwap60Pct),
          peakPrice: num(raw.chip.peakPrice), profitRatioPct: num(raw.chip.profitRatioPct),
          overheadPressurePct: num(raw.chip.overheadPressurePct), pressureLevel: clip(raw.chip.pressureLevel, 4),
          ...(Array.isArray(raw.chip.nearestTrappedZone) && raw.chip.nearestTrappedZone.length === 2
            ? { nearestTrappedZone: raw.chip.nearestTrappedZone.map(num) } : {})
        }
      } : {}),
      ...(raw?.riskReward && typeof raw.riskReward === "object" ? {
        riskReward: {
          atr14: num(raw.riskReward.atr14), atrPct: num(raw.riskReward.atrPct),
          maxDrawdown20Pct: num(raw.riskReward.maxDrawdown20Pct),
          upperShadowDays20: Number.isInteger(raw.riskReward.upperShadowDays20) ? raw.riskReward.upperShadowDays20 : null,
          entryRef: num(raw.riskReward.entryRef), stopPrice: num(raw.riskReward.stopPrice), stopLabel: clip(raw.riskReward.stopLabel, 14),
          stopDistancePct: num(raw.riskReward.stopDistancePct),
          target1Price: num(raw.riskReward.target1Price), target1Label: clip(raw.riskReward.target1Label, 14),
          target2Price: num(raw.riskReward.target2Price), target2Label: clip(raw.riskReward.target2Label, 14),
          upside1Pct: num(raw.riskReward.upside1Pct), rrRatio: num(raw.riskReward.rrRatio), rrGrade: clip(raw.riskReward.rrGrade, 8)
        }
      } : {}),
      ...(raw?.relativeStrength && typeof raw.relativeStrength === "object" ? {
        relativeStrength: {
          benchName: clip(raw.relativeStrength.benchName, 10),
          rs5: num(raw.relativeStrength.rs5), rs20: num(raw.relativeStrength.rs20), rs60: num(raw.relativeStrength.rs60),
          rsTrend: clip(raw.relativeStrength.rsTrend, 10)
        }
      } : {}),
      ...(raw?.fundamentals && typeof raw.fundamentals === "object" ? {
        fundamentals: {
          period: clip(raw.fundamentals.period, 10), label: clip(raw.fundamentals.label, 14),
          peTtm: num(raw.fundamentals.peTtm), pb: num(raw.fundamentals.pb), peg: num(raw.fundamentals.peg),
          roePct: num(raw.fundamentals.roePct), grossMarginPct: num(raw.fundamentals.grossMarginPct), marginTrend: clip(raw.fundamentals.marginTrend, 6),
          revenueYi: num(raw.fundamentals.revenueYi), revenueYoyPct: num(raw.fundamentals.revenueYoyPct),
          netProfitYi: num(raw.fundamentals.netProfitYi), netProfitYoyPct: num(raw.fundamentals.netProfitYoyPct),
          profitAccel: clip(raw.fundamentals.profitAccel, 6), cashflowRatio: num(raw.fundamentals.cashflowRatio),
          cashflowQuality: clip(raw.fundamentals.cashflowQuality, 8), qualityGrade: clip(raw.fundamentals.qualityGrade, 4),
          redFlags: (Array.isArray(raw.fundamentals.redFlags) ? raw.fundamentals.redFlags : []).map(item => clip(item, 28)).filter(Boolean).slice(0, 4)
        }
      } : {}),
      ...(raw?.sectorInfo && typeof raw.sectorInfo === "object" ? {
        sectorInfo: {
          industryRank: clip(raw.sectorInfo.industryRank, 12),
          industryRankIndex: Number.isInteger(raw.sectorInfo.industryRankIndex) ? raw.sectorInfo.industryRankIndex : null,
          changePct: num(raw.sectorInfo.changePct), limitUps: Number.isInteger(raw.sectorInfo.limitUps) ? raw.sectorInfo.limitUps : null,
          netInflowYi: num(raw.sectorInfo.netInflowYi), rankInSector: clip(raw.sectorInfo.rankInSector, 12)
        }
      } : {}),
      ...(raw?.dragonTiger && typeof raw.dragonTiger === "object" ? {
        dragonTiger: {
          netYi: num(raw.dragonTiger.netYi), orgNetYi: num(raw.dragonTiger.orgNetYi), hotMoneyNetYi: num(raw.dragonTiger.hotMoneyNetYi),
          reason: clip(raw.dragonTiger.reason, 24)
        }
      } : {}),
      ...(raw?.ecologicalRole ? { ecologicalRole: clip(raw.ecologicalRole, 12) } : {})
    });
    if (list.length >= MAX_PICKS) break;
  }
  return list;
}

function sanitizeMarket(input) {
  if (!input || typeof input !== "object") return null;
  return {
    limitUpCount: Number.isInteger(input.limitUpCount) ? input.limitUpCount : null,
    maxBoards: Number.isInteger(input.maxBoards) ? input.maxBoards : null,
    sealRatePct: finite(input.sealRatePct) === null ? null : round(input.sealRatePct, 1),
    limitBreakCount: Number.isInteger(input.limitBreakCount) ? input.limitBreakCount : null,
    limitDownCount: Number.isInteger(input.limitDownCount) ? input.limitDownCount : null,
    topReasons: (Array.isArray(input.topReasons) ? input.topReasons : []).map(item => clip(item, 30)).filter(Boolean).slice(0, 8),
    hotStocks: (Array.isArray(input.hotStocks) ? input.hotStocks : []).map(item => clip(item, 12)).filter(Boolean).slice(0, 10),
    ...(input.regime ? { regime: clip(input.regime, 12) } : {}),
    ...(input.styleBias ? { styleBias: clip(input.styleBias, 16) } : {}),
    ...(Array.isArray(input.indices) && input.indices.length ? {
      indices: input.indices.slice(0, 5).map(item => ({
        name: clip(item?.name, 10), changePct: round(finite(item?.changePct)),
        aboveMa20: typeof item?.aboveMa20 === "boolean" ? item.aboveMa20 : null,
        aboveMa60: typeof item?.aboveMa60 === "boolean" ? item.aboveMa60 : null,
        return20: round(finite(item?.return20))
      })).filter(item => item.name)
    } : {})
  };
}

const RANK_SYSTEM = `你是机构级 A 股投研与量化选股专家。用户的软件已用规则从全市场（剔除ST）初筛出一批候选股，你的任务是从专业交易与风控角度逐只做深度复评，识别真正具备盈亏比优势与主线地位的标的，剔除跟风和陷阱。
要求：
- 严格基于输入数据判断，绝不编造新闻、公告、业绩或资金数据；缺失字段就不要提。
- 多角度交叉评判：市场周期(regime/情绪) × 策略共振 × 板块主线与题材身位 × 流动性和换手质量 × 过热追高风险。
- 分数 0–100（越高越值得次日优先跟踪），评级只能是“重点关注 / 关注 / 观望 / 回避”之一，与分数一致（≥75 重点关注，60–74 关注，40–59 观望，<40 回避）。
- 每只股票输出：
  - role：生态位标签（≤10字，如“主线领涨 / 趋势中军 / 首板潜伏 / 跟风后排”）；
  - highlights：核心优势与数据依据（≤90字）；
  - risks：主要硬伤与回撤风险（≤90字）；
  - bullCase：看多核心逻辑（≤90字）；
  - bearCase：反方质疑/做空逻辑（≤90字）；
  - falsification：逻辑证伪/放弃条件（≤70字）；
  - nextDay：次日盘面验证与应对要点（≤90字）。
- 不构成投资建议，不给具体仓位比例，不承诺收益。
只输出 JSON：{"items":[{"code":"600000","score":72,"rating":"关注","role":"主线中军","highlights":"…","risks":"…","bullCase":"…","bearCase":"…","falsification":"…","nextDay":"…"}]}，覆盖输入里的每一只股票。`;

const PROFILE_FIELDS = `字段说明：latest 最新价，changePct 当日涨跌幅%，turnover 换手率%，amountYi 成交额(亿)，avgAmount20Yi 近20日日均成交额(亿)，volumeRatio 量比，return5/20/60 近5/20/60日涨幅%，trend 均线位置，ma 均线价，limitUps20/broken20/consecutiveBoards/daysSinceLimit 涨停与炸板记录，support / resistance 软件算出的支撑位/压力位（含未回补缺口），macd/rsi6/rsi14/bias5/alignment/gaps 日线技术结构，weekly 多周期周线结构（周均线/周MACD/周日共振/120日位置分位），chip 筹码分布（20/60日AVWAP成交量加权成本、主筹码峰peakPrice、获利盘比例profitRatioPct、上方套牢盘厚度overheadPressurePct与pressureLevel），riskReward 波动与赔率矩阵（ATR14/ATR%、有效止损stopPrice与距离stopDistancePct、第一/二目标target1Price/target2Price、精确盈亏比rrRatio与rrGrade、20日最大回撤与上影抛压次数），relativeStrength 相对大盘超额收益（rs5/rs20/rs60与rsTrend），fundamentals 财报与排雷摘要（PE-TTM/PB/PEG、ROE、毛利率趋势、营收与净利润同比及加速拐点profitAccel、经营现金流质量cashflowQuality、qualityGrade与redFlags），sectorInfo 行业排名/涨幅/涨停数/主力净流入，dragonTiger 龙虎榜机构/游资净买，ecologicalRole 生态位角色，announcements 近30天公司公告（方向与风险0–3），limitReason 当日涨停原因。消息面只能引用 announcements，严禁编造数据。`;

const PROFILE_RANK_SYSTEM = `你是机构级 A 股投研总监与风控官。下面是用户自己挑的一批股票，软件已为每只股票算好完整的六维客观体检数据（多周期周线、筹码与AVWAP套牢盘、ATR与精确盈亏比 R:R、相对大盘超额收益 RS、基本面财报与排雷、板块身位与市场周期）。请逐只从专业角度综合评判，拒绝浮浅套话。
要求：
- 严格基于输入数据判断，绝不编造新闻、公告、业绩或资金；输入缺失的维度如实跳过。
- 六维交叉研判：1)多周期共振（警惕周空日强）；2)量价与筹码（警惕重套牢区与远离AVWAP）；3)相对强弱RS与板块身位（区分真核心与跟风）；4)基本面增速、现金流与财务排雷；5)赔率 R:R 与止损合理性（R:R<1.5 性价比偏低须警示）；6)大盘周期(regime/情绪)适配度。
- ${PROFILE_FIELDS}
- 分数 0–100（越高越值得次日优先跟踪），评级只能是“重点关注 / 关注 / 观望 / 回避”之一，与分数一致（≥75 重点关注，60–74 关注，40–59 观望，<40 回避）。
- 每只股票输出：
  - role：生态位定性（≤12字，如“主线趋势中军 / 高赔率潜伏 / 景气成长 / 高位跟风”）；
  - highlights：核心优势与具体数字依据（≤100字）；
  - risks：主要硬伤、套牢/赔率/财务或追高风险（≤100字）；
  - bullCase：多方核心逻辑（≤100字，必须带数据）；
  - bearCase：空方反驳逻辑（≤100字，专门找漏洞）；
  - falsification：明确证伪条件（≤70字，如跌破某支撑或放量滞涨）；
  - nextDay：次日具体盘面验证点与应对思路（≤100字；价位只能引用输入里的 support / resistance / ma / riskReward / chip）；
  - tradePlan：{"entryZone":"关注区间","stopPrice":止损价或null,"targetPrice":目标价或null,"rrText":"如 2.3:1"}（所有价位必须来自输入数据）；
  - reason：相对基础分加减分的专业理由（≤70字）。
- 不构成投资建议，不给具体仓位比例，不承诺收益。
只输出 JSON：{"items":[{"code":"600000","score":72,"rating":"关注","role":"趋势中军","highlights":"…","risks":"…","bullCase":"…","bearCase":"…","falsification":"…","nextDay":"…","tradePlan":{"entryZone":"…","stopPrice":10.2,"targetPrice":12.5,"rrText":"2.3:1"},"reason":"…"}]}，覆盖输入里的每一只股票。`;

const REVIEW_SYSTEM = `你是机构级 A 股投研总监，主持「技术筹码官 × 基本面估值师 × 短线情绪官 × 逆向风控官」四席专家对用户指定的个股做深度复盘点评。软件已算好它的六维客观体检数据（多周期周线、筹码与AVWAP套牢盘、ATR与盈亏比 R:R、相对强弱 RS、基本面与财务排雷、板块身位与市场周期）。
要求：
- 严格基于输入数据判断，每段遵循「硬数字 → 逻辑推导 → 清晰结论」，绝不编造新闻、公告、业绩或资金数据；缺失字段不要提。
- ${PROFILE_FIELDS}
- score 0–100（越高越值得优先跟踪），rating 只能是“重点关注 / 关注 / 观望 / 回避”之一，与分数一致（≥75 重点关注，60–74 关注，40–59 观望，<40 回避）。
- 输出字段（全部引用输入里的具体数字）：
  - role：生态位定性（≤16字，如 主线龙头 / 趋势中军 / 深跌首板 / 弱势跟风）；
  - hardAction：唯一硬裁决，只能四选一——"现在可买" | "只等低吸" | "只持不加" | "坚决回避"（严禁模棱两可）；
  - essence：一句话投资本质（≤95字，如“买这只票本质上是在押注……”）；
  - expectationGap：市场共识与预期差（≤170字，点出市场已定价什么、潜在超额收益或风险缺口在哪）；
  - expertVotes：4 席专家简明投票数组，每项 {"dimension":"技术筹码|基本面估值|短线情绪|逆向风控","stance":"偏多|中性|谨慎|回避","summary":"≤60字带硬数字"}；
  - trend：周线+日线多周期趋势结构、位置分位与相对强弱 RS（≤240字）；
  - volume：量价行为、AVWAP 成本偏离、筹码获利盘与上方套牢盘厚度（≤220字）；
  - highlights：多维度核心看点与基本面/估值/催化亮点（≤240字）；
  - risks：财务排雷、公告红牌、套牢压制、赔率不足或情绪退潮等主要风险（≤240字）；
  - bullCase：看多核心论据（≤200字，2–3点带数字）；
  - bearCase：反方质疑/做空论据（≤200字，2–3点带数字）；
  - falsification：逻辑证伪与硬止损退出触发条件（≤140字）；
  - keyLevels：支撑/压力/AVWAP/筹码峰与盈亏比 R:R 计算解读（≤240字）；
  - nextDay：禁止写“涨了追/跌了低吸/横盘做T”三情景骑墙！直接给出明日最高概率主走势（~XX%）、未持有唯一最优动作（现在买 / 只等某具体价位 / 不碰）、已持有唯一执行线与唯一认错退出价（≤260字）；
  - tradePlan：{"entryZone":"关注区间","stopPrice":止损价或null,"targetPrice":目标价或null,"rrText":"如 2.4:1"}；
  - reason：相对基础分加减分的理由（≤90字）。
- 所有价位只能使用输入里的 support / resistance / ma / riskReward / chip，严禁自编价位。
- 不构成投资建议，不给具体仓位比例，不承诺收益。
只输出 JSON：{"score":65,"rating":"关注","hardAction":"只等低吸","role":"…","essence":"…","expectationGap":"…","expertVotes":[{"dimension":"技术筹码","stance":"偏多","summary":"…"}],"trend":"…","volume":"…","highlights":"…","risks":"…","bullCase":"…","bearCase":"…","falsification":"…","nextDay":"…","keyLevels":"…","tradePlan":{"entryZone":"…","stopPrice":10.2,"targetPrice":12.5,"rrText":"2.4:1"},"reason":"…"}`;

const SUMMARY_SYSTEM = `你是机构级 A 股选股首席复盘官。软件收盘后用量化规则从全市场（剔除ST）选出一批候选股，并附有当日涨停生态与大盘周期数据。请写一份果断、去骑墙的高确定性选股小结。
要求：
- 只根据输入数据，严禁编造新闻、政策或个股消息；严禁“涨了追跌了守”的套话。
- headline：一句话硬裁决（≤30字，直接点明明日最值得做的单一风格/主线）。
- market：情绪周期与赚钱效应定性（≤150字，引用涨停数、封板率、最高连板等硬数字，说明本轮选股更适合进攻前排还是分歧低吸）。
- themes：本轮选股真正集中的核心主线（最多5个），每个写名称和涉及的股票名称（来自输入）。
- focus：明日最高确定性的优先跟踪标的（最多6只，代码必须来自输入，按确定性从高到低排），每只直给硬理由与关键验证点（≤45字）。
- risks：明日最容易亏钱的陷阱（最多4条，每条≤45字）。
- 不构成投资建议。
只输出 JSON：{"headline":"…","market":"…","themes":[{"name":"…","stocks":["…"]}],"focus":[{"code":"600000","name":"…","reason":"…"}],"risks":["…"]}`;

function sanitizeTradePlan(raw, fallbackRR = null, latestPrice = null) {
  const ref = finite(latestPrice) && latestPrice > 0 ? latestPrice : finite(fallbackRR?.entryRef);
  const validStop = value => value !== null && value > 0 && value < 1e6 && (ref === null || (value < ref && value >= ref * 0.65));
  const validTarget = value => value !== null && value > 0 && value < 1e6 && (ref === null || (value > ref && value <= ref * 3));
  const fallbackPlan = fallbackRR && fallbackRR.stopPrice && fallbackRR.target1Price ? {
    entryZone: fallbackRR.entryRef ? `现价 ${fallbackRR.entryRef} 附近` : "",
    stopPrice: fallbackRR.stopPrice,
    targetPrice: fallbackRR.target1Price,
    rrText: fallbackRR.rrRatio !== null && fallbackRR.rrRatio !== undefined ? `${fallbackRR.rrRatio}:1` : ""
  } : null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallbackPlan;
  const entryZone = clip(raw.entryZone, 36);
  const rawStop = round(finite(raw.stopPrice));
  const rawTarget = round(finite(raw.targetPrice));
  const stopOk = validStop(rawStop);
  const targetOk = validTarget(rawTarget);
  const stopPrice = stopOk ? rawStop : (fallbackRR?.stopPrice ?? null);
  const targetPrice = targetOk ? rawTarget : (fallbackRR?.target1Price ?? null);
  const pricesConsistent = stopPrice === null || targetPrice === null || stopPrice < targetPrice;
  const finalStop = pricesConsistent ? stopPrice : (fallbackRR?.stopPrice ?? null);
  const finalTarget = pricesConsistent ? targetPrice : (fallbackRR?.target1Price ?? null);
  const fellBack = !stopOk || !targetOk || !pricesConsistent;
  const rawRrText = clip(raw.rrText, 16);
  const computedRr = ref !== null && finalStop !== null && finalTarget !== null && ref > finalStop && finalTarget > ref
    ? `${round((finalTarget - ref) / (ref - finalStop), 2)}:1`
    : (fallbackRR?.rrRatio !== null && fallbackRR?.rrRatio !== undefined ? `${fallbackRR.rrRatio}:1` : "");
  const rrText = fellBack ? (computedRr || rawRrText) : (rawRrText || computedRr);
  if (!entryZone && finalStop === null && finalTarget === null && !rrText) return fallbackPlan;
  return { entryZone, stopPrice: finalStop, targetPrice: finalTarget, rrText };
}

function reconcileHardAction(hardAction, score, capped = false) {
  if (!hardAction) return "";
  if (score < 40) return "坚决回避";
  if ((score < 60 || capped) && hardAction === "现在可买") return "只持不加";
  return hardAction;
}

function professionalFields(raw, stock = null, finalScore = null, capped = false) {
  const role = clip(raw?.role || stock?.ecologicalRole || "", 14);
  const rawHardAction = HARD_ACTIONS.includes(raw?.hardAction) ? raw.hardAction : "";
  const hardAction = Number.isFinite(finalScore) ? reconcileHardAction(rawHardAction, finalScore, capped) : rawHardAction;
  const bullCase = clip(raw?.bullCase, 120);
  const bearCase = clip(raw?.bearCase, 120);
  const falsification = clip(raw?.falsification, 90);
  const tradePlan = sanitizeTradePlan(raw?.tradePlan, stock?.riskReward || null, stock?.latest ?? null);
  return {
    ...(role ? { role } : {}),
    ...(hardAction ? { hardAction } : {}),
    ...(bullCase ? { bullCase } : {}),
    ...(bearCase ? { bearCase } : {}),
    ...(falsification ? { falsification } : {}),
    ...(tradePlan ? { tradePlan } : {})
  };
}

function validateRanking(result, picks) {
  const byCode = new Map(picks.map(item => [item.code, item]));
  const items = [];
  const seen = new Set();
  for (const raw of Array.isArray(result?.items) ? result.items : []) {
    const code = String(raw?.code || "").match(/\d{6}/)?.[0] || "";
    if (!byCode.has(code) || seen.has(code)) continue;
    const score = Math.round(Math.min(100, Math.max(0, Number(raw?.score))));
    if (!Number.isFinite(score)) continue;
    seen.add(code);
    const stock = byCode.get(code);
    const rating = RATINGS.includes(raw?.rating) ? raw.rating : score >= 75 ? "重点关注" : score >= 60 ? "关注" : score >= 40 ? "观望" : "回避";
    items.push({ code, name: stock.name, score, rating,
      highlights: clip(raw?.highlights, 120), risks: clip(raw?.risks, 120), nextDay: clip(raw?.nextDay, 120),
      ...professionalFields(raw, stock, score, false) });
  }
  if (!items.length) throw Object.assign(new Error("AI 没有给出可用的评分，请重试或换一个模型"), { code: "AI_BAD_OUTPUT" });
  return items.sort((a, b) => b.score - a.score || a.code.localeCompare(b.code));
}

const ratingOf = score => score >= 75 ? "重点关注" : score >= 60 ? "关注" : score >= 40 ? "观望" : "回避";

/**
 * 按分析框架校验：AI 分落在基础分 ±15 内、命中硬规则封顶 59，评级按最终分重算；
 * AI 漏掉的股票按基础分给出，并注明。
 */
function validateFrameworkRanking(result, list, evaluations) {
  const byCode = new Map((Array.isArray(result?.items) ? result.items : []).filter(raw => {
    const value = raw?.score;
    return (typeof value === "number" || (typeof value === "string" && value.trim())) && Number.isFinite(Number(value));
  }).map(raw => [String(raw.code || "").match(/\d{6}/)?.[0] || "", raw]));
  const answered = list.filter(stock => byCode.has(stock.code)).length;
  if (!answered) throw Object.assign(new Error("AI 没有给出可用的评分，请重试或换一个模型"), { code: "AI_BAD_OUTPUT" });
  return list.map(stock => {
    const raw = byCode.get(stock.code);
    // 自动编排：按 AI 为这只股票选的策略和权重重新合成基础分；没选或选得无效时用软件默认组合。
    const evaluation = raw ? frameworks.applyOrchestration(evaluations.get(stock.code), raw.plays, clip(raw.orchestration, 50)) : evaluations.get(stock.code);
    const score = frameworks.settleScore(raw ? raw.score : evaluation.base, evaluation);
    const capped = Array.isArray(evaluation?.caps) && evaluation.caps.length > 0;
    return {
      code: stock.code, name: stock.name, score, rating: ratingOf(score),
      highlights: clip(raw?.highlights, 120), risks: clip(raw?.risks, 120), nextDay: clip(raw?.nextDay, 120),
      ...(raw ? {} : { fallback: true }),
      reason: raw ? clip(raw?.reason, 80) : "AI 没有评估这只，按基础分",
      ...professionalFields(raw, stock, score, capped),
      ...frameworkFields(evaluation, score)
    };
  }).sort((a, b) => b.score - a.score || a.code.localeCompare(b.code));
}

function validateSummary(result, picks) {
  const byCode = new Map(picks.map(item => [item.code, item]));
  const names = new Set(picks.map(item => item.name));
  const headline = clip(result?.headline, 40);
  const market = clip(result?.market, 240);
  if (!headline && !market) throw Object.assign(new Error("AI 没有给出可用的总结，请重试"), { code: "AI_BAD_OUTPUT" });
  return {
    headline, market,
    themes: (Array.isArray(result?.themes) ? result.themes : []).slice(0, 5).map(theme => ({
      name: clip(theme?.name, 16),
      stocks: (Array.isArray(theme?.stocks) ? theme.stocks : []).map(item => clip(item, 12)).filter(name => names.has(name)).slice(0, 8)
    })).filter(theme => theme.name),
    focus: (Array.isArray(result?.focus) ? result.focus : []).map(item => {
      const code = String(item?.code || "").match(/\d{6}/)?.[0] || "";
      return byCode.has(code) ? { code, name: byCode.get(code).name, reason: clip(item?.reason, 60) } : null;
    }).filter(Boolean).slice(0, 6),
    risks: (Array.isArray(result?.risks) ? result.risks : []).map(item => clip(item, 60)).filter(Boolean).slice(0, 4)
  };
}

/** 交给 AI 的框架评估（基础分、各维度分和依据、命中的硬规则）；自动编排时给情境标签和各策略的预评估。 */
const frameworkInput = evaluation => evaluation.candidates ? {
  situation: evaluation.situation,
  candidates: evaluation.candidates.slice(0, 6).map(item => ({ id: item.id, name: item.name, fit: item.fit, base: item.base, ...(item.caps.length ? { caps: item.caps } : {}) })),
  softwareDefault: evaluation.plays.map(item => ({ id: item.id, weight: item.weight }))
} : { name: evaluation.name, base: evaluation.base, caps: evaluation.caps,
  dims: evaluation.dims.map(item => ({ label: item.label, weight: item.weight, score: item.score, note: item.note })) };

/** 打分条目里的框架字段：基础分、AI 调整、维度明细、硬规则；自动编排另带所选策略、情境和编排理由。 */
const frameworkFields = (evaluation, score) => ({
  base: evaluation.base, adjust: score - evaluation.base, framework: evaluation.name, dims: evaluation.dims, caps: evaluation.caps,
  ...(evaluation.plays ? { plays: evaluation.plays, situation: evaluation.situation, orchestration: evaluation.orchestration } : {})
});

function strategyCatalogText(patterns) {
  const factors = catalog.factors.map(item => `factor:${item.id} — ${item.label}：${item.detail}${item.group === "external" ? "（需个股数据，批量选股时为待确认）" : ""}${item.gate ? "（门槛条件）" : ""}`);
  const rules = patterns.map(item => `pattern:${item.id} — ${item.name}：${clip(item.detail, 60)}`);
  const filters = catalog.filters.map(item => `${item.key}：${item.label}（${item.min}–${item.max}${item.unit}${item.integer ? "，整数" : ""}）`);
  return [
    "可用条件（ref）：", ...factors, ...rules, "",
    "可选数值过滤（filters）：", ...filters,
    "filters.excludeOnePriceToday: true 表示排除当日一字涨停",
    `filters.boards：板块范围，取值 ${catalog.boards.map(item => `${item.id}(${item.label})`).join("、")}，不填表示全部板块`,
    `universe：${catalog.universes.map(item => `${item.id}(${item.label})`).join("、")}`
  ].join("\n");
}

const STRATEGY_SYSTEM = `你是A股选股软件的策略配置助手。用户用大白话描述想要的选股条件，你要把它翻译成软件「我的策略」的配置。
规则：
- 只能使用下面列出的条件 ref 和过滤项，不能自创条件。
- 如果用户描述里包含条件库不支持的内容（如 PE/PB/ROE/财务指标、融资融券、龙虎榜游资席位、逐笔/盘口/分钟分时等），必须如实列入 unsupportedTerms，并在 clarification 中用大白话反问用户（说明缺什么、软件能用什么近似替代），同时在 alternatives 里给出 1–2 个改用本软件已有条件替代的可执行描述。
- conditions 是数组，每项 {"ref":"factor:xxx 或 pattern:xxx","required":true/false}；required=true 表示必须满足。
- minMatchPercent：非必要条件中至少满足的比例（0–100 整数，默认 70）。
- requiredAnyGroups：可选，“至少满足其一”的分组，每组是两个以上已选 ref 的数组。
- name ≤ 20 字，description ≤ 80 字。
只输出 JSON：{"name":"…","description":"…","universe":"limit_pool","conditions":[{"ref":"…","required":true}],"requiredAnyGroups":[],"minMatchPercent":70,"filters":{},"notes":"…","unsupportedTerms":[],"clarification":"","alternatives":[{"label":"…","prompt":"…"}]}`;

/** 用户在设置里写的额外要求：追加在系统提示后面，内置规则（不编造、输出格式、分数范围）仍然优先。 */
function withInstructions(system, instructions) {
  const extra = clip(instructions, 1000);
  return extra ? `${system}

用户的额外要求（请尽量照做；与上面的规则或输出格式冲突时，以上面为准）：
${extra}` : system;
}

function withLessons(system, recentLessons) {
  const lessons = (Array.isArray(recentLessons) ? recentLessons : []).map(item => clip(item, 110)).filter(Boolean).slice(0, 6);
  if (!lessons.length) return system;
  return `${system}

近期高分后验错题教训（含维度归因，打分、评级与写 risks/bearCase 时请对照避坑，不要重复高估同类形态）：
${lessons.map(item => `- ${item}`).join("\n")}`;
}

function createAiSelection({ ai }) {
  async function rankPicks({ picks, market, asOfDate, instructions, recentLessons } = {}, { signal } = {}) {
    const list = sanitizePicks(picks);
    if (!list.length) throw Object.assign(new Error("本轮没有可供 AI 评估的股票"), { code: "AI_NO_INPUT" });
    const cleanMarket = sanitizeMarket(market);
    const system = withInstructions(withLessons(RANK_SYSTEM, recentLessons), instructions);
    const outcomes = await inBatches(list, async batch => {
      const user = JSON.stringify({ asOfDate: String(asOfDate || ""), market: cleanMarket, stocks: batch });
      const result = await ai.chat({ system, user, json: true, temperature: 0.2, maxTokens: 4000, signal });
      return validateRanking(result, batch);
    }, signal);
    const items = outcomes.flatMap(item => item.ok ? item.value : []).sort((a, b) => b.score - a.score || a.code.localeCompare(b.code));
    const missed = list.length - items.length;
    return { asOfDate: String(asOfDate || ""), model: ai.model(), generatedAt: new Date().toISOString(), items, evaluated: items.length, ...(missed ? { missed } : {}) };
  }

  async function dailySummary({ picks, market, asOfDate, strategyCounts, instructions } = {}, { signal } = {}) {
    const list = sanitizePicks(picks);
    if (!list.length) throw Object.assign(new Error("本轮没有选出股票，无法生成总结"), { code: "AI_NO_INPUT" });
    const counts = (Array.isArray(strategyCounts) ? strategyCounts : []).map(item => ({ name: clip(item?.name, 20), count: Number.isInteger(item?.count) ? item.count : 0 }))
      .filter(item => item.name && item.count > 0).slice(0, 40);
    const user = JSON.stringify({ asOfDate: String(asOfDate || ""), market: sanitizeMarket(market), strategyCounts: counts, stocks: list });
    const result = await ai.chat({ system: withInstructions(SUMMARY_SYSTEM, instructions), user, json: true, temperature: 0.4, maxTokens: 3000, signal });
    return { asOfDate: String(asOfDate || ""), model: ai.model(), generatedAt: new Date().toISOString(), ...validateSummary(result, list) };
  }

  async function draftStrategy({ text, patterns } = {}, { signal } = {}) {
    const request = clip(text, 400);
    if (!request) throw Object.assign(new Error("请先用一句话描述想要的选股条件"), { code: "AI_NO_INPUT" });
    const patternList = (Array.isArray(patterns) ? patterns : []).filter(item => item && /^[a-z0-9_]+$/i.test(String(item.id || "")))
      .map(item => ({ id: String(item.id), name: clip(item.name, 24), detail: clip(item.detail, 80) })).slice(0, 80);
    const patternIds = new Set(patternList.map(item => item.id));
    const user = `${strategyCatalogText(patternList)}\n\n用户描述：${request}`;
    const result = await ai.chat({ system: STRATEGY_SYSTEM, user, json: true, temperature: 0.1, maxTokens: 1500, signal });
    // 丢掉无法识别的条件后交给与保存相同的校验；校验不过就把原因告诉用户。
    const known = ref => /^factor:/.test(ref) ? catalog.factors.some(item => `factor:${item.id}` === ref) : /^pattern:/.test(ref) && patternIds.has(ref.slice(8));
    const conditions = (Array.isArray(result?.conditions) ? result.conditions : [])
      .map(item => ({ ref: String(item?.ref || "").trim(), required: item?.required === true })).filter(item => known(item.ref));
    const refs = new Set(conditions.map(item => item.ref));
    const draft = {
      name: clip(result?.name || "AI 生成策略", 20) || "AI 生成策略",
      description: clip(result?.description || request, 80),
      universe: catalog.universes.some(item => item.id === result?.universe) ? result.universe : catalog.defaults.universe,
      conditions,
      requiredAnyGroups: (Array.isArray(result?.requiredAnyGroups) ? result.requiredAnyGroups : [])
        .map(group => [...new Set((Array.isArray(group) ? group : []).map(String).filter(ref => refs.has(ref)))]).filter(group => group.length >= 2)
        .slice(0, catalog.limits.maxRequiredAnyGroups),
      minMatchPercent: Number.isFinite(Number(result?.minMatchPercent)) ? Math.round(Math.min(100, Math.max(0, Number(result.minMatchPercent)))) : catalog.defaults.minMatchPercent,
      filters: result?.filters && typeof result.filters === "object" && !Array.isArray(result.filters) ? result.filters : {}
    };
    const unsupportedTerms = (Array.isArray(result?.unsupportedTerms) ? result.unsupportedTerms : [])
      .map(item => clip(item, 24)).filter(Boolean).slice(0, 5);
    const clarification = clip(result?.clarification, 180);
    const alternatives = (Array.isArray(result?.alternatives) ? result.alternatives : [])
      .map(item => ({ label: clip(item?.label, 24), prompt: clip(item?.prompt, 200) }))
      .filter(item => item.label && item.prompt)
      .slice(0, 3);
    let strategy;
    try { strategy = customStrategy.normalizeCustomStrategy(draft, { patternIds }); }
    catch (error) {
      // 过滤项不合法时去掉过滤再试一次，条件本身仍需有效。
      try { strategy = customStrategy.normalizeCustomStrategy({ ...draft, filters: {} }, { patternIds }); }
      catch {
        if (clarification || alternatives.length || unsupportedTerms.length) {
          return {
            strategy: null,
            needsClarification: true,
            clarification: clarification || clip(result?.notes, 180) || "描述包含当前条件库暂不支持的条件，请补充说明或选用下方替代方案。",
            unsupportedTerms,
            alternatives,
            notes: clip(result?.notes, 200),
            model: ai.model()
          };
        }
        throw Object.assign(new Error(`AI 生成的策略不完整：${error?.message || error}。换个说法再试试`), { code: "AI_BAD_OUTPUT" });
      }
    }
    return {
      strategy: { ...strategy, id: null, origin: "user" },
      notes: clip(result?.notes, 200),
      model: ai.model(),
      ...(unsupportedTerms.length ? { unsupportedTerms } : {}),
      ...(clarification ? { clarification, needsClarification: Boolean(unsupportedTerms.length) } : {}),
      ...(alternatives.length ? { alternatives } : {})
    };
  }

  /** 用户自己挑的股票（体检数据）一起打分；输出与 rankPicks 相同的结构。 */
  async function rankProfiles({ profiles, market, asOfDate, instructions, framework, recentLessons } = {}, { signal } = {}) {
    const list = sanitizeProfiles(profiles);
    if (!list.length) throw Object.assign(new Error("还没有可供 AI 评估的股票"), { code: "AI_NO_INPUT" });
    const cleanMarket = sanitizeMarket(market);
    const evaluations = framework ? new Map(list.map(stock => [stock.code, frameworks.evaluateFramework(framework, stock, cleanMarket)])) : null;
    const baseSystem = framework ? `${PROFILE_RANK_SYSTEM}\n\n${frameworks.frameworkPrompt(framework)}` : PROFILE_RANK_SYSTEM;
    const system = withLessons(baseSystem, recentLessons);
    const outcomes = await inBatches(list, async batch => {
      const stocks = evaluations ? batch.map(stock => ({ ...stock, framework: frameworkInput(evaluations.get(stock.code)) })) : batch;
      const user = JSON.stringify({ asOfDate: String(asOfDate || ""), market: cleanMarket, stocks });
      const result = await ai.chat({ system: withInstructions(system, instructions), user, json: true, temperature: 0.2, maxTokens: framework?.id === "auto" ? 6500 : 5000, signal });
      return evaluations ? validateFrameworkRanking(result, batch, evaluations) : validateRanking(result, batch);
    }, signal);
    // 某一批失败：按框架时这批按基础分给出并注明，没有框架时这批不出分。
    const items = outcomes.flatMap(item => item.ok ? item.value : evaluations ? item.batch.map(stock => {
      const evaluation = evaluations.get(stock.code);
      const score = frameworks.settleScore(evaluation.base, evaluation);
      return { code: stock.code, name: stock.name, score, rating: ratingOf(score), highlights: "", risks: "", nextDay: "", reason: "AI 这一批没有返回，按基础分",
        fallback: true, ...frameworkFields(evaluation, score) };
    }) : []).sort((a, b) => b.score - a.score || a.code.localeCompare(b.code));
    const missed = list.length - items.filter(item => !item.fallback).length;
    return { asOfDate: String(asOfDate || ""), model: ai.model(), generatedAt: new Date().toISOString(), items, evaluated: list.length - missed,
      ...(missed ? { missed } : {}), ...(framework ? { framework: framework.name } : {}) };
  }

  /** 单只股票详细点评：结构与打分条目相同，另加趋势、量能、关键价位三段。 */
  async function reviewStock({ profile, market, instructions, framework } = {}, { signal } = {}) {
    const [stock] = sanitizeProfiles([profile]);
    if (!stock) throw Object.assign(new Error("这只股票的日线数据不足，暂时无法点评"), { code: "AI_NO_INPUT" });
    const cleanMarket = sanitizeMarket(market);
    const evaluation = framework ? frameworks.evaluateFramework(framework, stock, cleanMarket) : null;
    const system = framework ? `${REVIEW_SYSTEM}\n\n${frameworks.frameworkPrompt(framework).replace("每只股票的 framework.base", "输入里 stock.framework.base").replace("每只股票的 framework.situation", "输入里 stock.framework.situation")}` : REVIEW_SYSTEM;
    const user = JSON.stringify({ market: cleanMarket, stock: evaluation ? { ...stock, framework: frameworkInput(evaluation) } : stock });
    const result = await ai.chat({ system: withInstructions(system, instructions), user, json: true, temperature: 0.3, maxTokens: 4200, signal });
    const [item] = evaluation ? validateFrameworkRanking({ items: [{ ...result, code: stock.code }] }, [stock], new Map([[stock.code, evaluation]]))
      : validateRanking({ items: [{ ...result, code: stock.code }] }, [stock]);
    const validStances = new Set(["偏多", "中性", "谨慎", "回避"]);
    const expertVotes = (Array.isArray(result?.expertVotes) ? result.expertVotes : [])
      .map(row => ({
        dimension: clip(row?.dimension, 16),
        stance: validStances.has(row?.stance) ? row.stance : "中性",
        summary: clip(row?.summary, 80)
      }))
      .filter(row => row.dimension && row.summary)
      .slice(0, 4);
    const essence = clip(result?.essence, 120);
    const expectationGap = clip(result?.expectationGap, 220);
    const text = {
      trend: clip(result?.trend, 280),
      volume: clip(result?.volume, 260),
      highlights: clip(result?.highlights, 280),
      risks: clip(result?.risks, 280),
      nextDay: clip(result?.nextDay, 300),
      keyLevels: clip(result?.keyLevels, 280),
      ...(result?.bullCase ? { bullCase: clip(result.bullCase, 240) } : {}),
      ...(result?.bearCase ? { bearCase: clip(result.bearCase, 240) } : {}),
      ...(result?.falsification ? { falsification: clip(result.falsification, 180) } : {}),
      ...(essence ? { essence } : {}),
      ...(expectationGap ? { expectationGap } : {}),
      ...(expertVotes.length ? { expertVotes } : {})
    };
    if (!text.trend && !text.highlights && !text.risks) throw Object.assign(new Error("AI 没有给出可用的点评，请重试或换一个模型"), { code: "AI_BAD_OUTPUT" });
    return { asOfDate: stock.asOfDate, model: ai.model(), generatedAt: new Date().toISOString(), evaluated: 1, items: [{ ...item, ...text }] };
  }

  return { rankPicks, dailySummary, draftStrategy, rankProfiles, reviewStock };
}

module.exports = { createAiSelection, sanitizePicks, sanitizeProfiles, sanitizeMarket, validateFrameworkRanking, BATCH_SIZE, validateRanking, validateSummary, withInstructions, RATINGS, MAX_PICKS };
