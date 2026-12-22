// 로컬 저장소. 실제 위치를 아는 코드는 이 파일뿐이다(NFR-11).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { text } from './narrow.ts';
import { run } from './spec/engine.ts';
import { loadSpec } from './spec/load.ts';
import type { Ctx, ErrorCode } from './types.ts';

const here = dirname(fileURLToPath(import.meta.url));

export class KogumaError extends Error {
  code: ErrorCode;
  constructor(code: ErrorCode, message: string) { super(message); this.code = code; }
}

export function home(): string {
  return process.env.KOGUMA_HOME || join(homedir(), 'Library', 'Application Support', 'koguma');
}
export function host(): string { return process.env.KOGUMA_HOST || 'mac'; }

/** 현재 시각(UTC ISO 8601). 테스트는 KOGUMA_NOW로 옮긴다. */
export function now(): string {
  return process.env.KOGUMA_NOW ? new Date(process.env.KOGUMA_NOW).toISOString() : new Date().toISOString();
}
export function minutesBetween(a: string, b: string): number { return Math.floor((new Date(b).getTime() - new Date(a).getTime()) / 60000); }

let board: DatabaseSync | null = null, local: DatabaseSync | null = null, opened: string | null = null;

function open(file: string): DatabaseSync {
  const db = new DatabaseSync(file);
  // busy_timeout이 맨 먼저다: journal_mode도 lock을 잡으므로, 다른 process가 잠근 순간에 열면 기다리지 않고 "database is locked"가 난다
  db.exec('PRAGMA busy_timeout = 2000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  return db;
}

export function openBoard(): DatabaseSync {
  if (board && opened === home()) return board;
  closeAll();
  mkdirSync(home(), { recursive: true });
  board = open(join(home(), 'board.db'));
  board.exec(readFileSync(join(here, 'schema.sql'), 'utf8'));
  opened = home();
  return board;
}

export const LOCAL_SCHEMA = `CREATE TABLE IF NOT EXISTS session_local (
    session_id TEXT PRIMARY KEY, cwd TEXT, transcript_path TEXT, updated_at TEXT)`;

/** 이 머신에만 두는 것(cwd, transcript_path). 원본에도 export에도 넣지 않는다. */
export function openLocal(): DatabaseSync {
  openBoard();
  if (local) return local;
  local = open(join(home(), 'local.db'));
  local.exec(LOCAL_SCHEMA);
  return local;
}

export function closeAll(): void {
  for (const d of [board, local]) { try { d?.close(); } catch {} }
  board = local = opened = null;
}

/** op 하나가 transaction 하나다. 쓰기였으면 rev를 올린다. ctx는 rev를 올리는 procedure에 넘긴다. */
export function tx<T>(db: DatabaseSync, write: boolean, fn: () => T, ctx: Partial<Ctx> = {}): T {
  db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try {
    const out = fn();
    if (write) run(db, ctx.spec ?? loadSpec(), 'bump_rev', {}, ctx);
    db.exec('COMMIT');
    return out;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    throw e;
  }
}

export function rev(db: DatabaseSync): number {
  return Number(text(db.prepare("SELECT value FROM meta WHERE key = 'rev'").get(), 'value'));
}
