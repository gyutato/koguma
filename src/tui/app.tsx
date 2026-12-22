// 살아 있는 보드 화면: 자료를 주기적으로 읽고, 키를 받고, 크기가 바뀌면 다시 그린다.
// 그리는 일은 layout(순수)과 Screen(ink)에 맡기고, 여기서는 상태와 시간과 입출력만 다룬다.
import { spawn } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { useEffect, useRef, useState } from 'react';
import { useApp, useInput, useWindowSize } from 'ink';
import { FLASH_MS, layout, type Frame, type Status } from './layout.ts';
import { initialUi, keysOf, onView, step, type Metrics, type UiState } from './model.ts';
import { Screen } from './screen.tsx';
import type { Source } from './source.ts';
import type { Theme } from './theme.ts';
import type { View } from './view.ts';

export const REV_MS = 400;
export const REREAD_MS = 5000;
export const TICK_MS = 1000;
export const TOAST_MS = 2000;

/** 돌아갈 명령을 시스템 클립보드에 넣는다(macOS pbcopy). */
export function pbcopy(text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn('pbcopy', { stdio: ['pipe', 'ignore', 'ignore'] });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`pbcopy exit ${code}`))));
    p.stdin.end(text);
  });
}

/** 첫 읽기의 결과. 화면을 띄우기 전에 읽어 두어 첫 frame부터 내용이 있게 한다. */
export type FirstRead = { view: View | null; rev: number | null };

export async function firstRead(source: Source): Promise<FirstRead> {
  try {
    const rev = await source.rev();
    return { view: await source.view(), rev };
  } catch {
    return { view: null, rev: null };
  }
}

const minuteOf = (d: Date) => Math.floor(d.getTime() / 60000);

/** 화면에 보일 내용이 같은가. 읽은 시각(generated_at)은 읽을 때마다 다르고 화면에 쓰지 않으므로 뺀다. */
const sameView = (a: View | null, b: View): boolean => a !== null && isDeepStrictEqual({ ...a, generated_at: '' }, { ...b, generated_at: '' });

export type AppProps = {
  source: Source;
  first: FirstRead;
  theme: Theme;
  /** 주면 window 크기 대신 이 크기로 그린다(테스트, --cols/--rows). */
  size?: { columns: number; rows: number } | undefined;
  /** 지금 시각. 테스트에서 고정한다. */
  clock?: (() => Date) | undefined;
  /** 돌아갈 명령 복사. 테스트에서는 가짜를 넣는다. */
  copy?: ((text: string) => Promise<void>) | undefined;
  /** 주기(ms). 0이면 그 timer를 쓰지 않는다. */
  revMs?: number | undefined;
  rereadMs?: number | undefined;
  tickMs?: number | undefined;
  toastMs?: number | undefined;
};

type Live = { view: View | null; status: Status; ui: UiState; toast: string | null };

export function App({ source, first, theme, size, clock = () => new Date(), copy = pbcopy, revMs = REV_MS, rereadMs = REREAD_MS, tickMs = TICK_MS, toastMs = TOAST_MS }: AppProps) {
  const winSize = useWindowSize();
  const cols = size?.columns ?? winSize.columns;
  const rows = size?.rows ?? winSize.rows;
  const { exit } = useApp();
  const lastRev = useRef<number | null>(first.rev);
  const reading = useRef(false);
  const toastTimer = useRef<NodeJS.Timeout | null>(null);
  const flashTimer = useRef<NodeJS.Timeout | null>(null);

  const [live, setLive] = useState<Live>(() => ({
    view: first.view, status: { ok: first.view !== null, changedAt: null }, ui: onView(initialUi(), first.view), toast: null,
  }));
  const [now, setNow] = useState(() => clock());
  const liveRef = useRef(live);
  liveRef.current = live;

  const fail = () => setLive((s) => (s.status.ok ? { ...s, status: { ...s.status, ok: false } } : s));

  /**
   * rev가 바뀌었거나(force면 언제나) 마지막 읽기가 실패했으면 다시 읽는다. 실패하면 마지막 내용을 둔다.
   * 읽은 내용이 그대로면 화면을 건드리지 않는다: 다시 그리려면 layout 전체를 다시 계산해야 한다.
   * 한 번에 하나만 돈다: 앞의 읽기가 끝나지 않았으면 이번 것은 건너뛴다(다음 주기가 다시 본다).
   */
  const read = async (force: boolean) => {
    if (reading.current) return;
    reading.current = true;
    try {
      const r = await source.rev();
      if (!force && r === lastRev.current && liveRef.current.status.ok) return;
      const v = await source.view();
      const changed = lastRev.current !== null && r !== lastRev.current;
      lastRev.current = r;
      if (!changed && liveRef.current.status.ok && sameView(liveRef.current.view, v)) return;
      const at = clock();
      setNow(at);
      if (changed) {
        // '갱신됨'을 끄려고 한 번 더 그린다. 시계보다 timer가 조금 일찍 울려도 끝난 뒤가 되도록 여유를 둔다
        if (flashTimer.current) clearTimeout(flashTimer.current);
        flashTimer.current = setTimeout(() => setNow(clock()), FLASH_MS + 50);
      }
      setLive((s) => ({ ...s, view: v, ui: onView(s.ui, v), status: { ok: true, changedAt: changed ? at.getTime() : s.status.changedAt } }));
    } catch {
      fail();
    } finally {
      reading.current = false;
    }
  };
  const readRef = useRef(read);
  readRef.current = read;

  const toast = (text: string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setLive((s) => ({ ...s, toast: text }));
    toastTimer.current = setTimeout(() => { setLive((s) => ({ ...s, toast: null })); setNow(clock()); }, toastMs);
  };

  useEffect(() => {
    const timers: NodeJS.Timeout[] = [];
    if (revMs) timers.push(setInterval(() => void readRef.current(false), revMs));
    if (rereadMs) timers.push(setInterval(() => void readRef.current(true), rereadMs));
    // 화면의 시간은 분 단위라 분이 바뀔 때만 다시 그린다. 지난 시간(12m)도 이때 함께 바뀌므로 최대 1분 늦을 수 있다.
    // 분에 맞춘 timer 하나로 하지 않는 것은 잠들었다 깨어난 뒤에도 바로 맞게 하기 위해서다
    if (tickMs) timers.push(setInterval(() => setNow((was) => { const at = clock(); return minuteOf(at) === minuteOf(was) ? was : at; }), tickMs));
    return () => {
      for (const t of timers) clearInterval(t);
      if (toastTimer.current) clearTimeout(toastTimer.current);
      if (flashTimer.current) clearTimeout(flashTimer.current);
    };
  }, [source, revMs, rereadMs, tickMs]);

  const frame = (s: Live, ui: UiState = s.ui): Frame => ({ view: s.view, ui, cols, rows, now, status: s.status, toast: s.toast });

  const doCopy = (target: Metrics['copy']) => {
    if (!target) { toast('돌아갈 명령이 없습니다'); return; }
    copy(target.command).then(() => toast('돌아갈 명령을 복사했습니다'), () => toast('복사하지 못했습니다'));
  };

  useInput((input, key) => {
    const names = keysOf(input, key);
    if (!names.length) return;
    const s = liveRef.current;
    let ui = s.ui;
    // 한 덩어리로 온 키는 차례로: 키마다 그 상태로 그린 화면의 값을 보고 처리한다
    for (const k of names) {
      const r = step(ui, k, layout(frame(s, ui)).metrics);
      ui = r.ui;
      if (r.effect === 'quit') { exit(); return; }
      if (r.effect === 'copy') doCopy(layout(frame(s, ui)).metrics.copy);
      if (r.effect === 'reread') { void readRef.current(true); toast('새로 읽었습니다'); }
    }
    setLive((cur) => ({ ...cur, ui }));
  });

  return <Screen screen={layout(frame(live)).screen} theme={theme} />;
}
