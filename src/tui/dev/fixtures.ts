// 화면을 시험하는 view 네 벌. 글은 모두 지어낸 것이다(사용자의 보드 내용이 아니다).
// 시간은 now에서 거꾸로 센다: 언제 띄워도 "12m", "2h"처럼 같은 모양으로 보인다.
import type { DoingEpic, DoingTask, LeftOpenTask, ProposalInfo, TrailItem, TrailPlace, View } from '../view.ts';

export const FIXTURES = ['typical', 'empty', 'many', 'nasty', 'progress'] as const;
export type FixtureName = (typeof FIXTURES)[number];

const T = (task_id: string, title: string, state: DoingTask['state'], extra: Partial<DoingTask> = {}): DoingTask =>
  ({ task_id, title, state, next_step: null, next_why: null, resume_when: null, ...extra });
const task = (project: string, t: string, epic = ''): TrailPlace => ({ kind: 'task', project, epic, epic_id: null, task: t, task_id: null, label: null, adopted: null });
const offBoard = (label: string): TrailPlace => ({ kind: 'off_board', project: null, epic: null, epic_id: null, task: null, task_id: null, label, adopted: null });
const ret = (dir: string, session: string) => ({ host: 'mac', here: true, session_id: session, command: `cd '/Users/someone/work/${dir}' && claude --resume ${session}` });

function base(now: Date): View {
  return {
    rev: 1, generated_at: now.toISOString(), host: 'mac',
    n: { total: 0, open: 0, proposals: 0, unassigned: 0, stale_park: 0 },
    now: null, last_board_task: null, projects: [], trail: [], left_open: [], doing: [], todo: [], backlog: [], done: [],
    proposals: [], dump: [], parked: [], counts: { proposals: 0, dump: 0, parked: 0, todo: 0, backlog: 0, done: 0 },
  };
}

/** n과 counts를 목록에서 다시 세고, projects를 전환 기록에서 모은다. */
function recount(v: View): View {
  const stale = v.parked.filter((p) => p.stale).length;
  const unassigned = v.proposals.filter((p) => p.source === 'unassigned').length;
  v.n = { total: v.left_open.length + v.proposals.length + stale, open: v.left_open.length, proposals: v.proposals.length, unassigned, stale_park: stale };
  v.projects = [...new Set(v.trail.flatMap((w) => w.to?.project ?? []))];
  v.counts = { proposals: v.proposals.length, dump: v.dump.length, parked: v.parked.length, todo: v.todo.length, backlog: v.backlog.length, done: v.done.length };
  return v;
}

function typical(now: Date): View {
  const m = (min: number) => new Date(now.getTime() - min * 60000).toISOString();
  const v = base(now);
  v.rev = 212;
  v.now = { ...task('ledger', '정산 대사 쿼리 고치기', '월말 정산 자동화'), epic_id: 'e1', task_id: 't1', session_id: 's-1', since: m(12) };
  v.trail = [
    { id: 's6', at: m(12), kind: 'switch', from: task('wiki', '용어집 초안'), to: task('ledger', '정산 대사 쿼리 고치기'), reason: '대사 실패 알림이 와서 먼저 보러 옴', reason_source: 'inferred' },
    { id: 's5', at: m(40), kind: 'return', from: offBoard('사진 정리 스크립트'), to: task('wiki', '용어집 초안'), reason: null, reason_source: null },
    { id: 's4', at: m(55), kind: 'switch', from: task('wiki', '용어집 초안'), to: offBoard('사진 정리 스크립트'), reason: null, reason_source: null },
    { id: 's3', at: m(80), kind: 'switch', from: task('garden', '물 주기 알림 설정'), to: task('wiki', '용어집 초안'), reason: null, reason_source: null },
    { id: 's2', at: m(130), kind: 'switch', from: task('ledger', '정산 대사 쿼리 고치기'), to: task('garden', '물 주기 알림 설정'), reason: '센서 값이 끊겼다는 메일', reason_source: 'asked' },
    { id: 's1', at: m(60 * 22), kind: 'start', from: null, to: task('ledger', '정산 대사 쿼리 고치기'), reason: null, reason_source: null },
  ];
  v.left_open = [
    { task_id: 't4', project: 'wiki', epic: '팀 위키 다시 쓰기', epic_id: 'e2', title: '용어집 초안', left_at: m(12),
      next_step: '자주 헷갈리는 용어 열 개를 골라 정의를 한 줄씩 적는다', next_why: '용어가 정해져야 나머지 문서의 말이 맞춰짐',
      return: ret('wiki', '5f0c2d7e-1111-4a2b-9c3d-000000000001') },
    { task_id: 't7', project: 'garden', epic: '화분 센서', epic_id: 'e3', title: '물 주기 알림 설정', left_at: m(130),
      next_step: '끊긴 센서의 배터리 전압 기록부터 본다', next_why: null, return: ret('garden', '8a1d0c55-2222-4b3c-8d4e-000000000002') },
  ];
  v.doing = [
    { epic_id: 'e1', project: 'ledger', title: '월말 정산 자동화', done_when: '월말 대사가 사람 손 없이 끝난다', progress: { done: 1, total: 4 }, unassigned: 0,
      tasks: [T('t0', '지금 정산 흐름 파악', 'done'), T('t1', '정산 대사 쿼리 고치기', 'now', { next_step: '어긋난 세 건의 거래 id로 조인 조건을 다시 본다' }),
        T('t2', '대사 결과 알림 (메일 대신 채널로, 실패만 모아서)', 'todo'), T('t3', '월말 배치 시간 옮기기', 'todo')] },
    { epic_id: 'e2', project: 'wiki', title: '팀 위키 다시 쓰기', done_when: '새로 온 사람이 위키만 보고 첫 주를 보낸다', progress: { done: 0, total: 1 }, unassigned: 1,
      tasks: [T('t4', '용어집 초안', 'open', { next_step: '자주 헷갈리는 용어 열 개를 골라 정의를 한 줄씩 적는다' })] },
    { epic_id: 'e3', project: 'garden', title: '화분 센서', done_when: '물이 모자라면 알림이 온다', progress: { done: 0, total: 2 }, unassigned: 0,
      tasks: [T('t7', '물 주기 알림 설정', 'open', { next_step: '끊긴 센서의 배터리 전압 기록부터 본다' }),
        T('t8', '센서 자리 옮기기', 'park', { next_step: '햇빛 드는 시간 재기', resume_when: '알림이 되고 나면' })] },
  ];
  v.todo = [{ epic_id: 'e5', project: 'blog', title: '연말 회고 글', task_count: 3 }, { epic_id: 'e6', project: 'home', title: '책장 정리', task_count: 0 }];
  v.backlog = [{ epic_id: 'e7', project: 'homelab', title: '백업 디스크 바꾸기', task_count: 0 }];
  v.done = [{ epic_id: 'e9', project: 'blog', title: '블로그 테마 바꾸기', progress: { done: null, total: 4 }, closed_at: m(60 * 30) }];
  v.proposals = [{ id: 'r1', text: '사진 정리 스크립트', kind: 'epic', source: 'off_board', epic: null, project: null, created_at: m(55) }];
  v.dump = [{ id: 'd1', text: '영수증 모으기' }, { id: 'd2', text: '자전거 바람 넣기' }, { id: 'd3', text: '타자 연습' }];
  v.parked = [{ task_id: 't8', project: 'garden', epic: '화분 센서', title: '센서 자리 옮기기', parked_at: m(60 * 5), stale: false, next_step: '햇빛 드는 시간 재기', resume_when: '알림이 되고 나면' }];
  return recount(v);
}

function empty(now: Date): View {
  return base(now);
}

const PROJECTS = ['ledger', 'wiki', 'garden', 'blog', 'home', 'homelab', 'kiosk', 'atlas'];
const WORDS = ['로그 모으는 경로 정리', '권한 표 다시 보기', '시험 데이터 만들기', '배포 스크립트 손보기', '문서 목차 잡기',
  '캐시 만료 규칙 정하기', '화면 배치 초안', '알림 문구 다듬기', '오류 응답 형식 맞추기', '오래된 branch 정리'];

function many(now: Date): View {
  const m = (min: number) => new Date(now.getTime() - min * 60000).toISOString();
  const v = typical(now);
  v.rev = 980;
  const states: DoingTask['state'][] = ['done', 'done', 'todo', 'open', 'todo', 'park', 'todo', 'todo'];
  let tid = 100;
  v.doing = PROJECTS.map((p, i): DoingEpic => {
    const tasks = Array.from({ length: 5 }, (_, k) => {
      const st: DoingTask['state'] = i === 0 && k === 2 ? 'now' : states[(i + k * 3) % states.length]!;
      const t = T(`t${tid++}`, WORDS[(i * 3 + k) % WORDS.length]!, st);
      if (st === 'open' || st === 'now' || st === 'park') t.next_step = '다음에 가장 먼저 할 행동을 한 줄로 적은 문장';
      if (st === 'park') t.resume_when = '앞의 task가 끝나면';
      return t;
    });
    return { epic_id: `e${i + 1}`, project: p, title: `${p} 손보기 ${i + 1}`, done_when: '끝났다고 말할 조건 한 줄',
      progress: { done: tasks.filter((t) => t.state === 'done').length, total: 5 }, unassigned: i === 1 ? 2 : 0, tasks };
  });
  const opens = v.doing.flatMap((e) => e.tasks.filter((t) => t.state === 'open').map((t) => ({ t, e }))).slice(0, 5);
  v.left_open = opens.map(({ t, e }, k): LeftOpenTask => ({
    task_id: t.task_id, project: e.project, epic: e.title, epic_id: e.epic_id, title: t.title, left_at: m(15 + k * 47),
    next_step: '다음에 가장 먼저 할 행동을 한 줄로 적은 문장', next_why: k === 0 ? '이 이유가 있어야 다시 왔을 때 판단할 수 있음' : null,
    return: ret(e.project, `sess-${k}`),
  }));
  const texts = ['사진 정리 스크립트', '오류 응답 형식 맞추기', '사내 위키 검색 손보기', '주간 회고 틀', '노트북 정리 스크립트', '새로 온 사람 안내 문서'];
  const sources: ProposalInfo['source'][] = ['off_board', 'unassigned', 'found', 'dump', 'user', 'off_board'];
  v.proposals = texts.map((text, k): ProposalInfo => ({ id: `r${k + 1}`, text, kind: k % 2 ? 'task' : 'epic', source: sources[k]!,
    epic: k % 2 ? 'wiki 손보기 2' : null, project: k % 2 ? 'wiki' : null, created_at: m(20 + k * 33) }));
  v.trail = Array.from({ length: 20 }, (_, k): TrailItem => ({
    id: `s${k}`, at: m(5 + k * 37), kind: k % 5 === 2 ? 'return' : 'switch',
    from: task(PROJECTS[(k + 1) % 8]!, WORDS[(k + 4) % 10]!), to: task(PROJECTS[k % 8]!, WORDS[k % 10]!),
    reason: k % 3 ? '넘어온 이유를 짧게 적은 한 줄' : null, reason_source: k % 3 ? 'inferred' : null,
  }));
  v.todo = PROJECTS.slice(0, 4).map((p, i) => ({ epic_id: `e${20 + i}`, project: p, title: `다음에 할 에픽 ${i + 1}`, task_count: i }));
  v.backlog = PROJECTS.slice(2, 5).map((p, i) => ({ epic_id: `e${30 + i}`, project: p, title: `언젠가 할 에픽 ${i + 1}`, task_count: 0 }));
  v.done = Array.from({ length: 10 }, (_, i) => ({ epic_id: `e${40 + i}`, project: PROJECTS[i % 8]!, title: `끝낸 에픽 ${i + 1}`, progress: { done: 3, total: 3 }, closed_at: m(60 * (30 + i)) }));
  v.parked = [
    ...v.doing.flatMap((e) => e.tasks.filter((t) => t.state === 'park').map((t) => ({ task_id: t.task_id, project: e.project, epic: e.title, title: t.title,
      parked_at: m(60 * 5), stale: false, next_step: t.next_step, resume_when: t.resume_when }))),
    { task_id: 't900', project: 'atlas', epic: '지도 타일 캐시', title: '타일 만료 규칙', parked_at: m(60 * 24 * 20), stale: true, next_step: '만료 기준을 하루로 둘지 정한다', resume_when: '트래픽 보고서가 나오면' },
  ];
  return recount(v);
}

// 폭과 제어문자가 까다로운 글
const NFD = '분해된한글제목'.normalize('NFD');
const ZWJ = '가족 👨‍👩‍👧‍👦 무지개 🏳️‍🌈 엄지 👍🏽 하트 ❤️';
const CTRL = '색 \u001b[31mRED\u001b[0m 링크 \u001b]8;;http://example.invalid\u0007여기\u001b]8;;\u0007 끝';
const LONG = '아주 긴 제목이 끝없이 이어지는 경우에 잘림이 폭을 정확히 지키는지 보는 줄 가나다라마바사아자차카타파하 '.repeat(3) + '⚡✅☕🍠';

function nasty(now: Date): View {
  const m = (min: number) => new Date(now.getTime() - min * 60000).toISOString();
  const v = typical(now);
  v.rev = 7;
  v.now = { ...task('🍠 고구마', `${NFD} ⚡`, ZWJ), epic_id: 'e1', task_id: 't1', session_id: 's', since: m(3) };
  v.left_open = [
    { task_id: 't4', project: '🍠 고구마', epic: ZWJ, epic_id: 'e1', title: `${NFD} ✅ ${CTRL}`, left_at: m(3),
      next_step: `줄바꿈\n둘째 줄\t탭 ${CTRL}`, next_why: `벨\u0007 C1 \u009b31m 지우기\u001b[2J ${ZWJ}`,
      return: { host: 'mac', here: true, session_id: 'x', command: `cd '/Users/someone/work/${NFD}/아주/깊은/폴더/${'긴이름'.repeat(8)}' && claude --resume 0123456789abcdef-${'z'.repeat(40)}` } },
    { task_id: 't5', project: 'x'.repeat(80), epic: LONG, epic_id: 'e2', title: LONG, left_at: m(60 * 24 * 400), next_step: LONG, next_why: null, return: null },
  ];
  v.doing[0] = { ...v.doing[0]!, project: '🍠 고구마', title: `${ZWJ} ${LONG}`, done_when: CTRL,
    tasks: [T('t1', `${NFD} ⚡`, 'now', { next_step: `${CTRL}\n${LONG}` }), T('t2', LONG, 'todo'), T('t3', `탭\t제목\r덮어쓰기`, 'park', { resume_when: CTRL })] };
  v.doing[1] = { ...v.doing[1]!, title: '같은 제목 ✅', tasks: [T('t9', '같은 제목 ✅', 'open')] };
  v.trail = [
    { id: 's3', at: m(3), kind: 'switch', from: task('🍠 고구마', LONG), to: task('🍠 고구마', `${NFD} ⚡`), reason: `${CTRL}\n${ZWJ}`, reason_source: 'asked' },
    { id: 's2', at: m(60 * 30), kind: 'switch', from: task('a', 'b'), to: offBoard(`${ZWJ} ${CTRL}`), reason: null, reason_source: null },
    { id: 's1', at: m(60 * 24 * 3), kind: 'start', from: null, to: task('x'.repeat(100), LONG), reason: null, reason_source: null },
  ];
  v.proposals = [{ id: 'r1', text: `${CTRL} ${ZWJ} ${LONG}`, kind: 'task', source: 'user', epic: LONG, project: '🍠', created_at: m(1) }];
  v.dump = [{ id: 'd1', text: `${CTRL}` }, { id: 'd2', text: ZWJ }, { id: 'd3', text: LONG }];
  v.todo = [{ epic_id: 'e5', project: NFD, title: LONG, task_count: 12 }];
  return recount(v);
}

/** 진척이 0, 중간, 다 끝남인 에픽과 task가 없음, 하나, 여럿(15개)인 에픽 */
function progress(now: Date): View {
  const v = typical(now);
  v.rev = 31;
  const ep = (epic_id: string, project: string, title: string, done_when: string, tasks: DoingTask[], unassigned = 0): DoingEpic =>
    ({ epic_id, project, title, done_when, progress: { done: tasks.filter((t) => t.state === 'done').length, total: tasks.length }, unassigned, tasks });
  const big = ['요구사항 모으기', '화면 목록 정리', '데이터 모델 초안', '권한 표 다시 보기', '시험 데이터 만들기', '배포 스크립트 손보기',
    '알림 문구 다듬기', '오류 응답 형식 맞추기', '캐시 만료 규칙 정하기', '로그 모으는 경로 정리', '문서 목차 잡기', '화면 배치 초안',
    '오래된 branch 정리', '사용자 안내 글', '회고 정리'];
  const bigState = (k: number): DoingTask['state'] => (k < 6 ? 'done' : k === 6 ? 'open' : k === 7 ? 'park' : 'todo');
  v.doing = [
    ep('e2', 'wiki', '팀 위키 다시 쓰기', '새로 온 사람이 위키만 보고 첫 주를 보내고, 질문 채널에 같은 질문이 두 번 올라오지 않으며, 온보딩 문서에 낡은 링크가 하나도 남지 않는다',
      [T('t4', '용어집 초안', 'open', { next_step: '자주 헷갈리는 용어 열 개를 골라 정의를 한 줄씩 적는다' })], 1),
    v.doing[0]!,
    ep('e3', 'garden', '화분 센서', '물이 모자라면 알림이 오고, 센서가 끊기면 하루 안에 안다',
      [T('t7', '센서 고르기', 'done'), T('t8', '물 주기 알림 설정', 'done'), T('t9', '센서 자리 옮기기', 'done')]),
    ep('e4', 'kiosk', '주문 화면 새로 만들기', '매장 세 곳에서 새 화면으로 한 주 동안 주문을 받고 옛 화면을 내린다',
      big.map((title, k) => T(`t${20 + k}`, title, bigState(k), bigState(k) === 'open' ? { next_step: '권한마다 막히는 화면을 표로 적는다' } : bigState(k) === 'park' ? { next_step: '스크립트의 환경 변수 목록 만들기', resume_when: '권한 표가 끝나면' } : {}))),
    ep('e5', 'home', '책장 정리', '', [T('t40', '책장 정리', 'open', { next_step: '맨 위 칸부터 꺼내 본다' })]),
    ep('e6', 'atlas', '지도 타일 캐시', '타일을 한 번만 받는다', []),
  ];
  v.left_open = v.left_open.slice(0, 1);
  v.proposals = [];
  return recount(v);
}

export function fixture(name: FixtureName, now: Date): View {
  switch (name) {
    case 'typical': return typical(now);
    case 'empty': return empty(now);
    case 'many': return many(now);
    case 'nasty': return nasty(now);
    case 'progress': return progress(now);
  }
}
