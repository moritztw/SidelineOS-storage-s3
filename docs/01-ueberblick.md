---
title: "Überblick"
description: "S3-kompatibler Storage-Driver (AWS S3, Cloudflare R2, MinIO, Garage) mit Multi-Pool BYO-Self-Service für SidelineOS."
section: ueberblick
order: 10
pluginId: "storage-s3"
category: "core"
audience:
  - user
  - admin
  - developer
---

# S3 Storage Driver (`storage-s3`) – Überblick

`SidelineOS-storage-s3` ist das offizielle **S3-Storage-Driver-Plugin** (`driverId: "s3"`) für das zentrale Basis-Plugin **`SidelineOS-storage`** und **`SidelineOS-core` ab v0.3.0** (`@sidelineos/plugin-sdk` v3.0).

Es kapselt sämtliche S3-kompatiblen Speicheroperationen (`@aws-sdk/client-s3` und `@aws-sdk/s3-request-presigner`) vollständig außerhalb des Cores und stellt sowohl zentrale System-Nodes als auch mandantenisolierte Self-Service-BYO-Buckets (Bring Your Own Storage) bereit.

## Kernfunktionen

- **Anbieterneutraler S3-Driver (`driverId: "s3"`):** Unterstützt **AWS S3**, **Cloudflare R2**, **Hetzner Object Storage**, **MinIO**, **Garage** sowie beliebige S3-kompatible Endpoints (Path-Style & Virtual-Host-Style).
- **Direkte Presigned Transfers & Multipart-Uploads:** Große Mediendateien (z. B. Spielvideos) werden direkt zwischen Browser und S3-Bucket übertragen, ohne den SidelineOS-Server als Flaschenhals zu belasten.
- **Multi-Pool BYO-Self-Service (`supportsSelfService: true`):** Spaces (`space:<spaceId>`) und einzelne Benutzer (`user:<userUuid>`) können über `SidelineOS-storage` beliebig viele eigene S3-Buckets anbinden (z. B. schnellen R2-Hot-Pool plus günstigen Archiv-Pool).
- **Strenge Sicherheit:** Serverseitige AES-256-GCM-Verschlüsselung aller Zugangsdaten, DNS-SSRF-Schutz gegen interne/private Netze und strikte Scope-Isolation je `owner_scope`.

## Abgrenzung zu `SidelineOS-storage`

| Zuständigkeit | `SidelineOS-storage` (Basis-Plugin) | `SidelineOS-storage-s3` (Driver) |
|---|---|---|
| Quotas, Soft-/Hard-Limits & Verbrauchsabgleich | Ja | Nein |
| Multi-Pool-Routing & Objekt-Standort-Registry | Ja | Nein |
| 2-Ebenen-Migrationen (In-Scope-Tiering & Cross-Scope-Kopie) | Ja | Nein |
| Self-Service-UI für Spaces & Benutzer | Ja | Nein (liefert `configSchema` & Backend-Hooks) |
| S3-Client-Verwaltung, Presigning, Multipart & Bucket-Probes | Nein | Ja |
| System-Admin-Verwaltung von S3-System-Nodes | Nein | Ja (`/admin/system/storage-nodes`) |

## Unterstützte Scopes & Voraussetzungen

- **Plugin-Scope:** `global` (`navigation.surface: "system"`)
- **BYO-Owner-Scopes (via `SidelineOS-storage`):** `space:<spaceId>` und `user:<userUuid>` (beliebig viele Nodes pro Scope)
- **Voraussetzungen:**
  - `SidelineOS-core >= 0.3.0` (`@sidelineos/plugin-sdk` `3.0`)
  - `SidelineOS-storage >= 0.3.0`
  - Freigegebene privilegierte Capability `storage:driver`
