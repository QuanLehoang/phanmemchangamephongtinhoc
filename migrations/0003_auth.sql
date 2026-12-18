CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY NOT NULL,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin','teacher')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sessions_expiration ON sessions(expires_at);

-- Initial administrator: the supplied password is stored only as a PBKDF2-HMAC-SHA256 verifier.
INSERT OR IGNORE INTO users (id, username, password_hash, role)
VALUES ('bootstrap-admin', 'thcskl', 'pbkdf2-sha256$600000$ff4f943f7d724ed57c72bf2e77805aab$bac3eaa8ba0eac350159fed6ab574731cc0904349724235c9ad427b9e43b69b8', 'admin');
