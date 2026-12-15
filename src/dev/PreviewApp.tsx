import { useCallback, useRef, useState } from 'react';
import type {
  BenutzerKonto,
  PrivilegiertePluginPermission,
  StorageDriverNodeDescriptor,
  UnterstuetzteSprache,
} from '@sidelineos/plugin-sdk';
import { Activity, HardDrive, Terminal } from 'lucide-react';
import plugin from '../client';
import type {
  CleanupQueueEntryDTO,
  StorageNodePublicDTO,
  StorageNodeUpsertInput,
} from '../types/storage';

interface PreviewStore {
  nodes: StorageNodePublicDTO[];
  cleanupQueue: CleanupQueueEntryDTO[];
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
      qualifiedNodeId: 's3:garage-eu-1',
      ownerScope: 'system',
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
      qualifiedNodeId: 's3:r2-archive',
      ownerScope: 'system',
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
      qualifiedNodeId: 's3:minio-legacy',
      ownerScope: 'system',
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
    {
      nodeId: 'byo-a1b2c3d4e5f6',
      qualifiedNodeId: 's3:byo-a1b2c3d4e5f6',
      ownerScope: 'space:space-eagles',
      label: 'Eagles Cloudflare R2 (Hot)',
      endpoint: 'https://eagles-media.r2.cloudflarestorage.com',
      region: 'auto',
      bucket: 'eagles-sideline-media',
      accessKeyMasked: 'EAGL••••7f',
      hasSecretKey: true,
      forcePathStyle: true,
      isDefault: false,
      status: 'ACTIVE',
      createdAt: new Date(now - 4 * 86_400_000).toISOString(),
    },
    {
      nodeId: 'byo-c7d8e9f01234',
      qualifiedNodeId: 's3:byo-c7d8e9f01234',
      ownerScope: 'space:space-eagles',
      label: 'Eagles Hetzner S3 (Archiv)',
      endpoint: 'https://fsn1.your-objectstorage.com',
      region: 'fsn1',
      bucket: 'eagles-cold-archive',
      accessKeyMasked: 'HTZN••••8a',
      hasSecretKey: true,
      forcePathStyle: true,
      isDefault: false,
      status: 'ACTIVE',
      createdAt: new Date(now - 3 * 86_400_000).toISOString(),
    },
    {
      nodeId: 'byo-998877665544',
      qualifiedNodeId: 's3:byo-998877665544',
      ownerScope: 'user:usr-coach-01',
      label: 'Coach Private Hetzner S3',
      endpoint: 'https://fsn1.your-objectstorage.com',
      region: 'fsn1',
      bucket: 'coach-tactics-archive',
      accessKeyMasked: 'HTZN••••19',
      hasSecretKey: true,
      forcePathStyle: true,
      isDefault: false,
      status: 'ACTIVE',
      createdAt: new Date(now - 2 * 86_400_000).toISOString(),
    },
  ];

  // Ein einzelner v1.x-Legacy-Cleanup-Eintrag zum Demonstrieren des Drain-Verhaltens
  const cleanupQueue: CleanupQueueEntryDTO[] = [
    {
      id: '104',
      nodeId: 'minio-legacy',
      objectKey: 'spaces/space-eagles/video/legacy-v1-tmp.mp4',
      attempts: 1,
      lastError: 'Altbestand aus v1.x — bereit zum Leeren',
      nextRetryAt: new Date(now - 120_000).toISOString(),
      createdAt: new Date(now - 3_600_000).toISOString(),
      isDue: true,
    },
  ];

  return {
    nodes: initialNodes,
    cleanupQueue,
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
  const [activeTab, setActiveTab] = useState<'storage-nodes' | 'driver-console'>('storage-nodes');
  const [locale, setLocale] = useState<UnterstuetzteSprache>('de');
  const storeRef = useRef<PreviewStore>(createInitialPreviewStore());
  const [driverOutput, setDriverOutput] = useState<string>('');
  const [selectedProbeNode, setSelectedProbeNode] = useState<string>('s3:garage-eu-1');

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
      const capabilities: Partial<Record<PrivilegiertePluginPermission, boolean>> = {
        'storage:driver': true,
      };
      const systemNodes = store.nodes.filter((n) => n.ownerScope === 'system');
      const byoNodes = store.nodes.filter((n) => n.ownerScope !== 'system');
      return jsonResponse({
        pluginId: plugin.manifest.id,
        version: plugin.manifest.version,
        driverId: 's3',
        driverLabel: 'S3 / R2 / MinIO / Garage',
        driverCapabilities: {
          directPresignedUrls: true,
          multipartUpload: true,
        },
        supportsSelfService: true,
        encryptionKeySource: 'SESSION_SECRET',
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
      const systemCount = store.nodes.filter((n) => n.ownerScope === 'system').length;
      const isDefault = Boolean(input.isDefault) || systemCount === 0;
      if (isDefault) {
        store.nodes = store.nodes.map((n) =>
          n.ownerScope === 'system' ? { ...n, isDefault: false } : n
        );
      }
      const created: StorageNodePublicDTO = {
        nodeId,
        qualifiedNodeId: `s3:${nodeId}`,
        ownerScope: 'system',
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
      if (target.ownerScope !== 'system') {
        return jsonResponse(
          {
            fehler: `BYO-Node "${nodeId}" gehört zu Scope "${target.ownerScope}" und ist hier schreibgeschützt.`,
            code: 'BYO_NODE_MANAGED_BY_OWNER',
          },
          403
        );
      }
      if (target.status !== 'ACTIVE') {
        return jsonResponse(
          { fehler: 'Nur ein ACTIVE-Node kann als Standard gesetzt werden.' },
          409
        );
      }
      store.nodes = store.nodes.map((n) =>
        n.ownerScope === 'system' ? { ...n, isDefault: n.nodeId === nodeId } : n
      );
      return jsonResponse({ node: store.nodes.find((n) => n.nodeId === nodeId) });
    }

    // Update / Delete node
    const nodeMatch = path.match(/^\/nodes\/([^/]+)$/);
    if (nodeMatch) {
      const nodeId = decodeURIComponent(nodeMatch[1]);
      const existing = store.nodes.find((n) => n.nodeId === nodeId);
      if (!existing) return jsonResponse({ fehler: 'Node nicht gefunden.' }, 404);
      if (existing.ownerScope !== 'system') {
        return jsonResponse(
          {
            fehler: `BYO-Node "${nodeId}" gehört zu Scope "${existing.ownerScope}" und ist hier schreibgeschützt.`,
            code: 'BYO_NODE_MANAGED_BY_OWNER',
          },
          403
        );
      }

      if (method === 'PUT' || method === 'PATCH') {
        const input = body as unknown as StorageNodeUpsertInput;
        if (input.isDefault) {
          store.nodes = store.nodes.map((n) =>
            n.ownerScope === 'system' ? { ...n, isDefault: false } : n
          );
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
        const systemCount = store.nodes.filter((n) => n.ownerScope === 'system').length;
        if (existing.isDefault && systemCount > 1) {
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

    // Legacy cleanup queue drain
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

    return jsonResponse({ fehler: `Route nicht gefunden: ${method} ${path}` }, 404);
  }, []);

  const runDriverListNodes = () => {
    const descriptors: StorageDriverNodeDescriptor[] = storeRef.current.nodes.map((n) => ({
      driverId: 's3',
      nodeId: n.nodeId,
      qualifiedNodeId: `s3:${n.nodeId}`,
      label: n.label,
      status: n.status,
      isDefault: n.isDefault,
      ownerScope: n.ownerScope,
      endpoint: n.endpoint,
      region: n.region,
      bucket: n.bucket,
    }));
    setDriverOutput(
      JSON.stringify(
        {
          call: 'storageDriver.listNodes()',
          driverId: 's3',
          supportsSelfService: true,
          capabilities: { directPresignedUrls: true, multipartUpload: true },
          result: descriptors,
        },
        null,
        2
      )
    );
  };

  const runShowConfigSchema = () => {
    setDriverOutput(
      JSON.stringify(
        {
          property: 'storageDriver.configSchema',
          supportsSelfService: true,
          fields: [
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
          ],
        },
        null,
        2
      )
    );
  };

  const runDriverHealthCheck = async () => {
    const bareId = selectedProbeNode.replace(/^s3:/, '');
    const res = await apiFetch(`/nodes/${encodeURIComponent(bareId)}/health`, { method: 'POST' });
    const data = await res.json();
    setDriverOutput(
      JSON.stringify(
        {
          call: `storageDriver.healthCheck("${selectedProbeNode}")`,
          result: {
            ok: Boolean(data.ok),
            nachricht: data.nachricht ?? data.fehler,
            latencyMs: data.latencyMs,
          },
        },
        null,
        2
      )
    );
  };

  const SettingsPanel = plugin.SettingsPanel;

  return (
    <div className="flex min-h-screen flex-col bg-sl-canvas text-sl-primary">
      {/* Top Bar — 3-Zone Contract */}
      <header className="flex items-center justify-between gap-8 border-b border-sl-border bg-sl-topbar px-6 py-3.5">
        <span className="font-display text-base font-bold tracking-tight text-sl-heading whitespace-nowrap shrink-0">
          SidelineOS
        </span>

        <nav className="flex items-center gap-6 text-xs font-medium text-sl-muted">
          <button
            type="button"
            onClick={() => setActiveTab('storage-nodes')}
            className={`transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'storage-nodes' ? 'text-sl-heading' : 'hover:text-sl-primary'
            }`}
          >
            S3-Storage-Nodes
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('driver-console')}
            className={`transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'driver-console' ? 'text-sl-heading' : 'hover:text-sl-primary'
            }`}
          >
            Driver-Testkonsole (s3)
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

      {/* Workspace Canvas */}
      <div className="flex flex-1 flex-col md:flex-row">
        <aside className="w-full border-b border-sl-border bg-sl-topbar/60 p-4 md:w-64 md:shrink-0 md:border-b-0 md:border-r">
          <div className="space-y-6">
            <div>
              <div className="px-2.5 text-xs font-semibold text-sl-muted">Infrastruktur</div>
              <div className="mt-2 space-y-1">
                <button
                  type="button"
                  onClick={() => setActiveTab('storage-nodes')}
                  className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-xs font-medium transition-colors whitespace-nowrap ${
                    activeTab === 'storage-nodes'
                      ? 'bg-sl-elevated text-sl-heading'
                      : 'text-sl-muted hover:bg-sl-surface hover:text-sl-primary'
                  }`}
                >
                  <HardDrive
                    className={`h-3.5 w-3.5 shrink-0 ${
                      activeTab === 'storage-nodes' ? 'text-sl-accent' : 'text-sl-subtle'
                    }`}
                    aria-hidden="true"
                  />
                  <span className="truncate">S3-Storage-Nodes</span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveTab('driver-console')}
                  className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-xs font-medium transition-colors whitespace-nowrap ${
                    activeTab === 'driver-console'
                      ? 'bg-sl-elevated text-sl-heading'
                      : 'text-sl-muted hover:bg-sl-surface hover:text-sl-primary'
                  }`}
                >
                  <Terminal
                    className={`h-3.5 w-3.5 shrink-0 ${
                      activeTab === 'driver-console' ? 'text-sl-accent' : 'text-sl-subtle'
                    }`}
                    aria-hidden="true"
                  />
                  <span className="truncate">Driver-Testkonsole</span>
                </button>
              </div>
            </div>

            <div className="space-y-1.5 border-t border-sl-border px-2.5 pt-4 text-[11px] text-sl-muted">
              <div className="font-mono text-sl-primary">{plugin.manifest.id}</div>
              <div>
                v{plugin.manifest.version} · SDK {plugin.manifest.sdkVersion}
              </div>
              <div className="font-mono text-sl-subtle">storage:driver · driverId=s3</div>
            </div>
          </div>
        </aside>

        <main className="flex-1 overflow-x-hidden p-6 lg:p-8">
          {activeTab === 'storage-nodes' && SettingsPanel ? (
            <SettingsPanel
              panelId="storage-nodes"
              target="system"
              space={null}
              user={DEMO_SYSADMIN}
              locale={locale}
              apiFetch={apiFetch}
              onContextRefresh={async () => {}}
            />
          ) : (
            <div className="w-full max-w-4xl space-y-6">
              <header className="border-b border-sl-border pb-4">
                <h1 className="font-display text-xl font-semibold text-sl-heading">
                  StorageDriverAdapter Live-Testkonsole (`driverId: s3`)
                </h1>
                <p className="mt-1.5 text-sm text-sl-muted">
                  Simuliert die Abfragen, die das Basis-Plugin <span className="font-mono text-sl-primary">SidelineOS-storage</span> über <span className="font-mono text-sl-primary">ctx.coreAdmin.storageDrivers</span> an diesen S3-Driver richtet.
                </p>
              </header>

              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-sl-border bg-sl-surface p-4">
                <button
                  type="button"
                  onClick={runDriverListNodes}
                  className="inline-flex items-center gap-1.5 rounded-md bg-sl-accent px-3.5 py-2 text-xs font-semibold text-sl-accent-contrast transition-colors hover:bg-sl-accent-hover whitespace-nowrap shrink-0"
                >
                  <HardDrive className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>listNodes() ausführen</span>
                </button>

                <button
                  type="button"
                  onClick={runShowConfigSchema}
                  className="inline-flex items-center gap-1.5 rounded-md border border-sl-border bg-sl-elevated/60 px-3.5 py-2 text-xs font-medium text-sl-primary transition-colors hover:bg-sl-elevated whitespace-nowrap shrink-0"
                >
                  <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>BYO configSchema</span>
                </button>

                <div className="flex items-center gap-2">
                  <select
                    value={selectedProbeNode}
                    onChange={(e) => setSelectedProbeNode(e.target.value)}
                    aria-label="Node für Health-Check wählen"
                    className="rounded-md border border-sl-border bg-sl-canvas px-3 py-2 font-mono text-xs text-sl-heading"
                  >
                    {storeRef.current.nodes.map((n) => (
                      <option key={n.nodeId} value={`s3:${n.nodeId}`}>
                        s3:{n.nodeId}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void runDriverHealthCheck()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-sl-border bg-sl-elevated/60 px-3.5 py-2 text-xs font-medium text-sl-primary transition-colors hover:bg-sl-elevated whitespace-nowrap shrink-0"
                  >
                    <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>healthCheck() testen</span>
                  </button>
                </div>
              </div>

              <div className="rounded-lg border border-sl-border bg-sl-surface p-4">
                <div className="mb-2 text-xs font-medium text-sl-muted">Driver-Antwort (JSON)</div>
                <pre className="max-h-96 overflow-auto rounded border border-sl-border bg-sl-canvas p-4 font-mono text-xs leading-relaxed text-sl-primary">
                  {driverOutput || '// Wähle listNodes() oder healthCheck(), um den StorageDriverAdapter zu testen.'}
                </pre>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
