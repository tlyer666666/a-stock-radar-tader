"use strict";

/**
 * null 安全数字转换的共享实现（原来在 global-market/index-board/index-stream/etf-market/
 * ths-seal-source/ths-quote/fundamentals/factor-screen/ai-frameworks 等 9+ 处各复制一份）。
 * 数字原样返回；非空字符串（"-" 除外）能转成有限数字才返回；其余一律 null。
 */
function num(value) {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() && value !== "-" ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** finite 的共享实现（AI 家族 7 处复制）：仅限 number 且有限。 */
const finiteNumber = value => typeof value === "number" && Number.isFinite(value);

module.exports = { num, finiteNumber };
