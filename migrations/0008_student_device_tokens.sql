CREATE TABLE IF NOT EXISTS student_device_tokens (
    computer_id TEXT PRIMARY KEY NOT NULL REFERENCES computers(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
