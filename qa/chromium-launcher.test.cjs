"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const {
  findPlaywrightHeadlessShell,
  resolveChromiumExecutablePath
} = require("./chromium-launcher.cjs");

function createFakeFs(existingFiles, dirEntries = {}) {
  const fileSet = new Set(existingFiles);
  return {
    existsSync(target) {
      return fileSet.has(target) || Object.prototype.hasOwnProperty.call(dirEntries, target);
    },
    readdirSync(target) {
      if (!Object.prototype.hasOwnProperty.call(dirEntries, target)) {
        throw new Error(`ENOENT: ${target}`);
      }
      return dirEntries[target];
    }
  };
}

test("macOS prefers the newest cached Playwright headless_shell over Google Chrome.app", () => {
  const cacheRoot = path.join("/virtual-home", "Library", "Caches", "ms-playwright");
  const oldShell = path.join(cacheRoot, "chromium_headless_shell-1120", "chrome-mac", "headless_shell");
  const newShell = path.join(cacheRoot, "chromium_headless_shell-1169", "chrome-mac", "headless_shell");
  const systemChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

  const fsImpl = createFakeFs([oldShell, newShell, systemChrome], {
    [cacheRoot]: ["chromium-1169", "chromium_headless_shell-1120", "chromium_headless_shell-1169"]
  });

  assert.equal(
    findPlaywrightHeadlessShell({ platform: "darwin", env: {}, homeDir: "/virtual-home", fsImpl }),
    newShell
  );
  assert.equal(
    resolveChromiumExecutablePath({
      platform: "darwin",
      env: {},
      homeDir: "/virtual-home",
      fsImpl,
      chromiumImpl: { executablePath: () => "/missing/chromium" }
    }),
    newShell
  );
});

test("explicit QA_CHROMIUM_PATH takes precedence over cached headless_shell", () => {
  const cacheRoot = path.join("/virtual-home", "Library", "Caches", "ms-playwright");
  const shell = path.join(cacheRoot, "chromium_headless_shell-1169", "chrome-mac", "headless_shell");
  const ciChrome = "/usr/bin/google-chrome";

  const fsImpl = createFakeFs([shell, ciChrome], {
    [cacheRoot]: ["chromium_headless_shell-1169"]
  });

  assert.equal(
    resolveChromiumExecutablePath({
      platform: "darwin",
      env: { QA_CHROMIUM_PATH: ciChrome },
      homeDir: "/virtual-home",
      fsImpl,
      chromiumImpl: { executablePath: () => "/missing/chromium" }
    }),
    ciChrome
  );
});

test("falls back to Playwright executablePath then system Chrome when headless_shell is absent", () => {
  const bundled = "/virtual-cache/chromium-1248/chrome";
  const systemChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

  const fsWithBundled = createFakeFs([bundled, systemChrome]);
  assert.equal(
    resolveChromiumExecutablePath({
      platform: "darwin",
      env: {},
      homeDir: "/virtual-home",
      fsImpl: fsWithBundled,
      chromiumImpl: { executablePath: () => bundled }
    }),
    bundled
  );

  const fsSystemOnly = createFakeFs([systemChrome]);
  assert.equal(
    resolveChromiumExecutablePath({
      platform: "darwin",
      env: {},
      homeDir: "/virtual-home",
      fsImpl: fsSystemOnly,
      chromiumImpl: { executablePath: () => "/missing/chromium" }
    }),
    systemChrome
  );
});
