// 표본 실행: 메모리 DB에 명세의 sample을 돌려 놓고, op를 불러 무엇이 도는지 본다. 실제 저장소는 열지 않는다.
// SQL이 JS에 있는 읽기 op, 식으로 정해지는 enum 값, 설정의 key처럼 문을 준비하는 것만으로는 알 수 없는 것에 쓴다.
// 그래서 여기서 나오는 "없다"는 "이 표본에서는 없었다"다. 있다는 것은 실제로 일어난 것이다.
import { DatabaseSync } from 'node:sqlite';
import type { SQLOutputValue } from 'node:sqlite';
import { opCtx, perform } from '../client.ts';
import { KogumaError, LOCAL_SCHEMA } from '../db.ts';
import type { Args, Ctx, OpDef } from '../types.ts';
import { argsOf, parseLine } from './command.ts';
import type { Command } from './command.ts';
import { SpecError } from './engine.ts';
import type { Spec } from './engine.ts';

export type Registry = Record<string, OpDef>;
const START = Date.UTC(2026, 0, 1);

/** op를 한 번 부르는 동안 본 것. top은 직접 부른 procedure, fired는 돈 step("procedure#번호"), landed는 enum column에 들어간 값("table.column=값"), by는 거기에 넣은 procedure를 붙인 것("table.column=값 procedure"), asked는 op의 코드가 찾아본 옵션 */
export interface Seen { top: Set<string>; fired: Set<string>; landed: Set<string>; by: Set<string>; keys: Set<string>; asked: Set<string>; result: unknown; error: unknown }

export interface Lab {
  /** 표본의 step들을 돌리는 동안 본 것. command는 그 step의 명령 줄이다 */
  steps: { command: Command; seen: Seen }[];
  /** op를 부르고 되돌린다. DB 밖의 파일을 다루는 op(outside)는 부르지 않는다. */
  /** op가 끝나고 되돌리기 전에 after를 부른다. */
  probe(op: string, args: Args, after?: () => void): Seen;
  /** change를 한 DB에서 fn을 돌리고 되돌린다. */
  within<T>(change: string, fn: () => T): T;
  /** init에 적은 값과 실제로 들어간 값이 다른 곳 */
  wrong: Set<string>;
  db: DatabaseSync;
  close(): void;
}

/**
 * nullable은 NULL이 아닌 값이 들어가는지 볼 column들이다. 들어가면 landed에 "table.column"으로 적는다.
 * only가 있으면 표본의 step 가운데 그것이 참인 것만 돌린다. 앞의 것이 빠져 실패하는 step이 있을 수 있다.
 * spy면 설정을 읽는 문이 어느 key의 값을 읽는지 기록한다. 이때 설정을 쓰는 op는 실패한다.
 */
export function openLab(spec: Spec, registry: Registry, schemaSql: string, enumColumns: string[],
  { only, spy = false, nullable = [] }: { only?: (c: Command) => boolean; spy?: boolean; nullable?: string[] } = {}): Lab {
  const bindings = spec.sample?.bindings ?? {}, names = Object.keys(spec.ops ?? {});
  const db = new DatabaseSync(':memory:'), local = new DatabaseSync(':memory:');
  db.exec(schemaSql);
  local.exec(LOCAL_SCHEMA);
  let now = START, seen = blank();
  const wrong = new Set<string>();

  // 실제로 들어간 enum 값은 trigger로 받는다. upsert가 UPDATE로 끝난 것은 INSERT로 세지 않는다
  let want: Map<string, unknown> | null = null, at = '';
  onLanded(db, enumColumns, ({ column, value: v, inserted }) => {
    seen.landed.add(`${column}=${v}`);
    seen.by.add(`${column}=${v} ${at.split(' ')[0]}`);
    if (inserted && want?.has(column) && want.get(column) !== v) wrong.add(`${at}: init의 ${column}는 ${want.get(column)}인데 실제로는 ${v}가 들어갔다`);
  });
  onLanded(db, nullable, ({ column, value: v }) => { if (v !== null) seen.landed.add(column); });
  if (spy && spec.config) {
    const { table, key, value } = spec.config;
    db.function('koguma_spy', (k, v) => { seen.keys.add(String(k)); return v; });
    db.exec(`CREATE TEMP VIEW ${table} AS SELECT ${key}, koguma_spy(${key}, ${value}) AS ${value} FROM main.${table}`);
  }

  const ctx = (): Ctx => ({
    db, now: new Date(now).toISOString(), host: bindings['host']?.[0] ?? '', local, spec,
    trace({ proc, step, top }, val) {
      if (step === 0) { if (top) seen.top.add(proc); return; }
      seen.fired.add(`${proc}#${step}`);
      const init = spec.procedures?.[proc]?.steps[step - 1]?.init;
      at = `${proc} step ${step}`;
      want = init ? new Map(Object.entries(init).map(([c, e]) => [c, val(e)])) : null;
    },
  });
  const watch = (fn: () => unknown): Seen => {
    const mine = seen = blank();
    try { mine.result = fn(); } catch (e) { mine.error = e; }
    want = null;
    return mine;
  };
  // op의 코드가 어느 옵션을 찾아보는지 듣는다. 있고 없고는 상관없다
  const listening = (args: Args): Args => new Proxy(args, { get(o, k, self) { if (typeof k === 'string') seen.asked.add(k); return Reflect.get(o, k, self); } });
  const def = (op: string): OpDef => {
    const d = registry[op];
    if (!d) throw new SpecError(`등록되지 않은 op입니다: ${op}`);
    return d;
  };
  const undo = <T>(fn: () => T): T => {
    for (const d of [db, local]) d.exec('SAVEPOINT probe');
    try { return fn(); } finally { for (const d of [db, local]) d.exec('ROLLBACK TO probe; RELEASE probe'); }
  };

  const steps: Lab['steps'] = [];
  for (const s of spec.sample?.steps ?? []) {
    now += s.after * 60000;
    if (s.op === undefined) throw new SpecError('sample의 step에는 op만 적습니다.');
    const command = parseLine(s.op, names);
    if (!command) throw new SpecError(`sample의 명령 줄을 읽을 수 없습니다: ${s.op}`);
    if (only && !only(command)) continue;
    const [args = {}] = argsOf(command, bindings, false);
    steps.push({ command, seen: watch(() => perform(spec, command.op, def(command.op), ctx(), listening(args))) });
  }
  return {
    steps, wrong, db,
    probe: (op, args, after) => (spec.ops?.[op]?.outside ? blank() : undo(() => { const r = watch(() => def(op).run(opCtx(spec, op, ctx()), listening(args))); after?.(); return r; })),
    within: (change, fn) => undo(() => { db.exec(change); return fn(); }),
    close() { db.close(); local.close(); },
  };
}

/** enum column 하나에 값이 들어갔다. id는 그 행의 primary key다. */
export interface Landing { column: string; id: string; was: SQLOutputValue; value: SQLOutputValue; inserted: boolean }

let listeners = 0;
/** column들에 값이 들어갈 때마다 fn을 부른다. 한 문 안에서 지나간 값도 빠지지 않는다. simulator(world.ts)도 이것을 쓴다. */
export function onLanded(db: DatabaseSync, columns: string[], fn: (l: Landing) => void): void {
  const name = `koguma_landed_${listeners++}`;
  db.function(name, (column, id, was, value, inserted) => { fn({ column: String(column), id: String(id), was, value, inserted: !!inserted }); return null; });
  for (const [i, c] of columns.entries()) {
    const [table = '', column] = c.split('.');
    const id = db.prepare('SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk').all(table).map((r) => `NEW.${String(r['name'])}`).join(" || ',' || ");
    db.exec(`CREATE TEMP TRIGGER ${name}_i${i} AFTER INSERT ON main.${table} BEGIN SELECT ${name}('${c}', ${id}, NULL, NEW.${column}, 1); END;
      CREATE TEMP TRIGGER ${name}_u${i} AFTER UPDATE OF ${column} ON main.${table} WHEN OLD.${column} IS NOT NEW.${column} BEGIN SELECT ${name}('${c}', ${id}, OLD.${column}, NEW.${column}, 0); END;`);
  }
}

function blank(): Seen {
  return { top: new Set(), fired: new Set(), landed: new Set(), by: new Set(), keys: new Set(), asked: new Set(), result: undefined, error: undefined };
}

/** op가 낸 것을 견줄 수 있는 글로. 사용자의 잘못을 알리는 오류는 결과의 하나다. */
export function outcome(s: Seen): string {
  if (s.error === undefined) return JSON.stringify(s.result) ?? '';
  return s.error instanceof Error ? `${s.error.name}: ${s.error.message}` : String(s.error);
}

/** 사용자의 잘못을 알리는 오류(KogumaError)가 아닌 것. */
export const crashed = (s: Seen): boolean => s.error !== undefined && !(s.error instanceof KogumaError);
