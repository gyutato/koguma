# koguma (고구마수확기)

koguma는 동시에 벌여 둔 일(에픽과 task)과 일 사이의 전환을 기록하는 로컬 보드입니다.
Claude Code 세션에 붙어 평소에는 말없이 기록하고, 넘어온 이유가 읽히지 않을 때와 보드에 없는 새 일로 뛰어들 때만 한 번 묻습니다.
보드는 `koguma board`(terminal 전체 화면, 읽기 전용, `q`로 나감)와 `koguma` CLI로 봅니다. 정리할 것의 수는 `koguma count`를 Claude Code statusline에 넣어 늘 보이게 합니다(연결 방법은 추후 안내). 데이터는 이 Mac에만 있습니다.

## 설치

필요한 것: macOS, Node 24 이상(함께 설치되는 npm 포함), Claude Code. 설치할 때 npm package(ink, react, string-width와 build용 typescript)를 받으므로 network가 필요합니다(npm cache에 있으면 없어도 됩니다).

```sh
scripts/install.sh --dry-run      # 무엇을 할지 보여 주기만 합니다
scripts/install.sh                # 설치
```

설치는 다음을 합니다.

1. `npm ci`로 package를 받고, 새 설치본을 이 저장소 맨 위의 새 폴더(`.dist-<시각>-<pid>`)에 build합니다. 설치본은 실행에 필요한 package를 자기 안에 따로 받아 두므로, 저장소의 `node_modules`를 다시 깔아도 설치본은 그대로입니다.
2. 새 설치본을 임시 저장소로 시험(`koguma count`, `koguma board --once`)한 뒤 `dist`(symlink)를 새 폴더로 한 번에 바꿔 끼웁니다. 바로 앞의 설치본은 남기고 그보다 오래된 것은 지웁니다. 여기까지에서 실패하면(build 오류, network 없음 등) 있던 설치본과 link는 그대로입니다.
3. `~/.local/bin/koguma`를 이 저장소의 `dist/bin/koguma.js`로 link합니다. `~/.local/bin`이 PATH에 없으면 알려 줍니다.
4. `koguma init`으로 저장소를 만듭니다.
5. `plugin/` 폴더를 local marketplace로 더하고 plugin `koguma@koguma`를 user scope로 설치합니다(`claude plugin marketplace add`, `claude plugin install`). hook과 작업 세션 규칙, `/koguma:sort`가 함께 들어갑니다.
6. 예전 설치가 남긴 앱이 있으면 치웁니다. `~/Applications/koguma.app`에서 도는 process를 끝내고, `~/Applications/koguma.app`과 그 profile 폴더 `~/Library/Application Support/koguma-app`, 로그인 항목 `koguma`를 지웁니다. 있을 때만 하고, 치운 것을 한 줄씩 알려 줍니다.

설치한 뒤에는 열려 있던 Claude Code 세션을 다시 열어야 hook이 붙습니다. 보드는 `koguma board`로 봅니다. default permission mode를 쓴다면 `Bash(koguma *)`를 허용해 두면 기록할 때마다 확인을 묻지 않습니다.

plugin은 설치할 때 복사본이 만들어집니다. `plugin/` 아래를 고쳤으면 `scripts/install.sh`를 다시 돌리거나 `claude plugin update koguma@koguma`를 부릅니다. 코드를 고친 것도 `scripts/install.sh`를 다시 돌려야 설치본에 들어갑니다.

바로 앞의 설치본으로 되돌리려면 저장소 맨 위에서 `dist`가 그 폴더를 가리키게 바꿉니다(이름은 `ls -a`로 봅니다).

```sh
ln -s .dist-<앞의 것> .dist-swap && node -e 'require("node:fs").renameSync(".dist-swap", "dist")'
```

## 제거

```sh
scripts/uninstall.sh --dry-run
scripts/uninstall.sh
```

plugin과 marketplace, `~/.local/bin/koguma` link(이 저장소의 `dist/bin/koguma.js`나 예전 설치의 `bin/koguma.js`를 가리킬 때만)를 지우고, 예전 설치가 남긴 앱이 있으면 설치 때처럼 치웁니다. 데이터는 지우지 않고 위치만 알려 줍니다. 저장소 안의 `dist`, `.dist-*`, `node_modules`도 그대로 둡니다.

## 데이터 위치

| 경로 | 내용 |
|---|---|
| `KOGUMA_HOME` | 기본값은 `~/Library/Application Support/koguma`. 환경 변수로 바꿀 수 있습니다. |
| `$KOGUMA_HOME/board.db` | 원본. 에픽, task, 세션의 연결, 전환 기록, 제안함, 설정. `koguma export`로 내보내는 것이 이것입니다. |
| `$KOGUMA_HOME/local.db` | 이 Mac에만 두는 것. 세션의 작업 폴더와 transcript 경로, hook이 쓰는 세션 상태, 마지막 응답 앞부분(다음 행동 요약용, 덮어씀). export에 들어가지 않습니다. |
| `$KOGUMA_HOME/hook.log` | hook과 요약이 실패한 기록. 512KB를 넘으면 `hook.log.old`로 넘깁니다. |
| `$KOGUMA_HOME/summarize/` | 요약용 `claude -p`가 도는 빈 폴더. |

## 명령 요약

보기:

| 명령 | 하는 일 |
|---|---|
| `koguma board` | 보드를 terminal 전체 화면으로 봅니다. 읽기 전용이고 `q`로 나갑니다. |
| `koguma show` | 보드 전체를 글로 봅니다(지금 하는 일, 최근 전환, 하다 만 task와 돌아가는 명령, 칸별 에픽). |
| `koguma count` | 정리할 것의 수. Claude Code statusline에 넣어 늘 보이게 합니다(연결 방법은 추후 안내). |
| `koguma trail` | 최근 전환과 이유. |
| `koguma where T` | task로 돌아가는 방법과 다음 행동. |
| `koguma view` | 화면용 JSON. 보드 전체가 들어 있습니다. |

정리할 때(사용자, 또는 `/koguma:sort`):

| 명령 | 하는 일 |
|---|---|
| `koguma epic add --project P --title .. --done-when ..` | 에픽 만들기. |
| `koguma task add --epic E --title ..` | task 만들기. |
| `koguma task set T --state done\|drop\|park\|todo` | task 상태 바꾸기. `park`는 `--resume-when`이 필요합니다. |
| `koguma epic edit E ..` · `task edit T ..` | 제목, 끝의 조건, 다음 행동 고치기. |
| `koguma proposal adopt\|dump\|drop R` | 제안함 처리. |
| `koguma dump add ".."` | 끝이 없는 일을 덤프 칸에. |
| `koguma sort queue` · `seed candidates` | 정리 대화의 재료. |
| `koguma settings get` · `settings set K V` | 설정. |
| `koguma export [파일]` · `import <파일>` | 원본 내보내기와 들여오기. |

`koguma session bind`, `switch reason`, `task done|park|next`, `epic done`처럼 `--session`을 받는 명령은 작업 세션의 agent가 규칙에 따라 부릅니다. `koguma hook <이름>`은 plugin의 hook이 부릅니다. 전체 목록은 `koguma --help`, 입출력은 `docs/contract.md` 5절에 있습니다.

## 세션에서 일어나는 일

plugin의 hook이 세션 시작 때 작업 세션 규칙(`plugin/rules/session.md`)을 넣고, 입력마다 판정 결과를 `[koguma]`로 시작하는 문맥으로 덧붙입니다. agent는 그 문맥과 규칙에 따라 `koguma` 명령을 부릅니다.

- 첫 입력이 보드의 일이면 그 task에 조용히 연결합니다. 후보가 여럿이면 번호로 한 번 묻고, 인사나 짧은 질문이면 연결하지 않습니다.
- 다른 일을 열어 둔 채 넘어왔을 때 이유가 입력에서 읽히면 조용히 적습니다. 읽히지 않으면 요청을 처리한 뒤 답변 끝에 두 줄로 한 번 묻습니다.
- 하다 만 task로 돌아오면 적혀 있던 다음 행동부터 답합니다. 다음 행동은 떠난 세션의 응답이 끝날 때 `claude -p`(설정 `summary_model`)가 뒤에서 채웁니다.
- 보드에 없는 새 일로 뛰어들면 요청을 처리하기 전에 멈추고, 지금 벌여 둔 일의 수를 보여 준 뒤 돌아갈지 지금 할지 묻습니다. 지금 한다면 끝의 조건 한 줄을 받아 에픽으로 만들고, 돌아간다면 돌아갈 명령과 다음 행동을 보여 줍니다.
- "끝났어"는 조용히 완료로 적고, 에픽의 마지막 task였으면 에픽도 끝났는지 한 번 묻습니다. "여기까지"는 다음 행동과 다시 올 계기를 네 줄로 보여 주고 확인을 받아 내려놓습니다.
- `/clear`로 세션 id가 바뀌어도 같은 탭의 연결을 이어 갑니다. 다른 agent가 띄운 세션과 subagent에는 아무것도 하지 않습니다.
- hook은 저장소가 잠겨 있거나 `koguma`를 찾지 못하면 아무것도 출력하지 않고 끝납니다. 세션을 막지 않습니다.

`/koguma:sort`는 정리 대화입니다. 쌓인 것(하다 만 task, 제안, 오래 내려놓은 task)을 하나씩 번호로 고르게 하고, 10개나 10분에서 마칩니다. 보드가 비어 있으면 최근 14일의 세션에서 에픽 후보를 뽑아 처음 채우기를 합니다.

## 설정

`koguma settings get`으로 보고 `koguma settings set <key> <value>`로 바꿉니다.

| key | 첫 값 | 뜻 |
|---|---|---|
| `idle_gap_hours` | 6 | 마지막 입력 뒤 이만큼(시간) 비면 하던 task를 모두 하다 맒으로 봅니다. |
| `wait_grace_min` | 10 | 다른 세션이 응답을 마친 지 이만큼(분) 안이면 그 세션은 아직 일하는 중으로 보고, 그 task를 열어 둔 채 넘어온 것으로 치지 않습니다. 이 시간이 지나도록 돌아가지 않으면 그 task는 하다 맒이 됩니다. |
| `park_stale_days` | 7 | 내려놓은 지 이만큼(일) 지난 task를 정리할 것에 넣습니다. |
| `trail_keep` | 50 | 전환 기록을 몇 건까지 둘지. |
| `keep_days` | 30 | `local.db`의 hook 세션 상태를 며칠 둘지. |
| `summary_model` | haiku | 다음 행동 요약에 쓰는 model. `koguma settings set summary_model <이름>`으로 바꿉니다. |
| `theme` | (없음, auto) | `koguma board`의 theme: `dark`, `light`, `terminal`, `auto`. 처음 정할 때 생깁니다. |

`nudge_at`, `split_nudge_at`, `debounce_min`, `lock_at`은 자리만 있고 아직 쓰지 않습니다.

`koguma board`의 theme은 `--theme <dark|light|terminal|auto>` > 환경 변수 `KOGUMA_THEME` > 설정 `theme` > `auto` 순으로 정합니다. `auto`는 terminal에 배경색을 물어 `dark`와 `light` 중 하나를 고르고, 답이 없으면 `dark`입니다. `terminal`은 색 값 없이 terminal의 색을 씁니다. `NO_COLOR`(값이 비어 있지 않을 때)나 `--no-color`가 있으면 이 순서와 상관없이 색을 뺍니다.

## 개발

source는 TypeScript이고, 실행하는 것은 tsc가 내보낸 JS입니다.

```sh
npm ci                                                # package 받기(처음 한 번, package-lock.json이 바뀌었을 때)
npm test                                              # build/에 build한 뒤 node:test. KOGUMA_HOME은 테스트마다 임시 폴더입니다
npm run build                                         # build/에 build만
npm run typecheck                                     # type 검사만
KOGUMA_HOME=$(mktemp -d) node build/bin/koguma.js show   # 고친 코드를 임시 저장소로 돌려 보기
claude plugin validate plugin                         # plugin 형식 검사
KOGUMA_HOME=/tmp/kg claude --plugin-dir plugin        # plugin을 붙여 세션 띄우기
```

개발과 테스트의 build는 `build/`에만 씁니다. 설치본 `dist`는 `scripts/install.sh`만 바꾸므로, 설치본이 있는 저장소에서 테스트를 돌려도 hook이 쓰는 koguma는 바뀌지 않습니다.

`--plugin-dir`로 띄우면 hook이 `koguma`를 PATH, `~/.local/bin/koguma`, 이 저장소의 `dist/bin/koguma.js`(install.sh가 만든 설치본) 순으로 찾습니다. 실험할 때는 `KOGUMA_HOME`을 임시 폴더로 두어 실제 저장소를 건드리지 않습니다.

| 경로 | 내용 |
|---|---|
| `bin/`, `src/` | CLI와 op(TypeScript). hook과 CLI는 npm package 없이 `node:sqlite`만 씁니다. |
| `src/hook/` | hook 진입(`main.ts`), 판정을 문맥으로 바꾸는 `render.ts`, 다음 행동 요약(`summarize.ts`). |
| `src/tui/` | `koguma board`의 terminal 화면(ink, React). |
| `test/` | node:test. 보드 화면은 `test/tui/`. |
| `plugin/` | Claude Code plugin(`.claude-plugin/`, `hooks/`, `rules/session.md`, `skills/sort/`). |
| `scripts/` | build(`build.sh`), 설치와 제거. `old-app.sh`는 둘이 함께 쓰는 예전 앱 치우기입니다. |
| `build/` | `npm run build`와 `npm test`의 출력. git에 넣지 않습니다. |
| `dist`, `.dist-*` | 설치본. `dist`는 `install.sh`가 만든 `.dist-*` 중 하나를 가리키는 symlink입니다. git에 넣지 않습니다. |
| `docs/contract.md` | 모듈 사이의 계약. |
