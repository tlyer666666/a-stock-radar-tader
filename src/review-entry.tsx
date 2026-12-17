import React from "react";
import { createRoot, type Root } from "react-dom/client";
import AppErrorBoundary from "./components/AppErrorBoundary";
import ProfessionalReview from "./ProfessionalReview";
import { applySavedVisualPreferences } from "./domain/visualPreferences";
import { loadSafeLocalJson } from "./safeStorage";
import { DataBridgeFailure, initializeStockApi, installGlobalErrorHandlers } from "./runtimeBridge";
import { allowPreviewRuntime } from "./runtimePreview";
import "./styles/review-index.css";

let mountedRoot: Root | null = null;

export function mountProfessionalReview(container: Element): () => void {
  if (mountedRoot) {
    throw new Error("专业复盘模块已经挂载；请先卸载再重新挂载。");
  }
  installGlobalErrorHandlers?.("review");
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
  } else if ((typeof __ENABLE_PREVIEW__ === "undefined" || __ENABLE_PREVIEW__) && allowPreviewRuntime()) {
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
    const savedSettings = loadSafeLocalJson<{ theme?: string }>('a-stock-radar:settings:v1', {});
    return ['dark', 'light'].includes(String(savedSettings?.theme)) ? String(savedSettings.theme) : 'system';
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
