import { definierePlugin } from '@sidelineos/plugin-sdk';
import { StorageSettingsPanels } from './components/StorageSettingsPanels';
import { manifest } from './manifest';

const plugin = definierePlugin({
  manifest,
  SettingsPanel: StorageSettingsPanels,
});

export { manifest, StorageSettingsPanels };
export default plugin;
