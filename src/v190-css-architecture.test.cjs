"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const PINNED_NOW_ISO = "2026-12-16T06:00:00.000Z";

function resolveLightningCss() {
  const vitePkg = fs.realpathSync(require.resolve("vite/package.json", { paths: [ROOT] }));
  return require(require.resolve("lightningcss", { paths: [path.dirname(vitePkg)] }));
}

const SECTOR_SMOKE_HASHED_CSS = [
  "src/styles/modules/sector-explorer.css",
  "src/styles/modules/app-base.css",
  "src/styles/modules/terminal-ui.css",
  "src/styles/modules/terminal-research.css",
  "src/styles/modules/workbench.css",
  "src/styles/tokens.css",
  "src/styles/theme/components.css",
  "src/styles/theme/responsive.css"
];

const LAYERED_MODULE_SHEETS = [
  "src/styles/modules/watch-ladder.css",
  "src/styles/modules/stock-chart.css",
  "src/styles/modules/review.css",
  "src/styles/modules/watch-workspace.css",
  "src/styles/modules/research-workspace.css",
  "src/styles/modules/analysis-workspace.css",
  "src/styles/modules/trend-screener.css",
  "src/styles/modules/portfolio-backtest.css",
  "src/styles/modules/sector-explorer.css",
  "src/styles/modules/previous-limit-up-failed.css",
  "src/styles/modules/terminal-research.css",
  "src/styles/routes/portfolio-analysis.css",
  "src/styles/routes/compare-analysis.css"
];

const ROUTE_SHEETS_AND_IMPORTERS = [
  ["src/styles/routes/cockpit-theme.css", "src/features/cockpit/TodayCockpitView.tsx"],
  ["src/styles/routes/market-theme.css", "src/features/market/MarketWorkspace.tsx"],
  ["src/styles/routes/ai-picks-theme.css", "src/features/ai-picks/AiPicksView.tsx"],
  ["src/styles/routes/ai-review-shared.css", "src/ProfessionalReview.tsx"],
  ["src/styles/routes/review-theme.css", "src/ProfessionalReview.tsx"],
  ["src/styles/routes/strategy-selection-theme.css", "src/features/strategy-selection/StrategySignalsView.tsx"],
  ["src/styles/routes/holdings-theme.css", "src/features/collections/CollectionViews.tsx"],
  ["src/styles/routes/etf-theme.css", "src/features/etf/EtfView.tsx"],
  ["src/styles/routes/decision-center-theme.css", "src/features/decision/DecisionCenterView.tsx"],
  ["src/styles/routes/leaderboard-theme.css", "src/features/backtest/StrategyLeaderboardView.tsx"],
  ["src/styles/routes/backtest-route.css", "src/features/backtest/BacktestView.tsx"],
  ["src/styles/routes/factor-screen-theme.css", "src/features/strategy-selection/FactorScreenPanel.tsx"],
  ["src/styles/routes/sectors-theme.css", "src/features/sectors/SectorView.tsx"],
  ["src/styles/routes/settings-theme.css", "src/features/settings/SettingsView.tsx"],
  ["src/styles/routes/news-theme.css", "src/features/information/NewsView.tsx"],
  ["src/styles/routes/hsgt-theme.css", "src/features/hsgt/HsgtWebView.tsx"],
  ["src/styles/routes/portfolio-analysis.css", "src/features/backtest/PortfolioBacktestView.tsx"],
  ["src/styles/routes/compare-analysis.css", "src/features/market/MultiStockCompareView.tsx"]
];

test("v1.9.0 CSS architecture: @layer modules cascade lock and 8 smoke-hashed CSS paths remain intact", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(PINNED_NOW_ISO) });
  assert.equal(new Date().toISOString(), PINNED_NOW_ISO);

  const indexCss = fs.readFileSync(path.join(ROOT, "src/styles/index.css"), "utf8");
  const reviewIndexCss = fs.readFileSync(path.join(ROOT, "src/styles/review-index.css"), "utf8");

  assert.match(indexCss, /^@layer [^\n;]*\bmodules\b[^\n;]*;\s*\n@import "\.\/tokens\.css";/);
  assert.match(reviewIndexCss, /^@layer [^\n;]*\bmodules\b[^\n;]*;\s*\n@import "\.\/tokens\.css";/);

  // Route-only stylesheets must no longer be eagerly imported in src/styles/index.css
  for (const moved of [
    "watch-ladder.css",
    "stock-chart.css",
    "review.css",
    "watch-workspace.css",
    "research-workspace.css",
    "analysis-workspace.css",
    "trend-screener.css",
    "portfolio-backtest.css",
    "sector-explorer.css",
    "previous-limit-up-failed.css",
    "terminal-research.css",
    "notes.css",
    "watch-desk.css"
  ]) {
    assert.ok(!indexCss.includes(moved), `Expected ${moved} to be lazy-loaded, not eagerly imported in index.css`);
  }

  for (const rel of SECTOR_SMOKE_HASHED_CSS) {
    const abs = path.join(ROOT, rel);
    assert.ok(fs.existsSync(abs), `Required smoke-hashed CSS path missing: ${rel}`);
    assert.ok(fs.statSync(abs).size > 100, `Required smoke-hashed CSS path unexpectedly empty: ${rel}`);
  }

  for (const rel of LAYERED_MODULE_SHEETS) {
    const css = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.match(css, /@layer modules\s*\{/, `Expected ${rel} to wrap module rules in @layer modules`);
  }

  // Global shell rules extracted into unlayered theme/shell.css
  const shellCss = fs.readFileSync(path.join(ROOT, "src/styles/theme/shell.css"), "utf8");
  assert.doesNotMatch(shellCss, /@layer modules\s*\{/);
  assert.match(shellCss, /\.review-page-host\[hidden\]/);
  assert.match(shellCss, /\.quick-note-pop/);
  assert.match(shellCss, /\.window-controls/);
});

test("v1.9.0 CSS architecture: eager index.css and review-index.css bundles are slimmed and dead rules purged", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(PINNED_NOW_ISO) });
  const lightningcss = resolveLightningCss();

  const mainBundle = lightningcss.bundle({
    filename: path.join(ROOT, "src/styles/index.css"),
    minify: true
  });
  assert.equal(mainBundle.warnings.length, 0, "index.css should compile with 0 LightningCSS warnings");
  assert.ok(
    mainBundle.code.length < 300_000,
    `Expected eager index.css minified bundle < 300 kB (down from 693 kB), got ${mainBundle.code.length} B`
  );

  const reviewBundle = lightningcss.bundle({
    filename: path.join(ROOT, "src/styles/review-index.css"),
    minify: true
  });
  assert.equal(reviewBundle.warnings.length, 0, "review-index.css should compile with 0 LightningCSS warnings");
  assert.ok(
    reviewBundle.code.length < 250_000,
    `Expected standalone review-index.css minified bundle < 250 kB (down from 331 kB), got ${reviewBundle.code.length} B`
  );

  const componentsCss = fs.readFileSync(path.join(ROOT, "src/styles/theme/components.css"), "utf8");
  const auditCss = fs.readFileSync(path.join(ROOT, "src/styles/theme/audit-remediation.css"), "utf8");
  const appBaseCss = fs.readFileSync(path.join(ROOT, "src/styles/modules/app-base.css"), "utf8");

  assert.ok(Buffer.byteLength(componentsCss) < 55_000, "components.css should stay slimmed (< 55 kB)");
  assert.ok(Buffer.byteLength(auditCss) < 25_000, "audit-remediation.css should stay slimmed (< 25 kB)");
  assert.ok(Buffer.byteLength(appBaseCss) < 85_000, "app-base.css should stay slimmed (< 85 kB)");

  assert.doesNotMatch(componentsCss, /\.review-quick-plan-form\b/);
  assert.doesNotMatch(appBaseCss, /\.federation-summary\b/);

  for (const [cssRel, importerRel] of ROUTE_SHEETS_AND_IMPORTERS) {
    const cssText = fs.readFileSync(path.join(ROOT, cssRel), "utf8");
    const res = lightningcss.transform({
      filename: cssRel,
      code: Buffer.from(cssText),
      minify: true
    });
    assert.equal(res.warnings.length, 0, `${cssRel} should compile with 0 LightningCSS warnings`);
    assert.ok(res.code.length > 0, `${cssRel} should emit non-empty CSS`);

    const importerSrc = fs.readFileSync(path.join(ROOT, importerRel), "utf8");
    const baseName = path.basename(cssRel);
    assert.ok(
      importerSrc.includes(baseName),
      `Expected ${importerRel} to import route stylesheet ${baseName}`
    );
  }
});

test("v1.9.0 CSS architecture: built dist/index.html keeps single stylesheet link and emits referenced lazy CSS chunks", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(PINNED_NOW_ISO) });
  const distIndex = path.join(ROOT, "dist/index.html");
  const distAssetsDir = path.join(ROOT, "dist/assets");
  if (!fs.existsSync(distIndex) || !fs.existsSync(distAssetsDir)) {
    return;
  }

  const html = fs.readFileSync(distIndex, "utf8");
  const links = [...html.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi)];
  assert.equal(links.length, 1, `Expected single eager stylesheet link in dist/index.html, found ${links.length}`);

  const hrefMatch = links[0][0].match(/href=["']\.\/assets\/([^"']+\.css)["']/i);
  assert.ok(hrefMatch, "Expected main stylesheet link to point to ./assets/index-*.css");
  const mainCssName = hrefMatch[1];
  const mainCssSize = fs.statSync(path.join(distAssetsDir, mainCssName)).size;
  assert.ok(mainCssSize < 300_000, `Expected dist/assets/${mainCssName} < 300 kB, got ${mainCssSize} B`);

  const assetFiles = fs.readdirSync(distAssetsDir);
  const lazyCssFiles = assetFiles.filter((f) => f.endsWith(".css") && f !== mainCssName);
  assert.ok(lazyCssFiles.length >= 20, `Expected >= 20 lazy route CSS chunks, found ${lazyCssFiles.length}`);

  const jsBundleConcat = assetFiles
    .filter((f) => f.endsWith(".js"))
    .map((f) => fs.readFileSync(path.join(distAssetsDir, f), "utf8"))
    .join("\n");

  for (const cssFile of lazyCssFiles) {
    assert.ok(jsBundleConcat.includes(cssFile), `Lazy CSS chunk ${cssFile} must be referenced by a JS chunk`);
  }
});
