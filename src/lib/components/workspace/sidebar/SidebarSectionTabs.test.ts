import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSession } from '$shared/types';
import type { WorkspaceInvite } from '$features/workspace-sharing/types';
import { setMultiSelectSidebarSelectedTabs } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
import SidebarSectionTabs from './SidebarSectionTabs.svelte';

const live = await vi.hoisted(async () => {
  const { writable } = await import('svelte/store');
  return {
    agents: writable<AgentSession[]>([]),
    selected: writable(['agents']),
    unread: writable(false),
    collaborator: writable(false),
    scriptContext: writable<string | null>('owner-context'),
    people: writable([]),
    invites: writable<WorkspaceInvite[]>([]),
    plainFolder: writable(false),
    hidden: writable<string[]>([]),
    hasBrowserTabs: writable(false),
    browserLayoutId: {
      current: null as null | { subscribe: (run: (id: string) => void) => () => void },
    },
    terminals: writable<{ id: string }[]>([]),
    scripts: writable<{ id: string; runtime: { status: string } }[]>([]),
    scriptsSettled: writable(true),
    dispatch: vi.fn(),
  };
});

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  return createAppStoreMockModule({ dispatch: live.dispatch });
});

vi.mock('$store/renderer/slices/workspace-agents/workspace-agents-selectors', async (original) => ({
  ...(await original<
    typeof import('$store/renderer/slices/workspace-agents/workspace-agents-selectors')
  >()),
  selectAllWorkspaceAgents: () => live.agents,
  selectWorkspaceHasUnreadForegroundAgents: () => live.unread,
}));

vi.mock('$store/renderer/slices/sidebar-nav/sidebar-nav-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/sidebar-nav/sidebar-nav-selectors')
  >()),
  selectMultiSelectSidebarSelectedTabIds: () => live.selected,
  selectHiddenSidebarTabIds: () => live.hidden,
}));

vi.mock('$store/renderer/slices/workspace/workspace-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/workspace/workspace-selectors')
  >()),
  selectIsWorkspaceCollaborator: () => live.collaborator,
  selectWorkspaceSavedScriptContext: () => live.scriptContext,
  selectIsPlainFolderWorkspace: () => live.plainFolder,
}));

vi.mock('$store/renderer/slices/panel-layout/panel-layout-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/panel-layout/panel-layout-selectors')
  >()),
  selectWorkspaceHasBrowserTabs: (layoutId: typeof live.browserLayoutId.current) => {
    live.browserLayoutId.current = layoutId;
    return live.hasBrowserTabs;
  },
}));

vi.mock('$store/renderer/slices/terminals/terminals-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/terminals/terminals-selectors')
  >()),
  selectTerminalsForWorkspace: () => live.terminals,
}));

vi.mock('$store/renderer/slices/scripts/scripts-selectors', async (importOriginal) => {
  const { derived } = await import('svelte/store');
  return {
    ...(await importOriginal<typeof import('$store/renderer/slices/scripts/scripts-selectors')>()),
    selectWorkspaceScriptEntries: () => live.scripts,
    selectWorkspaceScriptsConfirmedEmpty: () =>
      derived([live.scripts, live.scriptsSettled], ([scripts, settled]) =>
        settled ? scripts.length === 0 : false,
      ),
  };
});

vi.mock('$store/renderer/slices/presence/presence-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/presence/presence-selectors')>()),
  selectWorkspacePeopleTilePeople: () => live.people,
}));

vi.mock(
  '$store/renderer/slices/workspace-share/workspace-share-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-share/workspace-share-selectors')
    >()),
    selectWorkspacePeopleInvites: () => live.invites,
  }),
);

function agent(id: string, overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id,
    workspaceId: 'workspace',
    status: 'idle',
    messages: [],
    createdAt: '2026-10-23T12:00:00Z',
    updatedAt: '2026-10-23T12:00:00Z',
    ...overrides,
  } as AgentSession;
}

beforeEach(() => {
  live.hidden.set([]);
  live.agents.set([]);
  live.selected.set(['agents']);
  live.unread.set(false);
  live.collaborator.set(false);
  live.scriptContext.set('owner-context');
  live.people.set([]);
  live.invites.set([]);
  live.plainFolder.set(false);
  live.hasBrowserTabs.set(false);
  live.terminals.set([]);
  live.scripts.set([]);
  live.scriptsSettled.set(true);
  live.dispatch.mockClear();
});

afterEach(cleanup);

describe('sidebar main-agent identity', () => {
  it('keeps People reachable for a pending invitation without live people', async () => {
    live.selected.set(['people']);
    live.invites.set([{ id: 'pending-invite' } as WorkspaceInvite]);
    const view = render(SidebarSectionTabs, { props: { workspaceId: 'workspace' } });
    await waitFor(() =>
      expect(
        view.getByRole('tab', { name: 'People', exact: true }).getAttribute('aria-selected'),
      ).toBe('true'),
    );
    live.invites.set([]);
    await waitFor(() =>
      expect(view.queryByRole('tab', { name: 'People', exact: true })).toBeNull(),
    );
    expect(
      view.getByRole('tab', { name: 'Agents', exact: true }).getAttribute('aria-selected'),
    ).toBe('true');
  });

  it('keeps the coordinator identity across section changes and follows its live state', async () => {
    const ordinary = agent('conversation');
    const main = agent('main', {
      metadata: { specialist: 'spec-writer' },
      status: 'active',
      isStreaming: true,
    });
    live.agents.set([ordinary, main]);
    const view = render(SidebarSectionTabs, { props: { workspaceId: 'workspace' } });
    const identity = () => view.container.querySelector('[data-sidebar-main-agent]');
    const avatarState = () => identity()?.querySelector('[data-avatar-state]');

    await waitFor(() => expect(identity()?.getAttribute('data-sidebar-main-agent')).toBe('main'));
    expect(avatarState()?.getAttribute('data-avatar-state')).toBe('running');
    live.selected.set(['context']);
    await waitFor(() =>
      expect(view.getByRole('tab', { name: 'Context' }).getAttribute('aria-selected')).toBe('true'),
    );
    expect(identity()?.getAttribute('data-sidebar-main-agent')).toBe('main');

    live.agents.set([ordinary, { ...main, status: 'idle', isStreaming: false } as AgentSession]);
    await waitFor(() => expect(avatarState()?.getAttribute('data-avatar-state')).toBe('idle'));
    expect(identity()?.getAttribute('aria-hidden')).toBe('true');
    expect(view.getByRole('tab', { name: 'Agents', exact: true })).toBeTruthy();

    live.unread.set(true);
    live.agents.set([
      ordinary,
      { ...main, status: 'idle', isStreaming: false, hasUnread: true } as AgentSession,
    ]);
    await waitFor(() =>
      expect(view.container.querySelector('[data-sidebar-tab-unread-dot]')).not.toBeNull(),
    );
    expect(avatarState()?.getAttribute('data-avatar-state')).toBe('idle');
    expect(identity()?.querySelector('[data-avatar-unread-dot]')).toBeNull();
  });

  it('uses the robot when no eligible main agent exists and recovers as agents load', async () => {
    const delegated = agent('delegated', {
      parentSessionId: 'parent',
      metadata: { specialist: 'spec-writer' },
    });
    const background = agent('background', { isBackground: true });
    const retired = agent('retired', { retiredAt: '2026-10-23T13:00:00Z' });
    live.agents.set([delegated, background, retired]);
    const view = render(SidebarSectionTabs, { props: { workspaceId: 'workspace' } });
    const tab = () => view.getByRole('tab', { name: 'Agents', exact: true });

    expect(tab().querySelector('[data-sidebar-main-agent]')).toBeNull();
    expect(tab().querySelector('[data-icon="robot"]')).not.toBeNull();

    live.agents.set([delegated, background, retired, agent('main')]);
    await waitFor(() =>
      expect(
        tab().querySelector('[data-sidebar-main-agent]')?.getAttribute('data-sidebar-main-agent'),
      ).toBe('main'),
    );
    expect(tab().querySelector('[data-icon="robot"]')).toBeNull();

    await view.rerender({ workspaceId: 'another-workspace' });
    await waitFor(() => expect(tab().querySelector('[data-sidebar-main-agent]')).toBeNull());
    expect(tab().querySelector('[data-icon="robot"]')).not.toBeNull();
  });
});

describe.each(['horizontal', 'vertical'] as const)('%s section activation', (orientation) => {
  it('opens defaults immediately when collapsed and on repeated selection when expanded', async () => {
    const onActivate = vi.fn();
    const view = render(SidebarSectionTabs, {
      props: { workspaceId: 'workspace', orientation, onActivate },
    });
    const agents = view.getByRole('tab', { name: 'Agents', exact: true });
    await fireEvent.pointerEnter(agents, { pointerType: 'mouse' });
    expect(onActivate).not.toHaveBeenCalled();
    await fireEvent.click(agents);
    expect(onActivate.mock.calls).toEqual([['agents']]);
    onActivate.mockClear();
    live.dispatch.mockClear();
    const context = view.getByRole('tab', { name: 'Context' });
    await fireEvent.click(context);
    if (orientation === 'horizontal') {
      expect(onActivate).not.toHaveBeenCalled();
      expect(live.dispatch.mock.calls).toEqual([
        [setMultiSelectSidebarSelectedTabs('workspace', ['context'])],
      ]);
      live.selected.set(['context']);
      await waitFor(() => expect(context.getAttribute('aria-selected')).toBe('true'));
      await fireEvent.click(context);
    }
    expect(onActivate.mock.calls).toEqual([['context']]);
  });

  it.each(['Enter', ' '])('activates a selected section exactly once with %s', async (key) => {
    const onActivate = vi.fn();
    const view = render(SidebarSectionTabs, {
      props: { workspaceId: 'workspace', orientation, onActivate },
    });
    const agents = view.getByRole('tab', { name: 'Agents', exact: true });
    await fireEvent.keyDown(agents, { key });
    await fireEvent.keyUp(agents, { key });
    expect(onActivate.mock.calls).toEqual([['agents']]);
  });
});

describe('plain-folder workspaces', () => {
  it('hides the Changes tab and falls back from a saved Changes selection', async () => {
    live.plainFolder.set(true);
    live.selected.set(['changes']);
    const view = render(SidebarSectionTabs, { props: { workspaceId: 'workspace' } });

    expect(view.queryByRole('tab', { name: 'Changes' })).toBeNull();
    expect(view.getByRole('tab', { name: 'Files' })).toBeTruthy();
    expect(
      view.getByRole('tab', { name: 'Agents', exact: true }).getAttribute('aria-selected'),
    ).toBe('true');
  });

  it('keeps the Changes tab for a git workspace', async () => {
    live.selected.set(['changes']);
    const view = render(SidebarSectionTabs, { props: { workspaceId: 'workspace' } });

    expect(view.getByRole('tab', { name: 'Changes' }).getAttribute('aria-selected')).toBe('true');
  });
});

describe('hidden sidebar icons', () => {
  it('leaves hidden icons out of the collapsed rail, even an open section', () => {
    live.hidden.set(['files', 'changes']);
    live.selected.set(['files']);
    const view = render(SidebarSectionTabs, {
      props: { workspaceId: 'workspace', orientation: 'vertical' },
    });

    expect(view.queryByRole('tab', { name: 'Files' })).toBeNull();
    expect(view.queryByRole('tab', { name: 'Changes' })).toBeNull();
    expect(view.getByRole('tab', { name: 'Context' })).toBeTruthy();
  });

  it('keeps every section tab in the expanded sidebar', () => {
    live.hidden.set(['files', 'changes']);
    const view = render(SidebarSectionTabs, { props: { workspaceId: 'workspace' } });

    expect(view.getByRole('tab', { name: 'Files' })).toBeTruthy();
    expect(view.getByRole('tab', { name: 'Changes' })).toBeTruthy();
  });
});

// The packaged-app build smoke opens the Agents panel through this selector
// (e2e/build-smoke-helpers.ts → openAgentsSidebarPanel). Renaming it without
// updating that helper broke the nightly Build Smoke from 2026-10-30.
describe('build-smoke Agents tab selector contract', () => {
  it('exposes the Agents tab as [data-sidebar-section-tab="agents"] and selects it on click', async () => {
    live.selected.set(['context']);
    const view = render(SidebarSectionTabs, { props: { workspaceId: 'workspace' } });
    const agents = view.container.querySelector<HTMLElement>('[data-sidebar-section-tab="agents"]');
    expect(agents).toBe(view.getByRole('tab', { name: 'Agents', exact: true }));
    live.dispatch.mockClear();
    await fireEvent.click(agents!);
    expect(live.dispatch.mock.calls).toEqual([
      [setMultiSelectSidebarSelectedTabs('workspace', ['agents'])],
    ]);
  });
});

describe('content-gated sections', () => {
  const tab = (view: { container: HTMLElement }, tabId: string) =>
    view.container.querySelector(`[data-sidebar-section-tab="${tabId}"]`);

  it.each(['horizontal', 'vertical'] as const)(
    'shows Browsers only while the workspace has a browser tab (%s)',
    async (orientation) => {
      live.selected.set(['browser']);
      const view = render(SidebarSectionTabs, {
        props: { workspaceId: 'workspace', orientation },
      });
      expect(tab(view, 'browser')).toBeNull();
      expect(tab(view, 'agents')?.getAttribute('aria-selected')).toBe('true');

      live.hasBrowserTabs.set(true);
      await waitFor(() =>
        expect(view.getByRole('tab', { name: 'Browsers' }).getAttribute('aria-selected')).toBe(
          'true',
        ),
      );
      expect(view.container.querySelector('[data-sidebar-tab-in-use-dot]')).toBeNull();

      live.hasBrowserTabs.set(false);
      await waitFor(() => expect(tab(view, 'browser')).toBeNull());
    },
  );

  it('drops an open Browsers section from the saved selection when it empties', async () => {
    live.selected.set(['browser', 'files']);
    live.hasBrowserTabs.set(true);
    const view = render(SidebarSectionTabs, { props: { workspaceId: 'workspace' } });
    expect(tab(view, 'browser')).not.toBeNull();
    live.dispatch.mockClear();

    live.hasBrowserTabs.set(false);
    await waitFor(() =>
      expect(live.dispatch.mock.calls).toEqual([
        [setMultiSelectSidebarSelectedTabs('workspace', ['files'])],
      ]),
    );
  });

  it('drops an open Shells section from the saved selection when it empties', async () => {
    live.selected.set(['shell']);
    live.terminals.set([{ id: 'terminal-1' }]);
    const view = render(SidebarSectionTabs, { props: { workspaceId: 'workspace' } });
    expect(tab(view, 'shell')).not.toBeNull();
    live.dispatch.mockClear();

    live.terminals.set([]);
    await waitFor(() =>
      expect(live.dispatch.mock.calls).toEqual([
        [setMultiSelectSidebarSelectedTabs('workspace', ['agents'])],
      ]),
    );
  });

  it('keeps a saved Browsers selection that has not loaded yet', async () => {
    live.selected.set(['browser']);
    render(SidebarSectionTabs, { props: { workspaceId: 'workspace' } });
    live.dispatch.mockClear();
    live.scripts.set([{ id: 'build', runtime: { status: 'exited' } }]);
    await Promise.resolve();
    expect(live.dispatch).not.toHaveBeenCalled();
  });

  it('reads browser tabs from the panel layout the sidebar serves', async () => {
    const { get } = await import('svelte/store');
    render(SidebarSectionTabs, {
      props: { workspaceId: 'workspace', panelLayoutId: 'compact-layout' },
    });
    expect(get(live.browserLayoutId.current!)).toBe('compact-layout');
  });

  it('shows Browsers for a running script that serves a page', async () => {
    const view = render(SidebarSectionTabs, { props: { workspaceId: 'workspace' } });
    expect(tab(view, 'browser')).toBeNull();
    live.scripts.set([
      {
        id: 'dev',
        name: 'dev',
        runtime: { status: 'running', detectedUrl: 'http://localhost:5173' },
      } as never,
    ]);
    await waitFor(() => expect(tab(view, 'browser')).not.toBeNull());
  });

  it.each(['horizontal', 'vertical'] as const)(
    'shows Shells only while the workspace has a terminal or saved script (%s)',
    async (orientation) => {
      live.selected.set(['shell']);
      const view = render(SidebarSectionTabs, {
        props: { workspaceId: 'workspace', orientation },
      });
      expect(tab(view, 'shell')).toBeNull();

      live.terminals.set([{ id: 'terminal-1' }]);
      await waitFor(() =>
        expect(
          view.getByRole('tab', { name: 'Shells (in use)' }).getAttribute('aria-selected'),
        ).toBe('true'),
      );
      live.terminals.set([]);
      await waitFor(() => expect(tab(view, 'shell')).toBeNull());

      live.scripts.set([{ id: 'build', runtime: { status: 'exited' } }]);
      await waitFor(() => expect(view.getByRole('tab', { name: 'Shells' })).toBeTruthy());
    },
  );

  it('shows Shells until the script list is confirmed empty', async () => {
    live.scriptsSettled.set(false);
    const view = render(SidebarSectionTabs, { props: { workspaceId: 'workspace' } });
    expect(view.getByRole('tab', { name: 'Shells' })).toBeTruthy();

    live.scriptsSettled.set(true);
    await waitFor(() => expect(tab(view, 'shell')).toBeNull());
  });

  it('keeps Shells out for a collaborator whose only shells are raw terminals', async () => {
    live.collaborator.set(true);
    live.terminals.set([{ id: 'terminal-1' }]);
    const view = render(SidebarSectionTabs, { props: { workspaceId: 'workspace' } });
    expect(tab(view, 'shell')).toBeNull();

    live.scripts.set([{ id: 'build', runtime: { status: 'exited' } }]);
    await waitFor(() => expect(tab(view, 'shell')).not.toBeNull());
    expect(view.container.querySelector('[data-sidebar-tab-in-use-dot]')).toBeNull();
  });
});

describe('sidebar in-use dots', () => {
  const dot = (view: { container: HTMLElement }, tabId: string) =>
    view.container.querySelector(
      `[data-sidebar-section-tab="${tabId}"] [data-sidebar-tab-in-use-dot]`,
    );

  it('marks Shell for an open terminal or a live script, not an idle one', async () => {
    const view = render(SidebarSectionTabs, { props: { workspaceId: 'workspace' } });
    live.scripts.set([{ id: 'build', runtime: { status: 'exited' } }]);
    await waitFor(() => expect(view.getByRole('tab', { name: 'Shells' })).toBeTruthy());
    expect(dot(view, 'shell')).toBeNull();
    live.scripts.set([{ id: 'dev', runtime: { status: 'running' } }]);
    await waitFor(() => expect(dot(view, 'shell')).not.toBeNull());
    live.scripts.set([]);
    live.terminals.set([{ id: 'terminal-1' }]);
    await waitFor(() => expect(view.getByRole('tab', { name: 'Shells (in use)' })).toBeTruthy());
  });
});
