import { contextBridge, ipcRenderer } from 'electron';

// Preload of the host-owned chrome of a level 3 Intent app window (Labs;
// `docs/protocol/methods/apps.md` → "Install approval dialog (host contract)",
// "Window chrome"). The chrome is the window's own web contents; the app runs in
// a child view and cannot draw over it or reach it. It shows the permission
// pill, Revoke & Close, exec prompts and secret inputs. A sandboxed preload
// cannot require app modules, so the channel names are literal; a test checks
// them against IPC_CHANNELS.INTENT_APP. Main accepts CHROME_INVOKE only from this
// window's chrome contents.
const INVOKE = 'intent-app-chrome:invoke';
const STATE = 'intent-app-chrome:state';

type StateListener = (state: unknown) => void;

let listener: StateListener | null = null;
let last: unknown = null;

ipcRenderer.on(STATE, (_event, state: unknown) => {
  last = state;
  listener?.(state);
});

const api = {
  /** One chrome action (`revoke-and-close`, `respond-permission`, `provide-secret`, `dismiss-secret`). */
  invoke(action: string, payload?: unknown): Promise<unknown> {
    return ipcRenderer.invoke(INVOKE, { action, payload });
  },
  /** The page's one state listener; it gets the last state at once. */
  onState(next: StateListener): void {
    listener = next;
    if (last !== null) next(last);
  },
};

contextBridge.exposeInMainWorld('intentAppChrome', api);
