CREATE TABLE IF NOT EXISTS screen_sessions (
    id TEXT PRIMARY KEY NOT NULL,
    computer_id TEXT NOT NULL REFERENCES computers(id) ON DELETE CASCADE,
    teacher_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mode TEXT NOT NULL CHECK (mode IN ('view','control')),
    status TEXT NOT NULL CHECK (status IN ('pending','active','denied','ended')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL,
    ended_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_screen_sessions_computer_status
    ON screen_sessions(computer_id,status,created_at);
CREATE INDEX IF NOT EXISTS idx_screen_sessions_teacher_status
    ON screen_sessions(teacher_id,status,created_at);

CREATE TABLE IF NOT EXISTS screen_tokens (
    computer_id TEXT PRIMARY KEY NOT NULL REFERENCES computers(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS screen_commands (
    id TEXT PRIMARY KEY NOT NULL,
    session_id TEXT NOT NULL REFERENCES screen_sessions(id) ON DELETE CASCADE,
    command_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    delivered_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_screen_commands_pending
    ON screen_commands(session_id,delivered_at,created_at);
