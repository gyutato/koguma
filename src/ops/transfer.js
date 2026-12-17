// 보드 전체를 파일로 내보내고 다시 가져온다(FR-13, docs/contract.md 5.4). 저장 위치를 옮길 수 있게 하는 것이 목적이다.
// local.db(세션의 cwd, transcript 경로)는 이 머신에만 두므로 넣지 않는다(NFR-20).
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { KogumaError } from '../db.js';

const FORMAT = 'koguma-export';
// 참조하는 쪽이 뒤에 오도록 둔다(가져올 때 이 순서로 넣는다)
const TABLES = ['project', 'epic', 'task', 'session', 'task_session', 'switch', 'focus', 'proposal', 'dump_item', 'settings'];
// 이것들이 하나라도 있으면 비어 있는 원본이 아니다
const CONTENT = ['project', 'epic', 'task', 'proposal', 'dump_item'];

const schemaVersion = (db) => db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get().value;
const countsOf = (tables) => Object.fromEntries(TABLES.map((t) => [t, (tables[t] ?? []).length]));

export const ops = {
  // 파일을 쓰고 읽으므로 부른 머신에서 돈다
  export: {
    local: true,
    run(ctx, args) {
      const tables = {};
      for (const t of TABLES) tables[t] = ctx.db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all();
      // 지운 id를 다시 쓰지 않으려면(AUTOINCREMENT) 표마다 마지막으로 쓴 id도 옮겨야 한다
      const sequence = Object.fromEntries(ctx.db.prepare('SELECT name, seq FROM sqlite_sequence').all().map((r) => [r.name, r.seq]));
      const data = { format: FORMAT, schema_version: schemaVersion(ctx.db), exported_at: ctx.now, tables, sequence };
      if (!args._?.[0]) return data;   // 파일 인자가 없으면 stdout
      const file = resolve(String(args._[0]));
      writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
      return { file, counts: countsOf(tables) };
    },
  },

  import: {
    local: true,
    write: true,
    run(ctx, args) {
      const { db } = ctx;
      if (!args._?.[0]) throw new KogumaError('invalid', '가져올 파일이 필요합니다.');
      const file = resolve(String(args._[0]));
      let data;
      try { data = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new KogumaError('invalid', `파일을 읽지 못했습니다: ${e.message}`); }
      if (data?.format !== FORMAT || typeof data.tables !== 'object') throw new KogumaError('invalid', 'koguma export 파일이 아닙니다.');
      if (String(data.schema_version) !== schemaVersion(db)) {
        throw new KogumaError('invalid', `schema 판이 다릅니다 (파일 ${data.schema_version}, 저장소 ${schemaVersion(db)}).`);
      }
      const used = CONTENT.filter((t) => db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c > 0);
      if (used.length) throw new KogumaError('conflict', `비어 있는 원본에만 가져옵니다. 이미 있는 것: ${used.join(', ')}`);

      // 빈 원본에 남은 전환 기록과 FOCUS는 보드 밖의 흔적뿐이다. 가져온 보드의 것으로 바꾼다.
      // 세션은 같은 id만 가져온 것으로 덮고, 설정은 파일에 있는 값만 덮는다
      db.exec('DELETE FROM task_session; DELETE FROM switch; DELETE FROM focus;');
      for (const t of TABLES) {
        const cols = new Set(db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name));
        for (const row of data.tables[t] ?? []) {
          const keys = Object.keys(row).filter((k) => cols.has(k));
          db.prepare(`INSERT OR REPLACE INTO ${t} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`)
            .run(...keys.map((k) => row[k]));
        }
      }
      for (const [name, seq] of Object.entries(data.sequence ?? {})) {
        if (!TABLES.includes(name)) continue;
        const cur = db.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(name)?.seq ?? 0;
        db.prepare('DELETE FROM sqlite_sequence WHERE name = ?').run(name);
        db.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(name, Math.max(cur, Number(seq)));
      }
      return { file, counts: countsOf(data.tables) };
    },
  },
};
