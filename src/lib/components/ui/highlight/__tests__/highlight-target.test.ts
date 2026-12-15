/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';

const mockHarness = vi.hoisted(() => ({
  initialized: true,
  state: { uiHighlight: { activeById: {}, durationMsById: {} } } as any,
  subscribeCount: 0,
  unsubscribeCount: 0,
  emitState: () => {},
}));

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMock, createStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  const baseStore = createAppStoreMock({
    state: () => {
      if (!mockHarness.initialized) throw new Error('Store not initialized');
      return mockHarness.state;
    },
  });
  mockHarness.emitState = baseStore.emitState;

  const originalGetReadableState = baseStore.getReadableState.bind(baseStore);
  baseStore.getReadableState = () => {
    if (!mockHarness.initialized) throw new Error('Store not initialized');
    const readable = originalGetReadableState();
    return {
      subscribe(listener: (state: any) => void) {
        mockHarness.subscribeCount++;
        const unsubscribe = readable.subscribe(listener);
        return () => {
          mockHarness.unsubscribeCount++;
          unsubscribe();
        };
      },
    };
  };

  return createStoreMockModule(baseStore);
});

import { highlightTarget } from '../highlight-target';

afterEach(() => {
  mockHarness.initialized = true;
  mockHarness.state = { uiHighlight: { activeById: {}, durationMsById: {} } };
  mockHarness.subscribeCount = 0;
  mockHarness.unsubscribeCount = 0;
  vi.restoreAllMocks();
});

describe('highlightTarget action', () => {
  it('uses zero setInterval timers and shares one store subscription across targets', () => {
    const intervalSpy = vi.spyOn(globalThis, 'setInterval');
    const el1 = document.createElement('div');
    const el2 = document.createElement('div');
    const elEmpty = document.createElement('div');

    // Empty highlightId registers nothing and does not subscribe to the store
    const emptyAction = highlightTarget(elEmpty, { id: '' });
    expect(mockHarness.subscribeCount).toBe(0);
    expect(intervalSpy).not.toHaveBeenCalled();

    const action1 = highlightTarget(el1, { id: 'appearance' });
    const action2 = highlightTarget(el2, { id: 'updates' });
    expect(mockHarness.subscribeCount).toBe(1);
    expect(intervalSpy).not.toHaveBeenCalled();

    // Unrelated store updates do not pulse either element
    mockHarness.state = {
      ...mockHarness.state,
      unrelatedSlice: { count: 1 },
    };
    mockHarness.emitState();
    // eslint-disable-next-line intent/no-class-name-assertions-in-tests -- ui-highlight-pulse-ring is the sole DOM contract of highlightTarget
    expect(el1.classList.contains('ui-highlight-pulse-ring')).toBe(false);
    // eslint-disable-next-line intent/no-class-name-assertions-in-tests -- ui-highlight-pulse-ring is the sole DOM contract of highlightTarget
    expect(el2.classList.contains('ui-highlight-pulse-ring')).toBe(false);

    // Highlighting 'appearance' pulses only el1
    mockHarness.state = {
      uiHighlight: {
        activeById: { appearance: 1 },
        durationMsById: { appearance: 500 },
      },
    };
    mockHarness.emitState();
    // eslint-disable-next-line intent/no-class-name-assertions-in-tests -- ui-highlight-pulse-ring is the sole DOM contract of highlightTarget
    expect(el1.classList.contains('ui-highlight-pulse-ring')).toBe(true);
    // eslint-disable-next-line intent/no-class-name-assertions-in-tests -- ui-highlight-pulse-ring is the sole DOM contract of highlightTarget
    expect(el2.classList.contains('ui-highlight-pulse-ring')).toBe(false);

    // Updating id re-keys cleanly; destroying all targets tears down the singleton subscription
    action2.update({ id: 'developer' });
    mockHarness.state = {
      uiHighlight: {
        activeById: { appearance: 1, developer: 2 },
        durationMsById: { developer: 500 },
      },
    };
    mockHarness.emitState();
    // eslint-disable-next-line intent/no-class-name-assertions-in-tests -- ui-highlight-pulse-ring is the sole DOM contract of highlightTarget
    expect(el2.classList.contains('ui-highlight-pulse-ring')).toBe(true);

    emptyAction.destroy();
    action1.destroy();
    expect(mockHarness.unsubscribeCount).toBe(0);
    action2.destroy();
    expect(mockHarness.unsubscribeCount).toBe(1);
    expect(intervalSpy).not.toHaveBeenCalled();
  });

  it('fails softly when appStore is uninitialized in isolated tests', () => {
    mockHarness.initialized = false;
    const el = document.createElement('div');
    expect(() => {
      const action = highlightTarget(el, { id: 'appearance' });
      action.update({ id: 'developer' });
      action.destroy();
    }).not.toThrow();
  });
});
