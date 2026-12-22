import marketCalendar from "../../../config/a-share-market-calendar.json";
import { inferSecid } from "../../domain/securityIdentifiers";
import { isPlainRecord } from "../../numericValue";

/**
 * 随心记：随手记下的想法，可选一个提醒时间（和重复规则）、可关联一只股票。
 * 时间一律按北京时间理解；存储用 ISO 时间戳。只保存在本机。
 */
export type NoteRepeat = "none" | "tradingDays" | "daily" | "weekly" | "interval";
export type NoteStock = { code: string; name: string; secid: string };
/** 价格条件：盘中软件替你盯着，满足一次就提醒。field = 最新价（元）或涨跌幅（%）。 */
export type NoteCondition = { field: "latest" | "changePct"; op: "lte" | "gte"; value: number };
/** 「让 AI 看看」的结果（AI 问股里的一段对话）。 */
export type NoteAi = {
  conversationId: string; runId: string | null; status: "running" | "done" | "error";
  answer: string; stance: string; at: string; trigger: "manual" | "auto";
};
export type Note = {
  id: string;
  text: string;
  createdAt: string;
  updatedAt: string;
  /** 下一次提醒时间（ISO）；没有提醒为 null。 */
  remindAt: string | null;
  repeat: NoteRepeat;
  intervalMinutes: number | null;
  stock: NoteStock | null;
  done: boolean;
  /** 最近一次已经提醒过的那个时间点（ISO）；等于 remindAt 说明这次已提醒、等你处理。 */
  firedFor: string | null;
  /** 最近一次实际触发提醒的时间点（ISO）；用于重复提醒排期到未来后，弹窗仍显示本次触发时间。 */
  lastFiredAt: string | null;
  condition: NoteCondition | null;
  /** 条件满足、已经提醒的时间（ISO）和当时的说明；为 null 表示还在盯。 */
  conditionHit: { at: string; detail: string } | null;
  ai: NoteAi | null;
  /** 只在盘中提醒：交易日 9:30–11:30、13:00–15:00 以外到点的提醒顺延到下一个盘中时点（分钟循环跳过休市和午休）。 */
  sessionOnly: boolean;
  /** 用户手动选了盘外「稍后提醒」时间点（ISO）：该次到期准点提醒一次，不破坏原有 sessionOnly 设置。 */
  snoozedFor?: string | null | undefined;
};
export type NotesStore = { notes: Note[]; voice: boolean; systemNotify: boolean; aiAuto: boolean };

export const NOTES_KEY = "a-stock-radar:notes:v1";
export const MAX_NOTES = 1000;
export const MAX_NOTE_LENGTH = 2000;
export const EMPTY_NOTES: NotesStore = { notes: [], voice: true, systemNotify: true, aiAuto: false };
export const REPEAT_LABELS: Record<NoteRepeat, string> = { none: "不重复", tradingDays: "每个交易日", daily: "每天", weekly: "每周", interval: "按分钟重复" };

export const MAX_INTERVAL_MINUTES = 1440;
export function normalizeIntervalMinutes(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_INTERVAL_MINUTES ? value : null;
}

export function repeatLabel(repeat: NoteRepeat, intervalMinutes?: number | null): string {
  return repeat === "interval" && intervalMinutes ? `每 ${intervalMinutes} 分钟` : REPEAT_LABELS[repeat];
}

const CN_OFFSET = 8 * 3600_000;

/**
 * 盘中才有意义的事：明确写了盘中、做T、T+0、高抛低吸、盯盘、日内、分时、盘口。这类随心记默认「只在盘中提醒」（界面上可以关）。
 * 只要同时提到盘外的时点（盘前、盘后、收盘后、复盘、竞价、晚上、今晚、明早、周末、开盘前），就不自动打开——
 * 「收盘后复盘今天的分时」「明早 9:15 挂单」都是有意在盘外看的，自动顺延反而会错过。
 */
const INTRADAY_RE = /盘中|做\s*[Tt](?![a-zA-Z])|[Tt]\s*\+\s*0|高抛低吸|盯盘|日内|分时|盘口/;
const OFF_SESSION_RE = /盘前|盘后|收盘后|收盘以后|复盘|竞价|晚上|今晚|明早|早上|周末|周六|周日|开盘前|午休/;
export function isIntradayText(text: string): boolean {
  const value = String(text || "").normalize("NFKC");
  return INTRADAY_RE.test(value) && !OFF_SESSION_RE.test(value);
}
const DAY = 86400_000;
const isRecord = isPlainRecord;

/** 北京时间的「日期 + 分钟」拆分与拼回。 */
export function cnParts(ms: number) {
  const d = new Date(ms + CN_OFFSET);
  return { date: d.toISOString().slice(0, 10), minutes: d.getUTCHours() * 60 + d.getUTCMinutes(), weekday: d.getUTCDay() };
}
export function cnTime(date: string, minutes: number): number {
  return Date.parse(`${date}T00:00:00Z`) - CN_OFFSET + minutes * 60_000;
}
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

const calendarSpec = marketCalendar as unknown as {
  coveredFrom?: string;
  coveredTo?: string;
  closedRanges: Array<[string, string]>;
};
const closed: Array<[string, string]> = calendarSpec.closedRanges;
export function isCalendarCovered(date: string): boolean {
  if (!calendarSpec.coveredFrom || !calendarSpec.coveredTo) return true;
  return date >= calendarSpec.coveredFrom && date <= calendarSpec.coveredTo;
}
export function isTradingDay(date: string): boolean {
  const weekday = weekdayOf(date);
  if (weekday === 0 || weekday === 6) return false;
  return !closed.some(([from, to]) => date >= from && date <= to);
}
/** date 当天（含）之后的第一个交易日。 */
export function tradingDayOnOrAfter(date: string): string {
  let day = date;
  for (let guard = 0; guard < 40 && !isTradingDay(day); guard += 1) day = addDays(day, 1);
  return day;
}
export const nextTradingDay = (date: string) => tradingDayOnOrAfter(addDays(date, 1));

/** 下一次集合竞价（09:15）所在的交易日：交易日 09:15 之前取当天，否则取下一交易日。 */
export function nextOpenPreMarketDay(now = Date.now()): string {
  const { date, minutes } = cnParts(now);
  return isTradingDay(date) && minutes < 9 * 60 + 15 ? date : nextTradingDay(date);
}

/** 重复提醒的下一次：严格晚于 after。 */
export function nextOccurrence(remindAt: number, repeat: NoteRepeat, after: number, intervalMinutes?: number | null): number | null {
  if (repeat === "none") return null;
  if (repeat === "interval") {
    const minutes = normalizeIntervalMinutes(intervalMinutes);
    if (minutes === null) return null;
    const interval = minutes * 60_000;
    return remindAt + Math.max(1, Math.floor((after - remindAt) / interval) + 1) * interval;
  }
  const { date, minutes } = cnParts(remindAt);
  let day = date;
  for (let guard = 0; guard < 800; guard += 1) {
    day = repeat === "weekly" ? addDays(day, 7) : repeat === "tradingDays" ? nextTradingDay(day) : addDays(day, 1);
    const at = cnTime(day, minutes);
    if (at > after) return at;
  }
  return null;
}

export function formatRemind(iso: string | null, now = Date.now()): string {
  if (!iso) return "";
  const at = Date.parse(iso);
  const target = cnParts(at), today = cnParts(now);
  const hm = `${String(Math.floor(target.minutes / 60)).padStart(2, "0")}:${String(target.minutes % 60).padStart(2, "0")}`;
  const diff = Math.round((Date.parse(`${target.date}T00:00:00Z`) - Date.parse(`${today.date}T00:00:00Z`)) / DAY);
  const week = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][target.weekday];
  const day = diff === 0 ? "今天" : diff === 1 ? "明天" : diff === 2 ? "后天" : diff === -1 ? "昨天"
    : `${Number(target.date.slice(5, 7))}月${Number(target.date.slice(8, 10))}日${target.date.slice(0, 4) !== today.date.slice(0, 4) ? `（${target.date.slice(0, 4)}）` : ""}`;
  return `${day}${diff >= 0 && diff <= 6 && diff > 1 ? `（${week}）` : ""} ${hm}`;
}

// ---------- 从输入的文字里识别提醒时间和股票 ----------

export type ParsedRemind = { at: number; label: string; repeat: NoteRepeat; intervalMinutes?: number };
const CN_NUM: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
function cnNumber(text: string): number | null {
  if (/^\d+$/.test(text)) return Number(text);
  if (!text || [...text].some(ch => !(ch in CN_NUM))) return null;
  if (text === "十") return 10;
  if (text.startsWith("十")) return 10 + (CN_NUM[text[1]!] ?? 0);
  if (text.includes("十")) { const [a, b] = text.split("十"); return (CN_NUM[a!] ?? 1) * 10 + (b ? CN_NUM[b] ?? 0 : 0); }
  return text.length === 1 ? CN_NUM[text]! : null;
}
const NUM = "[0-9零〇一二两三四五六七八九十]{1,3}";
const DURATION = `(?:${NUM}个?半(?:小时|钟头)|(?:${NUM}|半)个?(?:分钟|小时|钟头)|[一三]刻钟)`;
const intervalScope = /今天|今日|今晚|明天|明日|后天|每天|每日|每周|开盘|收盘|盘中|盘前|盘后|交易日|周[一二三四五六日天]|(?:\d{1,2}|[一二三四五六七八九十]+)[点号日]|\d{1,2}:\d{2}|开始|起到/;
const intervalRequest = new RegExp(`(?:^|[，。；、！？,;!?])((?:(?!每(?:隔)?${DURATION})[^，。；、！？,;!?]){0,32})每(?:隔)?(${DURATION})[，,、]?(?:提醒|叫我|通知我|看一下|检查|看看)`);
const negativeInterval = /不用|不要|不必|无需|别|取消|停止/;
const marketOffset = new RegExp(`(下午开盘|午后开盘|上午收盘|中午收盘|集合竞价|竞价|开盘|收盘)(?:([前后])(${DURATION})|(${DURATION})([前后]))`);
const marketMinutes: Record<string, number> = {
  下午开盘: 780, 午后开盘: 780, 上午收盘: 690, 中午收盘: 690, 集合竞价: 555, 竞价: 555, 开盘: 570, 收盘: 900
};
function durationMinutes(text: string): number {
  if (text === "一刻钟") return 15;
  if (text === "三刻钟") return 45;
  if (text.startsWith("半")) return text.includes("分钟") ? 0.5 : 30;
  const amount = cnNumber(text.match(new RegExp(NUM))?.[0] ?? "") ?? 0;
  return text.endsWith("分钟") ? amount : (amount + (text.includes("半") ? 0.5 : 0)) * 60;
}

function validDate(date: string): boolean {
  const ms = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === date;
}

/** 解析日期选择器和 AI 建议的北京时间，拒绝 JS 自动进位的非法日期。 */
export function parseNoteClock(value: string): number | null {
  const match = value.match(/^(\d{4}-\d{2}-\d{2})[T ]([01]\d|2[0-3]):([0-5]\d)$/);
  return match && validDate(match[1]!) ? cnTime(match[1]!, Number(match[2]) * 60 + Number(match[3])) : null;
}
const WEEK: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };
/** 交易时段的常用说法 → 分钟。 */
const SESSION_WORDS: Array<[RegExp, number, string]> = [
  [/集合竞价|竞价/, 9 * 60 + 15, "集合竞价 09:15"],
  [/下午开盘前|午后开盘前/, 12 * 60 + 55, "下午开盘前 12:55"],
  [/午后开盘|下午开盘|午盘|下午一开/, 13 * 60, "下午开盘 13:00"],
  [/开盘前|盘前/, 9 * 60 + 15, "开盘前 09:15"],
  [/开盘后|一开盘|开盘/, 9 * 60 + 30, "开盘 09:30"],
  [/午盘前|上午收盘|中午收盘|午休/, 11 * 60 + 25, "上午收盘前 11:25"],
  [/尾盘|收盘前/, 14 * 60 + 45, "尾盘 14:45"],
  [/收盘后|盘后|收盘/, 15 * 60 + 5, "收盘后 15:05"]
];

/**
 * 识别「明天开盘前看一下」「周五 14:30 卖出」「下个交易日竞价」「30 分钟后」「每个交易日尾盘」之类的说法。
 * 识别不到返回 null（不提醒）；识别到的只是建议，界面上可以改。
 */
export function parseRemind(text: string, now = Date.now()): ParsedRemind | null {
  const result = inspectReminder(text, now);
  return result && "at" in result ? result : null;
}

export function inspectReminder(text: string, now = Date.now()): ParsedRemind | { problem: string } | null {
  const normalized = text.normalize("NFKC");
  // 保留数字之间的分隔，避免把“600519 10分钟后”拼成一个数字。
  const s = normalized.replace(/(?<!\d)\s+|\s+(?!\d)/g, "");
  const loop = s.match(intervalRequest);
  if (loop) {
    const prefix = loop[1]!;
    const preceding = s.slice(0, loop.index ?? 0).split(/[，。；、！？,;!?]/).at(-1) || "";
    if (negativeInterval.test(prefix)) return null;
    const intervalMinutes = normalizeIntervalMinutes(durationMinutes(loop[2]!));
    if (intervalMinutes === null) return { problem: `重复间隔须为 1 至 ${MAX_INTERVAL_MINUTES} 的整数分钟` };
    const suffix = s.slice((loop.index ?? 0) + loop[0].length);
    if (intervalScope.test(prefix) || intervalScope.test(preceding) || /直到|截至|为止|前停止|后停止|只在|持续\d+/.test(suffix)) {
      return { problem: "分钟循环暂不支持指定日期或时段。请选择不按时间提醒，或明确设置首次提醒时间和间隔。" };
    }
    if (!/^(?:请)?(?:帮我|给我|提醒我|请你)?$/.test(prefix)) return null;
    return { at: now + intervalMinutes * 60_000, label: repeatLabel("interval", intervalMinutes), repeat: "interval", intervalMinutes };
  }
  const today = cnParts(now);
  const offset = s.match(marketOffset);
  if (!offset) {
    const relative = s.match(new RegExp(`(?<![0-9.零〇一二两三四五六七八九十])(${DURATION})(以?后|之后)`));
    const minutes = relative ? durationMinutes(relative[1]!) : 0;
    if (relative && minutes > 0) return { at: now + minutes * 60_000, label: relative[0], repeat: "none" };
  }
  const repeat: NoteRepeat = /每个?交易日/.test(s) ? "tradingDays" : /每天|每日/.test(s) ? "daily" : /每周|每星期|每礼拜/.test(s) ? "weekly" : "none";

  let date: string | null = null;
  let dateLabel = "";
  let tradingDate = false;
  // 「5日线」「20日均线」「10日内」「3日涨幅」是行情说法，不是日期。
  const md = s.match(new RegExp(`(?<![0-9零〇一二两三四五六七八九十])(?:(${NUM})月)?(${NUM})[日号](?![线均内涨跌量平K以])`));
  const week = s.match(/(下个?|这个?|本)?(?:周|星期|礼拜)([一二三四五六日天])/);
  const exactDate = normalized.match(/(?<!\d)(\d{4})(?:-|年)(\d{1,2})(?:-|月)(\d{1,2})(?!\d)/);
  if (exactDate) {
    const [, year, month, day] = exactDate;
    date = `${year}-${month!.padStart(2, "0")}-${day!.padStart(2, "0")}`;
    dateLabel = date;
  } else if (/下一?个交易日|下个交易日/.test(s)) { date = nextTradingDay(today.date); dateLabel = "下个交易日"; tradingDate = true; }
  else if (/大后天/.test(s)) { date = addDays(today.date, 3); dateLabel = "大后天"; }
  else if (/后天/.test(s)) { date = addDays(today.date, 2); dateLabel = "后天"; }
  else if (/明天|明日|明早|明晚/.test(s)) { date = addDays(today.date, 1); dateLabel = "明天"; }
  else if (/今天|今日|今晚|今早|待会|等会/.test(s)) { date = today.date; dateLabel = "今天"; }
  else if (week) {
    const target = WEEK[week[2]!]!;
    if (week[1]?.startsWith("下")) {
      // 下周X：下一个周一起算的那一周（周一为一周第一天）。
      const toMonday = (8 - today.weekday) % 7 || 7;
      date = addDays(today.date, toMonday + (target === 0 ? 6 : target - 1));
    } else {
      date = addDays(today.date, (target - today.weekday + 7) % 7);
    }
    dateLabel = `${week[1]?.startsWith("下") ? "下" : ""}周${week[2]}`;
  } else if (md) {
    const month = md[1] ? cnNumber(md[1]) : Number(today.date.slice(5, 7));
    const day = cnNumber(md[2]!);
    if (month && day && month <= 12 && day <= 31) {
      let year = Number(today.date.slice(0, 4));
      let candidate = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      if (candidate < today.date) {
        if (md[1]) {
          year += 1;
          candidate = `${year}${candidate.slice(4)}`;
        } else {
          for (let step = 0; step < 12; step += 1) {
            candidate = addMonth(candidate);
            if (validDate(candidate)) break;
          }
        }
      }
      const [, actualMonth, actualDay] = candidate.split("-").map(Number) as [number, number, number];
      date = candidate;
      dateLabel = `${actualMonth}月${actualDay}日`;
    } else return { problem: "日期无效，请修改日期或自选提醒时间" };
  }
  if (date && !validDate(date)) return { problem: "日期无效，请修改日期或自选提醒时间" };

  let minutes: number | null = null;
  let timeLabel = "";
  const clock = normalized.match(/(?<!\d)(\d{1,2}):(\d{1,2})(?!\d)/);
  // 「涨了20点」「指数跌30点」「跌破3点支撑」里的「点」是点数，不是钟点。
  const dian = s.match(new RegExp(`(早上|上午|中午|下午|晚上|今晚|明晚|傍晚)?(?<![涨跌升降了破到过数0-9零〇一二两三四五六七八九十])(${NUM})点(?![位数支压])(半|一刻|三刻|(${NUM})分?)?`));
  if (offset) {
    const duration = durationMinutes(offset[3] ?? offset[4]!);
    const direction = (offset[2] ?? offset[5]) === "前" ? -1 : 1;
    minutes = marketMinutes[offset[1]!]! + direction * duration;
    if (duration <= 0 || !Number.isInteger(minutes) || minutes < 0 || minutes >= 1440) {
      return { problem: "盘前盘后偏移超出当天，请自选提醒时间" };
    }
    tradingDate = true;
  } else if (clock) {
    const hour = Number(clock[1]), minute = Number(clock[2]);
    if (hour >= 24 || minute >= 60 || clock[2]!.length !== 2) return { problem: "钟点无效，请修改时间或自选提醒时间" };
    minutes = hour * 60 + minute;
  } else if (dian) {
    let hour = cnNumber(dian[2]!);
    if (hour !== null && hour < 24) {
      const part = dian[1] || (/今晚|明晚/.test(s) ? "晚上" : "");
      if ((part === "下午" || part === "晚上" || part === "今晚" || part === "明晚" || part === "傍晚") && hour < 12) hour += 12;
      if (part === "中午" && hour < 6) hour += 12;
      if (!part && hour >= 1 && hour <= 6) hour += 12; // 「3点」默认下午三点（A 股交易时段）
      const extra = dian[3] === "半" ? 30 : dian[3] === "一刻" ? 15 : dian[3] === "三刻" ? 45 : dian[4] ? cnNumber(dian[4]) ?? 0 : 0;
      if (extra >= 60) return { problem: "钟点无效，请修改时间或自选提醒时间" };
      minutes = hour * 60 + extra;
    } else return { problem: "钟点无效，请修改时间或自选提醒时间" };
  }
  if (minutes !== null) timeLabel = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  else {
    const hit = SESSION_WORDS.find(([pattern]) => pattern.test(s));
    if (hit) { minutes = hit[1]; timeLabel = hit[2]; tradingDate = true; }
    else if (/早上|上午|明早|今早/.test(s)) { minutes = 9 * 60; timeLabel = "09:00"; }
    else if (/晚上|今晚|明晚/.test(s)) { minutes = 20 * 60; timeLabel = "20:00"; }
  }

  if (date === null && minutes === null) return repeat === "none" ? null : { at: firstAt(repeat, today.date, 9 * 60 + 15, now), label: `${REPEAT_LABELS[repeat]} 09:15`, repeat };
  if (minutes === null) { minutes = 9 * 60 + 15; timeLabel = "09:15"; }
  if (date === null) {
    // 只说了时间：今天这个时间还没过就今天，否则下一天；交易时段说法跳到交易日。
    date = cnTime(today.date, minutes) > now ? today.date : addDays(today.date, 1);
    if (tradingDate || repeat === "tradingDays") date = tradingDayOnOrAfter(date);
    dateLabel = "";
  } else if (tradingDate && !isTradingDay(date)) {
    date = tradingDayOnOrAfter(date);
  }
  if (repeat !== "none") {
    const at = firstAt(repeat, date, minutes, now);
    return { at, label: `${REPEAT_LABELS[repeat]} ${timeLabel}`, repeat };
  }
  let at = cnTime(date, minutes);
  // 「周五 14:30」在周五 15 点说：指下周五。
  if (at <= now && week && !week[1]) {
    const next = addDays(date, 7);
    at = cnTime(tradingDate ? tradingDayOnOrAfter(next) : next, minutes);
  }
  return { at, label: `${dateLabel ? `${dateLabel} ` : ""}${timeLabel}`.trim(), repeat };
}
function addMonth(date: string): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  return `${next}-${String(d).padStart(2, "0")}`;
}
function firstAt(repeat: NoteRepeat, date: string, minutes: number, now: number): number {
  let day = repeat === "tradingDays" ? tradingDayOnOrAfter(date) : date;
  let at = cnTime(day, minutes);
  if (at <= now) { const next = nextOccurrence(at, repeat, now); if (next) at = next; else { day = addDays(day, 1); at = cnTime(day, minutes); } }
  return at;
}

export function detectStockCodes(text: string): string[] {
  return [...new Set(Array.from(
    text.normalize("NFKC").matchAll(/(?<![\d.])((?:00[0123]\d{3}|30[012]\d{3}|60[0135]\d{3}|68[89]\d{3}|(?:43|83|87|88)\d{4}|920\d{3}|5\d{5}|15\d{4}|16\d{4}|18[04]\d{3}|11[0138]\d{3}|12[35678]\d{3}))(?!\d)/g),
    match => match[1]!
  ))];
}

/** 只在已有持仓、观察池或笔记中匹配全名，避免把简称猜成其他股票。 */
export function mentionedStockCodes(text: string, stocks: readonly Pick<NoteStock, "code" | "name">[]): string[] {
  const normalized = text.normalize("NFKC");
  const codes = new Set(detectStockCodes(normalized));
  for (const { code, name } of stocks) {
    if (name.length >= 2 && name !== code && normalized.includes(name)) codes.add(code);
  }
  return [...codes];
}

/** 兼容使用第一个股票代码的调用方。 */
export function detectStockCode(text: string): string | null {
  return detectStockCodes(text)[0] ?? null;
}

const PRICE = "(\\d{1,5}(?:\\.\\d{1,3})?)(?![0-9.])";
const PRICE_SUFFIX = "(?!日|线|%|点|个|只|万|亿|股|天|分钟|小时)";
const pricePatterns = [
  new RegExp(`(?<![不未没])(涨幅|跌幅|涨|跌)(?:超过|超|大于|达到|到|过|了)?${PRICE}%`, "g"),
  new RegExp(`(?<![不未没])(?:跌破|跌到|跌至|跌回|回落到|回落至|回调到|回调至|低于|小于|掉到|砸到)${PRICE}${PRICE_SUFFIX}`, "g"),
  new RegExp(`(?<![不未没])(?:突破|涨到|涨至|涨回|冲到|冲上|站上|站稳|高于|大于|拉到|升到)${PRICE}${PRICE_SUFFIX}`, "g"),
];

export function parseConditions(text: string): NoteCondition[] {
  const s = text.normalize("NFKC").replace(/(?<!\d)\s+|\s+(?!\d)/g, "");
  const matches = pricePatterns.flatMap((pattern, index) => Array.from(s.matchAll(pattern), match => {
    // A percentage comparison such as “涨幅大于5%” is handled only by the first pattern.
    const value = Number(match[index === 0 ? 2 : 1]);
    if (value <= 0 || (index === 0 && value > 30)) return null;
    const down = index === 1 || (index === 0 && match[1]!.startsWith("跌"));
    const condition: NoteCondition = {
      field: index === 0 ? "changePct" : "latest",
      op: down ? "lte" : "gte",
      value: index === 0 && down ? -value : value
    };
    return { position: match.index, condition };
  })).filter(item => item !== null).sort((a, b) => a.position - b.position);
  const unique = new Map<string, NoteCondition>();
  for (const { condition } of matches) unique.set(describeCondition(condition), condition);
  return [...unique.values()];
}

export function parseCondition(text: string): NoteCondition | null {
  return parseConditions(text)[0] ?? null;
}

export function describeCondition(condition: NoteCondition): string {
  if (condition.field === "changePct") return condition.op === "gte" ? `涨幅 ≥ ${condition.value}%` : `跌幅 ≥ ${Math.abs(condition.value)}%`;
  return condition.op === "lte" ? `价格 ≤ ${condition.value}` : `价格 ≥ ${condition.value}`;
}

export function normalizeCondition(value: unknown): NoteCondition | null {
  if (!isRecord(value)) return null;
  const field = value.field === "changePct" ? "changePct" : value.field === "latest" ? "latest" : null;
  const op = value.op === "lte" || value.op === "gte" ? value.op : null;
  const rawVal = value.value;
  if (typeof rawVal !== "number" && (typeof rawVal !== "string" || !rawVal.trim())) return null;
  const number = Number(rawVal);
  if (!field || !op || !Number.isFinite(number)) return null;
  if (field === "latest" && (number <= 0 || number > 100000)) return null;
  if (field === "changePct" && Math.abs(number) > 30) return null;
  return { field, op, value: Math.round(number * 1000) / 1000 };
}

/** 还在盯的价格条件（没完成、没触发、关联了股票）。 */
export function watchingConditions(notes: Note[]): Note[] {
  return notes.filter(note => !note.done && note.condition && note.stock && !note.conditionHit);
}

/** 常用快捷提醒时间。 */
export function presetTimes(now = Date.now()): Array<{ id: string; label: string; at: number }> {
  const today = cnParts(now);
  const tradeToday = isTradingDay(today.date);
  const next = nextTradingDay(today.date);
  const list: Array<{ id: string; label: string; at: number }> = [{ id: "1h", label: "1 小时后", at: now + 3600_000 }];
  if (tradeToday && today.minutes < 9 * 60 + 15) list.push({ id: "today-auction", label: "今天竞价 09:15", at: cnTime(today.date, 9 * 60 + 15) });
  if (tradeToday && today.minutes < 14 * 60 + 45) list.push({ id: "tail", label: "今天尾盘 14:45", at: cnTime(today.date, 14 * 60 + 45) });
  if (tradeToday && today.minutes < 15 * 60 + 5) list.push({ id: "close", label: "今天收盘后 15:05", at: cnTime(today.date, 15 * 60 + 5) });
  if (today.minutes < 20 * 60) list.push({ id: "tonight", label: "今晚 20:00", at: cnTime(today.date, 20 * 60) });
  list.push({ id: "next-auction", label: `${next === addDays(today.date, 1) ? "明天" : "下个交易日"}竞价 09:15`, at: cnTime(next, 9 * 60 + 15) });
  list.push({ id: "next-close", label: `${next === addDays(today.date, 1) ? "明天" : "下个交易日"}尾盘 14:45`, at: cnTime(next, 14 * 60 + 45) });
  return list.filter(item => item.at > now);
}

// ---------- 存储与到期 ----------

export function normalizeNote(value: unknown): Note | null {
  if (!isRecord(value)) return null;
  const text = String(value.text ?? "").slice(0, MAX_NOTE_LENGTH);
  if (!text.trim()) return null;
  const iso = (input: unknown) => typeof input === "string" && Number.isFinite(Date.parse(input)) ? new Date(Date.parse(input)).toISOString() : null;
  const intervalMinutes = value.repeat === "interval" ? normalizeIntervalMinutes(value.intervalMinutes) : null;
  const repeat: NoteRepeat = intervalMinutes ? "interval" :
    value.repeat === "tradingDays" || value.repeat === "daily" || value.repeat === "weekly" ? value.repeat : "none";
  const stockRaw = isRecord(value.stock) ? value.stock : null;
  const code = stockRaw ? String(stockRaw.code || "") : "";
  const stock = /^\d{6}$/.test(code)
    ? { code, name: String(stockRaw!.name || code).slice(0, 16), secid: /^[01]\.\d{6}$/.test(String(stockRaw!.secid)) ? String(stockRaw!.secid) : inferSecid(code) }
    : null;
  const createdAt = iso(value.createdAt) || new Date(0).toISOString();
  const remindAt = iso(value.remindAt);
  const snoozedFor = iso(value.snoozedFor);
  return {
    id: String(value.id || createdAt).slice(0, 40), text, createdAt, updatedAt: iso(value.updatedAt) || createdAt,
    remindAt, repeat: remindAt ? repeat : "none", intervalMinutes: remindAt ? intervalMinutes : null, stock, done: value.done === true, firedFor: iso(value.firedFor),
    lastFiredAt: iso(value.lastFiredAt),
    condition: stock ? normalizeCondition(value.condition) : null,
    conditionHit: isRecord(value.conditionHit) && iso(value.conditionHit.at) ? { at: iso(value.conditionHit.at)!, detail: String(value.conditionHit.detail || "").slice(0, 120) } : null,
    ai: normalizeAi(value.ai),
    // 老数据没有这个字段：按文字判断（「盘中做T注意…」这类自动改为只在盘中提醒）。
    sessionOnly: typeof value.sessionOnly === "boolean" ? value.sessionOnly : isIntradayText(text),
    ...(remindAt && snoozedFor === remindAt ? { snoozedFor } : {})
  };
}

function normalizeAi(value: unknown): NoteAi | null {
  if (!isRecord(value) || typeof value.conversationId !== "string" || !value.conversationId) return null;
  const status = value.status === "running" || value.status === "done" || value.status === "error" ? value.status : "error";
  return {
    conversationId: value.conversationId.slice(0, 80), runId: typeof value.runId === "string" ? value.runId.slice(0, 80) : null, status,
    answer: String(value.answer || "").slice(0, 8000), stance: String(value.stance || "").slice(0, 12),
    at: typeof value.at === "string" && Number.isFinite(Date.parse(value.at)) ? value.at : new Date(0).toISOString(),
    trigger: value.trigger === "auto" ? "auto" : "manual"
  };
}

export function normalizeNotes(value: unknown): NotesStore {
  if (!isRecord(value)) return { ...EMPTY_NOTES, notes: [] };
  const seen = new Set<string>();
  const notes = (Array.isArray(value.notes) ? value.notes : []).map(normalizeNote)
    .filter((note): note is Note => Boolean(note) && !seen.has(note!.id) && Boolean(seen.add(note!.id)))
    .slice(0, MAX_NOTES);
  return { notes, voice: value.voice !== false, systemNotify: value.systemNotify !== false, aiAuto: value.aiAuto === true };
}

/** 到期且还没提醒过的。「只在盘中提醒」的在盘外不算到期（由 deferOutOfSession 顺延；用户显式延后到盘外该时点的准点提醒一次）。 */
export function dueToFire(notes: Note[], now: number): Note[] {
  return notes.filter(note => !note.done && note.remindAt && Date.parse(note.remindAt) <= now && note.firedFor !== note.remindAt
    && !(note.sessionOnly && !inTradingSession(now) && note.snoozedFor !== note.remindAt));
}

function inSessionClockMinutes(minutes: number): boolean {
  return (minutes >= 9 * 60 + 30 && minutes < 11 * 60 + 30) || (minutes >= 13 * 60 && minutes < 15 * 60);
}

function nextSessionPreservingClock(ms: number): number {
  if (inTradingSession(ms)) return ms;
  const { date, minutes } = cnParts(ms);
  if (!isTradingDay(date) && inSessionClockMinutes(minutes)) {
    return cnTime(nextTradingDay(date), minutes);
  }
  return nextSessionMoment(ms);
}

/**
 * 「只在盘中提醒」且已经到点、但现在不在盘中的：把这一次顺延到下一个盘中时点（不提醒、不算触发）。
 * 对设了盘中固定钟点（如每天 10:30）的日/周/交易日循环，顺延到下一交易日时保留原钟点，不塌缩成 09:30。
 * 返回需要改动的 { id, remindAt }，没有就返回空数组。
 */
export function deferOutOfSession(notes: Note[], now: number): Array<{ id: string; remindAt: string }> {
  if (inTradingSession(now)) return [];
  const defaultNext = new Date(nextSessionMoment(now)).toISOString();
  return notes
    .filter(note => note.sessionOnly && !note.done && note.remindAt && note.snoozedFor !== note.remindAt && Date.parse(note.remindAt) <= now && note.firedFor !== note.remindAt)
    .map(note => {
      const targetAt = Date.parse(note.remindAt!);
      if (note.repeat !== "none" && note.repeat !== "interval" && inSessionClockMinutes(cnParts(targetAt).minutes)) {
        const raw = nextOccurrence(targetAt, note.repeat, now, note.intervalMinutes);
        if (raw !== null) {
          return { id: note.id, remindAt: new Date(nextSessionPreservingClock(raw)).toISOString() };
        }
      }
      return { id: note.id, remindAt: defaultNext };
    });
}
/** 提醒过、还等你处理的（不重复的提醒）。 */
export function awaiting(notes: Note[]): Note[] {
  return notes.filter(isAwaiting);
}
/** 等你处理：时间提醒已到（不重复的），或价格条件已触发。 */
export function isAwaiting(note: Note): boolean {
  return !note.done && (Boolean(note.remindAt && note.firedFor === note.remindAt) || Boolean(note.conditionHit));
}

/** 提醒发出后：不重复的停在「已提醒、待处理」；重复的直接排到下一次，并保留本次触发时间 lastFiredAt。 */
export function markFired(note: Note, now: number): Note {
  if (!note.remindAt) return note;
  const { snoozedFor: _snoozedFor, ...base } = note;
  if (base.repeat !== "none") {
    const raw = nextOccurrence(Date.parse(base.remindAt!), base.repeat, now, base.intervalMinutes);
    // 只在盘中提醒的：下一次落在盘外就挪到下一个盘中时点；固定盘中钟点的日/周提醒遇休市日顺延到下一交易日同一钟点。
    const next = raw !== null && base.sessionOnly
      ? (base.repeat === "interval" ? nextSessionMoment(raw) : nextSessionPreservingClock(raw))
      : raw;
    return { ...base, remindAt: next ? new Date(next).toISOString() : null, firedFor: null, lastFiredAt: base.remindAt };
  }
  return { ...base, firedFor: base.remindAt, lastFiredAt: base.remindAt };
}

export function snooze(note: Note, at: number): Note {
  const { snoozedFor: _prevSnoozedFor, ...base } = note;
  const remindAt = new Date(at).toISOString();
  return {
    ...base,
    remindAt,
    firedFor: null,
    lastFiredAt: null,
    done: false,
    ...(base.sessionOnly && !inTradingSession(at) ? { snoozedFor: remindAt } : {}),
    updatedAt: new Date().toISOString()
  };
}

/** 列表顺序：等你处理的 → 有提醒的按时间先后 → 没提醒的按新到旧 → 已完成。 */
export function sortNotes(notes: Note[]): Note[] {
  const rank = (note: Note) => note.done ? 3 : isAwaiting(note) ? 0 : note.remindAt || note.condition ? 1 : 2;
  return [...notes].sort((a, b) => rank(a) - rank(b)
    || (rank(a) === 1 ? (a.remindAt ? Date.parse(a.remindAt) : Infinity) - (b.remindAt ? Date.parse(b.remindAt) : Infinity) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
      : Date.parse(b.updatedAt) - Date.parse(a.updatedAt)));
}

const cnClock = (iso: string) => { const { date, minutes } = cnParts(Date.parse(iso)); return `${date} ${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`; };

/** 「让 AI 看看」发给 AI 问股的问题：原文、记录时间、提醒/条件状态，请它结合实时行情判断现在怎么做。 */
export function aiQuestion(note: Note, now = Date.now()): string {
  const lines = [`这是我之前在「随心记」里记下的一件事（记于 ${cnClock(note.createdAt)}，北京时间）：`, `「${note.text}」`];
  if (note.stock) lines.push(`关联股票：${note.stock.name} ${note.stock.code}。`);
  if (note.conditionHit) lines.push(`我设的价格条件已经触发：${note.conditionHit.detail}（${cnClock(note.conditionHit.at)}）。`);
  else if (note.condition) lines.push(`我设的价格条件（${describeCondition(note.condition)}）还没触发。`);
  if (note.firedFor && note.firedFor === note.remindAt) lines.push(`提醒时间 ${cnClock(note.firedFor)} 已到。`);
  lines.push(`现在是 ${cnClock(new Date(now).toISOString())}。请读取实时行情和相关数据，判断这件事现在该怎么做：`,
    "先用一句话给结论（照计划做 / 先别做 / 再等等，以及原因），再列出依据，最后写清楚接下来要盯的价位或条件。",
    "如果我记的前提已经变了（比如条件已满足或已失效、已经收盘、不是交易日），请直接指出。没有的数据就说没有，不要编。");
  return lines.join("\n");
}

/** A 股连续竞价时段（交易日 [09:30, 11:30)、[13:00, 15:00)；11:30 午休与 15:00 收盘整点已休市）。 */
export function inTradingSession(now = Date.now()): boolean {
  if (!Number.isFinite(now)) return false;
  const { date, minutes } = cnParts(now);
  return isTradingDay(date) && ((minutes >= 9 * 60 + 30 && minutes < 11 * 60 + 30) || (minutes >= 13 * 60 && minutes < 15 * 60));
}

/** A 股含开盘集合竞价的交易时段（交易日 [09:25, 11:30)、[13:00, 15:00)，跳过周末与法定节假日）。 */
export function isBeijingTradingSession(now: number | Date = Date.now()): boolean {
  const ms = now instanceof Date ? now.getTime() : now;
  if (!Number.isFinite(ms)) return false;
  const { date, minutes } = cnParts(ms);
  return isTradingDay(date) && ((minutes >= 9 * 60 + 25 && minutes < 11 * 60 + 30) || (minutes >= 13 * 60 && minutes < 15 * 60));
}

/** ms 在盘中就原样返回；否则返回下一个盘中开始时刻（当天 9:30 / 13:00，或下一个交易日 9:30）。 */
export function nextSessionMoment(ms: number): number {
  if (inTradingSession(ms)) return ms;
  const { date, minutes } = cnParts(ms);
  if (isTradingDay(date)) {
    if (minutes < 9 * 60 + 30) return cnTime(date, 9 * 60 + 30);
    if (minutes >= 11 * 60 + 30 && minutes < 13 * 60) return cnTime(date, 13 * 60);
  }
  return cnTime(nextTradingDay(date), 9 * 60 + 30);
}
