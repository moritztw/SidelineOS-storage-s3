---
title: "Administration"
description: "Installation, Capability-Freigabe, System-Nodes, Verschlüsselung, SSRF-Schutz und Upgrade-Hinweise für SidelineOS-storage-s3."
section: administration
order: 30
pluginId: "storage-s3"
category: "core"
audience:
  - admin
---

# Administration – `SidelineOS-storage-s3`

Dieses Handbuch richtet sich an Systemadministratoren von SidelineOS-Instanzen.

## Installation & Aktivierung

### Option A: Automatisches Bootstrapping (empfohlen)
Trage `SidelineOS-storage` und `SidelineOS-storage-s3` gemeinsam in die Core-Umgebungsvariable ein:

```env
CORE_BOOTSTRAP_PLUGINS=https://github.com/moritztw/SidelineOS-storage/releases/latest/download/storage.tar.gz,https://github.com/moritztw/SidelineOS-storage-s3/releases/latest/download/storage-s3.tar.gz
```

### Option B: Manuelle Installation im Notfall-Admin
1. Release-Archiv `storage-s3.tar.gz` von GitHub Releases herunterladen (oder lokal via `npm run pack:plugin` erzeugen).
2. Unter `/admin/system/recovery` hochladen oder per URL installieren.
3. Im Notfall-Admin die privilegierte Capability **`storage:driver`** freigeben.

## Erforderliche Permissions & Capabilities

| Permission | Typ | Zweck |
|---|---|---|
| `db:plugin-schema` | Standard | Isoliertes PostgreSQL-Schema `plugin_storage_s3` |
| `ui:system-panel` | Standard | System-Panel `/admin/system/storage-nodes` |
| `storage:driver` | **Privilegiert** | Registrierung als `driverId: "s3"` für `SidelineOS-storage` |

## System-Nodes verwalten (`/admin/system/storage-nodes`)

Unter **System-Administration → Infrastruktur → S3-Storage-Nodes** verwaltest du die globalen System-Nodes (`owner_scope = 'system'`):

- **Anbieter-Vorlagen:** Voreinstellungen für AWS S3, Cloudflare R2, MinIO, Garage oder eigene Endpoints.
- **Betriebsstatus:**
  - `ACTIVE`: Lesen, Schreiben, Presigned Uploads und Löschen erlaubt.
  - `DRAINING`: Keine neuen Uploads; Lesen und Aufräumen/Migration weiterhin möglich.
  - `READONLY`: Nur Lesezugriff; Schreiben und Löschen gesperrt.
- **Standard-Node:** Genau ein aktiver System-Node dient als Standard-Ziel für den S3-Driver (`s3:<nodeId>`).
- **BYO-Nodes (Nur Lesen):** Vereins-/Space- und benutzereigene BYO-Nodes (`space:*`, `user:*`) erscheinen getrennt in einer schreibgeschützten Übersicht. Sysadmin-Mutationen auf BYO-Nodes werden serverseitig mit `403 BYO_NODE_MANAGED_BY_OWNER` blockiert.
- **Legacy-Cleanup-Queue:** Sollten nach einem Upgrade von `v1.x` noch alte Löschaufträge in `plugin_storage_s3.cleanup_queue` liegen, erscheint automatisch ein Drain-Bereich zum kontrollierten Abarbeiten.

## Sicherheit & Umgebungsvariablen

### Verschlüsselung der S3-Zugangsdaten
Alle `access_key_enc`- und `secret_key_enc`-Werte werden vor dem Speichern mit **AES-256-GCM** verschlüsselt. Der Schlüssel wird per **HKDF-SHA256** aus folgenden Umgebungsvariablen abgeleitet (in dieser Priorität):

1. `STORAGE_ENCRYPTION_KEY` *(empfohlen für Produktion, min. 32 Zeichen)*
2. `SESSION_SECRET` *(Fallback aus SidelineOS-Core)*

> **Wichtig:** Ein Wechsel des Verschlüsselungsschlüssels ohne Neuspeichern der Node-Zugangsdaten macht gespeicherte Credentials unlesbar. Sichere `STORAGE_ENCRYPTION_KEY` bzw. `SESSION_SECRET` stets zusammen mit deinen Datenbank-Backups.

### DNS-SSRF-Schutz für BYO-Endpoints
Alle Self-Service-Endpoints (`testScopedNodeConfig` & `upsertScopedNode`) erzwingen:
- Ausschließlich `https://` (keine eingebetteten URL-Credentials)
- Blockierung von `localhost`, `*.local`, `*.internal` und Cloud-Metadaten-Hosts
- DNS-Auflösung vor Verbindungsaufbau und Blockierung privater/interner IPv4- und IPv6-Bereiche (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `100.64.0.0/10`, `::1`, `fc00::/7`, `fe80::/10`, IPv4-mapped IPv6).
- Nur für lokale Entwicklung kann `ALLOW_INSECURE_BYO_ENDPOINTS=true` gesetzt werden (Standard: `false`).

### Optionaler Kaltstart-Fallback (ENV)
Für frische Instanzen vor der ersten UI-Konfiguration können `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` und `S3_FORCE_PATH_STYLE` als System-Fallback gesetzt werden.

## Datenschutz (DSGVO) & Backup

- `plugin_storage_s3` speichert **keine** personenbezogenen Nutzerdaten, sondern ausschließlich technische Node-Konfigurationen (verschlüsselte Zugangsdaten, Endpoint-URLs, Bucket-Namen und `owner_scope`-Referenzen).
- Alle Migrationen und Tabellen liegen isoliert im Schema `plugin_storage_s3` und werden regulär über das PostgreSQL-Backup des Cores gesichert.

## Upgrade-Hinweise (`v0.2.x → v0.3.0` / SDK v3.0)

1. Zuerst **`SidelineOS-core`** und **`SidelineOS-storage`** auf `v0.3.0` (SDK `3.0`) aktualisieren.
2. Anschließend **`SidelineOS-storage-s3` `v0.3.0`** installieren.
3. Migration **`004_storage_s3_space_owner_scope.sql`** läuft automatisch beim Start und schreibt bestehende BYO-Scopes `club:<id>` verlustfrei auf `space:<id>` um (Core-Migration `004` behält jede `club.id` 1:1 als `space.id` bei). System-Nodes bleiben unverändert erhalten.
