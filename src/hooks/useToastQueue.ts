import { createElement, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { CircleAlert, ShieldCheck, X } from "lucide-react";
import type { WorkspaceView } from "../workspaceView";

export const COCKPIT_TOAST_EVENT = "a-stock-radar:toast";
export type AppToastAction = { label: string; view: string };

export type ToastTone = "info" | "warn" | "error";

export type ToastEntry = {
  id: number;
  text: string;
  tone: ToastTone;
  durationMs: number;
  expiresAt: number;
  action?: AppToastAction | undefined;
};

export function classifyToastTone(text: string): ToastTone {
  return /失败|错误|异常|无效|不能|拒绝|受限|不可用|超限/.test(text)
    ? "error"
    : /注意|提示|警告|暂停|脱敏|已关闭/.test(text)
      ? "warn"
      : "info";
}

export function useToastQueue() {
  const [toasts, setToasts] = useState<ToastEntry[]>([]);
  const toastHoverAtRef = useRef<number | null>(null);
  const toastTimersRef = useRef<Map<number, number>>(new Map());
  const toastSeqRef = useRef(0);

  const dismissToast = useCallback((id: number) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined && typeof window !== "undefined") window.clearTimeout(timer);
    toastTimersRef.current.delete(id);
    setToasts(current => current.filter(item => item.id !== id));
  }, []);

  const showToast = useCallback((message: string, action?: AppToastAction) => {
    const text = String(message || "").trim();
    if (!text) return;
    const tone = classifyToastTone(text);
    const id = ++toastSeqRef.current;
    const now = Date.now();
    setToasts(current => {
      const linked = action || current.find(item => item.text === text)?.action;
      const durationMs = tone === "error" ? 5600 : tone === "warn" ? 3800 : linked ? 4600 : 2600;
      return [
        ...current.filter(item => item.text !== text).slice(-2),
        { id, text, tone, durationMs, expiresAt: now + durationMs, ...(linked ? { action: linked } : {}) }
      ];
    });
  }, []);

  const pauseToastTimers = useCallback(() => {
    if (toastHoverAtRef.current === null) toastHoverAtRef.current = Date.now();
    if (typeof window !== "undefined") {
      toastTimersRef.current.forEach(t => window.clearTimeout(t));
    }
    toastTimersRef.current.clear();
  }, []);

  const resumeToastTimers = useCallback(() => {
    const pausedAt = toastHoverAtRef.current;
    toastHoverAtRef.current = null;
    const now = Date.now();
    setToasts(current =>
      current.map(item => ({
        ...item,
        expiresAt: now + Math.max(900, pausedAt !== null ? Math.min(item.durationMs, item.expiresAt - pausedAt) : 1200)
      }))
    );
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    const onToast = (event: Event) => {
      const detail = (event as CustomEvent<{ text?: unknown; action?: AppToastAction }>).detail;
      if (typeof detail?.text === "string") showToast(detail.text, detail.action);
    };
    window.addEventListener(COCKPIT_TOAST_EVENT, onToast);
    return () => window.removeEventListener(COCKPIT_TOAST_EVENT, onToast);
  }, [showToast]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    if (!toasts.length) {
      toastHoverAtRef.current = null;
      toastTimersRef.current.forEach(t => window.clearTimeout(t));
      toastTimersRef.current.clear();
      return undefined;
    }
    const activeIds = new Set(toasts.map(item => item.id));
    for (const [id, timer] of toastTimersRef.current.entries()) {
      if (!activeIds.has(id)) {
        window.clearTimeout(timer);
        toastTimersRef.current.delete(id);
      }
    }
    if (toastHoverAtRef.current !== null) return undefined;
    const now = Date.now();
    for (const item of toasts) {
      if (toastTimersRef.current.has(item.id)) continue;
      const delay = Math.max(400, item.expiresAt - now);
      const timer = window.setTimeout(() => {
        toastTimersRef.current.delete(item.id);
        setToasts(current => current.filter(entry => entry.id !== item.id));
      }, delay);
      toastTimersRef.current.set(item.id, timer);
    }
    return undefined;
  }, [toasts]);

  useEffect(() => () => {
    if (typeof window !== "undefined") {
      toastTimersRef.current.forEach(t => window.clearTimeout(t));
      toastTimersRef.current.clear();
    }
  }, []);

  return {
    toasts,
    showToast,
    dismissToast,
    pauseToastTimers,
    resumeToastTimers
  };
}

export type RenderAppToastStackOptions = {
  toasts: ToastEntry[];
  dismissToast: (id: number) => void;
  pauseToastTimers: () => void;
  resumeToastTimers: () => void;
  onNavigate: (view: WorkspaceView) => void;
};

export function renderAppToastStack({
  toasts,
  dismissToast,
  pauseToastTimers,
  resumeToastTimers,
  onNavigate
}: RenderAppToastStackOptions): ReactNode {
  if (toasts.length === 0) return null;
  return createElement(
    "div",
    {
      className: "toast-stack",
      onMouseEnter: pauseToastTimers,
      onMouseLeave: resumeToastTimers
    },
    toasts.map(item =>
      createElement(
        "div",
        {
          key: item.id,
          className: `toast is-${item.tone}`,
          role: item.tone === "error" || item.tone === "warn" ? "alert" : "status",
          "aria-live": item.tone === "error" ? "assertive" : "polite"
        },
        createElement(item.tone === "error" || item.tone === "warn" ? CircleAlert : ShieldCheck, { size: 17 }),
        createElement("span", null, item.text),
        item.action
          ? createElement(
              "button",
              {
                type: "button",
                className: "toast-action-btn",
                onClick: () => {
                  dismissToast(item.id);
                  onNavigate(item.action!.view as WorkspaceView);
                }
              },
              item.action.label
            )
          : null,
        createElement(
          "button",
          {
            type: "button",
            className: "toast-close-btn",
            "aria-label": "关闭提示",
            onClick: () => dismissToast(item.id)
          },
          createElement(X, { size: 14 })
        )
      )
    )
  );
}
