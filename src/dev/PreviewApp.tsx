import { useCallback, useMemo, useRef, useState } from 'react';
import type {
  BenutzerKonto,
  ClubSpeicherStatus,
  PrivilegiertePluginPermission,
  UnterstuetzteSprache,
} from '@sidelineos/plugin-sdk';
import { HardDrive, Layers } from 'lucide-react';
import plugin from '../client';
import type {
  CleanupQueueEntryDTO,
  ClubStorageOverviewDTO,
  StorageJobRunDTO,
  StorageNodePublicDTO,
  StorageNodeUpsertInput,
} from '../types/storage';

const GIB = 1024 * 1024 * 1024;
const MIB = 1024 * 1024;

interface PreviewObject {
  key: string;
  size: number;
  etag: string;
}

interface PreviewStore {
  nodes: StorageNodePublicDTO[];
  clubs: ClubStorageOverviewDTO[];
  objectsByNode: Record<string, PreviewObject[]>;
  cleanupQueue: CleanupQueueEntryDTO[];
  jobs: StorageJobRunDTO[];
  defaultQuotaBytes: number;
  defaultSoftLimitPercent: number;
  explicitUnlimitedClubIds: string[];
  nextId: number;
}

function computeStorageStatus(params: {
  nodeId: string;
  quotaBytes: number | null;
  usedBytes: number;
  softLimitPercent: number;
}): ClubSpeicherStatus {
  const usedBytes = Math.max(0, Math.floor(params.usedBytes));
  const quotaBytes =
    params.quotaBytes !== null && params.quotaBytes > 0 ? Math.floor(params.quotaBytes) : null;
  const softLimitPercent = Math.max(50, Math.min(99, Math.floor(params.softLimitPercent || 90)));

  if (quotaBytes === null) {
    return {
      nodeId: params.nodeId,
      quotaBytes: null,
      usedBytes,
      softLimitPercent,
      auslastungProzent: null,
      softLimitErreicht: false,
      hardLimitErreicht: false,
    };
  }

  const pct = Math.min(100, Math.round((usedBytes / quotaBytes) * 1000) / 10);
  return {
    nodeId: params.nodeId,
    quotaBytes,
    usedBytes,
    softLimitPercent,
    auslastungProzent: pct,
    softLimitErreicht: pct >= softLimitPercent,
    hardLimitErreicht: usedBytes >= quotaBytes,
  };
}

function maskKeyPreview(key: string): string {
  const t = key.trim();
  if (t.length <= 4) return '••••';
  if (t.length <= 8) return `${t.slice(0, 2)}••••`;
  return `${t.slice(0, 4)}••••${t.slice(-2)}`;
}

function createInitialPreviewStore(): PreviewStore {
  const now = Date.now();

  const initialNodes: StorageNodePublicDTO[] = [
    {
      nodeId: 'garage-eu-1',
      label: 'Garage EU Primary (Frankfurt)',
      endpoint: 'https://s3.garage-eu1.sideline.internal',
      region: 'garage',
      bucket: 'sidelineos-eu-primary',
      accessKeyMasked: 'GK9f••••a2',
      hasSecretKey: true,
      forcePathStyle: true,
      isDefault: true,
      status: 'ACTIVE',
      createdAt: new Date(now - 20 * 86_400_000).toISOString(),
    },
    {
      nodeId: 'r2-archive',
      label: 'Cloudflare R2 Cold Archive',
      endpoint: 'https://8a41f90c2b1e.r2.cloudflarestorage.com',
      region: 'auto',
      bucket: 'sidelineos-r2-archive',
      accessKeyMasked: '7c3e••••91',
      hasSecretKey: true,
      forcePathStyle: true,
      isDefault: false,
      status: 'ACTIVE',
      createdAt: new Date(now - 12 * 86_400_000).toISOString(),
    },
    {
      nodeId: 'minio-legacy',
      label: 'MinIO Legacy Rack B',
      endpoint: 'https://minio-b.sideline.internal:9000',
      region: 'eu-central-1',
      bucket: 'sidelineos-legacy',
      accessKeyMasked: 'MINI••••04',
      hasSecretKey: true,
      forcePathStyle: true,
      isDefault: false,
      status: 'DRAINING',
      createdAt: new Date(now - 90 * 86_400_000).toISOString(),
    },
  ];

  const objectsByNode: Record<string, PreviewObject[]> = {
    'garage-eu-1': [
      { key: 'clubs/club-eagles/teams/seniors/video/game-week04-sideline.mp4', size: Math.round(18.4 * GIB), etag: 'a1b2c3d4e501' },
      { key: 'clubs/club-eagles/teams/seniors/video/game-week05-endzone.mp4', size: Math.round(14.1 * GIB), etag: 'a1b2c3d4e502' },
      { key: 'clubs/club-eagles/teams/u19/video/scrimmage-oct.mp4', size: Math.round(9.7 * GIB), etag: 'a1b2c3d4e503' },
      { key: 'clubs/club-panthers/teams/first/video/playoffs-cutup.mp4', size: Math.round(47.2 * GIB), etag: 'b2c3d4e5f601' },
      { key: 'clubs/club-panthers/teams/first/playbook/offense-2026.pdf', size: Math.round(420 * MIB), etag: 'b2c3d4e5f602' },
    ],
    'minio-legacy': [
      { key: 'clubs/club-falcons/teams/herren/video/season-2025-full.mp4', size: Math.round(50.3 * GIB), etag: 'c3d4e5f60701' },
    ],
    'r2-archive': [
      { key: 'clubs/club-wolves/teams/seniors/video/archive-2024.mp4', size: Math.round(62.8 * GIB), etag: 'd4e5f6070801' },
    ],
  };

  const clubs: ClubStorageOverviewDTO[] = [
    {
      id: 'club-eagles',
      slug: 'munich-eagles',
      name: 'Munich Eagles e.V.',
      speicher: computeStorageStatus({
        nodeId: 'garage-eu-1',
        quotaBytes: 100 * GIB,
        usedBytes: Math.round(41.6 * GIB),
        softLimitPercent: 90,
      }),
    },
    {
      id: 'club-panthers',
      slug: 'hamburg-panthers',
      name: 'Hamburg Panthers',
      speicher: computeStorageStatus({
        nodeId: 'garage-eu-1',
        quotaBytes: 50 * GIB,
        usedBytes: Math.round(47.6 * GIB),
        softLimitPercent: 90,
      }),
    },
    {
      id: 'club-falcons',
      slug: 'cologne-falcons',
      name: 'Cologne Falcons',
      speicher: computeStorageStatus({
        nodeId: 'minio-legacy',
        quotaBytes: 50 * GIB,
        usedBytes: Math.round(50.3 * GIB),
        softLimitPercent: 90,
      }),
    },
    {
      id: 'club-wolves',
      slug: 'berlin-wolves',
      name: 'Berlin Wolves Academy',
      speicher: computeStorageStatus({
        nodeId: 'r2-archive',
        quotaBytes: null,
        usedBytes: Math.round(62.8 * GIB),
        softLimitPercent: 90,
      }),
    },
    {
      id: 'club-sharks',
      slug: 'stuttgart-sharks',
      name: 'Stuttgart Sharks e.V.',
      speicher: computeStorageStatus({
        nodeId: 'garage-eu-1',
        quotaBytes: null,
        usedBytes: Math.round(3.2 * GIB),
        softLimitPercent: 90,
      }),
    },
  ];

  const cleanupQueue: CleanupQueueEntryDTO[] = [
    {
      id: '104',
      nodeId: 'minio-legacy',
      objectKey: 'clubs/club-eagles/teams/seniors/video/tmp-transcode-019.mp4',
      attempts: 2,
      lastError: '503 SlowDown: Please reduce your request rate.',
      nextRetryAt: new Date(now - 120_000).toISOString(),
      createdAt: new Date(now - 3_600_000).toISOString(),
      isDue: true,
    },
    {
      id: '105',
      nodeId: 'minio-legacy',
      objectKey: 'clubs/club-wolves/teams/seniors/video/archive-2024.mp4',
      attempts: 0,
      lastError: 'Migriert nach r2-archive (Club club-wolves)',
      nextRetryAt: new Date(now + 42 * 60_000).toISOString(),
      createdAt: new Date(now - 18 * 60_000).toISOString(),
      isDue: false,
    },
  ];

  const jobs: StorageJobRunDTO[] = [
    {
      id: '12',
      jobType: 'MIGRATE',
      clubId: 'club-wolves',
      sourceNodeId: 'minio-legacy',
      targetNodeId: 'r2-archive',
      status: 'SUCCEEDED',
      objectsProcessed: 1,
      bytesProcessed: Math.round(62.8 * GIB),
      summary:
        '1 Objekt verifiziert von minio-legacy nach r2-archive migriert; Cleanup in 60 Min.',
      createdAt: new Date(now - 18 * 60_000).toISOString(),
    },
    {
      id: '11',
      jobType: 'RECONCILE',
      clubId: 'club-panthers',
      sourceNodeId: 'garage-eu-1',
      targetNodeId: null,
      status: 'SUCCEEDED',
      objectsProcessed: 2,
      bytesProcessed: Math.round(47.6 * GIB),
      summary: '2 Objekte unter clubs/club-panthers/ gezählt (Delta +128 MiB).',
      createdAt: new Date(now - 4 * 3_600_000).toISOString(),
    },
  ];

  return {
    nodes: initialNodes,
    clubs,
    objectsByNode,
    cleanupQueue,
    jobs,
    defaultQuotaBytes: 25 * GIB,
    defaultSoftLimitPercent: 90,
    explicitUnlimitedClubIds: ['club-wolves'],
    nextId: 200,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const DEMO_SYSADMIN: BenutzerKonto = {
  uuid: 'usr-sysadmin-preview',
  benutzername: 'sysadmin',
  vollerName: 'System-Administrator',
  email: 'admin@sideline.local',
  istSysadmin: true,
  preferredLocale: 'de',
  metadata: {},
  erstelltAm: '2026-01-01T00:00:00.000Z',
};

export function PreviewApp() {
  const [activePanelId, setActivePanelId] = useState<'storage-nodes' | 'storage-quotas'>(
    'storage-nodes'
  );
  const [locale, setLocale] = useState<UnterstuetzteSprache>('de');
  const storeRef = useRef<PreviewStore>(createInitialPreviewStore());

  const apiFetch = useCallback(async (subPath: string, init?: RequestInit): Promise<Response> => {
    const store = storeRef.current;
    const method = (init?.method ?? 'GET').toUpperCase();
    const [rawPath] = subPath.split('?');
    const path = rawPath.replace(/\/+$/, '') || '/';
    const body =
      typeof init?.body === 'string' && init.body
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : {};

    // Status
    if (method === 'GET' && (path === '/' || path === '/status')) {
      const capabilities: Record<PrivilegiertePluginPermission, boolean> = {
        'storage:provider': true,
        'core:storage-quota-manage': true,
        'core:storage-nodes-manage': true,
        'core:org-manage': false,
        'core:users-manage': false,
        'core:plugins-manage': false,
        'dev:git-install': false,
      };
      return jsonResponse({
        pluginId: plugin.manifest.id,
        version: plugin.manifest.version,
        providerId: 'storage-s3',
        encryptionKeySource: 'SESSION_SECRET',
        capabilities,
        nodeCounts: {
          total: store.nodes.length,
          active: store.nodes.filter((n) => n.status === 'ACTIVE').length,
          draining: store.nodes.filter((n) => n.status === 'DRAINING').length,
          readonly: store.nodes.filter((n) => n.status === 'READONLY').length,
        },
        defaultNodeId: store.nodes.find((n) => n.isDefault)?.nodeId ?? null,
        pendingCleanupCount: store.cleanupQueue.length,
        dueCleanupCount: store.cleanupQueue.filter(
          (e) => new Date(e.nextRetryAt).getTime() <= Date.now()
        ).length,
        envFallbackConfigured: false,
      });
    }

    // Nodes list
    if (method === 'GET' && path === '/nodes') {
      return jsonResponse({ nodes: [...store.nodes] });
    }

    // Create node
    if (method === 'POST' && path === '/nodes') {
      const input = body as unknown as StorageNodeUpsertInput;
      const nodeId = String(input.nodeId ?? '').trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/.test(nodeId)) {
        return jsonResponse({ fehler: 'Ungültige nodeId (z. B. garage-eu-2).' }, 400);
      }
      if (store.nodes.some((n) => n.nodeId === nodeId)) {
        return jsonResponse({ fehler: `Node "${nodeId}" existiert bereits.` }, 409);
      }
      const isDefault = Boolean(input.isDefault) || store.nodes.length === 0;
      if (isDefault) {
        store.nodes = store.nodes.map((n) => ({ ...n, isDefault: false }));
      }
      const created: StorageNodePublicDTO = {
        nodeId,
        label: String(input.label ?? nodeId),
        endpoint: String(input.endpoint ?? ''),
        region: String(input.region ?? 'auto'),
        bucket: String(input.bucket ?? ''),
        accessKeyMasked: maskKeyPreview(String(input.accessKey ?? '')),
        hasSecretKey: true,
        forcePathStyle: input.forcePathStyle !== false,
        isDefault,
        status: input.status ?? 'ACTIVE',
        createdAt: new Date().toISOString(),
      };
      store.nodes = [...store.nodes, created];
      store.objectsByNode[nodeId] = [];
      return jsonResponse({ node: created }, 201);
    }

    // Node health check
    const healthMatch = path.match(/^\/nodes\/([^/]+)\/health$/);
    if (method === 'POST' && healthMatch) {
      const nodeId = decodeURIComponent(healthMatch[1]);
      const node = store.nodes.find((n) => n.nodeId === nodeId);
      if (!node) return jsonResponse({ fehler: 'Node nicht gefunden.' }, 404);
      const latencyMs = node.nodeId.includes('r2') ? 38 : node.nodeId.includes('minio') ? 14 : 19;
      return jsonResponse({
        nodeId: node.nodeId,
        ok: true,
        nachricht: `Bucket "${node.bucket}" auf Node "${node.nodeId}" erreichbar (${latencyMs} ms).`,
        latencyMs,
        checkedAt: new Date().toISOString(),
      });
    }

    // Node set default
    const defaultMatch = path.match(/^\/nodes\/([^/]+)\/default$/);
    if (method === 'POST' && defaultMatch) {
      const nodeId = decodeURIComponent(defaultMatch[1]);
      const target = store.nodes.find((n) => n.nodeId === nodeId);
      if (!target) return jsonResponse({ fehler: 'Node nicht gefunden.' }, 404);
      if (target.status !== 'ACTIVE') {
        return jsonResponse(
          { fehler: 'Nur ein ACTIVE-Node kann als Standard gesetzt werden.' },
          409
        );
      }
      store.nodes = store.nodes.map((n) => ({ ...n, isDefault: n.nodeId === nodeId }));
      return jsonResponse({ node: store.nodes.find((n) => n.nodeId === nodeId) });
    }

    // Update / Delete node
    const nodeMatch = path.match(/^\/nodes\/([^/]+)$/);
    if (nodeMatch) {
      const nodeId = decodeURIComponent(nodeMatch[1]);
      const existing = store.nodes.find((n) => n.nodeId === nodeId);
      if (!existing) return jsonResponse({ fehler: 'Node nicht gefunden.' }, 404);

      if (method === 'PUT' || method === 'PATCH') {
        const input = body as unknown as StorageNodeUpsertInput;
        if (input.isDefault) {
          store.nodes = store.nodes.map((n) => ({ ...n, isDefault: false }));
        }
        const updated: StorageNodePublicDTO = {
          ...existing,
          label: String(input.label ?? existing.label),
          endpoint: String(input.endpoint ?? existing.endpoint),
          region: String(input.region ?? existing.region),
          bucket: String(input.bucket ?? existing.bucket),
          accessKeyMasked: input.accessKey
            ? maskKeyPreview(input.accessKey)
            : existing.accessKeyMasked,
          forcePathStyle:
            typeof input.forcePathStyle === 'boolean'
              ? input.forcePathStyle
              : existing.forcePathStyle,
          isDefault:
            typeof input.isDefault === 'boolean' ? input.isDefault : existing.isDefault,
          status: input.status ?? existing.status,
        };
        store.nodes = store.nodes.map((n) => (n.nodeId === nodeId ? updated : n));
        return jsonResponse({ node: updated });
      }

      if (method === 'DELETE') {
        if (existing.isDefault && store.nodes.length > 1) {
          return jsonResponse(
            {
              fehler:
                'Der aktive Standard-Node kann erst gelöscht werden, wenn ein anderer Node als Standard gesetzt wurde.',
            },
            409
          );
        }
        store.nodes = store.nodes.filter((n) => n.nodeId !== nodeId);
        return jsonResponse({ deleted: true, nodeId });
      }
    }

    // Cleanup queue
    if (method === 'GET' && path === '/cleanup-queue') {
      const nowMs = Date.now();
      return jsonResponse({
        entries: store.cleanupQueue.map((e) => ({
          ...e,
          isDue: new Date(e.nextRetryAt).getTime() <= nowMs,
        })),
      });
    }

    if (method === 'POST' && path === '/cleanup-queue/process') {
      const nowMs = Date.now();
      const due = store.cleanupQueue.filter(
        (e) => body.includeScheduled === true || new Date(e.nextRetryAt).getTime() <= nowMs
      );
      const dueIds = new Set(due.map((e) => e.id));
      store.cleanupQueue = store.cleanupQueue.filter((e) => !dueIds.has(e.id));
      if (due.length > 0) {
        store.jobs = [
          {
            id: String(store.nextId++),
            jobType: 'CLEANUP',
            clubId: null,
            sourceNodeId: null,
            targetNodeId: null,
            status: 'SUCCEEDED',
            objectsProcessed: due.length,
            bytesProcessed: 0,
            summary: `${due.length} gelöscht, 0 fehlgeschlagen, ${store.cleanupQueue.length} verbleibend.`,
            createdAt: new Date().toISOString(),
          },
          ...store.jobs,
        ];
      }
      return jsonResponse({
        processed: due.length,
        deleted: due.length,
        failed: 0,
        remaining: store.cleanupQueue.length,
        errors: [],
      });
    }

    const cleanupDelMatch = path.match(/^\/cleanup-queue\/([^/]+)$/);
    if (method === 'DELETE' && cleanupDelMatch) {
      const id = decodeURIComponent(cleanupDelMatch[1]);
      store.cleanupQueue = store.cleanupQueue.filter((e) => e.id !== id);
      return jsonResponse({ removed: true });
    }

    // Clubs storage (Preview shortcut)
    if (method === 'GET' && path === '/clubs') {
      return jsonResponse({ clubs: [...store.clubs] });
    }

    // Globale Standard-Quota-Policy (Issue #1)
    if (method === 'GET' && path === '/quota-policy') {
      return jsonResponse({
        defaultQuotaBytes: store.defaultQuotaBytes,
        defaultSoftLimitPercent: store.defaultSoftLimitPercent,
        explicitUnlimitedClubIds: [...store.explicitUnlimitedClubIds],
        updatedAt: new Date().toISOString(),
      });
    }

    if (method === 'PUT' && path === '/quota-policy') {
      const nextBytes = Number(body.defaultQuotaBytes);
      if (!Number.isFinite(nextBytes) || nextBytes <= 0) {
        return jsonResponse({ fehler: 'Standard-Quota muss größer als 0 sein.' }, 400);
      }
      store.defaultQuotaBytes = Math.floor(nextBytes);
      store.defaultSoftLimitPercent = Math.max(
        50,
        Math.min(99, Math.floor(Number(body.defaultSoftLimitPercent ?? 90)))
      );
      return jsonResponse({
        defaultQuotaBytes: store.defaultQuotaBytes,
        defaultSoftLimitPercent: store.defaultSoftLimitPercent,
        explicitUnlimitedClubIds: [...store.explicitUnlimitedClubIds],
        updatedAt: new Date().toISOString(),
      });
    }

    if (method === 'POST' && path === '/quota-policy/apply-defaults') {
      const ids = Array.isArray(body.clubIds) ? body.clubIds.map(String) : [];
      const explicitSet = new Set(store.explicitUnlimitedClubIds);
      const appliedClubIds: string[] = [];
      let skippedCount = 0;

      for (const id of ids) {
        const club = store.clubs.find((c) => c.id === id);
        if (!club || (club.speicher.quotaBytes !== null && body.force !== true) || (explicitSet.has(id) && body.force !== true)) {
          skippedCount += 1;
          continue;
        }
        club.speicher = computeStorageStatus({
          nodeId: club.speicher.nodeId,
          quotaBytes: store.defaultQuotaBytes,
          usedBytes: club.speicher.usedBytes,
          softLimitPercent: store.defaultSoftLimitPercent,
        });
        store.explicitUnlimitedClubIds = store.explicitUnlimitedClubIds.filter((x) => x !== id);
        appliedClubIds.push(id);
      }
      return jsonResponse({
        appliedCount: appliedClubIds.length,
        skippedCount,
        defaultQuotaBytes: store.defaultQuotaBytes,
        defaultSoftLimitPercent: store.defaultSoftLimitPercent,
        appliedClubIds,
      });
    }

    // Update Club Quota
    const quotaMatch = path.match(/^\/clubs\/([^/]+)\/quota$/);
    if (method === 'PUT' && quotaMatch) {
      const clubId = decodeURIComponent(quotaMatch[1]);
      const club = store.clubs.find((c) => c.id === clubId);
      if (!club) return jsonResponse({ fehler: 'Verein nicht gefunden.' }, 404);
      const quotaBytes =
        body.quotaBytes === null || body.quotaBytes === undefined ? null : Number(body.quotaBytes);
      const softLimitPercent = Number(body.softLimitPercent ?? club.speicher.softLimitPercent);
      const explicitUnlimited = quotaBytes === null && body.explicitUnlimited !== false;
      const nextSpeicher = computeStorageStatus({
        nodeId: club.speicher.nodeId,
        quotaBytes,
        usedBytes: club.speicher.usedBytes,
        softLimitPercent,
      });
      club.speicher = nextSpeicher;
      store.explicitUnlimitedClubIds = explicitUnlimited
        ? Array.from(new Set([...store.explicitUnlimitedClubIds, clubId]))
        : store.explicitUnlimitedClubIds.filter((x) => x !== clubId);
      return jsonResponse({ clubId, speicher: nextSpeicher, explicitUnlimited });
    }

    // Reconcile Club Usage
    const reconcileMatch = path.match(/^\/clubs\/([^/]+)\/reconcile$/);
    if (method === 'POST' && reconcileMatch) {
      const clubId = decodeURIComponent(reconcileMatch[1]);
      const club = store.clubs.find((c) => c.id === clubId);
      if (!club) return jsonResponse({ fehler: 'Verein nicht gefunden.' }, 404);
      const prefix = `clubs/${clubId}/`;
      const nodeObjects = (store.objectsByNode[club.speicher.nodeId] ?? []).filter((o) =>
        o.key.startsWith(prefix)
      );
      const exactUsedBytes = nodeObjects.reduce((sum, o) => sum + o.size, 0);
      const previousUsedBytes = club.speicher.usedBytes;
      const deltaBytes = exactUsedBytes - previousUsedBytes;
      club.speicher = computeStorageStatus({
        nodeId: club.speicher.nodeId,
        quotaBytes: club.speicher.quotaBytes,
        usedBytes: exactUsedBytes,
        softLimitPercent: club.speicher.softLimitPercent,
      });
      store.jobs = [
        {
          id: String(store.nextId++),
          jobType: 'RECONCILE',
          clubId,
          sourceNodeId: club.speicher.nodeId,
          targetNodeId: null,
          status: 'SUCCEEDED',
          objectsProcessed: nodeObjects.length,
          bytesProcessed: exactUsedBytes,
          summary: `${nodeObjects.length} Objekte unter ${prefix} gezählt (Delta ${deltaBytes >= 0 ? '+' : ''}${deltaBytes} Bytes).`,
          createdAt: new Date().toISOString(),
        },
        ...store.jobs,
      ];
      return jsonResponse({
        clubId,
        nodeId: club.speicher.nodeId,
        prefix,
        objectCount: nodeObjects.length,
        exactUsedBytes,
        previousUsedBytes,
        deltaBytes,
        speicher: club.speicher,
        finishedAt: new Date().toISOString(),
      });
    }

    // Migrate Club Node
    const migrateMatch = path.match(/^\/clubs\/([^/]+)\/migrate$/);
    if (method === 'POST' && migrateMatch) {
      const clubId = decodeURIComponent(migrateMatch[1]);
      const club = store.clubs.find((c) => c.id === clubId);
      if (!club) return jsonResponse({ fehler: 'Verein nicht gefunden.' }, 404);
      const targetNodeId = String(body.targetNodeId ?? '').trim();
      const targetNode = store.nodes.find((n) => n.nodeId === targetNodeId);
      if (!targetNode || targetNode.status !== 'ACTIVE') {
        return jsonResponse({ fehler: 'Ziel-Node muss aktiv sein.' }, 409);
      }
      const sourceNodeId = club.speicher.nodeId;
      if (sourceNodeId === targetNodeId) {
        return jsonResponse({ fehler: 'Verein nutzt diesen Node bereits.' }, 409);
      }
      const cleanupDelayMinutes = Math.max(0, Number(body.cleanupDelayMinutes ?? 60));
      const prefix = `clubs/${clubId}/`;
      const sourceObjs = (store.objectsByNode[sourceNodeId] ?? []).filter((o) =>
        o.key.startsWith(prefix)
      );
      store.objectsByNode[targetNodeId] = [
        ...(store.objectsByNode[targetNodeId] ?? []).filter((o) => !o.key.startsWith(prefix)),
        ...sourceObjs.map((o) => ({ ...o })),
      ];
      const totalBytesCopied = sourceObjs.reduce((sum, o) => sum + o.size, 0);
      club.speicher = computeStorageStatus({
        nodeId: targetNodeId,
        quotaBytes: club.speicher.quotaBytes,
        usedBytes: totalBytesCopied,
        softLimitPercent: club.speicher.softLimitPercent,
      });

      const nextRetryAt = new Date(Date.now() + cleanupDelayMinutes * 60_000).toISOString();
      for (const obj of sourceObjs) {
        store.cleanupQueue.push({
          id: String(store.nextId++),
          nodeId: sourceNodeId,
          objectKey: obj.key,
          attempts: 0,
          lastError: `Migriert nach ${targetNodeId} (Club ${clubId})`,
          nextRetryAt,
          createdAt: new Date().toISOString(),
          isDue: cleanupDelayMinutes === 0,
        });
      }

      store.jobs = [
        {
          id: String(store.nextId++),
          jobType: 'MIGRATE',
          clubId,
          sourceNodeId,
          targetNodeId,
          status: 'SUCCEEDED',
          objectsProcessed: sourceObjs.length,
          bytesProcessed: totalBytesCopied,
          summary: `${sourceObjs.length} Objekte verifiziert von ${sourceNodeId} nach ${targetNodeId} migriert; Cleanup in ${cleanupDelayMinutes} Min.`,
          createdAt: new Date().toISOString(),
        },
        ...store.jobs,
      ];

      return jsonResponse({
        clubId,
        sourceNodeId,
        targetNodeId,
        prefix,
        objectsCopied: sourceObjs.length,
        objectsVerified: sourceObjs.length,
        totalBytesCopied,
        queuedForCleanup: sourceObjs.length,
        cleanupDelayMinutes,
        speicher: club.speicher,
        finishedAt: new Date().toISOString(),
      });
    }

    // Job runs
    if (method === 'GET' && path === '/jobs') {
      return jsonResponse({ jobs: [...store.jobs] });
    }

    return jsonResponse({ fehler: `Route nicht gefunden: ${method} ${path}` }, 404);
  }, []);

  const SettingsPanel = plugin.SettingsPanel;
  const panels = useMemo(
    () => plugin.manifest.navigation.settingsPanels ?? [],
    []
  );

  return (
    <div className="min-h-screen bg-sl-canvas text-sl-primary flex flex-col">
      {/* Top Bar — 3-Zone Contract */}
      <header className="flex items-center justify-between gap-8 border-b border-sl-border bg-sl-topbar px-6 py-3.5">
        <span className="font-display text-base font-bold tracking-tight text-sl-heading whitespace-nowrap shrink-0">
          SidelineOS
        </span>

        <nav className="flex items-center gap-6 text-xs font-medium text-sl-muted">
          <button
            type="button"
            onClick={() => setActivePanelId('storage-nodes')}
            className={`transition-colors whitespace-nowrap shrink-0 ${
              activePanelId === 'storage-nodes'
                ? 'text-sl-heading'
                : 'hover:text-sl-primary'
            }`}
          >
            Storage-Nodes (S3)
          </button>
          <button
            type="button"
            onClick={() => setActivePanelId('storage-quotas')}
            className={`transition-colors whitespace-nowrap shrink-0 ${
              activePanelId === 'storage-quotas'
                ? 'text-sl-heading'
                : 'hover:text-sl-primary'
            }`}
          >
            Speicher-Quotas
          </button>
        </nav>

        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={() => setLocale((prev) => (prev === 'de' ? 'en' : 'de'))}
            className="rounded-md border border-sl-border bg-sl-surface px-3 py-1.5 font-mono text-xs font-medium text-sl-primary transition-colors hover:bg-sl-elevated whitespace-nowrap shrink-0"
          >
            {locale === 'de' ? 'DE / EN' : 'EN / DE'}
          </button>
        </div>
      </header>

      {/* Workspace Canvas: SidelineOS System Admin Sidebar + Main Viewport */}
      <div className="flex flex-1 flex-col md:flex-row">
        <aside className="w-full border-b border-sl-border bg-sl-topbar/60 p-4 md:w-64 md:shrink-0 md:border-b-0 md:border-r">
          <div className="space-y-6">
            <div>
              <div className="px-2.5 text-xs font-semibold text-sl-muted">
                Infrastruktur
              </div>
              <div className="mt-2 space-y-1">
                {panels.map((p) => {
                  const active = activePanelId === p.id;
                  const Icon = p.id === 'storage-quotas' ? Layers : HardDrive;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() =>
                        setActivePanelId(
                          p.id === 'storage-quotas' ? 'storage-quotas' : 'storage-nodes'
                        )
                      }
                      className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-xs font-medium transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-sl-elevated text-sl-heading'
                          : 'text-sl-muted hover:bg-sl-surface hover:text-sl-primary'
                      }`}
                    >
                      <Icon
                        className={`h-3.5 w-3.5 shrink-0 ${
                          active ? 'text-sl-accent' : 'text-sl-subtle'
                        }`}
                        aria-hidden="true"
                      />
                      <span className="truncate">{p.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="border-t border-sl-border pt-4 px-2.5 space-y-1.5 text-[11px] text-sl-muted">
              <div className="font-mono text-sl-primary">{plugin.manifest.id}</div>
              <div>
                v{plugin.manifest.version} · SDK {plugin.manifest.sdkVersion}
              </div>
              <div className="text-sl-subtle">
                /admin/system/{activePanelId}
              </div>
            </div>
          </div>
        </aside>

        <main className="flex-1 overflow-x-hidden p-6 lg:p-8">
          {SettingsPanel && (
            <SettingsPanel
              panelId={activePanelId}
              target="system"
              club={null}
              team={null}
              user={DEMO_SYSADMIN}
              locale={locale}
              apiFetch={apiFetch}
              onContextRefresh={async () => {}}
            />
          )}
        </main>
      </div>
    </div>
  );
}
