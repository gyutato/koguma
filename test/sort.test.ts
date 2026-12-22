import test from 'node:test';
import assert from 'node:assert/strict';
import { call, fresh, at } from './helper.ts';
import { host, now } from '../src/db.ts';
import { parse } from '../src/cli.ts';
import * as B from '../src/board.ts';
import { get } from '../src/narrow.ts';
import type { Choice } from '../src/ops/sort.ts';
import type { SQLInputValue } from 'node:sqlite';

/** 선택지의 do를 실제로 돌린다. 자리표시(<...>)는 띄어쓰기 없는 값으로 채운다. */
async function run(doText: string | null | undefined, fill: Record<string, string | null>) {
  assert.ok(doText);
  const text = doText.replace(/<[^>]+>/g, (m) => fill[m] ?? assert.fail(`채우지 않은 자리: ${m}`));
  const [a, b, ...rest] = text.split(' ');
  return call(`${a}.${b}`, parse(rest));
}
const labels = (item: { choices: Choice[] } | undefined) => item?.choices.map((c) => c.label);

test('sort queue: 하다 만 task(오래 떠난 순), 제안(오래된 순), 오래 내려놓은 task 순과 선택지', async () => {
  const { db, local } = fresh('2026-12-01T00:00:00Z');
  const e = (await call('epic.add', { _: [], project: 'rest-api', title: '코드베이스 개선', done_when: '구조 문서가 있다' })).epic;
  const closed = (await call('epic.add', { _: [], project: 'rest-api', title: '닫힌 것', done_when: 'x' })).epic;
  const eid = B.parseId('epic', e.epic_id);
  const mk = async (title: string) => (await call('task.add', { _: [], epic: e.epic_id, title })).task.task_id;
  const set = (tid: unknown, sql: string, ...p: SQLInputValue[]) => db.prepare(`UPDATE task SET ${sql} WHERE id = ?`).run(...p, B.parseId('task', tid));
  const propose = (text: string, kind: string, epicId: number | null, source: string, iso: string) => db.prepare(
    'INSERT INTO proposal (text, kind, epic_id, source, created_at) VALUES (?, ?, ?, ?, ?)').run(text, kind, epicId, source, iso);

  const parkStale = await mk('문서화');
  set(parkStale, "state = 'park', parked_at = ?, resume_when = '구조 파악이 끝나면', next_step = '목차부터 적기'", '2026-12-02T00:00:00Z');
  const parkFresh = await mk('최근에 내려놓음');
  set(parkFresh, "state = 'park', parked_at = ?, resume_when = '내일'", '2026-12-15T00:00:00Z');
  const openNew = await mk('정의 정리');
  set(openNew, "state = 'open', left_at = ?", '2026-12-15T23:00:00Z');
  const openOld = await mk('trace 추적');
  set(openOld, "state = 'open', left_at = ?, next_step = '요청 한 건의 경로를 끝까지 따라가기', next_why = '어디서 끊기는지 알아야 함'", '2026-12-15T10:00:00Z');
  await mk('시작 전');
  // 하다 만 task로 돌아가는 방법: 이 머신의 세션이면 다시 여는 명령까지
  db.prepare("INSERT INTO session (id, host, place, epic_id, task_id, created_at) VALUES ('S1', 'mac', 'task', ?, ?, ?)").run(eid, B.parseId('task', openOld), now());
  db.prepare('INSERT INTO task_session (task_id, session_id, first_at, last_at) VALUES (?, ?, ?, ?)').run(B.parseId('task', openOld), 'S1', now(), now());
  local.prepare("INSERT INTO session_local (session_id, cwd) VALUES ('S1', '/Users/me/rest-api')").run();

  propose('에러 응답 형식 통일', 'task', eid, 'unassigned', '2026-12-14T00:00:00Z');
  propose('북마크 요약 알림 봇', 'epic', null, 'off_board', '2026-12-13T00:00:00Z');
  propose('알고리즘 문제집 하나 끝내기', 'epic', null, 'dump', '2026-12-15T00:00:00Z');
  propose('닫힌 에픽의 후보', 'task', B.parseId('epic', closed.epic_id), 'found', '2026-12-15T01:00:00Z');
  db.prepare("INSERT INTO proposal (text, kind, source, state, created_at) VALUES ('이미 버림', 'epic', 'user', 'dropped', ?)").run('2026-12-01T00:00:00Z');
  await call('epic.drop', { _: [closed.epic_id] });

  at('2026-12-16T00:00:00Z');
  const q = await call('sort.queue');
  assert.deepEqual(q.n, B.countN({ db, now: now(), host: host() }));
  assert.equal(q.items.length, q.n.total);
  assert.deepEqual(q.tail, []);
  assert.deepEqual(q.items.map((i) => i.kind + ':' + (i.kind === 'proposal' ? i.text : i.task_id)), [
    `open_task:${openOld}`, `open_task:${openNew}`,
    'proposal:북마크 요약 알림 봇', 'proposal:에러 응답 형식 통일', 'proposal:알고리즘 문제집 하나 끝내기', 'proposal:닫힌 에픽의 후보',
    `stale_park:${parkStale}`,
  ]);

  const [first] = q.items;
  assert.ok(first?.kind === 'open_task');
  assert.equal(first.project, 'rest-api');
  assert.equal(first.epic, '코드베이스 개선');
  assert.equal(first.next_step, '요청 한 건의 경로를 끝까지 따라가기');
  assert.equal(first.left_at, '2026-12-15T10:00:00Z');
  assert.equal(first.return?.command, "cd '/Users/me/rest-api' && claude --resume S1");
  assert.deepEqual(labels(first), ['이어서 한다', '내려놓는다', '완료', '버린다']);
  assert.equal(first.choices[0]?.do, null);                                         // 상태를 바꾸지 않는다
  assert.equal(get(q.items[1], 'return'), null);                                           // 작업한 세션이 없음

  // 선택지: task에는 항상 완료와 버림, 제안에는 항상 버림이 있다(FR-42). 제안의 종류에 맞는 채택만 준다
  for (const item of q.items) {
    assert.equal(item.choices.at(-1)?.label, '버린다');
    assert.deepEqual(item.choices.map((c) => c.key), item.choices.map((_, i) => i + 1));
    if (item.kind !== 'proposal') assert.ok(labels(item)?.includes('완료'));
  }
  const byText = Object.fromEntries(q.items.filter((i) => i.kind === 'proposal').map((i) => [i.text, i]));
  assert.deepEqual(labels(byText['북마크 요약 알림 봇']), ['채택한다(새 에픽)', '덤프 칸으로 보낸다', '버린다']);
  assert.deepEqual(labels(byText['에러 응답 형식 통일']), ['채택한다(새 task)', '기존 task에 넣는다', '덤프 칸으로 보낸다', '버린다']);
  assert.equal(byText['에러 응답 형식 통일']?.epic, '코드베이스 개선');
  assert.match(byText['에러 응답 형식 통일']?.choices[0]?.do ?? '', new RegExp(`--epic ${e.epic_id}$`));
  assert.deepEqual(labels(byText['알고리즘 문제집 하나 끝내기']), ['채택한다(새 에픽)', '버린다']);   // 덤프에서 온 것은 다시 덤프로 보내지 않는다
  assert.match(byText['닫힌 에픽의 후보']?.choices[0]?.do ?? '', /--epic <에픽>$/);
  const stale = q.items.at(-1);
  assert.ok(stale?.kind === 'stale_park');
  assert.deepEqual(labels(stale), ['이어서 한다', '계속 내려놓는다', '완료', '버린다']);
  assert.equal(stale.resume_when, '구조 파악이 끝나면');
  assert.equal(stale.parked_at, '2026-12-02T00:00:00Z');

  // 선택지의 do는 그대로 돌아가는 명령이다
  await run(first.choices[1]?.do, { '<다시 올 계기>': '구조 파악 뒤' });
  assert.equal(B.getTask(db, B.parseId('task', openOld)).state, 'park');
  await run(q.items[1]?.choices[3]?.do, {});
  assert.equal(B.getTask(db, B.parseId('task', openNew)).state, 'drop');
  const adopted = await run(byText['북마크 요약 알림 봇']?.choices[0]?.do, { '<프로젝트>': 'bots', '<끝의 조건>': '아침마다 요약이 온다' });
  assert.equal(get(get(adopted, 'proposal'), 'state'), 'adopted');
  await run(byText['에러 응답 형식 통일']?.choices[1]?.do, { '<task>': openOld });
  await run(byText['알고리즘 문제집 하나 끝내기']?.choices[1]?.do, {});
  await run(byText['닫힌 에픽의 후보']?.choices[2]?.do, {});
  assert.equal(db.prepare('SELECT COUNT(*) c FROM dump_item').get()?.c, 1);
  await run(stale.choices[1]?.do, { '<다시 올 계기>': '다음 주' });                  // 계속 내려놓으면 오래 내려놓음에서 빠진다

  const after = await call('sort.queue');
  assert.deepEqual(after.items, []);
  assert.equal(after.n.total, 0);
});

test('에픽의 끝: 정리 대화에서 고른 결과로 열린 것이 없어지면 epic_last와 끝의 조건을 준다', async () => {
  const { db } = fresh();
  /** 끝낸 task 하나와 기다리는 후보 하나가 있는 에픽 */
  const mk = async (title: string) => {
    const { epic_id } = (await call('epic.add', { _: [], project: 'p', title, done_when: `${title}의 끝` })).epic;
    const { task_id } = (await call('task.add', { _: [], epic: epic_id, title: '한 일' })).task;
    await call('task.set', { _: [task_id], state: 'done' });
    const id = db.prepare("INSERT INTO proposal (text, kind, epic_id, source, created_at) VALUES ('후보', 'task', ?, 'user', ?)")
      .run(B.parseId('epic', epic_id), now()).lastInsertRowid;
    return { epic_id, task_id, cand: `r${id}`, done_when: `${title}의 끝` };
  };
  const asks = (r: unknown, e: { epic_id: string; done_when: string }) => {
    assert.equal(get(r, 'epic_last'), true);
    assert.deepEqual([get(get(r, 'epic'), 'epic_id'), get(get(r, 'epic'), 'done_when')], [e.epic_id, e.done_when]);
  };

  const a = await mk('버림');
  asks(await call('proposal.drop', { _: [a.cand] }), a);
  const b = await mk('덤프');
  asks(await call('proposal.dump', { _: [b.cand] }), b);
  const c = await mk('끝난 task에 넣음');
  asks(await call('proposal.adopt', { _: [c.cand], into: c.task_id }), c);
  // 다른 에픽의 task로 채택하면 후보가 있던 에픽을 묻는다
  const d = await mk('옮김');
  asks(await call('proposal.adopt', { _: [d.cand], as: 'task', epic: a.epic_id }), d);

  // 열린 task가 남은 에픽은 묻지 않는다. 그 마지막 task를 완료로 고르면 묻는다
  const e = await mk('남음');
  const left = (await call('task.add', { _: [], epic: e.epic_id, title: '남은 일' })).task.task_id;
  assert.equal((await call('proposal.drop', { _: [e.cand] })).epic_last, false);
  asks(await call('task.set', { _: [left], state: 'done' }), e);

  // 새 task로 채택하면 열린 것이 생긴다. 새 에픽으로 채택한 결과의 epic은 만든 에픽이라 묻지 않는다
  const f = await mk('새 task');
  assert.equal(get(await call('proposal.adopt', { _: [f.cand], as: 'task' }), 'epic_last'), false);
  const g = await mk('새 에픽');
  assert.equal(get(await call('proposal.adopt', { _: [g.cand], as: 'epic', project: 'p', done_when: 'x' }), 'epic_last'), undefined);

  // 이미 닫은 에픽의 후보를 버릴 때는 묻지 않는다
  const h = await mk('닫음');
  db.prepare("UPDATE epic SET status = 'done', closed_at = ? WHERE id = ?").run(now(), B.parseId('epic', h.epic_id));
  assert.equal((await call('proposal.drop', { _: [h.cand] })).epic_last, false);
});
