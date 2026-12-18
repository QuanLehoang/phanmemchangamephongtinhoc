CREATE TABLE IF NOT EXISTS computers (
    id TEXT PRIMARY KEY NOT NULL,
    hostname TEXT NOT NULL UNIQUE,
    ip_address TEXT,
    windows_user TEXT,
    operating_system TEXT,
    cpu TEXT,
    memory_gb REAL,
    disk_gb REAL,
    room TEXT,
    status TEXT NOT NULL DEFAULT 'offline' CHECK (status IN ('online','offline')),
    last_seen TEXT,
    policy_status TEXT NOT NULL DEFAULT 'not_assigned'
        CHECK (policy_status IN ('compliant','violation','not_assigned')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_computers_room ON computers(room);
CREATE TABLE IF NOT EXISTS applications (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    publisher TEXT,
    version TEXT,
    status TEXT NOT NULL CHECK (status IN ('approved','pending','blocked','suspicious','unknown')),
    sha256 TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS activity_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor TEXT NOT NULL DEFAULT 'system',
    action TEXT NOT NULL,
    subject TEXT NOT NULL,
    result TEXT NOT NULL DEFAULT 'success',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
