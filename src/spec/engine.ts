// 명세 실행기. 틀의 낱말(when, let, sql, move, call, fail, return)만 안다. 그 의미는 spec/koguma.yaml 머리에 적혀 있다.
// 여기에는 테이블 이름, 상태 이름, op 이름을 적지 않는다.
import type { DatabaseSync, SQLInputValue, SQLOutputValue, StatementSync } from 'node:sqlite';
import { KogumaError } from '../db.ts';
import type { ErrorCode } from '../types.ts';

// ---- 명세의 모양. load.ts가 읽을 때 검사한다 ----
/** step 하나. 낱말(let, sql, move, call, fail, return)은 하나만 있다. 값은 to와 from, 이름을 빼면 SQL 식이다 */
export interface Step {
  when?: string;
  let?: Record<string, string>;
  sql?: string; enum?: string[]; init?: Record<string, string>;
  move?: string; from?: string[]; to?: string | null; where?: string; set?: Record<string, string>;
  call?: string; args?: Record<string, string>; as?: string;
  fail?: ErrorCode; message?: string;
  return?: Record<string, string>;
}
export interface Procedure { params?: string[]; steps: Step[] }
/** 부르는 쪽의 선언. 실행기는 읽지 않는다. 의미는 명세의 머리에 있다 */
export interface OpDecl { does: string; runs: string[]; forms: string[]; outside: boolean }
export interface PortDecl { in: string[]; out: string[]; adapter: string; text?: { of: string; export: string; with: unknown[] } }
export interface TriggerDecl {
  actor: string; entry: string[]; direct: boolean;
  input: unknown[]; env: Record<string, string>; answer?: string; by?: string; does?: string;
}
export interface FlowStep {
  if?: string;
  port?: string; op?: string; run?: string; start?: string;
  choice?: string; source?: string[]; roles?: string[]; options?: string[];
  condition?: string; seen_by?: string[]; holds?: string; given?: Record<string, string>; store?: string;
}
/** 세션의 성격마다 스스로 부를 수 있는 명령(role.ts). 의미는 명세의 머리에 있다 */
export interface Role { name: string; asked: boolean; may: string[] }
export interface Roles { column: string; env: string; self: string; kinds: Record<string, Role> }
/** 표본이나 scenario의 한 걸음: 시계를 after분 밀고, op를 부르거나(op) 출발점을 일으킨다(on). 둘 다 없으면 시계만 민다 */
export interface Move { after: number; op?: string; by?: string; as?: string; on?: string; with?: Record<string, string> }
export interface Sample { bindings: Record<string, string[]>; steps: Move[] }
export interface Scenario { title: string; steps: Move[] }
/** simulator의 화면 설정 */
export interface SimDecl { session: string; fresh: string; tables: string[]; values: Record<string, string>; result: string[] }
/** 알고 둔 맹점. gaps는 맹점의 종류(check.ts의 Gap.id)마다 그 줄에 나오는 이름들이다 */
export interface Known { why: string; gaps: Record<string, string[]> }
export interface Spec {
  views?: Record<string, string>; procedures?: Record<string, Procedure>;
  ops?: Record<string, OpDecl>; ports?: Record<string, PortDecl>; triggers?: Record<string, TriggerDecl>; roles?: Roles; flows?: Record<string, FlowStep[]>;
  config?: { table: string; key: string; value: string }; sample?: Sample; sim?: SimDecl; known?: Known[];
}

/** 이름에 묶인 값과 돌려주는 값. */
export type Values = Record<string, SQLOutputValue>;

/** procedure를 부르는 쪽이 넘기는 것. */
export interface Env {
  now?: string; host?: string;
  /** 있으면 여기 적힌 procedure만 부를 수 있다. 그 안에서 call로 이어지는 것은 묻지 않는다 */
  runs?: readonly string[];
  /** 검사용. procedure에 들어갈 때(step 0)와 step을 하기 직전에(when이 참일 때만) 부른다. val은 그 자리에서 식의 값을 낸다 */
  trace?: (at: { proc: string; step: number; top: boolean }, val: (expr: string) => SQLOutputValue) => void;
}

/** 명세에 적히지 않은 것을 부르려 했다. 사용자의 잘못이 아니라 코드와 명세가 어긋난 것이다. */
export class SpecError extends Error {}

function norm(v: unknown): SQLOutputValue {
  if (v === undefined || v === null) return null;
  if (v === true) return 1;
  if (v === false) return 0;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'number' || typeof v === 'string') return v;
  throw new TypeError(`명세에 넘길 수 없는 값입니다: ${typeof v}`);
}

/** 부르는 쪽(JavaScript)의 값을 SQLite의 값으로. 정수는 INTEGER, 그 밖의 수는 REAL이다. */
function input(v: unknown): SQLOutputValue {
  const x = norm(v);
  return typeof x === 'number' && Number.isSafeInteger(x) ? BigInt(x) : x;
}

const mapValues = <A, B>(o: Record<string, A>, f: (v: A) => B): Record<string, B> => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, f(v)]));

const ready = new WeakMap<DatabaseSync, Map<string, StatementSync>>();   // db -> Map(sql -> statement)

/** 이 연결에 env와 views를 만들어 둔다. */
function statements(db: DatabaseSync, spec: Spec): Map<string, StatementSync> {
  const found = ready.get(db);
  if (found) return found;
  db.exec('CREATE TEMP TABLE IF NOT EXISTS env (now TEXT, host TEXT); DELETE FROM env; INSERT INTO env VALUES (NULL, NULL);');
  for (const [name, sql] of Object.entries(spec.views ?? {})) db.exec(`DROP VIEW IF EXISTS temp.${name}; CREATE TEMP VIEW ${name} AS ${sql}`);
  const cache = new Map<string, StatementSync>();
  ready.set(db, cache);
  return cache;
}

/** 문 하나를 준비한다. SQLite는 첫 문만 준비하고 나머지를 말없이 버리므로, 둘째 문이 있으면 거절한다. 검사(check.ts)도 이것으로 준비한다. */
export function prepareOne(db: DatabaseSync, sql: string): StatementSync {
  const s = db.prepare(sql), left = sql.slice(sql.indexOf(s.sourceSQL) + s.sourceSQL.length);
  if (left.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, '').replace(/[\s;]+/g, '')) throw new SpecError(`한 step에는 SQL 문을 하나만 적습니다: ${left.trim()}`);
  return s;
}

/** 이 procedure가 돌려줄 수 있는 이름 전부. call의 as가 묶는 이름이고, 묶이지 않은 이름을 찾을 때(check.ts)도 같은 것을 쓴다. */
export const returnNames = (def: Procedure | undefined): string[] => [...new Set((def?.steps ?? []).flatMap((s) => Object.keys(s.return ?? {})))];

/** move step이 실행할 UPDATE 문. 검사(check.ts)도 같은 것을 쓴다. */
export function moveSql(step: Step & { move: string }): string {
  const [table, column] = step.move.split('.');
  const lit = (v: string | null | undefined) => (v == null ? 'NULL' : `'${v.replaceAll("'", "''")}'`);
  const set = [`${column} = ${lit(step.to)}`, ...Object.entries(step.set ?? {}).map(([k, e]) => `${k} = ${e}`)];
  const where = [...(step.from ? [`${column} IN (${step.from.map(lit).join(', ')})`] : []), ...(step.where ? [`(${step.where})`] : [])];
  return `UPDATE ${table} SET ${set.join(', ')}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`;
}

/** SQL 안의 :이름. 묶을 값을 고를 때와 묶이지 않은 이름을 찾을 때(check.ts) 같은 것을 쓴다. */
export const names = (sql: string): string[] => [...sql.matchAll(/:([A-Za-z_]\w*)/g)].map(([, k = '']) => k);

export const exprSql = (expr: string): string => `SELECT (${expr.trim()}) AS v`;

/** 이 연결에서 읽기만 한다. views와 env, :now를 쓸 수 있다. */
export function ask(db: DatabaseSync, spec: Spec, sql: string, env: Env, given: Values = {}): Values[] {
  statements(db, spec);
  db.prepare('UPDATE env SET now = ?, host = ?').run(env.now ?? null, env.host ?? null);
  const p: Values = { ...given, now: env.now ?? null };
  return db.prepare(sql).all(Object.fromEntries(names(sql).map((k) => [k, p[k] ?? null])));
}

/**
 * procedure 하나를 돌린다. transaction은 부른 쪽이 연다.
 * 돌려주는 것: return step의 값들, return이 없으면 null.
 */
export function run(db: DatabaseSync, spec: Spec, name: string, args: Record<string, unknown> = {}, env: Env = {}): Values | null {
  if (env.runs && !env.runs.includes(name)) throw new SpecError(`명세의 runs에 없는 procedure를 불렀습니다: ${name}`);
  const cache = statements(db, spec);
  db.prepare('UPDATE env SET now = ?, host = ?').run(env.now ?? null, env.host ?? null);
  const stmt = (sql: string): StatementSync => {
    let s = cache.get(sql);
    // 값을 INTEGER와 REAL을 가른 채로 읽는다. 다시 묶어도 SQLite에서 나온 type 그대로다
    if (!s) { s = prepareOne(db, sql); s.setAllowUnknownNamedParameters(true); s.setReadBigInts(true); cache.set(sql, s); }
    return s;
  };
  const proc = (n: string, given: Values, top: boolean): Values | null => {
    const def = spec.procedures?.[n];
    if (!def) throw new Error(`명세에 없는 procedure: ${n}`);
    const p: Values = { now: env.now ?? null };
    for (const k of def.params ?? []) p[k] = given[k] ?? null;
    // 이름 붙인 parameter는 쓰이는 것만 넘겨야 하므로 문마다 걸러 넘긴다
    const bind = (sql: string): Record<string, SQLInputValue> =>
      Object.fromEntries(names(sql).map((k) => [k, p[k] ?? null]));
    const val = (expr: string): SQLOutputValue => { const sql = exprSql(expr); return stmt(sql).get(bind(sql))?.['v'] ?? null; };
    const seen = (expr: string) => norm(val(expr));
    env.trace?.({ proc: n, step: 0, top }, seen);
    for (const [i, s] of def.steps.entries()) {
      if (s.when !== undefined) {
        const w = val(s.when);
        // 글의 참 거짓은 SQLite와 JavaScript가 다르다. 어느 쪽인지 고르지 않고 거절한다
        if (w !== null && typeof w !== 'number' && typeof w !== 'bigint') throw new SpecError(`${n} step ${i + 1}: when의 값이 수도 NULL도 아닙니다: ${String(w)}`);
        if (!w) continue;
      }
      env.trace?.({ proc: n, step: i + 1, top }, seen);
      if (s.fail) throw new KogumaError(s.fail, s.message === undefined ? s.fail : String(norm(val(s.message))));
      if (s.let) Object.assign(p, mapValues(s.let, val));
      if (s.sql) stmt(s.sql).run(bind(s.sql));
      if (s.move) { const sql = moveSql({ ...s, move: s.move }); stmt(sql).run(bind(sql)); }
      if (s.call) {
        const r = proc(s.call, mapValues(s.args ?? {}, val), false);
        // 돌려주지 않은 이름은 NULL이다. 같은 as로 앞서 부른 것의 값이 남지 않는다
        if (s.as) for (const k of returnNames(spec.procedures?.[s.call])) p[`${s.as}_${k}`] = r?.[k] ?? null;
      }
      if (s.return) return mapValues(s.return, val);
    }
    return null;
  };
  const out = proc(name, mapValues(args, input), true);
  return out && mapValues(out, norm);
}
