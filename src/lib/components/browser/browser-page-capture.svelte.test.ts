import { flushSync } from 'svelte';
import { describe, expect, it } from 'vitest';
import {
  browserPageCaptureFor,
  browserPageFocused,
  registerBrowserPageCapture,
} from './browser-page-capture';

describe('browser page capture registry inside effects', () => {
  it('registers once and does not rerun the registering effect', () => {
    let runs = 0;
    const stop = $effect.root(() => {
      $effect(() => {
        runs += 1;
        const unregister = registerBrowserPageCapture({
          tabId: 'tab-effect',
          workspaceId: 'ws-effect',
          capture: async () => 'data:image/png;base64,AA==',
        });
        browserPageFocused('tab-effect');
        return unregister;
      });
    });
    flushSync();
    expect(runs).toBe(1);
    expect(browserPageCaptureFor('ws-effect')?.tabId).toBe('tab-effect');
    stop();
    expect(browserPageCaptureFor('ws-effect')).toBeUndefined();
  });
});
