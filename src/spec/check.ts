// 명세에서 계산해 내는 것: step마다 읽는 column과 쓰는 column, enum column의 전이 표, 필드별 writer와 reader.
// 손으로 적은 표가 아니다. SQLite가 각 문을 준비할 때 알려 주는 것(authorizer)을 모은다.
import { DatabaseSync, constants as C } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exprSql, moveSql } from './engine.ts';
import type { Spec, Step } from './engine.ts';

const SCHEMA = join(dirname(fileURLToPath(import.meta.url)), '..', 'schema.sql');

/** 문 하나나 step 하나가 건드리는 것. reads와 writes는 table.column, inserts와 deletes는 table이다 */
interface Access { reads: Set<string>; writes: Set<string>; inserts: Set<string>; deletes: Set<string> }
export interface StepAccess extends Access { proc: string; index: number; step: Step }
/** enum column의 전이 하나. from이 null이면 "모든 값에서"다 */
export interface Transition { from: string[] | null; to: string; by: string; step: number; when: string | null; set: string[] }
export interface Usage { writers: Set<string>; readers: Set<string> }

const access = (): Access => ({ reads: new Set(), writes: new Set(), inserts: new Set(), deletes: new Set() });

/** schema의 CHECK (col IN (..))에서 enum column과 그 값들을 읽는다. { 'task.state': ['todo', ..] } */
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
    try { db.prepare(sql); } finally { db.setAuthorizer(null); }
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
      steps.push({ proc, index: i + 1, step: s, ...r });
    });
  }
  db.close();
  return steps;
}

/** 틀의 규칙 위반과 맹점. 빈 배열이면 깨끗하다. */
export function violations(spec: Spec, steps: StepAccess[] = analyze(spec), en: Record<string, string[]> = enums()): string[] {
  const out: string[] = [];
  for (const st of steps) {
    const at = `${st.proc} step ${st.index}`, { move } = st.step;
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

/** enum column의 전이 표. */
export function transitions(spec: Spec, column: string, steps: StepAccess[] = analyze(spec)): Transition[] {
  return steps.filter((st) => st.step.move === column || (st.step.enum ?? []).includes(column)).map((st) => ({
    from: st.step.from ?? null, to: st.step.move ? st.step.to ?? 'NULL' : '(계산)', by: st.proc, step: st.index,
    when: [st.step.when, st.step.where].flatMap((x) => (x ? [x.trim().replace(/\s+/g, ' ')] : [])).join('  AND  ') || null,
    set: Object.keys(st.step.set ?? {}),
  }));
}

/** column마다 쓰는 procedure와 읽는 procedure. */
export function usage(spec: Spec, steps: StepAccess[] = analyze(spec)): Record<string, Usage> {
  const out: Record<string, Usage> = {};
  const at = (c: string): Usage => (out[c] ??= { writers: new Set(), readers: new Set() });
  for (const st of steps) {
    for (const c of st.writes) at(c).writers.add(st.proc);
    for (const c of st.reads) at(c).readers.add(st.proc);
  }
  return out;
}

// ---- CLI: koguma spec check | table <table.column> | who <table.column> ----
export function cli(spec: Spec, [cmd, arg = '']: string[]): { text: string; ok: boolean } {
  const steps = analyze(spec), en = enums();
  if (cmd === 'check') {
    const v = violations(spec, steps, en);
    const lines = [`procedure ${Object.keys(spec.procedures ?? {}).length}개, step ${steps.length}개, view ${Object.keys(spec.views ?? {}).length}개`];
    for (const col of Object.keys(en)) {
      const t = transitions(spec, col, steps);
      if (t.length) lines.push(`${col}: 전이 ${t.length}개`);
    }
    lines.push(v.length ? `위반 ${v.length}건` : '위반 없음', ...v.map((x) => `  ${x}`));
    return { text: lines.join('\n'), ok: !v.length };
  }
  if (cmd === 'table') {
    const values = en[arg];
    if (!values) return { text: `enum column이 아닙니다: ${arg || '(빈 값)'}. 있는 것: ${Object.keys(en).join(', ')}`, ok: false };
    const rows = transitions(spec, arg, steps).map((t) =>
      `${(t.from ? t.from.join('|') : '*').padEnd(28)} -> ${t.to.padEnd(8)} ${t.by} #${t.step}${t.when ? `\n${' '.repeat(42)}조건: ${t.when}` : ''}${t.set.length ? `\n${' '.repeat(42)}함께: ${t.set.join(', ')}` : ''}`);
    return { text: [`${arg} (${values.join(', ')})`, ...rows].join('\n'), ok: true };
  }
  if (cmd === 'who') {
    const u = usage(spec, steps)[arg];
    if (!u) return { text: `명세의 어느 step도 ${arg || '(빈 값)'}를 읽거나 쓰지 않습니다.`, ok: true };
    return { text: `${arg}\n  쓰는 곳: ${[...u.writers].join(', ') || '없음'}\n  읽는 곳: ${[...u.readers].join(', ') || '없음'}`, ok: true };
  }
  return { text: 'koguma spec check | table <table.column> | who <table.column>', ok: false };
}
