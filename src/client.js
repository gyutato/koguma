// 저장소 층. 보드 화면, CLI, hook은 call(op, args)만 부른다(docs/contract.md 4절).
// 지금은 같은 process 안에서 src/ops/*.js를 부른다. 원본을 옮길 때는 이 파일만 바꾼다.
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { KogumaError, host, now, openBoard, openLocal, tx } from './db.js';
import { leftTasks, settleLeft } from './board.js';

const opsDir = join(dirname(fileURLToPath(import.meta.url)), 'ops');
let registry = null;

export async function ops() {
  if (registry) return registry;
  registry = {};
  for (const f of readdirSync(opsDir).filter((n) => n.endsWith('.js')).sort()) {
    const mod = await import(pathToFileURL(join(opsDir, f)).href);
    for (const [name, def] of Object.entries(mod.ops || {})) {
      if (registry[name]) throw new Error(`op가 두 번 등록됨: ${name}`);
      registry[name] = def;
    }
  }
  return registry;
}

/**
 * op를 부른다. def = { run(ctx, args), write?: boolean, local?: boolean, text?: (result) => string }
 * ctx = { db, now, host, local? }. local은 def.local일 때만 있다(이 머신의 local.db).
 */
export async function call(op, args = {}) {
  const def = (await ops())[op];
  if (!def) throw new KogumaError('invalid', `없는 명령입니다: ${op}`);
  const db = openBoard();
  const ctx = { db, now: now(), host: host() };
  if (def.local) ctx.local = openLocal();
  // 일하는 중이라 남겨 둔 task 가운데 이제 멈춘 것을 하다 맒으로 바꾼다. 읽기 op(count, view)도 맞는 값을 내야 한다
  try {
    if (leftTasks(ctx).length) tx(db, true, () => settleLeft(ctx));
  } catch {}
  return tx(db, !!def.write, () => def.run(ctx, args));
}
