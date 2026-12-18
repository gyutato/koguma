// 테스트 도우미. fresh()로 빈 저장소를 만들고 call()로 op를 부른다.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeAll, openBoard, openLocal } from '../src/db.ts';
export { call } from '../src/client.ts';

/** 빈 저장소. 시각은 2026-12-16T00:00:00Z에서 시작한다. */
export function fresh(start = '2026-12-16T00:00:00Z') {
  closeAll();
  process.env.KOGUMA_HOME = mkdtempSync(join(tmpdir(), 'koguma-test-'));
  process.env.KOGUMA_HOST = 'mac';
  at(start);
  return { db: openBoard(), local: openLocal(), home: process.env.KOGUMA_HOME };
}

/** 현재 시각을 옮긴다. */
export function at(iso: string | number | Date) { process.env.KOGUMA_NOW = new Date(iso).toISOString(); }

/** 현재 시각을 분 단위로 민다. */
export function later(minutes: number) {
  at(new Date(new Date(process.env.KOGUMA_NOW ?? NaN).getTime() + minutes * 60000).toISOString());
}
