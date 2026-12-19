ALTER TABLE rooms ADD COLUMN join_code_hash TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_rooms_join_code_hash ON rooms(join_code_hash) WHERE join_code_hash IS NOT NULL;
