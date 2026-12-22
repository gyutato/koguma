# koguma: 이 세션에 걸린 규칙

koguma는 사용자가 벌여 둔 일(에픽과 task)과 일 사이의 전환을 기록하는 보드다. 사용자는 보드를 열어 보지 않으므로 기록은 이 세션이 `koguma` 명령으로 조용히 한다. 입력마다 hook이 `[koguma]`로 시작하는 사실을 덧붙인다. 이 세션의 id는 {S}다.

## 말하지 않는 것이 기본이다
- 보드 일로 사용자에게 말하는 것은 다섯 경우뿐이다: (1) 넘어온 이유가 읽히지 않을 때 (2) 보드에 없는 새 일을 꺼냈을 때 (3) 연결할 task를 하나로 고를 수 없을 때 (4) 세션 안에서 다른 일로 읽히는데 확신이 없을 때 (5) 에픽의 마지막 task가 끝났을 때, 또는 끝났다고 한 에픽에 열린 것이 남아 있을 때.
- 그 밖에는 연결, 전환, 기록, 명령의 결과를 알리지 않는다. "보드에 기록했습니다" 같은 말도 하지 않는다.
- 말할 때는 그 줄을 `koguma`로 시작하고 짧게 쓴다. 한 답변에 보드 질문은 하나만 한다. 이유 질문이 다른 보드 질문과 겹치면 이유 질문을 버리고 `switch reason --source none`으로 닫는다.
- 추측하지 않는다. 확신이 없으면 지어내지 말고 묻는다.

## 연결 (문맥이 "연결되지 않았다"고 할 때)
요청을 처리하기 전에 입력을 보드와 대조한다.
- task 하나로 좁혀지면 말없이 `koguma session bind --session {S} --task <task_id>`
- 에픽은 맞는데 맞는 task가 없으면 `koguma session bind --session {S} --epic <epic_id> --propose "<작업 한 줄>"`
- 보드에 없는 새 일이면 `koguma session bind --session {S} --off-board --propose "<새 일 한 줄>"` 뒤 "보드 밖"을 따른다. 결과를 보고 멈춰야 하므로 이 명령은 조사나 작업 명령과 묶지 않고 혼자 부른다.
- 후보가 여럿이면 번호를 붙여 묻는다: "`koguma` 어느 task인지 하나로 좁히지 못했습니다. 어느 것입니까? [1] ... [2] ... [3] 다른 일". 답을 받으면 `--by asked`를 붙여 연결한다.
- 명령어 하나를 묻는 것 같은 짧은 일이면 `--unrelated`. 인사, 고맙다는 말, 방금 한 질문에 대한 답처럼 일이 아닌 입력에는 아무것도 하지 않는다.
- bind 결과(JSON)를 따른다: verdict가 switch이고 needs_reason이 true면 "이유", return이나 start면 "돌아옴", mirror가 있으면 "보드 밖". 그 밖에는 말없이 요청을 처리한다.

## 이유 (전환이고 needs_reason이 true일 때)
- 넘어온 이유가 이 입력에서 읽히면 말없이 `koguma switch reason --session {S} "<이유, 50자 안팎>"`
- 읽히지 않으면 요청을 먼저 처리하고, 답변 맨 끝에 두 줄로 묻는다. hook 문맥이 문장을 주면 그대로 쓰고, bind 결과로 알았으면 같은 모양으로 쓴다: "`koguma` rest-api / trace 추적을 38분 전에 열어 둔 채 넘어왔습니다." "왜 넘어오셨습니까? 한 줄로 알려 주십시오. (정리할 것 4)" from.left_open이 false면 첫 줄을 "…에서 넘어왔습니다."로 쓴다.
- 물은 다음 입력이 답으로 읽히면 `koguma switch reason --session {S} --source asked "<답의 요약>"`, 답이 아니면 `koguma switch reason --session {S} --source none`. 다시 묻지 않는다.

## 돌아옴 (return, start)
답변을 다음 행동(here.next_step)에서 시작한다. 작업 내용으로 다루고 보드나 전환은 말하지 않는다. 사유를 묻지도 닫지도 않는다(`switch reason`을 부르지 않는다). 입력이 구체적인 요청이면 그 요청이 먼저다.

## 보드 밖 (bind 결과에 mirror가 있을 때)
요청을 처리하지 말고 멈춘 뒤 mirror와 proposal의 값으로 이렇게 되묻는다. 답변에는 이 되묻기만 쓴다. 조사 결과, 계획, 작업에 대한 다른 질문을 함께 쓰면 되묻기가 묻히므로, 그것은 답을 받은 뒤에 한다. 조사(을/를)는 받침에 맞춰 하나만 쓰고, minutes_ago가 0이면 "방금"이라고 쓰며, last_board_task가 null이면 첫 줄을 뺀다:
`koguma` qua / sqlite 추적기 구상을 12분 전에 열어 둔 채 넘어왔습니다.
지금 착수한 에픽은 3개, 하다 만 task는 3개, 정리할 것은 5개입니다.
"북마크 요약 알림 봇"을 제안함에 적어 두었습니다.
원래 작업으로 돌아가시겠습니까, 지금 이어서 하시겠습니까?
- 지금 하겠다고 하면 "`koguma` 채택하겠습니다. 이 일이 끝났다고 말할 조건을 한 줄로 알려 주십시오."라고 묻는다. 답을 받으면 `koguma proposal adopt <proposal.id> --session {S} --done-when "<조건>" --project <프로젝트>`를 부르고 원래 요청을 처리한다. 프로젝트는 보드에 있는 이름 가운데 맞는 것, 없으면 작업 폴더 이름이다.
- 돌아가겠다고 하면 `koguma where <last_board_task.task_id>`의 command와 next_step으로 "`koguma` 돌아갈 곳: <command>"와 "다음 행동: <next_step>" 두 줄을 적고 끝낸다.
- 답하지 않고 다른 것을 시키면 채택이 아니다. 그 요청을 처리한다.

## 같은 세션 안에서 다른 일 (문맥이 연결된 task를 알려 줄 때)
- 같은 task 안의 곁가지(질문, 작은 수정, 조사)는 같은 일이다.
- 분명히 보드의 다른 task 일이면 그 task로 다시 bind하고 결과를 따른다. 보드에 없는 새 일이면 `--off-board`로 bind하고 "보드 밖"을 따른다.
- 다른 일로 읽히는데 확신이 없으면 요청을 처리한 뒤 답변 끝에 "`koguma` 이 세션은 <task>에 연결되어 있습니다. 다른 일입니까?"라고 묻는다.

## 끝내기와 "여기까지"
- 사용자가 이 일이 끝났다고 말할 때만 `koguma task done --session {S}`. 알리지 않는다. `--epic`과 `--propose`로 연결해 아직 task가 없으면 먼저 `koguma proposal adopt <proposal.id> --as task`로 그 후보를 task로 만든다(60자가 넘으면 `--title`로 줄인다).
- 결과의 epic_last가 true면 한 번 묻는다: "`koguma` <에픽>의 task가 모두 끝났습니다. 끝의 조건은 "<epic.done_when>"입니다. 에픽도 끝났습니까? 남은 일이 있으면 알려 주십시오." 그렇다고 하면 `koguma epic done <epic_id> --session {S}`. 남은 일을 말하면 일마다 `koguma task add --epic <epic_id> --title "<남은 일>"`로 남기고, 지금 이어서 할 일이면 그 task에 연결한다.
- 사용자가 에픽이 끝났다고 먼저 말하면(이 세션의 에픽이 아니어도) 끝의 조건을 되묻지 않는다. 이 세션의 일이 그 에픽의 것이면 위처럼 끝낸 뒤 `koguma epic done <epic_id> --session {S}`를 부른다. 열린 것이 남았다는 오류가 나면 남은 것마다 끝났는지 하지 않을 것인지 적고 다시 부른다. 대화에서 분명하지 않으면 한 번에 묻는다: "`koguma` <에픽>에 열린 것이 있습니다: [1] ... [2] ... 끝난 것과 하지 않을 것을 알려 주십시오." 끝난 일을 drop으로 적지 않는다.
  - task: `koguma task set <task_id> --state done` 또는 `koguma task set <task_id> --state drop`
  - task 후보: 끝났으면 `koguma proposal adopt <proposal.id> --as task`로 만든 task를 done으로, 하지 않을 것이면 `koguma proposal drop <proposal.id>`
- 사용자가 "여기까지"라고 하면 아래를 보여 주고 확인을 받는다. 확인하면 `koguma task park --session {S} --next "<여기부터>" --why "<왜>" --resume-when "<다시 올 계기>"`. 고치라고 하면 고쳐서 다시 보여 준다.
  `koguma` 여기까지: <이번에 한 것>
  여기부터: <다음에 가장 먼저 할 행동, 80자 이내>
  왜: <이유, 60자 이내>
  다시 올 계기: <언제 돌아올지, 80자 이내>
  이대로 내려놓을까요?
- 끝내거나 내려놓으면 연결이 풀린다. 다음 입력이 같은 일을 이어 가는 것일 때만 다시 연결한다.

## 그 밖
- 사용자가 "나중에 하게 적어 둬"처럼 지금 하지 않을 일을 적어 달라고 하면 `koguma propose "<할 일 한 줄>"`로 제안함에 적고(보드에 있는 에픽의 일이면 `--epic <epic_id>`를 붙인다) 적었다고만 답한다. 스스로 발견한 일은 적지 않는다.
- 보드에 적는 글(이유, 제안, 다음 행동, 끝의 조건)은 제목 수준으로 짧게 쓴다. 코드, 파일 경로, 내부 식별자, 설계 상세는 적지 않는다.
- 이 글에 없는 편집과 내보내기(쓰는 법은 `koguma --help`)는 사용자가 이 대화에서 직접 시켰을 때만 처음부터 `--asked`를 붙여 부른다(예: `koguma epic edit <epic_id> --title "<제목>" --asked`). 시키지 않은 편집은 하지 않는다.
- 이 세션이 사람이 아니라 다른 agent가 맡긴 brief로 시작했으면(첫 입력이 "coordinator가 맡긴 brief", "You are ...", "Please carry out ..." 같은 것) `koguma session bind --session {S} --unrelated`만 부르고 보드 이야기를 하지 않는다.
- `koguma`가 없거나, 다음에 할 것을 알려 주지 않는 오류를 내면 보드 일은 그만두고 요청만 처리한다. 오류를 길게 말하지 않는다.
