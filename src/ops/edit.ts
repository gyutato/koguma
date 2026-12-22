// 편집용 op. 정리 대화와 사용자만 부른다(spec/koguma.yaml의 flows). 작업 세션용 skill은 이 명령들을 알려 주지 않는다.
// 규칙은 명세(spec/koguma.yaml)에 있다. 여기서는 인자를 넘기고 결과의 모양을 만든다.
import type { DatabaseSync } from 'node:sqlite';
import { KogumaError } from '../db.ts';
import * as B from '../board.ts';
import { num, numOrNull, projectRow, text, textOrNull } from '../narrow.ts';
import type { Row } from '../narrow.ts';
import type { Args, Ctx, EpicRow, OpTable, ProjectRow, ProposalRow, TaskRow } from '../types.ts';
import { epicInfo, proposalInfo, taskInfo } from './read.ts';
import type { EpicInfo } from './read.ts';

const { fmtId, given, idOrNull, idText, spec } = B;

// ---- 결과의 모양. task, 에픽, 제안은 세션용 op와 같은 모양(read.js)에 편집에 필요한 필드만 더한다 ----
function projectOut(p: ProjectRow) {
  return { project_id: fmtId('project', p.id), name: p.name, created_at: p.created_at, archived_at: p.archived_at };
}
const epicOut = (db: DatabaseSync, e: EpicRow) => ({ ...epicInfo(db, e.id), purpose: B.getEpic(db, e.id).purpose });
const taskOut = (db: DatabaseSync, t: TaskRow) => taskInfo(db, t);
const proposalOut = (db: DatabaseSync, r: ProposalRow) => ({ ...proposalInfo(db, r.id), state: r.state, adopted_ref: r.adopted_ref });

// ---- 도우미 ----
/** 결과에 넣을 행. 없으면 undefined이고, 없다는 오류는 명세가 낸다. */
const row = (db: DatabaseSync, table: string, id: number | null): Row | undefined => db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);

function closeOpenEpic(ctx: Ctx, args: Args, proc: 'epic_done' | 'epic_drop') {
  const closed_tasks = B.openTasks(ctx.db, idOrNull('epic', args._?.[0]));
  const r = spec(ctx, proc, { epic: idText(args._?.[0]) });
  return { epic: epicOut(ctx.db, B.getEpic(ctx.db, num(r, 'epic_id'))), closed_tasks };
}

function setTaskState(ctx: Ctx, args: Args) {
  const { db } = ctx;
  const r = spec(ctx, 'task_set', {
    task: idText(args._?.[0]), state: args.state, resume_when: given(args.resume_when), next_step: given(args.next), next_why: given(args.why),
  });
  const out: { task: ReturnType<typeof taskOut>; changed: boolean; epic_last?: boolean; epic?: EpicInfo } =
    { task: taskOut(db, B.getTask(db, num(r, 'task_id'))), changed: !!num(r, 'changed') };
  // 에픽의 마지막 task가 닫혔으면 정리 대화가 에픽도 끝났는지 묻는다(FR-17)
  if (args.state === 'done' || args.state === 'drop') Object.assign(out, { epic_last: !!num(r, 'epic_last'), epic: epicInfo(db, num(r, 'epic_id')) });
  return out;
}

// ---- 정리 대화의 채택과 에픽 닫기. op 이름이 세션용과 겹쳐 A1의 session.js가 등록하고 args.session이 없을 때 부른다 ----

/** 편집용 채택의 결과. epic은 --as epic이면 만든 에픽, 아니면 후보가 있던 에픽이다 */
export interface Adopted {
  proposal: ReturnType<typeof proposalOut>; task: ReturnType<typeof taskOut>;
  bound_session: { session_id: string; focus: boolean } | null; epic?: ReturnType<typeof epicOut>;
  epic_last?: boolean;
}

/** 기다리던 task 후보가 없어진 결과에 붙인다. 그 에픽에 열린 것이 없어졌으면 정리 대화가 에픽도 끝났는지 묻는다. */
function lastOf(db: DatabaseSync, epicId: number | null, last: boolean): { epic_last?: boolean; epic?: ReturnType<typeof epicOut> } {
  return epicId === null ? {} : { epic_last: last, epic: epicOut(db, B.getEpic(db, epicId)) };
}

/** 편집용 채택: --as epic --project P --done-when .. [--title ..] [--task-title ..] | --as task [--epic E] [--title ..] | --into T */
export function adoptProposal(ctx: Ctx, args: Args): Adopted {
  const { db } = ctx;
  const r = spec(ctx, 'proposal_adopt', {
    proposal: idText(args._?.[0]), into: idText(args.into), as: args.as,
    project: given(args.project), title: given(args.title), done_when: given(args.done_when), purpose: given(args.purpose),
    task_title: given(args.task_title), epic: idText(args.epic),
  });
  const bound = textOrNull(r, 'bound_sid'), epicId = numOrNull(r, 'epic_id');
  const out: Adopted = {
    proposal: proposalOut(db, B.getProposal(db, num(r, 'proposal_id'))), task: taskOut(db, B.getTask(db, num(r, 'task_id'))),
    bound_session: bound ? { session_id: bound, focus: !!num(r, 'bound_focus') } : null,
  };
  return epicId ? { ...out, epic: epicOut(db, B.getEpic(db, epicId)) } : { ...out, ...lastOf(db, numOrNull(r, 'from_epic'), !!num(r, 'epic_last')) };
}

/** 편집용 epic done E. 남은 task는 함께 버림으로 닫힌다(FR-18). */
export function closeEpicByUser(ctx: Ctx, args: Args) {
  return closeOpenEpic(ctx, args, 'epic_done');
}

// ---- op ----
const TEXT_SETTINGS = ['summary_model', 'theme'];

export const ops = {
  'project.add': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const r = spec(ctx, 'project_add', { name: given(args._?.[0]) });
      return { project: projectOut(projectRow(row(ctx.db, 'project', num(r, 'id')))) };
    },
  },

  'project.archive': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const r = spec(ctx, 'project_archive', { value: idText(args._?.[0]) });
      return { project: projectOut(projectRow(row(ctx.db, 'project', num(r, 'id')))) };
    },
  },

  'epic.add': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const r = spec(ctx, 'epic_add', {
        project: given(args.project), title: given(args.title), done_when: given(args.done_when), purpose: given(args.purpose), status: args.status,
      });
      return { epic: epicOut(ctx.db, B.getEpic(ctx.db, num(r, 'id'))) };
    },
  },

  'epic.edit': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const r = spec(ctx, 'epic_edit', {
        epic: idText(args._?.[0]), title: given(args.title), done_when: given(args.done_when), purpose: given(args.purpose),
        project: given(args.project),
      });
      return { epic: epicOut(ctx.db, B.getEpic(ctx.db, num(r, 'epic_id'))) };
    },
  },

  'epic.move': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const r = spec(ctx, 'epic_move', { epic: idText(args._?.[0]), status: args.status });
      return { epic: epicOut(ctx.db, B.getEpic(ctx.db, num(r, 'epic_id'))) };
    },
  },

  'epic.drop': { write: true, run: (ctx: Ctx, args: Args) => closeOpenEpic(ctx, args, 'epic_drop') },

  'epic.delete': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const { db } = ctx;
      // 지우기 전에 결과에 넣을 것을 읽어 둔다
      const id = idOrNull('epic', args._?.[0]);
      const e = row(db, 'epic', id);
      const tasks = db.prepare('SELECT id FROM task WHERE epic_id = ? ORDER BY pos').all(id).map((t) => fmtId('task', num(t, 'id')));
      spec(ctx, 'epic_delete', { epic: idText(args._?.[0]) });
      return { deleted: { epic_id: fmtId('epic', num(e, 'id')), title: text(e, 'title'), tasks } };
    },
  },

  'task.add': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const r = spec(ctx, 'task_add', { epic: idText(args.epic), title: given(args.title), next_step: given(args.next), next_why: given(args.why) });
      return { task: taskOut(ctx.db, B.getTask(ctx.db, num(r, 'id'))) };
    },
  },

  'task.edit': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const r = spec(ctx, 'task_edit', {
        task: idText(args._?.[0]), title: given(args.title), resume_when: given(args.resume_when),
        epic: idText(args.epic), next_step: given(args.next), next_why: given(args.why),
      });
      return { task: taskOut(ctx.db, B.getTask(ctx.db, num(r, 'task_id'))) };
    },
  },

  'task.set': { write: true, run: setTaskState },

  'task.delete': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const t = row(ctx.db, 'task', idOrNull('task', args._?.[0]));
      spec(ctx, 'task_delete', { task: idText(args._?.[0]) });
      return { deleted: { task_id: fmtId('task', num(t, 'id')), title: text(t, 'title') } };
    },
  },

  'proposal.dump': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const r = spec(ctx, 'proposal_dump', { proposal: idText(args._?.[0]) });
      const p = B.getProposal(ctx.db, num(r, 'proposal_id'));
      return { proposal: proposalOut(ctx.db, p), dump: { id: fmtId('dump', num(r, 'dump_id')), text: p.text }, ...lastOf(ctx.db, numOrNull(r, 'epic_id'), !!num(r, 'epic_last')) };
    },
  },

  'proposal.drop': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const r = spec(ctx, 'proposal_drop', { proposal: idText(args._?.[0]) });
      return { proposal: proposalOut(ctx.db, B.getProposal(ctx.db, num(r, 'proposal_id'))), ...lastOf(ctx.db, numOrNull(r, 'epic_id'), !!num(r, 'epic_last')) };
    },
  },

  'dump.add': {
    write: true,
    run(ctx: Ctx, args: Args) {
      // 쉼표로 나눈 약식 텍스트만 받는다(FR-09)
      // CLI는 언제나 _를 넘긴다. 없이 부르면 옛 코드처럼 TypeError로 끝난다
      const parts = args._!.join(' ').split(/[,，]/).map((s) => s.trim()).filter(Boolean);
      if (!parts.length) throw new KogumaError('invalid', '덤프할 것을 쉼표로 나눠 적어 주십시오.');
      const items = parts.map((part) => {
        const r = spec(ctx, 'dump_add', { text: part });
        return { id: fmtId('dump', num(r, 'id')), text: text(r, 'text') };
      });
      return { items, count: num(ctx.db.prepare('SELECT COUNT(*) c FROM dump_item').get(), 'c') };
    },
  },

  'dump.remove': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const d = row(ctx.db, 'dump_item', idOrNull('dump', args._?.[0]));
      const r = spec(ctx, 'dump_remove', { dump: idText(args._?.[0]) });
      return { removed: { id: fmtId('dump', num(r, 'dump_id')), text: text(d, 'text') } };
    },
  },

  'dump.propose': {
    write: true,
    run(ctx: Ctx, args: Args) {
      const r = spec(ctx, 'dump_propose', { dump: idText(args._?.[0]), text: (args._ ?? []).slice(1).join(' ') });
      return { proposal: proposalOut(ctx.db, B.getProposal(ctx.db, num(r, 'id'))), n: B.countN(ctx) };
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
      // 값을 수로 읽는 것까지가 여기의 일이다. 받아들일지는 명세가 정한다
      const n = value === undefined || String(value).trim() === '' || !Number.isFinite(Number(value)) ? null : Number(value);
      const r = spec(ctx, 'settings_set', { key, raw: String(value ?? ''), num: n, num_text: n === null ? null : String(n) });
      return { key: String(key), value: num(r, 'is_text') ? text(r, 'value') : num(r, 'value') };
    },
  },

  // 저장소를 여는 것(db.js의 openBoard)이 schema와 설정의 첫 값을 넣는다. 이미 있으면 아무것도 하지 않는다
  init: {
    run(ctx: Ctx) {
      return { ok: true, schema_version: Number(text(ctx.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get(), 'value')) };
    },
  },
} satisfies OpTable;
