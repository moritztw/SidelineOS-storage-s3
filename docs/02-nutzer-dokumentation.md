---
title: "Nutzer Dokumentation"
description: "Wie Space-Admins und Benutzer eigene S3-kompatible Buckets (BYO) über SidelineOS-storage anbinden und nutzen."
section: nutzer
order: 20
pluginId: "storage-s3"
category: "core"
audience:
  - user
  - admin
---

# Nutzer Dokumentation – Eigene S3-Buckets (BYO) nutzen

Als normaler Benutzer oder Space-Admin arbeitest du nicht direkt in den technischen Einstellungen von `storage-s3`, sondern bequem in den Speicher-Einstellungen von **`SidelineOS-storage`**:

- **Persönlicher Speicher:** Kontoeinstellungen → *Speicher* (`/settings/account`)
- **Space-Speicher (Verein, Team, Unit):** Space-Einstellungen → *Speicher* (`/spaces/<spaceId>/settings`)

Sobald `SidelineOS-storage-s3` installiert und freigegeben ist, steht dir dort automatisch der Speichertyp **„S3 / R2 / MinIO / Garage“** zur Auswahl.

## Eigenen S3-Bucket verbinden

1. Öffne die Speicher-Einstellungen deines Kontos oder Spaces und wähle **Eigenen Speicher hinzufügen**.
2. Wähle den Driver **S3 / R2 / MinIO / Garage** aus.
3. Fülle die angezeigten Konfigurationsfelder aus:
   - **S3-Endpoint-URL (HTTPS):** Öffentliche `https://`-Adresse deines S3-Anbieters (z. B. `https://<account-id>.r2.cloudflarestorage.com` oder `https://fsn1.your-objectstorage.com`).
   - **Region:** Region des Buckets (bei Cloudflare R2: `auto`, bei Hetzner z. B. `fsn1`, bei AWS z. B. `eu-central-1`).
   - **Bucket-Name:** Exakter Name deines angelegten Buckets.
   - **Access Key ID & Secret Access Key:** API-Zugangsdaten mit Lese-, Schreib-, List- und Löschrechten (`GetObject`, `PutObject`, `DeleteObject`, `ListBucket`).
   - **Force Path-Style:** Für Cloudflare R2, MinIO und Garage aktiviert lassen; für klassisches AWS S3 optional deaktivieren.
4. Starte den **Verbindungstest**: SidelineOS prüft automatisch Erreichbarkeit, Schreib-, Lese- und Löschrechte anhand einer kurzlebigen Testdatei unter `spaces/<spaceId>/.sidelineos-probe-*` bzw. `users/<userUuid>/.sidelineos-probe-*` und entfernt diese sofort wieder.
5. Speichere die Verbindung. Dein neuer Pool steht nun sofort für Uploads oder Migrationen bereit.

## Mehrere Buckets (Multi-Pool) betreiben

Ein Space oder ein Benutzerkonto darf **beliebig viele** eigene S3-Buckets gleichzeitig einbinden – zum Beispiel einen schnellen Cloudflare-R2-Bucket für aktuelle Spielvideos und einen günstigen Archiv-Bucket für ältere Saisons. Bestehende Dateien lassen sich anschließend direkt über `SidelineOS-storage` zwischen deinen Pools verschieben.

## Häufige Fragen (FAQ)

### Warum schlägt der Verbindungstest mit „Zugriff verweigert (403)“ fehl?
Der hinterlegte API-Schlüssel benötigt die Rechte `ListBucket`, `GetObject`, `PutObject` und `DeleteObject` auf den angegebenen Bucket. Bei Cloudflare R2 muss das API-Token mindestens die Berechtigung **Object Read & Write** für den jeweiligen Bucket besitzen.

### Warum wird meine `http://`- oder lokale IP-Adresse abgelehnt?
Aus Sicherheitsgründen (SSRF-Schutz) akzeptiert der Self-Service-Modus ausschließlich öffentliche **`https://`**-Endpoints. Interne Adressen (`localhost`, `10.x.x.x`, `192.168.x.x`, `169.254.x.x` usw.) werden serverseitig blockiert.

### Werden meine Dateien gelöscht, wenn ich einen BYO-Node trenne?
Nein. Beim Entfernen einer Node-Verbindung wird lediglich die Konfiguration in SidelineOS gelöscht (und erst dann erlaubt, wenn keine registrierten Objekte mehr darauf verweisen). Objekte im externen S3-Bucket bleiben unberührt.

### Muss ich beim Bearbeiten eines Nodes meinen Secret Access Key erneut eingeben?
Nein. Wenn du lediglich Name, Endpoint oder Region anpasst und das Secret-Feld leer lässt, bleiben die bestehenden verschlüsselten Zugangsdaten unverändert erhalten.
