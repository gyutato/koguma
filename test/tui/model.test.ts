// 상태와 키: 한 덩어리 키, 영역 전환, 선택이 항목을 따라감, scroll 범위, 창 계산. 그리고 자료의 경계(fileSource).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture } from '../../src/tui/dev/fixtures.ts';
import { ensureVisible, layout, maxTop, win, type Frame } from '../../src/tui/layout.ts';
import { attnKeys, initialUi, keysOf, onView, resolveSel, step, type KeyName, type UiState } from '../../src/tui/model.ts';
import { fileSource } from '../../src/tui/source.ts';
import type { View } from '../../src/tui/view.ts';

const NOW = new Date('2026-12-18T07:10:00.000Z');
const NOKEY = {};

test('keysOf: 일반 글자는 덩어리째 와도 글자마다, escape 키는 하나씩', () => {
  assert.deepEqual(keysOf('jjj', NOKEY), ['down', 'down', 'down']);
  assert.deepEqual(keysOf('jkGgq', NOKEY), ['down', 'up', 'bottom', 'top', 'quit']);
  assert.deepEqual(keysOf('jkxGgq', NOKEY), [], '키가 아닌 글자가 섞인 덩어리는 버린다');
  assert.deepEqual(keysOf('11;rgb:ffff/ffff/ffff\u0007', NOKEY), [], 'terminal이 늦게 보낸 OSC 11의 답');
  assert.deepEqual(keysOf('great job', NOKEY), [], '붙여 넣은 글');
  assert.deepEqual(keysOf('x', NOKEY), []);
  assert.deepEqual(keysOf('j\tj', NOKEY), ['down', 'tab', 'down'], '덩어리 안의 tab');
  assert.deepEqual(keysOf('', { tab: true }), ['tab']);
  assert.deepEqual(keysOf('', { tab: true, shift: true }), ['btab']);
  assert.deepEqual(keysOf('', { downArrow: true }), ['down']);
  assert.deepEqual(keysOf('', { upArrow: true }), ['up']);
  assert.deepEqual(keysOf('', { pageDown: true }), ['pgdn']);
  assert.deepEqual(keysOf('', { pageUp: true }), ['pgup']);
  assert.deepEqual(keysOf('  ', NOKEY), ['pgdn', 'pgdn']);
  assert.deepEqual(keysOf('ctr', NOKEY), ['copy', 'trail', 'reread']);
  assert.deepEqual(keysOf('ㅓ', NOKEY), [], '한글 자판의 글자는 키가 아니다');
});

const frame = (v: View | null, ui: UiState, cols = 120, rows = 40): Frame => ({ view: v, ui, cols, rows, now: NOW, status: { ok: true, changedAt: null }, toast: null });

/** 키를 차례로 처리한다(app.tsx와 같은 방법: 키마다 그 상태의 화면 값을 본다). */
function press(v: View, ui: UiState, keys: KeyName[], cols = 120, rows = 40): UiState {
  for (const k of keys) ui = step(ui, k, layout(frame(v, ui, cols, rows)).metrics).ui;
  return ui;
}

test('tab과 shift+tab은 넓은 화면에서 셋, 좁은 화면에서 둘을 돈다', () => {
  const v = fixture('typical', NOW);
  const ui0 = onView(initialUi(), v);
  assert.equal(press(v, ui0, ['tab']).focus, 'board');
  assert.equal(press(v, ui0, ['tab', 'tab']).focus, 'trail');
  assert.equal(press(v, ui0, ['tab', 'tab', 'tab']).focus, 'attn');
  assert.equal(press(v, ui0, ['btab']).focus, 'trail');
  assert.equal(press(v, ui0, ['tab', 'tab'], 80).focus, 'attn', '80칸에는 TRAIL이 없다');
  // 넓은 화면에서 TRAIL에 있다가 좁아지면 첫 영역으로
  const onTrail = press(v, ui0, ['btab']);
  assert.equal(layout(frame(v, onTrail, 80)).metrics.focus, 'attn');
});

test('좁은 화면의 t: TRAIL과 왼쪽 줄기를 바꾸고 focus도 옮긴다. 넓으면 아무 일도 없다', () => {
  const v = fixture('typical', NOW);
  const ui0 = onView(initialUi(), v);
  const t1 = press(v, ui0, ['trail'], 80);
  assert.equal(t1.narrow, 'trail');
  assert.equal(t1.focus, 'trail');
  assert.deepEqual(layout(frame(v, t1, 80)).metrics.regions, ['trail']);
  assert.equal(press(v, t1, ['tab'], 80).focus, 'trail');
  const t2 = press(v, t1, ['trail'], 80);
  assert.equal(t2.narrow, 'stem');
  assert.equal(t2.focus, 'attn');
  assert.deepEqual(press(v, ui0, ['trail'], 120), { ...ui0, top: { attn: 0, board: 0, trail: 0 } });
});

test('정리할 것은 항목 단위로 움직이고 끝에서 멈춘다', () => {
  const v = fixture('many', NOW);   // 하다 만 5, stale 1, 제안 6
  const keys = attnKeys(v);
  assert.equal(keys.length, 12);
  const ui0 = onView(initialUi(), v);
  assert.equal(ui0.selKey, keys[0]);
  assert.equal(press(v, ui0, ['down', 'down', 'down']).selKey, keys[3]);
  assert.equal(press(v, ui0, ['up']).selKey, keys[0]);
  assert.equal(press(v, ui0, ['bottom']).selKey, keys[11]);
  assert.equal(press(v, ui0, ['bottom', 'top']).selKey, keys[0]);
  assert.equal(press(v, ui0, Array<KeyName>(30).fill('down')).selKey, keys[11]);
});

test('고른 항목은 늘 정리할 것 영역 안에 보인다(scroll이 따라간다)', () => {
  const v = fixture('many', NOW);
  let ui = onView(initialUi(), v);
  for (let i = 0; i < 12; i++) {
    const { screen } = layout(frame(v, ui, 120, 30));
    assert.equal(screen.kind, 'board');
    if (screen.kind !== 'board') return;
    // 화면의 글: 칸마다 왼쪽과 오른쪽 조각
    const text = screen.lines.map((l) => l.map((c) => [...c.left, ...(c.right ?? [])].map((x) => x.t).join('')).join('')).join('\n');
    assert.match(text, /▶/, `${i}번째 항목이 보인다`);
    ui = press(v, ui, ['down'], 120, 30);
  }
  // 위로 돌아오면 다시 보인다
  ui = press(v, ui, ['top'], 120, 30);
  const { metrics } = layout(frame(v, ui, 120, 30));
  assert.equal(metrics.top.attn, 0);
});

test('BOARD와 TRAIL은 줄 단위로 scroll하고 범위를 넘지 않는다', () => {
  const v = fixture('many', NOW);
  const ui0 = { ...onView(initialUi(), v), focus: 'board' as const };
  const m0 = layout(frame(v, ui0, 120, 30)).metrics;
  assert.ok(m0.max.board > 0);
  assert.equal(press(v, ui0, ['down', 'down'], 120, 30).top.board, 2);
  assert.equal(press(v, ui0, ['bottom'], 120, 30).top.board, m0.max.board);
  assert.equal(press(v, ui0, ['bottom', 'up'], 120, 30).top.board, m0.max.board - 1);
  assert.equal(press(v, ui0, ['pgdn'], 120, 30).top.board, m0.page.board);
  assert.equal(press(v, ui0, ['up'], 120, 30).top.board, 0);
  // 저장된 값이 범위를 넘어 있어도 화면에 보이던 자리에서 움직인다
  const far = { ...ui0, top: { attn: 0, board: 9999, trail: 0 } };
  assert.equal(press(v, far, ['up'], 120, 30).top.board, m0.max.board - 1);
  const tr = { ...ui0, focus: 'trail' as const };
  assert.equal(press(v, tr, ['bottom'], 120, 30).top.trail, layout(frame(v, tr, 120, 30)).metrics.max.trail);
});

test('선택은 순서가 아니라 항목을 따라간다: 앞에 끼어들어도, 사라지면 같은 자리로', () => {
  const v = fixture('typical', NOW);
  let ui = onView(initialUi(), v);
  ui = press(v, ui, ['down']);   // 두 번째 하다 만 task(t7)
  assert.equal(ui.selKey, 'open:t7');
  // 앞에 하나가 끼어든다
  const v2 = structuredClone(v);
  v2.left_open.unshift({ ...v.left_open[0]!, task_id: 't99', title: '새로 하다 만 일' });
  ui = onView(ui, v2);
  assert.equal(ui.selKey, 'open:t7');
  assert.equal(ui.selIndex, 2);
  // 고른 것이 사라진다: 같은 자리(2)의 항목, 즉 제안으로
  const v3 = structuredClone(v2);
  v3.left_open = v3.left_open.filter((o) => o.task_id !== 't7');
  ui = onView(ui, v3);
  assert.equal(ui.selKey, 'prop:r1');
  assert.equal(ui.selIndex, 2);
  // 끝을 넘으면 마지막, 모두 사라지면 없음
  assert.deepEqual(resolveSel(['a', 'b'], 'zz', 5), { selKey: 'b', selIndex: 1 });
  assert.deepEqual(resolveSel([], 'a', 0), { selKey: null, selIndex: 0 });
  // layout도 같은 규칙으로 고른다(저장된 상태가 낡았어도)
  const m = layout(frame(v3, { ...initialUi(), selKey: 'open:t7', selIndex: 1 })).metrics;
  assert.equal(m.selKey, 'open:t4');
});

test('c는 고른 하다 만 task의 돌아갈 명령을 가리킨다', () => {
  const v = fixture('typical', NOW);
  const ui = onView(initialUi(), v);
  const m = layout(frame(v, ui)).metrics;
  assert.deepEqual(m.copy, { command: v.left_open[0]!.return!.command, title: '용어집 초안' });
  assert.equal(step(ui, 'copy', m).effect, 'copy');
  const onProp = press(v, ui, ['bottom']);
  assert.equal(layout(frame(v, onProp)).metrics.copy, null, '제안에는 돌아갈 명령이 없다');
  assert.equal(step(ui, 'quit', m).effect, 'quit');
  assert.equal(step(ui, 'reread', m).effect, 'reread');
});

test('창: 위로 넘치면 첫 줄, 아래가 남으면 마지막 줄을 안내에 쓴다', () => {
  assert.deepEqual(win(5, 10, 3), { top: 0, start: 0, end: 5, up: 0, down: 0 });
  assert.deepEqual(win(20, 5, 0), { top: 0, start: 0, end: 4, up: 0, down: 1 });
  assert.deepEqual(win(20, 5, 3), { top: 3, start: 3, end: 6, up: 1, down: 1 });
  assert.equal(maxTop(20, 5), 16);
  assert.deepEqual(win(20, 5, 99), { top: 16, start: 16, end: 20, up: 1, down: 0 });
  assert.deepEqual(win(20, 1, 3), { top: 3, start: 3, end: 4, up: 0, down: 0 }, '한 줄 창은 내용만');
  assert.deepEqual(win(20, 2, 3), { top: 3, start: 3, end: 4, up: 0, down: 1 }, '두 줄 창은 위 안내를 버린다');
  assert.deepEqual(win(20, 0, 3), { top: 0, start: 0, end: 0, up: 0, down: 0 });
  // 덩어리 [s, e)가 보이게
  assert.equal(ensureVisible(30, 6, 0, 10, 13), 9);
  assert.equal(ensureVisible(30, 6, 9, 10, 13), 9, '이미 보이면 그대로');
  assert.equal(ensureVisible(30, 6, 9, 2, 4), 2, '위로 가면 그 시작으로');
  assert.equal(ensureVisible(30, 6, 0, 10, 25), 10, '창보다 크면 시작을 보인다');
  assert.equal(ensureVisible(30, 6, 0, 0, 3), 0);
});

test('fileSource: 파일이 바뀌면 rev가 오르고, 없거나 깨졌으면 reject', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'koguma-tui-'));
  try {
    const p = join(dir, 'view.json');
    writeFileSync(p, JSON.stringify(fixture('empty', NOW)));
    const src = fileSource(p);
    const r1 = await src.rev();
    assert.equal(await src.rev(), r1, '바뀌지 않으면 같다');
    assert.equal((await src.view()).n.total, 0);
    writeFileSync(p, JSON.stringify(fixture('typical', NOW)));
    utimesSync(p, new Date(), new Date(Date.now() + 5000));
    const r2 = await src.rev();
    assert.ok(r2 > r1);
    assert.equal((await src.view()).n.total, 3);
    writeFileSync(p, '{ 깨진');
    await assert.rejects(src.view());
    unlinkSync(p);
    await assert.rejects(src.rev());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
