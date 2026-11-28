import { useMemo } from 'react';
import type { PluginSettingsPanelProps } from '@sidelineos/plugin-sdk';
import { createStorageApiClient } from '../services/apiClient';
import { StorageNodesPanel } from './StorageNodesPanel';
import { StorageQuotasPanel } from './StorageQuotasPanel';

/**
 * Routet die im Manifest registrierten System-Admin-Panels (`/admin/system/storage-nodes`
 * und `/admin/system/storage-quotas`) innerhalb der isolierten CSS-Root `.sideline-storage-s3-root`.
 */
export function StorageSettingsPanels({
  panelId,
  locale,
  apiFetch,
  onContextRefresh,
}: PluginSettingsPanelProps) {
  const api = useMemo(() => createStorageApiClient(apiFetch), [apiFetch]);

  return (
    <div className="sideline-storage-s3-root w-full max-w-6xl">
      {panelId === 'storage-quotas' ? (
        <StorageQuotasPanel
          api={api}
          locale={locale}
          onContextRefresh={onContextRefresh}
        />
      ) : (
        <StorageNodesPanel
          api={api}
          locale={locale}
          onContextRefresh={onContextRefresh}
        />
      )}
    </div>
  );
}
