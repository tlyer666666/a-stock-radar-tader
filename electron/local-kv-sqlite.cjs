"use strict";

// 本地 SQLite 键值库：基于 Node 内置 node:sqlite（DatabaseSync），零外部依赖。
// 用于替代渲染进程 localStorage 中较大的持久化数据，支持 WAL 模式与 0600 权限收敛。
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const DEFAULT_DB_FILENAME = "radar-store.sqlite";
const KEY_PATTERN = /^[a-zA-Z0-9:._-]+$/;
const MAX_KEY_LENGTH = 128;
const MAX_VALUE_BYTES = 32 * 1024 * 1024;
const MAX_KEYS = 256;
const MAX_TOTAL_BYTES = 128 * 1024 * 1024;
const CORRUPT_BACKUP_LIMIT = 5;
const SQLITE_CORRUPT_CODES = new Set(["SQLITE_CORRUPT", "SQLITE_NOTADB"]);
const SQLITE_CORRUPT_MESSAGE_RE = /malformed|corrupt|not a database/i;

function fail(ErrorCtor, code, message) {
  return Object.assign(new ErrorCtor(message), { code });
}

function validateKey(key) {
  if (typeof key !== "string" || key.length === 0 || key.length > MAX_KEY_LENGTH || !KEY_PATTERN.test(key)) {
    throw fail(TypeError, "INVALID_KV_KEY", "本地键值库键名无效（需为 1-128 位字母、数字或 :._-）");
  }
  return key;
}

function validateValue(value) {
  if (typeof value !== "string") {
    throw fail(TypeError, "INVALID_KV_VALUE", "本地键值库仅接受字符串值");
  }
  const bytes = Buffer.byteLength(value, "utf8");
  if (bytes > MAX_VALUE_BYTES) {
    throw fail(RangeError, "KV_VALUE_TOO_LARGE", "本地键值库单个键值超过 32MB 上限");
  }
  return { value, bytes };
}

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

function tightenDbFiles(filePath) {
  if (process.platform === "win32" || !filePath || filePath === ":memory:") return true;
  let allPresentAndTightened = true;
  for (const suffix of ["", "-wal", "-shm"]) {
    if (!safeChmod(`${filePath}${suffix}`, 0o600)) allPresentAndTightened = false;
  }
  return allPresentAndTightened;
}

function isSqliteCorruptionError(error) {
  if (!error || typeof error !== "object") return false;
  if (SQLITE_CORRUPT_CODES.has(error.code)) return true;
  const baseErrcode = Number.isInteger(error.errcode) ? (error.errcode & 0xff) : 0;
  if (baseErrcode === 11 || baseErrcode === 26) return true;
  if (error.code === "ERR_SQLITE_ERROR") {
    const text = `${error.errstr || ""} ${error.message || ""}`;
    if (SQLITE_CORRUPT_MESSAGE_RE.test(text)) return true;
  }
  return false;
}

function pruneCorruptDbBackups(sourcePath, limit = CORRUPT_BACKUP_LIMIT) {
  try {
    const directory = path.dirname(sourcePath);
    const prefix = `${path.basename(sourcePath)}.corrupt-`;
    const keep = Math.max(0, Math.floor(Number(limit) || 0));
    const copies = fs.readdirSync(directory).filter((name) => name.startsWith(prefix)).sort();
    for (const name of copies.slice(0, Math.max(0, copies.length - keep))) {
      fs.rmSync(path.join(directory, name), { force: true });
    }
  } catch {
    // Best-effort pruning; never block DB recovery.
  }
}

function buildCorruptTag(filePath, timestamp) {
  const safeTs = Number.isFinite(timestamp) ? timestamp : Date.now();
  const stamp = new Date(safeTs).toISOString().replace(/[:.]/g, "-");
  let tag = `.corrupt-${stamp}`;
  for (let seq = 1; fs.existsSync(`${filePath}${tag}`); seq += 1) {
    tag = `.corrupt-${stamp}-${seq}`;
  }
  return tag;
}

function uniqueCorruptTarget(sourcePath, tag) {
  let targetPath = `${sourcePath}${tag}`;
  for (let seq = 1; fs.existsSync(targetPath); seq += 1) {
    targetPath = `${sourcePath}${tag}-${seq}`;
  }
  return targetPath;
}

function snapshotCompanionFiles(filePath, tag) {
  const saved = new Map();
  for (const suffix of ["-wal", "-shm"]) {
    const sourcePath = `${filePath}${suffix}`;
    try {
      const stat = fs.lstatSync(sourcePath);
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      const targetPath = uniqueCorruptTarget(sourcePath, tag);
      fs.copyFileSync(sourcePath, targetPath);
      safeChmod(targetPath, 0o600);
      saved.set(suffix, targetPath);
      pruneCorruptDbBackups(sourcePath, CORRUPT_BACKUP_LIMIT);
    } catch {
      // Best-effort snapshot before close; post-close quarantine still handles leftovers.
    }
  }
  return saved;
}

function quarantineCorruptDbFiles(filePath, timestamp, existingTag, presaved = new Map()) {
  const quarantined = [];
  const tag = existingTag || buildCorruptTag(filePath, timestamp);
  for (const suffix of ["", "-wal", "-shm"]) {
    const sourcePath = `${filePath}${suffix}`;
    if (presaved.has(suffix)) {
      quarantined.push(presaved.get(suffix));
      try {
        if (!fs.lstatSync(sourcePath).isSymbolicLink()) fs.rmSync(sourcePath, { force: true });
      } catch { /* already removed on close */ }
      continue;
    }
    try {
      const stat = fs.lstatSync(sourcePath);
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
    } catch {
      continue;
    }
    const targetPath = uniqueCorruptTarget(sourcePath, tag);
    try {
      fs.renameSync(sourcePath, targetPath);
      safeChmod(targetPath, 0o600);
      quarantined.push(targetPath);
    } catch {
      try {
        fs.copyFileSync(sourcePath, targetPath);
        safeChmod(targetPath, 0o600);
        fs.rmSync(sourcePath, { force: true });
        quarantined.push(targetPath);
      } catch {
        try { fs.rmSync(sourcePath, { force: true }); } catch { /* ignore */ }
      }
    }
    pruneCorruptDbBackups(sourcePath, CORRUPT_BACKUP_LIMIT);
  }
  return quarantined;
}

function resolveDbPath({ filePath, userDataDir } = {}) {
  if (typeof filePath === "string" && filePath.trim()) {
    return filePath.trim();
  }
  if (typeof userDataDir === "string" && userDataDir.trim()) {
    return path.join(userDataDir.trim(), DEFAULT_DB_FILENAME);
  }
  throw fail(TypeError, "INVALID_KV_PATH", "缺少本地键值库文件路径");
}

function createLocalKvStore({
  filePath,
  userDataDir,
  now = () => Date.now(),
  maxKeys = MAX_KEYS,
  maxTotalBytes = MAX_TOTAL_BYTES,
  onCorrupt
} = {}) {
  const resolvedPath = resolveDbPath({ filePath, userDataDir });
  const isMemory = resolvedPath === ":memory:";
  const effectiveMaxKeys = Number.isInteger(maxKeys) && maxKeys > 0 ? maxKeys : MAX_KEYS;
  const effectiveMaxTotalBytes = Number.isFinite(Number(maxTotalBytes)) && Number(maxTotalBytes) > 0
    ? Math.trunc(Number(maxTotalBytes))
    : MAX_TOTAL_BYTES;

  if (!isMemory) {
    const dir = path.dirname(resolvedPath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    safeChmod(dir, 0o700);
    let targetIsSymlink = false;
    try {
      targetIsSymlink = fs.lstatSync(resolvedPath).isSymbolicLink();
    } catch {
      targetIsSymlink = false;
    }
    if (targetIsSymlink) {
      throw fail(TypeError, "INVALID_KV_PATH", "本地键值库路径不能为符号链接");
    }
  }

  function currentTimestamp() {
    const value = Number(now());
    return Number.isFinite(value) ? Math.trunc(value) : Date.now();
  }

  function openAndInit(captureCompanions = false) {
    const instance = new DatabaseSync(resolvedPath);
    try {
      instance.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
      let byteLenExpr = "OCTET_LENGTH(value)";
      try {
        instance.prepare("SELECT OCTET_LENGTH('')").get();
      } catch {
        byteLenExpr = "LENGTH(CAST(value AS BLOB))";
      }
      instance.exec(`
        CREATE TABLE IF NOT EXISTS kv_store (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          value_bytes INTEGER
        );
      `);
      const columns = instance.prepare("PRAGMA table_info(kv_store)").all();
      const hasValueBytes = Array.isArray(columns) && columns.some((col) => col && col.name === "value_bytes");
      if (!hasValueBytes) {
        instance.exec("ALTER TABLE kv_store ADD COLUMN value_bytes INTEGER;");
      }
      const needsBackfill = instance.prepare("SELECT 1 FROM kv_store WHERE value_bytes IS NULL LIMIT 1").get();
      if (needsBackfill) {
        instance.exec(`UPDATE kv_store SET value_bytes = ${byteLenExpr} WHERE value_bytes IS NULL;`);
      }
      const stmts = {
        stmtGet: instance.prepare("SELECT value FROM kv_store WHERE key = ?"),
        stmtGetSize: instance.prepare(`SELECT COALESCE(value_bytes, ${byteLenExpr}) AS bytes FROM kv_store WHERE key = ?`),
        stmtSet: instance.prepare(`
          INSERT INTO kv_store (key, value, updated_at, value_bytes)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET
            value = excluded.value,
            updated_at = excluded.updated_at,
            value_bytes = excluded.value_bytes
        `),
        stmtRemove: instance.prepare("DELETE FROM kv_store WHERE key = ?"),
        stmtKeys: instance.prepare("SELECT key FROM kv_store ORDER BY key ASC"),
        stmtEntriesAll: instance.prepare("SELECT key, value FROM kv_store ORDER BY key ASC"),
        stmtEntriesRange: instance.prepare("SELECT key, value FROM kv_store WHERE key >= ? AND key < ? ORDER BY key ASC"),
        stmtStats: instance.prepare(
          `SELECT COUNT(*) AS count, COALESCE(SUM(COALESCE(value_bytes, ${byteLenExpr})), 0) AS totalBytes FROM kv_store`
        )
      };
      const statsRow = stmts.stmtStats.get() || { count: 0, totalBytes: 0 };
      const initialStats = {
        count: Number(statsRow.count) || 0,
        totalBytes: Number(statsRow.totalBytes) || 0
      };
      tightenDbFiles(resolvedPath);
      return { db: instance, ...stmts, initialStats };
    } catch (error) {
      let corruptTag = null;
      let presavedCompanions = null;
      // SQLite may unlink -wal/-shm during close() after detecting corruption;
      // snapshot companion files first so user journal data is preserved in quarantine.
      if (captureCompanions && !isMemory && isSqliteCorruptionError(error)) {
        corruptTag = buildCorruptTag(resolvedPath, currentTimestamp());
        presavedCompanions = snapshotCompanionFiles(resolvedPath, corruptTag);
      }
      try { instance.close(); } catch { /* ignore */ }
      if (corruptTag) {
        error._corruptTag = corruptTag;
        error._presavedCompanions = presavedCompanions;
      }
      throw error;
    }
  }

  let closed = false;
  let corruptedOnLoad = false;
  let opened;
  try {
    opened = openAndInit(true);
  } catch (error) {
    if (!isMemory && isSqliteCorruptionError(error)) {
      const quarantined = quarantineCorruptDbFiles(
        resolvedPath,
        currentTimestamp(),
        error._corruptTag,
        error._presavedCompanions
      );
      corruptedOnLoad = true;
      opened = openAndInit(false);
      if (typeof onCorrupt === "function") {
        try {
          onCorrupt({ error, filePath: resolvedPath, quarantined });
        } catch {
          // Callback failures must not break DB recovery.
        }
      }
    } else {
      closed = true;
      throw error;
    }
  }

  const { db, stmtGet, stmtGetSize, stmtSet, stmtRemove, stmtKeys, stmtEntriesAll, stmtEntriesRange, stmtStats, initialStats } = opened;
  const readDbStats = () => {
    const row = stmtStats.get() || { count: 0, totalBytes: 0 };
    return {
      count: Number(row.count) || 0,
      totalBytes: Number(row.totalBytes) || 0
    };
  };
  const refreshCachedStatsBestEffort = () => {
    try {
      cachedStats = readDbStats();
    } catch {
      // Preserve last known stats if DB is unreadable.
    }
  };
  let cachedStats = initialStats;
  let sidecarsTightened = false;

  function ensureOpen() {
    if (closed) {
      throw fail(Error, "KV_STORE_CLOSED", "本地键值库已关闭");
    }
  }

  function assertQuotaWithinLimits() {
    const row = readDbStats();
    if (row.count > effectiveMaxKeys) {
      throw fail(RangeError, "KV_KEY_LIMIT_EXCEEDED", `本地键值库键数量超过 ${effectiveMaxKeys} 上限`);
    }
    if (row.totalBytes > effectiveMaxTotalBytes) {
      throw fail(RangeError, "KV_QUOTA_EXCEEDED", "本地键值库总容量超过上限");
    }
    return row;
  }

  return {
    corruptedOnLoad,
    get(key) {
      ensureOpen();
      const validKey = validateKey(key);
      const row = stmtGet.get(validKey);
      return row ? String(row.value) : null;
    },
    set(key, value) {
      ensureOpen();
      const validKey = validateKey(key);
      const { value: validValue, bytes: valueBytes } = validateValue(value);
      const existingRow = stmtGetSize.get(validKey);
      const existingBytes = existingRow ? Number(existingRow.bytes) || 0 : 0;
      const nextCount = cachedStats.count + (existingRow ? 0 : 1);
      const nextTotalBytes = cachedStats.totalBytes - existingBytes + valueBytes;
      if (nextCount > effectiveMaxKeys) {
        throw fail(RangeError, "KV_KEY_LIMIT_EXCEEDED", `本地键值库键数量超过 ${effectiveMaxKeys} 上限`);
      }
      if (nextTotalBytes > effectiveMaxTotalBytes) {
        throw fail(RangeError, "KV_QUOTA_EXCEEDED", "本地键值库总容量超过上限");
      }
      try {
        stmtSet.run(validKey, validValue, currentTimestamp(), valueBytes);
      } catch (error) {
        refreshCachedStatsBestEffort();
        throw error;
      }
      cachedStats = { count: nextCount, totalBytes: nextTotalBytes };
      if (!sidecarsTightened) {
        sidecarsTightened = tightenDbFiles(resolvedPath);
      }
      return true;
    },
    replaceKeys(entries = [], removeKeys = []) {
      ensureOpen();
      const rawEntries = Array.isArray(entries)
        ? entries
        : (entries && typeof entries === "object" ? Object.entries(entries) : []);
      const validEntries = rawEntries.map((entry) => {
        if (!Array.isArray(entry) || entry.length < 2) {
          throw fail(TypeError, "INVALID_KV_VALUE", "批量写入键值参数格式无效");
        }
        const { value, bytes } = validateValue(entry[1]);
        return [validateKey(entry[0]), value, bytes];
      });
      const validRemovals = (Array.isArray(removeKeys) ? removeKeys : []).map((key) => validateKey(key));
      const timestamp = currentTimestamp();
      let nextStats = null;
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const key of validRemovals) {
          stmtRemove.run(key);
        }
        for (const [key, value, valueBytes] of validEntries) {
          stmtSet.run(key, value, timestamp, valueBytes);
        }
        nextStats = assertQuotaWithinLimits();
        db.exec("COMMIT");
      } catch (error) {
        try { db.exec("ROLLBACK"); } catch { /* ignore */ }
        refreshCachedStatsBestEffort();
        throw error;
      }
      cachedStats = nextStats || readDbStats();
      sidecarsTightened = tightenDbFiles(resolvedPath);
      return true;
    },
    remove(key) {
      ensureOpen();
      const validKey = validateKey(key);
      const existingRow = stmtGetSize.get(validKey);
      const existingBytes = existingRow ? Number(existingRow.bytes) || 0 : 0;
      let result;
      try {
        result = stmtRemove.run(validKey);
      } catch (error) {
        refreshCachedStatsBestEffort();
        throw error;
      }
      const removed = Number(result?.changes || 0) > 0;
      if (removed) {
        cachedStats = {
          count: Math.max(0, cachedStats.count - 1),
          totalBytes: Math.max(0, cachedStats.totalBytes - existingBytes)
        };
      }
      if (!sidecarsTightened) {
        sidecarsTightened = tightenDbFiles(resolvedPath);
      }
      return removed;
    },
    keys() {
      ensureOpen();
      return stmtKeys.all().map((row) => String(row.key));
    },
    entries(prefix = "") {
      ensureOpen();
      const wanted = typeof prefix === "string" ? prefix : "";
      if (!wanted) {
        return stmtEntriesAll.all().map((row) => [String(row.key), String(row.value)]);
      }
      const lastCode = wanted.charCodeAt(wanted.length - 1);
      if (lastCode < 0xffff) {
        const upper = `${wanted.slice(0, -1)}${String.fromCharCode(lastCode + 1)}`;
        return stmtEntriesRange.all(wanted, upper).map((row) => [String(row.key), String(row.value)]);
      }
      const rows = stmtEntriesAll.all();
      const result = [];
      for (let i = 0; i < rows.length; i += 1) {
        const k = String(rows[i].key);
        if (k.startsWith(wanted)) result.push([k, String(rows[i].value)]);
      }
      return result;
    },
    stats() {
      ensureOpen();
      let fileBytes = 0;
      if (!isMemory) {
        for (const suffix of ["", "-wal", "-shm"]) {
          try {
            const stat = fs.statSync(`${resolvedPath}${suffix}`);
            if (stat.isFile()) fileBytes += Number(stat.size) || 0;
          } catch {
            // Sidecar files may not exist yet.
          }
        }
      }
      return {
        keyCount: cachedStats.count,
        totalBytes: cachedStats.totalBytes,
        fileBytes,
        filePath: resolvedPath
      };
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        if (!isMemory) {
          try {
            db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
          } catch {
            // Best-effort WAL checkpoint before closing.
          }
        }
        db.close();
      } catch {
        // Never leak exceptions on close.
      }
    }
  };
}

module.exports = {
  CORRUPT_BACKUP_LIMIT,
  DEFAULT_DB_FILENAME,
  KEY_PATTERN,
  MAX_KEY_LENGTH,
  MAX_VALUE_BYTES,
  createLocalKvStore,
  isSqliteCorruptionError
};
