// 개발용 진입: CLI 없이 fixture로 보드 화면을 띄운다.
//   node dist/src/tui/dev/main.js <typical|empty|many|nasty|파일.json> [--once] [--cols N] [--rows N] [--theme 이름] [--no-color]
//   node dist/src/tui/dev/main.js dump <fixture>     fixture를 JSON으로 낸다(파일을 고쳐 가며 갱신을 볼 때)
// fixture 이름이면 바뀌지 않는 한 장, 파일이면 파일이 바뀔 때마다 다시 읽는다.
import { run } from '../main.ts';
import { fileSource, staticSource } from '../source.ts';
import { fixture, FIXTURES, type FixtureName } from './fixtures.ts';

function parse(argv: string[]): { _: string[]; [k: string]: string | boolean | string[] } {
  const out: { _: string[]; [k: string]: string | boolean | string[] } = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--') && a.length > 2) {
      const key = a.slice(2).replaceAll('-', '_');
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--') || key === 'once' || key === 'no_color') out[key] = true;
      else { out[key] = next; i++; }
    } else out._.push(a);
  }
  return out;
}

const isFixture = (s: string | undefined): s is FixtureName => (FIXTURES as readonly string[]).includes(s ?? '');

async function main(): Promise<number> {
  const args = parse(process.argv.slice(2));
  const [what, name] = args._;
  if (what === 'dump') {
    if (!isFixture(name)) { process.stderr.write(`fixture: ${FIXTURES.join(', ')}\n`); return 2; }
    process.stdout.write(JSON.stringify(fixture(name, new Date()), null, 2) + '\n');
    return 0;
  }
  if (!what) { process.stderr.write(`usage: main.js <${FIXTURES.join('|')}|file.json> [--once] [--cols N] [--rows N] [--theme 이름] [--no-color]\n`); return 2; }
  const source = isFixture(what) ? staticSource(fixture(what, new Date())) : fileSource(what);
  const pick = (k: string) => { const v = args[k]; return Array.isArray(v) ? undefined : v; };
  return run({ once: pick('once'), cols: pick('cols'), rows: pick('rows'), theme: pick('theme'), no_color: pick('no_color') }, { source });
}

process.exitCode = await main();
