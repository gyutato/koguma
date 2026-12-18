// 저장소 층. 보드 화면, CLI, hook은 call(op, args)만 부른다(docs/contract.md 4절).
// 지금은 같은 process 안에서 src/ops/*.ts(build 뒤 dist/src/ops/*.js)를 부른다. 원본을 옮길 때는 이 파일만 바꾼다.
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { KogumaError, host, now, openBoard, openLocal, tx } from './db.ts';
import { leftTasks, settleLeft } from './board.ts';
import type { Args, Ctx, OpDef } from './types.ts';
import type { ops as claudeOps } from './ops/claude.ts';
import type { ops as editOps } from './ops/edit.ts';
import type { ops as readOps } from './ops/read.ts';
import type { ops as seedOps } from './ops/seed.ts';
import type { ops as sessionOps } from './ops/session.ts';
import type { ops as sortOps } from './ops/sort.ts';
import type { ops as transferOps } from './ops/transfer.ts';

/** src/ops/의 op 전부. 실행 때는 폴더를 읽어 모으고, type은 각 파일의 ops 표에서 온다. */
type AllOps = typeof claudeOps & typeof editOps & typeof readOps & typeof seedOps & typeof sessionOps & typeof sortOps & typeof transferOps;
export type OpName = keyof AllOps;
export type OpResult<K extends OpName> = ReturnType<AllOps[K]['run']>;

const opsDir = join(dirname(fileURLToPath(import.meta.url)), 'ops');
let registry: Record<string, OpDef> | null = null;

export async function ops(): Promise<Record<string, OpDef>> {
  if (registry) return registry;
  registry = {};
  for (const f of readdirSync(opsDir).filter((n) => n.endsWith('.js')).sort()) {
    // 폴더에서 찾은 module이라 type을 알 수 없다. 각 파일의 ops는 `satisfies OpTable`로 검사되어 있다
    const mod: { ops?: Record<string, OpDef> } = await import(pathToFileURL(join(opsDir, f)).href);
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
 * op 이름을 글자 그대로 주면 그 op의 결과 type을 돌려준다(실행 때 찾는 op이므로 type 검사 밖의 약속이다).
 */
export async function call<K extends OpName>(op: K, args?: Args): Promise<OpResult<K>>;
export async function call(op: string, args?: Args): Promise<unknown>;
export async function call(op: string, args: Args = {}): Promise<unknown> {
  const def = (await ops())[op];
  if (!def) throw new KogumaError('invalid', `없는 명령입니다: ${op}`);
  const db = openBoard();
  const ctx: Ctx = { db, now: now(), host: host() };
  if (def.local) ctx.local = openLocal();
  // 일하는 중이라 남겨 둔 task 가운데 이제 멈춘 것을 하다 맒으로 바꾼다. 읽기 op(count, view)도 맞는 값을 내야 한다
  try {
    if (leftTasks(ctx).length) tx(db, true, () => settleLeft(ctx));
  } catch {}
  return tx(db, !!def.write, () => def.run(ctx, args));
}
