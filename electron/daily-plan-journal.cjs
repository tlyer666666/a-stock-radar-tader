"use strict";

/**
 * 「今日操作」实盘记录：把每天的计划存下来，之后按真实日线自动核对结果。
 * 思路来自 daily_stock_analysis 的「建议入库 → 到期核对 → 统计胜率」，按本软件「今日操作」的规则重写：
 *   - 次日开盘买入；一字涨停买不到、开盘高于最高买入价不追，记为「未成交」；
 *   - 持有满 holdDays 个交易日收盘卖出；期间收盘跌破止损价，次日开盘卖出；
 *   - 扣 0.25% 双边成本（与回测同口径），所以这里的数字可以直接和回测对照。
 * 只读本机日线库，不联网；缺数据的计划保持「进行中」，不猜结果。
 */

const fs = require("node:fs");
const path = require("node:path");
const { isOnePriceLimitUpEntry, isOpeningLimitUpEntry, isClosingLimitDownExit, priceLimitRate } = require("./price-limit-rules.cjs");
const { beijingDate } = require("./market-time-rules.cjs");
const { intervalPriceBasisIssue } = require("./quant-history-safety.cjs");

const COST_PERCENT = 0.25;
const MAX_PLANS = 400;

function limitRateFor(code, name = "", date = "") {
  const rate = priceLimitRate(String(code || ""), String(name || ""), String(date || ""));
  return Number.isFinite(rate) && rate > 0 ? rate : 0.1;
}

function hasVerifiedBasisIssue(rows, idx, code, name = "") {
  const issue = intervalPriceBasisIssue(rows, idx, idx, code, name);
  return Boolean(issue && issue.source !== "unexplained_price_discontinuity");
}

function isLockedLimitDownAtOpen(previousClose, bar, code, name = "") {
  if (!bar) return false;
  const open = Number(bar.open), high = Number(bar.high), low = Number(bar.low);
  if (!(open > 0 && Number.isFinite(open) && Number.isFinite(high) && Number.isFinite(low))) return false;
  return Math.abs(high - low) < 0.001 && isClosingLimitDownExit(previousClose, bar, code, name);
}

function isZeroVolumeBar(row) {
  return row?.volume !== undefined && row?.volume !== null && row?.volume !== "" && !(Number(row.volume) > 0);
}

/** 按日线核对一只计划股票。rows 为该股完整日线（升序），signalDate 为计划生成日（收盘后）。 */
function settlePick(pick, rows, signalDate, holdDays) {
  // A 股 T+1 制度：次日（index + 1）开盘买入后当天不可卖出，至少第 2 个持仓交易日（index + 2）收盘才能卖出。
  const days = Math.max(2, Math.round(Number(holdDays) || 5));
  const index = rows.findIndex(row => String(row?.date || "").slice(0, 10) === signalDate);
  if (index < 0) return { status: "pending", note: "本机日线还没有信号日" };
  const signal = rows[index];
  const entry = rows[index + 1];
  if (!entry) return { status: "pending", note: "等待次日开盘" };
  const signalClose = Number(signal?.close);
  const open = Number(entry.open);
  const entryHigh = Number(entry.high);
  const entryLow = Number(entry.low);
  if (!(signalClose > 0 && Number.isFinite(signalClose) && open > 0 && Number.isFinite(open))) {
    return { status: "pending", note: "次日行情数据不完整" };
  }
  if (hasVerifiedBasisIssue(rows, index + 1, pick.code, pick.name || "")) {
    return { status: "skipped", reason: "次日存在除权除息未复权跳变，跳过失真核对", entryDate: entry.date };
  }
  if (isZeroVolumeBar(entry)) {
    return { status: "skipped", reason: "次日停牌无成交，无法买入", entryDate: entry.date };
  }
  const noLimitEntry = entry.noPriceLimit === true || /^[NC]/i.test(String(pick.name || "").trim());
  const limitUp = signalClose * (1 + limitRateFor(pick.code, pick.name || "", entry.date)) * 0.998;
  if (
    isOpeningLimitUpEntry(signalClose, entry, pick.code, pick.name || "") ||
    isOnePriceLimitUpEntry(signalClose, entry, pick.code, pick.name || "") ||
    (!noLimitEntry && Number.isFinite(entryHigh) && Number.isFinite(entryLow) && open === entryHigh && entryLow === entryHigh && open >= limitUp)
  ) {
    return { status: "skipped", reason: "次日一字涨停或开盘涨停，买不到", entryDate: entry.date };
  }
  if (Number.isFinite(pick.maxBuyPrice) && pick.maxBuyPrice > 0 && open > pick.maxBuyPrice) {
    return { status: "skipped", reason: `次日高开到 ${open.toFixed(2)}，超过最高买入价 ${pick.maxBuyPrice.toFixed(2)}，按规则不追`, entryDate: entry.date };
  }
  for (let k = 0; k < days; k++) {
    const barIndex = index + 1 + k;
    const row = rows[barIndex];
    if (!row) {
      const prevClose = Number(rows[index + k]?.close);
      return { status: "holding", entryDate: entry.date, entryPrice: open, heldDays: k, lastClose: prevClose > 0 && Number.isFinite(prevClose) ? prevClose : null };
    }
    const close = Number(row.close);
    if (!(close > 0 && Number.isFinite(close))) {
      return { status: "holding", entryDate: entry.date, entryPrice: open, heldDays: k, lastClose: null, note: "等待补全日线" };
    }
    if (k > 0 && hasVerifiedBasisIssue(rows, barIndex, pick.code, pick.name || "")) {
      return { status: "skipped", reason: "持仓期内发生除权除息未复权跳变，不按失真原价结算", entryDate: entry.date };
    }
    if (k < days - 1 && !isZeroVolumeBar(row) && Number.isFinite(pick.stopPrice) && pick.stopPrice > 0 && close < pick.stopPrice) {
      let exitIdx = barIndex + 1;
      while (rows[exitIdx] && (isZeroVolumeBar(rows[exitIdx]) || isLockedLimitDownAtOpen(rows[exitIdx - 1]?.close, rows[exitIdx], pick.code, pick.name || ""))) {
        if (hasVerifiedBasisIssue(rows, exitIdx, pick.code, pick.name || "")) {
          return { status: "skipped", reason: "止损离场前发生除权除息未复权跳变，不按失真原价结算", entryDate: entry.date };
        }
        exitIdx += 1;
      }
      const next = rows[exitIdx];
      const nextOpen = Number(next?.open);
      if (!next || !(nextOpen > 0 && Number.isFinite(nextOpen))) {
        const lastRow = rows[exitIdx - 1] || row;
        const lastPx = Number(lastRow?.close);
        return {
          status: "holding",
          entryDate: entry.date,
          entryPrice: open,
          heldDays: exitIdx - (index + 1),
          lastClose: lastPx > 0 && Number.isFinite(lastPx) ? lastPx : close,
          note: exitIdx > barIndex + 1 ? "跌停封死暂无法卖出，等待开板交易日" : "已跌破止损，次日开盘卖出"
        };
      }
      if (hasVerifiedBasisIssue(rows, exitIdx, pick.code, pick.name || "")) {
        return { status: "skipped", reason: "止损离场日发生除权除息未复权跳变，不按失真原价结算", entryDate: entry.date };
      }
      const ret = (nextOpen / open - 1) * 100 - COST_PERCENT;
      return { status: "closed", how: "stop", entryDate: entry.date, entryPrice: open, exitDate: next.date, exitPrice: nextOpen, returnPercent: Math.round(ret * 100) / 100 };
    }
    if (k === days - 1) {
      let exitIdx = barIndex;
      while (rows[exitIdx] && (isZeroVolumeBar(rows[exitIdx]) || isClosingLimitDownExit(rows[exitIdx - 1]?.close, rows[exitIdx], pick.code, pick.name || ""))) {
        exitIdx += 1;
        if (!rows[exitIdx]) {
          const lockedClose = Number(rows[exitIdx - 1]?.close);
          return {
            status: "holding",
            entryDate: entry.date,
            entryPrice: open,
            heldDays: exitIdx - (index + 1),
            lastClose: lockedClose > 0 && Number.isFinite(lockedClose) ? lockedClose : close,
            note: "到期日收盘跌停无法卖出，顺延等待开板"
          };
        }
        if (hasVerifiedBasisIssue(rows, exitIdx, pick.code, pick.name || "")) {
          return { status: "skipped", reason: "到期顺延期间发生除权除息未复权跳变，不按失真原价结算", entryDate: entry.date };
        }
      }
      const exitRow = rows[exitIdx];
      const exitClose = Number(exitRow?.close);
      if (!exitRow || !(exitClose > 0 && Number.isFinite(exitClose))) {
        const prevRow = rows[exitIdx - 1] || row;
        const prevClose = Number(prevRow?.close);
        return {
          status: "holding",
          entryDate: entry.date,
          entryPrice: open,
          heldDays: exitIdx - (index + 1),
          lastClose: prevClose > 0 && Number.isFinite(prevClose) ? prevClose : close,
          note: "等待补全日线"
        };
      }
      const ret = (exitClose / open - 1) * 100 - COST_PERCENT;
      return { status: "closed", how: "time", entryDate: entry.date, entryPrice: open, exitDate: exitRow.date, exitPrice: exitClose, returnPercent: Math.round(ret * 100) / 100 };
    }
  }
  return { status: "pending" };
}

function summarize(plans) {
  const closed = [];
  let skipped = 0, holding = 0, tradeDays = 0, waitDays = 0;
  let since = "";
  const sortedAsc = [...(plans || [])].sort((a, b) => String(a?.asOfDate || "").localeCompare(String(b?.asOfDate || "")));
  for (const plan of sortedAsc) {
    if (plan?.asOfDate && (!since || String(plan.asOfDate) < since)) since = String(plan.asOfDate);
    if (plan.canTrade) tradeDays += 1; else waitDays += 1;
    for (const pick of plan.picks || []) {
      const r = pick.result;
      if (!r) continue;
      if (r.status === "closed" && Number.isFinite(r.returnPercent)) {
        const weight = Number(pick.positionPercent) > 0 && Number(pick.positionPercent) <= 100 ? Number(pick.positionPercent) / 100 : 0.2;
        closed.push({ ret: r.returnPercent, weight });
      } else if (r.status === "skipped") skipped += 1;
      else if (r.status === "holding") holding += 1;
    }
  }
  const avg = closed.length ? closed.reduce((s, x) => s + x.ret, 0) / closed.length : null;
  // 按每笔对应仓位（默认 20%）复利估算组合累计收益，避免把多只股票的 100% 仓位收益直接相加。
  const compounded = closed.length
    ? (closed.reduce((equity, x) => equity * Math.max(0.01, 1 + (x.ret / 100) * x.weight), 1) - 1) * 100
    : null;
  return {
    planDays: sortedAsc.length, tradeDays, waitDays,
    closed: closed.length, holding, skipped,
    winRate: closed.length ? Math.round(closed.filter(x => x.ret > 0).length / closed.length * 1000) / 10 : null,
    averageReturn: avg === null ? null : Math.round(avg * 100) / 100,
    totalReturn: compounded === null ? null : Math.round(compounded * 100) / 100,
    since
  };
}

function isDailyPlanJournalStore(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) && value.v === 1 && Array.isArray(value.plans));
}

function createDailyPlanJournal({ file, readRows, now = () => Date.now() }) {
  if (typeof file !== "function") throw new TypeError("file is required");
  if (typeof readRows !== "function") throw new TypeError("readRows is required");
  let chain = Promise.resolve();

  async function readRawStore(target) {
    for (const candidate of [target, `${target}.last-good`]) {
      try {
        const parsed = JSON.parse(await fs.promises.readFile(candidate, "utf8"));
        if (isDailyPlanJournalStore(parsed)) return parsed;
      } catch {
        // Primary missing or corrupt -> fall back to .last-good copy.
      }
    }
    return null;
  }

  async function read() {
    const target = file();
    if (!target) return { v: 1, plans: [] };
    try {
      const data = await readRawStore(target);
      if (!data) return { v: 1, plans: [] };
      // 文件被手改或半截损坏时可能混进 null / 非对象 / 字符串数值 / 重复键：逐层清洗，杜绝坏条目卡死核对或触发前端 toFixed 异常。
      const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
      const finiteOr = (value, fallback) => {
        if (value === null || value === undefined || value === "") return fallback;
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : fallback;
      };
      const sanitizeResult = raw => {
        if (!isRecord(raw) || !["pending", "holding", "closed", "skipped"].includes(raw.status)) return undefined;
        const entryPrice = finiteOr(raw.entryPrice, undefined);
        const exitPrice = finiteOr(raw.exitPrice, undefined);
        const returnPercent = finiteOr(raw.returnPercent, undefined);
        if (raw.entryPrice != null && !(entryPrice > 0)) return undefined;
        if (raw.exitPrice != null && !(exitPrice > 0)) return undefined;
        if (raw.status === "closed" && returnPercent === undefined) return undefined;
        return {
          ...raw,
          ...(entryPrice !== undefined ? { entryPrice } : {}),
          ...(exitPrice !== undefined ? { exitPrice } : {}),
          ...(returnPercent !== undefined ? { returnPercent } : {})
        };
      };
      const seenDates = new Set();
      const plans = [];
      for (const plan of data.plans) {
        if (!isRecord(plan) || !/^\d{4}-\d{2}-\d{2}$/.test(String(plan.asOfDate || ""))) continue;
        const asOfDate = String(plan.asOfDate);
        if (seenDates.has(asOfDate)) continue;
        seenDates.add(asOfDate);
        const seenCodes = new Set();
        const picks = [];
        for (const pick of Array.isArray(plan.picks) ? plan.picks : []) {
          if (!isRecord(pick) || !/^\d{6}$/.test(String(pick.code || ""))) continue;
          const code = String(pick.code);
          if (seenCodes.has(code)) continue;
          seenCodes.add(code);
          const result = sanitizeResult(pick.result);
          const cleaned = {
            ...pick,
            code,
            name: String(pick.name || code),
            close: finiteOr(pick.close, Number.NaN),
            maxBuyPrice: finiteOr(pick.maxBuyPrice, Number.NaN),
            stopPrice: finiteOr(pick.stopPrice, Number.NaN),
            positionPercent: finiteOr(pick.positionPercent, 20) > 0 ? finiteOr(pick.positionPercent, 20) : 20
          };
          if (result) cleaned.result = result;
          else delete cleaned.result;
          picks.push(cleaned);
        }
        plans.push({
          ...plan,
          asOfDate,
          canTrade: plan.canTrade === true,
          holdDays: Math.max(1, Math.round(finiteOr(plan.holdDays, 5))),
          picks
        });
      }
      return { ...data, plans };
    } catch { return { v: 1, plans: [] }; }
  }
  async function write(data) {
    const target = file();
    if (!target) return;
    await fs.promises.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    const serialized = JSON.stringify(data);
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    const backupTmp = `${target}.last-good.${process.pid}.${Date.now()}.tmp`;
    try {
      await fs.promises.writeFile(tmp, serialized, { encoding: "utf8", mode: 0o600 });
      await fs.promises.rename(tmp, target);
    } catch (error) {
      await fs.promises.rm(tmp, { force: true }).catch(() => { /* ignore cleanup error */ });
      throw error;
    }
    try {
      await fs.promises.writeFile(backupTmp, serialized, { encoding: "utf8", mode: 0o600 });
      await fs.promises.rename(backupTmp, `${target}.last-good`);
    } catch {
      await fs.promises.rm(backupTmp, { force: true }).catch(() => { /* ignore backup cleanup error */ });
    }
  }

  /** 记录当天计划（同一天重复选股只保留最新一次），并核对所有未结束的历史计划。 */
  function record(plan) {
    const run = async () => {
      const data = await read();
      if (plan && /^\d{4}-\d{2}-\d{2}$/.test(String(plan.asOfDate || ""))) {
        const seen = new Set();
        const cleanPicks = (plan.canTrade && Array.isArray(plan.picks) ? plan.picks : []).filter(p => {
          const code = String(p?.code || "");
          if (!/^\d{6}$/.test(code) || seen.has(code)) return false;
          if (!(Number(p?.close) > 0 && Number.isFinite(Number(p.close)))) return false;
          seen.add(code);
          return true;
        }).map(p => ({
          code: String(p.code), name: String(p.name || p.code), close: Number(p.close),
          maxBuyPrice: Number(p.maxBuyPrice), stopPrice: Number(p.stopPrice),
          positionPercent: Number(p.positionPercent) > 0 ? Number(p.positionPercent) : 20
        }));
        const entry = {
          asOfDate: plan.asOfDate, canTrade: plan.canTrade === true, reason: String(plan.reason || "").slice(0, 120),
          holdDays: Math.max(1, Math.round(Number(plan.rule?.holdDays) || 5)),
          picks: cleanPicks
        };
        const existing = data.plans.findIndex(p => p.asOfDate === entry.asOfDate);
        if (existing >= 0) {
          // 已经开始核对的计划或已过信号日且已有历史候选被降级空扫描重刷时，不覆盖原有计划结果
          const old = data.plans[existing];
          const started = (old.picks || []).some(p => p.result && p.result.status !== "pending");
          const todayCn = beijingDate(now());
          const frozenPast = entry.asOfDate < todayCn && (old.picks || []).length > 0 && !entry.canTrade && entry.picks.length === 0;
          if (!started && !frozenPast) data.plans[existing] = entry;
        } else {
          data.plans.unshift(entry);
        }
        data.plans.sort((a, b) => String(b.asOfDate).localeCompare(String(a.asOfDate)));
        data.plans = data.plans.slice(0, MAX_PLANS);
      }
      for (const entry of data.plans) {
        for (const pick of entry.picks || []) {
          if (pick.result && (pick.result.status === "closed" || pick.result.status === "skipped")) continue;
          let rows = null;
          try { rows = (await readRows(pick.code))?.rows || null; } catch { rows = null; }
          if (!Array.isArray(rows) || !rows.length) { pick.result = { status: "pending", note: "本机没有该股日线" }; continue; }
          pick.result = settlePick(pick, rows, entry.asOfDate, entry.holdDays || 5);
        }
      }
      await write(data);
      return { plans: data.plans.slice(0, 60), summary: summarize(data.plans) };
    };
    const next = chain.then(run, run);
    chain = next.catch(() => undefined);
    return next;
  }

  async function list() {
    const run = async () => {
      const data = await read();
      let settledChanged = false;
      for (const entry of data.plans) {
        for (const pick of entry.picks || []) {
          if (!pick.result || (pick.result.status !== "pending" && pick.result.status !== "holding")) continue;
          let rows = null;
          try { rows = (await readRows(pick.code))?.rows || null; } catch { rows = null; }
          if (!Array.isArray(rows) || !rows.length) continue;
          const nextRes = settlePick(pick, rows, entry.asOfDate, entry.holdDays || 5);
          if (JSON.stringify(nextRes) !== JSON.stringify(pick.result)) {
            pick.result = nextRes;
            settledChanged = true;
          }
        }
      }
      if (settledChanged) await write(data);
      return { plans: data.plans.slice(0, 60), summary: summarize(data.plans) };
    };
    const next = chain.then(run, run);
    chain = next.catch(() => undefined);
    return next;
  }

  return { record, list };
}

module.exports = { createDailyPlanJournal, isDailyPlanJournalStore, settlePick, summarize };
