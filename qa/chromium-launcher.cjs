"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright-core");

function parseRevisionNumber(dirName) {
  const match = String(dirName || "").match(/(\d+)$/);
  return match ? Number(match[1]) : 0;
}

function defaultPlaywrightCacheDirs(platform = process.platform, env = process.env, homeDir = os.homedir()) {
  const dirs = [];
  if (env.PLAYWRIGHT_BROWSERS_PATH && env.PLAYWRIGHT_BROWSERS_PATH !== "0") {
    dirs.push(env.PLAYWRIGHT_BROWSERS_PATH);
  }
  if (platform === "darwin") {
    dirs.push(path.join(homeDir, "Library", "Caches", "ms-playwright"));
  } else if (platform === "win32") {
    if (env.LOCALAPPDATA) dirs.push(path.join(env.LOCALAPPDATA, "ms-playwright"));
    dirs.push(path.join(homeDir, "AppData", "Local", "ms-playwright"));
  } else {
    dirs.push(path.join(env.XDG_CACHE_HOME || path.join(homeDir, ".cache"), "ms-playwright"));
  }
  return [...new Set(dirs.filter(Boolean))];
}

function headlessShellRelativeCandidates(platform = process.platform) {
  if (platform === "darwin") {
    return [
      path.join("chrome-mac-arm64", "headless_shell"),
      path.join("chrome-mac", "headless_shell"),
      path.join("chrome-headless-shell-mac-arm64", "chrome-headless-shell"),
      path.join("chrome-headless-shell-mac", "chrome-headless-shell"),
      path.join("chrome-headless-shell-mac-x64", "chrome-headless-shell")
    ];
  }
  if (platform === "win32") {
    return [
      path.join("chrome-win", "headless_shell.exe"),
      path.join("chrome-headless-shell-win64", "chrome-headless-shell.exe")
    ];
  }
  return [
    path.join("chrome-linux", "headless_shell"),
    path.join("chrome-headless-shell-linux64", "chrome-headless-shell")
  ];
}

function findPlaywrightHeadlessShell({
  platform = process.platform,
  env = process.env,
  homeDir = os.homedir(),
  fsImpl = fs
} = {}) {
  const roots = defaultPlaywrightCacheDirs(platform, env, homeDir);
  const relCandidates = headlessShellRelativeCandidates(platform);
  for (const root of roots) {
    if (!fsImpl.existsSync(root)) continue;
    let entries;
    try {
      entries = fsImpl.readdirSync(root);
    } catch {
      continue;
    }
    const shellDirs = entries
      .filter((name) => name.startsWith("chromium_headless_shell-"))
      .sort((a, b) => parseRevisionNumber(b) - parseRevisionNumber(a));
    for (const dir of shellDirs) {
      for (const rel of relCandidates) {
        const candidate = path.join(root, dir, rel);
        if (fsImpl.existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}

function systemBrowserCandidates(platform = process.platform) {
  if (platform === "darwin") {
    return [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
    ];
  }
  if (platform === "win32") {
    return [
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"
    ];
  }
  return [
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser"
  ];
}

/**
 * 解析无头测试用 Chromium 可执行文件路径。
 *
 * macOS 上直接以 headless 启动 `/Applications/Google Chrome.app` 仍会注册为 GUI 应用，
 * 导致程序坞反复弹出甚至残留多个 Chrome 图标；因此未显式指定环境变量时，优先使用
 * Playwright 缓存的纯 CLI `headless_shell` 二进制（无 .app 包、不触发程序坞）。
 */
function resolveChromiumExecutablePath({
  platform = process.platform,
  env = process.env,
  homeDir = os.homedir(),
  fsImpl = fs,
  chromiumImpl = chromium,
  preferHeadlessShell = true
} = {}) {
  const envCandidates = [env.QA_CHROMIUM_PATH, env.CHROME_PATH, env.QA_CHROME].filter(Boolean);
  for (const candidate of envCandidates) {
    if (fsImpl.existsSync(candidate)) return candidate;
  }

  if (preferHeadlessShell) {
    const headlessShell = findPlaywrightHeadlessShell({ platform, env, homeDir, fsImpl });
    if (headlessShell) return headlessShell;
  }

  try {
    const bundled = chromiumImpl && typeof chromiumImpl.executablePath === "function"
      ? chromiumImpl.executablePath()
      : "";
    if (bundled && fsImpl.existsSync(bundled)) return bundled;
  } catch {
    // 忽略未下载 Playwright 默认浏览器的情况，继续回退到系统浏览器。
  }

  const systemHit = systemBrowserCandidates(platform).find((candidate) => fsImpl.existsSync(candidate));
  if (systemHit) return systemHit;

  return envCandidates[0] || systemBrowserCandidates(platform)[0] || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
}

function launchHeadlessChromium(options = {}) {
  const executablePath = options.executablePath || resolveChromiumExecutablePath();
  return chromium.launch({
    headless: true,
    ...options,
    executablePath
  });
}

module.exports = {
  findPlaywrightHeadlessShell,
  resolveChromiumExecutablePath,
  launchHeadlessChromium
};
