/**
 * Boot-route facts for the backend-derived setup gate.
 *
 * Fresh windows boot at the workspace bootstrap route ('/workspace/new'),
 * which renders the full-page onboarding, and Home can boot at '/'.
 * Whether onboarding is actually appropriate depends on the connected
 * backend — it needs first-run setup only when it has no workspaces AND no
 * ready providers (`selectBackendSetupGate`) — and that decision resolves
 * asynchronously after boot.
 *
 * This module captures ONE immutable fact per full page load: the pathname
 * the page booted on. The `(app)` layout combines it with the setup-prompt
 * slice (`selectBootRouteGateResolved`) to decide, once per page load,
 * whether the boot route should redirect to an existing workspace; while that
 * decision is pending, `WorkspaceSurface` holds off rendering onboarding so
 * the wizard never flashes before a redirect.
 *
 * Deliberate in-app navigations to /workspace/new (the New Workspace action)
 * are client-side `goto`s that never reload the page, so they are unaffected:
 * the gate decision is made at most once per full page load.
 */

/** Routes a fresh or legacy window can boot on that are subject to the gate. */
const BOOT_GATE_ROUTES = new Set(['/', '/workspace/new']);

let initialPathname: string | null =
  typeof window !== 'undefined' ? window.location.pathname : null;

/** The pathname this page load booted on (null outside a browser). */
export function getBootRoutePathname(): string | null {
  return initialPathname;
}

/** True when this page load booted on a route subject to the setup gate. */
export function isBootRouteLoad(): boolean {
  return initialPathname !== null && BOOT_GATE_ROUTES.has(initialPathname);
}

/** Test-only: pretend the page loaded at `pathname`. */
export function setBootRoutePathnameForTesting(pathname: string | null): void {
  initialPathname = pathname;
}

let bootRedirectPending = false;

/**
 * Run the boot redirect, flagged so page-change listeners can tell the window
 * settling on its first route from the person leaving a page.
 */
export function runBootRedirect(navigate: () => Promise<unknown>): void {
  bootRedirectPending = true;
  void navigate().finally(() => {
    bootRedirectPending = false;
  });
}

/** True while the boot redirect started by `runBootRedirect` is in flight. */
export function isBootRedirectPending(): boolean {
  return bootRedirectPending;
}

// ---------------------------------------------------------------------------
// Boot-route decision
// ---------------------------------------------------------------------------

/** Everything the boot-route decision depends on, read by the (app) layout. */
export interface BootRouteDecisionInput {
  /** The pathname this page load booted on (`getBootRoutePathname()`). */
  bootPathname: string | null;
  /** The window's current pathname. */
  currentPathname: string;
  /** Whether this page load's decision was already made. */
  gateResolved: boolean;
  /** Backend-derived first-run gate (`selectBackendSetupGate`). */
  setupGate: 'none' | 'pending' | 'redirect';
  /** Whether the workspace list has loaded (`selectWorkspaceHasLoaded`). */
  workspaceHasLoaded: boolean;
  /** Workspace list (`selectWorkspaceItems`). */
  workspaces: ReadonlyArray<{ id: string; status: string }>;
  /**
   * Whether the persisted tab strip has been (re)hydrated for the ACTIVE
   * backend (`selectWorkspaceTabsHydrated`). Until then `currentTabId` may be
   * stale — the boot `connections:list` can flip the active backend after the
   * initial hydration, and the workspace list can win that race.
   */
  tabsHydrated: boolean;
  /** Persisted current workspace tab id, if any. */
  currentTabId: string | null | undefined;
  /**
   * Bounded-hold fallback: true once the boot hold has exceeded its time
   * budget (`BOOT_ROUTE_HOLD_TIMEOUT_MS`, armed by the (app) layout). The
   * gate can hold forever when nothing settles — e.g. a connected daemon
   * whose provider probes fail repeatedly never flips `hasCheckedOnce` and
   * never completes an evaluation — so once this flips, every remaining
   * 'hold' degrades to a best-effort resolve instead of a blank surface.
   */
  holdTimedOut: boolean;
  /**
   * This window's backend has had workspaces before (`hasOnboardingSkipMark`).
   * The first-run gate no longer applies and every fallback lands on Home
   * ('/') instead of the full-page onboarding. Null while the window is not
   * yet bound to its backend: hold (bounded) until the mark is readable.
   */
  onboardingSkipped: boolean | null;
}

/**
 * Upper bound on the boot-route hold. Normal boots resolve in well under a
 * second; this only fires in degenerate cases (see `holdTimedOut`).
 */
export const BOOT_ROUTE_HOLD_TIMEOUT_MS = 15_000;

/**
 * Call `onTimeout` once the page has been on screen for `ms`. Time while the
 * page is hidden does not count, and each return to the screen restarts the
 * budget: a renderer started off screen (a machine rail view loading in the
 * background) gets no animation frames, so its store readables stay frozen at
 * their mount values and the hold would otherwise run out on that stale view
 * and fall back to onboarding. Fires at most once. Returns a disposer.
 */
export function startVisibleHoldTimer(onTimeout: () => void, ms: number): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', arm);
  };
  function arm() {
    clearTimeout(timer);
    timer =
      document.visibilityState === 'hidden'
        ? undefined
        : setTimeout(() => {
            stop();
            onTimeout();
          }, ms);
  }
  arm();
  document.addEventListener('visibilitychange', arm);
  return stop;
}

export type BootRouteDecision =
  /** Not a boot-route load, or already decided — nothing to do. */
  | { kind: 'inapplicable' }
  /** Undecided — keep holding (WorkspaceSurface suppresses onboarding). */
  | { kind: 'hold' }
  /**
   * Decision made: mark the gate resolved, optionally open a workspace tab,
   * and navigate to `target` (null = already on the right route).
   */
  | { kind: 'resolve'; target: string | null; openTabWorkspaceId: string | null };

/**
 * Decide where a boot-route page load should land. Pure — the (app) layout
 * feeds it store state and applies the returned decision (dispatch + goto).
 *
 * - Home stays at / unless first-run setup is required.
 * - A bootstrap window with workspaces lands on the persisted tab
 *   or the first available workspace.
 * - Active backend (local or remote) genuinely needs first-run setup: stay on
 *   /workspace/new (which renders onboarding / provider setup).
 * - No workspaces but setup not needed: stay on /workspace/new (creation).
 * - A backend that had workspaces before skips the first-run gate and falls
 *   back to Home whenever no workspace can be landed on (late, empty, failed).
 */
export function decideBootRoute(input: BootRouteDecisionInput): BootRouteDecision {
  const {
    bootPathname,
    currentPathname,
    gateResolved,
    setupGate,
    workspaceHasLoaded,
    workspaces,
    tabsHydrated,
    currentTabId,
    holdTimedOut,
  } = input;
  if (bootPathname === null || !BOOT_GATE_ROUTES.has(bootPathname) || gateResolved) {
    return { kind: 'inapplicable' };
  }
  // Something already navigated away from the boot route (e.g. an explicit
  // initialRoute) — the boot decision no longer applies.
  if (currentPathname !== bootPathname) {
    return { kind: 'resolve', target: null, openTabWorkspaceId: null };
  }
  if (input.onboardingSkipped === null && !holdTimedOut) {
    return { kind: 'hold' };
  }
  const onboardingSkipped = input.onboardingSkipped === true;
  if (setupGate === 'pending' && !holdTimedOut && !onboardingSkipped) {
    return { kind: 'hold' };
  }
  if (setupGate === 'redirect' && !onboardingSkipped) {
    // Active backend with no workspaces and no ready providers: first-run
    // setup. /workspace/new renders it; boot windows are already there.
    return {
      kind: 'resolve',
      target: currentPathname === '/workspace/new' ? null : '/workspace/new',
      openTabWorkspaceId: null,
    };
  }
  if (currentPathname === '/') {
    return { kind: 'resolve', target: null, openTabWorkspaceId: null };
  }
  // 'none' (or a timed-out 'pending' degraded to it): no forced onboarding.
  // Wait for the workspace list AND the active backend's persisted tab strip
  // (the workspace-list response can win the race against per-backend tab
  // rehydration, which would land on the first workspace instead of the
  // persisted tab), then land on the persisted tab or the first available
  // workspace; without any workspace, /workspace/new (creation) is the only
  // surface left. Once the hold times out, resolve with whatever loaded —
  // a possibly-suboptimal landing beats an unbounded blank surface.
  if ((!workspaceHasLoaded || !tabsHydrated) && !holdTimedOut) {
    return { kind: 'hold' };
  }
  const available = workspaces.filter(
    (workspace) => workspace.status !== 'Archived' && workspace.status !== 'Deleted',
  );
  const targetWorkspace = available.find((w) => w.id === currentTabId) ?? available[0];
  const fallback = onboardingSkipped ? '/' : '/workspace/new';
  const target = targetWorkspace ? `/workspace/${targetWorkspace.id}` : fallback;
  return {
    kind: 'resolve',
    target: currentPathname === target ? null : target,
    openTabWorkspaceId: targetWorkspace?.id ?? null,
  };
}
