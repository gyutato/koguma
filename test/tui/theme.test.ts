// theme: 고르는 순서, 모르는 이름, NO_COLOR, auto(OSC 11), 내장 palette의 대비, 띠의 색과 띠 위 글의 대비, 배경을 묻는 때.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { DA1_QUERY, OSC11_QUERY, parseOsc11, queryBackground, type TtyIn, type TtyOut } from '../../src/tui/osc11.ts';
import { pickTheme, type BoardArgs } from '../../src/tui/run.tsx';
import type { Source } from '../../src/tui/source.ts';
import { chooseTheme, contrast, DEFAULT_BG, FAINT_MIN, hexRgb, makeTheme, PALETTES, readableOn, resolveAuto, TEXT_MIN, ThemeError, type Bg, type Role } from '../../src/tui/theme.ts';

test('고르는 순서: --theme > KOGUMA_THEME > 설정 > auto', () => {
  const env = { KOGUMA_THEME: 'light' };
  assert.equal(chooseTheme({ flag: 'terminal', env, setting: 'dark' }).choice, 'terminal');
  assert.equal(chooseTheme({ env, setting: 'dark' }).choice, 'light');
  assert.equal(chooseTheme({ env: {}, setting: 'dark' }).choice, 'dark');
  assert.equal(chooseTheme({ env: {}, setting: null }).choice, 'auto');
  assert.equal(chooseTheme({ env: { KOGUMA_THEME: '' }, setting: 'light' }).choice, 'light', '빈 환경 변수는 없는 것');
  assert.equal(chooseTheme({ flag: 'auto', env, setting: 'dark' }).choice, 'auto');
});

test('NO_COLOR와 --no-color는 순서보다 앞선다: 색을 뺀 terminal', () => {
  assert.deepEqual(chooseTheme({ flag: 'dark', env: { NO_COLOR: '1' } }), { choice: 'terminal', noColor: true });
  assert.deepEqual(chooseTheme({ flag: 'light', noColor: true, env: {} }), { choice: 'terminal', noColor: true });
  assert.deepEqual(chooseTheme({ env: { NO_COLOR: '' } }), { choice: 'auto', noColor: false }, '빈 NO_COLOR는 꺼진 것');
});

test('모르는 이름은 어느 자리에 있어도 오류', () => {
  assert.throws(() => chooseTheme({ flag: 'solarized', env: {} }), ThemeError);
  assert.throws(() => chooseTheme({ env: { KOGUMA_THEME: 'neon' } }), /KOGUMA_THEME/);
  assert.throws(() => chooseTheme({ env: {}, setting: 'pink' }), /설정 theme/);
  assert.throws(() => chooseTheme({ flag: 'nope', env: { NO_COLOR: '1' } }), ThemeError, 'NO_COLOR여도 이름은 검사한다');
});

test('auto: OSC 11의 답으로 배경의 밝기를 보고, 모르면 dark', () => {
  assert.deepEqual(parseOsc11('\u001b]11;rgb:0606/0a0a/0707\u001b\\'), [6, 10, 7]);
  assert.deepEqual(parseOsc11('xx\u001b]11;rgb:ffff/ffff/ffff\u0007'), [255, 255, 255]);
  assert.deepEqual(parseOsc11('\u001b]11;rgb:1a/1b/26\u0007'), [26, 27, 38]);
  assert.deepEqual(parseOsc11('\u001b]11;rgba:f/f/f/ffff\u001b\\'), [255, 255, 255]);
  assert.equal(parseOsc11('\u001b[?1;2c'), null);
  assert.equal(resolveAuto(null), 'dark');
  assert.equal(resolveAuto(hexRgb('#060A07')), 'dark');
  assert.equal(resolveAuto(hexRgb('#1A1B26')), 'dark');
  assert.equal(resolveAuto(hexRgb('#FFFFFF')), 'light');
  assert.equal(resolveAuto(hexRgb('#FDF6E3')), 'light');
});

const GRAYS: Role[] = ['strong', 'text', 'faint', 'line'];
const LANES: Role[] = ['lane0', 'lane1', 'lane2', 'lane3', 'lane4', 'lane5'];
const ROLES: Role[] = [...GRAYS, 'ok', 'warn', 'bad', 'accent', ...LANES];
const BGS: Bg[] = ['sel', 'bar', 'barOn', 'chrome'];
/** 띠를 견줄 terminal 배경: Rex dark, Tokyo Night, 기본 dark, 흰색, solarized light */
const BG_CASES: Array<['dark' | 'light', string]> = [['dark', '#060A07'], ['dark', '#1A1B26'], ['dark', '#0B0B0B'], ['light', '#FFFFFF'], ['light', '#FDF6E3']];
const RANGE: Record<string, [number, number]> = { strong: [13, 99], text: [8, 99], faint: [4, 6], line: [2, 3] };

test('내장 palette의 대비: strong 13+, text 8+, faint 4~6, line 2~3, 이웃 단계 1.5배 이상', () => {
  const cases: Array<['dark' | 'light', string]> = [['dark', '#060A07'], ['dark', '#1A1B26'], ['light', '#FFFFFF']];
  for (const [name, bg] of cases) {
    const p = PALETTES[name];
    for (const r of GRAYS) {
      const c = contrast(hexRgb(p[r]), hexRgb(bg));
      const [lo, hi] = RANGE[r]!;
      assert.ok(c >= lo && c <= hi, `${name} ${r} ${p[r]} on ${bg}: ${c.toFixed(2)}`);
    }
    for (let i = 0; i < GRAYS.length - 1; i++) {
      const c = contrast(hexRgb(p[GRAYS[i]!]), hexRgb(p[GRAYS[i + 1]!]));
      assert.ok(c >= 1.5, `${name} ${GRAYS[i]}/${GRAYS[i + 1]}: ${c.toFixed(2)}`);
    }
    // 상태색, project 이름, 고른 줄도 읽힌다(4.5 이상)
    for (const r of ['ok', 'warn', 'bad', 'accent', ...LANES] as const) assert.ok(contrast(hexRgb(p[r]), hexRgb(bg)) >= 4.5, `${name} ${r} on ${bg}`);
    assert.ok(contrast(hexRgb(p.selFg), hexRgb(p.selBg)) >= 7);
    assert.ok(contrast(hexRgb(p.selFaint), hexRgb(p.selBg)) >= 4.5);
  }
});

test('dark와 light는 모든 역할에 fg를 준다. 띠와 고른 줄 위에서는 그 위의 색', () => {
  for (const name of ['dark', 'light'] as const) {
    const t = makeTheme(name);
    const p = PALETTES[name];
    for (const r of ROLES) {
      for (const on of [undefined, ...BGS]) assert.match(t.fg(r, on).color ?? '', /^#[0-9A-F]{6}$/, `${name} ${r} on ${on}`);
      assert.equal(t.fg(r).color, p[r], '바탕 없이는 palette 그대로');
      assert.equal(t.fg(r, 'sel').color, r === 'faint' || r === 'line' ? p.selFaint : p.selFg);
      assert.equal(t.fg(r, 'barOn').color, t.fg(r, 'sel').color);
    }
    assert.equal(t.fg('strong').bold, true);
    for (const r of ROLES.filter((x) => x !== 'strong')) assert.equal(t.fg(r).bold, undefined, '굵게는 strong에만');
    assert.deepEqual(t.bg('sel'), { backgroundColor: p.selBg });
    assert.deepEqual(t.bg('barOn'), { backgroundColor: p.selBg });
    assert.deepEqual(t.bg('chrome'), t.bg('bar'), '제목 띠와 도움말 띠는 구역 머리 띠와 같은 색');
  }
});

test('terminal theme: 색 값과 바탕색을 쓰지 않는다. 띠는 반전, 구역 머리 띠만 밑줄. NO_COLOR면 ANSI 색도 뺀다', () => {
  const term = makeTheme('terminal', false, hexRgb('#FFFFFF'));
  assert.deepEqual(term.fg('strong'), { bold: true });
  assert.deepEqual(term.fg('text'), {});
  assert.deepEqual(term.fg('faint'), { dimColor: true });
  assert.deepEqual(term.fg('line'), { dimColor: true });
  assert.deepEqual(term.fg('ok'), { color: 'green' });
  assert.deepEqual(term.fg('accent'), { color: 'cyan' });
  assert.deepEqual(term.fg('faint', 'bar'), { dimColor: true }, '밑줄 띠 위에서는 dim을 남긴다');
  for (const on of ['sel', 'barOn', 'chrome'] as const) {
    assert.deepEqual(term.fg('faint', on), {}, `반전(${on}) 위에서는 dim을 쓰지 않는다`);
    assert.deepEqual(term.fg('warn', on), {}, `반전(${on}) 위에서는 색을 쓰지 않는다`);
    assert.deepEqual(term.bg(on), { inverse: true });
  }
  assert.deepEqual(term.bg('bar'), { underline: true });
  const plain = makeTheme('terminal', true);
  for (const r of ['ok', 'warn', 'bad', 'accent', ...LANES] as const) assert.deepEqual(plain.fg(r), {});
  assert.deepEqual(plain.fg('faint'), { dimColor: true });
  for (const th of [term, plain]) for (const r of ROLES) for (const on of [undefined, ...BGS]) {
    assert.equal(th.fg(r, on).backgroundColor, undefined);
    assert.equal(th.fg(r, on).color === undefined || ['green', 'yellow', 'red', 'cyan', 'magenta', 'blue'].includes(th.fg(r, on).color ?? ''), true);
  }
});

test('띠의 색은 terminal의 실제 배경에서 계산하고, 모르면 DEFAULT_BG에서', () => {
  const bar = (name: 'dark' | 'light', bg: string | null) => makeTheme(name, false, bg ? hexRgb(bg) : null).bg('bar').backgroundColor;
  assert.equal(bar('dark', null), bar('dark', DEFAULT_BG.dark));
  assert.equal(bar('light', null), bar('light', DEFAULT_BG.light));
  assert.equal(bar('dark', '#0B0B0B'), '#2B2B2B', 'dark: 흰색 13%');
  assert.equal(bar('light', '#FFFFFF'), '#E8E8E8', 'light: 검정 9%');
  assert.notEqual(bar('dark', '#1A1B26'), bar('dark', '#0B0B0B'));
  for (const [name, bg] of BG_CASES) {
    const c = contrast(hexRgb(bar(name, bg) ?? ''), hexRgb(bg));
    assert.ok(c > 1.15 && c < 1.6, `${name} 띠와 바탕(${bg})의 대비 ${c.toFixed(2)}: 바탕과 갈리되 글보다 옅다`);
  }
});

test('띠 위 글의 대비 하한: faint 4.0, 나머지 4.5. 모자라면 strong 쪽으로 옮긴다', () => {
  for (const [name, bg] of BG_CASES) {
    const t = makeTheme(name, false, hexRgb(bg));
    const bar = hexRgb(t.bg('bar').backgroundColor ?? '');
    for (const r of ROLES) for (const on of ['bar', 'chrome'] as const) {
      const c = contrast(hexRgb(t.fg(r, on).color ?? ''), bar);
      assert.ok(c >= (r === 'faint' ? FAINT_MIN : TEXT_MIN) - 0.01, `${name} on ${bg}: ${r}(${on}) ${c.toFixed(2)}`);
    }
    const sel = hexRgb(PALETTES[name].selBg);
    for (const r of ROLES) assert.ok(contrast(hexRgb(t.fg(r, 'sel').color ?? ''), sel) >= 4.5, `${name} ${r} on sel`);
  }
  // 대비가 넉넉하면 그대로 두고, 모자라면 옮긴다
  assert.equal(readableOn('#F2F2F2', '#F2F2F2', '#2C2C2C', TEXT_MIN), '#F2F2F2');
  const lifted = readableOn('#9A6700', '#111111', '#E8E8E8', TEXT_MIN);
  assert.notEqual(lifted, '#9A6700', 'light의 warn은 띠 위에서 strong 쪽으로');
  assert.ok(contrast(hexRgb(lifted), hexRgb('#E8E8E8')) >= TEXT_MIN - 0.01);
});

/** 질의를 받으면 answer가 정한 대로 답하는 가짜 terminal(stdin은 readable과 read()로 읽힌다) */
function fakeTty(answer: (send: (s: string, ms: number) => void) => void) {
  const ee = new EventEmitter();
  const queue: Buffer[] = [];
  const st = { raw: [] as boolean[], asked: '', unref: 0 };
  const stdin: TtyIn = {
    isTTY: true, isRaw: false,
    setRawMode(m) { st.raw.push(m); this.isRaw = m; },
    unref() { st.unref++; },
    read: () => queue.shift() ?? null,
    on(e, f) { ee.on(e, f); }, off(e, f) { ee.off(e, f); },
  };
  const send = (s: string, ms: number) => { setTimeout(() => { queue.push(Buffer.from(s, 'latin1')); ee.emit('readable'); }, ms); };
  const stdout: TtyOut = { isTTY: true, write(s) { st.asked += s; answer(send); } };
  return { stdin, stdout, st, listeners: () => ee.listenerCount('readable') };
}
const DA1 = '\u001b[?62;22c';

test('auto의 배경 질의: OSC 11 뒤에 DA1을 묻고, DA1의 답이 오면 끝난다', async () => {
  // 둘 다 답한다(늦어도 timeout 전이면 그대로 기다린다)
  const a = fakeTty((send) => { send('\u001b]11;rgb:ffff/ffff/ffff\u001b\\', 300); send(DA1, 310); });
  assert.deepEqual(await queryBackground(a.stdin, a.stdout), [255, 255, 255]);
  assert.equal(a.st.asked, OSC11_QUERY + DA1_QUERY);
  assert.deepEqual(a.st.raw, [true, false], 'raw mode를 켰다가 되돌린다');
  assert.equal(a.listeners(), 0, '읽기를 멈춘다');
  assert.equal(a.st.unref, 1, 'pause가 아니라 unref로 놓는다(ink가 이어받는다)');
  // OSC 11을 모르는 terminal: DA1만 온다. timeout까지 기다리지 않는다
  const b = fakeTty((send) => send(DA1, 5));
  const t0 = Date.now();
  assert.equal(await queryBackground(b.stdin, b.stdout, 2000), null);
  assert.ok(Date.now() - t0 < 500);
  // 답이 여러 조각으로 온다
  const c = fakeTty((send) => { send('\u001b]11;rgb:06', 5); send('06/0a0a/0707\u0007\u001b[?6', 10); send('2c', 15); });
  assert.deepEqual(await queryBackground(c.stdin, c.stdout), [6, 10, 7]);
  // 아무 답이 없다: timeout 뒤 null
  const d = fakeTty(() => {});
  const t1 = Date.now();
  assert.equal(await queryBackground(d.stdin, d.stdout, 60), null);
  assert.ok(Date.now() - t1 >= 55);
  assert.equal(d.listeners(), 0);
});

test('pickTheme: tty면 auto는 --once여도 배경을 묻는다. dark와 light는 살아 있는 화면에서만 묻고, terminal과 NO_COLOR는 묻지 않는다', async () => {
  const source: Source = { rev: async () => 1, view: async () => { throw new Error('읽지 않는다'); } };
  const pick = async (args: BoardArgs, bg: string, env: NodeJS.ProcessEnv = {}) => {
    const t = fakeTty((send) => { send(`\u001b]11;rgb:${bg}\u001b\\`, 5); send(DA1, 10); });
    const th = await pickTheme(args, { source, env, stdin: t.stdin as unknown as NodeJS.ReadStream, stdout: t.stdout as unknown as NodeJS.WriteStream });
    return { asked: t.st.asked !== '', name: th.name, bar: th.bg('bar') };
  };
  const NIGHT = '1a1a/1b1b/2626';
  const night = makeTheme('dark', false, [26, 27, 38]).bg('bar');
  assert.deepEqual(await pick({}, NIGHT), { asked: true, name: 'dark', bar: night });
  assert.deepEqual(await pick({}, 'ffff/ffff/ffff'), { asked: true, name: 'light', bar: makeTheme('light').bg('bar') });
  assert.deepEqual(await pick({ once: true }, 'ffff/ffff/ffff'), { asked: true, name: 'light', bar: makeTheme('light').bg('bar') });
  assert.deepEqual(await pick({ theme: 'dark' }, NIGHT), { asked: true, name: 'dark', bar: night });
  assert.deepEqual(await pick({ theme: 'dark', once: true }, NIGHT), { asked: false, name: 'dark', bar: makeTheme('dark').bg('bar') });
  assert.deepEqual(await pick({ theme: 'terminal' }, NIGHT), { asked: false, name: 'terminal', bar: { underline: true } });
  assert.deepEqual(await pick({}, NIGHT, { NO_COLOR: '1' }), { asked: false, name: 'terminal', bar: { underline: true } });
});
