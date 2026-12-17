import sys, html
RH, HH = 20, 26
ents = {
 'PROJECT': (20, 20, 190, ['id  PK', 'name', 'created_at', 'archived_at']),
 'EPIC': (280, 20, 210, ['id  PK', 'project_id  FK', 'title', 'done_when', 'purpose', 'status', 'split_done', 'pos', 'created_at', 'closed_at']),
 'TASK': (560, 20, 230, ['id  PK', 'epic_id  FK', 'title', 'state', 'pos', 'next_step', 'next_why', 'next_updated_at', 'prev_next', 'resume_when', 'left_at', 'parked_at', 'receipt  (P2)', 'created_at', 'closed_at']),
 'SETTINGS': (850, 20, 170, ['nudge_at', 'split_nudge_at', 'lock_at  (P2)', 'debounce_min', 'idle_gap_hours', 'wait_grace_min', 'park_stale_days', 'trail_keep', 'keep_days']),
 'PROPOSAL': (20, 250, 190, ['id  PK', 'text', 'kind', 'epic_id  FK', 'source', 'session_id  FK', 'state', 'adopted_ref', 'created_at']),
 'SWITCH': (280, 410, 210, ['id  PK', 'at', 'kind', 'from_kind', 'from_epic_id  FK', 'from_task_id  FK', 'from_session_id  FK', 'to_kind', 'to_epic_id  FK', 'to_task_id  FK', 'to_session_id  FK', 'reason', 'reason_source']),
 'SESSION': (560, 410, 230, ['id  PK', 'host', 'cwd', 'kind', 'parent_session_id  FK', 'epic_id  FK', 'task_id  FK', 'bound_by', 'bind_from_state', 'last_input_at', 'responding', 'last_response_at', 'transcript_path']),
 'TASK_SESSION': (850, 260, 170, ['task_id  FK', 'session_id  FK', 'first_at', 'last_at']),
 'FOCUS': (850, 410, 170, ['session_id  FK', 'kind', 'epic_id  FK', 'task_id  FK', 'since']),
 'DUMP_ITEM': (20, 500, 190, ['id  PK', 'text', 'created_at', 'last_asked_at  (P2)']),
}
o = ['<svg viewBox="0 0 1040 720" role="img" aria-label="데이터 구조 ERD: PROJECT 하나에 EPIC 여러 개, EPIC 하나에 TASK 여러 개. TASK 하나에 지금 연결된 SESSION이 여러 개일 수 있다. TASK_SESSION은 어느 SESSION이 어느 TASK를 작업했는지를 한 쌍마다 한 행으로 남긴다. SWITCH는 TASK와 SESSION을 출발과 도착으로 참조한다. PROPOSAL은 EPIC을 선택적으로 참조한다. FOCUS는 한 행뿐이며 사용자가 마지막으로 입력한 SESSION과 TASK를 가리킨다.">']
def poly(pts, dash=False):
    d = ' '.join(f'{x},{y}' for x, y in pts)
    o.append(f'<polyline points="{d}" fill="none" stroke="currentColor" stroke-width="2"{" stroke-dasharray=\"5 4\"" if dash else ""}/>')
def lab(x, y, t, a='start'):
    o.append(f'<text x="{x}" y="{y}" text-anchor="{a}" class="erd-l">{html.escape(t)}</text>')
poly([(210,56),(245,56),(245,76),(280,76)]); lab(216,50,'1'); lab(266,70,'N')
poly([(490,56),(525,56),(525,76),(560,76)]); lab(496,50,'1'); lab(546,70,'N')
poly([(675,346),(675,410)]); lab(683,364,'1'); lab(683,404,'N')
poly([(560,446),(525,446),(525,566),(490,566)]); lab(546,440,'1'); lab(498,560,'N')
poly([(580,346),(580,380),(385,380),(385,410)]); lab(588,376,'1'); lab(393,404,'N'); lab(482,374,'from / to','middle')
poly([(300,246),(300,266),(245,266),(245,346),(210,346)], True); lab(308,262,'0..1'); lab(216,340,'N')
poly([(790,296),(850,296)]); lab(796,290,'1'); lab(838,290,'N','end')
poly([(790,426),(820,426),(820,316),(850,316)]); lab(796,420,'1'); lab(838,310,'N','end')
poly([(790,446),(850,446)]); lab(796,440,'1'); lab(838,440,'1','end')
for name, (x, y, w, rows) in ents.items():
    h = HH + RH*len(rows)
    o.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" class="erd-b"/>')
    o.append(f'<rect x="{x}" y="{y}" width="{w}" height="{HH}" class="erd-h"/>')
    o.append(f'<text x="{x+10}" y="{y+18}" class="erd-ht">{name}</text>')
    for i, r in enumerate(rows):
        yy = y + HH + RH*i
        if i: o.append(f'<line x1="{x}" y1="{yy}" x2="{x+w}" y2="{yy}" class="erd-r"/>')
        o.append(f'<text x="{x+10}" y="{yy+14}" class="erd-f">{html.escape(r)}</text>')
o.append('</svg>')
t = open('template.html', encoding='utf-8').read().replace('%%ERD%%', '\n'.join(o))
assert '—' not in t and '–' not in t, 'dash found'
open('index.html', 'w', encoding='utf-8').write(t)
print(len(t))
