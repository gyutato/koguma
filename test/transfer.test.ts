import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { call, fresh, later } from './helper.ts';
import { host, now, tx } from '../src/db.ts';
import { ops } from '../src/client.ts';
import * as B from '../src/board.ts';
import { get, obj } from '../src/narrow.ts';
import type { View } from '../src/types.ts';

const TABLES = ['project', 'epic', 'task', 'session', 'task_session', 'switch', 'focus', 'proposal', 'dump_item', 'settings'];
// node:sqlite의 행은 null prototype이라 JSON으로 한 번 옮겨 비교한다
// JSON.parse의 결과(any)를 표 이름마다 행의 배열인 모양으로 받는다. 바로 앞의 JSON.stringify가 그 모양을 만든다
const dumpTables = (db: DatabaseSync): Record<string, Record<string, unknown>[]> => JSON.parse(JSON.stringify(Object.fromEntries(TABLES.map((t) => [t, db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]))));

/** 여러 상태가 섞인 보드. 전환 기록과 FOCUS는 board.js의 도착 처리로 만든다. */
async function build(db: DatabaseSync) {
  const e = (await call('epic.add', { _: [], project: 'rest-api', title: '코드베이스 개선', done_when: '구조 문서가 있다', purpose: '새로 온 사람이 읽게' })).epic;
  await call('epic.edit', { _: [e.epic_id], split_done: 'yes' });
  const t1 = (await call('task.add', { _: [], epic: e.epic_id, title: 'trace 추적', next: '요청 한 건 따라가기', why: '끊기는 곳' })).task;
  const t2 = (await call('task.add', { _: [], epic: e.epic_id, title: '정의 정리' })).task;
  const t3 = (await call('task.add', { _: [], epic: e.epic_id, title: '문서화' })).task;
  await call('epic.add', { _: [], project: 'olivvy', title: '새 글', done_when: '올라감', status: 'backlog' });
  const ses = (id: string, tid: unknown) => {
    db.prepare("INSERT INTO session (id, host, place, epic_id, task_id, bound_by, last_input_at, created_at) VALUES (?, 'mac', 'task', ?, ?, 'inferred', ?, ?)")
      .run(id, B.parseId('epic', e.epic_id), B.parseId('task', tid), now(), now());
    return tx(db, true, () => B.arrive({ db, now: now(), host: host() }, B.getSession(db, id)));
  };
  ses('A', t1.task_id);
  later(30);
  ses('B', t2.task_id);                                                            // t1은 하다 맒, 전환 기록
  later(5);
  await call('task.set', { _: [t3.task_id], state: 'drop' });
  await call('dump.add', { _: ['북마크읽기, 알고리즘풀기'] });
  await call('dump.propose', { _: ['d1', '북마크 요약 알림 봇'] });
  db.prepare("INSERT INTO proposal (text, kind, epic_id, source, session_id, created_at) VALUES ('에러 응답 형식 통일', 'task', ?, 'unassigned', 'B', ?)").run(B.parseId('epic', e.epic_id), now());
  await call('settings.set', { _: ['park_stale_days', '5'] });
}

test('export와 import의 왕복: 표의 내용과 view가 같다', async () => {
  let { db, local, home } = fresh();
  await build(db);
  const hasView = !!(await ops()).view;
  // 돌아가는 명령의 cwd는 local.db에서 오고 원본을 옮겨도 따라가지 않는다(NFR-20). 그래서 view는 local.db를 채우기 전에 잡는다
  const view = hasView ? await call('view') : null;
  local.prepare("INSERT INTO session_local (session_id, cwd, transcript_path) VALUES ('A', '/Users/me/secret-dir', '/Users/me/.claude/x.jsonl')").run();
  const file = join(home, 'board.json');

  const r = await call('export', { _: [file] });
  assert.ok('file' in r);
  assert.equal(r.file, file);
  assert.equal(r.counts.task, 3);
  const text = readFileSync(file, 'utf8');
  assert.ok(!text.includes('secret-dir'), 'local.db의 cwd는 넣지 않는다');
  assert.ok(!text.includes('transcript'), 'transcript 경로도 넣지 않는다');
  const whole = await call('export', { _: [] });                                   // 파일 인자가 없으면 결과 자체(CLI는 stdout)
  assert.ok('tables' in whole);
  assert.deepEqual(JSON.parse(JSON.stringify(whole.tables)), get(JSON.parse(text), 'tables'));
  const tables = dumpTables(db);

  ({ db } = fresh());
  db.prepare("INSERT INTO session (id, host, kind, place, created_at) VALUES ('T', 'mac', 'tidy', 'unbound', ?)").run(now());   // 가져오는 정리 대화 자신
  const before = B.countN({ db, now: now(), host: host() });
  assert.equal(before.total, 0);
  const i = await call('import', { _: [file] });
  assert.equal(i.counts.switch, 1);
  const got = dumpTables(db);
  got.session = (got.session ?? []).filter((s) => s.id !== 'T');
  assert.deepEqual(got, tables);
  assert.equal(B.getSession(db, 'T').kind, 'tidy');                                // 원래 있던 세션은 남는다
  if (hasView && view) {
    const strip = ({ rev, generated_at, ...rest }: View) => rest;
    assert.deepEqual(strip(await call('view')), strip(view));
  }

  // 비어 있지 않은 원본에는 가져오지 않는다
  await assert.rejects(call('import', { _: [file] }), { code: 'conflict' });
});

test('export와 import: 지운 id는 옮긴 뒤에도 다시 쓰지 않는다', async () => {
  const { home } = fresh();
  const e = (await call('epic.add', { _: [], project: 'p', title: 'e', done_when: 'd' })).epic;
  await call('task.add', { _: [], epic: e.epic_id, title: 'a' });
  const last = (await call('task.add', { _: [], epic: e.epic_id, title: 'b' })).task;
  await call('task.delete', { _: [last.task_id] });
  const file = join(home, 'seq.json');
  await call('export', { _: [file] });
  fresh();
  await call('import', { _: [file] });
  const next = (await call('task.add', { _: [], epic: e.epic_id, title: 'c' })).task;
  assert.ok(B.parseId('task', next.task_id) > B.parseId('task', last.task_id));
});

test('import: 비어 있는 원본에만, 형식과 schema 판을 확인한다', async () => {
  const { home } = fresh();
  await call('dump.add', { _: ['하나'] });
  const file = join(home, 'one.json');
  await call('export', { _: [file] });
  await assert.rejects(call('import', { _: [file] }), { code: 'conflict' });       // 덤프 하나만 있어도 비어 있지 않다

  fresh();
  const bad = join(home, 'bad.json');
  writeFileSync(bad, '{"hello":1}');
  await assert.rejects(call('import', { _: [bad] }), { code: 'invalid' });
  writeFileSync(bad, 'not json');
  await assert.rejects(call('import', { _: [bad] }), { code: 'invalid' });
  await assert.rejects(call('import', { _: [join(home, 'none.json')] }), { code: 'invalid' });
  await assert.rejects(call('import', { _: [] }), { code: 'invalid' });
  const data: unknown = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(bad, JSON.stringify({ ...obj(data), schema_version: '99' }));
  await assert.rejects(call('import', { _: [bad] }), { code: 'invalid' });
  assert.equal((await call('import', { _: [file] })).counts.dump_item, 1);
});
