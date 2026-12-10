import { HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { PluginDbScope, StorageNodeOwnerScope } from '@sidelineos/plugin-sdk';
import type {
  NodeHealthCheckResult,
  ResolvedStorageNodeConfig,
  StorageNodeRow,
} from '../types/storage';
import { decryptSecret, type CryptoEnv } from './crypto';
import type { DnsLookupFn } from './ssrfGuard';
import { StorageValidationError, validateEndpointUrl } from './validation';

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
  dnsLookup?: DnsLookupFn;
}

const DEFAULT_CLIENT_FACTORY: S3ClientFactory = (cfg) =>
  new S3Client({
    region: cfg.region || 'auto',
    endpoint: cfg.endpoint,
    forcePathStyle: cfg.forcePathStyle,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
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
    cfg.ownerScope,
    cfg.endpoint,
    cfg.region,
    cfg.bucket,
    cfg.forcePathStyle ? '1' : '0',
    cfg.status,
    cfg.accessKeyId,
    cfg.secretAccessKey.length,
  ].join('|');
}

/**
 * Verwaltet den internen `Map<string, S3Client>`-Cache pro `nodeId`,
 * entschlüsselt Zugangsdaten nur im Arbeitsspeicher und stellt die
 * Node-Auflösung für System- sowie BYO-Self-Service-Nodes bereit.
 */
export class S3StorageProviderManager {
  private readonly clientCache = new Map<string, CachedClientEntry>();
  readonly env: CryptoEnv & Record<string, string | undefined>;
  private readonly clientFactory: S3ClientFactory;
  readonly presignFn: PresignFn;
  readonly dnsLookup?: DnsLookupFn;
  private dbScope: PluginDbScope | null = null;
  private lazyPgPool: any = null;
  private lazyPgAttempted = false;

  constructor(options: StorageProviderManagerOptions = {}) {
    this.env = options.env ?? (process.env as CryptoEnv & Record<string, string | undefined>);
    this.clientFactory = options.clientFactory ?? DEFAULT_CLIENT_FACTORY;
    this.presignFn = options.presignFn ?? DEFAULT_PRESIGN_FN;
    this.dnsLookup = options.dnsLookup;
  }

  /** Bindet den vom Core übergebenen isolierten `PluginDbScope` (`plugin_storage_s3`). */
  bindDbScope(db: PluginDbScope): void {
    this.dbScope = db;
  }

  /** Erzeugt einen ungecachten, kurzlebigen S3Client (z. B. für BYO-Verbindungstests). */
  createEphemeralClient(cfg: ResolvedStorageNodeConfig): S3ClientLike {
    return this.clientFactory(cfg);
  }

  /** Invalidiert den zwischengespeicherten S3Client eines Nodes sofort. */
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
      ownerScope: 'system',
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
   * Stellt sicher, dass `storageDriver` auch bei einem Kaltstart vor dem ersten
   * Admin-Request auf `plugin_storage_s3` zugreifen kann (sofern `DATABASE_URL` gesetzt ist).
   */
  async resolveDbScope(): Promise<PluginDbScope | null> {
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
      ownerScope: (row.owner_scope ?? 'system') as StorageNodeOwnerScope,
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
   * Akzeptiert auch `s3:`-qualifizierte Node-IDs (z. B. `s3:garage-eu-1`, `s3:byo-...`).
   * Der Default-Fallback greift strikt nur auf `owner_scope = 'system'`.
   */
  async resolveNodeConfig(
    requestedNodeId?: string,
    explicitDb?: PluginDbScope
  ): Promise<ResolvedStorageNodeConfig> {
    const db = explicitDb ?? (await this.resolveDbScope());
    const rawTrimmed = requestedNodeId?.trim().toLowerCase() || 'default';
    const targetId = rawTrimmed.startsWith('s3:') ? rawTrimmed.slice(3) || 'default' : rawTrimmed;

    if (db) {
      const exact = await db.query<StorageNodeRow>(
        `SELECT node_id, owner_scope, label, endpoint, region, bucket, access_key_enc, secret_key_enc,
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
          `SELECT node_id, owner_scope, label, endpoint, region, bucket, access_key_enc, secret_key_enc,
                  force_path_style, is_default, status, created_at
             FROM storage_nodes
            WHERE owner_scope = 'system'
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

  assertWriteAllowed(config: ResolvedStorageNodeConfig, operation: 'upload' | 'delete'): void {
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
      const cleanId = nodeId?.trim().replace(/^s3:/i, '') || 'default';
      return {
        nodeId: cleanId,
        ok: false,
        nachricht: `Verbindung zu Node "${cleanId}" fehlgeschlagen: ${message}`,
        latencyMs,
        checkedAt,
      };
    }
  }
}
