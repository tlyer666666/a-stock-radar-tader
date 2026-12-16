"use strict";

/**
 * null 安全数字转换与文本限长共享工具：
 * - num / round / round2 / yi / wan：允许数字或非空数字字符串（"-" 除外），其余返回 null；
 * - finiteNumber / strictFinite / roundStrict / yiStrict：严格要求 typeof === "number" 且有限（AI 结构化输出校验，拒绝字符串强转）；
 * - clip / clipMultiline：码点安全的省略号（"…"）截断；
 * - clipPlain：不带省略号的空白折叠截断（alert-rules / ai-notes）；
 * - take：安全截取数组前 max 项。
 */
function num(value) {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() && value !== "-" ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

const finiteNumber = value => typeof value === "number" && Number.isFinite(value);

const strictFinite = value => (typeof value === "number" && Number.isFinite(value) ? value : null);

function round(value, digits = 2) {
  const n = num(value);
  return n === null ? null : Number(n.toFixed(digits));
}

function roundStrict(value, digits = 2) {
  const n = strictFinite(value);
  return n === null ? null : Number(n.toFixed(digits));
}

function round2(value) {
  const n = num(value);
  return n === null ? null : Math.round(n * 100) / 100;
}

function yi(value, digits = 2) {
  const n = num(value);
  return n === null ? null : Number((n / 1e8).toFixed(digits));
}

function wan(value, digits = 1) {
  const n = num(value);
  return n === null ? null : Number((n / 1e4).toFixed(digits));
}

function yiStrict(value, digits = 2) {
  const n = strictFinite(value);
  return n === null ? null : Number((n / 1e8).toFixed(digits));
}

function clip(value, max) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}

function clipMultiline(value, max) {
  const text = String(value ?? "").replace(/\r\n?/g, "\n").trim();
  if (text.length <= max) return text;
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}

function clipPlain(value, max) {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function take(value, max) {
  return (Array.isArray(value) ? value : []).slice(0, max);
}

module.exports = {
  num,
  finiteNumber,
  strictFinite,
  round,
  roundStrict,
  round2,
  yi,
  wan,
  yiStrict,
  clip,
  clipMultiline,
  clipPlain,
  take
};
