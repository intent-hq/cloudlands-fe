import { describe, expect, it } from 'vitest';
import {
  browserPageCaptureFor,
  browserPageFocused,
  parseImageDataUrl,
  registerBrowserPageCapture,
  type BrowserPageCapture,
} from './browser-page-capture';

function page(tabId: string, workspaceId = 'ws-1'): BrowserPageCapture {
  return { tabId, workspaceId, capture: async () => 'data:image/png;base64,AA==' };
}

describe('browser page capture registry', () => {
  it('offers only pages of the asked workspace', () => {
    const offA = registerBrowserPageCapture(page('a', 'ws-1'));
    const offB = registerBrowserPageCapture(page('b', 'ws-2'));
    expect(browserPageCaptureFor('ws-1')?.tabId).toBe('a');
    expect(browserPageCaptureFor('ws-2')?.tabId).toBe('b');
    expect(browserPageCaptureFor('ws-3')).toBeUndefined();
    expect(browserPageCaptureFor(undefined)).toBeUndefined();
    offA();
    offB();
    expect(browserPageCaptureFor('ws-1')).toBeUndefined();
  });

  it('prefers the most recently focused page', () => {
    const offA = registerBrowserPageCapture(page('a'));
    const offB = registerBrowserPageCapture(page('b'));
    expect(browserPageCaptureFor('ws-1')?.tabId).toBe('a');
    browserPageFocused('b');
    expect(browserPageCaptureFor('ws-1')?.tabId).toBe('b');
    browserPageFocused('a');
    expect(browserPageCaptureFor('ws-1')?.tabId).toBe('a');
    offA();
    expect(browserPageCaptureFor('ws-1')?.tabId).toBe('b');
    offB();
  });

  it('ignores a stale unregister after the tab registered again', () => {
    const first = registerBrowserPageCapture(page('a'));
    const second = page('a');
    const off = registerBrowserPageCapture(second);
    first();
    expect(browserPageCaptureFor('ws-1')).toBe(second);
    off();
    expect(browserPageCaptureFor('ws-1')).toBeUndefined();
  });
});

describe('parseImageDataUrl', () => {
  it('splits an image data URL', () => {
    expect(parseImageDataUrl('data:image/png;base64,iVBOR==')).toEqual({
      mimeType: 'image/png',
      base64: 'iVBOR==',
    });
  });

  it('rejects non-image or empty data URLs', () => {
    expect(() => parseImageDataUrl('data:text/plain;base64,AA==')).toThrow();
    expect(() => parseImageDataUrl('data:image/gif;base64,AA==')).toThrow();
    expect(() => parseImageDataUrl('data:image/png;base64,')).toThrow();
    expect(() => parseImageDataUrl('')).toThrow();
  });
});
