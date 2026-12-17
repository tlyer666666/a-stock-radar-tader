import { inferAssetType, inferSecid } from "../../domain/securityIdentifiers";
import { COCKPIT_TOAST_EVENT, type AppToastAction } from "../../hooks/useToastQueue";
import { readTrendPlans, saveQuickObservationPlan, writeTrendPlans } from "../../trendWorkspace";

export { COCKPIT_TOAST_EVENT, type AppToastAction };

type PlanStorage = Pick<Storage, "getItem" | "setItem">;

export type CockpitAddTarget = {
  code: string;
  name: string;
  secid?: string | undefined;
  assetType?: Security["assetType"] | undefined;
  referencePrice?: number | null | undefined;
  atr?: number | null | undefined;
  asOf?: string | undefined;
  defaultNote?: string | undefined;
  initialBuyLow?: number | null | undefined;
  initialBuyHigh?: number | null | undefined;
  initialStopPrice?: number | null | undefined;
  initialTargetPrice?: number | null | undefined;
  planSourceLabel?: string | undefined;
};

export type CockpitAddResult = { ok: boolean; created: boolean; message: string };

export function emitAppToast(text: string, action?: AppToastAction): boolean {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function" || typeof CustomEvent !== "function") return false;
  try {
    window.dispatchEvent(new CustomEvent(COCKPIT_TOAST_EVENT, { detail: { text, action } }));
    return true;
  } catch {
    return false;
  }
}

export const COCKPIT_TOAST_ACTION: AppToastAction = { label: "去驾驶舱", view: "cockpit" };

const validPrice = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;
const round2 = (value: number): number => Math.round(value * 100) / 100;

export async function fetchLatestPrice(target: CockpitAddTarget): Promise<number | null> {
  if (typeof window === "undefined" || typeof window.stockApi?.getQuoteSnapshot !== "function") return null;
  try {
    const snapshot = await window.stockApi.getQuoteSnapshot({
      code: target.code,
      name: target.name,
      secid: target.secid || inferSecid(target.code),
      assetType: target.assetType || inferAssetType(target.code)
    });
    const latest = Number(snapshot?.quote?.latest ?? snapshot?.quote?.price ?? snapshot?.quote?.preClose);
    return validPrice(latest) ? latest : null;
  } catch {
    return null;
  }
}

function resolvePrefilledLevels(target: CockpitAddTarget, price: number) {
  const rawLow = validPrice(target.initialBuyLow) ? round2(target.initialBuyLow) : null;
  const rawHigh = validPrice(target.initialBuyHigh) ? round2(target.initialBuyHigh) : null;
  const rawStop = validPrice(target.initialStopPrice) ? round2(target.initialStopPrice) : null;
  const rawTarget = validPrice(target.initialTargetPrice) ? round2(target.initialTargetPrice) : null;
  const hasAtr = validPrice(target.atr) && target.atr < price * 0.4;
  const hasAnyOverride = rawLow !== null || rawHigh !== null || rawStop !== null || rawTarget !== null || hasAtr;
  if (!hasAnyOverride) return null;

  let low = rawLow !== null && rawHigh !== null ? Math.min(rawLow, rawHigh) : (rawLow ?? rawHigh);
  let high = rawLow !== null && rawHigh !== null ? Math.max(rawLow, rawHigh) : (rawHigh ?? rawLow);
  const hasExplicitEntry = low !== null && high !== null;
  if (!hasExplicitEntry) {
    low = round2(Math.max(0.01, price * 0.99));
    high = round2(Math.max(low, price * 1.02));
  }

  let stop = rawStop;
  if (stop !== null && stop >= low!) {
    if (!hasExplicitEntry && price > stop) {
      low = round2(Math.max(stop + 0.01, price * 0.99));
      high = round2(Math.max(low, price * 1.02));
    } else {
      stop = null;
    }
  }
  if (stop === null) {
    stop = hasAtr
      ? round2(Math.max(0.01, price - target.atr! * 1.5))
      : round2(Math.max(0.01, low! * 0.94));
    if (stop >= low!) stop = round2(Math.max(0.01, low! * 0.94));
  }

  const take = rawTarget !== null && rawTarget > high! ? rawTarget : null;
  return { low: low!, high: high!, stop, take };
}

export async function addToCockpit(
  storage: PlanStorage,
  target: CockpitAddTarget,
  source: string,
  fetchPrice: (target: CockpitAddTarget) => Promise<number | null> = fetchLatestPrice
): Promise<CockpitAddResult> {
  const label = `${target.name}（${target.code}）`;
  const entryFallback = validPrice(target.initialBuyLow) && validPrice(target.initialBuyHigh)
    ? round2((target.initialBuyLow + target.initialBuyHigh) / 2)
    : validPrice(target.initialBuyLow)
      ? target.initialBuyLow
      : validPrice(target.initialBuyHigh)
        ? target.initialBuyHigh
        : null;
  const price = validPrice(target.referencePrice) ? Number(target.referencePrice) : (await fetchPrice(target) ?? entryFallback);
  if (!validPrice(price)) return { ok: false, created: false, message: `${label} 暂时取不到现价，未能加入驾驶舱，请稍后再试` };
  const result = saveQuickObservationPlan(storage, {
    code: target.code,
    name: target.name,
    secid: target.secid,
    referencePrice: price,
    asOf: target.asOf,
    reason: target.defaultNote,
    source
  });
  if (!result.ok) return { ok: false, created: false, message: `加入驾驶舱失败：${result.error}` };
  if (!result.created) {
    return { ok: true, created: false, message: `${label} 已在今日驾驶舱` };
  }

  let effectiveStop = result.plan.candidate.plan?.stop ?? null;
  let effectiveTarget: number | null = null;
  const prefill = resolvePrefilledLevels(target, price);
  if (prefill) {
    const read = readTrendPlans(storage);
    if (!read.error && read.plans.length > 0) {
      const riskPct = Math.max(0.5, round2(((prefill.high - prefill.stop) / prefill.high) * 100));
      const trimmedNote = String(target.defaultNote || "").trim().slice(0, 120);
      const updated = read.plans.map(plan => {
        if (plan.id !== result.plan.id) return plan;
        const fields: Record<string, string> = { ...(plan.reviewDraft?.fields || {}) };
        if (prefill.take !== null) fields.targetPrice = prefill.take.toFixed(2);
        if (trimmedNote) fields.note = trimmedNote;
        return {
          ...plan,
          candidate: {
            ...plan.candidate,
            plan: {
              entryType: plan.candidate.plan?.entryType || "close-confirmation",
              stop: prefill.stop,
              minEntry: prefill.low,
              maxEntry: prefill.high,
              maxRiskPercent: riskPct,
              holdingDays: plan.candidate.plan?.holdingDays || "3~10 个交易日"
            }
          },
          reviewDraft: {
            fields,
            checks: plan.reviewDraft?.checks || {}
          }
        };
      });
      if (writeTrendPlans(storage, updated)) {
        effectiveStop = prefill.stop;
        effectiveTarget = prefill.take;
      }
    }
  }

  const parts = [
    `${label} 已加入今日驾驶舱`,
    effectiveStop !== null ? `止损 ${effectiveStop.toFixed(2)}` : "",
    effectiveTarget !== null ? `目标 ${effectiveTarget.toFixed(2)}` : ""
  ].filter(Boolean);
  return { ok: true, created: true, message: parts.join(" · ") };
}

export function cockpitBatchMessage(result: { created: string[]; existing: string[]; missingPrice: string[]; invalid?: string[] }): string {
  const parts = [
    result.created.length ? `新增 ${result.created.length} 只` : "",
    result.existing.length ? `${result.existing.length} 只已在驾驶舱` : "",
    result.missingPrice.length ? `${result.missingPrice.length} 只缺少现价已跳过` : "",
    result.invalid?.length ? `${result.invalid.length} 只代码无效已跳过` : ""
  ].filter(Boolean);
  return parts.length ? `批量加入驾驶舱：${parts.join("，")}` : "没有新增到驾驶舱的股票";
}
