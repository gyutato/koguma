// 한 장 그리기(renderToString): 어떤 fixture, 폭, theme에서도 줄이 폭을 넘지 않고 높이가 rows 이하이며,
// dark와 light에서는 보이는 모든 글자에 theme의 fg가 붙는다.
import '../../src/tui/env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToString } from 'ink';
import { fixture, FIXTURES } from '../../src/tui/dev/fixtures.ts';
import { layout, type Frame } from '../../src/tui/layout.ts';
import { initialUi, onView, type UiState } from '../../src/tui/model.ts';
import { renderOnce, run } from '../../src/tui/main.ts';
import { Screen } from '../../src/tui/screen.tsx';
import { staticSource, type Source } from '../../src/tui/source.ts';
import { makeTheme, type Theme } from '../../src/tui/theme.ts';
import type { View } from '../../src/tui/view.ts';
import { bareGlyphs, cells, fgKinds, foreignEscapes, lines, strip, widthOf } from './ansi.ts';

export const NOW = new Date('2026-12-18T07:10:00.000Z');
const WIDTHS = [60, 80, 100, 120, 200];
const THEMES: Theme[] = [makeTheme('dark'), makeTheme('light'), makeTheme('terminal')];

function draw(view: View | null, cols: number, rows: number, theme: Theme, ui: Partial<UiState> = {}, extra: Partial<Frame> = {}): string {
  const f: Frame = { view, ui: { ...onView(initialUi(), view), ...ui }, cols, rows, now: NOW, status: { ok: true, changedAt: null }, toast: null, ...extra };
  return renderToString(createElement(Screen, { screen: layout(f).screen, theme }), { columns: cols });
}

function checkShape(out: string, cols: number, rows: number, what: string) {
  const ls = lines(out);
  assert.ok(ls.length <= rows, `${what}: 높이 ${ls.length} > ${rows}`);
  for (const [i, l] of ls.entries()) assert.ok(widthOf(l) <= cols, `${what}: ${i}번째 줄 폭 ${widthOf(l)} > ${cols}: ${strip(l)}`);
  assert.deepEqual(foreignEscapes(out), [], `${what}: SGR 아닌 escape나 제어문자`);
}

test('fixture 4 x 폭 5 x theme 3 x 높이 3: 폭과 높이를 넘지 않고, dark와 light는 fg 없는 글자가 0', () => {
  let n = 0;
  for (const name of FIXTURES) {
    const v = fixture(name, NOW);
    for (const cols of WIDTHS) for (const rows of [12, 24, 40]) for (const th of THEMES) {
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
  assert.equal(n, 4 * 5 * 3 * 3);
});

test('focus, 고른 항목, scroll, 좁은 화면의 TRAIL, toast, 닿지 못함에서도 폭과 높이와 fg를 지킨다', () => {
  for (const name of FIXTURES) {
    const v = fixture(name, NOW);
    const n = v.left_open.length + v.parked.filter((p) => p.stale).length + v.proposals.length;
    for (const cols of WIDTHS) for (const th of THEMES.slice(0, 2)) {
      const states: Array<[Partial<UiState>, Partial<Frame>]> = [
        [{ focus: 'board', top: { attn: 0, board: 5, trail: 3 } }, {}],
        [{ focus: 'trail', top: { attn: 0, board: 999, trail: 999 } }, { toast: '돌아갈 명령을 복사했습니다' }],
        [{ narrow: 'trail', focus: 'trail' }, { status: { ok: false, changedAt: null } }],
        [{ selIndex: Math.max(0, n - 1), selKey: null }, { status: { ok: true, changedAt: NOW.getTime() - 500 } }],
      ];
      for (const [ui, extra] of states) {
        const what = `${name} ${cols} ${th.name} ${JSON.stringify(ui)}`;
        const out = draw(v, cols, 24, th, ui, extra);
        checkShape(out, cols, 24, what);
        assert.deepEqual(bareGlyphs(out), [], `${what}: fg 없는 글자`);
      }
    }
  }
});

test('B안의 배치: 머리 두 줄, 이름표, 상태 라벨, 진척, 꼬리', () => {
  const out = strip(draw(fixture('typical', NOW), 120, 40, THEMES[0]!));
  const ls = lines(out);
  assert.match(ls[0]!, /^ KOGUMA {3,} 정리할 것 3 {3,}하다 만 2 · 제안 1 · 오래 둔 0 · 덤프 3 +● LIVE {2}\d\d:\d\d/);
  assert.match(ls[1]!, /^ 지금 {2}ledger \/ 정산 대사 쿼리 고치기 {2}12m째/);
  assert.match(out, / LEFT OPEN {2}하다 만 task ┄+ 02 {2}│ {2}TRAIL {2}최근 전환 ┄+ 06/);
  assert.match(out, /^▶ {2}12m {2}용어집 초안 {2}wiki/m);
  assert.match(out, / {8}다음 {2}자주 헷갈리는/);
  assert.match(out, / {8}↩ {5}cd '\/Users\/someone\/work\/wiki' && claude --resume/);
  assert.match(out, / {4}2h {2}물 주기 알림 설정 {2}garden/);
  // 네 칸인 시간도 ▶와 붙지 않는다
  const fresh = fixture('typical', NOW);
  fresh.left_open[0]!.left_at = NOW.toISOString();
  assert.match(strip(draw(fresh, 120, 40, THEMES[0]!)), /^▶ 방금 {2}용어집 초안/m);
  assert.match(out, / PROPOSALS {2}제안 ┄+ 01/);
  assert.match(out, / ledger {2}월말 정산 자동화 +■■□□□□□□ 1\/4/);
  assert.match(out, / wiki {2}팀 위키 다시 쓰기 +task 1 · 쪼개는 중/);
  assert.match(out, / {3}NOW {3}정산 대사 쿼리 고치기 +│/);
  assert.match(out, / {9}→ 어긋난 세 건/);
  assert.match(out, / {3}OPEN {2}용어집 초안 {2}· 정리할 것에 있음/);
  assert.match(out, / {9}\+ task 미정 제안 1/);
  assert.match(out, /↓ \d+줄 더/);
  assert.match(ls.at(-1)!, /^ {2}tab 영역 {3}↑↓ 이동 {3}c 돌아갈 명령 복사 {3}r 새로 읽기 {3}q 나가기/);
  // TRAIL: 출발지는 앞 건의 도착지와 다를 때만, 사유 대기는 보드 밖이 아닌 전환에만
  assert.match(out, /│ \d\d:\d\d ⇄ ledger \/ 정산 대사 쿼리 고치기/);
  assert.match(out, /“대사 실패 알림이 와서/);
  assert.match(out, /사유 대기/);
  assert.doesNotMatch(out, /에서\n/, '출발지가 모두 앞 건의 도착지와 같아 보이지 않는다');
  // id는 보이지 않는다
  assert.doesNotMatch(out, /\b[terds]\d+\b/);
});

test('넓은 화면에서 TRAIL 열은 전체의 약 1/3이고 최소 34칸, 좁은 화면에서는 숨는다', () => {
  for (const [cols, x] of [[100, 62 + 2], [120, 76 + 2], [200, 130 + 2]] as const) {
    const ls = lines(strip(draw(fixture('typical', NOW), cols, 30, THEMES[0]!)));
    const bar = [...ls[3]!].reduce<{ w: number; at: number }>((a, ch) => (a.at < 0 && ch === '│' ? { w: a.w, at: a.w } : { w: a.w + widthOf(ch), at: a.at }), { w: 0, at: -1 }).at;
    assert.equal(bar, x, `${cols}칸의 세로선 자리`);
  }
  const narrow = strip(draw(fixture('typical', NOW), 99, 30, THEMES[0]!));
  assert.doesNotMatch(narrow, /TRAIL {2}최근 전환/);
  assert.doesNotMatch(narrow, /│/);
  assert.match(lines(narrow).at(-1)!, /t TRAIL/);
  const trail = strip(draw(fixture('typical', NOW), 80, 30, THEMES[0]!, { narrow: 'trail', focus: 'trail' }));
  assert.match(trail, /TRAIL {2}최근 전환/);
  assert.doesNotMatch(trail, /LEFT OPEN/);
  assert.match(lines(trail).at(-1)!, /t 보드/);
});

test('focus된 영역의 첫 이름표만 반전되고, 고른 줄은 줄 전체가 sel 색이다', () => {
  const th = THEMES[0]!;
  const v = fixture('typical', NOW);
  for (const [focus, label] of [['attn', 'LEFT OPEN'], ['board', 'DOING'], ['trail', 'TRAIL']] as const) {
    const ls = lines(draw(v, 120, 40, th, { focus }));
    const inverted = ls.flatMap((l) => {
      const cs = cells(l).filter((c) => c.bg === 'rgb(242,242,242)');
      return cs.length ? [cs.map((c) => c.ch).join('').trim()] : [];
    });
    assert.deepEqual(inverted, [label], `${focus}에 focus`);
  }
  const ls = lines(draw(v, 120, 40, th, { focus: 'attn' }));
  const selLine = ls.find((l) => strip(l).includes('▶'))!;
  let used = 0;
  const left = cells(selLine).filter((c) => (used += widthOf(c.ch)) <= 76);   // 왼쪽 줄기의 폭(칸)
  assert.equal(used > 76 ? 76 : used, 76);
  assert.ok(left.every((c) => c.bg === 'rgb(208,208,208)' && c.fg === 'rgb(11,11,11)'), '고른 줄은 왼쪽 줄기 폭 전체가 sel');
  // focus가 다른 영역이면 ▶만 남고 반전은 없다
  const other = lines(draw(v, 120, 40, th, { focus: 'board' })).find((l) => strip(l).includes('▶'))!;
  assert.ok(cells(other).every((c) => c.bg !== 'rgb(208,208,208)'));
});

test('정리할 것이 0이면 배지 없이 faint, 있으면 warn 반전 배지', () => {
  const th = THEMES[0]!;
  const zero = lines(draw(fixture('empty', NOW), 120, 30, th))[0]!;
  assert.match(strip(zero), /KOGUMA {3}정리할 것 0/);
  assert.ok(cells(zero).filter((c) => '정리할'.includes(c.ch)).every((c) => c.fg === 'rgb(133,133,133)' && c.bg === null));
  const some = lines(draw(fixture('typical', NOW), 120, 30, th))[0]!;
  assert.ok(cells(some).filter((c) => '정리할'.includes(c.ch)).every((c) => c.bg === 'rgb(229,180,84)'));
});

test('비어 있는 보드: 안내 글과 빈 지금 줄', () => {
  const out = strip(draw(fixture('empty', NOW), 80, 24, THEMES[0]!));
  const ls = lines(out);
  assert.equal(ls[1]!.trim(), '');
  assert.match(out, /하다 만 task가 없습니다/);
  assert.match(out, /착수한 에픽이 없습니다/);
  assert.doesNotMatch(out, /STALE|PROPOSALS|TODO|BACKLOG|PARKED|DUMP|DONE/);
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
  const out = strip(draw(fixture('nasty', NOW), 80, 40, THEMES[0]!));
  const ls = lines(out);
  const i = ls.findIndex((l) => l.includes('↩     cd'));
  assert.ok(i > 0);
  const cmd = [ls[i]!.replace(/^ +↩ +/, ''), ...ls.slice(i + 1).filter((l) => /^ {14}\S/.test(l)).map((l) => l.trim())].join('');
  const want = `cd '/Users/someone/work/분해된한글제목/아주/깊은/폴더/${'긴이름'.repeat(8)}' && claude --resume 0123456789abcdef-${'z'.repeat(40)}`;
  assert.equal(cmd.replaceAll(' ', ''), want.replaceAll(' ', ''), '꺾은 줄을 이으면 명령 전체(꺾은 자리의 빈칸만 빠짐)');
  const cont = ls.slice(i + 1).findIndex((l) => !/^ {14}\S/.test(l));
  for (const l of ls.slice(i, i + 1 + cont)) assert.doesNotMatch(l, /…/);
  assert.ok(cont >= 2, '80칸에서 두 줄 넘게 꺾인다');
});

test('화면이 60칸이나 12줄보다 작으면 안내만', () => {
  for (const [cols, rows] of [[59, 30], [120, 11], [30, 5], [1, 1]] as const) {
    const out = draw(fixture('typical', NOW), cols, rows, THEMES[0]!);
    checkShape(out, cols, rows, `${cols}x${rows}`);
    if (cols >= 20) assert.match(strip(out), /화면이 너무 작습니다/);
    assert.doesNotMatch(strip(out), /LEFT OPEN/);
  }
});

test('닿지 못함: 마지막 내용을 두고 머리 줄에 표시한다. 처음부터 못 읽으면 안내', () => {
  const v = fixture('typical', NOW);
  const out = strip(draw(v, 120, 30, THEMES[0]!, {}, { status: { ok: false, changedAt: null } }));
  assert.match(lines(out)[0]!, /✕ 닿지 못함/);
  assert.doesNotMatch(lines(out)[0]!, /LIVE/);
  assert.match(out, /용어집 초안/);
  const none = strip(draw(null, 120, 30, THEMES[0]!, {}, { status: { ok: false, changedAt: null } }));
  assert.match(none, /보드를 읽지 못했습니다/);
  assert.match(lines(none)[0]!, /✕ 닿지 못함/);
  const flash = strip(draw(v, 120, 30, THEMES[0]!, {}, { status: { ok: true, changedAt: NOW.getTime() - 1500 } }));
  assert.match(lines(flash)[0]!, /↻ 갱신됨/);
  const after = strip(draw(v, 120, 30, THEMES[0]!, {}, { status: { ok: true, changedAt: NOW.getTime() - 2500 } }));
  assert.match(lines(after)[0]!, /● LIVE/);
});

test('terminal theme: 색 값을 쓰지 않는다. NO_COLOR면 ANSI 색까지 빼고 굵게, dim, inverse만', () => {
  const v = fixture('typical', NOW);
  const term = draw(v, 120, 40, makeTheme('terminal'));
  assert.doesNotMatch(term, /\u001b\[[0-9;]*(38|48);[25];/);
  assert.match(term, /\u001b\[32m/);   // ok = green
  const plain = draw(v, 120, 40, makeTheme('terminal', true));
  assert.doesNotMatch(plain, /\u001b\[(3[0-7]|9[0-7]|4[0-7]|38|48)[;m]/);
  for (const code of ['1', '2', '7']) assert.match(plain, new RegExp(`\\u001b\\[${code}m`), `SGR ${code}가 남는다`);
});

test('terminal theme의 강조: dim은 faint와 line에만 있고 줄 전체로 번지지 않는다', () => {
  for (const noColor of [false, true]) {
    const ls = lines(draw(fixture('typical', NOW), 120, 40, makeTheme('terminal', noColor), { focus: 'board' }));
    /** 글 s의 보이는 글자가 모두 dim과 bold가 그 값인가 */
    const role = (s: string, dim: boolean, bold: boolean, n = Infinity) => {
      for (const l of ls) {
        const cs = cells(l);
        const at = cs.map((c) => c.ch).join('').indexOf(s);
        if (at < 0) continue;
        const vs = cs.slice(at, at + [...s].length).slice(0, n).filter((c) => c.ch.trim());
        assert.ok(vs.every((c) => c.dim === dim && c.bold === bold), `${s}(noColor ${noColor}): dim ${vs.map((c) => c.dim).join(' ')} bold ${vs.map((c) => c.bold).join(' ')}`);
        return;
      }
      throw new Error(`없음: ${s}`);
    };
    role('KOGUMA', false, true);
    role('정산 대사 쿼리 고치기', false, false);   // 머리 둘째 줄(지금)의 자리는 text
    role('NOW   정산', false, false, 3);
    role('월말 정산 자동화', false, true);
    role('PARK  센서', false, false, 4);
    role('사진 정리 스크립트', false, false);
    role('하다 만 task', true, false);
    role('끝의 조건', true, false);
    role('│', true, false);
    role('tab 영역', true, false);
  }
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
  assert.doesNotMatch(b.buf, /\u001b\[(3[0-7]|38)[;m]/, 'NO_COLOR는 --theme보다 앞선다');
  const c = await outOf({ once: true, no_color: true, theme: 'light' });
  assert.doesNotMatch(c.buf, /\u001b\[(3[0-7]|38)[;m]/);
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

test('강조 표: 상태 라벨 다섯과 역할별 색, 굵게는 strong에만', () => {
  const p = { strong: 'rgb(242,242,242)', text: 'rgb(184,184,184)', faint: 'rgb(133,133,133)', line: 'rgb(85,85,85)', ok: 'rgb(108,203,126)', warn: 'rgb(229,180,84)', bad: 'rgb(240,112,106)' };
  const ls = lines(draw(fixture('typical', NOW), 120, 40, THEMES[0]!, { focus: 'board' }));
  const text = ls.map(strip).join('\n');
  for (const re of [/ {3}DONE {2}지금 정산 흐름 파악/, / {3}TODO {2}대사 결과 알림/, / {3}PARK {2}센서 자리 옮기기 {2}· 알림이 되고 나면/, / {3}OPEN {2}물 주기 알림 설정/]) assert.match(text, re);
  /** 줄에서 글 s가 시작하는 자리의 cell들 */
  const find = (s: string, from = 0) => {
    for (const l of ls.slice(from)) {
      const cs = cells(l);
      const joined = cs.map((c) => c.ch).join('');
      const at = joined.indexOf(s);
      if (at >= 0) return cs.slice(at, at + [...s].length);
    }
    throw new Error(`없음: ${s}`);
  };
  /** 글 s(앞의 n글자만 보려면 n)의 보이는 글자가 모두 want 색이고 굵기가 bold인가 */
  const role = (s: string, want: string, bold = false, n = Infinity) => {
    const cs = find(s).slice(0, n).filter((c) => c.ch.trim());
    assert.ok(cs.every((c) => c.fg === want), `${s}: ${cs.map((c) => c.fg).join(' ')} != ${want}`);
    assert.ok(cs.every((c) => c.bold === bold), `${s}: 굵게 ${bold}`);
  };
  role('KOGUMA', p.strong, true);
  role('● LIVE', p.ok);
  role('NOW   정산', p.ok, false, 3);
  role('정산 대사 쿼리 고치기', p.text);   // 머리 둘째 줄(지금)
  role('OPEN  용어집', p.warn, false, 4);
  role('PARK  센서', p.text, false, 4);
  role('DONE  지금', p.faint, false, 4);
  role('지금 정산 흐름 파악', p.faint);
  role('쪼개는 중', p.warn);
  role('사유 대기', p.warn);
  role('월말 정산 자동화', p.strong, true);
  role('끝의 조건', p.faint);
  role('하다 만 task', p.faint);
  role('용어집 초안', p.strong, true);     // 고른 하다 만 task(focus가 BOARD라 반전 없음)
  role('물 주기 알림 설정', p.strong, true); // 고르지 않은 하다 만 task
  role('사진 정리 스크립트', p.text);       // 제안의 글
  role('│', p.line);
  role('tab 영역', p.faint);
  // TRAIL의 도착지는 보통 글자(굵게 없음)
  const trailDest = ls.map((l) => cells(l)).find((cs) => cs.map((c) => c.ch).join('').includes('⇄ ledger'))!;
  const at = trailDest.map((c) => c.ch).join('').indexOf('⇄ ledger') + 2;
  assert.ok(trailDest.slice(at, at + 6).every((c) => c.fg === p.text && !c.bold));
  // 굵게는 strong 색에만
  for (const l of ls) for (const c of cells(l)) if (c.bold && c.ch.trim() && !c.bg) assert.equal(c.fg, p.strong, `굵은 ${c.ch}`);
  // 닿지 못함은 bad
  const off = lines(draw(fixture('typical', NOW), 120, 40, THEMES[0]!, {}, { status: { ok: false, changedAt: null } }));
  const cs = cells(off[0]!);
  const i = cs.map((c) => c.ch).join('').indexOf('✕ 닿지 못함');
  assert.ok(cs.slice(i, i + 7).filter((c) => c.ch.trim()).every((c) => c.fg === p.bad));
});
