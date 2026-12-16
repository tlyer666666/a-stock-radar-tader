"use strict";

function registerWorkspaceIpc({
  handleTrustedIpc,
  app,
  fs,
  dialog,
  shell,
  powerMonitor,
  BrowserWindow,
  getMainWindow,
  trustedMainWebContents,
  trustedAnyRendererTarget,
  runtimeErrorLog = () => {},
  readJson,
  writeJson,
  flushHotWrites = async () => {},
  clearHotMirrors = () => {},
  clearAiProfileCache = () => {},
  jsonPath,
  backupJsonPath,
  normalizeWatchlist,
  normalizeHoldings,
  normalizeHoldingsForSave = normalizeHoldings,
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
  getStorageSummary,
  cleanupStorageCache = async () => ({ ok: false, message: "未启用缓存清理" }),
  kvGet = () => null,
  kvSet = () => false,
  localKvMirror = null,
  getMasterPasswordStatus = () => ({ enabled: false, locked: false }),
  isSecretLocked = () => Boolean(getMasterPasswordStatus?.()?.locked),
  setMasterPassword = async () => { throw new Error("未启用主密码模块"); },
  unlockMasterPassword = async () => { throw new Error("未启用主密码模块"); },
  clearMasterPassword = async () => { throw new Error("未启用主密码模块"); },
  setAppZoomFactor = factor => ({ factor }),
  resetMarketSourceHealth = () => {},
  resetNewsCache,
  resetProfessionalReviewCache,
  applyWindowTheme,
  reviewWindows,
  closeReviewWindow = () => reviewWindows?.closeWindow?.(),
  showSystemNotification,
  intervalReminders,
  noteWatcher,
  redactRuntimeText,
  testProvider,
  normalizeExternalHttpsUrl,
  getRestoredProfilePendingRestart,
  setRestoredProfilePendingRestart,
  setRestoreInProgress = () => {},
  setRestoreCommitting = () => {},
  loadStoredWatchlist = null,
  loadStoredHoldings = null,
  sameOrigin,
  isSameOriginUrl
}) {
  handleTrustedIpc("watchlist:get", () => (
    typeof loadStoredWatchlist === "function" ? loadStoredWatchlist() : normalizeWatchlist(readJson("watchlist", [], usableWatchlist))
  ));
  handleTrustedIpc("watchlist:save", (_, items) => {
    if (!Array.isArray(items)) throw Object.assign(new TypeError("观察池保存参数必须为数组"), { code: "INVALID_IPC_PAYLOAD" });
    if (!usableWatchlist(items)) throw Object.assign(new Error("自选列表没有有效股票"), { code: "INVALID_IPC_PAYLOAD" });
    return writeJson("watchlist", normalizeWatchlist(items), usableWatchlist);
  });
  handleTrustedIpc("holdings:get", () => (
    typeof loadStoredHoldings === "function" ? loadStoredHoldings() : normalizeHoldings(readJson("holdings", [], usableHoldings))
  ));
  handleTrustedIpc("diagnostics:corrupted-on-load", () => getCorruptedOnLoad());
  const rendererErrorTimestamps = [];
  const RENDERER_ERROR_WINDOW_MS = 60_000;
  const RENDERER_ERROR_MAX_PER_WINDOW = 20;
  const reportRendererErrorHandler = (_, input) => {
    const nowMs = Date.now();
    while (rendererErrorTimestamps.length && nowMs - rendererErrorTimestamps[0] >= RENDERER_ERROR_WINDOW_MS) {
      rendererErrorTimestamps.shift();
    }
    if (rendererErrorTimestamps.length >= RENDERER_ERROR_MAX_PER_WINDOW) {
      return { ok: true, throttled: true };
    }
    rendererErrorTimestamps.push(nowMs);
    const payload = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const redact = typeof redactRuntimeText === "function" ? redactRuntimeText : (v => String(v ?? ""));
    const source = redact(String(payload.source || "renderer")).replace(/[\r\n]+/g, " ").slice(0, 120);
    const message = redact(String(payload.message || "Unknown renderer error")).slice(0, 2000);
    const stack = typeof payload.stack === "string" && payload.stack.trim() ? redact(payload.stack).slice(0, 8000) : "";
    const componentStack = typeof payload.componentStack === "string" && payload.componentStack.trim()
      ? redact(payload.componentStack).slice(0, 4000)
      : "";
    const err = new Error(message);
    if (stack || componentStack) {
      err.stack = [stack || `Error: ${message}`, componentStack ? `ComponentStack:\n${componentStack}` : ""].filter(Boolean).join("\n");
    }
    runtimeErrorLog("renderer-error", err, source);
    return { ok: true };
  };
  handleTrustedIpc("diagnostics:report-renderer-error", reportRendererErrorHandler, typeof trustedAnyRendererTarget === "function" ? trustedAnyRendererTarget : undefined);
  handleTrustedIpc("holdings:save", (_, items) => {
    if (!Array.isArray(items)) throw Object.assign(new TypeError("持仓保存参数必须为数组"), { code: "INVALID_IPC_PAYLOAD" });
    if (!usableHoldings(items)) throw Object.assign(new Error("持仓列表没有有效股票"), { code: "INVALID_IPC_PAYLOAD" });
    return writeJson("holdings", normalizeHoldingsForSave(items), usableHoldings);
  });
  handleTrustedIpc("settings:get", () => publicSettings());
  handleTrustedIpc("settings:save", (_, next) => {
    const input = next && typeof next === "object" && !Array.isArray(next) ? next : {};
    const previous = loadStoredSettings();
    const secretLocked = typeof isSecretLocked === "function" ? isSecretLocked : () => false;
    const nextAiBaseUrl = typeof input.aiBaseUrl === "string"
      ? input.aiBaseUrl.trim().slice(0, 300)
      : (previous.aiBaseUrl || "");
    const keepSavedAiKey = typeof input.aiApiKey !== "string" || /^•+$/.test(input.aiApiKey.trim());
    const originMatches = typeof isSameOriginUrl === "function"
      ? isSameOriginUrl(previous.aiBaseUrl, nextAiBaseUrl)
      : (typeof sameOrigin === "function" ? sameOrigin(previous.aiBaseUrl, nextAiBaseUrl) : false);
    if (
      previous.aiApiKey
      && keepSavedAiKey
      && nextAiBaseUrl !== (previous.aiBaseUrl || "")
      && !originMatches
    ) {
      throw Object.assign(new TypeError("更换了接口地址的域名，请重新填写这个平台的 API Key"), { code: "INVALID_AI_PROFILE", field: "apiKey" });
    }
    const refreshToken = resolveStoredSecret(input.refreshToken, previous.refreshToken, encryptSecret, secretLocked);
    const tushareToken = resolveStoredSecret(input.tushareToken, previous.tushareToken, encryptSecret, secretLocked);
    const fuyaoApiKey = resolveStoredSecret(input.fuyaoApiKey, previous.fuyaoApiKey, encryptSecret, secretLocked);
    const aiApiKey = resolveStoredSecret(input.aiApiKey, previous.aiApiKey, encryptSecret, secretLocked);
    const secretsChanged = refreshToken !== previous.refreshToken
      || tushareToken !== previous.tushareToken
      || fuyaoApiKey !== previous.fuyaoApiKey
      || aiApiKey !== previous.aiApiKey;
    const saved = writeSettings(
      normalizeSettings({ ...previous, ...input, refreshToken, tushareToken, fuyaoApiKey, aiApiKey }),
      secretsChanged
    );
    loadStoredSettings.cached = saved;
    settingsForService.cached = undefined;
    if (secretsChanged && typeof resetMarketSourceHealth === "function") resetMarketSourceHealth();
    resetNewsCache();
    resetProfessionalReviewCache();
    reviewWindows.broadcastTheme(applyWindowTheme(saved.theme));
    return publicSettings();
  });
  handleTrustedIpc("app:set-theme", (_, theme) => {
    reviewWindows.broadcastTheme(applyWindowTheme(theme));
  });
  handleTrustedIpc("app:set-zoom", (_, factor) => setAppZoomFactor(factor));
  handleTrustedIpc("storage:kv-get", (_, key) => kvGet(key));
  handleTrustedIpc("storage:kv-set", (_, input) => {
    if (getRestoredProfilePendingRestart() || restoreCommitting) return false;
    return kvSet(input?.key, input?.value);
  });
  handleTrustedIpc("storage:cleanup", (_, input) => cleanupStorageCache(input));
  handleTrustedIpc("security:master-status", () => getMasterPasswordStatus());
  handleTrustedIpc("security:master-set", (_, input) => setMasterPassword(input));
  handleTrustedIpc("security:master-unlock", (_, input) => unlockMasterPassword(input));
  handleTrustedIpc("security:master-clear", (_, input) => clearMasterPassword(input));
  handleTrustedIpc("app:window-control", (event, action) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || window.isDestroyed()) return { ok: false, maximized: false };
    if (action === "minimize") {
      window.minimize();
    } else if (action === "toggle-maximize") {
      if (window.isMaximized()) window.unmaximize();
      else window.maximize();
    } else if (action === "close") {
      window.close();
      return { ok: true, maximized: false };
    } else {
      throw new Error("不支持的窗口操作");
    }
    return { ok: true, maximized: window.isMaximized() };
  });

  const backupValidators = {
    settings: isSettingsRecord, watchlist: usableWatchlist, holdings: usableHoldings, "custom-strategies": isCustomStrategyStore,
    "ai-profiles": isAiProfileStore, "ai-framework": isAiFrameworkState, "ai-custom-stocks": isAiCustomList, "ai-selection": isAiStore, "stock-agent": isAgentStore,
    "decision-signals": require("../decision-signals.cjs").isSignalStore, "alert-rules": require("../alert-rules.cjs").isAlertStore, "rss-feeds": require("../rss-feeds.cjs").isFeedStore,
    "daily-plan-journal": require("../daily-plan-journal.cjs").isDailyPlanJournalStore
  };
  const backup = createBackupService({
    readStore: name => readJson(name, null, backupValidators[name]),
    writeStore: (name, value) => {
      if (!backupValidators[name](value)) throw Object.assign(new Error(`备份里的「${name}」数据格式不对，已跳过恢复`), { code: "BACKUP_INVALID" });
      writeJson(name, value, backupValidators[name], true, { allowDuringRestoreCommit: true });
    },
    validateStore: (name, value) => Boolean(backupValidators[name]?.(value)),
    removeStore: name => {
      for (const file of [jsonPath(name), backupJsonPath(name)]) {
        try { fs.unlinkSync(file); } catch (error) { if (error?.code !== "ENOENT") throw error; }
      }
    },
    readConfig: () => readMigratedBackupConfig(),
    writeConfig: value => writeJson("backup-config", value, isSettingsRecord, true),
    encryptSecret, decryptSecret, isSecretLocked, appVersion: app.getVersion(),
    ...(localKvMirror ? { localMirror: localKvMirror } : {})
  });
  const backupStatus = async () => {
    const base = typeof backup.statusAsync === "function" ? await backup.statusAsync() : backup.status();
    let storageSummary = base?.storageSummary;
    if (!storageSummary && typeof getStorageSummary === "function") {
      try {
        const raw = await getStorageSummary();
        if (raw && typeof raw === "object" && !Array.isArray(raw)) {
          storageSummary = {
            userDataBytes: Math.max(0, Math.trunc(Number(raw.userDataBytes) || 0)),
            dailyBarsBytes: Math.max(0, Math.trunc(Number(raw.dailyBarsBytes) || 0)),
            dailyBarsCount: Math.max(0, Math.trunc(Number(raw.dailyBarsCount) || 0)),
            webCacheBytes: Math.max(0, Math.trunc(Number(raw.webCacheBytes) || 0))
          };
        }
      } catch {
        storageSummary = undefined;
      }
    }
    return {
      ...base,
      ...(storageSummary ? { storageSummary } : {}),
      suggestions: backup.suggestions()
    };
  };
  const backupLocal = input => {
    const value = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const local = {};
    let bytes = 0;
    for (const [key, item] of Object.entries(value)) {
      if (typeof item !== "string" || key.length > 120) continue;
      bytes += key.length + item.length;
      if (bytes > 48 * 1024 * 1024) throw Object.assign(new Error("本地数据过大，无法备份"), { code: "BACKUP_TOO_LARGE" });
      local[key] = item;
    }
    return local;
  };
  handleTrustedIpc("backup:status", () => backupStatus());
  handleTrustedIpc("backup:choose-folder", async () => {
    const result = await dialog.showOpenDialog(getMainWindow(), { title: "选择备份文件夹（选网盘的同步文件夹会自动上传到网盘）", properties: ["openDirectory", "createDirectory"] });
    if (result.canceled || !result.filePaths?.[0]) return backupStatus();
    backup.configure({ folder: result.filePaths[0] });
    return backupStatus();
  });
  handleTrustedIpc("backup:configure", (_, input) => {
    const patch = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const next = {};
    if (typeof patch.suggestedFolder === "string") {
      const hit = backup.suggestions().find(item => item.path === patch.suggestedFolder);
      if (!hit) throw Object.assign(new Error("这个文件夹不在推荐列表里，请用「选择文件夹」"), { code: "BACKUP_FOLDER" });
      next.folder = hit.path;
    }
    if (typeof patch.auto === "boolean") next.auto = patch.auto;
    if (typeof patch.allowPlaintextCloud === "boolean") next.allowPlaintextCloud = patch.allowPlaintextCloud;
    if (typeof patch.keep === "number" || (typeof patch.keep === "string" && patch.keep.trim() !== "")) next.keep = patch.keep;
    if (typeof patch.password === "string") next.password = patch.password;
    backup.configure(next);
    return backupStatus();
  });

  let stagedRestore = null;
  let restoreExpiry;
  let clearStagedSenderListeners = null;
  let backupRunning = false;
  let backupInFlightPromise = null;
  let restorePreparing = false;
  let restoreCommitting = false;
  const restoreBusy = () => Object.assign(new Error("正在备份或恢复数据，请稍后再试"), { code: "BACKUP_BUSY" });
  handleTrustedIpc("backup:run", async (_, local, options) => {
    const reason = options && options.reason === "auto" ? "auto" : "manual";
    if (restorePreparing || stagedRestore || restoreCommitting || getRestoredProfilePendingRestart()) throw restoreBusy();
    if (backupRunning) {
      if (reason === "auto" && backupInFlightPromise) return await backupInFlightPromise;
      throw restoreBusy();
    }
    backupRunning = true;
    const task = (async () => {
      await flushHotWrites();
      if (restorePreparing || stagedRestore || restoreCommitting || getRestoredProfilePendingRestart()) throw restoreBusy();
      const res = await backup.run(backupLocal(local), { reason });
      return { ...res, status: await backupStatus() };
    })();
    backupInFlightPromise = task;
    try {
      return await task;
    } finally {
      if (backupInFlightPromise === task) backupInFlightPromise = null;
      backupRunning = false;
    }
  });
  handleTrustedIpc("backup:inspect", (_, name, password) => backup.inspect(String(name || ""), typeof password === "string" ? password : ""));
  const clearStagedRestore = () => {
    clearTimeout(restoreExpiry);
    restoreExpiry = undefined;
    if (typeof clearStagedSenderListeners === "function") {
      const detach = clearStagedSenderListeners;
      clearStagedSenderListeners = null;
      try { detach(); } catch { /* sender may already be destroyed */ }
    }
    stagedRestore = null;
    setRestoreInProgress(false);
  };
  const bindStagedSenderCleanup = sender => {
    if (!sender || typeof sender.once !== "function" || typeof sender.removeListener !== "function") return null;
    const onSenderLost = () => clearStagedRestore();
    const onNavigation = (details, _url, legacySameDocument, legacyMainFrame) => {
      const isMainFrame = typeof details?.isMainFrame === "boolean" ? details.isMainFrame : legacyMainFrame;
      const isSameDocument = typeof details?.isSameDocument === "boolean" ? details.isSameDocument : legacySameDocument;
      if (isMainFrame !== false && isSameDocument !== true) clearStagedRestore();
    };
    sender.once("destroyed", onSenderLost);
    sender.once("render-process-gone", onSenderLost);
    if (typeof sender.on === "function") sender.on("did-start-navigation", onNavigation);
    return () => {
      sender.removeListener("destroyed", onSenderLost);
      sender.removeListener("render-process-gone", onSenderLost);
      sender.removeListener("did-start-navigation", onNavigation);
    };
  };
  handleTrustedIpc("backup:prepare-restore", async (event, name, password) => {
    if (backupRunning || restorePreparing || stagedRestore || restoreCommitting || getRestoredProfilePendingRestart()) throw restoreBusy();
    restorePreparing = true;
    setRestoreInProgress(true);
    let senderLostDuringPrepare = false;
    const sender = event?.sender;
    const onPreparingSenderLost = () => { senderLostDuringPrepare = true; };
    const onPreparingNavigation = (details, _url, legacySameDocument, legacyMainFrame) => {
      const isMainFrame = typeof details?.isMainFrame === "boolean" ? details.isMainFrame : legacyMainFrame;
      const isSameDocument = typeof details?.isSameDocument === "boolean" ? details.isSameDocument : legacySameDocument;
      if (isMainFrame !== false && isSameDocument !== true) senderLostDuringPrepare = true;
    };
    if (sender && typeof sender.once === "function" && typeof sender.removeListener === "function") {
      sender.once("destroyed", onPreparingSenderLost);
      sender.once("render-process-gone", onPreparingSenderLost);
      if (typeof sender.on === "function") sender.on("did-start-navigation", onPreparingNavigation);
    }
    const detachPreparingListeners = () => {
      if (!sender || typeof sender.removeListener !== "function") return;
      sender.removeListener("destroyed", onPreparingSenderLost);
      sender.removeListener("render-process-gone", onPreparingSenderLost);
      sender.removeListener("did-start-navigation", onPreparingNavigation);
    };
    try {
      closeReviewWindow?.();
      const snapshot = await backup.prepareRestore(String(name || ""), typeof password === "string" ? password : "");
      detachPreparingListeners();
      if (senderLostDuringPrepare || (typeof sender?.isDestroyed === "function" && sender.isDestroyed())) {
        setRestoreInProgress(false);
        throw Object.assign(new Error("窗口已刷新或关闭，恢复准备已取消"), { code: "BACKUP_EXPIRED" });
      }
      const token = require("node:crypto").randomUUID();
      clearTimeout(restoreExpiry);
      if (typeof clearStagedSenderListeners === "function") {
        try { clearStagedSenderListeners(); } catch { /* ignore */ }
        clearStagedSenderListeners = null;
      }
      stagedRestore = { token, owner: event.sender.id, snapshot };
      clearStagedSenderListeners = bindStagedSenderCleanup(event.sender);
      restoreExpiry = setTimeout(clearStagedRestore, 60_000);
      restoreExpiry.unref?.();
      return { token, local: snapshot.local };
    } catch (error) {
      detachPreparingListeners();
      if (!stagedRestore) setRestoreInProgress(false);
      throw error;
    } finally {
      restorePreparing = false;
    }
  });
  handleTrustedIpc("backup:cancel-restore", (event, token) => {
    if (stagedRestore?.owner === event.sender.id && stagedRestore.token === token) clearStagedRestore();
  });
  handleTrustedIpc("backup:restore", async (event, token) => {
    if (!stagedRestore || stagedRestore.token !== token || stagedRestore.owner !== event.sender.id) {
      throw Object.assign(new Error("恢复准备已失效，请重新选择备份"), { code: "BACKUP_EXPIRED" });
    }
    if (backupRunning || restorePreparing || restoreCommitting || getRestoredProfilePendingRestart()) throw restoreBusy();
    // 调用方必须是受信主窗口：校验放在丢弃暂存快照和任何副作用之前，失败时暂存的恢复仍可重试。
    if (trustedMainWebContents() !== event.sender) throw Object.assign(new Error("只有主窗口可以执行恢复"), { code: "BACKUP_UNTRUSTED" });
    const { snapshot } = stagedRestore;
    clearStagedRestore();
    restoreCommitting = true;
    setRestoreCommitting(true);
    setRestoreInProgress(true);
    try {
      closeReviewWindow?.();
      await event.sender.session.flushStorageData();
      if (trustedMainWebContents() !== event.sender) throw restoreBusy();
      closeReviewWindow?.();
      await flushHotWrites();
      clearHotMirrors();
      await backup.applyRestore(snapshot);
      loadStoredSettings.cached = undefined;
      settingsForService.cached = undefined;
      clearAiProfileCache();
      setRestoredProfilePendingRestart(true);
      setTimeout(() => { app.relaunch(); app.quit(); }, 200);
      return { ok: true };
    } finally {
      restoreCommitting = false;
      setRestoreCommitting(false);
      setRestoreInProgress(getRestoredProfilePendingRestart());
    }
  });

  handleTrustedIpc("app:notify", (_, input) => showSystemNotification(input));
  handleTrustedIpc("notes:interval-sync", (_, input) => intervalReminders.sync(input));
  powerMonitor.on("resume", intervalReminders.tick);
  handleTrustedIpc("notes:watch-sync", (_, input) => {
    const value = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const result = noteWatcher().sync({ items: Array.isArray(value.items) ? value.items.slice(0, 60) : [], systemNotify: value.systemNotify !== false });
    return result?.error ? { ...result, error: redactRuntimeText(result.error) } : result;
  });
  handleTrustedIpc("settings:test-provider", async (_, next) => {
    const input = next && typeof next === "object" && !Array.isArray(next) ? next : {};
    const saved = settingsForService();
    const merged = settingsForService({
      ...input,
      refreshToken: resolveTestSecret(input.refreshToken, saved.refreshToken),
      tushareToken: resolveTestSecret(input.tushareToken, saved.tushareToken),
      fuyaoApiKey: resolveTestSecret(input.fuyaoApiKey, saved.fuyaoApiKey)
    });
    const res = await testProvider(merged);
    if (!res || typeof res !== "object") return res;
    return {
      ...res,
      ...(typeof res.message === "string" ? { message: redactRuntimeText(res.message) } : {}),
      ...(Array.isArray(res.lanes)
        ? { lanes: res.lanes.map(lane => (lane && typeof lane.message === "string" ? { ...lane, message: redactRuntimeText(lane.message) } : lane)) }
        : {})
    };
  });
  const externalOpenTimestamps = [];
  const EXTERNAL_OPEN_WINDOW_MS = 10_000;
  const EXTERNAL_OPEN_MAX_PER_WINDOW = 5;
  handleTrustedIpc("shell:open-external", (_, url) => {
    const safeUrl = normalizeExternalHttpsUrl(url);
    if (!safeUrl) throw new Error("仅允许打开不含账号凭据的 HTTPS 链接");
    const nowMs = Date.now();
    while (externalOpenTimestamps.length && nowMs - externalOpenTimestamps[0] >= EXTERNAL_OPEN_WINDOW_MS) {
      externalOpenTimestamps.shift();
    }
    if (externalOpenTimestamps.length >= EXTERNAL_OPEN_MAX_PER_WINDOW) {
      throw Object.assign(new Error("打开外部链接过于频繁，请稍后再试"), { code: "RATE_LIMITED" });
    }
    externalOpenTimestamps.push(nowMs);
    return shell.openExternal(safeUrl);
  });
  handleTrustedIpc("app:version", () => app.getVersion());
}

module.exports = { registerWorkspaceIpc };
