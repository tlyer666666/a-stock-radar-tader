import { ArrowUpRight, Plus, Radar, RefreshCw, Search, Sparkles, X } from "lucide-react";
import type { CopilotAlertItem } from "../../copilotBriefing";
import { PLAN_COCKPIT_TRADING_DAYS, type SavedTrendPlan } from "../../trendWorkspace";
import type { WorkspaceView } from "../../workspaceView";
import { maskSensitiveText } from "../collections/holdingsLedger";
import type { TAssistantApi } from "../t-assistant/useTAssistant";
import type { CockpitSessionMode, MarketPulse, PlanReconciliationRow } from "./cockpitModel";
import type { CockpitStockMonitorsProp, RealHoldingsSummary } from "./useCockpitDataSync";

export const COCKPIT_MODE_META: Record<CockpitSessionMode, { label: string; badge: string; focus: string }> = {
  preopen: {
    label: "盘前竞价",
    badge: "开盘前",
    focus: "开盘前实时准备：实盘持仓风控、竞价异动、今日可卖底仓与关联公告"
  },
  intraday: {
    label: "盘中哨兵",
    badge: "盘中实时",
    focus: "实盘持仓、观察股、价格盯盘、做T信号与实时快讯，触发项自动置顶"
  },
  afterclose: {
    label: "收盘核对",
    badge: "收盘核对",
    focus: "核对观察股触达状态、当日做T盈亏与实时预警明细；深度复盘请前往专业复盘"
  }
};

export function renderCockpitOnboardingCard({
  showOnboarding,
  dismissOnboarding,
  onNavigate,
  openSettingsCategory
}: {
  showOnboarding: boolean;
  dismissOnboarding: () => void;
  onNavigate: (view: WorkspaceView) => void;
  openSettingsCategory: (category: "ai" | "sources") => void;
}) {
  if (!showOnboarding) return null;
  return (
    <section className="panel cockpit-onboarding" aria-label="3 步快速启用引导">
      <header className="cockpit-onboarding-head">
        <div>
          <span className="cockpit-pill-badge"><Sparkles size={13} />快速上手</span>
          <h3>3 步快速启用引导卡</h3>
          <p>还没有持仓和自选股。按下面三步设置好，盘中就能自动帮你盯盘和复盘。</p>
        </div>
        <button
          type="button"
          className="secondary-btn cockpit-onboarding-dismiss"
          aria-label="关闭快速启用引导"
          onClick={dismissOnboarding}
        >
          <X size={14} />不再提示
        </button>
      </header>
      <div className="cockpit-onboarding-steps">
        <article className="cockpit-onboarding-step">
          <span className="cockpit-onboarding-num">1</span>
          <div>
            <b>导入或添加持仓与自选</b>
            <small>录入持仓成本和股数，或者添加自选，就能开启止损和异动提醒。</small>
            <div className="cockpit-onboarding-actions">
              <button type="button" className="primary-btn" onClick={() => onNavigate("holdings")}>去添加持仓</button>
              <button type="button" className="secondary-btn" onClick={() => onNavigate("favorites")}>去添加自选</button>
            </div>
          </div>
        </article>
        <article className="cockpit-onboarding-step">
          <span className="cockpit-onboarding-num">2</span>
          <div>
            <b>1 分钟配置扶摇行情或 AI 助手</b>
            <small>填入同花顺扶摇 API Key 让行情更快；配置 AI 模型后可以用 AI 问股和 AI 复盘。</small>
            <div className="cockpit-onboarding-actions">
              <button type="button" className="secondary-btn" onClick={() => openSettingsCategory("sources")}>配置扶摇行情</button>
              <button type="button" className="secondary-btn" onClick={() => openSettingsCategory("ai")}>配置 AI 助手</button>
            </div>
          </div>
        </article>
        <article className="cockpit-onboarding-step">
          <span className="cockpit-onboarding-num">3</span>
          <div>
            <b>开始盘中盯盘或按需运行策略选股</b>
            <small>选出的股票点「+驾驶舱」一键加入，这里会跟踪买点与止损 5 个交易日。</small>
            <div className="cockpit-onboarding-actions">
              <button type="button" className="primary-btn" onClick={() => onNavigate("signals")}>去运行策略选股</button>
            </div>
          </div>
        </article>
      </div>
    </section>
  );
}

export function renderCockpitHeroSection({
  mode,
  heroBadge,
  focusText,
  setManualMode,
  quickAddOpen,
  setQuickAddOpen,
  quickAddQuery,
  setQuickAddQuery,
  quickAddSearching,
  quickAddCandidates,
  selectQuickAddSecurity,
  isDefaultView,
  onToggleDefaultView,
  refreshing,
  pulseLoading,
  lastRefreshedAt,
  onSyncAll,
  liveAlerts,
  marketPulse,
  live,
  enabledMonitorCount,
  activePlans,
  planReconciliation,
  tAssistant,
  todayTradeSummary,
  todayDate,
  privacyMask,
  realHoldingsSummary,
  favorites,
  stockMonitors,
  onNavigate
}: {
  mode: CockpitSessionMode;
  heroBadge: string;
  focusText: string;
  setManualMode: (mode: CockpitSessionMode) => void;
  quickAddOpen: boolean;
  setQuickAddOpen: React.Dispatch<React.SetStateAction<boolean>>;
  quickAddQuery: string;
  setQuickAddQuery: (query: string) => void;
  quickAddSearching: boolean;
  quickAddCandidates: Security[];
  selectQuickAddSecurity: (sec: Security) => void;
  isDefaultView: boolean;
  onToggleDefaultView: (enabled: boolean) => void;
  refreshing: boolean;
  pulseLoading: boolean;
  lastRefreshedAt: string;
  onSyncAll: () => void;
  liveAlerts: CopilotAlertItem[];
  marketPulse: MarketPulse | null;
  live: boolean;
  enabledMonitorCount: number;
  activePlans: SavedTrendPlan[];
  planReconciliation: PlanReconciliationRow[];
  tAssistant: TAssistantApi;
  todayTradeSummary: { count: number; realized: number };
  todayDate: string;
  privacyMask: boolean;
  realHoldingsSummary: RealHoldingsSummary | null;
  favorites: WatchItem[];
  stockMonitors: CockpitStockMonitorsProp;
  onNavigate: (view: WorkspaceView) => void;
}) {
  return (
    <section className="panel cockpit-hero">
      <div className="cockpit-hero-head">
        <div className="cockpit-hero-title">
          <span className="cockpit-pill-badge"><Radar size={14} />{heroBadge}</span>
          <h1>今日驾驶舱</h1>
          <p>{focusText}</p>
        </div>
        <div className="cockpit-hero-controls">
          <div className="cockpit-mode-switch" role="tablist" aria-label="交易时段模式">
            {(["preopen", "intraday", "afterclose"] as CockpitSessionMode[]).map(item => (
              <button
                key={item}
                type="button"
                role="tab"
                aria-selected={mode === item}
                className={mode === item ? "active" : ""}
                onClick={() => setManualMode(item)}
              >
                {COCKPIT_MODE_META[item].label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={`primary-btn cockpit-quick-add-toggle${quickAddOpen ? " active" : ""}`}
            aria-expanded={quickAddOpen}
            onClick={() => setQuickAddOpen(v => !v)}
            title="直接搜索股票并设定买点区间与止损位加入今日驾驶舱"
          >
            <Plus size={14} />
            添加观察股
          </button>
          <label className="cockpit-default-toggle" title="下次打开软件直接进入今日驾驶舱">
            <input
              type="checkbox"
              checked={isDefaultView}
              onChange={event => onToggleDefaultView(event.target.checked)}
            />
            <span>设为默认启动页</span>
          </label>
          <button
            type="button"
            className="secondary-btn"
            onClick={onSyncAll}
            disabled={refreshing || pulseLoading}
          >
            <RefreshCw size={14} className={refreshing || pulseLoading ? "spin" : ""} />
            {refreshing || pulseLoading ? "同步中…" : lastRefreshedAt ? `已同步 ${lastRefreshedAt}` : "同步驾驶舱"}
          </button>
        </div>
      </div>

      {quickAddOpen && (
        <div className="cockpit-quick-add-bar" role="region" aria-label="快速添加观察股到驾驶舱">
          <label className="cockpit-quick-add-input">
            <Search size={14} />
            <input
              type="search"
              autoFocus
              value={quickAddQuery}
              onChange={e => setQuickAddQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Escape") {
                  setQuickAddOpen(false);
                } else if (e.key === "Enter" && quickAddCandidates[0]) {
                  e.preventDefault();
                  selectQuickAddSecurity(quickAddCandidates[0]);
                }
              }}
              placeholder="输入代码 / 名称 / 拼音，回车直接设定买点与止损加入驾驶舱…"
              aria-label="搜索要加入驾驶舱的股票"
            />
            {quickAddSearching && <small>搜索中…</small>}
          </label>
          <div className="cockpit-quick-add-chips">
            {quickAddCandidates.map(sec => (
              <button
                key={sec.code}
                type="button"
                className="table-action"
                onClick={() => selectQuickAddSecurity(sec)}
              >
                <Plus size={11} />
                <b>{sec.name}</b>
                <small>{sec.code}</small>
              </button>
            ))}
            {!quickAddCandidates.length && quickAddQuery.trim() && !quickAddSearching && (
              <small className="cockpit-muted">未找到匹配标的，请输入 6 位证券代码或简称</small>
            )}
          </div>
          <button type="button" className="table-action" onClick={() => setQuickAddOpen(false)} aria-label="收起添加观察股"><X size={12} />收起</button>
        </div>
      )}

      <div className="cockpit-kpi-strip">
        <button
          type="button"
          className="cockpit-kpi is-interactive"
          onClick={() => (liveAlerts.length > 0 ? setManualMode("intraday") : onNavigate("dashboard"))}
          title={liveAlerts.length > 0 ? "切换到盘中哨兵查看实时预警明细" : "查看实时涨停池与短线热度"}
        >
          <span>实时预警 <ArrowUpRight size={12} /></span>
          <strong className={liveAlerts.length > 0 || marketPulse?.tone === "defense" || marketPulse?.tone === "warning" ? "tone-warn" : "tone-ok"}>
            {liveAlerts.length > 0 ? `${liveAlerts.length} 项待看` : marketPulse?.tone === "defense" ? (marketPulse.stale ? "上个交易日偏弱" : "大盘偏弱") : marketPulse?.tone === "warning" ? (marketPulse.stale ? "上个交易日有分歧" : "大盘有分歧") : "盘面平稳"}
          </strong>
          <small>{live ? (enabledMonitorCount > 0 ? `正在盯盘 ${enabledMonitorCount} 只标的` : "正在实时同步 · 点击看涨停池") : "实时轮询已暂停"}</small>
        </button>
        <button
          type="button"
          className="cockpit-kpi is-interactive"
          onClick={() => (activePlans.length > 0 ? setManualMode("afterclose") : setQuickAddOpen(true))}
          title={activePlans.length > 0 ? "查看观察股买点与止损触达状态" : "点击添加第一只观察股"}
        >
          <span>驾驶舱观察 <ArrowUpRight size={12} /></span>
          <strong>{activePlans.length} 只待跟踪</strong>
          <small>
            {planReconciliation.filter(r => r.status === "stop-hit").length > 0
              ? `${planReconciliation.filter(r => r.status === "stop-hit").length} 只触发止损`
              : planReconciliation.filter(r => r.status === "target-hit").length > 0
                ? `${planReconciliation.filter(r => r.status === "target-hit").length} 只达成目标位`
                : planReconciliation.filter(r => r.status === "in-band").length > 0
                  ? `${planReconciliation.filter(r => r.status === "in-band").length} 只处于买点区`
                  : activePlans.length === 0
                    ? "点击直接添加观察股"
                    : `${PLAN_COCKPIT_TRADING_DAYS} 个交易日后自动移出`}
          </small>
        </button>
        <button
          type="button"
          className="cockpit-kpi is-interactive"
          onClick={() => onNavigate("t-assistant")}
          title="进入做T助手查看分时偏离与可卖底仓"
        >
          <span>T+1 与做T队列 <ArrowUpRight size={12} /></span>
          <strong>{tAssistant.store.items.length} 只跟踪</strong>
          <small>
            {todayTradeSummary.count > 0
              ? `今日成交 ${todayTradeSummary.count} 笔 · 净盈亏 ${maskSensitiveText(`${todayTradeSummary.realized >= 0 ? "+" : ""}${todayTradeSummary.realized.toFixed(0)}`, privacyMask)}`
              : tAssistant.store.lastRolloverDay === todayDate
                ? "今日已自动完成 T+1 仓位结转"
                : "点击进入做T助手"}
          </small>
        </button>
        {realHoldingsSummary ? (
          <button
            type="button"
            className="cockpit-kpi is-interactive"
            onClick={() => onNavigate("holdings")}
            title="进入持仓股查看实盘成本与止损盯盘"
          >
            <span>实盘持仓 / 浮盈亏 <ArrowUpRight size={12} /></span>
            <strong>
              {realHoldingsSummary.pricedCount > 0 && realHoldingsSummary.totalValue > 0
                ? maskSensitiveText(`${realHoldingsSummary.totalValue.toLocaleString("zh-CN", { maximumFractionDigits: 0 })} 元${realHoldingsSummary.pricedCount < realHoldingsSummary.count ? `（${realHoldingsSummary.pricedCount}/${realHoldingsSummary.count}只已报价）` : ""}`, privacyMask)
                : realHoldingsSummary.costBasisTotal > 0
                  ? `成本 ${maskSensitiveText(`${realHoldingsSummary.costBasisTotal.toLocaleString("zh-CN", { maximumFractionDigits: 0 })} 元`, privacyMask)}`
                  : `${maskSensitiveText(String(realHoldingsSummary.count), privacyMask)} 只持仓`}
            </strong>
            <small>
              {realHoldingsSummary.pricedCount > 0
                ? <>
                    {realHoldingsSummary.dayPricedCount > 0 && <em className={realHoldingsSummary.dayPnl > 0 ? "tone-up" : realHoldingsSummary.dayPnl < 0 ? "tone-down" : ""}>今日 {maskSensitiveText(`${realHoldingsSummary.dayPnl >= 0 ? "+" : ""}${realHoldingsSummary.dayPnl.toLocaleString("zh-CN", { maximumFractionDigits: 0 })} 元`, privacyMask)}</em>}
                    {realHoldingsSummary.dayPricedCount > 0 && " · "}
                    <em className={realHoldingsSummary.totalPnl > 0 ? "tone-up" : realHoldingsSummary.totalPnl < 0 ? "tone-down" : ""}>浮盈亏 {maskSensitiveText(`${realHoldingsSummary.totalPnl >= 0 ? "+" : ""}${realHoldingsSummary.totalPnl.toLocaleString("zh-CN", { maximumFractionDigits: 0 })} 元`, privacyMask)}</em>
                    {realHoldingsSummary.dayPricedCount === 0 && <> · 持仓 {realHoldingsSummary.count} 只</>}
                  </>
                : `持仓 ${maskSensitiveText(String(realHoldingsSummary.count), privacyMask)} 只 · 点击管理成本与止损`}
            </small>
          </button>
        ) : (
          <button
            type="button"
            className="cockpit-kpi is-interactive"
            onClick={() => onNavigate(favorites.length > 0 ? "favorites" : "holdings")}
            title={favorites.length > 0 ? "进入自选监控管理实时价格预警" : "进入持仓股录入实盘持仓"}
          >
            <span>自选与实时盯盘 <ArrowUpRight size={12} /></span>
            <strong>{maskSensitiveText(`${favorites.length} 只自选`, privacyMask)}</strong>
            <small>
              {enabledMonitorCount > 0
                ? `盯盘中 ${enabledMonitorCount} 只 · 触发预警 ${stockMonitors.alerts.length} 条`
                : favorites.length > 0
                  ? "点击为自选开启价格盯盘"
                  : "点击录入实盘持仓或添加自选"}
            </small>
          </button>
        )}
      </div>
    </section>
  );
}
