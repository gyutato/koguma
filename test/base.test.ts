import test from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { fresh, later } from './helper.ts';
import { host, now, tx } from '../src/db.ts';
import * as B from '../src/board.ts';
import { sessionRow } from '../src/narrow.ts';
import type { Ctx } from '../src/types.ts';

function ctxOf(db: DatabaseSync): Ctx { return { db, now: now(), host: host() }; }
function session(db: DatabaseSync, id: string, place: string, epicId?: number, taskId?: number) {
  db.prepare("INSERT INTO session (id, host, place, epic_id, task_id, last_input_at, created_at) VALUES (?, 'mac', ?, ?, ?, ?, ?)")
    .run(id, place, epicId ?? null, taskId ?? null, now(), now());
  return sessionRow(db.prepare('SELECT * FROM session WHERE id = ?').get(id));
}

test('도착 처리: 전환, 돌아옴, 일하는 중인 세션', () => {
  const { db } = fresh();
  let c = ctxOf(db);
  const e = B.createEpic(c, { project: 'rest-api', title: '코드베이스 개선', done_when: '구조 문서가 있다' });
  const t1 = B.createTask(c, { epic_id: e.id, title: 'trace 추적' });
  const t2 = B.createTask(c, { epic_id: e.id, title: '정의 정리' });

  const a = session(db, 'A', 'task', e.id, t1.id);
  let r = tx(db, true, () => B.arrive(c, a));
  assert.equal(r.verdict, 'same');                 // 처음: 전환 없음
  assert.equal(B.getTask(db, t1.id).state, 'now');
  assert.equal(B.getEpic(db, e.id).status, 'doing');

  later(30); c = ctxOf(db);
  const b = session(db, 'B', 'task', e.id, t2.id);
  r = tx(db, true, () => B.arrive(c, b));
  assert.equal(r.verdict, 'switch');
  assert.equal(r.needs_reason, true);
  assert.equal(r.from?.task, 'trace 추적');
  assert.equal(r.from?.minutes_ago, 30);
  assert.equal(r.from?.left_open, true);
  assert.equal(B.getTask(db, t1.id).state, 'open');
  assert.deepEqual(B.countN(c), { total: 1, open: 1, proposals: 0, unassigned: 0, stale_park: 0 });

  later(5); c = ctxOf(db);
  r = tx(db, true, () => B.arrive(c, B.getSession(db, 'A')));
  assert.equal(r.verdict, 'return');
  assert.equal(r.needs_reason, false);
  assert.equal(B.getTask(db, t1.id).state, 'now');
  assert.equal(B.getTask(db, t2.id).state, 'open');

  // B가 일하는 중이면 떠나도 하다 맒이 되지 않는다
  later(1); c = ctxOf(db);
  db.prepare("UPDATE session SET responding = 1 WHERE id = 'A'").run();
  r = tx(db, true, () => B.arrive(c, B.getSession(db, 'B')));
  assert.equal(r.verdict, 'return');
  assert.equal(r.from?.left_open, false);
  assert.equal(B.getTask(db, t1.id).state, 'now');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM switch').get()?.c, 3);
});

test('글자 수 제한과 id', () => {
  fresh();
  assert.throws(() => B.clean('next_why', 'ㄱ'.repeat(61)), { code: 'too_long' });
  assert.equal(B.parseId('task', 't12'), 12);
  assert.equal(B.parseId('task', '12'), 12);
  assert.throws(() => B.parseId('task', 'e3'), { code: 'invalid' });
});
