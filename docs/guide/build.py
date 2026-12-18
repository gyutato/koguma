# 사용 안내 페이지를 만든다: 아래의 고정 글 -> ../proposal/guide.html
# 스타일은 제안서(template.html)의 <style>을 그대로 가져다 쓴다. 내용의 기준은 docs/contract.md, plugin/, src/hook/ 이다.
# 명령 표는 실제로 등록된 op(`koguma help`)와 대조한다. 표에 없는 op가 있으면 실패한다.
import html, os, re, subprocess
here = os.path.dirname(os.path.abspath(__file__))
tpl = open(os.path.join(here, '../proposal/template.html'), encoding='utf-8').read()
style = tpl[tpl.index('<style>'):tpl.index('</style>') + 8]

def e(t):
    t = html.escape(str(t or ''), quote=False)
    return re.sub(r'`([^`]+)`', r'<code>\1</code>', t)
def h2(id_, no, t):
    return f'<h2 id="{id_}"><span class="px no">{no}</span>{t}<span class="rule" aria-hidden="true"></span></h2>'
def table(head, rows, cls=''):
    th = ''.join(f'<th>{h}</th>' for h in head)
    tr = ''.join('<tr>' + ''.join(c if c.startswith('<td') else f'<td>{e(c)}</td>' for c in r) + '</tr>' for r in rows)
    return f'<div class="scroll"><table class="{cls}"><thead><tr>{th}</tr></thead><tbody>{tr}</tbody></table></div>'
def cmd(c):
    return f'<td class="cmd">{e(c)}</td>'
def term(t):
    return f'<div class="term">{html.escape(t, quote=False)}</div>'
def p(t):
    return f'<p>{e(t)}</p>'
def ul(items):
    return '<ul>' + ''.join(f'<li>{e(i)}</li>' for i in items) + '</ul>'
def ol(items):
    return '<ol>' + ''.join(f'<li>{e(i)}</li>' for i in items) + '</ol>'

toc = [('overview', '한눈에'), ('flow', '작업 흐름'), ('hooks', 'hook'), ('verdict', '판정과 문맥'), ('rules', '작업 세션 규칙'),
       ('sort', '정리 대화'), ('cli', 'CLI'), ('summary', '다음 행동 요약'), ('data', '설정과 데이터'), ('trouble', '추적이 안 될 때')]

EXTRA = '''<style>
.bar a{color:inherit;text-decoration:none;border-bottom:2px solid var(--ink)}
main a{color:var(--ink);text-decoration-thickness:2px;text-underline-offset:3px}
.toc{display:flex;flex-wrap:wrap;gap:0;margin:32px 0 0;border:2px solid var(--ink);border-right:0;border-bottom:0}
.toc a{flex:1 1 auto;min-height:44px;display:flex;align-items:center;padding:8px 14px;border-right:2px solid var(--ink);border-bottom:2px solid var(--ink);color:var(--ink);text-decoration:none;font-weight:700;font-size:.92em;white-space:nowrap}
.toc a:hover{background:var(--ink);color:var(--paper)}
.toc a .px{margin-right:6px;color:var(--mid)}.toc a:hover .px{color:inherit}
h2{scroll-margin-top:16px}h2 .no{color:var(--mid)}
main>p,main>ul,main>ol,main>blockquote{max-width:760px}
td.cmd{min-width:260px}td.cmd code{background:none;padding:0;overflow-wrap:anywhere}
.term{max-width:760px;overflow-wrap:anywhere}
.steps{list-style:none;margin:0 0 16px;padding:0;border-top:2px solid var(--ink);max-width:760px}
.steps li{display:grid;grid-template-columns:32px minmax(0,1fr);gap:10px;margin:0;padding:10px;border-bottom:2px solid var(--ink)}
.steps li>.px{padding-top:5px;color:var(--mid)}
.steps b{display:block}
</style>'''

o = []
o.append('''<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>koguma 사용 안내</title>
<meta name="claude:search" content="koguma(고구마수확기)의 사용 안내 문서. 작업 흐름, Claude Code hook 다섯 개가 하는 일, 입력마다의 판정과 agent에게 넘기는 문맥, 작업 세션 규칙, 정리 대화 skill, koguma CLI 명령 전체, 추적이 안 될 때의 점검 순서를 적는다. 회색 종이 바탕에 검정 잉크, 각진 2px 선, 픽셀 글꼴 라벨의 전자잉크 화면처럼 보인다. User guide, CLI reference, hook reference.">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Nanum+Gothic+Coding:wght@700&family=Noto+Sans+KR:wght@500;700;800;900&family=Silkscreen&display=swap" rel="stylesheet">
''' + style + '\n' + EXTRA + '''
</head>
<body>
<header class="bar px"><span>potato tuber machine</span><span class="gap"></span><a href="index.html">proposal</a><a href="spec.html">spec</a><span>guide · 2026-12-17</span></header>
<main>
<p class="kicker px" lang="en">Guide · workflow and reference</p>
<h1>koguma 사용 안내</h1>
<p class="lead">koguma를 쓰는 사람이 알아야 할 것을 한곳에 모은 문서입니다. 무엇이 언제 돌고, 세션의 agent가 무엇을 하며, 사용자가 직접 할 일이 무엇인지를 적고, CLI 명령 전체를 표로 싣습니다. <a href="index.html">제안서</a>는 만들고자 한 것을, <a href="spec.html">스펙</a>은 만들어진 것의 구조를 적습니다. 이 문서의 내용은 코드(<code>src/</code>, <code>plugin/</code>)와 <code>docs/contract.md</code>에서 확인한 것입니다.</p>
<nav class="toc" aria-label="목차">''')
for i, (id_, t) in enumerate(toc, 1):
    o.append(f'<a href="#{id_}"><span class="px">{i:02d}</span>{t}</a>')
o.append('</nav>')

# 01
o.append(h2('overview', '01', '한눈에'))
o.append(p('koguma는 동시에 벌여 둔 일(에픽과 task)과 일 사이의 전환을 기록하는 로컬 보드입니다. Claude Code 세션에 붙어 평소에는 말없이 기록하고, 답이 필요할 때만 한 번 묻습니다. 구성요소는 다음과 같습니다.'))
o.append(table(['구성요소', '위치', '하는 일', '누가 쓰는가'], [
    ['<td class="nw"><b>CLI</b> <code>koguma</code></td>', '`bin/`, `src/`', '보드를 읽고 고치는 유일한 통로입니다. 저장소 층(`call(op, args)`)을 거쳐 SQLite 파일을 읽고 씁니다.', 'hook, 세션의 agent, 정리 대화, 사용자'],
    ['<td class="nw"><b>hook</b> 다섯</td>', '`plugin/hooks/`', '세션의 시작, 입력, 응답 끝을 받아 판정하고 agent에게 줄 문맥을 냅니다.', 'Claude Code가 부릅니다'],
    ['<td class="nw"><b>작업 세션 규칙</b></td>', '`plugin/rules/session.md`', '세션이 시작될 때 한 번 주입됩니다. 문맥을 받은 agent가 어떤 명령을 부르고 언제 묻는지를 정합니다.', '세션의 agent'],
    ['<td class="nw"><b>skill</b> <code>/koguma:sort</code></td>', '`plugin/skills/sort/`', '정리 대화입니다. 쌓인 것을 하나씩 고르게 하고, 보드가 비어 있으면 처음 채우기를 합니다.', '사용자가 엽니다'],
    ['<td class="nw"><b>요약 process</b></td>', '`src/hook/summarize.js`', '하다 만 채 떠난 task의 다음 행동을 세션 밖에서 `claude -p`로 요약해 적습니다.', 'Stop hook이 떼어 띄웁니다'],
    ['<td class="nw"><b>보드 화면</b> <code>koguma board</code></td>', '`src/tui/`', 'terminal 전체 화면에 보드를 보입니다. 읽기 전용이고 `q`로 나갑니다. 정리할 것의 수는 `koguma count`를 Claude Code statusline에 넣어 늘 보이게 합니다(연결 방법은 추후 안내).', '사용자'],
    ['<td class="nw"><b>저장소</b></td>', '`$KOGUMA_HOME`', '`board.db`(원본)와 `local.db`(이 Mac에만 두는 것).', 'CLI만 읽고 씁니다'],
]))
o.append('<h3>입력 하나가 지나가는 길</h3>')
o.append('''<ol class="steps">
<li><span class="px">1</span><span><b>사용자가 세션에 입력합니다.</b>Claude Code가 UserPromptSubmit hook을 부르고, hook은 <code>koguma hook prompt</code>를 실행합니다.</span></li>
<li><span class="px">2</span><span><b>hook이 판정합니다.</b>이 세션이 보드의 어디에 연결되어 있는지, 직전에 하던 곳과 같은지를 보고 verdict를 정합니다. 전환이면 기록합니다.</span></li>
<li><span class="px">3</span><span><b>hook이 문맥을 냅니다.</b><code>[koguma]</code>로 시작하는 사실과, 그 세션 id가 채워진 명령을 agent에게 넘깁니다. 사용자의 화면에는 아무것도 그리지 않습니다.</span></li>
<li><span class="px">4</span><span><b>agent가 규칙대로 움직입니다.</b>대부분 조용히 <code>koguma</code> 명령 하나를 부르고 요청을 처리합니다. 다섯 경우에만 사용자에게 묻습니다.</span></li>
<li><span class="px">5</span><span><b>응답이 끝나면 Stop hook이 돕니다.</b>세션이 응답을 마쳤음을 적고, 다음 행동이 낡은 하다 만 task가 있으면 요약 process를 띄웁니다.</span></li>
<li><span class="px">6</span><span><b>보드 화면이 따라옵니다.</b>원본이 바뀌면 띄워 둔 <code>koguma board</code>의 화면도 새 내용으로 바뀝니다.</span></li>
</ol>''')

# 02
o.append(h2('flow', '02', '작업 흐름'))
o.append(p('사용자가 직접 하는 일은 적습니다. 평소처럼 세션에서 일하고, 끝났을 때와 멈출 때 한마디 하고, 가끔 정리 대화를 엽니다.'))
o.append(table(['언제', '사용자가 하는 것', '일어나는 일'], [
    ['<td class="nw"><b>설치</b></td>', '`scripts/install.sh`를 돌리고, 열려 있던 세션을 다시 엽니다.', 'CLI link, 저장소, plugin(hook, 규칙, skill)이 들어가고, 예전 설치가 남긴 앱이 있으면 치웁니다. hook은 세션이 시작될 때 붙으므로 설치 전에 열린 세션에는 붙지 않습니다.'],
    ['<td class="nw"><b>보드 보기</b></td>', '`koguma board`를 엽니다. 다 보면 `q`로 나갑니다.', 'terminal 전체 화면에 보드를 보입니다. 읽기 전용이라 고치는 것은 정리 대화와 CLI로 합니다.'],
    ['<td class="nw"><b>처음 채우기</b></td>', '`/koguma:sort`를 엽니다. 후보를 번호로 고르고, 고른 것마다 끝났다고 말할 조건을 한 줄 말합니다.', '최근 14일의 세션에서 에픽 후보를 뽑아 보여 주고, 고른 것을 에픽과 첫 task로 만듭니다.'],
    ['<td class="nw"><b>일 시작</b></td>', '그 일의 세션에서 평소처럼 입력합니다.', '첫 입력을 보드와 대조해 맞는 task에 조용히 연결합니다. 후보가 여럿이면 번호로 한 번 묻습니다.'],
    ['<td class="nw"><b>다른 일로 넘어감</b></td>', '다른 세션에서 입력합니다.', '전환을 기록합니다. 넘어온 이유가 입력에서 읽히면 조용히 적고, 읽히지 않으면 답변 끝에 한 번 묻습니다. 떠나온 task는 일하는 세션이 없으면 "하다 맒"이 됩니다.'],
    ['<td class="nw"><b>돌아옴</b></td>', '하다 만 task의 세션에서 입력합니다.', '적혀 있던 다음 행동에서 답변이 시작됩니다. 이유는 묻지 않습니다.'],
    ['<td class="nw"><b>새 일을 꺼냄</b></td>', '보드에 없는 일을 시킵니다.', '요청을 처리하기 전에 멈추고, 벌여 둔 일의 수를 보여 준 뒤 돌아갈지 지금 할지 묻습니다. 지금 한다면 끝의 조건을 받아 에픽으로 만듭니다.'],
    ['<td class="nw"><b>끝냄</b></td>', '"끝났어"라고 말합니다.', 'task를 완료로 적습니다. 다 쪼갠 에픽의 마지막 task였으면 에픽도 끝났는지 한 번 묻습니다.'],
    ['<td class="nw"><b>멈춤</b></td>', '"여기까지"라고 말합니다.', '이번에 한 것, 다음 행동, 이유, 다시 올 계기를 보여 주고 확인을 받은 뒤 "내려놓음"으로 적습니다.'],
    ['<td class="nw"><b>정리</b></td>', '`/koguma:sort`를 엽니다.', '하다 만 task, 제안, 오래 내려놓은 task를 하나씩 보여 주고 번호로 고르게 합니다. 10개나 10분에서 마칩니다.'],
]))
o.append(p('task의 상태는 시작 전(`todo`), 하는 중(`now`), 하다 맒(`open`), 내려놓음(`park`), 완료(`done`), 버림(`drop`)입니다. 상태가 언제 어떻게 바뀌는지는 스펙의 "상태와 전이"에 표로 있습니다.'))

# 03
o.append(h2('hooks', '03', 'hook'))
o.append(p('`plugin/hooks/hooks.json`이 다섯 event에 `koguma-hook` wrapper를 겁니다. wrapper는 `koguma`를 PATH, `~/.local/bin/koguma`, 저장소의 `bin/koguma.js` 순으로 찾아 `koguma hook <이름>`을 부릅니다.'))
o.append(table(['event', '부르는 명령', '하는 일'], [
    ['<td class="nw"><b>SessionStart</b></td>', cmd('`koguma hook session-start`'), '세션의 작업 폴더, transcript 경로, process id를 `local.db`에 적습니다. 세션의 종류를 가립니다(아래). `/clear`로 시작된 세션이면 같은 process의 직전 세션을 찾아 연결을 이어 줍니다. 사용자 세션이면 작업 세션 규칙을 한 번 주입합니다.'],
    ['<td class="nw"><b>UserPromptSubmit</b></td>', cmd('`koguma hook prompt`'), '사용자가 친 입력일 때만 판정하고 문맥을 냅니다. background 작업 알림처럼 Claude Code가 넣는 입력(태그로 시작)은 건너뜁니다. 입력 원문은 저장하지 않습니다.'],
    ['<td class="nw"><b>Stop</b></td>', cmd('`koguma hook stop`'), '세션이 응답을 마쳤음을 적습니다(돌고 있는 background 작업이 없을 때만). 마지막 응답의 앞 4000자를 `local.db`에만 덮어써 둡니다. 다음 행동이 낡은 하다 만 task가 있으면 요약 process를 띄웁니다.'],
    ['<td class="nw"><b>Interrupt</b></td>', cmd('`koguma hook interrupt`'), 'Stop과 같습니다. Esc로 끊으면 Stop이 돌지 않기 때문입니다.'],
    ['<td class="nw"><b>SessionEnd</b></td>', cmd('`koguma hook session-end`'), 'Stop과 같고, 세션이 끝난 사유를 함께 적습니다.'],
]))
o.append('<h3>모든 hook에 걸린 약속</h3>')
o.append(ul([
    '무슨 일이 있어도 exit code 0으로 끝납니다. 실패하면 아무것도 출력하지 않고 `hook.log`에 남깁니다. 세션을 막지 않습니다.',
    '제한 시간은 3초입니다.',
    '환경 변수 `KOGUMA_INNER=1`이면 곧바로 끝납니다. 요약용 `claude -p`가 다시 hook을 부르는 것을 막습니다.',
    'subagent 안에서 일어난 event(입력에 `agent_id`가 있음)에는 아무것도 하지 않습니다.',
]))
o.append('<h3>세션의 종류</h3>')
o.append(p('전환을 만드는 것은 사용자 세션(`user`)뿐입니다. 나머지는 입력 시각만 고치고 건너뜁니다.'))
o.append(table(['종류', '어떻게 정해지는가', '보드에서의 취급'], [
    ['<td class="id">user</td>', '아래 어느 것에도 해당하지 않는 세션.', '규칙을 받고, 연결되며, 전환을 만듭니다.'],
    ['<td class="id">spawned</td>', 'SessionStart에서 차례로 봅니다. (1) 환경 변수 `KOGUMA_PARENT_SESSION`이 있다. (2) `claude -p`로 돈다(`CLAUDE_CODE_ENTRYPOINT`가 `sdk`로 시작하거나 `CLAUDE_CODE_SESSION_ATTENDED=0`). (3) 조상 process에 다른 `claude`가 있다.', '규칙도 문맥도 받지 않습니다. 부모 세션을 알면 부모의 연결을 물려받습니다.'],
    ['<td class="id">unrelated</td>', 'agent가 `session bind --unrelated`를 불렀다(명령어 하나를 묻는 짧은 일, 다른 agent가 맡긴 brief로 시작한 세션).', '전환을 만들지 않습니다.'],
    ['<td class="id">tidy</td>', '정리 대화(`/koguma:sort`)가 `session bind --tidy`를 불렀다.', '전환을 만들지 않습니다.'],
]))
o.append(p('background 세션(`claude --bg`, `/fork`)은 daemon이 띄우므로 조상에 `claude daemon`이 있습니다. 조상을 따라가다 `claude bg-pty-host`를 만나면 탐색을 멈추므로 이런 세션은 사용자 세션으로 봅니다. 다른 agent가 background로 띄운 세션은 조상만으로는 가려낼 수 없어, 띄우는 쪽이 `KOGUMA_PARENT_SESSION`을 붙이거나 규칙의 "brief로 시작했으면 `--unrelated`"로 거릅니다.'))

# 04
o.append(h2('verdict', '04', '판정과 문맥'))
o.append(p('`koguma hook prompt`는 입력마다 verdict 하나를 정하고, 그에 맞는 문맥을 agent에게 넘깁니다. hook은 사실과 명령만 넘기고, 사용자에게 하는 말은 agent가 답변 안에서 합니다.'))
o.append(table(['verdict', '뜻', 'agent에게 넘기는 것', 'agent가 하는 일'], [
    ['<td class="id">skip</td>', '전환을 만들지 않는 세션(`spawned`, `unrelated`, `tidy`).', '없음', '없음'],
    ['<td class="id">unbound</td>', '아직 어느 task에도 연결되지 않은 세션.', '첫 입력에는 보드의 에픽과 task 목록, 그 뒤에는 한 줄. 보드가 비어 있으면 아무것도 넘기지 않습니다.', '입력을 보드와 대조해 `session bind`를 부릅니다.'],
    ['<td class="id">same</td>', '직전에 하던 곳과 같은 곳.', '연결된 task 한 줄.', '없음. 입력이 다른 일로 읽히면 다시 연결합니다.'],
    ['<td class="id">switch</td>', '다른 곳에서 넘어왔다.', '떠나온 task와 경과 시간, 정리할 것의 수, 사유를 적는 명령, 물을 때 쓸 문장.', '사유가 읽히면 조용히 적고, 읽히지 않으면 답변 끝에 한 번 묻습니다.'],
    ['<td class="id">return</td>', '하다 만 task나 내려놓은 task로 돌아왔다.', '다음 행동과 이유.', '답변을 다음 행동에서 시작합니다. 묻지 않습니다.'],
    ['<td class="id">start</td>', '긴 공백(설정 `idle_gap_hours`) 뒤의 첫 입력.', '다음 행동과 이유.', '`return`과 같습니다.'],
]))
o.append('<h3>문맥의 실제 모양</h3>')
o.append(p('연결되지 않은 세션의 첫 입력:'))
o.append(term('''[koguma] 이 세션(<세션 id>)은 아직 보드의 어느 task에도 연결되지 않았다. 요청을 처리하기 전에 규칙의 "연결"대로 이 입력을 아래 보드와 대조해 koguma session bind --session <세션 id> ...를 부른다. 인사처럼 일이 아닌 입력이면 아무것도 하지 않는다.
보드:
- e2 rest-api / 구조 진단과 개선 구조 설계 (Todo, 끝의 조건: ...)
  - t2 액션아이템 실행 (시작 전)
  - t4 하네스 환경 설계 (시작 전)'''))
o.append(p('다른 일을 열어 둔 채 넘어왔을 때:'))
o.append(term('''[koguma] 전환: 이 세션(<세션 id>)이 t4 "rest-api / ... / 하네스 환경 설계"에 왔다. 떠나온 곳: t1 "inbox / ... / ...", 38분 전에 떠남, 하다 맒이 됨. 정리할 것 4.
넘어온 이유가 이 입력에서 읽히면 말없이: koguma switch reason --session <세션 id> "<이유, 50자 안팎>"
읽히지 않으면 요청을 처리한 뒤 답변 맨 끝에 이 두 줄을 그대로 덧붙인다:
`koguma` inbox / ...을 38분 전에 열어 둔 채 넘어왔습니다.
왜 넘어오셨습니까? 한 줄로 알려 주십시오. (정리할 것 4)'''))
o.append(p('하다 만 task로 돌아왔을 때:'))
o.append(term('''[koguma] 돌아옴: 이 세션(<세션 id>)이 하다 만 task t2 "rest-api / ... / 액션아이템 실행"으로 돌아왔다.
다음 행동: <적혀 있던 다음 행동> (이유: <이유>)
답변을 이 다음 행동에서 시작한다. 작업 내용으로 다루고 보드나 전환은 말하지 않는다. 묻지 않는다. 입력이 구체적인 요청이면 그 요청이 먼저다.'''))
o.append('<h3>도착 처리</h3>')
o.append(p('세션이 어느 곳에 도착하면(`hook prompt`, `session bind`, 세션용 `proposal adopt`) 다음이 한 transaction으로 일어납니다.'))
o.append(ul([
    '**떠나온 쪽**: 직전에 하던 task가 하는 중이었으면, 그 task에 아직 일하는 세션(응답 중이거나 응답을 마친 지 `wait_grace_min` 안)이 없을 때만 하다 맒으로 바꿉니다.',
    '**도착한 쪽**: task를 하는 중으로 바꾸고, 그 에픽을 Doing으로 올립니다.',
    '**전환의 종류**: 긴 공백 뒤면 `start`, 하다 맒이나 내려놓음에서 왔으면 `return`, 그 밖은 `switch`입니다. 사유는 `switch`일 때만 묻습니다.',
    '전환 기록은 설정 `trail_keep`(첫 값 50)건까지 둡니다.',
]).replace('**떠나온 쪽**', '<b>떠나온 쪽</b>').replace('**도착한 쪽**', '<b>도착한 쪽</b>').replace('**전환의 종류**', '<b>전환의 종류</b>'))

# 05
o.append(h2('rules', '05', '작업 세션 규칙'))
o.append(p('`plugin/rules/session.md`의 내용입니다. SessionStart hook이 사용자 세션에 한 번 주입하며, 세션 id가 채워져 들어갑니다.'))
o.append('<h3>말하지 않는 것이 기본</h3>')
o.append(p('agent가 보드 일로 사용자에게 말하는 것은 다섯 경우뿐입니다. 그 줄은 `koguma`로 시작하고, 한 답변에 보드 질문은 하나만 합니다.'))
o.append(ol([
    '넘어온 이유가 읽히지 않을 때',
    '보드에 없는 새 일을 꺼냈을 때',
    '연결할 task를 하나로 고를 수 없을 때',
    '세션 안에서 다른 일로 읽히는데 확신이 없을 때',
    '다 쪼갠 에픽의 마지막 task가 끝났을 때',
]))
o.append(p('그 밖에는 연결, 전환, 기록, 명령의 결과를 알리지 않습니다. 추측하지 않고, 확신이 없으면 묻습니다.'))
o.append('<h3>상황마다 agent가 하는 일</h3>')
o.append(table(['상황', '부르는 명령', '사용자에게'], [
    ['입력이 task 하나로 좁혀진다', cmd('`session bind --session S --task T`'), '말하지 않습니다.'],
    ['에픽은 맞는데 맞는 task가 없다', cmd('`session bind --session S --epic E --propose "작업 한 줄"`'), '말하지 않습니다. 그 작업은 task 후보로 제안함에 들어갑니다.'],
    ['보드에 없는 새 일이다', cmd('`session bind --session S --off-board --propose "새 일 한 줄"`'), '요청을 멈추고, 열어 둔 일과 수를 보여 준 뒤 돌아갈지 지금 할지 묻습니다.'],
    ['후보가 여럿이다', cmd('답을 받은 뒤 `session bind ... --by asked`'), '번호를 붙여 어느 task인지 묻습니다.'],
    ['명령어 하나를 묻는 짧은 일이다', cmd('`session bind --session S --unrelated`'), '말하지 않습니다.'],
    ['인사, 고맙다는 말, 방금 한 질문의 답', cmd('없음'), '말하지 않습니다.'],
    ['전환이고 이유가 입력에서 읽힌다', cmd('`switch reason --session S "이유"`'), '말하지 않습니다.'],
    ['전환이고 이유가 읽히지 않는다', cmd('답을 받으면 `switch reason --session S --source asked "요약"`, 답이 아니면 `--source none`'), '요청을 먼저 처리하고 답변 끝에 두 줄로 한 번 묻습니다. 다시 묻지 않습니다.'],
    ['새 일을 지금 하겠다고 한다', cmd('`proposal adopt R --session S --done-when "조건" --project 이름`'), '끝났다고 말할 조건을 한 줄 받습니다.'],
    ['새 일 대신 돌아가겠다고 한다', cmd('`where T`'), '돌아갈 명령과 다음 행동 두 줄을 보여 줍니다.'],
    ['사용자가 끝났다고 말한다', cmd('`task done --session S`'), '말하지 않습니다. 에픽의 마지막 task였으면 에픽도 끝났는지 한 번 묻고, 그렇다면 `epic done --session S`.'],
    ['사용자가 "여기까지"라고 한다', cmd('확인받은 뒤 `task park --session S --next ".." --why ".." --resume-when ".."`'), '여기까지, 여기부터, 왜, 다시 올 계기 네 줄을 보여 주고 확인을 받습니다.'],
]))
o.append('<h3>그 밖의 규칙</h3>')
o.append(ul([
    '보드에 적는 글(이유, 제안, 다음 행동, 끝의 조건)은 제목 수준으로 짧게 씁니다. 코드, 파일 경로, 내부 식별자, 설계 상세는 적지 않습니다.',
    '작업 세션의 agent는 편집용 명령(`epic add`, `task add`, `task edit`, `task set` 등)을 쓰지 않습니다. 그것은 정리 대화의 일입니다.',
    '다른 agent가 맡긴 brief로 시작한 세션이면 `session bind --unrelated`만 부르고 보드 이야기를 하지 않습니다.',
    '`koguma`가 없거나 오류를 내면 보드 일은 그만두고 요청만 처리합니다.',
]))

# 06
o.append(h2('sort', '06', '정리 대화'))
o.append(p('`/koguma:sort`로 엽니다(`plugin/skills/sort/SKILL.md`). 이 대화에서만 편집용 명령을 씁니다. 사용자가 고른 것만 바꾸고, 사용자가 말하지 않은 것을 지어내지 않습니다.'))
o.append('<h3>시작</h3>')
o.append(ol([
    '`koguma session bind --session <세션 id> --tidy`로 이 대화가 전환을 만들지 않게 표시합니다.',
    '`koguma view`를 읽습니다. 보드가 비어 있으면 처음 채우기로, 아니면 정리로 갑니다.',
]))
o.append('<h3>정리</h3>')
o.append(p('`koguma sort queue`가 주는 항목을 하나씩 보여 주고, 그 항목의 선택지를 번호로 고르게 합니다. 순서는 하다 만 task(오래 떠난 순), 제안(오래된 순), 오래 내려놓은 task입니다.'))
o.append(table(['항목', '뜻', '선택지'], [
    ['<td class="nw"><b>하다 만 task</b></td>', '하는 중이다가 다른 일로 넘어가며 남은 task.', '이어서 한다(상태를 바꾸지 않고 돌아가는 방법을 보여 줌), 내려놓는다, 완료, 버린다'],
    ['<td class="nw"><b>제안</b></td>', '새 에픽이나 task의 후보. 보드 밖 전환, task 미정 연결, 작업 중 발견, 덤프 칸, 사용자가 직접 적은 것에서 나옵니다.', '채택한다(새 에픽), 채택한다(새 task), 기존 task에 넣는다, 덤프 칸으로 보낸다, 버린다 가운데 그 제안에 맞는 것'],
    ['<td class="nw"><b>오래 내려놓은 task</b></td>', '내려놓은 지 `park_stale_days`(첫 값 7일)가 지난 task.', '이어서 한다, 계속 내려놓는다, 완료, 버린다'],
]))
o.append(ul([
    '내려놓을 때는 다음 행동이 맞는지 확인받고 다시 올 계기를 한 줄 받습니다.',
    '새 에픽으로 채택할 때는 끝났다고 말할 조건을 한 줄 받습니다.',
    '10개를 처리했거나 10분이 지나면 남은 것이 있어도 끝내고 `koguma count`를 보여 줍니다.',
]))
o.append('<h3>처음 채우기</h3>')
o.append(ol([
    '`koguma seed candidates --days 14`로 이 Mac의 최근 세션을 폴더별로 받습니다. 세션마다 첫 입력의 앞 80자만 봅니다. transcript 파일은 열지 않습니다.',
    '다른 agent가 띄운 세션(맡김 문장으로 시작하는 것)을 뺍니다.',
    '폴더마다 같은 일을 가리키는 세션을 묶어 끝이 있는 일 하나로 만듭니다. 최근 것부터 10개까지 번호를 붙여 보여 줍니다.',
    '고른 것마다 끝의 조건을 받아 `epic add`와 `task add`를 부릅니다. 끝이 없는 일이면 `dump add`로 덤프 칸에 넣습니다.',
    '빠진 일은 따로 넣지 않습니다. 그 일의 세션에 입력이 들어올 때 보드가 받습니다.',
]))

# 07
o.append(h2('cli', '07', 'CLI'))
o.append(p('모양은 `koguma <묶음> <동작> [위치 인자] [--옵션 값]`입니다. 값이 없는 옵션은 true로 읽습니다.'))
o.append(ul([
    '출력은 stdout의 JSON 한 덩어리입니다. 사람이 읽는 `show`, `trail`, `count`만 기본이 글이고 `--json`을 받습니다.',
    '오류는 stdout의 `{"error":{"code":"...","message":"..."}}`와 exit code 1입니다. code는 `not_found`, `invalid`, `too_long`, `not_bound`, `not_allowed`, `conflict`입니다.',
    'id는 접두어를 붙여 보입니다: 프로젝트 `p3`, 에픽 `e3`, task `t12`, 제안 `r4`, 덤프 `d2`, 전환 `s9`. 명령은 `t12`와 `12`를 모두 받습니다.',
    '글자 수 제한을 넘으면 `too_long`입니다: 제목 60자, 끝의 조건과 다음 행동과 다시 올 계기와 제안 80자, 이유 60자, 목적 160자.',
    '전체 목록은 `koguma help`가 보여 줍니다.',
]))

READ = [
    ('', '`koguma board`', '보드를 terminal 전체 화면으로 봅니다. 읽기 전용이고 `q`로 나갑니다.'),
    ('show', '`koguma show`', '보드 전체를 글로 봅니다. 지금 하는 일, 최근 전환, 하다 만 task와 돌아가는 명령, 칸별 에픽.'),
    ('count', '`koguma count`', '정리할 것의 수 한 줄. 하다 만 task, 제안, 오래 내려놓은 task를 셉니다. Claude Code statusline에 넣어 늘 보이게 합니다(연결 방법은 추후 안내).'),
    ('trail', '`koguma trail [--limit 10]`', '최근 전환과 이유.'),
    ('where', '`koguma where T`', '그 task로 돌아가는 방법과 다음 행동. 같은 Mac의 세션이면 `cd ... && claude --resume ...` 명령을 줍니다.'),
    ('view', '`koguma view`', '화면용 JSON. 보드 전체가 들어 있고, 정리 대화가 시작할 때 읽습니다.'),
    ('watch', '`koguma watch`', '원본이 바뀔 때마다 `{"rev":123}` 한 줄을 냅니다. 끝나지 않습니다.'),
]
SESSION = [
    ('session.bind', '`koguma session bind --session S --task T [--by inferred|asked]`', '세션을 task에 연결하고 도착 처리를 합니다.'),
    ('session.bind', '`koguma session bind --session S --epic E --propose "작업 한 줄"`', '에픽에 연결합니다(task 미정). 그 작업을 task 후보로 제안함에 넣습니다.'),
    ('session.bind', '`koguma session bind --session S --off-board --propose "새 일 한 줄"`', '보드 밖으로 표시하고 새 일을 제안함에 넣습니다. 결과에 되물을 재료(직전 task, 벌여 둔 일의 수)가 붙습니다.'),
    ('session.bind', '`koguma session bind --session S --unrelated`', '보드와 무관하다고 선언합니다. 전환을 만들지 않습니다.'),
    ('session.bind', '`koguma session bind --session S --tidy`', '정리 대화로 표시합니다. 전환을 만들지 않습니다.'),
    ('switch.reason', '`koguma switch reason --session S "사유" [--source inferred|asked|none]`', '이 세션에 도착한 가장 최근 전환에 사유를 붙입니다. `none`이면 글 없이 닫습니다.'),
    ('task.next', '`koguma task next --session S "다음 행동" --why "이유"`', '연결된 task의 다음 행동을 덮어씁니다. 규칙으로 시키지는 않습니다.'),
    ('task.done', '`koguma task done --session S`', '연결된 task를 완료로. 사용자가 끝났다고 말했을 때만 부릅니다. 결과의 `epic_last`는 다 쪼갠 에픽의 마지막 task였다는 뜻입니다.'),
    ('task.park', '`koguma task park --session S --next ".." --why ".." --resume-when ".."`', '연결된 task를 내려놓음으로. 사용자가 "여기까지"를 확인했을 때만 부릅니다.'),
    ('epic.done', '`koguma epic done --session S`', '연결된 task의 에픽을 Done으로. 사용자가 확인했을 때만 부릅니다.'),
    ('propose', '`koguma propose "한 줄" [--session S] [--kind epic|task] [--epic E]`', '제안함에 넣습니다.'),
    ('proposal.adopt', '`koguma proposal adopt R --session S --done-when "끝의 조건" --project 이름`', '자기 세션이 낸 제안의 채택. 에픽과 첫 task를 만들고 세션을 그 task에 연결합니다.'),
]
EDIT = [
    ('project.add', '`koguma project add <이름>`', '프로젝트 만들기.'),
    ('project.archive', '`koguma project archive P`', '프로젝트 보관.'),
    ('epic.add', '`koguma epic add --project <이름> --title .. --done-when .. [--status backlog|todo] [--purpose ..]`', '에픽 만들기. 프로젝트가 없으면 함께 만듭니다. 기본 status는 `todo`입니다.'),
    ('epic.edit', '`koguma epic edit E [--title ..] [--done-when ..] [--purpose ..] [--project 이름] [--split-done yes|no]`', '에픽 고치기. `--split-done`은 task를 다 쪼갰는지의 표시입니다.'),
    ('epic.move', '`koguma epic move E --status backlog|todo`', '칸 옮기기. Doing과 Done은 손으로 바꾸지 않습니다.'),
    ('epic.done', '`koguma epic done E`', '에픽을 Done으로. 남은 task는 함께 닫습니다.'),
    ('epic.drop', '`koguma epic drop E`', '에픽을 버림으로. 남은 task는 함께 닫습니다.'),
    ('epic.delete', '`koguma epic delete E`', '잘못 만든 에픽을 없앱니다. 연결된 세션은 연결이 풀립니다.'),
    ('task.add', '`koguma task add --epic E --title .. [--next .. --why ..]`', 'task 만들기.'),
    ('task.edit', '`koguma task edit T [--title ..] [--next .. --why ..] [--resume-when ..] [--epic E]`', 'task 고치기.'),
    ('task.set', '`koguma task set T --state done|drop|park|todo [--next .. --why ..] [--resume-when ..]`', '상태 바꾸기. `park`는 `--resume-when`이 필요합니다. `todo`는 버린 task를 되살릴 때만 됩니다.'),
    ('task.delete', '`koguma task delete T`', '잘못 만든 task를 없앱니다.'),
    ('proposal.adopt', '`koguma proposal adopt R --as epic --project 이름 --done-when .. [--title ..] [--task-title ..]`', '제안을 에픽과 첫 task로 채택.'),
    ('proposal.adopt', '`koguma proposal adopt R --as task --epic E [--title ..]`', '제안을 새 task로 채택. `--into T`이면 기존 task에 넣습니다.'),
    ('proposal.dump', '`koguma proposal dump R`', '제안을 덤프 칸으로 보냅니다.'),
    ('proposal.drop', '`koguma proposal drop R`', '제안을 버립니다.'),
    ('dump.add', '`koguma dump add "북마크읽기,알고리즘풀기"`', '끝이 없는 일을 덤프 칸에 넣습니다.'),
    ('dump.remove', '`koguma dump remove D`', '덤프 항목을 지웁니다.'),
    ('dump.propose', '`koguma dump propose D "끝이 있는 일 한 줄"`', '덤프 항목에서 끝이 있는 일 하나를 떼어 제안함에 넣습니다. 덤프 항목은 그대로 남습니다.'),
    ('sort.queue', '`koguma sort queue`', '정리 대화가 하나씩 보여 줄 차례와 선택지.'),
    ('seed.candidates', '`koguma seed candidates [--days 14]`', '처음 채우기의 재료. 보드에 아무것도 쓰지 않습니다.'),
    ('settings.get', '`koguma settings get`', '설정 보기.'),
    ('settings.set', '`koguma settings set <key> <value>`', '설정 바꾸기.'),
    ('export', '`koguma export [파일]`', '원본의 표 전체를 JSON 한 묶음으로 내보냅니다. `local.db`는 넣지 않습니다.'),
    ('import', '`koguma import <파일>`', '내보낸 것을 들여옵니다. 비어 있는 원본에만 됩니다.'),
    ('init', '`koguma init`', '저장소를 만들고 설정의 첫 값을 넣습니다. 다른 명령도 저장소가 없으면 스스로 만듭니다.'),
]
INNER = [
    ('', '`koguma hook session-start|prompt|stop|interrupt|session-end`', 'Claude Code의 hook이 stdin으로 event JSON을 넘겨 부릅니다(03절).'),
    ('', '`koguma hook summarize`', '요약 process의 진입입니다. Stop hook이 떼어 띄웁니다(08절).'),
    ('hook.prompt', '`hook.prompt`', '입력 하나의 판정. `koguma hook prompt`가 부릅니다.'),
    ('hook.stop', '`hook.stop`', '응답 끝의 기록.'),
    ('session.continue', '`session.continue`', '`/clear`로 세션 id가 바뀌었을 때 이전 세션의 연결을 새 세션으로 옮깁니다.'),
    ('summary.targets', '`summary.targets`', '다음 행동이 낡은 하다 만 task의 목록.'),
    ('task.autonext', '`task.autonext`', '요약 process가 다음 행동을 적습니다. 이미 최신이면 아무것도 하지 않습니다.'),
    ('local.session', '`local.session`', '세션의 작업 폴더와 transcript 경로를 `local.db`에 적습니다.'),
    ('local.hook', '`local.hook`', 'hook이 세션마다 `local.db`에 두는 상태(process id, 세션의 종류, 마지막 응답 등).'),
    ('local.cleared', '`local.cleared`', '같은 process에서 방금 `/clear`로 끝난 세션을 찾습니다.'),
]
def rows(items):
    return [[cmd(c), d] for _, c, d in items]
o.append('<h3>읽기</h3>')
o.append(p('누구나 부릅니다. 보드를 바꾸지 않습니다.'))
o.append(table(['명령', '하는 일'], rows(READ)))
o.append('<h3>작업 세션용</h3>')
o.append(p('`--session`을 받는 명령입니다. 세션의 agent가 규칙에 따라 부르며, 사용자가 직접 칠 일은 없습니다. 세션 id는 hook이 넘기는 문맥에 들어 있습니다.'))
o.append(table(['명령', '하는 일'], rows(SESSION)))
o.append('<h3>편집용</h3>')
o.append(p('`--session` 없이 부릅니다. 정리 대화와 사용자가 씁니다.'))
o.append(table(['명령', '하는 일'], rows(EDIT)))
o.append('<h3>hook과 내부용</h3>')
o.append(p('hook과 요약 process가 쓰는 것입니다. 직접 부를 일은 없으며, 문제를 살필 때 참고합니다.'))
o.append(table(['명령 또는 op', '하는 일'], rows(INNER)))

# 08
o.append(h2('summary', '08', '다음 행동 요약'))
o.append(p('하다 만 task로 돌아왔을 때 답변이 "다음 행동"에서 시작하려면 그 값이 적혀 있어야 합니다. 응답마다 agent가 적게 하면 느려지고 군말이 붙으므로, 다음 두 경우에만 적습니다.'))
o.append(ul([
    '사용자가 "여기까지"라고 할 때: agent가 확인받은 다음 행동을 `task park`로 적습니다.',
    '하다 만 채 떠났을 때: Stop hook이 떼어 띄운 process(`koguma hook summarize`)가 그 task를 작업하던 세션의 마지막 응답(없으면 transcript의 끝부분)을 `claude -p`에 넘겨 다음 행동 한 줄과 이유 한 줄을 받고 적습니다.',
]))
o.append(ul([
    '요약에 쓰는 model은 설정 `summary_model`(첫 값 `haiku`)입니다.',
    '요약용 `claude -p`는 `KOGUMA_INNER=1`로 돌아 hook을 다시 부르지 않고, `$KOGUMA_HOME/summarize/`의 빈 폴더에서 돕니다.',
    '그 task의 다음 행동이 이미 마지막 응답보다 새것이면 아무것도 하지 않습니다.',
    '마지막 응답은 `local.db`에만 덮어써 두며 원본에 가지 않습니다. 실패하면 조용히 끝내고 `hook.log`에 남깁니다.',
]))

# 09
o.append(h2('data', '09', '설정과 데이터'))
o.append(table(['경로', '내용'], [
    ['<td class="id">$KOGUMA_HOME</td>', '기본값은 `~/Library/Application Support/koguma`. 환경 변수로 바꿀 수 있습니다.'],
    ['<td class="id">board.db</td>', '원본. 에픽, task, 세션의 연결, 전환 기록, 제안함, 설정. `koguma export`가 내보내는 것입니다.'],
    ['<td class="id">local.db</td>', '이 Mac에만 두는 것. 세션의 작업 폴더와 transcript 경로, hook이 쓰는 세션 상태, 마지막 응답 앞부분. export에 들어가지 않습니다.'],
    ['<td class="id">hook.log</td>', 'hook과 요약이 실패한 기록. 512KB를 넘으면 `hook.log.old`로 넘깁니다.'],
]))
o.append(p('설정은 `koguma settings get`으로 보고 `koguma settings set <key> <value>`로 바꿉니다.'))
o.append(table(['key', '첫 값', '뜻'], [
    ['<td class="id">idle_gap_hours</td>', '6', '마지막 입력 뒤 이만큼(시간) 비면 하던 task를 모두 하다 맒으로 봅니다.'],
    ['<td class="id">wait_grace_min</td>', '10', '다른 세션이 응답을 마친 지 이만큼(분) 안이면 그 세션은 아직 일하는 중으로 봅니다.'],
    ['<td class="id">park_stale_days</td>', '7', '내려놓은 지 이만큼(일) 지난 task를 정리할 것에 넣습니다.'],
    ['<td class="id">trail_keep</td>', '50', '전환 기록을 몇 건까지 둘지.'],
    ['<td class="id">keep_days</td>', '30', '`local.db`의 hook 세션 상태를 며칠 둘지.'],
    ['<td class="id">summary_model</td>', 'haiku', '다음 행동 요약에 쓰는 model.'],
]))
o.append(p('`nudge_at`, `split_nudge_at`, `debounce_min`, `lock_at`은 자리만 있고 아직 쓰지 않습니다. 설치와 제거, 저장 구조의 상세는 스펙에 있습니다.'))

# 10
o.append(h2('trouble', '10', '추적이 안 될 때'))
o.append(p('세션에서 일하는데 보드에 아무것도 생기지 않으면 다음 순서로 봅니다.'))
o.append(table(['확인할 것', '방법', '조치'], [
    ['보드가 비어 있는가', '`koguma show`', '보드가 비어 있으면 hook은 문맥을 넘기지 않습니다(모든 일이 보드 밖이 되어 매번 되묻게 되므로). `/koguma:sort`로 처음 채우기를 합니다.'],
    ['세션이 설치 전에 열렸는가', '세션을 연 시각과 설치 시각을 견줍니다.', 'hook과 규칙은 세션이 시작될 때 붙습니다. 세션을 끝내고 `claude --resume <세션 id>`로 다시 엽니다.'],
    ['background 세션인가', '`claude agents`', 'background 세션은 `/exit`로 끝나지 않고 화면만 떨어집니다. `claude attach`도 돌고 있던 process에 다시 붙을 뿐입니다. `claude stop <id>` 뒤 `claude attach <id>`로 process를 새로 띄웁니다.'],
    ['세션이 `spawned`로 가려졌는가', '`koguma local hook --session-id <세션 id>`의 `spawned`', '1이면 다른 agent가 띄운 세션으로 보아 건너뜁니다. 사용자 세션인데 1이면 조상 process를 확인합니다(03절 "세션의 종류").'],
    ['hook이 실패했는가', '`$KOGUMA_HOME/hook.log`', 'hook은 실패해도 세션을 막지 않고 여기에만 남깁니다.'],
    ['`koguma`를 찾지 못하는가', '`which koguma`', 'wrapper는 PATH, `~/.local/bin/koguma`, 저장소의 `bin/koguma.js` 순으로 찾습니다. 어디에도 없으면 조용히 끝납니다.'],
    ['명령마다 확인을 묻는가', 'permission 설정', 'default permission mode라면 `Bash(koguma *)`를 허용해 둡니다.'],
]))
o.append('''</main>
</body>
</html>''')
out = '\n'.join(o)
assert '—' not in out and '–' not in out, 'dash found'

# 명령 표가 등록된 op를 빠짐없이 다루는지 확인한다
help_ = subprocess.run(['node', os.path.join(here, '../../bin/koguma.js'), 'help'], capture_output=True, text=True, check=True).stdout
registered = set(help_.split(':', 1)[1].split(', hook ')[0].replace(' ', '').split(','))
covered = {k for k, _, _ in READ + SESSION + EDIT + INNER if k} | {'watch'}
missing, extra = registered - covered, covered - registered - {'watch'}
assert not missing and not extra, f'명령 표와 op가 어긋남: 빠짐 {sorted(missing)}, 없는 op {sorted(extra)}'

open(os.path.join(here, '../proposal/guide.html'), 'w', encoding='utf-8').write(out)
print(len(out))
