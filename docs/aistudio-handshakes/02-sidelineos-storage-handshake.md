# AI-Studio-Handshake 02 — Neues Repository `SidelineOS-storage` (Phase 2B)

> **Ziel-Repository:** Neues Repository `https://github.com/moritztw/SidelineOS-storage` (Plugin-ID: `storage`)
> **Voraussetzung:** Handshake `01` (`SidelineOS-core`) ist auf `dev` umgesetzt.
> **Auslöser:** Issues `#1` und `#2` — Entkopplung der gesamten übergeordneten Speicher-, Quota-, Segmentierungs-, Abgleichs-, Migrations- und Datenhandling-Architektur in ein eigenes Basis-Plugin `SidelineOS-storage`, das über die allgemeine `StorageDriverAdapter`-Schnittstelle konkrete Driver-Plugins (wie `SidelineOS-storage-s3`) anspricht.
> **Reihenfolge:** **Schritt 2 von 3** — in einem **neuen AI-Studio-Chat** ausführen, anschließend nach GitHub spiegeln, danach Handshake `03` (`SidelineOS-storage-s3` Phase 3) ausführen.

---

## Copy-Paste-Prompt für den neuen `SidelineOS-storage` AI-Studio-Chat

```text
Erstelle bitte das eigenständige SidelineOS System-Plugin `SidelineOS-storage` (Plugin-ID `storage`, SDK `2.0`, `minCoreVersion: '0.2.0'`, Lizenz `AGPL-3.0`), sodass ich das Repository direkt nach GitHub (`moritztw/SidelineOS-storage`) spiegeln kann.

Zweck des Plugins:
`SidelineOS-storage` ist das allgemeine, backend-agnostische Basis-Speicherplugin von SidelineOS. Es registriert sich im Core als der zentrale `storage:provider` (`StorageProviderAdapter`) und stellt alle übergeordneten Speicherfunktionen bereit:
- Globale Standard-Quota-Verwaltung (MB/GB + Soft-Limit-%), Synchronisation mit `ctx.coreAdmin.storageQuota.setDefaultQuota(...)` und Bulk-Anwendung auf unkonfigurierte Vereine (`NULL`).
- Club-Quota-Verwaltung am gemeinsamen Vereins-Speicherpool mit dauerhaft sichtbarem MB/GB-Eingabefeld und klarer Unterscheidung zwischen „Unkonfiguriert (Standard ausstehend)“ und „Bewusst unbegrenzt“.
- Allgemeine Datenhandling- & Driver-Orchestrierungsschicht, die über `ctx.coreAdmin.storageDrivers` beliebige konkrete Storage-Driver-Plugins (die `StorageDriverAdapter` mit Capability `storage:driver` implementieren, wie z. B. `SidelineOS-storage-s3`) einbindet und auf ihre Daten abstrahiert.
- Exakter Verbrauchsabgleich (Reconciliation) über `driver.listObjects(...)` (backend-unabhängig).
- Verifizierte Club-Migration zwischen beliebigen Nodes — auch über verschiedene Driver hinweg (Cross-Driver-Migration) via `readObjectStream` -> `writeObjectStream` -> `statObject`-Verifikation -> atomares `assignClubNode` -> verzögerte `cleanup_queue`.
- Zentrale, driver-übergreifende Cleanup-Queue mit exponentiellem Backoff.
- Keine konkreten Storage-Driver (kein AWS SDK, kein Local-Disk-Driver, kein Google-Drive-Driver) direkt in diesem Plugin — konkrete Backends werden ausschließlich über `StorageDriverAdapter`-Plugins angebunden.

Setze alle nachfolgenden Spezifikationen vollständig um, inklusive Packaging-Skript (`storage.tar.gz` + `.sha256`), GitHub-Release-Workflow, interaktiver lokaler Preview-Workbench (Port 3000) und vollständiger `node:test`-Testsuite.
```

---

## 1. Repository-Struktur & Plugin-Manifest

### 1.1 `plugin.json` & `src/manifest.ts`

```json
{
  "id": "storage",
  "name": "Storage & Quotas",
  "version": "1.0.0",
  "sdkVersion": "2.0",
  "minCoreVersion": "0.2.0",
  "description": "Backend-agnostische Speicher-, Quota-, Migrations- und Datenhandling-Schicht für SidelineOS.",
  "author": "SidelineOS",
  "license": "AGPL-3.0",
  "icon": "database",
  "permissions": [
    "db:plugin-schema",
    "ui:system-panel",
    "storage:provider",
    "core:storage-quota-manage",
    "core:storage-nodes-manage"
  ],
  "navigation": {
    "surface": "system",
    "scopes": ["global"],
    "settingsPanels": [
      {
        "id": "storage-overview",
        "path": "/admin/system/storage-overview",
        "label": "Speicher-Übersicht & Driver",
        "labelEn": "Storage Overview & Drivers",
        "icon": "database",
        "order": 35
      },
      {
        "id": "storage-quotas",
        "path": "/admin/system/storage-quotas",
        "label": "Speicher-Quotas",
        "labelEn": "Storage Quotas",
        "icon": "gauge",
        "order": 40
      }
    ]
  },
  "assets": {
    "client": "dist/client.js",
    "css": "dist/client.css",
    "server": "dist/server.js"
  }
}
```

### 1.2 Empfohlene Dateistruktur

```text
/plugin.json
/migrations/001_storage_schema.sql
/src/manifest.ts
/src/sdk.d.ts
/src/types/storage.ts
/src/services/driverContract.ts
/src/services/driverRouter.ts
/src/services/storageOperations.ts
/src/services/validation.ts
/src/server.ts
/src/services/apiClient.ts
/src/i18n/woerterbuch.ts
/src/components/StorageOverviewPanel.tsx
/src/components/StorageQuotasPanel.tsx
/src/components/QuotaModal.tsx
/src/components/MigrationModal.tsx
/src/components/StorageSettingsPanels.tsx
/src/client.tsx
/src/styles.css
/src/index.css
/src/dev/sdkShim.ts
/src/dev/PreviewApp.tsx
/src/App.tsx
/scripts/build.mjs
/scripts/pack.mjs
/.github/workflows/release.yml
/tests/plugin.test.mjs
/README.md
/LICENSE
```

---

## 2. Datenbankschema (`migrations/001_storage_schema.sql`)

Wird vom Core idempotent im isolierten Schema `plugin_storage` ausgeführt:

```sql
-- Globale Standard-Quota-Policy (Singleton id = 1)
CREATE TABLE IF NOT EXISTS storage_quota_policies (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  default_quota_bytes BIGINT NOT NULL DEFAULT 26843545600 CHECK (default_quota_bytes > 0),
  default_soft_limit_percent INTEGER NOT NULL DEFAULT 90 CHECK (default_soft_limit_percent BETWEEN 50 AND 99),
  default_qualified_node_id TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO storage_quota_policies (id, default_quota_bytes, default_soft_limit_percent)
VALUES (1, 26843545600, 90)
ON CONFLICT (id) DO NOTHING;

-- Unterscheidung zwischen „noch nicht konfiguriert (NULL im Core)“ und „bewusst unbegrenzt“
CREATE TABLE IF NOT EXISTS club_quota_overrides (
  club_id TEXT PRIMARY KEY,
  explicit_unlimited BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Zentrale, driver-übergreifende Cleanup-Queue mit exponentiellem Backoff
CREATE TABLE IF NOT EXISTS cleanup_queue (
  id BIGSERIAL PRIMARY KEY,
  driver_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  object_key TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_storage_cleanup_queue_next_retry
  ON cleanup_queue (next_retry_at ASC);

CREATE INDEX IF NOT EXISTS idx_storage_cleanup_queue_driver_node
  ON cleanup_queue (driver_id, node_id);

-- Protokoll aller Verbrauchsabgleiche, Migrationen und Cleanup-Läufe
CREATE TABLE IF NOT EXISTS storage_job_runs (
  id BIGSERIAL PRIMARY KEY,
  job_type TEXT NOT NULL CHECK (job_type IN ('RECONCILE', 'MIGRATE', 'CLEANUP')),
  club_id TEXT,
  source_qualified_node_id TEXT,
  target_qualified_node_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('SUCCEEDED', 'FAILED')),
  objects_processed INTEGER NOT NULL DEFAULT 0,
  bytes_processed BIGINT NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_storage_job_runs_created
  ON storage_job_runs (created_at DESC);
```

---

## 3. Verbindlicher `StorageDriverAdapter`-Vertrag & Routing

`SidelineOS-storage` konsumiert registrierte Driver über `ctx.coreAdmin.storageDrivers` (aus Handshake 01). Der Vertrag ist **exakt** identisch zu `SidelineOS-core` und `SidelineOS-storage-s3`:

```ts
export interface StorageDriverCapabilities {
  directPresignedUrls: boolean;
  multipartUpload: boolean;
}

export interface StorageDriverNodeDescriptor {
  driverId: string;
  nodeId: string;
  qualifiedNodeId: string;
  label: string;
  status: 'ACTIVE' | 'DRAINING' | 'READONLY';
  isDefault: boolean;
  endpoint?: string;
  region?: string;
  bucket?: string;
}

export interface StorageDriverObjectMeta {
  key: string;
  size: number;
  etag?: string;
  contentType?: string;
  lastModified?: string;
}

export interface StorageDriverListObjectsResult {
  objects: StorageDriverObjectMeta[];
  nextCursor?: string;
  isTruncated: boolean;
}

export interface StorageDriverAdapter {
  readonly driverId: string;
  readonly label: string;
  readonly capabilities: StorageDriverCapabilities;

  listNodes(): Promise<StorageDriverNodeDescriptor[]>;
  healthCheck(nodeId?: string): Promise<{ ok: boolean; nachricht: string; latencyMs?: number }>;
  statObject(params: { nodeId: string; key: string }): Promise<StorageDriverObjectMeta | null>;
  listObjects(params: {
    nodeId: string;
    prefix: string;
    cursor?: string;
    limit?: number;
  }): Promise<StorageDriverListObjectsResult>;
  readObjectStream(params: {
    nodeId: string;
    key: string;
  }): Promise<{ body: Uint8Array; contentType?: string; size: number; etag?: string }>;
  writeObjectStream(params: {
    nodeId: string;
    key: string;
    body: Uint8Array;
    contentType?: string;
  }): Promise<{ key: string; size: number; etag?: string }>;
  deleteObject(params: { nodeId: string; key: string }): Promise<void>;

  presignUpload?(params: {
    nodeId: string;
    key: string;
    contentType?: string;
    expiresInSeconds: number;
  }): Promise<{ url: string; key: string; expiresIn: number }>;
  presignDownload?(params: {
    nodeId: string;
    key: string;
    expiresInSeconds: number;
  }): Promise<{ url: string; key: string; expiresIn: number }>;
  initiateMultipartUpload?(params: {
    nodeId: string;
    key: string;
    contentType?: string;
  }): Promise<{ uploadId: string; key: string }>;
  presignMultipartPart?(params: {
    nodeId: string;
    key: string;
    uploadId: string;
    partNumber: number;
    expiresInSeconds: number;
  }): Promise<{ url: string; key: string; partNumber: number; expiresIn: number }>;
  completeMultipartUpload?(params: {
    nodeId: string;
    key: string;
    uploadId: string;
    parts: StorageMultipartPartRef[];
  }): Promise<{ key: string; etag?: string; location?: string }>;
  abortMultipartUpload?(params: {
    nodeId: string;
    key: string;
    uploadId: string;
  }): Promise<void>;
}
```

### 3.1 `driverRouter.ts` — Adressierung & `StorageProviderAdapter`-Bridge

`SidelineOS-storage` exportiert `storageProvider: StorageProviderAdapter` (`providerId: 'storage'`) für den Core:

1. **Qualifizierte Node-Auflösung (`resolveDriverAndNode(rawNodeId)`):**
   - Format `<driverId>:<nodeId>` (z. B. `s3:garage-eu-1`) → schlägt gezielt `driver = storageDrivers.getDriver(driverId)` und `nodeId` nach.
   - Legacy / unqualifizierte `nodeId` (`'default'` oder `'garage-eu-1'`):
     - Wenn `rawNodeId === 'default'`: sucht den in `storage_quota_policies.default_qualified_node_id` gesetzten Standard-Node; falls leer, den ersten `isDefault === true`-Node über alle aktiven Driver.
     - Andernfalls durchsucht `listAllNodes()` nach eindeutigem `node.nodeId === rawNodeId`.
2. **Delegation der `StorageProviderAdapter`-Methoden:**
   - `presignUpload`, `presignDownload`, `initiateMultipartUpload`, `presignMultipartPart`, `completeMultipartUpload`, `abortMultipartUpload`:
     - Prüft `driver.capabilities` und delegiert an den jeweiligen Driver.
     - Falls ein Driver `directPresignedUrls === false` meldet (z. B. zukünftiger lokaler Filesystem-Driver), wirft der Router einen sauber typisierten Fehler `DIRECT_PRESIGN_UNSUPPORTED` (oder routet über einen optionalen signierten Proxy-Transfer-Endpunkt im Plugin — klar dokumentiert vorbereiten).
   - `deleteObject`:
     - Ruft `driver.deleteObject({ nodeId, key })` auf.
     - Fängt transiente Fehler ab und legt automatisch einen Eintrag in `plugin_storage.cleanup_queue (driver_id, node_id, object_key, last_error, next_retry_at)` an.
   - `healthCheck`:
     - Mit `nodeId`: prüft gezielten Driver-Node.
     - Ohne `nodeId`: aggregiert `healthCheck()` über alle registrierten Driver.

### 3.2 Allgemeine Datenhandling-Operationen (`src/services/storageOperations.ts`)

1. **Exakter Verbrauchsabgleich (`reconcileClubStorageUsage`):**
   - Paginiert über `driver.listObjects({ nodeId, prefix: 'clubs/<clubId>/' })` bis `isTruncated === false`.
   - Summiert `obj.size` exakt in Bytes und meldet an `ctx.coreAdmin.storageQuota.reconcileClubUsage(clubId, exactUsedBytes)`.
   - Protokolliert in `storage_job_runs`.
2. **Backend- & Driver-übergreifende Club-Migration (`migrateClubBetweenNodes`):**
   - Akzeptiert beliebige Quell- und Ziel-`qualifiedNodeId`s (sowohl innerhalb desselben Drivers als auch zwischen zwei unterschiedlichen Drivern).
   - Prüft, dass Ziel-Node existiert und `status === 'ACTIVE'` besitzt.
   - Iteriert alle Objekte unter `clubs/<clubId>/` per `sourceDriver.listObjects(...)`:
     1. `sourceDriver.readObjectStream({ nodeId: sourceNodeId, key })`
     2. `targetDriver.writeObjectStream({ nodeId: targetNodeId, key, body, contentType })`
     3. `targetDriver.statObject({ nodeId: targetNodeId, key })` → verifiziert `size` (und ETag, sofern vergleichbar)
   - Schaltet nach 100 % verifizierter Übertragung atomar via `ctx.coreAdmin.storageNodes.assignClubNode(clubId, targetQualifiedNodeId)` um.
   - Synchronisiert den Verbrauch über `reconcileClubUsage`.
   - Plant die Quellobjekte verzögert (`cleanupDelayMinutes`, Default 60) in `plugin_storage.cleanup_queue` ein.
3. **Zentrale Cleanup-Queue (`processCleanupQueue`):**
   - Verarbeitet fällige Einträge über den jeweiligen `driver = getDriver(row.driver_id)` mit `driver.deleteObject(...)`.
   - Exponentielles Backoff: `[60, 300, 900, 3600, 21600, 86400]` Sekunden.
4. **Globale Standard-Quota-Policy:**
   - `GET /quota-policy`, `PUT /quota-policy`, `POST /quota-policy/apply-defaults`.
   - Bei `PUT /quota-policy`: speichert in `plugin_storage.storage_quota_policies` **und** synchronisiert direkt mit `ctx.coreAdmin.storageQuota.setDefaultQuota(...)`, sodass neue Vereine im Core sofort das neue Standard-Limit erhalten.
   - `POST /quota-policy/apply-defaults`: wendet die Standard-Quota gezielt auf unkonfigurierte Vereine (`quotaBytes === null` und nicht in `club_quota_overrides` als `explicit_unlimited = TRUE`) an.

---

## 4. Backend-API-Endpunkte (`src/server.ts`)

Alle Routen laufen im `system`-Scope und prüfen strikt `req.scope === 'system' && ctx.user?.istSysadmin`:

- `GET /status` — Status, freigegebene Capabilities, Anzahl registrierter Driver & Nodes, fällige Cleanup-Einträge.
- `GET /drivers` — Liste aller registrierten Driver (`driverId`, `label`, `pluginId`, `capabilities`) inkl. ihrer aggregierten Nodes (`listAllNodes()`).
- `POST /drivers/:driverId/nodes/:nodeId/health` — Live-Health-Check eines konkreten Driver-Nodes.
- `GET /quota-policy` — Globale Standard-Quota-Policy + Liste der `explicitUnlimitedClubIds`.
- `PUT /quota-policy` — Speichert Standard-Quota (`defaultQuotaMiB` / `defaultQuotaGiB` / `defaultQuotaBytes`, `defaultSoftLimitPercent`, `defaultQualifiedNodeId`) + Sync an Core `setDefaultQuota`.
- `POST /quota-policy/apply-defaults` — Bulk-Anwendung auf ausgewählte/unkonfigurierte `clubIds`.
- `PUT /clubs/:clubId/quota` — Setzt `quotaBytes` (`quotaMiB` / `quotaGiB` / `quotaBytes` / `null`), `softLimitPercent` und `explicitUnlimited`.
- `POST /clubs/:clubId/reconcile` — Exakter Verbrauchsabgleich über den zuständigen Driver.
- `PUT /clubs/:clubId/node` — Direkte Zuweisung einer `qualifiedNodeId` an einen Verein.
- `POST /clubs/:clubId/migrate` — Verifizierte Migration eines Vereins auf eine Ziel-`qualifiedNodeId`.
- `GET /cleanup-queue`, `POST /cleanup-queue/process`, `DELETE /cleanup-queue/:id` — Cleanup-Queue-Verwaltung.
- `GET /jobs` — Historie der letzten Abgleiche, Migrationen und Cleanup-Läufe.

---

## 5. Frontend-Design & UI-Anforderungen

- **SidelineOS-Designsystem:** Alle `--sl-*`-Dark-Tokens aus `SidelineOS-core/src/index.css` übernehmen, Root-Scoping `.sideline-storage-root` für `dist/client.css`, Fonts `Plus Jakarta Sans` (Display), `DM Sans` (Body), `JetBrains Mono` (`tabular-nums` für alle Größen-, Prozent- und Latenzwerte). Single-Elevation-Flächen mit 1px-Rahmen, keine dekorativen Pulse-Dots, keine `window.alert`/`window.confirm` (ausschließlich Inline-Bestätigungen).
- **Panel 1 — `Speicher-Übersicht & Driver` (`/admin/system/storage-overview`):**
  - Übersicht aller registrierten Storage-Driver-Plugins (Name, `driverId`, Capabilities wie Direkt-Presign / Multipart) sowie aller verfügbaren Nodes über alle Driver hinweg mit Health-Check-Button und Standard-Node-Auswahl.
  - Hinweis, wenn noch kein `storage:driver`-Plugin installiert/freigegeben ist (z. B. Verweis auf `SidelineOS-storage-s3`).
  - Cleanup-Queue- und Job-Verlauf-Sektion (driver-übergreifend).
- **Panel 2 — `Speicher-Quotas` (`/admin/system/storage-quotas`):**
  - **Globale Standard-Quota-Leiste** ganz oben: Eingabefeld für Wert + Einheit (`MB` | `GB`), Soft-Limit-`%` und Speichern-Button (synchronisiert mit Core).
  - **Hinweisbanner bei unkonfigurierten Vereinen (`NULL`):** Zeigt Anzahl der Vereine ohne absolutes Limit und bietet Inline-bestätigte Bulk-Aktion „Standard-Quota auf X Vereine anwenden“ sowie zeilenweises „Standard setzen“.
  - **Filter-Tabs:** `Alle`, `Warnung`, `Limit erreicht`, `Kein Limit`.
  - **Klare Zustandsunterscheidung:** `Kein Limit (Standard ausstehend)` (Warnung) vs. `Unbegrenzt` (nur bei `explicitUnlimited === true`).
  - **Quota-Modal:**
    - Segmentierte Auswahl `Begrenzt (MB / GB)` vs. `Bewusst unbegrenzt`.
    - Für unkonfigurierte Vereine (`NULL`) startet das Modal direkt im Modus `Begrenzt`, vorausgefüllt mit der globalen Standard-Quota.
    - **Dauerhaft sichtbares MB/GB-Feld** mit verlustfreiem Einheiten-Umschalter (`MB` ↔ `GB`), Schnellwahl-Presets (`500 MB`, `5 GB`, `25 GB`, `50 GB`, `100 GB`, `250 GB`) und Live-Vorschau für Soft-Limit, Hard-Limit und Auslastung in `%`.
  - **Migrations-Modal:** Ziel-Node-Auswahl gruppiert nach Driver (`s3:garage-eu-1`, ...), konfigurierbares Cleanup-Delay und Verifikations-Zusammenfassung.
- **Lokale Preview-Workbench (`src/dev/PreviewApp.tsx`):**
  - Voll interaktive Vorschau auf Port 3000 mit simulierten Mock-Drivern (z. B. `s3` mit zwei Nodes + zweiter neutraler Mock-Driver für Cross-Driver-Migration-Tests) sowie Vereinen in allen Zuständen (begrenzt, Warnung, Hard-Limit, unkonfiguriert `NULL`, bewusst unbegrenzt).

---

## 6. Build, Packaging, Release & Tests

- `scripts/build.mjs`: Erzeugt `dist/server.js` (ESM, extern: `@sidelineos/plugin-sdk`, `pg`), `dist/client.js` (extern: `react`, `react-dom`, `react/jsx-runtime`, `@sidelineos/plugin-sdk`, `lucide-react`) und gescopetes `dist/client.css` (`.sideline-storage-root`).
- `scripts/pack.mjs`: Erzeugt USTAR-Archiv `build-release/storage.tar.gz` + `.sha256` + `build-release/plugin.json` inklusive `migrations/*.sql`.
- `.github/workflows/release.yml`: Baut, testet, paketiert und veröffentlicht `storage.tar.gz`, `storage.tar.gz.sha256` und `plugin.json` bei jedem Tag `v*`.
- `tests/plugin.test.mjs` (`node:test`):
  1. Manifest, Migration `001_storage_schema.sql` und gebaute Bundles validieren.
  2. Sysadmin- & Capability-Schutz (`403` ohne Sysadmin oder ohne `core:storage-quota-manage` / `core:storage-nodes-manage`).
  3. Globale Standard-Quota-Policy (`GET/PUT /quota-policy`, Core-Sync `setDefaultQuota`, `POST /quota-policy/apply-defaults` respektiert `explicitUnlimited` und bereits begrenzte Vereine).
  4. `PUT /clubs/:clubId/quota` mit `quotaMiB`, `quotaGiB`, `quotaBytes` und `explicitUnlimited`.
  5. `StorageProviderAdapter`-Routing auf registrierte `StorageDriverAdapter` (inkl. `s3:`-qualifizierten Node-IDs, `deleteObject` → `cleanup_queue`-Fallback und `processCleanupQueue`).
  6. Exakter Verbrauchsabgleich über `driver.listObjects(...)` (paginiert).
  7. Verifizierte **Cross-Driver-Migration** zwischen zwei unterschiedlichen Mock-Drivern (`driver-a:node-1` → `driver-b:node-2`) inkl. `statObject`-Verifikation, atomarem `assignClubNode` und `cleanup_queue`-Eintrag mit korrekter `driver_id`.
  8. `pack.mjs` erzeugt valides `storage.tar.gz` mit allen Assets und Migrationen.
