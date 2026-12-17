// 보드 창의 renderer. main process가 preload를 거쳐 주는 상태만 그린다(읽기 전용, 편집 조작 없음).
// 사용자 데이터는 언제나 textContent로 넣는다(innerHTML을 쓰지 않는다).
'use strict';

const TRAIL_SHOWN = 5;   // 최근 전환은 앞의 몇 건만. 첫 화면에 하다 만 task까지 들어와야 한다(NFR-23)
const STATE = { done: 'DONE', now: 'NOW', open: 'OPEN', park: 'PARK', todo: 'TODO' };
const ASCII = /^[\x20-\x7e]*$/;
const $ = (id) => document.getElementById(id);

let last = null;      // main이 준 마지막 상태 { view, ok, error, readAt, failedAt }
let lastSig = null;
let pending = false;  // 글을 고르는 중이라 미룬 다시 그리기
const ui = { expanded: null, copied: null, drawer: null };   // 다시 그려도 남아야 하는 화면 상태

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
}

// ---- 글자 ----

const pad2 = (n) => String(n).padStart(2, '0');
const hhmm = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const minutesSince = (iso) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60000));

/** 오늘이면 14:40, 아니면 12.15 14:40 */
function stamp(iso) {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? hhmm(d) : `${pad2(d.getMonth() + 1)}.${pad2(d.getDate())} ${hhmm(d)}`;
}

/** 떠난 지: 12m, 3h37, 2d */
function ago(iso) {
  const m = minutesSince(iso);
  if (m < 60) return `${m}m`;
  if (m < 1440) return `${Math.floor(m / 60)}h${pad2(m % 60)}`;
  return `${Math.floor(m / 1440)}d`;
}

function agoKo(iso) {
  const m = minutesSince(iso);
  if (m < 60) return `${m}분 전`;
  if (m < 1440) return `${Math.floor(m / 60)}시간 ${m % 60}분 전`;
  return `${Math.floor(m / 1440)}일 전`;
}

const plural = (n, one) => `${n} ${n === 1 ? one : one + 's'}`;

/** 곳 하나: 프로젝트(굵게) / task. task 미정과 보드 밖도 같은 자리에 쓴다 */
function place(p) {
  if (!p) return h('span', { class: 'mid', text: '새로 시작' });
  if (p.kind === 'off_board') return h('span', null, h('b', { text: '보드 밖' }), p.label ? ` "${p.label}"` : '');
  const tail = p.kind === 'unassigned' ? `${p.epic || ''} (task 미정)` : p.task || '';
  return h('span', null, h('b', { text: p.project || '' }), ` / ${tail}`);
}

const placeTitle = (p) => (!p ? '새로 시작' : p.kind === 'off_board' ? `보드 밖 ${p.label || ''}` : [p.project, p.kind === 'unassigned' ? `${p.epic} (task 미정)` : p.task].filter(Boolean).join(' / '));

/** Silkscreen은 한글 글리프가 없다: 영문과 숫자로만 된 이름에만 쓰고, 아니면 Noto로 둔다(olivvy-design P4) */
function tag(text, cls) {
  return h('span', { class: `${cls} ${ASCII.test(text || '') ? 'px' : 'ko'} cut`, title: text || '', text: text || '' });
}

function label(en, ko, n, id) {
  return h('h2', { class: 'label', id },
    h('span', { lang: 'en', text: en }), h('span', { class: 'ko', text: ko }),
    h('span', { class: 'rule', 'aria-hidden': 'true' }), h('span', { class: 'n num', text: pad2(n) }));
}

const empty = (text) => h('p', { class: 'empty', text });

// ---- 1 최근 전환 ----

function reasonText(s) {
  // 보드 밖으로의 도착은 사유를 묻지 않고 제안으로 남긴다(계약 변경 기록, T3a 보고 반영)
  if (s.to?.kind === 'off_board') return '제안함에 적음';
  if (s.reason) return `"${s.reason}"`;
  // 사유를 묻는 것은 switch뿐이다. none은 묻고도 답이 없어 닫은 것이라 비워 둔다
  return s.kind === 'switch' && s.reason_source == null ? '사유 대기' : '';
}

function trailSection(v) {
  const items = v.trail.slice(0, TRAIL_SHOWN);
  return h('section', { 'aria-labelledby': 's-trail' },
    label('Trail', '최근 전환', items.length, 's-trail'),
    items.length
      ? h('ol', { class: 'rows trail' }, items.map((s) => h('li', null,
          h('span', { class: 't', text: stamp(s.at) }),
          h('span', { class: 'from cut', title: placeTitle(s.from) }, place(s.from)),
          h('span', { class: 'arrow', 'aria-hidden': 'true', text: '→' }),
          h('span', { class: 'to cut', title: placeTitle(s.to) }, place(s.to)),
          h('span', { class: 'why cut', title: s.reason || '', text: reasonText(s) }))))
      : empty('기록된 전환이 없습니다.'));
}

// ---- 2 하다 만 task ----

function returnHow(t) {
  const r = t.return;
  if (!r) return [h('span', { class: 'mid', text: '이 task를 작업한 세션의 기록이 없습니다.' })];
  const cmd = r.command || `claude --resume ${r.session_id}`;
  return [
    r.here ? null : h('span', { text: `${r.host}에서 연 세션입니다. 그 머신의 작업 폴더에서 실행합니다.` }),
    h('div', { class: 'cmd' },
      h('code', { text: cmd }),
      h('button', { type: 'button', 'data-k': `copy:${t.task_id}`, lang: 'en', onclick: () => copy(t.task_id, cmd) },
        ui.copied === t.task_id ? 'Copied' : 'Copy')),
  ];
}

function leftRow(t) {
  const open = ui.expanded === t.task_id;
  const id = `ret-${t.task_id}`;
  return h('li', null,
    h('button', { type: 'button', class: 'row', 'aria-expanded': String(open), 'aria-controls': open ? id : null, 'data-k': `left:${t.task_id}`, onclick: () => toggle(t.task_id) },
      h('span', { class: 't', text: ago(t.left_at) }),
      h('span', { class: 'cut', title: `${t.project} / ${t.title}` }, h('b', { text: t.project }), ` / ${t.title}`),
      h('span', { class: 'nx cut', title: t.next_step || '' }, h('span', { class: 'k', text: '다음' }), t.next_step || '정하지 않음')),
    open ? h('div', { class: 'ret', id },
      h('dl', null,
        h('dt', { text: '다음' }), h('dd', { text: t.next_step || '정하지 않음' }),
        t.next_why ? [h('dt', { text: '왜' }), h('dd', { text: t.next_why })] : null,
        h('dt', { text: '떠남' }), h('dd', { text: `${stamp(t.left_at)} (${agoKo(t.left_at)})` }),
        h('dt', { text: '돌아가기' }), h('dd', null, returnHow(t)))) : null);
}

function leftSection(v) {
  return h('section', { 'aria-labelledby': 's-left' },
    label('Left open', '하다 만 task', v.left_open.length, 's-left'),
    v.left_open.length ? h('ol', { class: 'rows left' }, v.left_open.map(leftRow)) : empty('하다 만 task가 없습니다.'));
}

// ---- 3 착수한 에픽 ----

function taskRow(t) {
  const lines = [];
  if (t.state !== 'done') {
    if (t.next_step) lines.push(['다음', t.next_step]);
    if (t.state === 'park' && t.resume_when) lines.push(['계기', t.resume_when]);
    else if (t.next_why) lines.push(['왜', t.next_why]);
  }
  return h('li', { class: t.state },
    h('span', { class: 'st', lang: 'en', text: STATE[t.state] || String(t.state).toUpperCase() }),
    h('span', null, h('span', { class: 'tt', text: t.title }), lines.map(([k, s]) => h('span', { class: 'nx' }, h('b', { text: k }), s))));
}

function epicCard(e) {
  // 다 쪼갰다고 표시하지 않은 에픽은 분수 대신 task 수만 보인다(FR-19)
  const split = e.split_done && e.progress.done != null;
  let bar = null;
  if (split) {
    bar = h('div', { class: 'prog', 'aria-hidden': 'true' }, h('span'));
    bar.firstChild.style.width = `${e.progress.total ? Math.round((e.progress.done / e.progress.total) * 100) : 0}%`;
  }
  return h('article', { class: 'epic', 'aria-label': `${e.project} ${e.title}` },
    h('header', null, tag(e.project, 'pj'), h('b', { text: e.title }),
      h('span', { class: 'pg px', text: split ? `${e.progress.done}/${e.progress.total}` : plural(e.progress.total, 'task') })),
    bar,
    e.tasks.length ? h('ul', { class: 'tasks' }, e.tasks.map(taskRow)) : null,
    e.unassigned ? h('p', { class: 'un', text: `task 미정 ${e.unassigned}건` }) : null);
}

function doingSection(v) {
  return h('section', { 'aria-labelledby': 's-doing' },
    label('Doing', '착수한 에픽', v.doing.length, 's-doing'),
    v.doing.length ? h('div', { class: 'epics' }, v.doing.map(epicCard)) : empty('착수한 에픽이 없습니다.'));
}

// ---- 4 손대지 않은 에픽 ----

function foldColumn(en, ko, items, count, right) {
  const id = `s-${en.toLowerCase()}`;
  return h('section', { 'aria-labelledby': id },
    label(en, ko, count, id),
    items.length
      ? h('ul', { class: 'fl' }, items.map((e) => h('li', null,
          h('span', { class: 'cut', title: `${e.project} / ${e.title}` }, h('b', { text: e.project }), ` / ${e.title}`),
          h('span', { class: 'c', lang: 'en', text: right(e) }))))
      : empty('없음'));
}

function foldSection(v) {
  return h('div', { class: 'fold' },
    foldColumn('Todo', '할 일', v.todo, v.counts.todo, (e) => plural(e.task_count, 'task')),
    foldColumn('Backlog', '대기', v.backlog, v.counts.backlog, (e) => plural(e.task_count, 'task')),
    foldColumn('Done', '완료', v.done, v.counts.done, (e) => `${e.progress.done}/${e.progress.total}`));
}

// ---- 5 제안함, 덤프 칸, 내려놓은 task (아래 막대의 단추와 펼친 목록) ----

const DRAWERS = [['proposals', 'Proposals', '제안함'], ['dump', 'Dump', '덤프 칸'], ['parked', 'Parked', '내려놓은 task']];
const SOURCE = { off_board: '보드 밖 전환에서', found: '작업 중에 발견', dump: '덤프 칸에서', user: '직접 적음' };

function proposalMeta(p) {
  const from = p.source === 'unassigned' ? `${p.project}의 task 미정에서` : SOURCE[p.source] || p.source;
  const kind = p.kind === 'epic' ? '새 에픽 후보' : p.epic && p.source !== 'unassigned' ? `${p.project} / ${p.epic}의 task 후보` : 'task 후보';
  return `${from} · ${kind} · ${stamp(p.created_at)}`;
}

function drawerBody(v, key) {
  const [, en, ko] = DRAWERS.find(([k]) => k === key);
  const head = label(en, ko, v.counts[key], 'sheet-label');
  if (key === 'proposals') {
    return [head, v.proposals.length
      ? h('ol', { class: 'rows prop' }, v.proposals.map((p) => h('li', null, h('b', { text: p.text }), h('span', { class: 'meta', text: proposalMeta(p) }))))
      : empty('결정을 기다리는 제안이 없습니다.')];
  }
  if (key === 'dump') {
    return [head, v.dump.length ? h('ul', { class: 'chips' }, v.dump.map((d) => h('li', { text: d.text }))) : empty('덤프 칸이 비어 있습니다.')];
  }
  return [head, v.parked.length
    ? h('ol', { class: 'rows park' }, v.parked.map((t) => h('li', null,
        h('span', { class: 't', title: stamp(t.parked_at), text: ago(t.parked_at) }),
        h('span', null,
          h('b', { text: t.project }), ` / ${t.title}`, t.stale ? h('span', { class: 'tag', text: '오래 내려놓음' }) : null,
          h('span', { class: 'meta', text: [t.next_step && `다음: ${t.next_step}`, t.resume_when && `계기: ${t.resume_when}`].filter(Boolean).join(' · ') })))))
    : empty('내려놓은 task가 없습니다.')];
}

// ---- 그리기 ----

function renderFrame(s) {
  const v = s.view;
  const unreachable = !s.ok && !!s.failedAt;
  $('warn').hidden = !unreachable;
  $('sort').textContent = `to sort ${v ? pad2(v.n.total) : '--'}`;
  $('sort').classList.toggle('stale', unreachable);
  $('clock').textContent = hhmm(new Date());
  $('status').replaceChildren(
    unreachable && s.error ? h('span', { class: 'ko cut', title: s.error, text: s.error }) : '',
    s.readAt ? h('span', { lang: 'en', text: `Last read ${hhmm(new Date(s.readAt))}` }) : '');
}

function render() {
  const s = last;
  if (!s) return;
  renderFrame(s);
  // 글을 고르는 중에 갈아엎으면 고른 것이 사라진다: 다 고를 때까지 미룬다
  if (!getSelection().isCollapsed) { pending = true; return; }
  const key = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.k : null;
  const v = s.view;

  if (!v) {
    $('main').replaceChildren(h('p', { class: 'notice', text: s.failedAt ? `koguma에 닿지 못했습니다. ${s.error || ''}` : '보드를 읽는 중입니다.' }));
  } else {
    $('main').replaceChildren(trailSection(v), leftSection(v), doingSection(v), foldSection(v));
  }

  $('keys').replaceChildren(...DRAWERS.map(([k, en]) => h('button', {
    type: 'button', class: 'key', lang: 'en', disabled: !v, 'aria-expanded': String(ui.drawer === k), 'aria-controls': 'sheet', 'data-k': `key:${k}`,
    onclick: () => { ui.drawer = ui.drawer === k ? null : k; render(); },
  }, en, h('span', { class: 'num', text: v ? pad2(v.counts[k]) : '--' }))));

  const sheet = $('sheet');
  sheet.hidden = !(v && ui.drawer);
  sheet.replaceChildren(...(v && ui.drawer ? [h('div', { class: 'inner', role: 'region', 'aria-labelledby': 'sheet-label' }, drawerBody(v, ui.drawer))] : []));

  if (key) { const el = document.querySelector(`[data-k="${CSS.escape(key)}"]`); if (el) el.focus(); }
  if (v) document.body.dataset.rendered = '1';
}

function toggle(taskId) {
  ui.expanded = ui.expanded === taskId ? null : taskId;
  ui.copied = null;
  render();
}

function copy(taskId, text) {
  window.koguma.copy(text).then((ok) => { if (ok) { ui.copied = taskId; render(); } });
}

function onState(s) {
  if (!s) return;
  last = s;
  // 같은 내용이면 아래 막대와 위 막대만 고친다(5초마다 오는 상태로 focus와 스크롤을 흔들지 않는다)
  const sig = JSON.stringify([s.ok, s.error, s.view && { ...s.view, generated_at: null }]);
  if (sig === lastSig) { renderFrame(s); return; }
  lastSig = sig;
  render();
}

document.addEventListener('selectionchange', () => {
  if (pending && getSelection().isCollapsed) { pending = false; render(); }
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (ui.drawer) {
    const k = ui.drawer;
    ui.drawer = null;
    render();
    document.querySelector(`[data-k="key:${k}"]`).focus();
  } else if (ui.expanded) {
    const id = ui.expanded;
    ui.expanded = null;
    render();
    document.querySelector(`[data-k="left:${CSS.escape(id)}"]`).focus();
  }
});

// 시계와 "떠난 지"는 분이 바뀔 때만 다시 그린다(olivvy-design P8)
function tick() {
  render();
  setTimeout(tick, 60000 - (Date.now() % 60000) + 50);
}

window.koguma.onState(onState);
window.koguma.state().then(onState);
setTimeout(tick, 60000 - (Date.now() % 60000) + 50);
