import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { UnterstuetzteSprache } from '@sidelineos/plugin-sdk';
import { ArrowRight, X } from 'lucide-react';
import { createStorageTranslator, formatBytes } from '../i18n/woerterbuch';
import type { ClubStorageOverviewDTO, StorageNodePublicDTO } from '../types/storage';

interface MigrationModalProps {
  club: ClubStorageOverviewDTO | null;
  nodes: StorageNodePublicDTO[];
  locale: UnterstuetzteSprache;
  migrating: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (
    clubId: string,
    params: { targetNodeId: string; cleanupDelayMinutes: number }
  ) => Promise<void>;
}

export function MigrationModal({
  club,
  nodes,
  locale,
  migrating,
  error,
  onClose,
  onSubmit,
}: MigrationModalProps) {
  const t = createStorageTranslator(locale);

  const eligibleTargets = useMemo(() => {
    if (!club) return [];
    return nodes.filter(
      (n) => n.status === 'ACTIVE' && n.nodeId !== club.speicher.nodeId
    );
  }, [club, nodes]);

  const [targetNodeId, setTargetNodeId] = useState('');
  const [cleanupDelayMinutes, setCleanupDelayMinutes] = useState('60');

  useEffect(() => {
    if (!club) return;
    setTargetNodeId(eligibleTargets[0]?.nodeId ?? '');
    setCleanupDelayMinutes('60');
  }, [club, eligibleTargets]);

  useEffect(() => {
    if (!club) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !migrating) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [club, migrating, onClose]);

  if (!club) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!targetNodeId) return;
    const delay = Math.max(0, Math.min(43_200, Math.floor(Number(cleanupDelayMinutes) || 0)));
    await onSubmit(club.id, { targetNodeId, cleanupDelayMinutes: delay });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="migration-modal-title"
    >
      <div className="w-full max-w-lg rounded-lg border border-sl-border bg-sl-surface shadow-2xl">
        <div className="flex items-center justify-between border-b border-sl-border px-6 py-4">
          <div>
            <h2
              id="migration-modal-title"
              className="font-display text-base font-semibold text-sl-heading"
            >
              {t('migrationModalTitle')}
            </h2>
            <p className="mt-0.5 text-xs text-sl-muted">
              {club.name} · <span className="font-mono">clubs/{club.id}/</span> ·{' '}
              <span className="font-mono tabular-nums">{formatBytes(club.speicher.usedBytes)}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={migrating}
            aria-label={t('cancel')}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-sl-muted transition-colors hover:bg-sl-elevated hover:text-sl-heading"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-5 p-6">
          <p className="text-xs leading-relaxed text-sl-muted">{t('migrationModalDesc')}</p>

          {error && (
            <div
              role="alert"
              className="rounded-md border border-sl-danger/50 bg-sl-danger/10 px-4 py-2.5 text-xs text-sl-danger-text"
            >
              {error}
            </div>
          )}

          {eligibleTargets.length === 0 ? (
            <div className="rounded-md border border-sl-border bg-sl-canvas p-4 text-xs text-sl-muted">
              {t('noEligibleTargetNodes')}
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_auto_1fr]">
                <div>
                  <span className="mb-1.5 block text-xs font-medium text-sl-muted">
                    {t('migrationSourceNode')}
                  </span>
                  <div className="rounded-md border border-sl-border bg-sl-canvas px-3 py-2 font-mono text-xs text-sl-primary">
                    {club.speicher.nodeId}
                  </div>
                </div>

                <div className="hidden pb-2 text-sl-muted sm:flex">
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </div>

                <div>
                  <label
                    htmlFor="migration-target-node"
                    className="mb-1.5 block text-xs font-medium text-sl-primary"
                  >
                    {t('migrationTargetNode')}
                  </label>
                  <select
                    id="migration-target-node"
                    value={targetNodeId}
                    disabled={migrating}
                    onChange={(e) => setTargetNodeId(e.target.value)}
                    className="w-full rounded-md border border-sl-border bg-sl-canvas px-3 py-2 font-mono text-xs text-sl-primary focus:border-sl-accent focus:outline-none"
                  >
                    {eligibleTargets.map((n) => (
                      <option key={n.nodeId} value={n.nodeId}>
                        {n.nodeId} — {n.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label
                  htmlFor="migration-delay-minutes"
                  className="mb-1.5 block text-xs font-medium text-sl-primary"
                >
                  {t('migrationDelayLabel')}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="migration-delay-minutes"
                    type="number"
                    min={0}
                    max={43200}
                    step={5}
                    disabled={migrating}
                    value={cleanupDelayMinutes}
                    onChange={(e) => setCleanupDelayMinutes(e.target.value)}
                    className="w-28 rounded-md border border-sl-border bg-sl-canvas px-3 py-2 font-mono text-xs text-sl-primary tabular-nums focus:border-sl-accent focus:outline-none"
                  />
                  <span className="text-xs text-sl-muted">min</span>
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-sl-muted">
                  {t('migrationDelayHint')}
                </p>
              </div>
            </>
          )}

          <div className="flex items-center justify-end gap-3 border-t border-sl-border pt-4">
            <button
              type="button"
              onClick={onClose}
              disabled={migrating}
              className="rounded-md border border-sl-border px-4 py-2 text-xs font-medium text-sl-primary transition-colors hover:bg-sl-elevated whitespace-nowrap shrink-0"
            >
              {t('cancel')}
            </button>
            <button
              type="submit"
              disabled={migrating || eligibleTargets.length === 0 || !targetNodeId}
              className="rounded-md bg-sl-accent px-4 py-2 text-xs font-semibold text-sl-accent-contrast transition-colors hover:bg-sl-accent-hover disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              {migrating ? t('migrationRunning') : t('migrationStart')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
