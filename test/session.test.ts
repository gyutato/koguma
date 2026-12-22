// session.js: hook의 판정(계약 7.1)과 작업 세션용 op(계약 5.3).
import test from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { call, fresh, later } from './helper.ts';
import { resolve } from '../src/cli.ts';
import { ops } from '../src/client.ts';
import { host, now, tx } from '../src/db.ts';
import * as B from '../src/board.ts';
import { get, obj, switchRow } from '../src/narrow.ts';
import { argvOf } from '../src/spec/command.ts';
import type { Args, Ctx } from '../src/types.ts';

function ctxOf(db: DatabaseSync): Ctx { return { db, now: now(), host: host() }; }

/** rest-api / 코드베이스 개선(t1 trace 추적, t2 정의 정리), qua / 장기 task 추적기(t3 sqlite 추적기 구상). */
function seed(db: DatabaseSync) {
  const c = ctxOf(db);
  return tx(db, true, () => {
    const e1 = B.createEpic(c, { project: 'rest-api', title: '코드베이스 개선', done_when: '구조 문서가 있다' });
    const t1 = B.createTask(c, { epic_id: e1.id, title: 'trace 추적', next_step: '요청 한 건의 경로를 끝까지 따라가기', next_why: '어디서 끊기는지 알아야 함' });
    const t2 = B.createTask(c, { epic_id: e1.id, title: '정의 정리' });
    const e2 = B.createEpic(c, { project: 'qua', title: '장기 task 추적기', done_when: 'MVP를 일주일 쓴다' });
    const t3 = B.createTask(c, { epic_id: e2.id, title: 'sqlite 추적기 구상', next_step: '상태 표 초안 적기' });
    return { e1: `e${e1.id}`, e2: `e${e2.id}`, t1: `t${t1.id}`, t2: `t${t2.id}`, t3: `t${t3.id}`, ids: { e1: e1.id, e2: e2.id, t1: t1.id, t2: t2.id, t3: t3.id } };
  });
}

const prompt = (id: string, extra: Args = {}) => call('hook.prompt', { session_id: id, host: 'mac', prompt: '입력', ...extra });
const bind = (id: string, opts: Args) => call('session.bind', { session: id, ...opts });
/** 연결하는 bind(--task, --epic, --off-board)의 결과는 판정 객체다. */
async function bound(id: string, opts: Args) {
  const r = await bind(id, opts);
  assert.ok('verdict' in r);
  return r;
}
const stop = (id: string) => call('hook.stop', { session_id: id });
/** 입력, 연결, 응답 끝을 한 번에. 응답을 마쳐야 wait_grace_min 뒤에 "일하는 중"에서 빠진다. */
async function work(id: string, opts: Args) {
  await prompt(id);
  const r = await bound(id, opts);
  await stop(id);
  return r;
}
const state = (db: DatabaseSync, id: number) => B.getTask(db, id).state;
const switches = (db: DatabaseSync) => db.prepare('SELECT * FROM switch ORDER BY id').all().map(switchRow);
const sess = (db: DatabaseSync, id: string) => db.prepare('SELECT * FROM session WHERE id = ?').get(id);

test('판정: unbound, 처음 연결(same), switch와 사유, same, return', async () => {
  const { db } = fresh();
  const s = seed(db);

  let r = await prompt('A');
  assert.equal(r.verdict, 'unbound');
  assert.equal(r.here, null);
  assert.equal(r.from, null);
  assert.equal(r.needs_reason, false);
  assert.ok(r.board);
  assert.equal(sess(db, 'A')?.responding, 1);

  r = await bound('A', { task: s.t1 });
  assert.equal(r.verdict, 'same');                       // FOCUS가 없던 처음: 전환을 기록하지 않는다
  assert.equal(r.switch_id, null);
  assert.equal(r.here?.task, 'trace 추적');
  assert.equal(r.here?.state_before, 'todo');
  assert.deepEqual(r.session, { id: 'A', kind: 'user', place: 'task', bound_by: 'inferred' });
  assert.equal('board' in r, false);
  assert.equal(state(db, s.ids.t1), 'now');
  assert.equal(B.getEpic(db, s.ids.e1).status, 'doing');
  await stop('A');

  later(30);
  assert.equal((await prompt('B')).verdict, 'unbound');
  r = await bound('B', { task: s.t3, by: 'asked' });
  assert.equal(r.verdict, 'switch');
  assert.equal(r.needs_reason, true);
  assert.equal(r.switch_id, 's1');
  assert.equal(r.session.bound_by, 'asked');
  assert.deepEqual(
    { task: r.from?.task, task_id: r.from?.task_id, minutes_ago: r.from?.minutes_ago, left_open: r.from?.left_open },
    { task: 'trace 추적', task_id: s.t1, minutes_ago: 30, left_open: true },
  );
  assert.equal(state(db, s.ids.t1), 'open');
  assert.equal(B.getTask(db, s.ids.t1).left_at, now());
  assert.deepEqual(r.n, { total: 1, open: 1, proposals: 0, unassigned: 0, stale_park: 0 });

  // 입력에서 읽힌 사유(기본 source inferred)
  const sr = await call('switch.reason', { session: 'B', _: ['trace 보다가 구조가 떠오름'] });
  assert.equal(sr.switch.id, 's1');
  assert.equal(sr.switch.reason, 'trace 보다가 구조가 떠오름');
  assert.equal(sr.switch.reason_source, 'inferred');
  assert.equal(sr.switch.from?.task, 'trace 추적');
  assert.equal(sr.switch.to?.task, 'sqlite 추적기 구상');

  later(2);
  r = await prompt('B');
  assert.equal(r.verdict, 'same');
  assert.equal(r.switch_id, null);
  assert.equal(r.here?.task, 'sqlite 추적기 구상');
  await stop('B');

  later(15);
  r = await prompt('A');                                 // 하다 만 task로 돌아옴
  assert.equal(r.verdict, 'return');
  assert.equal(r.needs_reason, false);
  assert.equal(r.here?.state_before, 'open');
  assert.equal(r.here?.next_step, '요청 한 건의 경로를 끝까지 따라가기');
  assert.equal(r.here?.next_why, '어디서 끊기는지 알아야 함');
  assert.equal(r.from?.task, 'sqlite 추적기 구상');
  assert.equal(state(db, s.ids.t1), 'now');
  assert.equal(state(db, s.ids.t3), 'open');
  assert.deepEqual(switches(db).map((w) => w.kind), ['switch', 'return']);
});

test('일하는 중인 세션(G-02): 떠나온 task를 하다 맒으로 바꾸지 않는다', async () => {
  const { db } = fresh();
  const s = seed(db);
  await prompt('A');
  await bind('A', { task: s.t1 });                        // 응답 중(responding = 1)

  later(5);
  let r = await work('B', { task: s.t3 });                // B는 이 시각에 응답을 마친다
  assert.equal(r.verdict, 'switch');
  assert.equal(r.from?.left_open, false);
  assert.equal(state(db, s.ids.t1), 'now');
  assert.equal(r.n.open, 0);

  // 응답을 마친 지 wait_grace_min(10분) 안이면 아직 일하는 중
  later(9);
  r = await prompt('A');
  assert.equal(r.verdict, 'switch');                      // t1은 하는 중이었으므로 돌아옴이 아니다
  assert.equal(r.from?.task, 'sqlite 추적기 구상');
  assert.equal(r.from?.left_open, false);
  assert.equal(state(db, s.ids.t3), 'now');
  await stop('A');

  // 10분이 지나면 일하는 중이 아니다
  later(10);
  r = await prompt('B');
  assert.equal(r.from?.task, 'trace 추적');
  assert.equal(r.from?.left_open, true);
  assert.equal(state(db, s.ids.t1), 'open');
});

test('일하는 중에 떠난 task는 그 세션이 멈추면 하다 맒이 되고, 돌아오면 돌아옴이다', async () => {
  const { db } = fresh();
  const s = seed(db);
  await work('A', { task: s.t1 });                        // A는 이 시각에 응답을 마친다
  later(3);
  let r = await work('B', { task: s.t3 });                // grace 안: t1은 하는 중으로 남는다
  assert.equal(r.verdict, 'switch');
  assert.equal(state(db, s.ids.t1), 'now');
  assert.equal(r.n.open, 0);

  later(30);                                              // B에서만 계속 일한다
  r = await prompt('B');
  assert.equal(r.verdict, 'same');
  assert.equal(state(db, s.ids.t1), 'open');              // A가 멈춘 지 grace를 넘었다
  assert.equal(r.n.open, 1);
  assert.equal(B.getTask(db, s.ids.t1).left_at, sess(db, 'A')?.last_response_at);
  await stop('B');

  later(20);
  r = await prompt('A');
  assert.equal(r.verdict, 'return');                      // 사유를 묻지 않는다
  assert.equal(r.needs_reason, false);
  assert.equal(state(db, s.ids.t1), 'now');
});

test('작업 세션에서 정리 대화를 열어도 그 세션은 작업 세션으로 남는다', async () => {
  const { db } = fresh();
  const s = seed(db);
  await work('A', { task: s.t1 });
  const r = await bind('A', { tidy: true });
  assert.equal(get(r, 'kept'), true);
  assert.equal(sess(db, 'A')?.kind, 'user');
  assert.equal(sess(db, 'A')?.place, 'task');
});

test('같은 세션이 다른 task로 다시 연결(FR-55): 그 세션은 떠나온 task의 "일하는 중"이 아니다', async () => {
  const { db } = fresh();
  const s = seed(db);
  await prompt('C');
  await bind('C', { task: s.t2 });                        // 응답 중
  later(3);
  assert.equal((await prompt('C')).verdict, 'same');
  const r = await bound('C', { task: s.t3 });
  assert.equal(r.verdict, 'switch');
  assert.equal(r.needs_reason, true);
  assert.equal(r.from?.task, '정의 정리');
  assert.equal(r.from?.left_open, true);
  assert.equal(state(db, s.ids.t2), 'open');
  assert.equal(state(db, s.ids.t3), 'now');
});

test('전환을 만들지 않는 세션: spawned, unrelated, tidy는 skip이고 FOCUS와 긴 공백을 건드리지 않는다', async () => {
  const { db } = fresh();
  const s = seed(db);
  await work('A', { task: s.t1 });
  const focusBefore = db.prepare('SELECT * FROM focus').get();

  // 부모를 아는 띄운 세션: 연결을 물려받고 세션 목록에 남는다
  let r = await prompt('K', { spawned: true, parent_session_id: 'A' });
  assert.equal(r.verdict, 'skip');
  assert.equal(r.here, null);
  assert.deepEqual(r.session, { id: 'K', kind: 'spawned', place: 'task', bound_by: null });
  assert.equal(sess(db, 'K')?.task_id, s.ids.t1);
  assert.equal(sess(db, 'K')?.parent_session_id, 'A');
  assert.ok(db.prepare('SELECT 1 FROM task_session WHERE task_id = ? AND session_id = ?').get(s.ids.t1, 'K'));

  // 부모를 모르는 띄운 세션: kind만 spawned
  r = await prompt('K2', { spawned: true });
  assert.equal(r.verdict, 'skip');
  assert.deepEqual(r.session, { id: 'K2', kind: 'spawned', place: 'unbound', bound_by: null });
  assert.equal(db.prepare("SELECT COUNT(*) c FROM task_session WHERE session_id = 'K2'").get()?.c, 0);
  await assert.rejects(bind('K', { task: s.t3 }), { code: 'not_allowed' });

  await prompt('U');
  assert.deepEqual(await bind('U', { unrelated: true }), { ok: true });
  assert.equal((await prompt('U')).verdict, 'skip');
  await prompt('T');
  assert.deepEqual(await bind('T', { tidy: true }), { ok: true });
  assert.equal((await prompt('T')).verdict, 'skip');
  assert.equal(sess(db, 'T')?.kind, 'tidy');

  assert.deepEqual(db.prepare('SELECT * FROM focus').get(), focusBefore);
  assert.equal(switches(db).length, 0);
  assert.equal(state(db, s.ids.t1), 'now');

  // 띄운 세션의 입력은 긴 공백을 판정하지 않는다
  later(7 * 60);
  assert.equal((await prompt('K')).verdict, 'skip');
  assert.equal(state(db, s.ids.t1), 'now');
  assert.equal((await prompt('A')).verdict, 'start');

  await assert.rejects(bind('A', {}), { code: 'invalid' });
  await assert.rejects(bind('A', { task: s.t1, off_board: true, propose: 'x' }), { code: 'invalid' });
});

test('긴 공백: 하는 중이던 task가 모두 하다 맒(left_at = L)이 되고, 첫 입력은 새로 시작', async () => {
  const { db } = fresh('2026-12-16T00:00:00Z');
  const s = seed(db);
  await work('A', { task: s.t1 });
  await prompt('B');
  await bind('B', { task: s.t3 });                        // B는 응답 중으로 남김: A의 t1은 now로 남는다
  const L = now();
  assert.equal(state(db, s.ids.t1), 'now');
  assert.equal(state(db, s.ids.t3), 'now');

  // 연결하지 않은 세션의 첫 입력: unbound, pending_start
  later(6 * 60 + 1);
  let r = await prompt('C');
  assert.equal(r.verdict, 'unbound');
  for (const id of [s.ids.t1, s.ids.t3]) {
    assert.equal(state(db, id), 'open');
    assert.equal(B.getTask(db, id).left_at, L);
  }
  assert.equal(sess(db, 'C')?.pending_start, 1);
  r = await bound('C', { task: s.t2 });
  assert.equal(r.verdict, 'start');
  assert.equal(r.from, null);
  assert.equal(r.needs_reason, false);
  assert.equal(sess(db, 'C')?.pending_start, 0);
  const w = switches(db).at(-1);
  assert.deepEqual([w?.kind, w?.from_kind, w?.to_task_id], ['start', null, s.ids.t2]);
  await stop('C');

  // 공백 뒤 곧바로 다른 세션: 보통의 판정(돌아옴)
  later(1);
  r = await prompt('B');
  assert.equal(r.verdict, 'return');
  assert.equal(r.from?.task, '정의 정리');
  await stop('B');

  // 연결된 세션의 첫 입력: 곧바로 start
  later(6 * 60 + 1);
  r = await prompt('A');
  assert.equal(r.verdict, 'start');
  assert.equal(r.here?.state_before, 'open');
  assert.equal(r.from, null);
  assert.equal(state(db, s.ids.t1), 'now');
  assert.equal(state(db, s.ids.t3), 'open');
});

test('unbound의 board: 닫힌 task와 버린 에픽은 빼고, Done 에픽은 task 없이 넣는다', async () => {
  const { db } = fresh();
  const s = seed(db);
  const c = ctxOf(db);
  const extra = tx(db, true, () => {
    const todo = B.createEpic(c, { project: 'olivvy', title: '보드 2차', done_when: '정리 절차가 돈다' });
    const backlog = B.createEpic(c, { project: 'agent-vm', title: 'agent-vm 정리', done_when: '문서가 있다', status: 'backlog' });
    const gone = B.createEpic(c, { project: 'olivvy', title: '버린 에픽', done_when: 'x' });
    B.closeEpic(c, gone.id, 'dropped');
    const fin = B.createEpic(c, { project: 'olivvy', title: '칸반 artifact', done_when: '게시' });
    B.createTask(c, { epic_id: fin.id, title: '게시하기' });
    B.closeEpic(c, fin.id, 'done');
    db.prepare("UPDATE task SET state = 'drop' WHERE id = ?").run(s.ids.t2);
    return { todo: `e${todo.id}`, backlog: `e${backlog.id}`, fin: `e${fin.id}` };
  });
  await work('A', { task: s.t1 });

  const r = await prompt('Z');
  assert.deepEqual(r.board?.doing, [
    { epic_id: s.e1, project: 'rest-api', title: '코드베이스 개선', done_when: '구조 문서가 있다', tasks: [{ task_id: s.t1, title: 'trace 추적', state: 'now' }] },
  ]);
  assert.deepEqual(r.board?.other.map((e) => [e.epic_id, e.status, e.tasks.length]), [
    [s.e2, 'todo', 1], [extra.todo, 'todo', 0], [extra.backlog, 'backlog', 0], [extra.fin, 'done', 0],
  ]);
  assert.deepEqual(Object.keys(obj(r.board?.other[0])).sort(), ['epic_id', 'project', 'status', 'tasks', 'title']);
});

test('task 미정 bind: task 후보 제안이 생기고 N이 오른다', async () => {
  const { db } = fresh();
  const s = seed(db);
  await prompt('A');
  await assert.rejects(bind('A', { epic: s.e1 }), { code: 'invalid' });
  const r = await bound('A', { epic: s.e1, propose: '에러 응답 형식 통일' });
  assert.equal(r.verdict, 'same');
  assert.deepEqual(r.session, { id: 'A', kind: 'user', place: 'unassigned', bound_by: 'inferred' });
  assert.equal(r.here?.kind, 'unassigned');
  assert.equal(r.here?.epic_id, s.e1);
  assert.equal(r.here?.task_id, null);
  assert.deepEqual(r.proposal, { id: 'r1', text: '에러 응답 형식 통일' });
  assert.deepEqual(r.n, { total: 1, open: 0, proposals: 1, unassigned: 1, stale_park: 0 });
  assert.equal(B.getEpic(db, s.ids.e1).status, 'doing');
  const p = db.prepare('SELECT * FROM proposal WHERE id = 1').get();
  assert.deepEqual([p?.kind, p?.source, p?.epic_id, p?.session_id, p?.state], ['task', 'unassigned', s.ids.e1, 'A', 'pending']);
  assert.equal('mirror' in r, false);
});

test('task 미정에서 같은 세션이 다른 에픽의 task 미정으로 다시 bind하면 전환이다', async () => {
  const { db } = fresh();
  const s = seed(db);
  await prompt('A');
  await bind('A', { epic: s.e1, propose: '에러 응답 형식 통일' });
  later(5);
  assert.equal((await prompt('A')).verdict, 'same');
  const r = await bound('A', { epic: s.e2, propose: '추적기 이름 정하기' });
  assert.equal(r.verdict, 'switch');
  assert.equal(r.needs_reason, true);
  assert.deepEqual([r.from?.kind, r.from?.epic_id, r.here?.kind, r.here?.epic_id], ['unassigned', s.e1, 'unassigned', s.e2]);
  const f = db.prepare('SELECT * FROM focus').get();
  assert.deepEqual([f?.kind, f?.epic_id, f?.session_id], ['unassigned', s.ids.e2, 'A']);
  assert.equal(B.getEpic(db, s.ids.e2).status, 'doing');
  assert.deepEqual(r.n, { total: 2, open: 0, proposals: 2, unassigned: 2, stale_park: 0 });
});

test('보드 밖 bind: 에픽 후보 제안과 거울(7.4)', async () => {
  const { db } = fresh();
  const s = seed(db);
  await work('A', { task: s.t3 });
  later(12);
  await prompt('B');
  const r = await bound('B', { off_board: true, propose: '북마크 요약 알림 봇' });
  assert.equal(r.verdict, 'switch');
  assert.equal(r.switch_id, 's1');
  assert.equal(r.needs_reason, false);                    // 되묻기가 먼저다(한 번에 하나만 묻는다)
  assert.equal(r.from?.task, 'sqlite 추적기 구상');
  assert.equal(r.here?.kind, 'off_board');
  assert.equal(r.session.place, 'off_board');
  assert.deepEqual(r.proposal, { id: 'r1', text: '북마크 요약 알림 봇' });
  assert.deepEqual(r.mirror, {
    last_board_task: {
      task_id: s.t3, project: 'qua', epic: '장기 task 추적기', task: 'sqlite 추적기 구상', minutes_ago: 12,
      next_step: '상태 표 초안 적기', return: { host: 'mac', here: true, session_id: 'A', command: null },
    },
    doing_epics: 1, open_tasks: 1, n_total: 2,
  });
  const p = db.prepare('SELECT * FROM proposal WHERE id = 1').get();
  assert.deepEqual([p?.kind, p?.source, p?.epic_id, p?.session_id], ['epic', 'off_board', null, 'B']);

  // 답하지 않고 이어 가면 보드 밖 그대로(같은 세션으로 비교)
  later(1);
  assert.equal((await prompt('B')).verdict, 'same');
  assert.equal(sess(db, 'B')?.place, 'off_board');
});

test('세션용 채택: 자기 제안만, 에픽과 첫 task를 만들고 그 자리에서 연결된다(전환 아님)', async () => {
  const { db } = fresh();
  const s = seed(db);
  await work('A', { task: s.t3 });
  await work('C', { off_board: true, propose: '다른 생각' });   // r1
  later(12);
  await work('B', { off_board: true, propose: '북마크 요약 알림 봇' });   // r2
  const nSwitches = switches(db).length;

  later(1);
  assert.equal((await prompt('B')).verdict, 'same');      // "지금 할래"
  await assert.rejects(call('proposal.adopt', { _: ['r2'], session: 'C', done_when: 'x', project: 'bot' }), { code: 'not_allowed' });
  await assert.rejects(call('proposal.adopt', { _: ['r2'], session: 'B', project: 'bot' }), { code: 'invalid' });   // 끝의 조건
  await assert.rejects(call('proposal.adopt', { _: ['r2'], session: 'B', done_when: '알림이 하루 한 번 온다' }), { code: 'invalid' });   // 프로젝트
  assert.equal(db.prepare('SELECT COUNT(*) c FROM epic').get()?.c, 2);   // 실패한 호출은 아무것도 남기지 않는다

  const r = await call('proposal.adopt', { _: ['r2'], session: 'B', done_when: '알림이 하루 한 번 온다', project: 'bot' });
  assert.ok('verdict' in r);
  assert.equal(r.verdict, 'same');
  assert.equal(r.switch_id, null);
  assert.equal(r.needs_reason, false);
  assert.deepEqual(r.session, { id: 'B', kind: 'user', place: 'task', bound_by: 'asked' });
  assert.deepEqual([r.epic.title, r.epic.project, r.epic.status, r.epic.done_when], ['북마크 요약 알림 봇', 'bot', 'doing', '알림이 하루 한 번 온다']);
  assert.deepEqual([r.task.title, r.task.state, r.task.epic_id], ['북마크 요약 알림 봇', 'now', r.epic.epic_id]);
  assert.equal(r.here?.task_id, r.task.task_id);
  assert.equal(r.here?.state_before, 'todo');
  assert.equal(r.n.proposals, 1);                          // C의 제안만 남음
  const p = db.prepare('SELECT * FROM proposal WHERE id = 2').get();
  assert.deepEqual([p?.state, p?.adopted_ref], ['adopted', r.epic.epic_id]);
  assert.equal(switches(db).length, nSwitches);
  const f = db.prepare('SELECT * FROM focus').get();
  assert.deepEqual([f?.kind, `t${f?.task_id}`, f?.session_id], ['task', r.task.task_id, 'B']);

  await assert.rejects(call('proposal.adopt', { _: ['r2'], session: 'B', done_when: 'x', project: 'bot' }), { code: 'not_allowed' });
});

test('세션용 채택: task 미정의 task 후보는 그 에픽에 task를 만든다', async () => {
  const { db } = fresh();
  const s = seed(db);
  await work('A', { epic: s.e1, propose: '에러 응답 형식 통일' });
  const r = await call('proposal.adopt', { _: ['r1'], session: 'A' });
  assert.ok('verdict' in r);
  assert.equal(r.verdict, 'same');
  assert.equal(r.epic.epic_id, s.e1);
  assert.deepEqual([r.task.title, r.task.state, r.session.place], ['에러 응답 형식 통일', 'now', 'task']);
  assert.equal(db.prepare('SELECT adopted_ref FROM proposal WHERE id = 1').get()?.adopted_ref, r.task.task_id);
  assert.deepEqual(r.n, { total: 0, open: 0, proposals: 0, unassigned: 0, stale_park: 0 });
});

test('task.done: epic_last, 연결이 풀려 다음 입력이 끝난 task를 다시 열지 않는다, 세션용 epic.done', async () => {
  const { db } = fresh();
  const s = seed(db);
  await work('A', { task: s.t1 });

  let r = await call('task.done', { session: 'A' });
  assert.equal(r.task.state, 'done');
  assert.equal(r.epic_last, false);
  assert.deepEqual(r.epic.progress, { done: 1, total: 2 });
  assert.equal(sess(db, 'A')?.place, 'unbound');
  assert.equal(db.prepare('SELECT * FROM focus').get(), undefined);
  await assert.rejects(call('task.done', { session: 'A' }), { code: 'not_bound' });

  later(1);
  assert.equal((await prompt('A')).verdict, 'unbound');
  assert.equal(state(db, s.ids.t1), 'done');
  const v = await bound('A', { task: s.t2 });
  assert.equal(v.verdict, 'same');                        // 끝낸 task에서 넘어온 것은 사유를 물을 전환이 아니다
  assert.equal(v.needs_reason, false);
  await assert.rejects(call('epic.done', { session: 'A' }), { code: 'not_allowed' });   // 남은 task가 있다

  r = await call('task.done', { session: 'A' });
  assert.equal(r.epic_last, true);
  assert.deepEqual(r.epic.progress, { done: 2, total: 2 });
  later(1);
  await prompt('A');                                      // "에픽도 끝났어"
  const d = await call('epic.done', { session: 'A' });
  assert.equal(d.epic.status, 'done');
  assert.deepEqual(d.closed_tasks, []);

  // task 하나짜리 에픽도 따로 표시하지 않고 묻는다
  await work('B', { task: s.t3 });
  assert.equal((await call('task.done', { session: 'B' })).epic_last, true);
});

test('에픽의 끝: 남은 일을 에픽에 남기면 epic_last가 내려가고, 그 일을 끝내면 다시 묻는다', async () => {
  const { db } = fresh();
  const s = seed(db);
  await work('A', { task: s.t3 });
  assert.equal((await call('task.done', { session: 'A' })).epic_last, true);
  later(1);
  await prompt('A');                                      // "아니요, 남은 일은 X"
  const x = (await call('task.add', { epic: s.e2, title: '남은 일' })).task.task_id;
  await assert.rejects(call('epic.done', { session: 'A', _: [s.e2] }), { code: 'not_allowed', message: new RegExp(`${x} 남은 일`) });
  assert.equal((await call('count')).total, 0, '정리할 것이 늘지 않는다');
  later(1);
  await work('A', { task: x });
  assert.equal((await call('task.done', { session: 'A' })).epic_last, true);
  assert.equal((await call('epic.done', { session: 'A', _: [s.e2] })).epic.status, 'done');
  await assert.rejects(call('epic.done', { session: 'A', _: [s.e2] }), { code: 'not_allowed', message: /이미 닫혔습니다/ });
});

test('에픽의 끝: 결정을 기다리는 task 후보가 있으면 epic_last가 false다. 하던 후보는 채택해 완료로 적는다', async () => {
  const { db } = fresh();
  const s = seed(db);
  await work('A', { task: s.t3 });
  await work('B', { epic: s.e2, propose: '이름 없던 일' });
  assert.equal((await call('task.done', { session: 'A' })).epic_last, false);
  // B에서 "끝났다"
  await call('proposal.adopt', { _: ['r1'], as: 'task' });
  const r = await call('task.done', { session: 'B' });
  assert.deepEqual([r.task.title, r.task.state, r.epic_last], ['이름 없던 일', 'done', true]);
  // 버린 후보는 막지 않는다
  await call('propose', { _: ['다른 후보'], epic: s.e2 });
  await assert.rejects(call('epic.done', { session: 'B', _: [s.e2] }), { code: 'not_allowed', message: /r2 다른 후보/ });
  await call('proposal.drop', { _: ['r2'] });
  assert.equal((await call('epic.done', { session: 'B', _: [s.e2] })).epic.status, 'done');
});

test('에픽의 끝: 사용자가 먼저 말하면 다른 세션의 에픽도 끝낼 수 있고, 열린 task를 버림으로 닫지 않는다', async () => {
  const { db } = fresh();
  const s = seed(db);
  await work('A', { task: s.t3 });
  await prompt('C');                                      // 아무 데도 연결되지 않은 세션
  await assert.rejects(call('epic.done', { session: 'C', _: [s.e2] }), { code: 'not_allowed', message: new RegExp(`${s.t3} `) });
  assert.equal(state(db, s.ids.t3), 'now');
  await call('task.set', { _: [s.t3], state: 'done' });
  const r = await call('epic.done', { session: 'C', _: [s.e2] });
  assert.deepEqual([r.epic.epic_id, r.epic.status, state(db, s.ids.t3)], [s.e2, 'done', 'done']);
  // 끝낸 task가 없으면 끝내지 않는다
  const e = (await call('epic.add', { project: 'p', title: '빈 에픽', done_when: '끝' })).epic.epic_id;
  await assert.rejects(call('epic.done', { session: 'C', _: [e] }), { code: 'not_allowed', message: /끝낸 task가 없습니다/ });
  await assert.rejects(call('epic.done', { session: 'C', _: ['e99'] }), { code: 'not_found' });
});

test('버린 task에 연결할 때의 오류가 알려 주는 명령을 그대로 부르면 되살아나 연결된다', async () => {
  const { db } = fresh();
  const s = seed(db);
  /** 오류 문장 속의 koguma 명령을 차례로 부른다 */
  const follow = async (task: string) => {
    const e: unknown = await bind('A', { task }).then(() => null, (x: unknown) => x);
    const lines = [...String(get(e, 'message')).matchAll(/koguma (task (?:edit|set) t\d+ --(?:epic <열린 에픽>|state todo))/g)].map((m) => m[1] ?? '');
    const reg = await ops();
    for (const l of lines) { const { name, args } = resolve(argvOf(l.replace('<열린 에픽>', s.e1)), reg); await call(name, args); }
    return lines;
  };
  await prompt('A');
  await call('task.set', { _: [s.t2], state: 'drop' });
  assert.deepEqual(await follow(s.t2), [`task set ${s.t2} --state todo`]);
  assert.equal((await bound('A', { task: s.t2 })).here?.task_id, s.t2);

  await call('epic.done', { _: [s.e2] });                 // t3은 함께 버려졌다
  assert.equal(state(db, s.ids.t3), 'drop');
  assert.deepEqual(await follow(s.t3), [`task edit ${s.t3} --epic <열린 에픽>`, `task set ${s.t3} --state todo`]);
  assert.equal((await bound('A', { task: s.t3 })).here?.epic_id, s.e1);
});

test('task.park: 연결이 풀려 다음 입력은 unbound, 같은 task로 다시 bind하면 return, 다른 일이면 내려놓음 그대로', async () => {
  const { db } = fresh();
  const s = seed(db);
  await work('A', { task: s.t1 });
  await assert.rejects(call('task.park', { session: 'A', next: '목차부터 적기' }), { code: 'invalid' });
  await assert.rejects(call('task.park', { session: 'A', resume_when: '구조 파악이 끝나면' }), { code: 'invalid' });

  let r = await call('task.park', { session: 'A', next: '목차부터 적기', why: '구조를 먼저 알아야 함', resume_when: '구조 파악이 끝나면' });
  assert.deepEqual([r.task.state, r.task.next_step, r.task.next_why, r.task.resume_when, r.task.parked_at],
    ['park', '목차부터 적기', '구조를 먼저 알아야 함', '구조 파악이 끝나면', now()]);
  assert.deepEqual(JSON.parse(String(B.getTask(db, s.ids.t1).prev_next)), { next_step: '요청 한 건의 경로를 끝까지 따라가기', next_why: '어디서 끊기는지 알아야 함' });
  assert.equal(sess(db, 'A')?.place, 'unbound');
  assert.equal(db.prepare('SELECT * FROM focus').get(), undefined);
  assert.equal((await call('count', {})).total, 0);
  await assert.rejects(call('task.park', { session: 'A', next: 'x', resume_when: 'y' }), { code: 'not_bound' });

  // 다음 입력은 unbound이고 내려놓은 task는 그대로
  later(3);
  let v = await prompt('A');
  assert.equal(v.verdict, 'unbound');
  assert.equal(state(db, s.ids.t1), 'park');

  // 같은 일을 이어 가면 다시 bind: 돌아옴, 다음 행동부터
  v = await bound('A', { task: s.t1 });
  assert.equal(v.verdict, 'return');
  assert.equal(v.needs_reason, false);
  assert.equal(v.here?.state_before, 'park');
  assert.equal(v.here?.next_step, '목차부터 적기');
  assert.equal(v.here?.resume_when, '구조 파악이 끝나면');
  assert.equal(v.from, null);
  assert.equal(v.switch_id, null);                         // FOCUS를 지웠으므로 전환 기록은 없다
  assert.equal(state(db, s.ids.t1), 'now');
  assert.equal(B.getTask(db, s.ids.t1).parked_at, null);
  await stop('A');

  // 내려놓은 직후 같은 세션에서 다른 일: 내려놓은 task는 하다 맒이 되지 않는다
  await call('task.park', { session: 'A', next: '목차부터 적기', resume_when: '구조 파악이 끝나면' });
  later(1);
  assert.equal((await prompt('A')).verdict, 'unbound');
  v = await bound('A', { task: s.t2 });
  assert.equal(v.verdict, 'same');
  assert.equal(state(db, s.ids.t1), 'park');
  assert.equal(v.n.open, 0);
});

test('switch.reason: inferred, asked, none. 마지막 도착이 사유를 기다리는 전환일 때만', async () => {
  const { db } = fresh();
  const s = seed(db);
  await work('A', { task: s.t1 });
  later(15);
  await work('B', { task: s.t3 });
  await assert.rejects(call('switch.reason', { session: 'B', source: 'guess', _: ['x'] }), { code: 'invalid' });
  await assert.rejects(call('switch.reason', { session: 'B', source: 'asked' }), { code: 'invalid' });
  await assert.rejects(call('switch.reason', { session: 'B', _: ['가'.repeat(61)] }), { code: 'too_long' });
  let r = await call('switch.reason', { session: 'B', source: 'asked', _: ['리뷰 요청이 와서'] });
  assert.deepEqual([r.switch.reason, r.switch.reason_source], ['리뷰 요청이 와서', 'asked']);
  await assert.rejects(call('switch.reason', { session: 'B', _: ['다시'] }), { code: 'not_found' });

  later(15);
  await work('C', { task: s.t2 });
  r = await call('switch.reason', { session: 'C', source: 'none', _: ['무시되는 글'] });
  assert.deepEqual([r.switch.reason, r.switch.reason_source], [null, 'none']);

  later(15);
  await prompt('A');                                        // 돌아옴: 사유를 붙이지 않는다
  await assert.rejects(call('switch.reason', { session: 'A', _: ['x'] }), { code: 'not_found' });
  assert.deepEqual(switches(db).map((w) => [w.kind, w.reason_source]), [['switch', 'asked'], ['switch', 'none'], ['return', null]]);
});

test('task.next: 덮어쓰고 직전 값을 prev_next에 둔다', async () => {
  const { db } = fresh();
  const s = seed(db);
  await prompt('X');
  await assert.rejects(call('task.next', { session: 'X', _: ['a'] }), { code: 'not_bound' });
  await assert.rejects(call('task.next', { session: 'nobody', _: ['a'] }), { code: 'not_found' });
  await work('A', { task: s.t1 });
  const r = await call('task.next', { session: 'A', _: ['로그 한 줄 더 찍기'], why: '경로가 중간에 끊김' });
  assert.deepEqual([r.task.next_step, r.task.next_why, r.task.task_id], ['로그 한 줄 더 찍기', '경로가 중간에 끊김', s.t1]);
  assert.deepEqual(JSON.parse(String(B.getTask(db, s.ids.t1).prev_next)), { next_step: '요청 한 건의 경로를 끝까지 따라가기', next_why: '어디서 끊기는지 알아야 함' });
  await assert.rejects(call('task.next', { session: 'A', _: ['가'.repeat(81)] }), { code: 'too_long' });
});

test('hook.stop, local.session', async () => {
  const { db, local } = fresh();
  await prompt('A');
  later(2);
  assert.deepEqual(await stop('A'), { ok: true });
  assert.deepEqual([sess(db, 'A')?.responding, sess(db, 'A')?.last_response_at], [0, now()]);
  assert.deepEqual(await stop('nobody'), { ok: true });

  await call('local.session', { session_id: 'A', cwd: '/work/rest-api', transcript_path: '/t/a.jsonl' });
  await call('local.session', { session_id: 'A', cwd: '/work/rest-api2' });
  const row = local.prepare("SELECT * FROM session_local WHERE session_id = 'A'").get();
  assert.deepEqual([row?.cwd, row?.transcript_path], ['/work/rest-api2', '/t/a.jsonl']);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE name = 'session_local'").get()?.c, 0);   // 원본에는 없다
});

test('propose: 세션이 있으면 found, 없으면 user. --epic이면 task 후보', async () => {
  const { db } = fresh();
  const s = seed(db);
  await prompt('A');
  let r = await call('propose', { _: ['알림 봇'] });
  assert.deepEqual(r.proposal, { id: 'r1', text: '알림 봇', kind: 'epic', source: 'user', epic: null, project: null, created_at: now() });
  r = await call('propose', { _: ['에러 형식 통일'], session: 'A', epic: s.e1 });
  assert.deepEqual([r.proposal.kind, r.proposal.source, r.proposal.epic, r.proposal.project], ['task', 'found', '코드베이스 개선', 'rest-api']);
  assert.equal(r.n.proposals, 2);
  assert.equal(db.prepare('SELECT session_id FROM proposal WHERE id = 2').get()?.session_id, 'A');
  await assert.rejects(call('propose', { _: ['x'], kind: 'task' }), { code: 'invalid' });
  await assert.rejects(call('propose', { _: [] }), { code: 'invalid' });
});

test('--session이 없는 epic.done, proposal.adopt는 편집용(edit.js)으로 넘긴다', async () => {
  const { db } = fresh();
  const s = seed(db);
  const r = await call('epic.done', { _: [s.e2] });
  assert.equal(B.getEpic(db, s.ids.e2).status, 'done');
  assert.equal(r.closed_tasks.length, 1);
  await call('propose', { _: ['알림 봇'] });
  await call('proposal.adopt', { _: ['r1'], as: 'epic', project: 'bot', done_when: '하루 한 번 온다' });
  assert.equal(db.prepare('SELECT state FROM proposal WHERE id = 1').get()?.state, 'adopted');
});

test('입력이 없는 동안에도 count와 view가 멈춘 task를 하다 맒으로 센다', async () => {
  const { db } = fresh();
  const s = seed(db);
  await work('A', { task: s.t1 });
  later(3);
  await work('B', { task: s.t3 });
  assert.equal((await call('count')).open, 0);
  later(30);                                              // 어느 세션에도 입력이 없다
  assert.equal((await call('count')).open, 1);
  assert.equal(state(db, s.ids.t1), 'open');
  assert.equal(state(db, s.ids.t3), 'now');               // FOCUS는 그대로
  assert.equal((await call('view')).n.open, 1);
});

test('내려놓아 연결이 풀린 작업 세션에서 정리 대화를 열어도 tidy가 되지 않는다', async () => {
  const { db } = fresh();
  const s = seed(db);
  await work('A', { task: s.t1 });
  await call('task.park', { session: 'A', next: '다음 단계 하기', resume_when: '내일 아침' });
  assert.equal(sess(db, 'A')?.place, 'unbound');
  await prompt('A', { sort: true });
  assert.equal(get(await bind('A', { tidy: true }), 'kept'), true);
  assert.equal(sess(db, 'A')?.kind, 'user');
  await prompt('N');                                      // 연결한 적 없는 세션은 tidy가 된다
  await bind('N', { tidy: true });
  assert.equal(sess(db, 'N')?.kind, 'tidy');
});

test('작업 세션에서 정리 대화를 여는 입력은 도착으로 치지 않는다', async () => {
  const { db } = fresh();
  const s = seed(db);
  await work('A', { task: s.t1 });
  later(20);
  await work('B', { task: s.t3 });                        // t1은 하다 맒
  later(5);
  const r = await prompt('A', { sort: true });
  assert.equal(r.verdict, 'skip');
  assert.equal(state(db, s.ids.t1), 'open');
  assert.equal(switches(db).length, 1);
});
