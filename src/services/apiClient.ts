import type { ClubSpeicherStatus } from '@sidelineos/plugin-sdk';
import type {
  ApplyDefaultQuotaResult,
  CleanupProcessResult,
  CleanupQueueEntryDTO,
  ClubStorageOverviewDTO,
  MigrateClubNodeResult,
  NodeHealthCheckResult,
  PluginStatusDTO,
  ReconcileClubUsageResult,
  StorageJobRunDTO,
  StorageNodePublicDTO,
  StorageNodeUpsertInput,
  StorageQuotaPolicyDTO,
} from '../types/storage';

export type ApiFetchFn = (subPfad: string, init?: RequestInit) => Promise<Response>;

export class StorageApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'StorageApiError';
    this.status = status;
    this.code = code;
  }
}

async function parseResponse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = { fehler: text };
    }
  }
  if (!res.ok) {
    const msg =
      typeof data.fehler === 'string'
        ? data.fehler
        : typeof data.error === 'string'
          ? data.error
          : `Anfrage fehlgeschlagen (HTTP ${res.status})`;
    const code = typeof data.code === 'string' ? data.code : undefined;
    throw new StorageApiError(res.status, msg, code);
  }
  return data as T;
}

export function createStorageApiClient(apiFetch: ApiFetchFn) {
  const request = async <T>(subPath: string, init?: RequestInit): Promise<T> => {
    const headers = new Headers(init?.headers ?? {});
    if (init?.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    const res = await apiFetch(subPath, { ...init, headers });
    return parseResponse<T>(res);
  };

  return {
    getStatus: () => request<PluginStatusDTO>('/status'),

    listNodes: async (): Promise<StorageNodePublicDTO[]> => {
      const data = await request<{ nodes: StorageNodePublicDTO[] }>('/nodes');
      return data.nodes ?? [];
    },

    createNode: async (input: StorageNodeUpsertInput): Promise<StorageNodePublicDTO> => {
      const data = await request<{ node: StorageNodePublicDTO }>('/nodes', {
        method: 'POST',
        body: JSON.stringify(input),
      });
      return data.node;
    },

    updateNode: async (
      nodeId: string,
      input: StorageNodeUpsertInput
    ): Promise<StorageNodePublicDTO> => {
      const data = await request<{ node: StorageNodePublicDTO }>(
        `/nodes/${encodeURIComponent(nodeId)}`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        }
      );
      return data.node;
    },

    setDefaultNode: async (nodeId: string): Promise<StorageNodePublicDTO> => {
      const data = await request<{ node: StorageNodePublicDTO }>(
        `/nodes/${encodeURIComponent(nodeId)}/default`,
        { method: 'POST' }
      );
      return data.node;
    },

    deleteNode: async (nodeId: string): Promise<void> => {
      await request<{ deleted: boolean }>(`/nodes/${encodeURIComponent(nodeId)}`, {
        method: 'DELETE',
      });
    },

    checkNodeHealth: async (nodeId: string): Promise<NodeHealthCheckResult> => {
      const res = await apiFetch(`/nodes/${encodeURIComponent(nodeId)}/health`, {
        method: 'POST',
      });
      const text = await res.text();
      let parsed: Partial<NodeHealthCheckResult> & { fehler?: string } = {};
      if (text) {
        try {
          parsed = JSON.parse(text) as Partial<NodeHealthCheckResult> & { fehler?: string };
        } catch {
          parsed = { nachricht: text };
        }
      }
      if (typeof parsed.ok === 'boolean') {
        return {
          nodeId: parsed.nodeId ?? nodeId,
          ok: parsed.ok,
          nachricht: parsed.nachricht ?? (parsed.ok ? 'OK' : 'Verbindung fehlgeschlagen'),
          latencyMs: parsed.latencyMs ?? 0,
          checkedAt: parsed.checkedAt ?? new Date().toISOString(),
        };
      }
      throw new StorageApiError(
        res.status,
        parsed.fehler ?? `Health-Check fehlgeschlagen (HTTP ${res.status})`
      );
    },

    listCleanupQueue: async (limit = 100): Promise<CleanupQueueEntryDTO[]> => {
      const data = await request<{ entries: CleanupQueueEntryDTO[] }>(
        `/cleanup-queue?limit=${encodeURIComponent(String(limit))}`
      );
      return data.entries ?? [];
    },

    processCleanupQueue: (options?: { limit?: number; includeScheduled?: boolean }) =>
      request<CleanupProcessResult>('/cleanup-queue/process', {
        method: 'POST',
        body: JSON.stringify(options ?? {}),
      }),

    removeCleanupEntry: async (entryId: string): Promise<void> => {
      await request<{ removed: boolean }>(`/cleanup-queue/${encodeURIComponent(entryId)}`, {
        method: 'DELETE',
      });
    },

    /**
     * Lädt die Metadaten-only Vereins-Speicherübersicht (#21–#24).
     * Im Core-Betrieb über `/api/v2/admin/system/clubs-storage` (Sysadmin-Route),
     * in der Standalone-Preview direkt über `apiFetch('/clubs')`.
     */
    listClubsStorage: async (): Promise<ClubStorageOverviewDTO[]> => {
      try {
        const pluginRes = await apiFetch('/clubs');
        if (pluginRes.ok) {
          const payload = (await pluginRes.json()) as { clubs?: ClubStorageOverviewDTO[] };
          if (Array.isArray(payload.clubs)) {
            return payload.clubs;
          }
        }
      } catch {
        // Fallback auf Core-System-Route
      }

      const coreRes = await fetch('/api/v2/admin/system/clubs-storage', {
        credentials: 'include',
      });
      const data = await parseResponse<{ clubs: ClubStorageOverviewDTO[] }>(coreRes);
      return data.clubs ?? [];
    },

    getQuotaPolicy: () => request<StorageQuotaPolicyDTO>('/quota-policy'),

    updateQuotaPolicy: (params: {
      defaultQuotaBytes: number;
      defaultSoftLimitPercent: number;
    }) =>
      request<StorageQuotaPolicyDTO>('/quota-policy', {
        method: 'PUT',
        body: JSON.stringify(params),
      }),

    applyDefaultQuota: (clubIds: string[], force = false) =>
      request<ApplyDefaultQuotaResult>('/quota-policy/apply-defaults', {
        method: 'POST',
        body: JSON.stringify({ clubIds, force }),
      }),

    setClubQuota: async (
      clubId: string,
      params: { quotaBytes: number | null; softLimitPercent: number; explicitUnlimited?: boolean }
    ): Promise<ClubSpeicherStatus> => {
      const data = await request<{ speicher: ClubSpeicherStatus }>(
        `/clubs/${encodeURIComponent(clubId)}/quota`,
        {
          method: 'PUT',
          body: JSON.stringify(params),
        }
      );
      return data.speicher;
    },

    reconcileClubUsage: (clubId: string, nodeId?: string) =>
      request<ReconcileClubUsageResult>(`/clubs/${encodeURIComponent(clubId)}/reconcile`, {
        method: 'POST',
        body: JSON.stringify(nodeId ? { nodeId } : {}),
      }),

    assignClubNodeDirect: async (
      clubId: string,
      nodeId: string
    ): Promise<ClubSpeicherStatus> => {
      const data = await request<{ speicher: ClubSpeicherStatus }>(
        `/clubs/${encodeURIComponent(clubId)}/node`,
        {
          method: 'PUT',
          body: JSON.stringify({ nodeId }),
        }
      );
      return data.speicher;
    },

    migrateClubNode: (
      clubId: string,
      params: { targetNodeId: string; cleanupDelayMinutes: number }
    ) =>
      request<MigrateClubNodeResult>(`/clubs/${encodeURIComponent(clubId)}/migrate`, {
        method: 'POST',
        body: JSON.stringify(params),
      }),

    listJobRuns: async (limit = 20): Promise<StorageJobRunDTO[]> => {
      const data = await request<{ jobs: StorageJobRunDTO[] }>(
        `/jobs?limit=${encodeURIComponent(String(limit))}`
      );
      return data.jobs ?? [];
    },
  };
}

export type StorageApiClient = ReturnType<typeof createStorageApiClient>;
