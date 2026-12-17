// koguma 메뉴 막대 앱의 main process.
// 화면용 JSON(`koguma view`)만 읽는다. 보드를 고치는 일은 하지 않는다(MVP의 보드 창은 읽기 전용, 계약 1절).
const { app, BrowserWindow, Menu, Tray, clipboard, ipcMain, nativeImage, nativeTheme, session } = require('electron');
const { execFile, spawn } = require('node:child_process');
const path = require('node:path');
const readline = require('node:readline');
const { locateKoguma, locateNode, isNodeScript } = require('./locate');

const POLL_MS = 5000;          // watch가 줄을 놓쳐도 이 간격으로는 다시 읽는다(계약 6절의 안전망)
const VIEW_TIMEOUT_MS = 8000;
const WATCH_RESTART_MS = 3000;

let tray = null;
let win = null;
let watcher = null;
let quitting = false;
// 마지막으로 읽은 화면용 JSON. 읽기에 실패해도 view는 그대로 두고 ok만 내린다(NFR-12)
const state = { view: null, ok: false, error: null, readAt: null, failedAt: null };
// 아직 한 번도 읽지 않은 것은 닿지 못한 것이 아니다: 실패한 적이 있고 지금 ok가 아닐 때만
const unreachable = () => !state.ok && state.failedAt !== null;

// ---- koguma 실행 ----

/** koguma <args>를 돌릴 { file, args, env }. 찾지 못하면 Error. */
function command(args) {
  const koguma = locateKoguma({ packaged: app.isPackaged, appDir: __dirname });
  if (!koguma) throw new Error('koguma 실행 파일을 찾지 못했습니다(~/.local/bin/koguma, PATH).');
  const node = locateNode({});
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  if (node) env.PATH = `${path.dirname(node)}:${env.PATH || '/usr/bin:/bin'}`;
  if (!isNodeScript(koguma)) return { file: koguma, args, env };
  if (node) return { file: node, args: [koguma, ...args], env };
  // node를 찾지 못하면 Electron에 든 Node로 돌린다(node:sqlite가 있는 버전이다)
  return { file: process.execPath, args: [koguma, ...args], env: { ...env, ELECTRON_RUN_AS_NODE: '1' } };
}

function describe(err, stderr, file) {
  if (err.code === 'ENOENT') return `${file}을(를) 실행할 수 없습니다.`;
  if (err.killed) return 'koguma가 제때 답하지 않았습니다.';
  const line = String(stderr || '').trim().split('\n').pop();
  return line || err.message;
}

let reading = false;
let readAgain = false;

/** koguma view를 한 번 읽는다. 읽는 중에 또 불리면 끝난 뒤 한 번 더 읽는다. */
function refresh() {
  if (reading) { readAgain = true; return; }
  reading = true;
  let cmd;
  try { cmd = command(['view']); } catch (e) { finish(null, e.message); return; }
  execFile(cmd.file, cmd.args, { env: cmd.env, timeout: VIEW_TIMEOUT_MS, maxBuffer: 16 << 20 }, (err, stdout, stderr) => {
    let out = null;
    try { out = JSON.parse(stdout); } catch {}
    if (out && out.error) finish(null, out.error.message || out.error.code);
    else if (out && out.n && typeof out.n.total === 'number') finish(out, null);
    else finish(null, err ? describe(err, stderr, cmd.file) : '화면용 JSON을 읽지 못했습니다.');
  });
}

function finish(view, error) {
  const t = new Date().toISOString();
  if (view) Object.assign(state, { view, ok: true, error: null, readAt: t });
  else Object.assign(state, { ok: false, error, failedAt: t });
  updateTray();
  if (win) win.webContents.send('state', state);
  reading = false;
  if (readAgain) { readAgain = false; refresh(); }
}

/** koguma watch가 한 줄을 낼 때마다 다시 읽는다. 죽으면 다시 띄운다. */
function startWatch() {
  let cmd;
  try { cmd = command(['watch']); } catch { setTimeout(startWatch, WATCH_RESTART_MS); return; }
  const child = spawn(cmd.file, cmd.args, { env: cmd.env, stdio: ['ignore', 'pipe', 'ignore'] });
  watcher = child;
  readline.createInterface({ input: child.stdout }).on('line', refresh);
  let restarted = false;
  const restart = () => {
    if (restarted) return;
    restarted = true;
    watcher = null;
    if (!quitting) setTimeout(startWatch, WATCH_RESTART_MS);
  };
  child.on('error', restart);
  child.on('close', restart);
}

// ---- tray ----

// 메뉴 막대의 표시: 아기 곰(こぐま). 닿지 못할 때는 흐린 그림이 된다.
// template image라 메뉴 막대의 색을 따른다. 그림은 scripts/tray-icon.py가 assets/에 만든다
function trayIcon(reachable) {
  const img = nativeImage.createFromPath(path.join(__dirname, 'assets', reachable ? 'trayTemplate.png' : 'trayOffTemplate.png'));
  img.setTemplateImage(true);
  return img;
}

const pad = (n) => String(n).padStart(2, '0');
const placeText = (p) => [p.project, p.task].filter(Boolean).join(' / ');
const hhmm = (iso) => new Date(iso).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });

function since(iso) {
  const m = Math.max(0, Math.floor((Date.now() - new Date(iso)) / 60000));
  if (m < 60) return `${m}분`;
  if (m < 1440) return `${Math.floor(m / 60)}시간 ${m % 60}분`;
  return `${Math.floor(m / 1440)}일`;
}

function nowText(v) {
  const n = v.now;
  if (!n) return '기록 없음';
  if (n.kind === 'task') return placeText(n);
  if (n.kind === 'unassigned') return `${[n.project, n.epic].filter(Boolean).join(' / ')}, task 미정 (${since(n.since)}째)`;
  return `보드 밖 (${since(n.since)}째)`;
}

function menuTemplate() {
  const v = state.view;
  const items = [];
  if (unreachable()) {
    items.push({ label: v ? `닿지 못함: ${hhmm(state.readAt)}에 읽은 내용입니다` : '닿지 못함: 아직 읽지 못했습니다', enabled: false });
    if (state.error) items.push({ label: state.error.slice(0, 80), enabled: false });
    items.push({ type: 'separator' });
  }
  if (v) {
    items.push(
      { label: `${pad(v.n.open)}  하다 만 task` },
      { label: `${pad(v.n.proposals)}  제안함 (그중 task 미정 ${pad(v.n.unassigned)})` },
      { label: `${pad(v.n.stale_park)}  오래 내려놓은 task` },
      { type: 'separator' },
      { label: `지금: ${nowText(v)}` },
    );
    if (v.now && v.now.kind !== 'task') {
      items.push({ label: `보드 위의 마지막 task: ${v.last_board_task ? placeText(v.last_board_task) : '없음'}` });
    }
    items.push({ type: 'separator' });
  }
  // 키보드 focus를 가져가는 길은 이것 하나뿐이다. 사용자가 직접 보드를 열겠다고 고른 때만
  items.push({ label: 'Open board', click: () => showWindow({ focus: true }) }, { label: 'Quit', click: () => app.quit() });
  return items;
}

let shownReachable = null;

function updateTray() {
  if (!tray) return;
  const reachable = !unreachable();
  if (shownReachable !== reachable) { tray.setImage(trayIcon(reachable)); shownReachable = reachable; }
  const v = state.view;
  tray.setTitle(v ? pad(v.n.total) : '--', { fontType: 'monospacedDigit' });
  tray.setToolTip(v ? `koguma: 정리할 것 ${v.n.total}` : 'koguma');
  tray.setContextMenu(Menu.buildFromTemplate(menuTemplate()));
}

// ---- 보드 창 ----

// focus가 없으면 창을 앞에 보이기만 하고 키보드 focus는 그대로 둔다.
// 앱이 스스로 뜰 때(실행, 다시 실행)는 사용자가 치던 입력을 끊지 않아야 한다
function showWindow({ focus = false } = {}) {
  const reveal = () => {
    if (!focus) { win.showInactive(); return; }
    win.show(); win.focus(); app.focus({ steal: true });
  };
  if (win) { reveal(); return; }
  win = new BrowserWindow({
    width: 1080, height: 800, minWidth: 480, minHeight: 360,
    title: 'koguma',
    show: false,
    // 창 맨 위를 기기의 상태 표시줄(header.bar)로 쓴다. 신호등 단추는 그 막대의 가운데에 맞춘다
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 16, y: 15 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#111111' : '#eeeeee',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', reveal);
  win.on('closed', () => { win = null; });
}

ipcMain.handle('state', (e) => (win && e.sender === win.webContents ? state : null));
ipcMain.handle('copy', async (e, text) => {
  if (!win || e.sender !== win.webContents || typeof text !== 'string' || text.length > 4000) return false;
  // Electron 45부터 clipboard는 Promise를 돌려준다. 실제로 써진 뒤에만 "Copied"를 보인다
  try { await clipboard.writeText(text); return true; } catch { return false; }
});

// ---- 앱 ----

// 창은 우리 파일 하나만 띄운다: 다른 곳으로 이동하거나 새 창, webview를 열지 않는다
app.on('web-contents-created', (_, contents) => {
  contents.on('will-navigate', (e) => e.preventDefault());
  contents.on('will-attach-webview', (e) => e.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
});

// 앱 이름이 koguma라 Electron의 기본 profile 폴더가 ~/Library/Application Support/koguma,
// 곧 koguma 저장소(KOGUMA_HOME의 기본값)와 같은 곳이 된다. Chromium의 파일이 저장소에 섞이지 않게 따로 둔다
app.setPath('userData', path.join(app.getPath('appData'), 'koguma-app'));

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
  app.on('activate', () => showWindow());
  app.on('window-all-closed', () => {});   // 창을 닫아도 메뉴 막대에 남는다
  app.on('before-quit', () => { quitting = true; if (watcher) watcher.kill(); });
  // app.exit()는 before-quit을 거치지 않는다. koguma watch는 끝나지 않으므로 남기지 않는다
  process.on('exit', () => { if (watcher) watcher.kill(); });

  app.whenReady().then(() => {
    if (app.dock) app.dock.hide();
    session.defaultSession.setPermissionRequestHandler((_, __, cb) => cb(false));
    // Dock과 메뉴 막대 메뉴가 없어도 Cmd+C, Cmd+W가 들도록 둔다
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
    tray = new Tray(trayIcon(true));
    shownReachable = true;
    updateTray();
    refresh();
    startWatch();
    setInterval(refresh, POLL_MS);
    // 로그인 때 띄우는 쪽은 --hidden을 넘겨 tray만 띄운다
    if (!process.argv.includes('--hidden')) showWindow();
  });
}
