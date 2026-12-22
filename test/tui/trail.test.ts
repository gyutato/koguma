// TRAIL의 그림(src/tui/trail.ts): 네모의 수, lane의 수, 맨 위 숫자가 기록과 맞는가. 시각은 모두 이 머신의 시간으로 짓는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { width } from '../../src/tui/text.ts';
import { projectRoles, readTrail, trailLines } from '../../src/tui/trail.ts';
import type { TrailItem, TrailPlace } from '../../src/tui/view.ts';

const at = (h: number, m = 0, day = 22) => new Date(2026, 11, day, h, m);
const epic = (id: string, project: string, task = 'x'): TrailPlace => ({ kind: 'task', project, epic: id, epic_id: id, task, task_id: null, label: null, adopted: null });
const off = (label: string, adopted: TrailPlace['adopted'] = null): TrailPlace => ({ kind: 'off_board', project: null, epic: null, epic_id: null, task: null, task_id: null, label, adopted });
const A = epic('e1', 'alpha'), B = epic('e2', 'beta'), C = epic('e3', 'gamma');

/** 오래된 것부터 적은 도착을 view의 trail(최신부터)로 */
function trailOf(...moves: Array<[Date, TrailPlace, TrailItem['kind']?]>): TrailItem[] {
  return moves.map(([t, to, kind = 'switch'], i): TrailItem => ({ id: `s${i}`, at: t.toISOString(), kind, from: null, to, reason: null, reason_source: null })).reverse();
}

const textOf = (l: Array<{ t: string }>) => l.map((s) => s.t).join('');
const draw = (trail: TrailItem[], now: Date, w = 49, h = 40) => trailLines(trail, [...new Set(trail.flatMap((s) => s.to?.project ?? []))], now, w, h);
/** 그림의 줄: 그래프, 시각, 네모 수 */
const rowsOf = (trail: TrailItem[], now: Date, w = 49) => draw(trail, now, w).flatMap((l) => {
  const m = /^(.*?) {2,}(\d\d:00|:30) {3}(.*)$/.exec(textOf(l));
  return m ? [{ graph: m[1]!.trimEnd(), time: m[2]!, squares: (m[3]!.match(/■/g) ?? []).length, tail: m[3]!, spans: l }] : [];
});

test('한 줄이 30분: 줄마다 네모의 수가 그 30분의 전환 수이고, 색은 넘어간 곳의 프로젝트다', () => {
  const rows = rowsOf(trailOf([at(10, 0), A, 'start'], [at(10, 40), B], [at(10, 45), A], [at(10, 59), B], [at(11, 0), A]), at(11, 40));
  assert.deepEqual(rows.map((r) => [r.time, r.squares]), [[':30', 0], ['11:00', 1], [':30', 3], ['10:00', 0]], '최신이 위, start는 세지 않는다');
  const colors = rows[2]!.spans.filter((s) => s.t === '■').map((s) => s.role);
  assert.equal(colors.length, 3);
  assert.equal(colors[0], colors[2]);
  assert.notEqual(colors[0], colors[1]);
});

test('lane: 오간 때는 밝은 면과 가로선, 쉬는 일은 세로선, 전환 없이 머문 때는 옅은 면', () => {
  const rows = rowsOf(trailOf([at(9), A, 'start'], [at(9, 40), B], [at(11, 10), A]), at(11, 20));
  assert.deepEqual(rows.map((r) => [r.time, r.graph]), [
    ['11:00', '▓▓───▓▓   ·'],
    [':30', '│    ░░   ·'],
    ['10:00', '│    ░░   ·'],
    [':30', '▓▓───██   ·'],
    ['09:00', '██   ·    ·'],
  ]);
});

test('lane: 사이에 낀 쉬는 일은 가로선이 가로지른다', () => {
  const rows = rowsOf(trailOf([at(9), A, 'start'], [at(9, 5), B], [at(9, 10), C], [at(10, 5), A], [at(10, 20), B]), at(10, 25));
  assert.match(rows.at(-1)!.graph, /^▓▓───▓▓───██$/);
  const crossing = rowsOf(trailOf([at(9), A, 'start'], [at(9, 5), B], [at(9, 10), C], [at(10, 5), A], [at(11, 5), B]), at(11, 6));
  assert.equal(crossing.find((r) => r.time === '10:00')!.graph, '██───┼────▓▓');
});

test('세 시간 안에 다시 온 일은 이어진 lane, 넘으면 끊기고 그 열을 다른 일이 쓴다', () => {
  const near = readTrail(trailOf([at(9), A, 'start'], [at(9, 30), B], [at(12, 20), A]), at(12, 30));
  assert.equal(near.lanes.filter((l) => l.job === 'e1').length, 1);
  const far = readTrail(trailOf([at(9), A, 'start'], [at(9, 30), B], [at(12, 40), A]), at(12, 50));
  assert.equal(far.lanes.filter((l) => l.job === 'e1').length, 2);
  const third = (m: Date) => readTrail(trailOf([at(9), A, 'start'], [at(9, 30), B], [m, C]), at(13)).lanes.find((l) => l.job === 'e3')!.col;
  assert.equal(third(at(10, 40)), 0);
  assert.equal(third(at(10, 10)), 2, '바로 앞 줄에서 끝난 열을 쓰면 두 일이 한 기둥으로 보인다');
});

test('맨 위 숫자: 최근 세 시간에 머문 일의 수와 전환 수. 낮은 화면은 한 줄로', () => {
  const trail = trailOf([at(8), C, 'start'], [at(9), A], [at(12), B], [at(12, 30), A], [at(13), B]);
  const tr = readTrail(trail, at(13, 30));
  assert.deepEqual([tr.jobs, tr.recent], [2, 3], '09:00의 전환은 세 시간 밖이고, 그때 온 일은 12시까지 머물렀다');
  assert.match(textOf(draw(trail, at(13, 30), 49, 10)[0]!), /^2개 일 +3시간에 3번 전환$/);
  assert.match(textOf(draw(trail, at(13, 30))[0]!), /^▀▀█ {2}동시 작업 +▀▀█ {2}전환$/);
});

test('보드 밖: 제안 하나가 일 하나이고, 채택된 제안은 그 에픽과 같은 일이다', () => {
  const adopted = readTrail(trailOf([at(9), off('새 일', { epic_id: 'e1', project: 'alpha' }), 'start'], [at(9, 20), B], [at(9, 40), A]), at(10));
  assert.deepEqual([...new Set(adopted.moves.map((m) => m.job))], ['e1', 'e2']);
  assert.equal(adopted.lanes.length, 2);
  const two = readTrail(trailOf([at(9), off('하나'), 'start'], [at(9, 20), off('둘')]), at(10));
  assert.equal(two.lanes.length, 2);
  const out = draw(trailOf([at(9), off('하나'), 'start'], [at(9, 20), off('둘')]), at(9, 50)).map(textOf).join('\n');
  assert.equal(out.match(/보드 밖/g)?.length, 1, '이름은 하루에 한 번');
  assert.doesNotMatch(out, /하나|둘/, '일의 이름은 적지 않는다');
});

test('start 앞의 빈 시간은 그리지 않는다. 날이 바뀌면 구분선, 같은 날이면 ⋮', () => {
  const days = draw(trailOf([at(22, 10, 21), A, 'start'], [at(22, 40, 21), B], [at(9, 0, 22), A, 'start']), at(9, 10, 22)).map(textOf);
  assert.equal(days.filter((l) => /\d\d:00|:30/.test(l)).length, 3);
  assert.match(days[4]!, /^오늘 ─+ 0번$/);
  assert.ok(days.some((l) => /^12월 21일 ─+ 1번$/.test(l)));
  const gap = draw(trailOf([at(1), A, 'start'], [at(9), A, 'start']), at(9, 10)).map(textOf);
  assert.equal(gap.filter((l) => l.trim() === '⋮').length, 1);
});

test('마지막 전환 뒤 오래 지나면 여섯 시간까지만 머문 것으로 그린다', () => {
  const rows = rowsOf(trailOf([at(9, 0, 1), A, 'start']), at(9, 0, 22));
  assert.equal(rows.length, 12);
  assert.equal(readTrail(trailOf([at(9, 0, 1), A, 'start']), at(9, 0, 22)).jobs, 0);
  assert.equal(readTrail(trailOf([at(9), A, 'start']), at(12, 50)).jobs, 1);
});

test('네모가 자리를 넘으면 수를 적고, 이름은 겹치지 않는 줄로 미룬다', () => {
  const moves = Array.from({ length: 29 }, (_, i): [Date, TrailPlace] => [at(10, i), i % 2 ? A : B]);
  const [now, busy] = rowsOf(trailOf([at(9, 50), A, 'start'], ...moves), at(10, 40), 38);
  assert.match(busy!.tail, /■ 29번$/);
  assert.doesNotMatch(busy!.tail, /alpha|beta/);
  assert.match(now!.tail, /beta$/);
});

test('lane이 많아도, 이름이 길어도 폭을 정확히 지킨다', () => {
  const many = Array.from({ length: 12 }, (_, i): [Date, TrailPlace] => [at(9, i * 5), epic(`e${i}`, i % 2 ? '프로젝트'.repeat(20) : `p${i}`)]);
  for (const trail of [trailOf(...many), trailOf([at(9), A, 'start']), trailOf([at(9), off(''), 'start'], [at(9, 30), B])]) {
    for (let w = 30; w <= 120; w++) for (const h of [5, 40]) {
      const lines = draw(trail, at(11), w, h);
      for (const l of lines) assert.ok(width(textOf(l)) <= Math.min(w, 58), `${w}: ${textOf(l)}`);
      for (const r of rowsOf(trail, at(11), w)) assert.equal(width(textOf(r.spans)), Math.min(w, 58));
    }
  }
});

test('프로젝트의 색: 보이는 것만 등록한 순으로 앞의 색부터 쓰고, 여섯을 넘으면 되풀이한다', () => {
  const order = ['zeta', 'hidden', 'beta', 'alpha'];
  const want = [['zeta', 'lane0'], ['beta', 'lane1'], ['alpha', 'lane2']];
  assert.deepEqual([...projectRoles(['alpha', 'beta', 'zeta'], order)], want);
  assert.deepEqual([...projectRoles(['zeta', 'alpha', 'beta'], order)], want, '전환의 순서와 상관없다');
  const eight = Array.from({ length: 8 }, (_, i) => `p${i}`);
  assert.deepEqual([...projectRoles(eight, eight).values()].slice(5), ['lane5', 'lane0', 'lane1']);
});

test('lane이 폭을 넘으면 마지막 열에 거기 선 일의 수를 적는다', () => {
  const moves = Array.from({ length: 8 }, (_, i): [Date, TrailPlace] => [at(9, 1 + i), epic(`e${i}`, `p${i}`)]);
  const [row] = rowsOf(trailOf(...moves), at(9, 20), 38);
  assert.match(row!.graph, /\+4$/);
  assert.equal((row!.graph.match(/██|▓▓/g) ?? []).length + 4, 8, '보이는 기둥과 적은 수를 더하면 모두다');
});

test('기록이 잘려 있으면 가장 오래된 날의 전환 수는 이상으로 적는다', () => {
  const heads = (kind: TrailItem['kind']) => draw(trailOf([at(9, 0, 21), A, kind], [at(9, 5, 21), B], [at(9, 0, 22), A, 'start']), at(9, 10)).map(textOf).filter((l) => l.includes('──') && l.includes('번'));
  assert.deepEqual(heads('switch').map((l) => l.replace(/─+/, '')), ['오늘  0번', '12월 21일  2번 이상']);
  assert.deepEqual(heads('start').map((l) => l.replace(/─+/, '')), ['오늘  0번', '12월 21일  1번']);
});
