import type { UnterstuetzteSprache } from '@sidelineos/plugin-sdk';

const WOERTERBUCH = {
  de: {
    // Panel & headings
    nodesTitle: 'S3-Storage-Nodes (AWS S3 / R2 / MinIO / Garage)',
    nodesSubtitle:
      'Stellt S3-kompatible Speicher-Nodes über den Storage-Driver „s3“ für SidelineOS-storage bereit. Zugangsdaten werden serverseitig mit AES-256-GCM verschlüsselt.',

    // Metrics
    metricTotalNodes: 'System-Nodes',
    metricActiveNodes: 'Aktive System-Nodes',
    metricDefaultNode: 'Standard-Node',
    metricDriverInterface: 'Driver-Schnittstelle',
    driverCapabilitiesSummary: 'Presigned URLs · Multipart · BYO Self-Service',
    noneConfigured: 'Nicht gesetzt',

    // BYO Self-Service Read-Only Section
    byoNodesTitle: 'BYO-Storage-Nodes (Spaces & Benutzer)',
    byoNodesSubtitle:
      'Diese S3-Nodes wurden per Self-Service über SidelineOS-storage angelegt. Ein Space oder Benutzer kann mehrere BYO-Pools betreiben; sie werden hier ausschließlich schreibgeschützt angezeigt.',
    byoEmptyNotice:
      'BYO Self-Service ist aktiv (driverId: s3). Space- und benutzereigene S3-Nodes werden von Berechtigten direkt in SidelineOS-storage angelegt und erscheinen hier anschließend schreibgeschützt.',
    byoReadOnlyTag: 'Nur Lesen',
    colOwnerScope: 'Eigentümer-Scope',
    byoScopeSpace: 'Space',
    byoScopeUser: 'Benutzer',

    // Central Storage & Quotas notice
    centralStorageNoticeTitle: 'Quotas, Verbrauchsabgleich & Multi-Pool-Migrationen',
    centralStorageNoticeDesc:
      'Dieses Plugin bindet ausschließlich S3-kompatible Nodes als Storage-Driver (driverId: s3) an. Space- & Benutzer-Quotas, Pool-Zuordnungen, Verbrauchsabgleiche und Migrationen werden zentral im Basis-Plugin „Storage & Quotas“ verwaltet.',
    centralStorageNoticeLink: 'Zu Storage & Quotas öffnen',

    // Capability warnings
    capabilityMissingTitle: 'Storage-Driver-Capability noch nicht freigegeben',
    capabilityMissingDesc:
      'Bitte genehmige die Capability „storage:driver“ im SidelineOS Notfall-Admin unter /admin/system/recovery, damit SidelineOS-storage diesen Driver ansprechen kann:',

    // Node table & actions
    addNode: 'S3-Node hinzufügen',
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
    emptyNodesTitle: 'Noch keine S3-Storage-Nodes angelegt',
    emptyNodesDesc:
      'Lege deinen ersten AWS-S3-, Cloudflare-R2-, MinIO- oder Garage-Node an, damit SidelineOS-storage diesen Driver für Uploads, Downloads und Migrationen nutzen kann.',

    // Node form
    presetLabel: 'Anbieter-Vorlage',
    presetAws: 'AWS S3',
    presetR2: 'Cloudflare R2',
    presetMinio: 'MinIO',
    presetGarage: 'Garage',
    presetCustom: 'Eigener S3-Endpoint',
    fieldNodeId: 'Node-ID',
    fieldNodeIdHint:
      'Kleinbuchstaben, Ziffern und Bindestriche (z. B. garage-eu-1, r2-archive). Wird im Core als s3:<nodeId> adressiert.',
    fieldLabel: 'Anzeigename',
    fieldEndpoint: 'S3-Endpoint-URL',
    fieldRegion: 'Region',
    fieldBucket: 'Bucket-Name',
    fieldAccessKey: 'Access Key ID',
    fieldSecretKey: 'Secret Access Key',
    fieldSecretKeepHint:
      'Leer lassen, um bestehende verschlüsselte Zugangsdaten unverändert beizubehalten.',
    fieldForcePathStyle: 'Force Path-Style erzwingen (empfohlen für MinIO & Garage)',
    fieldIsDefault: 'Als Standard-Node dieses Drivers setzen',
    fieldStatus: 'Betriebsstatus',
    statusActive: 'Aktiv (Lesen & Schreiben)',
    statusDraining: 'Draining (Nur Lesen & Cleanup)',
    statusReadonly: 'Schreibgeschützt (Nur Lesen)',
    saveNode: 'Node speichern',
    createNode: 'Node anlegen',
    cancel: 'Abbrechen',
    confirmDeleteNode:
      'Diesen S3-Storage-Node wirklich entfernen? Vorhandene Objekte im Remote-Bucket bleiben unberührt.',

    // Legacy Cleanup Queue (only visible if v1.x leftovers remain)
    cleanupTitle: 'Legacy-Cleanup-Queue (Altbestand aus v1.x)',
    cleanupSubtitle:
      'Es befinden sich noch offene Löschaufträge aus einer früheren Version dieses Plugins in der lokalen Warteschlange. Nach dem Leeren blendet sich dieser Bereich automatisch aus; neue Retries verwaltet SidelineOS-storage.',
    processCleanupNow: 'Restbestand jetzt abarbeiten',
    processingCleanup: 'Verarbeite Restbestand…',
    colObjectKey: 'Node & Objekt-Schlüssel',
    colAttempts: 'Versuche',
    colNextRetry: 'Nächster Versuch',
    colLastError: 'Letzter Fehler',
    dueNow: 'Fällig',
    scheduled: 'Geplant',
    removeEntry: 'Verwerfen',
  },
  en: {
    nodesTitle: 'S3 Storage Nodes (AWS S3 / R2 / MinIO / Garage)',
    nodesSubtitle:
      'Provides S3-compatible storage nodes to SidelineOS-storage via the "s3" storage driver. Credentials are encrypted server-side using AES-256-GCM.',

    metricTotalNodes: 'System Nodes',
    metricActiveNodes: 'Active System Nodes',
    metricDefaultNode: 'Default Node',
    metricDriverInterface: 'Driver Interface',
    driverCapabilitiesSummary: 'Presigned URLs · Multipart · BYO Self-Service',
    noneConfigured: 'Not set',

    byoNodesTitle: 'BYO Storage Nodes (Spaces & Users)',
    byoNodesSubtitle:
      'These S3 nodes were provisioned via Self-Service in SidelineOS-storage. Spaces and users can attach multiple BYO pools; they are shown read-only here and managed exclusively by their owners.',
    byoEmptyNotice:
      'BYO Self-Service is enabled (driverId: s3). Space- and user-owned S3 nodes are managed directly in SidelineOS-storage and will appear here read-only.',
    byoReadOnlyTag: 'Read-Only',
    colOwnerScope: 'Owner Scope',
    byoScopeSpace: 'Space',
    byoScopeUser: 'User',

    centralStorageNoticeTitle: 'Quotas, Usage Reconciliation & Multi-Pool Migrations',
    centralStorageNoticeDesc:
      'This plugin acts purely as the S3 storage driver (driverId: s3). Space & user quotas, pool routing, usage reconciliation, and migrations are managed centrally in the "Storage & Quotas" base plugin.',
    centralStorageNoticeLink: 'Open Storage & Quotas',

    capabilityMissingTitle: 'Storage driver capability not yet approved',
    capabilityMissingDesc:
      'Please approve the "storage:driver" capability in SidelineOS Recovery Admin at /admin/system/recovery so SidelineOS-storage can route to this driver:',

    addNode: 'Add S3 Node',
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
    emptyNodesTitle: 'No S3 storage nodes configured yet',
    emptyNodesDesc:
      'Add your first AWS S3, Cloudflare R2, MinIO, or Garage node so SidelineOS-storage can route uploads, downloads, and migrations through this driver.',

    presetLabel: 'Provider Preset',
    presetAws: 'AWS S3',
    presetR2: 'Cloudflare R2',
    presetMinio: 'MinIO',
    presetGarage: 'Garage',
    presetCustom: 'Custom S3 Endpoint',
    fieldNodeId: 'Node ID',
    fieldNodeIdHint:
      'Lowercase letters, digits, and hyphens (e.g. garage-eu-1, r2-archive). Addressed in Core as s3:<nodeId>.',
    fieldLabel: 'Display Label',
    fieldEndpoint: 'S3 Endpoint URL',
    fieldRegion: 'Region',
    fieldBucket: 'Bucket Name',
    fieldAccessKey: 'Access Key ID',
    fieldSecretKey: 'Secret Access Key',
    fieldSecretKeepHint: 'Leave empty to keep existing encrypted credentials unchanged.',
    fieldForcePathStyle: 'Force path-style URLs (recommended for MinIO & Garage)',
    fieldIsDefault: 'Set as default node for this driver',
    fieldStatus: 'Operational Status',
    statusActive: 'Active (Read & Write)',
    statusDraining: 'Draining (Read & Cleanup only)',
    statusReadonly: 'Read-Only',
    saveNode: 'Save Node',
    createNode: 'Create Node',
    cancel: 'Cancel',
    confirmDeleteNode:
      'Delete this S3 storage node configuration? Objects stored in the remote bucket will remain untouched.',

    cleanupTitle: 'Legacy Cleanup Queue (v1.x Leftovers)',
    cleanupSubtitle:
      'Remaining deletion entries from an earlier version of this plugin are still queued locally. Once drained, this section hides automatically; new retries are handled centrally by SidelineOS-storage.',
    processCleanupNow: 'Drain Remaining Entries',
    processingCleanup: 'Draining Queue…',
    colObjectKey: 'Node & Object Key',
    colAttempts: 'Attempts',
    colNextRetry: 'Next Retry',
    colLastError: 'Last Error',
    dueNow: 'Due',
    scheduled: 'Scheduled',
    removeEntry: 'Dismiss',
  },
} as const;

export type StorageTranslationKey = keyof (typeof WOERTERBUCH)['de'];

export function createStorageTranslator(locale: UnterstuetzteSprache = 'de') {
  const dict = locale === 'en' ? WOERTERBUCH.en : WOERTERBUCH.de;
  return (key: StorageTranslationKey): string => dict[key];
}
