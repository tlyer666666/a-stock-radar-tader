const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { registerTypeScript } = require('../qa/register-typescript.cjs');
let restore, subject;
before(() => { restore = registerTypeScript(); subject = require('./signalTestRequest.ts'); });
after(() => restore?.());
test('eligibility rejects non A shares, ST, wrong exchange identity and absent selection', () => {
  for (const stock of [null, {code:'510300',name:'ETF',secid:'1.510300',assetType:'etf'}, {code:'600000',name:'ST测试',secid:'1.600000'}, {code:'303001',name:'测试',secid:'0.303001'}, {code:'600000',name:'浦发',secid:'0.600000'}]) {
    assert.deepEqual(subject.eligibleSignalTestStocks([stock]), []);
  }
  assert.deepEqual(subject.eligibleSignalTestStocks([{ code: '302132', name: '测试股票', secid: '0.302132', assetType: 'stock' }]).map(s => s.code), ['302132']);
});
test('search choices deduplicate only complete eligible identities and cap displayed results', () => {
  const s = {code:'600000',name:'浦发银行',secid:'1.600000'};
  assert.deepEqual(subject.eligibleSignalTestStocks([s,s,{...s,secid:'0.600000'}, {code:'920000', name:'万达轴承',secid:'0.920000'}]).map(x => x.code), ['600000','920000']);
});
