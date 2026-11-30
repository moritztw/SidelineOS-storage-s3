# AI-Studio-Handshake 01 — `SidelineOS-core` (Phase 2A)

> **Ziel-Repository:** `https://github.com/moritztw/SidelineOS-core` (Branch `dev`)
> **Auslöser:** Issues `#1` (Falsche Anzeige unbegrenzter Speicherquoten & fehlende Standard-Begrenzung) und `#2` (Entkopplung der übergeordneten Speicherlogik in `SidelineOS-storage` von konkreten Driver-Plugins wie `SidelineOS-storage-s3`)
> **Reihenfolge:** **Schritt 1 von 3** — zuerst im `SidelineOS-core`-Chat ausführen und mergen, danach Handshake `02` (`SidelineOS-storage`) und schließlich Handshake `03` (`SidelineOS-storage-s3` Phase 3).

---

## Copy-Paste-Prompt für den `SidelineOS-core` AI-Studio-Chat

```text
Bitte implementiere im Repository `SidelineOS-core` (Branch `dev`) die folgende rückwärtskompatible Erweiterung des Plugin-SDKs (`2.0`), des StorageBrokers und der Vereins-Speicher-Initialisierung gemäß diesem Handshake-Dokument.

Kernziele:
1. Globale Standard-Quota im Core (`core.system_settings`, Schlüssel `storage.defaults`), damit neu angelegte Vereine in `coreRepository.erstelleClub` automatisch ein echtes absolutes Speicherlimit statt `storage_quota_bytes = NULL` erhalten (Issue #1).
2. Neue privilegierte Capability `storage:driver` sowie das verbindliche Interface `StorageDriverAdapter` im SDK (`src/sdk/plugin.ts`) und Multi-Driver-Registry im `StorageBroker` / `PluginBackendHost`, damit das Basis-Plugin `SidelineOS-storage` (`storage:provider`) beliebig viele konkrete Speicher-Driver-Plugins (z. B. `SidelineOS-storage-s3` mit `driverId: 's3'`) über eine einheitliche Schnittstelle ansprechen kann (Issue #2).
3. Vollständige Rückwärtskompatibilität mit bestehenden SDK-2.0-Plugins (`storageProvider?: StorageProviderAdapter`).

Halte dich exakt an alle unten definierten Typen, Methoden, Sicherheitsregeln und Abnahmekriterien und verifiziere die Änderungen mit `npm run lint` und den Core-Tests.
```

---

## 1. Architektureller Hintergrund

Bisher kennt `SidelineOS-core` im `StorageBroker` genau einen aktiven `StorageProviderAdapter` (`activeProvider`). Dadurch musste `SidelineOS-storage-s3` sowohl die S3-spezifische Anbindung als auch die übergreifende Quota-, Verbrauchsabgleichs-, Migrations- und Cleanup-Logik tragen.

Mit der neuen Zielarchitektur gilt eine klare Schichttrennung:

```text
[Fachplugins: Video, Playbook, ...]
        │  ctx.storage (Club- & Team-Scope, 409 ReadOnly, 413 Hard-Limit)
        ▼
[SidelineOS-core: StorageBroker + core.clubs + core.system_settings('storage.defaults')]
        │  1x storage:provider (SidelineOS-storage)
        │  Nx storage:driver   (SidelineOS-storage-s3, zukünftige Driver)
        ▼
[SidelineOS-storage]  ──► orchestriert via ctx.coreAdmin.storageDrivers
        │
        ▼
[SidelineOS-storage-s3] (driverId: 's3')  ──► AWS S3 / Cloudflare R2 / MinIO / Garage
```

Der gemeinsame Vereins-Speicherpool in `core.clubs` (`storage_node_id`, `storage_quota_bytes`, `storage_used_bytes`, `storage_soft_limit_percent`) bleibt unverändert das zentrale Buchungssystem. Sobald neue Vereine eine echte Standard-Quota statt `NULL` erhalten, verschwindet die irreführende Anzeige „Unbegrenzt“ sowohl in *Übersicht & Speicher* als auch im *Videospeicher*.

---

## 2. Exakte Code-Änderungen in `SidelineOS-core`

### 2.1 Plugin-SDK erweitern (`src/sdk/plugin.ts`)

1. **`PrivilegiertePluginPermission` erweitern:**
   Füge `'storage:driver'` als neue privilegierte Capability hinzu:
   ```ts
   export type PrivilegiertePluginPermission =
     | 'storage:provider'
     | 'storage:driver'
     | 'core:org-manage'
     | 'core:storage-quota-manage'
     | 'core:storage-nodes-manage'
     | 'notifications:channel';
   ```
   *(Alle bisherigen Werte unverändert beibehalten.)*

2. **Verbindlichen `StorageDriverAdapter`-Vertrag aufnehmen (identisch zu `SidelineOS-storage-s3/src/services/driverContract.ts`):**
   ```ts
   export type StorageDriverNodeStatus = 'ACTIVE' | 'DRAINING' | 'READONLY';

   export interface StorageDriverCapabilities {
     /** Unterstützt direkte signierte Upload-/Download-URLs (z. B. S3/R2/MinIO/Garage). */
     directPresignedUrls: boolean;
     /** Unterstützt mehrteilige Uploads über Presigned Part-URLs. */
     multipartUpload: boolean;
   }

   export interface StorageDriverNodeDescriptor {
     driverId: string;
     nodeId: string;
     qualifiedNodeId: string;
     label: string;
     status: StorageDriverNodeStatus;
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

     // ---- Pflicht-Datenhandling (für alle Backends) ----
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

     // ---- Optionale Direkt-Transfer-Operationen (Presigned URLs & Multipart) ----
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

3. **`SidelineBackendPlugin` erweitern:**
   ```ts
   export interface SidelineBackendPlugin {
     manifest: PluginManifest;
     migrations?: readonly PluginMigration[];
     storageProvider?: StorageProviderAdapter;
     /** Optionaler backend-spezifischer Storage-Driver (Capability `storage:driver`). */
     storageDriver?: StorageDriverAdapter;
     handleRequest: (req: PluginBackendAnfrage, ctx: PluginBackendKontext) => Promise<PluginBackendAntwort>;
     // ... bestehende Felder beibehalten
   }
   ```

4. **`PluginCoreAdminScope` erweitern:**
   - In `storageQuota` (erfordert `core:storage-quota-manage`):
     ```ts
     export interface CoreStorageDefaultQuota {
       /** Standard-Limit für neu angelegte Vereine in Bytes (`null` = kein automatisches Limit). */
       defaultQuotaBytes: number | null;
       /** Standard-Soft-Limit in Prozent (50..99, Default 90). */
       defaultSoftLimitPercent: number;
       /** Optionaler Standard-Node für neue Vereine (z. B. `default` oder `s3:garage-eu-1`). */
       defaultNodeId?: string;
     }
     ```
     Erweitere `coreAdmin.storageQuota` um:
     ```ts
     getDefaultQuota(): Promise<CoreStorageDefaultQuota>;
     setDefaultQuota(params: CoreStorageDefaultQuota): Promise<CoreStorageDefaultQuota>;
     ```
   - Neu: `coreAdmin.storageDrivers` (nur injiziert, wenn das aufrufende Plugin die freigegebene Capability `storage:provider` besitzt):
     ```ts
     export interface RegisteredStorageDriverInfo {
       pluginId: string;
       driverId: string;
       label: string;
       capabilities: StorageDriverCapabilities;
     }

     export interface PluginCoreStorageDriversScope {
       /** Listet alle aktiv registrierten und freigegebenen Storage-Driver-Plugins. */
       listDrivers(): RegisteredStorageDriverInfo[];
       /** Gibt den Adapter eines bestimmten Drivers zurück (oder `null`). */
       getDriver(driverId: string): StorageDriverAdapter | null;
       /** Aggregiert `listNodes()` über alle registrierten Driver. */
       listAllNodes(): Promise<StorageDriverNodeDescriptor[]>;
     }
     ```
     In `PluginCoreAdminScope`:
     ```ts
     storageDrivers?: PluginCoreStorageDriversScope;
     ```

---

### 2.2 Globale Standard-Quota für neue Vereine (`src/server/db/coreRepository.ts` & System-Settings)

1. **System-Setting-Schlüssel:** `storage.defaults` in der bereits existierenden Tabelle `core.system_settings`.
   Default-Fallback, wenn der Schlüssel noch nicht existiert:
   ```ts
   export const DEFAULT_STORAGE_QUOTA_CONFIG: CoreStorageDefaultQuota = {
     defaultQuotaBytes: 25 * 1024 * 1024 * 1024, // 25 GiB
     defaultSoftLimitPercent: 90,
     defaultNodeId: 'default',
   };
   ```
   *(Optional überschreibbar über Umgebungsvariable `DEFAULT_CLUB_STORAGE_QUOTA_BYTES`, falls in Deployment-Profilen gesetzt.)*

2. **`coreRepository.holeStandardSpeicherQuota()` / `speichereStandardSpeicherQuota(config)`:**
   - Liest/schreibt `storage.defaults` per `holeSystemSetting` / `speichereSystemSetting` (parametrisiertes SQL).
   - Validierung beim Speichern:
     - `defaultQuotaBytes`: `null` oder positive Ganzzahl `>= 1048576` (1 MiB) und `<= Number.MAX_SAFE_INTEGER`.
     - `defaultSoftLimitPercent`: Ganzzahl zwischen `50` und `99`.
     - `defaultNodeId`: optional, Regex `/^[a-z0-9][a-z0-9._:-]{0,127}$/i`.

3. **`coreRepository.erstelleClub(...)` anpassen (Fix für Issue #1 an der Quelle):**
   - Wenn beim Anlegen eines neuen Vereins kein explizites `storageQuotaBytes` übergeben wurde, liest `erstelleClub` die aktuelle Standard-Konfiguration aus `holeStandardSpeicherQuota()`.
   - Setzt `storage_quota_bytes = defaults.defaultQuotaBytes`, `storage_soft_limit_percent = defaults.defaultSoftLimitPercent` und `storage_node_id = defaults.defaultNodeId ?? 'default'`.
   - Bestehende Vereine mit `storage_quota_bytes = NULL` bleiben unberührt (kein ungefragter Datenverlust), können aber über `SidelineOS-storage` bzw. `SidelineOS-storage-s3` gezielt per Bulk-Aktion auf die Standard-Quota gesetzt werden.

---

### 2.3 Multi-Driver-Registry in `StorageBroker` & `PluginBackendHost`

Betroffene Dateien:
- `src/server/gateway/storageBroker.ts`
- `src/server/plugins/backendHost.ts`
- `src/server/plugins/runtimeLoader.ts`
- `src/server/routes/systemAdmin.ts` (Capability-Freigabe im Notfall-Admin um `storage:driver` ergänzen, inkl. deutsche/englische Beschreibungstexte)

Anforderungen:

1. **Multi-Driver-Map im `StorageBroker`:**
   - Zusätzlich zu `activeProvider: { pluginId: string; adapter: StorageProviderAdapter } | null` führt `StorageBroker` eine `private drivers = new Map<string, { pluginId: string; adapter: StorageDriverAdapter }>()`.
   - Neue Methoden auf `StorageBroker`:
     - `registriereDriver(pluginId: string, adapter: StorageDriverAdapter): void`
       - Validiert `driverId` (`/^[a-z0-9][a-z0-9-]{0,31}$/`).
       - Verhindert Namenskollisionen zwischen zwei unterschiedlichen `pluginId`s (klarer Fehlerlog + Ablehnung).
     - `entferneDriverFuerPlugin(pluginId: string): void`
     - `listeDriver(): RegisteredStorageDriverInfo[]`
     - `holeDriver(driverId: string): StorageDriverAdapter | null`
     - `listeAlleDriverNodes(): Promise<StorageDriverNodeDescriptor[]>` (fängt Fehler einzelner Driver ab, damit ein defekter Driver nicht die Gesamtliste blockiert).

2. **Qualifiziertes `nodeId`-Format (`<driverId>:<nodeId>`):**
   - Bestehende Clubs haben `storage_node_id = 'default'` oder `'garage-eu-1'` (unqualifiziert).
   - Neue / migrierte Zuweisungen über `SidelineOS-storage` verwenden `<driverId>:<nodeId>` (z. B. `s3:garage-eu-1`).
   - Hilfsfunktion `parseQualifiedNodeId(rawNodeId: string): { driverId: string | null; nodeId: string }` im Core (und im `StorageBroker` / `assignClubNode`-Validator den Doppelpunkt `:` für qualifizierte Node-IDs erlauben: `/^[a-z0-9][a-z0-9._:-]{0,127}$/i`).
   - Rückwärtskompatibilität: Ist kein `storage:provider`-Plugin aktiv, bleibt das bestehende Verhalten identisch. Ist ein klassischer `storage:provider` (wie `storage-s3` v1.x) aktiv, delegiert `StorageBroker` wie bisher an `activeProvider`.

3. **Registrierung in `PluginBackendHost` (`src/server/plugins/backendHost.ts`):**
   - Beim Aktivieren/Laden eines Plugins:
     - Wenn `plugin.storageProvider` vorhanden und Capability `storage:provider` freigegeben → `storageBroker.registriereProvider(pluginId, plugin.storageProvider)`.
     - Wenn `plugin.storageDriver` vorhanden und Capability `storage:driver` freigegeben → `storageBroker.registriereDriver(pluginId, plugin.storageDriver)`.
   - Beim Deaktivieren/Deinstallieren/Entziehen von Capabilities:
     - `storageBroker.entferneDriverFuerPlugin(pluginId)` und ggf. `storageBroker.entferneProviderFuerPlugin(pluginId)`.
   - Beim Erzeugen von `ctx.coreAdmin` für Requests:
     - Wenn das aufrufende Plugin `storage:provider` freigegeben hat, injiziere `ctx.coreAdmin.storageDrivers` gebunden an den `StorageBroker`.
     - Wenn `core:storage-quota-manage` freigegeben ist, stelle `getDefaultQuota()` und `setDefaultQuota(...)` auf `ctx.coreAdmin.storageQuota` bereit.

4. **System-Admin-API prüfen (`GET /api/v2/admin/system/clubs-storage`):**
   - Sicherstellen, dass `GET /api/v2/admin/system/clubs-storage` weiterhin `quotaBytes` (inkl. `null`), `usedBytes`, `softLimitPercent`, `nodeId`, `auslastungProzent`, `softLimitErreicht`, `hardLimitErreicht` sowie optional `defaultQuota` (`storage.defaults`) zurückliefert, damit sowohl `SidelineOS-storage` als auch die Core-Übersicht konsistent arbeiten.

---

## 3. Sicherheitsanforderungen

- `storage:driver` ist eine **privilegierte Capability** und darf niemals automatisch beim Plugin-Upload aktiv werden — sie erfordert explizite Sysadmin-Freigabe im Notfall-Admin (`/admin/system/recovery`), analog zu `storage:provider`.
- `ctx.coreAdmin.storageDrivers` darf ausschließlich Plugins mit freigegebener `storage:provider`-Capability bereitgestellt werden. Fachplugins (`video`, `playbook`, ...) dürfen niemals direkten Zugriff auf `StorageDriverAdapter` erhalten; sie bleiben strikt auf den club-/team-isolierten `ctx.storage`-Scope beschränkt.
- Alle SQL-Abfragen auf `core.system_settings` und `core.clubs` bleiben 100 % parametrisiert.
- `StorageDriverNodeDescriptor` enthält ausschließlich öffentliche Metadaten (niemals Access Keys, Secret Keys, OAuth-Tokens oder lokale Credentials).

---

## 4. Abnahmekriterien & Tests

Erstelle bzw. erweitere automatisierte Tests in `SidelineOS-core` für folgende Szenarien:

1. **Standard-Quota für neue Vereine:**
   - Ein neu über `coreRepository.erstelleClub` erstellter Verein erhält automatisch `storage_quota_bytes = 25 GiB` (bzw. den in `storage.defaults` hinterlegten Wert) statt `NULL`.
   - Nach `setDefaultQuota({ defaultQuotaBytes: 10 * 1024**3, defaultSoftLimitPercent: 85 })` erhält der nächste neue Verein exakt `10 GiB` und `85 %`.
2. **Multi-Driver-Registry & Capability-Schutz:**
   - Ein Plugin mit `storageDriver` wird **nicht** im `StorageBroker` registriert, solange `storage:driver` nicht freigegeben ist.
   - Nach Freigabe von `storage:driver` erscheint der Driver in `storageBroker.listeDriver()` und über `ctx.coreAdmin.storageDrivers` für ein `storage:provider`-Plugin.
   - Zwei unterschiedliche Driver (`driverId: 's3'` und `driverId: 'mock-b'`) können parallel registriert sein und über `listAllNodes()` gemeinsam aggregiert werden.
   - Ein Fachplugin ohne `storage:provider` erhält `ctx.coreAdmin.storageDrivers === undefined`.
3. **Rückwärtskompatibilität:**
   - Ein bestehendes `storage-s3`-Plugin (nur `storageProvider` ohne `storage:driver`) funktioniert ohne Änderung weiter.
   - Qualifizierte Node-IDs (`s3:garage-eu-1`) werden in `assignClubNode` akzeptiert.
4. **Build & Lint:**
   - `npm run lint` (TypeScript-Prüfung) und vollständige Core-Testsuite laufen grün durch.
