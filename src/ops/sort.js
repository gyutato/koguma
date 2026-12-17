// 정리 대화가 하나씩 보여 줄 차례(docs/contract.md 8절, 제안서 W5).
// 쌓인 것마다 유한한 선택지를 주고, 선택지에는 항상 "버린다"가 있다(불변 원칙, FR-42).
import * as B from '../board.js';
import { returnShape } from './read.js';

const { fmtId } = B;
const choices = (...list) => list.map(([label, run], i) => ({ key: i + 1, label, do: run }));

function taskItem(ctx, kind, t) {
  const at = B.placeInfo(ctx.db, 'task', null, t.id);
  return {
    kind, task_id: fmtId('task', t.id), project: at.project, epic: at.epic, epic_id: at.epic_id, title: t.title,
    next_step: t.next_step, next_why: t.next_why, return: returnShape(B.returnInfo(ctx, t.id)),
  };
}

function proposalItem(ctx, r) {
  const id = fmtId('proposal', r.id);
  const epic = r.epic_id ? B.getEpic(ctx.db, r.epic_id) : null;
  const at = epic ? B.placeInfo(ctx.db, 'unassigned', epic.id, null) : null;
  const list = [];
  if (r.kind === 'epic') {
    list.push(['채택한다(새 에픽)', `proposal adopt ${id} --as epic --project <프로젝트> --done-when <끝의 조건>`]);
  } else {
    // 닫힌 에픽에는 task를 만들 수 없으므로 에픽을 새로 고르게 한다
    const target = epic && !['done', 'dropped'].includes(epic.status) ? at.epic_id : '<에픽>';
    list.push(['채택한다(새 task)', `proposal adopt ${id} --as task --epic ${target}`]);
    list.push(['기존 task에 넣는다', `proposal adopt ${id} --into <task>`]);
  }
  // 덤프에서 떼어 낸 제안은 원래 덤프 항목이 남아 있으므로 다시 덤프로 보내지 않는다
  if (r.source !== 'dump') list.push(['덤프 칸으로 보낸다', `proposal dump ${id}`]);
  list.push(['버린다', `proposal drop ${id}`]);
  return {
    kind: 'proposal', id, text: r.text, proposal_kind: r.kind, source: r.source,
    epic: at?.epic ?? null, epic_id: at?.epic_id ?? null, project: at?.project ?? null, created_at: r.created_at,
    choices: choices(...list),
  };
}

export const ops = {
  'sort.queue': {
    // return.command(돌아가는 명령)에 이 머신의 local.db가 필요하다
    local: true,
    run(ctx) {
      const { db } = ctx;
      const items = [];
      for (const t of db.prepare("SELECT * FROM task WHERE state = 'open' ORDER BY left_at, id").all()) {
        const id = fmtId('task', t.id);
        items.push({
          ...taskItem(ctx, 'open_task', t), left_at: t.left_at,
          choices: choices(
            ['이어서 한다', null],
            ['내려놓는다', `task set ${id} --state park --resume-when <다시 올 계기>`],
            ['완료', `task set ${id} --state done`],
            ['버린다', `task set ${id} --state drop`]),
        });
      }
      for (const r of db.prepare("SELECT * FROM proposal WHERE state = 'pending' ORDER BY created_at, id").all()) {
        items.push(proposalItem(ctx, r));
      }
      const stale = db.prepare("SELECT * FROM task WHERE state = 'park' AND parked_at IS NOT NULL AND parked_at <= ? ORDER BY parked_at, id").all(B.staleBefore(ctx));
      for (const t of stale) {
        const id = fmtId('task', t.id);
        items.push({
          ...taskItem(ctx, 'stale_park', t), parked_at: t.parked_at, resume_when: t.resume_when,
          choices: choices(
            ['이어서 한다', null],
            ['계속 내려놓는다', `task set ${id} --state park --resume-when <다시 올 계기>`],
            ['완료', `task set ${id} --state done`],
            ['버린다', `task set ${id} --state drop`]),
        });
      }
      return { n: B.countN(ctx), items, tail: [] };
    },
  },
};
