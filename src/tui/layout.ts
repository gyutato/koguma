// view와 화면 상태로 화면 한 장의 모양(줄과 조각)을 만든다. 순수 함수다.
// 줄마다 무엇을 어떤 역할로 쓸지만 정한다. 폭에 맞춰 자르고 칸을 맞추는 일은 ink가 한다(screen.tsx).
// 그래서 여기서 직접 재는 폭은 돌아갈 명령을 꺾을 때와 영역의 줄 수뿐이다.
import { attnKeys, resolveSel, type Metrics, type RegionId, type UiState } from './model.ts';
import type { Role } from './theme.ts';
import { ago, clock, padStartCells, placeText, tidy, trailTime, wrapCells } from './text.ts';
import type { DoingEpic, LeftOpenTask, ParkedTask, ProposalInfo, TrailItem, View } from './view.ts';

export type Span = { t: string; role: Role; inv?: boolean };
/**
 * 화면의 한 줄. left는 왼쪽부터, right는 오른쪽 끝에 붙는다.
 * fill이 있으면 그 글자로 left와 right 사이를 채운다. sel이면 줄 전체를 고른 줄로 칠한다(빈칸까지).
 */
export type Row = { left: Span[]; right?: Span[]; fill?: { ch: string; role: Role }; sel?: boolean };

export type RegionModel = { id: RegionId; label: Row; rows: Row[] };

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
  | { kind: 'small'; cols: number; rows: number; message: Row }
  | {
      kind: 'board';
      cols: number;
      rows: number;
      header: [Row, Row];
      footer: Row;
      mode: 'wide' | 'stem' | 'trail';
      /** 왼쪽 줄기의 폭(좁은 화면에서 TRAIL을 볼 때는 TRAIL의 폭) */
      leftW: number;
      /** 넓은 화면에서 TRAIL의 폭. 아니면 0 */
      trailW: number;
      /** 몸통의 높이(맨 위 빈 줄 포함) */
      bodyH: number;
      attn: RegionModel | null;
      board: RegionModel | null;
      trail: RegionModel | null;
    };

export const MIN_COLS = 60;
export const MIN_ROWS = 12;
export const WIDE = 100;
export const FLASH_MS = 2000;

const blank = (): Row => ({ left: [] });
/** 조각 하나. 모든 글은 여기서 tidy를 거친다. */
const sp = (t: string, role: Role, inv = false): Span => (inv ? { t: tidy(t), role, inv } : { t: tidy(t), role });
const two = (n: number) => String(n).padStart(2, '0');

function labelRow(name: string, sub: string, count: number, focused: boolean): Row {
  const head = focused ? [sp(` ${name} `, 'strong', true), sp(' ', 'text')] : [sp(' ', 'text'), sp(name, 'strong'), sp('  ', 'text')];
  return { left: [...head, sp(sub, 'faint'), sp(' ', 'faint')], fill: { ch: '┄', role: 'faint' }, right: [sp(` ${two(count)}`, 'faint')] };
}

// ---- 창(보이는 줄)의 계산 ----

export type Win = { top: number; start: number; end: number; up: number; down: number };

/** 줄 total개를 h줄 창에 top부터 보인다. 위로 가린 줄이 있으면 첫 줄, 아래가 남으면 마지막 줄을 안내에 쓴다. */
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

function windowRows(rows: Row[], h: number, w: Win): Row[] {
  const out: Row[] = [];
  if (w.up) out.push({ left: [sp(' ', 'faint'), sp(`↑ ${w.top}줄 더`, 'faint')] });
  out.push(...rows.slice(w.start, w.end));
  if (w.down) out.push({ left: [sp(' ', 'faint'), sp(`↓ ${rows.length - w.end}줄 더`, 'faint')] });
  while (out.length < h) out.push(blank());
  return out.slice(0, Math.max(0, h));
}

// ---- 머리와 꼬리 ----

function header(f: Frame, wide: boolean): [Row, Row] {
  const v = f.view;
  const n = v?.n ?? { total: 0, open: 0, proposals: 0, unassigned: 0, stale_park: 0 };
  const badge = n.total > 0 ? sp(` 정리할 것 ${n.total} `, 'warn', true) : sp('정리할 것 0', 'faint');
  const parts = [`하다 만 ${n.open}`, `제안 ${n.proposals}`];
  if (wide) parts.push(`오래 둔 ${n.stale_park}`, `덤프 ${v?.counts.dump ?? 0}`);
  const flash = f.status.ok && f.status.changedAt !== null && f.now.getTime() - f.status.changedAt < FLASH_MS;
  const state = !f.status.ok ? sp('✕ 닿지 못함', 'bad') : flash ? sp('↻ 갱신됨', 'ok') : sp('● LIVE', 'ok');
  const l1: Row = {
    left: [sp(' ', 'text'), sp('KOGUMA', 'strong'), sp('   ', 'text'), badge, sp('   ', 'text'), sp(parts.join(' · '), 'faint')],
    right: [sp('  ', 'text'), state, sp(`  ${clock(f.now)} `, 'faint')],
  };
  const cur = v?.now ?? null;
  let l2: Row = blank();
  if (cur && v) {
    const last = v.trail[0]?.to;
    const off = last?.kind === 'off_board' ? last.label : null;
    const since = ago(cur.since, f.now);
    l2 = {
      left: [
        sp(' 지금  ', 'faint'), sp(placeText(cur, off), 'text'),
        ...(since ? [sp(since === '방금' ? '  방금' : `  ${since}째`, 'faint')] : []),
      ],
    };
  }
  return [l1, l2];
}

function footer(f: Frame, wide: boolean, mode: 'wide' | 'stem' | 'trail'): Row {
  const keys = ['tab 영역', '↑↓ 이동', 'c 돌아갈 명령 복사'];
  if (!wide) keys.push(mode === 'trail' ? 't 보드' : 't TRAIL');
  keys.push('r 새로 읽기', 'q 나가기');
  return {
    left: [sp(`  ${keys.join('   ')}`, 'faint')],
    ...(f.toast ? { right: [sp(`  ${f.toast} `, 'text')] } : {}),
  };
}

// ---- 정리할 것 ----

type AttnContent = { rows: Row[]; blocks: Array<[number, number]> };

const INDENT = '        ';   // 시간 열 뒤 본문이 시작하는 자리(8칸)

function itemHead(time: string, title: string, titleRole: Role, tail: Span[], selected: boolean, focused: boolean): Row {
  return {
    left: [
      // ▶는 맨 앞 칸(반전된 이름표가 시작하는 칸)에 둔다: 시간이 네 칸(방금, 400d)이어도 ▶와 붙지 않게
      sp(selected ? '▶' : ' ', 'strong'), sp(' ', 'text'), sp(padStartCells(time, 4), 'faint'), sp('  ', 'text'),
      sp(title, titleRole), ...tail,
    ],
    ...(selected && focused ? { sel: true } : {}),
  };
}

const detail = (key: string, value: string, role: Role = 'text'): Row => ({
  left: [sp(INDENT, 'faint'), sp(key, 'faint'), sp(value, role)],
});

function openRows(o: LeftOpenTask, now: Date, selected: boolean, focused: boolean, w: number): Row[] {
  const rows = [itemHead(ago(o.left_at, now), o.title, 'strong', [sp('  ', 'text'), sp(o.project, 'faint')], selected, focused)];
  if (o.next_step) rows.push(detail('다음  ', o.next_step));
  if (!selected) return rows;
  if (o.next_why) rows.push(detail('왜    ', o.next_why));
  const r = o.return;
  const cmd = tidy(r?.command);
  if (cmd) {
    const lines = wrapCells(cmd, Math.max(10, w - 14));
    lines.forEach((l, i) => rows.push(i === 0 ? detail('↩     ', l) : { left: [sp(`${INDENT}      `, 'faint'), sp(l, 'text')] }));
  } else if (r?.session_id) {
    rows.push(detail('↩     ', `세션 ${r.session_id.slice(0, 8)}${r.here || !r.host ? '' : ` (${r.host})`}`, 'faint'));
  } else {
    rows.push(detail('↩     ', '돌아갈 세션이 없습니다', 'faint'));
  }
  return rows;
}

function staleRows(p: ParkedTask, now: Date, selected: boolean, focused: boolean): Row[] {
  const rows = [itemHead(ago(p.parked_at, now), p.title, 'text', [sp('  ', 'text'), sp(p.project, 'faint')], selected, focused)];
  if (p.next_step) rows.push(detail('다음  ', p.next_step));
  if ((selected || !p.next_step) && p.resume_when) rows.push(detail('계기  ', p.resume_when, 'faint'));
  return rows;
}

function propRow(p: ProposalInfo, now: Date, selected: boolean, focused: boolean): Row {
  return itemHead(ago(p.created_at, now), p.text, 'text', [sp('  ', 'text'), sp(p.kind === 'task' ? 'task 제안' : '에픽 제안', 'faint')], selected, focused);
}

function attnContent(v: View, w: number, now: Date, selIndex: number, focused: boolean): AttnContent {
  const rows: Row[] = [];
  const blocks: Array<[number, number]> = [];
  let i = 0;
  const add = (rs: Row[], withLabel: number) => { blocks.push([rows.length - withLabel, rows.length + rs.length]); rows.push(...rs); i++; };
  if (!v.left_open.length) rows.push({ left: [sp(INDENT, 'faint'), sp('하다 만 task가 없습니다', 'faint')] });
  for (const o of v.left_open) add(openRows(o, now, i === selIndex, focused, w), 0);
  const stale = v.parked.filter((p) => p.stale);
  if (stale.length) {
    rows.push(blank(), labelRow('STALE', '오래 내려놓은 task', stale.length, false));
    stale.forEach((p, k) => add(staleRows(p, now, i === selIndex, focused), k === 0 ? 1 : 0));
  }
  if (v.proposals.length) {
    rows.push(blank(), labelRow('PROPOSALS', '제안', v.proposals.length, false));
    v.proposals.forEach((p, k) => add([propRow(p, now, i === selIndex, focused)], k === 0 ? 1 : 0));
  }
  return { rows, blocks };
}

// ---- BOARD ----

const TASK_LABEL: Record<string, string> = { now: 'NOW ', open: 'OPEN', park: 'PARK', todo: 'TODO', done: 'DONE' };
const TASK_ROLE: Record<string, Role> = { now: 'ok', open: 'warn', park: 'text', todo: 'faint', done: 'faint' };

function progressSpans(e: DoingEpic): Span[] {
  const p = e.progress;
  if (!e.split_done || p.done === null) return [sp(`task ${p.total} · `, 'faint'), sp('쪼개는 중', 'warn')];
  const f = p.total ? Math.round((p.done / p.total) * 8) : 0;
  return [sp('■'.repeat(f), 'text'), sp('□'.repeat(8 - f), 'faint'), sp(` ${p.done}/${p.total}`, 'text')];
}

function epicRows(e: DoingEpic): Row[] {
  const rows: Row[] = [{ left: [sp(' ', 'text'), sp(e.project, 'faint'), sp('  ', 'text'), sp(e.title, 'strong')], right: [sp('  ', 'text'), ...progressSpans(e)] }];
  if (e.done_when) rows.push({ left: [sp('   끝의 조건  ', 'faint'), sp(e.done_when, 'faint')] });
  const sole = e.tasks.length === 1 && tidy(e.tasks[0]!.title) === tidy(e.title);
  for (const t of e.tasks) {
    const role = TASK_ROLE[t.state] ?? 'text';
    const quiet = t.state === 'todo' || t.state === 'done';
    const title: Span[] = sole ? [] : [sp('  ', 'text'), sp(t.title, t.state === 'now' ? 'strong' : quiet ? 'faint' : 'text')];
    const tail: Span[] = t.state === 'open' ? [sp('  · 정리할 것에 있음', 'faint')]
      : t.state === 'park' && t.resume_when ? [sp(`  · ${t.resume_when}`, 'faint')] : [];
    rows.push({ left: [sp('   ', 'text'), sp(TASK_LABEL[t.state] ?? t.state, role), ...title, ...tail] });
    if (t.state === 'now' && t.next_step) rows.push({ left: [sp('         → ', 'faint'), sp(t.next_step, 'text')] });
  }
  if (e.unassigned) rows.push({ left: [sp(`         + task 미정 제안 ${e.unassigned}`, 'faint')] });
  return rows;
}

const DONE_SHOWN = 8;

function boardContent(v: View, now: Date): Row[] {
  const rows: Row[] = [blank()];
  if (!v.doing.length) rows.push({ left: [sp('   착수한 에픽이 없습니다', 'faint')] });
  v.doing.forEach((e, i) => { if (i) rows.push(blank()); rows.push(...epicRows(e)); });
  const section = (name: string, sub: string, count: number, body: Row[]) => {
    if (!count) return;
    rows.push(blank(), labelRow(name, sub, count, false), ...body);
  };
  const folded = (list: View['todo']) => list.map((e): Row => ({
    left: [sp('   ', 'text'), sp(e.project, 'faint'), sp('  ', 'text'), sp(e.title, 'text')],
    right: [sp(`  task ${e.task_count}`, 'faint')],
  }));
  section('TODO', '다음에 할 에픽', v.todo.length, folded(v.todo));
  section('BACKLOG', '언젠가 할 에픽', v.backlog.length, folded(v.backlog));
  const shown = new Set(v.doing.flatMap((e) => e.tasks.map((t) => t.task_id)));
  const parked = v.parked.filter((p) => !p.stale && !shown.has(p.task_id));
  section('PARKED', '내려놓은 task', parked.length, parked.map((p): Row => ({
    left: [sp('   ', 'text'), sp(p.title, 'text'), sp('  ', 'text'), sp(p.project, 'faint'), ...(p.resume_when ? [sp(`  · ${p.resume_when}`, 'faint')] : [])],
    right: [sp(`  ${ago(p.parked_at, now)}`, 'faint')],
  })));
  section('DUMP', '덤프', v.dump.length, v.dump.map((d): Row => ({ left: [sp('   ', 'text'), sp(d.text, 'text')] })));
  const done = v.done.slice(0, DONE_SHOWN).map((e): Row => ({
    left: [sp('   ', 'faint'), sp(e.project, 'faint'), sp('  ', 'faint'), sp(e.title, 'faint')],
    right: [sp(e.progress.done === null ? `  task ${e.progress.total}` : `  ${e.progress.done}/${e.progress.total}`, 'faint')],
  }));
  if (v.done.length > DONE_SHOWN) done.push({ left: [sp(`   외 ${v.done.length - DONE_SHOWN}개`, 'faint')] });
  section('DONE', '끝낸 에픽', v.done.length, done);
  return rows;
}

// ---- TRAIL ----

const GLYPH: Record<TrailItem['kind'], string> = { switch: '⇄', return: '↩', start: '▶' };

function trailContent(v: View, now: Date): Row[] {
  const rows: Row[] = [];
  if (!v.trail.length) rows.push({ left: [sp(' 아직 기록된 전환이 없습니다', 'faint')] });
  v.trail.forEach((s, i) => {
    rows.push({ left: [sp(padStartCells(trailTime(s.at, now), 5), 'faint'), sp(` ${GLYPH[s.kind] ?? '·'} `, 'faint'), sp(placeText(s.to), 'text')] });
    // 출발지는 바로 앞 건(시간으로 앞, 목록에서는 다음)의 도착지와 다를 때만
    const prev = v.trail[i + 1];
    if (s.from && (!prev || placeText(prev.to) !== placeText(s.from))) rows.push({ left: [sp(INDENT, 'faint'), sp(`${placeText(s.from)}에서`, 'faint')] });
    if (s.reason) rows.push({ left: [sp(INDENT, 'faint'), sp(`“${tidy(s.reason)}”`, 'faint')] });
    else if (s.kind === 'switch' && s.reason_source === null && s.to?.kind !== 'off_board') rows.push({ left: [sp(INDENT, 'faint'), sp('사유 대기', 'warn')] });
  });
  return rows;
}

// ---- 한 장 ----

function copyTarget(v: View | null, selKey: string | null): Metrics['copy'] {
  if (!v || !selKey?.startsWith('open:')) return null;
  const o = v.left_open.find((x) => `open:${x.task_id}` === selKey);
  const command = o?.return?.command;
  return o && command ? { command, title: o.title } : null;
}

/** 화면 한 장과, 그 화면에서 키를 처리할 때 쓰는 값. */
export function layout(f: Frame): { screen: Screen; metrics: Metrics } {
  const { cols, rows, view: v, ui } = f;
  const items = attnKeys(v);
  const sel = resolveSel(items, ui.selKey, ui.selIndex);
  const zero = { attn: 0, board: 0, trail: 0 };
  const metrics: Metrics = {
    regions: [], focus: ui.focus, ...sel, items, top: { ...zero }, max: { ...zero }, page: { attn: 1, board: 1, trail: 1 }, wide: cols >= WIDE,
    copy: copyTarget(v, sel.selKey),
  };
  if (cols < MIN_COLS || rows < MIN_ROWS) {
    metrics.regions = [ui.focus];
    return { screen: { kind: 'small', cols, rows, message: { left: [sp(` 화면이 너무 작습니다 (${MIN_COLS}x${MIN_ROWS} 이상)`, 'text')] } }, metrics };
  }
  const wide = cols >= WIDE;
  const mode = wide ? 'wide' : ui.narrow === 'trail' ? 'trail' : 'stem';
  metrics.regions = mode === 'wide' ? ['attn', 'board', 'trail'] : mode === 'stem' ? ['attn', 'board'] : ['trail'];
  const focus = metrics.regions.includes(ui.focus) ? ui.focus : metrics.regions[0]!;
  metrics.focus = focus;

  const trailW = wide ? Math.max(34, Math.floor(cols / 3)) : 0;
  const leftW = wide ? cols - trailW - 4 : cols - 1;
  const bodyH = rows - 3;          // 머리 두 줄과 꼬리 한 줄을 뺀 것
  const stemH = bodyH - 1;         // 몸통 맨 위 빈 줄을 뺀 것
  const out: Screen = {
    kind: 'board', cols, rows, header: header(f, wide), footer: footer(f, wide, mode), mode, leftW, trailW, bodyH,
    attn: null, board: null, trail: null,
  };

  const region = (id: RegionId, label: Row, content: Row[], h: number, top: number): RegionModel => {
    const wh = h - 1;   // 이름표 줄을 뺀 창의 높이
    const w = win(content.length, wh, top);
    metrics.top[id] = w.top;
    metrics.max[id] = maxTop(content.length, wh);
    metrics.page[id] = Math.max(1, wh - 2);
    return { id, label, rows: windowRows(content, wh, w) };
  };

  if (!v) {
    const msg = f.status.ok ? '보드를 읽는 중입니다' : '보드를 읽지 못했습니다';
    const label = labelRow('LEFT OPEN', '하다 만 task', 0, focus === 'attn');
    out.attn = { id: 'attn', label, rows: windowRows([{ left: [sp(INDENT, 'faint'), sp(msg, 'faint')] }], stemH - 1, win(1, stemH - 1, 0)) };
    out.trail = wide ? { id: 'trail', label: labelRow('TRAIL', '최근 전환', 0, focus === 'trail'), rows: windowRows([], stemH - 1, win(0, stemH - 1, 0)) } : null;
    return { screen: out, metrics };
  }

  if (mode !== 'trail') {
    const a = attnContent(v, leftW, f.now, sel.selIndex, focus === 'attn');
    // 높이는 가장 길게 펼쳐지는 항목을 기준으로 정한다: 고른 항목이 바뀔 때 BOARD가 위아래로 밀리지 않게
    const longest = items.reduce((n, _, i) => Math.max(n, attnContent(v, leftW, f.now, i, false).rows.length), a.rows.length);
    const ha = Math.min(longest + 1, Math.floor((stemH - 1) / 2));
    const hb = stemH - 1 - ha;
    const block = a.blocks[sel.selIndex];
    const at = block ? ensureVisible(a.rows.length, ha - 1, ui.top.attn, block[0], block[1]) : ui.top.attn;
    out.attn = region('attn', labelRow('LEFT OPEN', '하다 만 task', v.left_open.length, focus === 'attn'), a.rows, ha, at);
    metrics.page.attn = Math.max(1, Math.floor((ha - 1) / 3));
    out.board = region('board', labelRow('DOING', '착수한 에픽', v.doing.length, focus === 'board'), boardContent(v, f.now), hb, ui.top.board);
  }
  if (mode !== 'stem') {
    out.trail = region('trail', labelRow('TRAIL', '최근 전환', v.trail.length, focus === 'trail'), trailContent(v, f.now), stemH, ui.top.trail);
  }
  return { screen: out, metrics };
}
