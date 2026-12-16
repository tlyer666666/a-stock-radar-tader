/** AI 问股页面的纯逻辑：快捷问题、立场配色、步骤摘要、跨页面带股票过来。 */
import { inferAssetType } from "../../domain/securityIdentifiers";

export type QuickTaskContext = { costPrice?: number | null | undefined };
export type FocusKind = "stock" | "etf" | "sector" | "market" | "none";
export type QuickTask = { id: string; label: string; hint: string; needsStock: boolean; send: boolean; kinds?: FocusKind[]; mode?: AgentAnalysisMode | undefined; prompt: (focus: AgentFocus | null, context?: QuickTaskContext) => string };

export const MARKET_FOCUS: AgentFocus = { kind: "market", code: "", name: "大盘" };
export const focusKind = (focus: AgentFocus | null | undefined): FocusKind => focus ? focus.kind || "stock" : "none";
export const hasSecurity = (focus: AgentFocus | null | undefined) => Boolean(focus && /^\d{6}$/.test(focus.code) && (focusKind(focus) === "stock" || focusKind(focus) === "etf"));
export const focusLabel = (focus: AgentFocus | null | undefined) => !focus ? "" : focus.kind === "market" ? "大盘" : focus.kind === "sector" ? `${focus.name} 板块` : `${focus.name} ${focus.code}`;

const nameOf = (focus: AgentFocus | null) => focus ? focus.name || focus.code : "这只股票";

/** 快捷问题：需要先选股票的在没选时不能点；「持仓诊断」只填进输入框，让用户补上成本价再发。 */
export const QUICK_TASKS: QuickTask[] = [
  { id: "roundtable", label: "专家圆桌会诊", hint: "基本面、行业同业、量价筹码、风控排雷四视角并行深研再综合", needsStock: true, send: true, mode: "roundtable",
    prompt: focus => `请对${nameOf(focus)}做一次专家圆桌会诊，从基本面与估值、行业同业对比、量价筹码资金和逆向排雷四个视角综合研判，帮我看清它眼下最核心的矛盾、关键价位和应对思路。` },
  { id: "full", label: "全面分析（深度研报）", hint: "结合财务估值、同业对比、筹码资金与走势做全面拆解", needsStock: true, send: true,
    prompt: focus => `请全面分析一下${nameOf(focus)}：结合当前基本面与估值、同业对比、筹码资金和走势结构，帮我看清这只股现在的核心逻辑、主要风险点、关键价位和值不值得关注。` },
  { id: "short_term", label: "短线怎么样", hint: "聚焦短线情绪、板块身位、分时承接与近几日节奏", needsStock: true, send: true,
    prompt: focus => `${nameOf(focus)}短线怎么样？结合今天大盘情绪、所属板块强弱、分时承接和短期量价筹码，说说未来几天有没有短线机会、要注意什么风险和关键价位？` },
  { id: "bull_bear", label: "多空辩论与排雷", hint: "正反两面交锋，权衡胜负手并排查潜在隐患", needsStock: true, send: true,
    prompt: focus => `帮我对${nameOf(focus)}做一次多空辩论和排雷：看多最硬的理由是什么、看空最致命的隐患在哪？综合下来你更倾向哪一边，关键验证位和止损线怎么看？` },
  { id: "peer_compare", label: "同业横向对标", hint: "对比同板块龙头/中军，辨别真核心还是跟风", needsStock: true, send: true,
    prompt: focus => `把${nameOf(focus)}放到所属行业里做横向对标：它在行业里排第几、相对板块和沪深300的超额收益(RS)如何、和行业龙头或高成交中军相比有什么优势与短板？如果看好这个方向，为什么选它而不是同行？` },
  { id: "chip_rr", label: "筹码与赔率测算", hint: "AVWAP成本、套牢盘厚度、ATR止损与精确R:R", needsStock: true, send: true,
    prompt: focus => `分析一下${nameOf(focus)}的周/日多周期共振、20/60日AVWAP成本、主筹码峰与上方套牢盘厚度，并用具体价位算出止损位、目标位与盈亏比 R:R，判断当前出手的赔率值不值得做。` },
  { id: "fundamental_audit", label: "基本面排雷与估值", hint: "业绩拐点、ROE、现金流含金量、PE/PEG与公告排雷", needsStock: true, send: true,
    prompt: focus => `帮我对${nameOf(focus)}做一次财务排雷与估值体检：最近几期营收与净利润同比是加速还是放缓、ROE与毛利率趋势如何、经营现金流能否覆盖盈利、当前 PE(TTM)/PB/PEG 贵不贵、近期有没有财务或公告硬伤？` },
  { id: "plan", label: "明天怎么做", hint: "结合短期节奏、筹码压力与盈亏比给应对思路", needsStock: true, send: true,
    prompt: focus => `${nameOf(focus)}明天怎么看、怎么应对比较合适？结合当前走势结构、筹码压力和盈亏比，说说你最看重的演化方向、关注价位以及什么情况说明判断错了。` },
  { id: "technical", label: "技术面", hint: "均线、MACD、RSI、K线形态、支撑压力", needsStock: true, send: true,
    prompt: focus => `看看${nameOf(focus)}的技术面：均线排列、MACD、RSI、量能和最近的K线形态，支撑位和压力位在哪？` },
  { id: "emotion", label: "短线地位", hint: "涨停、龙虎榜、热榜、异动", needsStock: true, send: true,
    prompt: focus => `${nameOf(focus)}在短线资金里是什么地位？涨停、炸板、龙虎榜、热榜排名和异动原因分别怎样？` },
  { id: "news", label: "消息面", hint: "公告与资讯的利好利空", needsStock: true, send: true,
    prompt: focus => `${nameOf(focus)}最近有哪些公告和资讯？分别对股价是利好还是利空，影响大不大？` },
  { id: "sector", label: "板块地位", hint: "板块强弱、个股排名、龙头", needsStock: true, send: true,
    prompt: focus => `${nameOf(focus)}所在板块今天强不强？它在板块里排第几，板块龙头是谁，和龙头比怎么样？` },
  { id: "signals", label: "策略信号", hint: "软件策略库与打分框架怎么看", needsStock: true, send: true,
    prompt: focus => `软件的选股策略和打分框架对${nameOf(focus)}怎么看？命中了哪些策略，理由和失效价是多少，基础分多少？` },
  { id: "holding", label: "持仓诊断", hint: "填上成本价再发送", needsStock: true, send: false,
    prompt: (focus, ctx) => ctx?.costPrice && ctx.costPrice > 0
      ? `我持有${nameOf(focus)}，成本价 ${ctx.costPrice} 元，帮我诊断一下现在该怎么办：继续持有、减仓还是止损，依据是什么？`
      : `我持有${nameOf(focus)}，成本价 元，帮我诊断一下现在该怎么办：继续持有、减仓还是止损，依据是什么？` },
  { id: "intraday", label: "做T思路", hint: "结合分时给出高抛低吸价位", needsStock: true, send: true,
    prompt: focus => `我持有${nameOf(focus)}的底仓，想今天做T。结合今天的分时走势、均价线、量能和关键价位，告诉我今天更适合倒T（先卖后买）还是正T（先买后卖），高抛和低吸的参考价位，以及什么情况下今天不要做T。` },
  { id: "market_roundtable", label: "大盘专家圆桌", hint: "宏观外围、指数风格、情绪主线、风险排查四视角综合研判", needsStock: false, send: true, kinds: ["none", "market"], mode: "roundtable",
    prompt: () => "请对当前A股大盘做一次专家圆桌深度研判：综合隔夜外围与政策要闻、主要指数结构与大小盘风格、短线情绪周期与主线板块，帮我看清接下来几天最值得关注的方向、需要避开的坑和关键验证点位。" },
  { id: "market", label: "今日市场", hint: "情绪、主线、强弱板块", needsStock: false, send: true, kinds: ["none", "market"],
    prompt: () => "今天A股短线情绪怎么样？主线题材是什么，最强的板块和龙头是谁，接下来要注意什么？" },
  { id: "market_regime", label: "大盘研判", hint: "进攻、均衡还是防守", needsStock: false, send: true, kinds: ["none", "market"],
    prompt: () => "现在大盘应该进攻、均衡还是防守？看上证、创业板、沪深300、中证全指相对 20/60 日线的位置，涨跌停家数和领涨板块，给出关键点位和判断失效的条件。" },
  { id: "sentiment", label: "情绪周期", hint: "冰点、发酵、高潮、退潮", needsStock: false, send: true, kinds: ["none", "market"],
    prompt: () => "短线情绪现在处在冰点、发酵、高潮还是退潮？用涨停跌停家数、炸板、封板率和最高连板说明依据，接下来要盯哪些转折信号？" },
  { id: "style", label: "风格切换", hint: "大小盘、成长价值谁强", needsStock: false, send: true, kinds: ["none", "market"],
    prompt: () => "最近是大盘股强还是小盘股强、成长还是价值强？对比创业板指、沪深300 和中证全指，再看领涨行业和主题 ETF，风格可能怎么切换？" },
  { id: "etf_pick", label: "挑 ETF", hint: "按主题挑规模大、溢价低的", needsStock: false, send: true, kinds: ["none", "market"],
    prompt: () => "今天最强的主题 ETF 有哪些？帮我挑出规模大、成交活跃、溢价不高的，说明各自的风险。" },
  { id: "sector_lifecycle", label: "题材生命周期拆解", hint: "判断板块所处阶段，梳理龙头、中军与跟风分层", needsStock: true, send: true, kinds: ["sector"], mode: "roundtable",
    prompt: focus => `深度拆解一下${nameOf(focus)}板块：它目前处在题材周期的什么阶段、持续性怎么样，板块里的龙头、中军、补涨和跟风分别怎么分布，接下来该怎么应对和警惕走弱信号？` },
  { id: "sector_view", label: "板块怎么看", hint: "强弱、涨停、龙头、是否主线", needsStock: true, send: true, kinds: ["sector"],
    prompt: focus => `${nameOf(focus)}板块今天强不强？成分股涨跌家数和涨停家数、龙头是谁、是不是市场主线，接下来怎么看，什么情况说明它走弱了？` },
  { id: "sector_etf", label: "对应 ETF", hint: "有没有跟踪这个方向的 ETF", needsStock: true, send: true, kinds: ["sector"],
    prompt: focus => `有没有跟踪${nameOf(focus)}方向的 ETF？比较规模、成交额和溢价率，哪只更合适？` },
  { id: "etf_buy", label: "能不能买", hint: "溢价、规模、流动性、所处位置", needsStock: true, send: true, kinds: ["etf"],
    prompt: focus => `${nameOf(focus)}现在能买吗？看溢价率、规模和成交额、近期走势和跟踪方向的位置，给出合适的买入价位或条件，以及放弃的条件。` },
  { id: "etf_compare", label: "同类比较", hint: "同方向 ETF 选哪只", needsStock: true, send: true, kinds: ["etf"],
    prompt: focus => `和${nameOf(focus)}跟踪同一方向的 ETF 有哪些？比较规模、成交额和溢价率，哪只更合适？` }
];

const STOCK_ONLY = new Set(["roundtable", "full", "short_term", "bull_bear", "peer_compare", "chip_rr", "fundamental_audit", "plan", "emotion", "news", "sector", "signals", "holding", "intraday"]);

/** 按分析对象挑快捷问题：个股、ETF、板块、大盘或还没选。 */
export function tasksFor(focus: AgentFocus | null): QuickTask[] {
  const kind = focusKind(focus);
  return QUICK_TASKS.filter(task => task.kinds ? task.kinds.includes(kind) : kind === "stock" || (kind === "etf" && !STOCK_ONLY.has(task.id)));
}

export function stanceTone(stance: AgentStance | undefined): "up" | "down" | "flat" | "warn" | "" {
  if (stance === "偏多") return "up";
  if (stance === "偏空") return "down";
  if (stance === "回避") return "warn";
  if (stance === "中性") return "flat";
  return "";
}

/** 「查了 N 项数据：实时行情、日线体检…」 */
export function stepsSummary(steps: AgentStep[] | undefined): string {
  const calls = (steps || []).flatMap(step => step.calls);
  if (!calls.length) return "";
  const names = [...new Set(calls.map(call => call.name || call.tool))];
  const failed = calls.filter(call => call.status === "failed").length;
  return `查了 ${calls.length} 项数据：${names.slice(0, 6).join("、")}${names.length > 6 ? " 等" : ""}${failed ? `（${failed} 项没取到）` : ""}`;
}

export function formatDuration(ms: number | undefined): string {
  if (!Number.isFinite(ms) || (ms as number) < 0) return "";
  const seconds = Math.round((ms as number) / 1000);
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

/** 对话列表里的时间：今天显示时分，今年显示月日，否则显示日期。 */
export function shortTime(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  const day = (value: Date) => new Date(value.getTime() + 8 * 3600000).toISOString().slice(0, 10);
  const text = new Date(date.getTime() + 8 * 3600000).toISOString();
  if (day(date) === day(now)) return text.slice(11, 16);
  if (text.slice(0, 4) === day(now).slice(0, 4)) return `${Number(text.slice(5, 7))}月${Number(text.slice(8, 10))}日`;
  return text.slice(0, 10);
}

/** 识别 6 位代码 A 股、场内基金（ETF/LOF/REITs）与可转债。 */
export function focusFromSecurity(security: { code?: string; name?: string; assetType?: string | undefined } | null | undefined): AgentFocus | null {
  const code = String(security?.code || "");
  if (!/^\d{6}$/.test(code)) return null;
  if (security?.assetType && security.assetType !== "stock" && security.assetType !== "etf" && security.assetType !== "convertibleBond") return null;
  const isEtf = security?.assetType === "etf" || (!security?.assetType && /^(?:5\d{5}|15\d{4}|16\d{4}|18[04]\d{3})$/.test(code));
  const name = String(security?.name || code).replace(/\s+/g, "").slice(0, 12) || code;
  return isEtf ? { kind: "etf", code, name } : { code, name };
}

/** 失败那条回答对应的提问（「重试」用）。 */
export function questionBefore(messages: AgentMessage[], answerId: string): AgentMessage | null {
  const index = messages.findIndex(item => item.id === answerId);
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) if (messages[cursor]?.role === "user") return messages[cursor] ?? null;
  return null;
}

// 从个股页「AI 问股深入分析」带股票过来：App 注册打开方法，个股页只在有打开方法时显示按钮。
type Handoff = {
  focus: AgentFocus;
  task: string;
  prompt?: string | undefined;
  title?: string | undefined;
  analysisMode?: AgentAnalysisMode | undefined;
  userContext?: Record<string, unknown> | undefined;
};
let pending: Handoff | null = null;
let opener: (() => void) | null = null;
export function registerAgentOpener(open: (() => void) | null) { opener = open; }
export function canOpenAgent() { return Boolean(opener); }
function notifyAgentNavigate() {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
    try { window.dispatchEvent(new CustomEvent("a-stock-radar:agent-navigate")); } catch { /* ignore */ }
  }
}
/** 只切到 AI 问股页（要打开哪段对话由调用方事先记好）。 */
export function openAgentPage() { if (!opener) return false; opener(); notifyAgentNavigate(); return true; }

let pendingConversationId: string | null = null;
/** 从别的页面（如随心记）打开 AI 问股里的某段对话接着追问。 */
export function openAgentConversation(id: string) {
  pendingConversationId = id;
  return openAgentPage();
}
export function consumePendingAgentConversation(): string | null {
  const id = pendingConversationId;
  pendingConversationId = null;
  return id;
}
export function openAgentFor(security: { code: string; name: string; assetType?: string | undefined }, task = "full", userContext?: Record<string, unknown>) {
  // ETF 详情页带过来的要保留 etf 类型，走 etf_quote 预读和 ETF 快捷问题；其余按个股处理。
  const effectiveAssetType = security.assetType ?? inferAssetType(security.code);
  const focus = focusFromSecurity({ code: security.code, name: security.name, assetType: effectiveAssetType === "etf" ? "etf" : "stock" });
  if (!focus || !opener) return false;
  pending = { focus, task, ...(userContext && Object.keys(userContext).length ? { userContext } : {}) };
  opener();
  notifyAgentNavigate();
  return true;
}
/** 带着具体场景定制问题跳转到 AI 问股（如多股同列横向对比、炸板分歧诊断、多因子选股复核、大盘快讯解读）。 */
export function openAgentWithPrompt(
  target: { code: string; name: string; assetType?: string | undefined } | { kind: "market"; name?: string | undefined },
  prompt: string,
  options?: { title?: string | undefined; analysisMode?: AgentAnalysisMode | undefined; userContext?: Record<string, unknown> | undefined }
) {
  const focus: AgentFocus | null = "kind" in target
    ? MARKET_FOCUS
    : focusFromSecurity({ code: target.code, name: target.name, assetType: target.assetType === "etf" ? "etf" : "stock" });
  const cleanPrompt = String(prompt || "").trim().slice(0, 2000);
  const cleanTitle = String(options?.title || "").trim().slice(0, 32);
  if (!focus || !cleanPrompt || !opener) return false;
  pending = {
    focus,
    task: "custom",
    prompt: cleanPrompt,
    ...(cleanTitle ? { title: cleanTitle } : {}),
    ...(options?.analysisMode ? { analysisMode: options.analysisMode } : {}),
    ...(options?.userContext && Object.keys(options.userContext).length ? { userContext: options.userContext } : {})
  };
  opener();
  notifyAgentNavigate();
  return true;
}
export function openAgentForMarket(task = "market_regime") {
  if (!opener) return false;
  pending = { focus: MARKET_FOCUS, task };
  opener();
  notifyAgentNavigate();
  return true;
}
export function openAgentForSector(name: string, task = "sector_view") {
  const clean = String(name || "").replace(/\s+/g, "").slice(0, 12);
  if (!clean || !opener) return false;
  pending = { focus: { kind: "sector", code: "", name: clean }, task };
  opener();
  notifyAgentNavigate();
  return true;
}
export function takeAgentHandoff(): Handoff | null {
  const value = pending;
  pending = null;
  return value;
}

/** 选或取消一种打法；已满时不再加。 */
export function toggleSkill(selected: string[], id: string, max = 3): string[] {
  if (selected.includes(id)) return selected.filter(item => item !== id);
  return selected.length >= max ? selected : [...selected, id];
}

/** 打法结论的配色：符合 / 接近 / 不符合 / 不适用。 */
export function verdictTone(verdict: string): "yes" | "near" | "no" | "na" {
  return verdict === "符合" ? "yes" : verdict === "接近" ? "near" : verdict === "不符合" ? "no" : "na";
}

/** 自定义打法保存前的检查（主进程会再校验一遍）。 */
export function skillDraftProblem(draft: { name: string; method: string; tools: string[] }): string {
  if (!draft.name.trim()) return "请给打法起个名字";
  if ([...draft.method.trim()].length < 6) return "请写下这套打法的判断要点（至少 6 个字）";
  if (draft.tools.length > 6) return "要看的数据最多选 6 项";
  return "";
}
