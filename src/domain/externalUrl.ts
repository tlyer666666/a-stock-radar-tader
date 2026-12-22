/**
 * Validate and normalize external URLs before invoking `window.stockApi.openExternal`.
 * Mirrors electron/security-policy.cjs `normalizeExternalHttpsUrl`: only `https:` URLs
 * without embedded credentials are permitted.
 */
export function normalizeSafeExternalHttpsUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}
