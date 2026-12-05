"use strict";

// 选股 / 回测验证 页头（2026-12-04）：一个标题 + 页签，取代原来压在三个页面顶部的三步大卡片。
const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { registerTypeScript } = require("../../../qa/register-typescript.cjs");
const { createHookHarness, find, walk } = require("../../../qa/research-hook-harness.cjs");

let restoreTypeScript;
let hub;
let backtestHeader;
before(() => {
  restoreTypeScript = registerTypeScript();
  hub = require("./SelectionHubHeader.tsx");
  backtestHeader = require("../backtest/BacktestCenterHeader.tsx");
});
after(() => restoreTypeScript?.());

const leaderboard = (overrides = {}) => ({
  primaryHorizon: 5,
  stockCount: 5120,
  strategies: [
    { name: "底部温和首板后承接", horizons: { 5: { winRate: 58.1, averageReturn: 3.6, dayWeightedEdge: 0.9 } } },
    { name: "深跌底部首板", horizons: { 5: { winRate: 63.6, averageReturn: 4.9, dayWeightedEdge: 1.8 } } },
    { name: "没有统计", horizons: {} }
  ],
  ...overrides
});

test("选股 header renders one title and the three ways to find stocks as a roving-tabindex tablist", () => {
  const html = renderToStaticMarkup(React.createElement(hub.default, { active: "ai-picks", onSwitch() {} }));
  assert.equal((html.match(/<h1/g) || []).length, 1);
  assert.match(html, /<h1>选股<\/h1>/);
  assert.match(html, /role="tablist" aria-label="选股方式"/);
  assert.deepEqual(hub.SELECTION_HUB_TABS.map(tab => tab.label), ["策略选股", "AI 选股", "多因子选股"]);
  assert.equal((html.match(/role="tab"/g) || []).length, 3);
  assert.equal((html.match(/aria-selected="true"/g) || []).length, 1);
  assert.match(html, /aria-selected="true" tabindex="0" class="active"><svg[\s\S]*?<span>AI 选股<\/span>/);
  assert.equal((html.match(/tabindex="-1"/g) || []).length, 2);
  assert.doesNotMatch(html, /选股工作流|selection-workflow/, "the old three-step workflow cards are gone");
});

test("选股 header switches tabs by click and Arrow/Home/End keys, and ignores clicks on the active tab", () => {
  const switched = [];
  const focused = [];
  const harness = createHookHarness(hub.default, {
    props: { active: "signals", onSwitch: tab => switched.push(tab) },
    bindRefs(tree) {
      for (const node of walk(tree)) {
        if (node.props?.role === "tab" && typeof node.props.ref === "function") node.props.ref({ focus: () => focused.push(String(node.key).replace(/^\.\$/, "")) });
      }
    }
  });
  harness.render();
  const tabs = () => walk(harness.tree).filter(node => node.props?.role === "tab");
  tabs()[0].props.onClick();
  assert.deepEqual(switched, [], "clicking the active tab does nothing");
  tabs()[2].props.onClick();
  assert.deepEqual(switched, ["factors"]);

  const tablist = find(harness.tree, node => node.props?.role === "tablist");
  const press = key => { let prevented = false; tablist.props.onKeyDown({ key, preventDefault() { prevented = true; } }); return prevented; };
  assert.equal(press("ArrowRight"), true);
  assert.equal(press("ArrowLeft"), true);
  assert.equal(press("End"), true);
  assert.equal(press("Home"), true);
  assert.equal(press("Enter"), false, "other keys keep their default behaviour");
  assert.deepEqual(switched, ["factors", "ai-picks", "factors", "factors", "signals"]);
  assert.deepEqual(focused, ["ai-picks", "factors", "factors", "signals"]);
  harness.dispose();
});

test("bestStrategyFromLeaderboard picks the highest day-weighted edge and tolerates empty reports", () => {
  assert.deepEqual(hub.bestStrategyFromLeaderboard(leaderboard()), { name: "深跌底部首板", win: 63.6, avg: 4.9, horizon: 5 });
  assert.equal(hub.bestStrategyFromLeaderboard(null), null);
  assert.equal(hub.bestStrategyFromLeaderboard({ strategies: [] }), null);
  assert.equal(hub.bestStrategyFromLeaderboard(leaderboard({ strategies: [{ name: "无数据", horizons: {} }] })), null);
});

test("选股 header shows the best back-tested strategy from the cached leaderboard only, never starting a replay", async () => {
  hub.resetSelectionHubCache();
  const previousWindow = global.window;
  const calls = [];
  global.window = { stockApi: { getStrategyLeaderboard: async options => { calls.push(options); return leaderboard(); } } };
  try {
    const opened = [];
    const harness = createHookHarness(hub.default, { props: { active: "signals", onSwitch() {}, onOpenLeaderboard: () => opened.push(true) } });
    harness.render();
    await harness.flush();
    assert.deepEqual(calls, [{ cachedOnly: true }]);
    const best = find(harness.tree, node => node.props?.className === "selection-hub-best");
    const html = renderToStaticMarkup(best);
    assert.match(html, /回测最有效/);
    assert.match(html, /深跌底部首板/);
    assert.match(html, /5 日胜率 63\.6%/);
    assert.match(html, /class="rise">\+4\.9%/);
    best.props.onClick();
    assert.equal(opened.length, 1);
    harness.dispose();

    // 30 秒内再挂载直接用缓存，不重复请求。
    const again = createHookHarness(hub.default, { props: { active: "factors", onSwitch() {}, onOpenLeaderboard() {} } });
    again.render();
    await again.flush();
    assert.equal(calls.length, 1);
    again.dispose();

    // 没有榜单（statusOnly / null）时不显示结论按钮。
    hub.resetSelectionHubCache();
    global.window = { stockApi: { getStrategyLeaderboard: async () => ({ statusOnly: true }) } };
    const empty = createHookHarness(hub.default, { props: { active: "signals", onSwitch() {}, onOpenLeaderboard() {} } });
    empty.render();
    await empty.flush();
    assert.ok(!walk(empty.tree).some(node => node.props?.className === "selection-hub-best"));
    empty.dispose();
  } finally {
    global.window = previousWindow;
    hub.resetSelectionHubCache();
  }
});

test("回测验证 header puts single / portfolio / leaderboard back-tests behind one tablist", () => {
  const html = renderToStaticMarkup(React.createElement(backtestHeader.default, { active: "portfolio", onSwitch() {} }));
  assert.match(html, /<h1>回测验证<\/h1>/);
  assert.match(html, /role="tablist" aria-label="回测方式"/);
  assert.deepEqual(backtestHeader.BACKTEST_CENTER_TABS.map(tab => tab.label), ["单股回测", "组合回测", "策略实测榜"]);
  assert.match(html, /aria-selected="true" tabindex="0" class="active"><svg[\s\S]*?<span>组合回测<\/span>/);
  assert.equal((html.match(/data-backtest-leaderboard-entry/g) || []).length, 1, "the leaderboard tab keeps the stable entry hook");

  const switched = [];
  const harness = createHookHarness(backtestHeader.default, { props: { active: "single", onSwitch: mode => switched.push(mode) } });
  harness.render();
  const tabs = walk(harness.tree).filter(node => node.props?.role === "tab");
  tabs[0].props.onClick();
  tabs[2].props.onClick();
  const tablist = find(harness.tree, node => node.props?.role === "tablist");
  tablist.props.onKeyDown({ key: "ArrowLeft", preventDefault() {} });
  tablist.props.onKeyDown({ key: "ArrowRight", preventDefault() {} });
  tablist.props.onKeyDown({ key: "End", preventDefault() {} });
  tablist.props.onKeyDown({ key: "Home", preventDefault() {} });
  tablist.props.onKeyDown({ key: "a", preventDefault() { throw new Error("must not prevent unrelated keys"); } });
  assert.deepEqual(switched, ["leaderboard", "leaderboard", "portfolio", "leaderboard", "single"]);
  harness.dispose();
});

test("bestStrategyFromLeaderboard excludes insufficient/weak/behind verdicts and primeSelectionHubCache syncs live headers", () => {
  const withInsufficient = leaderboard({
    strategies: [
      { name: "两笔孤例策略", verdict: { level: "insufficient", label: "样本不足" }, horizons: { 5: { winRate: 100, averageReturn: 12.0, dayWeightedEdge: 9.5 } } },
      { name: "跑输基准策略", verdict: { level: "behind", label: "跑输基准" }, horizons: { 5: { winRate: 40, averageReturn: -1.2, dayWeightedEdge: -2.1 } } },
      { name: "深跌底部首板", verdict: { level: "verified", label: "历史有效" }, horizons: { 5: { winRate: 63.6, averageReturn: 4.9, dayWeightedEdge: 1.8 } } }
    ]
  });
  assert.deepEqual(hub.bestStrategyFromLeaderboard(withInsufficient), { name: "深跌底部首板", win: 63.6, avg: 4.9, horizon: 5 });

  const allNegative = leaderboard({
    strategies: [
      { name: "负收益策略", verdict: { level: "behind", label: "跑输基准" }, horizons: { 5: { winRate: 42, averageReturn: -0.8, dayWeightedEdge: -0.5 } } }
    ]
  });
  assert.equal(hub.bestStrategyFromLeaderboard(allNegative), null);

  hub.resetSelectionHubCache();
  hub.primeSelectionHubCache(withInsufficient);
  const html = renderToStaticMarkup(React.createElement(hub.default, { active: "signals", onSwitch() {}, onOpenLeaderboard() {} }));
  assert.match(html, /深跌底部首板/);
  hub.resetSelectionHubCache();
});
