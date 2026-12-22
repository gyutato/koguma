// koguma spec sim의 화면: 출발점 전부를 일으킬 수 있는가, key만으로 scenario를 끝까지 따라가는가, 맹점이 보이는가, 어느 크기에서도 안 깨지는가.
import '../../src/tui/env.ts';
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { render } from 'ink-testing-library';
import type { Gap } from '../../src/spec/check.ts';
import { gapsInThread } from '../../src/spec/gaps.ts';
import { loadSpec, parseScenario } from '../../src/spec/load.ts';
import { World } from '../../src/spec/world.ts';
import { Sim } from '../../src/tui/sim/app.tsx';
import { commandForm, initialUi, itemsOf, PANES, settle, snapshot, submit, triggerForm } from '../../src/tui/sim/model.ts';
import { lastSession, renderSim } from '../../src/tui/sim/run.tsx';
import { makeTheme } from '../../src/tui/theme.ts';
import { bareGlyphs, foreignEscapes, lines, strip, widthOf } from './ansi.ts';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'spec', 'scenarios');
const spec = loadSpec(), dark = makeTheme('dark');
const scenario = (name: string) => parseScenario(readFileSync(join(DIR, `${name}.yaml`), 'utf8')).steps;
let gaps: Gap[] = [];
before(async () => { gaps = await gapsInThread(true); });

const UP = '\u001b[A', DOWN = '\u001b[B', RIGHT = '\u001b[C', ENTER = '\r', ESC = '\u001b';

function mount(world = new World(spec), columns = 120, rows = 40) {
  const files = new Map<string, string>();
  const r = render(createElement(Sim, { world, theme: dark, session: lastSession(world), gaps: async () => gaps, write: (f, t) => { if (files.has(f)) throw new Error('이미 있다'); files.set(f, t); }, size: { columns, rows } }));
  const frame = () => strip(r.lastFrame() ?? '');
  /** 키를 하나씩 넣고 화면이 따라올 때까지 기다린다 */
  const press = async (...keys: string[]) => { for (const k of keys) { r.stdin.write(k); await delay(k === ESC ? 60 : 12); } await delay(20); };
  const selected = () => lines(frame()).find((l) => /^ ▶ /.test(l))?.replace(/│.*$/, '').trim() ?? '';
  /** 목록에서 글이 들어간 줄까지 내려간다 */
  const pick = async (text: string) => {
    await press('g');
    for (let i = 0; i < 150; i++) { if (selected().replace(/^▶ (× )?/, '').startsWith(text)) return; await press(DOWN); }
    assert.fail(`목록에 없다: ${text}\n${frame()}`);
  };
  /** 지금 칸에서 label까지 옮겨 값을 적는다 */
  const type = async (label: string, value: string) => {
    for (let i = 0; i < 12 && !selected().startsWith(`▶ ${label}`); i++) await press(DOWN);
    assert.ok(selected().startsWith(`▶ ${label}`), `칸이 없다: ${label}\n${frame()}`);
    await press(value);
  };
  return { ...r, world, files, frame, press, pick, type, selected };
}

test('명세의 trigger 전부가 목록에 있고, 기본값으로 일으켜진다', async () => {
  const world = new World(spec);
  await world.play(scenario('first-bind'));
  const listed = itemsOf(world, 'A', gaps).flatMap((i) => (i.kind === 'trigger' ? [i.name] : []));
  assert.deepEqual(listed, Object.keys(spec.triggers ?? {}));
  for (const name of listed) {
    if (spec.triggers?.[name]?.direct) continue;
    const r = submit(triggerForm(world, 'A', name));
    assert.ok(typeof r !== 'string' && 'move' in r, `${name}: ${String(r)}`);
    const report = await world.step(r.move);
    assert.ok(report.results.every((x) => x.error === undefined), `${name}: ${JSON.stringify(report.results)}`);
    assert.ok(report.notes.every((n) => !n.includes('실패')), `${name}: ${report.notes.join()}`);
  }
  world.close();
});

test('화면에서 enter로 trigger를 하나씩 일으킨다', async () => {
  const app = mount();
  await app.pick('session_start');
  await app.press(ENTER, ENTER);
  for (const [name, t] of Object.entries(spec.triggers ?? {})) {
    const n = app.world.moves.length;
    await app.pick(name);
    await app.press(ENTER);
    if (t.direct) { assert.match(app.selected(), /^▶ hook prompt/); continue; }
    if (app.world.moves.length === n) await app.press(ENTER);
    await delay(40);
    assert.equal(app.world.moves.length, n + 1, `${name}\n${app.frame()}`);
    assert.equal(app.world.moves.at(-1)?.on, name);
  }
  app.unmount();
});

test('명세의 op와 선택지의 꼴 전부를 명령 줄로 채울 수 있다', async () => {
  const world = new World(spec);
  await world.play(scenario('sort'));
  await world.play([{ after: 0, op: 'dump add 글' }, { after: 0, op: 'propose 새것' }]);
  const forms = [...Object.entries(spec.ops ?? {}).flatMap(([op, d]) => d.forms.map((f) => `${op.replace('.', ' ')} ${f}`.trim())), ...Object.values(spec.flows ?? {}).flat().flatMap((s) => s.options ?? []).filter((o) => o !== 'none')];
  for (const f of forms) {
    const r = submit(commandForm(world, 'A', f, 'x'));
    assert.ok(typeof r !== 'string' && 'move' in r && !/<|\[/.test(r.move.op ?? '<'), `${f}: ${JSON.stringify(r)}`);
  }
  world.close();
});

test('first-bind를 key만으로 끝까지 따라가고 저장하면, 파일의 scenario와 같은 상태가 된다', async () => {
  const app = mount();
  const direct = async (form: string, ...fields: [string, string][]) => {
    await app.pick(form);
    await app.press(ENTER);
    for (const [l, v] of fields) await app.type(l, v);
    await app.press(ENTER);
  };
  await direct('epic add', ['--project', 'rest-api'], ['--title', '코드베이스 개선'], ['--done-when', '구조 문서가 있다']);
  await direct('task add', ['--title', 'trace 추적']);
  await direct('session_start');
  await app.press('m');
  await direct('user_prompt', ['<입력>', 'trace 추적을 이어서 하자']);
  assert.match(app.frame(), /세션 A의 선택: agent가 고른다/);
  await direct('session bind --session <S> --task');
  await app.press('m', 'm', 'm', 'm', 'm');
  await direct('response_end', ['<마지막 응답>', '요청의 경로를 절반까지 따라갔습니다.']);
  await app.press('m');
  await direct('user_prompt', ['<입력>', '계속하자']);
  const want = new World(spec);
  await want.play(scenario('first-bind'));
  assert.deepEqual(app.world.tables(), want.tables(), app.world.moves.map((m) => JSON.stringify(m)).join('\n'));

  await app.press('w', ENTER);
  const [saved] = app.files.values(), again = new World(spec);
  await again.play(parseScenario(saved ?? '').steps);
  assert.deepEqual(again.tables(), want.tables());

  const n = app.world.moves.length;
  await app.press('u');
  await delay(60);
  assert.equal(app.world.moves.length, n - 1);
  await app.press('U');
  await delay(60);
  assert.deepEqual(app.world.tables(), want.tables());
  await app.press('r');
  await delay(60);
  assert.equal(app.world.moves.length, 0);
  app.unmount(); want.close(); again.close();
});

test('정리 대화가 된 세션의 입력에는 문맥이 없어 그 입력의 선택지는 고를 수 없고, 정리 대화가 연 연결의 선택은 남아 있다', async () => {
  const world = new World(spec);
  await world.play(scenario('unrelated-grows').slice(0, 3));
  const app = mount(world, 120, 50);
  await app.pick('user_prompt'); await app.press(ENTER, ENTER);
  assert.match(app.frame(), /hook prompt이\(가\) agent에게 넘긴 글/);
  await app.pick('sort_prompt'); await app.press(ENTER, ENTER);
  await app.pick('user_prompt'); await app.press(ENTER, ENTER);
  assert.match(app.frame(), /hook이 agent에게 넘긴 글: 없음/);
  assert.match(app.frame(), /고를 수 없다/);
  assert.match(app.frame(), /session\.kind = tidy/);
  const n = world.moves.length;
  await app.pick('session bind --session <S> --task'); await app.press(ENTER);
  assert.match(app.frame(), /고를 수 없다: 이번에/);
  assert.equal(world.moves.length, n, '고를 수 없는 것은 일으켜지지 않는다');
  const items = itemsOf(world, 'A', gaps);
  const binds = (by: string) => items.flatMap((i) => (i.kind === 'option' && i.by === by && i.form.startsWith('session bind --session <S> --task') ? [i.blocked !== null] : []));
  assert.deepEqual(binds('user_prompt'), [true]);
  assert.deepEqual(binds('sort_prompt'), [false]);
  assert.ok(items.some((i) => i.kind === 'direct' && i.form.startsWith('session bind --session <S> --task')));
  app.unmount();
});

test('오류를 낸 자리가 읽는 column의 맹점이 까닭으로 보인다', async () => {
  const world = new World(spec);
  await world.step({ after: 0, op: 'settings set 없는것 1', by: 'manual' });
  const out = strip(renderSim(world, 'A', gaps, dark, 80, 24, 'report'));
  assert.match(out, /invalid[\s\S]*settings\.key/);
  assert.doesNotMatch(out, /epic\.drop/, 'op는 column의 맹점이 아니다');
  world.close();
});

test('새 세션의 칸은 아직 아무 일도 없던 지금 세션과도 겹치지 않는다', () => {
  const world = new World(spec), name = Object.keys(spec.triggers ?? {}).find((t) => triggerForm(world, 'A', t).fields.some((f) => f.label === `<${spec.sim?.fresh}>`));
  assert.ok(name);
  assert.deepEqual(triggerForm(world, 'A', name).fields.slice(0, 2).map((f) => f.value), ['A', 'B']);
  world.close();
});

test('칸에서 후보를 돌리고, 지우고, esc로 그만둔다', async () => {
  const app = mount();
  await app.pick('session_start'); await app.press(ENTER);
  await app.press(DOWN, RIGHT);
  assert.match(app.selected(), /resume/);
  await app.press('x', 'y', '\u007f');
  assert.match(app.selected(), /<시작한 방식> +x_/);
  await app.press(UP, ESC);
  assert.equal(app.world.moves.length, 0);
  assert.match(app.selected(), /session_start/);
  await app.press('n');
  assert.match(app.frame(), /세션 B/);
  app.unmount();
});

test('어느 크기, pane, theme에서도 폭과 높이를 넘지 않는다', async () => {
  for (const file of ['', ...readdirSync(DIR).map((f) => f.replace('.yaml', ''))]) {
    const world = new World(spec);
    if (file) await world.play(scenario(file));
    const session = lastSession(world), s = snapshot(world, session, gaps);
    assert.notEqual(s.items[settle(s.items, initialUi(session).sel)]?.kind, 'head');
    for (const [c, r] of [[60, 12], [80, 24], [100, 30], [120, 40], [160, 40], [200, 50], [40, 10]] as const) for (const pane of PANES) for (const theme of [dark, makeTheme('terminal')]) {
      const out = renderSim(world, session, gaps, theme, c, r, pane), ls = lines(out), what = `${file} ${c}x${r} ${pane}`;
      assert.ok(ls.length <= r, `${what}: 높이 ${ls.length}`);
      for (const l of ls) assert.ok(widthOf(l) <= c, `${what}: 폭 ${widthOf(l)}: ${strip(l)}`);
      assert.deepEqual(foreignEscapes(out), [], what);
      if (theme === dark) assert.deepEqual(bareGlyphs(out), [], what);
      if (c >= 60) { assert.equal(ls.length, r, what); assert.doesNotMatch(strip(out), /…/, `${what}: 잘린 글`); }
    }
    world.close();
  }
});
