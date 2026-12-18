// 화면의 상태와 키 처리. 순수 함수만 둔다: 입출력과 시간은 부르는 쪽(app.tsx)이 맡는다.
import type { View } from './view.ts';

export type RegionId = 'attn' | 'board' | 'trail';

export type UiState = {
  /** focus된 영역 */
  focus: RegionId;
  /** 정리할 것에서 고른 항목의 key. 순서가 아니라 항목을 따라간다. */
  selKey: string | null;
  /** 고른 항목의 자리. 그 항목이 사라지면 이 자리의 항목으로 간다. */
  selIndex: number;
  /** 영역마다 위에서 가린 줄 수 */
  top: Record<RegionId, number>;
  /** 좁은 화면에서 왼쪽 줄기(stem)와 TRAIL 가운데 무엇을 보는가 */
  narrow: 'stem' | 'trail';
};

export const initialUi = (): UiState => ({ focus: 'attn', selKey: null, selIndex: 0, top: { attn: 0, board: 0, trail: 0 }, narrow: 'stem' });

export type AttnKind = 'open' | 'stale' | 'prop';

/** 정리할 것의 항목 key: 하다 만 task, 오래 내려놓은 task, 제안 순. */
export function attnKeys(v: View | null): string[] {
  if (!v) return [];
  return [
    ...v.left_open.map((o) => `open:${o.task_id}`),
    ...v.parked.filter((p) => p.stale).map((p) => `stale:${p.task_id}`),
    ...v.proposals.map((p) => `prop:${p.id}`),
  ];
}

/** 고른 항목을 새 목록에서 찾는다. 없으면 같은 자리(끝을 넘으면 마지막)의 항목. */
export function resolveSel(keys: string[], selKey: string | null, selIndex: number): { selKey: string | null; selIndex: number } {
  if (!keys.length) return { selKey: null, selIndex: 0 };
  const i = selKey ? keys.indexOf(selKey) : -1;
  if (i >= 0) return { selKey, selIndex: i };
  const j = Math.min(Math.max(0, selIndex), keys.length - 1);
  return { selKey: keys[j] ?? null, selIndex: j };
}

/** 새 view가 들어왔을 때: 선택이 항목을 따라가게 한다. */
export function onView(ui: UiState, v: View | null): UiState {
  return { ...ui, ...resolveSel(attnKeys(v), ui.selKey, ui.selIndex) };
}

/** layout이 그린 뒤 키 처리에 넘기는 값. 모두 실제로 그린 값(범위를 맞춘 값)이다. */
export type Metrics = {
  /** 지금 focus를 받을 수 있는 영역(tab 순서) */
  regions: RegionId[];
  focus: RegionId;
  selKey: string | null;
  selIndex: number;
  items: string[];
  top: Record<RegionId, number>;
  max: Record<RegionId, number>;
  page: Record<RegionId, number>;
  /** TRAIL이 옆에 보이는 넓은 화면인가 */
  wide: boolean;
  /** 고른 항목이 돌아갈 명령을 가진 하다 만 task면 그 명령과 제목 */
  copy: { command: string; title: string } | null;
};

export type KeyName = 'tab' | 'btab' | 'up' | 'down' | 'pgup' | 'pgdn' | 'top' | 'bottom' | 'copy' | 'trail' | 'reread' | 'quit';

/**
 * ink의 useInput이 준 것을 키 이름들로. 일반 글자는 한 덩어리로 올 수 있으므로 글자마다 본다.
 * 키가 아닌 글자가 하나라도 섞인 덩어리는 통째로 버린다: 붙여 넣은 글이나 terminal이 늦게 보낸 답
 * (OSC 11의 `11;rgb:ffff/...`)의 r, g 같은 글자가 키로 처리되지 않게.
 */
export function keysOf(input: string, key: { tab?: boolean; shift?: boolean; upArrow?: boolean; downArrow?: boolean; pageUp?: boolean; pageDown?: boolean; home?: boolean; end?: boolean }): KeyName[] {
  if (key.tab) return [key.shift ? 'btab' : 'tab'];
  if (key.upArrow) return ['up'];
  if (key.downArrow) return ['down'];
  if (key.pageUp) return ['pgup'];
  if (key.pageDown) return ['pgdn'];
  if (key.home) return ['top'];
  if (key.end) return ['bottom'];
  const out: KeyName[] = [];
  for (const ch of input) {
    const k = CHAR_KEYS[ch];
    if (!k) return [];
    out.push(k);
  }
  return out;
}

const CHAR_KEYS: Record<string, KeyName> = {
  j: 'down', k: 'up', ' ': 'pgdn', g: 'top', G: 'bottom', c: 'copy', t: 'trail', r: 'reread', q: 'quit', '\t': 'tab',
};

export type Effect = 'quit' | 'copy' | 'reread' | null;

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), Math.max(lo, hi));

/**
 * 키 하나를 처리한다. m은 지금 상태로 그린 화면의 값이다.
 * 고른 항목과 scroll은 그린 값(m)에서 출발한다: 저장된 값이 범위를 벗어나 있었어도 화면에 보이던 자리에서 움직인다.
 */
export function step(ui: UiState, k: KeyName, m: Metrics): { ui: UiState; effect: Effect } {
  const base: UiState = { ...ui, focus: m.focus, selKey: m.selKey, selIndex: m.selIndex, top: { ...m.top } };
  const move = (d: number): UiState => {
    if (base.focus === 'attn') {
      if (!m.items.length) return base;
      const i = clamp(m.selIndex + d, 0, m.items.length - 1);
      return { ...base, selIndex: i, selKey: m.items[i] ?? null };
    }
    const f = base.focus;
    return { ...base, top: { ...base.top, [f]: clamp(m.top[f] + d, 0, m.max[f]) } };
  };
  const page = m.page[base.focus];
  switch (k) {
    case 'quit': return { ui: base, effect: 'quit' };
    case 'copy': return { ui: base, effect: 'copy' };
    case 'reread': return { ui: base, effect: 'reread' };
    case 'tab':
    case 'btab': {
      const rs = m.regions;
      const i = rs.indexOf(base.focus);
      const next = rs[(i + (k === 'tab' ? 1 : -1) + rs.length) % rs.length] ?? base.focus;
      return { ui: { ...base, focus: next }, effect: null };
    }
    case 'up': return { ui: move(-1), effect: null };
    case 'down': return { ui: move(1), effect: null };
    case 'pgup': return { ui: move(-page), effect: null };
    case 'pgdn': return { ui: move(page), effect: null };
    case 'top': return { ui: move(-1e9), effect: null };
    case 'bottom': return { ui: move(1e9), effect: null };
    case 'trail': {
      if (m.wide) return { ui: base, effect: null };
      const narrow = base.narrow === 'trail' ? 'stem' : 'trail';
      return { ui: { ...base, narrow, focus: narrow === 'trail' ? 'trail' : 'attn' }, effect: null };
    }
  }
}
