import { isShellPackage, type InstalledView } from './installed-views';
import { desktopViewIds, type DesktopViewId } from './desktop-view-id.js';
import { m } from './paraglide/messages.js';
import { BENCH_VIEW_NOTE } from './assistant-view-context.js';

interface ViewDefinition {
  id: DesktopViewId;
  label: () => string;
  custom: boolean;
  shell: 'standard' | 'installed' | 'bench';
  sidebar: 'machine' | 'workspaces';
  persistenceKey: string;
  assistantContext?: string;
  adjacentTools: boolean;
  commands?: { toggle: () => string; open: () => string };
}

const definitions = [
  {
    id: desktopViewIds.default,
    label: () => m.desktop_startup_default(),
    custom: false,
    shell: 'standard',
    sidebar: 'machine',
    persistenceKey: 'default',
    adjacentTools: false,
  },
  {
    id: desktopViewIds.bench,
    label: () => m.bench_startup_bench(),
    custom: true,
    shell: 'bench',
    sidebar: 'workspaces',
    persistenceKey: 'bench',
    adjacentTools: true,
    commands: {
      toggle: () => m.bench_switch_view(),
      open: () => m.lib_commandPalette_openBench_command(),
    },
    assistantContext: BENCH_VIEW_NOTE,
  },
] as const satisfies readonly ViewDefinition[];

export type { DesktopViewId } from './desktop-view-id.js';
export type DesktopView = Readonly<ViewDefinition & { id: DesktopViewId }>;
export const desktopShells: readonly DesktopView[] = definitions;
export let desktopViews: readonly DesktopView[] = [definitions[0]];

export function trustedShellDigest(views: readonly InstalledView[], id = 'bench') {
  return views.find(
    (view) =>
      (view.id === 'intent-bench' ? 'bench' : view.id) === id &&
      isShellPackage(view) &&
      view.shellApi === 1 &&
      view.shellDigest,
  )?.shellDigest;
}

export function setInstalledViews(views: InstalledView[]): void {
  const bench = views.find(
    (view) =>
      view.id === 'intent-bench' && isShellPackage(view) && view.shellApi === 1 && view.shellDigest,
  );
  desktopViews = [
    definitions[0],
    ...(bench ? [{ ...definitions[1], label: () => bench.name }] : []),
    ...views
      .filter((view) => view.desktopShell === 'custom' && trustedShellDigest(views, view.id))
      .map((view): DesktopView => ({
        id: view.id,
        label: () => view.name,
        custom: true,
        shell: 'bench',
        sidebar: 'workspaces',
        persistenceKey: view.id,
        adjacentTools: true,
      })),
    ...views
      .filter((view) => !view.shellApi)
      .map((view): DesktopView => ({
        id: view.id,
        label: () => view.name,
        custom: true,
        shell: 'installed',
        sidebar: 'machine',
        persistenceKey: view.id,
        adjacentTools: false,
      })),
  ];
}

export function desktopView(id?: string | null): DesktopView {
  return desktopViews.find((view) => view.id === id) ?? definitions[0];
}

export function viewFromRoute(route: string): DesktopViewId {
  const path = route.split('#', 1)[0];
  const query = path.indexOf('?');
  if (query < 0) return 'default';
  const params = new URLSearchParams(path.slice(query + 1));
  if (params.has('desktopView')) return desktopView(params.get('desktopView')).id;
  return params.get('bench') === '1' ? desktopView('bench').id : 'default';
}

export function routeForView(route: string, id: DesktopViewId): string {
  const hash = route.indexOf('#');
  const path = hash < 0 ? route : route.slice(0, hash);
  const query = path.indexOf('?');
  const params = new URLSearchParams(query < 0 ? '' : path.slice(query + 1));
  if (id === 'default' && !params.has('bench') && !params.has('desktopView')) return route;
  params.delete('desktopView');
  params.delete('bench');
  // Older builds restore Bench windows from this query flag.
  if (id === 'bench') params.set('bench', '1');
  else if (id !== 'default') params.set('desktopView', id);
  return (
    (query < 0 ? path : path.slice(0, query)) +
    (params.size ? '?' + params : '') +
    (hash < 0 ? '' : route.slice(hash))
  );
}
