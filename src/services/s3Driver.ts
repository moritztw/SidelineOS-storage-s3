import crypto from 'node:crypto';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import type {
  PluginDbScope,
  StorageDriverAdapter,
  StorageDriverConfigField,
  StorageDriverNodeDescriptor,
  StorageDriverObjectMeta,
  StorageMultipartPartRef,
  StorageNodeOwnerScope,
} from '@sidelineos/plugin-sdk';
import type { ResolvedStorageNodeConfig, StorageNodeRow } from '../types/storage';
import { encryptSecret } from './crypto';
import type { S3StorageProviderManager } from './s3Provider';
import { assertSafeByoEndpointUrl } from './ssrfGuard';
import {
  StorageValidationError,
  buildByoProbePrefix,
  clampPresignExpires,
  normalizeEtag,
  validateByoConfigFields,
  validateByoOwnerScope,
  validateNodeId,
  validateObjectKey,
} from './validation';

/**
 * Deklaratives Konfigurationsschema für den Self-Service-BYO-Assistenten in `SidelineOS-storage`
 * (Handshake `byo-storage-handshake.md` §3.2).
 */
export const S3_BYO_CONFIG_SCHEMA: readonly StorageDriverConfigField[] = [
  {
    key: 'endpoint',
    label: 'S3-Endpoint-URL (HTTPS)',
    labelEn: 'S3 Endpoint URL (HTTPS)',
    type: 'url',
    required: true,
    placeholder: 'https://<account>.r2.cloudflarestorage.com',
  },
  {
    key: 'region',
    label: 'Region',
    labelEn: 'Region',
    type: 'text',
    required: false,
    placeholder: 'auto oder eu-central-1',
  },
  {
    key: 'bucket',
    label: 'Bucket-Name',
    labelEn: 'Bucket Name',
    type: 'text',
    required: true,
    placeholder: 'mein-sidelineos-bucket',
  },
  {
    key: 'accessKeyId',
    label: 'Access Key ID',
    labelEn: 'Access Key ID',
    type: 'text',
    required: true,
    placeholder: 'AKIA… / R2 Access Key',
  },
  {
    key: 'secretAccessKey',
    label: 'Secret Access Key',
    labelEn: 'Secret Access Key',
    type: 'password',
    required: true,
    secret: true,
    placeholder: 'Wird verschlüsselt gespeichert',
  },
  {
    key: 'forcePathStyle',
    label: 'Force Path-Style (empfohlen für R2, MinIO & Garage)',
    labelEn: 'Force Path-Style (recommended for R2, MinIO & Garage)',
    type: 'boolean',
    required: false,
  },
];

function stripDriverPrefix(rawNodeId?: string): string | undefined {
  if (!rawNodeId) return undefined;
  const trimmed = rawNodeId.trim().toLowerCase();
  if (trimmed.startsWith('s3:')) {
    return trimmed.slice(3);
  }
  return trimmed;
}

function generateByoNodeId(): string {
  return `byo-${crypto.randomBytes(6).toString('hex')}`;
}

async function bodyToUint8Array(body: unknown): Promise<Uint8Array> {
  if (!body) return new Uint8Array(0);
  if (Buffer.isBuffer(body)) return new Uint8Array(body);
  if (body instanceof Uint8Array) return body;
  if (typeof body === 'string') return new Uint8Array(Buffer.from(body, 'utf8'));

  const candidate = body as {
    transformToByteArray?: () => Promise<Uint8Array>;
    [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array | Buffer | string>;
  };

  if (typeof candidate.transformToByteArray === 'function') {
    return candidate.transformToByteArray();
  }

  if (typeof candidate[Symbol.asyncIterator] === 'function') {
    const chunks: Buffer[] = [];
    for await (const chunk of candidate as AsyncIterable<Uint8Array | Buffer | string>) {
      if (Buffer.isBuffer(chunk)) chunks.push(chunk);
      else if (chunk instanceof Uint8Array) chunks.push(Buffer.from(chunk));
      else chunks.push(Buffer.from(String(chunk), 'utf8'));
    }
    return new Uint8Array(Buffer.concat(chunks));
  }

  throw new Error('Nicht unterstützter S3-Antwort-Stream.');
}

function isNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  return (
    e.name === 'NotFound' ||
    e.name === 'NoSuchKey' ||
    e.Code === 'NoSuchKey' ||
    e.$metadata?.httpStatusCode === 404
  );
}

/**
 * Übersetzt S3-/Netzwerkfehler in verständliche, geheimnisfreie Meldungen für den BYO-Assistenten.
 */
function formatByoProbeError(err: unknown, secretsToRedact: string[]): string {
  if (err instanceof StorageValidationError) {
    return err.message;
  }

  const rawName =
    err && typeof err === 'object'
      ? String((err as { name?: string; Code?: string }).Code ?? (err as { name?: string }).name ?? '')
      : '';
  let rawMessage = err instanceof Error ? err.message : String(err);

  // Niemals Zugangsdaten in Fehlermeldungen leaken
  for (const secret of secretsToRedact) {
    if (secret && secret.length >= 4) {
      rawMessage = rawMessage.split(secret).join('••••');
    }
  }

  const lower = `${rawName} ${rawMessage}`.toLowerCase();

  if (lower.includes('signaturedoesnotmatch') || lower.includes('invalidaccesskeyid')) {
    return 'Signatur- oder Zugangsdatenfehler: Bitte prüfe Access Key ID, Secret Access Key und Region.';
  }
  if (lower.includes('accessdenied') || lower.includes('403') || lower.includes('forbidden')) {
    return 'Zugriff verweigert (403): Der API-Key benötigt Lese-, Schreib- und Löschrechte (GetObject, PutObject, DeleteObject, ListBucket) auf den Bucket.';
  }
  if (lower.includes('nosuchbucket') || lower.includes('404')) {
    return 'Bucket nicht gefunden (404): Bitte prüfe Bucket-Name, Region und die Path-Style-Option.';
  }
  if (lower.includes('cert') || lower.includes('tls') || lower.includes('ssl')) {
    return 'TLS-/Zertifikatsfehler beim Verbindungsaufbau zum S3-Endpoint.';
  }
  if (lower.includes('cors')) {
    return 'CORS-Fehler: Bitte erlaube PUT/GET/HEAD für deine SidelineOS-Domain in der Bucket-CORS-Konfiguration.';
  }
  if (lower.includes('enotfound') || lower.includes('econnrefused') || lower.includes('etimedout')) {
    return 'Netzwerkfehler: Der S3-Endpoint ist nicht erreichbar. Bitte prüfe URL und Firewall.';
  }

  return `Verbindungstest fehlgeschlagen: ${rawMessage.slice(0, 280)}`;
}

/**
 * Erzeugt den offiziellen SDK-v3.0-`StorageDriverAdapter` (`driverId: 's3'`) für
 * `SidelineOS-storage` und `SidelineOS-core` (`storage:driver`), inklusive
 * Multi-Pool Self-Service-BYO-Unterstützung (`supportsSelfService: true`).
 */
export function createS3StorageDriver(
  providerManager: S3StorageProviderManager,
  getDbScope?: () => PluginDbScope | null
): StorageDriverAdapter {
  const resolveDb = async (): Promise<PluginDbScope | undefined> => {
    const explicit = getDbScope?.();
    if (explicit) return explicit;
    return (await providerManager.resolveDbScope()) ?? undefined;
  };

  return {
    driverId: 's3',
    label: 'S3 / R2 / MinIO / Garage',
    capabilities: {
      directPresignedUrls: true,
      multipartUpload: true,
    },
    supportsSelfService: true,
    configSchema: S3_BYO_CONFIG_SCHEMA,

    listNodes: async (): Promise<StorageDriverNodeDescriptor[]> => {
      const db = await resolveDb();
      if (!db) {
        if (providerManager.hasEnvFallbackConfigured()) {
          const cfg = await providerManager.resolveNodeConfig('default');
          return [
            {
              driverId: 's3',
              nodeId: cfg.nodeId,
              qualifiedNodeId: `s3:${cfg.nodeId}`,
              label: cfg.label,
              status: cfg.status,
              isDefault: cfg.isDefault,
              ownerScope: 'system',
              endpoint: cfg.endpoint,
              region: cfg.region,
              bucket: cfg.bucket,
            },
          ];
        }
        return [];
      }

      const res = await db.query<StorageNodeRow>(
        `SELECT node_id, owner_scope, label, endpoint, region, bucket, status, is_default, created_at
           FROM storage_nodes
          ORDER BY (owner_scope = 'system') DESC, is_default DESC, created_at ASC`
      );

      return res.rows.map((row) => {
        const ownerScope = (row.owner_scope ?? 'system') as StorageNodeOwnerScope;
        return {
          driverId: 's3',
          nodeId: row.node_id,
          qualifiedNodeId: `s3:${row.node_id}`,
          label: row.label,
          status: row.status,
          isDefault: ownerScope === 'system' ? Boolean(row.is_default) : false,
          ownerScope,
          endpoint: row.endpoint,
          region: row.region || 'auto',
          bucket: row.bucket,
        };
      });
    },

    healthCheck: async (nodeId?: string) => {
      const db = await resolveDb();
      const result = await providerManager.checkNodeHealth(stripDriverPrefix(nodeId), db);
      return {
        ok: result.ok,
        nachricht: result.nachricht,
        latencyMs: result.latencyMs,
      };
    },

    /**
     * BYO-Verbindungstest (Handshake §3.4 & §3.5):
     * 1. Strenger DNS-SSRF-Guard + HTTPS-Pflicht.
     * 2. Prüft Lesezugriff (HeadBucket + ListObjectsV2 MaxKeys=1).
     * 3. Prüft Schreib- & Löschzugriff mittels kurzlebiger Probe-Datei unter
     *    `<ownerPrefix>.sidelineos-probe-<random>` mit garantiertem Aufräumen.
     */
    testScopedNodeConfig: async ({ ownerScope, config }) => {
      const startedAt = Date.now();
      let secretsToRedact: string[] = [];

      try {
        const validScope = validateByoOwnerScope(ownerScope);
        const validated = validateByoConfigFields(config, { requireCredentials: true });
        secretsToRedact = [validated.secretAccessKey ?? '', validated.accessKeyId ?? ''];

        const safeEndpoint = await assertSafeByoEndpointUrl(validated.endpoint, {
          env: providerManager.env,
          dnsLookup: providerManager.dnsLookup,
        });

        const ephemeralCfg: ResolvedStorageNodeConfig = {
          nodeId: 'byo-probe',
          ownerScope: validScope,
          label: 'BYO Probe',
          endpoint: safeEndpoint,
          region: validated.region,
          bucket: validated.bucket,
          accessKeyId: validated.accessKeyId!,
          secretAccessKey: validated.secretAccessKey!,
          forcePathStyle: validated.forcePathStyle,
          isDefault: false,
          status: 'ACTIVE',
        };

        const client = providerManager.createEphemeralClient(ephemeralCfg);
        const probePrefix = buildByoProbePrefix(validScope);
        const probeKey = `${probePrefix}.sidelineos-probe-${crypto.randomBytes(6).toString('hex')}`;
        const probePayload = Buffer.from(`sidelineos-byo-probe:${Date.now()}`, 'utf8');
        let probeWritten = false;

        try {
          // 1. Bucket-Erreichbarkeit & List-Rechte
          await client.send(new HeadBucketCommand({ Bucket: validated.bucket }));
          await client.send(
            new ListObjectsV2Command({
              Bucket: validated.bucket,
              Prefix: probePrefix,
              MaxKeys: 1,
            })
          );

          // 2. Schreib- & Lese-Verifikation
          await client.send(
            new PutObjectCommand({
              Bucket: validated.bucket,
              Key: probeKey,
              Body: probePayload,
              ContentType: 'text/plain',
            })
          );
          probeWritten = true;

          await client.send(
            new HeadObjectCommand({
              Bucket: validated.bucket,
              Key: probeKey,
            })
          );

          // 3. Löschrechte verifizieren und Probe unmittelbar entfernen
          await client.send(
            new DeleteObjectCommand({
              Bucket: validated.bucket,
              Key: probeKey,
            })
          );
          probeWritten = false;
        } finally {
          if (probeWritten) {
            try {
              await client.send(
                new DeleteObjectCommand({
                  Bucket: validated.bucket,
                  Key: probeKey,
                })
              );
            } catch {
              // Best-Effort-Cleanup bei abgebrochenem Test
            }
          }
          try {
            client.destroy?.();
          } catch {
            // Ignoriere Destroy-Fehler bei Mock-Clients
          }
        }

        const latencyMs = Math.max(0, Date.now() - startedAt);
        return {
          ok: true,
          nachricht: `Verbindung zu Bucket "${validated.bucket}" erfolgreich (Lesen, Schreiben & Löschen verifiziert in ${latencyMs} ms).`,
          latencyMs,
        };
      } catch (err) {
        const latencyMs = Math.max(0, Date.now() - startedAt);
        return {
          ok: false,
          nachricht: formatByoProbeError(err, secretsToRedact),
          latencyMs,
        };
      }
    },

    /**
     * Legt einen mandantenisolierten BYO-Node an oder aktualisiert ihn (Handshake §3.1–§3.5).
     * Generiert bei Neuanlage automatisch eine kollisionsfreie ID (`byo-<12-hex>`),
     * verschlüsselt Zugangsdaten mit AES-256-GCM und verweigert Fremd-Scope-Überschreibungen.
     */
    upsertScopedNode: async ({ ownerScope, nodeId, label, config }) => {
      const validScope = validateByoOwnerScope(ownerScope);
      const cleanLabel = typeof label === 'string' ? label.trim() : '';
      if (!cleanLabel || cleanLabel.length > 120) {
        throw new StorageValidationError(
          'Anzeigename (label) ist erforderlich (max. 120 Zeichen).',
          'INVALID_LABEL'
        );
      }

      const db = await resolveDb();
      if (!db) {
        throw new StorageValidationError(
          'Datenbankverbindung für S3-Storage-Driver ist nicht initialisiert.',
          'DB_SCOPE_UNAVAILABLE',
          503
        );
      }

      const requestedId = nodeId ? validateNodeId(stripDriverPrefix(nodeId)) : null;
      let existingRow: StorageNodeRow | null = null;

      if (requestedId) {
        const res = await db.query<StorageNodeRow>(
          `SELECT node_id, owner_scope, label, endpoint, region, bucket, access_key_enc, secret_key_enc,
                  force_path_style, is_default, status, created_at
             FROM storage_nodes
            WHERE node_id = $1
            LIMIT 1`,
          [requestedId]
        );
        if (res.rows.length > 0) {
          existingRow = res.rows[0];
          const existingScope = (existingRow.owner_scope ?? 'system') as StorageNodeOwnerScope;
          if (existingScope !== validScope) {
            throw new StorageValidationError(
              `Storage-Node "${requestedId}" gehört nicht zum Scope "${validScope}".`,
              'BYO_NODE_SCOPE_MISMATCH',
              403
            );
          }
        }
      }

      const validated = validateByoConfigFields(config, {
        requireCredentials: !existingRow,
      });

      const safeEndpoint = await assertSafeByoEndpointUrl(validated.endpoint, {
        env: providerManager.env,
        dnsLookup: providerManager.dnsLookup,
      });

      const targetNodeId = requestedId ?? generateByoNodeId();
      const accessKeyEnc = validated.accessKeyId
        ? encryptSecret(validated.accessKeyId, providerManager.env)
        : existingRow!.access_key_enc;
      const secretKeyEnc = validated.secretAccessKey
        ? encryptSecret(validated.secretAccessKey, providerManager.env)
        : existingRow!.secret_key_enc;

      let savedRow: StorageNodeRow;
      if (existingRow) {
        const updated = await db.query<StorageNodeRow>(
          `UPDATE storage_nodes
              SET label = $2,
                  endpoint = $3,
                  region = $4,
                  bucket = $5,
                  access_key_enc = $6,
                  secret_key_enc = $7,
                  force_path_style = $8,
                  is_default = FALSE,
                  status = 'ACTIVE'
            WHERE node_id = $1 AND owner_scope = $9
            RETURNING node_id, owner_scope, label, endpoint, region, bucket, access_key_enc, secret_key_enc,
                      force_path_style, is_default, status, created_at`,
          [
            targetNodeId,
            cleanLabel,
            safeEndpoint,
            validated.region,
            validated.bucket,
            accessKeyEnc,
            secretKeyEnc,
            validated.forcePathStyle,
            validScope,
          ]
        );
        if (updated.rows.length === 0) {
          throw new StorageValidationError(
            `BYO-Node "${targetNodeId}" konnte nicht aktualisiert werden.`,
            'BYO_NODE_SCOPE_MISMATCH',
            403
          );
        }
        savedRow = updated.rows[0];
      } else {
        const inserted = await db.query<StorageNodeRow>(
          `INSERT INTO storage_nodes
            (node_id, owner_scope, label, endpoint, region, bucket, access_key_enc, secret_key_enc,
             force_path_style, is_default, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, FALSE, 'ACTIVE')
           RETURNING node_id, owner_scope, label, endpoint, region, bucket, access_key_enc, secret_key_enc,
                     force_path_style, is_default, status, created_at`,
          [
            targetNodeId,
            validScope,
            cleanLabel,
            safeEndpoint,
            validated.region,
            validated.bucket,
            accessKeyEnc,
            secretKeyEnc,
            validated.forcePathStyle,
          ]
        );
        savedRow = inserted.rows[0];
      }

      providerManager.invalidateClient(targetNodeId);

      return {
        driverId: 's3',
        nodeId: savedRow.node_id,
        qualifiedNodeId: `s3:${savedRow.node_id}`,
        label: savedRow.label,
        status: savedRow.status,
        isDefault: false,
        ownerScope: validScope,
        endpoint: savedRow.endpoint,
        region: savedRow.region || 'auto',
        bucket: savedRow.bucket,
      };
    },

    /**
     * Löscht einen mandanteneigenen BYO-Node nach strenger Scope-Prüfung.
     */
    deleteScopedNode: async ({ ownerScope, nodeId }) => {
      const validScope = validateByoOwnerScope(ownerScope);
      const cleanNodeId = validateNodeId(stripDriverPrefix(nodeId));

      const db = await resolveDb();
      if (!db) {
        throw new StorageValidationError(
          'Datenbankverbindung für S3-Storage-Driver ist nicht initialisiert.',
          'DB_SCOPE_UNAVAILABLE',
          503
        );
      }

      const existing = await db.query<{ node_id: string; owner_scope?: StorageNodeOwnerScope }>(
        `SELECT node_id, owner_scope FROM storage_nodes WHERE node_id = $1 LIMIT 1`,
        [cleanNodeId]
      );
      if (existing.rows.length === 0) {
        throw new StorageValidationError(
          `Storage-Node "${cleanNodeId}" nicht gefunden.`,
          'NODE_NOT_FOUND',
          404
        );
      }

      const existingScope = (existing.rows[0].owner_scope ?? 'system') as StorageNodeOwnerScope;
      if (existingScope !== validScope) {
        throw new StorageValidationError(
          `Löschen verweigert: Storage-Node "${cleanNodeId}" gehört nicht zum Scope "${validScope}".`,
          'BYO_NODE_SCOPE_MISMATCH',
          403
        );
      }

      await db.query(`DELETE FROM storage_nodes WHERE node_id = $1 AND owner_scope = $2`, [
        cleanNodeId,
        validScope,
      ]);
      providerManager.invalidateClient(cleanNodeId);
    },

    statObject: async ({ nodeId, key }): Promise<StorageDriverObjectMeta | null> => {
      const cleanKey = validateObjectKey(key);
      const db = await resolveDb();
      const { client, config } = await providerManager.resolveClientAndConfig(
        stripDriverPrefix(nodeId),
        db
      );
      try {
        const head = await client.send(
          new HeadObjectCommand({
            Bucket: config.bucket,
            Key: cleanKey,
          })
        );
        return {
          key: cleanKey,
          size: Math.max(0, Math.floor(Number(head?.ContentLength ?? 0))),
          etag: normalizeEtag(head?.ETag ? String(head.ETag) : undefined) || undefined,
          contentType: head?.ContentType ? String(head.ContentType) : undefined,
          lastModified:
            head?.LastModified instanceof Date
              ? head.LastModified.toISOString()
              : head?.LastModified
                ? String(head.LastModified)
                : undefined,
        };
      } catch (err) {
        if (isNotFoundError(err)) return null;
        throw err;
      }
    },

    listObjects: async ({ nodeId, prefix, cursor, limit }) => {
      const cleanPrefix = prefix.replace(/^\/+/, '');
      if (cleanPrefix.includes('..') || cleanPrefix.includes('\\')) {
        throw new Error('Ungültiger Objekt-Präfix.');
      }
      const db = await resolveDb();
      const { client, config } = await providerManager.resolveClientAndConfig(
        stripDriverPrefix(nodeId),
        db
      );
      const res = await client.send(
        new ListObjectsV2Command({
          Bucket: config.bucket,
          Prefix: cleanPrefix,
          ...(cursor ? { ContinuationToken: cursor } : {}),
          ...(limit ? { MaxKeys: Math.max(1, Math.min(1000, Math.floor(limit))) } : {}),
        })
      );

      const contents = Array.isArray(res?.Contents) ? res.Contents : [];
      const objects: StorageDriverObjectMeta[] = contents
        .filter((item: any) => Boolean(item?.Key))
        .map((item: any) => ({
          key: String(item.Key),
          size: Math.max(0, Math.floor(Number(item.Size ?? 0))),
          etag: normalizeEtag(item.ETag ? String(item.ETag) : undefined) || undefined,
          lastModified:
            item.LastModified instanceof Date
              ? item.LastModified.toISOString()
              : item.LastModified
                ? String(item.LastModified)
                : undefined,
        }));

      return {
        objects,
        nextCursor: res?.IsTruncated ? (res.NextContinuationToken as string | undefined) : undefined,
        isTruncated: Boolean(res?.IsTruncated),
      };
    },

    readObjectStream: async ({ nodeId, key }) => {
      const cleanKey = validateObjectKey(key);
      const db = await resolveDb();
      const { client, config } = await providerManager.resolveClientAndConfig(
        stripDriverPrefix(nodeId),
        db
      );
      const res = await client.send(
        new GetObjectCommand({
          Bucket: config.bucket,
          Key: cleanKey,
        })
      );
      const body = await bodyToUint8Array(res?.Body);
      return {
        body,
        size: body.byteLength,
        contentType: res?.ContentType ? String(res.ContentType) : undefined,
        etag: normalizeEtag(res?.ETag ? String(res.ETag) : undefined) || undefined,
      };
    },

    writeObjectStream: async ({ nodeId, key, body, contentType }) => {
      const cleanKey = validateObjectKey(key);
      const db = await resolveDb();
      const { client, config } = await providerManager.resolveClientAndConfig(
        stripDriverPrefix(nodeId),
        db
      );
      providerManager.assertWriteAllowed(config, 'upload');

      const res = await client.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: cleanKey,
          Body: Buffer.from(body),
          ...(contentType ? { ContentType: contentType } : {}),
        })
      );
      return {
        key: cleanKey,
        size: body.byteLength,
        etag: normalizeEtag(res?.ETag ? String(res.ETag) : undefined) || undefined,
      };
    },

    deleteObject: async ({ nodeId, key }) => {
      const cleanKey = validateObjectKey(key);
      const db = await resolveDb();
      const { client, config } = await providerManager.resolveClientAndConfig(
        stripDriverPrefix(nodeId),
        db
      );
      providerManager.assertWriteAllowed(config, 'delete');

      try {
        await client.send(
          new DeleteObjectCommand({
            Bucket: config.bucket,
            Key: cleanKey,
          })
        );
      } catch (err) {
        if (isNotFoundError(err)) {
          return;
        }
        throw err;
      }
    },

    presignUpload: async ({ nodeId, key, contentType, expiresInSeconds }) => {
      const cleanKey = validateObjectKey(key);
      const expiresIn = clampPresignExpires(expiresInSeconds);
      const db = await resolveDb();
      const { client, config } = await providerManager.resolveClientAndConfig(
        stripDriverPrefix(nodeId),
        db
      );
      providerManager.assertWriteAllowed(config, 'upload');

      const command = new PutObjectCommand({
        Bucket: config.bucket,
        Key: cleanKey,
        ...(contentType ? { ContentType: contentType } : {}),
      });
      const url = await providerManager.presignFn(client, command, { expiresIn });
      return { url, key: cleanKey, expiresIn };
    },

    presignDownload: async ({ nodeId, key, expiresInSeconds }) => {
      const cleanKey = validateObjectKey(key);
      const expiresIn = clampPresignExpires(expiresInSeconds);
      const db = await resolveDb();
      const { client, config } = await providerManager.resolveClientAndConfig(
        stripDriverPrefix(nodeId),
        db
      );

      const command = new GetObjectCommand({
        Bucket: config.bucket,
        Key: cleanKey,
      });
      const url = await providerManager.presignFn(client, command, { expiresIn });
      return { url, key: cleanKey, expiresIn };
    },

    initiateMultipartUpload: async ({ nodeId, key, contentType }) => {
      const cleanKey = validateObjectKey(key);
      const db = await resolveDb();
      const { client, config } = await providerManager.resolveClientAndConfig(
        stripDriverPrefix(nodeId),
        db
      );
      providerManager.assertWriteAllowed(config, 'upload');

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
      const db = await resolveDb();
      const { client, config } = await providerManager.resolveClientAndConfig(
        stripDriverPrefix(nodeId),
        db
      );
      providerManager.assertWriteAllowed(config, 'upload');

      const command = new UploadPartCommand({
        Bucket: config.bucket,
        Key: cleanKey,
        UploadId: uploadId,
        PartNumber: partNumber,
      });
      const url = await providerManager.presignFn(client, command, { expiresIn });
      return { url, key: cleanKey, partNumber, expiresIn };
    },

    completeMultipartUpload: async ({ nodeId, key, uploadId, parts }) => {
      const cleanKey = validateObjectKey(key);
      const db = await resolveDb();
      const { client, config } = await providerManager.resolveClientAndConfig(
        stripDriverPrefix(nodeId),
        db
      );
      providerManager.assertWriteAllowed(config, 'upload');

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
      const db = await resolveDb();
      const { client, config } = await providerManager.resolveClientAndConfig(
        stripDriverPrefix(nodeId),
        db
      );
      await client.send(
        new AbortMultipartUploadCommand({
          Bucket: config.bucket,
          Key: cleanKey,
          UploadId: uploadId,
        })
      );
    },
  };
}
