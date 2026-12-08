#!/usr/bin/env node
"use strict";
// Run the hermetic suite with the test runner's built-in coverage and enforce the
// floors below. The file list comes from qa/test-manifest.cjs (same source as
// `pnpm test`) so the two cannot drift.
//
// Scope note: this measures the hermetic (Node) suite only. The renderer components
// are additionally exercised by the browser suites (`qa:fullstack:ui`,
// `qa:modules:independent`), which need Chrome and are therefore not part of this run.
//
// Why the line floor is deliberately coarse: measured over three consecutive runs,
// total line coverage ranged 65.4%–68.3%. The whole swing comes from `src/App.tsx`
// (17.25% vs 6.36%), which `src/App.test.cjs` renders through `renderToStaticMarkup`;
// how much of the ~3,200-line component that SSR pass reaches is not stable. Branch and
// function coverage were stable to within 0.02pp across the same runs, so those carry
// the tight floors while lines act as a coarse tripwire. Making the App render path
// deterministic is the real fix and is tracked as a follow-up, not papered over here.
//
// Raise the floors whenever coverage improves; never lower them to make a build pass.
const { spawnSync, execFileSync } = require("node:child_process");
const path = require("node:path");

// 2026-11-29 排除 qa/**、src/preview/**、*.test.cjs 与 *.d.ts，仅统计生产代码
// （electron/**/*.cjs、src/**/*.{ts,tsx}）；实测 lines 84.35 / branches 78.03 / functions 81.09。
// 注：Node 内置 V8 覆盖率只统计本次测试加载到的生产文件，已通过 include/exclude 防止测试与 preview mock 虚增覆盖率。
const FLOORS = { lines: 78, branches: 75, functions: 80 };
// 与 `pnpm test` 同源：单测清单来自 qa/test-manifest.cjs 的磁盘自动发现，
// 不再正则解析 package.json，清单遗漏即覆盖率盲区的问题随之消除。
const root = path.resolve(__dirname, "..");
const manifestScript = path.join(__dirname, "test-manifest.cjs");
const manifestCheck = spawnSync(process.execPath, [manifestScript, "--check"], { stdio: "inherit", cwd: root });
if (manifestCheck.error) throw manifestCheck.error;
if (manifestCheck.status !== 0) process.exit(manifestCheck.status ?? 1);
const os = require("node:os");
const { orderUnitTestsLjf } = require("./run-unit-tests.cjs");

const rawFiles = execFileSync(process.execPath, [manifestScript, "unit"], { cwd: root, encoding: "utf8" })
  .trim()
  .split(/\r?\n/)
  .filter(Boolean);
if (!rawFiles.length) throw new Error("test manifest returned no unit test files");
const files = orderUnitTestsLjf(rawFiles, root);

const args = [
  "--require", "./qa/test-env.cjs",
  "--test",
  `--test-concurrency=${Math.max(1, os.availableParallelism())}`,
  "--experimental-test-coverage",
  "--test-coverage-include=electron/**/*.cjs",
  "--test-coverage-include=src/**/*.{ts,tsx}",
  "--test-coverage-exclude=qa/**",
  "--test-coverage-exclude=src/preview/**",
  "--test-coverage-exclude=**/*.test.cjs",
  "--test-coverage-exclude=**/*.d.ts",
  `--test-coverage-lines=${FLOORS.lines}`,
  `--test-coverage-branches=${FLOORS.branches}`,
  `--test-coverage-functions=${FLOORS.functions}`,
  ...files
];

const result = spawnSync(process.execPath, args, { stdio: "inherit", cwd: path.resolve(__dirname, "..") });
process.exit(result.status ?? 1);
