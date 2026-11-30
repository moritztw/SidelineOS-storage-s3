import {
  AbortMultipartUploadCommand,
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
  PluginDbScope,
  StorageDriverAdapter,
  StorageDriverNodeDescriptor,
  StorageDriverObjectMeta,
  StorageMultipartPartRef,
} from '@sidelineos/plugin-sdk';
import type { StorageNodeRow } from '../types/storage';
import type { S3StorageProviderManager } from './s3Provider';
import { clampPresignExpires, normalizeEtag, validateObjectKey } from './validation';

function stripDriverPrefix(rawNodeId?: string): string | undefined {
  if (!rawNodeId) return undefined;
  const trimmed = rawNodeId.trim().toLowerCase();
  if (trimmed.startsWith('s3:')) {
    return trimmed.slice(3);
  }
  return trimmed;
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
 * Erzeugt den offiziellen SDK-v2.0-`StorageDriverAdapter` (`driverId: 's3'`) für
 * `SidelineOS-storage` und `SidelineOS-core` (`storage:driver`).
 *
 * Implementiert alle 7 Pflicht-Datenhandling-Methoden sowie alle 6 optionalen
 * Direkt-Transfer-Operationen (Presigned URLs & Multipart) inklusive `s3:`-Präfix-Normalisierung.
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
              endpoint: cfg.endpoint,
              region: cfg.region,
              bucket: cfg.bucket,
            },
          ];
        }
        return [];
      }

      const res = await db.query<StorageNodeRow>(
        `SELECT node_id, label, endpoint, region, bucket, status, is_default, created_at
           FROM storage_nodes
          ORDER BY is_default DESC, created_at ASC`
      );

      return res.rows.map((row) => ({
        driverId: 's3',
        nodeId: row.node_id,
        qualifiedNodeId: `s3:${row.node_id}`,
        label: row.label,
        status: row.status,
        isDefault: Boolean(row.is_default),
        endpoint: row.endpoint,
        region: row.region || 'auto',
        bucket: row.bucket,
      }));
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
        // Transiente Fehler werden an SidelineOS-storage weitergereicht,
        // damit die zentrale Cleanup-Queue das Retry-Backoff übernimmt.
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
