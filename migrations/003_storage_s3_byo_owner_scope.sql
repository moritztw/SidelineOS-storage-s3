-- SidelineOS-storage-s3 Migration 003 — BYO-Storage Mandanten-Isolation (owner_scope)
-- Ergänzt `storage_nodes` um `owner_scope` ('system' | 'club:<id>' | 'user:<uuid>'),
-- sodass System-Nodes und Self-Service-BYO-Nodes sauber isoliert im selben Schema liegen.

ALTER TABLE storage_nodes
  ADD COLUMN IF NOT EXISTS owner_scope TEXT NOT NULL DEFAULT 'system';

-- Eindeutige Zuordnung je Scope und schneller Scope-Lookup
CREATE UNIQUE INDEX IF NOT EXISTS idx_storage_nodes_owner_scope_node
  ON storage_nodes (owner_scope, node_id);

CREATE INDEX IF NOT EXISTS idx_storage_nodes_owner_scope
  ON storage_nodes (owner_scope);

-- Sicherstellen, dass BYO-Nodes niemals is_default = TRUE im System-Scope tragen
DROP INDEX IF EXISTS idx_storage_nodes_default;
CREATE INDEX IF NOT EXISTS idx_storage_nodes_default
  ON storage_nodes (is_default)
  WHERE is_default = TRUE AND owner_scope = 'system';
