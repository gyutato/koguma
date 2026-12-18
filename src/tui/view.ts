// 화면이 읽는 `koguma view`의 JSON(docs/contract.md 6절). 정의는 buildView()가 만드는 모양 그대로인 src/types.ts에 있다.
// TUI의 다른 파일은 type을 이 파일에서만 가져온다(화면이 기대는 범위를 한곳에서 보이게).
export type {
  DoingEpic, DoingTask, DoneEpic, DumpInfo, FoldedEpic, LastBoardTask, LeftOpenTask, NowPlace, ParkedTask, Place,
  Progress, ProposalInfo, Return, TaskState, TrailItem, TrailPlace, View,
} from '../types.ts';
