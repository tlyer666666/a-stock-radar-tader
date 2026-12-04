"use strict";

const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { registerTypeScript } = require("../qa/register-typescript.cjs");

let restoreTypeScript;
let ProfessionalReview;
let FACTOR_GROUPS;
let buildStockReviewDecision, stockReviewFromPayload, DecisionReview, restoreStockReviewSnapshot, resolveStockReviewPlanRows, stockReviewContext, ArchiveView, ReviewJournal;

before(() => {
  restoreTypeScript = registerTypeScript();
  ({ default: ProfessionalReview, FACTOR_GROUPS, buildStockReviewDecision, stockReviewFromPayload, DecisionReview, restoreStockReviewSnapshot, resolveStockReviewPlanRows, stockReviewContext, ArchiveView, ReviewJournal } = require("./ProfessionalReview.tsx"));
});

function stockFixture() {
  const history = Array.from({length:70}, (_,i) => { const close=10+i*.05; return {date:new Date(Date.UTC(2026,6,23+i)).toISOString().slice(0,10),open:close-.02,high:close+.08,low:close-.08,close,volume:1000000,amount:200000000}; });
  return { security:{code:"600001",name:"合成测试证券",assetType:"stock"}, quote:{latest:history.at(-1).close,amount:200000000}, history,
    actualProvider:"synthetic-test", updatedAt:"2026-09-30T08:00:00Z", analysis:{mrs:99,maBull:true,slopesUp:true,limitEvent:{date:history.at(-8).date,low:history.at(-8).low},rsSector:2,historicalEdge:{sampleCount:100,winRate5:99,average5:12},qualification:{riskVetoPassed:true}}, sector:{name:"合成行业"} };
}
test("ordered stock review preserves observed trend but never invents missing risk prices or market confirmation", () => {
  const payload=stockFixture();
  const decision=buildStockReviewDecision(payload);
  assert.equal(decision.marketGate,"unknown");
  assert.equal(decision.stage,"趋势延续观察");
  assert.equal(decision.canPlan,false);
  assert.equal(decision.levels.stop,null);assert.equal(decision.levels.target,null);
  assert.deepEqual(decision.steps.map(s=>s.id),["data","market","stock","conflicts","next"]);
  const altered=structuredClone(payload);altered.analysis.mrs=1;altered.analysis.historicalEdge.winRate5=0;
  assert.equal(buildStockReviewDecision(altered).stage,decision.stage,"old scores and 5-day wins are not independent trend votes");
  const stock=stockReviewFromPayload(payload);
  assert.equal(stock.factors.length,20);
  assert.equal(stock.plan.stop,null);assert.equal(stock.plan.target,null);
});
test("missing, future or duplicate daily bars cannot establish an actionable stock phase", () => {
  for (const mutate of [p=>p.history=[],p=>p.history.push({...p.history.at(-1),date:"2026-10-01"}),p=>p.history[20].date=p.history[19].date,p=>p.history[10].date="2026-99-99",p=>p.history[10].low=999]) {
    const payload=stockFixture();mutate(payload);
    const decision=buildStockReviewDecision(payload);
    assert.equal(decision.status,"insufficient");assert.equal(decision.canPlan,false);
  }
});
test("intraday observations and mismatched market dates never become confirmed context",()=>{
  const payload=stockFixture();payload.updatedAt="2026-09-30T03:00:00Z";
  const decision=buildStockReviewDecision(payload,{decision:{asOf:"2026-09-30",marketGate:"open"}});
  assert.equal(decision.stage,"趋势延续观察");assert.equal(decision.status,"watch");
  assert.match(decision.steps[0].state,/盘中/);
  assert.equal(buildStockReviewDecision(payload,{decision:{asOf:"2026-09-29",marketGate:"open"}}).marketGate,"unknown");
  assert.equal(decision.canPlan,false);
});
test("explicit ST status is a veto even when the display name has no ST marker",()=>{
  for(const location of ["security","quote"]){
    const payload=stockFixture();payload[location].isST=true;
    assert.equal(buildStockReviewDecision(payload,{decision:{asOf:payload.history.at(-1).date,marketGate:"open"}}).status,"blocked");
  }
});
test("an intraday break is provisional, not a confirmed closing-price invalidation",()=>{
  const payload=stockFixture();payload.updatedAt="2026-09-30T03:00:00Z";payload.history.at(-1).close=10;payload.history.at(-1).low=9.9;
  const decision=buildStockReviewDecision(payload,{decision:{asOf:payload.history.at(-1).date,marketGate:"open"}});
  assert.equal(decision.status,"watch");
  assert.match(decision.steps.find(s=>s.id==="conflicts").facts.join(" "),/盘中.*待收盘/);
  assert.doesNotMatch(decision.steps.find(s=>s.id==="conflicts").facts.join(" "),/原结构失效/);
});
test("old bars and a matching old market snapshot remain historical observations",()=>{
  const payload=stockFixture();
  payload.history.forEach(row=>row.date=new Date(Date.parse(row.date)-29*86400000).toISOString().slice(0,10));
  payload.analysis.limitEvent.date=payload.history.at(-8).date;
  const decision=buildStockReviewDecision(payload,{generatedAt:"2026-09-01T08:00:00Z",decision:{asOf:"2026-09-01",marketGate:"open"}});
  assert.equal(decision.status,"watch");assert.equal(decision.marketGate,"unknown");
  assert.match(decision.steps[0].facts.join(" "),/陈旧/);
  assert.equal(decision.stage,"趋势延续观察","retain the observed historical trend");
});
test("an observed anchor break and upstream risk facts stay visible",()=>{
  const payload=stockFixture();payload.history.at(-1).close=10;payload.history.at(-1).low=9.9;
  payload.analysis.risks=["合成待核公告风险"];
  const decision=buildStockReviewDecision(payload);
  assert.equal(decision.status,"blocked");
  assert.match(decision.steps.find(s=>s.id==="conflicts").facts.join(" "),/原结构失效.*合成待核公告风险/);
});
test("market rule rejection and unsupported assets remain distinct from missing evidence",()=>{
  const payload=stockFixture();const market={date:payload.history.at(-1).date,decision:{asOf:payload.history.at(-1).date,marketGate:"blocked"}};
  assert.equal(buildStockReviewDecision(payload,market).status,"blocked");
  payload.security.name="*ST合成";
  assert.equal(buildStockReviewDecision(payload).status,"blocked");
});
test("non A-share codes are out of scope while the 920 Beijing code family stays eligible",()=>{
  const payload=stockFixture();const market={decision:{asOf:payload.history.at(-1).date,marketGate:"open"}};
  for(const code of ["AAPL","00700","510300","100001",""]){payload.security.code=code;assert.equal(buildStockReviewDecision(payload,market).status,"blocked");}
  payload.security.code="920001";assert.equal(buildStockReviewDecision(payload,market).status,"conditional");
});
test("ordered summary has five evidence steps and no probability or position recommendation",()=>{
  const html=renderToStaticMarkup(React.createElement(DecisionReview,{decision:buildStockReviewDecision(stockFixture())}));
  for(const text of ["数据是否可用","市场与板块","阶段与关键证据","冲突与失效","次日条件情景"])assert.ok(html.includes(text));
  assert.doesNotMatch(html,/胜率|\/100|建议仓位|60%–80%/);
});

test("professional stock review keeps the complete five-group twenty-factor contract", () => {
  assert.equal(FACTOR_GROUPS.length, 5);
  const factors = FACTOR_GROUPS.flatMap((group) => group.factors);
  assert.equal(factors.length, 20);
  assert.equal(new Set(factors).size, factors.length);
});

after(() => restoreTypeScript?.());

test("professional review renders its critical navigation shell", () => {
  const html = renderToStaticMarkup(React.createElement(ProfessionalReview));
  assert.match(html, /<h1>专业复盘<\/h1>/);
  assert.match(html, /市场复盘/);
  assert.match(html, /个股复盘/);
  assert.match(html, /复盘档案 0/);
  assert.match(html, /aria-label="专业复盘页面"/);
  assert.equal((html.match(/role="tab"/g) || []).length, 3);
  assert.equal((html.match(/aria-selected="true"/g) || []).length, 1);
  assert.match(html, /重新计算/);
});


test("deep stock evidence uses observed windows, missing turnover stays missing and contradictions are ranked",()=>{
  const payload=stockFixture();payload.history.at(-1).volume=2000000;
  const result=buildStockReviewDecision(payload);
  assert.equal(result.metrics.find(m=>m.id==='volumeRatio20').value,2);
  assert.ok(Math.abs(result.metrics.find(m=>m.id==='return20').value-(13.45/12.45-1)*100)<1e-9);
  const anchor=result.observedLevels.find(l=>l.id==='eventLow');
  assert.equal(anchor.price,payload.history.at(-8).low);assert.equal(anchor.asOf,payload.history.at(-8).date);
  assert.ok(result.evidence.every((e,i,all)=>!i||all[i-1].priority<=e.priority));
  assert.equal(result.context.find(c=>c.id==='sector').state,'口径待核');
  assert.equal(result.scenarios.length,3);assert.ok(result.scenarios.every(s=>s.confirmation&&s.invalidation));
  delete payload.history[55].amount;delete payload.history[55].volume;
  const missing=buildStockReviewDecision(payload);
  assert.equal(missing.metrics.find(m=>m.id==='volumeRatio20').value,null);
  assert.equal(missing.metrics.find(m=>m.id==='amount20').value,null);
  assert.equal(missing.stage,'趋势延续观察','missing flow does not erase valid price evidence');
});
test("invalid prices never leak into richer observations and an adverse structure outranks unverified context",()=>{
  const p=stockFixture();p.history.at(-1).close=10;p.history.at(-1).low=9.9;
  const result=buildStockReviewDecision(p);
  assert.equal(result.evidence[0].tone,'risk');
  assert.match(result.evidence[0].detail,/结构失效/);
  p.history[10].close=NaN;
  const invalid=buildStockReviewDecision(p);
  assert.ok(invalid.metrics.every(m=>m.value===null));
  assert.ok(invalid.observedLevels.every(l=>l.price===null));
  assert.doesNotMatch(JSON.stringify(invalid),/NaN|Infinity/);
});
test("rich decision UI exposes actual evidence and observations outside legacy score details",()=>{
  const html=renderToStaticMarkup(React.createElement(DecisionReview,{decision:buildStockReviewDecision(stockFixture())}));
  for(const text of ['关键数据','参考价位','先看风险','市场与板块背景','20 根涨跌','涨停锚点低点','怎么确认','什么情况说明判断错了'])assert.ok(html.includes(text),text);
  assert.doesNotMatch(html,/胜率|建议仓位|\/100/);
});

test('blank and non-numeric market/execution evidence remain unavailable rather than becoming zero scores', () => {
  for (const missing of [null, '   ', false, true, [], {}]) {
    const payload = stockFixture();
    payload.analysis.marketScore = missing;
    payload.analysis.executionReadiness = {score: missing};
    payload.analysis.infoScore = missing;
    const stock = stockReviewFromPayload(payload);
    for (const id of ['market', 'execution', 'information']) {
      assert.equal(stock.factors.find(f => f.id === id).available, false, `${id}: ${JSON.stringify(missing)}`);
    }
  }
});


test('genuine numeric zero and numeric text remain available as observed evidence', () => {
  for (const observed of [0, '0', 42, ' 42.5 ']) {
    const payload = stockFixture();
    payload.analysis.marketScore = observed;
    payload.analysis.executionReadiness = {score: observed};
    payload.analysis.infoScore = observed;
    const stock = stockReviewFromPayload(payload);
    for (const id of ['market', 'execution', 'information']) assert.equal(stock.factors.find(f => f.id === id).available, true, id);
  }
});

function archiveRecord(snapshot, type = 'stock') {
  return {id:'synthetic-record',type,title:'合成档案',date:'2026-10-01',score:50,verdict:'观察',note:'',createdAt:'2026-10-01T00:00:00Z',snapshot};
}

test('archive boundary accepts generated and legacy snapshots without altering historical evidence', () => {
  const {isReviewRecord} = require('./reviewArchive.ts');
  const current = archiveRecord(stockReviewFromPayload(stockFixture()));
  const before = JSON.stringify(current);
  assert.equal(isReviewRecord(current),true);
  const legacy = structuredClone(current);
  for(const key of ['decision','diagnostics','keyLevels','factorLeaders','checklist','scenarios','factorEngine','certainty']) delete legacy.snapshot[key];
  assert.equal(isReviewRecord(legacy),true,'omitted legacy evidence remains restorable without current-data recomputation');
  const market = require('../electron/review-service.cjs').buildProfessionalReviewSnapshot({generatedAt:'2026-10-01T08:00:00Z'});
  assert.equal(isReviewRecord(archiveRecord(market,'market')),true);
  assert.equal(isReviewRecord({...archiveRecord(market,'market'),ai:{headline:'分歧',cycle:'分歧',posture:'低吸',focus:['机器人'],model:'deepseek-chat',generatedAt:'2026-11-03T07:00:00Z'}}),true,'records may carry the AI conclusion');
  assert.equal(isReviewRecord({...archiveRecord(market,'market'),ai:{cycle:'分歧'}}),false,'an AI conclusion needs a headline');
  const validAiReview = {
    asOfDate: '2026-10-01', headline: '主线轮动修复', confidence: '高', softwareRegime: '震荡偏强',
    cycle: { phase: '弱修复', reason: '连板晋级率回升' }, market: '量能温和放大',
    mainlines: [{ name: '半导体', comment: '前排封板稳固', stage: '发酵' }],
    ladder: '4连板领涨', indices: '双创领涨',
    nextDay: { posture: '前排分歧低吸', focus: ['半导体'], avoid: ['高位缩量加速'] },
    risks: ['外围波动'], deepReport: '### 一、盘面定性\n修复延续。',
    primaryCall: { verdict: '只做前排低吸', probabilityPct: 68, mainPath: '回踩承接', soleFocus: '半导体龙头', soleTrap: '后排跟风', invalidation: '炸板率超35%' },
    model: 'deepseek-chat', generatedAt: '2026-10-01T08:00:00Z', cached: true
  };
  assert.equal(isReviewRecord({...archiveRecord(market,'market'),aiReview:validAiReview}),true,'records may carry full archived AI market review');
  assert.equal(isReviewRecord({...archiveRecord(market,'market'),aiReview:{headline:{bad:true}}}),false,'invalid aiReview must be rejected');
  const oldMarket = structuredClone(market);delete oldMarket.decision;
  assert.equal(isReviewRecord(archiveRecord(oldMarket,'market')),true);
  assert.equal(JSON.stringify(current),before);
});

test('detailed stock archives cannot bypass required containers or inject render objects anywhere in displayed evidence', () => {
  const {isReviewRecord} = require('./reviewArchive.ts');
  const paths = [
    ['factors', [null]], ['checklist.confirmed', null], ['security.name', {bad:true}],
    ['quote.industry', {bad:true}], ['analysis.exactNode', {bad:true}], ['factorEngine.note', {bad:true}],
    ['certainty.label', {bad:true}], ['evidence', [null]], ['risks', [{bad:true}]], ['plan.invalidations', {}],
    ['factorLeaders.risk', null], ['keyLevels', [null]], ['diagnostics.maxDrawdownLabel', {}], ['scenarios', [null]],
    ['decision.steps', [null]], ['decision.steps.0.facts', null], ['decision.context.0.facts', {}], ['decision.metrics', [null]],
    ['decision.observedLevels.0.label', {}], ['decision.evidence', [null]], ['decision.scenarios', {}], ['decision.limitations', [null]],
    ['factorEngine', undefined], ['factors', undefined], ['evidence', undefined], ['risks', undefined], ['plan', undefined], ['plan.invalidations', undefined]
  ];
  for(const [path,value] of paths){
    const candidate=archiveRecord(stockReviewFromPayload(stockFixture()));const parts=path.split('.');const leaf=parts.pop();let parent=candidate.snapshot;
    for(const part of parts)parent=parent[part]; if(value===undefined)delete parent[leaf];else parent[leaf]=value;
    assert.equal(isReviewRecord(candidate),false,path);
  }
});

test('market archive boundary covers market/ecology, index returns and every mapped display collection', () => {
  const {isReviewRecord} = require('./reviewArchive.ts');
  const build = () => require('../electron/review-service.cjs').buildProfessionalReviewSnapshot({generatedAt:'2026-10-01T08:00:00Z'});
  for(const [path,value] of [
    ['market', null], ['ecology', null], ['market.upCount', {}], ['regime.name', {}], ['indices', [null]],
    ['indices', [{name:'合成',returns:null}]], ['focusSectors', [null]], ['leaders', [{name:{bad:true}}]],
    ['evidence', {}], ['riskSignals', [null]], ['scenarios', [{name:'合成',conditions:null}]],
    ['nextPlan.focus', {}], ['sources', {}], ['methodology.note', {}], ['decision.steps', null]
  ]){
    const candidate=archiveRecord(build(),'market');const parts=path.split('.');const leaf=parts.pop();let parent=candidate.snapshot;
    for(const part of parts)parent=parent[part];parent[leaf]=value;assert.equal(isReviewRecord(candidate),false,path);
  }
});

test('stockReviewFromPayload maps sectorLadder, marketEmotion, firstBoardQuality and historicalEdge cleanly', () => {
  const payload = stockFixture();
  payload.actualProvider = 'ths';
  payload.announcements = [{ title: '签约公告', direction: 'positive', score: 2, category: '业务', display_time: '2026-09-30' }];
  payload.analysis = {
    ...payload.analysis,
    score: 82,
    platformHigh: 13.8,
    supportLow: 12.1,
    ma5: 13.4,
    ma10: 13.1,
    volumeRatio: 1.1,
    relativeTurnover: 1.2,
    closePosition: 0.85,
    maxDrawdown: 5.2,
    sectorScore: 76,
    marketScore: 72,
    sectorLadderScore: 78,
    sectorLadder: { state: '主线强化', currentLimitUps: 6, maxHeight: 4, promotionRate: 0.5, breakRate: 0.15 },
    marketEmotion: { state: '情绪活跃', limitUpCount: 65, limitDownCount: 3, limitDownRatio: 0.04 },
    firstBoardQuality: { available: true, dataComplete: true, matched: true, score: 84, grade: 'A', summary: '首板扎实' },
    historicalEdge: { passed: true, sampleCount: 40, winRate5: 62, average5: 3.8, worstMdd5: 6.5 }
  };
  const review = stockReviewFromPayload(payload, { date: '2026-09-30', decision: { asOf: '2026-09-30', marketGate: 'open' } });
  assert.equal(review.factorEngine.thsActive, true);
  assert.equal(review.factors.find(f => f.id === 'ladder').passed, true);
  assert.equal(review.factors.find(f => f.id === 'firstBoard').passed, true);
  assert.equal(review.factors.find(f => f.id === 'historical').passed, true);

  assert.equal(restoreStockReviewSnapshot(null), null);
  const modern = restoreStockReviewSnapshot(review);
  assert.equal(modern.legacyDetailUnavailable, undefined);
  const restoredLegacy = restoreStockReviewSnapshot({ score: 66, verdict: '趋势观察', factors: [{ id: 'support', name: '支撑', score: 75, passed: true, detail: 'ok', weight: 10, source: 'test', available: true, status: 'strong' }] });
  assert.equal(restoredLegacy.legacyDetailUnavailable, true);
  assert.equal(restoredLegacy.factorEngine.providerLabel, '旧版复盘档案');

  assert.deepEqual(resolveStockReviewPlanRows(review), []);
  const contextLines = stockReviewContext(review);
  assert.ok(contextLines.some(line => line.startsWith('复盘结论：')));

  const archiveHtml = renderToStaticMarkup(React.createElement(ArchiveView, {
    records: [archiveRecord(review)],
    preview: false,
    onOpen: () => {},
    onExport: () => {}
  }));
  assert.ok(archiveHtml.includes('合成档案'));
  const emptyArchiveHtml = renderToStaticMarkup(React.createElement(ArchiveView, {
    records: [],
    preview: true,
    onOpen: () => {},
    onExport: () => {}
  }));
  assert.ok(emptyArchiveHtml.includes('预览复盘档案'));
});

test('applyUiScale skips CSS zoom in standalone Electron review window to prevent double zoom', () => {
  const { applyUiScale, applySavedVisualPreferences, UI_SCALE_STORAGE_KEY } = require('./domain/visualPreferences.ts');
  const prevWindow = global.window;
  const prevDocument = global.document;
  try {
    const store = new Map([[UI_SCALE_STORAGE_KEY, '120']]);
    const style = { zoom: '120%' };
    const dataset = {};
    global.document = { documentElement: { style, dataset } };
    global.window = {
      localStorage: {
        getItem: k => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => { store.set(k, String(v)); }
      },
      stockApi: {
        getReviewTheme: async () => ({ theme: 'dark' })
      }
    };
    assert.equal(applyUiScale(120), 120);
    assert.equal(style.zoom, '', 'standalone review window must clear CSS zoom when Electron controls native zoomFactor');
    applySavedVisualPreferences();
    assert.equal(style.zoom, '', 'focus/storage preference sync must not re-apply CSS zoom in standalone review window');

    // Pure browser/preview mode without stockApi still falls back to CSS zoom.
    delete global.window.stockApi;
    assert.equal(applyUiScale(120), 120);
    assert.equal(style.zoom, '120%');
  } finally {
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document; else global.document = prevDocument;
  }
});

test('ProfessionalReview hydrates non-empty native KV archive even when localStorage has an empty array', async () => {
  const { createHookHarness, text } = require('../qa/research-hook-harness.cjs');
  const { resetSafeStorageCache } = require('./safeStorage.ts');
  const prevWindow = global.window;
  const prevDocument = global.document;
  const ARCHIVE_KEY = 'a-stock-radar-professional-review-v1';
  const payload = stockFixture();
  payload.actualProvider = 'ths';
  const storedRecord = archiveRecord(stockReviewFromPayload(payload));
  const map = new Map([[ARCHIVE_KEY, '[]']]);
  let resolveKv;
  global.window = {
    localStorage: {
      getItem: k => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => { map.set(k, String(v)); },
      removeItem: k => { map.delete(k); }
    },
    stockApi: {
      getProfessionalReview: async () => null,
      kvGet: key => key === ARCHIVE_KEY ? new Promise(resolve => { resolveKv = resolve; }) : Promise.resolve(null),
      kvSet: async () => true
    },
    addEventListener() {},
    removeEventListener() {},
    setTimeout: () => 1,
    clearTimeout() {}
  };
  global.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  resetSafeStorageCache();
  const harness = createHookHarness(ProfessionalReview, { props: {} });
  try {
    harness.render();
    assert.match(text(harness.tree), /复盘档案 0/);
    resolveKv(JSON.stringify([storedRecord]));
    await harness.flush();
    assert.match(text(harness.tree), /复盘档案 1/, 'hydrated KV archive must replace empty local []');
    assert.equal(JSON.parse(map.get(ARCHIVE_KEY)).length, 1, 'hydrated KV archive must also persist to localStorage');
  } finally {
    harness.dispose();
    resetSafeStorageCache();
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document; else global.document = prevDocument;
  }
});

test('SelectionKline useCvdPalette reacts to data-color-vision mutations without remounting', () => {
  const { createHookHarness } = require('../qa/research-hook-harness.cjs');
  const { useCvdPalette } = require('./features/strategy-selection/SelectionKline.tsx');
  const prevDocument = global.document;
  const prevMO = global.MutationObserver;
  let attrValue = 'standard';
  let observedFilter = null;
  let notifyMutation = null;
  let disconnected = false;
  global.document = {
    documentElement: {
      getAttribute: name => (name === 'data-color-vision' ? attrValue : null)
    }
  };
  global.MutationObserver = class {
    constructor(cb) { notifyMutation = cb; }
    observe(_target, options) { observedFilter = options.attributeFilter; }
    disconnect() { disconnected = true; }
  };
  const harness = createHookHarness(() => useCvdPalette(true));
  try {
    harness.render();
    assert.equal(harness.tree, false);
    assert.deepEqual(observedFilter, ['data-color-vision']);
    attrValue = 'cvd';
    notifyMutation();
    harness.render();
    assert.equal(harness.tree, true, 'legend palette flips to cvd immediately on attribute mutation');
    attrValue = 'standard';
    notifyMutation();
    harness.render();
    assert.equal(harness.tree, false, 'legend palette flips back to standard immediately');
  } finally {
    harness.dispose();
    assert.equal(disconnected, true);
    if (prevDocument === undefined) delete global.document; else global.document = prevDocument;
    if (prevMO === undefined) delete global.MutationObserver; else global.MutationObserver = prevMO;
  }
});

test('C4: ReviewJournal saves exact typed draft immediately without prior blur and syncs on target switch', async () => {
  const { createHookHarness, find, text } = require('../qa/research-hook-harness.cjs');
  const { resetSafeStorageCache } = require('./safeStorage.ts');
  const REVIEW_ARCHIVE_KEY = 'a-stock-radar-professional-review-v1';

  // Part 1: ReviewJournal passes latest draft via noteOverride synchronously on click (no blur needed)
  let parentNote = '';
  let savedPayloads = [];
  let resetKey = 'stock:600001:1';
  const journalHarness = createHookHarness(() => ReviewJournal({
    title: '填写个股条件复盘',
    note: parentNote,
    resetKey,
    onNote: (val) => { parentNote = val; },
    onSave: async (noteOverride) => {
      // Simulate stale closure: read closed-over value ONLY if noteOverride is absent
      const stale = '';
      savedPayloads.push(typeof noteOverride === 'string' ? noteOverride : stale);
      parentNote = '';
      return true;
    },
    placeholder: '填写笔记'
  }));
  journalHarness.render();
  const textarea = find(journalHarness.tree, n => n.type === 'textarea');
  textarea.props.onChange({ target: { value: '不失焦直接点击保存的复盘结论' } });
  journalHarness.render();
  const saveBtn = find(journalHarness.tree, n => n.type === 'button' && /保存本次复盘/.test(text(n)));
  // Click Save directly WITHOUT calling textarea.props.onBlur()!
  saveBtn.props.onClick();
  await journalHarness.flush();
  assert.deepEqual(savedPayloads, ['不失焦直接点击保存的复盘结论'], 'onSave must receive latest draft immediately without blur');
  assert.equal(find(journalHarness.tree, n => n.type === 'textarea').props.value, '', 'draft clears after successful save');

  // Part 2: dirty draft is discarded and synced to incoming note when switching target (resetKey changes)
  find(journalHarness.tree, n => n.type === 'textarea').props.onChange({ target: { value: '未提交的旧标的草稿' } });
  journalHarness.render();
  assert.equal(find(journalHarness.tree, n => n.type === 'textarea').props.value, '未提交的旧标的草稿');
  parentNote = '新标的存档备注';
  resetKey = 'archive:stock-600002';
  journalHarness.render();
  journalHarness.render();
  assert.equal(find(journalHarness.tree, n => n.type === 'textarea').props.value, '新标的存档备注', 'target switch must reset dirtyRef and sync draft to new note prop');
  journalHarness.dispose();

  // Part 3: Full ProfessionalReview saveMarketReview persists noteOverride even when marketNote state is still empty
  const prevWindow = global.window;
  const prevDocument = global.document;
  const map = new Map();
  const marketSnapshot = {
    ...require('../electron/review-service.cjs').buildProfessionalReviewSnapshot({ generatedAt: '2026-10-01T08:00:00Z' }),
    dataNature: 'market'
  };
  global.window = {
    location: { protocol: 'file:' },
    localStorage: {
      getItem: k => map.get(k) ?? null,
      setItem: (k, v) => { map.set(k, String(v)); },
      removeItem: k => { map.delete(k); }
    },
    stockApi: {
      getProfessionalReview: async () => marketSnapshot,
      analyze: async () => ({ ...stockFixture(), actualProvider: 'eastmoney' }),
      kvGet: async () => null,
      kvSet: async () => true
    },
    addEventListener() {},
    removeEventListener() {},
    setTimeout: () => 1,
    clearTimeout() {}
  };
  global.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  resetSafeStorageCache();
  const reviewHarness = createHookHarness(ProfessionalReview, { props: {} });
  try {
    reviewHarness.render();
    await reviewHarness.flush();
    const marketEl = find(reviewHarness.tree, n => typeof n.type === 'function' && n.type.name === 'MarketReview');
    // Call onNote & onSave(noteOverride) in the same turn (simulating immediate click without re-render)
    marketEl.props.onNote('当日主线放量分歧转一致');
    const ok = await marketEl.props.onSave('当日主线放量分歧转一致');
    assert.equal(ok, true);
    const archived = JSON.parse(map.get(REVIEW_ARCHIVE_KEY));
    assert.equal(archived.length, 1);
    assert.equal(archived[0].note, '当日主线放量分歧转一致', 'archived market review must preserve exact noteOverride');

    // Also verify saveStockReview preserves noteOverride in the same turn without blur
    await marketEl.props.onOpenStock({ code: '600001', name: '合成测试证券', secid: '1.600001' });
    await reviewHarness.flush();
    const stockEl = find(reviewHarness.tree, n => typeof n.type === 'function' && n.type.name === 'StockReview');
    stockEl.props.onNote('个股回踩五日线缩量承接');
    const stockOk = await stockEl.props.onSave('个股回踩五日线缩量承接');
    assert.equal(stockOk, true);
    const archivedAfterStock = JSON.parse(map.get(REVIEW_ARCHIVE_KEY));
    assert.equal(archivedAfterStock.length, 2);
    assert.equal(archivedAfterStock[0].type, 'stock');
    assert.equal(archivedAfterStock[0].note, '个股回踩五日线缩量承接', 'archived stock review must preserve exact noteOverride');
  } finally {
    reviewHarness.dispose();
    resetSafeStorageCache();
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document; else global.document = prevDocument;
  }
});


test('H5: ProfessionalReview delegates monitor save to onSaveMonitor when provided and dispatches same-window event on fallback', async () => {
  const { createHookHarness } = require('../qa/research-hook-harness.cjs');
  const { resetSafeStorageCache } = require('./safeStorage.ts');
  const { STOCK_MONITOR_STORAGE_KEY, STOCK_MONITORS_UPDATED_EVENT } = require('./useStockMonitors.ts');
  const find = (node, pred) => {
    if (!node || typeof node !== 'object') return null;
    if (pred(node)) return node;
    const children = Array.isArray(node.props?.children) ? node.props.children : [node.props?.children];
    for (const child of children) {
      if (Array.isArray(child)) {
        for (const item of child) { const hit = find(item, pred); if (hit) return hit; }
      } else {
        const hit = find(child, pred); if (hit) return hit;
      }
    }
    return null;
  };
  const text = (node) => {
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (!node || typeof node !== 'object') return '';
    const children = Array.isArray(node.props?.children) ? node.props.children : [node.props?.children];
    return children.map(c => Array.isArray(c) ? c.map(text).join('') : text(c)).join('');
  };

  const prevWindow = global.window;
  const prevDocument = global.document;
  const map = new Map();
  const dispatched = [];
  const marketSnapshot = {
    ...require('../electron/review-service.cjs').buildProfessionalReviewSnapshot({ generatedAt: '2026-10-01T08:00:00Z' }),
    dataNature: 'market'
  };
  const validConfig = {
    enabled: true,
    mode: 'all',
    cooldownMinutes: 5,
    conditions: [{ id: 'rule-1', field: 'latest', operator: 'gte', value: 15.5 }]
  };

  global.window = {
    location: { protocol: 'file:' },
    localStorage: {
      getItem: k => map.get(k) ?? null,
      setItem: (k, v) => { map.set(k, String(v)); },
      removeItem: k => { map.delete(k); }
    },
    stockApi: {
      getProfessionalReview: async () => marketSnapshot,
      analyze: async () => ({ ...stockFixture(), actualProvider: 'eastmoney' }),
      kvGet: async () => null,
      kvSet: async () => true
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: (event) => { dispatched.push(event.type); return true; },
    setTimeout: () => 1,
    clearTimeout() {}
  };
  global.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  resetSafeStorageCache();

  // Case 1: onSaveMonitor prop provided -> delegates to onSaveMonitor instead of localStorage fallback
  const savedViaProp = [];
  const harness1 = createHookHarness(ProfessionalReview, {
    props: {
      onSaveMonitor: async (config, security) => {
        savedViaProp.push({ config, security });
        return true;
      }
    }
  });
  try {
    harness1.render();
    await harness1.flush();
    const marketEl = find(harness1.tree, n => typeof n.type === 'function' && n.type.name === 'MarketReview');
    await marketEl.props.onOpenStock({ code: '600001', name: '合成测试证券', secid: '1.600001' });
    await harness1.flush();
    const stockEl = find(harness1.tree, n => typeof n.type === 'function' && n.type.name === 'StockReview');
    const stockHarness = createHookHarness(stockEl.type, { props: stockEl.props });
    try {
      stockHarness.render();
      const openBtn = find(stockHarness.tree, n => n.type === 'button' && /自定义盯盘/.test(text(n)));
      assert.ok(openBtn, 'custom monitor toggle button must exist');
      openBtn.props.onClick();
      stockHarness.render();
      const editor = find(stockHarness.tree, n => typeof n.type === 'function' && n.type.name === 'StockMonitorEditor');
      assert.ok(editor, 'StockMonitorEditor should open');
      const ok = await editor.props.onSave(validConfig);
      assert.equal(ok, true);
      assert.equal(savedViaProp.length, 1);
      assert.equal(savedViaProp[0].security.code, '600001');
      assert.equal(savedViaProp[0].config.conditions[0].value, 15.5);
      assert.equal(map.has(STOCK_MONITOR_STORAGE_KEY), false, 'delegated save should not write fallback storage directly');
    } finally {
      stockHarness.dispose();
    }
  } finally {
    harness1.dispose();
  }

  // Case 2: onSaveMonitor omitted -> writes STOCK_MONITOR_STORAGE_KEY and dispatches STOCK_MONITORS_UPDATED_EVENT
  const harness2 = createHookHarness(ProfessionalReview, { props: {} });
  try {
    harness2.render();
    await harness2.flush();
    const marketEl = find(harness2.tree, n => typeof n.type === 'function' && n.type.name === 'MarketReview');
    await marketEl.props.onOpenStock({ code: '600001', name: '合成测试证券', secid: '1.600001' });
    await harness2.flush();
    const stockEl = find(harness2.tree, n => typeof n.type === 'function' && n.type.name === 'StockReview');
    const stockHarness = createHookHarness(stockEl.type, { props: stockEl.props });
    try {
      stockHarness.render();
      const openBtn = find(stockHarness.tree, n => n.type === 'button' && /自定义盯盘/.test(text(n)));
      openBtn.props.onClick();
      stockHarness.render();
      const editor = find(stockHarness.tree, n => typeof n.type === 'function' && n.type.name === 'StockMonitorEditor');
      const ok = await editor.props.onSave(validConfig);
      assert.equal(ok, true);
      const persisted = JSON.parse(map.get(STOCK_MONITOR_STORAGE_KEY));
      assert.equal(persisted.configs['600001']?.enabled, true);
      assert.ok(dispatched.includes(STOCK_MONITORS_UPDATED_EVENT), 'fallback save must dispatch same-window custom event');
    } finally {
      stockHarness.dispose();
    }
  } finally {
    harness2.dispose();
    resetSafeStorageCache();
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document; else global.document = prevDocument;
  }
});

test('saveMarketReview persists full aiReview and openArchiveRecord restores both aiReview and legacy record.ai', async () => {
  const { createHookHarness, find } = require('../qa/research-hook-harness.cjs');
  const { resetSafeStorageCache } = require('./safeStorage.ts');
  const prevWindow = global.window;
  const prevDocument = global.document;
  const ARCHIVE_KEY = 'a-stock-radar-professional-review-v1';
  const map = new Map();
  const marketSnap = require('../electron/review-service.cjs').buildProfessionalReviewSnapshot({ generatedAt: '2026-10-01T08:00:00Z' });
  const liveAiReview = {
    asOfDate: marketSnap.date,
    headline: '机构级AI盘后复盘定性',
    confidence: '高',
    softwareRegime: marketSnap.regime.name,
    cycle: { phase: '主升发酵', reason: '连板梯队完整' },
    market: '市场赚钱效应回暖',
    mainlines: [{ name: 'AI算力', comment: '核心容量票领涨', stage: '主升' }],
    ladder: '最高5连板',
    indices: '创业板领涨',
    nextDay: { posture: '围绕主线低吸', focus: ['AI算力'], avoid: ['高位退潮股'] },
    risks: ['量能不济风险'],
    deepReport: '### 深度复盘\n主线清晰。',
    steps: [{ thought: '先看涨停池', calls: [{ name: 'limit_up_pool', summary: '65家涨停', ok: true }] }],
    model: 'deepseek-chat',
    generatedAt: '2026-10-01T08:05:00Z',
    cached: true
  };
  global.window = {
    localStorage: {
      getItem: k => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => { map.set(k, String(v)); },
      removeItem: k => { map.delete(k); }
    },
    stockApi: {
      getProfessionalReview: async () => marketSnap,
      kvGet: async () => null,
      kvSet: async () => true,
      ai: {
        status: async () => ({ configured: true }),
        cachedMarketReview: async () => ({ previousDate: '', review: liveAiReview, lookback: null }),
        marketReview: async () => liveAiReview,
        lookback: async () => null
      }
    },
    addEventListener() {},
    removeEventListener() {},
    setTimeout: () => 1,
    clearTimeout() {}
  };
  global.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  resetSafeStorageCache();
  const harness = createHookHarness(ProfessionalReview, { props: {} });
  try {
    harness.render();
    await harness.flush();
    const aiPanelEl = find(harness.tree, n => typeof n.type === 'function' && n.type.name === 'AiMarketReviewPanel');
    assert.ok(aiPanelEl, 'AiMarketReviewPanel should render');
    aiPanelEl.props.onReview(liveAiReview);
    harness.render();
    const refreshedMarketEl = find(harness.tree, n => typeof n.type === 'function' && n.type.name === 'MarketReview');
    const savedOk = await refreshedMarketEl.props.onSave('今日归档备注');
    assert.equal(savedOk, true);
    const stored = JSON.parse(map.get(ARCHIVE_KEY));
    assert.equal(stored.length, 1);
    assert.equal(stored[0].aiReview.headline, '机构级AI盘后复盘定性');
    assert.equal(stored[0].aiReview.deepReport, '### 深度复盘\n主线清晰。');
    assert.equal(stored[0].aiReview.steps, undefined, 'transient steps should be stripped from archived aiReview');

    // Opening the saved archive restores archivedAiReview on AiMarketReviewPanel
    const archiveTabBtn = find(harness.tree, n => n.type === 'button' && Array.isArray(n.props.children) && n.props.children.some(c => String(c).includes('复盘档案')));
    archiveTabBtn.props.onClick();
    harness.render();
    const archiveEl = find(harness.tree, n => typeof n.type === 'function' && n.type.name === 'ArchiveView');
    archiveEl.props.onOpen(stored[0]);
    harness.render();
    const archivedAiPanel = find(harness.tree, n => typeof n.type === 'function' && n.type.name === 'AiMarketReviewPanel');
    assert.equal(archivedAiPanel.props.readOnly, true);
    assert.equal(archivedAiPanel.props.archivedAiReview?.headline, '机构级AI盘后复盘定性');
    assert.equal(archivedAiPanel.props.archivedAiReview?.deepReport, '### 深度复盘\n主线清晰。');

    // Legacy archive with only record.ai (no record.aiReview) still synthesizes a readable archivedAiReview
    const { aiReview: _omitted, ...legacyRecord } = stored[0];
    archiveEl.props.onOpen(legacyRecord);
    harness.render();
    const legacyAiPanel = find(harness.tree, n => typeof n.type === 'function' && n.type.name === 'AiMarketReviewPanel');
    assert.equal(legacyAiPanel.props.archivedAiReview?.headline, '机构级AI盘后复盘定性');
    assert.deepEqual(legacyAiPanel.props.archivedAiReview?.nextDay.focus, ['AI算力']);
  } finally {
    harness.dispose();
    resetSafeStorageCache();
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document; else global.document = prevDocument;
  }
});
