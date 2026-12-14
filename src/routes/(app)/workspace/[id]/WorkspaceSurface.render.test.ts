import { cleanup, render, screen, waitFor } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import { readable } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withLegacyPrincipal } from '../../../../test/fixtures/principal-state';

const mocks = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  loadState: { status: 'idle', error: null } as {
    status: 'idle' | 'loading' | 'cached-ready' | 'optimistic' | 'ready' | 'not-found' | 'error';
    error: null | { kind: 'not_found' | 'error'; message: string };
  },
  workspace: null as null | { id: string; title: string; status?: string },
  guestSession: null as null | { id: string; label: string },
  hidesAgentLifecycleActions: false,
  sidebarSide: 'left' as 'left' | 'right',
  dispatch: vi.fn(),
  usePanelShortcuts: vi.fn(),
}));
const action = vi.hoisted(
  () => (type: string) => Object.assign((...payload: unknown[]) => ({ type, payload }), { type }),
);
const mockPart = vi.hoisted(() => (marker: string) => async () => {
  const component = (await import('./__tests__/mocks/MockWorkspaceSurfacePart.svelte')).default;
  const renderPart = component as unknown as (anchor: Node, props: Record<string, unknown>) => void;
  return {
    default: (anchor: Node, props: Record<string, unknown>) =>
      renderPart(anchor, { ...props, marker }),
  };
});

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  return createAppStoreMockModule({ state: () => mocks.state, dispatch: mocks.dispatch });
});
// The registry also imports Home, which this workspace-only fixture never renders.
vi.mock('$features/desktop-views/InstalledHome.svelte', () => ({ default: vi.fn() }));
// This Default workspace fixture never renders Home or the experimental Bench shell.
vi.mock('$features/desktop-views/StandardHome.svelte', () => ({ default: vi.fn() }));
vi.mock('../../../../views/intent-bench/BenchShell.svelte', () => ({ default: vi.fn() }));
vi.mock('$lib/utils/client-logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('$features/optimization/memory-manager', () => ({
  CleanupManager: class {
    dispose() {}
  },
}));
vi.mock('./composables/workspace-page-state.svelte', () => ({
  createWorkspacePageState: () => ({
    state: { drawer: {}, mainPanel: {} },
    isOptimistic: false,
    transition: null,
    updateState: vi.fn(),
    restoreInitialScrollPosition: vi.fn(),
    setMainPanel: vi.fn(),
    openDiff: vi.fn(),
    handleFileRenamed: vi.fn(),
    openAcceptChanges: vi.fn(),
    openDrawer: vi.fn(),
  }),
}));
vi.mock('./composables', () => ({
  useCloseHandlers: vi.fn(),
  usePanelShortcuts: mocks.usePanelShortcuts,
  useCreationTransition: () => ({ isInTransition: false }),
}));

vi.mock(
  '$store/renderer/slices/workspace-lifecycle/workspace-lifecycle-selectors',
  async (importOriginal) => {
    const selectWorkspaceLoadResult = Object.assign(() => readable(mocks.workspace), {
      select: () => mocks.workspace,
    });
    return {
      ...(await importOriginal<
        typeof import('$store/renderer/slices/workspace-lifecycle/workspace-lifecycle-selectors')
      >()),
      selectWorkspaceLoadResult,
      selectWorkspaceLoadState: () => readable(mocks.loadState),
    };
  },
);
vi.mock('./composables/create-file-command', () => ({
  dispatchCreateFileRequest: vi.fn(),
  handleCommandPaletteCreateFile: vi.fn(),
}));
vi.mock('$store/renderer/slices/workspace/workspace-selectors', async (importOriginal) => {
  return {
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace/workspace-selectors')
    >()),
    selectActiveWorkspaceId: { select: () => null },
    selectWorkspaceIsEmpty: { select: () => false },
    selectIsNewWorkspaceSession: () => readable(false),
    selectIsWorkspaceCollaborator: () => readable(false),
    selectHidesAgentLifecycleActions: () => readable(mocks.hidesAgentLifecycleActions),
    selectHidesAgentCreationActions: () => readable(mocks.hidesAgentLifecycleActions),
  };
});
vi.mock('$store/renderer/slices/changes/changes-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/changes/changes-selectors')>()),
  selectMainPanelView: () => readable(null),
}));
vi.mock('$store/renderer/slices/changes/changes-slice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/changes/changes-slice')>()),
  clearMainPanelView: action('changes/clearMainPanelView'),
}));
vi.mock('$store/renderer/slices/setup-prompt/setup-prompt-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/setup-prompt/setup-prompt-selectors')
  >()),
  selectBootRouteGateResolved: () => readable(true),
}));
vi.mock('$lib/utils/boot-route-gate', () => ({ isBootRouteLoad: () => false }));
vi.mock('$store/renderer/slices/ui-layout/ui-layout-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/ui-layout/ui-layout-selectors')
  >()),
  selectPanelVisibilityFlag: { select: () => true },
  selectSidebarSide: () => readable(mocks.sidebarSide),
}));
vi.mock('$store/renderer/slices/app-layout/app-layout-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/app-layout/app-layout-selectors')
  >()),
  selectPendingCommandPaletteAction: () => readable(null),
}));
vi.mock('$store/renderer/slices/panel-layout/panel-layout-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/panel-layout/panel-layout-selectors')
  >()),
  selectPanelLayoutRoot: () => readable(null),
}));
vi.mock('$lib/utils/window-events', () => ({ dispatchWindowEvent: vi.fn() }));
vi.mock('$features/layout/panel-layout-adapter', () => ({
  getPanelLayoutManager: () => ({ openTab: vi.fn() }),
}));
vi.mock('$lib/utils/workspace-navigation', () => ({ navigateToFirstWorkspace: vi.fn() }));
vi.mock('$shared/types/branded-ids', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$shared/types/branded-ids')>()),
  WorkspaceId: (id: string) => id,
}));
vi.mock('$lib/components/patterns/notify', () => ({ notify: { error: vi.fn() } }));

vi.mock('$store/renderer/slices/workspace/workspace-slice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/workspace/workspace-slice')>()),
  loadWorkspacesRequested: action('workspace/loadWorkspacesRequested'),
}));
vi.mock('$store/renderer/slices/ui-layout/ui-layout-slice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/ui-layout/ui-layout-slice')>()),
  setCollapsed: action('uiLayout/setCollapsed'),
  setPanelVisibility: action('uiLayout/setPanelVisibility'),
}));
vi.mock(
  '$store/renderer/slices/note-read-tracking/note-read-tracking-slice',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/note-read-tracking/note-read-tracking-slice')
    >()),
    createNoteRequested: action('notes/createNoteRequested'),
  }),
);
vi.mock('$store/renderer/slices/sidebar-nav/sidebar-nav-slice', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/sidebar-nav/sidebar-nav-slice')
  >()),
  setOnboardingActive: action('sidebarNav/setOnboardingActive'),
}));
vi.mock('$store/renderer/slices/app-layout/app-layout-slice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/app-layout/app-layout-slice')>()),
  commandPaletteActionConsumed: action('appLayout/commandPaletteActionConsumed'),
}));
vi.mock('$store/renderer/slices/transient-ui/transient-ui-slice', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/transient-ui/transient-ui-slice')
  >()),
  setSidebarActiveTab: action('transientUi/setSidebarActiveTab'),
}));
vi.mock(
  '$store/renderer/slices/workspace-agents/workspace-agents-slice',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-agents/workspace-agents-slice')
    >()),
    createAgentRequested: action('workspaceAgents/createAgentRequested'),
    createAgentWithSpecialistRequested: action(
      'workspaceAgents/createAgentWithSpecialistRequested',
    ),
  }),
);

vi.mock('$lib/components/workspace/WorkspaceLayout.svelte', async () => ({
  default: (await import('./__tests__/mocks/MockWorkspaceLayoutShell.svelte')).default,
}));
vi.mock('$lib/components/workspace/SidebarSkeleton.svelte', mockPart('sidebar-skeleton'));
vi.mock('$lib/components/workspace/ContentSkeleton.svelte', mockPart('content-skeleton'));
vi.mock('$lib/components/workspace/MultiSelectTabbedSidebar.svelte', mockPart('valid-sidebar'));
vi.mock('$lib/components/workspace/WorkspaceModals.svelte', mockPart('modals'));
vi.mock(
  '$features/workspace-home/components/WorkspaceHomeBannerHost.svelte',
  mockPart('home-banner'),
);
vi.mock('$features/workspace-home/components/MoveHomeDialogHost.svelte', mockPart('move-home'));
vi.mock('$lib/components/modals/InputDialog.svelte', mockPart('input-dialog'));
vi.mock('$lib/components/terminal/QuakeTerminalOverlay.svelte', mockPart('quake-terminal'));
vi.mock('$features/onboarding/OnboardingPage.svelte', mockPart('onboarding'));
vi.mock('$lib/components/workspace/CompactWorkspaceInitializer.svelte', mockPart('initializer'));
vi.mock('$features/guest-sessions/GuestEmptyState.svelte', mockPart('guest-empty-state'));
vi.mock(
  '$store/renderer/slices/guest-sessions/guest-sessions-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/guest-sessions/guest-sessions-selectors')
    >()),
    selectWindowGuestSession: () => readable(mocks.guestSession),
  }),
);
vi.mock('$lib/components/layout/panel-system', async () => {
  const component = (await import('./__tests__/mocks/MockWorkspaceSurfacePart.svelte')).default;
  const renderPart = component as unknown as (anchor: Node, props: Record<string, unknown>) => void;
  return {
    PanelLayout: (anchor: Node, props: Record<string, unknown>) =>
      renderPart(anchor, { ...props, marker: 'valid-panel-layout' }),
  };
});

import WorkspaceSurface from './WorkspaceSurface.svelte';
import {
  immediateMountStageScheduler,
  setMountStageScheduler,
} from '$lib/utils/staged-mount.svelte';
import { workspaceLoadRequested } from '$store/renderer/slices/workspace-lifecycle/workspace-lifecycle-slice';

function renderHost(workspaceId = 'workspace-1') {
  const result = render(WorkspaceSurface, { props: { workspaceId } });
  const host = result.container.querySelector<HTMLElement>('[data-workspace-surface]')!;
  Object.defineProperties(host, {
    clientWidth: { configurable: true, value: 960 },
    scrollWidth: { configurable: true, value: 960 },
  });
  return { ...result, host };
}

let restoreMountStageScheduler: () => void = () => {};
afterEach(() => {
  cleanup();
  restoreMountStageScheduler();
});
beforeEach(() => {
  // Most cases assert the fully mounted surface; the staged-mount describe
  // below swaps in a manual scheduler.
  restoreMountStageScheduler = setMountStageScheduler(immediateMountStageScheduler);
  mocks.state = withLegacyPrincipal({});
  mocks.loadState = { status: 'idle', error: null };
  mocks.workspace = null;
  mocks.guestSession = null;
  mocks.hidesAgentLifecycleActions = false;
  mocks.sidebarSide = 'left';
  mocks.dispatch.mockClear();
  mocks.usePanelShortcuts.mockClear();
});

describe('WorkspaceSurface agent lifecycle gate (multiplayer w4)', () => {
  function createAffordances(container: HTMLElement) {
    return [...container.querySelectorAll<HTMLElement>('[data-create-agent-affordance]')].map(
      (el) => el.dataset.createAgentAffordance,
    );
  }

  it('hands the sidebar and panel tree agent-creation handlers in an owner window', () => {
    mocks.loadState = { status: 'ready', error: null };
    mocks.workspace = { id: 'workspace-1', title: 'Owned' };

    const { container } = renderHost();

    expect(createAffordances(container).sort()).toEqual([
      'agent',
      'agent',
      'specialist',
      'specialist',
    ]);
  });

  it('withholds every agent-creation handler when lifecycle actions are hidden', () => {
    mocks.loadState = { status: 'ready', error: null };
    mocks.workspace = { id: 'workspace-1', title: 'Shared' };
    mocks.hidesAgentLifecycleActions = true;

    const { container } = renderHost();

    expect(container.querySelector('[data-workspace-surface-part="valid-sidebar"]')).not.toBeNull();
    expect(
      container.querySelector('[data-workspace-surface-part="valid-panel-layout"]'),
    ).not.toBeNull();
    expect(createAffordances(container)).toEqual([]);
  });
});

describe('WorkspaceSurface retired workspace (PROTOCOL §5.1 Retired workspaces)', () => {
  it('shows the read-only banner and withholds agent creation and the terminal', () => {
    mocks.loadState = { status: 'ready', error: null };
    mocks.workspace = { id: 'workspace-1', title: 'Old work', status: 'Retired' };

    const { container } = renderHost();

    expect(container.querySelector('[data-retired-workspace-banner]')).not.toBeNull();
    expect(
      container.querySelector('[data-workspace-surface-part="valid-panel-layout"]'),
    ).not.toBeNull();
    expect(container.querySelector('[data-create-agent-affordance]')).toBeNull();
    expect(container.querySelector('[data-workspace-surface-part="quake-terminal"]')).toBeNull();
  });

  it('shows no retired banner for an active workspace', () => {
    mocks.loadState = { status: 'ready', error: null };
    mocks.workspace = { id: 'workspace-1', title: 'Live', status: 'Active' };

    const { container } = renderHost();

    expect(container.querySelector('[data-retired-workspace-banner]')).toBeNull();
    expect(
      container.querySelector('[data-workspace-surface-part="quake-terminal"]'),
    ).not.toBeNull();
  });
});

describe('WorkspaceSurface zero-workspace route (/workspace/new)', () => {
  it('shows the workspace onboarding in an owner window and hides the nav', () => {
    const { container } = renderHost('new');
    expect(container.querySelector('[data-workspace-surface-part="onboarding"]')).toBeTruthy();
    expect(container.querySelector('[data-workspace-surface-part="guest-empty-state"]')).toBeNull();
    expect(mocks.dispatch).toHaveBeenCalledWith({
      type: 'sidebarNav/setOnboardingActive',
      payload: [true],
    });
  });

  it('shows the guest empty state instead of onboarding in a guest window and keeps the nav (multiplayer w4)', () => {
    mocks.guestSession = { id: 'guest-1', label: 'studio.local' };
    mocks.state = withLegacyPrincipal({}, 'guest');
    const { container } = renderHost('new');
    expect(
      container.querySelector('[data-workspace-surface-part="guest-empty-state"]'),
    ).toBeTruthy();
    expect(container.querySelector('[data-workspace-surface-part="onboarding"]')).toBeNull();
    expect(mocks.dispatch).toHaveBeenCalledWith({
      type: 'sidebarNav/setOnboardingActive',
      payload: [false],
    });
    expect(mocks.dispatch).not.toHaveBeenCalledWith({
      type: 'sidebarNav/setOnboardingActive',
      payload: [true],
    });
  });
});

describe('WorkspaceSurface terminal shell boundary', () => {
  it.each(['not_found', 'error'] as const)(
    'keeps the standard workspace shell-free for %s terminal state',
    (kind) => {
      mocks.loadState = {
        status: kind === 'not_found' ? 'not-found' : 'error',
        error: {
          kind,
          message: kind === 'error' ? 'Backend unavailable' : 'Workspace not found',
        },
      };
      const { container, host } = renderHost();
      const states = [
        ...container.querySelectorAll<HTMLElement>('[data-workspace-terminal-state]'),
      ];

      expect(states).toHaveLength(1);
      expect(screen.getAllByRole('button', { name: 'All workspaces' })).toHaveLength(1);
      expect(host.scrollWidth).toBeLessThanOrEqual(host.clientWidth);
      expect(container.querySelector('[data-workspace-layout]')).toBeNull();
      expect(container.querySelector('[data-workspace-sidebar]')).toBeNull();
      expect(container.querySelector('[data-panel-canvas]')).toBeNull();
      expect(container.querySelector('[data-terminal-dock]')).toBeNull();
      expect(container.querySelector('[data-resize-handle]')).toBeNull();
      expect(
        container.querySelector('[data-workspace-surface-part="sidebar-skeleton"]'),
      ).toBeNull();
      expect(
        container.querySelector('[data-workspace-surface-part="content-skeleton"]'),
      ).toBeNull();
    },
  );

  it('renders loading selector state with the standard shell and skeletons', () => {
    mocks.loadState = { status: 'loading', error: null };
    const { container, host } = renderHost();
    expect(container.querySelectorAll('[data-workspace-layout]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-workspace-sidebar]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-panel-canvas]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-terminal-dock]')).toHaveLength(1);
    expect(container.querySelector('[data-workspace-terminal-state]')).toBeNull();
    expect(host.scrollWidth).toBeLessThanOrEqual(host.clientWidth);
    expect(
      container.querySelectorAll('[data-workspace-surface-part="content-skeleton"]'),
    ).toHaveLength(1);
    expect(
      container.querySelectorAll('[data-workspace-surface-part="sidebar-skeleton"]'),
    ).toHaveLength(1);
  });

  it.each(['cached-ready', 'ready'] as const)(
    'renders the canonical workspace result for %s selector state',
    (status) => {
      mocks.loadState = { status, error: null };
      mocks.workspace = { id: 'workspace-valid', title: 'Valid workspace' };
      const { container, host } = renderHost();
      expect(container.querySelectorAll('[data-workspace-layout]')).toHaveLength(1);
      expect(container.querySelectorAll('[data-workspace-sidebar]')).toHaveLength(1);
      expect(container.querySelectorAll('[data-panel-canvas]')).toHaveLength(1);
      expect(container.querySelectorAll('[data-terminal-dock]')).toHaveLength(1);
      expect(container.querySelector('[data-workspace-terminal-state]')).toBeNull();
      expect(host.scrollWidth).toBeLessThanOrEqual(host.clientWidth);
      expect(
        container.querySelectorAll('[data-workspace-surface-part="valid-panel-layout"]'),
      ).toHaveLength(1);
      expect(
        container.querySelectorAll('[data-workspace-surface-part="valid-sidebar"]'),
      ).toHaveLength(1);
    },
  );

  it.each(['left', 'right'] as const)(
    'hands the store-owned %s sidebar side to the workspace layout',
    (side) => {
      mocks.sidebarSide = side;
      mocks.loadState = { status: 'ready', error: null };
      mocks.workspace = { id: 'workspace-valid', title: 'Valid workspace' };
      const { container } = renderHost();
      expect(
        container.querySelector('[data-workspace-layout]')?.getAttribute('data-sidebar-side'),
      ).toBe(side);
    },
  );

  it('keys the sidebar and panel tree layouts by the domain workspace ID', async () => {
    mocks.loadState = { status: 'ready', error: null };
    mocks.workspace = { id: 'workspace-valid', title: 'Valid workspace' };
    const view = renderHost('workspace-valid');
    const layoutIds = () =>
      ['valid-sidebar', 'valid-panel-layout'].map((part) =>
        view.container
          .querySelector(`[data-workspace-surface-part="${part}"]`)
          ?.getAttribute('data-layout-id'),
      );
    expect(layoutIds()).toEqual(['workspace-valid', 'workspace-valid']);

    mocks.workspace = { id: 'workspace-other', title: 'Other workspace' };
    await view.rerender({ workspaceId: 'workspace-other' });
    expect(layoutIds()).toEqual(['workspace-other', 'workspace-other']);
  });

  it('scopes the route context to the explicit workspace ID and remounts on switches', async () => {
    mocks.loadState = { status: 'ready', error: null };
    mocks.workspace = { id: 'workspace-a', title: 'A' };
    const view = renderHost('workspace-a');
    const routeWorkspaceId = () =>
      view.container
        .querySelector('[data-workspace-surface-part="valid-panel-layout"]')
        ?.getAttribute('data-route-workspace-id');
    expect(routeWorkspaceId()).toBe('workspace-a');

    // The provider freezes its context at mount, so only a remount can move it.
    mocks.workspace = { id: 'workspace-b', title: 'B' };
    await view.rerender({ workspaceId: 'workspace-b' });
    expect(routeWorkspaceId()).toBe('workspace-b');
  });

  it('exposes a null route context for the onboarding route', () => {
    const { container } = renderHost('new');
    expect(
      container
        .querySelector('[data-workspace-surface-part="onboarding"]')
        ?.getAttribute('data-route-workspace-id'),
    ).toBe('null');
  });

  it('keeps optimistic presentation in the shell without a loaded sidebar', () => {
    mocks.loadState = { status: 'optimistic', error: null };
    mocks.workspace = { id: 'optimistic-1', title: 'Creating workspace' };
    const { container } = renderHost('optimistic-1');

    expect(container.querySelector('[data-workspace-layout]')).toBeTruthy();
    expect(container.querySelector('[data-workspace-terminal-state]')).toBeNull();
    expect(
      container.querySelector('[data-workspace-surface-part="content-skeleton"]'),
    ).toBeTruthy();
    expect(container.querySelector('[data-workspace-surface-part="valid-sidebar"]')).toBeNull();
    expect(container.querySelector('[data-workspace-surface-part="sidebar-skeleton"]')).toBeNull();
  });
});

describe('WorkspaceSurface session lifecycle', () => {
  it('dispatches canonical load intent while preserving A→B→A sessions', async () => {
    const view = render(WorkspaceSurface, { props: { workspaceId: 'workspace-a' } });

    await waitFor(() =>
      expect(mocks.dispatch).toHaveBeenCalledWith(workspaceLoadRequested('workspace-a')),
    );
    await view.rerender({ workspaceId: 'workspace-b' });
    await view.rerender({ workspaceId: 'workspace-a' });
    await waitFor(() => {
      const loadActions = mocks.dispatch.mock.calls
        .map(([dispatched]) => dispatched)
        .filter(
          (dispatched) => (dispatched as { type?: string }).type === workspaceLoadRequested.type,
        );
      expect(loadActions).toEqual([
        workspaceLoadRequested('workspace-a'),
        workspaceLoadRequested('workspace-b'),
        workspaceLoadRequested('workspace-a'),
      ]);
    });
    view.unmount();

    const destructiveActionTypes = new Set([
      'workspace-lifecycle/workspaceUnmounted',
      'workspaceAgents/setAgents',
      'workspaceAgents/setAgentsLoaded',
    ]);
    const destructiveActions = mocks.dispatch.mock.calls
      .map(([dispatched]) => dispatched as { type?: string })
      .filter((dispatched) => dispatched.type && destructiveActionTypes.has(dispatched.type));

    expect(destructiveActions).toEqual([]);
  });

  it.each(['', 'undefined', 'new'])(
    'does not dispatch load intent for non-loadable route %j',
    async (workspaceId) => {
      render(WorkspaceSurface, { props: { workspaceId } });
      await Promise.resolve();
      expect(mocks.dispatch).not.toHaveBeenCalledWith(workspaceLoadRequested(workspaceId));
    },
  );

  it('gates inactive shortcuts and active-only chrome while retaining the panel tree', () => {
    mocks.loadState = { status: 'ready', error: null };
    mocks.workspace = { id: 'inactive-workspace', title: 'Inactive' };

    const { container } = render(WorkspaceSurface, {
      props: { workspaceId: 'inactive-workspace', active: false },
    });

    const shortcutConfig = mocks.usePanelShortcuts.mock.calls.at(-1)?.[0] as {
      enabled: boolean;
    };
    expect(shortcutConfig.enabled).toBe(false);
    expect(
      container
        .querySelector('[data-workspace-surface-part="valid-panel-layout"]')
        ?.getAttribute('data-active'),
    ).toBe('false');
    expect(container.querySelector('[data-workspace-surface-part="valid-sidebar"]')).toBeNull();
    expect(container.querySelector('[data-workspace-surface-part="quake-terminal"]')).toBeNull();
    expect(container.querySelector('[data-workspace-surface-part="modals"]')).toBeNull();
    expect(mocks.dispatch).not.toHaveBeenCalledWith(workspaceLoadRequested('inactive-workspace'));
  });
});

describe('WorkspaceSurface staged first mount', () => {
  function manualScheduler() {
    const queued: Array<() => void> = [];
    const restore = setMountStageScheduler({
      afterNextFrame: (fn) => queued.push(fn),
      nextTask: (fn) => queued.push(fn),
    });
    restoreMountStageScheduler = restore;
    return {
      get pending() {
        return queued.length;
      },
      step() {
        const next = queued.shift();
        if (!next) throw new Error('no queued mount stage');
        flushSync(next);
      },
    };
  }

  function part(container: HTMLElement, marker: string) {
    return container.querySelectorAll(`[data-workspace-surface-part="${marker}"]`).length;
  }

  it('commits the skeleton shell first, then mounts the panels and the sidebar in later tasks', () => {
    const stages = manualScheduler();
    mocks.loadState = { status: 'ready', error: null };
    mocks.workspace = { id: 'workspace-valid', title: 'Valid workspace' };
    const { container } = renderHost();

    expect(container.querySelectorAll('[data-workspace-layout]')).toHaveLength(1);
    expect(part(container, 'content-skeleton')).toBe(1);
    expect(part(container, 'sidebar-skeleton')).toBe(1);
    expect(part(container, 'valid-panel-layout')).toBe(0);
    expect(part(container, 'valid-sidebar')).toBe(0);

    stages.step();
    expect(part(container, 'valid-panel-layout')).toBe(1);
    expect(part(container, 'content-skeleton')).toBe(0);
    expect(part(container, 'valid-sidebar')).toBe(0);

    stages.step();
    expect(part(container, 'valid-sidebar')).toBe(1);
    expect(part(container, 'sidebar-skeleton')).toBe(0);
  });

  it('mounts the creation surface synchronously', () => {
    const stages = manualScheduler();
    const { container } = renderHost('new');
    expect(container.querySelector('[data-workspace-surface-part="onboarding"]')).toBeTruthy();
    expect(stages.pending).toBe(0);
  });

  it('drops queued stages when the surface unmounts before they run', () => {
    const stages = manualScheduler();
    mocks.loadState = { status: 'ready', error: null };
    mocks.workspace = { id: 'workspace-valid', title: 'Valid workspace' };
    const { unmount } = renderHost();
    unmount();
    expect(() => {
      while (stages.pending > 0) stages.step();
    }).not.toThrow();
  });
});
