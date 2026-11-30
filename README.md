# SidelineOS-storage-s3

Eigenständiges System-Plugin (`storage-s3`) für **SidelineOS-Core `>= 0.2.0`** (`@sidelineos/plugin-sdk` `2.0`).

Kapselt die gesamte S3-kompatible Speicherlogik (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`) vollständig außerhalb des Cores und deckt die Issues **`#21`**, **`#22`** und **`#24`** ab.

## Funktionsumfang

- **Multi-Provider & Multi-Node-Routing (`#22`):** Unterstützt **AWS S3**, **Cloudflare R2**, **MinIO** und **Garage** mit eigenem `Map<string, S3Client>`-Cache pro `nodeId` und sofortiger Invalidierung bei Konfigurationsänderungen.
- **Vollständiger `StorageProviderAdapter`:** `presignUpload`, `presignDownload`, Multipart-Uploads (`initiate`, `presignPart`, `complete`, `abort`), `deleteObject` (mit automatischem Fallback in die `cleanup_queue` bei transienten S3-Fehlern) und `healthCheck` (`HeadBucketCommand`).
- **Club-Quota-Administration (`#21`, Issue `#1`):** Globale Standard-Quota (`MB`/`GB` + Soft-Limit-`%`), dauerhaft sichtbares `MB`/`GB`-Eingabefeld im Quota-Editor, klare Unterscheidung zwischen unkonfigurierten Vereinen (`NULL`, Standard ausstehend) und bewusst unbegrenzten Vereinen sowie Bulk-Anwendung der Standard-Quota über `ctx.coreAdmin.storageQuota.setClubQuota(...)`.
- **Exakter Verbrauchsabgleich (`#24`):** Paginiertes `ListObjectsV2` unter `clubs/<clubId>/` mit exakter Byte-Summierung und Abgleich über `ctx.coreAdmin.storageQuota.reconcileClubUsage(...)`.
- **Verifizierte Node-Migration (`#22`):** Stream-Copy aller Objekte unter `clubs/<clubId>/` vom Quell- zum Ziel-Node mit Größen- und ETag-Verifikation, anschließender atomarer Umschaltung über `ctx.coreAdmin.storageNodes.assignClubNode(...)` und verzögerter Einplanung der Alt-Objekte in `plugin_storage_s3.cleanup_queue`.
- **Vorbereiteter `StorageDriverAdapter` (Issue `#2`):** Exportiert zusätzlich zum rückwärtskompatiblen `storageProvider` bereits den einheitlichen `storageDriver` (`driverId: 's3'`) für die Entkopplung in das Basis-Plugin `SidelineOS-storage`.
- **Sicherheit:** AES-256-GCM-Verschlüsselung (`access_key_enc`, `secret_key_enc`) über `STORAGE_ENCRYPTION_KEY` / `SESSION_SECRET` (HKDF-SHA256). Zugangsdaten werden niemals im Klartext gespeichert oder an das Frontend ausgeliefert (nur maskierter Präfix).

## Installation in SidelineOS-Core

### Option A: Automatisches Bootstrapping

```env
CORE_BOOTSTRAP_PLUGINS=https://github.com/moritztw/SidelineOS-storage-s3/releases/latest/download/storage-s3.tar.gz
```

### Option B: Manuelle Installation im Notfall-Admin

1. Release bauen und paketieren:
   ```bash
   npm install
   npm run pack:plugin
   ```
2. `build-release/storage-s3.tar.gz` unter `/admin/system/recovery` hochladen (oder Release-URL angeben).
3. Privilegierte Capabilities freigeben:
   - `storage:provider`
   - `core:storage-quota-manage`
   - `core:storage-nodes-manage`

## Entwicklung & Tests

```bash
npm install
npm run dev          # Lokale System-Admin-Workbench (Port 3000)
npm run lint         # TypeScript-Prüfung (tsc --noEmit)
npm test             # Plugin-Build + vollständige Node-Testsuite
npm run pack:plugin  # Erzeugt build-release/storage-s3.tar.gz + .sha256
```

## Datenbankschema (`plugin_storage_s3`)

Die Migrationen unter `migrations/` werden vom SidelineOS-Core beim Laden des Plugins idempotent im isolierten Schema `plugin_storage_s3` ausgeführt:

- `001_storage_s3_schema.sql`:
  - `storage_nodes` — Multi-Node-Konfigurationen mit verschlüsselten Zugangsdaten und Betriebsstatus (`ACTIVE` | `DRAINING` | `READONLY`).
  - `cleanup_queue` — Retry-Warteschlange mit exponentiellem Backoff für transiente Löschfehler und Migrations-Nachbereitung.
  - `storage_job_runs` — Protokoll der letzten Verbrauchsabgleiche, Migrationen und Cleanup-Läufe.
- `002_storage_quota_policies.sql`:
  - `storage_quota_policies` — Globale Standard-Quota (`default_quota_bytes`, `default_soft_limit_percent`).
  - `club_quota_overrides` — Explizite Markierung bewusst unbegrenzter Vereine (`explicit_unlimited`), abgegrenzt von noch unkonfigurierten Vereinen (`NULL` im Core).

## Entkopplung in `SidelineOS-storage` (AI-Studio-Handshakes)

Für die mehrstufige Entkopplung von übergeordneter Speicher-/Quota-Logik und konkreten Storage-Drivern (Issue `#2`) liegen im Ordner `docs/aistudio-handshakes/` drei eigenständige Copy-Paste-Handshakes in Ausführungsreihenfolge bereit:

1. [`docs/aistudio-handshakes/01-sidelineos-core-handshake.md`](docs/aistudio-handshakes/01-sidelineos-core-handshake.md) — Core-Erweiterung um `storage.defaults` (Standard-Quota für neue Vereine), Capability `storage:driver` und Multi-Driver-Registry im `StorageBroker`.
2. [`docs/aistudio-handshakes/02-sidelineos-storage-handshake.md`](docs/aistudio-handshakes/02-sidelineos-storage-handshake.md) — Vollständiger Blueprint zur Neuerstellung des Basis-Plugins `SidelineOS-storage` (`storage:provider`, allgemeine Datenhandling- & Driver-Orchestrierungsschicht, Quotas, Cross-Driver-Migrationen).
3. [`docs/aistudio-handshakes/03-sidelineos-storage-s3-phase3-handshake.md`](docs/aistudio-handshakes/03-sidelineos-storage-s3-phase3-handshake.md) — Abschließender Rückbau von `SidelineOS-storage-s3` (`v2.0.0`) zum reinen S3-Storage-Driver (`storage:driver`).

