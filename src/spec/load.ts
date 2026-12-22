// 명세 파일을 읽는다. 모양이 틀에 맞지 않으면 읽는 순간 실패한다.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { entries, ERROR_CODES, getOpt, isArray, isIn } from '../narrow.ts';
import type { FlowStep, Known, Move, OpDecl, PortDecl, Procedure, Role, Roles, Sample, Scenario, SimDecl, Spec, Step, TriggerDecl } from './engine.ts';

/** repo에서는 spec/, build한 것에서는 출력 폴더의 spec/ (scripts/build.sh가 복사한다) */
export const SPEC_FILE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'spec', 'koguma.yaml');
const WORDS = ['let', 'sql', 'move', 'call', 'fail', 'return'] as const;
const EXTRA: Record<(typeof WORDS)[number], string[]> = {
  let: [], sql: ['enum', 'init'], move: ['from', 'to', 'where', 'set'], call: ['args', 'as'], fail: ['message'], return: [],
};

function bad(where: string, msg: string): never { throw new Error(`명세 오류 (${where}): ${msg}`); }

/** 글 하나(SQL 식, 이름, 값). YAML이 수나 참, 거짓으로 읽은 것도 적힌 글로 본다. */
function str(at: string, key: string, v: unknown): string {
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
  return bad(at, `${key}는 글이어야 합니다`);
}
function list(at: string, key: string, v: unknown): string[] {
  return isArray(v) ? v.map((x) => str(at, key, x)) : bad(at, `${key}는 목록이어야 합니다`);
}
function dict(at: string, key: string, v: unknown): Record<string, string> {
  if (typeof v !== 'object' || v === null || isArray(v)) return bad(at, `${key}는 {이름: 값}이어야 합니다`);
  return Object.fromEntries(entries(v).map(([k, x]) => [k, str(at, `${key}.${k}`, x)]));
}

function free(at: string, bound: string[]): string[] {
  return bound.includes(RESERVED) ? bad(at, `:${RESERVED}는 실행기가 묶는 이름입니다`) : bound;
}

function step(at: string, s: unknown, names: string[]): Step {
  const words = WORDS.filter((w) => getOpt(s, w) !== undefined);
  const word = words[0];
  if (words.length !== 1 || word === undefined) return bad(at, `낱말은 하나여야 합니다 (${words.join(', ') || '없음'})`);
  const allowed = ['when', word, ...EXTRA[word]];
  const out: Step = {};
  for (const [k, v] of entries(s)) {
    if (!allowed.includes(k)) bad(at, `모르는 key: ${k}`);
    switch (k) {
      case 'let': case 'init': case 'set': case 'args': case 'return': out[k] = dict(at, k, v); break;
      case 'enum': case 'from': out[k] = list(at, k, v); break;
      case 'when': case 'sql': case 'move': case 'where': case 'call': case 'as': case 'message': out[k] = str(at, k, v); break;
      case 'to': out.to = v === null ? null : str(at, k, v); break;
      case 'fail': out.fail = isIn(ERROR_CODES, v) ? v : bad(at, `모르는 오류 code: ${String(v)}`); break;
    }
  }
  if (out.move !== undefined && (!/^\w+\.\w+$/.test(out.move) || out.to === undefined)) bad(at, 'move는 table.column과 to가 필요합니다');
  free(at, Object.keys(out.let ?? {}));
  if (out.call !== undefined && !names.includes(out.call)) bad(at, `없는 procedure: ${out.call}`);
  return out;
}

/** at의 map을 읽는다. 모르는 key가 있으면 실패한다. */
function fields(at: string, v: unknown, allowed: string[]): (key: string) => unknown {
  if (typeof v !== 'object' || v === null || isArray(v)) return bad(at, '{이름: 값}이어야 합니다');
  for (const [k] of entries(v)) if (!allowed.includes(k)) bad(at, `모르는 key: ${k}`);
  return (key) => getOpt(v, key);
}
function each<T>(at: string, v: unknown, read: (at: string, x: unknown) => T): Record<string, T> {
  return Object.fromEntries(entries(v ?? {}).map(([name, x]) => [name, read(`${at}.${name}`, x)]));
}
const optList = (at: string, key: string, v: unknown): string[] => (v === undefined ? [] : list(at, key, v));

function opDecl(at: string, v: unknown): OpDecl {
  const f = fields(at, v, ['does', 'runs', 'forms', 'outside']);
  return { does: str(at, 'does', f('does')), runs: list(at, 'runs', f('runs')), forms: list(at, 'forms', f('forms')), outside: f('outside') === true };
}

function portDecl(at: string, v: unknown): PortDecl {
  const f = fields(at, v, ['in', 'out', 'adapter', 'text']);
  const out: PortDecl = { in: list(at, 'in', f('in')), out: list(at, 'out', f('out')), adapter: str(at, 'adapter', f('adapter')) };
  if (f('text') !== undefined) {
    const t = fields(`${at}.text`, f('text'), ['of', 'export', 'with']), args = t('with') ?? [{}];
    out.text = { of: str(at, 'text.of', t('of')), export: str(at, 'text.export', t('export')), with: isArray(args) ? args : bad(at, 'text.with는 목록이어야 합니다') };
  }
  return out;
}

function triggerDecl(at: string, v: unknown): TriggerDecl {
  const f = fields(at, v, ['actor', 'entry', 'direct', 'input', 'env', 'answer', 'by', 'does']), input = f('input') ?? [];
  const out: TriggerDecl = {
    actor: str(at, 'actor', f('actor')), entry: optList(at, 'entry', f('entry')), direct: f('direct') === true,
    input: isArray(input) ? input : bad(at, 'input은 목록이어야 합니다'), env: dict(at, 'env', f('env') ?? {}),
  };
  if (out.input.length && out.input.length !== out.entry.length) bad(at, 'input은 entry마다 하나씩이어야 합니다');
  if (f('answer') !== undefined) out.answer = str(at, 'answer', f('answer'));
  if (f('by') !== undefined) out.by = str(at, 'by', f('by'));
  if (f('does') !== undefined) out.does = str(at, 'does', f('does'));
  return out;
}

/** 묶음(YAML의 *이름)이 섞인 명령 줄의 목록을 편다. 줄을 다 지워 빈 묶음은 없는 것과 같다. */
const lineList = (at: string, key: string, v: unknown): string[] => list(at, key, isArray(v) ? v.flat(Infinity).filter((x) => x !== null) : v);

function rolesDecl(v: unknown): Roles {
  const f = fields('roles', v, ['column', 'env', 'self', 'kinds']);
  const out: Roles = {
    column: str('roles', 'column', f('column')), env: str('roles', 'env', f('env')), self: str('roles', 'self', f('self')),
    kinds: each('roles.kinds', f('kinds'), (at, x): Role => {
      const k = fields(at, x, ['name', 'asked', 'may']), asked = k('asked');
      return { name: str(at, 'name', k('name')), asked: typeof asked === 'boolean' ? asked : bad(at, 'asked는 true나 false여야 합니다'), may: lineList(at, 'may', k('may')) };
    }),
  };
  return /^\w+\.\w+$/.test(out.column) ? out : bad('roles', 'column은 table.column이어야 합니다');
}

const FLOW_WORDS = ['port', 'op', 'run', 'start', 'choice', 'condition'] as const;
function flowStep(at: string, v: unknown): FlowStep {
  const words = FLOW_WORDS.filter((w) => getOpt(v, w) !== undefined), word = words[0];
  if (words.length !== 1 || word === undefined) return bad(at, `flow의 낱말은 하나여야 합니다 (${words.join(', ') || '없음'})`);
  const f = fields(at, v, ['if', word, ...(word === 'choice' ? ['source', 'roles', 'options'] : word === 'condition' ? ['seen_by', 'holds', 'given', 'store'] : [])]);
  const out: FlowStep = { [word]: str(at, word, f(word)) };
  if (f('if') !== undefined) out.if = str(at, 'if', f('if'));
  if (word === 'choice') Object.assign(out, { source: list(at, 'source', f('source')), roles: optList(at, 'roles', f('roles')), options: lineList(at, 'options', f('options')) });
  if (word === 'condition') Object.assign(out, { seen_by: list(at, 'seen_by', f('seen_by')), holds: str(at, 'holds', f('holds')), given: dict(at, 'given', f('given') ?? {}), store: str(at, 'store', f('store') ?? 'board') });
  return out;
}

/** 표본과 scenario가 함께 쓰는 걸음들. */
function moves(where: string, steps: unknown): Move[] {
  if (!isArray(steps)) return bad(where, 'steps는 목록이어야 합니다');
  return steps.map((s, i) => {
    const at = `${where} step ${i + 1}`, f = fields(at, s, ['after', 'op', 'by', 'as', 'on', 'with']), after = Number(f('after') ?? 0);
    if (!(after >= 0)) bad(at, 'after는 0 이상의 분이어야 합니다');
    if (f('op') !== undefined && f('on') !== undefined) bad(at, 'op와 on은 하나만 적습니다');
    const out: Move = { after };
    for (const k of ['op', 'by', 'as', 'on'] as const) if (f(k) !== undefined) out[k] = str(at, k, f(k));
    if (f('with') !== undefined) out.with = dict(at, 'with', f('with'));
    return out;
  });
}

function sampleDecl(v: unknown): Sample {
  const f = fields('sample', v, ['bindings', 'steps']);
  return {
    bindings: each('sample.bindings', f('bindings'), (at, x) => (isArray(x) ? list(at, '값', x) : [str(at, '값', x)])),
    steps: moves('sample', f('steps')),
  };
}

function simDecl(v: unknown): SimDecl {
  const f = fields('sim', v, ['session', 'fresh', 'tables', 'values', 'result']);
  return { session: str('sim', 'session', f('session')), fresh: str('sim', 'fresh', f('fresh')), tables: list('sim', 'tables', f('tables')), values: dict('sim', 'values', f('values')), result: list('sim', 'result', f('result')) };
}

function knownDecl(v: unknown): Known[] {
  if (!isArray(v)) return bad('known', '목록이어야 합니다');
  return v.map((x, i) => {
    const at = `known ${i + 1}`, f = fields(at, x, ['why', 'gaps']), why = str(at, 'why', f('why')).trim();
    return { why: why || bad(at, 'why가 비었습니다'), gaps: each(`${at}.gaps`, f('gaps'), (where, items) => list(where, '이름', items)) };
  });
}

/** scenario 파일의 글. 걸음의 모양은 명세의 sample과 같다. */
export function parseScenario(source: string): Scenario {
  const f = fields('scenario', parse(source), ['title', 'steps']);
  return { title: str('scenario', 'title', f('title') ?? ''), steps: moves('scenario', f('steps')) };
}

/** 실행기가 묶는 이름. 명세가 다시 묶지 못한다 */
const RESERVED = 'now';

/** call이 자기에게 돌아오면 반복이 된다. */
function noCycle(procedures: Record<string, Procedure>): void {
  const done = new Set<string>();
  const visit = (name: string, path: string[]): void => {
    if (path.includes(name)) bad(name, `자기를 다시 부릅니다: ${[...path.slice(path.indexOf(name)), name].join(' -> ')}`);
    if (done.has(name)) return;
    for (const s of procedures[name]?.steps ?? []) if (s.call !== undefined) visit(s.call, [...path, name]);
    done.add(name);
  };
  for (const name of Object.keys(procedures)) visit(name, []);
}

export function validate(raw: unknown): Spec {
  const defs = entries(getOpt(raw, 'procedures') ?? {});
  const names = defs.map(([name]) => name);
  const procedures: Record<string, Procedure> = {};
  for (const [name, def] of defs) {
    const steps = getOpt(def, 'steps');
    if (!isArray(steps)) return bad(name, 'steps가 없습니다');
    procedures[name] = {
      params: free(name, list(name, 'params', getOpt(def, 'params') ?? [])),
      steps: steps.map((s, i) => step(`${name} step ${i + 1}`, s, names)),
    };
  }
  noCycle(procedures);
  fields('명세', raw, ['views', 'procedures', 'ops', 'ports', 'triggers', 'roles', 'flows', 'config', 'sample', 'sim', 'known']);
  const out: Spec = {
    views: dict('views', 'views', getOpt(raw, 'views') ?? {}), procedures,
    ops: each('ops', getOpt(raw, 'ops'), opDecl), ports: each('ports', getOpt(raw, 'ports'), portDecl),
    triggers: each('triggers', getOpt(raw, 'triggers'), triggerDecl),
    flows: each('flows', getOpt(raw, 'flows'), (at, v) => (isArray(v) ? v.map((s, i) => flowStep(`${at} step ${i + 1}`, s)) : bad(at, '목록이어야 합니다'))),
  };
  const config = getOpt(raw, 'config'), sample = getOpt(raw, 'sample');
  if (config !== undefined) {
    const f = fields('config', config, ['table', 'key', 'value']);
    out.config = { table: str('config', 'table', f('table')), key: str('config', 'key', f('key')), value: str('config', 'value', f('value')) };
  }
  if (sample !== undefined) out.sample = sampleDecl(sample);
  if (getOpt(raw, 'roles') !== undefined) out.roles = rolesDecl(getOpt(raw, 'roles'));
  if (getOpt(raw, 'sim') !== undefined) out.sim = simDecl(getOpt(raw, 'sim'));
  if (getOpt(raw, 'known') !== undefined) out.known = knownDecl(getOpt(raw, 'known'));
  return out;
}

let loaded: Spec | null = null;
export function loadSpec(file: string = SPEC_FILE): Spec {
  if (file === SPEC_FILE && loaded) return loaded;
  const spec = validate(parse(readFileSync(file, 'utf8')));
  if (file === SPEC_FILE) loaded = spec;
  return spec;
}
