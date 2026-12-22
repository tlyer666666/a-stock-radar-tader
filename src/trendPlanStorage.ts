import type { TrendCandidate, TrendScanStatus } from "./trendScreenerTypes";
import { validStrategySnapshot, libraryDefinition } from "./trendStrategyConfig";
import { isCalendarCovered, isTradingDay } from "./features/notes/notesModel";
import { formatShanghaiDate } from "./dateUtils";
import { isFiniteNumber, isPlainRecord } from "./numericValue";
import { areSafeLocalWritesPaused } from "./safeStorage";

export const TREND_PLAN_STORAGE_KEY = "a-stock-radar:trend-plans:v1";
export type TrendReviewDraft = { fields: Record<string, string>; checks: Record<string, boolean> };

export type SavedTrendPlan = {
  id: string;
  savedAt: string;
  isPreview: boolean;
  coverageComplete: boolean;
  marketGate: TrendScanStatus["marketGate"];
  candidate: TrendCandidate;
  reviewDraft?: TrendReviewDraft;
  archivedAt?: string;
  archivedReason?: string;
  restoredAt?: string;
  source?: string;
};

export type PlanStorage = Pick<Storage, "getItem" | "setItem">;
export type PlanReadResult = { plans: SavedTrendPlan[]; error: string };
const record = isPlainRecord;
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

export function trendPlanId(candidate: TrendCandidate, isPreview: boolean): string {
  const identity = [isPreview ? "demo" : "market", candidate.security.secid, candidate.asOf, candidate.limitDate];
  if (candidate.strategy && candidate.strategy.id !== "classic-v1") identity.push(candidate.strategy.id, candidate.strategy.version, candidate.strategy.configHash);
  return JSON.stringify(identity);
}

function validCandidate(value: unknown): value is TrendCandidate {
  if (!record(value) || !record(value.security) || !record(value.metrics)) return false;
  const security = value.security;
  const metrics = value.metrics;
  if (![security.code, security.name, security.secid, value.asOf].every((item) => typeof item === "string" && item.length > 0)) return false;
  // 经典技术策略库的候选可以没有近期涨停（limitDate 为 null）；有涨停时必须带完整的涨停证据。
  const hasLimit = value.limitDate !== null;
  if (hasLimit && !(typeof value.limitDate === "string" && value.limitDate.length > 0)) return false;
  if (security.industry !== undefined && typeof security.industry !== "string") return false;
  if (security.assetType !== undefined && !["stock", "etf", "convertibleBond"].includes(String(security.assetType))) return false;
  if (!["main", "growth", "star", "beijing"].includes(String(value.board)) || !["signal", "watch"].includes(String(value.stage))) return false;
  if (hasLimit ? !["official", "calculated"].includes(String(value.limitEvidence)) || !isFiniteNumber(value.daysSinceLimit) : value.daysSinceLimit !== null) return false;
  if (!strings(value.patterns) || !value.patterns.every((pattern) => pattern === "A" || pattern === "B") || !strings(value.warnings)) return false;
  if (![metrics.close, metrics.ma20, metrics.ma60, metrics.avgAmount20, metrics.deviationPercent, metrics.atr14].every(isFiniteNumber)) return false;
  if (metrics.medianAmount20 !== undefined && (!isFiniteNumber(metrics.medianAmount20) || metrics.medianAmount20 <= 0)) return false;
  if (record(value.plan) && value.plan.entryType !== undefined && !["breakout", "close-confirmation"].includes(String(value.plan.entryType))) return false;
  if (metrics.relativeStrength20 !== null && !isFiniteNumber(metrics.relativeStrength20)) return false;
  if (!Array.isArray(value.evidence) || !value.evidence.every((item) => record(item) && typeof item.label === "string" && typeof item.passed === "boolean" && typeof item.value === "string" && typeof item.rule === "string")) return false;
  if (value.plan !== null && (!record(value.plan) || ![value.plan.stop, value.plan.maxEntry, value.plan.maxRiskPercent].every(isFiniteNumber) || typeof value.plan.holdingDays !== "string")) return false;
  if (value.strategy !== undefined && !validStrategySnapshot(value.strategy)) return false;
  if (record(value.strategy) && value.strategy.id === "quality-v2") {
    if (!record(value.quality) || !["A", "B", null].includes(value.primaryPattern as "A" | "B" | null)) return false;
    const q = value.quality;
    if (![q.atr14Previous, q.extensionAtr, q.closeLocation, q.volumeRatio, q.volumeMedian20, q.holdingMa20Count, q.stopDistanceAtr].every(isFiniteNumber)) return false;
    if (Number(q.atr14Previous) < 0 || Number(q.volumeMedian20) < 0 || Number(q.volumeRatio) < 0 || Number(q.closeLocation) < 0 || Number(q.closeLocation) > 1 || !Number.isInteger(q.holdingMa20Count) || Number(q.holdingMa20Count) < 0 || Number(q.holdingMa20Count) > 3) return false;
    if (typeof q.ma60Rising !== "boolean" || typeof q.relativeStrengthPositive !== "boolean") return false;
    const maxAllowedRisk = record(value.plan) && value.plan.manualOverride === true ? 35 : 8;
    if (value.stage === "signal" && !record(value.plan)) return false;
    if (value.stage === "watch" && value.plan !== null) return false;
    if (record(value.plan) && (!isFiniteNumber(value.plan.minEntry) || Number(value.plan.stop) <= 0 || value.plan.minEntry <= Number(value.plan.stop) || value.plan.minEntry > Number(value.plan.maxEntry) || Number(value.plan.maxRiskPercent) > maxAllowedRisk || Number(value.plan.maxRiskPercent) < 0)) return false;
  }
  if (record(value.strategy) && libraryDefinition(String(value.strategy.id))) {
    if (!record(value.setup) || value.setup.id !== value.strategy.id || typeof value.setup.label !== "string" || !isFiniteNumber(value.setup.triggerPrice) || Number(value.setup.triggerPrice) <= 0 || typeof value.setup.stopBasis !== "string") return false;
    if (!record(value.technical) || !record(value.technical.indicators) || !Object.values(value.technical.indicators).every(isFiniteNumber) || !Object.keys(value.technical.indicators).length) return false;
    if ((value.patterns as string[]).length !== 0 || (value.primaryPattern !== undefined && value.primaryPattern !== null)) return false;
    const maxAllowedRisk = record(value.plan) && value.plan.manualOverride === true ? 35 : 8;
    if (value.stage === "signal" && !record(value.plan)) return false;
    if (value.stage === "watch" && value.plan !== null) return false;
    if (record(value.plan) && (!isFiniteNumber(value.plan.minEntry) || Number(value.plan.stop) <= 0 || Number(value.plan.minEntry) <= Number(value.plan.stop) || Number(value.plan.minEntry) > Number(value.plan.maxEntry) || Number(value.plan.maxRiskPercent) > maxAllowedRisk || Number(value.plan.maxRiskPercent) < 0)) return false;
  }
  return true;
}

function validPlan(value: unknown): value is SavedTrendPlan {
  return record(value) && validCandidate(value.candidate) &&
    typeof value.isPreview === "boolean" && typeof value.coverageComplete === "boolean" &&
    ["open", "blocked", "unknown"].includes(String(value.marketGate)) &&
    typeof value.savedAt === "string" && !Number.isNaN(Date.parse(value.savedAt)) &&
    value.id === trendPlanId(value.candidate, value.isPreview) &&
    (value.archivedAt === undefined || (typeof value.archivedAt === "string" && !Number.isNaN(Date.parse(value.archivedAt)))) &&
    (value.archivedReason === undefined || (typeof value.archivedReason === "string" && value.archivedReason.length <= 40)) &&
    (value.restoredAt === undefined || (typeof value.restoredAt === "string" && !Number.isNaN(Date.parse(value.restoredAt)))) &&
    (value.source === undefined || (typeof value.source === "string" && value.source.length <= 24)) &&
    (value.reviewDraft === undefined || (record(value.reviewDraft) && record(value.reviewDraft.fields) && record(value.reviewDraft.checks) &&
      Object.values(value.reviewDraft.fields).every((item) => typeof item === "string") &&
      Object.values(value.reviewDraft.checks).every((item) => typeof item === "boolean")));
}

export function readTrendPlans(storage: PlanStorage): PlanReadResult {
  try {
    const raw = storage.getItem(TREND_PLAN_STORAGE_KEY);
    if (raw === null) return { plans: [], error: "" };
    const data: unknown = JSON.parse(raw);
    if (!record(data) || data.version !== 1 || !Array.isArray(data.plans)) throw new Error("invalid format");
    // Reject the whole write path on corruption so a later save cannot silently erase records.
    if (!data.plans.every(validPlan)) throw new Error("invalid saved plan");
    const ids = new Set<string>();
    const plans = data.plans.filter((plan) => !ids.has(plan.id) && Boolean(ids.add(plan.id)));
    return { plans, error: "" };
  } catch {
    return { plans: [], error: "本地计划读取失败，原始记录已保留。请检查浏览器存储权限或恢复本地记录后重试。" };
  }
}

const MAX_SAVED_TREND_PLANS = 200;

export function writeTrendPlans(storage: PlanStorage, plans: SavedTrendPlan[]): boolean {
  if (areSafeLocalWritesPaused()) return false;
  try {
    if (!plans.every(validPlan)) return false;
    const seenIds = new Set<string>();
    const deduped = plans.filter(item => !seenIds.has(item.id) && Boolean(seenIds.add(item.id)));
    const bounded = deduped.length <= MAX_SAVED_TREND_PLANS
      ? deduped
      : [
          ...deduped.filter(item => !item.archivedAt),
          ...deduped.filter(item => Boolean(item.archivedAt))
        ].slice(0, MAX_SAVED_TREND_PLANS);
    storage.setItem(TREND_PLAN_STORAGE_KEY, JSON.stringify({ version: 1, plans: bounded }));
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
      try {
        window.dispatchEvent(new CustomEvent("a-stock-radar:trend-plans-updated"));
      } catch {
        // ignore synthetic test environments without CustomEvent dispatch support
      }
    }
    return true;
  } catch {
    return false;
  }
}

export const PLAN_COCKPIT_TRADING_DAYS = 5;

function shanghaiDate(value: string | number | Date): string {
  return formatShanghaiDate(value, "");
}

function tradingDaysAfter(from: string, to: string, cap = Infinity): number {
  const fromMs = from ? Date.parse(`${from}T00:00:00Z`) : Number.NaN;
  const endMs = to ? Date.parse(`${to}T00:00:00Z`) : Number.NaN;
  if (!Number.isFinite(fromMs) || !Number.isFinite(endMs)) return 0;
  let count = 0;
  for (let day = fromMs + 86_400_000; day <= endMs; day += 86_400_000) {
    if (isTradingDay(new Date(day).toISOString().slice(0, 10))) {
      count += 1;
      if (count > cap) return count;
    }
  }
  return count;
}

export function expireStaleTrendPlans(storage: PlanStorage, today = shanghaiDate(Date.now()), now = new Date().toISOString(), keep = PLAN_COCKPIT_TRADING_DAYS): number {
  if (!isCalendarCovered(today)) return 0;
  const read = readTrendPlans(storage);
  if (read.error) return 0;
  const stale = new Set(read.plans.filter(plan => !plan.archivedAt && tradingDaysAfter(shanghaiDate(plan.restoredAt || plan.savedAt), today, keep) > keep).map(plan => plan.id));
  if (!stale.size) return 0;
  const ok = writeTrendPlans(storage, read.plans.map(plan => stale.has(plan.id) ? { ...plan, archivedAt: now, archivedReason: "到期自动移出" } : plan));
  return ok ? stale.size : 0;
}
