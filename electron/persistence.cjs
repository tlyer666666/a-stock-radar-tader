const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

function jsonSchemaError() {
  return Object.assign(new TypeError("JSON数据结构不符合存储约定"), { code: "INVALID_JSON_SCHEMA" });
}

function parseJsonText(raw, validator) {
  try {
    const value = JSON.parse(raw);
    if (typeof validator === "function" && !validator(value)) throw jsonSchemaError();
    return { ok: true, value };
  } catch (error) {
    return { ok: false, error };
  }
}

function readJsonFile(filePath, validator) {
  try {
    return parseJsonText(fs.readFileSync(filePath, "utf8"), validator);
  } catch (error) {
    return { ok: false, error };
  }
}

/**
 * ERR-03 修复：主备文件**同时**损坏时必须让上层知道，不能静默回退。
 *
 * 原实现双损坏时直接返回 fallback 且 recovered=false，与「文件不存在」
 * 无法区分。后果：启动时的自动合并会把默认值写回磁盘，覆盖掉损坏但
 * 仍可能人工恢复的原始数据，造成不可逆丢失（23/23 持久化测试均未覆盖该分支）。
 *
 * 新契约（向后兼容，只增加字段）：
 *   { value, recovered, corrupted }
 *   · corrupted=true 表示「主备都读失败且至少有一份存在过」—— 上层应
 *     备份损坏文件再写，而不是直接覆盖。
 *
 * 备份损坏文件：把读失败的原文件复制为 `<name>.corrupted-<时间戳>`，
 * 保留最后一次人工抢救的机会。
 */
// E-05：损坏副本必须有上限。轮询/高频读取每次遇到损坏文件都会复制一份
// .corrupted-<时间戳>，原实现无上限增长（实测连续 5 次读取产生 5 份）。
// 现按「同一源文件只保留最近 CORRUPTED_COPY_LIMIT 份」清理更早的副本；
// 时间戳由 ISO 派生且定长，按文件名升序即按时间升序。
const CORRUPTED_COPY_LIMIT = 3;
const SENSITIVE_USER_DATA_FILE_RE = /\.(?:json|key|log|sqlite(?:-wal|-shm)?)(?:\.\d+|\.corrupt(?:ed)?-.*)?$/;
const RETRYABLE_RENAME_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const RENAME_WAIT_BUFFER = typeof globalThis.SharedArrayBuffer === "function"
  ? new Int32Array(new globalThis.SharedArrayBuffer(4))
  : null;
const asyncWriteQueues = new Map();

function safeChmod(targetPath, mode) {
  if (process.platform === "win32" || !targetPath || targetPath === ":memory:") return false;
  try {
    if (fs.lstatSync(targetPath).isSymbolicLink()) return false;
    fs.chmodSync(targetPath, mode);
    return true;
  } catch {
    return false;
  }
}

function renameWithRetrySync(sourcePath, targetPath, maxRetries = 3, fsApi = fs) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      fsApi.renameSync(sourcePath, targetPath);
      return;
    } catch (error) {
      if (!RETRYABLE_RENAME_CODES.has(error?.code) || attempt >= maxRetries) {
        throw error;
      }
      if (RENAME_WAIT_BUFFER && typeof globalThis.Atomics?.wait === "function") {
        try { globalThis.Atomics.wait(RENAME_WAIT_BUFFER, 0, 0, (attempt + 1) * 10); } catch { /* ignore */ }
      }
    }
  }
}

function tightenUserDataPermissions(userDataDir) {
  if (process.platform === "win32" || typeof userDataDir !== "string" || !userDataDir.trim()) {
    return { directoryTightened: false, tightenedFiles: 0 };
  }
  let directoryTightened = false;
  let tightenedFiles = 0;
  try {
    const resolvedDir = path.resolve(userDataDir);
    if (!fs.existsSync(resolvedDir)) {
      let existingLink = false;
      try { existingLink = fs.lstatSync(resolvedDir).isSymbolicLink(); } catch { existingLink = false; }
      if (existingLink) return { directoryTightened: false, tightenedFiles: 0 };
      const parentDir = path.dirname(resolvedDir);
      if (!fs.existsSync(parentDir) || fs.lstatSync(parentDir).isSymbolicLink()) {
        return { directoryTightened: false, tightenedFiles: 0 };
      }
      fs.mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });
    }
    if (fs.lstatSync(resolvedDir).isSymbolicLink()) {
      return { directoryTightened: false, tightenedFiles: 0 };
    }
    directoryTightened = safeChmod(resolvedDir, 0o700);
    const entries = fs.readdirSync(resolvedDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(resolvedDir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "daily-bars") safeChmod(fullPath, 0o700);
        continue;
      }
      if (!entry.isFile()) continue;
      if (SENSITIVE_USER_DATA_FILE_RE.test(entry.name)) {
        if (safeChmod(fullPath, 0o600)) tightenedFiles += 1;
      }
    }
  } catch {
    // Best-effort permission tightening must never block application startup.
  }
  return { directoryTightened, tightenedFiles };
}

function pruneCorruptedCopies(filePath, limit = CORRUPTED_COPY_LIMIT) {
  try {
    const directory = path.dirname(filePath);
    const prefix = `${path.basename(filePath)}.corrupted-`;
    const keep = Math.max(0, Math.floor(Number(limit) || 0));
    const copies = fs.readdirSync(directory).filter((name) => name.startsWith(prefix)).sort();
    for (const name of copies.slice(0, Math.max(0, copies.length - keep))) {
      fs.rmSync(path.join(directory, name), { force: true });
    }
  } catch {
    // 清理失败不能影响主读取路径：最坏情况是副本多留几份。
  }
}

function quarantineFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    if (fs.lstatSync(filePath).isSymbolicLink()) return null;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    let target = `${filePath}.corrupted-${stamp}`;
    // 同一毫秒内连续读取会撞名；撞名时加序号，否则 5 次读取只会留下 1 份。
    for (let sequence = 1; fs.existsSync(target); sequence += 1) {
      target = `${filePath}.corrupted-${stamp}-${sequence}`;
    }
    fs.copyFileSync(filePath, target);
    safeChmod(target, 0o600);
    pruneCorruptedCopies(filePath);
    return target;
  } catch {
    return null;
  }
}

function readJsonWithBackup(filePath, backupPath, fallback, validator) {
  const primary = readJsonFile(filePath, validator);
  if (primary.ok) return { value: primary.value, recovered: false, corrupted: false };
  const backup = readJsonFile(backupPath, validator);
  if (backup.ok) return { value: backup.value, recovered: true, corrupted: false };

  // 双损坏：主备都存在但都读不出来 → 这是真实的数据损坏，
  // 不是「首次运行」。把损坏文件留档，并标记 corrupted 让上层避免静默覆盖。
  const hadPrimary = fs.existsSync(filePath);
  const hadBackup = fs.existsSync(backupPath);
  const corrupted = hadPrimary || hadBackup;
  const quarantined = corrupted
    ? [quarantineFile(filePath), quarantineFile(backupPath)].filter(Boolean)
    : [];
  return { value: fallback, recovered: false, corrupted, quarantined };
}

function capItemsPreservingFavorites(items, limit = 500, isFavorite = (item) => item?.favorite === true) {
  const rows = Array.isArray(items) ? items : [];
  const cap = Math.max(0, Math.floor(Number(limit) || 0));
  if (rows.length <= cap) return [...rows];

  const favoriteCount = rows.reduce(
    (count, item) => count + (isFavorite(item) ? 1 : 0),
    0
  );
  let favoriteSlots = Math.min(cap, favoriteCount);
  let regularSlots = Math.max(0, cap - favoriteSlots);
  const retained = [];

  for (const item of rows) {
    if (isFavorite(item)) {
      if (favoriteSlots <= 0) continue;
      favoriteSlots -= 1;
      retained.push(item);
      continue;
    }
    if (regularSlots <= 0) continue;
    regularSlots -= 1;
    retained.push(item);
  }
  return retained;
}

// rename 提交后 fsync 目录项：只 fsync 文件不够——掉电时目录里的 rename 记录可能没落盘，
// 主文件回滚成旧版。Windows 上目录 fsync 可能失败，best-effort。
function fsyncDirectoryBestEffortSync(directory) {
  try {
    const handle = fs.openSync(directory, "r");
    try { fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
  } catch { /* Windows 或特殊文件系统不支持目录 fsync，忽略 */ }
}
async function fsyncDirectoryBestEffortAsync(directory) {
  try {
    const handle = await fs.promises.open(directory, "r");
    try { await handle.sync(); } finally { await handle.close(); }
  } catch { /* best-effort */ }
}

function writeJsonAtomic(filePath, backupPath, value, validator, onBackupError, options = {}) {
  if (typeof validator === "function" && !validator(value)) throw jsonSchemaError();
  const directory = path.dirname(filePath);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const backupDirectory = path.dirname(backupPath);
  if (backupDirectory !== directory) {
    fs.mkdirSync(backupDirectory, { recursive: true, mode: 0o700 });
  }
  const temporaryPath = path.join(
    directory,
    `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`
  );
  const previousBackupPath = path.join(backupDirectory, `.${path.basename(backupPath)}.${process.pid}.${randomUUID()}.rollback.tmp`);
  let backupWasReplaced = false;
  let backupPreviouslyExisted = false;
  let preservePreviousBackup = false;
  const replaceBackup = (sourcePath = filePath) => {
    const backupTemporaryPath = path.join(backupDirectory, `.${path.basename(backupPath)}.${process.pid}.${randomUUID()}.tmp`);
    try {
      fs.copyFileSync(sourcePath, backupTemporaryPath);
      safeChmod(backupTemporaryPath, 0o600);
      const handle = fs.openSync(backupTemporaryPath, "r+");
      try { fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
      renameWithRetrySync(backupTemporaryPath, backupPath);
      safeChmod(backupPath, 0o600);
    } finally {
      try { fs.unlinkSync(backupTemporaryPath); } catch { /* Already renamed or cleanup failed; preserve the original error. */ }
    }
  };
  try {
    const pretty = options?.pretty !== false;
    const serialized = pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value);
    let primaryRaw = null;
    try {
      if (fs.existsSync(filePath)) primaryRaw = fs.readFileSync(filePath, "utf8");
    } catch { primaryRaw = null; }
    if (primaryRaw === serialized) {
      try {
        if (fs.existsSync(backupPath) && fs.readFileSync(backupPath, "utf8") === serialized) {
          return value;
        }
      } catch { /* Unreadable backup falls through to refresh recovery copy. */ }
    }
    fs.writeFileSync(temporaryPath, serialized, { encoding: "utf8", mode: 0o600 });
    safeChmod(temporaryPath, 0o600);
    const handle = fs.openSync(temporaryPath, "r+");
    try {
      fs.fsyncSync(handle);
    } finally {
      fs.closeSync(handle);
    }
    const primaryWasValid = primaryRaw !== null && parseJsonText(primaryRaw, validator).ok;
    // Sensitive settings need a recovery copy of the new state (including
    // cleared secrets). Prepare it before the single primary commit so a
    // backup failure cannot falsely reject an already committed save.
    if (options.synchronizeBackup === true) {
      backupPreviouslyExisted = fs.existsSync(backupPath);
      if (backupPreviouslyExisted) {
        fs.copyFileSync(backupPath, previousBackupPath);
        safeChmod(previousBackupPath, 0o600);
      }
      replaceBackup(temporaryPath);
      backupWasReplaced = true;
    }
    // Never replace a known-good backup with a corrupt primary file.
    else if (primaryWasValid) {
      try { replaceBackup(); }
      catch (error) {
        try { if (typeof onBackupError === 'function') onBackupError(error); }
        catch { /* Optional diagnostics cannot prevent the primary commit. */ }
      }
    }
    try {
      renameWithRetrySync(temporaryPath, filePath);
      safeChmod(filePath, 0o600);
      fsyncDirectoryBestEffortSync(directory);
    } catch (error) {
      // A failed primary commit must not make a newly prepared recovery copy
      // look like an accepted save on the next load, especially when the old
      // primary was corrupt. Restore the exact pre-save backup if possible.
      if (backupWasReplaced) {
        try {
          if (backupPreviouslyExisted) renameWithRetrySync(previousBackupPath, backupPath);
          else fs.unlinkSync(backupPath);
        } catch (rollbackError) {
          preservePreviousBackup = backupPreviouslyExisted;
          try { if (typeof onBackupError === "function") onBackupError(rollbackError); }
          catch { /* Preserve the primary commit failure. */ }
        }
      }
      throw error;
    }
    // Primary rename is the commit point. A first backup failure degrades
    // recovery, but cannot truthfully turn this committed save into a failure.
    // Keep an existing valid backup when the old primary was corrupt or missing.
    if (options.synchronizeBackup !== true && !primaryWasValid && !readJsonFile(backupPath, validator).ok) {
      try { replaceBackup(); }
      catch (error) {
        try { if (typeof onBackupError === "function") onBackupError(error); }
        catch { /* Diagnostic failures cannot change the committed result. */ }
      }
    }
    return value;
  } finally {
    if (!preservePreviousBackup) {
      try { fs.unlinkSync(previousBackupPath); } catch { /* Absent or already restored. */ }
    }
    if (fs.existsSync(temporaryPath)) {
      try {
        fs.unlinkSync(temporaryPath);
      } catch {
        // A failed cleanup must not hide the original persistence error.
      }
    }
  }
}

async function safeChmodAsync(targetPath, mode) {
  if (process.platform === "win32" || !targetPath) return false;
  try {
    const stat = await fs.promises.lstat(targetPath);
    if (stat.isSymbolicLink()) return false;
    await fs.promises.chmod(targetPath, mode);
    return true;
  } catch {
    return false;
  }
}

async function readJsonFileAsync(filePath, validator) {
  try {
    const value = JSON.parse(await fs.promises.readFile(filePath, "utf8"));
    if (typeof validator === "function" && !validator(value)) throw jsonSchemaError();
    return { ok: true, value };
  } catch (error) {
    return { ok: false, error };
  }
}

async function existsAsync(targetPath) {
  try {
    await fs.promises.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function fsyncFileAsync(targetPath) {
  const handle = await fs.promises.open(targetPath, "r+");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function renameWithRetryAsync(sourcePath, targetPath, maxRetries = 3) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.promises.rename(sourcePath, targetPath);
      return;
    } catch (error) {
      if (!RETRYABLE_RENAME_CODES.has(error?.code) || attempt >= maxRetries) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, (attempt + 1) * 10));
    }
  }
}

async function performWriteJsonAtomicAsync(filePath, backupPath, value, serialized, validator, onBackupError, options = {}) {
  const directory = path.dirname(filePath);
  await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 });
  const backupDirectory = path.dirname(backupPath);
  if (backupDirectory !== directory) {
    await fs.promises.mkdir(backupDirectory, { recursive: true, mode: 0o700 });
  }
  const temporaryPath = path.join(
    directory,
    `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`
  );
  const previousBackupPath = path.join(
    backupDirectory,
    `.${path.basename(backupPath)}.${process.pid}.${randomUUID()}.rollback.tmp`
  );
  let backupWasReplaced = false;
  let backupPreviouslyExisted = false;
  let preservePreviousBackup = false;
  const replaceBackupAsync = async (sourcePath = filePath) => {
    const backupTemporaryPath = path.join(
      backupDirectory,
      `.${path.basename(backupPath)}.${process.pid}.${randomUUID()}.tmp`
    );
    try {
      await fs.promises.copyFile(sourcePath, backupTemporaryPath);
      await safeChmodAsync(backupTemporaryPath, 0o600);
      await fsyncFileAsync(backupTemporaryPath);
      await renameWithRetryAsync(backupTemporaryPath, backupPath);
      await safeChmodAsync(backupPath, 0o600);
    } finally {
      await fs.promises.unlink(backupTemporaryPath).catch(() => {});
    }
  };
  try {
    let primaryRaw = null;
    try {
      if (await existsAsync(filePath)) primaryRaw = await fs.promises.readFile(filePath, "utf8");
    } catch { primaryRaw = null; }
    if (primaryRaw === serialized) {
      try {
        if ((await existsAsync(backupPath)) && (await fs.promises.readFile(backupPath, "utf8")) === serialized) {
          return value;
        }
      } catch { /* Unreadable backup falls through to refresh recovery copy. */ }
    }
    await fs.promises.writeFile(temporaryPath, serialized, { encoding: "utf8", mode: 0o600 });
    await safeChmodAsync(temporaryPath, 0o600);
    await fsyncFileAsync(temporaryPath);
    const primaryWasValid = primaryRaw !== null && parseJsonText(primaryRaw, validator).ok;
    if (options.synchronizeBackup === true) {
      backupPreviouslyExisted = await existsAsync(backupPath);
      if (backupPreviouslyExisted) {
        await fs.promises.copyFile(backupPath, previousBackupPath);
        await safeChmodAsync(previousBackupPath, 0o600);
      }
      await replaceBackupAsync(temporaryPath);
      backupWasReplaced = true;
    } else if (primaryWasValid) {
      try {
        await replaceBackupAsync();
      } catch (error) {
        try { if (typeof onBackupError === "function") onBackupError(error); }
        catch { /* Optional diagnostics cannot prevent the primary commit. */ }
      }
    }
    try {
      await renameWithRetryAsync(temporaryPath, filePath);
      await safeChmodAsync(filePath, 0o600);
      await fsyncDirectoryBestEffortAsync(path.dirname(filePath));
    } catch (error) {
      if (backupWasReplaced) {
        try {
          if (backupPreviouslyExisted) await renameWithRetryAsync(previousBackupPath, backupPath);
          else await fs.promises.unlink(backupPath);
        } catch (rollbackError) {
          preservePreviousBackup = backupPreviouslyExisted;
          try { if (typeof onBackupError === "function") onBackupError(rollbackError); }
          catch { /* Preserve the primary commit failure. */ }
        }
      }
      throw error;
    }
    if (options.synchronizeBackup !== true && !primaryWasValid && !(await readJsonFileAsync(backupPath, validator)).ok) {
      try {
        await replaceBackupAsync();
      } catch (error) {
        try { if (typeof onBackupError === "function") onBackupError(error); }
        catch { /* Diagnostic failures cannot change the committed result. */ }
      }
    }
    return value;
  } finally {
    if (!preservePreviousBackup) {
      await fs.promises.unlink(previousBackupPath).catch(() => {});
    }
    await fs.promises.unlink(temporaryPath).catch(() => {});
  }
}

function writeJsonAtomicAsync(filePath, backupPath, value, validator, onBackupError, options = {}) {
  if (typeof validator === "function" && !validator(value)) {
    return Promise.reject(jsonSchemaError());
  }
  let serialized;
  try {
    const pretty = options?.pretty !== false;
    serialized = pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value);
  } catch (error) {
    return Promise.reject(error);
  }
  const queueKey = path.resolve(filePath);
  const previous = asyncWriteQueues.get(queueKey) || Promise.resolve();
  const run = previous.catch(() => {}).then(() =>
    performWriteJsonAtomicAsync(filePath, backupPath, value, serialized, validator, onBackupError, options)
  );
  const settled = run.finally(() => {
    if (asyncWriteQueues.get(queueKey) === settled) {
      asyncWriteQueues.delete(queueKey);
    }
  });
  settled.catch(() => {}); // settled 是队列占位符，错误由调用方的 run.catch 处理，这里不产生 unhandledRejection
  asyncWriteQueues.set(queueKey, settled);
  return run;
}

/**
 * 等待排队中的异步写全部落盘（支持按单文件路径或全局排空）。
 * 若排空期间又有新写入入队，会持续等到队列完全静默；单次写失败不导致本函数 reject。
 */
async function flushAsyncWrites(filePath) {
  if (filePath) {
    const queueKey = path.resolve(filePath);
    while (true) {
      const pending = asyncWriteQueues.get(queueKey);
      if (!pending) return;
      await pending.catch(() => {});
      if (asyncWriteQueues.get(queueKey) === pending) return;
    }
  }
  const seen = new Set();
  while (true) {
    const pending = [...asyncWriteQueues.values()].filter((entry) => !seen.has(entry));
    if (!pending.length) return;
    for (const entry of pending) seen.add(entry);
    await Promise.allSettled(pending);
  }
}

module.exports = {
  capItemsPreservingFavorites,
  readJsonWithBackup,
  renameWithRetryAsync,
  renameWithRetrySync,
  safeChmod,
  tightenUserDataPermissions,
  writeJsonAtomic,
  writeJsonAtomicAsync,
  flushAsyncWrites
};
