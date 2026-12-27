-- Latest screen frame per active session, keyed by session id.
-- The single-process Rust server keeps this cache in memory; the stateless
-- Cloudflare Workers backend persists it in D1 instead.
CREATE TABLE IF NOT EXISTS screen_frames (
    session_id TEXT PRIMARY KEY NOT NULL REFERENCES screen_sessions(id) ON DELETE CASCADE,
    computer_id TEXT NOT NULL,
    jpeg BLOB NOT NULL,
    captured_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_screen_frames_computer ON screen_frames(computer_id);
