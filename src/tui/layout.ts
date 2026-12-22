// view와 화면 상태로 화면 한 장의 모양을 만든다. 순수 함수다.
// nchat과 kb 같은 ncurses식 화면: 상자 없이 구역을 한 줄짜리 머리 띠와 세로 가는 선(│)으로 나누고,
// 맨 위는 제목 띠, 맨 아래는 도움말 띠다. 목록은 열이 맞는 표로 읽히게 하고, 색은 project 이름(accent)과 상태에만 쓴다.
// 넓은 화면(100칸 이상)은 rail 배치를 먼저 해 본다: TRAIL이 오른쪽 전체 높이의 열이고, 왼쪽에 정리할 것, DOING, 접힌 표를 쌓는다.
// 남는 줄은 접혀 있던 내용을 펴는 데 먼저 쓰고(펼침 1, 2), 그래도 남으면 구역 사이에 두 줄까지 두고 나머지는 맨 아래 구역을
// 도움말 띠까지 늘린다(세로선이 바닥까지 내려온다). 왼쪽이 접힌 채로 다 들어가지 않으면 band 배치로 돌아간다:
// 정리할 것과 TRAIL이 위에 나란히, 보드가 그 아래 전체 폭이다.
// 화면의 모든 줄을 고정 폭 칸(Cell)의 나열로 짠다. 칸 안의 글을 자르는 일은 ink가 한다(screen.tsx).
import { attnKeys, resolveSel, type Metrics, type UiState } from './model.ts';
import type { Bg, Role } from './theme.ts';
import { ago, clock, padStartCells, placeText, tidy, trailTime, width, wrapCells } from './text.ts';
import type { DoingEpic, DoingTask, LeftOpenTask, ParkedTask, ProposalInfo, TaskState, TrailItem, TrailPlace, View } from './view.ts';

export type Span = { t: string; role: Role };
/** 고정 폭 칸 하나. left는 왼쪽부터, right는 오른쪽 끝에, fill은 그 사이를 채운다. bg가 있으면 칸 전체를 그 바탕으로 칠한다. */
export type Cell = { w: number; left: Span[]; right?: Span[]; fill?: { ch: string; role: Role }; bg?: Bg };
export type Line = Cell[];

export type Status = {
  /** 마지막으로 읽기에 성공했는가 */
  ok: boolean;
  /** 마지막으로 내용이 바뀐 시각(ms) */
  changedAt: number | null;
};

export type Frame = {
  view: View | null;
  ui: UiState;
  cols: number;
  rows: number;
  now: Date;
  status: Status;
  toast: string | null;
};

export type Screen =
  | { kind: 'small'; cols: number; rows: number; message: Line }
  | { kind: 'board'; cols: number; rows: number; lines: Line[] };

/** 펼침 정도. 0: 접힘, 1: 정리할 것의 모든 항목을 폄, 2: 에픽의 끝의 조건과 메모를 다 보임 */
export type Detail = 0 | 1 | 2;
const DETAILS: readonly Detail[] = [2, 1, 0];

/**
 * layout이 고른 배치. kind는 rail(TRAIL이 오른쪽 전체 높이), band(정리할 것과 TRAIL이 위에 나란히), stem(좁은 화면의 왼쪽 줄기),
 * trail(좁은 화면의 TRAIL), small(화면이 너무 작음). air는 DOING과 접힌 표의 머리 띠 아래 빈 줄을 두었는가,
 * spare는 펼침과 구역 사이 빈 줄에 쓰고도 남아 맨 아래 구역을 늘린 줄 수.
 */
export type Placement = { kind: 'rail' | 'band' | 'stem' | 'trail' | 'small'; detail: Detail; spare: number; air: boolean };

export const MIN_COLS = 60;
export const MIN_ROWS = 12;
export const WIDE = 100;
export const FLASH_MS = 2000;

/**
 * 머리 띠 아래 빈 줄. band는 DOING과 접힌 표의 머리 아래와 구역 사이(30줄 이상일 때), top은 LEFT OPEN과 TRAIL의 머리 아래다.
 * top은 20줄 이상이면 늘 둔다: 없으면 focus된 밝은 띠와 고른 줄(같은 밝은 바탕)이 붙어 한 덩이로 보인다.
 */
type Air = { band: 0 | 1; top: 0 | 1 };

export const sp = (t: string, role: Role): Span => ({ t: tidy(t), role });
const two = (n: number) => String(n).padStart(2, '0');
export const cell = (w: number, left: Span[] = [], o: Partial<Omit<Cell, 'w' | 'left'>> = {}): Cell => ({ w, left, ...o });
const lineW = (l: Line) => l.reduce((n, c) => n + c.w, 0);
const spansW = (s: Span[]) => s.reduce((n, x) => n + width(x.t), 0);
export const blank = (w: number): Line => [cell(w)];
const blanks = (n: number, w: number): Line[] => Array.from({ length: n }, () => blank(w));

/** 폭 w를 n개로 나눈다(사이 gap). 나머지는 뒤쪽 열에 준다. */
function split(w: number, n: number, gap: number): number[] {
  const inner = w - gap * (n - 1);
  const b = Math.floor(inner / n), r = inner - b * n;
  return Array.from({ length: n }, (_, i) => b + (i >= n - r ? 1 : 0));
}

/** 글을 w칸 줄들로 꺾는다. max줄을 넘으면 마지막 줄에 나머지를 붙인다(ink가 …로 자른다). */
function wrap(text: string, w: number, max: number): string[] {
  const t = tidy(text);
  if (!t) return [];
  const all = wrapCells(t, Math.max(4, w));
  return all.length <= max ? all : [...all.slice(0, max - 1), all.slice(max - 1).join(' ')];
}

// ---- 열과 세로선 ----

/** 열 안의 한 줄. inner는 열 폭 - 2(양옆 한 칸 여백). bg는 고른 줄. */
type Row = { inner: Line; bg?: Bg };
const R = (inner: Line, bg?: Bg): Row => (bg ? { inner, bg } : { inner });
const text1 = (iw: number, spans: Span[], right?: Span[]): Row => R([cell(iw, spans, right ? { right } : {})]);

/** 열 안의 줄을 열 폭 w로: 여백 한 칸 + 내용 + 여백 한 칸. bg면 여백까지 칠한다. */
function padRow(w: number, r: Row): Line {
  const o = r.bg ? { bg: r.bg } : {};
  const iw = lineW(r.inner);
  return [cell(1, [], o), ...r.inner.map((c) => ({ ...c, ...o })), ...(iw < w - 2 ? [cell(w - 2 - iw, [], o)] : []), cell(1, [], o)];
}

/** 열들을 세로 가는 선(│)으로 잇는다. 열 k의 폭은 widths[k]다. 짧은 열은 빈 줄로 채운다. 합이 w보다 좁으면 오른쪽을 비운다. */
export function joinCols(cols: Line[][], widths: number[], w: number): Line[] {
  const h = Math.max(0, ...cols.map((c) => c.length));
  const out: Line[] = [];
  for (let i = 0; i < h; i++) {
    const line: Line = [];
    cols.forEach((c, k) => {
      if (k) line.push(cell(1, [sp('│', 'line')]));
      line.push(...(c[i] ?? blank(widths[k] ?? 0)));
    });
    if (lineW(line) < w) line.push(cell(w - lineW(line)));
    out.push(line);
  }
  return out;
}

// ---- 구역 머리: 한 줄 띠 ----

type Head = { en: string; ko: string; n: number; focused: boolean; tone?: Role; top?: boolean };

/** 구역 머리 띠(focus면 밝은 띠)와, 높이가 넉넉하면 그 아래 빈 줄. */
function head(w: number, h: Head, air: Air): Line[] {
  const label: Role = h.focused ? 'strong' : h.tone ?? 'strong';
  const band: Line = [cell(w, [sp(' ', 'text'), sp(h.en, label), sp(`  ${h.ko}`, 'faint')], {
    bg: h.focused ? 'barOn' : 'bar', right: [sp(two(h.n), 'text'), sp(' ', 'text')],
  })];
  return (h.top ? air.top : air.band) ? [band, blank(w)] : [band];
}

// ---- 창(보이는 줄): 가린 줄이 있으면 첫 줄이나 마지막 줄을 안내에 쓴다 ----

export type Win = { top: number; start: number; end: number; up: number; down: number };

export function win(total: number, h: number, top: number): Win {
  if (h <= 0) return { top: 0, start: 0, end: 0, up: 0, down: 0 };
  if (total <= h) return { top: 0, start: 0, end: total, up: 0, down: 0 };
  const t = Math.min(Math.max(0, top), maxTop(total, h));
  let up = t > 0 ? 1 : 0;
  let down = t + (h - up) < total ? 1 : 0;
  if (h - up - down < 1) {   // 창이 너무 낮으면 안내보다 내용이 먼저다
    up = 0;
    down = t + h < total && h > 1 ? 1 : 0;
  }
  return { top: t, start: t, end: t + h - up - down, up, down };
}

export function maxTop(total: number, h: number): number {
  if (total <= h) return 0;
  return Math.max(0, total - h + (h >= 2 ? 1 : 0));
}

/** 줄 [s, e)가 창 안에 보이도록 top을 고친다. 창보다 크면 앞부분을 보인다. */
export function ensureVisible(total: number, h: number, top: number, s: number, e: number): number {
  const mx = maxTop(total, h);
  let t = Math.min(Math.max(0, top), mx);
  if (s < t) t = s;
  while (t < s && t < mx && win(total, h, t).end < e) t++;
  return Math.min(t, mx);
}

const isRule = (c: Cell) => c.w === 1 && c.left.length === 1 && c.left[0]?.t === '│';

/** 빈 줄을 채우는 줄: 앞 줄의 세로선(│)만 남긴다. 세로선이 바닥까지 내려와 빈 자리가 칸으로 보인다. */
function skeleton(l: Line | undefined, w: number): Line {
  if (!l) return blank(w);
  return l.map((c) => (isRule(c) ? c : cell(c.w)));
}

export function windowLines(lines: Line[], h: number, w: number, wn: Win): Line[] {
  const out: Line[] = [];
  if (wn.up) out.push([cell(w, [sp(`  ↑ ${wn.top}줄 위`, 'faint')])]);
  out.push(...lines.slice(wn.start, wn.end));
  if (wn.down) out.push([cell(w, [sp(`  ↓ ${lines.length - wn.end}줄 더`, 'faint')])]);
  const last = wn.down ? undefined : lines[wn.end - 1];
  while (out.length < h) out.push(skeleton(last, w));
  return out.slice(0, Math.max(0, h));
}

/** 구역 하나: 머리 + 창. 높이 h(머리 포함). */
function region(w: number, h: number, hd: Head, rows: Row[], top: number, air: Air): { lines: Line[]; top: number; max: number; page: number } {
  const heads = head(w, hd, air);
  const wh = Math.max(0, h - heads.length);
  const body = rows.map((r) => padRow(w, r));
  const wn = win(body.length, wh, top);
  return { lines: [...heads, ...windowLines(body, wh, w, wn)].slice(0, Math.max(0, h)), top: wn.top, max: maxTop(body.length, wh), page: Math.max(1, wh - 2) };
}

// ---- 자리(project / task) ----

type PlaceLike = Pick<TrailPlace, 'kind' | 'project' | 'epic' | 'task'> & { label?: string | null };

function placeSpans(p: PlaceLike | null | undefined): Span[] {
  if (!p) return [];
  if (p.kind === 'task') return [sp(p.project ?? '', 'accent'), sp(' / ', 'faint'), sp(p.task ?? '', 'strong')];
  if (p.kind === 'unassigned') return [sp(p.project ?? '', 'accent'), sp(' / ', 'faint'), sp(p.epic ?? '', 'strong'), sp(' (task 미정)', 'faint')];
  return p.label ? [sp('보드 밖', 'text'), sp(': ', 'faint'), sp(p.label, 'strong')] : [sp('보드 밖', 'strong')];
}

// ---- TRAIL ----

const GLYPH: Record<TrailItem['kind'], string> = { switch: '⇄', return: '↩', start: '▶' };

function whySpans(s: TrailItem): Span[] {
  if (s.reason) return [sp(`“${tidy(s.reason)}”`, 'faint')];
  if (s.kind === 'switch' && s.reason_source === null && s.to?.kind !== 'off_board') return [sp('사유 대기', 'warn')];
  return [];
}

/** TRAIL의 시각과 기호 열 폭 */
const TRAIL_TIME_W = 8;

const timeCell = (s: TrailItem, now: Date): Cell =>
  cell(TRAIL_TIME_W, [sp(padStartCells(trailTime(s.at, now), 5), 'faint'), sp(` ${GLYPH[s.kind]}`, 'faint')]);

/**
 * TRAIL의 내용. 90칸 이상이면 표(한 항목 한 줄: 시각 | 출발지 → 도착지 | 사유), 좁으면 항목마다 도착지, 출발지, 사유.
 * airy면 항목 사이에 빈 줄, wrapWhy면(airy일 때) 사유를 두 줄까지 꺾는다.
 */
function trailRows(v: View, now: Date, iw: number, airy = true, wrapWhy = false): Row[] {
  if (!v.trail.length) return [text1(iw, [sp('아직 기록된 전환이 없습니다', 'faint')])];
  const tw = TRAIL_TIME_W;
  if (iw >= 90) {
    const pw = Math.floor((iw - tw) * 0.62), ww = iw - tw - pw;
    return v.trail.map((s) => {
      const route = s.from ? [...placeSpans(s.from), sp('  →  ', 'faint'), ...placeSpans(s.to)] : placeSpans(s.to);
      return R([timeCell(s, now), cell(pw, route, { right: [sp('  ', 'faint')] }), cell(ww, whySpans(s))]);
    });
  }
  const out: Row[] = [];
  v.trail.forEach((s, i) => {
    if (i && airy) out.push(R([]));
    out.push(R([timeCell(s, now), cell(iw - tw, placeSpans(s.to))]));
    // 출발지는 바로 앞 건(시간으로 앞, 목록에서 다음)의 도착지와 다를 때만
    const before = v.trail[i + 1];
    if (s.from && (!before || placeText(before.to) !== placeText(s.from))) out.push(R([cell(tw), cell(iw - tw, [sp('← ', 'faint'), sp(placeText(s.from), 'faint')])]));
    if (wrapWhy && airy && s.reason) {
      wrap(`“${tidy(s.reason)}”`, iw - tw, 2).forEach((l) => out.push(R([cell(tw), cell(iw - tw, [sp(l, 'faint')])])));
      return;
    }
    const why = whySpans(s);
    if (why.length) out.push(R([cell(tw), cell(iw - tw, why)]));
  });
  return out;
}

// ---- 정리할 것: LEFT OPEN, 그 아래 STALE와 PROPOSALS 소제목 ----

/** rows와, 항목마다 그 항목이 차지하는 줄 [시작, 끝) */
type AttnRows = { rows: Row[]; blocks: Array<[number, number]> };

/** 항목 한 줄의 세 열: 고른 표시와 시간 | 자리 | 다음 */
function cols3(iw: number): [number, number, number] {
  const tw = 6, pw = Math.floor((iw - tw) * 0.42);
  return [tw, pw, iw - tw - pw];
}

/** 항목 첫 줄의 맨 앞 열. ▶는 맨 앞 칸, 시간은 그 뒤 빈칸 다음에 오른쪽 맞춤(네 칸짜리 `방금`도 ▶와 붙지 않는다) */
const markCell = (tw: number, selected: boolean, time: string): Cell =>
  cell(tw, [sp(selected ? '▶ ' : '  ', 'strong'), sp(padStartCells(time, 3), 'faint')]);

function itemHead(iw: number, selected: boolean, time: string, place: Span[], tail: Span[]): Line {
  const [tw, pw, nw] = cols3(iw);
  return [
    markCell(tw, selected, time),
    cell(pw, [sp(' ', 'text'), ...place], { right: [sp('  ', 'faint')] }),
    cell(nw, tail),
  ];
}

/** 항목 아래의 곁 줄(왜, ↩, 계기): 자리 열 아래에 편다 */
function subRow(iw: number, k: string, t: string, role: Role = 'text'): Row {
  const [tw] = cols3(iw);
  return R([cell(tw + 1), cell(iw - tw - 1, [sp(k, 'faint'), sp(t, role)])]);
}

function openRows(o: LeftOpenTask, now: Date, selected: boolean, focused: boolean, iw: number, all: boolean): Row[] {
  const hd = itemHead(iw, selected, ago(o.left_at, now),
    [sp(o.project, 'accent'), sp(' / ', 'faint'), sp(o.title, 'strong')],
    o.next_step ? [sp('다음  ', 'faint'), sp(o.next_step, 'text')] : [sp('다음 행동이 없습니다', 'faint')]);
  const out: Row[] = [R(hd, selected && focused ? 'sel' : undefined)];
  if (!selected && !all) return out;
  // 고른 항목(all이면 모든 항목): 왜와 돌아갈 명령을 편다(면 없이)
  if (o.next_why) out.push(subRow(iw, '왜    ', o.next_why));
  const [tw] = cols3(iw);
  const cmd = tidy(o.return?.command);
  const r = o.return;
  if (cmd) wrapCells(cmd, Math.max(10, iw - tw - 7)).forEach((l, i) => out.push(subRow(iw, i ? '      ' : '↩     ', l)));
  else if (r?.session_id) out.push(subRow(iw, '↩     ', `세션 ${r.session_id.slice(0, 8)}${r.here || !r.host ? '' : ` (${r.host})`}`, 'faint'));
  else out.push(subRow(iw, '↩     ', '돌아갈 세션이 없습니다', 'faint'));
  return out;
}

function staleRows(p: ParkedTask, now: Date, selected: boolean, focused: boolean, iw: number, all: boolean): Row[] {
  const hd = itemHead(iw, selected, ago(p.parked_at, now), [sp(p.project, 'accent'), sp(' / ', 'faint'), sp(p.title, 'strong')],
    p.next_step ? [sp('다음  ', 'faint'), sp(p.next_step, 'text')] : []);
  const out: Row[] = [R(hd, selected && focused ? 'sel' : undefined)];
  if ((selected || all) && p.resume_when) out.push(subRow(iw, '계기  ', p.resume_when));
  return out;
}

/** 제안 한 줄. 다음 행동이 없으므로 글이 나머지 폭을 다 쓰고, 종류는 오른쪽 끝에 둔다. */
function proposalRow(p: ProposalInfo, now: Date, selected: boolean, focused: boolean, iw: number): Row {
  const [tw] = cols3(iw);
  const text = cell(iw - tw, [sp(' ', 'text'), sp(p.text, 'strong')], { right: [sp('  ', 'faint'), sp(p.kind === 'task' ? 'task 제안' : '에픽 제안', 'faint')] });
  return R([markCell(tw, selected, ago(p.created_at, now)), text], selected && focused ? 'sel' : undefined);
}

/** 소제목: kb의 표 머리처럼 굵은 글 + 수. 아래 가는 선은 두지 않는다(띠 안의 소구역이라) */
const subheading = (iw: number, en: string, ko: string, n: number): Row =>
  text1(iw, [sp(en, 'strong'), sp(`  ${ko}`, 'faint')], [sp(two(n), 'text')]);

function attnRows(v: View, iw: number, now: Date, selIndex: number, focused: boolean, all = false): AttnRows {
  const rows: Row[] = [];
  const blocks: Array<[number, number]> = [];
  let i = 0;
  /** 항목 하나를 더한다. lead는 그 앞에 붙는 줄(빈 줄과 소제목) 수: 첫 항목을 고르면 소제목까지 보이게 */
  const add = (rs: Row[], lead: number) => { blocks.push([rows.length - lead, rows.length + rs.length]); rows.push(...rs); i++; };
  if (!v.left_open.length) rows.push(text1(iw, [sp('하다 만 task가 없습니다', 'faint')]));
  for (const o of v.left_open) add(openRows(o, now, i === selIndex, focused, iw, all), 0);
  const stale = v.parked.filter((p) => p.stale);
  if (stale.length) {
    rows.push(R([]), subheading(iw, 'STALE', '오래 내려놓은 task', stale.length));
    stale.forEach((p, k) => add(staleRows(p, now, i === selIndex, focused, iw, all), k === 0 ? 2 : 0));
  }
  if (v.proposals.length) {
    rows.push(R([]), subheading(iw, 'PROPOSALS', '제안', v.proposals.length));
    v.proposals.forEach((p, k) => add([proposalRow(p, now, i === selIndex, focused, iw)], k === 0 ? 2 : 0));
  }
  return { rows, blocks };
}

// ---- DOING: 에픽 열 ----

const TASK_LABEL: Partial<Record<TaskState, string>> = { now: 'NOW', open: 'OPEN', park: 'PARK', todo: 'TODO', done: 'DONE' };
/** 상태 라벨 열 폭 */
const LABEL_W = 6;

/** task 한 건의 줄들. full이면 제목을 2줄까지, 메모를 6줄까지 꺾는다. */
function taskRows(t: DoingTask, sole: boolean, iw: number, full: boolean): Row[] {
  const lw = LABEL_W;
  const st = TASK_LABEL[t.state] ?? t.state.toUpperCase();
  const role: Role = t.state === 'now' ? 'ok' : t.state === 'open' ? 'warn' : t.state === 'park' ? 'text' : 'faint';
  const titleRole: Role = t.state === 'now' || t.state === 'open' ? 'strong' : t.state === 'done' ? 'faint' : 'text';
  // 에픽과 제목이 같은 하나뿐인 task(sole)는 제목을 생략하고, 라벨 줄에 첫 메모를 바로 붙인다(라벨만 한 줄에 남지 않게)
  const titles = sole ? [] : full ? wrap(t.title, iw - lw, 2) : [t.title];
  const rows: Row[] = titles.map((l, i) => text1(iw, [sp(i ? ' '.repeat(lw) : st.padEnd(lw), role), sp(l, titleRole)]));
  const lead = (): Span => (rows.length ? sp(' '.repeat(lw), 'faint') : sp(st.padEnd(lw), role));
  const note = (k: string, txt: string | null, max = 2) => {
    if (!txt) return;
    wrap(txt, iw - lw - width(k), full ? 6 : max).forEach((l, i) =>
      rows.push(text1(iw, [lead(), sp(i ? ' '.repeat(width(k)) : k, 'faint'), sp(l, 'text')])));
  };
  if (t.state === 'now') note('→ ', t.next_step);
  if (t.state === 'open') { note('다음 ', t.next_step); note('왜   ', t.next_why); }
  if (t.state === 'park') { note('다음 ', t.next_step, 1); note('계기 ', t.resume_when, 1); }
  // 메모도 없으면 라벨 옆에 제목을 그대로 둔다
  if (!rows.length) rows.push(text1(iw, [sp(st.padEnd(lw), role), sp(t.title, titleRole)]));
  return rows;
}

const DK = '끝의 조건  ';

/** 끝의 조건을 꺾은 줄들. full이면 3줄까지, 아니면 한 줄(잘림). 끝의 조건이 없으면 없다 */
const doneWhenLines = (e: DoingEpic, iw: number, full: boolean): string[] => (e.done_when ? wrap(e.done_when, iw - width(DK), full ? 3 : 1) : []);

/** 진척 줄의 덩이 크기: [덩이 폭, 덩이 사이 틈]. 앞의 것부터 들어가는 것을 쓴다 */
const BIT_SIZES: ReadonlyArray<readonly [number, number]> = [[2, 1], [1, 1], [1, 0]];

/**
 * 머리와 task 사이의 진척 줄: task 하나가 한 덩이(끝낸 것은 █, 남은 것은 braille 점), 끝낸 수와 남은 수, 남는 폭은 가는 선.
 * 비율 막대로 그리지 않는다: 지금까지 나눈 task가 전부가 아닐 수 있어, 비율은 덜 나눌수록 높아 보인다. 덩이의 수는 task의 수다.
 * 덩이는 들어가는 만큼 크게 그리고, 틈 없이도 안 들어가면 그 폭을 끝낸 몫만큼 채운다. 다 끝냈으면 덩이를 ok로 칠한다.
 * task가 없으면 가는 선만.
 */
function progressRow(done: number, left: number, iw: number): Row {
  const total = done + left;
  if (!total) return R([cell(iw, [sp('─'.repeat(iw), 'line')])]);
  const count = [sp('끝냄 ', 'faint'), sp(`${done}`, 'text'), sp('  남음 ', 'faint'), sp(`${left}`, 'text')];
  const room = iw - spansW(count) - 3;
  const size = BIT_SIZES.find(([k, g]) => total * k + (total - 1) * g <= room);
  const [k, g] = size ?? [1, 0];
  const n = size ? total : room;
  const d = size ? done : Math.round((done / total) * room);
  const fill: Role = left ? 'text' : 'ok';
  const bits: Span[] = [];
  for (let i = 0; i < n; i++) {
    if (i && g) bits.push(sp(' ', 'faint'));
    bits.push(i < d ? sp('█'.repeat(k), fill) : sp('⣿'.repeat(k), 'faint'));
  }
  const used = spansW(bits) + 2 + spansW(count) + 1;
  return R([cell(iw, [...bits, sp('  ', 'faint'), ...count, sp(' ', 'faint'), sp('─'.repeat(Math.max(0, iw - used)), 'line')])]);
}

/**
 * 에픽 열 하나의 줄들(열 폭 cw, 여백 포함). full이면 끝의 조건을 3줄까지 꺾고 task도 full로.
 * headH는 같은 가로 줄에서 가장 긴 끝의 조건의 줄 수: 모자란 만큼 빈 줄을 두어 진척 줄을 이웃 카드와 한 높이에 둔다.
 * 끝의 조건과 진척 줄 사이에는 빈 줄 하나.
 */
function epicColumn(e: DoingEpic, cw: number, full: boolean, headH: number): Line[] {
  const iw = cw - 2;
  const done = e.progress.done ?? 0, left = e.progress.total - done;
  const rows: Row[] = [
    text1(iw, [sp(e.project, 'accent'), sp('  ', 'faint'), sp(e.title, 'strong')]),
  ];
  const dw = doneWhenLines(e, iw, full);
  dw.forEach((l, i) => rows.push(text1(iw, [sp(i ? ' '.repeat(width(DK)) : DK, 'faint'), sp(l, 'faint')])));
  for (let i = dw.length; i < headH; i++) rows.push(R([]));
  rows.push(R([]), progressRow(done, left, iw));
  const [only] = e.tasks;
  const sole = e.tasks.length === 1 && only !== undefined && tidy(only.title) === tidy(e.title);
  if (!e.tasks.length) rows.push(text1(iw, [sp('task가 없습니다', 'faint')]));
  for (const t of e.tasks) rows.push(...taskRows(t, sole, iw, full));
  if (e.unassigned) rows.push(text1(iw, [sp('+ ', 'faint'), sp(`task 미정 ${e.unassigned}건`, 'text')]));
  return rows.map((r) => padRow(cw, r));
}

/** 가로 줄 사이의 경계: 가는 선. 위아래 줄은 열 수가 달라 세로선 자리도 다를 수 있다. 위에만 있으면 ┴, 아래에만 있으면 ┬, 둘 다면 ┼ */
function rowRule(above: number[], below: number[], w: number): Line {
  const seams = (ws: number[]) => { let x = -1; return new Set(ws.slice(0, -1).map((cw) => (x += cw + 1))); };
  const up = seams(above), down = seams(below);
  return [cell(w, [sp(Array.from({ length: w }, (_, x) => (up.has(x) ? (down.has(x) ? '┼' : '┴') : down.has(x) ? '┬' : '─')).join(''), 'line')])];
}

/** 가로 줄 하나에 놓는 에픽 수의 상한: 폭 108 이상 3개, 70 이상 2개 */
const epicColsOf = (w: number) => (w >= 108 ? 3 : w >= 70 ? 2 : 1);

/**
 * 에픽을 자료 순서대로 줄 단위로 놓는다: 왼쪽에서 오른쪽, 다음 줄은 다시 첫 열부터.
 * 가로 줄마다 거기 놓인 에픽끼리 전체 폭을 똑같이 나눠 쓴다(마지막 줄에 하나만 남으면 그 하나가 다 쓴다).
 * 가로 줄 사이에는 세로선과 이어지는 가는 선(rowRule)을 두어, 아래 줄 에픽이 위 에픽의 task처럼 읽히지 않게 한다.
 * firstRow는 첫 가로 줄이 끝나는 줄 번호.
 */
function epicGrid(v: View, w: number, full: boolean): { lines: Line[]; firstRow: number } {
  const n = epicColsOf(w);
  const lines: Line[] = [];
  let firstRow = 0;
  let above: number[] = [];
  for (let r = 0; r * n < v.doing.length; r++) {
    const row = v.doing.slice(r * n, r * n + n);
    const rw = split(w, row.length, 1);
    if (r) lines.push(rowRule(above, rw, w));
    above = rw;
    const headH = Math.max(...row.map((e, k) => doneWhenLines(e, (rw[k] ?? 0) - 2, full).length));
    lines.push(...joinCols(row.map((e, k) => epicColumn(e, rw[k] ?? 0, full, headH)), rw, w));
    if (r === 0) firstRow = lines.length;
  }
  return { lines, firstRow };
}

// ---- TODO, BACKLOG: 머리 띠 + 표 ----

/** 접힌 표. 넓으면 둘이 폭을 나눠 쓰고, 좁으면 위아래로 놓는다. 끝낸 에픽은 보이지 않는다. */
function foldGrid(v: View, w: number, air: Air): Line[] {
  const block = (en: string, ko: string, list: View['todo'], cw: number): Line[] => {
    const iw = cw - 2;
    const rows = list.length
      ? list.map((e) => text1(iw, [sp(e.project, 'accent'), sp(' / ', 'faint'), sp(e.title, 'text')], [sp('  ', 'faint'), sp(`${e.task_count} tasks`, 'faint')]))
      : [text1(iw, [sp('없음', 'faint')])];
    return [...head(cw, { en, ko, n: list.length, focused: false }, air), ...rows.map((r) => padRow(cw, r))];
  };
  const todo = (cw: number) => block('TODO', '다음에 할 에픽', v.todo, cw);
  const backlog = (cw: number) => block('BACKLOG', '언젠가 할 에픽', v.backlog, cw);
  if (w < 64) return [...todo(w), blank(w), ...backlog(w)];
  const [a = 0, b = 0] = split(w, 2, 1);
  return joinCols([todo(a), backlog(b)], [a, b], w);
}

/**
 * 보드 영역의 내용(DOING 머리 아래): 에픽, 빈 줄 foldGap개, 접힌 표.
 * minShow: 첫 가로 줄의 에픽 열과 접힌 표의 머리 두어 줄이 보이려면 필요한 줄 수.
 */
function boardContent(v: View, w: number, d: Detail, foldGap: number, air: Air): { lines: Line[]; minShow: number } {
  const lines: Line[] = [];
  let first: number;
  if (!v.doing.length) { lines.push([cell(w, [sp('  착수한 에픽이 없습니다', 'faint')])]); first = lines.length; }
  else { const g = epicGrid(v, w, d >= 2); lines.push(...g.lines); first = g.firstRow; }
  lines.push(...blanks(foldGap, w));
  lines.push(...foldGrid(v, w, air));
  return { lines, minShow: Math.min(lines.length, first + 1 + 3) };
}

// ---- 맨 위 제목 띠와 맨 아래 도움말 띠 ----

function header(f: Frame, w: number): Line {
  const v = f.view;
  const total = v?.n.total ?? 0;
  const flash = f.status.ok && f.status.changedAt !== null && f.now.getTime() - f.status.changedAt < FLASH_MS;
  const state = !f.status.ok ? sp('✕ 닿지 못함', 'bad') : flash ? sp('↻ 갱신됨', 'ok') : sp('● LIVE', 'ok');
  const right: Span[] = [sp('   ', 'faint'), sp(`정리할 것 ${two(total)}`, total > 0 ? 'warn' : 'faint'), sp('    ', 'faint'), state, sp(`   ${clock(f.now)} `, 'text')];
  const cur = v?.now ?? null;
  const left: Span[] = [sp(' KOGUMA', 'strong')];
  if (cur && v) {
    // 보드 밖이면 제안의 글은 가장 최근 전환의 도착지에 있다
    const last = v.trail[0]?.to;
    const off = last?.kind === 'off_board' ? last.label : null;
    const since = ago(cur.since, f.now);
    left.push(sp('    지금  ', 'faint'), ...placeSpans(cur.kind === 'off_board' && off ? { ...cur, label: off } : cur),
      ...(since ? [sp(since === '방금' ? '  · 방금' : `  · ${since}째`, 'faint')] : []));
  }
  return [cell(w, left, { bg: 'chrome', right })];
}

type Mode = 'wide' | 'stem' | 'trail';

/** 키 안내. w칸에 들어가는 것 중 가장 자세한 것. nchat처럼 세로선으로 가른다. t는 좁은 화면에서만 */
function footerKeys(wide: boolean, mode: Mode, w: number): Span[] {
  const t = mode === 'trail' ? '보드' : 'TRAIL';
  const sets: Array<{ keys: Array<[string, string]>; sep: string }> = [
    { keys: [['tab', '영역'], ['↑↓', '이동'], ['c', '명령 복사'], ['t', t], ['r', '새로 읽기'], ['q', '나가기']], sep: '  │  ' },
    { keys: [['tab', '영역'], ['↑↓', '이동'], ['c', '복사'], ['t', t], ['r', '읽기'], ['q', '나가기']], sep: ' │ ' },
    { keys: [['tab', ''], ['↑↓', ''], ['c', '복사'], ['t', t], ['q', '나가기']], sep: ' │ ' },
    { keys: [['t', t], ['q', '나가기']], sep: ' │ ' },
  ];
  const all = sets.map(({ keys, sep }) => keys.filter(([k]) => k !== 't' || !wide)
    .flatMap(([k, d], i) => [...(i ? [sp(sep, 'faint')] : []), sp(k, 'strong'), ...(d ? [sp(` ${d}`, 'text')] : [])]));
  return all.find((x) => spansW(x) <= w) ?? all[all.length - 1] ?? [];
}

/** 도움말 띠: 왼쪽은 키 안내(복사나 새로 읽기 직후에는 그 결과), 오른쪽은 화면에 없는 PROPOSALS, DUMP, PARKED의 수 */
function footer(f: Frame, w: number, wide: boolean, mode: Mode): Line {
  const v = f.view;
  const pairs: Array<[string, number]> = v ? [['PROPOSALS', v.counts.proposals], ['DUMP', v.counts.dump], ['PARKED', v.counts.parked]] : [];
  const counts: Span[] = [...pairs.flatMap(([name, n], i) => [...(i ? [sp('   ', 'faint')] : []), sp(`${name} `, 'faint'), sp(two(n), 'text')]), sp(' ', 'faint')];
  const room = w - 1 - spansW(counts) - 3;
  const tail: Span[] = f.toast ? [sp(f.toast, 'text')] : footerKeys(wide, mode, room);
  return [cell(w, [sp(' ', 'faint'), ...tail], { bg: 'chrome', right: counts })];
}

// ---- 한 장 ----

function copyTarget(v: View | null, selKey: string | null): Metrics['copy'] {
  if (!v || !selKey?.startsWith('open:')) return null;
  const o = v.left_open.find((x) => `open:${x.task_id}` === selKey);
  const command = o?.return?.command;
  return o && command ? { command, title: o.title } : null;
}

/** 남는 줄 spare를 구역 사이 두 곳에 두 줄까지 나눈다(나머지 rest는 맨 아래 구역이 늘어나 쓴다). */
function breathe(spare: number): { g1: number; g2: number; rest: number } {
  const g1 = Math.min(2, Math.floor(spare / 2));
  const g2 = Math.min(2, spare - g1);
  return { g1, g2, rest: spare - g1 - g2 };
}

/** 화면 한 장과, 그 화면에서 키를 처리할 때 쓰는 값과, 고른 배치. */
export function layout(f: Frame): { screen: Screen; metrics: Metrics; placement: Placement } {
  const { cols, rows, view: v, ui } = f;
  const items = attnKeys(v);
  const sel = resolveSel(items, ui.selKey, ui.selIndex);
  const zero = { attn: 0, board: 0, trail: 0 };
  const metrics: Metrics = {
    regions: [], focus: ui.focus, ...sel, items, top: { ...zero }, max: { ...zero }, page: { attn: 1, board: 1, trail: 1 }, wide: cols >= WIDE,
    copy: copyTarget(v, sel.selKey),
  };
  const air0: Air = { band: rows >= 30 ? 1 : 0, top: rows >= 20 ? 1 : 0 };
  const placement: Placement = { kind: 'small', detail: 0, spare: 0, air: air0.band === 1 };
  if (cols < MIN_COLS || rows < MIN_ROWS) {
    metrics.regions = [ui.focus];
    return { screen: { kind: 'small', cols, rows, message: [cell(Math.max(1, cols), [sp(` 화면이 너무 작습니다 (${MIN_COLS}x${MIN_ROWS} 이상)`, 'text')])] }, metrics, placement };
  }
  const wide = cols >= WIDE;
  const mode: Mode = wide ? 'wide' : ui.narrow === 'trail' ? 'trail' : 'stem';
  metrics.regions = mode === 'wide' ? ['attn', 'board', 'trail'] : mode === 'stem' ? ['attn', 'board'] : ['trail'];
  const focus = metrics.regions.includes(ui.focus) ? ui.focus : metrics.regions[0] ?? ui.focus;
  metrics.focus = focus;

  const W = cols;
  const titleAir = rows >= 20 ? 1 : 0;           // 제목 띠 아래 빈 줄
  const H = rows - 2 - titleAir;                 // 제목 띠와 도움말 띠를 뺀 높이
  const topH = 1 + air0.top;                     // LEFT OPEN과 TRAIL의 머리 높이
  const gapOf = (air: Air) => air.band;          // 구역 사이 빈 줄
  const headOf = (air: Air) => 1 + air.band;     // DOING과 접힌 표의 머리 높이

  const attnHead = (n: number): Head => ({ en: 'LEFT OPEN', ko: '하다 만 task', n, focused: focus === 'attn', tone: 'warn', top: true });
  const trailHead = (n: number): Head => ({ en: 'TRAIL', ko: '최근 전환', n, focused: focus === 'trail', top: true });

  let body: Line[] = [];
  if (!v) {
    const msg = f.status.ok ? '보드를 읽는 중입니다' : '보드를 읽지 못했습니다';
    body = region(W, topH + 1, attnHead(0), [text1(W - 2, [sp(msg, 'faint')])], 0, air0).lines;
    placement.kind = mode === 'wide' ? 'band' : mode;
  } else {
    /** 정리할 것. 높이는 가장 길게 펼쳐지는 항목 기준이다(고른 항목이 바뀔 때 아래가 밀리지 않게). 아래 여백 bottom줄 */
    const attnOf = (w: number, all = false, bottom = 1) => {
      const a = attnRows(v, w - 2, f.now, sel.selIndex, focus === 'attn', all);
      // 펼친 항목 하나를 뺀 나머지는 한 줄씩이다. 항목마다 목록 전체를 다시 짜면 항목 수의 제곱으로 느려진다
      const rowsOf = [
        ...v.left_open.map((o) => openRows(o, f.now, true, false, w - 2, false).length),
        ...v.parked.filter((p) => p.stale).map((p) => staleRows(p, f.now, true, false, w - 2, false).length),
      ];
      const longest = all || !items.length ? a.rows.length : a.rows.length - (rowsOf[sel.selIndex] ?? 1) + Math.max(1, ...rowsOf);
      return { a, full: longest + topH + bottom };
    };
    const attnRegion = (w: number, h: number, a: AttnRows): Line[] => {
      const block = a.blocks[sel.selIndex];
      const top = block ? ensureVisible(a.rows.length, h - topH, ui.top.attn, block[0], block[1]) : ui.top.attn;
      const r = region(w, h, attnHead(v.left_open.length), a.rows, top, air0);
      metrics.top.attn = r.top; metrics.max.attn = r.max; metrics.page.attn = Math.max(1, Math.floor((h - topH) / 3));
      return r.lines;
    };
    /** TRAIL. 항목 사이 빈 줄을 둔 채로 다 들어가면 그 모양, 아니면 촘촘하게 */
    const trailRegion = (w: number, h: number, wrapWhy = false): Line[] => {
      const airy = trailRows(v, f.now, w - 2, true, wrapWhy);
      const r = region(w, h, trailHead(v.trail.length), airy.length <= h - topH ? airy : trailRows(v, f.now, w - 2, false), ui.top.trail, air0);
      metrics.top.trail = r.top; metrics.max.trail = r.max; metrics.page.trail = r.page;
      return r.lines;
    };
    const boardOf = (w: number, d: Detail, foldGap: number, air: Air) => boardContent(v, w, d, foldGap, air);
    const board = boardOf(W, 0, 1, air0);
    const boardRegion = (h: number, content: Line[], w: number, air: Air): Line[] => {
      const hd = head(w, { en: 'DOING', ko: '착수한 에픽', n: v.doing.length, focused: focus === 'board' }, air);
      const wh = Math.max(0, h - hd.length);
      const wn = win(content.length, wh, ui.top.board);
      metrics.top.board = wn.top; metrics.max.board = maxTop(content.length, wh); metrics.page.board = Math.max(1, wh - 2);
      return h > 0 ? [...hd, ...windowLines(content, wh, w, wn)].slice(0, h) : [];
    };

    /**
     * rail: 왼쪽에 정리할 것, DOING, 접힌 표를 위에서 아래로 쌓고 오른쪽은 TRAIL 한 열이 전체 높이를 쓴다.
     * 왼쪽이 접힌 상태(펼침 0)로 다 들어갈 때만 쓴다. 그러면 왼쪽은 잘리지 않고 TRAIL은 band보다 길어진다.
     * 남는 줄은 펼침 2, 1 가운데 들어가는 가장 높은 것에 쓰고, 그래도 남으면 구역 사이와 맨 아래 구역에 쓴다.
     * 머리 띠 아래 빈 줄(air.band)을 둔 채로 안 들어가면, 그 빈 줄과 구역 사이 빈 줄을 뺀 모양으로 한 번 더 해 본다.
     * LEFT OPEN과 TRAIL 머리 아래 빈 줄(air.top)은 남긴다.
     */
    const railBody = (): Line[] | null => {
      const tw = Math.min(56, Math.max(40, Math.round(W * 0.32))), lw = W - 1 - tw;
      const need = (d: Detail, air: Air) => attnOf(lw, d >= 1, 0).full + gapOf(air) + headOf(air) + boardOf(lw, d, 1, air).lines.length;
      const airs: Air[] = air0.band ? [air0, { ...air0, band: 0 }] : [air0];
      for (const air of airs) {
        const d = DETAILS.find((x) => need(x, air) <= H);
        if (d === undefined) continue;
        const gap = gapOf(air);
        const { g1, g2, rest } = breathe(Math.max(0, H - need(d, air)));
        const at = attnOf(lw, d >= 1, 0);
        const content = boardOf(lw, d, 1 + g2, air).lines;
        const left = [...attnRegion(lw, at.full, at.a), ...blanks(gap + g1, lw), ...boardRegion(H - at.full - gap - g1, content, lw, air)];
        Object.assign(placement, { kind: 'rail', detail: d, spare: rest, air: air.band === 1 });
        return joinCols([left, trailRegion(tw, H, true)], [lw, tw], W);
      }
      return null;
    };

    const gap = gapOf(air0);
    const boardMin = board.minShow + headOf(air0);

    if (mode === 'trail') {
      placement.kind = 'trail';
      body = trailRegion(W, H);
    } else if (mode === 'stem') {
      placement.kind = 'stem';
      const { a, full } = attnOf(W);
      const ha = Math.max(topH + 2, Math.min(full, Math.max(H - gap - boardMin, Math.floor((H - gap) * 0.45)), Math.floor((H - gap) * 0.6)));
      body = [...attnRegion(W, ha, a), ...blanks(gap, W), ...boardRegion(H - ha - gap, board.lines, W, air0)];
    } else {
      const rail = railBody();
      if (rail) body = rail;
      else {
        // band: 정리할 것과 TRAIL이 세로선으로 갈린 두 열, 그 아래 보드
        placement.kind = 'band';
        const aw = Math.floor((W - 1) * 0.6), tw = W - 1 - aw;
        const band = attnOf(aw);
        const trailNeed = trailRows(v, f.now, tw - 2).length + topH;
        // 다 들어가면 rail과 같이 남는 줄을 펼침과 구역 사이 빈 줄에 쓴다(다 들어가지 않으면 아래)
        const fit = (d: Detail) => {
          const a = attnOf(aw, d >= 1);
          const hb = Math.max(a.full, 7, trailNeed);
          return { a, hb, need: hb + gap + headOf(air0) + boardOf(W, d, 1, air0).lines.length };
        };
        const fd = DETAILS.find((x) => fit(x).need <= H);
        if (fd !== undefined) {
          const { a, hb, need } = fit(fd);
          const { g1, g2, rest } = breathe(H - need);
          Object.assign(placement, { detail: fd, spare: rest });
          body = [
            ...joinCols([attnRegion(aw, hb, a.a), trailRegion(tw, hb)], [aw, tw], W),
            ...blanks(gap + g1, W),
            ...boardRegion(H - hb - gap - g1, boardOf(W, fd, 1 + g2, air0).lines, W, air0),
          ];
        } else {
          const hb0 = Math.max(topH + 3, Math.min(Math.max(band.full, 7), Math.max(H - gap - boardMin, Math.floor((H - gap) * 0.45))));
          // 보드가 다 들어가고 남는 줄은 위 줄(정리할 것과 TRAIL)에 준다
          const spare = H - hb0 - gap - (headOf(air0) + board.lines.length);
          const hb = hb0 + Math.max(0, Math.min(spare, Math.max(band.full, trailNeed) - hb0));
          body = [...joinCols([attnRegion(aw, hb, band.a), trailRegion(tw, hb)], [aw, tw], W), ...blanks(gap, W), ...boardRegion(H - hb - gap, board.lines, W, air0)];
        }
      }
    }
  }
  while (body.length < H) body.push(blank(W));
  body = body.slice(0, H);

  const lines: Line[] = [header(f, W), ...blanks(titleAir, W), ...body, footer(f, W, wide, mode)];
  return { screen: { kind: 'board', cols, rows, lines }, metrics, placement };
}
