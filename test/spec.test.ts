// 명세 파일과 실행기. 명세의 규칙이 맞는지는 다른 테스트가 op를 통해 본다. 여기서는 틀이 지켜지는지만 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadSpec, SPEC_FILE, validate } from '../src/spec/load.ts';
import { analyze, enums, inspect, transitions, usage, violations } from '../src/spec/check.ts';
import { DatabaseSync } from 'node:sqlite';
import { moveSql, run, SpecError } from '../src/spec/engine.ts';
import type { Spec } from '../src/spec/engine.ts';
import { ops, perform } from '../src/client.ts';
import { host, now } from '../src/db.ts';
import { fresh } from './helper.ts';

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
  assert.deepEqual(violations({ procedures: { p: { params: ['s'], steps: [{ move: 'session.bound_by', to: null, where: 'id = :s' }] } } }), []);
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

// ---- 부르는 쪽 (ops, triggers, flows)과 맹점 ----
const edited = (change: (s: Spec) => void): Spec => { const s = structuredClone(loadSpec()); change(s); return s; };
const broken = async (change: (s: Spec) => void) => (await inspect(edited(change), await ops())).violations.join('\n');
const drop = (list: string[] = [], x: string) => { assert.ok(list.includes(x), x); list.splice(list.indexOf(x), 1); };

test('위반이 없고, 계기가 없는 명령과 닿는 writer가 없는 column이 맹점으로 나온다', async () => {
  const { violations: v, gaps } = await inspect(loadSpec(), await ops());
  assert.deepEqual(v, []);
  const items = (title: string) => gaps.find((g) => g.title.startsWith(title))?.items ?? [];
  assert.ok(items('계기가 직접 입력뿐인 op').includes('epic.edit'));
  assert.ok(!items('계기가 직접 입력뿐인 op').includes('task.done'));
  assert.ok(items('닿는 writer가 없는 column').some((x) => x.startsWith('epic.split_done ')));
  assert.ok(items('닿지 않는 enum 값').some((x) => x.startsWith('proposal.source = dump ')));
  // --unrelated로 표시한 세션에는 그 뒤로 문맥이 실리지 않는다
  assert.ok(items('글을 내는 port가 침묵하는').some((x) => x.startsWith('session.kind = unrelated ')));
  assert.deepEqual(items('표본이 한 번도 돌리지 못한 전이'), []);
  assert.ok(!items('어느 곳도 읽지 않는 column').includes('project.created_at'));   // project archive의 결과에 나온다
  assert.deepEqual(items('읽는 곳이 없는 설정'), ['debounce_min', 'lock_at', 'nudge_at', 'split_nudge_at']);
});

test('ops에서 op를 지우면 위반이고, 그 op는 부를 수 없다', async () => {
  const change = (s: Spec) => { delete s.ops?.['trail']; };
  assert.match(await broken(change), /등록된 op가 명세의 ops에 없다: trail/);
  const { db } = fresh(), def = (await ops())['trail'];
  assert.ok(def);
  assert.throws(() => perform(edited(change), 'trail', def, { db, now: now(), host: host() }, {}), SpecError);
});

test('op의 runs에서 procedure를 지우면 위반이고, 그 procedure는 실행이 거절된다', async () => {
  const change = (s: Spec) => { drop(s.ops?.['epic.done']?.runs, 'epic_done_session'); };
  assert.match(await broken(change), /op epic\.done: 명세의 runs에 없는 procedure를 불렀습니다: epic_done_session/);
  const { db } = fresh(), def = (await ops())['epic.done'];
  assert.ok(def);
  assert.throws(() => perform(edited(change), 'epic.done', def, { db, now: now(), host: host() }, { _: [], session: 'A' }), SpecError);
  // 부르지 않는 것을 적어 두어도 위반이다
  assert.match(await broken((s) => { s.ops?.['view']?.runs.push('bump_rev'); }), /op view: runs의 bump_rev를 어느 꼴로도 부르지 않는다/);
});

test('op 밖에서 도는 procedure도 flow에 run으로 적힌 것뿐이다', async () => {
  assert.match(await broken((s) => { s.flows!['every_op'] = s.flows!['every_op']!.filter((x) => x.run !== 'left_count'); }), /left_count/);
});

test('procedure 안의 :이름을 잘못 적으면 위반이다', async () => {
  assert.match(await broken((s) => {
    const step = s.procedures?.['task_done']?.steps.find((x) => x.move === 'task.state');
    assert.ok(step);
    step.where = String(step.where).replace(/:\w+/, ':oops');
  }), /task_done step \d+: 묶이지 않은 이름 :oops/);
});

test('글과 flow의 선택지가 어긋나면 어느 쪽이든 위반이다', async () => {
  const options = (s: Spec, flow: string, actor: string) => s.flows?.[flow]?.find((x) => x.choice === actor)?.options;
  assert.match(await broken((s) => drop(options(s, 'user_prompt', 'agent'), 'epic done --session <S>')), /plugin\/rules\/session\.md의 명령이 flow의 선택지에 없다: epic done --session/);
  assert.match(await broken((s) => drop(options(s, 'user_prompt', 'agent'), 'show')), /render_context의 명령이 flow의 선택지에 없다: show/);
  assert.match(await broken((s) => drop(options(s, 'sort_prompt', 'agent'), 'sort queue')), /plugin\/skills\/sort\/SKILL\.md의 명령이 flow의 선택지에 없다: sort queue/);
  assert.match(await broken((s) => drop(options(s, 'sort_prompt', 'user'), 'task set <task> --state drop')), /sort\.queue의 명령이 flow의 선택지에 없다: task set t\d+ --state drop/);
  assert.match(await broken((s) => { options(s, 'user_prompt', 'agent')?.push('epic edit <epic> --split-done yes'); }), /선택지가 글\(.*\)에 없다: epic edit/);
});

test('INSERT가 정하는 enum 값은 전이 표에 나오고, init이 없거나 실제와 다르면 위반이다', async () => {
  const t = transitions(loadSpec(), 'task.state').filter((x) => x.from?.length === 0);
  assert.deepEqual(t.map((x) => [x.by, x.to]), [['create_task', 'todo']]);
  const init = (s: Spec) => s.procedures?.['create_task']?.steps.find((x) => x.init);
  assert.match(await broken((s) => { delete init(s)?.init; }), /create_task step \d+: INSERT가 정하는 enum column task\.state의 값이 init에 없다/);
  assert.match(await broken((s) => { init(s)!.init = { 'task.state': "'now'" }; }), /init의 task\.state는 now인데 실제로는 todo가 들어갔다/);
});

test('INSERT가 적지 않아 기본값이 들어가는 column은 그 INSERT가 쓴 것이 아니다', () => {
  const u = usage(loadSpec());
  assert.deepEqual([...u['epic.split_done']?.writers ?? []], ['epic_edit']);
  assert.ok(u['epic.title']?.writers.has('create_epic'));
});

test('process의 진입마다 trigger가 있다', async () => {
  const entries = Object.values(loadSpec().triggers ?? {}).flatMap((t) => t.entry);
  const hooks = readFileSync(join(dirname(SPEC_FILE), '..', '..', 'plugin', 'hooks', 'hooks.json'), 'utf8');
  const wired = [...hooks.matchAll(/koguma-hook\\" ([a-z-]+)"/g)].map(([, name]) => `hook ${name}`);
  assert.equal(wired.length, 5);
  // hook summarize는 응답이 끝날 때 hook이 스스로 띄운다
  for (const e of [...wired, 'hook summarize', 'op', 'watch', 'board', 'spec']) assert.ok(entries.includes(e), e);
});
