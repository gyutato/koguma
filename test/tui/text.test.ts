// tidy, 폭, 줄 꺾기, 시간과 자리의 형식.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import stringWidth from 'string-width';
import { ago, clock, padStartCells, placeText, tidy, trailTime, width, wrapCells } from '../../src/tui/text.ts';

test('tidy: NFC, 제어문자는 빈칸, ZWJ와 VS15/VS16과 피부색 수식자는 뺀다', () => {
  assert.equal(tidy('한글'.normalize('NFD')), '한글');
  assert.equal(tidy('a\nb\tc\rd\u0007e\u001b[31mf\u009bg\u007fh\u0000i'), 'a b c d e [31mf g h i');
  assert.equal(tidy('👨‍👩‍👧‍👦'), '👨👩👧👦');
  assert.equal(tidy('🏳️‍🌈 ❤️ 👍🏽 ☺︎'), '🏳🌈 ❤ 👍 ☺');
  assert.equal(tidy('\u001b]8;;http://x\u0007링크\u001b]8;;\u0007'), ' ]8;;http://x 링크 ]8;; ');
  assert.equal(tidy(null), '');
  assert.equal(tidy(undefined), '');
  assert.equal(tidy('그대로 ⚡✅'), '그대로 ⚡✅');
});

test('tidy를 거친 글은 ink(string-width)와 code point마다 센 폭이 같다', () => {
  const naive = (s: string) => [...s].reduce((n, ch) => n + stringWidth(ch), 0);
  for (const s of ['👨‍👩‍👧‍👦 가족', '🏳️‍🌈', '👍🏽', '❤️', '한글'.normalize('NFD'), '⚡✅☕🍠', 'café']) {
    const t = tidy(s);
    assert.equal(width(t), naive(t), `${JSON.stringify(s)} → ${JSON.stringify(t)}`);
  }
});

test('wrapCells: 폭 안에서 빈칸에서 꺾고, 빈칸이 없으면 칸에 맞춰 자른다', () => {
  const cmd = "cd '/Users/someone/work/inbox' && claude --resume 5f0c2d7e-1111-4a2b-9c3d-000000000001";
  const ls = wrapCells(cmd, 50);
  assert.deepEqual(ls, ["cd '/Users/someone/work/inbox' && claude --resume", '5f0c2d7e-1111-4a2b-9c3d-000000000001']);
  for (const w of [10, 13, 20, 33]) for (const l of wrapCells(cmd, w)) assert.ok(width(l) <= w, `${w}: ${l}`);
  const kor = '긴이름'.repeat(10);
  const kl = wrapCells(kor, 9);
  assert.ok(kl.every((l) => width(l) <= 9));
  assert.equal(kl.join(''), kor);
  assert.deepEqual(wrapCells('   ', 10), []);
  assert.deepEqual(wrapCells('짧음', 10), ['짧음']);
});

test('지난 시간: 방금, 분, 시간(48시간까지), 일', () => {
  const now = new Date('2026-12-18T12:00:00Z');
  const at = (min: number) => new Date(now.getTime() - min * 60000).toISOString();
  assert.equal(ago(at(0.5), now), '방금');
  assert.equal(ago(at(12), now), '12m');
  assert.equal(ago(at(59), now), '59m');
  assert.equal(ago(at(60), now), '1h');
  assert.equal(ago(at(60 * 22), now), '22h');
  assert.equal(ago(at(60 * 47), now), '47h');
  assert.equal(ago(at(60 * 48), now), '2d');
  assert.equal(ago(at(60 * 24 * 3), now), '3d');
  assert.equal(ago(null, now), '');
  assert.equal(ago('not a date', now), '');
  assert.equal(ago(at(-5), now), '방금', '미래 시각은 0으로');
});

test('TRAIL의 시간: 오늘이면 HH:MM, 아니면 지난 시간. 오른쪽 맞춤 5칸', () => {
  const now = new Date(2026, 11, 18, 16, 10);
  assert.equal(trailTime(new Date(2026, 11, 18, 15, 58).toISOString(), now), '15:58');
  assert.equal(trailTime(new Date(2026, 11, 17, 18, 10).toISOString(), now), '22h');
  assert.equal(trailTime(new Date(2026, 11, 15, 16, 10).toISOString(), now), '3d');
  assert.equal(clock(new Date(2026, 0, 2, 3, 4)), '03:04');
  assert.equal(padStartCells('22h', 5), '  22h');
  assert.equal(padStartCells('방금', 5), ' 방금');
  assert.equal(padStartCells('123456', 5), '123456');
});

test('자리의 글: task, task 미정, 보드 밖(제안의 글)', () => {
  assert.equal(placeText({ kind: 'task', project: 'p', epic: 'e', task: 't\n둘' }), 'p / t 둘');
  assert.equal(placeText({ kind: 'unassigned', project: 'p', epic: 'e', task: null }), 'p / e (task 미정)');
  assert.equal(placeText({ kind: 'off_board', project: null, epic: null, task: null, label: '봇' }), '보드 밖: 봇');
  assert.equal(placeText({ kind: 'off_board', project: null, epic: null, task: null }, '대신'), '보드 밖: 대신');
  assert.equal(placeText({ kind: 'off_board', project: null, epic: null, task: null }), '보드 밖');
  assert.equal(placeText(null), '');
});
