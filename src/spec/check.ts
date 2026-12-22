// 명세에서 계산해 내는 것: step마다 읽는 column과 쓰는 column, enum column의 전이 표, 필드별 writer와 reader.
// 손으로 적은 표가 아니다. SQLite가 각 문을 준비할 때 알려 주는 것(authorizer)을 모은다.
import { DatabaseSync, constants as C } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Args } from '../types.ts';
import { argsOf, parseForm } from './command.ts';
import { exprSql, moveSql, names, prepareOne, returnNames } from './engine.ts';
import type { Spec, Step } from './engine.ts';
import { closure, compared, declared, exercised, flowing, idleOptions, indirect, pathsOf, silenced } from './flow.ts';
import type { Path } from './flow.ts';
import { conformed } from './conform.ts';
import type { Conformity } from './conform.ts';
import { rolesText } from './role.ts';
import { openLab, outcome } from './sample.ts';
import type { Lab, Registry } from './sample.ts';

const SCHEMA = join(dirname(fileURLToPath(import.meta.url)), '..', 'schema.sql');

/** 문 하나나 step 하나가 건드리는 것. reads와 writes(UPDATE)는 table.column, inserts와 deletes는 table이다 */
interface Access { reads: Set<string>; writes: Set<string>; inserts: Set<string>; deletes: Set<string> }
/** fills는 INSERT가 값을 적어 넣는 column이다(적지 않아 기본값이 들어가는 것은 뺀다). init은 INSERT가 정하는 enum 값이고, 식이 상수가 아니면 null이다 */
export interface StepAccess extends Access { proc: string; index: number; step: Step; fills: Set<string>; init: Record<string, string | null> }
/** enum column의 전이 하나. from이 null이면 "모든 값에서", 빈 목록이면 새 행이다. to가 null이면 식으로 정해지고, GONE이면 행이 지워진다 */
export interface Transition { from: string[] | null; to: string | null; by: string; step: number; when: string | null; set: string[]; expr: string | null }
export const GONE = '(지움)';
export interface Usage { writers: Set<string>; readers: Set<string> }

const access = (): Access => ({ reads: new Set(), writes: new Set(), inserts: new Set(), deletes: new Set() });

/** schema의 CHECK (col IN (..))에서 enum column과 그 값들을 읽는다. { 'table.column': [값, ..] } */
export function enums(schemaSql: string = readFileSync(SCHEMA, 'utf8')): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [, table, body = ''] of schemaSql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\n\);/g)) {
    for (const [, column, values = ''] of body.matchAll(/CHECK \((\w+) IN \(([^)]*)\)\)/g)) {
      out[`${table}.${column}`] = values.split(',').map((v) => v.trim().replace(/^'|'$/g, ''));
    }
  }
  return out;
}

/** 명세의 모든 SQL을 빈 DB에 준비시켜 step마다 { reads, writes, inserts, deletes }를 얻는다. */
export function analyze(spec: Spec, schemaSql: string = readFileSync(SCHEMA, 'utf8')): StepAccess[] {
  const db = new DatabaseSync(':memory:');
  db.exec(schemaSql);
  db.exec('CREATE TEMP TABLE env (now TEXT, host TEXT);');
  const viewReads: Record<string, Set<string>> = {};
  const probe = (sql: string): Access => {
    const r = access();
    db.setAuthorizer((action, a, b) => {
      if (action === C.SQLITE_READ && b) r.reads.add(`${a}.${b}`);
      else if (action === C.SQLITE_UPDATE) r.writes.add(`${a}.${b}`);
      else if (action === C.SQLITE_INSERT && a) r.inserts.add(a);
      else if (action === C.SQLITE_DELETE && a) r.deletes.add(a);
      return C.SQLITE_OK;
    });
    try { prepareOne(db, sql); } finally { db.setAuthorizer(null); }
    return r;
  };
  for (const [name, sql] of Object.entries(spec.views ?? {})) {
    viewReads[name] = probe(`SELECT * FROM (${sql})`).reads;
    db.exec(`CREATE TEMP VIEW ${name} AS ${sql}`);
  }
  const merge = (into: Access, r: Access) => {
    for (const k of ['reads', 'writes', 'inserts', 'deletes'] as const) for (const v of r[k]) into[k].add(v);
  };
  const steps: StepAccess[] = [];
  for (const [proc, def] of Object.entries(spec.procedures ?? {})) {
    def.steps.forEach((s, i) => {
      const r = access();
      const exprs = [s.when, s.message, ...Object.values(s.let ?? {}), ...Object.values(s.args ?? {}), ...Object.values(s.return ?? {})];
      for (const e of exprs) if (e !== undefined) merge(r, probe(exprSql(e)));
      if (s.sql) merge(r, probe(s.sql));
      if (s.move) merge(r, probe(moveSql({ ...s, move: s.move })));
      // view를 읽으면 그 view가 읽는 column을 읽은 것이다
      for (const [v, rs] of Object.entries(viewReads)) if ([...r.reads].some((x) => x.startsWith(`${v}.`))) for (const x of rs) r.reads.add(x);
      const init = Object.fromEntries(Object.entries(s.init ?? {}).map(([c, e]) => {
        merge(r, probe(exprSql(e)));
        return [c, names(e).length ? null : String(db.prepare(exprSql(e)).get()?.['v'] ?? 'NULL')];
      }));
      steps.push({ proc, index: i + 1, step: s, ...r, fills: new Set(), init });
    });
  }
  db.close();
  fillColumns(spec, steps, schemaSql);
  return steps;
}

/**
 * INSERT가 어느 column을 적는지 알아낸다. authorizer는 INSERT의 column을 알려 주지 않으므로,
 * column 하나를 generated column으로 바꾼 table에 문을 준비시켜 본다. SQLite는 그 column을 적은 문만 거절한다.
 */
function fillColumns(spec: Spec, steps: StepAccess[], schemaSql: string): void {
  for (const table of new Set(steps.flatMap((s) => [...s.inserts]))) {
    const mine = steps.filter((s) => s.inserts.has(table) && s.step.sql !== undefined);
    for (const column of columnsOf(schemaSql).filter((c) => c.table === table)) {
      const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
      db.exec(schemaSql);
      const unique = db.prepare('SELECT name FROM pragma_index_list(?) WHERE "unique"').all(table)
        .map((i) => db.prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno').all(i['name'] ?? null).map((c) => String(c['name'])));
      const all = columnsOf(schemaSql).filter((c) => c.table === table);
      unique.push(all.filter((c) => c.pk).map((c) => c.name));
      db.exec(`DROP TABLE ${table}; CREATE TABLE ${table} (${all.map((c) => (c === column || c.name === column.name ? `${c.name} GENERATED ALWAYS AS (NULL)` : c.name)).join(', ')});`);
      for (const [i, u] of unique.entries()) if (u.length) db.exec(`CREATE UNIQUE INDEX fill_${i} ON ${table} (${u.join(', ')})`);
      db.exec('CREATE TEMP TABLE env (now TEXT, host TEXT);');
      for (const [name, sql] of Object.entries(spec.views ?? {})) db.exec(`CREATE TEMP VIEW ${name} AS ${sql}`);
      for (const s of mine) {
        try { db.prepare(s.step.sql ?? ''); } catch (e) {
          if (!(e instanceof Error) || !e.message.includes(`generated column "${column.name}"`)) throw e;
          s.fills.add(`${table}.${column.name}`);
        }
      }
      db.close();
    }
  }
}

/** schema의 column 전부. auto는 SQLite가 채우는 id다. */
interface Column { table: string; name: string; type: string; notnull: boolean; pk: boolean; auto: boolean }
function columnsOf(schemaSql: string): Column[] {
  const db = new DatabaseSync(':memory:');
  db.exec(schemaSql);
  const out = db.prepare(`SELECT m.name AS t, c.name, c.type, c."notnull" AS nn, c.pk, instr(upper(m.sql), 'AUTOINCREMENT') > 0 AND c.pk > 0 AS auto
    FROM sqlite_schema m, pragma_table_info(m.name) c WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite%'`).all()
    .map((r) => ({ table: String(r['t']), name: String(r['name']), type: String(r['type']), notnull: !!r['nn'], pk: !!r['pk'], auto: !!r['auto'] }));
  db.close();
  return out;
}

/** procedure마다 묶이지 않은 :이름과 받는 쪽에 없는 인자. */
function unbound(spec: Spec): string[] {
  const out: string[] = [], defs = spec.procedures ?? {};
  for (const [proc, def] of Object.entries(defs)) {
    const known = new Set(['now', ...(def.params ?? [])]);
    def.steps.forEach((s, i) => {
      const at = `${proc} step ${i + 1}`;
      const sqls = [s.when, s.sql, s.message, s.move === undefined ? undefined : moveSql({ ...s, move: s.move }),
        ...[s.let, s.args, s.return, s.init].flatMap((o) => Object.values(o ?? {}))];
      for (const n of new Set(sqls.flatMap((q) => (q === undefined ? [] : names(q))))) if (!known.has(n)) out.push(`${at}: 묶이지 않은 이름 :${n}`);
      for (const k of Object.keys(s.let ?? {})) known.add(k);
      if (s.call === undefined) return;
      const callee = defs[s.call];
      for (const k of Object.keys(s.args ?? {})) if (!callee?.params?.includes(k)) out.push(`${at}: ${s.call}에 없는 param ${k}`);
      if (s.as !== undefined) for (const k of returnNames(callee)) known.add(`${s.as}_${k}`);
    });
  }
  return out;
}

/** 틀의 규칙 위반. 빈 배열이면 깨끗하다. */
export function violations(spec: Spec, steps: StepAccess[] = analyze(spec), en: Record<string, string[]> = enums()): string[] {
  const out = unbound(spec), { roles } = spec;
  if (roles) {
    const values = en[roles.column] ?? [], kinds = Object.keys(roles.kinds);
    if (!values.length) out.push(`roles의 column이 enum column이 아니다: ${roles.column}`);
    for (const v of values) if (!kinds.includes(v)) out.push(`roles에 ${roles.column} = ${v}의 표가 없다`);
    for (const k of kinds) if (values.length && !values.includes(k)) out.push(`roles에 ${roles.column}에 없는 값이 있다: ${k}`);
  }
  for (const st of steps) {
    const at = `${st.proc} step ${st.index}`, { move } = st.step;
    const need = Object.keys(en).filter((c) => st.inserts.has(c.split('.')[0] ?? ''));
    for (const c of need) if (!(c in st.init)) out.push(`${at}: INSERT가 정하는 enum column ${c}의 값이 init에 없다`);
    for (const [c, v] of Object.entries(st.init)) {
      if (!need.includes(c)) out.push(`${at}: init의 ${c}는 이 INSERT의 enum column이 아니다`);
      else if (v !== null && v !== 'NULL' && !en[c]?.includes(v)) out.push(`${at}: ${c}에 없는 값 ${v}`);
    }
    if (st.step.sql) for (const w of st.writes) if (en[w] && !(st.step.enum ?? []).includes(w)) out.push(`${at}: enum column ${w}를 sql로 바꾼다. move로 적어야 한다`);
    if (move) {
      const values = en[move];
      if (!values) out.push(`${at}: ${move}는 enum column이 아니다`);
      else for (const v of [st.step.to, ...(st.step.from ?? [])]) if (v != null && !values.includes(v)) out.push(`${at}: ${move}에 없는 값 ${v}`);
      // set으로 다른 enum column을 함께 바꾸면 그 column의 전이 표에서 빠진다
      for (const w of st.writes) if (en[w] && w !== move) out.push(`${at}: move ${move}의 set이 enum column ${w}를 바꾼다. 따로 move로 적어야 한다`);
    }
  }
  return out;
}

/** enum column의 전이 표. INSERT가 정하는 첫 값과 DELETE로 행이 없어지는 것도 들어간다. */
export function transitions(spec: Spec, column: string, steps: StepAccess[] = analyze(spec)): Transition[] {
  return steps.flatMap((st): Transition[] => {
    const { step } = st, made = st.init[column], copied = (step.enum ?? []).includes(column);
    const base = {
      by: st.proc, step: st.index, set: Object.keys(step.set ?? {}),
      when: [step.when, step.where].flatMap((x) => (x ? [x.trim().replace(/\s+/g, ' ')] : [])).join('  AND  ') || null,
    };
    return [
      ...(made === undefined ? [] : [{ ...base, from: [], to: made, expr: made === null ? step.init?.[column] ?? null : null }]),
      ...(step.move === column ? [{ ...base, from: step.from ?? null, to: step.to ?? 'NULL', expr: null }] : []),
      ...(st.deletes.has(column.split('.')[0] ?? '') ? [{ ...base, from: null, to: GONE, expr: null }] : []),
      // INSERT와 함께 적힌 enum은 upsert의 UPDATE다. 값은 INSERT에 넣으려던 것과 같다
      ...(copied ? [{ ...base, from: null, to: made ?? null, expr: step.init?.[column] ?? '다른 행의 값' }] : []),
    ];
  });
}

/** column마다 쓰는 procedure와 읽는 procedure. */
export function usage(spec: Spec, steps: StepAccess[] = analyze(spec)): Record<string, Usage> {
  const out: Record<string, Usage> = {};
  const at = (c: string): Usage => (out[c] ??= { writers: new Set(), readers: new Set() });
  for (const st of steps) {
    for (const c of [...st.writes, ...st.fills]) at(c).writers.add(st.proc);
    for (const c of st.reads) at(c).readers.add(st.proc);
  }
  return out;
}

// ---- 맹점: 모양은 맞는데 닿지 않는 것 ----
/** items는 찾은 것 전부이고, known은 그 가운데 알고 둔 것과 그 이유다 */
export interface Gap { id: string; title: string; note?: string; items: string[]; known: Record<string, string> }
export interface Report { violations: string[]; gaps: Gap[]; actual: Conformity | null }

/** 명세 전체를 한 번 살핀 것. */
interface Survey { spec: Spec; steps: StepAccess[]; en: Record<string, string[]>; lab: Lab; paths: Path[]; violations: string[]; schemaSql: string }

async function survey(spec: Spec, registry: Registry): Promise<Survey> {
  const schemaSql = readFileSync(SCHEMA, 'utf8'), en = enums(schemaSql), steps = analyze(spec, schemaSql);
  const lab = openLab(spec, registry, schemaSql, Object.keys(en));
  const { violations: ran, seen } = exercised(spec, lab);
  const flow = openLab(spec, registry, schemaSql, Object.keys(en), { only: flowing(spec), nullable: columnsOf(schemaSql).filter((c) => !c.notnull && !c.pk).map((c) => `${c.table}.${c.name}`) });
  const paths = pathsOf(spec, flow, seen);
  flow.close();
  const found = [...violations(spec, steps, en), ...declared(spec, registry), ...ran, ...await compared(spec, lab, seen), ...lab.wrong];
  return { spec, steps, en, lab, paths, violations: found, schemaSql };
}

/** board에서 c를 뺀 모든 값. */
function remains(db: DatabaseSync, c: Column): string {
  const tables = db.prepare("SELECT name FROM main.sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite%'").all().map((r) => String(r['name']));
  return tables.map((t) => JSON.stringify(db.prepare(`SELECT * FROM main.${t}`).all().map((r) => (t === c.table ? { ...r, [c.name]: null } : r)))).join('\n');
}

/**
 * 어느 op의 결과가 이 column의 값에 따라 달라지는가. 표본의 값을 비우거나 바꾼 뒤 모든 op를 다시 불러 견준다.
 * 순서로만 읽는 것도 있으므로 행마다 다른 값으로 뒤집어도 본다. state면 op가 DB에 남긴 것 가운데 이 column이 아닌 것도 견준다.
 * SELECT *로 읽기만 하고 쓰지 않는 것은 읽은 것으로 세지 않는다.
 */
function influences(s: Survey, columns: Column[], state = false): Map<string, Set<string>> {
  const calls = Object.entries(s.spec.ops ?? {}).filter(([, d]) => !d.outside)
    .flatMap(([op, d]) => d.forms.flatMap((f) => argsOf(parseForm(op, f), s.spec.sample?.bindings ?? {}, false)).map((args): [string, Args] => [op, args]));
  // DB에 남는 것은 그 column을 읽는 procedure를 부르는 op에서만 달라질 수 있다
  const readers = usage(s.spec, s.steps), touches = (op: string, c: Column) => [...closure(s.spec, s.spec.ops?.[op]?.runs ?? [])].some((p) => readers[`${c.table}.${c.name}`]?.readers.has(p));
  const run = (c: Column) => () => calls.map(([op, args]) => { let left = ''; const seen = s.lab.probe(op, args, () => { if (state && touches(op, c)) left = remains(s.lab.db, c); }); return outcome(seen) + left; });
  s.lab.db.exec('PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON;');
  const out = new Map<string, Set<string>>(), plain = state ? null : columns[0] && run(columns[0])();
  for (const c of columns) {
    const hit = new Set<string>(), before = plain ?? run(c)();
    const other = /INT|REAL/.test(c.type) ? `COALESCE(${c.name}, 0) + 1` : `COALESCE(${c.name}, '') || '1'`;
    const turned = /INT|REAL/.test(c.type) ? '-rowid' : `printf('%09d', 999999 - rowid) || COALESCE(${c.name}, '')`;
    for (const v of [...(c.notnull ? [] : ['NULL']), other, turned]) {
      s.lab.within(`UPDATE ${c.table} SET ${c.name} = ${v}`, run(c)).forEach((r, i) => { if (r !== before[i]) hit.add(calls[i]?.[0] ?? ''); });
    }
    out.set(`${c.table}.${c.name}`, hit);
  }
  s.lab.db.exec('PRAGMA foreign_keys = ON; PRAGMA ignore_check_constraints = OFF;');
  return out;
}

/** 표본에서 값을 읽는 op가 없는 설정. 한 번에 모든 key를 읽는 op(목록을 보여 주는 것)는 읽은 것으로 세지 않는다. */
function idleSettings(s: Survey, registry: Registry): string[] {
  const { config } = s.spec;
  if (!config) return [];
  const lab = openLab(s.spec, registry, s.schemaSql, [], { spy: true });
  const keys = lab.db.prepare(`SELECT ${config.key} AS k FROM main.${config.table} ORDER BY 1`).all().map((r) => String(r['k']));
  const read = new Set<string>(), note = (k: Set<string>) => { if (!keys.every((x) => k.has(x))) for (const x of k) read.add(x); };
  for (const x of lab.steps) note(x.seen.keys);
  for (const [op, d] of Object.entries(s.spec.ops ?? {})) {
    for (const f of d.forms) for (const args of argsOf(parseForm(op, f), s.spec.sample?.bindings ?? {}, false)) note(lab.probe(op, args).keys);
  }
  lab.close();
  return keys.filter((k) => !read.has(k));
}

const arrow = (t: Transition) => `${t.from ? t.from.join('|') || '(새 행)' : '*'} -> ${t.to ?? '(계산)'}`;

export async function inspect(spec: Spec, registry: Registry): Promise<Report> {
  const s = await survey(spec, registry);
  try {
    // 모양이 틀렸으면 거기서 계산한 도달은 믿을 수 없다
    if (s.violations.length) return { violations: s.violations, gaps: [], actual: null };
    const actual = await conformed(spec, registry);
    if (actual.violations.length) return { violations: actual.violations, gaps: [], actual };
    return { ...accepted(spec, gapsOf(s, registry, await silenced(spec, s.lab, s.en))), actual };
  } finally { s.lab.close(); }
}

/** 찾은 맹점에 명세의 known을 맞춘다. 더는 맹점이 아닌데 적혀 있는 것은 위반이다. 이름은 그 줄에 빈칸으로 나뉘어 그대로 나와야 한다. */
function accepted(spec: Spec, found: Omit<Gap, 'known'>[]): { violations: string[]; gaps: Gap[] } {
  const gaps = found.map((g): Gap => ({ ...g, known: {} })), out: string[] = [];
  for (const { why, gaps: names } of spec.known ?? []) for (const [id, list] of Object.entries(names)) {
    const gap = gaps.find((g) => g.id === id);
    if (!gap) { out.push(`known에 없는 맹점의 종류가 있다: ${id}. 있는 것: ${gaps.map((g) => g.id).join(', ')}`); continue; }
    for (const name of list) {
      const hit = gap.items.filter((i) => ` ${i.replace(/\s+/g, ' ')} `.includes(` ${name} `));
      if (!hit.length) out.push(`알고 둔 것이 더는 맹점이 아니다. known에서 뺀다: ${id}의 ${name}`);
      for (const i of hit) gap.known[i] = why;
    }
  }
  return { violations: out, gaps };
}

function gapsOf(s: Survey, registry: Registry, silent: string[]): Omit<Gap, 'known'>[] {
  const { spec, steps, en, paths } = s, live = indirect(spec, paths);
  const reached = closure(spec, live.flatMap((p) => [...p.roots])), known = closure(spec, paths.flatMap((p) => [...p.roots]));
  const ops = new Set(live.flatMap((p) => p.op ?? [])), use = usage(spec, steps);
  const columns = columnsOf(s.schemaSql), name = (c: Column) => `${c.table}.${c.name}`;
  const writers = (c: Column) => [...(use[name(c)]?.writers ?? [])];

  const unread = columns.filter((c) => !c.auto && !use[name(c)]?.readers.size), felt = influences(s, unread);
  const fired = new Set(live.flatMap((p) => [...p.fired])), firedAtAll = new Set([...paths.flatMap((p) => [...p.fired]), ...s.lab.steps.flatMap((x) => [...x.seen.fired])]);
  const landed = new Set(live.flatMap((p) => [...p.landed])), landedBy = new Set([...paths.flatMap((p) => [...p.by]), ...s.lab.steps.flatMap((x) => [...x.seen.by])]);
  // 읽는 step이 모두 그 column을 다시 쓰는 step이면 자기를 옮기거나 남기려고 읽은 것이다
  const selfish = columns.filter((c) => {
    const readers = steps.filter((st) => st.reads.has(name(c)));
    return !c.auto && !c.pk && readers.length > 0 && readers.every((st) => st.writes.has(name(c)) || st.fills.has(name(c)));
  });
  const kept = influences(s, selfish, true);
  const table = Object.keys(en).flatMap((c) => transitions(spec, c, steps).map((t) => ({ c, t })));
  const line = ({ c, t }: { c: string; t: Transition }) => `${c}: ${arrow(t)}  ${t.by} #${t.step}`;

  const values = Object.entries(en).flatMap(([c, all]) => all.flatMap((v) => {
    const at = table.filter((x) => x.c === c), here = at.filter((x) => reached.has(x.t.by));
    if (here.some((x) => x.t.to === v) || landed.has(`${c}=${v}`)) return [];
    // 상수로 적힌 곳과, 식으로 정하지만 직접 입력을 넣은 표본에서 실제로 이 값을 넣은 곳
    const made = new Set([...at.filter((x) => x.t.to === v).map((x) => x.t.by), ...[...landedBy].flatMap((b) => (b.startsWith(`${c}=${v} `) ? [b.slice(`${c}=${v} `.length)] : []))]);
    const computed = new Set(at.filter((x) => x.t.to === null).map((x) => x.t.by));
    return [`${c} = ${v}  (${made.size ? `쓰는 곳: ${[...made].join(', ')}` : computed.size ? `어림: ${[...computed].join(', ')}가 식으로 정하지만 어느 표본에서도 이 값이 나오지 않았다` : '쓰는 곳이 없다'})`];
  }));

  return [
    { id: 'op', title: '계기가 직접 입력뿐인 op', note: '사용자가 terminal에서 직접 쳐야만 불린다. hook도 agent도 정리 대화도 부르지 않는다', items: Object.keys(spec.ops ?? {}).filter((o) => !ops.has(o)) },
    { id: 'option', title: '닿는 op의 옵션 가운데 계기가 직접 입력뿐인 것', note: '명령은 불리지만 이 옵션을 붙여 부르는 곳이 없다', items: idleOptions(spec, paths) },
    { id: 'unwritten', title: '닿는 writer가 없는 column (쓰는 procedure가 모두 계기가 직접 입력뿐인 op 아래에 있다)', note: '평소의 사용으로는 채워지거나 바뀌지 않는다',
      items: columns.filter((c) => writers(c).length && !writers(c).some((p) => reached.has(p))).map((c) => `${name(c)}  (쓰는 곳: ${writers(c).join(', ')})`) },
    { id: 'null_only', title: '닿는 writer가 있지만 직접 입력 없이는 NULL만 들어가는 column', note: '어림: 직접 친 명령을 뺀 표본에서 NULL이 아닌 값이 들어간 적이 없다',
      items: columns.filter((c) => !c.notnull && !c.pk && writers(c).some((p) => reached.has(p)) && !landed.has(name(c))).map((c) => `${name(c)}  (쓰는 곳: ${writers(c).join(', ')})`) },
    { id: 'never_written', title: '어느 procedure도 쓰지 않는 column', note: 'SQLite가 채우는 id는 뺐다. 기본값이나 schema의 첫 행으로만 정해지는 것이 여기 나온다',
      items: columns.filter((c) => !c.auto && !writers(c).length).map(name) },
    { id: 'unread', title: '어느 곳도 읽지 않는 column', note: '명세 밖은 어림: 표본에서 값을 바꿔도 결과가 달라지는 op가 없었다. 파일로 옮기는 op(outside)와, op의 결과를 받은 화면이 그 값을 쓰는지는 보지 않는다',
      items: [...unread.filter((c) => !felt.get(name(c))?.size).map(name),
        ...selfish.filter((c) => !kept.get(name(c))?.size).map((c) => `${name(c)}  (자기를 다시 쓸 때만 읽는다: ${[...new Set(steps.filter((st) => st.reads.has(name(c))).map((st) => st.proc))].join(', ')})`)] },
    { id: 'value', title: '닿지 않는 enum 값', note: '직접 입력 없이는 이 상태가 되지 않는다', items: values },
    { id: 'transition', title: '닿지 않는 전이 (그 procedure에 닿는 계기가 없다)', items: table.filter((x) => !reached.has(x.t.by)).map(line) },
    { id: 'unfired', title: '닿는 procedure 안에 있지만 직접 입력 없이는 일어나지 않은 전이', note: '어림: 직접 친 명령을 뺀 표본에서는 돌지 않고, 넣은 표본에서는 돌았다',
      items: table.filter((x) => reached.has(x.t.by) && firedAtAll.has(`${x.t.by}#${x.t.step}`) && !fired.has(`${x.t.by}#${x.t.step}`)).map(line) },
    { id: 'unsampled', title: '표본이 한 번도 돌리지 못한 전이', note: '맹점이 아니라 이 검사가 보지 못한 곳이다',
      items: table.filter((x) => !firedAtAll.has(`${x.t.by}#${x.t.step}`)).map(line) },
    { id: 'silent', title: '글을 내는 port가 침묵하는 enum 값', note: '어림: 표본의 행을 모두 이 값으로 바꾸고 견주었다. 이 값에 들어간 뒤에는 그 글이 알려 주던 선택지를 꺼내게 할 계기가 없다', items: silent },
    { id: 'setting', title: '읽는 곳이 없는 설정', note: '어림: 표본에서 이 key의 값을 읽은 문이 없었다. 모든 key를 한꺼번에 읽는 op에서 골라 쓰는 코드는 보지 못한다', items: idleSettings(s, registry) },
    { id: 'procedure', title: '어느 op도 부르지 않는 procedure', items: Object.keys(spec.procedures ?? {}).filter((p) => !known.has(p)) },
  ];
}

/** 명세에 적혀 있지만 틀려도 아무것도 실패하지 않는 것. 읽는 사람이 강제되는 것과 헷갈리지 않게 한다. */
function unenforced(spec: Spec, a: Conformity): string[] {
  const flow = Object.entries(spec.flows ?? {}).flatMap(([t, steps]) => steps.map((s) => ({ t, s }))), count = (f: (x: (typeof flow)[number]) => boolean) => flow.filter(f).length;
  return [
    '강제되지 않는 선언 (사람이 읽는 글이다. 틀려도 이 검사는 알지 못한다)',
    `  견준 것: hook이 있는 출발점을 ${a.events}번 일으켜 flow의 op 줄 ${a.lines}개가 실제로 부른 op와 같음을 보았다. if가 붙은 줄 ${a.conditional}개는 부른 때와 부르지 않은 때가 모두 있었다`,
    `  - flow의 if ${count(({ s }) => s.if !== undefined)}개의 글: 언제 참인지는 맞춰 보지 않는다`,
    `  - flow의 port 줄 ${count(({ s }) => s.port !== undefined)}개: 실제로 그 자리에서 그 port를 쓰는지 보지 않는다`,
    `  - 견줄 hook이 없는 출발점(${listed(a.unseen)})의 op 줄: 읽기만 하는 op인지만 본다`,
    `  - port ${Object.keys(spec.ports ?? {}).length}개의 in과 out: adapter 파일이 있는지만 본다`,
    `  - condition ${count(({ s }) => s.condition !== undefined)}개의 글, seen_by, holds: holds는 화면에 보여 주는 SQL이고 판정하는 코드와 따로 적혀 있다`,
    '  - trigger의 actor, choice의 actor, op와 trigger의 does',
    `  - hook이 읽지만 어느 trigger의 env에도 없는 환경 변수: ${listed(a.env)}`,
    '  - forms: 옵션의 이름은 코드가 찾아보는 것과 맞춰 본다. 받는 값의 범위와 위치 인자의 수는 보지 않는다. outside인 op는 부르지 않으므로 아무것도 보지 않는다',
    '  - 선택지를 알려 주는 글: CLI의 이름이나 backtick 뒤에 적힌 명령만 찾는다. 산문으로 쓴 명령과, 언제 부르라고 하는지는 보지 않는다. port와 op가 내는 글은 표본에 나온 상태의 것만 본다',
    '  - 걸음의 by: 그 출발점의 선택지에 그 명령이 있는지만 본다. 그때 선택이 열려 있었는지는 spec run이 보여 준다',
    ...(spec.roles ? [`  - roles: ${spec.roles.env}가 없거나 그 세션이 보드에 없으면 막지 않는다. --asked를 붙인 것이 정말 사용자가 시킨 것인지는 알지 못한다`] : []),
    '  - 코드가 op를 언제 부르고 op가 어느 procedure를 고르는지의 조건, 읽기만 하는 op의 규칙은 명세에 없다',
  ];
}

// ---- CLI: koguma spec check | roles | table <table.column> | who <table.column 또는 op> ----
const USAGE = '없는 명령이거나 인자가 빠졌습니다. 쓰는 법: koguma spec';
const listed = (items: Iterable<string>) => [...items].join(', ') || '없음';

export async function cli(spec: Spec, registry: Registry, [cmd, arg = '']: string[]): Promise<{ text: string; ok: boolean }> {
  if (cmd === 'check') {
    const steps = analyze(spec), en = enums(), { violations: v, gaps, actual } = await inspect(spec, registry);
    const count = (o: object | undefined) => Object.keys(o ?? {}).length;
    const lines = [
      `procedure ${count(spec.procedures)}개, step ${steps.length}개, view ${count(spec.views)}개, op ${count(spec.ops)}개, port ${count(spec.ports)}개, trigger ${count(spec.triggers)}개`,
      ...Object.keys(en).map((c) => { const t = transitions(spec, c, steps); return `${c}: 전이 ${t.length}개 (새 행 ${t.filter((x) => x.from?.length === 0).length}개)`; }),
      '', v.length ? `위반 ${v.length}건` : '위반 없음', ...v.map((x) => `  ${x}`),
    ];
    if (!gaps.length) lines.push('', '위반이 있어 맹점은 계산하지 않았습니다.');
    else {
      const whys = [...new Set(gaps.flatMap((g) => Object.values(g.known)))];
      const isNew = (g: Gap, x: string) => g.known[x] === undefined, isKnown = (g: Gap, x: string) => !isNew(g, x);
      const total = (pick: typeof isNew) => gaps.reduce((n, g) => n + g.items.filter((x) => pick(g, x)).length, 0);
      const sections = (pick: typeof isNew) => gaps.flatMap((g) => {
        const items = g.items.filter((x) => pick(g, x));
        return items.length ? ['', `${g.title}: ${items.length}  (${g.id})`, ...(g.note === undefined ? [] : [`  [${g.note}]`]),
          ...items.map((x) => `  - ${x}${isNew(g, x) ? '' : `  [이유 ${whys.indexOf(g.known[x] ?? '') + 1}]`}`)] : [];
      });
      lines.push('', '맹점 (모양은 맞는데 닿지 않는 것. 직접 입력을 뺀 출발점에서 계산한다)');
      lines.push('', `== 새 맹점: ${total(isNew)}`, '  [계기를 만들거나, 두기로 했으면 이유와 함께 명세의 known에 적는다]', ...sections(isNew));
      lines.push('', `== 알고 둔 맹점: ${total(isKnown)}`, ...whys.map((w, i) => `  이유 ${i + 1}: ${w}`), ...sections(isKnown));
      if (actual) lines.push('', ...unenforced(spec, actual));
    }
    return { text: lines.join('\n'), ok: !v.length };
  }
  if (cmd === 'roles') return { text: rolesText(spec), ok: true };
  if (cmd === 'table') {
    const values = enums()[arg];
    if (!values) return { text: `enum column이 아닙니다: ${arg || '(빈 값)'}. 있는 것: ${Object.keys(enums()).join(', ')}`, ok: false };
    const pad = ' '.repeat(42);
    const rows = transitions(spec, arg).map((t) => [
      `${(t.from ? t.from.join('|') || '(새 행)' : '*').padEnd(28)} -> ${(t.to ?? '(계산)').padEnd(8)} ${t.by} #${t.step}`,
      ...(t.expr === null ? [] : [`${pad}값: ${t.expr.trim().replace(/\s+/g, ' ')}`]),
      ...(t.when ? [`${pad}조건: ${t.when}`] : []), ...(t.set.length ? [`${pad}함께: ${t.set.join(', ')}`] : []),
    ].join('\n'));
    return { text: [`${arg} (${values.join(', ')})`, ...rows].join('\n'), ok: true };
  }
  if (cmd === 'who') {
    const op = spec.ops?.[arg], column = columnsOf(readFileSync(SCHEMA, 'utf8')).find((c) => `${c.table}.${c.name}` === arg);
    if (!op && !column) return { text: `op도 column도 아닙니다: ${arg || '(빈 값)'}\n${USAGE}`, ok: false };
    const s = await survey(spec, registry);
    try {
      const starts = (t: string) => Object.entries(spec.flows ?? {}).filter(([, f]) => f.some((x) => x.start === t)).map(([from]) => from);
      const route = (p: Path) => `    ${p.trigger}${starts(p.trigger).length ? ` (${starts(p.trigger).join(', ')}가 일으킨다)` : ''}: ${p.how}`;
      const reach = (list: Path[]) => {
        const live = indirect(spec, list);
        return live.length ? ['  닿는 trigger:', ...new Set(live.map(route))] : [`  닿는 trigger: 직접 입력뿐 (${listed(new Set(list.map((p) => p.trigger)))})`];
      };
      if (op) return { text: [arg, `  부르는 procedure: ${listed(op.runs)}`, ...reach(s.paths.filter((p) => p.op === arg))].join('\n'), ok: true };
      if (!column) return { text: USAGE, ok: false };
      const u = usage(spec, s.steps)[arg], writers = [...(u?.writers ?? [])];
      return { text: [
        arg, `  쓰는 곳: ${listed(writers)}`, `  읽는 곳: ${listed(u?.readers ?? [])}`,
        `  값이 결과를 바꾸는 op (어림: 표본에서): ${listed(influences(s, [column]).get(arg) ?? [])}`,
        ...(writers.length ? reach(s.paths.filter((p) => writers.some((w) => closure(spec, p.roots).has(w)))) : ['  닿는 trigger: 쓰는 procedure가 없다']),
      ].join('\n'), ok: true };
    } finally { s.lab.close(); }
  }
  return { text: USAGE, ok: false };
}
