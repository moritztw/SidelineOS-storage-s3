-- SidelineOS-storage-s3 — Migration 002: Globale Standard-Quota & Explizite Unbegrenzt-Markierung (Issue #1)
-- Trennt sauber zwischen „im Core noch unkonfiguriert (NULL)“ und „bewusst unbegrenzt“.

CREATE TABLE IF NOT EXISTS storage_quota_policies (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  default_quota_bytes BIGINT NOT NULL DEFAULT 26843545600 CHECK (default_quota_bytes > 0), -- Standard: 25 GiB
  default_soft_limit_percent INTEGER NOT NULL DEFAULT 90
    CHECK (default_soft_limit_percent >= 50 AND default_soft_limit_percent <= 99),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO storage_quota_policies (id, default_quota_bytes, default_soft_limit_percent)
VALUES (1, 26843545600, 90)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS club_quota_overrides (
  club_id TEXT PRIMARY KEY,
  explicit_unlimited BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
