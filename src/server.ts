import type {
  PluginBackendAnfrage,
  PluginBackendAntwort,
  PluginBackendKontext,
  PrivilegiertePluginPermission,
  SidelineBackendPlugin,
} from '@sidelineos/plugin-sdk';
import sql001 from '../migrations/001_storage_s3_schema.sql';
import sql002 from '../migrations/002_storage_quota_policies.sql';
import { manifest } from './manifest';
import { detectEncryptionKeySource, type CryptoEnv } from './services/crypto';
import type { StorageDriverAdapter } from './services/driverContract';
import { createS3StorageDriver } from './services/s3Driver';
import {
  S3StorageProviderManager,
  type StorageProviderManagerOptions,
} from './services/s3Provider';
import {
  applyDefaultQuotaToClubs,
  createStorageNode,
  deleteStorageNode,
  getQuotaPolicy,
  listCleanupQueue,
  listRecentJobRuns,
  listStorageNodes,
  migrateClubBetweenNodes,
  processCleanupQueue,
  reconcileClubStorageUsage,
  removeCleanupQueueEntry,
  setClubExplicitUnlimited,
  setDefaultStorageNode,
  updateQuotaPolicy,
  updateStorageNode,
} from './services/storageOperations';
import {
  StorageValidationError,
  validateClubId,
  validateNodeId,
  validateQuotaParams,
} from './services/validation';
import type { PluginStatusDTO } from './types/storage';

const REQUIRED_PRIVILEGED_CAPS: readonly PrivilegiertePluginPermission[] = [
  'storage:provider',
  'core:storage-quota-manage',
  'core:storage-nodes-manage',
];

function normalizePath(rawPath: string): string {
  const trimmed = (rawPath || '/').trim().replace(/\/+$/, '');
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function parseOptionalInt(value: unknown, fallback: number): number {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? Math.floor(n) : fallback;
}

function errorResponse(err: unknown): PluginBackendAntwort {
  if (err instanceof StorageValidationError) {
    return {
      status: err.statusCode,
      body: { fehler: err.message, code: err.code },
    };
  }
  const message = err instanceof Error ? err.message : 'Unerwarteter Fehler im S3-Storage-Plugin.';
  return {
    status: 500,
    body: { fehler: message, code: 'STORAGE_S3_ERROR' },
  };
}

/**
 * Factory für das `storage-s3` Backend-Plugin (erleichtert Testbarkeit mit
 * injizierbarem S3Client & isoliertem State).
 */
export function createStorageS3BackendPlugin(
  options: StorageProviderManagerOptions = {}
): SidelineBackendPlugin & {
  providerManager: S3StorageProviderManager;
  storageDriver: StorageDriverAdapter;
} {
  const env = (options.env ?? process.env) as CryptoEnv & Record<string, string | undefined>;
  const providerManager = new S3StorageProviderManager({ ...options, env });
  const storageProvider = providerManager.createAdapter();
  let lastBoundDb: PluginBackendKontext['db'] | null = null;
  const storageDriver = createS3StorageDriver(providerManager, () => lastBoundDb);

  const handleRequest = async (
    req: PluginBackendAnfrage,
    ctx: PluginBackendKontext
  ): Promise<PluginBackendAntwort> => {
    // Isolierten DB-Scope auch für StorageProviderAdapter & StorageDriverAdapter binden
    lastBoundDb = ctx.db;
    providerManager.bindDbScope(ctx.db);

    if (req.scope !== 'system' || !ctx.user?.istSysadmin) {
      return {
        status: 403,
        body: {
          fehler: 'Dieser Endpunkt ist ausschließlich für Systemadministratoren zugänglich.',
          code: 'SYSADMIN_REQUIRED',
        },
      };
    }

    const method = req.method.toUpperCase();
    const path = normalizePath(req.path);

    try {
      // ---- Status & Capability-Diagnose ----
      if (method === 'GET' && (path === '/' || path === '/status')) {
        const [nodes, queue] = await Promise.all([
          listStorageNodes(ctx.db, env),
          listCleanupQueue(ctx.db, 500),
        ]);
        const capabilities = {} as Record<PrivilegiertePluginPermission, boolean>;
        for (const cap of REQUIRED_PRIVILEGED_CAPS) {
          capabilities[cap] = ctx.hasApprovedCapability(cap);
        }
        const status: PluginStatusDTO = {
          pluginId: manifest.id,
          version: manifest.version,
          providerId: storageProvider.providerId,
          encryptionKeySource: detectEncryptionKeySource(env),
          capabilities,
          nodeCounts: {
            total: nodes.length,
            active: nodes.filter((n) => n.status === 'ACTIVE').length,
            draining: nodes.filter((n) => n.status === 'DRAINING').length,
            readonly: nodes.filter((n) => n.status === 'READONLY').length,
          },
          defaultNodeId: nodes.find((n) => n.isDefault)?.nodeId ?? null,
          pendingCleanupCount: queue.length,
          dueCleanupCount: queue.filter((q) => q.isDue).length,
          envFallbackConfigured: providerManager.hasEnvFallbackConfigured(),
        };
        return { status: 200, body: status };
      }

      // ---- Storage-Nodes CRUD & Health-Check (#22) ----
      if (method === 'GET' && path === '/nodes') {
        const nodes = await listStorageNodes(ctx.db, env);
        return { status: 200, body: { nodes } };
      }

      if (method === 'POST' && path === '/nodes') {
        const node = await createStorageNode(ctx.db, providerManager, req.body, env);
        return { status: 201, body: { node } };
      }

      const nodeHealthMatch = path.match(/^\/nodes\/([^/]+)\/health$/);
      if (method === 'POST' && nodeHealthMatch) {
        const nodeId = validateNodeId(decodeURIComponent(nodeHealthMatch[1]));
        const result = await providerManager.checkNodeHealth(nodeId, ctx.db);
        return { status: result.ok ? 200 : 502, body: result };
      }

      const nodeDefaultMatch = path.match(/^\/nodes\/([^/]+)\/default$/);
      if (method === 'POST' && nodeDefaultMatch) {
        const nodeId = decodeURIComponent(nodeDefaultMatch[1]);
        const node = await setDefaultStorageNode(ctx.db, providerManager, nodeId, env);
        return { status: 200, body: { node } };
      }

      const nodeMatch = path.match(/^\/nodes\/([^/]+)$/);
      if (nodeMatch) {
        const nodeId = decodeURIComponent(nodeMatch[1]);
        if (method === 'PUT' || method === 'PATCH') {
          const node = await updateStorageNode(ctx.db, providerManager, nodeId, req.body, env);
          return { status: 200, body: { node } };
        }
        if (method === 'DELETE') {
          const result = await deleteStorageNode(ctx.db, providerManager, nodeId);
          return { status: 200, body: result };
        }
      }

      // ---- Cleanup-Queue (#24) ----
      if (method === 'GET' && path === '/cleanup-queue') {
        const limit = parseOptionalInt(req.query?.limit, 100);
        const entries = await listCleanupQueue(ctx.db, limit);
        return { status: 200, body: { entries } };
      }

      if (method === 'POST' && path === '/cleanup-queue/process') {
        const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
          string,
          unknown
        >;
        const result = await processCleanupQueue(ctx.db, providerManager, {
          limit: parseOptionalInt(body.limit, 50),
          includeScheduled: body.includeScheduled === true,
        });
        return { status: 200, body: result };
      }

      const cleanupItemMatch = path.match(/^\/cleanup-queue\/([^/]+)$/);
      if (method === 'DELETE' && cleanupItemMatch) {
        const removed = await removeCleanupQueueEntry(
          ctx.db,
          decodeURIComponent(cleanupItemMatch[1])
        );
        if (!removed) {
          return { status: 404, body: { fehler: 'Cleanup-Eintrag nicht gefunden.' } };
        }
        return { status: 200, body: { removed: true } };
      }

      // ---- Globale Standard-Quota-Policy (Issue #1) ----
      if (method === 'GET' && path === '/quota-policy') {
        const policy = await getQuotaPolicy(ctx.db);
        return { status: 200, body: policy };
      }

      if (method === 'PUT' && path === '/quota-policy') {
        const policy = await updateQuotaPolicy(ctx.db, req.body);
        return { status: 200, body: policy };
      }

      if (method === 'POST' && path === '/quota-policy/apply-defaults') {
        if (!ctx.hasApprovedCapability('core:storage-quota-manage') || !ctx.coreAdmin?.storageQuota) {
          return {
            status: 403,
            body: {
              fehler:
                'Capability "core:storage-quota-manage" muss im Notfall-Admin freigegeben werden.',
              code: 'CAPABILITY_REQUIRED',
            },
          };
        }
        const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
          string,
          unknown
        >;
        const clubIds = Array.isArray(body.clubIds)
          ? body.clubIds.map((id) => String(id))
          : [];
        const result = await applyDefaultQuotaToClubs({
          clubIds,
          force: body.force === true,
          db: ctx.db,
          coreAdmin: ctx.coreAdmin,
        });
        return { status: 200, body: result };
      }

      // ---- Club-Quotas (#21), Verbrauchsabgleich (#24) & Node-Migration (#22) ----
      const clubQuotaMatch = path.match(/^\/clubs\/([^/]+)\/quota$/);
      if (method === 'PUT' && clubQuotaMatch) {
        if (!ctx.hasApprovedCapability('core:storage-quota-manage') || !ctx.coreAdmin?.storageQuota) {
          return {
            status: 403,
            body: {
              fehler:
                'Capability "core:storage-quota-manage" muss im Notfall-Admin freigegeben werden.',
              code: 'CAPABILITY_REQUIRED',
            },
          };
        }
        const clubId = validateClubId(decodeURIComponent(clubQuotaMatch[1]));
        const params = validateQuotaParams(req.body);
        const speicher = await ctx.coreAdmin.storageQuota.setClubQuota(clubId, {
          quotaBytes: params.quotaBytes,
          softLimitPercent: params.softLimitPercent,
        });
        if (!speicher) {
          return { status: 404, body: { fehler: `Verein "${clubId}" nicht gefunden.` } };
        }
        await setClubExplicitUnlimited(ctx.db, clubId, params.explicitUnlimited);
        return {
          status: 200,
          body: { clubId, speicher, explicitUnlimited: params.explicitUnlimited },
        };
      }

      const clubReconcileMatch = path.match(/^\/clubs\/([^/]+)\/reconcile$/);
      if (method === 'POST' && clubReconcileMatch) {
        if (!ctx.hasApprovedCapability('core:storage-quota-manage') || !ctx.coreAdmin?.storageQuota) {
          return {
            status: 403,
            body: {
              fehler:
                'Capability "core:storage-quota-manage" muss im Notfall-Admin freigegeben werden.',
              code: 'CAPABILITY_REQUIRED',
            },
          };
        }
        const clubId = decodeURIComponent(clubReconcileMatch[1]);
        const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
          string,
          unknown
        >;
        const result = await reconcileClubStorageUsage({
          clubId,
          nodeIdOverride: typeof body.nodeId === 'string' && body.nodeId.trim() ? body.nodeId : undefined,
          db: ctx.db,
          providerManager,
          coreAdmin: ctx.coreAdmin,
        });
        return { status: 200, body: result };
      }

      const clubNodeMatch = path.match(/^\/clubs\/([^/]+)\/node$/);
      if (method === 'PUT' && clubNodeMatch) {
        if (!ctx.hasApprovedCapability('core:storage-nodes-manage') || !ctx.coreAdmin?.storageNodes) {
          return {
            status: 403,
            body: {
              fehler:
                'Capability "core:storage-nodes-manage" muss im Notfall-Admin freigegeben werden.',
              code: 'CAPABILITY_REQUIRED',
            },
          };
        }
        const clubId = validateClubId(decodeURIComponent(clubNodeMatch[1]));
        const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
          string,
          unknown
        >;
        const targetNodeId = validateNodeId(body.nodeId);
        // Sicherstellen, dass der Ziel-Node existiert und aktiv ist
        const cfg = await providerManager.resolveNodeConfig(targetNodeId, ctx.db);
        if (cfg.status !== 'ACTIVE') {
          return {
            status: 409,
            body: {
              fehler: `Node "${cfg.nodeId}" hat Status ${cfg.status} und kann nicht zugewiesen werden.`,
            },
          };
        }
        const speicher = await ctx.coreAdmin.storageNodes.assignClubNode(clubId, cfg.nodeId);
        if (!speicher) {
          return { status: 404, body: { fehler: `Verein "${clubId}" nicht gefunden.` } };
        }
        return { status: 200, body: { clubId, speicher } };
      }

      const clubMigrateMatch = path.match(/^\/clubs\/([^/]+)\/migrate$/);
      if (method === 'POST' && clubMigrateMatch) {
        if (!ctx.hasApprovedCapability('core:storage-nodes-manage') || !ctx.coreAdmin?.storageNodes) {
          return {
            status: 403,
            body: {
              fehler:
                'Capability "core:storage-nodes-manage" muss im Notfall-Admin freigegeben werden.',
              code: 'CAPABILITY_REQUIRED',
            },
          };
        }
        const clubId = decodeURIComponent(clubMigrateMatch[1]);
        const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
          string,
          unknown
        >;
        const result = await migrateClubBetweenNodes({
          clubId,
          targetNodeId: String(body.targetNodeId ?? ''),
          cleanupDelayMinutes: parseOptionalInt(body.cleanupDelayMinutes, 60),
          db: ctx.db,
          providerManager,
          coreAdmin: ctx.coreAdmin,
        });
        return { status: 200, body: result };
      }

      // ---- Job-Historie ----
      if (method === 'GET' && path === '/jobs') {
        const limit = parseOptionalInt(req.query?.limit, 20);
        const jobs = await listRecentJobRuns(ctx.db, limit);
        return { status: 200, body: { jobs } };
      }

      return {
        status: 404,
        body: { fehler: `Unbekannter Endpunkt: ${method} ${path}`, code: 'NOT_FOUND' },
      };
    } catch (err) {
      return errorResponse(err);
    }
  };

  return {
    manifest,
    migrations: [
      {
        name: '001_storage_s3_schema.sql',
        sql: sql001,
      },
      {
        name: '002_storage_quota_policies.sql',
        sql: sql002,
      },
    ],
    storageProvider,
    storageDriver,
    handleRequest,
    providerManager,
  };
}

export const backendPlugin: SidelineBackendPlugin = createStorageS3BackendPlugin();

export default backendPlugin;
