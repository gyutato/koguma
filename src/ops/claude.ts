// Claude Code와의 연결에 [C]가 더하는 op. 기준: docs/contract.md 10절(10.4, 10.6).
// local.* 와 summary.targets는 이 머신의 local.db를 쓰므로 local: true다.
import type { DatabaseSync } from 'node:sqlite';
import { KogumaError } from '../db.ts';
import { fmtId, getSession, getTask, parseId, placeInfo, setNext, setting, touchTaskSession } from '../board.ts';
import { hookSessionRow, maybe, sessionRow, sqlValues, taskRow, text, textOrNull } from '../narrow.ts';
import type { Args, Ctx, LocalCtx, OpTable, SessionRow, TaskRow } from '../types.ts';
import { taskInfo } from './read.ts';

/**
 * [C]가 local.db에 두는 표. 원본에도 export에도 가지 않는다(NFR-20).
 * spawned가 null이면 아직 세션의 kind를 가리지 않았다는 뜻이다.
 * summarized_for: 이 세션의 어느 응답(last_response_at)까지 요약을 시도했는가. 실패해도 같은 응답을 다시 요약하지 않는다.
 */
function hookTable(local: DatabaseSync): DatabaseSync {
  local.exec(`CREATE TABLE IF NOT EXISTS hook_session (
    session_id TEXT PRIMARY KEY, pid INTEGER, spawned INTEGER, parent_session_id TEXT,
    board_sent INTEGER NOT NULL DEFAULT 0, last_message TEXT, summarized_for TEXT,
    end_reason TEXT, updated_at TEXT NOT NULL)`);
  return local;
}

const HOOK_FIELDS = ['pid', 'spawned', 'parent_session_id', 'board_sent', 'last_message', 'summarized_for', 'end_reason'];

/** 이 세션에서 일이 있었는데 다음 행동이 그보다 오래되었는가(10.4의 "이미 최신이면 아무것도 하지 않는다"). */
function stale(task: TaskRow, session: SessionRow): boolean {
  if (!task.next_updated_at) return true;
  return !!session.last_response_at && session.last_response_at > task.next_updated_at;
}

/** 그 task를 이 머신에서 마지막으로 작업한 사용자 세션. 다른 머신의 기록은 읽지 않는다(FR-60). */
function lastLocalSession(ctx: Ctx, taskId: number): SessionRow | null {
  return maybe(ctx.db.prepare(`SELECT s.* FROM task_session ts JOIN session s ON s.id = ts.session_id
    WHERE ts.task_id = ? AND s.kind = 'user' AND s.host = ? ORDER BY ts.last_at DESC LIMIT 1`).get(taskId, ctx.host), sessionRow) ?? null;
}

/** 요약할 task 하나(op summary.targets) */
export interface SummaryTarget {
  task_id: string; title: string; project: string | null; epic: string | null; next_step: string | null; next_why: string | null;
  session_id: string; last_response_at: string | null; last_message: string | null; transcript_path: string | null;
}

export const ops = {
  // /clear는 session id를 바꾼다. 같은 탭에서 이어 일하는 것이므로 이전 세션의 자리를 새 세션으로 옮긴다(10.6).
  'session.continue': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const { db } = ctx;
      if (!args.session_id || !args.previous_session_id) throw new KogumaError('invalid', 'session_id와 previous_session_id가 필요합니다.');
      const sid = String(args.session_id);
      const prev = maybe(db.prepare('SELECT * FROM session WHERE id = ?').get(String(args.previous_session_id)), sessionRow);
      if (!prev || prev.id === sid) return { ok: true, continued: false };
      const row = [prev.kind, prev.parent_session_id, prev.place, prev.epic_id, prev.task_id, prev.bound_by, prev.last_input_at];
      if (db.prepare('SELECT 1 FROM session WHERE id = ?').get(sid)) {
        db.prepare(`UPDATE session SET kind = ?, parent_session_id = ?, place = ?, epic_id = ?, task_id = ?, bound_by = ?,
          last_input_at = COALESCE(last_input_at, ?) WHERE id = ?`).run(...row, sid);
      } else {
        db.prepare(`INSERT INTO session (id, host, kind, parent_session_id, place, epic_id, task_id, bound_by, last_input_at, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(sid, prev.host, ...row, ctx.now);
      }
      db.prepare("UPDATE session SET place = 'unbound', epic_id = NULL, task_id = NULL, bound_by = NULL, responding = 0 WHERE id = ?").run(prev.id);
      db.prepare('UPDATE focus SET session_id = ? WHERE id = 1 AND session_id = ?').run(sid, prev.id);
      if (prev.task_id) touchTaskSession(ctx, prev.task_id, sid);
      const s = getSession(db, sid);
      return { ok: true, continued: true, session: { id: s.id, kind: s.kind, place: s.place, bound_by: s.bound_by } };
    },
  },

  // 하다 만 채 떠난 task의 다음 행동을 요약 process가 적는다. 사용자가 이미 돌아왔거나 더 새 기록이 있으면 적지 않는다.
  'task.autonext': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const { db } = ctx;
      const t = getTask(db, parseId('task', args.task));
      if (t.state !== 'open') return { updated: false, task: taskInfo(db, t) };
      const s = args.session_id ? maybe(db.prepare('SELECT * FROM session WHERE id = ?').get(String(args.session_id)), sessionRow) : lastLocalSession(ctx, t.id);
      if (s && !stale(t, s)) return { updated: false, task: taskInfo(db, t) };
      return { updated: true, task: taskInfo(db, setNext(ctx, t.id, args.next_step, args.next_why)) };
    },
  },

  // 요약할 task: 하다 맒인데 이 머신의 세션에 다음 행동보다 새 응답이 있는 것. Stop hook이 보고 요약 process를 띄운다.
  'summary.targets': {
    local: true,
    run(ctx: LocalCtx, args: Args) {
      const { db } = ctx;
      const local = hookTable(ctx.local);
      const tasks = (args.task === undefined
        ? db.prepare("SELECT * FROM task WHERE state = 'open' ORDER BY left_at DESC, id DESC").all()
        : db.prepare("SELECT * FROM task WHERE id = ? AND state = 'open'").all(parseId('task', args.task))).map(taskRow);
      const targets: SummaryTarget[] = [];
      for (const t of tasks) {
        const s = lastLocalSession(ctx, t.id);
        if (!s || !stale(t, s)) continue;
        // 그 세션이 다른 일로 옮겨 갔으면 마지막 응답은 그 다른 일의 것이다. 남의 응답으로 다음 행동을 쓰지 않는다.
        if (s.place !== 'unbound' && s.task_id !== t.id) continue;
        const hs = maybe(local.prepare('SELECT last_message, summarized_for FROM hook_session WHERE session_id = ?').get(s.id),
          (r) => ({ last_message: textOrNull(r, 'last_message'), summarized_for: textOrNull(r, 'summarized_for') }));
        if (hs?.summarized_for != null && hs.summarized_for >= (s.last_response_at ?? '')) continue;
        const path = maybe(local.prepare('SELECT transcript_path FROM session_local WHERE session_id = ?').get(s.id), (r) => textOrNull(r, 'transcript_path')) ?? null;
        if (!hs?.last_message && !path) continue;
        const p = placeInfo(db, 'task', t.epic_id, t.id);
        targets.push({
          task_id: fmtId('task', t.id), title: t.title, project: p.project, epic: p.epic, next_step: t.next_step, next_why: t.next_why,
          session_id: s.id, last_response_at: s.last_response_at, last_message: hs?.last_message ?? null, transcript_path: path,
        });
      }
      // settings.get은 숫자만 돌려주므로 글자 값인 summary_model은 여기서 직접 읽는다
      const model = maybe(db.prepare("SELECT value FROM settings WHERE key = 'summary_model'").get(), (r) => textOrNull(r, 'value')) || 'haiku';
      return { model, targets };
    },
  },

  // hook이 세션마다 이 머신에 적어 두는 것. 넘긴 필드만 고치고 행을 돌려준다(필드가 없으면 읽기만).
  'local.hook': {
    local: true,
    run(ctx: LocalCtx, args: Args) {
      const local = hookTable(ctx.local);
      if (!args.session_id) throw new KogumaError('invalid', 'session_id가 필요합니다.');
      const sid = String(args.session_id);
      const given = HOOK_FIELDS.filter((k) => args[k] !== undefined);
      if (given.length) {
        local.prepare(`INSERT INTO hook_session (session_id, ${given.join(', ')}, updated_at) VALUES (?, ${given.map(() => '?').join(', ')}, ?)
          ON CONFLICT(session_id) DO UPDATE SET ${given.map((k) => `${k} = excluded.${k}`).join(', ')}, updated_at = excluded.updated_at`)
          .run(...sqlValues(sid, ...given.map((k) => args[k]), ctx.now));
      }
      if (args.pid !== undefined) {
        // 세션이 시작될 때 오래된 행을 지운다. 이 표가 쌓이기만 하지 않게 한다(NFR-04)
        const days = setting(ctx.db, 'keep_days') ?? 30;
        local.prepare('DELETE FROM hook_session WHERE updated_at < ?').run(new Date(new Date(ctx.now).getTime() - days * 86400000).toISOString());
      }
      return maybe(local.prepare('SELECT * FROM hook_session WHERE session_id = ?').get(sid), hookSessionRow) ?? null;
    },
  },

  // /clear 직전의 세션: 같은 claude process(CLAUDE_PID)에서 방금 /clear로 끝난 세션.
  // SessionEnd(clear) 바로 뒤에 SessionStart(clear)가 오므로 몇 분 안의 것만 본다. 더 오래된 것은 pid가 다시 쓰인 남의 세션일 수 있다.
  'local.cleared': {
    local: true,
    run(ctx: LocalCtx, args: Args) {
      const local = hookTable(ctx.local);
      const since = new Date(new Date(ctx.now).getTime() - 5 * 60000).toISOString();
      const row = local.prepare(`SELECT session_id FROM hook_session WHERE pid = ? AND session_id <> ? AND end_reason = 'clear'
        AND updated_at >= ? ORDER BY updated_at DESC LIMIT 1`).get(Number(args.pid), String(args.session_id ?? ''), since);
      return { previous_session_id: maybe(row, (r) => text(r, 'session_id')) ?? null };
    },
  },
} satisfies OpTable;
