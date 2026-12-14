import type { InstalledView } from './installed-views';
export const benchInstallation: InstalledView = {
  id: 'intent-bench',
  name: 'Bench Navigator',
  version: '1.0.0',
  sdkVersion: 1,
  permissions: ['workspaces.read', 'workspaces.open'],
  desktopShell: 'bench',
  repository: 'https://github.com/intent-hq/intent-bench',
  autoUpdate: true,
  canRollback: false,
};
