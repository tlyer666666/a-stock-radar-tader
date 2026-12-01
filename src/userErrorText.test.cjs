"use strict";
const assert = require("node:assert/strict");
const { before, after, test } = require("node:test");
const { registerTypeScript } = require("../qa/register-typescript.cjs");
let mod, restore;
before(() => { restore = registerTypeScript(); mod = require("./userErrorText.ts"); });
after(() => restore?.());

test("IPC error codes and Electron wrappers are stripped from what the user reads", () => {
  assert.equal(mod.userErrorText(new Error("[IPC_FAILED] 操作失败，请稍后再试")), "操作失败，请稍后再试");
  assert.equal(mod.userErrorText(new Error("[SERVICE_BUSY] 后台任务较多，请稍后再试（可重试）")), "后台任务较多，请稍后再试（可重试）");
  assert.equal(mod.userErrorText(new Error("Error invoking remote method 'bond:list': Error: [JOB_TIMEOUT] 读取超时")), "读取超时");
  assert.equal(mod.userErrorText(new Error("同花顺接口暂时不可用")), "同花顺接口暂时不可用");
});

test("non-Error reasons keep the caller's fallback or their own text", () => {
  assert.equal(mod.userErrorText(null, "涨停池更新失败"), "涨停池更新失败");
  assert.equal(mod.userErrorText("raw text"), "raw text");
  assert.equal(mod.userErrorText(new Error("[IPC_FAILED]"), "涨停池更新失败"), "涨停池更新失败");
  assert.equal(mod.userErrorText({}), "操作失败，请稍后再试");
  assert.equal(mod.userErrorText(undefined), "操作失败，请稍后再试");
  assert.equal(mod.userErrorText(null), "操作失败，请稍后再试");
  assert.equal(mod.userErrorText({ message: "[IPC_FAILED] 读取失败" }), "读取失败");
  assert.equal(mod.userErrorText({ message: "" }, "自定义兜底"), "自定义兜底");
});

test("low-level technical English network, storage, and upstream errors are humanized into actionable Chinese", () => {
  assert.equal(mod.userErrorText(new Error("Error invoking remote method 'stock:analyze': TypeError: fetch failed")), "网络连接异常，请检查网络后重试");
  assert.equal(mod.userErrorText(new Error("connect ETIMEDOUT 10.0.0.1:443")), "请求响应超时，请检查网络或稍后重试");
  assert.equal(mod.userErrorText(new Error("getaddrinfo ENOTFOUND push2.eastmoney.com")), "网络域名解析失败，请检查网络连接或代理设置");
  assert.equal(mod.userErrorText(new Error("Unexpected token '<', \"<!DOCTYPE \"... is not valid JSON")), "数据源返回格式异常（可能触发频率或验证限制），请稍后重试");
  assert.equal(mod.userErrorText(new Error("HTTP 429 Too Many Requests")), "请求过于频繁（429），请稍后重试或在设置中调大刷新间隔");
  assert.equal(mod.userErrorText(new Error("HTTP 503 Service Unavailable")), "上游服务暂时繁忙或不可用，请稍后重试");
  assert.equal(mod.userErrorText(new Error("ENOSPC: no space left on device, write")), "本机磁盘空间不足，请清理空间后重试");
  assert.equal(mod.userErrorText(new Error("SQLITE_BUSY: database is locked")), "本地数据文件正忙，请稍后重试");
  assert.equal(mod.userErrorText(new Error("EACCES: permission denied, open 'settings.json'")), "本地文件读写权限受限，请检查数据目录权限");
  assert.equal(mod.userErrorText(new Error("The operation was aborted")), "请求已取消");
});
