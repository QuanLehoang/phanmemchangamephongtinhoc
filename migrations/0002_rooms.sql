CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO rooms (id, name)
SELECT lower(hex(randomblob(16))), trim(room)
FROM computers
WHERE room IS NOT NULL AND trim(room) <> '';

CREATE INDEX IF NOT EXISTS idx_computers_room_name ON computers(room);
