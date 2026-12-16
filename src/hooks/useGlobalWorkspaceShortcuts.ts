import { type Dispatch, type SetStateAction, useEffect } from "react";
import { applyUiScale, normalizeUiScale, stepUiScale, UI_SCALE_STORAGE_KEY } from "../domain/visualPreferences";
import { loadSafeLocalString, saveSafeLocalString } from "../safeStorage";
import type { WorkspaceView } from "../workspaceView";

export const QUICK_WORKSPACE_SHORTCUTS: Readonly<Record<string, WorkspaceView>> = {
  "1": "cockpit",
  "2": "dashboard",
  "3": "favorites",
  "4": "holdings",
  "5": "signals",
  "6": "ai-agent"
};

export type UseGlobalWorkspaceShortcutsOptions = {
  masterLocked: boolean;
  setView: Dispatch<SetStateAction<WorkspaceView>>;
  setPaletteOpen: Dispatch<SetStateAction<boolean>>;
  showToast: (message: string) => void;
};

export function useGlobalWorkspaceShortcuts({
  masterLocked,
  setView,
  setPaletteOpen,
  showToast
}: UseGlobalWorkspaceShortcutsOptions): void {
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    const onGlobalKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (masterLocked) return;
      const hasModalDialog = typeof document !== "undefined" && Boolean(document.querySelector("dialog[open]"));
      if (hasModalDialog && !((event.metaKey || event.ctrlKey) && ["=", "+", "-", "_", "0"].includes(event.key))) return;
      if (!event.metaKey && !event.ctrlKey && !event.altKey && event.key === "/") {
        const target = event.target as HTMLElement | null;
        const tag = target?.tagName;
        if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT" && !target?.isContentEditable) {
          const searchInput = typeof document !== "undefined" ? document.querySelector<HTMLInputElement>("#global-security-search") : null;
          if (searchInput) {
            event.preventDefault();
            searchInput.focus();
            searchInput.select?.();
          }
        }
        return;
      }
      if (!(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (!event.shiftKey && !event.altKey && /^[1-6]$/.test(key)) {
        const nextView = QUICK_WORKSPACE_SHORTCUTS[key];
        if (nextView) {
          event.preventDefault();
          setView(nextView);
          return;
        }
      }
      if (key === "k") {
        event.preventDefault();
        setPaletteOpen(current => !current);
        return;
      }
      if (key === "=" || key === "+") {
        event.preventDefault();
        const currentScale = normalizeUiScale(loadSafeLocalString(UI_SCALE_STORAGE_KEY));
        const nextScale = applyUiScale(stepUiScale(currentScale, 1));
        saveSafeLocalString(UI_SCALE_STORAGE_KEY, String(nextScale));
        showToast(`界面缩放已调整至 ${nextScale}%`);
        return;
      }
      if (key === "-" || key === "_") {
        event.preventDefault();
        const currentScale = normalizeUiScale(loadSafeLocalString(UI_SCALE_STORAGE_KEY));
        const nextScale = applyUiScale(stepUiScale(currentScale, -1));
        saveSafeLocalString(UI_SCALE_STORAGE_KEY, String(nextScale));
        showToast(`界面缩放已调整至 ${nextScale}%`);
        return;
      }
      if (key === "0") {
        event.preventDefault();
        applyUiScale(100);
        saveSafeLocalString(UI_SCALE_STORAGE_KEY, "100");
        showToast("界面缩放已恢复 100%");
      }
    };
    window.addEventListener("keydown", onGlobalKeyDown);
    return () => {
      if (typeof window.removeEventListener === "function") {
        window.removeEventListener("keydown", onGlobalKeyDown);
      }
    };
  }, [masterLocked, setPaletteOpen, setView, showToast]);
}
