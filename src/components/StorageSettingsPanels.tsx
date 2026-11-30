import { useMemo } from 'react';
import type { PluginSettingsPanelProps } from '@sidelineos/plugin-sdk';
import { createStorageApiClient } from '../services/apiClient';
import { StorageNodesPanel } from './StorageNodesPanel';

/**
 * Rendert das im Manifest registrierte System-Admin-Panel `/admin/system/storage-nodes`
 * innerhalb der isolierten CSS-Root `.sideline-storage-s3-root`.
 */
export function StorageSettingsPanels({
  locale,
  apiFetch,
  onContextRefresh,
}: PluginSettingsPanelProps) {
  const api = useMemo(() => createStorageApiClient(apiFetch), [apiFetch]);

  return (
    <div className="sideline-storage-s3-root w-full max-w-6xl">
      <StorageNodesPanel
        api={api}
        locale={locale}
        onContextRefresh={onContextRefresh}
      />
    </div>
  );
}
