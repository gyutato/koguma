// 하다 만 채 떠난 task의 다음 행동을 채운다(docs/contract.md 10.4). Stop hook이 떼어 띄운 process에서 돈다.
// 이 머신에 남은 마지막 응답(없으면 transcript의 끝)을 claude -p에 넘겨 두 줄을 받고, op task.autonext로 적는다.
import { execFile } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { call } from '../client.ts';
import { home } from '../db.ts';
import { get, getOpt, isArray } from '../narrow.ts';
import type { Env, HookContext } from './main.ts';
import { logError } from './log.ts';

const TAIL_BYTES = 128 * 1024;
const LIMIT = { next_step: 80, next_why: 60 };

/** transcript(JSONL)의 끝에서 마지막 assistant 응답의 글을 찾는다. */
export function transcriptTail(file: string | null): string | null {
  if (!file) return null;
  let fd;
  try {
    const size = statSync(file).size;
    fd = openSync(file, 'r');
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n').reverse();
    for (const line of lines) {
      let o: unknown;
      try { o = JSON.parse(line); } catch { continue; }
      if (get(o, 'type') !== 'assistant' || get(o, 'isSidechain')) continue;
      const c = getOpt(get(o, 'message'), 'content');
      const text = typeof c === 'string' ? c : isArray(c) ? c.filter((x) => getOpt(x, 'type') === 'text').map((x) => get(x, 'text')).join('\n') : '';
      if (text.trim()) return text.trim().slice(0, 4000);
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function summaryPrompt(t: { project: string | null; epic: string | null; title: string | null; next_step: string | null }, text: string): string {
  return [
    '아래는 Claude Code 작업 세션의 마지막 응답이다. 사용자가 나중에 이 task로 돌아왔을 때 가장 먼저 할 행동 하나와 그 이유를 적는다.',
    `task: ${[t.project, t.epic, t.title].filter(Boolean).join(' / ')}`,
    `지금 적힌 다음 행동: ${t.next_step ?? '없음'}`,
    '규칙: 두 줄만 출력한다. 첫 줄은 "다음: " 뒤에 80자 이내, 둘째 줄은 "이유: " 뒤에 60자 이내의 한국어.',
    '이유에는 그 행동을 먼저 하는 까닭을 작업 내용으로 쓴다. "응답에 ~가 없어서" 같은 이 요약 자체에 대한 말은 쓰지 않는다.',
    '제목 수준으로 쓴다. 코드, 파일 경로, 명령, 내부 식별자는 쓰지 않는다. 응답에서 다음 행동을 읽을 수 없으면 "다음: 없음" 한 줄만 쓴다.',
    '--- 마지막 응답 ---',
    text,
  ].join('\n');
}

function cut(s: string, n: number): string { const a = [...s.trim()]; return a.length > n ? a.slice(0, n - 1).join('') + '…' : a.join(''); }

/** "다음: ..", "이유: .." 두 줄. 읽을 수 없거나 "없음"이면 null. */
export function parseSummary(out: unknown): { next_step: string; next_why: string | null } | null {
  const next = String(out ?? '').match(/다음\s*[:：]\s*(.+)/)?.[1]?.trim();
  if (!next || /^없음\.?$/.test(next)) return null;
  const why = String(out).match(/이유\s*[:：]\s*(.+)/)?.[1]?.trim();
  return { next_step: cut(next, LIMIT.next_step), next_why: why ? cut(why, LIMIT.next_why) : null };
}

/**
 * claude -p를 사용자의 설정 없이 부른다. --setting-sources project를 빈 폴더에서 쓰면 사용자 전역 hook과 plugin이
 * 올라오지 않고, KOGUMA_INNER가 이 plugin의 hook을 한 번 더 막는다. transcript도 남기지 않는다.
 */
function claudeP(text: string, model: string, env: Env): Promise<string> {
  const dir = join(home(), 'summarize');
  mkdirSync(dir, { recursive: true });
  return new Promise((resolve, reject) => {
    execFile('claude', ['-p', '--model', model, '--tools', '', '--setting-sources', 'project', '--no-session-persistence', '--', text],
      { cwd: dir, env: { ...env, KOGUMA_INNER: '1' }, timeout: 90000, maxBuffer: 1 << 20 },
      (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

/** input.task가 있으면 그 task만, 없으면 요약할 것 전부. */
export async function summarize(input: unknown, o: HookContext): Promise<string> {
  const run = o.runClaude ?? claudeP;
  const { model, targets } = await call('summary.targets', get(input, 'task') ? { task: get(input, 'task') } : {});
  for (const t of targets) {
    try {
      const text = t.last_message ?? transcriptTail(t.transcript_path);
      if (!text) continue;
      const parsed = parseSummary(await run(summaryPrompt(t, text), model, o.env));
      if (parsed) await call('task.autonext', { task: t.task_id, session_id: t.session_id, ...parsed });
    } catch (e) {
      logError('summarize', e);
    } finally {
      // 같은 응답은 한 번만 요약한다. 실패나 "없음"인 것을 응답이 끝날 때마다 다시 부르지 않기 위해서다
      await call('local.hook', { session_id: t.session_id, summarized_for: t.last_response_at ?? '' }).catch((e) => logError('summarize', e));
    }
  }
  return '';
}
