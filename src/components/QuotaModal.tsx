import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { UnterstuetzteSprache } from '@sidelineos/plugin-sdk';
import { X } from 'lucide-react';
import { createStorageTranslator, formatBytes } from '../i18n/woerterbuch';
import type { ClubStorageOverviewDTO } from '../types/storage';

interface QuotaModalProps {
  club: ClubStorageOverviewDTO | null;
  defaultQuotaBytes: number;
  defaultSoftLimitPercent: number;
  isExplicitUnlimited: boolean;
  locale: UnterstuetzteSprache;
  saving: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (
    clubId: string,
    params: { quotaBytes: number | null; softLimitPercent: number; explicitUnlimited: boolean }
  ) => Promise<void>;
}

type QuotaUnit = 'MB' | 'GB';

const BYTES_PER_MIB = 1024 * 1024;
const BYTES_PER_GIB = 1024 * 1024 * 1024;

function bytesToUnitValue(bytes: number): { value: string; unit: QuotaUnit } {
  if (bytes < BYTES_PER_GIB) {
    const mb = Math.round((bytes / BYTES_PER_MIB) * 10) / 10;
    return { value: String(Math.max(1, mb)), unit: 'MB' };
  }
  const gb = Math.round((bytes / BYTES_PER_GIB) * 100) / 100;
  return { value: String(gb), unit: 'GB' };
}

function unitValueToBytes(valueStr: string, unit: QuotaUnit): number | null {
  const num = Number(valueStr);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.floor(num * (unit === 'MB' ? BYTES_PER_MIB : BYTES_PER_GIB));
}

const QUICK_PRESETS: ReadonlyArray<{ label: string; value: string; unit: QuotaUnit }> = [
  { label: '500 MB', value: '500', unit: 'MB' },
  { label: '5 GB', value: '5', unit: 'GB' },
  { label: '25 GB', value: '25', unit: 'GB' },
  { label: '50 GB', value: '50', unit: 'GB' },
  { label: '100 GB', value: '100', unit: 'GB' },
  { label: '250 GB', value: '250', unit: 'GB' },
];

export function QuotaModal({
  club,
  defaultQuotaBytes,
  defaultSoftLimitPercent,
  isExplicitUnlimited,
  locale,
  saving,
  error,
  onClose,
  onSubmit,
}: QuotaModalProps) {
  const t = createStorageTranslator(locale);
  const [mode, setMode] = useState<'limited' | 'unlimited'>('limited');
  const [amount, setAmount] = useState('25');
  const [unit, setUnit] = useState<QuotaUnit>('GB');
  const [softLimitPercent, setSoftLimitPercent] = useState('90');

  const isUnconfiguredClub = Boolean(
    club && club.speicher.quotaBytes === null && !isExplicitUnlimited
  );

  useEffect(() => {
    if (!club) return;
    if (club.speicher.quotaBytes === null && isExplicitUnlimited) {
      setMode('unlimited');
      const fallback = bytesToUnitValue(defaultQuotaBytes);
      setAmount(fallback.value);
      setUnit(fallback.unit);
      setSoftLimitPercent(String(club.speicher.softLimitPercent || defaultSoftLimitPercent || 90));
    } else if (club.speicher.quotaBytes === null) {
      // Unkonfigurierter Verein startet direkt im Modus „Begrenzt“, vorbelegt mit Standard-Quota (Issue #1)
      setMode('limited');
      const fallback = bytesToUnitValue(defaultQuotaBytes);
      setAmount(fallback.value);
      setUnit(fallback.unit);
      setSoftLimitPercent(String(defaultSoftLimitPercent || 90));
    } else {
      setMode('limited');
      const converted = bytesToUnitValue(club.speicher.quotaBytes);
      setAmount(converted.value);
      setUnit(converted.unit);
      setSoftLimitPercent(String(club.speicher.softLimitPercent || 90));
    }
  }, [club, defaultQuotaBytes, defaultSoftLimitPercent, isExplicitUnlimited]);

  useEffect(() => {
    if (!club) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [club, saving, onClose]);

  const previewBytes = useMemo(() => {
    if (mode === 'unlimited') return null;
    return unitValueToBytes(amount, unit);
  }, [mode, amount, unit]);

  const parsedSoftPercent = useMemo(() => {
    const n = Number(softLimitPercent);
    if (!Number.isFinite(n)) return 90;
    return Math.max(50, Math.min(99, Math.floor(n)));
  }, [softLimitPercent]);

  if (!club) return null;

  const handleUnitChange = (nextUnit: QuotaUnit) => {
    if (nextUnit === unit) return;
    const currentBytes = unitValueToBytes(amount, unit);
    setUnit(nextUnit);
    if (currentBytes !== null) {
      if (nextUnit === 'MB') {
        setAmount(String(Math.max(1, Math.round(currentBytes / BYTES_PER_MIB))));
      } else {
        setAmount(String(Math.max(0.1, Math.round((currentBytes / BYTES_PER_GIB) * 100) / 100)));
      }
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const soft = parsedSoftPercent;
    if (mode === 'unlimited') {
      await onSubmit(club.id, {
        quotaBytes: null,
        softLimitPercent: soft,
        explicitUnlimited: true,
      });
      return;
    }
    const bytes = unitValueToBytes(amount, unit);
    if (!bytes || bytes <= 0) return;
    await onSubmit(club.id, {
      quotaBytes: bytes,
      softLimitPercent: soft,
      explicitUnlimited: false,
    });
  };

  const warningBytes =
    previewBytes !== null ? Math.floor((previewBytes * parsedSoftPercent) / 100) : null;
  const projectedUsagePct =
    previewBytes !== null && previewBytes > 0
      ? Math.min(999, Math.round((club.speicher.usedBytes / previewBytes) * 1000) / 10)
      : null;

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

          {isUnconfiguredClub && (
            <div className="rounded-md border border-sl-accent/40 bg-sl-accent/10 px-4 py-2.5 text-xs leading-relaxed text-sl-warning-text">
              {t('quotaUnconfiguredHint')}
            </div>
          )}

          {/* Limit-Modus Segment-Schalter */}
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-sl-primary">
              {t('quotaModeLabel')}
            </span>
            <div className="grid grid-cols-2 gap-1 rounded-lg border border-sl-border bg-sl-canvas p-1">
              <button
                type="button"
                disabled={saving}
                onClick={() => setMode('limited')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  mode === 'limited'
                    ? 'bg-sl-elevated text-sl-heading'
                    : 'text-sl-muted hover:text-sl-primary'
                }`}
              >
                {t('quotaModeLimited')}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => setMode('unlimited')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  mode === 'unlimited'
                    ? 'bg-sl-elevated text-sl-heading'
                    : 'text-sl-muted hover:text-sl-primary'
                }`}
              >
                {t('quotaModeUnlimited')}
              </button>
            </div>
          </div>

          {mode === 'limited' ? (
            <div className="space-y-3">
              <div>
                <label
                  htmlFor="quota-absolute-input"
                  className="mb-1.5 block text-xs font-medium text-sl-primary"
                >
                  {t('quotaAbsoluteLabel')}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="quota-absolute-input"
                    type="number"
                    min={unit === 'MB' ? 1 : 0.1}
                    step={unit === 'MB' ? 50 : 0.5}
                    required
                    disabled={saving}
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    className="w-full rounded-md border border-sl-border bg-sl-canvas px-3 py-2 font-mono text-xs text-sl-primary tabular-nums focus:border-sl-accent focus:outline-none"
                  />
                  <div className="flex items-center gap-1 rounded-md border border-sl-border bg-sl-canvas p-1 shrink-0">
                    {(['MB', 'GB'] as const).map((u) => (
                      <button
                        key={u}
                        type="button"
                        disabled={saving}
                        onClick={() => handleUnitChange(u)}
                        className={`rounded px-2.5 py-1 font-mono text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                          unit === u
                            ? 'bg-sl-elevated text-sl-heading'
                            : 'text-sl-muted hover:text-sl-primary'
                        }`}
                      >
                        {u}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="mt-2 flex flex-wrap gap-1.5">
                  {QUICK_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      disabled={saving}
                      onClick={() => {
                        setUnit(preset.unit);
                        setAmount(preset.value);
                      }}
                      className="rounded border border-sl-border bg-sl-canvas px-2.5 py-1 font-mono text-[11px] text-sl-muted transition-colors hover:border-sl-border-strong hover:text-sl-primary tabular-nums whitespace-nowrap shrink-0"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              {previewBytes !== null && warningBytes !== null && (
                <div className="rounded-md border border-sl-border bg-sl-canvas px-3.5 py-2.5 text-[11px] space-y-1">
                  <div className="text-sl-muted">{t('quotaPreviewLabel')}</div>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-sl-primary tabular-nums">
                    <span className="text-sl-warning-text">
                      Soft-Limit ({parsedSoftPercent} %): {formatBytes(warningBytes)}
                    </span>
                    <span aria-hidden="true" className="text-sl-subtle">·</span>
                    <span className="text-sl-danger-text">
                      Hard-Limit (100 %): {formatBytes(previewBytes)}
                    </span>
                  </div>
                  {projectedUsagePct !== null && (
                    <div className="font-mono text-sl-muted tabular-nums">
                      Aktuelle Belegung: {formatBytes(club.speicher.usedBytes)} ({projectedUsagePct.toFixed(1)} %)
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-md border border-sl-border bg-sl-canvas px-4 py-3 text-xs leading-relaxed text-sl-muted">
              {t('quotaUnlimitedNotice')}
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
              disabled={saving || (mode === 'limited' && previewBytes === null)}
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
