// hook의 판정과 작업 세션이 부르는 op. 기준: docs/contract.md 5.2절, 5.3절, 7절.
// 도착 처리는 board.js의 arrive, 에픽과 task 만들기는 createEpic, createTask로만 한다.
import type { DatabaseSync } from 'node:sqlite';
import { KogumaError, minutesBetween } from '../db.ts';
import {
  arrive, clean, closeEpic, countN, createEpic, createTask, epicAllClosed, fmtId, getEpic, getProposal, getSession, getTask,
  parseId, placeInfo, returnInfo, setNext, setting, touchTaskSession, unbindSessionsOfTask, verdictObject,
} from '../board.ts';
import {
  EPIC_STATUSES, get, isIn, maybe, num, oneOf, PROPOSAL_KINDS, REASON_SOURCES, sessionRow, sqlValues, switchRow, TASK_STATES, text,
  textOrNull,
} from '../narrow.ts';
import type {
  Args, Ctx, EpicRow, LocalCtx, Mirror, OpTable, PickBoard, PlaceKind, ProposalKind, ProposalSource, TaskRow, VerdictObject,
} from '../types.ts';
import { epicInfo, lastBoardTask, proposalInfo, returnShape, switchInfo, taskInfo } from './read.ts';

// proposal.adopt와 epic.done은 편집용과 이름이 같아 여기서 등록하고, --session이 없으면 edit.js(A2)로 넘긴다.
const edit = await import('./edit.ts').catch((e: unknown) => {
  if (get(e, 'code') === 'ERR_MODULE_NOT_FOUND') return null;
  throw e;
});

type EditFns = Pick<typeof import('./edit.ts'), 'closeEpicByUser' | 'adoptProposal'>;
function editFn<K extends keyof EditFns>(name: K): EditFns[K] {
  if (!edit?.[name]) throw new KogumaError('invalid', '편집용 명령이 아직 준비되지 않았습니다.');
  return edit[name];
}

/** 세션이 연결된 task. task 미정, 보드 밖, 미연결이면 not_bound. */
function boundTask(db: DatabaseSync, sessionId: unknown): TaskRow {
  const s = getSession(db, sessionId);
  if (s.place !== 'task') throw new KogumaError('not_bound', '이 세션은 task에 연결되어 있지 않습니다.');
  return getTask(db, s.task_id);
}

function insertProposal(
  ctx: Ctx,
  { text, kind, epic_id = null, source, session_id = null }: { text: string; kind: ProposalKind; epic_id?: number | null; source: ProposalSource; session_id?: string | null },
): number {
  const r = ctx.db.prepare('INSERT INTO proposal (text, kind, epic_id, source, session_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(text, kind, epic_id, source, session_id, ctx.now);
  return Number(r.lastInsertRowid);
}

/**
 * verdict unbound일 때 agent가 task를 고를 재료. 닫힌 task와 버린 에픽은 뺀다.
 * Done 에픽은 다시 열 수 있으므로 넣되 task는 비운다.
 */
function pickBoard(db: DatabaseSync): PickBoard {
  const epics = db.prepare(`SELECT e.id, e.title, e.done_when, e.status, p.name AS project FROM epic e JOIN project p ON p.id = e.project_id
    WHERE e.status <> 'dropped' AND p.archived_at IS NULL ORDER BY p.id, e.pos, e.id`).all()
    .map((r) => ({ id: num(r, 'id'), title: text(r, 'title'), done_when: text(r, 'done_when'), status: oneOf(r, 'status', EPIC_STATUSES), project: text(r, 'project') }));
  const open = db.prepare("SELECT id, title, state FROM task WHERE epic_id = ? AND state NOT IN ('done','drop') ORDER BY pos, id");
  const tasks = (e: Pick<EpicRow, 'id' | 'status'>) => (e.status === 'done' ? [] : open.all(e.id).map((t) => ({ task_id: fmtId('task', num(t, 'id')), title: text(t, 'title'), state: oneOf(t, 'state', TASK_STATES) })));
  const order: string[] = ['todo', 'backlog', 'done'];
  return {
    doing: epics.filter((e) => e.status === 'doing')
      .map((e) => ({ epic_id: fmtId('epic', e.id), project: e.project, title: e.title, done_when: e.done_when, tasks: tasks(e) })),
    other: epics.filter((e) => e.status !== 'doing').sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status))
      .map((e) => ({ epic_id: fmtId('epic', e.id), project: e.project, title: e.title, status: e.status, tasks: tasks(e) })),
  };
}

/** 보드 밖의 거울(계약 7.4). 도착 처리 뒤에 부른다. */
function mirror(ctx: Ctx): Mirror {
  const { db } = ctx;
  const t = lastBoardTask(db);
  let last = null;
  if (t) {
    const p = placeInfo(db, 'task', t.epic_id, t.id);
    // 사용자가 그 task에 마지막으로 입력한 때. 떠난 시각(left_at)은 방금이라 "몇 분 전에 열어 둔 채"가 되지 않는다.
    const lastAt = textOrNull(db.prepare(`SELECT MAX(ts.last_at) at FROM task_session ts JOIN session s ON s.id = ts.session_id
      WHERE ts.task_id = ? AND s.kind = 'user'`).get(t.id), 'at');
    last = {
      task_id: p.task_id, project: p.project, epic: p.epic, task: p.task,
      minutes_ago: lastAt ? minutesBetween(lastAt, ctx.now) : null, next_step: t.next_step,
      // 이 op는 원본 쪽에서 돌아 이 머신의 폴더를 모르므로 command는 늘 null이다. agent가 where로 얻는다
      return: returnShape(returnInfo(ctx, t.id)),
    };
  }
  const n = countN(ctx);
  return {
    last_board_task: last,
    doing_epics: num(db.prepare("SELECT COUNT(*) c FROM epic WHERE status = 'doing'").get(), 'c'),
    open_tasks: n.open, n_total: n.total,
  };
}

// ---- hook.prompt (계약 7.1) ----
function hookPrompt(ctx: Ctx, args: Args): VerdictObject {
  const { db } = ctx;
  if (!args.session_id) throw new KogumaError('invalid', 'session_id가 필요합니다.');
  const sid = String(args.session_id);

  // 1. 세션 행
  if (!db.prepare('SELECT 1 FROM session WHERE id = ?').get(sid)) {
    const host = args.host || ctx.host;
    if (args.spawned) {
      // 띄운 세션은 부모의 연결을 물려받는다. 부모를 모르면 kind만 표시한다.
      const parent = args.parent_session_id ? maybe(db.prepare('SELECT * FROM session WHERE id = ?').get(String(args.parent_session_id)), sessionRow) : null;
      db.prepare(`INSERT INTO session (id, host, kind, parent_session_id, place, epic_id, task_id, created_at)
        VALUES (?, ?, 'spawned', ?, ?, ?, ?, ?)`)
        .run(...sqlValues(sid, host, args.parent_session_id ? String(args.parent_session_id) : null,
          parent?.place ?? 'unbound', parent?.epic_id ?? null, parent?.task_id ?? null, ctx.now));
      if (parent?.task_id) touchTaskSession(ctx, parent.task_id, sid);
    } else {
      db.prepare('INSERT INTO session (id, host, created_at) VALUES (?, ?, ?)').run(...sqlValues(sid, host, ctx.now));
    }
  }
  const s = getSession(db, sid);

  // 2. 전환을 만들지 않는 세션. FOCUS도 건드리지 않는다. 정리 대화를 여는 입력(args.sort)도 도착으로 치지 않는다
  if (s.kind !== 'user' || args.sort) {
    db.prepare('UPDATE session SET last_input_at = ?, responding = 1 WHERE id = ?').run(ctx.now, sid);
    return verdictObject(ctx, sid, { verdict: 'skip' });
  }

  // 3. 긴 공백. 이 세션의 이번 입력을 적기 전에 본다.
  const L = textOrNull(db.prepare("SELECT MAX(last_input_at) l FROM session WHERE kind = 'user'").get(), 'l');
  const started = !!L && new Date(ctx.now).getTime() - new Date(L).getTime() > (setting(db, 'idle_gap_hours') ?? 6) * 3600000;
  if (started) db.prepare("UPDATE task SET state = 'open', left_at = ? WHERE state = 'now'").run(L);

  // 4.
  db.prepare('UPDATE session SET last_input_at = ?, responding = 1 WHERE id = ?').run(ctx.now, sid);

  // 5. 아직 연결하지 않은 세션. "새로 시작"은 bind 때 기록한다.
  if (s.place === 'unbound') {
    if (started) db.prepare('UPDATE session SET pending_start = 1 WHERE id = ?').run(sid);
    return { ...verdictObject(ctx, sid, { verdict: 'unbound' }), board: pickBoard(db) };
  }

  // 6. 연결된 세션. 같은 곳인지, 어떤 전환인지는 arrive가 가린다.
  return verdictObject(ctx, sid, arrive(ctx, getSession(db, sid), { started }));
}

/** session.bind의 결과. 연결했으면 판정 객체, 정리 대화나 일이 아닌 세션이면 {ok} */
export type BindResult =
  | { ok: true; kept?: true }
  | (VerdictObject & { proposal?: { id: string; text: string }; mirror?: Mirror });

const BIND_MODES = ['task', 'epic', 'off_board', 'unrelated', 'tidy'];

// ---- session.bind (계약 5.3, 7.3) ----
function bind(ctx: Ctx, args: Args): BindResult {
  const { db } = ctx;
  const s = getSession(db, args.session);
  const modes = BIND_MODES.filter((k) => args[k] !== undefined);
  const mode = modes[0];
  if (modes.length !== 1 || mode === undefined) throw new KogumaError('invalid', '--task, --epic, --off-board, --unrelated, --tidy 가운데 하나만 줍니다.');

  if (mode === 'unrelated' || mode === 'tidy') {
    // 작업 세션(지금 연결되어 있거나 task를 작업한 적이 있는 세션)에서 정리 대화를 열면 그 세션을 그대로 둔다. 바꾸면 그 뒤의 작업이 기록에서 빠진다
    if (mode === 'tidy' && s.kind === 'user' && (s.place !== 'unbound' || db.prepare('SELECT 1 FROM task_session WHERE session_id = ?').get(s.id))) return { ok: true, kept: true };
    // 전환을 만들지 않는 세션이 된다. 남은 연결은 풀어 "일하는 중인 세션"으로 세지 않게 한다.
    db.prepare("UPDATE session SET kind = ?, place = 'unbound', epic_id = NULL, task_id = NULL, bound_by = NULL WHERE id = ?").run(mode, s.id);
    return { ok: true };
  }
  if (s.kind === 'spawned') throw new KogumaError('not_allowed', '띄운 세션은 띄운 쪽의 연결을 물려받으므로 따로 연결하지 않습니다.');

  const by = args.by ?? 'inferred';
  if (!isIn(['inferred', 'asked'], by)) throw new KogumaError('invalid', '--by는 inferred 또는 asked입니다.');

  let place: PlaceKind, epicId = null, taskId = null, text = null;
  if (mode === 'task') {
    const t = getTask(db, parseId('task', args.task));
    if (t.state === 'drop') throw new KogumaError('not_allowed', '버린 task에는 연결하지 않습니다. 정리 대화에서 되살린 뒤 연결합니다.');
    place = 'task'; epicId = t.epic_id; taskId = t.id;
  } else if (mode === 'epic') {
    const e = getEpic(db, parseId('epic', args.epic));
    if (e.status === 'dropped') throw new KogumaError('not_allowed', '버린 에픽에는 연결하지 않습니다.');
    text = clean('text', args.propose, { required: true, label: '작업 한 줄(--propose)' });
    place = 'unassigned'; epicId = e.id;
  } else {
    text = clean('text', args.propose, { required: true, label: '새 일 한 줄(--propose)' });
    place = 'off_board';
  }

  db.prepare("UPDATE session SET kind = 'user', place = ?, epic_id = ?, task_id = ?, bound_by = ? WHERE id = ?")
    .run(place, epicId, taskId, by, s.id);
  // text는 task 미정과 보드 밖에서만 있다
  const rid = text && place !== 'task' && insertProposal(ctx, {
    text, kind: place === 'unassigned' ? 'task' : 'epic', epic_id: epicId,
    source: place, session_id: s.id,
  });

  const out: VerdictObject & { proposal?: { id: string; text: string }; mirror?: Mirror } = verdictObject(ctx, s.id, arrive(ctx, getSession(db, s.id)));
  if (rid && text) out.proposal = { id: fmtId('proposal', rid), text };   // rid가 있으면 text도 있다
  if (place === 'off_board') out.mirror = mirror(ctx);
  return out;
}

// ---- 세션용 proposal.adopt (계약 5.3, FR-52) ----
function adoptOwn(ctx: Ctx, args: Args) {
  const { db } = ctx;
  const s = getSession(db, args.session);
  const r = getProposal(db, parseId('proposal', args._?.[0]));
  if (r.session_id !== s.id) throw new KogumaError('not_allowed', '세션은 자기가 낸 제안만 채택할 수 있습니다.');
  if (r.state !== 'pending') throw new KogumaError('not_allowed', `제안 ${fmtId('proposal', r.id)}은(는) 이미 결정되었습니다 (${r.state}).`);

  let epic, task;
  if (r.kind === 'epic') {
    epic = createEpic(ctx, { project: args.project, title: args.title ?? r.text, done_when: args.done_when });
    task = createTask(ctx, { epic_id: epic.id, title: args.task_title ?? epic.title });
  } else {
    epic = getEpic(db, r.epic_id);
    task = createTask(ctx, { epic_id: epic.id, title: args.title ?? r.text });
  }
  db.prepare("UPDATE proposal SET state = 'adopted', adopted_ref = ?, closed_at = ? WHERE id = ?")
    .run(r.kind === 'epic' ? fmtId('epic', epic.id) : fmtId('task', task.id), ctx.now, r.id);

  // 보드 밖이나 task 미정이던 이 세션의 자리가 그대로 task가 된 것이므로 전환이 아니다.
  // FOCUS를 먼저 옮겨 두면 arrive가 같은 곳으로 보고 전환도 사유 질문도 만들지 않는다.
  db.prepare("UPDATE focus SET kind = 'task', epic_id = ?, task_id = ? WHERE id = 1 AND session_id = ? AND kind = ? AND kind IN ('off_board','unassigned')")
    .run(epic.id, task.id, s.id, s.place);
  db.prepare("UPDATE session SET kind = 'user', place = 'task', epic_id = ?, task_id = ?, bound_by = 'asked' WHERE id = ?")
    .run(epic.id, task.id, s.id);

  const out = verdictObject(ctx, s.id, arrive(ctx, getSession(db, s.id)));
  return { ...out, epic: epicInfo(db, epic.id), task: taskInfo(db, getTask(db, task.id)) };
}

// ---- 세션용 epic.done (FR-17) ----
function closeEpicBySession(ctx: Ctx, args: Args) {
  const { db } = ctx;
  const s = getSession(db, args.session);
  // task.done이 연결을 풀므로, 연결이 없으면 이 세션이 마지막으로 작업한 task의 에픽을 본다
  const taskId = s.place === 'task' ? s.task_id
    : maybe(db.prepare('SELECT task_id FROM task_session WHERE session_id = ? ORDER BY last_at DESC LIMIT 1').get(s.id), (r) => num(r, 'task_id'));
  if (!taskId) throw new KogumaError('not_bound', '이 세션이 작업한 task가 없습니다.');
  const t = getTask(db, taskId);
  // 세션은 task를 버리지 못한다(권한 표). 남은 task를 함께 버리게 되는 닫기는 정리 대화에서 한다.
  if (!epicAllClosed(db, t.epic_id)) {
    throw new KogumaError('not_allowed', '다 쪼갠 에픽의 task가 모두 닫혔을 때만 세션이 에픽을 끝냅니다.');
  }
  const r = closeEpic(ctx, t.epic_id, 'done');
  return { epic: epicInfo(db, r.epic.id), closed_tasks: r.closed_tasks };
}

// ---- op ----
export const ops = {
  'hook.prompt': { write: true, run: hookPrompt },

  'hook.stop': {
    write: true,
    run(ctx: Ctx, args: Args) {
      ctx.db.prepare('UPDATE session SET responding = 0, last_response_at = ? WHERE id = ?').run(ctx.now, String(args.session_id ?? ''));
      return { ok: true };
    },
  },

  // cwd와 transcript_path는 이 머신의 local.db에만 둔다(NFR-20, Q-25)
  'local.session': {
    local: true,
    run(ctx: LocalCtx, args: Args) {
      if (!args.session_id) throw new KogumaError('invalid', 'session_id가 필요합니다.');
      ctx.local.prepare(`INSERT INTO session_local (session_id, cwd, transcript_path, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET cwd = COALESCE(excluded.cwd, cwd),
          transcript_path = COALESCE(excluded.transcript_path, transcript_path), updated_at = excluded.updated_at`)
        .run(...sqlValues(String(args.session_id), args.cwd ?? null, args.transcript_path ?? null, ctx.now));
      return { ok: true };
    },
  },

  'session.bind': { write: true, run: bind },

  'switch.reason': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const { db } = ctx;
      const s = getSession(db, args.session);
      const source = args.source ?? 'inferred';
      if (!isIn(REASON_SOURCES, source)) throw new KogumaError('invalid', '--source는 inferred, asked, none 가운데 하나입니다.');
      const reason = source === 'none' ? null : clean('reason', args._?.[0], { required: true, label: '사유' });
      // 이 세션에 마지막으로 도착한 기록이 사유를 기다리는 전환일 때만 붙인다. 더 오래된 것에 잘못 붙이지 않기 위해서다.
      const w = maybe(db.prepare('SELECT * FROM switch WHERE to_session_id = ? ORDER BY id DESC LIMIT 1').get(s.id), switchRow);
      if (!w || w.kind !== 'switch' || w.reason_source) throw new KogumaError('not_found', '이 세션에 사유를 붙일 전환이 없습니다.');
      db.prepare('UPDATE switch SET reason = ?, reason_source = ? WHERE id = ?').run(reason, source, w.id);
      return { switch: switchInfo(db, switchRow(db.prepare('SELECT * FROM switch WHERE id = ?').get(w.id))) };
    },
  },

  'task.next': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const t = boundTask(ctx.db, args.session);
      return { task: taskInfo(ctx.db, setNext(ctx, t.id, args._?.[0], args.why)) };
    },
  },

  'task.done': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const { db } = ctx;
      const t = boundTask(db, args.session);
      db.prepare("UPDATE task SET state = 'done', closed_at = ? WHERE id = ?").run(ctx.now, t.id);
      // 끝내거나 내려놓으면 연결을 풀고 FOCUS도 지운다(계약 변경 기록 "T3a 보고 반영").
      // 연결이 남으면 이 세션의 다음 입력이 그 task를 말없이 다시 연다.
      unbindSessionsOfTask(db, t.id);
      return { task: taskInfo(db, getTask(db, t.id)), epic_last: epicAllClosed(db, t.epic_id), epic: epicInfo(db, t.epic_id) };
    },
  },

  'task.park': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const { db } = ctx;
      const t = boundTask(db, args.session);
      if (!['now', 'open', 'park'].includes(t.state)) throw new KogumaError('not_allowed', `${t.state}인 task는 내려놓지 않습니다.`);
      clean('next_step', args.next, { required: true, label: '다음 행동(--next)' });
      const resume = clean('resume_when', args.resume_when, { required: true, label: '다시 올 계기(--resume-when)' });
      setNext(ctx, t.id, args.next, args.why);
      db.prepare("UPDATE task SET state = 'park', parked_at = ?, left_at = NULL, resume_when = ? WHERE id = ?").run(ctx.now, resume, t.id);
      unbindSessionsOfTask(db, t.id);   // task.done과 같은 이유
      return { task: taskInfo(db, getTask(db, t.id)) };
    },
  },

  'epic.done': {
    write: true,
    run: (ctx: Ctx, args: Args) => (args.session === undefined ? editFn('closeEpicByUser')(ctx, args) : closeEpicBySession(ctx, args)),
  },

  propose: {
    write: true,
    run(ctx: Ctx, args: Args) {
      const { db } = ctx;
      const text = clean('text', args._?.[0], { required: true, label: '제안' });
      const s = args.session === undefined ? null : getSession(db, args.session);
      const epicId = args.epic === undefined ? null : getEpic(db, parseId('epic', args.epic)).id;
      const kind = args.kind ?? (epicId ? 'task' : 'epic');
      if (!isIn(PROPOSAL_KINDS, kind)) throw new KogumaError('invalid', '--kind는 epic 또는 task입니다.');
      if (kind === 'task' && !epicId) throw new KogumaError('invalid', 'task 후보는 --epic으로 에픽을 알려 주십시오.');
      const id = insertProposal(ctx, {
        text, kind, epic_id: kind === 'task' ? epicId : null, source: s ? 'found' : 'user', session_id: s?.id ?? null,
      });
      return { proposal: proposalInfo(db, id), n: countN(ctx) };
    },
  },

  'proposal.adopt': {
    write: true,
    run: (ctx: Ctx, args: Args) => (args.session === undefined ? editFn('adoptProposal')(ctx, args) : adoptOwn(ctx, args)),
  },
} satisfies OpTable;
