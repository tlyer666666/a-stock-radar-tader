"use strict";

/**
 * 唯一软件部署：所有构建产物直接装进桌面「A股」目录里那一个
 * A股雷达趋势版.app，不再另外生成版本化的 .zip 安装包。
 *
 *   1. 构建（vite 主应用 + 复盘 + electron-builder --dir）
 *   2. 在暂存副本签名，核对双回执、产物与实际 unpacked 文件
 *   3. 停旧进程，保留上一版并切换正式路径，再次核对
 *   4. 原子写版本说明并启动；此前失败均尝试恢复上一版与原说明
 *   5. 完成后清理上一版、dist/ 与 release-builder/
 */

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");

const PRODUCT = "A股雷达趋势版";
const APP_NAME = `${PRODUCT}.app`;
const EXECUTABLE = path.join("Contents", "MacOS", PRODUCT);
const VERSION = require("../package.json").version;

const log = message => process.stdout.write(`[deploy] ${message}\n`);
const { Buffer: NodeBuffer } = require("node:buffer");
const HASH_CHUNK_BUF = NodeBuffer.allocUnsafe(4 * 1024 * 1024);
function sha256(file) {
  if (typeof fs.openSync !== "function" || typeof fs.readSync !== "function") {
    return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  }
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    for (;;) {
      const bytes = fs.readSync(fd, HASH_CHUNK_BUF, 0, HASH_CHUNK_BUF.length, null);
      if (bytes <= 0) break;
      hash.update(bytes === HASH_CHUNK_BUF.length ? HASH_CHUNK_BUF : HASH_CHUNK_BUF.subarray(0, bytes));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

function targetDirectory() {
  const configured = String(process.env.ASTOCK_APP_DIR || "").trim();
  if (configured) return path.resolve(configured);
  return path.join(os.homedir(), "Desktop", "A股");
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit", cwd: path.resolve(__dirname, "..") });
  if (result.error) throw new Error(`${command} 无法执行：${result.error.message}`, { cause: result.error });
  if (result.status !== 0) throw new Error(`${command} 退出码 ${result.status}`);
}
const node = args => run(process.execPath, args);

const GATE_LABELS = Object.freeze({ typecheck: "类型检查", lint: "lint", test: "全量单测" });

function releaseGateSummary(raw = process.env.ASTOCK_RELEASE_GATE) {
  const steps = String(raw || "").split(",").map(step => step.trim()).filter(step => Object.hasOwn(GATE_LABELS, step));
  if (!steps.length) return "本次部署未运行测试（直接调用了部署脚本）";
  const at = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
  return `已通过（本次部署前运行：${steps.map(step => GATE_LABELS[step]).join("、")}，${at}）`;
}

function resolveExecutablePath(file) {
  const resolved = path.resolve(String(file || "").trim());
  try { return fs.realpathSync(resolved); } catch { return resolved; }
}

function pidsUsingExecutable(executablePath) {
  const ps = spawnSync("ps", ["-axo", "pid=,comm="], { encoding: "utf8" });
  if (ps.error || ps.status !== 0) throw new Error("无法查询运行中的应用，已停止部署");
  const target = resolveExecutablePath(executablePath);
  const selfPids = new Set([process.pid, process.ppid].filter(pid => Number.isInteger(pid) && pid > 0));
  const pids = [];
  for (const line of String(ps.stdout || "").split("\n")) {
    const match = /^\s*(\d+)\s+(.*\S)\s*$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    if (!Number.isInteger(pid) || pid <= 0 || selfPids.has(pid)) continue;
    if (resolveExecutablePath(match[2]) === target) pids.push(pid);
  }
  return pids;
}

async function stopRunningApp(executablePath) {
  const pids = pidsUsingExecutable(executablePath);
  if (!pids.length) return;
  log(`停止正在运行的旧实例（${pids.length} 个进程）`);
  for (const pid of pids) { try { process.kill(pid, "SIGTERM"); } catch { /* 已退出 */ } }
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (!pidsUsingExecutable(executablePath).length) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  for (const pid of pidsUsingExecutable(executablePath)) { try { process.kill(pid, "SIGKILL"); } catch { /* 已退出 */ } }
  await new Promise(resolve => setTimeout(resolve, 400));
  if (pidsUsingExecutable(executablePath).length) throw new Error("旧应用仍在运行，已停止替换");
}

/** Both receipts must describe the actual package. The explicit override only
 * permits current source-tree drift, never altered outputs or runtime modules. */
function verifyBuildReceipt(appPath, repoRoot) {
  return require("../qa/build-artifact-verification.cjs").verifyBuildArtifact(appPath, repoRoot);
}

function enforceReceiptInputs(receipt) {
  if (receipt.consistent) return;
  const detail = `缺少 ${receipt.missingInReceipt.length} 项、未知 ${receipt.unknownInReceipt.length} 项、变化 ${receipt.changed.length} 项`;
  if (!process.argv.includes("--allow-receipt-mismatch")) throw new Error(`构建回执与当前源码输入不一致：${detail}。请重新构建。`);
  log(`警告：仅放行源码输入差异（${detail}）；双入口输出与实际运行文件已强制核对。`);
}

async function writeTextAtomic(file, text) {
  const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    await fsp.writeFile(temporary, text, { flag: "wx" });
    await fsp.rename(temporary, file);
  } finally {
    await fsp.rm(temporary, { force: true }).catch(() => {});
  }
}

async function restoreText(file, text) {
  if (text === null) await fsp.rm(file, { force: true });
  else await writeTextAtomic(file, text);
}

async function removeAfterCommit(file) {
  try { await fsp.rm(file, { recursive: true, force: true }); }
  catch (error) { log(`清理未完成，已保留 ${file}：${error.message}`); }
}

async function main() {
  const repo = path.resolve(__dirname, "..");
  const target = targetDirectory();
  if (!fs.existsSync(target)) throw new Error(`目标目录不存在：${target}`);
  const installed = path.join(target, APP_NAME);
  const isX64 = process.arch === "x64";
  const archFlag = isX64 ? "--x64" : "--arm64";
  const primaryMacDir = isX64 ? "mac" : "mac-arm64";
  const fallbackMacDir = isX64 ? "mac-arm64" : "mac";
  const stamp = `${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)}-${crypto.randomUUID()}`;
  const stage = path.join(target, `.${PRODUCT}.${stamp}.staging.app`);
  const previous = path.join(target, `.${APP_NAME}.${stamp}.previous`);
  const rejected = path.join(target, `.${APP_NAME}.${stamp}.rejected`);
  const lock = require("./deploy-formal.cjs").acquireArtifactLock(repo);

  try {

  let built = path.join(repo, "release-builder", primaryMacDir, APP_NAME);
  if (!process.argv.includes("--from-build")) {
    process.env.ASTOCK_DESKTOP_BUILD = "1";
    log("构建主应用界面");
    node([path.join(repo, "node_modules", "vite", "bin", "vite.js"), "build"]);
    log("构建复盘界面");
    node([path.join(repo, "node_modules", "vite", "bin", "vite.js"), "build", "--config", "review.vite.config.ts"]);
    log("打包为唯一软件");
    node([
      path.join(repo, "node_modules", "electron-builder", "cli.js"),
      "--dir", "--mac", archFlag,
      `-c.productName=${PRODUCT}`,
      "-c.appId=com.tlyer666666.astocktrend",
      "-c.extraMetadata.name=a-stock-trend-radar"
    ]);
  } else {
    log("使用已构建产物");
    if (!fs.existsSync(built)) {
      const candidate = path.join(repo, "release-builder", fallbackMacDir, APP_NAME);
      if (fs.existsSync(candidate)) built = candidate;
    }
  }
  if (!fs.existsSync(built)) throw new Error("构建产物缺失：请先运行构建");

  log("核对构建产物完整性");
  const { verifyAppBundleIntegrity } = require("../qa/delivery-verification.cjs");
  // The staging bundle is signed below; never modify the installed app to sign it.
  verifyAppBundleIntegrity(built, { verifySignature: false });
  log("核对独立复盘模块与样式表完整性");
  node([path.join(repo, "qa", "verify-review-build.cjs"), built]);
  const watched = [path.join("Contents", "Resources", "app.asar"), EXECUTABLE];
  const expected = Object.fromEntries(watched.map(rel => [rel, sha256(path.join(built, rel))]));

  log("核对构建回执与本次构建输入");
  enforceReceiptInputs(verifyBuildReceipt(built, repo));

  log("复制到目标目录暂存");
  run("/usr/bin/ditto", [built, stage]);
  for (const [rel, digest] of Object.entries(expected)) {
    if (sha256(path.join(stage, rel)) !== digest) throw new Error(`暂存副本与构建产物不一致：${rel}`);
  }

  // 只替换 app.asar 会让原有签名封条失效（CodeResources 里记录的是旧 asar 的哈希），
  // 结果是 codesign --verify 报 "a sealed resource is missing or invalid"，
  // 换机拷贝 / Time Machine 恢复后被 Gatekeeper 判为"已损坏"。替换后必须重新封签。
  if (process.platform === "darwin") {
    log("重新签名（ad-hoc）");
    run("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", stage]);
  }

  // 签名后的暂存包只核验一遍：macOS 上 verifyMacDelivery 已包含回执和包完整性（含 codesign --verify），
  // 直接复用它的结果；放行开关必须传进去，否则它会先于 enforceReceiptInputs 抛错，开关永远无效。
  const allowSourceDrift = process.argv.includes("--allow-receipt-mismatch");
  const mac = process.platform === 'darwin' ? require('../qa/verify-mac-delivery.cjs').verifyMacDelivery(stage, repo, { allowSourceDrift }) : null;
  const verification = mac?.bundle || verifyAppBundleIntegrity(stage);
  const receipt = mac?.artifact || verifyBuildReceipt(stage, repo);
  enforceReceiptInputs(receipt);
  const infoVersion = spawnSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(stage, 'Contents', 'Info.plist')], { encoding: 'utf8' });
  const packageVersionTriple = { repo: VERSION, asar: receipt.version, infoPlist: String(infoVersion.stdout || '').trim() };
  if (infoVersion.error || infoVersion.status !== 0 || Object.values(packageVersionTriple).some(version => version !== VERSION)) {
    throw new Error('源码、应用归档和 Info.plist 版本不一致，已停止部署');
  }
  // 重新签名后再确认一次 Electron 熔断位仍是关闭状态（RunAsNode 等），防止被当作 Node 运行时滥用。
  if (process.platform === "darwin") {
    const executable = spawnSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleExecutable', path.join(stage, 'Contents', 'Info.plist')], { encoding: 'utf8' });
    const name = String(executable.stdout || '').trim();
    if (executable.error || executable.status !== 0 || !name) throw new Error('读不到应用可执行文件名，已停止部署');
    await require('./build-runtime-fuses.cjs').verifyRuntimeFuses(path.join(stage, 'Contents', 'MacOS', name));
    log("熔断位核验通过");
  }
  const signedDigests = Object.fromEntries(watched.map(rel => [rel, sha256(path.join(stage, rel))]));

  const appSha = signedDigests[path.join("Contents", "Resources", "app.asar")];
  const metaPath = path.join(target, "当前版本.json");
  const readmePath = path.join(target, "先读我.txt");
  const oldMeta = fs.existsSync(metaPath) ? await fsp.readFile(metaPath, "utf8") : null;
  const oldReadme = fs.existsSync(readmePath) ? await fsp.readFile(readmePath, "utf8") : null;
  let meta = {};
  if (oldMeta !== null) { try { meta = JSON.parse(oldMeta); } catch { meta = {}; } }
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) meta = {};
  const priorEvidence = { ...(meta.verification || {}) };
  delete priorEvidence.previousVerification;
  const previousVerification = { historicalOnly: true, metadataVersion: meta.version, record: priorEvidence };
  const gitCommitResult = spawnSync("git", ["-C", repo, "rev-parse", "--short", "HEAD"], { encoding: "utf8" });
  const gitCommit = gitCommitResult.status === 0 ? String(gitCommitResult.stdout || "").trim() : "";
  const gitBranchResult = spawnSync("git", ["-C", repo, "rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" });
  const gitBranch = gitBranchResult.status === 0 ? String(gitBranchResult.stdout || "").trim() : "";
  const gitStatusResult = spawnSync("git", ["-C", repo, "status", "--porcelain"], { encoding: "utf8" });
  const gitStatusOk = !gitStatusResult.error && gitStatusResult.status === 0;
  // 部署过程自身在仓根创建的临时产物锁文件（.a-stock-artifact.lock）在 finally 清理，不算脏工作树。
  const dirtyLines = gitStatusOk
    ? String(gitStatusResult.stdout || "")
      .split(/\r?\n/)
      .filter(line => line.trim().length > 0 && line.slice(3).trim() !== ".a-stock-artifact.lock")
    : [];
  const workingTreeClean = gitStatusOk && dirtyLines.length === 0;
  const commitRef = gitCommit ? (workingTreeClean ? gitCommit : `${gitCommit}-dirty`) : "";
  const shanghaiDay = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  meta.schemaVersion = meta.schemaVersion || 1;
  meta.generatedAt = new Date().toISOString();
  meta.productName = PRODUCT;
  meta.version = VERSION;
  meta.build = `已完整构建、${process.platform === "darwin" ? "ad-hoc 签名并" : ""}安装 ${VERSION}（${shanghaiDay}）`;
  meta.delivery = "single-app-only";
  meta.workingTreeClean = workingTreeClean;
  if (commitRef) meta.sourceCommit = commitRef;
  else if (!meta.sourceCommit) meta.sourceCommit = "unknown";
  if (gitBranch) meta.sourceBranch = gitBranch;
  meta.current = { app: APP_NAME, appAsarSha256: appSha, archive: null, sha256: null };
  const dirtySummary = !workingTreeClean
    ? (gitStatusOk ? `，工作树含 ${dirtyLines.length} 项未提交改动` : "，工作树状态未知")
    : "";
  meta.sourceNote = `源码及实际桌面软件均为 ${VERSION}；${receipt.recordedInputs} 项构建输入与产物一致${dirtySummary}。`;
  meta.source = {
    version: VERSION,
    path: "源码/a-stock-radar-tader",
    ...(commitRef ? { commit: commitRef } : {}),
    workingTreeClean,
    ...(!workingTreeClean && gitStatusOk ? { dirtyFiles: dirtyLines.length } : {}),
    note: `源码含当前已安装版本 ${VERSION} 改动${commitRef ? `（commit ${commitRef}${!workingTreeClean && gitStatusOk ? `，${dirtyLines.length} 项未提交` : ""}）` : ""}，${receipt.recordedInputs} 项输入与实际产物一致。`
  };
  meta.verification = {
    previousVerification,
    unitTests: releaseGateSummary(),
    coverage: "见 corepack pnpm test:coverage",
    browserSuites: "见 corepack pnpm qa:fullstack:ui",
    packageVersionTriple,
    bundleIntegrity: verification,
    buildReceipt: {
      consistent: receipt.consistent,
      artifactConsistent: receipt.artifactConsistent,
      outputs: receipt.outputs,
      productionFiles: receipt.productionFiles,
      unpackedFiles: receipt.unpackedFiles,
      recordedInputs: receipt.recordedInputs,
      currentInputs: receipt.currentInputs,
      changed: receipt.changed.slice(0, 10),
      missingInReceipt: receipt.missingInReceipt.slice(0, 10)
    },
    codeSignature: process.platform === "darwin" ? "adhoc-resealed" : "not-applicable",
    observedAt: meta.generatedAt
  };
  if (meta.knownDataLimitations && typeof meta.knownDataLimitations["涨停趋势"] === "string") {
    meta.knownDataLimitations["涨停趋势"] = meta.knownDataLimitations["涨停趋势"].replace("交易日历覆盖2025–2026", "交易日历覆盖2025–2027");
  }
  if (!meta.notes || typeof meta.notes !== "object") meta.notes = {};
  meta.notes[VERSION] = `${shanghaiDay} 完整构建、${process.platform === "darwin" ? "ad-hoc 签名并" : ""}安装${commitRef ? `（commit ${commitRef}${!workingTreeClean && gitStatusOk ? `，${dirtyLines.length} 项未提交` : ""}）` : !workingTreeClean && gitStatusOk ? `（工作树未提交 ${dirtyLines.length} 项）` : ""}；${receipt.recordedInputs} 项构建输入与产物一致。`;
  let readme = oldReadme;
  if (readme !== null) {
    readme = readme
      .replace(/^当前版本：[^\r\n]*/m, `当前版本：${VERSION}`)
      .replace(/^(- A股雷达趋势版\.app：当前正式桌面软件（)[^）\r\n]*(）)/m, `$1${VERSION}$2`)
      .replace(/^(- 源码\/a-stock-radar-tader：最新源码（)[^）\r\n]*(）)/m, `$1${VERSION}$2`)
      .replace(/^\d+\.\d+\.\d+( 核心功能导览)/m, `${VERSION}$1`)
      .replace(/^(发布核验：)\d+(项输入)/m, `$1${receipt.recordedInputs}$2`)
      .replace(/^- .*\.zip：最新安装包。\n/m, "")
      .replace(/^- 同名 \.zip\.sha256：安装包校验码。\n/m, "");
    if (!readme.includes("只有这一个软件")) {
      readme = readme.replace(
        "双击同目录的「A股雷达趋势版.app」运行。",
        "双击同目录的「A股雷达趋势版.app」运行。\n本目录只有这一个软件，不再另外生成安装包；每次更新直接覆盖它。"
      );
    }
    if (meta.verification?.unitTests) {
      readme = readme.replace(/^全量单测：[^\r\n]*/m, `全量单测：${meta.verification.unitTests}`);
    }
    if (meta.verification?.auditReport) {
      readme = readme.replace(/^本轮审核报告：[^\r\n]*/m, `本轮审核报告：${meta.verification.auditReport}`);
    }
    if (meta.verification?.dependencyAudit) {
      readme = readme.replace(/^在线漏洞审计：[^\r\n]*/m, `在线漏洞审计：${meta.verification.dependencyAudit}`);
    }
  }
  let movedPrevious = false, installedNew = false, metaTouched = false, readmeTouched = false;
  try {
    if (fs.existsSync(installed)) {
      await stopRunningApp(path.join(installed, EXECUTABLE));
      await fsp.rename(installed, previous);
      movedPrevious = true;
    }
    await fsp.rename(stage, installed);
    installedNew = true;
    verifyAppBundleIntegrity(installed);
    enforceReceiptInputs(verifyBuildReceipt(installed, repo));
    for (const [rel, digest] of Object.entries(signedDigests)) {
      if (sha256(path.join(installed, rel)) !== digest) throw new Error(`正式软件与已签名暂存副本不一致：${rel}`);
    }
    metaTouched = true;
    await writeTextAtomic(metaPath, `${JSON.stringify(meta, null, 2)}\n`);
    if (readme !== null) {
      readmeTouched = true;
      await writeTextAtomic(readmePath, readme);
    }
    run("/usr/bin/open", [installed]);
  } catch (error) {
    const rollbackErrors = [];
    try {
      if (installedNew && fs.existsSync(installed)) {
        await stopRunningApp(path.join(installed, EXECUTABLE));
        await fsp.rename(installed, rejected);
      }
      if (movedPrevious) await fsp.rename(previous, installed);
    } catch (rollbackError) { rollbackErrors.push(`软件恢复失败，旧版本保留于 ${previous}：${rollbackError.message}`); }
    try { if (metaTouched) await restoreText(metaPath, oldMeta); }
    catch (rollbackError) { rollbackErrors.push(`版本说明恢复失败：${rollbackError.message}`); }
    try { if (readmeTouched) await restoreText(readmePath, oldReadme); }
    catch (rollbackError) { rollbackErrors.push(`先读我恢复失败：${rollbackError.message}`); }
    if (!rollbackErrors.length) await removeAfterCommit(rejected);
    throw new Error(`${error.message}${rollbackErrors.length ? `；${rollbackErrors.join("；")}` : "；已恢复部署前的软件与说明文件"}`, { cause: error });
  }
  // Commit includes verification, metadata publication and launch dispatch.
  // Cleanup errors leave recoverable files and do not turn success into failure.
  // Rollback is needed only until the verified replacement and metadata launch.
  // Do not create another permanent app copy after a successful installation.
  await removeAfterCommit(previous);
  for (const name of ["dist", "release-builder"]) await removeAfterCommit(path.join(repo, name));
  log(`完成：${installed}`);
  log(`app.asar SHA256：${appSha}`);
  } finally {
    await removeAfterCommit(stage);
    const warning = lock.release();
    if (warning) log(warning);
  }
}

if (require.main === module) main().catch(error => {
  process.stderr.write(`[deploy] 失败：${error.stack || error.message}\n`);
  process.exitCode = 1;
});

module.exports = { main, pidsUsingExecutable };
