// koguma의 type. 실행 코드는 없다(import type으로만 쓴다). 표는 src/schema.sql, op와 규칙은 spec/koguma.yaml이 기준이다.
// 보드 화면은 View와 그 안의 type을 여기서 import한다.
import type { DatabaseSync } from 'node:sqlite';
import type { Env, Spec } from './spec/engine.ts';

// ---- 값의 종류. src/schema.sql의 CHECK와 같다 ----
export type EpicStatus = 'backlog' | 'todo' | 'doing' | 'done' | 'dropped';
export type TaskState = 'todo' | 'now' | 'open' | 'park' | 'done' | 'drop';
export type SessionKind = 'user' | 'spawned' | 'unrelated' | 'tidy';
/** 세션이 있을 수 있는 곳. FOCUS와 전환 기록의 곳(PlaceKind)에는 unbound가 없다 */
export type PlaceKind = 'task' | 'unassigned' | 'off_board';
export type SessionPlace = 'unbound' | PlaceKind;
export type BoundBy = 'inferred' | 'asked' | 'user';
export type SwitchKind = 'switch' | 'return' | 'start';
export type ReasonSource = 'inferred' | 'asked' | 'none';
export type ProposalKind = 'epic' | 'task';
export type ProposalSource = 'off_board' | 'unassigned' | 'found' | 'dump' | 'user';
export type ProposalState = 'pending' | 'adopted' | 'dumped' | 'dropped';
/** KogumaError의 code. CLI는 이 밖의 오류를 internal로 낸다 */
export type ErrorCode = 'not_found' | 'invalid' | 'too_long' | 'not_bound' | 'not_allowed' | 'conflict';
export type Verdict = 'skip' | 'unbound' | 'same' | 'switch' | 'return' | 'start';
/** 보드 화면의 theme. 설정 theme, `--theme`, `KOGUMA_THEME`이 받는 값 */
export type ThemeChoice = 'dark' | 'light' | 'terminal' | 'auto';

// ---- 표의 행(board.db). 열의 순서는 src/schema.sql과 같다 ----
export interface ProjectRow {
  id: number; name: string; created_at: string; archived_at: string | null;
}
export interface EpicRow {
  id: number; project_id: number; title: string; done_when: string; purpose: string | null; status: EpicStatus;
  split_done: number; pos: number; created_at: string; closed_at: string | null;
}
export interface TaskRow {
  id: number; epic_id: number; title: string; state: TaskState; pos: number;
  next_step: string | null; next_why: string | null; next_updated_at: string | null; prev_next: string | null;
  resume_when: string | null; left_at: string | null; parked_at: string | null; receipt: string | null;
  created_at: string; closed_at: string | null;
}
export interface SessionRow {
  id: string; host: string; kind: SessionKind; parent_session_id: string | null; place: SessionPlace;
  epic_id: number | null; task_id: number | null; bound_by: BoundBy | null; bind_from_state: string | null;
  pending_start: number; last_input_at: string | null; responding: number; last_response_at: string | null; created_at: string;
}
/** switch 표. from_kind와 to_kind에는 CHECK가 없지만 도착 처리(arrive)가 FOCUS와 세션의 곳만 적는다 */
export interface SwitchRow {
  id: number; at: string; kind: SwitchKind;
  from_kind: PlaceKind | null; from_epic_id: number | null; from_task_id: number | null; from_session_id: string | null;
  to_kind: PlaceKind; to_epic_id: number | null; to_task_id: number | null; to_session_id: string | null;
  reason: string | null; reason_source: ReasonSource | null;
}
export interface FocusRow {
  id: number; session_id: string; kind: PlaceKind; epic_id: number | null; task_id: number | null; since: string;
}
export interface ProposalRow {
  id: number; text: string; kind: ProposalKind; epic_id: number | null; source: ProposalSource; session_id: string | null;
  state: ProposalState; adopted_ref: string | null; created_at: string; closed_at: string | null;
}
export interface DumpRow {
  id: number; text: string; created_at: string; last_asked_at: string | null;
}
/**
 * local.db의 hook_session(src/ops/claude.ts). spawned가 null이면 아직 세션의 kind를 가리지 않았다.
 * op local.hook은 받은 값을 검사하지 않고 넣으므로(CLI에서 --pid abc) INTEGER 열에도 글자가 있을 수 있다.
 */
export interface HookSessionRow {
  session_id: string; pid: number | string | null; spawned: number | string | null; parent_session_id: string | null;
  board_sent: number | string; last_message: string | null; summarized_for: string | null; end_reason: string | null; updated_at: string;
}

// ---- 저장소 층의 op (계약 4절) ----
/** op 하나를 부를 때의 문맥. local은 local: true인 op에만 있다(이 머신의 local.db) */
export interface Ctx extends Env {
  db: DatabaseSync; now: string; host: string; local?: DatabaseSync;
  /** 돌릴 명세. 없으면 설치된 것(spec/koguma.yaml)이다 */
  spec?: Spec;
}
export interface LocalCtx extends Ctx { local: DatabaseSync }

/**
 * CLI가 해석한 인자. 위치 인자는 _, --done-when x는 done_when: 'x', 값이 없는 옵션은 true.
 * hook과 테스트는 수, null, JSON에서 읽은 값도 넘기므로(위치 인자도) 값은 unknown이고 op가 검사한다.
 */
export interface Args { _?: unknown[]; [key: string]: unknown }

interface OpBase {
  write?: boolean;
  /**
   * --json이 없을 때 CLI가 출력하는 글. method로 적어 parameter를 bivariant로 본다:
   * 한 표에 결과 type이 다른 op를 담고, CLI는 같은 op의 run이 돌려준 결과만 넘긴다.
   */
  text?(result: unknown): string;
}
export interface BoardOp extends OpBase { local?: false; run: (ctx: Ctx, args: Args) => unknown }
export interface LocalOp extends OpBase { local: true; run: (ctx: LocalCtx, args: Args) => unknown }
/** src/ops/*.ts가 내보내는 ops 표. 각 파일은 `satisfies OpTable`로 검사한다 */
export type OpTable = Record<string, BoardOp | LocalOp>;
/** src/client.ts가 실행 때 모은 op. local이면 ctx.local을 채워 부른다 */
export interface OpDef {
  write?: boolean;
  local?: boolean;
  run(ctx: Ctx, args: Args): unknown;
  text?(result: unknown): string;
}

// ---- 판정 객체와 화면용 JSON이 함께 쓰는 모양 ----
/** N (계약 6절). total = open + proposals + stale_park, unassigned는 proposals 안의 수 */
export interface N { total: number; open: number; proposals: number; unassigned: number; stale_park: number }

/** 곳 {kind, epic_id, task_id}에 이름을 붙인 것(board.ts의 placeInfo) */
export interface Place {
  kind: PlaceKind; project: string | null; epic: string | null; epic_id: string | null; task: string | null; task_id: string | null;
}
/** 계약의 return 모양. command는 같은 머신이고 local.db가 있을 때만 */
export interface Return { host: string | null; here: boolean; session_id: string; command: string | null }

// ---- 판정 객체 (계약 7.2) ----
export interface Here extends Place {
  state_before: TaskState | null; next_step: string | null; next_why: string | null; resume_when: string | null;
}
export interface From extends Place { minutes_ago: number; left_open: boolean }
export interface PickTask { task_id: string; title: string; state: TaskState }
/** verdict가 unbound일 때만: agent가 task를 고를 재료 */
export interface PickBoard {
  doing: { epic_id: string; project: string; title: string; done_when: string; tasks: PickTask[] }[];
  other: { epic_id: string; project: string; title: string; status: EpicStatus; tasks: PickTask[] }[];
}
export interface VerdictObject {
  verdict: Verdict;
  session: { id: string; kind: SessionKind; place: SessionPlace; bound_by: BoundBy | null };
  here: Here | null;
  from: From | null;
  switch_id: string | null;
  needs_reason: boolean;
  n: N;
  board?: PickBoard;
}
/** 보드 밖의 거울 (계약 7.4) */
export interface Mirror {
  last_board_task: {
    task_id: string | null; project: string | null; epic: string | null; task: string | null;
    minutes_ago: number | null; next_step: string | null; return: Return | null;
  } | null;
  doing_epics: number; open_tasks: number; n_total: number;
}

// ---- 화면용 JSON: koguma view (계약 6절) ----
/** 보드 밖과 task 미정은 그 자리에서 낸 제안의 글이 label이다 */
export interface NowPlace extends Place { session_id: string; since: string; label: string | null }
export interface LastBoardTask { task_id: string | null; project: string | null; epic: string | null; task: string | null }
/** 전환 기록의 한쪽. 보드 밖과 task 미정은 그 자리에서 낸 제안의 글이 label이고, 보드 밖의 그 제안이 채택되었으면 adopted가 그 에픽이다 */
export interface TrailPlace extends Place { label: string | null; adopted: { epic_id: string; project: string } | null }
export interface TrailItem {
  id: string; at: string; kind: SwitchKind; from: TrailPlace | null; to: TrailPlace | null;
  reason: string | null; reason_source: ReasonSource | null;
}
export interface LeftOpenTask {
  task_id: string; project: string; epic: string; epic_id: string; title: string;
  left_at: string | null; next_step: string | null; next_why: string | null; return: Return | null;
}
/** total은 버리지 않은 task 수. 끝낸 에픽의 목록에서는 done이 null이다. 분수로 보이지 않는다(덜 나눈 에픽일수록 높아 보인다) */
export interface Progress { done: number | null; total: number }
export interface DoingTask {
  task_id: string; title: string; state: TaskState; next_step: string | null; next_why: string | null; resume_when: string | null;
}
export interface DoingEpic {
  epic_id: string; project: string; title: string; done_when: string;
  progress: Progress; unassigned: number; tasks: DoingTask[];
}
export interface FoldedEpic { epic_id: string; project: string; title: string; task_count: number }
export interface DoneEpic { epic_id: string; project: string; title: string; progress: Progress; closed_at: string | null }
export interface ProposalInfo {
  id: string; text: string; kind: ProposalKind; source: ProposalSource; epic: string | null; project: string | null; created_at: string;
}
export interface DumpInfo { id: string; text: string }
export interface ParkedTask {
  task_id: string; project: string; epic: string; title: string; parked_at: string | null; stale: boolean;
  next_step: string | null; resume_when: string | null;
}
export interface View {
  rev: number;
  generated_at: string;
  host: string;
  n: N;
  /** 사용자가 마지막으로 입력한 곳. 한 번도 없으면 null */
  now: NowPlace | null;
  /** now.kind가 task가 아닐 때 마지막으로 보드 위에 있던 task. 없으면 null */
  last_board_task: LastBoardTask | null;
  /** 프로젝트 이름. 등록한 순. 보관한 것도 들어 있다(전환 기록에 남아 있을 수 있다) */
  projects: string[];
  /** 최근 것부터 */
  trail: TrailItem[];
  /** 하다 만 task. 최근에 떠난 순 */
  left_open: LeftOpenTask[];
  doing: DoingEpic[];
  todo: FoldedEpic[];
  backlog: FoldedEpic[];
  done: DoneEpic[];
  /** 결정 대기 중인 것만 */
  proposals: ProposalInfo[];
  dump: DumpInfo[];
  parked: ParkedTask[];
  counts: { proposals: number; dump: number; parked: number; todo: number; backlog: number; done: number };
}
