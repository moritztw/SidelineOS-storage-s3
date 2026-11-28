import { useCallback, useEffect, useMemo, useState } from 'react';
import type { UnterstuetzteSprache } from '@sidelineos/plugin-sdk';
import {
  ArrowRightLeft,
  Calculator,
  RefreshCw,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import { createStorageTranslator, formatBytes } from '../i18n/woerterbuch';
import { StorageApiError, type StorageApiClient } from '../services/apiClient';
import type {
  ClubStorageOverviewDTO,
  StorageJobRunDTO,
  StorageNodePublicDTO,
} from '../types/storage';
import { MigrationModal } from './MigrationModal';
import { QuotaModal } from './QuotaModal';

interface StorageQuotasPanelProps {
  api: StorageApiClient;
  locale: UnterstuetzteSprache;
  onContextRefresh: () => Promise<void>;
}

type QuotaFilter = 'all' | 'warning' | 'hard-limit' | 'unlimited';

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

export function StorageQuotasPanel({
  api,
  locale,
  onContextRefresh,
}: StorageQuotasPanelProps) {
  const t = createStorageTranslator(locale);

  const [clubs, setClubs] = useState<ClubStorageOverviewDTO[]>([]);
  const [nodes, setNodes] = useState<StorageNodePublicDTO[]>([]);
  const [jobs, setJobs] = useState<StorageJobRunDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<QuotaFilter>('all');

  const [quotaClub, setQuotaClub] = useState<ClubStorageOverviewDTO | null>(null);
  const [quotaSaving, setQuotaSaving] = useState(false);
  const [quotaError, setQuotaError] = useState<string | null>(null);

  const [migrationClub, setMigrationClub] = useState<ClubStorageOverviewDTO | null>(null);
  const [migrating, setMigrating] = useState(false);
  const [migrationError, setMigrationError] = useState<string | null>(null);

  const [reconcilingClubId, setReconcilingClubId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [clubsData, nodesData, jobsData] = await Promise.all([
        api.listClubsStorage(),
        api.listNodes(),
        api.listJobRuns(15),
      ]);
      setClubs(clubsData);
      setNodes(nodesData);
      setJobs(jobsData);
    } catch (err) {
      setError(err instanceof StorageApiError ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const metrics = useMemo(() => {
    let totalUsed = 0;
    let totalQuota = 0;
    let warningCount = 0;
    let hardStopCount = 0;

    for (const c of clubs) {
      totalUsed += c.speicher.usedBytes;
      if (c.speicher.quotaBytes !== null) {
        totalQuota += c.speicher.quotaBytes;
      }
      if (c.speicher.hardLimitErreicht) hardStopCount += 1;
      else if (c.speicher.softLimitErreicht) warningCount += 1;
    }

    return {
      totalClubs: clubs.length,
      totalUsed,
      totalQuota,
      warningCount,
      hardStopCount,
    };
  }, [clubs]);

  const filteredClubs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return clubs.filter((club) => {
      if (statusFilter === 'warning' && (!club.speicher.softLimitErreicht || club.speicher.hardLimitErreicht)) {
        return false;
      }
      if (statusFilter === 'hard-limit' && !club.speicher.hardLimitErreicht) {
        return false;
      }
      if (statusFilter === 'unlimited' && club.speicher.quotaBytes !== null) {
        return false;
      }
      if (!q) return true;
      return (
        club.name.toLowerCase().includes(q) ||
        club.slug.toLowerCase().includes(q) ||
        club.speicher.nodeId.toLowerCase().includes(q)
      );
    });
  }, [clubs, searchQuery, statusFilter]);

  const handleSaveQuota = async (
    clubId: string,
    params: { quotaBytes: number | null; softLimitPercent: number }
  ) => {
    setQuotaSaving(true);
    setQuotaError(null);
    setFeedback(null);
    try {
      await api.setClubQuota(clubId, params);
      setQuotaClub(null);
      setFeedback(
        `Speicher-Quota für "${clubId}" aktualisiert (${
          params.quotaBytes === null ? t('statusUnlimited') : formatBytes(params.quotaBytes)
        }, Soft-Limit ${params.softLimitPercent} %).`
      );
      await loadData();
      await onContextRefresh();
    } catch (err) {
      setQuotaError(err instanceof StorageApiError ? err.message : String(err));
    } finally {
      setQuotaSaving(false);
    }
  };

  const handleReconcile = async (club: ClubStorageOverviewDTO) => {
    setReconcilingClubId(club.id);
    setError(null);
    setFeedback(null);
    try {
      const res = await api.reconcileClubUsage(club.id);
      const deltaText =
        res.deltaBytes === null || res.deltaBytes === 0
          ? 'Δ 0 B'
          : `Δ ${res.deltaBytes > 0 ? '+' : ''}${formatBytes(res.deltaBytes)}`;
      setFeedback(
        `Verbrauchsabgleich für ${club.name}: ${res.objectCount} Objekte (${formatBytes(
          res.exactUsedBytes
        )}, ${deltaText}) auf Node "${res.nodeId}".`
      );
      await loadData();
      await onContextRefresh();
    } catch (err) {
      setError(err instanceof StorageApiError ? err.message : String(err));
    } finally {
      setReconcilingClubId(null);
    }
  };

  const handleMigrate = async (
    clubId: string,
    params: { targetNodeId: string; cleanupDelayMinutes: number }
  ) => {
    setMigrating(true);
    setMigrationError(null);
    setFeedback(null);
    try {
      const res = await api.migrateClubNode(clubId, params);
      setMigrationClub(null);
      setFeedback(
        `Migration abgeschlossen: ${res.objectsVerified} Objekte (${formatBytes(
          res.totalBytesCopied
        )}) verifiziert von "${res.sourceNodeId}" nach "${res.targetNodeId}" übertragen; ${
          res.queuedForCleanup
        } Alt-Objekte in Cleanup-Queue (${res.cleanupDelayMinutes} Min. Verzögerung).`
      );
      await loadData();
      await onContextRefresh();
    } catch (err) {
      setMigrationError(err instanceof StorageApiError ? err.message : String(err));
    } finally {
      setMigrating(false);
    }
  };

  const renderClubStateLabel = (club: ClubStorageOverviewDTO) => {
    const s = club.speicher;
    if (s.quotaBytes === null) {
      return <span className="text-sl-muted">{t('statusUnlimited')}</span>;
    }
    if (s.hardLimitErreicht) {
      return <span className="font-medium text-sl-danger-text">{t('statusHardLimit')}</span>;
    }
    if (s.softLimitErreicht) {
      return <span className="font-medium text-sl-warning-text">{t('statusWarning')}</span>;
    }
    return <span className="text-sl-success-text">{t('statusNominal')}</span>;
  };

  return (
    <div className="space-y-8">
      {/* Header */}
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-sl-border pb-5">
        <div className="max-w-2xl">
          <h1 className="font-display text-xl font-semibold text-sl-heading">
            {t('quotasTitle')}
          </h1>
          <p className="mt-1.5 text-sm leading-relaxed text-sl-muted">
            {t('quotasSubtitle')}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadData()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-md border border-sl-border bg-sl-surface px-3.5 py-2 text-xs font-medium text-sl-primary transition-colors hover:bg-sl-elevated disabled:opacity-60 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>{t('refresh')}</span>
        </button>
      </header>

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

      {/* Metrics Strip */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="rounded-lg border border-sl-border bg-sl-surface p-4">
          <div className="text-xs text-sl-muted">{t('metricClubsTotal')}</div>
          <div className="mt-2 font-mono text-2xl font-semibold text-sl-heading tabular-nums">
            {metrics.totalClubs}
          </div>
        </div>
        <div className="rounded-lg border border-sl-border bg-sl-surface p-4">
          <div className="text-xs text-sl-muted">{t('metricStorageUsed')}</div>
          <div className="mt-2 font-mono text-2xl font-semibold text-sl-heading tabular-nums">
            {formatBytes(metrics.totalUsed)}
          </div>
        </div>
        <div className="rounded-lg border border-sl-border bg-sl-surface p-4">
          <div className="text-xs text-sl-muted">{t('metricQuotaAllocated')}</div>
          <div className="mt-2 font-mono text-2xl font-semibold text-sl-heading tabular-nums">
            {metrics.totalQuota > 0 ? formatBytes(metrics.totalQuota) : t('statusUnlimited')}
          </div>
        </div>
        <div className="rounded-lg border border-sl-border bg-sl-surface p-4">
          <div className="text-xs text-sl-muted">{t('metricLimitAlerts')}</div>
          <div className="mt-2 flex items-baseline gap-2 font-mono text-2xl font-semibold tabular-nums">
            <span
              className={
                metrics.warningCount > 0 ? 'text-sl-warning-text' : 'text-sl-heading'
              }
            >
              {metrics.warningCount}
            </span>
            <span className="text-sm text-sl-subtle">/</span>
            <span
              className={
                metrics.hardStopCount > 0 ? 'text-sl-danger-text' : 'text-sl-heading'
              }
            >
              {metrics.hardStopCount}
            </span>
          </div>
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative min-w-[240px] flex-1 max-w-sm">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-sl-subtle"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('searchClubsPlaceholder')}
            className="w-full rounded-md border border-sl-border bg-sl-surface py-2 pl-9 pr-3 text-xs text-sl-primary placeholder:text-sl-subtle focus:border-sl-accent focus:outline-none"
          />
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-sl-border bg-sl-surface p-1">
          {(
            [
              ['all', t('filterAll')],
              ['warning', t('filterWarning')],
              ['hard-limit', t('filterHardLimit')],
              ['unlimited', t('filterUnlimited')],
            ] as Array<[QuotaFilter, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setStatusFilter(key)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                statusFilter === key
                  ? 'bg-sl-elevated text-sl-heading'
                  : 'text-sl-muted hover:text-sl-primary'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Clubs Storage Table */}
      <section className="rounded-lg border border-sl-border bg-sl-surface">
        {loading && clubs.length === 0 ? (
          <div className="divide-y divide-sl-border p-4">
            {[1, 2, 3].map((idx) => (
              <div key={idx} className="my-2 h-12 animate-pulse rounded bg-sl-elevated/40" />
            ))}
          </div>
        ) : filteredClubs.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <h2 className="font-display text-sm font-semibold text-sl-heading">
              {t('emptyClubsTitle')}
            </h2>
            <p className="mt-1 text-xs text-sl-muted">{t('emptyClubsDesc')}</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-sl-border text-sl-muted">
                  <th className="px-4 py-3 font-medium">{t('colClub')}</th>
                  <th className="px-4 py-3 font-medium">{t('colAssignedNode')}</th>
                  <th className="px-4 py-3 font-medium">{t('colUsage')}</th>
                  <th className="px-4 py-3 text-right font-medium">{t('colSoftLimit')}</th>
                  <th className="px-4 py-3 font-medium">{t('colQuotaStatus')}</th>
                  <th className="px-4 py-3 text-right font-medium">{t('colActions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-sl-border">
                {filteredClubs.map((club) => {
                  const s = club.speicher;
                  const pct = Math.min(100, s.auslastungProzent ?? 0);
                  const isReconciling = reconcilingClubId === club.id;
                  const barColor = s.hardLimitErreicht
                    ? 'bg-sl-danger'
                    : s.softLimitErreicht
                      ? 'bg-sl-accent'
                      : 'bg-sl-success';

                  return (
                    <tr key={club.id} className="hover:bg-sl-elevated/40">
                      <td className="px-4 py-3.5 align-top">
                        <div className="font-medium text-sl-heading">{club.name}</div>
                        <div className="mt-0.5 font-mono text-[11px] text-sl-muted">
                          {club.slug} · {club.id}
                        </div>
                      </td>

                      <td className="px-4 py-3.5 align-top font-mono text-sl-primary">
                        {s.nodeId}
                      </td>

                      <td className="min-w-[210px] px-4 py-3.5 align-top">
                        <div className="flex items-baseline justify-between gap-2 font-mono tabular-nums">
                          <span className="text-sl-primary">
                            {formatBytes(s.usedBytes)} /{' '}
                            {s.quotaBytes !== null
                              ? formatBytes(s.quotaBytes)
                              : t('statusUnlimited')}
                          </span>
                          {s.auslastungProzent !== null && (
                            <span className="text-[11px] text-sl-muted">
                              {s.auslastungProzent.toFixed(1)} %
                            </span>
                          )}
                        </div>
                        {s.quotaBytes !== null && (
                          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-sm bg-sl-canvas">
                            <div
                              className={`h-full transition-all ${barColor}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3.5 text-right align-top font-mono text-sl-muted tabular-nums">
                        {s.softLimitPercent} %
                      </td>

                      <td className="px-4 py-3.5 align-top">{renderClubStateLabel(club)}</td>

                      <td className="px-4 py-3.5 text-right align-top">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setQuotaError(null);
                              setQuotaClub(club);
                            }}
                            className="inline-flex items-center gap-1 rounded border border-sl-border px-2.5 py-1.5 text-[11px] font-medium text-sl-primary transition-colors hover:bg-sl-elevated whitespace-nowrap shrink-0"
                          >
                            <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
                            <span>{t('editQuota')}</span>
                          </button>

                          <button
                            type="button"
                            disabled={isReconciling}
                            onClick={() => void handleReconcile(club)}
                            className="inline-flex items-center gap-1 rounded border border-sl-border px-2.5 py-1.5 text-[11px] font-medium text-sl-primary transition-colors hover:bg-sl-elevated disabled:opacity-60 whitespace-nowrap shrink-0"
                          >
                            <Calculator className="h-3 w-3" aria-hidden="true" />
                            <span>
                              {isReconciling ? t('reconciling') : t('reconcileUsage')}
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setMigrationError(null);
                              setMigrationClub(club);
                            }}
                            className="inline-flex items-center gap-1 rounded border border-sl-border px-2.5 py-1.5 text-[11px] font-medium text-sl-primary transition-colors hover:bg-sl-elevated whitespace-nowrap shrink-0"
                          >
                            <ArrowRightLeft className="h-3 w-3" aria-hidden="true" />
                            <span>{t('migrateNode')}</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Recent Job Runs */}
      <section className="space-y-3">
        <h2 className="font-display text-base font-semibold text-sl-heading">
          {t('recentJobsTitle')}
        </h2>
        <div className="rounded-lg border border-sl-border bg-sl-surface">
          {jobs.length === 0 ? (
            <div className="px-6 py-6 text-center text-xs text-sl-muted">
              {t('emptyJobs')}
            </div>
          ) : (
            <div className="divide-y divide-sl-border">
              {jobs.map((job) => (
                <div
                  key={job.id}
                  className="flex flex-wrap items-baseline justify-between gap-3 px-4 py-3 text-xs"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-semibold text-sl-heading">
                        {job.jobType === 'RECONCILE'
                          ? t('jobReconcile')
                          : job.jobType === 'MIGRATE'
                            ? t('jobMigrate')
                            : t('jobCleanup')}
                      </span>
                      <span aria-hidden="true" className="text-sl-subtle">·</span>
                      <span
                        className={
                          job.status === 'SUCCEEDED'
                            ? 'text-sl-success-text'
                            : 'text-sl-danger-text'
                        }
                      >
                        {job.status === 'SUCCEEDED' ? t('jobSucceeded') : t('jobFailed')}
                      </span>
                      {job.clubId && (
                        <>
                          <span aria-hidden="true" className="text-sl-subtle">·</span>
                          <span className="font-mono text-sl-muted">{job.clubId}</span>
                        </>
                      )}
                    </div>
                    <p className="text-sl-muted">{job.summary}</p>
                  </div>

                  <div className="flex items-center gap-3 font-mono text-[11px] text-sl-muted tabular-nums shrink-0">
                    <span>
                      {job.objectsProcessed} {t('objectsLabel')}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{formatBytes(job.bytesProcessed)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatDateTime(job.createdAt, locale)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <QuotaModal
        club={quotaClub}
        locale={locale}
        saving={quotaSaving}
        error={quotaError}
        onClose={() => setQuotaClub(null)}
        onSubmit={handleSaveQuota}
      />

      <MigrationModal
        club={migrationClub}
        nodes={nodes}
        locale={locale}
        migrating={migrating}
        error={migrationError}
        onClose={() => setMigrationClub(null)}
        onSubmit={handleMigrate}
      />
    </div>
  );
}
