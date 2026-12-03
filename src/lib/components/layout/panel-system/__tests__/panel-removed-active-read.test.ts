/** @vitest-environment jsdom */
import { cleanup, render } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import type { PanelState } from '$store/renderer/slices/panel-layout/panel-layout-types';
import { readActiveProbes, resetActiveProbes } from './mocks/active-probe';

const readable = <T>(value: T) => ({
  subscribe(run: (current: T) => void) {
    run(value);
    return () => {};
  },
});

vi.mock('$store/renderer/store', async () => ({
  store: (await import('$store/renderer/utils/test-helpers/selector-runtime')).withSelectorRuntime({
    dispatch: vi.fn(),
    state: {},
  }),
}));
vi.mock('$store/renderer/slices/tab-state/tab-state-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/tab-state/tab-state-selectors')
  >()),
  selectIsDragging: () => readable(false),
}));
vi.mock('../PanelTabBar.svelte', async () => ({
  default: (await import('./mocks/PanelFocusHeader.svelte')).default,
}));
vi.mock('../PanelContentRenderer.svelte', async () => ({
  default: (await import('./mocks/ActiveProbeContent.svelte')).default,
}));
vi.mock('../PanelEmptyState.svelte', async () => ({
  default: (await import('./mocks/PanelFocusContent.svelte')).default,
}));

import PanelRemovalHarness from './mocks/PanelRemovalHarness.svelte';

const panel: PanelState = {
  id: 'closing',
  tabs: [
    { id: 'agent', type: 'agent', title: 'Agent', closable: true },
    { id: 'note', type: 'note', title: 'Note', closable: true },
  ],
  activeTabId: 'agent',
};

afterEach(() => {
  cleanup();
  resetActiveProbes();
});

describe('panel removed from the layout', () => {
  it('keeps tab activity readable until the parent unmounts the panel', () => {
    const view = render(PanelRemovalHarness, { props: { initialPanel: panel } });
    expect(readActiveProbes()).toEqual([true]);

    // A synchronous reader (store subscriber, event handler) can run after the
    // layout drops the panel but before the parent's `{#if panel}` tears it down.
    view.component.removePanel();
    expect(readActiveProbes()).toEqual([true]);

    flushSync();
    expect(view.container.querySelector('[data-active-probe]')).toBeNull();
  });
});
