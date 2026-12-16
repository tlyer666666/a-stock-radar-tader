import { createNumberFormatters, toneClassOf } from "../../domain/formatters";
import { formatShanghaiDateTime, formatShanghaiTime, type DateTimeInput } from "../../dateUtils";
import { nullableNumber } from "../../numericValue";
import type { ReviewRecordObject } from "./reviewTypes";

export function clamp(value: number, min = 0, max = 100): number {
  return Math.max(min, Math.min(max, Number(value) || 0));
}

// 统一走 domain/formatters 工厂：默认 1 位小数；金额 亿 1 位 / 万 1 位、无空格。
export const { number, fmt, pct, unit, money } = createNumberFormatters(nullableNumber, {
  fmtDigits: 1,
  pctDigits: 1,
  money: {
    billionDigits: 1,
    tenThousandDigits: 1,
    unitSeparator: "",
    small: (value) => value.toFixed(0)
  }
});

export function changeTone(value: unknown): string {
  return toneClassOf(value, "up-down");
}

export function verdictTone(value: unknown): string {
  const text = String(value ?? "");
  if (/强势|偏强|主升|进攻|in-band|target-hit/i.test(text)) return "up";
  if (/风险|退潮|偏弱|防守|否决|blocked|stop-hit/i.test(text)) return "down";
  if (/观察|震荡|分歧|above-band|warn/i.test(text)) return "warn";
  return "flat";
}

export function factorStateLabel(factor: { available?: boolean; status?: string } | null | undefined): string {
  if (!factor || !factor.available) return "不计入";
  if (factor.status === "strong") return "强";
  if (factor.status === "risk") return "风险";
  return "中性";
}

export function executionStatusLabel(value: unknown): string {
  const status = String(value || "WAIT").toUpperCase();
  if (status === "PASS" || status === "APPROVED") return "允许执行";
  if (status === "BLOCK" || status === "BLOCKED" || status === "REJECTED") {
    return "不可执行（风险否决）";
  }
  return "等待条件确认";
}

export function tradeSignalLabel(value: unknown): string {
  const signal = String(value || "WAIT").toUpperCase();
  if (signal === "BUY_AGGRESSIVE") return "强势买入条件满足";
  if (signal === "BUY") return "买入条件满足";
  if (signal === "SELL") return "退出或回避";
  if (signal === "HOLD") return "继续观察";
  if (signal === "BLOCK") return "不可执行（风险否决）";
  return "等待条件确认";
}

export function timeText(value: DateTimeInput, fallback = "--"): string {
  return formatShanghaiTime(value, fallback);
}

export function dateTimeText(value: DateTimeInput, fallback = "--"): string {
  return formatShanghaiDateTime(value, fallback);
}

export function isPreviewReviewSnapshot(snapshot: ReviewRecordObject | null | undefined): boolean {
  if (!snapshot) return false;
  if (snapshot.dataNature === "preview") return true;
  if (snapshot.dataNature === "market") return false;
  const decision = snapshot.decision && typeof snapshot.decision === "object" ? (snapshot.decision as ReviewRecordObject) : undefined;
  const factorEngine = snapshot.factorEngine && typeof snapshot.factorEngine === "object" ? (snapshot.factorEngine as ReviewRecordObject) : undefined;
  return /preview|浏览器预览|合成 \/ 预览/i.test([
    snapshot.actualProvider,
    snapshot.sourceClass,
    snapshot.session,
    decision?.sourceNature,
    factorEngine?.providerLabel,
    ...(Array.isArray(snapshot.sources) ? snapshot.sources : [])
  ].filter(Boolean).join(" "));
}

export function previewSaveBlockedMessage(preview = true): string {
  return preview
    ? "仅保存模拟快照，与正式复盘档案隔离。"
    : "保留当时看到的数据与判断，防止事后用结果改写记忆。";
}
