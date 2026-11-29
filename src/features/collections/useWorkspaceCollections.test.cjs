"use strict";

const assert = require("node:assert/strict");
const { before, after, test } = require("node:test");
const { registerTypeScript } = require("../../../qa/register-typescript.cjs");
const { createHookHarness } = require("../../../qa/research-hook-harness.cjs");

let useWorkspaceCollections;
let restore;

before(() => {
  restore = registerTypeScript();
  ({ useWorkspaceCollections } = require("./useWorkspaceCollections.ts"));
});

after(() => restore?.());

test("M7: concurrent addFavoriteSecurity calls are idempotent add-only and never toggle off", async () => {
  const prevWindow = global.window;
  let diskWatchlist = [];
  let saveCalls = 0;
  const toasts = [];

  global.window = {
    stockApi: {
      getWatchlist: async () => structuredClone(diskWatchlist),
      saveWatchlist: async (next) => {
        saveCalls += 1;
        // Simulate async IPC latency so two rapid calls overlap before React re-renders
        await new Promise((resolve) => setTimeout(resolve, 10));
        diskWatchlist = structuredClone(next);
        return structuredClone(diskWatchlist);
      },
      getHoldings: async () => [],
      saveHoldings: async (next) => next,
      getSettings: async () => ({}),
      saveSettings: async (next) => next,
      getVersion: async () => "1.0.0"
    }
  };

  const harness = createHookHarness(() =>
    useWorkspaceCollections({
      payload: null,
      showToast: (msg) => toasts.push(msg)
    })
  );

  try {
    harness.render();
    await harness.flush();

    const sec = { code: "600519", name: "贵州茅台", secid: "1.600519" };
    // Fire two concurrent addFavoriteSecurity calls (rapid double-click before state updates)
    await Promise.all([
      harness.tree.addFavoriteSecurity(sec),
      harness.tree.addFavoriteSecurity(sec)
    ]);
    harness.render();

    assert.equal(saveCalls, 1, "second concurrent addFavoriteSecurity must no-op instead of toggling off");
    assert.equal(diskWatchlist.length, 1);
    assert.equal(diskWatchlist[0].code, "600519");
    assert.equal(diskWatchlist[0].favorite, true);
    assert.equal(harness.tree.favoriteCodes.has("600519"), true);
    assert.equal(toasts.includes("已加入自选监控"), true);
    assert.equal(toasts.some((msg) => msg.includes("已在自选股中")), true);

    // Also verify promoting an autoAdded observation item concurrently never removes it
    diskWatchlist = [
      ...diskWatchlist,
      {
        code: "000001",
        name: "平安银行",
        secid: "0.000001",
        createdAt: "2026-11-01T00:00:00.000Z",
        favorite: false,
        autoAdded: true,
        note: ""
      }
    ];
    const obsSec = { code: "000001", name: "平安银行", secid: "0.000001" };
    await Promise.all([
      harness.tree.addFavoriteSecurity(obsSec),
      harness.tree.addFavoriteSecurity(obsSec)
    ]);
    harness.render();
    const promoted = diskWatchlist.find((item) => item.code === "000001");
    assert.equal(promoted?.favorite, true, "observation item promoted concurrently must remain favorite");
    assert.equal(saveCalls, 2, "concurrent promotion must only persist once");
  } finally {
    harness.dispose();
    if (prevWindow === undefined) delete global.window;
    else global.window = prevWindow;
  }
});
