# SidelineOS Docs-as-Code-Standard (Verbindlich ab v0.3.0 / SDK v3.0)

> **Zweck:** Einheitliche Dokumentations-, README- und Synchronisationsstruktur für `SidelineOS-core` sowie alle offiziellen und Community-Plugin-Repositories.  
> **Zentrales Ziel-Repository:** `https://github.com/moritztw/SidelineOS` (Ordner `content/<slug>/`).

---

## 1. Verbindliche 4-Sektionen-Struktur (`docs/`)

Jedes SidelineOS-Repository (Core und Plugins) pflegt seine Dokumentation direkt im eigenen `docs/`-Verzeichnis in exakt **vier durchnummerierten Hauptsektionen**:

```text
docs/
├── assets/
│   └── sidelineos-logo.svg       # Einheitliches Projekt-Logo (lokal eingebettet)
├── 01-ueberblick.md              # Sektion 01: Überblick
├── 02-nutzer-dokumentation.md    # Sektion 02: Nutzer Dokumentation
├── 03-administration.md          # Sektion 03: Administration
├── 04-entwicklung.md             # Sektion 04: Entwicklung
└── handshakes/                   # Optional (nur Core / Architektur-Übergaben)
```

> **Regel:** Keine fünfte Top-Level-Sektion. Wenn eine Sektion umfangreicher wird (z. B. im Core), dürfen thematische Unterseiten im jeweiligen Unterordner (z. B. `docs/03-administration/proxmox-lxc.md` oder `docs/04-entwicklung/theme-engine.md`) liegen — die Hauptdatei (`01`..`04`) bleibt jedoch immer der zentrale Einstiegspunkt mit sauberer Verlinkung.

### Pflicht-YAML-Frontmatter je Markdown-Datei

Jede Markdown-Datei unter `docs/` (außer interne `handshakes/`-Entwürfe) beginnt mit diesem standardisierten YAML-Frontmatter, damit die zentrale Doku-Site in `moritztw/SidelineOS` Navigation, Titel, Kategorie und Reihenfolge vollautomatisch erzeugen kann:

```yaml
---
title: "Überblick"
description: "Kurze einzeilige Zusammenfassung für Suche und Vorschaukarten."
section: ueberblick # Erlaubt: ueberblick | nutzer | administration | entwicklung
order: 10           # Sortierreihenfolge innerhalb der Sektion (10, 20, 30, ...)
pluginId: "core"    # Exakte Plugin-ID bzw. "core"
category: "core"    # Katalog-Kategorie: core | dev | tactics | creation | organisation | community | data
audience:           # Relevante Zielgruppen
  - user
  - admin
  - developer
---
```

### Inhaltlicher Umfang der 4 Sektionen

| Datei | `section` | Inhalt & Zielgruppe |
|---|---|---|
| `01-ueberblick.md` | `ueberblick` | Zweck des Moduls, Kernfunktionen, Abgrenzung zu anderen Plugins, typische Einsatzszenarien, unterstützte Scopes (`user` / `space` / `global`), Voraussetzungen. |
| `02-nutzer-dokumentation.md` | `nutzer` | Verständliche Endnutzer-Anleitung ohne Technik-Jargon: Erste Schritte, tägliche Workflows, Freigaben/Rollen aus Nutzersicht, Tastenkürzel, häufige Fragen (FAQ). |
| `03-administration.md` | `administration` | Installation, Aktivierung auf System- & Space-Ebene, erforderliche Permissions & privilegierte Capabilities, Konfiguration, Storage/Quotas, Datenschutz/DSGVO, Backup & Upgrade-Hinweise. |
| `04-entwicklung.md` | `entwicklung` | Lokales Setup, Architektur & DB-Schema (`plugin_<slug>`), API-Endpunkte (eingehend/ausgehend), SDK-Hooks (`entitySlots`, `searchEntities`, `grants`, `metrics`), Build/Test/Release-Ablauf. |

---

## 2. Verbindliche `README.md`-Vorlage

Jedes Repository (Core & Plugins) folgt diesem einheitlichen Aufbau:

```markdown
<p align="center">
  <img src="docs/assets/sidelineos-logo.svg" alt="SidelineOS Logo" width="140" />
</p>

# SidelineOS – <Modulname>

> Teil des **[SidelineOS-Ökosystems](https://github.com/moritztw/SidelineOS)** · Kategorie: **`<catalogCategory>`** · SDK: **`v3.0`**

<Prägnante Kurzbeschreibung in 2–3 Sätzen: Welches Problem löst dieses Modul für Sportler, Trainer oder Admins?>

---

## Zielgruppen

- **Trainer & Spieler:** <Nutzen im Alltag>
- **Space- & Vereins-Admins:** <Verwaltungsnutzen>
- **System-Admins / Entwickler:** <Technischer Nutzen / Erweiterbarkeit>

## Abhängigkeiten & Schnittstellen

### Abhängigkeiten
| Abhängigkeit | Version / Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `SidelineOS-core` | `>= 0.3.0` | Ja | Basis-Laufzeit & Unified Space Model |
| `@sidelineos/plugin-sdk` | `^3.0.0` | Ja | SDK-Vertrag |
| `<optionales Plugin>` | `>= 1.0.0` | Nein | Optionales Zusammenspiel (z. B. über `ui:entity-slot`) |

### Bereitgestellte Endpunkte & Erweiterungspunkte (Ausgehend)
| Typ | Pfad / Slot / URI | Beschreibung |
|---|---|---|
| API (`space`) | `/api/v3/plugins/<id>/spaces/:spaceId/*` | Fach-API im Space-Kontext |
| Entity-URI | `sideline://<id>/<entityType>/<id>` | Deep-Link-Ziel |
| Widget / Slot | `ui:home-widget` / `ui:entity-slot` | Einbettung im Core / Host-Modulen |

### Genutzte Core- & Plugin-Schnittstellen (Eingehend)
| Capability / Hook | Pflicht | Zweck |
|---|---|---|
| `db:plugin-schema` | Ja | Eigenes Schema `plugin_<slug>` |
| `storage:space-rw` | Optional | Medien-Ablage im Space-Storage-Pool |
| `grants:manage` | Optional | Lesende Freigaben über Principals |

## Schnellstart

```bash
npm install
npm run lint
npm test
npm run build
```

## Dokumentation

Die vollständige Dokumentation liegt direkt in diesem Repository unter [`docs/`](docs/):

1. [01 – Überblick](docs/01-ueberblick.md)
2. [02 – Nutzer Dokumentation](docs/02-nutzer-dokumentation.md)
3. [03 – Administration](docs/03-administration.md)
4. [04 – Entwicklung](docs/04-entwicklung.md)

## Transparenzhinweis zur Entwicklung

Dieses Repository wurde maßgeblich mit Unterstützung von KI-Werkzeugen entworfen und entwickelt. Der Quellcode wurde bisher nicht vollständig manuell Zeile für Zeile durch Menschen auditiert. Bitte prüfe sicherheitskritische Konfigurationen vor dem produktiven Einsatz und melde Fehler oder Sicherheitslücken gerne als GitHub Issue.

## Lizenz

Veröffentlicht unter der **GNU Affero General Public License v3.0 (AGPL-3.0)** – siehe [`LICENSE`](LICENSE).
```

---

## 3. Automatische Synchronisation (`sync-docs.yml`) & `meta.json`

### Ablauf
1. Bei jedem Push auf `main`, der `docs/**`, `README.md`, `plugin.json` oder `package.json` ändert (sowie manuell via `workflow_dispatch`), startet `.github/workflows/sync-docs.yml`.
2. Der Workflow erzeugt im temporären Export-Verzeichnis automatisch eine `meta.json` aus `plugin.json` (bei Plugins) bzw. `package.json` (bei `SidelineOS-core`):
   ```json
   {
     "slug": "core",
     "pluginId": "core",
     "name": "SidelineOS Core",
     "version": "0.3.0",
     "sdkVersion": "3.0",
     "catalogCategory": "core",
     "repository": "moritztw/SidelineOS-core",
     "syncedAt": "2026-01-01T00:00:00Z"
   }
   ```
3. Der Workflow checkt das zentrale Ziel-Repository `moritztw/SidelineOS` aus und spiegelt den Stand per **`rsync -a --delete`** in `content/<slug>/`.
   - **Keine Geisterseiten:** Gelöschte oder umbenannte Dokumente im Quell-Repo werden dank `--delete` automatisch auch im Ziel-Repo entfernt.
   - `README.md` wird als `content/<slug>/README.md` mitgespiegelt, und der gesamte Inhalt von `docs/` (inkl. `assets/`) landet strukturiert unter `content/<slug>/docs/`.
4. Gibt es keine Änderungen (`git diff --staged --quiet`), beendet sich der Workflow sauber ohne leeren Commit.

### Einrichtung des GitHub-Secrets (`DOCS_SYNC_TOKEN`)
1. In GitHub unter **Settings → Developer settings → Personal access tokens → Fine-grained tokens** einen Token erstellen:
   - **Repository access:** *Only select repositories* → ausschließlich `moritztw/SidelineOS`.
   - **Repository permissions:** `Contents: Read and write` (sonst keine Rechte).
2. Den Token in jedem Quell-Repository (oder einmalig auf Organisationsebene) als Secret **`DOCS_SYNC_TOKEN`** hinterlegen.
3. Optional für Plugin-Repos: In `.github/workflows/sync-docs.yml` einfach `DOC_SLUG` auf die Plugin-ID (z. B. `calendar`, `video`, `playbook`) setzen — der restliche Workflow ist 1:1 wiederverwendbar.
