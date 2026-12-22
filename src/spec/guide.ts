// 명세로 들어가는 입구의 글: koguma --help와 koguma spec. 명령의 목록은 명세에서, scenario의 설명은 그 파일에서 읽는다.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseLine } from './command.ts';
import type { OpDecl, Spec } from './engine.ts';
import { parseScenario, SPEC_FILE } from './load.ts';

const HOOK = 'hook ';

/** op마다 직접 입력 말고 부르는 쪽. 선택이면 고르는 쪽, 아니면 부르는 출발점이다. */
function callers(spec: Spec): Map<string, Set<string>> {
  const names = Object.keys(spec.ops ?? {}), out = new Map(names.map((n) => [n, new Set<string>()]));
  for (const [trigger, steps] of Object.entries(spec.flows ?? {})) {
    if (spec.triggers?.[trigger]?.direct) continue;
    for (const s of steps) for (const line of [...(s.op === undefined ? [] : [s.op]), ...(s.options ?? [])]) {
      const op = parseLine(line, names)?.op;
      if (op !== undefined) out.get(op)?.add(s.choice === undefined ? trigger : `${s.choice}의 선택(${trigger})`);
    }
  }
  return out;
}

export function help(spec: Spec): string {
  const by = callers(spec), triggers = Object.values(spec.triggers ?? {}), entries = triggers.flatMap((t) => t.entry);
  const hooks = [...new Set(entries.filter((e) => e.startsWith(HOOK)).map((e) => e.slice(HOOK.length)))];
  const internal = (name: string) => { const list = [...(by.get(name) ?? [])]; return list.length > 0 && list.every((t) => spec.triggers?.[t]?.entry.some((e) => e.startsWith(HOOK))); };
  const block = ([name, op]: [string, OpDecl]) => [
    '', ...op.forms.map((f) => `koguma ${name.replace('.', ' ')} ${f}`.trimEnd()),
    `    ${op.does}`, `    부르는 쪽: ${[...(by.get(name) ?? [])].join(', ') || '직접 입력뿐'}`,
  ];
  // CLI에서 첫 낱말 hook은 hook의 진입이므로, 그 이름의 op는 칠 수 없다
  const ops = Object.entries(spec.ops ?? {}).filter(([name]) => !name.replace('.', ' ').startsWith(HOOK));
  return [
    'koguma <묶음> <동작> [인자] [--옵션 값]', '',
    '<..>는 값, [..]는 생략할 수 있는 것이다. 모든 명령은 직접 칠 수 있고, "부르는 쪽"은 그 밖에 무엇이 부르는지다.',
    'Claude Code 세션이 부를 때는 세션의 성격마다 스스로 부를 수 있는 명령이 정해져 있다(koguma spec roles). 그 밖의 명령은 사용자가 대화에서 직접 시켰을 때 --asked를 붙인다.',
    '각 명령이 무엇을 바꾸는지의 규칙과 출발점의 뜻은 명세에 있다: koguma spec',
    ...triggers.flatMap((t) => (t.does === undefined ? [] : ['', `koguma ${t.entry.join(', ')}`, `    ${t.does}`])),
    ...ops.filter(([name]) => !internal(name)).flatMap(block),
    '', '아래는 hook과 그 안에서만 불리는 것이다.',
    '', `koguma hook ${hooks.join('|')}`, '    plugin의 hook이 부른다',
    ...ops.filter(([name]) => internal(name)).flatMap(block),
  ].join('\n');
}

export const REPORT_LEGEND = [
  '읽는 법: 걸음마다 "번호. 시각  일으킨 일"로 시작한다.',
  '  op <이름>: <procedure>    불린 명령과 그것이 실행한 명세의 procedure. =>는 hook의 판정',
  '  <table> <id> (바뀜)       바뀐 행. 앞 값 -> 뒤 값',
  '  hook .. 넘긴 글           그때 agent가 받는 문맥',
  '  결과, 오류                명령이 돌려준 것',
].join('\n');

export function intro(): string {
  const dir = join(dirname(SPEC_FILE), 'scenarios');
  const scenarios = readdirSync(dir).filter((f) => f.endsWith('.yaml')).sort();
  return [
    'koguma의 규칙은 아래 파일 한 곳에 SQL로 적혀 있고, koguma는 그 파일을 실행한다. 틀의 낱말과 의미는 그 파일의 머리에 있다.',
    `  ${SPEC_FILE}`, '',
    'koguma spec check',
    '    빠진 곳을 찾는다. 위반은 명세가 틀린 것(exit 1), 맹점은 부를 계기가 없는 명령이나 채워질 수 없는 값(새 것과 알고 둔 것을 나눈다),',
    '    강제되지 않는 선언은 이 검사가 사실인지 확인하지 못하는 부분이다.',
    'koguma spec roles',
    '    세션의 성격(작업, 무관, 정리 대화, 띄운 세션)마다 스스로 부를 수 있는 명령의 표.',
    'koguma spec who <op 또는 table.column>',
    '    그 명령을 부르는 출발점, 또는 그 값을 쓰는 곳과 읽는 곳.',
    'koguma spec table <table.column>',
    '    그 상태가 어디에서 어디로, 어떤 조건으로 바뀌는지의 표.',
    'koguma spec run <scenario 파일> [--full] [--json]',
    '    정해 둔 걸음을 차례로 돌려 걸음마다 불린 명령, 바뀐 행, agent가 받은 글을 낸다.',
    'koguma spec sim [scenario 파일]',
    '    같은 것을 화면에서 직접 일으킨다. 파일을 주면 그 끝에서, 없으면 빈 보드에서 시작한다.', '',
    'run과 sim은 실제 hook과 명령을 메모리 위에서 돌린다. 실제 보드는 읽지도 쓰지도 않는다.', '',
    `scenario (${dir})`,
    ...scenarios.flatMap((f) => [`  ${f}`, `      ${parseScenario(readFileSync(join(dir, f), 'utf8')).title}`]),
  ].join('\n');
}
