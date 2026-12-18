// src/ops/claude.js: session.continue, task.autonext, summary.targets, local.hook, local.cleared (계약 10.6).
import test from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { call, fresh, later } from './helper.ts';
import { get, text } from '../src/narrow.ts';

async function board() {
  await call('epic.add', { project: 'rest-api', title: '코드베이스 개선', done_when: '구조 문서가 있다' });
  await call('task.add', { epic: 'e1', title: 'trace 추적', next: '경로 따라가기', why: '끊기는 곳' });
  await call('task.add', { epic: 'e1', title: '정의 정리' });
}
const sess = (db: DatabaseSync, id: string) => db.prepare('SELECT * FROM session WHERE id = ?').get(id);
const prompt = (id: string) => call('hook.prompt', { session_id: id, host: 'mac' });
const stop = (id: string) => call('hook.stop', { session_id: id });

test('session.continue: 자리와 연결을 새 세션으로 옮기고 전환을 기록하지 않는다', async () => {
  const { db } = fresh();
  await board();
  await prompt('old');
  await call('session.bind', { session: 'old', task: 't1' });
  later(1);
  const r = await call('session.continue', { session_id: 'new', previous_session_id: 'old' });
  assert.deepEqual(r, { ok: true, continued: true, session: { id: 'new', kind: 'user', place: 'task', bound_by: 'inferred' } });
  assert.equal(sess(db, 'new')?.task_id, 1);
  assert.equal(sess(db, 'old')?.place, 'unbound');
  assert.equal(sess(db, 'old')?.task_id, null);
  assert.equal(db.prepare('SELECT session_id FROM focus').get()?.session_id, 'new');
  assert.equal(db.prepare("SELECT COUNT(*) c FROM task_session WHERE session_id = 'new'").get()?.c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM switch').get()?.c, 0);
  assert.equal((await prompt('new')).verdict, 'same');

  // 새 세션 행이 이미 있어도 옮긴다. 이전 세션을 모르면 아무것도 하지 않는다
  await prompt('x');
  assert.deepEqual(await call('session.continue', { session_id: 'x', previous_session_id: 'none' }), { ok: true, continued: false });
  await call('session.continue', { session_id: 'x', previous_session_id: 'new' });
  assert.equal(sess(db, 'x')?.task_id, 1);
  await assert.rejects(call('session.continue', { session_id: 'x' }), { code: 'invalid' });
});

test('task.autonext: 하다 맒이고 다음 행동이 낡았을 때만 적는다', async () => {
  const { db } = fresh();
  await board();
  await prompt('A');
  await call('session.bind', { session: 'A', task: 't1' });
  later(5);
  await stop('A');

  // 하는 중인 task에는 적지 않는다
  let r = await call('task.autonext', { task: 't1', next_step: '요약', next_why: '이유', session_id: 'A' });
  assert.equal(r.updated, false);

  later(20);
  await prompt('B');
  await call('session.bind', { session: 'B', task: 't2' });
  assert.equal(db.prepare('SELECT state FROM task WHERE id = 1').get()?.state, 'open');
  r = await call('task.autonext', { task: 't1', next_step: '헤더 복사 확인', next_why: '거기서 사라짐', session_id: 'A' });
  assert.equal(r.updated, true);
  assert.equal(r.task.next_step, '헤더 복사 확인');
  assert.equal(get(JSON.parse(text(db.prepare('SELECT prev_next FROM task WHERE id = 1').get(), 'prev_next')), 'next_step'), '경로 따라가기');

  // 그 뒤에 세션의 응답이 없으면 이미 최신이다. session_id가 없으면 이 머신의 마지막 세션을 본다
  later(1);
  r = await call('task.autonext', { task: 't1', next_step: '다른 요약' });
  assert.equal(r.updated, false);
  assert.equal(db.prepare('SELECT next_step FROM task WHERE id = 1').get()?.next_step, '헤더 복사 확인');
  await assert.rejects(call('task.autonext', { task: 't9', next_step: 'x' }), { code: 'not_found' });
});

test('summary.targets: 이 머신의 세션, 낡은 다음 행동, 이미 시도한 응답', async () => {
  const { db } = fresh();
  await board();
  await prompt('A');
  await call('session.bind', { session: 'A', task: 't1' });
  later(5);
  await stop('A');
  await call('local.hook', { session_id: 'A', last_message: '마지막 응답' });
  assert.deepEqual((await call('summary.targets', {})).targets, []);   // 아직 하는 중

  later(20);
  await prompt('B');
  await call('session.bind', { session: 'B', task: 't2' });
  let r = await call('summary.targets', {});
  assert.equal(r.model, 'haiku');
  assert.deepEqual(r.targets.map((t) => [t.task_id, t.session_id, t.last_message, t.project, t.epic]), [['t1', 'A', '마지막 응답', 'rest-api', '코드베이스 개선']]);
  assert.equal((await call('summary.targets', { task: 't2' })).targets.length, 0);

  // 시도한 응답은 다시 내지 않는다
  await call('local.hook', { session_id: 'A', summarized_for: r.targets[0]?.last_response_at });
  assert.deepEqual((await call('summary.targets', {})).targets, []);

  // 다른 머신의 세션 기록은 읽지 않는다(FR-60)
  await call('local.hook', { session_id: 'A', summarized_for: null });
  db.prepare("UPDATE session SET host = 'vm' WHERE id = 'A'").run();
  assert.deepEqual((await call('summary.targets', {})).targets, []);

  db.prepare("UPDATE settings SET value = 'sonnet' WHERE key = 'summary_model'").run();
  assert.equal((await call('summary.targets', {})).model, 'sonnet');
});

test('summary.targets: 같은 세션이 다른 task로 옮겨 가면 그 세션의 응답으로 떠난 task를 요약하지 않는다', async () => {
  fresh();
  await board();
  await prompt('A');
  await call('session.bind', { session: 'A', task: 't1' });
  later(5);
  await stop('A');
  later(1);
  await prompt('A');
  await call('session.bind', { session: 'A', task: 't2' });   // 같은 세션에서 t2로
  later(5);
  await stop('A');
  await call('local.hook', { session_id: 'A', last_message: 't2에 대한 응답' });
  assert.equal((await call('where', { _: ['t1'] })).task.state, 'open');
  assert.deepEqual((await call('summary.targets', {})).targets, []);
});

test('local.hook: 넘긴 필드만 고치고, 세션이 시작될 때 오래된 행을 지운다', async () => {
  const { local } = fresh('2026-12-01T00:00:00Z');
  assert.equal(await call('local.hook', { session_id: 'A' }), null);
  let r = await call('local.hook', { session_id: 'A', pid: 7, spawned: 0 });
  assert.equal(r?.pid, 7);
  assert.equal(r?.spawned, 0);
  r = await call('local.hook', { session_id: 'A', last_message: '응답' });
  assert.equal(r?.pid, 7);
  assert.equal(r?.last_message, '응답');
  assert.equal(r?.board_sent, 0);

  later(31 * 1440);
  await call('local.hook', { session_id: 'B', pid: 8, spawned: 0 });
  assert.equal(local.prepare("SELECT COUNT(*) c FROM hook_session WHERE session_id = 'A'").get()?.c, 0);
});

test('local.cleared: 같은 pid에서 몇 분 안에 /clear로 끝난 세션', async () => {
  fresh();
  await call('local.hook', { session_id: 'old', pid: 42, spawned: 0 });
  await call('local.hook', { session_id: 'old', end_reason: 'clear' });
  await call('local.hook', { session_id: 'other', pid: 42, spawned: 0, end_reason: 'prompt_input_exit' });
  assert.deepEqual(await call('local.cleared', { session_id: 'new', pid: 42 }), { previous_session_id: 'old' });
  assert.deepEqual(await call('local.cleared', { session_id: 'new', pid: 43 }), { previous_session_id: null });
  later(10);
  assert.deepEqual(await call('local.cleared', { session_id: 'new', pid: 42 }), { previous_session_id: null });
});
