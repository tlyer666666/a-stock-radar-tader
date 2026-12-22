/** Strict finite number type guard (`typeof value === "number" && Number.isFinite(value)`). */
export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Read a data-source numeric value without turning absent or structured data into zero. */
export function nullableNumber(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Strict non-array plain object record type guard shared across domain models and storage parsers. */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Coerce an unknown value into a safe plain record (empty object when invalid). */
export function asPlainRecord(value: unknown): Record<string, unknown> {
  return isPlainRecord(value) ? value : {};
}

/** Round a finite number to 2 decimal places. */
export const round2 = (value: number): number => Math.round(value * 100) / 100;
