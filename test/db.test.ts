// 저장소 열기: 여러 process가 같은 저장소를 한꺼번에 열고, 다른 process가 잠그고 있어도 기다렸다가 연다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { closeAll, openBoard, openLocal } from '../src/db.ts';
import { fresh } from './helper.ts';

/** build된 db 모듈(테스트는 build/test/에서 돈다) */
const DB_URL = new URL('../src/db.js', import.meta.url).href;

/** 자식 process 하나를 띄워 stdout을 모은다. stdout의 첫 조각이 오면 first가 풀린다. */
function child(code: string, args: string[]) {
  const p = spawn(process.execPath, ['--input-type=module', '-e', code, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  p.stderr.on('data', (d: Buffer) => { err += String(d); });
  const first = new Promise<void>((resolve) => p.stdout.once('data', () => resolve()));
  p.stdout.on('data', (d: Buffer) => { out += String(d); });
  const done = new Promise<{ code: number | null; out: string; err: string }>((resolve) => p.once('close', (c) => resolve({ code: c, out, err })));
  return { first, done };
}

/** 저장소를 n번 열고, 쓰기 transaction 하나를 하고, 닫는다. 실패한 수를 stdout에 쓴다. */
const OPENER = `
const [url, home, n] = process.argv.slice(1);
process.env.KOGUMA_HOME = home;
const { openBoard, openLocal, closeAll, tx } = await import(url);
let fail = 0;
for (let i = 0; i < Number(n); i++) {
  try { const db = openBoard(); openLocal(); tx(db, true, () => {}); } catch (e) { fail++; process.stderr.write(e.message + '\\n'); }
  closeAll();
}
process.stdout.write(String(fail));
`;

test('여러 process가 같은 저장소를 한꺼번에 열고 닫아도 "database is locked"로 실패하지 않는다', async () => {
  const { home } = fresh();
  closeAll();
  const runs = Array.from({ length: 6 }, () => child(OPENER, [DB_URL, home, '40']).done);
  const results = await Promise.all(runs);
  for (const r of results) assert.equal(r.code, 0, r.err);
  assert.deepEqual(results.map((r) => r.out), ['0', '0', '0', '0', '0', '0'], results.map((r) => r.err).join(''));
});

/** 저장소 파일에 읽기까지 막는 lock을 잡고(마지막 연결이 닫히며 checkpoint하는 동안과 같다) "locked"를 쓴 뒤 ms 뒤에 놓는다. */
const HOLDER = `
import { DatabaseSync } from 'node:sqlite';
const [file, ms] = process.argv.slice(1);
const db = new DatabaseSync(file);
db.exec('PRAGMA locking_mode = EXCLUSIVE; CREATE TABLE IF NOT EXISTS lock_probe (x); INSERT INTO lock_probe VALUES (1)');
process.stdout.write('locked');
setTimeout(() => db.close(), Number(ms));
`;

test('다른 process가 저장소를 잠그고 있으면 열 때 곧바로 실패하지 않고 놓일 때까지 기다린다', async () => {
  const { home } = fresh();
  closeAll();
  for (const name of ['board.db', 'local.db']) {
    const h = child(HOLDER, [join(home, name), '300']);
    await h.first;
    const t0 = Date.now();
    assert.doesNotThrow(() => { openBoard(); openLocal(); }, `${name}가 잠긴 동안 연다`);
    assert.ok(Date.now() - t0 >= 200, `${name}: 놓일 때까지 기다렸다`);
    closeAll();
    assert.equal((await h.done).code, 0);
  }
});
