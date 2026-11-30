# SidelineOS-storage-s3 (`v2.0.0`)

Reines **S3-Storage-Driver-Plugin** (`storage-s3`, `driverId: 's3'`) für **SidelineOS-Core `>= 0.2.0`** und das zentrale Basis-Plugin **`SidelineOS-storage`** (`@sidelineos/plugin-sdk` `2.0`).

Kapselt die gesamte S3-kompatible Anbindung (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`) vollständig außerhalb des Cores und stellt sie über das offizielle `StorageDriverAdapter`-Interface (`storage:driver`) bereit.

## Funktionsumfang

- **Multi-Provider & Multi-Node S3-Driver (`driverId: 's3'`):** Unterstützt **AWS S3**, **Cloudflare R2**, **MinIO** und **Garage** mit eigenem `Map<string, S3Client>`-Cache pro `nodeId` und sofortiger Invalidierung bei Konfigurationsänderungen.
- **Vollständiger `StorageDriverAdapter`:** Implementiert alle 7 Pflicht-Datenhandling-Methoden (`listNodes`, `healthCheck`, `statObject`, `listObjects`, `readObjectStream`, `writeObjectStream`, `deleteObject`) sowie alle 6 Direkt-Transfer-Operationen (`presignUpload`, `presignDownload`, Multipart-Uploads) inkl. `s3:`-Präfix-Normalisierung (`s3:<nodeId>`).
- **Sicherheit:** AES-256-GCM-Verschlüsselung (`access_key_enc`, `secret_key_enc`) über `STORAGE_ENCRYPTION_KEY` / `SESSION_SECRET` (HKDF-SHA256) sowie SSRF-Schutz gegen Cloud-Metadaten-Endpoints. Zugangsdaten verlassen niemals im Klartext den Server.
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

## Upgrade-Hinweis (`v1.x → v2.0.0`)

`v2.0.0` wechselt von der alten monolithic-Capability (`storage:provider`) auf das entkoppelte Driver-Modell (`storage:driver`):

1. **`SidelineOS-core` aktualisieren** (Branch `dev` / Release mit `storage:driver`-Unterstützung und Multi-Driver-Registry).
2. **`SidelineOS-storage` installieren** und im Notfall-Admin die Capabilities `storage:provider`, `core:storage-quota-manage` und `core:storage-nodes-manage` freigeben.
3. **`SidelineOS-storage-s3` auf `v2.0.0` aktualisieren** und im Notfall-Admin die Capability `storage:driver` freigeben. Bestehende S3-Nodes in `plugin_storage_s3.storage_nodes` bleiben vollständig erhalten; etwaige Alt-Einträge in `cleanup_queue` erscheinen bei Bedarf im Panel `/admin/system/storage-nodes` zum einmaligen Leeren.

## Entwicklung & Tests

```bash
npm install
npm run dev          # Lokale S3-Node-Workbench & Driver-Testkonsole (Port 3000)
npm run lint         # TypeScript-Prüfung (tsc --noEmit)
npm test             # Plugin-Build + vollständige Node-Testsuite
npm run pack:plugin  # Erzeugt build-release/storage-s3.tar.gz + .sha256
```

## Datenbankschema (`plugin_storage_s3`)

Die bestehenden Migrationen bleiben für eine idempotente Migrations-Historie bei Upgrades unverändert erhalten:

- `001_storage_s3_schema.sql` — `storage_nodes` (aktive S3-Node-Konfigurationen), `cleanup_queue` (Legacy-Drain aus v1.x), `storage_job_runs` (Legacy-Historie).
- `002_storage_quota_policies.sql` — Legacy-Schema aus v1.x (für nahtlose Upgrades beibehalten).
