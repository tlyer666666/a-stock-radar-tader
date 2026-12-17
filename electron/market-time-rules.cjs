"use strict";

const CN_OFFSET_MS = 8 * 3600_000;

function shanghaiDateTime(value = new Date()) {
  if (value === null || value === "" || typeof value === "boolean") return "";
  const ms = value instanceof Date ? value.getTime() : typeof value === "number" ? value : Date.parse(String(value));
  return Number.isFinite(ms) ? new Date(ms + CN_OFFSET_MS).toISOString().replace("T", " ").slice(0, 19) : "";
}

function beijingDate(ms = Date.now()) {
  if (ms === null || ms === "" || typeof ms === "boolean") return "";
  const n = typeof ms === "number" ? ms : Number(ms);
  return Number.isFinite(n) ? new Date(n + CN_OFFSET_MS).toISOString().slice(0, 10) : "";
}

function beijingCompactDate(ms = Date.now()) {
  const date = beijingDate(ms);
  return date ? date.replace(/-/g, "") : "";
}

function beijingParts(ms = Date.now()) {
  if (ms === null || ms === "" || typeof ms === "boolean") {
    return { date: "", minutes: NaN, secondsOfDay: NaN, weekday: NaN };
  }
  const n = typeof ms === "number" ? ms : Number(ms);
  if (!Number.isFinite(n)) {
    return { date: "", minutes: NaN, secondsOfDay: NaN, weekday: NaN };
  }
  const cn = new Date(n + CN_OFFSET_MS);
  const hours = cn.getUTCHours();
  const mins = cn.getUTCMinutes();
  const secs = cn.getUTCSeconds();
  return {
    date: cn.toISOString().slice(0, 10),
    minutes: hours * 60 + mins,
    secondsOfDay: hours * 3600 + mins * 60 + secs,
    weekday: cn.getUTCDay()
  };
}

function beijingShortTime(ms = Date.now()) {
  if (ms === null || ms === "" || typeof ms === "boolean") return "";
  const n = typeof ms === "number" ? ms : Number(ms);
  return Number.isFinite(n) ? new Date(n + CN_OFFSET_MS).toISOString().slice(5, 16).replace("T", " ") : "";
}

// 休市日统一取 config/a-share-market-calendar.json（与交易日历同一份），不再另写一份年份清单：
// 次年日历按 docs/operations/market-calendar-update.md 更新后，这里自动生效。
let calendar = null;
function tradingDateStatus(date) {
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime())) return null;
  if ([0, 6].includes(parsed.getUTCDay())) return false;
  calendar ||= require("./trend-trading-calendar.cjs").createTradingCalendar();
  return calendar.isSession(String(date).slice(0, 10)); // 日历覆盖范围外返回 null（视为可能交易）
}

function inTradingSession(ms = Date.now(), isTradingDate = null) {
  if (!Number.isFinite(ms)) return false;
  const { date, minutes, weekday } = beijingParts(ms);
  const tradingDay = typeof isTradingDate === "function"
    ? Boolean(isTradingDate(date))
    : (weekday !== 0 && weekday !== 6 && tradingDateStatus(date) !== false);
  if (!tradingDay) return false;
  return (minutes >= 9 * 60 + 30 && minutes < 11 * 60 + 30) || (minutes >= 13 * 60 && minutes < 15 * 60);
}

function overlapSeconds(fromSec, toSec, winStart, winEnd) {
  return Math.max(0, Math.min(toSec, winEnd) - Math.max(fromSec, winStart));
}

function tradingSessionLagSeconds(nowMs, quoteMs) {
  if (!Number.isFinite(nowMs) || !Number.isFinite(quoteMs)) return null;
  const raw = Math.max(0, Math.round((nowMs - quoteMs) / 1000));
  const nowP = beijingParts(nowMs);
  const quoteP = beijingParts(quoteMs);
  if (nowP.date === quoteP.date && nowP.secondsOfDay > quoteP.secondsOfDay) {
    const lunchDeduct = overlapSeconds(quoteP.secondsOfDay, nowP.secondsOfDay, (11 * 60 + 30) * 60, 13 * 3600);
    const closeAuctionDeduct = overlapSeconds(quoteP.secondsOfDay, nowP.secondsOfDay, (14 * 60 + 57) * 60, 15 * 3600);
    return Math.max(0, raw - lunchDeduct - closeAuctionDeduct);
  }
  return raw;
}

module.exports = {
  CN_OFFSET_MS,
  shanghaiDateTime,
  beijingDate,
  beijingCompactDate,
  beijingParts,
  beijingShortTime,
  tradingDateStatus,
  inTradingSession,
  tradingSessionLagSeconds
};
