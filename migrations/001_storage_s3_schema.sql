-- SidelineOS-storage-s3 — Datenbankschema `plugin_storage_s3` (SDK v2.0)
-- Deckt Issues #21 (Quotas), #22 (Multi-Node S3/R2/MinIO/Garage & Migration) und #24 (Cleanup-Queue & Verbrauchsabgleich) ab.

CREATE TABLE IF NOT EXISTS storage_nodes (
  node_id TEXT PRIMARY KEY,              -- z. B. 'default', 'garage-eu-1', 'r2-archive'
  label TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  region TEXT NOT NULL DEFAULT 'auto',
  bucket TEXT NOT NULL,
  access_key_enc TEXT NOT NULL,          -- AES-256-GCM verschlüsselt via SESSION_SECRET/KMS
  secret_key_enc TEXT NOT NULL,
  force_path_style BOOLEAN NOT NULL DEFAULT TRUE,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'ACTIVE', -- ACTIVE | DRAINING | READONLY
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cleanup_queue (
  id BIGSERIAL PRIMARY KEY,
  node_id TEXT NOT NULL,
  object_key TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_storage_nodes_default
  ON storage_nodes (is_default)
  WHERE is_default = TRUE;

CREATE INDEX IF NOT EXISTS idx_storage_nodes_status
  ON storage_nodes (status);

CREATE INDEX IF NOT EXISTS idx_cleanup_queue_next_retry
  ON cleanup_queue (next_retry_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_cleanup_queue_node_key
  ON cleanup_queue (node_id, object_key);

-- Protokoll für Verbrauchsabgleiche (#24) und Multi-Node-Migrationen (#22)
CREATE TABLE IF NOT EXISTS storage_job_runs (
  id BIGSERIAL PRIMARY KEY,
  job_type TEXT NOT NULL,                -- RECONCILE | MIGRATE | CLEANUP
  club_id TEXT,
  source_node_id TEXT,
  target_node_id TEXT,
  status TEXT NOT NULL,                  -- SUCCEEDED | FAILED
  objects_processed INTEGER NOT NULL DEFAULT 0,
  bytes_processed BIGINT NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_storage_job_runs_created
  ON storage_job_runs (created_at DESC);
