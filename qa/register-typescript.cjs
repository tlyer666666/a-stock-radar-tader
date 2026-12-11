"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const TS_VERSION = require("typescript/package.json").version;
const CACHE_DIR = path.join(os.tmpdir(), "astock-ts-transpile-v1");
const CACHE_SALT = `v1|ts:${TS_VERSION}|react-jsx|cjs|es2022\0`;
let tsInstance = null;
let cacheDirReady = false;
let tmpSeq = 0;

function ensureCacheDir() {
  if (cacheDirReady) return true;
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    cacheDirReady = true;
    return true;
  } catch {
    return false;
  }
}

function transpileCached(filename, source) {
  const key = crypto.createHash("sha256").update(CACHE_SALT).update(filename).update("\0").update(source).digest("hex");
  const cacheFile = path.join(CACHE_DIR, `${key}.cjs`);
  if (ensureCacheDir()) {
    try {
      return fs.readFileSync(cacheFile, "utf8");
    } catch {
      // Cache miss; fall through to lazy TypeScript transpile.
    }
  }
  if (!tsInstance) tsInstance = require("typescript");
  const output = tsInstance.transpileModule(source, {
    fileName: filename,
    compilerOptions: {
      esModuleInterop: true,
      jsx: tsInstance.JsxEmit.ReactJSX,
      module: tsInstance.ModuleKind.CommonJS,
      target: tsInstance.ScriptTarget.ES2022
    }
  }).outputText;
  if (cacheDirReady) {
    const tmpFile = `${cacheFile}.${process.pid}.${++tmpSeq}.tmp`;
    try {
      fs.writeFileSync(tmpFile, output, "utf8");
      fs.renameSync(tmpFile, cacheFile);
    } catch {
      try { fs.rmSync(tmpFile, { force: true }); } catch { /* ignore */ }
    }
  }
  return output;
}

function registerTypeScript() {
  const hadAppVersion = Object.prototype.hasOwnProperty.call(global, "__APP_VERSION__");
  const previousAppVersion = global.__APP_VERSION__;
  if (global.__APP_VERSION__ === undefined) {
    global.__APP_VERSION__ = require("../package.json").version;
  }
  const previousTs = require.extensions[".ts"];
  const previousTsx = require.extensions[".tsx"];
  const hadCss = Boolean(require.extensions[".css"]);
  const compile = (module, filename) => {
    const source = fs.readFileSync(filename, "utf8");
    module._compile(transpileCached(filename, source), filename);
  };
  require.extensions[".ts"] = compile;
  require.extensions[".tsx"] = compile;
  if (!hadCss) require.extensions[".css"] = () => {};
  return () => {
    if (hadAppVersion) global.__APP_VERSION__ = previousAppVersion;
    else delete global.__APP_VERSION__;
    if (previousTs) require.extensions[".ts"] = previousTs;
    else delete require.extensions[".ts"];
    if (previousTsx) require.extensions[".tsx"] = previousTsx;
    else delete require.extensions[".tsx"];
    if (!hadCss) delete require.extensions[".css"];
  };
}

module.exports = { registerTypeScript };
