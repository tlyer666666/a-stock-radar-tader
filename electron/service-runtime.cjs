'use strict';
const { createJobLifecycle } = require('./job-lifecycle.cjs');
const { producerContext } = require('./service-context.cjs');
const { BoundedCache } = require('./bounded-cache.cjs');
const { createHash } = require('node:crypto');

const IGNORED_SEMANTIC_KEYS = new Set(['requestId', 'signal', 'timeoutMs']);

function updateSemanticHash(hash, input, seen) {
  if (input === null || input === undefined) {
    hash.update('N;');
    return;
  }
  const kind = typeof input;
  if (kind === 'boolean') {
    hash.update(input ? 'B1;' : 'B0;');
    return;
  }
  if (kind === 'number') {
    if (!Number.isFinite(input)) {
      hash.update('N;');
    } else {
      hash.update(`D${Object.is(input, -0) ? '0' : String(input)};`);
    }
    return;
  }
  if (kind === 'bigint') {
    hash.update(`I${input.toString()};`);
    return;
  }
  if (kind === 'string') {
    hash.update(`S${input.length}:${input};`);
    return;
  }
  if (kind !== 'object') {
    hash.update('N;');
    return;
  }
  if (input instanceof Date) {
    const time = input.getTime();
    hash.update(Number.isFinite(time) ? `T${input.toISOString()};` : 'N;');
    return;
  }
  if (input instanceof RegExp) {
    const text = String(input);
    hash.update(`R${text.length}:${text};`);
    return;
  }
  const visited = seen || new WeakSet();
  if (visited.has(input)) {
    throw new TypeError('Converting circular structure to JSON');
  }
  visited.add(input);
  try {
    if (Array.isArray(input)) {
      hash.update(`A${input.length}[`);
      for (let i = 0; i < input.length; i += 1) {
        const item = input[i];
        const t = typeof item;
        if (item === undefined || t === 'function' || t === 'symbol') hash.update('N;');
        else updateSemanticHash(hash, item, visited);
      }
      hash.update(']');
      return;
    }
    if (input instanceof Set) {
      hash.update(`E${input.size}[`);
      for (const item of input) updateSemanticHash(hash, item, visited);
      hash.update(']');
      return;
    }
    if (input instanceof Map) {
      hash.update(`M${input.size}{`);
      for (const [k, v] of input) {
        updateSemanticHash(hash, k, visited);
        hash.update(':');
        updateSemanticHash(hash, v, visited);
      }
      hash.update('}');
      return;
    }
    const keys = Object.keys(input).sort();
    hash.update('O{');
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      if (IGNORED_SEMANTIC_KEYS.has(key)) continue;
      const val = input[key];
      const valType = typeof val;
      if (val === undefined || valType === 'function' || valType === 'symbol') continue;
      hash.update(`K${key.length}:${key}=`);
      updateSemanticHash(hash, val, visited);
    }
    hash.update('}');
  } finally {
    visited.delete(input);
  }
}

function semanticKey(value) {
  const hash = createHash('sha256');
  updateSemanticHash(hash, value, null);
  return hash.digest('hex');
}
function createServiceRuntime({ controller = new AbortController(), jobOptions = {}, cacheJobOptions = {}, now = () => Date.now() } = {}) {
  const jobs = createJobLifecycle(jobOptions);
  const cacheJobs = createJobLifecycle({ maxActive: 256, maxQueued: 0, maxSubscribers: 2048, ...cacheJobOptions });
  const records = new WeakSet(), objectAdapters = new WeakMap();
  let sequence = 0;
  function checkpoint() { controller.signal.throwIfAborted(); producerContext.getStore()?.throwIfAborted(); }
  function signal(extra) {
    const signals = [...new Set([controller.signal, producerContext.getStore()?.signal, extra].filter(Boolean))];
    return signals.length === 1 ? signals[0] : AbortSignal.any(signals);
  }
  function track(factory) { checkpoint(); const ctx = producerContext.getStore(); return ctx ? ctx.track(factory) : (typeof factory === 'function' ? factory() : factory); }
  function run(operation, key, request = {}, producer) {
    const id = String(request.requestId || `local:${++sequence}`);
    const result = jobs.subscribe({ operation, key, owner: request.owner ?? 'local', requestId: id,
      signal: signal(request.signal), timeoutMs: request.timeoutMs }, ctx => producerContext.run(ctx, () => producer(ctx)));
    return result;
  }
  function cached(cache, key, ttlMs, loader, options = {}) {
    try {
      checkpoint();
      const opts = options && typeof options === 'object' ? options : {};
      const callerSignal = opts.signal && typeof opts.signal.aborted === "boolean" && typeof opts.signal.addEventListener === "function" ? opts.signal : undefined;
      callerSignal?.throwIfAborted();
      const parent = producerContext.getStore();
      const previous = cache.get(key);
      const forceRefresh = options === true || opts.forceRefresh === true;
      if (!forceRefresh && previous && Object.hasOwn(previous, 'value') && previous.expiresAt > now()) return Promise.resolve(previous.value);
      let record = previous?.promise;
      if (!record || !records.has(record) || record.signal?.aborted || (forceRefresh && !record.forceRefresh)) {
        record = { id: `cache:${++sequence}`, forceRefresh, started: false };
        records.add(record);
        const settled = previous ? Object.fromEntries(Object.entries(previous).filter(([name]) => !['promise','forceRefresh','promiseForceRefresh'].includes(name))) : null;
        record.restore = () => {
          if (cache.get(key)?.promise !== record) return;
          const prior = previous?.promise;
          const fallback = prior?.result || (prior && !prior.returned && !prior.signal?.aborted ? previous : null)
            || (settled && Object.hasOwn(settled, 'value') ? settled : null);
          if (fallback) cache.set(key, fallback); else cache.delete(key);
        };
        record.producer = ctx => producerContext.run(ctx, async () => {
          record.started = true;
          try {
            ctx.throwIfAborted();
            const value = await ctx.track(loader);
            ctx.throwIfAborted();
            if (!opts.shouldCache || opts.shouldCache(value)) {
              const expiresAt = now() + Math.max(0, Number(typeof ttlMs === 'function' ? ttlMs(value) : ttlMs) || 0);
              record.result = { value, expiresAt, ...(opts.staleTtlMs ? { staleUntil: now() + opts.staleTtlMs } : {}) };
              if (cache.get(key)?.promise === record) cache.set(key, record.result);
            }
            return value;
          } finally { record.returned = true; record.restore(); }
        });
        cache.set(key, { ...settled, promise: record, forceRefresh, expiresAt: previous?.expiresAt || 0 });
      }
      const subscription = cacheJobs.subscribe({ operation: 'cache', key: record.id, owner: 'cache-subscriber',
        requestId: `sub:${++sequence}`, signal: signal(callerSignal) }, record.producer);
      // A cancelled producer may still be physically draining. Its record can
      // no longer be shared, including when cancellation happened while queued.
      // An independent replacement must not reuse the old loader/restore guard.
      if (subscription.producerSignal) record.signal = subscription.producerSignal;
      else if (!record.started) record.restore();
      // Keep admission-failed pending placeholders out of the cache too.
      subscription.drained.then(() => { if (!record.started) record.restore(); });
      if (parent) parent.track(subscription);
      return subscription;
    } catch (error) { return Promise.reject(error); }
  }
  function cachedObject(object, ttlMs, loader, options = {}) {
    let adapter = objectAdapters.get(object);
    if (!adapter) {
      const budget = new BoundedCache({ maxEntries: 1, maxBytes: options.maxBytes || 2 * 1024 * 1024, now });
      const reset = () => {
        for (const key of Object.keys(object)) delete object[key];
        Object.assign(object, { value: null, expiresAt: 0, promise: null, promiseForceRefresh: false });
      };
      adapter = { get: () => object, set: (_, value) => {
        budget.set('value', value);
        const retained = budget.get('value');
        reset();
        if (retained) Object.assign(object, retained);
      }, delete: () => { budget.clear(); reset(); } };
      objectAdapters.set(object, adapter);
    }
    return cached(adapter, 'value', ttlMs, loader, options);
  }
  return { run, cached, cachedObject, signal, checkpoint, track,
    cancel: (request, reason) => jobs.cancel(request, reason),
    cancelOwner: (owner, reason) => jobs.cancelOwner(owner, reason),
    shutdown(reason = new DOMException('应用正在退出，任务已取消', 'AbortError')) {
      controller.abort(reason);
      return Promise.allSettled([jobs.shutdown(reason), cacheJobs.shutdown(reason)]).then(() => undefined);
    },
    getDiagnostics: () => ({ jobs: jobs.getDiagnostics(), cache: cacheJobs.getDiagnostics() })
  };
}
module.exports = { createServiceRuntime, semanticKey };
