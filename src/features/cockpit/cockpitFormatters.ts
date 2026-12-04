/** 驾驶舱同花顺风格卡片（热门板块 / 股票排行 / 资金流向）共用的数值、涨跌色调与时间格式化工具。 */

export function formatSignedPct(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "--";
  const normalized = Math.abs(value) < 0.005 ? 0 : value;
  const sign = normalized > 0 ? "+" : "";
  return `${sign}${normalized.toFixed(2)}%`;
}

export function formatRatio(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "--";
  return value.toFixed(2);
}

export function formatCompactMoney(value: number | null | undefined, signed = false): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "--";
  const abs = Math.abs(value);
  if (abs < 0.5) return "0";
  const sign = value < 0 ? "-" : signed && value > 0 ? "+" : "";
  if (abs >= 1e12) return `${sign}${(abs / 1e12).toFixed(2)}万亿`;
  if (abs >= 1e8) return `${sign}${(abs / 1e8).toFixed(abs >= 100e8 ? 1 : 2)}亿`;
  if (abs >= 1e4) return `${sign}${Math.round(abs / 1e4)}万`;
  return `${sign}${Math.round(abs)}`;
}

export function formatUnsignedMoney(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "--";
  const abs = Math.abs(value);
  if (abs >= 1e12) return `${(abs / 1e12).toFixed(2)}万亿`;
  if (abs >= 1e8) return `${(abs / 1e8).toFixed(abs >= 100e8 ? 1 : 2)}亿`;
  if (abs >= 1e4) return `${Math.round(abs / 1e4)}万`;
  return String(Math.round(abs));
}

export function formatClock(iso: string): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms + 8 * 3600_000).toISOString().slice(11, 16);
}

export function toneOf(value: number | null | undefined): "up" | "down" | "flat" {
  if (value === null || value === undefined || !Number.isFinite(value)) return "flat";
  const normalized = Math.abs(value) < 0.005 ? 0 : value;
  return normalized > 0 ? "up" : normalized < 0 ? "down" : "flat";
}
