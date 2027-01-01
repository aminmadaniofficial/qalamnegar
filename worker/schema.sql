-- QalamNegar D1 Schema (Cloudflare SQLite)
CREATE TABLE IF NOT EXISTS samples (
  sample_id TEXT PRIMARY KEY,
  ts REAL NOT NULL,
  writer_id TEXT NOT NULL,
  writer TEXT NOT NULL,
  class_id INTEGER NOT NULL,
  class_key TEXT NOT NULL,
  pointer TEXT NOT NULL DEFAULT 'touch',
  payload_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_samples_writer ON samples(writer_id, ts);
CREATE INDEX IF NOT EXISTS idx_samples_class ON samples(class_id);
