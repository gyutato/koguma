// read.js: view(계약 6절)의 필드 이름과 모양, show, trail, count, where.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { call, fresh, later } from './helper.ts';
import { host, now, tx } from '../src/db.ts';
import * as B from '../src/board.ts';
import { ops } from '../src/ops/read.ts';
import { obj } from '../src/narrow.ts';
import type { Args, Ctx } from '../src/types.ts';

function ctxOf(db: DatabaseSync): Ctx { return { db, now: now(), host: host() }; }
const keys = (o: unknown) => Object.keys(obj(o)).sort();
const prompt = (id: string) => call('hook.prompt', { session_id: id, host: 'mac', prompt: '입력' });
async function work(id: string, opts: Args) {
  await prompt(id);
  const r = await call('session.bind', { session: id, ...opts });
  await call('hook.stop', { session_id: id });
  return r;
}

/**
 * W1과 비슷한 보드: Doing 둘, Todo, Backlog, Done 하나씩, 버린 에픽 하나,
 * 하다 만 task 둘, 내려놓은 task 둘(하나는 오래됨), 제안 둘(task 미정, 보드 밖), 덤프 하나, 전환 셋.
 */
async function board() {
  const { db } = fresh('2026-12-16T00:00:00Z');
  const c = ctxOf(db);
  const ids = tx(db, true, () => {
    const e1 = B.createEpic(c, { project: 'rest-api', title: '코드베이스 개선', done_when: '구조 문서가 있다' });
    const designed = B.createTask(c, { epic_id: e1.id, title: '설계 방향 정리' });
    db.prepare("UPDATE task SET state = 'done', closed_at = ? WHERE id = ?").run(c.now, designed.id);
    const t1 = B.createTask(c, { epic_id: e1.id, title: 'trace 추적', next_step: '요청 한 건의 경로를 끝까지 따라가기', next_why: '어디서 끊기는지 알아야 함' });
    const doc = B.createTask(c, { epic_id: e1.id, title: '문서화', next_step: '목차부터 적기' });
    const dropped = B.createTask(c, { epic_id: e1.id, title: '버린 일' });
    db.prepare("UPDATE task SET state = 'drop' WHERE id = ?").run(dropped.id);
    const e2 = B.createEpic(c, { project: 'qua', title: '장기 task 추적기', done_when: 'MVP를 일주일 쓴다' });
    const t3 = B.createTask(c, { epic_id: e2.id, title: 'sqlite 추적기 구상', next_step: '상태 표 초안 적기' });
    const skill = B.createTask(c, { epic_id: e2.id, title: 'skill 두 벌 정리' });
    const todo = B.createEpic(c, { project: 'olivvy', title: '보드 2차', done_when: '정리 절차가 돈다' });
    const backlog = B.createEpic(c, { project: 'agent-vm', title: 'agent-vm 정리', done_when: '문서가 있다', status: 'backlog' });
    B.createTask(c, { epic_id: backlog.id, title: '현황 보기' });
    const fin = B.createEpic(c, { project: 'olivvy', title: '칸반 artifact', done_when: '게시' });
    const pub = B.createTask(c, { epic_id: fin.id, title: '게시하기' });
    db.prepare("UPDATE task SET state = 'done', closed_at = ? WHERE id = ?").run(c.now, pub.id);
    B.closeEpic(c, fin.id, 'done');
    const gone = B.createEpic(c, { project: 'olivvy', title: '버린 에픽', done_when: 'x' });
    B.closeEpic(c, gone.id, 'dropped');
    db.prepare("INSERT INTO dump_item (text, created_at) VALUES ('북마크읽기', ?)").run(c.now);
    return { e1: e1.id, e2: e2.id, t1: t1.id, doc: doc.id, t3: t3.id, skill: skill.id, todo: todo.id, backlog: backlog.id, fin: fin.id, designed: designed.id };
  });

  await call('local.session', { session_id: 'A', cwd: "/work/rest api's", transcript_path: '/t/a.jsonl' });
  await work('A', { task: `t${ids.t1}` });
  // 내려놓은 task: 하나는 8일 전(오래됨), 하나는 방금
  db.prepare("UPDATE task SET state = 'park', parked_at = '2026-12-08T00:00:00.000Z', resume_when = '구조 파악이 끝나면' WHERE id = ?").run(ids.doc);
  db.prepare("UPDATE task SET state = 'park', parked_at = ?, resume_when = '다음 주' WHERE id = ?").run(now(), ids.skill);
  later(30);
  await work('B', { task: `t${ids.t3}` });                                          // s1: t1 → t3
  await call('switch.reason', { session: 'B', _: ['trace 보다가 구조가 떠오름'] });
  later(15);
  await work('C', { epic: `e${ids.e1}`, propose: '에러 응답 형식 통일' });          // s2: t3 → task 미정
  later(5);
  await work('D', { off_board: true, propose: '북마크 요약 알림 봇' });             // s3: task 미정 → 보드 밖
  later(12);
  return { db, ids };
}

test('view: 계약 6절의 필드 이름과 모양', async () => {
  const { ids } = await board();
  const v = await call('view', {});

  assert.deepEqual(keys(v), ['backlog', 'counts', 'doing', 'done', 'dump', 'generated_at', 'host', 'last_board_task',
    'left_open', 'n', 'now', 'parked', 'projects', 'proposals', 'rev', 'todo', 'trail']);
  assert.equal(typeof v.rev, 'number');
  assert.equal(v.generated_at, now());
  assert.equal(v.host, 'mac');
  assert.deepEqual(v.n, { total: 5, open: 2, proposals: 2, unassigned: 1, stale_park: 1 });
  assert.equal(v.n.total, v.n.open + v.n.proposals + v.n.stale_park);

  assert.deepEqual(keys(v.now), ['epic', 'epic_id', 'kind', 'label', 'project', 'session_id', 'since', 'task', 'task_id']);
  assert.deepEqual([v.now?.kind, v.now?.session_id, v.now?.project], ['off_board', 'D', null]);
  assert.deepEqual(v.last_board_task, { task_id: `t${ids.t3}`, project: 'qua', epic: '장기 task 추적기', task: 'sqlite 추적기 구상' });

  // trail: 최근 것부터
  assert.deepEqual(v.trail.map((w) => [w.id, w.kind]), [['s3', 'switch'], ['s2', 'switch'], ['s1', 'switch']]);
  for (const w of v.trail) {
    assert.deepEqual(keys(w), ['at', 'from', 'id', 'kind', 'reason', 'reason_source', 'to']);
    for (const k of ['kind', 'project', 'epic', 'task']) assert.ok(w.from && k in w.from, k);
    for (const k of ['kind', 'project', 'epic', 'task', 'label']) assert.ok(w.to && k in w.to, k);
  }
  assert.deepEqual([v.trail[0]?.from?.kind, v.trail[0]?.from?.label, v.trail[0]?.to?.kind, v.trail[0]?.to?.label],
    ['unassigned', '에러 응답 형식 통일', 'off_board', '북마크 요약 알림 봇']);
  assert.deepEqual([v.trail[2]?.from?.task, v.trail[2]?.to?.task, v.trail[2]?.to?.label, v.trail[2]?.reason, v.trail[2]?.reason_source],
    ['trace 추적', 'sqlite 추적기 구상', null, 'trace 보다가 구조가 떠오름', 'inferred']);
  assert.equal(v.trail[0]?.reason, null);
  assert.equal(v.trail[0]?.reason_source, null);

  // left_open: 최근에 떠난 순, 돌아가는 방법
  assert.deepEqual(v.left_open.map((t) => t.title), ['sqlite 추적기 구상', 'trace 추적']);
  for (const t of v.left_open) {
    assert.deepEqual(keys(t), ['epic', 'epic_id', 'left_at', 'next_step', 'next_why', 'project', 'return', 'task_id', 'title']);
    assert.deepEqual(keys(t.return), ['command', 'here', 'host', 'session_id']);
  }
  assert.deepEqual(v.left_open[1]?.return, { host: 'mac', here: true, session_id: 'A', command: "cd '/work/rest api'\\''s' && claude --resume A" });
  assert.deepEqual(v.left_open[0]?.return, { host: 'mac', here: true, session_id: 'B', command: 'claude --resume B' });
  assert.deepEqual([v.left_open[1]?.epic, v.left_open[1]?.epic_id, v.left_open[1]?.next_why], ['코드베이스 개선', `e${ids.e1}`, '어디서 끊기는지 알아야 함']);

  // doing: 버린 task는 빠진다
  assert.deepEqual(v.doing.map((e) => e.epic_id), [`e${ids.e1}`, `e${ids.e2}`]);
  const [e1, e2] = v.doing;
  assert.deepEqual(keys(e1), ['done_when', 'epic_id', 'progress', 'project', 'tasks', 'title', 'unassigned']);
  assert.deepEqual([e1?.progress, e1?.unassigned], [{ done: 1, total: 3 }, 1]);
  assert.deepEqual(e1?.tasks.map((t) => [t.title, t.state]), [['설계 방향 정리', 'done'], ['trace 추적', 'open'], ['문서화', 'park']]);
  assert.deepEqual(keys(e1?.tasks[0]), ['next_step', 'next_why', 'resume_when', 'state', 'task_id', 'title']);
  assert.equal(e1?.tasks[2]?.resume_when, '구조 파악이 끝나면');
  assert.deepEqual([e2?.progress, e2?.unassigned], [{ done: 0, total: 2 }, 0]);

  assert.deepEqual(v.todo, [{ epic_id: `e${ids.todo}`, project: 'olivvy', title: '보드 2차', task_count: 0 }]);
  assert.deepEqual(v.backlog, [{ epic_id: `e${ids.backlog}`, project: 'agent-vm', title: 'agent-vm 정리', task_count: 1 }]);
  assert.equal(v.done.length, 1);
  assert.deepEqual(keys(v.done[0]), ['closed_at', 'epic_id', 'progress', 'project', 'title']);
  assert.deepEqual([v.done[0]?.epic_id, v.done[0]?.progress], [`e${ids.fin}`, { done: null, total: 1 }]);
  assert.ok(![...v.doing, ...v.todo, ...v.backlog, ...v.done].some((e) => e.title === '버린 에픽'));

  assert.deepEqual(v.proposals.map((r) => [r.id, r.kind, r.source, r.epic, r.project]),
    [['r1', 'task', 'unassigned', '코드베이스 개선', 'rest-api'], ['r2', 'epic', 'off_board', null, null]]);
  assert.deepEqual(keys(v.proposals[0]), ['created_at', 'epic', 'id', 'kind', 'project', 'source', 'text']);
  assert.deepEqual(v.dump, [{ id: 'd1', text: '북마크읽기' }]);

  assert.deepEqual(v.parked.map((t) => [t.title, t.stale]), [['문서화', true], ['skill 두 벌 정리', false]]);
  assert.deepEqual(keys(v.parked[0]), ['epic', 'next_step', 'parked_at', 'project', 'resume_when', 'stale', 'task_id', 'title']);
  assert.deepEqual(v.counts, { proposals: 2, dump: 1, parked: 2, todo: 1, backlog: 1, done: 1 });
});

test('view: 빈 보드, 지금이 task이면 last_board_task는 null, 닫힌 task는 마지막 task가 아니다', async () => {
  const { db } = fresh();
  let v = await call('view', {});
  assert.equal(v.now, null);
  assert.equal(v.last_board_task, null);
  assert.deepEqual(v.trail, []);

  const c = ctxOf(db);
  const [t1, t2] = tx(db, true, () => {
    const e = B.createEpic(c, { project: 'p', title: '에픽', done_when: '끝' });
    return [B.createTask(c, { epic_id: e.id, title: '하나' }).id, B.createTask(c, { epic_id: e.id, title: '둘' }).id];
  });
  await work('A', { task: `t${t1}` });
  later(15);
  await work('B', { task: `t${t2}` });
  v = await call('view', {});
  assert.equal(v.now?.kind, 'task');
  assert.equal(v.now?.task, '둘');
  assert.equal(v.last_board_task, null);

  later(1);
  await work('C', { off_board: true, propose: '딴생각' });
  assert.equal((await call('view', {})).last_board_task?.task, '둘');
  db.prepare("UPDATE task SET state = 'done' WHERE id = ?").run(t2);
  assert.equal((await call('view', {})).last_board_task?.task, '하나');
});

test('count: 텍스트와 --json(view.n과 같음)', async () => {
  await board();
  const n = await call('count', {});
  assert.deepEqual(n, (await call('view', {})).n);
  assert.equal(ops.count.text(n), '정리할 것 5 (하다 만 task 2, 제안 2, 오래 내려놓음 1)');
});

test('where: 돌아가는 방법. command는 같은 머신일 때만', async () => {
  const { ids } = await board();
  let r = await call('where', { _: [`t${ids.t1}`] });
  assert.deepEqual(keys(r), ['next_step', 'next_why', 'sessions', 'task']);
  assert.deepEqual([r.task.task_id, r.task.title, r.next_step], [`t${ids.t1}`, 'trace 추적', '요청 한 건의 경로를 끝까지 따라가기']);
  assert.equal(r.sessions.length, 1);
  for (const k of ['session_id', 'host', 'last_at', 'here', 'command']) assert.ok(r.sessions[0] && k in r.sessions[0], k);
  assert.deepEqual([r.sessions[0]?.session_id, r.sessions[0]?.here, r.sessions[0]?.command], ['A', true, "cd '/work/rest api'\\''s' && claude --resume A"]);

  process.env.KOGUMA_HOST = 'vm';
  try {
    r = await call('where', { _: [String(ids.t1)] });
    assert.deepEqual([r.sessions[0]?.host, r.sessions[0]?.here, r.sessions[0]?.command], ['mac', false, null]);
  } finally { process.env.KOGUMA_HOST = 'mac'; }
  await assert.rejects(call('where', { _: ['t999'] }), { code: 'not_found' });
});

test('trail: limit과 텍스트', async () => {
  await board();
  const r = await call('trail', { limit: '2' });
  assert.deepEqual(r.trail.map((w) => w.id), ['s3', 's2']);
  const text = ops.trail.text(await call('trail', {}));
  assert.match(text, /rest-api \/ 코드베이스 개선 \(task 미정: 에러 응답 형식 통일\) → 보드 밖 "북마크 요약 알림 봇"/);
  assert.match(text, /rest-api \/ trace 추적 → qua \/ sqlite 추적기 구상 {2}"trace 보다가 구조가 떠오름"/);
  await assert.rejects(call('trail', { limit: '0' }), { code: 'invalid' });
  await assert.rejects(call('trail', { limit: 'x' }), { code: 'invalid' });
});

test('show: W1의 순서(최근 전환, 하다 만 task, Doing, Todo, Backlog, Done, 구석의 수)', async () => {
  await board();
  const text = ops.show.text(await call('show', {}));
  const heads = ['\n최근 전환 3', '\n하다 만 task 2', '\nDoing 2', '\nTodo 1', '\nBacklog 1', '\nDone 1', '\n제안함 2 · 덤프 칸 1 · 내려놓은 task 2'];
  const pos = heads.map((h) => text.indexOf(h));
  assert.ok(pos.every((p) => p > 0), JSON.stringify(pos));
  assert.deepEqual([...pos].sort((a, b) => a - b), pos);
  assert.ok(text.startsWith('정리할 것 5 (하다 만 task 2, 제안 2, 오래 내려놓음 1)\n지금: 보드 밖 "북마크 요약 알림 봇" (12분째)'));
  assert.match(text, /OPEN {2}t\d+ trace 추적\n {12}다음: 요청 한 건의 경로를 끝까지 따라가기 \(왜: 어디서 끊기는지 알아야 함\)/);
  assert.match(text, /PARK {2}t\d+ 문서화\n {12}다음: 목차부터 적기 \(계기: 구조 파악이 끝나면\)/);
  assert.match(text, /task 미정 1건/);
  assert.match(text, /돌아가기: cd '\/work\/rest api'\\''s' && claude --resume A/);
  assert.match(text, /e\d+ {2}qua \/ 장기 task 추적기 {2}끝냄 0, 남음 2/);
  assert.match(text, /e\d+ {2}rest-api \/ 코드베이스 개선 {2}끝냄 1, 남음 2/);
});

test('trail의 보드 밖: 그 제안이 채택되었으면 그 에픽이 adopted다. 같은 글로 두 번 낸 제안도 같다', async () => {
  const { db } = fresh('2026-12-16T00:00:00Z');
  await work('A', { off_board: true, propose: '알림 봇' });
  later(10);
  await work('B', { off_board: true, propose: '사진 정리' });
  later(10);
  await work('C', { off_board: true, propose: '알림 봇' });
  const offs = async () => ops.view.run(ctxOf(db)).trail.map((w) => [w.to?.label, w.to?.adopted]);
  for (const [, adopted] of await offs()) assert.equal(adopted, null);
  const e = tx(db, true, () => B.createEpic(ctxOf(db), { project: 'bots', title: '알림', done_when: '온다' }));
  const t = tx(db, true, () => B.createTask(ctxOf(db), { epic_id: e.id, title: '형식' }));
  const adopt = db.prepare("UPDATE proposal SET state = 'adopted', adopted_ref = ? WHERE id = (SELECT min(id) FROM proposal WHERE text = ?)");
  adopt.run(`e${e.id}`, '알림 봇');
  adopt.run(`t${t.id}`, '사진 정리');
  const to = { epic_id: `e${e.id}`, project: 'bots' };
  const got = await offs();
  assert.ok(got.length >= 2);
  for (const [label, adopted] of got) assert.deepEqual(adopted, to, `${label}`);
});

test('task를 끝내 자리가 빈 뒤 시작한 일: 떠나온 곳 없는 start로 기록되고, now의 label은 그 세션이 낸 제안의 글이다', async () => {
  const { db, ids } = await board();
  await work('B', { task: `t${ids.t3}` });
  await call('task.done', { session: 'B' });
  const before = ops.view.run(ctxOf(db));
  assert.equal(before.now, null);
  later(12);
  const r = await work('E', { off_board: true, propose: '사진 정리' });
  assert.ok('verdict' in r && r.verdict === 'same' && r.needs_reason === false, '판정은 그대로이고 사유를 묻지 않는다');
  const v = ops.view.run(ctxOf(db));
  assert.equal(v.trail.length, before.trail.length + 1);
  assert.deepEqual([v.trail[0]?.kind, v.trail[0]?.from, v.trail[0]?.to?.label], ['start', null, '사진 정리']);
  assert.deepEqual([v.now?.kind, v.now?.session_id, v.now?.label], ['off_board', 'E', '사진 정리']);
});
