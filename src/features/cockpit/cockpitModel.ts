import type { SavedTrendPlan } from "../../trendWorkspace";
import { MAX_MONITOR_CONDITIONS, type StockMonitorConfig, type StockMonitorEvaluation } from "../../stockMonitorRules";
import type { TItem } from "../t-assistant/tStore";
import type { TRuntime } from "../t-assistant/useTAssistant";
import type { MarketSessionPhase } from "../../copilotBriefing";
import { isTradingDay } from "../notes/notesModel";
import { inferSecid } from "../../domain/securityIdentifiers";
import { priceDecimalsOf } from "../../domain/etfTradingRule";

const fmtPrice = (value: number, code: string): string => value.toFixed(priceDecimalsOf(code));

export type CockpitSessionMode = "preopen" | "intraday" | "afterclose";

export type CockpitQuote = {
  code: string;
  name?: string | undefined;
  price?: number | null | undefined;
  latest?: number | null | undefined;
  changePct?: number | null | undefined;
  open?: number | null | undefined;
  high?: number | null | undefined;
  low?: number | null | undefined;
  prevClose?: number | null | undefined;
  volume?: number | null | undefined;
  amount?: number | null | undefined;
  quoteDate?: string | undefined;
  quoteAt?: string | undefined;
  quoteAtIsTradeTime?: boolean | undefined;
  updatedAt?: string | undefined;
};

export type UnifiedSentinelRow = {
  code: string;
  name: string;
  secid: string;
  roles: string[];
  latestPrice: number | null;
  changePct: number | null;
  planStop: number | null;
  planBandLabel: string;
  monitorSummary: string;
  monitorTone: "ok" | "warn" | "alert" | "";
  tSummary: string;
  tTone: "buy" | "sell" | "wait" | "";
  paperSummary: string;
  holdingPnlPct: number | null;
  priority: number;
};

export type PlanReconciliationRow = {
  plan: SavedTrendPlan;
  latestPrice: number | null;
  changePct: number | null;
  planBaseline: number | null;
  targetPrice: number | null;
  diffFromEntryPct: number | null;
  status: "stop-hit" | "target-hit" | "above-band" | "in-band" | "below-band" | "pending";
  statusLabel: string;
  detail: string;
};

const toNum = (value: unknown): number | null => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
};

const toSignedNum = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

export function resolveCockpitQuoteDate(q: CockpitQuote | Record<string, unknown> | null | undefined): string {
  if (!q || typeof q !== "object") return "";
  const rawDate = (q as { quoteDate?: unknown }).quoteDate;
  if (typeof rawDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(rawDate.slice(0, 10))) {
    return rawDate.slice(0, 10);
  }
  const isTradeTime = (q as { quoteAtIsTradeTime?: unknown }).quoteAtIsTradeTime !== false;
  const rawAt = (q as { quoteAt?: unknown }).quoteAt;
  if (isTradeTime && typeof rawAt === "string" && rawAt.trim()) {
    const ms = Date.parse(rawAt);
    if (Number.isFinite(ms)) {
      return new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
    }
  }
  return "";
}

export function isQuoteFromPriorSession(
  q: CockpitQuote | Record<string, unknown> | null | undefined,
  todayDate?: string
): boolean {
  if (!todayDate || !/^\d{4}-\d{2}-\d{2}$/.test(todayDate) || !isTradingDay(todayDate)) return false;
  const qd = resolveCockpitQuoteDate(q);
  return Boolean(qd && qd < todayDate);
}

export function resolveDefaultCockpitMode(
  phase: Pick<MarketSessionPhase, "id">,
  now = Date.now()
): CockpitSessionMode {
  if (phase.id === "intraday" || phase.id === "midday") return "intraday";
  if (phase.id === "afterclose") return "afterclose";
  if (phase.id === "preopen") return "preopen";
  const cn = new Date(now + 8 * 3600_000);
  const date = cn.toISOString().slice(0, 10);
  const minute = cn.getUTCHours() * 60 + cn.getUTCMinutes();
  if (isTradingDay(date) && minute < 9 * 60 + 30) return "preopen";
  return "afterclose";
}

export function buildUnifiedSentinels(input: {
  holdings: HoldingItem[];
  favorites: WatchItem[];
  openPaperPositions: Array<{
    code: string;
    name: string;
    secid?: string;
    entryPrice: number;
    latestPrice: number;
    shares: number;
    stopPrice?: number;
    takePrice?: number;
    stopLossPrice?: number;
    takeProfitPrice?: number;
  }>;
  plans: SavedTrendPlan[];
  tItems: TItem[];
  tRuntimes: Record<string, TRuntime>;
  monitorConfigs: Record<string, StockMonitorConfig>;
  monitorRuntimes: Record<string, StockMonitorEvaluation>;
  monitorQuotes: Record<string, Record<string, unknown>>;
  liveQuotes: Record<string, CockpitQuote>;
  todayDate?: string | undefined;
}): UnifiedSentinelRow[] {
  const map = new Map<string, UnifiedSentinelRow>();
  const ensure = (code: string, name: string, secid?: string): UnifiedSentinelRow => {
    const cleanCode = String(code || "").trim();
    let row = map.get(cleanCode);
    if (!row) {
      const q = input.liveQuotes[cleanCode] || input.monitorQuotes[cleanCode];
      const priorSession = isQuoteFromPriorSession(q, input.todayDate);
      const latestPrice = toNum(q?.latest ?? q?.price);
      const changePct = priorSession ? null : toSignedNum(q?.changePct);
      row = {
        code: cleanCode,
        name: String(name || q?.name || cleanCode),
        secid: String(secid || inferSecid(cleanCode)),
        roles: [],
        latestPrice,
        changePct,
        planStop: null,
        planBandLabel: "",
        monitorSummary: "",
        monitorTone: "",
        tSummary: "",
        tTone: "",
        paperSummary: "",
        holdingPnlPct: null,
        priority: 0
      };
      map.set(cleanCode, row);
    } else if ((!row.name || row.name === row.code) && name) {
      row.name = name;
    }
    return row;
  };

  for (const h of input.holdings) {
    if (!/^\d{6}$/.test(h.code)) continue;
    const row = ensure(h.code, h.name, h.secid);
    if (!row.roles.includes("持仓")) row.roles.push("持仓");
    row.priority += 30;
    const cost = toNum(h.costPrice);
    if (cost && row.latestPrice) {
      row.holdingPnlPct = Math.round(((row.latestPrice - cost) / cost) * 10000) / 100;
    }
  }

  for (const pos of input.openPaperPositions) {
    if (!/^\d{6}$/.test(pos.code)) continue;
    const row = ensure(pos.code, pos.name, pos.secid);
    if (!row.roles.includes("模拟")) row.roles.push("模拟");
    if (!row.latestPrice && toNum(pos.latestPrice)) row.latestPrice = toNum(pos.latestPrice);
    const stop = toNum(pos.stopPrice ?? pos.stopLossPrice);
    const take = toNum(pos.takePrice ?? pos.takeProfitPrice);
    const pnlPct = pos.entryPrice > 0 && row.latestPrice
      ? ((row.latestPrice - pos.entryPrice) / pos.entryPrice) * 100
      : null;
    const parts: string[] = [];
    if (pnlPct !== null) parts.push(`浮盈亏 ${pnlPct >= 0 ? "+" : ""}${pnlPct.toFixed(1)}%`);
    if (stop) parts.push(`止损 ${fmtPrice(stop, pos.code)}`);
    if (take) parts.push(`止盈 ${fmtPrice(take, pos.code)}`);
    row.paperSummary = parts.join(" · ");
    if (row.latestPrice && stop && row.latestPrice <= stop * 1.015) row.priority += 45;
    else row.priority += 25;
  }

  for (const plan of input.plans) {
    if (plan.archivedAt) continue;
    const code = plan.candidate?.security?.code || "";
    if (!/^\d{6}$/.test(code)) continue;
    const row = ensure(code, plan.candidate.security.name, plan.candidate.security.secid);
    if (!row.roles.includes("计划")) row.roles.push("计划");
    row.priority += 22;
    const p = plan.candidate.plan;
    if (p) {
      row.planStop = toNum(p.stop);
      const minE = toNum(p.minEntry);
      const maxE = toNum(p.maxEntry);
      const stopLabel = row.planStop !== null ? ` / 损 ${fmtPrice(row.planStop, code)}` : "";
      if (minE && maxE) row.planBandLabel = `${fmtPrice(minE, code)}~${fmtPrice(maxE, code)}${stopLabel}`;
      else if (maxE) row.planBandLabel = `≤${fmtPrice(maxE, code)}${stopLabel}`;
      if (row.latestPrice && row.planStop && row.latestPrice <= row.planStop * 1.02) row.priority += 35;
    }
  }

  for (const t of input.tItems) {
    if (!/^\d{6}$/.test(t.code)) continue;
    const row = ensure(t.code, t.name, t.secid);
    if (!row.roles.includes("做T")) row.roles.push("做T");
    row.priority += 18;
    const rt = input.tRuntimes[t.code];
    const sig = rt?.analysis?.signal;
    if (sig && sig.action !== "wait" && !rt?.signalNote) {
      row.tSummary = `${sig.title} ${sig.shares ? `${sig.shares}股` : ""}@${fmtPrice(sig.price, t.code)}`;
      row.tTone = sig.action === "buy" || sig.action === "buyBack" || sig.action === "closeBuyBack" || sig.action === "stopBuyBack"
        ? "buy"
        : "sell";
      row.priority += 40;
    } else if (rt?.analysis) {
      row.tSummary = `可卖 ${t.config.sellableShares}股 · 偏离 ${rt.analysis.deviationPct >= 0 ? "+" : ""}${rt.analysis.deviationPct.toFixed(2)}%`;
      row.tTone = "wait";
    }
  }

  for (const fav of input.favorites) {
    if (!/^\d{6}$/.test(fav.code)) continue;
    const row = ensure(fav.code, fav.name, fav.secid);
    if (!row.roles.includes("自选")) row.roles.push("自选");
    row.priority += 6;
  }

  for (const [code, cfg] of Object.entries(input.monitorConfigs)) {
    if (!cfg || !cfg.enabled || !/^\d{6}$/.test(code)) continue;
    const row = map.get(code);
    if (!row) continue;
    if (!row.roles.includes("盯盘")) row.roles.push("盯盘");
    const evalRt = input.monitorRuntimes[code];
    if (evalRt?.status === "triggered") {
      row.monitorSummary = evalRt.detail || "盯盘条件触发";
      row.monitorTone = "alert";
      row.priority += 50;
    } else if (evalRt?.detail) {
      row.monitorSummary = evalRt.detail;
      row.monitorTone = evalRt.status === "watching" ? "ok" : "warn";
      row.priority += 10;
    }
  }

  return [...map.values()].sort(
    (a, b) => b.priority - a.priority || Math.abs(b.changePct ?? 0) - Math.abs(a.changePct ?? 0) || a.code.localeCompare(b.code)
  );
}

export function reconcilePlansAfterClose(
  plans: SavedTrendPlan[],
  quotes: Record<string, CockpitQuote>,
  todayDate?: string
): PlanReconciliationRow[] {
  return plans
    .filter(plan => !plan.archivedAt)
    .map(plan => {
      const code = plan.candidate.security.code;
      const q = quotes[code];
      const priorSession = isQuoteFromPriorSession(q, todayDate);
      const latestPrice = priorSession ? null : toNum(q?.latest ?? q?.price);
      const changePct = priorSession ? null : toSignedNum(q?.changePct);
      const p = plan.candidate.plan;
      const minE = toNum(p?.minEntry) ?? toNum(p?.maxEntry);
      const maxE = toNum(p?.maxEntry) ?? minE;
      const stop = toNum(p?.stop);
      const targetPrice = toNum(plan.reviewDraft?.fields?.targetPrice);
      const trigger = toNum(plan.candidate.setup?.triggerPrice);
      const planBaseline = maxE || trigger || toNum(plan.candidate.metrics?.close);

      if (!latestPrice) {
        return {
          plan,
          latestPrice: null,
          changePct,
          planBaseline,
          targetPrice,
          diffFromEntryPct: null,
          status: "pending",
          statusLabel: priorSession ? "待今日收盘价" : "待刷新收盘价",
          detail: priorSession
            ? "当前仍为上一交易日报价，待今日开盘/收盘后自动对照计划执行区与止损线"
            : "点击右上刷新报价后自动对照计划执行区与止损线"
        };
      }

      const diffFromEntryPct = planBaseline
        ? Math.round(((latestPrice - planBaseline) / planBaseline) * 10000) / 100
        : null;

      if (stop && latestPrice <= stop) {
        return {
          plan,
          latestPrice,
          changePct,
          planBaseline,
          targetPrice,
          diffFromEntryPct,
          status: "stop-hit",
          statusLabel: "触发止损位",
          detail: `现价 ${fmtPrice(latestPrice, code)} 已跌破预设止损 ${fmtPrice(stop, code)}，应核对失效纪律`
        };
      }
      if (targetPrice && latestPrice >= targetPrice) {
        return {
          plan,
          latestPrice,
          changePct,
          planBaseline,
          targetPrice,
          diffFromEntryPct,
          status: "target-hit",
          statusLabel: "达成目标位",
          detail: `现价 ${fmtPrice(latestPrice, code)} 已触及目标价 ${fmtPrice(targetPrice, code)}${diffFromEntryPct !== null ? `（较基准 ${diffFromEntryPct >= 0 ? "+" : ""}${diffFromEntryPct.toFixed(1)}%）` : ""}，可核对分批兑现`
        };
      }
      if (minE && maxE && latestPrice >= minE && latestPrice <= maxE) {
        return {
          plan,
          latestPrice,
          changePct,
          planBaseline,
          targetPrice,
          diffFromEntryPct,
          status: "in-band",
          statusLabel: "处于买点区间",
          detail: `现价落在预设买点区间 ${fmtPrice(minE, code)}~${fmtPrice(maxE, code)} 内`
        };
      }
      if (maxE && latestPrice > maxE) {
        return {
          plan,
          latestPrice,
          changePct,
          planBaseline,
          targetPrice,
          diffFromEntryPct,
          status: "above-band",
          statusLabel: "高于上限/已启动",
          detail: `较买点上限 ${fmtPrice(maxE, code)} 高出 ${diffFromEntryPct !== null ? `${diffFromEntryPct.toFixed(1)}%` : "--"}`
        };
      }
      if (minE && latestPrice < minE) {
        return {
          plan,
          latestPrice,
          changePct,
          planBaseline,
          targetPrice,
          diffFromEntryPct,
          status: "below-band",
          statusLabel: "回落接近防守",
          detail: stop ? `距离止损 ${fmtPrice(stop, code)} 还有 ${(((latestPrice - stop) / stop) * 100).toFixed(1)}% 缓冲` : "低于计划入场下限"
        };
      }
      return {
        plan,
        latestPrice,
        changePct,
        planBaseline,
        targetPrice,
        diffFromEntryPct,
        status: "pending",
        statusLabel: "已跟踪",
        detail: `现价 ${fmtPrice(latestPrice, code)}`
      };
    });
}

/** 生成驾驶舱盘后对账复盘笔记正文，便于一键沉淀至随心记。 */
export function buildReconciliationNoteText(row: PlanReconciliationRow, dateTag: string): string {
  const sec = row.plan.candidate.security;
  const p = row.plan.candidate.plan;
  const minE = p ? toNum(p.minEntry) : null;
  const maxE = p ? toNum(p.maxEntry) : null;
  const stop = p ? toNum(p.stop) : null;
  const parts = [
    `[盘后对账 ${dateTag}] ${sec.name}(${sec.code}) ${row.statusLabel}`,
    row.latestPrice !== null ? `收盘 ${fmtPrice(row.latestPrice, sec.code)}${row.changePct !== null ? ` (${row.changePct >= 0 ? "+" : ""}${row.changePct.toFixed(2)}%)` : ""}` : "",
    p ? `计划 ${minE !== null ? `${fmtPrice(minE, sec.code)}~` : ""}${maxE !== null ? fmtPrice(maxE, sec.code) : "--"} / 止损 ${stop !== null ? fmtPrice(stop, sec.code) : "--"}${row.targetPrice ? ` / 目标 ${fmtPrice(row.targetPrice, sec.code)}` : ""}` : "",
    row.detail
  ].filter(Boolean);
  return parts.join(" · ");
}

/** 把计划的止损价与预期目标价同步成实时条件盯盘配置（保留其他已有自定义条件）。 */
export function buildPlanMonitorConfig(
  plan: SavedTrendPlan,
  existing?: StockMonitorConfig | null
): StockMonitorConfig | null {
  const stop = toNum(plan.candidate?.plan?.stop);
  const target = toNum(plan.reviewDraft?.fields?.targetPrice);
  if (!stop && !target) return null;
  const nextPlanConditions: StockMonitorConfig["conditions"] = [];
  if (stop) nextPlanConditions.push({ id: "plan-stop", field: "latest", operator: "lte", value: stop });
  if (target && (!stop || target > stop)) nextPlanConditions.push({ id: "plan-target", field: "latest", operator: "gte", value: target });
  if (!nextPlanConditions.length) return null;
  const preserved = (existing?.conditions || [])
    .filter(cond => cond.id !== "plan-stop" && cond.id !== "plan-target")
    .slice(0, Math.max(0, MAX_MONITOR_CONDITIONS - nextPlanConditions.length));
  return {
    enabled: true,
    mode: "any",
    cooldownMinutes: existing?.cooldownMinutes && existing.cooldownMinutes >= 1 ? existing.cooldownMinutes : 10,
    conditions: [...nextPlanConditions, ...preserved]
  };
}

/** 生成当日全部已对账观察股的一页汇总复盘笔记正文。 */
export function buildDailyReconciliationSummaryNote(rows: PlanReconciliationRow[], dateTag: string): string {
  const priced = rows.filter(row => row.latestPrice !== null);
  if (!priced.length) return "";
  const countOf = (status: PlanReconciliationRow["status"]) => priced.filter(row => row.status === status).length;
  const summaryParts = [
    countOf("stop-hit") ? `破止损 ${countOf("stop-hit")}` : "",
    countOf("target-hit") ? `达目标 ${countOf("target-hit")}` : "",
    countOf("in-band") ? `买点区 ${countOf("in-band")}` : "",
    countOf("above-band") ? `高于上限 ${countOf("above-band")}` : "",
    countOf("below-band") ? `接近防守 ${countOf("below-band")}` : ""
  ].filter(Boolean);
  const header = `[盘后汇总 ${dateTag}] 驾驶舱对账 ${priced.length} 只${summaryParts.length ? `（${summaryParts.join(" · ")}）` : ""}`;
  const lines = priced.slice(0, 12).map(row => {
    const sec = row.plan.candidate.security;
    const chg = row.changePct !== null ? `${row.changePct >= 0 ? "+" : ""}${row.changePct.toFixed(1)}%` : "";
    return `- ${sec.name}(${sec.code}) ${row.statusLabel}：收 ${fmtPrice(row.latestPrice!, sec.code)}${chg ? `(${chg})` : ""} · ${row.detail}`;
  });
  return [header, ...lines].join("\n");
}

export type PreopenAuctionRow = {
  code: string;
  name: string;
  secid: string;
  isHolding: boolean;
  hasPlan: boolean;
  hasMonitor: boolean;
  latestPrice: number | null;
  referencePrice: number | null;
  changePct: number | null;
  planStop: number | null;
  gapTone: "chase-warn" | "weak-alert" | "stop-hit" | "in-band" | "neutral";
  gapLabel: string;
};

export type MorningPriorityItem = {
  id: string;
  tag: string;
  tone: "danger" | "warn" | "good" | "muted";
  title: string;
  detail: string;
  actionLabel?: string | undefined;
  actionKind: "enable-batch-stop" | "open-stock" | "navigate";
  stock?: { code: string; name: string; secid?: string | undefined } | undefined;
  targetView?: string | undefined;
};

export function buildPreopenAuctionRows(input: {
  holdings: HoldingItem[];
  plans: SavedTrendPlan[];
  monitorConfigs: Record<string, StockMonitorConfig>;
  quotes: Record<string, CockpitQuote>;
  todayDate?: string | undefined;
}): PreopenAuctionRow[] {
  const byCode = new Map<string, {
    code: string;
    name: string;
    secid: string;
    isHolding: boolean;
    holdingCost: number | null;
    plan: SavedTrendPlan | null;
  }>();

  for (const h of input.holdings) {
    if (!/^\d{6}$/.test(h.code)) continue;
    byCode.set(h.code, {
      code: h.code,
      name: h.name || h.code,
      secid: h.secid || inferSecid(h.code),
      isHolding: true,
      holdingCost: toNum(h.costPrice),
      plan: null
    });
  }

  for (const plan of input.plans) {
    if (plan.archivedAt) continue;
    const sec = plan.candidate?.security;
    if (!sec?.code || !/^\d{6}$/.test(sec.code)) continue;
    const existing = byCode.get(sec.code);
    byCode.set(sec.code, {
      code: sec.code,
      name: sec.name || existing?.name || sec.code,
      secid: sec.secid || existing?.secid || inferSecid(sec.code),
      isHolding: Boolean(existing?.isHolding),
      holdingCost: existing?.holdingCost ?? null,
      plan
    });
  }

  const rows: PreopenAuctionRow[] = [];
  for (const item of byCode.values()) {
    const q = input.quotes[item.code];
    const priorSession = isQuoteFromPriorSession(q, input.todayDate);
    const latestPrice = toNum(q?.latest ?? q?.price);
    const changePct = priorSession ? null : toSignedNum(q?.changePct);
    const planStop = toNum(item.plan?.candidate?.plan?.stop);
    const minEntry = toNum(item.plan?.candidate?.plan?.minEntry) ?? toNum(item.plan?.candidate?.plan?.maxEntry);
    const maxEntry = toNum(item.plan?.candidate?.plan?.maxEntry);
    const hasMonitor = Boolean(input.monitorConfigs[item.code]?.enabled);

    let gapTone: PreopenAuctionRow["gapTone"] = "neutral";
    let gapLabel = priorSession
      ? "待 09:15 竞价（昨收参考）"
      : changePct === null
        ? "待竞价/刷新"
        : "稳健开盘";

    if (!priorSession) {
      if (latestPrice && planStop && latestPrice <= planStop) {
        gapTone = "stop-hit";
        gapLabel = "破计划止损线";
      } else if (changePct !== null && changePct >= 3.5) {
        gapTone = "chase-warn";
        gapLabel = "高开谨防追高";
      } else if (changePct !== null && changePct <= -3.0) {
        gapTone = "weak-alert";
        gapLabel = "低开警惕走弱";
      } else if (latestPrice && minEntry && maxEntry && latestPrice >= minEntry && latestPrice <= maxEntry) {
        gapTone = "in-band";
        gapLabel = "落在买点区";
      }
    }

    rows.push({
      code: item.code,
      name: item.name,
      secid: item.secid,
      isHolding: item.isHolding,
      hasPlan: Boolean(item.plan),
      hasMonitor,
      latestPrice,
      referencePrice: item.holdingCost ?? toNum(item.plan?.candidate?.metrics?.close),
      changePct,
      planStop,
      gapTone,
      gapLabel
    });
  }

  return rows.sort((a, b) => {
    const score = (row: PreopenAuctionRow) => {
      let s = Math.abs(row.changePct ?? 0);
      if (row.gapTone === "stop-hit") s += 50;
      else if (row.gapTone === "weak-alert") s += 22;
      else if (row.gapTone === "chase-warn") s += 15;
      if (row.isHolding) s += 3;
      return s;
    };
    return score(b) - score(a);
  });
}

export function buildMorningPriorities(input: {
  holdings: HoldingItem[];
  monitorConfigs: Record<string, StockMonitorConfig>;
  copilotAlerts: Array<{
    id: string;
    tag: string;
    title: string;
    detail: string;
    targetView: string;
    severity?: string | undefined;
    stock?: { code: string; name: string; secid?: string | undefined } | undefined;
  }>;
  planReconciliation: PlanReconciliationRow[];
  tItems: TItem[];
  urgentNotesCount: number;
  newsItems: Array<{
    title?: string | undefined;
    type?: string | undefined;
    codes?: string[] | undefined;
    relatedStocks?: Array<{ code?: string | undefined }> | undefined;
    importance?: string | undefined;
    importanceScore?: number | undefined;
  }>;
}): MorningPriorityItem[] {
  const priorities: MorningPriorityItem[] = [];

  for (const alert of input.copilotAlerts.slice(0, 2)) {
    priorities.push({
      id: `prio-alert-${alert.id}`,
      tag: alert.tag || "高优预警",
      tone: alert.severity === "critical" ? "danger" : "warn",
      title: alert.title,
      detail: alert.detail,
      actionLabel: alert.stock ? "查看个股" : "前去处理",
      actionKind: alert.stock && alert.targetView === "dashboard" ? "open-stock" : "navigate",
      ...(alert.stock ? { stock: alert.stock } : {}),
      targetView: alert.targetView
    });
  }

  const unmonitoredHoldings = input.holdings.filter(h => /^\d{6}$/.test(h.code) && !input.monitorConfigs[h.code]?.enabled);
  if (unmonitoredHoldings.length > 0) {
    priorities.push({
      id: "prio-unmonitored-holdings",
      tag: "风控补漏",
      tone: "warn",
      title: `${unmonitoredHoldings.length} 只持仓尚未设止损盯盘`,
      detail: `${unmonitoredHoldings.slice(0, 3).map(h => h.name).join("、")}${unmonitoredHoldings.length > 3 ? "等" : ""}建议开盘前加 -5% 防守预警`,
      actionLabel: "一键加 -5% 止损",
      actionKind: "enable-batch-stop"
    });
  }

  const stopOrBuyPlan = input.planReconciliation.find(r => r.status === "stop-hit") || input.planReconciliation.find(r => r.status === "in-band");
  if (stopOrBuyPlan) {
    const sec = stopOrBuyPlan.plan.candidate.security;
    priorities.push({
      id: `prio-plan-${stopOrBuyPlan.plan.id}`,
      tag: stopOrBuyPlan.status === "stop-hit" ? "计划止损" : "计划买点",
      tone: stopOrBuyPlan.status === "stop-hit" ? "danger" : "good",
      title: `${sec.name} ${stopOrBuyPlan.statusLabel}`,
      detail: stopOrBuyPlan.detail,
      actionLabel: "看K线对照",
      actionKind: "open-stock",
      stock: { code: sec.code, name: sec.name, secid: sec.secid }
    });
  }

  const holdingCodes = new Set(input.holdings.map(h => h.code));
  const hitAnnouncement = input.newsItems.find(item => {
    const itemCodes = [
      ...(Array.isArray(item.codes) ? item.codes.map(String) : []),
      ...(Array.isArray(item.relatedStocks) ? item.relatedStocks.map(stock => String(stock?.code || "")).filter(Boolean) : [])
    ];
    return itemCodes.some(code => holdingCodes.has(code));
  });
  if (hitAnnouncement) {
    priorities.push({
      id: "prio-holding-news",
      tag: hitAnnouncement.type === "announcement" ? "持仓公告" : "关联快讯",
      tone: "warn",
      title: String(hitAnnouncement.title || "持仓关联重点信息").slice(0, 46),
      detail: "与当前持仓标的直接相关，建议开盘前确认利好/风险属性",
      actionLabel: "查看资讯",
      actionKind: "navigate",
      targetView: "news"
    });
  }

  const unlockedT = input.tItems.find(item => Number(item.config?.sellableShares || 0) > 0);
  if (unlockedT) {
    priorities.push({
      id: `prio-t-${unlockedT.code}`,
      tag: "做T就绪",
      tone: "good",
      title: `${unlockedT.name} T+1 可卖底仓 ${unlockedT.config.sellableShares} 股`,
      detail: `成本基准 ${unlockedT.config.costPrice > 0 ? fmtPrice(unlockedT.config.costPrice, unlockedT.code) : "自动跟踪"}，等待冲高/急跌偏离信号`,
      actionLabel: "打开做T",
      actionKind: "navigate",
      targetView: "t-assistant"
    });
  }

  if (input.urgentNotesCount > 0) {
    priorities.push({
      id: "prio-notes",
      tag: "随心记待办",
      tone: "muted",
      title: `还有 ${input.urgentNotesCount} 条交易条件备忘待处理`,
      detail: "可在下方随心记列表直接打勾完成或前往细化提醒条件",
      actionLabel: "随心记",
      actionKind: "navigate",
      targetView: "notes"
    });
  }

  return priorities.slice(0, 3);
}

export type MarketPulseTone = "attack" | "warning" | "repair" | "defense" | "neutral";

export interface MarketPulse {
  date: string;
  session: string;
  generatedAt: string;
  tone: MarketPulseTone;
  regimeName: string;
  headline: string;
  posture: string;
  provisional: boolean;
  stale: boolean;
  breadth: { up: number; down: number; flat: number; upRatio: number } | null;
  averageReturn: number | null;
  limit: { up: number; down: number; failedRate: number | null; maxHeight: number | null } | null;
  indices: Array<{ name: string; close: number; changePct: number | null; trend: string }>;
  sectors: Array<{ name: string; leaderName: string }>;
  risks: string[];
}

const PULSE_TONES = new Set<string>(["attack", "warning", "repair", "defense", "neutral"]);
const PULSE_INDEX_ORDER = ["上证指数", "深证成指", "创业板指", "沪深300", "中证全指"];

const pulseRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const pulseNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const pulseText = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

export function buildMarketPulse(review: unknown, today?: string): MarketPulse | null {
  const root = pulseRecord(review);
  if (!root) return null;
  const regime = pulseRecord(root.regime);
  const regimeName = pulseText(regime?.name);
  const posture = pulseText(regime?.posture);
  const market = pulseRecord(root.market);
  const up = pulseNumber(market?.upCount);
  const down = pulseNumber(market?.downCount);
  const marketUsable = market !== null && market.available !== false && up !== null && down !== null && up + down > 0;
  if (!regimeName && !marketUsable) return null;

  const toneRaw = pulseText(regime?.tone);
  const tone: MarketPulseTone = PULSE_TONES.has(toneRaw) ? toneRaw as MarketPulseTone : "neutral";
  const decision = pulseRecord(root.decision);
  const stale = Boolean(today && pulseText(root.date) && pulseText(root.date) < today);
  let provisional = decision?.status === "watch";
  let headline = provisional && regimeName
    ? `盘中暂看「${regimeName}」：${posture}`
    : pulseText(decision?.headline) || (regimeName ? `${regimeName}：${posture}` : "");
  if (stale) {
    provisional = false;
    headline = headline.startsWith("今天") ? `上个交易日${headline.slice(2)}` : `上个交易日：${headline}`;
  }

  const flat = pulseNumber(market?.flatCount);
  const breadth = marketUsable
    ? { up: up as number, down: down as number, flat: flat ?? 0, upRatio: (up as number) / ((up as number) + (down as number) + (flat ?? 0)) }
    : null;
  const averageReturn = market !== null && market.available !== false ? pulseNumber(market.averageReturn) : null;

  const ecology = pulseRecord(root.ecology);
  const ecoUp = pulseNumber(ecology?.limitUpCount);
  const ecoDown = pulseNumber(ecology?.limitDownCount);
  const emotion = pulseRecord(root.emotion);
  const emoUp = pulseNumber(emotion?.limitUpCount);
  const emoDown = pulseNumber(emotion?.limitDownCount);
  const limit = ecology !== null && ecology.available !== false && ecoUp !== null && ecoDown !== null
    ? { up: ecoUp, down: ecoDown, failedRate: pulseNumber(ecology?.failedRate), maxHeight: pulseNumber(ecology?.maxHeight) }
    : emoUp !== null && emoDown !== null
      ? { up: emoUp, down: emoDown, failedRate: null, maxHeight: null }
      : null;

  const indices = (Array.isArray(root.indices) ? root.indices : [])
    .map((entry) => {
      const row = pulseRecord(entry);
      const name = pulseText(row?.name);
      const close = pulseNumber(row?.close);
      if (!row || row.available === false || close === null || !name) return null;
      const returns = pulseRecord(row.returns);
      return { name, close, changePct: pulseNumber(returns?.r1), trend: pulseText(row?.trend) };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null)
    .sort((a, b) => {
      const indexOf = (name: string) => { const i = PULSE_INDEX_ORDER.indexOf(name); return i === -1 ? PULSE_INDEX_ORDER.length : i; };
      return indexOf(a.name) - indexOf(b.name);
    });

  const sectors = (Array.isArray(root.focusSectors) ? root.focusSectors : [])
    .map((entry) => {
      const row = pulseRecord(entry);
      const name = pulseText(row?.name);
      return name ? { name, leaderName: pulseText(row?.leaderName) } : null;
    })
    .filter((row): row is NonNullable<typeof row> => row !== null)
    .slice(0, 3);

  const risks = (Array.isArray(root.riskSignals) ? root.riskSignals : []).map(pulseText).filter(Boolean).slice(0, 3);

  return {
    date: pulseText(root.date),
    session: pulseText(root.session),
    generatedAt: pulseText(root.generatedAt),
    tone,
    regimeName,
    headline,
    posture,
    provisional,
    stale,
    breadth,
    averageReturn,
    limit,
    indices,
    sectors,
    risks
  };
}

export type SentinelRoleFilter = "all" | "signal" | "持仓" | "计划" | "做T" | "自选";

export function isSentinelSignalActive(
  row: UnifiedSentinelRow,
  planStatus?: PlanReconciliationRow["status"]
): boolean {
  return (
    row.monitorTone === "alert"
    || row.tTone === "buy"
    || row.tTone === "sell"
    || planStatus === "stop-hit"
    || planStatus === "target-hit"
    || planStatus === "in-band"
  );
}

export function filterSentinelRows(
  rows: UnifiedSentinelRow[],
  roleFilter: SentinelRoleFilter,
  planStatusByCode?: ReadonlyMap<string, Pick<PlanReconciliationRow, "status">>
): UnifiedSentinelRow[] {
  if (roleFilter === "all") return rows;
  if (roleFilter === "signal") {
    return rows.filter(row => isSentinelSignalActive(row, planStatusByCode?.get(row.code)?.status));
  }
  return rows.filter(row => row.roles.includes(roleFilter));
}

export function summarizeSentinelRoleCounts(
  rows: UnifiedSentinelRow[],
  planStatusByCode?: ReadonlyMap<string, Pick<PlanReconciliationRow, "status">>
): Record<SentinelRoleFilter, number> {
  const counts: Record<SentinelRoleFilter, number> = {
    all: rows.length,
    signal: 0,
    "持仓": 0,
    "计划": 0,
    "做T": 0,
    "自选": 0
  };
  for (const row of rows) {
    if (isSentinelSignalActive(row, planStatusByCode?.get(row.code)?.status)) counts.signal += 1;
    if (row.roles.includes("持仓")) counts["持仓"] += 1;
    if (row.roles.includes("计划")) counts["计划"] += 1;
    if (row.roles.includes("做T")) counts["做T"] += 1;
    if (row.roles.includes("自选")) counts["自选"] += 1;
  }
  return counts;
}
