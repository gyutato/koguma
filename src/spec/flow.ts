// 부르는 쪽의 검사와 도달 계산: 선언(ops, ports, triggers, flows)이 실제와 맞는가, 직접 입력(direct)을 뺀 출발점에서 무엇이 닿는가.
// 무엇이 op이고 port이고 trigger인지는 전부 명세에서 읽는다.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { get, isArray } from '../narrow.ts';
import { NOTHING, argsOf, commandsIn, covers, holes, parseForm, parseLine, show } from './command.ts';
import type { Command } from './command.ts';
import type { FlowStep, PortDecl, Spec } from './engine.ts';
import { mayOf } from './role.ts';
import { crashed } from './sample.ts';
import type { Lab, Registry, Seen } from './sample.ts';

// build한 것의 맨 위(build/, dist/). 글(plugin/)은 그 바깥의 repo에 있다
const BUILT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = 'koguma';
const ANY = '*';
/** 글에서 사용자가 시킨 명령에 붙이는 옵션(role.ts) */
const ASKED = 'asked';

/** 출발점에서 op 하나나 procedure 하나에 이르는 길. seen은 그 명령 줄을 표본에서 돌려 본 것이다 */
export interface Path { trigger: string; how: string; op: string | null; command: Command | null; roots: Set<string>; fired: Set<string>; landed: Set<string>; by: Set<string> }

const union = <T>(sets: Iterable<Set<T>>): Set<T> => new Set([...sets].flatMap((s) => [...s]));
const direct = (spec: Spec, trigger: string) => !!spec.triggers?.[trigger]?.direct;

/** flow 안의 명령 줄 전부. */
function* linesOf(spec: Spec): Generator<{ at: string; trigger: string; step: FlowStep; line: string }> {
  for (const [trigger, steps] of Object.entries(spec.flows ?? {})) {
    for (const [i, step] of steps.entries()) {
      for (const line of [...(step.op !== undefined ? [step.op] : []), ...(step.options ?? [])]) {
        if (line !== NOTHING) yield { at: `${trigger} step ${i + 1}`, trigger, step, line };
      }
    }
  }
}

const formsOf = (spec: Spec, op: string): Command[] => (spec.ops?.[op]?.forms ?? []).map((f) => parseForm(op, f));

/** 이름과 모양: 선언한 것이 서로 맞고 실제로 있는가. */
export function declared(spec: Spec, registry: Registry): string[] {
  const out: string[] = [];
  const ops = spec.ops ?? {}, ports = spec.ports ?? {}, triggers = spec.triggers ?? {}, flows = spec.flows ?? {}, procedures = spec.procedures ?? {};
  const names = Object.keys(ops), bindings = spec.sample?.bindings ?? {};
  const holesIn = (at: string, c: Command) => { for (const h of holes(c)) if (!bindings[h]?.length) out.push(`${at}: <${h}>에 넣을 값이 sample의 bindings에 없다`); };
  for (const op of Object.keys(registry)) if (!ops[op]) out.push(`등록된 op가 명세의 ops에 없다: ${op}`);
  for (const [op, d] of Object.entries(ops)) {
    if (!registry[op]) out.push(`명세의 op가 등록되어 있지 않다: ${op}`);
    for (const p of d.runs) if (!procedures[p]) out.push(`op ${op}의 runs에 없는 procedure: ${p}`);
    if (d.outside && d.runs.length) out.push(`op ${op}: outside인 op는 표본에서 부르지 않아 runs를 확인할 수 없다`);
    if (!d.forms.length) out.push(`op ${op}에 부르는 꼴(forms)이 없다`);
    // write인 op만 쓰기 transaction으로 돌고 rev를 올린다
    if (!d.outside && registry[op] && !!registry[op].write !== d.runs.length > 0) out.push(`op ${op}: ${d.runs.length ? 'procedure를 부르는데 write가 아니다' : 'write인데 부르는 procedure가 없다'}`);
    for (const f of formsOf(spec, op)) holesIn(`op ${op}`, f);
  }
  for (const [name, p] of Object.entries(ports)) {
    if (!existsSync(join(BUILT, p.adapter.replace(/\.tsx?$/, '.js')))) out.push(`port ${name}의 adapter가 없다: ${p.adapter}`);
    if (p.text && !ops[p.text.of]) out.push(`port ${name}의 text.of가 op가 아니다: ${p.text.of}`);
    if (!Object.values(flows).flat().some((s) => s.port === name)) out.push(`port ${name}를 쓰는 flow가 없다`);
  }
  for (const t of Object.keys(triggers)) if (!flows[t]) out.push(`trigger ${t}의 flow가 없다`);
  for (const [t, steps] of Object.entries(flows)) {
    if (!triggers[t]) out.push(`flow ${t}의 trigger가 triggers에 없다`);
    steps.forEach((s, i) => {
      const at = `${t} step ${i + 1}`;
      if (s.port !== undefined && !ports[s.port]) out.push(`${at}: 없는 port ${s.port}`);
      if (s.run !== undefined && !procedures[s.run]) out.push(`${at}: 없는 procedure ${s.run}`);
      if (s.start !== undefined && !triggers[s.start]) out.push(`${at}: 없는 trigger ${s.start}`);
      for (const n of s.seen_by ?? []) if (!ops[n] && !triggers[n]) out.push(`${at}: seen_by가 op도 trigger도 아니다: ${n}`);
    });
  }
  for (const { at, line } of linesOf(spec)) {
    if (line === ANY) continue;
    const c = parseLine(line, names);
    if (!c) { out.push(`${at}: op가 아닌 명령 줄: ${line}`); continue; }
    if (!formsOf(spec, c.op).some((f) => covers(f, c))) out.push(`${at}: op ${c.op}의 어느 꼴(forms)과도 맞지 않는다: ${line}`);
    holesIn(at, c);
  }
  return [...out, ...tabled(spec)];
}

/** 성격마다의 표(roles)가 op의 꼴, 선택지와 맞는가. */
function tabled(spec: Spec): string[] {
  const out: string[] = [], names = Object.keys(spec.ops ?? {}), kinds = spec.roles?.kinds ?? {};
  const choices = Object.entries(spec.flows ?? {}).flatMap(([t, steps]) => steps.flatMap((s, i) => (s.choice === undefined ? [] : [{
    at: `${t} step ${i + 1}`, roles: s.roles ?? [], options: (s.options ?? []).flatMap((line) => parseLine(line, names) ?? []),
  }])));
  for (const [kind, { may }] of Object.entries(kinds)) {
    const mine = mayOf(spec, kind), told = choices.filter((c) => c.roles.includes(kind)).flatMap((c) => c.options);
    for (const line of may) {
      const c = parseLine(line, names), at = `roles의 ${kind}`;
      if (!c) { out.push(`${at}: op가 아닌 명령 줄: ${line}`); continue; }
      if (!formsOf(spec, c.op).some((f) => covers(f, c))) out.push(`${at}: op ${c.op}의 어느 꼴(forms)과도 맞지 않는다: ${line}`);
      // 같은 줄이 둘이면 하나를 지워도 그 명령이 막히지 않는다
      if (mine.filter((x) => covers(x, c)).length > 1) out.push(`${at}: 다른 줄에 이미 들어 있다: ${line}`);
      if (spec.ops?.[c.op]?.runs.length && !told.some((o) => covers(c, o))) out.push(`${at}: 이 성격의 어느 선택에도 없는 명령이다: ${line}`);
    }
  }
  if (spec.roles) for (const { at, roles, options } of choices) {
    if (!roles.length) out.push(`${at}: 어느 성격의 선택인지(roles)가 없다`);
    for (const r of roles) if (!kinds[r]) out.push(`${at}: roles에 없는 성격: ${r}`);
    const may = roles.flatMap((r) => mayOf(spec, r));
    for (const o of options) if (!may.some((m) => covers(m, o))) out.push(`${at}의 선택지가 ${roles.join(', ')}의 표(roles)에 없다: ${show(o)}`);
  }
  return out;
}

/** op마다 forms를 다 불러, 실제로 부른 procedure가 runs와 같은지 본다. */
export function exercised(spec: Spec, lab: Lab): { violations: string[]; seen: Map<string, Seen[]> } {
  const violations = new Set<string>(), seen = new Map<string, Seen[]>();
  for (const [op, d] of Object.entries(spec.ops ?? {})) {
    const all = formsOf(spec, op).flatMap((f) => argsOf(f, spec.sample?.bindings ?? {}, true)).map((args) => lab.probe(op, args));
    seen.set(op, all);
    for (const s of all) if (crashed(s)) violations.add(`op ${op}: ${s.error instanceof Error ? s.error.message : String(s.error)}`);
    const called = union(all.map((s) => s.top));
    // op의 코드가 찾아보는 옵션과 forms에 적힌 옵션이 같은가. 인자를 통째로 넘기는 것(symbol, _)은 뺀다
    const asked = union(all.map((s) => s.asked)), written = new Set(formsOf(spec, op).flatMap((f) => f.options.map((o) => o.name)));
    if (all.length && !d.outside) {
      for (const k of asked) if (k !== '_' && !written.has(k)) violations.add(`op ${op}: 코드가 찾아보는 옵션이 forms에 없다: --${k.replaceAll('_', '-')}`);
      for (const k of written) if (!asked.has(k)) violations.add(`op ${op}: forms의 옵션을 코드가 찾아보지 않는다: --${k.replaceAll('_', '-')}`);
    }
    if (![...violations].some((v) => v.startsWith(`op ${op}:`))) for (const p of d.runs) if (!called.has(p)) violations.add(`op ${op}: runs의 ${p}를 어느 꼴로도 부르지 않는다`);
  }
  for (const { command, seen: s } of lab.steps) if (s.error !== undefined) violations.add(`sample의 "${show(command)}"가 실패했다: ${s.error instanceof Error ? s.error.message : String(s.error)}`);
  const around = union(lab.steps.map(({ command, seen: s }) => new Set([...s.top].filter((p) => !spec.ops?.[command.op]?.runs.includes(p)))));
  for (const p of new Set(Object.values(spec.flows ?? {}).flat().flatMap((s) => s.run ?? []))) if (!around.has(p)) violations.add(`flow의 run ${p}가 표본에서 한 번도 돌지 않았다`);
  return { violations: [...violations], seen };
}

/** 직접 입력이 아닌 출발점의 flow에 있는 명령 줄인가. */
export function flowing(spec: Spec): (c: Command) => boolean {
  const names = Object.keys(spec.ops ?? {});
  const lines = [...linesOf(spec)].filter((l) => !direct(spec, l.trigger)).flatMap((l) => parseLine(l.line, names) ?? []);
  return (c) => lines.some((l) => covers(l, c));
}

/** 출발점마다 닿는 op와 procedure. lab은 직접 입력을 뺀 표본이고, seen은 모든 명령을 넣은 표본에서 op마다 본 것이다. */
export function pathsOf(spec: Spec, lab: Lab, seen: Map<string, Seen[]>): Path[] {
  const names = Object.keys(spec.ops ?? {}), out: Path[] = [];
  const path = (trigger: string, how: string, op: string | null, command: Command | null, all: Seen[], roots = union(all.map((s) => s.top))): Path =>
    ({ trigger, how, op, command, roots, fired: union(all.map((s) => s.fired)), landed: union(all.map((s) => s.landed)), by: union(all.map((s) => s.by)) });
  for (const [trigger, steps] of Object.entries(spec.flows ?? {})) {
    for (const s of steps) {
      const cond = s.if === undefined ? '' : ` (${s.if})`;
      if (s.run !== undefined) {
        const p = s.run;
        const ran = lab.steps.filter((x) => x.seen.top.has(p)).map((x) => x.seen);
        // 표본의 step은 op와 섞여 돌므로, 돈 step 가운데 이 procedure의 것만 가져온다
        out.push({ ...path(trigger, `run ${p}${cond}`, null, null, [], new Set([p])), fired: new Set([...union(ran.map((x) => x.fired))].filter((f) => f.startsWith(`${p}#`))) });
      }
      for (const line of [...(s.op !== undefined ? [s.op] : []), ...(s.options ?? [])]) {
        if (line === NOTHING) continue;
        if (line === ANY) { for (const op of names) out.push(path(trigger, `${ANY}${cond}`, op, null, seen.get(op) ?? [])); continue; }
        const c = parseLine(line, names);
        if (!c) continue;
        const how = s.choice === undefined ? line : `${s.choice}의 선택: ${line}`;
        const all = argsOf(c, spec.sample?.bindings ?? {}, true).map((args) => lab.probe(c.op, args));
        // 표본의 step 가운데 이 명령 줄로 부를 수 있는 것도 이 길에서 일어날 수 있는 일이다
        for (const x of lab.steps) if (covers(c, x.command)) all.push({ ...x.seen, top: new Set([...x.seen.top].filter((p) => spec.ops?.[c.op]?.runs.includes(p))) });
        out.push(path(trigger, how + cond, c.op, c, all));
      }
    }
  }
  return out;
}

/** 이 procedure들에서 call로 이어지는 것 전부. */
export function closure(spec: Spec, roots: Iterable<string>): Set<string> {
  const out = new Set<string>(), todo = [...roots];
  for (let p = todo.pop(); p !== undefined; p = todo.pop()) {
    if (out.has(p)) continue;
    out.add(p);
    for (const s of spec.procedures?.[p]?.steps ?? []) if (s.call) todo.push(s.call);
  }
  return out;
}

export const indirect = (spec: Spec, paths: Path[]): Path[] => paths.filter((p) => !direct(spec, p.trigger));

/** 직접 입력으로만 줄 수 있는 옵션. 직접 입력이 아닌 길이 있는 op만 본다. */
export function idleOptions(spec: Spec, paths: Path[]): string[] {
  const used = new Map<string, Set<string>>();
  for (const { command: c } of indirect(spec, paths)) {
    if (!c) continue;
    const names = used.get(c.op) ?? new Set();   // 옵션 없이 부르는 op도 닿는 op다
    for (const o of c.options) names.add(o.name);
    used.set(c.op, names);
  }
  return [...used].flatMap(([op, names]) => {
    const idle = [...new Set(formsOf(spec, op).flatMap((f) => f.options.map((o) => o.name)))].filter((n) => !names.has(n));
    return idle.length ? [`${op}: ${idle.map((n) => `--${n.replaceAll('_', '-')}`).join(', ')}`] : [];
  });
}

/** 값 안의 글 가운데 그대로 명령 줄인 것. */
function linesIn(v: unknown, ops: readonly string[]): Command[] {
  if (typeof v === 'string') { const c = v.includes(' ') ? parseLine(v, ops) : null; return c ? [c] : []; }
  if (typeof v !== 'object' || v === null) return [];
  return (isArray(v) ? v : Object.values(v)).flatMap((x) => linesIn(x, ops));
}

/** 글을 내는 port(text)의 실제 함수. op의 결과를 받아 with마다 글을 낸다. */
async function teller(port: PortDecl): Promise<((result: unknown) => string[]) | null> {
  const { text } = port;
  if (!text) return null;
  const fn = get(await import(pathToFileURL(join(BUILT, port.adapter.replace(/\.tsx?$/, '.js'))).href), text.export);
  return typeof fn === 'function' ? (r) => text.with.map((opts) => String(fn(r, opts))) : null;
}

/** 어떤 enum 값이 되면, 글을 내던 port가 그 자리에서 아무 글도 내지 않는가. 표본의 행을 모두 그 값으로 바꿔 보고 견준다.
 * 그 값과 다른 column이 맞지 않아 op가 오류로 끝난 것은 침묵으로 세지 않는다. */
export async function silenced(spec: Spec, lab: Lab, en: Record<string, string[]>): Promise<string[]> {
  const out: string[] = [];
  for (const [name, port] of Object.entries(spec.ports ?? {})) {
    const tell = await teller(port), op = port.text?.of;
    if (!tell || op === undefined) continue;
    const calls = formsOf(spec, op).flatMap((f) => argsOf(f, spec.sample?.bindings ?? {}, false));
    const speaks = () => calls.map((args) => { const s = lab.probe(op, args); return s.error !== undefined || tell(s.result).some(Boolean); });
    const before = speaks();
    for (const [column, values] of Object.entries(en)) {
      const [table, c] = column.split('.');
      for (const v of values) {
        const after = lab.within(`UPDATE ${table} SET ${c} = '${v}'`, speaks), lost = before.filter((b, i) => b && !after[i]).length;
        if (lost) out.push(`${column} = ${v}  (${name}가 ${op}마다 내던 글 ${before.filter(Boolean).length}건 가운데 ${lost}건이 없어진다)`);
      }
    }
  }
  return out;
}

/** source 하나가 알려 주는 명령들. */
async function told(spec: Spec, source: string, results: (op: string) => unknown[]): Promise<Command[] | string> {
  const names = Object.keys(spec.ops ?? {}), port = spec.ports?.[source];
  if (spec.ops?.[source]) return results(source).flatMap((r) => linesIn(r, names));
  if (port?.text) {
    const tell = await teller(port);
    return tell ? results(port.text.of).flatMap((r) => tell(r).flatMap((t) => commandsIn(t, CLI, names))) : `port ${source}의 adapter에 함수 ${port.text.export}가 없다`;
  }
  const file = join(BUILT, '..', source);
  if (!existsSync(file)) return `source가 없다: ${source}`;
  const body = readFileSync(file, 'utf8');
  // CLI의 이름 바로 뒤의 낱말이 op도 다른 진입도 아니면 없는 명령을 적은 것이다
  const others = new Set(Object.values(spec.triggers ?? {}).flatMap((t) => t.entry.map((e) => e.split(' ')[0] ?? '')));
  for (const m of body.matchAll(new RegExp(`${CLI} ([a-z]+)(?: ([a-z]+))?`, 'g'))) {
    const [all, a = '', b = ''] = m;
    if (!names.includes(a) && !names.includes(`${a}.${b}`) && !others.has(a)) return `${source}에 없는 명령이 있다: ${all}`;
  }
  return commandsIn(body, CLI, names);
}

/** 글에 나오는 명령과 choice의 options를 견준다. 어긋나면 위반이다. */
export async function compared(spec: Spec, lab: Lab, seen: Map<string, Seen[]>): Promise<string[]> {
  const names = Object.keys(spec.ops ?? {}), out = new Set<string>();
  const results = (op: string) => [...(seen.get(op) ?? []), ...lab.steps.filter((s) => s.command.op === op).map((s) => s.seen)]
    .filter((s) => s.error === undefined).map((s) => s.result);
  const choices = Object.entries(spec.flows ?? {}).flatMap(([t, steps]) => steps.flatMap((s, i) => (s.choice === undefined ? [] : [{
    at: `${t} step ${i + 1}`, source: s.source ?? [], options: (s.options ?? []).filter((o) => o !== NOTHING).flatMap((line) => parseLine(line, names) ?? []),
  }])));
  const texts = new Map<string, Command[]>();
  for (const source of new Set(choices.flatMap((c) => c.source))) {
    const r = await told(spec, source, results);
    if (typeof r === 'string') out.add(r);
    else if (!r.length) out.add(`${source}에서 명령을 하나도 찾지 못했다`);
    texts.set(source, typeof r === 'string' ? [] : r);
  }
  // 글은 명령의 일부만 적기도 한다("`switch reason`을 부르지 않는다"). 적힌 것이 모두 어느 option에 있으면 맞은 것이다
  const loose = (c: Command): Command => ({ ...c, words: c.words.map((w) => ({ ...w, optional: true })), options: c.options.map((o) => ({ ...o, optional: true })) });
  for (const [source, all] of texts) {
    const asked = (c: Command) => c.options.some((o) => o.name === ASKED), commands = all.filter((c) => !asked(c));
    for (const c of all.filter(asked)) {
      const bare = { ...c, options: c.options.filter((o) => o.name !== ASKED) };
      if (!formsOf(spec, c.op).some((f) => covers(f, bare))) out.add(`${source}의 명령이 op의 어느 꼴(forms)과도 맞지 않는다: ${show(c)}`);
    }
    const options = choices.filter((c) => c.source.includes(source)).flatMap((c) => c.options);
    // 인자까지 그대로 부를 수 있는 꼴로 적혀 있으면 그 꼴이 선택지에 있어야 한다. 비슷한 선택지로 덮으면 글대로 부른 명령이 거절된다
    const whole = (c: Command) => c.words.length + c.options.length > 0 && formsOf(spec, c.op).some((f) => covers(f, c));
    for (const c of commands) if (!options.some((o) => covers(whole(c) ? o : loose(o), c))) out.add(`${source}의 명령이 flow의 선택지에 없다: ${show(c)}`);
  }
  // 거꾸로는 선택지가 반드시 요구하는 것이 글에 다 적혀 있어야 한다. 있을 수도 없을 수도 있는 것([..])은 묻지 않는다
  const needs = (o: Command, c: Command) => covers({ ...loose(c), words: c.words, options: c.options.map((x) => ({ ...x, optional: true })) },
    { ...o, words: o.words.filter((w) => !w.optional), options: o.options.filter((x) => !x.optional) });
  for (const { at, source, options } of choices) {
    const commands = source.flatMap((s) => texts.get(s) ?? []).filter((c) => !c.options.some((o) => o.name === ASKED));
    for (const o of options) if (!commands.some((c) => needs(o, c))) out.add(`${at}의 선택지가 글(${source.join(', ')})에 없다: ${show(o)}`);
  }
  return [...out];
}
