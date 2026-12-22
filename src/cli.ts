// koguma <묶음> <동작> [위치 인자] [--옵션 값]. op 이름은 "묶음.동작" 또는 한 단어다.
// 위치 인자는 args._ 배열로, --done-when 은 args.done_when 으로 넘긴다. 값이 없는 옵션은 true다.
import { readFileSync } from 'node:fs';
import { KogumaError, openBoard, rev } from './db.ts';
import { call, callFrom, ops } from './client.ts';
import { get } from './narrow.ts';
import { loadSpec } from './spec/load.ts';
import { askedOf } from './spec/role.ts';

/** CLI가 해석한 인자. 값은 문자열이거나 true다. */
export interface CliArgs { _: string[]; [key: string]: string | true | string[] }

export function parse(argv: string[]): CliArgs {
  const args: CliArgs = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    // i < argv.length이므로 값이 있다
    const a = argv[i]!;
    if (a.startsWith('--') && a.length > 2) {
      const key = a.slice(2).replaceAll('-', '_');
      const next = argv[i + 1];
      if (next === undefined || (next.startsWith('--') && next.length > 2)) args[key] = true;
      else { args[key] = next; i++; }
    } else args._.push(a);
  }
  return args;
}

/** argv에서 op와 인자를 가른다. */
export function resolve(argv: string[], reg: Record<string, unknown>): { name: string; args: CliArgs } {
  const [first = '', second] = argv;
  if (second && !second.startsWith('--') && reg[`${first}.${second}`]) return { name: `${first}.${second}`, args: parse(argv.slice(2)) };
  if (reg[first]) return { name: first, args: parse(argv.slice(1)) };
  throw new KogumaError('invalid', `없는 명령입니다: ${argv.slice(0, 2).join(' ')}`);
}

async function readStdin(): Promise<string> {
  let s = '';
  for await (const chunk of process.stdin) s += chunk;
  return s;
}

export async function main(argv: string[]): Promise<void> {
  const [first, second] = argv;
  if (first === 'hook') {            // 무슨 일이 있어도 exit code 0 (NFR-12)
    try {
      const { runHook } = await import('./hook/main.ts');
      const out = await runHook(second, await readStdin());
      if (out) process.stdout.write(out);
    } catch (e) {
      try { (await import('./hook/log.ts')).logError(second, e); } catch {}
    }
    process.exit(0);
  }
  if (first === 'watch') return watch();
  if (first === 'spec' && second === 'run') {
    const { _: [file], json, full } = parse(argv.slice(2));
    if (!file) { console.log('scenario 파일을 주십시오. 있는 것: koguma spec'); process.exitCode = 1; return; }
    try {
      const [{ loadSpec, parseScenario }, { World, reportText }] = [await import('./spec/load.ts'), await import('./spec/world.ts')];
      const scenario = parseScenario(readFileSync(file, 'utf8')), world = new World(loadSpec());
      const reports = await world.play(scenario.steps);
      if (json) console.log(JSON.stringify({ title: scenario.title, reports, tables: Object.fromEntries([...world.tables()].map(([t, { rows }]) => [t, rows])) }, null, 2));
      else console.log([scenario.title, (await import('./spec/guide.ts')).REPORT_LEGEND, ...reports.map((r, i) => reportText(world.spec, r, i + 1, !!full))].join('\n\n'));
    } catch (e) { console.log(`scenario를 돌리지 못했습니다: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    return;
  }
  // simulator(ink). 저장소를 열기 전에 갈라져 실제 보드는 읽지도 않는다
  if (first === 'spec' && second === 'sim') {
    process.exitCode = await (await import('./tui/sim/main.ts')).run(parse(argv.slice(2)));
    return;
  }
  if (first === 'spec' && (!second || second === 'help' || second === '--help')) {
    console.log((await import('./spec/guide.ts')).intro());
    return;
  }
  if (first === 'spec') {
    const r = await (await import('./spec/check.ts')).cli((await import('./spec/load.ts')).loadSpec(), await ops(), argv.slice(1));
    console.log(r.text);
    process.exitCode = r.ok ? 0 : 1;
    return;
  }
  try {
    // 보드 화면(ink). hook과 다른 명령의 경로가 ink와 React를 load하지 않도록 여기서만 dynamic import한다
    if (first === 'board') {
      const { run } = await import('./tui/main.ts');
      const theme = (await call('settings.get')).settings['theme'];
      process.exitCode = await run(parse(argv.slice(1)), {
        // rev는 400ms마다 보므로 watch처럼 저장소의 rev만 읽는다. 내용은 저장소 층(view op)으로 읽는다
        source: { rev: async () => rev(openBoard()), view: () => call('view') },
        setting: typeof theme === 'string' ? theme : null,
      });
      return;
    }
    if (!first || first === 'help' || first === '--help') {
      console.log((await import('./spec/guide.ts')).help((await import('./spec/load.ts')).loadSpec()));
      return;
    }
    const reg = await ops();
    const from = askedOf(argv), { name, args } = resolve(from.argv, reg);
    const result = await callFrom(process.env[loadSpec().roles?.env ?? ''], from.asked, name, args);
    // name은 위에서 reg에 있는 것을 확인했다
    const def = reg[name]!;
    if (def.text && !args.json) console.log(def.text(result));
    else console.log(JSON.stringify(result, null, 2));
  } catch (e) {
    const code = e instanceof KogumaError ? e.code : 'internal';
    console.log(JSON.stringify({ error: { code, message: get(e, 'message') } }, null, 2));
    process.exit(1);
  }
}

/** 원본이 바뀔 때마다 {"rev":N} 한 줄. 시작할 때 한 줄을 먼저 낸다. */
function watch(): void {
  let last: number | null = null;
  const tick = () => {
    try {
      const r = rev(openBoard());
      if (r !== last) { last = r; process.stdout.write(JSON.stringify({ rev: r }) + '\n'); }
    } catch {}
  };
  tick();
  setInterval(tick, 400);
  process.stdout.on('error', () => process.exit(0));
}
