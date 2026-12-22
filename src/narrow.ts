// 실행 때 type을 좁히는 곳. node:sqlite가 돌려주는 행과, JSON이나 hook 입력처럼 모양을 모르는 값을 여기서 검사한다.
// 행은 열마다 type을 확인하고, 모르는 값은 JS의 속성 읽기(o.x, o?.x)와 똑같이 읽는다(null에서는 같은 TypeError).
import type { SQLInputValue, SQLOutputValue } from 'node:sqlite';
import { isArrayBufferView } from 'node:util/types';
import type {
  BoundBy, DumpRow, EpicRow, EpicStatus, ErrorCode, FocusRow, HookSessionRow, PlaceKind, ProjectRow, ProposalKind, ProposalRow,
  ProposalSource, ProposalState, ReasonSource, SessionKind, SessionPlace, SessionRow, SwitchKind, SwitchRow, TaskRow, TaskState,
  ThemeChoice, Verdict,
} from './types.ts';

export type Row = Record<string, SQLOutputValue>;

// ---- 값의 종류 (src/schema.sql의 CHECK) ----
export const EPIC_STATUSES: readonly EpicStatus[] = ['backlog', 'todo', 'doing', 'done', 'dropped'];
export const TASK_STATES: readonly TaskState[] = ['todo', 'now', 'open', 'park', 'done', 'drop'];
export const SESSION_KINDS: readonly SessionKind[] = ['user', 'spawned', 'unrelated', 'tidy'];
export const PLACE_KINDS: readonly PlaceKind[] = ['task', 'unassigned', 'off_board'];
export const SESSION_PLACES: readonly SessionPlace[] = ['unbound', ...PLACE_KINDS];
export const BOUND_BYS: readonly BoundBy[] = ['inferred', 'asked', 'user'];
export const SWITCH_KINDS: readonly SwitchKind[] = ['switch', 'return', 'start'];
export const REASON_SOURCES: readonly ReasonSource[] = ['inferred', 'asked', 'none'];
export const PROPOSAL_KINDS: readonly ProposalKind[] = ['epic', 'task'];
export const PROPOSAL_SOURCES: readonly ProposalSource[] = ['off_board', 'unassigned', 'found', 'dump', 'user'];
export const PROPOSAL_STATES: readonly ProposalState[] = ['pending', 'adopted', 'dumped', 'dropped'];
export const VERDICTS: readonly Verdict[] = ['skip', 'unbound', 'same', 'switch', 'return', 'start'];
/** 명세의 fail이 낼 수 있는 오류 code */
export const ERROR_CODES: readonly ErrorCode[] = ['not_found', 'invalid', 'too_long', 'not_bound', 'not_allowed', 'conflict'];
/** 설정 theme의 값. 설정 op와 보드 화면이 함께 쓰므로 ink와 무관한 여기에 둔다 */
export const THEME_CHOICES: readonly ThemeChoice[] = ['dark', 'light', 'terminal', 'auto'];

/** v가 list 가운데 하나인가. Array.prototype.includes와 같다 */
export function isIn<T extends string>(list: readonly T[], v: unknown): v is T {
  const all: readonly unknown[] = list;
  return all.includes(v);
}

// ---- 열 하나. 행이 없으면(undefined) JS에서 r.col을 읽을 때와 같은 TypeError ----
function cell(r: Row | undefined, col: string): SQLOutputValue | undefined {
  if (r === undefined) throw new TypeError(`Cannot read properties of undefined (reading '${col}')`);
  return r[col];
}
function wrongType(col: string, want: string, v: unknown): TypeError {
  return new TypeError(`${col} 열의 값이 ${want}이(가) 아닙니다: ${v === null ? 'null' : typeof v}`);
}

export function num(r: Row | undefined, col: string): number {
  const v = cell(r, col);
  if (typeof v === 'number') return v;
  throw wrongType(col, 'number', v);
}
export function numOrNull(r: Row | undefined, col: string): number | null {
  const v = cell(r, col);
  if (v === null || typeof v === 'number') return v;
  throw wrongType(col, 'number', v);
}
export function text(r: Row | undefined, col: string): string {
  const v = cell(r, col);
  if (typeof v === 'string') return v;
  throw wrongType(col, 'string', v);
}
export function textOrNull(r: Row | undefined, col: string): string | null {
  const v = cell(r, col);
  if (v === null || typeof v === 'string') return v;
  throw wrongType(col, 'string', v);
}
export function oneOf<T extends string>(r: Row | undefined, col: string, values: readonly T[]): T {
  const v = cell(r, col);
  if (isIn(values, v)) return v;
  throw wrongType(col, values.join('|'), v);
}
export function oneOfOrNull<T extends string>(r: Row | undefined, col: string, values: readonly T[]): T | null {
  const v = cell(r, col);
  if (v === null || isIn(values, v)) return v;
  throw wrongType(col, values.join('|'), v);
}

/** r?.col처럼: 행이 없으면 undefined. */
export function maybe<T>(r: Row | undefined, decode: (r: Row) => T): T | undefined {
  return r === undefined ? undefined : decode(r);
}

// ---- 표의 행. 열의 순서는 src/schema.sql과 같다 ----
export function projectRow(r: Row | undefined): ProjectRow {
  return { id: num(r, 'id'), name: text(r, 'name'), created_at: text(r, 'created_at'), archived_at: textOrNull(r, 'archived_at') };
}
export function epicRow(r: Row | undefined): EpicRow {
  return {
    id: num(r, 'id'), project_id: num(r, 'project_id'), title: text(r, 'title'), done_when: text(r, 'done_when'),
    purpose: textOrNull(r, 'purpose'), status: oneOf(r, 'status', EPIC_STATUSES), split_done: num(r, 'split_done'),
    pos: num(r, 'pos'), created_at: text(r, 'created_at'), closed_at: textOrNull(r, 'closed_at'),
  };
}
export function taskRow(r: Row | undefined): TaskRow {
  return {
    id: num(r, 'id'), epic_id: num(r, 'epic_id'), title: text(r, 'title'), state: oneOf(r, 'state', TASK_STATES), pos: num(r, 'pos'),
    next_step: textOrNull(r, 'next_step'), next_why: textOrNull(r, 'next_why'), next_updated_at: textOrNull(r, 'next_updated_at'),
    prev_next: textOrNull(r, 'prev_next'), resume_when: textOrNull(r, 'resume_when'), left_at: textOrNull(r, 'left_at'),
    parked_at: textOrNull(r, 'parked_at'), receipt: textOrNull(r, 'receipt'), created_at: text(r, 'created_at'),
    closed_at: textOrNull(r, 'closed_at'),
  };
}
export function sessionRow(r: Row | undefined): SessionRow {
  return {
    id: text(r, 'id'), host: text(r, 'host'), kind: oneOf(r, 'kind', SESSION_KINDS), parent_session_id: textOrNull(r, 'parent_session_id'),
    place: oneOf(r, 'place', SESSION_PLACES), epic_id: numOrNull(r, 'epic_id'), task_id: numOrNull(r, 'task_id'),
    bound_by: oneOfOrNull(r, 'bound_by', BOUND_BYS), bind_from_state: textOrNull(r, 'bind_from_state'),
    pending_start: num(r, 'pending_start'), last_input_at: textOrNull(r, 'last_input_at'), responding: num(r, 'responding'),
    last_response_at: textOrNull(r, 'last_response_at'), created_at: text(r, 'created_at'),
  };
}
export function switchRow(r: Row | undefined): SwitchRow {
  return {
    id: num(r, 'id'), at: text(r, 'at'), kind: oneOf(r, 'kind', SWITCH_KINDS),
    from_kind: oneOfOrNull(r, 'from_kind', PLACE_KINDS), from_epic_id: numOrNull(r, 'from_epic_id'),
    from_task_id: numOrNull(r, 'from_task_id'), from_session_id: textOrNull(r, 'from_session_id'),
    to_kind: oneOf(r, 'to_kind', PLACE_KINDS), to_epic_id: numOrNull(r, 'to_epic_id'), to_task_id: numOrNull(r, 'to_task_id'),
    to_session_id: textOrNull(r, 'to_session_id'), reason: textOrNull(r, 'reason'), reason_source: oneOfOrNull(r, 'reason_source', REASON_SOURCES),
  };
}
export function focusRow(r: Row | undefined): FocusRow {
  return {
    id: num(r, 'id'), session_id: text(r, 'session_id'), kind: oneOf(r, 'kind', PLACE_KINDS),
    epic_id: numOrNull(r, 'epic_id'), task_id: numOrNull(r, 'task_id'), since: text(r, 'since'),
  };
}
export function proposalRow(r: Row | undefined): ProposalRow {
  return {
    id: num(r, 'id'), text: text(r, 'text'), kind: oneOf(r, 'kind', PROPOSAL_KINDS), epic_id: numOrNull(r, 'epic_id'),
    source: oneOf(r, 'source', PROPOSAL_SOURCES), session_id: textOrNull(r, 'session_id'), state: oneOf(r, 'state', PROPOSAL_STATES),
    adopted_ref: textOrNull(r, 'adopted_ref'), created_at: text(r, 'created_at'), closed_at: textOrNull(r, 'closed_at'),
  };
}
export function dumpRow(r: Row | undefined): DumpRow {
  return { id: num(r, 'id'), text: text(r, 'text'), created_at: text(r, 'created_at'), last_asked_at: textOrNull(r, 'last_asked_at') };
}
/** INTEGER 열이지만 글자도 들어 있을 수 있는 값(SQLite는 수로 바꿀 수 없는 글자를 그대로 둔다). */
function intOrText(r: Row | undefined, col: string): number | string {
  const v = cell(r, col);
  if (typeof v === 'number' || typeof v === 'string') return v;
  throw wrongType(col, 'number|string', v);
}
function intOrTextOrNull(r: Row | undefined, col: string): number | string | null {
  const v = cell(r, col);
  if (v === null || typeof v === 'number' || typeof v === 'string') return v;
  throw wrongType(col, 'number|string', v);
}
export function hookSessionRow(r: Row | undefined): HookSessionRow {
  return {
    session_id: text(r, 'session_id'), pid: intOrTextOrNull(r, 'pid'), spawned: intOrTextOrNull(r, 'spawned'),
    parent_session_id: textOrNull(r, 'parent_session_id'), board_sent: intOrText(r, 'board_sent'), last_message: textOrNull(r, 'last_message'),
    summarized_for: textOrNull(r, 'summarized_for'), end_reason: textOrNull(r, 'end_reason'), updated_at: text(r, 'updated_at'),
  };
}

// ---- 모양을 모르는 값(JSON, hook 입력, 잡은 예외) ----
/** JS의 o[key]와 같다. null과 undefined에서는 JS와 같은 TypeError를 낸다. */
export function get(o: unknown, key: string): unknown {
  if (o === null || o === undefined) throw new TypeError(`Cannot read properties of ${o} (reading '${key}')`);
  return Reflect.get(Object(o), key);
}
/** JS의 o?.[key]와 같다. */
export function getOpt(o: unknown, key: string): unknown {
  return o === null || o === undefined ? undefined : get(o, key);
}
export function isArray(v: unknown): v is unknown[] {
  return Array.isArray(v);
}
/** Object.keys, Object.entries에 넘길 값. null과 undefined에서는 그 함수들과 같은 TypeError를 낸다. */
export function obj(v: unknown): {} {
  if (v === null || v === undefined) throw new TypeError('Cannot convert undefined or null to object');
  return v;
}
export function entries(v: unknown): [string, unknown][] {
  return Object.entries(obj(v));
}
/**
 * for...of에 넘길 JSON 값. JSON 값 가운데 배열과 문자열만 iterable이다.
 * 아니면 V8이 `for (const x of a ?? [])`에서 내는 것과 같은 TypeError를 낸다.
 */
export function iterable(v: unknown): Iterable<unknown> {
  if (isArray(v) || typeof v === 'string') return v;
  const what = typeof v === 'object' || typeof v === 'function' ? 'object' : `${typeof v} ${String(v)}`;
  throw new TypeError(`${what} is not iterable (cannot read property Symbol(Symbol.iterator))`);
}

/**
 * 밖에서 온 값을 SQL 인자로. node:sqlite가 받는 값(null, 수, 문자열, Uint8Array 같은 binary)만 통과시키고,
 * 받지 않는 값(boolean, 객체, undefined)에는 node:sqlite가 내던 것과 같은 오류를 낸다.
 */
export function sqlValues(...values: unknown[]): SQLInputValue[] {
  return values.map((v, i) => {
    if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint' || isArrayBufferView(v)) return v;
    throw Object.assign(new TypeError(`Provided value cannot be bound to SQLite parameter ${i + 1}.`), { code: 'ERR_INVALID_ARG_TYPE' });
  });
}
