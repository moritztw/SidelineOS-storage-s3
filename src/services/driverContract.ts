import type { StorageMultipartPartRef } from '@sidelineos/plugin-sdk';
import type { StorageNodeStatus } from '../types/storage';

/**
 * Verbindlicher, backend-agnostischer Datenhandling-Vertrag zwischen
 * `SidelineOS-storage` (Basis-Plugin) und spezifischen Storage-Driver-Plugins
 * wie `SidelineOS-storage-s3` (Issue #2).
 *
 * Identisch dokumentiert in den AI-Studio-Handshake-Briefings für
 * `SidelineOS-core` und `SidelineOS-storage`.
 */
export interface StorageDriverCapabilities {
  /** Unterstützt direkte signierte Upload-/Download-URLs (z. B. S3/R2/MinIO/Garage). */
  directPresignedUrls: boolean;
  /** Unterstützt mehrteilige Uploads über Presigned Part-URLs. */
  multipartUpload: boolean;
}

export interface StorageDriverNodeDescriptor {
  driverId: string;
  nodeId: string;
  qualifiedNodeId: string;
  label: string;
  status: StorageNodeStatus;
  isDefault: boolean;
  endpoint?: string;
  region?: string;
  bucket?: string;
}

export interface StorageDriverObjectMeta {
  key: string;
  size: number;
  etag?: string;
  contentType?: string;
  lastModified?: string;
}

export interface StorageDriverListObjectsResult {
  objects: StorageDriverObjectMeta[];
  nextCursor?: string;
  isTruncated: boolean;
}

export interface StorageDriverAdapter {
  readonly driverId: string;
  readonly label: string;
  readonly capabilities: StorageDriverCapabilities;

  // ---- Pflicht-Datenhandling (für alle Backends) ----
  listNodes(): Promise<StorageDriverNodeDescriptor[]>;
  healthCheck(nodeId?: string): Promise<{ ok: boolean; nachricht: string; latencyMs?: number }>;
  statObject(params: { nodeId: string; key: string }): Promise<StorageDriverObjectMeta | null>;
  listObjects(params: {
    nodeId: string;
    prefix: string;
    cursor?: string;
    limit?: number;
  }): Promise<StorageDriverListObjectsResult>;
  readObjectStream(params: {
    nodeId: string;
    key: string;
  }): Promise<{ body: Uint8Array; contentType?: string; size: number; etag?: string }>;
  writeObjectStream(params: {
    nodeId: string;
    key: string;
    body: Uint8Array;
    contentType?: string;
  }): Promise<{ key: string; size: number; etag?: string }>;
  deleteObject(params: { nodeId: string; key: string }): Promise<void>;

  // ---- Optionale Direkt-Transfer-Operationen (Presigned URLs & Multipart) ----
  presignUpload?(params: {
    nodeId: string;
    key: string;
    contentType?: string;
    expiresInSeconds: number;
  }): Promise<{ url: string; key: string; expiresIn: number }>;
  presignDownload?(params: {
    nodeId: string;
    key: string;
    expiresInSeconds: number;
  }): Promise<{ url: string; key: string; expiresIn: number }>;
  initiateMultipartUpload?(params: {
    nodeId: string;
    key: string;
    contentType?: string;
  }): Promise<{ uploadId: string; key: string }>;
  presignMultipartPart?(params: {
    nodeId: string;
    key: string;
    uploadId: string;
    partNumber: number;
    expiresInSeconds: number;
  }): Promise<{ url: string; key: string; partNumber: number; expiresIn: number }>;
  completeMultipartUpload?(params: {
    nodeId: string;
    key: string;
    uploadId: string;
    parts: StorageMultipartPartRef[];
  }): Promise<{ key: string; etag?: string; location?: string }>;
  abortMultipartUpload?(params: {
    nodeId: string;
    key: string;
    uploadId: string;
  }): Promise<void>;
}
