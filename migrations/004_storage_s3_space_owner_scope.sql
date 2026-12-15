-- SidelineOS-storage-s3 Migration 004 — SDK v3.0 Unified Space Model (owner_scope)
-- Schreibt bestehende BYO-Scopes `club:<id>` verlustfrei auf `space:<id>` um
-- (SidelineOS-Core Migration 004 übernimmt jede club.id 1:1 als space.id).
-- Hinweis: Mehrere BYO-Nodes je owner_scope sind ausdrücklich erlaubt;
-- die Eindeutigkeit liegt auf node_id bzw. (owner_scope, node_id).

UPDATE storage_nodes
   SET owner_scope = 'space:' || substring(owner_scope FROM 6)
 WHERE owner_scope LIKE 'club:%';
