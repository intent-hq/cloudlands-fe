import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  contextBridge: {
    executeInMainWorld: vi.fn(),
  },
}));

import { installBrowserDialogSuppressor } from './browser-dialog-suppressor';

describe('installBrowserDialogSuppressor', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('replaces alert, confirm, and prompt with non-blocking suppressed implementations', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const target: Record<string, unknown> = {
      alert: () => {
        throw new Error('native alert must not run');
      },
      confirm: () => {
        throw new Error('native confirm must not run');
      },
      prompt: () => {
        throw new Error('native prompt must not run');
      },
    };

    installBrowserDialogSuppressor(target);

    expect((target.alert as (m?: unknown) => unknown)('hello')).toBeUndefined();
    expect((target.confirm as (m?: unknown) => unknown)('delete?')).toBe(false);
    expect((target.prompt as (m?: unknown, d?: unknown) => unknown)('name?', 'def')).toBeNull();
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it('is idempotent when installed multiple times on the same window', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const target: Record<string, unknown> = {};

    installBrowserDialogSuppressor(target);
    const firstAlert = target.alert;
    installBrowserDialogSuppressor(target);

    expect(target.alert).toBe(firstAlert);
    expect((target.alert as () => unknown)()).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('patches same-origin iframe contentWindow lazily on access without breaking cross-origin frames', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const childWindow: Record<string, unknown> = {
      alert: () => {
        throw new Error('native child alert must not run');
      },
      confirm: () => true,
      prompt: () => 'x',
    };
    const crossOriginWindow = new Proxy(
      {},
      {
        get() {
          throw new DOMException('Blocked cross-origin access', 'SecurityError');
        },
        defineProperty() {
          throw new DOMException('Blocked cross-origin access', 'SecurityError');
        },
      },
    );

    class FakeIFrame {
      constructor(private readonly win: unknown) {}
      get contentWindow() {
        return this.win;
      }
    }

    const target: Record<string, unknown> = { HTMLIFrameElement: FakeIFrame };
    installBrowserDialogSuppressor(target);

    const sameOriginFrame = new FakeIFrame(childWindow);
    expect(
      (sameOriginFrame.contentWindow as { confirm: (m: string) => boolean }).confirm('ok?'),
    ).toBe(false);
    expect(
      (sameOriginFrame.contentWindow as { prompt: (m: string) => null }).prompt('p'),
    ).toBeNull();

    const foreignFrame = new FakeIFrame(crossOriginWindow);
    expect(() => foreignFrame.contentWindow).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
