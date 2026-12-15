import type {
  PrivilegiertePluginPermission,
  StorageDriverCapabilities,
  StorageDriverNodeStatus,
  StorageNodeOwnerScope,
} from '@sidelineos/plugin-sdk';

export type StorageNodeStatus = StorageDriverNodeStatus;

export type StorageProviderPresetId = 'aws-s3' | 'cloudflare-r2' | 'minio' | 'garage' | 'custom';

/** Datenbankzeile aus `plugin_storage_s3.storage_nodes`. */
export interface StorageNodeRow {
  node_id: string;
  owner_scope?: StorageNodeOwnerScope;
  label: string;
  endpoint: string;
  region: string;
  bucket: string;
  access_key_enc: string;
  secret_key_enc: string;
  force_path_style: boolean;
  is_default: boolean;
  status: StorageNodeStatus;
  created_at: string | Date;
}

/** Öffentliches DTO ohne Klartext-Zugangsdaten. */
export interface StorageNodePublicDTO {
  nodeId: string;
  qualifiedNodeId: string;
  ownerScope: StorageNodeOwnerScope;
  label: string;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyMasked: string;
  hasSecretKey: boolean;
  forcePathStyle: boolean;
  isDefault: boolean;
  status: StorageNodeStatus;
  createdAt: string;
}

/** Eingabe zum Anlegen oder Bearbeiten eines System-S3-Storage-Nodes. */
export interface StorageNodeUpsertInput {
  nodeId: string;
  label: string;
  endpoint: string;
  region?: string;
  bucket: string;
  accessKey?: string;
  secretKey?: string;
  forcePathStyle?: boolean;
  isDefault?: boolean;
  status?: StorageNodeStatus;
}

/** Entschlüsselte Laufzeit-Konfiguration (verlässt niemals den Server). */
export interface ResolvedStorageNodeConfig {
  nodeId: string;
  ownerScope: StorageNodeOwnerScope;
  label: string;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
  isDefault: boolean;
  status: StorageNodeStatus;
}

export interface NodeHealthCheckResult {
  nodeId: string;
  ok: boolean;
  nachricht: string;
  latencyMs: number;
  checkedAt: string;
}

/** Legacy-Cleanup-Queue (v1.x-Altbestand zum kontrollierten Abarbeiten). */
export interface CleanupQueueEntryRow {
  id: string | number;
  node_id: string;
  object_key: string;
  attempts: number;
  last_error: string | null;
  next_retry_at: string | Date;
  created_at: string | Date;
}

export interface CleanupQueueEntryDTO {
  id: string;
  nodeId: string;
  objectKey: string;
  attempts: number;
  lastError: string | null;
  nextRetryAt: string;
  createdAt: string;
  isDue: boolean;
}

export interface CleanupProcessResult {
  processed: number;
  deleted: number;
  failed: number;
  remaining: number;
  errors: Array<{ id: string; nodeId: string; objectKey: string; error: string }>;
}

export interface PluginStatusDTO {
  pluginId: string;
  version: string;
  driverId: string;
  driverLabel: string;
  driverCapabilities: StorageDriverCapabilities;
  supportsSelfService: boolean;
  encryptionKeySource: 'STORAGE_ENCRYPTION_KEY' | 'SESSION_SECRET' | 'EPHEMERAL_FALLBACK';
  capabilities: Partial<Record<PrivilegiertePluginPermission, boolean>>;
  nodeCounts: {
    total: number;
    active: number;
    draining: number;
    readonly: number;
    byoTotal: number;
    byoSpace: number;
    byoUser: number;
  };
  defaultNodeId: string | null;
  pendingCleanupCount: number;
  dueCleanupCount: number;
  envFallbackConfigured: boolean;
}
