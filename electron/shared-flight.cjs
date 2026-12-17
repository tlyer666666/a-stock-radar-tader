"use strict";

/**
 * 共享在途请求（single-flight）与 AbortSignal 订阅合并：
 * - 引用计数 subscribers Set：单调用方取消只退订自身，不污染其他并发订阅者；
 * - 最后一个订阅者取消时才中止 flight.controller，并立即从在途表驱逐；
 * - 新调用方绝不复用已中止（controller.signal.aborted === true）的 flight。
 */
/**
 * Abort error factories preserving each original module's exact semantics:
 * - makeAbortError(signal, message[, code]) — service hubs (decision-signals, factor-screen,
 *   review-service, ths-seal-source, alert-rules): any non-nullish reason is returned as-is,
 *   otherwise a plain Error named "AbortError" (with optional code).
 * - makeAbortError(signal) without a message — default for attachSignal / flight subscribers
 *   (index-board, etf-market, market-pulse-feeds, fundamentals): truthy reason or DOMException.
 * - errorReasonOrAbort(reason) — f10-research, sector-hot-boards, market-fund-flow: an Error
 *   reason as-is, anything else becomes DOMException.
 */
function makeAbortError(signal, fallbackMessage, code) {
  const reason = signal ? signal.reason : undefined;
  if (fallbackMessage !== undefined) {
    return reason ?? Object.assign(new Error(fallbackMessage), code !== undefined ? { name: "AbortError", code } : { name: "AbortError" });
  }
  return reason || new DOMException("Aborted", "AbortError");
}

function errorReasonOrAbort(reason) {
  return reason instanceof Error ? reason : new DOMException("Aborted", "AbortError");
}

function attachSignal(promise, signal, onCancel, createError = sig => makeAbortError(sig)) {
  if (!signal) return promise;
  if (signal.aborted) {
    onCancel?.();
    return Promise.reject(createError(signal));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      onCancel?.();
      reject(createError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(promise).then(
      value => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      error => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

function attachFlightSubscriber(flight, callerSignal, { onEmpty, createError = sig => makeAbortError(sig) } = {}) {
  if (callerSignal?.aborted) return Promise.reject(createError(callerSignal));
  const subscribers = flight.subscribers ||= new Set();
  const token = {};
  subscribers.add(token);
  const promise = flight.promise || flight.pending;
  if (!callerSignal) {
    promise.then(
      () => { subscribers.delete(token); },
      () => { subscribers.delete(token); }
    );
    return promise;
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      subscribers.delete(token);
      const err = createError(callerSignal);
      if (subscribers.size === 0) {
        onEmpty?.(flight);
        if (flight.controller && !flight.controller.signal.aborted) {
          flight.controller.abort(err);
        }
      }
      reject(err);
    };
    callerSignal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      value => {
        if (settled) return;
        settled = true;
        callerSignal.removeEventListener("abort", onAbort);
        subscribers.delete(token);
        resolve(value);
      },
      error => {
        if (settled) return;
        settled = true;
        callerSignal.removeEventListener("abort", onAbort);
        subscribers.delete(token);
        reject(error);
      }
    );
  });
}

function runDeduplicated(inflightMap, key, callerSignal, factory, { shouldReuse, createError = sig => makeAbortError(sig), now = Date.now } = {}) {
  if (callerSignal?.aborted) return Promise.reject(createError(callerSignal));
  let flight = inflightMap.get(key) || null;
  if (flight?.controller?.signal?.aborted) {
    inflightMap.delete(key);
    flight = null;
  } else if (flight && typeof shouldReuse === "function" && !shouldReuse(flight)) {
    flight = null;
  }
  if (!flight) {
    const controller = new AbortController();
    const entry = {
      key,
      controller,
      subscribers: new Set(),
      startedAt: now(),
      promise: null
    };
    const promise = (async () => factory(controller.signal, entry))()
      .finally(() => {
        if (inflightMap.get(key) === entry) inflightMap.delete(key);
      });
    promise.catch(() => {});
    entry.promise = promise;
    flight = entry;
    inflightMap.set(key, flight);
  }
  return attachFlightSubscriber(flight, callerSignal, {
    onEmpty: current => {
      if (inflightMap.get(key) === current) inflightMap.delete(key);
    },
    createError
  });
}

function createProgressiveSingleFlight({
  run,
  ttlMs,
  timeoutMs = 90000,
  now = () => Date.now()
}) {
  let cached = null;
  let pending = null;
  let pendingForced = false;
  let pendingFirst = null;
  let progress = null;
  let activeRun = null;

  function attachCallerSignal(promise, signal, flightRun, { keepBackgroundOnResolve = false } = {}) {
    if (!signal) {
      const token = {};
      flightRun?.waiters.add(token);
      return promise.then(
        value => {
          if (keepBackgroundOnResolve && flightRun) flightRun.detachedBackground = true;
          flightRun?.waiters.delete(token);
          return value;
        },
        error => {
          flightRun?.waiters.delete(token);
          throw error;
        }
      );
    }
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const token = {};
      flightRun?.waiters.add(token);
      const cleanup = () => {
        flightRun?.waiters.delete(token);
        signal.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        cleanup();
        if (flightRun && flightRun.waiters.size === 0 && !flightRun.detachedBackground) {
          if (activeRun === flightRun) {
            pending = null;
            pendingForced = false;
            pendingFirst = null;
            activeRun = null;
          }
          flightRun.controller.abort(signal.reason);
        }
        reject(signal.reason || new DOMException("Aborted", "AbortError"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        value => {
          if (keepBackgroundOnResolve && flightRun) flightRun.detachedBackground = true;
          cleanup();
          resolve(value);
        },
        error => {
          cleanup();
          reject(error);
        }
      );
    });
  }

  async function load({ forceRefresh = false, signal, waitForQuotes = true } = {}) {
    signal?.throwIfAborted();
    if (pending && !activeRun?.controller.signal.aborted) {
      if (forceRefresh && !pendingForced) {
        try { await attachCallerSignal(pending, signal, activeRun); } catch { signal?.throwIfAborted(); }
        cached = null;
        return load({ forceRefresh: true, signal, waitForQuotes });
      }
      const target = waitForQuotes ? pending : progress ? Promise.resolve(progress) : (pendingFirst || pending);
      return attachCallerSignal(target, signal, activeRun, { keepBackgroundOnResolve: !waitForQuotes });
    }
    if (!forceRefresh && cached && cached.expiresAt > now()) return cached.value;
    const flightRun = { controller: new AbortController(), waiters: new Set(), detachedBackground: false };
    activeRun = flightRun;
    const boundedSignal = AbortSignal.any([flightRun.controller.signal, AbortSignal.timeout(timeoutMs)]);
    progress = null;
    let resolveFirst;
    const first = new Promise(resolve => { resolveFirst = resolve; });
    const request = run({
      signal: boundedSignal,
      controllerSignal: flightRun.controller.signal,
      forceRefresh: Boolean(forceRefresh),
      publish: value => {
        if (activeRun === flightRun) progress = value;
        resolveFirst(value);
      }
    }).then(value => {
      if (!flightRun.controller.signal.aborted) {
        const ttl = typeof ttlMs === "function" ? ttlMs(value) : ttlMs;
        cached = { value, expiresAt: now() + ttl };
        if (activeRun === flightRun) progress = value;
      }
      return value;
    });
    pending = request;
    pendingForced = Boolean(forceRefresh);
    pendingFirst = Promise.race([first, request]);
    pendingFirst.catch(() => {});
    const clearPending = () => {
      if (pending === request) {
        pending = null;
        pendingForced = false;
        pendingFirst = null;
        activeRun = null;
      }
    };
    request.then(clearPending, clearPending);
    request.then(resolveFirst, () => {});
    return attachCallerSignal(waitForQuotes ? request : ( progress ? Promise.resolve(progress) : pendingFirst ), signal, flightRun, {
      keepBackgroundOnResolve: !waitForQuotes
    });
  }

  return { load };
}

module.exports = {
  makeAbortError,
  errorReasonOrAbort,
  attachSignal,
  attachFlightSubscriber,
  runDeduplicated,
  createProgressiveSingleFlight
};
