// 화면용 JSON(`koguma view`)을 terminal 화면 한 장으로 그린다. 순수 함수: 입출력을 하지 않는다.
// render(view, ui) => { lines: 정확히 cols칸인 글 rows줄, meta }
import { cut, fit, lr, paint, seg, width, wrap } from './text.js';

const C = {
  dim: '#737aa2', line: '#3b4261', blue: '#7aa2f7', green: '#9ece6a', amber: '#e0af68', red: '#f7768e',
  purple: '#bb9af7', cyan: '#7dcfff', orange: '#ff9e64', teal: '#2ac3de', ink: '#1a1b26',
};
const PROJECT = [C.blue, C.purple, C.cyan, C.orange, C.teal, C.green];
const STATE = {
  now: ['●', '하는 중', C.green], open: ['◐', '하다 맒', C.amber], park: ['◇', '내려놓음', C.blue],
  todo: ['○', '시작 전', C.dim], done: ['✓', '끝남', C.dim],
};
const SOURCE = { off_board: '보드 밖에서 꺼낸 일', unassigned: 'task 미정', found: '세션에서 찾음', dump: '덤프 칸에서', user: '직접 적음' };
const WIDE = 100;

const dim = (t) => seg(t, { fg: C.dim });
const projectColor = (name) => { let h = 0; for (const ch of String(name)) h = (h * 31 + ch.codePointAt(0)) >>> 0; return PROJECT[h % PROJECT.length]; };

export function ago(iso, now) {
  if (!iso) return '';
  const m = Math.max(0, Math.floor((new Date(now) - new Date(iso)) / 60000));
  if (m < 1) return '방금';
  if (m < 60) return `${m}m`;
  if (m < 60 * 48) return `${Math.floor(m / 60)}h`;
  return `${Math.floor(m / 1440)}d`;
}
const clock = (iso) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

function place(p, label) {
  if (!p) return '처음';
  if (p.kind === 'task') return `${p.project} / ${p.task}`;
  if (p.kind === 'unassigned') return `${p.project} / ${p.epic} (task 미정)`;
  return p.label || label ? `보드 밖: ${p.label || label}` : '보드 밖';
}

/** 정리할 것: 하다 만 task, 오래 내려놓은 task, 결정을 기다리는 제안. */
export function attentionItems(v) {
  return [
    ...(v.left_open || []).map((o) => ({ kind: 'open', o })),
    ...(v.parked || []).filter((o) => o.stale).map((o) => ({ kind: 'stale', o })),
    ...(v.proposals || []).map((o) => ({ kind: 'prop', o })),
  ];
}

/** 정리할 것의 한 항목을 가리키는 key. 보드가 바뀌어도 같은 항목을 따라간다. */
export const itemKey = (it) => (it ? `${it.kind}:${it.o.task_id ?? it.o.id}` : null);

// 줄 수를 n으로 줄이고, 줄였으면 마지막 줄 끝에 …를 붙인다
const clip = (ls, n, w) => (ls.length > n ? [...ls.slice(0, n - 1), cut(ls[n - 1], w - 1) + '…'] : ls);

function attentionLines(v, w, now, sel, focused) {
  const items = attentionItems(v);
  const out = [];
  let selStart = 0, selEnd = 0;
  if (!items.length) return { lines: [fit([seg('✓ 정리할 것이 없습니다', { fg: C.green })], w)], selStart, selEnd, items };
  items.forEach((it, i) => {
    const on = i === sel;
    const mark = seg(on ? '▸ ' : '  ', { fg: focused ? C.blue : C.dim, b: true });
    const title = (t) => seg(t, { b: true, u: on && focused });
    if (on) selStart = out.length;
    const o = it.o;
    if (it.kind === 'open') {
      out.push(lr([mark, seg('◐ ', { fg: C.amber }), title(o.title)], [seg(ago(o.left_at, now), { fg: C.amber })], w));
      out.push(lr([seg('    '), seg(o.project, { fg: projectColor(o.project) }), dim(` / ${o.epic}`)], [dim(o.task_id)], w));
      if (o.next_step) for (const [k, l] of clip(wrap(o.next_step, w - 6), on ? 4 : 1, w - 6).entries()) out.push(fit([seg(k ? '      ' : '    → ', { fg: C.cyan }), seg(l)], w));
      if (on) {
        if (o.next_why) for (const [k, l] of clip(wrap(o.next_why, w - 8), 3, w - 8).entries()) out.push(fit([dim(k ? '        ' : '    왜: '), dim(l)], w));
        const r = o.return;
        if (r?.command) for (const [k, l] of clip(wrap(r.command, w - 6), 6, w - 6).entries()) out.push(fit([seg(k ? '      ' : '    ↩ ', { fg: C.green }), seg(l, { fg: C.green })], w));
        else if (r?.session_id) out.push(fit([seg('    ↩ ', { fg: C.green }), dim(`세션 ${r.session_id.slice(0, 8)}${r.here ? ' (이 Mac)' : ` (${r.host})`}`)], w));
        else out.push(fit([dim('    ↩ 돌아갈 세션이 없습니다')], w));
      }
    } else if (it.kind === 'stale') {
      out.push(lr([mark, seg('◇ ', { fg: C.blue }), title(o.title)], [seg(ago(o.parked_at, now), { fg: C.blue })], w));
      out.push(lr([seg('    '), seg(o.project, { fg: projectColor(o.project) }), dim(` / ${o.epic} · 오래 내려놓음`)], [dim(o.task_id)], w));
      if (o.next_step) out.push(fit([seg('    → ', { fg: C.cyan }), seg(o.next_step)], w));
      if (o.resume_when) out.push(fit([dim('    다시 올 계기: '), seg(o.resume_when)], w));
    } else {
      out.push(lr([mark, seg('✦ ', { fg: C.purple }), title(o.text)], [dim(ago(o.created_at, now))], w));
      const where = [o.project, o.epic].filter(Boolean).join(' / ');
      out.push(lr([dim(`    ${o.kind === 'task' ? 'task' : '에픽'} 제안 · ${SOURCE[o.source] || o.source}${where ? ` · ${where}` : ''}`)], [dim(o.id)], w));
    }
    if (on) selEnd = out.length;
    if (i < items.length - 1) out.push(fit([], w));
  });
  return { lines: out, selStart, selEnd, items };
}

function sectionHead(label, n, w, color) {
  const head = `${label} ${n} `;
  return fit([seg(head, { fg: color, b: true }), seg('─'.repeat(Math.max(0, w - width(head))), { fg: C.line })], w);
}

function boardLines(v, w, now) {
  const out = [];
  const doing = v.doing || [];
  out.push(sectionHead('DOING', doing.length, w, C.green));
  if (!doing.length) out.push(fit([dim('  착수한 에픽이 없습니다')], w));
  for (const e of doing) {
    const pc = projectColor(e.project);
    out.push(lr([seg('▍', { fg: pc }), seg(e.project, { fg: pc, b: true }), seg('  '), seg(e.title, { b: true })], [dim(e.epic_id)], w));
    const p = e.progress || {};
    const BAR = Math.min(20, Math.max(8, Math.floor(w / 4)));
    if (p.done == null) {
      const fin = (e.tasks || []).filter((t) => t.state === 'done').length;
      out.push(fit([seg('  '), seg('╌'.repeat(BAR), { fg: C.line }), seg(`  ${fin}/${p.total ?? 0}`, { b: true }), dim('  쪼개는 중')], w));
    } else {
      const f = p.total ? Math.round((p.done / p.total) * BAR) : 0;
      out.push(fit([seg('  '), seg('━'.repeat(f), { fg: C.green }), seg('━'.repeat(BAR - f), { fg: C.line }), seg(`  ${p.done}/${p.total}`, { b: true })], w));
    }
    if (e.done_when) out.push(fit([dim('  끝의 조건: '), dim(e.done_when)], w));
    if (e.unassigned) out.push(fit([seg(`  ✦ task 미정 제안 ${e.unassigned}`, { fg: C.purple })], w));
    for (const t of e.tasks || []) {
      const [g, label, color] = STATE[t.state] || ['·', t.state, C.dim];
      const quiet = t.state === 'done' || t.state === 'todo';
      out.push(lr([seg(`  ${g} `, { fg: color }), seg(t.title, quiet ? { fg: C.dim } : { b: t.state === 'now' })], [dim(`${t.task_id}  `), seg(label, { fg: color })], w));
      if (!quiet && t.next_step) out.push(fit([seg('      → ', { fg: C.cyan }), seg(t.next_step)], w));
      if (t.state === 'park' && t.resume_when) out.push(fit([dim('      다시 올 계기: '), dim(t.resume_when)], w));
    }
    out.push(fit([], w));
  }
  const folded = (label, list, color, glyph) => {
    out.push(sectionHead(label, list.length, w, color));
    for (const e of list) out.push(lr([seg(`  ${glyph} `, { fg: color }), seg(e.project, { fg: projectColor(e.project) }), seg(` / ${e.title}`)], [dim(`task ${e.task_count}`)], w));
    out.push(fit([], w));
  };
  folded('TODO', v.todo || [], C.blue, '○');
  if ((v.backlog || []).length) folded('BACKLOG', v.backlog, C.dim, '·');
  const shown = new Set(doing.flatMap((e) => (e.tasks || []).map((t) => t.task_id)));
  const parked = (v.parked || []).filter((o) => !o.stale && !shown.has(o.task_id));   // Doing에 이미 보인 것은 빼고
  if (parked.length) {
    out.push(sectionHead('PARKED', parked.length, w, C.blue));
    for (const o of parked) {
      out.push(lr([seg('  ◇ ', { fg: C.blue }), seg(o.project, { fg: projectColor(o.project) }), seg(` / ${o.title}`)], [dim(ago(o.parked_at, now))], w));
      if (o.resume_when) out.push(fit([dim('      다시 올 계기: '), dim(o.resume_when)], w));
    }
    out.push(fit([], w));
  }
  const dump = v.dump || [];
  if (dump.length) {
    out.push(sectionHead('DUMP', dump.length, w, C.dim));
    for (const l of wrap(dump.map((d) => d.text).join(', '), w - 2)) out.push(fit([seg('  '), seg(l)], w));
    out.push(fit([], w));
  }
  const done = v.done || [];
  if (done.length) {
    out.push(sectionHead('DONE', done.length, w, C.dim));
    for (const e of done.slice(0, 8)) {
      const p = e.progress || {};
      out.push(lr([dim('  ✓ '), dim(`${e.project} / ${e.title}`)], [dim(p.done == null ? `task ${p.total ?? 0}` : `${p.done}/${p.total}`)], w));
    }
    if (done.length > 8) out.push(fit([dim(`    … ${done.length - 8}개 더`)], w));
  }
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return out;
}

function trailLines(v, w, now) {
  const out = [];
  const GL = { switch: ['⇄', C.amber], return: ['↩', C.green], start: ['▶', C.blue] };
  const today = new Date(now).toDateString();
  for (const s of v.trail || []) {
    const [g, color] = GL[s.kind] || ['·', C.dim];
    const when = new Date(s.at).toDateString() === today ? clock(s.at) : ago(s.at, now).padStart(5);
    out.push(fit([dim(`${when} `), seg(`${g} `, { fg: color }), seg(place(s.to), { b: true })], w));
    if (s.from) out.push(fit([dim('        ← '), dim(place(s.from))], w));
    if (s.reason) out.push(fit([seg('        “', { fg: C.cyan }), seg(s.reason, { fg: C.cyan }), seg('”', { fg: C.cyan })], w));
    else if (s.to?.kind === 'off_board') out.push(fit([dim('        제안함에 적음')], w));
    else if (s.kind === 'switch' && s.reason_source == null) out.push(fit([seg('        사유 대기', { fg: C.amber })], w));
  }
  if (!out.length) out.push(fit([dim('아직 기록된 이동이 없습니다')], w));
  return out;
}

/** 테두리 상자. lines는 이미 (w - 4)칸으로 맞춘 줄들. 높이 h에 맞게 scroll 위치부터 보인다. */
function panel(title, badge, lines, w, h, { focus, scroll = 0 }) {
  const bc = { fg: focus ? C.blue : C.line };
  const ih = Math.max(0, h - 2);
  const max = Math.max(0, lines.length - ih);
  const at = Math.min(Math.max(0, scroll), max);
  const head = ` ${title}${badge != null ? ` ${badge}` : ''} `;
  const out = [paint('╭─', bc) + paint(cut(head, w - 4), { fg: focus ? C.blue : undefined, b: true }) + paint('─'.repeat(Math.max(0, w - 3 - width(cut(head, w - 4)))) + '╮', bc)];
  for (let i = 0; i < ih; i++) out.push(paint('│', bc) + ' ' + (lines[at + i] ?? ' '.repeat(Math.max(0, w - 4))) + ' ' + paint('│', bc));
  const more = max - at;
  const note = more > 0 ? ` ↓ ${more}줄 더 ` : at > 0 ? ' 끝 ' : '';
  out.push(paint('╰' + '─'.repeat(Math.max(0, w - 3 - width(note))), bc) + paint(note, { fg: C.dim }) + paint('─╯', bc));
  return { lines: out.slice(0, h), max, at };
}

function header(v, ui, cols) {
  const n = v?.n || { total: 0, open: 0, proposals: 0, stale_park: 0 };
  const now = ui.now;
  const badge = seg(` 정리할 것 ${n.total} `, { bg: n.total ? C.amber : C.green, fg: C.ink, b: true });
  const left = [seg(' ◆ ', { fg: C.purple }), seg('KOGUMA', { b: true, fg: C.purple }), seg('  '), badge];
  if (cols >= 76) left.push(seg('   ◐ ', { fg: C.amber }), seg(`${cols >= WIDE ? '하다 만 ' : ''}${n.open}`), seg('   ✦ ', { fg: C.purple }), seg(`${cols >= WIDE ? '제안 ' : ''}${n.proposals}`),
    seg('   ◇ ', { fg: C.blue }), seg(`${cols >= WIDE ? '오래 둔 ' : ''}${n.stale_park}`));
  if (cols >= WIDE && v?.counts?.dump) left.push(dim(`   덤프 ${v.counts.dump}`));
  const st = ui.status || {};
  const pulse = Math.floor(new Date(now).getTime() / 1000) % 2 ? '●' : '○';
  const right = [];
  if (st.ok === false) right.push(seg(`● 닿지 못함`, { fg: C.red, b: true }), dim(st.readAt ? `  ${ago(st.readAt, now)}${ago(st.readAt, now) === '방금' ? '' : ' 전에'} 읽은 내용` : ''));
  else {
    const flash = st.changedAt && new Date(now) - new Date(st.changedAt) < 2500;
    right.push(seg(`${pulse} LIVE`, { fg: C.green, b: true }));
    right.push(flash ? seg('  ↻ 갱신됨', { fg: C.amber, b: true }) : dim(`  rev ${v?.rev ?? '-'}`));
  }
  right.push(dim(`  ${clock(now)} `));
  const l1 = lr(left, right, cols);
  let l2;
  const cur = v?.now;
  if (!cur) l2 = fit([dim('   NOW  아직 입력이 없습니다')], cols);
  else {
    const g = cur.kind === 'task' ? seg('● ', { fg: C.green }) : seg('◌ ', { fg: C.amber });
    const offLabel = v.trail?.[0]?.to?.kind === 'off_board' ? v.trail[0].to.label : null;
    const parts = [dim('   NOW  '), g, seg(place(cur, offLabel), { b: true }), dim(`   ${ago(cur.since, now)}`)];
    if (cur.kind !== 'task' && v.last_board_task) parts.push(dim(`   마지막 보드 task: ${v.last_board_task.project} / ${v.last_board_task.task}`));
    l2 = fit(parts, cols);
  }
  return [l1, l2];
}

function footer(ui, cols, wide) {
  const key = (k, t) => [seg(` ${k} `, { fg: C.blue, b: true }), dim(`${t}  `)];
  const segs = [seg(' '), ...key('tab', '패널'), ...key('↑↓', '이동'), ...key('c', '돌아갈 명령 복사'), ...(wide ? [] : key('t', 'Trail')), ...key('r', '새로 읽기'), ...key('q', '나가기')];
  if (ui.toast) return lr(segs, [seg(` ${ui.toast} `, { bg: C.blue, fg: C.ink, b: true })], cols);
  return fit(segs, cols);
}

/**
 * ui = { cols, rows, now, focus: 'board'|'attn'|'trail', scroll: { board, trail }, sel, narrowMain: 'board'|'trail', status, toast }
 */
export function render(view, ui) {
  const v = view || {};
  if (ui.cols < 40 || ui.rows < 10) {   // 그릴 수 없는 크기
    const lines = Array.from({ length: Math.max(1, ui.rows) }, (_, i) => fit(i === 0 ? [seg('화면이 너무 작습니다 (40x10 이상)')] : [], Math.max(1, ui.cols)));
    return { lines, meta: { wide: false, max: { board: 0, trail: 0 }, items: attentionItems(v), panels: [] } };
  }
  const cols = ui.cols, rows = ui.rows;
  const wide = cols >= WIDE;
  const head = header(view, ui, cols);
  const bodyH = rows - head.length - 1;
  const meta = { wide, max: { board: 0, trail: 0 }, items: attentionItems(v), panels: [] };
  let body = [];
  if (!view) {
    const msg = ui.status?.ok === false ? `보드를 읽지 못했습니다: ${ui.status.error || ''}` : '보드를 읽는 중입니다';
    body = Array.from({ length: bodyH }, (_, i) => fit(i === Math.floor(bodyH / 2) ? [dim(`   ${msg}`)] : [], cols));
  } else if (wide) {
    const rw = Math.min(64, Math.max(44, Math.floor(cols * 0.38)));
    const lw = cols - rw - 1;
    const a = attentionLines(v, rw - 4, ui.now, ui.sel, ui.focus === 'attn');
    const ah = Math.min(Math.max(a.lines.length + 2, 5), Math.max(5, Math.floor(bodyH * 0.6)));
    const B = panel('BOARD', null, boardLines(v, lw - 4, ui.now), lw, bodyH, { focus: ui.focus === 'board', scroll: ui.scroll.board });
    const A = panel('정리할 것', v.n?.total ?? 0, a.lines, rw, ah, { focus: ui.focus === 'attn', scroll: Math.min(a.selStart, Math.max(0, a.selEnd - (ah - 2))) });
    const T = panel('TRAIL', (v.trail || []).length, trailLines(v, rw - 4, ui.now), rw, bodyH - ah, { focus: ui.focus === 'trail', scroll: ui.scroll.trail });
    meta.max = { board: B.max, trail: T.max };
    meta.panels = ['board', 'attn', 'trail'];
    const right = [...A.lines, ...T.lines];
    for (let i = 0; i < bodyH; i++) body.push(B.lines[i] + ' ' + (right[i] ?? ' '.repeat(rw)));
  } else {
    const a = attentionLines(v, cols - 4, ui.now, ui.sel, ui.focus === 'attn');
    const ah = Math.min(Math.max(a.lines.length + 2, 4), Math.max(4, Math.floor(bodyH * 0.45)));
    const A = panel('정리할 것', v.n?.total ?? 0, a.lines, cols, ah, { focus: ui.focus === 'attn', scroll: Math.min(a.selStart, Math.max(0, a.selEnd - (ah - 2))) });
    const main = ui.narrowMain === 'trail' ? 'trail' : 'board';
    const M = main === 'trail'
      ? panel('TRAIL', (v.trail || []).length, trailLines(v, cols - 4, ui.now), cols, bodyH - ah, { focus: ui.focus === 'trail', scroll: ui.scroll.trail })
      : panel('BOARD', null, boardLines(v, cols - 4, ui.now), cols, bodyH - ah, { focus: ui.focus === 'board', scroll: ui.scroll.board });
    meta.max[main] = M.max;
    meta.panels = ['attn', main];
    body = [...A.lines, ...M.lines];
  }
  return { lines: [...head, ...body.slice(0, bodyH), footer(ui, cols, wide)], meta };
}
