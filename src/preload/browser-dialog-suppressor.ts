import { contextBridge } from 'electron';

/**
 * Runs in the page's main world (serialized by executeInMainWorld): it must
 * not reference anything outside its own body.
 */
export function installBrowserDialogSuppressor(root: unknown = globalThis): void {
  const patchWindow = (win: any): void => {
    if (!win || win.__intentDialogSuppressorInstalled) return;
    try {
      Object.defineProperty(win, '__intentDialogSuppressorInstalled', {
        value: true,
        configurable: false,
        enumerable: false,
        writable: false,
      });
    } catch {
      return;
    }

    const formatMessage = (msg: unknown): string => (msg === undefined ? '' : String(msg));
    const defineMethod = (name: string, fn: (...args: any[]) => unknown): void => {
      try {
        Object.defineProperty(win, name, {
          value: fn,
          writable: true,
          configurable: true,
        });
      } catch {
        try {
          win[name] = fn;
        } catch {
          // Ignore non-writable window targets.
        }
      }
    };

    defineMethod('alert', function alert(message?: unknown): void {
      console.warn('[Intent] Suppressed window.alert():', formatMessage(message));
    });
    defineMethod('confirm', function confirm(message?: unknown): boolean {
      console.warn('[Intent] Suppressed window.confirm():', formatMessage(message));
      return false;
    });
    defineMethod('prompt', function prompt(message?: unknown, _defaultValue?: unknown): null {
      console.warn('[Intent] Suppressed window.prompt():', formatMessage(message));
      return null;
    });

    const iframeProto = win.HTMLIFrameElement?.prototype;
    const contentWindowDesc = iframeProto
      ? Object.getOwnPropertyDescriptor(iframeProto, 'contentWindow')
      : undefined;
    if (contentWindowDesc?.get) {
      const nativeGet = contentWindowDesc.get;
      try {
        Object.defineProperty(iframeProto, 'contentWindow', {
          configurable: true,
          enumerable: contentWindowDesc.enumerable ?? true,
          get() {
            const child = nativeGet.call(this);
            if (child) {
              try {
                patchWindow(child);
              } catch {
                // Cross-origin frame: covered by its own session frame preload.
              }
            }
            return child;
          },
        });
      } catch {
        // Ignore if non-configurable.
      }
    }
  };

  patchWindow(root);
}

contextBridge.executeInMainWorld({ func: installBrowserDialogSuppressor });
