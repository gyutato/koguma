// npm run build: dist/koguma-darwin-<arch>/koguma.app을 만든다. 서명과 공증은 하지 않는다.
// Apple Silicon은 서명이 깨진 실행 파일을 띄우지 않으므로, Info.plist를 고친 뒤 ad-hoc 서명(-)만 다시 붙인다.
const { execFileSync } = require('node:child_process');
const path = require('node:path');

(async () => {
  const { packager } = await import('@electron/packager');
  const appDir = path.join(__dirname, '..');
  const [out] = await packager({
    dir: appDir,
    name: 'koguma',
    executableName: 'koguma',
    appBundleId: 'io.olivvy.koguma',
    platform: 'darwin',
    arch: process.arch,
    out: path.join(appDir, 'dist'),
    overwrite: true,
    asar: true,
    // Dock에 뜨지 않는 메뉴 막대 앱
    extendInfo: { LSUIElement: true },
    // 개발용(가짜 CLI, fixture, 스크린샷, 이 script)은 앱에 넣지 않는다
    ignore: [/^\/dist($|\/)/, /^\/fixtures($|\/)/, /^\/scripts($|\/)/],
    quiet: true,
  });
  const bundle = path.join(out, 'koguma.app');
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'inherit' });
  console.log(bundle);
})().catch((e) => { console.error(e); process.exit(1); });
