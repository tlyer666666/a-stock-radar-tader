import { shanghaiDateTag } from "../../dateUtils";
import { riskProfileLabel } from "../../domain/settings";
import type { BacktestHistoryRecord } from "./backtestTypes";

const csvEscape = (value: unknown) => {
  const raw = String(value ?? "");
  const text = raw.replace(/\r?\n/g, " ");
  const safe = /^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/.test(raw) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
};

export const csvCell = (value: unknown): string | number => (
  typeof value === "number" || typeof value === "string"
    ? value
    : value == null
      ? ""
      : String(value)
);

export function exportBacktestPayload(record: BacktestHistoryRecord, format: "csv" | "json"): void {
  const baseName = `${record.securityCode || "backtest"}-${shanghaiDateTag(record.createdAt)}`;
  if (format === "json") {
    const payloadText = JSON.stringify(record, null, 2);
    const blob = new Blob([payloadText], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${baseName}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
    return;
  }

  const metrics = record.metrics || {};
  const lines: Array<(string | number)[]> = [
    ["回测时间", "证券代码", "证券名称", "开始日期", "策略", "是否通过", "完成交易", "累计净收益%", "累计盈亏", "总信号", "有效样本", "平均单笔净收益", "胜率", "资金最大回撤", "样本外样本", "样本外净边际", "滚动窗口通过率", "过拟合风险", "训练外退化%", "BenchmarkR1", "BenchmarkR3", "BenchmarkR5"],
    [
      record.createdAt,
      /^\d{6}$/.test(String(record.securityCode || "")) ? `'${record.securityCode}` : record.securityCode,
      record.securityName,
      record.draft.startDate,
      record.draft.strategyContext?.strategyName || record.strategyProfile.selectedStrategies.join(" / "),
      record.accepted ? "PASS" : "REJECT",
      csvCell(metrics.tradeCount ?? record.rawResult?.profitSummary?.tradeCount),
      csvCell(metrics.totalNetReturnPercent ?? record.rawResult?.profitSummary?.totalNetReturnPercent),
      csvCell(metrics.totalProfitAmount ?? record.rawResult?.profitSummary?.totalProfitAmount),
      csvCell(metrics.totalSignals),
      csvCell(metrics.replayableSignals),
      csvCell(metrics.projectedNetEdge),
      csvCell(metrics.winRatePercent ?? metrics.winRate5),
      csvCell(metrics.accountMaxDrawdownPercent ?? metrics.worstMdd5),
      csvCell(metrics.oosSampleCount),
      csvCell(metrics.oosProjectedNetEdge),
      csvCell(metrics.walkForwardPassRate),
      csvCell(metrics.overfitRisk),
      csvCell(metrics.degradationPercent),
      csvCell(record.benchmarkReturns?.r1),
      csvCell(record.benchmarkReturns?.r3),
      csvCell(record.benchmarkReturns?.r5)
    ],
    [],
    ["策略参数"],
    ["开始日期", "买入价格规则", "同日最少命中策略数", "最小样本", "最小预期净收益%", "最小期望值", "佣金", "滑点", "风险档位", "策略列表", "取值标尺"],
    [
      record.draft.startDate,
      record.draft.customEntryPrice ? `自定义限价 ${record.draft.customEntryPrice}` : "次日开盘价",
      record.draft.strategyContext?.minimumVotes || 1,
      record.draft.minSamples,
      record.draft.minProjectedNetEdgePercent,
      record.draft.minExpectancyPoints,
      record.draft.commissionBps,
      record.draft.slippageBps,
      riskProfileLabel(record.strategyProfile.riskProfile),
      record.strategyProfile.selectedStrategies.join(" / "),
      record.draft.benchmarks
    ],
    ["仓位上限(%)", "单笔风险上限(%)", "止损ATR", "止盈ATR", "最长期限Bars", "最大持仓数", "日内最大风险(%)", "组合最大风险(%)", "行业仓位上限(%)", "最低成交率(%)"],
    [
      record.strategyProfile.maxPositionPercent,
      record.strategyProfile.maxRiskPerTradePercent,
      record.strategyProfile.stopLossATRMultiple,
      record.strategyProfile.takeProfitATRMultiple,
      record.strategyProfile.maxHoldingBars,
      record.strategyProfile.maxOpenPositions,
      record.strategyProfile.maxDailyRiskPercent,
      record.strategyProfile.maxPortfolioRiskPercent,
      record.strategyProfile.maxSectorExposurePercent,
      record.strategyProfile.minExecutionRatePercent
    ],
    ["追踪止损(%)", "减仓步幅(%)", "减仓下限(%)", "连续亏损熔断", "时间衰减(%)"],
    [
      record.strategyProfile.trailingStopPercent,
      record.strategyProfile.lossStepPercent,
      record.strategyProfile.lossFloorPercent,
      record.strategyProfile.maxConsecutiveLossesForStop,
      record.strategyProfile.timeDecayPerBarPercent
    ],
    [],
    ["完整回测快照JSON"]
  ];
  const trades = Array.isArray(record.rawResult?.trades) ? record.rawResult.trades : [];
  const strategyBreakdown = Array.isArray(record.rawResult?.strategyBreakdown)
    ? record.rawResult.strategyBreakdown
    : [];
  if (strategyBreakdown.length > 1) {
    lines.splice(
      lines.length - 2,
      0,
      ["各策略独立收益对比"],
      ["策略ID", "策略名称", "完成交易", "盈利", "亏损", "胜率%", "累计净收益%", "累计盈亏", "最大回撤%"],
      ...strategyBreakdown.map((item) => [
        csvCell(item.strategyId),
        csvCell(item.strategyName),
        csvCell(item.tradeCount),
        csvCell(item.profitableTrades),
        csvCell(item.losingTrades),
        csvCell(item.winRatePercent),
        csvCell(item.totalNetReturnPercent),
        csvCell(item.totalProfitAmount),
        csvCell(item.maxDrawdownPercent)
      ]),
      []
    );
  }
  if (trades.length) {
    lines.splice(
      lines.length - 2,
      0,
      ["逐笔交易"],
      ["序号", "命中策略", "信号日", "买入日", "买入价", "买入价格来源", "卖出日", "卖出价", "单笔毛收益%", "单笔净收益%", "单笔盈亏", "累计收益%", "期末资金"],
      ...trades.map((trade: Record<string, unknown>) => [
        csvCell(trade.sequence),
        Array.isArray(trade.strategyIds) ? trade.strategyIds.map(String).join(" / ") : "",
        csvCell(trade.signalDate),
        csvCell(trade.entryDate),
        csvCell(trade.entryPrice),
        trade.entryPriceSource === "custom_limit_price" ? "自定义限价" : "次日开盘",
        csvCell(trade.exitDate),
        csvCell(trade.exitPrice),
        csvCell(trade.grossReturnPercent),
        csvCell(trade.netReturnPercent),
        csvCell(trade.profitAmount),
        csvCell(trade.cumulativeReturnPercent),
        csvCell(trade.endingCapital)
      ]),
      []
    );
  }
  const rows = lines.map(row => (Array.isArray(row) ? row.map(csvEscape).join(",") : ""));
  rows.push(csvEscape(JSON.stringify(record.rawResult || {})));
  const csv = "\uFEFF" + rows.join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${baseName}.csv`;
  anchor.click();
  URL.revokeObjectURL(url);
}
