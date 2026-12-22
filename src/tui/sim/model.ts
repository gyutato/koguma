// simulator 화면의 상태와 키 처리. 무엇을 일으킬 수 있고 무엇을 채워야 하는지는 전부 명세와 World에서 읽는다.
// 여기에 koguma의 규칙이나 이름을 적지 않는다.
import type { Gap } from '../../spec/check.ts';
import { NOTHING, parseForm, parseLine, quote, show, type Command, type Value } from '../../spec/command.ts';
import type { Move, Spec } from '../../spec/engine.ts';
import { holesOf, spanText, type Candidate, type Condition, type Report, type Tables, type World } from '../../spec/world.ts';

export const PANES = ['event', 'report', 'state', 'time', 'gaps', 'log'] as const;
export type Pane = (typeof PANES)[number];

// ---- 일으킬 수 있는 것 ----
export type Item =
  | { kind: 'head'; text: string; note?: string; bad?: boolean }
  /** 출발점 */
  | { kind: 'trigger'; name: string; note: string }
  /** 열린 선택이 권하는 명령. blocked면 고를 수 없는 까닭 */
  | { kind: 'option'; form: string; by: string; blocked: string | null }
  /** 사람이 terminal에서 직접 치는 명령 */
  | { kind: 'direct'; form: string; by: string; gaps: string[] };

/** 맹점 목록에서 이름 word로 시작하는 줄이 있는 항목의 제목들 */
const titlesOf = (gaps: Gap[] | null, word: string): string[] => (gaps ?? []).filter((g) => g.items.some((i) => i.split(/[\s:]/)[0] === word)).map((g) => g.title.replace(/ \(.*$/, ''));

/** 이 세션의 행이 지금 가진 값 가운데 맹점에 "table.column = 값"으로 올라 있는 것. 왜 조용한지를 보인다. */
export function stuckOn(tables: Tables, session: string, gaps: Gap[] | null): string[] {
  return (gaps ?? []).flatMap((g) => g.items.flatMap((i) => {
    const m = /^(\w+)\.(\w+) = (\S+)/.exec(i), t = tables.get(m?.[1] ?? ''), key = t?.keys[0];
    return m && t && key !== undefined && t.rows.some((r) => r[key] === session && r[m[2] ?? ''] === m[3]) ? [`${m[0]}: ${g.title}`] : [];
  }));
}

export function itemsOf(world: World, session: string, gaps: Gap[] | null): Item[] {
  const { spec } = world, out: Item[] = [], choices = world.choices(session), stuck = stuckOn(world.tables(), session, gaps);
  if (!choices.length) out.push({ kind: 'head', text: `세션 ${session}의 선택: 아직 없다`, note: '입력 같은 출발점을 일으키면 그때 고를 수 있는 것이 여기 나온다' });
  for (const c of choices) {
    const blocked = c.silent ? '이번에 hook이 넘긴 글이 없어서 이 선택지를 알려 준 곳이 없다' : null;
    out.push({ kind: 'head', text: `세션 ${session}의 선택: ${c.actor}가 고른다 (${c.trigger})`, note: blocked ? `고를 수 없다. ${blocked}. 같은 명령은 아래 직접 입력에만 있다${stuck.map((x) => `. 맹점 ${x}`).join('')}` : `알려 주는 곳: ${c.source.join(', ')}`, bad: blocked !== null });
    for (const form of c.options) out.push({ kind: 'option', form, by: c.trigger, blocked: form === NOTHING ? null : blocked });
  }
  out.push({ kind: 'head', text: '출발점' });
  for (const [name, t] of Object.entries(spec.triggers ?? {})) out.push({ kind: 'trigger', name, note: [t.actor, ...t.entry].join(', ') });
  const by = Object.entries(spec.triggers ?? {}).find(([, t]) => t.direct)?.[0];
  if (by !== undefined) {
    out.push({ kind: 'head', text: `직접 입력 (${by})`, note: '알려 주는 글이 없다. 사람이 명령을 알고 terminal에서 쳐야만 일어난다' });
    for (const [op, d] of Object.entries(spec.ops ?? {})) for (const f of d.forms.length ? d.forms : ['']) out.push({ kind: 'direct', form: `${op.replace('.', ' ')} ${f}`.trim(), by, gaps: titlesOf(gaps, op) });
  }
  return out;
}

/** 오류를 낸 자리가 읽는 column 가운데 맹점에 올라 있는 것. 왜 언제나 실패하는지를 보인다. */
export function relatedGaps(spec: Spec, r: Report, gaps: Gap[] | null): string[] {
  const last = r.calls.at(-1)?.last, proc = last ? spec.procedures?.[last.proc] : undefined;
  if (!last || !proc || !r.results.some((x) => x.error !== undefined)) return [];
  // view를 읽으면 그 view가 읽는 것까지 본다
  const words = (steps: unknown) => {
    const out = new Set(JSON.stringify(steps).match(/\w+/g));
    for (const w of out) for (const x of JSON.stringify(spec.views?.[w] ?? '').match(/\w+/g) ?? []) out.add(x);
    return out;
  };
  const seek = (read: Set<string>) => (gaps ?? []).flatMap((g) => g.items.filter((i) => { const m = /^\w+\.(\w+)(\s|$)/.exec(i); return m?.[1] !== undefined && read.has(m[1]) && !/ = /.test(i) && !spec.ops?.[i.split(/[\s:]/)[0] ?? '']; }).map((i) => `${i}: ${g.title.replace(/ \(.*$/, '')}`));
  const near = seek(words(proc.steps[last.step - 1] ?? {}));
  return near.length ? near : seek(words(proc.steps.slice(0, last.step)));
}

// ---- 칸 채우기 ----
export interface Field { label: string; optional: boolean; candidates: Candidate[]; value: string | null }
export interface Form { title: string; fields: Field[]; at: number; build: (values: (string | null)[]) => Request }
export type Request = { move: Move } | { save: { file: string; title: string } };

const MINUTES = [1, 10, 60, 360, 1440, 10080];

function field(world: World, session: string, label: string, hole: string, optional: boolean): Field {
  const own = hole === world.spec.sim?.session, found = hole === world.spec.sim?.fresh ? [{ value: world.fresh([session]), label: '새로 만든다' }] : world.candidates(hole);
  const candidates = own && !found.some((c) => c.value === session) ? [{ value: session, label: '지금 세션' }, ...found] : found;
  return { label, optional, candidates, value: own ? session : optional ? null : candidates[0]?.value ?? '' };
}

export function triggerForm(world: World, session: string, name: string): Form {
  if (isClock(world.spec, name)) {
    const candidates = MINUTES.map((n) => ({ value: String(n), label: spanText(n) }));
    return { title: name, at: 0, fields: [{ label: '지난 분', optional: false, candidates, value: '1' }], build: ([v]) => ({ move: { after: minutes(v), on: name } }) };
  }
  const holes = holesOf(world.spec, name);
  return {
    title: name, at: 0, fields: holes.map((h) => field(world, session, `<${h.name}>`, h.name, h.optional)),
    build: (values) => {
      const given = Object.fromEntries(holes.flatMap((h, i): [string, string][] => { const v = values[i]; return v == null ? [] : [[h.name, v]]; }));
      return { move: { after: 0, on: name, ...(holes.length ? { with: given } : {}) } };
    },
  };
}
function minutes(v: string | null | undefined): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || !v) throw new Error('지난 분은 0 이상의 수여야 합니다');
  return n;
}
/** 시간의 조건을 가진 출발점: 시계를 미는 것이 곧 일으키는 것이다 */
export const isClock = (spec: Spec, name: string): boolean => (spec.flows?.[name] ?? []).some((s) => s.condition !== undefined);

/** 명령 줄의 꼴 하나. 같은 이름의 칸이라도 자리마다 따로 채운다. */
export function commandForm(world: World, session: string, form: string, by: string): Form {
  const names = Object.keys(world.spec.ops ?? {}), found = parseLine(form, names);
  if (!found) throw new Error(`명령으로 읽을 수 없다: ${form}`);
  const c: Command = parseForm(found.op, form.split(' ').slice(found.op.split('.').length).join(' '));
  const as = world.spec.triggers?.[by]?.direct ? {} : { as: session };
  const fields: Field[] = [], filled: ((v: (string | null)[]) => Value | null | undefined)[] = [];
  const slot = (value: Value | null, optional: boolean, label: string) => {
    if (value?.dynamic) {
      const i = fields.push(field(world, session, `${label}${value.text}`, value.text.slice(1, -1), optional)) - 1;
      filled.push((v) => { const x = v[i]; return x == null ? undefined : { text: quote(x), dynamic: false }; });
    } else if (optional) {
      const i = fields.push({ label: label.trim() || value?.text || '', optional: true, candidates: [{ value: '넣는다', label: '' }], value: null }) - 1;
      filled.push((v) => (v[i] == null ? undefined : value));
    } else filled.push(() => (value ? { ...value, text: quote(value.text) } : null));
  };
  for (const w of c.words) slot(w.value, w.optional, '');
  for (const o of c.options) slot(o.value, o.optional, `--${o.name.replaceAll('_', '-')} `);
  return {
    title: form, at: 0, fields,
    build: (values) => {
      const words = c.words.flatMap((w, i) => { const v = filled[i]?.(values); return v ? [{ ...w, value: v }] : []; });
      const options = c.options.flatMap((o, i) => { const v = filled[c.words.length + i]?.(values); return v === undefined ? [] : [{ ...o, value: v }]; });
      return { move: { after: 0, op: show({ op: c.op, words, options }), by, ...as } };
    },
  };
}

export const saveForm = (n: number): Form => ({
  title: '지금까지의 걸음을 scenario 파일로 저장', at: 0,
  fields: [{ label: '파일', optional: false, candidates: [], value: `koguma-scenario-${n}.yaml` }, { label: '제목', optional: false, candidates: [], value: `simulator에서 저장한 ${n}걸음` }],
  build: ([file, title]) => ({ save: { file: file ?? '', title: title ?? '' } }),
});

/** 다 채웠으면 일으킬 것, 아니면 모자란 칸의 글 */
export function submit(f: Form): Request | string {
  const lack = f.fields.find((x) => !x.optional && !x.value);
  if (lack) return lack.candidates.length ? `${lack.label}의 값이 없다` : `${lack.label}에 넣을 수 있는 값이 지금 상태에는 없다`;
  try { return f.build(f.fields.map((x) => x.value)); } catch (e) { return e instanceof Error ? e.message : String(e); }
}

export type FormKey = { text?: string; name?: 'up' | 'down' | 'left' | 'right' | 'erase' };
export function editForm(f: Form, k: FormKey): Form {
  const n = f.fields.length, cur = f.fields[f.at];
  if (!cur) return f;
  if (k.name === 'up' || k.name === 'down') return { ...f, at: (f.at + (k.name === 'up' ? n - 1 : 1)) % n };
  let value = cur.value;
  if (k.name === 'left' || k.name === 'right') {
    const all: (string | null)[] = [...(cur.optional ? [null] : []), ...cur.candidates.map((c) => c.value)];
    if (!all.length) return f;
    const i = all.indexOf(value), d = k.name === 'left' ? -1 : 1;
    value = all[i < 0 ? 0 : (i + d + all.length) % all.length] ?? null;
  } else if (k.name === 'erase') value = [...(value ?? '')].slice(0, -1).join('') || (cur.optional ? null : '');
  // 후보에서 고른 값 위에 글을 치면 새로 적는 것이다
  else if (k.text) value = (cur.candidates.some((c) => c.value === value) ? '' : value ?? '') + k.text;
  return { ...f, fields: f.fields.map((x, i) => (i === f.at ? { ...x, value } : x)) };
}

// ---- 화면 상태 ----
export interface Ui {
  focus: Pane;
  /** 중간 폭에서 오른쪽 위에 보이는 pane */
  side: Pane;
  sel: number; top: Record<Pane, number>; session: string; form: Form | null; toast: string | null;
}
export const initialUi = (session: string): Ui => ({ focus: 'event', side: 'report', sel: 1, top: { event: 0, report: 0, state: 0, time: 0, gaps: 0, log: 0 }, session, form: null, toast: null });

export interface Snapshot { now: string; sessions: string[]; items: Item[]; report: Report | null; tables: Tables; conditions: Condition[]; moves: Move[]; gaps: Gap[] | null; spec: Spec }
export function snapshot(world: World, session: string, gaps: Gap[] | null): Snapshot {
  return {
    now: world.now, sessions: [...new Set([...world.sessions(), session])].sort(), items: itemsOf(world, session, gaps), report: world.reports.at(-1) ?? null,
    tables: world.tables(), conditions: world.conditions(), moves: [...world.moves], gaps, spec: world.spec,
  };
}

/** 고른 자리를 머리글이 아닌 줄로 맞춘다 */
export function settle(items: Item[], at: number, d: 1 | -1 = 1): number {
  const ok = (i: number) => items[i] !== undefined && items[i].kind !== 'head';
  const from = Math.min(Math.max(0, at), items.length - 1);
  for (let i = from; i >= 0 && i < items.length; i += d) if (ok(i)) return i;
  for (let i = from; i >= 0 && i < items.length; i -= d) if (ok(i)) return i;
  return from;
}
export function focusOn(ui: Ui, p: Pane): Ui { return { ...ui, focus: p, side: p === 'event' || p === 'state' ? ui.side : p }; }
