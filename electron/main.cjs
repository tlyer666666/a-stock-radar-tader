const {
  app,
  BrowserWindow,
  ipcMain,
  shell,
  nativeTheme,
  Menu,
  Tray,
  WebContentsView,
  safeStorage,
  dialog,
  session,
  powerMonitor,
  Notification,
  screen,
  crashReporter
} = require("electron");
const path = require("path");
const fs = require("fs");
const crypto = require("node:crypto");
const { createRuntimeLogger, DEFAULT_RUNTIME_LOG_DEDUPE_MS } = require("./runtime-diagnostics.cjs");
const { pathToFileURL } = require("node:url");
const { createCustomStrategyStore } = require("./custom-strategy-store.cjs");
const { createLocalKvStore } = require("./local-kv-sqlite.cjs");
const { createLocalSecretStorage, createLocalFirstSecretStorage, hasSystemCiphertext } = require("./local-secret-storage.cjs");
const { migrateLegacyUserData } = require("./user-data-migration.cjs");
const {
  capItemsPreservingFavorites,
  readJsonWithBackup,
  renameWithRetryAsync,
  renameWithRetrySync,
  tightenUserDataPermissions,
  writeJsonAtomic,
  writeJsonAtomicAsync,
  flushAsyncWrites
} = require("./persistence.cjs");

if (process.env.A_STOCK_E2E_USER_DATA) {
  const isolatedUserData = path.resolve(process.env.A_STOCK_E2E_USER_DATA);
  fs.mkdirSync(isolatedUserData, { recursive: true });
  app.setPath("userData", isolatedUserData);
  app.setPath("sessionData", path.join(isolatedUserData, "session"));
}
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (hasSingleInstanceLock) {
  if (!process.env.A_STOCK_E2E_USER_DATA) {
    try {
      migrateLegacyUserData({ userDataDir: app.getPath("userData") });
    } catch (error) {
      process.stderr.write(`[userData-migration] ${error instanceof Error ? error.message : String(error)}\n`);
    }
  }
  try {
    tightenUserDataPermissions(app.getPath("userData"));
  } catch {
    // Permission tightening is best-effort and must never block startup.
  }
}

function keychainMarkerPath(userDataDir) {
  return path.join(userDataDir, ".keychain-migrated-v1");
}

function clearKeychainMigratedMarker(userDataDir) {
  try { fs.unlinkSync(keychainMarkerPath(userDataDir)); } catch { /* absent or unwritable */ }
}

function writeKeychainMigratedMarker(userDataDir) {
  try {
    const dirStat = fs.lstatSync(userDataDir);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return false;
    const marker = keychainMarkerPath(userDataDir);
    try {
      if (fs.lstatSync(marker).isSymbolicLink()) return false;
    } catch { /* ENOENT expected on first write */ }
    const noFollow = fs.constants?.O_NOFOLLOW || 0;
    const fd = fs.openSync(marker, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | noFollow, 0o600);
    try { fs.writeSync(fd, "1\n", 0, "utf8"); } finally { fs.closeSync(fd); }
    return true;
  } catch {
    return false;
  }
}

function hasPendingKeychainCiphertext(userDataDir) {
  // 主文件和 .last-good 备份都检查：主文件损坏时会从备份恢复，备份里的钥匙串密文也要能迁回。
  return [
    "settings",
    "settings.last-good",
    "ai-profiles",
    "ai-profiles.last-good",
    "backup-config",
    "backup-config.last-good"
  ].some(name => {
    try {
      const raw = fs.readFileSync(path.join(userDataDir, `${name}.json`), "utf8");
      if (!raw.includes('"safe:') || !/"safe:(?!QVMx)/.test(raw)) return false;
      return hasSystemCiphertext(JSON.parse(raw));
    }
    catch { return false; }
  });
}

// 1.6.49：不再使用 macOS 钥匙串（每次更新重新签名后都会弹登录密码）。
// 只有本机设置里还留着 1.6.48 写入的钥匙串密文时，这一次启动才访问钥匙串把它们迁回本机加密；
// 迁完之后写入 .keychain-migrated-v1 轻量标记文件，后续启动仅做 1 次 stat 系统调用而不再读取解析 6 个 JSON 文件。
const keychainMigrationPending = (() => {
  if (!hasSingleInstanceLock) return false;
  try {
    const userDataDir = app.getPath("userData");
    const marker = keychainMarkerPath(userDataDir);
    try {
      const stat = fs.lstatSync(marker);
      if (stat.isFile() && !stat.isSymbolicLink()) return false;
    } catch { /* marker absent on first boot or after backup restore */ }
    if (hasPendingKeychainCiphertext(userDataDir)) return true;
    writeKeychainMigratedMarker(userDataDir);
    return false;
  } catch { return false; }
})();
if (process.platform === "darwin" && !keychainMigrationPending) app.commandLine?.appendSwitch?.("use-mock-keychain");
const {
  createTrustedIpcHandler,
  withIpcResult,
  decryptStoredSecret,
  encryptSecretForStorage,
  isAllowedRendererNavigation,
  isSameOriginUrl,
  migrateLegacyStoredSecrets,
  normalizeExternalHttpsUrl,
  redactRuntimeText,
  resolveStoredSecret,
  resolveTestSecret
} = require("./security-policy.cjs");
const {
  searchSecurities,
  analyzeSecurity,
  strategyHitsForStock,
  getQuoteSnapshot,
  getMarketSourceHealth,
  getConvertibleBonds,
  getEtfMarket,
  getGlobalMarkets,
  getGlobalNews,
  getIndexBoard,
  getMarketAnomalies,
  getStockTape,
  getStockPeers,
  getDayBigTrades,
  getHotSectorBoards,
  getHotStocks,
  getMarketBreadth,
  getMarketFundFlow,
  getFundamentals,
  pollIndexQuotes,
  getBatchQuotes,
  readLimitSeals,
  getReviewIndexChart,
  getFuyaoReviewData,
  configureConvertibleRosterStore,
  configureStockIndustryStore,
  configureDailyBarStore,
  dailyBarStore,
  dailyBarAsOf,
  configureFuyao,
  trendThsLane,
  getDataFederation,
  getChart,
  isConvertibleBondCode,
  resolveStockIndustries,
  stockAnnouncements,
  discoverLimitUps,
  discoverRecentLimitUps,
  getPreviousLimitUpFailedBoardSnapshot,
  scanStrategySignals,
  strategyLeaderboard,
  getStrategyLeaderboardProgress,
  checkTrendExecution,
  evaluateTrendResearch,
  getLimitUpSectorBoard,
  getSectorStrengthBoard,
  getSectorLimitUpCount,
  getSectorCatalog,
  getSectorQuotes,
  getSectorClassifications,
  getSectorDetail,
  cancelSectorRequest,
  searchSectors,
  getConceptChain,
  analyzeSector,
  getNewsFeed,
  resetNewsCache,
  testProvider,
  getStrategyDefinitions,
  getStrategyPatternIds,
  runPortfolioBacktest,
  runBacktest,
  cancelServiceJob,
  cancelServiceOwner,
  resetMarketSourceHealth,
  shutdownServiceResources
} = require("./services.cjs");
const { createShutdownGate } = require("./shutdown-gate.cjs");
const { shutdownThsTokenManager } = require("./ths-token-manager.cjs");
const {
  getProfessionalReview,
  resetProfessionalReviewCache
} = require("./review-service.cjs");
const { createTrendScreenerService } = require("./trend-screener-service.cjs");
const { createTrendMarketData } = require("./trend-screener-adapter.cjs");
const { createReviewWindowManager } = require('./review-window.cjs');
const { createThsWebViewManager } = require("./ths-web-view.cjs");
const { createAiService, marketFromEcology, isAiStore, evaluateRowsOutcome } = require("./ai-service.cjs");
const { buildStockProfile, trendText, summarizeAnnouncements } = require("./stock-profile.cjs");
const { frameworkCatalog, normalizeCustom, normalizeFrameworkState, situationOf, evaluateFramework, resolveFramework } = require("./ai-frameworks.cjs");
const { createReviewSkills } = require("./review-skills.cjs");
const { createAiProfileStore, isAiProfileStore, sameOrigin } = require("./ai-profile-store.cjs");
const { createAiClient } = require("./ai-client.cjs");
const { createStockAgentService, isAgentStore } = require("./stock-agent.cjs");
const { createBackupService } = require("./data-backup.cjs");
const { createStockAgentTools } = require("./stock-agent-tools.cjs");
const { createF10Research } = require("./f10-research.cjs");
const { fetchJsonWithPolicy } = require("./http-client.cjs");
const { prepareSingleBacktestRequest } = require("./portfolio-backtest.cjs");
const { validateIpcPayload } = require("./ipc/contract.cjs");
const { registerAllIpc } = require("./ipc/register-all.cjs");
const { buildNewsImpactPromptInput } = require("./news-service.cjs");
const trendScreener = createTrendScreenerService(createTrendMarketData({ ths: trendThsLane, dailyStore: dailyBarStore, asOf: dailyBarAsOf }));
let restoreInProgress = false;
let restoreCommitting = false;
const reviewWindows = createReviewWindowManager({
  BrowserWindow,
  screen,
  root: path.join(__dirname, ".."),
  packaged: app.isPackaged,
  devUrl: process.env.VITE_DEV_SERVER_URL || "http://127.0.0.1:5173",
  hidden: process.env.A_STOCK_E2E_HIDDEN === "1",
  boundsPath: path.join(app.getPath("userData"), "review-window-bounds.json"),
  canOpen: () => !restoredProfilePendingRestart && !restoreInProgress,
  openExternal: url => shell.openExternal(url),
  onError: error => debugLog(`review external ${error.message}`)
});

let mainWindow;
let tray;
let themeMode = "system";
let isQuitting = false;
let restoredProfilePendingRestart = false;
let rendererRecoveryTimer;
const rendererRecoveryAttempts = [];
const serviceJobOwners = new WeakSet();
let trendScanOwner;
const RENDERER_RECOVERY_WINDOW_MS = 60 * 1000;
const RENDERER_RECOVERY_MAX_ATTEMPTS = 3;
const RENDERER_RECOVERY_DELAY_MS = 750;
const SECRET_SETTING_KEYS = Object.freeze(["refreshToken", "tushareToken", "fuyaoApiKey", "aiApiKey"]);

function updateWindowChrome() {
  const dark = nativeTheme.shouldUseDarkColors;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setBackgroundColor(dark ? "#070b14" : "#f4f6fb");
  }
}

function applyWindowTheme(mode = "system") {
  themeMode = ["light", "dark", "system"].includes(mode) ? mode : "system";
  nativeTheme.themeSource = themeMode;
  updateWindowChrome();
  // 返回实际生效的模式，调用方无需再读模块级状态即可转发给其它窗口。
  return themeMode;
}

const DEBUG_LOG_MAX_BYTES = 1024 * 1024;
function debugLog(message) {
  if (!process.env.ASTOCK_DEBUG) return;
  try {
    const safeMessage = redactRuntimeText(message).replace(/[\r\n]+/g, " ");
    const logDir = app.getPath("userData");
    if (!logDir) return;
    fs.mkdirSync(logDir, { recursive: true, mode: 0o700 });
    const logPath = path.join(logDir, "astock-monitor-startup.log");
    let currentSize = 0;
    try {
      const stat = fs.lstatSync(logPath);
      if (stat.isSymbolicLink() || !stat.isFile()) return;
      currentSize = stat.size;
    } catch (error) {
      if (error?.code !== "ENOENT") return;
    }
    const line = `${new Date().toISOString()} ${safeMessage}\n`;
    const exceedCap = currentSize + Buffer.byteLength(line, "utf8") > DEBUG_LOG_MAX_BYTES;
    const noFollow = fs.constants?.O_NOFOLLOW || 0;
    const flags = exceedCap
      ? (fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | noFollow)
      : (fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | noFollow);
    const fd = fs.openSync(logPath, flags, 0o600);
    try {
      fs.writeSync(fd, line, 0, "utf8");
    } finally {
      fs.closeSync(fd);
    }
    if (process.platform !== "win32") {
      try { fs.chmodSync(logPath, 0o600); } catch { /* ignore */ }
    }
  } catch {
    // Debug logging must never affect application startup.
  }
}

const runtimeErrorLog = createRuntimeLogger({
  isEnabled: () => app.isPackaged || process.env.ASTOCK_DEBUG === "1",
  getDirectory: () => app.getPath("userData"),
  debugLog,
  async: true,
  dedupeWindowMs: DEFAULT_RUNTIME_LOG_DEDUPE_MS
});

if (app.isPackaged && typeof crashReporter?.start === "function") {
  try {
    crashReporter.start({ uploadToServer: false });
  } catch (error) {
    runtimeErrorLog("crash-reporter-start", error);
  }
}

app.on?.("child-process-gone", (_event, details) => {
  runtimeErrorLog("child-process-gone", new Error(details?.reason || "gone"), details?.type || "");
});

app.on?.("web-contents-created", (_event, contents) => {
  contents?.on?.("will-attach-webview", e => e.preventDefault());
});

process.on("uncaughtExceptionMonitor", (error, origin) =>
  runtimeErrorLog("uncaughtException", error, `origin=${origin}`)
);
process.on("unhandledRejection", (error) => runtimeErrorLog("unhandledRejection", error));

function jsonPath(name) {
  return path.join(app.getPath("userData"), `${name}.json`);
}

function backupJsonPath(name) {
  return path.join(app.getPath("userData"), `${name}.last-good.json`);
}

function readJson(name, fallback, validator) {
  const result = readJsonWithBackup(jsonPath(name), backupJsonPath(name), fallback, validator);
  if (result.recovered) {
    debugLog(`recovered ${name} from last-good backup`);
    // ERR-03：从备份恢复说明主文件已损坏，必须让用户/日志知道，
    // 否则下次保存会把「恢复出来的旧值」当成正常数据静默写回。
    runtimeErrorLog("persistence-primary-corrupted", new Error(`${name} 主文件损坏，已从 last-good 备份恢复`), name);
  }
  if (result.corrupted) {
    // 双损坏：主备都读不出来。原始文件已被 quarantine 留档。
    runtimeErrorLog(
      "persistence-both-corrupted",
      new Error(
        `${name} 的主文件与备份均无法解析，已回退默认值。` +
        `原始文件已留档：${(result.quarantined || []).join(", ") || "(留档失败)"}`
      ),
      name
    );
    // 记录到内存，供 UI 查询「本次启动是否存在数据损坏」
    corruptedOnLoad.add(name);
  }
  return result.value;
}

/** ERR-03：本次启动中发生数据损坏的记录名，供渲染层提示用户。 */
const corruptedOnLoad = new Set();
function getCorruptedOnLoad() {
  return [...corruptedOnLoad];
}

function writeJson(name, value, validator, synchronizeBackup = false, options = {}) {
  if (restoredProfilePendingRestart) {
    throw Object.assign(new Error("备份恢复完成，应用正在重启"), { code: "BACKUP_RESTARTING" });
  }
  if (typeof restoreCommitting !== "undefined" && restoreCommitting && options?.allowDuringRestoreCommit !== true) {
    throw Object.assign(new Error("正在恢复备份，请稍后再试"), { code: "BACKUP_BUSY" });
  }
  if (options?.allowDuringRestoreCommit === true) {
    clearKeychainMigratedMarker(app.getPath("userData"));
  }
  invalidateStoredListCache(name);
  const written = writeJsonAtomic(jsonPath(name), backupJsonPath(name), value, validator,
    error => runtimeErrorLog("persistence-backup-degraded", error, name), { synchronizeBackup });
  invalidateStoredListCache(name);
  return written;
}

// —— 热存储异步写 ——
// AI 选股缓存（ai-selection）在多模型并发打分时会短时间内多次全量重写大文件，同步写会把 stringify、
// 全文件读比较和多轮 fsync 全堆在主线程上（单次百毫秒到秒级），期间行情推送和界面全部冻结。
// 该存储改用 writeJsonAtomicAsync：写调用校验后立即返回，落盘在 per-file 队列里排队执行。
// 一致性靠内存镜像（同一文件名随后的读先看镜像）以及退出前/备份前/恢复前的 flushHotWrites 排空；
// AI 问股（stock-agent）已受 MAX_STORE_BYTES 限制且依赖同步抛错实现事务回滚、persistenceError 与 unsavedMessages 钉住，继续使用同步 writeJson(..., true)。
const asyncWriteMirrors = new Map(); // 文件名 → 最新已受理的值
const asyncWriteGenerations = new Map(); // 文件名 → 最新写代数
const asyncWriteTimers = new Map(); // 文件名 → { timer, flush }
const HOT_STORE_COALESCE_MS = 250;
function dispatchHotWrite(name, value, validator, synchronizeBackup, pretty, gen) {
  writeJsonAtomicAsync(jsonPath(name), backupJsonPath(name), value, validator,
    error => runtimeErrorLog("persistence-backup-degraded", error, name), { synchronizeBackup, pretty })
    .catch(error => {
      if (asyncWriteGenerations.get(name) === gen) asyncWriteMirrors.delete(name);
      runtimeErrorLog("persistence-write-failed", error, name);
    });
}
function flushPendingHotTimers(name) {
  if (name) {
    const pending = asyncWriteTimers.get(name);
    if (pending) {
      asyncWriteTimers.delete(name);
      if (typeof clearTimeout === "function") clearTimeout(pending.timer);
      pending.flush();
    }
    return;
  }
  for (const [key, pending] of [...asyncWriteTimers.entries()]) {
    asyncWriteTimers.delete(key);
    if (typeof clearTimeout === "function") clearTimeout(pending.timer);
    pending.flush();
  }
}
function writeJsonHot(name, value, validator, synchronizeBackup = false, options = {}) {
  if (restoredProfilePendingRestart) {
    throw Object.assign(new Error("备份恢复完成，应用正在重启"), { code: "BACKUP_RESTARTING" });
  }
  if (typeof restoreCommitting !== "undefined" && restoreCommitting) {
    throw Object.assign(new Error("正在恢复备份，请稍后再试"), { code: "BACKUP_BUSY" });
  }
  if (typeof validator === "function" && !validator(value)) {
    throw Object.assign(new Error(`${name} 数据不符合结构约定，拒绝写入`), { code: "JSON_SCHEMA" });
  }
  const gen = (asyncWriteGenerations.get(name) || 0) + 1;
  asyncWriteGenerations.set(name, gen);
  asyncWriteMirrors.set(name, value);
  const pretty = typeof options?.pretty === "boolean" ? options.pretty : name !== "ai-selection";
  const defaultCoalesce = name === "ai-selection" ? HOT_STORE_COALESCE_MS : 0;
  const coalesceMs = typeof options?.coalesceMs === "number" && options.coalesceMs >= 0
    ? Math.trunc(options.coalesceMs)
    : defaultCoalesce;
  const existing = asyncWriteTimers.get(name);
  if (existing) {
    asyncWriteTimers.delete(name);
    if (typeof clearTimeout === "function") clearTimeout(existing.timer);
  }
  if (coalesceMs > 0 && typeof setTimeout === "function") {
    const flush = () => dispatchHotWrite(name, value, validator, synchronizeBackup, pretty, gen);
    const timer = setTimeout(() => {
      if (asyncWriteTimers.get(name)?.timer === timer) {
        asyncWriteTimers.delete(name);
        flush();
      }
    }, coalesceMs);
    timer?.unref?.();
    asyncWriteTimers.set(name, { timer, flush });
  } else {
    dispatchHotWrite(name, value, validator, synchronizeBackup, pretty, gen);
  }
  return value;
}
function readJsonHot(name, fallback, validator) {
  if (asyncWriteMirrors.has(name)) return asyncWriteMirrors.get(name);
  return readJson(name, fallback, validator);
}
async function flushHotWrites(name) {
  while (true) {
    flushPendingHotTimers(name);
    await flushAsyncWrites(name ? jsonPath(name) : undefined);
    if (name ? !asyncWriteTimers.has(name) : asyncWriteTimers.size === 0) return;
  }
}
function clearHotMirrors(name) {
  if (name) {
    const existing = asyncWriteTimers.get(name);
    if (existing) {
      asyncWriteTimers.delete(name);
      if (typeof clearTimeout === "function") clearTimeout(existing.timer);
    }
    asyncWriteMirrors.delete(name);
    return;
  }
  for (const [, existing] of asyncWriteTimers) {
    if (typeof clearTimeout === "function") clearTimeout(existing.timer);
  }
  asyncWriteTimers.clear();
  asyncWriteMirrors.clear();
}

function isSettingsRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertProtectedFields(record, keys) {
  for (const key of keys) {
    if (record[key] && (typeof record[key] !== "string" || !record[key].startsWith("safe:"))) {
      throw Object.assign(new Error("旧密钥暂不能迁移。请解锁系统安全存储或明确清除旧密钥后再保存。"), {code:"SAFE_STORAGE_UNAVAILABLE"});
    }
  }
}

function writeSettings(value, synchronizeBackup = false) {
  assertProtectedFields(value, SECRET_SETTING_KEYS);
  return writeJson("settings", value, isSettingsRecord, synchronizeBackup);
}

function isCustomStrategyStore(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) && Array.isArray(value.strategies);
}

function isConvertibleRoster(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) && Array.isArray(value.bonds);
}

// 可转债在市名单：同花顺逐码核对的结果缓存在本机，避免每次启动都重新核对。
configureConvertibleRosterStore({
  read: () => readJsonHot("convertible-roster", null, isConvertibleRoster),
  write: value => writeJsonHot("convertible-roster", value, isConvertibleRoster)
});

// 本地日线库：全市场选股与趋势扫描的不复权日线存在本机，每天只补最新一根。
configureDailyBarStore({ directory: () => path.join(app.getPath("userData"), "daily-bars") });

// 个股 → 同花顺行业索引：保存在本机，每天最多重建一次（炸板观察等补行业用）。
configureStockIndustryStore({
  read: () => readJsonHot("stock-industry-index", null, isStockIndustryIndex),
  write: value => writeJsonHot("stock-industry-index", value, isStockIndustryIndex)
});

function isStockIndustryIndex(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) && value.industries !== null && typeof value.industries === "object";
}

// 用户自定义选股策略：独立文件保存；首次读取时迁移设置页的自主策略组合。
const customStrategyStore = createCustomStrategyStore({
  read: () => readJson("custom-strategies", null, isCustomStrategyStore),
  write: value => writeJson("custom-strategies", value, isCustomStrategyStore),
  loadLegacySelection: () => loadStoredSettings().selectedStrategies,
  patternIds: () => getStrategyPatternIds()
});

function customStrategiesForScan() {
  try { return customStrategyStore.list(); }
  catch (error) { runtimeErrorLog("custom-strategies-unavailable", error, "custom-strategies"); return []; }
}

/** Identity fields shared by the persisted holdings and watchlist documents. Both describe
 * the same security, so both must apply the same trim and truncation limits. */
function normalizeSecurityIdentity(row, code) {
  return {
    code,
    name: String(row?.name || code).trim().slice(0, 80) || code,
    secid: String(row?.secid || "").trim().slice(0, 40),
    thscode: String(row?.thscode || "").trim().slice(0, 40),
    marketName: String(row?.marketName || "").trim().slice(0, 40)
  };
}

function collectNormalizedHoldings(value) {
  const rows = Array.isArray(value) ? value : [];
  const holdings = new Map();
  const now = new Date().toISOString();
  for (const row of rows) {
    const code = String(row?.code || "").trim();
    if (!/^\d{6}$/.test(code)) continue;
    const shares = Math.floor(Number(row?.shares));
    const costPrice = Number(row?.costPrice);
    if (!Number.isFinite(shares) || shares <= 0) continue;
    if (!Number.isFinite(costPrice) || costPrice <= 0) continue;
    const createdAt = Number.isFinite(Date.parse(row?.createdAt)) ? row.createdAt : now;
    const updatedAt = Number.isFinite(Date.parse(row?.updatedAt)) ? row.updatedAt : createdAt;
    const rawSellable = Number(row?.sellableShares);
    const hasSellable = Number.isFinite(rawSellable) && rawSellable >= 0;
    const rawSellableAsOf = typeof row?.sellableAsOf === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.sellableAsOf)
      ? row.sellableAsOf
      : undefined;
    const maxShares = Math.min(shares, 1_000_000_000);
    const holding = {
      ...normalizeSecurityIdentity(row, code),
      assetType: row?.assetType === "etf"
        ? "etf"
        : row?.assetType === "convertibleBond" || row?.assetType === "bond"
          ? "convertibleBond"
          : "stock",
      shares: maxShares,
      ...(hasSellable ? { sellableShares: Math.min(Math.floor(rawSellable), maxShares) } : {}),
      ...(hasSellable && rawSellableAsOf ? { sellableAsOf: rawSellableAsOf } : {}),
      costPrice: Math.min(costPrice, 10_000_000),
      createdAt,
      updatedAt,
      note: String(row?.note || "").trim().slice(0, 160)
    };
    holdings.set(code, holding);
  }
  return [...holdings.values()];
}

function normalizeHoldings(value) {
  return collectNormalizedHoldings(value).slice(0, 80);
}

function normalizeHoldingsForSave(value) {
  const normalized = collectNormalizedHoldings(value);
  if (normalized.length > 80) {
    throw Object.assign(new Error(`最多保存 80 只持仓（当前 ${normalized.length} 只），请先清仓移除部分股票后再添加`), { code: "HOLDINGS_LIMIT_EXCEEDED" });
  }
  return normalized;
}

function normalizeWatchlist(value) {
  const rows = Array.isArray(value) ? value : [];
  const watchlist = new Map();
  const now = new Date().toISOString();
  for (const row of rows) {
    const code = String(row?.code || "").trim();
    if (!/^\d{6}$/.test(code)) continue;
    const createdAt = Number.isFinite(Date.parse(row?.createdAt)) ? row.createdAt : now;
    const favoriteAddedAt = Number.isFinite(Date.parse(row?.favoriteAddedAt))
      ? row.favoriteAddedAt
      : undefined;
    const limitDate = /^\d{4}-\d{2}-\d{2}$/.test(String(row?.limitDate || ""))
      ? String(row.limitDate)
      : undefined;
    const security = {
      ...normalizeSecurityIdentity(row, code),
      assetType: row?.assetType === "etf" || row?.assetType === "convertibleBond"
        ? row.assetType
        : "stock",
      createdAt,
      note: String(row?.note || "").trim().slice(0, 160),
      limitDate,
      tradingDaysSince: row?.tradingDaysSince !== null && row?.tradingDaysSince !== undefined && row?.tradingDaysSince !== "" && Number.isFinite(Number(row.tradingDaysSince))
        ? Math.max(0, Math.min(100, Math.round(Number(row.tradingDaysSince))))
        : undefined,
      observationNode: String(row?.observationNode || "").trim().slice(0, 24) || undefined,
      consecutiveBoards: row?.consecutiveBoards !== null && row?.consecutiveBoards !== undefined && row?.consecutiveBoards !== "" && Number.isFinite(Number(row.consecutiveBoards))
        ? Math.max(0, Math.min(100, Math.round(Number(row.consecutiveBoards))))
        : undefined,
      autoAdded: row?.autoAdded === true,
      favorite: row?.favorite === true,
      favoriteAddedAt
    };
    watchlist.set(code, security);
  }
  return capItemsPreservingFavorites(
    [...watchlist.values()],
    500,
    (item) => item.favorite === true || item.autoAdded !== true
  );
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, number));
}

function usableWatchlist(value) {
  return Array.isArray(value) && (value.length === 0 || normalizeWatchlist(value).length > 0);
}
function usableHoldings(value) {
  return Array.isArray(value) && (value.length === 0 || normalizeHoldings(value).length > 0);
}

function fileStampForCache(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  } catch {
    return "missing";
  }
}

function invalidateStoredListCache(name) {
  if (!name || name === "watchlist") loadStoredWatchlist.cached = null;
  if (!name || name === "holdings") loadStoredHoldings.cached = null;
}

function loadStoredWatchlist() {
  const primaryStamp = fileStampForCache(jsonPath("watchlist"));
  const backupStamp = fileStampForCache(backupJsonPath("watchlist"));
  const cached = loadStoredWatchlist.cached;
  if (cached && cached.primaryStamp === primaryStamp && cached.backupStamp === backupStamp) {
    return cached.rows.map(item => ({ ...item }));
  }
  const rows = normalizeWatchlist(readJson("watchlist", [], usableWatchlist));
  loadStoredWatchlist.cached = {
    primaryStamp: fileStampForCache(jsonPath("watchlist")),
    backupStamp: fileStampForCache(backupJsonPath("watchlist")),
    rows
  };
  return rows.map(item => ({ ...item }));
}

function loadStoredHoldings() {
  const primaryStamp = fileStampForCache(jsonPath("holdings"));
  const backupStamp = fileStampForCache(backupJsonPath("holdings"));
  const cached = loadStoredHoldings.cached;
  if (cached && cached.primaryStamp === primaryStamp && cached.backupStamp === backupStamp) {
    return cached.rows.map(item => ({ ...item }));
  }
  const rows = normalizeHoldings(readJson("holdings", [], usableHoldings));
  loadStoredHoldings.cached = {
    primaryStamp: fileStampForCache(jsonPath("holdings")),
    backupStamp: fileStampForCache(backupJsonPath("holdings")),
    rows
  };
  return rows.map(item => ({ ...item }));
}

// 新写入用本机 AS1 加密；系统安全存储只用于把 1.6.48 存进钥匙串的旧密文迁回（见文件开头）。
let localSecretStorage;
function secretStorage() {
  localSecretStorage ||= createLocalFirstSecretStorage(
    createLocalSecretStorage({ keyPath: path.join(app.getPath("userData"), "local-secret.key") }),
    keychainMigrationPending ? safeStorage : null);
  return localSecretStorage;
}

function encryptSecret(value) {
  return encryptSecretForStorage(value, secretStorage());
}

function decryptSecret(value) {
  return decryptStoredSecret(value, secretStorage());
}

function defaultSettings() {
  return {
    provider: "ths",
    riskProfile: "balanced",
    refreshToken: "",
    tushareToken: "",
    fuyaoApiKey: "",
    aiBaseUrl: "",
    aiModel: "",
    aiApiKey: "",
    aiRankInstructions: "",
    aiSummaryInstructions: "",
    multiSourceEnabled: true,
    fallbackEnabled: true,
    quoteRefreshSeconds: 5,
    refreshSeconds: 90,
    newsRefreshSeconds: 6,
    newsVoiceEnabled: true,
    alertScore: 75,
    exactNodesOnly: false,
    strictGate: false,
    maxPositionPercent: 28,
    maxRiskPerTradePercent: 1.0,
    stopLossATRMultiple: 2.0,
    takeProfitATRMultiple: 3.2,
    maxHoldingBars: 30,
    minMarketCap: 0,
    maxDailyRiskPercent: 3.2,
    maxPortfolioRiskPercent: 70,
    maxSectorExposurePercent: 45,
    minProjectedNetEdgePercent: 0.2,
    minExpectancyPoints: 0.2,
    maxConsecutiveLossesForStop: 4,
    lossStreakStepPercent: 18,
    lossStreakFloorPercent: 30,
    minExecutionRatePercent: 90,
    minPaperWinRatePercent: 52,
    minPaperRiskRewardRatio: 1.15,
    minTurnoverPercent: 0.4,
    minQuoteAmount: 1_200_000,
    maxQuoteAgeSeconds: 480,
    maxDailyTrades: 12,
    trailingStopPercent: 3,
    commissionBps: 7,
    slippageBps: 2,
    timeDecayPerBarPercent: 0.11,
    maxOpenPositions: 2,
    enabledPaperSim: true,
    selectedStrategies: ["support", "avwap", "trend", "contraction", "sector", "sectorLadder", "riskVeto"],
    theme: "system"
  };
}

function normalizeSettings(value) {
  const fallback = defaultSettings();
  const input = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const selected = Array.isArray(input.selectedStrategies) && input.selectedStrategies.length
    ? input.selectedStrategies
    : fallback.selectedStrategies;
  const stopLossATRMultiple = clampNumber(
    input.stopLossATRMultiple,
    0.8,
    5,
    fallback.stopLossATRMultiple
  );
  const takeProfitMinimum = Math.max(2, stopLossATRMultiple + 0.4);
  const selectedStrategies = [...new Set(
    selected
      .filter((item) => typeof item === "string")
      .map((item) => item.trim().slice(0, 64))
      .filter(Boolean)
  )];
  return {
    ...fallback,
    // The application topology is fixed: THS is the requested primary and
    // Eastmoney is the first automatic fallback/verification source.
    provider: "ths",
    riskProfile: input.riskProfile === "conservative" || input.riskProfile === "aggressive"
      ? input.riskProfile
      : "balanced",
    refreshToken: typeof input.refreshToken === "string" ? input.refreshToken : fallback.refreshToken,
    tushareToken: typeof input.tushareToken === "string" ? input.tushareToken : fallback.tushareToken,
    fuyaoApiKey: typeof input.fuyaoApiKey === "string" ? input.fuyaoApiKey : (fallback.fuyaoApiKey || ""),
    aiBaseUrl: typeof input.aiBaseUrl === "string" ? input.aiBaseUrl.trim().slice(0, 300) : "",
    aiModel: typeof input.aiModel === "string" ? input.aiModel.trim().slice(0, 100) : "",
    aiApiKey: typeof input.aiApiKey === "string" ? input.aiApiKey : "",
    aiRankInstructions: typeof input.aiRankInstructions === "string" ? input.aiRankInstructions.slice(0, 1000) : "",
    aiSummaryInstructions: typeof input.aiSummaryInstructions === "string" ? input.aiSummaryInstructions.slice(0, 1000) : "",
    quoteRefreshSeconds: clampNumber(input.quoteRefreshSeconds, 3, 20, fallback.quoteRefreshSeconds),
    refreshSeconds: clampNumber(input.refreshSeconds, 30, 300, fallback.refreshSeconds),
    newsRefreshSeconds: clampNumber(input.newsRefreshSeconds, 5, 45, fallback.newsRefreshSeconds),
    newsVoiceEnabled: input.newsVoiceEnabled !== false,
    multiSourceEnabled: input.multiSourceEnabled !== false,
    fallbackEnabled: input.fallbackEnabled !== false,
    alertScore: clampNumber(input.alertScore, 50, 95, fallback.alertScore),
    exactNodesOnly: input.exactNodesOnly === true,
    strictGate: input.strictGate === true,
    maxPositionPercent: clampNumber(input.maxPositionPercent, 5, 90, fallback.maxPositionPercent),
    maxRiskPerTradePercent: clampNumber(input.maxRiskPerTradePercent, 0.2, 5, fallback.maxRiskPerTradePercent),
    stopLossATRMultiple,
    takeProfitATRMultiple: clampNumber(
      Math.max(Number(input.takeProfitATRMultiple) || takeProfitMinimum, takeProfitMinimum),
      takeProfitMinimum,
      10,
      takeProfitMinimum
    ),
    maxHoldingBars: Math.round(clampNumber(input.maxHoldingBars, 3, 120, fallback.maxHoldingBars)),
    minMarketCap: clampNumber(input.minMarketCap, 0, 100_000, fallback.minMarketCap),
    maxDailyRiskPercent: clampNumber(input.maxDailyRiskPercent, 0.3, 12, fallback.maxDailyRiskPercent),
    maxPortfolioRiskPercent: clampNumber(input.maxPortfolioRiskPercent, 10, 100, fallback.maxPortfolioRiskPercent),
    maxSectorExposurePercent: clampNumber(input.maxSectorExposurePercent, 10, 100, fallback.maxSectorExposurePercent),
    minProjectedNetEdgePercent: clampNumber(input.minProjectedNetEdgePercent, -2, 10, fallback.minProjectedNetEdgePercent),
    minExpectancyPoints: clampNumber(input.minExpectancyPoints, -2, 8, fallback.minExpectancyPoints),
    maxConsecutiveLossesForStop: Math.round(clampNumber(input.maxConsecutiveLossesForStop, 2, 12, fallback.maxConsecutiveLossesForStop)),
    lossStreakStepPercent: clampNumber(input.lossStreakStepPercent, 2, 60, fallback.lossStreakStepPercent),
    lossStreakFloorPercent: clampNumber(input.lossStreakFloorPercent, 10, 80, fallback.lossStreakFloorPercent),
    minExecutionRatePercent: clampNumber(input.minExecutionRatePercent, 40, 100, fallback.minExecutionRatePercent),
    minPaperWinRatePercent: clampNumber(input.minPaperWinRatePercent, 40, 90, fallback.minPaperWinRatePercent),
    minPaperRiskRewardRatio: clampNumber(input.minPaperRiskRewardRatio, 1, 3, fallback.minPaperRiskRewardRatio),
    minTurnoverPercent: clampNumber(input.minTurnoverPercent, 0, 20, fallback.minTurnoverPercent),
    minQuoteAmount: clampNumber(input.minQuoteAmount, 0, 1_000_000_000, fallback.minQuoteAmount),
    maxQuoteAgeSeconds: clampNumber(input.maxQuoteAgeSeconds, 30, 1800, fallback.maxQuoteAgeSeconds),
    maxDailyTrades: Math.round(clampNumber(input.maxDailyTrades, 1, 200, fallback.maxDailyTrades)),
    trailingStopPercent: clampNumber(input.trailingStopPercent, 0, 25, fallback.trailingStopPercent),
    commissionBps: clampNumber(input.commissionBps, 0, 60, fallback.commissionBps),
    slippageBps: clampNumber(input.slippageBps, 0, 60, fallback.slippageBps),
    timeDecayPerBarPercent: clampNumber(input.timeDecayPerBarPercent, 0, 1, fallback.timeDecayPerBarPercent),
    maxOpenPositions: Math.round(clampNumber(input.maxOpenPositions, 1, 10, fallback.maxOpenPositions)),
    enabledPaperSim: input.enabledPaperSim !== false,
    selectedStrategies: selectedStrategies.includes("riskVeto")
      ? selectedStrategies
      : [...selectedStrategies, "riskVeto"],
    theme: input.theme === "light" || input.theme === "dark" ? input.theme : "system"
  };
}

function backupHasSystemCiphertext(name) {
  try {
    return hasSystemCiphertext(JSON.parse(fs.readFileSync(backupJsonPath(name), "utf8")));
  } catch {
    return false;
  }
}

function loadStoredSettings() {
  if (loadStoredSettings.cached) return loadStoredSettings.cached;
  const stored = normalizeSettings({ ...defaultSettings(), ...readJson("settings", {}, isSettingsRecord) });
  const migration = migrateLegacyStoredSecrets(stored, SECRET_SETTING_KEYS, secretStorage());
  if (migration.deferredKeys.length) return stored;
  const shouldSyncStaleBackup = !migration.migrated && backupHasSystemCiphertext("settings");
  if (!migration.migrated && !shouldSyncStaleBackup) return (loadStoredSettings.cached = stored);
  try {
    const saved = writeSettings(normalizeSettings(migration.settings), true);
    if (migration.migrated) debugLog(`migrated legacy secrets count=${migration.migratedKeys.length}`);
    return (loadStoredSettings.cached = saved);
  } catch (error) {
    // Fail closed in memory even if the atomic cleanup cannot reach the disk.
    // A later load retries the migration/cleanup.
    runtimeErrorLog("secret-migration-failed", error);
    return (loadStoredSettings.cached = normalizeSettings(migration.settings));
  }
}

function settingsForService(override) {
  const saved = loadStoredSettings();
  const cached = settingsForService.cached;
  const decrypted = cached?.stored === saved ? cached.value : {
    ...saved,
    refreshToken: decryptSecret(saved.refreshToken),
    tushareToken: decryptSecret(saved.tushareToken),
    fuyaoApiKey: decryptSecret(saved.fuyaoApiKey),
    aiApiKey: decryptSecret(saved.aiApiKey)
  };
  settingsForService.cached = { stored: saved, value: decrypted };
  return normalizeSettings({ ...decrypted, ...(override || {}) });
}

function publicSettings() {
  const stored = loadStoredSettings();
  return {
    ...stored,
    refreshToken: stored.refreshToken ? "••••••••••••" : "",
    tushareToken: stored.tushareToken ? "••••••••••••" : "",
    fuyaoApiKey: stored.fuyaoApiKey ? "••••••••••••" : "",
    aiApiKey: stored.aiApiKey ? "••••••••••••" : ""
  };
}



function cancelRendererRecovery() {
  if (!rendererRecoveryTimer) return;
  clearTimeout(rendererRecoveryTimer);
  rendererRecoveryTimer = undefined;
}

function scheduleRendererRecovery(reason, targetWindow = mainWindow) {
  if (isQuitting || !targetWindow || targetWindow.isDestroyed()) return;
  if (rendererRecoveryTimer) return;

  const now = Date.now();
  while (
    rendererRecoveryAttempts.length > 0
    && now - rendererRecoveryAttempts[0] > RENDERER_RECOVERY_WINDOW_MS
  ) {
    rendererRecoveryAttempts.shift();
  }
  if (rendererRecoveryAttempts.length >= RENDERER_RECOVERY_MAX_ATTEMPTS) {
    runtimeErrorLog(
      "renderer-recovery-suppressed",
      new Error("Renderer automatic recovery limit reached"),
      `attempts=${rendererRecoveryAttempts.length} windowMs=${RENDERER_RECOVERY_WINDOW_MS}`
    );
    return;
  }

  rendererRecoveryAttempts.push(now);
  const attempt = rendererRecoveryAttempts.length;
  debugLog(`renderer recovery scheduled attempt=${attempt} reason=${reason}`);
  rendererRecoveryTimer = setTimeout(() => {
    rendererRecoveryTimer = undefined;
    if (
      isQuitting
      || targetWindow !== mainWindow
      || targetWindow.isDestroyed()
      || targetWindow.webContents.isDestroyed()
    ) {
      return;
    }
    try {
      debugLog(`renderer recovery reload attempt=${attempt}`);
      targetWindow.webContents.reloadIgnoringCache();
    } catch (error) {
      runtimeErrorLog("renderer-recovery-failed", error, `attempt=${attempt}`);
    }
  }, RENDERER_RECOVERY_DELAY_MS);
}

const MAX_ACTIVE_NOTIFICATIONS = 32;
let pendingNotificationClick = null;
const activeNotifications = new Set();

function showSystemNotification(input) {
  const value = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const title = String(value.title || "").trim().slice(0, 60);
  const body = String(value.body || "").trim().slice(0, 240);
  const rawCode = String(value.code || "").trim();
  const code = /^\d{6}$/.test(rawCode) ? rawCode : "";
  const name = code ? String(value.name || code).trim().slice(0, 40) : "";
  const secid = code ? String(value.secid || "").trim().slice(0, 32) : "";
  const targetView = typeof value.targetView === "string" ? value.targetView.trim().slice(0, 32) : "";
  if (!title) throw new Error("通知标题为空");
  if (isQuitting || process.env.A_STOCK_E2E_HIDDEN === "1") return { shown: false };
  if (
    process.platform === "darwin"
    && app.dock
    && (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isFocused())
  ) {
    app.dock.bounce("informational");
  }
  if (!Notification.isSupported()) return { shown: false };
  const notification = new Notification({ title, body, silent: false });
  const releaseNotification = () => { activeNotifications.delete(notification); };
  if (activeNotifications.size >= MAX_ACTIVE_NOTIFICATIONS) {
    const oldest = activeNotifications.values().next().value;
    activeNotifications.delete(oldest);
  }
  activeNotifications.add(notification);
  notification.on("click", () => showOrCreateMainWindow());
  if (code || targetView) {
    const payload = {
      ...(code ? { code, name, ...(secid ? { secid } : {}) } : {}),
      ...(targetView ? { targetView } : {})
    };
    notification.on("click", () => {
      const targetWindow = mainWindow;
      if (!targetWindow || targetWindow.isDestroyed()) return;
      const contents = targetWindow.webContents;
      if (!contents || contents.isDestroyed()) return;
      if (contents.isLoadingMainFrame?.() || contents.isLoading?.()) {
        // 加载期间点多条通知只投递最后一条、只挂一个监听（否则监听器累积，加载完成后连发多次导航）。
        const alreadyWaiting = pendingNotificationClick !== null;
        pendingNotificationClick = payload;
        if (!alreadyWaiting) {
          const clearPending = () => { pendingNotificationClick = null; };
          const deliverPending = () => {
            contents.removeListener("destroyed", clearPending);
            const latest = pendingNotificationClick;
            pendingNotificationClick = null;
            if (latest && !contents.isDestroyed()) contents.send("app:notification-clicked", latest);
          };
          contents.once("did-finish-load", deliverPending);
          contents.once("destroyed", clearPending);
        }
      } else {
        contents.send("app:notification-clicked", payload);
      }
    });
  }
  notification.once("click", releaseNotification);
  notification.once("close", releaseNotification);
  notification.once("failed", releaseNotification);
  notification.show();
  return { shown: true };
}

const { createIntervalReminderScheduler } = require("./note-watch.cjs");
const intervalReminders = createIntervalReminderScheduler({
  notify: showSystemNotification,
  isTradingDate: date => require("./market-time-rules.cjs").tradingDateStatus(date) !== false
});

let noteWatcherInstance = null;
function noteWatcher() {
  if (!noteWatcherInstance) {
    const { createNoteWatcher, inTradingSession } = require("./note-watch.cjs");
    const { tradingDateStatus } = require("./market-time-rules.cjs");
    const { readTencentBatchQuotes } = require("./tencent-batch-quote.cjs");
    const isOpenDate = date => tradingDateStatus(date) !== false;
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
      inSession: ms => inTradingSession(ms, isOpenDate),
      isTradingDate: isOpenDate
    });
  }
  return noteWatcherInstance;
}

function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
  return true;
}

function applicationIconPath(forTray = false) {
  const assetRoot = path.join(__dirname, "..", "assets");
  const names = forTray && process.platform === "win32"
    ? ["a-stock-radar-bull-v1.ico", "a-stock-radar-bull-v1.png"]
    : ["a-stock-radar-bull-v1.png", "a-stock-radar-bull-v1.ico"];
  return names
    .map((name) => path.join(assetRoot, name))
    .find((candidate) => fs.existsSync(candidate)) || path.join(assetRoot, names[0]);
}

function showOrCreateMainWindow() {
  if (isQuitting) return false;
  try {
    if (focusMainWindow()) return true;
    if (!app.isReady()) return false;
    createWindow();
    return focusMainWindow();
  } catch (error) {
    runtimeErrorLog("window-restore-failed", error);
    requestExplicitQuit();
    return false;
  }
}

function requestExplicitQuit() {
  if (isQuitting) return;
  isQuitting = true;
  cancelRendererRecovery();
  app.quit();
}

function createTray() {
  if (process.env.A_STOCK_E2E_HIDDEN === "1") return undefined;
  if (tray && !tray.isDestroyed()) return tray;
  let createdTray;
  try {
    createdTray = new Tray(applicationIconPath(true));
    createdTray.setToolTip("A股雷达");
    createdTray.setContextMenu(Menu.buildFromTemplate([
      {
        label: "显示 A股雷达",
        click: () => showOrCreateMainWindow()
      },
      { type: "separator" },
      {
        label: "退出",
        click: requestExplicitQuit
      }
    ]));
    createdTray.on("click", () => showOrCreateMainWindow());
    createdTray.on("double-click", () => showOrCreateMainWindow());
    tray = createdTray;
    return tray;
  } catch (error) {
    try { if (createdTray && !createdTray.isDestroyed()) createdTray.destroy(); }
    catch { /* Preserve the setup failure; never leave the window unreachable. */ }
    tray = undefined;
    runtimeErrorLog("tray-create-failed", error);
    return undefined;
  }
}

function destroyTray() {
  const currentTray = tray;
  tray = undefined;
  if (!currentTray || currentTray.isDestroyed()) return;
  try {
    currentTray.destroy();
  } catch (error) {
    runtimeErrorLog("tray-destroy-failed", error);
  }
}

function trustedMainWebContents() {
  if (!mainWindow || mainWindow.isDestroyed()) return undefined;
  const contents = mainWindow.webContents;
  if (!contents || contents.isDestroyed()) return undefined;
  return contents;
}

function trustedAnyRendererTarget() {
  const dev = process.env.VITE_DEV_SERVER_URL || "http://127.0.0.1:5173";
  const mainEntry = app.isPackaged
    ? pathToFileURL(path.join(__dirname, "..", "dist", "index.html")).href
    : new URL(dev).href;
  const reviewEntry = app.isPackaged
    ? pathToFileURL(path.join(__dirname, "..", "dist", "review/review.html")).href
    : new URL("review.html", dev.replace(/\/?$/, "/")).href;
  return [
    { webContents: trustedMainWebContents(), entryUrl: mainEntry },
    { webContents: reviewWindows.getWebContents(), entryUrl: reviewEntry }
  ];
}

function handleTrustedIpc(channel, rawHandler, getTrustedWebContents = trustedMainWebContents) {
  const review = getTrustedWebContents === reviewWindows.getWebContents;
  const file = review ? "review/review.html" : "index.html";
  const dev = process.env.VITE_DEV_SERVER_URL || "http://127.0.0.1:5173";
  const entry = app.isPackaged ? pathToFileURL(path.join(__dirname, "..", "dist", file)).href
    : review ? new URL("review.html", dev.replace(/\/?$/, "/")).href : new URL(dev).href;
  const handler = (event, ...args) => {
    validateIpcPayload(channel, args);
    return rawHandler(event, ...args);
  };
  const checked = createTrustedIpcHandler(handler, getTrustedWebContents, channel, entry);
  ipcMain.handle(channel, withIpcResult(checked, (code, reason) => runtimeErrorLog("ipc-error", reason instanceof Error ? reason : new Error(code), channel)));
}

function serviceRequestId(value, required = false) {
  if (value === undefined && !required) return undefined;
  if (typeof value !== "string" || !value.trim() || value.length > 256) {
    throw Object.assign(new TypeError("任务 requestId 必须是 1–256 字符的非空字符串"), { code: "INVALID_IPC_PAYLOAD" });
  }
  return value.trim();
}

const activeRequestControllers = new Map();

function createCancelError() {
  return Object.assign(new Error("任务已取消"), { code: "JOB_CANCELLED", name: "AbortError" });
}

function trackAbortableRequest(runtime) {
  const controller = new AbortController();
  const owner = runtime?.owner;
  const requestId = runtime?.requestId;
  const entry = { requestId, controller };
  if (owner !== undefined) {
    let set = activeRequestControllers.get(owner);
    if (!set) {
      set = new Set();
      activeRequestControllers.set(owner, set);
    }
    set.add(entry);
  }
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (owner !== undefined) {
      const set = activeRequestControllers.get(owner);
      if (set) {
        set.delete(entry);
        if (!set.size) activeRequestControllers.delete(owner);
      }
    }
  };
  return { signal: controller.signal, abort: reason => controller.abort(reason ?? createCancelError()), cleanup };
}

function cancelAbortableOwner(owner, reason = createCancelError()) {
  const set = activeRequestControllers.get(owner);
  if (!set) return 0;
  activeRequestControllers.delete(owner);
  let count = 0;
  for (const entry of set) {
    if (!entry.controller.signal.aborted) {
      entry.controller.abort(reason);
      count += 1;
    }
  }
  return count;
}

function cancelAbortableRequest(request, reason = createCancelError()) {
  const owner = request?.owner;
  const requestId = request?.requestId;
  if (owner === undefined || !requestId) return false;
  const set = activeRequestControllers.get(owner);
  if (!set) return false;
  let cancelled = false;
  for (const entry of [...set]) {
    if (entry.requestId === requestId) {
      set.delete(entry);
      if (!entry.controller.signal.aborted) {
        entry.controller.abort(reason);
        cancelled = true;
      }
    }
  }
  if (!set.size) activeRequestControllers.delete(owner);
  return cancelled;
}

function serviceRequestRuntime(event, input = {}) {
  const requestId = serviceRequestId(input?.requestId);
  const timeoutMs = input?.timeoutMs;
  if (timeoutMs !== undefined && (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
    throw Object.assign(new TypeError("任务 timeoutMs 必须是正数"), { code: "INVALID_IPC_PAYLOAD" });
  }
  const sender = event?.sender;
  if (!sender || !Number.isInteger(sender.id) || sender.id < 0 || sender.isDestroyed?.() || typeof sender.once !== "function") {
    throw Object.assign(new TypeError("任务窗口已关闭或无效"), { code: "INVALID_IPC_PAYLOAD" });
  }
  if (!serviceJobOwners.has(sender)) {
    serviceJobOwners.add(sender);
    const cancelOwner = () => {
      cancelServiceOwner(sender.id);
      if (typeof cancelAbortableOwner === "function") cancelAbortableOwner(sender.id);
      // Ownership survives destruction; resolving the current trusted window
      // here excludes a destroyed sender and can also select its replacement.
      if (trendScanOwner?.sender === sender) {
        const ownership = trendScanOwner;
        trendScanOwner = undefined;
        try {
          if (trendScreener.getStatus().jobId === ownership.jobId) trendScreener.cancel();
        } catch (error) { runtimeErrorLog('renderer-trend-cancel', error); }
      }
    };
    const navigation = (details, _url, legacySameDocument, legacyMainFrame) => {
      // Electron 43 carries these fields in details; positional fields remain
      // available for compatibility with older supported Electron callbacks.
      const isMainFrame = typeof details?.isMainFrame === "boolean" ? details.isMainFrame : legacyMainFrame;
      const isSameDocument = typeof details?.isSameDocument === "boolean" ? details.isSameDocument : legacySameDocument;
      if (isMainFrame === true && isSameDocument === false) cancelOwner();
    };
    sender.on("render-process-gone", cancelOwner);
    sender.on("did-start-navigation", navigation);
    sender.once("destroyed", () => {
      sender.removeListener("render-process-gone", cancelOwner);
      sender.removeListener("did-start-navigation", navigation);
      cancelOwner();
    });
  }
  return { owner: sender.id, ...(requestId === undefined ? {} : { requestId }), ...(timeoutMs === undefined ? {} : { timeoutMs }) };
}

function observeWindowResponsiveness(win) {
  let prompt;
  function clearPrompt() {
    prompt?.abort();
    prompt = undefined;
  }
  win.on("unresponsive", () => {
    if (prompt || isQuitting || win.isDestroyed()) return;
    const pending = new AbortController();
    prompt = pending;
    runtimeErrorLog("renderer-unresponsive", new Error("窗口未响应"));
    void Promise.resolve().then(() => dialog.showMessageBox(win, {
      type: "warning", message: "窗口暂时没有响应", detail: "可继续等待，或重新加载窗口恢复操作。",
      buttons: ["继续等待", "重新加载窗口"], defaultId: 0, cancelId: 0, signal: pending.signal
    })).then(({ response }) => {
      if (response === 1 && !pending.signal.aborted && !isQuitting && !win.isDestroyed()) win.webContents.reload();
    }).catch(error => { if (!pending.signal.aborted) runtimeErrorLog("renderer-response-prompt", error); })
      .finally(() => { if (prompt === pending) prompt = undefined; });
  });
  win.on("responsive", clearPrompt);
  win.once("closed", clearPrompt);
}

function createWindow() {
  debugLog(`createWindow packaged=${app.isPackaged} dirname=${__dirname}`);
  // Window appearance needs no credentials. Keychain authorization must not
  // delay constructing the window simply to read a non-sensitive preference.
  const hasCachedTheme = typeof loadStoredSettings === "function" && loadStoredSettings.cached;
  const initialTheme = hasCachedTheme
    ? loadStoredSettings.cached.theme
    : (typeof loadStoredSettings === "function" && typeof keychainMigrationPending !== "undefined" && !keychainMigrationPending
      ? loadStoredSettings().theme
      : normalizeSettings(readJson("settings", {}, isSettingsRecord)).theme);
  applyWindowTheme(initialTheme);
  const dark = nativeTheme.shouldUseDarkColors;
  const hiddenE2E = process.env.A_STOCK_E2E_HIDDEN === "1";
  let primaryWorkArea;
  try {
    primaryWorkArea = screen?.getPrimaryDisplay?.()?.workAreaSize;
  } catch {
    primaryWorkArea = undefined;
  }
  const workWidth = Number(primaryWorkArea?.width) > 0 ? Number(primaryWorkArea.width) : 1480;
  const workHeight = Number(primaryWorkArea?.height) > 0 ? Number(primaryWorkArea.height) : 940;
  let initialWidth = Math.min(1480, workWidth);
  let initialHeight = Math.min(940, workHeight);
  let initialX;
  let initialY;
  let boundsFile = "";
  try {
    if (typeof fs !== "undefined" && typeof app?.getPath === "function") {
      boundsFile = path.join(app.getPath("userData"), "window-bounds.json");
      if (fs.existsSync(boundsFile)) {
        const saved = JSON.parse(fs.readFileSync(boundsFile, "utf8"));
        const rawW = Number(saved?.width);
        const rawH = Number(saved?.height);
        const rawX = Number(saved?.x);
        const rawY = Number(saved?.y);
        const area = Number.isFinite(rawX) && Number.isFinite(rawY) && typeof screen?.getDisplayMatching === "function"
          ? screen.getDisplayMatching({ x: Math.round(rawX), y: Math.round(rawY), width: Math.max(1024, Math.round(rawW || initialWidth)), height: Math.max(640, Math.round(rawH || initialHeight)) })?.workArea
          : screen?.getPrimaryDisplay?.()?.workArea;
        const maxW = Number(area?.width) > 0 ? Number(area.width) : workWidth;
        const maxH = Number(area?.height) > 0 ? Number(area.height) : workHeight;
        const minX = Number.isFinite(Number(area?.x)) ? Number(area.x) : 0;
        const minY = Number.isFinite(Number(area?.y)) ? Number(area.y) : 0;
        if (Number.isFinite(rawW) && Number.isFinite(rawH)) {
          initialWidth = Math.max(Math.min(1024, maxW), Math.min(Math.round(rawW), maxW));
          initialHeight = Math.max(Math.min(640, maxH), Math.min(Math.round(rawH), maxH));
        }
        if (Number.isFinite(rawX) && Number.isFinite(rawY)) {
          initialX = Math.max(minX, Math.min(Math.round(rawX), minX + Math.max(0, maxW - initialWidth)));
          initialY = Math.max(minY, Math.min(Math.round(rawY), minY + Math.max(0, maxH - initialHeight)));
        }
      }
    }
  } catch {
    initialWidth = Math.min(1480, workWidth);
    initialHeight = Math.min(940, workHeight);
    initialX = undefined;
    initialY = undefined;
  }
  const createdWindow = new BrowserWindow({
    show: !hiddenE2E,
    width: initialWidth,
    height: initialHeight,
    ...(Number.isFinite(initialX) && Number.isFinite(initialY) ? { x: initialX, y: initialY } : {}),
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: dark ? "#070b14" : "#f4f6fb",
    icon: applicationIconPath(),
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "hidden",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: false,
      devTools: !app.isPackaged
    }
  });
  let boundsTimer = null;
  const saveMainBounds = () => {
    if (!boundsFile || createdWindow.isDestroyed() || createdWindow.isMinimized?.() || createdWindow.isMaximized?.()) return;
    try {
      const next = createdWindow.getBounds?.();
      if (!next || !(next.width >= 600 && next.height >= 400)) return;
      const tmpBoundsFile = `${boundsFile}.${process.pid}.${crypto.randomUUID()}.tmp`;
      try {
        fs.writeFileSync(
          tmpBoundsFile,
          JSON.stringify({ x: next.x, y: next.y, width: next.width, height: next.height }),
          { mode: 0o600, flag: "wx" }
        );
        renameWithRetrySync(tmpBoundsFile, boundsFile);
      } finally {
        try { if (fs.existsSync(tmpBoundsFile)) fs.unlinkSync(tmpBoundsFile); } catch { /* ignore */ }
      }
    } catch { /* best-effort window bounds persistence */ }
  };
  const saveMainBoundsAsync = async () => {
    if (!boundsFile || createdWindow.isDestroyed() || createdWindow.isMinimized?.() || createdWindow.isMaximized?.()) return;
    try {
      const next = createdWindow.getBounds?.();
      if (!next || !(next.width >= 600 && next.height >= 400)) return;
      const tmpBoundsFile = `${boundsFile}.${process.pid}.${crypto.randomUUID()}.tmp`;
      try {
        await fs.promises.writeFile(
          tmpBoundsFile,
          JSON.stringify({ x: next.x, y: next.y, width: next.width, height: next.height }),
          { mode: 0o600, flag: "wx" }
        );
        await renameWithRetryAsync(tmpBoundsFile, boundsFile);
      } finally {
        await fs.promises.rm(tmpBoundsFile, { force: true }).catch(() => {});
      }
    } catch { /* best-effort window bounds persistence */ }
  };
  const scheduleSaveMainBounds = () => {
    if (!boundsFile || createdWindow.isDestroyed()) return;
    if (boundsTimer) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => { boundsTimer = null; void saveMainBoundsAsync(); }, 250);
    boundsTimer.unref?.();
  };
  createdWindow.on?.("resize", scheduleSaveMainBounds);
  createdWindow.on?.("move", scheduleSaveMainBounds);
  createdWindow.on?.("close", () => {
    if (boundsTimer) { clearTimeout(boundsTimer); boundsTimer = null; }
    saveMainBounds();
  });
  if (hiddenE2E) {
    createdWindow.on("show", () => {
      if (!createdWindow.isDestroyed()) setImmediate(() => createdWindow.hide());
    });
  } else {
    createdWindow.on?.("hide", () => {
      try { indexStreamInstance?.subscribe({ active: false }); } catch { /* ignore */ }
      try { createdWindow.webContents?.setBackgroundThrottling?.(true); } catch { /* ignore */ }
    });
    createdWindow.on?.("show", () => {
      try { createdWindow.webContents?.setBackgroundThrottling?.(false); } catch { /* ignore */ }
    });
  }
  mainWindow = createdWindow;
  observeWindowResponsiveness(createdWindow);
  createdWindow.on("close", (event) => {
    if (isQuitting) return;
    if (process.platform === "darwin") {
      event.preventDefault();
      if (createdWindow.isDestroyed()) return;
      if (createdWindow.isFullScreen?.()) {
        createdWindow.once("leave-full-screen", () => { if (!createdWindow.isDestroyed()) createdWindow.hide(); });
        createdWindow.setFullScreen(false);
      } else createdWindow.hide();
      debugLog("window hidden; background monitors keep running");
      return;
    }
    if (process.platform !== "win32") return;
    const availableTray = createTray();
    if (!availableTray || availableTray.isDestroyed()) return;
    event.preventDefault();
    if (!createdWindow.isDestroyed()) createdWindow.hide();
    debugLog("window hidden to tray");
  });
  createdWindow.on("closed", () => {
    debugLog("window closed");
    cancelRendererRecovery();
    if (mainWindow === createdWindow) {
      pendingNotificationClick = null;
      thsWebViewManager?.destroy();
      mainWindow = undefined;
    }
  });
  createdWindow.webContents.on("did-finish-load", () => {
    debugLog("did-finish-load");
    // 界面重新加载后，沪深港通网页由页面重新决定是否显示，避免旧视图盖在新界面上。
    thsWebViewManager?.hide();
    cancelRendererRecovery();
  });
  createdWindow.webContents.on(
    "did-fail-load",
    (_, code, description, __, isMainFrame) => {
      debugLog(`did-fail-load ${code} ${description} mainFrame=${isMainFrame !== false}`);
      if (isMainFrame === false || code === -3 || isQuitting) return;
      runtimeErrorLog(
        "did-fail-load",
        new Error(`Renderer main frame failed to load: ${description}`),
        `code=${code}`
      );
      scheduleRendererRecovery(`did-fail-load:${code}`, createdWindow);
    }
  );
  createdWindow.webContents.on("render-process-gone", (_, details) => {
    const reason = typeof details?.reason === "string" ? details.reason : "unknown";
    const exitCode = Number.isFinite(details?.exitCode) ? details.exitCode : "unknown";
    debugLog(`render-process-gone reason=${reason} exitCode=${exitCode}`);
    if (reason === "clean-exit" || isQuitting) return;
    runtimeErrorLog(
      "render-process-gone",
      new Error(`Renderer process exited unexpectedly: ${reason}`),
      `reason=${reason} exitCode=${exitCode}`
    );
    scheduleRendererRecovery(`render-process-gone:${reason}`, createdWindow);
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL || "http://127.0.0.1:5173";
  const file = path.join(__dirname, "..", "dist", "index.html");
  const rendererEntryUrl = app.isPackaged ? pathToFileURL(file).href : devUrl;
  const externalOpenTimestamps = [];
  const EXTERNAL_OPEN_WINDOW_MS = 10_000;
  const EXTERNAL_OPEN_MAX_PER_WINDOW = 5;
  const openSafeExternalUrl = (url) => {
    const safeUrl = normalizeExternalHttpsUrl(url);
    if (!safeUrl) return;
    const nowMs = Date.now();
    while (externalOpenTimestamps.length && nowMs - externalOpenTimestamps[0] >= EXTERNAL_OPEN_WINDOW_MS) {
      externalOpenTimestamps.shift();
    }
    if (externalOpenTimestamps.length >= EXTERNAL_OPEN_MAX_PER_WINDOW) return;
    externalOpenTimestamps.push(nowMs);
    shell.openExternal(safeUrl).catch((error) => debugLog(`openExternal ${error.stack || error}`));
  };
  createdWindow.webContents.setWindowOpenHandler(({ url }) => {
    openSafeExternalUrl(url);
    return { action: "deny" };
  });
  createdWindow.webContents.on("will-navigate", (event, url) => {
    if (isAllowedRendererNavigation(url, rendererEntryUrl)) return;
    event.preventDefault();
    openSafeExternalUrl(url);
  });
  createdWindow.webContents.on("will-redirect", (event, url) => {
    const nextUrl = typeof url === "string" ? url : String(event?.url || "");
    if (!isAllowedRendererNavigation(nextUrl, rendererEntryUrl)) event?.preventDefault?.();
  });
  createdWindow.webContents.on("will-frame-navigate", (event, url) => {
    if (event?.isMainFrame === true) return;
    const nextUrl = typeof url === "string" ? url : String(event?.url || "");
    if (nextUrl === "about:blank" || isAllowedRendererNavigation(nextUrl, rendererEntryUrl)) return;
    event?.preventDefault?.();
  });
  createdWindow.webContents.session.setPermissionCheckHandler(() => false);
  createdWindow.webContents.session.setPermissionRequestHandler((_, __, callback) => callback(false));
  if (!app.isPackaged) {
    createdWindow.loadURL(devUrl).catch((error) => debugLog(`loadURL ${error.stack || error}`));
  } else {
    debugLog(`loadFile ${file}`);
    createdWindow.loadFile(file).catch((error) => debugLog(`loadFile ${error.stack || error}`));
  }
  return createdWindow;
}

// AI 助手（选股点评打分、每日总结、大白话建策略）：接口地址/模型/Key 来自设置，Key 只加密保存在本机。
let aiServiceInstance = null;
let aiProfileStore = null;
function readAiProfileStore() {
  if (readAiProfileStore.cached !== undefined) return readAiProfileStore.cached;
  const stored = readJson("ai-profiles", null, isAiProfileStore);
  if (!stored) {
    readAiProfileStore.cached = null;
    return null;
  }
  let changed = false, deferred = false;
  const profiles = stored.profiles.map(profile => {
    if (!profile || typeof profile !== "object") return profile;
    const migration = migrateLegacyStoredSecrets(profile, ["apiKey"], secretStorage());
    changed ||= migration.migrated;
    deferred ||= migration.deferredKeys.length > 0;
    return migration.settings;
  });
  const shouldSyncStaleBackup = !changed && backupHasSystemCiphertext("ai-profiles");
  if ((!changed && !shouldSyncStaleBackup) || deferred) {
    if (!deferred) readAiProfileStore.cached = stored;
    return stored;
  }
  const nextStore = { ...stored, profiles };
  try {
    const saved = writeJson("ai-profiles", nextStore, isAiProfileStore, true);
    readAiProfileStore.cached = saved;
    return saved;
  } catch (error) {
    runtimeErrorLog("secret-migration-failed", error, "ai-profiles");
    return nextStore;
  }
}

const STORAGE_SCAN_CONCURRENCY = 8;

async function directoryBytesBounded(rootDir, maxDepth = 3, concurrency = STORAGE_SCAN_CONCURRENCY) {
  if (!rootDir || maxDepth < 0) return 0;
  let total = 0;
  const queue = [{ type: "dir", fullPath: rootDir, depth: maxDepth }];
  const workerCount = Math.max(1, Number(concurrency) || STORAGE_SCAN_CONCURRENCY);
  let active = 0;
  let doneResolve;
  const donePromise = new Promise(resolve => { doneResolve = resolve; });

  const pump = () => {
    while (active < workerCount && queue.length > 0) {
      const item = queue.shift();
      active += 1;
      void (async () => {
        try {
          if (item.type === "file") {
            const stat = await fs.promises.lstat(item.fullPath);
            if (!stat.isSymbolicLink() && stat.isFile()) total += stat.size;
          } else {
            const entries = await fs.promises.readdir(item.fullPath, { withFileTypes: true });
            for (const entry of entries) {
              if (entry.isSymbolicLink()) continue;
              const fullPath = path.join(item.fullPath, entry.name);
              if (entry.isFile()) {
                queue.push({ type: "file", fullPath });
              } else if (entry.isDirectory() && item.depth > 0) {
                queue.push({ type: "dir", fullPath, depth: item.depth - 1 });
              }
            }
          }
        } catch {
          /* ignore inaccessible or vanished entries */
        } finally {
          active -= 1;
          if (queue.length > 0) pump();
          else if (active === 0) doneResolve();
        }
      })();
    }
    if (active === 0 && queue.length === 0) doneResolve();
  };

  pump();
  await donePromise;
  return total;
}

const STORAGE_SUMMARY_TTL_MS = 60_000;
let cachedStorageSummary = null;
let storageSummaryGeneration = 0;

async function computeStorageSummary() {
  const userDataDir = app.getPath("userData");
  const gen = storageSummaryGeneration;
  const nowMs = Date.now();
  if (
    cachedStorageSummary
    && cachedStorageSummary.userDataDir === userDataDir
    && nowMs - cachedStorageSummary.computedAt < STORAGE_SUMMARY_TTL_MS
  ) {
    return { ...cachedStorageSummary.value };
  }
  let userDataBytes = await directoryBytesBounded(userDataDir, 0);
  userDataBytes += await directoryBytesBounded(path.join(userDataDir, "Local Storage"), 2);
  const barStats = typeof dailyBarStore?.getStorageStatsAsync === "function"
    ? await dailyBarStore.getStorageStatsAsync()
    : (typeof dailyBarStore?.getStorageStats === "function"
      ? dailyBarStore.getStorageStats()
      : { fileCount: 0, totalBytes: 0 });
  let sessionDir = "";
  try { sessionDir = app.getPath("sessionData"); } catch { sessionDir = ""; }
  const cacheRoots = new Set();
  for (const base of [userDataDir, sessionDir].filter(Boolean)) {
    for (const sub of ["Cache", "Code Cache", "GPUCache", path.join("Partitions", "ths-web", "Cache"), path.join("Partitions", "ths-web", "Code Cache"), path.join("Partitions", "ths-web", "GPUCache")]) {
      cacheRoots.add(path.join(base, sub));
    }
  }
  let webCacheBytes = 0;
  for (const cacheRoot of cacheRoots) {
    webCacheBytes += await directoryBytesBounded(cacheRoot, 3);
  }
  const value = {
    userDataBytes,
    dailyBarsBytes: barStats.totalBytes,
    dailyBarsCount: barStats.fileCount,
    webCacheBytes
  };
  if (gen === storageSummaryGeneration) {
    cachedStorageSummary = { userDataDir, computedAt: Date.now(), value };
  }
  return { ...value };
}

let localKvStoreInstance = null;
function localKvStore() {
  if (!localKvStoreInstance) {
    localKvStoreInstance = createLocalKvStore({
      userDataDir: app.getPath("userData"),
      onCorrupt: ({ error, quarantined }) => {
        corruptedOnLoad.add("radar-store");
        runtimeErrorLog(
          "kv-store-corrupted",
          new Error(`本地键值库已损坏并自动重建（原文件已留档：${(quarantined || []).join(", ") || "(留档失败)"}）：${error?.message || error}`),
          "radar-store"
        );
      }
    });
  }
  return localKvStoreInstance;
}

async function cleanupStorageCache(input) {
  const target = String(input?.target || "").trim();
  const userDataDir = app.getPath("userData");
  const invalidateSummaryCache = () => {
    storageSummaryGeneration += 1;
    cachedStorageSummary = null;
  };
  invalidateSummaryCache();
  if (target === "web-cache") {
    try { await session?.defaultSession?.clearCache?.(); } catch { /* ignore */ }
    try { await session?.fromPartition?.("persist:ths-web")?.clearCache?.(); } catch { /* ignore */ }
    invalidateSummaryCache();
    return { ok: true, message: "已清理内置浏览器与资源缓存", summary: await computeStorageSummary() };
  }
  if (target === "stale-bars") {
    const res = typeof dailyBarStore?.cleanupStaleBars === "function"
      ? await dailyBarStore.cleanupStaleBars()
      : { removedTmp: 0, removedOrphans: 0 };
    const removedTmp = res?.removedTmp ?? 0;
    const removedOrphans = res?.removedOrphans ?? 0;
    invalidateSummaryCache();
    return {
      ok: true,
      message: `已清理 ${removedTmp} 个临时文件与 ${removedOrphans} 份过期/退市日线`,
      summary: await computeStorageSummary()
    };
  }
  if (target === "daily-bars") {
    const res = typeof dailyBarStore?.clearAllBars === "function"
      ? await dailyBarStore.clearAllBars()
      : { removedFiles: 0, freedBytes: 0 };
    invalidateSummaryCache();
    return {
      ok: true,
      message: `已重建日线库：清理 ${res.removedFiles} 只标的缓存，下次选股按需恢复`,
      summary: await computeStorageSummary()
    };
  }
  if (target === "legacy-profile") {
    const currentResolved = path.resolve(userDataDir);
    const parentDir = path.dirname(currentResolved);
    let removedCount = 0;
    for (const candidateName of ["a-stock-monitor", "A股雷达"]) {
      const candidatePath = path.join(parentDir, candidateName);
      if (path.resolve(candidatePath) === currentResolved) continue;
      try {
        const stat = await fs.promises.lstat(candidatePath);
        if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
        await fs.promises.rm(candidatePath, { recursive: true, force: true });
        removedCount += 1;
      } catch { /* absent or inaccessible */ }
    }
    invalidateSummaryCache();
    return {
      ok: true,
      message: removedCount > 0 ? `已清理 ${removedCount} 个旧版本残余配置目录` : "未检测到旧版本配置残留",
      summary: await computeStorageSummary()
    };
  }
  throw Object.assign(new TypeError("不支持的清理类型"), { code: "INVALID_IPC_PAYLOAD" });
}

function setAppZoomFactor(factor) {
  const numeric = Number(factor);
  const clamped = Number.isFinite(numeric) ? Math.max(0.8, Math.min(1.5, Math.round(numeric * 100) / 100)) : 1;
  try {
    const contents = trustedMainWebContents();
    if (contents && !contents.isDestroyed()) contents.setZoomFactor(clamped);
  } catch { /* ignore */ }
  try { reviewWindows.setZoomFactor?.(clamped); } catch { /* ignore */ }
  try { thsWebViewManager?.setZoomFactor?.(clamped); } catch { /* ignore */ }
  return { factor: clamped };
}

function readMigratedBackupConfig() {
  const stored = readJson("backup-config", {}, isSettingsRecord);
  const migration = migrateLegacyStoredSecrets(stored, ["password"], secretStorage());
  const shouldSyncStaleBackup = !migration.migrated && backupHasSystemCiphertext("backup-config");
  if (migration.deferredKeys.length || (!migration.migrated && !shouldSyncStaleBackup)) return stored;
  try {
    return writeJson("backup-config", migration.settings, isSettingsRecord, true);
  } catch (error) {
    runtimeErrorLog("secret-migration-failed", error, "backup-config");
    return migration.settings;
  }
}

function aiProfiles() {
  // 多套模型配置单独保存；首次使用把设置里的单套配置迁移成「默认」。
  if (!aiProfileStore) aiProfileStore = createAiProfileStore({
    read: readAiProfileStore,
    write: value => {
      for (const profile of value.profiles) assertProtectedFields(profile, ["apiKey"]);
      const saved = writeJson("ai-profiles", value, isAiProfileStore, true);
      readAiProfileStore.cached = saved;
      return saved;
    },
    encrypt: encryptSecret, decrypt: decryptSecret,
    isLocked: () => secretStorage().isLocked(),
    legacy: () => { const settings = settingsForService(); return { baseUrl: settings.aiBaseUrl, model: settings.aiModel, apiKey: settings.aiApiKey }; }
  });
  return aiProfileStore;
}
function aiService() {
  if (!aiServiceInstance) aiServiceInstance = createAiService({
    getConfig: () => aiProfiles().active() || {},
    getRankProfiles: () => aiProfiles().rankProfiles(),
    getInstructions: () => { const settings = settingsForService(); return { rank: settings.aiRankInstructions, summary: settings.aiSummaryInstructions }; },
    getFramework: () => readAiFramework(),
    store: { read: () => readJsonHot("ai-selection", null, isAiStore), write: value => writeJsonHot("ai-selection", value, isAiStore) },
    loadMarket: async ({ signal } = {}) => {
      const [ecology, idxCharts] = await Promise.all([
        getFuyaoReviewData({ signal }).catch(() => null),
        Promise.all([["1.000001", "上证指数"], ["0.399006", "创业板指"], ["1.000300", "沪深300"], ["1.000985", "中证全指"]]
          .map(([secid, name]) => getReviewIndexChart(secid, { range: "3m", limit: 70 }, { signal })
            .then(chart => {
              const rows = (Array.isArray(chart?.rows) ? chart.rows : []).filter(r => Number(r?.close) > 0);
              if (rows.length < 2) return null;
              const last = Number(rows.at(-1).close), prev = Number(rows.at(-2).close);
              const avg = n => rows.length >= n ? rows.slice(-n).reduce((s, r) => s + Number(r.close), 0) / n : null;
              const ma20 = avg(20), ma60 = avg(60);
              const ret20 = rows.length > 20 ? Number((((last / Number(rows.at(-21).close)) - 1) * 100).toFixed(2)) : null;
              return { name, changePct: Number((((last / prev) - 1) * 100).toFixed(2)), aboveMa20: ma20 !== null ? last >= ma20 : null, aboveMa60: ma60 !== null ? last >= ma60 : null, return20: ret20 };
            }, () => null))).catch(() => [])
      ]);
      return marketFromEcology(ecology, (idxCharts || []).filter(Boolean));
    },
    resolveStock: query => searchSecurities(query),
    evaluateOutcomes: async (asOfDate, codes) => {
      const date = String(asOfDate || "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Array.isArray(codes) || !codes.length) return {};
      const out = {};
      await Promise.allSettled(codes.slice(0, 40).map(async code => {
        const cached = await dailyBarStore.peek(code);
        const outcome = evaluateRowsOutcome(cached?.rows, date, code);
        if (outcome) out[code] = outcome;
      }));
      return out;
    }
  });
  return aiServiceInstance;
}
const aiPayload = value => (value && typeof value === "object" && !Array.isArray(value) ? value : {});
// AI 打分的分析框架（短线涨停 / 技术面综合 / 自定义）单独保存在 userData/ai-framework.json。
const isAiFrameworkState = value => value !== null && typeof value === "object" && !Array.isArray(value);
const readAiFramework = () => normalizeFrameworkState(readJson("ai-framework", null, isAiFrameworkState));

// 任意股票 AI 打分：「我的股票」清单（最多 40 只，只存代码和名称）+ 用日线现算的体检数据。
const AI_CUSTOM_MAX = 40;
const isAiCustomList = value => value !== null && typeof value === "object" && !Array.isArray(value) && Array.isArray(value.items);
function normalizeAiCustomItem(raw) {
  const code = String(raw?.code || "").trim();
  if (!/^\d{6}$/.test(code)) return null;
  return { code, name: String(raw?.name || code).replace(/\s+/g, "").slice(0, 12) || code };
}
function normalizeAiCustomItems(items) {
  const seen = new Set();
  const list = [];
  for (const raw of Array.isArray(items) ? items : []) {
    const item = normalizeAiCustomItem(raw);
    if (!item || seen.has(item.code)) continue;
    seen.add(item.code);
    list.push(item);
    if (list.length >= AI_CUSTOM_MAX) break;
  }
  return list;
}
const readAiCustomList = () => normalizeAiCustomItems(readJson("ai-custom-stocks", { items: [] }, isAiCustomList).items);
async function loadAiStockProfiles(securities, { signal, asOfDate = "", track = factory => factory() } = {}) {
  signal?.throwIfAborted();
  const list = normalizeAiCustomItems(securities);
  const industriesPromise = list.length
    ? Promise.resolve().then(() => track(() => resolveStockIndustries(list.map(item => item.code), { signal }))).catch(() => new Map())
    : Promise.resolve(new Map());
  // 并行拉取公共基准（沪深300用于相对强弱RS）、行业强度榜（板块排名）和扶摇生态（龙虎榜），单批只查一次且有超时/取消兜底。
  const quickCap = (fn, ms) => new Promise(resolve => {
    if (signal?.aborted) { resolve(null); return; }
    let settled = false;
    let t;
    const done = value => {
      if (settled) return;
      settled = true;
      clearTimeout(t);
      if (signal && onAbort) { try { signal.removeEventListener("abort", onAbort); } catch { /* ignore */ } }
      resolve(value);
    };
    const onAbort = () => done(null);
    t = setTimeout(() => done(null), ms);
    t.unref?.();
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    let promise;
    try { promise = fn(); } catch { done(null); return; }
    Promise.resolve(promise).then(done, () => done(null));
  });
  const sharedMetaPromise = Promise.all([
    typeof getReviewIndexChart === "function" ? quickCap(() => track(() => getReviewIndexChart("1.000300", { range: "6m", limit: 120 }, { signal })).then(c => c?.rows || null), 5000) : Promise.resolve(null),
    typeof getSectorStrengthBoard === "function" && typeof settingsForService === "function" ? quickCap(() => track(() => getSectorStrengthBoard(settingsForService())), 5000) : Promise.resolve(null),
    typeof getFuyaoReviewData === "function" ? quickCap(() => track(() => getFuyaoReviewData({ signal })), 4000) : Promise.resolve(null)
  ]).then(([benchmarkRows, sectorBoard, fuyaoData]) => {
    const rankedIndustries = (Array.isArray(sectorBoard?.industries) ? sectorBoard.industries : [])
      .filter(row => row && Number.isFinite(Number(row?.returns?.r1 ?? row?.memberAverageReturn)))
      .sort((a, b) => Number(b.returns?.r1 ?? b.memberAverageReturn) - Number(a.returns?.r1 ?? a.memberAverageReturn));
    const industryByName = new Map(rankedIndustries.map((row, idx) => [row.name, {
      industryRank: `${idx + 1}/${rankedIndustries.length}`,
      industryRankIndex: idx + 1,
      changePct: (row.returns?.r1 ?? row.memberAverageReturn) != null && (row.returns?.r1 ?? row.memberAverageReturn) !== "" && Number.isFinite(Number(row.returns?.r1 ?? row.memberAverageReturn))
        ? Number(Number(row.returns?.r1 ?? row.memberAverageReturn).toFixed(2))
        : null,
      limitUps: Number.isInteger(row.poolLimitUps ?? row.limitUps) ? (row.poolLimitUps ?? row.limitUps) : null,
      netInflowYi: row.netInflow != null && row.netInflow !== "" && Number.isFinite(Number(row.netInflow))
        ? Number((Number(row.netInflow) / 1e8).toFixed(2))
        : null
    }]));
    const dragonByCode = fuyaoData?.available && fuyaoData?.dragonTiger?.byCode ? fuyaoData.dragonTiger.byCode : {};
    return { benchmarkRows, industryByName, dragonByCode };
  });
  // 公告（消息面）与基本面（财报排雷）各最多 4 路并发，有截止时间，取不到绝不阻塞打分。
  const notices = new Map();
  const fundamentalsMap = new Map();
  let cursor = 0;
  let fundCursor = 0;
  let noticesStopped = false;
  let fundStopped = false;
  let deadlineTimer;
  let fundDeadlineTimer;
  let onNoticeAbort;
  let onFundAbort;
  const noticeDeadline = new Promise(resolve => {
    deadlineTimer = setTimeout(() => {
      noticesStopped = true;
      resolve();
    }, 15000);
    deadlineTimer.unref?.();
    if (signal) {
      onNoticeAbort = () => {
        noticesStopped = true;
        fundStopped = true;
        resolve();
      };
      if (signal.aborted) onNoticeAbort();
      else signal.addEventListener("abort", onNoticeAbort, { once: true });
    }
  });
  const fundDeadline = new Promise(resolve => {
    fundDeadlineTimer = setTimeout(() => {
      fundStopped = true;
      resolve();
    }, 8000);
    fundDeadlineTimer.unref?.();
    if (signal) {
      onFundAbort = () => {
        fundStopped = true;
        resolve();
      };
      if (signal.aborted) onFundAbort();
      else signal.addEventListener("abort", onFundAbort, { once: true });
    }
  });
  const noticesDone = track(() => Promise.all(Array.from({ length: Math.min(4, list.length) }, async () => {
    while (!noticesStopped && cursor < list.length && !signal?.aborted) {
      const item = list[cursor++];
      try {
        signal?.throwIfAborted();
        const rows = await track(() => stockAnnouncements(item.code));
        if (!noticesStopped) notices.set(item.code, rows);
      } catch {
        notices.set(item.code, null);
        if (signal?.aborted) break;
      }
    }
  })));
  noticesDone.catch(() => {});
  const fundamentalsDone = typeof getFundamentals === "function"
    ? track(() => Promise.all(Array.from({ length: Math.min(4, list.length) }, async () => {
        while (!fundStopped && fundCursor < list.length && !signal?.aborted) {
          const item = list[fundCursor++];
          try {
            signal?.throwIfAborted();
            const raw = await track(() => getFundamentals(item.code, { signal }));
            if (!fundStopped && raw?.reports?.length) fundamentalsMap.set(item.code, raw);
          } catch {
            if (signal?.aborted) break;
          }
        }
      })))
    : Promise.resolve();
  fundamentalsDone.catch(() => {});
  let settled;
  try {
    settled = await Promise.allSettled(list.map(async item => {
      signal?.throwIfAborted();
      const chart = await track(() => getChart({ code: item.code, name: item.name, assetType: "stock" }, "101", { limit: 120 }, { signal }));
      const [meta, industries] = await Promise.all([
        sharedMetaPromise,
        industriesPromise,
        Promise.race([noticesDone, noticeDeadline]),
        Promise.race([fundamentalsDone, fundDeadline])
      ]);
      signal?.throwIfAborted();
      const { benchmarkRows, industryByName, dragonByCode } = meta || { benchmarkRows: null, industryByName: new Map(), dragonByCode: {} };
      const indName = industries?.get?.(item.code) || "";
      const secInfo = indName && industryByName.has(indName) ? industryByName.get(indName) : null;
      const rawDragon = dragonByCode[item.code];
      const dragonTiger = rawDragon ? {
        netYi: rawDragon.net != null && rawDragon.net !== "" && Number.isFinite(Number(rawDragon.net)) ? Number((Number(rawDragon.net) / 1e8).toFixed(2)) : null,
        orgNetYi: rawDragon.orgNet != null && rawDragon.orgNet !== "" && Number.isFinite(Number(rawDragon.orgNet)) ? Number((Number(rawDragon.orgNet) / 1e8).toFixed(2)) : null,
        hotMoneyNetYi: rawDragon.hotMoneyNet != null && rawDragon.hotMoneyNet !== "" && Number.isFinite(Number(rawDragon.hotMoneyNet)) ? Number((Number(rawDragon.hotMoneyNet) / 1e8).toFixed(2)) : null,
        reason: String(rawDragon.reason || "").slice(0, 24)
      } : null;
      const raw = notices.get(item.code);
      const cleanAsOf = /^\d{4}-\d{2}-\d{2}$/.test(String(asOfDate || "")) ? String(asOfDate) : "";
      const rawChartRows = Array.isArray(chart?.rows)
        ? (cleanAsOf ? chart.rows.filter(row => String(row?.date || "").slice(0, 10) <= cleanAsOf) : chart.rows)
        : chart?.rows;
      const rawBenchRows = Array.isArray(benchmarkRows)
        ? (cleanAsOf ? benchmarkRows.filter(row => String(row?.date || "").slice(0, 10) <= cleanAsOf) : benchmarkRows)
        : null;
      const profile = buildStockProfile({
        code: item.code,
        name: item.name,
        industry: indName,
        rows: rawChartRows,
        benchmarkRows: rawBenchRows,
        benchName: "沪深300",
        fundamentals: fundamentalsMap.get(item.code) || null,
        announcements: raw || null,
        sectorInfo: secInfo,
        dragonTiger,
        nowMs: cleanAsOf ? null : Date.now()
      });
      if (!profile) throw new Error("日线数据不足");
      const summarizedNotices = summarizeAnnouncements(raw || [], profile.asOfDate);
      // 若有重大风险公告且基本面已生成，把公告红牌也同步进基本面 redFlags
      if (profile.fundamentals && summarizedNotices.some(n => (n.risk ?? 0) >= 3)) {
        const riskCount = summarizedNotices.filter(n => (n.risk ?? 0) >= 3).length;
        const flag = `近期重大风险公告(${riskCount}条)`;
        if (!profile.fundamentals.redFlags.includes(flag)) profile.fundamentals.redFlags.push(flag);
      }
      return { ...profile, trend: trendText(profile), announcements: summarizedNotices, announcementsAvailable: Array.isArray(raw) };
    }));
  } finally {
    noticesStopped = true;
    fundStopped = true;
    clearTimeout(deadlineTimer);
    clearTimeout(fundDeadlineTimer);
    if (signal && onNoticeAbort) {
      try { signal.removeEventListener("abort", onNoticeAbort); } catch { /* ignore */ }
    }
    if (signal && onFundAbort) {
      try { signal.removeEventListener("abort", onFundAbort); } catch { /* ignore */ }
    }
  }
  signal?.throwIfAborted();
  const profiles = [];
  const failed = [];
  settled.forEach((outcome, index) => {
    if (outcome.status === "fulfilled") profiles.push(outcome.value);
    else failed.push(list[index].name);
  });
  return { profiles, failed };
}
const latestDate = profiles => profiles.map(item => item.asOfDate).filter(Boolean).sort().at(-1) || "";

// AI 问股（1.6.53）：对话式个股分析。工具只读软件已有的公开行情数据；对话和偏好存在 userData/stock-agent.json。
let workspaceAgentSnapshot = { tItems: [], plans: [], paperPositions: [], notes: [], updatedAt: "" };
// 自订资讯源（RSS / Atom），AI 问股的 rss_news 工具用。
let rssFeedsInstance = null;
function rssFeeds() {
  if (!rssFeedsInstance) {
    const { createRssFeeds, isFeedStore } = require("./rss-feeds.cjs");
    const { fetchArrayBufferWithPolicy } = require("./http-client.cjs");
    rssFeedsInstance = createRssFeeds({
      store: { read: () => readJson("rss-feeds", null, isFeedStore), write: value => writeJson("rss-feeds", value, isFeedStore) },
      fetchBytes: (url, options, policy) => fetchArrayBufferWithPolicy(url, options, policy)
    });
  }
  return rssFeedsInstance;
}

function buildChartSecurity(code, name = "", preferredAssetType = "") {
  const normalized = String(code || "");
  const bond = isConvertibleBondCode(normalized);
  const etf = !bond && (preferredAssetType === "etf" || /^(?:5\d{5}|15\d{4}|16\d{4}|18[04]\d{3})$/.test(normalized));
  const assetType = bond ? "convertibleBond" : etf ? "etf" : "stock";
  const sh = bond ? /^(?:110|111|113|118)/.test(normalized) : etf ? /^5\d{5}$/.test(normalized) : /^(?:6\d{5}|900\d{3})$/.test(normalized);
  return { code: normalized, name: name || normalized, secid: `${sh ? 1 : 0}.${normalized}`, assetType };
}

function raceWithSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason ?? createCancelError());
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? createCancelError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener("abort", onAbort); resolve(value); },
      error => { signal.removeEventListener("abort", onAbort); reject(error); }
    );
  });
}

// 多因子选股：全市场业绩报表 + 腾讯批量行情打分，候选再读日线补量价因子。
let factorScreenInstance = null;
function screenFactors(input = {}) {
  if (!factorScreenInstance) {
    const { createFactorScreen } = require("./factor-screen.cjs");
    const { readTencentBatchQuotes } = require("./tencent-batch-quote.cjs");
    const { fetchJsonWithPolicy } = require("./http-client.cjs");
    const { tradingDateStatus } = require("./market-time-rules.cjs");
    factorScreenInstance = createFactorScreen({
      fetchJson: (url, options, timeoutMs) => fetchJsonWithPolicy(url, options, { timeoutMs, maxResponseBytes: 4 * 1024 * 1024 }),
      readQuotes: (securities, options) => readTencentBatchQuotes(securities, options),
      isTradingDate: date => tradingDateStatus(date) !== false,
      // 只用已收盘的日线：盘中（15:05 前）丢掉当天那根。
      loadBars: async (item, options = {}) => {
        const cn = new Date(Date.now() + 8 * 3600_000);
        const today = cn.toISOString().slice(0, 10);
        const closed = cn.getUTCHours() * 60 + cn.getUTCMinutes() >= 15 * 60 + 5;
        const rows = (await getChart(buildChartSecurity(item.code, item.name, "stock"), "101", { limit: 80 }, { signal: options.signal }))?.rows || [];
        return rows.filter(row => { const date = String(row?.date || "").slice(0, 10); return date < today || (date === today && closed); });
      },
      log: message => debugLog(message)
    });
  }
  return factorScreenInstance.screen(input);
}

// ETF 轮动：读前复权日线（只用已收盘的），纯规则计算；同一配置 10 分钟内复用，并发同参单飞复用。
const etfRotationCache = new Map();
const etfRotationPending = new Map();
async function getEtfRotation(rawConfig = {}, options = {}) {
  const callerSignal = options?.signal;
  if (callerSignal?.aborted) throw callerSignal.reason ?? createCancelError();
  const { buildReport, normalizeConfig } = require("./etf-rotation.cjs");
  const config = normalizeConfig(rawConfig);
  const cnKey = new Date(Date.now() + 8 * 3600_000);
  const sessionSlot = `${cnKey.toISOString().slice(0, 10)}:${cnKey.getUTCHours() * 60 + cnKey.getUTCMinutes() >= 15 * 60 + 5 ? "closed" : "intraday"}`;
  const key = `${sessionSlot}:${JSON.stringify(config)}`;
  const hit = etfRotationCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  let flight = etfRotationPending.get(key);
  if (!flight || flight.controller.signal.aborted) {
    const controller = new AbortController();
    const flightSignal = controller.signal;
    flight = { controller, refs: 0, settled: false, promise: null };
    const task = (async () => {
      flightSignal.throwIfAborted();
      const cn = new Date(Date.now() + 8 * 3600_000);
      const today = cn.toISOString().slice(0, 10);
      const closedToday = cn.getUTCHours() * 60 + cn.getUTCMinutes() >= 15 * 60 + 5;
      const codes = [...config.pool, ...(config.safeAsset ? [config.safeAsset] : [])];
      const series = {};
      const failed = [];
      const unadjusted = [];
      const names = {};
      try {
        const market = await raceWithSignal(Promise.resolve(getEtfMarket()), flightSignal);
        for (const item of market?.items || []) if (codes.includes(item.code)) names[item.code] = item.name;
      } catch {
        flightSignal.throwIfAborted();
        /* 名称取不到用内置名 */
      }
      const queue = [...codes];
      await Promise.all(Array.from({ length: 3 }, async () => {
        while (queue.length && !flightSignal.aborted) {
          const code = queue.shift();
          try {
            const chart = await getChart(
              { code, name: names[code] || code, secid: `${/^5/.test(code) ? 1 : 0}.${code}`, assetType: "etf" },
              "101",
              { limit: Math.min(3000, config.years * 250 + config.lookback + 20) },
              { signal: flightSignal }
            );
            if (flightSignal.aborted) return;
            if (String(chart?.adjustment || "").includes("不复权")) unadjusted.push(code);
            series[code] = (chart?.rows || []).map(row => ({ date: String(row.date || "").slice(0, 10), close: Number(row.close) })).filter(row => row.date < today || (row.date === today && closedToday));
          } catch {
            if (flightSignal.aborted) return;
            failed.push(code);
            series[code] = [];
          }
        }
      }));
      flightSignal.throwIfAborted();
      const isTradingDate = date => require("./market-time-rules.cjs").tradingDateStatus(date) !== false;
      const value = { ...buildReport(series, config, { names, failed, unadjusted, isTradingDate }), generatedAt: new Date().toISOString() };
      if (value.signal && !flightSignal.aborted) etfRotationCache.set(key, { value, expiresAt: Date.now() + 10 * 60_000 });
      while (etfRotationCache.size > 12) etfRotationCache.delete(etfRotationCache.keys().next().value);
      return value;
    })();
    flight.promise = task;
    const clearPending = () => {
      flight.settled = true;
      if (etfRotationPending.get(key) === flight) etfRotationPending.delete(key);
    };
    task.then(clearPending, clearPending);
    task.catch(() => {});
    etfRotationPending.set(key, flight);
  }
  flight.refs += 1;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    flight.refs -= 1;
    if (flight.refs <= 0 && !flight.settled) {
      if (etfRotationPending.get(key) === flight) etfRotationPending.delete(key);
      if (!flight.controller.signal.aborted) {
        flight.controller.abort(callerSignal?.reason ?? createCancelError());
      }
    }
  };
  const onCallerAbort = () => release();
  callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
  try {
    return await raceWithSignal(flight.promise, callerSignal);
  } finally {
    callerSignal?.removeEventListener("abort", onCallerAbort);
    release();
  }
}

// 指标预警：按已收盘日线评估均线/RSI/MACD/KDJ/CCI 和大盘红绿灯；收盘后自动跑一次，盘中每 10 分钟只看大盘规则。
let alertRulesInstance = null;
let alertRulesTimer = null;
let alertRulesStartTimer = null;
let lastDecisionEvalClose = 0;
const alertRulesAbortController = new AbortController();
function alertRules() {
  if (!alertRulesInstance) {
    const { createAlertRules, isAlertStore } = require("./alert-rules.cjs");
    alertRulesInstance = createAlertRules({
      store: { read: () => readJson("alert-rules", null, isAlertStore), write: value => writeJson("alert-rules", value, isAlertStore) },
      loadBars: async (target, options = {}) => {
        const limit = Math.min(400, Math.max(80, Math.trunc(Number(options?.limit)) || 400));
        const chart = await getChart(buildChartSecurity(target.code, target.name, target.assetType), "101", { limit }, { signal: options.signal }); // 年线（250 日）规则需要 251 根
        return chart?.rows || [];
      },
      loadTargets: async () => ({
        watchlist: loadStoredWatchlist().filter(item => item.favorite || !item.autoAdded).map(item => ({ code: item.code, name: item.name, ...(item.assetType ? { assetType: item.assetType } : {}) })),
        holdings: loadStoredHoldings().map(item => ({ code: item.code, name: item.name, ...(item.assetType ? { assetType: item.assetType } : {}) }))
      }),
      loadBoard: ({ signal } = {}) => getIndexBoard({ withTrends: false, signal }),
      notify: showSystemNotification
    });
  }
  return alertRulesInstance;
}
function startAlertRulesSchedule() {
  if (alertRulesTimer) return;
  const { inTradingSession } = require("./note-watch.cjs");
  const { tradingDateStatus } = require("./market-time-rules.cjs");
  const isTradingDate = date => tradingDateStatus(date) !== false;
  const tick = () => {
    if (isQuitting || alertRulesAbortController.signal.aborted) return;
    try {
      const hub = alertRules();
      const state = hub.list();
      const hasEnabledRules = state.rules.some(rule => rule.enabled);
      const now = Date.now();
      // 找到最近一个已经收盘的交易日的 15:10：上次完整评估早于它就立即补跑（即使当前正好处于次日盘中，也不把昨天的日线交叉和建议验证拖到午休）。
      let lastClose = 0;
      for (let back = 0; back < 15 && !lastClose; back += 1) {
        const day = new Date(now + 8 * 3600_000 - back * 86_400_000).toISOString().slice(0, 10);
        const closeAt = Date.parse(`${day}T15:10:00+08:00`);
        if (isTradingDate(day) && closeAt <= now) lastClose = closeAt;
      }
      if (lastClose && lastDecisionEvalClose < lastClose) {
        lastDecisionEvalClose = lastClose;
        void decisionSignals().evaluatePending({ signal: alertRulesAbortController.signal }).catch(() => { lastDecisionEvalClose = 0; });
      }
      if (!hasEnabledRules) return;
      const lastRun = state.lastRunAt ? Date.parse(state.lastRunAt) : 0;
      const missedClose = Boolean(lastClose && !(lastRun >= lastClose));
      if (missedClose) {
        void hub.run({ signal: alertRulesAbortController.signal, scheduled: true }).catch(() => undefined);
        return;
      }
      if (inTradingSession(now, isTradingDate)) {
        void hub.run({ onlyMarket: true, scheduled: true, signal: alertRulesAbortController.signal }).catch(() => undefined);
      }
    } catch (error) { debugLog(`alert-rules ${error?.message || error}`); }
  };
  alertRulesTimer = setInterval(tick, 10 * 60_000);
  alertRulesTimer.unref?.();
  alertRulesStartTimer = setTimeout(() => { alertRulesStartTimer = null; tick(); }, 60_000);
  alertRulesStartTimer.unref?.();
}

// AI 建议池：问股对个股 / ETF 的结构化建议，本机保存，按日线做事后验证。
let decisionSignalsInstance = null;
function decisionSignals() {
  if (!decisionSignalsInstance) {
    const { createDecisionSignals, isSignalStore } = require("./decision-signals.cjs");
    decisionSignalsInstance = createDecisionSignals({
      store: { read: () => readJson("decision-signals", null, isSignalStore), write: value => writeJson("decision-signals", value, isSignalStore) },
      loadBars: async (security, options = {}) => {
        // 不复权：建议里的参考价、止损、目标都是当时的实际价格，和前复权 K 线比会在除权后出错；保留 open / preClose / changePct 供低吸成交价与除权断点识别。
        const limit = Math.min(400, Math.max(80, Math.trunc(Number(options?.limit)) || 80));
        const chart = await getChart(buildChartSecurity(security.code, security.code, security.assetType), "101", { limit, adjustment: 0 }, { signal: options.signal });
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

let stockAgentInstance = null;
function stockAgent() {
  if (stockAgentInstance) return stockAgentInstance;
  const createAgentReviewSkills = () => createReviewSkills({
    loadFuyao: ({ signal } = {}) => getFuyaoReviewData({ signal }),
    loadSectorBoard: () => getSectorStrengthBoard(settingsForService()),
    analyzeSector: name => analyzeSector({ name }, settingsForService()),
    loadProfiles: (list, { signal } = {}) => loadAiStockProfiles(list, { signal }),
    previousReviews: count => (typeof aiService === "function" ? aiService().recentMarketReviews("", count) : []),
    situationOf
  });
  const reviewSkillsByLifecycle = new WeakMap();
  const reviewSkillsFor = lifecycle => {
    if (lifecycle && typeof lifecycle === "object") {
      let instance = reviewSkillsByLifecycle.get(lifecycle);
      if (!instance) {
        instance = createAgentReviewSkills();
        reviewSkillsByLifecycle.set(lifecycle, instance);
      }
      return instance;
    }
    return createAgentReviewSkills();
  };
  const f10ResearchClient = typeof createF10Research === "function" && typeof fetchJsonWithPolicy === "function"
    ? createF10Research({
        fetchJson: (url, options, timeoutMs) => fetchJsonWithPolicy(url, options, { timeoutMs, maxResponseBytes: 4 * 1024 * 1024 })
      })
    : null;
  const tools = createStockAgentTools({
    search: query => searchSecurities(query),
    quote: security => getQuoteSnapshot(security, settingsForService()),
    profile: async (security, lifecycle) => {
      const { profiles, failed } = await loadAiStockProfiles([security], lifecycle);
      if (!profiles.length) throw new Error(failed.length ? `${failed[0]} 的日线没读到` : "日线没读到");
      return profiles[0];
    },
    dailyRows: async (security, limit, lifecycle) => (await lifecycle.track(() => getChart(security, "101", { limit }, { signal: lifecycle.signal })))?.rows || [],
    timeShare: (security, lifecycle) => getChart(security, "time", {}, { signal: lifecycle.signal }),
    announcements: code => stockAnnouncements(code),
    news: stock => getNewsFeed({ scope: "stock", currentStock: stock, limit: 12 }, settingsForService()),
    industry: async (code, lifecycle) => (await lifecycle.track(() => resolveStockIndustries([code], { signal: lifecycle.signal }))).get(code) || "",
    sectorDetail: name => analyzeSector({ name }, settingsForService()),
    fuyao: () => getFuyaoReviewData(),
    marketContext: value => marketFromEcology(value),
    score: (profile, market) => evaluateFramework(resolveFramework(readAiFramework()), profile, market),
    situationOf: profile => situationOf(profile),
    strategies: security => strategyHitsForStock(security),
    diagnosis: security => analyzeSecurity(security, settingsForService()),
    sectorBoard: () => getSectorStrengthBoard(settingsForService()),
    reviewSkill: (skill, args, lifecycle) => reviewSkillsFor(lifecycle).runSkill(skill, args, { signal: lifecycle?.signal }),
    indexCharts: () => Promise.all([["1.000001", "上证指数"], ["0.399001", "深证成指"], ["0.399006", "创业板指"], ["1.000300", "沪深300"], ["1.000985", "中证全指"]]
      .map(([secid, name]) => getReviewIndexChart(secid, { range: "3m", limit: 90 }).then(chart => ({ code: secid.slice(2), name, rows: chart?.rows || [] }), () => ({ code: secid.slice(2), name, rows: [] })))),
    etfMarket: () => getEtfMarket(),
    rssNews: (args, lifecycle) => rssFeeds().news({ ...args, signal: lifecycle?.signal }),
    fundamentals: (code, lifecycle) => getFundamentals(code, { signal: lifecycle?.signal }),
    ...(f10ResearchClient ? { f10Research: (code, lifecycle) => f10ResearchClient.load(code, { signal: lifecycle?.signal }) } : {}),
    ...(typeof getDayBigTrades === "function" ? { bigTrades: security => getDayBigTrades({ code: security.code }) } : {}),
    ...(typeof getStockTape === "function" ? { tape: security => getStockTape({ code: security.code }) } : {}),
    ...(typeof getMarketFundFlow === "function" ? { marketFundFlow: (args, lifecycle) => getMarketFundFlow({ scope: args?.scope || "industry", signal: lifecycle?.signal }) } : {}),
    globalMarkets: lifecycle => getGlobalMarkets({ signal: lifecycle?.signal }),
    globalNews: (args, lifecycle) => getGlobalNews({ hours: args?.hours, limit: args?.limit, signal: lifecycle?.signal }),
    marketNews: lifecycle => getNewsFeed({ scope: "all", limit: 80 }, settingsForService(), { signal: lifecycle?.signal }),
    myPortfolio: code => {
      const holdings = typeof loadStoredHoldings === "function"
        ? loadStoredHoldings()
        : (typeof readJson === "function" && typeof normalizeHoldings === "function"
          ? normalizeHoldings(readJson("holdings", [], typeof usableHoldings !== "undefined" ? usableHoldings : undefined))
          : []);
      const watchlist = typeof loadStoredWatchlist === "function"
        ? loadStoredWatchlist()
        : (typeof readJson === "function" && typeof normalizeWatchlist === "function"
          ? normalizeWatchlist(readJson("watchlist", [], typeof usableWatchlist !== "undefined" ? usableWatchlist : undefined))
          : []);
      const aiCustomStocks = typeof readAiCustomList === "function" ? readAiCustomList() : [];
      return { holdings, watchlist, aiCustomStocks, focusCode: String(code || "") };
    },
    myTContext: () => ({
      items: workspaceAgentSnapshot.tItems,
      updatedAt: workspaceAgentSnapshot.updatedAt
    }),
    myPlansAndNotes: () => ({
      plans: workspaceAgentSnapshot.plans,
      paperPositions: workspaceAgentSnapshot.paperPositions,
      notes: workspaceAgentSnapshot.notes
    }),
    myRecentReviews: count => {
      const reviews = aiService().recentMarketReviews("9999-99-99", count) || [];
      return {
        reviews: reviews.map(item => ({
          asOfDate: item.asOfDate,
          headline: item.headline,
          cyclePhase: item.cycle?.phase || "",
          softwareRegime: item.softwareRegime || "",
          ...(item.primaryCall ? { primaryCall: item.primaryCall } : {}),
          posture: item.nextDay?.posture || "",
          focus: item.nextDay?.focus || [],
          avoid: item.nextDay?.avoid || [],
          lookbackHitRatePct: item.lookbackHitRatePct ?? null,
          lookbackLessons: item.lookbackLessons || []
        }))
      };
    }
  });
  stockAgentInstance = createStockAgentService({
    // 推理模型（如 deepseek-reasoner、gemini 高推理档）读完一轮数据要想一两分钟以上，单次请求放宽到 4 分钟。
    clientFor: (config, lifecycle) => createAiClient({ getConfig: () => config, timeoutMs: 240_000, ...lifecycle }),
    resolveProfile: id => aiProfiles().resolve(String(id || "")),
    listProfiles: () => aiProfiles().list(),
    tools,
    multiPass: true,
    onEvent: emitAiStream,
    recordDecision: input => {
      const { normalizePlan, applyRiskReview, ACTION_LABEL, HORIZON_LABEL } = require("./decision-signals.cjs");
      const normalized = applyRiskReview(normalizePlan(input.rawPlan, { referencePrice: input.referencePrice }), input.riskReview);
      if (!normalized) return null;
      const saved = decisionSignals().record({ ...input, plan: normalized.plan, guardrail: normalized.guardrail, rawAction: normalized.rawAction });
      if (!saved) return null;
      const { signal } = saved;
      const isLimitWatch = signal.action === "watch"
        && !signal.guardrail
        && signal.entryHigh !== null
        && signal.stopLoss !== null
        && signal.stopLoss < (signal.entryLow ?? signal.entryHigh);
      return { id: signal.id, action: signal.action, actionLabel: isLimitWatch ? "等低吸" : ACTION_LABEL[signal.action], horizon: signal.horizon, horizonLabel: HORIZON_LABEL[signal.horizon],
        entryLow: signal.entryLow, entryHigh: signal.entryHigh, stopLoss: signal.stopLoss, targetPrice: signal.targetPrice, invalidation: signal.invalidation,
        ...(signal.reason ? { reason: signal.reason } : {}),
        ...(signal.meta?.rrRatio ? { rrRatio: signal.meta.rrRatio } : {}),
        watch: signal.watch, guardrail: signal.guardrail, expiresAt: signal.expiresAt, created: saved.created };
    },
    adviceReview: code => decisionSignals().review(code),
    store: { read: () => readJson("stock-agent", null, isAgentStore), write: value => writeJson("stock-agent", value, isAgentStore, true) }
  });
  return stockAgentInstance;
}

/** 行情是否在走：交易日 9:15–11:35、12:55–15:05（含集合竞价和收盘前后各留几分钟）。实时推送只在这段时间保持高频。 */
function marketStreamLive(nowMs = Date.now()) {
  const cn = new Date(nowMs + 8 * 3600_000);
  const minutes = cn.getUTCHours() * 60 + cn.getUTCMinutes();
  if (!((minutes >= 555 && minutes <= 695) || (minutes >= 775 && minutes <= 905))) return false;
  return require("./market-time-rules.cjs").tradingDateStatus(cn.toISOString().slice(0, 10)) !== false;
}

// 驾驶舱指数实时推送：页面订阅并每 10 秒续租，行情一变就经 market:index-tick 推给主窗口。
let indexStreamInstance = null;
function indexStream() {
  if (!indexStreamInstance) {
    const { createIndexStream, createFetchSse } = require("./index-stream.cjs");
    indexStreamInstance = createIndexStream({
      openSse: createFetchSse(),
      pollQuotes: ({ signal }) => pollIndexQuotes({ signal }),
      inSession: () => marketStreamLive(),
      emit: payload => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        const contents = mainWindow.webContents;
        if (contents && !contents.isDestroyed()) contents.send("market:index-tick", payload);
      },
      log: message => debugLog(message)
    });
  }
  return indexStreamInstance;
}

// 涨停封单实时推送：涨停池与个股页按 owner 订阅并续租，封单一变就经 market:seal-tick 推给主窗口。
let limitSealInstance = null;
function limitSealStream() {
  if (!limitSealInstance) {
    const { createLimitSealStream } = require("./limit-seal-stream.cjs");
    limitSealInstance = createLimitSealStream({
      readSeals: (input, options) => readLimitSeals(input, options),
      inSession: () => marketStreamLive(),
      isTradingDate: date => require("./market-time-rules.cjs").tradingDateStatus(date) !== false,
      emit: payload => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        const contents = mainWindow.webContents;
        if (contents && !contents.isDestroyed()) contents.send("market:seal-tick", payload);
      },
      log: message => debugLog(message)
    });
  }
  return limitSealInstance;
}

function emitAiStream(payload) {
  if (!payload || !mainWindow || mainWindow.isDestroyed()) return;
  const contents = mainWindow.webContents;
  if (!contents || contents.isDestroyed()) return;
  contents.send("ai:stream", payload);
}

let thsWebViewManager = null;
function thsWebView() {
  if (!thsWebViewManager) thsWebViewManager = createThsWebViewManager({
    WebContentsView, session, getWindow: () => mainWindow,
    openExternal: url => shell.openExternal(url),
    onError: error => debugLog(`ths-web external ${error?.message || error}`)
  });
  return thsWebViewManager;
}

function handleDefaultSessionDownload(event, item, webContents) {
  const url = typeof item?.getURL === "function" ? String(item.getURL() || "") : "";
  const isTrustedSender = Boolean(
    webContents && (webContents === trustedMainWebContents() || webContents === reviewWindows.getWebContents())
  );
  if (isTrustedSender && url.startsWith("blob:")) return;
  event?.preventDefault?.();
}

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  if (process.platform === "win32") {
    app.setAppUserModelId(app.isPackaged ? "com.tlyer666666.astockmonitor" : process.execPath);
  }
  if (process.platform === "darwin" && process.env.A_STOCK_E2E_HIDDEN === "1") {
    app.dock?.hide?.();
  }
  app.on("second-instance", () => {
    if (isQuitting || !app.isReady()) return;
    showOrCreateMainWindow();
  });

  app.whenReady().then(() => {
  debugLog("app ready");
  session?.defaultSession?.on?.("will-download", handleDefaultSessionDownload);
  if (keychainMigrationPending) {
    // 把钥匙串密文迁回本机加密（设置、AI 模型配置与备份密码）；下次启动起不再访问钥匙串。
    try {
      loadStoredSettings(); readAiProfileStore(); readMigratedBackupConfig();
      const userDataDir = app.getPath("userData");
      if (!hasPendingKeychainCiphertext(userDataDir)) writeKeychainMigratedMarker(userDataDir);
      debugLog("keychain secrets moved back to local storage");
    }
    catch (error) { runtimeErrorLog("keychain-migration", error); }
  }
  configureFuyao({ getApiKey: () => settingsForService().fuyaoApiKey });
  startAlertRulesSchedule();
  nativeTheme.on("updated", updateWindowChrome);
  if (process.platform === "win32") createTray();
  registerAllIpc({
    handleTrustedIpc,
    app,
    fs,
    dialog,
    shell,
    powerMonitor,
    BrowserWindow,
    getMainWindow: () => mainWindow,
    trustedMainWebContents,
    trustedAnyRendererTarget,
    runtimeErrorLog,
    serviceRequestId,
    serviceRequestRuntime,
    prepareSingleBacktestRequest,
    readJson,
    readJsonHot,
    writeJson,
    writeJsonHot,
    flushHotWrites,
    clearHotMirrors,
    clearAiProfileCache: () => { readAiProfileStore.cached = undefined; },
    jsonPath,
    backupJsonPath,
    normalizeWatchlist,
    normalizeHoldings,
    normalizeHoldingsForSave,
    usableWatchlist,
    usableHoldings,
    getCorruptedOnLoad,
    publicSettings,
    loadStoredSettings,
    settingsForService,
    normalizeSettings,
    writeSettings,
    resolveStoredSecret,
    resolveTestSecret,
    encryptSecret,
    decryptSecret,
    isSettingsRecord,
    isCustomStrategyStore,
    isAiProfileStore,
    isAiFrameworkState,
    isAiCustomList,
    isAiStore,
    isAgentStore,
    createBackupService,
    readMigratedBackupConfig,
    getStorageSummary: computeStorageSummary,
    cleanupStorageCache,
    customStrategiesForScan,
    customStrategyStore,
    kvGet: key => localKvStore().get(key),
    kvSet: (key, value) => {
      if (restoredProfilePendingRestart || isQuitting || restoreCommitting) return false;
      return localKvStore().set(key, value);
    },
    localKvMirror: {
      keys: () => localKvStore().keys(),
      entries: prefix => localKvStore().entries(prefix),
      get: key => localKvStore().get(key),
      set: (key, value) => localKvStore().set(key, value),
      remove: key => localKvStore().remove(key),
      replaceKeys: (entries, removeKeys) => localKvStore().replaceKeys(entries, removeKeys)
    },
    isSecretLocked: () => secretStorage().isLocked(),
    getMasterPasswordStatus: () => secretStorage().status(),
    setMasterPassword: async input => {
      if (!input || typeof input !== "object" || typeof input.newPassword !== "string" || (input.currentPassword !== undefined && typeof input.currentPassword !== "string")) {
        throw Object.assign(new TypeError("主密码设置参数无效"), { code: "INVALID_IPC_PAYLOAD" });
      }
      const status = await secretStorage().setMasterPassword(input.newPassword, input.currentPassword || "");
      loadStoredSettings.cached = undefined;
      settingsForService.cached = undefined;
      readAiProfileStore.cached = undefined;
      return status;
    },
    unlockMasterPassword: async input => {
      const password = typeof input === "string" ? input : (input && typeof input === "object" && typeof input.password === "string" ? input.password : null);
      if (password === null) throw Object.assign(new TypeError("主密码解锁参数无效"), { code: "INVALID_IPC_PAYLOAD" });
      const status = await secretStorage().unlockMasterPassword(password);
      loadStoredSettings.cached = undefined;
      settingsForService.cached = undefined;
      readAiProfileStore.cached = undefined;
      try { resetMarketSourceHealth(); } catch { /* ignore */ }
      try { resetNewsCache(); } catch { /* ignore */ }
      try { resetProfessionalReviewCache(); } catch { /* ignore */ }
      return status;
    },
    clearMasterPassword: async input => {
      const currentPassword = typeof input === "string" ? input : (input && typeof input === "object" && typeof input.currentPassword === "string" ? input.currentPassword : null);
      if (currentPassword === null) throw Object.assign(new TypeError("主密码清除参数无效"), { code: "INVALID_IPC_PAYLOAD" });
      const status = await secretStorage().clearMasterPassword(currentPassword);
      loadStoredSettings.cached = undefined;
      settingsForService.cached = undefined;
      readAiProfileStore.cached = undefined;
      return status;
    },
    setAppZoomFactor,
    resetNewsCache,
    resetProfessionalReviewCache,
    applyWindowTheme,
    getThemeMode: () => themeMode,
    reviewWindows,
    closeReviewWindow: () => reviewWindows.closeWindow(),
    setRestoreInProgress: active => { restoreInProgress = Boolean(active); },
    setRestoreCommitting: active => { restoreCommitting = Boolean(active); },
    isSameOriginUrl,
    trackAbortableRequest,
    showSystemNotification,
    intervalReminders,
    noteWatcher,
    redactRuntimeText,
    testProvider,
    normalizeExternalHttpsUrl,
    getRestoredProfilePendingRestart: () => restoredProfilePendingRestart,
    setRestoredProfilePendingRestart: value => {
      restoredProfilePendingRestart = Boolean(value);
      if (restoredProfilePendingRestart) clearKeychainMigratedMarker(app.getPath("userData"));
    },
    setTrendScanOwner: owner => { trendScanOwner = owner; },
    setWorkspaceAgentSnapshot: snapshot => { workspaceAgentSnapshot = snapshot; },
    searchSecurities,
    analyzeSecurity,
    getQuoteSnapshot,
    getMarketSourceHealth,
    resetMarketSourceHealth,
    getConvertibleBonds,
    getEtfMarket,
    getIndexBoard,
    getMarketAnomalies,
    getStockTape,
    getStockPeers,
    getDayBigTrades,
    getHotSectorBoards,
    getHotStocks,
    getMarketBreadth,
    getMarketFundFlow,
    subscribeIndexStream: options => indexStream().subscribe({ active: options?.active !== false }),
    subscribeLimitSeals: input => limitSealStream().subscribe(input),
    alertRules,
    getEtfRotation,
    screenFactors,
    resolveStockIndustries,
    getBatchQuotes,
    getFuyaoReviewData,
    getDataFederation,
    getChart,
    discoverLimitUps,
    discoverRecentLimitUps,
    getPreviousLimitUpFailedBoardSnapshot,
    thsWebView,
    getSectorClassifications,
    getSectorCatalog,
    getSectorQuotes,
    getSectorDetail,
    cancelSectorRequest,
    getLimitUpSectorBoard,
    getSectorStrengthBoard,
    getSectorLimitUpCount,
    searchSectors,
    getConceptChain,
    analyzeSector,
    scanStrategySignals,
    strategyLeaderboard,
    getStrategyLeaderboardProgress,
    getDailyBarCoverage: async () => (
      typeof dailyBarStore?.getCoverageQuickAsync === "function"
        ? await dailyBarStore.getCoverageQuickAsync()
        : (typeof dailyBarStore?.getCoverageSummaryAsync === "function"
          ? await dailyBarStore.getCoverageSummaryAsync()
          : (dailyBarStore?.getCoverageSummary?.() || null))
    ),
    loadStoredWatchlist,
    loadStoredHoldings,
    cancelServiceJob: request => {
      const cancelledService = cancelServiceJob(request);
      const cancelledTracked = cancelAbortableRequest(request);
      return Boolean(cancelledService || cancelledTracked);
    },
    getStrategyDefinitions,
    evaluateTrendResearch,
    checkTrendExecution,
    trendScreener,
    runBacktest,
    runPortfolioBacktest,
    aiPayload,
    aiService,
    aiProfiles,
    stockAgent,
    decisionSignals,
    rssFeeds,
    AI_CUSTOM_MAX,
    loadAiStockProfiles,
    latestDate,
    readAiCustomList,
    normalizeAiCustomItem,
    normalizeAiCustomItems,
    readAiFramework,
    normalizeFrameworkState,
    normalizeCustom,
    frameworkCatalog,
    sameOrigin,
    getProfessionalReview,
    getGlobalMarkets,
    buildNewsImpactPromptInput,
    getNewsFeed,
    createReviewSkills,
    situationOf,
    emitAiStream
  });

  if (!focusMainWindow()) createWindow();
  app.on("activate", () => {
    showOrCreateMainWindow();
  });
  }).catch((error) => {
    runtimeErrorLog("whenReady", error);
    app.quit();
  });
}

const finishShutdown = createShutdownGate({
  cleanup: async () => {
    const results = await Promise.allSettled([
      Promise.resolve().then(shutdownServiceResources),
      Promise.resolve().then(shutdownThsTokenManager),
      Promise.resolve().then(() => aiServiceInstance?.shutdown()),
      Promise.resolve().then(() => stockAgentInstance?.shutdown())
    ]);
    for (const result of results) if (result.status === "rejected") runtimeErrorLog("shutdown-resource", result.reason);
    // 在各服务（含 AI 选股/问股）全部收尾并触发完最后一次写入后，再排空热存储的异步写队列：
    // 否则退出前或收尾阶段刚入队的写入会在 app.quit() 时丢失。shutdown-gate 的超时兜底保证不会卡死退出。
    try { await flushHotWrites(); } catch (error) { runtimeErrorLog("shutdown-drain-writes", error); }
    try {
      localKvStoreInstance?.close?.();
    } catch (error) {
      runtimeErrorLog("shutdown-resource", error);
    }
    try { await runtimeErrorLog.flush?.(); } catch { /* best-effort diagnostics drain */ }
  },
  complete: () => app.quit(),
  onError: error => runtimeErrorLog("shutdown-cleanup", error)
});

app.on("before-quit", (event) => {
  isQuitting = true;
  for (const owner of [...activeRequestControllers.keys()]) {
    cancelAbortableOwner(owner);
  }
  activeNotifications.clear();
  cancelRendererRecovery();
  trendScanOwner = undefined;
  trendScreener.cancel();
  indexStreamInstance?.shutdown();
  limitSealInstance?.shutdown();
  if (alertRulesTimer) { clearInterval(alertRulesTimer); alertRulesTimer = null; }
  if (alertRulesStartTimer) { clearTimeout(alertRulesStartTimer); alertRulesStartTimer = null; }
  alertRulesAbortController.abort(createCancelError());
  dailyBarStore?.shutdown?.();
  noteWatcherInstance?.stop();
  intervalReminders.stop();
  Promise.resolve(finishShutdown(event)).catch(error => runtimeErrorLog("shutdown-complete", error));
});

app.on("will-quit", () => {
  try {
    localKvStoreInstance?.close?.();
  } catch (error) {
    runtimeErrorLog("shutdown-resource", error);
  }
  destroyTray();
});

app.on("window-all-closed", () => {
  if (process.platform === "darwin") {
    debugLog("all windows closed; macOS application remains available from Dock");
    return;
  }
  if (process.platform !== "win32" || !tray || tray.isDestroyed()) {
    debugLog("all windows closed; quitting application");
    app.quit();
    return;
  }
  debugLog("all windows closed; tray process remains active");
});
