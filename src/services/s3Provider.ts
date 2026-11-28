import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type {
  PluginDbScope,
  StorageMultipartPartRef,
  StorageProviderAdapter,
} from '@sidelineos/plugin-sdk';
import type {
  NodeHealthCheckResult,
  ResolvedStorageNodeConfig,
  StorageNodeRow,
} from '../types/storage';
import { decryptSecret, type CryptoEnv } from './crypto';
import {
  StorageValidationError,
  clampPresignExpires,
  validateEndpointUrl,
  validateObjectKey,
} from './validation';

export interface S3ClientLike {
  send(command: unknown): Promise<any>;
  destroy?: () => void;
}

export type S3ClientFactory = (config: ResolvedStorageNodeConfig) => S3ClientLike;

export type PresignFn = (
  client: S3ClientLike,
  command: unknown,
  options: { expiresIn: number }
) => Promise<string>;

interface CachedClientEntry {
  client: S3ClientLike;
  fingerprint: string;
}

export interface StorageProviderManagerOptions {
  env?: CryptoEnv & Record<string, string | undefined>;
  clientFactory?: S3ClientFactory;
  presignFn?: PresignFn;
}

const DEFAULT_CLIENT_FACTORY: S3ClientFactory = (cfg) =>
  new S3Client({
    region: cfg.region || 'auto',
    endpoint: cfg.endpoint,
    forcePathStyle: cfg.forcePathStyle,
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
  });

const DEFAULT_PRESIGN_FN: PresignFn = (client, command, options) =>
  getSignedUrl(client as S3Client, command as any, options);

function parseBoolEnv(raw: string | undefined, fallback: boolean): boolean {
  if (!raw) return fallback;
  const v = raw.trim().toLowerCase();
  if (v === 'true' || v === '1' || v === 'yes') return true;
  if (v === 'false' || v === '0' || v === 'no') return false;
  return fallback;
}

function buildConfigFingerprint(cfg: ResolvedStorageNodeConfig): string {
  return [
    cfg.nodeId,
    cfg.endpoint,
    cfg.region,
    cfg.bucket,
    cfg.forcePathStyle ? '1' : '0',
    cfg.status,
    cfg.accessKeyId,
    cfg.secretAccessKey.length,
  ].join('|');
}

function isObjectNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  return (
    e.name === 'NoSuchKey' ||
    e.name === 'NotFound' ||
    e.Code === 'NoSuchKey' ||
    e.$metadata?.httpStatusCode === 404
  );
}

/**
 * Verwaltet den internen `Map<string, S3Client>`-Cache pro `nodeId`,
 * entschlüsselt Zugangsdaten nur im Arbeitsspeicher und implementiert
 * den `StorageProviderAdapter` für den Core-`StorageBroker` (Blueprint §4).
 */
export class S3StorageProviderManager {
  private readonly clientCache = new Map<string, CachedClientEntry>();
  private readonly env: CryptoEnv & Record<string, string | undefined>;
  private readonly clientFactory: S3ClientFactory;
  private readonly presignFn: PresignFn;
  private dbScope: PluginDbScope | null = null;
  private lazyPgPool: any = null;
  private lazyPgAttempted = false;

  constructor(options: StorageProviderManagerOptions = {}) {
    this.env = options.env ?? (process.env as CryptoEnv & Record<string, string | undefined>);
    this.clientFactory = options.clientFactory ?? DEFAULT_CLIENT_FACTORY;
    this.presignFn = options.presignFn ?? DEFAULT_PRESIGN_FN;
  }

  /** Bindet den vom Core übergebenen isolierten `PluginDbScope` (`plugin_storage_s3`). */
  bindDbScope(db: PluginDbScope): void {
    this.dbScope = db;
  }

  /** Invalidiert den zwischengespeicherten S3Client eines Nodes sofort (Blueprint §4). */
  invalidateClient(nodeId: string): void {
    const existing = this.clientCache.get(nodeId);
    if (existing) {
      try {
        existing.client.destroy?.();
      } catch {
        // Ignoriere Destroy-Fehler bei Mock- oder bereits geschlossenen Clients
      }
      this.clientCache.delete(nodeId);
    }
  }

  /** Invalidiert alle zwischengespeicherten S3Clients (z. B. nach Default-Wechsel). */
  invalidateAllClients(): void {
    for (const nodeId of Array.from(this.clientCache.keys())) {
      this.invalidateClient(nodeId);
    }
  }

  getCachedClientNodeIds(): string[] {
    return Array.from(this.clientCache.keys());
  }

  hasEnvFallbackConfigured(): boolean {
    return Boolean(
      this.env.S3_ENDPOINT?.trim() &&
        this.env.S3_BUCKET?.trim() &&
        this.env.S3_ACCESS_KEY_ID?.trim() &&
        this.env.S3_SECRET_ACCESS_KEY?.trim()
    );
  }

  private getEnvFallbackNodeConfig(): ResolvedStorageNodeConfig | null {
    if (!this.hasEnvFallbackConfigured()) return null;
    const endpoint = validateEndpointUrl(this.env.S3_ENDPOINT);
    return {
      nodeId: 'default',
      label: 'Standard-Node (ENV)',
      endpoint,
      region: this.env.S3_REGION?.trim() || 'auto',
      bucket: this.env.S3_BUCKET!.trim(),
      accessKeyId: this.env.S3_ACCESS_KEY_ID!.trim(),
      secretAccessKey: this.env.S3_SECRET_ACCESS_KEY!.trim(),
      forcePathStyle: parseBoolEnv(this.env.S3_FORCE_PATH_STYLE, true),
      isDefault: true,
      status: 'ACTIVE',
    };
  }

  /**
   * Stellt sicher, dass `storageProvider` auch bei einem Kaltstart vor dem ersten
   * Admin-Request auf `plugin_storage_s3` zugreifen kann (sofern `DATABASE_URL` gesetzt ist).
   */
  private async resolveDbScope(): Promise<PluginDbScope | null> {
    if (this.dbScope) return this.dbScope;
    const databaseUrl = this.env.DATABASE_URL?.trim();
    if (!databaseUrl || this.lazyPgAttempted) return null;

    this.lazyPgAttempted = true;
    try {
      const pgModuleName = 'pg';
      const pgMod = (await import(/* @vite-ignore */ pgModuleName)) as {
        Pool?: new (opts: { connectionString: string }) => any;
        default?: { Pool?: new (opts: { connectionString: string }) => any };
      };
      const PoolCtor = pgMod.Pool ?? pgMod.default?.Pool;
      if (!PoolCtor) return null;

      this.lazyPgPool = new PoolCtor({ connectionString: databaseUrl });
      const pool = this.lazyPgPool;
      this.dbScope = {
        schemaName: 'plugin_storage_s3',
        async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
          const client = await pool.connect();
          try {
            await client.query('BEGIN');
            await client.query('SET LOCAL search_path TO "plugin_storage_s3"');
            const res = await client.query(sql, params);
            await client.query('COMMIT');
            return { rows: res.rows as T[], rowCount: res.rowCount ?? res.rows.length };
          } catch (err) {
            await client.query('ROLLBACK');
            throw err;
          } finally {
            client.release();
          }
        },
      };
      return this.dbScope;
    } catch {
      return null;
    }
  }

  private rowToResolvedConfig(row: StorageNodeRow): ResolvedStorageNodeConfig {
    return {
      nodeId: row.node_id,
      label: row.label,
      endpoint: row.endpoint,
      region: row.region || 'auto',
      bucket: row.bucket,
      accessKeyId: decryptSecret(row.access_key_enc, this.env),
      secretAccessKey: decryptSecret(row.secret_key_enc, this.env),
      forcePathStyle: Boolean(row.force_path_style),
      isDefault: Boolean(row.is_default),
      status: row.status,
    };
  }

  /**
   * Löst eine `nodeId` aus `plugin_storage_s3.storage_nodes` auf.
   * Wenn `nodeId` `'default'` oder leer ist und keine explizite Zeile `'default'`
   * existiert, wird auf den mit `is_default = TRUE` markierten Node oder auf ENV zurückgefallen.
   */
  async resolveNodeConfig(
    requestedNodeId?: string,
    explicitDb?: PluginDbScope
  ): Promise<ResolvedStorageNodeConfig> {
    const db = explicitDb ?? (await this.resolveDbScope());
    const targetId = requestedNodeId?.trim().toLowerCase() || 'default';

    if (db) {
      const exact = await db.query<StorageNodeRow>(
        `SELECT node_id, label, endpoint, region, bucket, access_key_enc, secret_key_enc,
                force_path_style, is_default, status, created_at
           FROM storage_nodes
          WHERE node_id = $1
          LIMIT 1`,
        [targetId]
      );
      if (exact.rows.length > 0) {
        return this.rowToResolvedConfig(exact.rows[0]);
      }

      if (targetId === 'default' || !requestedNodeId) {
        const fallbackDefault = await db.query<StorageNodeRow>(
          `SELECT node_id, label, endpoint, region, bucket, access_key_enc, secret_key_enc,
                  force_path_style, is_default, status, created_at
             FROM storage_nodes
            ORDER BY is_default DESC, created_at ASC
            LIMIT 1`
        );
        if (fallbackDefault.rows.length > 0) {
          return this.rowToResolvedConfig(fallbackDefault.rows[0]);
        }
      }
    }

    if (targetId === 'default' || !requestedNodeId) {
      const envConfig = this.getEnvFallbackNodeConfig();
      if (envConfig) return envConfig;
    }

    throw new StorageValidationError(
      `Storage-Node "${targetId}" ist nicht konfiguriert. Bitte lege den Node unter /admin/system/storage-nodes an.`,
      'STORAGE_NODE_NOT_FOUND',
      404
    );
  }

  /**
   * Liefert den gecachten `S3Client` für einen aufgelösten Node und aktualisiert
   * den Cache automatisch, falls sich Konfiguration oder Status geändert haben.
   */
  getOrCreateClient(cfg: ResolvedStorageNodeConfig): S3ClientLike {
    const fingerprint = buildConfigFingerprint(cfg);
    const cached = this.clientCache.get(cfg.nodeId);
    if (cached && cached.fingerprint === fingerprint) {
      return cached.client;
    }
    if (cached) {
      this.invalidateClient(cfg.nodeId);
    }
    const client = this.clientFactory(cfg);
    this.clientCache.set(cfg.nodeId, { client, fingerprint });
    return client;
  }

  async resolveClientAndConfig(
    nodeId?: string,
    explicitDb?: PluginDbScope
  ): Promise<{ client: S3ClientLike; config: ResolvedStorageNodeConfig }> {
    const config = await this.resolveNodeConfig(nodeId, explicitDb);
    const client = this.getOrCreateClient(config);
    return { client, config };
  }

  private assertWriteAllowed(config: ResolvedStorageNodeConfig, operation: 'upload' | 'delete'): void {
    if (config.status === 'READONLY') {
      throw new StorageValidationError(
        `Storage-Node "${config.nodeId}" ist im READONLY-Modus. Schreib- und Löschvorgänge sind gesperrt.`,
        'STORAGE_NODE_READONLY',
        409
      );
    }
    if (operation === 'upload' && config.status === 'DRAINING') {
      throw new StorageValidationError(
        `Storage-Node "${config.nodeId}" befindet sich im DRAINING-Modus. Neue Uploads sind gesperrt.`,
        'STORAGE_NODE_DRAINING',
        409
      );
    }
  }

  /**
   * Stellt ein Objekt in `plugin_storage_s3.cleanup_queue` ein (z. B. nach transientem
   * S3-Löschfehler oder verzögert nach einer Multi-Node-Migration).
   */
  async enqueueCleanup(params: {
    nodeId: string;
    objectKey: string;
    lastError?: string | null;
    delaySeconds?: number;
    db?: PluginDbScope;
  }): Promise<boolean> {
    const db = params.db ?? (await this.resolveDbScope());
    if (!db) return false;

    const delaySeconds = Math.max(0, Math.floor(params.delaySeconds ?? 60));
    const nextRetryAt = new Date(Date.now() + delaySeconds * 1000).toISOString();

    await db.query(
      `INSERT INTO cleanup_queue (node_id, object_key, attempts, last_error, next_retry_at)
       VALUES ($1, $2, 0, $3, $4)`,
      [params.nodeId, params.objectKey, params.lastError ?? null, nextRetryAt]
    );
    return true;
  }

  async checkNodeHealth(
    nodeId?: string,
    explicitDb?: PluginDbScope
  ): Promise<NodeHealthCheckResult> {
    const startedAt = Date.now();
    const checkedAt = new Date().toISOString();
    try {
      const { client, config } = await this.resolveClientAndConfig(nodeId, explicitDb);
      await client.send(new HeadBucketCommand({ Bucket: config.bucket }));
      const latencyMs = Math.max(0, Date.now() - startedAt);
      return {
        nodeId: config.nodeId,
        ok: true,
        nachricht: `Bucket "${config.bucket}" auf Node "${config.nodeId}" erreichbar (${latencyMs} ms).`,
        latencyMs,
        checkedAt,
      };
    } catch (err) {
      const latencyMs = Math.max(0, Date.now() - startedAt);
      const message = err instanceof Error ? err.message : String(err);
      return {
        nodeId: nodeId?.trim() || 'default',
        ok: false,
        nachricht: `Verbindung zu Node "${nodeId?.trim() || 'default'}" fehlgeschlagen: ${message}`,
        latencyMs,
        checkedAt,
      };
    }
  }

  /**
   * Erzeugt den SDK-v2.0-konformen `StorageProviderAdapter` für den Core-`StorageBroker`.
   */
  createAdapter(): StorageProviderAdapter {
    return {
      providerId: 'storage-s3',
      label: 'S3 & Multi-Node Storage',

      presignUpload: async ({ nodeId, key, contentType, expiresInSeconds }) => {
        const cleanKey = validateObjectKey(key);
        const expiresIn = clampPresignExpires(expiresInSeconds);
        const { client, config } = await this.resolveClientAndConfig(nodeId);
        this.assertWriteAllowed(config, 'upload');

        const command = new PutObjectCommand({
          Bucket: config.bucket,
          Key: cleanKey,
          ...(contentType ? { ContentType: contentType } : {}),
        });
        const url = await this.presignFn(client, command, { expiresIn });
        return { url, key: cleanKey, expiresIn };
      },

      presignDownload: async ({ nodeId, key, expiresInSeconds }) => {
        const cleanKey = validateObjectKey(key);
        const expiresIn = clampPresignExpires(expiresInSeconds);
        const { client, config } = await this.resolveClientAndConfig(nodeId);

        const command = new GetObjectCommand({
          Bucket: config.bucket,
          Key: cleanKey,
        });
        const url = await this.presignFn(client, command, { expiresIn });
        return { url, key: cleanKey, expiresIn };
      },

      initiateMultipartUpload: async ({ nodeId, key, contentType }) => {
        const cleanKey = validateObjectKey(key);
        const { client, config } = await this.resolveClientAndConfig(nodeId);
        this.assertWriteAllowed(config, 'upload');

        const res = await client.send(
          new CreateMultipartUploadCommand({
            Bucket: config.bucket,
            Key: cleanKey,
            ...(contentType ? { ContentType: contentType } : {}),
          })
        );
        if (!res?.UploadId) {
          throw new Error(`S3-Node "${config.nodeId}" lieferte keine UploadId zurück.`);
        }
        return { uploadId: String(res.UploadId), key: cleanKey };
      },

      presignMultipartPart: async ({ nodeId, key, uploadId, partNumber, expiresInSeconds }) => {
        const cleanKey = validateObjectKey(key);
        const expiresIn = clampPresignExpires(expiresInSeconds);
        const { client, config } = await this.resolveClientAndConfig(nodeId);
        this.assertWriteAllowed(config, 'upload');

        const command = new UploadPartCommand({
          Bucket: config.bucket,
          Key: cleanKey,
          UploadId: uploadId,
          PartNumber: partNumber,
        });
        const url = await this.presignFn(client, command, { expiresIn });
        return { url, key: cleanKey, partNumber, expiresIn };
      },

      completeMultipartUpload: async ({ nodeId, key, uploadId, parts }) => {
        const cleanKey = validateObjectKey(key);
        const { client, config } = await this.resolveClientAndConfig(nodeId);
        this.assertWriteAllowed(config, 'upload');

        const sortedParts = [...parts]
          .sort((a: StorageMultipartPartRef, b: StorageMultipartPartRef) => a.partNumber - b.partNumber)
          .map((part) => ({
            PartNumber: part.partNumber,
            ETag: part.etag,
          }));

        const res = await client.send(
          new CompleteMultipartUploadCommand({
            Bucket: config.bucket,
            Key: cleanKey,
            UploadId: uploadId,
            MultipartUpload: { Parts: sortedParts },
          })
        );

        return {
          key: cleanKey,
          ...(res?.ETag ? { etag: String(res.ETag) } : {}),
          ...(res?.Location ? { location: String(res.Location) } : {}),
        };
      },

      abortMultipartUpload: async ({ nodeId, key, uploadId }) => {
        const cleanKey = validateObjectKey(key);
        const { client, config } = await this.resolveClientAndConfig(nodeId);
        await client.send(
          new AbortMultipartUploadCommand({
            Bucket: config.bucket,
            Key: cleanKey,
            UploadId: uploadId,
          })
        );
      },

      deleteObject: async ({ nodeId, key }) => {
        const cleanKey = validateObjectKey(key);
        const { client, config } = await this.resolveClientAndConfig(nodeId);
        this.assertWriteAllowed(config, 'delete');

        try {
          await client.send(
            new DeleteObjectCommand({
              Bucket: config.bucket,
              Key: cleanKey,
            })
          );
        } catch (err) {
          if (isObjectNotFoundError(err)) {
            return;
          }
          // Blueprint §4: Bei transientem S3-Fehler automatischer Eintrag in cleanup_queue
          const errMessage = err instanceof Error ? err.message : String(err);
          const queued = await this.enqueueCleanup({
            nodeId: config.nodeId,
            objectKey: cleanKey,
            lastError: errMessage.slice(0, 500),
            delaySeconds: 60,
          });
          if (!queued) {
            throw err;
          }
        }
      },

      healthCheck: async (nodeId?: string) => {
        const result = await this.checkNodeHealth(nodeId);
        return { ok: result.ok, nachricht: result.nachricht };
      },
    };
  }
}
