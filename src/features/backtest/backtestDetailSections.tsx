import { CheckCircle2, CircleDot, Database, LineChart, LoaderCircle, Target } from "lucide-react";
import type { ReactElement } from "react";
import { PanelTitle } from "../../components/terminal/TerminalPrimitives";
import { formatShanghaiDateTime } from "../../dateUtils";
import { executionStatusLabel, tradeSignalLabel } from "../../domain/executionLabels";
import type { BacktestExecutionReadiness } from "../../domain/executionReadiness";
import { fmt } from "../../domain/formatters";
import { clampNumber, riskProfileLabel } from "../../domain/settings";
import { navigateToStrategySignals } from "../strategy-selection/selectionReportStore";
import { overfitRiskLabel } from "./backtestLabels";
import {
  normalizeBacktestStrategyIds,
  summarizeBacktestRecord,
  type BacktestOutcome
} from "./backtestModel";
import type {
  BacktestDraft,
  BacktestExecutionPlan,
  BacktestHistoryRecord,
  BacktestPrimitiveMap,
  BacktestProfileComparisonItem,
  BacktestProfileComparisonReport,
  BacktestRawResult,
  BacktestStrategyProfile,
  BacktestViewProps,
  StrategyBacktestRequest
} from "./backtestTypes";

/** 已验证策略的回测口径：一套时用策略本名，多套时是「任一 / 至少 N 套命中」的投票组合。 */
export function buildVerifiedStrategyContext(
  strategyIds: string[],
  minimumVotes: number,
  nameById: ReadonlyMap<string, string>
): StrategyBacktestRequest | null {
  const ids = normalizeBacktestStrategyIds(strategyIds);
  if (!ids.length) return null;
  return {
    source: "single_strategy",
    strategyEngine: "verified-signal-v2",
    strategyId: ids.length > 1 ? "custom_strategy_vote" : String(ids[0]),
    strategyName: ids.length > 1 ? `多策略组合（${ids.length}套）` : String(nameById.get(ids[0]!) || ids[0]),
    strategyVersion: "robust-v2",
    strategyIds: ids,
    minimumVotes: clampNumber(minimumVotes, 1, ids.length, 1)
  };
}

export function buildSortedComparisonRows(
  profileComparisons: BacktestProfileComparisonReport | null,
  profileDiff: NonNullable<BacktestViewProps["profileDiff"]>,
  evaluateBacktestExecutionReadiness: NonNullable<BacktestViewProps["evaluateBacktestExecutionReadiness"]>
): BacktestComparisonRow[] {
  const readinessPriority = (level?: BacktestExecutionReadiness["level"]) =>
    level === "pass" ? 3 : level === "wait" ? 2 : level === "block" ? 1 : 0;
  return [...(profileComparisons?.items || [])]
    .map((item) => {
      const recordMetrics =
        item.record?.metrics && typeof item.record.metrics === "object" ? item.record.metrics : null;
      const readiness = item.record
        ? evaluateBacktestExecutionReadiness(
            recordMetrics,
            profileDiff(item.record.strategyProfile),
            item.record.rawResult?.tradeExecutionReadiness || item.record.rawResult?.executionReadiness
          )
        : null;
      const rawEdge = recordMetrics?.projectedNetEdge;
      const projectedNetEdge =
        rawEdge !== null && rawEdge !== undefined && rawEdge !== "" && Number.isFinite(Number(rawEdge))
          ? Number(rawEdge)
          : Number.NEGATIVE_INFINITY;
      return {
        ...item,
        readiness,
        projectedNetEdge
      };
    })
    .sort((left, right) => {
      if (left.loading !== right.loading) return left.loading ? 1 : -1;
      const readinessDiff =
        readinessPriority(right.readiness?.level) - readinessPriority(left.readiness?.level);
      if (readinessDiff) return readinessDiff;
      if (Boolean(left.record?.accepted) !== Boolean(right.record?.accepted)) {
        return left.record?.accepted ? -1 : 1;
      }
      return right.projectedNetEdge - left.projectedNetEdge;
    });
}

export function validateSingleBacktestRunFields(
  startDate: string,
  customEntryPrice: number | null,
  customEntryPriceInput: string,
  maxDate: string
): { startDate?: string; customEntryPrice?: string } {
  const errors: { startDate?: string; customEntryPrice?: string } = {};
  const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(startDate) ? new Date(`${startDate}T00:00:00Z`) : null;
  if (!parsedDate || !Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== startDate) {
    errors.startDate = "请选择有效的开始日期";
  } else if (startDate < "2010-01-01" || startDate > maxDate) {
    errors.startDate = `开始日期须在2010-01-01至${maxDate}之间`;
  }
  const priceText = customEntryPriceInput.trim();
  const isDecimalPrice = /^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(priceText);
  if (
    customEntryPrice !== null &&
    (!isDecimalPrice ||
      !Number.isFinite(customEntryPrice) ||
      customEntryPrice < 0.001 ||
      customEntryPrice > 1_000_000)
  ) {
    errors.customEntryPrice = "自定义买入价须在0.001至1000000元之间，或留空使用历史次日开盘价";
  }
  return errors;
}

export function formatBacktestCell(value: unknown, digits = 2): string {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return "--";
  const number = Number(value);
  return Number.isFinite(number) ? number.toFixed(digits) : "--";
}

export type BacktestComparisonRow = BacktestProfileComparisonItem & {
  readiness: BacktestExecutionReadiness | null;
  projectedNetEdge: number;
};

export function renderBacktestStrategyBreakdown({
  strategyBreakdown,
  loading,
  comparisonRunning,
  onRerunSingleStrategy
}: {
  strategyBreakdown: Array<BacktestPrimitiveMap>;
  loading: boolean;
  comparisonRunning: boolean;
  onRerunSingleStrategy: (strategyId: string) => void;
}): ReactElement | null {
  if (strategyBreakdown.length <= 1) return null;
  return (
    <div className="backtest-strategy-breakdown" data-backtest-strategy-breakdown>
      <div className="backtest-trade-ledger-head">
        <div>
          <strong>各策略独立收益对比</strong>
          <small>每套策略单独运行，便于判断是哪一套策略贡献或拖累收益；下方逐笔账本是按所设票数形成的组合结果。</small>
        </div>
        <em>{strategyBreakdown.length} 套</em>
      </div>
      <div className="backtest-trade-table-wrap">
        <table className="backtest-trade-table backtest-strategy-table">
          <thead>
            <tr><th>策略</th><th>完成交易</th><th>盈利 / 亏损</th><th>胜率</th><th>累计净收益</th><th>累计盈亏</th><th>最大回撤</th></tr>
          </thead>
          <tbody>
            {strategyBreakdown.map((item) => {
              const itemId = String(item.strategyId || "");
              const itemName = String(item.strategyName || itemId);
              return (
                <tr key={itemId}>
                  <td>
                    <div className="backtest-breakdown-strategy">
                      <b>{itemName}</b>
                      <div className="backtest-breakdown-actions">
                        <button
                          type="button"
                          className="table-action"
                          disabled={loading || comparisonRunning}
                          title={`只保留「${itemName}」重新运行单股回测`}
                          onClick={() => onRerunSingleStrategy(itemId)}
                        >
                          仅测此套
                        </button>
                        <button
                          type="button"
                          className="table-action"
                          title={`跳转到策略选股查看「${itemName}」今日选出的股票`}
                          onClick={() => navigateToStrategySignals(itemId)}
                        >
                          看选股
                        </button>
                      </div>
                    </div>
                  </td>
                  <td>{String(item.tradeCount ?? 0)} 笔</td>
                  <td>{String(item.profitableTrades ?? 0)} / {String(item.losingTrades ?? 0)}</td>
                  <td>{formatBacktestCell(item.winRatePercent)}%</td>
                  <td className={Number(item.totalNetReturnPercent) >= 0 ? "red" : "green"}>{formatBacktestCell(item.totalNetReturnPercent)}%</td>
                  <td className={Number(item.totalProfitAmount) >= 0 ? "red" : "green"}>{fmt(typeof item.totalProfitAmount === "number" ? item.totalProfitAmount : null)}</td>
                  <td className="green">{formatBacktestCell(item.maxDrawdownPercent)}%</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function renderBacktestTradeLedger({
  entryPriceMode,
  tradeLedger,
  tradeLedgerPage,
  onPageChange,
  verifiedStrategyNameById
}: {
  entryPriceMode?: string | undefined;
  tradeLedger: Array<Record<string, unknown>>;
  tradeLedgerPage: number;
  onPageChange: (nextPage: number) => void;
  verifiedStrategyNameById: ReadonlyMap<string, string>;
}): ReactElement {
  const pageSize = 100;
  const totalPages = Math.max(1, Math.ceil(tradeLedger.length / pageSize));
  const safePage = Math.min(tradeLedgerPage, totalPages);
  const visibleTrades = tradeLedger.slice((safePage - 1) * pageSize, safePage * pageSize);

  return (
    <div className="backtest-trade-ledger" data-backtest-trade-ledger>
      <div className="backtest-trade-ledger-head">
        <div>
          <strong>组合逐笔买卖与收益</strong>
          <small>
            {entryPriceMode === "custom_limit_price"
              ? "策略命中后，下一交易日触达自定义买入价才成交"
              : "策略命中后下一交易日开盘买入"}
            ；固定持有五个交易日卖出，收益已扣除佣金与滑点。
          </small>
        </div>
        <em>{tradeLedger.length} 笔</em>
      </div>
      {tradeLedger.length ? (
        <>
          <div className="backtest-trade-table-wrap">
            <table className="backtest-trade-table">
              <thead>
                <tr><th>序号</th><th>命中策略</th><th>信号日</th><th>买入日 / 价</th><th>卖出日 / 价</th><th>单笔净收益</th><th>单笔盈亏</th><th>累计收益</th></tr>
              </thead>
              <tbody>
                {visibleTrades.map((trade) => (
                  <tr key={`${String(trade.sequence)}-${String(trade.signalDate)}-${String(trade.entryDate)}`}>
                    <td>{String(trade.sequence ?? "")}</td>
                    <td>
                      {(Array.isArray(trade.strategyIds) ? (trade.strategyIds as string[]) : [])
                        .slice(0, 2)
                        .map((id: string) => verifiedStrategyNameById.get(id) || id)
                        .join("、") || "组合信号"}
                      {Array.isArray(trade.strategyIds) && trade.strategyIds.length > 2
                        ? <small>+{trade.strategyIds.length - 2} 套</small>
                        : null}
                    </td>
                    <td>{String(trade.signalDate ?? "")}</td>
                    <td>{String(trade.entryDate ?? "")}<small>{formatBacktestCell(trade.entryPrice, 3)}</small></td>
                    <td>{String(trade.exitDate ?? "")}<small>{formatBacktestCell(trade.exitPrice, 3)}</small></td>
                    <td className={Number(trade.netReturnPercent) >= 0 ? "red" : "green"}>{formatBacktestCell(trade.netReturnPercent)}%</td>
                    <td className={Number(trade.profitAmount) >= 0 ? "red" : "green"}>{fmt(typeof trade.profitAmount === "number" ? trade.profitAmount : null)}</td>
                    <td className={Number(trade.cumulativeReturnPercent) >= 0 ? "red" : "green"}>{formatBacktestCell(trade.cumulativeReturnPercent)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {totalPages > 1 && (
            <nav className="pbt-signal-pager" aria-label="逐笔买卖分页">
              <button
                type="button"
                onClick={() => onPageChange(Math.max(1, safePage - 1))}
                disabled={safePage <= 1}
                aria-label="上一页逐笔买卖"
              >上一页</button>
              <span>第 {safePage} / {totalPages} 页，每页 {pageSize} 笔</span>
              <button
                type="button"
                onClick={() => onPageChange(Math.min(totalPages, safePage + 1))}
                disabled={safePage >= totalPages}
                aria-label="下一页逐笔买卖"
              >下一页</button>
            </nav>
          )}
        </>
      ) : (
        <div className="empty-inline">所选策略在这只股票的所选日期范围内没有形成可完成的买卖，累计收益为 0。</div>
      )}
    </div>
  );
}

export function renderBacktestValidationDiagnostics({
  metrics,
  walkForwardValidation,
  executionReadiness,
  executionPlan,
  benchmark,
  historicalSamplePath,
  historicalSamplePoints,
  strategyIds,
  isVerifiedStrategyBacktest,
  profileDiffs
}: {
  metrics: NonNullable<BacktestRawResult["metrics"]>;
  walkForwardValidation: BacktestRawResult["walkForwardValidation"] | null;
  executionReadiness: BacktestExecutionReadiness;
  executionPlan: BacktestExecutionPlan;
  benchmark: BacktestRawResult["benchmarkReturns"] | null;
  historicalSamplePath: BacktestRawResult["historicalSamplePath"] | null;
  historicalSamplePoints: Array<BacktestPrimitiveMap>;
  strategyIds: string[];
  isVerifiedStrategyBacktest: boolean;
  profileDiffs: Array<{ label: string; sourceValue: string; targetValue: string }>;
}): ReactElement {
  return (
    <details className="backtest-diagnostics">
      <summary>专业验证与风控诊断</summary>
      <div className="backtest-diagnostics-body">
        <div className={`qualification-strip ${metrics.accepted ? "qualified" : "waiting"}`}>
          {metrics.accepted ? <CheckCircle2 size={18} /> : <CircleDot size={18} />}
          <div>
            <b>{metrics.accepted ? "回测通过预检" : "回测未通过预检"}</b>
            <small>{metrics.passReason || "参数未满足全部过滤条件"}</small>
          </div>
        </div>
        <div className={`backtest-quality-card walk-forward-card ${walkForwardValidation?.accepted ? "pass" : "block"}`}>
          <div className="execution-readiness-header">
            <strong>滚动样本外验证</strong>
            <span className={`history-state ${walkForwardValidation?.accepted ? "ok" : "bad"}`}>
              {walkForwardValidation?.accepted ? "样本外验证通过" : "样本外验证未通过"}
            </span>
          </div>
          <small>{walkForwardValidation?.reason || "该回测没有可核验的样本外结果，禁止应用到执行策略。"}</small>
          <div className="backtest-walk-forward-metrics">
            <div><span>样本外样本</span><b>{walkForwardValidation?.oosSampleCount ?? "--"}</b></div>
            <div><span>窗口通过率</span><b>{walkForwardValidation ? `${formatBacktestCell(Number(walkForwardValidation.foldPassRate) * 100, 0)}%` : "--"}</b></div>
            <div><span>样本外净边际</span><b>{walkForwardValidation ? `${formatBacktestCell(walkForwardValidation.oosProjectedNetEdge)}%` : "--"}</b></div>
            <div><span>样本外胜率</span><b>{walkForwardValidation ? `${formatBacktestCell(walkForwardValidation.oosWinRate5)}%` : "--"}</b></div>
            <div><span>训练外退化</span><b>{walkForwardValidation ? `${formatBacktestCell(walkForwardValidation.degradationPercent, 0)}%` : "--"}</b></div>
            <div><span>过拟合风险</span><b>{overfitRiskLabel(walkForwardValidation?.overfitRisk)}</b></div>
          </div>
          {!!walkForwardValidation?.folds?.length && (
            <div className="backtest-walk-forward-folds">
              {walkForwardValidation.folds.map((fold) => (
                <div key={String(fold.fold)}>
                  <span>窗口 {String(fold.fold)} · {String(fold.testStart || "--")} 至 {String(fold.testEnd || "--")}</span>
                  <b className={fold.accepted ? "red" : "green"}>
                    {fold.accepted ? "通过" : "未通过"} · 净边际 {formatBacktestCell(fold.oosProjectedNetEdge)}%
                  </b>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className={`backtest-quality-card execution-readiness ${executionReadiness.level}`}>
          <div className="execution-readiness-header">
            <strong>执行决策评分</strong>
            <span className={`history-state ${executionReadiness.level === "pass" ? "ok" : executionReadiness.level === "wait" ? "wait" : "bad"}`}>
              {executionStatusLabel(executionReadiness.status)}
            </span>
          </div>
          <small>{executionReadiness.recommendation}</small>
          <div className="execution-score-meter">
            <b>{executionReadiness.score}</b>
            <div className="execution-score-bar"><em style={{ width: `${executionReadiness.score}%` }} /></div>
          </div>
          <div className="execution-reasons">
            {executionReadiness.reasons.slice(0, 2).map((item) => (
              <small key={item}>{item}</small>
            ))}
            {executionReadiness.reasons.length > 2 ? <small>...</small> : null}
          </div>
        </div>
        <div className={`backtest-quality-card backtest-trade-plan ${executionReadiness.level}`}>
          <div className="execution-readiness-header">
            <strong>执行交易计划</strong>
            <span className={`history-state ${executionPlan.canExecute ? "ok" : executionReadiness.level === "wait" ? "wait" : "bad"}`}>
              {executionPlan.canExecute ? "可执行" : "暂停"}
            </span>
          </div>
          <small>基于回测回撤与样本统计的执行参数建议，仅供仿真与风控演练使用。</small>
          <div className="backtest-trade-plan-grid">
            <div className="backtest-kv"><span>建议信号</span><b>{tradeSignalLabel(executionPlan.signal)}</b></div>
            <div className="backtest-kv"><span>建议仓位</span><b>{executionPlan.positionSizePercent}%</b></div>
            <div className="backtest-kv"><span>止损距离</span><b>{executionPlan.stopLossPercent}%</b></div>
            <div className="backtest-kv"><span>止盈距离</span><b>{executionPlan.takeProfitPercent}%</b></div>
            <div className="backtest-kv"><span>风险收益比</span><b>{executionPlan.riskRewardRatio.toFixed(1)}</b></div>
            <div className="backtest-kv"><span>预计持仓期</span><b>{executionPlan.estimatedHoldingBars} 根</b></div>
            <div className="backtest-kv"><span>预期净收益</span><b>{typeof executionPlan.expectedNetEdge === "number" && Number.isFinite(executionPlan.expectedNetEdge) ? `${fmt(executionPlan.expectedNetEdge)}%` : "--"}</b></div>
            <div className="backtest-kv"><span>执行置信度</span><b>{executionPlan.confidence}</b></div>
          </div>
          <div className="execution-reasons">
            {executionPlan.rationale.slice(0, 3).map((item) => (
              <small key={item}>{item}</small>
            ))}
            {executionPlan.rationale.length > 3 ? <small>...</small> : null}
          </div>
        </div>
        <div className="backtest-metric-grid">
          <div className="backtest-kv"><span>总事件</span><b>{formatBacktestCell(metrics.totalSignals)}</b></div>
          <div className="backtest-kv"><span>有效样本</span><b>{formatBacktestCell(metrics.replayableSignals, 0)}</b></div>
          <div className="backtest-kv"><span>平均R5</span><b>{formatBacktestCell(metrics.averageR5)}</b></div>
          <div className="backtest-kv"><span>中位R5</span><b>{formatBacktestCell(metrics.medianR5)}</b></div>
          <div className="backtest-kv"><span>盈亏期望值</span><b>{formatBacktestCell(metrics.expectancy5)}</b></div>
          <div className="backtest-kv"><span>净收益率</span><b>{formatBacktestCell(metrics.projectedNetEdge)}</b></div>
          <div className="backtest-kv"><span>胜率5</span><b>{formatBacktestCell(metrics.winRate5)}</b></div>
          <div className="backtest-kv"><span>最大回撤5</span><b>{formatBacktestCell(metrics.worstMdd5)}</b></div>
          <div className="backtest-kv"><span>基准回测1日</span><b>{formatBacktestCell(benchmark?.r1, 2)}</b></div>
          <div className="backtest-kv"><span>基准回测3日</span><b>{formatBacktestCell(benchmark?.r3, 2)}</b></div>
          <div className="backtest-kv"><span>基准回测5日</span><b>{formatBacktestCell(benchmark?.r5, 2)}</b></div>
          <div className="backtest-kv">
            <span>非重叠结算样本</span>
            <b>{historicalSamplePoints.length ? `${historicalSamplePoints.length} 笔` : "--"}</b>
          </div>
        </div>
        {strategyIds.length > 0 && (
          <div className="backtest-strategy-list">
            <span>执行策略</span>
            <small>{strategyIds.join(" / ")}</small>
          </div>
        )}
        <div className="backtest-strategy-list">
          <span>回测参数对齐</span>
          {isVerifiedStrategyBacktest ? (
            <small>
              策略信号规则采用独立的 robust-v2 命名空间，仅用于本次诊断；
              不会覆盖设置页的分析因子组合。
            </small>
          ) : profileDiffs.length ? (
            <>
              <small>
                当前执行设置与回测快照存在 {profileDiffs.length} 项差异，
                点击“应用到执行策略”可自动对齐关键风控参数
              </small>
              <div className="backtest-diff-list">
                {profileDiffs.slice(0, 3).map((item) => (
                  <small key={item.label}>
                    {item.label}：{item.sourceValue} → {item.targetValue}
                  </small>
                ))}
                {profileDiffs.length > 3 ? <small>...更多参数差异请在历史记录展开查看</small> : null}
              </div>
            </>
          ) : (
            <small>回测快照与当前执行设置一致，可直接沿用</small>
          )}
        </div>
        {historicalSamplePoints.length > 0 && (
          <div className="backtest-summary-card">
            <span>真实历史样本结算轨迹（按入场日顺序，重叠信号不重复计入）</span>
            <small>
              起始资金 {fmt(typeof historicalSamplePath?.startingCapital === "number" ? historicalSamplePath.startingCapital : null)} · 单笔上限 {formatBacktestCell(historicalSamplePath?.positionPercent)}% · 往返成本 {formatBacktestCell(historicalSamplePath?.roundTripCostPercent)}%
            </small>
            <ol>
              {historicalSamplePoints.slice(-10).map((item) => (
                <li key={`${String(item.entryDate)}-${String(item.exitDate)}-${String(item.node)}`}>
                  {String(item.entryDate || "")} → {String(item.exitDate || "")}：净 {formatBacktestCell(item.netReturnPercent)}% · 资金 {fmt(typeof item.capital === "number" ? item.capital : null)}
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    </details>
  );
}

export function renderBacktestProfileComparison({
  profileComparisons,
  comparisonRows,
  comparisonRunning,
  loading,
  resolvingSecurity,
  isVerifiedStrategyBacktest,
  onInvalidateRun,
  onStartComparisons,
  onApplyProfileComparison
}: {
  profileComparisons: BacktestProfileComparisonReport | null;
  comparisonRows: BacktestComparisonRow[];
  comparisonRunning: boolean;
  loading: boolean;
  resolvingSecurity: boolean;
  isVerifiedStrategyBacktest: boolean;
  onInvalidateRun: () => void;
  onStartComparisons: () => void;
  onApplyProfileComparison: (record: BacktestHistoryRecord) => void;
}): ReactElement {
  return (
    <details
      className="backtest-profile-comparison"
      open={comparisonRunning || Boolean(profileComparisons) ? true : undefined}
    >
      <summary>
        <span><strong>三档风险参数对比（可选）</strong><small>展开后比较保守、平衡、激进三档</small></span>
        <em>{profileComparisons ? "已有结果" : "按需展开"}</em>
      </summary>
      <div className="backtest-profile-comparison-body">
        <div className="backtest-profile-comparison-head">
          <div>
            <strong>固定标的与成本，仅切换风险档位</strong>
            <small>通过准入且净边际更高的结果优先；不会改变上方单股回测的策略选择。</small>
          </div>
          {(comparisonRunning || loading) && <button className="secondary-btn" onClick={onInvalidateRun}>取消任务</button>}
          <button
            className="secondary-btn"
            disabled={comparisonRunning || loading || resolvingSecurity}
            onClick={onStartComparisons}
          >
            {comparisonRunning || resolvingSecurity ? <LoaderCircle className="spin" size={16} /> : <LineChart size={16} />}
            {comparisonRunning ? "对比运行中" : resolvingSecurity ? "确认股票" : "运行三档对比"}
          </button>
        </div>
        {!profileComparisons && (
          <div className="empty-inline">运行三档对比后，可在同一组成本与样本约束下选择更合适的执行档位。</div>
        )}
        {!!profileComparisons && (
          <div className="backtest-profile-comparison-list">
            {comparisonRows.map((item) => {
              const record = item.record;
              const rowMetrics = record?.metrics;
              const readiness = item.readiness;
              return (
                <article className="backtest-profile-comparison-row" key={item.profile}>
                  <div className="backtest-profile-comparison-meta">
                    <div>
                      <strong>{riskProfileLabel(item.profile)}</strong>
                      <small>{item.loading ? "正在回放历史样本" : item.error || readiness?.recommendation || "等待结果"}</small>
                    </div>
                    {item.loading ? (
                      <LoaderCircle className="spin" size={16} />
                    ) : (
                      <span className={`history-state ${readiness?.level === "pass" ? "ok" : readiness?.level === "wait" ? "wait" : "bad"}`}>
                        {readiness ? executionStatusLabel(readiness.status) : "回放失败"}
                      </span>
                    )}
                  </div>
                  {record && readiness && (
                    <>
                      <div className="backtest-profile-comparison-metrics">
                        <div><span>净边际</span><b>{formatBacktestCell(rowMetrics?.projectedNetEdge)}%</b></div>
                        <div><span>胜率</span><b>{formatBacktestCell(rowMetrics?.winRate5)}%</b></div>
                        <div><span>最大回撤</span><b>{formatBacktestCell(rowMetrics?.worstMdd5)}%</b></div>
                        <div><span>可回放样本</span><b>{rowMetrics?.replayableSignals ?? "--"}</b></div>
                      </div>
                      <button
                        className="secondary-btn"
                        disabled={readiness.level === "block" || rowMetrics?.walkForwardAccepted === false || isVerifiedStrategyBacktest}
                        title={
                          isVerifiedStrategyBacktest
                            ? "已验证策略规则仅用于本次回放，不写入设置页"
                            : rowMetrics?.walkForwardAccepted === false
                              ? "滚动样本外验证未通过，不能应用该档位参数"
                              : readiness.level === "block"
                                ? readiness.recommendation
                                : "通过执行治理后应用该档位参数"
                        }
                        onClick={() => onApplyProfileComparison(record)}
                      >
                        <Target size={15} />
                        {readiness.level === "wait" ? "审慎应用此档" : "应用此档参数"}
                      </button>
                    </>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </details>
  );
}

export function renderBacktestContextDisclosure({
  sourceLabel,
  securityName,
  securityCode,
  isVerifiedStrategyBacktest,
  strategyTitle,
  effectiveStrategyIdsCount,
  minimumVotes,
  resultProfile,
  startDate,
  effectiveStrategyNames
}: {
  sourceLabel: string;
  securityName: string;
  securityCode: string;
  isVerifiedStrategyBacktest: boolean;
  strategyTitle: string;
  effectiveStrategyIdsCount: number;
  minimumVotes: number;
  resultProfile: BacktestStrategyProfile;
  startDate: string;
  effectiveStrategyNames: string[];
}): ReactElement {
  return (
    <details className="backtest-context-disclosure">
      <summary>本次回放上下文与口径</summary>
      <section className="panel backtest-context-panel">
        <div className="backtest-context-head">
          <div>
            <Target size={18} />
            <span><b>本次回放上下文</b><small>先确认股票和策略口径，再解释回测结果</small></span>
          </div>
          <em>{sourceLabel}</em>
        </div>
        <div className="backtest-context-grid">
          <div>
            <span>回测对象</span>
            <b>{securityName}</b>
            <small>{securityCode}</small>
          </div>
          <div>
            <span>实际策略快照</span>
            <b>{isVerifiedStrategyBacktest ? strategyTitle : `${effectiveStrategyIdsCount} 个执行因子`}</b>
            <small>
              {isVerifiedStrategyBacktest
                ? `${effectiveStrategyIdsCount} 套冻结规则 · 至少 ${minimumVotes} 票`
                : `${riskProfileLabel(resultProfile.riskProfile)} · 风险否决始终启用`}
            </small>
          </div>
          <div>
            <span>验证对象</span>
            <b>单只股票历史事件</b>
            <small>不是全市场横截面策略排名</small>
          </div>
          <div>
            <span>回测区间</span>
            <b>{startDate} 至最新交易日</b>
            <small>起始日前数据只用于指标预热，不计入收益</small>
          </div>
        </div>
        <div className="backtest-context-strategies">
          <span>参与回放</span>
          <div>
            {effectiveStrategyNames.slice(0, 9).map((name) => <em key={name}>{name}</em>)}
            {effectiveStrategyNames.length > 9 && <em>+{effectiveStrategyNames.length - 9}</em>}
            {!effectiveStrategyNames.length && <em className="missing">尚未配置执行因子</em>}
          </div>
        </div>
        <p className="backtest-context-note">
          {isVerifiedStrategyBacktest
            ? `当前回放严格复用策略信号引擎 robust-v2 的 ${effectiveStrategyIdsCount} 套已选规则；同日达到至少 ${minimumVotes} 票才形成组合信号。默认次日开盘入场；填写自定义买入价后，仅在次日价格区间触达时成交。固定持有五日并扣除佣金/滑点，不会污染全局设置。`
            : "当前回放使用设置页保存的执行因子组合与成本参数：普通因子按组合门槛判定，风险否决必须通过。若要比较不同策略谁更优，应使用策略选股页的全市场样本外验证，而不是用单只股票结果代替。"}
        </p>
      </section>
    </details>
  );
}

export function renderBacktestProfitOverview({
  outcome,
  backtestRange,
  resultDraft,
  result,
  profitSummary
}: {
  outcome: BacktestOutcome;
  backtestRange: BacktestRawResult["range"] | null;
  resultDraft: BacktestDraft;
  result: BacktestRawResult;
  profitSummary: BacktestPrimitiveMap | null;
}): ReactElement {
  return (
    <div className={`backtest-profit-overview tone-${outcome.tone}`} data-backtest-profit-overview>
      <div className="backtest-profit-range">
        <span>实际回测区间</span>
        <b>{backtestRange?.signalFrom || resultDraft.startDate} 至 {backtestRange?.signalTo || "最新交易日"}</b>
        <small>
          历史行情 {backtestRange?.historyBars ?? result.lookbackBars ?? "--"} 根 · 起始资金 {fmt(typeof profitSummary?.startingCapital === "number" ? profitSummary.startingCapital : null)} 元 · 单次仓位 {formatBacktestCell(profitSummary?.positionPercent)}% · {result.entryPriceMode === "custom_limit_price" ? `自定义买入价 ${formatBacktestCell(result.customEntryPrice, 3)} 元` : "次日开盘买入"}
        </small>
      </div>
      {outcome.tone !== "empty" && (
        <div className="backtest-profit-grid">
          <div>
            <span>累计净收益</span>
            <b className={Number(profitSummary?.totalNetReturnPercent) >= 0 ? "red" : "green"}>
              {formatBacktestCell(profitSummary?.totalNetReturnPercent)}%
            </b>
          </div>
          <div>
            <span>累计盈亏</span>
            <b className={Number(profitSummary?.totalProfitAmount) >= 0 ? "red" : "green"}>
              {fmt(typeof profitSummary?.totalProfitAmount === "number" ? profitSummary.totalProfitAmount : null)} 元
            </b>
          </div>
          <div><span>完成交易</span><b>{profitSummary?.tradeCount ?? 0} 笔</b></div>
          <div><span>盈利 / 亏损</span><b>{profitSummary?.profitableTrades ?? 0} / {profitSummary?.losingTrades ?? 0}</b></div>
          <div><span>交易胜率</span><b>{formatBacktestCell(profitSummary?.winRatePercent)}%</b></div>
          <div><span>资金最大回撤</span><b className="green">{formatBacktestCell(profitSummary?.maxDrawdownPercent)}%</b></div>
        </div>
      )}
    </div>
  );
}

export function renderBacktestHistoryPanel({
  history,
  emptySampleBadge,
  detailSummaryLabel,
  profileDiff,
  evaluateBacktestExecutionReadiness,
  onLoadHistory,
  onExportHistory,
  onApplyHistory,
  onClearHistory
}: {
  history: BacktestHistoryRecord[];
  emptySampleBadge: string;
  detailSummaryLabel: string;
  profileDiff: NonNullable<BacktestViewProps["profileDiff"]>;
  evaluateBacktestExecutionReadiness: NonNullable<BacktestViewProps["evaluateBacktestExecutionReadiness"]>;
  onLoadHistory: BacktestViewProps["onLoadHistory"];
  onExportHistory: BacktestViewProps["onExportHistory"];
  onApplyHistory: BacktestViewProps["onApplyHistory"];
  onClearHistory: BacktestViewProps["onClearHistory"];
}): ReactElement {
  return (
    <section className="panel backtest-history-panel">
      <PanelTitle
        title="历史回测记录"
        subtitle="本地保存的回测记录，可一键恢复参数并导出"
        icon={Database}
        badge={`${history.length} 条`}
      />
      {!history.length && <div className="empty-inline">暂无历史回测记录，运行一次回测后会自动保存</div>}
      {!!history.length && (
        <div className="backtest-history-list">
          {history.map((record) => {
            const recordIsVerified = record.rawResult?.strategyEngine === "verified-signal-v2";
            const recordReadiness = evaluateBacktestExecutionReadiness(
              record.metrics && typeof record.metrics === "object" ? record.metrics : null,
              profileDiff(record.strategyProfile),
              record.rawResult?.tradeExecutionReadiness || record.rawResult?.executionReadiness
            );
            const recordSummary = summarizeBacktestRecord(record);
            const recordTrades =
              recordSummary.tradeCount ??
              (typeof record.metrics?.replayableSignals === "number" ? record.metrics.replayableSignals : null);
            return (
              <article key={record.id} className="backtest-history-item">
                <div className="backtest-history-meta">
                  <div>
                    <b>{record.securityName || record.securityCode || "--"}</b>
                    <small>{record.securityCode || "--"} · {formatShanghaiDateTime(record.createdAt)}</small>
                  </div>
                  <span className={`history-state ${recordSummary.tone === "empty" ? "wait" : record.accepted ? "ok" : "bad"}`}>
                    {recordSummary.tone === "empty" ? emptySampleBadge : record.accepted ? "预检通过" : "预检未通过"}
                  </span>
                </div>
                <div className="backtest-history-stats">
                  <div><span>完成交易</span><b>{recordTrades ?? "--"} 笔</b></div>
                  <div><span>胜率</span><b>{recordSummary.winRatePercent === null ? "--" : `${recordSummary.winRatePercent.toFixed(1)}%`}</b></div>
                  <div>
                    <span>累计净收益</span>
                    <b className={recordSummary.netReturnPercent === null || recordSummary.netReturnPercent === 0 ? "" : recordSummary.netReturnPercent > 0 ? "red" : "green"}>
                      {recordSummary.netReturnPercent === null ? "--" : `${recordSummary.netReturnPercent > 0 ? "+" : ""}${recordSummary.netReturnPercent.toFixed(2)}%`}
                    </b>
                  </div>
                  <div><span>回测区间</span><b>{record.draft.startDate} 起</b></div>
                </div>
                <p className="backtest-history-strategy">
                  策略：{record.rawResult?.strategyContext?.strategyName || record.strategyProfile?.selectedStrategies?.slice(0, 6).join(" / ") || "--"}
                </p>
                <details className="backtest-history-detail">
                  <summary>{detailSummaryLabel}</summary>
                  <p>
                    执行评分：{recordReadiness.score} / 100 · {executionStatusLabel(recordReadiness.status)} · 风险档位：{riskProfileLabel(record.strategyProfile.riskProfile)}
                  </p>
                  <p>{recordReadiness.recommendation}</p>
                  <p>
                    样本外：{record.metrics?.oosSampleCount ?? "--"} 条 |
                    净边际：{typeof record.metrics?.oosProjectedNetEdge === "number" && Number.isFinite(record.metrics.oosProjectedNetEdge) ? `${fmt(record.metrics.oosProjectedNetEdge)}%` : "--"} |
                    过拟合风险：{overfitRiskLabel(record.metrics?.overfitRisk)}
                  </p>
                  {(() => {
                    const hot = recordReadiness.reasons.slice(0, 2).join(" / ");
                    return hot ? <p>{`关键风险：${hot}${recordReadiness.reasons.length > 2 ? " ..." : ""}`}</p> : null;
                  })()}
                </details>
                <div className="backtest-history-actions">
                  <button className="secondary-btn" onClick={() => onLoadHistory(record)}>载入</button>
                  <button className="secondary-btn" onClick={() => onExportHistory(record, "csv")}>CSV</button>
                  <button className="secondary-btn" onClick={() => onExportHistory(record, "json")}>JSON</button>
                  <button
                    className="secondary-btn"
                    disabled={
                      recordIsVerified ||
                      recordReadiness.level === "block" ||
                      record.metrics?.walkForwardAccepted !== true
                    }
                    title={
                      recordIsVerified
                        ? "策略信号规则仅用于该记录回放，不写入设置页"
                        : record.metrics?.walkForwardAccepted !== true
                          ? "滚动样本外验证未通过，不能应用到执行设置"
                          : recordReadiness.level === "block"
                            ? recordReadiness.recommendation
                            : recordReadiness.level === "wait"
                              ? "建议先纸面验证后再应用历史参数"
                              : "应用该记录参数到执行设置"
                    }
                    onClick={() => onApplyHistory(record)}
                  >
                    {recordIsVerified
                      ? "策略规则仅本次使用"
                      : recordReadiness.level === "wait"
                        ? "应用到执行（请谨慎）"
                        : "应用到执行"}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
      {!!history.length && (
        <div className="backtest-history-actions">
          <button className="secondary-btn" onClick={onClearHistory}>清空历史</button>
        </div>
      )}
    </section>
  );
}
