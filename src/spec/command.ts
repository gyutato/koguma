// 명세와 글에 적힌 명령 줄을 읽는다: <묶음> <동작> <위치 인자> --옵션 값. 규칙은 CLI(src/cli.ts의 parse)와 같다.
// <..>, {..}, $.. 가 든 값은 그때그때 달라지는 값이고, [..] 안은 있을 수도 없을 수도 있다.
import type { Args } from '../types.ts';

/** 선택지 가운데 아무것도 하지 않는 것 */
export const NOTHING = 'none';

export interface Value { text: string; dynamic: boolean }
interface Slot { value: Value; optional: boolean }
interface Option { name: string; value: Value | null; optional: boolean }
export interface Command { op: string; words: Slot[]; options: Option[] }

const TOKEN = /[ ]*(\[|\]|"[^"\n]*"|'[^'\n]*'|<[^>\n]*>|\{[^}\n]*\}|[^\s[\]`|"'<{][^\s[\]`|"'<]*)/y;

const value = (token: string): Value => {
  const text = token.replace(/^(["'])(.*)\1$/, '$2');
  return { text, dynamic: /^<.*>$|[{$]/.test(text) };
};

/** text의 at 자리에서 token을 하나씩 읽는다. */
function* tokens(text: string, at: number): Generator<string> {
  TOKEN.lastIndex = at;
  for (let m = TOKEN.exec(text); m; m = TOKEN.exec(text)) {
    const next = TOKEN.lastIndex;
    yield m[1] ?? '';
    TOKEN.lastIndex = next;
  }
}

/** op 이름 뒤의 token들. loose면 명령이 아닌 낱말에서 멈춘다(글 속의 명령). */
function rest(op: string, list: string[], loose: boolean): Command {
  const out: Command = { op, words: [], options: [] };
  let depth = 0;
  for (let i = 0; i < list.length; i++) {
    const t = list[i] ?? '';
    if (t === '[') depth++;
    else if (t === ']') depth--;
    else if (/^--[a-z]/.test(t)) {
      const name = t.slice(2).match(/^[a-z-]+/)?.[0] ?? '', next = list[i + 1];
      const cut = name.length < t.length - 2;   // 글이 바로 붙었다(--unrelated만)
      const has = !cut && next !== undefined && next !== '[' && next !== ']' && !next.startsWith('--') && !next.startsWith('...');
      out.options.push({ name: name.replaceAll('-', '_'), value: has ? value(next) : null, optional: depth > 0 });
      if (has) i++;
      if (loose && cut) break;
    } else {
      if (loose && !/^["'<{$]/.test(t)) break;
      out.words.push({ value: value(t), optional: depth > 0 });
    }
  }
  return out;
}

/** 이름이 "묶음.동작"인 op가 먼저다. */
function opOf(list: string[], ops: readonly string[], loose: boolean): { op: string; used: number } | null {
  const word = (t: string | undefined) => (loose ? t?.match(/^[a-z]+/)?.[0] : t) ?? '';
  const [a, b] = [word(list[0]), word(list[1])];
  if (a && b && ops.includes(`${a}.${b}`)) return { op: `${a}.${b}`, used: 2 };
  return ops.includes(a) ? { op: a, used: 1 } : null;
}

/** 명령 줄 하나. 앞이 op가 아니면 null. */
export function parseLine(line: string, ops: readonly string[]): Command | null {
  const list = [...tokens(line, 0)], found = opOf(list, ops, false);
  return found && rest(found.op, list.slice(found.used), false);
}

/** op 이름을 뺀 명령 줄(ops의 forms). */
export const parseForm = (op: string, form: string): Command => rest(op, [...tokens(form, 0)], false);

/** 글 속의 명령: "<cli> " 바로 뒤나 ` 바로 뒤에서 op 이름으로 시작하는 것. */
export function commandsIn(text: string, cli: string, ops: readonly string[]): Command[] {
  const out: Command[] = [];
  for (const m of text.matchAll(new RegExp(`\`(?!${cli} )|${cli} `, 'g'))) {
    const list = [...tokens(text, m.index + m[0].length)], found = opOf(list, ops, true);
    if (found) out.push(rest(found.op, list.slice(found.used), true));
  }
  return out;
}

const fits = (a: Value | null, b: Value | null): boolean => (a === null || b === null ? a === b : a.dynamic || b.dynamic || a.text === b.text);

/** a가 b의 한 꼴인가: a에 적힌 것이 모두 b에 있고, b가 반드시 요구하는 것이 a에 있다. */
export function covers(b: Command, a: Command): boolean {
  if (a.op !== b.op || a.words.length > b.words.length) return false;
  if (a.words.some((w, i) => !fits(w.value, b.words[i]?.value ?? null))) return false;
  if (b.words.some((w, i) => !w.optional && (a.words[i]?.optional ?? true))) return false;
  return a.options.every((o) => b.options.some((x) => x.name === o.name && fits(o.value, x.value)))
    && b.options.every((x) => x.optional || a.options.some((o) => o.name === x.name && !o.optional));
}

/** op에 실제로 넘어온 인자를 명령으로. 없는 것(undefined, false)은 옵션이 없는 것이고, NULL도 넘긴 값이다. */
export function commandOf(op: string, args: Args): Command {
  const value = (v: unknown): Value => ({ text: String(v), dynamic: false });
  return {
    op, words: (args._ ?? []).map((v) => ({ value: value(v), optional: false })),
    options: Object.entries(args).filter(([k, v]) => k !== '_' && v !== undefined && v !== false).map(([name, v]) => ({ name, value: v === true ? null : value(v), optional: false })),
  };
}

/** 글로 되돌린다. */
export const show = (c: Command): string => [
  c.op.replace('.', ' '), ...c.words.map((w) => w.value.text),
  ...c.options.map((o) => `--${o.name.replaceAll('_', '-')}${o.value ? ` ${o.value.text}` : ''}`),
].join(' ');

/** <..> 안의 이름들. */
export const holes = (c: Command): string[] =>
  [...new Set([...c.words.map((w) => w.value), ...c.options.flatMap((o) => o.value ?? [])].filter((v) => v.dynamic).map((v) => v.text.slice(1, -1)))];

/**
 * op에 넘길 인자들. 있을 수도 없을 수도 있는 것은 "전부 없음", "전부 있음", "하나만 있음"으로 넣어 보고,
 * <..>에는 bindings의 값을 넣는다. every면 값의 모든 조합, 아니면 값마다 한 번씩이다.
 */
export function argsOf(c: Command, bindings: Record<string, string[]>, every: boolean): Args[] {
  const optional = c.options.filter((o) => o.optional).map((o) => o.name);
  const picks = [[], optional, ...(optional.length > 1 ? optional.map((o) => [o]) : [])];
  const names = holes(c), values = names.map((n) => bindings[n] ?? []);
  const sizes = values.map((v) => v.length);
  const total = every ? sizes.reduce((a, b) => a * b, 1) : Math.max(1, ...sizes);
  const out = new Map<string, Args>();
  for (let i = 0; i < total; i++) {
    let left = i;
    const bound = new Map(names.map((n, k) => {
      const size = sizes[k] || 1, at = every ? left % size : i % size;
      if (every) left = Math.floor(left / size);
      return [n, values[k]?.[at] ?? ''];
    }));
    const text = (v: Value) => (v.dynamic ? bound.get(v.text.slice(1, -1)) ?? v.text : v.text);
    for (const pick of picks) {
      const args: Args = { _: c.words.filter((w) => !w.optional || pick.length === optional.length).map((w) => text(w.value)) };
      for (const o of c.options) if (!o.optional || pick.includes(o.name)) args[o.name] = o.value ? text(o.value) : true;
      out.set(JSON.stringify(args), args);
    }
  }
  return [...out.values()];
}

/** 명령 줄을 CLI에 넘길 argv로. */
export const argvOf = (line: string): string[] => [...tokens(line, 0)].map((t) => value(t).text);

/** 값 하나를 명령 줄에 적는 글로. 줄바꿈과 따옴표가 섞인 값은 한 줄에 담을 수 있게 고친다. */
export function quote(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (/^[^\s[\]`|"'<>{}-][^\s[\]`|"'<>]*$/.test(t)) return t;
  return t.includes('"') ? `'${t.replaceAll("'", '’')}'` : `"${t}"`;
}
