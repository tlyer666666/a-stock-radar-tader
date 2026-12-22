"use strict";

// 沪深主板风险警示股票的限幅从 5% 调为 10%，两市交易规则均自 2026-07-06 施行。
// 上证发〔2026〕41号：https://www.sse.com.cn/lawandrules/sselawsrules2025/trade/universal/c/c_20260424_10816492.shtml
// 深证上〔2026〕551号：https://www.szse.cn/lawrules/rule/trade/current/t20260424_620190.html
// 该日期可由环境变量 ASTOCK_MAIN_BOARD_ST_RATE_EFFECTIVE 覆盖（仅接受合法
// YYYY-MM-DD，非法值回退默认并只告警一次），便于来源更新后不改代码即调整。
//
// 一致性：前端 src/features/paper-simulation/paperTradingRules.ts 的同名阈值
// 由 electron/price-limit-rules.test.cjs 的一致性断言守护（比对下方默认常量）。
const DEFAULT_MAIN_BOARD_ST_RATE_EFFECTIVE = "2026-07-06";
const MAIN_BOARD_ST_RATE_EFFECTIVE = DEFAULT_MAIN_BOARD_ST_RATE_EFFECTIVE;
const CHINEXT_RATE_EFFECTIVE = "2020-08-24";

const warnedOverrideValues = new Set();
let cachedOverrideRaw = null;
let cachedEffectiveDate = MAIN_BOARD_ST_RATE_EFFECTIVE;

function strictIsoDate(value) {
  const text = String(value ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return "";
  const parsed = new Date(`${text}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text ? text : "";
}

// 每次调用都按当前 env 解析（带 raw 值缓存）。生产从不设置该变量时等价于常量。
function mainBoardStRateEffective(env = process.env) {
  const raw = String(env?.ASTOCK_MAIN_BOARD_ST_RATE_EFFECTIVE ?? "").trim();
  if (raw === cachedOverrideRaw) return cachedEffectiveDate;
  if (!raw) {
    cachedOverrideRaw = raw;
    cachedEffectiveDate = MAIN_BOARD_ST_RATE_EFFECTIVE;
    return cachedEffectiveDate;
  }
  const valid = strictIsoDate(raw);
  cachedOverrideRaw = raw;
  if (valid) {
    cachedEffectiveDate = valid;
    return cachedEffectiveDate;
  }
  if (!warnedOverrideValues.has(raw)) {
    warnedOverrideValues.add(raw);
    console.warn(`[price-limit-rules] 忽略非法的 ASTOCK_MAIN_BOARD_ST_RATE_EFFECTIVE=${raw}（仅接受 YYYY-MM-DD），回退默认 ${MAIN_BOARD_ST_RATE_EFFECTIVE}`);
  }
  cachedEffectiveDate = MAIN_BOARD_ST_RATE_EFFECTIVE;
  return cachedEffectiveDate;
}

const RULE_MONTH_DAYS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const SHANGHAI_DATE_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
});

function currentShanghaiDate() {
  return SHANGHAI_DATE_FMT.format(new Date());
}

function validYmdNumbers(y, m, d) {
  if (m < 1 || m > 12 || d < 1) return false;
  const maxDay = m === 2 && ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0) ? 29 : RULE_MONTH_DAYS[m];
  return d <= maxDay;
}

function normalizeRuleDate(value) {
  if (typeof value === "string") {
    if (value.length === 10 && value.charCodeAt(4) === 45 && value.charCodeAt(7) === 45) {
      let y = 0, m = 0, d = 0, ok = true;
      for (let i = 0; i < 10; i += 1) {
        if (i === 4 || i === 7) continue;
        const c = value.charCodeAt(i) - 48;
        if (c < 0 || c > 9) { ok = false; break; }
        if (i < 4) y = y * 10 + c;
        else if (i < 7) m = m * 10 + c;
        else d = d * 10 + c;
      }
      if (ok) return validYmdNumbers(y, m, d) ? value : "";
    } else if (value.length === 8) {
      let y = 0, m = 0, d = 0, ok = true;
      for (let i = 0; i < 8; i += 1) {
        const c = value.charCodeAt(i) - 48;
        if (c < 0 || c > 9) { ok = false; break; }
        if (i < 4) y = y * 10 + c;
        else if (i < 6) m = m * 10 + c;
        else d = d * 10 + c;
      }
      if (ok) return validYmdNumbers(y, m, d) ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}` : "";
    }
  }
  const digits = String(value || "").replace(/\D/g, "");
  if (digits.length !== 8) return "";
  const y = Number(digits.slice(0, 4));
  const m = Number(digits.slice(4, 6));
  const d = Number(digits.slice(6, 8));
  return validYmdNumbers(y, m, d) ? `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}` : "";
}

function isBseAshareCode(code) {
  return /^(?:(?:43|83|87|88)\d{4}|920\d{3})$/.test(String(code || "").trim());
}

function isExchangeFundCode(code) {
  return /^(?:5\d{5}|15\d{4}|16\d{4}|18[04]\d{3})$/.test(String(code || "").trim());
}

function isConvertibleBondCode(code) {
  return /^(?:11[0138]|12[35678])\d{3}$/.test(String(code || "").trim());
}

function isAStockCode(code = "") {
  const value = String(code ?? "").trim();
  return /^(?:00[0-3]|30[012]|60[0135]|68[89])\d{3}$/.test(value) || isBseAshareCode(value);
}

/** ST / 退市风险证券简称统一判定：名称含 ST 或含「退」即风险证券。 */
function isRiskSecurityName(name = "") {
  const normalized = String(name).replace(/\s+/g, "").toUpperCase();
  return normalized.includes("ST") || normalized.includes("退");
}

function securityExchangeFromCode(code = "", assetType = "stock") {
  const normalizedCode = String(code ?? "");
  if (assetType === "stock") {
    if (!/^(?:00[0-3]|30[012]|60[0135]|68[89]|(?:43|83|87|88)\d|920)\d{3}$/.test(normalizedCode)) return "";
    if (/^(?:60[0135]|68[89])\d{3}$/.test(normalizedCode)) return "SH";
    if (/^(?:00[0-3]|30[012])\d{3}$/.test(normalizedCode)) return "SZ";
    if (isBseAshareCode(normalizedCode)) return "BJ";
    return "";
  }
  if (assetType === "etf") {
    if (/^5\d{5}$/.test(normalizedCode)) return "SH";
    if (/^(?:159\d{3}|16\d{4}|18[04]\d{3})$/.test(normalizedCode)) return "SZ";
    return "";
  }
  if (assetType === "convertibleBond" && /^(110|111|113|118|123|125|126|127|128)\d{3}$/.test(normalizedCode)) {
    return /^(?:110|111|113|118)/.test(normalizedCode) ? "SH" : "SZ";
  }
  return "";
}

function eastSecid(code = "") {
  const c = String(code ?? "").trim();
  if (!c) return "";
  if (isBseAshareCode(c)) return `0.${c}`;
  return /^(?:6\d{5}|5\d{5}|900\d{3}|11\d{4})$/.test(c) ? `1.${c}` : `0.${c}`;
}

function tencentSymbol(code = "") {
  const c = String(code ?? "").trim();
  if (!c) return "";
  if (isBseAshareCode(c) || /^(?:[48]\d{5}|92\d{4})$/.test(c)) return `bj${c}`;
  if (/^(?:6\d{5}|5\d{5}|900\d{3}|11\d{4})$/.test(c)) return `sh${c}`;
  return `sz${c}`;
}

const CONVERTIBLE_BOND_LIMIT_EFFECTIVE = "2022-08-01";

function priceLimitRate(code, name = "", date, isST) {
  const normalizedCode = String(code || "").trim();
  const effectiveName = String(name || "").trim();
  const ruleDate = normalizeRuleDate(date) || currentShanghaiDate();
  const riskWarning = typeof isST === "boolean"
    ? isST
    : /\*?ST/i.test(effectiveName);

  if (isConvertibleBondCode(normalizedCode) && ruleDate >= CONVERTIBLE_BOND_LIMIT_EFFECTIVE) return 0.2;
  if (/^68[89]\d{3}$/.test(normalizedCode)) return 0.2;
  if (/^58[89]\d{3}$/.test(normalizedCode)) return 0.2;
  if (isExchangeFundCode(normalizedCode) && !/债|货币/.test(effectiveName) && !/^551\d{3}$/.test(normalizedCode) && /科创|双创|创业板|创50|创成长|创蓝筹|创大盘/.test(effectiveName)) {
    return ruleDate >= CHINEXT_RATE_EFFECTIVE ? 0.2 : 0.1;
  }
  if (/^30[012]\d{3}$/.test(normalizedCode)) {
    if (ruleDate >= CHINEXT_RATE_EFFECTIVE) return 0.2;
    return riskWarning ? 0.05 : 0.1;
  }
  if (isBseAshareCode(normalizedCode)) return 0.3;
  if (riskWarning && ruleDate < mainBoardStRateEffective()) return 0.05;
  return 0.1;
}

function roundPrice(value, decimals = 2) {
  const factor = decimals === 3 ? 1000 : 100;
  return Math.round(value * factor + 1e-7) / factor;
}

function isThreeDecimalPriceCode(code) {
  return isExchangeFundCode(code) || isConvertibleBondCode(code);
}

function tickToleranceForCode(code) {
  return isThreeDecimalPriceCode(code) ? 0.0005 : 0.005;
}

function decimalsForCode(code) {
  return isThreeDecimalPriceCode(code) ? 3 : 2;
}

function numericPrice(value) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

// E-07：preClose 字段「存在但不可用」（null / 空串 / 0 / 非数字）时必须回退到
// 调用方传入的昨收，否则涨跌停价直接算不出来、涨停识别静默失效。两者都不可用时
// 返回 null（而不是 0），让上层显式看到「算不出」而不是拿 0 当真值比较。
function resolvePreviousClose(previousClose, current) {
  const own = current && Object.hasOwn(current, "preClose") ? numericPrice(current.preClose) : null;
  if (own !== null) return own;
  return numericPrice(previousClose);
}

function upperLimitPrice(previousClose, current, code, name = "") {
  const effectiveName = String(current?.name || name || "").trim();
  if (!current || current.noPriceLimit === true || /^[NC]/i.test(effectiveName)) return null;
  const previous = resolvePreviousClose(previousClose, current);
  if (previous === null) return null;
  if (Object.hasOwn(current, "upperLimit")) {
    const own = numericPrice(current.upperLimit);
    if (own !== null) return own;
  }
  return roundPrice(previous * (1 + priceLimitRate(code, effectiveName, current.date, current.isST)), decimalsForCode(code));
}

function isLimitUpPrice(price, target, code = "") {
  const current = numericPrice(price);
  const limit = numericPrice(target);
  const tol = code ? tickToleranceForCode(code) : 0.005;
  return current !== null && limit !== null && Math.abs(current - limit) < tol;
}

function isLimitUpBar(previousClose, current, code, name = "") {
  const target = upperLimitPrice(previousClose, current, code, name);
  const high = numericPrice(current?.high);
  const tol = tickToleranceForCode(code);
  return target !== null &&
    high !== null &&
    isLimitUpPrice(current?.close, target, code) &&
    high >= target - tol &&
    high <= target + tol;
}

function isOnePriceLimitUpEntry(previousClose, entry, code, name = "") {
  if (!entry) return false;
  const target = upperLimitPrice(previousClose, entry, code, name);
  const high = numericPrice(entry.high);
  const low = numericPrice(entry.low);
  const spreadTol = isThreeDecimalPriceCode(code) ? 0.0002 : 0.001;
  return target !== null &&
    high !== null &&
    low !== null &&
    isLimitUpPrice(high, target, code) &&
    isLimitUpPrice(low, target, code) &&
    Math.abs(high - low) < spreadTol;
}

function lowerLimitPrice(previousClose, current, code, name = "") {
  const effectiveName = String(current?.name || name || "").trim();
  if (!current || current.noPriceLimit === true || /^[NC]/i.test(effectiveName)) return null;
  const previous = resolvePreviousClose(previousClose, current);
  if (previous === null) return null;
  if (Object.hasOwn(current, "lowerLimit")) {
    const own = numericPrice(current.lowerLimit);
    if (own !== null) return own;
  }
  return roundPrice(previous * (1 - priceLimitRate(code, effectiveName, current.date, current.isST)), decimalsForCode(code));
}

function isOpeningLimitUpEntry(previousClose, entry, code, name = "") {
  const target = upperLimitPrice(previousClose, entry, code, name);
  const open = numericPrice(entry?.open);
  const tol = tickToleranceForCode(code);
  return target !== null && open !== null && open >= target - tol;
}

function isClosingLimitDownExit(previousClose, exit, code, name = "") {
  const target = lowerLimitPrice(previousClose, exit, code, name);
  const close = numericPrice(exit?.close);
  const tol = tickToleranceForCode(code);
  return target !== null && close !== null && close <= target + tol;
}

module.exports = {
  CHINEXT_RATE_EFFECTIVE,
  mainBoardStRateEffective,
  isAStockCode,
  isRiskSecurityName,
  isBseAshareCode,
  isConvertibleBondCode,
  isExchangeFundCode,
  securityExchangeFromCode,
  eastSecid,
  tencentSymbol,
  isOpeningLimitUpEntry,
  isClosingLimitDownExit,
  lowerLimitPrice,
  MAIN_BOARD_ST_RATE_EFFECTIVE,
  isLimitUpBar,
  isLimitUpPrice,
  isOnePriceLimitUpEntry,
  priceLimitRate,
  roundPrice,
  upperLimitPrice
};
