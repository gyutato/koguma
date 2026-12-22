// koguma spec run과 simulator의 World가 실제 koguma(CLI와 hook)와 같은가, 실제 저장소와 바깥 process를 건드리지 않는가.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { get, getOpt } from '../src/narrow.ts';
import { argvOf, quote } from '../src/spec/command.ts';
import { enums } from '../src/spec/check.ts';
import { loadSpec, parseScenario } from '../src/spec/load.ts';
import { planOf, World, type Tables } from '../src/spec/world.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..'), BIN = join(ROOT, 'bin', 'koguma.js');
const DIR = join(ROOT, 'spec', 'scenarios'), SOURCE = join(ROOT, '..');
const SCENARIOS = readdirSync(DIR).filter((f) => f.endsWith('.yaml')).sort();
const spec = loadSpec();

/** 가짜 claude와 ps만 있는 PATH. 불리면 called에 적고, claude는 answer를 낸다. */
function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'koguma-world-')), bin = join(root, 'bin'), called = join(root, 'called'), answer = join(root, 'answer');
  mkdirSync(bin);
  for (const name of ['claude', 'ps']) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho ${name} >> '${called}'\n${name === 'claude' ? `/bin/cat '${answer}'` : ''}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const env = { PATH: bin, HOME: join(root, 'home'), KOGUMA_HOME: join(root, 'home', 'koguma') };
  return { root, called, answer, env, home: join(root, 'home') };
}
const start = (env: NodeJS.ProcessEnv, argv: string[], input = '') => spawnSync(process.execPath, [BIN, ...argv], { env, input, encoding: 'utf8' });

function dump(home: string): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const f of ['board.db', 'local.db']) {
    if (!existsSync(join(home, f))) continue;
    const db = new DatabaseSync(join(home, f), { readOnly: true });
    for (const r of db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite%'").all()) {
      const t = String(r['name']);
      out[t] = db.prepare(`SELECT * FROM ${t}`).all().map((x) => JSON.stringify(x)).sort();
    }
    db.close();
  }
  return out;
}
const plain = (t: Tables): Record<string, unknown[]> => Object.fromEntries([...t].map(([name, { rows }]) => [name, rows.map((x) => JSON.stringify(x)).sort()]));

for (const file of SCENARIOS) {
  test(`${file}: 실제 CLI와 hook에 같은 걸음을 넣은 것과 테이블, hook의 글, 오류가 같다`, async () => {
    const box = sandbox(), world = new World(spec);
    for (const move of parseScenario(readFileSync(join(DIR, file), 'utf8')).steps) {
      const r = await world.step(move), plan = planOf(spec, move), told: string[] = [], errors: string[] = [];
      assert.deepEqual(r.notes, [], file);
      writeFileSync(box.answer, plan.next?.answer ?? '');
      for (const l of plan.launches) {
        const env = { ...box.env, KOGUMA_NOW: r.at, KOGUMA_HOST: 'mac', ...('hook' in l ? l.env : r.caller === null ? {} : { [spec.roles?.env ?? '']: r.caller }) };
        const p = 'hook' in l ? start(env, ['hook', l.hook], JSON.stringify(l.input)) : start(env, l.argv);
        if ('hook' in l) { if (p.stdout.trim()) told.push(String(getOpt(get(JSON.parse(p.stdout), 'hookSpecificOutput'), 'additionalContext'))); }
        else if (p.status !== 0) { const e = get(JSON.parse(p.stdout), 'error'); errors.push(`${String(get(e, 'code'))}: ${String(get(e, 'message'))}`); }
      }
      assert.deepEqual(r.told.map((t) => t.text), told, `${file} ${r.at} hook의 글`);
      assert.deepEqual(r.results.flatMap((x) => x.error ?? []), errors, `${file} ${r.at} 오류`);
      // 요약은 떼어 띄운 process가 한다. 같아질 때까지 기다린다
      const want = plain(world.tables());
      for (let i = 0; i < 100 && JSON.stringify(sorted(dump(box.env.KOGUMA_HOME))) !== JSON.stringify(sorted(want)); i++) await delay(50);
      const got = dump(box.env.KOGUMA_HOME);
      for (const [t, rows] of Object.entries(want)) assert.deepEqual(got[t] ?? [], rows, `${file} ${r.at} ${t}`);
    }
    world.close();
  });
}
/** 실제 쪽은 local.db를 처음 쓸 때 만든다. 빈 table은 없는 것과 같게 본다. */
function sorted(d: Record<string, unknown[]>) { return Object.entries(d).filter(([, r]) => r.length).sort(([a], [b]) => (a < b ? -1 : 1)); }

test('spec run과 spec sim은 KOGUMA_HOME과 HOME에 아무것도 만들지 않고, claude와 ps를 부르지 않는다', () => {
  for (const file of SCENARIOS) {
    const box = sandbox();
    const runs = [['spec', 'run', join(DIR, file)], ['spec', 'run', join(DIR, file), '--json'], ['spec', 'sim', join(DIR, file), '--once', '--cols', '80', '--rows', '24']];
    for (const argv of file === SCENARIOS[0] ? runs : runs.slice(0, 1)) {
      const p = start(box.env, argv);
      assert.equal(p.status, 0, p.stdout + p.stderr);
      assert.ok(p.stdout.length > 100);
    }
    assert.equal(existsSync(box.home), false, 'HOME 아래에 파일이 생겼다');
    assert.equal(existsSync(box.called), false, 'claude나 ps를 불렀다');
  }
});

test('저장한 scenario를 다시 돌리면 같은 상태가 된다. 되돌려도 같다', async () => {
  for (const file of SCENARIOS) {
    const world = new World(spec), again = new World(spec);
    await world.play(parseScenario(readFileSync(join(DIR, file), 'utf8')).steps);
    await again.play(parseScenario(world.save('다시')).steps);
    assert.deepEqual(plain(again.tables()), plain(world.tables()));
    const n = world.moves.length, end = plain(world.tables()), last = world.moves[n - 1];
    await world.rewind(n - 1);
    assert.equal(world.moves.length, n - 1);
    if (last) await world.step(last);
    assert.deepEqual(plain(world.tables()), end);
    world.close(); again.close();
  }
});

test('칸이 비었거나 없는 출발점이면 아무것도 바꾸지 않고 실패한다', async () => {
  const world = new World(spec), before = world.now;
  await assert.rejects(world.step({ after: 5, on: 'session_start' }), /<S>/);
  await assert.rejects(world.step({ after: 5, on: 'nope' }), /없는 trigger/);
  await assert.rejects(world.step({ after: 5, on: 'session_start', with: { S: 'A', 오타: 'x', '시작한 방식': 'startup' } }), /<오타>/);
  assert.equal(world.now, before);
  assert.deepEqual(world.moves, []);
  world.close();
});

test('시간의 조건은 시계를 밀면 참이 된다', async () => {
  const world = new World(spec), on = () => world.conditions().map((c) => c.items.length > 0);
  await world.play(parseScenario(readFileSync(join(DIR, 'park-return.yaml'), 'utf8')).steps.slice(0, 8));
  assert.deepEqual(on(), [false, false, false, false, false, false]);
  await world.step({ after: 7 * 60 });
  assert.deepEqual(on(), [true, false, true, false, false, false]);
  await world.step({ after: 8 * 1440 });
  assert.equal(on()[3], true);
  await world.step({ after: 30 * 1440 });
  assert.equal(on()[4], true);
  world.close();
});

test('오래 내려놓은 task의 조건(holds)은 정리 대화의 차례가 보는 것과 같은 순간에 참이 된다', async () => {
  const world = new World(spec), text = Object.values(spec.flows ?? {}).flat().find((f) => f.seen_by?.includes('sort.queue'))?.condition;
  await world.play(parseScenario(readFileSync(join(DIR, 'park-return.yaml'), 'utf8')).steps.slice(0, 8));
  for (const [after, want] of [[7 * 1440 - 1, false], [1, true]] as const) {
    const r = await world.step({ after, op: 'sort queue', by: 'sort_prompt' });
    assert.equal(JSON.stringify(r.results).includes('stale_park"') && JSON.stringify(r.results).includes('"kind":"stale_park"'), want);
    assert.equal((world.conditions().find((c) => c.text === text)?.items.length ?? 0) > 0, want);
  }
  world.close();
});

test('spec run은 누구의 선택인지, 판정, 지나간 값, 멈춘 곳을 보이고 긴 글은 접는다', () => {
  const box = sandbox(), text = (file: string, ...more: string[]) => start(box.env, ['spec', 'run', join(DIR, file), ...more]).stdout;
  const gap = text('long-gap.yaml'), said = text('epic-said-done.yaml');
  assert.match(gap, /agent의 선택 \(user_prompt\)\. 고를 수 있던 것 \d+개: session bind/);
  assert.match(gap, /이 scenario에서 그 선택이 열린 적은 없다/);
  assert.match(gap, /=> verdict=start/);
  assert.match(gap, /지나간 값: task 1 state: now -> open -> now/);
  assert.match(gap, /줄을 접었다/);
  assert.doesNotMatch(gap, /left_count/);
  assert.doesNotMatch(text('long-gap.yaml', '--full'), /줄을 접었다/);
  assert.match(said, /멈춘 곳: epic_done_session #\d+, 조건: .*epic_all_closed/);
});

test('명령 줄에 적은 값은 CLI의 인자로 그대로 돌아온다', () => {
  for (const v of ['한 줄', 't1', '-3', "it's", 'a "b" c', '<x>', '{y}', '[z]', '2026-01-01T00:00:00.000Z', '/a/b.yaml']) assert.deepEqual(argvOf(`op ${quote(v)}`), ['op', v]);
});

/** 주석을 뺀 simulator와 spec run의 코드 */
function code(): [string, string][] {
  const files = ['src/spec/world.ts', 'src/spec/gaps.ts', ...readdirSync(join(SOURCE, 'src/tui/sim')).map((f) => `src/tui/sim/${f}`)];
  return files.map((f) => [f, readFileSync(join(SOURCE, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, '')]);
}

test('simulator의 코드에는 쓰는 SQL이 없고, 테이블, 상태, op, trigger의 이름이 없다', () => {
  const world = new World(spec), names = new Set([...world.tables().keys(), ...Object.keys(spec.ops ?? {}), ...Object.keys(spec.triggers ?? {}), ...Object.keys(spec.procedures ?? {}).filter((p) => p.includes('_')), ...Object.values(enums()).flat()]);
  world.close();
  for (const [file, text] of code()) {
    assert.doesNotMatch(text, /\b(INSERT|UPDATE|DELETE|REPLACE)\b/, file);
    for (const [, , body = ''] of text.matchAll(/(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g)) assert.ok(!names.has(body), `${file}: '${body}'`);
    for (const n of names) if (/[._]/.test(n)) assert.ok(!new RegExp(`\\b${n.replace('.', '\\.')}\\b`).test(text), `${file}: ${n}`);
  }
});
