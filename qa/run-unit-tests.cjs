#!/usr/bin/env node
"use strict";
// Runs the hermetic (node:test) unit group from qa/test-manifest.cjs.
// Replaces the previous hand-maintained file list in package.json's `test`
// script: every *.test.cjs on disk that is not declared as a browser suite is
// executed here, so new tests can no longer be silently orphaned.
const { spawnSync, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PRIORITY_SUITES = new Map([
  ["qa/run-stability-soak.test.cjs", 100],
  ["electron/strategy-selection-service.test.cjs", 95],
  ["src/ux-roadmap-20261118.test.cjs", 90],
  ["electron/service-lifecycle.test.cjs", 85],
  ["electron/service-job-cancellation.test.cjs", 82],
  ["electron/services.test.cjs", 80],
  ["electron/strategy-signal-engine.test.cjs", 78],
  ["electron/data-backup.test.cjs", 75],
  ["electron/local-secret-storage.test.cjs", 72],
  ["src/App.test.cjs", 70],
  ["qa/release-config.test.cjs", 68]
]);

function orderUnitTestsLjf(files, rootDir) {
  const weights = new Map();
  for (const file of files) {
    const normalized = file.replace(/\\/g, "/");
    let size = 0;
    try { size = fs.statSync(path.resolve(rootDir, file)).size; } catch { /* ignore */ }
    weights.set(file, (PRIORITY_SUITES.get(normalized) || 0) * 1_000_000 + size);
  }
  return [...files].sort((a, b) => (weights.get(b) - weights.get(a)) || a.localeCompare(b));
}

if (require.main === module) {
  const root = path.resolve(__dirname, "..");
  const rawFiles = execFileSync(process.execPath, [path.join(__dirname, "test-manifest.cjs"), "unit"], { cwd: root, encoding: "utf8" })
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);

  if (!rawFiles.length) throw new Error("test manifest returned no unit test files");
  const files = orderUnitTestsLjf(rawFiles, root);
  const concurrency = Math.max(1, os.availableParallelism());

  const result = spawnSync(
    process.execPath,
    ["--require", "./qa/test-env.cjs", "--test", `--test-concurrency=${concurrency}`, ...files],
    { stdio: "inherit", cwd: root }
  );
  process.exit(result.status ?? 1);
}

module.exports = { orderUnitTestsLjf };
