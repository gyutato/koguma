// 색은 값이 아니라 역할로 쓴다. component는 hex를 직접 쓰지 않고 여기서 역할의 style만 받는다.
// dark와 light는 보이는 모든 글자에 fg를 준다(terminal의 기본 글자색에 맡기는 글자가 없다). 배경은 칠하지 않는다.
// terminal은 색 값을 쓰지 않고 굵게, dim, ANSI 16색, inverse만 쓴다.

export type Role = 'strong' | 'text' | 'faint' | 'line' | 'ok' | 'warn' | 'bad';
export type ThemeName = 'dark' | 'light' | 'terminal';
export type ThemeChoice = ThemeName | 'auto';
export const THEME_CHOICES: readonly ThemeChoice[] = ['dark', 'light', 'terminal', 'auto'];

/** ink의 Text에 그대로 넘기는 style. 값이 없는 key는 두지 않는다. */
export type TextStyle = {
  color?: string;
  backgroundColor?: string;
  bold?: boolean;
  dimColor?: boolean;
  inverse?: boolean;
};

export type Palette = Record<Role, string> & { selFg: string; selBg: string };

/**
 * 내장 palette. spec의 시작 값에서 dark의 text와 line, light의 line을 고쳤다(대비 계산은 test/tui/theme.test.ts가 다시 한다).
 * dark: #060A07, #1A1B26 배경 둘 다에서 strong 13 이상, text 8 이상, faint 4~6, line 2~3, 이웃 단계 1.5배 이상.
 * light: 흰 배경에서 같은 조건.
 */
export const PALETTES: Record<'dark' | 'light', Palette> = {
  dark: {
    strong: '#F2F2F2', text: '#B8B8B8', faint: '#858585', line: '#555555',
    ok: '#6CCB7E', warn: '#E5B454', bad: '#F0706A', selFg: '#0B0B0B', selBg: '#D0D0D0',
  },
  light: {
    strong: '#111111', text: '#3A3A3A', faint: '#767676', line: '#A8A8A8',
    ok: '#1A7F37', warn: '#9A6700', bad: '#CF222E', selFg: '#FFFFFF', selBg: '#3A3A3A',
  },
};

export type Theme = {
  name: ThemeName;
  /** terminal theme에서 ANSI 색까지 뺐는가(NO_COLOR, --no-color) */
  noColor: boolean;
  /** 역할의 글자. strong은 굵게를 함께 준다. */
  style(role: Role): TextStyle;
  /** 역할의 반전(배지, focus된 이름표). */
  inverse(role: Role): TextStyle;
  /** 고른 줄. strong이면 굵게를 남긴다. */
  sel(role: Role): TextStyle;
};

function paletteTheme(name: 'dark' | 'light'): Theme {
  const p = PALETTES[name];
  const bold = (role: Role): TextStyle => (role === 'strong' ? { bold: true } : {});
  return {
    name,
    noColor: false,
    style: (role) => ({ color: p[role], ...bold(role) }),
    // 반전은 SGR 7에 맡기지 않고 fg와 bg를 직접 준다: 글자색이 terminal의 배경색이 되는 것을 막는다
    inverse: (role) => ({ color: p.selFg, backgroundColor: p[role], ...bold(role) }),
    sel: (role) => ({ color: p.selFg, backgroundColor: p.selBg, ...bold(role) }),
  };
}

const ANSI: Partial<Record<Role, string>> = { ok: 'green', warn: 'yellow', bad: 'red' };

function terminalTheme(noColor: boolean): Theme {
  const style = (role: Role): TextStyle => {
    if (role === 'strong') return { bold: true };
    if (role === 'faint' || role === 'line') return { dimColor: true };
    const c = ANSI[role];
    return c && !noColor ? { color: c } : {};
  };
  return {
    name: 'terminal',
    noColor,
    style,
    inverse: (role) => ({ ...style(role), dimColor: false, inverse: true }),
    sel: (role) => (role === 'strong' ? { bold: true, inverse: true } : { inverse: true }),
  };
}

export function makeTheme(name: ThemeName, noColor = false): Theme {
  return name === 'terminal' ? terminalTheme(noColor) : paletteTheme(name);
}

// ---- 고르는 순서 ----

export class ThemeError extends Error {}

/** NO_COLOR는 값이 비어 있지 않을 때만 켜진 것으로 본다(no-color.org). */
export const noColorEnv = (env: NodeJS.ProcessEnv): boolean => Boolean(env['NO_COLOR']);

function check(value: string, from: string): ThemeChoice {
  if ((THEME_CHOICES as readonly string[]).includes(value)) return value as ThemeChoice;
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

// ---- 대비와 auto ----

export type Rgb = [number, number, number];

export function hexRgb(hex: string): Rgb {
  const h = hex.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
}

/** WCAG 2의 상대 휘도. */
export function luminance([r, g, b]: Rgb): number {
  const lin = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG 2의 대비. */
export function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** 배경색을 알면 본문(text) 대비가 더 큰 쪽을 고른다. 모르면 dark. */
export function resolveAuto(bg: Rgb | null): 'dark' | 'light' {
  if (!bg) return 'dark';
  return contrast(hexRgb(PALETTES.light.text), bg) > contrast(hexRgb(PALETTES.dark.text), bg) ? 'light' : 'dark';
}
