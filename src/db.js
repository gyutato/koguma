// 로컬 저장소. 실제 위치를 아는 코드는 이 파일뿐이다(NFR-11).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export class KogumaError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

export function home() {
  return process.env.KOGUMA_HOME || join(homedir(), 'Library', 'Application Support', 'koguma');
}
export function host() { return process.env.KOGUMA_HOST || 'mac'; }

/** 현재 시각(UTC ISO 8601). 테스트는 KOGUMA_NOW로 옮긴다. */
export function now() {
  return process.env.KOGUMA_NOW ? new Date(process.env.KOGUMA_NOW).toISOString() : new Date().toISOString();
}
export function minutesBetween(a, b) { return Math.floor((new Date(b) - new Date(a)) / 60000); }

let board = null, local = null, opened = null;

function open(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 2000; PRAGMA foreign_keys = ON;');
  return db;
}

export function openBoard() {
  if (board && opened === home()) return board;
  closeAll();
  mkdirSync(home(), { recursive: true });
  board = open(join(home(), 'board.db'));
  board.exec(readFileSync(join(here, 'schema.sql'), 'utf8'));
  opened = home();
  return board;
}

/** 이 머신에만 두는 것(cwd, transcript_path). 원본에도 export에도 넣지 않는다. */
export function openLocal() {
  openBoard();
  if (local) return local;
  local = open(join(home(), 'local.db'));
  local.exec(`CREATE TABLE IF NOT EXISTS session_local (
    session_id TEXT PRIMARY KEY, cwd TEXT, transcript_path TEXT, updated_at TEXT)`);
  return local;
}

export function closeAll() {
  for (const d of [board, local]) { try { d?.close(); } catch {} }
  board = local = opened = null;
}

/** op 하나가 transaction 하나다. 쓰기였으면 rev를 올린다. */
export function tx(db, write, fn) {
  db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try {
    const out = fn();
    if (write) db.exec("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'rev'");
    db.exec('COMMIT');
    return out;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    throw e;
  }
}

export function rev(db) {
  return Number(db.prepare("SELECT value FROM meta WHERE key = 'rev'").get().value);
}
