// `koguma board`의 실제 구현. 바깥에서는 main.ts를 거쳐 부른다(env.ts가 먼저 돌아야 한다).
// args는 CLI가 parse한 인자(--once, --cols, --rows, --theme, --no-color → once, cols, rows, theme, no_color).
// io.source는 자료, io.setting은 설정 `theme`의 값이다. 설정을 읽고 source를 만드는 일은 부르는 쪽이 한다.
import { render, renderToString } from 'ink';
import { App, firstRead } from './app.tsx';
import { layout, type Status } from './layout.ts';
import { initialUi, onView } from './model.ts';
import { queryBackground } from './osc11.ts';
import { Screen } from './screen.tsx';
import type { Source } from './source.ts';
import { chooseTheme, makeTheme, resolveAuto, ThemeError, type Theme, type ThemeName } from './theme.ts';

/** CLI가 parse한 인자 그대로. 보는 것은 once, cols, rows, theme, no_color이고 값은 문자열이거나 true다. */
export type BoardArgs = Readonly<Record<string, unknown>>;

export type BoardIO = {
  source: Source;
  /** 설정 `theme`의 값 */
  setting?: string | null | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  stdin?: NodeJS.ReadStream | undefined;
  stdout?: NodeJS.WriteStream | undefined;
  stderr?: NodeJS.WriteStream | undefined;
  copy?: ((text: string) => Promise<void>) | undefined;
  /** --once의 지금 시각(테스트용) */
  now?: Date | undefined;
};

export const num = (v: unknown): number | undefined => {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string') return undefined;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : undefined;
};

/**
 * theme을 고른다. 모르는 이름이면 ThemeError.
 * stdin과 stdout이 tty면 terminal에 배경색을 묻는다: auto는 그 밝기로 dark나 light를 고르고(--once여도),
 * 살아 있는 화면의 dark와 light는 띠의 색을 그 배경에서 계산한다. terminal theme과 --once의 dark, light는 묻지 않는다.
 * 답이 없거나 묻지 않으면 auto는 dark, 띠는 DEFAULT_BG 기준이다.
 */
export async function pickTheme(args: BoardArgs, io: Partial<BoardIO>): Promise<Theme> {
  if (args.theme === true) throw new ThemeError('--theme에 이름이 없습니다');
  const env = io.env ?? process.env;
  const { choice, noColor } = chooseTheme({ flag: typeof args.theme === 'string' ? args.theme : undefined, noColor: Boolean(args.no_color), env, setting: io.setting });
  const stdin = io.stdin ?? process.stdin;
  const stdout = io.stdout ?? process.stdout;
  const ask = choice === 'auto' || (choice !== 'terminal' && !args.once);
  const bg = ask && stdin.isTTY && stdout.isTTY ? await queryBackground(stdin, stdout) : null;
  const name: ThemeName = choice !== 'auto' ? choice : resolveAuto(bg);
  return makeTheme(name, noColor, bg);
}

/** 한 장을 글로 그린다(--once, tty 아님). alternate screen과 입력은 쓰지 않는다. */
export async function renderOnce(source: Source, theme: Theme, cols: number, rows: number, now: Date): Promise<string> {
  const { view } = await firstRead(source);
  const status: Status = { ok: view !== null, changedAt: null };
  const { screen } = layout({ view, ui: onView(initialUi(), view), cols, rows, now, status, toast: null });
  return renderToString(<Screen screen={screen} theme={theme} />, { columns: cols });
}

/** 보드 화면. 끝나면 exit code를 돌려준다. */
export async function run(args: BoardArgs, io: BoardIO): Promise<number> {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  let theme: Theme;
  try {
    theme = await pickTheme(args, io);
  } catch (e) {
    if (e instanceof ThemeError) { stderr.write(`koguma board: ${e.message}\n`); return 2; }
    throw e;
  }
  const cols = num(args.cols), rows = num(args.rows);
  if (args.once || !stdout.isTTY) {
    const c = cols ?? (stdout.isTTY ? stdout.columns : 120);
    const r = rows ?? (stdout.isTTY ? stdout.rows : 40);
    stdout.write(await renderOnce(io.source, theme, c, r, io.now ?? new Date()) + '\n');
    return 0;
  }
  const size = cols && rows ? { columns: cols, rows } : undefined;
  const first = await firstRead(io.source);
  const instance = render(<App source={io.source} first={first} theme={theme} size={size} copy={io.copy} />, {
    stdout,
    stdin: io.stdin ?? process.stdin,
    stderr,
    alternateScreen: true,
    incrementalRendering: false,
    exitOnCtrlC: true,
    patchConsole: false,
  });
  await instance.waitUntilExit();
  return 0;
}
