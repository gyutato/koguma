// 세션의 성격마다 스스로 부를 수 있는 명령(명세의 roles). CLI의 거절과 koguma spec roles가 같은 표를 읽는다.
import { eul, ga, neun } from '../hook/render.ts';
import type { Args } from '../types.ts';
import { commandOf, covers, parseLine } from './command.ts';
import type { Command, Value } from './command.ts';
import type { Spec } from './engine.ts';

/** 사용자가 대화에서 직접 시킨 명령이라는 표시. CLI가 떼어 내고 op에는 넘기지 않는다 */
const ASKED = '--asked';
export const askedOf = (argv: string[]): { argv: string[]; asked: boolean } => ({ argv: argv.filter((a) => a !== ASKED), asked: argv.includes(ASKED) });
/** 결과의 모양만 고르는 CLI의 옵션. 어느 명령에나 붙는다 */
const SHAPE = 'json';

/** 이 성격의 표. */
export const mayOf = (spec: Spec, kind: string): Command[] => {
  const names = Object.keys(spec.ops ?? {});
  return (spec.roles?.kinds[kind]?.may ?? []).flatMap((l) => parseLine(l, names) ?? []);
};

/** 표의 한 줄에서 부른 세션 자신의 칸에 그 id를 넣는다. */
function owned(line: Command, self: string, id: string): Command {
  const put = <T extends Value | null>(v: T) => (v?.dynamic && v.text === `<${self}>` ? { text: id, dynamic: false } : v);
  return { ...line, words: line.words.map((w) => ({ ...w, value: put(w.value) })), options: line.options.map((o) => ({ ...o, value: put(o.value) })) };
}

/** 성격이 kind인 세션 id가 이 명령을 부를 수 없으면 그 까닭. */
export function refusal(spec: Spec, { kind, id }: { kind: string; id: string }, op: string, args: Args, asked: boolean): string | null {
  const roles = spec.roles, role = roles?.kinds[kind];
  if (!roles || !role || (asked && role.asked)) return null;
  const all = commandOf(op, args), c = { ...all, options: all.options.filter((o) => o.name !== SHAPE) };
  const may = mayOf(spec, kind);
  if (may.some((l) => covers(owned(l, roles.self, id), c))) return null;
  const name = op.replace('.', ' ');
  if (!role.asked) return `${neun(role.name)} 보드를 읽기만 하므로 ${eul(name)} 부를 수 없습니다. ${ASKED}를 붙여도 되지 않습니다. 필요하면 이 세션을 띄운 쪽, 사용자가 보는 세션이 합니다.`;
  const names = Object.keys(spec.ops ?? {}), same = role.may.filter((l) => parseLine(l, names)?.op === op);
  return [
    may.some((l) => covers(l, c)) ? `부른 세션(${id})이 아닌 세션의 id로 ${eul(name)} 부를 수 없습니다.` : `${ga(role.name)} 스스로 부를 수 있는 명령이 아닙니다: ${name}.`,
    ...(same.length ? [`이 명령은 이 꼴로 부릅니다(<${roles.self}>는 이 세션의 id): ${same.join(' | ')}.`] : []),
    `${same.length ? '이 꼴로 할 수 없는 일을 ' : ''}사용자가 이 대화에서 직접 시킨 것이면 ${ASKED}를 붙여 다시 부르고, 아니면 부르지 않습니다.`,
  ].join(' ');
}

/** 사람이 읽는 표. */
export function rolesText(spec: Spec): string {
  const kinds = Object.entries(spec.roles?.kinds ?? {}), lines = [...new Set(kinds.flatMap(([, r]) => r.may))];
  const row = (cells: string[], text: string) => `${kinds.map(([k], i) => (cells[i] ?? '').padEnd(k.length + 2)).join('')}${text}`.trimEnd();
  return [
    `세션의 성격(${spec.roles?.column ?? ''})마다 스스로 부를 수 있는 명령. o가 없는 명령은 거절한다.`,
    ...kinds.map(([k, r]) => `  ${k}: ${r.name}. ${r.asked ? `사용자가 직접 시킨 것이면 다른 명령도 ${ASKED}를 붙여 부른다` : `${ASKED}도 받지 않는다`}`),
    `<${spec.roles?.self ?? ''}>는 부른 세션 자신의 id다. 사용자가 terminal에서 친 명령과, 이 보드에 없는 세션이 부른 명령은 전부 된다.`, '',
    row(kinds.map(([k]) => k), '명령'), ...lines.map((l) => row(kinds.map(([, r]) => (r.may.includes(l) ? 'o' : '')), l)),
  ].join('\n');
}
