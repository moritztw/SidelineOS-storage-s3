# AI-Handshake: Plugin-Migration von `@sidelineos/plugin-sdk` v2.0 → v3.0

> **Zweck:** Dieses Dokument ist als verbindlicher Copy-Paste-Kontext für KI-Coding-Sessions in allen SidelineOS-Plugin-Repositories gedacht. Es definiert exakt, welche breaking changes SDK v3.0 mitbringt und wie jedes Plugin auf das Unified Space Model (`0.3.0`) umgestellt wird.  
> **Verbindliche Referenz:** `/docs/handshakes/sdk-v3-specification.md`

---

## 1. Übersicht der Breaking Changes (v2.0 → v3.0)

| Bereich | SDK v2.0 (Alt) | SDK v3.0 (Neu) |
|---|---|---|
| SDK-Konstante | `sdkVersion: '2.0'` | `sdkVersion: '3.0'`, `minCoreVersion: '0.3.0'` |
| Katalog-Kategorie | *(nicht vorhanden)* | **Pflichtfeld** `catalogCategory` (`core\|dev\|tactics\|creation\|organisation\|community\|data`) |
| Sidebar-Sektion | *(nicht vorhanden)* | **Pflicht für `surface: 'app'`:** `navigation.section` (`overview\|organisation\|tactics\|creation\|members\|community\|tools`) |
| Scopes | `scopes: ['user' \| 'club' \| 'team' \| 'global']` | `scopes: ['user' \| 'space' \| 'global']` |
| Settings-Ziel | `target: 'account' \| 'club' \| 'system'` | `target: 'account' \| 'space' \| 'system'` |
| Permissions (Storage) | `'storage:team-rw'`, `'storage:club-rw'` | `'storage:space-rw'` (weiterhin `'storage:user-rw'`) |
| Permissions (Panels) | `'ui:club-panel'` | `'ui:space-panel'` |
| Neue Standard-Permissions | *(neu)* | `'grants:manage'`, `'metrics:emit'`, `'ui:entity-slot'` |
| Neue privilegierte Capabilities | *(neu)* | `'core:analytics-read'`, `'core:space-lock'` |
| Kontext-Objekte (`ctx`) | `ctx.club`, `ctx.team`, `ctx.clubRolle`, `ctx.effektiveTeamRolle`, `ctx.userGroups` | `ctx.space`, `ctx.spaceBreadcrumbs`, `ctx.effectiveRole`, `ctx.userTags`, `ctx.memberSpaces`, `ctx.lockInfo` |
| Rollen-Typen | `ClubRolle`, `TeamRolle` (`CLUB_ADMIN`, `TEAM_ADMIN`, `STAFF`, `MEMBER`) | `SpaceRolle` (`SPACE_ADMIN`, `STAFF`, `MEMBER`, `GUEST`) |
| Sidebar-/Panel-Rollenfilter | `requiredClubRoles`, `requiredTeamRoles` | `requiredRoles?: SpaceRolle[]` |
| Backend-Anfrage-Scope | `req.scope: 'user' \| 'team' \| 'club' \| 'system'` | `req.scope: 'user' \| 'space' \| 'system'` |
| API-Gateway-Präfix | `/api/v2/plugins/:id/teams/:teamId/*` & `/clubs/:clubId/*` | `/api/v3/plugins/:id/spaces/:spaceId/*` & `/me/*` & `/system/*` |
| Owner-Scope (BYO-Storage) | `'system' \| 'club:<id>' \| 'user:<uuid>'` | `'system' \| 'space:<id>' \| 'user:<uuid>'` |
| Public Download Helper | `getSignedDownloadUrlForTeam` | `getSignedDownloadUrlForSpace` (plus `getSignedDownloadUrlForUser`) |

---

## 2. Verbindliche Taxonomie-Zuordnung aller Plugins

Jedes Plugin-Manifest (`plugin.json` & TypeScript-Manifest) **muss** exakt diese Werte setzen:

| Repository / Plugin-ID | `catalogCategory` | `navigation.surface` | `navigation.section` | `navigation.scopes` |
|---|---|---|---|---|
| `SidelineOS-core` *(Core)* | `core` | — | — | — |
| `plugin-store` | `core` | `system` | — *(SettingsPanel `system`)* | `['global']` |
| `org-admin` | `core` | `system` | — *(SettingsPanels `space`, `system`)* | `['space', 'global']` |
| `storage` | `core` | `system` | — *(SettingsPanels `account`, `space`, `system`)* | `['user', 'space', 'global']` |
| `storage-s3` *(und `storage-*`)* | `core` | `headless` | — | `['global']` |
| `channel-smtp` *(und `channel-*`)* | `core` | `headless` | — | `['global']` |
| `themepack` | `core` | `headless` | — | `['global']` |
| `dev-git-tools` | `dev` | `system` | — | `['global']` |
| `templateplugin` | `dev` | `app` | `tools` | `['user', 'space']` |
| `video` | `tactics` | `app` | `tactics` | `['user', 'space']` |
| `tendency` *(geplant)* | `tactics` | `app` | `tactics` | `['space']` |
| `stats` *(geplant)* | `tactics` | `app` | `tactics` | `['user', 'space']` |
| `playbook` | `creation` | `app` | `creation` | `['user', 'space']` |
| `pdfme` | `creation` | `app` | `creation` | `['user', 'space']` |
| `timetable` *(geplant)* | `creation` | `app` | `creation` | `['space']` |
| `calendar` *(neu in 0.3.0)* | `organisation` | `app` | `organisation` | `['user', 'space']` |
| `attendance` | `organisation` | `app` | `organisation` | `['user', 'space']` |
| `social` *(geplant)* | `community` | `app` | `community` | `['user', 'space']` |
| `fedify` *(geplant)* | `community` | `system` | — | `['space', 'global']` |
| `plugin-catalog`, `theme-catalog`, `pdfme-catalog`, `playbook-baseplays` | `data` | *(Daten-Repo)* | — | — |

---

## 3. Datenbank-Migration innerhalb bestehender Plugins

**Gute Nachricht:** Da `SidelineOS-core` bei Migration `004` alle bestehenden `club.id` und `team.id` **1:1 ohne Änderung** als `space.id` übernimmt, bleiben vorhandene Datensätze in Plugin-Schemas (`plugin_<slug>.*`) unmittelbar konsistent!

### Empfohlenes Migrationsmuster für Plugin-Tabellen
1. Bestehende Spalten wie `team_id TEXT` oder `(scope_type, scope_id)` über eine neue Plugin-Migration vereinheitlichen:
   - Option A (wenn Tabelle bisher `team_id` hatte): Spalte `space_id TEXT` hinzufügen, aus `team_id` rückbefüllen (`UPDATE ... SET space_id = team_id WHERE space_id IS NULL`), optional `owner_scope_type TEXT NOT NULL DEFAULT 'space'` (`'user' | 'space'`) + `owner_scope_id TEXT` ergänzen, Index auf `(owner_scope_type, owner_scope_id)` legen.
   - Option B (wenn Tabelle bereits `scope_type` + `scope_id` aus SDK v2 #31 hatte): Werte `'club'` und `'team'` per `UPDATE ... SET scope_type = 'space' WHERE scope_type IN ('club', 'team')` umschreiben und Check-Constraint auf `IN ('user', 'space')` anpassen.
2. **Kein Cross-Schema-JOIN auf `core.*`:** Plugins greifen weiterhin niemals direkt per SQL auf `core.*` zu. Namen/Rollen der Spaces kommen über `ctx.space` und `ctx.memberSpaces`.

---

## 4. Plugin-spezifische Migrations-Checkliste

### 4.1 Pflicht-Umstellung für ALLE Plugins
- [ ] `@sidelineos/plugin-sdk` auf `^3.0.0` aktualisieren (`sdkVersion: '3.0'`, `minCoreVersion: '0.3.0'`).
- [ ] `catalogCategory` und (bei `surface: 'app'`) `navigation.section` im Manifest & in `plugin.json` setzen.
- [ ] Alle Referenzen auf `ctx.club`, `ctx.team`, `ctx.clubRolle`, `ctx.effektiveTeamRolle`, `ctx.userGroups` durch `ctx.space`, `ctx.effectiveRole`, `ctx.userTags`, `ctx.memberSpaces` ersetzen.
- [ ] Schreib-Buttons / Mutationen im UI bei `ctx.isReadOnly` deaktivieren (deckt `ARCHIVED`, `LOCKED` und `GUEST` ab) und `423 SPACE_LOCKED` sauber anzeigen.
- [ ] Docs-as-Code-Struktur (`docs/01-ueberblick.md` bis `04-entwicklung.md`, vereinheitlichte `README.md`, `.github/workflows/sync-docs.yml`) übernehmen.

### 4.2 `SidelineOS-org-admin` (Core-System-Plugin)
- Umstellung der gesamten UI & Backend-Handler von `listClubs`/`listTeams`/`clubMembers`/`teamMembers` auf die neue `ctx.coreAdmin.org`-API (`listSpaces`, `getSpaceTree`, `createSpace`, `updateSpace`, `moveSpace`, `setSpaceStatus`, `listSpaceMembers`, `upsertSpaceMembership`, `removeSpaceMembership`, `createInvitation` mit `spaceId` + `alsoJoinRoot`, `listScopeModules`/`setScopeModuleEnabled` mit `'space'`).
- `ui:club-panel` → `ui:space-panel` (für `/settings/space/:spaceId/*`: Space-Stammdaten, Mitglieder & Rollen, Unter-Spaces bis Tiefe 3, Einladungslinks, Modul-Freischaltungen, Archivierung).
- Zusätzliche System-Panel-Sektion für **Nutzungsstatistiken** (`core:analytics-read`, zeigt DSGVO-konforme k-anonymisierte Rollups & Ein/Aus-Schalter) — oder als separates Core-Panel.

### 4.3 `SidelineOS-storage` & `SidelineOS-storage-s3`
- `ui:club-panel` → `ui:space-panel`.
- Umstellung der Quota- & Node-APIs auf `ctx.coreAdmin.storageQuota` (`getSpaceStorage`, `setSpaceQuota`, `reconcileSpaceUsage`, `listChildSpaceStorages`, plus User-Storage-APIs) und `ctx.coreAdmin.storageNodes` (`getSpaceNode`, `assignSpaceNode`).
- Visualisierung des `storageMode` (`own` vs. `inherit_parent` inkl. vererbtem Pool-Namen) im Space-Storage-Panel.
- `StorageNodeOwnerScope` in `storage-s3` und `storage`: `'club:<id>'` → `'space:<id>'` (inkl. Einmal-Migration bestehender BYO-Node-Konfigurationen im Plugin-Schema, da `club.id === space.id` erhalten bleibt).

### 4.4 `SidelineOS-playbook` & `SidelineOS-pdfme` (Personal-First + Principal-Grants)
- Beide unterstützen explizit `scopes: ['user', 'space']`.
- `'grants:manage'` anfordern, um persönliche Playbooks/Vorlagen über `ctx.grants.grant({ resourceType, resourceId, grantee: 'space:<id>', permission: 'read' })` aus `/me` heraus direkt für Teams/Units freizugeben.
- Im Space-Kontext zusätzlich zu space-eigenen Einträgen die per `ctx.grants.listAccessibleForCurrentUser(...)` freigegebenen Inhalte im Tab „Geteilt mit diesem Space“ anzeigen (streng schreibgeschützt bei `permission === 'read'`).
- Optional `searchEntities` implementieren (für `⌘K`).

### 4.5 `SidelineOS-video`
- `storage:team-rw` → `storage:space-rw`.
- Optional `'ui:entity-slot'` für `targetEntityType: 'event'` registrieren, damit Spiel-/Trainingsvideos direkt in der Event-Detailansicht von `SidelineOS-calendar` verknüpft und abgespielt werden können.
- Optional `'grants:manage'` (z. B. Cutup-Playlist für eine Positions-Unit freigeben) & `searchEntities`.

### 4.6 `SidelineOS-attendance`
- `scopes: ['user', 'space']` — nutzt im `user`-Scope `ctx.memberSpaces`, um offene Zu-/Absagen über alle Spaces hinweg anzuzeigen.
- Registriert `'ui:entity-slot'` (`targetEntityType: 'event'`, `placement: 'tab'` oder `'card'`) für die nahtlose Integration in `SidelineOS-calendar` (siehe `/docs/handshakes/calendar-entity-slots-handshake.md`).

### 4.7 `SidelineOS-plugin-store`, `SidelineOS-themepack`, `SidelineOS-channel-smtp`, `SidelineOS-dev-git-tools`, `SidelineOS-templateplugin`
- `plugin-store`: Filter/Gruppierung im Store auf das neue Manifest-Feld `catalogCategory` umstellen; Kompatibilitätsprüfung auf `sdkVersion === '3.0'` aktualisieren.
- `themepack`: `sdkVersion: '3.0'`, `catalogCategory: 'core'`, bestehender `listThemePresets`-Hook bleibt 100 % kompatibel.
- `channel-smtp`: `NotificationDispatchEvent` liest nun `spaceId` statt `clubId`/`teamId`.
- `dev-git-tools`: `sdkVersion: '3.0'`, `catalogCategory: 'dev'`.
- `templateplugin`: Vollständig auf SDK v3.0 inkl. `SpaceKontext`, `ctx.grants`-Beispiel, `searchEntities`-Beispiel, `ctx.metrics.increment`-Beispiel und Docs-as-Code-Struktur aktualisieren.

---

## 5. Copy-Paste-Prompt für Plugin-KI-Sessions

```text
Migriere dieses SidelineOS-Plugin von @sidelineos/plugin-sdk v2.0 auf v3.0 (SidelineOS Core 0.3.0, Unified Space Model).

Verbindliche Regeln:
1. Aktualisiere sdkVersion auf '3.0', minCoreVersion auf '0.3.0' und ergänze catalogCategory sowie (bei surface === 'app') navigation.section gemäß der Zuordnungstabelle im Handshake.
2. Ersetze alle Club-/Team-Referenzen (scopes, permissions, ctx.club/ctx.team, ClubRolle/TeamRolle, requiredClubRoles/requiredTeamRoles, /clubs/ & /teams/ API-Pfade) durch den einheitlichen Space-Vertrag (space, SpaceRolle, ctx.space, ctx.effectiveRole, ctx.userTags, ctx.memberSpaces, storage:space-rw, ui:space-panel).
3. Erstelle eine verlustfreie SQL-Migration für das Plugin-Schema (bestehende club_id/team_id bleiben als space_id 1:1 gültig).
4. Berücksichtige ctx.isReadOnly (inkl. 409 SPACE_ARCHIVED und 423 SPACE_LOCKED).
5. Überführe die Dokumentation in den verbindlichen 4-Sektionen-Docs-as-Code-Standard (docs/01-ueberblick.md bis 04-entwicklung.md, README.md, .github/workflows/sync-docs.yml).
6. Prüfe am Ende TypeScript-Build, Unit-Tests und Plugin-Bundle-Erstellung.
```
