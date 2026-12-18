import test from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { call, fresh, later } from './helper.ts';
import { host, now, tx } from '../src/db.ts';
import * as B from '../src/board.ts';
import { adoptProposal, closeEpicByUser } from '../src/ops/edit.ts';
import type { Args, Ctx } from '../src/types.ts';

const ctxOf = (db: DatabaseSync): Ctx => ({ db, now: now(), host: host() });
const rejects = (p: Promise<unknown>, code: string) => assert.rejects(p, { code });

async function epic(title = '코드베이스 개선', extra = {}) {
  return (await call('epic.add', { _: [], project: 'rest-api', title, done_when: '구조 문서가 있다', ...extra })).epic;
}
async function task(epicId: string, title = 'trace 추적') {
  return (await call('task.add', { _: [], epic: epicId, title })).task;
}
/** 상태 전이 표의 칸을 시험하려고 task를 그 상태로 바로 놓는다. 하는 중이면 세션과 FOCUS도 붙인다. */
function put(db: DatabaseSync, taskId: unknown, state: string) {
  const id = B.parseId('task', taskId);
  db.prepare('UPDATE task SET state = ?, left_at = ?, parked_at = ?, closed_at = ? WHERE id = ?').run(
    state, state === 'open' ? now() : null, state === 'park' ? now() : null, ['done', 'drop'].includes(state) ? now() : null, id);
  if (state === 'now') {
    const t = B.getTask(db, id);
    db.prepare("INSERT OR REPLACE INTO session (id, host, place, epic_id, task_id, bound_by, created_at) VALUES (?, 'mac', 'task', ?, ?, 'inferred', ?)")
      .run(`S${id}`, t.epic_id, id, now());
    B.touchTaskSession(ctxOf(db), id, `S${id}`);
    db.prepare("INSERT OR REPLACE INTO focus (id, session_id, kind, epic_id, task_id, since) VALUES (1, ?, 'task', ?, ?, ?)").run(`S${id}`, t.epic_id, id, now());
  }
}
const stateOf = (db: DatabaseSync, taskId: unknown) => B.getTask(db, B.parseId('task', taskId)).state;

test('에픽과 task 만들기: 프로젝트는 없으면 만들고, 기본 status는 todo', async () => {
  const { db } = fresh();
  const e = await epic();
  assert.equal(e.status, 'todo');
  assert.equal(e.project, 'rest-api');
  const b = await epic('문서화', { status: 'backlog', purpose: '새로 온 사람이 읽게' });
  assert.equal(b.status, 'backlog');
  await rejects(call('epic.add', { _: [], project: 'x', title: 'y', done_when: 'z', status: 'doing' }), 'invalid');
  await rejects(call('epic.add', { _: [], project: 'x', title: 'y' }), 'invalid');            // 끝의 조건 없이는 에픽이 아니다(FR-14)
  const t = (await call('task.add', { _: [], epic: e.epic_id, title: 'trace 추적', next: '요청 한 건 따라가기', why: '끊기는 곳' })).task;
  assert.equal(t.state, 'todo');
  assert.equal(t.next_step, '요청 한 건 따라가기');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM project').get()?.c, 1);            // 실패한 op는 프로젝트도 남기지 않는다
});

test('글자 수 제한', async () => {
  fresh();
  const s = (n: number) => 'ㄱ'.repeat(n);
  const e = await epic(s(60));                                                     // 경계는 된다
  await rejects(call('project.add', { _: [s(61)] }), 'too_long');
  await rejects(epic(s(61)), 'too_long');
  await rejects(call('epic.add', { _: [], project: 'a', title: 'b', done_when: s(81) }), 'too_long');
  await rejects(call('epic.add', { _: [], project: 'a', title: 'b', done_when: 'c', purpose: s(161) }), 'too_long');
  await rejects(call('task.add', { _: [], epic: e.epic_id, title: s(61) }), 'too_long');
  await rejects(call('task.add', { _: [], epic: e.epic_id, title: 'a', next: s(81) }), 'too_long');
  await rejects(call('task.add', { _: [], epic: e.epic_id, title: 'a', why: s(61) }), 'too_long');
  const t = await task(e.epic_id);
  await rejects(call('task.edit', { _: [t.task_id], resume_when: s(81) }), 'too_long');
  await rejects(call('epic.edit', { _: [e.epic_id], done_when: s(81) }), 'too_long');
  await rejects(call('dump.add', { _: [`짧은 것,${s(81)}`] }), 'too_long');
  const d = (await call('dump.add', { _: ['북마크읽기'] })).items[0];
  await rejects(call('dump.propose', { _: [d?.id, s(81)] }), 'too_long');
});

test('task set: 상태 전이 표의 칸마다', async () => {
  const { db } = fresh();
  const e = await epic();
  const STATES = ['todo', 'now', 'open', 'park', 'done', 'drop'];
  // 사건마다 여섯 상태의 결과. 'X'는 "없음"(not_allowed), 'keep'은 "그대로"
  const table: Record<string, Record<string, string>> = {
    done: { todo: 'done', now: 'done', open: 'done', park: 'done', done: 'keep', drop: 'X' },
    park: { todo: 'X', now: 'park', open: 'park', park: 'park', done: 'X', drop: 'X' },
    drop: { todo: 'drop', now: 'drop', open: 'drop', park: 'drop', done: 'X', drop: 'keep' },
    todo: { todo: 'X', now: 'X', open: 'X', park: 'X', done: 'X', drop: 'todo' },
  };
  for (const [to, row] of Object.entries(table)) {
    for (const from of STATES) {
      const t = await task(e.epic_id, `${from}에서 ${to}`);
      put(db, t.task_id, from);
      const args = { _: [t.task_id], state: to, resume_when: '구조 파악이 끝나면' };
      const want = row[from];
      if (want === 'X') { await rejects(call('task.set', args), 'not_allowed'); assert.equal(stateOf(db, t.task_id), from, `${from} -> ${to}`); continue; }
      const r = await call('task.set', args);
      assert.equal(r.task.state, want === 'keep' ? from : want, `${from} -> ${to}`);
      assert.equal(r.changed, want !== 'keep');
    }
  }
  const t = await task(e.epic_id);
  await rejects(call('task.set', { _: [t.task_id], state: 'now' }), 'invalid');      // 하는 중과 하다 맒은 전환으로만
  await rejects(call('task.set', { _: [t.task_id], state: 'open' }), 'invalid');
  await rejects(call('task.set', { _: [t.task_id], state: 'later' }), 'invalid');
});

test('task set: 버림은 연결을 풀고, 내려놓음은 다시 올 계기가 필요하고 parked_at을 다시 센다', async () => {
  const { db } = fresh();
  const e = await epic();
  const t = await task(e.epic_id);
  put(db, t.task_id, 'now');
  const id = B.parseId('task', t.task_id);

  await rejects(call('task.set', { _: [t.task_id], state: 'park' }), 'invalid');      // --resume-when 없음
  let r = await call('task.set', { _: [t.task_id], state: 'park', resume_when: '구조 파악이 끝나면', next: '목차부터 적기', why: '큰 틀이 먼저' });
  assert.equal(r.task.resume_when, '구조 파악이 끝나면');
  assert.equal(r.task.next_step, '목차부터 적기');
  const first = r.task.parked_at;
  later(60 * 24 * 8);                                                              // 오래 내려놓음
  assert.equal(B.countN(ctxOf(db)).stale_park, 1);
  r = await call('task.set', { _: [t.task_id], state: 'park', resume_when: '다음 주 회의 뒤' });   // 계속 내려놓는다
  assert.ok(r.task.parked_at !== null && first !== null && r.task.parked_at > first);
  assert.equal(B.countN(ctxOf(db)).stale_park, 0);

  put(db, t.task_id, 'now');
  r = await call('task.set', { _: [t.task_id], state: 'drop' });
  assert.equal(r.task.state, 'drop');
  assert.ok(r.task.closed_at);
  const s = B.getSession(db, `S${id}`);
  assert.equal(s.place, 'unbound');
  assert.equal(s.task_id, null);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM focus').get()?.c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM task_session WHERE task_id = ?').get(id)?.c, 1);   // 버림은 기록이 남는다

  r = await call('task.set', { _: [t.task_id], state: 'todo' });                   // 되살림
  assert.equal(r.task.state, 'todo');
  assert.equal(r.task.closed_at, null);
});

test('task set park: 연결을 풀고 FOCUS를 지운다. 오래 내려놓은 task의 "계속 내려놓는다"도 같다', async () => {
  const { db } = fresh();
  const e = await epic();
  const t = await task(e.epic_id);
  const id = B.parseId('task', t.task_id);
  const focusOnTask = () => db.prepare('SELECT COUNT(*) c FROM focus WHERE task_id = ?').get(id)?.c;
  put(db, t.task_id, 'now');
  assert.equal(focusOnTask(), 1);
  await call('task.set', { _: [t.task_id], state: 'park', resume_when: '구조 파악이 끝나면' });
  assert.deepEqual([B.getSession(db, `S${id}`).place, B.getSession(db, `S${id}`).task_id], ['unbound', null]);
  assert.equal(focusOnTask(), 0);
  // 내려놓은 뒤 세션이 다시 연결된 채로 오래 지났다(세션용 bind로 돌아왔다가 그대로 둔 경우를 흉내 냄)
  db.prepare("UPDATE session SET place = 'task', epic_id = ?, task_id = ? WHERE id = ?").run(B.parseId('epic', e.epic_id), id, `S${id}`);
  db.prepare("INSERT OR REPLACE INTO focus (id, session_id, kind, epic_id, task_id, since) VALUES (1, ?, 'task', ?, ?, ?)").run(`S${id}`, B.parseId('epic', e.epic_id), id, now());
  later(60 * 24 * 8);
  await call('task.set', { _: [t.task_id], state: 'park', resume_when: '다음 주' });
  assert.equal(B.getSession(db, `S${id}`).place, 'unbound');
  assert.equal(focusOnTask(), 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM task_session WHERE task_id = ?').get(id)?.c, 1);   // 세션 목록은 남는다
});

test('task set done: 연결을 풀고, 다 쪼갠 에픽의 마지막 task면 epic_last', async () => {
  const { db } = fresh();
  const e = await epic();
  await call('epic.edit', { _: [e.epic_id], split_done: 'yes' });
  const a = await task(e.epic_id, 'a');
  const b = await task(e.epic_id, 'b');
  put(db, a.task_id, 'now');
  const r = await call('task.set', { _: [a.task_id], state: 'done' });
  assert.equal(r.epic_last, false);
  assert.equal(r.epic?.epic_id, e.epic_id);
  assert.equal(B.getSession(db, `S${B.parseId('task', a.task_id)}`).place, 'unbound');   // 다음 입력이 끝난 task를 다시 열지 않게
  assert.equal((await call('task.set', { _: [b.task_id], state: 'drop' })).epic_last, true);
  await rejects(call('epic.edit', { _: [e.epic_id], split_done: 'maybe' }), 'invalid');
});

test('에픽 닫기: 남은 task를 함께 버리고 돌려준다. 닫힌 에픽은 다시 닫지 않고, 그 task는 되살리지 않는다', async () => {
  const { db } = fresh();
  const e = await epic();
  const a = await task(e.epic_id, 'a');
  const b = await task(e.epic_id, 'b');
  await call('task.set', { _: [a.task_id], state: 'done' });
  const r = tx(db, true, () => closeEpicByUser(ctxOf(db), { _: [e.epic_id] }));
  assert.equal(r.epic.status, 'done');
  assert.deepEqual(r.closed_tasks.map((t) => t.task_id), [b.task_id]);
  assert.equal(stateOf(db, b.task_id), 'drop');
  assert.throws(() => tx(db, true, () => closeEpicByUser(ctxOf(db), { _: [e.epic_id] })), { code: 'not_allowed' });
  await rejects(call('epic.drop', { _: [e.epic_id] }), 'not_allowed');
  await rejects(call('task.set', { _: [b.task_id], state: 'todo' }), 'not_allowed');
  await rejects(call('task.add', { _: [], epic: e.epic_id, title: 'c' }), 'not_allowed');

  const f = await epic('버릴 것');
  await task(f.epic_id, 'x');
  const d = await call('epic.drop', { _: [f.epic_id] });
  assert.equal(d.epic.status, 'dropped');
  assert.equal(d.closed_tasks.length, 1);
});

test('epic move: Backlog와 Todo 사이만', async () => {
  const { db } = fresh();
  const e = await epic();
  assert.equal((await call('epic.move', { _: [e.epic_id], status: 'backlog' })).epic.status, 'backlog');
  assert.equal((await call('epic.move', { _: [e.epic_id], status: 'todo' })).epic.status, 'todo');
  await rejects(call('epic.move', { _: [e.epic_id], status: 'doing' }), 'invalid');
  await rejects(call('epic.move', { _: [e.epic_id], status: 'done' }), 'invalid');
  db.prepare("UPDATE epic SET status = 'doing' WHERE id = ?").run(B.parseId('epic', e.epic_id));
  await rejects(call('epic.move', { _: [e.epic_id], status: 'todo' }), 'not_allowed');
});

test('epic edit, task edit: 필드와 다른 에픽으로 이동', async () => {
  const { db } = fresh();
  const e = await epic();
  const r = await call('epic.edit', { _: [e.epic_id], title: '구조 개선', done_when: '구조 문서와 trace 경로가 있다', purpose: '', project: 'api' });
  assert.equal(r.epic.title, '구조 개선');
  assert.equal(r.epic.project, 'api');
  assert.equal(r.epic.purpose, null);
  await rejects(call('epic.edit', { _: [e.epic_id], title: '' }), 'invalid');

  const t = await task(e.epic_id);
  let u = await call('task.edit', { _: [t.task_id], title: 'trace 끝까지', next: '로그 켜기', why: '경로를 보려고' });
  assert.equal(u.task.title, 'trace 끝까지');
  u = await call('task.edit', { _: [t.task_id], next: '요청 하나 보내기' });
  assert.equal(u.task.next_why, null);
  assert.deepEqual(JSON.parse(String(B.getTask(db, B.parseId('task', t.task_id)).prev_next)), { next_step: '로그 켜기', next_why: '경로를 보려고' });
  u = await call('task.edit', { _: [t.task_id], why: '경로를 보려고' });             // 이유만 바꾸면 다음 행동은 그대로
  assert.equal(u.task.next_step, '요청 하나 보내기');

  // 연결된 세션이 있는 task를 옮기면 세션과 FOCUS가 따라가고 옮겨 간 에픽은 Doing이 된다(FR-17)
  put(db, t.task_id, 'now');
  const g = await epic('다른 에픽');
  const other = await task(g.epic_id, '먼저 있던 것');
  u = await call('task.edit', { _: [t.task_id], epic: g.epic_id });
  assert.equal(u.task.epic_id, g.epic_id);
  assert.equal(u.task.state, 'now');
  const gid = B.parseId('epic', g.epic_id);
  assert.equal(B.getSession(db, `S${B.parseId('task', t.task_id)}`).epic_id, gid);
  assert.equal(db.prepare('SELECT epic_id FROM focus').get()?.epic_id, gid);
  assert.equal(B.getEpic(db, gid).status, 'doing');
  assert.ok(B.getTask(db, B.parseId('task', t.task_id)).pos > B.getTask(db, B.parseId('task', other.task_id)).pos);
  await call('epic.drop', { _: [e.epic_id] });
  await rejects(call('task.edit', { _: [other.task_id], epic: e.epic_id }), 'not_allowed');
});

test('삭제와 버림은 다르다: 삭제는 행, 세션 목록, 그것을 가리키는 기록을 지운다', async () => {
  const { db } = fresh();
  const e = await epic();
  const t = await task(e.epic_id);
  const keep = await task(e.epic_id, '남는 것');
  put(db, t.task_id, 'now');
  const id = B.parseId('task', t.task_id);
  db.prepare("INSERT INTO switch (at, kind, to_kind, to_task_id, to_session_id) VALUES (?, 'start', 'task', ?, ?)").run(now(), id, `S${id}`);
  const r = await call('task.delete', { _: [t.task_id] });
  assert.equal(r.deleted.task_id, t.task_id);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM task WHERE id = ?').get(id)?.c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM task_session WHERE task_id = ?').get(id)?.c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM switch').get()?.c, 0);
  assert.equal(B.getSession(db, `S${id}`).place, 'unbound');
  await rejects(call('task.delete', { _: [t.task_id] }), 'not_found');

  // 에픽 삭제: task와 세션 연결, task 미정 세션, FOCUS를 지우고 그 에픽의 task 후보는 에픽만 떼어 남긴다
  const eid = B.parseId('epic', e.epic_id);
  put(db, keep.task_id, 'now');
  db.prepare("INSERT INTO session (id, host, place, epic_id, created_at) VALUES ('U', 'mac', 'unassigned', ?, ?)").run(eid, now());
  db.prepare("INSERT INTO proposal (text, kind, epic_id, source, session_id, created_at) VALUES ('에러 응답 형식 통일', 'task', ?, 'unassigned', 'U', ?)").run(eid, now());
  const d = await call('epic.delete', { _: [e.epic_id] });
  assert.deepEqual(d.deleted.tasks, [keep.task_id]);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM epic').get()?.c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM task').get()?.c, 0);
  assert.equal(B.getSession(db, 'U').place, 'unbound');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM focus').get()?.c, 0);
  const p = db.prepare('SELECT * FROM proposal').get();
  assert.equal(p?.state, 'pending');
  assert.equal(p?.epic_id, null);
});

test('편집용 채택: 새 에픽과 첫 task, 새 task, 기존 task에 넣기', async () => {
  const { db } = fresh();
  const c = () => ctxOf(db);
  const adopt = (args: Args) => tx(db, true, () => adoptProposal(c(), args));
  const e = await epic();
  const t = await task(e.epic_id);
  const eid = B.parseId('epic', e.epic_id);
  const add = (text: string, kind: string, epicId: number | null = null, source = 'found') => Number(db.prepare(
    'INSERT INTO proposal (text, kind, epic_id, source, created_at) VALUES (?, ?, ?, ?, ?)').run(text, kind, epicId, source, now()).lastInsertRowid);

  const r1 = add('북마크 요약 알림 봇', 'epic', null, 'off_board');
  assert.throws(() => adopt({ _: [`r${r1}`] }), { code: 'invalid' });
  assert.throws(() => adopt({ _: [`r${r1}`], as: 'epic', project: 'bots' }), { code: 'invalid' });   // 끝의 조건 없음
  let r = adopt({ _: [`r${r1}`], as: 'epic', project: 'bots', done_when: '매일 아침 요약이 온다', task_title: '요약 형식 정하기' });
  assert.equal(r.epic?.title, '북마크 요약 알림 봇');
  assert.equal(r.epic?.status, 'todo');
  assert.equal(r.task.title, '요약 형식 정하기');
  assert.equal(r.task.epic_id, r.epic?.epic_id);
  assert.equal(r.proposal.state, 'adopted');
  assert.equal(r.proposal.adopted_ref, r.epic?.epic_id);
  assert.throws(() => adopt({ _: [`r${r1}`], as: 'epic', project: 'bots', done_when: 'x' }), { code: 'not_allowed' });   // 이미 결정됨

  const r2 = add('에러 응답 형식 통일', 'task', eid, 'unassigned');
  r = adopt({ _: [`r${r2}`], as: 'task' });
  assert.equal(r.task.epic_id, e.epic_id);
  assert.equal(r.proposal.adopted_ref, r.task.task_id);

  const r3 = add('로그 켜는 법', 'task', eid, 'found');
  const before = db.prepare('SELECT COUNT(*) c FROM task').get()?.c;
  r = adopt({ _: [`r${r3}`], into: t.task_id });
  assert.equal(r.proposal.adopted_ref, t.task_id);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM task').get()?.c, before);          // 아무것도 만들지 않는다

  const r4 = add('주인 없는 task 후보', 'task');
  assert.throws(() => adopt({ _: [`r${r4}`], as: 'task' }), { code: 'invalid' });
  assert.equal(adopt({ _: [`r${r4}`], as: 'task', epic: e.epic_id, title: '다른 이름' }).task.title, '다른 이름');
  assert.equal(B.countN(c()).proposals, 0);
});

test('편집용 채택의 세션 연결: 제안을 낸 세션이 아직 그 자리에 있으면 채택한 task에 연결한다(FR-16)', async () => {
  const { db } = fresh();
  const c = () => ctxOf(db);
  const adopt = (args: Args) => tx(db, true, () => adoptProposal(c(), args));
  const switches = () => db.prepare('SELECT COUNT(*) c FROM switch').get()?.c;
  const ses = (id: string, place: string, epicId: number | null = null, taskId: number | null = null) => db.prepare(
    "INSERT INTO session (id, host, kind, place, epic_id, task_id, bound_by, last_input_at, created_at) VALUES (?, 'mac', 'user', ?, ?, ?, 'inferred', ?, ?)")
    .run(id, place, epicId, taskId, now(), now());
  const focusOn = (sid: string, kind: string, epicId: number | null = null, taskId: number | null = null) => db.prepare(
    'INSERT OR REPLACE INTO focus (id, session_id, kind, epic_id, task_id, since) VALUES (1, ?, ?, ?, ?, ?)').run(sid, kind, epicId, taskId, now());
  const propose = (text: string, kind: string, epicId: number | null, source: string, sid: string) => `r${db.prepare(
    'INSERT INTO proposal (text, kind, epic_id, source, session_id, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(text, kind, epicId, source, sid, now()).lastInsertRowid}`;
  const e = await epic();
  const eid = B.parseId('epic', e.epic_id);
  const base = await task(e.epic_id, '원래 하던 일');
  const baseId = B.parseId('task', base.task_id);

  // 1. FOCUS가 그 세션(보드 밖): FOCUS와 task를 도착한 상태로 맞추고 전환은 기록하지 않는다
  ses('S', 'off_board');
  focusOn('S', 'off_board');
  let r = adopt({ _: [propose('북마크 요약 알림 봇', 'epic', null, 'off_board', 'S')], as: 'epic', project: 'bots', done_when: '아침마다 요약이 온다' });
  assert.deepEqual(r.bound_session, { session_id: 'S', focus: true });
  assert.equal(r.task.state, 'now');
  assert.equal(r.epic?.status, 'doing');
  const tid = B.parseId('task', r.task.task_id);
  let s = B.getSession(db, 'S');
  assert.deepEqual([s.place, s.task_id, s.epic_id, s.bound_by, s.bind_from_state], ['task', tid, B.parseId('epic', r.epic?.epic_id), 'user', 'todo']);
  assert.deepEqual({ ...db.prepare('SELECT session_id, kind, task_id FROM focus').get() }, { session_id: 'S', kind: 'task', task_id: tid });
  assert.equal(db.prepare('SELECT COUNT(*) c FROM task_session WHERE task_id = ? AND session_id = ?').get(tid, 'S')?.c, 1);
  assert.equal(switches(), 0);
  later(1);
  let v = await call('hook.prompt', { session_id: 'S', host: 'mac', prompt: '계속하자' });   // 다음 입력은 같은 곳
  assert.equal(v.verdict, 'same');
  assert.equal(switches(), 0);

  // 2. FOCUS가 다른 곳(task 미정 세션 U, 지금은 S에 있음): 연결만 바꾸고 task는 todo. 다음 입력 때 보통의 도착 처리
  ses('U', 'unassigned', eid);
  r = adopt({ _: [propose('에러 응답 형식 통일', 'task', eid, 'unassigned', 'U')], as: 'task' });
  assert.deepEqual(r.bound_session, { session_id: 'U', focus: false });
  assert.equal(r.task.state, 'todo');
  const uid = B.parseId('task', r.task.task_id);
  s = B.getSession(db, 'U');
  assert.deepEqual([s.place, s.task_id, s.bound_by], ['task', uid, 'user']);
  assert.equal(db.prepare('SELECT session_id FROM focus').get()?.session_id, 'S');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM task_session WHERE task_id = ?').get(uid)?.c, 0);
  later(1);
  v = await call('hook.prompt', { session_id: 'U', host: 'mac', prompt: '에러 형식 보자' });
  assert.equal(v.here?.task_id, r.task.task_id);
  assert.equal(B.getTask(db, uid).state, 'now');

  // 3. --into: 기존 task에 넣어도 같다. FOCUS가 그 세션이면 그 task가 하는 중이 된다
  ses('X', 'off_board');
  focusOn('X', 'off_board');
  r = adopt({ _: [propose('trace 로그 켜기', 'epic', null, 'off_board', 'X')], into: base.task_id });
  assert.deepEqual(r.bound_session, { session_id: 'X', focus: true });
  assert.equal(B.getTask(db, baseId).state, 'now');
  assert.equal(B.getSession(db, 'X').task_id, baseId);

  // 4. 제안을 낸 세션이 이미 다른 곳으로 옮겨 갔으면 건드리지 않는다
  ses('M', 'off_board');
  const moved = propose('옮겨 간 세션의 제안', 'epic', null, 'off_board', 'M');
  db.prepare("UPDATE session SET place = 'task', epic_id = ?, task_id = ? WHERE id = 'M'").run(eid, baseId);
  ses('W', 'unassigned', eid);
  const other = (await epic('다른 에픽')).epic_id;
  const wrongEpic = propose('다른 에픽의 후보', 'task', eid, 'unassigned', 'W');
  db.prepare("UPDATE session SET epic_id = ? WHERE id = 'W'").run(B.parseId('epic', other));
  ses('F', 'task', eid, baseId);
  const found = propose('작업 중 발견', 'epic', null, 'found', 'F');
  const before = db.prepare('SELECT * FROM session ORDER BY id').all().map((x) => ({ ...x }));
  const focusBefore = { ...db.prepare('SELECT * FROM focus').get() };
  for (const id of [moved, found]) assert.equal(adopt({ _: [id], as: 'epic', project: 'p', done_when: 'd' }).bound_session, null);
  assert.equal(adopt({ _: [wrongEpic], as: 'task' }).bound_session, null);
  assert.deepEqual(db.prepare('SELECT * FROM session ORDER BY id').all().map((x) => ({ ...x })), before);
  assert.deepEqual({ ...db.prepare('SELECT * FROM focus').get() }, focusBefore);
});

test('제안을 덤프로 보내기, 버리기', async () => {
  const { db } = fresh();
  const add = (text: string) => Number(db.prepare("INSERT INTO proposal (text, kind, source, created_at) VALUES (?, 'epic', 'user', ?)").run(text, now()).lastInsertRowid);
  const a = add('타입 강의 듣기');
  const b = add('아무거나');
  const r = await call('proposal.dump', { _: [`r${a}`] });
  assert.equal(r.proposal.state, 'dumped');
  assert.equal(r.dump.text, '타입 강의 듣기');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM dump_item').get()?.c, 1);
  assert.equal((await call('proposal.drop', { _: [`r${b}`] })).proposal.state, 'dropped');
  await rejects(call('proposal.drop', { _: [`r${a}`] }), 'not_allowed');
  await rejects(call('proposal.drop', { _: ['r99'] }), 'not_found');
});

test('덤프: 쉼표로 나눈 약식 입력, 지우기, 끝이 있는 일 하나를 떼어 제안함에', async () => {
  const { db } = fresh();
  let r = await call('dump.add', { _: ['북마크읽기,알고리즘풀기, 타입 강의 듣기,,'] });
  assert.deepEqual(r.items.map((i) => i.text), ['북마크읽기', '알고리즘풀기', '타입 강의 듣기']);
  assert.equal(r.count, 3);
  r = await call('dump.add', { _: ['산책', '하기'] });                                // 따옴표 없이 친 띄어쓰기는 한 항목
  assert.deepEqual(r.items.map((i) => i.text), ['산책 하기']);
  await rejects(call('dump.add', { _: [' , '] }), 'invalid');

  const p = await call('dump.propose', { _: ['d1', '북마크', '요약', '알림', '봇'] });
  assert.equal(p.proposal.text, '북마크 요약 알림 봇');
  assert.equal(p.proposal.source, 'dump');
  assert.equal(p.n.proposals, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM dump_item WHERE id = 1').get()?.c, 1);   // 덤프 항목은 남는다
  await rejects(call('dump.propose', { _: ['d1'] }), 'invalid');
  await rejects(call('dump.propose', { _: ['d99', 'x'] }), 'not_found');

  assert.equal((await call('dump.remove', { _: ['d2'] })).removed.text, '알고리즘풀기');
  await rejects(call('dump.remove', { _: ['d2'] }), 'not_found');
});

test('프로젝트: 이름이 겹치면 conflict, 닫히지 않은 에픽이 있으면 보관하지 않는다, 보관한 곳에 에픽을 넣으면 보관이 풀린다', async () => {
  fresh();
  const p = (await call('project.add', { _: ['olivvy'] })).project;
  assert.equal(p.name, 'olivvy');
  await rejects(call('project.add', { _: ['olivvy'] }), 'conflict');
  const e = (await call('epic.add', { _: [], project: 'olivvy', title: '칸반', done_when: '게시됨' })).epic;
  await rejects(call('project.archive', { _: ['olivvy'] }), 'not_allowed');
  await call('epic.drop', { _: [e.epic_id] });
  assert.ok((await call('project.archive', { _: [p.project_id] })).project.archived_at);
  await call('epic.add', { _: [], project: 'olivvy', title: '새 글', done_when: '올라감' });
  assert.equal((await call('project.add', { _: ['x'] })).project.archived_at, null);
  assert.equal((await call('project.archive', { _: ['x'] })).project.name, 'x');
  assert.equal((await call('project.add', { _: ['x'] })).project.archived_at, null);   // 보관한 이름을 다시 넣으면 되살린다
  await rejects(call('project.archive', { _: ['없는것'] }), 'not_found');
});

test('settings, init', async () => {
  fresh();
  const s = (await call('settings.get')).settings;
  assert.equal(s.idle_gap_hours, 6);
  assert.equal(s.lock_at, null);
  assert.deepEqual(await call('settings.set', { _: ['park_stale_days', '3'] }), { key: 'park_stale_days', value: 3 });
  assert.equal((await call('settings.get')).settings.park_stale_days, 3);
  await rejects(call('settings.set', { _: ['nope', '1'] }), 'invalid');
  await rejects(call('settings.set', { _: ['trail_keep', 'many'] }), 'invalid');
  await rejects(call('settings.set', { _: ['trail_keep', '-1'] }), 'invalid');
  await rejects(call('settings.set', { _: ['trail_keep'] }), 'invalid');
  assert.deepEqual(await call('init'), { ok: true, schema_version: 1 });
});

test('settings: theme(보드 화면)은 정하기 전에는 없고, 네 이름만 받는다', async () => {
  fresh();
  assert.equal('theme' in (await call('settings.get')).settings, false);
  assert.deepEqual(await call('settings.set', { _: ['theme', 'light'] }), { key: 'theme', value: 'light' });
  assert.equal((await call('settings.get')).settings.theme, 'light');
  assert.deepEqual(await call('settings.set', { _: ['theme', ' auto '] }), { key: 'theme', value: 'auto' });
  assert.equal((await call('settings.get')).settings.theme, 'auto');
  await rejects(call('settings.set', { _: ['theme', 'solarized'] }), 'invalid');
  await rejects(call('settings.set', { _: ['theme'] }), 'invalid');
  assert.equal((await call('settings.get')).settings.theme, 'auto', '잘못된 값은 남지 않는다');
});
