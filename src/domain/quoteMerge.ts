/**
 * Shallow quote snapshot field merger shared across live market workspace feeds,
 * multi-stock comparison polling, and index-board streaming.
 *
 * Preserves existing truthy numeric/string fields when an incremental tick omits
 * or sends null/undefined for non-cleared attributes, and skips allocating a new
 * object reference when every field is `Object.is`-identical.
 */
export function mergeIncomingQuoteFields<T extends Record<string, unknown>>(
  prev: T,
  incoming: Record<string, unknown>
): { merged: T; changed: boolean } {
  let next: Record<string, unknown> | null = null;
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined || value === null) continue;
    if (typeof value === "number" && !Number.isFinite(value)) continue;
    if (typeof value === "string" && value.length === 0 && typeof prev[key] === "string" && (prev[key] as string).length > 0) {
      continue;
    }
    if (!Object.is(prev[key], value)) {
      if (!next) next = { ...prev };
      next[key] = value;
    }
  }
  return next ? { merged: next as T, changed: true } : { merged: prev, changed: false };
}
