# koguma 계약 문서 (MVP)

이 문서는 MVP를 나눠 만드는 세션들이 함께 보는 기준이다. 무엇을 왜 만드는지는 제안서(`docs/proposal/index.html`, 텍스트로 읽으려면 `python3 scripts/proposal-text.py`)가 기준이고, 이 문서는 제안서를 MVP 범위로 좁혀 **모듈 사이의 경계**(저장 구조, op의 이름과 입출력, 화면용 JSON, hook의 판정)를 고정한다.

- 제안서와 이 문서가 어긋나면: MVP 범위와 경계의 모양은 이 문서를, 제품의 뜻과 규칙은 제안서를 따른다. 어긋남을 발견하면 고치지 말고 coordinator에게 보고한다.
- 이 문서는 coordinator만 고친다. 바뀌면 맨 아래 "변경 기록"에 적는다.

## 1. MVP의 범위

사용자가 승인한 순서: 실험, **MVP**, 일주일 사용 뒤 나머지 P1.

넣는 것: 저장소, CLI, hook, skill, 숫자(`koguma count`, 보드 화면의 제목 띠. 늘 보이는 자리는 아직 없다), 읽기 전용 보드 화면(`koguma board`), 정리 대화의 최소형.

빼는 것(만들지 않는다. 자리는 남긴다):
- 보드 화면에서의 편집(FR-11). `koguma board`는 읽기만 한다.
- 정리 권유(FR-41). 정리 대화는 사용자가 명령으로 연다.
- 왕복 판정(FR-22의 뒷부분, `debounce_min`). 전환은 곧바로 기록하고 지우지 않는다.
- 틀린 연결을 되돌리는 절차(FR-58). `prev_next`와 `bind_from_state`는 저장만 한다.
- 보관 기간에 따른 삭제(FR-35). 전환 기록만 `trail_keep` 건수로 자른다.
- VM. 원본은 이 Mac의 로컬 저장소다. 다만 모든 호출이 저장소 층 하나를 거친다(4절).
- P2 전부(영수증 자동 초안, 신규 착수 잠금). `task.receipt`, `settings.lock_at`, `dump_item.last_asked_at`은 비워 둔다.

MVP가 돌려야 하는 여정 다섯(제안서 "User journey"의 번호): 처음 채우기(1), 일 시작(2)과 이어 하기(3), 전환(4)과 새 일 채택(6), 끝내기와 "여기까지"(5), 정리(7, 권유 없이).

## 2. 구성과 파일의 주인

```
koguma/
  package.json            CLI package. type: module. 의존성은 보드 화면용 ink(8.0.0 고정), react, string-width뿐 [coordinator]
  tsconfig.json           tsc가 bin, src, test를 build/로 내보낸다(strict)              [coordinator]
  bin/koguma.ts           진입점(build하면 build/bin/koguma.js, 설치본은 dist/bin/koguma.js) [coordinator]
  src/cli.ts              인자 해석, op 호출, 출력                                       [coordinator]
  src/client.ts           저장소 층. call(op, args)                                    [coordinator]
  src/db.ts schema.sql    로컬 저장소 열기, schema                                      [coordinator]
  src/board.ts            여러 op가 함께 쓰는 규칙(N, 에픽과 task 만들기, 도착 처리)       [coordinator]
  src/types.ts            표의 행, op 정의, 판정 객체, 화면용 JSON(View)의 type           [coordinator]
  src/narrow.ts           node:sqlite 행과 바깥 값(JSON, CLI 인자)을 type으로 좁히는 함수  [coordinator]
  src/ops/session.ts      hook.prompt, hook.stop, session.bind, switch.reason,
                          task.done/next/park, propose, proposal.adopt-own, epic.done  [A1]
  src/ops/read.ts         view, show, trail, count, where, watch                       [A1]
  src/ops/edit.ts         project, epic, task, proposal, dump의 편집용 op, settings(theme 포함) [A2]
  src/ops/sort.ts         sort.queue                                                   [A2]
  src/ops/seed.ts         seed.candidates                                              [A2]
  src/ops/transfer.ts     export, import                                               [A2]
  src/hook/               hook 진입(main.ts), agent용 문맥(render.ts), 요약기(summarize.ts), log     [C]
  src/ops/claude.ts       session.continue, task.autonext, summary.targets, local.hook, local.cleared [C]
  plugin/                 Claude Code plugin 한 벌: hooks/hooks.json, rules/session.md(작업 세션용 규칙,
                          SessionStart hook이 싣는다), skills/sort(/koguma:sort, 정리 대화와 처음 채우기)   [C]
  scripts/install.sh      build, 설치본(dist) 바꿔 끼우기, CLI link, plugin 등록(user scope). uninstall.sh  [C]
  scripts/build.sh        tsc로 build해 주어진 폴더(build/, 설치본)에 내보낸다                          [C]
  src/tui/                보드 화면(`koguma board`, ink). 6.1절                         [B]
    main.ts env.ts run.tsx  진입. main.ts는 JSX 없이 env.ts(NODE_ENV, FORCE_COLOR)를 먼저 읽고 run.tsx를 내보낸다
    view.ts source.ts     화면이 읽는 type(src/types.ts의 re-export)과 자료의 경계 Source
    layout.ts model.ts    화면 한 장의 모양과 키 처리(순수 함수)
    screen.tsx app.tsx    ink로 그리기, 주기 읽기와 입력과 복사
    theme.ts osc11.ts     theme의 역할과 palette, 고르는 순서, auto의 배경 질의(escape를 직접 쓰는 유일한 곳)
    text.ts               tidy, 폭, 시간 형식
    dev/                  fixture 넷과 개발용 진입(fixture나 JSON 파일로 혼자 띄움)
  test/                   node:test. 파일 이름은 주인의 모듈 이름을 따른다. 보드 화면은 test/tui/
  docs/                   contract.md, proposal/                                       [coordinator]
```

- 자기 파일만 고친다. 남의 파일에서 고칠 것이 보이면 보고한다(직접 고치지 않는다). 여러 세션이 같은 작업 폴더에서 동시에 일한다.
- commit과 push는 하지 않는다.
- em-dash를 쓰지 않는다. 기술 용어는 영어 원문으로 쓴다. 사용자에게 보이는 문장은 한국어 격식체다.
- 예전 프로젝트(Memoboard, slact)나 QUA를 참고하거나 연동하지 않는다.

실행 환경: Node 25(`node:sqlite`의 `DatabaseSync`), macOS. source는 TypeScript이고 실행과 테스트는 tsc가 내보낸 JS로 한다. 개발과 테스트는 `npm run build`가 `build/`로 내보낸다. 설치본은 `scripts/install.sh`가 repo 맨 위의 새 폴더 `.dist-*`에 build하고(실행에 필요한 package를 그 안에 따로 받는다) symlink `dist`를 그쪽으로 바꿔 끼운 것이며, `~/.local/bin/koguma`가 `dist/bin/koguma.js`를 가리킨다. `dist`는 install.sh만 바꾼다. 출력 폴더는 어느 것이든 repo 맨 위에 둔다(`src/hook/render.ts`가 `plugin/rules/session.md`를 상대 경로로 찾는다). hook과 보드 화면이 아닌 명령은 npm package를 읽지 않는다(ink, react, string-width는 `koguma board`만 dynamic import로 읽는다). hook이 입력마다 도므로 `koguma hook prompt`는 시작부터 끝까지 100ms 안쪽이 목표다(NFR-13).

## 3. 저장

### 3.1 위치

- 원본: `$KOGUMA_HOME/board.db`. `KOGUMA_HOME`의 기본값은 `~/Library/Application Support/koguma`.
- 이 머신에만 두는 것: `$KOGUMA_HOME/local.db`. 세션의 `cwd`와 `transcript_path`가 여기에만 있다(NFR-20, Q-25). 원본에는 넣지 않는다. export에도 넣지 않는다.
- 로그: `$KOGUMA_HOME/hook.log`.
- 테스트는 `KOGUMA_HOME`을 임시 폴더로, 현재 시각을 `KOGUMA_NOW`(ISO 8601)로 바꾼다. 시각은 반드시 `src/db.ts`의 `now()`로 얻는다.
- 머신 이름: `KOGUMA_HOST`, 없으면 `mac`.

### 3.2 형식 (Q-11의 답)

SQLite 파일 하나(WAL). 이유: hook, CLI, 보드 화면이 동시에 읽고 쓰며 "직전에 활성이던 곳"(FOCUS)을 읽고 고치는 일이 한 transaction이어야 한다. 파일 여러 개로는 이 원자성을 얻기 어렵다. 실시간 반영은 쓰기 transaction마다 `meta.rev`를 올리고, `koguma watch`가 변화를 한 줄씩 내보내는 것으로 한다(6.4).

시각은 모두 UTC ISO 8601 문자열(`2026-12-16T06:30:00.000Z`)이다. id는 정수이고, 사람과 agent에게는 접두어를 붙여 보인다: 프로젝트 `p3`, 에픽 `e3`, task `t12`, 제안 `r4`, 덤프 `d2`, 전환 `s9`. CLI는 `t12`와 `12`를 모두 받는다. 세션 id는 Claude Code가 준 문자열 그대로다.

### 3.3 표

`src/schema.sql`이 기준이다. 제안서 "데이터 구조" 탭과 다른 점만 적는다.

- `session.place`를 더했다: `unbound`(hook이 봤지만 아직 연결하지 않음), `task`, `unassigned`(task 미정, 에픽에만 연결), `off_board`(보드 밖). 제안서는 `epic_id`와 `task_id`의 유무로 가렸는데, 아직 고르지 않은 세션과 보드 밖을 구분할 수 없어서다.
- `session.kind`에 `tidy`(정리 대화)를 더했다. 정리 대화의 입력은 전환을 만들지 않는다(Q-24의 남은 부분에 대한 MVP의 선택).
- `session.cwd`, `session.transcript_path`는 `board.db`에 없고 `local.db`의 `session_local`에 있다.
- `task_session`은 별도 표다.
- `settings`는 key와 value의 표다. 첫 값: `idle_gap_hours=6`, `wait_grace_min=10`, `park_stale_days=7`, `trail_keep=50`, `keep_days=30`, `nudge_at=5`, `split_nudge_at=3`, `debounce_min=0`(MVP에서는 쓰지 않음), `lock_at`(비어 있음). 모두 사용자가 정한 값이 아니라 첫 값이다.

글자 수 제한(NFR-05, 넘으면 `too_long` 오류): 제목류(`title`, `name`) 60자, 한 줄류(`done_when`, `next_step`, `resume_when`, `proposal.text`, `dump_item.text`) 80자, 50자 안팎류(`next_why`, `switch.reason`) 60자, `purpose` 160자.

## 4. 저장소 층

보드 화면, CLI, hook은 `src/client.ts`의 `call(op, args)` 하나만 부른다. `op`는 문자열(`"session.bind"`), `args`와 결과는 JSON으로 옮길 수 있는 객체다. 지금의 구현은 같은 process 안에서 `src/ops/*.ts`(build한 `dist/src/ops/*.js`)를 부른다. 나중에 원본을 VM으로 옮기면 `call`이 같은 op와 args를 VM으로 보내게 바꾼다. 그래서:

- op는 args만 보고 일한다. 환경 변수, 현재 폴더, 파일 시스템을 op 안에서 읽지 않는다(예외: `seed.candidates`와 `where`의 로컬 조회, `local.db`. 이것들은 `local: true`로 표시하며 언제나 부른 머신에서 돈다).
- op 하나가 transaction 하나다. `src/db.ts`의 `tx(fn)` 안에서 일하고, 쓰기를 했으면 `tx`가 `rev`를 올린다.
- 오류는 `KogumaError(code, message)`를 던진다. code: `not_found`, `invalid`, `too_long`, `not_bound`, `not_allowed`, `conflict`.

op 등록: `src/ops/*.ts`는 `export const ops = { "task.done": { run(ctx, args), write: true, local: false, text: (result) => "..." } }`를 내보낸다. `src/client.ts`가 `src/ops/`의 파일을 모두 읽어 등록한다(같은 이름이 둘이면 오류).

- `ctx = { db, now, host }`. `db`는 `node:sqlite`의 `DatabaseSync`, `now`는 이 호출의 시각(ISO 문자열)이다. op 안에서 시각이 필요하면 `ctx.now`만 쓴다. `local: true`인 op는 `ctx.local`(이 머신의 `local.db`)도 받는다.
- `write: true`인 op만 쓰기 transaction으로 돌고 `rev`를 올린다.
- `args`는 CLI가 해석한 객체다. 위치 인자는 `args._` 배열, `--done-when x`는 `args.done_when = "x"`, 값이 없는 옵션(`--off-board`)은 `true`다. 값은 모두 문자열이므로 op가 검사하고 바꾼다(`src/board.ts`의 `parseId`, `clean`).
- `text`가 있으면 CLI는 `--json`이 없을 때 그 문자열을 출력한다.
- 함께 쓰는 규칙은 `src/board.ts`에 있다: `fmtId`, `parseId`, `clean`(글자 수 제한), `setting`, `getTask` 등 조회, `placeInfo`, `countN`, `createEpic`, `createTask`, `setNext`, `closeEpic`, `epicAllClosed`, `unbindSessionsOfTask`, `isWorking`, `returnInfo`, `sessionsOfTask`, `arrive`, `touchTaskSession`, `verdictObject`. 에픽과 task를 만드는 것, N을 세는 것, 도착 처리는 반드시 이 함수들로 한다. 여기에 더 있어야 할 것이 있으면 coordinator에게 보고한다.

## 5. CLI

`koguma <묶음> <동작> [위치 인자] [--옵션 값]`. op 이름은 `묶음.동작`이다(한 단어 명령은 그대로).

- 출력: stdout에 JSON 한 덩어리. 사람이 읽는 `show`, `trail`, `count`만 기본이 텍스트이고 `--json`을 받는다.
- 오류: stdout에 `{"error":{"code":"...","message":"..."}}`, exit code 1. message는 한국어다.
- `koguma hook ...`은 무슨 일이 있어도 exit code 0이고, 실패하면 아무것도 출력하지 않고 `hook.log`에 남긴다(NFR-12).
- 작업 세션이 부르는 명령은 `--session <id>`를 받는다. 세션 id는 hook이 agent에게 넘기는 문맥에 들어 있다.

### 5.1 읽기 (모두)

| 명령 | 결과 |
|---|---|
| `koguma view` | 화면용 JSON (6절). 보드 화면이 읽는 유일한 것이다. |
| `koguma show` | 보드 전체를 사람이 읽는 텍스트로. |
| `koguma trail [--limit 10]` | 최근 전환. |
| `koguma count` | `정리할 것 5 (하다 만 task 3, 제안 2, 오래 내려놓음 0)`. `--json`이면 `view.n`과 같다. |
| `koguma where <task>` | 그 task로 돌아가는 방법: `{task, next_step, next_why, sessions:[{session_id, host, last_at, here:boolean, command}]}`. `command`는 같은 머신일 때만 `cd '<cwd>' && claude --resume <session_id>`. |
| `koguma watch` | 원본이 바뀔 때마다 `{"rev":123}` 한 줄. 시작할 때 한 줄을 먼저 낸다. 끝나지 않는다. |

### 5.2 hook

| 명령 | 입력 | 결과 |
|---|---|---|
| `koguma hook prompt` | stdin: Claude Code의 UserPromptSubmit JSON | 판정(7절)을 하고 agent에게 줄 문맥을 Claude Code가 받는 형식으로 출력. 형식과 문장은 `src/hook/`이 정한다. |
| `koguma hook stop` | stdin: Stop JSON | 세션의 `responding=0`, `last_response_at`. |
| `koguma hook session-start` | stdin: SessionStart JSON | T1 결과에 따라 쓴다(세션 id가 바뀔 때 잇기, 띄운 세션 표시). |

`src/hook/`은 stdin을 해석해 op `hook.prompt`(args: `{session_id, host, prompt, spawned?: boolean, parent_session_id?}`), `hook.stop`을 부르고, `cwd`와 `transcript_path`는 `local.db`에 따로 적는다(op `local.session`).

### 5.3 작업 세션용

| 명령 | 하는 일 | 결과 |
|---|---|---|
| `koguma session bind --session S --task T [--by inferred\|asked]` | 세션을 task에 연결하고 도착 처리(7.3). | 판정 객체(7.2) |
| `koguma session bind --session S --epic E --propose "작업 한 줄"` | 에픽에 연결(task 미정). 그 작업을 task 후보로 제안함에 넣는다(source `unassigned`). | 판정 객체 + `proposal` |
| `koguma session bind --session S --off-board --propose "새 일 한 줄"` | 보드 밖. 새 일을 제안함에 넣는다(source `off_board`, kind `epic`). | 판정 객체 + `proposal` + `mirror`(7.4) |
| `koguma session bind --session S --unrelated` | 보드와 무관하다고 선언. 전환을 만들지 않는다. | `{ok:true}` |
| `koguma session bind --session S --tidy` | 정리 대화로 표시. 전환을 만들지 않는다. | `{ok:true}` |
| `koguma switch reason --session S "사유" [--source inferred\|asked\|none]` | 이 세션에 도착한 가장 최근 전환(사유가 빈 것)에 사유를 붙인다. `none`이면 글 없이 닫는다. | `{switch}` |
| `koguma task next --session S "다음 행동" --why "이유"` | 연결된 task의 다음 행동을 덮어쓴다. 직전 값은 `prev_next`로. | `{task}` |
| `koguma task done --session S` | 연결된 task를 완료로. 사용자가 끝났다고 말했을 때만 부른다. | `{task, epic_last:boolean, epic}`. `epic_last`는 다 쪼갠 에픽의 마지막 task였다는 뜻이다. |
| `koguma task park --session S --next "..." --why "..." --resume-when "다시 올 계기"` | 연결된 task를 내려놓음으로. 사용자가 "여기까지"를 확인했을 때만. | `{task}` |
| `koguma epic done --session S` | 연결된 task의 에픽을 Done으로. `epic_last` 뒤 사용자가 확인했을 때만. | `{epic, closed_tasks}` |
| `koguma propose "한 줄" [--session S] [--kind epic\|task] [--epic E]` | 제안함에 넣기(source `found`, 세션이 없으면 `user`). | `{proposal, n}` |
| `koguma proposal adopt R --session S --done-when "끝의 조건" --project 이름 [--title ..] [--task-title ..]` | 자기가 낸 제안의 채택. 보드 밖 되묻기에 사용자가 "지금 한다"고 답했을 때만. kind가 `epic`이면 에픽과 첫 task를 만들고, `task`이면 그 에픽에 task를 만든다(`--done-when` 불필요). 세션은 만들어진 task에 연결된다. | 판정 객체 + `{epic, task}` |

`--session`이 붙은 `proposal adopt`는 그 세션이 낸 제안만 받는다(`not_allowed`).

### 5.4 편집용 (정리 대화, 사용자)

`--session` 없이 부른다. 작업 세션용 skill은 이 명령들을 알려 주지 않는다(Q-10: 관례).

| 명령 | 하는 일 |
|---|---|
| `koguma project add <이름>` · `project archive P` | |
| `koguma epic add --project <이름> --title .. --done-when .. [--status backlog\|todo] [--purpose ..]` | 프로젝트가 없으면 만든다. 기본 status는 `todo`. |
| `koguma epic edit E [--title ..] [--done-when ..] [--purpose ..] [--project 이름] [--split-done yes\|no]` | |
| `koguma epic move E --status backlog\|todo` | Doing, Done은 손으로 바꾸지 않는다. |
| `koguma epic done E` · `epic drop E` | 남은 task를 함께 버림으로 닫고 `closed_tasks`로 돌려준다(FR-18). |
| `koguma task add --epic E --title .. [--next .. --why ..]` | |
| `koguma task edit T [--title ..] [--next .. --why ..] [--resume-when ..] [--epic E]` | |
| `koguma task set T --state done\|drop\|park\|todo [--next .. --why ..] [--resume-when ..]` | 상태 전이 표(제안서 "상태 전이 규칙")에서 "없음"인 칸은 `not_allowed`. `park`는 `--resume-when`이 있어야 한다. `todo`는 버린 task의 되살림만. `now`와 `open`은 받지 않는다. |
| `koguma task delete T` · `epic delete E` | 잘못 만든 것을 없앤다. 행과 세션 목록을 지우고 연결된 세션은 `unbound`가 된다. |
| `koguma proposal adopt R --as epic --project 이름 --done-when .. [--title ..] [--task-title ..]` | 에픽과 첫 task. |
| `koguma proposal adopt R --as task --epic E [--title ..]` · `--into T` | 새 task, 또는 기존 task에 넣음(아무것도 만들지 않고 `adopted_ref`만). |
| `koguma proposal dump R` · `proposal drop R` | 덤프 칸으로 보냄, 버림. |
| `koguma dump add "북마크읽기,알고리즘풀기"` · `dump remove D` · `dump propose D "끝이 있는 일 한 줄"` | |
| `koguma sort queue` | 정리 대화가 하나씩 보여 줄 차례(8절). |
| `koguma seed candidates [--days 14]` | 처음 채우기의 재료(8절). |
| `koguma settings get` · `settings set <key> <value>` | |
| `koguma export [파일]` · `koguma import <파일>` | 원본의 표 전체를 JSON 한 묶음으로. `local.db`는 넣지 않는다. import는 비어 있는 원본에만 한다. |
| `koguma init` | 저장소를 만들고 설정의 첫 값을 넣는다. 이미 있으면 아무것도 하지 않는다. 다른 명령도 저장소가 없으면 스스로 만든다. |

## 6. 화면용 JSON (`koguma view`)

보드 화면(`koguma board`, 6.1절)은 이것만 읽는다. 필드를 더하는 것은 되지만 이름을 바꾸거나 빼려면 이 문서를 먼저 고친다.

```jsonc
{
  "rev": 123,
  "generated_at": "2026-12-16T06:30:00.000Z",
  "host": "mac",
  "n": { "total": 5, "open": 3, "proposals": 2, "unassigned": 1, "stale_park": 0 },
  // 사용자가 마지막으로 입력한 곳. 한 번도 없으면 null
  "now": { "kind": "task|unassigned|off_board", "project": "qua", "epic": "장기 task 추적기", "task": "sqlite 추적기 구상",
           "epic_id": "e3", "task_id": "t7", "session_id": "...", "since": "..." },
  // now.kind가 task가 아닐 때 마지막으로 보드 위에 있던 task. 없으면 null
  "last_board_task": { "task_id": "t7", "project": "qua", "epic": "...", "task": "..." },
  "trail": [   // 최근 것부터. 보드 화면은 앞의 몇 건만 보인다
    { "id": "s9", "at": "...", "kind": "switch|return|start",
      "from": { "kind": "task|unassigned|off_board", "project": "..", "epic": "..", "task": ".." } /* start면 null */,
      "to":   { "kind": "...", "project": "..", "epic": "..", "task": "..", "label": "보드 밖일 때 제안의 글" },
      "reason": "trace 보다가 추적기 구조가 떠오름" /* 없으면 null */, "reason_source": "inferred|asked|none|null" }
  ],
  "left_open": [   // 하다 만 task. 떠난 지 오래된 순이 아니라 최근에 떠난 순
    { "task_id": "t4", "project": "rest-api", "epic": "코드베이스 개선", "epic_id": "e1", "title": "trace 추적",
      "left_at": "...", "next_step": "...", "next_why": "...",
      "return": { "host": "mac", "here": true, "session_id": "...", "command": "cd '...' && claude --resume ..." } /* 세션이 없으면 null */ }
  ],
  "doing": [   // 착수한 에픽. 접지 않는다
    { "epic_id": "e1", "project": "rest-api", "title": "코드베이스 개선", "done_when": "...", "split_done": true,
      "progress": { "done": 1, "total": 5 },   // split_done이 false면 done은 null이고 total은 버리지 않은 task 수
      "unassigned": 1,   // 이 에픽의 task 미정 제안 수
      "tasks": [ { "task_id": "t3", "title": "설계 방향 정리", "state": "done|now|open|park|todo",
                   "next_step": null, "next_why": null, "resume_when": null } ]   // 버린 task는 빠진다. pos 순
    }
  ],
  "todo":    [ { "epic_id": "e5", "project": "olivvy", "title": "...", "task_count": 0 } ],
  "backlog": [ /* 같은 모양 */ ],
  "done":    [ { "epic_id": "e9", "project": "olivvy", "title": "...", "progress": { "done": 4, "total": 4 }, "closed_at": "..." } ],
  "proposals": [ { "id": "r2", "text": "북마크 요약 알림 봇", "kind": "epic|task", "source": "off_board|unassigned|found|dump|user",
                   "epic": null, "project": null, "created_at": "..." } ],   // 결정 대기 중인 것만
  "dump":   [ { "id": "d1", "text": "북마크읽기" } ],
  "parked": [ { "task_id": "t8", "project": "..", "epic": "..", "title": "문서화", "parked_at": "...", "stale": false,
                "next_step": "목차부터 적기", "resume_when": "구조 파악이 끝나면" } ],
  "counts": { "proposals": 2, "dump": 3, "parked": 1, "todo": 1, "backlog": 2, "done": 1 }
}
```

- `n.total = n.open + n.proposals + n.stale_park`. `n.unassigned`는 `n.proposals` 안에 들어 있는 수다. N을 세는 코드는 `src/board.ts`의 `countN` 하나뿐이다(NFR-16).
- `koguma board`는 400ms마다 rev를 보고 바뀌었으면 `view`를 다시 읽는다. 5초마다 한 번은 바뀌지 않았어도 읽어 안전망으로 삼는다. 읽지 못하면 마지막으로 읽은 내용을 그대로 두고 "닿지 못함" 표시를 한다(NFR-12). `koguma watch`는 다른 도구가 변화를 따라갈 때 쓰도록 남긴다.

### 6.1 보드 화면 (`koguma board`, `src/tui/`)

terminal 전체 화면(alternate screen)으로 보드를 본다. 읽기 전용이다. ink(React)로 그리고, ANSI를 직접 조립하지 않는다. escape sequence를 직접 쓰는 곳은 배경 질의(`src/tui/osc11.ts`) 하나다. hook과 다른 CLI 명령은 `src/tui/`와 ink, React를 import하지 않는다(`src/cli.ts`의 `board` 분기에서만 dynamic import).

#### 자료
- 화면은 `src/tui/source.ts`의 `Source { rev(): Promise<number>; view(): Promise<View> }`로만 읽는다. `board` 분기가 넣는 실제 구현은 rev를 `koguma watch`처럼 저장소의 `rev`로, 내용을 저장소 층의 `call('view')`로 읽는다. type은 `src/types.ts`의 `View`(6절)이고 화면은 `src/tui/view.ts`의 re-export로만 가져온다.
- 띄우기 전에 한 번 읽어 첫 frame부터 내용이 있다. 그 뒤 400ms마다 rev를 보고 바뀌었으면 다시 읽고, 5초마다 한 번은 바뀌지 않았어도 읽는다. 읽기는 한 번에 하나만 돈다(앞의 것이 끝나지 않았으면 그 주기는 건너뛴다). 읽지 못하면 마지막 내용을 그대로 두고 제목 띠에 `✕ 닿지 못함`을 보인다.
- 화면에 넣는 모든 글은 넣기 전에 한 함수(`tidy`)를 거친다: NFC로 정규화, 제어문자(C0, C1, DEL. 줄바꿈과 tab과 ESC 포함)를 빈칸으로, ZWJ와 variation selector(VS15, VS16)와 피부색 수식자를 제거. terminal마다 폭이 갈리는 글자를 없애 어느 terminal에서도 열이 맞게 하려는 것이다.

#### 화면의 틀
상자를 쓰지 않는다. 화면 바탕은 terminal의 배경 그대로 두고, 구역은 한 줄짜리 띠와 세로 가는 선으로 가른다.
- 위에서부터 제목 띠 한 줄, 빈 줄 하나(20줄 이상일 때), 본문, 도움말 띠 한 줄. 두 띠는 줄 전체를 `chrome` 바탕으로 칠한다.
- 구역은 머리 띠 한 줄로 시작한다: 왼쪽에 ` 영어 이름  한글 부제`, 오른쪽 끝에 두 자리 수(`02`). 바탕은 `bar`, focus된 구역의 머리 띠는 `barOn`.
- 나란한 열은 세로 가는 선 `│`로 가르고, 열 안쪽은 양옆 한 칸씩 비운다.
- 제목 띠: 왼쪽에 `KOGUMA`와 `지금  <project> / <task>  · <경과>째`(경과가 1분 안이면 `· 방금`). 보드 밖이면 `지금  보드 밖: <제안의 글>`(글은 `trail[0].to.label`에서), task 미정이면 `<project> / <에픽> (task 미정)`, 지금 자리가 없으면 `지금` 이하를 그리지 않는다. 오른쪽에 `정리할 것 NN`, 갱신 상태, 시각(`16:10`). 갱신 상태는 `● LIVE`(깜빡이지 않는다), 바뀐 직후 2초 동안 `↻ 갱신됨`, 읽지 못하면 `✕ 닿지 못함`. rev와 정리할 것의 내역은 보이지 않는다.
- 도움말 띠: 왼쪽에 키 안내. `tab 영역  │  ↑↓ 이동  │  c 명령 복사  │  r 새로 읽기  │  q 나가기`에서 폭이 모자라면 설명을 줄이고(`c 복사`, `r 읽기`), 다음에는 `tab`과 `↑↓`의 설명과 `r`을 빼고, 마지막에는 `t`와 `q`만 남긴다(넓은 화면에서는 `q`만). `t`는 좁은 화면에서만 보인다(`t TRAIL`, TRAIL을 보는 중이면 `t 보드`). 복사와 새로 읽기의 결과는 키 안내 자리에 2초 보인다. 오른쪽에는 본문에 구역이 없는 것의 수 `PROPOSALS NN   DUMP NN   PARKED NN`.

#### 구역
- **정리할 것**(머리 `LEFT OPEN  하다 만 task`, 수는 하다 만 task의 수): `view.left_open`. 항목 한 줄은 세 열이다: `▶`와 시간(6칸. 맨 앞 칸에 고른 표시 `▶`, 빈칸 하나, 시간을 3칸에 오른쪽 맞춤. 네 칸인 `방금`은 다음 열 쪽으로 한 칸 넘친다) | 자리 `project / 제목`(남은 폭의 42%) | `다음  <다음 행동>`(없으면 `다음 행동이 없습니다`). 고른 항목(펼침 1 이상이면 모든 항목)은 자리 열 아래에 `왜`와 `↩ 돌아갈 명령`을 편다. 명령은 자르지 않고 꺾으며, 명령이 없으면 `세션 xxxxxxxx`(다른 머신의 세션이면 `(host)`를 붙인다)나 `돌아갈 세션이 없습니다`. 하다 만 task가 없으면 `하다 만 task가 없습니다`.
  - 같은 구역 안에 빈 줄 하나와 소제목(띠 없는 굵은 글과 수)을 두고 `STALE  오래 내려놓은 task`(`view.parked` 가운데 `stale`인 것. 항목은 자리와 `다음`, 고르면(펼침 1 이상이면 모두) 아래에 `계기`)와 `PROPOSALS  제안`(`view.proposals`. 한 줄씩 `시간 | 글 | 에픽 제안|task 제안`)을 잇는다. 0건이면 소제목도 그리지 않는다.
- **DOING**(머리 `DOING  착수한 에픽`): 에픽을 열로 놓는다. 열 수는 구역 폭 108칸 이상이면 3, 70칸 이상이면 2, 그 아래는 1이다. 자료 순서대로 왼쪽에서 오른쪽으로 채우고 다음 가로 줄은 다시 첫 열부터다(자리는 에픽 수와 열 수로만 정해진다). 열 사이는 `│`, 가로 줄 사이에는 가는 선 `─` 한 줄을 두며 그 선의 세로선 자리는 아래 줄에도 세로선이 있으면 `┼`, 없으면 `┴`다. 에픽이 없으면 `착수한 에픽이 없습니다`.
  - 에픽 한 열: 머리 줄(`project  제목` 왼쪽, 진척 오른쪽: 다 쪼갰으면 `1/4`, 쪼개는 중이면 `task N`), `끝의 조건  …`, 쪼개는 중이면 `쪼개는 중  진척은 다 쪼갠 뒤에`, 가는 선 한 줄(진척 막대를 겸해 끝낸 몫만 `━`), task 줄들, `unassigned`가 있으면 `+ task 미정 N건`. task가 없으면 `task가 없습니다`.
  - task 줄은 `라벨  제목`이다. 라벨은 6칸 열의 `NOW`, `OPEN`, `PARK`, `TODO`, `DONE`. 그 아래 라벨 열을 비우고 메모를 붙인다: NOW는 `→ 다음 행동`, OPEN은 `다음`과 `왜`, PARK는 `다음`과 `계기`.
  - 에픽과 제목이 같은 하나뿐인 task는 제목 줄을 생략하고 라벨 줄에 첫 메모를 바로 붙인다. 메모도 없으면 라벨 옆에 제목을 둔다.
- **접힌 표**: `TODO  다음에 할 에픽`, `BACKLOG  언젠가 할 에픽`, `DONE  끝낸 에픽` 세 구역. 저마다 머리 띠(focus를 받지 않는다)와 한 줄씩의 항목(`project / 제목` 왼쪽, `N tasks`나 `4/4` 오른쪽)이고, 0건이면 `없음`. 한 가로 줄에 놓는 구역 수는 폭 96칸 이상(rail 배치에서는 120칸 이상)이면 3, 64칸 이상이면 2, 그 아래는 1이다. DONE은 8개까지(넘으면 `외 N개`) 보인다. PARKED와 DUMP는 구역으로 그리지 않고 도움말 띠의 수로만 보인다(오래 내려놓은 task는 STALE에, 착수한 에픽의 내려놓은 task는 DOING에 보인다).
- **TRAIL**(머리 `TRAIL  최근 전환`): 한 건은 `시각 기호 도착지` 한 줄이다. 시각은 5칸(오늘이면 `15:58`, 아니면 `22h` 같은 경과), 기호는 `⇄` switch, `↩` return, `▶` start. 도착지는 `project / task`(보드 밖이면 `보드 밖: <글>`). 출발지가 바로 앞 건의 도착지와 다르면 `← <출발지>` 한 줄, 사유가 있으면 `“사유”` 한 줄(사유를 기다리는 switch면 `사유 대기`. 보드 밖으로 간 전환에는 붙이지 않는다). 다 들어가면 항목 사이에 빈 줄을 두고(rail 배치에서는 사유를 두 줄까지 꺾는다), 넘치면 빈 줄 없이 촘촘하게 놓는다. 좁은 화면에서 `t`로 본 TRAIL의 안쪽 폭이 90칸 이상이면 한 건을 한 줄 표(`시각 | 출발지 → 도착지 | 사유`)로 놓는다. 전환이 없으면 `아직 기록된 전환이 없습니다`.
- 구역에 가린 줄이 있으면 머리 띠는 그대로 두고 창의 첫 줄에 `↑ N줄 위`, 마지막 줄에 `↓ N줄 더`를 보인다.
- 시간의 형식은 `방금`, `12m`, `2h`, `22h`(48시간 안), `3d`. id(t7, e6, r2)는 화면에 보이지 않는다.
- 쓰는 기호는 `→ ← ↩ ⇄ ▶ ● ↻ ✕ │ ─ ━ ┼ ┴ ↑ ↓ · “ ”`뿐이다. 모두 한 칸 폭이다.
- 모든 줄은 폭을 넘지 않는다. 넘는 글은 `…`로 자른다(ink의 `truncate-end`). 돌아갈 명령과 펼침에서 다 보이는 글만 꺾으며, 그 줄 수를 알려고 폭을 직접 잰다(ink와 같은 판의 string-width).

#### 배치
- **rail**(100칸 이상에서 먼저 해 본다): TRAIL이 오른쪽에서 본문 전체 높이를 쓰는 한 열이다. 폭은 전체의 0.32를 반올림해 40~56칸으로 자르고, 나머지(세로선 한 칸을 뺀 것)가 왼쪽이다. 왼쪽에 정리할 것, DOING, 접힌 표를 위에서 아래로 쌓는다. 왼쪽이 펼침 0으로 다 들어갈 때만 쓴다. 그래서 rail에서는 왼쪽에 가린 줄이 없다.
- **band**(100칸 이상에서 rail이 안 될 때): 위에 정리할 것(폭의 60%)과 TRAIL을 세로선으로 나란히 두고, 그 아래에 DOING과 접힌 표가 전체 폭을 쓴다.
- **좁은 화면**(100칸 미만): 정리할 것과 그 아래 보드를 한 줄기로 쌓고 TRAIL은 숨긴다. `t`로 줄기와 TRAIL(전체 폭)을 바꿔 본다.
- 화면이 60칸이나 12줄보다 작으면 내용 대신 "화면이 너무 작습니다" 안내만 그린다.

#### 높이
- 그리는 줄 수는 늘 rows와 같다. 본문은 rows에서 두 띠와 제목 띠 아래 빈 줄을 뺀 높이다.
- 머리 띠 아래 빈 줄: LEFT OPEN과 TRAIL은 20줄 이상이면 둔다(focus된 밝은 띠와 고른 줄이 붙어 한 덩이로 보이지 않게). DOING과 접힌 표의 머리 아래와 구역 사이(정리할 것과 DOING 사이)의 빈 줄은 30줄 이상이면 둔다.
- 정리할 것의 높이는 가장 길게 펼쳐지는 항목을 골랐을 때를 기준으로 정한다(고른 항목이 바뀔 때 아래가 밀리지 않게).
- **펼침**: 남는 줄은 접혀 있던 내용을 펴는 데 먼저 쓴다. 펼침 1은 정리할 것의 모든 항목이 `왜`와 `↩`를 편다. 펼침 2는 거기에 에픽의 `끝의 조건`(3줄까지), task 제목(2줄까지), 메모(6줄까지)를 꺾어 다 보인다(펼침 1 이하에서는 끝의 조건과 제목은 한 줄, 메모는 두 줄이고 PARK의 메모는 한 줄). 펼침 3은 거기에 DONE을 다 보이고, 제목이 잘리지 않으면 끝낸 때(`30h`)를 붙인다.
- rail은 펼침 3, 2, 1, 0 가운데 왼쪽에 들어가는 가장 높은 것을 고른다. 머리 아래 빈 줄을 둔 채로 펼침 0도 들어가지 않으면 DOING과 접힌 표의 머리 아래 빈 줄과 구역 사이 빈 줄을 빼고 다시 고른다(LEFT OPEN과 TRAIL 머리 아래 빈 줄은 남긴다). 그래도 들어가지 않으면 band다.
- 고르고도 남는 줄은 정리할 것과 DOING 사이, DOING의 에픽과 접힌 표 사이에 두 줄까지 두고, 나머지는 맨 아래 구역이 도움말 띠까지 늘어난다. 늘어난 줄은 바로 위 줄의 세로선만 남겨 세로선이 바닥까지 내려온다.
- band는 위 줄(정리할 것과 TRAIL, 7줄 이상)과 보드가 다 들어가면 rail처럼 펼침과 남는 줄을 쓴다. 다 들어가지 않으면 위 줄은 필요한 높이를 쓰되 보드가 첫 가로 줄의 에픽과 접힌 표의 머리를 보일 자리를 남긴다(그래도 본문의 45%까지는 위 줄이 쓴다). 보드가 다 들어가고 남는 줄은 위 줄에 준다.
- 좁은 화면의 정리할 것도 같은 방식으로 보드의 자리를 남기되 본문의 45%까지는 쓰고, 60%를 넘지 않는다.

#### 영역과 focus
- focus를 받는 영역은 정리할 것(LEFT OPEN, STALE, PROPOSALS), BOARD(DOING 이하), TRAIL 셋이다. 좁은 화면에서는 보이는 영역만 돈다(줄기에서는 정리할 것과 BOARD, TRAIL을 볼 때는 TRAIL). `tab`과 `shift+tab`으로 돈다.
- focus된 영역은 첫 머리 띠(LEFT OPEN, DOING, TRAIL)를 `barOn`으로 그린다.
- 정리할 것은 항목 단위로 고른다. 고른 항목은 맨 앞 칸에 `▶`, 정리할 것에 focus가 있으면 그 항목의 첫 줄을 열 폭 전체(양옆 여백 포함) `sel`로 그린다(focus가 다른 영역이면 `▶`만). 선택은 순서가 아니라 항목(task_id, proposal id)을 따라가고, 그 항목이 사라지면 같은 자리의 항목으로 간다. BOARD와 TRAIL은 줄 단위로 scroll한다.

#### 키
`tab`/`shift+tab` 영역, `↑ ↓`/`j k` 이동, `PgUp PgDn`/`space`, `g G`, `c` 고른 하다 만 task의 돌아갈 명령 복사(pbcopy), `t` TRAIL 바꿔 보기(좁은 화면), `r` 새로 읽기, `q`/`Ctrl+C` 나가기. 한 덩어리로 들어온 여러 키는 모두 차례로 처리한다. 단 키가 아닌 글자가 하나라도 섞인 덩어리(붙여 넣은 글, terminal이 늦게 보낸 답)는 통째로 버린다. 나갈 때(q, signal)는 ink가 alternate screen을 풀고 cursor와 terminal 설정을 되돌린다.

#### 강조
위계는 밝기 세 단계와 띠로 만든다. 색(hue)은 project 이름(`accent`)과 상태에만 쓴다.

| 요소 | 역할 |
|---|---|
| `KOGUMA`, 머리 띠의 영어 이름(LEFT OPEN은 focus일 때만), 소제목, 자리(`project / 제목`)의 제목, 에픽 제목, NOW와 OPEN task의 제목, 제안의 글, `▶`, 키 안내의 키 | `strong` 굵게 |
| project 이름 | `accent` |
| 다음 행동, 왜, 계기의 본문, 돌아갈 명령, PARK와 TODO task의 제목, TODO와 BACKLOG 에픽의 제목, 진척 수, 머리 띠의 수, 시각, 진척 막대의 끝낸 몫, 키 안내의 설명, `PARK` 라벨 | `text` |
| 머리 띠의 한글 부제, `/`, 시간, `지금` `다음` `왜` `↩` `→` `←` 같은 낱말, `끝의 조건`과 그 글, TRAIL의 시각과 기호와 출발지와 사유, DONE task와 DONE 에픽, `N tasks`, 도움말 띠의 구역 이름, `↑ N줄 위` `↓ N줄 더`, 안내 글, `TODO`와 `DONE` 라벨 | `faint` |
| 세로선, 가로 가는 선, 진척 막대의 남은 몫 | `line` |
| `NOW` 라벨, `● LIVE`, `↻ 갱신됨` | `ok` |
| `LEFT OPEN` 머리, `OPEN` 라벨, `정리할 것 NN`(0이면 `faint`), `사유 대기`, `쪼개는 중` | `warn` |
| `✕ 닿지 못함` | `bad` |

| 바탕 | 칠하는 곳 |
|---|---|
| `chrome` | 제목 띠와 도움말 띠(줄 전체) |
| `bar` | 구역 머리 띠, 접힌 표의 머리 띠 |
| `barOn` | focus된 영역의 머리 띠 |
| `sel` | 정리할 것에 focus가 있을 때 고른 항목의 첫 줄 |

굵게는 `strong`에만 쓴다. 바탕 위의 글은 그 바탕에 맞춘 색을 쓴다(아래 theme).

#### theme
- 색은 값이 아니라 역할로 쓴다. 글자의 역할은 `strong`, `text`, `faint`, `line`, `ok`, `warn`, `bad`, `accent`, 바탕의 역할은 `chrome`, `bar`, `barOn`, `sel`이다. component는 hex를 직접 쓰지 않고 theme의 `fg(역할, 바탕)`과 `bg(바탕)`만 쓴다(`src/tui/theme.ts`).
- `dark`와 `light`에서는 화면의 모든 보이는 글자에 theme의 fg를 준다. terminal의 기본 글자색에 맡기는 글자가 없다. 바탕은 위 표의 네 곳만 칠한다.
- 내장 palette(값은 배경 `#060A07`과 `#1A1B26`, light는 흰 배경에서 WCAG 대비를 재서 정했다. strong 13 이상, text 8 이상, faint 4~6, line 2~3, 이웃한 단계끼리 1.5배 이상, ok, warn, bad, accent는 4.5 이상. `test/tui/theme.test.ts`가 다시 계산한다):

  | | strong | text | faint | line | accent | ok | warn | bad | sel fg / bg | sel 위 faint |
  |---|---|---|---|---|---|---|---|---|---|---|
  | `dark`(기본) | `#F2F2F2` | `#B8B8B8` | `#858585` | `#5C5C5C` | `#8CC4EC` | `#6CCB7E` | `#E5B454` | `#F0706A` | `#0B0B0B` / `#D0D0D0` | `#4A4A4A` |
  | `light` | `#111111` | `#3A3A3A` | `#767676` | `#A6A6A6` | `#1F64A6` | `#1A7F37` | `#9A6700` | `#CF222E` | `#FFFFFF` / `#3A3A3A` | `#C4C4C4` |

- 띠의 색: `bar`와 `chrome`은 terminal의 배경색에 dark는 흰색 13%, light는 검정 9%를 섞은 색이다. 배경색을 모르면(묻지 않았거나 답이 없으면) dark는 `#0B0B0B`, light는 `#FFFFFF`를 배경으로 친다. `barOn`과 `sel`은 palette의 sel bg다.
- 바탕 위의 글: `sel`과 `barOn` 위에서는 sel fg(`faint`와 `line`은 sel 위 faint)를 쓰고 `strong`은 굵게 둔다. `bar`와 `chrome` 위에서는 역할의 색을 `strong` 쪽으로 1/20씩 옮겨 그 띠와의 대비가 4.5 이상(`faint`는 4.0 이상)이 되는 첫 색을 쓴다.
- `terminal`: 색 값과 바탕색을 쓰지 않는다. strong은 굵게, text는 기본 글자색, faint와 line은 dim, ok, warn, bad, accent는 ANSI green, yellow, red, cyan. `chrome`, `barOn`, `sel`은 inverse이고 그 위의 글에는 색과 dim을 쓰지 않는다(strong의 굵게는 남는다). `bar`는 밑줄이다. `NO_COLOR`(값이 비어 있지 않을 때)나 `--no-color`면 이 theme에서 ANSI 색까지 뺀다(굵게, dim, inverse, 밑줄은 남긴다).
- 고르는 순서: `--theme <dark|light|terminal|auto>` > 환경 변수 `KOGUMA_THEME` > 설정 `theme` > `auto`. 모르는 이름은 어느 자리에 있든 `koguma board: 모르는 theme입니다 ...`를 stderr에 쓰고 exit 2. `NO_COLOR`와 `--no-color`는 이 순서보다 앞선다.
- 설정은 `koguma settings set theme <dark|light|terminal|auto>`. 값의 목록은 ops가 `src/tui/`를 읽지 않도록 `src/narrow.ts`의 `THEME_CHOICES`에 있다. schema에 첫 값의 행이 없어 처음 정할 때 행을 만들며, 그 전에는 `settings get`에 나오지 않는다(없으면 `auto`).
- 배경 질의: stdin과 stdout이 tty면 terminal에 배경색을 묻는다. `auto`는 `--once`여도 묻고 답의 밝기로 text의 대비가 더 큰 쪽(dark나 light)을 고른다(답이 없거나 tty가 아니면 dark). `dark`와 `light`는 살아 있는 화면에서만 물어 띠의 색을 계산한다. `terminal`(`NO_COLOR` 포함)은 묻지 않는다. 묻는 법: OSC 11 질의 뒤에 DA1(`ESC [ c`)을 이어 보내고 DA1의 답이 올 때까지 읽는다. terminal은 차례대로 답하므로 DA1의 답이 오면 OSC 11의 답은 이미 왔거나(그 색) 오지 않는다. 둘 다 1초 안에 답이 없으면 답이 없는 것으로 친다. 답은 ink처럼 `readable`과 `read()`로 읽고, 끝나면 stdin을 `pause()`가 아니라 `unref()`로 놓는다(ink가 raw mode를 켤 때 `ref()`로 이어받는다).
- 사용자가 색을 덮어쓰는 설정은 없다.

#### `--once`
`koguma board --once [--cols N] [--rows N] [--theme 이름] [--no-color]`는 한 장을 그려 stdout에 내고 끝낸다. tty가 아니어도 같다. 기본 크기는 tty면 그 크기, 아니면 120×40. alternate screen과 입력 처리를 쓰지 않는다. 테스트와 문서의 그림이 이것으로 화면을 뜬다. `FORCE_COLOR=3`을 늘 정하므로 pipe로 보내도 색과 굵게가 나간다(색을 빼는 길은 `NO_COLOR`와 `--no-color`). `--once`의 `dark`와 `light`는 배경을 묻지 않아 띠가 기본 배경(`#0B0B0B`, `#FFFFFF`) 기준이다(`auto`는 tty면 물은 배경 기준).

#### ink로 그릴 때 지킬 것
- render option은 `alternateScreen: true`, `incrementalRendering: false`(true면 폭을 줄이는 resize 뒤에 옛 폭으로 그린 줄이 화면에 남는다), `exitOnCtrlC: true`, `patchConsole: false`. alternate screen과 cursor의 진입과 복구는 ink에 맡기고 직접 쓰지 않는다.
- 그리는 높이는 늘 rows 이하다. 넘치면 갱신마다 화면 전체를 지워 깜박인다. 화면 한 장은 `layout`(순수 함수)이 줄마다 고정 폭 칸의 나열로 만들고, 한 줄의 칸 폭을 더하면 cols다. 목록은 보이는 줄만 잘라 넣는다. 줄마다 고정 폭 Box, 고정 폭 Box에는 `flexShrink={0}`.
- 바탕을 칠하는 칸은 칸 폭 전체를 글로 채운 Text 하나로 그리고, 그 안의 조각마다 바탕 style을 다시 준다. 바탕 없이 빈 Box를 두면 바탕이 끊기고, 바깥 Text에 준 dim은 terminal theme에서 줄 전체로 번진다.
- `useInput`의 `input`은 여러 글자일 수 있으므로 글자마다 처리한다(위 "키"의 덩어리 규칙).
- `NO_COLOR`는 앱이 처리한다(ink는 무시한다). 색 수준은 `FORCE_COLOR=3`으로 고정한다(truecolor가 낮춰지지 않게).
- ink와 React를 읽기 전에 `NODE_ENV=production`과 `FORCE_COLOR`를 정한다(`src/tui/env.ts`). tsc는 JSX를 쓰는 module의 맨 위에 `react/jsx-runtime` import를 넣으므로, 진입(`src/tui/main.ts`)에는 JSX를 쓰지 않고 `env.ts`를 먼저 import한다.
- tty가 아니거나 `--once`면 `renderToString`으로 그리고, component는 크기를 prop으로 받는다.
- 개발과 시험: `npm run build` 뒤 `node build/src/tui/dev/main.js <typical|empty|many|nasty|파일.json> [--once ...] [--theme ...]`. fixture의 글은 모두 지어낸 것이다.

## 7. hook의 판정

제안서 "전환 추적"의 "입력마다의 판정 순서"를 MVP로 좁힌 것이다. op `hook.prompt`가 한 transaction으로 한다.

### 7.1 순서

입력: `{session_id, host, prompt, spawned, parent_session_id}`.

1. **세션 행.** 없으면 만든다. `spawned`이면 kind `spawned`, 부모의 `place`, `epic_id`, `task_id`를 물려받고 `task_session`에 더한다. 아니면 kind `user`, place `unbound`.
2. **전환을 만들지 않는 세션.** kind가 `spawned`, `unrelated`, `tidy`이면 `last_input_at`만 고치고 verdict `skip`으로 끝낸다. FOCUS도 건드리지 않는다.
3. **긴 공백.** kind가 `user`인 세션들의 `last_input_at` 가운데 가장 늦은 값 L을 본다. L이 있고 `now - L > idle_gap_hours`이면 state가 `now`인 task를 모두 `open`(`left_at = L`)으로 바꾸고 `started = true`로 둔다.
4. 이 세션의 `last_input_at = now`, `responding = 1`.
5. **아직 연결하지 않은 세션**(place `unbound`). verdict `unbound`. FOCUS는 아직 바꾸지 않는다. agent가 입력과 보드를 대조해 `session bind`를 부르면 그때 도착 처리가 일어난다. `started`였으면 세션 행에 표시해 두어(`session.pending_start = 1`) bind 때 "새로 시작"으로 기록한다.
6. **연결된 세션.** FOCUS와 같은 곳이면(7.3의 비교) FOCUS의 `session_id`만 고치고 verdict `same`. `started`인데 이 세션의 task가 방금 `open`이 되었으면 도착 처리를 한다(verdict `start`). 다른 곳이면 도착 처리(7.3)를 하고 그 결과의 verdict(`switch`, `return`, `start`)를 돌려준다.

### 7.2 판정 객체

`hook.prompt`, `session.bind`, `proposal.adopt`(세션용)가 같은 모양을 돌려준다.

```jsonc
{
  "verdict": "skip|unbound|same|switch|return|start",
  "session": { "id": "...", "kind": "user", "place": "task", "bound_by": "inferred" },
  "here": { "kind": "task|unassigned|off_board", "project": "..", "epic": "..", "epic_id": "e1", "task": "..", "task_id": "t4",
            "state_before": "open", "next_step": "...", "next_why": "...", "resume_when": null },   // unbound, skip이면 null
  "from": { "kind": "task", "project": "..", "epic": "..", "task": "..", "task_id": "t7", "minutes_ago": 38,
            "left_open": true /* 떠나온 task가 하다 맒이 되었는가. 일하는 중이라 그대로면 false */ },   // 전환이 아니면 null
  "switch_id": "s9",        // 기록된 전환. 없으면 null
  "needs_reason": true,     // verdict가 switch이고 from이 있을 때만 true
  "n": { "total": 4, "open": 3, "proposals": 1, "unassigned": 0, "stale_park": 0 },
  "board": { /* verdict가 unbound일 때만: agent가 task를 고를 재료 */
    "doing": [ { "epic_id": "e1", "project": "..", "title": "..", "done_when": "..",
                 "tasks": [ { "task_id": "t4", "title": "..", "state": "open" } ] } ],
    "other": [ { "epic_id": "e5", "project": "..", "title": "..", "status": "todo|backlog|done", "tasks": [ ... ] } ]
  }
}
```

### 7.3 도착 처리 (`src/board.ts`의 `arrive`)

"세션 S가 곳 P에 도착했다"를 처리한다. `hook.prompt`의 6번, `session.bind`, 세션용 `proposal.adopt`가 부른다.

- **같은 곳인가.** P와 FOCUS가 둘 다 kind `task`이면 `task_id`로 비교한다. 그 밖에는(task 미정, 보드 밖) `session_id`로 비교한다. 종류가 다르면 다른 곳이다.
- FOCUS가 없으면(처음) 전환을 기록하지 않고 아래의 "도착한 쪽"만 한다. verdict는 `same`.
- **떠나온 쪽.** FOCUS가 task이고 그 task의 state가 `now`이면: 그 task에 연결된 세션 가운데 일하는 중인 것(`responding = 1`이거나 `last_response_at`이 `wait_grace_min` 안)이 있으면 그대로 두고, 없으면 `open`(`left_at = now`)으로 바꾼다(FR-25). `park`, `done`, `drop`은 건드리지 않는다.
- **도착한 쪽.** P가 task이면: 직전 state를 `state_before`와 `session.bind_from_state`에 적고, state를 `now`로 바꾼다(`left_at`, `parked_at`, `closed_at`을 비운다). `task_session`을 더하거나 `last_at`을 고친다. 에픽의 status가 `doing`이 아니면 `doing`으로 바꾼다(`done`이었어도). P가 task 미정이면 에픽만 `doing`으로.
- **전환의 종류.** `started`(또는 `pending_start`)이면 `start`: from은 비우고 사유는 묻지 않는다. `state_before`가 `open` 또는 `park`이면 `return`: 사유를 묻지 않는다. 그 밖은 `switch`: `needs_reason = true`.
- `switch` 행을 넣고(`trail_keep`을 넘는 오래된 행은 지운다) FOCUS를 P로 바꾼다.

같은 세션이 다른 task로 다시 연결하는 것(FR-55, 세션 안에서 다른 일을 꺼냄)도 `session.bind`가 같은 도착 처리로 다룬다. 세션이 옮겨 갔으므로 떠나온 task에 그 세션은 더 이상 "일하는 중인 세션"이 아니다.

### 7.4 보드 밖의 거울

`session bind --off-board`의 결과에 더해진다(FR-26).

```jsonc
"mirror": {
  "last_board_task": { "task_id": "t7", "project": "qua", "epic": "..", "task": "sqlite 추적기 구상", "minutes_ago": 12,
                       "next_step": "..", "return": { "host": "mac", "here": true, "session_id": "..", "command": ".." } },   // 없으면 null
  "doing_epics": 3, "open_tasks": 3, "n_total": 5
},
"proposal": { "id": "r4", "text": "북마크 요약 알림 봇" }
```

### 7.5 agent에게 넘기는 것 (`src/hook/`, skill)

hook은 사실만 넘기고, 사용자에게 하는 말은 agent가 답변 안에서 한다(Q-17). verdict마다 agent가 할 일(문장은 `src/hook/`과 skill이 정한다. 제안서 W3이 기준이다):

| verdict | agent에게 넘기는 것 | agent가 하는 일 |
|---|---|---|
| `skip` | 없음 | 없음 |
| `unbound` | 세션 id, 보드의 task 목록, bind 명령의 모양 | 입력과 대조해 조용히 `session bind`. 후보가 여럿이면 묻는다(W3 d). 에픽만 맞으면 `--epic --propose`. 보드에 없는 일이면 `--off-board --propose` 뒤 요청을 처리하기 전에 거울을 말하고 되묻는다(W3 c). 명령어 하나를 묻는 것 같은 짧은 일이면 `--unrelated`. bind의 결과가 `switch`이고 `needs_reason`이면 아래 `switch`와 같다. |
| `same` | 세션 id, 연결된 task의 제목 한 줄 | 없음. 입력이 다른 일로 읽히면 다시 bind하고, 확신이 없으면 묻는다(W3 f). |
| `switch` | 떠나온 task와 경과 시간, N, `switch reason` 명령 | 입력에서 사유가 읽히면 조용히 적는다. 읽히지 않으면 요청을 처리한 뒤 답변 끝에서 한 번 묻는다(W3 b). 다음 입력이 답으로 읽히지 않으면 `--source none`으로 닫는다. |
| `return`, `start` | 연결된 task의 다음 행동과 이유 | 답변에서 다음 행동부터 다룬다(W3 e). 묻지 않는다. |

언제나: 사용자가 끝났다고 말하면 `task done`(결과가 `epic_last`이면 에픽도 끝났는지 한 번 묻는다), "여기까지"라고 하면 세 줄(여기까지, 여기부터, 왜)을 보여 주고 확인받은 뒤 `task park`. 다음 행동을 언제 갱신하는가(FR-57)는 T1 실험 결과로 정한다.

## 8. 정리 대화와 처음 채우기

정리 대화는 사용자가 skill `koguma-sort`로 여는 별도 세션이다. 이 세션은 맨 먼저 `session bind --tidy`를 부른다.

`koguma sort queue`의 결과:

```jsonc
{
  "n": { ... },
  "items": [   // 하다 만 task(오래 떠난 순), 제안(오래된 순, task 미정 포함), 오래 내려놓은 task 순
    { "kind": "open_task", "task_id": "t4", "project": "..", "epic": "..", "title": "..", "left_at": "..",
      "next_step": "..", "next_why": "..", "return": { ... },
      "choices": [ { "key": 1, "label": "이어서 한다", "do": null },            // 상태를 바꾸지 않는다. 돌아가는 방법을 보여 준다
                   { "key": 2, "label": "내려놓는다", "do": "task set t4 --state park --resume-when <다시 올 계기>" },
                   { "key": 3, "label": "완료", "do": "task set t4 --state done" },
                   { "key": 4, "label": "버린다", "do": "task set t4 --state drop" } ] },
    { "kind": "proposal", "id": "r2", "text": "..", "proposal_kind": "epic|task", "source": "..", "epic": null,
      "choices": [ 채택한다(새 에픽), 채택한다(새 task), 기존 task에 넣는다, 덤프 칸으로 보낸다, 버린다 중 그 제안에 맞는 것 ] },
    { "kind": "stale_park", "task_id": "t8", ..., "parked_at": "..", "resume_when": "..",
      "choices": [ 이어서 한다, 계속 내려놓는다(`task set t8 --state park --resume-when ..`, parked_at을 다시 센다), 완료, 버린다 ] }
  ],
  "tail": [ /* 결정이 끝난 자리의 오래된 것. MVP에서는 빈 배열 */ ]
}
```

task의 선택지에는 항상 완료와 버림이, 제안의 선택지에는 항상 버림이 있다(FR-42). 정리 대화는 항목을 하나씩 보여 주고 번호로 고르게 하며, 10개 또는 10분에 닿으면 끝낸다(FR-43).

처음 채우기(여정 1): `koguma seed candidates`는 이 머신의 최근 Claude Code transcript 목록에서 `{cwd, project_guess(폴더 이름), sessions: [{session_id, last_at, first_prompt(앞 80자)}]}`를 폴더별로 묶어 돌려준다. `local: true`이며 보드에 아무것도 쓰지 않는다. 정리 대화가 이것으로 에픽 후보를 뽑아 보여 주고, 사용자가 번호로 고르고 끝의 조건을 한 줄 말하면 `epic add`와 `task add`를 부른다.

## 9. 테스트

- `npm test`(`npm run build` 뒤 `node --test "build/test/**/*.test.js"`). type 검사는 `npm run typecheck`. 각 테스트는 `test/helper.ts`의 `fresh()`로 빈 저장소를 만들고 `call`로 op를 부른다. 시각은 `at("2026-12-16T09:00:00Z")`나 `later(분)`으로 옮긴다. 예시는 `test/base.test.ts`.
- 주인마다 자기 op의 테스트를 쓴다. 상태 전이 표의 칸, 판정 순서의 가지, 글자 수 제한, 권한(세션용 adopt)을 포함한다.
- 실제 Claude Code 세션으로 여정을 돌리는 것은 통합 단계에서 한다.

## 10. Claude Code와의 연결 (T1 실험 결과 반영)

근거: `/Users/user/.local/state/qua/olivvy-board/20261216-ptm-mvp.T1.result.md`(이 Mac의 Claude Code 2.1.348에서 실측). 이 절이 5.2절과 7.5절의 빈 곳을 채우고, 어긋나면 이 절이 맞다. 주인은 [C]다.

### 10.1 묶음

`plugin/` 폴더 하나가 Claude Code plugin이다: `hooks/hooks.json`, 작업 세션용 규칙, 정리 대화를 여는 command 또는 skill. hook의 command는 `koguma hook <이름>`을 부른다(`koguma`가 `PATH`에 없을 때를 위해 plugin 안의 얇은 wrapper가 `~/.local/bin/koguma`와 repo의 `dist/bin/koguma.js`를 찾는다). 모든 hook에 `"timeout": 3`을 적는다. 개발과 검사는 `claude --plugin-dir <repo>/plugin`으로 하고, 사용자 설정(`~/.claude` 아래)에 등록하는 것은 설치 단계에서만 한다.

### 10.2 hook마다 하는 일

모든 hook: 환경 변수 `KOGUMA_INNER=1`이면 곧바로 끝낸다(요약용 `claude -p`의 재귀 방지). 무슨 일이 있어도 exit code 0이다(exit 2는 사용자의 입력을 막고 지운다). 입력에 `agent_id`가 있으면(subagent 안의 event) 아무것도 하지 않는다.

| hook | 하는 일 |
|---|---|
| SessionStart | `local.session`으로 `cwd`, `transcript_path`, `CLAUDE_PID`를 이 머신에 적는다. 세션의 kind를 정한다(10.3). `source`가 `clear`이면 같은 `CLAUDE_PID`의 직전 세션을 찾아 `session.continue`로 잇는다. 작업 세션용 규칙(10.5)을 `additionalContext`로 한 번 싣는다(kind가 `user`일 때만). |
| UserPromptSubmit | `prompt`가 사용자가 친 것이 아니면(`<task-notification>`으로 시작하는 background 작업 알림, teammate나 다른 세션의 메시지 등 Claude Code가 넣는 형식) 아무것도 하지 않는다. 아니면 `hook.prompt`를 부르고 verdict를 agent용 문맥으로 바꿔 `hookSpecificOutput.additionalContext`로 낸다. `systemMessage`는 쓰지 않는다(화면에 따로 그리는 요소를 두지 않는다, Q-17). |
| Stop | `background_tasks`에 `running`이 없을 때만 `hook.stop`을 부른다(Stop은 일이 끝났다는 뜻이 아니다). `last_assistant_message`의 앞 4000자를 이 머신의 `local.db`에만 적는다(덮어쓴다). agent를 한 턴 더 돌리지 않는다. |
| Interrupt | `hook.stop`과 같다(Esc로 끊으면 Stop이 돌지 않는다). |
| SessionEnd | `hook.stop`과 같다. |

### 10.3 세션의 kind

SessionStart에서 차례로 본다. 맞으면 `hook.prompt`에 `spawned: true`(와 알면 `parent_session_id`)를 넘긴다.
1. 환경 변수 `KOGUMA_PARENT_SESSION`이 있다(띄우는 쪽이 붙이는 표지. `rex window new --env KOGUMA_PARENT_SESSION=$CLAUDE_CODE_SESSION_ID ...`가 hook 환경까지 전달되는 것을 확인했다).
2. `CLAUDE_CODE_ENTRYPOINT=sdk-cli`이거나 `CLAUDE_CODE_SESSION_ATTENDED=0`이다(`claude -p`).
3. `CLAUDE_PID`의 조상 process에 다른 `claude`가 있다(부모의 session id는 `~/.claude/sessions/<pid>.json`에서 얻는다. 문서에 없는 내부 형식이므로 읽지 못하면 부모 없이 `spawned`로만 둔다). 조상을 따라가다 `claude bg-pty-host`를 만나면 멈춘다. background 세션(`--bg`, `/fork`)은 daemon이 띄우므로 그 위의 `claude`는 부모 세션이 아니다.

다른 세션이 Rex 탭에 띄운 interactive 세션은 표지 없이는 가려낼 수 없다. 그래서 작업 세션용 규칙에 "사람이 아니라 다른 agent가 맡긴 brief로 시작한 세션이면 `session bind --unrelated`만 하고 보드 이야기를 하지 않는다"를 넣는다.

### 10.4 다음 행동의 갱신 (FR-57에 대한 MVP의 선택)

응답마다 갱신하지 않는다. T1의 실측으로 응답마다 agent가 갱신하면 응답 하나에 7초와 API 호출 1회가 더 들고 화면에 군말이 붙는다. 대신:
- **사용자가 "여기까지"라고 할 때**: agent가 `task park`로 적는다(확인받은 다음 행동).
- **하다 만 채 떠났을 때**: `hook.prompt`나 `session.bind`의 결과에 `from.left_open`이 true이면(또는 긴 공백으로 `open`이 된 task가 있으면), hook이 그 task를 작업하던 세션이 이 머신의 것일 때 detach한 process(`nohup ... &`)로 `koguma summarize <task>`를 띄운다. 이 명령은 `local.db`의 마지막 응답(없으면 transcript의 끝부분)을 `KOGUMA_INNER=1 claude -p`에 넘겨 다음 행동 한 줄과 이유 한 줄을 받고, op `task.autonext`로 적는다. 그 task의 `next_updated_at`이 그 세션의 `last_response_at`보다 늦으면(이미 최신) 아무것도 하지 않는다. 요약에 쓰는 model은 설정 `summary_model`(첫 값 `haiku`)이다. 실패하면 조용히 끝내고 `hook.log`에 남긴다.
- agent가 스스로 `task next`를 부르는 것은 막지 않지만 규칙으로 시키지 않는다.

`local.db`에 두는 마지막 응답은 원본에 가지 않고 덮어쓰므로 지식 축적이 아니다(NFR-05, NFR-20).

### 10.5 agent에게 넘기는 문맥

- **작업 세션용 규칙**(SessionStart에 한 번, 짧게): 보드가 무엇인지 두 줄, verdict마다 할 일(7.5절의 표), 완료와 "여기까지"의 절차, 사용자에게 보드 일로 말하는 여섯 경우 말고는 말하지 않는다는 것, 한 번에 하나만 묻는다는 것, 회사 정보의 수준(제목과 사유 수준만, 코드와 내부 식별자는 적지 않는다, NFR-20), 편집용 명령은 쓰지 않는다는 것, 다른 agent가 띄운 세션이면 `--unrelated`.
- **입력마다**: 사실과 그 세션 id가 채워진 명령만. `same`은 한 줄(연결된 task의 제목). `unbound`는 그 세션의 첫 입력에만 보드의 task 목록을 싣고, 그 뒤에는 한 줄만 싣는다(문맥이 transcript에 쌓이기 때문이다. 필요하면 agent가 `koguma show`로 다시 본다).
- 끝내거나 내려놓은 뒤의 `unbound`: 보드 일이 아닌 입력(인사, 방금 한 질문에 대한 답)에는 bind하지 않는다.

### 10.6 더하는 op (주인 [C], `src/ops/claude.ts`)

- `session.continue {session_id, previous_session_id}`: 이전 세션의 kind, place, 연결을 새 세션으로 옮기고 이전 세션은 `unbound`로 둔다. FOCUS가 이전 세션을 가리키면 새 세션으로 바꾼다. `task_session`에 더한다. 전환은 기록하지 않는다.
- `task.autonext {task, next_step, next_why}`: `setNext`와 같되 위의 "이미 최신이면 아무것도 하지 않는다"를 지킨다.
- `local.session`(T3a가 만든 것)에 `pid`, `last_message`가 필요하면 [C]가 `local.db`에 자기 표를 따로 둔다(`src/hook/` 안에서 `ctx.local`로).

## 변경 기록

- 2026-12-16 첫 판.
- 2026-12-16 뼈대에 맞춤: op의 모양은 `run(ctx, args)`, CLI 인자는 `args._`와 snake_case 옵션, `koguma watch`와 `koguma hook`의 진입은 `src/cli.js`가 한다(`hook`은 `src/hook/main.js`의 `runHook(name, stdinText)`가 돌려준 문자열을 출력하고, 실패하면 `src/hook/log.js`의 `logError(name, error)`를 부른다).
- 2026-12-16 T3b 보고 반영: id는 AUTOINCREMENT(지운 id를 다시 쓰지 않는다). `nextPos`를 export. 편집용 `proposal adopt`의 세션 연결(FR-16)을 정함: 제안을 낸 세션이 kind `user`이고 아직 그 제안을 낸 자리(`off_board`, 또는 같은 에픽의 `unassigned`)에 있으면 그 세션의 `place`, `epic_id`, `task_id`를 만들어진 task로 바꾼다(`bound_by = user`). FOCUS가 그 세션을 가리키고 있으면 FOCUS의 곳도 같이 바꾸고 task를 `now`로, 에픽을 `doing`으로 하며 `task_session`을 더한다(그 세션이 있는 곳에 이름이 붙은 것이므로 전환을 기록하지 않는다). FOCUS가 다른 곳이면 세션의 연결만 바꾸고 task는 `todo`로 둔다(그 세션에 다음 입력이 오면 보통의 도착 처리가 일어난다). `--into T`도 같다. 정리 대화의 완료(`task set --state done`)는 세션의 연결을 푼다. `sort.queue`, `export`, `import`는 `local: true`.
- 2026-12-16 T3a 보고 반영.
  - **끝내거나 내려놓으면 연결을 푼다.** `task.done`, `task.park`, 편집용 `task set --state done|park|drop`은 그 task에 연결된 세션의 연결을 풀고(`unbindSessionsOfTask`) FOCUS가 그 task였으면 지운다. 그 세션의 다음 입력은 verdict `unbound`이고, agent는 같은 일을 이어 갈 때만 다시 bind한다(그러면 `return`). 인사말이나 방금 한 질문에 대한 답처럼 보드 일이 아닌 입력에는 bind하지 않는다. 이유: 연결이 남으면 다음 입력이 끝내거나 내려놓은 task를 말없이 다시 연다. 대가: 끝내거나 내려놓은 직후의 이동은 전환으로 기록되지 않는다.
  - 7.1의 6번에서 "같은 곳인데 task가 `now`가 아닐 때"는 `arrive`의 동작대로 `return`이다(긴 공백 뒤에만 일어난다).
  - 7.3의 비교: task 미정은 `session_id`와 `epic_id`를 함께 비교한다.
  - 보드 밖으로의 도착은 `needs_reason`이 false다. 되묻기가 먼저이고 한 번에 하나만 묻는다.
  - 일하는 중인 세션의 `responding`은 마지막 입력에서 두 시간이 지나면 믿지 않는다.
  - 7.4의 `mirror.last_board_task.return.command`는 언제나 null이다(`session.bind`는 원본 쪽에서 도는 op라 이 머신의 폴더를 모른다). 사용자가 "돌아간다"고 답하면 agent가 `koguma where <task>`로 명령을 얻는다.
  - 세션용 채택에서 제안의 kind가 `epic`이면 `--project`가 필요하다. 제목이 60자를 넘는 제안은 `--title`도 필요하다.
  - 세션용 `epic done`은 다 쪼갠 에픽의 task가 전부 닫혔을 때만 된다. `switch reason`은 이 세션에 마지막으로 도착한 기록이 사유가 빈 `switch`일 때만 붙는다. spawned 세션은 bind하지 못한다. `--unrelated`, `--tidy`는 연결도 푼다. `last_board_task`에서 닫힌 task는 뺀다. trail의 `from`, `to`에 `epic_id`, `task_id`, `label`이 있다.
- 2026-12-16 T1 결과 반영: 10절을 더했다. 설정 `summary_model`(첫 값 `haiku`)을 더한다.
- 2026-12-16 T4 보고 반영: 앱 이름이 koguma라 Electron의 기본 profile 폴더가 `KOGUMA_HOME`의 기본값과 겹친다. 앱의 `userData`는 `~/Library/Application Support/koguma-app`이다. 앱은 스스로 뜰 때 키보드 focus를 가져가지 않는다(tray의 "Open board"를 눌렀을 때만). koguma와 node를 찾는 순서는 `app/locate.js`가 기준이다: `KOGUMA_BIN`, (개발) repo의 `bin/koguma.js`, `~/.local/bin/koguma`, PATH. node는 `KOGUMA_NODE`, `~/.local/bin/node`, PATH, `/opt/homebrew/bin`, `/usr/local/bin`, 없으면 앱에 든 Node.
- 2026-12-16 T5 보고 반영.
  - 2절의 표를 실제 산출물에 맞춤: skill 두 벌이 아니라 plugin 한 벌이다. 작업 세션용 규칙은 agent가 고르는 skill이 아니라 세션마다 실려야 해서 SessionStart hook이 싣는다. skill은 `/koguma:sort` 하나다.
  - 10.4의 요약을 띄우는 시점: `hook.prompt`의 결과가 아니라 **응답이 끝날 때**(Stop, Interrupt, SessionEnd) `summary.targets`로 다음 행동이 낡은 하다 만 task를 찾아 띄운다(`session.bind`는 agent가 부르므로 hook이 그 결과를 보지 못하고, 떠난 세션의 응답이 끝나야 요약할 글이 생긴다). 그 task를 마지막으로 작업한 세션이 지금 다른 task에 연결되어 있으면 요약하지 않는다(남의 응답으로 덮어쓰지 않는다). 명령은 `koguma hook summarize`.
  - 10.6에 더한 op: `summary.targets`, `local.hook`, `local.cleared`(모두 `local: true`).
  - `hook.prompt`에 사용자 입력의 글을 넘기지 않는다(판정에 쓰지 않으며 원본으로 보낼 이유가 없다, NFR-20).
  - 빈 보드에서는 hook이 문맥을 내지 않는다. 보드 밖 세션에 다시 입력이 오면 거울을 되풀이하지 않는다. `/koguma:sort` 입력은 hook이 곧바로 `tidy`로 표시한다. `<`로 시작하는 꼬리표 형식의 입력은 사용자가 친 것이 아닌 것으로 거른다(`<pasted_content`는 예외).
  - `settings set summary_model <이름>`이 된다(글자 값).
- 2026-12-16 T6 검사 반영.
  - **일하는 중에 떠난 task(7.3 보충)**: 떠나온 세션이 일하는 중이어서 `now`로 남겨 둔 task는, 그 세션이 일하는 중이 아니게 되면(응답을 마친 지 `wait_grace_min`이 지남) 하다 맒이 된다. `board.js`의 `settleLeft`가 `hook.prompt`와 `hook.stop`마다 FOCUS가 아닌 `now` task를 살펴 바꾸고, 떠난 시각은 그 세션이 마지막으로 응답을 마친 때다. 그 뒤 그 task로 돌아오면 return이다(사유를 묻지 않는다). 제안서 Q-19의 셋째 물음에 대한 첫 값이며 사용자 확인이 필요하다.
  - **작업 세션에서 연 정리 대화**: 이미 task나 에픽에 연결된 작업 세션에서 `session bind --tidy`를 부르면 세션을 바꾸지 않고 `{ok, kept: true}`를 돌려준다. 연결한 적 없는 세션만 `tidy`가 된다.
  - 규칙: bind 결과로 사유를 물을 때 `from.left_open`이 false면 "…에서 넘어왔습니다."로 쓴다. return과 start에서는 `switch reason`을 부르지 않는다. 정리 대화는 한국어로 말한다.
- 2026-12-16 T6b 재검사 반영.
  - `settleLeft`는 hook 두 곳이 아니라 **저장소 층(`client.js`의 `call`)이 op마다 먼저** 살핀다. 입력이 없는 동안에도 `count`와 `view`(앱의 5초 polling)가 맞는 값을 낸다. 바꿀 것이 있을 때만 쓰고 rev를 올린다.
  - `session bind --tidy`가 세션을 그대로 두는 조건: 지금 연결되어 있거나 **task를 작업한 적이 있는**(`task_session`에 행이 있는) user 세션.
  - `hook.prompt`의 `sort: true`: 정리 대화를 여는 입력은 도착으로 치지 않는다(skip).
  - user가 아닌 세션(spawned 등)도 입력 때 `responding = 1`이 된다(띄운 세션이 응답하는 동안 일하는 중으로 센다).
- 2026-12-18 GUI를 걷어내고 TUI로 옮김: Electron 앱(`app/`)을 지우고 보드 화면은 `koguma board`(6.1절)가 된다. 저장소 층, hook, plugin은 그대로다. 이 문서의 앞선 변경 기록에 나오는 앱 이야기는 그때의 사실로 남긴다.
- 2026-12-18 TypeScript로 옮긴 본체와 ink 화면을 합침: 6.1절을 ink로 만든 화면(B안, theme)에 맞춰 다시 씀. 설정 `theme`을 더함(`settings set theme`, 처음 정할 때 행을 만든다). 남아 있던 `.js` 파일 이름을 `.ts`로. 9절의 test glob이 `test/tui/`도 잡는다.
- 2026-12-21 보드 화면을 사용자가 고른 prototype V10에 맞춤: 6.1절을 다시 씀.
  - 상자 없이 이름표 줄과 빈 줄로 나누던 B안을 버리고 한 줄 띠(제목 띠, 구역 머리 띠, 도움말 띠)와 세로 가는 선으로 가른다. 이유: 사용자가 여러 안을 실제 자료로 띄워 보고 nchat식 띠와 세로선을 골랐다.
  - "배경은 칠하지 않는다"를 버리고 띠와 고른 줄에만 바탕을 칠한다(화면 바탕은 terminal 그대로). 이유: 띠가 구역의 경계와 focus를 맡아 상자 없이도 구역이 갈린다.
  - 넓은 화면은 TRAIL을 오른쪽 전체 높이 열로 두는 rail 배치를 먼저 쓰고, 왼쪽이 접힌 채로 다 들어가지 않을 때만 band 배치(정리할 것과 TRAIL이 위, 보드가 아래)로 간다. 이유: 넓은 화면의 높이를 TRAIL에 주면서 왼쪽은 잘리지 않게.
  - 남는 줄은 펼침(정리할 것, 에픽의 메모, DONE 순), 구역 사이 빈 줄, 맨 아래 구역 늘이기 순으로 쓴다. 이유: 흘끗 볼 때 더 보이면 좋은 것부터 채우고, 남은 빈 자리는 세로선이 바닥까지 내려와 칸으로 보이게.
  - 에픽은 자료 순서대로 줄 단위로 놓고 가로 줄 사이에 세로선과 이어지는(`┼`, `┴`) 가는 선을 둔다. 진척은 `■□` 막대 대신 에픽 머리 아래 가는 선의 끝낸 몫(`━`)과 `1/4`로 보인다. 이유: 아래 줄의 에픽이 위 에픽의 task처럼 읽히지 않게, 경계선 하나가 진척을 겸하게.
  - 제목 띠에 정리할 것의 내역을 두지 않고, PARKED와 DUMP는 구역 대신 도움말 띠의 수로만 보인다. DOING의 OPEN task에는 `· 정리할 것에 있음` 대신 `다음`과 `왜`를 붙인다. 이유: prototype에서 사용자가 본 모양 그대로다(내역은 정리할 것 구역이 이미 보인다).
  - 글자의 역할에 `accent`(project 이름)를, 바탕의 역할에 `chrome`, `bar`, `barOn`을 더했다. 이유: project 이름이 TRAIL, 정리할 것, 에픽에 걸쳐 같은 project를 눈으로 잇게 해 목록을 훑기 쉬웠다.
  - `dark`와 `light`의 띠 색은 terminal의 실제 배경에서 계산하고, 띠 위 글은 대비 하한(4.5, faint 4.0)까지 strong 쪽으로 옮긴다. 그래서 살아 있는 화면에서는 `dark`와 `light`도 배경을 묻는다. 이유: 고정 색의 띠는 terminal의 배경에 따라 튀거나 묻히고, 띠 위 글이 읽히는 하한을 어느 배경에서나 지키려면.
  - palette의 line을 dark `#5C5C5C`, light `#A6A6A6`로 올렸다. 이유: 세로선이 화면의 뼈대가 되었다.
  - `terminal` theme은 띠를 inverse로, 구역 머리 띠를 밑줄로 그린다. 이유: 색 값과 바탕색을 쓰지 않는다는 약속을 지키면서 띠를 보이게.
  - "TRAIL의 내용에는 굵게를 쓰지 않는다"를 버린다: 자리(`project / 제목`)의 제목은 어디서나 `strong`. 이유: 자리의 표기를 한 가지로.
  - 가린 줄의 안내는 위쪽이 `↑ N줄 위`다(아래는 그대로 `↓ N줄 더`).
