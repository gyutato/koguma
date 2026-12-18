// 편집용 op. 정리 대화와 사용자만 부른다(docs/contract.md 5.4). 작업 세션용 skill은 이 명령들을 알려 주지 않는다.
// 에픽과 task를 만드는 것은 board.js의 createEpic, createTask, 에픽을 닫는 것은 closeEpic으로만 한다.
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { KogumaError } from '../db.ts';
import * as B from '../board.ts';
import { dumpRow, focusRow, isIn, maybe, num, projectRow, sessionRow, text, textOrNull, THEME_CHOICES } from '../narrow.ts';
import type { Args, Ctx, EpicRow, OpTable, ProjectRow, ProposalRow, ProposalState, TaskRow } from '../types.ts';
import { epicInfo, proposalInfo, taskInfo } from './read.ts';
import type { EpicInfo } from './read.ts';

const { fmtId, parseId, clean } = B;
const CLOSED = ['done', 'dropped'];

// ---- 결과의 모양. task, 에픽, 제안은 세션용 op와 같은 모양(read.js)에 편집에 필요한 필드만 더한다 ----
function projectOut(p: ProjectRow) {
  return { project_id: fmtId('project', p.id), name: p.name, created_at: p.created_at, archived_at: p.archived_at };
}
const epicOut = (db: DatabaseSync, e: EpicRow) => ({ ...epicInfo(db, e.id), purpose: B.getEpic(db, e.id).purpose });
const taskOut = (db: DatabaseSync, t: TaskRow) => taskInfo(db, t);
const proposalOut = (db: DatabaseSync, r: ProposalRow) => ({ ...proposalInfo(db, r.id), state: r.state, adopted_ref: r.adopted_ref });

// ---- 도우미 ----
function update(db: DatabaseSync, table: string, id: number, set: Record<string, SQLInputValue>): void {
  const keys = Object.keys(set);
  if (!keys.length) return;
  db.prepare(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...Object.values(set), id);
}

/** 이름이나 id(p3, 3)로 프로젝트를 찾는다. 사람은 이름을 기억하므로 이름을 먼저 본다. */
function findProject(db: DatabaseSync, value: unknown): ProjectRow {
  const s = String(value ?? '').trim();
  const p = maybe(db.prepare('SELECT * FROM project WHERE name = ?').get(s), projectRow) ??
    (/^p?\d+$/.test(s) ? maybe(db.prepare('SELECT * FROM project WHERE id = ?').get(parseId('project', s)), projectRow) : null);
  if (!p) throw new KogumaError('not_found', `프로젝트 ${s || '(빈 값)'}이(가) 없습니다.`);
  return p;
}

// 보관한 프로젝트에 에픽을 넣으면 화면에서 보이지 않는 에픽이 생긴다. 넣는 순간 보관을 푼다.
function unarchive(db: DatabaseSync, projectId: number): void {
  db.prepare('UPDATE project SET archived_at = NULL WHERE id = ? AND archived_at IS NOT NULL').run(projectId);
}

function pendingProposal(db: DatabaseSync, value: unknown): ProposalRow {
  const r = B.getProposal(db, parseId('proposal', value));
  if (r.state !== 'pending') throw new KogumaError('not_allowed', `제안 ${fmtId('proposal', r.id)}은(는) 이미 결정되었습니다 (${r.state}).`);
  return r;
}

function closeProposal(ctx: Ctx, r: ProposalRow, state: ProposalState, ref: string | null = null): ProposalRow {
  ctx.db.prepare('UPDATE proposal SET state = ?, adopted_ref = ?, closed_at = ? WHERE id = ?').run(state, ref, ctx.now, r.id);
  return B.getProposal(ctx.db, r.id);
}

/** 삭제: 행과 세션 목록을 지우고 연결된 세션을 푼다. 지운 것을 가리키던 기록도 남기지 않는다(제안서 "버림과 삭제"). */
function removeTask(db: DatabaseSync, taskId: number): void {
  B.unbindSessionsOfTask(db, taskId);
  db.prepare('DELETE FROM task_session WHERE task_id = ?').run(taskId);
  // 삭제는 기록을 남기지 않는다. 남기면 이름 없는 곳을 가리키는 전환이 된다
  db.prepare('DELETE FROM switch WHERE from_task_id = ? OR to_task_id = ?').run(taskId, taskId);
  db.prepare('UPDATE proposal SET adopted_ref = NULL WHERE adopted_ref = ?').run(fmtId('task', taskId));
  db.prepare('DELETE FROM task WHERE id = ?').run(taskId);
}

function closeOpenEpic(ctx: Ctx, args: Args, status: 'done' | 'dropped') {
  const e = B.getEpic(ctx.db, parseId('epic', args._?.[0]));
  if (CLOSED.includes(e.status)) throw new KogumaError('not_allowed', `에픽 ${fmtId('epic', e.id)}은(는) 이미 닫혔습니다 (${e.status}).`);
  const r = B.closeEpic(ctx, e.id, status);
  return { epic: epicOut(ctx.db, r.epic), closed_tasks: r.closed_tasks };
}

// ---- task.set: 제안서 "데이터 구조" 탭의 상태 전이 표. "없음"인 칸은 not_allowed, "그대로"는 바꾸지 않는다 ----
const TRANSITIONS: Record<string, Record<string, string>> = {
  done: { todo: 'done', now: 'done', open: 'done', park: 'done', done: 'keep', drop: '버린 task는 완료로 바꾸지 않습니다. 먼저 되살립니다(--state todo).' },
  park: {
    todo: '시작 전인 task는 손댄 적이 없으므로 내려놓지 않습니다.', now: 'park', open: 'park', park: 'park',
    done: '완료한 task는 내려놓지 않습니다.', drop: '버린 task는 내려놓지 않습니다.',
  },
  drop: { todo: 'drop', now: 'drop', open: 'drop', park: 'drop', done: '끝난 일은 버리지 않습니다.', drop: 'keep' },
  todo: {
    todo: '되살림은 버린 task만 됩니다.', now: '되살림은 버린 task만 됩니다.', open: '되살림은 버린 task만 됩니다.',
    park: '되살림은 버린 task만 됩니다.', done: '완료한 task는 되살리지 않습니다. 다시 여는 것은 세션 연결로 합니다.', drop: 'todo',
  },
};

function setTaskState(ctx: Ctx, args: Args) {
  const { db } = ctx;
  const t = B.getTask(db, parseId('task', args._?.[0]));
  const to = args.state;
  if (to === 'now' || to === 'open') throw new KogumaError('invalid', '하는 중과 하다 맒은 전환으로만 바뀝니다.');
  const rule = TRANSITIONS[String(to)]?.[t.state];
  if (!rule) throw new KogumaError('invalid', '--state는 done, drop, park, todo 중 하나입니다.');
  if (rule !== 'keep' && rule !== to) throw new KogumaError('not_allowed', rule);

  const resume = to === 'park' ? clean('resume_when', args.resume_when, { required: true, label: '다시 올 계기(--resume-when)' }) : null;
  if (to === 'todo' && CLOSED.includes(B.getEpic(db, t.epic_id).status)) {
    throw new KogumaError('not_allowed', '닫힌 에픽의 task는 되살리지 않습니다. 열린 에픽으로 옮긴 뒤(task edit --epic) 되살립니다.');
  }
  if (args.next !== undefined || args.why !== undefined) B.setNext(ctx, t.id, args.next ?? t.next_step, args.why);

  if ((to === 'done' || to === 'drop') && rule !== 'keep') {
    db.prepare('UPDATE task SET state = ?, closed_at = ? WHERE id = ?').run(to, ctx.now, t.id);
  } else if (to === 'park') {
    // "계속 내려놓는다"도 여기로 온다. 오래 내려놓음을 다시 센다
    db.prepare("UPDATE task SET state = 'park', resume_when = ?, parked_at = ?, left_at = NULL WHERE id = ?").run(resume, ctx.now, t.id);
  } else if (to === 'todo') {
    db.prepare("UPDATE task SET state = 'todo', closed_at = NULL, left_at = NULL, parked_at = NULL WHERE id = ?").run(t.id);
  }
  // 끝내거나 내려놓으면 연결을 푼다. 남겨 두면 그 세션의 다음 입력이 그 task를 말없이 다시 연다(계약 변경 기록, T3a 보고 반영)
  if (isIn(['done', 'drop', 'park'], to) && rule !== 'keep') B.unbindSessionsOfTask(db, t.id);
  const after = B.getTask(db, t.id);
  const out: { task: ReturnType<typeof taskOut>; changed: boolean; epic_last?: boolean; epic?: EpicInfo } = { task: taskOut(db, after), changed: rule !== 'keep' };
  // 다 쪼갠 에픽의 마지막 task가 닫혔으면 정리 대화가 에픽도 끝났는지 묻는다(FR-17)
  if (to === 'done' || to === 'drop') Object.assign(out, { epic_last: B.epicAllClosed(db, after.epic_id), epic: epicInfo(db, after.epic_id) });
  return out;
}

// ---- 정리 대화의 채택과 에픽 닫기. op 이름이 세션용과 겹쳐 A1의 session.js가 등록하고 args.session이 없을 때 부른다 ----

/**
 * 제안을 낸 세션이 아직 그 자리(보드 밖, 또는 같은 에픽의 task 미정)에 있으면 채택한 task에 연결한다(FR-16).
 * 그 세션이 있는 곳에 이름이 붙은 것이므로 전환은 기록하지 않는다. 연결한 세션이 없으면 null.
 */
function bindProposer(ctx: Ctx, r: ProposalRow, task: TaskRow): { session_id: string; focus: boolean } | null {
  const { db } = ctx;
  const s = r.session_id ? maybe(db.prepare('SELECT * FROM session WHERE id = ?').get(r.session_id), sessionRow) : null;
  const still = s?.kind === 'user' && s.place === r.source &&
    (r.source === 'off_board' || (r.source === 'unassigned' && s.epic_id === r.epic_id));
  if (!still) return null;
  const focus = maybe(db.prepare('SELECT * FROM focus WHERE id = 1').get(), focusRow);
  const here = !!focus && focus.session_id === s.id && focus.kind === s.place;
  db.prepare("UPDATE session SET place = 'task', epic_id = ?, task_id = ?, bound_by = 'user', bind_from_state = ? WHERE id = ?")
    .run(task.epic_id, task.id, task.state, s.id);
  if (here) {
    // 사용자가 지금 그 세션에 있다. 다음 입력이 같은 곳으로 판정되도록 FOCUS와 task를 도착한 상태로 맞춘다
    db.prepare("UPDATE focus SET kind = 'task', epic_id = ?, task_id = ? WHERE id = 1").run(task.epic_id, task.id);
    db.prepare("UPDATE task SET state = 'now', left_at = NULL, parked_at = NULL, closed_at = NULL WHERE id = ?").run(task.id);
    db.prepare("UPDATE epic SET status = 'doing', closed_at = NULL WHERE id = ? AND status <> 'doing'").run(task.epic_id);
    B.touchTaskSession(ctx, task.id, s.id);
  }
  return { session_id: s.id, focus: here };
}

function adopted(ctx: Ctx, r: ProposalRow, ref: string, task: TaskRow) {
  const bound_session = bindProposer(ctx, r, task);
  return {
    proposal: proposalOut(ctx.db, closeProposal(ctx, r, 'adopted', ref)),
    task: taskOut(ctx.db, B.getTask(ctx.db, task.id)), bound_session,
  };
}

/** 편집용 채택의 결과. --as epic이면 만든 에픽도 붙는다 */
export type Adopted = ReturnType<typeof adopted> & { epic?: ReturnType<typeof epicOut> };

/** 편집용 채택: --as epic --project P --done-when .. [--title ..] [--task-title ..] | --as task [--epic E] [--title ..] | --into T */
export function adoptProposal(ctx: Ctx, args: Args): Adopted {
  const { db } = ctx;
  const r = pendingProposal(db, args._?.[0]);
  if (args.into !== undefined) {
    const t = B.getTask(db, parseId('task', args.into));
    if (t.state === 'drop') throw new KogumaError('not_allowed', '버린 task에는 넣지 않습니다.');
    return adopted(ctx, r, fmtId('task', t.id), t);
  }
  if (args.as === 'epic') {
    const title = args.title ?? r.text;
    const e = B.createEpic(ctx, { project: args.project, title, done_when: args.done_when, purpose: args.purpose });
    unarchive(db, e.project_id);
    const t = B.createTask(ctx, { epic_id: e.id, title: args.task_title ?? title });
    const out = adopted(ctx, r, fmtId('epic', e.id), t);
    return { ...out, epic: epicOut(db, e) };   // 세션이 연결되면 에픽이 Doing이 되므로 연결한 뒤에 읽는다
  }
  if (args.as === 'task') {
    const epicId = args.epic !== undefined ? parseId('epic', args.epic) : r.epic_id;
    if (!epicId) throw new KogumaError('invalid', '어느 에픽의 task인지 --epic으로 알려 주십시오.');
    const t = B.createTask(ctx, { epic_id: epicId, title: args.title ?? r.text });
    return adopted(ctx, r, fmtId('task', t.id), t);
  }
  throw new KogumaError('invalid', '--as epic, --as task, --into 가운데 하나가 필요합니다.');
}

/** 편집용 epic done E. 남은 task는 함께 버림으로 닫힌다(FR-18). */
export function closeEpicByUser(ctx: Ctx, args: Args) {
  return closeOpenEpic(ctx, args, 'done');
}

// ---- op ----
const TEXT_SETTINGS = ['summary_model', 'theme'];

export const ops = {
  'project.add': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const name = clean('name', args._?.[0], { required: true, label: '프로젝트 이름' });
      const found = maybe(ctx.db.prepare('SELECT * FROM project WHERE name = ?').get(name), projectRow);
      if (found && !found.archived_at) throw new KogumaError('conflict', `프로젝트 ${name}은(는) 이미 있습니다.`);
      const p = B.ensureProject(ctx, name);
      unarchive(ctx.db, p.id);
      return { project: projectOut(findProject(ctx.db, name)) };
    },
  },

  'project.archive': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const p = findProject(ctx.db, args._?.[0]);
      // 닫히지 않은 에픽을 숨기면 N에는 세는데 화면에는 없는 자리가 생긴다(불변 원칙)
      const open = num(ctx.db.prepare("SELECT COUNT(*) c FROM epic WHERE project_id = ? AND status NOT IN ('done','dropped')").get(p.id), 'c');
      if (open) throw new KogumaError('not_allowed', `프로젝트 ${p.name}에 닫히지 않은 에픽이 ${open}개 있습니다. 끝내거나 버린 뒤 보관합니다.`);
      ctx.db.prepare('UPDATE project SET archived_at = COALESCE(archived_at, ?) WHERE id = ?').run(ctx.now, p.id);
      return { project: projectOut(findProject(ctx.db, p.name)) };
    },
  },

  'epic.add': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const status = args.status ?? 'todo';
      if (!isIn(['backlog', 'todo'], status)) throw new KogumaError('invalid', '--status는 backlog 또는 todo입니다.');
      const e = B.createEpic(ctx, { project: args.project, title: args.title, done_when: args.done_when, purpose: args.purpose, status });
      unarchive(ctx.db, e.project_id);
      return { epic: epicOut(ctx.db, e) };
    },
  },

  'epic.edit': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const { db } = ctx;
      const e = B.getEpic(db, parseId('epic', args._?.[0]));
      const set: Record<string, SQLInputValue> = {};
      if (args.title !== undefined) set.title = clean('title', args.title, { required: true, label: '에픽 제목' });
      if (args.done_when !== undefined) set.done_when = clean('done_when', args.done_when, { required: true, label: '끝의 조건' });
      if (args.purpose !== undefined) set.purpose = clean('purpose', args.purpose);
      if (args.project !== undefined) {
        const p = B.ensureProject(ctx, args.project);
        unarchive(db, p.id);
        set.project_id = p.id;
      }
      if (args.split_done !== undefined) {
        if (!isIn(['yes', 'no'], args.split_done)) throw new KogumaError('invalid', '--split-done은 yes 또는 no입니다.');
        set.split_done = args.split_done === 'yes' ? 1 : 0;
      }
      update(db, 'epic', e.id, set);
      return { epic: epicOut(db, B.getEpic(db, e.id)) };
    },
  },

  'epic.move': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const e = B.getEpic(ctx.db, parseId('epic', args._?.[0]));
      const status = args.status;
      if (!isIn(['backlog', 'todo'], status)) throw new KogumaError('invalid', '--status는 backlog 또는 todo입니다. Doing과 Done은 손으로 바꾸지 않습니다.');
      if (!['backlog', 'todo'].includes(e.status)) throw new KogumaError('not_allowed', `${e.status}인 에픽은 옮기지 않습니다. Backlog와 Todo 사이만 옮깁니다.`);
      ctx.db.prepare('UPDATE epic SET status = ? WHERE id = ?').run(status, e.id);
      return { epic: epicOut(ctx.db, B.getEpic(ctx.db, e.id)) };
    },
  },

  'epic.drop': { write: true, run: (ctx: Ctx, args: Args) => closeOpenEpic(ctx, args, 'dropped') },

  'epic.delete': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const { db } = ctx;
      const e = B.getEpic(db, parseId('epic', args._?.[0]));
      const tasks = db.prepare('SELECT id FROM task WHERE epic_id = ? ORDER BY pos').all(e.id).map((t) => num(t, 'id'));
      for (const id of tasks) removeTask(db, id);
      db.prepare("UPDATE session SET place = 'unbound', epic_id = NULL, bound_by = NULL WHERE epic_id = ? AND place = 'unassigned' AND kind = 'user'").run(e.id);
      db.prepare('UPDATE session SET epic_id = NULL WHERE epic_id = ?').run(e.id);
      db.prepare('DELETE FROM focus WHERE epic_id = ?').run(e.id);
      db.prepare('DELETE FROM switch WHERE from_epic_id = ? OR to_epic_id = ?').run(e.id, e.id);
      // 이 에픽의 task 후보는 생각으로서는 남는다. 에픽만 떼어 제안함에 둔다
      db.prepare('UPDATE proposal SET epic_id = NULL WHERE epic_id = ?').run(e.id);
      db.prepare('UPDATE proposal SET adopted_ref = NULL WHERE adopted_ref = ?').run(fmtId('epic', e.id));
      db.prepare('DELETE FROM epic WHERE id = ?').run(e.id);
      return { deleted: { epic_id: fmtId('epic', e.id), title: e.title, tasks: tasks.map((id) => fmtId('task', id)) } };
    },
  },

  'task.add': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const t = B.createTask(ctx, { epic_id: parseId('epic', args.epic), title: args.title, next_step: args.next, next_why: args.why });
      return { task: taskOut(ctx.db, t) };
    },
  },

  'task.edit': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const { db } = ctx;
      const t = B.getTask(db, parseId('task', args._?.[0]));
      const set: Record<string, SQLInputValue> = {};
      if (args.title !== undefined) set.title = clean('title', args.title, { required: true, label: 'task 제목' });
      if (args.resume_when !== undefined) set.resume_when = clean('resume_when', args.resume_when, { label: '다시 올 계기' });
      if (args.epic !== undefined) {
        const e = B.getEpic(db, parseId('epic', args.epic));
        if (CLOSED.includes(e.status)) throw new KogumaError('not_allowed', '닫힌 에픽으로는 옮기지 않습니다.');
        if (e.id !== t.epic_id) {
          set.epic_id = e.id;
          set.pos = B.nextPos(db, 'task', 'epic_id', e.id);
          // 이동해도 상태와 연결은 그대로다. 세션과 FOCUS가 가리키는 에픽만 따라간다
          db.prepare('UPDATE session SET epic_id = ? WHERE task_id = ?').run(e.id, t.id);
          db.prepare('UPDATE focus SET epic_id = ? WHERE task_id = ?').run(e.id, t.id);
          const bound = num(db.prepare("SELECT COUNT(*) c FROM session WHERE task_id = ? AND place = 'task'").get(t.id), 'c');
          if (bound) db.prepare("UPDATE epic SET status = 'doing' WHERE id = ? AND status IN ('backlog','todo')").run(e.id);   // FR-17
        }
      }
      update(db, 'task', t.id, set);
      if (args.next !== undefined || args.why !== undefined) B.setNext(ctx, t.id, args.next ?? t.next_step, args.why);
      return { task: taskOut(db, B.getTask(db, t.id)) };
    },
  },

  'task.set': { write: true, run: setTaskState },

  'task.delete': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const t = B.getTask(ctx.db, parseId('task', args._?.[0]));
      removeTask(ctx.db, t.id);
      return { deleted: { task_id: fmtId('task', t.id), title: t.title } };
    },
  },

  'proposal.dump': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const r = pendingProposal(ctx.db, args._?.[0]);
      const d = ctx.db.prepare('INSERT INTO dump_item (text, created_at) VALUES (?, ?)').run(r.text, ctx.now);
      return { proposal: proposalOut(ctx.db, closeProposal(ctx, r, 'dumped')), dump: { id: fmtId('dump', Number(d.lastInsertRowid)), text: r.text } };
    },
  },

  'proposal.drop': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const r = pendingProposal(ctx.db, args._?.[0]);
      return { proposal: proposalOut(ctx.db, closeProposal(ctx, r, 'dropped')) };
    },
  },

  'dump.add': {
    write: true,
    run(ctx: Ctx, args: Args) {
      // 쉼표로 나눈 약식 텍스트만 받는다(FR-09)
      // CLI는 언제나 _를 넘긴다. 없이 부르면 옛 코드처럼 TypeError로 끝난다
      const parts = args._!.join(' ').split(/[,，]/).map((s) => s.trim()).filter(Boolean);
      if (!parts.length) throw new KogumaError('invalid', '덤프할 것을 쉼표로 나눠 적어 주십시오.');
      const texts = parts.map((s) => clean('text', s, { label: '덤프 항목' }));
      const items = texts.map((text) => {
        const r = ctx.db.prepare('INSERT INTO dump_item (text, created_at) VALUES (?, ?)').run(text, ctx.now);
        return { id: fmtId('dump', Number(r.lastInsertRowid)), text };
      });
      return { items, count: num(ctx.db.prepare('SELECT COUNT(*) c FROM dump_item').get(), 'c') };
    },
  },

  'dump.remove': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const id = parseId('dump', args._?.[0]);
      const d = maybe(ctx.db.prepare('SELECT * FROM dump_item WHERE id = ?').get(id), dumpRow);
      if (!d) throw new KogumaError('not_found', `덤프 항목 ${fmtId('dump', id)}이(가) 없습니다.`);
      ctx.db.prepare('DELETE FROM dump_item WHERE id = ?').run(id);
      return { removed: { id: fmtId('dump', id), text: d.text } };
    },
  },

  'dump.propose': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const id = parseId('dump', args._?.[0]);
      if (!ctx.db.prepare('SELECT id FROM dump_item WHERE id = ?').get(id)) throw new KogumaError('not_found', `덤프 항목 ${fmtId('dump', id)}이(가) 없습니다.`);
      // 덤프 항목은 끝이 없는 일이라 그대로 남고, 떼어 낸 끝이 있는 일 하나만 제안함에 간다
      // parseId가 지났으면 _가 있다
      const text = clean('text', args._!.slice(1).join(' '), { required: true, label: '끝이 있는 일 한 줄' });
      const r = ctx.db.prepare("INSERT INTO proposal (text, kind, source, created_at) VALUES (?, 'epic', 'dump', ?)").run(text, ctx.now);
      return { proposal: proposalOut(ctx.db, B.getProposal(ctx.db, Number(r.lastInsertRowid))), n: B.countN(ctx) };
    },
  },

  'settings.get': {
    run(ctx: Ctx) {
      const settings: Record<string, string | number | null> = {};
      for (const row of ctx.db.prepare('SELECT key, value FROM settings ORDER BY key').all().map((r) => ({ key: text(r, 'key'), value: textOrNull(r, 'value') }))) {
        settings[row.key] = TEXT_SETTINGS.includes(row.key) ? row.value : B.setting(ctx.db, row.key);
      }
      return { settings };
    },
  },

  'settings.set': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const [key, value] = args._ ?? [];
      const rows = ctx.db.prepare('SELECT key FROM settings ORDER BY key').all().map((r) => text(r, 'key'));
      // theme(보드 화면)은 schema에 첫 값의 행이 없다. 처음 정할 때 행을 만들고, 그 전에는 settings get에 없다
      const keys = [...new Set([...rows, 'theme'])].sort();
      if (!isIn(keys, key)) throw new KogumaError('invalid', `없는 설정입니다: ${key ?? '(빈 값)'}. 있는 것: ${keys.join(', ')}`);
      if (key === 'theme') {   // 보드 화면의 theme
        const v = String(value ?? '').trim();
        if (!isIn(THEME_CHOICES, v)) throw new KogumaError('invalid', `theme은 ${THEME_CHOICES.join(', ')} 가운데 하나입니다.`);
        ctx.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, v);
        return { key, value: v };
      }
      if (TEXT_SETTINGS.includes(key)) {   // 글자 값인 설정(요약에 쓰는 model 이름)
        const v = String(value ?? '').trim();
        if (!/^[A-Za-z0-9._-]{1,40}$/.test(v)) throw new KogumaError('invalid', `${key}은(는) model 이름입니다 (예: haiku, opus).`);
        ctx.db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(v, key);
        return { key, value: v };
      }
      const n = Number(value);
      if (value === undefined || String(value).trim() === '' || !Number.isFinite(n) || n < 0) throw new KogumaError('invalid', '설정 값은 0 이상의 수입니다.');
      ctx.db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(String(n), key);
      return { key, value: n };
    },
  },

  // 저장소를 여는 것(db.js의 openBoard)이 schema와 설정의 첫 값을 넣는다. 이미 있으면 아무것도 하지 않는다
  init: {
    run(ctx: Ctx) {
      return { ok: true, schema_version: Number(text(ctx.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get(), 'value')) };
    },
  },
} satisfies OpTable;
