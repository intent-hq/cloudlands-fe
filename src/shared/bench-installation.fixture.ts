import type { InstalledView } from './installed-views';
export const benchInstallation: InstalledView = {
  id: 'intent-bench',
  name: 'Intent Bench',
  version: '1.0.0',
  sdkVersion: 1,
  permissions: ['workspaces.read', 'workspaces.open'],
  desktopShell: 'bench',
  shellApi: 1,
  shellDigest: 'a'.repeat(64),
  repository: 'https://github.com/intent-hq/intent-bench',
  autoUpdate: true,
  canRollback: false,
};
