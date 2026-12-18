CREATE TABLE IF NOT EXISTS computer_applications (
    id TEXT PRIMARY KEY NOT NULL,
    computer_id TEXT NOT NULL REFERENCES computers(id) ON DELETE CASCADE,
    name TEXT NOT NULL COLLATE NOCASE,
    version TEXT NOT NULL DEFAULT '' COLLATE NOCASE,
    publisher TEXT NOT NULL DEFAULT '' COLLATE NOCASE,
    is_installed INTEGER NOT NULL DEFAULT 1 CHECK (is_installed IN (0,1)),
    first_seen TEXT NOT NULL DEFAULT (datetime('now')),
    last_seen TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(computer_id, name, version, publisher)
);
CREATE INDEX IF NOT EXISTS idx_computer_applications_name ON computer_applications(name COLLATE NOCASE, is_installed);
CREATE INDEX IF NOT EXISTS idx_computer_applications_computer ON computer_applications(computer_id, is_installed);

CREATE TABLE IF NOT EXISTS application_requests (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    version TEXT,
    publisher TEXT,
    reason TEXT NOT NULL,
    scope_type TEXT NOT NULL CHECK (scope_type IN ('school','room','computer')),
    scope_value TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
    submitted_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    review_note TEXT,
    submitted_at TEXT NOT NULL DEFAULT (datetime('now')),
    reviewed_at TEXT,
    CHECK ((scope_type = 'school' AND scope_value IS NULL) OR (scope_type <> 'school' AND scope_value IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_application_requests_status ON application_requests(status, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_application_requests_user ON application_requests(submitted_by, submitted_at DESC);

CREATE TABLE IF NOT EXISTS application_policies (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    app_name TEXT,
    app_version TEXT,
    publisher TEXT,
    sha256 TEXT,
    effect TEXT NOT NULL CHECK (effect IN ('allow','block')),
    mode TEXT NOT NULL CHECK (mode IN ('audit','warn','block')),
    scope_type TEXT NOT NULL CHECK (scope_type IN ('school','room','computer')),
    scope_value TEXT,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
    reason TEXT,
    created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    CHECK (length(trim(name)) > 0),
    CHECK (app_name IS NOT NULL OR publisher IS NOT NULL OR sha256 IS NOT NULL),
    CHECK ((scope_type = 'school' AND scope_value IS NULL) OR (scope_type <> 'school' AND scope_value IS NOT NULL)),
    CHECK (sha256 IS NULL OR (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-fA-F]*'))
);
CREATE INDEX IF NOT EXISTS idx_application_policies_scope ON application_policies(enabled, scope_type, scope_value);
CREATE INDEX IF NOT EXISTS idx_application_policies_hash ON application_policies(sha256 COLLATE NOCASE) WHERE sha256 IS NOT NULL;

ALTER TABLE device_events ADD COLUMN acknowledged_by TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE device_events ADD COLUMN acknowledged_at TEXT;
ALTER TABLE device_events ADD COLUMN dedupe_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_device_events_dedupe ON device_events(computer_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
