import type { PluginManifest } from '@sidelineos/plugin-sdk';
import rawManifest from '../plugin.json';

export const manifest: PluginManifest = rawManifest as unknown as PluginManifest;

export default manifest;
