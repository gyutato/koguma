// 여러 op가 함께 쓰는 규칙. 기준: docs/contract.md 3절, 7.3절, 제안서 "데이터 구조" 탭.
// 에픽과 task를 만드는 코드, N을 세는 코드는 여기 한 곳에만 둔다(NFR-16).
import type { DatabaseSync } from 'node:sqlite';
import { KogumaError, minutesBetween } from './db.ts';
import {
  epicRow, focusRow, maybe, num, oneOfOrNull, projectRow, proposalRow, sessionRow, SESSION_KINDS, taskRow, text, textOrNull,
} from './narrow.ts';
import type {
  Ctx, EpicRow, EpicStatus, From, Here, N, Place, PlaceKind, ProjectRow, ProposalRow, SessionKind, SessionPlace, SessionRow,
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

// ---- 글자 수 제한 (NFR-05) ----
export const LIMITS: Record<string, number> = {
  title: 60, name: 60,
  done_when: 80, next_step: 80, resume_when: 80, text: 80,
  next_why: 60, reason: 60,
  purpose: 160,
};

/** 앞뒤 공백을 떼고 길이를 검사한다. required가 아니면 빈 값은 null. */
export function clean(field: string, value: unknown, opts: { required: true; label?: string }): string;
export function clean(field: string, value: unknown, opts?: { required?: boolean; label?: string }): string | null;
export function clean(field: string, value: unknown, { required = false, label = field }: { required?: boolean; label?: string } = {}): string | null {
  const s = value == null || value === true ? '' : String(value).trim();
  if (!s) {
    if (required) throw new KogumaError('invalid', `${label}이(가) 필요합니다.`);
    return null;
  }
  const max = LIMITS[field];
  if (max && [...s].length > max) throw new KogumaError('too_long', `${label}은(는) ${max}자까지입니다 (지금 ${[...s].length}자).`);
  return s;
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
export function ensureProject(ctx: Ctx, name: unknown): ProjectRow {
  const n = clean('name', name, { required: true, label: '프로젝트 이름' });
  const found = maybe(ctx.db.prepare('SELECT * FROM project WHERE name = ?').get(n), projectRow);
  if (found) return found;
  const r = ctx.db.prepare('INSERT INTO project (name, created_at) VALUES (?, ?)').run(n, ctx.now);
  return projectRow(ctx.db.prepare('SELECT * FROM project WHERE id = ?').get(Number(r.lastInsertRowid)));
}

export function nextPos(db: DatabaseSync, table: string, where: string, param: number): number {
  return num(db.prepare(`SELECT COALESCE(MAX(pos), 0) + 1 p FROM ${table} WHERE ${where} = ?`).get(param), 'p');
}

export function createEpic(
  ctx: Ctx,
  { project, title, done_when, purpose, status = 'todo' }: { project: unknown; title: unknown; done_when: unknown; purpose?: unknown; status?: EpicStatus },
): EpicRow {
  if (!['backlog', 'todo', 'doing'].includes(status)) throw new KogumaError('invalid', 'status는 backlog, todo 중 하나입니다.');
  const p = ensureProject(ctx, project);
  const t = clean('title', title, { required: true, label: '에픽 제목' });
  const dw = clean('done_when', done_when, { required: true, label: '끝의 조건' });   // FR-14
  const pu = clean('purpose', purpose);
  const r = ctx.db.prepare(
    'INSERT INTO epic (project_id, title, done_when, purpose, status, pos, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(p.id, t, dw, pu, status, nextPos(ctx.db, 'epic', 'project_id', p.id), ctx.now);
  return getEpic(ctx.db, Number(r.lastInsertRowid));
}

export function createTask(
  ctx: Ctx,
  { epic_id, title, next_step, next_why }: { epic_id: number; title: unknown; next_step?: unknown; next_why?: unknown },
): TaskRow {
  const e = getEpic(ctx.db, epic_id);
  if (['done', 'dropped'].includes(e.status)) throw new KogumaError('not_allowed', '닫힌 에픽에는 task를 만들 수 없습니다.');
  const t = clean('title', title, { required: true, label: 'task 제목' });
  const ns = clean('next_step', next_step, { label: '다음 행동' });
  const nw = clean('next_why', next_why, { label: '이유' });
  const r = ctx.db.prepare(
    'INSERT INTO task (epic_id, title, pos, next_step, next_why, next_updated_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(e.id, t, nextPos(ctx.db, 'task', 'epic_id', e.id), ns, nw, ns ? ctx.now : null, ctx.now);
  return getTask(ctx.db, Number(r.lastInsertRowid));
}

/** 다음 행동을 덮어쓴다. 직전 값 하나를 prev_next에 둔다(FR-04, FR-58). */
export function setNext(ctx: Ctx, taskId: number, next_step: unknown, next_why: unknown): TaskRow {
  const t = getTask(ctx.db, taskId);
  const ns = clean('next_step', next_step, { required: true, label: '다음 행동' });
  const nw = clean('next_why', next_why, { label: '이유' });
  const prev = t.next_step ? JSON.stringify({ next_step: t.next_step, next_why: t.next_why }) : t.prev_next;
  ctx.db.prepare('UPDATE task SET next_step = ?, next_why = ?, next_updated_at = ?, prev_next = ? WHERE id = ?')
    .run(ns, nw, ctx.now, prev, t.id);
  return getTask(ctx.db, t.id);
}

/** task에 연결된 세션의 연결을 푼다(버림, 삭제). 다음 입력 때 다시 고른다. */
export function unbindSessionsOfTask(db: DatabaseSync, taskId: number): void {
  db.prepare("UPDATE session SET place = 'unbound', task_id = NULL, epic_id = NULL, bound_by = NULL, bind_from_state = NULL WHERE task_id = ? AND kind = 'user'").run(taskId);
  db.prepare("UPDATE session SET task_id = NULL, epic_id = NULL WHERE task_id = ? AND kind <> 'user'").run(taskId);
  db.prepare('DELETE FROM focus WHERE task_id = ?').run(taskId);
}

export interface ClosedTask { task_id: string; title: string; state_before: TaskState }

/** 에픽을 Done이나 버림으로 닫는다. 남은 task를 함께 버림으로 닫고 돌려준다(FR-18). */
export function closeEpic(ctx: Ctx, epicId: number, status: 'done' | 'dropped'): { epic: EpicRow; closed_tasks: ClosedTask[] } {
  if (!['done', 'dropped'].includes(status)) throw new KogumaError('invalid', 'done 또는 dropped만 됩니다.');
  const e = getEpic(ctx.db, epicId);
  const rest = ctx.db.prepare("SELECT * FROM task WHERE epic_id = ? AND state NOT IN ('done','drop') ORDER BY pos").all(e.id).map(taskRow);
  for (const t of rest) {
    ctx.db.prepare("UPDATE task SET state = 'drop', closed_at = ? WHERE id = ?").run(ctx.now, t.id);
    unbindSessionsOfTask(ctx.db, t.id);
  }
  ctx.db.prepare("UPDATE session SET place = 'unbound', epic_id = NULL, bound_by = NULL WHERE epic_id = ? AND place = 'unassigned'").run(e.id);
  ctx.db.prepare("DELETE FROM focus WHERE epic_id = ? AND kind = 'unassigned'").run(e.id);
  ctx.db.prepare('UPDATE epic SET status = ?, closed_at = ? WHERE id = ?').run(status, ctx.now, e.id);
  return { epic: getEpic(ctx.db, e.id), closed_tasks: rest.map((t) => ({ task_id: fmtId('task', t.id), title: t.title, state_before: t.state })) };
}

/** 다 쪼갠 에픽의 task가 전부 닫혔는가(FR-17). */
export function epicAllClosed(db: DatabaseSync, epicId: number): boolean {
  const e = getEpic(db, epicId);
  if (!e.split_done) return false;
  const left = num(db.prepare("SELECT COUNT(*) c FROM task WHERE epic_id = ? AND state NOT IN ('done','drop')").get(e.id), 'c');
  const done = num(db.prepare("SELECT COUNT(*) c FROM task WHERE epic_id = ? AND state = 'done'").get(e.id), 'c');
  return left === 0 && done > 0;
}

// ---- 세션 ----
/** 일하는 중인 세션: agent가 응답을 만드는 중이거나 응답을 마친 지 wait_grace_min 안. */
export function isWorking(ctx: Ctx, s: SessionRow): boolean {
  // 응답 끝 hook을 놓치면 responding이 1로 남는다. 마지막 입력에서 두 시간이 지났으면 믿지 않는다
  if (s.responding && s.last_input_at && minutesBetween(s.last_input_at, ctx.now) < 120) return true;
  if (!s.last_response_at) return false;
  return minutesBetween(s.last_response_at, ctx.now) < (setting(ctx.db, 'wait_grace_min') ?? 10);
}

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
 * 일하는 중이라 `now`로 남겨 둔 task를 뒤늦게 하다 맒으로 바꾼다.
 * FOCUS가 아닌 `now` task 가운데, 연결된 세션이 하나도 일하는 중이 아닌 것이 대상이다.
 * 떠난 시각은 그 세션들이 마지막으로 응답을 마친 때다. 저장소 층(client.js)이 op마다 먼저 살핀다:
 * 입력이 없는 동안에도 count와 view가 맞는 값을 내야 하기 때문이다.
 */
export function leftTasks(ctx: Ctx): { id: number; at: string }[] {
  const { db } = ctx;
  const focus = maybe(db.prepare('SELECT * FROM focus WHERE id = 1').get(), focusRow);
  const focusTask = focus?.kind === 'task' ? focus.task_id : null;
  const out = [];
  for (const t of db.prepare("SELECT id FROM task WHERE state = 'now'").all().map((r) => ({ id: num(r, 'id') }))) {
    if (t.id === focusTask) continue;
    const ss = db.prepare("SELECT * FROM session WHERE task_id = ? AND place = 'task'").all(t.id).map(sessionRow);
    if (ss.some((o) => isWorking(ctx, o))) continue;
    out.push({ id: t.id, at: ss.map((o) => o.last_response_at ?? o.last_input_at).filter(Boolean).sort().pop() ?? ctx.now });
  }
  return out;
}

export function settleLeft(ctx: Ctx): number {
  const left = leftTasks(ctx);
  for (const t of left) ctx.db.prepare("UPDATE task SET state = 'open', left_at = ? WHERE id = ?").run(t.at, t.id);
  return left.length;
}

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
  const { db } = ctx;
  if (s.place === 'unbound') throw new KogumaError('not_bound', '연결되지 않은 세션은 도착 처리를 하지 않습니다.');
  started = started || !!s.pending_start;
  const focus = maybe(db.prepare('SELECT * FROM focus WHERE id = 1').get(), focusRow) ?? null;
  // task는 task로, task 미정은 세션과 에픽으로, 보드 밖은 세션으로 비교한다
  const same = !!focus && focus.kind === s.place && (
    s.place === 'task' ? focus.task_id === s.task_id
      : s.place === 'unassigned' ? focus.session_id === s.id && focus.epic_id === s.epic_id
        : focus.session_id === s.id);

  const task = s.place === 'task' ? getTask(db, s.task_id) : null;
  const stateBefore = task?.state ?? null;

  // 같은 곳을 끊김 없이 이어 감
  if (same && !started && (!task || stateBefore === 'now')) {
    db.prepare('UPDATE focus SET session_id = ? WHERE id = 1').run(s.id);
    if (task) touchTaskSession(ctx, task.id, s.id);
    return { verdict: 'same', here: hereInfo(db, s, task, stateBefore), from: null, switch_id: null, needs_reason: false };
  }

  // 떠나온 쪽
  let from: From | null = null;
  if (focus && !same && !started) {
    const fromSession = maybe(db.prepare('SELECT * FROM session WHERE id = ?').get(focus.session_id), sessionRow);
    from = {
      ...placeInfo(db, focus.kind, focus.epic_id, focus.task_id),
      minutes_ago: minutesBetween(fromSession?.last_input_at ?? focus.since, ctx.now),
      left_open: false,
    };
    if (focus.kind === 'task') {
      const ft = maybe(db.prepare('SELECT * FROM task WHERE id = ?').get(focus.task_id), taskRow);
      if (ft && ft.state === 'now') {
        const others = db.prepare("SELECT * FROM session WHERE task_id = ? AND place = 'task' AND id <> ?").all(ft.id, s.id).map(sessionRow);
        if (!others.some((o) => isWorking(ctx, o))) {
          db.prepare("UPDATE task SET state = 'open', left_at = ? WHERE id = ?").run(ctx.now, ft.id);
          from.left_open = true;
        }
      }
    }
  }

  // 도착한 쪽
  const epicId = task ? task.epic_id : s.epic_id;
  if (task) {
    db.prepare("UPDATE task SET state = 'now', left_at = NULL, parked_at = NULL, closed_at = NULL WHERE id = ?").run(task.id);
    touchTaskSession(ctx, task.id, s.id);
  }
  if (epicId) db.prepare("UPDATE epic SET status = 'doing', closed_at = NULL WHERE id = ? AND status <> 'doing'").run(epicId);
  db.prepare('UPDATE session SET bind_from_state = ?, pending_start = 0, epic_id = ? WHERE id = ?').run(stateBefore, epicId ?? null, s.id);

  // 전환의 종류
  let verdict: Verdict;
  if (started) verdict = 'start';
  else if (stateBefore === 'open' || stateBefore === 'park') verdict = 'return';
  else verdict = focus && !same ? 'switch' : 'same';

  let switchId = null;
  const record = started || (focus && !same);
  if (record) {
    const r = db.prepare(
      `INSERT INTO switch (at, kind, from_kind, from_epic_id, from_task_id, from_session_id, to_kind, to_epic_id, to_task_id, to_session_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(ctx.now, verdict === 'same' ? 'switch' : verdict,
      started ? null : focus?.kind ?? null, started ? null : focus?.epic_id ?? null, started ? null : focus?.task_id ?? null, started ? null : focus?.session_id ?? null,
      s.place, epicId ?? null, task?.id ?? null, s.id);
    switchId = Number(r.lastInsertRowid);
    const keep = setting(db, 'trail_keep') ?? 50;
    db.prepare('DELETE FROM switch WHERE id NOT IN (SELECT id FROM switch ORDER BY id DESC LIMIT ?)').run(keep);
  }

  db.prepare(
    `INSERT INTO focus (id, session_id, kind, epic_id, task_id, since) VALUES (1, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET session_id = excluded.session_id, kind = excluded.kind,
       epic_id = excluded.epic_id, task_id = excluded.task_id, since = excluded.since`,
  ).run(s.id, s.place, epicId ?? null, task?.id ?? null, ctx.now);

  return {
    verdict,
    here: hereInfo(db, s, task ? getTask(db, task.id) : null, stateBefore),
    from: verdict === 'switch' || verdict === 'return' ? from : null,
    switch_id: fmtId('switch', switchId),
    // 보드 밖으로 온 것은 되묻기가 먼저다. 사유를 따로 묻지 않는다(NFR-02: 한 번에 하나만)
    needs_reason: verdict === 'switch' && !!from && s.place !== 'off_board',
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
  ctx.db.prepare(
    `INSERT INTO task_session (task_id, session_id, first_at, last_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(task_id, session_id) DO UPDATE SET last_at = excluded.last_at`,
  ).run(taskId, sessionId, ctx.now, ctx.now);
}

/** 판정 객체의 공통 부분(docs/contract.md 7.2). */
export function verdictObject(ctx: Ctx, sessionId: string, arrived: Arrived): VerdictObject {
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
