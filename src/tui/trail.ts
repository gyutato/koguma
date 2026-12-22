// TRAIL의 그림: 지금 몇 개의 일을 동시에 하는지, 얼마나 자주 전환하는지를 글을 읽지 않고 보게 한다. 순수 함수.
// 한 줄이 30분이고 최신이 위다. 왼쪽부터 일마다 기둥 하나(lane), 시각, 전환 한 번에 네모 하나, 오른쪽 끝에 프로젝트 이름.
// 전환이 있던 30분은 밝은 면, 전환 없이 머문 때는 옅은 면, 쉬는 일은 가는 세로선, 오간 것은 가로선이다. 빈 자리는 흐린 점 격자로 채운다.
import type { Role } from './theme.ts';
import { tidy, width, wrapCells } from './text.ts';
import type { TrailPlace, View } from './view.ts';

type Span = { t: string; role: Role };

const HOUR = 3600000;
/** 한 줄의 시간 */
const STEP = HOUR / 2;
/** 이만큼 안에 다시 온 일은 이어서 하는 일이다. 맨 위 숫자가 보는 범위이기도 하다 */
const TOGETHER = 3 * HOUR;
/** 마지막 전환 뒤 이만큼까지만 머문 것으로 그린다. 그 뒤로는 자리에 있는지 알 수 없다 */
const STAY_MAX = 6 * HOUR;

/** 시각 열의 폭(양옆 빈칸 포함), 네모 자리의 최소 폭, 그림 전체의 최대 폭 */
const TIME_W = 10, BAR_MIN = 12, MAX_W = 58;
/** 큰 숫자를 쓰는 가장 낮은 높이 */
const BIG_ROWS = 16;

const LANE_ROLES: readonly Role[] = ['lane0', 'lane1', 'lane2', 'lane3', 'lane4', 'lane5'];
const OFF_BOARD = '보드 밖';

/** 큰 숫자. 세 줄 높이, 세 칸 폭 */
const DIGITS: ReadonlyArray<readonly [string, string, string]> = [
  ['█▀█', '█ █', '▀▀▀'], ['▀█ ', ' █ ', '▀▀▀'], ['▀▀█', '█▀▀', '▀▀▀'], ['▀▀█', ' ▀█', '▀▀▀'], ['█ █', '▀▀█', '  ▀'],
  ['█▀▀', '▀▀█', '▀▀▀'], ['█▀▀', '█▀█', '▀▀▀'], ['▀▀█', '  █', '  ▀'], ['█▀█', '█▀█', '▀▀▀'], ['█▀█', '▀▀█', '▀▀▀'],
];

const sum = (xs: Span[]) => xs.reduce((n, x) => n + width(x.t), 0);
const pad = (n: number): Span => ({ t: ' '.repeat(Math.max(0, n)), role: 'line' });
const slot = (t: number) => Math.floor(t / STEP);
const dayOf = (t: number) => new Date(t).toDateString();

/** 전환 하나. start는 새로 시작한 것이라 전환으로 세지 않는다 */
type Move = { t: number; job: string; counted: boolean };
/** 한 일에 머문 구간 */
type Stay = { job: string; a: number; b: number };
/** lane 하나: 세 시간 안에 이어진 머묾을 묶은 것 */
export type Lane = { job: string; a: number; b: number; col: number };

export type Trail = {
  moves: Move[]; stays: Stay[]; lanes: Lane[];
  /** 일마다의 프로젝트. 보드 밖의 일은 없다 */
  project: Map<string, string>;
  /** 최근 세 시간에 머문 일의 수와 전환 수 */
  jobs: number; recent: number;
};

/** 일 하나는 에픽 하나다. 보드 밖은 제안 하나가 일 하나이고, 그 제안이 채택되었으면 그 에픽이다. */
function jobOf(p: TrailPlace): { job: string; project: string | null } {
  if (p.adopted) return { job: p.adopted.epic_id, project: p.adopted.project };
  if (p.kind === 'off_board') return { job: `off:${p.label ?? ''}`, project: null };
  return { job: p.epic_id ?? `${p.project}/${p.epic}`, project: p.project };
}

/** 전환 기록(최신부터)을 시간 위의 머묾과 lane으로. */
export function readTrail(trail: View['trail'], now: Date): Trail {
  const project = new Map<string, string>();
  const moves: Move[] = [];
  for (const s of [...trail].reverse()) {
    const t = Date.parse(s.at);
    if (!s.to || Number.isNaN(t)) continue;
    const at = jobOf(s.to);
    if (at.project !== null) project.set(at.job, tidy(at.project));
    moves.push({ t, job: at.job, counted: s.kind !== 'start' });
  }
  const end = Math.max(now.getTime(), moves.at(-1)?.t ?? 0);
  // start 앞의 일은 언제 그만뒀는지 기록이 없으므로 도착한 때만 남긴다
  const stays = moves.map((m, i): Stay => {
    const next = moves[i + 1];
    return { job: m.job, a: m.t, b: !next ? Math.min(end, m.t + STAY_MAX) : next.counted ? next.t : m.t };
  });

  const lanes: Lane[] = [];
  const open = new Map<string, Lane>();
  for (const s of stays) {
    const l = open.get(s.job);
    if (l && s.a - l.b <= TOGETHER) l.b = s.b;
    else { const n = { ...s, col: 0 }; lanes.push(n); open.set(s.job, n); }
  }
  // 열: 전에 서던 열이 비었으면 그 열, 아니면 빈 열 가운데 가장 왼쪽. 바로 앞 줄에서 끝난 열은 쓰지 않는다(다른 두 일이 한 기둥으로 보인다)
  const home = new Map<string, number>();
  lanes.forEach((l, i) => {
    const taken = new Set(lanes.slice(0, i).filter((o) => slot(o.b) >= slot(l.a) - 1).map((o) => o.col));
    let col = home.get(l.job) ?? 0;
    if (taken.has(col) || !home.has(l.job)) for (col = 0; taken.has(col);) col++;
    l.col = col;
    home.set(l.job, col);
  });

  const since = end - TOGETHER;
  return {
    moves, stays, lanes, project,
    jobs: new Set(stays.filter((s) => s.b > since).map((s) => s.job)).size,
    recent: moves.filter((m) => m.counted && m.t > since).length,
  };
}

/**
 * 프로젝트마다의 색. 이름에서 정하므로 전환의 순서가 바뀌어도 그대로다.
 * 이름이 같은 색을 가리키면 이름 순으로 뒤의 것이 다음 빈 색을 쓴다. 여섯을 넘으면 되풀이한다.
 */
export function projectRoles(names: Iterable<string>): Map<string, Role> {
  const out = new Map<string, Role>();
  const n = LANE_ROLES.length;
  for (const name of [...new Set(names)].sort()) {
    let at = [...name].reduce((h, c) => (h * 31 + c.codePointAt(0)!) % 9973, 0) % n;
    if (out.size < n) while ([...out.values()].includes(LANE_ROLES[at]!)) at = (at + 1) % n;
    out.set(name, LANE_ROLES[at]!);
  }
  return out;
}

/** 맨 위의 숫자 둘. 자리가 있으면 세 줄 높이로, 낮거나 좁으면 한 줄로 */
function heading(tr: Trail, w: number, h: number): Span[][] {
  const digits = (n: number, row: number) => [...String(n)].map((d) => DIGITS[Number(d)]![row]).join(' ');
  const part = (n: number, row: number, words: string[]): Span[] => [{ t: digits(n, row), role: 'strong' }, { t: `  ${words[row] ?? ''}`, role: row ? 'faint' : 'text' }];
  const half = Math.floor(w / 2);
  const big = [0, 1, 2].map((row) => ({ l: part(tr.jobs, row, ['동시 작업', '최근 3시간']), r: part(tr.recent, row, ['전환', '최근 3시간']) }));
  if (h >= BIG_ROWS && big.every(({ l, r }) => sum(l) < half && half + sum(r) <= w)) return big.map(({ l, r }) => [...l, pad(half - sum(l)), ...r]);
  const l: Span[] = [{ t: String(tr.jobs), role: 'strong' }, { t: '개 일', role: 'text' }];
  const r: Span[] = [{ t: '3시간에 ', role: 'faint' }, { t: String(tr.recent), role: 'strong' }, { t: '번 전환', role: 'text' }];
  return [[...l, pad(w - sum(l) - sum(r)), ...r]];
}

/** 네모 자리: 전환 한 번에 네모 하나(색은 넘어간 곳), 남는 자리는 점. 다 못 그리면 수를 적는다. 다음에 쓸 수 있는 칸은 used부터다. */
function squares(to: Role[], w: number): { spans: Span[]; used: number } {
  const spans: Span[] = [];
  const over = to.length * 2 - 1 > w ? ` ${to.length}번` : '';
  const shown = over ? Math.ceil((w - width(over)) / 2) : to.length;
  const cells = over ? w - width(over) : w;
  for (let x = 0; x < cells; x++) spans.push(x % 2 ? pad(1) : x / 2 < shown ? { t: '■', role: to[x / 2]! } : { t: '·', role: 'line' });
  if (over) spans.push({ t: over, role: 'text' });
  return { spans, used: over ? w : to.length * 2 };
}

/** TRAIL의 줄들. w는 쓸 수 있는 폭, h는 보이는 줄 수(낮으면 맨 위를 한 줄로 줄인다). */
export function trailLines(trail: View['trail'], now: Date, room: number, h: number): Span[][] {
  const tr = readTrail(trail, now);
  const w = Math.min(room, MAX_W);
  const colsNeeded = Math.max(3, ...tr.lanes.map((l) => l.col + 1));
  const laneW = (n: number, gap: number) => n * gap - (gap - 2);
  // 기둥 사이는 넓은 것부터. 가장 좁혀도 넘치면 마지막 열에 거기 선 일의 수를 +n으로 적는다
  const fits = (n: number, gap: number) => laneW(n, gap) + TIME_W + BAR_MIN <= w;
  const gap = [...(w >= 46 ? [5] : []), 4].find((g) => fits(colsNeeded, g)) ?? 3;
  let cols = colsNeeded;
  while (cols > 1 && !fits(cols, gap)) cols--;
  const lw = laneW(cols, gap), bw = w - lw - TIME_W;
  const xOf = (l: Lane) => Math.min(l.col, cols - 1) * gap;

  const roles = projectRoles(tr.project.values());
  const nameOf = (job: string) => {
    const p = tr.project.get(job) ?? OFF_BOARD, most = bw - 2;
    return width(p) <= most ? p : `${wrapCells(p, most - 1)[0]}…`;
  };
  const roleOf = (job: string): Role => roles.get(tr.project.get(job) ?? '') ?? 'text';   // 보드 밖은 프로젝트를 모른다

  const out = [...heading(tr, w, h), []];
  const slots = new Set<number>();
  for (const s of tr.stays) for (let k = slot(s.a); k <= slot(Math.max(s.a, s.b - 1)); k++) slots.add(k);
  let day = '', before = 0;
  let named = new Set<string>(), waiting: string[] = [];
  for (const k of [...slots].sort((a, b) => b - a)) {
    const from = k * STEP, to = from + STEP, d = new Date(from);
    if (dayOf(from) !== day) {
      if (day) out.push([]);
      day = dayOf(from); named = new Set(); waiting = [];
      const label = `${day === now.toDateString() ? '오늘' : `${d.getMonth() + 1}월 ${d.getDate()}일`} `;
      // 보관 건수에 잘려 그날의 앞부분이 없을 수 있는 가장 오래된 날은 '이상'
      const cut = tr.moves[0]!.counted && dayOf(tr.moves[0]!.t) === day ? ' 이상' : '';
      const n = ` ${tr.moves.filter((m) => m.counted && dayOf(m.t) === day).length}번${cut}`;
      out.push([{ t: label, role: 'strong' }, { t: '─'.repeat(Math.max(0, w - width(label) - width(n))), role: 'line' }, { t: n, role: 'text' }]);
    } else if (before - k > 1) out.push([pad(lw + TIME_W - 4), { t: '⋮', role: 'faint' }]);   // 같은 날 안의 빈 시간
    before = k;

    const arrived = tr.moves.filter((m) => slot(m.t) === k);
    const live = tr.lanes.filter((l) => slot(l.a) <= k && k <= slot(l.b));
    const share = new Map<string, number>();
    for (const s of tr.stays) if ((s.a < to && s.b > from) || slot(s.a) === k) share.set(s.job, (share.get(s.job) ?? 0) + (Math.min(s.b, to) - Math.max(s.a, from)) / STEP);
    const on = live.filter((l) => share.has(l.job));

    const cells: Span[] = Array.from({ length: lw }, (_, x) => (x % gap ? pad(1) : { t: '·', role: 'line' }));
    const xs = on.map(xOf), lo = Math.min(...xs), hi = Math.max(...xs);
    for (let x = lo + 2; x < hi; x++) cells[x] = { t: '─', role: 'faint' };
    for (const l of live) if (!share.has(l.job)) { const x = xOf(l); cells[x] = { t: cells[x]!.t === '─' ? '┼' : '│', role: 'faint' }; }
    for (const l of on) {
      const busy = on.length > 1 || arrived.length > 0;
      const t = !busy ? '░' : share.get(l.job)! > 0.4 ? '█' : '▓';
      for (const dx of [0, 1]) cells[xOf(l) + dx] = { t, role: roleOf(l.job) };
    }
    const piled = live.filter((l) => l.col >= cols - 1).length;
    if (piled > 1) [...(piled > 9 ? '9+' : `+${piled}`)].forEach((t, dx) => { cells[(cols - 1) * gap + dx] = { t, role: 'strong' }; });

    const time: Span = d.getMinutes() ? { t: '    :30   ', role: 'faint' } : { t: `  ${String(d.getHours()).padStart(2, '0')}:00   `, role: 'text' };
    const sq = squares(arrived.filter((m) => m.counted).map((m) => roleOf(m.job)), bw);
    // 이름은 하루에 한 번, 그 프로젝트가 서 있는 줄의 오른쪽 끝에. 네모와 겹치면 다음 줄로 미룬다
    for (const l of [...live].sort((a, b) => a.col - b.col)) { const p = nameOf(l.job); if (!named.has(p)) { named.add(p); waiting.push(p); } }
    const who = live.find((l) => waiting.includes(nameOf(l.job)) && sq.used + width(nameOf(l.job)) <= bw);
    if (who) {
      const p = nameOf(who.job), keep = bw - width(p) - 1;
      waiting = waiting.filter((x) => x !== p);
      sq.spans.splice(keep, sq.spans.length - keep, { t: ` ${p}`, role: roleOf(who.job) });
    }
    out.push([...cells, time, ...sq.spans]);
  }
  return out;
}
