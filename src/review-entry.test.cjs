const { test } = require('node:test');

test('old review disposer cannot unmount a newer root',()=>{
const fs=require('fs'),path=require('path'),vm=require('vm'),ts=require('typescript'),assert=require('node:assert/strict');const root=path.resolve(__dirname,'..');const source=fs.readFileSync(root+'/src/review-entry.tsx','utf8'),js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React,esModuleInterop:true}}).outputText;const roots=[],moduleState={exports:{}};const fakeReact={createElement:()=>({}),StrictMode:{}};const sandbox={exports:moduleState.exports,module:moduleState,window:{stockApi:{}},document:{getElementById:()=>null},require:name=>{if(name==='react')return fakeReact;if(name==='react-dom/client')return{createRoot:container=>{const root={container,unmountCalls:0,render(){},unmount(){this.unmountCalls++}};roots.push(root);return root;}};if(name.endsWith('.css'))return{};return{default(){},createPreviewApi:()=>({})};}};vm.runInNewContext(js,sandbox);const disposeA=moduleState.exports.mountProfessionalReview({id:'A'});disposeA();const disposeB=moduleState.exports.mountProfessionalReview({id:'B'});disposeA();assert.equal(roots[1].unmountCalls,0);disposeB();assert.equal(roots[0].unmountCalls,1);assert.equal(roots[1].unmountCalls,1);
});

test('H6: review-entry dynamically loads previewApi and initializes stockApi when allowPreviewRuntime() is true', async () => {
  const fs = require('fs');
  const path = require('path');
  const vm = require('vm');
  const ts = require('typescript');
  const assert = require('node:assert/strict');
  const rootDir = path.resolve(__dirname, '..');
  const source = fs.readFileSync(path.join(rootDir, 'src/review-entry.tsx'), 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true
    }
  }).outputText;

  const rendered = [];
  const initCalls = [];
  const fakePreviewFactory = () => ({ preview: true });
  const moduleState = { exports: {} };
  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    StrictMode: 'StrictMode'
  };
  const ProfessionalReview = function ProfessionalReview() {};
  const AppErrorBoundary = function AppErrorBoundary() {};
  const DataBridgeFailure = function DataBridgeFailure() {};
  const sandboxWindow = { stockApi: undefined };

  const sandbox = {
    exports: moduleState.exports,
    module: moduleState,
    window: sandboxWindow,
    document: { getElementById: () => null },
    Promise,
    require: (name) => {
      if (name === 'react') return fakeReact;
      if (name === 'react-dom/client') {
        return {
          createRoot: () => ({
            render(node) { rendered.push(node); },
            unmount() {}
          })
        };
      }
      if (name.endsWith('.css')) return {};
      if (name === './components/AppErrorBoundary') return { __esModule: true, default: AppErrorBoundary };
      if (name === './ProfessionalReview') return { __esModule: true, default: ProfessionalReview };
      if (name === './runtimePreview') return { allowPreviewRuntime: () => true };
      if (name === './previewApi') return { createPreviewApi: fakePreviewFactory };
      if (name === './runtimeBridge') {
        return {
          DataBridgeFailure,
          initializeStockApi: (allowPreview, createPreview) => {
            initCalls.push({ allowPreview, createPreview });
            if (allowPreview && typeof createPreview === 'function') {
              sandboxWindow.stockApi = createPreview();
              return true;
            }
            return false;
          }
        };
      }
      return { default() {}, applySavedVisualPreferences() {} };
    }
  };

  vm.runInNewContext(js, sandbox);
  const dispose = moduleState.exports.mountProfessionalReview({ id: 'preview-host' });
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(initCalls.length, 1);
  assert.equal(initCalls[0].allowPreview, true);
  assert.equal(initCalls[0].createPreview, fakePreviewFactory);
  assert.deepEqual(sandboxWindow.stockApi, { preview: true });
  assert.equal(rendered.length, 1);
  assert.equal(rendered[0].children[0].type, AppErrorBoundary);
  dispose();
});
