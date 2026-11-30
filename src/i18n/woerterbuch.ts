import type { UnterstuetzteSprache } from '@sidelineos/plugin-sdk';

const WOERTERBUCH = {
  de: {
    // Panels & headings
    nodesTitle: 'Storage-Nodes (S3 / R2 / MinIO / Garage)',
    nodesSubtitle:
      'Verwaltet S3-kompatible Speicher-Nodes mit AES-256-GCM-verschlüsselten Zugangsdaten, Multi-Node-Routing und automatischer Cleanup-Queue.',
    quotasTitle: 'Vereins-Speicher-Quotas & Migration',
    quotasSubtitle:
      'Konfiguriert Club-Kontingente in GiB, gleicht den exakten Objektverbrauch per ListObjectsV2 ab und migriert Vereine verlustfrei zwischen Nodes.',

    // Metrics
    metricTotalNodes: 'Konfigurierte Nodes',
    metricActiveNodes: 'Aktive Nodes',
    metricDefaultNode: 'Standard-Node',
    metricCleanupQueue: 'Cleanup-Queue',
    metricClubsTotal: 'Vereine gesamt',
    metricStorageUsed: 'Belegter Speicher',
    metricQuotaAllocated: 'Zugewiesene Quota',
    metricLimitAlerts: 'Warnung / Stopp',
    noneConfigured: 'Nicht gesetzt',

    // Capability warnings
    capabilityMissingTitle: 'Privilegierte Capabilities noch nicht vollständig freigegeben',
    capabilityMissingDesc:
      'Bitte genehmige fehlende Capabilities im SidelineOS Notfall-Admin unter /admin/system/recovery:',

    // Node table & actions
    addNode: 'Storage-Node hinzufügen',
    editNode: 'Node bearbeiten',
    deleteNode: 'Node löschen',
    testConnection: 'Verbindung testen',
    testingConnection: 'Prüfe HeadBucket…',
    setAsDefault: 'Als Standard',
    refresh: 'Aktualisieren',
    colNodeId: 'Node-ID & Bezeichnung',
    colEndpoint: 'Endpoint & Bucket',
    colCredentials: 'Access Key',
    colStatus: 'Status',
    colActions: 'Aktionen',
    defaultBadge: 'Standard',
    pathStyle: 'Path-Style',
    virtualHostStyle: 'Virtual-Host',
    emptyNodesTitle: 'Noch keine Storage-Nodes angelegt',
    emptyNodesDesc:
      'Lege deinen ersten S3-, Cloudflare-R2-, MinIO- oder Garage-Node an, damit Fach-Plugins presigned Uploads und Downloads über den Core-Storage-Broker nutzen können.',

    // Node form
    presetLabel: 'Anbieter-Vorlage',
    presetAws: 'AWS S3',
    presetR2: 'Cloudflare R2',
    presetMinio: 'MinIO',
    presetGarage: 'Garage',
    presetCustom: 'Eigener S3-Endpoint',
    fieldNodeId: 'Node-ID',
    fieldNodeIdHint: 'Kleinbuchstaben, Ziffern und Bindestriche (z. B. default, garage-eu-1, r2-archive).',
    fieldLabel: 'Anzeigename',
    fieldEndpoint: 'S3-Endpoint-URL',
    fieldRegion: 'Region',
    fieldBucket: 'Bucket-Name',
    fieldAccessKey: 'Access Key ID',
    fieldSecretKey: 'Secret Access Key',
    fieldSecretKeepHint: 'Leer lassen, um bestehende verschlüsselte Zugangsdaten unverändert beizubehalten.',
    fieldForcePathStyle: 'Force Path-Style erzwingen (empfohlen für MinIO & Garage)',
    fieldIsDefault: 'Als Standard-Node für neue Vereine setzen',
    fieldStatus: 'Betriebsstatus',
    statusActive: 'Aktiv (Lesen & Schreiben)',
    statusDraining: 'Draining (Nur Lesen & Cleanup)',
    statusReadonly: 'Schreibgeschützt (Nur Lesen)',
    saveNode: 'Node speichern',
    createNode: 'Node anlegen',
    cancel: 'Abbrechen',
    confirmDeleteNode: 'Diesen Storage-Node wirklich entfernen? Vorhandene Objekte im Bucket bleiben unberührt.',

    // Cleanup Queue
    cleanupTitle: 'Cleanup-Queue (Verzögerte & fehlgeschlagene Löschungen)',
    cleanupSubtitle:
      'Transiente S3-Löschfehler sowie Alt-Objekte nach Node-Migrationen werden automatisch mit exponentiellem Backoff erneut verarbeitet.',
    processCleanupNow: 'Queue jetzt verarbeiten',
    processingCleanup: 'Verarbeite Queue…',
    emptyCleanup: 'Die Cleanup-Queue ist leer. Alle geplanten Löschungen wurden erfolgreich abgeschlossen.',
    colObjectKey: 'Node & Objekt-Schlüssel',
    colAttempts: 'Versuche',
    colNextRetry: 'Nächster Versuch',
    colLastError: 'Letzter Fehler',
    dueNow: 'Fällig',
    scheduled: 'Geplant',
    removeEntry: 'Verwerfen',

    // Quotas table & actions
    searchClubsPlaceholder: 'Verein nach Name, Slug oder Node suchen…',
    filterAll: 'Alle',
    filterUnconfigured: 'Kein Limit',
    filterWarning: 'Warnung',
    filterHardLimit: 'Upload-Stopp',
    filterUnlimited: 'Unbegrenzt',
    colClub: 'Verein',
    colAssignedNode: 'Zugewiesener Node',
    colUsage: 'Belegung & Quota',
    colSoftLimit: 'Soft-Limit',
    colQuotaStatus: 'Zustand',
    statusNominal: 'Normal',
    statusWarning: 'Soft-Limit',
    statusHardLimit: '100 % Stopp',
    statusUnlimited: 'Unbegrenzt',
    statusUnconfigured: 'Kein Limit (Standard ausstehend)',
    editQuota: 'Quota',
    applyDefaultSingle: 'Standard setzen',
    reconcileUsage: 'Abgleichen',
    reconciling: 'Zähle Objekte…',
    migrateNode: 'Migrieren',
    emptyClubsTitle: 'Keine Vereine gefunden',
    emptyClubsDesc: 'Für den aktuellen Filter wurden keine Vereine zurückgegeben.',

    // Global default quota bar
    defaultQuotaTitle: 'Globale Standard-Quota (Vereins-Speicherpool)',
    defaultQuotaDesc:
      'Definiert das Standard-Limit in MB oder GB für Vereine ohne eigenes Kontingent (gilt für den gemeinsamen Vereins- und Videospeicher).',
    defaultQuotaSave: 'Standard speichern',
    defaultQuotaSaving: 'Speichere…',
    defaultQuotaUnconfiguredBanner: 'Vereine ohne absolutes Limit im Core gefunden',
    defaultQuotaApplyAll: 'Standard-Quota anwenden',
    defaultQuotaApplyConfirm: 'Standard-Quota wirklich auf alle unkonfigurierten Vereine anwenden?',
    defaultQuotaApplyYes: 'Jetzt anwenden',

    // Quota Modal
    quotaModalTitle: 'Speicher-Quota festlegen',
    quotaModeLabel: 'Limit-Modus',
    quotaModeLimited: 'Begrenzt (MB / GB)',
    quotaModeUnlimited: 'Bewusst unbegrenzt',
    quotaUnconfiguredHint:
      'Für diesen Verein ist im Core noch kein absolutes Limit hinterlegt (bisher als „Unbegrenzt“ angezeigt). Das Feld ist mit der globalen Standard-Quota vorbelegt.',
    quotaAbsoluteLabel: 'Absolutes Speicherlimit',
    quotaUnlimitedNotice:
      'Dieser Verein wird ausdrücklich als unbegrenzt markiert. Das Upload-Hard-Limit (100 %) ist deaktiviert; es greift keine automatische Standard-Quota.',
    quotaPreviewLabel: 'Effektive Grenzen (Vereins- & Videospeicher)',
    quotaSoftLimitLabel: 'Soft-Limit-Warnschwelle (%)',
    quotaSoftLimitHint:
      'Zwischen 50 % und 99 % (Standard: 90 %). Ab diesem Wert zeigt SidelineOS-Core ein Warnbanner an; bei 100 % werden neue Uploads gestoppt.',
    saveQuota: 'Quota speichern',

    // Migration Modal
    migrationModalTitle: 'Verein auf anderen Storage-Node migrieren',
    migrationModalDesc:
      'Kopiert alle Objekte unter clubs/<clubId>/ per Stream-Copy mit ETag-/Größen-Verifikation, schaltet den Club danach atomar um und plant die alten Objekte verzögert in der Cleanup-Queue ein.',
    migrationSourceNode: 'Quell-Node',
    migrationTargetNode: 'Ziel-Node (nur aktive Nodes)',
    migrationDelayLabel: 'Cleanup-Verzögerung auf Quell-Node (Minuten)',
    migrationDelayHint:
      'Alt-Objekte bleiben für diesen Zeitraum als Sicherheitsnetz auf dem Quell-Node, bevor die Cleanup-Queue sie entfernt.',
    migrationStart: 'Migration starten',
    migrationRunning: 'Migriere & verifiziere Objekte…',
    noEligibleTargetNodes: 'Es ist kein weiterer aktiver Ziel-Node verfügbar. Lege zuerst einen zweiten aktiven Storage-Node an.',

    // Job runs
    recentJobsTitle: 'Letzte Hintergrund- & Admin-Jobs',
    emptyJobs: 'Noch keine Verbrauchsabgleiche, Migrationen oder Cleanup-Läufe protokolliert.',
    jobReconcile: 'Abgleich',
    jobMigrate: 'Migration',
    jobCleanup: 'Cleanup',
    jobSucceeded: 'Erfolgreich',
    jobFailed: 'Fehlgeschlagen',
    objectsLabel: 'Objekte',
  },
  en: {
    nodesTitle: 'Storage Nodes (S3 / R2 / MinIO / Garage)',
    nodesSubtitle:
      'Manages S3-compatible storage nodes with AES-256-GCM encrypted credentials, multi-node routing, and automatic cleanup queue.',
    quotasTitle: 'Club Storage Quotas & Migration',
    quotasSubtitle:
      'Configures club quotas in MB/GB, reconciles exact usage via ListObjectsV2, and migrates clubs cleanly between storage nodes.',

    metricTotalNodes: 'Configured Nodes',
    metricActiveNodes: 'Active Nodes',
    metricDefaultNode: 'Default Node',
    metricCleanupQueue: 'Cleanup Queue',
    metricClubsTotal: 'Total Clubs',
    metricStorageUsed: 'Storage Used',
    metricQuotaAllocated: 'Allocated Quota',
    metricLimitAlerts: 'Warning / Hard Stop',
    noneConfigured: 'Not set',

    capabilityMissingTitle: 'Privileged capabilities not yet fully approved',
    capabilityMissingDesc:
      'Please approve the missing capabilities in SidelineOS Recovery Admin at /admin/system/recovery:',

    addNode: 'Add Storage Node',
    editNode: 'Edit Node',
    deleteNode: 'Delete Node',
    testConnection: 'Test Connection',
    testingConnection: 'Testing HeadBucket…',
    setAsDefault: 'Set Default',
    refresh: 'Refresh',
    colNodeId: 'Node ID & Label',
    colEndpoint: 'Endpoint & Bucket',
    colCredentials: 'Access Key',
    colStatus: 'Status',
    colActions: 'Actions',
    defaultBadge: 'Default',
    pathStyle: 'Path-Style',
    virtualHostStyle: 'Virtual-Host',
    emptyNodesTitle: 'No storage nodes configured yet',
    emptyNodesDesc:
      'Add your first AWS S3, Cloudflare R2, MinIO, or Garage node so plugins can perform presigned uploads and downloads through the Core Storage Broker.',

    presetLabel: 'Provider Preset',
    presetAws: 'AWS S3',
    presetR2: 'Cloudflare R2',
    presetMinio: 'MinIO',
    presetGarage: 'Garage',
    presetCustom: 'Custom S3 Endpoint',
    fieldNodeId: 'Node ID',
    fieldNodeIdHint: 'Lowercase letters, digits, and hyphens (e.g. default, garage-eu-1, r2-archive).',
    fieldLabel: 'Display Label',
    fieldEndpoint: 'S3 Endpoint URL',
    fieldRegion: 'Region',
    fieldBucket: 'Bucket Name',
    fieldAccessKey: 'Access Key ID',
    fieldSecretKey: 'Secret Access Key',
    fieldSecretKeepHint: 'Leave empty to keep existing encrypted credentials unchanged.',
    fieldForcePathStyle: 'Force path-style URLs (recommended for MinIO & Garage)',
    fieldIsDefault: 'Set as default node for new clubs',
    fieldStatus: 'Operational Status',
    statusActive: 'Active (Read & Write)',
    statusDraining: 'Draining (Read & Cleanup only)',
    statusReadonly: 'Read-Only',
    saveNode: 'Save Node',
    createNode: 'Create Node',
    cancel: 'Cancel',
    confirmDeleteNode: 'Delete this storage node configuration? Objects stored in the remote bucket will remain untouched.',

    cleanupTitle: 'Cleanup Queue (Delayed & Retried Deletions)',
    cleanupSubtitle:
      'Transient S3 delete failures and legacy objects after node migrations are retried automatically with exponential backoff.',
    processCleanupNow: 'Process Queue Now',
    processingCleanup: 'Processing Queue…',
    emptyCleanup: 'The cleanup queue is empty. All scheduled object deletions have completed.',
    colObjectKey: 'Node & Object Key',
    colAttempts: 'Attempts',
    colNextRetry: 'Next Retry',
    colLastError: 'Last Error',
    dueNow: 'Due',
    scheduled: 'Scheduled',
    removeEntry: 'Dismiss',

    searchClubsPlaceholder: 'Search club by name, slug, or node…',
    filterAll: 'All',
    filterUnconfigured: 'No Limit',
    filterWarning: 'Warning',
    filterHardLimit: 'Hard Limit',
    filterUnlimited: 'Unlimited',
    colClub: 'Club',
    colAssignedNode: 'Assigned Node',
    colUsage: 'Usage & Quota',
    colSoftLimit: 'Soft Limit',
    colQuotaStatus: 'State',
    statusNominal: 'Nominal',
    statusWarning: 'Soft Limit',
    statusHardLimit: '100% Stop',
    statusUnlimited: 'Unlimited',
    statusUnconfigured: 'No limit (default pending)',
    editQuota: 'Quota',
    applyDefaultSingle: 'Apply Default',
    reconcileUsage: 'Reconcile',
    reconciling: 'Scanning objects…',
    migrateNode: 'Migrate',
    emptyClubsTitle: 'No clubs found',
    emptyClubsDesc: 'No clubs matched the current filter.',

    defaultQuotaTitle: 'Global Default Quota (Shared Club Pool)',
    defaultQuotaDesc:
      'Defines the default absolute limit in MB or GB for clubs without an explicit quota (applies to club and video storage).',
    defaultQuotaSave: 'Save Default',
    defaultQuotaSaving: 'Saving…',
    defaultQuotaUnconfiguredBanner: 'clubs without an absolute limit in Core',
    defaultQuotaApplyAll: 'Apply Default Quota',
    defaultQuotaApplyConfirm: 'Apply the default quota to all unconfigured clubs now?',
    defaultQuotaApplyYes: 'Apply Now',

    quotaModalTitle: 'Configure Storage Quota',
    quotaModeLabel: 'Limit Mode',
    quotaModeLimited: 'Limited (MB / GB)',
    quotaModeUnlimited: 'Explicitly Unlimited',
    quotaUnconfiguredHint:
      'This club currently has no absolute limit set in Core (previously displayed as "Unlimited"). Pre-filled with the global default quota.',
    quotaAbsoluteLabel: 'Absolute Storage Limit',
    quotaUnlimitedNotice:
      'This club will be marked explicitly unlimited. The 100% upload hard stop is disabled and the default quota will not overwrite it.',
    quotaPreviewLabel: 'Effective Limits (Club & Video Storage)',
    quotaSoftLimitLabel: 'Soft-Limit Warning Threshold (%)',
    quotaSoftLimitHint:
      'Between 50% and 99% (default: 90%). Core shows a warning banner above this threshold and blocks new uploads at 100%.',
    saveQuota: 'Save Quota',

    migrationModalTitle: 'Migrate Club to Another Storage Node',
    migrationModalDesc:
      'Streams and copies every object under clubs/<clubId>/ with ETag and size verification, atomically switches the club node, and queues old objects for delayed cleanup.',
    migrationSourceNode: 'Source Node',
    migrationTargetNode: 'Target Node (active nodes only)',
    migrationDelayLabel: 'Source Cleanup Delay (minutes)',
    migrationDelayHint:
      'Source objects remain untouched for this grace period before the cleanup queue removes them.',
    migrationStart: 'Start Migration',
    migrationRunning: 'Migrating & verifying objects…',
    noEligibleTargetNodes: 'No other active target node is available. Add a second active storage node first.',

    recentJobsTitle: 'Recent Storage & Maintenance Jobs',
    emptyJobs: 'No reconciliation, migration, or cleanup runs recorded yet.',
    jobReconcile: 'Reconcile',
    jobMigrate: 'Migrate',
    jobCleanup: 'Cleanup',
    jobSucceeded: 'Succeeded',
    jobFailed: 'Failed',
    objectsLabel: 'objects',
  },
} as const;

export type StorageTranslationKey = keyof (typeof WOERTERBUCH)['de'];

export function createStorageTranslator(locale: UnterstuetzteSprache = 'de') {
  const dict = locale === 'en' ? WOERTERBUCH.en : WOERTERBUCH.de;
  return (key: StorageTranslationKey): string => dict[key];
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '—';
  const abs = Math.abs(bytes);
  const sign = bytes < 0 ? '-' : '';
  if (abs < 1024) return `${sign}${Math.round(abs)} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let value = abs / 1024;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  const formatted = value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2);
  return `${sign}${formatted} ${units[idx]}`;
}
