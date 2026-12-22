// flow에 손으로 적은 줄을 실제와 견준다. 본보기 scenario를 돌리고, 그 끝에서 hook 출발점을 칸을 바꿔 가며 일으켜 실제 hook이 부른 op를 모은다.
// flow에 있는데 불리지 않은 줄, 불렸는데 flow에 없는 op, if가 없는데 불리지 않은 때가 있는 줄, 순서가 다른 줄은 위반이다.
// 실제 hook이 없는 출발점(화면, 설치)은 견줄 것이 없으므로, 쓰지 않는 op만 적을 수 있게 한다.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Args } from '../types.ts';
import { covers, parseLine, show } from './command.ts';
import type { Command, Value } from './command.ts';
import type { Move, Spec } from './engine.ts';
import { parseScenario, SPEC_FILE } from './load.ts';
import type { Registry } from './sample.ts';
import { holesIn, holesOf, World } from './world.ts';
import type { Report } from './world.ts';

const DIR = join(dirname(SPEC_FILE), 'scenarios');

/** op에 실제로 넘어온 인자를 명령으로. 없는 것(undefined, false)은 옵션이 없는 것이고, NULL도 넘긴 값이다. */
function commandOf(op: string, args: Args): Command {
  const value = (v: unknown): Value => ({ text: String(v), dynamic: false });
  return {
    op, words: (args._ ?? []).map((v) => ({ value: value(v), optional: false })),
    options: Object.entries(args).filter(([k, v]) => k !== '_' && v !== undefined && v !== false).map(([name, v]) => ({ name, value: v === true ? null : value(v), optional: false })),
  };
}

const observed = (spec: Spec, trigger: string): boolean => !!spec.triggers?.[trigger]?.input.length;

interface Line { at: string; command: Command; text: string; if: string | undefined; called: number; skipped: number }

export interface Conformity {
  violations: string[];
  /** 견준 줄의 수와 그 가운데 if가 붙은 것 */
  lines: number; conditional: number;
  /** 일으킨 hook 출발점의 수 */
  events: number;
  /** 견줄 실제가 없는 출발점 */
  unseen: string[];
  /** hook이 읽었지만 어느 trigger의 env에도 없는 환경 변수 */
  env: string[];
}

/** 지금 상태에서 trigger를 일으킬 걸음들: 세션마다, 그리고 있을 수도 없을 수도 있는 칸은 있는 것과 없는 것 다. 환경 변수가 비어 있는 경우도 넣는다. */
function* variants(world: World, trigger: string): Generator<Move> {
  const { spec } = world, holes = holesOf(spec, trigger), optional = holes.filter((h) => h.optional);
  const sessions = [...world.sessions().slice(-8), null], outer = holesIn(spec.triggers?.[trigger]?.env).map((h) => h.name);
  for (const [i, session] of sessions.entries()) {
    for (let bits = 0; bits < 2 ** optional.length; bits++) {
      const given: Record<string, string> = {};
      for (const h of holes) {
        if (h.optional && !(bits & (1 << optional.indexOf(h)))) continue;
        const all = world.candidates(h.name), v = h.name === spec.sim?.session ? session ?? world.fresh() : all[(i + bits) % all.length]?.value;
        if (v !== undefined) given[h.name] = v;
      }
      yield { after: 1, on: trigger, with: given };
      if (outer.length) yield { after: 1, on: trigger, with: { ...given, ...Object.fromEntries(outer.map((h) => [h, ''])), ...(session === null && spec.sim ? { [spec.sim.session]: world.fresh() } : {}) } };
    }
  }
}

export async function conformed(spec: Spec, registry: Registry): Promise<Conformity> {
  const names = Object.keys(spec.ops ?? {}), out = new Set<string>(), env = new Set<string>();
  const flows = new Map(Object.entries(spec.flows ?? {}).filter(([t]) => observed(spec, t)).map(([t, steps]): [string, Line[]] => [t, steps.flatMap((s, i) => {
    const command = s.op === undefined ? null : parseLine(s.op, names);
    return command ? [{ at: `${t} step ${i + 1}`, command, text: s.op ?? '', if: s.if, called: 0, skipped: 0 }] : [];
  })]));
  const starts = new Map<string, number>();
  let events = 0;

  const look = (r: Report) => {
    for (const n of r.notes.filter((x) => x.includes('실패'))) out.add(`${r.move.on ?? r.move.op}: ${n}`);
    for (const k of r.env) env.add(k);
    for (const trigger of r.ran) {
      const lines = flows.get(trigger);
      if (!lines) continue;
      events++;
      starts.set(trigger, (starts.get(trigger) ?? 0) + 1);
      const first = new Map<Line, number>();
      for (const [i, c] of r.calls.entries()) {
        if (c.during !== trigger) continue;
        const actual = commandOf(c.op, c.args), line = lines.find((l) => covers(l.command, actual));
        if (!line) out.add(`${trigger}: 실제로 부른 op가 flow에 없다: ${show(actual).replace(/ (--[\w-]+) \S[^-]*/g, ' $1')}`);
        else if (!first.has(line)) first.set(line, i);
      }
      let last = -1;
      for (const l of lines) {
        const at = first.get(l);
        if (at === undefined) { l.skipped++; if (l.if === undefined && l.called) out.add(`${l.at}: if가 없는데 부르지 않은 때가 있다: ${l.text}`); continue; }
        l.called++;
        if (at < last) out.add(`${l.at}: 실제로는 앞의 줄보다 먼저 불렀다: ${l.text}`);
        last = Math.max(last, at);
      }
    }
  };

  for (const file of readdirSync(DIR).filter((f) => f.endsWith('.yaml')).sort()) {
    const world = new World(spec);
    try {
      for (const m of parseScenario(readFileSync(join(DIR, file), 'utf8')).steps) {
        if (m.op !== undefined && m.by === undefined) out.add(`${file}: 누가 부르는지(by)가 없다: ${m.op}`);
        look(await world.step(m));
      }
      for (const t of flows.keys()) for (const m of variants(world, t)) look(await world.step(m));
    } catch (e) { out.add(`${file}: ${e instanceof Error ? e.message : String(e)}`); }
    world.close();
  }

  const all = [...flows.values()].flat();
  for (const l of all) {
    if (!l.called) out.add(`${l.at}: flow에 있지만 실제로는 한 번도 부르지 않았다: ${l.text}`);
    else if (l.if === undefined && l.skipped) out.add(`${l.at}: if가 없는데 부르지 않은 때가 있다: ${l.text}`);
    else if (l.if !== undefined && !l.skipped) out.add(`${l.at}: if가 붙어 있지만 부르지 않은 때가 없다: ${l.text}`);
  }
  for (const [t, steps] of Object.entries(spec.flows ?? {})) {
    if (observed(spec, t)) for (const [i, s] of steps.entries()) if (s.start !== undefined && observed(spec, s.start) && !starts.get(s.start)) out.add(`${t} step ${i + 1}: ${s.start}가 한 번도 일어나지 않았다`);
  }
  const unseen = Object.entries(spec.triggers ?? {}).filter(([t, d]) => !observed(spec, t) && !d.direct && (spec.flows?.[t] ?? []).some((s) => s.op !== undefined)).map(([t]) => t);
  for (const t of unseen) for (const [i, s] of (spec.flows?.[t] ?? []).entries()) {
    const op = s.op === undefined ? undefined : parseLine(s.op, names)?.op, d = op === undefined ? undefined : spec.ops?.[op];
    if (op !== undefined && (d?.runs.length || d?.outside || registry[op]?.write)) out.add(`${t} step ${i + 1}: 실제와 견줄 수 없는 출발점에는 읽기만 하는 op만 적는다: ${s.op}`);
  }
  const declared = new Set(Object.values(spec.triggers ?? {}).flatMap((t) => Object.keys(t.env)));
  return { violations: [...out], lines: all.length, conditional: all.filter((l) => l.if !== undefined).length, events, unseen, env: [...env].filter((k) => !declared.has(k)).sort() };
}
