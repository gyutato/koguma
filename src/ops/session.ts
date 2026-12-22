// hook의 판정과 작업 세션이 부르는 op. 규칙은 spec/koguma.yaml에 있다.
// 규칙은 명세(spec/koguma.yaml)에 있다. 여기서는 인자를 넘기고 결과의 모양을 만든다.
import type { DatabaseSync } from 'node:sqlite';
import { KogumaError, minutesBetween } from '../db.ts';
import {
  arrived, countN, fmtId, getTask, given, idText, placeInfo, returnInfo, sessionId, spec, verdictObject,
} from '../board.ts';
import type { ClosedTask } from '../board.ts';
import { EPIC_STATUSES, get, num, numOrNull, oneOf, sqlValues, switchRow, TASK_STATES, text, textOrNull } from '../narrow.ts';
import type { Args, Ctx, EpicRow, LocalCtx, Mirror, OpTable, PickBoard, VerdictObject } from '../types.ts';
import { epicInfo, lastBoardTask, proposalInfo, returnShape, switchInfo, taskInfo } from './read.ts';
import type { EpicInfo } from './read.ts';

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
  const sid = sessionId(args.session_id);
  const r = spec(ctx, 'hook_prompt', {
    sid, host: args.host ? String(args.host) : null, spawned: !!args.spawned,
    parent_id: sessionId(args.parent_session_id), sort: !!args.sort,
  });
  const verdict = text(r, 'verdict');
  if (verdict === 'skip') return verdictObject(ctx, sid, { verdict });
  if (verdict === 'unbound') return { ...verdictObject(ctx, sid, { verdict }), board: pickBoard(ctx.db) };
  return verdictObject(ctx, sid, arrived(ctx, sid, r));
}

/** session.bind의 결과. 연결했으면 판정 객체, 정리 대화나 일이 아닌 세션이면 {ok} */
export type BindResult =
  | { ok: true; kept?: true }
  | (VerdictObject & { proposal?: { id: string; text: string }; mirror?: Mirror });

const BIND_MODES = ['task', 'epic', 'off_board', 'unrelated', 'tidy'];

// ---- session.bind (계약 5.3, 7.3) ----
function bind(ctx: Ctx, args: Args): BindResult {
  const sid = sessionId(args.session);
  const modes = BIND_MODES.filter((k) => args[k] !== undefined);
  const mode = modes.length === 1 ? modes[0] : null;
  const r = spec(ctx, 'session_bind', {
    sid, n_modes: modes.length, mode,
    task: mode === 'task' ? idText(args.task) : null, epic: mode === 'epic' ? idText(args.epic) : null,
    by: args.by, propose: given(args.propose),
  });
  if (num(r, 'ok')) return num(r, 'kept') ? { ok: true, kept: true } : { ok: true };
  const out: VerdictObject & { proposal?: { id: string; text: string }; mirror?: Mirror } = verdictObject(ctx, sid, arrived(ctx, sid, r));
  const rid = numOrNull(r, 'proposal_id');
  if (rid) out.proposal = { id: fmtId('proposal', rid), text: text(r, 'text') };
  if (text(r, 'place') === 'off_board') out.mirror = mirror(ctx);
  return out;
}

// ---- 세션용 proposal.adopt (계약 5.3, FR-52) ----
function adoptOwn(ctx: Ctx, args: Args) {
  const sid = sessionId(args.session);
  const r = spec(ctx, 'proposal_adopt_session', {
    sid, proposal: idText(args._?.[0]),
    project: given(args.project), title: given(args.title), done_when: given(args.done_when), task_title: given(args.task_title),
  });
  const out = verdictObject(ctx, sid, arrived(ctx, sid, r));
  return { ...out, epic: epicInfo(ctx.db, num(r, 'epic_id')), task: taskInfo(ctx.db, getTask(ctx.db, num(r, 'task_id'))) };
}

// ---- 세션용 epic.done (FR-17) ----
function closeEpicBySession(ctx: Ctx, args: Args): { epic: EpicInfo; closed_tasks: ClosedTask[] } {
  const r = spec(ctx, 'epic_done_session', { sid: sessionId(args.session), epic: idText(args._?.[0]) });
  // task가 모두 닫혀 있을 때만 되므로 함께 닫히는 task는 없다
  return { epic: epicInfo(ctx.db, num(r, 'epic_id')), closed_tasks: [] };
}

// ---- op ----
export const ops = {
  'hook.prompt': { write: true, run: hookPrompt },

  'hook.stop': {
    write: true,
    run(ctx: Ctx, args: Args) {
      spec(ctx, 'hook_stop', { sid: String(args.session_id ?? '') });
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
      const r = spec(ctx, 'switch_reason', { sid: sessionId(args.session), source: args.source, reason: given(args._?.[0]) });
      return { switch: switchInfo(ctx.db, switchRow(ctx.db.prepare('SELECT * FROM switch WHERE id = ?').get(num(r, 'switch_id')))) };
    },
  },

  'task.next': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const r = spec(ctx, 'task_next', { sid: sessionId(args.session), next_step: given(args._?.[0]), next_why: given(args.why) });
      return { task: taskInfo(ctx.db, getTask(ctx.db, num(r, 'task_id'))) };
    },
  },

  'task.done': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const r = spec(ctx, 'task_done', { sid: sessionId(args.session) });
      return { task: taskInfo(ctx.db, getTask(ctx.db, num(r, 'task_id'))), epic_last: !!num(r, 'epic_last'), epic: epicInfo(ctx.db, num(r, 'epic_id')) };
    },
  },

  'task.park': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const r = spec(ctx, 'task_park', {
        sid: sessionId(args.session), next_step: given(args.next), next_why: given(args.why), resume_when: given(args.resume_when),
      });
      return { task: taskInfo(ctx.db, getTask(ctx.db, num(r, 'task_id'))) };
    },
  },

  'epic.done': {
    write: true,
    run: (ctx: Ctx, args: Args) => (args.session === undefined ? editFn('closeEpicByUser')(ctx, args) : closeEpicBySession(ctx, args)),
  },

  propose: {
    write: true,
    run(ctx: Ctx, args: Args) {
      const r = spec(ctx, 'propose', {
        text: given(args._?.[0]), sid: args.session === undefined ? null : String(args.session || ''),
        epic: idText(args.epic), kind: args.kind,
      });
      return { proposal: proposalInfo(ctx.db, num(r, 'id')), n: countN(ctx) };
    },
  },

  'proposal.adopt': {
    write: true,
    run: (ctx: Ctx, args: Args) => (args.session === undefined ? editFn('adoptProposal')(ctx, args) : adoptOwn(ctx, args)),
  },
} satisfies OpTable;
