"use strict";

/**
 * 同花顺扶摇实时报价（报价链首选；失败、限流或盘中陈旧时由同花顺免费行情接力）。
 *
 * - 合并请求：同一时刻（默认 30ms 内）各页面请求的股票合并成一次批量快照（每批最多 50 只），
 *   避免每只股票单独请求触发扶摇限流。
 * - 扶摇快照不含名称、换手率、市值、涨跌停价：名称取调用方证券信息；涨跌停价按交易所规则由昨收计算；
 *   换手率和市值用“股本档案”（同花顺免费行情的流通/总市值 ÷ 现价，6 小时缓存）计算，取不到就留空，不编造。
 * - 盘中（交易日 9:30–11:30、13:00–15:00）快照数据时间落后超过 3 分钟视为陈旧，交给下一路。
 */
const { upperLimitPrice, lowerLimitPrice } = require("./price-limit-rules.cjs");
const { tradingDateStatus } = require("./market-time-rules.cjs");

const PROFILE_TTL_MS = 6 * 60 * 60 * 1000;
const STALE_SECONDS = 180;

function finiteOrNull(value) {
  if (value === null || value === undefined || (typeof value === "string" && !value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function quoteError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function shanghaiParts(ms) {
  const cn = new Date(ms + 8 * 3600 * 1000);
  const text = cn.toISOString();
  const hours = cn.getUTCHours();
  const mins = cn.getUTCMinutes();
  const secs = cn.getUTCSeconds();
  return { date: text.slice(0, 10), minutes: hours * 60 + mins, secondsOfDay: hours * 3600 + mins * 60 + secs };
}

function overlapSeconds(fromSec, toSec, winStart, winEnd) {
  return Math.max(0, Math.min(toSec, winEnd) - Math.max(fromSec, winStart));
}

/** 交易日盘中时段（半开区间 [09:30, 11:30)、[13:00, 15:00)）。日历未知的日期按工作日处理。 */
function inTradingSession(ms) {
  const { date, minutes } = shanghaiParts(ms);
  if (tradingDateStatus(date) === false) return false;
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (day === 0 || day === 6) return false;
  return (minutes >= 9 * 60 + 30 && minutes < 11 * 60 + 30) || (minutes >= 13 * 60 && minutes < 15 * 60);
}

function sessionLagSeconds(nowMs, quoteMs) {
  if (!Number.isFinite(quoteMs)) return null;
  const raw = Math.max(0, Math.round((nowMs - quoteMs) / 1000));
  const nowP = shanghaiParts(nowMs);
  const quoteP = shanghaiParts(quoteMs);
  if (nowP.date === quoteP.date && nowP.secondsOfDay > quoteP.secondsOfDay) {
    const lunchDeduct = overlapSeconds(quoteP.secondsOfDay, nowP.secondsOfDay, (11 * 60 + 30) * 60, 13 * 3600);
    const closeAuctionDeduct = overlapSeconds(quoteP.secondsOfDay, nowP.secondsOfDay, (14 * 60 + 57) * 60, 15 * 3600);
    return Math.max(0, raw - lunchDeduct - closeAuctionDeduct);
  }
  return raw;
}
/** 仅沪深A股走扶摇（北交所、可转债、ETF、指数仍走原链路）。 */
function fuyaoQuoteSupports(security) {
  const code = String(security?.code || "");
  return String(security?.assetType || "stock") === "stock" && /^(?:000|001|002|003|300|301|302|600|601|603|605|688|689)\d{3}$/.test(code);
}

function createFuyaoQuoteSource({ fuyao, loadProfile = null, now = () => Date.now(), batchWindowMs = 30, staleSeconds = STALE_SECONDS, maxConcurrentProfiles = 2 } = {}) {
  let pending = new Map();
  let timer = null;
  const profiles = new Map();
  let activeProfiles = 0;
  const profileQueue = [];

  function runProfileLimited(task) {
    return new Promise((resolve, reject) => {
      const execute = () => {
        activeProfiles += 1;
        Promise.resolve().then(task).then(resolve, reject).finally(() => {
          activeProfiles -= 1;
          const next = profileQueue.shift();
          if (next) next();
        });
      };
      if (activeProfiles < maxConcurrentProfiles) execute();
      else profileQueue.push(execute);
    });
  }

  async function profileFor(security) {
    if (typeof loadProfile !== "function") return null;
    const code = String(security.code);
    const hit = profiles.get(code);
    if (hit && now() - hit.at < PROFILE_TTL_MS) return hit.promise;
    const promise = runProfileLimited(() => loadProfile(security)).then(quote => {
      const latest = Number(quote?.latest);
      if (!(latest > 0)) return null;
      const floatCap = Number(quote?.floatMarketCap), totalCap = Number(quote?.totalMarketCap);
      return { name: String(quote?.name || ""), floatShares: floatCap > 0 ? floatCap / latest : null, totalShares: totalCap > 0 ? totalCap / latest : null };
    }).catch(() => null);
    profiles.set(code, { at: now(), promise });
    promise.then(value => { if (!value && profiles.get(code)?.promise === promise) profiles.delete(code); });
    if (profiles.size > 2000) profiles.delete(profiles.keys().next().value);
    return promise;
  }

  async function flush() {
    timer = null;
    const batch = pending;
    pending = new Map();
    const hasUncancelledWaiter = () => [...batch.values()].some(entry => entry.waiters.some(w => !w.signal?.aborted));
    if (!hasUncancelledWaiter()) return;
    const securities = [...batch.values()].filter(entry => entry.waiters.some(w => !w.signal?.aborted)).map(entry => entry.security);
    const batchController = new AbortController();
    const cleanups = [];
    for (const entry of batch.values()) {
      for (const waiter of entry.waiters) {
        if (!waiter.signal) continue;
        const onAbort = () => {
          if (!hasUncancelledWaiter()) batchController.abort(waiter.signal.reason || new DOMException("Aborted", "AbortError"));
        };
        waiter.signal.addEventListener("abort", onAbort, { once: true });
        cleanups.push(() => waiter.signal.removeEventListener("abort", onAbort));
      }
    }
    try {
      const quotes = await fuyao.snapshot(securities, { signal: batchController.signal });
      for (const [thscode, entry] of batch) {
        const snap = quotes.get(thscode);
        if (!snap) entry.waiters.forEach(waiter => waiter.reject(quoteError("同花顺扶摇快照没有该股票", "FUYAO_EMPTY")));
        else entry.waiters.forEach(waiter => waiter.resolve(snap));
      }
    } catch (error) {
      for (const entry of batch.values()) entry.waiters.forEach(waiter => waiter.reject(error));
    } finally {
      for (const cleanup of cleanups) cleanup();
    }
  }

  function snapshotFor(security, thscode, signal) {
    signal?.throwIfAborted?.();
    return new Promise((resolve, reject) => {
      const entry = pending.get(thscode) || { security, waiters: [] };
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        entry.waiters = entry.waiters.filter(w => w !== waiter);
        if (!entry.waiters.length && pending.get(thscode) === entry) pending.delete(thscode);
        reject(signal.reason || new DOMException("Aborted", "AbortError"));
      };
      const waiter = {
        signal,
        resolve: value => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener("abort", onAbort);
          resolve(value);
        },
        reject: error => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener("abort", onAbort);
          reject(error);
        }
      };
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      entry.waiters.push(waiter);
      pending.set(thscode, entry);
      if (!timer) {
        // Must remain ref'd while callers await this batch; shutdown() clears timer on exit.
        timer = setTimeout(() => void flush(), batchWindowMs);
      }
    });
  }

  function shutdown(reason = new DOMException("应用正在退出，任务已取消", "AbortError")) {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    const batch = pending;
    pending = new Map();
    for (const entry of batch.values()) {
      entry.waiters.forEach(waiter => waiter.reject(reason));
    }
    profiles.clear();
  }

  async function quote(security, { signal } = {}) {
    signal?.throwIfAborted?.();
    if (!fuyaoQuoteSupports(security)) throw quoteError("扶摇报价只用于沪深A股", "FUYAO_UNSUPPORTED");
    const code = String(security.code);
    const thscode = `${code}.${/^6/.test(code) ? "SH" : "SZ"}`;
    let t = null;
    const [snap, profile] = await Promise.all([
      snapshotFor(security, thscode, signal),
      Promise.race([
        profileFor(security),
        new Promise(resolve => {
          t = setTimeout(() => resolve(null), 2000);
          t.unref?.();
        })
      ]).finally(() => clearTimeout(t))
    ]);
    const latest = Number(snap.latest);
    if (!(latest > 0)) throw quoteError("同花顺扶摇快照没有有效现价", "FUYAO_EMPTY");
    const currentNow = now();
    const quoteMs = Date.parse(snap.quoteAt || "");
    const lagSeconds = sessionLagSeconds(currentNow, quoteMs);
    if (inTradingSession(currentNow) && (lagSeconds === null || lagSeconds > staleSeconds)) {
      throw quoteError(`同花顺扶摇行情盘中已 ${lagSeconds !== null ? lagSeconds : "--"} 秒未更新`, "FUYAO_STALE");
    }
    const callerName = security.name && String(security.name).trim() !== code ? String(security.name).trim() : "";
    const profileName = String(profile?.name || "").trim();
    const liveRiskOrIpo = /^(?:\*?ST|S\*?ST|[NC])/i.test(profileName) || profileName.includes("退");
    const name = String((liveRiskOrIpo ? profileName : callerName || profileName) || code);
    const preClose = Number(snap.preClose) > 0 ? Number(snap.preClose) : null;
    const today = shanghaiParts(Number.isFinite(quoteMs) ? quoteMs : currentNow).date;
    const limitUp = preClose ? upperLimitPrice(preClose, { date: today }, code, name) : null;
    const limitDown = preClose ? lowerLimitPrice(preClose, { date: today }, code, name) : null;
    const volumeLots = finiteOrNull(snap.volume);
    const turnover = profile?.floatShares && volumeLots !== null ? (volumeLots * 100) / profile.floatShares * 100 : null;
    const changePct = finiteOrNull(snap.changePct) ?? (preClose ? (latest / preClose - 1) * 100 : null);
    const amount = finiteOrNull(snap.amount);
    const rawStatus = snap.tradeStatus ?? snap.marketStatus ?? "";
    const marketStatus = String(rawStatus || "").trim();
    const suspended = typeof snap.suspended === "boolean"
      ? snap.suspended
      : marketStatus
        ? (/^(?:suspended|delisted|halted)$/i.test(marketStatus) || /停牌|暂停交易|暂停上市/.test(marketStatus)
          ? true
          : (/^(?:trading|open|closed|normal)$/i.test(marketStatus) || /交易|竞价|盘中|闭市|收盘|休市|午间|午休|未开盘|盘后|正常|开市/.test(marketStatus) ? false : null))
        : null;
    const missingFields = [["latest", latest], ["changePct", changePct], ["turnover", turnover], ["volume", volumeLots], ["amount", amount]].filter(([, value]) => value === null || !Number.isFinite(value)).map(([key]) => key);
    return {
      code, name, secid: security.secid, thscode: security.thscode || thscode,
      assetType: "stock", assetLabel: security.marketName || "A股", pricePrecision: 2,
      latest, open: Number(snap.open) > 0 ? Number(snap.open) : null, high: Number(snap.high) > 0 ? Number(snap.high) : null,
      low: Number(snap.low) > 0 ? Number(snap.low) : null, preClose,
      volume: volumeLots, volumeUnit: "lots", amount, volumeRatio: null,
      limitUp, limitDown,
      // 股本未知时留空，不写 0（0 会被当成「0 元市值」）。
      totalMarketCap: profile?.totalShares ? profile.totalShares * latest : null,
      floatMarketCap: profile?.floatShares ? profile.floatShares * latest : null,
      industry: String(security.industry || ""),
      turnover, change: finiteOrNull(snap.change) ?? (preClose ? latest - preClose : null), changePct,
      amplitude: preClose && Number(snap.high) > 0 && Number(snap.low) > 0 ? (Number(snap.high) - Number(snap.low)) / preClose * 100 : null,
      quoteAt: Number.isFinite(quoteMs) ? new Date(quoteMs).toISOString() : new Date(currentNow).toISOString(),
      ...(snap.quoteAtIsTradeTime === true ? { quoteAtIsTradeTime: true, quoteAtIsBatchTime: false } : {}),
      ...(snap.quoteAtIsBatchTime === true ? { quoteAtIsTradeTime: false, quoteAtIsBatchTime: true } : {}),
      marketStatus,
      ...(suspended !== null ? { suspended } : {}),
      lagSeconds: snap.quoteAtIsBatchTime === true
        ? null
        : (Number.isFinite(quoteMs) && inTradingSession(currentNow) ? lagSeconds : null),
      source: "fuyao", missingFields
    };
  }

  return { quote, supports: fuyaoQuoteSupports, shutdown };
}

module.exports = { createFuyaoQuoteSource, fuyaoQuoteSupports, inTradingSession, sessionLagSeconds };
