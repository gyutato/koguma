// koguma <묶음> <동작> [위치 인자] [--옵션 값]. op 이름은 "묶음.동작" 또는 한 단어다.
// 위치 인자는 args._ 배열로, --done-when 은 args.done_when 으로 넘긴다. 값이 없는 옵션은 true다.
import { KogumaError, openBoard, rev } from './db.ts';
import { call, ops } from './client.ts';
import { get } from './narrow.ts';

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
  try {
    // 보드 화면은 ink로 새로 만든다. 그때까지는 없다고 알린다. 만들면 여기서 ./tui/main.tsx를 dynamic import한다
    // (hook과 다른 명령의 경로가 ink와 React를 load하지 않도록 static import하지 않는다)
    if (first === 'board') throw new KogumaError('invalid', '보드 화면(koguma board)이 아직 준비되지 않았습니다.');
    const reg = await ops();
    if (!first || first === 'help' || first === '--help') {
      console.log('koguma: ' + Object.keys(reg).sort().join(', ') + ', hook session-start|prompt|stop|interrupt|session-end|summarize, watch, board');
      return;
    }
    let name, rest;
    if (second && !second.startsWith('--') && reg[`${first}.${second}`]) { name = `${first}.${second}`; rest = argv.slice(2); }
    else if (reg[first]) { name = first; rest = argv.slice(1); }
    else throw new KogumaError('invalid', `없는 명령입니다: ${argv.slice(0, 2).join(' ')}`);
    const args = parse(rest);
    const result = await call(name, args);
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
