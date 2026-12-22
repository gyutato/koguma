// 명세 파일과 실행기. 명세의 규칙이 맞는지는 다른 테스트가 op를 통해 본다. 여기서는 틀이 지켜지는지만 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { loadSpec, SPEC_FILE, validate } from '../src/spec/load.ts';
import { analyze, cli, enums, GONE, inspect, transitions, usage, violations } from '../src/spec/check.ts';
import { DatabaseSync } from 'node:sqlite';
import { ask, moveSql, run, SpecError } from '../src/spec/engine.ts';
import type { Spec } from '../src/spec/engine.ts';
import { ops, perform } from '../src/client.ts';
import { help, intro } from '../src/spec/guide.ts';
import { World } from '../src/spec/world.ts';
import { fmtId } from '../src/board.ts';
import { host, now } from '../src/db.ts';
import { parseSummary } from '../src/hook/summarize.ts';
import type { OpDef } from '../src/types.ts';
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
  assert.ok(items('닿는 writer가 없는 column').some((x) => x.startsWith('settings.value ')));
  assert.ok(!items('계기가 직접 입력뿐인 op').includes('propose'));
  assert.ok(items('닿지 않는 enum 값').some((x) => x.startsWith('proposal.source = dump ')));
  // 정리 대화에는 문맥이 실리지 않는다. --unrelated로 표시한 세션에는 다시 연결할 계기가 되는 한 줄이 실린다
  assert.ok(items('글을 내는 port가 침묵하는').some((x) => x.startsWith('session.kind = tidy ')));
  assert.ok(!items('글을 내는 port가 침묵하는').some((x) => x.startsWith('session.kind = unrelated ')));
  assert.deepEqual(items('표본이 한 번도 돌리지 못한 전이'), []);
  assert.ok(!items('어느 곳도 읽지 않는 column').includes('project.created_at'));   // project archive의 결과에 나온다
  assert.deepEqual(items('읽는 곳이 없는 설정'), ['debounce_min', 'lock_at', 'nudge_at', 'split_nudge_at']);
  // 계기를 만들지도, 두는 이유를 적지도 않은 맹점은 없다
  assert.deepEqual(gaps.flatMap((g) => g.items.filter((x) => !g.known[x])), []);
});

test('알고 둔 맹점: 적지 않은 것은 새 맹점으로 나뉘고, 더는 맹점이 아닌 것이나 없는 종류를 적으면 위반이다', async () => {
  const reg = await ops(), known = (s: Spec, id: string, name: string) => { const k = s.known?.find((x) => x.gaps[id]?.includes(name)); assert.ok(k, name); return k; };
  const less = await cli(edited((s) => drop(known(s, 'op', 'trail').gaps['op'], 'trail')), reg, ['check']);
  assert.ok(less.ok);
  assert.match(less.text, /== 새 맹점: 1\n[^=]*- trail\n[^=]*== 알고 둔 맹점: \d+\n {2}이유 1: /);
  const more = await cli(edited((s) => { known(s, 'op', 'trail').gaps['op']?.push('task.done'); }), reg, ['check']);
  assert.ok(!more.ok);
  assert.match(more.text, /위반 1건\n.*더는 맹점이 아니다.*op의 task\.done/);
  assert.match(await broken((s) => { s.known?.push({ why: '까닭', gaps: { 없는것: ['x'] } }); }), /없는 맹점의 종류가 있다: 없는것/);
  assert.throws(() => validate({ known: [{ why: ' ', gaps: {} }] }), /why가 비었습니다/);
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
  assert.match(await broken((s) => drop(options(s, 'user_prompt', 'agent'), 'epic done <epic> --session <S>')), /plugin\/rules\/session\.md의 명령이 flow의 선택지에 없다: epic done <epic_id> --session/);
  assert.match(await broken((s) => drop(options(s, 'user_prompt', 'agent'), 'show')), /render_context의 명령이 flow의 선택지에 없다: show/);
  assert.match(await broken((s) => drop(options(s, 'sort_prompt', 'agent'), 'sort queue')), /plugin\/skills\/sort\/SKILL\.md의 명령이 flow의 선택지에 없다: sort queue/);
  assert.match(await broken((s) => drop(options(s, 'sort_prompt', 'user'), 'task set <task> --state drop')), /sort\.queue의 명령이 flow의 선택지에 없다: task set t\d+ --state drop/);
  assert.match(await broken((s) => { options(s, 'user_prompt', 'agent')?.push('epic edit <epic> --title <글>'); }), /선택지가 글\(.*\)에 없다: epic edit/);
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
  assert.deepEqual([...u['epic.split_done']?.writers ?? []], []);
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

// ---- 손으로 적은 선언을 실제와 견준다 ----
const flowOf = (s: Spec, t: string) => { const f = s.flows?.[t]; assert.ok(f, t); return f; };

test('flow의 hook 줄은 실제 hook이 부른 op와 같아야 한다', async () => {
  // 거짓 줄을 넣으면 맹점 목록에서 그 op가 빠지기 전에 위반이 된다
  assert.match(await broken((s) => { flowOf(s, 'injected_prompt').push({ op: 'task next <글> --session <S>' }); }), /injected_prompt step 2: flow에 있지만 실제로는 한 번도 부르지 않았다: task next/);
  assert.match(await broken((s) => { flowOf(s, 'session_end').push({ op: 'epic edit <epic> --title <글>', if: '가끔' }); }), /session_end step \d+: flow에 있지만 실제로는 한 번도 부르지 않았다: epic edit/);
  assert.match(await broken((s) => { s.flows!['interrupt'] = flowOf(s, 'interrupt').filter((x) => !x.op?.startsWith('hook stop')); }), /interrupt: 실제로 부른 op가 flow에 없다: hook stop/);
  // 인자까지 본다
  assert.match(await broken((s) => { flowOf(s, 'session_compact').find((x) => x.op?.includes('--board-sent'))!.op = 'local hook --session-id <S> --pid <pid> --spawned <0이나 1> --parent-session-id <P>'; }), /session_compact: 실제로 부른 op가 flow에 없다: local hook/);
  // if가 있고 없음과 순서
  assert.match(await broken((s) => { delete flowOf(s, 'response_end').find((x) => x.op?.startsWith('hook stop'))!.if; }), /response_end step \d+: if가 없는데 부르지 않은 때가 있다: hook stop/);
  assert.match(await broken((s) => { flowOf(s, 'session_start').find((x) => x.op?.startsWith('local session'))!.if = '가끔'; }), /session_start step 1: if가 붙어 있지만 부르지 않은 때가 없다/);
  assert.match(await broken((s) => { const f = flowOf(s, 'session_start'), i = f.findIndex((x) => x.op?.startsWith('local hook')); f.unshift(...f.splice(i, 1)); }), /session_start step \d+: 실제로는 앞의 줄보다 먼저 불렀다/);
});

test('견줄 hook이 없는 출발점에는 쓰는 op를 적을 수 없다', async () => {
  assert.match(await broken((s) => { flowOf(s, 'board_open').push({ op: 'task next <글> --session <S>' }); }), /board_open step \d+: 실제와 견줄 수 없는 출발점에는 읽기만 하는 op만 적는다/);
});

test('scenario의 by는 그 출발점의 선택지에 있는 명령이어야 한다', async () => {
  const world = new World(loadSpec());
  await world.step({ after: 0, op: 'epic add --project p --title 에픽 --done-when 끝', by: 'sort_prompt' });
  await assert.rejects(world.step({ after: 0, op: 'epic edit e1 --title 제목', by: 'user_prompt' }), /user_prompt의 선택지에 없는 명령/);
  await assert.rejects(world.step({ after: 0, op: 'count', by: '없는것' }), /by가 trigger가 아닙니다/);
  await world.step({ after: 0, op: 'epic edit e1 --title 제목', by: 'manual' });
  world.close();
});

test('op의 write와 runs, forms와 코드가 찾아보는 옵션이 어긋나면 위반이다', async () => {
  const reg = await ops(), next = reg['task.next'], view = reg['view'];
  assert.ok(next && view);
  const flipped = async (o: Record<string, OpDef>) => (await inspect(loadSpec(), { ...reg, ...o })).violations.join('\n');
  assert.match(await flipped({ 'task.next': { ...next, write: false } }), /op task\.next: procedure를 부르는데 write가 아니다/);
  assert.match(await flipped({ view: { ...view, write: true } }), /op view: write인데 부르는 procedure가 없다/);
  assert.match(await broken((s) => { s.ops!['trail']!.forms = ['']; }), /op trail: 코드가 찾아보는 옵션이 forms에 없다: --limit/);
  assert.match(await broken((s) => { s.ops!['count']!.forms = ['[--limit <수>]']; }), /op count: forms의 옵션을 코드가 찾아보지 않는다: --limit/);
});

test('sort.queue가 하다 만 task에만 내는 선택지도 대조된다', async () => {
  const reg = await ops(), queue = reg['sort.queue'];
  assert.ok(queue);
  const run: OpDef['run'] = (ctx, args) => {
    const r: { items: { kind: string; choices: { do: string | null }[] }[] } = JSON.parse(JSON.stringify(queue.run(ctx, args)));
    for (const i of r.items) if (i.kind === 'open_task') for (const c of i.choices) if (c.do?.endsWith('drop')) c.do = c.do.replace(/^task set (\S+) .*/, 'task delete $1');
    return r;
  };
  assert.match((await inspect(loadSpec(), { ...reg, 'sort.queue': { ...queue, run } })).violations.join(), /sort\.queue의 명령이 flow의 선택지에 없다: task delete/);
});

test('글이 없는 명령을 부르라고 하면 위반이다', async () => {
  const root = join(dirname(SPEC_FILE), '..', '..'), rules = 'plugin/rules/session.md', dir = mkdtempSync(join(tmpdir(), 'koguma-text-')), file = join(dir, 'session.md');
  writeFileSync(file, readFileSync(join(root, rules), 'utf8') + '\nkoguma task progress --session {S}\n');
  assert.match(await broken((s) => { const c = flowOf(s, 'user_prompt').find((x) => x.choice); c!.source = c!.source!.map((x) => (x === rules ? relative(root, file) : x)); }), /없는 명령이 있다: koguma task progress/);
});

test('맹점: 옵션 없이 부르는 op의 옵션, 자기만 읽는 column, NULL만 들어가는 column, 값을 실제로 쓰는 곳', async () => {
  const { gaps } = await inspect(loadSpec(), await ops());
  const has = (title: string, item: string) => assert.ok(gaps.find((g) => g.title.startsWith(title))?.items.some((x) => x.startsWith(item)), `${title}: ${item}`);
  has('닿는 op의 옵션', 'summary.targets: --task');
  has('어느 곳도 읽지 않는', 'task.prev_next  (자기를 다시 쓸 때만 읽는다: set_next)');
  has('어느 곳도 읽지 않는', 'session.parent_session_id  (');
  has('닿는 writer가 있지만', 'epic.purpose  (');
  has('닿는 writer가 있지만', 'project.archived_at  (');
  has('닿지 않는 enum 값', 'proposal.source = found  (쓰는 곳: propose)');
  has('닿지 않는 enum 값', 'proposal.source = dump  (쓰는 곳: dump_propose)');
  assert.ok(!gaps.find((g) => g.title.startsWith('어느 곳도 읽지 않는'))?.items.some((x) => x.startsWith('epic.pos')), '순서로만 읽는 것도 읽은 것이다');
  assert.match((await cli(loadSpec(), await ops(), ['check'])).text, /강제되지 않는 선언[\s\S]*in과 out/);
});

// ---- 틀의 의미: 머리 주석에 적힌 대로인가 ----
const once = (procedures: Record<string, unknown>, args: Record<string, unknown> = {}) => {
  const db = new DatabaseSync(':memory:');
  try { return run(db, validate({ procedures }), 'p', args); } finally { db.close(); }
};

test('when은 수와 NULL만 받는다. 글이면 멈춘다', () => {
  const p = (when: string) => ({ p: { steps: [{ when, return: { x: '1' } }] } });
  assert.deepEqual(once(p('0.5')), { x: 1 });
  for (const w of ['0', 'NULL', '0.0', '1 > 2']) assert.equal(once(p(w)), null, w);
  for (const w of ["'abc'", "'0'", "''"]) assert.throws(() => once(p(w)), SpecError, w);
});

test('let과 call을 거쳐도 SQL에서 나온 type이 남는다', () => {
  assert.deepEqual(once({
    q: { params: ['v'], steps: [{ return: { t: 'typeof(:v)', v: ':v' } }] },
    p: { params: ['n'], steps: [{ let: { a: '7.0', b: '7' } }, { call: 'q', args: { v: ':a' }, as: 'r' }, { return: { half: ':a / 2', whole: ':b / 2', t: ':r_t', back: 'typeof(:r_v)', n: 'typeof(:n)' } }] },
  }, { n: 3 }), { half: 3.5, whole: 3, t: 'real', back: 'real', n: 'integer' });
});

test('as로 묶는 이름은 이번 call이 돌려주지 않았으면 NULL이다', () => {
  assert.deepEqual(once({
    q: { params: ['go'], steps: [{ when: ':go', return: { v: '5' } }] },
    p: { steps: [{ call: 'q', args: { go: '1' }, as: 'r' }, { let: { first: ':r_v' } }, { call: 'q', args: { go: '0' }, as: 'r' }, { return: { first: ':first', second: ':r_v' } }] },
  }), { first: 5, second: null });
});

test('sql에 문이 둘이면 거절한다. 주석과 끝의 ;은 괜찮다', () => {
  const p = (sql: string) => ({ p: { steps: [{ sql }] } });
  assert.throws(() => once(p('CREATE TABLE a (x); CREATE TABLE b (x)')), SpecError);
  assert.equal(once(p('CREATE TABLE a (x); -- 끝\n')), null);
  assert.throws(() => analyze(validate({ procedures: p('DELETE FROM focus; DELETE FROM task') })), SpecError);
});

test('now를 다시 묶는 것과 자기를 부르는 call은 loader가 거절한다', () => {
  assert.throws(() => validate({ procedures: { p: { params: ['now'], steps: [] } } }), /now/);
  assert.throws(() => validate({ procedures: { p: { steps: [{ let: { now: '1' } }] } } }), /now/);
  assert.throws(() => validate({ procedures: { p: { steps: [{ call: 'p' }] } } }), /자기를 다시 부릅니다: p -> p/);
  assert.throws(() => validate({ procedures: { p: { steps: [{ call: 'q' }] }, q: { steps: [{ call: 'p' }] } } }), /p -> q -> p/);
});

test('행을 지우는 것도 전이 표에 나온다', () => {
  const t = transitions(loadSpec(), 'task.state').filter((x) => x.to === GONE);
  assert.deepEqual(t.map((x) => x.by), ['remove_tasks']);
});

// ---- 명세와 코드에 두 번 적힌 읽기 쪽 규칙이 어긋나지 않는가 ----
test('id의 앞 글자와 글자 수가 명세의 view와 같다', () => {
  const { db } = fresh(), spec = loadSpec();
  const rows = (sql: string) => new Map(ask(db, spec, sql, {}).map((r) => Object.values(r)).map(([k, v]) => [k, v]));
  const prefix = rows('SELECT type, prefix FROM id_prefix');
  for (const type of ['epic', 'task', 'proposal', 'dump'] as const) assert.equal(fmtId(type, 1), `${prefix.get(type)}1`);
  const limit = rows('SELECT field, max FROM limits'), long = '가'.repeat(300), cut = parseSummary(`다음: ${long}\n이유: ${long}`);
  assert.equal([...cut?.next_step ?? ''].length, limit.get('next_step'));
  assert.equal([...cut?.next_why ?? ''].length, limit.get('next_why'));
});

test('koguma --help는 칠 수 있는 op와 진입을 빠짐없이 내고, koguma spec은 명세와 scenario를 모두 가리킨다', () => {
  const spec = loadSpec(), text = help(spec);
  for (const [name, op] of Object.entries(spec.ops ?? {})) {
    const line = `koguma ${name.replace('.', ' ')}`;
    if (line.startsWith('koguma hook ')) continue;
    for (const f of op.forms) assert.ok(text.split('\n').includes(`${line} ${f}`.trimEnd()), line);
    assert.ok(text.includes(op.does), name);
  }
  for (const t of Object.values(spec.triggers ?? {})) if (t.does !== undefined) assert.ok(text.includes(t.does));
  assert.match(text, /koguma epic edit .*\n.*\n    부르는 쪽: 직접 입력뿐/);
  const top = intro();
  assert.ok(top.includes(SPEC_FILE));
  for (const f of readdirSync(join(dirname(SPEC_FILE), 'scenarios'))) assert.ok(top.includes(f), f);
});
