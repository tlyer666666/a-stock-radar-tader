"use strict";

const { loadNamedConfig } = require("./config-loader.cjs");
const catalog = loadNamedConfig("strategy-signal-combinations");
const indicators = require("./trend-indicators.cjs");
const selectionRules = require("./strategy-selection-rules.cjs");
const { priceLimitRate, isBseAshareCode, upperLimitPrice } = require("./price-limit-rules.cjs");
const finite = value => typeof value === "number" && Number.isFinite(value);
const MONTH_MAX_DAYS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
function iso(value) {
  if (typeof value !== "string" || value.length !== 10 || value.charCodeAt(4) !== 45 || value.charCodeAt(7) !== 45) return false;
  for (const idx of [0, 1, 2, 3, 5, 6, 8, 9]) {
    const c = value.charCodeAt(idx);
    if (c < 48 || c > 57) return false;
  }
  const year = (value.charCodeAt(0) - 48) * 1000 + (value.charCodeAt(1) - 48) * 100 + (value.charCodeAt(2) - 48) * 10 + (value.charCodeAt(3) - 48);
  const month = (value.charCodeAt(5) - 48) * 10 + (value.charCodeAt(6) - 48);
  const day = (value.charCodeAt(8) - 48) * 10 + (value.charCodeAt(9) - 48);
  if (month < 1 || month > 12 || day < 1) return false;
  const maxDay = month === 2 && ((year % 4 === 0 && year % 100 !== 0) || year % 400 === 0) ? 29 : MONTH_MAX_DAYS[month];
  return day <= maxDay;
}
const median = values => {
  const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
function boardRate(code, date) {
  if (!/^(?:000|001|002|003|600|601|603|605|30[012]|68[89])\d{3}$/.test(code) && !isBseAshareCode(code)) return null;
  return priceLimitRate(code, "", date, false);
}
function limitEvidenceAt(history, index, code, name) {
  const row = history[index], previous = history[index - 1];
  const rate = boardRate(code, row?.date);
  if (!row || !previous || !rate || /ST|退/i.test(String(name)) || row.isST === true || row.noPriceLimit === true ||
      !finite(previous.close) || previous.close <= 0 || !finite(row.close) || !finite(row.high)) return null;
  // Same limit price as the base strategies (price-limit-rules): an exchange
  // reference close (preClose, e.g. ex-dividend) or provided upperLimit wins.
  const official = Object.hasOwn(row, "upperLimit");
  const upperLimit = upperLimitPrice(previous.close, row, code, name);
  if (!finite(upperLimit) || upperLimit <= 0 || Math.abs(row.close - upperLimit) >= .005 || row.high > upperLimit + .005) return null;
  return { date: row.date, previousClose: previous.close, close: row.close, upperLimit,
    rate, source: official ? "provided_upper_limit" : Object.hasOwn(row, "preClose") ? "reference_pre_close" : "calculated_board_rule" };
}

const benchmarkCalendarCache = new WeakMap();
function getBenchmarkCalendar(benchmark) {
  if (!Array.isArray(benchmark) || !benchmark.length) {
    return { calendar: [], benchmarkByDate: new Map() };
  }
  const cached = benchmarkCalendarCache.get(benchmark);
  if (cached && cached.length === benchmark.length) {
    let unchanged = true;
    for (let i = 0; i < benchmark.length; i += 1) {
      const row = benchmark[i];
      if (row !== cached.rows[i] || row?.date !== cached.dates[i] || row?.close !== cached.closes[i]) {
        unchanged = false;
        break;
      }
    }
    if (unchanged) return cached;
  }
  const rows = benchmark.slice();
  const dates = new Array(benchmark.length);
  const closes = new Array(benchmark.length);
  const benchmarkByDate = new Map();
  for (let i = 0; i < benchmark.length; i += 1) {
    const row = benchmark[i];
    dates[i] = row?.date;
    closes[i] = row?.close;
    const d = row?.date ? String(row.date).slice(0, 10) : "";
    if (iso(d)) benchmarkByDate.set(d, row);
  }
  const calendar = [...new Set(dates.filter(iso))].sort();
  const next = { length: benchmark.length, rows, dates, closes, calendar, benchmarkByDate };
  benchmarkCalendarCache.set(benchmark, next);
  return next;
}

// Full causal series are prepared once per stock; every output at index i uses
// only values <= i. The benchmark date sequence guards missing stock pages.
function prepareCombinationTimeline(history, code, name, benchmark = [], options = {}) {
  const entries = Array.isArray(options?.catalog) && options.catalog.length ? options.catalog : catalog;
  const parameters = Object.fromEntries(entries.map(entry => [entry.id, entry.parameters]));
  const common = parameters[entries[0].id];
  const commonKeys = ["marketCalendarLookback", "recentLimitSessions", "maFast", "maMiddle", "maTrend", "maLong", "maxMa20ExtensionPercent"];
  for (const entry of entries) {
    if (Object.values(entry.parameters).some(value => !finite(value) || value <= 0)) throw new TypeError(`组合参数须为正有限数：${entry.id}`);
    if (commonKeys.some(key => entry.parameters[key] !== common[key])) throw new TypeError("组合共同门槛参数须一致");
  }
  const cfg = id => parameters[`limit_${id}_resonance`];
  const closes = history.map(row => row.close);
  const ma = Object.fromEntries([common.maFast, common.maMiddle, common.maTrend, common.maLong].map(period => [period, indicators.rollingMean(closes, period)]));
  const m = cfg("macd_pullback"), b = cfg("boll_breakout"), d = cfg("dmi_reclaim"), k = cfg("kdj_dryup"), e = cfg("emv_dryup"), c = cfg("donchian_breakout");
  const macd = indicators.macd(closes, m.fastPeriod, m.slowPeriod, m.signalPeriod), boll = indicators.boll(closes, b.bollPeriod, b.bollMultiplier), dmi = indicators.dmi(history, d.dmiPeriod, d.adxPeriod);
  const obv = indicators.obv(history), kdj = indicators.kdj(history, k.rsvPeriod, k.kPeriod, k.dPeriod);
  const rsiPeriod = cfg("rsi_pullback").rsiPeriod, cciPeriod = cfg("cci_breakout").cciPeriod;
  const rocPeriod = cfg("roc_reclaim").rocPeriod, mfiPeriod = cfg("mfi_pullback").mfiPeriod;
  const rsi = indicators.rsi(closes, rsiPeriod), cci = indicators.cci(history, cciPeriod), roc = indicators.roc(closes, rocPeriod);
  const emv = indicators.emv(history, e.emvPeriod, e.volumeDivisor), mfi = indicators.mfi(history, mfiPeriod), channel = indicators.donchian(history, c.channelPeriod);
  const dualRsi = cfg("rsi_mfi").rsiPeriod === rsiPeriod ? rsi : indicators.rsi(closes, cfg("rsi_mfi").rsiPeriod);
  const dualMfi = cfg("rsi_mfi").mfiPeriod === mfiPeriod ? mfi : indicators.mfi(history, cfg("rsi_mfi").mfiPeriod);
  const dualCci = cfg("cci_roc").cciPeriod === cciPeriod ? cci : indicators.cci(history, cfg("cci_roc").cciPeriod);
  const dualRoc = cfg("cci_roc").rocPeriod === rocPeriod ? roc : indicators.roc(closes, cfg("cci_roc").rocPeriod);
  const strength = (series, index, threshold, maximum = Infinity) => finite(series[index]) && finite(series[index - 1]) && series[index] > threshold && series[index] <= maximum && series[index] > series[index - 1];
  const { calendar, benchmarkByDate } = getBenchmarkCalendar(benchmark);
  const relativePrecomputed = { benchmarkByDate, closes };
  let calendarEnd = -1, invalidPricePrefix = 0, validTradeStreak = 0, lastStIndex = -Infinity, calendarAlignStreak = 0;
  const nonStName = !/ST|退/i.test(String(name));
  const limitEvents = [];
  const targetIndex = Number.isInteger(options?.targetIndex) ? options.targetIndex : null;
  const obvLookback = cfg("obv_breakout").breakoutPeriod;
  const endLimit = targetIndex !== null ? Math.min(history.length - 1, targetIndex) : history.length - 1;
  const output = new Array(history.length);
  for (let index = 0; index <= endLimit; index += 1) {
    const row = history[index];
    const rOpen = row.open, rHigh = row.high, rLow = row.low, rClose = row.close;
    const maxOc = rOpen > rClose ? rOpen : rClose;
    const minOc = rOpen < rClose ? rOpen : rClose;
    if (!iso(row.date) || (index && row.date <= history[index - 1].date) ||
        !(finite(rOpen) && rOpen > 0 && finite(rHigh) && rHigh > 0 && finite(rLow) && rLow > 0 && finite(rClose) && rClose > 0) ||
        rHigh < maxOc || rLow > minOc) invalidPricePrefix++;
    const prevCalendarEnd = calendarEnd;
    while (calendar[calendarEnd + 1] <= row.date) calendarEnd++;
    if (calendar[calendarEnd] === row.date) {
      calendarAlignStreak = index > 0 && calendarEnd === prevCalendarEnd + 1 && history[index - 1].date === calendar[prevCalendarEnd]
        ? calendarAlignStreak + 1
        : 1;
    } else {
      calendarAlignStreak = 0;
    }
    validTradeStreak = finite(row.volume) && row.volume > 0 && finite(row.amount) && row.amount > 0 ? validTradeStreak + 1 : 0;
    if (row.isST === true) lastStIndex = index;
    const event = limitEvidenceAt(history, index, code, name);
    if (event) limitEvents.push({ index, event });
    if (targetIndex !== null && index !== targetIndex) continue;

    const calendarComplete = calendarAlignStreak >= common.marketCalendarLookback;
    const dataValid = invalidPricePrefix === 0 && index + 1 >= common.marketCalendarLookback && validTradeStreak >= common.marketCalendarLookback;
    const latest = limitEvents.at(-1);
    const limit = latest && index - latest.index < common.recentLimitSessions ? latest.event : null;
    const relativeLimit = latest && index - latest.index <= selectionRules.relativeDefinition.parameters.recentLimitMaxAge ? latest.event : null;
    const eligible = Boolean(boardRate(code, row.date)) && nonStName && (index - lastStIndex >= common.recentLimitSessions);
    const maTrendNow = ma[common.maTrend][index];
    const maLongNow = ma[common.maLong][index];
    const maTrendPrev = ma[common.maTrend][index - common.maFast];
    const trend = finite(rClose) && finite(maTrendNow) && finite(maLongNow) && finite(maTrendPrev) &&
      rClose > maTrendNow && maTrendNow > maLongNow &&
      maTrendNow > maTrendPrev && rClose / maTrendNow <= 1 + common.maxMa20ExtensionPercent / 100;
    const widths = boll.width.slice(Math.max(0, index - b.widthLookback), index);
    const widthMedian = widths.length === b.widthLookback && widths.every(finite) ? median(widths) : null;
    let closeHigh = -Infinity;
    let obvHigh = -Infinity;
    for (let j = Math.max(0, index - obvLookback); j < index; j += 1) {
      if (closes[j] > closeHigh) closeHigh = closes[j];
      if (obv[j] > obvHigh) obvHigh = obv[j];
    }
    const rawIndicators = {
      ma5: ma[common.maFast][index], ma10: ma[common.maMiddle][index], ma20: ma[common.maTrend][index], ma60: ma[common.maLong][index],
      dif: macd.dif[index], dea: macd.dea[index], macdHistogram: macd.histogram[index],
      bollUpperPrevious: boll.upper[index - 1], bollWidthPrevious: boll.width[index - 1], bollWidthMedian: widthMedian,
      obv: obv[index], obvPreviousHigh: obvHigh, closePreviousHigh: closeHigh,
      pdi: dmi.pdi[index], mdi: dmi.mdi[index], adx: dmi.adx[index],
      k: kdj.k[index], d: kdj.d[index], previousHigh: history[index - 1]?.high,
      rsi: rsi[index], cci: cci[index], roc: roc[index], emv: emv[index], mfi: mfi[index], donchianUpper: channel.upper[index]
    };
    const filteredIndicators = {};
    for (const key in rawIndicators) {
      if (finite(rawIndicators[key])) filteredIndicators[key] = rawIndicators[key];
    }
    const rsiStrength = strength(rsi, index, cfg("rsi_pullback").rsiThreshold, cfg("rsi_pullback").maxRsi);
    const mfiStrength = strength(mfi, index, cfg("mfi_pullback").mfiThreshold, cfg("mfi_pullback").maxMfi);
    const rocStrength = strength(roc, index, 0);
    output[index] = { eligible, dataValid, calendarComplete, trend, limit, relativeLimit,
      relativeStrength: selectionRules.relativeStrengthAt(history, index, benchmark, relativePrecomputed),
      indicators: filteredIndicators,
      confirmations: {
        limit_macd_pullback_resonance: [macd.dif[index], macd.dea[index], macd.histogram[index], macd.histogram[index - 1]].every(finite) && macd.dif[index] > macd.dea[index] && macd.dea[index] > 0 && macd.histogram[index] > macd.histogram[index - 1],
        limit_boll_breakout_resonance: [widthMedian, boll.width[index - 1], boll.upper[index - 1], history[index - 1]?.close].every(finite) && boll.width[index - 1] <= widthMedian &&
          history[index - 1]?.close <= boll.upper[index - 1] && row.close > boll.upper[index - 1],
        limit_obv_breakout_resonance: index >= obvLookback && [row.close, closeHigh, obv[index], obvHigh].every(finite) && row.close > closeHigh && obv[index] > obvHigh,
        limit_dmi_reclaim_resonance: finite(dmi.pdi[index]) && finite(dmi.mdi[index]) && finite(dmi.adx[index]) && finite(dmi.adx[index - 1]) &&
          dmi.pdi[index] > dmi.mdi[index] && dmi.adx[index] >= d.adxThreshold && dmi.adx[index] > dmi.adx[index - 1],
        limit_kdj_dryup_resonance: finite(kdj.rsv[index]) && indicators.crossedAbove(kdj.k[index - 1], kdj.d[index - 1], kdj.k[index], kdj.d[index]) &&
          kdj.k[index] <= k.maxK && row.close > history[index - 1]?.close,
        limit_gap_ma_resonance: [ma[common.maFast][index], ma[common.maMiddle][index], ma[common.maTrend][index], ma[common.maLong][index], history[index - 1]?.high].every(finite) && ma[common.maFast][index] > ma[common.maMiddle][index] && ma[common.maMiddle][index] > ma[common.maTrend][index] && ma[common.maTrend][index] > ma[common.maLong][index] && row.close > history[index - 1]?.high,
        limit_rsi_pullback_resonance: rsiStrength,
        limit_cci_breakout_resonance: indicators.crossedAbove(cci[index - 1], cfg("cci_breakout").cciThreshold, cci[index], cfg("cci_breakout").cciThreshold),
        limit_roc_reclaim_resonance: rocStrength,
        limit_emv_dryup_resonance: finite(emv[index]) && finite(emv[index - 1]) && emv[index] > 0 && emv[index] > emv[index - 1],
        limit_mfi_pullback_resonance: mfiStrength,
        limit_donchian_breakout_resonance: finite(channel.upper[index]) && finite(channel.upper[index - 1]) && row.close > channel.upper[index] && history[index - 1]?.close <= channel.upper[index - 1],
        limit_rsi_mfi_resonance: strength(dualRsi, index, cfg("rsi_mfi").rsiThreshold, cfg("rsi_mfi").maxRsi) && strength(dualMfi, index, cfg("rsi_mfi").mfiThreshold, cfg("rsi_mfi").maxMfi),
        limit_cci_roc_resonance: strength(dualCci, index, cfg("cci_roc").cciThreshold) && strength(dualRoc, index, 0)
      }
    };
  }
  return output;
}

function attachCombinationEvidence(feature, prepared) {
  if (!prepared) return feature;
  const common = prepared.eligible && prepared.dataValid && prepared.calendarComplete && prepared.trend &&
    Boolean(prepared.limit) && prepared.limit.date === feature.eventDate && feature.heldSupport === true && feature.riskVeto === true;
  const relativeCommon = prepared.eligible && prepared.dataValid && prepared.calendarComplete && prepared.trend &&
    feature.daysSinceLimit >= selectionRules.relativeDefinition.parameters.recentLimitMinAge &&
    feature.daysSinceLimit <= selectionRules.relativeDefinition.parameters.recentLimitMaxAge &&
    Boolean(prepared.relativeLimit) && prepared.relativeLimit.date === feature.eventDate && feature.heldSupport === true && feature.riskVeto === true;
  // Key by stable identity, never by catalog position. Reordering metadata
  // cannot silently change which price pattern a combination requires.
  const shapes = {
    limit_macd_pullback_resonance: feature.limitMa10Pullback,
    limit_boll_breakout_resonance: feature.secondBreakout,
    limit_obv_breakout_resonance: feature.secondBreakout,
    limit_dmi_reclaim_resonance: feature.limitMa10Pullback || feature.maReclaimAfterLimit,
    limit_kdj_dryup_resonance: feature.volumeDryupRebound,
    limit_gap_ma_resonance: feature.limitGapHold,
    limit_rsi_pullback_resonance: feature.limitMa10Pullback,
    limit_cci_breakout_resonance: feature.secondBreakout,
    limit_roc_reclaim_resonance: feature.maReclaimAfterLimit,
    limit_emv_dryup_resonance: feature.volumeDryupRebound,
    limit_mfi_pullback_resonance: feature.limitMa10Pullback,
    limit_donchian_breakout_resonance: feature.secondBreakout,
    limit_rsi_mfi_resonance: feature.volumeDryupRebound,
    limit_cci_roc_resonance: feature.maReclaimAfterLimit
  };
  const matches = {};
  for (let i = 0; i < catalog.length; i += 1) {
    const entry = catalog[i];
    matches[entry.id] = {
      shape: shapes[entry.id] === true,
      confirmation: prepared.confirmations[entry.id] === true && (entry.id !== "limit_gap_ma_resonance" ||
        (finite(feature.volumeRatio) && feature.volumeRatio >= entry.parameters.minVolumeRatio && feature.volumeRatio <= entry.parameters.maxVolumeRatio))
    };
  }
  return { ...feature, relativeStrength: { ...prepared.relativeStrength,
    passed: Boolean(relativeCommon && prepared.relativeStrength?.passed) }, signalCombinations: { common: Boolean(common), limit: prepared.limit,
    dataValid: prepared.dataValid, calendarComplete: prepared.calendarComplete, indicators: prepared.indicators,
    matches } };
}

const definitions = catalog.map(entry => ({
  ...entry, type: "composite", components: ["recent_limit_trend_gate", `${entry.id}:shape`, entry.technicalId],
  componentNames: ["近期涨停上升趋势", entry.shapeLabel, entry.technicalLabel],
  voteRule: "近期涨停趋势共同门槛、涨停后形态、技术确认三项同时成立；不以多数票替代必要条件",
  matches: feature => feature?.signalCombinations?.common === true && feature.riskVeto !== false &&
    feature.signalCombinations.matches[entry.id]?.shape === true && feature.signalCombinations.matches[entry.id]?.confirmation === true,
  reasons: feature => [entry.shapeLabel, entry.technicalLabel,
    `涨停证据 ${feature.signalCombinations.limit.date}，限价 ${feature.signalCombinations.limit.upperLimit}（${feature.signalCombinations.limit.source === "provided_upper_limit" ? "输入限价字段，来源待核验" : "按板块常规规则推算，待核验"}）`],
  componentEvidence: feature => [
    { id: "recent_limit_trend_gate", name: "近期涨停上升趋势", passed: feature.signalCombinations?.common === true },
    { id: `${entry.id}:shape`, name: entry.shapeLabel, passed: feature.signalCombinations?.matches[entry.id]?.shape === true },
    { id: entry.technicalId, name: entry.technicalLabel, passed: feature.signalCombinations?.matches[entry.id]?.confirmation === true }
  ].map(item => ({ ...item, source: "ohlcv_rule_engine", sourceDate: feature.date || "" }))
}));

module.exports = { definitions, prepareCombinationTimeline, attachCombinationEvidence, limitEvidenceAt };
