import { cleanup, render } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SlideIntroHarness from './__tests__/SlideIntroHarness.svelte';

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
  vi.useRealTimers();
});

async function startIntro(onintroend?: () => void) {
  const view = render(SlideIntroHarness, { open: false, onintroend });
  await view.rerender({ open: true });
  await tick();
  return view;
}

// What Vitest's jsdom teardown leaves behind: no `window` global, and Node's own event
// classes in place of jsdom's, which jsdom's dispatchEvent rejects.
function tearDownJsdomGlobals() {
  class ForeignRealmEvent {
    constructor(readonly type: string) {}
  }
  vi.stubGlobal('window', undefined);
  vi.stubGlobal('CustomEvent', ForeignRealmEvent);
  vi.stubGlobal('Event', ForeignRealmEvent);
}

describe('unit-test Element.animate shim (src/test-setup.ts)', () => {
  it('finishes a Svelte intro while the environment is alive', async () => {
    vi.useFakeTimers();
    const onintroend = vi.fn();
    await startIntro(onintroend);
    await vi.runAllTimersAsync();
    expect(onintroend).toHaveBeenCalledOnce();
  });

  it('drops a pending finish once the jsdom environment is torn down (cloudlands-fe#5296 CI flake)', async () => {
    vi.useFakeTimers();
    await startIntro();
    tearDownJsdomGlobals();
    expect(() => vi.runOnlyPendingTimers()).not.toThrow();
  });

  it('never calls onfinish after cancel()', () => {
    vi.useFakeTimers();
    const animation = document.createElement('div').animate([], { duration: 100 });
    const onfinish = vi.fn();
    animation.onfinish = onfinish;
    animation.cancel();
    vi.runAllTimers();
    expect(onfinish).not.toHaveBeenCalled();
  });
});
