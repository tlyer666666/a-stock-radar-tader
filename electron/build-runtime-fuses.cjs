'use strict';
const path = require('node:path');
const { getCurrentFuseWire, FuseV1Options, FuseState } = require('@electron/fuses');

async function verifyRuntimeFuses(binary) {
  const wire = await getCurrentFuseWire(binary);
  for (const option of ['RunAsNode', 'EnableNodeCliInspectArguments', 'EnableNodeOptionsEnvironmentVariable']) {
    if (wire[FuseV1Options[option]] !== FuseState.DISABLE) throw Error(`Production fuse remains enabled: ${option}`);
  }
  return { passed: true, disabled: 3 };
}
function resolvePackContextFromBinary(binary, platform = process.platform) {
  const resolved = path.resolve(binary);
  if (platform === 'darwin') {
    if (resolved.endsWith('.app')) {
      const productFilename = path.basename(resolved, '.app');
      return {
        binaryPath: path.join(resolved, 'Contents', 'MacOS', productFilename),
        appOutDir: path.dirname(resolved),
        productFilename,
        executableName: productFilename
      };
    }
    const macOsDir = path.dirname(resolved);
    const contentsDir = path.dirname(macOsDir);
    const bundleDir = path.dirname(contentsDir);
    const productFilename = bundleDir.endsWith('.app') ? path.basename(bundleDir, '.app') : path.basename(resolved);
    const appOutDir = (path.basename(macOsDir) === 'MacOS' && path.basename(contentsDir) === 'Contents' && bundleDir.endsWith('.app'))
      ? path.dirname(bundleDir)
      : path.dirname(resolved);
    return {
      binaryPath: resolved,
      appOutDir,
      productFilename,
      executableName: path.basename(resolved)
    };
  }
  const executableName = path.basename(resolved, platform === 'win32' ? '.exe' : '');
  return {
    binaryPath: resolved,
    appOutDir: path.dirname(resolved),
    productFilename: executableName,
    executableName: path.basename(resolved)
  };
}

async function hardenRuntime(binary, platform = process.platform) {
  const { binaryPath, appOutDir, productFilename, executableName } = resolvePackContextFromBinary(binary, platform);
  await require('./after-pack-fuses.cjs')({
    appOutDir,
    electronPlatformName: platform,
    packager: { executableName, appInfo: { productFilename } }
  });
  return verifyRuntimeFuses(binaryPath);
}
if (require.main === module) {
  const [, , binary, platform] = process.argv;
  (platform === '--verify' ? verifyRuntimeFuses(binary) : hardenRuntime(binary, platform))
    .then(result => console.log(JSON.stringify(result))).catch(error => { console.error(error); process.exitCode = 1; });
}
module.exports = { hardenRuntime, verifyRuntimeFuses, resolvePackContextFromBinary };
