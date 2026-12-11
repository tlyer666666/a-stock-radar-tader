import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { ClipboardPlus, X } from "lucide-react";
import { addToCockpit, emitAppToast, COCKPIT_TOAST_ACTION } from "../features/cockpit/cockpitAdd";
import { useReportHsgtOverlay } from "../features/hsgt/overlayContext";
import { inferAssetType, inferSecid } from "../domain/securityIdentifiers";
import { priceDecimalsOf, priceTickOf } from "../domain/etfTradingRule";
import {
  TREND_PLAN_STORAGE_KEY,
  readTrendPlans,
  saveQuickObservationPlan,
  writeTrendPlans,
  type SavedTrendPlan
} from "../trendWorkspace";

function readActivePlan(code: string): SavedTrendPlan | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return readTrendPlans(window.localStorage).plans.find(plan => !plan.archivedAt && plan.candidate.security.code === code) || null;
  } catch {
    return null;
  }
}

function readPlannedCodeSet(): Set<string> {
  try {
    if (typeof window === "undefined" || !window.localStorage) return new Set();
    return new Set(
      readTrendPlans(window.localStorage)
        .plans.filter(plan => !plan.archivedAt)
        .map(plan => plan.candidate.security.code)
    );
  } catch {
    return new Set();
  }
}

export function usePlannedCodes(enabled = true) {
  const [plannedCodes, setPlannedCodes] = useState<Set<string>>(() => (enabled ? readPlannedCodeSet() : new Set()));

  useEffect(() => {
    if (!enabled) return undefined;
    setPlannedCodes(readPlannedCodeSet());
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    const sync = (event?: Event) => {
      if (event && "key" in event) {
        const storageEvent = event as StorageEvent;
        if (storageEvent.key !== null && storageEvent.key !== TREND_PLAN_STORAGE_KEY) return;
      }
      setPlannedCodes(readPlannedCodeSet());
    };
    window.addEventListener("storage", sync);
    window.addEventListener("a-stock-radar:trend-plans-updated", sync);
    return () => {
      if (typeof window.removeEventListener === "function") {
        window.removeEventListener("storage", sync);
        window.removeEventListener("a-stock-radar:trend-plans-updated", sync);
      }
    };
  }, [enabled]);

  return [plannedCodes, setPlannedCodes] as const;
}

export type QuickPlanTarget = {
  code: string;
  name: string;
  secid?: string | undefined;
  assetType?: Security["assetType"] | undefined;
  referencePrice?: number | null | undefined;
  atr?: number | null | undefined;
  asOf?: string | undefined;
  defaultNote?: string | undefined;
  source?: string | undefined;
  initialBuyLow?: number | null | undefined;
  initialBuyHigh?: number | null | undefined;
  initialStopPrice?: number | null | undefined;
  initialTargetPrice?: number | null | undefined;
  entryLow?: number | null | undefined;
  entryHigh?: number | null | undefined;
  stopPrice?: number | null | undefined;
  targetPrice?: number | null | undefined;
  planSourceLabel?: string | undefined;
};

export type QuickPlanModalProps = {
  target: QuickPlanTarget | null;
  onClose: () => void;
  onSaved?: ((result: { code: string; name: string; created: boolean; message: string }) => void) | undefined;
  onError?: ((message: string) => void) | undefined;
};

const roundDigits = (value: number, digits = 2): number => {
  const factor = digits === 3 ? 1000 : 100;
  return Math.round(value * factor) / factor;
};

/** 无 ATR 时的默认止损比例，与一键加入驾驶舱（AGENTS.md：止损 -6%）保持一致。 */
const DEFAULT_STOP_RATIO = 0.94;

export function computeDefaults(refPrice: number | null | undefined, atr: number | null | undefined, code = "") {
  const ref = Number(refPrice);
  if (!Number.isFinite(ref) || ref <= 0) {
    return { buyLow: "", buyHigh: "", stopPrice: "", targetPrice: "" };
  }
  const digits = code ? priceDecimalsOf(code) : 2;
  const tick = code ? priceTickOf(code) : 0.01;
  const hasAtr = typeof atr === "number" && Number.isFinite(atr) && atr > 0 && atr < ref * 0.4;
  const stop = hasAtr
    ? roundDigits(Math.max(tick, ref - atr * 1.5), digits)
    : roundDigits(Math.max(tick, ref * DEFAULT_STOP_RATIO), digits);
  const buyLow = roundDigits(Math.max(stop + tick, ref * 0.99), digits);
  const buyHigh = roundDigits(Math.max(buyLow, ref * 1.02), digits);
  const target = hasAtr
    ? roundDigits(ref + atr * 3, digits)
    : roundDigits(ref * 1.1, digits);
  return {
    buyLow: buyLow.toFixed(digits),
    buyHigh: buyHigh.toFixed(digits),
    stopPrice: stop.toFixed(digits),
    targetPrice: target.toFixed(digits)
  };
}

const positivePrice = (value: unknown, digits = 3): number | null => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? roundDigits(n, digits) : null;
};

/** 从「14.50~15.00」「回踩 14.5-15.0 元」或单个价位文本中解析买入参考区间。 */
export function parseEntryZone(zone: string | null | undefined): { low: number | null; high: number | null } {
  const raw = String(zone || "").trim();
  if (!raw) return { low: null, high: null };
  // 去掉百分比、均线天数、金额单位等干扰数字，避免把「5日线」「-2%」误当价格。
  const cleaned = raw.replace(/[+-]?\d+(?:\.\d+)?\s*(?:%|％|日线|日均线|周线|月线|交易日|天|亿|万|倍|分)/g, " ");
  const rangeMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*(?:~|～|–|—|-|至|到)\s*(\d+(?:\.\d+)?)/);
  if (rangeMatch) {
    const a = positivePrice(rangeMatch[1]);
    const b = positivePrice(rangeMatch[2]);
    if (a !== null && b !== null) {
      const low = Math.min(a, b);
      const high = Math.max(a, b);
      if (high / low <= 1.5) return { low, high };
    }
  }
  const singleMatch = cleaned.match(/(\d+(?:\.\d+)?)/);
  if (singleMatch) {
    const p = positivePrice(singleMatch[1]);
    if (p !== null) return { low: p, high: p };
  }
  return { low: null, high: null };
}

/** 结合显式预填价位（如 AI 计划 / ATR 测算）与默认比例生成弹窗初始表单值，并保证字段间逻辑自洽。 */
export function computeInitialPlanValues(target: QuickPlanTarget): {
  buyLow: string;
  buyHigh: string;
  stopPrice: string;
  targetPrice: string;
  hasPrefill: boolean;
} {
  const digits = priceDecimalsOf(target.code);
  const tick = priceTickOf(target.code);
  const defaults = computeDefaults(target.referencePrice, target.atr, target.code);
  const rawLow = positivePrice(target.initialBuyLow ?? target.entryLow, digits);
  const rawHigh = positivePrice(target.initialBuyHigh ?? target.entryHigh, digits);
  const rawStop = positivePrice(target.initialStopPrice ?? target.stopPrice, digits);
  const rawTarget = positivePrice(target.initialTargetPrice ?? target.targetPrice, digits);

  let low: number | null = rawLow !== null && rawHigh !== null ? Math.min(rawLow, rawHigh) : (rawLow ?? rawHigh);
  let high: number | null = rawLow !== null && rawHigh !== null ? Math.max(rawLow, rawHigh) : (rawHigh ?? rawLow);
  const hasExplicitEntry = low !== null && high !== null;
  if (!hasExplicitEntry) {
    low = positivePrice(defaults.buyLow, digits);
    high = positivePrice(defaults.buyHigh, digits);
  }

  let stop: number | null = rawStop;
  const hasExplicitStop = stop !== null;
  if (stop !== null && low !== null && stop >= low) {
    if (!hasExplicitEntry) {
      // 仅提供显式止损时，若自动算出的低吸价不高于止损，则上移低吸价保持 stop < low <= high。
      const ref = positivePrice(target.referencePrice, digits);
      if (ref !== null && ref > stop) {
        low = roundDigits(Math.max(stop + tick, ref * 0.99), digits);
        high = roundDigits(Math.max(low, ref * 1.02), digits);
      } else {
        stop = null;
      }
    } else {
      stop = null;
    }
  }
  if (stop === null) {
    const defStop = positivePrice(defaults.stopPrice, digits);
    stop = defStop !== null && (low === null || defStop < low) ? defStop : (low !== null ? roundDigits(Math.max(tick, low * DEFAULT_STOP_RATIO), digits) : null);
  }

  let take: number | null = rawTarget;
  const hasExplicitTarget = take !== null && (high === null || take > high);
  if (!hasExplicitTarget) {
    const defTake = positivePrice(defaults.targetPrice, digits);
    take = defTake !== null && (high === null || defTake > high) ? defTake : null;
  }

  return {
    buyLow: low !== null ? low.toFixed(digits) : "",
    buyHigh: high !== null ? high.toFixed(digits) : "",
    stopPrice: stop !== null ? stop.toFixed(digits) : "",
    targetPrice: take !== null ? take.toFixed(digits) : "",
    hasPrefill: Boolean(hasExplicitEntry || (hasExplicitStop && stop === rawStop) || hasExplicitTarget)
  };
}

export function QuickPlanDialogContent({
  target,
  onClose,
  onSaved,
  onError
}: {
  target: QuickPlanTarget;
  onClose: () => void;
  onSaved?: QuickPlanModalProps["onSaved"];
  onError?: QuickPlanModalProps["onError"];
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const digits = priceDecimalsOf(target.code);
  const [existingPlan] = useState(() => readActivePlan(target.code));
  const initialDefaults = (() => {
    const saved = existingPlan?.candidate.plan;
    if (!saved) return computeInitialPlanValues(target);
    return {
      buyLow: (saved.minEntry ?? saved.maxEntry).toFixed(digits),
      buyHigh: saved.maxEntry.toFixed(digits),
      stopPrice: saved.stop.toFixed(digits),
      targetPrice: existingPlan?.reviewDraft?.fields.targetPrice || "",
      hasPrefill: false
    };
  })();
  const [buyLow, setBuyLow] = useState(initialDefaults.buyLow);
  const [buyHigh, setBuyHigh] = useState(initialDefaults.buyHigh);
  const [stopPrice, setStopPrice] = useState(initialDefaults.stopPrice);
  const [targetPrice, setTargetPrice] = useState(initialDefaults.targetPrice);
  const [note, setNote] = useState(existingPlan?.reviewDraft?.fields.note || target.defaultNote || "");
  const [formError, setFormError] = useState("");
  const [fetchedRef, setFetchedRef] = useState<number | null>(
    typeof target.referencePrice === "number" && Number.isFinite(target.referencePrice) && target.referencePrice > 0
      ? target.referencePrice
      : null
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return undefined;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open && typeof dialog.showModal === "function") {
      dialog.showModal();
    }
    return () => {
      if (dialog.open && typeof dialog.close === "function") {
        dialog.close();
      }
      if (previousFocus?.isConnected) {
        previousFocus.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    if (fetchedRef !== null) return undefined;
    if (typeof window === "undefined" || typeof window.stockApi?.getQuoteSnapshot !== "function") return undefined;
    let active = true;
    const sec: Security = {
      code: target.code,
      name: target.name,
      secid: target.secid || inferSecid(target.code),
      assetType: target.assetType || inferAssetType(target.code)
    };
    void window.stockApi.getQuoteSnapshot(sec).then(snap => {
      if (!active) return;
      const latest = Number(snap?.quote?.latest ?? snap?.quote?.price ?? snap?.quote?.preClose);
      if (!Number.isFinite(latest) || latest <= 0) return;
      setFetchedRef(latest);
      const next = computeDefaults(latest, target.atr, target.code);
      setBuyLow(prev => prev || next.buyLow);
      setBuyHigh(prev => prev || next.buyHigh);
      setStopPrice(prev => prev || next.stopPrice);
      setTargetPrice(prev => prev || next.targetPrice);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [fetchedRef, target.assetType, target.atr, target.code, target.name, target.secid]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (typeof window === "undefined" || !window.localStorage) {
      setFormError("当前环境不支持本地存储");
      return;
    }
    const low = Number(buyLow);
    const high = Number(buyHigh);
    const stop = Number(stopPrice);
    const take = targetPrice.trim() ? Number(targetPrice) : Number.NaN;

    if (!Number.isFinite(low) || low <= 0 || !Number.isFinite(high) || high <= 0) {
      setFormError("请填写有效的低吸与最高参考买入价");
      return;
    }
    if (low > high) {
      setFormError("买入区间下限不能高于上限");
      return;
    }
    if (!Number.isFinite(stop) || stop <= 0) {
      setFormError("请填写有效的止损价");
      return;
    }
    if (stop >= low) {
      setFormError("止损价应低于买入区间下限");
      return;
    }
    if (targetPrice.trim() && (!Number.isFinite(take) || take <= high)) {
      setFormError("目标价应高于买入区间上限");
      return;
    }

    const riskPct = Math.max(0.5, roundDigits(((high - stop) / high) * 100, 2));
    if (riskPct > 35) {
      const msg = "止损距离超过买入上限的 35%，请上移止损价或下调买入上限";
      setFormError(msg);
      onError?.(msg);
      return;
    }
    const refPrice = fetchedRef ?? roundDigits((low + high) / 2, digits);
    const stopPctRaw = refPrice > 0 ? ((refPrice - stop) / refPrice) * 100 : 5;
    const stopPercent = Number.isFinite(stopPctRaw) && stopPctRaw > 1 && stopPctRaw <= 20 ? stopPctRaw : 5;
    const trimmedNote = note.trim().slice(0, 120);
    const reasonParts = [
      `区间 ${low.toFixed(digits)}~${high.toFixed(digits)}`,
      `止损 ${stop.toFixed(digits)}`,
      ...(Number.isFinite(take) ? [`目标 ${take.toFixed(digits)}`] : []),
      ...(trimmedNote ? [trimmedNote] : [])
    ];
    const reason = reasonParts.join(" · ");

    const res = saveQuickObservationPlan(window.localStorage, {
      code: target.code,
      name: target.name,
      secid: target.secid || inferSecid(target.code),
      assetType: target.assetType || inferAssetType(target.code),
      referencePrice: refPrice,
      asOf: target.asOf,
      reason,
      stopPercent,
      source: target.source
    });

    if (!res.ok) {
      setFormError(res.error);
      onError?.(res.error);
      return;
    }

    // Patch the saved plan with the user's explicit buyLow/buyHigh/stopPrice/targetPrice/note.
    const read = readTrendPlans(window.localStorage);
    if (!read.error && read.plans.length > 0) {
      const updatedPlans: SavedTrendPlan[] = read.plans.map(plan => {
        if (plan.id !== res.plan.id) return plan;
        const mergedFields: Record<string, string> = { ...(plan.reviewDraft?.fields || {}) };
        if (Number.isFinite(take)) mergedFields.targetPrice = take.toFixed(digits);
        else delete mergedFields.targetPrice;
        if (trimmedNote) mergedFields.note = trimmedNote;
        else delete mergedFields.note;
        const existingChecks = plan.reviewDraft?.checks || {};
        const preservedEvidence = (plan.candidate.evidence || []).filter(ev => ev.label !== "驾驶舱观察计划");
        return {
          ...plan,
          candidate: {
            ...plan.candidate,
            stage: "signal",
            evidence: [
              {
                label: "驾驶舱观察计划",
                passed: true,
                value: reason.slice(0, 60),
                rule: "手动设定入场区间、止损与目标位"
              },
              ...preservedEvidence
            ],
            plan: {
              entryType: plan.candidate.plan?.entryType || "close-confirmation",
              stop: roundDigits(stop, digits),
              minEntry: roundDigits(low, digits),
              maxEntry: roundDigits(high, digits),
              maxRiskPercent: riskPct,
              holdingDays: plan.candidate.plan?.holdingDays || "3~10 个交易日",
              manualOverride: true
            }
          },
          reviewDraft: {
            fields: mergedFields,
            checks: existingChecks
          }
        };
      });
      if (!writeTrendPlans(window.localStorage, updatedPlans)) {
        const msg = "计划参数保存失败，请检查本机存储空间后重试";
        setFormError(msg);
        onError?.(msg);
        return;
      }
    }

    const message = res.created
      ? `${target.name}（${target.code}）已加入今日驾驶舱`
      : `已更新 ${target.name}（${target.code}）的驾驶舱计划`;
    emitAppToast(message, COCKPIT_TOAST_ACTION);
    onSaved?.({ code: target.code, name: target.name, created: res.created, message });
    onClose();
  };

  const riskPercentPreview = (() => {
    const high = Number(buyHigh);
    const stop = Number(stopPrice);
    if (!Number.isFinite(high) || !Number.isFinite(stop) || high <= 0 || stop <= 0 || stop >= high) return null;
    return (((high - stop) / high) * 100).toFixed(2);
  })();

  const rrPreview = (() => {
    const low = Number(buyLow);
    const stop = Number(stopPrice);
    const take = Number(targetPrice);
    if (!Number.isFinite(low) || !Number.isFinite(stop) || !Number.isFinite(take) || low <= stop || take <= low) return null;
    return ((take - low) / (low - stop)).toFixed(2);
  })();

  return (
    <dialog
      ref={dialogRef}
      className="quick-plan-dialog"
      data-overlay="open"
      aria-labelledby={titleId}
      style={{
        padding: 0,
        border: "1px solid var(--line-2)",
        borderRadius: 12,
        background: "var(--surface-1)",
        color: "var(--ink-1)",
        width: "min(460px, 92vw)",
        maxWidth: "92vw",
        boxShadow: "0 18px 48px rgba(0, 0, 0, 0.35)"
      }}
      onMouseDown={event => {
        if (event.target !== event.currentTarget) return;
        const box = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < box.left ||
          event.clientX > box.right ||
          event.clientY < box.top ||
          event.clientY > box.bottom
        ) {
          onClose();
        }
      }}
      onCancel={event => {
        event.preventDefault();
        onClose();
      }}
      onClick={event => event.stopPropagation()}
    >
      <form onSubmit={handleSubmit} style={{ padding: "18px 20px", display: "flex", flexDirection: "column", gap: 12 }}>
        <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <ClipboardPlus size={18} />
            <div>
              <h3 id={titleId} style={{ margin: 0, fontSize: 16 }}>
                {existingPlan ? "调整驾驶舱计划" : "加入今日驾驶舱"} · {target.name} <small style={{ opacity: 0.72 }}>{target.code}</small>
              </h3>
              <small style={{ opacity: 0.7 }}>
                {existingPlan
                  ? `已在今日驾驶舱 · 加入于 ${existingPlan.savedAt.slice(0, 10)}，改完点保存`
                  : initialDefaults.hasPrefill
                  ? `${fetchedRef !== null ? `参考价 ${fetchedRef.toFixed(digits)} 元 · ` : ""}已按 ${target.planSourceLabel || "AI 计划"} 预填价位`
                  : fetchedRef !== null
                  ? `参考价 ${fetchedRef.toFixed(digits)} 元${target.atr && target.atr > 0 ? ` · ATR 预填止损` : " · 默认 -6% 止损"}`
                  : "请填写参考买入区间与止损位"}
              </small>
            </div>
          </div>
          <button type="button" className="secondary-btn" aria-label="关闭驾驶舱计划弹窗" onClick={onClose}>
            <X size={16} />
          </button>
        </header>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
            <span>低吸参考价 (buyLow)</span>
            <input
              type="text"
              inputMode="decimal"
              aria-label="买入区间下限"
              value={buyLow}
              onChange={event => { setBuyLow(event.target.value); setFormError(""); }}
              placeholder="如 14.50"
              autoFocus
            />
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
            <span>最高入场价 (buyHigh)</span>
            <input
              type="text"
              inputMode="decimal"
              aria-label="买入区间上限"
              value={buyHigh}
              onChange={event => { setBuyHigh(event.target.value); setFormError(""); }}
              placeholder="如 15.00"
            />
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
            <span>防守止损价 (stopPrice)</span>
            <input
              type="text"
              inputMode="decimal"
              aria-label="止损价"
              value={stopPrice}
              onChange={event => { setStopPrice(event.target.value); setFormError(""); }}
              placeholder="如 13.80"
            />
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
            <span>预期目标价 (targetPrice)</span>
            <input
              type="text"
              inputMode="decimal"
              aria-label="目标价"
              value={targetPrice}
              onChange={event => { setTargetPrice(event.target.value); setFormError(""); }}
              placeholder="如 16.50（可选）"
            />
          </label>
        </div>

        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
          <span>观察备注 (note)</span>
          <input
            type="text"
            aria-label="观察计划备注"
            value={note}
            onChange={event => setNote(event.target.value)}
            maxLength={120}
            placeholder="开盘承接条件、板块联动或减仓纪律（可选）"
          />
        </label>

        {(riskPercentPreview || rrPreview) && (
          <div style={{ fontSize: 12, opacity: 0.8, display: "flex", gap: 14 }}>
            {riskPercentPreview && <span>上限止损风险：<b>{riskPercentPreview}%</b></span>}
            {rrPreview && <span>估算盈亏比：<b>{rrPreview}:1</b></span>}
          </div>
        )}

        {formError && <p role="alert" style={{ margin: 0, fontSize: 13, color: "var(--danger, #ef4444)" }}>{formError}</p>}

        <footer style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
          <button type="button" className="secondary-btn" onClick={onClose}>取消</button>
          <button type="submit" className="primary-btn">
            <ClipboardPlus size={15} />{existingPlan ? "保存调整" : "加入驾驶舱"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

function OneClickCockpitAdd({ target, onClose, onSaved, onError, onNeedDialog }: {
  target: QuickPlanTarget;
  onClose: () => void;
  onSaved?: QuickPlanModalProps["onSaved"];
  onError?: QuickPlanModalProps["onError"];
  onNeedDialog: () => void;
}) {
  const callbacksRef = useRef({ onClose, onSaved, onError, onNeedDialog });
  callbacksRef.current = { onClose, onSaved, onError, onNeedDialog };
  useEffect(() => {
    if (typeof window === "undefined" || !window.localStorage) {
      callbacksRef.current.onError?.("当前环境不支持本地存储");
      callbacksRef.current.onClose();
      return undefined;
    }
    let cancelled = false;
    void addToCockpit(window.localStorage, target, target.source || "手动加入")
      .then(result => {
        if (cancelled) return;
        if (result.ok) {
          emitAppToast(result.message, COCKPIT_TOAST_ACTION);
          callbacksRef.current.onSaved?.({ code: target.code, name: target.name, created: result.created, message: result.message });
          callbacksRef.current.onClose();
          return;
        }
        callbacksRef.current.onError?.(result.message);
        callbacksRef.current.onNeedDialog();
      })
      .catch(() => {
        if (cancelled) return null;
        callbacksRef.current.onError?.("加入驾驶舱失败，请手动确认参数");
        callbacksRef.current.onNeedDialog();
        return null;
      });
    return () => { cancelled = true; };
  }, [target]);
  return null;
}

function QuickPlanFlow({ target, onClose, onSaved, onError }: QuickPlanModalProps & { target: QuickPlanTarget }) {
  useReportHsgtOverlay(Boolean(target));
  const [dialog, setDialog] = useState(() => readActivePlan(target.code) !== null);
  const openDialog = useRef(() => setDialog(true)).current;
  if (!dialog) return <OneClickCockpitAdd target={target} onClose={onClose} onSaved={onSaved} onError={onError} onNeedDialog={openDialog} />;
  return createPortal(<QuickPlanDialogContent target={target} onClose={onClose} onSaved={onSaved} onError={onError} />, document.body);
}

export default function QuickPlanModal({ target, onClose, onSaved, onError }: QuickPlanModalProps) {
  if (!target || typeof document === "undefined") return null;
  return <QuickPlanFlow key={`${target.code}:${target.referencePrice ?? ""}`} target={target} onClose={onClose} onSaved={onSaved} onError={onError} />;
}
