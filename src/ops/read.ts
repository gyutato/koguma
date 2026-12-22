// 읽기 op: view, show, trail, count, where.
// view는 보드 화면이 읽는 유일한 것이므로 필드의 이름과 모양을 계약 6절과 똑같이 둔다(type은 src/types.ts의 View).
import type { DatabaseSync } from 'node:sqlite';
import { KogumaError, minutesBetween, rev } from '../db.ts';
import { countN, fmtId, getTask, parseId, placeInfo, returnInfo, sessionsOfTask, staleBefore } from '../board.ts';
import type { TaskSession } from '../board.ts';
import { epicRow, focusRow, maybe, num, numOrNull, proposalRow, switchRow, taskRow, text, textOrNull } from '../narrow.ts';
import type { Row } from '../narrow.ts';
import type {
  Args, Ctx, DoingEpic, DoneEpic, DumpInfo, EpicRow, EpicStatus, FoldedEpic, LastBoardTask, LeftOpenTask, N, NowPlace, OpTable,
  ParkedTask, PlaceKind, Progress, ProposalInfo, ProposalRow, Return, SwitchRow, TaskRow, TaskState, TrailItem, TrailPlace, View,
} from '../types.ts';

// ---- session.js와 함께 쓰는 모양 ----
const EPIC_SQL = `SELECT e.*, p.name AS project FROM epic e JOIN project p ON p.id = e.project_id`;
/** EPIC_SQL의 행 */
type EpicWithProject = EpicRow & { project: string };
function epicWithProject(r: Row | undefined): EpicWithProject { return { ...epicRow(r), project: text(r, 'project') }; }

/** 버린 task를 뺀 목록. 버린 task는 카드에도 진척에도 넣지 않는다. */
function tasksOf(db: DatabaseSync, epicId: number): TaskRow[] {
  return db.prepare("SELECT * FROM task WHERE epic_id = ? AND state <> 'drop' ORDER BY pos, id").all(epicId).map(taskRow);
}

function progressOf(tasks: TaskRow[]): Progress {
  return { done: tasks.filter((t) => t.state === 'done').length, total: tasks.length };
}

export interface EpicInfo {
  epic_id: string; project: string; title: string; done_when: string; status: EpicStatus;
  progress: Progress; closed_at: string | null;
}
export function epicInfo(db: DatabaseSync, epicId: number): EpicInfo {
  const e = epicWithProject(db.prepare(`${EPIC_SQL} WHERE e.id = ?`).get(epicId));
  return {
    epic_id: fmtId('epic', e.id), project: e.project, title: e.title, done_when: e.done_when, status: e.status,
    progress: progressOf(tasksOf(db, e.id)), closed_at: e.closed_at,
  };
}

export interface TaskInfo {
  task_id: string | null; title: string; state: TaskState; project: string | null; epic: string | null; epic_id: string | null;
  next_step: string | null; next_why: string | null; resume_when: string | null;
  left_at: string | null; parked_at: string | null; closed_at: string | null;
}
export function taskInfo(db: DatabaseSync, t: TaskRow): TaskInfo {
  const p = placeInfo(db, 'task', t.epic_id, t.id);
  return {
    task_id: p.task_id, title: t.title, state: t.state, project: p.project, epic: p.epic, epic_id: p.epic_id,
    next_step: t.next_step, next_why: t.next_why, resume_when: t.resume_when,
    left_at: t.left_at, parked_at: t.parked_at, closed_at: t.closed_at,
  };
}

const PROPOSAL_SQL = `SELECT r.*, e.title AS epic, p.name AS project FROM proposal r
  LEFT JOIN epic e ON e.id = r.epic_id LEFT JOIN project p ON p.id = e.project_id`;
/** PROPOSAL_SQL의 행 */
type ProposalWithPlace = ProposalRow & { epic: string | null; project: string | null };
function proposalWithPlace(r: Row | undefined): ProposalWithPlace {
  return { ...proposalRow(r), epic: textOrNull(r, 'epic'), project: textOrNull(r, 'project') };
}

export function proposalInfo(db: DatabaseSync, id: number): ProposalInfo {
  const r = proposalWithPlace(db.prepare(`${PROPOSAL_SQL} WHERE r.id = ?`).get(id));
  return { id: fmtId('proposal', r.id), text: r.text, kind: r.kind, source: r.source, epic: r.epic, project: r.project, created_at: r.created_at };
}

/** 계약의 return 모양: {host, here, session_id, command}. */
export function returnShape(r: TaskSession | null): Return | null {
  return r ? { host: r.host, here: r.here, session_id: r.session_id, command: r.command } : null;
}

/** 이 글의 제안이 채택되어 된 에픽(task로 채택되었으면 그 task의 에픽). 같은 글로 두 번 낸 제안은 한쪽만 채택되므로 글로 찾는다. */
function adoptedEpic(db: DatabaseSync, label: string): TrailPlace['adopted'] {
  return maybe(db.prepare(`SELECT e.id, p.name project FROM proposal r
    LEFT JOIN task t ON r.adopted_ref = 't' || t.id
    JOIN epic e ON e.id = t.epic_id OR r.adopted_ref = 'e' || e.id
    JOIN project p ON p.id = e.project_id
    WHERE r.state = 'adopted' AND r.text = ? ORDER BY r.id DESC LIMIT 1`).get(label),
    (r) => ({ epic_id: fmtId('epic', num(r, 'id')), project: text(r, 'project') })) ?? null;
}

/** 보드 밖이나 task 미정인 자리의 이름: 그 세션이 at까지 그 자리에서 마지막으로 낸 제안의 글. */
function proposalLabel(db: DatabaseSync, kind: PlaceKind, sessionId: string | null, at: string): string | null {
  if (kind !== 'off_board' && kind !== 'unassigned') return null;
  return maybe(db.prepare('SELECT text FROM proposal WHERE session_id = ? AND source = ? AND created_at <= ? ORDER BY id DESC LIMIT 1')
    .get(sessionId, kind, at), (r) => text(r, 'text')) ?? null;
}

/** 전환 기록의 한쪽. 보드 밖과 task 미정은 그 자리에서 낸 제안의 글을 label로 붙인다. */
function trailPlace(db: DatabaseSync, kind: PlaceKind, epicId: number | null, taskId: number | null, sessionId: string | null, at: string): TrailPlace {
  const info = placeInfo(db, kind, epicId, taskId);
  const label = proposalLabel(db, kind, sessionId, at);
  return { ...info, label, adopted: kind === 'off_board' && label ? adoptedEpic(db, label) : null };
}

export function switchInfo(db: DatabaseSync, w: SwitchRow): TrailItem {
  return {
    id: fmtId('switch', w.id), at: w.at, kind: w.kind,
    from: w.from_kind ? trailPlace(db, w.from_kind, w.from_epic_id, w.from_task_id, w.from_session_id, w.at) : null,
    to: trailPlace(db, w.to_kind, w.to_epic_id, w.to_task_id, w.to_session_id, w.at),
    reason: w.reason, reason_source: w.reason_source,
  };
}

/** limit -1은 전부(SQLite의 LIMIT -1). 전환 기록은 쓸 때 이미 trail_keep 건으로 잘려 있다. */
function trailOf(db: DatabaseSync, limit: number): TrailItem[] {
  return db.prepare('SELECT * FROM switch ORDER BY id DESC LIMIT ?').all(limit).map((w) => switchInfo(db, switchRow(w)));
}

/**
 * 보드 위의 마지막 task: 마지막으로 떠나온 task 가운데 닫히지 않은 것.
 * 닫힌 task는 돌아갈 곳이 아니므로 뺀다. FOCUS가 task일 때는 부르는 쪽이 쓰지 않는다.
 */
export function lastBoardTask(db: DatabaseSync): TaskRow | null {
  const row = db.prepare(`SELECT w.from_task_id id FROM switch w JOIN task t ON t.id = w.from_task_id
    WHERE w.from_kind = 'task' AND t.state NOT IN ('done','drop') ORDER BY w.id DESC LIMIT 1`).get();
  return row ? getTask(db, num(row, 'id')) : null;
}

/** task에 에픽과 프로젝트의 이름을 붙인 행(하다 맒, 내려놓음 목록) */
type TaskWithPlace = TaskRow & { epic: string; project: string };
function taskWithPlace(r: Row): TaskWithPlace { return { ...taskRow(r), epic: text(r, 'epic'), project: text(r, 'project') }; }

// ---- view (계약 6절) ----
export function buildView(ctx: Ctx): View {
  const { db } = ctx;
  const focus = maybe(db.prepare('SELECT * FROM focus WHERE id = 1').get(), focusRow);
  const now: NowPlace | null = focus ? {
    ...placeInfo(db, focus.kind, focus.epic_id, focus.task_id), session_id: focus.session_id, since: focus.since,
    label: proposalLabel(db, focus.kind, focus.session_id, ctx.now),
  } : null;

  let last: LastBoardTask | null = null;
  if (now?.kind !== 'task') {
    const t = lastBoardTask(db);
    if (t) {
      const p = placeInfo(db, 'task', t.epic_id, t.id);
      last = { task_id: p.task_id, project: p.project, epic: p.epic, task: p.task };
    }
  }

  const leftOpen = db.prepare(`SELECT t.*, e.title AS epic, p.name AS project FROM task t JOIN epic e ON e.id = t.epic_id
    JOIN project p ON p.id = e.project_id WHERE t.state = 'open' ORDER BY t.left_at DESC, t.id DESC`).all().map(taskWithPlace)
    .map((t): LeftOpenTask => ({
      task_id: fmtId('task', t.id), project: t.project, epic: t.epic, epic_id: fmtId('epic', t.epic_id), title: t.title,
      left_at: t.left_at, next_step: t.next_step, next_why: t.next_why, return: returnShape(returnInfo(ctx, t.id)),
    }));

  const projects = db.prepare('SELECT name FROM project ORDER BY id').all().map((r) => text(r, 'name'));

  // 보관한 프로젝트의 에픽은 화면에서 뺀다. 보관은 닫힌 에픽만 남은 프로젝트에만 되므로 N과 어긋나지 않는다.
  const epics = db.prepare(`${EPIC_SQL} WHERE e.status <> 'dropped' AND p.archived_at IS NULL ORDER BY p.id, e.pos, e.id`).all().map(epicWithProject);
  const sizes = new Map(db.prepare("SELECT epic_id, COUNT(*) total FROM task WHERE state <> 'drop' GROUP BY epic_id")
    .all().map((r) => [num(r, 'epic_id'), { total: num(r, 'total') }]));
  const unassigned = new Map(db.prepare("SELECT epic_id, COUNT(*) c FROM proposal WHERE state = 'pending' AND source = 'unassigned' GROUP BY epic_id")
    .all().map((r) => [numOrNull(r, 'epic_id'), num(r, 'c')]));
  const folded = (e: EpicWithProject): FoldedEpic => ({ epic_id: fmtId('epic', e.id), project: e.project, title: e.title, task_count: sizes.get(e.id)?.total ?? 0 });

  const doing = epics.filter((e) => e.status === 'doing').map((e): DoingEpic => {
    const tasks = tasksOf(db, e.id);
    return {
      epic_id: fmtId('epic', e.id), project: e.project, title: e.title, done_when: e.done_when,
      progress: progressOf(tasks), unassigned: unassigned.get(e.id) ?? 0,
      tasks: tasks.map((t) => ({ task_id: fmtId('task', t.id), title: t.title, state: t.state, next_step: t.next_step, next_why: t.next_why, resume_when: t.resume_when })),
    };
  });
  const todo = epics.filter((e) => e.status === 'todo').map(folded);
  const backlog = epics.filter((e) => e.status === 'backlog').map(folded);
  const done = epics.filter((e) => e.status === 'done').sort((a, b) => (b.closed_at ?? '').localeCompare(a.closed_at ?? '')).map((e): DoneEpic => ({
    epic_id: fmtId('epic', e.id), project: e.project, title: e.title,
    progress: { done: null, total: sizes.get(e.id)?.total ?? 0 }, closed_at: e.closed_at,
  }));

  const proposals = db.prepare(`${PROPOSAL_SQL} WHERE r.state = 'pending' ORDER BY r.id`).all().map(proposalWithPlace).map((r): ProposalInfo => ({
    id: fmtId('proposal', r.id), text: r.text, kind: r.kind, source: r.source, epic: r.epic, project: r.project, created_at: r.created_at,
  }));
  const dump = db.prepare('SELECT id, text FROM dump_item ORDER BY id').all().map((d): DumpInfo => ({ id: fmtId('dump', num(d, 'id')), text: text(d, 'text') }));
  const staleAt = staleBefore(ctx);
  const parked = db.prepare(`SELECT t.*, e.title AS epic, p.name AS project FROM task t JOIN epic e ON e.id = t.epic_id
    JOIN project p ON p.id = e.project_id WHERE t.state = 'park' ORDER BY t.parked_at, t.id`).all().map(taskWithPlace).map((t): ParkedTask => ({
    task_id: fmtId('task', t.id), project: t.project, epic: t.epic, title: t.title, parked_at: t.parked_at,
    stale: !!t.parked_at && t.parked_at <= staleAt, next_step: t.next_step, resume_when: t.resume_when,
  }));

  return {
    rev: rev(db), generated_at: ctx.now, host: ctx.host, n: countN(ctx),
    now, last_board_task: last, projects, trail: trailOf(db, -1), left_open: leftOpen,
    doing, todo, backlog, done, proposals, dump, parked,
    counts: { proposals: proposals.length, dump: dump.length, parked: parked.length, todo: todo.length, backlog: backlog.length, done: done.length },
  };
}

// ---- 사람이 읽는 텍스트 ----
const pad = (n: number) => String(n).padStart(2, '0');

function ago(iso: string, now: string): string {
  const m = Math.max(0, minutesBetween(iso, now));
  if (m < 60) return `${m}분`;
  if (m < 1440) return `${Math.floor(m / 60)}시간 ${m % 60}분`;
  return `${Math.floor(m / 1440)}일`;
}

/** 이 머신의 시각으로. 오늘이 아니면 날짜를 붙인다. */
function clock(iso: string, now: string): string {
  const d = new Date(iso), n = new Date(now);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === n.toDateString() ? hm : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
}

/** 곳 하나를 글로 */
function placeText(p: { kind: PlaceKind; project: string | null; epic: string | null; task: string | null; label?: string | null } | null): string {
  if (!p) return '-';
  if (p.kind === 'off_board') return p.label ? `보드 밖 "${p.label}"` : '보드 밖';
  if (p.kind === 'unassigned') return `${p.project} / ${p.epic} (task 미정${p.label ? `: ${p.label}` : ''})`;
  return `${p.project} / ${p.task}`;
}

function trailLine(w: TrailItem, now: string): string {
  const tail = w.kind === 'return' ? '  (돌아옴)' : w.kind === 'start' ? '  (새로 시작)'
    : w.reason ? `  "${w.reason}"` : w.reason_source === 'none' ? '  (사유 없음)' : '';
  const route = w.from ? `${placeText(w.from)} → ${placeText(w.to)}` : placeText(w.to);
  return `  ${clock(w.at, now)}  ${route}${tail}`;
}

function countText(n: N): string {
  return `정리할 것 ${n.total} (하다 만 task ${n.open}, 제안 ${n.proposals}, 오래 내려놓음 ${n.stale_park})`;
}

const LABEL: Record<string, string> = { done: 'DONE', now: 'NOW ', open: 'OPEN', park: 'PARK', todo: 'TODO' };

/** 순서: 최근 전환, 하다 만 task, Doing, Todo, Backlog, Done, 구석의 수. */
function showText(v: View): string {
  const at = v.generated_at;
  const out = [countText(v.n)];
  if (v.now) out.push(`지금: ${placeText(v.now)} (${ago(v.now.since, at)}째)`);
  if (v.last_board_task) out.push(`보드 위의 마지막 task: ${v.last_board_task.project} / ${v.last_board_task.task} (${v.last_board_task.task_id})`);

  out.push('', `최근 전환 ${v.trail.length}`);
  for (const w of v.trail.slice(0, 5)) out.push(trailLine(w, at));

  out.push('', `하다 만 task ${v.left_open.length}`);
  for (const t of v.left_open) {
    out.push(`  ${t.task_id}  ${t.left_at ? `${ago(t.left_at, at)} 전` : ''}  ${t.project} / ${t.title}`);
    if (t.next_step) out.push(`      다음: ${t.next_step}`);
    if (t.next_why) out.push(`      왜: ${t.next_why}`);
    if (t.return) out.push(`      돌아가기: ${t.return.command ?? `${t.return.host}의 세션 ${t.return.session_id}`}`);
  }

  out.push('', `Doing ${v.doing.length}`);
  for (const e of v.doing) {
    const done = e.progress.done ?? 0;
    out.push(`  ${e.epic_id}  ${e.project} / ${e.title}  끝냄 ${done}, 남음 ${e.progress.total - done}`);
    for (const t of e.tasks) {
      out.push(`      ${LABEL[t.state] ?? t.state}  ${t.task_id} ${t.title}`);
      if (t.next_step && ['now', 'open', 'park'].includes(t.state)) {
        const why = t.state === 'park' ? (t.resume_when ? ` (계기: ${t.resume_when})` : '') : (t.next_why ? ` (왜: ${t.next_why})` : '');
        out.push(`            다음: ${t.next_step}${why}`);
      }
    }
    if (e.unassigned) out.push(`      task 미정 ${e.unassigned}건`);
  }

  for (const [name, list] of [['Todo', v.todo], ['Backlog', v.backlog]] satisfies [string, FoldedEpic[]][]) {
    out.push('', `${name} ${list.length}`);
    for (const e of list) out.push(`  ${e.epic_id}  ${e.project} / ${e.title}  ${e.task_count} tasks`);
  }
  out.push('', `Done ${v.done.length}`);
  for (const e of v.done) {
    out.push(`  ${e.epic_id}  ${e.project} / ${e.title}  ${e.progress.total} tasks`);
  }

  out.push('', `제안함 ${v.counts.proposals} · 덤프 칸 ${v.counts.dump} · 내려놓은 task ${v.counts.parked}`);
  return out.join('\n');
}

/** op trail의 결과 */
export interface TrailResult { generated_at: string; trail: TrailItem[] }

// ---- op ----
export const ops = {
  // return의 command를 붙이려면 이 머신의 local.db가 필요하다
  view: { local: true, run: (ctx: Ctx) => buildView(ctx) },

  show: { local: true, run: (ctx: Ctx) => buildView(ctx), text: showText },

  trail: {
    run(ctx: Ctx, args: Args): TrailResult {
      const limit = args.limit === undefined ? 10 : Number(args.limit);
      if (!Number.isInteger(limit) || limit < 1) throw new KogumaError('invalid', '--limit은 1 이상의 정수입니다.');
      return { generated_at: ctx.now, trail: trailOf(ctx.db, limit) };
    },
    text: (r: TrailResult) => (r.trail.length ? r.trail.map((w) => trailLine(w, r.generated_at)).join('\n') : '전환 기록이 없습니다.'),
  },

  count: { run: (ctx: Ctx) => countN(ctx), text: countText },

  where: {
    local: true,
    run(ctx: Ctx, args: Args) {
      const t = getTask(ctx.db, parseId('task', args._?.[0]));
      const p = placeInfo(ctx.db, 'task', t.epic_id, t.id);
      return {
        task: { task_id: p.task_id, title: t.title, state: t.state, project: p.project, epic: p.epic, epic_id: p.epic_id },
        next_step: t.next_step, next_why: t.next_why,
        sessions: sessionsOfTask(ctx, t.id).map((s) => ({
          session_id: s.session_id, host: s.host, last_at: s.last_at, here: s.here, command: s.command, kind: s.kind,
        })),
      };
    },
  },
} satisfies OpTable;
