// `koguma spec sim`의 구현. 바깥에서는 main.ts를 거쳐 부른다.
import { readFileSync, writeFileSync } from 'node:fs';
import { render, renderToString } from 'ink';
import type { Gap } from '../../spec/check.ts';
import { gapsInThread } from '../../spec/gaps.ts';
import { loadSpec, parseScenario } from '../../spec/load.ts';
import { World } from '../../spec/world.ts';
import { isIn } from '../../narrow.ts';
import { num, pickTheme } from '../run.tsx';
import { Screen } from '../screen.tsx';
import type { Theme } from '../theme.ts';
import { Sim } from './app.tsx';
import { layout } from './layout.ts';
import { focusOn, initialUi, PANES, settle, snapshot, type Pane } from './model.ts';

/** 한 장을 글로 그린다(--once). */
export function renderSim(world: World, session: string, gaps: Gap[] | null, theme: Theme, cols: number, rows: number, pane: Pane = 'event'): string {
  const s = snapshot(world, session, gaps), ui = focusOn({ ...initialUi(session), sel: settle(s.items, 0) }, pane);
  return renderToString(<Screen screen={layout(s, ui, cols, rows).screen} theme={theme} />, { columns: cols });
}

/** 마지막 걸음의 세션. 없으면 새 세션 */
export function lastSession(world: World): string {
  const { session = '', fresh = '' } = world.spec.sim ?? {}, all = world.sessions();
  for (const m of [...world.moves].reverse()) { const v = m.with?.[fresh] ?? m.with?.[session]; if (v !== undefined) return v; }
  return all[0] ?? world.fresh();
}

/** args: [scenario 파일] --once --cols --rows --theme --no-color --pane <이름> --session <id> */
export async function run(args: Readonly<Record<string, unknown>> & { _: string[] }): Promise<number> {
  try {
    const world = new World(loadSpec()), file = args._[0], pane = args.pane ?? 'event';
    if (!isIn(PANES, pane)) throw new Error(`모르는 pane입니다. 쓸 수 있는 것: ${PANES.join(', ')}`);
    if (file !== undefined) await world.play(parseScenario(readFileSync(file, 'utf8')).steps);
    const session = typeof args.session === 'string' ? args.session : lastSession(world), theme = await pickTheme(args, {});
    const cols = num(args.cols), rows = num(args.rows), { stdout } = process;
    if (args.once || !stdout.isTTY) {
      stdout.write(renderSim(world, session, await gapsInThread(true), theme, cols ?? stdout.columns ?? 120, rows ?? stdout.rows ?? 40, pane) + '\n');
      return 0;
    }
    const instance = render(
      <Sim world={world} theme={theme} session={session} gaps={() => gapsInThread()} write={(f, text) => writeFileSync(f, text, { flag: 'wx' })} size={cols && rows ? { columns: cols, rows } : undefined} />,
      { alternateScreen: true, incrementalRendering: false, exitOnCtrlC: true, patchConsole: false },
    );
    await instance.waitUntilExit();
    world.close();
    return 0;
  } catch (e) {
    process.stderr.write(`koguma spec sim: ${e instanceof Error ? e.message : String(e)}\n`);
    return 2;
  }
}
