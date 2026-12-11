"use strict";

// 数据备份（1.6.64）：把本机数据打包成一个文件写到你选的文件夹。选 iCloud 云盘、Google 云端硬盘、坚果云、
// OneDrive 等网盘的同步文件夹，网盘客户端会自动传上去；换电脑时从备份恢复。
// 令牌、API Key 不进备份；可设密码加密（AES-256-GCM，scrypt 派生密钥）。行情缓存、日线库不备份。
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const nodePath = path;
const { sameOrigin } = require("./ai-profile-store.cjs");

const FORMAT = "a-stock-radar-backup";
const VERSION = 1;
const FILE_PREFIX = "A股雷达备份-";
const FILE_PATTERN = /^A股雷达备份-(\d{8})-(\d{6})(?:-(\d{1,3}))?\.json$/;
const MIRROR_MAX_KEYS = 256;
const MIRROR_MAX_VALUE_BYTES = 32 * 1024 * 1024;
const MIRROR_MAX_TOTAL_BYTES = 128 * 1024 * 1024;

function parseKeep(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const parsed = Math.floor(Number(value));
  return Number.isFinite(parsed) ? Math.max(3, Math.min(365, parsed)) : null;
}

function compareBackupNamesDesc(left, right) {
  const lm = FILE_PATTERN.exec(left);
  const rm = FILE_PATTERN.exec(right);
  if (!lm || !rm) return right.localeCompare(left);
  if (lm[1] !== rm[1]) return rm[1].localeCompare(lm[1]);
  if (lm[2] !== rm[2]) return rm[2].localeCompare(lm[2]);
  const lSeq = lm[3] ? Number(lm[3]) : 0;
  const rSeq = rm[3] ? Number(rm[3]) : 0;
  return rSeq - lSeq;
}
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const DEFAULT_KEEP = 30;
/** 备份的本机数据（userData 下的 JSON）；行情缓存类（可转债名单、行业索引）不备份。 */
const BACKUP_STORES = Object.freeze(["settings", "watchlist", "holdings", "custom-strategies", "ai-profiles", "ai-framework", "ai-custom-stocks", "ai-selection", "stock-agent",
  // AI 建议池、指标预警规则与历史、自订资讯源、选股计划跟踪日志。
  "decision-signals", "alert-rules", "rss-feeds", "daily-plan-journal"]);
const SECRET_SETTING_KEYS = Object.freeze(["refreshToken", "tushareToken", "fuyaoApiKey", "aiApiKey"]);
/** 浏览器本地存储里属于本软件的键。 */
const isAppLocalKey = key => typeof key === "string" && (key.startsWith("a-stock-radar") || key === "ai-picks-excluded" || key === "astock:display-density:v1");
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const MIN_PASSWORD_LENGTH = 8;

const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const fail = (code, message) => Object.assign(new Error(message), { code });
const RETRYABLE_RENAME_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const RENAME_WAIT_BUFFER = typeof SharedArrayBuffer === "function" ? new Int32Array(new SharedArrayBuffer(4)) : null;

function renameWithRetrySync(fsApi, sourcePath, targetPath, maxRetries = 3) {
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

function deriveKeyAsync(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(password), salt, 32, SCRYPT, (error, derivedKey) => {
      if (error) reject(error);
      else resolve(derivedKey);
    });
  });
}

// 参数名里任何位置出现这些词都算敏感（authToken、feedToken、privateKey、sign、pwd…），宁可多删；
// 仅豁免常见的纯检索/署名参数 keyword(s) 与 author，避免误伤常规 RSS 地址。
const SENSITIVE_FEED_QUERY = /token|key|secret|auth|pass|pwd|sign|sig|credential/i;
const BENIGN_FEED_QUERY = /^(?:keywords?|author)$/i;

function sanitizeFeedUrlForBackup(rawUrl) {
  if (typeof rawUrl !== "string") return rawUrl;
  let parsed;
  try { parsed = new URL(rawUrl); } catch { return rawUrl; }
  let changed = false;
  if (parsed.username || parsed.password) {
    parsed.username = "";
    parsed.password = "";
    changed = true;
  }
  for (const key of [...parsed.searchParams.keys()]) {
    if (!BENIGN_FEED_QUERY.test(key) && SENSITIVE_FEED_QUERY.test(key)) {
      parsed.searchParams.delete(key);
      changed = true;
    }
  }
  return changed ? parsed.href : rawUrl;
}

/** 去掉密钥：设置里的令牌/Key，模型配置里的 apiKey；未加密备份同时脱敏接口地址与 RSS 地址中的敏感查询参数。 */
function sanitizeStore(name, value, { stripFeedSecrets = true } = {}) {
  if (name === "settings" && isRecord(value)) {
    const copy = { ...value };
    for (const key of SECRET_SETTING_KEYS) delete copy[key];
    if (stripFeedSecrets && typeof copy.aiBaseUrl === "string" && copy.aiBaseUrl) {
      copy.aiBaseUrl = sanitizeFeedUrlForBackup(copy.aiBaseUrl);
    }
    return copy;
  }
  if (name === "ai-profiles" && isRecord(value) && Array.isArray(value.profiles)) {
    return { ...value, profiles: value.profiles.map(profile => {
      if (!isRecord(profile)) return profile;
      const { apiKey: _apiKey, ...rest } = profile;
      if (stripFeedSecrets && typeof rest.baseUrl === "string" && rest.baseUrl) {
        rest.baseUrl = sanitizeFeedUrlForBackup(rest.baseUrl);
      }
      return rest;
    }) };
  }
  if (name === "ai-selection" && stripFeedSecrets && isRecord(value)) {
    const copy = { ...value };
    if (Array.isArray(copy.entries)) {
      copy.entries = copy.entries.map(entry => (
        isRecord(entry) && isRecord(entry.value) && typeof entry.value.baseUrl === "string" && entry.value.baseUrl
          ? { ...entry, value: { ...entry.value, baseUrl: sanitizeFeedUrlForBackup(entry.value.baseUrl) } }
          : entry
      ));
    }
    if (isRecord(copy.picks) && typeof copy.picks.baseUrl === "string" && copy.picks.baseUrl) {
      copy.picks = { ...copy.picks, baseUrl: sanitizeFeedUrlForBackup(copy.picks.baseUrl) };
    }
    if (isRecord(copy.reviews)) {
      copy.reviews = Object.fromEntries(Object.entries(copy.reviews).map(([k, v]) => (
        isRecord(v) && typeof v.baseUrl === "string" && v.baseUrl
          ? [k, { ...v, baseUrl: sanitizeFeedUrlForBackup(v.baseUrl) }]
          : [k, v]
      )));
    }
    return copy;
  }
  if (name === "rss-feeds" && stripFeedSecrets && isRecord(value) && Array.isArray(value.feeds)) {
    return {
      ...value,
      feeds: value.feeds.map(feed => (isRecord(feed) && typeof feed.url === "string"
        ? { ...feed, url: sanitizeFeedUrlForBackup(feed.url) }
        : feed))
    };
  }
  return value;
}

/** 恢复时保留本机密钥。AI 密钥只随原接口来源保留；加密备份已保护的 aiBaseUrl 参数在恢复时原样保留。 */
function mergeForRestore(name, restored, current) {
  if (name === "settings" && isRecord(restored)) {
    const merged = { ...(isRecord(current) ? current : {}), ...sanitizeStore("settings", restored, { stripFeedSecrets: false }) };
    for (const key of SECRET_SETTING_KEYS) {
      const sameEndpoint = key !== "aiApiKey" || sameOrigin(current?.aiBaseUrl, merged.aiBaseUrl);
      if (sameEndpoint && isRecord(current) && current[key] !== undefined) merged[key] = current[key];
      else delete merged[key];
    }
    return merged;
  }
  if (name === "ai-profiles" && isRecord(restored) && Array.isArray(restored.profiles)) {
    const localProfiles = (isRecord(current) && Array.isArray(current.profiles) ? current.profiles : [])
      .filter(profile => isRecord(profile) && profile.apiKey);
    const keys = new Map(localProfiles.map(profile => [profile.id, profile]));
    return { ...restored, profiles: restored.profiles.map(profile => {
      if (!isRecord(profile)) return profile;
      const { apiKey: _ignored, ...rest } = profile;
      if (keys.has(profile.id)) {
        const currentProfile = keys.get(profile.id);
        return sameOrigin(currentProfile.baseUrl, rest.baseUrl)
          ? { ...rest, apiKey: currentProfile.apiKey }
          : rest;
      }
      const fallbackProfile = localProfiles.find(item => sameOrigin(item.baseUrl, rest.baseUrl) && item.model === rest.model)
        || localProfiles.find(item => sameOrigin(item.baseUrl, rest.baseUrl) && item.name === rest.name)
        || localProfiles.find(item => sameOrigin(item.baseUrl, rest.baseUrl));
      return fallbackProfile
        ? { ...rest, apiKey: fallbackProfile.apiKey }
        : rest;
    }) };
  }
  return restored;
}

function buildBackup({ stores, local, appVersion, now = Date.now(), encrypted = false }) {
  const cleanStores = {};
  for (const name of BACKUP_STORES) if (stores[name] !== undefined && stores[name] !== null) cleanStores[name] = sanitizeStore(name, stores[name], { stripFeedSecrets: !encrypted });
  const cleanLocal = {};
  for (const [key, value] of Object.entries(isRecord(local) ? local : {})) if (isAppLocalKey(key) && typeof value === "string") cleanLocal[key] = value;
  return { format: FORMAT, version: VERSION, createdAt: new Date(now).toISOString(), appVersion: String(appVersion || ""), stores: cleanStores, local: cleanLocal };
}

async function encryptPayload(text, password) {
  const pwd = typeof password === "string" ? password : String(password || "");
  if (pwd.length < MIN_PASSWORD_LENGTH) {
    throw fail("BACKUP_PASSWORD_SHORT", "备份加密密码至少需要 8 位字符");
  }
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  let key;
  try {
    key = await deriveKeyAsync(pwd, salt);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
    return { format: FORMAT, version: VERSION, encrypted: true, kdf: "scrypt", salt: salt.toString("base64"), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
  } finally {
    if (Buffer.isBuffer(key)) key.fill(0);
  }
}

/** 编码成文件内容：有密码就加密整个备份。 */
async function encodeBackup(backup, password) {
  const text = JSON.stringify(backup);
  if (!password) return text;
  const encrypted = await encryptPayload(text, password);
  return JSON.stringify({ ...encrypted, createdAt: backup.createdAt, appVersion: backup.appVersion });
}

function decodeEncryptedField(value, expectedBytes) {
  if (typeof value !== "string" || !value || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  const buffer = Buffer.from(value, "base64");
  if (expectedBytes !== undefined ? buffer.length !== expectedBytes : buffer.length === 0) return null;
  return buffer;
}

async function decryptPayload(parsed, password) {
  const salt = decodeEncryptedField(parsed?.salt, 16);
  const iv = decodeEncryptedField(parsed?.iv, 12);
  const tag = decodeEncryptedField(parsed?.tag, 16);
  const data = decodeEncryptedField(parsed?.data);
  if (!salt || !iv || !tag || !data) throw fail("BACKUP_INVALID", "备份加密字段损坏");
  if (!password) throw fail("BACKUP_PASSWORD_REQUIRED", "这个备份有密码，请输入备份密码");
  let key;
  try {
    key = await deriveKeyAsync(String(password), salt);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    throw fail("BACKUP_WRONG_PASSWORD", "备份密码不对");
  } finally {
    if (Buffer.isBuffer(key)) key.fill(0);
  }
}

async function decodeBackup(text, password) {
  let parsed;
  try { parsed = JSON.parse(text); } catch { throw fail("BACKUP_INVALID", "这不是有效的备份文件"); }
  if (!isRecord(parsed) || parsed.format !== FORMAT) throw fail("BACKUP_INVALID", "这不是 A股雷达 的备份文件");
  if (Number(parsed.version) > VERSION) throw fail("BACKUP_TOO_NEW", "备份来自更新版本的软件，请先升级再恢复");
  if (parsed.encrypted) {
    const plain = await decryptPayload(parsed, password);
    try { parsed = JSON.parse(plain); } catch { throw fail("BACKUP_INVALID", "备份内容损坏"); }
    if (!isRecord(parsed) || parsed.format !== FORMAT) throw fail("BACKUP_INVALID", "备份内容损坏");
  }
  if (Number(parsed.version) > VERSION) throw fail("BACKUP_TOO_NEW", "备份来自更新版本的软件，请先升级再恢复");
  if (parsed.version !== VERSION || !isRecord(parsed.stores) || !isRecord(parsed.local) ||
      Object.values(parsed.local).some(value => typeof value !== "string")) {
    throw fail("BACKUP_INVALID", "备份的数据结构不完整，无法恢复");
  }
  return parsed;
}

const pad = value => String(value).padStart(2, "0");
/** 文件名用北京时间，方便在网盘里按名字找。 */
function backupFileName(now = Date.now()) {
  const d = new Date(now + 8 * 3600_000);
  return `${FILE_PREFIX}${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}.json`;
}

const CLOUD_SYNC_SEGMENT_RE =
  /\/mobile documents\/|\/icloud|\/onedrive|\/dropbox|\/google drive|\/坚果云|\/nutstore|\/baidunetdisk/i;

function isCloudSyncFolder(folder, suggestions = []) {
  const trimmed = String(folder || "").trim();
  if (!trimmed) return false;
  const normalized = trimmed.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!normalized) return false;
  const lower = normalized.toLowerCase();
  for (const item of Array.isArray(suggestions) ? suggestions : []) {
    const sp = String(item?.path || "").trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    if (!sp) continue;
    if (lower === sp || lower.startsWith(`${sp}/`)) return true;
  }
  return CLOUD_SYNC_SEGMENT_RE.test(`${normalized}/`);
}

/** 常见网盘同步文件夹（存在才列出）。 */
function suggestFolders({ home = os.homedir(), platform = process.platform, exists = fs.existsSync, readdir = fs.readdirSync } = {}) {
  // 按目标系统拼路径（测试里在 Windows 上也能模拟 macOS 的目录）。
  const path = platform === "win32" ? nodePath.win32 : nodePath.posix;
  const list = [];
  const add = (label, dir) => { if (dir && exists(dir)) list.push({ label, path: path.join(dir, "A股雷达备份") }); };
  if (platform === "darwin") {
    add("iCloud 云盘", path.join(home, "Library", "Mobile Documents", "com~apple~CloudDocs"));
    const cloud = path.join(home, "Library", "CloudStorage");
    let entries = [];
    try { entries = exists(cloud) ? readdir(cloud) : []; } catch { entries = []; }
    for (const name of entries) {
      const base = path.join(cloud, name);
      if (name.startsWith("GoogleDrive-")) {
        const inner = ["我的云端硬盘", "My Drive"].map(part => path.join(base, part)).find(dir => exists(dir));
        add("Google 云端硬盘", inner || base);
      } else if (name.startsWith("OneDrive")) add("OneDrive", base);
      else if (name.startsWith("Dropbox")) add("Dropbox", base);
    }
  } else if (platform === "win32") {
    add("OneDrive", process.env.OneDrive);
    add("Google 云端硬盘", "G:\\我的云端硬盘");
    add("Google 云端硬盘", "G:\\My Drive");
  }
  add("坚果云", path.join(home, "Nutstore Files", "我的坚果云"));
  return list;
}

async function writeTempFileDurableAsync(fsApi, tempPath, content) {
  const fsp = fsApi === fs ? fsApi?.promises : null;
  if (fsp && typeof fsp.open === "function") {
    const handle = await fsp.open(tempPath, "wx", 0o600);
    try {
      await handle.writeFile(content, "utf8");
      if (typeof handle.sync === "function") await handle.sync();
    } finally {
      await handle.close();
    }
    return;
  }
  if (fsp && typeof fsp.writeFile === "function") {
    await fsp.writeFile(tempPath, content, { mode: 0o600, flag: "wx" });
    return;
  }
  writeTempFileDurableSync(fsApi, tempPath, content);
}

async function renameWithRetryIfAsync(fsApi, fromPath, toPath) {
  const fsp = fsApi === fs ? fsApi?.promises : null;
  if (fsp && typeof fsp.rename === "function") {
    let lastError;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await fsp.rename(fromPath, toPath);
        return;
      } catch (error) {
        lastError = error;
        if (!["EBUSY", "EPERM", "EACCES"].includes(error?.code) || attempt === 4) throw error;
        await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)));
      }
    }
    throw lastError;
  }
  renameWithRetrySync(fsApi, fromPath, toPath);
}

async function resolveUniqueBackupNameAsync(fsApi, folder, baseName) {
  const fsp = fsApi === fs ? fsApi?.promises : null;
  if (!fsp || typeof fsp.access !== "function") {
    return resolveUniqueBackupName(fsApi, folder, baseName);
  }
  const exists = async name => {
    try {
      await fsp.access(path.join(folder, name));
      return true;
    } catch {
      return false;
    }
  };
  if (!(await exists(baseName))) return baseName;
  const stem = baseName.replace(/\.json$/, "");
  for (let index = 1; index <= 999; index += 1) {
    const candidate = `${stem}-${index}.json`;
    if (!(await exists(candidate))) return candidate;
  }
  throw fail("BACKUP_COLLISION", "同一秒内的备份文件数量过多，请稍后重试");
}

function writeTempFileDurableSync(fsApi, tempPath, content) {
  if (
    typeof fsApi.openSync === "function"
    && typeof fsApi.writeFileSync === "function"
    && typeof fsApi.fsyncSync === "function"
    && typeof fsApi.closeSync === "function"
  ) {
    const fd = fsApi.openSync(tempPath, "wx", 0o600);
    try {
      fsApi.writeFileSync(fd, content, "utf8");
      fsApi.fsyncSync(fd);
    } finally {
      fsApi.closeSync(fd);
    }
    return;
  }
  fsApi.writeFileSync(tempPath, content, { mode: 0o600, flag: "wx" });
}

function resolveUniqueBackupName(fsApi, folder, baseName) {
  const exists = name => {
    const fullPath = path.join(folder, name);
    return typeof fsApi.existsSync === "function" ? fsApi.existsSync(fullPath) : false;
  };
  if (!exists(baseName)) return baseName;
  const stem = baseName.replace(/\.json$/, "");
  for (let index = 1; index <= 999; index += 1) {
    const candidate = `${stem}-${index}.json`;
    if (!exists(candidate)) return candidate;
  }
  throw fail("BACKUP_COLLISION", "同一秒内的备份文件数量过多，请稍后重试");
}

/**
 * 备份服务：readStore/writeStore 读写 userData 里的 JSON（带校验），config 记文件夹、自动备份开关、密码（已加密）。
 */
function createBackupService({ readStore, writeStore, validateStore, removeStore, readConfig, writeConfig, encryptSecret, decryptSecret, appVersion, getStorageSummary, localMirror = null, isSecretLocked = () => false, now = Date.now, fsApi = fs }) {
  const MIRROR_KEY_RE = /^[a-zA-Z0-9:._-]{1,128}$/;
  let runInFlight = false;
  const secretLocked = () => Boolean(typeof isSecretLocked === "function" && isSecretLocked());
  const lockedError = () => fail("SECRET_STORAGE_LOCKED", "密钥库已锁定，请先输入主密码解锁");
  const resolveSavedPassword = (current, explicitPassword) => {
    if (explicitPassword) return explicitPassword;
    if (!current.password) return "";
    if (secretLocked()) throw lockedError();
    return decryptSecret(current.password);
  };
  const config = () => {
    const value = readConfig();
    const merged = { folder: "", auto: true, keep: DEFAULT_KEEP, lastBackupAt: "", lastError: "", password: "", allowPlaintextCloud: false, ...(isRecord(value) ? value : {}) };
    // 读路径也钳制：配置文件被手改或损坏成 keep:0 / null / 负数时，防止清理逻辑把备份全部删掉。
    const keep = parseKeep(merged.keep);
    merged.keep = keep !== null ? keep : DEFAULT_KEEP;
    merged.allowPlaintextCloud = Boolean(merged.allowPlaintextCloud);
    return merged;
  };
  const listFiles = folder => {
    if (!folder) return [];
    let names = [];
    try { names = fsApi.readdirSync(folder); } catch { return []; }
    const items = [];
    for (const name of names.filter(item => FILE_PATTERN.test(item)).sort(compareBackupNamesDesc)) {
      const fullPath = path.join(folder, name);
      try {
        const stat = fsApi.lstatSync ? fsApi.lstatSync(fullPath) : fsApi.statSync(fullPath);
        if (stat?.isSymbolicLink?.()) continue;
        if (typeof stat?.isFile === "function" && !stat.isFile()) continue;
        items.push({ name, size: Number(stat?.size) || 0 });
      } catch {
        // Skip unreadable or vanished entries instead of exposing symlinks or broken files.
      }
    }
    return items;
  };
  const safeFile = (folder, name) => {
    if (!folder) throw fail("BACKUP_FOLDER", "还没有选择备份文件夹");
    if (!FILE_PATTERN.test(String(name || ""))) throw fail("BACKUP_INVALID", "备份文件名不对");
    return path.join(folder, name);
  };
  const readBackupFile = file => {
    const lstat = fsApi.lstatSync?.(file);
    if (lstat?.isSymbolicLink?.()) {
      throw fail("BACKUP_INVALID", "拒绝读取符号链接备份文件");
    }
    const stat = fsApi.statSync ? fsApi.statSync(file) : lstat;
    if (stat?.isSymbolicLink?.()) {
      throw fail("BACKUP_INVALID", "拒绝读取符号链接备份文件");
    }
    if (lstat && typeof lstat.isFile === "function" && !lstat.isFile()) {
      throw fail("BACKUP_INVALID", "备份路径不是普通文件");
    }
    const size = stat?.size ?? lstat?.size;
    if (typeof size === "number" && size > MAX_FILE_BYTES) {
      throw fail("BACKUP_TOO_LARGE", "备份文件超过 64MB，无法读取");
    }
    return fsApi.readFileSync(file, "utf8");
  };
  const listFilesAsync = async folder => {
    if (!folder) return [];
    const fsp = fsApi === fs ? fsApi?.promises : null;
    if (!fsp || typeof fsp.readdir !== "function") return listFiles(folder);
    let names = [];
    try { names = await fsp.readdir(folder); } catch { return []; }
    const items = [];
    for (const name of names.filter(item => FILE_PATTERN.test(item)).sort(compareBackupNamesDesc)) {
      const fullPath = path.join(folder, name);
      try {
        const stat = typeof fsp.lstat === "function" ? await fsp.lstat(fullPath) : await fsp.stat(fullPath);
        if (stat?.isSymbolicLink?.()) continue;
        if (typeof stat?.isFile === "function" && !stat.isFile()) continue;
        items.push({ name, size: Number(stat?.size) || 0 });
      } catch {
        // Skip unreadable or vanished entries instead of exposing symlinks or broken files.
      }
    }
    return items;
  };
  const readBackupFileAsync = async file => {
    const fsp = fsApi === fs ? fsApi?.promises : null;
    if (!fsp || typeof fsp.readFile !== "function") return readBackupFile(file);
    const lstat = typeof fsp.lstat === "function" ? await fsp.lstat(file) : null;
    if (lstat?.isSymbolicLink?.()) {
      throw fail("BACKUP_INVALID", "拒绝读取符号链接备份文件");
    }
    const stat = typeof fsp.stat === "function" ? await fsp.stat(file) : lstat;
    if (stat?.isSymbolicLink?.()) {
      throw fail("BACKUP_INVALID", "拒绝读取符号链接备份文件");
    }
    if (lstat && typeof lstat.isFile === "function" && !lstat.isFile()) {
      throw fail("BACKUP_INVALID", "备份路径不是普通文件");
    }
    const size = stat?.size ?? lstat?.size;
    if (typeof size === "number" && size > MAX_FILE_BYTES) {
      throw fail("BACKUP_TOO_LARGE", "备份文件超过 64MB，无法读取");
    }
    return fsp.readFile(file, "utf8");
  };
  const buildStatusPayload = (current, files, rawStorageSummary) => {
    let storageSummary;
    if (isRecord(rawStorageSummary)) {
      storageSummary = {
        userDataBytes: Math.max(0, Math.trunc(Number(rawStorageSummary.userDataBytes) || 0)),
        dailyBarsBytes: Math.max(0, Math.trunc(Number(rawStorageSummary.dailyBarsBytes) || 0)),
        dailyBarsCount: Math.max(0, Math.trunc(Number(rawStorageSummary.dailyBarsCount) || 0)),
        webCacheBytes: Math.max(0, Math.trunc(Number(rawStorageSummary.webCacheBytes) || 0))
      };
    }
    return {
      folder: current.folder,
      auto: current.auto !== false,
      keep: current.keep,
      lastBackupAt: current.lastBackupAt,
      lastError: current.lastError,
      hasPassword: Boolean(current.password),
      allowPlaintextCloud: Boolean(current.allowPlaintextCloud),
      files,
      ...(storageSummary ? { storageSummary } : {})
    };
  };
  const status = () => {
    const current = config();
    let raw;
    if (typeof getStorageSummary === "function") {
      try { raw = getStorageSummary(); } catch { raw = undefined; }
    }
    return buildStatusPayload(current, listFiles(current.folder), raw);
  };
  const statusAsync = async () => {
    const current = config();
    const [files, raw] = await Promise.all([
      listFilesAsync(current.folder),
      typeof getStorageSummary === "function"
        ? Promise.resolve().then(() => getStorageSummary()).catch(() => undefined)
        : Promise.resolve(undefined)
    ]);
    return buildStatusPayload(current, files, raw);
  };

  function planStores(backup) {
    const plan = [];
    for (const store of BACKUP_STORES) {
      if (backup.stores[store] === undefined) {
        if (store !== "settings" && store !== "ai-profiles" && typeof removeStore === "function") {
          const prev = readStore(store);
          if (prev !== null && prev !== undefined) plan.push({ store, prev, remove: true });
        }
        continue;
      }
      const prev = readStore(store);
      const merged = mergeForRestore(store, backup.stores[store], prev);
      if (typeof validateStore === "function" && !validateStore(store, merged)) {
        throw fail("BACKUP_INVALID", `备份里的「${store}」数据格式不对，已取消恢复`);
      }
      plan.push({ store, prev, merged });
    }
    return plan;
  }

  function validateLocalMirrorQuota(local) {
    if (!localMirror) return;
    const nextLocal = isRecord(local) ? local : {};
    const incomingKeys = Object.keys(nextLocal).filter(
      key => isAppLocalKey(key) && typeof nextLocal[key] === "string" && MIRROR_KEY_RE.test(key)
    );
    const preservedKeys = typeof localMirror.keys === "function"
      ? localMirror.keys().filter(key => !isAppLocalKey(key))
      : [];
    if (preservedKeys.length + incomingKeys.length > MIRROR_MAX_KEYS) {
      throw fail("BACKUP_TOO_LARGE", `备份中的本地数据键数量超出上限（最多 ${MIRROR_MAX_KEYS} 项），已取消恢复`);
    }
    let totalBytes = 0;
    for (const key of preservedKeys) {
      const existing = typeof localMirror.get === "function" ? localMirror.get(key) : null;
      if (typeof existing === "string") totalBytes += Buffer.byteLength(existing, "utf8");
    }
    for (const key of incomingKeys) {
      const bytes = Buffer.byteLength(nextLocal[key], "utf8");
      if (bytes > MIRROR_MAX_VALUE_BYTES) {
        throw fail("BACKUP_TOO_LARGE", `备份中的本地数据项「${key}」超过 32MB 上限，已取消恢复`);
      }
      totalBytes += bytes;
    }
    if (totalBytes > MIRROR_MAX_TOTAL_BYTES) {
      throw fail("BACKUP_TOO_LARGE", "备份中的本地数据总容量超过 128MB 上限，已取消恢复");
    }
  }

  async function prepareRestore(name, password) {
    if (runInFlight) throw fail("BACKUP_BUSY", "正在执行备份或恢复，请稍后再试");
    const current = config();
    if (!current.folder) throw fail("BACKUP_FOLDER", "还没有选择备份文件夹");
    runInFlight = true;
    try {
      const file = safeFile(current.folder, name);
      const text = await readBackupFileAsync(file);
      const backup = await decodeBackup(text, resolveSavedPassword(current, password));
      planStores(backup);
      const local = Object.fromEntries(Object.entries(backup.local).filter(([key, value]) => isAppLocalKey(key) && typeof value === "string"));
      validateLocalMirrorQuota(local);
      return { ...backup, local };
    } finally {
      runInFlight = false;
    }
  }

  function syncLocalMirror(local) {
    if (!localMirror) return;
    const nextLocal = isRecord(local) ? local : {};
    const existingKeys = localMirror.keys().filter(isAppLocalKey);
    const incomingKeys = Object.keys(nextLocal).filter(
      key => isAppLocalKey(key) && typeof nextLocal[key] === "string" && MIRROR_KEY_RE.test(key)
    );
    const incomingSet = new Set(incomingKeys);
    const entriesToSet = incomingKeys.map(key => [key, nextLocal[key]]);
    const keysToRemove = existingKeys.filter(key => !incomingSet.has(key));
    if (typeof localMirror.replaceKeys === "function") {
      localMirror.replaceKeys(entriesToSet, keysToRemove);
      return;
    }
    const keys = [...new Set([...existingKeys, ...incomingKeys])];
    const previous = keys.map(key => [key, localMirror.get(key)]);
    const restore = () => {
      for (const [key, value] of previous) {
        try { if (typeof value === "string") localMirror.set(key, value); else localMirror.remove(key); } catch { /* 尽力回滚 */ }
      }
    };
    try {
      for (const key of keys) {
        if (typeof nextLocal[key] === "string" && MIRROR_KEY_RE.test(key)) localMirror.set(key, nextLocal[key]);
        else localMirror.remove(key);
      }
    } catch (error) {
      restore();
      throw error;
    }
  }

  async function applyRestore(backup) {
    if (runInFlight) throw fail("BACKUP_BUSY", "正在执行备份或恢复，请稍后再试");
    runInFlight = true;
    try {
      const plan = planStores(backup);
      const written = [];
      try {
        for (const item of plan) {
          if (item.remove) removeStore(item.store);
          else writeStore(item.store, item.merged);
          written.push(item);
        }
        syncLocalMirror(backup.local);
      } catch (error) {
        for (let i = written.length - 1; i >= 0; i -= 1) {
          const item = written[i];
          try {
            if (item.prev !== null && item.prev !== undefined) writeStore(item.store, item.prev);
            else if (typeof removeStore === "function") removeStore(item.store);
            else writeStore(item.store, item.prev);
          } catch { /* 回滚尽力而为，保留原始错误 */ }
        }
        throw error;
      }
      return { createdAt: backup.createdAt, stores: written.filter(item => !item.remove).map(item => item.store), local: backup.local };
    } finally {
      runInFlight = false;
    }
  }

  return {
    status,
    statusAsync,
    suggestions: () => suggestFolders(),
    configure(patch) {
      const current = config();
      const next = { ...current };
      if (typeof patch?.folder === "string") {
        const folder = patch.folder.trim();
        if (folder && !path.isAbsolute(folder)) throw fail("BACKUP_FOLDER", "请选择一个完整的文件夹路径");
        if (folder !== current.folder) next.allowPlaintextCloud = false;
        next.folder = folder;
      }
      if (typeof patch?.auto === "boolean") next.auto = patch.auto;
      if (typeof patch?.allowPlaintextCloud === "boolean") next.allowPlaintextCloud = patch.allowPlaintextCloud;
      const parsedKeep = parseKeep(patch?.keep);
      if (parsedKeep !== null) next.keep = parsedKeep;
      if (typeof patch?.password === "string") {
        if (current.password && patch.password === "" && secretLocked()) {
          throw lockedError();
        }
        if (patch.password.length > 0 && patch.password.length < MIN_PASSWORD_LENGTH) {
          throw fail("BACKUP_PASSWORD_SHORT", "备份加密密码至少需要 8 位字符");
        }
        if (patch.password.length > 200) throw fail("BACKUP_PASSWORD_TOO_LONG", "备份密码最多 200 个字符，请缩短后再试");
        next.password = patch.password ? encryptSecret(patch.password) : "";
        if (patch.password) next.allowPlaintextCloud = false;
      }
      writeConfig(next);
      return status();
    },
    /** local：渲染进程本地存储里本软件的键值。 */
    async run(local, { reason = "manual" } = {}) {
      if (runInFlight) throw fail("BACKUP_BUSY", "正在执行备份，请稍后再试");
      const current = config();
      if (!current.folder) throw fail("BACKUP_FOLDER", "还没有选择备份文件夹");
      if (current.password && secretLocked()) throw lockedError();
      if (!current.password && !current.allowPlaintextCloud && isCloudSyncFolder(current.folder, suggestFolders())) {
        throw fail("BACKUP_CLOUD_PLAINTEXT_BLOCKED", "网盘同步目录未设置备份密码：请先设置加密密码，或在备份设置中确认明文风险");
      }
      runInFlight = true;
      try {
        if (fsApi === fs && fsApi?.promises?.mkdir) await fsApi.promises.mkdir(current.folder, { recursive: true, mode: 0o700 });
        else fsApi.mkdirSync(current.folder, { recursive: true, mode: 0o700 });
        const stores = {};
        for (const name of BACKUP_STORES) stores[name] = readStore(name);
        const mergedLocal = {};
        if (localMirror) {
          try {
            if (typeof localMirror.entries === "function") {
              for (const [key, value] of localMirror.entries("")) {
                if (isAppLocalKey(key) && typeof value === "string") mergedLocal[key] = value;
              }
            } else {
              for (const key of localMirror.keys()) {
                if (!isAppLocalKey(key)) continue;
                const value = localMirror.get(key);
                if (typeof value === "string") mergedLocal[key] = value;
              }
            }
          } catch {
            // 读取 SQLite 镜像失败时降级使用渲染进程传入的 local，不阻塞备份
          }
        }
        if (isRecord(local)) {
          for (const [key, value] of Object.entries(local)) {
            if (typeof value === "string") mergedLocal[key] = value;
          }
        }
        let password = "";
        if (current.password) {
          if (secretLocked()) throw lockedError();
          password = decryptSecret(current.password);
          if (!password) throw fail("BACKUP_PASSWORD_UNREADABLE", "无法读取已保存的备份密码，请重新设置备份密码后再试");
        }
        const backup = buildBackup({ stores, local: mergedLocal, appVersion, now: now(), encrypted: Boolean(password) });
        const content = await encodeBackup(backup, password);
        const contentBytes = Buffer.byteLength(content);
        if (contentBytes > MAX_FILE_BYTES) throw fail("BACKUP_TOO_LARGE", "备份超过 64MB，请先清理 AI 对话或回测历史");
        const name = await resolveUniqueBackupNameAsync(fsApi, current.folder, backupFileName(now()));
        const file = path.join(current.folder, name);
        const temp = path.join(current.folder, `.${name}.${process.pid}.${crypto.randomUUID()}.part`);
        try {
          await writeTempFileDurableAsync(fsApi, temp, content);
          await renameWithRetryIfAsync(fsApi, temp, file);
        } finally {
          try {
            if (fsApi === fs && fsApi?.promises?.rm) await fsApi.promises.rm(temp, { force: true });
            else if (!fsApi.existsSync || fsApi.existsSync(temp)) fsApi.unlinkSync?.(temp);
          } catch { /* 清理临时文件失败不覆盖原始错误 */ }
        }
        // 只保留最近 keep 份（只删本软件按规则命名的备份文件）。
        const keepLimit = config().keep;
        const currentFiles = await listFilesAsync(current.folder);
        for (const old of currentFiles.slice(keepLimit)) {
          try {
            const oldPath = path.join(current.folder, old.name);
            if (fsApi === fs && fsApi?.promises?.unlink) await fsApi.promises.unlink(oldPath);
            else fsApi.unlinkSync(oldPath);
          } catch { /* 网盘占用时下次再删 */ }
        }
        const latest = config();
        writeConfig({ ...latest, lastBackupAt: new Date(now()).toISOString(), lastError: "" });
        return { name, size: contentBytes, reason, status: await statusAsync() };
      } catch (error) {
        if (error?.code !== "SECRET_STORAGE_LOCKED") {
          try {
            const latest = config();
            writeConfig({ ...latest, lastError: String(error?.message || error).slice(0, 200) });
          } catch {
            // 写配置失败不能覆盖原始备份错误
          }
        }
        throw error;
      } finally {
        runInFlight = false;
      }
    },
    /** 读出备份内容（不写入），用于恢复前预览。 */
    async inspect(name, password) {
      const current = config();
      if (!current.folder) throw fail("BACKUP_FOLDER", "还没有选择备份文件夹");
      const file = safeFile(current.folder, name);
      const text = await readBackupFileAsync(file);
      const backup = await decodeBackup(text, resolveSavedPassword(current, password));
      return { createdAt: backup.createdAt, appVersion: backup.appVersion, stores: Object.keys(backup.stores), localKeys: Object.keys(backup.local).length };
    },
    prepareRestore,
    applyRestore,
    restore: async (name, password) => applyRestore(await prepareRestore(name, password))
  };
}

module.exports = { BACKUP_STORES, FILE_PATTERN, buildBackup, decryptPayload, encodeBackup, decodeBackup, sanitizeStore, mergeForRestore, suggestFolders, isCloudSyncFolder, createBackupService, isAppLocalKey };
