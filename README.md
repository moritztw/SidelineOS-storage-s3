<p align="center">
  <img src="docs/assets/sidelineos-logo.svg" alt="SidelineOS Logo" width="140" />
</p>

# SidelineOS – S3 Storage Driver (`storage-s3`)

> Teil des **[SidelineOS-Ökosystems](https://github.com/moritztw/SidelineOS)** · Kategorie: **`core`** · SDK: **`v3.0`**

Reines S3-Storage-Driver-Plugin (`driverId: "s3"`) für **SidelineOS-Core `>= 0.3.0`** und das Basis-Plugin **`SidelineOS-storage`**. Es bindet AWS S3, Cloudflare R2, Hetzner Object Storage, MinIO und Garage über das offizielle `StorageDriverAdapter`-Interface an – inklusive direkter Presigned/Multipart-Transfers und mandantenisoliertem Multi-Pool BYO-Self-Service.

---

## Zielgruppen

- **Trainer & Spieler:** Nahtlose, schnelle Medien-Uploads und -Downloads direkt über S3-kompatible Speicher sowie optionale Anbindung eigener persönlicher Buckets (`user:<uuid>`).
- **Space- & Vereins-Admins:** Eigene S3-/R2-/Hetzner-Buckets (auch mehrere Pools parallel, z. B. Hot + Archiv) per Self-Service direkt in `SidelineOS-storage` verbinden (`space:<spaceId>`).
- **System-Admins / Entwickler:** Zentrale Verwaltung verschlüsselter System-S3-Nodes (`/admin/system/storage-nodes`), strenger DNS-SSRF-Schutz, AES-256-GCM-Verschlüsselung und sauber entkoppelte Driver-Schnittstelle.

## Abhängigkeiten & Schnittstellen

### Abhängigkeiten
| Abhängigkeit | Version / Typ | Pflicht | Beschreibung |
|---|---|---|---|
| `SidelineOS-core` | `>= 0.3.0` | Ja | Basis-Laufzeit, Unified Space Model & Plugin-Sandbox |
| `@sidelineos/plugin-sdk` | `^3.0.0` | Ja | SDK-v3.0-Vertrag (`StorageDriverAdapter` & BYO-Hooks) |
| `SidelineOS-storage` | `>= 0.3.0` | Ja | Zentrales Storage-Routing, Quotas, Objekt-Registry & Self-Service-UI |

### Bereitgestellte Endpunkte & Erweiterungspunkte (Ausgehend)
| Typ | Pfad / Slot / URI | Beschreibung |
|---|---|---|
| Storage-Driver | `driverId: "s3"` (`storage:driver`) | Datenhandling, Presigned URLs, Multipart & Multi-Pool BYO Self-Service (`testScopedNodeConfig`, `upsertScopedNode`, `deleteScopedNode`) |
| API (`system`) | `/api/v3/plugins/storage-s3/system/*` | System-Node-CRUD, Health-Check, Status & Legacy-Cleanup-Drain |
| Settings-Panel (`system`) | `/admin/system/storage-nodes` | System-S3-Node-Verwaltung & schreibgeschützte BYO-Übersicht |

### Genutzte Core- & Plugin-Schnittstellen (Eingehend)
| Capability / Hook | Pflicht | Zweck |
|---|---|---|
| `db:plugin-schema` | Ja | Eigenes Schema `plugin_storage_s3` (`storage_nodes`, Migrationen `001`–`004`) |
| `ui:system-panel` | Ja | Registrierung des System-Admin-Panels `storage-nodes` |
| `storage:driver` *(privilegiert)* | Ja | Freigabe des S3-Drivers in der Multi-Driver-Registry des Cores |

## Schnellstart

```bash
npm install
npm run lint
npm test
npm run pack:plugin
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
