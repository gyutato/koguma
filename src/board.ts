// 여러 op가 함께 쓰는 규칙. 기준: docs/contract.md 3절, 7.3절, 제안서 "데이터 구조" 탭.
// 에픽과 task를 만드는 코드, N을 세는 코드는 여기 한 곳에만 둔다(NFR-16).
import type { DatabaseSync } from 'node:sqlite';
import { KogumaError, minutesBetween, openBoard } from './db.ts';
import {
  epicRow, maybe, num, numOrNull, oneOf, oneOfOrNull, PLACE_KINDS, proposalRow, sessionRow, SESSION_KINDS, TASK_STATES,
  taskRow, text, textOrNull, VERDICTS,
} from './narrow.ts';
import type { Row } from './narrow.ts';
import { run as runSpec } from './spec/engine.ts';
import { loadSpec } from './spec/load.ts';
import type {
  Ctx, EpicRow, EpicStatus, From, Here, N, Place, PlaceKind, ProposalRow, SessionKind, SessionPlace, SessionRow,
  TaskRow, TaskState, Verdict, VerdictObject,
} from './types.ts';

// ---- id ----
const PREFIX = { project: 'p', epic: 'e', task: 't', proposal: 'r', dump: 'd', switch: 's' };
type IdType = keyof typeof PREFIX;

export function fmtId(type: IdType, id: number): string;
export function fmtId(type: IdType, id: number | null | undefined): string | null;
export function fmtId(type: IdType, id: number | null | undefined): string | null { return id == null ? null : PREFIX[type] + id; }

/** 't12'와 '12'를 모두 받는다. */
export function parseId(type: IdType, value: unknown): number {
  const s = String(value ?? '').trim();
  const m = s.match(new RegExp(`^${PREFIX[type]}?(\\d+)$`));
  if (!m) throw new KogumaError('invalid', `${type} id가 아닙니다: ${s || '(빈 값)'}`);
  return Number(m[1]);
}

// ---- 명세 ----
/** 명세(spec/koguma.yaml)의 procedure를 돌린다. 규칙은 명세에 있고, 여기서는 인자를 넘기고 결과에 이름을 붙이기만 한다. */
export function spec(ctx: Pick<Ctx, 'db'> & Partial<Ctx>, name: string, args: Record<string, unknown> = {}): Row | undefined {
  return runSpec(ctx.db, ctx.spec ?? loadSpec(), name, args, ctx) ?? undefined;
}

/** id로 온 값을 명세에 넘길 글로 바꾼다. 수로 읽는 것은 명세의 parse_id가 한다. 주지 않았으면 null이다. */
export function idText(v: unknown): string | null { return v === undefined ? null : String(v ?? ''); }

/** 결과의 모양을 만들려고 미리 읽을 때 쓰는 id. 형식이 틀리면 null이고, 틀렸다는 오류는 명세가 낸다. */
export function idOrNull(type: IdType, v: unknown): number | null { try { return parseId(type, v); } catch { return null; } }

/** 세션 id. 빈 값은 null로 넘긴다. */
export function sessionId(v: unknown): string | null { return v ? String(v) : null; }

/** 옵션 값을 명세에 넘길 글로 바꾼다. 주지 않았으면 null, 값 없이 준 것(true)과 null은 빈 글이다. */
export function given(v: unknown): string | null { return v === undefined ? null : v === null || v === true ? '' : String(v); }

/** 앞뒤 공백을 떼고 길이를 검사한다. required가 아니면 빈 값은 null. 규칙은 명세의 text다. */
export function clean(field: string, value: unknown, opts: { required: true; label?: string }): string;
export function clean(field: string, value: unknown, opts?: { required?: boolean; label?: string }): string | null;
export function clean(field: string, value: unknown, { required = false, label = field }: { required?: boolean; label?: string } = {}): string | null {
  return textOrNull(spec({ db: openBoard() }, 'text', { field, value: given(value), required, label }), 'v');
}

// ---- 설정 ----
export function setting(db: DatabaseSync, key: string): number | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  const value = row === undefined ? undefined : textOrNull(row, 'value');
  return value == null ? null : Number(value);
}

// ---- 조회 ----
export function getTask(db: DatabaseSync, id: number | null): TaskRow {
  const t = maybe(db.prepare('SELECT * FROM task WHERE id = ?').get(id), taskRow);
  if (!t) throw new KogumaError('not_found', `task ${fmtId('task', id)}이(가) 없습니다.`);
  return t;
}
export function getEpic(db: DatabaseSync, id: number | null): EpicRow {
  const e = maybe(db.prepare('SELECT * FROM epic WHERE id = ?').get(id), epicRow);
  if (!e) throw new KogumaError('not_found', `에픽 ${fmtId('epic', id)}이(가) 없습니다.`);
  return e;
}
export function getProposal(db: DatabaseSync, id: number): ProposalRow {
  const r = maybe(db.prepare('SELECT * FROM proposal WHERE id = ?').get(id), proposalRow);
  if (!r) throw new KogumaError('not_found', `제안 ${fmtId('proposal', id)}이(가) 없습니다.`);
  return r;
}
export function getSession(db: DatabaseSync, id: unknown): SessionRow {
  const s = id ? maybe(db.prepare('SELECT * FROM session WHERE id = ?').get(String(id)), sessionRow) : null;
  if (!s) throw new KogumaError('not_found', `세션 ${id || '(빈 값)'}을(를) 보드가 모릅니다.`);
  return s;
}

/** 곳 {kind, epic_id, task_id}을 이름이 붙은 객체로. 화면용 JSON과 판정 객체가 함께 쓴다. */
export function placeInfo(db: DatabaseSync, kind: PlaceKind, epicId: number | null, taskId: number | null): Place;
export function placeInfo(db: DatabaseSync, kind: SessionPlace | null, epicId: number | null, taskId: number | null): Place | null;
export function placeInfo(db: DatabaseSync, kind: SessionPlace | null, epicId: number | null, taskId: number | null): Place | null {
  if (!kind || kind === 'unbound') return null;
  const out: Place = { kind, project: null, epic: null, epic_id: null, task: null, task_id: null };
  const task = taskId ? maybe(db.prepare('SELECT * FROM task WHERE id = ?').get(taskId), taskRow) : null;
  const epic = (task?.epic_id ?? epicId) ? maybe(db.prepare('SELECT * FROM epic WHERE id = ?').get(task?.epic_id ?? epicId), epicRow) : null;
  if (epic) {
    out.epic = epic.title; out.epic_id = fmtId('epic', epic.id);
    out.project = maybe(db.prepare('SELECT name FROM project WHERE id = ?').get(epic.project_id), (r) => text(r, 'name')) ?? null;
  }
  if (task) { out.task = task.title; out.task_id = fmtId('task', task.id); }
  return out;
}

// ---- N (FR-30) ----
export function countN(ctx: Ctx): N {
  const { db } = ctx;
  const one = (sql: string, ...p: string[]) => num(db.prepare(sql).get(...p), 'c');
  const open = one("SELECT COUNT(*) c FROM task WHERE state = 'open'");
  const proposals = one("SELECT COUNT(*) c FROM proposal WHERE state = 'pending'");
  const unassigned = one("SELECT COUNT(*) c FROM proposal WHERE state = 'pending' AND source = 'unassigned'");
  const stale_park = one("SELECT COUNT(*) c FROM task WHERE state = 'park' AND parked_at IS NOT NULL AND parked_at <= ?", staleBefore(ctx));
  return { total: open + proposals + stale_park, open, proposals, unassigned, stale_park };
}

/** 이 시각보다 먼저 내려놓은 task가 "오래 내려놓은 task"다. */
export function staleBefore(ctx: Ctx): string {
  const days = setting(ctx.db, 'park_stale_days') ?? 7;
  return new Date(new Date(ctx.now).getTime() - days * 86400000).toISOString();
}

// ---- 만들기 (P2의 잠금은 여기에만 건다) ----
export function createEpic(
  ctx: Ctx,
  { project, title, done_when, purpose, status }: { project: unknown; title: unknown; done_when: unknown; purpose?: unknown; status?: EpicStatus },
): EpicRow {
  const r = spec(ctx, 'create_epic', { project: given(project), title: given(title), done_when: given(done_when), purpose: given(purpose), status });
  return getEpic(ctx.db, num(r, 'id'));
}

export function createTask(
  ctx: Ctx,
  { epic_id, title, next_step, next_why }: { epic_id: number; title: unknown; next_step?: unknown; next_why?: unknown },
): TaskRow {
  const r = spec(ctx, 'create_task', { epic_id, title: given(title), next_step: given(next_step), next_why: given(next_why) });
  return getTask(ctx.db, num(r, 'id'));
}

export interface ClosedTask { task_id: string; title: string; state_before: TaskState }

/** 닫히지 않은 task. 에픽을 닫으면 함께 버림으로 닫히는 것들이다. */
export function openTasks(db: DatabaseSync, epicId: number | null): ClosedTask[] {
  return db.prepare("SELECT * FROM task WHERE epic_id = ? AND state NOT IN ('done','drop') ORDER BY pos").all(epicId).map(taskRow)
    .map((t) => ({ task_id: fmtId('task', t.id), title: t.title, state_before: t.state }));
}

/** 에픽을 Done이나 버림으로 닫는다. 남은 task를 함께 버림으로 닫고 돌려준다(FR-18). */
export function closeEpic(ctx: Ctx, epicId: number, status: 'done' | 'dropped'): { epic: EpicRow; closed_tasks: ClosedTask[] } {
  const closed_tasks = openTasks(ctx.db, epicId);
  spec(ctx, 'close_epic', { epic_id: epicId, status });
  return { epic: getEpic(ctx.db, epicId), closed_tasks };
}

// ---- 세션 ----
/** 그 task를 작업한 세션 하나와 돌아가는 명령. */
export interface TaskSession {
  host: string | null; here: boolean; session_id: string; kind: SessionKind | null; last_at: string; command: string | null;
}

/**
 * 그 task로 돌아가는 방법. 가장 최근에 그 task를 작업한 세션을 고른다.
 * command는 같은 머신이고 ctx.local(이 머신의 local.db)이 있을 때만 붙는다.
 */
export function returnInfo(ctx: Ctx, taskId: number): TaskSession | null {
  const rows = sessionsOfTask(ctx, taskId);
  return rows.find((r) => r.kind === 'user') ?? rows[0] ?? null;
}

export function sessionsOfTask(ctx: Ctx, taskId: number): TaskSession[] {
  const rows = ctx.db.prepare(
    `SELECT ts.session_id, ts.last_at, s.host, s.kind FROM task_session ts
     LEFT JOIN session s ON s.id = ts.session_id WHERE ts.task_id = ? ORDER BY ts.last_at DESC`,
  ).all(taskId).map((r) => ({
    session_id: text(r, 'session_id'), last_at: text(r, 'last_at'), host: textOrNull(r, 'host'), kind: oneOfOrNull(r, 'kind', SESSION_KINDS),
  }));
  return rows.map((r) => {
    const here = r.host === ctx.host;
    let command = null;
    if (here && ctx.local) {
      const loc = maybe(ctx.local.prepare('SELECT cwd FROM session_local WHERE session_id = ?').get(r.session_id), (l) => ({ cwd: textOrNull(l, 'cwd') }));
      command = loc?.cwd ? `cd '${loc.cwd.replaceAll("'", "'\\''")}' && claude --resume ${r.session_id}` : `claude --resume ${r.session_id}`;
    }
    return { host: r.host ?? null, here, session_id: r.session_id, kind: r.kind ?? null, last_at: r.last_at, command };
  });
}

/**
 * 일하는 중이라 `now`로 남겨 둔 task 가운데 이제 멈춘 것을 뒤늦게 하다 맒으로 바꾼다(명세의 left_task, settle_left).
 * 저장소 층(client.ts)이 op마다 먼저 살핀다: 입력이 없는 동안에도 count와 view가 맞는 값을 내야 하기 때문이다.
 */
export function leftCount(ctx: Ctx): number { return num(spec(ctx, 'left_count'), 'n'); }

export function settleLeft(ctx: Ctx): number { return num(spec(ctx, 'settle_left'), 'n'); }

// ---- 도착 처리 (docs/contract.md 7.3) ----
/** 도착 처리의 결과. verdictObject가 판정 객체로 만든다. */
export interface Arrived {
  verdict: Verdict;
  here?: Here | null;
  from?: From | null;
  switch_id?: string | null;
  needs_reason?: boolean;
}

/**
 * 세션 s가 자기 place에 도착했다. s는 place, epic_id, task_id가 이미 정해진 session 행이다.
 * 돌려주는 것: { verdict, here, from, switch_id, needs_reason }
 */
export function arrive(ctx: Ctx, s: SessionRow, { started = false }: { started?: boolean } = {}): Required<Arrived> {
  return arrived(ctx, s.id, spec(ctx, 'arrive', { sid: s.id, started }));
}

/** 명세의 arrive가 돌려준 값(r)에 이름을 붙인다. arrive를 부르는 다른 procedure의 결과에도 쓴다. */
export function arrived(ctx: Ctx, sid: string | null, r: Row | undefined): Required<Arrived> {
  const { db } = ctx;
  const after = getSession(db, sid);
  const task = after.place === 'task' ? getTask(db, after.task_id) : null;
  const verdict = oneOf(r, 'verdict', VERDICTS);
  const from: From | null = num(r, 'leaving') && (verdict === 'switch' || verdict === 'return') ? {
    ...placeInfo(db, oneOf(r, 'from_kind', PLACE_KINDS), numOrNull(r, 'from_epic_id'), numOrNull(r, 'from_task_id')),
    minutes_ago: minutesBetween(text(r, 'from_since'), ctx.now),
    left_open: !!num(r, 'left_open'),
  } : null;
  return {
    verdict,
    here: hereInfo(db, after, task, oneOfOrNull(r, 'state_before', TASK_STATES)),
    from,
    switch_id: fmtId('switch', numOrNull(r, 'switch_id')),
    needs_reason: !!num(r, 'needs_reason'),
  };
}

function hereInfo(db: DatabaseSync, s: SessionRow, task: TaskRow | null, stateBefore: TaskState | null): Here | null {
  const info = placeInfo(db, s.place, task ? task.epic_id : s.epic_id, task?.id ?? null);
  if (!info) return null;
  return {
    ...info, state_before: stateBefore,
    next_step: task?.next_step ?? null, next_why: task?.next_why ?? null, resume_when: task?.resume_when ?? null,
  };
}

export function touchTaskSession(ctx: Ctx, taskId: number, sessionId: string): void {
  spec(ctx, 'touch_task_session', { task_id: taskId, session_id: sessionId });
}

/** 판정 객체의 공통 부분(docs/contract.md 7.2). */
export function verdictObject(ctx: Ctx, sessionId: string | null, arrived: Arrived): VerdictObject {
  const s = getSession(ctx.db, sessionId);
  return {
    verdict: arrived.verdict,
    session: { id: s.id, kind: s.kind, place: s.place, bound_by: s.bound_by },
    here: arrived.here ?? null,
    from: arrived.from ?? null,
    switch_id: arrived.switch_id ?? null,
    needs_reason: !!arrived.needs_reason,
    n: countN(ctx),
  };
}
