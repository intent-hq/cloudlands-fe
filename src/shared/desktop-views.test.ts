import { afterEach, describe, expect, it } from 'vitest';
import {
  desktopView,
  desktopViews,
  setInstalledViews,
  routeForView,
  viewFromRoute,
} from './desktop-views';

import { benchInstallation } from './bench-installation.fixture';
describe('desktop views', () => {
  it('limits the native shell to the official package and registers one entry after approval', () => {
    setInstalledViews([
      { ...benchInstallation, repository: 'https://github.com/example/intent-bench' },
    ]);
    expect(viewFromRoute('/?bench=1')).toBe('default');
    setInstalledViews([{ ...benchInstallation, shellDigest: undefined }]);
    expect(desktopView('bench').id).toBe('default');
    setInstalledViews([benchInstallation]);
    expect(viewFromRoute('/?bench=1')).toBe('bench');
    expect(desktopView('bench').label()).toBe(benchInstallation.name);
    setInstalledViews([{ ...benchInstallation, name: 'Research' }]);
    expect(desktopView('bench').label()).toBe('Research');
    expect(desktopView('bench').sidebar).toBe('workspaces');
    expect(desktopViews.map((v) => v.id)).toEqual(['default', 'bench']);
    setInstalledViews([]);
    expect(desktopView('bench').id).toBe('default');
    expect(desktopView('intent-bench').id).toBe('default');
  });
  afterEach(() => setInstalledViews([]));

  it('registers installed views for routing and removes stale registrations', () => {
    setInstalledViews([
      {
        id: 'team-board',
        name: 'Team board',
        version: '1.0.0',
        sdkVersion: 1,
        permissions: [],
        repository: 'https://github.com/example/board',
        autoUpdate: false,
        canRollback: false,
      },
    ]);
    expect(desktopView('team-board').shell).toBe('installed');
    const route = routeForView('/workspace/a?thread=b#note', 'team-board');
    expect(viewFromRoute(route)).toBe('team-board');
    expect(routeForView(route, 'default')).toBe('/workspace/a?thread=b#note');
    setInstalledViews([]);
    expect(viewFromRoute(route)).toBe('default');
  });

  it('falls back for unknown views', () => {
    expect(viewFromRoute('/?desktopView=unknown')).toBe('default');
    expect(desktopView('constructor').id).toBe('default');
    expect(viewFromRoute('/#?bench=1')).toBe('default');
  });

  it.each(desktopViews)('round trips $id without losing workspace navigation', ({ id }) => {
    const url = '/workspace/a?thread=one&thread=two#note';
    const route = routeForView(url, id);
    expect(viewFromRoute(route)).toBe(id);
    expect(routeForView(route, id)).toBe(route);
    expect(routeForView(route, 'default')).toBe(url);
  });

  it('clears conflicting view parameters and preserves untouched routes', () => {
    expect(routeForView('/?desktopView=x&bench=1#foo', 'default')).toBe('/#foo');
    expect(routeForView('/?q=a%20b', 'default')).toBe('/?q=a%20b');
  });
});

it('routes each approved custom shell independently of Bench', async () => {
  const { trustedShellDigest } = await import('./desktop-views');
  const other = {
    ...benchInstallation,
    desktopShell: 'custom' as const,
    id: 'team-board',
    name: 'Team Board',
    repository: 'https://github.com/team/board',
    permissions: [],
    shellDigest: 'b'.repeat(64),
  };
  const views = [benchInstallation, other];
  try {
    setInstalledViews(views);
    expect(viewFromRoute(routeForView('/home', 'team-board'))).toBe('team-board');
    expect(desktopView('team-board').sidebar).toBe('workspaces');
    expect(trustedShellDigest(views, 'team-board')).toBe(other.shellDigest);
    expect(trustedShellDigest(views, 'bench')).toBe(benchInstallation.shellDigest);
    setInstalledViews([other]);
    expect(desktopView('bench').id).toBe('default');
    expect(desktopView('team-board').id).toBe('team-board');
  } finally {
    setInstalledViews([]);
  }
});
