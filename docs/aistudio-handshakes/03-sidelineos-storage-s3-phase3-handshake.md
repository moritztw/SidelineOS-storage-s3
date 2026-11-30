# AI-Studio-Handshake 03 — `SidelineOS-storage-s3` Phase 3 (Rückbau zum reinen S3-Driver)

> **Ziel-Repository:** `https://github.com/moritztw/SidelineOS-storage-s3` (dieses Repository)
> **Voraussetzung:**
> 1. Handshake `01` (`SidelineOS-core`) ist gemergt (`storage:driver`-Capability & `StorageDriverAdapter` sind im Core aktiv).
> 2. Handshake `02` (`SidelineOS-storage`) ist veröffentlicht und in SidelineOS als zentrales `storage:provider`-Plugin installiert.
> **Reihenfolge:** **Schritt 3 von 3** — erst ausführen, nachdem `SidelineOS-core` und `SidelineOS-storage` produktiv bzw. auf `dev` zusammenlaufen.

---

## Copy-Paste-Prompt für den `SidelineOS-storage-s3` AI-Studio-Chat (Phase 3)

```text
Handshake 01 (`SidelineOS-core`) und Handshake 02 (`SidelineOS-storage`) sind nun umgesetzt. Bitte führe jetzt Phase 3 im Repository `SidelineOS-storage-s3` aus und baue das Plugin gemäß `docs/aistudio-handshakes/03-sidelineos-storage-s3-phase3-handshake.md` sauber zu einem reinen S3-Storage-Driver (`v2.0.0`) zurück:

1. `plugin.json` / `src/manifest.ts`: Version auf `2.0.0` anheben, Permissions auf `['db:plugin-schema', 'ui:system-panel', 'storage:driver']` reduzieren und das redundante Settings-Panel `/admin/system/storage-quotas` entfernen (Quotas, Reconciliation & Migrationen liegen nun zentral in `SidelineOS-storage`).
2. `src/server.ts`: Nur noch `storageDriver: StorageDriverAdapter` (`driverId: 's3'`) exportieren; `storageProvider`, Quota-Policy-, Club-Quota-, Reconcile- und Migrations-Endpunkte entfernen. Einen kontrollierten Drain-Endpunkt für etwaige Rest-Einträge in der Legacy-Tabelle `plugin_storage_s3.cleanup_queue` beibehalten.
3. Frontend & Preview: `StorageQuotasPanel`, `QuotaModal` und `MigrationModal` entfernen; im verbleibenden Panel `S3-Storage-Nodes` (`/admin/system/storage-nodes`) einen klaren Hinweis-Link auf die zentrale Quota- & Migrationsverwaltung in `SidelineOS-storage` anzeigen.
4. `src/sdk.d.ts`: Den nun offiziellen `StorageDriverAdapter`-Typ aus `@sidelineos/plugin-sdk` verwenden und Tests, Build & Packaging (`storage-s3.tar.gz`) vollständig aktualisieren.
```

---

## 1. Zielbild nach Phase 3

Nach Abschluss von Phase 3 ist `SidelineOS-storage-s3` ein schlankes, klar fokussiertes Driver-Plugin ohne funktionale Überschneidungen mit `SidelineOS-storage`:

- **Verantwortung von `SidelineOS-storage-s3`:**
  - Verwaltung aller S3-kompatiblen Storage-Nodes (AWS S3, Cloudflare R2, MinIO, Garage) in `plugin_storage_s3.storage_nodes`.
  - AES-256-GCM-Verschlüsselung (`HKDF-SHA256`) der S3-Zugangsdaten + Maskierung im Frontend + SSRF-Schutz für Endpoints.
  - `Map<string, S3Client>`-Cache pro `nodeId` mit sofortiger Invalidierung bei Konfigurationsänderungen.
  - Implementierung von `storageDriver: StorageDriverAdapter` (`driverId: 's3'`, `capabilities: { directPresignedUrls: true, multipartUpload: true }`) inklusive aller Pflicht-Datenhandling-Methoden (`listNodes`, `healthCheck`, `statObject`, `listObjects`, `readObjectStream`, `writeObjectStream`, `deleteObject`) und optionalen Direkt-Transfer-Methoden (`presignUpload`, `presignDownload`, Multipart).
  - System-Settings-Panel `/admin/system/storage-nodes` für Node-CRUD, Provider-Presets, Live-Health-Check (`HeadBucket`) und optionales Leeren verbliebener Legacy-Cleanup-Einträge.

- **Verantwortung von `SidelineOS-storage` (nicht mehr in `storage-s3`):**
  - Globale Standard-Quota-Policy & Core-Sync.
  - Club-Quota-Verwaltung (MB/GB-Editor, Unkonfiguriert vs. Bewusst unbegrenzt).
  - Exakter Verbrauchsabgleich (Reconciliation).
  - Node- und Cross-Driver-Migrationen.
  - Zentrale Cleanup-Queue & Job-Historie.

---

## 2. Konkrete Umbau-Checkliste

### 2.1 Manifest & Version (`plugin.json`, `src/manifest.ts`, `package.json`)
- Version auf **`2.0.0`** anheben (Breaking Change wegen Capability-Wechsel `storage:provider` → `storage:driver`).
- `permissions` reduzieren auf:
  ```json
  ["db:plugin-schema", "ui:system-panel", "storage:driver"]
  ```
- `navigation.settingsPanels` reduzieren auf genau ein Panel:
  - `id: 'storage-nodes'`, `path: '/admin/system/storage-nodes'`, `label: 'S3-Storage-Nodes'`, `labelEn: 'S3 Storage Nodes'`.

### 2.2 Datenbank-Kompatibilität (`migrations/`)
- **Wichtig:** Bestehende Migrationen `001_storage_s3_schema.sql` und `002_storage_quota_policies.sql` **nicht löschen oder umschreiben**, da Bestandsinstallationen diese bereits ausgeführt haben (idempotente Migrations-Historie).
- Kein `DROP TABLE` auf `cleanup_queue` ausführen, bevor alle Alt-Einträge aus v1.x abgearbeitet sind.
- Optional eine additive `003_storage_s3_driver_cleanup.sql` erst in einer späteren Version ergänzen, falls Legacy-Tabellen archiviert werden sollen.

### 2.3 Backend (`src/server.ts`, `src/services/`)
- `createStorageS3BackendPlugin()` exportiert `storageDriver` (`driverId: 's3'`) und **kein** `storageProvider` mehr.
- Verbleibende HTTP-Routen unter `/api/v2/plugins/storage-s3/system`:
  - `GET /status` (zeigt `driverId: 's3'`, `storage:driver`-Capability-Status, Node-Zähler, ggf. verbleibende Legacy-Cleanup-Anzahl)
  - `GET /nodes`, `POST /nodes`, `PUT /nodes/:nodeId`, `DELETE /nodes/:nodeId`
  - `POST /nodes/:nodeId/health`, `POST /nodes/:nodeId/default`
  - `GET /cleanup-queue`, `POST /cleanup-queue/process`, `DELETE /cleanup-queue/:id` *(nur zum Abarbeiten von Rest-Einträgen aus v1.x; UI blendet Sektion automatisch aus, sobald `count === 0`)*
- Entfernen:
  - `/quota-policy`, `/quota-policy/apply-defaults`
  - `/clubs/:clubId/quota`, `/clubs/:clubId/reconcile`, `/clubs/:clubId/node`, `/clubs/:clubId/migrate`
  - `/jobs`
  - Unbenutzte Quota-/Reconcile-/Migrate-Funktionen in `src/services/storageOperations.ts`.
- `src/services/s3Driver.ts`:
  - Importiert `StorageDriverAdapter` direkt aus `@sidelineos/plugin-sdk` (und löst das lokale Übergangs-Interface `src/services/driverContract.ts` ab oder re-exportiert es aus dem SDK).
  - Beibehaltung der vollständigen Abdeckung aller 7 Pflicht- und 6 optionalen Direkt-Transfer-Methoden inkl. `s3:`-Präfix-Normalisierung.

### 2.4 Frontend (`src/components/`, `src/client.tsx`, `src/dev/PreviewApp.tsx`)
- Entfernen: `StorageQuotasPanel.tsx`, `QuotaModal.tsx`, `MigrationModal.tsx` sowie die zugehörigen API-Client-Methoden.
- In `StorageNodesPanel.tsx`:
  - Kompakte Info-Leiste am Seitenende oder Header-Hinweis: Quotas, Verbrauchsabgleiche und Vereins-Migrationen werden über das Basis-Plugin **Storage & Quotas** (`/admin/system/storage-quotas`) gesteuert.
  - Legacy-Cleanup-Sektion nur anzeigen, wenn noch Alt-Einträge (`entries.length > 0`) vorhanden sind.
- `PreviewApp.tsx` auf die S3-Node-Verwaltung + Live-Driver-Testkonsole (`healthCheck`, `listNodes`) verschlanken.

### 2.5 Tests & Upgrade-Dokumentation
- `tests/plugin.test.mjs` aktualisieren:
  - Prüft Manifest `v2.0.0` mit exakt den 3 Permissions (`db:plugin-schema`, `ui:system-panel`, `storage:driver`) und 1 Settings-Panel.
  - Prüft, dass `backend.storageDriver.driverId === 's3'` exportiert wird und `backend.storageProvider === undefined`.
  - Testet Node-CRUD, AES-256-GCM-Verschlüsselung, SSRF-Schutz, S3Client-Cache-Invalidierung und alle `StorageDriverAdapter`-Methoden (`listNodes`, `healthCheck`, `listObjects`, `statObject`, `writeObjectStream`, `readObjectStream`, `deleteObject`, Presign & Multipart).
  - Testet Packaging (`storage-s3.tar.gz` + `.sha256`).
- `README.md` mit kurzem Upgrade-Hinweis `v1.x → v2.0.0` aktualisieren:
  1. `SidelineOS-core` aktualisieren.
  2. `SidelineOS-storage` installieren und `storage:provider`, `core:storage-quota-manage`, `core:storage-nodes-manage` freigeben.
  3. `SidelineOS-storage-s3` auf `v2.0.0` aktualisieren und `storage:driver` im Notfall-Admin freigeben.
