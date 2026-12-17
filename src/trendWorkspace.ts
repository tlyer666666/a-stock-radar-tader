import type { TrendCandidate, TrendScanStatus, TrendScanRequest } from "./trendScreenerTypes";
import { validStrategySnapshot, strategyName, sameTrendStrategy } from "./trendStrategyConfig";
import { inferAssetType, inferSecid } from "./domain/securityIdentifiers";
import { priceDecimalsOf, priceTickOf } from "./domain/etfTradingRule";
import { isPlainRecord } from "./numericValue";
import {
  readTrendPlans,
  trendPlanId,
  writeTrendPlans,
  type PlanStorage,
  type SavedTrendPlan
} from "./trendPlanStorage";

export * from "./trendPlanStorage";

const record = isPlainRecord;

export function createSavedTrendPlan(candidate: TrendCandidate, status: Pick<TrendScanStatus, "isPreview" | "marketGate" | "coverageComplete">, savedAt = new Date().toISOString()): SavedTrendPlan {
  return {
    id: trendPlanId(candidate, Boolean(status.isPreview)), savedAt,
    isPreview: Boolean(status.isPreview), coverageComplete: status.coverageComplete,
    marketGate: status.marketGate,
    // The saved plan is a dated snapshot, independent of subsequent scan updates.
    candidate: JSON.parse(JSON.stringify(candidate)) as TrendCandidate
  };
}

// The canonical key keeps legacy classic snapshots comparable with supported classic metadata.
function candidateReviewKey(candidate: TrendCandidate): string {
  const strategy = candidate.strategy;
  const identity = !strategy || (strategy.id === "classic-v1" && validStrategySnapshot(strategy)) ? ["classic-v1"] :
    [strategy.id, strategy.version, strategy.configHash, Object.entries(strategy.config).sort(([a], [b]) => a.localeCompare(b))];
  return JSON.stringify([candidate.security.secid, identity]);
}

export function indexTrendCandidates(candidates: TrendCandidate[]): ReadonlyMap<string, TrendCandidate> {
  const index = new Map<string, TrendCandidate>();
  for (const candidate of candidates) {
    const key = candidateReviewKey(candidate);
    if (!index.has(key)) index.set(key, candidate);
  }
  return index;
}

export function reviewSavedTrendPlan(plan: SavedTrendPlan, status: TrendScanStatus | null, candidateIndex?: ReadonlyMap<string, TrendCandidate>): {
  verificationAvailable: boolean;
  marketGate: TrendScanStatus["marketGate"];
  latestCandidate?: TrendCandidate;
  latestAsOf?: string;
} {
  const unavailable = { verificationAvailable: false, marketGate: "unknown" as const };
  if (!status || Boolean(status.isPreview) !== plan.isPreview || !status.asOf || status.asOf < plan.candidate.asOf) return unavailable;
  const snapshots = status.strategies || (status.strategy ? [status.strategy] : []);
  const comparable = snapshots.length ? snapshots.some(snapshot => sameTrendStrategy(snapshot, plan.candidate.strategy)) :
    !status.strategies && sameTrendStrategy(status.strategy, plan.candidate.strategy);
  if (!comparable) return unavailable;
  const indexed = candidateIndex?.get(candidateReviewKey(plan.candidate));
  const observed = candidateIndex ? (indexed && sameTrendStrategy(indexed.strategy, plan.candidate.strategy) ? indexed : undefined) :
    status.candidates.find(candidate => candidate.security.secid === plan.candidate.security.secid && sameTrendStrategy(candidate.strategy, plan.candidate.strategy));
  // A stale stock row cannot establish either a current signal or an absence.
  if (observed && observed.asOf !== status.asOf) return unavailable;
  const legacySingle = snapshots.length <= 1 && (!status.strategies || Boolean(status.strategy));
  const complete = status.phase === "completed" && (status.strategyStats ?
    status.strategyStats.some(stat => sameTrendStrategy(stat.strategy, plan.candidate.strategy) && stat.coverageComplete) :
    legacySingle && status.coverageComplete);
  if (!observed && !complete) return unavailable;
  return { verificationAvailable: true, marketGate: status.marketGate, latestAsOf: status.asOf,
    ...(observed ? { latestCandidate: observed } : {}) };
}

export function restoreTrendPlan(plan: SavedTrendPlan, now = new Date().toISOString()): SavedTrendPlan {
  const { archivedAt: _archivedAt, archivedReason: _archivedReason, ...rest } = plan;
  return { ...rest, restoredAt: now };
}

export function archiveTrendPlan(storage: PlanStorage, id: string, now = new Date().toISOString()): boolean {
  const read = readTrendPlans(storage);
  if (read.error || !read.plans.some(plan => plan.id === id && !plan.archivedAt)) return false;
  return writeTrendPlans(storage, read.plans.map(plan => plan.id === id ? { ...plan, archivedAt: now, archivedReason: "手动移出驾驶舱" } : plan));
}

export function isQuickObservationCandidate(candidate: TrendCandidate): boolean {
  const { metrics } = candidate;
  return candidate.stage === "watch" && candidate.limitDate === null && candidate.patterns.length === 0 && !candidate.strategy &&
    metrics.avgAmount20 === 0 && metrics.ma20 === metrics.close && metrics.ma60 === metrics.close && metrics.deviationPercent === 0;
}

export function csvCell(value: unknown): string {
  const original = value == null ? "" : String(value);
  // Quoting alone does not prevent spreadsheet programs from evaluating formulas.
  const safe = /^[\s\uFEFF]*[=+\-@]/.test(original) || /^[\t\r\n]/.test(original) ? `'${original}` : original;
  return `"${safe.replace(/"/g, '""')}"`;
}

type CandidateExport = Pick<SavedTrendPlan, "candidate" | "isPreview" | "coverageComplete" | "marketGate"> & { savedAt?: string };

export function trendCandidatesCsv(rows: CandidateExport[]): string {
  const header = ["数据性质", "代码", "名称", "数据截止日", "快照保存时间", "板块", "行业", "阶段", "形态", "涨停日期", "涨停后交易日", "收盘", "MA20", "MA60", "距MA20(%)", "20日平均成交额(元)", "20日超额涨幅(百分点)", "参考止损S", "最高参考入场Pmax", "Pmax下计划风险(%)", "市场门槛", "覆盖状态", "规则依据", "待复核事项", "使用说明", "策略版本", "参数快照", "配置指纹", "最低参考入场", "止损引用形态", "策略名称", "独立信号", "触发参考价", "技术指标", "入场类型", "20日成交额中位数(元)"];
  const gateNames = { open: "通过", blocked: "暂停新开仓", unknown: "未知" };
  const body = rows.map(({ candidate: candidate, isPreview, savedAt, coverageComplete, marketGate }) => [
    isPreview ? "DEMO 虚构演示" : "扫描结果 / 待人工复核",
    /^\d+$/.test(candidate.security.code) ? `'${candidate.security.code}` : candidate.security.code,
    candidate.security.name, candidate.asOf, savedAt || "", candidate.board, candidate.security.industry || "",
    candidate.stage === "signal" ? "收盘信号" : "趋势观察", candidate.patterns.join("+"), candidate.limitDate, candidate.daysSinceLimit,
    candidate.metrics.close, ...(isQuickObservationCandidate(candidate) ? ["", "", "", "", ""] : [candidate.metrics.ma20, candidate.metrics.ma60, candidate.metrics.deviationPercent,
    candidate.metrics.avgAmount20, candidate.metrics.relativeStrength20]),
    candidate.plan?.stop, candidate.plan?.maxEntry, candidate.plan?.maxRiskPercent,
    gateNames[marketGate], coverageComplete ? "完整" : "未完成 / 待核验",
    candidate.evidence.map((item) => `${item.passed ? "通过" : "未满足"} ${item.label}：${item.value}；规则：${item.rule}`).join(" | "),
    candidate.warnings.join("；"), "历史快照；次日人工复核；非持仓记录；不自动下单或退出",
    candidate.strategy ? `${candidate.strategy.id}@${candidate.strategy.version}` : "classic-v1@1.0.0",
    JSON.stringify(candidate.strategy?.config || {}), candidate.strategy?.configHash || "旧版快照", candidate.plan?.minEntry, candidate.primaryPattern || "", strategyName(candidate.strategy), candidate.setup?.label || "", candidate.setup?.triggerPrice ?? "", candidate.technical ? JSON.stringify(candidate.technical.indicators) : "", candidate.plan?.entryType || "旧版未区分", candidate.metrics.medianAmount20 ?? ""
  ]);
  return "\uFEFF" + [header, ...body].map((row) => row.map(csvCell).join(",")).join("\r\n");
}


export const TREND_SCAN_JOURNAL_KEY = "a-stock-radar:trend-scan-journal:v1";
export type TrendScanJournalInput = {
  request: TrendScanRequest;
  reason: string;
  range: { start: string | null; end: string | null };
  requestedAt: string;
  asOf: string | null;
  isPreview: boolean;
  strategies?: TrendScanStatus["strategies"];
};
export type TrendScanJournalEntry = TrendScanJournalInput & { parameterHash: string };
export function readTrendScanJournal(storage: PlanStorage): TrendScanJournalEntry[] {
  const raw = storage.getItem(TREND_SCAN_JOURNAL_KEY);
  if (raw === null) return [];
  let data: unknown;
  try { data = JSON.parse(raw); } catch { throw new Error("本地扫描日志格式错误，原始记录保留"); }
  if (!record(data) || data.version !== 1 || !Array.isArray(data.entries) || !data.entries.every(entry =>
    record(entry) && typeof entry.reason === "string" && typeof entry.requestedAt === "string" &&
    typeof entry.parameterHash === "string" && /^[a-f0-9]{64}$/.test(entry.parameterHash) && record(entry.request) && record(entry.range) &&
    [entry.range.start, entry.range.end, entry.asOf].every(value => value === null || typeof value === "string") && typeof entry.isPreview === "boolean")) throw new Error("本地扫描日志格式错误，原始记录保留");
  return (data.entries as TrendScanJournalEntry[]).slice(0, 200);
}
export async function appendTrendScanJournal(storage: PlanStorage, input: TrendScanJournalInput): Promise<TrendScanJournalEntry> {
  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : record(value) ?
    Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(canonical({ request: input.request, strategies: input.strategies || [] }))));
  const parameterHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  const entry: TrendScanJournalEntry = { ...JSON.parse(JSON.stringify(input)), reason: input.reason.slice(0, 1000), parameterHash };
  // 旧日志损坏时不能让之后的每次扫描都写失败：把损坏的原文另存到 :corrupt 键留档，从空日志重新开始记。
  let previous: TrendScanJournalEntry[] = [];
  try { previous = readTrendScanJournal(storage); }
  catch {
    const raw = storage.getItem(TREND_SCAN_JOURNAL_KEY);
    if (raw !== null) { try { storage.setItem(`${TREND_SCAN_JOURNAL_KEY}:corrupt`, raw.slice(0, 2_000_000)); } catch { /* 留档失败不阻止新日志 */ } }
  }
  storage.setItem(TREND_SCAN_JOURNAL_KEY, JSON.stringify({ version: 1, entries: [entry, ...previous].slice(0, 200) }));
  return entry;
}
export function trendScanJournalCsv(entries: TrendScanJournalEntry[]): string {
  return "\uFEFF" + [["请求时间", "原因", "研究起始", "研究截止", "数据截止", "数据性质", "参数指纹", "冻结参数", "策略版本快照"], ...entries.map(entry =>
    [entry.requestedAt, entry.reason, entry.range.start, entry.range.end, entry.asOf, entry.isPreview ? "DEMO 虚构演示" : "市场扫描 / 未经收益验证", entry.parameterHash, JSON.stringify(entry.request), JSON.stringify(entry.strategies || [])])]
    .map(row => row.map(csvCell).join(",")).join("\r\n");
}

function boardForCode(code: string): TrendCandidate["board"] {
  if (/^68[89]/.test(code)) return "star";
  if (/^(?:300|301|302)/.test(code)) return "growth";
  if (/^(?:(?:43|83|87|88)\d{4}|920\d{3})$/.test(code)) return "beijing";
  return "main";
}

const round2 = (value: number): number => Math.round(value * 100) / 100;
const roundDigits = (value: number, digits = 2): number => {
  const factor = digits === 3 ? 1000 : 100;
  return Math.round(value * factor) / factor;
};

type QuickObservationPlanInput = {
  code: string;
  name: string;
  secid?: string | undefined;
  assetType?: "stock" | "etf" | "convertibleBond" | undefined;
  referencePrice?: number | null | undefined;
  asOf?: string | undefined;
  reason?: string | undefined;
  stopPercent?: number | undefined;
  source?: string | undefined;
};

function buildQuickObservationPlan(input: QuickObservationPlanInput): { ok: true; plan: SavedTrendPlan } | { ok: false; error: string; missingPrice?: boolean } {
  const code = String(input.code || "").trim();
  if (!/^\d{6}$/.test(code)) return { ok: false, error: "仅支持 6 位 A 股代码建立观察计划" };
  const ref = Number(input.referencePrice);
  if (!Number.isFinite(ref) || ref <= 0) {
    return { ok: false, error: "当前标的缺少有效参考价格，请先刷新行情后重试", missingPrice: true };
  }
  const digits = priceDecimalsOf(code);
  const tick = priceTickOf(code);
  const factor = digits === 3 ? 1000 : 100;
  const basePrice = ref;
  const stopPct = Number.isFinite(input.stopPercent) && Number(input.stopPercent) > 1 && Number(input.stopPercent) <= 20
    ? Math.min(7.5, Number(input.stopPercent))
    : 6;
  const stop = roundDigits(Math.max(tick, basePrice * (1 - stopPct / 100)), digits);
  const maxAllowedByStop = Math.floor((stop / 0.92 + 1e-9) * factor) / factor;
  const minEntry = roundDigits(Math.min(maxAllowedByStop, Math.max(stop + tick, basePrice * 0.99)), digits);
  const maxEntry = roundDigits(Math.max(minEntry, Math.min(maxAllowedByStop, basePrice * 1.02)), digits);
  const maxRiskPercent = Math.max(0.5, round2(((maxEntry - stop) / maxEntry) * 100));
  const secid = typeof input.secid === "string" && /^[01]\.\d{6}$/.test(input.secid)
    ? input.secid
    : inferSecid(code);
  const resolvedAssetType = input.assetType === "etf" || input.assetType === "convertibleBond" || input.assetType === "stock"
    ? input.assetType
    : inferAssetType(code);
  const asOf = input.asOf && /^\d{4}-\d{2}-\d{2}$/.test(input.asOf)
    ? input.asOf
    : new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

  const candidate: TrendCandidate = {
    security: {
      code,
      name: String(input.name || code).slice(0, 24) || code,
      secid,
      assetType: resolvedAssetType
    },
    board: boardForCode(code),
    asOf,
    limitDate: null,
    daysSinceLimit: null,
    patterns: [],
    stage: "watch",
    evidence: [
      {
        label: "快速观察入池",
        passed: true,
        value: input.reason ? String(input.reason).slice(0, 60) : `参考价 ${basePrice.toFixed(digits)}`,
        rule: "AI 选股/看盘一键转入趋势观察"
      }
    ],
    metrics: {
      close: roundDigits(basePrice, digits),
      ma20: roundDigits(basePrice, digits),
      ma60: roundDigits(basePrice, digits),
      avgAmount20: 0,
      deviationPercent: 0,
      relativeStrength20: null,
      atr14: roundDigits(Math.max(tick, basePrice * 0.03), digits)
    },
    plan: {
      entryType: "close-confirmation",
      stop,
      minEntry,
      maxEntry,
      maxRiskPercent,
      holdingDays: "3~10 个交易日"
    },
    warnings: ["由快捷入口转入观察计划，请结合开盘承接与预设止损人工复核"]
  };

  const source = typeof input.source === "string" ? input.source.trim().slice(0, 24) : "";
  const plan = createSavedTrendPlan(candidate, { isPreview: false, coverageComplete: true, marketGate: "open" });
  return { ok: true, plan: source ? { ...plan, source } : plan };
}

/**
 * 从 AI 选股 / 个股快速生成合规的趋势观察计划并写入 `TREND_PLAN_STORAGE_KEY`，
 * 以便「今日驾驶舱」与「专业复盘」直接承接买点区间与止损对照。
 */
export function saveQuickObservationPlan(
  storage: PlanStorage,
  input: QuickObservationPlanInput
): { ok: true; plan: SavedTrendPlan; created: boolean } | { ok: false; error: string } {
  const code = String(input.code || "").trim();
  if (!/^\d{6}$/.test(code)) return { ok: false, error: "仅支持 6 位 A 股代码建立观察计划" };
  const read = readTrendPlans(storage);
  if (read.error) return { ok: false, error: read.error };

  const existing = read.plans.find(item => !item.archivedAt && item.candidate.security.code === code);
  if (existing) {
    return { ok: true, plan: existing, created: false };
  }

  const built = buildQuickObservationPlan(input);
  if (!built.ok) return { ok: false, error: built.error };
  const ok = writeTrendPlans(storage, [built.plan, ...read.plans]);
  return ok ? { ok: true, plan: built.plan, created: true } : { ok: false, error: "观察计划写入本机存储失败" };
}

/** 批量流转多个标的至次日观察计划，仅执行一次读取、校验、落盘与事件广播。 */
export function saveQuickObservationPlansBatch(
  storage: PlanStorage,
  inputs: QuickObservationPlanInput[]
): { created: string[]; existing: string[]; missingPrice: string[]; invalid: string[]; storageError: string } {
  const read = readTrendPlans(storage);
  if (read.error) {
    return { created: [], existing: [], missingPrice: [], invalid: [], storageError: read.error };
  }
  const activeCodes = new Set(read.plans.filter(item => !item.archivedAt).map(item => item.candidate.security.code));
  const pendingById = new Map<string, SavedTrendPlan>();
  const created: string[] = [];
  const existing: string[] = [];
  const missingPrice: string[] = [];
  const invalid: string[] = [];

  for (const input of inputs) {
    const code = String(input.code || "").trim();
    if (!/^\d{6}$/.test(code)) {
      invalid.push(code);
      continue;
    }
    if (activeCodes.has(code)) {
      existing.push(code);
      continue;
    }
    const built = buildQuickObservationPlan(input);
    if (!built.ok) {
      if (built.missingPrice) missingPrice.push(code);
      else invalid.push(code);
      continue;
    }
    activeCodes.add(code);
    pendingById.set(built.plan.id, built.plan);
    created.push(code);
  }

  if (pendingById.size > 0) {
    const newPlans = [...pendingById.values()];
    const ok = writeTrendPlans(storage, [...newPlans, ...read.plans]);
    if (!ok) {
      return {
        created: [],
        existing,
        missingPrice,
        invalid,
        storageError: "观察计划写入本机存储失败，请检查磁盘或浏览器存储配额"
      };
    }
  }
  return { created, existing, missingPrice, invalid, storageError: "" };
}
