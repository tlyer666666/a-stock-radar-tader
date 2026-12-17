"use strict";
// 从 electron/services.cjs 提取（2026-11-15 审核 P0-2b 拆分）。
// services.cjs 通过顶部解构回本模块并继续按原契约 re-export，勿在这里引入
// 对 services.cjs 的反向依赖。
const { createTradingCalendar } = require("../trend-trading-calendar.cjs");
const { MARKET_SESSIONS: SELECTION_MARKET_SESSIONS } = require("../strategy-selection-service.cjs");
const { serviceRuntime, toSecurity, serviceSignal, trackServiceRequest } = require("./runtime.cjs");
const { strategyDefinitions } = require("./backtest.cjs");
const { strategySelectionMarketData } = require("./strategy-scan.cjs");

let _legacy;
const legacy = () => (_legacy ||= require("./strategy-validation-legacy.cjs"));
function selectIndependentValidationSample(...args) { return legacy().selectIndependentValidationSample(...args); }
function broadAStockValidationUniverse(...args) { return legacy().broadAStockValidationUniverse(...args); }
function buildStrategySampleDiversity(...args) { return legacy().buildStrategySampleDiversity(...args); }
function strategyValidationAliases(...args) { return legacy().strategyValidationAliases(...args); }
function enrichStrategySignalReport(...args) { return legacy().enrichStrategySignalReport(...args); }
function buildStrategyDataQuality(...args) { return legacy().buildStrategyDataQuality(...args); }

const STRATEGY_SKIP_REASONS = Object.freeze({ stale: "日线没有更新到最近交易日（可能停牌）", missing: "没读到日线", invalid: "日线数据有异常",
  excluded: "ST 或风险股票，策略选股不覆盖" });

// 引擎给出的具体原因（dataQuality.reasons）→ 给 AI 和用户看的说明；比按类别的笼统说法准确。
const STRATEGY_SKIP_DETAILS = Object.freeze({
  incomplete_sessions: "最近 120 个交易日的日线不全（上市不足 120 个交易日，或期间停牌），策略选股不计算这只股票",
  missing_as_of_session: "日线没有最近交易日这一根（可能停牌或数据未更新）",
  insufficient_listing_sessions: "上市不足 120 个交易日，策略选股不计算这只股票",
  unresolved_price_basis: "区间内有除权除息，未复权日线前后价格不可比，策略选股不计算这只股票",
  missing_history: "没读到日线", risk_security: "ST 或风险股票，策略选股不覆盖"
});

/**
 * AI 问股（1.6.53）：用「策略选股」同一套引擎和本地日线，只算一只股票命中了哪些在用策略。
 * 按最近一个完整交易日的收盘数据（盘中看的是上一交易日收盘后的信号），和策略选股页的结果一致。
 */
async function strategyHitsForStock(input, deps = {}) {
  const security = toSecurity(input);
  const calendar = deps.calendar || createTradingCalendar();
  const now = typeof deps.now === "function" ? deps.now() : new Date();
  const marketData = deps.marketData || strategySelectionMarketData;
  const signal = serviceSignal();
  const resolveCalendar = activeCalendar => {
    const expected = activeCalendar.expectedCloseDate(now);
    const marketDates = expected?.state === "known" && expected?.date
      ? activeCalendar.sessionsThrough(expected.date, SELECTION_MARKET_SESSIONS)
      : null;
    return { expected, marketDates };
  };
  let expected = null;
  let marketDates = null;
  let calendarError = null;
  try {
    ({ expected, marketDates } = resolveCalendar(calendar));
  } catch (error) {
    calendarError = error;
  }
  let benchmark = null;
  if (!marketDates && typeof calendar.withObservedSessions === "function") {
    let benchmarkError = null;
    try {
      benchmark = await serviceRuntime.track(() => trackServiceRequest(marketData.fetchBenchmark({ signal })));
    } catch (error) {
      serviceSignal()?.throwIfAborted();
      benchmarkError = error;
    }
    serviceSignal()?.throwIfAborted();
    if (benchmarkError) {
      const baseReason = calendarError?.message || expected?.reason || "交易日历未覆盖最近交易日，暂时无法计算策略信号";
      throw new Error(`${baseReason}；指数行情读取失败，无法推断交易日：${benchmarkError instanceof Error ? benchmarkError.message : String(benchmarkError)}`, { cause: benchmarkError });
    }
    const observedDates = (Array.isArray(benchmark) ? benchmark : [])
      .map(row => String(row?.date ?? ""))
      .filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date));
    try {
      ({ expected, marketDates } = resolveCalendar(calendar.withObservedSessions(observedDates)));
    } catch (error) {
      calendarError = error;
      marketDates = null;
    }
  }
  if (!marketDates) throw new Error(calendarError?.message || expected?.reason || "交易日历未覆盖最近交易日，暂时无法计算策略信号");
  const [history, resolvedBenchmark] = await Promise.all([
    serviceRuntime.track(() => trackServiceRequest(marketData.fetchHistory(security, "none", { signal }))),
    benchmark !== null
      ? Promise.resolve(benchmark)
      : serviceRuntime.track(() => trackServiceRequest(marketData.fetchBenchmark({ signal }))).catch(() => [])
  ]);
  serviceSignal()?.throwIfAborted();
  const engine = require("../strategy-signal-engine.cjs");
  const report = engine.buildStrategySelectionReport([{ code: security.code, name: String(input?.name || security.code) }], { [security.code]: history?.rows || [] },
    Array.isArray(resolvedBenchmark) ? resolvedBenchmark : [], { selectionOnly: true, minCurrentHistoryBars: SELECTION_MARKET_SESSIONS, asOfDate: expected.date, marketDates,
      universe: "limit_pool", historicalReview: false });
  const quality = report?.dataQuality || {};
  const skipped = ["stale", "missing", "invalid", "excluded"].find(key => Number(quality[key]) > 0);
  const detail = Object.keys(quality.reasons || {}).map(reason => STRATEGY_SKIP_DETAILS[reason]).find(Boolean);
  const strategies = Array.isArray(report?.strategies) ? report.strategies.filter(item => !item.custom) : [];
  const hits = strategies.filter(item => item.stocks?.length).map(item => {
    const stock = item.stocks[0];
    return { id: item.id, name: item.name, featured: item.featured === true, family: item.family || "", signalDate: stock.signalDate || "",
      reasons: (stock.reasons || []).slice(0, 3), invalidationPrice: Number.isFinite(stock.invalidationPrice) ? stock.invalidationPrice : null,
      notes: (stock.executionNotes || []).slice(0, 3) };
  });
  return { asOfDate: expected.date, evaluated: Number(quality.processed) > 0, skippedReason: skipped ? detail || STRATEGY_SKIP_REASONS[skipped] : "",
    activeCount: strategies.length, featuredCount: strategies.filter(item => item.featured).length, hits };
}

function getStrategyDefinitions() {
  return strategyDefinitions().map((definition) => ({
    id: String(definition.id || ""),
    name: String(definition.name || definition.id || ""),
    type: definition.type === "composite" ? "composite" : "base",
    ...(definition.version ? {
      version: definition.version,
      sources: definition.sources,
      parameters: definition.parameters,
      adaptationNote: definition.adaptationNote,
      componentNames: definition.componentNames
    } : {}),
    family: definition.family, scope: definition.scope, dataRequirements: definition.dataRequirements, evidenceLevel: definition.evidenceLevel,
    featured: definition.featured === true,
    ...(definition.retired === true ? { retired: true } : {}),
    detail: String(definition.detail || ""),
    conditions: Array.isArray(definition.conditions)
      ? definition.conditions.map(String)
      : [],
    risk: String(definition.risk || ""),
    components: Array.isArray(definition.components)
      ? definition.components.map(String)
      : [],
    voteRule: String(definition.voteRule || "单策略逐日命中")
  }));
}

module.exports = {
  selectIndependentValidationSample,
  broadAStockValidationUniverse,
  buildStrategySampleDiversity,
  strategyValidationAliases,
  enrichStrategySignalReport,
  buildStrategyDataQuality,
  strategyHitsForStock,
  getStrategyDefinitions
};
