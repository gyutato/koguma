// 살아 있는 화면(App)을 ink-testing-library로: 한 덩어리 키, 영역 전환, 좁은 화면의 t, 복사, 갱신, 닿지 못함, q.
import '../../src/tui/env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createElement } from 'react';
import { render } from 'ink-testing-library';
import { App, firstRead, type AppProps } from '../../src/tui/app.tsx';
import { fixture } from '../../src/tui/dev/fixtures.ts';
import type { Source } from '../../src/tui/source.ts';
import { makeTheme } from '../../src/tui/theme.ts';
import type { View } from '../../src/tui/view.ts';
import { cells, lines, strip } from './ansi.ts';

const NOW = new Date('2026-12-18T07:10:00.000Z');
const dark = makeTheme('dark');

/** rev와 view를 바꿀 수 있는 source. fail이면 reject. */
function mutable(v: View) {
  const st = { rev: 1, view: v, fail: false, reads: 0 };
  const source: Source = {
    rev: async () => { if (st.fail) throw new Error('잠김'); return st.rev; },
    view: async () => { if (st.fail) throw new Error('잠김'); st.reads++; return st.view; },
  };
  return { st, source };
}

async function mount(source: Source, extra: Partial<AppProps> = {}, cols = 120, rows = 40) {
  let t = NOW.getTime();
  const props: AppProps = {
    source, first: await firstRead(source), theme: dark, size: { columns: cols, rows }, clock: () => new Date(t),
    revMs: 0, rereadMs: 0, tickMs: 0, toastMs: 60, ...extra,
  };
  const r = render(createElement(App, props));
  const frame = () => strip(r.lastFrame() ?? '');
  const raw = () => r.lastFrame() ?? '';
  return { ...r, frame, raw, advance: (ms: number) => { t += ms; } };
}

const tick = () => delay(30);
/** 고른 항목의 줄(▶는 여백 한 칸 뒤 맨 앞. TRAIL의 ▶ start와 가른다)의 왼쪽 글 */
const selected = (frame: string) => lines(frame).find((l) => /^ ▶ /.test(l))?.replace(/│.*$/, '').trim() ?? '';
/** 밝은 띠(selBg) 위의 글 가운데 고른 줄이 아닌 것: focus된 구역 머리 띠의 이름 */
const focusLabel = (raw: string) => lines(raw).flatMap((l) => {
  const runs = cells(l).map((c) => (c.bg === 'rgb(208,208,208)' ? c.ch : '\n')).join('').split('\n').filter((r) => r.trim() && !r.includes('▶'));
  return runs.map((r) => r.trim().split(/ {2,}/)[0] ?? '');
});

test('한 덩어리로 온 글자 키와 화살표를 모두 차례로 처리한다', async () => {
  const { source } = mutable(fixture('many', NOW));
  const app = await mount(source);
  assert.match(selected(app.frame()), /^▶ +15m/);
  app.stdin.write('jjj');
  await tick();
  assert.match(selected(app.frame()), /^▶ +2h/, '세 칸 아래(15m, 1h, 1h, 2h 순)');
  app.stdin.write('\u001b[B\u001b[B');
  await tick();
  const s1 = selected(app.frame());
  app.stdin.write('k');
  await tick();
  assert.notEqual(selected(app.frame()), s1);
  app.stdin.write('G');
  await tick();
  assert.match(selected(app.frame()), /새로 온 사람 안내 문서/, 'G는 마지막 항목');
  app.stdin.write('g');
  await tick();
  assert.match(selected(app.frame()), /^▶ +15m/);
  app.unmount();
});

test('tab과 shift+tab으로 영역을 돌고, focus된 영역의 이름표만 반전된다', async () => {
  const { source } = mutable(fixture('typical', NOW));
  const app = await mount(source);
  assert.deepEqual(focusLabel(app.raw()), ['LEFT OPEN']);
  app.stdin.write('\t');
  await tick();
  assert.deepEqual(focusLabel(app.raw()), ['DOING']);
  app.stdin.write('\t');
  await tick();
  assert.deepEqual(focusLabel(app.raw()), ['TRAIL']);
  app.stdin.write('\u001b[Z');
  await tick();
  assert.deepEqual(focusLabel(app.raw()), ['DOING']);
  app.unmount();
  // BOARD는 줄 단위로 scroll(120x40에서는 보드가 다 들어가므로 낮은 화면에서)
  const low = await mount(source, {}, 120, 24);
  low.stdin.write('\tjj');
  await tick();
  assert.deepEqual(focusLabel(low.raw()), ['DOING']);
  assert.match(low.frame(), /↑ 2줄 위/);
  low.unmount();
});

test('좁은 화면: t로 TRAIL과 왼쪽 줄기를 바꿔 본다', async () => {
  const { source } = mutable(fixture('typical', NOW));
  const app = await mount(source, {}, 80, 30);
  assert.doesNotMatch(app.frame(), /TRAIL {2}최근 전환/);
  app.stdin.write('t');
  await tick();
  assert.match(app.frame(), /TRAIL {2}최근 전환/);
  assert.doesNotMatch(app.frame(), /LEFT OPEN/);
  assert.deepEqual(focusLabel(app.raw()), ['TRAIL']);
  app.stdin.write('t');
  await tick();
  assert.match(app.frame(), /LEFT OPEN/);
  app.unmount();
});

test('c: 고른 하다 만 task의 돌아갈 명령을 복사하고 꼬리 줄에 잠깐 알린다', async () => {
  const v = fixture('typical', NOW);
  const { source } = mutable(v);
  const copied: string[] = [];
  const app = await mount(source, { copy: async (t) => { copied.push(t); } });
  app.stdin.write('jc');   // 두 번째 하다 만 task를 고르고 복사(한 덩어리)
  await tick();
  assert.deepEqual(copied, [v.left_open[1]!.return!.command]);
  assert.match(lines(app.frame()).at(-1)!, /돌아갈 명령을 복사했습니다/);
  await delay(100);
  assert.doesNotMatch(lines(app.frame()).at(-1)!, /복사했습니다/, 'toast는 잠시 뒤 사라진다');
  app.stdin.write('Gc');   // 제안에는 돌아갈 명령이 없다
  await tick();
  assert.equal(copied.length, 1);
  assert.match(lines(app.frame()).at(-1)!, /돌아갈 명령이 없습니다/);
  app.unmount();
});

test('c: 복사가 실패하면 그렇게 알린다', async () => {
  const { source } = mutable(fixture('typical', NOW));
  const app = await mount(source, { copy: async () => { throw new Error('없음'); } });
  app.stdin.write('c');
  await tick();
  assert.match(lines(app.frame()).at(-1)!, /복사하지 못했습니다/);
  app.unmount();
});

test('rev가 바뀌면 다시 읽고 ↻ 갱신됨을 보인다. 선택은 항목을 따라간다', async () => {
  const v = fixture('typical', NOW);
  const { st, source } = mutable(v);
  const app = await mount(source, { revMs: 10 });
  app.stdin.write('j');
  await tick();
  assert.match(selected(app.frame()), /물 주기 알림 설정/);
  assert.match(lines(app.frame())[0]!, /● LIVE/);
  // 앞에 하다 만 task가 하나 끼어든다
  const v2 = structuredClone(v);
  v2.left_open.unshift({ ...v.left_open[0]!, task_id: 't99', title: '끼어든 일' });
  st.view = v2;
  st.rev = 2;
  await delay(60);
  assert.match(app.frame(), /끼어든 일/);
  // 하다 만 task가 셋이면 왼쪽이 rail에 다 들어가지 않아 band 배치가 되고, 자리 열이 좁아져 제목 끝이 잘린다
  assert.match(selected(app.frame()), /garden \/ 물 주기/, '같은 항목이 골라져 있다');
  assert.match(lines(app.frame())[0]!, /↻ 갱신됨/);
  // 고른 항목이 사라지면 같은 자리의 항목으로
  const v3 = structuredClone(v2);
  v3.left_open = v3.left_open.filter((o) => o.task_id !== 't7');
  st.view = v3;
  st.rev = 3;
  await delay(60);
  assert.match(selected(app.frame()), /사진 정리 스크립트/);
  app.unmount();
});

test('rev가 그대로면 다시 읽지 않고, 5초 주기 읽기(rereadMs)는 바뀌지 않아도 읽는다', async () => {
  const { st, source } = mutable(fixture('typical', NOW));
  const app = await mount(source, { revMs: 10 });
  const before = st.reads;
  await delay(60);
  assert.equal(st.reads, before);
  app.unmount();
  const app2 = await mount(source, { rereadMs: 15 });
  const b2 = st.reads;
  await delay(70);
  assert.ok(st.reads >= b2 + 2);
  assert.match(lines(app2.frame())[0]!, /● LIVE/, '내용이 같으면 갱신됨을 보이지 않는다');
  app2.unmount();
});

test('가만히 있으면 다시 그리지 않는다: 같은 분 안의 시계와 같은 내용의 다시 읽기는 frame을 만들지 않고, 분이 바뀌면 그린다', async () => {
  const { st, source } = mutable(fixture('typical', NOW));
  source.view = async () => { st.reads++; return { ...structuredClone(st.view), generated_at: `읽을 때마다 다름 ${st.reads}` }; };
  const app = await mount(source, { tickMs: 5, rereadMs: 10 });
  await tick();
  const n = app.frames.length, reads = st.reads;
  app.advance(59_000);
  await delay(80);
  assert.ok(st.reads >= reads + 2, '다시 읽기는 돌았다');
  assert.equal(app.frames.length, n, '같은 분, 같은 내용');
  assert.match(selected(app.frame()), /^▶ +12m/);
  app.advance(1_000);
  await delay(80);
  assert.equal(app.frames.length, n + 1, '분이 바뀌면 한 번');
  assert.match(selected(app.frame()), /^▶ +13m/);
  // rev가 그대로여도 내용이 달라졌으면(시간이 지나 오래 내려놓음이 되는 것 등) 그린다
  st.view = { ...st.view, left_open: st.view.left_open.slice(1) };
  await delay(80);
  assert.match(selected(app.frame()), /물 주기 알림 설정/);
  app.unmount();
});

test('닿지 못하는 동안에도 주기마다 다시 그리지 않는다', async () => {
  const { st, source } = mutable(fixture('typical', NOW));
  const app = await mount(source, { revMs: 5 });
  st.fail = true;
  await delay(50);
  const n = app.frames.length;
  await delay(50);
  assert.equal(app.frames.length, n);
  app.unmount();
});

test('↻ 갱신됨은 2초 뒤에 꺼진다(분이 바뀌지 않아도)', async () => {
  const { st, source } = mutable(fixture('typical', NOW));
  const t0 = performance.now();
  const app = await mount(source, { revMs: 10, tickMs: 10, clock: () => new Date(NOW.getTime() + performance.now() - t0) });
  st.rev = 2;
  await delay(100);
  assert.match(lines(app.frame())[0]!, /↻ 갱신됨/);
  await delay(2200);
  assert.match(lines(app.frame())[0]!, /● LIVE/);
  app.unmount();
});

test('읽지 못하면 마지막 내용을 두고 ✕ 닿지 못함, 다시 닿으면 LIVE', async () => {
  const { st, source } = mutable(fixture('typical', NOW));
  const app = await mount(source, { revMs: 10 });
  st.fail = true;
  await delay(50);
  assert.match(lines(app.frame())[0]!, /✕ 닿지 못함/);
  assert.match(app.frame(), /용어집 초안/, '마지막 내용은 그대로');
  st.fail = false;
  await delay(50);
  assert.doesNotMatch(lines(app.frame())[0]!, /닿지 못함/);
  app.unmount();
});

test('처음부터 읽지 못해도 그린다', async () => {
  const source: Source = { rev: async () => { throw new Error('x'); }, view: async () => { throw new Error('x'); } };
  const app = await mount(source);
  assert.match(app.frame(), /보드를 읽지 못했습니다/);
  assert.match(lines(app.frame())[0]!, /✕ 닿지 못함/);
  app.stdin.write('jjj\t\tc');
  await tick();
  assert.match(lines(app.frame()).at(-1)!, /돌아갈 명령이 없습니다/);
  app.unmount();
});

test('r은 바로 다시 읽고, q는 나간다(그 뒤의 키는 받지 않는다)', async () => {
  const { st, source } = mutable(fixture('typical', NOW));
  const app = await mount(source);
  const before = st.reads;
  app.stdin.write('r');
  await tick();
  assert.equal(st.reads, before + 1);
  assert.match(lines(app.frame()).at(-1)!, /새로 읽었습니다/);
  app.stdin.write('qj');
  await tick();
  const n = app.frames.length;   // 나가며 ink가 마지막 frame을 쓴다
  app.stdin.write('jjj');
  await tick();
  assert.equal(app.frames.length, n, 'q 뒤의 키는 받지 않는다');
});

test('읽기는 겹치지 않는다: 앞의 읽기가 끝나지 않았으면 이번 주기는 건너뛴다', async () => {
  let rev = 1, inFlight = 0, most = 0, views = 0;
  const v = fixture('typical', NOW);
  const source: Source = {
    rev: async () => rev,
    view: async () => {
      inFlight++; most = Math.max(most, inFlight); views++;
      await delay(40);
      inFlight--;
      return v;
    },
  };
  const app = await mount(source, { revMs: 5 });
  rev = 2;
  await delay(120);
  assert.equal(most, 1, '동시에 둘 이상 읽지 않는다');
  assert.ok(views >= 2 && views <= 4, `읽은 수 ${views}`);
  app.unmount();
});
