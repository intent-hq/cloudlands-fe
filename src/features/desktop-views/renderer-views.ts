import type { Component, Snippet } from 'svelte';
import { desktopView, type DesktopViewId } from '$shared/desktop-views';
import InstalledHome from './InstalledHome.svelte';
import StandardHome from './StandardHome.svelte';

interface ViewShell {
  Home: Component;
  Workspace: Component<
    {
      workspaceId: string;
      active: boolean;
      loading: boolean;
      showingWorkspace: boolean;
      children: Snippet;
    },
    Record<never, never>,
    'showingWorkspace'
  > | null;
}
const shells: Record<ReturnType<typeof desktopView>['shell'], ViewShell> = {
  installed: { Home: InstalledHome, Workspace: null },
  standard: { Home: StandardHome, Workspace: null },
} as const;

export function rendererView(id?: DesktopViewId) {
  const descriptor = desktopView(id);
  return {
    ...descriptor,
    ...shells[descriptor.shell],
    workspaceSidebar: descriptor.sidebar === 'workspaces',
  };
}
