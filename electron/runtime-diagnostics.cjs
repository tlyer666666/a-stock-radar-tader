"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { redactRuntimeText } = require("./security-policy.cjs");

const RUNTIME_LOG_MAX_BYTES = 512 * 1024;
const DEFAULT_RUNTIME_LOG_DEDUPE_MS = 15_000;
const MAX_ASYNC_QUEUE_ITEMS = 256;
const MAX_ASYNC_QUEUE_BYTES = 2 * RUNTIME_LOG_MAX_BYTES;

function safeText(value) {
  try {
    return redactRuntimeText(value);
  } catch {
    return "[unprintable diagnostic]";
  }
}

function errorString(error, key, fallback) {
  try {
    // Read once: user-defined accessors can throw or change on the next read.
    const value = error[key];
    return typeof value === "string" ? value : fallback;
  } catch {
    return fallback;
  }
}

function describeRuntimeError(error) {
  if (!error || typeof error !== "object") return `non-error ${typeof error}`;
  const stack = errorString(error, "stack", "");
  if (stack) return safeText(stack);
  const name = errorString(error, "name", "Error");
  const message = errorString(error, "message", "no message");
  return safeText(`${name}: ${message}`);
}

function createRuntimeLogger({
  isEnabled,
  getDirectory,
  debugLog = () => {},
  async: useAsync = false,
  dedupeWindowMs = 0,
  now = () => Date.now()
}) {
  const effectiveDedupeMs = Number.isFinite(Number(dedupeWindowMs)) && Number(dedupeWindowMs) > 0
    ? Math.trunc(Number(dedupeWindowMs))
    : 0;

  let trackedPath = "";
  let trackedSize = null;
  let modeTightened = false;
  let dedupeState = null;
  const asyncQueue = [];
  let asyncQueueBytes = 0;
  let drainPromise = null;

  const currentTimestamp = () => {
    try {
      const value = Number(now());
      return Number.isFinite(value) ? Math.trunc(value) : Date.now();
    } catch {
      return Date.now();
    }
  };

  const resetTrackedState = () => {
    trackedSize = null;
    modeTightened = false;
  };

  const prepareSyncWrite = (logPath, nextBytes) => {
    if (nextBytes > RUNTIME_LOG_MAX_BYTES) return false;
    if (trackedPath !== logPath) {
      trackedPath = logPath;
      resetTrackedState();
    }
    if (trackedSize !== null && trackedSize + nextBytes <= RUNTIME_LOG_MAX_BYTES) {
      return true;
    }
    resetTrackedState();
    try {
      let stat = null;
      try {
        stat = fs.lstatSync(logPath);
      } catch (error) {
        if (error?.code !== "ENOENT") return false;
      }
      if (!stat) {
        trackedSize = 0;
        return true;
      }
      if (stat.isSymbolicLink() || !stat.isFile()) return false;
      if (stat.size + nextBytes <= RUNTIME_LOG_MAX_BYTES) {
        trackedSize = stat.size;
        return true;
      }
      const rotatedPath = `${logPath}.1`;
      if (fs.existsSync(rotatedPath)) fs.unlinkSync(rotatedPath);
      fs.renameSync(logPath, rotatedPath);
      trackedSize = 0;
      modeTightened = false;
      return true;
    } catch {
      // Keep the budget even when disk permissions or an unknown obstacle prevent rotation.
      resetTrackedState();
      return false;
    }
  };

  const writeBufferSync = (logPath, payload) => {
    try {
      if (!prepareSyncWrite(logPath, payload.byteLength)) return;
      const noFollow = fs.constants?.O_NOFOLLOW || 0;
      const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | noFollow;
      const fd = fs.openSync(logPath, flags, 0o600);
      try {
        fs.writeSync(fd, payload);
      } finally {
        fs.closeSync(fd);
      }
      if (trackedSize !== null) trackedSize += payload.byteLength;
      if (process.platform !== "win32" && !modeTightened) {
        try {
          if (!fs.lstatSync(logPath).isSymbolicLink()) {
            fs.chmodSync(logPath, 0o600);
            modeTightened = true;
          }
        } catch { /* best-effort permission hardening */ }
      }
    } catch {
      resetTrackedState();
    }
  };

  const prepareAsyncWrite = async (logPath, nextBytes) => {
    if (nextBytes > RUNTIME_LOG_MAX_BYTES) return false;
    if (trackedPath !== logPath) {
      trackedPath = logPath;
      resetTrackedState();
    }
    if (trackedSize !== null && trackedSize + nextBytes <= RUNTIME_LOG_MAX_BYTES) {
      return true;
    }
    resetTrackedState();
    try {
      let stat = null;
      try {
        stat = await fs.promises.lstat(logPath);
      } catch (error) {
        if (error?.code !== "ENOENT") return false;
      }
      if (!stat) {
        trackedSize = 0;
        return true;
      }
      if (stat.isSymbolicLink() || !stat.isFile()) return false;
      if (stat.size + nextBytes <= RUNTIME_LOG_MAX_BYTES) {
        trackedSize = stat.size;
        return true;
      }
      const rotatedPath = `${logPath}.1`;
      try {
        await fs.promises.lstat(rotatedPath);
        await fs.promises.unlink(rotatedPath);
      } catch (unlinkErr) {
        if (unlinkErr?.code !== "ENOENT") return false;
      }
      await fs.promises.rename(logPath, rotatedPath);
      trackedSize = 0;
      modeTightened = false;
      return true;
    } catch {
      resetTrackedState();
      return false;
    }
  };

  const writeBufferAsync = async (logPath, payload) => {
    try {
      if (!(await prepareAsyncWrite(logPath, payload.byteLength))) return;
      const noFollow = fs.constants?.O_NOFOLLOW || 0;
      const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | noFollow;
      const handle = await fs.promises.open(logPath, flags, 0o600);
      try {
        await handle.write(payload);
      } finally {
        await handle.close();
      }
      if (trackedSize !== null) trackedSize += payload.byteLength;
      if (process.platform !== "win32" && !modeTightened) {
        try {
          const stat = await fs.promises.lstat(logPath);
          if (!stat.isSymbolicLink()) {
            await fs.promises.chmod(logPath, 0o600);
            modeTightened = true;
          }
        } catch { /* best-effort permission hardening */ }
      }
    } catch {
      resetTrackedState();
    }
  };

  const ensureAsyncDrain = () => {
    if (drainPromise) return drainPromise;
    drainPromise = (async () => {
      await new Promise((resolve) => setImmediate(resolve));
      while (asyncQueue.length > 0) {
        const first = asyncQueue.shift();
        asyncQueueBytes = Math.max(0, asyncQueueBytes - first.payload.byteLength);
        if (first.payload.byteLength > RUNTIME_LOG_MAX_BYTES) continue;
        const chunks = [first.payload];
        let batchBytes = first.payload.byteLength;
        while (
          asyncQueue.length > 0
          && asyncQueue[0].logPath === first.logPath
          && batchBytes + asyncQueue[0].payload.byteLength <= RUNTIME_LOG_MAX_BYTES
          && (trackedPath === first.logPath && trackedSize !== null
            ? trackedSize + batchBytes + asyncQueue[0].payload.byteLength <= RUNTIME_LOG_MAX_BYTES
            : batchBytes + asyncQueue[0].payload.byteLength <= 64 * 1024)
        ) {
          const next = asyncQueue.shift();
          asyncQueueBytes = Math.max(0, asyncQueueBytes - next.payload.byteLength);
          chunks.push(next.payload);
          batchBytes += next.payload.byteLength;
        }
        const combined = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, batchBytes);
        await writeBufferAsync(first.logPath, combined);
      }
    })().catch(() => {}).finally(() => {
      drainPromise = null;
      if (asyncQueue.length > 0) void ensureAsyncDrain();
    });
    return drainPromise;
  };

  const dispatchBuffer = (logPath, payload, forceSync = false) => {
    if (!useAsync || forceSync) {
      if (forceSync && asyncQueue.length > 0) {
        const pending = asyncQueue.splice(0, asyncQueue.length);
        asyncQueueBytes = 0;
        for (const item of pending) writeBufferSync(item.logPath, item.payload);
      }
      writeBufferSync(logPath, payload);
      return;
    }
    if (payload.byteLength > RUNTIME_LOG_MAX_BYTES) return;
    while (
      asyncQueue.length >= MAX_ASYNC_QUEUE_ITEMS
      || (asyncQueue.length > 0 && asyncQueueBytes + payload.byteLength > MAX_ASYNC_QUEUE_BYTES)
    ) {
      const dropped = asyncQueue.shift();
      asyncQueueBytes = Math.max(0, asyncQueueBytes - dropped.payload.byteLength);
    }
    asyncQueue.push({ logPath, payload });
    asyncQueueBytes += payload.byteLength;
    void ensureAsyncDrain();
  };

  const clearDedupeTimer = () => {
    if (dedupeState?.timer) {
      try { clearTimeout(dedupeState.timer); } catch { /* ignore */ }
      dedupeState.timer = null;
    }
  };

  const emitDedupeSummary = (atMs, forceSync = false) => {
    if (!dedupeState) return;
    const snapshot = dedupeState;
    clearDedupeTimer();
    dedupeState = null;
    if (snapshot.count <= 0) return;
    const stamp = new Date(atMs).toISOString();
    const metaPart = snapshot.detailMetadata ? ` ${snapshot.detailMetadata}` : "";
    const entry = `${stamp} ${snapshot.event}${metaPart} [repeated ${snapshot.count} times]\n${snapshot.headline}\n`;
    dispatchBuffer(snapshot.logPath, Buffer.from(entry, "utf8"), forceSync);
  };

  function runtimeErrorLog(eventName, error, metadata = "") {
    // This boundary includes serialization and environment access, not only I/O:
    // error reporting must never create a second uncaught failure.
    try {
      const event = safeText(eventName).replace(/[\r\n]+/g, " ").slice(0, 80);
      const detailMetadata = safeText(metadata).replace(/[\r\n]+/g, " ").slice(0, 320);
      try { debugLog(`runtime-error ${event} ${detailMetadata}`); } catch { /* independent sink */ }
      if (!isEnabled()) return;
      const detail = describeRuntimeError(error);
      const headline = detail.split("\n", 1)[0] || detail;
      const ts = currentTimestamp();
      const logPath = path.join(getDirectory(), "runtime-errors.log");
      const forceSync = event === "uncaughtException";

      if (effectiveDedupeMs > 0) {
        const dedupeKey = `${logPath}\0${event}\0${detailMetadata}\0${headline}`;
        if (dedupeState) {
          const age = ts - dedupeState.windowStart;
          if (dedupeState.key === dedupeKey && age >= 0 && age < effectiveDedupeMs && !forceSync) {
            dedupeState.count += 1;
            if (!dedupeState.timer && typeof setTimeout === "function") {
              const waitMs = Math.max(1, effectiveDedupeMs - age);
              const timer = setTimeout(() => {
                try {
                  if (dedupeState?.timer === timer) emitDedupeSummary(currentTimestamp(), false);
                } catch { /* ignore */ }
              }, waitMs);
              timer?.unref?.();
              dedupeState.timer = timer;
            }
            return;
          }
          emitDedupeSummary(ts, forceSync);
        }
        dedupeState = {
          key: dedupeKey,
          logPath,
          event,
          detailMetadata,
          headline,
          windowStart: ts,
          count: 0,
          timer: null
        };
      }

      const entry = `${new Date(ts).toISOString()} ${event}${detailMetadata ? ` ${detailMetadata}` : ""}\n${detail}\n`;
      const payload = Buffer.from(entry, "utf8");
      dispatchBuffer(logPath, payload, forceSync);
    } catch {
      // Diagnostics cannot depend on a readable profile or writable disk.
    }
  }

  async function flush() {
    try {
      if (dedupeState) {
        emitDedupeSummary(currentTimestamp(), !useAsync);
      }
      while (drainPromise || asyncQueue.length > 0) {
        await (drainPromise || ensureAsyncDrain());
      }
    } catch {
      // Diagnostics flush must never throw.
    }
  }

  runtimeErrorLog.flush = flush;
  return runtimeErrorLog;
}

module.exports = {
  createRuntimeLogger,
  RUNTIME_LOG_MAX_BYTES,
  DEFAULT_RUNTIME_LOG_DEDUPE_MS
};
