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
  sql?: string; enum?: string[];
  move?: string; from?: string[]; to?: string | null; where?: string; set?: Record<string, string>;
  call?: string; args?: Record<string, string>; as?: string;
  fail?: ErrorCode; message?: string;
  return?: Record<string, string>;
}
export interface Procedure { params?: string[]; steps: Step[] }
export interface Spec { views?: Record<string, string>; procedures?: Record<string, Procedure> }

/** 이름에 묶인 값과 돌려주는 값. */
export type Values = Record<string, SQLOutputValue>;

function norm(v: unknown): SQLOutputValue {
  if (v === undefined || v === null) return null;
  if (v === true) return 1;
  if (v === false) return 0;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'number' || typeof v === 'string') return v;
  throw new TypeError(`명세에 넘길 수 없는 값입니다: ${typeof v}`);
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

/** move step이 실행할 UPDATE 문. 검사(check.ts)도 같은 것을 쓴다. */
export function moveSql(step: Step & { move: string }): string {
  const [table, column] = step.move.split('.');
  const lit = (v: string | null | undefined) => (v == null ? 'NULL' : `'${v.replaceAll("'", "''")}'`);
  const set = [`${column} = ${lit(step.to)}`, ...Object.entries(step.set ?? {}).map(([k, e]) => `${k} = ${e}`)];
  const where = [...(step.from ? [`${column} IN (${step.from.map(lit).join(', ')})`] : []), ...(step.where ? [`(${step.where})`] : [])];
  return `UPDATE ${table} SET ${set.join(', ')}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`;
}

export const exprSql = (expr: string): string => `SELECT (${expr.trim()}) AS v`;

/**
 * procedure 하나를 돌린다. env = { now, host }. transaction은 부른 쪽이 연다.
 * 돌려주는 것: return step의 값들, return이 없으면 null.
 */
export function run(db: DatabaseSync, spec: Spec, name: string, args: Record<string, unknown> = {}, env: { now?: string; host?: string } = {}): Values | null {
  const cache = statements(db, spec);
  db.prepare('UPDATE env SET now = ?, host = ?').run(env.now ?? null, env.host ?? null);
  const stmt = (sql: string): StatementSync => {
    let s = cache.get(sql);
    if (!s) { s = db.prepare(sql); s.setAllowUnknownNamedParameters(true); cache.set(sql, s); }
    return s;
  };
  const proc = (n: string, given: Record<string, unknown>): Values | null => {
    const def = spec.procedures?.[n];
    if (!def) throw new Error(`명세에 없는 procedure: ${n}`);
    const p: Values = { now: env.now ?? null };
    for (const k of def.params ?? []) p[k] = norm(given[k]);
    // 이름 붙인 parameter는 쓰이는 것만 넘겨야 하므로 문마다 걸러 넘긴다
    // 정수는 INTEGER로 넘긴다. number 그대로 넘기면 REAL이 되어 글에 이어 붙일 때 '3.0'이 된다
    const sqlValue = (v: SQLOutputValue | undefined): SQLInputValue => (typeof v === 'number' && Number.isSafeInteger(v) ? BigInt(v) : v ?? null);
    const bind = (sql: string): Record<string, SQLInputValue> =>
      Object.fromEntries([...sql.matchAll(/:([A-Za-z_]\w*)/g)].map(([, k = '']) => [k, sqlValue(p[k])]));
    const val = (expr: string): SQLOutputValue => { const sql = exprSql(expr); return norm(stmt(sql).get(bind(sql))?.['v']); };
    for (const s of def.steps) {
      if (s.when !== undefined && !val(s.when)) continue;
      if (s.fail) throw new KogumaError(s.fail, s.message === undefined ? s.fail : String(val(s.message)));
      if (s.let) Object.assign(p, mapValues(s.let, val));
      if (s.sql) stmt(s.sql).run(bind(s.sql));
      if (s.move) { const sql = moveSql({ ...s, move: s.move }); stmt(sql).run(bind(sql)); }
      if (s.call) {
        const r = proc(s.call, mapValues(s.args ?? {}, val));
        if (s.as && r) for (const [k, v] of Object.entries(r)) p[`${s.as}_${k}`] = v;
      }
      if (s.return) return mapValues(s.return, val);
    }
    return null;
  };
  return proc(name, args);
}
