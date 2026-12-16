"use strict";

const signalCombinations = require("../strategy-signal-combinations.cjs");
const selectionRules = require("../strategy-selection-rules.cjs");
const { legacyFactorSnapshot } = require("../strategy-intelligence.cjs");
const { intervalPriceBasisIssue, priceBasisIssueAt } = require("../quant-history-safety.cjs");
const fieldRules = require("../strategy-field-rules.cjs");
const {
  finite,
  numberOrNull,
  round,
  average,
  normalizeDate,
  isLimitUpAt,
  meanClose,
  volumeAverage,
  averageRangePercent,
  averageRangePercentWindow,
  detectLimitIndices
} = require("./math-and-series.cjs");

/**
 * 下跌后放量大阳反弹、次日平量微涨微跌（v1.1.0：加入“不破大阳最低价”，去掉涨停日支撑否决；固定参数）：
 *   T-1 大阳：涨幅≥5%、收阳且实体≥3%，成交量≥此前5日均量1.8倍；
 *   T-1 之前处于下跌：T-2 收盘较此前20日最高收盘回落≥10%；
 *   T（信号日）：成交量为大阳日的0.8–1.25倍，涨跌幅在±2%以内，最低价不跌破大阳日最低价。
 * 这套形态自带承接判断，不套用“涨停日支撑”否决：大阳之前的下跌本来就会跌破更早涨停日的低点。
 * 只用到 T 及之前的日线。
 */
const VOLUME_REBOUND_HOLD = Object.freeze({ declineLookback: 20, minDeclinePercent: 10, minBigYangChangePercent: 5,
  minBigYangBodyPercent: 3, volumeBaseSessions: 5, minBigYangVolumeRatio: 1.8, minHoldVolumeRatio: 0.8, maxHoldVolumeRatio: 1.25,
  maxHoldChangePercent: 2 });

function volumeReboundHoldAt(history, index) {
  const cfg = VOLUME_REBOUND_HOLD;
  const empty = { passed: false };
  if (index < cfg.declineLookback + 2) return empty;
  const today = history[index], yang = history[index - 1], before = history[index - 2];
  const num = (value) => (finite(value) ? Number(value) : null);
  const [todayClose, todayVolume, todayLow, yangOpen, yangClose, yangVolume, yangLow, beforeClose] =
    [today?.close, today?.volume, today?.low, yang?.open, yang?.close, yang?.volume, yang?.low, before?.close].map(num);
  if (![todayClose, todayVolume, todayLow, yangOpen, yangClose, yangVolume, yangLow, beforeClose].every((value) => value !== null && value > 0)) return empty;
  const highBefore = Math.max(...history.slice(index - 1 - cfg.declineLookback, index - 1).map((row) => Number(row.close)).filter(Number.isFinite));
  const declinePercent = finite(highBefore) && highBefore > 0 ? (1 - beforeClose / highBefore) * 100 : null;
  const baseVolume = volumeAverage(history, index - 1 - cfg.volumeBaseSessions, index - 1);
  const bigYangChangePercent = (yangClose / beforeClose - 1) * 100;
  const bigYangBodyPercent = ((yangClose - yangOpen) / beforeClose) * 100;
  const bigYangVolumeRatio = baseVolume ? yangVolume / baseVolume : null;
  const holdVolumeRatio = todayVolume / yangVolume;
  const holdChangePercent = (todayClose / yangClose - 1) * 100;
  const passed = declinePercent !== null && declinePercent >= cfg.minDeclinePercent &&
    bigYangChangePercent >= cfg.minBigYangChangePercent && yangClose > yangOpen && bigYangBodyPercent >= cfg.minBigYangBodyPercent &&
    bigYangVolumeRatio !== null && bigYangVolumeRatio >= cfg.minBigYangVolumeRatio &&
    holdVolumeRatio >= cfg.minHoldVolumeRatio && holdVolumeRatio <= cfg.maxHoldVolumeRatio &&
    Math.abs(holdChangePercent) <= cfg.maxHoldChangePercent && todayLow >= yangLow;
  return { passed, heldBigYangLow: todayLow >= yangLow, bigYangDate: yang.date, bigYangLow: yangLow, declinePercent, bigYangChangePercent, bigYangBodyPercent, bigYangVolumeRatio, holdVolumeRatio, holdChangePercent };
}

/**
 * 游资经典打法（固定规则，2026-10-29 新增）。只用到 index 及之前的日线；涨停按交易所规则识别。
 *  - 首阴反包：连续涨停≥2板后出现第一根阴线（首阴），次日阳线收复首阴开盘价，当日涨幅≥5%。
 *  - 断板弱转强：连续涨停≥2板后断板（未涨停），次日高开且收盘站上断板日最高价，收在日内上部。
 *  - 一进二：前一日首板（此前一日未涨停）、今日再封涨停成为2连板，两天都不是一字板。
 *  - 龙回头：近20日最近一段≥3连板的龙头，从高点回调15%–40%后，出现缩量阳线企稳且不破首板启动价（回调期间每个满足条件的企稳日都会选出）。
 */
const YOUZI = Object.freeze({ minStreak: 2, reclaimMinReturnPercent: 5, w2sMinClosePosition: 0.7,
  dragonMinStreak: 3, dragonMinDays: 3, dragonMaxDays: 20, dragonMinPullback: 15, dragonMaxPullback: 40, dragonMaxVolumeRatio: 1.2, dragonMinClosePosition: 0.6 });

function youziPatternsAt(history, index, code, name, precomputedLimitStreak = null) {
  const none = { firstNegativeReclaim: null, brokenBoardWeakToStrong: null, firstToSecondBoard: null, dragonPullback: null };
  if (index < 25) return none;
  const limitAt = precomputedLimitStreak
    ? (i => i >= 1 && i < precomputedLimitStreak.length && precomputedLimitStreak[i] > 0)
    : (i => isLimitUpAt(history, i, code, name));
  const streakEndingAt = precomputedLimitStreak
    ? (i => (i >= 1 && i < precomputedLimitStreak.length ? precomputedLimitStreak[i] : 0))
    : (i => { let count = 0; for (let k = i; k >= 1 && limitAt(k); k -= 1) count += 1; return count; });
  const today = history[index], yesterday = history[index - 1];
  const num = value => Number(value);
  const result = { ...none };
  const priorStreak = streakEndingAt(index - 2);
  const yesterdayLimit = limitAt(index - 1), todayLimit = limitAt(index);
  if (priorStreak >= YOUZI.minStreak && !yesterdayLimit) {
    const todayReturn = (num(today.close) / num(yesterday.close) - 1) * 100;
    if (num(yesterday.close) < num(yesterday.open) && num(today.close) > num(today.open) && num(today.close) >= num(yesterday.open) && todayReturn >= YOUZI.reclaimMinReturnPercent) {
      result.firstNegativeReclaim = { streak: priorStreak, negativeDate: yesterday.date, todayReturn };
    }
    const range = num(today.high) - num(today.low);
    const closePosition = range > 0 ? (num(today.close) - num(today.low)) / range : 1;
    if (num(today.open) > num(yesterday.close) && num(today.close) >= num(yesterday.high) && closePosition >= YOUZI.w2sMinClosePosition) {
      result.brokenBoardWeakToStrong = { streak: priorStreak, brokenDate: yesterday.date, gapPercent: (num(today.open) / num(yesterday.close) - 1) * 100 };
    }
  }
  const onePrice = row => num(row.high) === num(row.low);
  if (todayLimit && yesterdayLimit && !limitAt(index - 2) && !onePrice(today) && !onePrice(yesterday)) {
    result.firstToSecondBoard = { firstBoardDate: yesterday.date };
  }
  // 龙回头：找最近一段≥3连板（结束于 3–20 个交易日前）。
  for (let end = index - YOUZI.dragonMinDays; end >= Math.max(1, index - YOUZI.dragonMaxDays); end -= 1) {
    const streak = streakEndingAt(end);
    if (streak < YOUZI.dragonMinStreak) continue;
    if (limitAt(end + 1)) continue; // 只取连板段的最后一板
    const start = end - streak + 1;
    const launch = num(history[start - 1]?.close);
    // 高点取连板结束到昨天（不含今天）；回调低点只算高点之后；今天已收复高点的不算「回头」。
    let peakIndex = end;
    for (let at = end + 1; at < index; at += 1) if (num(history[at].high) > num(history[peakIndex].high)) peakIndex = at;
    const peak = num(history[peakIndex].high);
    let trough = Infinity;
    for (let at = peakIndex + 1; at <= index; at += 1) {
      const lowVal = num(history[at].low);
      if (lowVal < trough) trough = lowVal;
    }
    const pullback = peak > 0 && Number.isFinite(trough) && num(today.high) < peak ? (1 - trough / peak) * 100 : null;
    const base = volumeAverage(history, index - 5, index);
    const volumeRatio = base && finite(today.volume) ? num(today.volume) / base : null;
    const range = num(today.high) - num(today.low);
    const closePosition = range > 0 ? (num(today.close) - num(today.low)) / range : 1;
    if (pullback !== null && pullback >= YOUZI.dragonMinPullback && pullback <= YOUZI.dragonMaxPullback &&
        launch > 0 && trough >= launch && num(today.close) > num(today.open) && num(today.close) > num(yesterday.close) &&
        closePosition >= YOUZI.dragonMinClosePosition && volumeRatio !== null && volumeRatio <= YOUZI.dragonMaxVolumeRatio) {
      result.dragonPullback = { streak, peakDate: history[end].date, pullbackPercent: pullback, volumeRatio, daysSincePeak: index - end, pullbackLow: trough, launchPrice: launch };
    }
    break;
  }
  return result;
}

/**
 * 底部趋势（1.6.43）：最近 15 个交易日内的「底部首板」——当日首板、涨停收盘不高于 MA20 的 105%、
 * 板前 60 日涨幅不为正（与低位首板同一口径）。之后再出涨停也保留这个起点。
 * 2021-01 至 2026-10 全A日线实测：底部首板之后，股价离 60 日线越远（跌得越深）后续 20 日相对同日涨停股池越强，
 * 两段年份方向一致；离 60 日线不到 5% 的“浅底”首板反而跑输（见 报告/底部涨停趋势策略实测_1.6.43）。
 * 只用到 index 及之前的日线。
 */
const BOTTOM_TREND = Object.freeze({ lookback: 15, deepMa60GapPercent: -15, reclaimMa60GapPercent: -10, quietBoardVolumeRatio: 1.2,
  pullbackMaxVolumeRatio: 1, pullbackWindow: [1, 10], reclaimWindow: [3, 15] });

function bottomTrendFeatures(history, index, limitIndices, ma10, priorDayMa10, volumeRatio) {
  const current = history[index];
  const close = Number(current?.close);
  const ma60 = index >= 59 ? meanClose(history, index, 60) : null;
  const ma60GapPercent = ma60 && close > 0 ? (close / ma60 - 1) * 100 : null;
  let origin = null;
  for (let cursor = limitIndices.length - 1; cursor >= 0; cursor -= 1) {
    const board = limitIndices[cursor];
    if (index - board > BOTTOM_TREND.lookback) break;
    if (board < 60 || (cursor > 0 && limitIndices[cursor - 1] === board - 1)) continue;
    const boardClose = Number(history[board]?.close);
    const boardMa20 = meanClose(history, board, 20);
    const base60 = Number(history[board - 60]?.close);
    if (!(boardClose > 0) || !boardMa20 || !(base60 > 0)) continue;
    if (boardClose <= boardMa20 * (1 + fieldRules.LOW_FIRST_BOARD.maxMa20ExtensionPercent / 100) && (boardClose / base60 - 1) * 100 <= fieldRules.LOW_FIRST_BOARD.maxReturn60Percent) {
      origin = board;
      break;
    }
  }
  if (origin === null) return { bottomBoardDays: null, ma60GapPercent };
  const board = history[origin];
  const preVolume = volumeAverage(history, origin - 5, origin);
  const after = history.slice(origin + 1, index + 1);
  const lowSince = after.length ? Math.min(...after.map(row => Number(row.low))) : null;
  return {
    bottomBoardDays: index - origin,
    bottomBoardDate: String(board.date || ""),
    bottomBoardClose: Number(board.close),
    bottomBoardLow: Number(board.low),
    bottomBoardVolumeRatio: preVolume && finite(board.volume) ? Number(board.volume) / preVolume : null,
    bottomHeldLow: lowSince === null ? true : lowSince >= Number(board.low) * 0.995,
    limitsSinceBottom: limitIndices.filter(item => item > origin && item < index).length,
    ma60GapPercent,
    ma10GapPercent: ma10 && close > 0 ? (close / ma10 - 1) * 100 : null,
    bottomMa10Reclaim: Boolean(ma10 && priorDayMa10 && index >= 1 && Number(history[index - 1]?.close) < priorDayMa10 && close >= ma10),
    bottomVolumeRatio: volumeRatio
  };
}

/** 底部首板之后的非涨停日：起点之后没有再涨停（不追二波板，实测跑输）。 */
const quietSinceBottom = feature => feature.isCurrentLimit !== true && feature.limitsSinceBottom === 0;
const inWindow = (value, [low, high]) => Number.isInteger(value) && value >= low && value <= high;
/** 连板后缩量回调（2026-11-05 全A实测）：连板（≥2板）结束后 3–10 天，之后日均量不到涨停日的 60%，且始终守住涨停日最低价。 */
const STREAK_PULLBACK = Object.freeze({ window: [3, 10], minBoards: 2, maxPostVolumeRatio: 0.6 });
const bottomReasons = feature => [
  feature.bottomBoardDate ? `底部首板 ${feature.bottomBoardDate}（${feature.bottomBoardDays} 个交易日前）` : "",
  finite(feature.ma60GapPercent) ? `收盘低于MA60 ${round(Math.abs(feature.ma60GapPercent), 1)}%` : ""
].filter(Boolean);

function featureSnapshot(
  history,
  index,
  code,
  name,
  limitIndicesThroughCurrent = null,
  combinationTimeline = null,
  rangeHasBasisIssue = null,
  precomputedLimitStreak = null
) {
  const current = history[index];
  if (!current || index < 1) return null;
  const previous = history[index - 1];
  const limitIndices = Array.isArray(limitIndicesThroughCurrent)
    ? limitIndicesThroughCurrent
    : detectLimitIndices(history, code, name, index);
  const latestLimitIndex = limitIndices.at(-1);
  const isCurrentLimit = latestLimitIndex === index;
  const hasRecentLimit =
    Number.isInteger(latestLimitIndex) && index - latestLimitIndex <= 20;
  const eventIndex = hasRecentLimit ? latestLimitIndex : null;
  // The 80-session technical gate is shorter than the low-position input:
  // a recent event also consumes up to 100 bars BEFORE that event. Do not
  // compare prices across a known basis break in either consumed window.
  const priceWindowStart = Math.max(1, Math.min(index - 79,
    Number.isInteger(eventIndex) ? eventIndex - selectionRules.LOW_POSITION.lookback + 1 : index));
  const hasIssue = typeof rangeHasBasisIssue === "function"
    ? rangeHasBasisIssue(priceWindowStart, index)
    : Boolean(intervalPriceBasisIssue(history, priceWindowStart, index, code, name));
  if (hasIssue) return null;
  const event = Number.isInteger(eventIndex) ? history[eventIndex] : null;
  const daysSinceLimit = Number.isInteger(eventIndex) ? index - eventIndex : null;
  const preLimitRows = event
    ? history.slice(Math.max(0, eventIndex - 20), eventIndex)
    : [];
  const preBoxHigh = preLimitRows.length >= 10
    ? Math.max(...preLimitRows.map((row) => Number(row.high)))
    : null;
  const preBoxLow = preLimitRows.length >= 10
    ? Math.min(...preLimitRows.map((row) => Number(row.low)))
    : null;
  const boxWidth =
    preBoxHigh && preBoxLow ? ((preBoxHigh / preBoxLow) - 1) * 100 : null;
  const preLimitBase = eventIndex >= 20 ? Number(history[eventIndex - 20]?.close) : null;
  const preLimitReference = eventIndex >= 1 ? Number(history[eventIndex - 1]?.close) : null;
  const preLimitReturn20 =
    preLimitBase && preLimitReference
      ? ((preLimitReference / preLimitBase) - 1) * 100
      : null;
  const eventPreVolume = event
    ? volumeAverage(history, eventIndex - 5, eventIndex)
    : null;
  const eventVolumeRatio =
    eventPreVolume && finite(event?.volume)
      ? Number(event.volume) / eventPreVolume
      : null;
  const previousVolume = volumeAverage(history, index - 5, index);
  const volumeRatio =
    previousVolume && finite(current.volume)
      ? Number(current.volume) / previousVolume
      : null;
  const closePosition =
    Number(current.high) > Number(current.low)
      ? (Number(current.close) - Number(current.low)) /
        (Number(current.high) - Number(current.low))
      : Number(current.close) >= Number(current.open) ? 1 : 0;
  const recentRows = event ? history.slice(eventIndex, index + 1) : [];
  const heldSupport =
    event && recentRows.length
      ? Math.min(...recentRows.map((row) => Number(row.low))) >= Number(event.low) * 0.995
      : null;
  const maxDrawdownSinceLimit =
    event && recentRows.length
      ? Math.min(...recentRows.map((row) => ((Number(row.low) / Number(event.close)) - 1) * 100))
      : null;
  const postRows =
    event && index > eventIndex
      ? history.slice(eventIndex + 1, index + 1)
      : [];
  const postVolumeAverage = average(
    postRows.map((row) => finite(row.volume) ? Number(row.volume) : null).filter(Number.isFinite)
  );
  const postVolumeRatio =
    postVolumeAverage && finite(event?.volume)
      ? postVolumeAverage / Number(event.volume)
      : null;
  const preVolatility = event
    ? averageRangePercentWindow(history, Math.max(0, eventIndex - 10), eventIndex)
    : null;
  const postVolatility = postRows.length ? averageRangePercent(postRows) : null;
  const postHigh =
    postRows.length > 1
      ? Math.max(...postRows.slice(0, -1).map((row) => Number(row.high)))
      : null;
  const postRangeHigh = postRows.length
    ? Math.max(...postRows.map((row) => Number(row.high)))
    : null;
  const postRangeLow = postRows.length
    ? Math.min(...postRows.map((row) => Number(row.low)))
    : null;
  const postRangePercent =
    postRangeHigh && postRangeLow
      ? ((postRangeHigh / postRangeLow) - 1) * 100
      : null;
  let consecutiveBoards = 0;
  if (Number.isInteger(eventIndex)) {
    for (let cursor = eventIndex; cursor >= 1 && isLimitUpAt(history, cursor, code, name); cursor -= 1) {
      consecutiveBoards += 1;
    }
  }
  const previousLimitIndex =
    limitIndices.length >= 2 ? limitIndices[limitIndices.length - 2] : null;
  const daysBetweenLimits =
    Number.isInteger(eventIndex) && Number.isInteger(previousLimitIndex)
      ? eventIndex - previousLimitIndex
      : null;
  const previousLimit = Number.isInteger(previousLimitIndex)
    ? history[previousLimitIndex]
    : null;
  const priorLimitCount60 = Number.isInteger(eventIndex)
    ? limitIndices.filter(
      (limitIndex) =>
        limitIndex < eventIndex &&
        limitIndex >= Math.max(1, eventIndex - 60) &&
        limitIndex < eventIndex - 1
    ).length
    : null;
  const ma5 = meanClose(history, index, 5);
  const ma10 = meanClose(history, index, 10);
  const ma20 = meanClose(history, index, 20);
  const previousMa5 = meanClose(history, index - 3, 5);
  const priorDayMa10 = meanClose(history, index - 1, 10);
  const preEventClose =
    Number.isInteger(eventIndex) && eventIndex >= 1
      ? Number(history[eventIndex - 1]?.close)
      : null;
  const eventGapPercent =
    event && preEventClose
      ? ((Number(event.open) / preEventClose) - 1) * 100
      : null;
  const gapHeld =
    event &&
    preEventClose &&
    eventGapPercent >= 1 &&
    recentRows.length > 1
      ? Math.min(...recentRows.map((row) => Number(row.low))) >= preEventClose * 1.001
      : false;
  const currentReturn =
    Number(previous?.close) > 0
      ? ((Number(current.close) / Number(previous.close)) - 1) * 100
      : null;
  const return3 =
    index >= 3 && Number(history[index - 3]?.close) > 0
      ? ((Number(current.close) / Number(history[index - 3].close)) - 1) * 100
      : null;
  const lastThreeVolume = volumeAverage(history, index - 2, index + 1);
  const priorTenVolume = volumeAverage(history, index - 12, index - 2);
  const threeDayVolumeRatio =
    lastThreeVolume && priorTenVolume ? lastThreeVolume / priorTenVolume : null;
  const touchesMa10 =
    ma10 &&
    Number(current.low) <= ma10 * 1.02 &&
    Number(current.low) >= ma10 * 0.965 &&
    Number(current.close) >= ma10;
  const ma10Reclaim =
    ma10 &&
    priorDayMa10 &&
    Number(previous.close) < priorDayMa10 &&
    Number(current.close) >= ma10;
  const eventRange =
    event ? Number(event.high) - Number(event.low) : null;
  const eventLowerShadowRatio =
    event && eventRange > 0
      ? (Math.min(Number(event.open), Number(event.close)) - Number(event.low)) /
        eventRange
      : null;
  const originBreakout =
    isCurrentLimit &&
    consecutiveBoards === 1 &&
    preLimitRows.length >= 15 &&
    boxWidth !== null &&
    boxWidth <= 18 &&
    Number(current.close) >= Number(preBoxHigh) * 0.995 &&
    eventVolumeRatio !== null &&
    eventVolumeRatio >= 0.9 &&
    eventVolumeRatio <= 3.5 &&
    (preLimitReturn20 === null || preLimitReturn20 <= 15);
  const vcpCompression =
    daysSinceLimit !== null &&
    daysSinceLimit >= 3 &&
    daysSinceLimit <= 12 &&
    postRows.length >= 3 &&
    heldSupport === true &&
    postVolumeRatio !== null &&
    postVolumeRatio <= 0.78 &&
    postVolatility !== null &&
    preVolatility !== null &&
    postVolatility <= preVolatility * 0.9 &&
    maxDrawdownSinceLimit >= -12;
  const secondBreakout =
    daysSinceLimit !== null &&
    daysSinceLimit >= 3 &&
    daysSinceLimit <= 15 &&
    postHigh !== null &&
    Number(current.close) > postHigh * 1.001 &&
    volumeRatio !== null &&
    volumeRatio >= 1.05 &&
    volumeRatio <= 2.5 &&
    heldSupport === true;
  const reclaimedEventClose =
    event &&
    Number(previous.close) < Number(event.close) &&
    Number(current.close) >= Number(event.close);
  const lowOpenRecovery =
    Number(current.open) < Number(previous.close) &&
    Number(current.close) > Number(previous.high);
  const weakToStrong =
    daysSinceLimit !== null &&
    daysSinceLimit >= 1 &&
    daysSinceLimit <= 10 &&
    heldSupport === true &&
    Number(current.close) > Number(current.open) &&
    closePosition >= 0.72 &&
    (volumeRatio === null || volumeRatio <= 2) &&
    Boolean(reclaimedEventClose || lowOpenRecovery);
  const trendFirstBoard =
    isCurrentLimit &&
    consecutiveBoards === 1 &&
    Boolean(ma5 && ma10 && ma20 && ma5 > ma10 && ma10 > ma20) &&
    Boolean(ma5 && previousMa5 && ma5 > previousMa5) &&
    eventVolumeRatio !== null &&
    eventVolumeRatio >= 0.8 &&
    eventVolumeRatio <= 2.8 &&
    (preLimitReturn20 === null ||
      (preLimitReturn20 >= -10 && preLimitReturn20 <= 20));
  const lowVolumeFirstBoard =
    isCurrentLimit &&
    consecutiveBoards === 1 &&
    eventVolumeRatio !== null &&
    eventVolumeRatio >= 0.5 &&
    eventVolumeRatio <= 1.08 &&
    Boolean(ma20 && Number(current.close) > ma20) &&
    (preLimitReturn20 === null || preLimitReturn20 <= 18);
  const limitGapHold =
    daysSinceLimit !== null &&
    daysSinceLimit >= 1 &&
    daysSinceLimit <= 8 &&
    gapHeld === true &&
    Number(current.close) >= Number(event.close) * 0.97 &&
    heldSupport === true &&
    (postVolumeRatio === null || postVolumeRatio <= 1);
  const limitMa10Pullback =
    daysSinceLimit !== null &&
    daysSinceLimit >= 2 &&
    daysSinceLimit <= 15 &&
    touchesMa10 === true &&
    heldSupport === true &&
    closePosition >= 0.55 &&
    (volumeRatio === null || volumeRatio <= 1.35);
  const volumeDryupRebound =
    daysSinceLimit !== null &&
    daysSinceLimit >= 2 &&
    daysSinceLimit <= 12 &&
    heldSupport === true &&
    postVolumeRatio !== null &&
    postVolumeRatio <= 0.68 &&
    Number(current.close) > Number(current.open) &&
    closePosition >= 0.65 &&
    (volumeRatio === null || volumeRatio <= 1.15);
  const doubleLimitRelay =
    isCurrentLimit &&
    consecutiveBoards === 1 &&
    daysBetweenLimits !== null &&
    daysBetweenLimits >= 3 &&
    daysBetweenLimits <= 20 &&
    previousLimit &&
    Number(current.close) > Number(previousLimit.close) &&
    Math.min(...history.slice(previousLimitIndex, index + 1).map(row => Number(row.low))) >= Number(previousLimit.low) * 0.95 &&
    eventVolumeRatio !== null &&
    eventVolumeRatio >= 0.75 &&
    eventVolumeRatio <= 3.2;
  const highTightFlag =
    daysSinceLimit !== null &&
    daysSinceLimit >= 2 &&
    daysSinceLimit <= 12 &&
    postRows.length >= 2 &&
    postRangePercent !== null &&
    postRangePercent <= 8 &&
    postVolumeRatio !== null &&
    postVolumeRatio <= 0.85 &&
    Number(current.close) >= Number(event.close) * 0.96 &&
    heldSupport === true &&
    Boolean(ma5 && ma10 && ma5 >= ma10);
  const maReclaimAfterLimit =
    daysSinceLimit !== null &&
    daysSinceLimit >= 2 &&
    daysSinceLimit <= 15 &&
    ma10Reclaim === true &&
    heldSupport === true &&
    Number(current.close) > Number(current.open) &&
    closePosition >= 0.62 &&
    (volumeRatio === null || volumeRatio <= 1.8);
  const longLowerShadowLimit =
    isCurrentLimit &&
    eventLowerShadowRatio !== null &&
    eventLowerShadowRatio >= 0.25 &&
    Number(current.open) < Number(current.close) * 0.995 &&
    closePosition >= 0.95 &&
    eventVolumeRatio !== null &&
    eventVolumeRatio >= 1.1 &&
    eventVolumeRatio <= 3;

  const volumeReboundHold = volumeReboundHoldAt(history, index);
  const youzi = youziPatternsAt(history, index, code, name, precomputedLimitStreak);
  const result = {
    firstNegativeReclaim: Boolean(youzi.firstNegativeReclaim),
    brokenBoardWeakToStrong: Boolean(youzi.brokenBoardWeakToStrong),
    firstToSecondBoard: Boolean(youzi.firstToSecondBoard),
    dragonPullback: Boolean(youzi.dragonPullback),
    youziDetail: youzi,
    date: current.date,
    latest: Number(current.close),
    volumeReboundHold: volumeReboundHold.passed === true,
    volumeReboundHoldDetail: volumeReboundHold.passed ? volumeReboundHold : null,
    isCurrentLimit,
    eventIndex,
    eventDate: event?.date || "",
    eventLow: event ? Number(event.low) : null,
    daysSinceLimit,
    previousLimitIndex,
    daysBetweenLimits,
    consecutiveBoards,
    priorLimitCount60,
    preLimitReturn20,
    preLimitPosition: Number.isInteger(eventIndex) ? selectionRules.preLimitRangePosition(history, eventIndex) : null,
    preBoxHigh,
    preBoxLow,
    boxWidth,
    eventVolumeRatio,
    volumeRatio,
    postVolumeRatio,
    preVolatility,
    postVolatility,
    postRangePercent,
    closePosition,
    eventGapPercent,
    gapHeld,
    currentReturn,
    return3,
    threeDayVolumeRatio,
    touchesMa10,
    ma10Reclaim,
    eventLowerShadowRatio,
    heldSupport,
    maxDrawdownSinceLimit,
    ma5,
    ma10,
    ma20,
    maBull: Boolean(ma5 && ma10 && ma20 && ma5 > ma10 && ma10 > ma20),
    ma5SlopeUp: Boolean(ma5 && previousMa5 && ma5 > previousMa5),
    originBreakout,
    vcpCompression,
    secondBreakout,
    weakToStrong,
    trendFirstBoard,
    lowVolumeFirstBoard,
    limitGapHold,
    limitMa10Pullback,
    volumeDryupRebound,
    doubleLimitRelay,
    highTightFlag,
    maReclaimAfterLimit,
    longLowerShadowLimit,
    riskVeto:
      heldSupport !== false &&
      (volumeRatio === null || volumeRatio <= 3) &&
      !(closePosition < 0.25 && volumeRatio !== null && volumeRatio > 1.5)
  };
  // 实测过热指标与低位判断（strategy-field-rules）：只用到 index 及之前的日线。
  result.ma20 = ma20;
  result.ma20ExtensionPercent = ma20 ? (Number(current.close) / ma20 - 1) * 100 : null;
  const close60 = index >= 60 ? Number(history[index - 60]?.close) : null;
  result.return60Percent = close60 > 0 ? (Number(current.close) / close60 - 1) * 100 : null;
  const overheat = fieldRules.overheatAssessment(result);
  result.overheatFlags = overheat.flags;
  result.overheatCount = overheat.count;
  result.overheatVeto = overheat.veto;
  result.lowPositionBoard = isCurrentLimit && consecutiveBoards === 1 && fieldRules.isLowPositionBoard(result);
  Object.assign(result, bottomTrendFeatures(history, index, limitIndices, ma10, priorDayMa10, volumeRatio));
  result.securityCode = String(code || "");
  result.latestAmount = finite(current.amount) ? Number(current.amount) : null;
  result.onePriceToday = Boolean(isCurrentLimit && Number(current.high) === Number(current.low));
  const prepared = combinationTimeline || priceSafeCombinationTimeline(history, code, name);
  return withLegacyFactors(signalCombinations.attachCombinationEvidence(result, prepared[index]), history, index, code, name);
}

/**
 * Custom strategies read the 个股分析 daily factors. They are computed lazily
 * (only when a custom strategy asks) from the same bars up to `index`, and
 * kept non-enumerable so snapshots, spreads and reports are unchanged.
 */
function withLegacyFactors(feature, history, index, code, name) {
  if (!feature || typeof feature !== "object") return feature;
  let cached;
  Object.defineProperty(feature, "legacyFactors", {
    configurable: true, enumerable: false,
    get() {
      if (cached === undefined) {
        // Legacy factors allow an event up to 59 sessions old. Validate its
        // own pre-event range only when a user strategy actually reads them.
        let eventIndex = -1;
        for (let i = index; i >= Math.max(1, index - 59); i--) {
          if (isLimitUpAt(history, i, code, name)) { eventIndex = i; break; }
        }
        const start = Math.max(1, eventIndex - selectionRules.LOW_POSITION.lookback + 1);
        cached = eventIndex >= 0 && intervalPriceBasisIssue(history, start, index, code, name)
          ? null : legacyFactorSnapshot(history, index, code, name);
      }
      return cached;
    }
  });
  return feature;
}

/**
 * Calculate the daily feature snapshots for one security once. The
 * visible limit-up index list grows with the day, so a snapshot can never see
 * a future limit-up event while the full history is being prepared up front.
 */
function priceSafeCombinationTimeline(history, code, name, benchmark = [], precomputedIssues = null, options = null) {
  const targetIndex = Number.isInteger(options?.targetIndex) ? options.targetIndex : null;
  if (targetIndex !== null && targetIndex >= 0 && targetIndex < history.length) {
    let segStart = 0;
    for (let index = targetIndex; index >= 1; index -= 1) {
      const issue = precomputedIssues ? precomputedIssues[index] : priceBasisIssueAt(history, index, code, name);
      if (issue) { segStart = index; break; }
    }
    const timeline = new Array(history.length);
    const segment = history.slice(segStart, targetIndex + 1);
    const preparedSeg = signalCombinations.prepareCombinationTimeline(segment, code, name, benchmark, {
      ...options,
      targetIndex: targetIndex - segStart
    });
    timeline[targetIndex] = preparedSeg[targetIndex - segStart];
    return timeline;
  }
  const timeline = [];
  let start = 0;
  // EMA/SMA and cumulative OBV otherwise retain pre-break prices indefinitely.
  // Restart at the new basis, retaining the same periods and warm-up gates.
  for (let index = 1; index <= history.length; index++) {
    const issue = index < history.length
      ? (precomputedIssues ? precomputedIssues[index] : priceBasisIssueAt(history, index, code, name))
      : null;
    if (index < history.length && !issue) continue;
    timeline.push(...signalCombinations.prepareCombinationTimeline(history.slice(start, index), code, name, benchmark, options || undefined));
    start = index;
  }
  return timeline;
}

function buildFeatureTimeline(history, code, name, benchmark = []) {
  const len = history.length;
  const timeline = new Array(len).fill(null);
  const issues = new Array(len).fill(null);
  for (let i = 1; i < len; i += 1) {
    issues[i] = priceBasisIssueAt(history, i, code, name);
  }
  const nextIssueIndex = new Int32Array(len).fill(-1);
  let nextIdx = -1;
  for (let i = len - 1; i >= 1; i -= 1) {
    if (issues[i]) nextIdx = i;
    nextIssueIndex[i] = nextIdx;
  }
  const rangeHasBasisIssue = (start, end) => {
    const s = Math.max(1, start);
    const e = Math.min(len - 1, end);
    if (s > e) return false;
    const hit = nextIssueIndex[s];
    return hit !== -1 && hit <= e;
  };
  const combinationTimeline = priceSafeCombinationTimeline(history, code, name, benchmark, issues);
  const allLimitIndices = detectLimitIndices(history, code, name);
  const limitMask = new Uint8Array(len);
  for (let i = 0; i < allLimitIndices.length; i += 1) {
    const idx = allLimitIndices[i];
    if (idx >= 1 && idx < len) limitMask[idx] = 1;
  }
  const limitStreak = new Int16Array(len);
  for (let i = 1; i < len; i += 1) {
    if (limitMask[i]) limitStreak[i] = limitStreak[i - 1] + 1;
  }
  const visibleLimitIndices = [];
  let limitCursor = 0;
  for (let index = 0; index < len; index += 1) {
    while (
      limitCursor < allLimitIndices.length &&
      allLimitIndices[limitCursor] <= index
    ) {
      visibleLimitIndices.push(allLimitIndices[limitCursor]);
      limitCursor += 1;
    }
    timeline[index] = featureSnapshot(
      history,
      index,
      code,
      name,
      visibleLimitIndices,
      combinationTimeline,
      rangeHasBasisIssue,
      limitStreak
    );
  }
  return timeline;
}

function candidateIdentity(candidate, fallbackCode = "") {
  const quote = candidate?.quote || {};
  const security = candidate?.security || {};
  const rawCode =
    candidate?.code ??
    candidate?.symbol ??
    quote?.code ??
    security?.code ??
    fallbackCode;
  const codeMatch = String(rawCode || "").match(/\d{6}/);
  const code = codeMatch ? codeMatch[0] : String(rawCode || "");
  return {
    code,
    name: String(candidate?.name ?? quote?.name ?? security?.name ?? code),
    industry: String(
      candidate?.industry ??
      candidate?.sector ??
      quote?.industry ??
      candidate?.concept ??
      ""
    )
  };
}

function historyEntries(historiesByCode) {
  if (historiesByCode instanceof Map) return [...historiesByCode.entries()];
  if (!historiesByCode || typeof historiesByCode !== "object") return [];
  return Object.entries(historiesByCode);
}

function historyForCode(historiesByCode, code) {
  if (historiesByCode instanceof Map) {
    return historiesByCode.get(code) ?? historiesByCode.get(String(code));
  }
  if (!historiesByCode || typeof historiesByCode !== "object") return undefined;
  return (
    historiesByCode[code] ??
    historiesByCode[String(code)] ??
    historiesByCode[`${code}.SH`] ??
    historiesByCode[`${code}.SZ`] ??
    historiesByCode[`${code}.BJ`]
  );
}

function candidateAnalysis(candidate) {
  return {
    ...(candidate?.quote?.analysis || {}),
    ...(candidate?.analysis || {})
  };
}

function enhanceCurrentFeature(baseFeature, candidate, _code, _name) {
  const analysis = candidateAnalysis(candidate);
  const changePct = numberOrNull(
    candidate?.changePct,
    candidate?.changePercent,
    candidate?.pctChange,
    candidate?.quote?.changePct,
    candidate?.quote?.changePercent
  );
  const tradingDaysSince = numberOrNull(candidate?.tradingDaysSince);
  const poolSaysCurrentLimit =
    candidate?.isLimitUp === true ||
    candidate?.limitUp === true ||
    tradingDaysSince === 0;
  const explicitHeldSupport =
    typeof analysis.heldSupport === "boolean"
      ? analysis.heldSupport
      : typeof candidate?.heldSupport === "boolean"
        ? candidate.heldSupport
        : null;
  const feature = {
    ...(baseFeature || {}),
    date:
      baseFeature?.date ||
      normalizeDate(candidate?.date ?? candidate?.tradeDate ?? candidate?.limitDate),
    latest: numberOrNull(
      candidate?.latest,
      candidate?.price,
      candidate?.close,
      candidate?.quote?.latest,
      candidate?.quote?.close,
      baseFeature?.latest
    ),
    changePct,
    currentReturn: changePct ?? baseFeature?.currentReturn ?? null,
    isCurrentLimit: Boolean(baseFeature?.isCurrentLimit || poolSaysCurrentLimit),
    daysSinceLimit: numberOrNull(
      baseFeature?.daysSinceLimit,
      tradingDaysSince,
      analysis.daysSinceLimit
    ),
    consecutiveBoards: numberOrNull(
      candidate?.consecutiveBoards,
      candidate?.limitStats?.consecutiveBoards,
      baseFeature?.consecutiveBoards
    ),
    priorLimitCount60: numberOrNull(
      analysis.eventCount60,
      candidate?.limitStats?.count !== undefined
        ? Math.max(0, Number(candidate.limitStats.count) - 1)
        : null,
      baseFeature?.priorLimitCount60
    ),
    preLimitReturn20: numberOrNull(
      analysis.preLimitReturn20,
      candidate?.preLimitReturn20,
      baseFeature?.preLimitReturn20
    ),
    boxWidth: numberOrNull(analysis.boxWidth, candidate?.boxWidth, baseFeature?.boxWidth),
    eventVolumeRatio: numberOrNull(
      analysis.limitVolumeRatio,
      candidate?.limitVolumeRatio,
      baseFeature?.eventVolumeRatio
    ),
    volumeRatio: numberOrNull(
      analysis.volumeRatio,
      candidate?.volumeRatio,
      baseFeature?.volumeRatio
    ),
    postVolumeRatio: numberOrNull(
      analysis.postVolumeRatio,
      candidate?.postVolumeRatio,
      baseFeature?.postVolumeRatio
    ),
    postRangePercent: numberOrNull(
      analysis.postRangePercent,
      candidate?.postRangePercent,
      baseFeature?.postRangePercent
    ),
    closePosition: numberOrNull(
      analysis.closePosition,
      candidate?.closePosition,
      baseFeature?.closePosition
    ),
    eventGapPercent: numberOrNull(
      analysis.eventGapPercent,
      candidate?.eventGapPercent,
      baseFeature?.eventGapPercent
    ),
    daysBetweenLimits: numberOrNull(
      analysis.daysBetweenLimits,
      candidate?.daysBetweenLimits,
      baseFeature?.daysBetweenLimits
    ),
    threeDayVolumeRatio: numberOrNull(
      analysis.threeDayVolumeRatio,
      candidate?.threeDayVolumeRatio,
      baseFeature?.threeDayVolumeRatio
    ),
    eventLowerShadowRatio: numberOrNull(
      analysis.eventLowerShadowRatio,
      candidate?.eventLowerShadowRatio,
      baseFeature?.eventLowerShadowRatio
    ),
    gapHeld:
      analysis.gapHeld === false
        ? false
        : baseFeature?.gapHeld ?? null,
    heldSupport:
      explicitHeldSupport === false
        ? false
        : baseFeature?.heldSupport ?? null,
    maxDrawdownSinceLimit: numberOrNull(
      analysis.maxDrawdown,
      candidate?.maxDrawdownSinceLimit,
      baseFeature?.maxDrawdownSinceLimit
    ),
    originBreakout: baseFeature?.originBreakout === true,
    vcpCompression: baseFeature?.vcpCompression === true,
    secondBreakout: baseFeature?.secondBreakout === true,
    weakToStrong: baseFeature?.weakToStrong === true,
    trendFirstBoard: baseFeature?.trendFirstBoard === true,
    lowVolumeFirstBoard: baseFeature?.lowVolumeFirstBoard === true,
    limitGapHold: baseFeature?.limitGapHold === true,
    limitMa10Pullback: baseFeature?.limitMa10Pullback === true,
    volumeDryupRebound: baseFeature?.volumeDryupRebound === true,
    volumeReboundHold: baseFeature?.volumeReboundHold === true,
    volumeReboundHoldDetail: baseFeature?.volumeReboundHoldDetail ?? null,
    firstNegativeReclaim: baseFeature?.firstNegativeReclaim === true,
    brokenBoardWeakToStrong: baseFeature?.brokenBoardWeakToStrong === true,
    firstToSecondBoard: baseFeature?.firstToSecondBoard === true,
    dragonPullback: baseFeature?.dragonPullback === true,
    youziDetail: baseFeature?.youziDetail ?? null,
    doubleLimitRelay: baseFeature?.doubleLimitRelay === true,
    highTightFlag: baseFeature?.highTightFlag === true,
    maReclaimAfterLimit: baseFeature?.maReclaimAfterLimit === true,
    longLowerShadowLimit: baseFeature?.longLowerShadowLimit === true,
    lowFirstBoard: baseFeature?.lowFirstBoard === true,
    matchSource: baseFeature ? "ohlcv" : "missing_ohlcv",
    riskVeto:
      analysis.riskVeto === false || candidate?.riskVeto === false
        ? false
        : baseFeature?.riskVeto ?? explicitHeldSupport !== false
  };
  if (finite(feature.ma20) && Number(feature.ma20) > 0 && finite(feature.latest)) {
    feature.ma20ExtensionPercent = (Number(feature.latest) / Number(feature.ma20) - 1) * 100;
  }
  const refreshedOverheat = fieldRules.overheatAssessment(feature);
  feature.overheatFlags = refreshedOverheat.flags;
  feature.overheatCount = refreshedOverheat.count;
  feature.overheatVeto = refreshedOverheat.veto;
  return feature;
}

module.exports = {
  VOLUME_REBOUND_HOLD,
  volumeReboundHoldAt,
  YOUZI,
  youziPatternsAt,
  BOTTOM_TREND,
  bottomTrendFeatures,
  quietSinceBottom,
  inWindow,
  STREAK_PULLBACK,
  bottomReasons,
  featureSnapshot,
  withLegacyFactors,
  priceSafeCombinationTimeline,
  buildFeatureTimeline,
  candidateIdentity,
  historyEntries,
  historyForCode,
  candidateAnalysis,
  enhanceCurrentFeature
};
