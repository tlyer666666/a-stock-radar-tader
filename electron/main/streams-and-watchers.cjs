"use strict";

/**
 * 主进程后台行情流与监控工厂（从 electron/main.cjs 拆分，全部按需惰性初始化）：
 * - rssFeeds: 自订 RSS / Atom 资讯源（AI 问股 rss_news 工具与资讯订阅）
 * - screenFactors: 多因子选股引擎
 * - alertRules: 指标预警引擎
 * - decisionSignals: AI 建议池与事后日线验证
 * - indexStream: 驾驶舱指数实时 SSE / 轮询推送
 * - limitSealStream: 涨停封单实时推送
 * - noteWatcher / intervalReminders: 随心记价格盯盘与分钟循环提醒
 */

let _marketTimeRulesMod;
const marketTimeRulesMod = () => (_marketTimeRulesMod ||= require("../market-time-rules.cjs"));
let _priceLimitRulesMod;
const priceLimitRulesMod = () => (_priceLimitRulesMod ||= require("../price-limit-rules.cjs"));
let _rssFeedsMod;
const rssFeedsMod = () => (_rssFeedsMod ||= require("../rss-feeds.cjs"));
let _httpClientMod;
const httpClientMod = () => (_httpClientMod ||= require("../http-client.cjs"));
let _factorScreenMod;
const factorScreenMod = () => (_factorScreenMod ||= require("../factor-screen.cjs"));
let _tencentBatchQuoteMod;
const tencentBatchQuoteMod = () => (_tencentBatchQuoteMod ||= require("../tencent-batch-quote.cjs"));
let _alertRulesMod;
const alertRulesMod = () => (_alertRulesMod ||= require("../alert-rules.cjs"));
let _decisionSignalsMod;
const decisionSignalsMod = () => (_decisionSignalsMod ||= require("../decision-signals.cjs"));
let _indexStreamMod;
const indexStreamMod = () => (_indexStreamMod ||= require("../index-stream.cjs"));
let _limitSealStreamMod;
const limitSealStreamMod = () => (_limitSealStreamMod ||= require("../limit-seal-stream.cjs"));
let _noteWatchMod;
const noteWatchMod = () => (_noteWatchMod ||= require("../note-watch.cjs"));

function buildChartSecurity(code, name = "", preferredAssetType = "", isConvertibleBondFn = null) {
  const normalized = String(code || "");
  const checkBond = typeof isConvertibleBondFn === "function"
    ? isConvertibleBondFn
    : priceLimitRulesMod().isConvertibleBondCode;
  const bond = Boolean(checkBond(normalized));
  const etf = !bond && (preferredAssetType === "etf" || /^(?:5\d{5}|15\d{4}|16\d{4}|18[04]\d{3})$/.test(normalized));
  const assetType = bond ? "convertibleBond" : etf ? "etf" : "stock";
  const sh = bond ? /^(?:110|111|113|118)/.test(normalized) : etf ? /^5\d{5}$/.test(normalized) : /^(?:6\d{5}|900\d{3})$/.test(normalized);
  return { code: normalized, name: name || normalized, secid: `${sh ? 1 : 0}.${normalized}`, assetType };
}

/** 行情是否在走：交易日 9:15–11:35、12:55–15:05（含集合竞价和收盘前后各留几分钟）。实时推送只在这段时间保持高频。 */
function marketStreamLive(nowMs = Date.now()) {
  const { beijingParts, tradingDateStatus } = marketTimeRulesMod();
  const { date, minutes } = beijingParts(nowMs);
  if (!((minutes >= 555 && minutes <= 695) || (minutes >= 775 && minutes <= 905))) return false;
  return tradingDateStatus(date) !== false;
}

function createMainStreamsAndWatchers({
  readJson,
  writeJson,
  getChart,
  isConvertibleBondCode = null,
  loadStoredWatchlist,
  loadStoredHoldings,
  getIndexBoard,
  showSystemNotification,
  pollIndexQuotes,
  readLimitSeals,
  getQuoteSnapshot,
  settingsForService,
  redactRuntimeText,
  getMainWindow = () => null,
  debugLog = () => {}
} = {}) {
  const isOpenTradingDate = date => marketTimeRulesMod().tradingDateStatus(date) !== false;
  const chartSecurityFor = (code, name = "", preferredAssetType = "") =>
    buildChartSecurity(code, name, preferredAssetType, isConvertibleBondCode);

  const sendToMainWindow = (channel, payload) => {
    const win = getMainWindow();
    if (!win || win.isDestroyed?.()) return;
    const contents = win.webContents;
    if (contents && !contents.isDestroyed?.()) contents.send(channel, payload);
  };

  let rssFeedsInstance = null;
  function rssFeeds() {
    if (!rssFeedsInstance) {
      const { createRssFeeds, isFeedStore } = rssFeedsMod();
      const { fetchArrayBufferWithPolicy } = httpClientMod();
      rssFeedsInstance = createRssFeeds({
        store: {
          read: () => readJson("rss-feeds", null, isFeedStore),
          write: value => writeJson("rss-feeds", value, isFeedStore)
        },
        fetchBytes: (url, options, policy) => fetchArrayBufferWithPolicy(url, options, policy)
      });
    }
    return rssFeedsInstance;
  }

  let factorScreenInstance = null;
  function screenFactors(input = {}) {
    if (!factorScreenInstance) {
      const { createFactorScreen } = factorScreenMod();
      const { readTencentBatchQuotes } = tencentBatchQuoteMod();
      const { fetchJsonWithPolicy } = httpClientMod();
      factorScreenInstance = createFactorScreen({
        fetchJson: (url, options, timeoutMs) =>
          fetchJsonWithPolicy(url, options, { timeoutMs, maxResponseBytes: 4 * 1024 * 1024 }),
        readQuotes: (securities, options) => readTencentBatchQuotes(securities, options),
        isTradingDate: isOpenTradingDate,
        // 只用已收盘的日线：盘中（15:05 前）丢掉当天那根。
        loadBars: async (item, options = {}) => {
          const { date: today, minutes } = marketTimeRulesMod().beijingParts();
          const closed = minutes >= 15 * 60 + 5;
          const rows = (await getChart(chartSecurityFor(item.code, item.name, "stock"), "101", { limit: 80 }, { signal: options.signal }))?.rows || [];
          return rows.filter(row => {
            const date = String(row?.date || "").slice(0, 10);
            return date < today || (date === today && closed);
          });
        },
        log: message => debugLog(message)
      });
    }
    return factorScreenInstance.screen(input);
  }

  let alertRulesInstance = null;
  function alertRules() {
    if (!alertRulesInstance) {
      const { createAlertRules, isAlertStore } = alertRulesMod();
      alertRulesInstance = createAlertRules({
        store: {
          read: () => readJson("alert-rules", null, isAlertStore),
          write: value => writeJson("alert-rules", value, isAlertStore)
        },
        loadBars: async (target, options = {}) => {
          const limit = Math.min(400, Math.max(80, Math.trunc(Number(options?.limit)) || 400));
          // 年线（250 日）规则需要 251 根
          const chart = await getChart(chartSecurityFor(target.code, target.name, target.assetType), "101", { limit }, { signal: options.signal });
          return chart?.rows || [];
        },
        loadTargets: async () => ({
          watchlist: loadStoredWatchlist()
            .filter(item => item.favorite || !item.autoAdded)
            .map(item => ({ code: item.code, name: item.name, ...(item.assetType ? { assetType: item.assetType } : {}) })),
          holdings: loadStoredHoldings()
            .map(item => ({ code: item.code, name: item.name, ...(item.assetType ? { assetType: item.assetType } : {}) }))
        }),
        loadBoard: ({ signal } = {}) => getIndexBoard({ withTrends: false, signal }),
        notify: showSystemNotification
      });
    }
    return alertRulesInstance;
  }

  let decisionSignalsInstance = null;
  function decisionSignals() {
    if (!decisionSignalsInstance) {
      const { createDecisionSignals, isSignalStore } = decisionSignalsMod();
      decisionSignalsInstance = createDecisionSignals({
        store: {
          read: () => readJson("decision-signals", null, isSignalStore),
          write: value => writeJson("decision-signals", value, isSignalStore)
        },
        loadBars: async (security, options = {}) => {
          // 不复权：建议里的参考价、止损、目标都是当时的实际价格，和前复权 K 线比会在除权后出错；保留 open / preClose / changePct 供低吸成交价与除权断点识别。
          const limit = Math.min(400, Math.max(80, Math.trunc(Number(options?.limit)) || 80));
          const chart = await getChart(chartSecurityFor(security.code, security.code, security.assetType), "101", { limit, adjustment: 0 }, { signal: options.signal });
          return (chart?.rows || []).map(row => ({
            date: String(row.date || "").slice(0, 10),
            open: row.open != null && row.open !== "" ? Number(row.open) : null,
            close: Number(row.close),
            high: Number(row.high),
            low: Number(row.low),
            ...(row.preClose != null && row.preClose !== "" ? { preClose: Number(row.preClose) } : {}),
            ...(row.changePct != null && row.changePct !== "" ? { changePct: Number(row.changePct) } : {}),
            ...(typeof row.noPriceLimit === "boolean" ? { noPriceLimit: row.noPriceLimit } : {})
          }));
        }
      });
    }
    return decisionSignalsInstance;
  }

  let indexStreamInstance = null;
  function indexStream() {
    if (!indexStreamInstance) {
      const { createIndexStream, createFetchSse } = indexStreamMod();
      indexStreamInstance = createIndexStream({
        openSse: createFetchSse(),
        pollQuotes: ({ signal }) => pollIndexQuotes({ signal }),
        inSession: () => marketStreamLive(),
        emit: payload => sendToMainWindow("market:index-tick", payload),
        log: message => debugLog(message)
      });
    }
    return indexStreamInstance;
  }

  function pauseIndexStream() {
    indexStreamInstance?.subscribe({ active: false });
  }

  let limitSealInstance = null;
  function limitSealStream() {
    if (!limitSealInstance) {
      const { createLimitSealStream } = limitSealStreamMod();
      limitSealInstance = createLimitSealStream({
        readSeals: (input, options) => readLimitSeals(input, options),
        inSession: () => marketStreamLive(),
        isTradingDate: isOpenTradingDate,
        emit: payload => sendToMainWindow("market:seal-tick", payload),
        log: message => debugLog(message)
      });
    }
    return limitSealInstance;
  }

  let intervalRemindersInstance = null;
  function getIntervalReminders() {
    if (!intervalRemindersInstance) {
      const { createIntervalReminderScheduler } = noteWatchMod();
      intervalRemindersInstance = createIntervalReminderScheduler({
        notify: showSystemNotification,
        isTradingDate: isOpenTradingDate
      });
    }
    return intervalRemindersInstance;
  }

  const intervalReminders = {
    sync: input => getIntervalReminders().sync(input),
    tick: () => { if (intervalRemindersInstance) intervalRemindersInstance.tick(); },
    stop: () => { if (intervalRemindersInstance) intervalRemindersInstance.stop(); }
  };

  let noteWatcherInstance = null;
  function noteWatcher() {
    if (!noteWatcherInstance) {
      const { createNoteWatcher, inTradingSession } = noteWatchMod();
      const { readTencentBatchQuotes } = tencentBatchQuoteMod();
      noteWatcherInstance = createNoteWatcher({
        getQuote: security => getQuoteSnapshot(security, settingsForService()).catch(error => {
          throw Object.assign(new Error(redactRuntimeText(error?.message || error)), { code: error?.code });
        }),
        getQuotes: async list => {
          const settings = settingsForService();
          if (settings.fuyaoApiKey) {
            const out = new Map();
            await Promise.all(list.map(async entry => {
              try {
                const snap = await getQuoteSnapshot(entry, settings);
                if (snap?.quote) out.set(entry.key, snap.quote);
              } catch { /* fallback to per-item getQuote for error tracking */ }
            }));
            return out;
          }
          if (list.length >= 5) {
            const batch = await readTencentBatchQuotes(list);
            return batch?.quotes instanceof Map ? batch.quotes : null;
          }
          return null;
        },
        notify: message => showSystemNotification(message),
        inSession: ms => inTradingSession(ms, isOpenTradingDate),
        isTradingDate: isOpenTradingDate
      });
    }
    return noteWatcherInstance;
  }

  function shutdown() {
    indexStreamInstance?.shutdown();
    limitSealInstance?.shutdown();
    noteWatcherInstance?.stop();
    intervalRemindersInstance?.stop();
  }

  return {
    rssFeeds,
    screenFactors,
    alertRules,
    decisionSignals,
    indexStream,
    pauseIndexStream,
    limitSealStream,
    noteWatcher,
    intervalReminders,
    shutdown
  };
}

module.exports = {
  createMainStreamsAndWatchers,
  buildChartSecurity,
  marketStreamLive
};
