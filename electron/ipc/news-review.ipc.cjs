"use strict";

function registerNewsReviewIpc({
  handleTrustedIpc,
  aiPayload,
  readJson,
  normalizeHoldings,
  normalizeWatchlist,
  usableHoldings,
  usableWatchlist,
  loadStoredHoldings = null,
  loadStoredWatchlist = null,
  settingsForService,
  getSectorStrengthBoard,
  getNewsFeed,
  resetNewsCache,
  buildNewsImpactPromptInput,
  aiService,
  getProfessionalReview,
  readExternalFactorStore,
  recordExternalFactorSnapshot,
  reviewWindows,
  searchSecurities,
  analyzeSecurity,
  getThemeMode,
  serviceRequestRuntime = () => ({}),
  trackAbortableRequest = null
}) {
  handleTrustedIpc("review:get-market", async (event, options = {}) => {
    const canTrackSender = Boolean(
      event?.sender && Number.isInteger(event.sender.id) && event.sender.id >= 0 && typeof event.sender.once === "function"
    );
    const baseRuntime = canTrackSender && typeof serviceRequestRuntime === "function"
      ? (serviceRequestRuntime(event, options) || {})
      : {};
    const tracked = canTrackSender && !baseRuntime.signal && typeof trackAbortableRequest === "function"
      ? trackAbortableRequest(baseRuntime)
      : null;
    try {
      const signal = baseRuntime.signal || tracked?.signal;
      const review = await getProfessionalReview({
        ...options,
        settings: settingsForService(),
        ...(signal ? { signal } : {})
      });
      if (typeof recordExternalFactorSnapshot === "function") recordExternalFactorSnapshot({ review });
      return review;
    } finally {
      tracked?.cleanup?.();
    }
  });
  handleTrustedIpc("review:open-window", () => reviewWindows.open());
  for (const [channel, handler] of Object.entries({
    "review-window:search": (_, query) => searchSecurities(query),
    "review-window:analyze": (_, security, options = {}) =>
      analyzeSecurity(security, {
        ...settingsForService(),
        forceRefresh: options?.forceRefresh === true,
        externalFactorSnapshots: typeof readExternalFactorStore === "function"
          ? readExternalFactorStore().snapshots
          : undefined
      }),
    "review-window:market": async (_, options = {}) => {
      const review = await getProfessionalReview({ refresh: options?.refresh === true, settings: settingsForService() });
      if (typeof recordExternalFactorSnapshot === "function") recordExternalFactorSnapshot({ review });
      return review;
    },
    "review-window:theme": () => ({ theme: getThemeMode() })
  })) handleTrustedIpc(channel, handler, reviewWindows.getWebContents);

  const enrichNewsInput = input => {
    const raw = aiPayload(input);
    const holdings = Array.isArray(raw.holdings)
      ? raw.holdings
      : (typeof loadStoredHoldings === "function" ? loadStoredHoldings() : normalizeHoldings(readJson("holdings", [], usableHoldings)));
    const watchlist = Array.isArray(raw.watchlist)
      ? raw.watchlist
      : (typeof loadStoredWatchlist === "function" ? loadStoredWatchlist() : normalizeWatchlist(readJson("watchlist", [], usableWatchlist)));
    return { ...raw, holdings, watchlist };
  };
  const normalizeSectorRows = board => {
    const rawRows = Array.isArray(board)
      ? board
      : [
          ...(Array.isArray(board?.industries) ? board.industries : []),
          ...(Array.isArray(board?.concepts) ? board.concepts : [])
        ];
    return rawRows.map(row => (
      row && typeof row === "object" && row.changePct === undefined
        ? { ...row, changePct: row.returns?.r1 ?? row.memberAverageReturn ?? null }
        : row
    ));
  };
  const quickSectorStrength = () => {
    let timer;
    return Promise.race([
      getSectorStrengthBoard({ ...settingsForService(), forceRefresh: false }).then(normalizeSectorRows, () => []),
      new Promise(resolve => {
        timer = setTimeout(() => resolve([]), 250);
        timer.unref?.();
      })
    ]).finally(() => clearTimeout(timer));
  };
  const withAbortableRuntime = async (event, payload, fn) => {
    const baseRuntime = typeof serviceRequestRuntime === "function" ? (serviceRequestRuntime(event, payload) || {}) : {};
    if (baseRuntime.signal) return fn(baseRuntime);
    if (typeof trackAbortableRequest === "function") {
      const tracked = trackAbortableRequest(baseRuntime);
      try {
        return await fn({ ...baseRuntime, signal: tracked.signal });
      } finally {
        tracked.cleanup();
      }
    }
    return fn(baseRuntime);
  };
  const withOptionalRuntimeSignal = async (event, payload, fn) => {
    const canTrackSender = Boolean(
      event?.sender && Number.isInteger(event.sender.id) && event.sender.id >= 0 && typeof event.sender.once === "function"
    );
    if (!canTrackSender) return fn(undefined);
    return withAbortableRuntime(event, payload, runtime => fn(runtime?.signal));
  };
  const enrichNewsFeedContext = async input => {
    const base = enrichNewsInput(input);
    const sectorStrength = Array.isArray(base.sectorStrength) && base.sectorStrength.length
      ? base.sectorStrength
      : await quickSectorStrength();
    return { ...base, sectorStrength };
  };

  handleTrustedIpc("news:get-feed", (event, input) =>
    withOptionalRuntimeSignal(event, input, async signal =>
      getNewsFeed(
        await enrichNewsFeedContext(input),
        settingsForService(),
        ...(signal ? [{ signal }] : [])
      )
    )
  );
  handleTrustedIpc("news:refresh", (event, input) =>
    withOptionalRuntimeSignal(event, input, async signal => {
      resetNewsCache();
      return getNewsFeed(
        await enrichNewsFeedContext(input),
        settingsForService(),
        ...(signal ? [{ signal }] : [])
      );
    })
  );
  handleTrustedIpc("news:analyze-impact", (event, input) => {
    const payload = aiPayload(input);
    if (!payload.item || typeof payload.item !== "object") {
      throw Object.assign(new TypeError("请提供要分析的资讯或公告条目"), { code: "INVALID_IPC_PAYLOAD" });
    }
    return withAbortableRuntime(event, payload, async runtime => {
      const base = enrichNewsInput(payload);
      const sectorStrength = Array.isArray(base.sectorStrength) && base.sectorStrength.length
        ? base.sectorStrength
        : await quickSectorStrength();
      runtime?.signal?.throwIfAborted?.();
      const promptInput = buildNewsImpactPromptInput(payload.item, {
        holdings: base.holdings,
        watchlist: base.watchlist,
        favorites: base.favorites,
        sectorStrength
      });
      return aiService().analyzeNewsImpact(promptInput, runtime);
    });
  });
}

module.exports = { registerNewsReviewIpc };
