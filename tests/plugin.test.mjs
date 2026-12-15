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

const PUBLIC_DNS_LOOKUP = async () => [{ address: '203.0.113.10', family: 4 }];

/**
 * In-Memory-Simulation für `PluginDbScope` (Schema `plugin_storage_s3`),
 * deckt `storage_nodes` (inkl. `owner_scope` aus Migration 003/004) und Legacy-`cleanup_queue` ab.
 */
function createMockPluginDb() {
  const nodes = new Map();
  const cleanupQueue = [];
  let nextCleanupId = 1;

  return {
    schemaName: 'plugin_storage_s3',
    _nodes: nodes,
    _cleanupQueue: cleanupQueue,
    seedLegacyCleanup(entry) {
      cleanupQueue.push({
        id: nextCleanupId++,
        node_id: entry.node_id,
        object_key: entry.object_key,
        attempts: entry.attempts ?? 0,
        last_error: entry.last_error ?? null,
        next_retry_at: entry.next_retry_at ?? new Date(Date.now() - 1000).toISOString(),
        created_at: new Date().toISOString(),
      });
    },
    async query(sql, params = []) {
      const normalized = sql.replace(/\s+/g, ' ').trim();

      // ---- storage_nodes ----
      if (normalized.startsWith('SELECT node_id FROM storage_nodes WHERE node_id = $1')) {
        const row = nodes.get(params[0]);
        return { rows: row ? [{ node_id: row.node_id }] : [], rowCount: row ? 1 : 0 };
      }
      if (normalized.startsWith('SELECT node_id, owner_scope FROM storage_nodes WHERE node_id = $1')) {
        const row = nodes.get(params[0]);
        return {
          rows: row ? [{ node_id: row.node_id, owner_scope: row.owner_scope }] : [],
          rowCount: row ? 1 : 0,
        };
      }
      if (normalized.startsWith('SELECT node_id, owner_scope, status FROM storage_nodes WHERE node_id = $1')) {
        const row = nodes.get(params[0]);
        return {
          rows: row
            ? [{ node_id: row.node_id, owner_scope: row.owner_scope, status: row.status }]
            : [],
          rowCount: row ? 1 : 0,
        };
      }
      if (normalized.startsWith('SELECT node_id, owner_scope, is_default FROM storage_nodes WHERE node_id = $1')) {
        const row = nodes.get(params[0]);
        return {
          rows: row
            ? [
                {
                  node_id: row.node_id,
                  owner_scope: row.owner_scope,
                  is_default: row.is_default,
                },
              ]
            : [],
          rowCount: row ? 1 : 0,
        };
      }
      if (normalized.includes('FROM storage_nodes WHERE node_id = $1 LIMIT 1')) {
        const row = nodes.get(params[0]);
        return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
      }
      if (normalized.includes("FROM storage_nodes WHERE owner_scope = 'system' ORDER BY is_default DESC")) {
        const sysRows = Array.from(nodes.values())
          .filter((r) => (r.owner_scope ?? 'system') === 'system')
          .sort((a, b) => Number(b.is_default) - Number(a.is_default));
        const rows = normalized.includes('LIMIT 1') ? sysRows.slice(0, 1) : sysRows;
        return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
      }
      if (normalized.includes("FROM storage_nodes ORDER BY (owner_scope = 'system') DESC")) {
        const all = Array.from(nodes.values()).sort((a, b) => {
          const sysDiff =
            Number((b.owner_scope ?? 'system') === 'system') -
            Number((a.owner_scope ?? 'system') === 'system');
          if (sysDiff !== 0) return sysDiff;
          return Number(b.is_default) - Number(a.is_default);
        });
        return { rows: all.map((r) => ({ ...r })), rowCount: all.length };
      }
      if (
        normalized.startsWith(
          "SELECT COUNT(*)::int AS cnt FROM storage_nodes WHERE node_id <> $1 AND owner_scope = 'system'"
        )
      ) {
        const cnt = Array.from(nodes.values()).filter(
          (r) => r.node_id !== params[0] && (r.owner_scope ?? 'system') === 'system'
        ).length;
        return { rows: [{ cnt }], rowCount: 1 };
      }
      if (
        normalized.startsWith(
          "SELECT COUNT(*)::int AS cnt FROM storage_nodes WHERE owner_scope = 'system'"
        )
      ) {
        const cnt = Array.from(nodes.values()).filter(
          (r) => (r.owner_scope ?? 'system') === 'system'
        ).length;
        return { rows: [{ cnt }], rowCount: 1 };
      }
      if (
        normalized.startsWith(
          "UPDATE storage_nodes SET is_default = FALSE WHERE is_default = TRUE AND owner_scope = 'system'"
        )
      ) {
        let updated = 0;
        for (const row of nodes.values()) {
          if ((row.owner_scope ?? 'system') === 'system' && row.is_default) {
            row.is_default = false;
            updated += 1;
          }
        }
        return { rows: [], rowCount: updated };
      }
      if (
        normalized.startsWith(
          "UPDATE storage_nodes SET is_default = TRUE WHERE node_id = $1 AND owner_scope = 'system'"
        )
      ) {
        const row = nodes.get(params[0]);
        if (!row || (row.owner_scope ?? 'system') !== 'system') {
          return { rows: [], rowCount: 0 };
        }
        row.is_default = true;
        return { rows: [{ ...row }], rowCount: 1 };
      }
      if (normalized.startsWith('INSERT INTO storage_nodes')) {
        if (normalized.includes("VALUES ($1, 'system',")) {
          const row = {
            node_id: params[0],
            owner_scope: 'system',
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
        // BYO-Insert: VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, FALSE, 'ACTIVE')
        const row = {
          node_id: params[0],
          owner_scope: params[1],
          label: params[2],
          endpoint: params[3],
          region: params[4],
          bucket: params[5],
          access_key_enc: params[6],
          secret_key_enc: params[7],
          force_path_style: Boolean(params[8]),
          is_default: false,
          status: 'ACTIVE',
          created_at: new Date().toISOString(),
        };
        nodes.set(row.node_id, row);
        return { rows: [{ ...row }], rowCount: 1 };
      }
      if (normalized.startsWith('UPDATE storage_nodes SET label = $2')) {
        const row = nodes.get(params[0]);
        if (!row) return { rows: [], rowCount: 0 };
        if (normalized.includes("WHERE node_id = $1 AND owner_scope = 'system'")) {
          if ((row.owner_scope ?? 'system') !== 'system') return { rows: [], rowCount: 0 };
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
        if (normalized.includes('WHERE node_id = $1 AND owner_scope = $9')) {
          if (row.owner_scope !== params[8]) return { rows: [], rowCount: 0 };
          Object.assign(row, {
            label: params[1],
            endpoint: params[2],
            region: params[3],
            bucket: params[4],
            access_key_enc: params[5],
            secret_key_enc: params[6],
            force_path_style: Boolean(params[7]),
            is_default: false,
            status: 'ACTIVE',
          });
          return { rows: [{ ...row }], rowCount: 1 };
        }
      }
      if (normalized.startsWith("DELETE FROM storage_nodes WHERE node_id = $1 AND owner_scope = 'system'")) {
        const row = nodes.get(params[0]);
        if (!row || (row.owner_scope ?? 'system') !== 'system') {
          return { rows: [], rowCount: 0 };
        }
        nodes.delete(params[0]);
        return { rows: [], rowCount: 1 };
      }
      if (normalized.startsWith('DELETE FROM storage_nodes WHERE node_id = $1 AND owner_scope = $2')) {
        const row = nodes.get(params[0]);
        if (!row || row.owner_scope !== params[1]) {
          return { rows: [], rowCount: 0 };
        }
        nodes.delete(params[0]);
        return { rows: [], rowCount: 1 };
      }

      // ---- Legacy cleanup_queue (v1.x Drain) ----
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

      throw new Error(`Unbehandelte Mock-SQL-Abfrage: ${normalized}`);
    },
  };
}

/**
 * In-Memory-S3-Store pro Node für hermetic Tests aller StorageDriverAdapter-Methoden.
 */
function createMockS3Environment() {
  const buckets = new Map();
  const createdClients = [];
  const commandLog = [];
  let failDeleteForBucket = null;
  let customCommandHook = null;

  const ensureBucket = (bucket) => {
    if (!buckets.has(bucket)) buckets.set(bucket, new Map());
    return buckets.get(bucket);
  };

  const clientFactory = (cfg) => {
    let destroyed = false;
    const record = {
      nodeId: cfg.nodeId,
      bucket: cfg.bucket,
      endpoint: cfg.endpoint,
      destroyed: false,
    };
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
        commandLog.push({ name, bucket: input.Bucket, key: input.Key, prefix: input.Prefix });

        if (customCommandHook) {
          const override = await customCommandHook(name, input, cfg);
          if (override !== undefined) return override;
        }

        if (name === 'HeadBucketCommand') {
          if (!buckets.has(input.Bucket)) {
            const err = new Error(`NoSuchBucket: Bucket "${input.Bucket}" nicht erreichbar`);
            err.name = 'NoSuchBucket';
            throw err;
          }
          return { $metadata: { httpStatusCode: 200 } };
        }

        const store = ensureBucket(input.Bucket);

        if (name === 'ListObjectsV2Command') {
          const prefix = input.Prefix ?? '';
          const maxKeys = input.MaxKeys ?? 1000;
          const matched = Array.from(store.entries())
            .filter(([k]) => k.startsWith(prefix))
            .slice(0, maxKeys)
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
    commandLog,
    ensureBucket,
    setFailDeleteForBucket(bucket) {
      failDeleteForBucket = bucket;
    },
    setCommandHook(fn) {
      customCommandHook = fn;
    },
    clientFactory,
    presignFn,
  };
}

function createSysadminCtx(db, overrides = {}) {
  const approvedCaps = new Set(overrides.approvedCapabilities ?? ['storage:driver']);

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
    activeScope: { type: 'user' },
    space: null,
    spaceBreadcrumbs: [],
    effectiveRole: null,
    isReadOnly: false,
    userTags: [],
    memberSpaces: [],
    hasPermission: () => true,
    hasApprovedCapability: (cap) => approvedCaps.has(cap),
  };
}

test('Manifest v0.3.0 (SDK 3.0) & gebaute Bundles exportieren S3-Driver mit BYO Self-Service & 4 Migrationen', async () => {
  const manifest = JSON.parse(await fs.readFile(path.join(ROOT_DIR, 'plugin.json'), 'utf8'));
  assert.equal(manifest.id, 'storage-s3');
  assert.equal(manifest.version, '0.3.0');
  assert.equal(manifest.sdkVersion, '3.0');
  assert.equal(manifest.minCoreVersion, '0.3.0');
  assert.equal(manifest.catalogCategory, 'core');
  assert.equal(manifest.icon, 'hard-drive');
  assert.equal(manifest.navigation.surface, 'system');
  assert.deepEqual(manifest.navigation.scopes, ['global']);
  assert.deepEqual(manifest.permissions, [
    'db:plugin-schema',
    'ui:system-panel',
    'storage:driver',
  ]);
  assert.equal(manifest.navigation.settingsPanels.length, 1);
  assert.equal(manifest.navigation.settingsPanels[0].id, 'storage-nodes');

  const serverMod = await import(path.join(ROOT_DIR, 'dist/server.js'));
  const backend = serverMod.backendPlugin ?? serverMod.default;
  assert.equal(backend.manifest.id, 'storage-s3');
  assert.equal(backend.storageProvider, undefined);
  assert.equal(backend.storageDriver.driverId, 's3');
  assert.equal(backend.storageDriver.supportsSelfService, true);
  assert.deepEqual(backend.storageDriver.capabilities, {
    directPresignedUrls: true,
    multipartUpload: true,
  });

  // Deklaratives BYO configSchema prüfen
  const schema = backend.storageDriver.configSchema;
  assert.ok(Array.isArray(schema));
  assert.deepEqual(
    schema.map((f) => f.key),
    ['endpoint', 'region', 'bucket', 'accessKeyId', 'secretAccessKey', 'forcePathStyle']
  );
  const secretField = schema.find((f) => f.key === 'secretAccessKey');
  assert.equal(secretField.type, 'password');
  assert.equal(secretField.secret, true);
  assert.equal(secretField.required, true);

  // Alle 4 Migrationen inkl. 004_storage_s3_space_owner_scope.sql registriert
  assert.equal(backend.migrations.length, 4);
  assert.equal(backend.migrations[0].name, '001_storage_s3_schema.sql');
  assert.equal(backend.migrations[1].name, '002_storage_quota_policies.sql');
  assert.equal(backend.migrations[2].name, '003_storage_s3_byo_owner_scope.sql');
  assert.equal(backend.migrations[3].name, '004_storage_s3_space_owner_scope.sql');
  assert.match(backend.migrations[3].sql, /UPDATE storage_nodes/i);
  assert.match(backend.migrations[3].sql, /club:%/);
  assert.match(backend.migrations[3].sql, /'space:'/);

  const clientCss = await fs.readFile(path.join(ROOT_DIR, 'dist/client.css'), 'utf8');
  assert.ok(clientCss.length > 100);
  assert.ok(clientCss.includes('.sideline-storage-s3-root'));
});

test('Node-CRUD verschlüsselt Zugangsdaten per AES-256-GCM, blockiert SSRF und entfernt Alt-Quota-Routen', async () => {
  const serverMod = await import(path.join(ROOT_DIR, 'dist/server.js'));
  const db = createMockPluginDb();
  const s3 = createMockS3Environment();
  s3.ensureBucket('sideline-primary');

  const plugin = serverMod.createStorageS3BackendPlugin({
    env: TEST_ENV,
    clientFactory: s3.clientFactory,
    presignFn: s3.presignFn,
    dnsLookup: PUBLIC_DNS_LOOKUP,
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

  // Regulärer S3-System-Node wird angelegt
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
  assert.equal(createRes.body.node.qualifiedNodeId, 's3:garage-eu-1');
  assert.equal(createRes.body.node.ownerScope, 'system');
  assert.equal(createRes.body.node.accessKeyMasked, 'GK9f••••ab');
  assert.equal('accessKey' in createRes.body.node, false);
  assert.equal('secretKey' in createRes.body.node, false);

  // In der DB liegt kein Klartext
  const storedRow = db._nodes.get('garage-eu-1');
  assert.equal(storedRow.owner_scope, 'system');
  assert.ok(storedRow.access_key_enc.startsWith('v1:'));
  assert.ok(storedRow.secret_key_enc.startsWith('v1:'));
  assert.equal(storedRow.access_key_enc.includes('GK9f1234567890ab'), false);
  assert.equal(storedRow.secret_key_enc.includes('super-secret-value-xyz'), false);

  // Status meldet v0.3.0, driverId = s3, supportsSelfService = true, byoSpace = 0
  const statusRes = await plugin.handleRequest(
    { method: 'GET', path: '/status', scope: 'system', params: {}, query: {}, body: undefined },
    ctx
  );
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.body.version, '0.3.0');
  assert.equal(statusRes.body.driverId, 's3');
  assert.equal(statusRes.body.supportsSelfService, true);
  assert.equal(statusRes.body.capabilities['storage:driver'], true);
  assert.equal(statusRes.body.nodeCounts.total, 1);
  assert.equal(statusRes.body.nodeCounts.byoTotal, 0);
  assert.equal(statusRes.body.nodeCounts.byoSpace, 0);

  // Nicht-Sysadmin wird mit 403 abgewiesen
  const nonAdminCtx = createSysadminCtx(db, { istSysadmin: false });
  const forbidden = await plugin.handleRequest(
    { method: 'GET', path: '/nodes', scope: 'system', params: {}, query: {}, body: undefined },
    nonAdminCtx
  );
  assert.equal(forbidden.status, 403);

  // Entfernte Quota-/Reconcile-/Migrate-/Jobs-Routen liefern 404
  for (const [method, removedPath] of [
    ['GET', '/quota-policy'],
    ['PUT', '/clubs/club-eagles/quota'],
    ['POST', '/clubs/club-eagles/reconcile'],
    ['POST', '/clubs/club-eagles/migrate'],
    ['GET', '/jobs'],
  ]) {
    const res = await plugin.handleRequest(
      { method, path: removedPath, scope: 'system', params: {}, query: {}, body: {} },
      ctx
    );
    assert.equal(res.status, 404, `${method} ${removedPath} muss 404 zurückgeben`);
  }
});

test('BYO ownerScope Clean Cut: club:<id> wird strikt abgelehnt (nur space:<id> und user:<uuid>)', async () => {
  const serverMod = await import(path.join(ROOT_DIR, 'dist/server.js'));
  const db = createMockPluginDb();
  const s3 = createMockS3Environment();
  s3.ensureBucket('legacy-club-bucket');

  const plugin = serverMod.createStorageS3BackendPlugin({
    env: TEST_ENV,
    clientFactory: s3.clientFactory,
    presignFn: s3.presignFn,
    dnsLookup: PUBLIC_DNS_LOOKUP,
  });
  plugin.providerManager.bindDbScope(db);

  const testClub = await plugin.storageDriver.testScopedNodeConfig({
    ownerScope: 'club:club-eagles',
    config: {
      endpoint: 'https://eagles.r2.cloudflarestorage.com',
      region: 'auto',
      bucket: 'legacy-club-bucket',
      accessKeyId: 'KEY123456',
      secretAccessKey: 'SEC123456',
    },
  });
  assert.equal(testClub.ok, false);
  assert.match(testClub.nachricht, /space:<id>/);

  await assert.rejects(
    () =>
      plugin.storageDriver.upsertScopedNode({
        ownerScope: 'club:club-eagles',
        label: 'Legacy Club Scope',
        config: {
          endpoint: 'https://eagles.r2.cloudflarestorage.com',
          region: 'auto',
          bucket: 'legacy-club-bucket',
          accessKeyId: 'KEY123456',
          secretAccessKey: 'SEC123456',
        },
      }),
    (err) => err?.code === 'INVALID_OWNER_SCOPE' && err?.statusCode === 400
  );

  await assert.rejects(
    () =>
      plugin.storageDriver.deleteScopedNode({
        ownerScope: 'club:club-eagles',
        nodeId: 'byo-1234567890ab',
      }),
    (err) => err?.code === 'INVALID_OWNER_SCOPE' && err?.statusCode === 400
  );
});

test('BYO SSRF-Guard blockiert HTTP, private IPv4/IPv6-Netze und DNS-Rebinding auf private IPs', async () => {
  const serverMod = await import(path.join(ROOT_DIR, 'dist/server.js'));
  const db = createMockPluginDb();
  const s3 = createMockS3Environment();
  s3.ensureBucket('byo-bucket');

  const plugin = serverMod.createStorageS3BackendPlugin({
    env: TEST_ENV,
    clientFactory: s3.clientFactory,
    presignFn: s3.presignFn,
    dnsLookup: async (hostname) => {
      if (hostname === 'rebind-private.example.org') {
        return [{ address: '10.0.0.42', family: 4 }];
      }
      if (hostname === 'rebind-v6-mapped.example.org') {
        return [{ address: '::ffff:127.0.0.1', family: 6 }];
      }
      return [{ address: '203.0.113.10', family: 4 }];
    },
  });
  plugin.providerManager.bindDbScope(db);

  const blockedEndpoints = [
    'http://s3.public.example.org',
    'https://localhost:9000',
    'https://127.0.0.1:9000',
    'https://10.0.0.5:9000',
    'https://172.16.12.3',
    'https://192.168.1.10',
    'https://169.254.169.254',
    'https://100.64.0.1',
    'https://[::1]:9000',
    'https://[fd00:ec2::254]',
    'https://user:pass@s3.public.example.org',
    'https://rebind-private.example.org',
    'https://rebind-v6-mapped.example.org',
  ];

  for (const endpoint of blockedEndpoints) {
    const testResult = await plugin.storageDriver.testScopedNodeConfig({
      ownerScope: 'space:space-eagles',
      config: {
        endpoint,
        region: 'auto',
        bucket: 'byo-bucket',
        accessKeyId: 'BYOKEY123456',
        secretAccessKey: 'BYOSECRET123456',
      },
    });
    assert.equal(testResult.ok, false, `Endpoint "${endpoint}" muss blockiert werden`);

    await assert.rejects(
      () =>
        plugin.storageDriver.upsertScopedNode({
          ownerScope: 'space:space-eagles',
          label: 'Blocked BYO',
          config: {
            endpoint,
            region: 'auto',
            bucket: 'byo-bucket',
            accessKeyId: 'BYOKEY123456',
            secretAccessKey: 'BYOSECRET123456',
          },
        }),
      (err) => err?.statusCode === 400
    );
  }
});

test('BYO testScopedNodeConfig prüft Lesen/Schreiben/Löschen unter spaces/<id>/ & users/<uuid>/ inkl. Probe-Cleanup & Secret-Redaction', async () => {
  const serverMod = await import(path.join(ROOT_DIR, 'dist/server.js'));
  const db = createMockPluginDb();
  const s3 = createMockS3Environment();
  s3.ensureBucket('eagles-r2-bucket');

  const plugin = serverMod.createStorageS3BackendPlugin({
    env: TEST_ENV,
    clientFactory: s3.clientFactory,
    presignFn: s3.presignFn,
    dnsLookup: PUBLIC_DNS_LOOKUP,
  });
  plugin.providerManager.bindDbScope(db);

  // 1. Space-Scope Probe (kanonischer Präfix spaces/<spaceId>/)
  const spaceRes = await plugin.storageDriver.testScopedNodeConfig({
    ownerScope: 'space:space-eagles',
    config: {
      endpoint: 'https://eagles.r2.cloudflarestorage.com',
      region: 'auto',
      bucket: 'eagles-r2-bucket',
      accessKeyId: 'EAGLESKEY999',
      secretAccessKey: 'EAGLESSECRET999',
      forcePathStyle: true,
    },
  });
  assert.equal(spaceRes.ok, true);
  assert.match(spaceRes.nachricht, /Lesen, Schreiben & Löschen verifiziert/);

  const putCmd = s3.commandLog.find((c) => c.name === 'PutObjectCommand');
  assert.ok(putCmd);
  assert.match(putCmd.key, /^spaces\/space-eagles\/\.sidelineos-probe-[a-f0-9]{12}$/);
  assert.equal(s3.buckets.get('eagles-r2-bucket').size, 0, 'Probe-Objekt muss restlos gelöscht sein');

  // 2. User-Scope Probe (users/<uuid>/)
  s3.commandLog.length = 0;
  const userRes = await plugin.storageDriver.testScopedNodeConfig({
    ownerScope: 'user:usr-coach-01',
    config: {
      endpoint: 'https://eagles.r2.cloudflarestorage.com',
      region: 'auto',
      bucket: 'eagles-r2-bucket',
      accessKeyId: 'USERKEY999',
      secretAccessKey: 'USERSECRET999',
    },
  });
  assert.equal(userRes.ok, true);
  const userPutCmd = s3.commandLog.find((c) => c.name === 'PutObjectCommand');
  assert.match(userPutCmd.key, /^users\/usr-coach-01\/\.sidelineos-probe-[a-f0-9]{12}$/);
  assert.equal(s3.buckets.get('eagles-r2-bucket').size, 0);

  // 3. Geheimnis-Redaction bei S3-Fehler
  s3.setCommandHook((name) => {
    if (name === 'HeadBucketCommand') {
      throw new Error('Unexpected error leaking SUPER_SECRET_TOKEN_XYZ in trace');
    }
  });
  const redactedRes = await plugin.storageDriver.testScopedNodeConfig({
    ownerScope: 'space:space-eagles',
    config: {
      endpoint: 'https://eagles.r2.cloudflarestorage.com',
      region: 'auto',
      bucket: 'eagles-r2-bucket',
      accessKeyId: 'EAGLESKEY999',
      secretAccessKey: 'SUPER_SECRET_TOKEN_XYZ',
    },
  });
  s3.setCommandHook(null);
  assert.equal(redactedRes.ok, false);
  assert.equal(redactedRes.nachricht.includes('SUPER_SECRET_TOKEN_XYZ'), false);
  assert.ok(redactedRes.nachricht.includes('••••'));
});

test('BYO Multi-Pool (mehrere Nodes pro Scope), Scope-Isolation & Sysadmin-Schutz', async () => {
  const serverMod = await import(path.join(ROOT_DIR, 'dist/server.js'));
  const db = createMockPluginDb();
  const s3 = createMockS3Environment();
  s3.ensureBucket('system-main');
  s3.ensureBucket('eagles-byo-hot');
  s3.ensureBucket('eagles-byo-archive');

  const plugin = serverMod.createStorageS3BackendPlugin({
    env: TEST_ENV,
    clientFactory: s3.clientFactory,
    presignFn: s3.presignFn,
    dnsLookup: PUBLIC_DNS_LOOKUP,
  });
  const sysCtx = createSysadminCtx(db);

  // System-Node anlegen
  await plugin.handleRequest(
    {
      method: 'POST',
      path: '/nodes',
      scope: 'system',
      params: {},
      query: {},
      body: {
        nodeId: 'garage-sys-1',
        label: 'System Garage',
        endpoint: 'https://s3.system.example.org',
        region: 'garage',
        bucket: 'system-main',
        accessKey: 'SYSKEY123456',
        secretKey: 'SYSSECRET123456',
        isDefault: true,
      },
    },
    sysCtx
  );

  // 1. Space legt ZWEI eigene BYO-Nodes (Hot R2 + Cold Hetzner Archiv) an
  const hotByo = await plugin.storageDriver.upsertScopedNode({
    ownerScope: 'space:space-eagles',
    label: 'Eagles R2 Hot Pool',
    config: {
      endpoint: 'https://eagles.r2.cloudflarestorage.com',
      region: 'auto',
      bucket: 'eagles-byo-hot',
      accessKeyId: 'EAGLESACCESS1234',
      secretAccessKey: 'EAGLESSECRET1234',
      forcePathStyle: true,
    },
  });
  const archiveByo = await plugin.storageDriver.upsertScopedNode({
    ownerScope: 'space:space-eagles',
    label: 'Eagles Hetzner Cold Archive',
    config: {
      endpoint: 'https://fsn1.your-objectstorage.com',
      region: 'fsn1',
      bucket: 'eagles-byo-archive',
      accessKeyId: 'HETZNERACCESS5678',
      secretAccessKey: 'HETZNERSECRET5678',
      forcePathStyle: true,
    },
  });

  assert.match(hotByo.nodeId, /^byo-[a-f0-9]{12}$/);
  assert.match(archiveByo.nodeId, /^byo-[a-f0-9]{12}$/);
  assert.notEqual(hotByo.nodeId, archiveByo.nodeId);
  assert.equal(hotByo.qualifiedNodeId, `s3:${hotByo.nodeId}`);
  assert.equal(hotByo.ownerScope, 'space:space-eagles');
  assert.equal(archiveByo.ownerScope, 'space:space-eagles');
  assert.equal(hotByo.isDefault, false);

  // Verschlüsselt gespeichert
  const rawByoRow = db._nodes.get(hotByo.nodeId);
  assert.equal(rawByoRow.owner_scope, 'space:space-eagles');
  assert.ok(rawByoRow.access_key_enc.startsWith('v1:'));
  assert.ok(rawByoRow.secret_key_enc.startsWith('v1:'));
  assert.equal(rawByoRow.secret_key_enc.includes('EAGLESSECRET1234'), false);

  // listNodes() liefert System-Node + beide BYO-Nodes desselben Spaces
  const allDriverNodes = await plugin.storageDriver.listNodes();
  assert.equal(allDriverNodes.length, 3);
  assert.equal(allDriverNodes[0].ownerScope, 'system');
  assert.equal(
    allDriverNodes.filter((n) => n.ownerScope === 'space:space-eagles').length,
    2
  );

  // Client für BYO-Node aufwärmen
  const byoHealth = await plugin.storageDriver.healthCheck(hotByo.qualifiedNodeId);
  assert.equal(byoHealth.ok, true);
  assert.ok(plugin.providerManager.getCachedClientNodeIds().includes(hotByo.nodeId));

  // 2. Owner aktualisiert BYO-Node ohne neue Secrets -> bestehende Secrets bleiben erhalten & Cache invalidiert
  const originalSecretEnc = rawByoRow.secret_key_enc;
  const updatedByo = await plugin.storageDriver.upsertScopedNode({
    ownerScope: 'space:space-eagles',
    nodeId: hotByo.qualifiedNodeId,
    label: 'Eagles R2 Hot Pool Renamed',
    config: {
      endpoint: 'https://eagles.r2.cloudflarestorage.com',
      region: 'weur',
      bucket: 'eagles-byo-hot',
      forcePathStyle: true,
    },
  });
  assert.equal(updatedByo.label, 'Eagles R2 Hot Pool Renamed');
  assert.equal(updatedByo.region, 'weur');
  assert.equal(db._nodes.get(hotByo.nodeId).secret_key_enc, originalSecretEnc);
  assert.equal(plugin.providerManager.getCachedClientNodeIds().includes(hotByo.nodeId), false);

  // 3. Fremder Scope darf BYO-Node weder überschreiben noch löschen (403 BYO_NODE_SCOPE_MISMATCH)
  await assert.rejects(
    () =>
      plugin.storageDriver.upsertScopedNode({
        ownerScope: 'space:space-sharks',
        nodeId: hotByo.nodeId,
        label: 'Hijack Attempt',
        config: {
          endpoint: 'https://sharks.r2.cloudflarestorage.com',
          region: 'auto',
          bucket: 'eagles-byo-hot',
          accessKeyId: 'SHARKKEY1234',
          secretAccessKey: 'SHARKSEC1234',
        },
      }),
    (err) => err?.code === 'BYO_NODE_SCOPE_MISMATCH' && err?.statusCode === 403
  );

  await assert.rejects(
    () =>
      plugin.storageDriver.deleteScopedNode({
        ownerScope: 'user:usr-attacker',
        nodeId: hotByo.nodeId,
      }),
    (err) => err?.code === 'BYO_NODE_SCOPE_MISMATCH' && err?.statusCode === 403
  );

  // 4. Sysadmin-Routen verweigern Mutationen an BYO-Nodes (403 BYO_NODE_MANAGED_BY_OWNER)
  const putByo = await plugin.handleRequest(
    {
      method: 'PUT',
      path: `/nodes/${hotByo.nodeId}`,
      scope: 'system',
      params: {},
      query: {},
      body: {
        label: 'Sysadmin Overwrite',
        endpoint: 'https://eagles.r2.cloudflarestorage.com',
        region: 'auto',
        bucket: 'eagles-byo-hot',
      },
    },
    sysCtx
  );
  assert.equal(putByo.status, 403);
  assert.equal(putByo.body.code, 'BYO_NODE_MANAGED_BY_OWNER');

  const defaultByo = await plugin.handleRequest(
    {
      method: 'POST',
      path: `/nodes/${hotByo.nodeId}/default`,
      scope: 'system',
      params: {},
      query: {},
      body: {},
    },
    sysCtx
  );
  assert.equal(defaultByo.status, 403);
  assert.equal(defaultByo.body.code, 'BYO_NODE_MANAGED_BY_OWNER');

  const delByoAsAdmin = await plugin.handleRequest(
    {
      method: 'DELETE',
      path: `/nodes/${hotByo.nodeId}`,
      scope: 'system',
      params: {},
      query: {},
      body: undefined,
    },
    sysCtx
  );
  assert.equal(delByoAsAdmin.status, 403);
  assert.equal(delByoAsAdmin.body.code, 'BYO_NODE_MANAGED_BY_OWNER');

  // Status zählt System-Nodes und BYO-Space-Nodes sauber getrennt
  const statusRes = await plugin.handleRequest(
    { method: 'GET', path: '/status', scope: 'system', params: {}, query: {}, body: undefined },
    sysCtx
  );
  assert.equal(statusRes.body.nodeCounts.total, 1);
  assert.equal(statusRes.body.nodeCounts.byoTotal, 2);
  assert.equal(statusRes.body.nodeCounts.byoSpace, 2);
  assert.equal(statusRes.body.nodeCounts.byoUser, 0);

  // 5. Rechtmäßiger Besitzer löscht einen BYO-Node; der zweite Pool des Spaces bleibt unberührt
  await plugin.storageDriver.deleteScopedNode({
    ownerScope: 'space:space-eagles',
    nodeId: hotByo.qualifiedNodeId,
  });
  assert.equal(db._nodes.has(hotByo.nodeId), false);
  assert.equal(db._nodes.has(archiveByo.nodeId), true);
});

test('StorageDriverAdapter (s3): alle Datenhandling-, Presign-, Multipart-Methoden & Client-Cache-Invalidierung', async () => {
  const serverMod = await import(path.join(ROOT_DIR, 'dist/server.js'));
  const db = createMockPluginDb();
  const s3 = createMockS3Environment();
  s3.ensureBucket('bucket-main');

  const plugin = serverMod.createStorageS3BackendPlugin({
    env: TEST_ENV,
    clientFactory: s3.clientFactory,
    presignFn: s3.presignFn,
    dnsLookup: PUBLIC_DNS_LOOKUP,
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
        isDefault: true,
      },
    },
    ctx
  );

  const driver = plugin.storageDriver;

  // 1. listNodes & healthCheck (mit s3:-Präfix)
  const nodes = await driver.listNodes();
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].qualifiedNodeId, 's3:garage-eu-1');
  assert.equal(nodes[0].driverId, 's3');
  assert.equal(nodes[0].ownerScope, 'system');

  const health = await driver.healthCheck('s3:garage-eu-1');
  assert.equal(health.ok, true);
  assert.equal(s3.createdClients.length, 1);

  // 2. writeObjectStream -> statObject -> listObjects -> readObjectStream
  const key = 'spaces/space-eagles/video/clip.mp4';
  const payload = new TextEncoder().encode('s3-driver-v3-payload');
  const written = await driver.writeObjectStream({
    nodeId: 's3:garage-eu-1',
    key,
    body: payload,
    contentType: 'video/mp4',
  });
  assert.equal(written.key, key);
  assert.equal(written.size, payload.byteLength);

  const meta = await driver.statObject({ nodeId: 's3:garage-eu-1', key });
  assert.ok(meta);
  assert.equal(meta.size, payload.byteLength);
  assert.equal(meta.contentType, 'video/mp4');

  const listed = await driver.listObjects({
    nodeId: 's3:garage-eu-1',
    prefix: 'spaces/space-eagles/',
  });
  assert.equal(listed.objects.length, 1);
  assert.equal(listed.objects[0].key, key);

  const readBack = await driver.readObjectStream({ nodeId: 's3:garage-eu-1', key });
  assert.equal(new TextDecoder().decode(readBack.body), 's3-driver-v3-payload');

  // 3. Presign Upload & Download wiederverwenden gecachten S3Client
  const up = await driver.presignUpload({
    nodeId: 's3:garage-eu-1',
    key,
    contentType: 'video/mp4',
    expiresInSeconds: 600,
  });
  assert.match(up.url, /^https:\/\/signed\.local\/bucket-main\//);

  const down = await driver.presignDownload({
    nodeId: 's3:garage-eu-1',
    key,
    expiresInSeconds: 300,
  });
  assert.match(down.url, /exp=300/);
  assert.equal(s3.createdClients.length, 1);

  // 4. Multipart-Zyklus
  const mp = await driver.initiateMultipartUpload({
    nodeId: 's3:garage-eu-1',
    key: 'spaces/space-eagles/video/large.mp4',
    contentType: 'video/mp4',
  });
  assert.ok(mp.uploadId);
  const partUrl = await driver.presignMultipartPart({
    nodeId: 's3:garage-eu-1',
    key: mp.key,
    uploadId: mp.uploadId,
    partNumber: 1,
    expiresInSeconds: 900,
  });
  assert.equal(partUrl.partNumber, 1);
  const completed = await driver.completeMultipartUpload({
    nodeId: 's3:garage-eu-1',
    key: mp.key,
    uploadId: mp.uploadId,
    parts: [{ partNumber: 1, etag: '"etag1"' }],
  });
  assert.equal(completed.etag, '"mp-etag-1"');

  // 5. deleteObject löscht regulär & propagiert transiente Fehler an SidelineOS-storage
  await driver.deleteObject({ nodeId: 's3:garage-eu-1', key });
  assert.equal(await driver.statObject({ nodeId: 's3:garage-eu-1', key }), null);

  s3.setFailDeleteForBucket('bucket-main');
  await assert.rejects(
    () => driver.deleteObject({ nodeId: 's3:garage-eu-1', key }),
    /Transient S3 outage/
  );
  s3.setFailDeleteForBucket(null);

  // 6. Konfigurationsänderung invalidiert den gecachten S3Client sofort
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
});

test('Legacy-Cleanup-Queue (v1.x Altbestand) kann kontrolliert geleert werden', async () => {
  const serverMod = await import(path.join(ROOT_DIR, 'dist/server.js'));
  const db = createMockPluginDb();
  const s3 = createMockS3Environment();
  s3.ensureBucket('bucket-legacy');

  const plugin = serverMod.createStorageS3BackendPlugin({
    env: TEST_ENV,
    clientFactory: s3.clientFactory,
    presignFn: s3.presignFn,
    dnsLookup: PUBLIC_DNS_LOOKUP,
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
        nodeId: 'minio-legacy',
        label: 'MinIO Legacy',
        endpoint: 'https://minio.example.org',
        region: 'eu-central-1',
        bucket: 'bucket-legacy',
        accessKey: 'MINIKEY1234',
        secretKey: 'MINISEC1234',
      },
    },
    ctx
  );

  db.seedLegacyCleanup({
    node_id: 'minio-legacy',
    object_key: 'spaces/space-eagles/video/legacy.mp4',
    last_error: 'v1.x leftover',
  });

  const listRes = await plugin.handleRequest(
    { method: 'GET', path: '/cleanup-queue', scope: 'system', params: {}, query: {}, body: undefined },
    ctx
  );
  assert.equal(listRes.status, 200);
  assert.equal(listRes.body.entries.length, 1);

  const drainRes = await plugin.handleRequest(
    {
      method: 'POST',
      path: '/cleanup-queue/process',
      scope: 'system',
      params: {},
      query: {},
      body: { limit: 10, includeScheduled: true },
    },
    ctx
  );
  assert.equal(drainRes.status, 200);
  assert.equal(drainRes.body.deleted, 1);
  assert.equal(drainRes.body.remaining, 0);
});

test('Packaging-Skript, GitHub-Release & Docs-as-Code-Standard (v0.3.0 / SDK 3.0)', async () => {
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
  assert.ok(tarText.includes('migrations/003_storage_s3_byo_owner_scope.sql'));
  assert.ok(tarText.includes('migrations/004_storage_s3_space_owner_scope.sql'));

  const packagedManifest = JSON.parse(
    await fs.readFile(path.join(ROOT_DIR, 'build-release/plugin.json'), 'utf8')
  );
  assert.equal(packagedManifest.version, '0.3.0');
  assert.equal(packagedManifest.sdkVersion, '3.0');
  assert.equal(packagedManifest.minCoreVersion, '0.3.0');
  assert.equal(packagedManifest.catalogCategory, 'core');
  assert.deepEqual(packagedManifest.permissions, [
    'db:plugin-schema',
    'ui:system-panel',
    'storage:driver',
  ]);

  const workflow = await fs.readFile(
    path.join(ROOT_DIR, '.github/workflows/release.yml'),
    'utf8'
  );
  assert.match(workflow, /build-release\/storage-s3\.tar\.gz/);
  assert.match(workflow, /build-release\/plugin\.json/);

  // Docs-as-Code Standard prüfen
  const syncWorkflow = await fs.readFile(
    path.join(ROOT_DIR, '.github/workflows/sync-docs.yml'),
    'utf8'
  );
  assert.match(syncWorkflow, /DOC_SLUG:\s*storage-s3/);
  assert.match(syncWorkflow, /TARGET_REPO:\s*moritztw\/SidelineOS/);

  const logoSvg = await fs.readFile(path.join(ROOT_DIR, 'docs/assets/sidelineos-logo.svg'), 'utf8');
  assert.match(logoSvg, /<svg /);

  for (const [file, section] of [
    ['01-ueberblick.md', 'ueberblick'],
    ['02-nutzer-dokumentation.md', 'nutzer'],
    ['03-administration.md', 'administration'],
    ['04-entwicklung.md', 'entwicklung'],
  ]) {
    const content = await fs.readFile(path.join(ROOT_DIR, 'docs', file), 'utf8');
    assert.ok(content.startsWith('---\n'), `${file} benötigt YAML-Frontmatter`);
    assert.match(content, new RegExp(`section:\\s*${section}`));
    assert.match(content, /pluginId:\s*"storage-s3"/);
    assert.match(content, /category:\s*"core"/);
  }
});
