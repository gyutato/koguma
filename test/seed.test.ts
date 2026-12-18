import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { call, fresh } from './helper.ts';
import { rev } from '../src/db.ts';

// 이 Mac의 transcript에서 본 모양을 줄인 것: 앞에 제목과 첨부 줄이 오고, cwd는 user 줄에 있다
const line = (o: Record<string, unknown>) => JSON.stringify({ sessionId: 'x', timestamp: '2026-12-15T00:00:00Z', ...o });
const typed = (cwd: string, text: string) => line({ type: 'user', cwd, entrypoint: 'cli', userType: 'external', origin: { kind: 'human' }, promptSource: 'typed', message: { role: 'user', content: text } });

function write(root: string, dir: string, id: string, lines: string[], daysAgo: number) {
  mkdirSync(join(root, dir), { recursive: true });
  const file = join(root, dir, `${id}.jsonl`);
  writeFileSync(file, lines.join('\n') + '\n');
  const t = new Date(Date.parse('2026-12-16T00:00:00Z') - daysAgo * 86400000);
  utimesSync(file, t, t);
}

test('seed candidates: 폴더별로 묶고, 사용자가 친 첫 입력만 앞 80자로', async () => {
  const { db } = fresh();
  const root = mkdtempSync(join(tmpdir(), 'koguma-seed-'));
  const A = '/Users/me/rest-api', P = '/Users/me/qua';

  write(root, '-Users-me-rest-api', 'a1', [
    line({ type: 'custom-title', customTitle: 'x' }),
    line({ type: 'attachment', cwd: A }),
    line({ type: 'user', cwd: A, isMeta: true, message: { role: 'user', content: '<local-command-caveat>Caveat: ...</local-command-caveat>' } }),
    line({ type: 'user', cwd: A, message: { role: 'user', content: '<command-name>/clear</command-name>\n<command-message>clear</command-message>' } }),
    line({ type: 'user', cwd: A, message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }),
    typed(A, 'trace   추적 이어서 하자\n로그부터'),
  ], 1);
  write(root, '-Users-me-rest-api', 'a2', [typed(A, 'ㄱ'.repeat(100))], 3);
  // 첨부와 tool_result 뒤, 다른 세션과 hook이 넣은 문장 뒤의 첫 입력
  write(root, '-Users-me-qua', 'q1', [
    line({ type: 'user', cwd: P, message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] } }),
    line({ type: 'user', cwd: P, message: { role: 'user', content: '──── From: ORCA_SESSION 다른 세션의 말' } }),
    line({ type: 'user', cwd: P, message: { role: 'user', content: 'Stop hook feedback: 더 해라' } }),
    line({ type: 'user', cwd: P, message: { role: 'user', content: '<teammate-message teammate_id="lead">brief를 읽어라</teammate-message>' } }),
    line({ type: 'user', cwd: P, origin: { kind: 'task-notification' }, message: { role: 'user', content: '작업 끝남' } }),
    line({ type: 'user', cwd: P, isCompactSummary: true, message: { role: 'user', content: 'This session is being continued from a previous conversation' } }),
    typed(P, '  <pasted_content id="1">sqlite 추적기 구상</pasted_content> 이거 보자'),
  ], 0.5);
  // 걸러 낼 것: claude -p와 SDK가 모는 세션, 오래된 파일, 임시 폴더, 사용자 입력이 없는 세션, 앞부분 밖의 입력
  write(root, '-Users-me-bot', 's1', [line({ type: 'user', cwd: '/Users/me/bot', entrypoint: 'sdk-cli', message: { role: 'user', content: 'Reply with the single word' } })], 1);
  write(root, '-Users-me-orca', 'o1', [line({ type: 'user', cwd: '/Users/me/orca', entrypoint: 'orca', promptSource: 'sdk', message: { role: 'user', content: [{ type: 'text', text: '[Orca: your other chats]\n안녕' }] } })], 1);
  write(root, '-Users-me-old', 'old', [typed('/Users/me/old', '옛날 일')], 20);
  write(root, '-private-tmp-x', 't1', [typed('/private/tmp/x', '실험')], 1);
  write(root, '-Users-me-empty', 'e1', [line({ type: 'user', cwd: '/Users/me/empty', isSidechain: true, message: { role: 'user', content: '띄운 일' } })], 1);
  write(root, '-Users-me-big', 'b1', [line({ type: 'attachment', cwd: '/Users/me/big', pad: 'x'.repeat(300 * 1024) }), typed('/Users/me/big', '너무 뒤에 있음')], 1);
  writeFileSync(join(root, 'stray.jsonl'), typed(A, '폴더 밖 파일') + '\n');
  writeFileSync(join(root, '-Users-me-rest-api', 'notes.txt'), 'x');

  const before = rev(db);
  const r = await call('seed.candidates', { _: [], root });
  assert.equal(r.days, 14);
  assert.deepEqual(r.candidates.map((c) => c.project_guess), ['qua', 'rest-api']);   // 최근 것부터
  const [qua, rest] = r.candidates;
  assert.equal(qua?.cwd, P);
  assert.deepEqual(qua?.sessions.map((s) => s.first_prompt), ['sqlite 추적기 구상 이거 보자']);
  assert.deepEqual(rest?.sessions.map((s) => s.session_id), ['a1', 'a2']);
  assert.equal(rest?.sessions[0]?.first_prompt, 'trace 추적 이어서 하자 로그부터');
  assert.equal(rest?.sessions[1]?.first_prompt, 'ㄱ'.repeat(80));
  assert.equal(rest?.last_at, rest?.sessions[0]?.last_at);

  // 보드에 아무것도 쓰지 않는다
  assert.equal(rev(db), before);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM project').get()?.c, 0);

  assert.deepEqual((await call('seed.candidates', { _: [], root, days: '30' })).candidates.map((c) => c.project_guess), ['qua', 'rest-api', 'old']);
  assert.deepEqual((await call('seed.candidates', { _: [], root: join(root, 'none') })).candidates, []);
  await assert.rejects(call('seed.candidates', { _: [], root, days: '0' }), { code: 'invalid' });
});
