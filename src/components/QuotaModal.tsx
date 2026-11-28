import { useEffect, useState, type FormEvent } from 'react';
import type { UnterstuetzteSprache } from '@sidelineos/plugin-sdk';
import { X } from 'lucide-react';
import { createStorageTranslator, formatBytes } from '../i18n/woerterbuch';
import type { ClubStorageOverviewDTO } from '../types/storage';

interface QuotaModalProps {
  club: ClubStorageOverviewDTO | null;
  locale: UnterstuetzteSprache;
  saving: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (
    clubId: string,
    params: { quotaBytes: number | null; softLimitPercent: number }
  ) => Promise<void>;
}

const BYTES_PER_GIB = 1024 * 1024 * 1024;

export function QuotaModal({
  club,
  locale,
  saving,
  error,
  onClose,
  onSubmit,
}: QuotaModalProps) {
  const t = createStorageTranslator(locale);
  const [unlimited, setUnlimited] = useState(false);
  const [quotaGiB, setQuotaGiB] = useState('50');
  const [softLimitPercent, setSoftLimitPercent] = useState('90');

  useEffect(() => {
    if (!club) return;
    if (club.speicher.quotaBytes === null) {
      setUnlimited(true);
      setQuotaGiB('50');
    } else {
      setUnlimited(false);
      const gib = Math.round((club.speicher.quotaBytes / BYTES_PER_GIB) * 100) / 100;
      setQuotaGiB(String(gib));
    }
    setSoftLimitPercent(String(club.speicher.softLimitPercent || 90));
  }, [club]);

  useEffect(() => {
    if (!club) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [club, saving, onClose]);

  if (!club) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const parsedGiB = Number(quotaGiB);
    const quotaBytes = unlimited ? null : Math.floor(parsedGiB * BYTES_PER_GIB);
    const soft = Math.max(50, Math.min(99, Math.floor(Number(softLimitPercent) || 90)));
    await onSubmit(club.id, { quotaBytes, softLimitPercent: soft });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="quota-modal-title"
    >
      <div className="w-full max-w-lg rounded-lg border border-sl-border bg-sl-surface shadow-2xl">
        <div className="flex items-center justify-between border-b border-sl-border px-6 py-4">
          <div>
            <h2
              id="quota-modal-title"
              className="font-display text-base font-semibold text-sl-heading"
            >
              {t('quotaModalTitle')}
            </h2>
            <p className="mt-0.5 text-xs text-sl-muted">
              {club.name} · <span className="font-mono">{club.slug}</span> ·{' '}
              <span className="font-mono tabular-nums">{formatBytes(club.speicher.usedBytes)}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label={t('cancel')}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-sl-muted transition-colors hover:bg-sl-elevated hover:text-sl-heading"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-5 p-6">
          {error && (
            <div
              role="alert"
              className="rounded-md border border-sl-danger/50 bg-sl-danger/10 px-4 py-2.5 text-xs text-sl-danger-text"
            >
              {error}
            </div>
          )}

          <label className="flex cursor-pointer items-center gap-2.5 text-xs text-sl-primary">
            <input
              type="checkbox"
              checked={unlimited}
              disabled={saving}
              onChange={(e) => setUnlimited(e.target.checked)}
              className="h-4 w-4 rounded border-sl-border bg-sl-canvas accent-sl-accent"
            />
            <span>{t('quotaUnlimitedToggle')}</span>
          </label>

          {!unlimited && (
            <div>
              <label
                htmlFor="quota-gib-input"
                className="mb-1.5 block text-xs font-medium text-sl-primary"
              >
                {t('quotaGiBLabel')}
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="quota-gib-input"
                  type="number"
                  min={0.5}
                  step={0.5}
                  required
                  disabled={saving}
                  value={quotaGiB}
                  onChange={(e) => setQuotaGiB(e.target.value)}
                  className="w-full rounded-md border border-sl-border bg-sl-canvas px-3 py-2 font-mono text-xs text-sl-primary tabular-nums focus:border-sl-accent focus:outline-none"
                />
                <span className="font-mono text-xs text-sl-muted shrink-0">GiB</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {[10, 25, 50, 100, 250, 500].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    disabled={saving}
                    onClick={() => setQuotaGiB(String(preset))}
                    className="rounded border border-sl-border bg-sl-canvas px-2.5 py-1 font-mono text-[11px] text-sl-muted transition-colors hover:border-sl-border-strong hover:text-sl-primary tabular-nums whitespace-nowrap shrink-0"
                  >
                    {preset} GiB
                  </button>
                ))}
              </div>
            </div>
          )}

          <div>
            <label
              htmlFor="quota-soft-limit-input"
              className="mb-1.5 block text-xs font-medium text-sl-primary"
            >
              {t('quotaSoftLimitLabel')}
            </label>
            <div className="flex items-center gap-2">
              <input
                id="quota-soft-limit-input"
                type="number"
                min={50}
                max={99}
                step={1}
                required
                disabled={saving}
                value={softLimitPercent}
                onChange={(e) => setSoftLimitPercent(e.target.value)}
                className="w-28 rounded-md border border-sl-border bg-sl-canvas px-3 py-2 font-mono text-xs text-sl-primary tabular-nums focus:border-sl-accent focus:outline-none"
              />
              <span className="font-mono text-xs text-sl-muted">%</span>
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-sl-muted">
              {t('quotaSoftLimitHint')}
            </p>
          </div>

          <div className="flex items-center justify-end gap-3 border-t border-sl-border pt-4">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="rounded-md border border-sl-border px-4 py-2 text-xs font-medium text-sl-primary transition-colors hover:bg-sl-elevated whitespace-nowrap shrink-0"
            >
              {t('cancel')}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-md bg-sl-accent px-4 py-2 text-xs font-semibold text-sl-accent-contrast transition-colors hover:bg-sl-accent-hover disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              {t('saveQuota')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
