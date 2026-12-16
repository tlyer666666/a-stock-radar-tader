import type { ReactNode } from "react";
import { Activity, ArrowDownUp, ArrowUpRight, Check, MessagesSquare, ShieldAlert, WalletCards } from "lucide-react";
import { priceDecimalsOf } from "../../domain/etfTradingRule";
import { inferAssetType } from "../../domain/securityIdentifiers";
import type { WorkspaceView } from "../../workspaceView";
import { canOpenAgent } from "../ai-agent/agentModel";
import { maskSensitiveText } from "../collections/holdingsLedger";
import type { Note } from "../notes/notesModel";
import type { NotesApi } from "../notes/useNotes";
import type { TAssistantApi } from "../t-assistant/useTAssistant";
import type { MorningPriorityItem, PreopenAuctionRow } from "./cockpitModel";
import type { CockpitStockMonitorsProp } from "./useCockpitDataSync";

export type HoldingLiveRow = {
  holding: HoldingItem;
  latest: number | null;
  changePct: number | null;
  pnlPct: number | null;
  hasMonitor: boolean;
  triggered: boolean;
};

export function renderCockpitPriorityStrip({
  morningPriorities,
  handlePriorityAction
}: {
  morningPriorities: MorningPriorityItem[];
  handlePriorityAction: (item: MorningPriorityItem) => void;
}) {
  if (morningPriorities.length === 0) return null;
  return (
    <section className="panel cockpit-priority-strip" aria-label="今日开盘先盯事项">
      <header className="cockpit-priority-head">
        <div>
          <ShieldAlert size={15} />
          <b>今日先盯这 {morningPriorities.length} 件事</b>
          <small>从风险提醒、没设止损的持仓、观察股买点和持仓公告里自动挑出来</small>
        </div>
      </header>
      <div className="cockpit-priority-grid">
        {morningPriorities.map(item => (
          <article key={item.id} className={`cockpit-priority-item tone-${item.tone}`}>
            <div className="cockpit-priority-meta">
              <span className={`cockpit-chip ${item.tone}`}>{item.tag}</span>
              {item.actionLabel && (
                <button type="button" className="table-action" onClick={() => handlePriorityAction(item)}>
                  {item.actionLabel}
                </button>
              )}
            </div>
            <strong>{item.title}</strong>
            <small>{item.detail}</small>
          </article>
        ))}
      </div>
    </section>
  );
}

export function renderCockpitPreopenGrid({
  holdingLiveRows,
  visibleHoldingLiveRows,
  showAllPreopenHoldings,
  setShowAllPreopenHoldings,
  holdingLiveQueue,
  stockMonitors,
  enableBatchStopLoss,
  enableQuickStopLoss,
  askAiForStock,
  tAssistant,
  tQueue,
  urgentNotes,
  notesApi,
  privacyMask,
  preopenRows,
  visiblePreopenRows,
  showAllPreopenAuction,
  setShowAllPreopenAuction,
  preopenQueue,
  planChip,
  planActions,
  newsCard,
  onNavigate,
  onOpenStock
}: {
  holdingLiveRows: HoldingLiveRow[];
  visibleHoldingLiveRows: HoldingLiveRow[];
  showAllPreopenHoldings: boolean;
  setShowAllPreopenHoldings: React.Dispatch<React.SetStateAction<boolean>>;
  holdingLiveQueue: Security[];
  stockMonitors: CockpitStockMonitorsProp;
  enableBatchStopLoss: () => void;
  enableQuickStopLoss: (code: string, name: string, refPrice?: number | null) => void;
  askAiForStock: (code: string, name: string) => void;
  tAssistant: TAssistantApi;
  tQueue: Security[];
  urgentNotes: Note[];
  notesApi: NotesApi;
  privacyMask: boolean;
  preopenRows: PreopenAuctionRow[];
  visiblePreopenRows: PreopenAuctionRow[];
  showAllPreopenAuction: boolean;
  setShowAllPreopenAuction: React.Dispatch<React.SetStateAction<boolean>>;
  preopenQueue: Security[];
  planChip: (code: string) => ReactNode;
  planActions: (code: string) => ReactNode;
  newsCard: ReactNode;
  onNavigate: (view: WorkspaceView) => void;
  onOpenStock: (security: Security, originLabel?: string, queue?: Security[]) => void;
}) {
  return (
    <div className="cockpit-grid">
      <section className="panel cockpit-card">
        <header className="cockpit-card-head">
          <div><WalletCards size={16} /><h3>实盘持仓实时盯盘</h3></div>
          <div className="cockpit-plan-actions">
            {holdingLiveRows.some(r => !r.hasMonitor) && stockMonitors.save && (
              <button type="button" className="table-action" onClick={enableBatchStopLoss} title="为所有未设预警的实盘持仓一键挂 -5% 止损盯盘">
                <ShieldAlert size={11} />全员挂 -5% 止损
              </button>
            )}
            <button type="button" className="link-btn" onClick={() => onNavigate("holdings")}>管理持仓 <ArrowUpRight size={13} /></button>
          </div>
        </header>
        {holdingLiveRows.length === 0 ? (
          <div className="cockpit-empty">
            <p>当前未录入实盘持仓。录入持仓成本后，盘前与盘中会自动计算实时浮盈亏并提示未设止损标的。</p>
            <div className="cockpit-action-row">
              <button type="button" className="primary-btn" onClick={() => onNavigate("holdings")}>录入实盘持仓</button>
              <button type="button" className="secondary-btn" onClick={() => onNavigate("signals")}>去策略选股</button>
            </div>
          </div>
        ) : (
          <>
            <ul className="cockpit-compact-list">
              {visibleHoldingLiveRows.map(({ holding, latest, changePct, pnlPct, hasMonitor, triggered }) => (
                <li key={holding.code} className="cockpit-note-item cockpit-note-action-row">
                  <div className="cockpit-holding-live-main">
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => onOpenStock({ code: holding.code, name: holding.name, secid: holding.secid, assetType: inferAssetType(holding.code) }, "返回今日驾驶舱", holdingLiveQueue)}
                    >
                      <b>{holding.name}</b> <small>{holding.code}</small>
                    </button>
                    <span className={changePct === null ? "cockpit-muted" : changePct >= 0 ? "tone-up" : "tone-down"}>
                      {latest !== null ? latest.toFixed(priceDecimalsOf(holding.code)) : "--"}{changePct !== null ? ` (${changePct >= 0 ? "+" : ""}${changePct.toFixed(2)}%)` : ""}
                    </span>
                    {pnlPct !== null && (
                      <small className={pnlPct >= 0 ? "tone-up" : "tone-down"}>
                        浮盈亏 {pnlPct >= 0 ? "+" : ""}{pnlPct.toFixed(1)}%
                      </small>
                    )}
                    {triggered ? (
                      <span className="cockpit-chip danger">预警触发</span>
                    ) : hasMonitor ? (
                      <span className="cockpit-chip good">盯盘中</span>
                    ) : (
                      <span className="cockpit-chip muted">未设止损</span>
                    )}
                  </div>
                  <span className="cockpit-plan-actions">
                    {!hasMonitor && stockMonitors.save && (
                      <button
                        type="button"
                        className="table-action"
                        onClick={() => enableQuickStopLoss(holding.code, holding.name, holding.costPrice)}
                      >
                        -5% 止损
                      </button>
                    )}
                    {canOpenAgent() && (
                      <button
                        type="button"
                        className="table-action"
                        onClick={() => askAiForStock(holding.code, holding.name)}
                      >
                        <MessagesSquare size={11} />问AI
                      </button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            {holdingLiveRows.length > 6 && (
              <button
                type="button"
                className="link-btn cockpit-expand-more-btn"
                onClick={() => setShowAllPreopenHoldings(v => !v)}
              >
                {showAllPreopenHoldings ? "收起为前 6 只持仓" : `展开全部 ${holdingLiveRows.length} 只实盘持仓`}
              </button>
            )}
          </>
        )}
      </section>

      <section className="panel cockpit-card">
        <header className="cockpit-card-head">
          <div><ArrowDownUp size={16} /><h3>今天能卖的仓位与随心记待办</h3></div>
          <button type="button" className="link-btn" onClick={() => onNavigate("t-assistant")}>做T助手 <ArrowUpRight size={13} /></button>
        </header>
        {tAssistant.store.items.length === 0 && urgentNotes.length === 0 ? (
          <div className="cockpit-empty">
            <p>做T队列和待提醒随心记均为空。可以在持仓、随心记或个股页一键加入做T跟踪。</p>
          </div>
        ) : (
          <div className="cockpit-split-lists">
            {tAssistant.store.items.length > 0 && (
              <ul className="cockpit-compact-list">
                {tAssistant.store.items.map(item => {
                  const runtime = tAssistant.runtimes[item.code];
                  return (
                    <li key={item.code}>
                      <button
                        type="button"
                        className="cockpit-link-row"
                        onClick={() => onOpenStock({ code: item.code, name: item.name, secid: item.secid, assetType: inferAssetType(item.code) }, "返回今日驾驶舱", tQueue)}
                      >
                        <span><b>{item.name}</b> <small>{item.code}</small></span>
                        <span>
                          可卖 {maskSensitiveText(`${item.config.sellableShares} 股`, privacyMask)} · 成本 {item.config.costPrice > 0 ? item.config.costPrice.toFixed(priceDecimalsOf(item.code)) : "未设"}
                          {runtime?.analysis ? ` · 偏离 ${runtime.analysis.deviationPct >= 0 ? "+" : ""}${runtime.analysis.deviationPct.toFixed(2)}%` : ""}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {urgentNotes.length > 0 && (
              <div className="cockpit-list-block">
                <b>随心记条件与提醒（{urgentNotes.length}）</b>
                <ul className="cockpit-compact-list">
                  {urgentNotes.map(note => (
                    <li key={note.id} className="cockpit-note-item cockpit-note-action-row">
                      <div className="cockpit-note-text">
                        <span>{note.text}</span>
                        {note.stock && (
                          <button
                            type="button"
                            className="link-btn"
                            onClick={() => onOpenStock({ code: note.stock!.code, name: note.stock!.name, secid: note.stock!.secid || "", assetType: inferAssetType(note.stock!.code) }, "返回今日驾驶舱")}
                          >
                            {note.stock.name} {note.stock.code}
                          </button>
                        )}
                      </div>
                      {typeof notesApi.update === "function" && (
                        <button
                          type="button"
                          className="table-action"
                          title="标记这条随心记已完成"
                          onClick={() => notesApi.update(note.id, { done: true })}
                        >
                          <Check size={12} />完成
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </section>

      <section className="panel cockpit-card cockpit-card-wide">
        <header className="cockpit-card-head">
          <div><Activity size={16} /><h3>持仓与计划竞价异动速览</h3></div>
          <small className="cockpit-muted">按涨跌幅绝对值与止损风险排序 · 高开 ≥3.5% 防追高 / 低开 ≤-3% 警惕止损</small>
        </header>
        {preopenRows.length === 0 ? (
          <div className="cockpit-empty"><p>暂无持仓或观察股。在 AI 选股、策略选股、涨停池等页面点「+驾驶舱」后，盘前会在这里汇总竞价与止损状态。</p></div>
        ) : (
          <div className="cockpit-table-wrap">
            <table className="cockpit-table">
              <thead>
                <tr>
                  <th>股票 / 身份</th>
                  <th>现价 / 竞价涨跌</th>
                  <th>成本或计划止损</th>
                  <th>盘前状态</th>
                  <th>快捷动作</th>
                </tr>
              </thead>
              <tbody>
                {visiblePreopenRows.map(row => {
                  const digits = priceDecimalsOf(row.code);
                  return (
                    <tr key={row.code} className={row.gapTone === "stop-hit" ? "cockpit-row-danger" : undefined}>
                      <td>
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() => onOpenStock({ code: row.code, name: row.name, secid: row.secid, assetType: inferAssetType(row.code) }, "返回今日驾驶舱", preopenQueue)}
                        >
                          <b>{row.name}</b> <small>{row.code}</small>
                        </button>{" "}
                        {row.isHolding && <span className="cockpit-chip muted">持仓</span>}
                        {row.hasPlan && planChip(row.code)}
                      </td>
                      <td className={row.changePct === null ? "" : row.changePct >= 0 ? "tone-up" : "tone-down"}>
                        {row.latestPrice !== null ? row.latestPrice.toFixed(digits) : "--"}{" "}
                        <small>{row.changePct !== null ? `${row.changePct >= 0 ? "+" : ""}${row.changePct.toFixed(2)}%` : ""}</small>
                      </td>
                      <td>
                        {row.planStop ? `止损 ${row.planStop.toFixed(digits)}` : row.referencePrice ? `基准 ${row.referencePrice.toFixed(digits)}` : "--"}
                      </td>
                      <td>
                        <span className={`cockpit-chip ${row.gapTone === "stop-hit" || row.gapTone === "weak-alert" ? "danger" : row.gapTone === "chase-warn" ? "warn" : row.gapTone === "in-band" ? "good" : "muted"}`}>
                          {row.gapLabel}
                        </span>
                      </td>
                      <td>
                        {!row.hasMonitor && row.isHolding && stockMonitors.save ? (
                          <button
                            type="button"
                            className="table-action"
                            onClick={() => enableQuickStopLoss(row.code, row.name, row.referencePrice)}
                          >
                            加 -5% 止损
                          </button>
                        ) : row.hasMonitor ? (
                          <span className="cockpit-muted">盯盘中</span>
                        ) : (
                          <button
                            type="button"
                            className="link-btn"
                            onClick={() => onOpenStock({ code: row.code, name: row.name, secid: row.secid, assetType: inferAssetType(row.code) }, "返回今日驾驶舱", preopenQueue)}
                          >
                            看图
                          </button>
                        )}
                        {planActions(row.code)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {preopenRows.length > 10 && (
              <button
                type="button"
                className="link-btn cockpit-expand-more-btn"
                onClick={() => setShowAllPreopenAuction(v => !v)}
              >
                {showAllPreopenAuction ? "收起为前 10 只" : `展开全部 ${preopenRows.length} 只持仓与计划竞价`}
              </button>
            )}
          </div>
        )}
      </section>

      {newsCard}
    </div>
  );
}
