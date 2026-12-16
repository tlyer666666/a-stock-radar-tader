import "../../styles/modules/watch-workspace.css";
import "../../styles/theme/watch-desk.css";
import type { BatchQuoteRequest, BatchQuoteResult } from "../../domain/batchQuoteTypes";
import type { WorkspaceView } from "../../workspaceView";
import type { WatchQuote } from "./watchlistModel";

export type WatchQuoteValue = WatchQuote;

export type OptionalQuoteApi = {
  getQuote?: ((security: Security) => Promise<{
    quote?: { latest?: number | null; price?: number | null; changePct?: number | null };
    latest?: number | null;
    price?: number | null;
    changePct?: number | null;
  }>) | undefined;
  getQuoteSnapshot?: ((security: Security) => Promise<{
    quote?: { latest?: number | null; price?: number | null; changePct?: number | null; [key: string]: unknown };
    updatedAt?: string;
  }>) | undefined;
  getBatchQuotes?: ((securities: BatchQuoteRequest[]) => Promise<BatchQuoteResult>) | undefined;
};

export function MonitorSubTabs({
  active,
  onNavigate
}: {
  active: "favorites" | "watchlist";
  onNavigate?: ((view: WorkspaceView) => void) | undefined;
}) {
  if (!onNavigate) return null;
  return (
    <div className="holdings-mode-tabs monitor-sub-tabs" role="tablist" aria-label="监控与观察子视图" style={{ marginBottom: 12 }}>
      <button type="button" role="tab" aria-selected={active === "favorites"} className={active === "favorites" ? "active" : ""} onClick={() => onNavigate("favorites")}>
        自选监控
      </button>
      <button type="button" role="tab" aria-selected={active === "watchlist"} className={active === "watchlist" ? "active" : ""} onClick={() => onNavigate("watchlist")}>
        十日涨停跟踪
      </button>
      <button type="button" role="tab" aria-selected={false} onClick={() => onNavigate("cockpit")}>
        次日观察计划
      </button>
    </div>
  );
}
