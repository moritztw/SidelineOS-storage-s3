import { DeleteObjectCommand } from '@aws-sdk/client-s3';
import type { PluginDbScope, StorageNodeOwnerScope } from '@sidelineos/plugin-sdk';
import type {
  CleanupProcessResult,
  CleanupQueueEntryDTO,
  CleanupQueueEntryRow,
  StorageNodePublicDTO,
  StorageNodeRow,
} from '../types/storage';
import {
  decryptSecret,
  encryptSecret,
  maskAccessKey,
  type CryptoEnv,
} from './crypto';
import type { S3StorageProviderManager } from './s3Provider';
import {
  StorageValidationError,
  validateNodeId,
  validateNodeUpsertInput,
} from './validation';

const CLEANUP_BACKOFF_SECONDS = [60, 300, 900, 3600, 21_600, 86_400] as const;

function toIsoString(val: string | Date): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function rowToPublicNode(row: StorageNodeRow, env: CryptoEnv): StorageNodePublicDTO {
  let masked = '••••';
  try {
    masked = maskAccessKey(decryptSecret(row.access_key_enc, env));
  } catch {
    masked = '•••• (Schlüssel prüfen)';
  }
  const ownerScope = (row.owner_scope ?? 'system') as StorageNodeOwnerScope;
  return {
    nodeId: row.node_id,
    qualifiedNodeId: `s3:${row.node_id}`,
    ownerScope,
    label: row.label,
    endpoint: row.endpoint,
    region: row.region || 'auto',
    bucket: row.bucket,
    accessKeyMasked: masked,
    hasSecretKey: Boolean(row.secret_key_enc),
    forcePathStyle: Boolean(row.force_path_style),
    isDefault: ownerScope === 'system' ? Boolean(row.is_default) : false,
    status: row.status,
    createdAt: toIsoString(row.created_at),
  };
}

function rowToCleanupDto(row: CleanupQueueEntryRow): CleanupQueueEntryDTO {
  const nextRetryIso = toIsoString(row.next_retry_at);
  return {
    id: String(row.id),
    nodeId: row.node_id,
    objectKey: row.object_key,
    attempts: Number(row.attempts ?? 0),
    lastError: row.last_error,
    nextRetryAt: nextRetryIso,
    createdAt: toIsoString(row.created_at),
    isDue: new Date(nextRetryIso).getTime() <= Date.now(),
  };
}

function assertSystemOwned(row: { node_id: string; owner_scope?: StorageNodeOwnerScope }): void {
  const scope = (row.owner_scope ?? 'system') as StorageNodeOwnerScope;
  if (scope !== 'system') {
    throw new StorageValidationError(
      `Storage-Node "${row.node_id}" ist ein mandanteneigener BYO-Node (${scope}) und wird ausschließlich über die Self-Service-Verwaltung in SidelineOS-storage bearbeitet.`,
      'BYO_NODE_MANAGED_BY_OWNER',
      403
    );
  }
}

export async function listStorageNodes(
  db: PluginDbScope,
  env: CryptoEnv = process.env
): Promise<StorageNodePublicDTO[]> {
  const res = await db.query<StorageNodeRow>(
    `SELECT node_id, owner_scope, label, endpoint, region, bucket, access_key_enc, secret_key_enc,
            force_path_style, is_default, status, created_at
       FROM storage_nodes
      ORDER BY (owner_scope = 'system') DESC, is_default DESC, created_at ASC`
  );
  return res.rows.map((row) => rowToPublicNode(row, env));
}

export async function createStorageNode(
  db: PluginDbScope,
  providerManager: S3StorageProviderManager,
  rawInput: unknown,
  env: CryptoEnv = process.env
): Promise<StorageNodePublicDTO> {
  const input = validateNodeUpsertInput(rawInput, { requireCredentials: true });

  const existing = await db.query<{ node_id: string }>(
    `SELECT node_id FROM storage_nodes WHERE node_id = $1 LIMIT 1`,
    [input.nodeId]
  );
  if (existing.rows.length > 0) {
    throw new StorageValidationError(
      `Ein Storage-Node mit der ID "${input.nodeId}" existiert bereits.`,
      'NODE_ALREADY_EXISTS',
      409
    );
  }

  const countRes = await db.query<{ cnt: string | number }>(
    `SELECT COUNT(*)::int AS cnt FROM storage_nodes WHERE owner_scope = 'system'`
  );
  const isFirstSystemNode = Number(countRes.rows[0]?.cnt ?? 0) === 0;
  const shouldBeDefault = input.isDefault || isFirstSystemNode;

  if (shouldBeDefault) {
    await db.query(
      `UPDATE storage_nodes SET is_default = FALSE WHERE is_default = TRUE AND owner_scope = 'system'`
    );
  }

  const accessKeyEnc = encryptSecret(input.accessKey!, env);
  const secretKeyEnc = encryptSecret(input.secretKey!, env);

  const inserted = await db.query<StorageNodeRow>(
    `INSERT INTO storage_nodes
      (node_id, owner_scope, label, endpoint, region, bucket, access_key_enc, secret_key_enc,
       force_path_style, is_default, status)
     VALUES ($1, 'system', $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING node_id, owner_scope, label, endpoint, region, bucket, access_key_enc, secret_key_enc,
               force_path_style, is_default, status, created_at`,
    [
      input.nodeId,
      input.label,
      input.endpoint,
      input.region,
      input.bucket,
      accessKeyEnc,
      secretKeyEnc,
      input.forcePathStyle,
      shouldBeDefault,
      input.status,
    ]
  );

  providerManager.invalidateClient(input.nodeId);
  if (shouldBeDefault) {
    providerManager.invalidateClient('default');
  }

  return rowToPublicNode(inserted.rows[0], env);
}

export async function updateStorageNode(
  db: PluginDbScope,
  providerManager: S3StorageProviderManager,
  rawNodeId: string,
  rawInput: unknown,
  env: CryptoEnv = process.env
): Promise<StorageNodePublicDTO> {
  const nodeId = validateNodeId(rawNodeId);
  const existingRes = await db.query<StorageNodeRow>(
    `SELECT node_id, owner_scope, label, endpoint, region, bucket, access_key_enc, secret_key_enc,
            force_path_style, is_default, status, created_at
       FROM storage_nodes
      WHERE node_id = $1
      LIMIT 1`,
    [nodeId]
  );
  if (existingRes.rows.length === 0) {
    throw new StorageValidationError(`Storage-Node "${nodeId}" nicht gefunden.`, 'NODE_NOT_FOUND', 404);
  }
  const existing = existingRes.rows[0];
  assertSystemOwned(existing);

  const input = validateNodeUpsertInput(rawInput, {
    requireCredentials: false,
    forcedNodeId: nodeId,
  });

  if (input.isDefault && !existing.is_default) {
    await db.query(
      `UPDATE storage_nodes SET is_default = FALSE WHERE is_default = TRUE AND owner_scope = 'system'`
    );
  }

  const nextAccessEnc = input.accessKey
    ? encryptSecret(input.accessKey, env)
    : existing.access_key_enc;
  const nextSecretEnc = input.secretKey
    ? encryptSecret(input.secretKey, env)
    : existing.secret_key_enc;

  const updated = await db.query<StorageNodeRow>(
    `UPDATE storage_nodes
        SET label = $2,
            endpoint = $3,
            region = $4,
            bucket = $5,
            access_key_enc = $6,
            secret_key_enc = $7,
            force_path_style = $8,
            is_default = $9,
            status = $10
      WHERE node_id = $1 AND owner_scope = 'system'
      RETURNING node_id, owner_scope, label, endpoint, region, bucket, access_key_enc, secret_key_enc,
                force_path_style, is_default, status, created_at`,
    [
      nodeId,
      input.label,
      input.endpoint,
      input.region,
      input.bucket,
      nextAccessEnc,
      nextSecretEnc,
      input.forcePathStyle,
      input.isDefault,
      input.status,
    ]
  );

  providerManager.invalidateClient(nodeId);
  if (input.isDefault || existing.is_default) {
    providerManager.invalidateClient('default');
  }

  return rowToPublicNode(updated.rows[0], env);
}

export async function setDefaultStorageNode(
  db: PluginDbScope,
  providerManager: S3StorageProviderManager,
  rawNodeId: string,
  env: CryptoEnv = process.env
): Promise<StorageNodePublicDTO> {
  const nodeId = validateNodeId(rawNodeId);
  const existing = await db.query<StorageNodeRow>(
    `SELECT node_id, owner_scope, status FROM storage_nodes WHERE node_id = $1 LIMIT 1`,
    [nodeId]
  );
  if (existing.rows.length === 0) {
    throw new StorageValidationError(`Storage-Node "${nodeId}" nicht gefunden.`, 'NODE_NOT_FOUND', 404);
  }
  assertSystemOwned(existing.rows[0]);

  if (existing.rows[0].status !== 'ACTIVE') {
    throw new StorageValidationError(
      'Nur ein Node mit Status ACTIVE kann als Standard-Node gesetzt werden.',
      'NODE_NOT_ACTIVE',
      409
    );
  }

  await db.query(
    `UPDATE storage_nodes SET is_default = FALSE WHERE is_default = TRUE AND owner_scope = 'system'`
  );
  const updated = await db.query<StorageNodeRow>(
    `UPDATE storage_nodes
        SET is_default = TRUE
      WHERE node_id = $1 AND owner_scope = 'system'
      RETURNING node_id, owner_scope, label, endpoint, region, bucket, access_key_enc, secret_key_enc,
                force_path_style, is_default, status, created_at`,
    [nodeId]
  );
  providerManager.invalidateAllClients();
  return rowToPublicNode(updated.rows[0], env);
}

export async function deleteStorageNode(
  db: PluginDbScope,
  providerManager: S3StorageProviderManager,
  rawNodeId: string
): Promise<{ deleted: boolean; nodeId: string }> {
  const nodeId = validateNodeId(rawNodeId);
  const existing = await db.query<{
    node_id: string;
    owner_scope?: StorageNodeOwnerScope;
    is_default: boolean;
  }>(
    `SELECT node_id, owner_scope, is_default FROM storage_nodes WHERE node_id = $1 LIMIT 1`,
    [nodeId]
  );
  if (existing.rows.length === 0) {
    throw new StorageValidationError(`Storage-Node "${nodeId}" nicht gefunden.`, 'NODE_NOT_FOUND', 404);
  }
  assertSystemOwned(existing.rows[0]);

  if (existing.rows[0].is_default) {
    const others = await db.query<{ cnt: string | number }>(
      `SELECT COUNT(*)::int AS cnt FROM storage_nodes WHERE node_id <> $1 AND owner_scope = 'system'`,
      [nodeId]
    );
    if (Number(others.rows[0]?.cnt ?? 0) > 0) {
      throw new StorageValidationError(
        'Der aktive Standard-Node kann erst gelöscht werden, wenn ein anderer System-Node als Standard gesetzt wurde.',
        'CANNOT_DELETE_DEFAULT_NODE',
        409
      );
    }
  }

  await db.query(`DELETE FROM storage_nodes WHERE node_id = $1 AND owner_scope = 'system'`, [nodeId]);
  providerManager.invalidateClient(nodeId);
  providerManager.invalidateClient('default');
  return { deleted: true, nodeId };
}

/**
 * Listet verbleibende Legacy-Einträge aus `plugin_storage_s3.cleanup_queue` (v1.x-Altbestand).
 */
export async function listCleanupQueue(
  db: PluginDbScope,
  limit = 100
): Promise<CleanupQueueEntryDTO[]> {
  const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
  const res = await db.query<CleanupQueueEntryRow>(
    `SELECT id, node_id, object_key, attempts, last_error, next_retry_at, created_at
       FROM cleanup_queue
      ORDER BY next_retry_at ASC, id ASC
      LIMIT $1`,
    [safeLimit]
  );
  return res.rows.map(rowToCleanupDto);
}

export async function removeCleanupQueueEntry(
  db: PluginDbScope,
  entryId: string
): Promise<boolean> {
  if (!/^\d+$/.test(entryId.trim())) {
    throw new StorageValidationError('Ungültige Cleanup-Queue-ID.', 'INVALID_CLEANUP_ID');
  }
  const res = await db.query(`DELETE FROM cleanup_queue WHERE id = $1`, [entryId.trim()]);
  return res.rowCount > 0;
}

/**
 * Kontrolliertes Abarbeiten (Drain) verbliebener Legacy-Einträge aus `plugin_storage_s3.cleanup_queue` (v1.x).
 */
export async function processCleanupQueue(
  db: PluginDbScope,
  providerManager: S3StorageProviderManager,
  options: { limit?: number; includeScheduled?: boolean } = {}
): Promise<CleanupProcessResult> {
  const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 50)));
  const dueRes = options.includeScheduled
    ? await db.query<CleanupQueueEntryRow>(
        `SELECT id, node_id, object_key, attempts, last_error, next_retry_at, created_at
           FROM cleanup_queue
          ORDER BY next_retry_at ASC, id ASC
          LIMIT $1`,
        [limit]
      )
    : await db.query<CleanupQueueEntryRow>(
        `SELECT id, node_id, object_key, attempts, last_error, next_retry_at, created_at
           FROM cleanup_queue
          WHERE next_retry_at <= NOW()
          ORDER BY next_retry_at ASC, id ASC
          LIMIT $1`,
        [limit]
      );

  let deleted = 0;
  let failed = 0;
  const errors: CleanupProcessResult['errors'] = [];

  for (const row of dueRes.rows) {
    try {
      const { client, config } = await providerManager.resolveClientAndConfig(row.node_id, db);
      if (config.status === 'READONLY') {
        throw new Error(`Node "${config.nodeId}" ist READONLY; Löschung zurückgestellt.`);
      }
      await client.send(
        new DeleteObjectCommand({
          Bucket: config.bucket,
          Key: row.object_key,
        })
      );
      await db.query(`DELETE FROM cleanup_queue WHERE id = $1`, [row.id]);
      deleted += 1;
    } catch (err) {
      const nextAttempts = Number(row.attempts ?? 0) + 1;
      const backoffSeconds =
        CLEANUP_BACKOFF_SECONDS[Math.min(nextAttempts - 1, CLEANUP_BACKOFF_SECONDS.length - 1)];
      const nextRetryIso = new Date(Date.now() + backoffSeconds * 1000).toISOString();
      const errMessage = (err instanceof Error ? err.message : String(err)).slice(0, 500);

      await db.query(
        `UPDATE cleanup_queue
            SET attempts = $2,
                last_error = $3,
                next_retry_at = $4
          WHERE id = $1`,
        [row.id, nextAttempts, errMessage, nextRetryIso]
      );

      failed += 1;
      errors.push({
        id: String(row.id),
        nodeId: row.node_id,
        objectKey: row.object_key,
        error: errMessage,
      });
    }
  }

  const remainingRes = await db.query<{ cnt: string | number }>(
    `SELECT COUNT(*)::int AS cnt FROM cleanup_queue`
  );
  const remaining = Number(remainingRes.rows[0]?.cnt ?? 0);

  return {
    processed: dueRes.rows.length,
    deleted,
    failed,
    remaining,
    errors,
  };
}
