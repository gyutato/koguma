// 세션의 성격마다 스스로 부를 수 있는 명령(명세의 roles). 표와 실제의 거절이 같은가, 표를 고치면 거절과 검사가 따라오는가.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { callFrom, ops } from '../src/client.ts';
import { get, isArray } from '../src/narrow.ts';
import { cli, inspect } from '../src/spec/check.ts';
import { argsOf, parseForm, parseLine } from '../src/spec/command.ts';
import type { Spec } from '../src/spec/engine.ts';
import { loadSpec, SPEC_FILE, validate } from '../src/spec/load.ts';
import { refusal } from '../src/spec/role.ts';
import { World } from '../src/spec/world.ts';
import type { Args } from '../src/types.ts';
import { call, fresh } from './helper.ts';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'koguma.js');
const spec = loadSpec(), KINDS = ['spawned', 'unrelated', 'user', 'tidy'], ME = 'A';
const REFUSED = /스스로 부를 수 있는 명령이 아닙니다|보드를 읽기만 하므로|부른 세션\(.*\)이 아닌/;

/** 승인된 표(plan의 R3과 그 뒤에 정리 대화에 더한 연결)를 명세와 따로 적은 것 */
const READ = ['view', 'show', 'trail', 'count', 'where', 'sort.queue', 'settings.get', 'seed.candidates', 'init'];
function expected(kind: string, op: string, a: Args): boolean {
  const has = (...keys: string[]) => keys.every((k) => a[k] !== undefined), only = (...keys: string[]) => Object.keys(a).every((k) => k === '_' || keys.includes(k));
  const mine = a['session'] === ME, bare = (a._ ?? []).length;
  if (READ.includes(op)) return true;
  if (kind === 'spawned') return false;
  if (op === 'session.bind') return mine;
  if (kind !== 'tidy' && op === 'propose') return only('epic');
  if (kind === 'unrelated') return false;
  if (op === 'epic.done') return mine && bare === 1;
  if (op === 'task.add') return only('epic', 'title');
  if (op === 'proposal.drop') return true;
  if (op === 'task.set' && (a['state'] === 'done' || a['state'] === 'drop')) return only('state');
  if (kind === 'user') {
    if (['switch.reason', 'task.done', 'task.park'].includes(op)) return mine;
    return op === 'proposal.adopt' && (has('session') ? mine && only('session', 'done_when', 'project', 'title') : a['as'] === 'task' && only('as', 'title'));
  }
  if (op === 'task.set') return a['state'] === 'park' && has('resume_when');
  if (op === 'proposal.adopt') return has('into') || (a['as'] === 'epic' && only('as', 'project', 'done_when', 'title')) || (a['as'] === 'task' && has('epic') && only('as', 'epic', 'title'));
  if (op === 'epic.add') return only('project', 'title', 'done_when');
  return op === 'proposal.dump' || op === 'dump.add';
}

/** 모든 op의 꼴을 표본의 값으로 채운 것. 세션은 자기와 남을 다 넣는다 */
const calls = Object.entries(spec.ops ?? {}).flatMap(([op, d]) => d.forms.flatMap((f) => argsOf(parseForm(op, f), { ...spec.sample?.bindings, S: [ME, 'B'] }, true)).map((args): [string, Args] => [op, args]));

async function board() {
  const { db } = fresh();
  await call('epic.add', { project: 'p', title: '에픽', done_when: '끝' });
  await call('task.add', { epic: 'e1', title: '하나' });
  for (const id of [ME, 'B']) await call('hook.prompt', { session_id: id });
  await call('propose', { _: ['후보'], epic: 'e1' });
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite%'").all().map((r) => String(r['name']));
  return { db, dump: () => JSON.stringify(tables.map((t) => db.prepare(`SELECT * FROM ${t}`).all())) };
}
const failure = async (p: Promise<unknown>): Promise<string> => { try { await p; return ''; } catch (e) { return e instanceof Error ? e.message : String(e); } };

for (const kind of KINDS) {
  test(`${kind}: 모든 op의 꼴 가운데 표에 있는 것만 되고, 거절은 보드를 바꾸지 않는다`, async () => {
    const { db, dump } = await board();
    let yes = 0, no = 0;
    for (const [op, args] of calls) {
      const at = `${kind} ${op} ${JSON.stringify(args)}`;
      db.prepare('UPDATE session SET kind = ? WHERE id = ?').run(kind, ME);
      const before = dump(), message = await failure(callFrom(ME, false, op, args));
      if (expected(kind, op, args)) { yes++; assert.doesNotMatch(message, REFUSED, at); continue; }
      no++;
      assert.match(message, REFUSED, at);
      assert.equal(dump(), before, at);
      // 사용자가 시킨 것이면 띄운 세션만 빼고 된다
      assert.equal(refusal(spec, { kind, id: ME }, op, args, true) === null, kind !== 'spawned', at);
    }
    assert.ok(yes > 5 && no > 5, `${yes}, ${no}`);
  });
}

test('부른 세션을 모르거나 보드에 없는 세션이면 막지 않는다', async () => {
  await board();
  for (const caller of [undefined, '', '없는세션']) await callFrom(caller, false, 'epic.edit', { _: ['e1'], title: `제목 ${caller}` });
});

/** 명세 파일의 묶음은 *이름으로 함께 쓰므로, 한 곳에서 지우면 그것을 가리키는 곳이 모두 바뀐다 */
function without(line: string): Spec {
  const raw: unknown = parse(readFileSync(SPEC_FILE, 'utf8'));
  const cut = (v: unknown): void => { if (!isArray(v)) return; for (let i = v.length - 1; i >= 0; i--) { if (v[i] === line) v.splice(i, 1); else cut(v[i]); } };
  for (const kind of KINDS) cut(get(get(get(get(raw, 'roles'), 'kinds'), kind), 'may'));
  return validate(raw);
}

test('표에서 한 줄을 지우면 그 명령이 거절되고, 글이 알려 주는 명령이면 위반이 된다', async () => {
  const reg = await ops(), names = Object.keys(spec.ops ?? {}), silent: string[] = [];
  for (const line of new Set(Object.values(spec.roles?.kinds ?? {}).flatMap((r) => r.may))) {
    const less = without(line), c = parseLine(line, names);
    assert.ok(c);
    const [args = {}] = argsOf(c, { ...spec.sample?.bindings, S: [ME] }, false);
    for (const [kind, r] of Object.entries(spec.roles?.kinds ?? {})) if (r.may.includes(line)) {
      assert.equal(refusal(spec, { kind, id: ME }, c.op, args, false), null, `${kind} ${line}`);
      assert.match(refusal(less, { kind, id: ME }, c.op, args, false) ?? '', REFUSED, `${kind} ${line}`);
    }
    if (!(await inspect(less, reg)).violations.length) silent.push(line);
  }
  // 어느 글도 알려 주지 않는 읽기만 조용하다
  assert.deepEqual(silent, ['trail [--limit <수>]', 'settings get', 'init']);
});

test('표가 op의 꼴, 성격의 값, 선택지와 어긋나면 위반이다', async () => {
  const broken = async (change: (s: Spec) => void) => { const s = structuredClone(spec); change(s); return (await inspect(s, await ops())).violations.join('\n'); };
  const may = (s: Spec, k: string) => { const r = s.roles?.kinds[k]; assert.ok(r); return r.may; };
  assert.match(await broken((s) => { may(s, 'user').push('task set <task> --oops <글>'); }), /roles의 user: op task\.set의 어느 꼴/);
  assert.match(await broken((s) => { may(s, 'user').push('task fly'); }), /roles의 user: op가 아닌 명령 줄/);
  assert.match(await broken((s) => { may(s, 'user').push('epic drop <epic>'); }), /roles의 user: 이 성격의 어느 선택에도 없는 명령이다: epic drop/);
  assert.match(await broken((s) => { may(s, 'tidy').push('proposal drop <proposal>'); }), /다른 줄에 이미 들어 있다/);
  assert.match(await broken((s) => { delete s.roles?.kinds['tidy']; }), /session\.kind = tidy의 표가 없다/);
  assert.match(await broken((s) => { s.flows?.['user_prompt']?.find((x) => x.choice)?.options?.push('epic drop <epic>'); }), /선택지가 user, unrelated의 표\(roles\)에 없다: epic drop/);
});

// ---- 실제 CLI ----
test('CLI: 작업 세션은 --asked로, terminal은 그냥 된다. 띄운 세션은 --asked도 안 된다. op는 --asked를 받지 않는다', async () => {
  const { db } = await board(), home = process.env.KOGUMA_HOME, title = () => db.prepare('SELECT title FROM epic WHERE id = 1').get()?.['title'];
  const run = (id: string | null, ...argv: string[]) => {
    const { CLAUDE_CODE_SESSION_ID: _, ...env } = process.env;
    const p = spawnSync(process.execPath, [BIN, ...argv], { env: { ...env, KOGUMA_HOME: home, ...(id === null ? {} : { CLAUDE_CODE_SESSION_ID: id }) }, encoding: 'utf8' });
    return { ok: p.status === 0, out: p.stdout };
  };
  let r = run(ME, 'epic', 'edit', 'e1', '--title', '하나');
  assert.ok(!r.ok);
  assert.match(r.out, /"code": "not_allowed"[\s\S]*작업 세션이 스스로 부를 수 있는 명령이 아닙니다: epic edit\. 사용자가 이 대화에서 직접 시킨 것이면 --asked를 붙여/);
  assert.equal(title(), '에픽');
  assert.ok(run(ME, 'epic', 'edit', '--asked', 'e1', '--title', '둘').ok);   // 자리가 어디든 뒤의 값을 먹지 않는다
  assert.equal(title(), '둘');
  assert.ok(run(null, 'epic', 'edit', 'e1', '--title', '셋').ok);
  assert.equal(title(), '셋');
  assert.ok(run(ME, 'show', '--json').ok);
  assert.ok(run(ME, 'export', '--asked').ok);
  assert.ok(!run(ME, 'export').ok);
  // --session 없는 epic done은 열린 task를 버리는 편집용이다. 세션용 꼴을 알려 준다
  r = run(ME, 'epic', 'done', 'e1');
  assert.match(r.out, /이 명령은 이 꼴로 부릅니다\(<S>는 이 세션의 id\): epic done <epic> --session <S>\./);
  assert.match(run(ME, 'session', 'bind', '--session', 'B', '--task', 't1').out, /부른 세션\(A\)이 아닌 세션의 id로/);
  db.exec("UPDATE session SET kind = 'spawned' WHERE id = 'B'");
  for (const more of [[], ['--asked']]) {
    r = run('B', 'epic', 'edit', 'e1', '--title', '넷', ...more);
    assert.ok(!r.ok);
    assert.match(r.out, /띄운 세션은 보드를 읽기만 하므로 .*띄운 쪽/);
  }
  assert.equal(title(), '셋');
  assert.ok(run('B', 'count').ok);
  assert.ok(run(ME, 'epic', 'done', 'e1', '--asked').ok);
  // hook은 부른 세션의 환경 변수가 있어도 판정하지 않는다
  const p = spawnSync(process.execPath, [BIN, 'hook', 'stop'], { env: { ...process.env, KOGUMA_HOME: home, CLAUDE_CODE_SESSION_ID: 'B' }, input: JSON.stringify({ session_id: 'B' }), encoding: 'utf8' });
  assert.equal(p.status, 0);
  assert.ok(db.prepare("SELECT last_response_at AS at FROM session WHERE id = 'B'").get()?.['at']);
});

test('spec run과 simulator의 World도 같은 판정을 거친다', async () => {
  const world = new World(spec), error = async (op: string, by: string, as?: string) => (await world.step({ after: 0, op, by, ...(as === undefined ? {} : { as }) })).results[0]?.error;
  await world.step({ after: 0, op: 'epic add --project p --title 에픽 --done-when 끝', by: 'sort_prompt' });   // 미리 있던 일
  await world.step({ after: 0, op: 'task add --epic e1 --title 하나', by: 'sort_prompt' });
  await world.step({ after: 0, on: 'user_prompt', with: { S: 'A', 입력: '하자' } });
  assert.equal(await error('session bind --session A --unrelated', 'user_prompt'), undefined);
  assert.match(await error('task set t1 --state done', 'user_prompt') ?? '', /^not_allowed: 무관 세션이/);
  assert.equal(world.tables().get('task')?.rows[0]?.['state'], 'todo');
  assert.equal(await error('epic edit e1 --title 새제목 --asked', 'user_prompt'), undefined);
  assert.equal(world.tables().get('epic')?.rows[0]?.['title'], '새제목');
  assert.equal(await error('task set t1 --state done', 'manual'), undefined);
  await world.step({ after: 0, on: 'user_prompt', with: { S: 'B', 입력: '하자' } });
  assert.match(await error('task add --epic e1 --title 둘', 'user_prompt', 'A') ?? '', /무관 세션이/);
  assert.equal(await error('task add --epic e1 --title 둘', 'user_prompt'), undefined);
  world.close();
});

test('정리 대화를 마친 세션은 스스로 연결해 작업 세션이 되고 task를 끝낼 수 있다. /clear를 거쳐도 같다', async () => {
  for (const clear of [false, true]) {
    const world = new World(spec), error = async (op: string, by: string) => (await world.step({ after: 1, op, by })).results[0]?.error, S = clear ? 'B' : 'A';
    const kind = () => world.tables().get('session')?.rows.find((r) => r['id'] === S)?.['kind'];
    await world.step({ after: 0, op: 'epic add --project p --title 에픽 --done-when 끝', by: 'sort_prompt' });
    await world.step({ after: 0, op: 'task add --epic e1 --title 하나', by: 'sort_prompt' });
    await world.step({ after: 0, on: 'session_start', with: { S: 'A', '시작한 방식': 'startup' } });
    await world.step({ after: 0, on: 'sort_prompt', with: { S: 'A' } });
    if (clear) await world.step({ after: 1, on: 'session_clear', with: { S: 'A', '새 S': 'B' } });
    await world.step({ after: 1, on: 'user_prompt', with: { S, 입력: '하나를 하자' } });
    assert.equal(kind(), 'tidy');
    assert.match(await error(`task done --session ${S}`, 'user_prompt') ?? '', /^not_allowed: 정리 대화가 스스로/);
    assert.equal(await error(`session bind --session ${S} --task t1`, 'user_prompt'), undefined);
    assert.equal(kind(), 'user');
    assert.equal(await error(`task done --session ${S}`, 'user_prompt'), undefined);
    assert.equal(world.tables().get('task')?.rows[0]?.['state'], 'done');
    world.close();
  }
});

test('koguma spec roles는 표의 모든 줄과 성격을 낸다', async () => {
  const { text, ok } = await cli(spec, await ops(), ['roles']);
  assert.ok(ok);
  for (const [kind, r] of Object.entries(spec.roles?.kinds ?? {})) {
    assert.ok(text.includes(`${kind}: ${r.name}`));
    for (const line of r.may) assert.ok(text.split('\n').some((l) => l.endsWith(` ${line}`)), line);
  }
});
