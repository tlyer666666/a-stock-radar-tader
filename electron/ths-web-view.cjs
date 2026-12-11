"use strict";

/**
 * 「沪深港通」板块：把同花顺数据中心的沪深港通网页原样嵌进主窗口。
 *
 * - 网页跑在独立的持久会话（persist:ths-web）里，和软件自身的会话、Cookie 完全分开；
 *   用户在这里自己登录同花顺账号，登录状态保存在本机，软件不读取、不保存账号密码或 Cookie。
 * - 只允许同花顺自家域名在这个视图里打开；其他链接交给系统浏览器（仅 https）。
 * - 不注入任何脚本、不开 Node、沙箱运行；网页申请的权限（摄像头、通知等）一律拒绝。
 * - 视图位置由渲染进程按占位区域上报（CSS 像素），这里按主窗口缩放换算后贴到主窗口上。
 */
const { normalizeExternalHttpsUrl } = require("./security-policy.cjs");
const { isBseAshareCode } = require("./price-limit-rules.cjs");
// price-limit-rules 不导出 isAStockCode；此前从它解构的分支恒为 undefined，实际一直走下面这份判定。
const isAStockCode = (code = "") => {
  const value = String(code).trim();
  return /^(?:00[0-3]|30[012]|60[0135]|68[89])\d{3}$/.test(value) || isBseAshareCode(value);
};
const guardedPartitions = new WeakSet();
const THS_WEB_PARTITION = "persist:ths-web";
const PAGES = Object.freeze({
  hsgt: "https://data.10jqka.com.cn/hgt/hgtb/",
  login: "https://upass.10jqka.com.cn/login?redir=" + encodeURIComponent("https://data.10jqka.com.cn/hgt/hgtb/")
});
const ALLOWED_HOST_SUFFIXES = ["10jqka.com.cn", "thsi.cn", "10jqka.com", "hexin.cn"];
const MAX_CRASH_COUNT = 3;
const MIN_ZOOM_FACTOR = 0.5;
const MAX_ZOOM_FACTOR = 2.5;
const EXTERNAL_OPEN_COOLDOWN_MS = 2000;
const ALLOWED_COMMANDS = new Set(["home", "login", "reload", "back", "external", "logout"]);

function normalizeZoomFactor(factor) {
  const numeric = Number(factor);
  if (!Number.isFinite(numeric)) return null;
  return Math.max(MIN_ZOOM_FACTOR, Math.min(MAX_ZOOM_FACTOR, Math.round(numeric * 100) / 100));
}

function allowedThsUrl(value) {
  try {
    const url = new URL(String(value || ""));
    if (url.protocol !== "https:" || url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
    return ALLOWED_HOST_SUFFIXES.some(suffix => host === suffix || host.endsWith(`.${suffix}`));
  } catch {
    return false;
  }
}

function detectThsStockCode(value) {
  if (!allowedThsUrl(value)) return "";
  try {
    const { pathname, hostname } = new URL(String(value));
    const host = hostname.toLowerCase();
    if (/\/(?:gn|thshy|zs|bk)\//i.test(pathname) && !/stockpage|basic/i.test(host)) return "";
    const match = pathname.match(/(?:\/|_|^)(\d{6})(?:\/|\.s?html|$)/i);
    if (!match) return "";
    const code = match[1];
    if (!isAStockCode(code)) return "";
    if (/^88[1456]\d{3}$/.test(code) && host !== "stockpage.10jqka.com.cn") return "";
    return code;
  } catch {
    return "";
  }
}

function normalizeBounds(input, limits = null) {
  const keys = ["x", "y", "width", "height"];
  if (!input || typeof input !== "object" || keys.some(key => !Number.isFinite(Number(input[key])))) return null;
  let { x, y, width, height } = Object.fromEntries(keys.map(key => [key, Math.round(Number(input[key]))]));
  x = Math.max(0, x); y = Math.max(0, y);
  if (limits) { width = Math.min(width, Math.max(0, limits.width - x)); height = Math.min(height, Math.max(0, limits.height - y)); }
  if (width < 50 || height < 50) return null;
  return { x, y, width, height };
}

function createThsWebViewManager({
  WebContentsView,
  session,
  getWindow,
  openExternal = () => {},
  onError = () => {},
  now = () => Date.now(),
  externalOpenCooldownMs = EXTERNAL_OPEN_COOLDOWN_MS
}) {
  let view = null;
  let attachedTo = null;
  let loadedPage = "";
  let lastError = "";
  let loadGeneration = 0;
  let pendingUrl = ""; // 正在导航的目标：导航失败时页面地址还没切换，需按目标地址认领错误
  let crashCount = 0;
  let lastBounds = null;
  let desiredOpen = false;
  let zoomFactor = null;
  let lastExternalOpenAt = -Infinity;
  let stableTimer = null;

  const windowReady = () => {
    const win = getWindow();
    return win && !win.isDestroyed() ? win : null;
  };
  const safeExternal = (url, { bypassRateLimit = false } = {}) => {
    const safe = normalizeExternalHttpsUrl(url);
    if (!safe) return false;
    const currentNow = Number(now());
    const cooldown = Number.isFinite(Number(externalOpenCooldownMs)) && Number(externalOpenCooldownMs) >= 0
      ? Number(externalOpenCooldownMs)
      : EXTERNAL_OPEN_COOLDOWN_MS;
    if (!bypassRateLimit && Number.isFinite(currentNow) && currentNow - lastExternalOpenAt < cooldown) {
      return false;
    }
    if (Number.isFinite(currentNow)) lastExternalOpenAt = currentNow;
    Promise.resolve().then(() => openExternal(safe)).catch(onError);
    return true;
  };

  function ensureView() {
    if (view && !view.webContents.isDestroyed()) return view;
    if (view) {
      detach();
      loadedPage = "";
      pendingUrl = "";
    }
    const partition = session.fromPartition(THS_WEB_PARTITION);
    if (!guardedPartitions.has(partition)) {
      partition.on("will-download", event => event.preventDefault());
      guardedPartitions.add(partition);
    }
    partition.setPermissionCheckHandler(() => false);
    partition.setPermissionRequestHandler((_, __, callback) => callback(false));
    view = new WebContentsView({
      webPreferences: { partition: THS_WEB_PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, devTools: false }
    });
    const createdView = view;
    const contents = createdView.webContents;
    contents.setWindowOpenHandler((details = {}) => {
      if (view !== createdView) return { action: "deny" };
      const { url } = details || {};
      // 同花顺页面里弹出的同站页面（登录框、个股页）就在本视图打开；
      // Electron 44 HandlerDetails 不提供可靠的 userGesture，站外弹窗统一静默拦截（需要外开时走工具栏「在浏览器打开」）。
      if (allowedThsUrl(url)) {
        void loadUrl(url);
      }
      return { action: "deny" };
    });
    contents.on("will-navigate", (event, url) => {
      if (view !== createdView) { event.preventDefault(); return; }
      const target = typeof url === "string" ? url : event.url;
      if (allowedThsUrl(target)) { loadGeneration++; lastError = ""; pendingUrl = String(target || ""); return; }
      // Electron's will-navigate event does not provide a reliable userGesture;
      // deny off-site top-level navigations silently instead of auto-launching shell.openExternal.
      event.preventDefault();
    });
    contents.on("will-redirect", (event, url, _isInPlace, isMainFrame) => {
      if (view !== createdView) {
        event?.preventDefault?.();
        return;
      }
      const target = typeof url === "string" ? url : String(event?.url || "");
      const mainFrame = typeof event?.isMainFrame === "boolean"
        ? event.isMainFrame
        : isMainFrame !== false;
      if (!allowedThsUrl(target)) {
        event?.preventDefault?.();
        return;
      }
      if (mainFrame) pendingUrl = String(target || "");
    });
    contents.on("will-frame-navigate", (event, url) => {
      if (view !== createdView) {
        event?.preventDefault?.();
        return;
      }
      if (event?.isMainFrame === true) return;
      const target = typeof url === "string" ? url : String(event?.url || "");
      if (target === "about:blank" || allowedThsUrl(target)) return;
      event?.preventDefault?.();
    });
    contents.on("did-fail-load", (_, code, description, url, isMainFrame) => {
      if (view === createdView && (url === contents.getURL() || (pendingUrl && url === pendingUrl)) && isMainFrame !== false && code !== -3) {
        lastError = `${description || "加载失败"}（${code}）`;
        loadedPage = "";
      }
    });
    contents.on("did-finish-load", () => {
      if (view !== createdView) return;
      lastError = "";
      // 加载成功并稳定运行 60 秒后清零崩溃计数：计数只该拦「连续崩溃」，不该把隔了几天的偶发崩溃累加到锁死。
      if (stableTimer) clearTimeout(stableTimer);
      stableTimer = setTimeout(() => { stableTimer = null; if (view === createdView && !contents.isDestroyed()) crashCount = 0; }, 60_000);
      if (typeof stableTimer.unref === "function") stableTimer.unref();
    });
    contents.on("render-process-gone", (_, details) => {
      if (view !== createdView) return;
      if (details?.reason === "clean-exit") {
        destroyView();
        return;
      }
      const wasOpen = Boolean(attachedTo) && desiredOpen;
      const previousPage = loadedPage || "hsgt";
      crashCount += 1;
      if (crashCount >= MAX_CRASH_COUNT) {
        destroyView({ preserveError: "内嵌行情页异常退出过多，请点击重新加载" });
        return;
      }
      destroyView();
      if (wasOpen && lastBounds) {
        ensureView();
        if (place(lastBounds)) void load(previousPage);
      }
    });
    return view;
  }

  function detach() {
    if (view && attachedTo && !attachedTo.isDestroyed()) {
      try { attachedTo.contentView.removeChildView(view); } catch { /* 窗口已关闭 */ }
    }
    attachedTo = null;
  }

  function destroyView({ preserveError = "" } = {}) {
    if (stableTimer) { clearTimeout(stableTimer); stableTimer = null; }
    const previous = view;
    detach();
    view = null;
    loadedPage = "";
    pendingUrl = "";
    lastError = preserveError;
    loadGeneration++;
    if (previous && !previous.webContents.isDestroyed()) {
      try { previous.webContents.close(); } catch (error) { onError(error); }
    }
  }

  function place(bounds) {
    const win = windowReady();
    if (!win || !view) return false;
    const winZoom = Number(win.webContents.getZoomFactor?.()) || 1;
    const targetZoom = zoomFactor ?? winZoom;
    const [width, height] = win.getContentSize();
    const scaled = bounds && normalizeBounds({ x: bounds.x * winZoom, y: bounds.y * winZoom, width: bounds.width * winZoom, height: bounds.height * winZoom }, { width, height });
    if (!scaled) return false;
    lastBounds = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
    if (attachedTo !== win) {
      detach();
      win.contentView.addChildView(view);
      attachedTo = win;
    }
    if (typeof view.webContents.setZoomFactor === "function") {
      try { view.webContents.setZoomFactor(targetZoom); } catch { /* ignore */ }
    }
    view.setBounds(scaled);
    return true;
  }

  function loadUrl(target) {
    const owner = view;
    const generation = ++loadGeneration;
    lastError = "";
    pendingUrl = String(target || "");
    return owner.webContents.loadURL(target).catch(error => {
      if (owner === view && generation === loadGeneration && Number(error?.errno) !== -3) {
        lastError = String(error?.message || error);
        loadedPage = "";
      }
    });
  }

  function load(page) {
    loadedPage = page in PAGES ? page : "hsgt";
    return loadUrl(PAGES[loadedPage]);
  }

  function state() {
    const contents = view && !view.webContents.isDestroyed() ? view.webContents : null;
    const currentUrl = contents ? contents.getURL() : "";
    const detectedStockCode = detectThsStockCode(currentUrl);
    return {
      open: Boolean(contents && attachedTo),
      url: currentUrl,
      title: contents ? contents.getTitle() : "",
      loading: contents ? contents.isLoading() : false,
      canGoBack: contents ? contents.navigationHistory?.canGoBack?.() ?? contents.canGoBack?.() ?? false : false,
      error: lastError,
      ...(detectedStockCode ? { detectedStockCode } : {})
    };
  }

  return {
    show({ bounds, page } = {}) {
      desiredOpen = true;
      if (normalizeBounds(bounds)) {
        lastBounds = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
      }
      if (crashCount >= MAX_CRASH_COUNT) return state();
      ensureView();
      if (!place(bounds)) return state();
      if (!loadedPage || (page && page !== loadedPage && PAGES[page])) void load(page || "hsgt");
      return state();
    },
    setBounds({ bounds } = {}) {
      // 区域被缩放/滚动裁剪到放不下（或无效）时移除原生视图，避免留在旧位置挡住界面。
      if (view && attachedTo && !place(bounds)) detach();
      return state();
    },
    setZoomFactor(factor) {
      const normalized = normalizeZoomFactor(factor);
      if (normalized === null) return false;
      zoomFactor = normalized;
      if (view && !view.webContents.isDestroyed() && typeof view.webContents.setZoomFactor === "function") {
        try { view.webContents.setZoomFactor(zoomFactor); } catch { /* ignore */ }
      }
      return true;
    },
    hide() {
      desiredOpen = false;
      detach();
      return state();
    },
    async command({ action } = {}) {
      if (!ALLOWED_COMMANDS.has(action)) {
        throw Object.assign(new TypeError("未知的沪深港通网页操作"), { code: "INVALID_IPC_PAYLOAD" });
      }
      if (action === "logout") {
        // 只清除这个嵌入网页自己的会话数据（同花顺登录状态与缓存），即使视图未创建或已销毁也清理持久分区。
        const owner = view;
        const contents = owner && !owner.webContents.isDestroyed() ? owner.webContents : null;
        const ses = session.fromPartition(THS_WEB_PARTITION);
        await ses.clearStorageData();
        await ses.clearCache?.();
        if (!owner) {
          if (!view) { crashCount = 0; lastError = ""; }
          return state();
        }
        if (view !== owner || !contents || contents.isDestroyed()) return state();
        crashCount = 0;
        lastError = "";
        await load("hsgt");
        return state();
      }
      if ((action === "reload" || action === "home" || action === "login") && (!view || view.webContents.isDestroyed())) {
        crashCount = 0;
        lastError = "";
        if (desiredOpen && lastBounds) {
          ensureView();
          if (place(lastBounds)) await load(action === "login" ? "login" : "hsgt");
        }
        return state();
      }
      if (!view || view.webContents.isDestroyed()) return state();
      const contents = view.webContents;
      if (action === "home") { crashCount = 0; lastError = ""; await load("hsgt"); }
      else if (action === "login") { crashCount = 0; lastError = ""; await load("login"); }
      else if (action === "reload") { crashCount = 0; loadGeneration++; lastError = ""; contents.reload(); }
      else if (action === "back") {
        loadGeneration++; lastError = "";
        if (contents.navigationHistory?.canGoBack?.()) contents.navigationHistory.goBack();
        else if (contents.canGoBack?.()) contents.goBack();
      } else if (action === "external") safeExternal(contents.getURL(), { bypassRateLimit: true });
      return state();
    },
    state,
    destroy() {
      desiredOpen = false;
      crashCount = 0;
      lastError = "";
      lastBounds = null;
      destroyView();
    }
  };
}

module.exports = { createThsWebViewManager, allowedThsUrl, normalizeBounds, THS_WEB_PARTITION, PAGES };
