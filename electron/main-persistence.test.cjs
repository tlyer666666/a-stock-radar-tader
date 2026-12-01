"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {createHarness}=require("../qa/main-ipc-test-harness.cjs");
const {loadElectronIpcSources}=require("../qa/ipc-source-loader.cjs");

test('repeated settings and service reads use one in-memory snapshot until a successful save',()=>{
 const observed=[];const h=createHarness({getProfessionalReview:input=>{observed.push(input.settings);return {};}});
 const originalRead=fs.readFileSync;let reads=0;
 try {
  h.invoke('settings:save',{refreshToken:'first',tushareToken:'second'});
  fs.readFileSync=(file,...args)=>{if(String(file)===path.join(h.directory,'settings.json'))reads++;return originalRead(file,...args);};
  for(let i=0;i<5;i++){h.invoke('settings:get');h.invoke('review:get-market');}
  assert.equal(reads,0);assert.equal(observed[0].refreshToken,'first');
  h.invoke('settings:save',{refreshToken:'changed'});
  h.invoke('review:get-market');assert.equal(observed.at(-1).refreshToken,'changed');
 } finally {fs.readFileSync=originalRead;h.cleanup();}
});

for(const resource of ["watchlist","holdings"])test(`malformed ${resource} save must reject without erasing saved rows`,()=>{
  const h=createHarness();try{
    const row={code:"600000",name:"ISOLATED_SYNTHETIC",shares:100,costPrice:10,favorite:true};
    h.invoke(`${resource}:save`,[row]);
    assert.throws(()=>h.invoke(`${resource}:save`,null),error=>error.code==="INVALID_IPC_PAYLOAD");
    assert.equal(h.json(resource).length,1);
  }finally{h.cleanup();}
});

for(const resource of ["watchlist","holdings"])test(`valid JSON with wrong ${resource} shape should recover the valid backup`,()=>{
  const h=createHarness();try{
    const row={code:"600000",name:"ISOLATED_SYNTHETIC",shares:100,costPrice:10,favorite:true};
    h.invoke(`${resource}:save`,[row]);
    fs.writeFileSync(path.join(h.directory,`${resource}.json`),"null");
    const recovered=h.invoke(`${resource}:get`);
    assert.equal(recovered.length,1,"syntax-valid null must not shadow a good list backup");
  }finally{h.cleanup();}
});

test("control: explicit empty list remains a legitimate clear and malformed JSON uses backup",()=>{
  const h=createHarness();try{
    h.invoke("watchlist:save",[{code:"600000",favorite:true}]);
    fs.writeFileSync(path.join(h.directory,"watchlist.json"),"{broken");
    assert.equal(h.invoke("watchlist:get").length,1);
    h.invoke("watchlist:save",[]);assert.equal(h.json("watchlist").length,0);
  }finally{h.cleanup();}
});

test("a committed initial save acknowledges success and records a recoverability warning when backup creation fails",()=>{
  const h=createHarness(),originalCopy=fs.copyFileSync;
  try {
    fs.copyFileSync=()=>{throw Object.assign(Error("isolated backup failure"),{code:"EIO"});};
    const result=h.invoke("watchlist:save",[{code:"600000",favorite:true}]);
    assert.equal(result.length,1);assert.equal(h.json("watchlist").length,1);
    assert.equal(h.logs.length,1);
    assert.equal(h.logs[0][0],"persistence-backup-degraded");
    assert.equal(h.logs[0][1].code,"EIO");assert.equal(h.logs[0][2],"watchlist");
  } finally {fs.copyFileSync=originalCopy;h.cleanup();}
});

for (const invalid of [null, [], "wrong-shape"]) test(`settings recover last-good when primary is ${JSON.stringify(invalid)}`, () => {
  const h = createHarness();
  try {
    h.invoke("settings:save", { quoteRefreshSeconds: 17, theme: "dark" });
    h.invoke("settings:save", { quoteRefreshSeconds: 17, theme: "dark" });
    fs.writeFileSync(path.join(h.directory, "settings.json"), JSON.stringify(invalid));
    const saved = h.invoke("settings:get");
    assert.equal(saved.quoteRefreshSeconds, 17);
    assert.equal(saved.theme, "dark");
    h.invoke("settings:save", { alertScore: 80 });
    assert.equal(h.json("settings").quoteRefreshSeconds, 17);
    assert.equal(h.json("settings.last-good").theme, "dark");
  } finally { h.cleanup(); }
});

test("secret changes have one primary commit and both recovery copies contain the new state", () => {
  const h = createHarness(), originalRename = fs.renameSync;
  let commits = 0;
  try {
    h.invoke("settings:save", { refreshToken: "SYNTHETIC_OLD", theme: "dark" });
    fs.renameSync = (from, to) => {
      if (to === path.join(h.directory, "settings.json")) {
        commits++;
        if (commits > 1) throw Object.assign(Error("unexpected second commit"), { code: "EIO" });
      }
      return originalRename(from, to);
    };
    const result = h.invoke("settings:save", { refreshToken: "", quoteRefreshSeconds: 17 });
    assert.equal(result.refreshToken, "");
    assert.equal(commits, 1);
    assert.equal(h.json("settings").refreshToken, "");
    assert.deepEqual(h.json("settings.last-good"), h.json("settings"));
  } finally { fs.renameSync = originalRename; h.cleanup(); }
});

test("a failed sensitive backup preparation rejects before committing primary settings", () => {
  const h = createHarness(), originalCopy = fs.copyFileSync;
  try {
    h.invoke("settings:save", { refreshToken: "SYNTHETIC_OLD", quoteRefreshSeconds: 17 });
    const before = h.json("settings"), backup = h.json("settings.last-good");
    fs.copyFileSync = () => { throw Object.assign(Error("isolated backup prepare failure"), { code: "EIO" }); };
    assert.throws(() => h.invoke("settings:save", { refreshToken: "", quoteRefreshSeconds: 6 }), { code: "EIO" });
    assert.deepEqual(h.json("settings"), before);
    assert.deepEqual(h.json("settings.last-good"), backup);
    assert.equal(fs.readdirSync(h.directory).some(name => name.endsWith(".tmp")), false);
  } finally { fs.copyFileSync = originalCopy; h.cleanup(); }
});

for (const corruptPrimary of [false, true]) test(`sensitive primary rename failure restores the previous backup with corruptPrimary=${corruptPrimary}`, () => {
  const h = createHarness(), originalRename = fs.renameSync;
  try {
    h.invoke("settings:save", { refreshToken: "SYNTHETIC_OLD", quoteRefreshSeconds: 17 });
    if (corruptPrimary) fs.writeFileSync(path.join(h.directory, "settings.json"), "null");
    const before = h.json("settings"), backup = h.json("settings.last-good");
    fs.renameSync = (from, to) => {
      if (to === path.join(h.directory, "settings.json")) throw Object.assign(Error("isolated primary commit failure"), { code: "EIO" });
      return originalRename(from, to);
    };
    assert.throws(() => h.invoke("settings:save", { refreshToken: "", quoteRefreshSeconds: 6 }), { code: "EIO" });
    assert.deepEqual(h.json("settings"), before);
    assert.deepEqual(h.json("settings.last-good"), backup);
    assert.equal(h.invoke("settings:get").quoteRefreshSeconds, 17);
    assert.equal(fs.readdirSync(h.directory).some(name => name.endsWith(".tmp")), false);
  } finally { fs.renameSync = originalRename; h.cleanup(); }
});

test("a second filesystem failure during backup rollback retains the old recovery file and reports degradation", () => {
  const h = createHarness(), originalRename = fs.renameSync;
  try {
    h.invoke("settings:save", { refreshToken: "SYNTHETIC_OLD", quoteRefreshSeconds: 17 });
    const previousBackup = h.json("settings.last-good");
    fs.renameSync = (from, to) => {
      if (to === path.join(h.directory, "settings.json") || from.endsWith(".rollback.tmp")) throw Object.assign(Error("isolated commit and rollback failure"), { code: "EIO" });
      return originalRename(from, to);
    };
    assert.throws(() => h.invoke("settings:save", { refreshToken: "", quoteRefreshSeconds: 6 }), { code: "EIO" });
    assert.equal(h.json("settings").quoteRefreshSeconds, 17);
    const recoverable = fs.readdirSync(h.directory).filter(name => name.endsWith(".rollback.tmp"));
    assert.equal(recoverable.length, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(h.directory, recoverable[0]), "utf8")), previousBackup);
    assert.equal(h.logs.at(-1)[0], "persistence-backup-degraded");
  } finally { fs.renameSync = originalRename; h.cleanup(); }
});

test("sensitive backup promotion failure leaves both committed copies untouched", () => {
  const h = createHarness(), originalRename = fs.renameSync;
  try {
    h.invoke("settings:save", { refreshToken: "SYNTHETIC_OLD", quoteRefreshSeconds: 17 });
    const before = h.json("settings"), backup = h.json("settings.last-good");
    fs.renameSync = (from, to) => {
      if (to === path.join(h.directory, "settings.last-good.json")) throw Object.assign(Error("isolated backup promotion failure"), { code: "EIO" });
      return originalRename(from, to);
    };
    assert.throws(() => h.invoke("settings:save", { refreshToken: "" }), { code: "EIO" });
    assert.deepEqual(h.json("settings"), before);
    assert.deepEqual(h.json("settings.last-good"), backup);
    assert.equal(fs.readdirSync(h.directory).some(name => name.endsWith(".tmp")), false);
  } finally { fs.renameSync = originalRename; h.cleanup(); }
});

test("failed initial sensitive primary commit removes the uncommitted backup", () => {
  const h = createHarness(), originalRename = fs.renameSync;
  try {
    fs.renameSync = (from, to) => {
      if (to === path.join(h.directory, "settings.json")) throw Object.assign(Error("isolated initial commit failure"), { code: "EIO" });
      return originalRename(from, to);
    };
    assert.throws(() => h.invoke("settings:save", { refreshToken: "SYNTHETIC_NEW" }), { code: "EIO" });
    assert.deepEqual(fs.readdirSync(h.directory), []);
  } finally { fs.renameSync = originalRename; h.cleanup(); }
});

for(const kind of ['watchlist','holdings'])test('R3 all-invalid '+kind+' primary must not hide a valid backup',()=>{const h=createHarness();try{const good={code:'600001',name:'synthetic-backup',shares:100,costPrice:10};const primary='[null,{"code":"bad","shares":0}]',backup=JSON.stringify([good]);fs.writeFileSync(path.join(h.directory,kind+'.json'),primary);fs.writeFileSync(path.join(h.directory,kind+'.last-good.json'),backup);const rows=JSON.parse(JSON.stringify(h.invoke(kind+':get')));console.log('R3 INVALID PRIMARY',JSON.stringify({kind,rows,backupCode:good.code}));assert.equal(fs.readFileSync(path.join(h.directory,kind+'.json'),'utf8'),primary);assert.equal(fs.readFileSync(path.join(h.directory,kind+'.last-good.json'),'utf8'),backup);assert.deepEqual(rows.map(x=>x.code),['600001']);}finally{h.cleanup();}});
for(const kind of ['watchlist','holdings'])test('control mixed and intentionally empty '+kind+' primary retain authority',()=>{const h=createHarness();try{const good={code:'600003',name:'synthetic-primary',shares:100,costPrice:10},backup=[{...good,code:'600004'}];fs.writeFileSync(path.join(h.directory,kind+'.last-good.json'),JSON.stringify(backup));for(const [value,expected] of [[[null,good],['600003']],[[],[]]]){fs.writeFileSync(path.join(h.directory,kind+'.json'),JSON.stringify(value));assert.deepEqual(Array.from(h.invoke(kind+':get'),x=>x.code),expected);}}finally{h.cleanup();}});
for(const kind of ['watchlist','holdings'])test('R3 successful '+kind+' save must not rotate wholly corrupt primary over last-good',()=>{const h=createHarness();try{const good={code:'600005',name:'synthetic-backup',shares:100,costPrice:10},backup=JSON.stringify([good]);fs.writeFileSync(path.join(h.directory,kind+'.json'),'[null]');fs.writeFileSync(path.join(h.directory,kind+'.last-good.json'),backup);h.invoke(kind+':save',[{...good,code:'600006'}]);const retained=JSON.parse(fs.readFileSync(path.join(h.directory,kind+'.last-good.json'),'utf8'));console.log('R3 BACKUP ROTATION',JSON.stringify({kind,retained}));assert.deepEqual(retained,[good]);}finally{h.cleanup();}});

test("application startup cannot read or write bundled Fuyao credentials", () => {
  const source = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");
  assert.doesNotMatch(source, /fuyao-seed|applyFuyaoSeed/);
  // 1.6.49：只有本机还留着钥匙串密文需要迁回时才不启用模拟钥匙串。
  assert.match(source, /if \(process\.platform === "darwin" && !keychainMigrationPending\) app\.commandLine\?\.appendSwitch\?\.\("use-mock-keychain"\);/);
});

test("explicit Fuyao secret edits persist to both controlled settings files", () => {
  const h = createHarness();
  try {
    h.invoke("settings:save", {fuyaoApiKey:"SYNTHETIC_MANUAL_KEY"});
    const primary = h.json("settings");
    assert.match(primary.fuyaoApiKey, /^safe:/);
    assert.equal(h.json("settings.last-good").fuyaoApiKey, primary.fuyaoApiKey);
    h.invoke("settings:save", {fuyaoApiKey:""});
    assert.equal(h.json("settings").fuyaoApiKey, "");
    assert.equal(h.json("settings.last-good").fuyaoApiKey, "");
  } finally { h.cleanup(); }
});

test("a temporarily locked keychain preserves old files, and ordinary saves cannot copy legacy plaintext into the backup", () => {
  const h = createHarness({ secureStoreAvailable: false });
  try {
    const old = JSON.stringify({refreshToken:"plain:SYNTHETIC_ONLY",theme:"dark"});
    fs.writeFileSync(path.join(h.directory,"settings.json"),old);
    assert.match(h.invoke("settings:get").refreshToken, /^•+$/);
    assert.throws(() => h.invoke("settings:save", {theme:"light"}), {code:"SAFE_STORAGE_UNAVAILABLE"});
    assert.equal(fs.readFileSync(path.join(h.directory,"settings.json"),"utf8"),old);
    assert.equal(fs.existsSync(path.join(h.directory,"settings.last-good.json")),false);
    h.invoke("settings:save",{refreshToken:""});
    assert.equal(h.json("settings").refreshToken,"");
    assert.equal(h.json("settings.last-good").refreshToken,"");
  } finally { h.cleanup(); }
});

test("main process migrates system ciphertext on all platforms, syncs stock-agent backups, restores windows on notification click, invalidates settings cache on backup restore, and redacts noteWatcher errors", () => {
  const { combinedSource: source } = loadElectronIpcSources();
  const pendingBlock = source.match(/const keychainMigrationPending = \(\(\) => \{([\s\S]*?)\}\)\(\);/);
  assert.ok(pendingBlock);
  assert.doesNotMatch(pendingBlock[1], /process\.platform\s*!==\s*["']darwin["']/);
  assert.match(source, /writeJson\("stock-agent",\s*value,\s*isAgentStore,\s*true\)/);
  assert.match(source, /readJson\("stock-agent",\s*null,\s*isAgentStore\)/);
  assert.match(source, /writeJsonHot\("ai-selection",\s*value,\s*isAiStore\)/);
  assert.match(source, /readJsonHot\("ai-selection"/);
  assert.match(source, /notification\.on\("click",\s*\(\)\s*=>\s*showOrCreateMainWindow\(\)\)/);
  assert.match(
    source,
    /handleTrustedIpc\("backup:restore",[\s\S]*?loadStoredSettings\.cached\s*=\s*undefined;[\s\S]*?settingsForService\.cached\s*=\s*undefined;/
  );
  assert.match(
    source,
    /handleTrustedIpc\("notes:watch-sync",[\s\S]*?redactRuntimeText\(result\.error\)/
  );
});

test("stock-agent deletion with synchronized backup prevents deleted conversations from resurrecting on primary corruption", () => {
  const os = require("node:os");
  const { writeJsonAtomic, readJsonWithBackup } = require("./persistence.cjs");
  const { isAgentStore } = require("./stock-agent.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "astock-agent-sync-"));
  try {
    const primary = path.join(dir, "stock-agent.json");
    const backup = path.join(dir, "stock-agent.last-good.json");
    writeJsonAtomic(primary, backup, { version: 1, conversations: [{ id: "c1", messages: [] }] }, isAgentStore, undefined, { synchronizeBackup: true });
    writeJsonAtomic(primary, backup, { version: 1, conversations: [] }, isAgentStore, undefined, { synchronizeBackup: true });
    fs.writeFileSync(primary, "{broken");
    const loaded = readJsonWithBackup(primary, backup, null, isAgentStore);
    assert.equal(loaded.recovered, true);
    assert.deepEqual(loaded.value.conversations, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test("pending restart after backup restore rejects late writes from the old app state", () => {
  const h = createHarness({ restoredProfilePendingRestart: true });
  try {
    fs.writeFileSync(path.join(h.directory, "watchlist.json"), JSON.stringify([{ code: "600000", favorite: true }]));
    assert.throws(() => h.invoke("watchlist:save", []), { code: "BACKUP_RESTARTING" });
    assert.equal(h.json("watchlist")[0].code, "600000");
  } finally { h.cleanup(); }
});

test("saving more than 80 distinct holdings throws explicitly instead of silently dropping positions", () => {
  const h = createHarness();
  try {
    const eighty = Array.from({ length: 80 }, (_, idx) => ({ code: String(600000 + idx), name: `样本${idx}`, shares: 100, costPrice: 10 }));
    assert.equal(h.invoke("holdings:save", eighty).length, 80);
    const eightyOne = [...eighty, { code: "600080", name: "第81只", shares: 100, costPrice: 10 }];
    assert.throws(() => h.invoke("holdings:save", eightyOne), { code: "HOLDINGS_LIMIT_EXCEEDED" });
    assert.equal(h.json("holdings").length, 80);
  } finally { h.cleanup(); }
});

test("main.cjs cleanupStorageCache uses removedOrphans and master password handlers invalidate caches and wire isLocked", () => {
  const mainSource = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");
  assert.doesNotMatch(mainSource, /removedStale/);
  assert.match(mainSource, /removedOrphans\s*\?\?\s*0/);
  assert.match(mainSource, /removedTmp\s*\?\?\s*0/);
  assert.match(mainSource, /createAiProfileStore\(\{[\s\S]*?isLocked:\s*\(\)\s*=>\s*secretStorage\(\)\.isLocked\(\)/);
  assert.match(mainSource, /isSecretLocked:\s*\(\)\s*=>\s*secretStorage\(\)\.isLocked\(\)/);
  assert.match(mainSource, /setMasterPassword:\s*async\s+input\s*=>[\s\S]*?loadStoredSettings\.cached\s*=\s*undefined;[\s\S]*?settingsForService\.cached\s*=\s*undefined;/);
  assert.match(mainSource, /clearMasterPassword:\s*async\s+input\s*=>[\s\S]*?loadStoredSettings\.cached\s*=\s*undefined;[\s\S]*?settingsForService\.cached\s*=\s*undefined;/);
  assert.match(mainSource, /unlockMasterPassword:\s*async\s+input\s*=>[\s\S]*?resetMarketSourceHealth\(\)[\s\S]*?resetNewsCache\(\)[\s\S]*?resetProfessionalReviewCache\(\)/);
});

test("storage:kv-set is a no-op during post-restore restart window and settings:save strips unknown keys", () => {
  const { registerWorkspaceIpc } = require("./ipc/workspace.ipc.cjs");
  const handlers = new Map();
  let kvSetCalls = 0;
  registerWorkspaceIpc({
    handleTrustedIpc: (channel, handler) => handlers.set(channel, handler),
    app: { getVersion: () => "1.0.0" },
    createBackupService: () => ({}),
    powerMonitor: { on: () => {} },
    intervalReminders: { tick: () => {} },
    getRestoredProfilePendingRestart: () => true,
    kvSet: () => { kvSetCalls += 1; return true; }
  });
  assert.equal(handlers.get("storage:kv-set")({}, { key: "a-stock-radar:k", value: "v" }), false);
  assert.equal(kvSetCalls, 0);

  const h = createHarness();
  try {
    h.invoke("settings:save", { theme: "dark", unknownExtraField: "should-not-persist" });
    const saved = h.json("settings");
    assert.equal(saved.theme, "dark");
    assert.equal(Object.hasOwn(saved, "unknownExtraField"), false);
  } finally { h.cleanup(); }
});

test("main.cjs closes SQLite strictly after finishShutdown drains pending writes and defensively on will-quit, saves bounds on every close, scopes reviewSkills per run, and hardens debugLog", () => {
  const mainSource = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");
  const beforeQuitBlock = mainSource.match(/app\.on\("before-quit",\s*\(event\)\s*=>\s*\{([\s\S]*?)\n\}\);/);
  assert.ok(beforeQuitBlock);
  assert.equal(beforeQuitBlock[1].includes("localKvStoreInstance?.close?.()"), false, "M8: before-quit must not close SQLite prematurely before finishShutdown drains pending operations");
  assert.match(beforeQuitBlock[1], /finishShutdown\(event\)\)\.catch\(/);

  const cleanupBlock = mainSource.match(/const finishShutdown = createShutdownGate\(\{([\s\S]*?)\n\}\);/);
  assert.ok(cleanupBlock);
  const flushIdx = cleanupBlock[1].indexOf("await flushHotWrites()");
  const closeIdx = cleanupBlock[1].indexOf("localKvStoreInstance?.close?.()");
  assert.ok(flushIdx > 0 && closeIdx > flushIdx, "M8: SQLite must close inside finishShutdown strictly after flushHotWrites()");

  const willQuitBlock = mainSource.match(/app\.on\("will-quit",\s*\(\)\s*=>\s*\{([\s\S]*?)\n\}\);/);
  assert.ok(willQuitBlock && willQuitBlock[1].includes("localKvStoreInstance?.close?.()"));

  assert.match(mainSource, /createdWindow\.on\?\.\("close",\s*\(\)\s*=>\s*\{[\s\S]*?saveMainBounds\(\);/);
  assert.match(mainSource, /renameWithRetrySync\(tmpBoundsFile,\s*boundsFile\)/);
  assert.doesNotMatch(mainSource, /let reviewSkillsInstance;/);
  assert.match(mainSource, /const reviewSkillsByLifecycle = new WeakMap\(\);/);
  assert.match(mainSource, /reviewSkill:\s*\(skill,\s*args,\s*lifecycle\)\s*=>\s*reviewSkillsFor\(lifecycle\)\.runSkill\(skill,\s*args,\s*\{\s*signal:\s*lifecycle\?\.signal\s*\}\)/);
  assert.match(mainSource, /marketNews:\s*lifecycle\s*=>\s*getNewsFeed\(\{\s*scope:\s*"all",\s*limit:\s*80\s*\},\s*settingsForService\(\),\s*\{\s*signal:\s*lifecycle\?\.signal\s*\}\)/);
  assert.match(mainSource, /kvSet:\s*\(key,\s*value\)\s*=>\s*\{\s*if\s*\(restoredProfilePendingRestart\s*\|\|\s*isQuitting\s*\|\|\s*restoreCommitting\)\s*return false;/);
  assert.match(mainSource, /function debugLog\(message\)[\s\S]*?app\.getPath\("userData"\)[\s\S]*?lstatSync\(logPath\)[\s\S]*?DEBUG_LOG_MAX_BYTES[\s\S]*?0o600/);
});

test("M-5: settings:save rejects changing aiBaseUrl to a different origin without a new aiApiKey", () => {
  const h = createHarness();
  try {
    h.invoke("settings:save", { aiBaseUrl: "https://api.deepseek.com/v1", aiApiKey: "sk-deepseek-key" });
    assert.match(h.json("settings").aiApiKey, /^safe:/);

    // Same-origin path change preserves saved key
    h.invoke("settings:save", { aiBaseUrl: "https://api.deepseek.com/v2", aiApiKey: "••••••••••••" });
    assert.equal(h.json("settings").aiBaseUrl, "https://api.deepseek.com/v2");
    assert.match(h.json("settings").aiApiKey, /^safe:/);

    // Different origin without a new key (omitted or masked) must be rejected
    assert.throws(
      () => h.invoke("settings:save", { aiBaseUrl: "https://other-provider.example/v1" }),
      { code: "INVALID_AI_PROFILE" }
    );
    assert.throws(
      () => h.invoke("settings:save", { aiBaseUrl: "https://other-provider.example/v1", aiApiKey: "••••••••••••" }),
      { code: "INVALID_AI_PROFILE" }
    );
    assert.equal(h.json("settings").aiBaseUrl, "https://api.deepseek.com/v2");

    // Different origin WITH a new key succeeds
    h.invoke("settings:save", { aiBaseUrl: "https://other-provider.example/v1", aiApiKey: "sk-other-provider-key" });
    assert.equal(h.json("settings").aiBaseUrl, "https://other-provider.example/v1");
  } finally {
    h.cleanup();
  }
});

test("M-1: backup:prepare-restore sets restoreInProgress synchronously, rejects concurrent prepares, and blocks kv-set during commit", async () => {
  const { registerWorkspaceIpc } = require("./ipc/workspace.ipc.cjs");
  const handlers = new Map();
  let restoreInProgress = false;
  let restoreCommitting = false;
  let restoredPending = false;
  let kvSetCalls = 0;
  let resolvePrepare;
  let resolveApply;
  let writeStoreAllowFlag = null;

  registerWorkspaceIpc({
    handleTrustedIpc: (channel, handler) => handlers.set(channel, handler),
    app: { getVersion: () => "1.0.0", relaunch: () => {}, quit: () => {} },
    fs: { unlinkSync: () => {} },
    dialog: {},
    shell: {},
    powerMonitor: { on: () => {} },
    BrowserWindow: {},
    getMainWindow: () => null,
    trustedMainWebContents: () => fakeSender,
    readJson: () => null,
    writeJson: (_name, _val, _validator, _sync, opts) => { writeStoreAllowFlag = opts?.allowDuringRestoreCommit === true; },
    jsonPath: n => n,
    backupJsonPath: n => n,
    isSettingsRecord: () => true,
    usableWatchlist: () => true,
    usableHoldings: () => true,
    isCustomStrategyStore: () => true,
    isAiProfileStore: () => true,
    isAiFrameworkState: () => true,
    isAiCustomList: () => true,
    isAiStore: () => true,
    isAgentStore: () => true,
    createBackupService: ({ writeStore }) => ({
      status: () => ({}),
      suggestions: () => [],
      prepareRestore: () => new Promise((resolve, reject) => { resolvePrepare = { resolve, reject }; }),
      applyRestore: async () => {
        writeStore("settings", {});
        await new Promise(resolve => { resolveApply = resolve; });
      }
    }),
    readMigratedBackupConfig: () => ({}),
    loadStoredSettings: () => ({}),
    settingsForService: () => ({}),
    intervalReminders: { tick: () => {} },
    getRestoredProfilePendingRestart: () => restoredPending,
    setRestoredProfilePendingRestart: value => { restoredPending = Boolean(value); },
    setRestoreInProgress: value => { restoreInProgress = Boolean(value); },
    setRestoreCommitting: value => { restoreCommitting = Boolean(value); },
    kvSet: () => { kvSetCalls += 1; return true; }
  });

  const fakeSender = { id: 7, session: { flushStorageData: async () => {} } };
  const event = { sender: fakeSender };

  // 1) prepare-restore sets restoreInProgress synchronously BEFORE await and blocks concurrent prepare
  const firstPrepare = handlers.get("backup:prepare-restore")(event, "A股雷达备份-20261112-160509.json", "");
  assert.equal(restoreInProgress, true);
  await assert.rejects(() => handlers.get("backup:prepare-restore")(event, "A股雷达备份-20261112-160509.json", ""), { code: "BACKUP_BUSY" });

  // 2) failed prepare resets restoreInProgress
  resolvePrepare.reject(new Error("bad backup"));
  await assert.rejects(firstPrepare, /bad backup/);
  assert.equal(restoreInProgress, false);

  // 3) successful prepare -> restore blocks storage:kv-set while committing and passes allowDuringRestoreCommit to writeJson
  const secondPrepare = handlers.get("backup:prepare-restore")(event, "A股雷达备份-20261112-160509.json", "");
  resolvePrepare.resolve({ local: {}, stores: {} });
  const { token } = await secondPrepare;
  const commitPromise = handlers.get("backup:restore")(event, token);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(restoreCommitting, true);
  assert.equal(writeStoreAllowFlag, true);
  assert.equal(handlers.get("storage:kv-set")(event, { key: "a-stock-radar:k", value: "v" }), false);
  assert.equal(kvSetCalls, 0);
  resolveApply();
  const commitResult = await commitPromise;
  assert.equal(commitResult.ok, true);
  assert.equal(restoreCommitting, false);
  assert.equal(restoredPending, true);
});

test("C1 & C2: backup:run flushes hot writes before reading, backup:restore flushes and clears hot mirrors after setRestoreCommitting(true) and before applyRestore, and writeJsonHot enforces restoreCommitting", async () => {
  const { registerWorkspaceIpc } = require("./ipc/workspace.ipc.cjs");
  const handlers = new Map();
  const events = [];
  let restoreCommitting = false;
  let restoredPending = false;

  registerWorkspaceIpc({
    handleTrustedIpc: (channel, handler) => handlers.set(channel, handler),
    app: { getVersion: () => "1.0.0", relaunch: () => {}, quit: () => {} },
    fs: { unlinkSync: () => {} },
    dialog: {},
    shell: {},
    powerMonitor: { on: () => {} },
    BrowserWindow: {},
    getMainWindow: () => null,
    trustedMainWebContents: () => fakeSender,
    readJson: () => null,
    writeJson: () => {},
    flushHotWrites: async () => { events.push(`flush:committing=${restoreCommitting}`); },
    clearHotMirrors: () => { events.push(`clear:committing=${restoreCommitting}`); },
    jsonPath: n => n,
    backupJsonPath: n => n,
    isSettingsRecord: () => true,
    usableWatchlist: () => true,
    usableHoldings: () => true,
    isCustomStrategyStore: () => true,
    isAiProfileStore: () => true,
    isAiFrameworkState: () => true,
    isAiCustomList: () => true,
    isAiStore: () => true,
    isAgentStore: () => true,
    createBackupService: () => ({
      status: () => ({}),
      suggestions: () => [],
      run: async () => { events.push("backup.run"); return { status: {} }; },
      prepareRestore: async () => ({ local: {}, stores: {} }),
      applyRestore: async () => { events.push(`applyRestore:committing=${restoreCommitting}`); }
    }),
    readMigratedBackupConfig: () => ({}),
    loadStoredSettings: () => ({}),
    settingsForService: () => ({}),
    intervalReminders: { tick: () => {} },
    getRestoredProfilePendingRestart: () => restoredPending,
    setRestoredProfilePendingRestart: value => { restoredPending = Boolean(value); },
    setRestoreInProgress: () => {},
    setRestoreCommitting: value => { restoreCommitting = Boolean(value); events.push(`setRestoreCommitting:${restoreCommitting}`); }
  });

  const fakeSender = { id: 9, session: { flushStorageData: async () => {} } };
  const event = { sender: fakeSender };

  // 1) backup:run must flush hot writes BEFORE backup.run reads disk stores
  await handlers.get("backup:run")(event, {}, { reason: "manual" });
  assert.deepEqual(events, ["flush:committing=false", "backup.run"]);

  // 2) backup:restore must setRestoreCommitting(true), then flushHotWrites, then clearHotMirrors, BEFORE applyRestore
  events.length = 0;
  const { token } = await handlers.get("backup:prepare-restore")(event, "backup.json", "");
  const restoreResult = await handlers.get("backup:restore")(event, token);
  assert.equal(restoreResult.ok, true);
  assert.deepEqual(events, [
    "setRestoreCommitting:true",
    "flush:committing=true",
    "clear:committing=true",
    "applyRestore:committing=true",
    "setRestoreCommitting:false"
  ]);

  // 3) main.cjs writeJsonHot enforces restoreCommitting and restoredProfilePendingRestart, and finishShutdown flushes AFTER service shutdowns
  const mainSource = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");
  const hotFn = mainSource.match(/function writeJsonHot\([\s\S]*?\n\}/);
  assert.ok(hotFn);
  assert.match(hotFn[0], /restoredProfilePendingRestart[\s\S]*?BACKUP_RESTARTING/);
  assert.match(hotFn[0], /restoreCommitting[\s\S]*?BACKUP_BUSY/);
  const cleanupBlock = mainSource.match(/const finishShutdown = createShutdownGate\(\{([\s\S]*?)\n\}\);/);
  assert.ok(cleanupBlock);
  const aiShutIdx = cleanupBlock[1].indexOf("aiServiceInstance?.shutdown()");
  const agentShutIdx = cleanupBlock[1].indexOf("stockAgentInstance?.shutdown()");
  const flushIdx = cleanupBlock[1].indexOf("await flushHotWrites()");
  assert.ok(aiShutIdx > 0 && agentShutIdx > 0 && flushIdx > aiShutIdx && flushIdx > agentShutIdx,
    "finishShutdown must await flushHotWrites() AFTER aiServiceInstance and stockAgentInstance shutdown");

  // 4) Execute actual main.cjs writeJsonHot / readJsonHot / flushHotWrites / clearHotMirrors against a temp dir
  const os = require("node:os");
  const vm = require("node:vm");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "astock-hot-writes-"));
  try {
    const startIdx = mainSource.indexOf("const asyncWriteMirrors = new Map();");
    const endIdx = mainSource.indexOf("\nfunction isSettingsRecord(", startIdx);
    assert.ok(startIdx > 0 && endIdx > startIdx);
    const persistence = require("./persistence.cjs");
    const ctx = {
      Map, Error, Object,
      restoredProfilePendingRestart: false,
      restoreCommitting: false,
      jsonPath: name => path.join(dir, `${name}.json`),
      backupJsonPath: name => path.join(dir, `${name}.last-good.json`),
      readJson: (name, fallback, validator) => persistence.readJsonWithBackup(
        path.join(dir, `${name}.json`), path.join(dir, `${name}.last-good.json`), fallback, validator
      ).value,
      writeJsonAtomicAsync: persistence.writeJsonAtomicAsync,
      flushAsyncWrites: persistence.flushAsyncWrites,
      runtimeErrorLog: () => {}
    };
    vm.runInNewContext(mainSource.slice(startIdx, endIdx), ctx);
    const isAi = v => v && typeof v === "object" && Array.isArray(v.entries);
    ctx.writeJsonHot("ai-selection", { version: 1, entries: [{ key: "k1" }] }, isAi);
    assert.equal(ctx.readJsonHot("ai-selection", null, isAi).entries[0].key, "k1");
    ctx.restoreCommitting = true;
    assert.throws(() => ctx.writeJsonHot("ai-selection", { version: 1, entries: [] }, isAi), { code: "BACKUP_BUSY" });
    ctx.restoreCommitting = false;
    ctx.restoredProfilePendingRestart = true;
    assert.throws(() => ctx.writeJsonHot("ai-selection", { version: 1, entries: [] }, isAi), { code: "BACKUP_RESTARTING" });
    ctx.restoredProfilePendingRestart = false;
    await ctx.flushHotWrites("ai-selection");
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "ai-selection.json"), "utf8")).entries[0].key, "k1");
    // Simulate backup.applyRestore overwriting disk directly, then clearHotMirrors drops stale mirror
    fs.writeFileSync(path.join(dir, "ai-selection.json"), JSON.stringify({ version: 1, entries: [{ key: "restored" }] }));
    ctx.clearHotMirrors();
    assert.equal(ctx.readJsonHot("ai-selection", null, isAi).entries[0].key, "restored");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("H4: writeJsonHot evicts stale asyncWriteMirrors entry on failed write (only if generation matches) and logs persistence-write-failed", async () => {
  const os = require("node:os");
  const vm = require("node:vm");
  const mainSource = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");
  const startIdx = mainSource.indexOf("const asyncWriteMirrors = new Map();");
  const endIdx = mainSource.indexOf("\nfunction isSettingsRecord(", startIdx);
  assert.ok(startIdx > 0 && endIdx > startIdx);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "astock-hot-gen-"));
  try {
    const persistence = require("./persistence.cjs");
    fs.writeFileSync(path.join(dir, "ai-selection.json"), JSON.stringify({ version: 1, entries: [{ key: "on-disk" }] }));
    const logged = [];
    let pendingReject = null;
    let shouldFail = true;
    const ctx = {
      Map, Error, Object,
      restoredProfilePendingRestart: false,
      restoreCommitting: false,
      jsonPath: name => path.join(dir, `${name}.json`),
      backupJsonPath: name => path.join(dir, `${name}.last-good.json`),
      readJson: (name, fallback, validator) => persistence.readJsonWithBackup(
        path.join(dir, `${name}.json`), path.join(dir, `${name}.last-good.json`), fallback, validator
      ).value,
      writeJsonAtomicAsync: () => {
        if (shouldFail) {
          return new Promise((_resolve, reject) => { pendingReject = reject; });
        }
        return Promise.resolve();
      },
      flushAsyncWrites: () => Promise.resolve(),
      runtimeErrorLog: (event, err, name) => logged.push({ event, code: err?.code, name })
    };
    vm.runInNewContext(mainSource.slice(startIdx, endIdx), ctx);
    const isAi = v => v && typeof v === "object" && Array.isArray(v.entries);

    // 1) Failed write with matching generation evicts mirror so readJsonHot falls back to actual disk state
    ctx.writeJsonHot("ai-selection", { version: 1, entries: [{ key: "failed-write" }] }, isAi);
    assert.equal(ctx.readJsonHot("ai-selection", null, isAi).entries[0].key, "failed-write");
    pendingReject(Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ctx.readJsonHot("ai-selection", null, isAi).entries[0].key, "on-disk");
    assert.equal(logged.length, 1);
    assert.equal(logged[0].event, "persistence-write-failed");
    assert.equal(logged[0].name, "ai-selection");

    // 2) Older failed write must NOT evict a newer generation's mirror
    ctx.writeJsonHot("ai-selection", { version: 1, entries: [{ key: "gen2-fail" }] }, isAi);
    const rejectGen2 = pendingReject;
    shouldFail = false;
    ctx.writeJsonHot("ai-selection", { version: 1, entries: [{ key: "gen3-ok" }] }, isAi);
    rejectGen2(Object.assign(new Error("EIO"), { code: "EIO" }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ctx.readJsonHot("ai-selection", null, isAi).entries[0].key, "gen3-ok");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("M7, H10 & M4: workspace.ipc cleans stagedRestore on sender loss, rate-limits diagnostics:report-renderer-error and shell:open-external", async () => {
  const { EventEmitter } = require("node:events");
  const { registerWorkspaceIpc } = require("./ipc/workspace.ipc.cjs");
  const handlers = new Map();
  const logged = [];
  let restoreInProgress = false;
  let openedUrls = [];
  registerWorkspaceIpc({
    handleTrustedIpc: (channel, handler) => handlers.set(channel, handler),
    app: { getVersion: () => "1.0.0" },
    fs: { unlinkSync: () => {} },
    dialog: {},
    shell: { openExternal: async (url) => { openedUrls.push(url); } },
    powerMonitor: { on: () => {} },
    BrowserWindow: {},
    getMainWindow: () => null,
    trustedMainWebContents: () => sender,
    runtimeErrorLog: (event, err, meta) => logged.push({ event, message: err.message, stack: err.stack, meta }),
    redactRuntimeText: require("./security-policy.cjs").redactRuntimeText,
    normalizeExternalHttpsUrl: require("./security-policy.cjs").normalizeExternalHttpsUrl,
    readJson: () => null,
    writeJson: () => {},
    jsonPath: n => n,
    backupJsonPath: n => n,
    isSettingsRecord: () => true,
    usableWatchlist: () => true,
    usableHoldings: () => true,
    isCustomStrategyStore: () => true,
    isAiProfileStore: () => true,
    isAiFrameworkState: () => true,
    isAiCustomList: () => true,
    isAiStore: () => true,
    isAgentStore: () => true,
    createBackupService: () => ({
      status: () => ({}),
      suggestions: () => [],
      prepareRestore: async () => ({ local: {}, stores: {} }),
      applyRestore: async () => {}
    }),
    readMigratedBackupConfig: () => ({}),
    loadStoredSettings: () => ({}),
    settingsForService: () => ({}),
    intervalReminders: { tick: () => {} },
    getRestoredProfilePendingRestart: () => false,
    setRestoredProfilePendingRestart: () => {},
    setRestoreInProgress: value => { restoreInProgress = Boolean(value); },
    setRestoreCommitting: () => {}
  });

  // M7: sender navigation clears stagedRestore and releases restoreInProgress
  const sender = Object.assign(new EventEmitter(), { id: 55, session: { flushStorageData: async () => {} } });
  const { token } = await handlers.get("backup:prepare-restore")({ sender }, "backup.json", "");
  assert.equal(restoreInProgress, true);
  assert.equal(sender.listenerCount("destroyed"), 1);
  sender.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  assert.equal(restoreInProgress, false);
  assert.equal(sender.listenerCount("destroyed"), 0);
  await assert.rejects(() => handlers.get("backup:restore")({ sender }, token), { code: "BACKUP_EXPIRED" });

  // H10: diagnostics:report-renderer-error redacts secrets and rate-limits at 20/min
  const report = handlers.get("diagnostics:report-renderer-error");
  const res1 = report({}, { source: "AppErrorBoundary", message: "failed with token=SECRET123", stack: "at render" });
  assert.equal(res1.ok, true);
  assert.equal(logged.length, 1);
  assert.equal(logged[0].event, "renderer-error");
  assert.equal(logged[0].message.includes("SECRET123"), false);
  for (let i = 0; i < 25; i += 1) {
    const r = report({}, { source: "window.error", message: `err-${i}` });
    assert.equal(r.ok, true);
  }
  assert.equal(logged.length, 20, "rate limit must cap renderer error logs at 20 per minute");

  // M4: shell:open-external rate-limits at 5 per 10s
  const openExt = handlers.get("shell:open-external");
  for (let i = 0; i < 5; i += 1) {
    await openExt({}, `https://example.com/p/${i}`);
  }
  assert.equal(openedUrls.length, 5);
  assert.throws(() => openExt({}, "https://example.com/p/6"), { code: "RATE_LIMITED" });
});

test("H1: defaultSession will-download allows trusted main/review blob exports and prevents other URLs or senders", () => {
  const vm = require("node:vm");
  const mainSource = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");
  const fnMatch = mainSource.match(/function handleDefaultSessionDownload\([\s\S]*?\n\}/);
  assert.ok(fnMatch, "main.cjs must define handleDefaultSessionDownload");
  assert.match(mainSource, /session\?\.defaultSession\?\.on\?\.\("will-download",\s*handleDefaultSessionDownload\)/);
  const thsSource = fs.readFileSync(path.join(__dirname, "ths-web-view.cjs"), "utf8");
  assert.match(thsSource, /will-download[\s\S]*?preventDefault/);

  const mainWebContents = { id: 1 };
  const reviewWebContents = { id: 2 };
  const untrustedWebContents = { id: 3 };
  let activeMain = mainWebContents;
  let activeReview = reviewWebContents;
  const ctx = {
    Boolean, String,
    trustedMainWebContents: () => activeMain,
    reviewWindows: { getWebContents: () => activeReview }
  };
  vm.runInNewContext(fnMatch[0], ctx);

  const check = (url, sender) => {
    let prevented = false;
    ctx.handleDefaultSessionDownload(
      { preventDefault: () => { prevented = true; } },
      url === null ? null : { getURL: () => url },
      sender
    );
    return prevented;
  };

  assert.equal(check("blob:file:///app/1234-export", mainWebContents), false);
  assert.equal(check("blob:http://127.0.0.1:5173/review-csv", reviewWebContents), false);
  assert.equal(check("https://example.com/download.exe", mainWebContents), true);
  assert.equal(check("file:///etc/passwd", mainWebContents), true);
  assert.equal(check("data:text/csv,a,b", mainWebContents), true);
  assert.equal(check("blob:file:///app/untrusted", untrustedWebContents), true);
  assert.equal(check(null, mainWebContents), true);

  activeMain = undefined;
  activeReview = undefined;
  assert.equal(check("blob:file:///app/no-window", undefined), true);
});

test("M4: computeStorageSummary scans asynchronously with bounded depth and storageSummaryGeneration prevents stale cache writes", async () => {
  const os = require("node:os");
  const vm = require("node:vm");
  const mainSource = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");
  const startIdx = mainSource.indexOf("const STORAGE_SCAN_CONCURRENCY =");
  const endIdx = mainSource.indexOf("\nfunction setAppZoomFactor(", startIdx);
  assert.ok(startIdx > 0 && endIdx > startIdx);
  const snippet = mainSource.slice(startIdx, endIdx);
  const computeBlock = snippet.match(/async function computeStorageSummary\([\s\S]*?\n\}/);
  assert.ok(computeBlock);
  assert.doesNotMatch(computeBlock[0], /readdirSync|statSync/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "astock-storage-summary-"));
  try {
    fs.writeFileSync(path.join(dir, "top.json"), "12345"); // 5 bytes
    fs.mkdirSync(path.join(dir, "Local Storage", "leveldb"), { recursive: true });
    fs.writeFileSync(path.join(dir, "Local Storage", "leveldb", "a.ldb"), "1234567890"); // 10 bytes
    fs.mkdirSync(path.join(dir, "Cache", "d1", "d2", "d3", "d4"), { recursive: true });
    fs.writeFileSync(path.join(dir, "Cache", "d1", "d2", "c.bin"), "1234567"); // 7 bytes (depth 1 -> included at maxDepth 3)
    fs.writeFileSync(path.join(dir, "Cache", "d1", "d2", "d3", "d4", "too-deep.bin"), "123456789012345"); // beyond maxDepth 3 -> excluded

    let resolveFirstBarStats;
    let notifyFirstBarStatsEntered;
    const firstBarStatsEntered = new Promise((resolve) => { notifyFirstBarStatsEntered = resolve; });
    let barStatsCall = 0;
    const ctx = {
      fs, path, Set, Promise, Math, Number, String, Date, Error, TypeError, Object,
      app: { getPath: (name) => (name === "userData" ? dir : "") },
      session: {
        defaultSession: {
          clearCache: async () => {
            fs.rmSync(path.join(dir, "Cache", "d1", "d2", "c.bin"), { force: true });
          }
        },
        fromPartition: () => ({ clearCache: async () => {} })
      },
      dailyBarStore: {
        getStorageStatsAsync: async () => {
          barStatsCall += 1;
          if (barStatsCall === 1) {
            notifyFirstBarStatsEntered();
            return new Promise((resolve) => { resolveFirstBarStats = resolve; });
          }
          return { fileCount: 2, totalBytes: 200 };
        }
      },
      createLocalKvStore: () => ({}),
      corruptedOnLoad: new Set(),
      runtimeErrorLog: () => {}
    };
    vm.runInNewContext(snippet, ctx);

    // Start an in-flight computeStorageSummary before cleanup and wait deterministically
    // until it actually enters dailyBarStore.getStorageStatsAsync() (never race async fs I/O with setImmediate).
    const stalePromise = ctx.computeStorageSummary();
    await firstBarStatsEntered;

    // Run cleanupStorageCache while the stale summary is still awaiting dailyBarStore
    const cleaned = await ctx.cleanupStorageCache({ target: "web-cache" });
    assert.equal(cleaned.ok, true);
    assert.equal(cleaned.summary.userDataBytes, 15);
    assert.equal(cleaned.summary.webCacheBytes, 0);
    assert.equal(cleaned.summary.dailyBarsBytes, 200);

    // Resolve the stale in-flight scan with huge pre-cleanup numbers
    resolveFirstBarStats({ fileCount: 999, totalBytes: 999999 });
    const staleResult = await stalePromise;
    assert.equal(staleResult.dailyBarsBytes, 999999);

    // Subsequent computeStorageSummary must still see the fresh post-cleanup cache, NOT the stale numbers
    const afterRace = await ctx.computeStorageSummary();
    assert.equal(afterRace.dailyBarsBytes, 200);
    assert.equal(afterRace.webCacheBytes, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("L3-main: getEtfRotation uses ref-counted abortable single-flight and evicts aborted flights immediately", async () => {
  const vm = require("node:vm");
  const mainSource = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");
  const cancelFn = mainSource.match(/function createCancelError\(\)[\s\S]*?\n\}/);
  const raceFn = mainSource.match(/function raceWithSignal\([\s\S]*?\n\}/);
  const rotStart = mainSource.indexOf("const etfRotationCache = new Map();");
  const rotEnd = mainSource.indexOf("\n// 指标预警：", rotStart);
  assert.ok(cancelFn && raceFn && rotStart > 0 && rotEnd > rotStart);

  const chartSignals = [];
  let chartResolvers = [];
  const makeRows = () => Array.from({ length: 30 }, (_, idx) => ({
    date: `2026-01-${String(idx + 1).padStart(2, "0")}`,
    close: 1 + idx * 0.01
  }));
  const ctx = {
    Map, Array, Promise, Date, JSON, Math, Number, String, Error, Object, AbortController,
    require: (id) => require(id.startsWith("./") ? path.join(__dirname, id) : id),
    getEtfMarket: async () => ({ items: [] }),
    getChart: (_sec, _klt, _opts, callOpts) => {
      chartSignals.push(callOpts?.signal);
      return new Promise((resolve, reject) => {
        const onAbort = () => reject(callOpts.signal.reason || new Error("aborted"));
        if (callOpts?.signal?.aborted) { onAbort(); return; }
        callOpts?.signal?.addEventListener("abort", onAbort, { once: true });
        chartResolvers.push(() => {
          callOpts?.signal?.removeEventListener("abort", onAbort);
          resolve({ adjustment: "前复权", rows: makeRows() });
        });
      });
    }
  };
  vm.runInNewContext([cancelFn[0], raceFn[0], mainSource.slice(rotStart, rotEnd), "this.__etfRotationPending = etfRotationPending;"].join("\n"), ctx);

  // 1) Two concurrent callers share one flight; aborting caller 1 keeps flight alive for caller 2
  const c1 = new AbortController();
  const c2 = new AbortController();
  const cfg = { pool: ["510300", "510500"], safeAsset: "511010", years: 1, lookback: 20 };
  const p1 = ctx.getEtfRotation(cfg, { signal: c1.signal });
  const p2 = ctx.getEtfRotation(cfg, { signal: c2.signal });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(chartSignals.length >= 1);
  const flight1Signal = chartSignals[0];
  c1.abort(new Error("caller1 cancelled"));
  await assert.rejects(p1, /caller1 cancelled/);
  assert.equal(flight1Signal.aborted, false, "shared flight must stay alive while caller 2 is active");

  // 2) Aborting caller 2 drops refcount to 0 -> aborts flight immediately and evicts pending entry
  c2.abort(new Error("caller2 cancelled"));
  await assert.rejects(p2, /caller2 cancelled/);
  assert.equal(flight1Signal.aborted, true, "flight must abort as soon as last caller cancels");
  assert.equal(ctx.__etfRotationPending.size, 0, "aborted flight must be evicted immediately");

  // 3) A 3rd caller immediately after abort starts a brand-new un-aborted flight and resolves cleanly
  const beforeCount = chartSignals.length;
  const p3 = ctx.getEtfRotation(cfg);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(chartSignals.length > beforeCount);
  assert.equal(chartSignals.at(-1).aborted, false);
  while (chartResolvers.length) {
    const fn = chartResolvers.shift();
    fn();
    await new Promise((resolve) => setImmediate(resolve));
  }
  const result = await p3;
  assert.ok(result && typeof result.generatedAt === "string");
});
