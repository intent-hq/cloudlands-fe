<script lang="ts">
  import { browserClientConsumer } from '$features/browser/browser-client-consumer';

  /**
   * OffscreenWebviewHost — keeps browser-tab webviews of background (hosted
   * but not displayed) workspaces alive offscreen, so content-level browser
   * ops (evaluate / screenshot / capture) work without the workspace being
   * displayed (monorepo#2789 slice 2). Mounted once per window in the (app)
   * layout, outside the keyed workspace surface.
   *
   * Candidates derive from the panel-layout slice (all hosted workspace
   * layouts minus displayed workspaces and actual retained panel mounts);
   * a cap bounds guest memory, evicting by backgrounding time (see
   * offscreen-webview-cache.ts). Retained panel guests keep sole ownership,
   * including while inactive. Cold offscreen-to-panel transitions and workspace
   * surface eviction still recreate guests; this host does not transfer them.
   * When a workspace is
   * archived/deleted its layout state is cleared (workspaceUnmounted), which
   * drops its entries here and destroys the guests.
   *
   * Known limitation (multi-window): the exclusion set is per-window, so a
   * workspace displayed in another window can also mount a hidden guest
   * here, and the main-process tab registry keeps whichever registration
   * came last. Arbitrating registrations across windows (e.g. preferring
   * visible-panel guests) is left to a follow-up slice.
   */
  import { untrack } from 'svelte';
  import { BROWSER_PANEL_PARTITION } from '../../../shared/constants';
  import { selectOwnClientId } from '$store/renderer/slices/browser-clients/browser-clients-selectors';
  import {
    selectBrowserTabRecoveryRequests,
    selectBrowserTabNavigations,
    selectBrowserTabsAgentDrawing,
    selectMountedBrowserTabLeases,
  } from '$store/renderer/slices/tab-state/tab-state-selectors';
  import {
    consumeBrowserTabRecovery,
    consumeBrowserTabNavigation,
  } from '$store/renderer/slices/tab-state/tab-state-slice';
  import { store as appStore } from '$store/renderer/store';
  import { selectPanelLayoutWorkspaces } from '$store/renderer/slices/panel-layout/panel-layout-selectors';
  import { selectZoomFactor } from '$store/renderer/slices/user-preferences/user-preferences-selectors';
  import { offscreenWebview } from './offscreen-webview-action';
  import { mainOwnedOffscreenPage } from './main-owned-offscreen-action';
  import { browserPagesMode } from './main-owned-browser-page';
  import { closeClosedTabPages } from './main-owned-offscreen-action';
  import { setBrowserViewTabDragging } from './browser-view-overlays';
  import { selectIsDragging } from '$store/renderer/slices/tab-state/tab-state-selectors';
  import {
    collectOffscreenTabDecisions,
    diffOffscreenDecisions,
    isDiagnosticDecisionChange,
    OFFSCREEN_GUEST_DEFAULT_SIZE,
    type OffscreenDecisionLabel,
  } from '$store/renderer/slices/panel-layout/offscreen-webview-eligibility';
  import { createLogger } from '$lib/utils/client-logger';
  import {
    areOffscreenWebviewCachesEqual,
    MAX_OFFSCREEN_WEBVIEWS,
    updateOffscreenWebviewCache,
    type OffscreenWebviewCandidate,
  } from './offscreen-webview-cache';

  interface Props {
    /** Workspaces whose surfaces render normally — their tabs never mount here. */
    excludedWorkspaceIds: ReadonlySet<string>;
    maxWebviews?: number;
  }

  let { excludedWorkspaceIds, maxWebviews = MAX_OFFSCREEN_WEBVIEWS }: Props = $props();

  const layouts$ = selectPanelLayoutWorkspaces();
  const ownClientId$ = selectOwnClientId();
  const mountedBrowserTabLeases$ = selectMountedBrowserTabLeases();
  const recoveryRequests$ = selectBrowserTabRecoveryRequests();
  const navigations$ = selectBrowserTabNavigations();
  // Labs: main owns browser pages. Off-screen tabs get a hidden box that
  // drives the main-owned page instead of a <webview>.
  const pagesMode$ = browserPagesMode;
  const mainOwned = $derived($pagesMode$ === 'main');
  // A tab drag passes over browser boxes: native pages would catch the pointer.
  const isDragging$ = selectIsDragging();
  $effect(() => {
    if (mainOwned) setBrowserViewTabDragging($isDragging$);
  });
  const zoomFactor$ = selectZoomFactor();
  let recoveryKeys = $state<Record<string, string>>({});

  function recoverGuest(tabId: string, requestId: string) {
    recoveryKeys = { ...recoveryKeys, [tabId]: requestId };
  }

  const decisions = $derived(
    collectOffscreenTabDecisions($layouts$, {
      ownClientId: $ownClientId$,
      leasedTabIds: $mountedBrowserTabLeases$,
      displayedWorkspaceIds: excludedWorkspaceIds,
    }),
  );

  // Packaged-build breadcrumb (intent-hq/intent#7855): log a tab's mount
  // decision when it enters or leaves a reason that blocks the mount, so a
  // guest that never mounts names its reason.
  const hostingLogger = createLogger('BrowserHosting');
  let loggedDecisions = new Map<string, { label: OffscreenDecisionLabel; workspaceId: string }>();
  $effect(() => {
    const { changes, next } = diffOffscreenDecisions(loggedDecisions, decisions);
    loggedDecisions = next;
    for (const change of changes) {
      if (isDiagnosticDecisionChange(change)) hostingLogger.info('offscreen decision', change);
    }
  });

  const candidates = $derived(
    decisions.flatMap((decision): OffscreenWebviewCandidate[] =>
      decision.eligibility.eligible && decision.url
        ? [
            {
              tabId: decision.tabId,
              workspaceId: decision.workspaceId,
              url: decision.url,
              // Agent-owned and hidden tabs stay mounted for the agent's
              // lifetime: pinned entries are exempt from the cap (monorepo#2857).
              ...(decision.pinned ? { pinned: true } : {}),
            },
          ]
        : [],
    ),
  );

  // Tabs an agent is acting on right now (main's agent drawing hold, via
  // `browser:agent-drawing`) must draw at full frame rate. Measured on a
  // 60 Hz display, a parked guest draws at:
  // - under an opacity-0 ancestor: mostly 1 frame per second, uneven bursts;
  // - in its own opacity-0 box (no transparent ancestor): a steady ~30;
  // - in its own box at opacity 0.01: a steady 60.
  // Box size made no difference. So the layer stays at opacity 0 (the
  // battery-saving throttle for every idle tab) and drops it only while at
  // least one tab is held; then the held boxes go to 0.01 and the rest stay
  // at 0 (~30 for at most the hold's 30 s idle window). One pixel at 1%
  // opacity is invisible, and only opacity changes, so no guest reloads.
  const agentDrawing$ = selectBrowserTabsAgentDrawing();
  const PARKED_OPACITY = '0';
  const AGENT_DRAWING_OPACITY = '0.01';

  const candidatePinned = $derived(
    new Set(candidates.filter((candidate) => candidate.pinned).map((candidate) => candidate.tabId)),
  );

  let cache = $state<Map<string, number>>(new Map());
  // URL/workspace frozen when a tab enters the keep-alive set, so later
  // browserUrl updates (including our own did-navigate sync below) never
  // reload the live guest.
  const frozenByTabId = new Map<string, { url: string; workspaceId: string }>();

  $effect(() => {
    const currentCandidates = candidates;
    const currentMax = maxWebviews;
    const recoveryTabIds = new Set(Object.keys($recoveryRequests$));
    const { currentCache, nextCache } = untrack(() => ({
      currentCache: cache,
      nextCache: updateOffscreenWebviewCache(
        cache,
        currentCandidates,
        Date.now(),
        currentMax,
        recoveryTabIds,
      ),
    }));
    if (!areOffscreenWebviewCachesEqual(currentCache, nextCache)) {
      for (const candidate of currentCandidates) {
        if (nextCache.has(candidate.tabId) && !frozenByTabId.has(candidate.tabId)) {
          frozenByTabId.set(candidate.tabId, {
            url: candidate.url,
            workspaceId: candidate.workspaceId,
          });
        }
      }
      for (const tabId of [...frozenByTabId.keys()]) {
        if (!nextCache.has(tabId)) frozenByTabId.delete(tabId);
      }
      cache = nextCache;
    }
  });

  // Live guest size per tab: resizing the element never reloads the guest.
  const sizeByTabId = $derived(
    new Map(
      decisions.flatMap((decision) =>
        decision.eligibility.eligible && decision.size ? [[decision.tabId, decision.size]] : [],
      ),
    ),
  );

  const entries = $derived.by(() => {
    // Live persisted URL per tab: the frozen mount URL never changes, but an
    // external browserUrl update (agent openTab replacing a hidden tab,
    // monorepo#2857) must reach the live guest via the action's update hook.
    const liveUrlByTabId = new Map(candidates.map((c) => [c.tabId, c.url]));
    return [...cache.keys()].flatMap((tabId) => {
      const frozen = frozenByTabId.get(tabId);
      return frozen && liveUrlByTabId.has(tabId)
        ? [
            {
              tabId,
              ...frozen,
              recoveryKey: recoveryKeys[tabId],
              recoveryRequestId: $recoveryRequests$[tabId],
              recoverGuest,
              desiredUrl: liveUrlByTabId.get(tabId),
              navigation: $navigations$[tabId],
              size: sizeByTabId.get(tabId) ?? OFFSCREEN_GUEST_DEFAULT_SIZE,
            },
          ]
        : [];
    });
  });

  // Main-owned pages outlive their panel; the host closes the page of a tab
  // that left every layout (closed, or its workspace archived or deleted).
  const presentTabIds = $derived(new Set(decisions.map((decision) => decision.tabId)));

  const anyAgentDrawing = $derived(entries.some((entry) => $agentDrawing$[entry.tabId] === true));

  $effect(() => {
    const eligible = new Set(candidates.map((candidate) => candidate.tabId));
    const mounted = cache;
    for (const [tabId, navigation] of Object.entries($navigations$)) {
      if (!eligible.has(tabId) || !mounted.has(tabId)) {
        untrack(() => appStore.dispatch(consumeBrowserTabNavigation(tabId, navigation)));
      }
    }
    for (const [tabId, requestId] of Object.entries($recoveryRequests$)) {
      if (!eligible.has(tabId) || !mounted.has(tabId)) {
        untrack(() => appStore.dispatch(consumeBrowserTabRecovery(tabId, requestId)));
      }
    }
    untrack(() => {
      const retained = Object.fromEntries(
        Object.entries(recoveryKeys).filter(([id]) => eligible.has(id) && mounted.has(id)),
      );
      if (Object.keys(retained).length !== Object.keys(recoveryKeys).length)
        recoveryKeys = retained;
    });
  });
</script>

<!--
  Kept in-viewport but visually hidden: display:none guests stop painting,
  and out-of-viewport guests (the old left:-10000px parking) get
  viewport-culled by the compositor — no BeginFrames, so CDP
  Page.captureScreenshot and webContents.capturePage() hang until the
  caller's budget kills them (monorepo#3366). Each full-size guest sits in
  its own 1x1 overflow-hidden wrapper at the viewport origin, inside a
  non-interactive layer. The layer is invisible (opacity 0), which keeps
  every guest painting at a heavily throttled rate. While a tab an agent is
  acting on is mounted here, the layer drops its opacity and each wrapper
  carries its own instead: 0.01 for the held tab, so it draws at full frame
  rate (still invisible to the eye and non-interactive), and 0 for the
  rest. An opacity-0 ancestor would throttle the held guest too. `inert` removes
  the (focusable) webviews from the tab order; harness-verified to not
  suppress BeginFrames.
-->
<div
  class="pointer-events-none fixed left-0 top-0 h-0 w-0"
  aria-hidden="true"
  inert
  style:opacity={anyAgentDrawing ? undefined : PARKED_OPACITY}
  data-offscreen-webview-host
  onfocusin={(event) => {
    if (event.target instanceof HTMLElement) event.target.blur();
  }}
  use:closeClosedTabPages={{ enabled: mainOwned, presentTabIds }}
  data-offscreen-excluded-workspaces={[...excludedWorkspaceIds].join(' ')}
>
  {#each entries as entry (entry.tabId)}
    {@const agentDrawing = $agentDrawing$[entry.tabId] === true}
    <!--
      Opacity is behavioural (Chromium frame scheduling). The 1x1 clip keeps a
      guest drawn at opacity 0.01 to a single pixel; its size has no effect on
      the frame rate. Both are inline styles so tests can pin them.
    -->
    <div
      class="absolute left-0 top-0 overflow-hidden"
      style:width="1px"
      style:height="1px"
      style:opacity={agentDrawing ? AGENT_DRAWING_OPACITY : PARKED_OPACITY}
      data-offscreen-webview-box={entry.tabId}
      data-agent-drawing={agentDrawing ? '' : undefined}
    >
      {#key entry.recoveryKey}
        {#if mainOwned}
          <!-- Main owns the page: a hidden box drives it (no paint here). -->
          <div
            data-offscreen-webview-tab={entry.tabId}
            data-main-owned-offscreen-page
            use:mainOwnedOffscreenPage={{
              tabId: entry.tabId,
              workspaceId: entry.workspaceId,
              // A recovery boots on a neutral page, as the <webview> path does:
              // the closing URL could close the replacement again before main
              // sends the requested URL.
              url: entry.recoveryKey ? 'about:blank' : entry.url,
              pinned: candidatePinned.has(entry.tabId),
            }}
            use:offscreenWebview={entry}
          ></div>
        {:else}
          <!--
            The element is the guest's capture surface: its DIP size (CSS px ×
            app zoom) must equal the emulated viewport, or a CDP screenshot
            comes back tiled (intent-hq/intent#8359, and again in a zoomed app).
          -->
          <webview
            class="absolute left-0 top-0 border-none"
            style:width="{entry.size.width / $zoomFactor$}px"
            style:height="{entry.size.height / $zoomFactor$}px"
            src={entry.recoveryKey ? 'about:blank' : entry.url}
            partition={BROWSER_PANEL_PARTITION}
            allowpopups
            data-offscreen-webview-tab={entry.tabId}
            use:browserClientConsumer={entry.workspaceId}
            use:offscreenWebview={entry}
          ></webview>
        {/if}
      {/key}
    </div>
  {/each}
</div>
