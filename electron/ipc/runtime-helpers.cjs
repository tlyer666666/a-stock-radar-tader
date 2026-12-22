"use strict";

function createAbortableRuntimeHelpers({
  serviceRequestRuntime = () => ({}),
  trackAbortableRequest = null
} = {}) {
  const withAbortableRuntime = async (event, payload, fn) => {
    const baseRuntime = typeof serviceRequestRuntime === "function"
      ? (serviceRequestRuntime(event, payload) || {})
      : {};
    if (baseRuntime.signal) return fn(baseRuntime);
    if (typeof trackAbortableRequest === "function") {
      const tracked = trackAbortableRequest(baseRuntime);
      const runtime = { ...baseRuntime, signal: tracked.signal };
      try {
        return await fn(runtime);
      } finally {
        tracked.cleanup();
      }
    }
    return fn(baseRuntime);
  };

  const canTrackEventSender = (event) => Boolean(
    event?.sender
    && Number.isInteger(event.sender.id)
    && event.sender.id >= 0
    && typeof event.sender.once === "function"
  );

  const withOptionalRuntimeSignal = (event, payload, fn) => {
    if (!canTrackEventSender(event)) return fn(undefined);
    return withAbortableRuntime(event, payload, runtime => fn(runtime?.signal));
  };

  return { withAbortableRuntime, withOptionalRuntimeSignal };
}

module.exports = { createAbortableRuntimeHelpers };
