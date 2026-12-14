import { collectCustomWorkspaceLabels } from '$store/renderer/slices/sidebar-nav/workspace-labels';
import { expect, it } from 'vitest';
import { benchLabelItems } from './bench-labels';

it('combines machine labels and keeps label names separate from commands', () => {
  const items = benchLabelItems(
    collectCustomWorkspaceLabels(['Team', 'team', 'pinned', 'mute']),
    'team',
  );
  expect(items.map((item) => item.id)).toEqual([
    'label-new',
    'label-clear',
    'label:mute',
    'label:Team',
  ]);
  expect(items.at(-1)).toMatchObject({ checked: true });
  expect(benchLabelItems([], null).map((item) => item.id)).toEqual(['label-new']);
});
