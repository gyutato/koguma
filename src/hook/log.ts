// hook의 실패 기록. hook은 실패해도 세션을 막지 않고 아무것도 출력하지 않으므로, 원인은 여기에만 남는다(NFR-12).
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { home } from '../db.ts';
import { getOpt } from '../narrow.ts';

// 쌓이기만 하지 않게 이 크기를 넘으면 한 판만 남기고 새로 쓴다(NFR-04)
const MAX_BYTES = 512 * 1024;

export function logError(name: string | undefined, error: unknown): void {
  try {
    mkdirSync(home(), { recursive: true });
    const file = join(home(), 'hook.log');
    try { if (statSync(file).size > MAX_BYTES) renameSync(file, file + '.old'); } catch {}
    const detail = getOpt(error, 'stack') ?? String(error);
    appendFileSync(file, `${new Date().toISOString()} hook ${name ?? '?'}: ${detail}\n`);
  } catch {}
}
