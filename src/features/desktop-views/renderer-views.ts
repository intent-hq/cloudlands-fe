import { desktopView, type DesktopViewId } from '$shared/desktop-views';
import InstalledHome from './InstalledHome.svelte';
import StandardHome from './StandardHome.svelte';

import BenchShell from '$features/desktop-views/InstalledShell.svelte';
const shells = {
  installed: { Home: InstalledHome, Workspace: null },
  standard: { Home: StandardHome, Workspace: null },
  bench: { Home: BenchShell, Workspace: BenchShell },
} as const;

export function rendererView(id?: DesktopViewId) {
  const descriptor = desktopView(id);
  return {
    ...descriptor,
    ...shells[descriptor.shell],
    workspaceSidebar: descriptor.sidebar === 'workspaces',
  };
}
