import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import type { UnterstuetzteSprache } from '@sidelineos/plugin-sdk';
import {
  AlertTriangle,
  ArrowRightLeft,
  Calculator,
  Check,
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
  StorageQuotaPolicyDTO,
} from '../types/storage';
import { MigrationModal } from './MigrationModal';
import { QuotaModal } from './QuotaModal';

interface StorageQuotasPanelProps {
  api: StorageApiClient;
  locale: UnterstuetzteSprache;
  onContextRefresh: () => Promise<void>;
}

type QuotaFilter = 'all' | 'unconfigured' | 'warning' | 'hard-limit' | 'unlimited';
type DefaultQuotaUnit = 'MB' | 'GB';

const BYTES_PER_MIB = 1024 * 1024;
const BYTES_PER_GIB = 1024 * 1024 * 1024;
const FALLBACK_DEFAULT_QUOTA_BYTES = 25 * BYTES_PER_GIB;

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
  const [policy, setPolicy] = useState<StorageQuotaPolicyDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Globale Standard-Quota-Formularzustand (Issue #1)
  const [defaultAmount, setDefaultAmount] = useState('25');
  const [defaultUnit, setDefaultUnit] = useState<DefaultQuotaUnit>('GB');
  const [defaultSoftLimit, setDefaultSoftLimit] = useState('90');
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [applyingDefaults, setApplyingDefaults] = useState(false);
  const [confirmApplyAll, setConfirmApplyAll] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<QuotaFilter>('all');

  const [quotaClub, setQuotaClub] = useState<ClubStorageOverviewDTO | null>(null);
  const [quotaSaving, setQuotaSaving] = useState(false);
  const [quotaError, setQuotaError] = useState<string | null>(null);

  const [migrationClub, setMigrationClub] = useState<ClubStorageOverviewDTO | null>(null);
  const [migrating, setMigrating] = useState(false);
  const [migrationError, setMigrationError] = useState<string | null>(null);

  const [reconcilingClubId, setReconcilingClubId] = useState<string | null>(null);

  const syncPolicyForm = useCallback((p: StorageQuotaPolicyDTO) => {
    if (p.defaultQuotaBytes < BYTES_PER_GIB) {
      setDefaultUnit('MB');
      setDefaultAmount(String(Math.max(1, Math.round(p.defaultQuotaBytes / BYTES_PER_MIB))));
    } else {
      setDefaultUnit('GB');
      setDefaultAmount(
        String(Math.round((p.defaultQuotaBytes / BYTES_PER_GIB) * 100) / 100)
      );
    }
    setDefaultSoftLimit(String(p.defaultSoftLimitPercent || 90));
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [clubsData, nodesData, jobsData, policyData] = await Promise.all([
        api.listClubsStorage(),
        api.listNodes(),
        api.listJobRuns(15),
        api.getQuotaPolicy().catch(() => null),
      ]);
      setClubs(clubsData);
      setNodes(nodesData);
      setJobs(jobsData);
      if (policyData) {
        setPolicy(policyData);
        syncPolicyForm(policyData);
      }
    } catch (err) {
      setError(err instanceof StorageApiError ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [api, syncPolicyForm]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const explicitUnlimitedSet = useMemo(
    () => new Set(policy?.explicitUnlimitedClubIds ?? []),
    [policy]
  );

  const isClubUnconfigured = useCallback(
    (club: ClubStorageOverviewDTO) =>
      club.speicher.quotaBytes === null && !explicitUnlimitedSet.has(club.id),
    [explicitUnlimitedSet]
  );

  const unconfiguredClubs = useMemo(
    () => clubs.filter((c) => isClubUnconfigured(c)),
    [clubs, isClubUnconfigured]
  );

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
      if (statusFilter === 'unconfigured' && !isClubUnconfigured(club)) {
        return false;
      }
      if (
        statusFilter === 'warning' &&
        (!club.speicher.softLimitErreicht || club.speicher.hardLimitErreicht)
      ) {
        return false;
      }
      if (statusFilter === 'hard-limit' && !club.speicher.hardLimitErreicht) {
        return false;
      }
      if (
        statusFilter === 'unlimited' &&
        !(club.speicher.quotaBytes === null && explicitUnlimitedSet.has(club.id))
      ) {
        return false;
      }
      if (!q) return true;
      return (
        club.name.toLowerCase().includes(q) ||
        club.slug.toLowerCase().includes(q) ||
        club.speicher.nodeId.toLowerCase().includes(q)
      );
    });
  }, [clubs, searchQuery, statusFilter, isClubUnconfigured, explicitUnlimitedSet]);

  const handleSaveDefaultPolicy = async (e: FormEvent) => {
    e.preventDefault();
    const numeric = Number(defaultAmount);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      setError('Bitte eine gültige Standard-Quota größer als 0 angeben.');
      return;
    }
    const bytes = Math.floor(
      numeric * (defaultUnit === 'MB' ? BYTES_PER_MIB : BYTES_PER_GIB)
    );
    const soft = Math.max(50, Math.min(99, Math.floor(Number(defaultSoftLimit) || 90)));

    setSavingPolicy(true);
    setError(null);
    setFeedback(null);
    try {
      const updated = await api.updateQuotaPolicy({
        defaultQuotaBytes: bytes,
        defaultSoftLimitPercent: soft,
      });
      setPolicy(updated);
      syncPolicyForm(updated);
      setFeedback(
        `Globale Standard-Quota gespeichert: ${formatBytes(
          updated.defaultQuotaBytes
        )} (Soft-Limit ${updated.defaultSoftLimitPercent} %).`
      );
    } catch (err) {
      setError(err instanceof StorageApiError ? err.message : String(err));
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleApplyDefaults = async (targetClubIds: string[]) => {
    if (targetClubIds.length === 0) return;
    setApplyingDefaults(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await api.applyDefaultQuota(targetClubIds, false);
      setConfirmApplyAll(false);
      setFeedback(
        `Standard-Quota (${formatBytes(res.defaultQuotaBytes)}, ${res.defaultSoftLimitPercent} %) auf ${res.appliedCount} Verein(e) angewendet.`
      );
      await loadData();
      await onContextRefresh();
    } catch (err) {
      setError(err instanceof StorageApiError ? err.message : String(err));
    } finally {
      setApplyingDefaults(false);
    }
  };

  const handleSaveQuota = async (
    clubId: string,
    params: { quotaBytes: number | null; softLimitPercent: number; explicitUnlimited: boolean }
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
      if (explicitUnlimitedSet.has(club.id)) {
        return <span className="text-sl-muted">{t('statusUnlimited')}</span>;
      }
      return (
        <span className="font-medium text-sl-warning-text">{t('statusUnconfigured')}</span>
      );
    }
    if (s.hardLimitErreicht) {
      return <span className="font-medium text-sl-danger-text">{t('statusHardLimit')}</span>;
    }
    if (s.softLimitErreicht) {
      return <span className="font-medium text-sl-warning-text">{t('statusWarning')}</span>;
    }
    return <span className="text-sl-success-text">{t('statusNominal')}</span>;
  };

  const effectiveDefaultQuotaBytes =
    policy?.defaultQuotaBytes ?? FALLBACK_DEFAULT_QUOTA_BYTES;
  const effectiveDefaultSoftLimit = policy?.defaultSoftLimitPercent ?? 90;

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
            {metrics.totalQuota > 0 ? formatBytes(metrics.totalQuota) : t('noneConfigured')}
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

      {/* Globale Standard-Quota-Konfiguration (Issue #1) */}
      <section className="rounded-lg border border-sl-border bg-sl-surface p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-xl">
            <h2 className="font-display text-sm font-semibold text-sl-heading">
              {t('defaultQuotaTitle')}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-sl-muted">
              {t('defaultQuotaDesc')}
            </p>
          </div>

          <form
            onSubmit={(e) => void handleSaveDefaultPolicy(e)}
            className="flex flex-wrap items-center gap-2"
          >
            <input
              type="number"
              aria-label={t('quotaAbsoluteLabel')}
              min={defaultUnit === 'MB' ? 1 : 0.1}
              step={defaultUnit === 'MB' ? 50 : 0.5}
              required
              disabled={savingPolicy}
              value={defaultAmount}
              onChange={(e) => setDefaultAmount(e.target.value)}
              className="w-24 rounded-md border border-sl-border bg-sl-canvas px-2.5 py-1.5 font-mono text-xs text-sl-primary tabular-nums focus:border-sl-accent focus:outline-none"
            />
            <div className="flex items-center gap-1 rounded-md border border-sl-border bg-sl-canvas p-0.5">
              {(['MB', 'GB'] as const).map((u) => (
                <button
                  key={u}
                  type="button"
                  disabled={savingPolicy}
                  onClick={() => setDefaultUnit(u)}
                  className={`rounded px-2 py-1 font-mono text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                    defaultUnit === u
                      ? 'bg-sl-elevated text-sl-heading'
                      : 'text-sl-muted hover:text-sl-primary'
                  }`}
                >
                  {u}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1">
              <input
                type="number"
                aria-label={t('quotaSoftLimitLabel')}
                min={50}
                max={99}
                step={1}
                required
                disabled={savingPolicy}
                value={defaultSoftLimit}
                onChange={(e) => setDefaultSoftLimit(e.target.value)}
                className="w-16 rounded-md border border-sl-border bg-sl-canvas px-2 py-1.5 font-mono text-xs text-sl-primary tabular-nums focus:border-sl-accent focus:outline-none"
              />
              <span className="font-mono text-xs text-sl-muted">%</span>
            </div>
            <button
              type="submit"
              disabled={savingPolicy}
              className="rounded-md bg-sl-accent px-3.5 py-1.5 text-xs font-semibold text-sl-accent-contrast transition-colors hover:bg-sl-accent-hover disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              {savingPolicy ? t('defaultQuotaSaving') : t('defaultQuotaSave')}
            </button>
          </form>
        </div>

        {unconfiguredClubs.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-sl-border pt-3.5 text-xs">
            <div className="flex items-center gap-2 text-sl-warning-text">
              <AlertTriangle className="h-4 w-4 shrink-0 text-sl-accent" aria-hidden="true" />
              <span>
                <span className="font-mono font-semibold tabular-nums">
                  {unconfiguredClubs.length}
                </span>{' '}
                {t('defaultQuotaUnconfiguredBanner')} (Standard:{' '}
                <span className="font-mono tabular-nums">
                  {formatBytes(effectiveDefaultQuotaBytes)}
                </span>{' '}
                · {effectiveDefaultSoftLimit} %)
              </span>
            </div>

            {confirmApplyAll ? (
              <div className="flex items-center gap-2">
                <span className="text-sl-muted">{t('defaultQuotaApplyConfirm')}</span>
                <button
                  type="button"
                  disabled={applyingDefaults}
                  onClick={() => setConfirmApplyAll(false)}
                  className="rounded border border-sl-border px-2.5 py-1 text-[11px] text-sl-primary hover:bg-sl-elevated whitespace-nowrap shrink-0"
                >
                  {t('cancel')}
                </button>
                <button
                  type="button"
                  disabled={applyingDefaults}
                  onClick={() =>
                    void handleApplyDefaults(unconfiguredClubs.map((c) => c.id))
                  }
                  className="inline-flex items-center gap-1 rounded bg-sl-accent px-3 py-1 text-[11px] font-semibold text-sl-accent-contrast hover:bg-sl-accent-hover disabled:opacity-60 whitespace-nowrap shrink-0"
                >
                  <Check className="h-3 w-3" aria-hidden="true" />
                  <span>{t('defaultQuotaApplyYes')}</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={applyingDefaults}
                onClick={() => setConfirmApplyAll(true)}
                className="rounded-md border border-sl-border bg-sl-canvas px-3 py-1.5 text-xs font-medium text-sl-primary transition-colors hover:bg-sl-elevated whitespace-nowrap shrink-0"
              >
                {t('defaultQuotaApplyAll')}
              </button>
            )}
          </div>
        )}
      </section>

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

        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-sl-border bg-sl-surface p-1">
          {(
            [
              ['all', t('filterAll')],
              ['unconfigured', t('filterUnconfigured')],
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
                  const unconfigured = isClubUnconfigured(club);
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

                      <td className="min-w-[220px] px-4 py-3.5 align-top">
                        <div className="flex items-baseline justify-between gap-2 font-mono tabular-nums">
                          <span className="text-sl-primary">
                            {formatBytes(s.usedBytes)} /{' '}
                            {s.quotaBytes !== null
                              ? formatBytes(s.quotaBytes)
                              : unconfigured
                                ? t('noneConfigured')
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
                          {unconfigured && (
                            <button
                              type="button"
                              disabled={applyingDefaults}
                              onClick={() => void handleApplyDefaults([club.id])}
                              className="inline-flex items-center gap-1 rounded border border-sl-accent/50 bg-sl-accent/10 px-2.5 py-1.5 text-[11px] font-medium text-sl-warning-text transition-colors hover:bg-sl-accent/20 disabled:opacity-60 whitespace-nowrap shrink-0"
                            >
                              <Check className="h-3 w-3" aria-hidden="true" />
                              <span>{t('applyDefaultSingle')}</span>
                            </button>
                          )}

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
        defaultQuotaBytes={effectiveDefaultQuotaBytes}
        defaultSoftLimitPercent={effectiveDefaultSoftLimit}
        isExplicitUnlimited={Boolean(quotaClub && explicitUnlimitedSet.has(quotaClub.id))}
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
