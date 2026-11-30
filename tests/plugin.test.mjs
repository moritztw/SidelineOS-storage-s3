import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const TEST_ENV = {
  SESSION_SECRET: 'test-session-secret-with-more-than-32-chars-0123456789',
};

/**
 * In-Memory-Simulation für `PluginDbScope` (Schema `plugin_storage_s3`),
 * deckt alle parametrisierten SQL-Abfragen von `storage_nodes`, `cleanup_queue`
 * und `storage_job_runs` realitätsnah ab.
 */
function createMockPluginDb() {
  const nodes = new Map();
  const cleanupQueue = [];
  const jobRuns = [];
  const quotaOverrides = new Map();
  let quotaPolicy = {
    id: 1,
    default_quota_bytes: 25 * 1024 * 1024 * 1024,
    default_soft_limit_percent: 90,
    updated_at: new Date().toISOString(),
  };
  let nextCleanupId = 1;
  let nextJobId = 1;

  return {
    schemaName: 'plugin_storage_s3',
    _nodes: nodes,
    _cleanupQueue: cleanupQueue,
    _jobRuns: jobRuns,
    _quotaOverrides: quotaOverrides,
    async query(sql, params = []) {
      const normalized = sql.replace(/\s+/g, ' ').trim();

      // ---- storage_nodes ----
      if (normalized.startsWith('SELECT node_id FROM storage_nodes WHERE node_id = $1')) {
        const row = nodes.get(params[0]);
        return { rows: row ? [{ node_id: row.node_id }] : [], rowCount: row ? 1 : 0 };
      }
      if (normalized.startsWith('SELECT node_id, status FROM storage_nodes WHERE node_id = $1')) {
        const row = nodes.get(params[0]);
        return {
          rows: row ? [{ node_id: row.node_id, status: row.status }] : [],
          rowCount: row ? 1 : 0,
        };
      }
      if (normalized.startsWith('SELECT node_id, is_default FROM storage_nodes WHERE node_id = $1')) {
        const row = nodes.get(params[0]);
        return {
          rows: row ? [{ node_id: row.node_id, is_default: row.is_default }] : [],
          rowCount: row ? 1 : 0,
        };
      }
      if (normalized.includes('FROM storage_nodes WHERE node_id = $1 LIMIT 1')) {
        const row = nodes.get(params[0]);
        return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
      }
      if (normalized.includes('FROM storage_nodes ORDER BY is_default DESC')) {
        const all = Array.from(nodes.values()).sort(
          (a, b) => Number(b.is_default) - Number(a.is_default)
        );
        const rows = normalized.includes('LIMIT 1') ? all.slice(0, 1) : all;
        return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
      }
      if (normalized.startsWith('SELECT COUNT(*)::int AS cnt FROM storage_nodes WHERE node_id <> $1')) {
        const cnt = Array.from(nodes.keys()).filter((id) => id !== params[0]).length;
        return { rows: [{ cnt }], rowCount: 1 };
      }
      if (normalized.startsWith('SELECT COUNT(*)::int AS cnt FROM storage_nodes')) {
        return { rows: [{ cnt: nodes.size }], rowCount: 1 };
      }
      if (normalized.startsWith('UPDATE storage_nodes SET is_default = FALSE')) {
        for (const row of nodes.values()) row.is_default = false;
        return { rows: [], rowCount: nodes.size };
      }
      if (normalized.startsWith('UPDATE storage_nodes SET is_default = TRUE WHERE node_id = $1')) {
        const row = nodes.get(params[0]);
        if (!row) return { rows: [], rowCount: 0 };
        row.is_default = true;
        return { rows: [{ ...row }], rowCount: 1 };
      }
      if (normalized.startsWith('INSERT INTO storage_nodes')) {
        const row = {
          node_id: params[0],
          label: params[1],
          endpoint: params[2],
          region: params[3],
          bucket: params[4],
          access_key_enc: params[5],
          secret_key_enc: params[6],
          force_path_style: Boolean(params[7]),
          is_default: Boolean(params[8]),
          status: params[9],
          created_at: new Date().toISOString(),
        };
        nodes.set(row.node_id, row);
        return { rows: [{ ...row }], rowCount: 1 };
      }
      if (normalized.startsWith('UPDATE storage_nodes SET label = $2')) {
        const row = nodes.get(params[0]);
        if (!row) return { rows: [], rowCount: 0 };
        Object.assign(row, {
          label: params[1],
          endpoint: params[2],
          region: params[3],
          bucket: params[4],
          access_key_enc: params[5],
          secret_key_enc: params[6],
          force_path_style: Boolean(params[7]),
          is_default: Boolean(params[8]),
          status: params[9],
        });
        return { rows: [{ ...row }], rowCount: 1 };
      }
      if (normalized.startsWith('DELETE FROM storage_nodes WHERE node_id = $1')) {
        const existed = nodes.delete(params[0]);
        return { rows: [], rowCount: existed ? 1 : 0 };
      }

      // ---- cleanup_queue ----
      if (normalized.startsWith('INSERT INTO cleanup_queue')) {
        const entry = {
          id: nextCleanupId++,
          node_id: params[0],
          object_key: params[1],
          attempts: 0,
          last_error: params[2],
          next_retry_at: params[3],
          created_at: new Date().toISOString(),
        };
        cleanupQueue.push(entry);
        return { rows: [entry], rowCount: 1 };
      }
      if (normalized.startsWith('SELECT COUNT(*)::int AS cnt FROM cleanup_queue')) {
        return { rows: [{ cnt: cleanupQueue.length }], rowCount: 1 };
      }
      if (normalized.includes('FROM cleanup_queue WHERE next_retry_at <= NOW()')) {
        const now = Date.now();
        const due = cleanupQueue
          .filter((e) => new Date(e.next_retry_at).getTime() <= now)
          .slice(0, Number(params[0] ?? 50));
        return { rows: due.map((e) => ({ ...e })), rowCount: due.length };
      }
      if (normalized.includes('FROM cleanup_queue ORDER BY')) {
        const rows = cleanupQueue.slice(0, Number(params[0] ?? 100));
        return { rows: rows.map((e) => ({ ...e })), rowCount: rows.length };
      }
      if (normalized.startsWith('DELETE FROM cleanup_queue WHERE id = $1')) {
        const targetId = String(params[0]);
        const idx = cleanupQueue.findIndex((e) => String(e.id) === targetId);
        if (idx === -1) return { rows: [], rowCount: 0 };
        cleanupQueue.splice(idx, 1);
        return { rows: [], rowCount: 1 };
      }
      if (normalized.startsWith('UPDATE cleanup_queue SET attempts = $2')) {
        const targetId = String(params[0]);
        const entry = cleanupQueue.find((e) => String(e.id) === targetId);
        if (!entry) return { rows: [], rowCount: 0 };
        entry.attempts = params[1];
        entry.last_error = params[2];
        entry.next_retry_at = params[3];
        return { rows: [{ ...entry }], rowCount: 1 };
      }

      // ---- storage_job_runs ----
      if (normalized.startsWith('INSERT INTO storage_job_runs')) {
        const run = {
          id: nextJobId++,
          job_type: params[0],
          club_id: params[1],
          source_node_id: params[2],
          target_node_id: params[3],
          status: params[4],
          objects_processed: params[5],
          bytes_processed: params[6],
          summary: params[7],
          created_at: new Date().toISOString(),
        };
        jobRuns.unshift(run);
        return { rows: [run], rowCount: 1 };
      }
      if (normalized.includes('FROM storage_job_runs')) {
        const rows = jobRuns.slice(0, Number(params[0] ?? 20));
        return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
      }

      // ---- storage_quota_policies & club_quota_overrides (Migration 002) ----
      if (normalized.includes('FROM storage_quota_policies')) {
        return { rows: [{ ...quotaPolicy }], rowCount: 1 };
      }
      if (normalized.startsWith('INSERT INTO storage_quota_policies')) {
        quotaPolicy = {
          id: 1,
          default_quota_bytes: Number(params[0]),
          default_soft_limit_percent: Number(params[1]),
          updated_at: new Date().toISOString(),
        };
        return { rows: [{ ...quotaPolicy }], rowCount: 1 };
      }
      if (normalized.includes('FROM club_quota_overrides WHERE explicit_unlimited = TRUE')) {
        const rows = Array.from(quotaOverrides.values())
          .filter((r) => r.explicit_unlimited)
          .map((r) => ({ ...r }));
        return { rows, rowCount: rows.length };
      }
      if (normalized.startsWith('INSERT INTO club_quota_overrides')) {
        const row = {
          club_id: String(params[0]),
          explicit_unlimited: Boolean(params[1]),
          updated_at: new Date().toISOString(),
        };
        quotaOverrides.set(row.club_id, row);
        return { rows: [{ ...row }], rowCount: 1 };
      }

      throw new Error(`Unbehandelte Mock-SQL-Abfrage: ${normalized}`);
    },
  };
}

/**
 * In-Memory-S3-Store pro Node für hermetic Tests von HeadBucket, ListObjectsV2,
 * GetObject, PutObject, HeadObject, Multipart & DeleteObject (inkl. Fehler-Injektion).
 */
function createMockS3Environment() {
  const buckets = new Map(); // bucket -> Map<key, { body: Buffer, contentType: string, etag: string }>
  const createdClients = [];
  let failDeleteForBucket = null;

  const ensureBucket = (bucket) => {
    if (!buckets.has(bucket)) buckets.set(bucket, new Map());
    return buckets.get(bucket);
  };

  const putFixture = (bucket, key, content, contentType = 'application/octet-stream') => {
    const body = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const etag = `"${crypto.createHash('md5').update(body).digest('hex')}"`;
    ensureBucket(bucket).set(key, { body, contentType, etag });
  };

  const clientFactory = (cfg) => {
    let destroyed = false;
    const record = { nodeId: cfg.nodeId, bucket: cfg.bucket, endpoint: cfg.endpoint, destroyed: false };
    createdClients.push(record);

    return {
      destroy() {
        destroyed = true;
        record.destroyed = true;
      },
      async send(command) {
        if (destroyed) throw new Error('Client already destroyed');
        const name = (command.constructor?.name ?? '').replace(/\d+$/, '');
        const input = command.input ?? {};
        const store = ensureBucket(input.Bucket);

        if (name === 'HeadBucketCommand') {
          if (!buckets.has(input.Bucket)) {
            throw new Error(`Bucket "${input.Bucket}" nicht erreichbar`);
          }
          return { $metadata: { httpStatusCode: 200 } };
        }
        if (name === 'ListObjectsV2Command') {
          const prefix = input.Prefix ?? '';
          const matched = Array.from(store.entries())
            .filter(([k]) => k.startsWith(prefix))
            .map(([Key, val]) => ({ Key, Size: val.body.byteLength, ETag: val.etag }));
          return { Contents: matched, IsTruncated: false };
        }
        if (name === 'GetObjectCommand') {
          const obj = store.get(input.Key);
          if (!obj) {
            const err = new Error('NoSuchKey');
            err.name = 'NoSuchKey';
            throw err;
          }
          return {
            ContentType: obj.contentType,
            ContentLength: obj.body.byteLength,
            ETag: obj.etag,
            Body: {
              async transformToByteArray() {
                return new Uint8Array(obj.body);
              },
            },
          };
        }
        if (name === 'PutObjectCommand') {
          const body = Buffer.isBuffer(input.Body)
            ? input.Body
            : Buffer.from(input.Body ?? '');
          const etag = `"${crypto.createHash('md5').update(body).digest('hex')}"`;
          store.set(input.Key, {
            body,
            contentType: input.ContentType ?? 'application/octet-stream',
            etag,
          });
          return { ETag: etag };
        }
        if (name === 'HeadObjectCommand') {
          const obj = store.get(input.Key);
          if (!obj) {
            const err = new Error('NotFound');
            err.name = 'NotFound';
            throw err;
          }
          return {
            ContentLength: obj.body.byteLength,
            ETag: obj.etag,
            ContentType: obj.contentType,
          };
        }
        if (name === 'CreateMultipartUploadCommand') {
          return { UploadId: `mp-${input.Bucket}-${Date.now()}` };
        }
        if (name === 'CompleteMultipartUploadCommand') {
          return { ETag: '"mp-etag-1"', Location: `${cfg.endpoint}/${input.Bucket}/${input.Key}` };
        }
        if (name === 'AbortMultipartUploadCommand') {
          return {};
        }
        if (name === 'DeleteObjectCommand') {
          if (failDeleteForBucket && input.Bucket === failDeleteForBucket) {
            throw new Error('503 ServiceUnavailable: Transient S3 outage');
          }
          store.delete(input.Key);
          return {};
        }
        throw new Error(`Unbekannter Mock-S3-Command: ${name}`);
      },
    };
  };

  const presignFn = async (_client, command, opts) => {
    const input = command.input ?? {};
    return `https://signed.local/${input.Bucket}/${encodeURIComponent(input.Key)}?exp=${opts.expiresIn}`;
  };

  return {
    buckets,
    createdClients,
    ensureBucket,
    putFixture,
    setFailDeleteForBucket(bucket) {
      failDeleteForBucket = bucket;
    },
    clientFactory,
    presignFn,
  };
}

function createSysadminCtx(db, overrides = {}) {
  const clubStorage = new Map([
    [
      'club-eagles',
      {
        nodeId: 'garage-eu-1',
        quotaBytes: 100 * 1024 * 1024 * 1024,
        usedBytes: 100,
        softLimitPercent: 90,
        auslastungProzent: 0,
        softLimitErreicht: false,
        hardLimitErreicht: false,
      },
    ],
    [
      'club-sharks',
      {
        nodeId: 'garage-eu-1',
        quotaBytes: null,
        usedBytes: 50 * 1024 * 1024,
        softLimitPercent: 90,
        auslastungProzent: null,
        softLimitErreicht: false,
        hardLimitErreicht: false,
      },
    ],
    [
      'club-wolves',
      {
        nodeId: 'garage-eu-1',
        quotaBytes: null,
        usedBytes: 10 * 1024 * 1024,
        softLimitPercent: 90,
        auslastungProzent: null,
        softLimitErreicht: false,
        hardLimitErreicht: false,
      },
    ],
  ]);

  const approvedCaps = new Set(
    overrides.approvedCapabilities ?? [
      'storage:provider',
      'core:storage-quota-manage',
      'core:storage-nodes-manage',
    ]
  );

  return {
    pluginId: 'storage-s3',
    db,
    user: {
      uuid: 'usr-admin',
      benutzername: 'sysadmin',
      vollerName: 'Sysadmin',
      email: 'admin@example.org',
      istSysadmin: overrides.istSysadmin ?? true,
      preferredLocale: 'de',
      metadata: {},
      erstelltAm: new Date().toISOString(),
    },
    locale: 'de',
    club: null,
    team: null,
    isReadOnly: false,
    clubRolle: null,
    effektiveTeamRolle: null,
    userGroups: [],
    hasPermission: () => true,
    hasApprovedCapability: (cap) => approvedCaps.has(cap),
    coreAdmin: {
      storageQuota: approvedCaps.has('core:storage-quota-manage')
        ? {
            async getClubStorage(clubId) {
              return clubStorage.get(clubId) ?? null;
            },
            async setClubQuota(clubId, { quotaBytes, softLimitPercent }) {
              const cur = clubStorage.get(clubId);
              if (!cur) return null;
              const next = {
                ...cur,
                quotaBytes,
                softLimitPercent: softLimitPercent ?? cur.softLimitPercent,
              };
              clubStorage.set(clubId, next);
              return next;
            },
            async reconcileClubUsage(clubId, exactUsedBytes) {
              const cur = clubStorage.get(clubId);
              if (!cur) return null;
              const next = { ...cur, usedBytes: exactUsedBytes };
              clubStorage.set(clubId, next);
              return next;
            },
          }
        : undefined,
      storageNodes: approvedCaps.has('core:storage-nodes-manage')
        ? {
            async getClubNode(clubId) {
              return clubStorage.get(clubId)?.nodeId ?? null;
            },
            async assignClubNode(clubId, nodeId) {
              const cur = clubStorage.get(clubId);
              if (!cur) return null;
              const next = { ...cur, nodeId };
              clubStorage.set(clubId, next);
              return next;
            },
          }
        : undefined,
    },
    _clubStorage: clubStorage,
  };
}

test('Manifest & gebaute Plugin-Bundles entsprechen exakt dem Blueprint (SDK v2.0)', async () => {
  const manifest = JSON.parse(await fs.readFile(path.join(ROOT_DIR, 'plugin.json'), 'utf8'));
  assert.equal(manifest.id, 'storage-s3');
  assert.equal(manifest.sdkVersion, '2.0');
  assert.equal(manifest.minCoreVersion, '0.2.0');
  assert.equal(manifest.icon, 'hard-drive');
  assert.equal(manifest.navigation.surface, 'system');
  assert.deepEqual(manifest.navigation.scopes, ['global']);
  assert.deepEqual(manifest.permissions, [
    'db:plugin-schema',
    'ui:system-panel',
    'storage:provider',
    'core:storage-quota-manage',
    'core:storage-nodes-manage',
  ]);
  assert.equal(manifest.navigation.settingsPanels.length, 2);
  assert.equal(manifest.navigation.settingsPanels[0].id, 'storage-nodes');
  assert.equal(manifest.navigation.settingsPanels[1].id, 'storage-quotas');

  const serverMod = await import(path.join(ROOT_DIR, 'dist/server.js'));
  const backend = serverMod.backendPlugin ?? serverMod.default;
  assert.equal(backend.manifest.id, 'storage-s3');
  assert.equal(backend.storageProvider.providerId, 'storage-s3');
  assert.equal(backend.storageDriver.driverId, 's3');
  assert.equal(backend.migrations.length, 2);
  assert.match(backend.migrations[0].sql, /CREATE TABLE IF NOT EXISTS storage_nodes/);
  assert.match(backend.migrations[0].sql, /CREATE TABLE IF NOT EXISTS cleanup_queue/);
  assert.equal(backend.migrations[1].name, '002_storage_quota_policies.sql');
  assert.match(backend.migrations[1].sql, /CREATE TABLE IF NOT EXISTS storage_quota_policies/);
  assert.match(backend.migrations[1].sql, /CREATE TABLE IF NOT EXISTS club_quota_overrides/);

  const clientCss = await fs.readFile(path.join(ROOT_DIR, 'dist/client.css'), 'utf8');
  assert.ok(clientCss.length > 100);
  assert.ok(clientCss.includes('.sideline-storage-s3-root'));
});

test('Node-CRUD verschlüsselt Zugangsdaten per AES-256-GCM, gibt niemals Klartext zurück und blockiert SSRF-Metadaten', async () => {
  const serverMod = await import(path.join(ROOT_DIR, 'dist/server.js'));
  const db = createMockPluginDb();
  const s3 = createMockS3Environment();
  s3.ensureBucket('sideline-primary');

  const plugin = serverMod.createStorageS3BackendPlugin({
    env: TEST_ENV,
    clientFactory: s3.clientFactory,
    presignFn: s3.presignFn,
  });
  const ctx = createSysadminCtx(db);

  // SSRF-Schutz gegen Cloud-Metadaten-Endpoint
  const ssrfRes = await plugin.handleRequest(
    {
      method: 'POST',
      path: '/nodes',
      scope: 'system',
      params: {},
      query: {},
      body: {
        nodeId: 'bad-node',
        label: 'Metadata Attack',
        endpoint: 'http://169.254.169.254/latest/meta-data',
        bucket: 'sideline-primary',
        accessKey: 'AKIA1234567890',
        secretKey: 'super-secret-value',
      },
    },
    ctx
  );
  assert.equal(ssrfRes.status, 400);
  assert.equal(ssrfRes.body.code, 'BLOCKED_ENDPOINT_HOST');

  // Regulärer Node wird angelegt
  const createRes = await plugin.handleRequest(
    {
      method: 'POST',
      path: '/nodes',
      scope: 'system',
      params: {},
      query: {},
      body: {
        nodeId: 'garage-eu-1',
        label: 'Garage EU Primary',
        endpoint: 'https://s3.garage.example.org',
        region: 'garage',
        bucket: 'sideline-primary',
        accessKey: 'GK9f1234567890ab',
        secretKey: 'super-secret-value-xyz',
        forcePathStyle: true,
        isDefault: true,
      },
    },
    ctx
  );
  assert.equal(createRes.status, 201);
  assert.equal(createRes.body.node.accessKeyMasked, 'GK9f••••ab');
  assert.equal('accessKey' in createRes.body.node, false);
  assert.equal('secretKey' in createRes.body.node, false);

  // In der DB darf kein Klartext liegen
  const storedRow = db._nodes.get('garage-eu-1');
  assert.ok(storedRow.access_key_enc.startsWith('v1:'));
  assert.ok(storedRow.secret_key_enc.startsWith('v1:'));
  assert.equal(storedRow.access_key_enc.includes('GK9f1234567890ab'), false);
  assert.equal(storedRow.secret_key_enc.includes('super-secret-value-xyz'), false);

  // Nicht-Sysadmin wird mit 403 abgewiesen
  const nonAdminCtx = createSysadminCtx(db, { istSysadmin: false });
  const forbidden = await plugin.handleRequest(
    { method: 'GET', path: '/nodes', scope: 'system', params: {}, query: {}, body: undefined },
    nonAdminCtx
  );
  assert.equal(forbidden.status, 403);
});

test('StorageProviderAdapter: Client-Cache, Invalidierung, Presigning, Multipart & Cleanup-Queue-Fallback (#22, #24)', async () => {
  const serverMod = await import(path.join(ROOT_DIR, 'dist/server.js'));
  const db = createMockPluginDb();
  const s3 = createMockS3Environment();
  s3.ensureBucket('bucket-main');

  const plugin = serverMod.createStorageS3BackendPlugin({
    env: TEST_ENV,
    clientFactory: s3.clientFactory,
    presignFn: s3.presignFn,
  });
  const ctx = createSysadminCtx(db);

  await plugin.handleRequest(
    {
      method: 'POST',
      path: '/nodes',
      scope: 'system',
      params: {},
      query: {},
      body: {
        nodeId: 'garage-eu-1',
        label: 'Garage Primary',
        endpoint: 'https://s3.garage.example.org',
        region: 'garage',
        bucket: 'bucket-main',
        accessKey: 'AKIAEXAMPLE1234',
        secretKey: 'SECRETEXAMPLE1234',
      },
    },
    ctx
  );

  // Presign Upload & Download wiederverwenden denselben S3Client aus dem Map-Cache
  const up = await plugin.storageProvider.presignUpload({
    nodeId: 'garage-eu-1',
    key: 'clubs/club-eagles/video/clip.mp4',
    contentType: 'video/mp4',
    expiresInSeconds: 600,
  });
  assert.match(up.url, /^https:\/\/signed\.local\/bucket-main\//);
  assert.equal(s3.createdClients.length, 1);

  const down = await plugin.storageProvider.presignDownload({
    nodeId: 'garage-eu-1',
    key: 'clubs/club-eagles/video/clip.mp4',
    expiresInSeconds: 300,
  });
  assert.match(down.url, /exp=300/);
  assert.equal(s3.createdClients.length, 1);

  // Multipart-Zyklus
  const mp = await plugin.storageProvider.initiateMultipartUpload({
    nodeId: 'garage-eu-1',
    key: 'clubs/club-eagles/video/large.mp4',
    contentType: 'video/mp4',
  });
  assert.ok(mp.uploadId);
  const partUrl = await plugin.storageProvider.presignMultipartPart({
    nodeId: 'garage-eu-1',
    key: mp.key,
    uploadId: mp.uploadId,
    partNumber: 1,
    expiresInSeconds: 900,
  });
  assert.equal(partUrl.partNumber, 1);
  const completed = await plugin.storageProvider.completeMultipartUpload({
    nodeId: 'garage-eu-1',
    key: mp.key,
    uploadId: mp.uploadId,
    parts: [{ partNumber: 1, etag: '"etag1"' }],
  });
  assert.equal(completed.etag, '"mp-etag-1"');

  // Health-Check
  const health = await plugin.storageProvider.healthCheck('garage-eu-1');
  assert.equal(health.ok, true);

  // Konfigurationsänderung invalidiert den gecachten S3Client sofort
  await plugin.handleRequest(
    {
      method: 'PUT',
      path: '/nodes/garage-eu-1',
      scope: 'system',
      params: {},
      query: {},
      body: {
        label: 'Garage Primary Updated',
        endpoint: 'https://s3-v2.garage.example.org',
        region: 'garage',
        bucket: 'bucket-main',
        isDefault: true,
        status: 'ACTIVE',
      },
    },
    ctx
  );
  assert.equal(s3.createdClients[0].destroyed, true);
  assert.deepEqual(plugin.providerManager.getCachedClientNodeIds(), []);

  // Transienter S3-Fehler bei deleteObject landet automatisch in cleanup_queue
  s3.setFailDeleteForBucket('bucket-main');
  await plugin.storageProvider.deleteObject({
    nodeId: 'garage-eu-1',
    key: 'clubs/club-eagles/video/clip.mp4',
  });
  assert.equal(db._cleanupQueue.length, 1);
  assert.equal(db._cleanupQueue[0].object_key, 'clubs/club-eagles/video/clip.mp4');
  assert.match(db._cleanupQueue[0].last_error, /Transient S3 outage/);

  // S3 wieder erreichbar -> Cleanup-Queue räumt Eintrag auf
  s3.setFailDeleteForBucket(null);
  db._cleanupQueue[0].next_retry_at = new Date(Date.now() - 1000).toISOString();
  const procRes = await plugin.handleRequest(
    {
      method: 'POST',
      path: '/cleanup-queue/process',
      scope: 'system',
      params: {},
      query: {},
      body: { limit: 10 },
    },
    ctx
  );
  assert.equal(procRes.status, 200);
  assert.equal(procRes.body.deleted, 1);
  assert.equal(procRes.body.remaining, 0);
});

test('Verbrauchsabgleich (#24), Quota-Steuerung (#21) & verifizierte Multi-Node-Migration (#22)', async () => {
  const serverMod = await import(path.join(ROOT_DIR, 'dist/server.js'));
  const db = createMockPluginDb();
  const s3 = createMockS3Environment();
  s3.ensureBucket('bucket-source');
  s3.ensureBucket('bucket-target');

  s3.putFixture('bucket-source', 'clubs/club-eagles/teams/t1/video/play1.mp4', 'video-bytes-111111');
  s3.putFixture('bucket-source', 'clubs/club-eagles/teams/t1/video/play2.mp4', 'video-bytes-2222222222');
  s3.putFixture('bucket-source', 'clubs/other-club/teams/t9/video/other.mp4', 'should-not-migrate');

  const plugin = serverMod.createStorageS3BackendPlugin({
    env: TEST_ENV,
    clientFactory: s3.clientFactory,
    presignFn: s3.presignFn,
  });
  const ctx = createSysadminCtx(db);

  await plugin.handleRequest(
    {
      method: 'POST',
      path: '/nodes',
      scope: 'system',
      params: {},
      query: {},
      body: {
        nodeId: 'garage-eu-1',
        label: 'Source Garage',
        endpoint: 'https://source.example.org',
        region: 'garage',
        bucket: 'bucket-source',
        accessKey: 'SRCKEY123456',
        secretKey: 'SRCSEC123456',
        isDefault: true,
      },
    },
    ctx
  );

  await plugin.handleRequest(
    {
      method: 'POST',
      path: '/nodes',
      scope: 'system',
      params: {},
      query: {},
      body: {
        nodeId: 'r2-archive',
        label: 'Target R2',
        endpoint: 'https://r2.example.org',
        region: 'auto',
        bucket: 'bucket-target',
        accessKey: 'DSTKEY123456',
        secretKey: 'DSTSEC123456',
      },
    },
    ctx
  );

  // 1. Club-Quota setzen (#21)
  const quotaRes = await plugin.handleRequest(
    {
      method: 'PUT',
      path: '/clubs/club-eagles/quota',
      scope: 'system',
      params: {},
      query: {},
      body: { quotaGiB: 25, softLimitPercent: 85 },
    },
    ctx
  );
  assert.equal(quotaRes.status, 200);
  assert.equal(quotaRes.body.speicher.quotaBytes, 25 * 1024 * 1024 * 1024);
  assert.equal(quotaRes.body.speicher.softLimitPercent, 85);

  // 2. Exakter Verbrauchsabgleich via ListObjectsV2 (#24)
  const expectedBytes =
    Buffer.byteLength('video-bytes-111111') + Buffer.byteLength('video-bytes-2222222222');
  const recRes = await plugin.handleRequest(
    {
      method: 'POST',
      path: '/clubs/club-eagles/reconcile',
      scope: 'system',
      params: {},
      query: {},
      body: {},
    },
    ctx
  );
  assert.equal(recRes.status, 200);
  assert.equal(recRes.body.objectCount, 2);
  assert.equal(recRes.body.exactUsedBytes, expectedBytes);
  assert.equal(ctx._clubStorage.get('club-eagles').usedBytes, expectedBytes);

  // 3. Multi-Node-Migration (#22): Stream-Copy + Verifikation + atomarer Switch + Cleanup-Queue
  const migRes = await plugin.handleRequest(
    {
      method: 'POST',
      path: '/clubs/club-eagles/migrate',
      scope: 'system',
      params: {},
      query: {},
      body: { targetNodeId: 'r2-archive', cleanupDelayMinutes: 30 },
    },
    ctx
  );
  assert.equal(migRes.status, 200);
  assert.equal(migRes.body.objectsCopied, 2);
  assert.equal(migRes.body.objectsVerified, 2);
  assert.equal(migRes.body.totalBytesCopied, expectedBytes);
  assert.equal(migRes.body.queuedForCleanup, 2);
  assert.equal(ctx._clubStorage.get('club-eagles').nodeId, 'r2-archive');

  // Fremde Club-Objekte wurden nicht kopiert
  const targetBucket = s3.buckets.get('bucket-target');
  assert.equal(targetBucket.size, 2);
  assert.equal(targetBucket.has('clubs/other-club/teams/t9/video/other.mp4'), false);
  assert.equal(db._cleanupQueue.length, 2);
});

test('Globale Standard-Quota, MB/GB-Eingabe & Unterscheidung Unkonfiguriert vs. Bewusst unbegrenzt (Issue #1)', async () => {
  const serverMod = await import(path.join(ROOT_DIR, 'dist/server.js'));
  const db = createMockPluginDb();
  const s3 = createMockS3Environment();

  const plugin = serverMod.createStorageS3BackendPlugin({
    env: TEST_ENV,
    clientFactory: s3.clientFactory,
    presignFn: s3.presignFn,
  });
  const ctx = createSysadminCtx(db);

  // 1. Standard-Policy abrufen (Default 25 GiB / 90 %)
  const initialPolicy = await plugin.handleRequest(
    { method: 'GET', path: '/quota-policy', scope: 'system', params: {}, query: {}, body: undefined },
    ctx
  );
  assert.equal(initialPolicy.status, 200);
  assert.equal(initialPolicy.body.defaultQuotaBytes, 25 * 1024 * 1024 * 1024);
  assert.equal(initialPolicy.body.defaultSoftLimitPercent, 90);

  // 2. Globale Standard-Quota auf 2048 MiB (2 GiB) / 85 % setzen
  const updatedPolicy = await plugin.handleRequest(
    {
      method: 'PUT',
      path: '/quota-policy',
      scope: 'system',
      params: {},
      query: {},
      body: { defaultQuotaMiB: 2048, defaultSoftLimitPercent: 85 },
    },
    ctx
  );
  assert.equal(updatedPolicy.status, 200);
  assert.equal(updatedPolicy.body.defaultQuotaBytes, 2048 * 1024 * 1024);
  assert.equal(updatedPolicy.body.defaultSoftLimitPercent, 85);

  // 3. club-wolves bewusst auf unbegrenzt setzen
  const unlimitedRes = await plugin.handleRequest(
    {
      method: 'PUT',
      path: '/clubs/club-wolves/quota',
      scope: 'system',
      params: {},
      query: {},
      body: { quotaBytes: null, softLimitPercent: 90, explicitUnlimited: true },
    },
    ctx
  );
  assert.equal(unlimitedRes.status, 200);
  assert.equal(unlimitedRes.body.explicitUnlimited, true);
  assert.equal(ctx._clubStorage.get('club-wolves').quotaBytes, null);

  // 4. Bulk-Anwendung: nur unkonfigurierter club-sharks wird aktualisiert;
  //    bereits begrenzter club-eagles und bewusst unbegrenzter club-wolves werden übersprungen
  const applyRes = await plugin.handleRequest(
    {
      method: 'POST',
      path: '/quota-policy/apply-defaults',
      scope: 'system',
      params: {},
      query: {},
      body: { clubIds: ['club-eagles', 'club-sharks', 'club-wolves'] },
    },
    ctx
  );
  assert.equal(applyRes.status, 200);
  assert.equal(applyRes.body.appliedCount, 1);
  assert.equal(applyRes.body.skippedCount, 2);
  assert.deepEqual(applyRes.body.appliedClubIds, ['club-sharks']);
  assert.equal(ctx._clubStorage.get('club-sharks').quotaBytes, 2048 * 1024 * 1024);
  assert.equal(ctx._clubStorage.get('club-sharks').softLimitPercent, 85);
  assert.equal(ctx._clubStorage.get('club-wolves').quotaBytes, null);

  // 5. Direkte MB-Eingabe (`quotaMiB`) für einzelnen Verein
  const mibRes = await plugin.handleRequest(
    {
      method: 'PUT',
      path: '/clubs/club-sharks/quota',
      scope: 'system',
      params: {},
      query: {},
      body: { quotaMiB: 500, softLimitPercent: 80, explicitUnlimited: false },
    },
    ctx
  );
  assert.equal(mibRes.status, 200);
  assert.equal(mibRes.body.speicher.quotaBytes, 500 * 1024 * 1024);
  assert.equal(mibRes.body.speicher.softLimitPercent, 80);
});

test('StorageDriverAdapter (Issue #2): einheitliches Datenhandling mit s3:-qualifizierten Node-IDs', async () => {
  const serverMod = await import(path.join(ROOT_DIR, 'dist/server.js'));
  const db = createMockPluginDb();
  const s3 = createMockS3Environment();
  s3.ensureBucket('driver-bucket');

  const plugin = serverMod.createStorageS3BackendPlugin({
    env: TEST_ENV,
    clientFactory: s3.clientFactory,
    presignFn: s3.presignFn,
  });
  const ctx = createSysadminCtx(db);

  await plugin.handleRequest(
    {
      method: 'POST',
      path: '/nodes',
      scope: 'system',
      params: {},
      query: {},
      body: {
        nodeId: 'garage-eu-1',
        label: 'Garage Driver Node',
        endpoint: 'https://driver.example.org',
        region: 'garage',
        bucket: 'driver-bucket',
        accessKey: 'DRVKEY123456',
        secretKey: 'DRVSEC123456',
        isDefault: true,
      },
    },
    ctx
  );

  const driver = plugin.storageDriver;
  assert.equal(driver.driverId, 's3');
  assert.equal(driver.capabilities.directPresignedUrls, true);
  assert.equal(driver.capabilities.multipartUpload, true);

  const nodes = await driver.listNodes();
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].qualifiedNodeId, 's3:garage-eu-1');
  assert.equal(nodes[0].driverId, 's3');

  const health = await driver.healthCheck('s3:garage-eu-1');
  assert.equal(health.ok, true);

  const key = 'clubs/club-sharks/docs/playbook.txt';
  const payload = new TextEncoder().encode('sideline-driver-payload');
  const written = await driver.writeObjectStream({
    nodeId: 's3:garage-eu-1',
    key,
    body: payload,
    contentType: 'text/plain',
  });
  assert.equal(written.key, key);
  assert.equal(written.size, payload.byteLength);

  const meta = await driver.statObject({ nodeId: 's3:garage-eu-1', key });
  assert.ok(meta);
  assert.equal(meta.size, payload.byteLength);
  assert.equal(meta.contentType, 'text/plain');

  const listed = await driver.listObjects({
    nodeId: 's3:garage-eu-1',
    prefix: 'clubs/club-sharks/',
  });
  assert.equal(listed.objects.length, 1);
  assert.equal(listed.objects[0].key, key);

  const readBack = await driver.readObjectStream({ nodeId: 's3:garage-eu-1', key });
  assert.equal(new TextDecoder().decode(readBack.body), 'sideline-driver-payload');

  await driver.deleteObject({ nodeId: 's3:garage-eu-1', key });
  const deletedMeta = await driver.statObject({ nodeId: 's3:garage-eu-1', key });
  assert.equal(deletedMeta, null);
});

test('Packaging-Skript, GitHub-Release-Workflow & AI-Studio-Handshake-Dokumente sind vollständig', async () => {
  const { packPlugin } = await import(path.join(ROOT_DIR, 'scripts/pack.mjs'));
  const result = await packPlugin();
  assert.equal(result.bundleName, 'storage-s3.tar.gz');
  assert.match(result.sha256, /^[a-f0-9]{64}$/);

  const gzBytes = await fs.readFile(path.join(ROOT_DIR, 'build-release/storage-s3.tar.gz'));
  const tarText = zlib.gunzipSync(gzBytes).toString('latin1');
  assert.ok(tarText.includes('plugin.json'));
  assert.ok(tarText.includes('dist/client.js'));
  assert.ok(tarText.includes('dist/client.css'));
  assert.ok(tarText.includes('dist/server.js'));
  assert.ok(tarText.includes('migrations/001_storage_s3_schema.sql'));
  assert.ok(tarText.includes('migrations/002_storage_quota_policies.sql'));

  const workflow = await fs.readFile(
    path.join(ROOT_DIR, '.github/workflows/release.yml'),
    'utf8'
  );
  assert.match(workflow, /build-release\/storage-s3\.tar\.gz/);
  assert.match(workflow, /build-release\/plugin\.json/);

  const handshakeFiles = [
    'docs/aistudio-handshakes/01-sidelineos-core-handshake.md',
    'docs/aistudio-handshakes/02-sidelineos-storage-handshake.md',
    'docs/aistudio-handshakes/03-sidelineos-storage-s3-phase3-handshake.md',
  ];
  for (const relPath of handshakeFiles) {
    const content = await fs.readFile(path.join(ROOT_DIR, relPath), 'utf8');
    assert.ok(content.includes('StorageDriverAdapter'), `${relPath} muss StorageDriverAdapter enthalten`);
    assert.ok(content.includes('Copy-Paste-Prompt'), `${relPath} muss einen Copy-Paste-Prompt enthalten`);
  }
});
