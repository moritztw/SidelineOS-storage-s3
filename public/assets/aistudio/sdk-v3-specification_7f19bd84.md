# SidelineOS Core v0.3.0 & `@sidelineos/plugin-sdk` v3.0 — Verbindliche Architektur-Spezifikation

**Status:** Verbindlich für Phase 1–5 (SidelineOS `0.3.0` / SDK `3.0`)  
**Geltungsbereich:** `SidelineOS-core`, `@sidelineos/plugin-sdk`, alle offiziellen & Community-Plugins  
**Architektur-Leitbild:** Option B — *Unified Space Model* (Nutzer- & Space-zentrierte Sportplattform) + *Principal-Grants* + *Entity-Slots* + *DSGVO-Analytics* + *Fedify/Mobile-Vorbereitung*

---

## 1. Kernentscheidungen (Architektur-Leitplanken)

1. **Einheitliches Space-Modell statt starrer `Club → Team`-Hierarchie:**
   - `core.clubs` und `core.teams` werden abgelöst durch `core.spaces` und `core.space_memberships`.
   - Ein Space ist ein universeller Container für Vereine, Abteilungen, Teams, Units, Trainingsgruppen, Camps, Events oder Projektgruppen.
   - **Maximale Hierarchietiefe: 4 Ebenen gesamt (`depth` `0`, `1`, `2`, `3`)**, zyklenfreier Baum (Strict Tree).
     - Beispiel 1: `Club (0) → Sparte/Abteilung (1) → Team (2) → Unit (3)`
     - Beispiel 2: `Club (0) → Team (1) → Unit (2) → Positionsgruppe (3)`
     - Beispiel 3: Eigenständiges Team/Camp direkt auf `depth = 0` ohne Verein.
2. **Zwei-Zonen-Eigentümerschaft (Personal vs. Space):**
   - **Personal Scope (`user`):** Inhalte eines Nutzers (z. B. persönliches Playbook eines Coaches, eigene Templates, persönliche PDFs) gehören dem Benutzerkonto (`owner_principal = user:<uuid>`) und wandern bei Vereinswechsel mit.
   - **Space Scope (`space`):** Inhalte eines Vereins/Teams/einer Unit (z. B. Spielvideos, Anwesenheitslisten, Mannschafts-Playbooks, Kalender) gehören dem Space (`owner_principal = space:<spaceId>`) und bleiben bei Ausscheiden einzelner Personen erhalten.
3. **Lesende Freigaben über Principals (`core.resource_grants`):**
   - Inhalte können aus ihrem Ursprungs-Scope (Personal oder Space) ohne Duplizierung lesend (und optional erweiterbar auf `comment`/`write`) an beliebige `PrincipalRef`-Ziele freigegeben werden (`user:<uuid>`, `space:<spaceId>`, `space-role:<spaceId>:<role>`).
   - **Kein automatisches Erben über Baum-Ebenen bei Grants:** Ein Grant gilt exakt für das benannte Ziel; bei Space-Ausschluß erlischt der Zugriff automatisch.
4. **Duale Plugin-Taxonomie (Katalog vs. Endnutzer-Navigation):**
   - `catalogCategory` (Store, zentraler Katalog `moritztw/SidelineOS`, Dokumentation): `'core' | 'dev' | 'tactics' | 'creation' | 'organisation' | 'community' | 'data'`.
   - `navigation.section` (Endnutzer-Sidebar Zone 2B & Mobile Bottom-Tabs, *keine* technischen Plugin-Namen): `'overview' | 'organisation' | 'tactics' | 'creation' | 'members' | 'community' | 'tools'`.
5. **Sportart- & Fach-Agnostik im Core:**
   - Der Core enthält weiterhin **keinerlei** Sportart-, Kalender-, Event-, Video- oder Playbook-Logik.
   - Fachübergreifende Integrationen erfolgen ausschließlich über generische Primitives: `ui:entity-slot`, `ui:home-widget`, `searchEntities`, `ctx.memberSpaces`, `ctx.grants`, `sideline://`-URIs.
6. **Space-Anlage im Core vs. tiefe Org-Verwaltung in `org-admin`:**
   - `/spaces/new` (leichtgewichtiger 2-Schritt-Assistent inkl. Starter-Vorlagen, dynamisch abgeleitet aus `navigation.section` installierter Plugins — **keine hartkodierten Plugin-IDs!**) lebt nativ in `SidelineOS-core`.
   - Tiefe Verwaltungsfunktionen (Mitglieder-Massenbearbeitung, Rollen/Rechte, Einladungslinks, Modul-Feinsteuerung, Archivierung, Quotas) verbleiben in `SidelineOS-org-admin` und `SidelineOS-storage` als `ui:space-panel` / `ui:system-panel`.

---

## 2. Datenbank-Vertrag (`004_unified_spaces_and_analytics.sql`)

### 2.1 Erweiterung `core.users` (Fedify-Vorbereitung)

```sql
ALTER TABLE core.users
  ADD COLUMN IF NOT EXISTS actor_uri TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS home_instance TEXT;
```

- `actor_uri` (nullable): ActivityPub-Actor-URI für föderierte Nutzer (z. B. `https://verein.example/users/max`). Für lokale Nutzer `NULL`, solange `SidelineOS-fedify` nicht aktiv ist.
- `home_instance` (nullable): Herkunfts-Domain für Remote-/Shadow-Nutzer (lokale Nutzer: `NULL`).

### 2.2 Einheitliche Space-Tabelle (`core.spaces`)

```sql
CREATE TABLE IF NOT EXISTS core.spaces (
  id TEXT PRIMARY KEY,
  parent_space_id TEXT REFERENCES core.spaces(id) ON DELETE RESTRICT,
  root_space_id TEXT NOT NULL REFERENCES core.spaces(id) ON DELETE RESTRICT,
  depth INTEGER NOT NULL DEFAULT 0 CHECK (depth >= 0 AND depth <= 3),
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'group'
    CHECK (kind IN ('club', 'department', 'team', 'unit', 'event', 'group', 'project')),
  description TEXT NOT NULL DEFAULT '',
  accent_color TEXT NOT NULL DEFAULT '#F59E0B',
  visibility TEXT NOT NULL DEFAULT 'private'
    CHECK (visibility IN ('private', 'org', 'public')),
  join_policy TEXT NOT NULL DEFAULT 'invite_only'
    CHECK (join_policy IN ('invite_only', 'approval', 'open')),
  member_list_visibility TEXT NOT NULL DEFAULT 'members'
    CHECK (member_list_visibility IN ('members', 'admins_only')),
  status TEXT NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'ARCHIVED', 'LOCKED')),
  lock_owner_node TEXT,
  lock_expires_at TIMESTAMPTZ,
  inherit_parent_admins BOOLEAN NOT NULL DEFAULT TRUE,
  storage_mode TEXT NOT NULL DEFAULT 'inherit_parent'
    CHECK (storage_mode IN ('own', 'inherit_parent')),
  storage_node_id TEXT NOT NULL DEFAULT 'default',
  storage_quota_bytes BIGINT,
  storage_used_bytes BIGINT NOT NULL DEFAULT 0,
  storage_soft_limit_percent INTEGER NOT NULL DEFAULT 90
    CHECK (storage_soft_limit_percent >= 50 AND storage_soft_limit_percent <= 99),
  legacy_club_id TEXT,
  legacy_team_id TEXT,
  actor_uri TEXT UNIQUE,
  home_instance TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by TEXT REFERENCES core.users(uuid) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (parent_space_id IS NULL AND depth = 0 AND root_space_id = id)
    OR (parent_space_id IS NOT NULL AND depth BETWEEN 1 AND 3)
  ),
  CHECK (
    (parent_space_id IS NULL AND storage_mode = 'own')
    OR (parent_space_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_core_spaces_root_slug
  ON core.spaces (slug) WHERE parent_space_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_core_spaces_child_slug
  ON core.spaces (parent_space_id, slug) WHERE parent_space_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_core_spaces_parent ON core.spaces (parent_space_id);
CREATE INDEX IF NOT EXISTS idx_core_spaces_root ON core.spaces (root_space_id);
```

#### Invarianten für `core.spaces` (vom Core-Repository erzwungen)
- **Zyklenfreiheit & Tiefe:** Beim Anlegen/Verschieben wird der Parent-Pfad geprüft: `parent.depth + 1 <= 3`, kein eigener Nachkomme als Parent, `root_space_id` wird rekursiv auf die Wurzel aktualisiert.
- **Storage-Pool-Auflösung:**
  - `storage_mode = 'own'`: Space nutzt seinen eigenen `storage_node_id` und `storage_quota_bytes`.
  - `storage_mode = 'inherit_parent'`: Der Core läuft die Parent-Kette bis zum nächsten Vorfahren mit `storage_mode = 'own'` (spätestens `root_space_id`) hoch und bucht dort auf den gemeinsamen Pool. Besitzt der Child-Space selbst `storage_quota_bytes IS NOT NULL`, wirkt dieses als zusätzliches hartes Unterkontingent (analog bisheriger Migration `003`).
- **Status-Semantik:**
  - `ACTIVE`: Voller Lese-/Schreibzugriff gemäß Rolle.
  - `ARCHIVED`: Schreibgeschützt (`409 SPACE_ARCHIVED`), `ctx.isReadOnly = true`.
  - `LOCKED`: Vorübergehend durch externen Knoten/Camp-Mirroring ausgecheckt (`423 SPACE_LOCKED`, liefert `lockOwnerNode` & `lockExpiresAt`), `ctx.isReadOnly = true`. Nur der Lock-Inhaber (via `SidelineOS-fedify` mit privilegierter Capability) oder Sysadmin kann entsperren.
- **Admin-Vererbung (`inherit_parent_admins`):**
  - Default `TRUE`: Ein `SPACE_ADMIN` auf Ebene `n` erhält effektiv `SPACE_ADMIN`-Rechte in allen direkten/indirekten Unter-Spaces mit `inherit_parent_admins = TRUE`.
  - Kann pro Unter-Space auf `FALSE` gesetzt werden (z. B. vertraulicher Trainerstab- oder Vorstands-Space).

### 2.3 Einheitliche Mitgliedschaften (`core.space_memberships`)

```sql
CREATE TABLE IF NOT EXISTS core.space_memberships (
  id TEXT PRIMARY KEY,
  user_uuid TEXT NOT NULL REFERENCES core.users(uuid) ON DELETE CASCADE,
  space_id TEXT NOT NULL REFERENCES core.spaces(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'MEMBER'
    CHECK (role IN ('SPACE_ADMIN', 'STAFF', 'MEMBER', 'GUEST')),
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'PENDING', 'SUSPENDED')),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_uuid, space_id)
);
CREATE INDEX IF NOT EXISTS idx_core_space_memberships_space ON core.space_memberships (space_id);
CREATE INDEX IF NOT EXISTS idx_core_space_memberships_user ON core.space_memberships (user_uuid);
```

- **Rollen-Mapping aus v0.2:**
  - `CLUB_ADMIN` → `SPACE_ADMIN` (auf dem aus dem Club entstandenen Root-Space)
  - `CLUB_MEMBER` → `MEMBER` (auf dem Root-Space)
  - `TEAM_ADMIN` → `SPACE_ADMIN` (auf dem aus dem Team entstandenen Child-Space)
  - `STAFF` → `STAFF`
  - `MEMBER` → `MEMBER`
  - `groups` (v0.2 JSONB-Array) → `tags` (v0.3 JSONB-Array, z. B. `["QB", "Captain"]`, bleibt für leichte Positionstags nutzbar, während echte Sub-Strukturen eigene Child-Spaces werden können).
  - Neu: `GUEST` für zeitlich oder funktional eingeschränkte Gast-Mitglieder (z. B. Gast-Scouts, externe Referenten).

### 2.4 Einladungen (`core.invitations`) & Modul-Freischaltungen (`core.scope_modules`) & Benachrichtigungen (`core.notifications`)

- `core.invitations`: Umstellung auf `space_id TEXT NOT NULL REFERENCES core.spaces(id) ON DELETE CASCADE`, `role TEXT NOT NULL DEFAULT 'MEMBER'`, `tags JSONB NOT NULL DEFAULT '[]'::jsonb`, optional `also_join_root BOOLEAN NOT NULL DEFAULT TRUE` (tritt beim Beitreten eines Kind-Spaces automatisch als `MEMBER` im Root-Space bei, wenn gewünscht).
- `core.scope_modules`: `scope_type CHECK (scope_type IN ('user', 'space'))`. Bestehende Einträge mit `scope_type IN ('club', 'team')` werden verlustfrei auf `scope_type = 'space'` umgeschrieben (da `club.id` und `team.id` exakt als `space.id` übernommen werden!).
- `core.notifications`: Neue Spalte `space_id TEXT REFERENCES core.spaces(id) ON DELETE CASCADE`, rückbefüllt aus `COALESCE(team_id, club_id)`.

### 2.5 Principal-Freigaben (`core.resource_grants`)

```sql
CREATE TABLE IF NOT EXISTS core.resource_grants (
  id TEXT PRIMARY KEY,
  plugin_id TEXT NOT NULL REFERENCES core.installed_plugins(plugin_id) ON DELETE CASCADE,
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  owner_principal TEXT NOT NULL,
  grantee_principal TEXT NOT NULL,
  permission TEXT NOT NULL DEFAULT 'read'
    CHECK (permission IN ('read', 'comment', 'write')),
  granted_by TEXT REFERENCES core.users(uuid) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (plugin_id, resource_type, resource_id, grantee_principal)
);

CREATE INDEX IF NOT EXISTS idx_core_grants_resource
  ON core.resource_grants (plugin_id, resource_type, resource_id);
CREATE INDEX IF NOT EXISTS idx_core_grants_grantee
  ON core.resource_grants (grantee_principal, plugin_id);
```

- **Principal-Syntax (`PrincipalRef`):**
  - `user:<uuid>`
  - `space:<spaceId>` (alle `ACTIVE`-Mitglieder dieses Spaces)
  - `space-role:<spaceId>:<SPACE_ADMIN|STAFF|MEMBER|GUEST>` (nur Mitglieder mit dieser oder höherer Rolle im Space)
- **Lifecycle:**
  - Bei Löschung eines Spaces oder Users bereinigt der Core zugehörige `grantee_principal`-Zeilen automatisch.
  - Abgelaufene Grants (`expires_at < NOW()`) werden bei jeder Prüfung ignoriert und periodisch bereinigt.

### 2.6 DSGVO-konforme Nutzungsstatistiken (Crypto-Shredding + k-Anonymität)

```sql
CREATE TABLE IF NOT EXISTS core.analytics_salts (
  bucket_date DATE PRIMARY KEY,
  salt_hex TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS core.analytics_ephemeral_seen (
  bucket_date DATE NOT NULL,
  scope_key TEXT NOT NULL,
  metric_key TEXT NOT NULL,
  actor_hash TEXT NOT NULL,
  PRIMARY KEY (bucket_date, scope_key, metric_key, actor_hash)
);

CREATE TABLE IF NOT EXISTS core.analytics_daily_rollups (
  bucket_date DATE NOT NULL,
  scope_key TEXT NOT NULL,
  plugin_id TEXT NOT NULL,
  metric_key TEXT NOT NULL,
  event_count INTEGER NOT NULL DEFAULT 0,
  unique_actors INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket_date, scope_key, plugin_id, metric_key)
);
CREATE INDEX IF NOT EXISTS idx_core_analytics_rollups_scope
  ON core.analytics_daily_rollups (scope_key, bucket_date DESC);
```

#### Verbindliche Datenschutz-Garantien (Art. 25 DSGVO — Privacy by Design)
1. **Kein Personenbezug in Rollups:** `core.analytics_daily_rollups` speichert ausschließlich Tages-Aggregate (`event_count`, `unique_actors`). Keine `user_uuid`, keine IP-Adresse, kein User-Agent, keine Session-ID.
2. **Tägliches Crypto-Shredding:** Für eindeutige Tages-Zähler (`unique_actors`) berechnet der Core `HMAC-SHA256(daily_salt, user_uuid || scope_key || metric_key)`. Um Mitternacht UTC (bzw. beim täglichen Housekeeping) werden alle `analytics_salts` und `analytics_ephemeral_seen` mit `bucket_date < CURRENT_DATE` **unwiderruflich per `DELETE` vernichtet**. Damit ist selbst bei komplettem Datenbank-Dump keine Rückverfolgung oder Cross-Day-Korrelation möglich.
3. **k-Anonymität (`k >= 5`):** Alle Lese-APIs (`core:analytics-read`) geben für Metriken/Spaces mit `unique_actors < 5` keinen exakten Wert zurück, sondern `suppressed: true` (`uniqueActors: null`), um Rückschlüsse auf Einzelpersonen in kleinen Gruppen auszuschließen.
4. **Globale Deaktivierbarkeit & Opt-out:** Per `system_settings['analytics_enabled']` (Default: `true`) kann ein Sysadmin Telemetrie-Rollups vollständig abschalten. Der Core erfasst ausschließlich aggregierte Produktmetriken (aktive Nutzer/Tag, Plugin-Aufrufe, Speicherverbrauch), **niemals** individuelle Aktivitätsprofile ("Wer hat welches Video wann angesehen?").

### 2.7 Verlustfreie Migration von v0.2 → v0.3

Migration `004_unified_spaces_and_analytics.sql` migriert bestehende v0.2-Installationen **ohne ID-Änderung und ohne Datenverlust**:
1. Jeder Datensatz in `core.clubs` wird in `core.spaces` mit exakt derselben `id`, `parent_space_id = NULL`, `root_space_id = id`, `depth = 0`, `kind = 'club'`, `storage_mode = 'own'`, `legacy_club_id = id` angelegt.
2. Jeder Datensatz in `core.teams` wird in `core.spaces` mit exakt derselben `id`, `parent_space_id = club_id`, `root_space_id = club_id`, `depth = 1`, `kind = 'team'`, `storage_mode = 'inherit_parent'`, `legacy_club_id = club_id`, `legacy_team_id = id` (inkl. Übernahme von `storage_quota_bytes`, `storage_used_bytes`, `storage_soft_limit_percent`, `status`, `accent_color`) angelegt.
3. `core.club_memberships` und `core.team_memberships` werden vollständig in `core.space_memberships` überführt.
4. `core.scope_modules` schreibt `scope_type IN ('club', 'team')` auf `'space'` um.
5. **Storage-Pfad-Kompatibilität:**
   - Neu angelegte Spaces nutzen den kanonischen S3-/Storage-Präfix `spaces/<spaceId>/<pluginPrefix>/...`.
   - Migrierte Spaces mit `legacy_team_id IS NOT NULL` behalten im Storage-Broker für bestehende Objekte den deterministischen Legacy-Präfix `clubs/<legacy_club_id>/teams/<legacy_team_id>/<pluginPrefix>/...` (bzw. `clubs/<legacy_club_id>/<pluginPrefix>/...` für migrierte Clubs), sodass kein einziges bestehendes Video oder Dokument im S3-Bucket umkopiert werden muss.
6. Alte Tabellen (`core.clubs`, `core.teams`, `core.club_memberships`, `core.team_memberships`) werden am Ende der Migration entfernt (Clean Cut für v0.3.0; Backup-Hinweis im Upgrade-Guide).

---

## 3. `@sidelineos/plugin-sdk` v3.0 — Vollständiger TypeScript-Vertrag

```ts
export const SIDELINE_SDK_VERSION = '3.0' as const;
```

### 3.1 Kern-Typen (`Space`, `Principal`, `MemberSpaceSummary`, `Taxonomie`)

```ts
export type SpaceKind =
  | 'club'
  | 'department'
  | 'team'
  | 'unit'
  | 'event'
  | 'group'
  | 'project';

export type SpaceRolle = 'SPACE_ADMIN' | 'STAFF' | 'MEMBER' | 'GUEST';
export type SpaceStatus = 'ACTIVE' | 'ARCHIVED' | 'LOCKED';
export type SpaceVisibility = 'private' | 'org' | 'public';
export type SpaceJoinPolicy = 'invite_only' | 'approval' | 'open';
export type SpaceStorageMode = 'own' | 'inherit_parent';

export type PrincipalRef =
  | `user:${string}`
  | `space:${string}`
  | `space-role:${string}:${SpaceRolle}`;

export type GrantPermission = 'read' | 'comment' | 'write';

export type ScopeTyp = 'user' | 'space';
export type PluginScopeEbene = 'user' | 'space' | 'global';
export type SettingsPanelZiel = 'account' | 'space' | 'system';

/** Katalog-Kategorie (Store, zentraler Katalog moritztw/SidelineOS, Dokumentation). */
export type PluginCatalogCategory =
  | 'core'
  | 'dev'
  | 'tactics'
  | 'creation'
  | 'organisation'
  | 'community'
  | 'data';

/** Fachliche Navigations-Sektion in der Endnutzer-Sidebar (Zone 2B) & Mobile Tabs. */
export type PluginNavigationSection =
  | 'overview'
  | 'organisation'
  | 'tactics'
  | 'creation'
  | 'members'
  | 'community'
  | 'tools';

export interface SpaceKontext {
  id: string;
  parentSpaceId: string | null;
  rootSpaceId: string;
  depth: 0 | 1 | 2 | 3;
  slug: string;
  name: string;
  kind: SpaceKind;
  description: string;
  accentColor: string;
  visibility: SpaceVisibility;
  joinPolicy: SpaceJoinPolicy;
  memberListVisibility: 'members' | 'admins_only';
  status: SpaceStatus;
  lockOwnerNode?: string | null;
  lockExpiresAt?: string | null;
  inheritParentAdmins: boolean;
  storageMode: SpaceStorageMode;
  storageNodeId: string;
  storageQuotaBytes: number | null;
  storageUsedBytes: number;
  storageSoftLimitPercent: number;
  actorUri?: string | null;
  homeInstance?: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface SpaceBreadcrumbEintrag {
  id: string;
  name: string;
  slug: string;
  kind: SpaceKind;
  depth: 0 | 1 | 2 | 3;
}

/**
 * Kompakte Übersicht aller aktiven Spaces des eingeloggten Nutzers.
 * Wird im `user`-Scope (`/me/*`) mitgeliefert, damit Aggregations-Plugins
 * (z. B. `SidelineOS-calendar`, `SidelineOS-attendance`) in einer einzigen
 * mandantensicheren Abfrage "Mein Kalender" / "Meine Aufgaben" darstellen können.
 */
export interface MemberSpaceSummary {
  spaceId: string;
  parentSpaceId: string | null;
  rootSpaceId: string;
  depth: 0 | 1 | 2 | 3;
  slug: string;
  name: string;
  kind: SpaceKind;
  accentColor: string;
  status: SpaceStatus;
  effectiveRole: SpaceRolle;
  tags: string[];
}

export interface ActiveScope {
  type: ScopeTyp; // 'user' | 'space'
  spaceId?: string;
}
```

### 3.2 Berechtigungen (`PluginPermission` v3.0)

#### Standard-Berechtigungen
- `'db:plugin-schema'`
- `'storage:user-rw'`
- `'storage:space-rw'` *(ersetzt `storage:team-rw` & `storage:club-rw`)*
- `'notifications:send'`
- `'notifications:channel'`
- `'share:public-links'`
- `'grants:manage'` *(NEU: erlaubt `ctx.grants` zum Freigeben/Prüfen von Principal-Grants für eigene Ressourcen)*
- `'metrics:emit'` *(NEU: erlaubt `ctx.metrics.increment(...)` für DSGVO-konforme Tages-Rollups)*
- `'theme:presets'`
- `'ui:home-widget'`
- `'ui:profile-tab'`
- `'ui:entity-slot'` *(NEU: Einbettung in Detail-Ansichten anderer Plugins, z. B. Event-Detail in `calendar`)*
- `'ui:account-panel'`
- `'ui:space-panel'` *(ersetzt `ui:club-panel`)*
- `'ui:system-panel'`

#### Privilegierte System-Capabilities (erfordern explizite Sysadmin-Freigabe)
- `'storage:provider'`
- `'storage:driver'`
- `'core:org-manage'` *(erweitert auf `spaces`, `space_memberships`, `invitations`, `scope_modules`)*
- `'core:users-manage'`
- `'core:plugins-manage'`
- `'core:storage-quota-manage'`
- `'core:storage-nodes-manage'`
- `'core:analytics-read'` *(NEU: Lesezugriff auf k-anonymisierte Rollups für Statistik-/Admin-Panels)*
- `'core:space-lock'` *(NEU: Checkout-/Lock-Steuerung `423 LOCKED` für `SidelineOS-fedify` Camp-Mirroring)*
- `'public:routes'` *(umfasst öffentliche Gast-Routen & `/guest/:pluginId/:token`)*
- `'dev:git-install'`

### 3.3 Manifest-Erweiterungen (`PluginManifest` v3.0)

```ts
export interface PluginEntitySlotDef {
  id: string;
  /** Ziel-Entitätstyp, z. B. 'event', 'space', 'video', 'playbook'. */
  targetEntityType: string;
  /** Titel des Tabs/Panels in der Ziel-Ansicht. */
  label: string;
  labelEn?: string;
  /** Sortierreihenfolge (kleiner = weiter links/oben). */
  order?: number;
  /** Darstellungs-Hinweis: 'tab' (Standard) oder 'card' (Sidebar/Inline-Karte). */
  placement?: 'tab' | 'card';
}

export interface PluginGuestRouteDef {
  /** Aktiviert ablenkungsfreie Gast-Route `/guest/:pluginId/:token/*` (z. B. QR-Scouting / App Clip). */
  enabled: boolean;
  label?: string;
}

export interface PluginNavigationManifest {
  surface: PluginSurfaceTyp; // 'app' | 'headless' | 'system'
  scopes: PluginScopeEbene[]; // 'user' | 'space' | 'global'
  /** Pflicht für `surface === 'app'`: ordnet das Modul in Zone 2B & Mobile-Tabs ein. */
  section?: PluginNavigationSection;
  /** Optional: bevorzugte Sortierposition innerhalb der Sektion. */
  order?: number;
  sidebarGroups?: PluginSidebarGroup[]; // nutzt `requiredRoles?: SpaceRolle[]`
  settingsPanels?: PluginSettingsPanelDef[]; // target: 'account' | 'space' | 'system', `requiredRoles?: SpaceRolle[]`
  defaultSidebarCollapsed?: boolean;
  layout?: PluginNavigationLayout;
}

export interface PluginManifest {
  id: PluginId;
  name: string;
  kurzbeschreibung: string;
  version: string;
  sdkVersion: '3.0';
  minCoreVersion: string;
  catalogCategory: PluginCatalogCategory;
  icon: PluginIconName; // erweitert um 'calendar', 'bar-chart-3', 'activity', 'share-2', 'clock', 'file-text', 'globe'
  permissions: PluginPermission[];
  navigation: PluginNavigationManifest;
  storagePrefix?: string;
  repositoryUrl?: string;
  author?: string;
  themes?: PluginThemePreset[];
  widgets?: PluginHomeWidgetDef[];
  profileTabs?: PluginProfileTabDef[];
  entitySlots?: PluginEntitySlotDef[];
  entityRoutes?: PluginEntityRouteDef[];
  publicRoutes?: PluginPublicRouteDef[];
  guestRoute?: PluginGuestRouteDef;
}
```

### 3.4 Neue Backend-Scopes & Hooks (`PluginBackendKontext`, `SidelineBackendPlugin`)

#### 1. `ctx.grants` (`PluginGrantsScope` — erfordert `'grants:manage'`)
```ts
export interface ResourceGrantRecord {
  id: string;
  pluginId: PluginId;
  resourceType: string;
  resourceId: string;
  ownerPrincipal: PrincipalRef;
  granteePrincipal: PrincipalRef;
  permission: GrantPermission;
  grantedBy: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export interface PluginGrantsScope {
  grant(input: {
    resourceType: string;
    resourceId: string;
    grantee: PrincipalRef;
    permission?: GrantPermission; // Default 'read'
    expiresAt?: string | null;
  }): Promise<ResourceGrantRecord>;
  revoke(input: {
    resourceType: string;
    resourceId: string;
    grantee: PrincipalRef;
  }): Promise<boolean>;
  listForResource(resourceType: string, resourceId: string): Promise<ResourceGrantRecord[]>;
  /** Liefert alle Ressourcen dieses Plugins, auf die der aktuelle User via eigenem User- oder Space-Principal zugreifen darf. */
  listAccessibleForCurrentUser(resourceType?: string): Promise<ResourceGrantRecord[]>;
  /** Schnelle Einzelfallprüfung inkl. Berücksichtigung aller aktiven Space-Rollen des aktuellen Users. */
  canCurrentUserAccess(
    resourceType: string,
    resourceId: string,
    minPermission?: GrantPermission
  ): Promise<boolean>;
}
```

#### 2. `ctx.metrics` (`PluginMetricsScope` — erfordert `'metrics:emit'`)
```ts
export interface PluginMetricsScope {
  /** Erfasst einen anonymisierten Tageszähler (Crypto-Shredding für Unique-Actors). */
  increment(metricKey: string, amount?: number): Promise<void>;
}
```

#### 3. `ctx.coreAdmin.analytics` (`PluginCoreAnalyticsScope` — erfordert `'core:analytics-read'`)
```ts
export interface AnalyticsRollupPunkt {
  bucketDate: string;
  scopeKey: string;
  pluginId: string;
  metricKey: string;
  eventCount: number;
  /** `null`, wenn unterhalb der k-Anonymitäts-Schwelle (k < 5). */
  uniqueActors: number | null;
  suppressed: boolean;
}

export interface PluginCoreAnalyticsScope {
  queryRollups(params: {
    scopeKey?: string; // 'global' | 'space:<id>'
    pluginId?: string;
    fromDate: string; // YYYY-MM-DD
    toDate: string;   // YYYY-MM-DD
  }): Promise<AnalyticsRollupPunkt[]>;
}
```

#### 4. `searchEntities` Backend-Hook (für globale Suche `⌘K`, 800 ms Timeout)
```ts
export interface PluginSearchResultItem {
  id: string;
  entityType: string;
  title: string;
  subtitle?: string;
  /** Ziel-URI im Format `sideline://<pluginId>/<entityType>/<id>` oder direkter Pfad. */
  uri: string;
  spaceId?: string | null;
  badge?: string;
}

// Auf SidelineBackendPlugin:
searchEntities?: (
  query: string,
  ctx: {
    pluginId: PluginId;
    manifest: PluginManifest;
    db: PluginDbScope;
    user: BenutzerKonto;
    activeScope: ActiveScope;
    space: SpaceKontext | null;
    memberSpaces: readonly MemberSpaceSummary[];
    grants?: PluginGrantsScope;
  }
) => Promise<readonly PluginSearchResultItem[]>;
```
- **Core-Garantien bei `⌘K`:**
  - Paralleler Fan-Out nur an Plugins, die im aktiven Kontext (bzw. den `memberSpaces` des Nutzers) freigeschaltet sind und `searchEntities` implementieren.
  - Harter Timeout pro Plugin: **800 ms** (danach stiller Abbruch ohne die Gesamtsuche zu blockieren).
  - Maximal **10 Treffer** pro Plugin, insgesamt sauber nach Relevanz & Kategorie gruppiert.

#### 5. `ctx.memberSpaces` & `ctx.space` im Frontend & Backend
- `PluginLaufzeitKontext` & `PluginBackendKontext` ersetzen `club`/`team`/`clubRolle`/`effektiveTeamRolle` durch:
  - `activeScope: ActiveScope` (`{ type: 'user' }` oder `{ type: 'space', spaceId: string }`)
  - `space: SpaceKontext | null`
  - `spaceBreadcrumbs: SpaceBreadcrumbEintrag[]`
  - `effectiveRole: SpaceRolle | null`
  - `userTags: string[]` *(ersetzt `userGroups`)*
  - `memberSpaces: readonly MemberSpaceSummary[]` *(immer befüllt — besonders relevant im `user`-Scope)*
  - `isReadOnly: boolean` *(true bei `space.status === 'ARCHIVED' || space.status === 'LOCKED'` oder `effectiveRole === 'GUEST'`)*
  - `lockInfo?: { ownerNode: string; expiresAt: string | null } | null`

### 3.5 Frontend-Erweiterungen (`SidelinePlugin` v3.0)

```ts
export interface PluginEntitySlotProps {
  slotId: string;
  entityType: string;
  /** Kanonische URI der Eltern-Entität, z. B. `sideline://calendar/event/evt_123`. */
  entityUri: string;
  /** Optionale leichtgewichtige Metadaten der Host-Entität (z. B. title, startsAt, spaceId). */
  entityMeta?: Record<string, unknown>;
  ctx: PluginLaufzeitKontext;
}

export interface PluginGuestViewProps {
  pluginId: PluginId;
  token: string;
  subPath: string;
  locale: UnterstuetzteSprache;
  guestApiFetch: (subPfad: string, init?: RequestInit) => Promise<Response>;
}

export interface SidelinePlugin {
  manifest: PluginManifest;
  HauptAnsicht?: ComponentType<PluginAnsichtProps>;
  OeffentlicheAnsicht?: ComponentType<{ token: string; locale: UnterstuetzteSprache }>;
  HomeWidget?: ComponentType<PluginHomeWidgetProps>;
  ProfileTab?: ComponentType<PluginProfileTabProps>;
  /** NEU: Einbettung in Detail-Ansichten anderer Plugins (`ui:entity-slot`). */
  EntitySlot?: ComponentType<PluginEntitySlotProps>;
  OeffentlicheRouteAnsicht?: ComponentType<PluginPublicRouteProps>;
  /** NEU: Ablenkungsfreie Gast-Ansicht unter `/guest/:pluginId/:token/*` (QR/App-Clip). */
  GuestAnsicht?: ComponentType<PluginGuestViewProps>;
  SettingsPanel?: ComponentType<PluginSettingsPanelProps>;
}
```

#### Core-Komponente `<CoreEntitySlots />` (Export aus `@sidelineos/plugin-sdk/react` bzw. über `ctx.renderEntitySlots`)
Host-Plugins (wie `SidelineOS-calendar`) rendern registrierte Slots über `ctx.renderEntitySlots({ entityType: 'event', entityUri, entityMeta, placement?: 'tab' | 'card' })`, ohne irgendein anderes Plugin importieren oder kennen zu müssen.

---

## 4. API- & Gateway-Vertrag (v3)

Basis-Präfix: `/api/v3/` (Clean Cut für Core v0.3.0).

| Pfad-Muster | Scope | Beschreibung |
|---|---|---|
| `/api/v3/auth/*` | Public/Session | Bootstrap-Status, Login, Registrierung, Passwort-Reset, `/api/v3/auth/me` (Konto, `spaces`, `memberSpaces`, aktive Module) |
| `/api/v3/spaces` | Session | `GET` eigene Spaces, `GET /starter-templates` (dynamische Vorlagen), `POST` Space anlegen |
| `/api/v3/spaces/:spaceId/*` | Space | `PATCH` Metadaten, `PUT /status` (`ACTIVE`/`ARCHIVED`), `GET /members` (respektiert `memberListVisibility`), `PUT /modules/:pluginId` |
| `/api/v3/search?q=...` | Session | Globale `⌘K`-Suche über Spaces + Plugin-`searchEntities` (800 ms Timeout) |
| `/api/v3/notifications/*` | Session | In-App-Posteingang, Lesestatus, Sammel-Quittierung |
| `/api/v3/plugins/:pluginId/me/*` | `user` | Persönlicher Bereich des Nutzers (`ctx.memberSpaces` befüllt) |
| `/api/v3/plugins/:pluginId/spaces/:spaceId/*` | `space` | Space-Kontext; erzwingt Mitgliedschaft + Modul-Freischaltung + `409 ARCHIVED` / `423 LOCKED` bei Schreibzugriffen |
| `/api/v3/plugins/:pluginId/system/*` | `system` | Sysadmin-Scope |
| `/api/v3/public/plugins/:pluginId/*` | `public` | Öffentliche Share-Links & `public:routes` |
| `/api/v3/guest/plugins/:pluginId/:token/*` | `guest` | Ablenkungsfreier Token-Gastzugriff (Tendency QR-Scouting, Mobile App Clips) |
| `/api/v3/admin/system/*` | Sysadmin | Notfall-Archiv-Installer, Upgrade/Rollback, Wartung, Self-Update, Theme, Speicher & DSGVO-Analytics |

### Schreibschutz-Statuscodes im Gateway
- `409 Conflict` (`{ fehler: ..., code: 'SPACE_ARCHIVED' }`): bei `POST`/`PUT`/`PATCH`/`DELETE` auf einem Space mit `status === 'ARCHIVED'`.
- `423 Locked` (`{ fehler: ..., code: 'SPACE_LOCKED', lockOwnerNode, lockExpiresAt }`): bei schreibenden Requests auf einem ausgecheckten Space (`status === 'LOCKED'`).

---

## 5. UI- & Informationsarchitektur (3-Zonen-Layout)

### URL-Struktur (Client-Routing)
- `/` — Persönliches Dashboard („Mein Bereich“ mit `ui:home-widget`s, Meine Spaces & persönlichen Bereichen)
- `/modules/:pluginId/*` — Persönliche App-Ansicht im `user`-Scope (z. B. mein Playbook, mein aggregierter Kalender)
- `/spaces/new` — 2-Schritt-Space-Anlage-Assistent (Name, Art, optional Parent-Space bis Tiefe 3, dynamische Starter-Vorlagen via `/api/v3/spaces/starter-templates`)
- `/spaces/:spaceId` — Space-Übersicht (Dashboard-Widgets, Arbeitsbereiche & Unter-Spaces)
- `/spaces/:spaceId/modules/:pluginId/*` — Fachmodul im Space-Kontext
- `/spaces/:spaceId/members` — Mitglieder-Ansicht (lesbar gemäß `memberListVisibility`)
- `/spaces/:spaceId/settings[/:panel]` — Space-Einstellungen & `ui:space-panel`s (z. B. `org-admin`, `storage`)
- `/settings/account[/:panel]` — Persönliche Kontoeinstellungen, Sicherheit, Theme, `ui:account-panel`s
- `/admin/system[/:panel]` — Systemadministration & `ui:system-panel`s (`plugin-store`, `storage`, `org-admin`, Analytics)
- `/guest/:pluginId/:token[/*]` — Ablenkungsfreie Gast-Shell ohne Seitenleiste für QR-/Token-Gastzugriffe

### 3-Zonen-Aufbau (Desktop)
1. **Zone 1 — Globale Kopfleiste:** Brand-Link (`/`), Seitenleisten-Toggle (`Strg/Cmd+B`), zentrale Suche (`⌘K`), Benachrichtigungsglocke, Benutzermenü (Einstellungen, System-Administration falls Sysadmin, Abmelden).
2. **Zone 2 — Persistente linke Kontext-Seitenleiste:**
   - **2A — Kontext-Switcher:** Kompakter Popover zwischen „Mein Bereich“, zuletzt besuchten Spaces und dem 4-stufigen Space-Baum (inkl. Suchfilter ab 5 Spaces) + Button „Neuen Space erstellen“ (`/spaces/new`).
   - **2B — Fachliche Themen-Navigation (bzw. 3-teilige Einstellungen):** Gruppiert nach `navigation.section` (`overview`, `organisation`, `tactics`, `creation`, `members`, `community`, `tools`). Leere Sektionen werden ausgeblendet. Keine technischen Plugin-IDs sichtbar.
   - **2C — Unter-Spaces:** Direkte Sprungliste der Kind-Spaces des aktuellen Spaces (inkl. `+ Neu` für `SPACE_ADMIN` bei `depth < 3`).
   - **2D — Fixierter Fußbereich:** Direkter Link zu Space-Einstellungen (`/spaces/:spaceId/settings`) für `SPACE_ADMIN` bzw. „Neuen Space erstellen“.
3. **Zone 3 — Hauptarbeitsbereich:** Hierarchischer Breadcrumb-Pfad (`Verein › Team › Unit › Bereich`), ggf. Status-Banner (`ARCHIVED` / `LOCKED` / Speicher-Soft-Limit), Inline-Subtabs bei eingeklappter Seitenleiste, Plugin-Content (`standard` oder `wide`).

### Mobile-Verhalten (`< lg`)
- Kontext-Switcher öffnet über den kompakten Header-Trigger als **Bottom-Sheet** mit Space-Baum.
- Max. **4 Bottom-Tabs** (`Übersicht`, bis zu 2 aktive Bereiche bzw. `Mitglieder`, und `Mehr` für Drawer mit allen Bereichen, Unter-Spaces und Einstellungen).
- Kompakte TopBar (`56px`) + Bottom-Bar (`56px`), volle Touch-Zielgrößen, kein horizontales Überlaufen.
