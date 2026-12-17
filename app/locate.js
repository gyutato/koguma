// koguma CLI와 그것을 돌릴 node를 찾는다.
// GUI 앱은 shell의 PATH를 물려받지 않는다(Finder로 띄우면 /usr/bin:/bin:/usr/sbin:/sbin뿐).
// 그래서 정해진 순서로 직접 찾고, 이 순서는 설치 script가 맞춘다.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function isExecutable(p) {
  try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; }
}

function searchDirs(env) {
  // Homebrew의 두 위치는 GUI의 PATH에 없지만 node가 가장 흔히 있는 곳이다
  return [...(env.PATH || '').split(':').filter(Boolean), '/opt/homebrew/bin', '/usr/local/bin'];
}

/**
 * koguma 실행 파일. 순서: KOGUMA_BIN, (개발) repo의 bin/koguma.js, (패키징) ~/.local/bin/koguma, PATH.
 * 못 찾으면 null.
 */
function locateKoguma({ env = process.env, packaged, appDir, home = os.homedir() }) {
  if (env.KOGUMA_BIN) return path.resolve(env.KOGUMA_BIN);
  if (!packaged) return path.join(appDir, '..', 'bin', 'koguma.js');
  const local = path.join(home, '.local', 'bin', 'koguma');
  if (isExecutable(local)) return local;
  for (const dir of searchDirs(env)) {
    const p = path.join(dir, 'koguma');
    if (isExecutable(p)) return p;
  }
  return null;
}

/**
 * node 실행 파일. 순서: KOGUMA_NODE, ~/.local/bin/node, PATH, /opt/homebrew/bin, /usr/local/bin.
 * 못 찾으면 null(부르는 쪽이 Electron에 든 Node로 돌린다).
 */
function locateNode({ env = process.env, home = os.homedir() }) {
  if (env.KOGUMA_NODE) return path.resolve(env.KOGUMA_NODE);
  const local = path.join(home, '.local', 'bin', 'node');
  if (isExecutable(local)) return local;
  for (const dir of searchDirs(env)) {
    const p = path.join(dir, 'node');
    if (isExecutable(p)) return p;
  }
  return null;
}

/** node로 돌려야 하는 script인가. ~/.local/bin/koguma는 bin/koguma.js를 가리키는 link일 수 있다. */
function isNodeScript(file) {
  let real = file;
  try { real = fs.realpathSync(file); } catch { return file.endsWith('.js'); }
  if (/\.(c|m)?js$/.test(real)) return true;
  try {
    const fd = fs.openSync(real, 'r');
    const buf = Buffer.alloc(128);
    const n = fs.readSync(fd, buf, 0, 128, 0);
    fs.closeSync(fd);
    const first = buf.subarray(0, n).toString('utf8').split('\n')[0];
    return first.startsWith('#!') && /\bnode\b/.test(first);
  } catch { return false; }
}

module.exports = { locateKoguma, locateNode, isNodeScript };
