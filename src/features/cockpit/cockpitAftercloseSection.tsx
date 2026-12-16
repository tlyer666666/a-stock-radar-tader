import type { ReactNode } from "react";
import { ArrowUpRight, BellRing, BookOpenCheck, Check, Gauge, NotebookPen, Target } from "lucide-react";
import type { CopilotAlertItem } from "../../copilotBriefing";
import { priceDecimalsOf } from "../../domain/etfTradingRule";
import { inferAssetType } from "../../domain/securityIdentifiers";
import type { WorkspaceView } from "../../workspaceView";
import { maskSensitiveText } from "../collections/holdingsLedger";
import type { Note } from "../notes/notesModel";
import type { NotesApi } from "../notes/useNotes";
import type { PlanReconciliationRow } from "./cockpitModel";
import type { RealHoldingsSummary } from "./useCockpitDataSync";

/**
 * Plain render helper (NO hooks inside) for after-close reconciliation, T+0 summary, and alert review.
 */
export function renderCockpitAftercloseGrid({
  planReconciliation,
  reconcileQueue,
  reconcileSyncingCodes,
  recordReconciliationReview,
  saveDailyReconciliationSummary,
  planActions,
  notesApi,
  todayTradeSummary,
  holdings,
  realHoldingsSummary,
  enabledMonitorCount,
  privacyMask,
  liveAlerts,
  urgentNotes,
  onNavigate,
  onOpenStock
}: {
  planReconciliation: PlanReconciliationRow[];
  reconcileQueue: Security[];
  reconcileSyncingCodes: ReadonlySet<string>;
  recordReconciliationReview: (row: PlanReconciliationRow) => Promise<void>;
  saveDailyReconciliationSummary: () => void;
  planActions: (code: string) => ReactNode;
  notesApi: NotesApi;
  todayTradeSummary: { count: number; realized: number };
  holdings: HoldingItem[];
  realHoldingsSummary: RealHoldingsSummary | null;
  enabledMonitorCount: number;
  privacyMask: boolean;
  liveAlerts: CopilotAlertItem[];
  urgentNotes: Note[];
  onNavigate: (view: WorkspaceView) => void;
  onOpenStock: (security: Security, originLabel?: string, queue?: Security[]) => void;
}) {
  return (
    <div className="cockpit-grid">
      <section className="panel cockpit-card cockpit-card-wide">
        <header className="cockpit-card-head">
          <div><Target size={16} /><h3>观察股收盘核对</h3></div>
          <div className="cockpit-plan-actions">
            {planReconciliation.some(r => r.latestPrice !== null) && typeof notesApi.add === "function" && (
              <button type="button" className="table-action" onClick={saveDailyReconciliationSummary} title="把今天全部已核对观察股一键汇总成一条记录写入随心记">
                <NotebookPen size={12} />汇总记入随心记
              </button>
            )}
            <button type="button" className="link-btn" onClick={() => onNavigate("review")}>前往专业复盘 <ArrowUpRight size={13} /></button>
          </div>
        </header>
        {planReconciliation.length === 0 ? (
          <div className="cockpit-empty">
            <p>驾驶舱里还没有观察股。点右上「添加观察股」或在选股页点「+驾驶舱」，收盘后会在这里核对买点与止损触达状态。</p>
          </div>
        ) : (
          <div className="cockpit-table-wrap">
            <table className="cockpit-table">
              <thead>
                <tr>
                  <th>股票</th>
                  <th>计划买入区 / 止损</th>
                  <th>现价 / 涨跌</th>
                  <th>偏离基准</th>
                  <th>结论</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {planReconciliation.map(item => {
                  const sec = item.plan.candidate.security;
                  const digits = priceDecimalsOf(sec.code);
                  const p = item.plan.candidate.plan;
                  return (
                    <tr key={item.plan.id} className={item.status === "stop-hit" ? "cockpit-row-danger" : undefined}>
                      <td>
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() => onOpenStock({ code: sec.code, name: sec.name, secid: sec.secid, assetType: sec.assetType || inferAssetType(sec.code) }, "返回今日驾驶舱", reconcileQueue)}
                        >
                          <b>{sec.name}</b> <small>{sec.code}</small>
                        </button>
                      </td>
                      <td>{p ? `${p.minEntry ? `${p.minEntry.toFixed(digits)}~` : ""}${p.maxEntry.toFixed(digits)} / 损 ${p.stop.toFixed(digits)}${item.targetPrice ? ` / 目标 ${item.targetPrice.toFixed(digits)}` : ""}` : "--"}</td>
                      <td className={item.changePct === null ? "" : item.changePct >= 0 ? "tone-up" : "tone-down"}>
                        {item.latestPrice !== null ? item.latestPrice.toFixed(digits) : "--"}{" "}
                        <small>{item.changePct !== null ? `${item.changePct >= 0 ? "+" : ""}${item.changePct.toFixed(2)}%` : ""}</small>
                      </td>
                      <td>{item.diffFromEntryPct !== null ? `${item.diffFromEntryPct >= 0 ? "+" : ""}${item.diffFromEntryPct.toFixed(1)}%` : "--"}</td>
                      <td>
                        <span className={`cockpit-chip ${item.status === "stop-hit" ? "danger" : item.status === "target-hit" || item.status === "in-band" || item.status === "above-band" ? "good" : "muted"}`}>
                          {item.statusLabel}
                        </span>{" "}
                        <small className="cockpit-muted">{item.detail}</small>
                      </td>
                      <td>
                        <span className="cockpit-plan-actions">
                          {item.latestPrice !== null && (
                            <button
                              type="button"
                              className="table-action"
                              disabled={reconcileSyncingCodes.has(sec.code)}
                              title={item.status === "stop-hit" || item.status === "target-hit" ? "写入随心记，并同步更新该股在 AI 建议池的生效状态" : "把今日核对结论写入随心记"}
                              onClick={() => void recordReconciliationReview(item)}
                            >
                              <NotebookPen size={11} />
                              {reconcileSyncingCodes.has(sec.code) ? "同步中" : "记随心记"}
                            </button>
                          )}
                          {planActions(sec.code)}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel cockpit-card">
        <header className="cockpit-card-head">
          <div><Gauge size={16} /><h3>当日做T与实盘持仓核对</h3></div>
          <button type="button" className="link-btn" onClick={() => onNavigate("t-assistant")}>做T记录 <ArrowUpRight size={13} /></button>
        </header>
        <div className="cockpit-review-box">
          <p>今日登记做T成交：<b>{todayTradeSummary.count}</b> 笔 · 净差价：
            <b className={todayTradeSummary.realized >= 0 ? "tone-up" : "tone-down"}>
              {maskSensitiveText(`${todayTradeSummary.realized >= 0 ? "+" : ""}${todayTradeSummary.realized.toFixed(2)} 元`, privacyMask)}
            </b>
          </p>
          <p>
            实盘持仓：<b>{holdings.length}</b> 只
            {realHoldingsSummary && realHoldingsSummary.pricedCount > 0 ? (
              <>
                {realHoldingsSummary.dayPricedCount > 0 && (
                  <>
                    {" · "}今日：
                    <b className={realHoldingsSummary.dayPnl >= 0 ? "tone-up" : "tone-down"}>
                      {maskSensitiveText(`${realHoldingsSummary.dayPnl >= 0 ? "+" : ""}${realHoldingsSummary.dayPnl.toLocaleString("zh-CN", { maximumFractionDigits: 0 })} 元`, privacyMask)}
                    </b>
                  </>
                )}
                {" · "}实时总浮盈亏：
                <b className={realHoldingsSummary.totalPnl >= 0 ? "tone-up" : "tone-down"}>
                  {maskSensitiveText(`${realHoldingsSummary.totalPnl >= 0 ? "+" : ""}${realHoldingsSummary.totalPnl.toLocaleString("zh-CN", { maximumFractionDigits: 0 })} 元`, privacyMask)}
                </b>
              </>
            ) : (
              <span className="cockpit-muted"> · 盯盘启用 {enabledMonitorCount} 只</span>
            )}
          </p>
          <div className="cockpit-action-row">
            <button type="button" className="secondary-btn" onClick={() => onNavigate("holdings")}>管理实盘持仓</button>
            <button type="button" className="secondary-btn" onClick={() => onNavigate("t-assistant")}>做T助手</button>
          </div>
        </div>
      </section>

      <section className="panel cockpit-card">
        <header className="cockpit-card-head">
          <div><BellRing size={16} /><h3>今日预警触发与待办</h3></div>
          <button type="button" className="link-btn" onClick={() => onNavigate("review")}><BookOpenCheck size={13} />前往专业复盘 <ArrowUpRight size={13} /></button>
        </header>
        {liveAlerts.length === 0 && urgentNotes.length === 0 ? (
          <div className="cockpit-empty">
            <p>今日暂无未处理的盘中预警或随心记待办。深度市场复盘、连板梯队与 AI 后验回看已独立收纳在「专业复盘」。</p>
            <div className="cockpit-action-row">
              <button type="button" className="primary-btn" onClick={() => onNavigate("review")}><BookOpenCheck size={14} />进入专业复盘</button>
              <button type="button" className="secondary-btn" onClick={() => onNavigate("notes")}>查看随心记</button>
            </div>
          </div>
        ) : (
          <div className="cockpit-review-box">
            {liveAlerts.slice(0, 4).map(alert => (
              <div key={alert.id} className="cockpit-note-item cockpit-note-action-row">
                <div className="cockpit-note-text">
                  <span><b>[{alert.tag}]</b> {alert.title}</span>
                  <small className="cockpit-muted">{alert.detail}</small>
                </div>
                {alert.stock && (
                  <button
                    type="button"
                    className="table-action"
                    onClick={() => onOpenStock({ code: alert.stock!.code, name: alert.stock!.name, secid: alert.stock!.secid || "", assetType: inferAssetType(alert.stock!.code) }, "返回今日驾驶舱")}
                  >
                    看图
                  </button>
                )}
              </div>
            ))}
            {urgentNotes.slice(0, 3).map(note => (
              <div key={note.id} className="cockpit-note-item cockpit-note-action-row">
                <div className="cockpit-note-text">
                  <span>{note.text}</span>
                </div>
                {typeof notesApi.update === "function" && (
                  <button type="button" className="table-action" onClick={() => notesApi.update(note.id, { done: true })}>
                    <Check size={11} />完成
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
