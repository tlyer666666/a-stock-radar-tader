import { parseEntryZone, type QuickPlanTarget } from "../../components/QuickPlanModal";

/** 「我的股票」AI 打分：清单整理和体检数据的文字展示。 */
export const AI_CUSTOM_MAX = 40;

const fmtNum = (value: unknown, digits = 2): string | null =>
  typeof value === "number" && Number.isFinite(value) ? value.toFixed(digits) : null;

const signed = (value: number | null | undefined, suffix = "%") =>
  typeof value !== "number" || !Number.isFinite(value) ? "--" : `${value > 0 ? "+" : ""}${value.toFixed(2)}${suffix}`;

/** 体检数据的几条要点：近 5/20 日涨幅、量比、多周期、筹码套牢、赔率 R:R、相对强弱 RS、基本面与公告。 */
export function profileFacts(profile: Partial<AiStockProfile> | undefined): string[] {
  if (!profile) return [];
  const facts = [`近5日 ${signed(profile.return5)}`, `近20日 ${signed(profile.return20)}`];
  const volText = fmtNum(profile.volumeRatio, 2);
  if (volText !== null) facts.push(`量比 ${volText}`);
  if (profile.ecologicalRole) facts.push(`角色：${profile.ecologicalRole}`);
  if (profile.weekly?.resonance) {
    const posText = fmtNum(profile.weekly.pos120Pct, 0);
    facts.push(`${profile.weekly.resonance}${posText !== null ? `(120日分位${posText}%)` : ""}`);
  }
  const rrText = fmtNum(profile.riskReward?.rrRatio, 2);
  if (rrText !== null) {
    facts.push(`赔率 R:R ${rrText}:1${profile.riskReward?.rrGrade ? `(${profile.riskReward.rrGrade})` : ""}`);
  }
  if (profile.chip?.pressureLevel) {
    const ovText = fmtNum(profile.chip.overheadPressurePct, 0);
    const av20Text = fmtNum(profile.chip.avwap20, 2);
    facts.push(`上方套牢${profile.chip.pressureLevel}${ovText !== null ? `(${ovText}%)` : ""}${av20Text !== null ? ` · 20日成本 ${av20Text}` : ""}`);
  }
  if (typeof profile.relativeStrength?.rs20 === "number" && Number.isFinite(profile.relativeStrength.rs20)) {
    facts.push(`20日相对${profile.relativeStrength.benchName || "沪深300"} ${signed(profile.relativeStrength.rs20)}`);
  }
  if (profile.fundamentals) {
    const f = profile.fundamentals;
    const peText = fmtNum(f.peTtm, 1);
    const roeText = fmtNum(f.roePct, 1);
    const fParts = [
      f.qualityGrade ? `基本面${f.qualityGrade}` : "",
      peText !== null ? `PE ${peText}` : "",
      typeof f.netProfitYoyPct === "number" && Number.isFinite(f.netProfitYoyPct) ? `净利${signed(f.netProfitYoyPct)}` : "",
      roeText !== null ? `ROE ${roeText}%` : "",
      f.redFlags?.length ? `预警:${f.redFlags[0]}` : ""
    ].filter(Boolean);
    if (fParts.length) facts.push(fParts.join(" "));
  }
  if (profile.trend) facts.push(profile.trend);
  if (profile.consecutiveBoards && profile.consecutiveBoards > 0) facts.push(`${profile.consecutiveBoards}连板`);
  else if (profile.daysSinceLimit !== null && profile.daysSinceLimit !== undefined) facts.push(`距最近涨停 ${profile.daysSinceLimit} 天`);
  if (profile.limitUps20) facts.push(`近20日涨停 ${profile.limitUps20} 次`);
  if (profile.limitReason) facts.push(`涨停原因：${profile.limitReason}`);
  const notices = profile.announcements ? profile.announcements.length : profile.noticeCount;
  if (profile.announcementsAvailable === false) facts.push("公告未取到");
  else if (typeof notices === "number") {
    const negative = profile.announcements ? profile.announcements.filter(item => item.direction === "利空" || item.direction === "多空交织").length : profile.noticeNegative || 0;
    const severe = profile.announcements ? profile.announcements.some(item => item.risk >= 3) : profile.noticeRisk === true;
    facts.push(notices ? `近30天公告 ${notices} 条${negative ? `（利空 ${negative}）` : ""}${severe ? "，有重大风险公告" : ""}` : "近30天无公告");
  }
  return facts;
}

export { signed as signedPercent };

/**
 * 把新股票并进清单：去重、只收 6 位代码、总数不超过 40。
 * 返回新清单，以及新加了几只、因重复或超额没加的有几只。
 */
export function mergeCustomStocks(list: AiCustomStock[], additions: Array<{ code: string; name?: string | undefined }>, max = AI_CUSTOM_MAX) {
  const next = [...list];
  let added = 0, duplicate = 0, overflow = 0;
  for (const item of additions) {
    const code = String(item?.code || "").trim();
    if (!/^\d{6}$/.test(code)) continue;
    if (next.some(existing => existing.code === code)) { duplicate += 1; continue; }
    if (next.length >= max) { overflow += 1; continue; }
    next.push({ code, name: String(item.name || code).replace(/\s+/g, "").slice(0, 12) || code });
    added += 1;
  }
  return { list: next, added, duplicate, overflow };
}

export function applyCustomListMutation(list: AiCustomStock[], operation: AiCustomListMutation): AiCustomListMutationResult {
  if (operation.kind === "add") return { ...mergeCustomStocks(list, operation.items), removed: [] };
  const codes = new Set(operation.codes);
  return { list: list.filter(item => !codes.has(item.code)), removed: list.filter(item => codes.has(item.code)), added: 0, duplicate: 0, overflow: 0 };
}

/** 导入结果的一句话提示。 */
export function mergeNotice(source: string, result: { added: number; duplicate: number; overflow: number }) {
  const parts = [`从${source}加入 ${result.added} 只`];
  if (result.duplicate) parts.push(`${result.duplicate} 只已在清单里`);
  if (result.overflow) parts.push(`${result.overflow} 只因清单已满 ${AI_CUSTOM_MAX} 只没加`);
  return `${parts.join("，")}。`;
}

/** 把 AI 选股（策略候选 / 我的股票）的点评与六维体检映射成预填价位的「今日驾驶舱」计划参数。 */
export function buildAiQuickPlanTarget(input: {
  code: string;
  name: string;
  secid?: string | undefined;
  referencePrice?: number | null | undefined;
  asOf?: string | undefined;
  ai?: AiRankItem | null | undefined;
  profile?: Partial<AiStockProfile> | undefined;
  source?: string | undefined;
}): QuickPlanTarget {
  const refPrice = typeof input.referencePrice === "number" && Number.isFinite(input.referencePrice) && input.referencePrice > 0
    ? input.referencePrice
    : (typeof input.profile?.latest === "number" && Number.isFinite(input.profile.latest) && input.profile.latest > 0 ? input.profile.latest : null);
  const atrPct = input.profile?.riskReward?.atrPct;
  const atr = refPrice !== null && typeof atrPct === "number" && Number.isFinite(atrPct) && atrPct > 0
    ? Math.round(refPrice * atrPct) / 100
    : null;
  const parsedEntry = parseEntryZone(input.ai?.tradePlan?.entryZone);
  const aiStop = input.ai?.tradePlan?.stopPrice;
  const rrStop = input.profile?.riskReward?.stopPrice;
  const aiTarget = input.ai?.tradePlan?.targetPrice;
  const rrTarget = input.profile?.riskReward?.target1Price;
  const initialStopPrice = typeof aiStop === "number" && Number.isFinite(aiStop) && aiStop > 0
    ? aiStop
    : (typeof rrStop === "number" && Number.isFinite(rrStop) && rrStop > 0 ? rrStop : null);
  const initialTargetPrice = typeof aiTarget === "number" && Number.isFinite(aiTarget) && aiTarget > 0
    ? aiTarget
    : (typeof rrTarget === "number" && Number.isFinite(rrTarget) && rrTarget > 0 ? rrTarget : null);
  const hasAiPlan = Boolean(parsedEntry.low || (typeof aiStop === "number" && Number.isFinite(aiStop) && aiStop > 0) || (typeof aiTarget === "number" && Number.isFinite(aiTarget) && aiTarget > 0));
  const hasRrPlan = Boolean((typeof rrStop === "number" && Number.isFinite(rrStop) && rrStop > 0) || (typeof rrTarget === "number" && Number.isFinite(rrTarget) && rrTarget > 0));
  const noteParts = [
    input.ai?.falsification ? `证伪：${input.ai.falsification}` : "",
    input.ai?.highlights || (input.ai ? `AI评分 ${input.ai.score} (${input.ai.rating})` : "")
  ].filter(Boolean);
  return {
    code: input.code,
    name: input.name,
    secid: input.secid,
    referencePrice: refPrice,
    atr,
    asOf: input.asOf,
    initialBuyLow: parsedEntry.low,
    initialBuyHigh: parsedEntry.high,
    initialStopPrice,
    initialTargetPrice,
    planSourceLabel: hasAiPlan ? "AI 交易计划" : hasRrPlan ? "ATR 赔率测算" : undefined,
    defaultNote: (noteParts.join(" · ") || "AI 候选关注").slice(0, 120),
    source: input.source || "AI 打分"
  };
}

/** 把 AI 选股的评分、生态位、多空看点与交易计划带入 AI 问股上下文，避免重复铺垫。 */
export function buildAiAgentContext(origin: string, ai: AiRankItem | null | undefined): Record<string, unknown> {
  if (!ai) return { origin };
  return {
    origin,
    aiScore: ai.score,
    aiRating: ai.rating,
    ...(ai.role ? { role: ai.role } : {}),
    ...(ai.highlights ? { highlights: ai.highlights } : {}),
    ...(ai.risks ? { risks: ai.risks } : {}),
    ...(ai.falsification ? { falsification: ai.falsification } : {}),
    ...(ai.tradePlan ? { tradePlan: ai.tradePlan } : {})
  };
}
