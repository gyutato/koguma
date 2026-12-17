// 처음 채우기의 재료(docs/contract.md 8절, 여정 1). 이 머신의 최근 Claude Code transcript 목록을 폴더별로 묶는다.
// 보드에 아무것도 쓰지 않고, 첫 입력은 앞 80자만 돌려준다.
import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { KogumaError } from '../db.js';

// 파일이 수백 개이고 하나가 수 MB이므로 앞부분만 읽는다. 첫 입력은 거의 앞 20KB 안에 있다
const HEAD_BYTES = 256 * 1024;
// 임시 폴더는 실험이나 띄운 세션의 자리라 프로젝트 후보가 아니다
const TEMP_DIRS = ['/private/tmp/', '/tmp/', '/private/var/folders/', '/var/folders/'];
// 사용자가 친 것이 아니라 Claude Code, hook, 다른 세션이 넣은 문장의 머리
const INJECTED = [
  '[Request interrupted', 'This session is being continued', 'Stop hook feedback', '[Your previous response',
  'Another Claude session', '──── From:', 'Caveat:', '[Orca',
];

function headLines(file) {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, buf, 0, HEAD_BYTES, 0);
    const lines = buf.subarray(0, n).toString('utf8').split('\n');
    if (n === HEAD_BYTES) lines.pop();   // 잘린 마지막 줄
    return lines;
  } finally {
    closeSync(fd);
  }
}

/** transcript 한 줄이 사용자가 직접 친 입력이면 그 글을, 아니면 null. */
export function typedText(o) {
  if (o.type !== 'user' || o.isMeta || o.isSidechain || o.isCompactSummary || o.isVisibleInTranscriptOnly) return null;
  // claude -p, SDK, 다른 프로그램이 모는 세션
  if (o.promptSource === 'sdk' || String(o.entrypoint ?? '').startsWith('sdk')) return null;
  if (o.origin?.kind && o.origin.kind !== 'human') return null;
  const c = o.message?.content;
  const text = typeof c === 'string' ? c
    : Array.isArray(c) ? c.filter((x) => x?.type === 'text').map((x) => x.text ?? '').join(' ') : '';
  const s = text.trim();
  if (!s) return null;
  // slash command, 명령 출력, system-reminder, 팀원 메시지 같은 태그. 붙여 넣은 글은 사용자의 것이다
  if (s.startsWith('<') && !s.startsWith('<pasted_content')) return null;
  if (INJECTED.some((p) => s.startsWith(p))) return null;
  return s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() || null;
}

function readSession(file) {
  let cwd = null, first = null;
  for (const line of headLines(file)) {
    if (!line) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (!cwd && typeof o.cwd === 'string') cwd = o.cwd;
    if (!first) first = typedText(o);
    if (cwd && first) break;
  }
  return { cwd, first };
}

export const ops = {
  'seed.candidates': {
    local: true,
    run(ctx, args) {
      const root = typeof args.root === 'string' ? args.root : join(homedir(), '.claude', 'projects');
      const days = args.days === undefined ? 14 : Number(args.days);
      if (!(days > 0)) throw new KogumaError('invalid', '--days는 0보다 큰 수입니다.');
      const since = new Date(ctx.now).getTime() - days * 86400000;

      let dirs;
      try { dirs = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { dirs = []; }   // Claude Code를 쓴 적이 없는 머신
      const groups = new Map();
      for (const d of dirs) {
        for (const name of readdirSync(join(root, d.name))) {
          if (!name.endsWith('.jsonl')) continue;
          const file = join(root, d.name, name);
          const st = statSync(file);
          if (!st.isFile() || st.mtimeMs < since) continue;
          const { cwd, first } = readSession(file);
          // 사용자가 친 입력이 없는 세션(다른 세션이 띄운 세션 등)은 후보의 재료가 아니다
          if (!cwd || !first || TEMP_DIRS.some((p) => cwd.startsWith(p))) continue;
          if (!groups.has(cwd)) groups.set(cwd, { cwd, project_guess: basename(cwd), last_at: null, sessions: [] });
          const g = groups.get(cwd);
          const last_at = st.mtime.toISOString();
          g.sessions.push({ session_id: name.slice(0, -'.jsonl'.length), last_at, first_prompt: [...first].slice(0, 80).join('') });
          if (!g.last_at || last_at > g.last_at) g.last_at = last_at;
        }
      }
      const candidates = [...groups.values()].sort((a, b) => b.last_at.localeCompare(a.last_at));
      for (const g of candidates) g.sessions.sort((a, b) => b.last_at.localeCompare(a.last_at));
      return { days, candidates };
    },
  },
};
