CREATE TABLE IF NOT EXISTS agent_tokens (
    computer_id TEXT PRIMARY KEY NOT NULL REFERENCES computers(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS download_requests (
    id TEXT PRIMARY KEY NOT NULL,
    computer_id TEXT NOT NULL REFERENCES computers(id) ON DELETE CASCADE,
    file_name TEXT NOT NULL,
    original_path TEXT NOT NULL,
    quarantine_path TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    detected_at TEXT NOT NULL,
    scan_status TEXT NOT NULL CHECK (scan_status IN ('clean','threat','unavailable','error')),
    scan_detail TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
    reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    reviewed_at TEXT,
    decision_applied_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_download_requests_status ON download_requests(status, detected_at DESC);
CREATE INDEX IF NOT EXISTS idx_download_requests_computer ON download_requests(computer_id, detected_at DESC);

CREATE TABLE IF NOT EXISTS device_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    computer_id TEXT NOT NULL REFERENCES computers(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL,
    severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info','warning','critical')),
    summary TEXT NOT NULL,
    details TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_device_events_created ON device_events(created_at DESC);
