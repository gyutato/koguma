// 맹점 계산(check.ts의 inspect)을 다른 thread에서 돌린다. 몇 초가 걸리므로 simulator의 화면이 멈추지 않게 한다.
import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { ops } from '../client.ts';
import { inspect } from './check.ts';
import type { Gap } from './check.ts';
import { loadSpec } from './load.ts';

const SELF = fileURLToPath(import.meta.url);

/** wait가 아니면 계산이 끝나지 않아도 process를 끝낼 수 있다. */
export function gapsInThread(wait = false): Promise<Gap[]> {
  return new Promise((resolve, reject) => {
    const w = new Worker(SELF, { workerData: SELF });
    w.once('message', (gaps: Gap[]) => { resolve(gaps); void w.terminate(); });
    w.once('error', reject);
    if (!wait) w.unref();
  });
}

if (!isMainThread && parentPort) parentPort.postMessage((await inspect(loadSpec(), await ops())).gaps);
