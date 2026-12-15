import type {
  PluginBackendAnfrage,
  PluginBackendAntwort,
  PluginBackendKontext,
  PrivilegiertePluginPermission,
  SidelineBackendPlugin,
  StorageDriverAdapter,
} from '@sidelineos/plugin-sdk';
import sql001 from '../migrations/001_storage_s3_schema.sql';
import sql002 from '../migrations/002_storage_quota_policies.sql';
import sql003 from '../migrations/003_storage_s3_byo_owner_scope.sql';
import sql004 from '../migrations/004_storage_s3_space_owner_scope.sql';
import { manifest } from './manifest';
import { detectEncryptionKeySource, type CryptoEnv } from './services/crypto';
import { createS3StorageDriver } from './services/s3Driver';
import {
  S3StorageProviderManager,
  type StorageProviderManagerOptions,
} from './services/s3Provider';
import {
  createStorageNode,
  deleteStorageNode,
  listCleanupQueue,
  listStorageNodes,
  processCleanupQueue,
  removeCleanupQueueEntry,
  setDefaultStorageNode,
  updateStorageNode,
} from './services/storageOperations';
import { StorageValidationError, validateNodeId } from './services/validation';
import type { PluginStatusDTO } from './types/storage';

const REQUIRED_PRIVILEGED_CAPS: readonly PrivilegiertePluginPermission[] = ['storage:driver'];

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
  const message = err instanceof Error ? err.message : 'Unerwarteter Fehler im S3-Storage-Driver.';
  return {
    status: 500,
    body: { fehler: message, code: 'STORAGE_S3_ERROR' },
  };
}

/**
 * Factory für das `storage-s3` Storage-Driver-Backend-Plugin (`v0.3.0`).
 * Exportiert `storageDriver: StorageDriverAdapter` (`driverId: 's3'`, `supportsSelfService: true`)
 * und stellt die System-S3-Node-Administration, eine Nur-Lese-Übersicht über BYO-Nodes
 * sowie einen Drain-Endpunkt für etwaige Legacy-Einträge in `plugin_storage_s3.cleanup_queue` bereit.
 */
export function createStorageS3BackendPlugin(
  options: StorageProviderManagerOptions = {}
): SidelineBackendPlugin & {
  providerManager: S3StorageProviderManager;
  storageDriver: StorageDriverAdapter;
} {
  const env = (options.env ?? process.env) as CryptoEnv & Record<string, string | undefined>;
  const providerManager = new S3StorageProviderManager({ ...options, env });
  let lastBoundDb: PluginBackendKontext['db'] | null = null;
  const storageDriver = createS3StorageDriver(providerManager, () => lastBoundDb);

  const handleRequest = async (
    req: PluginBackendAnfrage,
    ctx: PluginBackendKontext
  ): Promise<PluginBackendAntwort> => {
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
      // ---- Status & Driver-Capability-Diagnose ----
      if (method === 'GET' && (path === '/' || path === '/status')) {
        const [allNodes, queue] = await Promise.all([
          listStorageNodes(ctx.db, env),
          listCleanupQueue(ctx.db, 500),
        ]);
        const systemNodes = allNodes.filter((n) => n.ownerScope === 'system');
        const byoNodes = allNodes.filter((n) => n.ownerScope !== 'system');
        const capabilities: Partial<Record<PrivilegiertePluginPermission, boolean>> = {};
        for (const cap of REQUIRED_PRIVILEGED_CAPS) {
          capabilities[cap] = ctx.hasApprovedCapability(cap);
        }
        const status: PluginStatusDTO = {
          pluginId: manifest.id,
          version: manifest.version,
          driverId: storageDriver.driverId,
          driverLabel: storageDriver.label,
          driverCapabilities: storageDriver.capabilities,
          supportsSelfService: Boolean(storageDriver.supportsSelfService),
          encryptionKeySource: detectEncryptionKeySource(env),
          capabilities,
          nodeCounts: {
            total: systemNodes.length,
            active: systemNodes.filter((n) => n.status === 'ACTIVE').length,
            draining: systemNodes.filter((n) => n.status === 'DRAINING').length,
            readonly: systemNodes.filter((n) => n.status === 'READONLY').length,
            byoTotal: byoNodes.length,
            byoSpace: byoNodes.filter((n) => n.ownerScope.startsWith('space:')).length,
            byoUser: byoNodes.filter((n) => n.ownerScope.startsWith('user:')).length,
          },
          defaultNodeId: systemNodes.find((n) => n.isDefault)?.nodeId ?? null,
          pendingCleanupCount: queue.length,
          dueCleanupCount: queue.filter((q) => q.isDue).length,
          envFallbackConfigured: providerManager.hasEnvFallbackConfigured(),
        };
        return { status: 200, body: status };
      }

      // ---- S3-Storage-Nodes CRUD & Health-Check ----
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

      // ---- Legacy-Cleanup-Queue Drain (v1.x-Altbestand) ----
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
      {
        name: '003_storage_s3_byo_owner_scope.sql',
        sql: sql003,
      },
      {
        name: '004_storage_s3_space_owner_scope.sql',
        sql: sql004,
      },
    ],
    storageDriver,
    handleRequest,
    providerManager,
  };
}

export const backendPlugin: SidelineBackendPlugin = createStorageS3BackendPlugin();

export default backendPlugin;
