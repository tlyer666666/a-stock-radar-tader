import {
  Activity,
  BarChart3,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  LoaderCircle,
  ShieldAlert,
  TrendingUp,
  Users,
  WalletCards
} from "lucide-react";
import { useEffect, useState } from "react";
import { formatShanghaiDateTime } from "../../dateUtils";
import { EquityCurve, ResultMetric } from "./PortfolioEquityCurve";
import {
  formatMoney,
  formatNumber,
  formatPercent,
  formatUnsignedPercent,
  numberOrNull,
  resolvePortfolioMethodologyText,
  resolvePortfolioValidationReason,
  SIGNAL_DATES_PER_PAGE,
  toneFor,
  type BasketSource,
  type ContributionRow,
  type EquityPoint,
  type PortfolioBacktestResult,
  type PortfolioHoldingRow,
  type PortfolioUniverseInfo,
  type SignalDateGroup,
  type SignalTimelineRow,
  type TradeRow
} from "./portfolioBacktestModel";

type PortfolioResultsPagingState = {
  signalTimelineExpanded: boolean;
  setSignalTimelineExpanded: (value: boolean | ((current: boolean) => boolean)) => void;
  signalTimelinePage: number;
  setSignalTimelinePage: (value: number) => void;
  contributionPage: number;
  setContributionPage: (value: number) => void;
  tradePage: number;
  setTradePage: (value: number) => void;
};

type PortfolioResultsSectionProps = {
  result: PortfolioBacktestResult;
  basketLength: number;
  resultStartingCapital: number | null;
  resultSetupChanged: boolean;
  equityCurve: EquityPoint[];
  contributions: ContributionRow[];
  trades: TradeRow[];
  signalTimeline: SignalTimelineRow[];
  signalDateGroups: SignalDateGroup[];
  onOpenSecurity?: ((security: Security) => void) | undefined;
};

export function PortfolioResultsSection({
  result,
  basketLength,
  resultStartingCapital,
  resultSetupChanged,
  equityCurve,
  contributions,
  trades,
  signalTimeline,
  signalDateGroups,
  onOpenSecurity,
  ...pagingProps
}: PortfolioResultsSectionProps & Partial<PortfolioResultsPagingState>) {
  // Standalone renders (tests, previews) fall back to local state; the workspace pane passes its
  // own always-mounted state so paging survives re-runs.
  const [localExpanded, setLocalExpanded] = useState(true);
  const [localSignalPage, setLocalSignalPage] = useState(1);
  const [localContributionPage, setLocalContributionPage] = useState(1);
  const [localTradePage, setLocalTradePage] = useState(1);
  const signalTimelineExpanded = pagingProps.signalTimelineExpanded ?? localExpanded;
  const setSignalTimelineExpanded = pagingProps.setSignalTimelineExpanded ?? setLocalExpanded;
  const signalTimelinePage = pagingProps.signalTimelinePage ?? localSignalPage;
  const setSignalTimelinePage = pagingProps.setSignalTimelinePage ?? setLocalSignalPage;
  const contributionPage = pagingProps.contributionPage ?? localContributionPage;
  const setContributionPage = pagingProps.setContributionPage ?? setLocalContributionPage;
  const tradePage = pagingProps.tradePage ?? localTradePage;
  const setTradePage = pagingProps.setTradePage ?? setLocalTradePage;
  const metrics = result.metrics || {};
  const signalTimelinePages = Math.max(1, Math.ceil(signalDateGroups.length / SIGNAL_DATES_PER_PAGE));
  const safeSignalTimelinePage = Math.min(signalTimelinePage, signalTimelinePages);
  const visibleSignalDateGroups = signalDateGroups.slice(
    (safeSignalTimelinePage - 1) * SIGNAL_DATES_PER_PAGE,
    safeSignalTimelinePage * SIGNAL_DATES_PER_PAGE
  );
  const validation = result.validation || {};
  const benchmark = result.benchmark || {};
  const rawUniverse = result.universe;
  const universeList = Array.isArray(rawUniverse) ? rawUniverse : null;
  const universe: PortfolioUniverseInfo = Array.isArray(rawUniverse) ? {} : (rawUniverse || {});
  const resultUniverseSource = String(
    universe.selectionMode || result.universeSource || result.uiRunSetup?.universeSource || "manual"
  );
  const dataQuality = result.dataQuality || {};
  const resultStrategyContext = result.strategyContext || result.strategy || {};
  const totalReturn = numberOrNull(metrics.totalReturnPercent, metrics.totalReturn);
  const annualizedReturn = numberOrNull(metrics.cagrPercent, metrics.annualizedReturnPercent, metrics.annualizedReturn);
  const maxDrawdown = numberOrNull(metrics.maxDrawdownPercent, metrics.maxDrawdown);
  const sharpe = numberOrNull(metrics.sharpeRatio, metrics.sharpe);
  const winRate = numberOrNull(metrics.winRatePercent, metrics.winRate);
  const tradeCount = numberOrNull(metrics.completedTrades, metrics.tradeCount, metrics.trades, trades.length);
  const benchmarkReturn = numberOrNull(
    metrics.benchmarkReturnPercent,
    benchmark.totalReturnPercent,
    benchmark.totalReturn,
    benchmark.returnPercent
  );
  const excessReturn = numberOrNull(
    metrics.excessReturnPercent,
    metrics.excessReturn,
    metrics.benchmarkExcessPercent,
    benchmark.cumulativeExcessReturnPercent,
    totalReturn !== null && benchmarkReturn !== null ? totalReturn - benchmarkReturn : null
  );
  const profitFactor = numberOrNull(metrics.profitFactor, metrics.payoffFactor);
  const endingCapital = numberOrNull(
    result.account?.endingEquity,
    metrics.endingCapital,
    metrics.finalEquity,
    equityCurve.at(-1)?.equity
  );
  const usedSecurityCount = numberOrNull(
    universe.usedCount,
    universe.processed,
    metrics.securityCount,
    dataQuality.loadedStocks,
    Array.isArray(universe.usableCodes) ? universe.usableCodes.length : null,
    universeList ? universeList.length : null,
    contributions.length
  );
  const requestedSecurityCount = numberOrNull(
    universe.requestedCount,
    dataQuality.requestedStocks,
    Array.isArray(universe.requestedCodes) ? universe.requestedCodes.length : null,
    result.uiRunSetup?.universe?.length
  );
  const failedSecurityCount = numberOrNull(
    universe.failedCount,
    Array.isArray(dataQuality.failedStocks) ? dataQuality.failedStocks.length : null
  );
  const rawResultStatus = String(result.status || validation.status || "").toUpperCase();
  const insufficient =
    rawResultStatus.includes("INSUFFICIENT") || String(validation.reason || "").includes("样本不足");
  const diagnosticPrefix = (requestedSecurityCount ?? basketLength) === 1 ? "单股诊断" : "组合诊断";
  const diagnosticLabel =
    validation.accepted === true
      ? `${diagnosticPrefix} · 样本外通过`
      : insufficient
        ? `${diagnosticPrefix} · 样本不足`
        : `${diagnosticPrefix} · 待复核`;
  const methodologyText = resolvePortfolioMethodologyText(result.methodology);
  const validationReasonText = resolvePortfolioValidationReason(validation);
  const generatedStamp = result.generatedAt ? formatShanghaiDateTime(result.generatedAt, "") : "";

  return (
    <section className="pbt-results">
      <div className="pbt-result-head">
        <div>
          <span>PORTFOLIO RESULT</span>
          <h2>共享账户回测结果</h2>
          <p>
            {resultStrategyContext.strategyName || `${result.uiRunSetup?.strategyIds?.length ?? result.strategyIds?.length ?? "--"} 策略投票`}
            {resultStrategyContext.minimumVotes || result.uiRunSetup?.minimumVotes ? ` · 至少 ${resultStrategyContext.minimumVotes || result.uiRunSetup?.minimumVotes} 票` : ""}
            {generatedStamp ? ` · ${generatedStamp}` : ""}
          </p>
        </div>
        <span className={`pbt-validation-badge ${validation.accepted === false ? "blocked" : "neutral"}`}>
          {diagnosticLabel}
        </span>
      </div>

      {universe.pointInTime !== true && <div className="pbt-configuration-changed" role="note">历史股票池按当前篮子构建，存在幸存者偏差。历史 ST 身份缺失时标记未知。本页收益仅描述选定样本。</div>}
      {dataQuality.historicalDataQuality && <div className="pbt-configuration-changed" role="note">回放日线质量 · 无效 {dataQuality.historicalDataQuality.invalidRows ?? 0} 行 · 重复日期 {dataQuality.historicalDataQuality.duplicateDates ?? 0} 行 · 历史 ST 身份未知 {dataQuality.historicalDataQuality.unknownStRows ?? 0} 行。</div>}
      {resultSetupChanged && <div className="pbt-configuration-changed" role="status">配置已变更，需重新回测。以下结果仍对应上次运行参数，起始资金 {formatMoney(resultStartingCapital)}。</div>}
      {!result.uiRunSetup && <div className="pbt-configuration-changed" role="status">此旧结果未保存完整运行配置；调整配置后需重新回测。权益曲线沿用结果中保存的资金信息。</div>}

      {Array.isArray(result.holdings) && result.holdings.length > 0 && <div className="pbt-configuration-changed" role="status">期末仍有 {result.holdings.length} 只未退出持仓，已占用资金和席位并计入权益；完成交易与胜率仅统计已退出部分。未实现盈亏未扣未来卖出成本。</div>}
      {metrics.valuationComplete === false && <div className="pbt-configuration-changed" role="alert">部分持仓行情或价格基准待核，已冻结最后可靠估值；当前权益证据不完整。</div>}
      <div className="pbt-result-metrics">
        <ResultMetric label="账户总收益" value={formatPercent(totalReturn)} tone={toneFor(totalReturn)} detail={endingCapital === null ? undefined : `期末 ${formatMoney(endingCapital)}`} />
        <ResultMetric label="年化收益" value={formatPercent(annualizedReturn)} tone={toneFor(annualizedReturn)} />
        <ResultMetric label="最大回撤" value={formatPercent(maxDrawdown)} tone={maxDrawdown !== null && maxDrawdown < -15 ? "warning" : ""} />
        <ResultMetric label="Sharpe" value={formatNumber(sharpe)} detail="账户日收益年化" />
        <ResultMetric label="交易胜率" value={formatUnsignedPercent(winRate, 1)} />
        <ResultMetric label="完成交易" value={tradeCount === null ? "--" : `${Math.round(tradeCount)} 笔`} />
        <ResultMetric label="基准超额" value={formatPercent(excessReturn)} tone={toneFor(excessReturn)} detail={benchmark.name || "中证全指"} />
        <ResultMetric
          label="Profit Factor"
          value={metrics.profitFactorInfinite === true ? "∞" : formatNumber(profitFactor)}
          detail={metrics.profitFactorInfinite === true ? "总盈利 / 总亏损（无亏损交易）" : "总盈利 / 总亏损"}
        />
        <ResultMetric label="实际股票覆盖" value={`${usedSecurityCount ?? "--"} / ${requestedSecurityCount ?? basketLength}`} detail={failedSecurityCount ? `失败 ${failedSecurityCount}` : undefined} />
      </div>

      {validationReasonText && (
        <div className={`pbt-validation-note ${validation.accepted === false ? "blocked" : ""}`}>
          {validation.accepted === false ? <ShieldAlert size={18} /> : <CheckCircle2 size={18} />}
          <div><b>组合诊断结论</b><p>{validationReasonText}</p></div>
        </div>
      )}

      {Array.isArray(result.holdings) && result.holdings.length > 0 && (
        <div className="panel pbt-table-panel">
          <h3>期末未退出持仓</h3>
          <div className="pbt-table-scroll">
            <table>
              <thead><tr><th scope="col">股票</th><th scope="col">入场日</th><th scope="col">股数</th><th scope="col">估值日期</th><th scope="col">市值</th><th scope="col">未实现盈亏</th></tr></thead>
              <tbody>{result.holdings.map((holding: PortfolioHoldingRow) => <tr key={holding.sampleId}><th scope="row">{holding.name} {holding.code}</th><td>{holding.entryDate}</td><td>{holding.shares}</td><td>{holding.markDate}{holding.valuationComplete === false ? "（待核）" : ""}</td><td>{formatMoney(holding.marketValue)}</td><td>{formatMoney(holding.unrealizedPnl)}</td></tr>)}</tbody>
            </table>
          </div>
        </div>
      )}

      <div className="panel pbt-equity-panel">
        <div className="pbt-panel-title">
          <TrendingUp size={18} />
          <div><b>账户权益曲线</b><small>本次运行起始资金 {formatMoney(resultStartingCapital)} · 包含空仓现金、并发持仓、整手约束和逐笔成本</small></div>
        </div>
        {resultStartingCapital === null && <p className="pbt-configuration-changed">旧结果未保存起始资金，曲线仅显示实际权益；重新回测后可恢复资金基准线。</p>}
        <EquityCurve points={equityCurve} startingCapital={resultStartingCapital} />
      </div>

      <div className="panel pbt-table-panel pbt-signal-panel">
        <div className="pbt-panel-title">
          <CalendarDays size={18} />
          <div>
            <b>策略信号时间表</b>
            <small>列出测试范围内、在各历史信号日命中所选策略的股票，以及次日是否实际成交</small>
          </div>
          <em>{signalDateGroups.length} 个日期 · {signalTimeline.length} 条信号</em>
          <button
            className="pbt-signal-toggle"
            onClick={() => setSignalTimelineExpanded((current) => !current)}
            aria-expanded={signalTimelineExpanded}
            aria-label={signalTimelineExpanded ? "收起策略信号时间表" : "展开策略信号时间表"}
          >
            {signalTimelineExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            {signalTimelineExpanded ? "收起" : "展开"}
          </button>
        </div>
        {signalTimelineExpanded && (
          <div className="pbt-signal-timeline">
            {signalTimeline.some((row) => row.inferred) && (
              <div className="pbt-signal-fallback-note">
                <CircleAlert size={15} />
                <span>当前结果只提供了成交记录，时间表已还原已成交信号；升级后的接口会同时列出全部未成交信号及原因。</span>
              </div>
            )}
            {visibleSignalDateGroups.map((group) => {
              const executedCount = group.rows.filter((row) => row.executed).length;
              const pendingCount = group.rows.filter((row) => row.pending).length;
              return (
                <section className="pbt-signal-day" key={group.date}>
                  <header>
                    <time dateTime={group.date}>{group.date}</time>
                    <span>{group.rows.length} 条命中 · {executedCount} 条成交{pendingCount ? ` · ${pendingCount} 条待观察` : ""}</span>
                  </header>
                  <div className="pbt-signal-rows">
                    {group.rows.map((row, index) => (
                      <div className="pbt-signal-row" key={`${group.date}-${row.code}-${row.id}-${index}`}>
                        <span className="pbt-signal-stock">
                          <b>{row.name}</b>
                          <small>{row.code || "--"}</small>
                        </span>
                        <span className="pbt-signal-strategies" title={row.strategies.join(" / ")}>
                          <b>{row.strategies.slice(0, 3).join(" / ") || "策略投票"}</b>
                          <small>{row.strategies.length > 3 ? `另有 ${row.strategies.length - 3} 项策略命中` : "当日收盘产生信号"}</small>
                        </span>
                        <span className={`pbt-signal-status ${row.executed ? "executed" : row.pending ? "pending" : "rejected"}`}>
                          <b>{row.statusLabel}</b>
                          <small>{row.entryDate && (row.executed || row.pending) ? `实际入场 ${row.entryDate} · ${row.reason}` : row.reason}</small>
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              );
            })}
            {!signalTimeline.length && (
              <div className="pbt-table-empty">最近半年内没有股票命中当前策略组合</div>
            )}
            {signalDateGroups.length > SIGNAL_DATES_PER_PAGE && (
              <nav className="pbt-signal-pagination" aria-label="策略信号日期分页">
                <button
                  onClick={() => setSignalTimelinePage(Math.max(1, safeSignalTimelinePage - 1))}
                  disabled={safeSignalTimelinePage <= 1}
                  aria-label="上一页信号日期"
                ><ChevronLeft size={15} />上一页</button>
                <span>第 {safeSignalTimelinePage} / {signalTimelinePages} 页，每页 {SIGNAL_DATES_PER_PAGE} 个日期</span>
                <button
                  onClick={() => setSignalTimelinePage(Math.min(signalTimelinePages, safeSignalTimelinePage + 1))}
                  disabled={safeSignalTimelinePage >= signalTimelinePages}
                  aria-label="下一页信号日期"
                >下一页<ChevronRight size={15} /></button>
              </nav>
            )}
          </div>
        )}
      </div>

      <div className="panel pbt-table-panel">
        <div className="pbt-panel-title">
          <Users size={18} />
          <div><b>每股账户贡献</b><small>贡献是该股票已结算盈亏占起始资金比例，不是单股独立回测收益</small></div>
          <em>{contributions.length} 只</em>
        </div>
        {(() => {
          const pageSize = 100;
          const totalPages = Math.max(1, Math.ceil(contributions.length / pageSize));
          const safePage = Math.min(contributionPage, totalPages);
          const visibleContributions = contributions.slice((safePage - 1) * pageSize, safePage * pageSize);
          return (
            <>
              <div className="pbt-semantic-table-scroll" tabIndex={0} role="region" aria-label="每股账户贡献，可横向滚动">
                <table className="pbt-data-table pbt-contribution-table pbt-semantic-table">
                  <caption>每股账户贡献：已结算盈亏及其占本次起始资金比例</caption>
                  <thead><tr className="pbt-tr pbt-th"><th scope="col">股票</th><th scope="col">账户盈亏</th><th scope="col">贡献</th><th scope="col">自身收益</th><th scope="col">交易数</th><th scope="col">胜率</th></tr></thead>
                  <tbody>
                    {visibleContributions.map((row) => (
                      <tr className="pbt-tr" key={row.code}>
                        <th scope="row"><button className="pbt-security-action" onClick={() => onOpenSecurity?.({ code: row.code, name: row.name, secid: "" })} disabled={!onOpenSecurity} aria-label={`查看${row.name}（${row.code}）`}><b>{row.name}</b><small>{row.code}</small></button></th>
                        <td className={toneFor(row.pnl)}>{formatMoney(row.pnl)}</td>
                        <td className={toneFor(row.contributionPercent)}>{formatPercent(row.contributionPercent)}</td>
                        <td className={toneFor(row.returnPercent)}>{formatPercent(row.returnPercent)}</td>
                        <td>{row.tradeCount === null ? "--" : Math.round(row.tradeCount)}</td>
                        <td>{formatUnsignedPercent(row.winRatePercent, 1)}</td>
                      </tr>
                    ))}
                    {!contributions.length && <tr><td colSpan={6} className="pbt-table-empty">接口未返回每股贡献明细</td></tr>}
                  </tbody>
                </table>
              </div>
              {totalPages > 1 && (
                <nav className="pbt-signal-pager" aria-label="每股账户贡献分页">
                  <button
                    type="button"
                    onClick={() => setContributionPage(Math.max(1, safePage - 1))}
                    disabled={safePage <= 1}
                    aria-label="上一页每股贡献"
                  ><ChevronLeft size={15} />上一页</button>
                  <span>第 {safePage} / {totalPages} 页，每页 {pageSize} 只</span>
                  <button
                    type="button"
                    onClick={() => setContributionPage(Math.min(totalPages, safePage + 1))}
                    disabled={safePage >= totalPages}
                    aria-label="下一页每股贡献"
                  >下一页<ChevronRight size={15} /></button>
                </nav>
              )}
            </>
          );
        })()}
      </div>

      <div className="panel pbt-table-panel">
        <div className="pbt-panel-title">
          <Activity size={18} />
          <div><b>账户交易明细</b><small>按实际入场顺序记录；同时信号会受可用现金和最大持仓数限制</small></div>
          <em>{trades.length} 笔</em>
        </div>
        {(() => {
          const pageSize = 100;
          const totalPages = Math.max(1, Math.ceil(trades.length / pageSize));
          const safePage = Math.min(tradePage, totalPages);
          const visibleTrades = trades.slice((safePage - 1) * pageSize, safePage * pageSize);
          return (
            <>
              <div className="pbt-trade-scroll" tabIndex={0} role="region" aria-label="账户交易明细，可横向滚动">
                <table className="pbt-data-table pbt-trade-table pbt-semantic-table">
                  <caption>账户交易明细：实际入场与退出、价格、数量、盈亏及原因</caption>
                  <thead><tr className="pbt-tr pbt-th"><th scope="col">股票</th><th scope="col">入场 / 退出</th><th scope="col">入场 / 退出价格</th><th scope="col">股数</th><th scope="col">盈亏 / 收益率</th><th scope="col">策略 / 原因</th></tr></thead>
                  <tbody>
                    {visibleTrades.map((trade) => (
                      <tr className="pbt-tr" key={trade.id}>
                        <th scope="row"><b>{trade.name}</b><small>{trade.code}</small></th>
                        <td><b>{trade.entryDate || "--"}</b><small>{trade.exitDate || "--"}</small></td>
                        <td><b>{formatNumber(trade.entryPrice)}</b><small>→ {formatNumber(trade.exitPrice)}</small></td>
                        <td>{trade.shares === null ? "--" : Math.round(trade.shares)}</td>
                        <td className={toneFor(trade.pnl)}><b>{formatMoney(trade.pnl)}</b><small>{formatPercent(trade.pnlPercent)}</small></td>
                        <td><b>{trade.strategies.slice(0, 2).join(" / ") || "策略投票"}</b><small>{trade.exitReason}</small></td>
                      </tr>
                    ))}
                    {!trades.length && <tr><td colSpan={6} className="pbt-table-empty">没有满足资金、票数与可成交条件的交易</td></tr>}
                  </tbody>
                </table>
              </div>
              {totalPages > 1 && (
                <nav className="pbt-signal-pager" aria-label="账户交易明细分页">
                  <button
                    type="button"
                    onClick={() => setTradePage(Math.max(1, safePage - 1))}
                    disabled={safePage <= 1}
                    aria-label="上一页交易明细"
                  ><ChevronLeft size={15} />上一页</button>
                  <span>第 {safePage} / {totalPages} 页，每页 {pageSize} 笔</span>
                  <button
                    type="button"
                    onClick={() => setTradePage(Math.min(totalPages, safePage + 1))}
                    disabled={safePage >= totalPages}
                    aria-label="下一页交易明细"
                  >下一页<ChevronRight size={15} /></button>
                </nav>
              )}
            </>
          );
        })()}
      </div>

      <div className="pbt-method-note">
        <CircleAlert size={16} />
        <span>
          {resultUniverseSource === "strategy_current_matches"
            ? "股票范围由所选策略本轮命中生成，不是手工先选股；但当前命中池仍不是完整的历史时点全市场成分，因此保留幸存者偏差提示。"
            : "手选股票篮子存在选择与幸存者偏差，本页结果只用于组合诊断，不能证明策略对全市场有效。"}
          {methodologyText}
        </span>
      </div>
    </section>
  );
}

export function renderPortfolioMethodDisclosure(basketLength: number, basketSource: BasketSource) {
  return (
    <details className="pbt-workspace-method">
      <summary>回测口径与流程<span>共享资金账户 · 最近半年 · {basketLength} 只股票</span></summary>
      <div className="pbt-account-disclosure">
        <WalletCards size={20} />
        <div>
          <b>共享资金账户口径</b>
          <p>股票共用起始资金。佣金按实际成交额逐边收取（每笔最低 5 元），滑点逐边计入。模型按固定情景计入卖出印花税 5 bps、双边过户费各 0.1 bps。</p>
        </div>
      </div>
      <div className="pbt-flow-strip" aria-label="回测流程">
        <span className="active"><b>1</b>选择策略逻辑</span>
        <i>→</i>
        <span className={basketSource === "strategy_current_matches" ? "active" : ""}><b>2</b>生成策略股票池</span>
        <i>→</i>
        <span><b>3</b>单只 / 部分 / 全部</span>
        <i>→</i>
        <span><b>4</b>最近半年逐日回放</span>
      </div>
    </details>
  );
}

export function PortfolioWorkspaceResultPane({
  error,
  running,
  result,
  onRetry,
  ...resultsProps
}: Omit<PortfolioResultsSectionProps, "result"> & {
  error: string;
  running: boolean;
  result: PortfolioBacktestResult | null;
  onRetry: () => void;
}) {
  // Paging/expansion state lives in the always-mounted pane (as it did in the original view)
  // so it survives the results section unmounting while a run is in flight; pages reset only
  // when a new result arrives and the timeline expansion is kept.
  const [signalTimelineExpanded, setSignalTimelineExpanded] = useState(true);
  const [signalTimelinePage, setSignalTimelinePage] = useState(1);
  const [contributionPage, setContributionPage] = useState(1);
  const [tradePage, setTradePage] = useState(1);
  useEffect(() => {
    setSignalTimelinePage(1);
    setContributionPage(1);
    setTradePage(1);
  }, [result]);
  const paging: PortfolioResultsPagingState = {
    signalTimelineExpanded,
    setSignalTimelineExpanded,
    signalTimelinePage,
    setSignalTimelinePage,
    contributionPage,
    setContributionPage,
    tradePage,
    setTradePage
  };
  return (
    <section className="pbt-workspace-result" aria-label="回测结果">
      {error && (
        <div className="pbt-error-state">
          <ShieldAlert size={20} />
          <div><b>策略回测未完成</b><p>{error}</p></div>
          <button onClick={onRetry}>重试</button>
        </div>
      )}
      {running && (
        <div className="panel pbt-running-state">
          <LoaderCircle className="spin" size={30} />
          <div><b>正在回放最近半年策略信号</b><p>历史数据、策略信号和逐日资金撮合在后台运行；可正常切换其他页面，返回后查看结果。</p></div>
        </div>
      )}
      {!result && !running && !error && (
        <div className="panel pbt-ready-state">
          <BarChart3 size={30} />
          <div><b>配置完成后执行策略回测</b><p>结果将展示账户权益、每个信号日期命中的股票、成交状态和交易明细。</p></div>
        </div>
      )}
      {result && !running && <PortfolioResultsSection result={result} {...resultsProps} {...paging} />}
    </section>
  );
}
