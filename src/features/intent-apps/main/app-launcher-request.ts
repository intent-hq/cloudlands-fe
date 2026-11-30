/**
 * The Apps launcher asked for from outside the app (`intent --open-app-launcher`,
 * the Intent OS top bar's Apps button). Main brings the most recent frame
 * forward and keeps the request until that frame's shown renderer takes it:
 * the renderer asks on main's OPEN_LAUNCHER hint and once when it mounts, so a
 * request made while the app starts waits for the first window.
 */
import type { BrowserWindow, WebContents } from 'electron';

/** @internal Exported for tests. */
export interface LauncherWindows {
  /** The focused frame, else the most recently focused one; null with no frame. */
  target(): BrowserWindow | null;
  shownRenderer(window: BrowserWindow): WebContents;
  isShownRenderer(window: BrowserWindow, sender: WebContents): boolean;
}

/** @internal Exported for tests. */
export class AppLauncherRequests {
  private pending = false;

  constructor(
    private readonly windows: LauncherWindows,
    private readonly openLauncherChannel: string,
  ) {}

  /** Bring the target frame forward and ask its shown renderer to take the request. */
  request(): void {
    this.pending = true;
    const window = this.windows.target();
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    try {
      this.windows.shownRenderer(window).send(this.openLauncherChannel);
    } catch {
      // The renderer takes the request when it mounts.
    }
  }

  /** True once per request, for the shown renderer of the target frame only. */
  take(sender: WebContents): boolean {
    if (!this.pending) return false;
    const window = this.windows.target();
    if (!window || window.isDestroyed() || !this.windows.isShownRenderer(window, sender)) {
      return false;
    }
    this.pending = false;
    return true;
  }
}

let requests: AppLauncherRequests | null = null;
let requestedEarly = false;
let setup: Promise<void> | null = null;

/**
 * Register the take handler; call once with the other Intent apps handlers.
 * Electron modules load here, so tests of the class above need no Electron.
 */
export function setupAppLauncherIPC(): Promise<void> {
  setup ??= registerLauncherIPC();
  return setup;
}

async function registerLauncherIPC(): Promise<void> {
  const [{ ipcMain }, { IPC_CHANNELS }, frames, backend] = await Promise.all([
    import('electron'),
    import('../../../shared/ipc-registry'),
    import('../../../main/frames'),
    import('../../../main/window-backend'),
  ]);
  const channels = IPC_CHANNELS.INTENT_APPS;
  const created = new AppLauncherRequests(
    {
      target: () => frames.mostRecentFrame(),
      shownRenderer: (window) => backend.getShownRendererWebContents(window),
      isShownRenderer: (window, sender) => backend.isShownRenderer(window, sender),
    },
    channels.OPEN_LAUNCHER,
  );
  requests = created;
  ipcMain.handle(channels.TAKE_LAUNCHER_REQUEST, (event) => created.take(event.sender));
  if (requestedEarly) created.request();
}

/** `--open-app-launcher`: open the Apps launcher in the most recent window. */
export function requestOpenAppLauncher(): void {
  if (requests) requests.request();
  else requestedEarly = true;
}
