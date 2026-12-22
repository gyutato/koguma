// 색은 값이 아니라 역할로 쓴다. component는 hex를 직접 쓰지 않고 여기서 역할의 style만 받는다.
// dark와 light는 보이는 모든 글자에 fg를 준다(terminal의 기본 글자색에 맡기는 글자가 없다).
// 면은 한 줄짜리 띠뿐이다: 맨 위 제목 띠와 맨 아래 도움말 띠(chrome), 구역의 머리 띠(bar), focus된 구역의 머리 띠(barOn),
// 고른 줄(sel). 띠의 색은 terminal의 실제 배경(OSC 11의 답)에 흰색이나 검정을 조금 섞어 만든다. 그 밖의 칸은 칠하지 않는다.
// terminal theme은 색 값을 쓰지 않고 굵게, dim, 밑줄, ANSI 16색, inverse만 쓴다: 띠는 칠하지 않고 반전과 밑줄로 보인다.

import { isIn, THEME_CHOICES } from '../narrow.ts';
import type { ThemeChoice } from '../types.ts';

export type Role = 'strong' | 'text' | 'faint' | 'line' | 'ok' | 'warn' | 'bad'
  /** project 이름 */
  | 'accent'
  /** TRAIL에서 프로젝트를 가르는 색 */
  | 'lane0' | 'lane1' | 'lane2' | 'lane3' | 'lane4' | 'lane5';
/** 칸의 바탕. 어느 것도 아니면 terminal의 바탕 그대로다. */
export type Bg = 'sel' | 'bar' | 'barOn' | 'chrome';
export type ThemeName = Exclude<ThemeChoice, 'auto'>;

/** 띠(bar, chrome)를 terminal 배경에서 얼마나 띄우는가: dark는 흰색을, light는 검정을 이만큼 섞는다 */
export const BAR_MIX: Record<'dark' | 'light', number> = { dark: 0.13, light: 0.09 };
/** 띠 위 글의 최소 대비. faint는 FAINT_MIN, 나머지는 TEXT_MIN. 모자라면 strong 쪽으로 옮긴다 */
export const FAINT_MIN = 4.0;
export const TEXT_MIN = 4.5;
/** 배경을 모를 때(--once, tty 아님, terminal이 답하지 않음) 띠 색의 기준 */
export const DEFAULT_BG: Record<'dark' | 'light', string> = { dark: '#0B0B0B', light: '#FFFFFF' };

/** ink의 Text에 그대로 넘기는 style. 값이 없는 key는 두지 않는다. */
export type TextStyle = {
  color?: string;
  backgroundColor?: string;
  bold?: boolean;
  dimColor?: boolean;
  inverse?: boolean;
  underline?: boolean;
};

export type Palette = Record<Role, string> & {
  /** 고른 줄과 focus된 머리 띠의 바탕, 그 위의 글(진하게, 흐리게) */
  selBg: string; selFg: string; selFaint: string;
};

/**
 * 내장 palette. 대비 조건은 test/tui/theme.test.ts가 다시 계산한다.
 * dark: #060A07, #1A1B26 배경 둘 다에서 strong 13 이상, text 8 이상, faint 4~6, line 2~3, 이웃 단계 1.5배 이상.
 * light: 흰 배경에서 같은 조건.
 */
export const PALETTES: Record<'dark' | 'light', Palette> = {
  dark: {
    strong: '#F2F2F2', text: '#B8B8B8', faint: '#858585', line: '#5C5C5C', accent: '#8CC4EC',
    ok: '#6CCB7E', warn: '#E5B454', bad: '#F0706A',
    lane0: '#8CC4EC', lane1: '#E0A36A', lane2: '#8FCB8A', lane3: '#C7A0E0', lane4: '#E58FA3', lane5: '#7CCFC4',
    selBg: '#D0D0D0', selFg: '#0B0B0B', selFaint: '#4A4A4A',
  },
  light: {
    strong: '#111111', text: '#3A3A3A', faint: '#767676', line: '#A6A6A6', accent: '#1F64A6',
    ok: '#1A7F37', warn: '#9A6700', bad: '#CF222E',
    lane0: '#1F64A6', lane1: '#9A5B12', lane2: '#2B7A3A', lane3: '#7A3FA0', lane4: '#B03A55', lane5: '#137A70',
    selBg: '#3A3A3A', selFg: '#FFFFFF', selFaint: '#C4C4C4',
  },
};

export type Theme = {
  name: ThemeName;
  /** terminal theme에서 ANSI 색까지 뺐는가(NO_COLOR, --no-color) */
  noColor: boolean;
  /** 역할의 글자. on은 그 글자가 놓인 바탕이다(띠와 고른 줄 위에서는 그 위의 색으로 바꾼다). strong은 굵게. */
  fg(role: Role, on?: Bg): TextStyle;
  /** 바탕의 style. dark와 light는 색, terminal은 반전(bar만 밑줄). */
  bg(b: Bg): TextStyle;
};

const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];

/**
 * 띠 위의 글자색. fg의 대비가 min보다 모자라면 toward(strong) 쪽으로 1/20씩 옮긴다(light의 warn, ok, faint).
 * 끝까지 모자라면 toward.
 */
export function readableOn(fg: string, toward: string, bg: string, min: number): string {
  const f = hexRgb(fg), t = hexRgb(toward), b = hexRgb(bg);
  for (let k = 0; k <= 20; k++) {
    const c = mixRgb(f, t, k / 20);
    if (contrast(c, b) >= min) return k ? rgbHex(c) : fg;
  }
  return toward;
}

function paletteTheme(name: 'dark' | 'light', terminalBg: Rgb | null): Theme {
  const p = PALETTES[name];
  const bar = rgbHex(mixRgb(terminalBg ?? hexRgb(DEFAULT_BG[name]), name === 'dark' ? WHITE : BLACK, BAR_MIX[name]));
  const BG: Record<Bg, string> = { sel: p.selBg, bar, barOn: p.selBg, chrome: bar };
  return {
    name,
    noColor: false,
    fg: (role, on) => {
      const bold = role === 'strong' ? { bold: true } : {};
      if (on === 'sel' || on === 'barOn') return { color: role === 'faint' || role === 'line' ? p.selFaint : p.selFg, ...bold };
      if (on === 'bar' || on === 'chrome') return { color: readableOn(p[role], p.strong, bar, role === 'faint' ? FAINT_MIN : TEXT_MIN), ...bold };
      return { color: p[role], ...bold };
    },
    bg: (b) => ({ backgroundColor: BG[b] }),
  };
}

const ANSI: Partial<Record<Role, string>> = {
  ok: 'green', warn: 'yellow', bad: 'red', accent: 'cyan',
  lane0: 'cyan', lane1: 'yellow', lane2: 'green', lane3: 'magenta', lane4: 'red', lane5: 'blue',
};

function terminalTheme(noColor: boolean): Theme {
  return {
    name: 'terminal',
    noColor,
    fg: (role, on) => {
      if (role === 'strong') return { bold: true };
      // 반전된 바탕 위에서는 dim과 색을 쓰지 않는다(반전된 dim은 terminal마다 읽기 어렵다)
      const inv = on === 'sel' || on === 'barOn' || on === 'chrome';
      if (role === 'faint' || role === 'line') return inv ? {} : { dimColor: true };
      const c = ANSI[role];
      return c && !noColor && !inv ? { color: c } : {};
    },
    // 구역 머리 띠(bar)는 반전하지 않고 밑줄만: focus된 머리(barOn)만 반전해야 focus가 갈린다
    bg: (b) => (b === 'bar' ? { underline: true } : { inverse: true }),
  };
}

/** terminalBg는 OSC 11로 읽은 terminal의 배경. 모르면 DEFAULT_BG로 띠 색을 정한다. terminal theme은 쓰지 않는다. */
export function makeTheme(name: ThemeName, noColor = false, terminalBg: Rgb | null = null): Theme {
  return name === 'terminal' ? terminalTheme(noColor) : paletteTheme(name, terminalBg);
}

// ---- 고르는 순서 ----

export class ThemeError extends Error {}

/** NO_COLOR는 값이 비어 있지 않을 때만 켜진 것으로 본다(no-color.org). */
export const noColorEnv = (env: NodeJS.ProcessEnv): boolean => Boolean(env['NO_COLOR']);

function check(value: string, from: string): ThemeChoice {
  if (isIn(THEME_CHOICES, value)) return value;
  throw new ThemeError(`모르는 theme입니다: ${value} (${from}). 쓸 수 있는 것: ${THEME_CHOICES.join(', ')}`);
}

export type ThemeInputs = {
  /** --theme 값 */
  flag?: string | undefined;
  /** --no-color */
  noColor?: boolean | undefined;
  env: NodeJS.ProcessEnv;
  /** 설정 `theme`의 값. 설정을 읽는 일은 부르는 쪽이 한다. */
  setting?: string | null | undefined;
};

/**
 * --theme > KOGUMA_THEME > 설정 theme > auto. 모르는 이름은 어느 자리에 있든 ThemeError.
 * NO_COLOR(또는 --no-color)는 이 순서보다 앞선다: 그때는 색을 뺀 terminal이다.
 * 결과가 auto면 부르는 쪽이 배경을 물어 resolveAuto로 정한다.
 */
export function chooseTheme(o: ThemeInputs): { choice: ThemeChoice; noColor: boolean } {
  const env = o.env['KOGUMA_THEME'];
  const picked = o.flag !== undefined ? check(o.flag, '--theme')
    : env ? check(env, 'KOGUMA_THEME')
    : o.setting ? check(o.setting, '설정 theme')
    : 'auto';
  if (o.noColor || noColorEnv(o.env)) return { choice: 'terminal', noColor: true };
  return { choice: picked, noColor: false };
}

// ---- 색 계산, 대비와 auto ----

export type Rgb = [number, number, number];

export function hexRgb(hex: string): Rgb {
  const h = hex.replace('#', '');
  const c = (i: number) => parseInt(h.slice(i, i + 2), 16);
  return [c(0), c(2), c(4)];
}

export const rgbHex = (c: Rgb): string => '#' + c.map((x) => Math.round(x).toString(16).padStart(2, '0')).join('').toUpperCase();

/** a에서 b 쪽으로 t만큼 옮긴 색(반올림하지 않는다) */
export const mixRgb = (a: Rgb, b: Rgb, t: number): Rgb =>
  [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** WCAG 2의 상대 휘도. */
export function luminance([r, g, b]: Rgb): number {
  const lin = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG 2의 대비. */
export function contrast(a: Rgb, b: Rgb): number {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** 배경색을 알면 본문(text) 대비가 더 큰 쪽을 고른다. 모르면 dark. */
export function resolveAuto(bg: Rgb | null): 'dark' | 'light' {
  if (!bg) return 'dark';
  return contrast(hexRgb(PALETTES.light.text), bg) > contrast(hexRgb(PALETTES.dark.text), bg) ? 'light' : 'dark';
}
