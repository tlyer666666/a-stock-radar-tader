import React from "react";
import { createRoot, type Root } from "react-dom/client";
import AppErrorBoundary from "./components/AppErrorBoundary";
import ProfessionalReview from "./ProfessionalReview";
import { applySavedVisualPreferences } from "./domain/visualPreferences";
import { DataBridgeFailure, initializeStockApi } from "./runtimeBridge";
import { allowPreviewRuntime } from "./runtimePreview";
import "./styles/review-index.css";

let mountedRoot: Root | null = null;
let globalErrorHandlersInstalled = false;

function redactErrorText(raw: unknown, maxLen = 1000): string {
  const text = String(raw || "")
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[REDACTED]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "sk-[REDACTED]")
    .replace(/([?&](?:token|key|apikey|api_key|secret|password|refresh_token)=)[^&\s]+/gi, "$1[REDACTED]");
  return text.slice(0, maxLen);
}

function reportGlobalRendererError(source: string, message: unknown, stack?: unknown) {
  try {
    const reporter = window.stockApi?.reportRendererError;
    if (typeof reporter !== "function") return;
    const stackText = stack ? redactErrorText(stack, 2000) : "";
    const maybePromise = reporter({
      source,
      message: redactErrorText(message || "Unknown renderer error", 500),
      ...(stackText ? { stack: stackText } : {})
    });
    if (maybePromise && typeof maybePromise.catch === "function") {
      void maybePromise.catch(() => undefined);
    }
  } catch {
    // Never throw from global error reporting.
  }
}

function installGlobalErrorHandlers() {
  if (globalErrorHandlersInstalled || typeof window === "undefined" || typeof window.addEventListener !== "function") return;
  globalErrorHandlersInstalled = true;
  window.addEventListener("error", (event) => {
    const err = event.error as Error | undefined;
    reportGlobalRendererError("review:window:error", err?.message || event.message, err?.stack);
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason as Error | unknown;
    const message = reason instanceof Error ? reason.message : String(reason || "Unhandled rejection");
    const stack = reason instanceof Error ? reason.stack : undefined;
    reportGlobalRendererError("review:window:unhandledrejection", message, stack);
  });
}

export function mountProfessionalReview(container: Element): () => void {
  if (mountedRoot) {
    throw new Error("专业复盘模块已经挂载；请先卸载再重新挂载。");
  }
  installGlobalErrorHandlers();
  const root = createRoot(container);
  mountedRoot = root;
  let disposed = false;
  const renderReview = (apiAvailable: boolean) => {
    if (disposed) return;
    root.render(
      <React.StrictMode>
        {apiAvailable ? (
          <AppErrorBoundary>
            <ProfessionalReview />
          </AppErrorBoundary>
        ) : <DataBridgeFailure />}
      </React.StrictMode>
    );
  };
  if (window.stockApi) {
    renderReview(true);
  } else if (allowPreviewRuntime()) {
    void import("./previewApi")
      .then(({ createPreviewApi }) => renderReview(initializeStockApi(true, createPreviewApi)))
      .catch(() => renderReview(initializeStockApi(false)));
  } else {
    renderReview(initializeStockApi(false));
  }
  return () => {
    if (disposed) return;
    disposed = true;
    root.unmount();
    if (mountedRoot === root) mountedRoot = null;
  };
}

const standaloneHost = document.getElementById("root");
if (standaloneHost) mountProfessionalReview(standaloneHost);

if (document.body?.hasAttribute('data-standalone-review') && window.stockApi) {
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  let mode = (() => {
    try {
      const savedSettings = JSON.parse(window.localStorage.getItem('a-stock-radar:settings:v1') || '{}') as { theme?: string };
      return ['dark', 'light'].includes(String(savedSettings?.theme)) ? String(savedSettings.theme) : 'system';
    } catch {
      return 'system';
    }
  })();
  const apply = () => {
    const theme = mode === 'system' ? media.matches ? 'dark' : 'light' : mode;
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
  };
  const applyMode = (next: string) => {
    mode = ['dark', 'light'].includes(next) ? next : 'system';
    apply();
  };
  const sync = () => {
    applySavedVisualPreferences();
    void window.stockApi.getReviewTheme?.().then(result => applyMode(result.theme)).catch(apply);
  };
  applySavedVisualPreferences();
  apply(); sync();
  media.addEventListener('change', apply);
  // 主窗口切换主题时由主进程推送；焦点同步保留为主进程未推送时的兜底。
  const unsubscribeTheme = window.stockApi.onThemeChange?.(applyMode);
  window.addEventListener('focus', sync);
  window.addEventListener('storage', applySavedVisualPreferences);
  window.addEventListener('pagehide', () => {
    media.removeEventListener('change', apply);
    window.removeEventListener('focus', sync);
    window.removeEventListener('storage', applySavedVisualPreferences);
    unsubscribeTheme?.();
  }, { once: true });
}
