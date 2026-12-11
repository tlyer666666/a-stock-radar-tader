"use strict";

const MONTH_DAYS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isValidIsoDate(value) {
  if (typeof value !== "string" || value.length !== 10 || value.charCodeAt(4) !== 45 || value.charCodeAt(7) !== 45) {
    return false;
  }
  let year = 0;
  for (let i = 0; i < 4; i += 1) {
    const digit = value.charCodeAt(i) - 48;
    if (digit < 0 || digit > 9) return false;
    year = year * 10 + digit;
  }
  const m1 = value.charCodeAt(5) - 48, m2 = value.charCodeAt(6) - 48;
  const d1 = value.charCodeAt(8) - 48, d2 = value.charCodeAt(9) - 48;
  if (m1 < 0 || m1 > 9 || m2 < 0 || m2 > 9 || d1 < 0 || d1 > 9 || d2 < 0 || d2 > 9) return false;
  const month = m1 * 10 + m2;
  const day = d1 * 10 + d2;
  if (month < 1 || month > 12 || day < 1) return false;
  const maxDay = month === 2 && ((year % 4 === 0 && year % 100 !== 0) || year % 400 === 0) ? 29 : MONTH_DAYS[month];
  return day <= maxDay;
}

// Source/storage contract only. Listing age, warmup windows, missing sessions
// and price-basis evidence are evaluated by the strategy engines separately.
function validateDailyBarRows(rows, { label = "日线", priceOnly = false } = {}) {
  const invalid = () => Object.assign(new Error(`${label}日期、价格或成交额字段缺失/无效`), { code: "TREND_DATA_UNAVAILABLE" });
  if (!Array.isArray(rows) || !rows.length) throw invalid();
  let alreadySorted = true;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row || typeof row.date !== "string") throw invalid();
    if (i > 0 && rows[i - 1].date >= row.date) alreadySorted = false;
  }
  const sorted = [...rows];
  if (!alreadySorted) {
    sorted.sort((left, right) => (left.date < right.date ? -1 : left.date > right.date ? 1 : 0));
  }
  for (let index = 0; index < sorted.length; index += 1) {
    const row = sorted[index];
    if (!isValidIsoDate(row.date) || (index > 0 && row.date === sorted[index - 1].date)) throw invalid();
    const { open, high, low, close, volume, amount } = row;
    if (
      typeof open !== "number" || !Number.isFinite(open) || open <= 0 ||
      typeof high !== "number" || !Number.isFinite(high) || high <= 0 ||
      typeof low !== "number" || !Number.isFinite(low) || low <= 0 ||
      typeof close !== "number" || !Number.isFinite(close) || close <= 0 ||
      low > (open < close ? open : close) ||
      high < (open > close ? open : close) ||
      (!(priceOnly && volume == null) && (typeof volume !== "number" || !Number.isFinite(volume) || volume < 0)) ||
      (!(priceOnly && amount == null) && (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0))
    ) {
      throw invalid();
    }
  }
  return sorted;
}

module.exports = { validateDailyBarRows };
