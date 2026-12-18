// 읽기 op: view, show, trail, count, where. 기준: docs/contract.md 5.1절, 6절.
// view는 보드 화면이 읽는 유일한 것이므로 필드의 이름과 모양을 계약 6절과 똑같이 둔다.
import { KogumaError, minutesBetween, rev } from '../db.js';
import { countN, fmtId, getTask, parseId, placeInfo, returnInfo, sessionsOfTask, staleBefore } from '../board.js';

// ---- session.js와 함께 쓰는 모양 ----
const EPIC_SQL = `SELECT e.*, p.name AS project FROM epic e JOIN project p ON p.id = e.project_id`;

/** 버린 task를 뺀 목록. 버린 task는 카드에도 진척에도 넣지 않는다(W1의 3). */
function tasksOf(db, epicId) {
  return db.prepare("SELECT * FROM task WHERE epic_id = ? AND state <> 'drop' ORDER BY pos, id").all(epicId);
}

/** 다 쪼갠 에픽만 분수로 보인다(FR-19). 아니면 done은 null. */
function progressOf(e, tasks) {
  return { done: e.split_done ? tasks.filter((t) => t.state === 'done').length : null, total: tasks.length };
}

export function epicInfo(db, epicId) {
  const e = db.prepare(`${EPIC_SQL} WHERE e.id = ?`).get(epicId);
  return {
    epic_id: fmtId('epic', e.id), project: e.project, title: e.title, done_when: e.done_when, status: e.status,
    split_done: !!e.split_done, progress: progressOf(e, tasksOf(db, e.id)), closed_at: e.closed_at,
  };
}

export function taskInfo(db, t) {
  const p = placeInfo(db, 'task', t.epic_id, t.id);
  return {
    task_id: p.task_id, title: t.title, state: t.state, project: p.project, epic: p.epic, epic_id: p.epic_id,
    next_step: t.next_step, next_why: t.next_why, resume_when: t.resume_when,
    left_at: t.left_at, parked_at: t.parked_at, closed_at: t.closed_at,
  };
}

const PROPOSAL_SQL = `SELECT r.*, e.title AS epic, p.name AS project FROM proposal r
  LEFT JOIN epic e ON e.id = r.epic_id LEFT JOIN project p ON p.id = e.project_id`;

export function proposalInfo(db, id) {
  const r = db.prepare(`${PROPOSAL_SQL} WHERE r.id = ?`).get(id);
  return { id: fmtId('proposal', r.id), text: r.text, kind: r.kind, source: r.source, epic: r.epic, project: r.project, created_at: r.created_at };
}

/** 계약의 return 모양: {host, here, session_id, command}. */
export function returnShape(r) {
  return r ? { host: r.host, here: r.here, session_id: r.session_id, command: r.command } : null;
}

/** 전환 기록의 한쪽. 보드 밖과 task 미정은 그 자리에서 낸 제안의 글을 label로 붙인다. */
function trailPlace(db, kind, epicId, taskId, sessionId, at) {
  const info = placeInfo(db, kind, epicId, taskId);
  if (!info) return null;
  info.label = kind === 'off_board' || kind === 'unassigned'
    ? db.prepare('SELECT text FROM proposal WHERE session_id = ? AND source = ? AND created_at <= ? ORDER BY id DESC LIMIT 1')
      .get(sessionId, kind, at)?.text ?? null
    : null;
  return info;
}

export function switchInfo(db, w) {
  return {
    id: fmtId('switch', w.id), at: w.at, kind: w.kind,
    from: w.from_kind ? trailPlace(db, w.from_kind, w.from_epic_id, w.from_task_id, w.from_session_id, w.at) : null,
    to: trailPlace(db, w.to_kind, w.to_epic_id, w.to_task_id, w.to_session_id, w.at),
    reason: w.reason, reason_source: w.reason_source,
  };
}

/** limit -1은 전부(SQLite의 LIMIT -1). 전환 기록은 쓸 때 이미 trail_keep 건으로 잘려 있다. */
function trailOf(db, limit) {
  return db.prepare('SELECT * FROM switch ORDER BY id DESC LIMIT ?').all(limit).map((w) => switchInfo(db, w));
}

/**
 * 보드 위의 마지막 task: 마지막으로 떠나온 task 가운데 닫히지 않은 것(제안서 "계산하는 값").
 * 닫힌 task는 돌아갈 곳이 아니므로 뺀다. FOCUS가 task일 때는 부르는 쪽이 쓰지 않는다.
 */
export function lastBoardTask(db) {
  const row = db.prepare(`SELECT w.from_task_id id FROM switch w JOIN task t ON t.id = w.from_task_id
    WHERE w.from_kind = 'task' AND t.state NOT IN ('done','drop') ORDER BY w.id DESC LIMIT 1`).get();
  return row ? getTask(db, row.id) : null;
}

// ---- view (계약 6절) ----
export function buildView(ctx) {
  const { db } = ctx;
  const focus = db.prepare('SELECT * FROM focus WHERE id = 1').get();
  const now = focus ? { ...placeInfo(db, focus.kind, focus.epic_id, focus.task_id), session_id: focus.session_id, since: focus.since } : null;

  let last = null;
  if (now?.kind !== 'task') {
    const t = lastBoardTask(db);
    if (t) {
      const p = placeInfo(db, 'task', t.epic_id, t.id);
      last = { task_id: p.task_id, project: p.project, epic: p.epic, task: p.task };
    }
  }

  const leftOpen = db.prepare(`SELECT t.*, e.title AS epic, p.name AS project FROM task t JOIN epic e ON e.id = t.epic_id
    JOIN project p ON p.id = e.project_id WHERE t.state = 'open' ORDER BY t.left_at DESC, t.id DESC`).all()
    .map((t) => ({
      task_id: fmtId('task', t.id), project: t.project, epic: t.epic, epic_id: fmtId('epic', t.epic_id), title: t.title,
      left_at: t.left_at, next_step: t.next_step, next_why: t.next_why, return: returnShape(returnInfo(ctx, t.id)),
    }));

  // 보관한 프로젝트의 에픽은 화면에서 뺀다. 보관은 닫힌 에픽만 남은 프로젝트에만 되므로 N과 어긋나지 않는다.
  const epics = db.prepare(`${EPIC_SQL} WHERE e.status <> 'dropped' AND p.archived_at IS NULL ORDER BY p.id, e.pos, e.id`).all();
  const sizes = new Map(db.prepare("SELECT epic_id, COUNT(*) total, SUM(state = 'done') done FROM task WHERE state <> 'drop' GROUP BY epic_id")
    .all().map((r) => [r.epic_id, r]));
  const unassigned = new Map(db.prepare("SELECT epic_id, COUNT(*) c FROM proposal WHERE state = 'pending' AND source = 'unassigned' GROUP BY epic_id")
    .all().map((r) => [r.epic_id, r.c]));
  const folded = (e) => ({ epic_id: fmtId('epic', e.id), project: e.project, title: e.title, task_count: sizes.get(e.id)?.total ?? 0 });

  const doing = epics.filter((e) => e.status === 'doing').map((e) => {
    const tasks = tasksOf(db, e.id);
    return {
      epic_id: fmtId('epic', e.id), project: e.project, title: e.title, done_when: e.done_when, split_done: !!e.split_done,
      progress: progressOf(e, tasks), unassigned: unassigned.get(e.id) ?? 0,
      tasks: tasks.map((t) => ({ task_id: fmtId('task', t.id), title: t.title, state: t.state, next_step: t.next_step, next_why: t.next_why, resume_when: t.resume_when })),
    };
  });
  const todo = epics.filter((e) => e.status === 'todo').map(folded);
  const backlog = epics.filter((e) => e.status === 'backlog').map(folded);
  const done = epics.filter((e) => e.status === 'done').sort((a, b) => (b.closed_at ?? '').localeCompare(a.closed_at ?? '')).map((e) => ({
    epic_id: fmtId('epic', e.id), project: e.project, title: e.title,
    progress: { done: e.split_done ? (sizes.get(e.id)?.done ?? 0) : null, total: sizes.get(e.id)?.total ?? 0 }, closed_at: e.closed_at,
  }));

  const proposals = db.prepare(`${PROPOSAL_SQL} WHERE r.state = 'pending' ORDER BY r.id`).all().map((r) => ({
    id: fmtId('proposal', r.id), text: r.text, kind: r.kind, source: r.source, epic: r.epic, project: r.project, created_at: r.created_at,
  }));
  const dump = db.prepare('SELECT id, text FROM dump_item ORDER BY id').all().map((d) => ({ id: fmtId('dump', d.id), text: d.text }));
  const staleAt = staleBefore(ctx);
  const parked = db.prepare(`SELECT t.*, e.title AS epic, p.name AS project FROM task t JOIN epic e ON e.id = t.epic_id
    JOIN project p ON p.id = e.project_id WHERE t.state = 'park' ORDER BY t.parked_at, t.id`).all().map((t) => ({
    task_id: fmtId('task', t.id), project: t.project, epic: t.epic, title: t.title, parked_at: t.parked_at,
    stale: !!t.parked_at && t.parked_at <= staleAt, next_step: t.next_step, resume_when: t.resume_when,
  }));

  return {
    rev: rev(db), generated_at: ctx.now, host: ctx.host, n: countN(ctx),
    now, last_board_task: last, trail: trailOf(db, -1), left_open: leftOpen,
    doing, todo, backlog, done, proposals, dump, parked,
    counts: { proposals: proposals.length, dump: dump.length, parked: parked.length, todo: todo.length, backlog: backlog.length, done: done.length },
  };
}

// ---- 사람이 읽는 텍스트 ----
const pad = (n) => String(n).padStart(2, '0');

function ago(iso, now) {
  const m = Math.max(0, minutesBetween(iso, now));
  if (m < 60) return `${m}분`;
  if (m < 1440) return `${Math.floor(m / 60)}시간 ${m % 60}분`;
  return `${Math.floor(m / 1440)}일`;
}

/** 이 머신의 시각으로. 오늘이 아니면 날짜를 붙인다. */
function clock(iso, now) {
  const d = new Date(iso), n = new Date(now);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === n.toDateString() ? hm : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
}

function placeText(p) {
  if (!p) return '-';
  if (p.kind === 'off_board') return p.label ? `보드 밖 "${p.label}"` : '보드 밖';
  if (p.kind === 'unassigned') return `${p.project} / ${p.epic} (task 미정${p.label ? `: ${p.label}` : ''})`;
  return `${p.project} / ${p.task}`;
}

function trailLine(w, now) {
  const tail = w.kind === 'return' ? '  (돌아옴)' : w.kind === 'start' ? '  (새로 시작)'
    : w.reason ? `  "${w.reason}"` : w.reason_source === 'none' ? '  (사유 없음)' : '';
  const route = w.from ? `${placeText(w.from)} → ${placeText(w.to)}` : placeText(w.to);
  return `  ${clock(w.at, now)}  ${route}${tail}`;
}

function countText(n) {
  return `정리할 것 ${n.total} (하다 만 task ${n.open}, 제안 ${n.proposals}, 오래 내려놓음 ${n.stale_park})`;
}

const LABEL = { done: 'DONE', now: 'NOW ', open: 'OPEN', park: 'PARK', todo: 'TODO' };

/** 순서는 제안서 W1: 최근 전환, 하다 만 task, Doing, Todo, Backlog, Done, 구석의 수. */
function showText(v) {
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
    const pr = e.progress.done == null ? `${e.progress.total} tasks` : `${e.progress.done}/${e.progress.total}`;
    out.push(`  ${e.epic_id}  ${e.project} / ${e.title}  ${pr}`);
    for (const t of e.tasks) {
      out.push(`      ${LABEL[t.state] ?? t.state}  ${t.task_id} ${t.title}`);
      if (t.next_step && ['now', 'open', 'park'].includes(t.state)) {
        const why = t.state === 'park' ? (t.resume_when ? ` (계기: ${t.resume_when})` : '') : (t.next_why ? ` (왜: ${t.next_why})` : '');
        out.push(`            다음: ${t.next_step}${why}`);
      }
    }
    if (e.unassigned) out.push(`      task 미정 ${e.unassigned}건`);
  }

  for (const [name, list] of [['Todo', v.todo], ['Backlog', v.backlog]]) {
    out.push('', `${name} ${list.length}`);
    for (const e of list) out.push(`  ${e.epic_id}  ${e.project} / ${e.title}  ${e.task_count} tasks`);
  }
  out.push('', `Done ${v.done.length}`);
  for (const e of v.done) {
    const pr = e.progress.done == null ? `${e.progress.total} tasks` : `${e.progress.done}/${e.progress.total}`;
    out.push(`  ${e.epic_id}  ${e.project} / ${e.title}  ${pr}`);
  }

  out.push('', `제안함 ${v.counts.proposals} · 덤프 칸 ${v.counts.dump} · 내려놓은 task ${v.counts.parked}`);
  return out.join('\n');
}

// ---- op ----
export const ops = {
  // return의 command를 붙이려면 이 머신의 local.db가 필요하다
  view: { local: true, run: (ctx) => buildView(ctx) },

  show: { local: true, run: (ctx) => buildView(ctx), text: showText },

  trail: {
    run(ctx, args) {
      const limit = args.limit === undefined ? 10 : Number(args.limit);
      if (!Number.isInteger(limit) || limit < 1) throw new KogumaError('invalid', '--limit은 1 이상의 정수입니다.');
      return { generated_at: ctx.now, trail: trailOf(ctx.db, limit) };
    },
    text: (r) => (r.trail.length ? r.trail.map((w) => trailLine(w, r.generated_at)).join('\n') : '전환 기록이 없습니다.'),
  },

  count: { run: (ctx) => countN(ctx), text: countText },

  where: {
    local: true,
    run(ctx, args) {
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
};
