import { type RefObject, useEffect } from "react";
import type { StrategyBacktestRequest } from "../domain/strategySelectionReport";
import { WORKSPACE_VIEWS, type WorkspaceView } from "../workspaceView";

export const PENDING_BACKTEST_INTENT_KEY = "a-stock-radar:pending-backtest-intent";
export const WORKSPACE_NAVIGATE_EVENT = "a-stock-radar:navigate-workspace";

export type WorkspaceNavigateEventDetail = {
  view?: string | undefined;
  backtestMode?: "single" | "portfolio" | "leaderboard" | undefined;
  strategyIds?: string[] | undefined;
  strategyName?: string | undefined;
  securities?: Security[] | undefined;
  universeSource?: "strategy_current_matches" | "manual" | undefined;
};

export type WorkspaceNavigationEventTargets = {
  navigateTo: (next: WorkspaceView) => void;
  openBacktest: (security?: Security | string | null, strategyRequest?: StrategyBacktestRequest | null) => void;
  openLeaderboard: () => void;
  setBacktestCenterMode: (mode: "single" | "portfolio" | "leaderboard") => void;
  holdings: readonly Security[];
  favoriteItems: readonly Security[];
};

export function useWorkspaceNavigationEvents(
  navigationRef: RefObject<WorkspaceNavigationEventTargets>
): void {
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    const onWorkspaceNavigate = (event: Event) => {
      const detail = (event as CustomEvent<WorkspaceNavigateEventDetail>).detail;
      if (!detail || typeof detail !== "object") return;
      const targets = navigationRef.current;
      if (!targets) return;
      const isBacktestNav = detail.view === "backtest" || (!detail.view && Boolean(detail.backtestMode));
      const ids = Array.isArray(detail.strategyIds) ? detail.strategyIds.map(String).filter(Boolean) : [];
      let mergedSecurities: Security[] | undefined =
        Array.isArray(detail.securities) && detail.securities.length ? detail.securities : undefined;
      let mergedUniverseSource = detail.universeSource;
      if (isBacktestNav && (detail.backtestMode || ids.length > 0)) {
        try {
          const existingRaw = window.sessionStorage?.getItem(PENDING_BACKTEST_INTENT_KEY);
          const existing = existingRaw ? (JSON.parse(existingRaw) as Record<string, unknown>) : null;
          if (!mergedSecurities && Array.isArray(existing?.securities) && existing.securities.length) {
            mergedSecurities = existing.securities as Security[];
          }
          if (
            !mergedUniverseSource &&
            (existing?.universeSource === "strategy_current_matches" || existing?.universeSource === "manual")
          ) {
            mergedUniverseSource = existing.universeSource;
          }
          window.sessionStorage?.setItem(
            PENDING_BACKTEST_INTENT_KEY,
            JSON.stringify({ ...(existing && typeof existing === "object" ? existing : {}), ...detail })
          );
        } catch {
          // ignore sessionStorage restrictions
        }
      }
      if (isBacktestNav) {
        if (detail.backtestMode === "leaderboard") {
          targets.openLeaderboard();
          return;
        }
        if (ids.length > 0) {
          const mode = detail.backtestMode === "portfolio" ? "portfolio" : "single";
          const basket =
            mergedSecurities && mergedSecurities.length
              ? [...mergedSecurities]
              : mode === "portfolio"
                ? [...(targets.holdings.length ? targets.holdings : targets.favoriteItems.slice(0, 6))]
                : undefined;
          targets.openBacktest(null, {
            source: mode === "portfolio" ? "optimized_portfolio" : "single_strategy",
            strategyEngine: "verified-signal-v2",
            strategyId: ids[0]!,
            strategyName: String(detail.strategyName || ids.join(" + ")),
            strategyIds: ids,
            minimumVotes: Math.max(1, Math.min(2, ids.length)),
            ...(mergedUniverseSource ? { universeSource: mergedUniverseSource } : {}),
            ...(basket && basket.length ? { securities: basket } : {})
          });
          targets.setBacktestCenterMode(mode);
          return;
        }
        targets.openBacktest();
        if (detail.backtestMode) targets.setBacktestCenterMode(detail.backtestMode);
        return;
      }
      if (detail.view && (WORKSPACE_VIEWS as readonly string[]).includes(String(detail.view))) {
        targets.navigateTo(detail.view as WorkspaceView);
      }
    };
    window.addEventListener(WORKSPACE_NAVIGATE_EVENT, onWorkspaceNavigate);
    return () => {
      if (typeof window.removeEventListener === "function") {
        window.removeEventListener(WORKSPACE_NAVIGATE_EVENT, onWorkspaceNavigate);
      }
    };
  }, [navigationRef]);
}
