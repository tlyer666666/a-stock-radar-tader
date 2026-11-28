"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRequire } = require("node:module");
const test = require("node:test");
const { cspConnectSources, injectCspConnectSources } = require("./vite-csp.cjs");
const { verifyPackagedCsp, verifyReviewBuild } = require("./verify-review-build.cjs");

const ROOT = path.resolve(__dirname, "..");

async function createPackagedAsarFixture(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "radar-csp-asar-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, "source");
  fs.mkdirSync(source, { recursive: true });
  for (const [name, value] of Object.entries(files)) {
    const target = path.join(source, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, value);
  }
  const builderRequire = createRequire(require.resolve("electron-builder"));
  const appBuilderRequire = createRequire(builderRequire.resolve("app-builder-lib"));
  const asar = require(appBuilderRequire.resolve("@electron/asar"));
  const archive = path.join(dir, "app.asar");
  await asar.createPackage(source, archive);
  const [firstName, firstValue] = Object.entries(files)[0];
  const nativeFirstName = firstName.split("/").join(path.sep);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      if (asar.extractFile(archive, nativeFirstName).toString() === String(firstValue)) break;
    } catch {
      /* waiting for archive flush */
    }
    asar.uncacheAll?.();
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return archive;
}

test("cspConnectSources locks production builds to 'self' and keeps Vite HMR origins in serve mode", () => {
  const prod = cspConnectSources("build");
  assert.equal(prod, "'self'");
  assert.doesNotMatch(prod, /localhost|127\.0\.0\.1|ws:/);

  const dev = cspConnectSources("serve");
  assert.match(dev, /'self'/);
  assert.match(dev, /http:\/\/127\.0\.0\.1:5173/);
  assert.match(dev, /ws:\/\/127\.0\.0\.1:5173/);
});

test("both index.html and review.html resolve strict production CSP in build mode and dev CSP in serve mode", () => {
  for (const entry of ["index.html", "review.html"]) {
    const source = fs.readFileSync(path.join(ROOT, entry), "utf8");

    const built = injectCspConnectSources(source, "build");
    assert.match(built, /style-src 'self'; style-src-attr 'none';/, `${entry} build must lock style-src`);
    assert.match(built, /connect-src 'self';/, `${entry} build must lock connect-src`);
    assert.doesNotMatch(built, /unsafe-inline|__CSP_|localhost|127\.0\.0\.1|ws:/i, `${entry} build must not leak dev CSP tokens`);

    const served = injectCspConnectSources(source, "serve");
    assert.match(served, /style-src 'self' 'unsafe-inline';/, `${entry} serve must allow Vite style injection`);
    assert.match(served, /connect-src 'self' http:\/\/127\.0\.0\.1:5173 ws:\/\/127\.0\.0\.1:5173;/, `${entry} serve must allow Vite HMR`);
    assert.doesNotMatch(served, /__CSP_/, `${entry} serve must resolve every CSP placeholder`);
  }
});

test("verifyPackagedCsp accepts built entry HTML and rejects unresolved or dev CSP directives", () => {
  for (const entry of ["index.html", "review.html"]) {
    const source = fs.readFileSync(path.join(ROOT, entry), "utf8");
    const built = injectCspConnectSources(source, "build");
    assert.doesNotThrow(() => verifyPackagedCsp(built, entry));

    assert.throws(() => verifyPackagedCsp(source, entry), /CSP/);
    assert.throws(() => verifyPackagedCsp(injectCspConnectSources(source, "serve"), entry), /CSP/);
    assert.throws(() => verifyPackagedCsp(built.replace("style-src-attr 'none';", ""), entry), /CSP/);
    assert.throws(() => verifyPackagedCsp(built.replace("connect-src 'self';", "connect-src 'self' http://localhost:5173;"), entry), /CSP/);
    assert.throws(() => verifyPackagedCsp(built.replace("connect-src 'self';", "connect-src 'self' ws://127.0.0.1:5173;"), entry), /CSP/);
  }
});

test("verifyReviewBuild enforces resolved production CSP on both dist/review/review.html and dist/index.html in packaged builds", async (t) => {
  const indexHtml = injectCspConnectSources(fs.readFileSync(path.join(ROOT, "index.html"), "utf8"), "build")
    .replace("</head>", '<link rel="stylesheet" href="./assets/index.css"></head>');
  const reviewHtml = injectCspConnectSources(fs.readFileSync(path.join(ROOT, "review.html"), "utf8"), "build")
    .replace('src="/src/review-entry.tsx"', 'src="./review-module.js"')
    .replace("</head>", '<link rel="stylesheet" href="./review-style.css" /></head>');

  const baseFiles = {
    "electron/failed-board-history.cjs": "'use strict';\n",
    "electron/review-preload.cjs": "'use strict';\n",
    "electron/review-window.cjs": "'use strict';\n",
    "dist/index.html": indexHtml,
    "dist/assets/index.css": "body{margin:0}\n",
    "dist/assets/index.js": "console.log('ok');\n",
    "dist/review/review.html": reviewHtml,
    "dist/review/review-module.js": "export {};\n",
    "dist/review/review-style.css": "body{margin:0}\n"
  };

  const validAsar = await createPackagedAsarFixture(t, baseFiles);
  assert.equal(verifyReviewBuild(validAsar).passed, true);

  const badIndexAsar = await createPackagedAsarFixture(t, {
    ...baseFiles,
    "dist/index.html": indexHtml.replace("style-src 'self';", "style-src 'self' 'unsafe-inline';")
  });
  assert.throws(() => verifyReviewBuild(badIndexAsar), /dist\/index\.html.*CSP/);

  const badReviewAsar = await createPackagedAsarFixture(t, {
    ...baseFiles,
    "dist/review/review.html": reviewHtml.replace("connect-src 'self';", "connect-src 'self' http://127.0.0.1:5173 ws://127.0.0.1:5173;")
  });
  assert.throws(() => verifyReviewBuild(badReviewAsar), /dist\/review\/review\.html.*CSP/);
});
