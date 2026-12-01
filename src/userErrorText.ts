const GENERIC = "操作失败，请稍后再试";

const TECHNICAL_ERROR_RULES: ReadonlyArray< readonly [RegExp, string] > = [
  [/^(?:AbortError|The operation was aborted\.?|This operation was aborted\.?|Request aborted)$/i, "请求已取消"],
  [/\b(?:ETIMEDOUT|ESOCKETTIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT)\b|\btimed?\s*out\b/i, "请求响应超时，请检查网络或稍后重试"],
  [/\b(?:ENOTFOUND|EAI_AGAIN)\b|getaddrinfo\s+(?:ENOTFOUND|EAI_AGAIN)/i, "网络域名解析失败，请检查网络连接或代理设置"],
  [/\b(?:ECONNREFUSED|ECONNRESET|EPIPE|EHOSTUNREACH|ENETUNREACH|UND_ERR_SOCKET)\b|socket hang up|fetch failed|Failed to fetch|NetworkError when attempting to fetch|net::ERR_[A-Z0-9_]+/i, "网络连接异常，请检查网络后重试"],
  [/\b(?:CERT_HAS_EXPIRED|UNABLE_TO_VERIFY_LEAF_SIGNATURE|DEPTH_ZERO_SELF_SIGNED_CERT|ERR_TLS_[A-Z0-9_]+)\b|certificate has expired|self[- ]signed certificate/i, "安全连接证书校验失败，请检查系统时间或网络代理"],
  [/Unexpected token\s*['"]?<|not valid JSON|<!DOCTYPE|<html/i, "数据源返回格式异常（可能触发频率或验证限制），请稍后重试"],
  [/\bHTTP\s*429\b|\brate\s*limit(?:ed)?\b|\btoo many requests\b/i, "请求过于频繁（429），请稍后重试或在设置中调大刷新间隔"],
  [/\bHTTP\s*(?:502|503|504)\b|\bbad gateway\b|\bservice unavailable\b|\bgateway timeout\b/i, "上游服务暂时繁忙或不可用，请稍后重试"],
  [/\b(?:ENOSPC|SQLITE_FULL)\b|no space left on device|database or disk is full/i, "本机磁盘空间不足，请清理空间后重试"],
  [/\b(?:SQLITE_BUSY|SQLITE_LOCKED)\b|database is locked/i, "本地数据文件正忙，请稍后重试"],
  [/\b(?:EACCES|EPERM|EROFS)\b|permission denied|read-only file system/i, "本地文件读写权限受限，请检查数据目录权限"]
];

function humanizeTechnicalError(cleaned: string): string {
  if (!cleaned || /[\u4e00-\u9fff]/.test(cleaned)) return cleaned;
  for (const [pattern, message] of TECHNICAL_ERROR_RULES) {
    if (pattern.test(cleaned)) return message;
  }
  return cleaned;
}

function cleanErrorMessage(raw: string): string {
  const stripped = raw
    .replace(/^(?:Error invoking remote method '[^']+':\s*)+/i, "")
    .replace(/^(?:[A-Za-z]*Error:\s*)+/, "")
    .replace(/^(?:\[[A-Z][A-Z0-9_]*\]\s*)+/, "")
    .trim();
  return humanizeTechnicalError(stripped);
}

export function userErrorText(reason: unknown, fallback?: string): string {
  if (typeof reason === "string") {
    const text = cleanErrorMessage(reason);
    return text || fallback || GENERIC;
  }
  if (reason instanceof Error) {
    const text = cleanErrorMessage(reason.message);
    return text || fallback || GENERIC;
  }
  if (typeof reason === "object" && reason !== null && "message" in reason && typeof (reason as { message?: unknown }).message === "string") {
    const text = cleanErrorMessage((reason as { message: string }).message);
    return text || fallback || GENERIC;
  }
  return fallback || GENERIC;
}
