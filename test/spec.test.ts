// 명세 파일과 실행기. 명세의 규칙이 맞는지는 다른 테스트가 op를 통해 본다. 여기서는 틀이 지켜지는지만 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSpec, validate } from '../src/spec/load.ts';
import { analyze, enums, transitions, usage, violations } from '../src/spec/check.ts';
import { DatabaseSync } from 'node:sqlite';
import { moveSql, run } from '../src/spec/engine.ts';

test('명세가 틀에 맞고 위반이 없다', () => {
  const spec = loadSpec();
  assert.deepEqual(violations(spec), []);
});

test('모르는 낱말이나 낱말이 둘인 step은 읽을 때 실패한다', () => {
  assert.throws(() => validate({ procedures: { p: { steps: [{ sql: 'SELECT 1', let: { a: '1' } }] } } }), /낱말은 하나/);
  assert.throws(() => validate({ procedures: { p: { steps: [{ sql: 'SELECT 1', oops: 1 }] } } }), /모르는 key/);
  assert.throws(() => validate({ procedures: { p: { steps: [{ call: 'none' }] } } }), /없는 procedure/);
});

test('enum column을 sql로 바꾸면 위반으로 나온다', () => {
  const spec = { procedures: { p: { steps: [{ sql: "UPDATE task SET state = 'done' WHERE id = :id" }] } } };
  assert.match(violations(spec).join(), /task\.state/);
  const bad = { procedures: { p: { steps: [{ move: 'task.state', to: 'nope' }] } } };
  assert.match(violations(bad).join(), /없는 값 nope/);
});

test('move는 from과 where를 AND로 묶은 UPDATE가 된다', () => {
  assert.equal(moveSql({ move: 'task.state', from: ['now'], to: 'open', where: 'id = :t', set: { left_at: ':now' } }),
    "UPDATE task SET state = 'open', left_at = :now WHERE state IN ('now') AND (id = :t)");
  assert.equal(moveSql({ move: 'task.state', to: 'now' }), "UPDATE task SET state = 'now'");
  assert.equal(moveSql({ move: 'session.bound_by', to: null, where: 'id = :s' }), 'UPDATE session SET bound_by = NULL WHERE (id = :s)');
});

test('move의 to는 null일 수 있고, set으로 다른 enum column을 바꾸면 위반으로 나온다', () => {
  assert.deepEqual(violations({ procedures: { p: { steps: [{ move: 'session.bound_by', to: null, where: 'id = :s' }] } } }), []);
  const bad = { procedures: { p: { steps: [{ move: 'session.place', to: 'unbound', set: { bound_by: 'NULL' } }] } } };
  assert.match(violations(bad).join(), /session\.bound_by/);
});

test('fail의 message는 SQL 식이고, 정수 인자는 INTEGER로 묶인다', () => {
  const db = new DatabaseSync(':memory:');
  const spec = validate({ procedures: {
    inner: { params: ['id'], steps: [{ fail: 'not_found', when: ':id > 1', message: "'t' || :id || '이(가) 없습니다.'" }, { return: { id: ':id + 1' } }] },
    outer: { params: ['id'], steps: [{ call: 'inner', args: { id: ':id' }, as: 'r' }, { return: { ref: "'t' || :r_id" } }] },
  } });
  assert.deepEqual(run(db, spec, 'outer', { id: 1 }), { ref: 't2' });
  assert.throws(() => run(db, spec, 'outer', { id: 12 }), { code: 'not_found', message: 't12이(가) 없습니다.' });
  db.close();
});

test('전이 표와 읽고 쓰는 column이 명세에서 계산된다', () => {
  const spec = loadSpec(), steps = analyze(spec);
  assert.deepEqual(enums()['task.state'], ['todo', 'now', 'open', 'park', 'done', 'drop']);
  const t = transitions(spec, 'task.state', steps);
  assert.ok(t.some((x) => x.by === 'arrive' && x.to === 'open' && x.from?.join() === 'now'));
  assert.ok(t.some((x) => x.by === 'arrive' && x.to === 'now' && x.from === null));
  const u = usage(spec, steps);
  assert.ok(u['task.left_at']?.writers.has('arrive'));
  assert.ok(u['session.last_response_at']?.readers.has('arrive'));   // view(session_working)를 거쳐 읽는다
});
