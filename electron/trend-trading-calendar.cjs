'use strict';
const { loadNamedConfig } = require('./config-loader.cjs');
const bundled = loadNamedConfig('a-share-market-calendar');
// Beyond the bundled exchange calendar, sessions may be inferred only from an
// observed index series. A stale series must not stand in for "today".
const MAX_INFERRED_STALENESS_DAYS = 10;
const EXPIRY_NOTICE_DAYS = 60;
const MONTH_DAYS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const SHANGHAI_CLOCK_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23'
});

function validDate(date) {
  if (typeof date !== 'string' || date.length !== 10 || date.charCodeAt(4) !== 45 || date.charCodeAt(7) !== 45) return false;
  let y = 0, m = 0, d = 0;
  for (let i = 0; i < 10; i++) {
    if (i === 4 || i === 7) continue;
    const c = date.charCodeAt(i) - 48;
    if (c < 0 || c > 9) return false;
    if (i < 4) y = y * 10 + c;
    else if (i < 7) m = m * 10 + c;
    else d = d * 10 + c;
  }
  if (m < 1 || m > 12 || d < 1) return false;
  const maxDay = m === 2 && ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0) ? 29 : MONTH_DAYS[m];
  return d <= maxDay;
}

function shanghaiClock(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError('无效检查时间');
  let year = '', month = '', day = '', hour = 0, minute = 0, second = 0;
  for (const part of SHANGHAI_CLOCK_FMT.formatToParts(date)) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
    else if (part.type === 'hour') hour = Number(part.value);
    else if (part.type === 'minute') minute = Number(part.value);
    else if (part.type === 'second') second = Number(part.value);
  }
  return { date: `${year}-${month}-${day}`, minute: hour * 60 + minute, second };
}

const dayDiff = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
let bundledIndexMemo = null;

function buildBundledOpenIndex(data, ranges) {
  const sortedRanges = [...ranges].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const sessions = [];
  const startMs = Date.parse(`${data.coveredFrom}T00:00:00Z`);
  const endMs = Date.parse(`${data.coveredTo}T00:00:00Z`);
  let rangeCursor = 0;
  let weekday = new Date(startMs).getUTCDay();
  for (let ms = startMs; ms <= endMs; ms += 86400000) {
    if (weekday !== 0 && weekday !== 6) {
      const iso = new Date(ms).toISOString().slice(0, 10);
      while (rangeCursor < sortedRanges.length && sortedRanges[rangeCursor][1] < iso) rangeCursor += 1;
      let closed = false;
      for (let r = rangeCursor; r < sortedRanges.length && sortedRanges[r][0] <= iso; r += 1) {
        if (iso <= sortedRanges[r][1]) { closed = true; break; }
      }
      if (!closed) sessions.push(iso);
    }
    weekday = (weekday + 1) % 7;
  }
  const index = new Map();
  for (let i = 0; i < sessions.length; i += 1) index.set(sessions[i], i);
  return { sessions, index };
}

function createTradingCalendar(data = bundled, { observedSessions = [] } = {}) {
  const isBundled = data === bundled;
  if (!isBundled) {
    if (!data || !validDate(data.coveredFrom) || !validDate(data.coveredTo) || data.coveredFrom > data.coveredTo || !Array.isArray(data.closedRanges)) throw new TypeError('交易日历覆盖范围无效');
  }
  const ranges = isBundled && bundledIndexMemo
    ? data.closedRanges
    : data.closedRanges.map(range => {
        if (!Array.isArray(range) || range.length !== 2 || !range.every(validDate) || range[0] > range[1] || range[0] < data.coveredFrom || range[1] > data.coveredTo) throw new TypeError('交易日历休市日期无效');
        return [...range];
      });
  // Observed weekday sessions after the bundled range (CSI All Share bars).
  // Inside the bundled range the exchange calendar always wins.
  const observed = new Set((Array.isArray(observedSessions) ? observedSessions : [])
    .map(String).filter(date => validDate(date) && date > data.coveredTo && ![0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay())));
  const observedSorted = observed.size ? [...observed].sort() : [];
  const observedTo = observedSorted.length ? observedSorted[observedSorted.length - 1] : null;
  const effectiveTo = observedTo || data.coveredTo;
  const version = observedTo ? `${data.version}+observed-${observedTo}` : data.version;

  let openSessions;
  let openIndex;
  if (isBundled) {
    if (!bundledIndexMemo) bundledIndexMemo = buildBundledOpenIndex(data, ranges);
    if (!observedSorted.length) {
      openSessions = bundledIndexMemo.sessions;
      openIndex = bundledIndexMemo.index;
    } else {
      openSessions = [...bundledIndexMemo.sessions, ...observedSorted];
      openIndex = new Map(bundledIndexMemo.index);
      for (let i = bundledIndexMemo.sessions.length; i < openSessions.length; i += 1) openIndex.set(openSessions[i], i);
    }
  } else {
    const built = buildBundledOpenIndex(data, ranges);
    openSessions = observedSorted.length ? [...built.sessions, ...observedSorted] : built.sessions;
    openIndex = built.index;
    for (let i = built.sessions.length; i < openSessions.length; i += 1) openIndex.set(openSessions[i], i);
  }

  const lowerBound = target => {
    let lo = 0, hi = openSessions.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (openSessions[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const upperBoundLTE = target => {
    let lo = 0, hi = openSessions.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (openSessions[mid] <= target) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  };

  const covered = date => validDate(date) && date >= data.coveredFrom && date <= effectiveTo;
  const isSession = date => {
    if (!covered(date)) return null;
    return openIndex.has(date);
  };
  const previousSession = (date, inclusive = false) => {
    if (!covered(date)) return null;
    if (inclusive) {
      const idx = upperBoundLTE(date);
      return idx >= 0 ? openSessions[idx] : null;
    }
    const idx = lowerBound(date) - 1;
    return idx >= 0 ? openSessions[idx] : null;
  };
  const nextSession = date => {
    if (!covered(date)) return null;
    const idx = upperBoundLTE(date) + 1;
    return idx < openSessions.length ? openSessions[idx] : null;
  };
  const expectedCloseDate = (now = new Date()) => {
    const clock = shanghaiClock(now);
    const afterClose = clock.minute >= 15 * 60 + 10;
    if (clock.date >= data.coveredFrom && clock.date <= data.coveredTo) {
      const date = previousSession(clock.date, afterClose);
      return { date, state: date ? 'known' : 'unknown', inferred: false, calendarVersion: data.version,
        reason: date ? `按独立交易日历使用${date}完整收盘数据` : `交易日历未覆盖检查日期或此前交易日（${data.coveredFrom}至${data.coveredTo}），请更新日历` };
    }
    if (clock.date > data.coveredTo && (observedTo || observedSorted.length)) {
      const candidates = observedSorted.filter(date => date < clock.date || (date === clock.date && afterClose));
      const date = candidates.at(-1) || previousSession(data.coveredTo, true);
      if (date && dayDiff(date, clock.date) <= MAX_INFERRED_STALENESS_DAYS) {
        return { date, state: 'known', inferred: true, calendarVersion: version,
          reason: `内置交易日历覆盖至${data.coveredTo}，按中证全指实际交易日推断${date}为最近完整交易日；请更新交易日历` };
      }
    }
    return { date: null, state: 'unknown', inferred: false, calendarVersion: data.version,
      reason: `交易日历未覆盖检查日期或此前交易日（${data.coveredFrom}至${data.coveredTo}），且没有足够新的指数交易日可推断，请更新日历` };
  };
  const tradingSessionsBetween = (from, to) => {
    if (!covered(from) || !covered(to) || from > to) return null;
    return upperBoundLTE(to) - lowerBound(from) + 1;
  };
  const sessionsThrough = (date, count) => {
    if (!covered(date) || !Number.isSafeInteger(count) || count < 1 || count > 1500) return null;
    const endIdx = upperBoundLTE(date);
    return endIdx + 1 >= count ? openSessions.slice(endIdx + 1 - count, endIdx + 1) : null;
  };
  const executionWindow = (signalDate, now = new Date()) => {
    const clock = shanghaiClock(now), expectedSignalDate = previousSession(clock.date);
    const executionDate = isSession(signalDate) === true ? nextSession(signalDate) : null;
    let state = 'unknown', reason = '信号日期或执行日期未获交易日历确认';
    if (executionDate && validDate(clock.date) && clock.date > executionDate) {
      state = 'expired';
      reason = '已超过信号次一交易日09:25–09:35开盘复核窗口';
    } else if (executionDate && covered(clock.date)) {
      if (clock.date === executionDate && clock.minute >= 9 * 60 + 35) { state = 'expired'; reason = '已超过信号次一交易日09:25–09:35开盘复核窗口'; }
      else if (clock.date < executionDate || clock.minute < 9 * 60 + 25) { state = 'blocked'; reason = `仅限${executionDate} 09:25–09:35开盘窗口复核`; }
      else { state = 'ready'; reason = '处于信号次一交易日开盘复核窗口'; }
    }
    return { state, reason, executionDate, expectedSignalDate, validUntil: executionDate ? `${executionDate}T09:35:00+08:00` : null };
  };
  /** Short user-facing notice while the bundled calendar is near or past expiry; empty otherwise. */
  const coverageNotice = (now = new Date()) => {
    const today = shanghaiClock(now).date, remaining = dayDiff(today, data.coveredTo);
    if (remaining < 0) return `内置交易日历已于${data.coveredTo}到期，当前按中证全指实际交易日推断完整交易日；请更新 config/a-share-market-calendar.json。`;
    if (remaining <= EXPIRY_NOTICE_DAYS) return `内置交易日历覆盖至${data.coveredTo}（剩余${remaining}天），到期后自动按指数实际交易日推断；交易所公布次年休市安排后请更新。`;
    return '';
  };
  const withObservedSessions = dates => createTradingCalendar(data, { observedSessions: [...observed, ...(Array.isArray(dates) ? dates : [])] });
  return { isSession, previousSession, nextSession, expectedCloseDate, executionWindow, tradingSessionsBetween, sessionsThrough, coverageNotice, withObservedSessions,
    version, coveredFrom: data.coveredFrom, coveredTo: effectiveTo, bundledCoveredTo: data.coveredTo };
}
module.exports = { createTradingCalendar, shanghaiClock, validDate };
