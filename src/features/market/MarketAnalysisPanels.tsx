import type { ComponentType, ReactNode } from "react";
import {
  BarChart3,
  ChevronLeft,
  CircleAlert,
  Database,
  ExternalLink,
  Layers3,
  LoaderCircle,
  Newspaper,
  RefreshCw,
  ShieldAlert,
  Zap
} from "lucide-react";
import {
  EmptyInline,
  ErrorState,
  Fact,
  LoadingState,
  Metric,
  PageHeading,
  PanelTitle,
  ReturnBar
} from "../../components/terminal/TerminalPrimitives";
import type { BoardStock } from "../../domain/consecutiveBoardGroups";
import { fmt, fmtMoney, subtractNullable } from "../../domain/formatters";
import { inferSecid } from "../../domain/securityIdentifiers";
import { riskProfileLabel } from "../../domain/settings";
import { formatShanghaiDateTime, formatShanghaiTime } from "../../dateUtils";
import { maskSensitiveText } from "../collections/holdingsLedger";
import LimitEcologyPanel from "../dashboard/LimitEcologyPanel";
import LimitUpPool from "../dashboard/LimitUpPool";
import type { LimitUpStock } from "../dashboard/limitUpPoolModel";
import ConsecutiveBoardLadder from "./ConsecutiveBoardLadder";
import type {
  AnalysisAnnouncement,
  AnalysisDataFederation,
  AnalysisExecutionPolicy,
  AnalysisFederationSource,
  AnalysisFirstBoardQuality,
  AnalysisHistoricalStats,
  AnalysisPayload,
  AnalysisTradePlan,
  AnalysisTradeProjection
} from "./analysisTypes";
import { limitPoolProviderLabel } from "./marketLabels";
import { sourceDisplayName, type DashboardPaperSummary, type RiskControlCheckItem } from "./marketWorkspaceModel";
import type { LimitPoolMeta } from "./useMarketWorkspaceFeed";

type AnalysisSector = NonNullable<AnalysisPayload["sector"]>;

export type IconComponent = ComponentType<{ size?: number | string; className?: string }>;

export function MiniBar({ label, value }: { label: string; value: number }) {
  return <div className="mini-bar"><span>{label}<b>{value}</b></span><i><em style={{ width: `${value}%` }} /></i></div>;
}

export function SignalCard({ icon: Icon, label, value, detail, good }: {
  icon: IconComponent;
  label: ReactNode;
  value: ReactNode;
  detail?: ReactNode;
  good?: boolean;
}) {
  return <div className={`panel signal-card ${good ? "positive" : "negative"}`}><div><Icon size={19} /></div><span>{label}</span><strong>{value}</strong><small>{detail}</small></div>;
}

export function Timeline({ daysSince }: { daysSince: number | null }) {
  const nodes = [0, 3, 5, 7, 9];
  return (
    <div className="timeline">
      <div className="timeline-track" />
      {nodes.map((node) => {
        const current = daysSince === node;
        const passed = daysSince !== null && daysSince > node;
        return (
          <div className={`timeline-node ${current ? "current" : ""} ${passed ? "passed" : ""}`} key={node}>
            <span>{passed ? "✓" : node === 0 ? "T" : node}</span>
            <b>{node === 0 ? "涨停日" : `T+${node}`}</b>
            {current && <small>当前</small>}
          </div>
        );
      })}
    </div>
  );
}

export function EmptyState({
  analysisTarget,
  backLabel,
  onBack,
  loading,
  error,
  onRetry
}: {
  analysisTarget: Security | string | null;
  backLabel?: string | undefined;
  onBack?: (() => void) | undefined;
  loading: boolean;
  error: string;
  onRetry: () => void;
}) {
  const targetName = typeof analysisTarget === "string"
    ? analysisTarget
    : analysisTarget?.name || analysisTarget?.code || "所选股票";
  const targetCode = typeof analysisTarget === "string" ? analysisTarget : analysisTarget?.code;
  return (
    <>
      <PageHeading
        eyebrow="SECURITY ANALYSIS"
        title={`个股复盘 · ${targetName}`}
        description={targetCode && targetCode !== targetName ? `正在读取 ${targetCode} 的最新有效数据` : "正在读取最新有效数据"}
        actions={(
          <button type="button" className="secondary-btn analysis-back-btn" onClick={onBack}>
            <ChevronLeft size={17} />
            {backLabel}
          </button>
        )}
      />
      {loading
        ? <LoadingState />
        : error
          ? <ErrorState message={error} onRetry={onRetry} />
          : <EmptyInline text="请选择股票后生成个股复盘。" />}
    </>
  );
}

export function LimitPoolWorkspaceView({
  live,
  loading,
  error,
  discovering,
  onDiscover,
  hasLimitUps,
  normalizedLimitUps,
  limitPoolMeta,
  onOpen,
  onAdd,
  onToggleFavorite,
  onOpenMonitor,
  isFavorite,
  onShowToast
}: {
  live: boolean;
  loading: boolean;
  error: string;
  discovering: boolean;
  onDiscover: () => void;
  hasLimitUps: boolean;
  normalizedLimitUps: Array<LimitUpStock & BoardStock>;
  limitPoolMeta: LimitPoolMeta | null;
  onOpen: (security: Security, queue?: Security[]) => void;
  onAdd: (stock: Security) => void;
  onToggleFavorite?: ((stock: Security) => void) | undefined;
  onOpenMonitor?: ((stock: Security) => void) | undefined;
  isFavorite: (code: string) => boolean;
  onShowToast?: ((message: string) => void) | undefined;
}) {
  return (
    <div className="limit-pool-workspace">
      <PageHeading
        eyebrow="LIMIT-UP RADAR"
        title="涨停池"
        description={limitPoolMeta?.dataDate
          ? `数据日 ${limitPoolMeta.dataDate} · ${limitPoolMeta.count}只 · 最近核对 ${formatShanghaiTime(limitPoolMeta.checkedAt)} · ${limitPoolProviderLabel(limitPoolMeta.providers)}`
          : "每只涨停股同步显示实时行情、封板质量与结构判断；点击“分析”进入完整个股复盘。"}
        actions={<button className="primary-btn" onClick={onDiscover} disabled={discovering} title="强制重新读取涨停池，同时刷新上方涨停生态（龙虎榜、连板天梯、涨停原因等）">{discovering ? <LoaderCircle className="spin" size={17} /> : <RefreshCw size={17} />}刷新涨停池</button>}
      />
      <LimitEcologyPanel onOpen={onOpen} live={live} />
      {hasLimitUps ? (
        <div className="limit-pool-columns">
          <LimitUpPool
            items={normalizedLimitUps}
            meta={limitPoolMeta}
            live={live}
            onOpen={onOpen}
            onAdd={onAdd}
            onToggleFavorite={onToggleFavorite}
            onOpenMonitor={onOpenMonitor}
            isFavorite={isFavorite}
            onShowToast={onShowToast}
          />
          <aside className="limit-ladder-sidebar">
            <ConsecutiveBoardLadder
              rows={normalizedLimitUps}
              onOpen={(stock) => {
                const ladderQueue: Security[] = normalizedLimitUps
                  .filter(r => r.consecutiveBoards >= 2)
                  .sort((l, r) => r.consecutiveBoards - l.consecutiveBoards || String(l.firstSealTime || "99").localeCompare(String(r.firstSealTime || "99")))
                  .map(r => ({ code: r.code, name: r.name, secid: r.secid || inferSecid(r.code), assetType: "stock" }));
                onOpen({ code: String(stock.code || ""), name: String(stock.name || stock.code || ""), secid: String(stock.secid || "") }, ladderQueue);
              }}
            />
          </aside>
        </div>
      ) : <p className="limit-pool-empty" role="status">当日涨停池还没有数据：交易日开盘后自动刷新，也可以点右上角「刷新涨停池」。涨停池和连板梯队有数据后显示在这里。</p>}
      {loading ? <LoadingState /> : error ? <ErrorState message={error} /> : hasLimitUps ? <EmptyInline text="请选择涨停池股票查看详细分析。" /> : null}
    </div>
  );
}

export function ExecutionQuantDetails({
  passedControlsCount,
  riskControlsPass,
  tradePlan,
  tradeProjection,
  executionPolicy,
  executionRiskProfileLabel,
  killReasonsText
}: {
  passedControlsCount: number;
  riskControlsPass: RiskControlCheckItem[];
  tradePlan: AnalysisTradePlan;
  tradeProjection: NonNullable<AnalysisTradeProjection["projection"]>;
  executionPolicy: AnalysisExecutionPolicy;
  executionRiskProfileLabel: string;
  killReasonsText: string;
}) {
  return (
    <details className="mw-secondary-details mw-exec-quant-details">
      <summary>
        展开底层量化风控与概率参数明细（已过 {passedControlsCount} / {riskControlsPass.length} 项门槛 · Kelly / 概率分布 / 账户风控阈值）
      </summary>
      <div className="fact-grid">
        <h4>执行约束</h4>
        {(riskControlsPass || []).map((item) => (
          <Fact key={item.name} label={item.name} value={item.ok ? `✅ ${item.value}` : `❌ ${item.value}`} />
        ))}
      </div>
      <div className="execution-grid">
        <div>
          <h4>仓位与风控</h4>
          <div className="fact-grid">
            <Fact label="最大仓位" value={`${tradePlan.maxPositionPercent ?? "--"}%`} />
            <Fact label="建议仓位" value={`${tradePlan.positionSizePercent ?? "--"}%`} />
            <Fact label="单笔风险占比" value={`${tradePlan.atRiskPercent ?? "--"}%`} />
            <Fact label="止损位" value={tradePlan.stopLossPrice ? fmtMoney(tradePlan.stopLossPrice) : "--"} />
            <Fact label="止盈位" value={tradePlan.takeProfitPrice ? fmtMoney(tradePlan.takeProfitPrice) : "--"} />
            <Fact label="止损距离" value={tradePlan.stopLossDistancePercent ? `${fmt(tradePlan.stopLossDistancePercent)}%` : "--"} />
            <Fact label="止盈距离" value={tradePlan.takeProfitDistancePercent ? `${fmt(tradePlan.takeProfitDistancePercent)}%` : "--"} />
            <Fact label="风险收益比" value={tradePlan.riskReward == null ? "--" : String(tradePlan.riskReward)} />
            <Fact label="Kelly系数" value={tradePlan.halfKellyFraction !== undefined ? fmt(tradePlan.halfKellyFraction) : "--"} />
            <Fact label="Kelly仓位建议" value={tradePlan.kellyPositionPercent !== undefined ? `${fmt(tradePlan.kellyPositionPercent)}%` : "--"} />
            <Fact label="Kill 开关" value={tradePlan.killSwitchTriggered ? "触发" : "未触发"} />
            <Fact label="Kill原因" value={killReasonsText || "--"} />
          </div>
        </div>
        <div>
          <h4>收益与概率</h4>
          <div className="fact-grid">
            <Fact label="目标策略" value={tradeProjection.strategyLabel || "--"} />
            <Fact label="预期回报" value={tradeProjection.expectedReturnPercent !== undefined ? `${fmt(tradeProjection.expectedReturnPercent)}%` : "--"} />
            <Fact label="净收益率" value={tradeProjection.projectedNetEdge !== undefined ? `${fmt(tradeProjection.projectedNetEdge)}%` : "--"} />
            <Fact label="期望值" value={tradeProjection.expectancyPoints !== undefined ? `${fmt(tradeProjection.expectancyPoints)}` : "--"} />
            <Fact label="预期成交率" value={tradeProjection.executionFillRatePercent !== undefined ? `${fmt(tradeProjection.executionFillRatePercent)}%` : "--"} />
            <Fact label="风控安全系数" value={tradeProjection.rrSafety !== undefined ? `${fmt(tradeProjection.rrSafety)}` : "--"} />
            <Fact label="TP概率" value={tradeProjection.probabilityTakeProfit !== undefined ? `${fmt(tradeProjection.probabilityTakeProfit)}%` : "--"} />
            <Fact label="SL概率" value={tradeProjection.probabilityStopLoss !== undefined ? `${fmt(tradeProjection.probabilityStopLoss)}%` : "--"} />
            <Fact label="超时概率" value={tradeProjection.probabilityTimeExit !== undefined ? `${fmt(tradeProjection.probabilityTimeExit)}%` : "--"} />
            <Fact label="Kelly仓位" value={tradeProjection.kellyPositionPercent !== undefined ? `${fmt(tradeProjection.kellyPositionPercent)}%` : "--"} />
            <Fact label="半Kelly" value={tradeProjection.kellyHalfFraction !== undefined ? fmt(tradeProjection.kellyHalfFraction) : "--"} />
            <Fact label="预计持仓期" value={`${tradeProjection.estimatedHoldingBars ?? 0} 根`} />
          </div>
        </div>
        <div>
          <h4>约束与执行开关</h4>
          <div className="fact-grid">
            <Fact label="风险档位" value={executionRiskProfileLabel} />
            <Fact label="日内风险上限" value={`${executionPolicy.maxDailyRiskPercent ?? "--"}%`} />
            <Fact label="最大持仓窗口" value={`${executionPolicy.maxHoldingBars ?? "--"} 根`} />
            <Fact label="单笔滑点+佣金" value={tradePlan.projectedCommissionPercent !== undefined ? `${tradePlan.projectedCommissionPercent}%` : "--"} />
            <Fact label="最小成交率" value={`${executionPolicy.minExecutionRatePercent ?? "--"}%`} />
            <Fact label="最大持仓数" value={`${executionPolicy.maxOpenPositions ?? "--"} 只`} />
            <Fact label="追踪止损" value={`${executionPolicy.trailingStopPercent ?? "--"}%`} />
            <Fact label="时间衰减" value={executionPolicy.timeDecayPerBarPercent !== undefined ? `${executionPolicy.timeDecayPerBarPercent}%` : "--"} />
            <Fact label="连续亏损停手" value={`${executionPolicy.maxConsecutiveLossesForStop ?? "--"} 笔`} />
            <Fact label="减仓步幅" value={`${executionPolicy.lossStreakStepPercent ?? "--"}% / 笔`} />
            <Fact label="组合仓位上限" value={`${executionPolicy.maxPortfolioRiskPercent ?? "--"}%`} />
            <Fact label="行业仓位上限" value={`${executionPolicy.maxSectorExposurePercent ?? "--"}%`} />
          </div>
        </div>
      </div>
    </details>
  );
}

export function PaperSimulationGovernanceSummary({
  paperSummary,
  settings,
  privacyMask
}: {
  paperSummary: DashboardPaperSummary;
  settings: Settings;
  privacyMask: boolean;
}) {
  return (
    <>
      <div className={`paper-governance-card ${paperSummary.strategyGovernance.stage}`}>
        <div className="paper-governance-head">
          <div>
            <strong>策略生命周期：{paperSummary.strategyGovernance.status}</strong>
            <small>
              当前档位 {riskProfileLabel(settings.riskProfile)} ·
              策略仓位系数 {Math.round(paperSummary.strategyGovernance.positionMultiplier * 100)}%
            </small>
          </div>
          <span className={`history-state ${
            paperSummary.strategyGovernance.stage === "promoted" ? "ok" :
              paperSummary.strategyGovernance.stage === "candidate" ? "wait" : "bad"
          }`}>
            {paperSummary.strategyGovernance.canPromoteToLive ? "可晋级" : paperSummary.strategyGovernance.stage.toUpperCase()}
          </span>
        </div>
        <div className="paper-governance-progress">
          <div>
            <span>验证进度</span>
            <b>{paperSummary.strategyGovernance.tradeCount}/{paperSummary.strategyGovernance.minimumPromotionTrades} 笔</b>
          </div>
          <em>
            <i style={{
              width: `${Math.min(
                100,
                paperSummary.strategyGovernance.tradeCount /
                  paperSummary.strategyGovernance.minimumPromotionTrades * 100
              )}%`
            }} />
          </em>
        </div>
        <div className="paper-governance-metrics">
          <div><span>资格评分</span><b>{paperSummary.strategyGovernance.score}</b></div>
          <div><span>当前策略胜率</span><b>{fmt(paperSummary.strategyGovernance.winRate)}%</b></div>
          <div>
            <span>盈利因子</span>
            <b>{Number.isFinite(paperSummary.strategyGovernance.profitFactor) ? fmt(paperSummary.strategyGovernance.profitFactor) : "∞"}</b>
          </div>
          <div><span>策略最大回撤</span><b>{fmt(paperSummary.strategyGovernance.maxDrawdownPercent)}%</b></div>
          <div><span>平均模拟成交率</span><b>{fmt(paperSummary.strategyGovernance.averageExecutionFillRatePercent)}%</b></div>
          <div><span>最近10笔盈亏</span><b>{fmtMoney(paperSummary.strategyGovernance.recentTenPnl)}</b></div>
        </div>
        <small className="paper-governance-reasons">
          {paperSummary.strategyGovernance.reasons.slice(0, 3).join("；")}
          {paperSummary.strategyGovernance.suspendedUntil
            ? `；暂停至 ${formatShanghaiDateTime(paperSummary.strategyGovernance.suspendedUntil)}`
            : ""}
        </small>
      </div>
      <div className="fact-grid paper-summary-grid">
        <Fact label="账户总资金" value={maskSensitiveText(fmtMoney(paperSummary.equity), privacyMask)} />
        <Fact label="可用资金" value={maskSensitiveText(fmtMoney(paperSummary.normalized.cash), privacyMask)} />
        <Fact label="持仓市值" value={maskSensitiveText(fmtMoney(paperSummary.openValue), privacyMask)} />
        <Fact label="组合占用" value={`${fmt(paperSummary.portfolioRiskPercent)}% / ${paperSummary.maxPortfolioRiskPercent}%`} />
        <Fact label="行业集中度（当前）" value={paperSummary.currentSectorName ? `${paperSummary.currentSectorName} ${paperSummary.currentSectorExposurePercent.toFixed(1)}% / ${paperSummary.maxSectorExposurePercent}%` : "--"} />
        <Fact label="日内风险占用" value={`${(paperSummary.lossPressureRatio * 100).toFixed(2)}% / ${paperSummary.dailyLossLimit > 0 ? "阈值 " + maskSensitiveText(fmt(paperSummary.dailyLossLimit), privacyMask) : "未启用"}`} />
        <Fact label="已实现盈亏" value={maskSensitiveText(fmt(paperSummary.cumulativeRealizedPnl), privacyMask)} />
        <Fact label="累计回报" value={`${fmt(paperSummary.cumulativeReturnPercent)}%（${maskSensitiveText(fmt(paperSummary.cumulativeNetPnl), privacyMask)}）`} />
        <Fact label="持仓未实现盈亏" value={`${maskSensitiveText(fmt(paperSummary.openPnl), privacyMask)}（${fmt(paperSummary.openPnlPercent)}%）`} />
        <Fact label="今日已实现盈亏" value={maskSensitiveText(fmt(paperSummary.normalized.dailyRealizedPnl), privacyMask)} />
        <Fact label="日内交易" value={`${paperSummary.dailyTradeSignal.todayTradeCount}/${paperSummary.dailyTradeSignal.maxDailyTrades}`} />
        <Fact label="今日胜率" value={paperSummary.dailyTradeSignal.todayClosedCount > 0 ? `${fmt(paperSummary.dailyTradeSignal.todayWinRate)}%` : "--"} />
        <Fact label="交易质量阈值" value={`胜率 ${fmt(paperSummary.dailyTradeSignal.todayClosedCount > 0 ? paperSummary.dailyTradeSignal.todayWinRate : 0)}% / RR ${fmt(settings.minPaperRiskRewardRatio ?? 1.15)}`} />
        <Fact label="盈亏比" value={paperSummary.profitFactor === Number.POSITIVE_INFINITY ? "∞" : fmt(paperSummary.profitFactor)} />
        <Fact label="平均持仓时长" value={`${paperSummary.avgHoldingBars.toFixed(1)} 根`} />
        <Fact label="最大回撤" value={`${fmt(paperSummary.maxDrawdownPercent)}%`} />
        <Fact label="连续亏损（当日）" value={`${paperSummary.lossStreakConsecutive || 0} 笔`} />
        <Fact label="减仓系数" value={paperSummary.lossStreakMultiplier !== undefined ? `${fmt(paperSummary.lossStreakMultiplier * 100)}%` : "--"} />
        <Fact label="连续亏损停手" value={paperSummary.lossStreakBlocked ? "是" : "否"} />
        <Fact label="历史胜率" value={paperSummary.closedCount ? `${fmt(paperSummary.winRate)}%` : "--"} />
        <Fact label="日内风险上限" value={paperSummary.dailyLossLimit > 0 ? `${fmt(paperSummary.dailyLossLimit)} 元` : "未启用"} />
        <Fact label="今天是否熔断" value={paperSummary.dailyStopped ? "是" : "否"} />
      </div>
    </>
  );
}

export function SectorAndAnnouncementsSection({
  sector,
  announcements,
  quoteCode
}: {
  sector: AnalysisSector | null;
  announcements: AnalysisAnnouncement[];
  quoteCode?: string | undefined;
}) {
  return (
    <section className="content-grid lower">
      <div className="panel sector-panel">
        <PanelTitle
          title="板块强度"
          subtitle="1 / 3 / 5 日滚动"
          icon={Layers3}
          badge={sector?.state || "暂无数据"}
        />
        {sector ? (
          <>
            <div className="sector-head">
              <div><span>{sector.name}</span><strong>{sector.score ?? "--"}</strong><small>{sector.score == null ? " 评分暂停" : "/ 100"}</small></div>
              <div className="sector-rank">{sector.state}</div>
            </div>
            <div className="return-bars">
              <ReturnBar label="1日超额" value={subtractNullable(sector.returns?.r1 ?? null, sector.benchmarkReturns?.r1 ?? null)} />
              <ReturnBar label="3日超额" value={subtractNullable(sector.returns?.r3 ?? null, sector.benchmarkReturns?.r3 ?? null)} />
              <ReturnBar label="5日超额" value={subtractNullable(sector.returns?.r5 ?? null, sector.benchmarkReturns?.r5 ?? null)} />
            </div>
            <div className="sector-stats">
              <Metric label="上涨广度" value={sector.breadth == null ? "--" : `${fmt(sector.breadth * 100, 0)}%`} />
              <Metric label="涨停家数" value={String(sector.limitUps ?? "--")} tone="red" />
              <Metric label="成交热度" value={sector.amountHeat == null ? "--" : `${fmt(sector.amountHeat)}x`} />
              <Metric label="5日持续" value={sector.persistence == null ? "--" : `${fmt(sector.persistence * 100, 0)}%`} />
            </div>
          </>
        ) : <EmptyInline text="板块数据暂不可用" />}
      </div>

      <div className="panel news-panel">
        <PanelTitle title="最新公告" subtitle="信息驱动 · 原始披露" icon={Newspaper} badge={`${announcements.length} 条`} />
        {announcements.slice(0, 4).map((item) => {
          const artCode = String(item.art_code || "").trim();
          const canOpen = Boolean(quoteCode && artCode);
          return (
            <button
              type="button"
              className="news-item"
              key={String(item.art_code || item.title || "")}
              disabled={!canOpen}
              onClick={() => {
                if (!quoteCode || !artCode) return;
                void Promise.resolve(
                  window.stockApi?.openExternal?.(`https://data.eastmoney.com/notices/detail/${encodeURIComponent(quoteCode)}/${encodeURIComponent(artCode)}.html`)
                ).catch(() => {});
              }}
            >
              <span className={`news-score ${item.direction}`}>{item.score}</span>
              <span className="news-copy"><b>{item.title}</b><small>{item.category} · {item.display_time?.slice(0, 16)}</small></span>
              <ExternalLink size={15} />
            </button>
          );
        })}
        {!announcements.length && <EmptyInline text="暂无公告" />}
      </div>
    </section>
  );
}

export function MarketDataStatusPanel({
  federation,
  actualProvider,
  updatedAt
}: {
  federation?: AnalysisDataFederation | undefined;
  actualProvider: string;
  updatedAt: string;
}) {
  const sourceRows: AnalysisFederationSource[] = Array.isArray(federation?.sources) ? federation.sources : [];
  const byId = new Map<string, AnalysisFederationSource>(sourceRows.map((source) => [String(source?.id || ""), source]));
  const lines: AnalysisFederationSource[] = ["ths", "eastmoney", "tencent"].map((id) => byId.get(id) || { id, enabled: false, ok: null });
  const spreadPct = Number(federation?.spreadPct);
  const realtimeCount = Number(federation?.realtimeCount);
  const status = String(federation?.status || "等待校验");
  const needsReview = status.includes("需复核") || (Number.isFinite(spreadPct) && spreadPct > 0.2);
  const isConsistent = !needsReview && Number.isFinite(realtimeCount) && realtimeCount >= 2 && Number.isFinite(spreadPct) && spreadPct <= 0.05;
  const updateTime = formatShanghaiTime(updatedAt);
  const activeProvider = sourceDisplayName({ id: actualProvider });
  return (
    <details
      className={`panel mw-secondary-details mw-federation-details market-data-status ${needsReview ? "review" : isConsistent ? "consistent" : "limited"}`}
      open={needsReview || undefined}
    >
      <summary className="mw-federation-summary">
        <span className="mw-federation-summary-main">
          <Database size={14} />
          <b>行情源校验</b>
          <span>
            {activeProvider} · {Number.isFinite(realtimeCount) ? `${realtimeCount} 路实时` : "主源报价"}
            {Number.isFinite(spreadPct) ? ` · 价差 ${spreadPct.toFixed(3)}%` : ""} · {updateTime} 更新
          </span>
        </span>
        <em className="mw-federation-badge">{needsReview ? "需人工复核" : isConsistent ? "多源一致" : status}</em>
      </summary>
      <div className="mw-federation-body">
        <div className="market-data-metrics">
          <div><span>当前报价</span><b>{activeProvider}</b><small>{updateTime} 更新</small></div>
          <div><span>实时可用</span><b>{Number.isFinite(realtimeCount) ? `${realtimeCount} 路` : "--"}</b><small>三线并行校验</small></div>
          <div><span>多源价差</span><b>{Number.isFinite(spreadPct) ? `${spreadPct.toFixed(3)}%` : "--"}</b><small>{needsReview ? "超过阈值，已禁止纸面执行" : "不以均价替换主报价"}</small></div>
          <div><span>一致性价格</span><b>{Number(federation?.consensusPrice) > 0 ? fmt(federation?.consensusPrice) : "--"}</b><small>仅用于交叉核验</small></div>
        </div>
        <div className="market-data-sources">
          {lines.map((source) => {
            const ok = source?.ok === true;
            const disabled = source?.enabled === false;
            const label = ok ? "已校验" : disabled ? "未配置" : "不可用";
            return (
              <div className={`market-data-source ${ok ? "ok" : disabled ? "disabled" : "fail"}`} key={source.id}>
                <span>{sourceDisplayName(source)}</span>
                <b>{ok && Number(source.latest) > 0 ? fmt(source.latest) : "--"}</b>
                <small>{source?.role || label} · {label}{Number.isFinite(Number(source?.latencyMs)) ? ` · ${Math.round(Number(source.latencyMs))}ms` : ""}</small>
              </div>
            );
          })}
        </div>
        {federation?.note && <p className="market-data-note"><CircleAlert size={15} />{federation.note}</p>}
      </div>
    </details>
  );
}

export function FirstBoardQualityPanel({ quality }: { quality?: AnalysisFirstBoardQuality | null | undefined }) {
  if (!quality) return null;
  return (
    <section className="panel first-board-panel">
      <PanelTitle
        title="首板质量"
        subtitle="首次封板、开板次数、封单、换手和位置综合评分"
        icon={Zap}
        badge={!quality.available
          ? "数据待补"
          : quality.dataComplete === false
            ? "字段缺失 · 暂停评分"
            : `${quality.score} 分 · ${quality.grade}级`}
      />
      {!quality.available ? (
        <EmptyInline text={quality.summary || "涨停专题字段暂不可用"} />
      ) : (
        <>
          <div className="first-board-summary">
            <div className={`quality-score ${quality.matched ? "good" : "warn"}`}>
              <strong>{quality.dataComplete === false ? "--" : quality.score}</strong><span>/ 100</span><b>{quality.summary}</b>
            </div>
            <div className="quality-keyfacts">
              <Fact label="首次封板" value={quality.firstSealTime || "--"} />
              <Fact label="最后封板" value={quality.lastSealTime || "--"} />
              <Fact label="开板次数" value={`${quality.openBoardCount ?? "--"} 次`} />
              <Fact label="涨停换手" value={`${fmt(quality.turnover)}%`} />
              <Fact
                label="封单/流通市值"
                value={quality.sealFloatRatio == null ? "--" : `${fmt(quality.sealFloatRatio * 100)}%`}
              />
              <Fact label="封单金额" value={fmtMoney(quality.sealedAmount)} />
            </div>
          </div>
          <div className="quality-factor-grid">
            {(quality.factors || []).map((factor) => (
              <div className={factor.passed ? "passed" : "missed"} key={factor.id}>
                <span>{factor.label}<b>{factor.value}</b></span>
                <i><em style={{ width: `${factor.maxPoints ? ((factor.points ?? 0) / factor.maxPoints) * 100 : 0}%` }} /></i>
                <small>{factor.points}/{factor.maxPoints}分 · 标准 {factor.threshold}</small>
              </div>
            ))}
          </div>
          {!!quality.risks?.length && (
            <div className="quality-risks"><ShieldAlert size={17} />{quality.risks.map((item: string) => <span key={item}>{item}</span>)}</div>
          )}
        </>
      )}
    </section>
  );
}

export function HistoricalStatsPanel({
  data,
  archive,
  regimeProfile,
  archiveDays = 0,
  onApplyRegimeBacktest
}: {
  data?: AnalysisHistoricalStats | null | undefined;
  archive?: ExternalFactorArchiveSummary | null | undefined;
  regimeProfile?: RegimeWeightProfile | null | undefined;
  archiveDays?: number | undefined;
  onApplyRegimeBacktest?: (() => void) | undefined;
}) {
  if (!data) return null;
  const value = (number: number | null | undefined, suffix = "%") =>
    Number.isFinite(number) ? `${Number(number) >= 0 ? "+" : ""}${fmt(Number(number))}${suffix}` : "--";
  const resolvedRegime = regimeProfile || archive?.regimeAdvice || null;
  const weights = resolvedRegime?.factorWeights;
  return (
    <section className="panel historical-stats-panel">
      <PanelTitle
        title="策略历史统计"
        subtitle={`${data.source} · ${data.range || "历史区间不足"} · ${data.entryRule || "严格按当时数据回测"}`}
        icon={BarChart3}
        badge={`${data.totalEvents || 0} 轮涨停事件`}
      />
      {resolvedRegime && (
        <div className="stats-regime-strip">
          <div className="stats-regime-meta">
            <strong>{resolvedRegime.regimeLabel}</strong>
            <span>外生因子已归档 {archiveDays} 个交易日{archive?.latestDate ? `（最近 ${archive.latestDate}）` : ""}</span>
            {weights && (
              <small>
                自适应权重建议：趋势 {weights.trend}% · 量能 {weights.volume}% · 板块 {weights.sector}% · 情绪 {weights.emotion}% · 防守 {weights.defensive}%
              </small>
            )}
          </div>
          {onApplyRegimeBacktest && (
            <button type="button" className="secondary-btn" onClick={onApplyRegimeBacktest}>
              按当前市场周期带入回测参数
            </button>
          )}
        </div>
      )}
      <div className="stats-warning">
        <CircleAlert size={16} />
        <span>
          当前为该股票历史回放，不是全市场承诺胜率。1/3/5日分别按已结算样本统计。
          {data.benchmarkAvailable ? " 5日超额收益以中证全指同期表现为基准。" : " 当前缺少全A基准序列，暂不显示超额收益。"}
          {Number(data.rawEventCount || 0) > Number(data.totalEvents || 0)
            ? ` 连板已去重：${data.rawEventCount} 个涨停日归并为 ${data.totalEvents} 轮。`
            : ""}
          {data.untradeableCount ? ` 已剔除 ${data.untradeableCount} 个次日一字涨停不可成交节点。` : ""}
        </span>
      </div>
      <div className="strategy-stats-table">
        <div className="strategy-stat-row stat-head">
          <span>策略</span><span>结算样本</span><span>次日胜率</span><span>3日胜率</span><span>5日胜率</span><span>5日均值/超额</span><span>最差回撤</span><span>置信度</span>
        </div>
        {(data.stats || []).map((item) => (
          <div className={`strategy-stat-row ${item.available ? "" : "unavailable"}`} key={item.id}>
            <span><b>{item.label}</b><small>{item.unavailableReason || item.confidenceNote}</small></span>
            <span className="sample-breakdown">
              <b>{item.sampleCount}</b>
              <small>1日 {item.n1 ?? 0} · 3日 {item.n3 ?? 0} · 5日 {item.n5 ?? 0}</small>
            </span>
            <span>{Number.isFinite(item.winRate1) ? `${fmt(item.winRate1, 1)}%` : "--"}</span>
            <span>{Number.isFinite(item.winRate3) ? `${fmt(item.winRate3, 1)}%` : "--"}</span>
            <span className="win-interval">
              {Number.isFinite(item.winRate5) ? `${fmt(item.winRate5, 1)}%` : "--"}
              {Array.isArray(item.winRate5Interval) && (
                <small>95%区间 {fmt(item.winRate5Interval[0], 0)}–{fmt(item.winRate5Interval[1], 0)}%</small>
              )}
            </span>
            <span className={`return-breakdown ${(item.average5 ?? 0) >= 0 ? "red" : "green"}`}>
              {value(item.average5)}
              {Number.isFinite(item.averageExcess5) && (
                <small>全A超额 {value(item.averageExcess5)}</small>
              )}
            </span>
            <span className="green">{value(item.worstMdd5)}</span>
            <span><em className={`confidence ${item.confidence}`}>{item.confidence}</em></span>
          </div>
        ))}
      </div>
      <div className="node-stat-grid">
        {(data.nodeStats || []).map((item) => (
          <div key={item.node}>
            <span>{item.node}</span><b>{item.sampleCount} 触发 / {item.n5 ?? 0} 结算</b>
            <small>
              5日胜率 {Number.isFinite(item.winRate5) ? `${fmt(item.winRate5, 1)}%` : "--"}
              {" · "}均值 {value(item.average5)}
              {Number.isFinite(item.averageExcess5) ? ` · 超额 ${value(item.averageExcess5)}` : ""}
            </small>
            <em>{item.confidence}</em>
          </div>
        ))}
      </div>
    </section>
  );
}
