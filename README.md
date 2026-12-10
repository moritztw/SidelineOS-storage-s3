# SidelineOS-storage-s3 (`v0.3.0`)

Reines **S3-Storage-Driver-Plugin** (`storage-s3`, `driverId: 's3'`) für **SidelineOS-Core `>= 0.2.0`** und das zentrale Basis-Plugin **`SidelineOS-storage`** (`@sidelineos/plugin-sdk` `2.0`).

Kapselt die gesamte S3-kompatible Anbindung (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`) vollständig außerhalb des Cores und stellt sie über das offizielle `StorageDriverAdapter`-Interface (`storage:driver`) inklusive **BYO-Self-Service** bereit.

## Funktionsumfang

- **Multi-Provider & Multi-Node S3-Driver (`driverId: 's3'`):** Unterstützt **AWS S3**, **Cloudflare R2**, **MinIO** und **Garage** mit eigenem `Map<string, S3Client>`-Cache pro `nodeId` und sofortiger Invalidierung bei Konfigurationsänderungen.
- **Vollständiger `StorageDriverAdapter`:** Implementiert alle Pflicht-Datenhandling-Methoden (`listNodes`, `healthCheck`, `statObject`, `listObjects`, `readObjectStream`, `writeObjectStream`, `deleteObject`) sowie alle Direkt-Transfer-Operationen (`presignUpload`, `presignDownload`, Multipart-Uploads) inkl. `s3:`-Präfix-Normalisierung (`s3:<nodeId>`).
- **BYO-Storage Self-Service (`supportsSelfService: true`):**
  - Stellt ein deklaratives `configSchema` für den Self-Service-Assistenten in `SidelineOS-storage` bereit (`endpoint`, `region`, `bucket`, `accessKeyId`, `secretAccessKey`, `forcePathStyle`).
  - `testScopedNodeConfig`: Prüft `HeadBucket`, `ListObjectsV2 (MaxKeys=1)` sowie einen Schreib-/Lese-/Lösch-Probe-Zyklus unter `clubs/<id>/.sidelineos-probe-*` bzw. `users/<uuid>/.sidelineos-probe-*` inkl. garantiertem Aufräumen.
  - `upsertScopedNode` & `deleteScopedNode`: Isoliert mandanten- und benutzereigene Nodes streng über `owner_scope` (`system`, `club:<id>`, `user:<uuid>`), vergibt automatisch kollisionsfreie IDs (`byo-<12-hex>`) und verhindert Fremdzugriffe sowie Sysadmin-Mutationen (`403`).
  - **Admin-Ansicht:** Im Panel `/admin/system/storage-nodes` werden System-Nodes regulär verwaltet und mandanteneigene BYO-Nodes getrennt als reine Leseansicht angezeigt.
- **Sicherheit:** AES-256-GCM-Verschlüsselung (`access_key_enc`, `secret_key_enc`) über `STORAGE_ENCRYPTION_KEY` / `SESSION_SECRET` (HKDF-SHA256) sowie strenger **DNS-SSRF-Schutz** für BYO-Endpoints (HTTPS-Pflicht; blockiert Loopback, RFC-1918, Link-Local/Cloud-Metadaten, CGNAT und IPv6-ULA auch nach DNS-Auflösung). Für lokale Dev-Umgebungen existiert optional `ALLOW_INSECURE_BYO_ENDPOINTS=true`.
- **Klare Zuständigkeitstrennung:** Vereins-Quotas, Standard-Limits, Verbrauchsabgleiche, Cross-Driver-Migrationen und zentrale Cleanup-Retries liegen im Basis-Plugin **`SidelineOS-storage`** (`/admin/system/storage-quotas`). Eventuelle Alt-Einträge aus `v1.x` in `plugin_storage_s3.cleanup_queue` können im Panel kontrolliert geleert werden.

## Installation in SidelineOS-Core

### Option A: Automatisches Bootstrapping (zusammen mit `SidelineOS-storage`)

```env
CORE_BOOTSTRAP_PLUGINS=https://github.com/moritztw/SidelineOS-storage/releases/latest/download/storage.tar.gz,https://github.com/moritztw/SidelineOS-storage-s3/releases/latest/download/storage-s3.tar.gz
```

### Option B: Manuelle Installation im Notfall-Admin

1. Release bauen und paketieren:
   ```bash
   npm install
   npm run pack:plugin
   ```
2. `build-release/storage-s3.tar.gz` unter `/admin/system/recovery` hochladen (oder Release-URL angeben).
3. Privilegierte Capability freigeben:
   - `storage:driver`

## Upgrade-Hinweis (`v0.2.x / v2.0.0 → v0.3.0`)

1. **`SidelineOS-core` aktualisieren** (mit SDK-v2.0-Erweiterung für BYO-Storage `supportsSelfService`, `configSchema`, `ownerScope` und `testScopedNodeConfig` / `upsertScopedNode` / `deleteScopedNode`).
2. **`SidelineOS-storage-s3` auf `v0.3.0` aktualisieren:** Die neue Migration `003_storage_s3_byo_owner_scope.sql` erweitert `plugin_storage_s3.storage_nodes` abwärtskompatibel um `owner_scope TEXT NOT NULL DEFAULT 'system'`. Alle bestehenden System-Nodes bleiben unverändert erhalten.

## Entwicklung & Tests

```bash
npm install
npm run dev          # Lokale S3-Node-Workbench & Driver-Testkonsole (Port 3000)
npm run lint         # TypeScript-Prüfung (tsc --noEmit)
npm test             # Plugin-Build + vollständige Node-Testsuite
npm run pack:plugin  # Erzeugt build-release/storage-s3.tar.gz + .sha256
```

## Datenbankschema (`plugin_storage_s3`)

- `001_storage_s3_schema.sql` — `storage_nodes` (S3-Node-Konfigurationen), `cleanup_queue` (Legacy-Drain aus v1.x), `storage_job_runs` (Legacy-Historie).
- `002_storage_quota_policies.sql` — Legacy-Schema aus v1.x (für nahtlose Upgrades beibehalten).
- `003_storage_s3_byo_owner_scope.sql` — Ergänzt `owner_scope` (`system` | `club:<id>` | `user:<uuid>`), Scoped-Indizes und System-gebundenen `is_default`-Index für BYO-Self-Service.
