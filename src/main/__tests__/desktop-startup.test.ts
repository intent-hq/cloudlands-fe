import { expect, it } from 'vitest';
import { customViewsEnabled } from '../machine-rail-state';
import { startupFrames, startupView, visibleFrameMachines } from '../desktop-startup';
import { setInstalledViews } from '../../shared/desktop-views';
import { benchInstallation } from '../../shared/bench-installation.fixture';
setInstalledViews([benchInstallation]);
const frame = (route: string, id = 'local') => ({
  bounds: { x: 0, y: 0, width: 1200, height: 800 },
  selectedId: id,
  machines: [{ id, route }],
});
const regular = frame('/workspace/a');
const bench = frame('/workspace/a?bench=1');
it('preserves saved views by default and ignores invalid preferences', () => {
  expect(startupView('invalid')).toBe('restore');
  expect(startupFrames([bench, regular], 'restore')).toEqual([bench, regular]);
});
it('keeps detached tabs, HUDs and other machines intact', () => {
  const hud = frame('/hud');
  const remote = frame('/workspace/b', 'remote');
  expect(startupFrames([hud, regular, remote], 'bench')).toEqual([hud, bench, remote]);
  expect(startupFrames([bench, remote], 'default')).toEqual([regular, remote]);
});
it('adds only a missing companion and preserves the original layout', () => {
  const remote = frame('/workspace/b?bench=1', 'remote');
  const both = startupFrames([regular, remote], 'both');
  expect(both.map((f) => f.machines[0].route)).toEqual([
    '/workspace/a',
    '/workspace/a?bench=1',
    '/workspace/b?bench=1',
  ]);
  expect(startupFrames(both, 'both')).toEqual(both);
  expect(startupFrames([bench], 'both')[1].machines).toEqual(regular.machines);
  expect(startupFrames([], 'both')).toEqual([]);
});

it('hides custom views by default across all restored machines without losing other route state', () => {
  expect(customViewsEnabled()).toBe(false);
  const machines = [...bench.machines, { id: 'other', route: '/workspace/b?bench=1&x=2#note' }];
  expect(visibleFrameMachines(machines, customViewsEnabled())).toEqual([
    ...regular.machines,
    { id: 'other', route: '/workspace/b?x=2#note' },
  ]);
  expect(visibleFrameMachines(machines, true)[0].route).toBe('/workspace/a?bench=1');
});
