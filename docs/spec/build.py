# 스펙 페이지를 만든다: mapping.json(제안서 요구사항과 구현의 대조표) + 아래의 고정 글 -> ../proposal/spec.html
# 스타일은 제안서(template.html)의 <style>을 그대로 가져다 쓴다.
import json, html, re, os
here = os.path.dirname(os.path.abspath(__file__))
m = json.load(open(os.path.join(here, 'mapping.json'), encoding='utf-8'))
tpl = open(os.path.join(here, '../proposal/template.html'), encoding='utf-8').read()
style = tpl[tpl.index('<style>'):tpl.index('</style>') + 8]

def e(t):
    t = html.escape(str(t or ''), quote=False)
    return re.sub(r'`([^`]+)`', r'<code>\1</code>', t)

ST = {'done': ('됨', 'p1'), 'partial': ('일부', ''), 'differs': ('다르게 됨', ''), 'not_built': ('없음', 'off'), 'unverified': ('미확인', 'off')}
def chip(s):
    lab, cls = ST[s]
    return f'<span class="st {cls}">{lab}</span>'
def h2(id_, no, t):
    return f'<h2 id="{id_}"><span class="px no">{no}</span>{t}<span class="rule" aria-hidden="true"></span></h2>'
def table(head, rows, cls=''):
    th = ''.join(f'<th>{h}</th>' for h in head)
    tr = ''.join('<tr>' + ''.join(c if c.startswith('<td') else f'<td>{c}</td>' for c in r) + '</tr>' for r in rows)
    return f'<div class="scroll"><table class="{cls}"><thead><tr>{th}</tr></thead><tbody>{tr}</tbody></table></div>'

reqs = m['requirements']
cnt = {k: sum(1 for r in reqs if r['status'] == k) for k in ST}
fr = [r for r in reqs if r['id'].startswith('FR')]
nfr = [r for r in reqs if r['id'].startswith('NFR')]

toc = [('summary', '요약'), ('parts', '구성'), ('storage', '저장'), ('states', '상태와 전이'), ('switch', '전환 판정'),
       ('session', '세션에서 일어나는 일'), ('screen', '화면'), ('commands', '명령'), ('settings', '설정'),
       ('compare', '제안서 대조'), ('questions', '열린 질문의 현재 값'), ('known', '알려진 결함'), ('install', '설치와 제거')]
o = []
o.append(f'''<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>koguma 스펙</title>
<meta name="claude:search" content="koguma(고구마수확기) MVP의 스펙 문서. 지금 실제로 돌아가는 구성, 저장 구조, task 상태와 전이, 전환 판정 규칙, 세션 hook의 동작, 명령과 설정을 적고, 제안서의 요구사항 76개와 구현을 하나씩 대조한 표를 싣는다. 회색 종이 바탕에 검정 잉크, 각진 2px 선, 픽셀 글꼴 라벨의 전자잉크 화면처럼 보인다. Specification, as-built spec, requirements traceability.">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Nanum+Gothic+Coding:wght@700&family=Noto+Sans+KR:wght@500;700;800;900&family=Silkscreen&display=swap" rel="stylesheet">
{style}
<style>
.bar a{{color:inherit;text-decoration:none;border-bottom:2px solid var(--ink)}}
main a{{color:var(--ink);text-decoration-thickness:2px;text-underline-offset:3px}}
.toc{{display:flex;flex-wrap:wrap;gap:0;margin:32px 0 0;border:2px solid var(--ink);border-right:0;border-bottom:0}}
.toc a{{flex:1 1 auto;min-height:44px;display:flex;align-items:center;padding:8px 14px;border-right:2px solid var(--ink);border-bottom:2px solid var(--ink);color:var(--ink);text-decoration:none;font-weight:700;font-size:.92em;white-space:nowrap}}
.toc a:hover{{background:var(--ink);color:var(--paper)}}
.toc a .px{{margin-right:6px;color:var(--mid)}}.toc a:hover .px{{color:inherit}}
h2{{scroll-margin-top:16px}}h2 .no{{color:var(--mid)}}
main>p,main>ul,main>ol,main>blockquote{{max-width:760px}}
.tiles{{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:0;border:2px solid var(--ink);border-right:0;margin:0 0 16px}}
.tile{{padding:12px 14px;border-right:2px solid var(--ink)}}
.tile .n{{font-size:2.2em;font-weight:900;line-height:1.1;font-variant-numeric:tabular-nums}}
.tile .l{{font-weight:700}}.tile .s{{color:var(--mid);font-size:.82em}}
.st{{display:inline-block;padding:3px 6px;border:2px solid var(--ink);font-weight:800;font-size:.78em;line-height:1.2;white-space:nowrap}}
.st.p1{{background:var(--ink);color:var(--paper)}}.st.off{{border-style:dashed;color:var(--mid);border-color:var(--mid)}}
td .ev{{display:block;margin-top:4px;font:700 .78em/1.5 var(--mono);color:var(--mid);overflow-wrap:anywhere}}
td .gapt{{display:block;margin-top:4px}}
tr.grp td{{background:var(--fill);font-weight:800;border-bottom:2px solid var(--ink);border-top:2px solid var(--ink)}}
.filter{{display:flex;flex-wrap:wrap;gap:0;margin:0 0 12px;border:2px solid var(--ink);border-right:0;width:fit-content;max-width:100%}}
.filter button{{min-height:40px;padding:6px 12px;border:0;border-right:2px solid var(--ink);background:var(--paper);color:var(--ink);font:700 .88em/1.2 inherit;font-family:inherit;cursor:pointer}}
.filter button:hover,.filter button[aria-pressed=true]{{background:var(--ink);color:var(--paper)}}
td.c{{text-align:center;white-space:nowrap}}td.x{{color:var(--mid)}}
figure svg text.m{{font:700 11px/1 var(--mono)}}
figure svg .ln{{stroke:currentColor;stroke-width:2;fill:none}}
figure svg .lnd{{stroke:currentColor;stroke-width:2;fill:none;stroke-dasharray:5 4}}
</style>
</head>
<body>
<header class="bar px"><span>potato tuber machine</span><span class="gap"></span><a href="index.html">proposal</a><a href="guide.html">guide</a><span>spec · as built 2026-12-17</span></header>
<main>
<p class="kicker px" lang="en">Specification · as built</p>
<h1>koguma 스펙</h1>
<p class="lead">2026-12-17 현재 이 Mac에 설치되어 돌아가는 koguma(고구마수확기 MVP)가 무엇을 어떻게 하는지 적은 문서입니다. <a href="index.html">제안서</a>는 만들고자 한 것을, 이 문서는 만들어진 것을 적습니다. 모든 항목은 코드와 테스트에서 확인한 것이며, 제안서와 다른 곳과 아직 없는 곳은 "제안서 대조"에 모았습니다.</p>
<nav class="toc" aria-label="목차">''')
for i, (id_, t) in enumerate(toc, 1):
    o.append(f'<a href="#{id_}"><span class="px">{i:02d}</span>{t}</a>')
o.append('</nav>')

# 01
o.append(h2('summary', '01', '요약'))
o.append('<p>세션에 입력할 때마다 hook이 그 세션을 보드의 task와 맞춰 보고 전환을 기록합니다. 사용자에게 닿는 곳은 늘 보이는 숫자, 세션의 agent가 답이 필요할 때만 하는 질문, 읽기 전용 보드 화면(<code>koguma board</code>) 셋입니다. 화면은 모두 terminal 안에 있습니다(2026-12-18에 Electron 앱을 걷어내고 TUI로 옮겼습니다). 편집은 정리 대화(<code>/koguma:sort</code>)와 CLI로 합니다.</p>')
o.append('<div class="tiles">')
for k, sub in [('done', '제안서대로 동작'), ('partial', '일부만 됨'), ('differs', '되지만 제안서와 다름'), ('not_built', 'MVP에서 뺐거나 P2'), ('unverified', '코드로 판정 못 함')]:
    o.append(f'<div class="tile"><div class="n">{cnt[k]}</div><div class="l">{ST[k][0]}</div><div class="s">{sub}</div></div>')
o.append('</div>')
o.append(f'<p class="sub">제안서의 요구사항 {len(reqs)}개(기능 {len(fr)}, 비기능 {len(nfr)})를 코드와 하나씩 맞춰 본 결과입니다. 테스트는 71건이 통과합니다.</p>')
o.append('''<h3>MVP에 넣은 것</h3>
<ul><li>저장소(SQLite 파일 하나)와 그 앞의 저장소 층, CLI <code>koguma</code></li>
<li>Claude Code plugin: hook 다섯, 작업 세션용 규칙, 정리 대화 <code>/koguma:sort</code>(처음 채우기 포함)</li>
<li>하다 만 task의 다음 행동을 세션 밖에서 요약해 적는 process</li>
<li>보드 화면 <code>koguma board</code>: terminal 전체 화면, 읽기 전용</li></ul>
<h3>MVP에서 뺀 것</h3>
<ul><li>보드 화면에서의 편집, 틀린 연결 되돌리기</li><li>숫자를 Claude Code statusline에 넣기(<code>koguma count</code>는 있고 연결은 아직입니다)</li><li>정리 권유와 쪼개기 권유, 왕복 판정</li><li>보관 기간이 지난 행 지우기(전환 기록의 건수 제한만 있음)</li><li>VM을 원본으로 두기, P2 전부(영수증, 신규 착수 잠금 등)</li></ul>''')

# 02
o.append(h2('parts', '02', '구성'))
o.append('''<figure><div class="scroll"><svg viewBox="0 0 1040 330" role="img" aria-label="구성도: Claude Code 세션의 hook과 agent, 정리 대화가 koguma CLI를 부르고, CLI는 저장소 층을 거쳐 board.db와 local.db를 읽고 쓴다. 보드 화면 koguma board는 rev를 보고 바뀌면 화면용 JSON을 다시 읽는다. 요약 process는 hook이 떼어 띄우며 claude -p로 다음 행동을 요약해 적는다.">
<rect x="10" y="20" width="270" height="290" class="nd"/><text x="24" y="42" class="pxs">CLAUDE CODE SESSION</text>
<rect x="26" y="58" width="238" height="64" class="nd"/><text x="38" y="80" class="b">hook 다섯</text><text x="38" y="100">입력, 응답 끝, Esc, 세션 시작과 끝</text>
<rect x="26" y="134" width="238" height="64" class="nd"/><text x="38" y="156" class="b">agent + 작업 세션용 규칙</text><text x="38" y="176">연결, 사유, 끝내기, 내려놓기</text>
<rect x="26" y="210" width="238" height="64" class="nd"/><text x="38" y="232" class="b">정리 대화 /koguma:sort</text><text x="38" y="252">편집용 명령, 처음 채우기</text>
<rect x="380" y="96" width="220" height="140" class="nd-i"/><text x="394" y="120" class="pxs inv">KOGUMA CLI</text><text x="394" y="146" class="inv b">저장소 층 call(op, args)</text><text x="394" y="168" class="inv">op 하나 = transaction 하나</text><text x="394" y="188" class="inv">쓰기마다 rev가 오른다</text><text x="394" y="216" class="inv m">src/client.js, src/ops/*.js</text>
<rect x="700" y="20" width="320" height="76" class="nd"/><text x="714" y="42" class="pxs">BOARD.DB</text><text x="714" y="64" class="b">원본</text><text x="714" y="84">에픽, task, 전환, 제안, 세션, 설정</text>
<rect x="700" y="108" width="320" height="76" class="nd"/><text x="714" y="130" class="pxs">LOCAL.DB</text><text x="714" y="152" class="b">이 머신에만 두는 것</text><text x="714" y="172">작업 폴더, transcript 경로, hook 상태</text>
<rect x="700" y="226" width="320" height="84" class="nd"/><text x="714" y="248" class="pxs">KOGUMA BOARD</text><text x="714" y="270" class="b">terminal 보드 화면 (읽기 전용)</text><text x="714" y="290">rev를 보고 바뀌면 view를 다시 읽는다</text>
<rect x="380" y="262" width="220" height="48" class="nd"/><text x="394" y="282" class="b">요약 process</text><text x="394" y="300">claude -p, 세션과 떨어져 돈다</text>
<polyline points="264,90 330,90 330,140 380,140" class="ln"/><polyline points="264,166 380,166" class="ln"/><polyline points="264,242 330,242 330,196 380,196" class="ln"/>
<polyline points="600,130 650,130 650,58 700,58" class="ln"/><polyline points="600,156 700,146" class="ln"/>
<polyline points="700,268 650,268 650,200 600,200" class="ln"/>
<polyline points="490,262 490,236" class="lnd"/>
</svg></div><figcaption>실선은 호출, 점선은 hook이 응답 끝에 떼어 띄우는 process입니다. 보드 화면과 hook과 agent는 모두 저장소 층만 거치며, 저장 파일을 직접 다루지 않습니다.</figcaption></figure>''')
o.append(table(['부분', '하는 일', '위치'], [
    ['<b>저장소 층</b>', '<code>call(op, args)</code> 하나. op마다 transaction 하나로 돌고, 쓰는 op는 <code>rev</code>를 올립니다. op를 부르기 전에 멈춘 task를 하다 맒으로 바꿉니다.', '<td class="id">src/client.js<br>src/ops/*.js</td>'],
    ['<b>CLI</b>', '<code>koguma &lt;명령&gt;</code>. 글 또는 <code>--json</code>. <code>koguma watch</code>는 원본이 바뀔 때마다 <code>{"rev":N}</code> 한 줄을 냅니다(400ms polling).', '<td class="id">bin/koguma.js<br>src/cli.js</td>'],
    ['<b>hook</b>', '세션의 입력과 응답 끝을 저장소에 알리고, 판정 결과를 agent만 보는 문맥으로 싣습니다. 어떤 실패에도 exit 0으로 끝나며 세션을 막지 않습니다(timeout 3초).', '<td class="id">plugin/hooks/<br>src/hook/</td>'],
    ['<b>작업 세션용 규칙</b>', 'SessionStart hook이 세션마다 한 번 싣는 글. agent가 언제 연결하고, 언제 묻고, 언제 말하지 않는지를 정합니다.', '<td class="id">plugin/rules/session.md</td>'],
    ['<b>정리 대화</b>', '사용자가 <code>/koguma:sort</code>로 여는 skill. 쌓인 것을 하나씩 번호로 처리하고, 보드가 비어 있으면 처음 채우기를 합니다.', '<td class="id">plugin/skills/sort/</td>'],
    ['<b>요약 process</b>', '하다 맒이 된 task의 다음 행동이 낡았으면 응답 끝에 <code>claude -p</code>로 요약해 적습니다. 세션의 응답 시간과 비용에는 더해지지 않습니다.', '<td class="id">src/hook/summarize.js</td>'],
    ['<b>보드 화면</b>', '<code>koguma board</code>. terminal 전체 화면, 읽기 전용. 의존성 없이 ANSI로 직접 그립니다.', '<td class="id">src/tui/</td>'],
]))

# 03
o.append(h2('storage', '03', '저장'))
o.append(table(['파일', '내용', '비고'], [
    ['<td class="id">~/Library/Application Support/koguma/board.db</td>', '원본. SQLite(WAL).', '<code>KOGUMA_HOME</code>으로 폴더를 바꿉니다.'],
    ['<td class="id">…/koguma/local.db</td>', '작업 폴더, transcript 경로, hook의 세션 상태, 마지막 응답 글.', '원본과 <code>export</code>에 가지 않습니다.'],
    ['<td class="id">…/koguma/hook.log</td>', 'hook이 실패했을 때의 기록.', ''],
]))
o.append('<p>id는 종류마다 접두어를 붙여 씁니다: <code>p</code> 프로젝트, <code>e</code> 에픽, <code>t</code> task, <code>r</code> 제안, <code>d</code> 덤프, <code>s</code> 전환. 글자 수는 제목 60, 다음 행동과 계기 80, 이유와 사유 60, 에픽의 목적 160에서 자릅니다.</p>')
o.append('<h3>표와 열</h3>')
o.append(table(['표', '열', '제안서의 데이터 구조와 다른 점'], [
    [f'<td class="id">{e(t["table"])}</td>', '<span class="ev" style="margin:0;color:inherit">' + ', '.join(e(c) for c in t['columns']) + '</span>', e(t['diff_from_proposal']) or '<span class="sub">같음</span>'] for t in m['data_model']]))

# 04
o.append(h2('states', '04', '상태와 전이'))
o.append(table(['task 상태', '값', '뜻', '누가 바꾸는가'], [
    ['시작 전', '<td class="id">todo</td>', '손댄 적 없음', '만들 때. 버린 것을 되살릴 때'],
    ['하는 중', '<td class="id">now</td>', '세션이 연결되어 작업 중', '세션이 도착할 때(전환)만'],
    ['하다 맒', '<td class="id">open</td>', '열어 둔 채 떠남. 숫자에 들어갑니다', '다른 곳에 도착할 때, 떠나온 세션이 멈췄을 때, 긴 공백'],
    ['내려놓음', '<td class="id">park</td>', '다음 행동과 다시 올 계기를 적고 의도해서 멈춤', '"여기까지"(세션), 정리 대화'],
    ['완료', '<td class="id">done</td>', '끝남', '사용자가 끝났다고 말할 때(세션), 정리 대화'],
    ['버림', '<td class="id">drop</td>', '하지 않기로 함', '정리 대화, 에픽을 닫을 때 남은 task'],
]))
o.append('<h3>편집으로 바꿀 수 있는 전이 (<code>koguma task set &lt;id&gt; --state …</code>)</h3>')
states = ['todo', 'now', 'open', 'park', 'done', 'drop']
T = {'done': ['O', 'O', 'O', 'O', '그대로', 'X'], 'park': ['X', 'O', 'O', 'O', 'X', 'X'], 'drop': ['O', 'O', 'O', 'O', 'X', '그대로'], 'todo': ['X', 'X', 'X', 'X', 'X', 'O']}
rows = []
for to, lab in [('done', '완료로'), ('park', '내려놓음으로'), ('drop', '버림으로'), ('todo', '되살림(시작 전으로)')]:
    rows.append([f'<b>{lab}</b>'] + [f'<td class="c{" x" if v == "X" else ""}">{"됨" if v == "O" else ("안 됨" if v == "X" else v)}</td>' for v in T[to]])
o.append(table(['바꾸려는 상태 \\ 지금'] + [f'<span class="id">{s}</span>' for s in states], rows))
o.append('''<ul><li>하는 중과 하다 맒은 편집으로 바꿀 수 없고 전환으로만 바뀝니다.</li>
<li>내려놓을 때는 다시 올 계기(<code>--resume-when</code>)가 반드시 있어야 합니다.</li>
<li>끝내거나 내려놓거나 버리면 그 task에 연결된 세션의 연결이 풀리고 FOCUS가 지워집니다. 같은 세션의 다음 입력이 끝난 task를 다시 열지 않게 하기 위해서입니다.</li>
<li>닫힌 에픽의 task는 되살릴 수 없습니다. 열린 에픽으로 옮긴 뒤 되살립니다.</li></ul>''')
o.append('<h3>에픽</h3>')
o.append(table(['상태', '값', '어떻게 바뀌는가'], [
    ['대기', '<td class="id">backlog</td>', '<code>epic add --backlog</code>, <code>epic move</code>'],
    ['할 일', '<td class="id">todo</td>', '<code>epic add</code>(기본), <code>epic move</code>'],
    ['착수함', '<td class="id">doing</td>', '세션이 그 에픽의 task나 task 미정에 도착하면 자동으로'],
    ['완료', '<td class="id">done</td>', '<code>epic done</code>. 세션은 다 쪼갠 에픽의 마지막 task가 끝난 뒤 사용자 확인을 받아서만. 남은 task는 버림이 됩니다'],
    ['버림', '<td class="id">dropped</td>', '<code>epic drop</code>. 남은 task는 버림이 됩니다'],
]))
o.append('<p>에픽에 "다 쪼갰다"(<code>split_done</code>) 표시가 있으면 진척을 분수(완료/전체)로, 없으면 task 수로 보입니다.</p>')

# 05
o.append(h2('switch', '05', '전환 판정'))
o.append('''<p>FOCUS는 한 행뿐이며, 사용자가 마지막으로 입력한 세션과 그 자리(task, task 미정인 에픽, 보드 밖)를 가리킵니다. 전환은 "입력이 온 세션의 자리가 FOCUS와 다르다"로 판정합니다.</p>
<h3>입력이 올 때의 순서 (<code>hook.prompt</code>)</h3>
<ol>
<li>처음 보는 세션이면 세션 행을 만듭니다. 다른 세션이 띄운 세션이면 띄운 쪽의 연결을 물려받습니다.</li>
<li>사용자의 작업 세션이 아니면(띄운 세션, 무관하다고 선언한 세션, 정리 대화) 전환을 만들지 않고 끝냅니다. 정리 대화를 여는 입력도 같습니다.</li>
<li>긴 공백을 봅니다. 사용자의 마지막 입력에서 <code>idle_gap_hours</code>(6시간)가 지났으면 하는 중인 task를 모두 하다 맒으로 바꾸고, 이번 입력은 "새로 시작"으로 기록합니다.</li>
<li>이 세션의 마지막 입력 시각을 적고 응답 중으로 표시합니다.</li>
<li>아직 연결되지 않은 세션이면 보드 목록을 agent에게 주고 끝냅니다. agent가 <code>session bind</code>로 연결합니다.</li>
<li>연결된 세션이면 도착 처리를 합니다.</li>
</ol>
<h3>도착 처리의 결과</h3>''')
o.append(table(['판정', '언제', '하는 일', '세션의 agent'], [
    ['<td class="id">same</td>', 'FOCUS와 같은 자리', '아무것도 기록하지 않음', '말하지 않음'],
    ['<td class="id">switch</td>', 'FOCUS와 다른 자리에 도착', '전환 기록. 떠나온 task는 그 세션이 일하는 중이 아니면 하다 맒', '이유가 읽히면 조용히 적고, 안 읽히면 답변 끝에 한 번 물음. 보드 밖으로 온 것이면 되묻기'],
    ['<td class="id">return</td>', '하다 맒이거나 내려놓은 task에 도착', '전환 기록(돌아옴). 그 task는 하는 중', '다음 행동부터 답함. 사유를 묻지 않음'],
    ['<td class="id">start</td>', '긴 공백 뒤의 첫 도착', '전환 기록(새로 시작, 떠나온 곳 없음)', '다음 행동부터 답함'],
    ['<td class="id">unbound</td>', '아직 연결되지 않음', '없음', '입력을 보드와 대조해 연결'],
    ['<td class="id">skip</td>', '작업 세션이 아님', '없음', '보드 이야기를 하지 않음'],
]))
o.append('''<h3>일하는 중과 하다 맒</h3>
<ul>
<li><b>일하는 중인 세션</b>: 응답을 만드는 중이거나(마지막 입력에서 두 시간 안), 응답을 마친 지 <code>wait_grace_min</code>(10분) 안인 세션입니다.</li>
<li>떠나올 때 그 세션이 일하는 중이면 떠나온 task를 하는 중으로 남깁니다(agent에게 맡겨 두고 옮긴 것으로 봅니다).</li>
<li>그 세션이 일하는 중이 아니게 되면 그 task는 하다 맒이 됩니다. 떠난 시각은 그 세션이 마지막으로 응답을 마친 때입니다. 저장소 층이 op마다 먼저 살피므로, 입력이 없는 동안에도 보드 화면의 5초 polling이나 <code>koguma count</code>로 숫자가 오릅니다.</li>
<li>FOCUS인 task는 얼마나 오래 쉬어도(긴 공백 전까지) 하는 중입니다.</li>
</ul>
<h3>정리할 것 N</h3>
<p><b>N = 하다 만 task 수 + 결정을 기다리는 제안 수 + 오래 내려놓은 task 수</b>입니다. 오래 내려놓음은 내려놓은 지 <code>park_stale_days</code>(7일)가 지난 것이며, 정리 대화에서 "계속 내려놓는다"를 고르면 다시 셉니다.</p>
<h3>전환 기록</h3>
<p>언제, 어디에서(자리와 세션), 어디로, 종류(switch, return, start), 사유와 사유의 출처(<code>inferred</code> 입력에서 읽음, <code>asked</code> 물어서 받음, <code>none</code> 답 없이 닫음)를 남깁니다. 최근 <code>trail_keep</code>(50)건만 두고 오래된 것은 지웁니다.</p>''')

# 06
o.append(h2('session', '06', '세션에서 일어나는 일'))
o.append(table(['hook', '하는 일'], [
    ['<td class="id">SessionStart</td>', '작업 폴더와 transcript 경로를 <code>local.db</code>에 적고, 작업 세션용 규칙을 한 번 싣습니다. 띄운 세션에는 싣지 않습니다. <code>/clear</code>로 새 id가 되면 같은 process의 직전 세션의 연결을 잇습니다.'],
    ['<td class="id">UserPromptSubmit</td>', '위의 판정을 하고 결과를 agent만 보는 문맥(<code>[koguma] …</code>)으로 싣습니다. 사용자가 친 입력이 아닌 것(작업 알림, teammate 메시지 등 <code>&lt;</code>로 시작하는 꼬리표)은 거릅니다. 입력의 글은 저장소로 보내지 않습니다. 보드가 비어 있으면 아무것도 싣지 않습니다.'],
    ['<td class="id">Stop</td>', '응답 끝을 적습니다. background 작업이 도는 중이면 응답 끝으로 보지 않습니다. 마지막 응답 글은 <code>local.db</code>에만 둡니다. 다음 행동이 낡은 하다 만 task가 있으면 요약 process를 띄웁니다.'],
    ['<td class="id">Interrupt</td>', 'Esc로 끊었을 때 응답 중 표시를 내립니다.'],
    ['<td class="id">SessionEnd</td>', '응답 중 표시를 내립니다.'],
]))
o.append('''<p>hook 한 번은 약 60ms입니다. 저장소가 잠겨 있으면 2초를 기다린 뒤 아무것도 싣지 않고 끝납니다.</p>
<h3>agent가 사용자에게 말하는 다섯 경우</h3>
<p>그 밖에는 연결, 전환, 기록을 알리지 않습니다. 말할 때는 줄을 <code>koguma</code>로 시작하고, 한 답변에 보드 질문은 하나만 합니다.</p>''')
o.append(table(['경우', '문장'], [
    ['넘어온 이유가 읽히지 않을 때', '요청을 먼저 처리하고 답변 끝에: "<code>koguma</code> rest-api / trace 추적을 38분 전에 열어 둔 채 넘어왔습니다." "왜 넘어오셨습니까? 한 줄로 알려 주십시오. (정리할 것 4)". 다음 입력이 답이 아니면 다시 묻지 않고 닫습니다.'],
    ['보드에 없는 새 일을 꺼냈을 때', '처리하기 전에 멈추고 네 줄: 마지막 task와 경과, 착수한 에픽 수와 하다 만 task 수와 정리할 것, "…을 제안함에 적어 두었습니다.", "원래 작업으로 돌아가시겠습니까, 지금 이어서 하시겠습니까?". 지금 하겠다고 하면 끝의 조건을 받아 에픽과 첫 task로 채택합니다. 돌아가겠다고 하면 돌아갈 명령과 다음 행동 두 줄만 적습니다.'],
    ['연결할 task를 하나로 고를 수 없을 때', '"<code>koguma</code> 어느 task인지 하나로 좁히지 못했습니다. 어느 것입니까? [1] … [2] … [3] 다른 일"'],
    ['세션 안에서 다른 일로 읽히는데 확신이 없을 때', '요청을 처리한 뒤 "<code>koguma</code> 이 세션은 …에 연결되어 있습니다. 다른 일입니까?"'],
    ['다 쪼갠 에픽의 마지막 task가 끝났을 때', '"<code>koguma</code> …도 끝났습니까?"를 한 번.'],
]))
o.append('''<h3>끝내기와 "여기까지"</h3>
<ul><li>사용자가 끝났다고 말하면 <code>task done</code>을 조용히 부릅니다.</li>
<li>"여기까지"라고 하면 여기까지, 여기부터(다음 행동), 왜, 다시 올 계기 네 줄을 보이고 확인을 받은 뒤 <code>task park</code>를 부릅니다.</li></ul>
<h3>세션의 종류</h3>''')
o.append(table(['종류', '값', '어떻게 정해지는가', '전환'], [
    ['사용자의 작업 세션', '<td class="id">user</td>', '기본값', '만듦'],
    ['띄운 세션', '<td class="id">spawned</td>', 'subagent, <code>claude -p</code>, 조상 process가 claude인 세션, <code>KOGUMA_PARENT_SESSION</code> 표지가 있는 세션', '만들지 않음. 띄운 쪽의 task를 물려받아 세션 목록에만 남음'],
    ['보드와 무관한 세션', '<td class="id">unrelated</td>', 'agent가 <code>session bind --unrelated</code>로 선언(명령어 하나를 묻는 짧은 일, 다른 agent가 맡긴 brief로 시작한 세션)', '만들지 않음. 세션이 끝날 때까지 이어짐'],
    ['정리 대화', '<td class="id">tidy</td>', 'task를 작업한 적 없는 세션에서 <code>/koguma:sort</code>를 열 때. 작업하던 세션에서 열면 작업 세션으로 남습니다', '만들지 않음'],
]))
o.append('''<h3>다음 행동</h3>
<ul><li>"여기까지"에서 사용자가 확인한 값이 가장 믿을 만한 값입니다.</li>
<li>하다 맒이 된 task는 떠난 세션의 응답이 끝날 때 요약 process가 그 세션의 마지막 응답을 <code>claude -p</code>(<code>summary_model</code>, 기본 haiku)에 넘겨 다음 행동과 이유를 받아 적습니다. 응답에서 다음 행동이 드러나지 않으면 적지 않습니다. 직전 값은 <code>prev_next</code>에 남습니다.</li>
<li>같은 세션이 다른 task로 옮겨 간 경우에는 요약하지 않습니다(남의 응답으로 덮어쓰지 않기 위해).</li>
<li>하는 중인 task의 다음 행동은 떠나거나 내려놓기 전에는 갱신되지 않습니다.</li></ul>
<h3>권한</h3>''')
o.append(table(['누가', '할 수 있는 것'], [
    ['작업 세션의 agent', '자기 세션의 연결, 전환 사유, 다음 행동, 자기 task의 완료와 내려놓기, 제안 넣기, 자기가 낸 제안의 채택(사용자가 "지금 한다"고 답했을 때), 마지막 task 뒤의 에픽 완료'],
    ['정리 대화, 사용자(CLI)', '프로젝트, 에픽, task의 추가, 수정, 이동, 상태 바꾸기, 제안의 채택과 버림과 덤프, 덤프 칸, 설정'],
    ['보드 화면', '읽기만'],
]))
o.append('<p class="sub">이 구분은 규칙(agent가 따르는 글)으로 지켜집니다. CLI가 작업 세션의 편집용 명령을 거부하지는 않습니다.</p>')

# 07
o.append(h2('screen', '07', '화면'))
o.append('''<h3>늘 보이는 숫자</h3>
<ul><li><code>koguma count</code>가 "정리할 것 N"과 내역을 냅니다. 보드 화면의 머리 줄에도 같은 숫자가 배지로 보입니다.</li>
<li>terminal 밖에서 늘 보이던 메뉴 막대 숫자는 없어졌습니다. Claude Code statusline에 넣는 것은 아직 하지 않았습니다.</li></ul>
<h3>보드 화면 <code>koguma board</code> (읽기 전용)</h3>
<ol><li><b>머리 두 줄</b>: N 배지와 내역(하다 만 것, 제안, 오래 둔 것), 갱신 상태(LIVE, rev, 바뀐 직후의 "갱신됨", 읽지 못하면 "닿지 못함"), 사용자가 마지막으로 입력한 곳.</li>
<li><b>정리할 것</b>: 하다 만 task, 오래 내려놓은 task, 제안 순. 선택한 하다 만 task는 다음 행동, 이유, 돌아갈 명령(<code>cd … && claude --resume …</code>)까지 펼쳐지고 <code>c</code>로 복사합니다.</li>
<li><b>BOARD</b>: 착수한 에픽(진행 막대, 끝의 조건, task마다 상태와 다음 행동), Todo, Backlog, Parked, Done.</li>
<li><b>TRAIL</b>: 최근 전환. 시각, 어디로, 어디에서, 사유. 보드 밖으로 간 줄은 "제안함에 적음", 사유를 아직 받지 못한 전환은 "사유 대기".</li></ol>
<p>폭이 100칸 이상이면 BOARD가 왼쪽, 나머지 둘이 오른쪽입니다. 좁으면 위아래로 쌓고 <code>t</code>로 BOARD와 TRAIL을 바꿔 봅니다. 키: <code>tab</code> 패널, <code>↑↓</code> 이동, <code>c</code> 복사, <code>r</code> 새로 읽기, <code>q</code> 나가기.</p>
<p>보드 화면은 <code>koguma view</code>와 같은 JSON만 읽습니다. 400ms마다 rev를 보고 바뀌었으면 다시 읽고, 5초마다 한 번은 바뀌지 않았어도 읽습니다. 한글은 두 칸으로 세어 열을 맞춥니다.</p>''')

# 08
o.append(h2('commands', '08', '명령'))
WHO = {'session': '작업 세션의 agent', 'sort': '정리 대화', 'user': '사용자', 'hook': 'hook', 'app': '보드 화면'}
def wholab(w): return ', '.join(WHO.get(x, x) for x in w.split(','))
order = ['hook', 'session', 'session,sort', 'session,user', 'sort', 'sort,user', 'user', 'app']
cmds = sorted(m['commands'], key=lambda c: (order.index(c['who']) if c['who'] in order else 99))
rows = []; last = None
for c in cmds:
    if c['who'] != last:
        rows.append([f'<td colspan="2">{wholab(c["who"])}</td>']); last = c['who']
    rows.append([f'<td class="id" style="white-space:normal">{e(c["cmd"])}</td>', e(c['does'])])
t = table(['명령', '하는 일'], rows).replace('<tr><td colspan="2">', '<tr class="grp"><td colspan="2">')
o.append(t)

# 09
o.append(h2('settings', '09', '설정'))
o.append('<p><code>koguma settings get</code>, <code>koguma settings set &lt;key&gt; &lt;값&gt;</code>으로 보고 바꿉니다. 첫 값은 만들면서 정한 것이며 사용자가 확정한 값이 아닙니다.</p>')
o.append(table(['key', '첫 값', '쓰이는가', '뜻'], [
    [f'<td class="id">{e(s["key"])}</td>', f'<td class="nw">{e(s["default"])}</td>', chip('done') if s['used'] else chip('not_built'), e(re.sub(r'\(src/[^)]*\)', '', s['does']))] for s in m['settings']]))

# 10
o.append(h2('compare', '10', '제안서 대조'))
o.append(f'<p>제안서의 요구사항 {len(reqs)}개를 구현과 맞춰 본 표입니다. 근거는 코드와 테스트의 위치입니다.</p>')
o.append('<div class="filter" role="group" aria-label="상태로 거르기"><button type="button" data-f="all" aria-pressed="true">전체 ' + str(len(reqs)) + '</button>' + ''.join(f'<button type="button" data-f="{k}" aria-pressed="false">{ST[k][0]} {cnt[k]}</button>' for k in ST) + '</div>')
rows = []; last = None
for r in reqs:
    if r['group'] != last:
        rows.append([f'<td colspan="4">{e(r["group"])}</td>']); last = r['group']
    pr = r['priority']
    how = e(r['how']) + (f'<span class="gapt"><b>빠졌거나 다른 것:</b> {e(r["gap"])}</span>' if r['gap'] else '') + (f'<span class="ev">{" · ".join(e(x) for x in r["evidence"][:3])}</span>' if r['evidence'] else '')
    rows.append([f'<td class="id">{r["id"]}' + (f'<br><span class="ph{" p1" if pr == "P1" else ""}">{pr}</span>' if pr != '-' else '') + '</td>', e(r['text']), f'<td class="nw">{chip(r["status"])}</td>', how])
t = table(['id', '요구', '상태', '지금 어떻게 되는가'], rows, 'req').replace('<tr><td colspan="4">', '<tr class="grp"><td colspan="4">')
i = 0
def mark(mo):
    global i
    s = reqs[i]['status']; i += 1
    return f'<tr data-s="{s}"><td class="id">'
t = re.sub(r'<tr><td class="id">(?=(?:FR|NFR)-)', mark, t)
assert i == len(reqs), i
o.append(t)
o.append('<h3>제안서의 규칙과 다르게 된 곳</h3>')
o.append(table(['무엇이', '제안서', '구현'], [[f'<b>{e(d["what"])}</b>', e(d['proposal']), e(d['actual']) + f'<span class="ev">{" · ".join(e(x) for x in d["evidence"][:3])}</span>'] for d in m['deviations']]))
o.append('<h3>제안서에 없는데 구현에 있는 것</h3>')
o.append(table(['무엇이', '왜'], [[e(b['what']), e(b['why'])] for b in m['beyond_proposal']]))

# 11
o.append(h2('questions', '11', '열린 질문의 현재 값'))
o.append('<p>제안서의 열린 질문마다 구현이 지금 쓰는 값이나 동작입니다. 비어 있는 것은 구현과 무관하거나 아직 닿지 않은 질문입니다.</p>')
o.append(table(['id', '질문', '지금'], [[f'<td class="id">{e(q["id"])}</td>', e(q['text']), e(q['current']) or '<span class="sub">해당 없음</span>'] for q in m['open_questions']]))

# 12
o.append(h2('known', '12', '알려진 결함'))
o.append(table(['무엇이', '어떻게 드러나는가'], [
    ['끝내거나 내려놓은 직후의 이동', 'FOCUS가 지워져 그 직후의 이동은 전환으로 기록되지 않고, 보드 밖 되묻기의 "마지막 task"가 방금 내려놓은 task가 아니라 그 전 전환의 task가 됩니다.'],
    ['Esc로 끊은 뒤의 요약', '끊긴 응답은 마지막 응답으로 저장되지 않아, 다음 행동 요약이 그 전의 낡은 답으로 쓰일 수 있습니다.'],
    ['두 시간 넘는 실행', '입력 없이 두 시간 넘게 도는 실행은 일하는 중으로 보지 않아 그 task가 하다 맒이 됩니다.'],
    ['짧은 왕복', '두 세션을 1~2분 간격으로 오가면 매번 사유를 묻습니다(왕복 판정이 없음).'],
    ['무관하다고 선언한 세션', '짧은 질문으로 시작한 세션에서 이어서 실제 일을 하면 그 일은 기록되지 않습니다.'],
    ['표지 없이 띄운 세션', '다른 agent가 Rex 탭에 띄운 interactive 세션은 hook이 가려내지 못하고, agent가 규칙에 따라 스스로 무관하다고 선언하는 데 기댑니다. teammate 세션에는 규칙 글이 실려 context를 씁니다.'],
    ['긴 공백 뒤 연결하지 않은 세션', '긴 공백 뒤 첫 입력이 인사여서 연결하지 않은 세션에 "새로 시작" 표시가 남아, 나중의 연결이 새로 시작으로 기록될 수 있습니다(재현하지 못함).'],
    ['요약 process의 겹침', '응답 끝이 잇달아 오면 같은 task를 요약하는 process가 둘 이상 뜰 수 있습니다.'],
    ['권한 질문', '기본 permission mode에서는 agent가 <code>koguma</code>를 부를 때마다 확인을 묻습니다. <code>Bash(koguma *)</code>를 허용해야 조용히 적습니다.'],
    ['쌓이기만 하는 행', '버린 에픽과 task, 닫힌 제안, 세션 행은 지워지지 않습니다.'],
    ['설치', '<code>install.sh</code>가 이미 있는 <code>~/.local/bin/koguma</code>를 확인 없이 덮어씁니다.'],
]))
o.append('''<h3>확인하지 못한 것</h3>
<ul><li>보드 화면은 Rex terminal에서만 띄워 보았습니다. 다른 terminal의 색과 키 처리는 확인하지 않았습니다.</li>
<li>정리 대화의 개수와 시간 제한(FR-43). skill의 문장으로만 있고 실행 기록이 없습니다.</li>
<li>일주일 분량의 누적(전환 기록 50건 자르기, 오래 내려놓음 7일).</li>
<li>Orca의 profile 세션에 plugin이 붙는지. Intel Mac.</li></ul>''')

# 13
o.append(h2('install', '13', '설치와 제거'))
o.append(table(['단계', '하는 일'], [
    ['<td class="id">scripts/install.sh</td>', '<code>~/.local/bin/koguma</code> link, 저장소 만들기, plugin을 user scope로 등록(<code>koguma@koguma</code>), 예전 설치가 남긴 앱 치우기(<code>~/Applications/koguma.app</code>과 그 profile, 있을 때만). <code>--dry-run</code>은 할 일만 보입니다.'],
    ['설치 뒤', '이미 열려 있던 세션은 다시 열어야 hook이 걸립니다. 새 세션에서 <code>/koguma:sort</code>로 처음 채우기를 합니다.'],
    ['<td class="id">scripts/uninstall.sh</td>', 'link, plugin, 예전 설치가 남긴 앱을 지웁니다. 저장소(보드의 데이터)는 지우지 않고 폴더 위치만 알려 줍니다.'],
    ['개발', '<code>claude --plugin-dir /Users/user/koguma/plugin</code>과 임시 <code>KOGUMA_HOME</code>으로 설치 없이 띄웁니다. 테스트는 <code>npm test</code>.'],
]))
o.append('''</main>
<script>
(function(){
  var bs=document.querySelectorAll('.filter button'),rows=document.querySelectorAll('table.req tbody tr');
  function show(f){
    bs.forEach(function(b){b.setAttribute('aria-pressed',b.dataset.f===f?'true':'false')});
    var grp=null,any=false;
    rows.forEach(function(r){
      if(r.classList.contains('grp')){if(grp)grp.hidden=!any;grp=r;any=false;return}
      var on=f==='all'||r.dataset.s===f;r.hidden=!on;if(on)any=true;
    });
    if(grp)grp.hidden=!any;
  }
  bs.forEach(function(b){b.addEventListener('click',function(){show(b.dataset.f)})});
})();
</script>
</body>
</html>''')
out = '\n'.join(o)
assert '—' not in out and '–' not in out, 'dash found'
open(os.path.join(here, '../proposal/spec.html'), 'w', encoding='utf-8').write(out)
print(len(out))
