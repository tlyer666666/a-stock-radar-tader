import type { WorkspaceView } from "./workspaceView";
import { isTradingDay } from "./features/notes/notesModel";
import { isActionable, type TAnalysis } from "./features/t-assistant/tEngine";
import { priceDecimalsOf } from "./domain/etfTradingRule";

export type MarketSessionPhase = {
  id: "preopen" | "intraday" | "midday" | "afterclose" | "closed";
  label: string;
  tip: string;
};

export type CopilotAlertItem = {
  id: string;
  ackToken?: string | undefined;
  kind: "risk" | "source" | "note" | "t-signal" | "monitor";
  tag: string;
  title: string;
  detail: string;
  targetView: WorkspaceView;
  stock?: { code: string; name: string; secid?: string | undefined } | undefined;
};

export function copilotAlertAckKey(item: Pick<CopilotAlertItem, "id" | "ackToken">): string {
  return item.ackToken ? `${item.id}@${item.ackToken}` : item.id;
}

export function resolveMarketSessionPhase(now = Date.now()): MarketSessionPhase {
  const cn = new Date(now + 8 * 3600_000);
  const date = cn.toISOString().slice(0, 10);
  const minute = cn.getUTCHours() * 60 + cn.getUTCMinutes();
  if (!isTradingDay(date)) {
    return { id: "closed", label: "休市研究", tip: "复盘近期 AI 选股胜率与历史策略回测" };
  }
  if (minute < 9 * 60) {
    return { id: "closed", label: "开盘前", tip: "整理昨日持仓与随心记待办" };
  }
  if (minute < 9 * 60 + 30) {
    return { id: "preopen", label: "盘前准备", tip: "核对隔夜资讯、持仓风控与条件提醒" };
  }
  if (minute < 11 * 60 + 30 || (minute >= 13 * 60 && minute < 15 * 60)) {
    return { id: "intraday", label: "盘中盯盘", tip: "关注条件触发、做T偏离与模拟风控阈值" };
  }
  if (minute < 13 * 60) {
    return { id: "midday", label: "午间休市", tip: "复查上午触发信号与午后做T计划" };
  }
  return { id: "afterclose", label: "盘后复盘", tip: "运行智能复盘并校准次日观察清单" };
}

export function buildCopilotAlerts(input: {
  notes?: Array<{
    id: string;
    text: string;
    done?: boolean;
    remindAt?: string | null;
    firedFor?: string | null;
    lastFiredAt?: string | null;
    updatedAt?: string | null;
    conditionHit?: { at: string; detail: string } | null;
    stock?: { code: string; name: string; secid?: string } | null;
  }>;
  monitorAlerts?: Array<{ id: string; code: string; name: string; triggeredAt: string; detail: string }>;
  tItems?: Array<{ code: string; name: string; secid?: string }>;
  tRuntimes?: Record<string, { analysis?: TAnalysis | null; signalNote?: string }>;
  paperSummary?: {
    dailyStopped?: boolean;
    portfolioKill?: boolean;
    portfolioKillWarning?: boolean;
    lossStreakBlocked?: boolean;
    portfolioKillReasons?: string[];
  } | null;
  sourceNotice?: { key?: string; message?: string; tone?: string } | null;
}): CopilotAlertItem[] {
  const MAX_ALERTS = 12;
  const headerItems: CopilotAlertItem[] = [];
  const noteItems: CopilotAlertItem[] = [];
  const tSignalItems: CopilotAlertItem[] = [];
  const monitorItems: CopilotAlertItem[] = [];
  const seen = new Set<string>();
  const pushTo = (bucket: CopilotAlertItem[], entry: CopilotAlertItem) => {
    if (seen.has(entry.id)) return;
    seen.add(entry.id);
    bucket.push(entry);
  };

  if (input.sourceNotice?.tone === "down" && input.sourceNotice.message) {
    pushTo(headerItems, {
      id: `source:${input.sourceNotice.key || "down"}`,
      ackToken: input.sourceNotice.message,
      kind: "source",
      tag: "数据源",
      title: "行情连接受限",
      detail: input.sourceNotice.message,
      targetView: "settings"
    });
  }

  const paper = input.paperSummary;
  if (paper && (paper.dailyStopped || paper.portfolioKill || paper.portfolioKillWarning || paper.lossStreakBlocked)) {
    const reasons: string[] = [];
    if (paper.dailyStopped) reasons.push("当日亏损触及上限");
    if (paper.portfolioKill) reasons.push("组合硬风控触发");
    else if (paper.portfolioKillWarning) reasons.push("组合风险接近警戒线");
    if (paper.lossStreakBlocked) reasons.push("连续亏损保护已降频");
    if (Array.isArray(paper.portfolioKillReasons) && paper.portfolioKillReasons.length) {
      reasons.push(String(paper.portfolioKillReasons[0]));
    }
    pushTo(headerItems, {
      id: "risk:paper",
      ackToken: [
        Boolean(paper.dailyStopped),
        Boolean(paper.portfolioKill),
        Boolean(paper.portfolioKillWarning),
        Boolean(paper.lossStreakBlocked)
      ].map(Number).join(""),
      kind: "risk",
      tag: "风控",
      title: "模拟风控提示",
      detail: reasons.join(" · "),
      targetView: "holdings"
    });
  }

  const noteTimestamp = (note: NonNullable<typeof input.notes>[number]): number => {
    const raw = note.lastFiredAt || note.conditionHit?.at || note.firedFor || note.remindAt || note.updatedAt || "";
    const ms = raw ? Date.parse(raw) : Number.NaN;
    return Number.isFinite(ms) ? ms : 0;
  };
  const firedNotes = (input.notes || [])
    .filter(note => !note.done && (Boolean(note.conditionHit) || Boolean(note.remindAt && note.firedFor === note.remindAt)))
    .map((note, index) => ({ note, index, ts: noteTimestamp(note) }))
    .sort((a, b) => b.ts - a.ts || a.index - b.index);

  for (const { note } of firedNotes) {
    const stock = note.stock && /^\d{6}$/.test(note.stock.code) ? note.stock : undefined;
    pushTo(noteItems, {
      id: `note:${note.id}`,
      ackToken: note.conditionHit?.at || note.firedFor || note.remindAt || note.conditionHit?.detail || "",
      kind: "note",
      tag: note.conditionHit ? "价格条件" : "随心记",
      title: stock ? `${stock.name}（${stock.code}）` : "随心记提醒",
      detail: note.conditionHit?.detail || note.text.slice(0, 60),
      targetView: stock ? "dashboard" : "notes",
      ...(stock ? { stock } : {})
    });
  }

  for (const tItem of input.tItems || []) {
    const runtime = input.tRuntimes?.[tItem.code];
    const sig = runtime?.analysis?.signal;
    if (!sig || runtime?.signalNote || !isActionable(sig)) continue;
    pushTo(tSignalItems, {
      id: `t:${tItem.code}:${sig.action}`,
      ackToken: sig.strength,
      kind: "t-signal",
      tag: "做T信号",
      title: `${tItem.name}（${tItem.code}）· ${sig.title}`,
      detail: sig.reasons[0] || `参考价 ${sig.price.toFixed(priceDecimalsOf(tItem.code))}`,
      targetView: "dashboard",
      stock: { code: tItem.code, name: tItem.name, ...(tItem.secid ? { secid: tItem.secid } : {}) }
    });
  }

  for (const alert of (input.monitorAlerts || []).slice(0, 5)) {
    const validStock = /^\d{6}$/.test(alert.code);
    pushTo(monitorItems, {
      id: `monitor:${alert.id}`,
      kind: "monitor",
      tag: "盯盘预警",
      title: `${alert.name}（${alert.code}）`,
      detail: alert.detail,
      targetView: validStock ? "dashboard" : "favorites",
      ...(validStock ? { stock: { code: alert.code, name: alert.name } } : {})
    });
  }

  // 保留 source -> risk -> note -> t-signal -> monitor 的固定展示顺序，同时为实时做T与盯盘预警预留容量，防止历史未勾除随心记挤掉盘中信号。
  const remainingSlots = Math.max(0, MAX_ALERTS - headerItems.length);
  const minNotes = Math.min(noteItems.length, 3);
  const availableForLive = Math.max(0, remainingSlots - minNotes);
  let tBudget = Math.min(tSignalItems.length, Math.ceil(availableForLive / 2));
  let monitorBudget = Math.min(monitorItems.length, availableForLive - tBudget);
  if (tBudget + monitorBudget < availableForLive) {
    tBudget = Math.min(tSignalItems.length, availableForLive - monitorBudget);
    monitorBudget = Math.min(monitorItems.length, availableForLive - tBudget);
  }
  const noteBudget = Math.min(noteItems.length, Math.max(0, remainingSlots - tBudget - monitorBudget));

  return [
    ...headerItems,
    ...noteItems.slice(0, noteBudget),
    ...tSignalItems.slice(0, tBudget),
    ...monitorItems.slice(0, monitorBudget)
  ].slice(0, MAX_ALERTS);
}
