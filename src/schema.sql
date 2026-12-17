-- koguma 원본(board.db)의 schema. 기준 문서: docs/contract.md 3절, 제안서 "데이터 구조" 탭.
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', '1'), ('rev', '0');

CREATE TABLE IF NOT EXISTS project (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, archived_at TEXT
);
CREATE TABLE IF NOT EXISTS epic (
  id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES project(id),
  title TEXT NOT NULL, done_when TEXT NOT NULL, purpose TEXT,
  status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('backlog','todo','doing','done','dropped')),
  split_done INTEGER NOT NULL DEFAULT 0, pos REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, closed_at TEXT
);
CREATE TABLE IF NOT EXISTS task (
  id INTEGER PRIMARY KEY AUTOINCREMENT, epic_id INTEGER NOT NULL REFERENCES epic(id),
  title TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'todo' CHECK (state IN ('todo','now','open','park','done','drop')),
  pos REAL NOT NULL DEFAULT 0,
  next_step TEXT, next_why TEXT, next_updated_at TEXT,
  prev_next TEXT,            -- JSON {next_step, next_why}. 틀린 연결을 고칠 때만 쓴다
  resume_when TEXT, left_at TEXT, parked_at TEXT,
  receipt TEXT,              -- P2
  created_at TEXT NOT NULL, closed_at TEXT
);
CREATE TABLE IF NOT EXISTS session (
  id TEXT PRIMARY KEY, host TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'user' CHECK (kind IN ('user','spawned','unrelated','tidy')),
  parent_session_id TEXT,
  place TEXT NOT NULL DEFAULT 'unbound' CHECK (place IN ('unbound','task','unassigned','off_board')),
  epic_id INTEGER REFERENCES epic(id), task_id INTEGER REFERENCES task(id),
  bound_by TEXT CHECK (bound_by IN ('inferred','asked','user')),
  bind_from_state TEXT,
  pending_start INTEGER NOT NULL DEFAULT 0,
  last_input_at TEXT, responding INTEGER NOT NULL DEFAULT 0, last_response_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS task_session (
  task_id INTEGER NOT NULL REFERENCES task(id), session_id TEXT NOT NULL,
  first_at TEXT NOT NULL, last_at TEXT NOT NULL,
  PRIMARY KEY (task_id, session_id)
);
CREATE TABLE IF NOT EXISTS switch (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('switch','return','start')),
  from_kind TEXT, from_epic_id INTEGER, from_task_id INTEGER, from_session_id TEXT,
  to_kind TEXT NOT NULL, to_epic_id INTEGER, to_task_id INTEGER, to_session_id TEXT,
  reason TEXT, reason_source TEXT CHECK (reason_source IN ('inferred','asked','none'))
);
CREATE TABLE IF NOT EXISTS focus (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  session_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('task','unassigned','off_board')),
  epic_id INTEGER, task_id INTEGER, since TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS proposal (
  id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('epic','task')),
  epic_id INTEGER REFERENCES epic(id),
  source TEXT NOT NULL CHECK (source IN ('off_board','unassigned','found','dump','user')),
  session_id TEXT,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','adopted','dumped','dropped')),
  adopted_ref TEXT,          -- 'e3', 't12'
  created_at TEXT NOT NULL, closed_at TEXT
);
CREATE TABLE IF NOT EXISTS dump_item (
  id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, created_at TEXT NOT NULL, last_asked_at TEXT
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('idle_gap_hours','6'), ('wait_grace_min','10'), ('park_stale_days','7'),
  ('trail_keep','50'), ('keep_days','30'), ('nudge_at','5'), ('split_nudge_at','3'),
  ('debounce_min','0'), ('lock_at', NULL), ('summary_model','haiku');

CREATE INDEX IF NOT EXISTS task_epic ON task(epic_id);
CREATE INDEX IF NOT EXISTS task_state ON task(state);
CREATE INDEX IF NOT EXISTS session_task ON session(task_id);
