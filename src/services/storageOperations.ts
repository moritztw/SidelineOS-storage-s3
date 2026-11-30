import {
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import type {
  ClubSpeicherStatus,
  PluginCoreAdminScope,
  PluginDbScope,
} from '@sidelineos/plugin-sdk';
import type {
  ApplyDefaultQuotaResult,
  CleanupProcessResult,
  CleanupQueueEntryDTO,
  CleanupQueueEntryRow,
  ClubQuotaOverrideRow,
  MigrateClubNodeResult,
  ReconcileClubUsageResult,
  StorageJobRunDTO,
  StorageJobRunRow,
  StorageNodePublicDTO,
  StorageNodeRow,
  StorageQuotaPolicyDTO,
  StorageQuotaPolicyRow,
} from '../types/storage';
import {
  decryptSecret,
  encryptSecret,
  maskAccessKey,
  type CryptoEnv,
} from './crypto';
import type { S3ClientLike, S3StorageProviderManager } from './s3Provider';
import {
  StorageValidationError,
  normalizeEtag,
  validateClubId,
  validateDefaultQuotaPolicyInput,
  validateNodeId,
  validateNodeUpsertInput,
} from './validation';

const MULTIPART_THRESHOLD_BYTES = 8 * 1024 * 1024; // 8 MiB
const MULTIPART_CHUNK_BYTES = 8 * 1024 * 1024;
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
  return {
    nodeId: row.node_id,
    label: row.label,
    endpoint: row.endpoint,
    region: row.region || 'auto',
    bucket: row.bucket,
    accessKeyMasked: masked,
    hasSecretKey: Boolean(row.secret_key_enc),
    forcePathStyle: Boolean(row.force_path_style),
    isDefault: Boolean(row.is_default),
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

function rowToJobRunDto(row: StorageJobRunRow): StorageJobRunDTO {
  return {
    id: String(row.id),
    jobType: row.job_type,
    clubId: row.club_id,
    sourceNodeId: row.source_node_id,
    targetNodeId: row.target_node_id,
    status: row.status,
    objectsProcessed: Number(row.objects_processed ?? 0),
    bytesProcessed: Number(row.bytes_processed ?? 0),
    summary: row.summary ?? '',
    createdAt: toIsoString(row.created_at),
  };
}

/**
 * Konvertiert einen S3-GetObject-Body (Node Readable, Web ReadableStream, Uint8Array oder Buffer)
 * sicher in einen Buffer für Stream-Copy & Multipart-Übertragung.
 */
async function readBodyToBuffer(body: unknown): Promise<Buffer> {
  if (!body) return Buffer.alloc(0);
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (typeof body === 'string') return Buffer.from(body, 'utf8');

  const maybeTransformer = body as {
    transformToByteArray?: () => Promise<Uint8Array>;
    [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array | Buffer | string>;
  };

  if (typeof maybeTransformer.transformToByteArray === 'function') {
    const arr = await maybeTransformer.transformToByteArray();
    return Buffer.from(arr);
  }

  if (typeof maybeTransformer[Symbol.asyncIterator] === 'function') {
    const chunks: Buffer[] = [];
    for await (const chunk of maybeTransformer as AsyncIterable<Uint8Array | Buffer | string>) {
      if (Buffer.isBuffer(chunk)) chunks.push(chunk);
      else if (chunk instanceof Uint8Array) chunks.push(Buffer.from(chunk));
      else chunks.push(Buffer.from(String(chunk), 'utf8'));
    }
    return Buffer.concat(chunks);
  }

  throw new Error('Unbekannter S3-Stream-Typ beim Lesen des Quellobjekts.');
}

async function listAllObjectsUnderPrefix(
  client: S3ClientLike,
  bucket: string,
  prefix: string
): Promise<Array<{ key: string; size: number; etag: string }>> {
  const objects: Array<{ key: string; size: number; etag: string }> = [];
  let continuationToken: string | undefined;

  do {
    const res = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ...(continuationToken ? { ContinuationToken: continuationToken } : {}),
      })
    );
    const contents = Array.isArray(res?.Contents) ? res.Contents : [];
    for (const item of contents) {
      if (!item?.Key) continue;
      objects.push({
        key: String(item.Key),
        size: Math.max(0, Math.floor(Number(item.Size ?? 0))),
        etag: normalizeEtag(item.ETag ? String(item.ETag) : undefined),
      });
    }
    continuationToken = res?.IsTruncated ? (res.NextContinuationToken as string | undefined) : undefined;
  } while (continuationToken);

  return objects;
}

export async function recordJobRun(
  db: PluginDbScope,
  params: {
    jobType: 'RECONCILE' | 'MIGRATE' | 'CLEANUP';
    clubId?: string | null;
    sourceNodeId?: string | null;
    targetNodeId?: string | null;
    status: 'SUCCEEDED' | 'FAILED';
    objectsProcessed: number;
    bytesProcessed: number;
    summary: string;
  }
): Promise<void> {
  try {
    await db.query(
      `INSERT INTO storage_job_runs
        (job_type, club_id, source_node_id, target_node_id, status, objects_processed, bytes_processed, summary)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        params.jobType,
        params.clubId ?? null,
        params.sourceNodeId ?? null,
        params.targetNodeId ?? null,
        params.status,
        Math.max(0, Math.floor(params.objectsProcessed)),
        Math.max(0, Math.floor(params.bytesProcessed)),
        params.summary.slice(0, 1000),
      ]
    );
  } catch {
    // Logging-Fehler darf Hauptoperation nicht abbrechen
  }
}

export async function listStorageNodes(
  db: PluginDbScope,
  env: CryptoEnv = process.env
): Promise<StorageNodePublicDTO[]> {
  const res = await db.query<StorageNodeRow>(
    `SELECT node_id, label, endpoint, region, bucket, access_key_enc, secret_key_enc,
            force_path_style, is_default, status, created_at
       FROM storage_nodes
      ORDER BY is_default DESC, created_at ASC`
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
    `SELECT COUNT(*)::int AS cnt FROM storage_nodes`
  );
  const isFirstNode = Number(countRes.rows[0]?.cnt ?? 0) === 0;
  const shouldBeDefault = input.isDefault || isFirstNode;

  if (shouldBeDefault) {
    await db.query(`UPDATE storage_nodes SET is_default = FALSE WHERE is_default = TRUE`);
  }

  const accessKeyEnc = encryptSecret(input.accessKey!, env);
  const secretKeyEnc = encryptSecret(input.secretKey!, env);

  const inserted = await db.query<StorageNodeRow>(
    `INSERT INTO storage_nodes
      (node_id, label, endpoint, region, bucket, access_key_enc, secret_key_enc,
       force_path_style, is_default, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING node_id, label, endpoint, region, bucket, access_key_enc, secret_key_enc,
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
    `SELECT node_id, label, endpoint, region, bucket, access_key_enc, secret_key_enc,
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
  const input = validateNodeUpsertInput(rawInput, {
    requireCredentials: false,
    forcedNodeId: nodeId,
  });

  if (input.isDefault && !existing.is_default) {
    await db.query(`UPDATE storage_nodes SET is_default = FALSE WHERE is_default = TRUE`);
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
      WHERE node_id = $1
      RETURNING node_id, label, endpoint, region, bucket, access_key_enc, secret_key_enc,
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

  // Blueprint §4: S3Client sofort bei Konfigurationsänderung invalidieren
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
    `SELECT node_id, status FROM storage_nodes WHERE node_id = $1 LIMIT 1`,
    [nodeId]
  );
  if (existing.rows.length === 0) {
    throw new StorageValidationError(`Storage-Node "${nodeId}" nicht gefunden.`, 'NODE_NOT_FOUND', 404);
  }
  if (existing.rows[0].status !== 'ACTIVE') {
    throw new StorageValidationError(
      'Nur ein Node mit Status ACTIVE kann als Standard-Node gesetzt werden.',
      'NODE_NOT_ACTIVE',
      409
    );
  }

  await db.query(`UPDATE storage_nodes SET is_default = FALSE WHERE is_default = TRUE`);
  const updated = await db.query<StorageNodeRow>(
    `UPDATE storage_nodes
        SET is_default = TRUE
      WHERE node_id = $1
      RETURNING node_id, label, endpoint, region, bucket, access_key_enc, secret_key_enc,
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
  const existing = await db.query<{ node_id: string; is_default: boolean }>(
    `SELECT node_id, is_default FROM storage_nodes WHERE node_id = $1 LIMIT 1`,
    [nodeId]
  );
  if (existing.rows.length === 0) {
    throw new StorageValidationError(`Storage-Node "${nodeId}" nicht gefunden.`, 'NODE_NOT_FOUND', 404);
  }
  if (existing.rows[0].is_default) {
    const others = await db.query<{ cnt: string | number }>(
      `SELECT COUNT(*)::int AS cnt FROM storage_nodes WHERE node_id <> $1`,
      [nodeId]
    );
    if (Number(others.rows[0]?.cnt ?? 0) > 0) {
      throw new StorageValidationError(
        'Der aktive Standard-Node kann erst gelöscht werden, wenn ein anderer Node als Standard gesetzt wurde.',
        'CANNOT_DELETE_DEFAULT_NODE',
        409
      );
    }
  }

  await db.query(`DELETE FROM storage_nodes WHERE node_id = $1`, [nodeId]);
  providerManager.invalidateClient(nodeId);
  providerManager.invalidateClient('default');
  return { deleted: true, nodeId };
}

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
 * Verarbeitet fällige Einträge aus `plugin_storage_s3.cleanup_queue` (#24).
 * Bei erneutem Fehler wird exponentielles Backoff berechnet und `attempts` erhöht.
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

  if (dueRes.rows.length > 0) {
    await recordJobRun(db, {
      jobType: 'CLEANUP',
      status: failed === 0 ? 'SUCCEEDED' : 'FAILED',
      objectsProcessed: deleted,
      bytesProcessed: 0,
      summary: `${deleted} gelöscht, ${failed} erneut geplant, ${remaining} verbleibend.`,
    });
  }

  return {
    processed: dueRes.rows.length,
    deleted,
    failed,
    remaining,
    errors,
  };
}

/**
 * Exakter Verbrauchsabgleich (#24):
 * Listet alle Objekte unter `clubs/<clubId>/` per `ListObjectsV2`, summiert die exakten
 * Bytes und meldet das Ergebnis an `ctx.coreAdmin.storageQuota.reconcileClubUsage`.
 */
export async function reconcileClubStorageUsage(params: {
  clubId: string;
  nodeIdOverride?: string;
  db: PluginDbScope;
  providerManager: S3StorageProviderManager;
  coreAdmin: PluginCoreAdminScope;
}): Promise<ReconcileClubUsageResult> {
  const clubId = validateClubId(params.clubId);
  const quotaScope = params.coreAdmin.storageQuota;
  if (!quotaScope) {
    throw new StorageValidationError(
      'Capability "core:storage-quota-manage" ist nicht freigegeben.',
      'CAPABILITY_REQUIRED',
      403
    );
  }

  const currentStorage = await quotaScope.getClubStorage(clubId);
  if (!currentStorage) {
    throw new StorageValidationError(`Verein "${clubId}" wurde nicht gefunden.`, 'CLUB_NOT_FOUND', 404);
  }

  const activeNodeId = params.nodeIdOverride
    ? validateNodeId(params.nodeIdOverride)
    : currentStorage.nodeId || 'default';
  const prefix = `clubs/${clubId}/`;

  try {
    const { client, config } = await params.providerManager.resolveClientAndConfig(
      activeNodeId,
      params.db
    );
    const objects = await listAllObjectsUnderPrefix(client, config.bucket, prefix);
    const exactUsedBytes = objects.reduce((acc, obj) => acc + obj.size, 0);

    const updated = await quotaScope.reconcileClubUsage(clubId, exactUsedBytes);
    if (!updated) {
      throw new StorageValidationError(`Verein "${clubId}" wurde nicht gefunden.`, 'CLUB_NOT_FOUND', 404);
    }

    const previousUsedBytes = currentStorage.usedBytes;
    const deltaBytes = exactUsedBytes - previousUsedBytes;

    await recordJobRun(params.db, {
      jobType: 'RECONCILE',
      clubId,
      sourceNodeId: config.nodeId,
      status: 'SUCCEEDED',
      objectsProcessed: objects.length,
      bytesProcessed: exactUsedBytes,
      summary: `${objects.length} Objekte unter ${prefix} gezählt (${exactUsedBytes} Bytes, Delta ${deltaBytes >= 0 ? '+' : ''}${deltaBytes} Bytes).`,
    });

    return {
      clubId,
      nodeId: config.nodeId,
      prefix,
      objectCount: objects.length,
      exactUsedBytes,
      previousUsedBytes,
      deltaBytes,
      speicher: updated,
      finishedAt: new Date().toISOString(),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await recordJobRun(params.db, {
      jobType: 'RECONCILE',
      clubId,
      sourceNodeId: activeNodeId,
      status: 'FAILED',
      objectsProcessed: 0,
      bytesProcessed: 0,
      summary: `Verbrauchsabgleich fehlgeschlagen: ${msg}`,
    });
    throw err;
  }
}

async function copySingleObjectAndVerify(params: {
  sourceClient: S3ClientLike;
  sourceBucket: string;
  targetClient: S3ClientLike;
  targetBucket: string;
  key: string;
  expectedSize: number;
  expectedEtag: string;
}): Promise<{ verifiedSize: number }> {
  const getRes = await params.sourceClient.send(
    new GetObjectCommand({
      Bucket: params.sourceBucket,
      Key: params.key,
    })
  );

  const payload = await readBodyToBuffer(getRes?.Body);
  const contentType = getRes?.ContentType ? String(getRes.ContentType) : undefined;
  const isMultipartSource = params.expectedEtag.includes('-');

  if (payload.byteLength <= MULTIPART_THRESHOLD_BYTES) {
    await params.targetClient.send(
      new PutObjectCommand({
        Bucket: params.targetBucket,
        Key: params.key,
        Body: payload,
        ...(contentType ? { ContentType: contentType } : {}),
      })
    );
  } else {
    const created = await params.targetClient.send(
      new CreateMultipartUploadCommand({
        Bucket: params.targetBucket,
        Key: params.key,
        ...(contentType ? { ContentType: contentType } : {}),
      })
    );
    const uploadId = String(created.UploadId);
    const parts: Array<{ PartNumber: number; ETag: string }> = [];
    let partNumber = 1;

    for (let offset = 0; offset < payload.byteLength; offset += MULTIPART_CHUNK_BYTES) {
      const slice = payload.subarray(offset, Math.min(offset + MULTIPART_CHUNK_BYTES, payload.byteLength));
      const up = await params.targetClient.send(
        new UploadPartCommand({
          Bucket: params.targetBucket,
          Key: params.key,
          UploadId: uploadId,
          PartNumber: partNumber,
          Body: slice,
        })
      );
      parts.push({ PartNumber: partNumber, ETag: String(up.ETag) });
      partNumber += 1;
    }

    await params.targetClient.send(
      new CompleteMultipartUploadCommand({
        Bucket: params.targetBucket,
        Key: params.key,
        UploadId: uploadId,
        MultipartUpload: { Parts: parts },
      })
    );
  }

  // Blueprint §5.3: Größen- und ETag-Verifikation auf dem Ziel-Node
  const headRes = await params.targetClient.send(
    new HeadObjectCommand({
      Bucket: params.targetBucket,
      Key: params.key,
    })
  );

  const targetSize = Number(headRes?.ContentLength ?? -1);
  if (targetSize !== params.expectedSize && targetSize !== payload.byteLength) {
    throw new Error(
      `Größen-Verifikation fehlgeschlagen für "${params.key}": Quelle=${params.expectedSize}, Ziel=${targetSize}.`
    );
  }

  const targetEtag = normalizeEtag(headRes?.ETag ? String(headRes.ETag) : undefined);
  if (
    params.expectedEtag &&
    targetEtag &&
    !isMultipartSource &&
    !targetEtag.includes('-') &&
    params.expectedEtag !== targetEtag
  ) {
    throw new Error(
      `ETag-Verifikation fehlgeschlagen für "${params.key}": Quelle=${params.expectedEtag}, Ziel=${targetEtag}.`
    );
  }

  return { verifiedSize: targetSize >= 0 ? targetSize : payload.byteLength };
}

/**
 * Multi-Node-Migration (#22):
 * 1. Kopiert alle Objekte unter `clubs/<clubId>/` von `sourceNodeId` nach `targetNodeId`
 *    (Stream-Copy + ETag-/Größen-Verifikation).
 * 2. Schaltet atomar über `ctx.coreAdmin.storageNodes.assignClubNode(clubId, targetNodeId)` um.
 * 3. Stellt alte Objekte verzögert in die `cleanup_queue`.
 */
export async function migrateClubBetweenNodes(params: {
  clubId: string;
  targetNodeId: string;
  cleanupDelayMinutes?: number;
  db: PluginDbScope;
  providerManager: S3StorageProviderManager;
  coreAdmin: PluginCoreAdminScope;
}): Promise<MigrateClubNodeResult> {
  const clubId = validateClubId(params.clubId);
  const targetNodeId = validateNodeId(params.targetNodeId);
  const nodesScope = params.coreAdmin.storageNodes;

  if (!nodesScope) {
    throw new StorageValidationError(
      'Capability "core:storage-nodes-manage" ist nicht freigegeben.',
      'CAPABILITY_REQUIRED',
      403
    );
  }

  const currentNodeId = (await nodesScope.getClubNode(clubId)) ?? 'default';
  const { client: sourceClient, config: sourceConfig } =
    await params.providerManager.resolveClientAndConfig(currentNodeId, params.db);
  const { client: targetClient, config: targetConfig } =
    await params.providerManager.resolveClientAndConfig(targetNodeId, params.db);

  if (sourceConfig.nodeId === targetConfig.nodeId) {
    throw new StorageValidationError(
      `Verein "${clubId}" nutzt bereits den Storage-Node "${targetConfig.nodeId}".`,
      'SAME_STORAGE_NODE',
      409
    );
  }

  if (targetConfig.status !== 'ACTIVE') {
    throw new StorageValidationError(
      `Ziel-Node "${targetConfig.nodeId}" muss den Status ACTIVE besitzen (aktuell: ${targetConfig.status}).`,
      'TARGET_NODE_NOT_ACTIVE',
      409
    );
  }

  const cleanupDelayMinutes = Math.max(
    0,
    Math.min(43_200, Math.floor(params.cleanupDelayMinutes ?? 60))
  );
  const prefix = `clubs/${clubId}/`;

  try {
    const sourceObjects = await listAllObjectsUnderPrefix(sourceClient, sourceConfig.bucket, prefix);
    let totalBytesCopied = 0;
    let objectsVerified = 0;

    for (const obj of sourceObjects) {
      const { verifiedSize } = await copySingleObjectAndVerify({
        sourceClient,
        sourceBucket: sourceConfig.bucket,
        targetClient,
        targetBucket: targetConfig.bucket,
        key: obj.key,
        expectedSize: obj.size,
        expectedEtag: obj.etag,
      });
      totalBytesCopied += verifiedSize;
      objectsVerified += 1;
    }

    // Atomare Umschaltung auf den Ziel-Node
    const switchedStorage: ClubSpeicherStatus | null = await nodesScope.assignClubNode(
      clubId,
      targetConfig.nodeId
    );
    if (!switchedStorage) {
      throw new StorageValidationError(`Verein "${clubId}" wurde nicht gefunden.`, 'CLUB_NOT_FOUND', 404);
    }

    // Exakten Verbrauch abgleichen, falls Quota-Capability freigegeben ist
    let finalStorage = switchedStorage;
    if (params.coreAdmin.storageQuota) {
      const reconciled = await params.coreAdmin.storageQuota.reconcileClubUsage(
        clubId,
        totalBytesCopied
      );
      if (reconciled) {
        finalStorage = reconciled;
      }
    }

    // Alte Objekte verzögert in cleanup_queue einstellen
    const delaySeconds = cleanupDelayMinutes * 60;
    for (const obj of sourceObjects) {
      await params.providerManager.enqueueCleanup({
        nodeId: sourceConfig.nodeId,
        objectKey: obj.key,
        lastError: `Migriert nach ${targetConfig.nodeId} (Club ${clubId})`,
        delaySeconds,
        db: params.db,
      });
    }

    await recordJobRun(params.db, {
      jobType: 'MIGRATE',
      clubId,
      sourceNodeId: sourceConfig.nodeId,
      targetNodeId: targetConfig.nodeId,
      status: 'SUCCEEDED',
      objectsProcessed: objectsVerified,
      bytesProcessed: totalBytesCopied,
      summary: `${objectsVerified} Objekte (${totalBytesCopied} Bytes) verifiziert von ${sourceConfig.nodeId} nach ${targetConfig.nodeId} migriert; Cleanup in ${cleanupDelayMinutes} Min.`,
    });

    return {
      clubId,
      sourceNodeId: sourceConfig.nodeId,
      targetNodeId: targetConfig.nodeId,
      prefix,
      objectsCopied: sourceObjects.length,
      objectsVerified,
      totalBytesCopied,
      queuedForCleanup: sourceObjects.length,
      cleanupDelayMinutes,
      speicher: finalStorage,
      finishedAt: new Date().toISOString(),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await recordJobRun(params.db, {
      jobType: 'MIGRATE',
      clubId,
      sourceNodeId: sourceConfig.nodeId,
      targetNodeId: targetConfig.nodeId,
      status: 'FAILED',
      objectsProcessed: 0,
      bytesProcessed: 0,
      summary: `Migration fehlgeschlagen: ${msg}`,
    });
    throw err;
  }
}

export async function listRecentJobRuns(
  db: PluginDbScope,
  limit = 20
): Promise<StorageJobRunDTO[]> {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const res = await db.query<StorageJobRunRow>(
    `SELECT id, job_type, club_id, source_node_id, target_node_id, status,
            objects_processed, bytes_processed, summary, created_at
       FROM storage_job_runs
      ORDER BY created_at DESC, id DESC
      LIMIT $1`,
    [safeLimit]
  );
  return res.rows.map(rowToJobRunDto);
}

const DEFAULT_FALLBACK_QUOTA_BYTES = 25 * 1024 * 1024 * 1024; // 25 GiB

export async function getQuotaPolicy(db: PluginDbScope): Promise<StorageQuotaPolicyDTO> {
  const [policyRes, overridesRes] = await Promise.all([
    db.query<StorageQuotaPolicyRow>(
      `SELECT id, default_quota_bytes, default_soft_limit_percent, updated_at
         FROM storage_quota_policies
        WHERE id = 1
        LIMIT 1`
    ),
    db.query<ClubQuotaOverrideRow>(
      `SELECT club_id, explicit_unlimited, updated_at
         FROM club_quota_overrides
        WHERE explicit_unlimited = TRUE`
    ),
  ]);

  const row = policyRes.rows[0];
  return {
    defaultQuotaBytes: row
      ? Math.max(1, Math.floor(Number(row.default_quota_bytes)))
      : DEFAULT_FALLBACK_QUOTA_BYTES,
    defaultSoftLimitPercent: row ? Number(row.default_soft_limit_percent) : 90,
    explicitUnlimitedClubIds: overridesRes.rows.map((r) => r.club_id),
    updatedAt: row ? toIsoString(row.updated_at) : new Date().toISOString(),
  };
}

export async function updateQuotaPolicy(
  db: PluginDbScope,
  rawInput: unknown
): Promise<StorageQuotaPolicyDTO> {
  const validated = validateDefaultQuotaPolicyInput(rawInput);

  await db.query(
    `INSERT INTO storage_quota_policies (id, default_quota_bytes, default_soft_limit_percent, updated_at)
     VALUES (1, $1, $2, NOW())
     ON CONFLICT (id) DO UPDATE
       SET default_quota_bytes = EXCLUDED.default_quota_bytes,
           default_soft_limit_percent = EXCLUDED.default_soft_limit_percent,
           updated_at = NOW()`,
    [validated.defaultQuotaBytes, validated.defaultSoftLimitPercent]
  );

  return getQuotaPolicy(db);
}

export async function setClubExplicitUnlimited(
  db: PluginDbScope,
  clubId: string,
  explicitUnlimited: boolean
): Promise<void> {
  const cleanId = validateClubId(clubId);
  await db.query(
    `INSERT INTO club_quota_overrides (club_id, explicit_unlimited, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (club_id) DO UPDATE
       SET explicit_unlimited = EXCLUDED.explicit_unlimited,
           updated_at = NOW()`,
    [cleanId, explicitUnlimited]
  );
}

/**
 * Wendet die globale Standard-Quota gezielt auf Vereine an, die im Core noch
 * kein absolutes Limit (NULL) besitzen und nicht bewusst als unbegrenzt markiert wurden (Issue #1).
 */
export async function applyDefaultQuotaToClubs(params: {
  clubIds: string[];
  force?: boolean;
  db: PluginDbScope;
  coreAdmin: PluginCoreAdminScope;
}): Promise<ApplyDefaultQuotaResult> {
  const quotaScope = params.coreAdmin.storageQuota;
  if (!quotaScope) {
    throw new StorageValidationError(
      'Capability "core:storage-quota-manage" ist nicht freigegeben.',
      'CAPABILITY_REQUIRED',
      403
    );
  }

  if (!Array.isArray(params.clubIds) || params.clubIds.length === 0) {
    throw new StorageValidationError(
      'Mindestens eine gültige clubId muss angegeben werden.',
      'INVALID_CLUB_IDS'
    );
  }

  const policy = await getQuotaPolicy(params.db);
  const explicitSet = new Set(policy.explicitUnlimitedClubIds);
  const appliedClubIds: string[] = [];
  let skippedCount = 0;

  for (const rawId of params.clubIds) {
    const clubId = validateClubId(rawId);
    const current = await quotaScope.getClubStorage(clubId);
    if (!current) {
      skippedCount += 1;
      continue;
    }

    const alreadyLimited = current.quotaBytes !== null;
    const isExplicitUnlimited = explicitSet.has(clubId);
    if (!params.force && (alreadyLimited || isExplicitUnlimited)) {
      skippedCount += 1;
      continue;
    }

    await quotaScope.setClubQuota(clubId, {
      quotaBytes: policy.defaultQuotaBytes,
      softLimitPercent: policy.defaultSoftLimitPercent,
    });
    await setClubExplicitUnlimited(params.db, clubId, false);
    appliedClubIds.push(clubId);
  }

  return {
    appliedCount: appliedClubIds.length,
    skippedCount,
    defaultQuotaBytes: policy.defaultQuotaBytes,
    defaultSoftLimitPercent: policy.defaultSoftLimitPercent,
    appliedClubIds,
  };
}
