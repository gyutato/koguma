// koguma <묶음> <동작> [위치 인자] [--옵션 값]. op 이름은 "묶음.동작" 또는 한 단어다.
// 위치 인자는 args._ 배열로, --done-when 은 args.done_when 으로 넘긴다. 값이 없는 옵션은 true다.
import { KogumaError, openBoard, rev } from './db.js';
import { call, ops } from './client.js';

export function parse(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--') && a.length > 2) {
      const key = a.slice(2).replaceAll('-', '_');
      const next = argv[i + 1];
      if (next === undefined || (next.startsWith('--') && next.length > 2)) args[key] = true;
      else { args[key] = next; i++; }
    } else args._.push(a);
  }
  return args;
}

async function readStdin() {
  let s = '';
  for await (const chunk of process.stdin) s += chunk;
  return s;
}

export async function main(argv) {
  const [first, second] = argv;
  if (first === 'hook') {            // 무슨 일이 있어도 exit code 0 (NFR-12)
    try {
      const { runHook } = await import('./hook/main.js');
      const out = await runHook(second, await readStdin());
      if (out) process.stdout.write(out);
    } catch (e) {
      try { (await import('./hook/log.js')).logError(second, e); } catch {}
    }
    process.exit(0);
  }
  if (first === 'watch') return watch();
  if (first === 'board') return (await import('./tui/main.js')).run(parse(argv.slice(1)));
  try {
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
    const def = reg[name];
    if (def.text && !args.json) console.log(def.text(result));
    else console.log(JSON.stringify(result, null, 2));
  } catch (e) {
    const code = e instanceof KogumaError ? e.code : 'internal';
    console.log(JSON.stringify({ error: { code, message: e.message } }, null, 2));
    process.exit(1);
  }
}

/** 원본이 바뀔 때마다 {"rev":N} 한 줄. 시작할 때 한 줄을 먼저 낸다. */
function watch() {
  let last = null;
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
