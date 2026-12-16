"use strict";

/**
 * 策略信号与历史回放引擎门面（拆分为 strategy-engine/ 下 5 个单一职责模块）：
 * - math-and-series.cjs         ：统计数学、日线清洗、双双精度前缀和均线/量能/振幅窗口
 * - features.cjs                ：形态检测器（游资/底部趋势/量价回踩）与因果日线特征时间轴
 * - definitions.cjs             ：内置在用/精选/下线策略库与用户自定义策略编译器
 * - validation-and-portfolio.cjs：历史撮合回放、走步/稳定性复核、市场状态与稳健优选组合
 * - reports-and-replay.cjs      ：策略选股报告、今日操作计划、全市场实测分块与单股/组合回放
 */
const {
  lowerBoundPasses,
  isLimitUpAt,
  seriesOf,
  meanClose,
  volumeAverage,
  averageRangePercentWindow
} = require("./strategy-engine/math-and-series.cjs");
const {
  VOLUME_REBOUND_HOLD,
  volumeReboundHoldAt,
  featureSnapshot,
  buildFeatureTimeline,
  enhanceCurrentFeature
} = require("./strategy-engine/features.cjs");
const {
  STRATEGY_DEFINITIONS,
  RETIRED_STRATEGY_DEFINITIONS,
  ALL_STRATEGY_DEFINITIONS,
  compileCustomDefinitions
} = require("./strategy-engine/definitions.cjs");
const {
  summarizeSamples,
  replayStrategy,
  temporalSplit,
  buildWalkForward,
  buildValidation,
  strategyDependence,
  robustStrategyScore
} = require("./strategy-engine/validation-and-portfolio.cjs");
const {
  resolvedOptions,
  buildSelectionHistoricalReview,
  LEADERBOARD_HORIZONS,
  buildStrategyLeaderboardChunk,
  DAILY_PLAN_RULE,
  equalWeightMarketTrend,
  buildDailyPlanFromAggregates,
  buildDailyPlan,
  selectionExecutionNotes,
  buildStrategySelectionReport,
  buildStrategySignalReport,
  buildSelectedStrategyReplayBundle,
  buildSelectedStrategyReplay,
  buildSelectedStrategyPortfolioReplay
} = require("./strategy-engine/reports-and-replay.cjs");

module.exports = {
  buildStrategySelectionReport,
  buildStrategySignalReport,
  buildSelectedStrategyReplay,
  buildSelectedStrategyReplayBundle,
  buildSelectedStrategyPortfolioReplay,
  STRATEGY_DEFINITIONS,
  RETIRED_STRATEGY_DEFINITIONS,
  ALL_STRATEGY_DEFINITIONS,
  summarizeSamples,
  temporalSplit,
  strategyDependence,
  robustStrategyScore,
  buildSelectionHistoricalReview,
  buildStrategyLeaderboardChunk,
  buildDailyPlan,
  buildDailyPlanFromAggregates,
  DAILY_PLAN_RULE,
  LEADERBOARD_HORIZONS,
  compileCustomDefinitions,
  __test: {
    equalWeightMarketTrend,
    selectionExecutionNotes,
    volumeReboundHoldAt,
    VOLUME_REBOUND_HOLD,
    buildFeatureTimeline,
    featureSnapshot,
    enhanceCurrentFeature,
    isLimitUpAt,
    replayStrategy,
    resolvedOptions,
    buildValidation,
    lowerBoundPasses,
    buildWalkForward,
    meanClose,
    volumeAverage,
    averageRangePercentWindow,
    seriesOf
  }
};
