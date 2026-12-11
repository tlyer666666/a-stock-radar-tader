"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { after, test } = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { registerTypeScript } = require("../../../qa/register-typescript.cjs");
const { createHookHarness, find, button, text, walk } = require("../../../qa/research-hook-harness.cjs");

const previousCssLoader = require.extensions[".css"];
require.extensions[".css"] = () => {};
const restoreTypeScript = registerTypeScript();
const { MEMBER_PAGE_SIZE, ConceptChainPanel, SectorGainersTable, SectorMemberTable, SectorView, orderSectorMembers, formatSectorFlow, conceptBoardRows } = require("./SectorView.tsx");

test("sector feature preserves the search shell, refresh state, and last-good-data warning", () => {
  const markup = renderToStaticMarkup(React.createElement(SectorView, {
    rows: [],
    loading: true,
    loadError: "行情源暂不可用",
    onRefresh: async () => false,
    onOpenStock() {}
  }));

  for (const marker of ["板块强度", "搜索任意板块", "刷新板块排行", "行情源暂不可用", "正在加载板块涨幅排行"]) {
    assert.ok(markup.includes(marker), `missing sector page marker: ${marker}`);
  }
  assert.doesNotMatch(markup, /正在构建主线画像|同步实时行情、历史K线、板块与公告/);
});

after(() => {
  restoreTypeScript?.();
  if (previousCssLoader) require.extensions[".css"] = previousCssLoader;
  else delete require.extensions[".css"];
});

// ── B-09 / B-10：成分股明细改为原生表格 + 50 行分页 ─────────────────────────
const memberFixture = (count) => Array.from({ length: count }, (_, index) => ({
  code: "6" + String(index).padStart(5, "0"),
  name: "样本" + index,
  latest: 10 + index / 10,
  changePct: index - 60,
  turnover: 1.5,
  amount: 1.2e8,
  mainNetInflow: index % 2 ? 1.2e8 : null,
  quoteStatus: "ok",
  limitStatusKnown: true,
  isLimitUp: false
}));

test("member table uses native table semantics and renders 50 rows with a load-more action", () => {
  const members = orderSectorMembers(memberFixture(120), "all", "");
  const html = renderToStaticMarkup(React.createElement(SectorMemberTable, {
    members,
    limit: MEMBER_PAGE_SIZE,
    exchangeBoard: false,
    emptyText: "本次未取得成分股，请重试",
    onOpenStock() {},
    onLoadMore() {}
  }));
  assert.equal(MEMBER_PAGE_SIZE, 50, "north-exchange roster must page from 50 rows, not 1000");
  assert.match(html, /^<table style="display:block;width:100%">/);
  assert.match(html, /<thead style="display:block">/);
  assert.match(html, /<th scope="col"[^>]*>股票<\/th>/);
  assert.match(html, /<th scope="col"[^>]*aria-sort="descending"[^>]*><button type="button" class="column-sort-button active"[^>]*>涨幅 ▾<\/button><\/th>/);
  for (const label of ["最新价", "换手", "成交额", "主力净流入"]) {
    assert.match(html, new RegExp(`<th scope="col"[^>]*aria-sort="none"[^>]*><button type="button" class="column-sort-button"[^>]*>${label}<\\/button>`), `${label} is a sortable header`);
  }
  assert.match(html, /<th scope="row"/);
  assert.match(html, /<tbody style="display:block">/);
  assert.equal((html.match(/<tr class="member-row">/g) || []).length, MEMBER_PAGE_SIZE, "first page renders exactly 50 rows");
  assert.match(html, /加载更多（还有 70 只，共 120 只）/);
  assert.match(html, /<th scope="row"[^>]*><button type="button"[^>]*><span[^>]*><b>样本119<\/b>/, "stock name is an in-row button, not a giant row button");
  assert.doesNotMatch(html, /<button[^>]*class="member-row"/, "rows must not be giant buttons any more");
});

test("member ordering is a pure function: gains first, unknown last, filters by name/code", () => {
  const rows = [
    { code: "600001", name: "甲", changePct: 3 },
    { code: "600002", name: "乙", changePct: null },
    { code: "600003", name: "丙", changePct: -2 },
    { code: "600004", name: "丁", changePct: 0 }
  ];
  assert.deepEqual(orderSectorMembers(rows, "all", "").map((row) => row.code), ["600001", "600004", "600003", "600002"]);
  assert.deepEqual(orderSectorMembers(rows, "up", "").map((row) => row.code), ["600001"]);
  assert.deepEqual(orderSectorMembers(rows, "down", "").map((row) => row.code), ["600003"]);
  assert.deepEqual(orderSectorMembers(rows, "all", "丙").map((row) => row.code), ["600003"]);
  assert.deepEqual(orderSectorMembers(rows, "all", "600002").map((row) => row.code), ["600002"]);
  assert.deepEqual(rows.map((row) => row.code), ["600001", "600002", "600003", "600004"], "input must not be reordered in place");
});

// ── B-09 / B-12：板块涨幅排行改为原生表格 ───────────────────────────────────
test("sector ranking uses a native table with aria-sort and an in-row expand button", () => {
  const rows = [
    { rank: 1, code: "881121", name: "半导体", returns: { r1: 3.2 }, memberCount: 142, leaders: [{ name: "中芯国际" }], memberCoverage: { complete: true, loaded: 2 } },
    { rank: 2, code: "881122", name: "元件", returns: { r1: -1.5 }, memberCount: 90, leaders: [] }
  ];
  const html = renderToStaticMarkup(React.createElement(SectorGainersTable, {
    rows,
    expandedName: "半导体",
    detailOrigin: "board",
    expandedRowRef: { current: null },
    onToggle() {},
    renderDetail: () => React.createElement("span", null, "成分股明细")
  }));
  assert.match(html, /^<table class="sector-comparison-table" style="display:block;width:100%">/);
  assert.match(html, /<tr class="sector-row sector-row-head sector-gainers-row">/);
  assert.match(html, /<th scope="col"[^>]*aria-sort="descending"[^>]*><button type="button" class="column-sort-button active"[^>]*>板块涨幅 ▾<\/button><\/th>/);
  assert.match(html, /aria-sort="none"[^>]*><button type="button" class="column-sort-button"[^>]*>资金净流入<\/button>/);
  assert.match(html, /<tr[^>]*class="sector-row sector-gainers-row active" aria-expanded="true" aria-label="半导体，收起个股">/);
  assert.match(html, /<button type="button" class="sector-expand-label" aria-expanded="true" aria-label="半导体，收起个股" aria-controls="sector-gainers-detail-1"/);
  assert.match(html, /成分股明细/);
  assert.doesNotMatch(html, /<button[^>]*class="sector-row/, "ranking rows must not be giant buttons any more");
});

test("sector page renders a ranking table instead of button rows", () => {
  const html = renderToStaticMarkup(React.createElement(SectorView, {
    rows: [
      { code: "881121", name: "半导体", returns: { r1: 3.2 }, memberCount: 142, leaders: [{ code: "688981", name: "中芯国际" }] },
      { code: "881122", name: "元件", returns: { r1: -1.5 }, memberCount: 90, leaders: [] }
    ],
    loading: false,
    loadError: "",
    onRefresh: async () => false,
    onOpenStock() {}
  }));
  assert.match(html, /<table class="sector-comparison-table"/);
  assert.doesNotMatch(html, /<button[^>]*class="sector-row/);
  assert.equal((html.match(/aria-label="半导体，展开个股"/g) || []).length, 2, "row state + keyboard-reachable expand button");
  assert.match(html, /class="sector-name-toggle-btn"/, "sector #rank name is 1-click expandable");
  assert.match(html, /class="sector-leader-open-btn"[^>]*>中芯国际<\/button>/, "leader stock is 1-click openable from sector table");
});

test("sector member filters expose aria-pressed (static guard against dropping the attribute)", () => {
  const source = fs.readFileSync(path.join(__dirname, "SectorView.tsx"), "utf8");
  assert.match(source, /aria-pressed=\{memberFilter === item\.id\}/);
  assert.match(source, /aria-sort=\{ariaSortOf\(sort, sortKey\)\}/);
});

// ── 表头点击排序：第一次从大到小，再点从小到大；没有数值的排最后 ─────────────────
test("column sort toggles largest-first then smallest-first and keeps missing values last", () => {
  const restore = registerTypeScript();
  const { toggleColumnSort, sortRowsBy, ariaSortOf } = require("../../domain/columnSort.ts");
  restore?.();
  let sort = { key: "changePct", direction: "desc" };
  sort = toggleColumnSort(sort, "amount");
  assert.deepEqual(sort, { key: "amount", direction: "desc" }, "a new column starts largest first");
  sort = toggleColumnSort(sort, "amount");
  assert.deepEqual(sort, { key: "amount", direction: "asc" });
  sort = toggleColumnSort(sort, "amount");
  assert.deepEqual(sort, { key: "amount", direction: "desc" });
  const rows = [{ id: "a", v: 2 }, { id: "b", v: null }, { id: "c", v: 9 }, { id: "d", v: "5" }, { id: "e", v: undefined }];
  assert.deepEqual(sortRowsBy(rows, (r) => r.v, "desc").map((r) => r.id), ["c", "d", "a", "b", "e"]);
  assert.deepEqual(sortRowsBy(rows, (r) => r.v, "asc").map((r) => r.id), ["a", "d", "c", "b", "e"]);
  assert.equal(ariaSortOf({ key: "amount", direction: "asc" }, "amount"), "ascending");
  assert.equal(ariaSortOf({ key: "amount", direction: "asc" }, "changePct"), "none");
});

async function sectorSearchFixture(run, api = {}, rows = [], extra) {
  const previousWindow = global.window;
  const timers = new Map();
  let timerId = 0;
  global.window = {
    stockApi: { searchSectors: async () => [], ...api },
    setTimeout(callback) { const id = ++timerId; timers.set(id, callback); return id; },
    clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {}
  };
  const props = { rows, extra, loading: false, loadError: "", onRefresh: async () => false, onOpenStock() {} };
  const harness = createHookHarness(SectorView, { props });
  const field = () => find(harness.tree, node => node.type === "input" && node.props.placeholder?.startsWith("输入 PCB"));
  const edit = value => { field().props.onChange({ target: { value } }); harness.render(); };
  const submit = () => find(harness.tree, node => node.type === "form").props.onSubmit({ preventDefault() {} });
  const runSearchTimer = async () => {
    const callbacks = [...timers.values()]; timers.clear();
    for (const callback of callbacks) await callback();
    await harness.flush();
  };
  try { harness.render(); await harness.flush(); await run({ props, harness, field, edit, submit, runSearchTimer }); }
  finally { harness.dispose(); global.window = previousWindow; }
}

test("a failed sector search explains unavailable quotes and keeps technical errors collapsed outside the alert", async () => {
  const requests = [];
  const rawError = "Error invoking remote method 'market:analyze-sector': Error: 板块 PCB 暂无行情数据";
  await sectorSearchFixture(async ({ harness }) => {
    button(harness.tree, "PCB").props.onClick();
    await harness.flush(); await harness.flush();
    const alert = find(harness.tree, node => node.props?.role === "alert");
    assert.match(text(alert), /暂未取得 PCB 的板块行情/);
    assert.match(text(alert), /网络|数据/);
    assert.match(text(alert), /名称或代码/);
    assert.match(text(alert), /稍后重试/);
    assert.doesNotMatch(text(alert), /Error|remote method|market:analyze-sector|不存在|未找到/);
    const details = find(harness.tree, node => node.type === "details" && text(node).includes("技术详情"));
    assert.equal(Boolean(details.props.open), false, "technical details are collapsed on first display");
    assert.ok(text(details).includes(rawError), "original cause remains available for troubleshooting");
    assert.equal(walk(alert).includes(details), false, "the alert must not announce the raw technical error");
    assert.equal(text(find(harness.tree, node => node.props?.className === "sector-query-result")), "板块个股PCB返回板块涨幅排行");
    button(harness.tree, "重试加载个股").props.onClick();
    await harness.flush();
    assert.deepEqual(requests.map(request => request.name), ["PCB", "PCB"]);
  }, { analyzeSector: async request => { requests.push(request); throw Error(rawError); } }, [
    { code: "881121", name: "半导体", returns: { r1: 3 } }
  ]);
});

test("retrying a search candidate preserves its code and identity after the query changes", async () => {
  const requests = [];
  await sectorSearchFixture(async ({ harness, edit, submit, runSearchTimer }) => {
    edit("PCB"); await runSearchTimer();
    submit(); await harness.flush();
    edit("机器人");
    button(harness.tree, "重试加载个股").props.onClick();
    await harness.flush();
    assert.deepEqual(requests, [
      { name: "PCB", code: "881270", secid: "90.881270", type: "概念板块" },
      { name: "PCB", code: "881270", secid: "90.881270", type: "概念板块" }
    ]);
    assert.match(text(find(harness.tree, node => node.props?.role === "alert")), /暂未取得 PCB 的板块行情/);
  }, {
    searchSectors: async () => [{ name: "PCB", code: "881270", secid: "90.881270", type: "概念板块" }],
    analyzeSector: async request => { requests.push(request); throw Error("行情超时"); }
  });
});

test("a late failure cannot replace a newer successful sector selection", async () => {
  let rejectFirst;
  await sectorSearchFixture(async ({ harness }) => {
    button(harness.tree, "PCB").props.onClick();
    button(harness.tree, "CPO").props.onClick();
    await harness.flush();
    rejectFirst(Error("Error invoking remote method 'market:analyze-sector': Error: 旧请求超时"));
    await harness.flush();
    assert.equal(walk(harness.tree).filter(node => node.props?.role === "alert").length, 0);
    assert.equal(text(find(harness.tree, node => node.props?.className === "sector-query-result")), "板块个股CPO返回板块涨幅排行");
    assert.ok(text(harness.tree).includes("CPO"));
  }, {
    analyzeSector: request => request.name === "PCB"
      ? new Promise((resolve, reject) => { rejectFirst = reject; })
      : Promise.resolve({ name: "CPO", code: "881280", constituents: [{ code: "300308", name: "中际旭创", changePct: 2 }] })
  });
});

test("a failed ranking refresh gives recovery advice and preserves last good rows without announcing IPC details", () => {
  const rawError = "Error invoking remote method 'market:get-sectors': Error: 网络超时";
  const harness = createHookHarness(SectorView, { runEffects: false, props: {
    rows: [{ name: "半导体", code: "881121", returns: { r1: 3 }, constituents: [] }],
    loading: false, loadError: rawError, onRefresh: async () => false, onOpenStock() {}
  } });
  try {
    harness.render();
    const warning = find(harness.tree, node => node.props?.role === "alert");
    assert.match(text(warning), /暂未取得最新板块排行/);
    assert.match(text(warning), /上一次有效结果/);
    assert.match(text(warning), /重试/);
    assert.doesNotMatch(text(warning), /Error|remote method|market:get-sectors/);
    const details = find(harness.tree, node => node.type === "details" && text(node).includes("技术详情"));
    assert.equal(Boolean(details.props.open), false);
    assert.ok(text(details).includes(rawError));
    const html = renderToStaticMarkup(harness.tree);
    assert.match(html, /半导体/);
  } finally { harness.dispose(); }
});

test("editing a sector query cannot submit a candidate from the previous query", async () => {
  const requests = [];
  await sectorSearchFixture(async ({ harness, edit, submit, runSearchTimer }) => {
    edit("半导体"); await runSearchTimer();
    edit("PCB"); submit(); await harness.flush();
    assert.deepEqual(requests.map(request => typeof request === "string" ? request : request.name), ["PCB"]);
  }, { searchSectors: async () => [{ code: "881121", name: "半导体" }], analyzeSector: async request => { requests.push(request); return { name: request.name, constituents: [] }; } });
});

test("an in-flight sector search is invalidated before the next render after editing", async () => {
  let resolveOld;
  const requests = [];
  await sectorSearchFixture(async ({ harness, field, edit, submit, runSearchTimer }) => {
    edit("半导体");
    const oldSearch = runSearchTimer();
    // Complete the old request after the input event but before React's next effect.
    field().props.onChange({ target: { value: "PCB" } });
    resolveOld([{ code: "881121", name: "半导体" }]);
    await oldSearch; await harness.flush();
    assert.equal(walk(harness.tree).filter(node => node.props?.className === "sector-suggestions").length, 0);
    submit(); await harness.flush();
    assert.deepEqual(requests.map(request => request.name), ["PCB"]);
  }, { searchSectors: () => new Promise(resolve => { resolveOld = resolve; }), analyzeSector: async request => { requests.push(request); return { name: request.name, constituents: [] }; } });
});

test("sector flows drop false precision and concept rows open as concept boards", () => {
  assert.equal(formatSectorFlow(24_000_000), "+2400 万");
  assert.equal(formatSectorFlow(-60_000_000), "-6000 万");
  assert.equal(formatSectorFlow(2_372_000_000), "+23.72 亿");
  assert.equal(formatSectorFlow(null), "--");
  const [row] = conceptBoardRows([{ kind: "concept", id: "ths:concept:301558", code: "301558", conceptCid: "301558", indexCode: "885710", name: "固态电池", changePct: 3.1,
    netInflow: 8e8, memberCount: null, leaderName: "", limitUps: 2, limitUpStocks: [{ code: "600001", name: "甲" }, { code: "600002", name: "乙" }] }]);
  assert.equal(row.boardType, "concept");
  assert.equal(row.code, "885710");
  assert.equal(row.poolLimitUps, 2);
  assert.deepEqual(row.leaders.map(item => item.name), ["甲", "乙"]);
  const markup = renderToStaticMarkup(React.createElement(SectorGainersTable, { rows: [row], expandedName: "", detailOrigin: "board", expandedRowRef: { current: null }, onToggle: () => {}, renderDetail: () => null }));
  assert.match(markup, /2 家/);
  assert.match(markup, /\+8\.00 亿/);
});

test("industry ranking reflects confirmed limit-ups after opening and collapsing a row", async () => {
  const rows = [{ code: "881121", name: "半导体", returns: { r1: 4 }, poolLimitUps: 0, memberCount: 5 }];
  await sectorSearchFixture(async ({ harness }) => {
    const table = () => find(harness.tree, node => node.type === SectorGainersTable).props;
    assert.equal(table().rows[0].poolLimitUps, 0);
    assert.doesNotMatch(text(harness.tree), /同花顺行业：当日涨幅/);
    table().onToggle(table().rows[0], false);
    await harness.flush();
    assert.equal(table().rows[0].poolLimitUps, 2);
    assert.deepEqual(table().rows[0].rankLimitUpStocks.map(stock => stock.name), ["甲", "乙"]);
    table().onToggle(table().rows[0], true);
    await harness.flush();
    assert.equal(table().rows[0].poolLimitUps, 2);
  }, { analyzeSector: async () => ({ name: "半导体", constituents: [
    { code: "600001", name: "甲", isLimitUp: true }, { code: "600002", name: "乙", isLimitUp: true }
  ] }) }, rows);
});

test("concept-only board stays usable and refreshing its members keeps the concept identity", async () => {
  const concept = { name: "芯片", conceptCid: "42", code: "42", indexCode: "", changePct: 1, limitUps: null, limitUpStocks: [] };
  const calls = [];
  await sectorSearchFixture(async ({ harness }) => {
    const table = find(harness.tree, node => node.type === SectorGainersTable).props;
    assert.equal(table.rows[0].name, concept.name);
    table.onToggle(table.rows[0], false);
    await harness.flush();
    button(find(harness.tree, node => node.type === SectorGainersTable).props.renderDetail(), "刷新个股数据").props.onClick();
    await harness.flush();
    assert.equal(calls[1].boardType, "concept");
    assert.equal(calls[1].conceptCid, "42");
    assert.equal(calls[1].forceRefresh, true);
  }, { analyzeSector: async request => {
    calls.push(request);
    return { name: request.name, constituents: [{ code: "600001", isLimitUp: true }] };
  } }, [], { concepts: [concept], themes: [], warnings: [], limitUpTotal: null, conceptLimitUpSource: "" });
});

test("refreshing industry members replaces an earlier count including a confirmed zero", async () => {
  let sealed = true;
  await sectorSearchFixture(async ({ harness }) => {
    const table = () => find(harness.tree, node => node.type === SectorGainersTable).props;
    table().onToggle(table().rows[0], false);
    await harness.flush();
    assert.equal(table().rows[0].poolLimitUps, 1);
    sealed = false;
    button(find(harness.tree, node => node.type === SectorGainersTable).props.renderDetail(), "刷新个股数据").props.onClick();
    await harness.flush();
    assert.equal(table().rows[0].poolLimitUps, 0);
  }, { analyzeSector: async () => ({ name: "行业甲", memberCount: 1, constituents: [
    { code: "600001", name: "甲", isLimitUp: sealed, latest: 10, preClose: 10, quoteStatus: "live" }
  ] }) }, [{ name: "行业甲", memberCount: 1, poolLimitUps: 0 }]);
});

test("an open industry follows a new board snapshot and discards the previous in-flight detail", async () => {
  let finishOld, calls = 0;
  const row = { name: "行业甲", memberCount: 2, poolLimitUps: 0 };
  await sectorSearchFixture(async ({ props, harness }) => {
    const table = () => find(harness.tree, node => node.type === SectorGainersTable).props;
    table().onToggle(table().rows[0], false);
    props.rows = [{ ...row, poolLimitUps: 1 }];
    harness.render();
    await harness.flush();
    assert.equal(calls, 2);
    finishOld({ name: row.name, constituents: [] });
    await harness.flush();
    assert.equal(table().rows[0].poolLimitUps, 2);
    assert.equal(table().expandedName, row.name);
  }, { analyzeSector: () => ++calls === 1 ? new Promise(resolve => { finishOld = resolve; })
    : Promise.resolve({ name: row.name, constituents: [{ code: "600001", isLimitUp: true }, { code: "600002", isLimitUp: true }] }) }, [row]);
});

for (const kind of ["industry", "concept"]) {
  test(`${kind} ranking loads membership counts without expansion and opening details updates the count`, async () => {
    const row = { name: "测试板块", code: kind === "industry" ? "881121" : "885998", indexCode: "885998", conceptCid: "308977", memberCount: 2, poolLimitUps: null, limitUps: null };
    let finishCount;
    const requests = [];
    const result = count => ({ limitUps: count, limitUpStocks: count ? [{ code: "600001", name: "甲" }] : [], memberCount: 2, countComplete: true, asOfDate: "2026-11-11" });
    await sectorSearchFixture(async ({ harness }) => {
      const table = () => find(harness.tree, node => node.type === SectorGainersTable).props;
      table().onCountVisible(table().rows[0]);
      finishCount(result(1));
      await harness.flush();
      assert.equal(table().rows[0].poolLimitUps, 1);
      assert.equal(table().expandedName, "");
      assert.equal(requests[0].boardType, kind);
      table().onCountVisible(table().rows[0]);
      assert.equal(requests.length, 1, "rerender must not refetch the same snapshot");
      table().onToggle(table().rows[0], false);
      await harness.flush();
      assert.equal(table().rows[0].poolLimitUps, 0, "confirmed fresh zero replaces earlier positive count");
    }, {
      getSectorLimitUpCount: input => { requests.push(input); return new Promise(resolve => { finishCount = resolve; }); },
      analyzeSector: async () => ({ name: row.name, limitCount: result(0), constituents: [{ code: "600001", name: "甲", isLimitUp: false }] })
    }, kind === "industry" ? [row] : [], kind === "concept" ? { concepts: [row], themes: [], warnings: [], limitUpTotal: null, conceptLimitUpSource: "" } : undefined);
  });
}

test("incomplete counts show a lower bound and unavailable counts never render zero", () => {
  const markup = renderToStaticMarkup(React.createElement(SectorGainersTable, {
    rows: [{ name: "部分", returns: {}, leaders: [], limitUps: 2, limitCount: { countComplete: false } }, { name: "缺失", returns: {}, leaders: [], limitUps: null }],
    expandedName: "", detailOrigin: "board", expandedRowRef: { current: null }, onToggle() {}, renderDetail: () => null
  }));
  assert.match(markup, /≥2 家/);
  assert.match(markup, /class="muted">--/);

  const loadingChain = renderToStaticMarkup(React.createElement(ConceptChainPanel, { data: null, loading: true, onOpen() {} }));
  assert.match(loadingChain, /加载细分概念/);
  const loadedChain = renderToStaticMarkup(React.createElement(ConceptChainPanel, {
    loading: false,
    onOpen() {},
    data: {
      name: "算力", source: "同花顺", thsStatus: "已连接", message: "链条说明", stockCount: 20, query: "算力",
      groups: [{ name: "上游", segments: [{ name: "光模块", role: "核心", description: "高速光模块", stockCount: 5, overlapRatio: 0.25 }] }]
    }
  }));
  assert.match(loadedChain, /光模块/);
  assert.match(loadedChain, /25\.0%/);
  const emptyChain = renderToStaticMarkup(React.createElement(ConceptChainPanel, {
    loading: false,
    onOpen() {},
    data: { name: "冷门", query: "冷门", groups: [] }
  }));
  assert.match(emptyChain, /暂未取得可用细分概念/);
});

test("useVirtualWindow clears stale atBottom on itemCount expansion and resets scrollTop on resetKey change", () => {
  const { useVirtualWindow } = require("../../components/useVirtualWindow.ts");
  const prevRaf = global.requestAnimationFrame;
  const prevCancelRaf = global.cancelAnimationFrame;
  const rafQueue = [];
  global.requestAnimationFrame = cb => { rafQueue.push(cb); return rafQueue.length; };
  global.cancelAnimationFrame = () => {};

  const container = { clientHeight: 400, scrollTop: 2600, scrollHeight: 3000 };
  const containerRef = { current: container };
  let itemCount = 100;
  let resetKey = "sectorA|all|";
  const harness = createHookHarness(() => useVirtualWindow({
    itemCount,
    rowHeight: 30,
    overscan: 4,
    threshold: 80,
    containerRef,
    resetKey
  }));
  try {
    harness.render();
    // Scroll to bottom of 100-item list -> atBottom = true, endIndex = 100
    harness.tree.onScroll({ currentTarget: container });
    harness.render();
    assert.equal(harness.tree.endIndex, 100);

    // Click "加载更多": itemCount grows to 150 while resetKey stays identical.
    // Must NOT jump to row 150 or reset scrollTop to 0.
    itemCount = 150;
    container.scrollHeight = 4500;
    harness.render();
    assert.equal(container.scrollTop, 2600, "expanding itemCount must preserve scrollTop");
    assert.ok(harness.tree.endIndex < 120, `expected newly revealed intermediate rows near 100, got endIndex=${harness.tree.endIndex}`);
    while (rafQueue.length) rafQueue.shift()();
    harness.render();
    assert.ok(harness.tree.endIndex < 120, "re-measure after rAF must stay near current scroll offset, not jump to bottom");

    // Changing filter/search/sector/sort via resetKey resets scrollTop to 0.
    resetKey = "sectorB|up|";
    harness.render();
    assert.equal(container.scrollTop, 0, "filter/sector/sort resetKey change must reset scrollTop to 0");
    assert.equal(harness.tree.startIndex, 0);
  } finally {
    harness.dispose();
    if (prevRaf === undefined) delete global.requestAnimationFrame; else global.requestAnimationFrame = prevRaf;
    if (prevCancelRaf === undefined) delete global.cancelAnimationFrame; else global.cancelAnimationFrame = prevCancelRaf;
  }
});

test("LimitUpPool search clear button resets virtual scrollTop to 0", () => {
  const LimitUpPool = require("../dashboard/LimitUpPool.tsx").default;
  const prevWindow = global.window;
  const prevRO = global.ResizeObserver;
  const prevLayout = React.useLayoutEffect;
  React.useLayoutEffect = (...args) => React.useEffect(...args);
  const scrollNode = { scrollTop: 320, clientHeight: 400 };
  const headNode = { getBoundingClientRect: () => ({ height: 28 }) };
  global.window = {
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout: () => 1,
    clearTimeout() {},
    addEventListener() {},
    removeEventListener() {}
  };
  global.ResizeObserver = class { observe() {} disconnect() {} };
  const Component = LimitUpPool.type || LimitUpPool;
  const harness = createHookHarness(Component, {
    props: {
      items: [
        { code: "600519", name: "贵州茅台", secid: "1.600519", latest: 1500, changePct: 10, consecutiveBoards: 1 }
      ],
      onOpen() {},
      onAdd() {}
    },
    bindRefs: tree => {
      const scrollEl = find(tree, n => n.props?.className === "limit-grid-scroll");
      if (scrollEl?.props?.ref) scrollEl.props.ref.current = scrollNode;
      const headEl = find(tree, n => typeof n.props?.className === "string" && n.props.className.includes("limit-analysis-head"));
      if (headEl?.props?.ref) headEl.props.ref.current = headNode;
    }
  });
  try {
    harness.render();
    const input = find(harness.tree, n => n.type === "input" && n.props?.["aria-label"] === "筛选涨停池");
    input.props.onChange({ target: { value: "茅台" } });
    harness.render();
    scrollNode.scrollTop = 240;
    const clearBtn = find(harness.tree, n => n.type === "button" && n.props?.["aria-label"] === "清除涨停池筛选");
    assert.ok(clearBtn, "clear button should render when query is non-empty");
    clearBtn.props.onClick();
    assert.equal(scrollNode.scrollTop, 0, "clicking × clear button must reset scrollTop to 0");
  } finally {
    harness.dispose();
    React.useLayoutEffect = prevLayout;
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
    if (prevRO === undefined) delete global.ResizeObserver; else global.ResizeObserver = prevRO;
  }
});

test("QuickPlanModal reports HSGT overlay and HsgtWebView observes .mw-agent-drawer and class mutations", async () => {
  const { HSGT_DOM_OVERLAY_SELECTOR, default: HsgtWebView } = require("../hsgt/HsgtWebView.tsx");
  assert.ok(HSGT_DOM_OVERLAY_SELECTOR.includes(".mw-agent-drawer"), "HSGT overlay selector must include .mw-agent-drawer");

  const quickPlanSource = fs.readFileSync(path.join(__dirname, "../../components/QuickPlanModal.tsx"), "utf8");
  assert.match(quickPlanSource, /useReportHsgtOverlay\(Boolean\(target\)\)/, "QuickPlanModal must report active overlay to HSGT");

  const saved = {};
  for (const key of ["window", "document", "MutationObserver", "ResizeObserver", "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle"]) {
    saved[key] = global[key];
  }
  const prevLayout = React.useLayoutEffect;
  React.useLayoutEffect = (...args) => React.useEffect(...args);
  let mutationOpts = null;
  const observedResizeTargets = [];
  const docEl = { tagName: "HTML" };
  const pageEl = { tagName: "MAIN", className: "page" };
  const parentEl = { tagName: "DIV", className: "hsgt-workspace" };
  const frameEl = {
    parentElement: parentEl,
    closest: sel => (sel === ".page" ? pageEl : null),
    getBoundingClientRect: () => ({ left: 100, top: 100, width: 500, height: 400 })
  };
  global.getComputedStyle = () => ({ overflow: "visible", overflowY: "visible", overflowX: "visible" });
  global.window = {
    innerWidth: 1024,
    innerHeight: 720,
    stockApi: {
      thsWeb: {
        show: async () => ({ open: true }),
        hide: async () => ({ open: false }),
        setBounds: async () => ({ open: true }),
        state: async () => ({ open: true })
      }
    },
    setInterval: () => 1,
    clearInterval() {},
    addEventListener() {},
    removeEventListener() {}
  };
  global.document = {
    body: {},
    documentElement: docEl,
    hidden: false,
    querySelector: () => null,
    addEventListener() {},
    removeEventListener() {}
  };
  global.MutationObserver = class {
    observe(_target, opts) { mutationOpts = opts; }
    disconnect() {}
  };
  global.ResizeObserver = class {
    observe(target) { observedResizeTargets.push(target); }
    disconnect() {}
  };
  global.requestAnimationFrame = () => 1;
  global.cancelAnimationFrame = () => {};
  const harness = createHookHarness(HsgtWebView, {
    bindRefs: tree => {
      const node = walk(tree).find(n => n.props?.className === "hsgt-web-frame");
      if (node?.props?.ref) node.props.ref.current = frameEl;
    }
  });
  try {
    harness.render();
    await harness.flush();
    assert.ok(mutationOpts?.attributeFilter?.includes("class"), "MutationObserver must include 'class' in attributeFilter");
    assert.ok(observedResizeTargets.includes(frameEl), "ResizeObserver must observe frame");
    assert.ok(observedResizeTargets.includes(parentEl), "ResizeObserver must observe parent container");
    assert.ok(observedResizeTargets.includes(pageEl), "ResizeObserver must observe .page ancestor");
    assert.ok(observedResizeTargets.includes(docEl), "ResizeObserver must observe documentElement");
  } finally {
    harness.dispose();
    React.useLayoutEffect = prevLayout;
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete global[key]; else global[key] = value;
    }
  }
});
