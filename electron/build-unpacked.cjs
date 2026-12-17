"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require('node:child_process');
const {
  ENTRY_EXECUTABLE,
  acquireArtifactLock,
  assertDirectChild,
  copyTree,
  directoryManifest,
  publishVerifiedCopy,
  recoverArtifactOrphans,
  removeTreeBestEffort,
  validateRunnableAppTree,
  verifyEqual,
  writeBuildManifest
} = require("./deploy-formal.cjs");

function buildToken(pid = process.pid, now = Date.now()) {
  return `${now}-${pid}`;
}

function requirePath(target, label, fsImpl = fs) {
  if (!fsImpl.existsSync(target)) throw new Error(`${label} does not exist: ${target}`);
}

function cleanupObsoleteReleaseArtifacts(releaseRoot, outputRoot, warnings, fsImpl = fs) {
  const activeRoot = path.resolve(outputRoot);
  const removed = [];
  for (const entry of fsImpl.readdirSync(releaseRoot, { withFileTypes: true })) {
    const target = path.join(releaseRoot, entry.name);
    if (path.resolve(target) === activeRoot) continue;
    assertDirectChild(releaseRoot, target);
    if (removeTreeBestEffort(target, warnings, fsImpl)) removed.push(entry.name);
  }
  const retained = fsImpl
    .readdirSync(releaseRoot, { withFileTypes: true })
    .map((entry) => path.join(releaseRoot, entry.name))
    .filter((target) => path.resolve(target) !== activeRoot);
  if (retained.length) {
    throw new Error(
      `Obsolete release artifacts could not be removed: ${retained.join(", ")}`
    );
  }
  return removed.sort();
}

function rollbackBuild(options) {
  const {
    outputRoot,
    previousRoot,
    movedPrevious,
    installationStarted,
    validatePrevious,
    fsImpl = fs
  } = options;
  const rollbackErrors = [];
  if (installationStarted && fsImpl.existsSync(outputRoot)) {
    try {
      fsImpl.rmSync(outputRoot, { recursive: true, force: true });
    } catch (error) {
      rollbackErrors.push(`cannot remove incomplete build: ${error?.message || error}`);
    }
  }
  if (movedPrevious && fsImpl.existsSync(previousRoot)) {
    if (fsImpl.existsSync(outputRoot)) {
      rollbackErrors.push(`previous build retained at ${previousRoot}; output path is occupied`);
    } else {
      try {
        fsImpl.renameSync(previousRoot, outputRoot);
        validatePrevious(outputRoot);
      } catch (error) {
        try {
          if (fsImpl.existsSync(outputRoot)) {
            fsImpl.rmSync(outputRoot, { recursive: true, force: true });
          }
          publishVerifiedCopy(previousRoot, outputRoot, { fsImpl });
          validatePrevious(outputRoot);
          try {
            fsImpl.rmSync(previousRoot, { recursive: true, force: true });
          } catch {
            // The active build has already been restored and verified.
          }
        } catch (copyRestoreError) {
          rollbackErrors.push(
            `cannot restore previous build: ${error?.message || error}; ` +
            `verified-copy restore failed: ${copyRestoreError?.message || copyRestoreError}`
          );
        }
      }
    }
  }
  return rollbackErrors;
}

function buildUnpacked(options = {}) {
  const fsImpl = options.fsImpl || fs;
  const projectRoot = path.resolve(options.projectRoot || path.resolve(__dirname, ".."));
  const releaseRoot = path.resolve(options.releaseRoot || path.join(projectRoot, "release"));
  const outputRoot = path.resolve(options.outputRoot || path.join(releaseRoot, "win-unpacked"));
  const electronDist = path.resolve(
    options.electronDist || path.join(projectRoot, "node_modules", "electron", "dist")
  );
  const packagePath = path.resolve(options.packagePath || path.join(projectRoot, "package.json"));
  const token = options.token || buildToken(options.pid || process.pid, options.now || Date.now());
  const stageRoot = path.join(releaseRoot, `.win-unpacked-stage-${token}`);
  const previousRoot = path.join(releaseRoot, `.win-unpacked-previous-${token}`);
  const minimumExecutableBytes = options.minimumExecutableBytes ?? 100_000_000;
  const cleanupWarnings = [];

  fsImpl.mkdirSync(releaseRoot, { recursive: true });
  assertDirectChild(releaseRoot, outputRoot);
  assertDirectChild(releaseRoot, stageRoot);
  assertDirectChild(releaseRoot, previousRoot);
  const lock = acquireArtifactLock(projectRoot, {
    fsImpl,
    pid: options.pid,
    now: options.now,
    token: options.lockToken,
    isProcessRunning: options.isProcessRunning
  });

  try {
    requirePath(path.join(electronDist, "electron.exe"), "Electron runtime", fsImpl);
    requirePath(path.join(projectRoot, "dist", "index.html"), "Web production build", fsImpl);
    requirePath(path.join(projectRoot, "electron", "main.cjs"), "Electron main process", fsImpl);
    requirePath(path.join(projectRoot, "electron", "preload.cjs"), "Electron preload", fsImpl);
    requirePath(packagePath, "package.json", fsImpl);
    const packageJson = JSON.parse(fsImpl.readFileSync(packagePath, "utf8"));

    const orphanResult = recoverArtifactOrphans({
      containerRoot: releaseRoot,
      activeRoot: outputRoot,
      stagePrefix: ".win-unpacked-stage-",
      previousPrefix: ".win-unpacked-previous-",
      brokenPrefix: ".win-unpacked-broken-",
      token,
      fsImpl,
      validate: (target) => validateRunnableAppTree(target, {
        fsImpl,
        minimumExecutableBytes,
        requireManifest: false
      })
    });
    cleanupWarnings.push(...orphanResult.warnings);

    fsImpl.mkdirSync(stageRoot, { recursive: true });
    try {
      for (const name of fsImpl.readdirSync(electronDist).sort()) {
        copyTree(path.join(electronDist, name), path.join(stageRoot, name), fsImpl);
      }

      fsImpl.rmSync(path.join(stageRoot, "resources", "default_app.asar"), { force: true });

      const executablePath = path.join(stageRoot, "electron.exe");
      const productExecutablePath = path.join(stageRoot, ENTRY_EXECUTABLE);
      fsImpl.renameSync(executablePath, productExecutablePath);

      // D2-10（第二轮审核）：这里是「Windows 产物没有 asar」的唯一来源，属于有意为之，
      // 不要为了和 mac/linux 对齐而在这里打包 asar：
      //   1) Windows 的正式发布链就是 unpacked：electron/build-platform.cjs 的
      //      buildWindowsZip() 直接调用 internal:build:unpacked，再把 release/win-unpacked
      //      整个目录压成 Portable.zip —— 也就是说用户拿到的 Windows 包本来就是展开布局。
      //   2) 打包后的冒烟与交付校验都按目录读取：qa/packaged-app.cjs 直接启动
      //      release/win-unpacked/<product>.exe，electron/deploy-formal.cjs 与
      //      build-platform.cjs 也以该目录为源；qa/delivery-verification.cjs 的
      //      readPackagedPackageJson() 明确同时支持 asar（mac/linux，见 package.json 的
      //      build.asar=true）与 unpacked resources/app（Windows）两种布局。
      //   3) 改为 asar 会同时牵动上面这条发布链与冒烟脚本，属于打包高风险改动；
      //      本轮只补文档说明，不动打包行为。
      const appRoot = path.join(stageRoot, "resources", "app");
      fsImpl.mkdirSync(appRoot, { recursive: true });
      for (const name of ["dist", "electron", "assets"]) {
        const source = path.join(projectRoot, name);
        requirePath(source, name, fsImpl);
        copyTree(source, path.join(appRoot, name), fsImpl);
      }
      const configRoot = path.join(projectRoot, "config");
      if (fsImpl.existsSync(configRoot)) copyTree(configRoot, path.join(appRoot, "config"), fsImpl);
      // 与 package.json build.files 一致：config/ 仅保留非凭据种子的 .json 文件。
      const pruneConfigDir = (dir) => {
        if (!fsImpl.existsSync(dir)) return;
        for (const entry of fsImpl.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            pruneConfigDir(full);
          } else if (
            entry.name === "fuyao-seed.json" ||
            entry.name === "strategy-signal-catalog.json" ||
            !entry.name.endsWith(".json")
          ) {
            fsImpl.rmSync(full, { force: true });
          }
        }
      };
      pruneConfigDir(path.join(appRoot, "config"));
      fsImpl.copyFileSync(packagePath, path.join(appRoot, "package.json"));

      const buildOnlyScripts = new Set([
        "build-unpacked.cjs",
        "build-platform.cjs",
        "deploy-formal.cjs",
        "after-pack-fuses.cjs",
        "deploy-single-app.cjs",
        "build-runtime-fuses.cjs",
        "trend-research-protocol.cjs"
      ]);
      // 与 package.json build.files 一致：递归清理非 .cjs（如测试快照 .json）、*.test.cjs 及构建脚本。
      const pruneElectronDir = (dir, isTopLevel) => {
        for (const entry of fsImpl.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            pruneElectronDir(full, false);
          } else if (
            !entry.name.endsWith(".cjs") ||
            entry.name.endsWith(".test.cjs") ||
            (isTopLevel && buildOnlyScripts.has(entry.name))
          ) {
            fsImpl.rmSync(full, { force: true });
          }
        }
      };
      pruneElectronDir(path.join(appRoot, "electron"), true);

      const harden = options.hardenRuntime || (binary => execFileSync(process.execPath,
        [path.join(__dirname, 'build-runtime-fuses.cjs'), binary, 'win32'], { stdio: 'pipe' }));
      harden(productExecutablePath);
      writeBuildManifest(stageRoot, packageJson.version, fsImpl);
      validateRunnableAppTree(stageRoot, {
        fsImpl,
        minimumExecutableBytes,
        requireManifest: true
      });
    } catch (error) {
      removeTreeBestEffort(stageRoot, cleanupWarnings, fsImpl);
      throw error;
    }

    let movedPrevious = false;
    let installationStarted = false;
    let installMode = "atomic-rename";
    let installedFileCount = 0;
    try {
      if (fsImpl.existsSync(outputRoot)) {
        try {
          fsImpl.renameSync(outputRoot, previousRoot);
        } catch (renamePreviousError) {
          if (!['EPERM', 'EBUSY', 'EXDEV'].includes(renamePreviousError?.code)) {
            throw renamePreviousError;
          }
          installMode = "verified-copy";
          copyTree(outputRoot, previousRoot, fsImpl);
          verifyEqual(outputRoot, previousRoot, fsImpl);
          validateRunnableAppTree(previousRoot, {
            fsImpl,
            minimumExecutableBytes,
            requireManifest: false
          });
          movedPrevious = true;
          installationStarted = true;
          fsImpl.rmSync(outputRoot, { recursive: true, force: true });
          if (fsImpl.existsSync(outputRoot)) {
            throw new Error(`Unable to clear the previous build after verified backup: ${outputRoot}`, { cause: renamePreviousError });
          }
        }
        movedPrevious = true;
      }
      installationStarted = true;
      try {
        fsImpl.renameSync(stageRoot, outputRoot);
      } catch (renameStageError) {
        if (!['EPERM', 'EBUSY', 'EXDEV'].includes(renameStageError?.code)) {
          throw renameStageError;
        }
        installMode = "verified-copy";
        publishVerifiedCopy(stageRoot, outputRoot, { fsImpl });
      }
      validateRunnableAppTree(outputRoot, {
        fsImpl,
        minimumExecutableBytes,
        requireManifest: true
      });
      installedFileCount = directoryManifest(outputRoot, { fsImpl }).size;
    } catch (error) {
      const rollbackErrors = rollbackBuild({
        outputRoot,
        previousRoot,
        movedPrevious,
        installationStarted,
        fsImpl,
        validatePrevious: (target) => validateRunnableAppTree(target, {
          fsImpl,
          minimumExecutableBytes,
          requireManifest: false
        })
      });
      removeTreeBestEffort(stageRoot, cleanupWarnings, fsImpl);
      if (rollbackErrors.length) {
        const wrapped = new Error(
          `${error?.message || error}; rollback warnings: ${rollbackErrors.join("; ")}`
        );
        wrapped.cause = error;
        wrapped.rollbackErrors = rollbackErrors;
        throw wrapped;
      }
      throw error;
    }

    // The new build is committed. Old-build cleanup is deliberately non-transactional.
    if (movedPrevious) removeTreeBestEffort(previousRoot, cleanupWarnings, fsImpl);
    removeTreeBestEffort(stageRoot, cleanupWarnings, fsImpl);
    const removedObsoleteArtifacts = cleanupObsoleteReleaseArtifacts(
      releaseRoot,
      outputRoot,
      cleanupWarnings,
      fsImpl
    );

    return {
      outputRoot,
      appVersion: String(packageJson.version || ""),
      installMode,
      executableBytes: fsImpl.statSync(path.join(outputRoot, ENTRY_EXECUTABLE)).size,
      runtime: fsImpl.readFileSync(path.join(outputRoot, "version"), "utf8").trim(),
      installedFileCount,
      recoveredPrevious: orphanResult.recoveredPrevious,
      removedObsoleteArtifacts,
      cleanupWarnings
    };
  } finally {
    const lockWarning = lock.release();
    if (lockWarning) process.stderr.write(`${lockWarning}\n`);
  }
}

if (require.main === module) {
  try {
    process.stdout.write(`${JSON.stringify(buildUnpacked(), null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error?.stack || error}\n`);
    process.exitCode = 1;
  }
}

module.exports = {
  buildUnpacked
};
