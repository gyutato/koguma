// 화면에 넣을 글을 다루는 순수 함수: 정리(tidy), 폭, 줄 꺾기, 시간과 자리의 형식.
// 폭은 ink가 쓰는 string-width와 같은 함수로 잰다. 그래서 여기서 꺾은 줄은 ink가 잰 폭과 어긋나지 않는다.
import stringWidth from 'string-width';
import type { TrailPlace } from './view.ts';

/**
 * 화면에 넣는 모든 글이 거치는 한 함수.
 * NFC로 맞추고, 제어문자(C0, C1, DEL. 줄바꿈, tab, ESC 포함)를 빈칸으로 바꾸고,
 * terminal마다 폭이 갈리는 ZWJ, variation selector(VS15, VS16), 피부색 수식자를 뺀다.
 * ESC를 빈칸으로 바꾸므로 글 안의 SGR, OSC 8 같은 sequence는 힘을 잃고 보이는 글자로 남는다.
 */
export function tidy(s: string | null | undefined): string {
  if (s == null) return '';
  return String(s)
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/[\u200d\ufe0e\ufe0f\u{1f3fb}-\u{1f3ff}]/gu, '');
}

export const width = (s: string): number => stringWidth(s);

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * 글을 w칸 줄들로 꺾는다. 줄의 절반을 넘긴 곳에 빈칸이 있으면 거기서 꺾고, 아니면 칸에 맞춰 자른다.
 * 돌아갈 명령처럼 잘리면 안 되는 글에만 쓴다. 넘기는 글은 이미 tidy를 거친 것이어야 한다.
 */
export function wrapCells(text: string, w: number): string[] {
  const g = [...segmenter.segment(text.replace(/ +/g, ' ').trim())].map((x) => x.segment);
  if (!g.length) return [];
  if (w < 4) return [g.join('')];
  const out: string[] = [];
  let start = 0;
  while (start < g.length) {
    if (g[start] === ' ') { start++; continue; }
    let used = 0, end = start, space = -1;
    while (end < g.length) {
      const cw = width(g[end]!);
      if (used + cw > w) break;
      if (g[end] === ' ') space = end;
      used += cw;
      end++;
    }
    if (end < g.length && space > start && width(g.slice(start, space).join('')) > w / 2) end = space;
    out.push(g.slice(start, end).join('').trimEnd());
    start = end;
  }
  return out;
}

/** 지난 시간: 12m, 2h, 22h, 3d. 1분이 안 되면 방금. 48시간까지는 시간으로 센다. */
export function ago(iso: string | null | undefined, now: Date): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const m = Math.max(0, Math.floor((now.getTime() - t) / 60000));
  if (m < 1) return '방금';
  if (m < 60) return `${m}m`;
  if (m < 60 * 48) return `${Math.floor(m / 60)}h`;
  return `${Math.floor(m / 1440)}d`;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** 이 머신의 시각 HH:MM. */
export function clock(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** TRAIL의 시간: 오늘이면 HH:MM, 아니면 지난 시간. */
export function trailTime(iso: string, now: Date): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toDateString() === now.toDateString() ? clock(d) : ago(iso, now);
}

/** 오른쪽 맞춤: 칸 수 n에 맞춘다(넘치면 그대로). */
export function padStartCells(s: string, n: number): string {
  const w = width(s);
  return w >= n ? s : ' '.repeat(n - w) + s;
}

/** 전환의 한쪽을 글로. 보드 밖이면 제안의 글을 붙인다. 넘기는 값은 tidy하지 않은 원래 값이다. */
export function placeText(p: Pick<TrailPlace, 'kind' | 'project' | 'epic' | 'task'> & { label?: string | null } | null | undefined, offBoardLabel?: string | null): string {
  if (!p) return '';
  if (p.kind === 'task') return `${tidy(p.project)} / ${tidy(p.task)}`;
  if (p.kind === 'unassigned') return `${tidy(p.project)} / ${tidy(p.epic)} (task 미정)`;
  const label = p.label ?? offBoardLabel ?? null;
  return label ? `보드 밖: ${tidy(label)}` : '보드 밖';
}
