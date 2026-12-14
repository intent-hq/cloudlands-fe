/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';
import { onWindowScrimChange, windowScrimColors } from '$lib/utils/window-scrim';

const mocks = vi.hoisted(() => ({
  radialPrompt: {
    open: false,
    suggestions: [] as string[],
    prompts: ['Continue'],
    sector: null as number | null,
  },
}));

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  return createAppStoreMockModule({
    state: () => ({
      hardwareConsole: {
        radialPrompt: { ...mocks.radialPrompt },
      },
    }),
  });
});

import RadialPromptPickerOverlay from '../RadialPromptPickerOverlay.svelte';
import { store as appStore } from '$store/renderer/store';

function emitState() {
  (appStore as unknown as { emitState: () => void }).emitState();
}

beforeEach(() => {
  mocks.radialPrompt = {
    open: false,
    suggestions: [],
    prompts: ['Continue'],
    sector: null,
  };
});

afterEach(cleanup);

describe('RadialPromptPickerOverlay window scrim', () => {
  it('is a window scrim while open, and stops as soon as it closes', async () => {
    render(RadialPromptPickerOverlay);
    expect(windowScrimColors()).toHaveLength(0);

    mocks.radialPrompt.open = true;
    emitState();
    await waitFor(() => expect(windowScrimColors()).toHaveLength(1));

    mocks.radialPrompt.open = false;
    emitState();
    await tick();
    expect(windowScrimColors()).toHaveLength(0);
  });

  it('does not re-register the window scrim when the highlighted sector changes', async () => {
    mocks.radialPrompt.open = true;
    mocks.radialPrompt.sector = 0;
    render(RadialPromptPickerOverlay);
    await waitFor(() => expect(windowScrimColors()).toHaveLength(1));

    const listener = vi.fn();
    const unsubscribe = onWindowScrimChange(listener);
    try {
      mocks.radialPrompt.sector = 1;
      emitState();
      await tick();
      expect(listener).not.toHaveBeenCalled();
      expect(windowScrimColors()).toHaveLength(1);
    } finally {
      unsubscribe();
    }
  });
});
