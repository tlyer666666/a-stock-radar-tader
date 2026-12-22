"use strict";

/**
 * 本地日线库（全市场选股用）：不复权日线按股票存在本机，避免每次选股都把全市场几千只股票的日线重新下载一遍。
 *
 * 取一只股票的日线时：
 *   1. 本地已有、且最新一根就是“最近完整交易日”（asOf）→ 直接用；
 *   2. 本地最新一根正好是 asOf 的上一个交易日，并且已为 asOf 准备好“收盘后批量快照”→ 用快照补一根；
 *      快照必须是 asOf 收盘后的数据、昨收与本地最后收盘一致（不一致说明除权，不能直接拼接）、当天有成交；
 *   3. 其他情况（首次、缺多天、除权、停牌后复牌、快照不可用）→ 完整重新下载并保存。
 * 历史暂未更新至 asOf 不能证明停牌：短暂复用后重试，避免上游恢复后仍整日缺尾。
 * 文件损坏或格式不对时当作没有缓存，重新下载；任何本地读写失败都不影响选股本身。
 *
 * 快照来源：东方财富全市场名单自带的收盘行情（quoteAtIsTradeTime=true，quoteAt 是最后成交时间）
 * 或同花顺扶摇批量快照（quoteAt 是接口返回时间）。两者都必须在“asOf 收盘后、下一交易日开盘前”取得。
 */
const fs = require("node:fs");
const path = require("node:path");
const { validateDailyBarRows } = require("./daily-bar-validation.cjs");
const { renameWithRetryAsync } = require("./persistence.cjs");

const STORE_VERSION = 1;
const MEMORY_ENTRIES = 64;
const VERIFIED_ENTRIES = 8192;
const STALE_RETRY_MS = 5 * 60 * 1000;
const INDEX_FILE_NAME = "daily-bars-index.json";
const INDEX_FLUSH_DEBOUNCE_MS = 200;
// 与日线来源返回的字段一致（含涨跌停价、ST、无涨跌幅限制等核验字段），保存后不丢信息。
const FIELDS = ["date", "open", "high", "low", "close", "volume", "amount", "preClose", "previousClose", "changePct", "change", "amplitude", "turnover",
  "upperLimit", "lowerLimit", "isST", "noPriceLimit", "adjustmentFactor", "adjFactor", "corporateActionUnresolved"];

function safeCode(code) {
  return /^\d{6}$/.test(String(code || "")) ? String(code) : null;
}

function encodeRows(rows) {
  return rows.map(row => FIELDS.map(key => (row[key] === undefined ? null : row[key])));
}

function decodeRows(rows) {
  const fieldCount = FIELDS.length;
  const out = new Array(rows.length);
  for (let i = 0; i < rows.length; i += 1) {
    const values = rows[i];
    const row = {};
    for (let f = 0; f < fieldCount; f += 1) {
      const value = values[f];
      if (value !== null && value !== undefined) row[FIELDS[f]] = value;
    }
    out[i] = row;
  }
  return out;
}

function storedRows(value, { validate = true } = {}) {
  if (!value || typeof value !== "object" || value.version !== STORE_VERSION || !Array.isArray(value.rows) ||
      !value.rows.every(row => Array.isArray(row) && row.length === FIELDS.length)) return null;
  try {
    const decoded = decodeRows(value.rows);
    return validate ? validateDailyBarRows(decoded, { label: "本地日线" }) : decoded;
  }
  catch { return null; }
}

async function readFileWithStat(file) {
  const handle = await fs.promises.open(file, "r");
  try {
    const stat = await handle.stat();
    const text = await handle.readFile("utf8");
    return { stat, text };
  } finally {
    await handle.close();
  }
}

/**
 * @param {object} options
 * @param {string|(() => string|null)} options.directory 存放目录（主进程注入 userData/daily-bars）；为空时只在内存里工作。
 * @param {(securities: object[]) => Promise<Map<string, object>>} [options.snapshot] 批量收盘快照（按 6 位代码返回）。
 * @param {(date: string) => string|null} options.previousSession 交易日历：asOf 的上一个交易日。
 * @param {number} [options.maxRows] 每只股票最多保留的日线根数。
 */
function shanghaiText(ms) {
  return new Date(ms + 8 * 3600 * 1000).toISOString();
}

/** 成交额 ÷ (成交量×100) 应落在当日价格区间附近：用来确认成交量单位是“手”，避免拼接不同单位的数据。 */
function lotsConsistent(row) {
  const volume = Number(row?.volume), amount = Number(row?.amount), high = Number(row?.high), low = Number(row?.low);
  if (!(volume > 0) || !(amount > 0) || !(high > 0) || !(low > 0)) return false;
  const vwap = amount / (volume * 100);
  return vwap >= low * 0.9 && vwap <= high * 1.1;
}

function createDailyBarStore({ directory = null, snapshot = null, previousSession, nextSession = null, maxRows = 420, now = () => Date.now() } = {}) {
  if (typeof previousSession !== "function") throw new TypeError("本地日线库需要交易日历");
  const memory = new Map();
  const verified = new Map();
  const metaIndex = new Map();
  const activeTempFiles = new Set();
  const historyLocks = new Map();
  let writeSequence = 0;
  let ensuredDir = null;
  let metaIndexDir = null;
  let metaIndexLoaded = false;
  let metaIndexLoadPromise = null;
  let metaIndexDirty = false;
  let indexFlushTimer = null;
  let indexFlushChain = Promise.resolve();
  let prepared = { asOf: "", quotes: new Map() };
  let quickCoverageMemo = null;
  let universeCountMemo = null;
  const stats = { hits: 0, appended: 0, downloads: 0, writeFailures: 0 };

  const dir = () => (typeof directory === "function" ? directory() : directory) || null;
  const fileFor = code => { const base = dir(); return base ? path.join(base, `${code}.json`) : null; };

  function syncMetaIndexDir() {
    const currentDir = dir();
    if (currentDir === metaIndexDir) return currentDir;
    if (indexFlushTimer) {
      clearTimeout(indexFlushTimer);
      indexFlushTimer = null;
    }
    metaIndex.clear();
    metaIndexDir = currentDir;
    metaIndexLoaded = !currentDir;
    metaIndexLoadPromise = null;
    metaIndexDirty = false;
    return currentDir;
  }

  async function ensureMetaIndexLoaded() {
    const base = syncMetaIndexDir();
    if (!base || metaIndexLoaded) return;
    if (metaIndexLoadPromise) return metaIndexLoadPromise;
    const indexFile = path.join(base, INDEX_FILE_NAME);
    if (!fs.existsSync(indexFile)) {
      metaIndexLoaded = true;
      return;
    }
    metaIndexLoadPromise = (async () => {
      try {
        const raw = await fs.promises.readFile(indexFile, "utf8");
        const parsed = JSON.parse(raw);
        const entries = parsed?.v === 1 && parsed.entries && typeof parsed.entries === "object"
          ? parsed.entries
          : null;
        if (entries) {
          for (const [code, item] of Object.entries(entries)) {
            if (!safeCode(code) || !item || metaIndex.has(code)) continue;
            const size = Number(Array.isArray(item) ? item[0] : item.size);
            const mtimeMs = Number(Array.isArray(item) ? item[1] : item.mtimeMs);
            const ctimeRaw = Array.isArray(item) ? (item.length > 3 ? item[2] : undefined) : item.ctimeMs;
            const ctimeMs = Number.isFinite(Number(ctimeRaw)) ? Number(ctimeRaw) : undefined;
            const lastDateVal = Array.isArray(item)
              ? (item.length > 3 ? item[3] : item[2])
              : item.lastDate;
            if (
              Number.isFinite(size) && size > 0
              && Number.isFinite(mtimeMs)
              && typeof lastDateVal === "string" && /^\d{4}-\d{2}-\d{2}$/.test(lastDateVal)
            ) {
              metaIndex.set(code, {
                size,
                mtimeMs,
                ...(ctimeMs !== undefined ? { ctimeMs } : {}),
                lastDate: lastDateVal
              });
            }
          }
        }
      } catch {
        // Corrupt or unreadable index falls back cleanly to per-file reads.
      } finally {
        metaIndexLoaded = true;
        metaIndexLoadPromise = null;
      }
    })();
    return metaIndexLoadPromise;
  }

  function scheduleIndexFlush() {
    const base = syncMetaIndexDir();
    if (!base) return;
    metaIndexDirty = true;
    if (indexFlushTimer) clearTimeout(indexFlushTimer);
    indexFlushTimer = setTimeout(() => {
      indexFlushTimer = null;
      void flushIndex();
    }, INDEX_FLUSH_DEBOUNCE_MS);
    indexFlushTimer?.unref?.();
  }

  function flushIndex() {
    if (indexFlushTimer) {
      clearTimeout(indexFlushTimer);
      indexFlushTimer = null;
    }
    const base = syncMetaIndexDir();
    if (!base || !metaIndexDirty) return indexFlushChain;
    metaIndexDirty = false;
    const targetDir = base;
    const payload = JSON.stringify({
      v: 1,
      updatedAt: now(),
      entries: Object.fromEntries(
        [...metaIndex.entries()].map(([code, meta]) => [
          code,
          {
            size: meta.size,
            mtimeMs: meta.mtimeMs,
            ...(meta.ctimeMs !== undefined ? { ctimeMs: meta.ctimeMs } : {}),
            lastDate: meta.lastDate
          }
        ])
      )
    });
    const run = async () => {
      const indexFile = path.join(targetDir, INDEX_FILE_NAME);
      const temp = `${indexFile}.${process.pid}.${++writeSequence}.tmp`;
      activeTempFiles.add(temp);
      try {
        await fs.promises.writeFile(temp, payload, { mode: 0o600 });
        await renameWithRetryAsync(temp, indexFile);
      } catch {
        await fs.promises.rm(temp, { force: true }).catch(() => {});
      } finally {
        activeTempFiles.delete(temp);
      }
    };
    indexFlushChain = indexFlushChain.then(run, run);
    return indexFlushChain;
  }

  // 主进程里运行：全部用异步文件读写，几千只股票也不会卡住界面；内存里只留最近用过的少量股票。
  const remember = (code, entry) => {
    memory.delete(code);
    memory.set(code, entry);
    if (memory.size > MEMORY_ENTRIES) memory.delete(memory.keys().next().value);
  };
  const rememberVerified = (code, stamp) => {
    verified.delete(code);
    verified.set(code, stamp);
    if (verified.size > VERIFIED_ENTRIES) verified.delete(verified.keys().next().value);
  };
  const rememberMeta = (code, stamp, { persist = true } = {}) => {
    syncMetaIndexDir();
    if (!stamp?.lastDate) {
      if (metaIndex.delete(code) && persist) scheduleIndexFlush();
      return;
    }
    const prev = metaIndex.get(code);
    if (
      prev
      && prev.size === stamp.size
      && prev.mtimeMs === stamp.mtimeMs
      && prev.ctimeMs === stamp.ctimeMs
      && prev.lastDate === stamp.lastDate
    ) {
      return;
    }
    metaIndex.set(code, {
      size: stamp.size,
      mtimeMs: stamp.mtimeMs,
      ctimeMs: stamp.ctimeMs,
      lastDate: stamp.lastDate
    });
    if (persist) scheduleIndexFlush();
  };

  async function read(code, { persistIndex = true } = {}) {
    if (memory.has(code)) return memory.get(code);
    const file = fileFor(code);
    if (!file) return null;
    await ensureMetaIndexLoaded();
    try {
      const { stat, text } = await readFileWithStat(file);
      const parsed = JSON.parse(text);
      const stamp = verified.get(code);
      const alreadyVerified = Boolean(
        stamp && stamp.size === stat.size && stamp.mtimeMs === stat.mtimeMs && stamp.ctimeMs === stat.ctimeMs
      );
      const rows = storedRows(parsed, { validate: !alreadyVerified });
      if (!rows) {
        verified.delete(code);
        if (metaIndex.delete(code) && persistIndex) scheduleIndexFlush();
        return null;
      }
      const nextStamp = {
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        ctimeMs: stat.ctimeMs,
        lastDate: rows.at(-1)?.date || null
      };
      if (!alreadyVerified) {
        rememberVerified(code, nextStamp);
      }
      rememberMeta(code, nextStamp, { persist: persistIndex });
      const entry = { rows, source: String(parsed.source || ""), checkedAsOf: String(parsed.checkedAsOf || ""),
        checkedAt: Number.isFinite(parsed.checkedAt) ? parsed.checkedAt : null, requested: Number(parsed.requested) || 0 };
      remember(code, entry);
      return entry;
    } catch {
      verified.delete(code);
      if (metaIndex.delete(code) && persistIndex) scheduleIndexFlush();
      return null;
    }
  }

  /** 只取最后一根日期：先复核文件印记或持久化索引（O(1) stat 免读 40KB JSON），文件改动或缺失时回退 read()。 */
  async function lastDate(code) {
    if (memory.has(code)) return memory.get(code).rows.at(-1)?.date || null;
    const file = fileFor(code);
    if (!file) return null;
    await ensureMetaIndexLoaded();
    const stamp = verified.get(code);
    const meta = stamp || metaIndex.get(code);
    if (meta && typeof meta.lastDate === "string") {
      try {
        const stat = await fs.promises.stat(file);
        const stampMatches = meta.ctimeMs !== undefined
          ? meta.size === stat.size && meta.mtimeMs === stat.mtimeMs && meta.ctimeMs === stat.ctimeMs
          : meta.size === stat.size && Math.abs(stat.mtimeMs - meta.mtimeMs) < 2;
        if (stampMatches) {
          return meta.lastDate;
        }
      } catch {
        verified.delete(code);
        if (metaIndex.delete(code)) scheduleIndexFlush();
        return null;
      }
      verified.delete(code);
      metaIndex.delete(code);
    }
    const entry = await read(code);
    return entry?.rows.at(-1)?.date || null;
  }

  async function write(code, entry) {
    remember(code, entry);
    verified.delete(code);
    quickCoverageMemo = null;
    const file = fileFor(code);
    if (!file) return;
    await ensureMetaIndexLoaded();
    const temp = `${file}.${process.pid}.${++writeSequence}.tmp`;
    activeTempFiles.add(temp);
    try {
      const targetDir = path.dirname(file);
      if (ensuredDir !== targetDir) {
        await fs.promises.mkdir(targetDir, { recursive: true, mode: 0o700 });
        ensuredDir = targetDir;
      }
      await fs.promises.writeFile(
        temp,
        JSON.stringify({
          version: STORE_VERSION,
          source: entry.source,
          checkedAsOf: entry.checkedAsOf,
          checkedAt: entry.checkedAt ?? null,
          requested: entry.requested || 0,
          savedAt: new Date(now()).toISOString(),
          rows: encodeRows(entry.rows)
        }),
        { mode: 0o600 }
      );
      await renameWithRetryAsync(temp, file);
      const stat = await fs.promises.stat(file).catch(() => null);
      if (stat) {
        const nextStamp = {
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          ctimeMs: stat.ctimeMs,
          lastDate: entry.rows.at(-1)?.date || null
        };
        rememberVerified(code, nextStamp);
        rememberMeta(code, nextStamp, { persist: true });
      }
    } catch {
      ensuredDir = null;
      stats.writeFailures += 1;
      await fs.promises.rm(temp, { force: true }).catch(() => {});
    } finally {
      activeTempFiles.delete(temp);
    }
  }

  /**
   * 为 asOf 预取收盘快照：只取“本地最新一根正好是上一交易日”的股票，扶摇批量接口一次 50 只。
   * 快照不可用时静默跳过，之后逐只完整下载。
   */
  async function prepareDay(securities, asOf) {
    // 同一交易日多次准备（趋势扫描、策略选股各一次）时合并，已取到的快照不丢。
    if (prepared.asOf !== asOf) prepared = { asOf, quotes: new Map() };
    if (typeof snapshot !== "function" || !asOf) return { requested: 0, received: 0 };
    const previous = previousSession(asOf);
    const wanted = [];
    const list = Array.isArray(securities) ? securities : [];
    for (let offset = 0; offset < list.length; offset += 32) {
      const batch = list.slice(offset, offset + 32);
      const dates = await Promise.all(batch.map(security => {
        const code = safeCode(security?.code);
        return code && !prepared.quotes.has(code) ? lastDate(code) : null;
      }));
      batch.forEach((security, index) => { if (dates[index] && dates[index] === previous) wanted.push(security); });
    }
    if (!wanted.length) return { requested: 0, received: 0 };
    let received = 0;
    try {
      const quotes = await snapshot(wanted);
      if (quotes instanceof Map) for (const [code, quote] of quotes) {
        if (safeCode(code) && quote) { prepared.quotes.set(code, quote); received += 1; }
      }
    } catch {
      // 快照不可用：之后逐只完整下载。
    }
    return { requested: wanted.length, received };
  }

  /** 快照是否确实是 asOf 收盘后的完整数据：在“asOf 15:05 至下一交易日 09:15”之间取得。 */
  function snapshotFinal(quote, asOf) {
    if (!quote) return false;
    const from = Date.parse(`${asOf}T15:05:00+08:00`);
    const next = typeof nextSession === "function" ? nextSession(asOf) : null;
    const to = next ? Date.parse(`${next}T09:15:00+08:00`) : from + 18 * 3600 * 1000;
    const at = Date.parse(quote.quoteAt || "");
    const rawFetched = quote.fetchedAt !== null && quote.fetchedAt !== undefined && quote.fetchedAt !== ""
      ? Number(quote.fetchedAt)
      : NaN;
    const fetched = Number.isFinite(rawFetched) ? rawFetched : at;
    if (!Number.isFinite(at) || !(fetched >= from && fetched < to)) return false;
    if (quote.quoteAtIsTradeTime === true) {
      // 最后成交时间：必须是 asOf 当天收盘竞价之后（停牌股停在更早的日期，延迟行情停在盘中）。
      const text = shanghaiText(at);
      return text.slice(0, 10) === asOf && text.slice(11, 16) >= "15:00";
    }
    if (quote.quoteAtIsBatchTime === true) return false;
    return at >= from && at < to;
  }

  /** 快照能否作为 asOf 这根完整日线：收盘后的数据、昨收接得上、当天有成交、价格自洽、成交量单位一致。 */
  function barFromSnapshot(quote, lastRow, asOf) {
    if (!quote || !lastRow || !snapshotFinal(quote, asOf)) return null;
    const [open, high, low, close, preClose] = [quote.open, quote.high, quote.low, quote.latest, quote.preClose].map(Number);
    if (![open, high, low, close, preClose].every(value => Number.isFinite(value) && value > 0)) return null;
    const prevClose = Number(lastRow.close);
    if (!(prevClose > 0) || Math.abs(preClose - prevClose) > 0.011 || Math.abs(preClose / prevClose - 1) > 0.002) return null; // 除权分红或数据不连续
    if (high < Math.max(open, close) || low > Math.min(open, close)) return null;
    const volume = Number(quote.volume), amount = Number(quote.amount);
    if (!(volume > 0) || !(amount > 0)) return null; // 停牌
    const bar = { date: asOf, open, high, low, close, volume, amount, preClose,
      changePct: (close / preClose - 1) * 100, change: close - preClose, amplitude: (high - low) / preClose * 100 };
    const upperLimit = Number(quote.limitUp ?? quote.upperLimit);
    const lowerLimit = Number(quote.limitDown ?? quote.lowerLimit);
    if (Number.isFinite(upperLimit) && upperLimit > 0) bar.upperLimit = upperLimit;
    if (Number.isFinite(lowerLimit) && lowerLimit > 0) bar.lowerLimit = lowerLimit;
    if (typeof quote.isST === "boolean") bar.isST = quote.isST;
    if (typeof quote.noPriceLimit === "boolean") bar.noPriceLimit = quote.noPriceLimit;
    if (!lotsConsistent(bar) || !lotsConsistent(lastRow)) return null;
    // 换手率：快照自带的直接用；没有时按上一根日线的“成交量 / 换手率”推出流通股本再换算（股本短期不变）。
    const ownTurnover = quote.turnover !== null && quote.turnover !== undefined && quote.turnover !== ""
      ? Number(quote.turnover)
      : NaN;
    const lastTurnover = Number(lastRow.turnover), lastVolume = Number(lastRow.volume);
    if (Number.isFinite(ownTurnover) && ownTurnover > 0) bar.turnover = ownTurnover;
    else if (lastTurnover > 0 && lastVolume > 0) bar.turnover = Math.round(volume / (lastVolume / (lastTurnover / 100)) * 100 * 1e4) / 1e4;
    return bar;
  }

  /**
   * 取一只股票截至 asOf 的不复权日线（形如 fetchFull 的返回值）。
   * fetchFull() 完整下载：返回 { rows, adjustment: "none", source, provenance }。
   */
  async function historyUnlocked(code, asOf, fetchFull, bars, clone = true) {
    let stored = await read(code);
    // 当初下载的根数少于这次需要的根数，或本次请求的根数超出缓存上限 maxRows：重新完整下载，避免返回被截断的缓存结果。
    if (stored && bars > 0 && ((stored.requested || 0) < bars || bars > maxRows)) stored = null;
    const lastDate = stored?.rows.at(-1)?.date;
    if (stored && lastDate === asOf) { stats.hits += 1; return result(stored, "local", clone); }
    if (stored && prepared.asOf === asOf && lastDate === previousSession(asOf)) {
      const bar = barFromSnapshot(prepared.quotes.get(code), stored.rows.at(-1), asOf);
      if (bar) {
        const entry = { rows: [...stored.rows, bar].slice(-maxRows), source: stored.source, checkedAsOf: asOf, checkedAt: now(), requested: stored.requested };
        await write(code, entry);
        stats.appended += 1;
        return result(entry, "local+snapshot", clone);
      }
    }
    // 旧 V1 文件只有 checkedAsOf，没有短期检查时间：不能把缺尾误当成整日已确认停牌。
    const checkedAge = stored && Number.isFinite(stored.checkedAt) ? now() - stored.checkedAt : Infinity;
    if (stored && stored.checkedAsOf === asOf && lastDate && lastDate < asOf && checkedAge >= 0 && checkedAge < STALE_RETRY_MS) {
      stats.hits += 1;
      return result(stored, "local", clone);
    }
    const fresh = await fetchFull();
    stats.downloads += 1;
    // 只保存明确的不复权日线；应急源若给出其他口径，本次照常使用但不入库。
    // Validate the complete response before cutoff/maxRows filtering can hide
    // corrupt evidence. Empty histories remain uncached for new/suspended stocks.
    const allRows = fresh?.adjustment === "none" && fresh?.rows?.length !== 0
      ? validateDailyBarRows(fresh?.rows) : [];
    const rows = allRows.filter(row => row.date <= asOf);
    const cleanRow = row => Object.fromEntries(FIELDS.filter(key => row[key] !== undefined && row[key] !== null).map(key => [key, row[key]]));
    const cachedRows = rows.slice(-maxRows).map(cleanRow);
    if (rows.length) await write(code, { rows: cachedRows,
      source: String(fresh.source || ""), checkedAsOf: asOf, checkedAt: now(), requested: Math.min(maxRows, Math.max(bars, rows.length)) });
    // 下载与之后命中缓存返回同样的日期范围与字段口径（bars <= maxRows 时统一按 maxRows 截尾，bars > maxRows 时绕过缓存返回完整结果），结果不随缓存状态变化。
    if (fresh?.adjustment === "none" && Array.isArray(fresh?.rows)) {
      const cleanedRows = bars > maxRows
        ? rows.map(cleanRow)
        : (clone ? cachedRows.map(row => ({ ...row })) : cachedRows.slice());
      return { ...fresh, rows: cleanedRows };
    }
    return fresh;
  }

  async function history(security, asOf, fetchFull, { bars = 0, clone = true } = {}) {
    const code = safeCode(security?.code);
    if (!code || !asOf) return fetchFull();
    const prev = historyLocks.get(code) || Promise.resolve();
    const run = () => historyUnlocked(code, asOf, fetchFull, bars, clone);
    const next = prev.then(run, run);
    const marker = next.catch(() => {});
    historyLocks.set(code, marker);
    try {
      return await next;
    } finally {
      if (historyLocks.get(code) === marker) historyLocks.delete(code);
    }
  }

  function result(entry, cacheState, clone = true) {
    return { rows: clone ? entry.rows.map(row => ({ ...row })) : entry.rows.slice(), adjustment: "none", source: entry.source || "local-store",
      provenance: { source: entry.source || "local-store", amountUnit: "CNY", volumeUnit: "lot", cache: cacheState } };
  }

  const peek = code => {
    const clean = safeCode(code);
    return clean ? read(clean) : Promise.resolve(null);
  };

  const DEFAULT_UNIVERSE_ESTIMATE = 5400;

  function extractUniverseCodes(parsed) {
    if (!parsed || typeof parsed !== "object") return null;
    const codes = new Set();
    if (Array.isArray(parsed.rows)) {
      for (const item of parsed.rows) {
        const code = safeCode(typeof item === "string" ? item : item?.code);
        if (code) codes.add(code);
      }
    } else if (parsed.v === 1 && parsed.boards && typeof parsed.boards === "object" && !Array.isArray(parsed.boards)) {
      for (const rows of Object.values(parsed.boards)) {
        if (!Array.isArray(rows)) continue;
        for (const item of rows) {
          const code = safeCode(typeof item === "string" ? item : item?.code);
          if (code) codes.add(code);
        }
      }
    }
    return codes.size > 4000 ? codes : null;
  }

  async function readUniverseCodes(base) {
    try {
      const raw = await fs.promises.readFile(path.join(base, "selection-universe.json"), "utf8");
      return extractUniverseCodes(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  function readUniverseCountSync(base) {
    try {
      const raw = fs.readFileSync(path.join(base, "selection-universe.json"), "utf8");
      const codes = extractUniverseCodes(JSON.parse(raw));
      return codes ? codes.size : 0;
    } catch {
      return 0;
    }
  }

  async function readStoredLastBarDate(fullPath) {
    try {
      const parsed = JSON.parse(await fs.promises.readFile(fullPath, "utf8"));
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.rows) || !parsed.rows.length) return null;
      const lastRow = parsed.rows.at(-1);
      const date = Array.isArray(lastRow) ? String(lastRow[0] || "") : String(lastRow?.date || "");
      return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
    } catch {
      return null;
    }
  }

  async function cleanupStaleBars({ activeCodes, maxAgeDays = 180 } = {}) {
    const base = dir();
    if (!base) return { removedTmp: 0, removedOrphans: 0 };
    let entries;
    try {
      entries = await fs.promises.readdir(base, { withFileTypes: true });
    } catch {
      return { removedTmp: 0, removedOrphans: 0 };
    }
    const explicitActiveCodes = activeCodes !== undefined;
    let codeSet = null;
    if (activeCodes instanceof Set) {
      codeSet = activeCodes;
    } else if (Array.isArray(activeCodes)) {
      codeSet = new Set(
        activeCodes
          .map(item => (typeof item === "string" ? item.trim() : String(item?.code || "").trim()))
          .filter(Boolean)
      );
    } else if (!explicitActiveCodes) {
      codeSet = await readUniverseCodes(base);
    }
    const pruneByUniverse = Boolean(codeSet && codeSet.size > 4000);
    const pruneByBarDate = !explicitActiveCodes && !pruneByUniverse;
    const maxAgeMs = Math.max(1, Number(maxAgeDays) || 180) * 24 * 3600 * 1000;
    const currentMs = now();
    const cutoffDate = shanghaiText(currentMs - maxAgeMs).slice(0, 10);
    let removedTmp = 0;
    let removedOrphans = 0;
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const fullPath = path.join(base, entry.name);
      if (entry.name.endsWith(".tmp")) {
        if (activeTempFiles.has(fullPath)) continue;
        if (!/^\d{6}\.json\.\d+\.\d+\.tmp$/.test(entry.name)) {
          try {
            const stat = await fs.promises.stat(fullPath);
            if (currentMs - stat.mtimeMs <= STALE_RETRY_MS) continue;
          } catch {
            continue;
          }
        }
        try {
          await fs.promises.rm(fullPath, { force: true });
          removedTmp += 1;
        } catch {
          // Ignore races on leftover temp cleanup.
        }
        continue;
      }
      if (!pruneByUniverse && !pruneByBarDate) continue;
      const match = /^(\d{6})\.json$/.exec(entry.name);
      if (!match) continue;
      if (pruneByUniverse && codeSet.has(match[1])) continue;
      try {
        const stat = await fs.promises.stat(fullPath);
        if (currentMs - stat.mtimeMs <= maxAgeMs) continue;
        if (pruneByBarDate) {
          const lastBarDate = await readStoredLastBarDate(fullPath);
          if (!lastBarDate || lastBarDate >= cutoffDate) continue;
        }
        memory.delete(match[1]);
        verified.delete(match[1]);
        await ensureMetaIndexLoaded();
        if (metaIndex.delete(match[1])) metaIndexDirty = true;
        await fs.promises.rm(fullPath, { force: true });
        removedOrphans += 1;
      } catch {
        // Ignore concurrently removed or inaccessible files.
      }
    }
    if (removedOrphans > 0) {
      quickCoverageMemo = null;
      await flushIndex();
    }
    return { removedTmp, removedOrphans };
  }

  const STAT_CONCURRENCY = 32;

  async function clearAllBars() {
    if (indexFlushTimer) {
      clearTimeout(indexFlushTimer);
      indexFlushTimer = null;
    }
    metaIndexDirty = false;
    await indexFlushChain;
    memory.clear();
    verified.clear();
    metaIndex.clear();
    metaIndexDirty = false;
    quickCoverageMemo = null;
    ensuredDir = null;
    prepared = { asOf: "", quotes: new Map() };
    stats.hits = 0;
    stats.appended = 0;
    stats.downloads = 0;
    stats.writeFailures = 0;
    const base = dir();
    if (!base) return { removedFiles: 0, freedBytes: 0 };
    await fs.promises.rm(path.join(base, INDEX_FILE_NAME), { force: true }).catch(() => {});
    let entries;
    try {
      entries = await fs.promises.readdir(base, { withFileTypes: true });
    } catch {
      return { removedFiles: 0, freedBytes: 0 };
    }
    const targets = [];
    for (const entry of entries) {
      if (entry.isFile() && /^\d{6}\.json$/.test(entry.name)) {
        targets.push(path.join(base, entry.name));
      }
    }
    let removedFiles = 0;
    let freedBytes = 0;
    let cursor = 0;
    const workerCount = Math.min(STAT_CONCURRENCY, targets.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (cursor < targets.length) {
        const fullPath = targets[cursor++];
        try {
          const stat = await fs.promises.lstat(fullPath);
          if (stat.isSymbolicLink() || !stat.isFile()) continue;
          const size = Number(stat.size) || 0;
          await fs.promises.rm(fullPath, { force: true });
          removedFiles += 1;
          freedBytes += size;
        } catch {
          // Ignore concurrently removed or inaccessible files.
        }
      }
    }));
    return { removedFiles, freedBytes };
  }

  async function getStorageStatsAsync() {
    const base = dir();
    if (!base) return { fileCount: 0, totalBytes: 0 };
    let entries;
    try {
      entries = await fs.promises.readdir(base, { withFileTypes: true });
    } catch {
      return { fileCount: 0, totalBytes: 0 };
    }
    const targets = [];
    for (const entry of entries) {
      if (entry.isFile() && /^\d{6}\.json$/.test(entry.name)) {
        targets.push(path.join(base, entry.name));
      }
    }
    let fileCount = 0;
    let totalBytes = 0;
    let cursor = 0;
    const workerCount = Math.min(STAT_CONCURRENCY, targets.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (cursor < targets.length) {
        const index = cursor;
        cursor += 1;
        try {
          const stat = await fs.promises.stat(targets[index]);
          fileCount += 1;
          totalBytes += stat.size;
        } catch {
          // Ignore concurrently removed files.
        }
      }
    }));
    return { fileCount, totalBytes };
  }

  async function readUniverseCountCached(base) {
    const universeFile = path.join(base, "selection-universe.json");
    try {
      const stat = await fs.promises.stat(universeFile);
      if (
        universeCountMemo
        && universeCountMemo.file === universeFile
        && universeCountMemo.size === stat.size
        && universeCountMemo.mtimeMs === stat.mtimeMs
      ) {
        return universeCountMemo.count;
      }
      const codes = await readUniverseCodes(base);
      const count = codes ? codes.size : 0;
      universeCountMemo = { file: universeFile, size: stat.size, mtimeMs: stat.mtimeMs, count };
      return count;
    } catch {
      universeCountMemo = null;
      return 0;
    }
  }

  async function getCoverageQuickAsync() {
    const base = dir();
    if (!base) return { fileCount: 0, estimatedRatio: 0 };
    const currentMs = now();
    if (quickCoverageMemo && quickCoverageMemo.base === base && currentMs - quickCoverageMemo.at < 3000) {
      return quickCoverageMemo.value;
    }
    const [names, universeCount] = await Promise.all([
      fs.promises.readdir(base).catch(() => []),
      readUniverseCountCached(base)
    ]);
    let fileCount = 0;
    for (let i = 0; i < names.length; i += 1) {
      if (/^\d{6}\.json$/.test(names[i])) fileCount += 1;
    }
    const denominator = universeCount > 0 ? universeCount : DEFAULT_UNIVERSE_ESTIMATE;
    const estimatedRatio = fileCount > 0
      ? Math.min(1, Math.round((fileCount / denominator) * 1000) / 1000)
      : 0;
    const value = { fileCount, estimatedRatio };
    quickCoverageMemo = { base, at: currentMs, value };
    return value;
  }

  async function getCoverageSummaryAsync() {
    const base = dir();
    const [{ fileCount, totalBytes }, universeCodes] = await Promise.all([
      getStorageStatsAsync(),
      base ? readUniverseCodes(base) : Promise.resolve(null)
    ]);
    const universeCount = universeCodes ? universeCodes.size : 0;
    const denominator = universeCount > 0 ? universeCount : DEFAULT_UNIVERSE_ESTIMATE;
    const estimatedRatio = fileCount > 0
      ? Math.min(1, Math.round((fileCount / denominator) * 1000) / 1000)
      : 0;
    return { fileCount, totalBytes, estimatedRatio };
  }

  function getStorageStats() {
    const base = dir();
    if (!base) return { fileCount: 0, totalBytes: 0 };
    try {
      const entries = fs.readdirSync(base, { withFileTypes: true });
      let fileCount = 0;
      let totalBytes = 0;
      for (const entry of entries) {
        if (!entry.isFile() || !/^\d{6}\.json$/.test(entry.name)) continue;
        try {
          const stat = fs.statSync(path.join(base, entry.name));
          fileCount += 1;
          totalBytes += stat.size;
        } catch {
          // Ignore concurrently removed files.
        }
      }
      return { fileCount, totalBytes };
    } catch {
      return { fileCount: 0, totalBytes: 0 };
    }
  }

  function getCoverageSummary() {
    const { fileCount, totalBytes } = getStorageStats();
    const base = dir();
    const universeCount = base ? readUniverseCountSync(base) : 0;
    const denominator = universeCount > 0 ? universeCount : DEFAULT_UNIVERSE_ESTIMATE;
    const estimatedRatio = fileCount > 0
      ? Math.min(1, Math.round((fileCount / denominator) * 1000) / 1000)
      : 0;
    return { fileCount, totalBytes, estimatedRatio };
  }

  let startupCleanupTimer = setTimeout(() => {
    startupCleanupTimer = null;
    void cleanupStaleBars().catch(() => {});
  }, 15000);
  startupCleanupTimer?.unref?.();

  function shutdown() {
    if (startupCleanupTimer) {
      clearTimeout(startupCleanupTimer);
      startupCleanupTimer = null;
    }
    if (indexFlushTimer) {
      clearTimeout(indexFlushTimer);
      indexFlushTimer = null;
    }
    return flushIndex();
  }

  /** 本机已有日线的股票代码（只列目录，不读内容、不联网）。 */
  async function listLocalCodes() {
    const base = dir();
    if (!base) return [];
    let names;
    try { names = await fs.promises.readdir(base); }
    catch { return []; }
    return names.map(name => /^(\d{6})\.json$/.exec(name)?.[1]).filter(Boolean).sort();
  }

  /**
   * 只读本机已存的不复权日线：不联网、不补最新一根、不改文件。读不到或校验不过返回 null。
   * 供「策略实测榜」这类只做历史统计的功能使用，避免为了统计触发全市场下载。
   */
  async function readLocal(code, { clone = true } = {}) {
    const safe = safeCode(code);
    if (!safe) return null;
    const entry = await read(safe, { persistIndex: false });
    return entry
      ? {
          rows: clone ? entry.rows.map(row => ({ ...row })) : entry.rows.slice(),
          lastDate: entry.rows.at(-1)?.date || null,
          source: entry.source || "local-store"
        }
      : null;
  }

  return {
    prepareDay,
    history,
    peek,
    listLocalCodes,
    readLocal,
    flush: () => flushIndex(),
    getDirectory: () => dir(),
    cleanupStaleBars,
    clearAllBars,
    getStorageStats,
    getStorageStatsAsync,
    getCoverageSummary,
    getCoverageSummaryAsync,
    getCoverageQuickAsync,
    shutdown,
    stats: () => ({ ...stats })
  };
}

module.exports = { createDailyBarStore, lotsConsistent };
