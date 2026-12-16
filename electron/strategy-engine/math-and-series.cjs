"use strict";

const { isLimitUpBar } = require("../price-limit-rules.cjs");
const { roundTripBps } = require("../backtest-costs.cjs");

const DEFAULT_OPTIONS = Object.freeze({
  horizonDays: 5,
  cooldownDays: 5,
  minSamples: 30,
  minOutOfSampleSamples: 9,
  minWinRate: 45,
  minAverageReturn: 0.2,
  maxDrawdown: -22,
  roundTripCostBps: roundTripBps(),
  outOfSampleRatio: 0.3,
  walkForwardFolds: 3,
  minWalkForwardFoldSamples: 3,
  minCurrentHistoryBars: 60,
  minReturnLowerBound: -0.25,
  maxStrategyOverlap: 0.72,
  optimizedMinVotes: 2,
  terminalHoldoutRatio: 0.2
});

function finite(value) {
  return value !== "" && value !== null && value !== undefined && Number.isFinite(Number(value));
}

function numberOrNull(...values) {
  for (const value of values) {
    if (value !== "" && value !== null && value !== undefined && finite(value)) {
      return Number(value);
    }
  }
  return null;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, Number(value)));
}

function round(value, digits = 3) {
  if (!Number.isFinite(value)) return null;
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

function roundNullable(value, digits = 3) {
  return finite(value) ? round(Number(value), digits) : null;
}

/**
 * Fail-closed confidence gate. A missing (null/undefined/""/non-finite) 95%
 * one-sided lower bound can never satisfy the minimum: an unavailable bound is
 * absence of evidence, not evidence of zero. Previously `Number(null) === 0`
 * let every "insufficient independent samples" case slip through the gate.
 */
function lowerBoundPasses(value, minimum) {
  if (value === null || value === undefined || value === "") return false;
  const number = Number(value);
  return Number.isFinite(number) && number >= Number(minimum);
}

function average(values) {
  const valid = values.filter(Number.isFinite);
  return valid.length
    ? valid.reduce((total, value) => total + value, 0) / valid.length
    : null;
}

function median(values) {
  const valid = values.filter(Number.isFinite).sort((left, right) => left - right);
  if (!valid.length) return null;
  const middle = Math.floor(valid.length / 2);
  return valid.length % 2
    ? valid[middle]
    : (valid[middle - 1] + valid[middle]) / 2;
}

function standardDeviation(values) {
  const valid = values.filter(Number.isFinite);
  if (valid.length < 2) return null;
  const mean = average(valid);
  const variance =
    valid.reduce((total, value) => total + (value - mean) ** 2, 0) /
    (valid.length - 1);
  return Math.sqrt(variance);
}

const MONTH_MAX_DAYS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
function isStrictIsoDate(text) {
  if (typeof text !== "string" || text.length !== 10 || text.charCodeAt(4) !== 45 || text.charCodeAt(7) !== 45) return false;
  for (const idx of [0, 1, 2, 3, 5, 6, 8, 9]) {
    const c = text.charCodeAt(idx);
    if (c < 48 || c > 57) return false;
  }
  const year = (text.charCodeAt(0) - 48) * 1000 + (text.charCodeAt(1) - 48) * 100 + (text.charCodeAt(2) - 48) * 10 + (text.charCodeAt(3) - 48);
  const month = (text.charCodeAt(5) - 48) * 10 + (text.charCodeAt(6) - 48);
  const day = (text.charCodeAt(8) - 48) * 10 + (text.charCodeAt(9) - 48);
  if (month < 1 || month > 12 || day < 1) return false;
  const maxDay = month === 2 && ((year % 4 === 0 && year % 100 !== 0) || year % 400 === 0) ? 29 : MONTH_MAX_DAYS[month];
  return day <= maxDay;
}
const cmpAscii = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

function dailyPortfolioReturns(samples) {
  const grouped = new Map();
  for (const sample of samples) {
    if (!finite(sample?.netReturn)) continue;
    const date = normalizeDate(sample.signalDate);
    if (!date) continue;
    const entry = normalizeDate(sample.entryDate);
    const exit = normalizeDate(sample.exitDate);
    const hasSpan = Boolean(entry && exit && exit >= entry);
    const calendarDays = hasSpan ? (Date.parse(exit) - Date.parse(entry)) / 86400000 + 1 : NaN;
    const horizon = finite(sample.holdingTradingDays)
      ? Math.max(1, Number(sample.holdingTradingDays))
      : Number.isFinite(calendarDays)
        ? Math.max(1, calendarDays)
        : 1;
    let cohort = grouped.get(date);
    if (!cohort) {
      cohort = { date, trancheValues: [], rawValues: [], hasSpan: false, start: "", end: "", maxHorizon: 1 };
      grouped.set(date, cohort);
    }
    cohort.trancheValues.push(Number(sample.netReturn) / horizon);
    cohort.rawValues.push(Number(sample.netReturn));
    cohort.maxHorizon = Math.max(cohort.maxHorizon, horizon);
    if (hasSpan) {
      cohort.hasSpan = true;
      if (!cohort.start || entry < cohort.start) cohort.start = entry;
      if (!cohort.end || exit > cohort.end) cohort.end = exit;
    }
  }
  const cohorts = [...grouped.values()].sort((left, right) => cmpAscii(left.date, right.date));
  const spanned = cohorts.filter(item => item.hasSpan).sort((left, right) => cmpAscii(left.start, right.start));
  const spannedLen = spanned.length;
  const concurrentAtStart = new Int32Array(spannedLen);
  if (spannedLen > 0) {
    const sortedEnds = spanned.map(item => item.end).sort(cmpAscii);
    let started = 0;
    let ended = 0;
    for (let i = 0; i < spannedLen; i += 1) {
      const probeStart = spanned[i].start;
      while (started < spannedLen && spanned[started].start <= probeStart) started += 1;
      while (ended < spannedLen && sortedEnds[ended] < probeStart) ended += 1;
      concurrentAtStart[i] = started - ended;
    }
  }
  return cohorts.map(cohort => {
    const trancheMean = average(cohort.trancheValues);
    const rawMean = average(cohort.rawValues);
    if (!cohort.hasSpan) {
      return { date: cohort.date, return: trancheMean, activeReturn: rawMean, stockCount: cohort.rawValues.length };
    }
    let lo = 0;
    let hi = spannedLen;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (spanned[mid].start < cohort.start) lo = mid + 1;
      else hi = mid;
    }
    let peakConcurrency = 1;
    for (let p = lo; p < spannedLen; p += 1) {
      if (spanned[p].start > cohort.end) break;
      if (concurrentAtStart[p] > peakConcurrency) peakConcurrency = concurrentAtStart[p];
    }
    const scale = Math.min(cohort.maxHorizon, Math.max(1, peakConcurrency));
    return {
      date: cohort.date,
      return: trancheMean,
      activeReturn: rawMean / scale,
      stockCount: cohort.rawValues.length
    };
  });
}

function normalizeDate(value) {
  if (value === null || value === undefined) return "";
  const text = String(value).trim();
  const match = text.match(/^(\d{4})[-/]?(\d{2})[-/]?(\d{2})/);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : text.slice(0, 10);
}

function replayQuality() {
  return { invalidRows: 0, duplicateDates: 0, insufficientHistories: 0, unknownStRows: 0, validRows: 0, missingCodes: 0 };
}

const OPTIONAL_HISTORY_KEYS = [
  "changePct", "changePercent", "pctChange", "preClose", "previousClose",
  "adjustmentFactor", "adjFactor", "corporateActionUnresolved", "lowerLimit",
  "upperLimit", "noPriceLimit", "isST"
];

function normalizeHistory(input, quality, through = "") {
  if (!Array.isArray(input)) return [];
  const byDate = new Map();
  let sortedInput = true;
  let lastAcceptedDate = "";
  for (const raw of input) {
    const date = normalizeDate(raw?.date ?? raw?.tradeDate ?? raw?.time);
    const open = numberOrNull(raw?.open);
    const high = numberOrNull(raw?.high);
    const low = numberOrNull(raw?.low);
    const close = numberOrNull(raw?.close);
    if (through && date > through) continue;
    if (!date || !open || !high || !low || !close || (quality && (
      !isStrictIsoDate(date) ||
      Math.min(open, high, low, close) <= 0 || high < Math.max(open, close) || low > Math.min(open, close)
    ))) {
      if (quality) quality.invalidRows++;
      continue;
    }
    if (byDate.has(date)) {
      if (quality) quality.duplicateDates++;
    } else if (lastAcceptedDate && date < lastAcceptedDate) {
      sortedInput = false;
    }
    lastAcceptedDate = date;
    const normalized = {
      date,
      open,
      high,
      low,
      close,
      volume: numberOrNull(raw?.volume, raw?.vol),
      amount: numberOrNull(raw?.amount),
      turnover: numberOrNull(raw?.turnover, raw?.turnoverRate)
    };
    for (let k = 0; k < OPTIONAL_HISTORY_KEYS.length; k += 1) {
      const key = OPTIONAL_HISTORY_KEYS[k];
      if (Object.hasOwn(raw, key)) normalized[key] = raw[key];
    }
    byDate.set(date, normalized);
  }
  const rows = [...byDate.values()];
  if (!sortedInput) rows.sort((left, right) => cmpAscii(left.date, right.date));
  if (quality) {
    quality.validRows += rows.length;
    let unknownSt = 0;
    for (let i = 0; i < rows.length; i += 1) {
      if (typeof rows[i].isST !== "boolean") unknownSt += 1;
    }
    quality.unknownStRows += unknownSt;
  }
  return rows;
}

function isLimitUpAt(history, index, code, name) {
  if (index < 1 || index >= history.length) return false;
  const previousClose = Number(history[index - 1]?.close);
  const current = history[index];
  return isLimitUpBar(previousClose, current, code, name);
}

const VELTKAMP_SPLIT = 134217729; // 2^27 + 1，用于双双精度误差补偿除法，避免常量价格前缀相减产生浮点漂移
function ddDivScalar(hi, lo, count) {
  const q1 = hi / count;
  if (!Number.isFinite(q1) || Math.abs(q1) > 1e150 || Math.abs(count) > 1e150) return (hi + lo) / count;
  const qC = VELTKAMP_SPLIT * q1;
  const qHi = qC - (qC - q1);
  const qLo = q1 - qHi;
  const kC = VELTKAMP_SPLIT * count;
  const kHi = kC - (kC - count);
  const kLo = count - kHi;
  const pHi = q1 * count;
  const pLo = ((qHi * kHi - pHi) + qHi * kLo + qLo * kHi) + qLo * kLo;
  const d = hi - pHi;
  const v = d - hi;
  const e = (hi - (d - v)) - (pHi + v);
  const rem = d + (e + (lo - pLo));
  return q1 + rem / count;
}

function windowMean(hi, lo, cnt, from, to) {
  const count = cnt[to] - cnt[from];
  if (count === 0) return null;
  const a = hi[to];
  const b = hi[from];
  const d = a - b;
  const v = d - a;
  const e = (a - (d - v)) - (b + v);
  const r = e + (lo[to] - lo[from]);
  const sHi = d + r;
  const v2 = sHi - d;
  const sLo = (d - (sHi - v2)) + (r - v2);
  return ddDivScalar(sHi, sLo, count);
}

const seriesCache = new WeakMap(); // history 数组引用 → 双双精度收盘价/量/振幅前缀和（附带长度校验防原地修改）
function seriesOf(history) {
  const n = history.length;
  let entry = seriesCache.get(history);
  if (entry && entry.n === n) return entry;
  const closeHi = new Float64Array(n + 1);
  const closeLo = new Float64Array(n + 1);
  const closeCnt = new Int32Array(n + 1);
  const volumeHi = new Float64Array(n + 1);
  const volumeLo = new Float64Array(n + 1);
  const volumeCnt = new Int32Array(n + 1);
  const rangeHi = new Float64Array(n + 1);
  const rangeLo = new Float64Array(n + 1);
  const rangeCnt = new Int32Array(n + 1);
  let cS = 0, cE = 0, cK = 0;
  let vS = 0, vE = 0, vK = 0;
  let rS = 0, rE = 0, rK = 0;
  for (let index = 0; index < n; index += 1) {
    const row = history[index];
    const close = Number(row?.close);
    if (Number.isFinite(close)) {
      const t = cS + close;
      const v = t - cS;
      cE += (cS - (t - v)) + (close - v);
      const s2 = t + cE;
      const v2 = s2 - t;
      cE = (t - (s2 - v2)) + (cE - v2);
      cS = s2;
      cK += 1;
    }
    if (finite(row?.volume) && Number.isFinite(Number(row.volume))) {
      const vol = Number(row.volume);
      const t = vS + vol;
      const v = t - vS;
      vE += (vS - (t - v)) + (vol - v);
      const s2 = t + vE;
      const v2 = s2 - t;
      vE = (t - (s2 - v2)) + (vE - v2);
      vS = s2;
      vK += 1;
    }
    const rangeValue = Number(row?.close) > 0 ? ((Number(row?.high) - Number(row?.low)) / Number(row?.close)) * 100 : null;
    if (Number.isFinite(rangeValue)) {
      const t = rS + rangeValue;
      const v = t - rS;
      rE += (rS - (t - v)) + (rangeValue - v);
      const s2 = t + rE;
      const v2 = s2 - t;
      rE = (t - (s2 - v2)) + (rE - v2);
      rS = s2;
      rK += 1;
    }
    closeHi[index + 1] = cS;
    closeLo[index + 1] = cE;
    closeCnt[index + 1] = cK;
    volumeHi[index + 1] = vS;
    volumeLo[index + 1] = vE;
    volumeCnt[index + 1] = vK;
    rangeHi[index + 1] = rS;
    rangeLo[index + 1] = rE;
    rangeCnt[index + 1] = rK;
  }
  entry = { n, closeHi, closeLo, closeCnt, volumeHi, volumeLo, volumeCnt, rangeHi, rangeLo, rangeCnt };
  seriesCache.set(history, entry);
  return entry;
}

function meanClose(history, endIndex, period) {
  if (!Array.isArray(history) || !history.length) return null;
  if (!Number.isFinite(endIndex) || !Number.isFinite(period) || endIndex < 0 || period <= 0) return null;
  const n = history.length;
  const from = Math.max(0, Math.trunc(endIndex - period + 1));
  const to = Math.min(Math.trunc(endIndex + 1), n); // slice 上界（不含），越界自动截到数组末尾
  if (!(to > from) || from >= n) return null;
  const { closeHi, closeLo, closeCnt } = seriesOf(history);
  return windowMean(closeHi, closeLo, closeCnt, from, to);
}

function volumeAverage(history, start, end) {
  if (!Array.isArray(history) || !history.length) return null;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const n = history.length;
  const from = Math.max(0, Math.trunc(start));
  const to = Math.min(Math.max(0, Math.trunc(end)), n); // slice 上界（不含）——原实现传的就是 end 本身
  if (!(to > from) || from >= n) return null;
  const { volumeHi, volumeLo, volumeCnt } = seriesOf(history);
  return windowMean(volumeHi, volumeLo, volumeCnt, from, to);
}

function averageRangePercent(rows) {
  return average(
    rows
      .map((row) =>
        row.close > 0 ? ((Number(row.high) - Number(row.low)) / Number(row.close)) * 100 : null
      )
      .filter(Number.isFinite)
  );
}

/** 与 averageRangePercent(history.slice(from, toExclusive)) 等价的区间版：不切片，直接查前缀和。 */
function averageRangePercentWindow(history, from, toExclusive) {
  if (!Array.isArray(history) || !history.length) return null;
  if (!Number.isFinite(from) || !Number.isFinite(toExclusive)) return null;
  const n = history.length;
  // slice 的边界语义：先截断为整数再判负，负数下标表示从末尾倒数（slice(-5, -2) 是倒数第 5 到倒数第 3 行），(-1, 0) 截断为 0。
  const tFrom = Math.trunc(from);
  const rawLo = tFrom < 0 ? n + tFrom : tFrom;
  const lo = Math.min(Math.max(0, rawLo), n);
  const tTo = Math.trunc(toExclusive);
  const rawHi = tTo < 0 ? n + tTo : tTo;
  const hi = Math.min(Math.max(0, rawHi), n);
  if (!(hi > lo)) return null;
  const { rangeHi, rangeLo, rangeCnt } = seriesOf(history);
  return windowMean(rangeHi, rangeLo, rangeCnt, lo, hi);
}

function detectLimitIndices(history, code, name, endIndex = history.length - 1) {
  const indices = [];
  for (let index = 1; index <= Math.min(endIndex, history.length - 1); index += 1) {
    if (isLimitUpAt(history, index, code, name)) indices.push(index);
  }
  return indices;
}

module.exports = {
  DEFAULT_OPTIONS,
  finite,
  numberOrNull,
  clamp,
  round,
  roundNullable,
  lowerBoundPasses,
  average,
  median,
  standardDeviation,
  isStrictIsoDate,
  cmpAscii,
  dailyPortfolioReturns,
  normalizeDate,
  replayQuality,
  normalizeHistory,
  isLimitUpAt,
  windowMean,
  seriesOf,
  meanClose,
  volumeAverage,
  averageRangePercent,
  averageRangePercentWindow,
  detectLimitIndices
};
