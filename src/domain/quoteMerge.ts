/**
 * Shallow quote snapshot field merger shared across live market workspace feeds,
 * multi-stock comparison polling, and index-board streaming.
 *
 * Keeps existing fields when an incremental tick omits them or sends null/undefined;
 * every other value (including "" and NaN) is written exactly like the original inline
 * merges did. Callers apply their own field-specific filters first (name, industry,
 * empty index-tick strings). Skips allocating when every field is `Object.is`-identical.
 */
export function mergeIncomingQuoteFields<T extends Record<string, unknown>>(
  prev: T,
  incoming: Record<string, unknown>
): { merged: T; changed: boolean } {
  let next: Record<string, unknown> | null = null;
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined || value === null) continue;
    if (!Object.is(prev[key], value)) {
      if (!next) next = { ...prev };
      next[key] = value;
    }
  }
  return next ? { merged: next as T, changed: true } : { merged: prev, changed: false };
}
