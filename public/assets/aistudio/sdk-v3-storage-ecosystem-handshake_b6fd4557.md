# Architektur-Handshake: Storage-Ökosystem für SDK v3.0 (Multi-Pool & 2-Ebenen-Migration)

> **Absender:** `SidelineOS-storage` (`v0.3.0`, `@sidelineos/plugin-sdk` v3.0)  
> **Empfänger:** `SidelineOS-storage-s3`, `SidelineOS-core` (SDK v3.x) und Fach-Plugins (`video`, `playbook`, `pdfme`, …)  
> **Status:** Bereit zur Umsetzung in Driver- und Core-Repositories

---

## Teil A – Handshake an `SidelineOS-storage-s3` (Migration auf v0.3.0 / SDK v3.0)

`SidelineOS-storage` v0.3.0 arbeitet vollständig auf dem **Unified Space Model** (`space:<spaceId>` und `user:<userUuid>`) sowie dem kanonischen Pfadpräfix `spaces/<spaceId>/` (Clean Cut ohne `clubs/`-Legacy). Damit `SidelineOS-storage-s3` nahtlos als Driver angebunden bleibt, sind folgende Anpassungen erforderlich:

### 1. Manifest (`plugin.json`) & Paketmetadaten
- `version`: `"0.3.0"`
- `sdkVersion`: `"3.0"`
- `minCoreVersion`: `"0.3.0"`
- `catalogCategory`: `"core"`
- `navigation.surface`: `"system"` (System-Admin-Konfiguration)
- `navigation.scopes`: `["global"]`
- `permissions`: weiterhin `["storage:driver", "db:plugin-schema", "ui:system-panel"]`

### 2. `ownerScope`-Umstellung (`club:<id>` → `space:<id>`)
- **Validierung in `upsertScopedNode` / `deleteScopedNode`:**
  - Erlaubte Werte für `StorageNodeOwnerScope`: `'system' | 'user:<uuid>' | 'space:<spaceId>'`.
  - `club:<id>` wird nicht mehr gesendet und soll nicht mehr akzeptiert werden.
- **SQL-Migration im Schema `plugin_storage_s3`:**
  ```sql
  UPDATE s3_nodes
     SET owner_scope = 'space:' || substring(owner_scope FROM 6)
   WHERE owner_scope LIKE 'club:%';
  ```
- **Mehrere BYO-Nodes pro Scope zulassen:**
  - Ein `owner_scope` (z. B. `space:space-123` oder `user:<uuid>`) darf **beliebig viele** eigene BYO-Nodes anlegen (z. B. Hot-R2 + Hetzner-Archiv). Es darf kein `UNIQUE`-Constraint ausschließlich auf `owner_scope` existieren – eindeutig ist die Kombination `(driver_id, node_id)`.
- **Löschverhalten (`deleteScopedNode`):**
  - `SidelineOS-storage` prüft bereits vor dem Löschen gegen `storage_object_locations` (`409 NODE_HAS_OBJECTS`) sowie gegen den aktiven Default-Node. Der Driver führt die isolierte Löschung anhand `(nodeId, ownerScope)` aus.

### 3. Docs-as-Code
- 4 Standarddateien unter `docs/01-ueberblick.md` bis `docs/04-entwicklung.md` mit Pflicht-Frontmatter (`pluginId: "storage-s3"`, `category: "core"`), eingebettetem Logo `docs/assets/sidelineos-logo.svg` sowie `.github/workflows/sync-docs.yml` (`DOC_SLUG: storage-s3`).

---

## Teil B – Handshake an `SidelineOS-core` & `@sidelineos/plugin-sdk` (v3.x Erweiterung)

`SidelineOS-storage` v0.3.0 implementiert die zentrale **Objekt-Standort-Registry** (`storage_object_locations`) und die **2-Ebenen-Migrations-Engine** bereits produktiv. Über `StorageProviderAdapter` stehen dafür die folgenden Methoden bereit, die der Core-`StorageBroker` direkt an Fach-Plugins durchreichen kann:

### 1. Bestehende Transparenz (sofort wirksam ohne Core-Änderung)
- `StorageDriverRouter` löst bei `presignDownload`, `getObjectStream`, `statObject` und `deleteObject` zuerst `storage_object_locations` auf.
- Fach-Plugins, die lediglich `ctx.storage.getSignedDownloadUrl({ objectPath })` aufrufen, funktionieren bereits **sofort** bei gemischten Multi-Pool-Objekten (System + mehrere BYO-Nodes) ohne eine einzige Codezeile Änderung.

### 2. Empfohlene `StorageBroker` / `PluginStorageScope`-Erweiterungen im Core
Um Fach-Plugins (z. B. Videoanalyse, Playbook) die Anzeige des physischen Speicherorts, gezielte Pool-Auswahl beim Upload sowie In-Scope-Tiering und Cross-Scope-Kopien direkt aus der Fach-UI zu ermöglichen, sollte der Core die folgenden Methoden auf `ctx.storage` durchreichen:

```ts
export interface PluginStorageScopeV3Ext {
  /** Optionale Ziel-Pool-Auswahl und Datensatz-Verknüpfung beim Upload */
  getSignedUploadUrl(params: {
    objectPath: string;
    contentType: string;
    sizeBytes?: number;
    targetNodeId?: string;
    entityUri?: string;
  }): Promise<{ url: string; objectPath: string; expiresIn: number; nodeId: string }>;

  /** Listet alle für den aktuellen Scope nutzbaren Pools (geerbt + System + BYO) */
  listAvailablePools(): Promise<ScopePoolSummary[]>;

  /** Liefert den physischen Speicherort (Node + Pool-Typ) für Objekt-Pfade oder eine entityUri */
  getObjectLocations(params: {
    objectKeys?: string[];
    entityUri?: string;
    prefix?: string;
  }): Promise<ObjectLocation[]>;

  /** Ebene 1: Verschiebt Objekte oder einen gesamten Plugin-Datensatz auf einen anderen Pool desselben Scopes */
  migrateObjects(params: {
    objectKeys?: string[];
    entityUri?: string;
    prefix?: string;
    targetNodeId: string;
    cleanupDelayMinutes?: number;
  }): Promise<MigrateScopeObjectsResult>;

  /** Ebene 2: Verifizierte Server-zu-Server-Kopie über Scope-Grenzen (z. B. Space -> User) */
  copyObjectsToScope(params: {
    targetOwnerScope: `space:${string}` | `user:${string}`;
    targetNodeId?: string;
    items: Array<{
      sourceKey: string;
      targetKey: string;
      entityUri?: string;
    }>;
  }): Promise<CopyScopeObjectsResult>;
}
```

### 3. Provider-Hooks in `SidelineOS-storage` (bereits implementiert)
`StorageDriverRouter` exportiert diese Methoden bereits auf dem registrierten `StorageProviderAdapter`:
- `resolveObjectLocations(params)`
- `migrateObjects(params)`
- `copyObjectsAcrossScopes(params)`

Der Core-`StorageBroker` muss bei Aufrufen durch Fach-Plugins lediglich:
1. Berechtigungen (`effectiveRole`, `user`, ggf. Grant/Leserecht am Quell-Space und Schreibrecht am Ziel-Scope) prüfen,
2. den kanonischen Scope (`space:<id>` / `user:<uuid>`) ableiten und
3. an den registrierten Provider (`storage`) delegieren.

---

## Teil C – Leitfaden für Fach-Plugins (Metadaten & Binärdaten)

| Anwendungsfall | Verantwortung `SidelineOS-storage` | Verantwortung Fach-Plugin (z. B. `video`, `playbook`) |
|---|---|---|
| **In-Scope-Tiering** (z. B. Spielvideo von System-Pool auf langsamen BYO-Archiv-Pool verschieben) | Kopiert Binärdaten verifiziert, aktualisiert `storage_object_locations`, korrigiert System-Quota, plant Cleanup. | Keine DB-Änderung nötig (`objectPath` bleibt stabil). Optional: Anzeige des aktuellen Pools (`getObjectLocations`) und Button „Ins Archiv verschieben“ (`migrateObjects({ entityUri })`). |
| **Cross-Scope-Kopie** (z. B. Vereins-Video in den eigenen Benutzer-Storage kopieren) | Kopiert Binärdaten verifiziert per Server-Stream auf den Ziel-Node, registriert Ziel-Locations, prüft & aktualisiert Ziel-Quota (`413`), lässt Quelldaten unberührt. | Prüft Lese-/Kopierberechtigung am Quell-Datensatz, legt neue Ziel-Entität inkl. aller Fach-Metadaten (Tags, Marker, Titel, Kommentare, neuer `objectPath` unter `users/<uuid>/...`) in der eigenen DB an und ruft `copyObjectsToScope` auf. |
