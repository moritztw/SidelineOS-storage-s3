import { useCallback, useEffect, useState } from 'react';
import type { UnterstuetzteSprache } from '@sidelineos/plugin-sdk';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Database,
  Edit3,
  Lock,
  Play,
  Plus,
  RefreshCw,
  Star,
  Trash2,
  XCircle,
} from 'lucide-react';
import { createStorageTranslator } from '../i18n/woerterbuch';
import { StorageApiError, type StorageApiClient } from '../services/apiClient';
import type {
  CleanupQueueEntryDTO,
  NodeHealthCheckResult,
  PluginStatusDTO,
  StorageNodePublicDTO,
  StorageNodeStatus,
  StorageNodeUpsertInput,
} from '../types/storage';
import { NodeFormModal } from './NodeFormModal';

interface StorageNodesPanelProps {
  api: StorageApiClient;
  locale: UnterstuetzteSprache;
  onContextRefresh: () => Promise<void>;
}

function formatDateTime(iso: string, locale: UnterstuetzteSprache): string {
  try {
    return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'de-DE', {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function statusClassName(status: StorageNodeStatus): string {
  switch (status) {
    case 'ACTIVE':
      return 'text-sl-success-text';
    case 'DRAINING':
      return 'text-sl-warning-text';
    case 'READONLY':
      return 'text-sl-muted';
  }
}

export function StorageNodesPanel({
  api,
  locale,
  onContextRefresh,
}: StorageNodesPanelProps) {
  const t = createStorageTranslator(locale);

  const [statusInfo, setStatusInfo] = useState<PluginStatusDTO | null>(null);
  const [nodes, setNodes] = useState<StorageNodePublicDTO[]>([]);
  const [queue, setQueue] = useState<CleanupQueueEntryDTO[]>([]);
  const [healthByNode, setHealthByNode] = useState<Record<string, NodeHealthCheckResult>>({});
  const [testingNodeId, setTestingNodeId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [processingQueue, setProcessingQueue] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingNode, setEditingNode] = useState<StorageNodePublicDTO | null>(null);
  const [modalSaving, setModalSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [pendingDeleteNodeId, setPendingDeleteNodeId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [statusData, nodesData, queueData] = await Promise.all([
        api.getStatus(),
        api.listNodes(),
        api.listCleanupQueue(100),
      ]);
      setStatusInfo(statusData);
      setNodes(nodesData);
      setQueue(queueData);
    } catch (err) {
      setError(err instanceof StorageApiError ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const missingCapabilities = statusInfo
    ? Object.entries(statusInfo.capabilities)
        .filter(([, approved]) => !approved)
        .map(([cap]) => cap)
    : [];

  const systemNodes = nodes.filter((n) => !n.ownerScope || n.ownerScope === 'system');
  const byoNodes = nodes.filter((n) => Boolean(n.ownerScope && n.ownerScope !== 'system'));
  const byoTotalCount = statusInfo?.nodeCounts.byoTotal ?? byoNodes.length;

  const handleOpenCreate = () => {
    setEditingNode(null);
    setModalError(null);
    setModalOpen(true);
  };

  const handleOpenEdit = (node: StorageNodePublicDTO) => {
    setEditingNode(node);
    setModalError(null);
    setModalOpen(true);
  };

  const handleModalSubmit = async (input: StorageNodeUpsertInput, isEdit: boolean) => {
    setModalSaving(true);
    setModalError(null);
    setFeedback(null);
    try {
      if (isEdit) {
        await api.updateNode(input.nodeId, input);
        setFeedback(`Node "s3:${input.nodeId}" aktualisiert (S3Client-Cache invalidiert).`);
      } else {
        await api.createNode(input);
        setFeedback(`Node "s3:${input.nodeId}" verschlüsselt gespeichert.`);
      }
      setModalOpen(false);
      await loadData();
      await onContextRefresh();
    } catch (err) {
      setModalError(err instanceof StorageApiError ? err.message : String(err));
    } finally {
      setModalSaving(false);
    }
  };

  const handleHealthCheck = async (nodeId: string) => {
    setTestingNodeId(nodeId);
    setError(null);
    try {
      const result = await api.checkNodeHealth(nodeId);
      setHealthByNode((prev) => ({ ...prev, [nodeId]: result }));
    } catch (err) {
      setError(err instanceof StorageApiError ? err.message : String(err));
    } finally {
      setTestingNodeId(null);
    }
  };

  const handleSetDefault = async (nodeId: string) => {
    setError(null);
    setFeedback(null);
    try {
      await api.setDefaultNode(nodeId);
      setFeedback(`Node "s3:${nodeId}" ist jetzt der Standard-Node dieses S3-Drivers.`);
      await loadData();
      await onContextRefresh();
    } catch (err) {
      setError(err instanceof StorageApiError ? err.message : String(err));
    }
  };

  const handleDeleteNode = async (nodeId: string) => {
    setError(null);
    setFeedback(null);
    try {
      await api.deleteNode(nodeId);
      setPendingDeleteNodeId(null);
      setFeedback(`S3-Storage-Node "${nodeId}" entfernt.`);
      await loadData();
      await onContextRefresh();
    } catch (err) {
      setError(err instanceof StorageApiError ? err.message : String(err));
    }
  };

  const handleProcessCleanup = async (includeScheduled = false) => {
    setProcessingQueue(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await api.processCleanupQueue({ limit: 50, includeScheduled });
      setFeedback(
        `Legacy-Cleanup abgeschlossen: ${res.deleted} gelöscht, ${res.failed} fehlgeschlagen, ${res.remaining} verbleibend.`
      );
      await loadData();
    } catch (err) {
      setError(err instanceof StorageApiError ? err.message : String(err));
    } finally {
      setProcessingQueue(false);
    }
  };

  const handleRemoveQueueEntry = async (entryId: string) => {
    setError(null);
    try {
      await api.removeCleanupEntry(entryId);
      await loadData();
    } catch (err) {
      setError(err instanceof StorageApiError ? err.message : String(err));
    }
  };

  return (
    <div className="space-y-8">
      {/* Header */}
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-sl-border pb-5">
        <div className="max-w-2xl">
          <h1 className="font-display text-xl font-semibold text-sl-heading">
            {t('nodesTitle')}
          </h1>
          <p className="mt-1.5 text-sm leading-relaxed text-sl-muted">
            {t('nodesSubtitle')}
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-md border border-sl-border bg-sl-surface px-3.5 py-2 text-xs font-medium text-sl-primary transition-colors hover:bg-sl-elevated disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>{t('refresh')}</span>
          </button>
          <button
            type="button"
            onClick={handleOpenCreate}
            className="inline-flex items-center gap-1.5 rounded-md bg-sl-accent px-4 py-2 text-xs font-semibold text-sl-accent-contrast transition-colors hover:bg-sl-accent-hover whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t('addNode')}</span>
          </button>
        </div>
      </header>

      {/* Missing Capability Warning */}
      {missingCapabilities.length > 0 && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-lg border border-sl-accent/50 bg-sl-accent/10 p-4 text-xs text-sl-warning-text"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-sl-accent" aria-hidden="true" />
          <div className="space-y-1">
            <p className="font-semibold text-sl-heading">{t('capabilityMissingTitle')}</p>
            <p className="text-sl-primary">{t('capabilityMissingDesc')}</p>
            <p className="font-mono text-[11px] text-sl-accent">
              {missingCapabilities.join(' · ')}
            </p>
          </div>
        </div>
      )}

      {/* Feedback & Errors */}
      {feedback && (
        <div
          role="status"
          className="rounded-md border border-sl-success/40 bg-sl-success/10 px-4 py-2.5 text-xs text-sl-success-text"
        >
          {feedback}
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="rounded-md border border-sl-danger/50 bg-sl-danger/10 px-4 py-2.5 text-xs text-sl-danger-text"
        >
          {error}
        </div>
      )}

      {/* Summary Metrics Strip */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="rounded-lg border border-sl-border bg-sl-surface p-4">
          <div className="text-xs text-sl-muted">{t('metricTotalNodes')}</div>
          <div className="mt-2 font-mono text-2xl font-semibold text-sl-heading tabular-nums">
            {statusInfo ? statusInfo.nodeCounts.total : systemNodes.length}
          </div>
          {byoTotalCount > 0 && (
            <div className="mt-0.5 font-mono text-[11px] text-sl-muted tabular-nums">
              +{byoTotalCount} BYO
            </div>
          )}
        </div>
        <div className="rounded-lg border border-sl-border bg-sl-surface p-4">
          <div className="text-xs text-sl-muted">{t('metricActiveNodes')}</div>
          <div className="mt-2 font-mono text-2xl font-semibold text-sl-success-text tabular-nums">
            {statusInfo
              ? statusInfo.nodeCounts.active
              : systemNodes.filter((n) => n.status === 'ACTIVE').length}
          </div>
        </div>
        <div className="rounded-lg border border-sl-border bg-sl-surface p-4">
          <div className="text-xs text-sl-muted">{t('metricDefaultNode')}</div>
          <div className="mt-2 truncate font-mono text-base font-semibold text-sl-heading">
            {statusInfo?.defaultNodeId ? `s3:${statusInfo.defaultNodeId}` : t('noneConfigured')}
          </div>
        </div>
        <div className="rounded-lg border border-sl-border bg-sl-surface p-4">
          <div className="text-xs text-sl-muted">{t('metricDriverInterface')}</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-base font-semibold text-sl-heading">
              {statusInfo?.driverId ?? 's3'}
            </span>
          </div>
          <div className="mt-0.5 text-[11px] text-sl-muted">
            {t('driverCapabilitiesSummary')}
          </div>
        </div>
      </div>

      {/* System Storage Nodes Data Grid */}
      <section className="rounded-lg border border-sl-border bg-sl-surface">
        {loading && nodes.length === 0 ? (
          <div className="divide-y divide-sl-border p-4">
            {[1, 2, 3].map((idx) => (
              <div key={idx} className="my-2 h-12 animate-pulse rounded bg-sl-elevated/40" />
            ))}
          </div>
        ) : systemNodes.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
            <h2 className="font-display text-sm font-semibold text-sl-heading">
              {t('emptyNodesTitle')}
            </h2>
            <p className="mt-1.5 max-w-md text-xs leading-relaxed text-sl-muted">
              {t('emptyNodesDesc')}
            </p>
            <button
              type="button"
              onClick={handleOpenCreate}
              className="mt-5 inline-flex items-center gap-1.5 rounded-md bg-sl-accent px-4 py-2 text-xs font-semibold text-sl-accent-contrast transition-colors hover:bg-sl-accent-hover whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('addNode')}</span>
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-sl-border text-sl-muted">
                  <th className="px-4 py-3 font-medium">{t('colNodeId')}</th>
                  <th className="px-4 py-3 font-medium">{t('colEndpoint')}</th>
                  <th className="px-4 py-3 font-medium">{t('colCredentials')}</th>
                  <th className="px-4 py-3 font-medium">{t('colStatus')}</th>
                  <th className="px-4 py-3 text-right font-medium">{t('colActions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-sl-border">
                {systemNodes.map((node) => {
                  const health = healthByNode[node.nodeId];
                  const isTesting = testingNodeId === node.nodeId;
                  const isConfirmingDelete = pendingDeleteNodeId === node.nodeId;

                  return (
                    <tr
                      key={node.nodeId}
                      className="transition-colors hover:bg-sl-elevated/40"
                    >
                      <td className="px-4 py-3.5 align-top">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-semibold text-sl-heading">
                            {node.qualifiedNodeId || `s3:${node.nodeId}`}
                          </span>
                          {node.isDefault && (
                            <span className="text-[11px] font-medium text-sl-accent">
                              · {t('defaultBadge')}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-sl-muted">{node.label}</div>
                      </td>

                      <td className="px-4 py-3.5 align-top">
                        <div className="font-mono text-sl-primary">{node.endpoint}</div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-sl-muted">
                          <span className="font-mono">{node.bucket}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{node.region}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {node.forcePathStyle ? t('pathStyle') : t('virtualHostStyle')}
                          </span>
                        </div>
                      </td>

                      <td className="px-4 py-3.5 align-top font-mono text-sl-muted">
                        <div>{node.accessKeyMasked}</div>
                        <div className="mt-0.5 text-[11px] text-sl-subtle">AES-256-GCM</div>
                      </td>

                      <td className="px-4 py-3.5 align-top">
                        <div className={`font-mono font-medium ${statusClassName(node.status)}`}>
                          {node.status}
                        </div>
                        {health && (
                          <div
                            className={`mt-1 flex items-center gap-1 text-[11px] ${
                              health.ok ? 'text-sl-success-text' : 'text-sl-danger-text'
                            }`}
                          >
                            {health.ok ? (
                              <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                            ) : (
                              <XCircle className="h-3 w-3 shrink-0" aria-hidden="true" />
                            )}
                            <span className="font-mono tabular-nums">
                              {health.ok ? `OK (${health.latencyMs} ms)` : 'Fehler'}
                            </span>
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3.5 text-right align-top">
                        {isConfirmingDelete ? (
                          <div className="inline-flex flex-col items-end gap-2">
                            <span className="max-w-xs text-right text-[11px] text-sl-danger-text">
                              {t('confirmDeleteNode')}
                            </span>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => setPendingDeleteNodeId(null)}
                                className="rounded border border-sl-border px-2.5 py-1 text-[11px] text-sl-primary hover:bg-sl-elevated whitespace-nowrap shrink-0"
                              >
                                {t('cancel')}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteNode(node.nodeId)}
                                className="rounded bg-sl-danger px-2.5 py-1 text-[11px] font-semibold text-white hover:opacity-90 whitespace-nowrap shrink-0"
                              >
                                {t('deleteNode')}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleHealthCheck(node.nodeId)}
                              disabled={isTesting}
                              className="inline-flex items-center gap-1 rounded border border-sl-border px-2.5 py-1.5 text-[11px] font-medium text-sl-primary transition-colors hover:bg-sl-elevated disabled:opacity-60 whitespace-nowrap shrink-0"
                            >
                              <Activity className="h-3 w-3" aria-hidden="true" />
                              <span>
                                {isTesting ? t('testingConnection') : t('testConnection')}
                              </span>
                            </button>

                            {!node.isDefault && node.status === 'ACTIVE' && (
                              <button
                                type="button"
                                onClick={() => void handleSetDefault(node.nodeId)}
                                className="inline-flex items-center gap-1 rounded border border-sl-border px-2.5 py-1.5 text-[11px] font-medium text-sl-primary transition-colors hover:bg-sl-elevated whitespace-nowrap shrink-0"
                              >
                                <Star className="h-3 w-3" aria-hidden="true" />
                                <span>{t('setAsDefault')}</span>
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => handleOpenEdit(node)}
                              aria-label={`${t('editNode')} ${node.nodeId}`}
                              className="inline-flex items-center justify-center rounded border border-sl-border p-1.5 text-sl-muted transition-colors hover:bg-sl-elevated hover:text-sl-heading"
                            >
                              <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>

                            <button
                              type="button"
                              onClick={() => setPendingDeleteNodeId(node.nodeId)}
                              aria-label={`${t('deleteNode')} ${node.nodeId}`}
                              className="inline-flex items-center justify-center rounded border border-sl-border p-1.5 text-sl-muted transition-colors hover:border-sl-danger/50 hover:text-sl-danger-text"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Read-Only BYO Storage Nodes (Tenant / User Self-Service) */}
      {byoNodes.length > 0 ? (
        <section className="space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="max-w-2xl">
              <div className="flex items-center gap-2">
                <Lock className="h-3.5 w-3.5 text-sl-muted" aria-hidden="true" />
                <h2 className="font-display text-sm font-semibold text-sl-heading">
                  {t('byoNodesTitle')}
                </h2>
                <span className="font-mono text-[11px] text-sl-subtle">
                  · {t('byoReadOnlyTag')} ({byoNodes.length})
                </span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-sl-muted">
                {t('byoNodesSubtitle')}
              </p>
            </div>
          </div>

          <div className="rounded-lg border border-sl-border bg-sl-surface">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-sl-border text-sl-muted">
                    <th className="px-4 py-3 font-medium">{t('colNodeId')}</th>
                    <th className="px-4 py-3 font-medium">{t('colOwnerScope')}</th>
                    <th className="px-4 py-3 font-medium">{t('colEndpoint')}</th>
                    <th className="px-4 py-3 font-medium">{t('colCredentials')}</th>
                    <th className="px-4 py-3 font-medium">{t('colStatus')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-sl-border">
                  {byoNodes.map((node) => {
                    const isSpace = node.ownerScope.startsWith('space:');
                    const scopeTypeLabel = isSpace ? t('byoScopeSpace') : t('byoScopeUser');
                    const scopeTarget = node.ownerScope.slice(node.ownerScope.indexOf(':') + 1);

                    return (
                      <tr key={node.nodeId} className="hover:bg-sl-elevated/30">
                        <td className="px-4 py-3 align-top">
                          <div className="font-mono font-semibold text-sl-heading">
                            {node.qualifiedNodeId || `s3:${node.nodeId}`}
                          </div>
                          <div className="mt-0.5 text-sl-muted">{node.label}</div>
                        </td>
                        <td className="px-4 py-3 align-top">
                          <div className="font-mono text-sl-primary">{node.ownerScope}</div>
                          <div className="mt-0.5 text-[11px] text-sl-muted">
                            {scopeTypeLabel}: <span className="font-mono">{scopeTarget}</span>
                          </div>
                        </td>
                        <td className="px-4 py-3 align-top">
                          <div className="font-mono text-sl-primary">{node.endpoint}</div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-sl-muted">
                            <span className="font-mono">{node.bucket}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono">{node.region}</span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {node.forcePathStyle ? t('pathStyle') : t('virtualHostStyle')}
                            </span>
                          </div>
                        </td>
                        <td className="px-4 py-3 align-top font-mono text-sl-muted">
                          <div>{node.accessKeyMasked}</div>
                          <div className="mt-0.5 text-[11px] text-sl-subtle">AES-256-GCM</div>
                        </td>
                        <td className="px-4 py-3 align-top">
                          <div className={`font-mono font-medium ${statusClassName(node.status)}`}>
                            {node.status}
                          </div>
                          <div className="mt-0.5 text-[11px] text-sl-subtle">
                            {t('byoReadOnlyTag')}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      ) : (
        <aside className="flex items-start gap-3 rounded-lg border border-sl-border bg-sl-surface px-5 py-3.5 text-xs text-sl-muted">
          <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sl-subtle" aria-hidden="true" />
          <p className="leading-relaxed">{t('byoEmptyNotice')}</p>
        </aside>
      )}

      {/* Info Notice pointing to central SidelineOS-storage */}
      <aside className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-sl-border bg-sl-surface px-5 py-4">
        <div className="flex items-start gap-3 max-w-2xl">
          <Database className="mt-0.5 h-4 w-4 shrink-0 text-sl-accent" aria-hidden="true" />
          <div>
            <h2 className="font-display text-xs font-semibold text-sl-heading">
              {t('centralStorageNoticeTitle')}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-sl-muted">
              {t('centralStorageNoticeDesc')}
            </p>
          </div>
        </div>
        <a
          href="/admin/system/storage-quotas"
          className="inline-flex items-center gap-1.5 rounded-md border border-sl-border bg-sl-elevated/50 px-3.5 py-2 text-xs font-medium text-sl-primary transition-colors hover:bg-sl-elevated hover:text-sl-heading whitespace-nowrap shrink-0"
        >
          <span>{t('centralStorageNoticeLink')}</span>
          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
        </a>
      </aside>

      {/* Legacy Cleanup Queue Section — nur anzeigen, wenn Alt-Einträge aus v1.x verbleiben */}
      {queue.length > 0 && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-2xl">
              <h2 className="font-display text-base font-semibold text-sl-heading">
                {t('cleanupTitle')}
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-sl-muted">
                {t('cleanupSubtitle')}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleProcessCleanup(true)}
              disabled={processingQueue}
              className="inline-flex items-center gap-1.5 rounded-md border border-sl-border bg-sl-surface px-3.5 py-2 text-xs font-medium text-sl-primary transition-colors hover:bg-sl-elevated disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{processingQueue ? t('processingCleanup') : t('processCleanupNow')}</span>
            </button>
          </div>

          <div className="rounded-lg border border-sl-border bg-sl-surface">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-sl-border text-sl-muted">
                    <th className="px-4 py-3 font-medium">{t('colObjectKey')}</th>
                    <th className="px-4 py-3 text-right font-medium">{t('colAttempts')}</th>
                    <th className="px-4 py-3 font-medium">{t('colNextRetry')}</th>
                    <th className="px-4 py-3 font-medium">{t('colLastError')}</th>
                    <th className="px-4 py-3 text-right font-medium">{t('colActions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-sl-border">
                  {queue.map((entry) => (
                    <tr key={entry.id} className="hover:bg-sl-elevated/40">
                      <td className="px-4 py-3 align-top">
                        <div className="font-mono text-sl-heading">{entry.objectKey}</div>
                        <div className="mt-0.5 font-mono text-[11px] text-sl-muted">
                          {entry.nodeId} · #{entry.id}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right align-top font-mono text-sl-primary tabular-nums">
                        {entry.attempts}
                      </td>
                      <td className="px-4 py-3 align-top">
                        <div className="font-mono text-sl-primary tabular-nums">
                          {formatDateTime(entry.nextRetryAt, locale)}
                        </div>
                        <div
                          className={`mt-0.5 text-[11px] ${
                            entry.isDue ? 'text-sl-warning-text' : 'text-sl-muted'
                          }`}
                        >
                          {entry.isDue ? t('dueNow') : t('scheduled')}
                        </div>
                      </td>
                      <td className="max-w-xs px-4 py-3 align-top text-sl-muted">
                        <span className="line-clamp-2 break-words">
                          {entry.lastError ?? '—'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right align-top">
                        <button
                          type="button"
                          onClick={() => void handleRemoveQueueEntry(entry.id)}
                          className="rounded border border-sl-border px-2.5 py-1 text-[11px] text-sl-muted transition-colors hover:border-sl-danger/50 hover:text-sl-danger-text whitespace-nowrap shrink-0"
                        >
                          {t('removeEntry')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      <NodeFormModal
        open={modalOpen}
        editingNode={editingNode}
        locale={locale}
        saving={modalSaving}
        error={modalError}
        onClose={() => setModalOpen(false)}
        onSubmit={handleModalSubmit}
      />
    </div>
  );
}
