// TUI의 그리기: 어떤 폭에서도 모든 줄이 정확히 그 폭이어야 한다(한글은 두 칸).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render, attentionItems, ago } from '../src/tui/render.js';
import { fit, seg, strip, width, wrap } from '../src/tui/text.js';
import { itemKey } from '../src/tui/render.js';

const NOW = '2026-12-18T06:00:00.000Z';
const view = {
  rev: 41, generated_at: NOW, host: 'mac', n: { total: 3, open: 1, proposals: 1, unassigned: 0, stale_park: 1 },
  now: { kind: 'off_board', label: '북마크 요약 알림 봇', since: '2026-12-18T05:48:00.000Z' },
  last_board_task: { task_id: 't1', project: 'rest-api', epic: '코드베이스 개선', task: 'trace 추적' },
  trail: [
    { id: 's2', at: '2026-12-18T05:48:00.000Z', kind: 'switch', from: { kind: 'task', project: 'rest-api', epic: '코드베이스 개선', task: 'trace 추적' }, to: { kind: 'off_board', label: '북마크 요약 알림 봇' }, reason: null, reason_source: null },
    { id: 's1', at: '2026-12-16T05:00:00.000Z', kind: 'start', from: null, to: { kind: 'task', project: 'rest-api', epic: '코드베이스 개선', task: 'trace 추적' }, reason: 'trace 보다가 추적기 구조가 떠오름', reason_source: 'inferred' },
  ],
  left_open: [{ task_id: 't1', project: 'rest-api', epic: '코드베이스 개선', epic_id: 'e1', title: 'trace 추적', left_at: '2026-12-18T05:22:00.000Z',
    next_step: 'gateway에서 끊기는 지점부터 로그를 따라간다. 요청 id가 사라지는 구간을 먼저 좁힌다', next_why: '요청 id가 중간에 사라진다',
    return: { host: 'mac', here: true, session_id: 'abcdef0123456789', command: "cd '/Users/someone/work/rest-api' && claude --resume abcdef0123456789" } }],
  doing: [
    { epic_id: 'e1', project: 'rest-api', title: '코드베이스 개선', done_when: '구조 문서가 있다', split_done: true, progress: { done: 1, total: 3 }, unassigned: 1,
      tasks: [{ task_id: 't0', title: '설계 방향 정리', state: 'done' }, { task_id: 't1', title: 'trace 추적', state: 'open', next_step: '경로 따라가기' }, { task_id: 't2', title: '정의 정리', state: 'todo' }] },
    { epic_id: 'e2', project: 'inbox', title: '아주 긴 제목 '.repeat(12), done_when: null, split_done: false, progress: { done: null, total: 2 }, unassigned: 0, tasks: [{ task_id: 't3', title: 'emoji 🍠 섞인 task', state: 'now' }] },
  ],
  todo: [{ epic_id: 'e5', project: 'olivvy', title: '칸반', task_count: 0 }], backlog: [],
  done: [{ epic_id: 'e9', project: 'olivvy', title: '끝난 것', progress: { done: null, total: 4 }, closed_at: NOW }],
  proposals: [{ id: 'r2', text: '북마크 요약 알림 봇', kind: 'epic', source: 'off_board', epic: null, project: null, created_at: '2026-12-18T05:48:00.000Z' }],
  dump: [{ id: 'd1', text: '북마크읽기' }, { id: 'd2', text: '책상 정리' }], parked: [{ task_id: 't8', project: 'qua', epic: '추적기', title: '문서화', parked_at: '2026-12-01T00:00:00.000Z', stale: true, next_step: '목차부터', resume_when: '구조 파악이 끝나면' }],
  counts: { proposals: 1, dump: 0, parked: 1, todo: 1, backlog: 0, done: 1 },
};
const ui = (cols, rows, more = {}) => ({ cols, rows, now: NOW, focus: 'attn', scroll: { board: 0, trail: 0 }, sel: 0, narrowMain: 'board', status: { ok: true }, toast: null, ...more });

test('모든 줄이 화면 폭과 같고 줄 수가 화면 높이와 같다', () => {
  for (const [cols, rows] of [[60, 20], [80, 24], [99, 30], [100, 30], [120, 40], [200, 60]]) {
    for (const sel of [0, 1, 2]) for (const narrowMain of ['board', 'trail']) {
      const { lines } = render(view, ui(cols, rows, { sel, narrowMain, toast: sel ? '복사했습니다' : null }));
      assert.equal(lines.length, rows, `${cols}x${rows} 줄 수`);
      for (const [i, l] of lines.entries()) assert.equal(width(strip(l)), cols, `${cols}x${rows} ${i}번째 줄: ${strip(l)}`);
    }
  }
});

test('보드를 아직 읽지 못했거나 닿지 못해도 그린다', () => {
  for (const status of [{ ok: null }, { ok: false, error: 'locked' }]) {
    const { lines } = render(null, ui(90, 20, { status }));
    assert.equal(lines.length, 20);
    for (const l of lines) assert.equal(width(strip(l)), 90);
  }
  assert.match(strip(render(view, ui(120, 30, { status: { ok: false, readAt: NOW } })).lines[0]), /닿지 못함/);
});

test('정리할 것의 순서는 하다 만 것, 오래 내려놓은 것, 제안이고 선택한 것에 돌아갈 명령이 보인다', () => {
  assert.deepEqual(attentionItems(view).map((i) => i.kind), ['open', 'stale', 'prop']);
  const text = render(view, ui(140, 50)).lines.map(strip).join('\n');
  assert.match(text, /claude --resume abcdef0123456789/);
  assert.match(text, /제안함에 적음/);
  assert.match(text, /0\/2 +쪼개는 중/);
  assert.match(text, /북마크읽기, 책상 정리/);
  assert.doesNotMatch(text, /null/);
});

test('scroll 범위를 알려 주고 범위를 넘는 값은 끝에 맞춘다', () => {
  const r = render(view, ui(120, 12, { scroll: { board: 999, trail: 999 } }));
  assert.ok(r.meta.max.board > 0);
  assert.equal(r.lines.length, 12);
});

test('글자 폭, 자르기, 줄 나누기', () => {
  assert.equal(width('가a🍠'), 5);
  assert.equal(strip(fit([seg('가나다라마')], 6)), '가나… ');
  assert.equal(width(strip(fit([seg('abc'), seg('가나다')], 20))), 20);
  for (const l of wrap('긴 문장을 여러 줄로 나눈다 abc def ghi', 10)) assert.ok(width(l) <= 10);
  assert.equal(ago('2026-12-18T05:22:00.000Z', NOW), '38m');
});

test('두 칸 emoji, 풀어 쓴 한글, 제어문자가 섞여도 줄이 어긋나지 않는다', () => {
  assert.equal(width('✨✅❌⭐'), 8);
  assert.equal(width('한글'.normalize('NFD')), 4);
  const v = structuredClone(view);
  v.doing[0].title = '줄바꿈\n들어간 ✨ 에픽\t\x1b[31m';
  v.left_open[0].next_step = '첫 줄\n둘째 줄 ✅';
  v.left_open[0].title = '한글폴더'.normalize('NFD');
  const { lines } = render(v, ui(120, 30));
  assert.equal(lines.length, 30);
  for (const l of lines) { assert.equal(width(strip(l)), 120); assert.doesNotMatch(strip(l), /[\x00-\x1f]/); }
});

test('작은 화면과 항목의 key', () => {
  const r = render(view, ui(30, 5));
  assert.equal(r.lines.length, 5);
  for (const l of r.lines) assert.equal(width(strip(l)), 30);
  assert.deepEqual(attentionItems(view).map(itemKey), ['open:t1', 'stale:t8', 'prop:r2']);
});
