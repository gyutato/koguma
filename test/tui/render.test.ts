// 한 장 그리기(renderToString): 띠와 세로선의 화면, rail과 band 배치, 높이 배분.
// 어떤 fixture, 폭, 높이, theme에서도 줄이 폭을 넘지 않고 높이가 rows 이하이며, dark와 light에서는 보이는 모든 글자에 fg가 붙는다.
import '../../src/tui/env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToString } from 'ink';
import { fixture, FIXTURES } from '../../src/tui/dev/fixtures.ts';
import { layout, type Frame, type Placement } from '../../src/tui/layout.ts';
import { initialUi, onView, type UiState } from '../../src/tui/model.ts';
import { renderOnce, run } from '../../src/tui/main.ts';
import { Screen } from '../../src/tui/screen.tsx';
import { staticSource, type Source } from '../../src/tui/source.ts';
import { contrast, FAINT_MIN, hexRgb, makeTheme, PALETTES, type Rgb, type Role, type Theme } from '../../src/tui/theme.ts';
import type { DoingEpic, DoingTask, View } from '../../src/tui/view.ts';
import { bareGlyphs, cells, fgKinds, foreignEscapes, lines, strip, widthOf, type Cell } from './ansi.ts';

const NOW = new Date('2026-12-18T07:10:00.000Z');
const WIDTHS = [60, 80, 100, 120, 140, 160, 200];
const HEIGHTS = [12, 24, 40, 50, 60];
const THEMES: Theme[] = [makeTheme('dark'), makeTheme('light'), makeTheme('terminal')];
const dark = makeTheme('dark');

function frameOf(view: View | null, cols: number, rows: number, ui: Partial<UiState> = {}, extra: Partial<Frame> = {}): Frame {
  return { view, ui: { ...onView(initialUi(), view), ...ui }, cols, rows, now: NOW, status: { ok: true, changedAt: null }, toast: null, ...extra };
}

function draw(view: View | null, cols: number, rows: number, theme: Theme, ui: Partial<UiState> = {}, extra: Partial<Frame> = {}): string {
  return renderToString(createElement(Screen, { screen: layout(frameOf(view, cols, rows, ui, extra)).screen, theme }), { columns: cols });
}

const placementOf = (view: View, cols: number, rows: number): Placement => layout(frameOf(view, cols, rows)).placement;

function checkShape(out: string, cols: number, rows: number, what: string) {
  const ls = lines(out);
  assert.ok(ls.length <= rows, `${what}: 높이 ${ls.length} > ${rows}`);
  for (const [i, l] of ls.entries()) assert.ok(widthOf(l) <= cols, `${what}: ${i}번째 줄 폭 ${widthOf(l)} > ${cols}: ${strip(l)}`);
  assert.deepEqual(foreignEscapes(out), [], `${what}: SGR 아닌 escape나 제어문자`);
}

/** 줄에서 글자 ch가 처음 나오는 칸(0부터) */
function colOf(line: string, ch: string): number {
  let w = 0;
  for (const c of strip(line)) {
    if (c === ch) return w;
    w += widthOf(c);
  }
  return -1;
}

/** 줄의 앞 n칸 */
function leftCells(line: string, n: number): string {
  let w = 0, out = '';
  for (const c of strip(line)) {
    if (w + widthOf(c) > n) break;
    out += c;
    w += widthOf(c);
  }
  return out;
}

const rgbOf = (c: Cell, k: 'fg' | 'bg'): Rgb => {
  const m = /^rgb\((\d+),(\d+),(\d+)\)$/.exec(c[k] ?? '');
  return [Number(m?.[1] ?? 0), Number(m?.[2] ?? 0), Number(m?.[3] ?? 0)];
};
const asRgb = (hex: string | undefined) => { const [r, g, b] = hexRgb(hex ?? '#000000'); return `rgb(${r},${g},${b})`; };

test('fixture 5 x 폭 7 x 높이 5 x theme 3: 폭과 높이를 넘지 않고, dark와 light는 fg 없는 글자가 0, 줄마다 칸의 폭 합은 cols', () => {
  let n = 0;
  for (const name of FIXTURES) {
    const v = fixture(name, NOW);
    for (const cols of WIDTHS) for (const rows of HEIGHTS) {
      const { screen } = layout(frameOf(v, cols, rows));
      if (screen.kind === 'board') {
        assert.equal(screen.lines.length, rows, `${name} ${cols}x${rows}: 줄 수`);
        for (const [i, l] of screen.lines.entries()) assert.equal(l.reduce((s, c) => s + c.w, 0), cols, `${name} ${cols}x${rows}: ${i}번째 줄 칸 폭`);
      }
      for (const th of THEMES) {
        const what = `${name} ${cols}x${rows} ${th.name}`;
        const out = draw(v, cols, rows, th);
        checkShape(out, cols, rows, what);
        if (th.name !== 'terminal') {
          assert.deepEqual(bareGlyphs(out), [], `${what}: fg 없는 글자`);
          assert.deepEqual([...fgKinds(out)], ['rgb'], `${what}: truecolor가 아닌 fg`);
        }
        n++;
      }
    }
  }
  assert.equal(n, 5 * 7 * 5 * 3);
});

test('focus, 고른 항목, scroll, 좁은 화면의 TRAIL, toast, 닿지 못함에서도 폭과 높이와 fg를 지킨다', () => {
  for (const name of FIXTURES) {
    const v = fixture(name, NOW);
    const n = v.left_open.length + v.parked.filter((p) => p.stale).length + v.proposals.length;
    for (const cols of [60, 80, 120, 160]) for (const rows of [24, 40]) for (const th of THEMES.slice(0, 2)) {
      const states: Array<[Partial<UiState>, Partial<Frame>]> = [
        [{ focus: 'board', top: { attn: 0, board: 5, trail: 3 } }, {}],
        [{ focus: 'trail', top: { attn: 0, board: 999, trail: 999 } }, { toast: '돌아갈 명령을 복사했습니다' }],
        [{ narrow: 'trail', focus: 'trail' }, { status: { ok: false, changedAt: null } }],
        [{ selIndex: Math.max(0, n - 1), selKey: null }, { status: { ok: true, changedAt: NOW.getTime() - 500 } }],
      ];
      for (const [ui, extra] of states) {
        const what = `${name} ${cols}x${rows} ${th.name} ${JSON.stringify(ui)}`;
        const out = draw(v, cols, rows, th, ui, extra);
        checkShape(out, cols, rows, what);
        assert.deepEqual(bareGlyphs(out), [], `${what}: fg 없는 글자`);
      }
    }
  }
});

test('배치(typical 120x41, rail): 제목 띠, 구역 머리 띠, 정리할 것의 세 열, 에픽 열, 접힌 표, TRAIL, 도움말 띠', () => {
  const out = strip(draw(fixture('typical', NOW), 120, 41, dark));
  const ls = lines(out);
  assert.equal(ls.length, 41);
  // 제목 띠: 지금 있는 자리와 경과, 오른쪽에 정리할 것의 수와 갱신 상태. 내역 줄(하다 만 2 · 제안 1 …)은 없다
  assert.match(ls[0]!, /^ KOGUMA {4}지금 {2}ledger \/ 정산 대사 쿼리 고치기 {2}· 12m째 +정리할 것 03 {4}● LIVE {3}\d\d:\d\d $/);
  assert.doesNotMatch(out, /하다 만 \d|오래 둔/);
  assert.equal(ls[1]!.trim(), '', '제목 띠 아래 빈 줄(20줄 이상)');
  assert.match(ls[2]!, /^ LEFT OPEN {2}하다 만 task +02 │ TRAIL {2}최근 전환 +06 $/);
  // 정리할 것: ▶ 시간 | project / 제목 | 다음. 고른 항목만 왜와 돌아갈 명령을 편다(펼침 0)
  assert.match(out, /^ ▶ 12m {2}wiki \/ 용어집 초안 +다음 {2}자주 헷갈리는/m);
  assert.match(out, /^ {8}왜 {4}용어가 정해져야/m);
  assert.match(out, /^ {8}↩ {5}cd '\/Users\/someone\/work\/wiki' && claude --resume/m);
  assert.match(out, /^ {4}2h {2}garden \/ 물 주기 알림 설정 {2}다음 {2}끊긴 센서/m);
  assert.equal(out.match(/↩ {5}cd/g)?.length, 1);
  assert.match(out, /^ PROPOSALS {2}제안 +01 │/m);
  assert.match(out, /^ {3}55m {2}사진 정리 스크립트 +에픽 제안/m);
  // DOING: 에픽 두 열(왼쪽 폭 79), 둘째 줄에 셋째 에픽이 왼쪽 폭을 다 쓴다, 줄 사이에 가는 선
  assert.match(out, /^ DOING {2}착수한 에픽 +03 │/m);
  assert.match(out, /^ ledger {2}월말 정산 자동화 +│ wiki {2}팀 위키 다시 쓰기 +│/m);
  assert.match(out, /^ 끝의 조건 {2}월말 대사가/m);
  assert.match(out, /^ 끝의 조건 {2}월말 대사가.*\n +│ +│.*\n ██ ⣿⣿ ⣿⣿ ⣿⣿ {2}끝냄 1 {2}남음 3 ─+ │ ⣿⣿ {2}끝냄 0 {2}남음 1 ─+ │/m, '끝의 조건 아래 빈 줄, 그 아래 진척 줄');
  assert.doesNotMatch(out, /━|쪼개는 중|1\/4/);
  assert.match(out, /^ DONE {2}지금 정산 흐름 파악 +│ OPEN {2}용어집 초안/m);
  assert.match(out, /^ NOW {3}정산 대사 쿼리 고치기/m);
  assert.match(out, /^ {7}→ 어긋난 세 건의 거래 id로/m);
  assert.match(out, /│ {7}다음 자주 헷갈리는/);
  assert.match(out, /│ \+ task 미정 1건/);
  assert.match(out, /^─+┴─+│/m, '아래 줄에 에픽이 하나뿐이라 세로선 자리는 ┴');
  assert.match(out, /^ garden {2}화분 센서 +│/m);
  assert.match(out, /^ PARK {2}센서 자리 옮기기/m);
  assert.match(out, /^ {7}계기 알림이 되고 나면/m);
  // 접힌 표
  assert.match(out, /^ TODO {2}다음에 할 에픽 +02 │ BACKLOG {2}언젠가 할 에픽 +01 │/m);
  assert.match(out, /^ blog \/ 연말 회고 글 +3 tasks │ homelab \/ 백업 디스크 바꾸기 +0 tasks │/m);
  assert.doesNotMatch(out, /끝낸 에픽|블로그 테마 바꾸기/, '끝낸 에픽은 보이지 않는다');
  // TRAIL: 큰 숫자 둘, 날짜 구분선, 그래프 | 시각 | 네모 | 프로젝트 이름. 일의 이름과 사유는 없다(그림의 내용은 trail.test.ts)
  assert.match(out, /│ [▀█ ]{3} {2}동시 작업 +[▀█ ]{3} {2}전환 *$/m);
  assert.match(out, /│ 오늘 ─+ \d번 *$/m);
  assert.match(out, /│ .{10,14} {2,6}(\d\d:00|:30) {3}[■· ]+ledger *$/m);
  assert.doesNotMatch(out, /사유 대기|⇄|대사 실패 알림/);
  // 도움말 띠: 넓은 화면에서는 t가 없다. 오른쪽에 화면에 없는 구역의 수
  assert.match(ls.at(-1)!, /^ tab 영역 {2}│ {2}↑↓ 이동 {2}│ {2}c 명령 복사 {2}│ {2}r 새로 읽기 {2}│ {2}q 나가기 +PROPOSALS 01 {3}DUMP 03 {3}PARKED 01 $/);
  // id는 보이지 않는다
  assert.doesNotMatch(out, /\b[terds]\d+\b/);
});

test('▶는 맨 앞 칸, 시간은 그 뒤에 오른쪽 맞춤: 네 칸짜리 시간도 ▶와 붙지 않는다', () => {
  const v = fixture('typical', NOW);
  v.left_open[0]!.left_at = NOW.toISOString();
  const ls = lines(strip(draw(v, 120, 40, dark)));
  const a = ls.find((l) => l.startsWith(' ▶ 방금 wiki / 용어집 초안'));
  const b = ls.find((l) => l.startsWith('    2h  garden'));
  assert.ok(a && b);
  assert.equal(colOf(a, 'w'), colOf(b, 'g'), '시간이 세 칸을 넘어도 제목 열은 그대로');
});

test('높이 배분: 넓은 화면은 왼쪽이 접힌 채로 다 들어가면 rail, 아니면 band. 좁은 화면은 왼쪽 줄기', () => {
  const kinds = (name: (typeof FIXTURES)[number], sizes: Array<[number, number]>) =>
    sizes.map(([c, r]) => { const p = placementOf(fixture(name, NOW), c, r); return `${c}x${r} ${p.kind} ${p.detail} ${p.air ? 'air' : '-'}`; });
  assert.deepEqual(kinds('typical', [[120, 40], [140, 45], [160, 50], [120, 30], [120, 24], [80, 40], [99, 40]]), [
    '120x40 rail 1 -',
    '140x45 rail 2 air',
    '160x50 rail 2 air',
    '120x30 band 0 air',
    '120x24 band 0 -',
    '80x40 stem 0 air',
    '99x40 stem 0 air',
  ]);
  for (const [c, r] of [[120, 40], [140, 45], [160, 50], [200, 60]] as const) assert.equal(placementOf(fixture('many', NOW), c, r).kind, 'band', `many ${c}x${r}`);
  assert.equal(placementOf(fixture('empty', NOW), 120, 40).kind, 'rail');
  // rows가 늘면 band에서 rail로 가고 되돌아오지 않는다
  let rail = false;
  for (let rows = 24; rows <= 70; rows++) {
    const p = placementOf(fixture('typical', NOW), 140, rows);
    assert.ok(!rail || p.kind === 'rail', `140x${rows}: ${p.kind}`);
    rail = p.kind === 'rail';
  }
  assert.ok(rail);
  // 머리 아래 빈 줄은 펼침보다 먼저: 빈 줄을 둔 채 펼침 0이라도 들어가면 빈 줄을 두고, 그래도 안 들어갈 때만 빼고 펼침을 다시 고른다
  const at = (rows: number) => { const p = placementOf(fixture('typical', NOW), 140, rows); return `${p.kind} ${p.detail} ${p.air ? 'air' : '-'}`; };
  assert.equal(at(40), 'rail 1 -');
  assert.equal(at(41), 'rail 0 air');
  assert.equal(at(45), 'rail 2 air');
  // rail이면 왼쪽(TRAIL 열 앞)은 잘리지 않는다
  for (const name of FIXTURES) for (const cols of [100, 120, 140, 160, 200]) for (const rows of HEIGHTS) {
    const v = fixture(name, NOW);
    if (placementOf(v, cols, rows).kind !== 'rail') continue;
    const lw = cols - 1 - Math.min(56, Math.max(40, Math.round(cols * 0.32)));
    for (const l of lines(strip(draw(v, cols, rows, dark)))) assert.doesNotMatch(leftCells(l, lw), /[↑↓] \d+줄/, `${name} ${cols}x${rows}`);
  }
});

test('펼침: 남는 줄은 정리할 것, 에픽의 메모 순으로 편다', () => {
  // 펼침 0(typical 120x41): 고른 항목만 돌아갈 명령, 에픽의 끝의 조건은 한 줄(잘림)
  const d0 = strip(draw(fixture('typical', NOW), 120, 41, dark));
  assert.equal(d0.match(/↩ {5}cd/g)?.length, 1);
  assert.match(d0, /끝의 조건 {2}월말 대사가 사람 손 없이 …/);
  // 펼침 1 이상(nasty 140x45는 1, typical 160x50은 2): 정리할 것의 모든 항목이 돌아갈 명령을 편다
  assert.equal(placementOf(fixture('nasty', NOW), 140, 45).detail, 1);
  const d2 = strip(draw(fixture('typical', NOW), 160, 50, dark));
  assert.equal(d2.match(/↩ {5}cd/g)?.length, 2);
  // 펼침 2 이상: 끝의 조건과 task 메모를 꺾어 다 보인다
  assert.match(d2, /끝의 조건 {2}월말 대사가 사람 손 +│/);
  assert.match(d2, /^ {12}없이 끝난다/m);
  assert.match(d2, /^ TODO {2}대사 결과 알림 \(메일 대신 +│/m);
  assert.match(d2, /^ {7}채널로, 실패만 모아서\)/m);
});

test('정리할 것의 높이는 가장 길게 펼쳐지는 항목 기준: 무엇을 골라도 아래 구역이 밀리지 않는다', () => {
  for (const name of ['typical', 'many', 'nasty'] as const) for (const [c, r] of [[80, 60], [120, 40], [200, 60]] as const) {
    const v = fixture(name, NOW);
    const n = v.left_open.length + v.parked.filter((p) => p.stale).length + v.proposals.length;
    const at = Array.from({ length: n }, (_, selIndex) => lines(strip(draw(v, c, r, dark, { selKey: null, selIndex }))).findIndex((l) => l.startsWith(' DOING')));
    assert.deepEqual([...new Set(at)].length, 1, `${name} ${c}x${r}: ${at.join(' ')}`);
  }
});

test('남는 줄: 구역 사이에 두 줄까지 두고, 나머지는 맨 아래 구역이 늘어나 세로선이 바닥까지 내려온다', () => {
  const v = fixture('typical', NOW);
  const p = placementOf(v, 160, 50);
  assert.equal(p.kind, 'rail');
  assert.ok(p.spare > 0);
  const ls = lines(strip(draw(v, 160, 50, dark)));
  const body = ls.slice(2, -1);
  for (const l of body) assert.match(l, /│/, `본문의 모든 줄에 세로선: ${l}`);
  const tail = body.slice(-p.spare);
  for (const l of tail) assert.match(leftCells(l, 108), /^[ │]+$/, '왼쪽의 맨 아래 늘어난 줄은 세로선만');
  // 정리할 것과 DOING 사이 빈 줄: 구역 사이 1 + 두 줄
  const doing = body.findIndex((l) => l.startsWith(' DOING'));
  assert.ok(body.slice(doing - 3, doing).every((l) => leftCells(l, 108).trim() === ''));
});

/** typical에 에픽 n개(제목 에픽 1 …, task 하나씩)를 넣은 view */
function epics(n: number): View {
  const v = fixture('typical', NOW);
  const T = (task_id: string, title: string): DoingTask => ({ task_id, title, state: 'todo', next_step: null, next_why: null, resume_when: null });
  v.doing = Array.from({ length: n }, (_, i): DoingEpic => ({
    epic_id: `e${i + 1}`, project: `p${i + 1}`, title: `에픽 ${i + 1}`, done_when: '끝', progress: { done: 0, total: 1 }, unassigned: 0,
    tasks: [T(`t${i + 1}`, `할 일 ${i + 1}`)],
  }));
  return v;
}

test('에픽은 자료 순서대로 줄 단위로 놓고, 가로 줄 사이에 세로선과 이어지는 가는 선을 둔다', () => {
  for (const [n, rule] of [[4, /^─+┴─+┴─+│/], [5, /^─+┴─+┬─+┴─+│/], [6, /^─+┼─+┼─+│/]] as const) {
    const ls = lines(strip(draw(epics(n), 160, 60, dark)));
    const first = ls.findIndex((l) => l.includes('에픽 1'));
    assert.match(ls[first]!, /에픽 1 .*│ p2 {2}에픽 2 .*│ p3 {2}에픽 3 /, `${n}개: 첫 줄은 1, 2, 3`);
    const second = ls.findIndex((l) => l.includes('에픽 4'));
    assert.ok(second > first);
    assert.match(ls[second]!, /^ p4 {2}에픽 4 /, `${n}개: 넷째는 다음 줄 첫 열`);
    if (n >= 5) assert.match(ls[second]!, /│ p5 {2}에픽 5 /);
    const between = ls.slice(first, second).filter((l) => /─[┼┴┬]─/.test(l));
    assert.equal(between.length, 1, `${n}개: 줄 사이 선 하나`);
    assert.match(between[0]!, rule, `${n}개: 세로선이 위에만 있으면 ┴, 아래에만 있으면 ┬, 둘 다면 ┼`);
  }
});

test('에픽 카드는 같은 가로 줄에 있는 것끼리 전체 폭을 똑같이 나눠 쓴다', () => {
  // 보드 폭 w(rail이면 TRAIL 앞까지)를 세로선으로 나눈 칸의 폭을 본다
  const widthsOf = (n: number, k: number, cols: number, rows: number, w = cols) => {
    const ls = lines(strip(draw(epics(n), cols, rows, dark)));
    const title = ls.findIndex((x) => new RegExp(`에픽 ${k}( |$)`).test(x));
    const l = leftCells(ls.slice(title).find((x) => x.includes('끝냄'))!, w).trimEnd();   // 카드의 폭을 다 채우는 줄. ink가 줄 끝의 빈칸을 자르기도 한다
    assert.equal(widthOf(l), w - 1, '오른쪽 여백 한 칸 앞까지 쓴다');
    return `${l} `.split('│').map((c) => widthOf(c));
  };
  assert.deepEqual(widthsOf(1, 1, 80, 40), [80]);
  assert.deepEqual(widthsOf(2, 1, 80, 40), [39, 40]);
  assert.deepEqual(widthsOf(3, 3, 80, 40), [80], '80칸은 한 줄에 둘: 셋째는 혼자 다 쓴다');
  assert.equal(placementOf(epics(5), 200, 60).kind, 'rail');
  assert.deepEqual(widthsOf(5, 1, 200, 60, 143), [47, 47, 47]);
  assert.deepEqual(widthsOf(5, 4, 200, 60, 143), [71, 71]);
});

/** typical에 에픽 하나(task n개, 앞의 done개는 끝냄)만 넣은 view */
function oneEpic(n: number, done: number): View {
  const v = fixture('typical', NOW);
  v.doing = [{ epic_id: 'e1', project: 'p', title: '에픽', done_when: '끝', progress: { done, total: n }, unassigned: 0,
    tasks: Array.from({ length: n }, (_, i): DoingTask => ({ task_id: `t${i}`, title: `할 일 ${i}`, state: i < done ? 'done' : 'todo', next_step: null, next_why: null, resume_when: null })) }];
  return v;
}

test('진척 줄: task 하나가 한 덩이(끝낸 것은 █, 남은 것은 점)이고 들어가는 만큼 크게, 그 뒤에 끝낸 수와 남은 수, 남는 폭은 가는 선', () => {
  // 80칸은 에픽 하나가 폭을 다 쓴다(안쪽 78칸). 덩이 자리는 78 - "끝냄 d  남음 l"의 폭 - 3
  const line = (v: View) => lines(strip(draw(v, 80, 60, dark))).find((l) => l.includes('끝냄'))!;
  assert.match(line(oneEpic(4, 1)), /^ ██ ⣿⣿ ⣿⣿ ⣿⣿ {2}끝냄 1 {2}남음 3 ─+ ?$/);
  assert.match(line(oneEpic(1, 0)), /^ ⣿⣿ {2}끝냄 0 {2}남음 1 ─+ ?$/, 'task 하나는 덩이 하나: 막대가 폭을 다 채우지 않는다');
  assert.match(line(oneEpic(25, 5)), /^ (█ ){5}(⣿ ){19}⣿ {2}끝냄 5 {2}남음 20 ─+ ?$/, '2칸 덩이가 안 들어가면 1칸과 틈');
  assert.match(line(oneEpic(40, 10)), /^ █{10}⣿{30} {2}끝냄 10 {2}남음 30 ─+ ?$/, '틈까지는 안 들어가면 틈 없이');
  assert.match(line(oneEpic(100, 25)), /^ █{15}⣿{44} {2}끝냄 25 {2}남음 75 ?$/, '틈 없이도 안 들어가면 덩이 자리 59칸을 끝낸 몫만큼 채운다(가는 선이 남지 않는다)');
  // task가 없으면 가는 선만
  const ls = lines(strip(draw(oneEpic(0, 0), 80, 60, dark)));
  assert.ok(!ls.some((l) => l.includes('끝냄')));
  assert.match(ls[ls.findIndex((l) => l.includes('task가 없습니다')) - 1]!, /^ ─+ ?$/);
});

test('진척 줄의 색: 끝낸 덩이는 text, 다 끝냈으면 ok, 남은 점은 faint, 선은 line', () => {
  const p = PALETTES.dark;
  const fgOf = (v: View, ch: string) => [...new Set(cells(lines(draw(v, 80, 60, dark)).find((l) => strip(l).includes('끝냄'))!).filter((c) => c.ch === ch).map((c) => c.fg))];
  assert.deepEqual(fgOf(oneEpic(4, 1), '█'), [asRgb(p.text)]);
  assert.deepEqual(fgOf(oneEpic(4, 1), '⣿'), [asRgb(p.faint)]);
  assert.deepEqual(fgOf(oneEpic(4, 1), '─'), [asRgb(p.line)]);
  assert.deepEqual(fgOf(oneEpic(3, 3), '█'), [asRgb(p.ok)]);
});

test('같은 가로 줄의 카드는 끝의 조건 칸의 높이를 맞춰 진척 줄을 한 높이에 둔다', () => {
  // progress 200x60은 펼침 2. 첫 줄의 끝의 조건은 3줄(wiki), 1줄(ledger), 2줄(garden), 둘째 줄은 2줄(kiosk), 없음(home), 1줄(atlas, task 없음)
  const v = fixture('progress', NOW);
  assert.equal(placementOf(v, 200, 60).detail, 2);
  const ls = lines(strip(draw(v, 200, 60, dark)));
  const row1 = ls.findIndex((l) => l.includes('끝냄 0  남음 1'));
  assert.match(ls[row1]!, /^ ⣿⣿ {2}끝냄 0 {2}남음 1 ─+ │ ██ ⣿⣿ ⣿⣿ ⣿⣿ {2}끝냄 1 {2}남음 3 ─+ │ ██ ██ ██ {2}끝냄 3 {2}남음 0 ─+ │/);
  assert.match(ls[row1 - 1]!, /^ +│ +│ +│/, '진척 줄 바로 위는 세 카드 모두 빈 줄');
  assert.match(ls[row1 - 2]!, /^ {12}질문이 두 번/, '그 위는 가장 긴 끝의 조건(3줄)의 끝');
  assert.equal(row1 - ls.findIndex((l) => l.includes('팀 위키 다시 쓰기')), 5, '머리 1 + 끝의 조건 3 + 빈 줄 1');
  const row2 = ls.findIndex((l) => l.includes('끝냄 6'));
  assert.match(ls[row2]!, /^ █{6}⣿{9} {2}끝냄 6 {2}남음 9 ─+ │ ⣿⣿ {2}끝냄 0 {2}남음 1 ─+ │ ─+ │/, '끝의 조건이 없는 카드와 task가 없는 카드도 한 높이');
  assert.equal(row2 - ls.findIndex((l) => l.includes('주문 화면 새로 만들기')), 4, '머리 1 + 끝의 조건 2 + 빈 줄 1');
});

test('제안의 글은 구역의 폭을 다 쓰고 종류는 오른쪽 끝에 둔다', () => {
  const v = fixture('typical', NOW);
  v.proposals[0]!.text = '사진 정리 스크립트를 날짜와 장소로 묶고 겹친 사진은 따로 모아 한 번에 지우게';
  for (const [c, r] of [[100, 60], [80, 40]] as const) {
    const lw = c === 100 ? 59 : 80;
    const l = lines(strip(draw(v, c, r, dark))).find((x) => x.includes('사진 정리 스크립트를 날'))!;
    const left = leftCells(l, lw);
    assert.match(left, c === 100 ? /…? {2}에픽 제안 $/ : /묶고 겹친.*…? {2}에픽 제안 ?$/, left);
  }
});

test('폭별 열 수: 에픽은 왼쪽 폭 108 이상 3열, 70 이상 2열. rail의 TRAIL 폭은 전체의 0.32를 40~56으로', () => {
  const v = fixture('typical', NOW);
  const epicLine = (cols: number, rows: number) => lines(strip(draw(v, cols, rows, dark))).find((l) => l.includes('월말 정산 자동화'))!;
  assert.doesNotMatch(epicLine(120, 40), /화분 센서/, 'rail 120: 왼쪽 79칸, 2열');
  assert.match(epicLine(120, 40), /팀 위키 다시 쓰기/);
  assert.match(epicLine(160, 50), /팀 위키 다시 쓰기.*화분 센서/, 'rail 160: 왼쪽 108칸, 3열');
  assert.match(epicLine(120, 24), /팀 위키 다시 쓰기.*화분 센서/, 'band 120: 전체 폭, 3열');
  assert.match(epicLine(80, 40), /팀 위키 다시 쓰기/, 'stem 80: 2열');
  assert.doesNotMatch(epicLine(80, 40), /화분 센서/);
  assert.doesNotMatch(epicLine(69, 40), /팀 위키 다시 쓰기/, '69칸: 1열');
  // rail의 세로선 자리 = 왼쪽 폭
  for (const [cols, lw] of [[100, 59], [120, 79], [140, 94], [160, 108], [200, 143]] as const) {
    const rows = 60;
    const e = fixture('empty', NOW);
    assert.equal(placementOf(e, cols, rows).kind, 'rail');
    const head = lines(draw(e, cols, rows, dark)).find((l) => strip(l).includes('LEFT OPEN'))!;
    assert.equal(colOf(head, '│'), lw, `${cols}칸`);
  }
  // 좁은 화면: TRAIL은 숨고 t로 바꿔 본다
  const narrow = strip(draw(v, 99, 30, dark));
  assert.doesNotMatch(narrow, /TRAIL {2}최근 전환/);
  assert.match(lines(narrow).at(-1)!, /t TRAIL/);
  const trail = strip(draw(v, 80, 30, dark, { narrow: 'trail', focus: 'trail' }));
  assert.match(trail, /TRAIL {2}최근 전환/);
  assert.doesNotMatch(trail, /LEFT OPEN/);
  assert.match(lines(trail).at(-1)!, /t 보드/);
});

test('에픽과 제목이 같은 하나뿐인 task는 제목을 생략하고 라벨 줄에 첫 메모를 붙인다. 메모가 없으면 라벨 옆에 제목', () => {
  const v = fixture('typical', NOW);
  const sole = (state: DoingTask['state'], next_step: string | null): DoingEpic => ({
    epic_id: 'e1', project: 'solo', title: '혼자인 일', done_when: '끝', progress: { done: 0, total: 1 }, unassigned: 0,
    tasks: [{ task_id: 't1', title: '혼자인 일', state, next_step, next_why: null, resume_when: null }],
  });
  v.doing = [sole('now', '첫 걸음을 뗀다')];
  const a = strip(draw(v, 120, 40, dark));
  assert.match(a, /^ NOW {3}→ 첫 걸음을 뗀다/m);
  assert.equal(a.match(/혼자인 일/g)?.length, 1, '제목은 에픽 머리에만');
  v.doing = [sole('open', null)];
  const b = strip(draw(v, 120, 40, dark));
  assert.match(b, /^ OPEN {2}혼자인 일/m);
});

test('dark: 띠는 바탕보다 조금 밝은 면, focus된 머리 띠와 고른 줄은 밝은 면. 역할별 색과 굵게는 strong에만', () => {
  const p = PALETTES.dark;
  const bar = asRgb(dark.bg('bar').backgroundColor);
  const on = (role: Role, b?: 'bar' | 'chrome' | 'sel' | 'barOn') => asRgb(dark.fg(role, b).color);
  const ls = lines(draw(fixture('typical', NOW), 120, 40, dark, { focus: 'board' }));
  /** 줄에서 글 s가 시작하는 자리의 cell들 */
  const find = (s: string) => {
    for (const l of ls) {
      const cs = cells(l);
      const at = cs.map((c) => c.ch).join('').indexOf(s);
      if (at >= 0) return cs.slice(at, at + [...s].length);
    }
    throw new Error(`없음: ${s}`);
  };
  const role = (s: string, want: string, bold = false, n = Infinity) => {
    const cs = find(s).slice(0, n).filter((c) => c.ch.trim());
    assert.ok(cs.every((c) => c.fg === want), `${s}: ${cs.map((c) => c.fg).join(' ')} != ${want}`);
    assert.ok(cs.every((c) => c.bold === bold), `${s}: 굵게 ${bold}`);
  };
  // 제목 띠와 도움말 띠: 줄 전체가 bar 바탕
  for (const l of [ls[0]!, ls.at(-1)!]) assert.ok(cells(l).every((c) => c.bg === bar), '제목 띠, 도움말 띠');
  role('KOGUMA', on('strong', 'chrome'), true);
  role('ledger / 정산', on('accent', 'chrome'), false, 6);
  role('정리할 것 03', on('warn', 'chrome'));
  role('● LIVE', on('ok', 'chrome'));
  role('PROPOSALS 01', on('faint', 'chrome'), false, 9);
  // 구역 머리 띠: focus(DOING)만 밝은 면
  role('LEFT OPEN', on('warn', 'bar'));
  role('DOING', on('strong', 'barOn'), true);
  assert.ok(find('DOING')[0]!.bg === asRgb(p.selBg));
  assert.ok(find('LEFT OPEN')[0]!.bg === bar && find('TRAIL  최근')[0]!.bg === bar);
  // 바탕 위의 글
  role('garden / 물', asRgb(p.accent), false, 6);
  role('NOW   정산', asRgb(p.ok), false, 3);
  role('OPEN  용어집', asRgb(p.warn), false, 4);
  role('PARK  센서', asRgb(p.text), false, 4);
  role('DONE  지금', asRgb(p.faint), false, 4);
  role('지금 정산 흐름 파악', asRgb(p.faint));
  role('월말 정산 자동화', asRgb(p.strong), true);
  role('동시 작업', asRgb(p.text));
  role('최근 3시간', asRgb(p.faint));
  role('끝의 조건', asRgb(p.faint));
  role('│', asRgb(p.line));
  // 굵게는 strong에만(바탕이 없는 곳에서)
  for (const l of ls) for (const c of cells(l)) if (c.bold && c.ch.trim() && !c.bg) assert.equal(c.fg, asRgb(p.strong), `굵은 ${c.ch}`);
  // 고른 줄: 정리할 것에 focus가 있으면 왼쪽 열 폭 전체가 sel
  const sel = lines(draw(fixture('typical', NOW), 120, 40, dark, { focus: 'attn' })).find((l) => /^ ▶ /.test(strip(l)))!;
  let used = 0;
  const left = cells(sel).filter((c) => (used += widthOf(c.ch)) <= 79);
  assert.ok(left.every((c) => c.bg === asRgb(p.selBg)), '고른 줄은 왼쪽 열(79칸) 전체가 밝은 면');
  const other = lines(draw(fixture('typical', NOW), 120, 40, dark, { focus: 'board' })).find((l) => /^ ▶ /.test(strip(l)))!;
  assert.ok(cells(other).every((c) => c.bg !== asRgb(p.selBg)), 'focus가 다른 영역이면 ▶만');
  // 정리할 것이 0이면 faint
  const zero = lines(draw(fixture('empty', NOW), 120, 40, dark))[0]!;
  const cs = cells(zero);
  const at = cs.map((c) => c.ch).join('').indexOf('정리할 것 00');
  assert.ok(cs.slice(at, at + 4).filter((c) => c.ch.trim()).every((c) => c.fg === on('faint', 'chrome')));
});

test('띠 위 글의 대비 하한: 그려진 화면에서 띠 위 글자는 4.0 이상, 밝은 면 위 글자는 4.5 이상', () => {
  for (const name of ['dark', 'light'] as const) for (const bgHex of name === 'dark' ? ['#060A07', '#1A1B26', null] : ['#FFFFFF', '#FDF6E3', null]) {
    const th = makeTheme(name, false, bgHex ? hexRgb(bgHex) : null);
    const bar = asRgb(th.bg('bar').backgroundColor);
    const selBg = asRgb(PALETTES[name].selBg);
    for (const [view, cols, rows, focus] of [['typical', 120, 40, 'attn'], ['typical', 160, 50, 'trail'], ['many', 140, 45, 'board']] as const) {
      for (const l of lines(draw(fixture(view, NOW), cols, rows, th, { focus }))) for (const c of cells(l)) {
        if (!c.ch.trim() || !c.bg) continue;
        const k = contrast(rgbOf(c, 'fg'), rgbOf(c, 'bg'));
        const min = c.bg === bar ? FAINT_MIN : c.bg === selBg ? 4.5 : 0;
        assert.ok(k >= min - 0.01, `${name} ${bgHex} ${view} ${cols}x${rows}: ${c.ch} ${c.fg} on ${c.bg} ${k.toFixed(2)}`);
      }
    }
  }
});

test('terminal theme과 NO_COLOR: 바탕색을 칠하지 않는다. 띠는 반전, 구역 머리 띠는 밑줄, dim은 faint와 line에만', () => {
  for (const noColor of [false, true]) {
    const th = makeTheme('terminal', noColor);
    const out = draw(fixture('typical', NOW), 120, 40, th, { focus: 'board' });
    assert.doesNotMatch(out, /\u001b\[[0-9;]*(48|4[0-7]|10[0-7])[;m]/, `바탕색 없음(noColor ${noColor})`);
    assert.doesNotMatch(out, /\u001b\[[0-9;]*38;[25];/, '색 값 없음');
    if (noColor) assert.doesNotMatch(out, /\u001b\[(3[0-7]|9[0-7])m/, 'NO_COLOR면 ANSI 색도 없음');
    else {
      assert.match(out, /\u001b\[32m/, 'ok = green');
      assert.match(out, /\u001b\[36m/, 'project = cyan');
    }
    const ls = lines(out);
    const find = (s: string) => {
      for (const l of ls) {
        const cs = cells(l);
        const at = cs.map((c) => c.ch).join('').indexOf(s);
        if (at >= 0) return cs.slice(at, at + [...s].length).filter((c) => c.ch.trim());
      }
      throw new Error(`없음: ${s}`);
    };
    const is = (s: string, want: Partial<Pick<Cell, 'dim' | 'bold' | 'inverse' | 'underline'>>) => {
      for (const c of find(s)) for (const k of ['dim', 'bold', 'inverse', 'underline'] as const) {
        if (want[k] !== undefined) assert.equal(c[k], want[k], `${s}(noColor ${noColor}).${k}`);
      }
    };
    is('KOGUMA', { inverse: true, bold: true, dim: false });
    is('정산 대사 쿼리 고치기', { inverse: true, dim: false });     // 제목 띠의 지금 자리
    is('LEFT OPEN', { underline: true, inverse: false });
    is('DOING', { inverse: true, bold: true });                    // focus된 머리
    is('월말 정산 자동화', { bold: true, dim: false });
    is('끝의 조건', { dim: true });
    is('│', { dim: true });
    is('어긋난 세 건', { dim: false, bold: false });
    is('나가기', { inverse: true, dim: false });
  }
});

test('까다로운 글: 제어문자와 SGR, OSC 8은 힘을 잃고, ZWJ와 VS16과 피부색은 빠지고, NFD는 NFC로', () => {
  for (const th of THEMES) {
    const out = draw(fixture('nasty', NOW), 120, 40, th);
    assert.deepEqual(foreignEscapes(out), []);
    const text = strip(out);
    assert.doesNotMatch(text, /[\u200d\ufe0f\u{1f3fb}-\u{1f3ff}]/u);
    assert.ok(text.includes('분해된한글제목'), 'NFC로 합쳐진 한글');
    assert.ok(!text.includes('분해된한글제목'.normalize('NFD')));
    assert.match(text, /\[31mRED \[0m/, 'SGR은 ESC가 빈칸이 되어 글자로 남는다');
  }
});

test('돌아갈 명령은 자르지 않고 꺾는다', () => {
  const out = strip(draw(fixture('nasty', NOW), 80, 40, dark));
  const ls = lines(out);
  const i = ls.findIndex((l) => l.includes('↩     cd'));
  assert.ok(i > 0);
  const cont = ls.slice(i + 1).findIndex((l) => !/^ {14}\S/.test(l));
  const cmd = [ls[i]!.replace(/^ +↩ +/, ''), ...ls.slice(i + 1, i + 1 + cont).map((l) => l.trim())].join('');
  const want = `cd '/Users/someone/work/분해된한글제목/아주/깊은/폴더/${'긴이름'.repeat(8)}' && claude --resume 0123456789abcdef-${'z'.repeat(40)}`;
  assert.equal(cmd.replaceAll(' ', ''), want.replaceAll(' ', ''), '꺾은 줄을 이으면 명령 전체(꺾은 자리의 빈칸만 빠짐)');
  for (const l of ls.slice(i, i + 1 + cont)) assert.doesNotMatch(l, /…/);
  assert.ok(cont >= 2, '80칸에서 두 줄 넘게 꺾인다');
});

test('제목 띠의 보드 밖: 최근 전환의 도착지가 다른 보드 밖의 일이어도 지금 하는 일의 이름을 보인다', () => {
  const v = fixture('typical', NOW);
  v.now = { kind: 'off_board', project: null, epic: null, epic_id: null, task: null, task_id: null, label: '새로 꺼낸 일', session_id: 's-2', since: NOW.toISOString() };
  v.trail[0]!.to = { ...v.now, label: '앞서 하던 일', adopted: null };
  assert.match(lines(strip(draw(v, 120, 41, dark)))[0]!, /지금 {2}보드 밖: 새로 꺼낸 일 {2}· 방금/);
});

test('비어 있는 보드: 안내 글, 제목 띠에 지금 자리 없음, 접힌 표는 없음', () => {
  const out = strip(draw(fixture('empty', NOW), 80, 24, dark));
  assert.match(lines(out)[0]!, /^ KOGUMA +정리할 것 00/);
  assert.doesNotMatch(lines(out)[0]!, /지금/);
  assert.match(out, /하다 만 task가 없습니다/);
  assert.match(out, /착수한 에픽이 없습니다/);
  assert.match(out, /TODO {2}다음에 할 에픽 +00/);
  assert.doesNotMatch(out, /STALE|PROPOSALS {2}제안/);
});

test('화면이 60칸이나 12줄보다 작으면 안내만', () => {
  for (const [cols, rows] of [[59, 30], [120, 11], [30, 5], [1, 1]] as const) {
    const out = draw(fixture('typical', NOW), cols, rows, dark);
    checkShape(out, cols, rows, `${cols}x${rows}`);
    if (cols >= 20) assert.match(strip(out), /화면이 너무 작습니다/);
    assert.doesNotMatch(strip(out), /LEFT OPEN/);
  }
});

test('닿지 못함: 마지막 내용을 두고 제목 띠에 표시한다. 처음부터 못 읽으면 안내', () => {
  const v = fixture('typical', NOW);
  const out = strip(draw(v, 120, 30, dark, {}, { status: { ok: false, changedAt: null } }));
  assert.match(lines(out)[0]!, /✕ 닿지 못함/);
  assert.doesNotMatch(lines(out)[0]!, /LIVE/);
  assert.match(out, /용어집 초안/);
  const none = strip(draw(null, 120, 30, dark, {}, { status: { ok: false, changedAt: null } }));
  assert.match(none, /보드를 읽지 못했습니다/);
  assert.match(lines(none)[0]!, /✕ 닿지 못함/);
  const flash = strip(draw(v, 120, 30, dark, {}, { status: { ok: true, changedAt: NOW.getTime() - 1500 } }));
  assert.match(lines(flash)[0]!, /↻ 갱신됨/);
  const after = strip(draw(v, 120, 30, dark, {}, { status: { ok: true, changedAt: NOW.getTime() - 2500 } }));
  assert.match(lines(after)[0]!, /● LIVE/);
});

test('--once: run이 tty가 아닌 stdout에 한 장을 쓰고 끝낸다. NO_COLOR와 --no-color', async () => {
  const src: Source = staticSource(fixture('typical', NOW));
  const outOf = async (args: Parameters<typeof run>[0], env: NodeJS.ProcessEnv = {}) => {
    let buf = '';
    const stdout = { isTTY: false, write: (s: string) => { buf += s; return true; } } as unknown as NodeJS.WriteStream;
    const code = await run(args, { source: src, env, stdout, now: NOW });
    return { code, buf };
  };
  const a = await outOf({ once: true, cols: '90', rows: '20', theme: 'dark' });
  assert.equal(a.code, 0);
  assert.equal(lines(a.buf).length, 20);
  for (const l of lines(a.buf)) assert.ok(widthOf(l) <= 90);
  assert.match(a.buf, /38;2;/);
  const b = await outOf({ once: true, theme: 'dark' }, { NO_COLOR: '1' });
  assert.equal(lines(b.buf).length, 40, 'tty가 아니면 120x40');
  assert.doesNotMatch(b.buf, /\u001b\[(3[0-7]|38|48|4[0-7])[;m]/, 'NO_COLOR는 --theme보다 앞선다');
  const c = await outOf({ once: true, no_color: true, theme: 'light' });
  assert.doesNotMatch(c.buf, /\u001b\[(3[0-7]|38|48|4[0-7])[;m]/);
  assert.equal(a.buf, await renderOnce(src, makeTheme('dark'), 90, 20, NOW) + '\n');
});

test('모르는 theme 이름은 오류로 알리고 끝낸다', async () => {
  let err = '';
  const stderr = { write: (s: string) => { err += s; return true; } } as unknown as NodeJS.WriteStream;
  const stdout = { isTTY: false, write: () => true } as unknown as NodeJS.WriteStream;
  const src = staticSource(fixture('empty', NOW));
  assert.equal(await run({ once: true, theme: 'solarized' }, { source: src, env: {}, stdout, stderr }), 2);
  assert.match(err, /모르는 theme입니다: solarized/);
  err = '';
  assert.equal(await run({ once: true }, { source: src, env: { KOGUMA_THEME: 'neon' }, stdout, stderr }), 2);
  assert.match(err, /KOGUMA_THEME/);
});
