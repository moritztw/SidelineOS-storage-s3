---
title: "Entwicklung"
description: "Lokales Setup, Architektur, Datenbankschema, StorageDriverAdapter-Vertrag und Build/Test-Ablauf für SidelineOS-storage-s3."
section: entwicklung
order: 40
pluginId: "storage-s3"
category: "core"
audience:
  - developer
---

# Entwicklung – `SidelineOS-storage-s3`

## Lokales Setup

```bash
npm install
npm run dev          # Lokale S3-Node-Workbench & Driver-Testkonsole auf Port 3000
npm run lint         # TypeScript-Prüfung (tsc --noEmit)
npm test             # Plugin-Build + vollständige hermetic Node-Testsuite
npm run pack:plugin  # Erzeugt build-release/storage-s3.tar.gz + .sha256
```

Die lokale Vorschau (`src/dev/PreviewApp.tsx`) startet eine In-Memory-Mock-Umgebung mit Beispiel-System-Nodes, Multi-Pool-BYO-Nodes (`space:space-eagles`, `user:usr-coach-01`) sowie einer `StorageDriverAdapter`-Testkonsole.

## Architektur & Modulstruktur

```text
migrations/
  001_storage_s3_schema.sql              # Basisschema: storage_nodes, cleanup_queue, storage_job_runs
  002_storage_quota_policies.sql         # Legacy-Schema (für idempotente Upgrades beibehalten)
  003_storage_s3_byo_owner_scope.sql     # Ergänzt owner_scope & Scoped-Indizes
  004_storage_s3_space_owner_scope.sql   # SDK v3.0: migriert club:<id> -> space:<id>
src/
  manifest.ts                            # Lädt plugin.json (SDK 3.0, catalogCategory: "core")
  server.ts                              # Backend-Plugin: storageDriver + System-Admin-REST-API
  client.tsx                             # Client-Plugin: SettingsPanel (storage-nodes)
  services/
    s3Driver.ts                          # StorageDriverAdapter (driverId: 's3') + BYO Self-Service
    s3Provider.ts                        # S3Client-Cache (Map<nodeId>), Entschlüsselung & Health-Check
    storageOperations.ts                 # CRUD für System-Nodes + Legacy-Cleanup-Drain
    ssrfGuard.ts                         # DNS-SSRF-Guard für BYO-Endpoints (node:dns/promises + node:net)
    crypto.ts                            # AES-256-GCM + HKDF-SHA256 Secret-Verwaltung
    validation.ts                        # Eingabe-, Key- & ownerScope-Validierung (space:* / user:*)
  components/
    StorageSettingsPanels.tsx            # Scoped Wrapper (.sideline-storage-s3-root)
    StorageNodesPanel.tsx                # System-Node-Tabelle + Read-Only BYO-Übersicht
    NodeFormModal.tsx                    # System-Node-Formular mit Provider-Presets
```

## Datenbankschema (`plugin_storage_s3`)

Die zentrale Tabelle `plugin_storage_s3.storage_nodes` speichert System- und BYO-Nodes gemeinsam, strikt getrennt über `owner_scope`:

| Spalte | Typ | Beschreibung |
|---|---|---|
| `node_id` | `TEXT PRIMARY KEY` | Global eindeutige Node-ID (System z. B. `garage-eu-1`, BYO automatisch `byo-<12-hex>`) |
| `owner_scope` | `TEXT NOT NULL DEFAULT 'system'` | `'system'`, `'space:<spaceId>'` oder `'user:<userUuid>'` |
| `label` | `TEXT NOT NULL` | Anzeigename |
| `endpoint` | `TEXT NOT NULL` | S3-Endpoint-URL |
| `region` | `TEXT NOT NULL` | S3-Region (Standard `'auto'`) |
| `bucket` | `TEXT NOT NULL` | Ziel-Bucket |
| `access_key_enc` | `TEXT NOT NULL` | AES-256-GCM Chiffretext (`v1:...`) |
| `secret_key_enc` | `TEXT NOT NULL` | AES-256-GCM Chiffretext (`v1:...`) |
| `force_path_style` | `BOOLEAN NOT NULL` | Path-Style-Routing |
| `is_default` | `BOOLEAN NOT NULL` | Nur im Scope `'system'` zulässig (partieller Index) |
| `status` | `TEXT NOT NULL` | `'ACTIVE' \| 'DRAINING' \| 'READONLY'` |

Ein `owner_scope` besitzt bewusst **keinen** alleinigen `UNIQUE`-Constraint, sodass Spaces und Benutzer beliebig viele BYO-Pools anlegen können.

## Schnittstellen

### Ausgehender `StorageDriverAdapter` (`driverId: "s3"`)
- **Metadaten:** `capabilities: { directPresignedUrls: true, multipartUpload: true }`, `supportsSelfService: true`, deklaratives `configSchema` (`endpoint`, `region`, `bucket`, `accessKeyId`, `secretAccessKey` mit `secret: true`, `forcePathStyle`).
- **Basis- & Direkt-Transfer-Methoden:** `listNodes`, `healthCheck`, `statObject`, `listObjects`, `readObjectStream`, `writeObjectStream`, `deleteObject`, `presignUpload`, `presignDownload`, `initiateMultipartUpload`, `presignMultipartPart`, `completeMultipartUpload`, `abortMultipartUpload`. Alle akzeptieren sowohl bare `nodeId` als auch `s3:<nodeId>`.
- **Self-Service BYO-Methoden:**
  - `testScopedNodeConfig({ ownerScope, config })`: DNS-SSRF-Guard + `HeadBucket` + `ListObjectsV2 (MaxKeys=1)` + `PutObject` / `HeadObject` / `DeleteObject` unter `spaces/<spaceId>/.sidelineos-probe-*` bzw. `users/<userUuid>/.sidelineos-probe-*` mit `finally`-Cleanup und Secret-Redaction.
  - `upsertScopedNode({ ownerScope, nodeId?, label, config })`: Akzeptiert ausschließlich `space:<id>` und `user:<uuid>` (`club:<id>` wird mit `400 INVALID_OWNER_SCOPE` abgelehnt), generiert bei Neuanlage `byo-<12-hex>`, prüft Scope-Eigentümerschaft (`403 BYO_NODE_SCOPE_MISMATCH`), erhält bestehende verschlüsselte Secrets bei Updates ohne Credential-Wechsel und invalidiert den `S3Client`-Cache.
  - `deleteScopedNode({ ownerScope, nodeId })`: Prüft Scope-Eigentümerschaft (`403`/`404`), entfernt die Zeile und invalidiert den Cache.

### System-Admin-Endpunkte (`/api/v3/plugins/storage-s3/system/*`)
Alle Routen erfordern `req.scope === 'system'` und `ctx.user.istSysadmin === true`:

| Methode | Pfad | Beschreibung |
|---|---|---|
| `GET` | `/status` | Driver-Status, Capability-Check, System- & BYO-Node-Zähler (`byoTotal`, `byoSpace`, `byoUser`) |
| `GET` | `/nodes` | Listet System- und BYO-Nodes (Zugangsdaten maskiert) |
| `POST` | `/nodes` | Legt neuen System-Node verschlüsselt an |
| `PUT` / `PATCH` | `/nodes/:nodeId` | Aktualisiert System-Node (`403` auf BYO-Nodes) |
| `POST` | `/nodes/:nodeId/default` | Setzt System-Standard-Node (`403` auf BYO-Nodes) |
| `POST` | `/nodes/:nodeId/health` | Führt `HeadBucket`-Prüfung aus |
| `DELETE` | `/nodes/:nodeId` | Entfernt System-Node (`403` auf BYO-Nodes) |
| `GET` / `POST` / `DELETE` | `/cleanup-queue*` | Kontrolliertes Leeren von v1.x-Altbeständen |

## Build, Tests & Release

- **Plugin-Bundle:** `scripts/build.mjs` erstellt `dist/client.js`, `dist/client.css` (isoliert unter `.sideline-storage-s3-root`) und `dist/server.js`.
- **Tests:** `tests/plugin.test.mjs` testet hermetic per `node:test` alle Driver-Methoden, AES-256-GCM-Verschlüsselung, DNS-SSRF-Guard, Probe-Cleanup, Multi-Pool pro Scope, Scope-Isolation, Sysadmin-Schutz, Migrationen und das USTAR-Packaging.
- **Release- & Docs-Workflows:** `.github/workflows/release.yml` baut und veröffentlicht `storage-s3.tar.gz` + `.sha256`; `.github/workflows/sync-docs.yml` spiegelt `docs/` und `README.md` automatisch nach `moritztw/SidelineOS/content/storage-s3/`.
