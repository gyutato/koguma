// `koguma view`의 JSON(docs/contract.md 6절)을 type으로 적은 것. 화면은 이 모양만 읽는다.
// 임시 자리다: CLI를 TypeScript로 옮기는 쪽의 type이 생기면 이 파일을 그 type의 re-export로 바꾼다.
// TUI의 다른 파일은 type을 이 파일에서만 가져온다.

export type PlaceKind = 'task' | 'unassigned' | 'off_board';

/** 전환 기록의 한쪽. 보드 밖과 task 미정이면 label에 그 자리에서 낸 제안의 글이 온다. */
export type Place = {
  kind: PlaceKind;
  project: string | null;
  epic: string | null;
  epic_id?: string | null;
  task: string | null;
  task_id?: string | null;
  label?: string | null;
};

export type Now = Place & {
  session_id: string | null;
  since: string | null;
};

export type LastBoardTask = { task_id: string; project: string; epic: string; task: string };

export type TrailItem = {
  id: string;
  at: string;
  kind: 'switch' | 'return' | 'start';
  /** start면 null */
  from: Place | null;
  to: Place;
  reason: string | null;
  reason_source: 'inferred' | 'asked' | 'none' | null;
};

export type Return = { host: string; here: boolean; session_id: string | null; command: string | null };

export type LeftOpen = {
  task_id: string;
  project: string;
  epic: string;
  epic_id: string;
  title: string;
  left_at: string | null;
  next_step: string | null;
  next_why: string | null;
  /** 세션이 없으면 null */
  return: Return | null;
};

export type TaskState = 'done' | 'now' | 'open' | 'park' | 'todo';

export type DoingTask = {
  task_id: string;
  title: string;
  state: TaskState;
  next_step: string | null;
  next_why: string | null;
  resume_when: string | null;
};

export type Progress = { done: number | null; total: number };

export type DoingEpic = {
  epic_id: string;
  project: string;
  title: string;
  done_when: string | null;
  split_done: boolean;
  /** split_done이 false면 done은 null이고 total은 버리지 않은 task 수 */
  progress: Progress;
  /** 이 에픽의 task 미정 제안 수 */
  unassigned: number;
  tasks: DoingTask[];
};

export type FoldedEpic = { epic_id: string; project: string; title: string; task_count: number };

export type DoneEpic = { epic_id: string; project: string; title: string; progress: Progress; closed_at: string | null };

export type Proposal = {
  id: string;
  text: string;
  kind: 'epic' | 'task';
  source: 'off_board' | 'unassigned' | 'found' | 'dump' | 'user';
  epic: string | null;
  project: string | null;
  created_at: string | null;
};

export type DumpItem = { id: string; text: string };

export type Parked = {
  task_id: string;
  project: string;
  epic: string;
  title: string;
  parked_at: string | null;
  stale: boolean;
  next_step: string | null;
  resume_when: string | null;
};

export type View = {
  rev: number;
  generated_at: string;
  host: string;
  n: { total: number; open: number; proposals: number; unassigned: number; stale_park: number };
  /** 사용자가 마지막으로 입력한 곳. 한 번도 없으면 null */
  now: Now | null;
  /** now.kind가 task가 아닐 때 마지막으로 보드 위에 있던 task. 없으면 null */
  last_board_task: LastBoardTask | null;
  /** 최근 것부터 */
  trail: TrailItem[];
  /** 최근에 떠난 순 */
  left_open: LeftOpen[];
  doing: DoingEpic[];
  todo: FoldedEpic[];
  backlog: FoldedEpic[];
  done: DoneEpic[];
  proposals: Proposal[];
  dump: DumpItem[];
  parked: Parked[];
  counts: { proposals: number; dump: number; parked: number; todo: number; backlog: number; done: number };
};
