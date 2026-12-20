<script lang="ts">
  import { useDesktopView } from '$features/desktop-views/context';
  import { rendererView } from '$features/desktop-views/renderer-views';
  const readView = useDesktopView();
  const view = $derived(rendererView(readView().id));
  const benchWindow = $derived(view.workspaceSidebar);
  const WorkspaceShell = $derived(view.Workspace);
  import { selectCurrentConnectionId } from '$store/renderer/slices/connections/connections-selectors';
  import CompactWorkspaceInitializer from '$lib/components/workspace/CompactWorkspaceInitializer.svelte';
  import {
    selectHostRole,
    selectWorkspaceCreationVisible,
  } from '$store/renderer/slices/principal/principal-selectors';
  const hostRole$ = selectHostRole();
  const canCreate$ = selectWorkspaceCreationVisible();
  /**
   * Workspace Detail Page - Unified State Version
   *
   * Complete rewrite using the new unified state management system.
   * No URL state, no backward compatibility, clean implementation.
   */

  import { onMount, onDestroy, untrack } from 'svelte';
  import { writable } from 'svelte/store';

  import { WorkspaceId } from '$shared/types/branded-ids';
  import { workspaceSurfaceLink } from '$features/navigation/link-source';
  import { notify } from '$lib/components/patterns/notify';

  import { createWorkspacePageState } from './composables/workspace-page-state.svelte';
  import { useCloseHandlers, useCreationTransition, usePanelShortcuts } from './composables';
  import {
    dispatchCreateFileRequest,
    handleCommandPaletteCreateFile,
  } from './composables/create-file-command';
  import { commandPaletteActionConsumed } from '$store/renderer/slices/app-layout/app-layout-slice';
  import { selectPendingCommandPaletteAction } from '$store/renderer/slices/app-layout/app-layout-selectors';

  // Performance optimization
  import { CleanupManager } from '$features/optimization/memory-manager';

  import { selectMainPanelView } from '$store/renderer/slices/changes/changes-selectors';
  import { selectBootRouteGateResolved } from '$store/renderer/slices/setup-prompt/setup-prompt-selectors';
  import { isBootRouteLoad } from '$lib/utils/boot-route-gate';
  import {
    clearMainPanelView as ftClearMainPanelView,
    changesConsumerMounted,
    changesConsumerUnmounted,
  } from '$store/renderer/slices/changes/changes-slice';
  import {
    selectWorkspaceIsEmpty,
    selectIsNewWorkspaceSession,
    selectIsWorkspaceCollaborator,
    selectHidesAgentCreationActions,
  } from '$store/renderer/slices/workspace/workspace-selectors';
  import {
    selectWorkspaceLoadResult,
    selectWorkspaceLoadState,
  } from '$store/renderer/slices/workspace-lifecycle/workspace-lifecycle-selectors';
  import { workspaceLoadRequested } from '$store/renderer/slices/workspace-lifecycle/workspace-lifecycle-slice';
  import {
    selectPanelVisibilityFlag,
    selectSidebarSide,
  } from '$store/renderer/slices/ui-layout/ui-layout-selectors';
  import { ensureWorkspacesLoaded } from '$store/renderer/slices/workspace/workspace-slice';
  import {
    setCollapsed,
    setSidebarPreferenceContext,
    setPanelVisibility,
    type PanelVisibilityState,
  } from '$store/renderer/slices/ui-layout/ui-layout-slice';

  import { createNoteRequested } from '$store/renderer/slices/note-read-tracking/note-read-tracking-slice';
  import { setOnboardingActive } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';

  // Components
  import WorkspaceLayout from '$lib/components/workspace/WorkspaceLayout.svelte';
  import WorkspaceModals from '$lib/components/workspace/WorkspaceModals.svelte';
  import WorkspaceRouteContextProvider from '$lib/components/workspace/WorkspaceRouteContextProvider.svelte';
  import SidebarSkeleton from '$lib/components/workspace/SidebarSkeleton.svelte';
  import ContentSkeleton from '$lib/components/workspace/ContentSkeleton.svelte';
  import ResourceNotFound from '$lib/components/common/ResourceNotFound.svelte';
  import WorkspaceSurfaceLoadBoundary from './WorkspaceSurfaceLoadBoundary.svelte';
  import InputDialog from '$lib/components/modals/InputDialog.svelte';
  import QuakeTerminalOverlay from '$lib/components/terminal/QuakeTerminalOverlay.svelte';
  import { PanelLayout } from '$lib/components/layout/panel-system';

  import {
    selectFocusedPanel,
    selectPanelLayoutRoot,
  } from '$store/renderer/slices/panel-layout/panel-layout-selectors';
  import { openTabInOwnWindowRequested } from '$store/renderer/slices/tab-window/tab-window-slice';
  import { tabWindowsAvailable } from '$lib/tab-window/tab-window-availability';

  // Onboarding
  import OnboardingPage from '$features/onboarding/OnboardingPage.svelte';
  // Guest empty state (multiplayer w4): replaces onboarding in a guest window
  import GuestEmptyState from '$features/guest-sessions/GuestEmptyState.svelte';
  import { selectWindowGuestSession } from '$store/renderer/slices/guest-sessions/guest-sessions-selectors';

  // Utils
  import { createLogger } from '$lib/utils/client-logger';
  import { navigateToFirstWorkspace } from '$lib/utils/workspace-navigation';

  import { setSidebarActiveTab } from '$store/renderer/slices/transient-ui/transient-ui-slice';
  import {
    createAgentRequested,
    createAgentWithSpecialistRequested,
  } from '$store/renderer/slices/workspace-agents/workspace-agents-slice';
  import MultiSelectTabbedSidebar from '$lib/components/workspace/MultiSelectTabbedSidebar.svelte';
  import RetiredWorkspaceBanner from '$lib/components/workspace/RetiredWorkspaceBanner.svelte';
  import WorkspaceHomeBannerHost from '$features/workspace-home/components/WorkspaceHomeBannerHost.svelte';
  import MoveHomeDialogHost from '$features/workspace-home/components/MoveHomeDialogHost.svelte';
  import { WorkspaceStatusEnum } from '$shared/types';
  import { m } from '$shared/paraglide/messages.js';
  import { store as appStore } from '$store/renderer/store';
  import { provideMountStager } from '$lib/utils/staged-mount.svelte';

  const logger = createLogger('workspace-page');

  interface Props {
    workspaceId: string;
    active?: boolean;
  }

  let { workspaceId, active = true }: Props = $props();
  const benchConnection = selectCurrentConnectionId();
  $effect(() => {
    if (!active || (benchWindow && !$benchConnection)) return;
    appStore.dispatch(
      setSidebarPreferenceContext(benchWindow ? [$benchConnection, workspaceId] : null, view.id),
    );
  });
  let showingWorkspace = $state(true);

  // Opening a workspace that is not retained mounts this whole surface. Stage
  // it so the switch commits the skeleton shell first and the panels, the
  // sidebar and each tab's content mount in later tasks. Creation surfaces
  // ('new', optimistic ids) keep their synchronous crossfade.
  const mountStager = provideMountStager(
    untrack(() => workspaceId !== 'new' && !workspaceId.startsWith('optimistic-')),
  );
  const panelsMountGate = mountStager.gate();
  const sidebarMountGate = mountStager.gate();
  // A surface that loses focus mid-staging (switched away, or evicted) yields
  // the queue to the workspace now on screen.
  $effect.pre(() => mountStager.setActive(active));
  const surfaceWorkspaceId = $derived(
    workspaceId && workspaceId !== 'new' ? WorkspaceId(workspaceId) : null,
  );
  const panelLayoutId = $derived(workspaceId);
  const panelLayoutIdStore = writable(untrack(() => workspaceId));
  $effect(() => panelLayoutIdStore.set(workspaceId));
  const panelLayoutRoot$ = selectPanelLayoutRoot(panelLayoutIdStore);

  // ============================================================================
  // Core State
  // ============================================================================

  const sidebarSide$ = selectSidebarSide();

  // Create unified state for this workspace
  let workspaceState = $state<ReturnType<typeof createWorkspacePageState> | null>(null);
  let stateDisposing = $state(false);
  let previousWorkspaceId = $state<string | null>(null);
  // Fade-in transition for fresh workspace creation (crossfade with onboarding page)
  let isFreshCreation = $state(false);

  // Crossfade transition state: onboardingHoldActive keeps onboarding visible
  // during the fade-out after workspaceId changes from 'new' to a real ID.
  // showOnboarding is derived after workspaceId is defined (see below).
  let onboardingHoldActive = $state(false);
  let onboardingFadingOut = $state(false);
  // Create file dialog state
  let createFileDialogOpen = $state(false);
  let createFileFolderPath = '';
  let surfaceElement = $state<HTMLElement | null>(null);

  /**
   * Initialize a new workspace state for the given ID, pre-populating data from the store
   * to avoid a flash of empty/skeleton UI. Used by both the initial load and transition paths.
   *
   * Sets presentation data from the canonical Redux entity on the first frame.
   * Backend admission and publication are owned by workspaceLoadSaga.
   */
  function initializeWorkspaceState(wsId: string): ReturnType<typeof createWorkspacePageState> {
    const newState = createWorkspacePageState(wsId);

    // Pre-populate workspace data from the store to avoid blank state.
    // This is a synchronous Map lookup — cheap and eliminates the skeleton flash
    // when the workspace is already cached (the common case during workspace navigation).
    const cachedWorkspace = selectWorkspaceLoadResult.select(appStore.state, wsId);
    if (cachedWorkspace) {
      newState.updateState({
        workspaceData: cachedWorkspace,
      });
    }

    // Batch state updates with untrack to prevent effect cascades
    untrack(() => {
      workspaceState = newState;
      previousWorkspaceId = wsId;
    });

    return newState;
  }

  // Boot-route anti-flash: when this page load booted on a gated route, the
  // (app) layout may still be deciding whether to redirect to an existing
  // workspace instead of onboarding. Hold the onboarding render until that
  // decision resolves so the wizard never flashes before a redirect.
  const bootGateResolved = selectBootRouteGateResolved();
  const bootGateHolding = $derived(isBootRouteLoad() && !$bootGateResolved);

  // Show the full-page workspace onboarding whenever the route is /workspace/new
  // (and the boot-route gate is not holding) or while the crossfade hold is
  // active after workspace creation.
  const showOnboarding = $derived(
    (workspaceId === 'new' && !bootGateHolding) || onboardingHoldActive,
  );

  // Reactive writable store that carries the route-provided workspaceId so the
  // Redux selector re-evaluates whenever the route param changes.
  // svelte-ignore state_referenced_locally - intentional initial capture; the $effect below syncs later changes
  const workspaceIdStore = writable(workspaceId);
  $effect(() => {
    workspaceIdStore.set(workspaceId);
  });

  // Redux-backed workspace result selector. Called at component init time
  // (top-level script) with a Readable<string> so it stays reactive to both
  // workspaceId changes AND Redux state updates.
  const workspace = selectWorkspaceLoadResult(workspaceIdStore);
  const workspaceLoadState = selectWorkspaceLoadState(workspaceIdStore);
  // Collaborators (multiplayer w3) have no terminal access; the quake overlay
  // (and its shortcut) is withheld rather than surfacing -32003 on open.
  const isCollaborator$ = selectIsWorkspaceCollaborator(workspaceIdStore);
  // Agent create / delegate / delete are refused (-32003) for a collaborator
  // connection; the sidebar and panel creation affordances are withheld by
  // passing no handler, exactly as the terminal / browser ones are.
  const hidesAgentLifecycleActions$ = selectHidesAgentCreationActions(workspaceIdStore);
  // Guest window (multiplayer w4): `/workspace/new` shows the guest empty
  // state instead of the (administrator-only) workspace onboarding, and the
  // nav bar stays visible so Settings → Guest Sessions remains reachable.
  const windowGuestSession$ = selectWindowGuestSession();
  // Retired workspace (PROTOCOL §5.1): the folder is gone and every write is
  // refused, so the view is read-only — no creation affordances, no terminal.
  const isRetired = $derived($workspace?.status === WorkspaceStatusEnum.Retired);
  const hidesCreateActions = $derived($hidesAgentLifecycleActions$ || isRetired);

  $effect(() => {
    const currentWorkspaceId = workspaceId;
    if (
      !active ||
      !currentWorkspaceId ||
      currentWorkspaceId === 'undefined' ||
      currentWorkspaceId === 'new'
    ) {
      return;
    }
    appStore.dispatch(workspaceLoadRequested(currentWorkspaceId));
  });

  // Transient signal: command palette → create-file dialog
  const pendingCommandPaletteAction$ = selectPendingCommandPaletteAction();

  // File tracking state from Redux
  const ftMainPanelView$ = selectMainPanelView();

  // Track if we're in the process of creating a workspace (including optimistic phase)
  let isCreatingWorkspace = $derived(
    workspaceId === 'new' || workspaceId?.startsWith('optimistic-'),
  );

  // ============================================================================
  // Onboarding Derived State (needs workspaceId to be defined)
  // ============================================================================
  const isOnboarding = $derived(workspaceId === 'new');

  // When workspaceId changes from 'new' to a real ID, start crossfade transition
  $effect(() => {
    if (!active) return;
    if (workspaceId !== 'new' && onboardingHoldActive) {
      // Start fade-out animation on the onboarding content
      onboardingFadingOut = true;
      // After the collapse/fade animation completes, remove onboarding from DOM
      setTimeout(() => {
        onboardingHoldActive = false;
        onboardingFadingOut = false;
      }, 500);
    }
  });

  // NOTE: No auto-advance past welcome step. Users should always see step 1
  // and explicitly click to proceed, so they can review agent setup.

  // Track previous showOnboarding state to detect onboarding→workspace transition
  let prevShowOnboarding = $state(untrack(() => showOnboarding));

  // Only a real onboarding exit changes the saved sidebar preference.
  $effect(() => {
    if (!active) return;
    // While the boot-route gate is holding, showOnboarding is suppressed but
    // onboarding has not "ended" — skip so the hold is not misread as an
    // onboarding→workspace transition (which would expand an empty sidebar
    // next to the wizard when the gate resolves to stay on onboarding).
    if (bootGateHolding) return;
    if (prevShowOnboarding && !showOnboarding) {
      appStore.dispatch(setCollapsed(false));
    }
    prevShowOnboarding = showOnboarding;
  });

  // Hide the left nav bar and top bar workspace controls during onboarding
  // (never for the guest empty state, which keeps the nav reachable).
  $effect(() => {
    if (!active) return;
    appStore.dispatch(setOnboardingActive(showOnboarding && !$windowGuestSession$));
    return () => appStore.dispatch(setOnboardingActive(false));
  });

  // Viewing a workspace does NOT clear its unread attention: the flag is
  // daemon-derived from per-agent seen markers (PROTOCOL §5.1) and clears only
  // as each unread agent conversation is read (`agent.markSeen`, driven by the
  // per-agent unread-tracking triggers). Explicit "mark as read" gestures call
  // `workspace.markSeen` (mark every agent seen) from the sidebar cards.

  // Load workspace store on mount
  onMount(() => {
    // Load workspace store if needed
    if (selectWorkspaceIsEmpty.select(appStore.state)) {
      logger.debug('Loading workspace store on mount');
      appStore.dispatch(ensureWorkspacesLoaded());
    }

    // The `initial-agent-pending` sessionStorage marker is no longer stashed
    // by the daemon-owned create flow, so the fresh-creation fade-in transition
    // no longer keys off it. Any equivalent signal should come from workspace
    // creation events / navigation state going forward.
  });

  // Create cleanup manager for this component
  const cleanupManager = new CleanupManager();

  // Properly manage state lifecycle with improved error handling
  $effect(() => {
    if (!active) return;
    // Only track these specific values to avoid unnecessary re-runs
    const currentWorkspaceId = workspaceId;

    // Skip if we're already disposing or workspace hasn't changed
    if (stateDisposing || currentWorkspaceId === previousWorkspaceId) {
      return;
    }

    // Handle initial load - if previousWorkspaceId is null and we have a workspace ID,
    // this is the first load, not a workspace change
    if (previousWorkspaceId === null && currentWorkspaceId) {
      // Use untrack to prevent this state mutation from triggering effect re-runs
      untrack(() => {
        previousWorkspaceId = currentWorkspaceId;
      });
      // Don't return here - we still need to create the initial workspace state
    }

    // Validate workspace ID - skip if empty, undefined, or 'undefined' string
    // Empty string can happen during route transitions when page.params is not yet populated
    if (!currentWorkspaceId || currentWorkspaceId === 'undefined' || currentWorkspaceId === '') {
      if (currentWorkspaceId !== '') {
        // Only log error for truly invalid IDs, not for empty strings during transitions
        logger.error('Invalid workspace ID detected', { workspaceId: currentWorkspaceId });
      }
      return;
    }

    // Check if this is a transition from optimistic to real workspace
    const isOptimisticTransition =
      previousWorkspaceId?.startsWith('optimistic-') &&
      !currentWorkspaceId.startsWith('optimistic-');

    if (isOptimisticTransition && workspaceState) {
      // For optimistic transitions, update the workspace ID in the state
      logger.debug('Transitioning workspace state from optimistic to real', {
        from: previousWorkspaceId,
        to: currentWorkspaceId,
      });

      // Use untrack to prevent this state mutation from triggering effect re-runs
      untrack(() => {
        previousWorkspaceId = currentWorkspaceId;
      });

      // The workspace state still has the old workspace ID internally,
      // but we need to recreate it to get the correct isOptimistic value.
      // To avoid UI flashing, preserve the current state data
      const currentStateData = workspaceState.state;
      const preservedData = {
        workspaceData: currentStateData.workspaceData,
        drawer: currentStateData.drawer,
        mainPanel: currentStateData.mainPanel,
      };

      const oldState = workspaceState;

      try {
        // Create new state with the real workspace ID
        workspaceState = createWorkspacePageState(currentWorkspaceId);

        // Immediately restore the preserved data to avoid UI flash
        workspaceState.updateState(preservedData);

        logger.info('Transitioned to real workspace state', {
          workspaceId: currentWorkspaceId,
          preservedDrawer: preservedData.drawer,
          preservedMainPanel: preservedData.mainPanel,
        });
      } catch (error) {
        logger.error('Failed to create workspace state for real workspace', {
          workspaceId: currentWorkspaceId,
          error,
        });
        // Restore the old state on error
        workspaceState = oldState;
      }

      return; // Don't continue with normal disposal flow
    }

    // Handle workspace transitions (non-optimistic)
    // Key insight: Create new state BEFORE disposing old one to avoid blank state during transition
    const previousState = workspaceState;
    if (previousState && !stateDisposing) {
      // Create the new workspace state immediately to avoid UI gaps
      if (currentWorkspaceId) {
        try {
          initializeWorkspaceState(currentWorkspaceId);
          logger.info('Created new workspace state before disposal (smooth transition)', {
            workspaceId: currentWorkspaceId,
            previousWorkspaceId,
          });
        } catch (error) {
          logger.error('Failed to create workspace state during transition', {
            workspaceId: currentWorkspaceId,
            error,
          });
          // Keep the old state if we can't create a new one
        }
      }
    } else if (!previousState) {
      // No previous state to dispose, create new state immediately
      if (currentWorkspaceId && !stateDisposing) {
        try {
          initializeWorkspaceState(currentWorkspaceId);
          logger.debug('Created new workspace state', {
            workspaceId: currentWorkspaceId,
          });
        } catch (error) {
          logger.error('Failed to create workspace state', {
            workspaceId: currentWorkspaceId,
            error,
          });
          untrack(() => {
            workspaceState = null;
          });
        }
      }
    }

    // Cleanup function for effect
    return () => {
      // State disposal will be handled when workspace changes or component unmounts
    };
  });

  // Convenient state access
  let pageState: any = $derived(workspaceState?.state);

  // Mirror selectedNoteId into a writable store so the isNewWorkspaceSession selector
  // can subscribe to it reactively alongside Redux state.
  const selectedNoteIdStore = writable<string | null>(null);
  $effect(() => {
    selectedNoteIdStore.set(pageState?.mainPanel?.selectedNoteId ?? null);
  });
  const isNewWorkspaceSession$ = selectIsNewWorkspaceSession(workspaceIdStore, selectedNoteIdStore);
  $effect(() => {
    const wsId = workspaceId;
    if (!wsId || !$isNewWorkspaceSession$) return;
    appStore.dispatch(changesConsumerMounted(wsId, 'history'));
    return () => appStore.dispatch(changesConsumerUnmounted(wsId, 'history'));
  });

  // Restore scroll position after workspace state is created
  $effect(() => {
    if (active && workspaceState) {
      // Restore scroll position after initial load
      // Use a delay to ensure content is rendered
      // Capture reference to avoid stale closure if workspaceState becomes null
      const currentState = workspaceState;
      const timeout = setTimeout(() => {
        // Check if the state is still valid before calling
        if (currentState) {
          currentState.restoreInitialScrollPosition();
        }
      }, 200);
      return () => clearTimeout(timeout);
    }
  });

  // Debug workspace state changes
  $effect(() => {
    if (workspace === undefined && pageState?.workspaceData === undefined && workspaceState) {
      logger.warn('[WorkspacePage] Workspace became undefined', {
        hasState: !!pageState,
        hasWorkspaceState: !!workspaceState,
        workspaceId,
      });
    }
  });

  // Panel visibility — write via Redux actions, read via selector.select() in callbacks
  function setPanelFlag(key: keyof PanelVisibilityState, value: boolean) {
    appStore.dispatch(setPanelVisibility(workspaceId, key, value));
  }

  // ============================================================================
  // Creation transition
  // ============================================================================
  // The page never opens its own workspace tab: callers jump with
  // openAndShowWorkspace ($lib/utils/show-workspace), and +layout.svelte opens
  // the boot route's tab.
  const creationTransition = useCreationTransition({
    get workspaceId() {
      return workspaceId;
    },
    get previousWorkspaceId() {
      return previousWorkspaceId;
    },
  });

  // ============================================================================
  // Agents & Terminals
  // ============================================================================

  // Track if we're in a transition to prevent skeleton loaders
  let isInTransition = $derived(creationTransition.isInTransition);

  // Surface any workspace creation error captured before navigation.
  // Initial-agent activation and panel opening are owned by the daemon +
  // pre-persisted navigation state (drawer stashed by the initializer /
  // onboarding path), so the FE no longer performs any pending-agent
  // activation, session-storage sniffing, or drawer heuristics here.
  $effect(() => {
    if (!active) return;
    const capturedWorkspaceId = $workspace?.id;
    if (!capturedWorkspaceId) return;
    const errorKey = `workspace:${capturedWorkspaceId}:creation-error`;
    const errorData = sessionStorage.getItem(errorKey);
    if (!errorData) return;
    try {
      const { error, timestamp } = JSON.parse(errorData);
      if (Date.now() - timestamp < 30000) {
        logger.error('[WorkspacePage] Workspace creation failed', { error });
        notify.error(m.workspace_page_createFailed_error({ error }), {
          duration: 10000,
          description: m.workspace_page_createFailedRetry_description(),
        });
      }
    } catch (e) {
      logger.error('[WorkspacePage] Failed to parse error data', e);
    } finally {
      sessionStorage.removeItem(errorKey);
    }
  });

  // Agent loading is now handled by the agent-loading-saga (triggered on workspaceMounted).

  // Terminal management is handled through agent sessions
  // Terminals are created and managed as part of agent interactions

  // File tracking initialization is handled by workspaceAgentsSaga on workspace mount.

  // Monitor file tracking store's main panel view for commit and diff navigation
  $effect(() => {
    if (!active) return;
    const mainPanelView = $ftMainPanelView$;
    if (mainPanelView?.type === 'commit' && mainPanelView.commit && workspaceState) {
      logger.info('[WorkspacePage] Navigating to commit view', {
        commit: mainPanelView.commit,
      });

      // Update the workspace state to show the commit in the main panel
      workspaceState.setMainPanel('commit', {
        selectedCommit: mainPanelView.commit,
        selectedFile: undefined,
        selectedNoteId: undefined,
      });

      // Clear the main panel view to prevent infinite loop
      appStore.dispatch(ftClearMainPanelView());
    } else if (mainPanelView?.type === 'diff' && mainPanelView.change && workspaceState) {
      logger.info('[WorkspacePage] Navigating to diff view from file tracking store', {
        change: mainPanelView.change,
      });

      // Use openDiff to properly add to navigation history
      workspaceState.openDiff(mainPanelView.change);
    }
  });

  function handleFileRenamed(oldPath: string, newPath: string) {
    logger.info('onFileRenamed callback received in +page.svelte', {
      oldPath,
      newPath,
      hasWorkspaceState: !!workspaceState,
      hasHandleFileRenamed: typeof workspaceState?.handleFileRenamed === 'function',
    });
    try {
      workspaceState?.handleFileRenamed(oldPath, newPath);
    } catch (error) {
      logger.error('Error calling handleFileRenamed', error as Error);
    }
  }

  function handleCreateFile(folderPath: string, fileName?: string) {
    if (!$workspace?.id) return;
    createFileFolderPath = folderPath;
    if (fileName) {
      // Inline creation from the file tree — skip the dialog
      handleCreateFileConfirm(fileName);
      return;
    }
    // Open the dialog for manual entry
    createFileDialogOpen = true;
  }

  function handleCreateFileConfirm(fileName: string) {
    // eslint-disable-next-line intent/no-component-async-data-fetch -- Dispatches the existing Redux-backed file command.
    dispatchCreateFileRequest($workspace, createFileFolderPath, fileName, appStore.dispatch);
  }

  $effect(() => {
    if (!active) return;
    const pending = $pendingCommandPaletteAction$;
    if (!pending) return;
    if (pending.workspaceId !== workspaceId) return;
    if (pending.type !== 'create-file') return;

    // eslint-disable-next-line intent/no-component-async-data-fetch -- Routes a local command-palette callback; no fetch occurs.
    handleCommandPaletteCreateFile($workspace, (folderPath) => handleCreateFile(folderPath));
    appStore.dispatch(commandPaletteActionConsumed(workspaceId));
  });

  function handleCreateNote(panelId?: string) {
    if (!$workspace?.id) return;
    appStore.dispatch(createNoteRequested($workspace.id, { panelLayoutId, panelId }));
  }

  // ============================================================================
  // Close handlers + workspace-level event wiring
  // ============================================================================

  useCloseHandlers({
    get workspaceId() {
      return workspaceId;
    },
    get workspaceState() {
      return workspaceState;
    },
  });

  /**
   * Create a new agent (used by keyboard shortcuts and UI buttons)
   */
  async function handleCreateAgent(agentType?: string, panelId?: string) {
    if (!$workspace) return;
    appStore.dispatch(createAgentRequested($workspace.id, agentType, { panelId }));
  }

  /**
   * Create a new agent with a specific specialist configuration
   * @param specialistId - The ID of the specialist to use, or null for default agent
   */
  async function handleCreateAgentWithSpecialist(specialistId: string | null, panelId?: string) {
    if (!$workspace) return;
    appStore.dispatch(createAgentWithSpecialistRequested($workspace.id, specialistId, { panelId }));
  }

  // ============================================================================
  // Panel Shortcuts (Keyboard Navigation)
  // ============================================================================

  // Helper to find and focus the first focusable element in a container
  function focusFirstInContainer(selector: string) {
    const container = (surfaceElement as HTMLElement | null)?.querySelector(selector);
    if (!container) return;
    const focusable = container.querySelector<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    );
    focusable?.focus();
  }

  usePanelShortcuts({
    get enabled() {
      return active;
    },
    // Cmd+B is registered once by the global workspace shortcut router.
    onFocusSidebar: () => {
      // Focus the first focusable element in the sidebar
      focusFirstInContainer('[data-panel="sidebar"]');
    },
    onFocusMainContent: () => {
      // Focus the main content area
      focusFirstInContainer('[data-panel="main-content"]');
    },
    onFocusDrawer: () => {
      // Open drawer if not open, then focus it
      if (!pageState?.drawer?.open) {
        workspaceState?.openDrawer('overview', 'overview');
      }
      // Focus will happen after drawer opens
      setTimeout(() => {
        focusFirstInContainer('[data-panel="drawer"]');
      }, 100);
    },
    onFocusDock: () => {
      // Focus the first item in the dock
      focusFirstInContainer('[data-panel="dock"]');
    },
    onFocusExplorer: () => {
      // Switch to files tab in TabbedSidebar
      appStore.dispatch(setSidebarActiveTab(workspaceId, 'files'));
    },
    onFocusGit: () => {
      // Switch to changes tab in TabbedSidebar
      appStore.dispatch(setSidebarActiveTab(workspaceId, 'changes'));
    },
    onFocusNotes: () => {
      // Switch to notes tab in TabbedSidebar
      appStore.dispatch(setSidebarActiveTab(workspaceId, 'notes'));
    },
    onFocusActivity: () => {
      // Switch to agents tab in TabbedSidebar (Activity tab was removed)
      appStore.dispatch(setSidebarActiveTab(workspaceId, 'agents'));
    },
    onOpenTabWindow: () => {
      if (!tabWindowsAvailable()) return;
      const focused = selectFocusedPanel.select(appStore.state, panelLayoutId);
      if (!focused?.activeTabId) return;
      appStore.dispatch(
        openTabInOwnWindowRequested(panelLayoutId, workspaceId, focused.activeTabId),
      );
    },
    onMaximizePanel: () => {
      // Toggle maximize: hide sidebar and dock for focus mode
      const state = appStore.state;
      const isMaximized =
        !selectPanelVisibilityFlag.select(state, workspaceId, 'showNavigationRail') &&
        !selectPanelVisibilityFlag.select(state, workspaceId, 'showWorkspaceDock');
      if (isMaximized) {
        // Restore
        setPanelFlag('showNavigationRail', true);
        setPanelFlag('showWorkspaceDock', true);
      } else {
        // Maximize
        setPanelFlag('showNavigationRail', false);
        setPanelFlag('showWorkspaceDock', false);
      }
    },
    onLayoutFocus: () => {
      // Focus mode: hide sidebar and dock, maximize main content
      setPanelFlag('showNavigationRail', false);
      setPanelFlag('showWorkspaceDock', false);
    },
    onLayoutSplit: () => {
      // Split view: show sidebar and main content, no dock
      setPanelFlag('showNavigationRail', true);
      setPanelFlag('showWorkspaceDock', false);
    },
    onLayoutFull: () => {
      // Full layout: show everything
      setPanelFlag('showNavigationRail', true);
      setPanelFlag('showWorkspaceDock', true);
    },
  });

  // ============================================================================
  // Cleanup
  // ============================================================================

  onDestroy(() => {
    logger.debug('Starting workspace page cleanup', { workspaceId });

    // Clear workspace state reference
    workspaceState = null;

    // Dispose all managed resources (timers, intervals, etc.)
    cleanupManager.dispose();

    // Note: file tracking Redux state handles its own cleanup internally

    logger.debug('Workspace page cleaned up', { workspaceId });
  });
</script>

<!-- ============================================================================
     Template - Using WorkspaceLayout with snippets
     ============================================================================ -->

<!-- Sidebar Snippet -->
{#snippet sidebarContent()}
  {#if !active}
    <div class="h-full w-full"></div>
  {:else if showOnboarding || isCreatingWorkspace}
    <!-- Empty sidebar during onboarding and workspace creation -->
    <div class="flex items-center flex-none w-full"></div>
  {:else if !$workspace || isCreatingWorkspace}
    {#if isCreatingWorkspace || isInTransition}
      <!-- Blank panel while creating new workspace or during transition -->
      <div class="w-full h-full"></div>
    {:else if $workspaceLoadState.error}
      <!-- Terminal load failure — blank panel; main content shows the not-found state -->
      <div class="w-full h-full"></div>
    {:else}
      <!-- Show skeleton for normal loading -->
      <SidebarSkeleton />
    {/if}
  {:else}
    <div
      class="h-full"
      style={isFreshCreation
        ? 'animation: slideInFromLeft 500ms cubic-bezier(0.16, 1, 0.3, 1) 200ms forwards; opacity: 0;'
        : ''}
    >
      {#if !sidebarMountGate.ready}
        <SidebarSkeleton />
      {:else}
        <MultiSelectTabbedSidebar
          {active}
          workspaceId={$workspace?.id || workspaceId}
          {panelLayoutId}
          onCreateNote={isRetired ? undefined : handleCreateNote}
          onCreateFile={isRetired ? undefined : handleCreateFile}
          onFileRenamed={handleFileRenamed}
          isNewWorkspaceSession={$isNewWorkspaceSession$}
          onCreateAgent={hidesCreateActions ? undefined : handleCreateAgent}
          onCreateAgentWithSpecialist={hidesCreateActions
            ? undefined
            : handleCreateAgentWithSpecialist}
        />
      {/if}
    </div>
  {/if}
{/snippet}

<!-- Main Content Snippet -->
{#snippet mainContent()}
  <div
    class="h-full w-full relative"
    data-workspace-id={workspaceId === 'new' ? undefined : workspaceId}
  >
    {#if showOnboarding && $hostRole$ === 'member' && $canCreate$}
      <CompactWorkspaceInitializer isExpanded={true} />
    {:else if showOnboarding && $hostRole$ === 'guest' && $windowGuestSession$}
      <GuestEmptyState session={$windowGuestSession$} />
    {:else if showOnboarding && $hostRole$ === 'owner'}
      <OnboardingPage
        {isOnboarding}
        fadingOut={onboardingFadingOut}
        onHoldActiveChange={(active) => (onboardingHoldActive = active)}
        onFadingOutChange={(fading) => (onboardingFadingOut = fading)}
      />
    {/if}
    {#if !showOnboarding || onboardingFadingOut}
      {#if !$workspace || isCreatingWorkspace}
        {#if $workspaceLoadState.error && !isCreatingWorkspace}
          <ResourceNotFound
            kind={$workspaceLoadState.error.kind}
            resourceLabel={m.workspace_page_workspaceResource_label()}
            resourceId={workspaceId}
            detail={$workspaceLoadState.error.kind === 'error'
              ? $workspaceLoadState.error.message
              : undefined}
            onNavigateAway={() => void navigateToFirstWorkspace()}
          />
        {:else}
          <ContentSkeleton panelCount={1} layoutRoot={$panelLayoutRoot$} />
        {/if}
      {:else}
        <div
          class="h-full w-full absolute inset-0"
          style={isFreshCreation
            ? 'animation: fadeInContent 600ms cubic-bezier(0.16, 1, 0.3, 1) 250ms forwards; opacity: 0;'
            : ''}
        >
          {#snippet panels()}
            {#if !panelsMountGate.ready}
              <ContentSkeleton panelCount={1} layoutRoot={$panelLayoutRoot$} />
            {:else}
              <!-- Panel-based layout when using TabbedSidebar -->
              <PanelLayout
                workspaceId={$workspace?.id || workspaceId}
                layoutId={panelLayoutId}
                active={active && showingWorkspace}
                startWithChat={benchWindow}
                onCreateAgent={hidesCreateActions
                  ? undefined
                  : (panelId) => handleCreateAgent(undefined, panelId)}
                onCreateAgentWithSpecialist={hidesCreateActions
                  ? undefined
                  : handleCreateAgentWithSpecialist}
                onCreateNote={isRetired ? undefined : handleCreateNote}
              />
            {/if}
          {/snippet}
          {#if isRetired}
            <div class="flex h-full w-full flex-col">
              <RetiredWorkspaceBanner
                workspaceId={$workspace?.id || workspaceId}
                canRestore={!$hidesAgentLifecycleActions$}
              />
              <div class="relative min-h-0 flex-1">{@render panels()}</div>
            </div>
          {:else}
            <!-- Workspace homes (orchestrator only): the banner renders nothing
                 without a home, so the panels keep one stable parent. -->
            <div class="flex h-full w-full flex-col">
              <WorkspaceHomeBannerHost workspaceId={$workspace?.id || workspaceId} />
              <div class="relative min-h-0 flex-1">{@render panels()}</div>
            </div>
          {/if}
        </div>
      {/if}
    {/if}
  </div>
{/snippet}

<!-- Terminal Overlay Snippet -->
{#snippet terminalOverlayContent()}
  {#if active && !$isCollaborator$ && !isRetired}
    <QuakeTerminalOverlay
      workspaceId={WorkspaceId($workspace?.id || workspaceId)}
      showDockWhenClosed={false}
    />
  {/if}
{/snippet}

<!-- Modals Snippet -->
{#snippet modalsContent()}
  {#if active}
    <WorkspaceModals workspace={$workspace ?? null} showPRCreator={false} />
    <MoveHomeDialogHost workspaceId={$workspace?.id || workspaceId} />
    <InputDialog
      bind:open={createFileDialogOpen}
      title={m.workspace_page_createFile_title()}
      description={m.workspace_page_createFile_description()}
      placeholder={m.workspace_page_createFile_placeholder()}
      confirmLabel={m.workspace_page_create_label()}
      onConfirm={handleCreateFileConfirm}
    />
  {/if}
{/snippet}

<!-- Always render WorkspaceLayout — sidebar starts collapsed during onboarding -->
{#key surfaceWorkspaceId}
  <WorkspaceRouteContextProvider workspaceId={surfaceWorkspaceId}>
    <div
      bind:this={surfaceElement}
      class="h-full min-h-0 w-full overflow-clip"
      data-workspace-surface={workspaceId}
      use:workspaceSurfaceLink={workspaceId}
      data-loading={!$workspace}
    >
      <WorkspaceSurfaceLoadBoundary
        loadError={isCreatingWorkspace ? null : $workspaceLoadState.error}
        resourceLabel={m.workspace_page_workspaceResource_label()}
        resourceId={workspaceId}
        onNavigateAway={() => void navigateToFirstWorkspace()}
      >
        {#snippet children()}
          {#if WorkspaceShell && !isOnboarding && !isCreatingWorkspace}
            <WorkspaceShell
              {workspaceId}
              {active}
              loading={!$workspace && !$workspaceLoadState.error}
              bind:showingWorkspace
            >
              <WorkspaceLayout
                {workspaceId}
                active={active && showingWorkspace}
                sidebar={sidebarContent}
                content={mainContent}
                terminalOverlay={terminalOverlayContent}
                sidebarSide="right"
                sidebarStorageKey={`workspace-left-panel-width:${view.persistenceKey}:${workspaceId}`}
                sidebarExpandedStorageKey={`${view.persistenceKey}-tools-expanded-width:${workspaceId}`}
              />
            </WorkspaceShell>
            {@render modalsContent()}
          {:else}
            <WorkspaceLayout
              {workspaceId}
              {active}
              sidebar={sidebarContent}
              content={mainContent}
              terminalOverlay={terminalOverlayContent}
              modals={modalsContent}
              sidebarSide={$sidebarSide$}
              sidebarStorageKey={`workspace-left-panel-width:${workspaceId}`}
              sidebarExpandedStorageKey={`workspace-left-panel-expanded-width:${workspaceId}`}
              startCollapsed={isOnboarding}
            />
          {/if}
        {/snippet}
      </WorkspaceSurfaceLoadBoundary>
    </div>
  </WorkspaceRouteContextProvider>
{/key}

<style>
  :global {
    @keyframes slideInFromLeft {
      from {
        opacity: 0;
        transform: translateX(-30px);
      }
      to {
        opacity: 1;
        transform: translateX(0);
      }
    }

    @keyframes fadeInContent {
      from {
        opacity: 0;
        transform: translateY(8px) scale(0.995);
        filter: blur(2px);
      }
      to {
        opacity: 1;
        transform: translateY(0) scale(1);
        filter: blur(0);
      }
    }

    @keyframes slideDownTabBar {
      from {
        opacity: 0;
        transform: translateY(-100%);
      }
      to {
        opacity: 1;
        transform: translateY(0);
      }
    }

    @keyframes collapseOut {
      0% {
        opacity: 1;
        max-height: 100vh;
        transform: translateY(0) scale(1);
        filter: blur(0);
      }
      40% {
        opacity: 0.5;
        max-height: 60vh;
        transform: translateY(-16px) scale(0.99);
        filter: blur(0);
      }
      100% {
        opacity: 0;
        max-height: 0;
        transform: translateY(-40px) scale(0.97);
        filter: blur(4px);
      }
    }

    .onboarding-collapse-out {
      animation: collapseOut 500ms cubic-bezier(0.4, 0, 0.2, 1) forwards;
      overflow: hidden;
      pointer-events: none;
      transform-origin: top center;
    }
  }
</style>
