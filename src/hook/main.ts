// Claude Code hook의 진입. 무엇이 언제 불리는지는 spec/koguma.yaml의 triggers와 flows에 있다.
// runHook(name, stdinText)는 Claude Code에 돌려줄 문자열을 돌려준다. 무슨 일이 있어도 예외를 밖으로 내지 않는다:
// 실패하면 hook.log에 남기고 빈 문자열을 돌려준다(NFR-12. exit 2는 사용자의 입력을 막으므로 cli.js가 언제나 0으로 끝낸다).
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { call } from '../client.ts';
import { host } from '../db.ts';
import { get, getOpt, isArray } from '../narrow.ts';
import type { HookSessionRow } from '../types.ts';
import { logError } from './log.ts';
import { renderPrompt, rulesText } from './render.ts';

// build 뒤 dist/src/hook에서 dist/bin/koguma.js를 가리킨다
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'koguma.js');
// 정리 대화를 여는 명령. plugin의 skill 이름이 sort다
const SORT = /^\/(koguma:)?sort(\s|$)/;

export type Env = Record<string, string | undefined>;
/** pid → {ppid, comm} */
export type PsTable = Map<number, { ppid: number; comm: string }>;
export type RunClaude = (text: string, model: string, env: Env) => Promise<string>;
export interface HookOptions {
  env?: Env;
  ps?: () => PsTable;
  spawnSummary?: (env: Env) => void;
  runClaude?: RunClaude;
  log?: typeof logError;
}
/** runHook 안에서 hook마다 넘기는 것. env, ps, spawnSummary는 기본값이 채워져 있다 */
export interface HookContext {
  env: Env;
  ps: () => PsTable;
  spawnSummary: (env: Env) => void;
  runClaude?: RunClaude;
  log: typeof logError;
}

/**
 * opts는 테스트용이다: env(환경 변수), ps(process 표를 돌려주는 함수), spawnSummary(요약 process 띄우기), runClaude(요약 호출), log(실패를 적는 곳). simulator도 이것으로 바깥을 갈아 끼운다.
 */
export async function runHook(name: string | undefined, stdinText: string, opts: HookOptions = {}): Promise<string> {
  const o: HookContext = { env: process.env, ps: psTable, spawnSummary, log: logError, ...opts };
  try {
    if (o.env.KOGUMA_INNER === '1') return '';   // 요약용 claude -p 안에서 다시 돌지 않는다
    const input: unknown = stdinText && stdinText.trim() ? JSON.parse(stdinText) : {};
    if (get(input, 'agent_id')) return '';       // subagent 안의 event
    const hook = HOOKS[String(name)];
    return hook ? ((await hook(input, o)) ?? '') : '';
  } catch (e) {
    o.log(name, e);
    return '';
  }
}

type Hook = (input: unknown, o: HookContext) => Promise<string> | string;

const HOOKS: Record<string, Hook> = {
  'session-start': sessionStart,
  prompt,
  stop: (input, o) => responseEnd(input, o, { saveMessage: true }),
  // Esc로 끊으면 Stop이 돌지 않고 Interrupt가 돈다. 세션이 끝날 때도 응답 중 표시를 내린다
  interrupt: (input, o) => responseEnd(input, o, {}),
  'session-end': (input, o) => responseEnd(input, o, { endReason: get(input, 'reason') ?? 'other' }),
  summarize: async (input, o) => (await import('./summarize.ts')).summarize(input, o),
};

function out(event: string, text: string): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } });
}

/** agent가 부를 명령. plugin의 wrapper가 찾은 것을 KOGUMA_CMD로 넘긴다. */
function commandOf(env: Env): string { return env.KOGUMA_CMD || 'koguma'; }

// ---- 세션의 kind (10.3) ----

/** pid → {ppid, comm}. ps 한 번으로 조상을 거슬러 올라간다. */
function psTable(): PsTable {
  const map: PsTable = new Map();
  const text = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,comm='], { encoding: 'utf8', timeout: 1000 });
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (m) map.set(Number(m[1]), { ppid: Number(m[2]), comm: (m[3] ?? '').trim() });
  }
  return map;
}

/** 실행 파일이 claude인가. "claude bg-pty-host" 같은 보조 process와 Claude 데스크톱 앱은 아니다. */
function isClaude(comm: string): boolean {
  return comm === 'claude' || comm.endsWith('/claude') || /\/claude\/versions\/[^/]+$/.test(comm);
}

/** 부모 claude의 session id. 문서에 없는 내부 파일이라 읽지 못하면 부모 없이 둔다. */
function sessionOfPid(pid: number, env: Env): unknown {
  try {
    const home = env.HOME || homedir();
    const data: unknown = JSON.parse(readFileSync(join(home, '.claude', 'sessions', `${pid}.json`), 'utf8'));
    return get(data, 'sessionId') ?? null;
  } catch {
    return null;
  }
}

/**
 * 다른 세션이 띄운 세션인가. 띄우는 쪽의 표지, headless 실행, 조상 process 순으로 본다.
 * parent는 Claude Code 내부 파일에서 읽은 값이라 모양을 장담하지 않는다(보통 문자열이나 null).
 */
export function detectSpawn(env: Env, ps: () => PsTable = psTable): { spawned: boolean; parent: unknown } {
  if (env.KOGUMA_PARENT_SESSION) return { spawned: true, parent: env.KOGUMA_PARENT_SESSION };
  if (String(env.CLAUDE_CODE_ENTRYPOINT ?? '').startsWith('sdk') || env.CLAUDE_CODE_SESSION_ATTENDED === '0') return { spawned: true, parent: null };
  const pid = Number(env.CLAUDE_PID);
  if (!pid) return { spawned: false, parent: null };
  const table = ps();
  let p = table.get(pid)?.ppid;
  for (let i = 0; p !== undefined && p > 1 && i < 64; i++) {
    const row = table.get(p);
    if (!row) break;
    // background 세션(--bg, /fork)은 daemon이 띄운다. 그 위의 claude는 daemon이나 그것을 부른 쪽이지 이 세션을 띄운 세션이 아니다
    if (row.comm.startsWith('claude bg-')) break;
    if (isClaude(row.comm)) return { spawned: true, parent: sessionOfPid(p, env) };
    p = row.ppid;
  }
  return { spawned: false, parent: null };
}

/** kind를 가려 이 머신에 적는다. 이미 가렸으면 그 행을 돌려준다. */
async function ensureLocal(input: unknown, o: HookContext, extra: Record<string, unknown> = {}): Promise<HookSessionRow> {
  const sid = String(get(input, 'session_id'));
  await call('local.session', { session_id: sid, cwd: get(input, 'cwd'), transcript_path: get(input, 'transcript_path') });
  const k = detectSpawn(o.env, o.ps);
  const row = await call('local.hook', {
    session_id: sid, pid: Number(o.env.CLAUDE_PID) || null, spawned: k.spawned ? 1 : 0, parent_session_id: k.parent, ...extra,
  });
  // 필드를 넘겼으므로 local.hook이 행을 쓰고 돌려준다
  return row!;
}

// ---- hook ----

async function sessionStart(input: unknown, o: HookContext): Promise<string> {
  if (!get(input, 'session_id')) return '';
  const sid = String(get(input, 'session_id'));
  // compact 뒤에는 앞의 문맥(보드 목록)이 요약으로 사라진다
  const loc = await ensureLocal(input, o, get(input, 'source') === 'compact' ? { board_sent: 0 } : {});
  if (get(input, 'source') === 'clear' && loc.pid) {
    const { previous_session_id } = await call('local.cleared', { session_id: sid, pid: loc.pid });
    if (previous_session_id) await call('session.continue', { session_id: sid, previous_session_id });
  }
  if (loc.spawned) return '';
  return out('SessionStart', rulesText(sid, commandOf(o.env)));
}

/**
 * 사용자가 친 입력인가. background 작업 알림(<task-notification>), teammate나 다른 세션의 메시지처럼
 * Claude Code가 넣는 입력은 태그로 시작한다. 붙여 넣은 글(<pasted_content>)은 사용자의 것이다.
 */
export function typedByUser(prompt: unknown): boolean {
  const s = String(prompt ?? '').trimStart();
  if (!s) return false;
  return !(/^<[A-Za-z][\w:-]*[\s>]/.test(s) && !s.startsWith('<pasted_content'));
}

async function prompt(input: unknown, o: HookContext): Promise<string> {
  if (!get(input, 'session_id') || !typedByUser(get(input, 'prompt'))) return '';
  const sid = String(get(input, 'session_id'));
  let loc = await call('local.hook', { session_id: sid });
  if (loc?.spawned == null) loc = await ensureLocal(input, o);   // SessionStart를 놓친 세션(세션 도중에 plugin을 켬 등)

  const isSort = SORT.test(String(get(input, 'prompt')).trim());
  // 사용자의 입력 원문은 넘기지 않는다. 판정에 쓰지 않고, 원본이 다른 머신으로 옮겨 가도 회사 정보가 가지 않게 한다(NFR-20)
  const v = await call('hook.prompt', {
    session_id: sid, host: host(), spawned: !!loc.spawned, ...(loc.parent_session_id ? { parent_session_id: loc.parent_session_id } : {}),
    ...(isSort ? { sort: true } : {}),
  });

  // 정리 대화는 전환을 만들지 않는다. skill도 맨 먼저 bind --tidy를 부르지만, 첫 입력에 연결용 문맥이 붙지 않게 여기서 먼저 표시한다
  if (isSort && v.session.kind !== 'spawned') {
    await call('session.bind', { session: sid, tidy: true });
    return '';
  }

  const text = renderPrompt(v, { cmd: commandOf(o.env), boardSent: !!loc.board_sent });
  if (v.verdict === 'unbound' && text && !loc.board_sent) await call('local.hook', { session_id: sid, board_sent: 1 });
  return text ? out('UserPromptSubmit', text) : '';
}

/**
 * 응답 끝(Stop), Esc(Interrupt), 세션 끝(SessionEnd). background 작업이 도는 동안의 Stop은 응답 끝이 아니다.
 * 하다 맒이 된 task 가운데 다음 행동이 낡은 것이 있으면 요약 process를 띄운다(10.4). 세션 쪽 지연은 없다.
 */
async function responseEnd(input: unknown, o: HookContext, { saveMessage = false, endReason }: { saveMessage?: boolean; endReason?: unknown } = {}): Promise<string> {
  if (!get(input, 'session_id')) return '';
  const sid = String(get(input, 'session_id'));
  const fields: Record<string, unknown> = {};
  const message = get(input, 'last_assistant_message');
  if (saveMessage && typeof message === 'string') fields.last_message = message.slice(0, 4000);
  if (endReason) fields.end_reason = endReason;
  if (Object.keys(fields).length) await call('local.hook', { session_id: sid, ...fields });
  const tasks = get(input, 'background_tasks') ?? [];
  if (!isArray(tasks)) throw new TypeError('(input.background_tasks ?? []).some is not a function');
  if (tasks.some((t) => getOpt(t, 'status') === 'running')) return '';
  await call('hook.stop', { session_id: sid });
  const { targets } = await call('summary.targets', {});
  if (targets.length) o.spawnSummary(o.env);
  return '';
}

/** 요약 process를 떼어 띄운다. hook이 끝나도 살아 있고, 세션은 기다리지 않는다. */
function spawnSummary(env: Env): void {
  const child = spawn(process.execPath, [BIN, 'hook', 'summarize'], { detached: true, stdio: 'ignore', env });
  child.unref();
}
