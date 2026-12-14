/** @vitest-environment jsdom */
import { cleanup, render } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PanelState, PanelTab } from '$store/renderer/slices/panel-layout/panel-layout-types';

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  state: { panelLayout: { byWorkspaceId: {} } },
}));
const readable = <T>(value: T) => ({
  subscribe(run: (current: T) => void) {
    run(value);
    return () => {};
  },
});

vi.mock('$store/renderer/store', async () => ({
  store: (await import('$store/renderer/utils/test-helpers/selector-runtime')).withSelectorRuntime({
    dispatch: mocks.dispatch,
    state: mocks.state,
  }),
}));
vi.mock('$store/renderer/slices/tab-state/tab-state-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/tab-state/tab-state-selectors')
  >()),
  selectIsDragging: () => readable(false),
}));
vi.mock(
  '$store/renderer/slices/user-preferences/user-preferences-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/user-preferences/user-preferences-selectors')
    >()),
    selectLabsMultiplayerEnabled: () => readable(false),
  }),
);
vi.mock(
  '$store/renderer/slices/workspace-discussion/workspace-discussion-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-discussion/workspace-discussion-selectors')
    >()),
    selectDiscussionUnread: () => readable({ count: 0, firstSequence: null }),
  }),
);
vi.mock('$store/renderer/slices/panel-layout/panel-layout-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/panel-layout/panel-layout-selectors')
  >()),
  selectRecentlyClosed: () => readable([]),
  selectPanelColumnCount: () => readable(1),
  selectPanelLayoutWorkspace: { select: () => null },
}));
vi.mock(
  '$store/renderer/slices/workspace-notes/workspace-notes-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-notes/workspace-notes-selectors')
    >()),
    selectNoteById: { select: () => null },
  }),
);
vi.mock('$store/renderer/slices/specialists/specialists-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/specialists/specialists-selectors')
  >()),
  filterSpecialistsByGitHubAuth: (specialists: unknown[]) => specialists,
  filterPickableSpecialists: (specialists: unknown[]) => specialists,
  selectSpecialistName: { select: () => null },
  selectSpecialists: () => readable([]),
}));
vi.mock('$store/renderer/slices/daemon-health/daemon-health-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/daemon-health/daemon-health-selectors')
  >()),
  selectIsDaemonLocal: () => readable(true),
}));
vi.mock('$store/renderer/slices/github-auth/github-auth-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/github-auth/github-auth-selectors')
  >()),
  selectGitHubAuthIsAuthenticated: () => readable(false),
}));
vi.mock('$store/renderer/slices/workspace/workspace-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/workspace/workspace-selectors')
  >()),
  selectWorkspaceById: { select: () => null },
  selectIsWorkspaceHostLocal: () => readable(true),
}));
vi.mock(
  '$store/renderer/slices/workspace-agents/workspace-agents-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-agents/workspace-agents-selectors')
    >()),
    selectAllWorkspaceAgents: () => readable([]),
  }),
);
vi.mock('$features/remote-machines/remote-machines-selectors', () => ({
  selectRemoteMachine: () => readable(null),
}));
vi.mock('$store/renderer/slices/agent-session/agent-session-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/agent-session/agent-session-selectors')
  >()),
  selectAgentProvider: () => readable(undefined),
  selectAgentIsResponding: Object.assign(() => readable(false), { select: () => false }),
  selectAgentIsBlockedWaiting: () => readable(false),
  selectAgentAttentionRequest: () => readable(null),
  selectAgentSession: () => readable(null),
}));
vi.mock(
  '$store/renderer/slices/pending-submissions/pending-submissions-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/pending-submissions/pending-submissions-selectors')
    >()),
    selectPendingSubmissionEntry: { select: () => undefined },
  }),
);
vi.mock('$store/renderer/slices/agent-queue/agent-queue-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/agent-queue/agent-queue-selectors')
  >()),
  selectAgentQueueMessages: Object.assign(() => readable([]), { select: () => [] }),
}));
vi.mock('$store/renderer/slices/permission/permission-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/permission/permission-selectors')
  >()),
  selectPendingCount: () => readable(0),
  selectPermissionRequests: () => readable([]),
}));
vi.mock('$store/renderer/slices/hud/hud-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/hud/hud-selectors')>()),
  selectHudAgentHasPendingQuestion: () => readable(false),
}));
vi.mock('$lib/components/patterns/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('$features/agent/components/agent-avatar/AgentAvatar.svelte', async () => ({
  default: (await import('$lib/components/workspace/__tests__/mocks/MockAgentAvatar.svelte'))
    .default,
}));
vi.mock('$features/agent/components/agent-avatar/AgentAvatarWithState.svelte', async () => ({
  default: (await import('$lib/components/workspace/__tests__/mocks/MockAgentAvatar.svelte'))
    .default,
}));
vi.mock('../PanelEmptyState.svelte', async () => ({
  default: (await import('$lib/components/workspace/__tests__/mocks/MockAgentAvatar.svelte'))
    .default,
}));
vi.mock('../PanelContentRenderer.svelte', async () => ({
  default: (await import('./mocks/BannerRegisteringContent.svelte')).default,
}));
vi.mock('svelte-fa', async () => ({
  default: (await import('$lib/components/ui/__tests__/mocks/Fa.svelte')).default,
}));

import { createRawSnippet, flushSync } from 'svelte';
import Panel from '../Panel.svelte';
import { contextRef } from './mocks/banner-context-ref';

function tab(id: string, type: PanelTab['type']): PanelTab {
  return { id, type, title: id, closable: true };
}

function panel(tabs: PanelTab[], activeTabId = tabs[0].id): PanelState {
  return { id: 'panel-1', tabs, activeTabId };
}

function renderPanel(state: PanelState, active = true) {
  const view = render(Panel, {
    props: { panel: state, workspaceId: 'workspace-1', layoutId: 'workspace-1', active },
  });
  const banners = () =>
    Array.from(view.container.querySelectorAll<HTMLElement>('[data-testid="panel-banner"]'));
  return { ...view, banners };
}

function rawBanner(label: string) {
  return createRawSnippet(() => ({
    render: () => `<div data-testid="panel-banner">${label}</div>`,
  }));
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  contextRef.current = null;
});

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

describe('panel banner', () => {
  it("shows the active tab's banner in the panel, outside the tab's content", () => {
    const { banners } = renderPanel(panel([tab('tab-1', 'agent')]));

    expect(banners().map((banner) => banner.textContent)).toEqual(['tab-1']);
    const [banner] = banners();
    expect(banner.closest('[data-panel-id="panel-1"]')).not.toBeNull();
    expect(banner.closest('[data-tab-id]')).toBeNull();
  });

  it('renders no banner when the active tab registers none', () => {
    const { banners } = renderPanel(panel([tab('tab-1', 'file')]));

    expect(banners()).toEqual([]);
  });

  it("swaps to the newly active tab's banner on a tab switch", async () => {
    const tabs = [tab('tab-a', 'agent'), tab('tab-b', 'agent')];
    const { rerender, banners } = renderPanel(panel(tabs, 'tab-a'));
    expect(banners().map((banner) => banner.textContent)).toEqual(['tab-a']);

    await rerender({ panel: panel(tabs, 'tab-b') });

    expect(banners().map((banner) => banner.textContent)).toEqual(['tab-b']);
  });

  it('drops the banner when the active tab stops registering one', async () => {
    const tabs = [tab('tab-a', 'agent'), tab('tab-b', 'file')];
    const { rerender, banners } = renderPanel(panel(tabs, 'tab-a'));
    expect(banners()).toHaveLength(1);

    await rerender({ panel: panel(tabs, 'tab-b') });

    expect(banners()).toEqual([]);
  });

  it('shows no banner while the panel is inactive', () => {
    const { banners } = renderPanel(panel([tab('tab-1', 'agent')]), false);

    expect(banners()).toEqual([]);
  });

  it('keeps the replacement banner when a stale unregister arrives', () => {
    const { banners } = renderPanel(panel([tab('tab-1', 'file')]));
    const first = rawBanner('first');
    const replacement = rawBanner('replacement');

    let unregisterFirst = () => {};
    let unregisterReplacement = () => {};
    flushSync(() => (unregisterFirst = contextRef.current!.register(first)));
    flushSync(() => (unregisterReplacement = contextRef.current!.register(replacement)));
    // The deactivated tab's late cleanup must not clobber the newer banner.
    flushSync(() => unregisterFirst());
    expect(banners().map((banner) => banner.textContent)).toEqual(['replacement']);

    flushSync(() => unregisterReplacement());
    expect(banners()).toEqual([]);
  });
});
