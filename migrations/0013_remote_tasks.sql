-- Remote tasks: chạy lệnh từ xa (command) và đọc thư mục (list_dir) từ máy giáo viên.
-- Agent kéo task đang chờ, thực thi, rồi báo kết quả về.
CREATE TABLE IF NOT EXISTS remote_tasks (
    id TEXT PRIMARY KEY NOT NULL,
    computer_id TEXT NOT NULL REFERENCES computers(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('command','list_dir')),
    payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','failed','denied','cancelled')),
    result TEXT,
    exit_code INTEGER,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_remote_tasks_computer ON remote_tasks(computer_id, created_at);
CREATE INDEX IF NOT EXISTS idx_remote_tasks_pending ON remote_tasks(computer_id, status);
