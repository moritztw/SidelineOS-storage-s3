import type { StorageNodeStatus, StorageNodeUpsertInput } from '../types/storage';

const NODE_ID_REGEX = /^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/;
const BUCKET_NAME_REGEX = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const REGION_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const VALID_STATUSES: ReadonlySet<StorageNodeStatus> = new Set([
  'ACTIVE',
  'DRAINING',
  'READONLY',
]);

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  '0.0.0.0',
  'fd00:ec2::254',
  '[fd00:ec2::254]',
]);

export class StorageValidationError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, code = 'VALIDATION_ERROR', statusCode = 400) {
    super(message);
    this.name = 'StorageValidationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function validateNodeId(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new StorageValidationError('nodeId muss eine Zeichenkette sein.', 'INVALID_NODE_ID');
  }
  const normalized = raw.trim().toLowerCase();
  if (!normalized || !NODE_ID_REGEX.test(normalized)) {
    throw new StorageValidationError(
      'Ungültige nodeId. Erlaubt sind 3–48 Zeichen aus Kleinbuchstaben, Ziffern und Bindestrichen (z. B. "default", "garage-eu-1").',
      'INVALID_NODE_ID'
    );
  }
  return normalized;
}

export function validateEndpointUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new StorageValidationError('Endpoint-URL ist erforderlich.', 'INVALID_ENDPOINT');
  }
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new StorageValidationError(
      'Endpoint muss eine gültige http://- oder https://-URL sein.',
      'INVALID_ENDPOINT'
    );
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new StorageValidationError(
      'Nur http:// und https:// sind als S3-Endpoint-Protokoll zulässig.',
      'INVALID_ENDPOINT_SCHEME'
    );
  }

  if (parsed.username || parsed.password) {
    throw new StorageValidationError(
      'Endpoint-URL darf keine eingebetteten Zugangsdaten enthalten.',
      'INVALID_ENDPOINT_CREDENTIALS'
    );
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    BLOCKED_METADATA_HOSTS.has(hostname) ||
    hostname.startsWith('169.254.') ||
    hostname.includes('169.254.169.254')
  ) {
    throw new StorageValidationError(
      'Cloud-Metadaten- oder Link-Local-Adressen sind als S3-Endpoint gesperrt.',
      'BLOCKED_ENDPOINT_HOST'
    );
  }

  return parsed.toString().replace(/\/+$/, '');
}

export function validateBucketName(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new StorageValidationError('Bucket-Name ist erforderlich.', 'INVALID_BUCKET');
  }
  const bucket = raw.trim().toLowerCase();
  if (!BUCKET_NAME_REGEX.test(bucket) || bucket.includes('..')) {
    throw new StorageValidationError(
      'Ungültiger S3-Bucket-Name (3–63 Zeichen, Kleinbuchstaben, Ziffern, Punkte und Bindestriche).',
      'INVALID_BUCKET'
    );
  }
  return bucket;
}

export function validateRegion(raw: unknown): string {
  if (raw === undefined || raw === null || raw === '') {
    return 'auto';
  }
  if (typeof raw !== 'string') {
    throw new StorageValidationError('Region muss eine Zeichenkette sein.', 'INVALID_REGION');
  }
  const region = raw.trim();
  if (!REGION_REGEX.test(region)) {
    throw new StorageValidationError(
      'Ungültige Region (z. B. "auto", "eu-central-1", "garage").',
      'INVALID_REGION'
    );
  }
  return region;
}

export function validateNodeStatus(raw: unknown): StorageNodeStatus {
  if (raw === undefined || raw === null || raw === '') {
    return 'ACTIVE';
  }
  if (typeof raw !== 'string' || !VALID_STATUSES.has(raw as StorageNodeStatus)) {
    throw new StorageValidationError(
      'Status muss ACTIVE, DRAINING oder READONLY sein.',
      'INVALID_STATUS'
    );
  }
  return raw as StorageNodeStatus;
}

export function validateObjectKey(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new StorageValidationError('Objekt-Schlüssel fehlt.', 'INVALID_OBJECT_KEY');
  }
  const normalized = raw.trim().replace(/^\/+/, '');
  if (
    !normalized ||
    normalized.length > 1024 ||
    normalized.includes('..') ||
    normalized.includes('\\') ||
    normalized.includes('\0')
  ) {
    throw new StorageValidationError(
      'Ungültiger S3-Objekt-Schlüssel (keine Pfad-Traversal-Sequenzen erlaubt).',
      'INVALID_OBJECT_KEY'
    );
  }
  return normalized;
}

export function validateNodeUpsertInput(
  raw: unknown,
  options: { requireCredentials: boolean; forcedNodeId?: string }
): StorageNodeUpsertInput & {
  region: string;
  forcePathStyle: boolean;
  isDefault: boolean;
  status: StorageNodeStatus;
} {
  const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const nodeId = validateNodeId(options.forcedNodeId ?? body.nodeId);

  const label = typeof body.label === 'string' ? body.label.trim() : '';
  if (!label || label.length > 120) {
    throw new StorageValidationError(
      'Anzeigename (label) ist erforderlich (max. 120 Zeichen).',
      'INVALID_LABEL'
    );
  }

  const endpoint = validateEndpointUrl(body.endpoint);
  const region = validateRegion(body.region);
  const bucket = validateBucketName(body.bucket);
  const status = validateNodeStatus(body.status);
  const forcePathStyle =
    typeof body.forcePathStyle === 'boolean' ? body.forcePathStyle : true;
  const isDefault = typeof body.isDefault === 'boolean' ? body.isDefault : false;

  const accessKey = typeof body.accessKey === 'string' ? body.accessKey.trim() : '';
  const secretKey = typeof body.secretKey === 'string' ? body.secretKey.trim() : '';

  if (options.requireCredentials) {
    if (!accessKey) {
      throw new StorageValidationError('Access Key ID ist erforderlich.', 'MISSING_ACCESS_KEY');
    }
    if (!secretKey) {
      throw new StorageValidationError('Secret Access Key ist erforderlich.', 'MISSING_SECRET_KEY');
    }
  } else if ((accessKey && !secretKey) || (!accessKey && secretKey)) {
    throw new StorageValidationError(
      'Beim Ändern der Zugangsdaten müssen sowohl Access Key ID als auch Secret Access Key angegeben werden.',
      'INCOMPLETE_CREDENTIALS'
    );
  }

  return {
    nodeId,
    label,
    endpoint,
    region,
    bucket,
    ...(accessKey ? { accessKey } : {}),
    ...(secretKey ? { secretKey } : {}),
    forcePathStyle,
    isDefault,
    status,
  };
}

export function clampPresignExpires(seconds: number | undefined): number {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) {
    return 900;
  }
  return Math.max(60, Math.min(86_400, Math.floor(seconds)));
}

export function normalizeEtag(etag: string | undefined): string {
  return (etag ?? '').replace(/^"+|"+$/g, '').trim().toLowerCase();
}

const BYO_OWNER_SCOPE_REGEX = /^(space|user):([a-zA-Z0-9][a-zA-Z0-9._-]{0,127})$/;

export function validateByoOwnerScope(raw: unknown): `space:${string}` | `user:${string}` {
  if (typeof raw !== 'string') {
    throw new StorageValidationError(
      'ownerScope muss "space:<id>" oder "user:<uuid>" sein.',
      'INVALID_OWNER_SCOPE'
    );
  }
  const trimmed = raw.trim();
  const match = trimmed.match(BYO_OWNER_SCOPE_REGEX);
  if (!match || trimmed.includes('..')) {
    throw new StorageValidationError(
      'Ungültiger ownerScope. Erlaubt sind ausschließlich "space:<id>" oder "user:<uuid>".',
      'INVALID_OWNER_SCOPE'
    );
  }
  return trimmed as `space:${string}` | `user:${string}`;
}

/**
 * Erzeugt den kanonischen, mandantenisolierten Präfix für den BYO-Verbindungstest
 * (SDK v3.0 Unified Space Model: `spaces/<spaceId>/` bzw. `users/<userUuid>/`).
 */
export function buildByoProbePrefix(ownerScope: `space:${string}` | `user:${string}`): string {
  const valid = validateByoOwnerScope(ownerScope);
  if (valid.startsWith('space:')) {
    return `spaces/${valid.slice(6)}/`;
  }
  return `users/${valid.slice(5)}/`;
}

export interface ValidatedByoConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  forcePathStyle: boolean;
}

export function validateByoConfigFields(
  rawConfig: unknown,
  options: { requireCredentials: boolean }
): ValidatedByoConfig {
  const cfg = (rawConfig && typeof rawConfig === 'object' ? rawConfig : {}) as Record<
    string,
    unknown
  >;

  const rawEndpoint = typeof cfg.endpoint === 'string' ? cfg.endpoint.trim() : '';
  if (!rawEndpoint) {
    throw new StorageValidationError('Endpoint-URL ist erforderlich.', 'INVALID_ENDPOINT');
  }

  const region = validateRegion(cfg.region);
  const bucket = validateBucketName(cfg.bucket);
  const forcePathStyle =
    typeof cfg.forcePathStyle === 'boolean'
      ? cfg.forcePathStyle
      : cfg.forcePathStyle === 'false'
        ? false
        : true;

  const accessKeyId =
    typeof cfg.accessKeyId === 'string'
      ? cfg.accessKeyId.trim()
      : typeof cfg.accessKey === 'string'
        ? cfg.accessKey.trim()
        : '';
  const secretAccessKey =
    typeof cfg.secretAccessKey === 'string'
      ? cfg.secretAccessKey.trim()
      : typeof cfg.secretKey === 'string'
        ? cfg.secretKey.trim()
        : '';

  if (options.requireCredentials) {
    if (!accessKeyId) {
      throw new StorageValidationError('Access Key ID ist erforderlich.', 'MISSING_ACCESS_KEY');
    }
    if (!secretAccessKey) {
      throw new StorageValidationError(
        'Secret Access Key ist erforderlich.',
        'MISSING_SECRET_KEY'
      );
    }
  } else if ((accessKeyId && !secretAccessKey) || (!accessKeyId && secretAccessKey)) {
    throw new StorageValidationError(
      'Beim Ändern der Zugangsdaten müssen sowohl Access Key ID als auch Secret Access Key angegeben werden.',
      'INCOMPLETE_CREDENTIALS'
    );
  }

  return {
    endpoint: rawEndpoint,
    region,
    bucket,
    ...(accessKeyId ? { accessKeyId } : {}),
    ...(secretAccessKey ? { secretAccessKey } : {}),
    forcePathStyle,
  };
}

