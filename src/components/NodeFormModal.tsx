import { useEffect, useState, type FormEvent } from 'react';
import type { UnterstuetzteSprache } from '@sidelineos/plugin-sdk';
import { X } from 'lucide-react';
import { createStorageTranslator } from '../i18n/woerterbuch';
import type {
  StorageNodePublicDTO,
  StorageNodeStatus,
  StorageNodeUpsertInput,
  StorageProviderPresetId,
} from '../types/storage';

interface NodeFormModalProps {
  open: boolean;
  editingNode: StorageNodePublicDTO | null;
  locale: UnterstuetzteSprache;
  saving: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (input: StorageNodeUpsertInput, isEdit: boolean) => Promise<void>;
}

interface ProviderPresetConfig {
  id: StorageProviderPresetId;
  endpointPlaceholder: string;
  defaultRegion: string;
  forcePathStyle: boolean;
  suggestedNodeId: string;
  suggestedLabel: string;
}

const PROVIDER_PRESETS: readonly ProviderPresetConfig[] = [
  {
    id: 'garage',
    endpointPlaceholder: 'https://s3.garage.example.org',
    defaultRegion: 'garage',
    forcePathStyle: true,
    suggestedNodeId: 'garage-eu-1',
    suggestedLabel: 'Garage EU Primary',
  },
  {
    id: 'minio',
    endpointPlaceholder: 'https://minio.internal.example.org:9000',
    defaultRegion: 'us-east-1',
    forcePathStyle: true,
    suggestedNodeId: 'minio-local-1',
    suggestedLabel: 'MinIO Self-Hosted',
  },
  {
    id: 'cloudflare-r2',
    endpointPlaceholder: 'https://<account-id>.r2.cloudflarestorage.com',
    defaultRegion: 'auto',
    forcePathStyle: true,
    suggestedNodeId: 'r2-archive',
    suggestedLabel: 'Cloudflare R2 Archive',
  },
  {
    id: 'aws-s3',
    endpointPlaceholder: 'https://s3.eu-central-1.amazonaws.com',
    defaultRegion: 'eu-central-1',
    forcePathStyle: false,
    suggestedNodeId: 'aws-eu-central',
    suggestedLabel: 'AWS S3 Frankfurt',
  },
  {
    id: 'custom',
    endpointPlaceholder: 'https://s3.example.org',
    defaultRegion: 'auto',
    forcePathStyle: true,
    suggestedNodeId: 'default',
    suggestedLabel: 'S3 Storage Node',
  },
];

export function NodeFormModal({
  open,
  editingNode,
  locale,
  saving,
  error,
  onClose,
  onSubmit,
}: NodeFormModalProps) {
  const t = createStorageTranslator(locale);
  const isEdit = Boolean(editingNode);

  const [preset, setPreset] = useState<StorageProviderPresetId>('garage');
  const [nodeId, setNodeId] = useState('');
  const [label, setLabel] = useState('');
  const [endpoint, setEndpoint] = useState('');
  const [region, setRegion] = useState('auto');
  const [bucket, setBucket] = useState('');
  const [accessKey, setAccessKey] = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [forcePathStyle, setForcePathStyle] = useState(true);
  const [isDefault, setIsDefault] = useState(false);
  const [status, setStatus] = useState<StorageNodeStatus>('ACTIVE');

  useEffect(() => {
    if (!open) return;
    if (editingNode) {
      setNodeId(editingNode.nodeId);
      setLabel(editingNode.label);
      setEndpoint(editingNode.endpoint);
      setRegion(editingNode.region);
      setBucket(editingNode.bucket);
      setAccessKey('');
      setSecretKey('');
      setForcePathStyle(editingNode.forcePathStyle);
      setIsDefault(editingNode.isDefault);
      setStatus(editingNode.status);
    } else {
      setPreset('garage');
      setNodeId('');
      setLabel('');
      setEndpoint('');
      setRegion('garage');
      setBucket('');
      setAccessKey('');
      setSecretKey('');
      setForcePathStyle(true);
      setIsDefault(false);
      setStatus('ACTIVE');
    }
  }, [open, editingNode]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, saving, onClose]);

  if (!open) return null;

  const activePresetConfig =
    PROVIDER_PRESETS.find((p) => p.id === preset) ?? PROVIDER_PRESETS[0];

  const applyPreset = (presetId: StorageProviderPresetId) => {
    setPreset(presetId);
    const cfg = PROVIDER_PRESETS.find((p) => p.id === presetId);
    if (!cfg || isEdit) return;
    setRegion(cfg.defaultRegion);
    setForcePathStyle(cfg.forcePathStyle);
    if (!nodeId.trim()) setNodeId(cfg.suggestedNodeId);
    if (!label.trim()) setLabel(cfg.suggestedLabel);
  };

  const presetLabel = (id: StorageProviderPresetId): string => {
    switch (id) {
      case 'aws-s3':
        return t('presetAws');
      case 'cloudflare-r2':
        return t('presetR2');
      case 'minio':
        return t('presetMinio');
      case 'garage':
        return t('presetGarage');
      case 'custom':
        return t('presetCustom');
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await onSubmit(
      {
        nodeId: nodeId.trim().toLowerCase(),
        label: label.trim(),
        endpoint: endpoint.trim(),
        region: region.trim() || 'auto',
        bucket: bucket.trim().toLowerCase(),
        ...(accessKey.trim() ? { accessKey: accessKey.trim() } : {}),
        ...(secretKey.trim() ? { secretKey: secretKey.trim() } : {}),
        forcePathStyle,
        isDefault,
        status,
      },
      isEdit
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="storage-node-modal-title"
    >
      <div className="w-full max-w-2xl rounded-lg border border-sl-border bg-sl-surface shadow-2xl">
        <div className="flex items-center justify-between border-b border-sl-border px-6 py-4">
          <h2
            id="storage-node-modal-title"
            className="font-display text-base font-semibold text-sl-heading"
          >
            {isEdit ? `${t('editNode')}: ${editingNode?.nodeId}` : t('addNode')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label={t('cancel')}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-sl-muted transition-colors hover:bg-sl-elevated hover:text-sl-heading focus-visible:outline-2 focus-visible:outline-sl-accent"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-5 p-6">
          {!isEdit && (
            <div className="space-y-2">
              <span className="block text-xs font-medium text-sl-muted">
                {t('presetLabel')}
              </span>
              <div className="flex flex-wrap items-center gap-1 rounded-lg bg-sl-canvas p-1 border border-sl-border">
                {PROVIDER_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => applyPreset(p.id)}
                    className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      preset === p.id
                        ? 'bg-sl-elevated text-sl-heading'
                        : 'text-sl-muted hover:text-sl-primary'
                    }`}
                  >
                    {presetLabel(p.id)}
                  </button>
                ))}
              </div>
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

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="s3-node-id"
                className="mb-1.5 block text-xs font-medium text-sl-primary"
              >
                {t('fieldNodeId')}
              </label>
              <input
                id="s3-node-id"
                type="text"
                required
                disabled={isEdit || saving}
                value={nodeId}
                onChange={(e) => setNodeId(e.target.value)}
                placeholder={activePresetConfig.suggestedNodeId}
                className="w-full rounded-md border border-sl-border bg-sl-canvas px-3 py-2 font-mono text-xs text-sl-primary placeholder:text-sl-subtle focus:border-sl-accent focus:outline-none disabled:opacity-60"
              />
              <p className="mt-1 text-[11px] text-sl-muted">{t('fieldNodeIdHint')}</p>
            </div>

            <div>
              <label
                htmlFor="s3-node-label"
                className="mb-1.5 block text-xs font-medium text-sl-primary"
              >
                {t('fieldLabel')}
              </label>
              <input
                id="s3-node-label"
                type="text"
                required
                disabled={saving}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={activePresetConfig.suggestedLabel}
                className="w-full rounded-md border border-sl-border bg-sl-canvas px-3 py-2 text-xs text-sl-primary placeholder:text-sl-subtle focus:border-sl-accent focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label
                htmlFor="s3-endpoint"
                className="mb-1.5 block text-xs font-medium text-sl-primary"
              >
                {t('fieldEndpoint')}
              </label>
              <input
                id="s3-endpoint"
                type="url"
                required
                disabled={saving}
                value={endpoint}
                onChange={(e) => setEndpoint(e.target.value)}
                placeholder={activePresetConfig.endpointPlaceholder}
                className="w-full rounded-md border border-sl-border bg-sl-canvas px-3 py-2 font-mono text-xs text-sl-primary placeholder:text-sl-subtle focus:border-sl-accent focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="s3-region"
                className="mb-1.5 block text-xs font-medium text-sl-primary"
              >
                {t('fieldRegion')}
              </label>
              <input
                id="s3-region"
                type="text"
                required
                disabled={saving}
                value={region}
                onChange={(e) => setRegion(e.target.value)}
                placeholder="auto"
                className="w-full rounded-md border border-sl-border bg-sl-canvas px-3 py-2 font-mono text-xs text-sl-primary placeholder:text-sl-subtle focus:border-sl-accent focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="s3-bucket"
                className="mb-1.5 block text-xs font-medium text-sl-primary"
              >
                {t('fieldBucket')}
              </label>
              <input
                id="s3-bucket"
                type="text"
                required
                disabled={saving}
                value={bucket}
                onChange={(e) => setBucket(e.target.value)}
                placeholder="sidelineos-media"
                className="w-full rounded-md border border-sl-border bg-sl-canvas px-3 py-2 font-mono text-xs text-sl-primary placeholder:text-sl-subtle focus:border-sl-accent focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="s3-status"
                className="mb-1.5 block text-xs font-medium text-sl-primary"
              >
                {t('fieldStatus')}
              </label>
              <select
                id="s3-status"
                disabled={saving}
                value={status}
                onChange={(e) => setStatus(e.target.value as StorageNodeStatus)}
                className="w-full rounded-md border border-sl-border bg-sl-canvas px-3 py-2 text-xs text-sl-primary focus:border-sl-accent focus:outline-none"
              >
                <option value="ACTIVE">{t('statusActive')}</option>
                <option value="DRAINING">{t('statusDraining')}</option>
                <option value="READONLY">{t('statusReadonly')}</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 border-t border-sl-border pt-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="s3-access-key"
                className="mb-1.5 block text-xs font-medium text-sl-primary"
              >
                {t('fieldAccessKey')}
              </label>
              <input
                id="s3-access-key"
                type="text"
                autoComplete="off"
                required={!isEdit}
                disabled={saving}
                value={accessKey}
                onChange={(e) => setAccessKey(e.target.value)}
                placeholder={isEdit ? editingNode?.accessKeyMasked : 'AKIA... / GK...'}
                className="w-full rounded-md border border-sl-border bg-sl-canvas px-3 py-2 font-mono text-xs text-sl-primary placeholder:text-sl-subtle focus:border-sl-accent focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="s3-secret-key"
                className="mb-1.5 block text-xs font-medium text-sl-primary"
              >
                {t('fieldSecretKey')}
              </label>
              <input
                id="s3-secret-key"
                type="password"
                autoComplete="new-password"
                required={!isEdit}
                disabled={saving}
                value={secretKey}
                onChange={(e) => setSecretKey(e.target.value)}
                placeholder={isEdit ? '••••••••••••••••' : 'Secret Access Key'}
                className="w-full rounded-md border border-sl-border bg-sl-canvas px-3 py-2 font-mono text-xs text-sl-primary placeholder:text-sl-subtle focus:border-sl-accent focus:outline-none"
              />
            </div>

            {isEdit && (
              <p className="sm:col-span-2 text-[11px] text-sl-muted">
                {t('fieldSecretKeepHint')}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-2.5 border-t border-sl-border pt-4">
            <label className="flex cursor-pointer items-center gap-2.5 text-xs text-sl-primary">
              <input
                type="checkbox"
                checked={forcePathStyle}
                disabled={saving}
                onChange={(e) => setForcePathStyle(e.target.checked)}
                className="h-4 w-4 rounded border-sl-border bg-sl-canvas accent-sl-accent"
              />
              <span>{t('fieldForcePathStyle')}</span>
            </label>

            <label className="flex cursor-pointer items-center gap-2.5 text-xs text-sl-primary">
              <input
                type="checkbox"
                checked={isDefault}
                disabled={saving}
                onChange={(e) => setIsDefault(e.target.checked)}
                className="h-4 w-4 rounded border-sl-border bg-sl-canvas accent-sl-accent"
              />
              <span>{t('fieldIsDefault')}</span>
            </label>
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
              {isEdit ? t('saveNode') : t('createNode')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
