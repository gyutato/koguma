// 판정 객체(verdict)를 agent에게 넘기는 문맥으로 바꾼다. 기준: 제안서 W3.
// hook은 사실과 그 세션 id가 채워진 명령만 넘긴다. 사용자에게 하는 말은 agent가 답변 안에서 한다(Q-17).
// 문맥은 transcript에 쌓이므로 짧게 쓴다. 보드 목록은 unbound의 첫 입력에만 싣는다.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EpicStatus, From, Place, PickBoard, PickTask, VerdictObject } from '../types.ts';

// build 뒤 dist/src/hook에서 package 맨 위의 plugin/rules/session.md를 가리킨다
const RULES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'plugin', 'rules', 'session.md');

const TASK_STATE: Record<string, string> = { todo: '시작 전', now: '하는 중', open: '하다 맒', park: '내려놓음', done: '완료' };
const EPIC_STATUS: Record<string, string> = { doing: 'Doing', todo: 'Todo', backlog: 'Backlog', done: 'Done' };

/** 작업 세션용 규칙(SessionStart에 한 번). koguma가 PATH에 없으면 쓸 명령의 경로를 알려 준다. */
export function rulesText(sessionId: string, cmd = 'koguma'): string {
  let text = readFileSync(RULES, 'utf8').replaceAll('{S}', sessionId);
  if (cmd !== 'koguma') text += `\n이 세션에서 \`koguma\` 명령은 PATH에 없다. \`koguma\` 대신 ${cmd}를 쓴다.\n`;
  return text;
}

/** "project / epic / task". 빈 칸은 뺀다. */
function full(p: Place): string { return [p.project, p.epic, p.task].filter(Boolean).join(' / '); }
/** 사용자에게 보이는 짧은 이름(W3의 "rest-api / trace 추적"). */
function short(p: Place): string {
  if (p.kind === 'off_board') return '보드 밖의 일';
  return [p.project, p.task ?? p.epic].filter(Boolean).join(' / ');
}
function placeLine(p: Place): string {
  if (p.kind === 'task') return `${p.task_id} "${full(p)}"`;
  if (p.kind === 'unassigned') return `에픽 ${p.epic_id} "${[p.project, p.epic].filter(Boolean).join(' / ')}"(task 미정)`;
  return '보드 밖의 일(제안함에 적어 둔 새 일)';
}

function ago(min: number | null | undefined): string {
  if (min == null || min < 1) return '방금';
  if (min < 60) return `${min}분 전에`;
  if (min < 48 * 60) return `${Math.round(min / 60)}시간 전에`;
  return `${Math.round(min / 1440)}일 전에`;
}

// 숫자로 끝나는 말의 끝소리 받침 번호
const DIGIT_BATCHIM: Record<string, number> = { 1: 8, 7: 8, 8: 8, 0: 21, 3: 16, 6: 1 };

/** 끝 글자의 받침: 없으면 0, 있으면 받침 번호(ㄹ은 8). 영문과 숫자는 끝소리를 어림한다. */
function batchim(word: string): number {
  const c = word.trim().slice(-1);
  const code = c.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28;
  if (/[0-9]/.test(c)) return DIGIT_BATCHIM[c] ?? 0;
  if (/[lL]/.test(c)) return 8;
  return /[mnMN]/.test(c) ? 4 : 0;
}
/** 목적격 조사 을/를. */
export function eul(word: string): string { return word + (batchim(word) ? '을' : '를'); }
/** 주격 조사 이/가. */
export function ga(word: string): string { return word + (batchim(word) ? '이' : '가'); }
/** 보조사 은/는. */
export function neun(word: string): string { return word + (batchim(word) ? '은' : '는'); }
/** 방향 조사 으로/로(ㄹ 받침은 로). 따옴표 뒤에 붙인다. */
function ro(word: string): string { const b = batchim(word); return b && b !== 8 ? '으로' : '로'; }

/** 보드 목록의 에픽 한 줄. doing의 끝의 조건만 싣는다 */
interface BoardEpic { epic_id: string; project: string; title: string; status: EpicStatus; done_when?: string; tasks: PickTask[] }

function boardLines(board: PickBoard): string[] {
  const lines = [];
  const epics: BoardEpic[] = [...board.doing.map((x): BoardEpic => ({ ...x, status: 'doing' })), ...board.other];
  for (const e of epics) {
    const cond = e.done_when ? `, 끝의 조건: ${e.done_when}` : '';
    lines.push(`- ${e.epic_id} ${e.project} / ${e.title} (${EPIC_STATUS[e.status] ?? e.status}${cond})`);
    for (const t of e.tasks) lines.push(`  - ${t.task_id} ${t.title} (${TASK_STATE[t.state] ?? t.state})`);
  }
  return lines;
}

/**
 * UserPromptSubmit에 실을 문맥. 실을 것이 없으면 빈 문자열.
 * opts.cmd: agent가 부를 명령, opts.boardSent: 이 세션에 보드 목록을 이미 실었는가.
 */
export function renderPrompt(v: VerdictObject, { cmd = 'koguma', boardSent = false }: { cmd?: string; boardSent?: boolean } = {}): string {
  const S = v.session?.id;
  const bind = `${cmd} session bind --session ${S}`;
  switch (v.verdict) {
    case 'unbound': {
      const board = v.board ?? { doing: [], other: [] };
      // 보드가 비어 있으면(처음 채우기 전) 모든 일이 보드 밖이 된다. 그때마다 되묻지 않도록 아무것도 싣지 않는다
      if (!board.doing.length && !board.other.length) return '';
      if (boardSent) {
        return `[koguma] 이 세션(${S})은 보드에 연결되지 않았다. 보드의 일이면 규칙의 "연결"대로 ${bind} ...로 연결하고(보드 목록: ${cmd} show), 일이 아닌 입력이면 아무것도 하지 않는다.`;
      }
      return [
        `[koguma] 이 세션(${S})은 아직 보드의 어느 task에도 연결되지 않았다. 요청을 처리하기 전에 규칙의 "연결"대로 이 입력을 아래 보드와 대조해 ${bind} ...를 부른다. 인사처럼 일이 아닌 입력이면 아무것도 하지 않는다.`,
        '보드:', ...boardLines(board),
      ].join('\n');
    }
    case 'same':
      if (!v.here) return '';
      return `[koguma] 이 세션(${S})은 ${placeLine(v.here)}에 연결되어 있다. 이 일이면 보드 이야기를 하지 않는다.`;
    case 'switch': {
      const h = v.here, f: From | null = v.from;
      if (!h) return '';
      if (!v.needs_reason || !f) {
        return `[koguma] 이 세션(${S})은 ${placeLine(h)}에 있다${f ? `. 떠나온 곳: ${placeLine(f)}` : ''}. 보드 이야기를 하지 않는다.`;
      }
      const left = f.left_open ? `${eul(short(f))} ${ago(f.minutes_ago)} 열어 둔 채 넘어왔습니다.` : `${short(f)}에서 넘어왔습니다.`;
      return [
        `[koguma] 전환: 이 세션(${S})이 ${placeLine(h)}에 왔다. 떠나온 곳: ${placeLine(f)}, ${ago(f.minutes_ago)} 떠남${f.left_open ? ', 하다 맒이 됨' : ''}. 정리할 것 ${v.n.total}.`,
        `넘어온 이유가 이 입력에서 읽히면 말없이: ${cmd} switch reason --session ${S} "<이유, 50자 안팎>"`,
        '읽히지 않으면 요청을 처리한 뒤 답변 맨 끝에 이 두 줄을 그대로 덧붙인다:',
        `\`koguma\` ${left}`,
        `왜 넘어오셨습니까? 한 줄로 알려 주십시오. (정리할 것 ${v.n.total})`,
      ].join('\n');
    }
    case 'return':
    case 'start': {
      const h = v.here;
      if (!h) return '';
      const head = v.verdict === 'start'
        ? `[koguma] 새로 시작: 긴 공백 뒤의 첫 입력이다. 이 세션(${S})은 ${placeLine(h)}에 연결되어 있다.`
        : `[koguma] 돌아옴: 이 세션(${S})이 ${h.state_before === 'park' ? '내려놓았던' : '하다 만'} task ${placeLine(h)}${ro(full(h))} 돌아왔다.`;
      if (!h.next_step) return `${head} 다음 행동은 적혀 있지 않다. 보드 이야기를 하지 않는다.`;
      return [
        head,
        `다음 행동: ${h.next_step}${h.next_why ? ` (이유: ${h.next_why})` : ''}`,
        '답변을 이 다음 행동에서 시작한다. 작업 내용으로 다루고 보드나 전환은 말하지 않는다. 묻지 않는다. 입력이 구체적인 요청이면 그 요청이 먼저다.',
      ].join('\n');
    }
    case 'skip':
      // 띄운 세션과 정리 대화에는 싣지 않는다. 무관하다고 표시한 세션은 일이 커졌을 때 다시 연결할 계기가 이 줄뿐이다
      if (v.session.kind !== 'unrelated') return '';
      return `[koguma] 이 세션(${S})은 보드와 무관하다고 표시되어 있다. 사용자와 하는 일이 보드에 둘 만큼 커졌으면 규칙의 "연결"대로 ${bind} ...로 연결하고(보드 목록: ${cmd} show), 아니면 아무 말도 하지 않는다. 다른 agent가 맡긴 brief로 시작한 세션이면 사용자가 직접 올리라고 하지 않는 한 연결하지 않는다.`;
    default:
      return '';
  }
}
