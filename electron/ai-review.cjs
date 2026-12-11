"use strict";

/**
 * AI 复盘：在软件算好的复盘数据之上写结论。
 *  1. marketReview —— 专业复盘 → 市场复盘：情绪周期、主线、梯队、指数、次日策略、风险。
 *  2. lookback     —— 回看上一次 AI 市场复盘的判断，用今天的数据逐条核对兑现情况。
 *  3. interpret    —— 涨停生态、炸板观察、板块强度三个页面的「AI 解读」。
 *
 * 发给模型的只有公开行情统计（涨跌家数、涨停/炸板/连板、指数、板块、题材），不含账户、持仓或密钥。
 * 模型输出逐字段校验、限长；主线名称必须来自输入里的板块或题材，回看结论只能是固定的几种。
 */

const { skillCatalogText } = require("./review-skills.cjs");

const clip = (value, max) => {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
};
const clipMultiline = (value, max) => {
  const text = String(value ?? "").replace(/\r\n?/g, "\n").trim();
  if (text.length <= max) return text;
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
};

function createReviewStreamPump(onProgress, computeText, buildEvent, signal = null) {
  if (typeof onProgress !== "function") return null;
  let pendingFull = "";
  let pendingMeta = null;
  let hasPending = false;
  let lastPreview = "";
  let timer = null;
  let closed = false;
  const flush = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (closed || !hasPending) return;
    const full = pendingFull;
    const meta = pendingMeta;
    hasPending = false;
    pendingFull = "";
    pendingMeta = null;
    const text = computeText(full, meta);
    if (text && text !== lastPreview) {
      lastPreview = text;
      onProgress(buildEvent(text));
    }
  };
  const close = (flushPending = false) => {
    if (closed) return;
    if (flushPending) flush();
    if (timer) { clearTimeout(timer); timer = null; }
    hasPending = false;
    pendingFull = "";
    pendingMeta = null;
    closed = true;
  };
  if (signal) signal.addEventListener("abort", () => close(false), { once: true });
  return Object.assign((_delta, full, meta) => {
    if (closed) return;
    pendingFull = typeof full === "string" ? full : "";
    pendingMeta = meta || null;
    hasPending = true;
    if (!timer) {
      timer = setTimeout(flush, 120);
      timer?.unref?.();
    }
  }, { flush, close, resetRound() { if (timer) { clearTimeout(timer); timer = null; } hasPending = false; pendingFull = ""; pendingMeta = null; } });
}
const finite = value => typeof value === "number" && Number.isFinite(value) ? value : null;
const round = (value, digits = 2) => finite(value) === null ? null : Number(value.toFixed(digits));
const pct = value => finite(value) === null ? null : round(value * 100, 1);
const list = (value, max) => (Array.isArray(value) ? value : []).slice(0, max);
const texts = (value, maxItems, maxLength) => list(value, maxItems * 2).map(item => clip(item, maxLength)).filter(Boolean).slice(0, maxItems);
const bad = message => Object.assign(new Error(message), { code: "AI_BAD_OUTPUT" });

const CYCLES = ["冰点", "启动", "发酵", "高潮", "分歧", "退潮", "修复", "混沌"];
const THEME_STAGES = ["预热", "启动", "发酵", "高潮", "分歧", "退潮", "混沌"];
const EXPERT_STANCES = ["偏多", "均衡", "谨慎", "防守", "看空"];
const REVIEW_VERDICTS = ["进攻主线", "只做前排低吸", "控仓观望", "全面防守"];
const INTERPRET_VERDICTS = ["进攻接力", "只做前排低吸", "去弱留强控手", "退潮防守"];
const VERDICTS = ["兑现", "部分兑现", "未兑现", "无法判断"];
const CONFIDENCE = ["高", "中", "低"];

/** 专业复盘快照 → 交给 AI 的精简版（只留统计和名称）。 */
function compactMarketSnapshot(snapshot) {
  const s = snapshot && typeof snapshot === "object" ? snapshot : {};
  const ecology = s.ecology || {};
  const market = s.market || {};
  const fuyao = s.fuyao?.available ? s.fuyao : null;
  return {
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(s.date || "")) ? s.date : "",
    session: clip(s.session?.label || s.session || "", 12),
    softwareRegime: { name: clip(s.regime?.name, 12), posture: clip(s.regime?.posture, 30), score: finite(s.score) },
    dimensions: Object.fromEntries(Object.entries(s.dimensions || {}).filter(([, value]) => finite(value) !== null).slice(0, 10)),
    breadth: market.available === false ? null : { up: finite(market.upCount), down: finite(market.downCount), flat: finite(market.flatCount),
      upRatioPct: pct(market.breadth), averageReturnPct: round(finite(market.averageReturn)) },
    limits: {
      limitUp: finite(ecology.limitUpCount), limitDown: finite(ecology.limitDownCount), failedBoards: finite(ecology.failedBoards),
      failedRatePct: pct(ecology.failedRate), promotionRatePct: pct(ecology.promotionRate), firstBoards: finite(ecology.firstBoards),
      continuationBoards: finite(ecology.continuationBoards), maxHeight: finite(ecology.maxHeight ?? ecology.thsMaxBoards),
      sealRatePct: pct(ecology.sealRate), previousLimitUp: finite(ecology.previousLimitUpCount)
    },
    themes: list(ecology.themes, 6).map(item => ({ reason: clip(item?.reason, 16), count: finite(item?.count) })).filter(item => item.reason),
    indices: list(s.indices, 6).filter(item => item?.available !== false).map(item => ({
      name: clip(item?.name, 8), r1: round(finite(item?.returns?.r1)), r5: round(finite(item?.returns?.r5)),
      aboveMa20: finite(item?.close) !== null && finite(item?.ma20) !== null ? item.close >= item.ma20 : null, volumeRatio: round(finite(item?.volumeRatio)) })),
    sectors: list(s.focusSectors, 8).map(item => ({ name: clip(item?.name, 12), score: finite(item?.score) === null ? null : Math.round(item.score),
      verdict: clip(item?.verdict, 8), relativeReturn: round(finite(item?.relativeReturn)), limitUpSharePct: pct(finite(item?.poolShare)) })).filter(item => item.name),
    leaders: list(s.leaders, 10).map(item => ({ name: clip(item?.name, 8), boards: finite(item?.consecutiveBoards), industry: clip(item?.industry, 10),
      reason: clip(item?.thsReason || "", 20), openBoards: finite(item?.openBoardCount) })).filter(item => item.name),
    hot: fuyao ? list(fuyao.hotLists?.day?.hot || fuyao.hot, 8).map(item => clip(item?.name, 8)).filter(Boolean) : [],
    softwareRisks: texts(s.riskSignals, 6, 50),
    ...(s.previousLookback && (s.previousLookback.summary || s.previousLookback.lessons?.length) ? {
      previousLookback: {
        date: String(s.previousLookback.date || ""),
        hitRatePct: finite(s.previousLookback.hitRatePct),
        summary: clip(s.previousLookback.summary, 60),
        lessons: texts(s.previousLookback.lessons, 3, 50)
      }
    } : {}),
    ...(Array.isArray(s.recentSelectionLessons) && s.recentSelectionLessons.length ? {
      recentSelectionLessons: texts(s.recentSelectionLessons, 4, 80)
    } : {})
  };
}

const MARKET_SYSTEM = `你是资深 A 股盘后复盘分析师。下面是软件收盘（或盘中）算好的市场复盘数据：涨跌家数、涨停/跌停/炸板/晋级率/连板高度、封板率、核心指数、强势板块、连板龙头、涨停题材和热股，以及软件自己的情绪判断（softwareRegime）和风险信号（若有 previousLookback，则是上次复盘的回看准确率与经验教训；若有 recentSelectionLessons，则是近期高分个股后验失误教训）。
核心原则：观点鲜明、基于真实数据权衡当日主矛盾，避免“涨了做多、跌了防守、横盘做T”式的和稀泥废话；同时克制务实，不凭空夸大把握或编造不存在的消息。
要求：
- 严格基于输入数据判断，关键判断引用具体数字，绝不编造新闻、政策、资金流向或个股消息；输入没有的字段留空或省略。若输入含 previousLookback 或 recentSelectionLessons，需主动对照上次与近期选股失误教训，收紧风险提示、避免重复误判。
- headline：一句话核心复盘结论（≤55字，直接点明当下格局与明日重点）。
- primaryCall：明日核心应对定调对象：
  - verdict：从 "进攻主线" | "只做前排低吸" | "控仓观望" | "全面防守" 中选最贴合当日盘面的一项；
  - probabilityPct：对主判断的粗略把握度整数（50–85 之间，把握一般就给 55–65，不要盲目虚高）；
  - mainPath：明日最需要重点推演的主路径（≤150字，说明为什么更偏向这一方向）；
  - soleFocus：明日最值得盯的 1–2 个方向或前排（≤90字）；
  - soleTrap：明日最容易亏钱的坑或应避开的方向（≤90字）；
  - invalidation：失效条件/切换线（≤90字，客观盘面阈值，触发说明主判断不对）。
- cycle.phase：情绪周期阶段，只能是 冰点/启动/发酵/高潮/分歧/退潮/修复/混沌 之一；cycle.reason：依据（≤220字，引用涨停/跌停/炸板/封板率/晋级率/高度数据，若不同意软件判断须写清理由）。
- market：赚钱效应 vs 亏钱效应与资金风格拆解（≤420字，说清今天钱赚在哪、亏在哪）。
- globalAndMacro：外围市场与当日政策/要闻传导（≤280字，无对应数据时输出空字符串""）。
- mainlines：主线方向（最多4个），name 必须来自输入的 sectors 名称或 themes 题材；stage 填 预热/启动/发酵/高潮/分歧/退潮/混沌；leaders 写核心龙头/中军简述（≤40字）；comment 写强度、梯队完整度与持续性研判（≤170字）。
- ladder：连板梯队、高度空间与负反馈拆解（≤320字，含空间板状态、各档断层/晋级率与炸板反馈）。
- indices：核心指数均线位置、量能与大小盘/成长价值风格强弱（≤260字）。
- expertViews：3–4 个不同观察视角（每席 {"role":"短线情绪官|产业主线官|趋势风控官|逆向观察官","stance":"偏多|均衡|谨慎|防守|看空","view":"≤170字，基于本维度真实数据给出直白判断"}）。
- watchTargets：核心标的分层观察表（最多6只，name 必须来自输入的 leaders/hot 或技能结果里的真实股票名称，role 如 空间高标/主线龙头/容量中军/情绪风向标/亏钱警示，note ≤100字写明日观察锚点）。
- scenarios：主次推演（2条）：第 1 条为基准情景，第 2 条为触发失效条件时的应对切换；每条 {"name":"…","trigger":"触发条件(≤70字)","action":"应对动作(≤90字)","invalidation":"失效信号(≤60字)"}。
- keyVariables：明日重点盯的 3–4 个关键验证变量，每条 {"variable":"变量及今日数值(≤35字)","threshold":"确认或推翻判断的阈值(≤80字)"}。
- nextDay：posture 明日总体姿态（≤55字）；focus 明日重点关注（最多5条，每条≤120字）；avoid 明日回避（最多4条，每条≤120字）。
- risks：核心风险清单（最多5条，每条≤120字）。confidence：结论把握，高/中/低。
- 不构成投资建议，不给具体仓位比例，不说保证收益的话。
只输出 JSON：{"headline":"…","primaryCall":{"verdict":"只做前排低吸","probabilityPct":65,"mainPath":"…","soleFocus":"…","soleTrap":"…","invalidation":"…"},"cycle":{"phase":"分歧","reason":"…"},"market":"…","globalAndMacro":"…","mainlines":[{"name":"…","stage":"发酵","leaders":"…","comment":"…"}],"ladder":"…","indices":"…","expertViews":[{"role":"短线情绪官","stance":"谨慎","view":"…"}],"watchTargets":[{"name":"…","role":"主线龙头","note":"…"}],"scenarios":[{"name":"基准情景：分歧回踩主线前排","trigger":"…","action":"…","invalidation":"…"},{"name":"失效切换：放量退潮转防守","trigger":"…","action":"…","invalidation":"…"}],"keyVariables":[{"variable":"…","threshold":"…"}],"nextDay":{"posture":"…","focus":["…"],"avoid":["…"]},"risks":["…"],"confidence":"中"}`;

const MAX_SKILL_ROUNDS = 3;
const MAX_CALLS_PER_ROUND = 5;
/** 复盘技能模式：AI 自主决定调用哪些技能、调用几轮，最后写盘后深度复盘。 */
const AGENT_SYSTEM = `你是资深 A 股盘后复盘分析师。输入 overview 是软件算好的市场概况（涨跌家数、涨停/跌停/炸板/晋级率/连板高度、封板率、指数、强势板块、连板龙头、题材、热股，以及软件自己的情绪判断 softwareRegime 和风险信号）。
你可以调用下面的「复盘技能」获取更完整的盘面、外围、要闻、龙虎榜和历次复盘数据，自己决定先查什么、再查什么：
${skillCatalogText()}

工作方式（每一轮只输出一个 JSON）：
- 需要数据时输出 {"thought":"这一轮想弄清什么（≤60字）","calls":[{"skill":"技能id","args":{…}}]}，一轮最多 ${MAX_CALLS_PER_ROUND} 个技能；软件执行后把结果（skillResults）发给你。
- 信息足够时输出 {"thought":"…","final":{复盘 JSON}}。最多 ${MAX_SKILL_ROUNDS} 轮调用，之后必须给 final。
- 按需查清核心盘面即可（如 limit_reasons、ladder、broken_boards、sector_strength、global_context/market_news、dragon_tiger、hot_stocks、sector_members、stock_check、history_reviews）。
final 的要求（观点鲜明不和稀泥，基于真实数据克制务实）：
- 严格基于 overview 和技能结果判断，引用具体数字，绝不编造新闻、政策、资金流向或个股消息；技能返回“暂不可用”的就跳过该部分。
- headline：一句话核心复盘结论（≤55字）。
- primaryCall：明日核心应对定调：{"verdict":"进攻主线|只做前排低吸|控仓观望|全面防守","probabilityPct":65,"mainPath":"明日最主要推演路径(≤150字)","soleFocus":"明日最值得盯的方向(≤90字)","soleTrap":"明日容易亏钱的坑(≤90字)","invalidation":"失效条件(≤90字)"}。
- cycle.phase 只能是 冰点/启动/发酵/高潮/分歧/退潮/修复/混沌 之一，cycle.reason 写依据（≤220字）。
- market：赚钱效应 vs 亏钱效应与资金风格拆解（≤420字）。globalAndMacro：外围与政策要闻传导（≤280字，未取到填 ""）。
- mainlines：主线方向（最多4个），name 必须是 overview 或技能结果里出现过的板块、概念或涨停原因名称，stage 填 预热/启动/发酵/高潮/分歧/退潮/混沌，leaders 写龙头/中军（≤40字），comment 写强度与持续性研判（≤170字）。
- ladder：连板梯队、高度空间与负反馈拆解（≤320字）。indices：指数均线、量能与风格强弱（≤260字）。
- expertViews：3–4 个不同观察视角（role 为 短线情绪官 / 产业主线官 / 趋势风控官 / 逆向观察官，stance 为 偏多/均衡/谨慎/防守/看空，view ≤170字，基于本维度数据直白表态）。
- watchTargets：核心标的分层观察表（最多6只，name 必须来自 overview 或技能结果中的真实股票名称，role 如 空间高标/主线龙头/容量中军/情绪风向标/亏钱警示，note ≤100字写明日观察要点）。
- scenarios：主次推演（2条）：第 1 条为基准情景，第 2 条为触发失效条件时的切换应对，每条含 name/trigger/action/invalidation。
- keyVariables：明日重点盯的 3–4 个关键变量（每条含 variable/threshold）。
- nextDay：posture 明日总体姿态（≤55字），focus 明日重点关注（最多5条，每条≤120字），avoid 明日回避（最多4条，每条≤120字）。
- risks：核心风险（最多5条，每条≤120字）。confidence：高/中/低。
- 不构成投资建议，不给具体仓位比例，不说保证收益的话。
final 的格式：{"headline":"…","primaryCall":{"verdict":"只做前排低吸","probabilityPct":65,"mainPath":"…","soleFocus":"…","soleTrap":"…","invalidation":"…"},"cycle":{"phase":"分歧","reason":"…"},"market":"…","globalAndMacro":"…","mainlines":[{"name":"…","stage":"发酵","leaders":"…","comment":"…"}],"ladder":"…","indices":"…","expertViews":[{"role":"短线情绪官","stance":"谨慎","view":"…"}],"watchTargets":[{"name":"…","role":"主线龙头","note":"…"}],"scenarios":[{"name":"基准情景：…","trigger":"…","action":"…","invalidation":"…"},{"name":"失效切换：…","trigger":"…","action":"…","invalidation":"…"}],"keyVariables":[{"variable":"…","threshold":"…"}],"nextDay":{"posture":"…","focus":["…"],"avoid":["…"]},"risks":["…"],"confidence":"中"}`;

/** 技能结果里出现过的板块、概念、题材名称（主线名称可以引用它们）。 */
function namesFromResults(results) {
  const names = new Set();
  const visit = (value, depth = 0) => {
    if (depth > 4 || !value || typeof value !== "object") return;
    if (Array.isArray(value)) { value.slice(0, 60).forEach(item => visit(item, depth + 1)); return; }
    for (const key of ["name", "reason"]) if (typeof value[key] === "string" && value[key].length <= 16) names.add(value[key]);
    for (const item of Object.values(value)) visit(item, depth + 1);
  };
  for (const result of results) if (result.ok && ["sector_strength", "limit_reasons", "sector_members"].includes(result.skill)) visit(result.data);
  return [...names];
}

/** 技能结果与概览里出现过的真实股票名称（核心标的表只能引用它们，防止编造）。 */
function stockNamesFromResults(results, input) {
  const names = new Set([
    ...list(input?.leaders, 20).map(item => item?.name).filter(Boolean),
    ...list(input?.hot, 20).filter(Boolean)
  ]);
  const visit = (value, depth = 0) => {
    if (depth > 5 || !value || typeof value !== "object") return;
    if (Array.isArray(value)) { value.slice(0, 60).forEach(item => visit(item, depth + 1)); return; }
    if (typeof value.name === "string" && value.name.length >= 2 && value.name.length <= 12) names.add(value.name);
    if (typeof value.leader === "string" && value.leader.length >= 2 && value.leader.length <= 12) names.add(value.leader);
    for (const item of Object.values(value)) {
      if (typeof item === "string" && /^[\u4e00-\u9fa5A-Za-z0-9*]{2,8}\(次日/.test(item)) {
        names.add(item.split("(")[0]);
      } else {
        visit(item, depth + 1);
      }
    }
  };
  for (const result of results || []) {
    if (result?.ok && ["limit_reasons", "ladder", "broken_boards", "hot_stocks", "dragon_tiger", "anomalies", "sector_members", "stock_check", "sector_strength"].includes(result.skill)) {
      visit(result.data);
    }
  }
  return [...names];
}

const LOOKBACK_SYSTEM = `你是机构级 A 股复盘首席风控官，要对上一次的复盘判断做严格的“事后核对”与偏差归因。输入 previous 是上一次 AI 复盘（日期、情绪周期、主线、次日重点关注、回避、风险），today 是今天软件算好的市场数据。
要求：
- 逐条核对 previous 里可以被今天数据验证的判断（情绪周期、主线是否延续、次日关注/回避方向、风险是否出现），最多 6 条。
- 每条：claim 写原判断（≤80字，来自 previous），result 只能是 兑现/部分兑现/未兑现/无法判断，evidence 写今天的数据依据与偏差原因（≤140字，引用具体数字，区分方向判断错误还是节奏偏早/偏晚）；今天数据无法验证的写“无法判断”，不要猜。
- summary：一句话总评与核心复盘结论（≤160字）；lessons：下次复盘必须执行的纠偏纪律（最多5条，每条≤110字，直指认知盲区或节奏失误，避免空泛说教）。
- 只根据输入数据，不要编造个股涨跌或新闻。
只输出 JSON：{"summary":"…","verdicts":[{"claim":"…","result":"兑现","evidence":"…"}],"lessons":["…"]}`;

const INTERPRET = {
  ecology: { title: "涨停生态", system: `你是资深 A 股短线情绪分析师。下面是当日涨停生态数据（涨停/跌停/炸板数量、封板率、最高连板、涨停原因分布、连板股、热股等）。请按「情绪周期阶段 → 赚钱/亏钱效应拆解 → 题材生命周期与龙头梯队 → 次日竞价与接力策略」做深度专业解读。` },
  "failed-boards": { title: "炸板观察", system: `你是资深 A 股短线博弈分析师。下面是“前一交易日涨停、今日炸板或回落”的观察数据（股票、连板、炸板次数、今日表现、所属题材等）。请深度解读炸板反映的接力亏钱效应与筹码承接力，明确哪些具备弱转强反包观察条件、哪些属于退潮核按钮必须坚决回避。` },
  sectors: { title: "板块强度", system: `你是资深 A 股产业主线策略师。下面是板块强度数据（板块名称、强度分、涨跌幅、涨停家数、领涨股等）。请按题材生命周期（启动/发酵/高潮/分歧/退潮）与主线/轮动辨别标准，深度拆解当前主线归属、高低切节奏与龙头/容量中军结构。` }
};
const INTERPRET_RULES = `
要求（观点鲜明不和稀泥，基于真实数据直接拆解重点）：
- 严格基于输入数据，每条引用具体数字，绝不编造新闻、政策或个股消息。
- verdict：从 "进攻接力" | "只做前排低吸" | "去弱留强控手" | "退潮防守" 中选最贴合当日盘面的一项；
- headline：一句话核心结论（≤55字）；
- soleFocus：明日最值得关注的方向或核心观察点（≤80字）；
- soleTrap：明日最容易亏钱的坑（≤80字）；
- summary：整体格局与核心矛盾拆解（≤240字）；
- points：核心拆解要点（最多6条，每条≤140字，带具体数值）；
- risks：主要风险与亏钱效应预警（最多4条，每条≤110字）；
- watch：明日重点盯的验证信号与失效条件（最多5条，每条≤110字）。
- 不构成投资建议，不给具体仓位比例。
只输出 JSON：{"verdict":"只做前排低吸","headline":"…","soleFocus":"…","soleTrap":"…","summary":"…","points":["…"],"risks":["…"],"watch":["…"]}`;

/** 页面传来的数据：只留字符串、数字、布尔，限深度、限条数，总长度不超过约 12KB。 */
function compactData(value, depth = 0, maxDepth = 4) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? round(value, 3) : null;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return clip(value, 60);
  if (depth >= maxDepth) return null;
  if (Array.isArray(value)) return value.slice(0, 30).map(item => compactData(item, depth + 1, maxDepth)).filter(item => item !== null);
  if (typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value).slice(0, 40)) {
      if (!/^[\w一-龥-]{1,30}$/.test(key) || /key|token|secret|password|cookie/i.test(key)) continue;
      const next = compactData(item, depth + 1, maxDepth);
      if (next !== null && !(Array.isArray(next) && !next.length)) out[key] = next;
    }
    return out;
  }
  return null;
}
function boundedJson(value, limit = 12000, maxDepth = 4) {
  let data = compactData(value, 0, maxDepth);
  let text = JSON.stringify(data);
  // 太长时逐步减少数组条数。
  for (const keep of [20, 12, 8, 5, 3]) {
    if (text.length <= limit) break;
    const shrink = item => Array.isArray(item) ? item.slice(0, keep).map(shrink) : item && typeof item === "object" ? Object.fromEntries(Object.entries(item).map(([k, v]) => [k, shrink(v)])) : item;
    data = shrink(data);
    text = JSON.stringify(data);
  }
  return text.length <= limit * 1.5 ? text : "{}";
}

function validateMarketReview(result, input, extraNames = [], extraStockNames = []) {
  const headline = clip(result?.headline, 70);
  const market = clip(result?.market, 520);
  if (!headline && !market) throw bad("AI 没有给出可用的复盘，请重试或换一个模型");
  const names = new Set([...input.sectors.map(item => item.name), ...input.themes.map(item => item.reason), ...extraNames]);
  const stockNames = new Set([
    ...list(input?.leaders, 20).map(item => item?.name).filter(Boolean),
    ...list(input?.hot, 20).filter(Boolean),
    ...extraStockNames
  ]);
  const phase = CYCLES.includes(result?.cycle?.phase) ? result.cycle.phase : "混沌";
  const globalAndMacro = clip(result?.globalAndMacro, 360);
  const mainlines = list(result?.mainlines, 8).map(item => {
    const stage = THEME_STAGES.includes(item?.stage) ? item.stage : "";
    const leaders = clip(item?.leaders, 56);
    return {
      name: clip(item?.name, 16),
      comment: clip(item?.comment, 220),
      ...(stage ? { stage } : {}),
      ...(leaders ? { leaders } : {})
    };
  })
    .filter(item => item.name && [...names].some(name => name && (name.includes(item.name) || item.name.includes(name))))
    .slice(0, 4);
  const expertViews = list(result?.expertViews, 6).map(item => ({
    role: clip(item?.role, 16),
    stance: EXPERT_STANCES.includes(item?.stance) ? item.stance : "均衡",
    view: clip(item?.view, 220)
  })).filter(item => item.role && item.view).slice(0, 4);
  const watchTargets = list(result?.watchTargets, 10).map(item => ({
    name: clip(item?.name, 12),
    role: clip(item?.role, 16),
    note: clip(item?.note, 130)
  })).filter(item => item.name && item.note && (!stockNames.size || [...stockNames].some(known => known && (known.includes(item.name) || item.name.includes(known))))).slice(0, 6);
  const scenarios = list(result?.scenarios, 4).map(item => ({
    name: clip(item?.name, 20),
    trigger: clip(item?.trigger, 95),
    action: clip(item?.action, 120),
    invalidation: clip(item?.invalidation, 85)
  })).filter(item => item.name && (item.trigger || item.action)).slice(0, 3);
  const keyVariables = list(result?.keyVariables, 6).map(item => ({
    variable: clip(item?.variable, 48),
    threshold: clip(item?.threshold, 110)
  })).filter(item => item.variable && item.threshold).slice(0, 5);
  let primaryCall = null;
  if (result?.primaryCall && typeof result.primaryCall === "object" && !Array.isArray(result.primaryCall)) {
    const rawPc = result.primaryCall;
    const rawProb = typeof rawPc.probabilityPct === "string"
      ? Number(rawPc.probabilityPct.replace(/[^\d.]/g, ""))
      : Number(rawPc.probabilityPct);
    const probabilityPct = Number.isFinite(rawProb) && rawProb > 0 ? Math.max(1, Math.min(99, Math.round(rawProb))) : null;
    const mainPath = clip(rawPc.mainPath, 200);
    const soleFocus = clip(rawPc.soleFocus, 130);
    const soleTrap = clip(rawPc.soleTrap, 130);
    const invalidation = clip(rawPc.invalidation, 130);
    const verdict = REVIEW_VERDICTS.includes(rawPc.verdict) ? rawPc.verdict : "控仓观望";
    if (mainPath || soleFocus || REVIEW_VERDICTS.includes(rawPc.verdict)) {
      primaryCall = { verdict, probabilityPct, mainPath, soleFocus, soleTrap, invalidation };
    }
  }
  return {
    headline, market,
    ...(primaryCall ? { primaryCall } : {}),
    cycle: { phase, reason: clip(result?.cycle?.reason, 260) },
    mainlines,
    ladder: clip(result?.ladder, 380), indices: clip(result?.indices, 320),
    ...(globalAndMacro ? { globalAndMacro } : {}),
    ...(expertViews.length ? { expertViews } : {}),
    ...(watchTargets.length ? { watchTargets } : {}),
    ...(scenarios.length ? { scenarios } : {}),
    ...(keyVariables.length ? { keyVariables } : {}),
    nextDay: { posture: clip(result?.nextDay?.posture, 70), focus: texts(result?.nextDay?.focus, 5, 140), avoid: texts(result?.nextDay?.avoid, 4, 140) },
    risks: texts(result?.risks, 5, 140),
    confidence: CONFIDENCE.includes(result?.confidence) ? result.confidence : "中",
    softwareRegime: input.softwareRegime.name || ""
  };
}

function validateLookback(result) {
  const verdicts = list(result?.verdicts, 10).map(item => ({ claim: clip(item?.claim, 90), result: VERDICTS.includes(item?.result) ? item.result : "无法判断", evidence: clip(item?.evidence, 160) }))
    .filter(item => item.claim).slice(0, 6);
  if (!verdicts.length) throw bad("AI 没有给出可用的回看结论，请重试");
  const judged = verdicts.filter(item => item.result !== "无法判断");
  const hit = judged.reduce((sum, item) => sum + (item.result === "兑现" ? 1 : item.result === "部分兑现" ? 0.5 : 0), 0);
  return { summary: clip(result?.summary, 180), verdicts, lessons: texts(result?.lessons, 5, 120),
    hitRatePct: judged.length ? Math.round(hit / judged.length * 100) : null, judged: judged.length };
}

function validateInterpret(result) {
  const headline = clip(result?.headline, 70);
  const summary = clip(result?.summary, 280);
  const points = texts(result?.points, 6, 160);
  if (!headline && !points.length && !summary) throw bad("AI 没有给出可用的解读，请重试");
  const verdict = INTERPRET_VERDICTS.includes(result?.verdict) ? result.verdict : "";
  const soleFocus = clip(result?.soleFocus, 100);
  const soleTrap = clip(result?.soleTrap, 100);
  return {
    headline,
    ...(verdict ? { verdict } : {}),
    ...(soleFocus ? { soleFocus } : {}),
    ...(soleTrap ? { soleTrap } : {}),
    ...(summary ? { summary } : {}),
    points,
    risks: texts(result?.risks, 4, 120),
    watch: texts(result?.watch, 5, 120)
  };
}

/** 存档用的上一次复盘摘要（交给回看，连同上次的 CIO 唯一硬裁决一并核对兑现情况）。 */
function previousForLookback(review) {
  return review ? {
    date: String(review.asOfDate || ""), headline: clip(review.headline, 70), cycle: review.cycle?.phase || "",
    ...(review.primaryCall ? { primaryCall: review.primaryCall } : {}),
    mainlines: list(review.mainlines, 4).map(item => item.name), posture: clip(review.nextDay?.posture, 70),
    focus: texts(review.nextDay?.focus, 5, 140), avoid: texts(review.nextDay?.avoid, 4, 140), risks: texts(review.risks, 5, 140)
  } : null;
}

function withInstructions(system, instructions) {
  const extra = clip(instructions, 1000);
  return extra ? `${system}\n\n用户的额外要求（请尽量照做；与上面的规则或输出格式冲突时，以上面为准）：\n${extra}` : system;
}

function extractReviewStreamPreview(raw) {
  const text = String(raw || "");
  if (!text) return "";
  const decodeField = (field) => {
    const pattern = new RegExp(`"${field}"\\s*:\\s*"`, "g");
    const match = pattern.exec(text);
    if (!match) return "";
    let out = "";
    for (let i = match.index + match[0].length; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === "\\") {
        if (i + 1 >= text.length) break;
        const next = text[i + 1];
        if (next === "u") {
          if (i + 5 >= text.length) break;
          const hex = text.slice(i + 2, i + 6);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            out += String.fromCharCode(parseInt(hex, 16));
            i += 5;
            continue;
          }
        }
        i += 1;
        if (next === "n") out += "\n";
        else if (next === "t") out += "\t";
        else if (next === "r") out += "";
        else out += next;
      } else if (ch === "\"") {
        break;
      } else {
        out += ch;
      }
    }
    return out.trim();
  };
  const headline = decodeField("headline");
  const body = decodeField("market") || decodeField("summary");
  if (headline && body) return `**${headline}**\n\n${body}`;
  if (headline) return headline;
  if (body) return body;
  return decodeField("thought");
}

const DEEP_REVIEW_WRITER_SYSTEM = `你是资深 A 股盘后复盘分析师。请根据软件采集的盘面数据（overview）、复盘技能返回的明细（skillResults）以及结构化初稿（structuredReview），写一份内容扎实、观点鲜明的纯 Markdown 盘后深度复盘（约 2000–3500 字，不输出 JSON，不写免责声明）。

写作原则：
- **不套固定编号八股模板**：不要机械套用一成不变的「00/01/02/03/04/05」编号章节或固定口号！请根据今天盘面真正最核心的矛盾（比如指数放量突破、高位退潮核按钮、主线高低切换、还是外围冲击）自己决定文章结构、小标题和详略，只在数据密集对比处自然使用简洁表格。
- **观点清晰、不和稀泥**：直白讲清今天钱赚在哪、亏在哪，情绪周期与主线处于什么阶段，明天最偏向的演化方向、最该盯的主攻口、最该躲开的坑，以及客观的失效条件（什么盘面信号出现说明判断错了）。
- **只用真实数据**：所有数字、股票名、板块名、龙虎榜席位与外围数据必须来自输入，缺项直说未取到，绝不编造；不给具体仓位比例。`;

function createAiReview({ ai }) {
  const stamp = (asOfDate, value) => ({ asOfDate, model: ai.model(), generatedAt: new Date().toISOString(), ...value });

  async function writeDeepReport({ input, review, results = [], instructions, signal, onProgress }) {
    const pump = createReviewStreamPump(
      onProgress,
      full => clipMultiline(full, 12000),
      text => ({ channel: "market-review", asOfDate: input.date, phase: "token", text }),
      signal
    );
    try {
      const payload = boundedJson({
        overview: input,
        structuredReview: review,
        skillResults: (results || []).filter(item => item?.ok).map(item => ({ skill: item.skill, summary: item.summary, data: item.data }))
      }, 22000, 7);
      const raw = await ai.chat({
        system: withInstructions(DEEP_REVIEW_WRITER_SYSTEM, instructions),
        user: payload,
        json: false,
        temperature: 0.35,
        maxTokens: 5200,
        signal,
        ...(pump ? { onToken: pump } : {})
      });
      pump?.close(true);
      return clipMultiline(raw, 16000);
    } catch (error) {
      pump?.close(false);
      if (error?.name === "AbortError" || signal?.aborted) throw error;
      return "";
    }
  }

  async function marketReview({ snapshot, instructions, skills, deepReport = false, onProgress } = {}, { signal } = {}) {
    const input = compactMarketSnapshot(snapshot);
    if (!input.date) throw Object.assign(new Error("市场复盘数据还没准备好，请先刷新复盘页"), { code: "AI_NO_INPUT" });
    const isIntraday = /盘中|午间|竞价/.test(String(input.session || ""));
    const sessionInstructions = isIntraday
      ? `${instructions ? `${instructions}\n` : ""}【当前时段说明】当前为「${input.session}」未收盘快照，请按盘中阶段性观察与应对条件表述，勿写成全天最终收盘定论。`
      : instructions;
    if (skills?.runSkill) return skillReview(input, skills, sessionInstructions, signal, onProgress, deepReport);
    const pump = createReviewStreamPump(
      onProgress,
      (full, meta) => extractReviewStreamPreview(full) || String(meta?.reasoning || "").trim(),
      text => ({ channel: "market-review", asOfDate: input.date, phase: "token", text }),
      signal
    );
    let result;
    try {
      result = await ai.chat({ system: withInstructions(MARKET_SYSTEM, sessionInstructions), user: JSON.stringify(input), json: true, temperature: 0.4, maxTokens: 6000, signal, ...(pump ? { onToken: pump } : {}) });
      pump?.close(true);
    } catch (error) {
      pump?.close(false);
      throw error;
    }
    const validated = validateMarketReview(result, input);
    const reportText = deepReport ? await writeDeepReport({ input, review: validated, results: [], instructions: sessionInstructions, signal, onProgress }) : "";
    return stamp(input.date, { ...validated, ...(reportText ? { deepReport: reportText } : {}) });
  }

  /**
   * 技能模式：AI 每轮决定调用哪些技能（最多 3 轮、每轮 5 个），软件执行后把结果发回，AI 信息够了就写复盘。
   * 记录每一轮的思路和调用了哪些技能，界面上可以展开看。
   * AI 一直不给结论时，用已拿到的技能结果再按普通模式写一次。
   */
  async function skillReview(input, skills, instructions, signal, onProgress, deepReport = false) {
    const system = withInstructions(AGENT_SYSTEM, instructions);
    const messages = [{ role: "user", content: JSON.stringify({ overview: input, remainingRounds: MAX_SKILL_ROUNDS }) }];
    const steps = [], results = [];
    const done = new Set();
    const pump = createReviewStreamPump(
      onProgress,
      (full, meta) => {
        const preview = extractReviewStreamPreview(full);
        if (preview) return preview;
        const reasoning = String(meta?.reasoning || "").trim();
        return reasoning ? clip(`思考推理中：${reasoning.replace(/\s+/g, " ").slice(-260)}`, 260) : "";
      },
      text => ({ channel: "market-review", asOfDate: input.date, phase: "token", text }),
      signal
    );
    const emitSteps = (round, extra = {}) => {
      if (typeof onProgress !== "function") return;
      onProgress({
        channel: "market-review",
        asOfDate: input.date,
        phase: "step",
        round,
        steps: steps.filter(step => step.thought || step.calls.length),
        ...extra
      });
    };
    try {
      for (let round = 0; round <= MAX_SKILL_ROUNDS; round += 1) {
        const reply = await ai.chat({
          system, messages, json: true, temperature: 0.3, maxTokens: 6000, signal,
          ...(pump ? { onToken: pump } : {})
        });
        pump?.flush?.();
        const thought = clip(reply?.thought, 80);
        const final = reply?.final && typeof reply.final === "object" ? reply.final : (reply?.headline || reply?.market) ? reply : null;
        if (final) {
          steps.push({ thought, calls: [] });
          emitSteps(round, { thought });
          const validated = validateMarketReview(final, input, namesFromResults(results), stockNamesFromResults(results, input));
          pump?.close(true);
          let reportText = "";
          if (deepReport) {
            emitSteps(round + 1, { thought: "正在撰写机构级盘后深度复盘长文…" });
            reportText = await writeDeepReport({ input, review: validated, results, instructions, signal, onProgress });
          }
          return stamp(input.date, { ...validated, ...(reportText ? { deepReport: reportText } : {}), mode: "skills", steps: steps.filter(step => step.thought || step.calls.length) });
        }
        const calls = list(reply?.calls, 8).map(call => ({ skill: String(call?.skill || ""), args: call?.args && typeof call.args === "object" && !Array.isArray(call.args) ? call.args : {} }))
          .filter(call => call.skill && !done.has(`${call.skill}:${JSON.stringify(call.args)}`)).slice(0, MAX_CALLS_PER_ROUND);
        if (round === MAX_SKILL_ROUNDS || !calls.length) {
          if (round === MAX_SKILL_ROUNDS) break;
          messages.push({ role: "assistant", content: JSON.stringify(reply || {}) }, { role: "user", content: JSON.stringify({ instruction: "请调用技能，或直接输出 final。" }) });
          continue;
        }
        calls.forEach(call => done.add(`${call.skill}:${JSON.stringify(call.args)}`));
        const pendingCalls = calls.map(call => ({
          skill: call.skill,
          name: call.skill,
          ok: true,
          summary: "正在调用技能取数...",
          args: clip(JSON.stringify(call.args), 60)
        }));
        emitSteps(round, { thought, pendingStep: { thought, calls: pendingCalls } });
        const outcome = await Promise.all(calls.map(call => skills.runSkill(call.skill, call.args, { signal })));
        results.push(...outcome);
        steps.push({ thought, calls: outcome.map((item, index) => ({ skill: item.skill, name: item.name, ok: item.ok, summary: item.summary, args: clip(JSON.stringify(calls[index].args), 60) })) });
        emitSteps(round, { thought });
        const remaining = MAX_SKILL_ROUNDS - round - 1;
        messages.push({ role: "assistant", content: JSON.stringify({ thought, calls }) },
          { role: "user", content: boundedJson({ skillResults: outcome.map(item => ({ skill: item.skill, ok: item.ok, summary: item.summary, data: item.data })), remainingRounds: remaining,
            ...(remaining === 0 ? { instruction: "调用次数已用完，下一步必须输出 final。" } : {}) }, 18000, 7) });
      }
      // 兜底：AI 没给结论，用已拿到的技能结果按普通模式写一次。
      const fallback = await ai.chat({ system: withInstructions(MARKET_SYSTEM, instructions), json: true, temperature: 0.4, maxTokens: 6000, signal,
        ...(pump ? { onToken: pump } : {}),
        user: boundedJson({ ...input, skillResults: results.filter(item => item.ok).map(item => ({ skill: item.skill, summary: item.summary, data: item.data })) }, 20000, 7) });
      const validated = validateMarketReview(fallback, input, namesFromResults(results), stockNamesFromResults(results, input));
      pump?.close(true);
      const reportText = deepReport ? await writeDeepReport({ input, review: validated, results, instructions, signal, onProgress }) : "";
      return stamp(input.date, { ...validated, ...(reportText ? { deepReport: reportText } : {}), mode: "skills", steps: steps.filter(step => step.thought || step.calls.length) });
    } catch (error) {
      pump?.close(false);
      throw error;
    }
  }

  async function lookback({ previous, snapshot } = {}, { signal } = {}) {
    const before = previousForLookback(previous);
    if (!before?.date) throw Object.assign(new Error("还没有更早的 AI 市场复盘可以回看：先在之前的交易日生成一次"), { code: "AI_NO_INPUT" });
    const today = compactMarketSnapshot(snapshot);
    if (!today.date) throw Object.assign(new Error("市场复盘数据还没准备好，请先刷新复盘页"), { code: "AI_NO_INPUT" });
    const result = await ai.chat({ system: LOOKBACK_SYSTEM, user: JSON.stringify({ previous: before, today }), json: true, temperature: 0.2, maxTokens: 3000, signal });
    return stamp(today.date, { previousDate: before.date, previousHeadline: before.headline, ...validateLookback(result) });
  }

  async function interpret({ kind, data, asOfDate, instructions, onProgress } = {}, { signal } = {}) {
    const spec = INTERPRET[kind];
    if (!spec) throw Object.assign(new TypeError("不支持的解读类型"), { code: "INVALID_IPC_PAYLOAD" });
    const user = boundedJson(data);
    if (user.length < 10) throw Object.assign(new Error("页面数据还没加载好，请稍后再试"), { code: "AI_NO_INPUT" });
    const pump = createReviewStreamPump(
      onProgress,
      (full, meta) => extractReviewStreamPreview(full) || String(meta?.reasoning || "").trim(),
      text => ({ channel: "interpret", kind, asOfDate: String(asOfDate || ""), phase: "token", text }),
      signal
    );
    let result;
    try {
      result = await ai.chat({ system: withInstructions(`${spec.system}\n${INTERPRET_RULES}`, instructions), user, json: true, temperature: 0.4, maxTokens: 2800, signal, ...(pump ? { onToken: pump } : {}) });
      pump?.close(true);
    } catch (error) {
      pump?.close(false);
      throw error;
    }
    return stamp(String(asOfDate || ""), { kind, title: spec.title, ...validateInterpret(result) });
  }

  return { marketReview, lookback, interpret };
}

module.exports = { createAiReview, compactMarketSnapshot, boundedJson, validateMarketReview, validateLookback, validateInterpret, previousForLookback, VERDICTS };
