// theme: 고르는 순서, 모르는 이름, NO_COLOR, auto(OSC 11), 내장 palette의 대비 조건.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { DA1_QUERY, OSC11_QUERY, parseOsc11, queryBackground, type TtyIn, type TtyOut } from '../../src/tui/osc11.ts';
import { chooseTheme, contrast, hexRgb, makeTheme, PALETTES, resolveAuto, ThemeError, type Role } from '../../src/tui/theme.ts';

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
    // 상태색과 고른 줄도 읽힌다(4.5 이상)
    for (const r of ['ok', 'warn', 'bad'] as const) assert.ok(contrast(hexRgb(p[r]), hexRgb(bg)) >= 4.5, `${name} ${r} on ${bg}`);
    assert.ok(contrast(hexRgb(p.selFg), hexRgb(p.selBg)) >= 7);
  }
});

test('dark와 light는 모든 역할에 fg를 주고, terminal은 색 값을 쓰지 않는다', () => {
  for (const name of ['dark', 'light'] as const) {
    const t = makeTheme(name);
    for (const r of [...GRAYS, 'ok', 'warn', 'bad'] as Role[]) {
      assert.match(t.style(r).color ?? '', /^#[0-9A-F]{6}$/, `${name} ${r}`);
      assert.ok(t.inverse(r).color && t.inverse(r).backgroundColor);
      assert.ok(t.sel(r).color && t.sel(r).backgroundColor);
    }
    assert.equal(t.style('strong').bold, true);
    assert.equal(t.style('text').bold, undefined, '굵게는 strong에만');
  }
  const term = makeTheme('terminal');
  assert.deepEqual(term.style('strong'), { bold: true });
  assert.deepEqual(term.style('text'), {});
  assert.deepEqual(term.style('faint'), { dimColor: true });
  assert.deepEqual(term.style('ok'), { color: 'green' });
  assert.equal(term.inverse('warn').inverse, true);
  assert.deepEqual(term.sel('text'), { inverse: true });
  const plain = makeTheme('terminal', true);
  assert.deepEqual(plain.style('ok'), {});
  assert.deepEqual(plain.style('bad'), {});
  assert.deepEqual(plain.style('faint'), { dimColor: true });
  assert.equal(plain.inverse('warn').inverse, true);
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
