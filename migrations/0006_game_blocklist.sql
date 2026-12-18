CREATE TABLE IF NOT EXISTS application_control_seeds (
    id TEXT PRIMARY KEY NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
);
