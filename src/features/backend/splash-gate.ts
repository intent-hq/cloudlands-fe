/**
 * Startup splash dismissal gating.
 *
 * The `#splash` element in `app.html` hides on Svelte mount today, before the
 * daemon connection is up — the first-rendered UI can fire probes against a
 * dead socket. This gates the dismissal on the backend actually being
 * reachable, with bounded fallbacks so the splash never outlives its budget:
 *
 * - Non-Electron (browser/test/mock) environments have no `window.electronAPI`
 *   bridge to a daemon, so they dismiss immediately — same as today.
 * - Electron: check the current status via `backend:get-status`, then listen
 *   for `BACKEND.STATUS` pushes. Dismiss as soon as status is `'connected'`.
 * - `sidecarStartupFailed` (reported by either the initial check or a status
 *   push) dismisses immediately so the daemon-loss / startup-failure UI is
 *   visible instead of stalling behind the splash.
 * - `settleOnConnectFailure` ignores failed dials while `sidecarStarting`: the
 *   app-managed intentd has not bound its socket yet (intent-hq/intent#10525).
 * - A bounded fallback timer (`timeoutMs`, default ~10s) dismisses
 *   unconditionally, so a daemon that never connects and never reports a
 *   startup failure can't leave an eternal splash.
 */
import { IPC_CHANNELS } from '$shared/ipc-registry';

const BACKEND = IPC_CHANNELS.BACKEND;

/** Bounded fallback so a dead/never-connecting daemon can't strand the splash. */
export const SPLASH_FALLBACK_TIMEOUT_MS = 10_000;

interface SplashGateStatusPayload {
  status: string;
  sidecarStartupFailed?: boolean;
  /** The daemon is starting or failed to start; the app shows its own screen. */
  daemonStartup?: unknown;
  /** Dial retries since the last connect; above zero once an attempt has failed. */
  reconnectAttempts?: number;
  /** The app-managed intentd is still launching, so failed dials are expected. */
  sidecarStarting?: boolean;
}

export interface StartSplashGateOptions {
  /** Overrides the auto-detected `window.electronAPI`; pass `null` to force the non-Electron path. */
  api?: Window['electronAPI'] | null;
  /** Overrides `SPLASH_FALLBACK_TIMEOUT_MS`. */
  timeoutMs?: number;
  /**
   * Also settle once a connection attempt has failed, so the app's own
   * cannot-connect screen shows instead of waiting out the fallback.
   */
  settleOnConnectFailure?: boolean;
}

function shouldDismiss(
  payload: SplashGateStatusPayload | null | undefined,
  settleOnConnectFailure: boolean,
): boolean {
  if (!payload) return false;
  if (payload.status === 'connected' || payload.daemonStartup || payload.sidecarStartupFailed) {
    return true;
  }
  return (
    settleOnConnectFailure &&
    !payload.sidecarStarting &&
    (payload.status === 'disconnected' || (payload.reconnectAttempts ?? 0) > 0)
  );
}

/**
 * Start gating the splash's dismissal on backend connectivity.
 *
 * Calls `dismiss` at most once. Returns a cleanup function that removes the
 * status listener and clears the fallback timer — call it on unmount so a
 * late resolution/timer firing after teardown never calls `dismiss` again.
 */
export function startSplashGate(
  dismiss: () => void,
  options: StartSplashGateOptions = {},
): () => void {
  const api =
    options.api !== undefined
      ? options.api
      : typeof window !== 'undefined'
        ? window.electronAPI
        : undefined;
  const timeoutMs = options.timeoutMs ?? SPLASH_FALLBACK_TIMEOUT_MS;
  const settleOnConnectFailure = options.settleOnConnectFailure ?? false;

  if (!api) {
    // Non-Electron (browser/test/mock) — dismiss immediately, as today.
    dismiss();
    return () => {};
  }
  const bridge = api;

  let settled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let listenerId: string | null = null;

  const statusListener = (payload: SplashGateStatusPayload) => {
    if (shouldDismiss(payload, settleOnConnectFailure)) finish();
  };

  function finish(): void {
    if (settled) return;
    settled = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (listenerId) {
      bridge.offById(BACKEND.STATUS, listenerId);
      listenerId = null;
    }
    dismiss();
  }

  listenerId = bridge.on(BACKEND.STATUS, statusListener);
  timer = setTimeout(finish, timeoutMs);

  void bridge
    .invoke(BACKEND.GET_STATUS)
    .then((result: SplashGateStatusPayload) => {
      if (shouldDismiss(result, settleOnConnectFailure)) finish();
    })
    .catch(() => {
      // Bridge not ready yet — the BACKEND.STATUS listener and fallback timer converge.
    });

  return () => {
    if (settled) return;
    settled = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (listenerId) {
      bridge.offById(BACKEND.STATUS, listenerId);
      listenerId = null;
    }
  };
}

/**
 * Removes the faded splash even when `transitionend` never fires: a page that
 * paints no frames (hidden tab, covered window) never runs the 150 ms fade, and
 * the splash then covered the mounted app. @internal Exported for tests.
 */
export const SPLASH_REMOVE_FALLBACK_MS = 1_000;

/** Fade out and remove the static splash element once its transition completes. */
export function dismissSplashElement(splash: HTMLElement | null): void {
  if (!splash) return;
  splash.classList.add('mounted');
  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    clearTimeout(fallback);
    splash.remove();
  };
  const fallback = setTimeout(remove, SPLASH_REMOVE_FALLBACK_MS);
  splash.addEventListener('transitionend', remove, { once: true });
}

/**
 * Wires the `#splash` DOM element's fade-out/removal to {@link startSplashGate}.
 *
 * Extracted from `+layout.svelte`'s `onMount` so the exact dismissal wiring —
 * add `.mounted`, remove the element once its fade transition ends — has unit
 * coverage independent of rendering the full root layout. Returns a no-op
 * cleanup if `splash` is `null` (element missing from the DOM).
 */
export function wireSplashGate(
  splash: HTMLElement | null,
  options?: StartSplashGateOptions,
): () => void {
  if (!splash) return () => {};
  return startSplashGate(() => dismissSplashElement(splash), options);
}
