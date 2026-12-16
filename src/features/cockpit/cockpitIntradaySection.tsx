import type { ReactNode } from "react";
import {
  Activity,
  ArrowUpRight,
  BellRing,
  Bot,
  Crosshair,
  Layers3,
  MessagesSquare,
  Newspaper,
  NotebookPen,
  Plus,
  ShieldCheck,
  Sparkles,
  Target,
  TrendingUp
} from "lucide-react";
import type { QuickPlanTarget } from "../../components/QuickPlanModal";
import type { CopilotAlertItem } from "../../copilotBriefing";
import { newsTimeText } from "../../dateUtils";
import { priceDecimalsOf } from "../../domain/etfTradingRule";
import { inferAssetType, inferSecid } from "../../domain/securityIdentifiers";
import type { SavedTrendPlan } from "../../trendWorkspace";
import type { WorkspaceView } from "../../workspaceView";
import { canOpenAgent } from "../ai-agent/agentModel";
import type { PlanReconciliationRow, SentinelRoleFilter, summarizeSentinelRoleCounts, UnifiedSentinelRow } from "./cockpitModel";
import type { CockpitNewsEntry, CockpitStockMonitorsProp } from "./useCockpitDataSync";

type SentinelRoleCounts = ReturnType<typeof summarizeSentinelRoleCounts>;

/**
 * Plain render helpers (NO hooks inside) so shallow hook harnesses mounted on TodayCockpitView
 * see every sentinel pill, news card, and 展开全部 button directly in harness.tree.
 */
export function renderCockpitNewsCard({
  limit,
  title,
  newsItems,
  onNavigate,
  onOpenStock,
  askAiForNews
}: {
  limit: number;
  title: string;
  newsItems: CockpitNewsEntry[];
  onNavigate: (view: WorkspaceView) => void;
  onOpenStock: (security: Security, originLabel?: string, queue?: Security[]) => void;
  askAiForNews: (item: CockpitNewsEntry) => void;
}) {
  return (
    <section className="panel cockpit-card cockpit-card-wide">
      <header className="cockpit-card-head">
        <div><Newspaper size={16} /><h3>{title}</h3></div>
        <button type="button" className="link-btn" onClick={() => onNavigate("news")}>全部资讯 <ArrowUpRight size={13} /></button>
      </header>
      {newsItems.length === 0 ? (
        <div className="cockpit-empty"><p>暂未匹配到关联公告或高重要度快讯。</p></div>
      ) : (
        <ul className="cockpit-news-list">
          {newsItems.slice(0, limit).map((item, idx) => {
            const relatedList = (Array.isArray(item.relatedStocks) ? item.relatedStocks : [])
              .filter(s => /^\d{6}$/.test(String(s?.code || "")))
              .slice(0, 3);
            const fallbackCodes = relatedList.length
              ? []
              : (Array.isArray(item.codes) ? item.codes : [])
                  .filter(c => /^\d{6}$/.test(String(c)))
                  .slice(0, 2);
            return (
              <li key={item.id || idx}>
                <div className="cockpit-news-meta">
                  <span className="cockpit-chip">{item.type === "announcement" ? "公告" : item.sourceName || "资讯"}</span>
                  {item.confirmation?.label && <span className="cockpit-chip muted">{item.confirmation.label}</span>}
                  {relatedList.map(stock => (
                    <button
                      key={stock.code}
                      type="button"
                      className="table-action cockpit-news-stock-btn"
                      onClick={() => onOpenStock({ code: String(stock.code), name: String(stock.name || stock.code), secid: stock.secid || inferSecid(String(stock.code)), assetType: inferAssetType(String(stock.code)) }, "返回今日驾驶舱")}
                    >
                      {stock.name || stock.code}
                    </button>
                  ))}
                  {fallbackCodes.map(code => (
                    <button
                      key={code}
                      type="button"
                      className="table-action cockpit-news-stock-btn"
                      onClick={() => onOpenStock({ code: String(code), name: String(code), secid: inferSecid(String(code)), assetType: inferAssetType(String(code)) }, "返回今日驾驶舱")}
                    >
                      {code}
                    </button>
                  ))}
                  {item.publishedAt && <small>{newsTimeText(item.publishedAt)}</small>}
                  {canOpenAgent() && item.title && (
                    <button
                      type="button"
                      className="table-action cockpit-news-ai-btn"
                      onClick={() => askAiForNews(item)}
                      title="让 AI 实时解读这条公告或快讯对个股/持仓的影响"
                    >
                      <MessagesSquare size={11} />问AI解读
                    </button>
                  )}
                </div>
                <p>{item.title}</p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function renderCockpitIntradayGrid({
  sentinels,
  filteredSentinels,
  visibleSentinels,
  sentinelRoleFilter,
  setSentinelRoleFilter,
  sentinelRoleCounts,
  showAllSentinels,
  setShowAllSentinels,
  sentinelQueue,
  planByCode,
  holdingsByCode,
  stockMonitors,
  planStatusByCode,
  planChip,
  planStatusChip,
  planActions,
  enableQuickStopLoss,
  setAdjustTarget,
  askAiForStock,
  liveAlerts,
  newsCard,
  onOpenStock,
  onNavigate
}: {
  sentinels: UnifiedSentinelRow[];
  filteredSentinels: UnifiedSentinelRow[];
  visibleSentinels: UnifiedSentinelRow[];
  sentinelRoleFilter: SentinelRoleFilter;
  setSentinelRoleFilter: (next: SentinelRoleFilter) => void;
  sentinelRoleCounts: SentinelRoleCounts;
  showAllSentinels: boolean;
  setShowAllSentinels: React.Dispatch<React.SetStateAction<boolean>>;
  sentinelQueue: Security[];
  planByCode: ReadonlyMap<string, SavedTrendPlan>;
  holdingsByCode: ReadonlyMap<string, HoldingItem>;
  stockMonitors: CockpitStockMonitorsProp;
  planStatusByCode: ReadonlyMap<string, PlanReconciliationRow>;
  planChip: (code: string) => ReactNode;
  planStatusChip: (code: string) => ReactNode;
  planActions: (code: string) => ReactNode;
  enableQuickStopLoss: (code: string, name: string, refPrice?: number | null) => void;
  setAdjustTarget: (target: QuickPlanTarget) => void;
  askAiForStock: (code: string, name: string) => void;
  liveAlerts: CopilotAlertItem[];
  newsCard: ReactNode;
  onOpenStock: (security: Security, originLabel?: string, queue?: Security[]) => void;
  onNavigate: (view: WorkspaceView) => void;
}) {
  return (
    <div className="cockpit-grid">
      <section className="panel cockpit-card cockpit-card-wide">
        <header className="cockpit-card-head">
          <div><Activity size={16} /><h3>实盘实时哨兵（持仓 · 观察 · 做T · 盯盘）</h3></div>
          <small className="cockpit-muted">按风险/信号优先级自动排序，点击标名进入个股工作台</small>
        </header>
        {sentinels.length > 0 && (
          <div className="cockpit-sentinel-filters" role="group" aria-label="哨兵身份与信号筛选">
            {([
              ["all", "全部", sentinelRoleCounts.all],
              ["signal", "有信号", sentinelRoleCounts.signal],
              ["持仓", "持仓", sentinelRoleCounts["持仓"]],
              ["计划", "观察计划", sentinelRoleCounts["计划"]],
              ["做T", "做T", sentinelRoleCounts["做T"]],
              ["自选", "自选", sentinelRoleCounts["自选"]]
            ] as const).map(([roleId, label, count]) => (
              <button
                key={roleId}
                type="button"
                aria-pressed={sentinelRoleFilter === roleId}
                className={`table-action${sentinelRoleFilter === roleId ? " active" : ""}`}
                onClick={() => {
                  setSentinelRoleFilter(roleId);
                  setShowAllSentinels(false);
                }}
              >
                {label}
                <small>{count}</small>
              </button>
            ))}
          </div>
        )}
        {sentinels.length === 0 ? (
          <div className="cockpit-empty"><p>暂未添加实盘持仓、自选、观察股或做T标的。点右上「添加观察股」或前往选股页加入。</p></div>
        ) : filteredSentinels.length === 0 ? (
          <div className="cockpit-empty">
            <p>当前筛选分类下暂无标的。</p>
            <button type="button" className="table-action" onClick={() => setSentinelRoleFilter("all")}>显示全部 ({sentinels.length})</button>
          </div>
        ) : (
          <div className="cockpit-table-wrap">
            <table className="cockpit-table">
              <thead>
                <tr>
                  <th>标的</th>
                  <th>来源标签</th>
                  <th>现价 / 涨跌</th>
                  <th>盯盘与风控位</th>
                  <th>持仓 / 做T 实时状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {visibleSentinels.map(row => {
                  const hasPlan = planByCode.has(row.code);
                  const holding = holdingsByCode.get(row.code);
                  const hasMonitor = Boolean(stockMonitors.configs[row.code]?.enabled);
                  return (
                    <tr key={row.code} className={planStatusByCode.get(row.code)?.status === "stop-hit" ? "cockpit-row-danger" : undefined}>
                      <td>
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() => onOpenStock({ code: row.code, name: row.name, secid: row.secid, assetType: inferAssetType(row.code) }, "返回今日驾驶舱", sentinelQueue)}
                        >
                          <b>{row.name}</b> <small>{row.code}</small>
                        </button>
                      </td>
                      <td>
                        <div className="cockpit-role-tags">
                          {row.roles.map(role => role === "计划" ? planChip(row.code) : <span key={role} className="cockpit-chip muted">{role}</span>)}
                        </div>
                      </td>
                      <td className={row.changePct === null ? "" : row.changePct >= 0 ? "tone-up" : "tone-down"}>
                        {row.latestPrice !== null ? row.latestPrice.toFixed(priceDecimalsOf(row.code)) : "--"}{" "}
                        <small>{row.changePct !== null ? `${row.changePct >= 0 ? "+" : ""}${row.changePct.toFixed(2)}%` : ""}</small>
                      </td>
                      <td>
                        {row.monitorSummary ? (
                          <span className={row.monitorTone === "alert" ? "tone-warn" : ""}>
                            <Crosshair size={12} /> {row.monitorSummary}
                          </span>
                        ) : row.planBandLabel ? (
                          <span className="cockpit-plan-band"><Target size={12} /> 计划 {row.planBandLabel} {planStatusChip(row.code)}</span>
                        ) : (
                          <span className="cockpit-muted">{holding ? "未设止损盯盘" : "未设阈值"}</span>
                        )}
                      </td>
                      <td>
                        {row.tSummary ? (
                          <span className={row.tTone === "buy" ? "tone-up" : row.tTone === "sell" ? "tone-down" : ""}>
                            {row.tSummary}
                          </span>
                        ) : row.holdingPnlPct !== null ? (
                          <span className={row.holdingPnlPct >= 0 ? "tone-up" : "tone-down"}>
                            持仓浮盈亏 {row.holdingPnlPct >= 0 ? "+" : ""}{row.holdingPnlPct.toFixed(1)}%
                          </span>
                        ) : (
                          <span className="cockpit-muted">--</span>
                        )}
                      </td>
                      <td>
                        <span className="cockpit-plan-actions">
                          {holding && !hasMonitor && stockMonitors.save && (
                            <button
                              type="button"
                              className="table-action"
                              onClick={() => enableQuickStopLoss(row.code, row.name, holding.costPrice)}
                              title="为该实盘持仓一键挂 -5% 止损提醒"
                            >
                              -5% 止损
                            </button>
                          )}
                          {!hasPlan && (
                            <button
                              type="button"
                              className="table-action"
                              onClick={() => setAdjustTarget({
                                code: row.code,
                                name: row.name,
                                secid: row.secid,
                                assetType: inferAssetType(row.code),
                                referencePrice: row.latestPrice,
                                source: "盘中哨兵"
                              })}
                              title="设定买点区间与止损位加入观察计划"
                            >
                              <Plus size={11} />观察
                            </button>
                          )}
                          {!hasPlan && canOpenAgent() && (
                            <button
                              type="button"
                              className="table-action"
                              onClick={() => askAiForStock(row.code, row.name)}
                              aria-label={`向 AI 询问 ${row.name}`}
                            >
                              <MessagesSquare size={11} />问AI
                            </button>
                          )}
                          {planActions(row.code)}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {filteredSentinels.length > 18 && (
              <button
                type="button"
                className="link-btn cockpit-expand-more-btn"
                onClick={() => setShowAllSentinels(v => !v)}
              >
                {showAllSentinels ? "收起为前 18 只" : `展开全部 ${filteredSentinels.length} 只哨兵标的`}
              </button>
            )}
          </div>
        )}
      </section>

      <section className="panel cockpit-card">
        <header className="cockpit-card-head">
          <div><BellRing size={16} /><h3>实时预警与动作优先队列</h3></div>
          <span className="cockpit-muted">{liveAlerts.length} 条</span>
        </header>
        {liveAlerts.length === 0 ? (
          <div className="cockpit-empty"><ShieldCheck size={20} /><p>当前没有触发的价格预警、做T信号或数据异常。</p></div>
        ) : (
          <ul className="cockpit-alert-feed">
            {liveAlerts.slice(0, 8).map(alert => (
              <li key={alert.id}>
                <button
                  type="button"
                  className="cockpit-alert-row"
                  onClick={() => {
                    if (alert.stock && alert.targetView === "dashboard") {
                      onOpenStock({ code: alert.stock.code, name: alert.stock.name, secid: alert.stock.secid || "", assetType: inferAssetType(alert.stock.code) }, "返回今日驾驶舱");
                    } else {
                      onNavigate(alert.targetView);
                    }
                  }}
                >
                  <span className={`copilot-tag kind-${alert.kind}`}>{alert.tag}</span>
                  <div>
                    <strong>{alert.title}</strong>
                    <small>{alert.detail}</small>
                  </div>
                  <ArrowUpRight size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel cockpit-card">
        <header className="cockpit-card-head">
          <div><Layers3 size={16} /><h3>常用入口</h3></div>
        </header>
        <div className="cockpit-quick-grid">
          <button type="button" className="cockpit-quick-tile" onClick={() => onNavigate("signals")}>
            <TrendingUp size={18} />
            <b>策略选股与趋势雷达</b>
            <small>按条件扫一遍全市场</small>
          </button>
          <button type="button" className="cockpit-quick-tile" onClick={() => onNavigate("ai-picks")}>
            <Sparkles size={18} />
            <b>AI 多模型一起打分</b>
            <small>看几个模型的看法是否一致</small>
          </button>
          <button type="button" className="cockpit-quick-tile" onClick={() => onNavigate("ai-agent")}>
            <Bot size={18} />
            <b>AI 问股（已连账户）</b>
            <small>自动读取持仓 / 做T / 计划</small>
          </button>
          <button type="button" className="cockpit-quick-tile" onClick={() => onNavigate("notes")}>
            <NotebookPen size={18} />
            <b>随心记与盘中盯盘</b>
            <small>到点提醒 · 条件单直转做T</small>
          </button>
        </div>
      </section>

      {newsCard}
    </div>
  );
}
