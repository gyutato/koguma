// simulator 화면 한 장의 모양. 순수 함수다. 띠, 칸, 세로선은 보드 화면(../layout.ts)의 것을 그대로 쓴다.
// 폭이 좁으면 focus된 pane 하나, 중간이면 event와 오른쪽 둘, 넓으면 여섯을 모두 보인다.
import { CHANGE_KO, callText, cellText, chosenText, moveText, passedText, stoppedText, silent, SILENT, type Change } from '../../spec/world.ts';
import { blank, cell, ensureVisible, joinCols, MIN_COLS, MIN_ROWS, maxTop, sp, win, windowLines, type Line, type Screen, type Span } from '../layout.ts';
import { padStartCells, tidy, width } from '../text.ts';
import type { Bg, Role } from '../theme.ts';
import { PANES, relatedGaps, stuckOn, type Pane, type Snapshot, type Ui } from './model.ts';

const MID = 100, WIDE = 160;
const NAMES: Record<Pane, string> = { event: '일으키기', report: '방금 일어난 일', state: '상태', time: '시간의 조건', gaps: '맹점', log: '지난 걸음' };

export interface Metrics { visible: Pane[]; page: Record<Pane, number>; max: Record<Pane, number>; top: Record<Pane, number> }

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** 글을 폭 w의 줄들로 흘린다. 둘째 줄부터 indent만큼 들인다. 낱말이 폭보다 길면 글자에서 꺾는다. */
export function flow(spans: Span[], w: number, indent = 0, bg?: Bg): Line[] {
  const out: Line[] = [], o = bg ? { bg } : {};
  let line: Span[] = [sp(' ', 'text')], used = 1, empty = true;
  const push = () => { out.push([cell(w, line, o)]); line = [sp(' '.repeat(1 + indent), 'text')]; used = 1 + indent; empty = true; };
  const put = (t: string, role: Role) => { line.push({ t, role }); used += width(t); empty = false; };
  for (const s of spans) {
    for (const word of tidy(s.t).match(/ +|[^ ]+/g) ?? []) {
      if (used + width(word) <= w - 1) { if (!(empty && out.length && word.trim() === '')) put(word, s.role); continue; }
      if (word.trim() === '') { push(); continue; }
      if (!empty && width(word) <= w - 2 - indent) { push(); put(word, s.role); continue; }
      let part = '';
      for (const { segment } of segmenter.segment(word)) {
        if (used + width(part + segment) > w - 1) { if (part) put(part, s.role); push(); part = ''; }
        part += segment;
      }
      if (part) put(part, s.role);
    }
  }
  if (!empty || !out.length) push();
  return out;
}

const time = (v: string): string => v.replace(/^\d{4}-(\d\d-\d\d)T(\d\d:\d\d):\d\d\.\d+Z$/, '$1 $2');

type Body = { lines: Line[]; keep?: [number, number] };

function eventBody(s: Snapshot, ui: Ui, w: number): Body {
  const lines: Line[] = [];
  let keep: [number, number] | undefined;
  s.items.forEach((it, i) => {
    if (it.kind === 'head') {
      if (lines.length) lines.push(blank(w));
      lines.push(...flow([sp(it.text, 'strong')], w));
      if (it.note) lines.push(...flow([sp(it.note, it.bad ? 'bad' : 'faint')], w));
      return;
    }
    const on = i === ui.sel, mark = sp(on ? '▶ ' : '  ', 'text');
    const spans = it.kind === 'trigger' ? [mark, sp(it.name, 'accent'), sp(`  ${it.note}`, 'faint')]
      : it.kind === 'option' ? [mark, ...(it.blocked ? [sp('× ', 'bad')] : []), sp(it.form, it.blocked ? 'faint' : 'text')]
      : [mark, sp(it.form, 'text'), ...it.gaps.map((g) => sp(`  맹점: ${g}`, 'warn'))];
    const at = lines.length;
    lines.push(...flow(spans, w, 4, on ? 'sel' : undefined));
    if (on) keep = [at, lines.length];
  });
  return keep ? { lines, keep } : { lines };
}

function formBody(ui: Ui, w: number): Body {
  const f = ui.form, lines: Line[] = [];
  if (!f) return { lines };
  lines.push(...flow([sp(f.title, 'strong')], w), blank(w));
  let keep: [number, number] = [0, 1];
  f.fields.forEach((x, i) => {
    const on = i === f.at, at = lines.length;
    const label = x.candidates.find((c) => c.value === x.value)?.label;
    lines.push(...flow([sp(on ? '▶ ' : '  ', 'text'), sp(x.label, 'accent'), sp('  ', 'text'), x.value === null ? sp('(넣지 않음)', 'faint') : x.value === '' ? sp('(비어 있음)', 'bad') : sp(x.value, 'text'), ...(on ? [sp('_', 'text')] : []), ...(label ? [sp(`  ${label}`, 'faint')] : [])], w, 4, on ? 'sel' : undefined));
    if (on) keep = [at, lines.length];
  });
  if (!f.fields.length) lines.push(...flow([sp('채울 칸이 없다. enter로 일으킨다', 'faint')], w));
  const cur = f.fields[f.at];
  if (cur) {
    lines.push(blank(w), ...flow([sp(cur.candidates.length ? '←→로 고르거나 글을 친다' : '넣을 수 있는 값이 지금 상태에는 없다. 글로 적을 수는 있다', 'faint')], w));
    for (const c of cur.candidates) lines.push(...flow([sp(c.value === cur.value ? '• ' : '  ', 'text'), sp(c.value, 'text'), sp(c.label ? `  ${c.label}` : '', 'faint')], w, 4));
  }
  return { lines, keep };
}

function changeSpans(c: Change): Span[] {
  const cols = Object.entries(c.columns).flatMap(([k, [a, b]]) => [sp(`  ${k} `, 'faint'), ...(c.kind === 'changed' ? [sp(`${time(cellText(a))} -> `, 'text')] : []), sp(time(cellText(c.kind === 'gone' ? a : b)), c.kind === 'gone' ? 'bad' : 'warn')]);
  return [sp(`${c.table} ${c.id}`, 'accent'), sp(` ${CHANGE_KO[c.kind]}`, c.kind === 'gone' ? 'bad' : 'ok'), ...cols];
}

function reportBody(s: Snapshot, w: number): Body {
  const r = s.report;
  if (!r) return { lines: flow([sp('아직 아무 일도 없었다. 왼쪽에서 출발점을 골라 enter', 'faint')], w) };
  const out = flow([sp(`${s.moves.length}. `, 'faint'), sp(moveText(s.spec, r.move), 'strong')], w, 2);
  const part = (name: string, lines: Line[]) => { if (lines.length) out.push(blank(w), ...flow([sp(name, 'faint')], w), ...lines); };
  const who = chosenText(s.spec, r);
  if (who) out.push(...flow([sp(who, 'faint')], w, 2));
  for (const n of r.notes) out.push(...flow([sp(n, 'warn')], w, 2));
  part('오류', r.results.flatMap((x) => (x.error === undefined ? [] : [...flow([sp(x.error, 'bad')], w, 2), ...flow([sp(stoppedText(s.spec, r) ?? '', 'faint')], w, 2)])));
  part('이 오류의 까닭으로 보이는 맹점', relatedGaps(s.spec, r, s.gaps).flatMap((g) => flow([sp(g, 'warn')], w, 2)));
  if (silent(s.spec, r)) out.push(blank(w), ...flow([sp(SILENT, 'warn')], w), ...stuckOn(s.tables, r.move.with?.[s.spec.sim?.session ?? ''] ?? '', s.gaps).flatMap((g) => flow([sp(`맹점 ${g}`, 'warn')], w, 2)));
  part('돈 op와 procedure', r.calls.flatMap((c) => flow([sp(callText(s.spec, c), 'text')], w, 2)));
  part('바뀐 행', r.changes.flatMap((c) => flow(changeSpans(c), w, 2)));
  part('이 걸음 안에서 지나간 값', r.passed.flatMap((p) => flow([sp(passedText(p), 'text')], w, 2)));
  for (const t of r.told) part(`hook ${t.hook}이(가) agent에게 넘긴 글`, t.text.split('\n').flatMap((l) => flow([sp(l, 'text')], w, 2)));
  part('명령의 결과', r.results.flatMap((x) => (x.error === undefined ? flow([sp(JSON.stringify(x.result), 'text')], w, 2) : [])));
  return { lines: out };
}

function stateBody(s: Snapshot, w: number): Body {
  const first = s.spec.sim?.tables ?? [], lines: Line[] = [];
  const names = [...first.filter((t) => s.tables.has(t)), ...[...s.tables.keys()].filter((t) => !first.includes(t))];
  for (const name of names) {
    const t = s.tables.get(name), changes = (s.report?.changes ?? []).filter((c) => c.table === name);
    if (!t) continue;
    if (lines.length) lines.push(blank(w));
    lines.push([cell(w, [sp(` ${name}`, changes.length ? 'strong' : 'text')], { right: [sp(`${t.rows.length} `, 'faint')] })]);
    for (const r of t.rows) {
      const id = t.keys.map((k) => String(r[k])).join(','), c = changes.find((x) => x.id === id && x.kind !== 'gone');
      const cols = Object.entries(r).filter(([k, v]) => !t.keys.includes(k) && (v !== null || c?.columns[k])).flatMap(([k, v]) => {
        const was = c?.columns[k];
        return [sp(`  ${k} `, 'faint'), ...(was && c.kind === 'changed' ? [sp(`${time(cellText(was[0]))} -> `, 'faint')] : []), sp(time(cellText(v)), was ? 'warn' : 'text')];
      });
      lines.push(...flow([sp(c ? '* ' : '  ', 'warn'), sp(id, 'accent'), ...cols], w, 4));
    }
    for (const c of changes) if (c.kind === 'gone') lines.push(...flow([sp('* ', 'bad'), ...changeSpans(c)], w, 4));
  }
  return { lines };
}

function timeBody(s: Snapshot, w: number): Body {
  return { lines: s.conditions.flatMap((c, i) => [
    ...(i ? [blank(w)] : []), ...flow([sp(c.items.length ? '● ' : '○ ', c.items.length ? 'ok' : 'faint'), sp(c.text, 'text')], w, 2),
    ...flow([sp(c.items.length ? `  지금 참: ${c.items.join(', ')}` : '  지금 참인 것이 없다', c.items.length ? 'ok' : 'faint'), sp(`  (보는 곳: ${c.seenBy.join(', ')})`, 'faint')], w, 2),
  ]) };
}

function gapsBody(s: Snapshot, w: number): Body {
  if (!s.gaps) return { lines: flow([sp('계산하고 있다 (몇 초 걸린다)', 'faint')], w) };
  return { lines: s.gaps.filter((g) => g.items.length).flatMap((g, i) => [
    ...(i ? [blank(w)] : []), ...flow([sp(`${g.title}: ${g.items.length}`, 'strong')], w), ...(g.note ? flow([sp(g.note, 'faint')], w) : []), ...g.items.flatMap((x) => flow([sp(`- ${x}`, 'text')], w, 2)),
  ]) };
}

function logBody(s: Snapshot, w: number): Body {
  if (!s.moves.length) return { lines: flow([sp('아직 없다', 'faint')], w) };
  return { lines: s.moves.map((m, i) => ({ m, i })).reverse().flatMap(({ m, i }) => flow([sp(`${padStartCells(String(i + 1), 2)}  `, 'faint'), sp(moveText(s.spec, m), 'text')], w, 4)) };
}

function bodyOf(p: Pane, s: Snapshot, ui: Ui, w: number): Body {
  switch (p) {
    case 'event': return ui.form ? formBody(ui, w) : eventBody(s, ui, w);
    case 'report': return reportBody(s, w);
    case 'state': return stateBody(s, w);
    case 'time': return timeBody(s, w);
    case 'gaps': return gapsBody(s, w);
    case 'log': return logBody(s, w);
  }
}

function plan(ui: Ui, cols: number): { panes: Pane[]; w: number }[] {
  if (cols < MID) return [{ panes: [ui.focus], w: cols }];
  if (cols < WIDE) { const l = Math.floor((cols - 1) * 0.45); return [{ panes: ['event'], w: l }, { panes: [ui.side, 'state'], w: cols - 1 - l }]; }
  const a = Math.floor((cols - 2) / 3), b = Math.floor((cols - 2 - a) / 2);
  return [{ panes: ['event', 'time'], w: a }, { panes: ['report', 'log'], w: b }, { panes: ['state', 'gaps'], w: cols - 2 - a - b }];
}

export function layout(s: Snapshot, ui: Ui, cols: number, rows: number): { screen: Screen; metrics: Metrics } {
  const zero = (): Record<Pane, number> => ({ event: 0, report: 0, state: 0, time: 0, gaps: 0, log: 0 });
  const metrics: Metrics = { visible: [], page: zero(), max: zero(), top: { ...ui.top } };
  if (cols < MIN_COLS || rows < MIN_ROWS) return { screen: { kind: 'small', cols, rows, message: [cell(Math.max(1, cols), [sp(`${MIN_COLS}x${MIN_ROWS} 이상이 필요합니다`, 'text')])] }, metrics };
  const h = rows - 3;
  const title: Line = [cell(cols, [sp(' koguma spec sim', 'strong'), sp(`  ${time(s.now)} UTC  `, 'text'), sp(`세션 ${ui.session}`, 'accent'), sp(` / ${s.sessions.join(' ')}`, 'faint')], { bg: 'chrome', right: [sp(`${s.moves.length}걸음 `, 'text')] })];
  const tabs: Line = [cell(cols, [sp(' ', 'text'), ...PANES.flatMap((p, i) => [sp(cols < 80 && p !== ui.focus ? `${i + 1}` : `${i + 1} ${NAMES[p]}`, p === ui.focus ? 'strong' : 'faint'), sp('  ', 'text')])])];
  const help = ui.toast ?? (ui.form ? 'enter 일으킨다  ↑↓ 칸  ←→ 값  글 쓰기  esc 그만' : cols < 80 ? 'enter  tab  s/n 세션  m/h/d 시계  u/U/r  w 저장  q' : 'enter 고른다  ↑↓  tab  s/n 세션  m/h/d 시계  u/U 되돌리기  r 처음  w 저장  q');
  const foot: Line = [cell(cols, [sp(` ${help}`, ui.toast ? 'strong' : 'text')], { bg: 'chrome' })];
  const columns = plan(ui, cols);
  const drawn = columns.map(({ panes, w }) => {
    const heights = panes.length === 1 ? [h] : [Math.ceil(h * 0.6), h - Math.ceil(h * 0.6)];
    return panes.flatMap((p, i) => {
      const body = bodyOf(p, s, ui, w), inner = (heights[i] ?? 0) - 1, total = body.lines.length;
      let top = Math.min(ui.top[p], maxTop(total, inner));
      if (body.keep) top = ensureVisible(total, inner, top, ...body.keep);
      metrics.visible.push(p); metrics.page[p] = Math.max(1, inner - 2); metrics.max[p] = maxTop(total, inner); metrics.top[p] = top;
      const on = p === ui.focus;
      const head: Line = [cell(w, [sp(` ${NAMES[p]}`, 'strong')], { bg: on ? 'barOn' : 'bar' })];
      return [head, ...windowLines(body.lines, inner, w, win(total, inner, top))];
    });
  });
  return { screen: { kind: 'board', cols, rows, lines: [title, tabs, ...joinCols(drawn, columns.map((c) => c.w), cols), foot] }, metrics };
}
