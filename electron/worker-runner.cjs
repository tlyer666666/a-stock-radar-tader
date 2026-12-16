'use strict';

const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { performance } = require('node:perf_hooks');

function busyError(message = '计算任务繁忙，请等待当前任务结束后重试') {
  return Object.assign(new Error(message), { code: 'SERVICE_BUSY' });
}

// A slot belongs to the physical worker until exit/termination has completed,
// even when its caller has already been rejected by cancellation or timeout.
// worker 里抛出的错误只能以纯数据跨线程：重建时带回 name/code（白名单字符），
// 否则 TypeError 这类内部 bug 会被当成用户级错误原样展示，按类型分支的逻辑也全部失效。
function workerFailure(message) {
  const error = new Error(String(message?.error || '工作线程计算失败'));
  if (typeof message?.name === 'string' && /^[A-Za-z]{1,40}$/.test(message.name)) error.name = message.name;
  if (typeof message?.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(message.code)) error.code = message.code;
  return error;
}
// runner 自己的超时和 job 层超时是同一件事：统一成 JOB_TIMEOUT，界面才会给出「可重试」。
function timeoutFailure(message) {
  return Object.assign(new Error(message), { name: 'TimeoutError', code: 'JOB_TIMEOUT' });
}
function createWorkerRunner({
  WorkerClass = Worker,
  maxConcurrent = 2,
  maxQueued = 4,
  timeoutMs = 120000,
  idleTtlMs = 30000,
  now = () => performance.now()
} = {}) {
  const active = new Set();
  const queue = [];
  const idlePool = new Set();
  const terminatingIdle = new Set();
  const supportsPostMessage = typeof WorkerClass?.prototype?.postMessage === 'function';
  let closed = false;
  let closingReason;
  let shutdownPromise;
  let pumping = false;

  const isReusableJob = job => Boolean(job.reuse === true && supportsPostMessage);

  function takeIdleWorker(filename) {
    for (const entry of idlePool) {
      if (entry.filename === filename) {
        idlePool.delete(entry);
        if (entry.timer) clearTimeout(entry.timer);
        entry.detachIdleListeners?.();
        entry.worker.ref?.();
        return entry;
      }
    }
    return null;
  }

  function terminatePhysicalWorker(worker, detachListeners = null) {
    detachListeners?.();
    const ignoreError = () => {};
    worker.on('error', ignoreError);
    let termPromise;
    try {
      termPromise = Promise.resolve(worker.terminate()).then(() => undefined, () => undefined);
    } catch {
      termPromise = Promise.resolve();
    }
    terminatingIdle.add(termPromise);
    termPromise.finally(() => {
      worker.removeListener('error', ignoreError);
      terminatingIdle.delete(termPromise);
      if (!closed) pump();
    });
    return termPromise;
  }

  function evictIdleEntry(entry) {
    if (!idlePool.delete(entry)) return Promise.resolve();
    if (entry.timer) clearTimeout(entry.timer);
    return terminatePhysicalWorker(entry.worker, entry.detachIdleListeners);
  }

  function parkWarmWorker(filename, worker, benchmarkKeys) {
    if (closed || active.size + idlePool.size + terminatingIdle.size >= maxConcurrent) {
      terminatePhysicalWorker(worker);
      return;
    }
    const entry = { filename, worker, benchmarkKeys, timer: null, detachIdleListeners: null };
    const onIdleError = () => {
      if (idlePool.delete(entry)) {
        if (entry.timer) clearTimeout(entry.timer);
        entry.detachIdleListeners?.();
        if (!closed) pump();
      }
    };
    const onIdleExit = () => {
      if (idlePool.delete(entry)) {
        if (entry.timer) clearTimeout(entry.timer);
        entry.detachIdleListeners?.();
        if (!closed) pump();
      }
    };
    entry.detachIdleListeners = () => {
      worker.removeListener('error', onIdleError);
      worker.removeListener('exit', onIdleExit);
    };
    worker.on('error', onIdleError);
    worker.once('exit', onIdleExit);
    worker.unref?.();
    if (Number.isFinite(idleTtlMs) && idleTtlMs > 0) {
      entry.timer = setTimeout(() => { void evictIdleEntry(entry); }, idleTtlMs);
      entry.timer?.unref?.();
    }
    idlePool.add(entry);
  }

  function prepareWarmPayload(job, rawPayload) {
    if (
      rawPayload
      && typeof rawPayload === 'object'
      && typeof rawPayload.benchmarkKey === 'string'
      && rawPayload.benchmarkKey
      && Array.isArray(rawPayload.benchmarkRows)
      && job.benchmarkKeys instanceof Set
    ) {
      const key = rawPayload.benchmarkKey;
      if (job.benchmarkKeys.has(key)) {
        job.benchmarkKeys.delete(key);
        job.benchmarkKeys.add(key);
        const { benchmarkRows: _omitted, ...slimPayload } = rawPayload;
        return slimPayload;
      }
      job.benchmarkKeys.add(key);
      if (job.benchmarkKeys.size > 2) {
        job.benchmarkKeys.delete(job.benchmarkKeys.keys().next().value);
      }
    }
    return rawPayload;
  }

  function release(job) {
    if (job.released) return;
    job.released = true;
    job.data = undefined;
    job.worker?.removeAllListeners();
    active.delete(job);
    job.release();
    pump();
  }

  function finish(job, outcome, exited = false) {
    if (!job.settled) {
      job.settled = true;
      clearTimeout(job.timer);
      job.signal?.removeEventListener('abort', job.abort);
      // AbortSignal reasons may legitimately be null, false, 0 or ''. Presence
      // of an error outcome, rather than its truthiness, determines rejection.
      if (Object.hasOwn(outcome, 'error')) job.reject(outcome.error);
      else job.resolve(outcome.value);
    }
    if (job.released) return;
    if (!job.worker) {
      const index = queue.indexOf(job);
      if (index >= 0) queue.splice(index, 1);
      release(job);
    } else if (exited) {
      release(job);
    } else if (!job.terminating) {
      job.terminating = true;
      // Keep the error listener attached while terminate() is in progress.
      // The slot is released only after actual exit, never on caller settlement.
      try {
        Promise.resolve(job.worker.terminate()).then(() => release(job), () => {
          // A failed termination has not proved physical exit. Retain ownership
          // and the exit/error listeners instead of admitting another worker.
        });
      } catch {
        // As above, only a later exit can release this worker's slot.
      }
    }
  }

  function dispatchWarmJob(job) {
    const payload = prepareWarmPayload(job, job.data);
    job.data = undefined;
    const warmWorker = job.worker;
    let onMessage;
    let onError;
    let onExit;
    const detachJobListeners = () => {
      warmWorker.removeListener('message', onMessage);
      warmWorker.removeListener('error', onError);
      warmWorker.removeListener('exit', onExit);
    };
    onMessage = message => {
      if (job.settled || closed || now() >= job.deadlineAt) {
        finish(job, { error: closed ? closingReason : timeoutFailure(job.timeoutMessage) });
        return;
      }
      detachJobListeners();
      const outcome = message?.ok ? { value: message.value } : { error: workerFailure(message) };
      const warmKeys = job.benchmarkKeys;
      const warmFile = job.filename;
      job.settled = true;
      clearTimeout(job.timer);
      job.signal?.removeEventListener('abort', job.abort);
      if (Object.hasOwn(outcome, 'error')) job.reject(outcome.error);
      else job.resolve(outcome.value);
      job.released = true;
      job.data = undefined;
      job.worker = null;
      active.delete(job);
      parkWarmWorker(warmFile, warmWorker, warmKeys);
      job.release();
      pump();
    };
    onError = error => finish(job, { error });
    onExit = code => finish(job, {
      error: new Error(`工作线程退出且未返回结果（退出码 ${code}）`)
    }, true);
    warmWorker.once('message', onMessage);
    warmWorker.on('error', onError);
    warmWorker.once('exit', onExit);
    try {
      warmWorker.postMessage(payload);
    } catch (error) {
      finish(job, { error });
    }
  }

  function pump() {
    if (closed || pumping) return;
    pumping = true;
    try {
      // Expiry can precede its timer callback; remove expired inputs even when
      // all physical workers are still occupied. finish() must not recurse.
      for (const job of [...queue]) if (now() >= job.deadlineAt) finish(job, { error: timeoutFailure(job.timeoutMessage) });
      while (active.size < maxConcurrent && queue.length) {
        const candidate = queue[0];
        if (candidate.settled) {
          queue.shift();
          continue;
        }
        if (now() >= candidate.deadlineAt) {
          queue.shift();
          finish(candidate, { error: timeoutFailure(candidate.timeoutMessage) });
          continue;
        }
        if (isReusableJob(candidate)) {
          const warm = takeIdleWorker(candidate.filename);
          if (warm) {
            const job = queue.shift();
            active.add(job);
            job.worker = warm.worker;
            job.reusable = true;
            job.benchmarkKeys = warm.benchmarkKeys;
            dispatchWarmJob(job);
            continue;
          }
        }
        if (active.size + idlePool.size + terminatingIdle.size >= maxConcurrent) {
          if (idlePool.size > 0) {
            const victim = idlePool.values().next().value;
            void evictIdleEntry(victim);
          }
          break;
        }
        const job = queue.shift();
        active.add(job);
        if (isReusableJob(job)) {
          job.reusable = true;
          job.benchmarkKeys = new Set();
          try {
            job.worker = new WorkerClass(job.filename, { workerData: { __persistentWorker: true } });
          } catch (error) {
            job.data = undefined;
            finish(job, { error });
            continue;
          }
          dispatchWarmJob(job);
          continue;
        }
        try {
          job.worker = new WorkerClass(job.filename, { workerData: job.data });
          job.data = undefined;
        } catch (error) {
          finish(job, { error });
          continue;
        }
        job.worker.once('message', message => {
          if (now() >= job.deadlineAt) finish(job, { error: timeoutFailure(job.timeoutMessage) });
          else if (message?.ok) finish(job, { value: message.value });
          else finish(job, { error: workerFailure(message) });
        });
        job.worker.on('error', error => finish(job, { error }));
        job.worker.once('exit', code => finish(job, {
          error: new Error(`工作线程退出且未返回结果（退出码 ${code}）`)
        }, true));
      }
    } finally {
      pumping = false;
    }
  }

  return {
    run(filename, data, { signal, timeoutMs: perJobTimeoutMs, timeoutMessage = '计算超时，已停止任务以保证软件可用', reuse = false } = {}) {
      const rejected = error => Object.defineProperty(Promise.reject(error), 'drained', { value: Promise.resolve() });
      if (closed) return rejected(closingReason);
      if (signal?.aborted) return rejected(signal.reason);
      pump();
      if (active.size + terminatingIdle.size >= maxConcurrent && queue.length >= maxQueued) return rejected(busyError());
      let physicalDrain;
      const result = new Promise((resolve, reject) => {
        const job = { filename, data, signal, resolve, reject, reuse: reuse === true, settled: false, released: false };
        job.done = new Promise(release => { job.release = release; });
        physicalDrain = job.done;
        job.abort = () => finish(job, { error: signal.reason });
        // E-01: 允许逐次覆盖超时。原实现只有 runner 级默认值（120s），
        // 而全市场扫描的 job 预算是 600s —— 内层先到期，长扫描必然被误杀。
        // 逐次覆盖让每个派发点按自己的任务预算设置，而不是共用 120s。
        const effectiveTimeoutMs = Number.isFinite(perJobTimeoutMs) && perJobTimeoutMs > 0
          ? perJobTimeoutMs
          : timeoutMs;
        job.deadlineAt = now() + effectiveTimeoutMs;
        job.timeoutMessage = timeoutMessage;
        job.timer = setTimeout(() => finish(job, { error: timeoutFailure(timeoutMessage) }), effectiveTimeoutMs);
        signal?.addEventListener('abort', job.abort, { once: true });
        queue.push(job);
        pump();
      });
      return Object.defineProperty(result, 'drained', { value: physicalDrain });
    },
    getDiagnostics() { return { active: active.size, pending: queue.length, retainedInputs: [...active, ...queue].filter(job => job.data !== undefined).length }; },
    shutdown(reason = new DOMException('应用正在退出，任务已取消', 'AbortError')) {
      if (shutdownPromise) return shutdownPromise;
      closed = true;
      closingReason = reason;
      const jobs = [...queue, ...active];
      for (const job of jobs) finish(job, { error: reason });
      for (const entry of [...idlePool]) void evictIdleEntry(entry);
      shutdownPromise = Promise.all([...jobs.map(job => job.done), ...terminatingIdle]).then(() => undefined);
      return shutdownPromise;
    }
  };
}

/**
 * Resolve the on-disk path of a worker script.
 *
 * A `worker_threads.Worker` cannot be started from a path inside `app.asar`, so the
 * packaged build unpacks the worker files next to the archive (see `build.asarUnpack`).
 * `app.asar` is a path segment rather than a platform behaviour, so rewriting it keeps
 * this module free of an Electron runtime dependency and works unchanged in dev, where
 * `__dirname` simply never contains the segment.
 */
function workerScriptPath(directory, fileName) {
  const resolved = path.join(directory, fileName);
  const marker = `${path.sep}app.asar${path.sep}`;
  return resolved.includes(marker)
    ? resolved.replace(marker, `${path.sep}app.asar.unpacked${path.sep}`)
    : resolved;
}

module.exports = { createWorkerRunner, busyError, workerScriptPath };
