const previewApis = new WeakSet<object>();
const installedErrorHandlerPrefixes = new Set<string>();

export function redactRendererErrorText(raw: unknown, maxLen = 1000): string {
  const text = String(raw || "")
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[REDACTED]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "sk-[REDACTED]")
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, "AIza[REDACTED]")
    .replace(/\b(fuyao_key\s*=\s*)[^\s&"']+/gi, "$1[REDACTED]")
    .replace(/([?&](?:token|key|apikey|api_key|fuyao_key|secret|password|refresh_token)=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/(["']?(?:api[-_]?key|x-[a-z0-9-]+-key|authorization|token|secret|password)["']?\s*:\s*["'])(?:\\.|[^"'])*(["'])/gi, "$1[REDACTED]$2");
  return text.slice(0, maxLen);
}

function reportGlobalRendererError(source: string, message: unknown, stack?: unknown): void {
  try {
    const reporter = window.stockApi?.reportRendererError;
    if (typeof reporter !== "function") return;
    const stackText = stack ? redactRendererErrorText(stack, 2000) : "";
    const maybePromise = reporter({
      source,
      message: redactRendererErrorText(message || "Unknown renderer error", 500),
      ...(stackText ? { stack: stackText } : {})
    });
    if (maybePromise && typeof maybePromise.catch === "function") {
      void maybePromise.catch(() => undefined);
    }
  } catch {
    // Never throw from global error reporting.
  }
}

export function installGlobalErrorHandlers(prefix = ""): void {
  if (installedErrorHandlerPrefixes.has(prefix) || typeof window === "undefined" || typeof window.addEventListener !== "function") return;
  installedErrorHandlerPrefixes.add(prefix);
  const tag = prefix ? `${prefix}:` : "";
  window.addEventListener("error", (event) => {
    const err = event.error as Error | undefined;
    reportGlobalRendererError(`${tag}window:error`, err?.message || event.message, err?.stack);
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason as Error | unknown;
    const message = reason instanceof Error ? reason.message : String(reason || "Unhandled rejection");
    const stack = reason instanceof Error ? reason.stack : undefined;
    reportGlobalRendererError(`${tag}window:unhandledrejection`, message, stack);
  });
}

export function isPreviewStockApi(): boolean {
  return typeof window !== "undefined" && !!window.stockApi && previewApis.has(window.stockApi);
}

/** Install a preview bridge only after the entry point explicitly allows it. */
export function initializeStockApi(
  allowPreview: boolean,
  factory?: () => Window["stockApi"]
): boolean {
  if (window.stockApi) return true;
  if (allowPreview && factory) {
    window.stockApi = factory();
    previewApis.add(window.stockApi);
    console.warn("[A股雷达] preload 桥不可用，已启用预览数据（仅开发/显式预览模式）。");
    return true;
  }
  console.error("[A股雷达] 数据桥（preload）加载失败，应用无法连接本地服务。");
  return false;
}

export function DataBridgeFailure() {
  return (
    <div role="alert" style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "var(--page)", color: "var(--ink-1)", font: "14px/1.7 var(--font-sans)", padding: 32 }}>
      <div style={{ maxWidth: 520 }}>
        <h1 style={{ fontSize: 17, margin: "0 0 12px" }}>应用无法启动：数据桥加载失败</h1>
        <p style={{ margin: "0 0 10px", color: "var(--ink-2)" }}>应用无法连接本地服务，因此没有加载任何行情数据。</p>
        <p style={{ margin: "0 0 10px", color: "var(--ink-2)" }}>请重新启动应用；若反复出现，请检查安装包是否完整（asar 与 dll 是否被安全软件拦截）。</p>
        <button type="button" onClick={() => window.location.reload()} style={{ marginTop: 8, padding: "8px 16px", borderRadius: 6, border: "1px solid var(--line-2)", background: "var(--surface-2)", color: "var(--ink-1)", cursor: "pointer" }}>重新加载</button>
      </div>
    </div>
  );
}
