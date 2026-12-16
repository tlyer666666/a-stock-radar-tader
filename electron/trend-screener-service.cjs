"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { performance: clock } = require("node:perf_hooks");
const { BoundedCache } = require("./bounded-cache.cjs");
const { createTradingCalendar, validDate } = require("./trend-trading-calendar.cjs");
const { isBseAshareCode } = require("./price-limit-rules.cjs");

const BOARDS = Object.freeze([
  { id: "mainSZ", label: "深市主板", filter: "m:0+t:6" },
  { id: "mainSH", label: "沪市主板", filter: "m:1+t:2" },
  { id: "growth", label: "创业板", filter: "m:0+t:80" },
  { id: "star", label: "科创板", filter: "m:1+t:23" },
  { id: "beijing", label: "北交所", filter: "m:0+t:81+s:2048" }
]);
const PAGE_SIZE = 100;
const MAX_UNIVERSE_TOTAL = 20000;
const MAX_DIAGNOSTIC_REASON_DETAILS = 100;
const MAX_SCAN_ERROR_DETAILS = 200;
const MIN_STOCK_BARS = 250;
const MIN_BENCHMARK_BARS = 80;
const MAX_CACHE_ENTRIES = 10000;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_CACHE_ENTRY_BYTES = 4 * 1024 * 1024;
const CACHE_TTL_MS = 15 * 60 * 1000;
const UNIVERSE_CACHE_FRESH_MS = 6 * 60 * 60 * 1000;
const UNIVERSE_CACHE_FALLBACK_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_HISTORY_CONCURRENCY = 6;
const PIPELINE_VERSION = "trend-scan-3.3.0";
// 只有涨停形态（classic/quality）要求近期涨停；经典技术策略库不要求。
const LIMIT_STRATEGY_IDS = new Set(["classic-v1", "quality-v2"]);
const { loadNamedConfig } = require("./config-loader.cjs");
const TREND_LIBRARY = loadNamedConfig("trend-strategy-library");
const MAX_STRATEGIES = TREND_LIBRARY.length + 2;

const FUNNEL_STAGES = ["rawValidated", "recentLimitPassed", "trendPassed", "technicalTriggered", "riskPassed"];
const TECHNICAL_LABELS = Object.fromEntries(TREND_LIBRARY.map(item => [item.id, item.technicalLabels]));
function emptyDiagnostics() {
  return { sources: [], funnel: { universeEligible: 0, ...Object.fromEntries(FUNNEL_STAGES.map(key => [key, 0])) }, reasons: [] };
}
function technicalTriggered(candidate) {
  if (candidate.stage === "signal") return true;
  const labels = TECHNICAL_LABELS[candidate.strategy?.id];
  if (!labels) return Array.isArray(candidate.patterns) && candidate.patterns.length > 0;
  return labels.every(label => candidate.evidence?.some(row => row.label === label && row.passed === true));
}

function emptyPerformance() {
  return { rawRequests: 0, adjustedRequests: 0, cacheHits: 0,
    prefilterExcluded: 0, elapsedMs: 0, peakHistoryConcurrency: 0 };
}

function validAStock(code) {
  return /^(?:00[0-3]|30[012]|60[0135]|68[89])\d{3}$/.test(code) ||
    isBseAshareCode(code);
}

function riskName(name) {
  const text = String(name || "").replace(/\s+/g, "").toUpperCase();
  return text.includes("ST") || text.includes("退");
}

function normalizeSecurity(row) {
  const code = String(row?.code ?? row?.f12 ?? "").trim();
  const name = String(row?.name ?? row?.f14 ?? "").trim();
  if (!validAStock(code) || riskName(name) || row?.isST === true || row?.st === true) {
    return null;
  }
  const exchange = /^(?:60[0135]|68[89])/.test(code) ? "SH" : isBseAshareCode(code) ? "BJ" : "SZ";
  return {
    code, name, secid: `${exchange === "SH" ? 1 : 0}.${code}`,
    thscode: `${code}.${exchange}`, assetType: "stock",
    industry: String(row?.industry ?? row?.f100 ?? "未分类"),
    ...(isoDate(row?.listingDate) ? { listingDate: row.listingDate, listingDateSource: String(row.listingDateSource || "provided-listing-date") } : {})
  };
}

function knownSuspended(row) {
  return row?.suspended === true || row?.isSuspended === true || row?.tradingStatus === "suspended";
}

const isoDate = validDate;

function sortBarsAscending(rows) {
  for (let i = 1; i < rows.length; i += 1) {
    if (rows[i].date < rows[i - 1].date) {
      rows.sort((left, right) => (left.date < right.date ? -1 : left.date > right.date ? 1 : 0));
      break;
    }
  }
  return rows;
}

function validBars(input, cutoff, priceOnly = false) {
  const source = Array.isArray(input) ? input : input?.rows;
  if (!Array.isArray(source)) return [];
  const seen = new Set();
  const rows = [];
  for (const row of source) {
    const date = row?.date;
    if (!isoDate(date)) throw new Error(`日线日期无效：${String(date || "缺失")}`);
    if (date > cutoff) continue;
    if (seen.has(date)) throw new Error(`日线日期重复：${date}`);
    if ([row?.open, row?.high, row?.low, row?.close, ...(priceOnly ? [] : [row?.volume, row?.amount])]
      .some((value) => value === null || value === undefined || value === "")) throw new Error(`日线字段缺失：${date}`);
    const open = Number(row.open), high = Number(row.high), low = Number(row.low);
    const close = Number(row.close);
    const volume = priceOnly && row.volume == null ? null : Number(row.volume);
    const amount = priceOnly && row.amount == null ? null : Number(row.amount);
    if (![open, high, low, close].every(Number.isFinite) ||
        open <= 0 || high < Math.max(open, close) || low > Math.min(open, close) ||
        low <= 0 || [volume, amount].some(value => priceOnly && value === null ? false : !Number.isFinite(value) || value < 0)) throw new Error(`日线价格或成交无效：${date}`);
    seen.add(date);
    rows.push({ ...row, date, open, high, low, close, volume, amount });
  }
  return sortBarsAscending(rows);
}

function clone(value) { return structuredClone(value); }
function errorMessage(error) { return error instanceof Error ? error.message : String(error); }
function strategySetHash(snapshots) {
  return createHash("sha256").update(JSON.stringify(snapshots)).digest("hex");
}
function strategyStatus(snapshots, hash) {
  return {
    strategies: snapshots, strategySetHash: hash,
    ...(snapshots.length === 1 ? { strategy: snapshots[0] } : {}),
    strategyStats: snapshots.map(strategy => ({ strategy, processed: 0, candidateCount: 0,
      excluded: 0, unavailable: 0, failed: 0, coverageComplete: false }))
  };
}

function createTrendScreenerService(deps) {
  if (![deps?.fetchUniversePage, deps?.fetchHistory, deps?.fetchBenchmark].every((fn) => typeof fn === "function")) {
    throw new TypeError("趋势扫描需要证券名单、日线与基准行情适配器");
  }
  const now = typeof deps.now === "function" ? deps.now : () => new Date();
  const baseCalendar = deps.calendar || createTradingCalendar();
  // Past the bundled exchange calendar, sessions are inferred from real index bars per scan.
  let calendar = baseCalendar;
  const engine = () => require("./trend-screener-engine.cjs");
  const strategies = () => require("./trend-strategy.cjs");
  const rank = deps.rankCandidates || ((rows, options) => strategies().rankTrendStrategyCandidates(rows, options));
  // Injected evaluators may have different necessary conditions. Production uses
  // the shared engine prefilter, while an injected evaluator opts in explicitly.
  const prefilter = deps.prefilterStock || (deps.evaluateStock || deps.evaluateBatch ? null
    : (input, _options, all = []) => engine().prefilterTrendStock(input, { requireLimit: limitRequired(all) }));
  const limitRequired = optionsArray => optionsArray.every(options => LIMIT_STRATEGY_IDS.has(options?.strategyId ?? "classic-v1"));
  // A service epoch prevents a renderer from reusing a cursor after a process restart.
  const candidateEpoch = randomUUID();
  let candidateRevision = 0;
  let generation = 0;
  let active = null;
  let cacheBasis = "";
  const cache = new BoundedCache({
    maxEntries: MAX_CACHE_ENTRIES,
    maxBytes: MAX_CACHE_BYTES,
    maxEntryBytes: MAX_CACHE_ENTRY_BYTES,
    now: () => new Date(now()).getTime()
  });
  let diagnosticReasonIndex = new Map();
  let diagnosticReasonOverflow = null;
  let omittedErrorCount = 0;
  let errorSummary = null;
  // Slots belong to the service, not a job. Cancelling cannot release a slot
  // until its physical request settles, even if an adapter ignores AbortSignal.
  let historyInFlight = 0;
  const historyWaiters = [];
  let statusVersion = 0;
  let sourcesRefreshedAtVersion = -1;
  let progressSnapshotCache = { version: -1, json: "" };
  const bumpStatusVersion = () => { statusVersion += 1; };
  let universeCacheWriteChain = Promise.resolve();
  const initialStrategies = [strategies().normalizeTrendStrategy()];
  let status = {
    jobId: "", phase: "idle", startedAt: "", updatedAt: "", asOf: "",
    universeLoaded: 0, universeExpected: null, processed: 0, excluded: 0,
    unavailable: 0, failed: 0, coverageComplete: false, marketGate: "unknown",
    boards: BOARDS.map(({ id, label }) => ({ id, label, expected: null, loaded: 0, complete: false })),
    candidates: [], errors: [], note: "尚未扫描。公开行情规则推算，待核验；策略收益未经验证。",
    validation: "unvalidated", ...strategyStatus(initialStrategies, strategySetHash(initialStrategies)), performance: emptyPerformance(), diagnostics: emptyDiagnostics(), freshness: { state: "unknown", expectedDate: null, actualDate: null, reason: "等待核对行情日期" }
  };
  const stamp = () => new Date(now()).toISOString();
  const current = (token) => active === token && !token.cancelled;
  const elapsed = (token) => Math.max(0, Math.round(clock.now() - token.startedClock));
  const refreshSources = token => {
    if (active !== token || typeof deps.getDiagnostics !== "function") return;
    const sources = deps.getDiagnostics({ signal: token.controller.signal })?.sources;
    if (Array.isArray(sources)) {
      status.diagnostics.sources = clone(sources);
      bumpStatusVersion();
      sourcesRefreshedAtVersion = statusVersion;
    }
  };
  const publish = (token, withSources = false) => {
    if (current(token)) {
      status.updatedAt = stamp();
      status.performance.elapsedMs = elapsed(token);
      bumpStatusVersion();
      if (withSources) refreshSources(token);
    }
  };
  const snapshot = (cursor) => {
    if (active && current(active) && sourcesRefreshedAtVersion !== statusVersion) {
      refreshSources(active);
      sourcesRefreshedAtVersion = statusVersion;
    }
    const unchanged = Boolean(
      cursor
      && cursor.candidateEpoch === candidateEpoch
      && cursor.jobId === status.jobId
      && cursor.candidateRevision === candidateRevision
    );
    // Cache serialized progress by monotonic statusVersion; only re-stringify when status mutates.
    if (progressSnapshotCache.version !== statusVersion) {
      const { candidates: _omittedCandidates, ...progress } = status;
      progressSnapshotCache = {
        version: statusVersion,
        json: JSON.stringify(progress)
      };
    }
    const value = JSON.parse(progressSnapshotCache.json);
    if (!unchanged) {
      value.candidates = status.candidates.length ? clone(status.candidates) : [];
    }
    value.candidateEpoch = candidateEpoch;
    value.candidateRevision = candidateRevision;
    if (active && current(active)) value.performance.elapsedMs = elapsed(active);
    return value;
  };
  const fail = (token, stage, message, code) => {
    if (!current(token)) return;
    if (status.errors.length < MAX_SCAN_ERROR_DETAILS) {
      status.errors.push({ ...(code ? { code } : {}), stage, message });
    } else {
      omittedErrorCount += 1;
      if (!errorSummary) {
        errorSummary = {
          code: "TREND_ERRORS_TRUNCATED",
          stage: "summary",
          message: ""
        };
        status.errors.push(errorSummary);
      }
      errorSummary.message = `为控制扫描状态占用，另有 ${omittedErrorCount} 条错误未逐条展示；请结合失败计数和板块覆盖信息判断。`;
    }
    status.updatedAt = stamp();
    bumpStatusVersion();
  };

  function drainHistoryQueue() {
    while (historyInFlight < MAX_HISTORY_CONCURRENCY && historyWaiters.length) {
      const waiter = historyWaiters.shift();
      waiter.token.controller.signal.removeEventListener("abort", waiter.abort);
      if (waiter.token.controller.signal.aborted) {
        waiter.reject(waiter.token.controller.signal.reason);
        continue;
      }
      historyInFlight += 1;
      waiter.resolve();
    }
  }

  async function withHistorySlot(token, operation) {
    const signal = token.controller.signal;
    signal.throwIfAborted();
    await new Promise((resolve, reject) => {
      const waiter = { token, resolve, reject, abort: null };
      waiter.abort = () => {
        const index = historyWaiters.indexOf(waiter);
        if (index >= 0) historyWaiters.splice(index, 1);
        signal.removeEventListener("abort", waiter.abort);
        reject(signal.reason);
      };
      historyWaiters.push(waiter);
      signal.addEventListener("abort", waiter.abort, { once: true });
      drainHistoryQueue();
    });
    try {
      signal.throwIfAborted();
      if (!current(token)) return null;
      if (historyInFlight > status.performance.peakHistoryConcurrency) {
        status.performance.peakHistoryConcurrency = historyInFlight;
        bumpStatusVersion();
      }
      return await operation();
    } finally {
      historyInFlight -= 1;
      drainHistoryQueue();
    }
  }

  function fetchStockHistory(token, security, adjustment, extraOptions = null) {
    return withHistorySlot(token, () => {
      status.performance[adjustment === "none" ? "rawRequests" : "adjustedRequests"] += 1;
      bumpStatusVersion();
      return deps.fetchHistory(security, adjustment, {
        signal: token.controller.signal,
        ...(extraOptions || {})
      });
    });
  }

  function normalizeOptions(options) {
    if (!options || typeof options !== "object" || Array.isArray(options) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(options)) ||
        Reflect.ownKeys(options).some(key => !["strategyId", "config", "preset", "strategies", "forceRefresh"].includes(key))) {
      throw new TypeError("扫描参数仅允许 strategyId、config、strategies 和 forceRefresh");
    }
    if (options.forceRefresh !== undefined && typeof options.forceRefresh !== "boolean") {
      throw new TypeError("强制刷新参数 forceRefresh 必须为布尔值");
    }
    let selections;
    if (Object.hasOwn(options, "strategies")) {
      if (Object.hasOwn(options, "strategyId") || Object.hasOwn(options, "config") || Object.hasOwn(options, "preset")) {
        throw new TypeError("多策略参数 strategies 不能与单策略 strategyId/config 混用");
      }
      if (!Array.isArray(options.strategies) || options.strategies.length < 1 || options.strategies.length > MAX_STRATEGIES) {
        throw new TypeError(`策略列表必须包含 1 至 ${MAX_STRATEGIES} 个策略配置`);
      }
      selections = Array.from(options.strategies, option => {
        if (!option || typeof option !== "object" || Array.isArray(option) || !Object.hasOwn(option, "strategyId") ||
            typeof option.strategyId !== "string" || Reflect.ownKeys(option).some(key => !["strategyId", "config", "preset"].includes(key))) {
          throw new TypeError("策略列表每项必须提供 strategyId 参数");
        }
        return strategies().normalizeTrendStrategy(option);
      });
      if (new Set(selections.map(strategy => strategy.id)).size !== selections.length) {
        throw new TypeError("策略列表不能重复选择相同策略");
      }
    } else {
      selections = [strategies().normalizeTrendStrategy({
        ...(options.strategyId !== undefined ? { strategyId: options.strategyId } : {}),
        ...(options.preset !== undefined ? { preset: options.preset } : {}),
        ...(options.config !== undefined ? { config: options.config } : {})
      })];
    }
    selections.sort((left, right) => left.id.localeCompare(right.id));
    return { strategies: selections, strategySetHash: strategySetHash(selections), forceRefresh: options.forceRefresh === true };
  }

  function resolveUniverseCacheFile() {
    const target = typeof deps.universeCacheFile === "function"
      ? deps.universeCacheFile()
      : deps.universeCacheFile;
    return typeof target === "string" && target ? target : null;
  }

  function shanghaiDateText(dateVal = now()) {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(new Date(dateVal));
  }

  async function readUniverseCache() {
    const file = resolveUniverseCacheFile();
    if (!file) return null;
    try {
      const parsed = JSON.parse(await fs.promises.readFile(file, "utf8"));
      if (
        parsed?.v !== 1
        || !Number.isFinite(parsed.savedAt)
        || !parsed.boards
        || typeof parsed.boards !== "object"
        || Array.isArray(parsed.boards)
      ) {
        return null;
      }
      const ageMs = new Date(now()).getTime() - Number(parsed.savedAt);
      if (!(ageMs >= 0 && ageMs <= UNIVERSE_CACHE_FALLBACK_MS)) return null;
      return { ...parsed, ageMs, isFresh: ageMs <= UNIVERSE_CACHE_FRESH_MS };
    } catch {
      return null;
    }
  }

  function writeUniverseCache(boardEntries) {
    const file = resolveUniverseCacheFile();
    if (!file) return Promise.resolve(false);
    const keepRow = row => {
      const code = String(row?.code ?? row?.f12 ?? "").trim();
      const name = String(row?.name ?? row?.f14 ?? "").trim();
      const exchange = /^(?:60[0135]|68[89])/.test(code) ? "SH" : isBseAshareCode(code) ? "BJ" : "SZ";
      return {
        code,
        name,
        secid: String(row?.secid || `${exchange === "SH" ? 1 : 0}.${code}`),
        industry: String(row?.industry ?? row?.f100 ?? "未分类"),
        assetType: row?.assetType || "stock",
        ...(isoDate(row?.listingDate)
          ? { listingDate: row.listingDate, listingDateSource: String(row.listingDateSource || "provided-listing-date") }
          : {})
      };
    };
    const currentTime = new Date(now());
    const payload = {
      v: 1,
      savedAt: currentTime.getTime(),
      savedDate: shanghaiDateText(currentTime),
      boards: Object.fromEntries(boardEntries.map(entry => [entry.label, entry.rows.map(keepRow)]))
    };
    const run = async () => {
      const tempFile = path.join(path.dirname(file), `selection-universe.json.${process.pid}.${Date.now()}.tmp`);
      try {
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        await fs.promises.writeFile(tempFile, JSON.stringify(payload), { mode: 0o600 });
        await fs.promises.rename(tempFile, file);
        return true;
      } catch {
        await fs.promises.rm(tempFile, { force: true }).catch(() => {});
        return false;
      }
    };
    universeCacheWriteChain = universeCacheWriteChain.then(run, run);
    return universeCacheWriteChain;
  }

  async function loadUniverse(token) {
    const unique = new Map();
    const closeSnapshots = new Map();
    token.closeSnapshots = closeSnapshots;
    const loadedCodes = new Set();
    const cachedUniverse = await readUniverseCache();
    if (!current(token)) return null;

    let boardResults = null;
    if (
      !token.forceRefresh
      && cachedUniverse?.isFresh
      && BOARDS.every(def => Array.isArray(cachedUniverse.boards[def.label]) && cachedUniverse.boards[def.label].length > 0)
    ) {
      boardResults = BOARDS.map((definition, boardIndex) => {
        const savedRows = cachedUniverse.boards[definition.label].map(row => ({ ...row }));
        const board = status.boards[boardIndex];
        board.expected = savedRows.length;
        board.loaded = savedRows.length;
        board.complete = true;
        board.fromCache = cachedUniverse.savedDate || "cache";
        return {
          boardIndex,
          label: definition.label,
          expected: savedRows.length,
          loaded: savedRows.length,
          complete: true,
          fromCache: board.fromCache,
          rows: savedRows,
          error: null
        };
      });
    } else {
      let expectedSum = 0;
      let liveLoadedCount = 0;
      let fatalError = null;

      const validatePageResponse = (response, page, currentTotal, received) => {
        const reported = Number(response?.total);
        if (
          response?.total === null
          || response?.total === undefined
          || !Number.isSafeInteger(reported)
          || reported < 0
          || !Array.isArray(response?.rows)
        ) {
          throw new Error(`第 ${page} 页缺少有效 total/rows`);
        }
        let nextTotal = currentTotal;
        if (nextTotal === null) {
          if (reported > MAX_UNIVERSE_TOTAL - expectedSum) {
            const error = new Error(`全市场证券名单超过安全上限 ${MAX_UNIVERSE_TOTAL.toLocaleString("zh-CN")}，已停止扫描`);
            error.code = "TREND_UNIVERSE_LIMIT_EXCEEDED";
            throw error;
          }
          nextTotal = reported;
          expectedSum += nextTotal;
        } else if (reported !== nextTotal) {
          throw new Error(`第 ${page} 页总数从 ${nextTotal} 变为 ${reported}`);
        }
        const rows = response.rows;
        if (rows.length > PAGE_SIZE) throw new Error(`第 ${page} 页返回 ${rows.length} 条，超过请求上限 ${PAGE_SIZE}`);
        if (nextTotal === 0) {
          if (rows.length) throw new Error("总数为零却返回证券");
          return { total: 0, rows: [], done: true };
        }
        if (!rows.length) throw new Error(`第 ${page} 页为空，已取 ${received}/${nextTotal}`);
        return { total: nextTotal, rows, done: false };
      };

      const loadBoardPages = async (definition, boardIndex, prefetchedFirstPage = null, prefetchedError = null) => {
        const board = status.boards[boardIndex];
        let total = null;
        let received = 0;
        const seenOnBoard = new Set();
        const collectedRows = [];
        try {
          if (prefetchedError) throw prefetchedError;
          for (let page = 1; current(token) && !fatalError; page += 1) {
            const response = page === 1 && prefetchedFirstPage !== null
              ? prefetchedFirstPage
              : await deps.fetchUniversePage({
                  filter: definition.filter,
                  page,
                  pageSize: PAGE_SIZE,
                  signal: token.controller.signal
                });
            if (!current(token) || fatalError) return null;
            const checked = validatePageResponse(response, page, total, received);
            if (total === null) {
              total = checked.total;
              board.expected = total;
              status.universeExpected = expectedSum;
              bumpStatusVersion();
            }
            if (checked.done) break;
            for (const row of checked.rows) {
              const code = String(row?.code ?? row?.f12 ?? "").trim();
              if (!code || seenOnBoard.has(code)) throw new Error(`第 ${page} 页重复或缺少证券代码 ${code}`);
              seenOnBoard.add(code);
              received += 1;
              collectedRows.push(row);
            }
            liveLoadedCount += checked.rows.length;
            board.loaded = received;
            status.universeLoaded = liveLoadedCount;
            publish(token);
            if (received >= total) break;
            if (checked.rows.length < PAGE_SIZE) throw new Error(`第 ${page} 页不足 ${PAGE_SIZE} 条，已取 ${received}/${total}`);
          }
          if (!current(token) || fatalError) return null;
          if (received !== total) throw new Error(`板块名单缺页：${received}/${total}`);
          board.complete = true;
          bumpStatusVersion();
          return {
            boardIndex,
            label: definition.label,
            expected: total,
            loaded: received,
            complete: true,
            fromCache: null,
            rows: collectedRows,
            error: null
          };
        } catch (error) {
          if (!current(token)) return null;
          if (error?.code === "TREND_UNIVERSE_LIMIT_EXCEEDED") {
            status.universeExpected = null;
            bumpStatusVersion();
            if (!fatalError) fatalError = error;
            throw error;
          }
          if (error?.code === "MARKET_DATA_SOURCE_UNAVAILABLE" && !cachedUniverse) {
            if (!fatalError) fatalError = error;
            throw error;
          }
          return {
            boardIndex,
            label: definition.label,
            expected: total,
            loaded: received,
            complete: false,
            fromCache: null,
            rows: collectedRows,
            error: errorMessage(error)
          };
        }
      };

      // Probe board 0 page 1 first so source-wide outages or implausible totals fail fast on call #1,
      // then fan out all 5 boards (including remaining pages of board 0) concurrently in parallel.
      let firstPageResponse = null;
      let firstPageError = null;
      try {
        firstPageResponse = await deps.fetchUniversePage({
          filter: BOARDS[0].filter,
          page: 1,
          pageSize: PAGE_SIZE,
          signal: token.controller.signal
        });
        if (!current(token)) return null;
        const firstReported = Number(firstPageResponse?.total);
        if (Number.isSafeInteger(firstReported) && firstReported > MAX_UNIVERSE_TOTAL) {
          const limitErr = new Error(`全市场证券名单超过安全上限 ${MAX_UNIVERSE_TOTAL.toLocaleString("zh-CN")}，已停止扫描`);
          limitErr.code = "TREND_UNIVERSE_LIMIT_EXCEEDED";
          status.universeExpected = null;
          bumpStatusVersion();
          throw limitErr;
        }
      } catch (probeError) {
        if (!current(token)) return null;
        if (
          probeError?.code === "TREND_UNIVERSE_LIMIT_EXCEEDED"
          || (probeError?.code === "MARKET_DATA_SOURCE_UNAVAILABLE" && !cachedUniverse)
        ) {
          throw probeError;
        }
        firstPageError = probeError;
      }

      boardResults = await Promise.all(
        BOARDS.map((definition, boardIndex) =>
          loadBoardPages(
            definition,
            boardIndex,
            boardIndex === 0 ? firstPageResponse : null,
            boardIndex === 0 ? firstPageError : null
          )
        )
      );
      if (!current(token)) return null;
    }

    for (let boardIndex = 0; boardIndex < BOARDS.length; boardIndex += 1) {
      const res = boardResults[boardIndex];
      if (!res) return null;
      const definition = BOARDS[boardIndex];
      const board = status.boards[boardIndex];
      if (!res.complete) {
        const saved = cachedUniverse?.boards?.[definition.label];
        if (Array.isArray(saved) && saved.length > 0) {
          res.rows = saved.map(row => ({ ...row }));
          res.expected = saved.length;
          res.loaded = saved.length;
          res.complete = true;
          res.fromCache = cachedUniverse.savedDate || "cache";
          res.error = null;
          board.expected = saved.length;
          board.loaded = saved.length;
          board.complete = true;
          board.fromCache = res.fromCache;
          delete board.error;
        } else {
          board.loaded = res.loaded;
          board.complete = false;
          board.error = res.error;
          status.failed += 1;
          status.strategyStats.forEach(item => { item.failed += 1; });
          fail(token, "universe", `${board.label}：${board.error}`);
        }
      }
      for (const row of res.rows) {
        const code = String(row?.code ?? row?.f12 ?? "").trim();
        if (!code || loadedCodes.has(code)) continue;
        loadedCodes.add(code);
        const name = String(row?.name ?? row?.f14 ?? "").trim();
        if (!name) {
          applyOutcomes(token, { code }, sharedOutcomes(token, {
            kind: "unavailable", reason: "证券名称缺失，无法排除 ST/退市风险"
          }), "universe");
        } else if (knownSuspended(row) && validAStock(code) &&
                   !riskName(name) && row?.isST !== true && row?.st !== true) {
          applyOutcomes(token, { code }, sharedOutcomes(token, {
            kind: "unavailable", reason: "证券已标记停牌，未纳入趋势评估"
          }), "universe");
        } else {
          const security = normalizeSecurity(row);
          if (security) {
            unique.set(security.code, security);
            if (row?.closeSnapshot && typeof row.closeSnapshot === "object") {
              closeSnapshots.set(security.code, row.closeSnapshot);
            }
            status.diagnostics.funnel.universeEligible = unique.size;
          } else {
            applyOutcomes(token, { code }, sharedOutcomes(token, { kind: "excluded" }), "universe");
          }
        }
      }
    }

    if (boardResults.every(item => item && item.complete && !item.fromCache && item.rows.length > 0)) {
      void writeUniverseCache(boardResults);
    }

    status.universeExpected = status.boards.every((board) => board.expected !== null)
      ? status.boards.reduce((sum, board) => sum + board.expected, 0)
      : null;
    status.universeLoaded = loadedCodes.size;
    bumpStatusVersion();
    return [...unique.values()];
  }

  async function loadBenchmark(token) {
    calendar = baseCalendar;
    let expected = calendar.expectedCloseDate(now());
    let input = null;
    if (!expected.date && typeof calendar.withObservedSessions === "function") {
      input = await withHistorySlot(token, () => deps.fetchBenchmark({ signal: token.controller.signal }));
      if (!current(token)) return null;
      const source = Array.isArray(input) ? input : input?.rows;
      const observed = calendar.withObservedSessions((Array.isArray(source) ? source : []).map((row) => String(row?.date ?? "")));
      const inferred = observed.expectedCloseDate(now());
      if (inferred.date) { calendar = observed; expected = inferred; }
    }
    status.freshness = { state: "unknown", expectedDate: expected.date, actualDate: null, reason: expected.reason, inferredCalendar: expected.inferred === true };
    bumpStatusVersion();
    if (!expected.date) throw new Error(expected.reason);
    const cutoff = expected.date;
    if (!input) input = await withHistorySlot(token, () => deps.fetchBenchmark({ signal: token.controller.signal }));
    if (!current(token)) return null;
    const rows = validBars(input, cutoff, true);
    if (rows.length < MIN_BENCHMARK_BARS) throw new Error(`中证全指有效日线不足 ${MIN_BENCHMARK_BARS} 根：${rows.length}`);
    const asOf = rows.at(-1).date;
    status.freshness = { state: asOf === expected.date ? "current" : "stale", expectedDate: expected.date, actualDate: asOf, reason: asOf === expected.date ? expected.reason : `行情未更新：应为${expected.date}，实际${asOf}`, inferredCalendar: expected.inferred === true };
    bumpStatusVersion();
    if (asOf !== expected.date) throw new Error(status.freshness.reason);
    const expectedDates = calendar.sessionsThrough(asOf, MIN_BENCHMARK_BARS);
    if (!expectedDates || rows.slice(-MIN_BENCHMARK_BARS).some((row,index)=>row.date!==expectedDates[index])) throw new Error("指数日期与独立交易日历不齐，不能用两个共同缺页的行情源互相证明完整");
    status.asOf = asOf;
    token.asOf = asOf;
    token.requiredDates = calendar.sessionsThrough(asOf, MIN_STOCK_BARS);
    const closes = rows.slice(-60).map((row) => row.close);
    const ma60 = closes.reduce((sum, close) => sum + close, 0) / 60;
    status.marketGate = rows.at(-1).close >= ma60 ? "open" : "blocked";
    bumpStatusVersion();
    return rows;
  }

  async function assess(token, security, benchmarkRows) {
    if (!current(token)) return;
    if (security.listingDate) {
      const sessions = calendar.tradingSessionsBetween(security.listingDate, token.asOf);
      if (security.listingDate > token.asOf) {
        applyOutcomes(token, security, sharedOutcomes(token, { kind: "unavailable", reason: "证券上市日期晚于行情截止日，来源身份冲突" }), "history");
        return;
      }
      if (calendar.isSession(security.listingDate) === true && sessions !== null && sessions < MIN_STOCK_BARS) {
        applyOutcomes(token, security, sharedOutcomes(token, { kind: "excluded", reason: `已知上市不足${MIN_STOCK_BARS}个交易日（${sessions}日），不在当前策略适用范围` }), "history");
        return;
      }
    }
    const key = JSON.stringify([PIPELINE_VERSION, token.asOf, token.strategySetHash,
      token.benchmarkFingerprint, security]);
    const stored = cache.get(key)?.value;
    const age = stored ? new Date(now()).getTime() - stored.createdAt : -1;
    if (!token.forceRefresh && stored && age >= 0 && age < CACHE_TTL_MS) {
      if (!current(token)) return;
      status.performance.cacheHits += 1;
      applyOutcomes(token, security, stored.outcomes, "history", stored.diagnostic);
      return;
    }
    if (stored) cache.delete(key);
    let outcomes;
    let failureKind = "unavailable";
    let diagnostic = { rawValidated: false, recentLimitPassed: false, stage: "raw" };
    try {
      let raw;
      try { raw = await fetchStockHistory(token, security, "none", token.asOf ? { asOf: token.asOf } : null); }
      catch (error) { failureKind = error?.code === "TREND_DATA_UNAVAILABLE" ? "unavailable" : "failed"; throw error; }
      if (!current(token)) return;
      if (raw?.adjustment !== "none") throw new Error("不复权日线实际复权状态未确认");
      const rawRows = validBars(raw, status.asOf);
      if (!engine().trendMath.prepareRows(rawRows, token.asOf, true)) {
        throw new Error("不复权日线或涨停参考字段无效，无法核验");
      }
      if (rawRows.length < MIN_STOCK_BARS || rawRows.at(-1)?.date !== status.asOf) {
        throw new Error(`不复权日线不足或日期不齐：${rawRows.length}/${MIN_STOCK_BARS}，最新 ${rawRows.at(-1)?.date || "无"}`);
      }
      const requiredDates = token.requiredDates || calendar.sessionsThrough(token.asOf, MIN_STOCK_BARS);
      if (!requiredDates || rawRows.slice(-MIN_STOCK_BARS).some((row,index)=>row.date!==requiredDates[index])) {
        throw new Error("最近250根日线与独立交易日历不齐，存在缺页、停牌或无效交易日期");
      }
      const seriesGate = engine().gateTrendSeries({ raw: rawRows, benchmarkRows, asOf: token.asOf });
      if (seriesGate.error) {
        applyOutcomes(token, security, sharedOutcomes(token, seriesGate.error), "history", diagnostic);
        return;
      }
      diagnostic.rawValidated = true;
      diagnostic.stage = "recent-limit";
      const input = { security, rawRows, benchmarkRows, asOf: token.asOf };
      let prefetched = null;
      try { if (prefilter) prefetched = await prefilter(input, token.optionsArray[0], token.optionsArray); }
      catch (error) { failureKind = "failed"; throw error; }
      if (!current(token)) return;
      if (prefetched !== null) {
        if (!prefetched || !["excluded", "unavailable"].includes(prefetched.kind)) {
          failureKind = "failed";
          throw new Error("原始日线预筛返回无效结果");
        }
        outcomes = sharedOutcomes(token, prefetched);
        diagnostic.recentLimitPassed = !limitRequired(token.optionsArray) || (prefetched.kind === "excluded" && /成交额|MA20/.test(prefetched.reason || ""));
        if (prefetched.kind === "excluded") status.performance.prefilterExcluded += 1;
      } else {
        diagnostic.recentLimitPassed = Boolean(prefilter) || !limitRequired(token.optionsArray);
        diagnostic.stage = "adjusted";
        let front;
        try { front = await fetchStockHistory(token, security, "front", { rawRows }); }
        catch (error) { failureKind = error?.code === "TREND_DATA_UNAVAILABLE" ? "unavailable" : "failed"; throw error; }
        if (!current(token)) return;
        if (front?.adjustment !== "front") throw new Error("前复权日线实际复权状态未确认");
        const adjustedRows = validBars(front, status.asOf);
        if (adjustedRows.length < MIN_STOCK_BARS || adjustedRows.at(-1)?.date !== status.asOf) {
          throw new Error(`前复权日线不足或日期不齐：${adjustedRows.length}/${MIN_STOCK_BARS}，最新 ${adjustedRows.at(-1)?.date || "无"}`);
        }
        if (rawRows.slice(-MIN_STOCK_BARS).some((row, index) => row.date !== adjustedRows.at(-MIN_STOCK_BARS + index)?.date)) {
          throw new Error("不复权与前复权最近250根日线日期不齐");
        }
        diagnostic.stage = "trend";
        try { outcomes = await evaluateBatch(token, { ...input, rawRows: rawRows.slice(-MIN_STOCK_BARS), adjustedRows: adjustedRows.slice(-MIN_STOCK_BARS) }); }
        catch (error) { failureKind = "failed"; throw error; }
      }
      if (!current(token)) return;
      failureKind = "failed";
      validateOutcomes(token, security, outcomes);
      diagnostic = summarizeStock(outcomes, diagnostic);
      if (outcomes.every(outcome => ["candidate", "excluded"].includes(outcome.kind))) {
        const createdAt = new Date(now()).getTime();
        const cached = clone({ outcomes, diagnostic });
        outcomes = cached.outcomes;
        diagnostic = cached.diagnostic;
        cache.set(key, {
          value: { ...cached, createdAt },
          expiresAt: createdAt + CACHE_TTL_MS
        });
      }
    } catch (error) {
      if (!current(token)) return;
      if (error?.code === "MARKET_DATA_SOURCE_UNAVAILABLE") {
        token.outage = error;
        token.controller.abort(error);
        throw error;
      }
      if (token.outage) return;
      outcomes = sharedOutcomes(token, { kind: failureKind, reason: errorMessage(error) });
    }
    applyOutcomes(token, security, outcomes, "history", diagnostic);
  }

  function summarizeStock(outcomes, initial) {
    const candidates = outcomes.filter(row => row.kind === "candidate").map(row => row.candidate);
    const triggered = candidates.filter(technicalTriggered);
    const diagnostic = { ...initial,
      recentLimitPassed: initial.recentLimitPassed || candidates.length > 0 || outcomes.some(row => row.kind === "excluded" && /未满足收盘价|涨停后收盘跌破/.test(row.reason || "")),
      trendPassed: candidates.length > 0,
      technicalTriggered: triggered.length > 0,
      riskPassed: triggered.some(row => row.stage === "signal" && row.plan != null)
    };
    // Counts are a monotone, unique-stock funnel. A stock can satisfy any of
    // the selected strategies, and a cached vector replays these same facts.
    let previous = true;
    for (const key of FUNNEL_STAGES) { diagnostic[key] = previous && Boolean(diagnostic[key]); previous = diagnostic[key]; }
    let reasons = [];
    if (diagnostic.trendPassed && !diagnostic.technicalTriggered) {
      reasons = [{ stage: "technical", reason: "所选策略均未触发技术条件" }];
    } else if (diagnostic.technicalTriggered && !diagnostic.riskPassed) {
      reasons = triggered.flatMap(row => (row.evidence || []).filter(item => item.passed === false &&
        !TECHNICAL_LABELS[row.strategy?.id]?.includes(item.label) && !/^[AB]/.test(item.label))
        .map(item => ({ stage: "risk", reason: item.label })));
      if (!reasons.length) reasons = [{ stage: "risk", reason: "技术触发后仍未通过全部质量及风险区间条件" }];
    } else if (!diagnostic.trendPassed) {
      reasons = outcomes.filter(row => row.kind !== "candidate" && row.reason).map(row => ({ stage: diagnostic.stage, reason: row.reason }));
    }
    diagnostic.reasons = [...new Map(reasons.map(row => [`${row.stage}:${row.reason}`, row])).values()];
    return diagnostic;
  }

  function sharedOutcomes(token, outcome) {
    return token.strategies.map(() => outcome);
  }

  async function evaluateBatch(token, input) {
    if (deps.evaluateBatch) return deps.evaluateBatch(input, token.optionsArray);
    if (!deps.evaluateStock) return strategies().evaluateTrendStrategyBatch(input, token.optionsArray);
    // Legacy evaluator injection remains useful for adapter tests. Only this
    // compatibility path supplies a missing snapshot; production must prove it.
    const outcomes = [];
    for (let index = 0; index < token.optionsArray.length; index += 1) {
      if (!current(token)) return null;
      try {
        const outcome = await deps.evaluateStock(input, token.optionsArray[index]);
        outcomes.push(outcome?.kind === "candidate" && outcome.candidate && !outcome.candidate.strategy
          ? { ...outcome, candidate: { ...outcome.candidate, strategy: token.strategies[index] } } : outcome);
      } catch (error) {
        if (error?.code === "MARKET_DATA_SOURCE_UNAVAILABLE") throw error;
        outcomes.push({ kind: "failed", reason: errorMessage(error) });
      }
    }
    return outcomes;
  }

  function validateOutcomes(token, security, outcomes) {
    if (!Array.isArray(outcomes) || outcomes.length !== token.strategies.length) {
      throw new Error("批量规则引擎返回结果数量与策略配置不一致");
    }
    for (const [index, outcome] of outcomes.entries()) {
      if (!outcome || !["candidate", "excluded", "unavailable", "failed"].includes(outcome.kind)) {
        throw new Error("规则引擎返回无效结果");
      }
      if (outcome.kind !== "candidate") continue;
      const candidate = outcome.candidate;
      const expected = token.strategies[index];
      const actual = candidate?.strategy;
      if (!candidate || candidate.security?.code !== security.code ||
          candidate.security?.secid !== security.secid || !actual || actual.id !== expected.id ||
          actual.version !== expected.version || actual.configHash !== expected.configHash ||
          JSON.stringify(actual.config) !== JSON.stringify(expected.config)) {
        throw new Error("规则引擎候选证券或策略版本快照不匹配");
      }
    }
  }

  function applyOutcomes(token, security, outcomes, stage = "history", facts = null) {
    if (!current(token)) return;
    const diagnostic = facts?.reasons ? facts : summarizeStock(outcomes, facts || { stage });
    for (const key of FUNNEL_STAGES) status.diagnostics.funnel[key] += Number(Boolean(diagnostic[key]));
    for (const reason of diagnostic.reasons) {
      const stage = String(reason.stage || "unknown").slice(0, 40);
      const message = String(reason.reason || "未知原因").slice(0, 300);
      const key = `${stage}\u0000${message}`;
      const existing = diagnosticReasonIndex.get(key);
      if (existing) existing.count += 1;
      else if (diagnosticReasonIndex.size < MAX_DIAGNOSTIC_REASON_DETAILS) {
        const entry = { stage, reason: message, count: 1 };
        diagnosticReasonIndex.set(key, entry);
        status.diagnostics.reasons.push(entry);
      } else {
        if (!diagnosticReasonOverflow) {
          diagnosticReasonOverflow = { stage: "summary", reason: "其他未展示原因（已汇总）", count: 0 };
          status.diagnostics.reasons.push(diagnosticReasonOverflow);
        }
        diagnosticReasonOverflow.count += 1;
      }
    }
    status.processed += 1;
    if (outcomes.some(outcome => outcome.kind === "failed")) status.failed += 1;
    else if (outcomes.some(outcome => outcome.kind === "unavailable")) status.unavailable += 1;
    else if (outcomes.every(outcome => outcome.kind === "excluded")) status.excluded += 1;
    const errors = new Set();
    outcomes.forEach((outcome, index) => {
      const stats = status.strategyStats[index];
      stats.processed += 1;
      if (outcome.kind === "candidate") {
        stats.candidateCount += 1;
        status.candidates.push(outcome.candidate);
        candidateRevision += 1;
      } else {
        stats[outcome.kind] += 1;
        if (outcome.kind !== "excluded") errors.add(String(outcome.reason || "数据不可用"));
      }
    });
    for (const message of errors) fail(token, stage, message, security.code);
    publish(token);
  }

  function rankAll(token, candidates) {
    if (token.strategies.length === 1) return rank(candidates, token.optionsArray[0]);
    const ranked = token.strategies.flatMap((strategy, index) =>
      rank(candidates.filter(candidate => candidate.strategy.id === strategy.id), token.optionsArray[index]));
    return ranked.sort((left, right) => {
      const stage = Number(right.stage === "signal") - Number(left.stage === "signal");
      const leftRS = Number.isFinite(left.metrics?.relativeStrength20) ? left.metrics.relativeStrength20 : -Infinity;
      const rightRS = Number.isFinite(right.metrics?.relativeStrength20) ? right.metrics.relativeStrength20 : -Infinity;
      return stage || (leftRS === rightRS ? 0 : rightRS - leftRS) ||
        left.security.code.localeCompare(right.security.code) || left.strategy.id.localeCompare(right.strategy.id);
    });
  }

  async function scan(token) {
    try {
      const universe = await loadUniverse(token);
      if (!current(token)) return;
      if (status.universeLoaded === 0) throw new Error("全市场证券名单为空，无法确认覆盖范围");
      const benchmarkRows = await loadBenchmark(token);
      if (!current(token)) return;
      const fingerprint = createHash("sha256")
        .update(JSON.stringify(benchmarkRows.slice(-80).map((row) => [row.date, row.close])))
        .digest("hex");
      const basis = `${status.asOf}:${fingerprint}`;
      token.benchmarkFingerprint = fingerprint;
      if (cacheBasis !== basis) { cache.clear(); cacheBasis = basis; }
      if (typeof deps.prepareHistories === "function") {
        // 本地日线库：用名单自带的收盘行情（或扶摇批量快照）给已有日线补当天一根，减少逐只下载。
        try {
          await deps.prepareHistories(universe.map(security => token.closeSnapshots?.has(security.code)
            ? { ...security, closeSnapshot: token.closeSnapshots.get(security.code) } : security));
        } catch { /* 预取失败只会退回逐只下载 */ }
        token.closeSnapshots = null;
        if (!current(token)) return;
      }
      status.phase = "scanning";
      status.note = "逐只验证原始日线必要条件；仍可能入选者再核对前复权日线。公开涨停价规则推算待核验，策略收益未经验证。";
      publish(token);
      let cursor = 0;
      const workers = Array.from({ length: Math.min(MAX_HISTORY_CONCURRENCY, universe.length) }, async () => {
        while (current(token) && !token.outage && cursor < universe.length) {
          const security = universe[cursor++];
          await assess(token, security, benchmarkRows);
          // Cached/excluded scans can otherwise retain the microtask queue for
          // thousands of stocks and starve IPC, cancellation and painting.
          if (cursor % 12 === 0) await new Promise(resolve => setImmediate(resolve));
        }
      });
      await Promise.all(workers);
      if (!current(token)) return;
      status.candidates = rankAll(token, status.candidates);
      candidateRevision += 1;
      status.coverageComplete = status.boards.every((board) => board.complete) &&
        status.processed === status.universeLoaded && status.unavailable === 0 && status.failed === 0;
      status.strategyStats.forEach(item => {
        item.coverageComplete = status.boards.every(board => board.complete) &&
          item.processed === status.universeLoaded && item.unavailable === 0 && item.failed === 0;
      });
      status.phase = "completed";
      status.note = status.coverageComplete
        ? "全市场名单和日线已处理；候选为规则推算、待核验，策略收益未经验证。"
        : "部分覆盖：存在名单缺页或日线不可用；无候选不代表全市场无机会。公开行情规则推算，待核验。";
      publish(token, true);
    } catch (error) {
      if (!current(token)) return;
      status.phase = "failed";
      status.coverageComplete = false;
      status.marketGate = "unknown";
      status.failed += 1;
      status.strategyStats.forEach(item => { item.failed += 1; item.coverageComplete = false; });
      fail(token, status.asOf ? "scan" : status.universeLoaded ? "benchmark" : "universe", errorMessage(error));
      status.note = `扫描失败：${errorMessage(error)}。无法据此判断全市场。`;
      token.controller.abort(error);
      publish(token, true);
    } finally {
      if (active === token) active = null;
    }
  }

  return {
    start(options = {}) {
      const normalized = normalizeOptions(options);
      if (active && !active.cancelled) {
        if (active.strategySetHash !== normalized.strategySetHash) {
          throw new Error("另一个策略配置正在扫描，请先取消当前任务再启动新配置");
        }
        return snapshot();
      }
      const startedAt = stamp();
      const selected = clone(normalized.strategies);
      selected.forEach(strategy => { Object.freeze(strategy.config); Object.freeze(strategy); });
      Object.freeze(selected);
      const token = { id: ++generation, cancelled: false, controller: new AbortController(),
        startedClock: clock.now(), strategies: selected, strategySetHash: normalized.strategySetHash,
        forceRefresh: normalized.forceRefresh,
        optionsArray: Object.freeze(selected.map(strategy => Object.freeze({ strategyId: strategy.id, config: strategy.config }))) };
      active = token;
      diagnosticReasonIndex = new Map();
      diagnosticReasonOverflow = null;
      omittedErrorCount = 0;
      errorSummary = null;
      candidateRevision += 1;
      status = {
        jobId: `${startedAt}:${token.id}`, phase: "loading-universe", startedAt, updatedAt: startedAt,
        asOf: "", universeLoaded: 0, universeExpected: null, processed: 0, excluded: 0,
        unavailable: 0, failed: 0, coverageComplete: false, marketGate: "unknown",
        boards: BOARDS.map(({ id, label }) => ({ id, label, expected: null, loaded: 0, complete: false })),
        candidates: [], errors: [], note: "正在获取全市场名单；公开行情规则推算，待核验。",
        validation: "unvalidated", ...strategyStatus(selected, token.strategySetHash), performance: emptyPerformance(), diagnostics: { ...emptyDiagnostics(), limitRequired: limitRequired(token.optionsArray) }, freshness: { state: "unknown", expectedDate: null, actualDate: null, reason: "等待核对行情日期" }
      };
      bumpStatusVersion();
      queueMicrotask(() => { void scan(token); });
      return snapshot();
    },
    getStatus(cursor) { return snapshot(cursor); },
    getStatusVersion() { return statusVersion; },
    cancel() {
      if (active && !active.cancelled) {
        refreshSources(active);
        active.cancelled = true;
        active.controller.abort(new DOMException("趋势扫描已取消", "AbortError"));
        status.phase = "cancelled";
        status.coverageComplete = false;
        status.strategyStats.forEach(item => { item.coverageComplete = false; });
        status.updatedAt = stamp();
        status.performance.elapsedMs = elapsed(active);
        status.note = "扫描已取消；结果仅为部分覆盖，不能据此认定无候选。";
        bumpStatusVersion();
      }
      return snapshot();
    }
  };
}

module.exports = { createTrendScreenerService };
