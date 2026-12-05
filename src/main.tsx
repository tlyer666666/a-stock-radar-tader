import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { HsgtOverlayProvider } from "./features/hsgt/overlayContext";
import AppErrorBoundary from "./components/AppErrorBoundary";
import "./styles/index.css";
import { DataBridgeFailure, initializeStockApi, redactRendererErrorText } from "./runtimeBridge";
import { allowPreviewRuntime } from "./runtimePreview";

let globalErrorHandlersInstalled = false;
function reportGlobalRendererError(source: string, message: unknown, stack?: unknown) {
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
function installGlobalErrorHandlers() {
  if (globalErrorHandlersInstalled || typeof window === "undefined" || typeof window.addEventListener !== "function") return;
  globalErrorHandlersInstalled = true;
  window.addEventListener("error", (event) => {
    const err = event.error as Error | undefined;
    reportGlobalRendererError("window:error", err?.message || event.message, err?.stack);
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason as Error | unknown;
    const message = reason instanceof Error ? reason.message : String(reason || "Unhandled rejection");
    const stack = reason instanceof Error ? reason.stack : undefined;
    reportGlobalRendererError("window:unhandledrejection", message, stack);
  });
}
installGlobalErrorHandlers();

// A production bridge failure must remain visible; only development and
// the explicit ?preview=1 entry may install the browser preview bridge.
const root = ReactDOM.createRoot(document.getElementById("root")!);
const renderRoot = (apiAvailable: boolean) => {
  root.render(
    <React.StrictMode>
      {apiAvailable ? (
        <AppErrorBoundary>
          <HsgtOverlayProvider>
            <App />
          </HsgtOverlayProvider>
        </AppErrorBoundary>
      ) : <DataBridgeFailure />}
    </React.StrictMode>
  );
};

if (window.stockApi) {
  renderRoot(true);
} else if ((typeof __ENABLE_PREVIEW__ === "undefined" || __ENABLE_PREVIEW__) && allowPreviewRuntime()) {
  void import("./previewApi")
    .then(({ createPreviewApi }) => renderRoot(initializeStockApi(true, createPreviewApi)))
    .catch(() => renderRoot(initializeStockApi(false)));
} else {
  renderRoot(initializeStockApi(false));
}
