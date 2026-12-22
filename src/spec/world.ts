// 실제 koguma를 메모리 DB와 조작하는 시계 위에서 돌린다. simulator(src/tui/sim)와 koguma spec run이 쓴다.
// hook은 src/hook/main.ts의 runHook, op는 src/client.ts의 call을 그대로 부른다. 갈아 끼우는 것은 저장소와 시계(db.ts의 useStore),
// process 표, 요약 process, claude -p뿐이다. 규칙도, 테이블과 op의 이름도 여기에는 없다. 전부 명세에서 읽는다.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { resolve } from '../cli.ts';
import { callFrom, ops } from '../client.ts';
import { KogumaError, LOCAL_SCHEMA, useStore } from '../db.ts';
import type { Store } from '../db.ts';
import { runHook } from '../hook/main.ts';
import { entries, getOpt, isArray } from '../narrow.ts';
import type { Args } from '../types.ts';
import { argvOf, covers, parseLine } from './command.ts';
import { ask } from './engine.ts';
import { askedOf } from './role.ts';
import { onLanded } from './sample.ts';
import type { Landing } from './sample.ts';
import type { FlowStep, Move, Spec, Values } from './engine.ts';

const SCHEMA = join(dirname(fileURLToPath(import.meta.url)), '..', 'schema.sql');
/** 시계의 첫 값 */
const START = Date.UTC(2026, 0, 5, 0, 0);

// ---- 칸 ----
export interface Hole { name: string; optional: boolean }
const HOLE = /^(\[)?<([^<>]+)>(\])?$/;
const holeOf = (v: string): Hole | null => { const m = HOLE.exec(v); return m?.[2] === undefined || !!m[1] !== !!m[3] ? null : { name: m[2], optional: !!m[1] }; };

export function holesIn(v: unknown): Hole[] {
  if (typeof v === 'string') { const h = holeOf(v); return h ? [h] : []; }
  return typeof v === 'object' && v !== null ? (isArray(v) ? v : Object.values(v)).flatMap(holesIn) : [];
}

/** flow가 일으키는 출발점(start) 가운데 바깥의 글(answer)을 받는 것. */
function answering(spec: Spec, trigger: string, seen: string[] = []): string | null {
  if (seen.includes(trigger)) return null;
  if (spec.triggers?.[trigger]?.answer !== undefined) return trigger;
  for (const s of spec.flows?.[trigger] ?? []) {
    const found = s.start === undefined ? null : answering(spec, s.start, [...seen, trigger]);
    if (found) return found;
  }
  return null;
}

/** 출발점을 일으킬 때 채울 칸. 그 뒤에 이어 도는 출발점이 받을 글도 여기서 받는다. */
export function holesOf(spec: Spec, trigger: string): Hole[] {
  const t = spec.triggers?.[trigger], next = answering(spec, trigger);
  const all = [...holesIn(t?.input), ...holesIn(t?.env), ...(next ? holesIn(spec.triggers?.[next]?.answer) : [])];
  return all.filter((h, i) => all.findIndex((x) => x.name === h.name) === i);
}

/** '<칸>'에 값을 넣는다. 없을 수도 있는 칸이 비었으면 undefined다. */
function fill(spec: Spec, v: unknown, given: Record<string, string>): unknown {
  if (typeof v === 'string') {
    const h = holeOf(v);
    if (!h) return v;
    const found = given[h.name];
    if (found !== undefined || h.optional) return found;
    const known = spec.sample?.bindings[h.name] ?? [];
    if (known.length === 1) return known[0];   // 하나뿐인 값은 적지 않아도 된다
    throw new Error(`<${h.name}>의 값이 없습니다`);
  }
  if (isArray(v)) return v.map((x) => fill(spec, x, given));
  if (typeof v === 'object' && v !== null) return Object.fromEntries(entries(v).map(([k, x]) => [k, fill(spec, x, given)]).filter(([, x]) => x !== undefined));
  return v;
}

// ---- 걸음이 부르는 것 ----
/** process 하나: hook이면 이름과 stdin, 아니면 CLI의 argv */
/** during은 그 hook이 도는 출발점이다(/clear의 앞 hook은 세션이 끝나는 출발점의 것이다) */
export type Launch = { hook: string; input: unknown; env: Record<string, string>; during: string } | { argv: string[] };
export interface Plan { launches: Launch[]; next: { hook: string; answer: string; during: string } | null }

const hookName = (entry: string): string | null => /^hook (\S+)$/.exec(entry)?.[1] ?? null;

/** 그 출발점의 선택지에 이 명령이 있는가. 직접 입력은 무엇이든 칠 수 있다. */
const offers = (spec: Spec, options: string[], line: string): boolean => {
  const names = Object.keys(spec.ops ?? {}), c = parseLine(line, names);
  return !!c && options.some((o) => { const x = parseLine(o, names); return !!x && covers(x, c); });
};
/** 걸음의 by가 틀렸으면 그 까닭. */
function misattributed(spec: Spec, op: string, by: string | undefined): string | null {
  if (by === undefined || spec.triggers?.[by]?.direct) return null;
  if (!spec.triggers?.[by]) return `by가 trigger가 아닙니다: ${by} (${op})`;
  if (askedOf(argvOf(op)).asked) return null;   // 사용자가 시킨 것은 선택지에 없어도 된다
  return offers(spec, (spec.flows?.[by] ?? []).flatMap((s) => s.options ?? []), op) ? null : `${by}의 선택지에 없는 명령입니다: ${op}`;
}

/** 걸음 하나가 띄우는 process들. 실제 koguma에 같은 걸음을 넣어 견줄 때(test)도 이것을 쓴다. */
export function planOf(spec: Spec, move: Move): Plan {
  if (move.op !== undefined) { const wrong = misattributed(spec, move.op, move.by); if (wrong) throw new Error(wrong); return { launches: [{ argv: argvOf(move.op) }], next: null }; }
  if (move.on === undefined) return { launches: [], next: null };
  const t = spec.triggers?.[move.on], given = move.with ?? {};
  if (!t) throw new Error(`없는 trigger입니다: ${move.on}`);
  const known = holesOf(spec, move.on).map((h) => h.name);
  for (const k of Object.keys(given)) if (!known.includes(k)) throw new Error(`${move.on}에 없는 칸입니다: <${k}>`);
  const strings = (o: unknown) => Object.fromEntries(entries(o).map(([k, v]) => [k, String(v)]));
  if (t.by !== undefined) return { launches: [{ argv: argvOf(t.by) }], next: null };
  if (!t.input.length) return { launches: (spec.flows?.[move.on] ?? []).flatMap((s) => (s.op === undefined || t.direct ? [] : [{ argv: argvOf(s.op) }])), next: null };
  const env = strings(fill(spec, t.env, given)), to = answering(spec, move.on), next = to === null ? undefined : spec.triggers?.[to];
  const hook = next?.entry.map(hookName).find((n) => n !== null), answer = next?.answer === undefined ? undefined : fill(spec, next.answer, given);
  return {
    launches: t.input.map((input, i) => ({ during: owner(spec, move.on ?? '', t.entry[i] ?? ''), hook: hookName(t.entry[i] ?? '') ?? '', input: fill(spec, input, given), env })),
    next: hook && to !== null ? { hook, during: to, answer: typeof answer === 'string' ? answer : '' } : null,
  };
}

/** 이 진입이 flow의 start로 일으키는 다른 출발점의 것이면 그 출발점. */
const owner = (spec: Spec, trigger: string, entry: string): string =>
  (spec.flows?.[trigger] ?? []).map((s) => s.start).find((s) => s !== undefined && spec.triggers?.[s]?.entry.includes(entry) && spec.triggers[s].answer === undefined) ?? trigger;

// ---- 본 것 ----
export interface Call { op: string; args: Args; during: string; result?: unknown; procedures: string[]; inner: string[]; last: { proc: string; step: number } | null }
export interface Change { table: string; id: string; kind: 'new' | 'gone' | 'changed'; columns: Record<string, [Values[string] | undefined, Values[string] | undefined]> }
export interface Report {
  move: Move; at: string; calls: Call[]; changes: Change[];
  /** hook이 agent에게 넘긴 글 */
  told: { hook: string; text: string }[];
  /** op의 결과와 오류 */
  results: { line: string; result?: unknown; error?: string }[];
  notes: string[];
  /** 한 걸음 안에서 여러 번 바뀐 enum column이 지나간 값들. 앞뒤의 차이(changes)에는 나오지 않는다 */
  passed: { table: string; id: string; column: string; values: Values[string][] }[];
  /** 부른 명령이 누구의 선택이고, 그때 그 선택이 열려 있었는가 */
  chosen: { by: string; actor: string; open: boolean; asked: boolean; options: string[] } | null;
  /** 명령을 부른 세션. 사람이 직접 쳤거나 알 수 없으면 null이고, 성격으로 판정하지 않는다 */
  caller: string | null;
  /** 돈 출발점들과 hook이 읽은 환경 변수의 이름 */
  ran: string[]; env: string[];
}
/** 지금 고를 수 있는 선택. silent면 선택지를 알려 줄 글이 이번에 나오지 않았다 */
export interface Choice { trigger: string; actor: string; options: string[]; source: string[]; silent: boolean }
export interface Condition { text: string; seenBy: string[]; items: string[] }
export interface Candidate { value: string; label: string }
export type Tables = Map<string, { keys: string[]; rows: Values[] }>;

export class World {
  readonly spec: Spec;
  moves: Move[] = [];
  reports: Report[] = [];
  private board!: DatabaseSync;
  private local!: DatabaseSync;
  private clock = START;
  private open = new Map<string, Choice[]>();
  private queue: Promise<unknown> = Promise.resolve();
  private landings: Landing[] = [];

  constructor(spec: Spec) { this.spec = spec; this.reset(); }

  private reset(): void {
    if (this.board) this.close();
    this.board = new DatabaseSync(':memory:');
    this.local = new DatabaseSync(':memory:');
    this.board.exec(readFileSync(SCHEMA, 'utf8'));
    this.local.exec(LOCAL_SCHEMA);
    onLanded(this.board, Object.values(this.spec.procedures ?? {}).flatMap((p) => p.steps.flatMap((s) => s.move ?? [])).filter((c, i, all) => all.indexOf(c) === i), (l) => { this.landings.push(l); });
    Object.assign(this, { moves: [], reports: [], clock: START, open: new Map() });
  }
  close(): void { this.board.close(); this.local.close(); }

  get now(): string { return new Date(this.clock).toISOString(); }
  private get host(): string { return this.spec.sample?.bindings['host']?.[0] ?? ''; }

  /** 걸음 하나를 한다. 앞의 걸음이 끝난 뒤에 돈다. */
  step(move: Move): Promise<Report> {
    const run = this.queue.then(() => this.take(move));
    this.queue = run.catch(() => {});
    return run;
  }
  async play(moves: Move[]): Promise<Report[]> {
    const out: Report[] = [];
    for (const m of moves) out.push(await this.step(m));
    return out;
  }
  /** 처음부터 n걸음까지만 한 상태로 되돌린다. 걸음이 같으면 결과도 같으므로 다시 돌린다. */
  async rewind(n: number): Promise<void> {
    await this.queue;
    const moves = this.moves.slice(0, Math.max(0, n));
    this.reset();
    await this.play(moves);
  }

  private async take(move: Move): Promise<Report> {
    const plan = planOf(this.spec, move), registry = await ops();   // 칸이 비었으면 아무것도 바꾸지 않고 여기서 실패한다
    this.clock += move.after * 60000;
    const before = this.tables(), report: Report = { move, at: this.now, calls: [], changes: [], told: [], results: [], notes: [], passed: [], chosen: this.chosen(move), caller: this.caller(move), ran: [], env: [] };
    let during = move.on ?? '';
    this.landings = [];
    const store: Store = {
      board: this.board, local: this.local, now: this.now, host: this.host, spec: this.spec,
      returned: (result) => { const c = report.calls.at(-1); if (c) c.result = result; },
      called: (op, args) => { report.calls.push({ op, args, during, procedures: [], inner: [], last: null }); },
      trace: ({ proc, step, top }) => {
        const c = report.calls.at(-1);
        if (!c) return;
        c.last = { proc, step };
        if (step !== 0) return;
        const list = top ? c.procedures : c.inner;
        if (!list.includes(proc)) list.push(proc);
      },
    };
    useStore(store);
    try {
      let asked = false;
      const hook = async (name: string, input: unknown, given: Record<string, string>, on: string) => {
        during = on;
        report.ran.push(on);
        const env = new Proxy(given, { get(o, k, self) { if (typeof k === 'string' && !report.env.includes(k)) report.env.push(k); return Reflect.get(o, k, self); } });
        const out = await runHook(name, JSON.stringify(input), {
          env, ps: () => new Map(), spawnSummary: () => { asked = true; }, runClaude: async () => plan.next?.answer ?? '',
          log: (n, e) => { report.notes.push(`hook ${n ?? ''}이(가) 실패했다: ${e instanceof Error ? e.message : String(e)}`); },
        });
        const text = out ? getOpt(getOpt(JSON.parse(out), 'hookSpecificOutput'), 'additionalContext') : undefined;
        if (typeof text === 'string' && text) report.told.push({ hook: name, text });
      };
      for (const l of plan.launches) {
        if ('hook' in l) await hook(l.hook, l.input, l.env, l.during);
        else await this.cli(l.argv, registry, report);
      }
      if (asked && plan.next) await hook(plan.next.hook, {}, {}, plan.next.during);
    } finally { useStore(null); }
    report.changes = changesOf(before, this.tables());
    report.passed = passedIn(this.landings);
    if (move.on !== undefined) this.offer(move.on, move.with ?? {}, report);
    if (!report.calls.length && !report.results.length && !report.notes.length && (move.op ?? move.on) !== undefined) report.notes.push('부른 op가 없다');
    this.moves.push(move);
    this.reports.push(report);
    return report;
  }

  private async cli(argv: string[], registry: Record<string, unknown>, report: Report): Promise<void> {
    const line = argv.join(' ');
    try {
      const from = askedOf(argv), { name, args } = resolve(from.argv, registry);
      if (this.spec.ops?.[name]?.outside) { report.notes.push(`${name}은(는) DB 밖의 파일을 다루므로 여기서는 부르지 않는다`); return; }
      report.results.push({ line, result: await callFrom(report.caller ?? undefined, from.asked, name, args) });
    } catch (e) {
      report.results.push({ line, error: e instanceof KogumaError ? `${e.code}: ${e.message}` : `internal: ${e instanceof Error ? e.message : String(e)}` });
    }
  }

  /** 이 명령을 부른 세션: as, 없으면 by를 마지막으로 일으킨 세션. */
  private caller({ op, by, as }: Move): string | null {
    if (op === undefined || by === undefined || this.spec.triggers?.[by]?.direct) return null;
    return as ?? this.moves.findLast((m) => m.on === by)?.with?.[this.spec.sim?.session ?? ''] ?? null;
  }

  /** 이 명령을 고른 쪽과, 그때 이 명령의 세션에 열려 있던 선택. */
  private chosen(move: Move): Report['chosen'] {
    const { op, by } = move, t = by === undefined ? undefined : this.spec.triggers?.[by];
    if (op === undefined || by === undefined || !t) return null;
    const { argv: words, asked } = askedOf(argvOf(op));
    if (t.direct || asked) return { by, actor: t.actor, open: true, asked, options: [] };
    const all = [...this.open].filter(([s]) => words.includes(s)).flatMap(([, c]) => c), here = all.length ? all : [...this.open.values()].flat();
    const mine = here.filter((c) => c.trigger === by && !c.silent), found = mine.find((c) => offers(this.spec, c.options, op));
    const actor = found?.actor ?? (this.spec.flows?.[by] ?? []).find((s) => s.options && offers(this.spec, s.options, op))?.choice ?? t.actor;
    return { by, actor, open: !!found, asked, options: found?.options ?? [] };
  }

  /** 이 출발점이 연 선택을 그 세션에 적는다. 글을 내는 port가 없는 선택(파일이 알려 주는 대화)은 다음 선택이 열려도 남는다. */
  private offer(trigger: string, given: Record<string, string>, report: Report): void {
    const session = given[this.spec.sim?.session ?? ''], ports = this.spec.ports ?? {};
    const steps = (this.spec.flows?.[trigger] ?? []).filter((s): s is FlowStep & { choice: string } => s.choice !== undefined);
    if (session === undefined || !steps.length) return;
    const voiced = (source: string[]) => source.some((s) => ports[s]?.text);
    const made = steps.map((s): Choice => ({
      trigger, actor: s.choice, options: s.options ?? [], source: s.source ?? [], silent: voiced(s.source ?? []) && !report.told.length,
    }));
    this.open.set(session, [...made, ...(this.open.get(session) ?? []).filter((c) => c.trigger !== trigger && !voiced(c.source))]);
  }
  choices(session: string): Choice[] { return this.open.get(session) ?? []; }

  /** 두 DB의 모든 table. */
  tables(): Tables {
    const out: Tables = new Map();
    for (const db of [this.board, this.local]) {
      for (const { name } of db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite%' ORDER BY rowid").all()) {
        const table = String(name);
        const keys = db.prepare('SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk').all(table).map((r) => String(r['name']));
        out.set(table, { keys, rows: db.prepare(`SELECT * FROM ${table} ORDER BY ${keys.join(', ') || 'rowid'}`).all() });
      }
    }
    return out;
  }

  /** 칸에 넣을 수 있는 값: 명세의 values(지금 상태에서 읽는다)가 없으면 표본의 값. */
  candidates(hole: string): Candidate[] {
    const sim = this.spec.sim, sql = sim?.values[hole];
    if (sql !== undefined) return ask(this.board, this.spec, sql, this.env()).map((r) => ({ value: String(r['value']), label: String(r['label'] ?? '') }));
    if (hole === sim?.fresh) return [{ value: this.fresh(), label: '새로 만든다' }];
    return (this.spec.sample?.bindings[hole] ?? []).map((value) => ({ value, label: '' }));
  }
  private env() { return { now: this.now, host: this.host }; }

  /** 지금까지 나온 세션. 아직 행이 없는 것도 든다. */
  sessions(): string[] {
    const { session = '', fresh = '' } = this.spec.sim ?? {};
    return [...new Set([...this.candidates(session).map((c) => c.value), ...this.moves.flatMap((m) => [m.with?.[session], m.with?.[fresh]]).filter((x) => x !== undefined)])].sort();
  }
  fresh(taken: string[] = []): string {
    const used = new Set([...this.sessions(), ...taken]);
    for (let i = 0; ; i++) {
      const name = String.fromCharCode(65 + (i % 26)) + (i < 26 ? '' : String(Math.floor(i / 26)));
      if (!used.has(name)) return name;
    }
  }

  /** 시간이 지나는 것만으로 참이 되는 조건과, 지금 그것이 참인 것들. */
  conditions(): Condition[] {
    return Object.values(this.spec.flows ?? {}).flat().flatMap((s): Condition[] => {
      if (s.condition === undefined) return [];
      const given = Object.assign({}, ...Object.entries(s.given ?? {}).map(([k, e]) => ({ [k]: ask(this.board, this.spec, `SELECT (${e}) AS v`, this.env())[0]?.['v'] ?? null })));
      let rows: Values[] = [];
      try { rows = ask(s.store === 'local' ? this.local : this.board, this.spec, s.holds ?? '', this.env(), given); } catch (e) {
        // local.db의 표는 처음 쓸 때 생긴다
        if (s.store !== 'local' || !(e instanceof Error) || !e.message.startsWith('no such table')) throw e;
      }
      return [{ text: s.condition, seenBy: s.seen_by ?? [], items: rows.map((r) => String(Object.values(r)[0])) }];
    });
  }

  save(title: string): string { return stringify({ title, steps: this.moves.map(({ after, ...m }) => ({ ...(after ? { after } : {}), ...m })) }, { lineWidth: 0 }); }
}

/** 같은 자리가 두 번 넘게 바뀐 것만. */
function passedIn(landings: Landing[]): Report['passed'] {
  const out = new Map<string, Report['passed'][number]>();
  for (const { column: c, id, was, value, inserted } of landings) {
    const [table = '', column = ''] = c.split('.'), found = out.get(`${c} ${id}`);
    if (found) found.values.push(value); else out.set(`${c} ${id}`, { table, id, column, values: inserted ? [value] : [was, value] });
  }
  return [...out.values()].filter((p) => p.values.length > 2);
}

export function changesOf(before: Tables, after: Tables): Change[] {
  const out: Change[] = [];
  for (const [table, { keys, rows }] of after) {
    const id = (r: Values) => keys.map((k) => String(r[k])).join(',');
    const old = new Map((before.get(table)?.rows ?? []).map((r) => [id(r), r]));
    for (const r of rows) {
      const was = old.get(id(r));
      old.delete(id(r));
      const columns = Object.fromEntries(Object.keys(r).filter((c) => (was ? was[c] !== r[c] : r[c] !== null)).map((c): [string, Change['columns'][string]] => [c, [was?.[c], r[c]]]));
      if (!was || Object.keys(columns).length) out.push({ table, id: id(r), kind: was ? 'changed' : 'new', columns });
    }
    for (const [k, r] of old) out.push({ table, id: k, kind: 'gone', columns: Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null).map(([c, v]) => [c, [v, undefined]])) });
  }
  return out;
}

// ---- 글로 ----
export const cellText = (v: Values[string] | undefined): string => (v === null || v === undefined ? '-' : String(v));
export const CHANGE_KO: Record<Change['kind'], string> = { new: '새 행', gone: '지움', changed: '바뀜' };

export function moveText(spec: Spec, m: Move): string {
  const time = m.after ? `${spanText(m.after)} 뒤` : '';
  const what = m.op ?? (m.on === undefined ? '' : `${m.on}${Object.entries(m.with ?? {}).map(([k, v]) => ` ${k}=${v.replace(/\s+/g, ' ')}`).join('')}`);
  const direct = m.by !== undefined && spec.triggers?.[m.by]?.direct;
  return [time, what && `${direct ? '[직접 입력] ' : ''}${what}`].filter(Boolean).join(', ') || '그대로';
}
export function spanText(min: number): string {
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
  return [d ? `${d}일` : '', h ? `${h}시간` : '', m || !min ? `${m}분` : ''].filter(Boolean).join(' ');
}
/** op마다 언제나 도는 것(flow의 run 가운데 if가 없는 것)은 뺀다. 결과에서는 명세의 sim.result에 적힌 것만 보인다. */
export function callText(spec: Spec, c: Call): string {
  const always = Object.values(spec.flows ?? {}).flat().flatMap((s) => (s.run !== undefined && s.if === undefined ? [s.run] : []));
  const procedures = c.procedures.filter((p) => !always.includes(p)), result = (spec.sim?.result ?? []).flatMap((k) => { const v = getOpt(c.result, k); return v == null ? [] : [`${k}=${String(v)}`]; });
  return [`${c.op}${procedures.length ? `: ${procedures.join(', ')}` : ''}`, ...(c.inner.length ? [`(안에서 ${c.inner.join(', ')})`] : []), ...(result.length ? [`=> ${result.join(', ')}`] : [])].join('  ');
}
export const passedText = (p: Report['passed'][number]): string => `${p.table} ${p.id} ${p.column}: ${p.values.map(cellText).join(' -> ')}`;
/** 누가 고른 것인가, 그때 고를 수 있던 것은 무엇인가. */
export function chosenText(spec: Spec, r: Report): string | null {
  const { chosen: c } = r;
  if (!c) return r.move.op === undefined ? null : '누가 불렀는지 적혀 있지 않다';
  if (spec.triggers?.[c.by]?.direct) return `${c.actor}가 직접 쳤다 (${c.by})`;
  if (c.asked) return `${c.actor}가 대화에서 직접 시켰다 (${c.by})`;
  return c.open ? `${c.actor}의 선택 (${c.by}). 고를 수 있던 것 ${c.options.length}개: ${c.options.join(' | ')}` : `${c.actor}의 선택 (${c.by}). 이 scenario에서 그 선택이 열린 적은 없다(미리 있던 일로 본다)`;
}
/** 오류로 멈춘 step과 그 조건. */
export function stoppedText(spec: Spec, r: Report): string | null {
  const last = r.calls.at(-1)?.last, step = last ? spec.procedures?.[last.proc]?.steps[last.step - 1] : undefined;
  return last && step?.fail ? `멈춘 곳: ${last.proc} #${last.step}${step.when === undefined ? '' : `, 조건: ${step.when.trim().replace(/\s+/g, ' ')}`}` : null;
}
export function changeText(c: Change): string {
  const columns = Object.entries(c.columns).map(([k, [a, b]]) => (c.kind === 'new' ? `${k}=${cellText(b)}` : c.kind === 'gone' ? `${k}=${cellText(a)}` : `${k}: ${cellText(a)} -> ${cellText(b)}`));
  return `${c.table} ${c.id} (${CHANGE_KO[c.kind]})  ${columns.join(', ')}`;
}

export const SILENT = 'hook이 agent에게 넘긴 글: 없음';
/** hook이 돌았는데 agent에게 넘긴 글이 없다. */
export const silent = (spec: Spec, r: Report): boolean => !r.told.length && r.move.on !== undefined && !!spec.triggers?.[r.move.on]?.input.length;

/** 이보다 긴 글은 접는다 */
const FOLD = 15;

export function reportText(spec: Spec, r: Report, n: number, full = false): string {
  const told = r.told.flatMap(({ hook, text }) => [`  hook ${hook}이(가) agent에게 넘긴 글:`, ...folded(text.split('\n'), full).map((l) => `    | ${l}`)]);
  const who = chosenText(spec, r), stopped = r.results.some((x) => x.error !== undefined) ? stoppedText(spec, r) : null;
  return [
    `${n}. ${r.at}  ${moveText(spec, r.move)}`,
    ...(who ? [`  ${who}`] : []),
    ...r.calls.map((c) => `  op ${callText(spec, c)}`),
    ...r.changes.map((c) => `  ${changeText(c)}`), ...r.passed.map((p) => `  이 걸음 안에서 지나간 값: ${passedText(p)}`), ...told, ...(silent(spec, r) ? [`  ${SILENT}`] : []),
    ...r.results.map((x) => (x.error === undefined ? `  결과: ${JSON.stringify(x.result)}` : `  오류: ${x.error}`)),
    ...(stopped ? [`  ${stopped}`] : []), ...r.notes.map((x) => `  ${x}`),
  ].join('\n');
}
const folded = (lines: string[], full: boolean): string[] =>
  (full || lines.length <= FOLD ? lines : [...lines.slice(0, 1), `(${lines.length - 1}줄을 접었다. --full로 편다)`]);
