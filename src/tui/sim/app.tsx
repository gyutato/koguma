// 살아 있는 simulator 화면. 키를 받아 World에 걸음을 시키고 다시 그린다. 앞의 걸음이 끝난 뒤에 다음 키를 처리한다.
import { useEffect, useRef, useState } from 'react';
import { useApp, useInput, useWindowSize, type Key } from 'ink';
import type { Gap } from '../../spec/check.ts';
import type { Move } from '../../spec/engine.ts';
import { NOTHING } from '../../spec/command.ts';
import type { World } from '../../spec/world.ts';
import { Screen } from '../screen.tsx';
import type { Theme } from '../theme.ts';
import { layout } from './layout.ts';
import { commandForm, editForm, focusOn, initialUi, isClock, PANES, saveForm, settle, snapshot, submit, triggerForm, type Form, type Snapshot, type Ui } from './model.ts';

export type SimProps = {
  world: World; theme: Theme; session: string;
  /** 맹점을 계산한다. 오래 걸리므로 화면을 먼저 띄우고 부른다 */
  gaps: () => Promise<Gap[]>;
  /** 파일을 새로 쓴다. 이미 있으면 실패한다 */
  write: (file: string, text: string) => void;
  size?: { columns: number; rows: number } | undefined;
};
const CLOCK: Record<string, number> = { m: 1, h: 60, d: 1440 };

export function Sim({ world, theme, session, gaps, write, size }: SimProps) {
  const winSize = useWindowSize(), { exit } = useApp();
  const cols = size?.columns ?? winSize.columns, rows = size?.rows ?? winSize.rows;
  const found = useRef<Gap[] | null>(null), undone = useRef<Move[]>([]), queue = useRef<Promise<void>>(Promise.resolve());
  const first = useRef<{ s: Snapshot; ui: Ui } | null>(null);
  first.current ??= (() => { const s = snapshot(world, session, null), ui = initialUi(session); return { s, ui: { ...ui, sel: settle(s.items, 0) } }; })();
  const [live, setLive] = useState(first.current);
  const ref = useRef(live);
  const show = (ui: Ui, s: Snapshot = ref.current.s) => { ref.current = { s, ui }; setLive(ref.current); };
  /** 상태를 다시 읽는다. home이면 고른 자리를 목록의 처음(그 세션의 선택)으로 옮긴다 */
  const reread = (ui: Ui, home = false) => {
    const s = snapshot(world, ui.session, found.current);
    show({ ...ui, sel: settle(s.items, home ? 0 : ui.sel), top: { ...ui.top, ...(home ? { event: 0, report: 0 } : {}) } }, s);
  };

  useEffect(() => {
    let on = true;
    gaps().then((g) => { if (on) { found.current = g; reread(ref.current.ui); } }, (e: unknown) => { if (on) show({ ...ref.current.ui, toast: `맹점을 계산하지 못했다: ${e instanceof Error ? e.message : String(e)}` }); });
    return () => { on = false; };
  }, []);

  const take = async (ui: Ui, move: Move) => {
    await world.step(move);
    undone.current = [];
    const next = move.with?.[world.spec.sim?.fresh ?? ''] ?? move.with?.[world.spec.sim?.session ?? ''] ?? ui.session;
    // 열린 선택이 바뀌는 것은 출발점뿐이다. 명령을 친 뒤에는 고른 자리를 둔다
    reread({ ...ui, form: null, session: next, top: { ...ui.top, report: 0 }, ...(ui.side === 'report' ? {} : { side: 'report' as const }) }, move.on !== undefined);
  };
  const fire = async (ui: Ui, form: Form) => {
    const r = submit(form);
    if (typeof r === 'string') { show({ ...ui, form, toast: r }); return; }
    if ('move' in r) { await take(ui, r.move); return; }
    write(r.save.file, world.save(r.save.title));
    show({ ...ui, form: null, toast: `${r.save.file}에 저장했다` });
  };
  const open = async (ui: Ui, form: Form) => { if (form.fields.length) show(focusOn({ ...ui, form }, 'event')); else await fire(ui, form); };

  const formKey = async (ui: Ui, form: Form, input: string, key: Key) => {
    if (key.escape) { show({ ...ui, form: null }); return; }
    if (key.return) { await fire(ui, form); return; }
    const name = key.upArrow || (key.tab && key.shift) ? 'up' : key.downArrow || key.tab ? 'down' : key.leftArrow ? 'left' : key.rightArrow ? 'right' : key.backspace || key.delete ? 'erase' : undefined;
    if (name) show({ ...ui, form: editForm(form, { name }) });
    else if (input && !key.ctrl && !key.meta) show({ ...ui, form: editForm(form, { text: input.replace(/[\u0000-\u001f\u007f]+/g, ' ') }) });
  };

  const select = async (ui: Ui) => {
    const it = ref.current.s.items[ui.sel];
    if (ui.focus !== 'event' || !it || it.kind === 'head') return;
    if (it.kind === 'trigger') {
      if (world.spec.triggers?.[it.name]?.direct) {
        const at = ref.current.s.items.findIndex((x) => x.kind === 'direct');
        show({ ...ui, sel: at < 0 ? ui.sel : at, toast: '직접 입력은 아래 목록에서 명령을 고른다' });
      } else await open(ui, triggerForm(world, ui.session, it.name));
    } else if (it.kind === 'option' && it.blocked) show({ ...ui, toast: `고를 수 없다: ${it.blocked}` });
    else if (it.kind === 'option' && it.form === NOTHING) show({ ...ui, toast: '아무것도 하지 않는다. 바뀌는 것이 없다' });
    else await open(ui, commandForm(world, ui.session, it.form, it.by));
  };

  const rewind = async (ui: Ui, n: number) => {
    undone.current = [...world.moves.slice(n), ...undone.current];
    await world.rewind(n);
    reread({ ...ui, toast: `${n}걸음까지로 되돌렸다. U로 다시 한다` }, true);
  };

  /** 글자 키 하나 */
  const letter = async (ui: Ui, ch: string) => {
    const { s } = ref.current, clock = CLOCK[ch], pane = PANES[Number(ch) - 1];
    if (pane) { show(focusOn(ui, pane)); return; }
    if (clock !== undefined) {
      const on = Object.keys(world.spec.triggers ?? {}).find((t) => isClock(world.spec, t));
      await take(ui, { after: clock, ...(on ? { on } : {}) });
      return;
    }
    switch (ch) {
      case 'q': exit(); return;
      case 'j': move(ui, 1); return;
      case 'k': move(ui, -1); return;
      case 'g': move(ui, -1e9); return;
      case 'G': move(ui, 1e9); return;
      case ' ': move(ui, layout(s, ui, cols, rows).metrics.page[ui.focus]); return;
      case 's': { const i = s.sessions.indexOf(ui.session); reread({ ...ui, session: s.sessions[(i + 1) % s.sessions.length] ?? ui.session }, true); return; }
      case 'n': { const name = world.fresh(s.sessions); reread({ ...ui, session: name, toast: `새 세션 ${name}. 출발점을 일으키면 생긴다` }, true); return; }
      case 'u': if (world.moves.length) await rewind(ui, world.moves.length - 1); return;
      case 'r': if (world.moves.length) await rewind(ui, 0); return;
      case 'U': {
        const [next, ...left] = undone.current;
        if (!next) return;
        await take(ui, next);
        undone.current = left;
        return;
      }
      case 'w': show(focusOn({ ...ui, form: saveForm(world.moves.length) }, 'event')); return;
    }
  };
  const move = (ui: Ui, d: number) => {
    const { s } = ref.current, m = layout(s, ui, cols, rows).metrics;
    if (ui.focus === 'event') { show({ ...ui, top: m.top, sel: settle(s.items, ui.sel + d, d > 0 ? 1 : -1) }); return; }
    show({ ...ui, top: { ...m.top, [ui.focus]: Math.min(Math.max(0, m.top[ui.focus] + d), m.max[ui.focus]) } });
  };

  const handle = async (input: string, key: Key) => {
    const ui: Ui = { ...ref.current.ui, toast: null };
    if (ui.form) { await formKey(ui, ui.form, input, key); return; }
    const page = layout(ref.current.s, ui, cols, rows).metrics.page[ui.focus];
    if (key.return) await select(ui);
    else if (key.escape) show(ui);
    else if (key.tab) show(focusOn(ui, PANES[(PANES.indexOf(ui.focus) + (key.shift ? PANES.length - 1 : 1)) % PANES.length] ?? 'event'));
    else if (key.upArrow) move(ui, -1);
    else if (key.downArrow) move(ui, 1);
    else if (key.pageUp) move(ui, -page);
    else if (key.pageDown) move(ui, page);
    else if (key.home) move(ui, -1e9);
    else if (key.end) move(ui, 1e9);
    else if (!key.ctrl && !key.meta) for (const ch of input) { if (ref.current.ui.form) break; await letter({ ...ref.current.ui, toast: null }, ch); }
  };
  useInput((input, key) => {
    queue.current = queue.current.then(() => handle(input, key)).catch((e: unknown) => { show({ ...ref.current.ui, toast: `하지 못했다: ${e instanceof Error ? e.message : String(e)}` }); });
  });

  return <Screen screen={layout(live.s, live.ui, cols, rows).screen} theme={theme} />;
}
