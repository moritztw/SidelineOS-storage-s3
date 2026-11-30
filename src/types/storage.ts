import type { ClubSpeicherStatus, PrivilegiertePluginPermission } from '@sidelineos/plugin-sdk';

export type StorageNodeStatus = 'ACTIVE' | 'DRAINING' | 'READONLY';

export type StorageProviderPresetId = 'aws-s3' | 'cloudflare-r2' | 'minio' | 'garage' | 'custom';

/** Datenbankzeile aus `plugin_storage_s3.storage_nodes`. */
export interface StorageNodeRow {
  node_id: string;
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

/** Öffentliches DTO ohne Klartext-Zugangsdaten (Blueprint §6). */
export interface StorageNodePublicDTO {
  nodeId: string;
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

/** Eingabe zum Anlegen oder Bearbeiten eines Storage-Nodes. */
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

export interface ClubStorageOverviewDTO {
  id: string;
  slug: string;
  name: string;
  speicher: ClubSpeicherStatus;
}

export interface ReconcileClubUsageResult {
  clubId: string;
  nodeId: string;
  prefix: string;
  objectCount: number;
  exactUsedBytes: number;
  previousUsedBytes: number | null;
  deltaBytes: number | null;
  speicher: ClubSpeicherStatus;
  finishedAt: string;
}

export interface MigrateClubNodeResult {
  clubId: string;
  sourceNodeId: string;
  targetNodeId: string;
  prefix: string;
  objectsCopied: number;
  objectsVerified: number;
  totalBytesCopied: number;
  queuedForCleanup: number;
  cleanupDelayMinutes: number;
  speicher: ClubSpeicherStatus;
  finishedAt: string;
}

export interface StorageJobRunRow {
  id: string | number;
  job_type: 'RECONCILE' | 'MIGRATE' | 'CLEANUP';
  club_id: string | null;
  source_node_id: string | null;
  target_node_id: string | null;
  status: 'SUCCEEDED' | 'FAILED';
  objects_processed: number;
  bytes_processed: string | number;
  summary: string;
  created_at: string | Date;
}

export interface StorageJobRunDTO {
  id: string;
  jobType: 'RECONCILE' | 'MIGRATE' | 'CLEANUP';
  clubId: string | null;
  sourceNodeId: string | null;
  targetNodeId: string | null;
  status: 'SUCCEEDED' | 'FAILED';
  objectsProcessed: number;
  bytesProcessed: number;
  summary: string;
  createdAt: string;
}

export interface PluginStatusDTO {
  pluginId: string;
  version: string;
  providerId: string;
  encryptionKeySource: 'STORAGE_ENCRYPTION_KEY' | 'SESSION_SECRET' | 'EPHEMERAL_FALLBACK';
  capabilities: Record<PrivilegiertePluginPermission, boolean>;
  nodeCounts: {
    total: number;
    active: number;
    draining: number;
    readonly: number;
  };
  defaultNodeId: string | null;
  pendingCleanupCount: number;
  dueCleanupCount: number;
  envFallbackConfigured: boolean;
}

export interface StorageQuotaPolicyRow {
  id: number;
  default_quota_bytes: string | number;
  default_soft_limit_percent: number;
  updated_at: string | Date;
}

export interface ClubQuotaOverrideRow {
  club_id: string;
  explicit_unlimited: boolean;
  updated_at: string | Date;
}

export interface StorageQuotaPolicyDTO {
  defaultQuotaBytes: number;
  defaultSoftLimitPercent: number;
  explicitUnlimitedClubIds: string[];
  updatedAt: string;
}

export interface ApplyDefaultQuotaResult {
  appliedCount: number;
  skippedCount: number;
  defaultQuotaBytes: number;
  defaultSoftLimitPercent: number;
  appliedClubIds: string[];
}
