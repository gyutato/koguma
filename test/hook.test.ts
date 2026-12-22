// src/hook: Claude Code hook 진입(계약 10.2), 세션의 kind(10.3), agent에게 넘기는 문맥(10.5).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { call, fresh, later } from './helper.ts';
import { detectSpawn, runHook, typedByUser } from '../src/hook/main.ts';
import type { HookOptions } from '../src/hook/main.ts';
import { parseSummary } from '../src/hook/summarize.ts';
import { get, taskRow, text } from '../src/narrow.ts';

// CLAUDE_PID가 없으면 조상 process를 보지 않는다. 테스트가 Claude Code 안에서 돌아도 진짜 process 표를 읽지 않게 한다
const ENV = { KOGUMA_CMD: 'koguma' };

function hook(name: string, input: unknown, opts: HookOptions = {}) {
  return runHook(name, typeof input === 'string' ? input : JSON.stringify(input), { env: ENV, spawnSummary: () => {}, ...opts });
}
async function ctx(name: string, input: unknown, opts?: HookOptions): Promise<string> {
  const out = await hook(name, input, opts);
  if (!out) return '';
  const context = get(get(JSON.parse(out), 'hookSpecificOutput'), 'additionalContext');
  assert.ok(typeof context === 'string');
  return context;
}
const prompt = (sid: string, text = '일하자', opts?: HookOptions) => ctx('prompt', { session_id: sid, prompt: text, cwd: '/w', transcript_path: `/w/${sid}.jsonl` }, opts);
const sess = (db: DatabaseSync, id: string) => db.prepare('SELECT * FROM session WHERE id = ?').get(id);

async function board() {
  await call('epic.add', { project: 'rest-api', title: '코드베이스 개선', done_when: '구조 문서가 있다' });
  await call('task.add', { epic: 'e1', title: 'trace 추적', next: '요청 한 건의 경로를 끝까지 따라가기', why: '어디서 끊기는지 알아야 함' });
  await call('task.add', { epic: 'e1', title: '정의 정리' });
  await call('epic.add', { project: 'qua', title: '장기 task 추적기', done_when: 'MVP를 일주일 쓴다' });
  await call('task.add', { epic: 'e2', title: 'sqlite 추적기 구상' });
}

test('사용자가 친 것이 아닌 입력, subagent, KOGUMA_INNER는 아무것도 하지 않는다', async () => {
  const { db } = fresh();
  await board();
  assert.equal(await hook('prompt', { session_id: 'A', prompt: '<task-notification>\n<task-id>a1</task-id>' }), '');
  assert.equal(await hook('prompt', { session_id: 'A', prompt: '<teammate-message teammate_id="lead">하자</teammate-message>' }), '');
  assert.equal(await hook('prompt', { session_id: 'A', prompt: '   ' }), '');
  assert.equal(await hook('prompt', { session_id: 'A', prompt: '일하자', agent_id: 'x1', agent_type: 'general-purpose' }), '');
  assert.equal(await hook('prompt', { session_id: 'A', prompt: '일하자' }, { env: { ...ENV, KOGUMA_INNER: '1' } }), '');
  assert.equal(sess(db, 'A'), undefined);

  assert.equal(typedByUser('<pasted_content id="1">로그</pasted_content> 이거 봐줘'), true);
  assert.equal(typedByUser('/koguma:sort'), true);
  assert.equal(typedByUser('a < b 인지 봐줘'), true);
});

test('unbound: 첫 입력에만 보드 목록, 그 뒤는 한 줄. 세션 id와 bind 명령이 들어 있다', async () => {
  const { db } = fresh();
  await board();
  const first = await prompt('S1', 'trace 이어서 하자', { env: { KOGUMA_CMD: '/repo/bin/koguma.js' } });
  assert.match(first, /\[koguma\]/);
  assert.match(first, /\/repo\/bin\/koguma\.js session bind --session S1/);
  assert.match(first, /t1 trace 추적 \(시작 전\)/);
  assert.match(first, /e2 qua \/ 장기 task 추적기/);
  assert.equal(sess(db, 'S1')?.place, 'unbound');

  const second = await prompt('S1', '음 잠깐');
  assert.match(second, /koguma session bind --session S1/);
  assert.match(second, /koguma show/);
  assert.doesNotMatch(second, /t1 trace 추적/);
  assert.ok(second.length < first.length);
});

test('보드가 비어 있으면(처음 채우기 전) 문맥을 싣지 않는다', async () => {
  fresh();
  assert.equal(await prompt('S1'), '');
});

test('verdict마다의 문맥: same, switch(사유 질문 두 줄), return(다음 행동)', async () => {
  const { db } = fresh();
  await board();
  await prompt('A');
  await call('session.bind', { session: 'A', task: 't1' });
  await hook('stop', { session_id: 'A', last_assistant_message: '했습니다', background_tasks: [] });

  const same = await prompt('A', '계속');
  assert.match(same, /이 세션\(A\)은 t1 "rest-api \/ 코드베이스 개선 \/ trace 추적"에 연결되어 있다/);

  // B가 t3에서 긴 응답을 만드는 동안(t3은 하는 중으로 남는다) A에 들렀다가,
  // A가 응답을 마친 지 오래되었을 때 B에 입력한다
  await prompt('B');
  later(1);
  await call('session.bind', { session: 'B', task: 't3' });
  later(2);
  await prompt('A', '계속');
  await hook('stop', { session_id: 'A', background_tasks: [] });
  later(36);
  await hook('stop', { session_id: 'B', background_tasks: [] });
  later(2);
  const sw = await prompt('B', 'sqlite 스키마 다시 보자');
  assert.match(sw, /^\[koguma\] 전환: 이 세션\(B\)이 t3 "qua \/ 장기 task 추적기 \/ sqlite 추적기 구상"에 왔다/);
  assert.match(sw, /koguma switch reason --session B "/);
  assert.match(sw, /`koguma` rest-api \/ trace 추적을 38분 전에 열어 둔 채 넘어왔습니다\./);
  assert.match(sw, /왜 넘어오셨습니까\? 한 줄로 알려 주십시오\. \(정리할 것 1\)/);
  await hook('stop', { session_id: 'B', background_tasks: [] });

  later(15);
  const back = await prompt('A', '계속하자');
  assert.match(back, /^\[koguma\] 돌아옴: 이 세션\(A\)이 하다 만 task t1/);
  assert.match(back, /다음 행동: 요청 한 건의 경로를 끝까지 따라가기 \(이유: 어디서 끊기는지 알아야 함\)/);
  assert.match(back, /묻지 않는다/);
  assert.equal(db.prepare("SELECT state FROM task WHERE id = 1").get()?.state, 'now');
});

test('Stop: background 작업이 돌면 응답 끝으로 보지 않는다. 마지막 응답은 local.db에만 적는다', async () => {
  const { db, local } = fresh();
  await board();
  await prompt('A');
  assert.equal(sess(db, 'A')?.responding, 1);
  await hook('stop', { session_id: 'A', last_assistant_message: 'Agent가 아직 실행 중입니다.', background_tasks: [{ id: 'x', type: 'subagent', status: 'running' }] });
  assert.equal(sess(db, 'A')?.responding, 1);
  assert.equal(local.prepare('SELECT last_message FROM hook_session WHERE session_id = ?').get('A')?.last_message, 'Agent가 아직 실행 중입니다.');

  const long = 'ㄱ'.repeat(5000);
  await hook('stop', { session_id: 'A', last_assistant_message: long, background_tasks: [{ id: 'x', status: 'completed' }] });
  assert.equal(sess(db, 'A')?.responding, 0);
  assert.ok(sess(db, 'A')?.last_response_at);
  assert.equal([...text(local.prepare('SELECT last_message FROM hook_session WHERE session_id = ?').get('A'), 'last_message')].length, 4000);
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM session').all()).includes('ㄱㄱㄱ'), false);
});

test('Interrupt와 SessionEnd도 응답 중 표시를 내린다', async () => {
  const { db, local } = fresh();
  await board();
  await prompt('A');
  await hook('interrupt', { session_id: 'A', source: 'user', reason: 'stop', via: 'terminal' });
  assert.equal(sess(db, 'A')?.responding, 0);
  await prompt('A');
  await hook('session-end', { session_id: 'A', reason: 'prompt_input_exit' });
  assert.equal(sess(db, 'A')?.responding, 0);
  assert.equal(local.prepare('SELECT end_reason FROM hook_session WHERE session_id = ?').get('A')?.end_reason, 'prompt_input_exit');
});

test('SessionStart: 작업 세션에 규칙을 한 번 싣고, cwd와 transcript는 local.db에만 적는다', async () => {
  const { db, local } = fresh();
  const rules = await ctx('session-start', { session_id: 'A', cwd: '/Users/me/work', transcript_path: '/t/A.jsonl', source: 'startup' }, { env: { ...ENV, CLAUDE_PID: '' } });
  assert.match(rules, /이 세션의 id는 A다/);
  assert.match(rules, /koguma session bind --session A --task/);
  assert.doesNotMatch(rules, /\{S\}/);
  assert.equal(local.prepare('SELECT cwd FROM session_local WHERE session_id = ?').get('A')?.cwd, '/Users/me/work');
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM session').all()).includes('/Users/me/work'), false);

  const viaPath = await ctx('session-start', { session_id: 'B', source: 'startup' }, { env: { KOGUMA_CMD: '/repo/bin/koguma.js' } });
  assert.match(viaPath, /`koguma` 대신 \/repo\/bin\/koguma\.js를 쓴다/);
});

test('/clear: 같은 claude process의 직전 세션을 잇는다', async () => {
  const { db } = fresh();
  await board();
  const env = { ...ENV, CLAUDE_PID: '4242' };
  const ps = () => new Map([[4242, { ppid: 10, comm: 'claude' }], [10, { ppid: 1, comm: '-zsh' }]]);
  await hook('session-start', { session_id: 'old', source: 'startup' }, { env, ps });
  await prompt('old', 'trace 하자');
  await call('session.bind', { session: 'old', task: 't1' });
  await hook('session-end', { session_id: 'old', reason: 'clear' }, { env, ps });
  later(1);
  const rules = await ctx('session-start', { session_id: 'new', source: 'clear' }, { env, ps });
  assert.match(rules, /이 세션의 id는 new다/);
  assert.equal(sess(db, 'new')?.place, 'task');
  assert.equal(sess(db, 'new')?.task_id, 1);
  assert.equal(sess(db, 'old')?.place, 'unbound');
  assert.equal(db.prepare('SELECT session_id FROM focus').get()?.session_id, 'new');
  assert.match(await prompt('new', '계속'), /이 세션\(new\)은 t1 /);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM switch').get()?.c, 0);
});

test('띄운 세션: 표지, headless, 조상 claude. 규칙도 문맥도 없고 전환을 만들지 않는다', async () => {
  const { db } = fresh();
  await board();
  await prompt('P', 'trace 하자');
  await call('session.bind', { session: 'P', task: 't1' });

  const env = { ...ENV, KOGUMA_PARENT_SESSION: 'P' };
  assert.equal(await hook('session-start', { session_id: 'W', source: 'startup' }, { env }), '');
  assert.equal(await hook('prompt', { session_id: 'W', prompt: 'coordinator가 맡긴 brief를 읽어라' }, { env }), '');
  assert.equal(sess(db, 'W')?.kind, 'spawned');
  assert.equal(sess(db, 'W')?.parent_session_id, 'P');
  assert.equal(sess(db, 'W')?.task_id, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM switch').get()?.c, 0);

  assert.deepEqual(detectSpawn({ CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }), { spawned: true, parent: null });
  assert.deepEqual(detectSpawn({ CLAUDE_CODE_SESSION_ATTENDED: '0' }), { spawned: true, parent: null });
  const chain = (top: string) => () => new Map([[300, { ppid: 250, comm: 'claude' }], [250, { ppid: 200, comm: '-zsh' }], [200, { ppid: 1, comm: top }]]);
  assert.equal(detectSpawn({ CLAUDE_PID: '300', HOME: '/nonexistent' }, chain('/Users/me/.local/bin/claude')).spawned, true);
  assert.equal(detectSpawn({ CLAUDE_PID: '300' }, chain('/Users/me/.local/share/claude/versions/2.1.348')).spawned, true);
  assert.equal(detectSpawn({ CLAUDE_PID: '300' }, chain('/Applications/Rex.app/Contents/MacOS/rex')).spawned, false);
  assert.equal(detectSpawn({ CLAUDE_PID: '300' }, chain('claude bg-pty-host')).spawned, false);
  assert.equal(detectSpawn({ CLAUDE_PID: '300' }, chain('/Applications/Claude.app/Contents/MacOS/Claude')).spawned, false);
  // background 세션: bg-pty-host 위의 daemon(claude daemon run)은 부모 세션이 아니다
  const bg = () => new Map([[300, { ppid: 250, comm: 'claude bg-spare' }], [250, { ppid: 200, comm: 'claude bg-pty-host' }], [200, { ppid: 1, comm: '/Users/me/.local/bin/claude' }]]);
  assert.equal(detectSpawn({ CLAUDE_PID: '300' }, bg).spawned, false);
});

test('무관으로 표시한 세션의 다음 입력에는 연결할 때를 알려 주는 한 줄만 싣고, 연결하면 평소처럼 이어진다', async () => {
  const { db } = fresh();
  await board();
  await prompt('U', 'git 명령 하나만 알려 줘');
  await call('session.bind', { session: 'U', unrelated: true });
  for (let i = 0; i < 2; i++) {
    later(3);
    const line = await prompt('U', '이것도 하자');
    assert.equal(line.split('\n').length, 1);
    assert.match(line, /보드와 무관하다고 표시되어 있다.*koguma session bind --session U .*아무 말도 하지 않는다.*brief로 시작한 세션이면/);
  }
  assert.equal(db.prepare('SELECT * FROM focus').get(), undefined, '전환과 focus는 건드리지 않는다');
  assert.equal(await prompt('U', '<task-notification>끝난 작업</task-notification>'), '');
  await call('session.bind', { session: 'U', task: 't1' });
  assert.deepEqual([sess(db, 'U')?.kind, sess(db, 'U')?.place], ['user', 'task']);
  assert.match(await prompt('U', '계속하자'), /t1 "rest-api .*에 연결되어 있다/);
  // 띄운 세션과 정리 대화에는 싣지 않는다
  assert.equal(await prompt('W', '일하자', { env: { ...ENV, KOGUMA_PARENT_SESSION: 'U' } }), '');
  await prompt('T', '/koguma:sort');
  assert.equal(await prompt('T', '1번'), '');
});

test('정리 대화를 여는 명령은 그 세션을 tidy로 표시하고 문맥을 싣지 않는다', async () => {
  const { db } = fresh();
  await board();
  assert.equal(await hook('prompt', { session_id: 'T', prompt: '/koguma:sort' }), '');
  assert.equal(sess(db, 'T')?.kind, 'tidy');
  assert.equal(await hook('prompt', { session_id: 'T', prompt: '1' }), '');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM focus').get()?.c, 0);
});

test('어떤 실패에도 예외가 밖으로 나가지 않고 hook.log에 남는다', async () => {
  const { home } = fresh();
  assert.equal(await hook('prompt', '{깨진 json'), '');
  assert.equal(await hook('없는-hook', { session_id: 'A' }), '');
  assert.equal(await hook('prompt', { session_id: 'A', prompt: '일' }, { spawnSummary: () => { throw new Error('x'); } }), '');
  // 저장소를 열 수 없는 경우: KOGUMA_HOME이 파일이다
  const file = join(home, 'not-a-dir');
  writeFileSync(file, '');
  const saved = process.env.KOGUMA_HOME;
  const { closeAll } = await import('../src/db.ts');
  closeAll();
  process.env.KOGUMA_HOME = file;
  try {
    assert.equal(await hook('prompt', { session_id: 'A', prompt: '일' }), '');
    assert.equal(await hook('stop', { session_id: 'A', background_tasks: [] }), '');
    assert.equal(await hook('session-start', { session_id: 'A' }), '');
  } finally {
    closeAll();
    process.env.KOGUMA_HOME = saved;
  }
  assert.ok(existsSync(join(home, 'hook.log')));
  assert.match(readFileSync(join(home, 'hook.log'), 'utf8'), /hook prompt: SyntaxError/);
});

test('하다 맒이 된 task의 다음 행동이 낡았으면 Stop이 요약 process를 띄우고, 요약은 한 번만 적는다', async () => {
  const { db } = fresh();
  await board();
  let spawned = 0;
  const spawnSummary = () => { spawned++; };
  await prompt('A', 'trace 하자');
  await call('session.bind', { session: 'A', task: 't1' });
  later(5);
  await hook('stop', { session_id: 'A', last_assistant_message: '미들웨어에서 trace id가 사라집니다. 다음은 헤더 복사 확인.', background_tasks: [] }, { spawnSummary });
  assert.equal(spawned, 0);   // A는 아직 하는 중

  later(20);
  await prompt('B', '스키마 보자');
  await call('session.bind', { session: 'B', task: 't3' });   // A는 응답을 마친 지 20분: t1은 하다 맒
  await hook('stop', { session_id: 'B', background_tasks: [] }, { spawnSummary });
  assert.equal(spawned, 1);

  let calls = 0;
  const runClaude = async (text: string, model: string) => {
    calls++;
    assert.equal(model, 'haiku');
    assert.match(text, /미들웨어에서 trace id가 사라집니다/);
    return '다음: 인증 미들웨어가 trace 헤더를 복사하는지 확인\n이유: 거기서 trace id가 사라짐';
  };
  assert.equal(await hook('summarize', '', { runClaude }), '');
  const t1 = taskRow(db.prepare('SELECT * FROM task WHERE id = 1').get());
  assert.equal(t1.next_step, '인증 미들웨어가 trace 헤더를 복사하는지 확인');
  assert.equal(t1.next_why, '거기서 trace id가 사라짐');
  assert.equal(get(JSON.parse(String(t1.prev_next)), 'next_step'), '요청 한 건의 경로를 끝까지 따라가기');

  await hook('summarize', '', { runClaude });
  assert.equal(calls, 1);
  await hook('stop', { session_id: 'B', background_tasks: [] }, { spawnSummary });
  assert.equal(spawned, 1);   // 이미 최신이다
});

test('요약이 "없음"이거나 실패해도 같은 응답을 다시 요약하지 않는다', async () => {
  const { db } = fresh();
  await board();
  await prompt('A', 'trace 하자');
  await call('session.bind', { session: 'A', task: 't1' });
  later(1);
  await hook('stop', { session_id: 'A', last_assistant_message: '네.', background_tasks: [] });
  later(20);
  await prompt('B');
  await call('session.bind', { session: 'B', task: 't3' });
  let calls = 0;
  await hook('summarize', '', { runClaude: async () => { calls++; return '다음: 없음'; } });
  await hook('summarize', '', { runClaude: async () => { calls++; throw new Error('claude 없음'); } });
  assert.equal(calls, 1);
  assert.equal(db.prepare('SELECT next_step FROM task WHERE id = 1').get()?.next_step, '요청 한 건의 경로를 끝까지 따라가기');

  assert.equal(parseSummary('다음: 없음'), null);
  assert.equal(parseSummary('잘 모르겠습니다'), null);
  const long = parseSummary(`다음: ${'가'.repeat(100)}\n이유: ${'나'.repeat(100)}`);
  assert.ok(long);
  assert.equal([...long.next_step].length, 80);
  assert.equal([...(long.next_why ?? '')].length, 60);
});
