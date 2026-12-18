// `koguma board`: terminal 전체 화면으로 보드를 본다. 읽기 전용이다(고치는 일은 정리 대화가 한다).
// 저장소가 바뀌면(rev) 다시 읽어 그린다. q로 나가면 terminal을 원래대로 돌려놓는다.
import { spawn } from 'node:child_process';
import { openBoard, rev } from '../db.js';
import { call } from '../client.js';
import { attentionItems, itemKey, render } from './render.js';
import { setColor } from './text.js';

const REV_MS = 400, REREAD_MS = 5000, TICK_MS = 1000;

export async function run(args = {}) {
  const out = process.stdout;
  if (process.env.NO_COLOR || args.no_color) setColor(false);
  const ui = { cols: 0, rows: 0, now: null, focus: 'attn', scroll: { board: 0, trail: 0 }, sel: 0, narrowMain: 'board', status: { ok: null }, toast: null };
  let view = null, meta = null, lastRev = null, toastTimer = null;

  const size = () => { ui.cols = Number(args.cols) || out.columns || 120; ui.rows = Number(args.rows) || out.rows || 40; };
  const frame = () => {
    size();
    ui.now = new Date().toISOString();
    // 선택은 순서가 아니라 항목을 따라간다: 보드가 바뀌어 앞에 끼어든 것이 있어도 고른 것이 그대로다
    const items = attentionItems(view || {});
    if (ui.selKey) { const i = items.findIndex((it) => itemKey(it) === ui.selKey); if (i >= 0) ui.sel = i; }
    ui.sel = Math.min(ui.sel, Math.max(0, items.length - 1));
    ui.selKey = itemKey(items[ui.sel]);
    const r = render(view, ui);
    meta = r.meta;
    // 선택과 scroll이 범위를 벗어나지 않게 한다
    for (const k of ['board', 'trail']) ui.scroll[k] = Math.min(ui.scroll[k], meta.max[k] ?? 0);
    if (meta.panels.length && !meta.panels.includes(ui.focus)) ui.focus = meta.panels[0];
    return r.lines;
  };
  const read = async () => {
    try {
      const v = await call('view', {});
      const changed = view && v.rev !== view.rev;
      view = v; lastRev = v.rev;
      ui.status = { ok: true, readAt: new Date().toISOString(), changedAt: changed ? new Date().toISOString() : ui.status.changedAt };
    } catch (e) {
      ui.status = { ...ui.status, ok: false, error: e.message };
    }
  };

  await read();
  if (args.once || !out.isTTY) { out.write(frame().join('\n') + '\n'); return; }

  const draw = () => out.write('\x1b[?2026h\x1b[H' + frame().join('\r\n') + '\x1b[?2026l');
  let closed = false;
  const close = (code = 0, err = null) => {
    if (closed) return;
    closed = true;
    try { process.stdin.setRawMode(false); } catch {}
    out.write('\x1b[?25h\x1b[?1049l');
    if (err) console.error(`koguma board: ${err.message}`);
    process.exit(code);
  };
  out.write('\x1b[?1049h\x1b[?25l\x1b[2J');
  process.on('SIGINT', () => close(0));
  process.on('SIGTERM', () => close(0));
  process.on('SIGHUP', () => close(0));
  process.on('uncaughtException', (e) => close(1, e));
  out.on('resize', () => { out.write('\x1b[2J'); draw(); });

  const toast = (t) => { ui.toast = t; clearTimeout(toastTimer); toastTimer = setTimeout(() => { ui.toast = null; draw(); }, 2000); };
  const move = (d) => {
    if (ui.focus === 'attn') { ui.sel = Math.min(Math.max(0, ui.sel + d), Math.max(0, meta.items.length - 1)); ui.selKey = null; }
    else ui.scroll[ui.focus] = Math.min(Math.max(0, ui.scroll[ui.focus] + d), meta.max[ui.focus] ?? 0);
  };
  const copy = () => {
    const it = meta.items[ui.sel];
    const cmd = it?.kind === 'open' ? it.o.return?.command : null;
    if (!cmd) return toast('돌아갈 명령이 없습니다');
    const p = spawn('pbcopy', { stdio: ['pipe', 'ignore', 'ignore'] });
    p.on('error', () => toast('복사하지 못했습니다'));
    p.stdin.end(cmd);
    toast(`복사: ${it.o.title}`);
  };

  process.stdin.setRawMode(true);
  process.stdin.resume();
  // 한 번에 여러 키가 들어올 수 있다(빠른 입력, 느린 연결): 키 단위로 나눠 차례로 처리한다
  process.stdin.on('data', async (buf) => {
    let any = false;
    for (const k of buf.toString().match(/\x1b\[[0-9;]*[A-Za-z~]|\x1bO.|[\s\S]/gu) || []) any = (await key(k)) || any;
    if (any) { draw(); draw(); }   // 두 번째는 범위를 맞춘 뒤의 값으로
  });
  const key = async (k) => {
    const page = Math.max(1, ui.rows - 8);
    if (k === 'q' || k === '\x03') return close(0);
    else if (k === '\t') ui.focus = meta.panels[(meta.panels.indexOf(ui.focus) + 1) % meta.panels.length];
    else if (k === '\x1b[Z') ui.focus = meta.panels[(meta.panels.indexOf(ui.focus) - 1 + meta.panels.length) % meta.panels.length];
    else if (k === '\x1b[A' || k === 'k') move(-1);
    else if (k === '\x1b[B' || k === 'j') move(1);
    else if (k === '\x1b[5~') move(-page);
    else if (k === '\x1b[6~' || k === ' ') move(page);
    else if (k === 'g') move(-1e9);
    else if (k === 'G') move(1e9);
    else if (k === 'c') copy();
    else if (k === 't') { if (meta.wide) return false; ui.narrowMain = ui.narrowMain === 'trail' ? 'board' : 'trail'; ui.focus = ui.narrowMain; }
    else if (k === 'r') { await read(); toast('새로 읽었습니다'); }
    else return false;
    return true;
  };

  let busy = false;
  const sync = async (force) => {
    if (busy) return;
    busy = true;
    try {
      let r = null;
      try { r = rev(openBoard()); } catch {}
      if (force || r === null || r !== lastRev) { await read(); draw(); }
    } finally { busy = false; }
  };
  setInterval(() => sync(false), REV_MS);
  setInterval(() => sync(true), REREAD_MS);
  setInterval(draw, TICK_MS);
  draw();
}
